-- HELD -- NOT YET APPLIED to nehptsmfefgekpbjflqg as of 2026-09-17.
-- Apply with `supabase db push`, or paste into the SQL editor. Re-runnable.
-- The app works before and after: the client changes that ship with it (the
-- note screens report a delete or edit that matched no rows) only say what
-- already happens, and are harmless without it.
--
-- ============================================================================
-- NOTES ARE SIGNED AND REMOVED BY THEIR AUTHOR
--
-- WHAT WAS WRONG
--   WO-12. public.work_order_comments carried only tenant_all, tenant_fence
--   and the default role_fence trio from 20260827120000, whose insert, update
--   and delete predicates are each
--     company_id = auth_company_id() and has_company_role(owner, dispatcher,
--     office, tech)
--   with no user_id term. So any staff member, a technician included, could
--   DELETE or PATCH a colleague's note through the API, or POST a note signed
--   with somebody else's user_id (the column is nullable, so an unsigned note
--   too). The author-only policies from 20260817150351 were lost when
--   20260823152908 recreated the table with tenantize() only. The screen hid
--   none of it: WorkOrderNotes' delete ran without asking for the row back, so
--   a delete RLS refused looked the same as one that worked.
--
--   customer_comments and photo_comments had exactly the same policies.
--   job_notes (20260828120316) is the one note table with the rule wanted here.
--
-- THE FIX
--   The job_notes rule, on all three tables, through the house role_fence():
--   1. INSERT: staff, and only a note signed as yourself
--      (user_id = auth.uid()). An attributed note signed with somebody else's
--      name is worse than no note.
--   2. UPDATE: staff, your own note only. On customer_comments the owner may
--      also edit anyone's, because CustomerDetail and LocationReportsTab offer
--      Edit to the owner (isAdmin) on every note.
--   3. DELETE: staff, your own note, or any note if you are back office
--      (owner, dispatcher, office). role_fence() has no delete extra, and
--      restrictive policies AND, so the generated delete policy is replaced by
--      one predicate carrying the OR, keeping its name so the table still
--      carries the standard trio (role_fence.sql assertion 42), and restating
--      the tenant term (tenant_isolation.sql assertion 9).
--
-- DECISIONS RECORDED
--   Back office may remove anyone's note through the API, the job_notes rule,
--   although WorkOrderNotes and PhotoLightbox show the trash icon to the
--   author only. It covers every delete a screen offers: LeadCommentsPanel
--   offers it to the author, owner and manager (dispatcher); CustomerDetail and
--   LocationReportsTab to the author and owner. It also keeps the e2e cleanup
--   working, which removes photo comments as the owner.
--
--   Work order and photo notes stay author-only for UPDATE: no screen edits
--   one. customer_comments lets the owner edit, and nobody else but the author.
--
--   SELECT is untouched: a note is for the whole company, as before.
--
-- WHAT THIS DELIBERATELY DOES NOT DO
--   No grants change, no SECURITY DEFINER code, no column or data changes. No
--   edge function or SQL function writes these tables (pg_proc searched
--   2026-09-17), and the service role bypasses RLS anyway. A work order,
--   customer or photo deleted by someone allowed to delete it still removes
--   its notes: those are foreign key cascades, which RLS does not see.
--
-- DATA
--   On 2026-09-17 production held 0 rows in work_order_comments,
--   customer_comments, photo_comments and job_notes, so there is no forged,
--   unsigned or orphaned note to repair and no backfill. Read these just
--   before applying; a note written since with a null user_id can then be
--   removed only by back office, and edited by nobody but the owner (customer
--   notes) or nobody at all:
--
--     select 'work_order_comments' t, count(*) filter (where user_id is null) from public.work_order_comments
--     union all select 'customer_comments', count(*) filter (where user_id is null) from public.customer_comments
--     union all select 'photo_comments', count(*) filter (where user_id is null) from public.photo_comments;
--
-- PROOF
--   Dry run on production 2026-09-17: begin; request.jwt.claims cleared;
--   fixtures in the demo tenant (Swimdata Demo Co): a work order made in the
--   transaction, an existing customer and visit photo, the real owner,
--   dispatcher and two technician profile ids, and a random id for office
--   (the demo tenant has no office profile, and the fence reads only the JWT).
--   Each role acted as `set local role authenticated` with its app_metadata
--   claims, the path PostgREST takes. Then a DO block ending in raise
--   exception, so all of it rolled back (checked afterwards: no fixture work
--   order, 0 rows in all three tables, no author term in any of their
--   role_fence policies, no WO-12 policy comment). Inside it:
--     before the migration, as a technician: update the owner's work order
--       note -> 1 row, delete it -> 1 row, post a note signed as the owner ->
--       allowed (the bug)
--     these statements, twice: no error
--     as a technician: own work order note -> 1; signed as the owner ->
--       42501; unsigned (null user_id) -> 42501; delete or update the owner's
--       note -> 0 and 0, and its body is unchanged; update own -> 1; re-sign
--       own as the owner -> 42501; delete own -> 1
--       customer note signed as the owner -> 42501; own -> 1; delete or update
--       the owner's -> 0 and 0
--       photo comment signed as the other technician -> 42501; own -> 1;
--       delete or update the other technician's -> 0 and 0
--     as office: update a technician's work order note -> 0; delete it -> 1
--     as owner: update a technician's customer note -> 1; update a
--       technician's work order note -> 0
--     as dispatcher: update a technician's customer note -> 0; delete it -> 1;
--       delete a technician's work order note -> 1; delete the other
--       technician's photo comment -> 1
--     pg_policies: role_fence_insert, _update and _delete on each table
--   31 assertions, 0 failures.
--
--   supabase/tests/role_fence.sql assertions 61-73 pin the same rule. That
--   block was also run on production the same day, inside a transaction that
--   raised at the end, with the file's own seeding (two throwaway technicians
--   in a company minted for the test) and these statements: 13 assertions,
--   0 failures; afterwards no test user, company, customer or note was left.
-- ============================================================================

-- ── work_order_comments ─────────────────────────────────────────────────────
select public.role_fence(
  'work_order_comments',
  array['owner','dispatcher','office','tech'],   -- insert
  array['owner','dispatcher','office','tech'],   -- update
  array['owner','dispatcher','office','tech'],   -- delete (replaced below)
  $$ user_id = (select auth.uid()) $$,           -- _update_extra
  $$ user_id = (select auth.uid()) $$            -- _insert_extra
);

drop policy if exists role_fence_delete on public.work_order_comments;
create policy role_fence_delete on public.work_order_comments
  as restrictive for delete to authenticated
  using (
    company_id = (select public.auth_company_id())
    and (select public.has_company_role(array['owner','dispatcher','office','tech']))
    and (
      user_id = (select auth.uid())
      or (select public.has_company_role(array['owner','dispatcher','office']))
    )
  );

-- ── customer_comments ───────────────────────────────────────────────────────
select public.role_fence(
  'customer_comments',
  array['owner','dispatcher','office','tech'],   -- insert
  array['owner','dispatcher','office','tech'],   -- update
  array['owner','dispatcher','office','tech'],   -- delete (replaced below)
  $$ user_id = (select auth.uid()) or (select public.has_company_role(array['owner'])) $$,  -- _update_extra
  $$ user_id = (select auth.uid()) $$            -- _insert_extra
);

drop policy if exists role_fence_delete on public.customer_comments;
create policy role_fence_delete on public.customer_comments
  as restrictive for delete to authenticated
  using (
    company_id = (select public.auth_company_id())
    and (select public.has_company_role(array['owner','dispatcher','office','tech']))
    and (
      user_id = (select auth.uid())
      or (select public.has_company_role(array['owner','dispatcher','office']))
    )
  );

-- ── photo_comments ──────────────────────────────────────────────────────────
select public.role_fence(
  'photo_comments',
  array['owner','dispatcher','office','tech'],   -- insert
  array['owner','dispatcher','office','tech'],   -- update
  array['owner','dispatcher','office','tech'],   -- delete (replaced below)
  $$ user_id = (select auth.uid()) $$,           -- _update_extra
  $$ user_id = (select auth.uid()) $$            -- _insert_extra
);

drop policy if exists role_fence_delete on public.photo_comments;
create policy role_fence_delete on public.photo_comments
  as restrictive for delete to authenticated
  using (
    company_id = (select public.auth_company_id())
    and (select public.has_company_role(array['owner','dispatcher','office','tech']))
    and (
      user_id = (select auth.uid())
      or (select public.has_company_role(array['owner','dispatcher','office']))
    )
  );

comment on policy role_fence_delete on public.work_order_comments is
  'WO-12: your own note, or any note if you are owner, dispatcher or office (the job_notes rule). Insert and update are author-only through role_fence().';
comment on policy role_fence_delete on public.customer_comments is
  'WO-12: your own note, or any note if you are owner, dispatcher or office (the job_notes rule). Insert is author-only; update is the author or the owner.';
comment on policy role_fence_delete on public.photo_comments is
  'WO-12: your own comment, or any comment if you are owner, dispatcher or office (the job_notes rule). Insert and update are author-only through role_fence().';
