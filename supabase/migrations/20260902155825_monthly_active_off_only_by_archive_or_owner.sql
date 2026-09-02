-- APPLIED to nehptsmfefgekpbjflqg on 2026-09-02 as version 20260902155825, after
-- a rolled-back dry run of every scenario below against the live database.
-- Re-runnable.
--
-- ============================================================================
-- MONTHLY ACTIVE COMES OFF ONLY WHEN THE POOL IS ARCHIVED (OR AN OWNER SAYS SO)
--
-- THE RULE, as the owner stated it: "Monthly active can only be triggered
-- inactive if the client is archived, not when there are 0 routes."
--
-- WHAT "MONTHLY" IS HERE
--   Not a flag. The `locations` compat view derives monthly_service_client
--   from the pool's ACTIVE service agreement having a monthly rate_type
--   (per_month, per_month_plus_chems, chems_included). So "turn monthly off"
--   means one of: the agreement leaves status 'active'; its rate_type becomes
--   a non-monthly one; or the row is deleted.
--
-- WHAT WAS TRUE BEFORE THIS
--   1. Losing every route stop did NOT touch the agreement. clear_route_stops,
--      reassign_route_stops and remove_location_from_route write only
--      route_assignments and visits. The "0 routes silently downgraded the
--      pool" defect from the previous CRM does not exist here, and this
--      migration makes sure it cannot be introduced by accident either.
--   2. Any office user could turn monthly off directly: the Monthly switch on
--      the pool page asked for a confirmation and then flipped rate_type to
--      per_stop. Only archiving should do that.
--   3. Archiving a POOL (Pools.tsx bulk/single archive, the pool page's
--      Archive) set properties.active = false and nothing else: the monthly
--      agreement stayed active and the route assignment stayed active. The
--      view then reported an archived pool as "monthly" and "assigned". Only
--      the customer-archive flow cascaded correctly, from the browser.
--   4. Nothing reactivated a pool when a technician was assigned to it.
--
-- WHAT THIS DOES
--   guard_monthly_agreement   BEFORE UPDATE OR DELETE on service_agreements:
--     an ACTIVE MONTHLY agreement may leave that state only if the pool is
--     archived (properties.active = false), or the caller is the owner, or
--     there is no user at all (service role: cron, edge functions).
--     Everyone else gets a clear error, so the Monthly switch, the pool edit
--     form, imports and REST all hit the same wall.
--   archive_property_cascade  AFTER UPDATE OF active on properties:
--     active -> inactive PAUSES active agreements (the rate is kept, so a
--     restored pool comes back monthly), ends active route assignments, and
--     deletes future scheduled visits. Logged to route_change_log.
--   reactivate_property_on_assignment  AFTER INSERT OR UPDATE on
--     route_assignments: an active assignment with a technician restores an
--     archived pool and re-activates its PAUSED agreement. There is no
--     admin-override column in this schema, so there is nothing to clear; the
--     agreement's own status carries the memory.
--
-- WHAT THIS DELIBERATELY DOES NOT DO
--   It never invents a rate. A pool assigned to a route with no agreement at
--   all stays non-monthly until someone enters a service cost; the pool page
--   already refuses to turn Monthly on without one.
-- ============================================================================

create or replace function public.is_monthly_rate(_rate public.rate_type)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select _rate in ('per_month'::public.rate_type, 'per_month_plus_chems'::public.rate_type, 'chems_included'::public.rate_type)
$$;

-- ---------------------------------------------------------------------------
-- 1. The guard.
-- ---------------------------------------------------------------------------
create or replace function public.guard_monthly_agreement()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_was_monthly boolean;
  v_turning_off boolean;
  v_pool_active boolean;
begin
  v_was_monthly := old.status = 'active' and public.is_monthly_rate(old.rate_type);
  if not v_was_monthly then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  v_turning_off := tg_op = 'DELETE'
    or new.status <> 'active'
    or not public.is_monthly_rate(new.rate_type);
  if not v_turning_off then
    return new;
  end if;

  -- No user: the service role (cron, edge functions, migrations) is trusted.
  if auth.uid() is null then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  -- The owner may turn monthly off directly; that is the "admin override".
  if public.has_company_role(array['owner']) then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  -- Everyone else: only an archived pool releases its monthly agreement.
  select p.active into v_pool_active
    from public.properties p
   where p.id = old.property_id and p.company_id = old.company_id;
  if v_pool_active is distinct from true then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  raise exception 'Monthly Active can only be turned off by archiving the pool, or by an owner.'
    using errcode = 'P0001', hint = 'Archive the pool to end monthly service; an owner can turn it off directly.';
end;
$$;

revoke all on function public.guard_monthly_agreement() from public, anon, authenticated;

drop trigger if exists trg_guard_monthly_agreement on public.service_agreements;
create trigger trg_guard_monthly_agreement
  before update or delete on public.service_agreements
  for each row execute function public.guard_monthly_agreement();

-- ---------------------------------------------------------------------------
-- 2. Archiving a pool ends its service, from every entry point.
-- ---------------------------------------------------------------------------
create or replace function public.archive_property_cascade()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_visits int := 0;
  v_routes int := 0;
  v_paused int := 0;
begin
  if not (old.active and not new.active) then
    return new;
  end if;

  update public.service_agreements
     set status = 'paused', updated_at = now()
   where property_id = new.id and company_id = new.company_id and status = 'active';
  get diagnostics v_paused = row_count;

  update public.route_assignments
     set active = false, end_date = coalesce(end_date, current_date), updated_at = now()
   where property_id = new.id and company_id = new.company_id and active;
  get diagnostics v_routes = row_count;

  delete from public.visits
   where property_id = new.id and company_id = new.company_id
     and status = 'scheduled'::public.visit_status and scheduled_date >= current_date;
  get diagnostics v_visits = row_count;

  if v_routes > 0 or v_paused > 0 then
    insert into public.route_change_log
      (company_id, property_id, location_label, action, source, actor_id, details)
    values
      (new.company_id, new.id, coalesce(nullif(btrim(new.nickname), ''), new.line1),
       'removed_from_route', 'property_archived', auth.uid(),
       jsonb_build_object('routes_ended', v_routes, 'agreements_paused', v_paused, 'visits_deleted', v_visits));
  end if;
  return new;
end;
$$;

revoke all on function public.archive_property_cascade() from public, anon, authenticated;

drop trigger if exists trg_archive_property_cascade on public.properties;
create trigger trg_archive_property_cascade
  after update of active on public.properties
  for each row execute function public.archive_property_cascade();

-- ---------------------------------------------------------------------------
-- 3. Assigning a technician brings the pool back.
-- ---------------------------------------------------------------------------
create or replace function public.reactivate_property_on_assignment()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if not (coalesce(new.active, true) and new.agent_id is not null) then
    return new;
  end if;

  update public.properties
     set active = true, updated_at = now()
   where id = new.property_id and company_id = new.company_id and not active;

  -- Only a PAUSED agreement comes back, and only when nothing is active
  -- already: this restores what archiving put on hold, it never creates or
  -- duplicates a rate.
  update public.service_agreements s
     set status = 'active', updated_at = now()
   where s.property_id = new.property_id and s.company_id = new.company_id
     and s.status = 'paused'
     and not exists (
       select 1 from public.service_agreements a
        where a.property_id = s.property_id and a.company_id = s.company_id and a.status = 'active'
     );
  return new;
end;
$$;

revoke all on function public.reactivate_property_on_assignment() from public, anon, authenticated;

drop trigger if exists trg_reactivate_property_on_assignment on public.route_assignments;
create trigger trg_reactivate_property_on_assignment
  after insert or update of active, agent_id on public.route_assignments
  for each row execute function public.reactivate_property_on_assignment();
