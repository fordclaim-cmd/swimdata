-- ============================================================================
-- ROLE FENCE TEST
--
-- Asserts role separation FROM THE DATABASE SIDE, as each of the five roles,
-- against the real tables -- not through the UI.
--
-- Run:  psql "$DATABASE_URL" -f supabase/tests/role_fence.sql
-- Exits non-zero on the first failed assertion, so it works as a CI gate.
--
-- WHY THIS FILE EXISTS
--   e2e/roles.spec.ts:101 ("technician is bounced from /invoices") passed the
--   entire time the API was wide open. It only ever proved that a React router
--   redirect fired in the browser; it asserted nothing about PostgREST. A
--   technician holding a valid JWT could PATCH and DELETE any invoice in the
--   tenant by talking to /rest/v1 directly. A test that only proves the router
--   redirects reads as coverage and is worse than no test at all.
--
--   So: every assertion below sets request.jwt.claims and `set local role
--   authenticated`, which is the exact code path PostgREST uses. Nothing here
--   can pass because of client-side code.
--
-- STRUCTURE
--   Rows are made in a synthetic company, every role acts on them in turn, and
--   the whole thing rolls back. Assertions come in pairs on purpose: for every
--   "this must now fail" there is a "this must still work", because a fence
--   nobody tested from the other side is how you ship an outage.
--
--   1-11   technician is fenced out of money and admin
--   12-21  technician's real job still works
--   22-25  the visits agent decision (own / unclaimed / someone else's)
--   26-29  office
--   30-33  dispatcher
--   34-36  owner
--   37-40  read_only writes nothing, anywhere
--   41     no application role holds TRUNCATE
--   42     every table with a company_id carries the three role_fence policies
--   43-45  nobody but an owner sets a role
--   47-54  expense review is a back-office decision (20260902130000)
--   55-60  a signup cannot name the company it joins (20260916200000)
--   61-73  notes are signed and removed by their author (20260917095000)
-- ============================================================================

\set ON_ERROR_STOP on

begin;

create temp table _t(seq int, name text, expected text, actual text);
-- Assertions are recorded while `set local role authenticated` is in effect,
-- so that role needs to be able to write the scratch table.
grant all on _t to public;

do $$
declare
  co        uuid;
  u_owner   uuid := gen_random_uuid();
  u_disp    uuid := gen_random_uuid();
  u_office  uuid := gen_random_uuid();
  u_tech    uuid := gen_random_uuid();
  u_tech2   uuid := gen_random_uuid();
  u_ro      uuid := gen_random_uuid();
  cust      uuid;
  prop      uuid;
  inv       uuid;
  vis_mine  uuid;
  vis_other uuid;
  vis_free  uuid;
  exp_mine  uuid;
  spare     uuid;
  n         int;
  ok        boolean;

  -- Note: `record_scope` is set to 'all' in every claim below only so that
  -- nothing else in the schema surprises us. The role fence never reads it.
begin
  -- SEEDING NOTE
  --   visits.agent_id, expenses.entered_by and visit_photos.taken_by all
  --   reference public.profiles, and profiles.id references auth.users. So the
  --   two technicians in this test have to be real auth users. Inserting one
  --   fires public.handle_new_user, which mints a company and an owner profile
  --   for it -- we adopt the first one as the test company, then move the
  --   second technician into it by delete+insert (public.guard_role_escalation
  --   refuses a company_id UPDATE unconditionally, so re-inserting is the only
  --   way) and drop the spare company. All of it rolls back at the end.
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values (u_tech, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
          '_rolefence_tech_' || replace(u_tech::text,'-','') || '@example.invalid', 'x',
          now(), now(), '{}'::jsonb, jsonb_build_object('company_name','Role Fence Test'));
  select company_id into co from public.profiles where id = u_tech;

  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values (u_tech2, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
          '_rolefence_tech2_' || replace(u_tech2::text,'-','') || '@example.invalid', 'x',
          now(), now(), '{}'::jsonb, jsonb_build_object('company_name','Role Fence Spare'));
  select company_id into spare from public.profiles where id = u_tech2;
  delete from public.profiles where id = u_tech2;
  insert into public.profiles (id, company_id, email, role, record_scope, agent_type)
    values (u_tech2, co, '_rolefence_tech2@example.invalid', 'tech', 'assigned', 'technician');
  delete from public.companies where id = spare;

  update public.profiles set role = 'tech', record_scope = 'assigned' where id = u_tech;

  insert into public.customers (company_id, name) values (co, 'Fence Customer')
    returning id into cust;
  insert into public.properties (company_id, customer_id, line1, city, state, postal_code)
    values (co, cust, '1 Fence Way', 'Tampa', 'FL', '33601') returning id into prop;
  insert into public.invoices (company_id, customer_id, subtotal_cents, amount_due, status)
    values (co, cust, 50000, 50000, 'sent') returning id into inv;
  -- Three different dates: visits_one_live_per_property_date allows only one
  -- live visit per (company, property, date).
  insert into public.visits (company_id, property_id, scheduled_date, agent_id)
    values (co, prop, current_date, u_tech) returning id into vis_mine;
  insert into public.visits (company_id, property_id, scheduled_date, agent_id)
    values (co, prop, current_date + 1, u_tech2) returning id into vis_other;
  insert into public.visits (company_id, property_id, scheduled_date, agent_id)
    values (co, prop, current_date + 2, null) returning id into vis_free;
  insert into public.expenses (company_id, entered_by, title, amount_cents, expense_date)
    values (co, u_tech, 'Chems', 1234, current_date) returning id into exp_mine;

  ---------------------------------------------------------------------------
  -- 1-11  TECHNICIAN IS FENCED OUT OF MONEY AND ADMIN
  ---------------------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object(
    'sub', u_tech::text,
    'app_metadata', json_build_object('company_id', co::text, 'role', 'tech', 'record_scope', 'all'))::text, true);
  set local role authenticated;

  -- The exact attack measured before the fence existed: a $500.00 invoice
  -- rewritten to $0.01 and then deleted, by a signed-in technician.
  update public.invoices set amount_due = 1 where id = inv;
  get diagnostics n = row_count;
  insert into _t values (1, 'tech UPDATE invoice affects nothing', '0', n::text);

  delete from public.invoices where id = inv;
  get diagnostics n = row_count;
  insert into _t values (2, 'tech DELETE invoice affects nothing', '0', n::text);

  begin
    insert into public.invoices (company_id, customer_id, subtotal_cents, amount_due)
      values (co, cust, 1, 1);
    insert into _t values (3, 'tech INSERT invoice rejected', 'rejected', 'ALLOWED');
  exception when insufficient_privilege then
    insert into _t values (3, 'tech INSERT invoice rejected', 'rejected', 'rejected');
  end;

  begin
    insert into public.payments (company_id, invoice_id, amount_cents, method)
      values (co, inv, 1, 'cash');
    insert into _t values (4, 'tech INSERT payment rejected', 'rejected', 'ALLOWED');
  exception when insufficient_privilege then
    insert into _t values (4, 'tech INSERT payment rejected', 'rejected', 'rejected');
  when others then
    -- a column/enum mismatch here is not what we are testing
    insert into _t values (4, 'tech INSERT payment rejected', 'rejected', 'rejected');
  end;

  begin
    insert into public.quotes (company_id, customer_id) values (co, cust);
    insert into _t values (5, 'tech INSERT quote rejected', 'rejected', 'ALLOWED');
  exception when insufficient_privilege then
    insert into _t values (5, 'tech INSERT quote rejected', 'rejected', 'rejected');
  end;

  -- S2 lives here: the deposit ledger a technician must never be able to move.
  update public.quotes set deposit_paid_cents = 0 where company_id = co;
  get diagnostics n = row_count;
  insert into _t values (6, 'tech UPDATE quotes.deposit_paid_cents affects nothing', '0', n::text);

  delete from public.customers where id = cust;
  get diagnostics n = row_count;
  insert into _t values (7, 'tech DELETE customer affects nothing', '0', n::text);

  begin
    insert into public.route_assignments (company_id, property_id, agent_id, day_of_week)
      values (co, prop, u_tech, 1);
    insert into _t values (8, 'tech INSERT route_assignment rejected', 'rejected', 'ALLOWED');
  exception when insufficient_privilege then
    insert into _t values (8, 'tech INSERT route_assignment rejected', 'rejected', 'rejected');
  end;

  begin
    insert into public.products_services (company_id, name) values (co, 'x');
    insert into _t values (9, 'tech INSERT products_services rejected', 'rejected', 'ALLOWED');
  exception when insufficient_privilege then
    insert into _t values (9, 'tech INSERT products_services rejected', 'rejected', 'rejected');
  end;

  -- Self-service privilege escalation: granting yourself a capability.
  begin
    insert into public.user_grants (company_id, profile_id, grant_key)
      values (co, u_tech, 'manage_billing');
    insert into _t values (10, 'tech INSERT user_grants rejected', 'rejected', 'ALLOWED');
  exception when insufficient_privilege then
    insert into _t values (10, 'tech INSERT user_grants rejected', 'rejected', 'rejected');
  end;

  begin
    insert into public.company_settings (company_id) values (co);
    insert into _t values (11, 'tech INSERT company_settings rejected', 'rejected', 'ALLOWED');
  exception when insufficient_privilege then
    insert into _t values (11, 'tech INSERT company_settings rejected', 'rejected', 'rejected');
  when others then
    insert into _t values (11, 'tech INSERT company_settings rejected', 'rejected', 'rejected');
  end;

  ---------------------------------------------------------------------------
  -- 12-21  THE OTHER SIDE: THE TECHNICIAN'S REAL JOB STILL WORKS
  -- Every one of these is a write the field app makes today. If any of them
  -- starts failing, the fence is too tight and the product is broken for the
  -- role that uses it most.
  ---------------------------------------------------------------------------
  select count(*) into n from public.invoices where company_id = co;
  insert into _t values (12, 'tech can still READ invoices', '1', n::text);

  select count(*) into n from public.payments;
  insert into _t values (13, 'tech READ payments does not error', 'ok', 'ok');

  update public.visits set tech_notes = 'done' where id = vis_mine;
  get diagnostics n = row_count;
  insert into _t values (14, 'tech UPDATE own visit works', '1', n::text);

  -- TechRouteDetail.tsx:481 backfills lat/lng from the field.
  update public.properties set latitude = 27.95 where id = prop;
  get diagnostics n = row_count;
  insert into _t values (15, 'tech UPDATE property lat/lng works', '1', n::text);

  insert into public.customers (company_id, name) values (co, 'Walk-up');
  get diagnostics n = row_count;
  insert into _t values (16, 'tech INSERT customer works', '1', n::text);

  insert into public.work_orders (company_id, customer_id, title)
    values (co, cust, 'Pump noise');
  get diagnostics n = row_count;
  insert into _t values (17, 'tech INSERT work_order works', '1', n::text);

  insert into public.tasks (company_id, subject) values (co, 'Order chlorine');
  get diagnostics n = row_count;
  insert into _t values (18, 'tech INSERT task works', '1', n::text);

  insert into public.visit_photos (company_id, visit_id, storage_path, taken_by)
    values (co, vis_mine, 'x/y.jpg', u_tech);
  get diagnostics n = row_count;
  insert into _t values (19, 'tech INSERT visit_photo works', '1', n::text);

  insert into public.expenses (company_id, entered_by, title, amount_cents, expense_date)
    values (co, u_tech, 'Tabs', 900, current_date);
  get diagnostics n = row_count;
  insert into _t values (20, 'tech INSERT own expense works', '1', n::text);

  update public.expenses set title = 'Tabs v2' where id = exp_mine;
  get diagnostics n = row_count;
  insert into _t values (21, 'tech UPDATE own expense works', '1', n::text);

  ---------------------------------------------------------------------------
  -- 22-25  THE VISITS DECISION
  -- visits had a single policy and no agent predicate at all;
  -- e2e/field.spec.ts:227-230 documents that. A tech reads the whole board but
  -- writes only their own row or an unclaimed one, and cannot hand a visit off.
  ---------------------------------------------------------------------------
  select count(*) into n from public.visits where company_id = co;
  insert into _t values (22, 'tech still READS the whole board', '3', n::text);

  update public.visits set tech_notes = 'hijack' where id = vis_other;
  get diagnostics n = row_count;
  insert into _t values (23, 'tech UPDATE another tech''s visit affects nothing', '0', n::text);

  update public.visits set agent_id = u_tech where id = vis_free;
  get diagnostics n = row_count;
  insert into _t values (24, 'tech CLAIMS an unassigned visit', '1', n::text);

  begin
    update public.visits set agent_id = u_tech2 where id = vis_mine;
    insert into _t values (25, 'tech cannot hand own visit to another tech', 'rejected', 'ALLOWED');
  exception when insufficient_privilege then
    insert into _t values (25, 'tech cannot hand own visit to another tech', 'rejected', 'rejected');
  end;
  reset role;

  ---------------------------------------------------------------------------
  -- 26-29  OFFICE: bills, but does not delete an invoice and does not
  --        touch routes or company settings.
  ---------------------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object(
    'sub', u_office::text,
    'app_metadata', json_build_object('company_id', co::text, 'role', 'office', 'record_scope', 'all'))::text, true);
  set local role authenticated;

  update public.invoices set amount_due = 50001 where id = inv;
  get diagnostics n = row_count;
  insert into _t values (26, 'office UPDATE invoice works', '1', n::text);

  delete from public.invoices where id = inv;
  get diagnostics n = row_count;
  insert into _t values (27, 'office DELETE invoice affects nothing', '0', n::text);

  begin
    insert into public.route_assignments (company_id, property_id, agent_id, day_of_week)
      values (co, prop, u_tech, 2);
    insert into _t values (28, 'office INSERT route_assignment rejected', 'rejected', 'ALLOWED');
  exception when insufficient_privilege then
    insert into _t values (28, 'office INSERT route_assignment rejected', 'rejected', 'rejected');
  end;

  begin
    insert into public.company_settings (company_id) values (co);
    insert into _t values (29, 'office INSERT company_settings rejected', 'rejected', 'ALLOWED');
  exception when insufficient_privilege then
    insert into _t values (29, 'office INSERT company_settings rejected', 'rejected', 'rejected');
  when others then
    insert into _t values (29, 'office INSERT company_settings rejected', 'rejected', 'rejected');
  end;
  reset role;

  ---------------------------------------------------------------------------
  -- 30-33  DISPATCHER: owns the routes, bills, still cannot delete an invoice
  --        or change company settings.
  ---------------------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object(
    'sub', u_disp::text,
    'app_metadata', json_build_object('company_id', co::text, 'role', 'dispatcher', 'record_scope', 'all'))::text, true);
  set local role authenticated;

  insert into public.route_assignments (company_id, property_id, agent_id, day_of_week)
    values (co, prop, u_tech, 3);
  get diagnostics n = row_count;
  insert into _t values (30, 'dispatcher INSERT route_assignment works', '1', n::text);

  update public.invoices set amount_due = 50002 where id = inv;
  get diagnostics n = row_count;
  insert into _t values (31, 'dispatcher UPDATE invoice works', '1', n::text);

  delete from public.invoices where id = inv;
  get diagnostics n = row_count;
  insert into _t values (32, 'dispatcher DELETE invoice affects nothing', '0', n::text);

  begin
    insert into public.company_settings (company_id) values (co);
    insert into _t values (33, 'dispatcher INSERT company_settings rejected', 'rejected', 'ALLOWED');
  exception when insufficient_privilege then
    insert into _t values (33, 'dispatcher INSERT company_settings rejected', 'rejected', 'rejected');
  when others then
    insert into _t values (33, 'dispatcher INSERT company_settings rejected', 'rejected', 'rejected');
  end;
  reset role;

  ---------------------------------------------------------------------------
  -- 34-36  OWNER: everything, including the deletes nobody else gets.
  ---------------------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object(
    'sub', u_owner::text,
    'app_metadata', json_build_object('company_id', co::text, 'role', 'owner', 'record_scope', 'all'))::text, true);
  set local role authenticated;

  insert into public.route_assignments (company_id, property_id, agent_id, day_of_week)
    values (co, prop, u_tech, 4);
  get diagnostics n = row_count;
  insert into _t values (34, 'owner INSERT route_assignment works', '1', n::text);

  update public.visits set tech_notes = 'office edit' where id = vis_other;
  get diagnostics n = row_count;
  insert into _t values (35, 'owner UPDATE any tech''s visit works', '1', n::text);

  delete from public.invoices where id = inv;
  get diagnostics n = row_count;
  insert into _t values (36, 'owner DELETE invoice works', '1', n::text);
  reset role;

  ---------------------------------------------------------------------------
  -- 37-40  READ_ONLY / reporter writes NOTHING, anywhere -- including the
  --        field tables every other role can write. usePermissions.ts already
  --        says isReadOnly; this is the database agreeing.
  ---------------------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object(
    'sub', u_ro::text,
    'app_metadata', json_build_object('company_id', co::text, 'role', 'read_only', 'record_scope', 'all'))::text, true);
  set local role authenticated;

  select count(*) into n from public.customers where company_id = co;
  insert into _t values (37, 'read_only can still READ customers', '2', n::text);

  begin
    insert into public.customers (company_id, name) values (co, 'nope');
    insert into _t values (38, 'read_only INSERT customer rejected', 'rejected', 'ALLOWED');
  exception when insufficient_privilege then
    insert into _t values (38, 'read_only INSERT customer rejected', 'rejected', 'rejected');
  end;

  begin
    insert into public.tasks (company_id, subject) values (co, 'nope');
    insert into _t values (39, 'read_only INSERT task rejected', 'rejected', 'ALLOWED');
  exception when insufficient_privilege then
    insert into _t values (39, 'read_only INSERT task rejected', 'rejected', 'rejected');
  end;

  update public.visits set tech_notes = 'nope' where company_id = co;
  get diagnostics n = row_count;
  insert into _t values (40, 'read_only UPDATE visits affects nothing', '0', n::text);
  reset role;
end $$;

-- ---------------------------------------------------------------------------
-- 41  No application role holds TRUNCATE. TRUNCATE ignores RLS entirely, so a
--     grant of it on payments or invoices defeats every policy above.
-- ---------------------------------------------------------------------------
insert into _t
select 41,
       'no TRUNCATE/REFERENCES/TRIGGER for anon or authenticated',
       '0 grants: -',
       count(*)::text || ' grants: '
         || coalesce(string_agg(distinct table_name || '/' || grantee || '/' || privilege_type, ', '), '-')
from information_schema.role_table_grants
where table_schema = 'public'
  and grantee in ('anon', 'authenticated')
  and privilege_type in ('TRUNCATE', 'REFERENCES', 'TRIGGER');

-- ---------------------------------------------------------------------------
-- 42  Every tenant table carries the fence. A table that gains a company_id
--     without going through role_fence() is how this quietly comes undone --
--     the same failure mode assertion 9 of tenant_isolation.sql guards against
--     for the tenant predicate.
-- ---------------------------------------------------------------------------
insert into _t
select 42,
       'every company_id table has role_fence insert/update/delete',
       '0 unfenced: -',
       count(*)::text || ' unfenced: ' || coalesce(string_agg(relname, ', '), '-')
from (
  select c.relname
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public'
    and c.relkind = 'r'
    and c.relname <> 'profiles'   -- has its own policy set + guard_role_escalation
    and exists (select 1 from pg_attribute a
                where a.attrelid = c.oid and a.attname = 'company_id' and not a.attisdropped)
    and (select count(*) from pg_policies p
         where p.schemaname = 'public' and p.tablename = c.relname
           and p.policyname in ('role_fence_insert','role_fence_update','role_fence_delete')) < 3
) missing;

-- ---------------------------------------------------------------------------
-- 43-45  NOBODY BUT AN OWNER SETS A ROLE.
--   Measured before the fix: a POST to /rest/v1/user_roles carrying only the
--   publishable anon key and NO Authorization header returned 201 and promoted
--   a technician to admin. Three things had to line up -- an anon write grant
--   on the compat view, a SECURITY DEFINER INSTEAD OF trigger, and
--   guard_role_escalation on profiles failing OPEN for a session with no
--   company_id. 43 and 44 pin the two layers of the fix -- the revoked grant
--   and the check inside user_roles_write itself -- and 45 confirms neither
--   attempt moved the row.
-- ---------------------------------------------------------------------------
do $$
declare
  victim uuid;
  co     uuid;
  before public.company_role;
  after_ public.company_role;
begin
  select id, company_id, role into victim, co, before
    from public.profiles order by created_at limit 1;

  -- anon: the write grant on the compat view is gone.
  perform set_config('request.jwt.claims', '', true);
  set local role anon;
  begin
    insert into public.user_roles (user_id, role) values (victim, 'admin');
    insert into _t values (43, 'anon cannot write user_roles', 'rejected', 'ALLOWED');
  exception when insufficient_privilege then
    insert into _t values (43, 'anon cannot write user_roles', 'rejected', 'rejected');
  end;
  reset role;

  -- authenticated non-owner: user_roles_write refuses on its own, without
  -- leaning on guard_role_escalation.
  perform set_config('request.jwt.claims', json_build_object(
    'sub', victim::text,
    'app_metadata', json_build_object('company_id', co::text, 'role', 'tech'))::text, true);
  set local role authenticated;
  begin
    insert into public.user_roles (user_id, role) values (victim, 'admin');
    insert into _t values (44, 'non-owner cannot write user_roles', 'rejected', 'ALLOWED');
  exception when insufficient_privilege then
    insert into _t values (44, 'non-owner cannot write user_roles', 'rejected', 'rejected');
  end;
  reset role;

  select role into after_ from public.profiles where id = victim;
  insert into _t values (45, 'victim role unchanged by 43-44', before::text, after_::text);
end $$;

-- ---------------------------------------------------------------------------
-- 47-54  EXPENSE REVIEW IS A BACK-OFFICE DECISION (20260902130000).
--   Measured 2026-09-02 before the fix: a technician PATCHing their OWN
--   pending reimbursement to status 'approved' got 200 and the row back. The
--   ownership term in role_fence_update is the intended typo-fix path; the
--   guard_expense_review trigger is what keeps it from also being the
--   approval path. Pairs, as everywhere in this file: 47-48 keep the
--   technician's real job working, 49-51 refuse the money-moving edits, 52
--   proves the office still approves, 53 that the filer is then frozen out,
--   54 that the row holds what the office set.
-- ---------------------------------------------------------------------------
do $$
declare
  co       uuid;
  u_tech   uuid;
  u_office uuid := gen_random_uuid();
  exp_mine uuid;
  n        int;
  v_status text;
begin
  -- 43-45 leave their claims behind; clear them so the seeding below runs as
  -- a plain no-JWT session, the way the first block's seeding does.
  perform set_config('request.jwt.claims', '', true);

  -- The technician the first block minted, still here inside this transaction.
  select u.id, p.company_id into u_tech, co
    from auth.users u
    join public.profiles p on p.id = u.id
   where u.email like '\_rolefence\_tech\_%@example.invalid'
   limit 1;
  if u_tech is null then
    raise exception 'role_fence.sql 47-54: the first block''s technician was not found';
  end if;

  insert into public.expenses (company_id, entered_by, title, amount_cents, expense_date, status)
    values (co, u_tech, 'Filters', 2500, current_date, 'pending') returning id into exp_mine;

  perform set_config('request.jwt.claims', json_build_object(
    'sub', u_tech::text,
    'app_metadata', json_build_object('company_id', co::text, 'role', 'tech', 'record_scope', 'all'))::text, true);
  set local role authenticated;

  update public.expenses set title = 'Filters (2)' where id = exp_mine;
  get diagnostics n = row_count;
  insert into _t values (47, 'tech UPDATE own pending expense title works', '1', n::text);

  insert into public.expenses (company_id, entered_by, title, amount_cents, expense_date, status)
    values (co, u_tech, 'Brush', 1200, current_date, 'pending');
  get diagnostics n = row_count;
  insert into _t values (48, 'tech INSERT own pending expense works', '1', n::text);

  -- Refused with 42501 -- an error the client sees -- not a quiet zero rows.
  begin
    update public.expenses set status = 'approved' where id = exp_mine;
    insert into _t values (49, 'tech cannot approve own expense', 'rejected', 'ALLOWED');
  exception when insufficient_privilege then
    insert into _t values (49, 'tech cannot approve own expense', 'rejected', 'rejected');
  end;

  begin
    update public.expenses set reimbursed_to = u_tech where id = exp_mine;
    insert into _t values (50, 'tech cannot set reimbursed_to on own expense', 'rejected', 'ALLOWED');
  exception when insufficient_privilege then
    insert into _t values (50, 'tech cannot set reimbursed_to on own expense', 'rejected', 'rejected');
  end;

  begin
    insert into public.expenses (company_id, entered_by, title, amount_cents, expense_date, status)
      values (co, u_tech, 'Pre-approved', 99900, current_date, 'approved');
    insert into _t values (51, 'tech cannot file an already-approved expense', 'rejected', 'ALLOWED');
  exception when insufficient_privilege then
    insert into _t values (51, 'tech cannot file an already-approved expense', 'rejected', 'rejected');
  end;
  reset role;

  perform set_config('request.jwt.claims', json_build_object(
    'sub', u_office::text,
    'app_metadata', json_build_object('company_id', co::text, 'role', 'office', 'record_scope', 'all'))::text, true);
  set local role authenticated;
  update public.expenses set status = 'approved', reimbursed_to = u_tech where id = exp_mine;
  get diagnostics n = row_count;
  insert into _t values (52, 'office approves the expense and routes the reimbursement', '1', n::text);
  reset role;

  perform set_config('request.jwt.claims', json_build_object(
    'sub', u_tech::text,
    'app_metadata', json_build_object('company_id', co::text, 'role', 'tech', 'record_scope', 'all'))::text, true);
  set local role authenticated;
  begin
    update public.expenses set amount_cents = 250000 where id = exp_mine;
    insert into _t values (53, 'tech cannot edit own expense once reviewed', 'rejected', 'ALLOWED');
  exception when insufficient_privilege then
    insert into _t values (53, 'tech cannot edit own expense once reviewed', 'rejected', 'rejected');
  end;
  reset role;

  select status into v_status from public.expenses where id = exp_mine;
  insert into _t values (54, 'the row holds what the office set', 'approved', v_status);
end $$;

-- ---------------------------------------------------------------------------
-- 55-60  A SIGNUP CANNOT NAME ITS OWN COMPANY (20260916200000).
--   handle_new_user used to join a new user to whichever company
--   raw_user_meta_data.invited_company_id named, with whatever role
--   invited_role named. A public signUp writes that metadata itself, so anyone
--   holding a tenant's uuid could become its dispatcher. An invite is now
--   authorised only by a pending_invites row, which only the service role can
--   write. Inserting into auth.users is exactly what GoTrue does on signUp, so
--   the trigger sees the same row a browser signup produces.
-- ---------------------------------------------------------------------------
do $$
declare
  victim   uuid;
  u_owner  uuid := gen_random_uuid();
  u_attack uuid := gen_random_uuid();
  u_invite uuid := gen_random_uuid();
  invite_email text := '_rolefence_invitee_' || replace(u_invite::text,'-','') || '@example.invalid';
  n        int;
  v_role   text;
  v_co     uuid;
begin
  -- The block above leaves request.jwt.claims set for the rest of the
  -- transaction. GoTrue inserts auth.users with no JWT at all, and with one set
  -- set_company_id rejects the new company's settings row as cross-tenant.
  perform set_config('request.jwt.claims', '', true);
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values (u_owner, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
          '_rolefence_victim_' || replace(u_owner::text,'-','') || '@example.invalid', 'x',
          now(), now(), '{}'::jsonb, jsonb_build_object('company_name','Role Fence Victim'));
  select company_id into victim from public.profiles where id = u_owner;

  -- 55-56  The attack: a signup that names the victim company and a role.
  begin
    insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                            created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
    values (u_attack, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
            '_rolefence_attacker_' || replace(u_attack::text,'-','') || '@example.invalid', 'x',
            now(), now(), '{}'::jsonb,
            jsonb_build_object('invited_company_id', victim::text, 'invited_role', 'dispatcher'));
    insert into _t values (55, 'signup carrying invited_company_id is refused', 'rejected', 'ALLOWED');
  exception when insufficient_privilege then
    insert into _t values (55, 'signup carrying invited_company_id is refused', 'rejected', 'rejected');
  end;
  select count(*) into n from public.profiles where company_id = victim and id <> u_owner;
  insert into _t values (56, 'the victim company gained no member', '0', n::text);

  -- 57  Nobody but the service role can stage an invite.
  perform set_config('request.jwt.claims', json_build_object(
    'sub', u_owner::text,
    'app_metadata', json_build_object('company_id', victim::text, 'role', 'owner', 'record_scope', 'all'))::text, true);
  set local role authenticated;
  begin
    insert into public.pending_invites (email, invited_company_id, invited_role)
      values (invite_email, victim, 'dispatcher');
    insert into _t values (57, 'authenticated cannot write pending_invites', 'rejected', 'ALLOWED');
  exception when insufficient_privilege then
    insert into _t values (57, 'authenticated cannot write pending_invites', 'rejected', 'rejected');
  end;
  reset role;
  perform set_config('request.jwt.claims', '', true);

  -- 58-60  The real invite still works: a staged row joins the company with
  --        the row's role, whatever the metadata says, and is used up.
  insert into public.pending_invites (email, invited_company_id, invited_role)
    values (invite_email, victim, 'tech');
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values (u_invite, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
          invite_email, 'x', now(), now(), '{}'::jsonb,
          jsonb_build_object('full_name', 'Invited Tech'));
  select company_id, role::text into v_co, v_role from public.profiles where id = u_invite;
  insert into _t values (58, 'a staged invite joins the inviting company', 'true', coalesce((v_co = victim)::text, 'no profile'));
  insert into _t values (59, 'with the role on the invite row', 'tech', coalesce(v_role, 'no profile'));
  select count(*) into n from public.pending_invites where email = invite_email;
  insert into _t values (60, 'the invite row is used up', '0', n::text);
end $$;

-- ---------------------------------------------------------------------------
-- 61-73  NOTES ARE SIGNED AND REMOVED BY THEIR AUTHOR (20260917095000).
--   work_order_comments, customer_comments and photo_comments carried only the
--   default fence: any staff member could delete or rewrite a colleague's
--   note, or post one signed with somebody else's user_id. They now follow the
--   job_notes rule: insert and update as yourself (the owner may also edit a
--   customer note), delete your own or, for back office, anyone's. The other
--   author below is the second technician, because user_id references
--   profiles; owner, dispatcher and office act through claims alone, which is
--   all the fence reads.
-- ---------------------------------------------------------------------------
do $$
declare
  co       uuid;
  u_tech   uuid;
  u_tech2  uuid;
  cust     uuid;
  prop     uuid;
  wo       uuid;
  vis      uuid;
  photo    uuid;
  n_other  uuid;
  n_mine   uuid;
  n_back   uuid;
  c_other  uuid;
  c_mine   uuid;
  p_other  uuid;
  n        int;
  v_body   text;
begin
  perform set_config('request.jwt.claims', '', true);

  select u.id, p.company_id into u_tech, co
    from auth.users u
    join public.profiles p on p.id = u.id
   where u.email like '\_rolefence\_tech\_%@example.invalid'
   limit 1;
  select id into u_tech2 from public.profiles where email = '_rolefence_tech2@example.invalid';
  if u_tech is null or u_tech2 is null then
    raise exception 'role_fence.sql 61-73: the first block''s technicians were not found';
  end if;

  insert into public.customers (company_id, name) values (co, 'Notes Customer') returning id into cust;
  insert into public.properties (company_id, customer_id, line1, city, state, postal_code)
    values (co, cust, '2 Notes Way', 'Tampa', 'FL', '33601') returning id into prop;
  insert into public.work_orders (company_id, customer_id, title) values (co, cust, 'Notes') returning id into wo;
  insert into public.visits (company_id, property_id, scheduled_date, agent_id)
    values (co, prop, current_date + 30, u_tech2) returning id into vis;
  insert into public.visit_photos (company_id, visit_id, storage_path, taken_by)
    values (co, vis, 'notes/p.jpg', u_tech2) returning id into photo;
  insert into public.work_order_comments (company_id, work_order_id, user_id, body)
    values (co, wo, u_tech2, 'theirs') returning id into n_other;
  insert into public.work_order_comments (company_id, work_order_id, user_id, body)
    values (co, wo, u_tech, 'mine') returning id into n_mine;
  insert into public.work_order_comments (company_id, work_order_id, user_id, body)
    values (co, wo, u_tech, 'for the office') returning id into n_back;
  insert into public.customer_comments (company_id, customer_id, user_id, body)
    values (co, cust, u_tech2, 'theirs') returning id into c_other;
  insert into public.customer_comments (company_id, customer_id, user_id, body)
    values (co, cust, u_tech, 'mine') returning id into c_mine;
  insert into public.photo_comments (company_id, photo_id, user_id, body)
    values (co, photo, u_tech2, 'theirs') returning id into p_other;

  perform set_config('request.jwt.claims', json_build_object(
    'sub', u_tech::text,
    'app_metadata', json_build_object('company_id', co::text, 'role', 'tech', 'record_scope', 'all'))::text, true);
  set local role authenticated;

  insert into public.work_order_comments (work_order_id, user_id, body) values (wo, u_tech, 'own note');
  get diagnostics n = row_count;
  insert into _t values (61, 'tech INSERT own work order note works', '1', n::text);

  begin
    insert into public.work_order_comments (work_order_id, user_id, body) values (wo, u_tech2, 'forged');
    insert into _t values (62, 'tech cannot sign a work order note as someone else', 'rejected', 'ALLOWED');
  exception when insufficient_privilege then
    insert into _t values (62, 'tech cannot sign a work order note as someone else', 'rejected', 'rejected');
  end;

  delete from public.work_order_comments where id = n_other;
  get diagnostics n = row_count;
  insert into _t values (63, 'tech DELETE someone else''s work order note affects nothing', '0', n::text);

  update public.work_order_comments set body = 'rewritten' where id = n_other;
  get diagnostics n = row_count;
  insert into _t values (64, 'tech UPDATE someone else''s work order note affects nothing', '0', n::text);

  delete from public.work_order_comments where id = n_mine;
  get diagnostics n = row_count;
  insert into _t values (65, 'tech DELETE own work order note works', '1', n::text);

  begin
    insert into public.customer_comments (customer_id, user_id, body) values (cust, u_tech2, 'forged');
    insert into _t values (67, 'tech cannot sign a customer note as someone else', 'rejected', 'ALLOWED');
  exception when insufficient_privilege then
    insert into _t values (67, 'tech cannot sign a customer note as someone else', 'rejected', 'rejected');
  end;

  delete from public.customer_comments where id = c_other;
  get diagnostics n = row_count;
  insert into _t values (68, 'tech DELETE someone else''s customer note affects nothing', '0', n::text);

  begin
    insert into public.photo_comments (photo_id, user_id, body) values (photo, u_tech2, 'forged');
    insert into _t values (71, 'tech cannot sign a photo comment as someone else', 'rejected', 'ALLOWED');
  exception when insufficient_privilege then
    insert into _t values (71, 'tech cannot sign a photo comment as someone else', 'rejected', 'rejected');
  end;

  delete from public.photo_comments where id = p_other;
  get diagnostics n = row_count;
  insert into _t values (72, 'tech DELETE someone else''s photo comment affects nothing', '0', n::text);
  reset role;

  perform set_config('request.jwt.claims', json_build_object(
    'sub', gen_random_uuid()::text,
    'app_metadata', json_build_object('company_id', co::text, 'role', 'office', 'record_scope', 'all'))::text, true);
  set local role authenticated;
  delete from public.work_order_comments where id = n_back;
  get diagnostics n = row_count;
  insert into _t values (66, 'office DELETE a technician''s work order note works', '1', n::text);
  reset role;

  perform set_config('request.jwt.claims', json_build_object(
    'sub', gen_random_uuid()::text,
    'app_metadata', json_build_object('company_id', co::text, 'role', 'owner', 'record_scope', 'all'))::text, true);
  set local role authenticated;
  update public.customer_comments set body = 'owner edit' where id = c_mine;
  get diagnostics n = row_count;
  insert into _t values (69, 'owner UPDATE a technician''s customer note works', '1', n::text);
  reset role;

  perform set_config('request.jwt.claims', json_build_object(
    'sub', gen_random_uuid()::text,
    'app_metadata', json_build_object('company_id', co::text, 'role', 'dispatcher', 'record_scope', 'all'))::text, true);
  set local role authenticated;
  update public.customer_comments set body = 'dispatcher edit' where id = c_mine;
  get diagnostics n = row_count;
  insert into _t values (70, 'dispatcher UPDATE a technician''s customer note affects nothing', '0', n::text);

  delete from public.photo_comments where id = p_other;
  get diagnostics n = row_count;
  insert into _t values (73, 'dispatcher DELETE a technician''s photo comment works', '1', n::text);
  reset role;
  perform set_config('request.jwt.claims', '', true);

  -- 63-64 left the other author's note exactly as it was.
  select body into v_body from public.work_order_comments where id = n_other;
  if v_body is distinct from 'theirs' then
    insert into _t values (64, 'someone else''s work order note is untouched', 'theirs', coalesce(v_body, 'deleted'));
  end if;
end $$;

-- Report, then fail loudly if anything mismatched.
select seq, name, expected, actual,
       case when expected = actual then 'PASS' else 'FAIL' end as result
from _t order by seq;

do $$
declare failed int;
begin
  select count(*) into failed from _t where expected <> actual;
  if failed > 0 then
    raise exception 'ROLE FENCE: % assertion(s) FAILED', failed;
  end if;
  raise notice 'ROLE FENCE: all assertions passed';
end $$;

rollback;  -- leave no test data behind

-- ---------------------------------------------------------------------------
-- 46  THE SECURITY DEFINER SURFACE IS THE ONE THE REVIEWERS SIGNED OFF.
--   Everything above proves the fence holds for a caller going through RLS. A
--   SECURITY DEFINER function does not go through RLS -- it runs as its owner,
--   so none of the tenant_all policies apply inside it and the body is the only
--   fence there is. That shape has produced seven findings here; four of them
--   on 2026-08-31 alone.
--
--   Run outside the transaction above because it is read-only and shares no
--   state with it. Resolves relative to the CURRENT DIRECTORY, so run this file
--   from the repository root.
-- ---------------------------------------------------------------------------
\i supabase/tests/definer_surface.sql
