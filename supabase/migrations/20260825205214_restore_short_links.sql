-- ============================================================================
-- Restore public.short_links.
--
-- send-autopay-link (deployed, ACTIVE) inserts here whenever a Stripe checkout
-- URL is longer than 90 chars, and hard-fails the whole request when the insert
-- errors. With the table absent, every autopay text for a long checkout URL
-- returned 500 "Could not create short link for text message" -- the customer
-- never got the payment link at all.
--
-- Two deliberate departures from the never-applied 20260821171549:
--
--  * created_by/updated_by and the short_links_stamp_actor trigger are gone.
--    They call public.tg_stamp_actor(), which does not exist on this project;
--    the migration would have failed on that line. Nothing reads either column.
--
--  * The blanket `USING (true)` SELECT policy for anon is NOT recreated. It let
--    any unauthenticated caller list every tenant's rows, and target_url is a
--    live Stripe payment URL tied to a named customer's invoice. Tokens are
--    unguessable, but a policy of `true` does not require guessing -- a bare
--    select against the table returns the lot. The table is tenant-scoped like
--    everything else, and the public /go/:token redirect is served by
--    resolve_short_link() below, which can only answer for an exact token.
--
-- token is unique GLOBALLY, not per tenant: /go/:token carries no tenant
-- context, so a token has to identify one row on its own.
-- ============================================================================

create table public.short_links (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null default public.auth_company_id()
                references public.companies(id) on delete cascade,
  token       text not null unique,
  target_url  text not null,
  metadata    jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint short_links_tenant_uk unique (company_id, id)
);

create index idx_short_links_company on public.short_links (company_id, created_at desc);

create trigger set_company_id before insert on public.short_links
  for each row execute function public.set_company_id();
create trigger touch_updated_at before update on public.short_links
  for each row execute function public.touch_updated_at();

alter table public.short_links enable row level security;

create policy tenant_all on public.short_links
  for all to authenticated
  using (company_id = (select public.auth_company_id()))
  with check (company_id = (select public.auth_company_id()));

create policy tenant_fence on public.short_links
  as restrictive for all to authenticated
  using (company_id = (select public.auth_company_id()));

grant select, insert, update, delete on public.short_links to authenticated, service_role;

comment on table public.short_links is
  'Tenant-scoped URL shortener backing /go/:token. Public reads go through resolve_short_link(), never through the table.';

-- Exact-token lookup for the public redirect page. SECURITY DEFINER so the
-- unauthenticated recipient of an SMS can follow the link without the table
-- itself being readable by anon.
create or replace function public.resolve_short_link(p_token text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select l.target_url
  from public.short_links l
  where l.token = p_token
$$;

revoke all on function public.resolve_short_link(text) from public;
grant execute on function public.resolve_short_link(text) to anon, authenticated;

comment on function public.resolve_short_link(text) is
  'Resolves one short-link token to its target URL. Exact match only -- deliberately not enumerable, unlike a blanket anon SELECT policy on short_links.';
