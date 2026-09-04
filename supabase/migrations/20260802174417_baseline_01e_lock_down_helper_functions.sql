-- Trigger functions and DDL helpers are not API. PostgREST exposes every
-- function in the `public` schema as an RPC endpoint, so a SECURITY DEFINER
-- trigger function is callable at /rest/v1/rpc/... by anon unless revoked.

-- set_company_id is a trigger body. Nothing should call it directly.
revoke all on function public.set_company_id() from public, anon, authenticated;

-- tenantize is DDL tooling used only by migrations. Pin its search_path
-- (it builds dynamic SQL, so an injectable search_path is a real risk) and
-- keep it off the API surface entirely.
create or replace function public.tenantize(_table text, _restrictive_fence boolean default false)
returns void
language plpgsql
set search_path = public, pg_catalog
as $$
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
  begin
    execute format(
      'alter table public.%I add constraint %I unique (company_id, id)',
      _table, _table || '_tenant_uk');
  exception when duplicate_table or duplicate_object then null;
  end;
end
$$;

revoke all on function public.tenantize(text, boolean) from public, anon, authenticated;

-- The claim readers are safe to expose (they only read the caller's own token)
-- but there is no reason for them to be RPC endpoints either.
revoke all on function public.auth_claims() from anon;
revoke all on function public.protect_company_slug() from public, anon, authenticated;
revoke all on function public.touch_updated_at() from public, anon, authenticated;
;
