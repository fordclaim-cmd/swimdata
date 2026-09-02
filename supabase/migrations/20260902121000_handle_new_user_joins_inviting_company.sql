-- NOT YET APPLIED TO PRODUCTION. Changes the trigger that runs on every
-- auth.users insert, so it was written for review rather than applied
-- unattended. Apply with `supabase db push` or via the SQL editor at
-- https://supabase.com/dashboard/project/nehptsmfefgekpbjflqg/sql. Ships
-- together with the invite-user edge function change in the same commit;
-- neither half does anything harmful alone (the function passes metadata the
-- old trigger ignores; the new trigger ignores metadata the old function
-- never sends), so deploy order does not matter.
--
-- WHY. Staff invites have never worked. invite-user calls
-- auth.admin.inviteUserByEmail, the on_auth_user_created trigger fires
-- handle_new_user, and handle_new_user creates a BRAND-NEW company for every
-- auth user and makes them its owner. So an invited technician landed as the
-- owner of "Their Name" Pool Company, not as a tech in the inviting admin's
-- tenant. invite-user's own comment says exactly this and calls the fix a
-- database change out of its scope. This is that change.
--
-- HOW. inviteUserByEmail carries user_metadata through to
-- new.raw_user_meta_data. The function now sends invited_company_id and
-- invited_role. When both are present and the company exists, the invitee's
-- profile is INSERTED directly into that company with that role, and the
-- self-serve provisioning (new company, starter seeds, owner grants) is
-- skipped entirely. When they are absent -- a public signup -- nothing
-- changes.
--
-- SAFETY. The role is cast through the company_role enum, so an invalid or
-- crafted value raises rather than silently landing as something else; it is
-- also refused if it is 'owner', because an invite must not mint a second
-- owner -- promotion is a separate, owner-only action guarded elsewhere. The
-- company must exist. guard_role_escalation is BEFORE UPDATE only, so a fresh
-- INSERT does not trip the "cannot move between companies" rule; and
-- set_company_id (BEFORE INSERT) only fills a NULL company_id, which this
-- path always supplies. The metadata is written by a service-role call inside
-- invite-user, which has already proven the caller is an owner/dispatcher of
-- that company via requireTenant -- a browser cannot set raw_user_meta_data
-- on someone else's invite.

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_company_name text;
  v_owner_name   text;
  v_base_slug    text;
  v_slug         text;
  v_company_id   uuid;
  v_attempt      int;
  v_invited_company uuid;
  v_invited_role    text;
  v_invited_role_t  public.company_role;
begin
  -- ── INVITE PATH ────────────────────────────────────────────────────────
  -- Metadata only invite-user sets. Present => join, do not provision.
  v_invited_company := nullif(btrim(new.raw_user_meta_data->>'invited_company_id'), '')::uuid;
  v_invited_role    := nullif(btrim(new.raw_user_meta_data->>'invited_role'), '');

  if v_invited_company is not null then
    if not exists (select 1 from public.companies c where c.id = v_invited_company) then
      raise exception 'handle_new_user: invited company % does not exist', v_invited_company;
    end if;
    -- Enum cast: an unknown role raises here rather than landing as anything.
    v_invited_role_t := coalesce(v_invited_role, 'tech')::public.company_role;
    if v_invited_role_t = 'owner' then
      raise exception 'handle_new_user: an invite cannot create an owner';
    end if;

    v_owner_name := coalesce(nullif(btrim(new.raw_user_meta_data->>'full_name'), ''), '');
    insert into public.profiles (id, company_id, full_name, email, role, record_scope)
    values (new.id, v_invited_company, v_owner_name, new.email, v_invited_role_t, 'all')
    on conflict (id) do update
      set company_id   = excluded.company_id,
          role         = excluded.role,
          record_scope = excluded.record_scope;
    return new;
  end if;

  -- ── SELF-SERVE PATH (unchanged below) ──────────────────────────────────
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

  begin
    perform public.seed_company_starter_data(v_company_id);
  exception when others then
    raise warning 'handle_new_user: starter data seed skipped for %: %', v_company_id, sqlerrm;
  end;

  return new;
end $function$;
