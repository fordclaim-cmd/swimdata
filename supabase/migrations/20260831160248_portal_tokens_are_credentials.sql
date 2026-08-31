-- ============================================================================
-- CLIENT PORTAL TOKENS ARE CREDENTIALS, SO GIVE THEM A LIFETIME AND A FENCE
--
-- WHAT WAS WRONG
--   public.client_portal_tokens.token is a bearer credential. Holding the
--   string is the whole of the authentication story for the customer-facing
--   app: client-portal runs verify_jwt=false with a SERVICE-ROLE client, and
--   resolveCustomer() turns that one string into a customer id and a tenant.
--   From there the homeowner reads their quotes and invoices and can raise a
--   charge. Nothing else is checked. It is a password.
--
--   It was stored like a preference:
--     expires_at   timestamptz NULL, no default
--     revoked      boolean     NULL, no default   (added later, reconciliation)
--     revoked_at   timestamptz NULL, no default   (original column, unread)
--
--   All the mint paths that INSERT -- send-quote-email:141,
--   send-document-sms:137, manage-invoices:663 -- omitted expires_at, so the
--   default of NULL applied and client-portal's
--       if (data.expires_at && ...) return null
--   skipped its own expiry check. A link mailed to a homeowner in 2026 still
--   opened their invoices in 2036. The UPDATE branch of those same functions
--   did pass an expiry, which is how this stayed invisible: rotation looked
--   correct, first issue did not.
--
--   Two revocation columns, one of them decorative. client-portal reads
--   `revoked` only. Anyone who "revoked" a link by stamping revoked_at --
--   which is the column name the original schema shipped, and the one a
--   support script would reach for -- revoked nothing at all.
--
--   And SELECT on the table was open to every role in the tenant. A
--   technician, or an employee still holding a session on their last day,
--   could GET /rest/v1/client_portal_tokens and walk out with a live,
--   never-expiring link to every customer's billing surface.
--
-- WHAT THIS DOES
--   1. Backfills every NULL expiry to created_at + 90 days. Rows older than
--      that land in the past and are dead on arrival, which is the correct
--      state for a 90-day-old bearer credential. The office re-issues by
--      re-sending; every send path re-mints when the token it finds is not
--      still valid.
--   2. expires_at gets DEFAULT now() + 90 days and NOT NULL, so a forgetful
--      insert can no longer mint an immortal token.
--   3. A BEFORE trigger CAPS expires_at at 90 days out, and rewrites an
--      explicit NULL to that ceiling rather than letting the NOT NULL raise --
--      the caller that means "forever" should get 90 days, not a 500 that
--      stops a quote going out. The default covers the forgetful caller; the
--      cap covers the confident one. Three of the four mint sites were writing
--      a 365-day expiry by hand.
--   4. The same trigger keeps `revoked` and `revoked_at` in agreement in both
--      directions, so whichever column an operator sets, the token dies -- and
--      clearing either one un-revokes, which is the path the office and
--      e2e/admin.spec.ts both use to restore a link.
--   5. A RESTRICTIVE role_fence_select policy: only owner / dispatcher /
--      office may read the table.
--   6. anon loses its SELECT grant on this table by name.
--
-- WHY A SELECT FENCE HERE, WHEN SELECT WAS DELIBERATELY NEVER FENCED
--   20260827120000_role_fence_in_the_database.sql states the rule out loud:
--   "SELECT IS NEVER TOUCHED", because a read fence is what causes blank
--   screens and empty reports, and reads were not the reported harm. That
--   reasoning is about OPERATIONAL data -- invoices, visits, customers -- which
--   the whole company legitimately looks at.
--
--   This table holds no operational data. It holds one column of secret and
--   four columns of bookkeeping about that secret. Reading it is not "seeing
--   the business"; it is holding the key. The rule's own justification does
--   not reach a credential store, so this table is the exception, and it is
--   named as one rather than quietly slipped in.
--
--   THE LEGITIMATE READER WAS FOUND BEFORE THIS WAS WRITTEN:
--     * src/pages/settings/ClientHubPreviewTab.tsx is the only place in src/
--       that selects from this table (grep: two hits, both in that file). It
--       renders under Settings -> "Client Hub Preview", which sits in
--       businessManagementItems and is built only when
--       showAdminSection = isAdmin || isManager (src/pages/Settings.tsx:94,
--       109) -- DB roles owner and dispatcher. Both keep SELECT here.
--     * The three send paths -- send-quote-email, send-document-sms,
--       manage-invoices -- and client-portal itself all build their client
--       with SUPABASE_SERVICE_ROLE_KEY. service_role has rolbypassrls, so the
--       office resending a quote or an invoice never consults this policy at
--       all. Resending is unaffected; that is the caller this fence must not
--       break, and it does not touch it.
--     * e2e/admin.spec.ts, e2e/invoice-lifecycle.spec.ts and e2e/money.spec.ts
--       read and write this table over PostgREST as `signedIn`, which
--       e2e/fixtures/auth.ts binds to the owner account. Still allowed.
--   `office` is included even though the preview tab does not offer itself to
--   that role, to match role_fence_insert/update/delete on this same table
--   (they are already owner+dispatcher+office) -- a role that may mint and
--   revoke a token and cannot see the row would be a fence with a hole in the
--   middle of it.
--
-- WHAT THIS DELIBERATELY DOES NOT DO
--   It does not make the tokens single-use. The portal is a page a homeowner
--   reloads, bookmarks, opens on their phone after reading the email on a
--   laptop, and returns to when the payment fails. A single-use token dies on
--   the first refresh. Expiry, revocation and last_used_at are the mitigations
--   that fit a session-less bearer link; single use is not.
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 1. Backfill. Runs BEFORE the NOT NULL so the constraint has nothing to
--    reject, and before the cap trigger exists so it cannot re-clamp history.
-- ---------------------------------------------------------------------------
do $$
declare
  n_expiry  int;
  n_revoked int;
begin
  update public.client_portal_tokens
     set expires_at = created_at + interval '90 days'
   where expires_at is null;
  get diagnostics n_expiry = row_count;

  -- revoked was added by 20260802140000 with no default and no backfill, so
  -- every row predating it reads NULL. NULL is falsy in the portal's check and
  -- so behaves as "not revoked", but a NULL that MEANS false should say false.
  update public.client_portal_tokens
     set revoked = (revoked_at is not null)
   where revoked is null;
  get diagnostics n_revoked = row_count;

  raise notice 'client_portal_tokens: % null expiries backfilled to created_at + 90 days, % null revoked flags settled',
    n_expiry, n_revoked;
end $$;

-- ---------------------------------------------------------------------------
-- 2. The columns stop being optional.
-- ---------------------------------------------------------------------------
alter table public.client_portal_tokens
  alter column expires_at set default (now() + interval '90 days'),
  alter column expires_at set not null,
  alter column revoked    set default false,
  alter column revoked    set not null;

comment on column public.client_portal_tokens.expires_at is
  'When this bearer link stops working. NOT NULL with a 90-day default, and '
  'capped at 90 days out by client_portal_token_guard(). client-portal''s '
  'resolveCustomer() refuses the token past this instant.';
comment on column public.client_portal_tokens.revoked is
  'Kill switch. Kept in step with revoked_at by client_portal_token_guard() '
  'in both directions -- setting either revokes, clearing either restores.';
comment on column public.client_portal_tokens.revoked_at is
  'When the kill switch was thrown. Was decorative: client-portal reads '
  '`revoked` only, so a revocation written here alone revoked nothing. The '
  'guard trigger now mirrors the two columns so either one works.';

-- ---------------------------------------------------------------------------
-- 3+4. The guard trigger: cap the lifetime, mirror the revocation.
--
-- Written so that the column the caller ACTUALLY EDITED wins. `revoked` and
-- `revoked_at` are checked with IS DISTINCT FROM against OLD rather than for
-- truthiness, because an UPDATE that mentions neither (the send paths write
-- {token, expires_at}) must leave a revoked row revoked, and an UPDATE that
-- mentions one must not be overruled by the stale value of the other.
-- ---------------------------------------------------------------------------
create or replace function public.client_portal_token_guard()
returns trigger
language plpgsql
set search_path to 'public', 'pg_catalog'
as $fn$
declare
  max_expiry timestamptz := now() + interval '90 days';
begin
  -- Lifetime ceiling. A caller may ask for less than 90 days -- e2e mints an
  -- hour, and a short-lived link is strictly safer -- but not for more.
  if new.expires_at is null or new.expires_at > max_expiry then
    new.expires_at := max_expiry;
  end if;

  if tg_op = 'INSERT' then
    new.revoked := coalesce(new.revoked, new.revoked_at is not null, false);
    if new.revoked then
      new.revoked_at := coalesce(new.revoked_at, now());
    else
      new.revoked_at := null;
    end if;
    return new;
  end if;

  -- UPDATE
  if new.revoked is distinct from old.revoked then
    -- the flag was the edit
    new.revoked := coalesce(new.revoked, false);
    new.revoked_at := case when new.revoked then coalesce(new.revoked_at, now()) else null end;
  elsif new.revoked_at is distinct from old.revoked_at then
    -- the timestamp was the edit
    new.revoked := (new.revoked_at is not null);
  end if;

  new.revoked := coalesce(new.revoked, false);
  return new;
end $fn$;

revoke execute on function public.client_portal_token_guard() from public, anon, authenticated;

comment on function public.client_portal_token_guard() is
  'BEFORE INSERT OR UPDATE on client_portal_tokens: caps expires_at at 90 days '
  'out and keeps revoked / revoked_at mirrored so either column revokes.';

drop trigger if exists client_portal_token_guard on public.client_portal_tokens;
create trigger client_portal_token_guard
  before insert or update on public.client_portal_tokens
  for each row execute function public.client_portal_token_guard();

-- ---------------------------------------------------------------------------
-- 5. The read fence. Same shape as the three role_fence_* policies already on
--    this table, including the redundant company_id term -- assertion 9 of
--    supabase/tests/tenant_isolation.sql requires every policy on a company_id
--    table to name auth_company_id, and that assertion is the reason tenant
--    isolation is currently sound.
--
--    Not built through public.role_fence(): that helper installs exactly the
--    insert/update/delete trio and deliberately has no SELECT arm. Teaching it
--    one would invite a SELECT fence onto tables that must not have it.
-- ---------------------------------------------------------------------------
drop policy if exists role_fence_select on public.client_portal_tokens;
create policy role_fence_select on public.client_portal_tokens
  as restrictive for select to authenticated
  using (
    company_id = (select public.auth_company_id())
    and (select public.has_company_role('{owner,dispatcher,office}'::text[]))
  );

-- ---------------------------------------------------------------------------
-- 6. anon holds SELECT on this table. It is dead under RLS today -- there is
--    no permissive anon policy here, and auth_company_id() is null for anon --
--    but the project's LEGACY anon key is public by design and still enabled,
--    so "dead under RLS" is one careless permissive policy away from being a
--    public dump of every customer's portal credential. Revoked BY NAME:
--    `revoke from public` does not remove Supabase's direct grants to anon and
--    authenticated, a trap that has produced six findings in this codebase.
-- ---------------------------------------------------------------------------
revoke all on table public.client_portal_tokens from anon;

commit;
