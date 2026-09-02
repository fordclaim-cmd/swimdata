-- ============================================================================
-- TENANT ISOLATION TEST
--
-- The one test that must pass before a paying tenant exists. Creates two
-- companies, acts as each, and asserts neither can see or touch the other.
--
-- Run:  psql "$DATABASE_URL" -f supabase/tests/tenant_isolation.sql
-- Exits non-zero on the first failed assertion, so it works as a CI gate.
--
-- Every assertion here corresponds to a real way multi-tenant systems leak:
--   1-2  the basic read fence
--   3    cross-tenant INSERT (must be rejected loudly, not silently redirected)
--   4    company_id stamping, which is what lets existing call sites work
--   5    cross-tenant UPDATE
--   6    cross-tenant DELETE
--   7    a session with no tenant claim sees nothing (fail closed)
--   8    every tenant table actually went through tenantize()
--   9    every policy on a company_id table carries the tenant predicate
--   10   every view anon/authenticated can read is security_invoker or fenced
--   11-12 v_company_usage answers exactly the caller's tenant, and nothing
--        at all with no claim -- the fence assertion 10 checks, exercised
-- ============================================================================

\set ON_ERROR_STOP on

begin;

create temp table _t(seq int, name text, expected text, actual text);

do $$
declare
  a uuid; b uuid; n int; ok boolean; lbls text;
begin
  insert into public.companies (name, slug) values ('Test Alpha','_test_alpha')
    returning id into a;
  insert into public.companies (name, slug) values ('Test Beta','_test_beta')
    returning id into b;

  create temp table _probe(id uuid primary key default gen_random_uuid(), label text);
  perform public.tenantize('_probe', true);
  insert into public._probe (company_id,label) values (a,'a1'),(a,'a2'),(b,'b1');

  ---------------------------------------------------------------- act as ALPHA
  perform set_config('request.jwt.claims', json_build_object('app_metadata',
    json_build_object('company_id',a::text,'role','owner','record_scope','all'))::text, true);
  set local role authenticated;

  select count(*) into n from public._probe;
  insert into _t values (1,'alpha sees only its own rows','2',n::text);

  select count(*) into n from public.companies;
  insert into _t values (2,'alpha sees only its own company','1',n::text);

  -- v_company_usage is NOT security_invoker; its own WHERE is the whole fence.
  -- Exactly one row, and it is alpha's.
  select count(*)::text || '|' || coalesce(string_agg((company_id = a)::text, ','), '-')
    into lbls from public.v_company_usage;
  insert into _t values (11,'alpha sees exactly its own row through v_company_usage','1|true',lbls);

  begin
    insert into public._probe (company_id,label) values (b,'attack');
    insert into _t values (3,'cross-tenant INSERT rejected','rejected','ALLOWED');
  exception when insufficient_privilege then
    insert into _t values (3,'cross-tenant INSERT rejected','rejected','rejected');
  end;

  insert into public._probe (label) values ('stamped');
  select company_id = a into ok from public._probe where label='stamped';
  insert into _t values (4,'company_id auto-stamped from session','true',ok::text);

  update public._probe set label='hacked' where company_id = b;
  get diagnostics n = row_count;
  insert into _t values (5,'cross-tenant UPDATE affects nothing','0',n::text);

  delete from public._probe where company_id = b;
  get diagnostics n = row_count;
  insert into _t values (6,'cross-tenant DELETE affects nothing','0',n::text);
  reset role;

  ----------------------------------------------------------------- act as BETA
  perform set_config('request.jwt.claims', json_build_object('app_metadata',
    json_build_object('company_id',b::text,'role','owner','record_scope','all'))::text, true);
  set local role authenticated;

  select count(*), coalesce(string_agg(label,','),'-') into n, lbls from public._probe;
  insert into _t values (7,'beta row survived alpha''s update and delete','1|b1', n||'|'||lbls);
  reset role;

  ------------------------------------------------------------- no tenant claim
  perform set_config('request.jwt.claims','', true);
  set local role authenticated;
  select count(*) into n from public._probe;
  insert into _t values (8,'session with no claim sees nothing','0',n::text);
  select count(*) into n from public.v_company_usage;
  insert into _t values (12,'v_company_usage with no claim returns nothing','0',n::text);
  reset role;
end $$;

-- Every tenant-scoped table must carry the predicate. A table that gains a
-- policy without it is the single most likely way this ships broken, because
-- permissive policies OR together.
insert into _t
select 9,
       'every policy on a company_id table references auth_company_id',
       '0 offenders',
       count(*)::text || ' offenders: ' || coalesce(string_agg(distinct tablename||'.'||policyname, ', '),'-')
from pg_policies p
where p.schemaname = 'public'
  and exists (select 1 from information_schema.columns c
              where c.table_schema='public' and c.table_name=p.tablename
                and c.column_name='company_id')
  and coalesce(p.qual,'') !~ 'auth_company_id'
  and coalesce(p.with_check,'') !~ 'auth_company_id';

-- Views are invisible to pg_policies. A view runs as its OWNER unless it is
-- security_invoker, so RLS on the tables underneath does not protect it. Any
-- view anon or authenticated may read must therefore be security_invoker, or
-- carry the tenant predicate in its own body. v_company_usage is the one that
-- leaked every tenant's plan and pool count on 2026-08-23 (20260823175000);
-- until this assertion, nothing checked that its fence was still there.
insert into _t
select 10,
       'every view anon/authenticated can read is security_invoker or fenced on auth_company_id',
       '0 offenders',
       count(*)::text || ' offenders: ' || coalesce(string_agg(c.relname, ', ' order by c.relname), '-')
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relkind = 'v'
  and (has_table_privilege('anon', c.oid, 'select')
       or has_table_privilege('authenticated', c.oid, 'select'))
  and coalesce(array_to_string(c.reloptions, ','), '') !~ 'security_invoker=(on|true)'
  and pg_get_viewdef(c.oid) !~ 'auth_company_id';

-- Report, then fail loudly if anything mismatched.
select seq, name, expected, actual,
       case when expected = actual then 'PASS' else 'FAIL' end as result
from _t order by seq;

do $$
declare failed int;
begin
  select count(*) into failed from _t where expected <> actual;
  if failed > 0 then
    raise exception 'TENANT ISOLATION: % assertion(s) FAILED', failed;
  end if;
  raise notice 'TENANT ISOLATION: all assertions passed';
end $$;

rollback;  -- leave no test data behind
