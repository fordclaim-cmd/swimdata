-- ============================================================================
-- Security hardening — audit follow-ups (2026-08-22)
-- Fixes DB-audit findings H2, H4(INSERT), H5.
--
-- CORRECTED 2026-08-23. Every object this migration targeted belongs to the
-- LEGACY schema, not the normalized baseline this database actually runs:
--
--   public.customer_reports        -> does not exist
--   public.request_comments        -> does not exist
--   public.can_access_customer()   -> does not exist
--   public.materialize_route_visits-> does not exist
--
-- Applied verbatim it aborts on the first statement, which is why it never
-- ran. Rather than delete it — the hardening is still correct if those legacy
-- objects are ever reintroduced — every statement is now guarded on the
-- object's existence. On the current schema this migration is a verified
-- no-op; on a legacy database it does exactly what it always did.
--
-- Idempotent and safe to re-run on either schema.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- H2: materialize_route_visits was re-opened to `authenticated` on Aug 3
-- (20260803221632), undoing the Jul 2 service_role lock (20260702015902).
-- SECURITY DEFINER bulk visit creation must not be callable by ordinary users.
-- ----------------------------------------------------------------------------
do $$
declare fn text;
begin
  for fn in
    select p.oid::regprocedure::text
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'materialize_route_visits'
  loop
    execute format('revoke execute on function %s from authenticated, anon, public', fn);
    raise notice 'H2: revoked execute on %', fn;
  end loop;
end $$;

-- ----------------------------------------------------------------------------
-- H4: customer_reports INSERT allowed any authenticated user to forge a report
-- row for ANY customer (`WITH CHECK (auth.uid() IS NOT NULL)`).
-- Mirror the SELECT policy fixed in 20260812215859: author or can_access_customer.
-- ----------------------------------------------------------------------------
do $$
begin
  if to_regclass('public.customer_reports') is null then
    raise notice 'H4: skipped — public.customer_reports does not exist on this schema';
  elsif not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'can_access_customer'
  ) then
    raise notice 'H4: skipped — public.can_access_customer() does not exist on this schema';
  else
    execute 'drop policy if exists "Authenticated can insert customer reports" on public.customer_reports';
    execute $p$
      create policy "Staff can create permitted customer reports"
      on public.customer_reports for insert to authenticated
      with check (
        created_by = auth.uid()
        or public.can_access_customer(customer_id)
      )
    $p$;
    raise notice 'H4: customer_reports INSERT policy tightened';
  end if;
end $$;

-- ----------------------------------------------------------------------------
-- H5: request_comments SELECT used USING(true): any authenticated user could
-- read every tenant's work-order notes. Scope to the parent request's tenant,
-- mirroring the customer_comments pattern.
-- ----------------------------------------------------------------------------
do $$
begin
  if to_regclass('public.requests') is null
     or not exists (
       select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'can_access_customer'
     ) then
    raise notice 'H5 helper: skipped — requests or can_access_customer() missing';
  else
    execute $p$
      create or replace function public.can_access_request(p_request_id uuid)
      returns boolean
      language sql
      stable
      security definer
      set search_path = public
      as $body$
        select exists (
          select 1
          from public.requests r
          where r.id = p_request_id
            and public.can_access_customer(r.customer_id)
        );
      $body$
    $p$;
    execute 'grant execute on function public.can_access_request(uuid) to authenticated';
  end if;
end $$;

do $$
begin
  if to_regclass('public.request_comments') is null then
    raise notice 'H5: skipped — public.request_comments does not exist on this schema';
  elsif not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'can_access_request'
  ) then
    raise notice 'H5: skipped — can_access_request() was not created';
  else
    execute 'drop policy if exists "Staff can read work order notes" on public.request_comments';
    execute $p$
      create policy "Staff can read permitted work order notes"
      on public.request_comments for select to authenticated
      using (
        user_id = auth.uid()
        or public.can_access_request(request_id)
      )
    $p$;
    raise notice 'H5: request_comments SELECT policy tightened';
  end if;
end $$;
