-- ============================================================================
-- SaaS Phase F3 — tenantize the never-scoped privileged tables (audit C1)
--
-- employees / hr_* / employee_payments / partner_* / automation_* currently
-- have role-gated policies with NO company predicate: the moment a second
-- real tenant exists, tenant A can read tenant B's pay rates, employee PII
-- and partner payouts. This migration applies the standard tenant pattern.
--
-- Special cases vs a plain tenantize() call:
--   * partner_companies keeps its OWN identity (a partner is not a company
--     row) — it gets company_id = the FBP-side company that owns the
--     relationship, so only that operator sees it.
--   * partner_users / partner_lead_submissions inherit via partner_company_id.
--   * hr_employee_documents & automation_steps/enrollments inherit from their
--     parent rows (denormalized column + trigger-maintained).
--   * Populated tables get a backfill BEFORE the not-null column add.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. employees  (PII: names, phones, addresses, pay, emergency contacts)
-- ---------------------------------------------------------------------------
alter table public.employees add column if not exists company_id uuid references public.companies(id);
update public.employees e
set company_id = coalesce(p.company_id, c.id)
from public.profiles p
left join lateral (select id from public.companies order by created_at limit 1) c on true
where p.id = e.user_id;
-- any still-null rows (user_id null or no profile): assign to first company
update public.employees set company_id = (select id from public.companies order by created_at limit 1)
where company_id is null;
alter table public.employees alter column company_id set not null;
select public.tenantize('employees');

-- ---------------------------------------------------------------------------
-- 2. hr_document_templates
-- ---------------------------------------------------------------------------
alter table public.hr_document_templates add column if not exists company_id uuid references public.companies(id);
update public.hr_document_templates
set company_id = (select id from public.companies order by created_at limit 1)
where company_id is null;
alter table public.hr_document_templates alter column company_id set not null;
select public.tenantize('hr_document_templates');

-- ---------------------------------------------------------------------------
-- 3. hr_employee_documents (inherits employee's company)
-- ---------------------------------------------------------------------------
alter table public.hr_employee_documents add column if not exists company_id uuid references public.companies(id);
update public.hr_employee_documents d
set company_id = e.company_id
from public.employees e
where e.id = d.employee_id;
alter table public.hr_employee_documents alter column company_id set not null;
select public.tenantize('hr_employee_documents');
-- keep child in sync with parent moves
create or replace function public.sync_hr_doc_company() returns trigger
language plpgsql security definer set search_path = public as $fn$
begin
  select e.company_id into new.company_id from public.employees e where e.id = new.employee_id;
  return new;
end $fn$;
drop trigger if exists hr_doc_sync_company on public.hr_employee_documents;
create trigger hr_doc_sync_company before insert on public.hr_employee_documents
  for each row execute function public.sync_hr_doc_company();

-- ---------------------------------------------------------------------------
-- 4. employee_payments (inherits employee's company)
-- ---------------------------------------------------------------------------
alter table public.employee_payments add column if not exists company_id uuid references public.companies(id);
update public.employee_payments p
set company_id = e.company_id
from public.employees e
where e.id = p.employee_id;
update public.employee_payments set company_id = (select id from public.companies order by created_at limit 1)
where company_id is null;
alter table public.employee_payments alter column company_id set not null;
select public.tenantize('employee_payments', true);  -- money table → restrictive fence

-- ---------------------------------------------------------------------------
-- 5. partner_companies (owned by the operator's single company today)
-- ---------------------------------------------------------------------------
alter table public.partner_companies add column if not exists company_id uuid references public.companies(id);
update public.partner_companies
set company_id = (select id from public.companies order by created_at limit 1)
where company_id is null;
alter table public.partner_companies alter column company_id set not null;
select public.tenantize('partner_companies');

-- ---------------------------------------------------------------------------
-- 6/7. partner_users, partner_lead_submissions (inherit partner_company)
-- ---------------------------------------------------------------------------
alter table public.partner_users add column if not exists company_id uuid references public.companies(id);
update public.partner_users u
set company_id = pc.company_id
from public.partner_companies pc where pc.id = u.partner_company_id;
alter table public.partner_users alter column company_id set not null;
select public.tenantize('partner_users');

alter table public.partner_lead_submissions add column if not exists company_id uuid references public.companies(id);
update public.partner_lead_submissions s
set company_id = pc.company_id
from public.partner_companies pc where pc.id = s.partner_company_id;
alter table public.partner_lead_submissions alter column company_id set not null;
select public.tenantize('partner_lead_submissions');

create or replace function public.sync_partner_lead_company() returns trigger
language plpgsql security definer set search_path = public as $fn$
begin
  select pc.company_id into new.company_id from public.partner_companies pc where pc.id = new.partner_company_id;
  return new;
end $fn$;
drop trigger if exists partner_lead_sync_company on public.partner_lead_submissions;
create trigger partner_lead_sync_company before insert on public.partner_lead_submissions
  for each row execute function public.sync_partner_lead_company();

-- ---------------------------------------------------------------------------
-- 8/9/10. automation_sequences / steps / enrollments
-- ---------------------------------------------------------------------------
alter table public.automation_sequences add column if not exists company_id uuid references public.companies(id);
update public.automation_sequences
set company_id = (select id from public.companies order by created_at limit 1)
where company_id is null;
alter table public.automation_sequences alter column company_id set not null;
select public.tenantize('automation_sequences');

alter table public.automation_steps add column if not exists company_id uuid references public.companies(id);
update public.automation_steps s
set company_id = q.company_id
from public.automation_sequences q where q.id = s.sequence_id;
alter table public.automation_steps alter column company_id set not null;
select public.tenantize('automation_steps');

alter table public.automation_enrollments add column if not exists company_id uuid references public.companies(id);
update public.automation_enrollments en
set company_id = q.company_id
from public.automation_sequences q where q.id = en.sequence_id;
alter table public.automation_enrollments alter column company_id set not null;
select public.tenantize('automation_enrollments');

create or replace function public.sync_automation_child_company() returns trigger
language plpgsql security definer set search_path = public as $fn$
begin
  select q.company_id into new.company_id from public.automation_sequences q where q.id = new.sequence_id;
  return new;
end $fn$;
drop trigger if exists automation_step_sync_company on public.automation_steps;
create trigger automation_step_sync_company before insert on public.automation_steps
  for each row execute function public.sync_automation_child_company();
drop trigger if exists automation_enrollment_sync_company on public.automation_enrollments;
create trigger automation_enrollment_sync_company before insert on public.automation_enrollments
  for each row execute function public.sync_automation_child_company();

-- ---------------------------------------------------------------------------
-- Legacy role-only policies are now dead weight AND dangerous (permissive OR).
-- tenantize() already dropped its own names; drop every remaining policy on
-- these tables that predates tenancy. (pg_policies is a VIEW — policies are
-- dropped via DDL, not DML.)
-- ---------------------------------------------------------------------------
do $$
declare t text; pol record;
begin
  foreach t in array array[
    'employees','hr_document_templates','hr_employee_documents','employee_payments',
    'partner_companies','partner_users','partner_lead_submissions',
    'automation_sequences','automation_steps','automation_enrollments'
  ] loop
    for pol in
      select policyname from pg_policies
      where schemaname = 'public' and tablename = t
        and policyname not in ('tenant_select','tenant_write','tenant_fence')
    loop
      execute format('drop policy if exists %I on public.%I', pol.policyname, t);
    end loop;
  end loop;
end $$;

-- ============================================================================
-- NEEDS-LIVE-VERIFICATION after applying:
--   select tablename, policyname from pg_policies
--    where schemaname='public' and tablename in ('employees', ...)
--    order by tablename, policyname;   -- expect exactly 2-3 policies per table
--   select rolname, rolbypassrls from pg_roles where rolname='postgres';
-- ============================================================================
