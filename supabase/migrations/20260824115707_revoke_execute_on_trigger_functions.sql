-- Trigger functions were reachable as REST RPCs.
--
-- Every compat-layer trigger function (19 of them) had EXECUTE for both `anon`
-- and `authenticated`, meaning each was exposed at /rest/v1/rpc/<name>. Several
-- are SECURITY DEFINER. Postgres refuses to run a trigger function called
-- directly, so the practical risk is low -- but it is needless surface on
-- privileged code, and it is what the linter flags.
--
-- The trigger system does NOT consult these grants, so revoking changes no
-- behaviour. Done as a set rather than by name so the whole class is closed at
-- once, including the two I added earlier in this session.
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    join pg_type t on t.oid = p.prorettype
    where n.nspname = 'public' and t.typname = 'trigger'
  loop
    execute format('revoke all on function %s from anon, authenticated, public', f.sig);
  end loop;
end $$;;
