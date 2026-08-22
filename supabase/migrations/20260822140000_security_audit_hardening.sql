-- ============================================================================
-- Security hardening — audit follow-ups (2026-08-22)
-- Fixes DB-audit findings H2, H4(INSERT), H5.
-- Safe on either side of the legacy-table vs baseline-view fork:
-- every statement is idempotent and policy-level only.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- H2: materialize_route_visits was re-opened to `authenticated` on Aug 3
-- (20260803221632), undoing the Jul 2 service_role lock (20260702015902).
-- SECURITY DEFINER bulk visit creation must not be callable by ordinary users.
-- ----------------------------------------------------------------------------
REVOKE EXECUTE ON FUNCTION public.materialize_route_visits(integer)
  FROM authenticated, anon, public;

-- ----------------------------------------------------------------------------
-- H4: customer_reports INSERT allowed any authenticated user to forge a report
-- row for ANY customer (`WITH CHECK (auth.uid() IS NOT NULL)`).
-- Mirror the SELECT policy fixed in 20260812215859: author or can_access_customer.
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "Authenticated can insert customer reports" ON public.customer_reports;
CREATE POLICY "Staff can create permitted customer reports"
ON public.customer_reports FOR INSERT TO authenticated
WITH CHECK (
  created_by = auth.uid()
  OR public.can_access_customer(customer_id)
);

-- ----------------------------------------------------------------------------
-- H5: request_comments SELECT used USING(true): any authenticated user could
-- read every tenant's work-order notes. Scope to the parent request's tenant,
-- mirroring the customer_comments pattern.
-- ----------------------------------------------------------------------------

-- Helper: can the caller see comments on this request? Delegates to the
-- proven can_access_customer() over the request's parent customer — identical
-- access semantics to customer_comments (20260812215859).
CREATE OR REPLACE FUNCTION public.can_access_request(p_request_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.requests r
    WHERE r.id = p_request_id
      AND public.can_access_customer(r.customer_id)
  );
$$;

GRANT EXECUTE ON FUNCTION public.can_access_request(uuid) TO authenticated;

DROP POLICY IF EXISTS "Staff can read work order notes" ON public.request_comments;
CREATE POLICY "Staff can read permitted work order notes"
ON public.request_comments FOR SELECT TO authenticated
USING (
  user_id = auth.uid()
  OR public.can_access_request(request_id)
);

-- ============================================================================
-- NEEDS-LIVE-VERIFICATION (run in SQL editor; findings drive the next wave):
--
-- 1) Table-vs-view fork (audit H1 — decides exposure of locations /
--    chemical_readings / location_photos / integrations / user_roles):
--    select c.relname, c.relkind from pg_class c
--    join pg_namespace n on n.oid = c.relnamespace
--    where n.nspname = 'public'
--      and c.relname in ('locations','user_roles','user_permissions',
--        'chemical_readings','location_photos','invoice_locations',
--        'invoice_payments','integrations');
--    relkind 'r' = legacy table still live (bad), 'v' = baseline view (good).
--
-- 2) Blanket policies that should no longer exist:
--    select tablename, policyname, cmd from pg_policies
--    where schemename='public'
--      and (qual like '%using(true)%' or with_check like '%is not null%');
--
-- 3) FORCE coverage (does postgres bypass RLS?):
--    select rolname, rolsuper, rolbypassrls from pg_roles
--    where rolname in ('postgres','service_role','authenticated');
-- ============================================================================
