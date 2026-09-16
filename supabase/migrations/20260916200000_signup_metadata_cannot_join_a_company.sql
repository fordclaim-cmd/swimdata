-- A public signup could join any company as a dispatcher.
--
-- WHAT WAS WRONG. 20260902121000 taught handle_new_user to put an invited
-- user into the inviting company instead of minting them a company of their
-- own. It decided WHICH company, and as WHAT role, from two keys in
-- new.raw_user_meta_data: invited_company_id and invited_role. Its safety note
-- said "a browser cannot set raw_user_meta_data on someone else's invite",
-- which is true and beside the point: a browser sets raw_user_meta_data on
-- its OWN signup. supabase.auth.signUp({ options: { data } }) stores `data`
-- there verbatim, and self-serve signup is public. So
--
--   supabase.auth.signUp({ email, password, options: { data: {
--     invited_company_id: '<any tenant uuid>', invited_role: 'dispatcher' } } })
--
-- created a dispatcher profile (record_scope 'all') inside that tenant, and
-- custom_access_token_hook stamped the tenant's company_id and the role into
-- the new user's JWT. The only thing an attacker needed was the company uuid,
-- which rides in app_metadata.company_id of every JWT that tenant's staff hold,
-- so any current or former employee had it -- and a technician could promote
-- themselves to dispatcher in their own company with a second address.
-- baseline_02_identity already warns "MUST be app_metadata -- users can edit
-- user_metadata"; the invite path broke exactly that rule.
--
-- Found by review on 2026-09-16. Checked in production the same day before
-- this was applied: no auth.users row had ever carried invited_company_id, so
-- the hole was never used.
--
-- THE FIX. The invite is now authorised by a row only the service role can
-- write. invite-user inserts into public.pending_invites (email, company,
-- role) immediately before auth.admin.inviteUserByEmail, and the trigger --
-- which fires inside that call -- joins the company only when it finds an
-- unexpired row for the new user's email, takes company and role from the row
-- and nowhere else, and deletes the row. User metadata no longer decides
-- anything about tenancy.
--
-- A signup that still carries invited_company_id or invited_role but has no
-- row behind it is refused outright rather than quietly provisioned as a new
-- owner: nothing legitimate sends those keys any more, so their presence is
-- either an attack or an out-of-date invite-user, and both should fail loudly.
--
-- DEPLOY ORDER. Apply this, then deploy invite-user. In between, an invite sent
-- by the old function (metadata, no row) is refused by this trigger, so the
-- window fails closed. The other order would briefly reopen the original
-- "every invitee becomes the owner of a new company" bug.
--
-- The column is invited_company_id, not company_id, on purpose: this table is
-- not tenant data and must not pick up the tenant policies, the company_id
-- stamping trigger, or role_fence assertion 42, all of which key on a column
-- named company_id.

create table if not exists public.pending_invites (
  id                 uuid primary key default gen_random_uuid(),
  email              text not null check (email = lower(btrim(email)) and email <> ''),
  invited_company_id uuid not null references public.companies(id) on delete cascade,
  invited_role       public.company_role not null check (invited_role <> 'owner'),
  invited_by         uuid,
  created_at         timestamptz not null default now(),
  -- The trigger consumes the row inside the same request that wrote it, so the
  -- window only has to cover one auth admin call.
  expires_at         timestamptz not null default now() + interval '15 minutes'
);

comment on table public.pending_invites is
  'Service role only. Authorises handle_new_user to join an invited user to a company. Written by invite-user, consumed by the trigger.';

create index if not exists pending_invites_email_idx
  on public.pending_invites (email, created_at desc);

-- RLS on with no policies denies every role that does not bypass RLS. The
-- revoke removes the default table grants Supabase gives anon and
-- authenticated, so the table is not even visible through PostgREST.
alter table public.pending_invites enable row level security;
revoke all on public.pending_invites from anon, authenticated;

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
  v_invite_id       uuid;
  v_invited_company uuid;
  v_invited_role_t  public.company_role;
begin
  -- ── INVITE PATH ────────────────────────────────────────────────────────
  -- Authorised ONLY by a pending_invites row, which only the service role can
  -- write (invite-user, after requireTenant has proven the caller administers
  -- that company). Never by user metadata: the browser writes that.
  if new.email is not null then
    select pi.id, pi.invited_company_id, pi.invited_role
      into v_invite_id, v_invited_company, v_invited_role_t
    from public.pending_invites pi
    where pi.email = lower(btrim(new.email))
      and pi.expires_at > now()
    order by pi.created_at desc
    limit 1;
  end if;

  if v_invite_id is not null then
    -- Also enforced by the table's check constraint; stated here because this
    -- is the line that must never be wrong.
    if v_invited_role_t = 'owner' then
      raise exception 'handle_new_user: an invite cannot create an owner';
    end if;

    -- One use. Every row for the address goes, including superseded ones.
    delete from public.pending_invites where email = lower(btrim(new.email));

    v_owner_name := coalesce(nullif(btrim(new.raw_user_meta_data->>'full_name'), ''), '');
    insert into public.profiles (id, company_id, full_name, email, role, record_scope)
    values (new.id, v_invited_company, v_owner_name, new.email, v_invited_role_t, 'all')
    on conflict (id) do update
      set company_id   = excluded.company_id,
          role         = excluded.role,
          record_scope = excluded.record_scope;
    return new;
  end if;

  -- A signup that names a company to join, with no invite behind it.
  if coalesce(new.raw_user_meta_data ? 'invited_company_id', false)
     or coalesce(new.raw_user_meta_data ? 'invited_role', false) then
    raise exception 'handle_new_user: this signup is not backed by an invite'
      using errcode = '42501';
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
