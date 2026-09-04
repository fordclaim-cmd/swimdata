-- ============================================================================
-- customer_reports — the last table behind a dead screen.
--
-- Customer Reports (/reports/customer-reports, the CustomerDetail Reports tab
-- and LocationReportsTab) queries this table; it was never carried across in the
-- Aug-2 rebuild, so every one of those views 404s from PostgREST.
--
-- Recovered from 20260811163333 with three deliberate changes:
--
--   1. RLS. The original shipped
--          USING (auth.uid() IS NOT NULL)
--      i.e. any signed-in user could read, edit and forge a report for ANY
--      customer. That is audit finding H4, and the whole reason
--      security_audit_hardening was written. Replaced with tenantize(), the
--      standard company fence.
--   2. location_id -> property_id, with a real FK. The original referenced
--      public.locations, which is now a VIEW and cannot carry a foreign key.
--   3. The AI columns (ai_summary / ai_key_points / ai_status / ai_error) were
--      added to the app after that migration and never existed in any schema
--      file. Both the Reports UI and the summarize-customer-report edge
--      function read and write them.
-- ============================================================================

create table if not exists public.customer_reports (
  id            uuid primary key default gen_random_uuid(),
  customer_id   uuid not null references public.customers(id)  on delete cascade,
  property_id   uuid          references public.properties(id) on delete set null,
  title         text not null,
  report_type   text not null default 'pool_inspection',
  source        text not null default 'internal',
  performed_by  text,
  report_date   date not null default (now() at time zone 'utc')::date,
  notes         text,
  file_path     text,
  file_name     text,
  mime_type     text,
  -- Populated asynchronously by summarize-customer-report.
  ai_summary    text,
  ai_key_points jsonb not null default '[]'::jsonb,
  ai_status     text check (ai_status in ('pending','complete','failed')),
  ai_error      text,
  created_at    timestamptz not null default now(),
  created_by    uuid references public.profiles(id) on delete set null,
  updated_at    timestamptz not null default now(),
  updated_by    uuid references public.profiles(id) on delete set null
);

-- company_id, default, stamping trigger, ENABLE + FORCE RLS, tenant policies,
-- index and composite unique -- the one definition of "tenant-scoped".
select public.tenantize('customer_reports', true);

create index if not exists customer_reports_customer_idx
  on public.customer_reports (customer_id, report_date desc);
create index if not exists customer_reports_property_idx
  on public.customer_reports (property_id, report_date desc)
  where property_id is not null;
-- The summariser sweeps rows still waiting on AI.
create index if not exists customer_reports_ai_pending_idx
  on public.customer_reports (ai_status)
  where ai_status = 'pending';

drop trigger if exists customer_reports_touch on public.customer_reports;
create trigger customer_reports_touch
  before update on public.customer_reports
  for each row execute function public.touch_updated_at();

comment on table public.customer_reports is
  'Uploaded/authored customer-facing reports (inspections, water tests). AI columns are filled in by summarize-customer-report.';;
