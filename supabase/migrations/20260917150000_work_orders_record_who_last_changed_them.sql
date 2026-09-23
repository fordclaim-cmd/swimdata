-- HELD -- NOT YET APPLIED to nehptsmfefgekpbjflqg as of 2026-09-17.
-- Adds a column and a trigger to work_orders. Nothing breaks while it waits:
-- the app names no one for the last change until it is applied. Apply with
-- `supabase db push`, or paste into the SQL editor. Re-runnable.
-- After applying: regenerate src/integrations/supabase/types.ts, and take the
-- test.fail marker off e2e/work-orders.spec.ts "the detail page shows the work
-- order, its request text, and who created and last updated it" (it will then
-- pass, and test.fail reports an unexpected pass).
--
-- ============================================================================
-- WORK ORDERS RECORD WHO LAST CHANGED THEM
--
-- WHAT WAS WRONG (WO-11)
--   The work order page's footer reads "Updated <date> · by <name>" from
--   work_orders.updated_by, a column the table never had. The read came back
--   undefined, and the page printed "by System" on every work order, even one a
--   person had just edited. Nothing else records the actor either: the only
--   triggers are set_company_id and touch_updated_at, and activity_log holds no
--   work order rows.
--
--   The page no longer claims "System" (RequestDetail.tsx names someone only
--   when updated_by is set). This file is what lets it name the person.
--
-- THE FIX
--   1. work_orders.updated_by, the same shape as triaged_by: a user id, set to
--      null if that user is deleted.
--   2. A BEFORE INSERT OR UPDATE trigger that stamps auth.uid() on every write.
--      The client never sets the column, and cannot: whatever a write sends is
--      overwritten. auth.uid() is null for the service role, the client
--      portal, cron, and the delete-users and invite-user cleanups, and the
--      page then names no one rather than guessing.
--
--   The trigger fires on every update, including a route_order drag on
--   RouteMap or MyRoutes and the FK's own set-null when a user is deleted
--   (auth.uid() is null there, so that row names no one). BEFORE triggers run
--   in name order, so set_company_id, stamp_updated_by and touch_updated_at
--   still run in that order.
--
-- WHAT THIS DELIBERATELY DOES NOT DO
--   No backfill. An UPDATE to fill the column fires touch_updated_at and would
--   re-date all 291 work orders, and most could not be credited honestly: the
--   287 demo-tenant rows have created_by null, and only 3 of the 4 other rows
--   are unchanged since their creator made them. Existing rows keep
--   updated_by null and their footer reads "Updated <date>" with no name.
--
--   Not named tg_stamp_actor: the unapplied Lovable migration 20260805122052
--   uses that name for a different function.
--
--   jobs, quotes, invoices, visits, properties and customers have no
--   updated_by either, and RecordProvenance says "by System" for them. That is
--   a separate follow-up, which can reuse this pattern.
--
-- PROOF
--   Dry run on production 2026-09-17: these statements inside begin ... and a
--   DO block that raised, as the admin of Florida's Best Pools
--   (request.jwt.claims with sub and app_metadata company_id and role 'owner',
--   then set local role authenticated). A `set title = title` update of an
--   existing work order was stamped with that admin's id and still moved
--   updated_at; an update that set updated_by to another uuid was stamped with
--   the admin's id instead; an insert of a new work order was stamped too and
--   got its company from set_company_id; v_route_map_stops still selected
--   (2675 rows). A read afterwards found no updated_by column, no trigger, no
--   function, no probe row, and the updated work order's updated_at unchanged.
-- ============================================================================

begin;

alter table public.work_orders
  add column if not exists updated_by uuid references auth.users(id) on delete set null;

comment on column public.work_orders.updated_by is
  'Who made the last insert or update, stamped by the stamp_updated_by trigger from auth.uid(). Null for the service role, the portal, cron, and rows last written before the trigger existed.';

create or replace function public.stamp_work_order_updated_by()
returns trigger
language plpgsql
set search_path to ''
as $$
begin
  -- Null for the service role, the portal, cron and the delete-users /
  -- invite-user cleanups; the page then names no one.
  new.updated_by := auth.uid();
  return new;
end
$$;

revoke all on function public.stamp_work_order_updated_by() from public, anon, authenticated;

drop trigger if exists stamp_updated_by on public.work_orders;
create trigger stamp_updated_by
  before insert or update on public.work_orders
  for each row execute function public.stamp_work_order_updated_by();

notify pgrst, 'reload schema';

commit;
