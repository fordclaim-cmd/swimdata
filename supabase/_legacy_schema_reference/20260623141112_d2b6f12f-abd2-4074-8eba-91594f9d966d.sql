
-- Owners can delete their own quotes/jobs/invoices/work orders only when not finalized.
-- Admins keep full access via existing "Admins can manage X" policies.

-- QUOTES: deletable by creator only while still draft / changes_requested (not yet sent/accepted/converted/archived)
CREATE POLICY "Owners can delete unsent quotes"
ON public.quotes
FOR DELETE
TO authenticated
USING (
  created_by = auth.uid()
  AND COALESCE(status::text, 'draft') IN ('draft', 'changes_requested')
  AND sent_at IS NULL
);

-- JOBS: creator can soft-delete (UPDATE deleted_at) via existing update policies; allow hard DELETE only on non-completed jobs they created
CREATE POLICY "Owners can delete non-completed jobs"
ON public.jobs
FOR DELETE
TO authenticated
USING (
  created_by = auth.uid()
  AND COALESCE(status::text, 'pending') <> 'completed'
);

-- INVOICES: deletable by creator only while still draft (never once sent/paid/void/overdue)
CREATE POLICY "Owners can delete draft invoices"
ON public.invoices
FOR DELETE
TO authenticated
USING (
  created_by = auth.uid()
  AND COALESCE(status::text, 'draft') = 'draft'
);

-- REQUESTS (Work Orders): creator can delete unless already converted to a job
CREATE POLICY "Owners can delete unconverted requests"
ON public.requests
FOR DELETE
TO authenticated
USING (
  created_by = auth.uid()
  AND COALESCE(status::text, 'new') <> 'converted'
);
