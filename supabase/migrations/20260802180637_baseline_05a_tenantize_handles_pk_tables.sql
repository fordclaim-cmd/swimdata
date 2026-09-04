-- Some tables are legitimately one row per tenant (company_settings,
-- document_settings, email_send_state) and use company_id AS the primary key.
-- They have no surrogate `id`, so the (company_id, id) composite unique does
-- not apply — and does not need to: company_id alone is already unique there.
create or replace function public.tenantize(_table text, _restrictive_fence boolean default false)
returns void
language plpgsql
set search_path = public, pg_catalog
as $$
declare
  has_id boolean;
begin
  execute format(
    'alter table public.%I add column if not exists company_id uuid not null
       references public.companies(id) on delete cascade', _table);
  execute format(
    'alter table public.%I alter column company_id set default public.auth_company_id()', _table);
  execute format('drop trigger if exists set_company_id on public.%I', _table);
  execute format(
    'create trigger set_company_id before insert on public.%I
       for each row execute function public.set_company_id()', _table);
  execute format('alter table public.%I enable row level security', _table);
  execute format('alter table public.%I force row level security', _table);

  execute format('drop policy if exists tenant_select on public.%I', _table);
  execute format(
    'create policy tenant_select on public.%I for select to authenticated
       using (company_id = (select public.auth_company_id()))', _table);
  execute format('drop policy if exists tenant_write on public.%I', _table);
  execute format(
    'create policy tenant_write on public.%I for all to authenticated
       using (company_id = (select public.auth_company_id()))
       with check (company_id = (select public.auth_company_id()))', _table);

  if _restrictive_fence then
    execute format('drop policy if exists tenant_fence on public.%I', _table);
    execute format(
      'create policy tenant_fence on public.%I as restrictive for all to authenticated
         using (company_id = (select public.auth_company_id()))', _table);
  end if;

  execute format(
    'create index if not exists %I on public.%I (company_id)',
    _table || '_company_id_idx', _table);

  select exists (
    select 1 from information_schema.columns
     where table_schema='public' and table_name=_table and column_name='id'
  ) into has_id;

  if has_id then
    begin
      execute format(
        'alter table public.%I add constraint %I unique (company_id, id)',
        _table, _table || '_tenant_uk');
    exception when duplicate_table or duplicate_object then null;
    end;
  end if;
end
$$;

revoke all on function public.tenantize(text, boolean) from public, anon, authenticated;
;
