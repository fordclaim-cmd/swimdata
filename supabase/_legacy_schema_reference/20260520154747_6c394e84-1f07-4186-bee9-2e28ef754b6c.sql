
-- Performance: add missing indexes on foreign-key / RLS-filter columns.
-- All created CONCURRENTLY-equivalent via IF NOT EXISTS to be idempotent.
-- High-impact for Client Portal (invoices/quotes/requests by customer_id) and lists.

CREATE INDEX IF NOT EXISTS idx_automation_enrollments_customer_id ON public.automation_enrollments(customer_id);
CREATE INDEX IF NOT EXISTS idx_checklist_templates_location_id ON public.checklist_templates(location_id);
CREATE INDEX IF NOT EXISTS idx_chemical_readings_visit_id ON public.chemical_readings(visit_id);
CREATE INDEX IF NOT EXISTS idx_comm_calls_user_id ON public.comm_calls(user_id);
CREATE INDEX IF NOT EXISTS idx_comm_messages_user_id ON public.comm_messages(user_id);
CREATE INDEX IF NOT EXISTS idx_customer_payment_methods_customer_id ON public.customer_payment_methods(customer_id);
CREATE INDEX IF NOT EXISTS idx_customer_report_sends_customer_id ON public.customer_report_sends(customer_id);
CREATE INDEX IF NOT EXISTS idx_customer_subscriptions_customer_id ON public.customer_subscriptions(customer_id);
CREATE INDEX IF NOT EXISTS idx_equipment_location_id ON public.equipment(location_id);
CREATE INDEX IF NOT EXISTS idx_expenses_customer_id ON public.expenses(customer_id);
CREATE INDEX IF NOT EXISTS idx_expenses_job_id ON public.expenses(job_id);
CREATE INDEX IF NOT EXISTS idx_expenses_location_id ON public.expenses(location_id);
CREATE INDEX IF NOT EXISTS idx_guide_media_location_id ON public.guide_media(location_id);
CREATE INDEX IF NOT EXISTS idx_integrations_location_id ON public.integrations(location_id);
CREATE INDEX IF NOT EXISTS idx_invoice_line_items_invoice_id ON public.invoice_line_items(invoice_id);
CREATE INDEX IF NOT EXISTS idx_invoices_customer_id ON public.invoices(customer_id);
CREATE INDEX IF NOT EXISTS idx_invoices_job_id ON public.invoices(job_id);
CREATE INDEX IF NOT EXISTS idx_invoices_location_id ON public.invoices(location_id);
CREATE INDEX IF NOT EXISTS idx_jobs_customer_id ON public.jobs(customer_id);
CREATE INDEX IF NOT EXISTS idx_jobs_location_id ON public.jobs(location_id);
CREATE INDEX IF NOT EXISTS idx_jobs_quote_id ON public.jobs(quote_id);
CREATE INDEX IF NOT EXISTS idx_oauth_state_tokens_user_id ON public.oauth_state_tokens(user_id);
CREATE INDEX IF NOT EXISTS idx_pool_guides_location_id ON public.pool_guides(location_id);
CREATE INDEX IF NOT EXISTS idx_quote_line_items_quote_id ON public.quote_line_items(quote_id);
CREATE INDEX IF NOT EXISTS idx_quotes_customer_id ON public.quotes(customer_id);
CREATE INDEX IF NOT EXISTS idx_quotes_location_id ON public.quotes(location_id);
CREATE INDEX IF NOT EXISTS idx_recommended_upgrades_location_id ON public.recommended_upgrades(location_id);
CREATE INDEX IF NOT EXISTS idx_recurring_invoice_configs_customer_id ON public.recurring_invoice_configs(customer_id);
CREATE INDEX IF NOT EXISTS idx_recurring_invoice_configs_location_id ON public.recurring_invoice_configs(location_id);
CREATE INDEX IF NOT EXISTS idx_requests_customer_id ON public.requests(customer_id);
CREATE INDEX IF NOT EXISTS idx_requests_location_id ON public.requests(location_id);
CREATE INDEX IF NOT EXISTS idx_tasks_customer_id ON public.tasks(customer_id);
CREATE INDEX IF NOT EXISTS idx_tasks_location_id ON public.tasks(location_id);
CREATE INDEX IF NOT EXISTS idx_visits_location_id ON public.visits(location_id);

-- Helpful composite for common Client Portal sort (customer_id + created_at DESC)
CREATE INDEX IF NOT EXISTS idx_invoices_customer_created ON public.invoices(customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_quotes_customer_created ON public.quotes(customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_requests_customer_created ON public.requests(customer_id, created_at DESC);
