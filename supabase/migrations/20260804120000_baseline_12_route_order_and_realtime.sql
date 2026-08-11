-- ============================================================================
-- baseline_12 — orderable work orders, and live route updates
--
-- A technician's day is not only recurring visits: it also contains jobs and
-- one-off requests. Until now only `visits` carried a `route_order`, so a
-- dispatcher could sequence half a route and the other half floated.
--
-- The realtime publication is what lets a phone reflect a dispatcher's reorder
-- without a manual refresh. REPLICA IDENTITY FULL matters: without it an UPDATE
-- event carries only the primary key, so a client cannot tell which stop moved
-- or what it moved from.
-- ============================================================================

alter table public.jobs     add column if not exists route_order integer;
alter table public.requests add column if not exists route_order integer;

-- Ordered reads are always "one tech, one day, in sequence" — index that shape.
create index if not exists jobs_route_order_idx
  on public.jobs (company_id, assigned_agent_id, scheduled_date, route_order);
create index if not exists requests_route_order_idx
  on public.requests (company_id, assigned_to, scheduled_date, route_order);

alter table public.visits   replica identity full;
alter table public.jobs     replica identity full;
alter table public.requests replica identity full;

do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;
end $$;

do $$
declare t text;
begin
  foreach t in array array['visits', 'jobs', 'requests'] loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;
