-- ============================================================================
-- baseline_09 — reconcile the schema with the application
--
-- The app was written against the original single-tenant schema. An audit of
-- every .from()/.select()/.eq() call against the live database found 191
-- divergences: 26 tables and 165 columns the code needs and the new baseline
-- did not have. Most are features the normalized rewrite simply had not
-- modeled yet, so they are added here rather than papered over in the client.
--
--   * renames    — the baseline picked a different name for the same thing
--   * additive   — genuinely missing columns
--   * derived    — money in dollars, computed from the _cents that are the truth
--   * new tables — feature tables with no equivalent in the baseline
-- ============================================================================

-- ---- renames (legacy name becomes the real name) ----
alter table public.activity_log rename column occurred_at to created_at;
alter table public.activity_log rename column actor_id to user_id;
alter table public.comm_calls rename column duration_seconds to duration_sec;
alter table public.comm_calls rename column external_id to openphone_id;
alter table public.comm_messages rename column external_id to openphone_id;
alter table public.company_settings rename column address_line1 to street1;
alter table public.company_settings rename column address_line2 to street2;
alter table public.company_settings rename column postal_code to zip;
alter table public.custom_field_definitions rename column label to display_name;
alter table public.custom_field_definitions rename column entity to entity_type;
alter table public.custom_field_definitions rename column active to is_active;
alter table public.custom_field_values rename column definition_id to field_id;
alter table public.customers rename column billing_line1 to address;
alter table public.customers rename column billing_city to city;
alter table public.customers rename column billing_state to state;
alter table public.customers rename column billing_postal_code to zip;
alter table public.email_send_log rename column error to error_message;
alter table public.email_send_log rename column provider_id to message_id;
alter table public.email_send_log rename column to_email to recipient_email;
alter table public.email_send_log rename column template to template_name;
alter table public.expenses rename column agent_id to entered_by;
alter table public.expenses rename column description to title;
alter table public.invoices rename column notes to description;
alter table public.invoices rename column issue_date to issued_at;
alter table public.jobs rename column scheduled_for to scheduled_date;
alter table public.profiles rename column avatar_path to avatar_url;
alter table public.quotes rename column title to subject;
alter table public.requests rename column details to description;
alter table public.requests rename column requested_on to requested_date;
alter table public.route_assignments rename column cadence_anchor_date to anchor_date;
alter table public.tasks rename column details to instructions;
alter table public.tasks rename column title to subject;

-- ---- additive columns ----
alter table public.checklist_templates add column if not exists created_by uuid;
alter table public.client_portal_tokens add column if not exists revoked boolean;
alter table public.comm_calls add column if not exists answered_at timestamptz;
alter table public.comm_calls add column if not exists completed_at timestamptz;
alter table public.comm_calls add column if not exists customer_phone_normalized text;
alter table public.comm_calls add column if not exists participants text[];
alter table public.comm_calls add column if not exists status text;
alter table public.comm_calls add column if not exists to_numbers text[];
alter table public.comm_messages add column if not exists customer_phone_normalized text;
alter table public.comm_messages add column if not exists status text;
alter table public.comm_messages add column if not exists to_numbers text[];
alter table public.company_settings add column if not exists accept_online_invoice_payments boolean;
alter table public.company_settings add column if not exists accept_online_quote_deposits boolean;
alter table public.company_settings add column if not exists allow_deposits boolean;
alter table public.company_settings add column if not exists default_deposit_type text;
alter table public.company_settings add column if not exists default_deposit_value numeric;
alter table public.company_settings add column if not exists default_payment_option text;
alter table public.company_settings add column if not exists email_footer_text text;
alter table public.company_settings add column if not exists email_header_text text;
alter table public.company_settings add column if not exists google_ads_webhook_url text;
alter table public.company_settings add column if not exists mileage_rate_cents integer;
alter table public.company_settings add column if not exists payment_notification_email text;
alter table public.company_settings add column if not exists send_payment_receipts boolean;
alter table public.company_settings add column if not exists services_text text;
alter table public.company_settings add column if not exists show_costs boolean;
alter table public.company_settings add column if not exists social_angi text;
alter table public.company_settings add column if not exists social_x text;
alter table public.company_settings add column if not exists social_yelp text;
alter table public.company_settings add column if not exists subscription_email_template text;
alter table public.custom_field_values add column if not exists value_boolean boolean;
alter table public.custom_field_values add column if not exists value_date date;
alter table public.custom_field_values add column if not exists value_datetime text;
alter table public.custom_field_values add column if not exists value_json jsonb;
alter table public.custom_field_values add column if not exists value_number numeric;
alter table public.custom_field_values add column if not exists value_text text;
alter table public.customer_contacts add column if not exists sort_order integer;
alter table public.customer_payment_methods add column if not exists autopay_enabled boolean;
alter table public.customer_subscriptions add column if not exists canceled_at timestamptz;
alter table public.customers add column if not exists ad_name text;
alter table public.customers add column if not exists book_reported_at timestamptz;
alter table public.customers add column if not exists campaign_name text;
alter table public.customers add column if not exists consent_timestamp timestamptz;
alter table public.customers add column if not exists customer_type text;
alter table public.customers add column if not exists form_name text;
alter table public.customers add column if not exists ga_client_id text;
alter table public.customers add column if not exists idempotency_key text;
alter table public.customers add column if not exists last_activity_at timestamptz;
alter table public.customers add column if not exists utm_campaign text;
alter table public.customers add column if not exists utm_medium text;
alter table public.customers add column if not exists utm_source text;
alter table public.document_settings add column if not exists invoice_contract_disclaimer text;
alter table public.document_settings add column if not exists invoice_late_stamp boolean;
alter table public.document_settings add column if not exists invoice_return_stub boolean;
alter table public.document_settings add column if not exists invoice_show_account_balance boolean;
alter table public.document_settings add column if not exists invoice_show_paid_date boolean;
alter table public.document_settings add column if not exists invoice_show_qty boolean;
alter table public.document_settings add column if not exists invoice_show_total_cost boolean;
alter table public.document_settings add column if not exists invoice_show_unit_price boolean;
alter table public.document_settings add column if not exists job_contract_disclaimer text;
alter table public.document_settings add column if not exists job_show_signature_line boolean;
alter table public.document_settings add column if not exists quote_contract_disclaimer text;
alter table public.document_settings add column if not exists quote_deposit_language text;
alter table public.document_settings add column if not exists quote_refer_as_estimate boolean;
alter table public.document_settings add column if not exists quote_show_qty boolean;
alter table public.document_settings add column if not exists quote_show_signature_line boolean;
alter table public.document_settings add column if not exists quote_show_total_cost boolean;
alter table public.document_settings add column if not exists quote_show_totals_footer boolean;
alter table public.document_settings add column if not exists quote_show_unit_price boolean;
alter table public.document_settings add column if not exists style_show_client_phone boolean;
alter table public.document_settings add column if not exists style_show_company_email boolean;
alter table public.document_settings add column if not exists style_show_company_name boolean;
alter table public.document_settings add column if not exists style_show_company_phone boolean;
alter table public.document_settings add column if not exists style_show_company_website boolean;
alter table public.expense_categories add column if not exists sort_order integer;
alter table public.expenses add column if not exists category text;
alter table public.expenses add column if not exists status text;
alter table public.invoices add column if not exists accept_ach boolean;
alter table public.invoices add column if not exists accept_card boolean;
alter table public.invoices add column if not exists created_by uuid;
alter table public.invoices add column if not exists currency text;
alter table public.invoices add column if not exists paid_at timestamptz;
alter table public.invoices add column if not exists stripe_customer_id text;
alter table public.jobs add column if not exists assigned_agent_id uuid;
alter table public.jobs add column if not exists created_by uuid;
alter table public.jobs add column if not exists deleted_at timestamptz;
alter table public.jobs add column if not exists job_type text;
alter table public.jobs add column if not exists scheduled_time text;
alter table public.pool_guides add column if not exists updated_by uuid;
alter table public.products_services add column if not exists type text;
alter table public.profiles add column if not exists user_id uuid;
alter table public.quotes add column if not exists converted_at timestamptz;
alter table public.quotes add column if not exists created_by uuid;
alter table public.quotes add column if not exists deposit_mode text;
alter table public.quotes add column if not exists deposit_type text;
alter table public.quotes add column if not exists deposit_value numeric;
alter table public.quotes add column if not exists discount_amount numeric;
alter table public.quotes add column if not exists tax_rate numeric;
alter table public.requests add column if not exists assigned_to uuid;
alter table public.requests add column if not exists created_by uuid;
alter table public.requests add column if not exists request_type text;
alter table public.requests add column if not exists scheduled_date date;
alter table public.requests add column if not exists scheduled_time text;
alter table public.tasks add column if not exists reminder_date date;
alter table public.visits add column if not exists job_id uuid;
alter table public.visits add column if not exists notes text;
alter table public.visits add column if not exists route_order integer;
alter table public.visits add column if not exists scheduled_time text;

-- ---- derived, read-only ----
alter table public.company_settings add column if not exists id uuid generated always as (company_id) stored;
alter table public.customer_subscriptions add column if not exists amount numeric generated always as (amount_cents / 100.0) stored;
alter table public.document_settings add column if not exists id uuid generated always as (company_id) stored;
alter table public.expenses add column if not exists amount numeric generated always as (amount_cents / 100.0) stored;
alter table public.invoices add column if not exists amount_due numeric generated always as ((total_cents - amount_paid_cents) / 100.0) stored;
alter table public.invoices add column if not exists amount_paid numeric generated always as (amount_paid_cents / 100.0) stored;
alter table public.jobs add column if not exists actual_cost numeric generated always as (actual_cost_cents / 100.0) stored;
alter table public.jobs add column if not exists estimated_cost numeric generated always as (estimated_cost_cents / 100.0) stored;
alter table public.products_services add column if not exists unit_cost numeric generated always as (unit_cost_cents / 100.0) stored;
alter table public.quote_line_items add column if not exists amount numeric generated always as ((quantity * unit_price_cents) / 100.0) stored;
alter table public.quote_line_items add column if not exists unit_amount numeric generated always as (unit_price_cents / 100.0) stored;
alter table public.quotes add column if not exists amount_total numeric generated always as (total_cents / 100.0) stored;

-- renames=32 adds=107 generated=12

-- ---- profiles.user_id: profiles.id IS the auth uid; the app spells it user_id
alter table public.profiles add column if not exists user_id uuid;
update public.profiles set user_id = id where user_id is distinct from id;
create or replace function public.profiles_user_id_mirrors_id()
returns trigger language plpgsql as $fn$
begin new.user_id := new.id; return new; end $fn$;
drop trigger if exists profiles_user_id_mirrors_id on public.profiles;
create trigger profiles_user_id_mirrors_id before insert or update on public.profiles
  for each row execute function public.profiles_user_id_mirrors_id();

-- ---- feature tables the baseline did not carry over ----
create table if not exists public.guide_media (
  id uuid primary key default gen_random_uuid(),
  caption text,
  created_at timestamptz not null default now(),
  guide_id uuid not null,
  property_id uuid not null,
  media_type text,
  media_url text,
  uploaded_by uuid
);
select public.tenantize('guide_media');

create table if not exists public.customer_report_sends (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  customer_id uuid,
  draft_body_override text,
  draft_subject text,
  error_message text,
  is_draft boolean default false,
  property_id uuid not null,
  recipient_email text,
  sent_by uuid,
  status text,
  token text,
  updated_at timestamptz not null default now(),
  visit_id uuid not null
);
select public.tenantize('customer_report_sends');

create table if not exists public.customer_report_settings (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  email_subject text,
  enabled boolean default false,
  include_notes boolean default false,
  include_photos boolean default false,
  intro_text text,
  max_inline_photos integer,
  sign_off text,
  updated_at timestamptz not null default now()
);
select public.tenantize('customer_report_settings');

create table if not exists public.recurring_invoice_configs (
  id uuid primary key default gen_random_uuid(),
  active boolean default false,
  amount numeric,
  created_at timestamptz not null default now(),
  customer_id uuid not null,
  day_of_month integer,
  description text,
  last_generated_at timestamptz,
  property_id uuid,
  updated_at timestamptz not null default now()
);
select public.tenantize('recurring_invoice_configs');

create table if not exists public.task_attachments (
  id uuid primary key default gen_random_uuid(),
  caption text,
  created_at timestamptz not null default now(),
  file_type text,
  file_url text,
  task_id uuid not null,
  uploaded_by uuid
);
select public.tenantize('task_attachments');

create table if not exists public.visit_qa_results (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  debris_severity text,
  dismissed_at timestamptz,
  dismissed_by uuid,
  dismissed_reason text,
  equipment_issues jsonb,
  error text,
  flags jsonb,
  property_id uuid,
  model text,
  overall_score integer,
  photo_count integer,
  raw_response jsonb,
  status text,
  tech_coaching_notes text,
  test_strip_detected boolean default false,
  test_strip_readings jsonb,
  updated_at timestamptz not null default now(),
  visible_debris boolean default false,
  visit_id uuid not null,
  water_clarity text
);
select public.tenantize('visit_qa_results');

create table if not exists public.notification_tracking_prefs (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  enabled boolean default false,
  observer_id uuid not null,
  tracked_user_id uuid not null,
  updated_at timestamptz not null default now()
);
select public.tenantize('notification_tracking_prefs');

create table if not exists public.push_tokens (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  device_name text,
  platform text,
  token text,
  updated_at timestamptz not null default now(),
  user_id uuid not null
);
select public.tenantize('push_tokens');

create table if not exists public.ai_conversations (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  last_message_at timestamptz default now(),
  title text,
  updated_at timestamptz not null default now(),
  user_id uuid not null
);
select public.tenantize('ai_conversations');

create table if not exists public.ai_messages (
  id uuid primary key default gen_random_uuid(),
  content text,
  conversation_id uuid not null,
  created_at timestamptz not null default now(),
  role text,
  user_id uuid not null
);
select public.tenantize('ai_messages');

create table if not exists public.call_intelligence_reports (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  created_by uuid,
  metadata jsonb,
  report_date date,
  source text,
  summary_md text,
  title text,
  updated_at timestamptz not null default now()
);
select public.tenantize('call_intelligence_reports');

create table if not exists public.lead_seen_at (
  seen_at timestamptz,
  user_id uuid primary key
);
select public.tenantize('lead_seen_at');

create table if not exists public.notification_preferences (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  notify_location_archived boolean default false,
  notify_missed_routes boolean default false,
  notify_new_jobs boolean default false,
  notify_new_leads boolean default false,
  notify_route_changes boolean default false,
  updated_at timestamptz not null default now(),
  user_id uuid not null
);
select public.tenantize('notification_preferences');

create table if not exists public.photo_comments (
  id uuid primary key default gen_random_uuid(),
  body text,
  created_at timestamptz not null default now(),
  photo_id uuid not null,
  updated_at timestamptz not null default now(),
  user_id uuid not null
);
select public.tenantize('photo_comments');

create table if not exists public.recommended_upgrades (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  created_by uuid,
  description text,
  property_id uuid not null,
  title text,
  updated_at timestamptz not null default now()
);
select public.tenantize('recommended_upgrades');

