-- ============================================================================
-- Baseline 07 — ONE POLICY PER TABLE, AND FK COVERING INDEXES
--
-- tenantize() was creating tenant_select (FOR SELECT) alongside tenant_write
-- (FOR ALL). FOR ALL already covers SELECT, so every table carried TWO
-- permissive SELECT policies that Postgres must OR together on every row —
-- both a per-row cost and the exact "multiple permissive policies" hazard the
-- design warns about. One FOR ALL policy per table replaces both.
-- ============================================================================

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

  -- Exactly ONE permissive policy, covering every action.
  execute format('drop policy if exists tenant_select on public.%I', _table);
  execute format('drop policy if exists tenant_write on public.%I', _table);
  execute format('drop policy if exists tenant_all on public.%I', _table);
  execute format(
    'create policy tenant_all on public.%I for all to authenticated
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

  select exists (select 1 from information_schema.columns
     where table_schema='public' and table_name=_table and column_name='id') into has_id;
  if has_id then
    begin
      execute format('alter table public.%I add constraint %I unique (company_id, id)',
        _table, _table || '_tenant_uk');
    exception when duplicate_table or duplicate_object then null;
    end;
  end if;
end $$;

revoke all on function public.tenantize(text, boolean) from public, anon, authenticated;

-- Re-apply the corrected pattern to every already-tenantized table.
do $$
declare t text; fenced boolean;
begin
  for t in
    select c.relname from pg_class c
      join pg_namespace n on n.oid=c.relnamespace
      join information_schema.columns col
        on col.table_schema='public' and col.table_name=c.relname and col.column_name='company_id'
     where n.nspname='public' and c.relkind='r'
       and c.relname not in ('companies','profiles','tenant_integrations',
                             'billable_property_months','tenant_usage','document_counters')
  loop
    select exists (select 1 from pg_policies
                    where schemaname='public' and tablename=t and policyname='tenant_fence')
      into fenced;
    perform public.tenantize(t, fenced);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Covering indexes for every foreign key. Without them, a delete on the parent
-- sequentially scans the child, and joins on the FK cannot use an index.
-- Generated rather than hand-listed so none is missed.
-- ---------------------------------------------------------------------------
do $$
declare
  rec record;
  idx_name text;
  cols text;
begin
  for rec in
    select c.conrelid::regclass::text as tbl,
           string_agg(quote_ident(a.attname), ', ' order by k.ord) as collist,
           replace(c.conname, '_fkey', '') as base
      from pg_constraint c
      cross join lateral unnest(c.conkey) with ordinality as k(attnum, ord)
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum
     where c.contype = 'f'
       and c.connamespace = 'public'::regnamespace
     group by c.oid, c.conrelid, c.conname
  loop
    idx_name := left(rec.base || '_idx', 63);
    -- skip if an index already leads with these columns
    if not exists (
      select 1 from pg_indexes
       where schemaname='public' and tablename = split_part(rec.tbl,'.',1)
         and indexdef like '%(' || rec.collist || '%'
    ) then
      begin
        execute format('create index if not exists %I on %s (%s)', idx_name, rec.tbl, rec.collist);
      exception when others then null;
      end;
    end if;
  end loop;
end $$;
;
