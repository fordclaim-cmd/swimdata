-- D3: every self-serve tenant was provisioned half-built.
--
-- public.create_company() seeds a full tenant. Self-serve signup never calls
-- it: src/marketing/SignupStart.tsx puts the typed company name in auth
-- metadata and the on_auth_user_created trigger, public.handle_new_user,
-- provisions the tenant instead. 20260827225922 closed the company_settings
-- half of that gap. Everything else create_company seeds was still missing.
--
-- ============================================================================
-- MEASURED DIFFERENCE
-- ============================================================================
-- Read on 2026-08-27 with pg_get_functiondef() against the live database
-- (nehptsmfefgekpbjflqg), not from the repo copies -- prod has diverged from
-- the repo before.
--
-- create_company seeds these; handle_new_user did NOT:
--     document_settings         1 row
--     email_send_state          1 row
--     reading_definitions      11 rows  (9 numeric, 1 picklist, 1 boolean)
--     dosage_definitions       10 rows
--     expense_categories        6 rows
--     products_services         4 rows
--     checklist_templates       1 row   ('Standard Service Stop')
--     checklist_items           7 rows
--                            -------
--                              38 rows across 8 tables
--
-- Both already seed: companies, company_settings, profiles.
--
-- handle_new_user seeds this; create_company does NOT (so neither function is
-- a superset of the other, and this migration does not move it):
--     user_grants               6 rows  (customers.create, quotes.create,
--                                        jobs.create, invoices.create,
--                                        expenses.create, reports.view)
--
-- Divergences that are deliberate and are PRESERVED here, not "fixed":
--     trial_ends_at   create_company 30 days; handle_new_user 14 days.
--     timezone        create_company takes _timezone (default America/New_York);
--                     handle_new_user leaves the column default.
--     profiles        create_company writes '<Company> Owner' and no email;
--                     handle_new_user writes the typed name and new.email.
--     slug            create_company takes a caller-supplied _slug and raises
--                     unique_violation on collision; handle_new_user derives a
--                     slug and retries up to 26 times.
--
-- ============================================================================
-- SHAPE: why handle_new_user does NOT simply call create_company
-- ============================================================================
-- Calling it was the first choice and it was checked before being rejected.
-- Both functions are SECURITY DEFINER owned by postgres (BYPASSRLS), so the
-- security context would have allowed the call. The signatures do not:
--
--   1. create_company inserts the companies row itself. The trigger cannot
--      delegate that without losing its slug-collision retry loop and its
--      14-day trial.
--   2. A unique_violation raised anywhere inside create_company -- e.g. from
--      reading_defs_company_code_uk -- is indistinguishable, to the trigger's
--      existing `exception when unique_violation` handler, from a slug
--      collision. It would silently retry whole-tenant creation 26 times.
--   3. create_company's profiles insert would regress signup: full_name
--      becomes '<Company> Owner' and email is never written.
--   4. create_company does not seed user_grants.
--
-- So the SHARED part is extracted into two functions that BOTH paths call.
-- One body of seed logic, two callers, each keeping its own company-row
-- semantics. Two provisioning paths that must stay in step is precisely how
-- this gap opened; after this migration there is only one to keep in step.
--
-- ============================================================================
-- FAIL-SOFT DECISION, PER SEED
-- ============================================================================
-- The standing policy in handle_new_user is "provisioning must never block
-- auth" -- the profile and grant seeds are wrapped for that reason. That is
-- right for a repairable row and wrong for one whose absence causes visible
-- harm, which is why the company_settings seed added in 20260827225922 was
-- left unwrapped. Each new seed is placed on one side of that line:
--
-- HARD -- seed_company_required_settings, called unwrapped, same transaction
-- as the companies insert. If these cannot be written the signup SHOULD fail:
--
--     company_settings   The company name of record. Unwrapped since
--                        20260827225922; kept unwrapped.
--     document_settings  Its absence is VISIBLE, not theoretical.
--                        src/pages/settings/BusinessProfilesTab.tsx:139 reads
--                        it with .single(), which throws PGRST116 when the row
--                        is missing, so Settings > Business Profiles cannot
--                        load its document settings on a brand-new tenant.
--                        The row is one insert with every column defaulted; it
--                        can only fail if the table itself is broken, which is
--                        the same risk class as company_settings.
--
-- SOFT -- seed_company_starter_data, called inside an exception handler that
-- warns and continues. A tenant missing these is repairable in a minute; a
-- tenant that cannot complete signup is lost:
--
--     email_send_state   Absence is invisible. process-email-queue/index.ts
--                        selects every row and treats a cooldown as
--                        account-wide, and records the policy in-code that a
--                        tenant with no send state "has never sent mail and
--                        does not need a cooldown row conjured for it".
--     the 6 catalogs     38 rows across the widest surface of the eight
--                        tables, and so the likeliest of these seeds to start
--                        failing as the schema moves: a new NOT NULL column, a
--                        tightened CHECK, a renamed enum. The whole block
--                        shares ONE handler, so a failure rolls back to that
--                        block's savepoint and leaves no half-written catalog
--                        behind -- the tenant gets all of the starter data or
--                        none of it, and signup completes either way.
--
-- ============================================================================
-- IDEMPOTENCY
-- ============================================================================
-- Both functions are safe to re-run, which is what lets the backfill at the
-- bottom call them over every existing company.
--   * company_settings, document_settings, email_send_state are PK'd on
--     company_id -> on conflict do nothing.
--   * reading_definitions and dosage_definitions have (company_id, code)
--     unique indexes -> on conflict (company_id, code) do nothing.
--   * expense_categories, products_services, checklist_templates and
--     checklist_items have NO natural key, only a surrogate (company_id, id).
--     There is nothing to conflict on, so a re-run would DUPLICATE them.
--     Every catalog is therefore guarded on the tenant having zero rows in
--     that table. That guard is also the correct product behaviour: an empty
--     catalog means "never provisioned", while a non-empty one belongs to the
--     owner. Seeding per-row would resurrect entries an owner deliberately
--     deleted.
--
-- NOTE: company_id on every catalog table DEFAULTS to auth_company_id(), which
-- is NULL inside a trigger on auth.users. Every insert below names company_id
-- explicitly; none may rely on that default.

-- ---------------------------------------------------------------------------
-- HARD seeds.
-- ---------------------------------------------------------------------------
create or replace function public.seed_company_required_settings(
  _company_id uuid,
  _company_name text
)
returns void
language plpgsql
security definer
set search_path to ''
as $fn$
begin
  insert into public.company_settings (company_id, company_name)
  values (_company_id, _company_name)
  on conflict (company_id) do nothing;

  insert into public.document_settings (company_id)
  values (_company_id)
  on conflict (company_id) do nothing;
end $fn$;

comment on function public.seed_company_required_settings(uuid, text) is
  'Per-tenant singletons whose absence is visible to the owner. Called '
  'UNWRAPPED by both provisioning paths: if these cannot be written the '
  'signup should fail rather than hand someone a broken Settings screen.';

-- ---------------------------------------------------------------------------
-- SOFT seeds.
-- ---------------------------------------------------------------------------
create or replace function public.seed_company_starter_data(_company_id uuid)
returns void
language plpgsql
security definer
set search_path to ''
as $fn$
declare
  tpl uuid;
begin
  insert into public.email_send_state (company_id)
  values (_company_id)
  on conflict (company_id) do nothing;

  -- Chemistry catalog: the classic set, with picklists where a tech should
  -- scroll rather than type. This is what makes a 20-30 second stop possible.
  if not exists (
    select 1 from public.reading_definitions where company_id = _company_id
  ) then
    insert into public.reading_definitions
      (company_id, code, label, kind, unit, target_min, target_max, sort_order) values
      (_company_id,'fc','Free Chlorine','numeric','ppm', 1, 4, 10),
      (_company_id,'tc','Total Chlorine','numeric','ppm', 1, 4, 20),
      (_company_id,'ph','pH','numeric', null, 7.2, 7.8, 30),
      (_company_id,'ta','Total Alkalinity','numeric','ppm', 80, 120, 40),
      (_company_id,'ch','Calcium Hardness','numeric','ppm', 200, 400, 50),
      (_company_id,'cya','Cyanuric Acid','numeric','ppm', 30, 50, 60),
      (_company_id,'salt','Salt','numeric','ppm', 2700, 3400, 70),
      (_company_id,'temp','Water Temp','numeric','F', null, null, 80),
      (_company_id,'phos','Phosphates','numeric','ppb', null, 100, 90)
    on conflict (company_id, code) do nothing;

    insert into public.reading_definitions
      (company_id, code, label, kind, allowed_values, default_value, sort_order) values
      (_company_id,'water_clarity','Water Clarity','picklist',
         array['Clear','Slightly Cloudy','Cloudy','Green'],'Clear',100),
      (_company_id,'basket_cleaned','Baskets Cleaned','boolean', null, null, 110)
    on conflict (company_id, code) do nothing;
  end if;

  if not exists (
    select 1 from public.dosage_definitions where company_id = _company_id
  ) then
    insert into public.dosage_definitions (company_id, code, label, unit, sort_order) values
      (_company_id,'cal_hypo','Cal-Hypo 73%','lb',10),
      (_company_id,'liquid_chlorine','Liquid Chlorine 12.5%','gal',20),
      (_company_id,'muriatic','Muriatic Acid','gal',30),
      (_company_id,'soda_ash','Soda Ash','lb',40),
      (_company_id,'sodium_bicarb','Sodium Bicarbonate','lb',50),
      (_company_id,'stabilizer','Stabilizer (CYA)','lb',60),
      (_company_id,'cal_chloride','Calcium Chloride','lb',70),
      (_company_id,'algaecide','Algaecide','oz',80),
      (_company_id,'salt_bag','Salt (40 lb bag)','bag',90),
      (_company_id,'tabs','Chlorine Tabs 3in','lb',100)
    on conflict (company_id, code) do nothing;
  end if;

  if not exists (
    select 1 from public.expense_categories where company_id = _company_id
  ) then
    insert into public.expense_categories (company_id, name) values
      (_company_id,'Chemicals'),(_company_id,'Fuel'),(_company_id,'Parts & Equipment'),
      (_company_id,'Vehicle Maintenance'),(_company_id,'Tools'),(_company_id,'Other');
  end if;

  if not exists (
    select 1 from public.products_services where company_id = _company_id
  ) then
    insert into public.products_services (company_id, name, kind, unit_price_cents) values
      (_company_id,'Monthly Pool Service','service', 0),
      (_company_id,'Filter Clean','service', 12500),
      (_company_id,'Service Call','service', 9500),
      (_company_id,'Green Pool Recovery','service', 45000);
  end if;

  if not exists (
    select 1 from public.checklist_templates where company_id = _company_id
  ) then
    insert into public.checklist_templates (company_id, name)
    values (_company_id,'Standard Service Stop')
    returning id into tpl;

    insert into public.checklist_items
      (company_id, template_id, label, required, sort_order) values
      (_company_id,tpl,'Test and balance water', true, 10),
      (_company_id,tpl,'Brush walls and steps', false, 20),
      (_company_id,tpl,'Skim surface', false, 30),
      (_company_id,tpl,'Empty skimmer and pump baskets', true, 40),
      (_company_id,tpl,'Vacuum as needed', false, 50),
      (_company_id,tpl,'Check equipment operation', true, 60),
      (_company_id,tpl,'Check filter pressure', false, 70);
  end if;
end $fn$;

comment on function public.seed_company_starter_data(uuid) is
  'Starter catalogs plus email send state. Called INSIDE an exception handler '
  'by handle_new_user: a tenant missing these is repairable in a minute, a '
  'tenant that cannot finish signup is lost. Each catalog is guarded on the '
  'tenant having none of that kind, because four of these tables have no '
  'natural key and a per-row upsert would resurrect deleted entries.';

-- These take a company_id and run as postgres (BYPASSRLS). Left executable by
-- PUBLIC they would be a cross-tenant write primitive for any authenticated
-- user. Locked down to match create_company's own grants exactly.
revoke all on function public.seed_company_required_settings(uuid, text) from public;
revoke all on function public.seed_company_starter_data(uuid) from public;
grant execute on function public.seed_company_required_settings(uuid, text) to service_role;
grant execute on function public.seed_company_starter_data(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- create_company now delegates. Behaviour is unchanged: same signature, same
-- rows, still all-or-nothing (no exception handlers on the admin path).
-- ---------------------------------------------------------------------------
create or replace function public.create_company(
  _name text,
  _slug text,
  _owner_user_id uuid,
  _timezone text default 'America/New_York'::text
)
returns uuid
language plpgsql
security definer
set search_path to ''
as $fn$
declare
  co uuid;
begin
  insert into public.companies (name, slug, timezone, status, trial_ends_at)
    values (_name, _slug, _timezone, 'trialing', now() + interval '30 days')
    returning id into co;

  perform public.seed_company_required_settings(co, _name);

  insert into public.profiles (id, company_id, full_name, role, record_scope)
    values (_owner_user_id, co, _name || ' Owner', 'owner', 'all')
  on conflict (id) do update set company_id = excluded.company_id,
                                 role = 'owner', record_scope = 'all';

  perform public.seed_company_starter_data(co);

  return co;
end $fn$;

-- ---------------------------------------------------------------------------
-- handle_new_user gains the same two calls. Everything else -- the slug retry
-- loop, the 14-day trial, the typed full_name and email on the profile, the
-- grant seed and their exception handlers -- is unchanged.
-- ---------------------------------------------------------------------------
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $fn$
declare
  v_company_name text;
  v_owner_name   text;
  v_base_slug    text;
  v_slug         text;
  v_company_id   uuid;
  v_attempt      int;
begin
  v_company_name := coalesce(
    nullif(btrim(new.raw_user_meta_data->>'company_name'), ''),
    nullif(btrim(new.raw_user_meta_data->>'full_name'), ''),
    'My Pool Company'
  );
  v_owner_name := coalesce(nullif(btrim(new.raw_user_meta_data->>'full_name'), ''), '');

  v_base_slug := btrim(
    regexp_replace(lower(v_company_name), '[^a-z0-9]+', '-', 'gi'),
    '-'
  );
  if v_base_slug is null or length(v_base_slug) = 0 then
    v_base_slug := 'company';
  end if;
  v_base_slug := left(v_base_slug, 40);

  for v_attempt in 1..26 loop
    if v_attempt = 1 then
      v_slug := v_base_slug;
    elsif v_attempt <= 25 then
      v_slug := v_base_slug || '-' || v_attempt::text;
    else
      v_slug := left(v_base_slug, 30) || '-' || substr(gen_random_uuid()::text, 1, 8);
    end if;

    begin
      insert into public.companies (name, slug, status, trial_ends_at)
      values (v_company_name, v_slug, 'trialing', now() + interval '14 days')
      returning id into v_company_id;
      exit;
    exception when unique_violation then
      v_company_id := null;
    end;
  end loop;

  if v_company_id is null then
    insert into public.companies (name, slug, status, trial_ends_at)
    values (
      v_company_name,
      left(v_base_slug, 24) || '-' || substr(gen_random_uuid()::text, 1, 12),
      'trialing', now() + interval '14 days'
    )
    returning id into v_company_id;
  end if;

  -- The name the owner typed at signup becomes their display name of record,
  -- and the document settings singleton every document reader expects lands
  -- with it. Same transaction as the companies insert, intentionally
  -- unwrapped: see this migration's header for why these two are the hard
  -- seeds and everything else is soft.
  perform public.seed_company_required_settings(v_company_id, v_company_name);

  begin
    insert into public.profiles (id, company_id, full_name, email, role, record_scope)
    values (
      new.id, v_company_id, v_owner_name,
      new.email,
      'owner', 'all'
    )
    on conflict (id) do update
      set company_id   = excluded.company_id,
          role         = excluded.role,
          record_scope = excluded.record_scope;
  exception when others then
    raise warning 'handle_new_user: profile insert failed for %: %', new.id, sqlerrm;
  end;

  begin
    insert into public.user_grants (company_id, profile_id, grant_key)
    select v_company_id, new.id, k.key::public.grant_key
    from (values
      ('customers.create'), ('quotes.create'), ('jobs.create'),
      ('invoices.create'),  ('expenses.create'), ('reports.view')
    ) as k(key)
    on conflict (profile_id, grant_key) do nothing;
  exception when others then
    raise warning 'handle_new_user: grant seed skipped for %: %', new.id, sqlerrm;
  end;

  -- Starter catalogs last and softly. An owner with no starter product list
  -- can build one from Settings; an owner who cannot sign up has nothing.
  begin
    perform public.seed_company_starter_data(v_company_id);
  exception when others then
    raise warning 'handle_new_user: starter data seed skipped for %: %', v_company_id, sqlerrm;
  end;

  return new;
end $fn$;

-- ---------------------------------------------------------------------------
-- BACKFILL. Additive only: every insert above is either on-conflict-do-nothing
-- or guarded on the tenant having none of that kind, so nothing an owner
-- already has is overwritten and nothing they deleted comes back.
-- ---------------------------------------------------------------------------
do $backfill$
declare
  r record;
begin
  for r in select id, name from public.companies loop
    perform public.seed_company_required_settings(r.id, r.name);
    perform public.seed_company_starter_data(r.id);
  end loop;
end $backfill$;
