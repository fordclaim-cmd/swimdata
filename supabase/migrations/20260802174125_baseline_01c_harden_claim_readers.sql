-- current_setting('request.jwt.claims', true) can be NULL *or* an empty string,
-- and ''::jsonb raises 22P02 rather than returning null. An unauthenticated
-- request must be DENIED, not error — so guard the cast in one shared helper.
create or replace function public.auth_claims()
returns jsonb language sql stable set search_path = '' as $$
  select case
    when coalesce(current_setting('request.jwt.claims', true), '') = '' then '{}'::jsonb
    else current_setting('request.jwt.claims', true)::jsonb
  end
$$;

comment on function public.auth_claims() is
  'Verified JWT claims, or an empty object. Never raises — an absent/!malformed token must deny, not error.';

create or replace function public.auth_company_id()
returns uuid language sql stable set search_path = '' as $$
  select nullif(public.auth_claims() -> 'app_metadata' ->> 'company_id', '')::uuid
$$;

create or replace function public.auth_role()
returns text language sql stable set search_path = '' as $$
  select nullif(public.auth_claims() -> 'app_metadata' ->> 'role', '')
$$;

create or replace function public.auth_record_scope()
returns text language sql stable set search_path = '' as $$
  select coalesce(nullif(public.auth_claims() -> 'app_metadata' ->> 'record_scope', ''), 'assigned')
$$;
;
