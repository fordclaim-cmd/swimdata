-- ============================================================================
-- Company name of record — seed it at signup, backfill the gaps, never
-- overwrite what a human typed.
--
-- ---------------------------------------------------------------------------
-- THE DECISION (D1): which column is the name of record?
-- ---------------------------------------------------------------------------
-- There are two columns and they had drifted. Measured before this migration:
--
--   companies.name          company_settings.company_name   verdict
--   Swimdata Demo Co        Swimdata Demo Co                agree
--   Florida's Best Pools    One Poler APP                   DISAGREE
--   My Pool Company         Smith's Best Pool Guys          DISAGREE
--   (23 other tenants)      <no company_settings row at all>
--
-- RESOLVED: company_settings.company_name is the DISPLAY NAME OF RECORD for
-- everything customer-facing (documents, branding, email, PDF headers).
-- companies.name is the PROVISIONING SEED and the platform/operator identity.
-- company_settings.company_name is seeded FROM companies.name at signup and is
-- thereafter user-owned. They are not kept in sync after that, by design.
--
-- Why this way round, from evidence rather than taste:
--
--   1. company_settings is already the business-identity record. It carries
--      legal_name, tax_id, tax_name and the full mailing address alongside
--      company_name. A table holding legal_name AND company_name is a table
--      that was designed to separate the registered entity from the name the
--      business trades under. legal_name is NULL on all three tenants that
--      have a settings row, so that intent was never exercised -- but it is
--      the original design and collapsing the columns would destroy it.
--      (Note: legal_name lives on company_settings, NOT on companies.)
--
--   2. Settings > Company settings writes ONLY company_settings.company_name.
--      src/pages/settings/CompanyTab.tsx upserts company_settings and touches
--      companies only to set timezone. companies.name is not editable anywhere
--      in the app. Making companies.name authoritative would mean an owner can
--      never change the name on their own invoices -- the exact thing the
--      owner asked for.
--
--   3. Therefore the two disagreements above are deliberate human edits. Some
--      person opened that form and typed "One Poler APP" and "Smith's Best
--      Pool Guys". They are not leftovers and this migration does not touch
--      them. A rename typed into Settings is the feature working, not drift.
--
-- Rejected: collapsing to one column. It discards the trading/legal split, and
-- it is a migration across every reader (documents, branding, email, console).
-- Rejected: reconcile-on-write. There is nothing to reconcile once the seed is
-- correct; syncing back to companies.name would clobber the operator identity
-- the platform console reads.
--
-- ---------------------------------------------------------------------------
-- THE DEFECT THIS FIXES (D2)
-- ---------------------------------------------------------------------------
-- public.create_company() DOES seed company_settings.company_name from _name.
-- It always did. But self-serve signup does not call create_company() -- it
-- calls nothing at all. src/marketing/SignupStart.tsx puts the typed business
-- name into auth user metadata, and the on_auth_user_created trigger
-- (public.handle_new_user, added 20260822180000) provisions the tenant from
-- that metadata. handle_new_user inserts companies, profiles and user_grants
-- and NEVER inserts company_settings.
--
-- So every self-serve tenant lands with no company_settings row whatsoever.
-- company_name is not merely NULL, the row is absent. Every hardcoded fallback
-- then fires and the tenant sees another company's name -- "Florida's Best
-- Pools" -- on their own quotes, sidebar and photo EXIF on day one.
--
-- 23 of 26 existing tenants are in exactly that state.
--
-- Fix: seed company_settings in handle_new_user, in the same transaction as
-- the companies insert. It is placed inline and NOT wrapped in an exception
-- handler, unlike the profile and grant seeds below it. That is deliberate.
-- The file's standing policy is "provisioning must never block auth", and a
-- swallowed failure is the right trade for a profile row that can be repaired
-- later. It is the wrong trade here: a swallowed failure leaves precisely the
-- no-settings-row state that puts a stranger's name on a customer invoice.
-- The insert cannot realistically fail -- company_settings has no NOT NULL
-- column without a default, and the only key is the primary key, handled with
-- ON CONFLICT DO NOTHING -- so company and settings now succeed or fail
-- together.
-- ============================================================================

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_company_name text;
  v_owner_name   text;
  v_base_slug    text;
  v_slug         text;   -- citext lives in the extensions schema; text casts on insert
  v_company_id   uuid;
  v_attempt      int;
begin
  v_company_name := coalesce(
    nullif(btrim(new.raw_user_meta_data->>'company_name'), ''),
    nullif(btrim(new.raw_user_meta_data->>'full_name'), ''),
    'My Pool Company'
  );
  v_owner_name := coalesce(nullif(btrim(new.raw_user_meta_data->>'full_name'), ''), '');

  -- slug: derived from the company name, uniquified with -2, -3, ...
  v_base_slug := btrim(
    regexp_replace(lower(v_company_name), '[^a-z0-9]+', '-', 'gi'),
    '-'
  );
  if v_base_slug is null or length(v_base_slug) = 0 then
    v_base_slug := 'company';
  end if;
  v_base_slug := left(v_base_slug, 40);

  -- Bounded: 25 polite attempts, then a guaranteed-unique suffix.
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
    -- Never orphan a user: last-resort company on a random slug.
    insert into public.companies (name, slug, status, trial_ends_at)
    values (
      v_company_name,
      left(v_base_slug, 24) || '-' || substr(gen_random_uuid()::text, 1, 12),
      'trialing', now() + interval '14 days'
    )
    returning id into v_company_id;
  end if;

  -- The name the owner typed at signup becomes their display name of record.
  -- Same transaction as the companies insert above, and intentionally not
  -- wrapped in an exception handler -- see the header. Without this row every
  -- hardcoded fallback in the app fires and brands this tenant with somebody
  -- else's company name.
  insert into public.company_settings (company_id, company_name)
  values (v_company_id, v_company_name)
  on conflict (company_id) do nothing;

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
    -- The owner role check is authoritative regardless of grant rows, so a
    -- failure here must not break signup.
    raise warning 'handle_new_user: grant seed skipped for %: %', new.id, sqlerrm;
  end;

  return new;
end
$fn$;

comment on function public.handle_new_user() is
  'SaaS signup provisioning: company (14d trial) + company_settings display name + owner profile + grants. Never blocks auth.';

-- ============================================================================
-- BACKFILL -- additive only.
--
-- Two cases, both of which mean "nobody has ever set a display name here":
--   (a) no company_settings row at all  -> insert one, seeded from companies.name
--   (b) row exists, company_name NULL/blank -> fill it from companies.name
--
-- A non-blank company_name that differs from companies.name is NEVER touched.
-- Those are the deliberate renames argued for in the header. They are reported
-- at the end of this migration for the owner to reconcile by hand if they want.
-- ============================================================================

insert into public.company_settings (company_id, company_name)
select c.id, c.name
from public.companies c
left join public.company_settings cs on cs.company_id = c.id
where cs.company_id is null
  and c.name is not null
  and btrim(c.name) <> ''
on conflict (company_id) do nothing;

update public.company_settings cs
set company_name = c.name,
    updated_at   = now()
from public.companies c
where c.id = cs.company_id
  and (cs.company_name is null or btrim(cs.company_name) = '')
  and c.name is not null
  and btrim(c.name) <> '';

-- ---------------------------------------------------------------------------
-- Report, do not act: every tenant whose two names still disagree.
-- ---------------------------------------------------------------------------
do $rep$
declare
  r record;
  n int := 0;
begin
  for r in
    select c.id, c.name as companies_name, cs.company_name as settings_name
    from public.companies c
    join public.company_settings cs on cs.company_id = c.id
    where cs.company_name is not null
      and btrim(cs.company_name) <> ''
      and cs.company_name <> c.name
    order by c.created_at
  loop
    n := n + 1;
    raise notice 'NAME DIVERGENCE (left as-is, owner to reconcile): company_id=% companies.name=% company_settings.company_name=%',
      r.id, quote_literal(r.companies_name), quote_literal(r.settings_name);
  end loop;
  raise notice 'company name backfill complete: % tenant(s) still diverge and were NOT modified', n;
end
$rep$;
