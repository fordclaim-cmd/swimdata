-- ============================================================================
-- AN UNAUTHENTICATED CALLER COULD SET ANY USER'S ROLE
--
-- Found while checking assertion 41 of supabase/tests/role_fence.sql, which
-- listed the grants still held by `anon`. MEASURED live on the volume tenant,
-- with no Authorization header at all -- only the publishable anon key that
-- ships inside the browser bundle:
--
--   GET  /rest/v1/user_roles?user_id=eq.<tech>   -> role "agent"
--   POST /rest/v1/user_roles {"user_id":"<tech>","role":"admin"}
--        (apikey header only, NO Authorization)  -> HTTP 201
--   GET  /rest/v1/user_roles?user_id=eq.<tech>   -> role "admin"
--
-- The technician account was promoted to admin by an anonymous request. It has
-- been restored to 'agent' and the tenant's three profiles verified back to
-- owner / dispatcher / tech.
--
-- WHY IT WORKED -- three things lining up
--   1. `anon` held INSERT/UPDATE/DELETE on the public.user_roles compat VIEW.
--      The previous migration revoked anon's write grants, but its loop
--      filtered on relkind = 'r', so it never touched views.
--   2. public.user_roles_write, the INSTEAD OF INSERT/UPDATE trigger on that
--      view, is SECURITY DEFINER. On the INSERT path PostgREST never scans the
--      view, so the trigger fires without any row ever being matched, and
--      profiles' RLS is not consulted -- the trigger updates profiles as
--      postgres.
--   3. The only thing left standing was the guard_role_escalation trigger on
--      profiles, and it FAILS OPEN for a session with no tenant:
--          if (role changed) and not has_company_role('{owner}')
--             and public.auth_company_id() is not null then raise ...
--      For anon, auth_company_id() is null, so the condition is false and the
--      guard simply does not fire. It was written to let service-role tooling
--      through; anon takes the same door.
--
-- THE FIX -- both layers, because either alone is one edit away from failing
--   * Revoke anon's INSERT/UPDATE/DELETE on every view in public, and
--     TRUNCATE/REFERENCES/TRIGGER from anon and authenticated on views too.
--     No view carries an anon policy and nothing in src/ or
--     supabase/functions/ writes a view as anon.
--   * Make user_roles_write itself demand an owner whenever the session role is
--     anon or authenticated, instead of leaning on a guard that exempts
--     tenant-less sessions. `current_setting('role')` is the role PostgREST
--     SET LOCAL ROLE'd into; SECURITY DEFINER does not change that GUC, so it
--     is readable from inside this function.
--
-- WHO STILL WRITES user_roles: nobody in src/ -- the React client only SELECTs
-- it (App.tsx:280, useAuth.tsx:121, Notifications.tsx:112, LocationDetail:175).
-- Every write is an edge function using the service-role key
-- (invite-user:181/227, update-user:136-141, delete-users:134,
-- bootstrap-verified-users:142, reset-tech-passwords:103), and those run as
-- `service_role`, which this check lets through untouched.
-- ============================================================================

create or replace function public.user_roles_write()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  mapped         public.company_role;
  target_company uuid;
  caller_company uuid := public.auth_company_id();
  -- The role PostgREST switched into for this request: 'anon',
  -- 'authenticated', or 'service_role'. SECURITY DEFINER does not alter it.
  session_role   text := coalesce(current_setting('role', true), '');
begin
  mapped := case new.role
              when 'admin'    then 'owner'
              when 'manager'  then 'dispatcher'
              when 'office'   then 'office'
              when 'agent'    then 'tech'
              when 'reporter' then 'read_only'
              else null
            end::public.company_role;

  if mapped is null then
    raise exception
      'Unknown role %. Valid roles are: admin, manager, office, agent, reporter.',
      new.role
      using errcode = '22023';
  end if;

  -- Any request arriving over PostgREST must be an owner. Do not delegate this
  -- to guard_role_escalation on profiles: that trigger deliberately exempts a
  -- session with no company_id, which is exactly what an anonymous caller is.
  if session_role in ('anon', 'authenticated')
     and not public.has_company_role(array['owner']) then
    raise exception 'only an owner may change a role'
      using errcode = 'insufficient_privilege';
  end if;

  -- This trigger is SECURITY DEFINER and the INSERT path never scans profiles,
  -- so RLS on profiles is not consulted at all. Without this check an owner of
  -- one tenant could re-role a profile in another tenant by POSTing that
  -- user_id to the user_roles compat view.
  select company_id into target_company from public.profiles where id = new.user_id;

  if target_company is null then
    raise exception 'no such user: %', new.user_id
      using errcode = 'no_data_found';
  end if;

  if caller_company is not null and target_company is distinct from caller_company then
    raise exception 'cross-tenant role change rejected: caller tenant is %, target is %',
      caller_company, target_company
      using errcode = 'insufficient_privilege';
  end if;

  update public.profiles set role = mapped where id = new.user_id;
  return new;
end
$function$;

-- Views were missed by the relkind='r' loop in the previous migration.
do $$
declare v text;
begin
  for v in
    select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('v', 'm') order by 1
  loop
    execute format('revoke truncate, references, trigger on public.%I from anon, authenticated', v);
    execute format('revoke insert, update, delete on public.%I from anon', v);
  end loop;
end $$;

alter default privileges in schema public
  revoke truncate, references, trigger on tables from anon, authenticated;
