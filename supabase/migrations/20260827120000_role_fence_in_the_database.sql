-- ============================================================================
-- ROLE SEPARATION, IN THE DATABASE
--
-- WHAT WAS WRONG
--   Every operational table carried exactly two policies, tenant_all
--   (PERMISSIVE, ALL) and tenant_fence (RESTRICTIVE, ALL), and BOTH predicates
--   were only `company_id = auth_company_id()`. Not one policy on invoices,
--   payments, quotes, visits or expenses mentioned a role. `authenticated`
--   held DELETE/INSERT/SELECT/UPDATE/TRUNCATE on all of them. Role separation
--   lived entirely in a React router redirect running in the user's own
--   browser.
--
--   MEASURED before this migration, on the volume tenant, with the real
--   technician JWT and no UI involved:
--     PATCH  /rest/v1/invoices?id=eq.<id>  {"amount_due":1}   -> 200
--     DELETE /rest/v1/invoices?id=eq.<id>                     -> 200, row gone
--   A $500.00 invoice was rewritten to $0.01 and then deleted by a technician.
--
-- SHAPE OF THE FIX
--   Three RESTRICTIVE policies per table -- role_fence_insert,
--   role_fence_update, role_fence_delete -- which AND with the existing
--   tenant_all / tenant_fence pair. Deliberately:
--
--     * SELECT IS NEVER TOUCHED. No role loses a read it has today. Reads are
--       where a fence causes an immediate, total outage (blank screens, empty
--       reports) and reads were not the reported harm. Everyone in a tenant
--       keeps seeing everything in that tenant, exactly as before.
--     * The predicate re-states `company_id = auth_company_id()` alongside the
--       role test. Redundant with tenant_all, but it keeps assertion 9 of
--       supabase/tests/tenant_isolation.sql -- "every policy on a company_id
--       table references auth_company_id" -- true, and that assertion is the
--       reason cross-tenant isolation is currently sound.
--     * Tables NOT named in the map below get the weakest possible fence:
--       read_only is denied writes, everyone else keeps what they had. A table
--       nobody thought about therefore cannot lock out a working user.
--
-- THE MATRIX (written down before the policies, per instruction)
--   Role vocabulary is the DB one: owner / dispatcher / office / tech /
--   read_only. The public.user_roles compat VIEW renames these for React to
--   admin / manager / office / agent / reporter; the two agree by construction
--   (see the CASE in that view).
--
--   Derived from the CODE, not from intuition:
--     - src/App.tsx route table + the in-page `canAccess = isAdmin||isManager`
--       gates on Invoices.tsx:51, Payments.tsx:145, Quotes.tsx:55
--     - src/hooks/usePermissions.ts (canEditFields = admin|manager|office,
--       canDelete = admin, isReadOnly = agent|reporter, canManageUsers = admin)
--     - every `.from("t").insert|update|delete|upsert` call site in src/
--
--   MONEY -- the S1 core. NOTE: the React client never writes invoices,
--   payments, invoice_line_items or quote_deposit_holds at all; those go
--   through manage-invoices / stripe-webhook / client-portal, which build
--   their client with SUPABASE_SERVICE_ROLE_KEY and therefore bypass RLS
--   (service_role has rolbypassrls = true, verified). So fencing these to the
--   back office costs the product nothing and closes the hole above.
--     invoices, payments, quotes, service_agreements,
--     customer_subscriptions .......... ins/upd owner+dispatcher+office
--                                        del    owner
--     invoice_line_items, invoice_properties, quote_line_items,
--     recurring_invoice_configs, customer_payment_methods,
--     products_services, expense_categories,
--     document_settings ............... all three owner+dispatcher+office
--                                        (line items are deleted during a
--                                         normal quote/invoice edit, so DELETE
--                                         cannot be owner-only here)
--     expenses ........................ ins/upd owner+dispatcher+office+tech
--                                        del    owner
--                                        a tech files a reimbursement
--                                        (Expenses.tsx is ProtectedRoute) but
--                                        may only touch rows they entered
--     billable_property_months, document_counters, quote_deposit_holds,
--     tenant_integrations, tenant_usage,
--     stripe_webhook_events ........... no authenticated writes at all; these
--                                        are already SELECT-only or policyless
--                                        and this states it out loud
--
--   ADMIN / CONFIG
--     company_settings, user_grants, app_versions ......... owner
--     custom_field_definitions, reading_definitions,
--     dosage_definitions, automation_*, call_intelligence_reports .. owner+dispatcher
--     client_portal_tokens, customer_report*, email_send_log,
--     email_send_state, email_unsubscribe_tokens,
--     suppressed_emails ................................... owner+dispatcher+office
--
--   ROUTES -- /routes/builder and /routes/assignments are AdminManagerRoute,
--   and LocationDetail gates its route save behind canEdit = isAdmin||isManager.
--   The route RPCs (assign_route_day_tech, rebuild_route_day, move_route_day,
--   materialize_my_route_visits, ...) are all SECURITY DEFINER and granted to
--   authenticated, so a technician's legitimate route actions still work --
--   they go through a definer function, not through PostgREST.
--     route_assignments, route_drop_alerts, route_edit_locks,
--     route_stop_snapshots ............ owner+dispatcher
--     route_change_log ................ ins owner+dispatcher; upd/del nobody
--
--   FIELD WORK -- what a technician actually does. Everything here stays open
--   to owner+dispatcher+office+tech, and only DELETE narrows:
--     customers, properties, bodies_of_water, jobs,
--     work_orders ..................... ins/upd staff; del owner+dispatcher+office
--     visits .......................... see below, it needed thought
--     activity_log .................... ins staff; upd/del NOBODY (audit log)
--     everything unnamed (visit_photos, readings, dosages, equipment,
--     recommended_upgrades, pool_guides, guide_media, checklist_templates,
--     checklist_items, tasks, task_attachments, work_order_comments,
--     customer_comments, photo_comments, customer_contacts, push_tokens,
--     notification_preferences, ...) ... default fence: read_only denied,
--                                        everyone else unchanged
--
--   read_only / reporter writes NOTHING, anywhere. usePermissions.ts already
--   says isReadOnly and canAddNotes/canAddTasks/canUploadPhotos = false for
--   reporter; this makes the database agree.
--
-- VISITS -- the one that needed a decision, not a blanket rule (point 4).
--   visits had a SINGLE policy and no agent predicate at all;
--   e2e/field.spec.ts:227-230 documents exactly that. Chosen:
--     SELECT  unchanged for everyone. A tech legitimately reads the whole
--             board -- MyRoutes and TechRouteDetail render other techs' days,
--             and /route/:techId/:date is ProtectedRoute.
--     INSERT  owner+dispatcher+office+tech.
--     UPDATE  back office: any row. tech: only where agent_id is null (an
--             unclaimed stop) or agent_id = auth.uid() (their own). The same
--             predicate is the WITH CHECK, so a tech can claim an unassigned
--             visit but cannot hand one to somebody else, and cannot rewrite
--             another tech's completed visit. MyRoutes.tsx:376 and
--             TechRouteDetail.tsx:395 already scope their route-order writes
--             with .eq("agent_id", techId), so this matches what the app does.
--     DELETE  owner+dispatcher+office. The two delete sites,
--             LocationDetail.tsx:880/935 and CustomerDetail.tsx:644/758, are
--             behind canEdit = isAdmin||isManager, so this is looser than the
--             UI, not tighter.
--
-- ALSO FIXED HERE (found while checking point 3, "check which direction each
-- view's INSTEAD OF triggers write in"):
--   public.user_roles_write is the INSTEAD OF INSERT/UPDATE trigger on the
--   user_roles compat view and is SECURITY DEFINER. It ran
--     update public.profiles set role = mapped where id = new.user_id
--   with NO company_id predicate, as postgres, bypassing RLS. Self-promotion
--   is already blocked by the guard_role_escalation trigger on profiles
--   (verified live: a technician POSTing {"role":"admin"} to /user_roles gets
--   403 "only an owner may change role or record_scope"), but nothing stopped
--   an owner of tenant A from re-roling a profile in tenant B via the INSERT
--   path, which needs no row scan and so never consults profiles' RLS. The
--   function now refuses a target outside the caller's company.
--
-- GRANTS (point 5)
--   TRUNCATE, REFERENCES and TRIGGER are revoked from anon and authenticated
--   on every table in public. PostgREST never issues any of them, so nothing
--   uses these; TRUNCATE in particular is not a privilege an application role
--   should hold on payments and invoices, and TRUNCATE ignores RLS entirely.
--   anon additionally loses INSERT/UPDATE/DELETE everywhere except
--   inspections and inspection_items, the only two tables carrying an anon
--   policy ("anon can file an inspection"). anon SELECT is left alone: it is
--   already dead under RLS because auth_company_id() is null for anon, and
--   revoking it is the kind of change that breaks a public page nobody
--   remembered.
--
-- WHAT THIS DOES NOT DO
--   It does not add a record_scope fence (assigned-vs-all) on reads. That is a
--   separate, bigger decision about what a technician may SEE, and it is the
--   half that causes outages. This migration is about what a technician may
--   CHANGE.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. The fence builder.
--
-- Three separate per-command RESTRICTIVE policies rather than one FOR ALL,
-- precisely so SELECT is left out. A FOR ALL restrictive policy's USING clause
-- also gates SELECT, which is the outage we are avoiding.
--
-- An empty role array means "nobody": has_company_role('{}') is false for
-- every caller. The company_id term is kept in every predicate so that
-- assertion 9 of tenant_isolation.sql still holds.
-- ---------------------------------------------------------------------------
create or replace function public.role_fence(
  _table text,
  _insert_roles text[],
  _update_roles text[],
  _delete_roles text[],
  _update_extra text default null,   -- extra AND-ed term for UPDATE (row ownership)
  _insert_extra text default null    -- extra AND-ed term for INSERT
) returns void
language plpgsql
set search_path to 'public', 'pg_catalog'
as $fn$
declare
  tenant text := format('company_id = (select public.auth_company_id())');
  ins    text;
  upd    text;
  del    text;
begin
  ins := format('%s and (select public.has_company_role(%L::text[]))', tenant, _insert_roles);
  upd := format('%s and (select public.has_company_role(%L::text[]))', tenant, _update_roles);
  del := format('%s and (select public.has_company_role(%L::text[]))', tenant, _delete_roles);

  if _insert_extra is not null then ins := ins || ' and (' || _insert_extra || ')'; end if;
  if _update_extra is not null then upd := upd || ' and (' || _update_extra || ')'; end if;

  execute format('drop policy if exists role_fence_insert on public.%I', _table);
  execute format('drop policy if exists role_fence_update on public.%I', _table);
  execute format('drop policy if exists role_fence_delete on public.%I', _table);

  execute format(
    'create policy role_fence_insert on public.%I as restrictive for insert
       to authenticated with check (%s)', _table, ins);
  execute format(
    'create policy role_fence_update on public.%I as restrictive for update
       to authenticated using (%s) with check (%s)', _table, upd, upd);
  execute format(
    'create policy role_fence_delete on public.%I as restrictive for delete
       to authenticated using (%s)', _table, del);
end $fn$;

-- This helper executes DDL. It runs SECURITY INVOKER, so `authenticated`
-- could never actually use it, but a policy-mutating function has no business
-- being on the API surface at all.
revoke execute on function public.role_fence(text, text[], text[], text[], text, text)
  from public, anon, authenticated;

comment on function public.role_fence(text, text[], text[], text[], text, text) is
  'Installs the three RESTRICTIVE role policies (role_fence_insert/update/delete) '
  'on a tenant table. SELECT is deliberately never fenced. See the header of '
  '20260827120000_role_fence_in_the_database.sql for the role matrix.';

-- ---------------------------------------------------------------------------
-- 2. Default fence on EVERY company_id table: read_only writes nothing.
--    Applied first so that the explicit map below overwrites it.
--    profiles is excluded -- it has its own six policies plus the
--    guard_role_escalation trigger, and a blanket fence there risks locking a
--    user out of their own profile row.
-- ---------------------------------------------------------------------------
do $$
declare
  t text;
  staff text[] := array['owner','dispatcher','office','tech'];
begin
  for t in
    select c.relname
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relkind = 'r'
      and c.relname <> 'profiles'
      and exists (select 1 from pg_attribute a
                  where a.attrelid = c.oid and a.attname = 'company_id'
                    and not a.attisdropped)
    order by 1
  loop
    perform public.role_fence(t, staff, staff, staff);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 3. The explicit map. Anything absent keeps the default from step 2.
-- ---------------------------------------------------------------------------
do $$
declare
  r record;
  back  text[] := array['owner','dispatcher','office'];
  mgmt  text[] := array['owner','dispatcher'];
  own   text[] := array['owner'];
  staff text[] := array['owner','dispatcher','office','tech'];
  none  text[] := array[]::text[];
begin
  for r in
    select * from (values
      -- ---------------------------------------------------------- money
      ('invoices',                  back,  back,  own),
      ('invoice_line_items',        back,  back,  back),
      ('invoice_properties',        back,  back,  back),
      ('payments',                  back,  back,  own),
      ('quotes',                    back,  back,  own),
      ('quote_line_items',          back,  back,  back),
      ('service_agreements',        back,  back,  own),
      ('customer_subscriptions',    back,  back,  own),
      ('customer_payment_methods',  back,  back,  back),
      ('recurring_invoice_configs', back,  back,  back),
      ('products_services',         back,  back,  back),
      ('expense_categories',        back,  back,  back),
      ('document_settings',         back,  back,  back),
      ('expenses',                  staff, staff, own),
      -- money-adjacent, service_role only
      ('billable_property_months',  none,  none,  none),
      ('document_counters',         none,  none,  none),
      ('quote_deposit_holds',       none,  none,  none),
      ('tenant_integrations',       none,  none,  none),
      ('tenant_usage',              none,  none,  none),
      ('stripe_webhook_events',     none,  none,  none),
      -- ---------------------------------------------------- admin/config
      ('company_settings',          own,   own,   own),
      ('user_grants',               own,   own,   own),
      ('app_versions',              own,   own,   own),
      ('custom_field_definitions',  mgmt,  mgmt,  mgmt),
      ('reading_definitions',       mgmt,  mgmt,  mgmt),
      ('dosage_definitions',        mgmt,  mgmt,  mgmt),
      ('automation_sequences',      mgmt,  mgmt,  mgmt),
      ('automation_steps',          mgmt,  mgmt,  mgmt),
      ('automation_enrollments',    mgmt,  mgmt,  mgmt),
      ('call_intelligence_reports', mgmt,  mgmt,  mgmt),
      ('client_portal_tokens',      back,  back,  back),
      ('customer_reports',          back,  back,  back),
      ('customer_report_sends',     back,  back,  back),
      ('customer_report_settings',  back,  back,  back),
      ('email_send_log',            back,  back,  back),
      ('email_send_state',          back,  back,  back),
      ('email_unsubscribe_tokens',  back,  back,  back),
      ('suppressed_emails',         back,  back,  back),
      -- --------------------------------------------------------- routes
      ('route_assignments',         mgmt,  mgmt,  mgmt),
      ('route_drop_alerts',         mgmt,  mgmt,  mgmt),
      ('route_edit_locks',          mgmt,  mgmt,  mgmt),
      ('route_stop_snapshots',      mgmt,  mgmt,  mgmt),
      ('route_change_log',          mgmt,  none,  none),
      -- ----------------------------------------------------- field work
      ('customers',                 staff, staff, back),
      ('properties',                staff, staff, back),
      ('bodies_of_water',           staff, staff, back),
      ('jobs',                      staff, staff, back),
      ('work_orders',               staff, staff, back),
      ('activity_log',              staff, none,  none)
    ) as v(tbl, ins, upd, del)   -- no types: a VALUES alias list takes names only
  loop
    -- Skip any table that does not exist on this database rather than failing
    -- the whole migration; the schema has been renamed more than once.
    if exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
               where n.nspname = 'public' and c.relkind = 'r' and c.relname = r.tbl) then
      perform public.role_fence(r.tbl, r.ins, r.upd, r.del);
    else
      raise notice 'role_fence: skipping missing table %', r.tbl;
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 4. The two row-ownership fences.
-- ---------------------------------------------------------------------------

-- visits: a tech may touch only an unclaimed stop or their own. Back office is
-- unrestricted. The same expression is the WITH CHECK, so a tech cannot move a
-- visit onto another tech.
select public.role_fence(
  'visits',
  array['owner','dispatcher','office','tech'],
  array['owner','dispatcher','office','tech'],
  array['owner','dispatcher','office'],
  $$ (select public.has_company_role(array['owner','dispatcher','office']))
     or agent_id is null
     or agent_id = (select auth.uid()) $$
);

-- expenses: a tech may only edit a reimbursement they entered. Back office may
-- edit any (that is the approval flow, Expenses.tsx:267).
select public.role_fence(
  'expenses',
  array['owner','dispatcher','office','tech'],
  array['owner','dispatcher','office','tech'],
  array['owner'],
  $$ (select public.has_company_role(array['owner','dispatcher','office']))
     or entered_by = (select auth.uid()) $$
);

-- ---------------------------------------------------------------------------
-- 5. user_roles_write: refuse a target outside the caller's company.
--    Body is otherwise byte-identical to the version this replaces.
-- ---------------------------------------------------------------------------
create or replace function public.user_roles_write()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  mapped public.company_role;
  target_company uuid;
  caller_company uuid := public.auth_company_id();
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

-- ---------------------------------------------------------------------------
-- 6. Grants. PostgREST issues none of TRUNCATE / REFERENCES / TRIGGER, and
--    TRUNCATE is not subject to RLS at all.
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  for t in
    select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' order by 1
  loop
    execute format('revoke truncate, references, trigger on public.%I from anon, authenticated', t);

    -- anon writes nowhere except the two tables that actually carry an anon
    -- INSERT policy.
    if t not in ('inspections', 'inspection_items') then
      execute format('revoke insert, update, delete on public.%I from anon', t);
    else
      execute format('revoke update, delete on public.%I from anon', t);
    end if;
  end loop;
end $$;

-- Stop the Supabase default grants from handing TRUNCATE back on the next
-- table someone creates.
alter default privileges in schema public
  revoke truncate, references, trigger on tables from anon, authenticated;

