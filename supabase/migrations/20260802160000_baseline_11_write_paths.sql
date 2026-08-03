-- ============================================================================
-- baseline_11 — the write paths
--
-- baseline_09 was built from an audit of what the app READS. That missed an
-- entire class of breakage: the columns it only ever WRITES, in
-- .insert()/.update()/.upsert() payloads. A second audit of write payloads
-- found 57 more divergences.
--
-- It also caught a design mistake in baseline_09: money was exposed as
-- GENERATED columns derived from `_cents`. Generated columns are read-only, and
-- the app writes every one of them — so `amount_paid`, `amount_due`,
-- `amount_total`, `estimated_cost`, `actual_cost`, `unit_cost` and `amount`
-- would have failed on every insert. They are real columns again here.
--
-- The units are NOT uniform, and were each read off the app rather than guessed:
--   CENTS   invoices.amount_paid / amount_due   (written as `total * 100`)
--           quotes.amount_total                 (written as `totalCents`)
--           customer_subscriptions.amount       (divided by 100 for MRR)
--           *_line_items.unit_amount / amount   (written as `unit * 100`)
--   DOLLARS jobs.estimated_cost / actual_cost   (rendered `$${v.toFixed(2)}`)
--           products_services.unit_cost         (a price input)
--           expenses.amount                     (`parseFloat(total)`)
-- Where the value is cents, the existing `_cents` column is renamed rather than
-- duplicated, so there is exactly one money column and nothing can drift.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Undo the generated money columns from baseline_09
-- ---------------------------------------------------------------------------
alter table public.invoices               drop column if exists amount_paid,
                                          drop column if exists amount_due;
alter table public.quotes                 drop column if exists amount_total;
alter table public.jobs                   drop column if exists actual_cost,
                                          drop column if exists estimated_cost;
alter table public.expenses               drop column if exists amount;
alter table public.products_services      drop column if exists unit_cost;
alter table public.quote_line_items       drop column if exists amount,
                                          drop column if exists unit_amount;
alter table public.customer_subscriptions drop column if exists amount;

-- ---------------------------------------------------------------------------
-- 2. Cents: rename in place — one column, one truth
-- ---------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from information_schema.columns where table_schema='public'
             and table_name='invoices' and column_name='amount_paid_cents') then
    alter table public.invoices rename column amount_paid_cents to amount_paid;
  end if;
  if exists (select 1 from information_schema.columns where table_schema='public'
             and table_name='invoices' and column_name='total_cents') then
    alter table public.invoices rename column total_cents to amount_due;
  end if;
  if exists (select 1 from information_schema.columns where table_schema='public'
             and table_name='quotes' and column_name='total_cents') then
    alter table public.quotes rename column total_cents to amount_total;
  end if;
  if exists (select 1 from information_schema.columns where table_schema='public'
             and table_name='customer_subscriptions' and column_name='amount_cents') then
    alter table public.customer_subscriptions rename column amount_cents to amount;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 3. Dollars, and the line-item cents the app writes directly
-- ---------------------------------------------------------------------------
alter table public.jobs               add column if not exists estimated_cost numeric,
                                      add column if not exists actual_cost    numeric;
alter table public.products_services  add column if not exists unit_cost      numeric,
                                      add column if not exists updated_at     timestamptz default now();
alter table public.expenses           add column if not exists amount         numeric;
alter table public.quote_line_items   add column if not exists unit_amount    integer,
                                      add column if not exists amount         integer;
alter table public.invoice_line_items add column if not exists unit_amount    integer,
                                      add column if not exists amount         integer;

-- ---------------------------------------------------------------------------
-- 4. Columns only the write paths reach
-- ---------------------------------------------------------------------------
alter table public.customers
  add column if not exists first_name           text,
  add column if not exists last_name            text,
  add column if not exists autopay_enabled      boolean,
  add column if not exists has_screen_enclosure boolean,
  add column if not exists heavy_debris_load    boolean;

-- `description` is the invoice subject; `notes` is the memo. baseline_09 renamed
-- notes -> description, which collapsed two distinct fields. Restore `notes`.
alter table public.invoices
  add column if not exists property_id uuid,
  add column if not exists notes       text;

alter table public.activity_log
  add column if not exists entity_label text,
  add column if not exists metadata     jsonb;

alter table public.checklist_templates add column if not exists property_id uuid;

alter table public.customer_payment_methods
  add column if not exists payment_type       text,
  add column if not exists stripe_customer_id text;

alter table public.customer_subscriptions
  add column if not exists stripe_customer_id   text,
  add column if not exists stripe_price_id      text,
  add column if not exists current_period_start timestamptz,
  add column if not exists property_id          uuid;

alter table public.equipment
  add column if not exists brand     text,
  add column if not exists condition text,
  add column if not exists name      text,
  add column if not exists photo_url text;

alter table public.pool_guides
  add column if not exists content    text,
  add column if not exists created_by uuid;

alter table public.quotes
  add column if not exists contract_text  text,
  add column if not exists internal_notes text,
  add column if not exists rejected_at    timestamptz;

alter table public.company_settings
  add column if not exists business_hours      jsonb,
  add column if not exists date_format         text,
  add column if not exists first_day           text,
  add column if not exists show_business_hours boolean,
  add column if not exists tax_description     text,
  add column if not exists tax_id              text,
  add column if not exists tax_id_secondary    text,
  add column if not exists tax_name            text,
  add column if not exists tax_rate            numeric,
  add column if not exists time_format         text,
  add column if not exists country             text;

alter table public.document_settings
  add column if not exists style_footer_font_size text,
  add column if not exists style_header_layout    text,
  add column if not exists style_header_style     text,
  add column if not exists style_logo_size        text,
  add column if not exists style_theme_color      text;

alter table public.expenses
  add column if not exists description text,
  add column if not exists receipt_url text;

alter table public.requests add column if not exists location_override text;
alter table public.visits   add column if not exists photo_url         text;

alter table public.customer_subscriptions
  drop constraint if exists cs_property_same_tenant;
alter table public.customer_subscriptions
  add constraint cs_property_same_tenant foreign key (company_id, property_id)
    references public.properties (company_id, id) on delete set null;
