-- ============================================================================
-- Autopay + subscription seed for the owner's tenant, "Florida's Best Pools".
-- RUN BY HAND, FROM THE SQL EDITOR (or the Supabase MCP). Safe to re-run.
-- ============================================================================
--
-- WHY THIS EXISTS
-- customer_subscriptions and customer_payment_methods held ZERO rows in every
-- tenant in this project. Every screen that branches on a subscription status
-- or an autopay flag had therefore never rendered with data in its life, and
-- an empty table cannot tell you whether the branch under it is right. This
-- file gives those branches something to be wrong about.
--
-- NOT REAL MONEY. NOT STRIPE. Read this twice.
-- Nothing here touched Stripe. "Florida's Best Pools" has no Stripe Connect
-- account at all (companies.stripe_connect_account_id is null), so there is no
-- account to create test-mode charges on -- the charges_disabled account seen
-- during triage belongs to a DIFFERENT tenant, "My Pool Company". These rows
-- are hand-written to look like the rows Stripe's webhook would have written,
-- so the screens have something coherent to render. They are NOT settlement.
-- No money moved. No payout will ever arrive for them.
--
-- Every Stripe-shaped id here contains the literal string SEEDTEST:
--     cus_SEEDTEST_01   pm_SEEDTEST_01   sub_SEEDTEST_01
--     in_SEEDTEST_01    pi_SEEDTEST_01   ch_SEEDTEST_01   evt_SEEDTEST_01
-- Stripe ids are base58 and never contain a run like that, so these cannot
-- collide with a real object, and anybody reading a row can see in one glance
-- that it is fake. Every seeded invoice and payment also carries the sentence
-- "SEEDED TEST DATA" in its notes column.
--
-- REVERSIBLE. Run seed-autopay-subscriptions-teardown.sql. The teardown keys
-- off the SEEDTEST marker, which is plain data -- it still works if the
-- seed_autopay schema has been dropped or this file is gone.
--
-- TENANT FENCE. target() hard-codes the tenant id AND checks its name before
-- returning it, so a careless copy-paste of a company id cannot point this at
-- the wrong book.
--
-- STABLE TARGETS. Rows attach to REAL existing customers and properties,
-- picked by row_number() over (order by customers.id) -- a pure function of
-- the tenant's own data, so a re-run picks exactly the same twelve people and
-- converges instead of duplicating. Nothing calls random() and nothing invents
-- a customer.
--
-- ---------------------------------------------------------------------------
-- HOW TO RUN
--     \i supabase/scripts/seed-autopay-subscriptions.sql
--   or paste it whole into the SQL editor. It is one transaction-safe pass;
--   there is no chunking, it writes ~40 rows.
--
-- HOW TO UNDO
--     \i supabase/scripts/seed-autopay-subscriptions-teardown.sql
--
-- WHAT IT COVERS (the states the screens actually branch on)
--   subscriptions   active / past_due / paused / cancelled
--                   month and year intervals
--                   one active row with a NULL stripe_subscription_id
--                     (the "Send Link" flow that was never completed)
--   payment methods autopay ON with a card
--                   autopay ON with a us_bank_account (ACH)
--                   a saved card with autopay OFF
--                   an EXPIRED card that is still flagged autopay ON
--                   two methods on one customer (one default, one not)
--   money           a paid invoice + succeeded payment
--                   an autopay customer whose LATEST invoice FAILED
--                   a partially paid invoice
--                   a refunded invoice + refunded payment
--                   an unpaid sent invoice with no payment at all
--
-- WHAT IT DELIBERATELY DOES NOT SEED
--   public.tenant_usage. Nothing in this repo reads or writes it -- not one
--   edge function, not one screen, and v_company_usage computes its counts
--   live from companies/profiles instead. Seeding a table with no reader
--   proves nothing and leaves residue, so it is left empty on purpose.
-- ============================================================================

create schema if not exists seed_autopay;

-- ── Tenant fence ────────────────────────────────────────────────────────────
create or replace function seed_autopay.target() returns uuid
language plpgsql stable as $fn$
declare
  v_company uuid := '533b743b-0551-4b86-866b-dc602e6b0c2f';
begin
  if not exists (
    select 1 from public.companies c
     where c.id = v_company and c.name = 'Florida''s Best Pools'
  ) then
    raise exception
      'seed target % is not Florida''s Best Pools -- refusing to write', v_company
      using errcode = 'insufficient_privilege';
  end if;
  return v_company;
end
$fn$;

-- ── The twelve people this seed attaches to ─────────────────────────────────
-- Pure function of the tenant's own data: same twelve on every run.
create or replace function seed_autopay.targets()
returns table (
  slot         int,
  customer_id  uuid,
  property_id  uuid,
  rate_cents   int
)
language sql stable as $fn$
  select rn::int, customer_id, property_id, coalesce(rate_cents, 12000)::int
  from (
    select c.id as customer_id,
           p.id as property_id,
           sa.rate_cents,
           row_number() over (order by c.id) as rn
      from public.customers c
      join public.properties p
        on p.company_id = c.company_id and p.customer_id = c.id and p.active
      left join lateral (
        select s.rate_cents
          from public.service_agreements s
         where s.property_id = p.id and s.status = 'active'
         order by s.created_at, s.id
         limit 1
      ) sa on true
     where c.company_id = seed_autopay.target()
  ) ranked
  where rn <= 12;
$fn$;

-- Deterministic primary keys. md5 of a stable label -> the same uuid forever,
-- which is what makes "on conflict do update" a convergence rather than a
-- duplicate.
create or replace function seed_autopay.rid(p_label text) returns uuid
language sql immutable as $fn$
  select md5('seedpay/' || p_label)::uuid;
$fn$;


-- ════════════════════════════════════════════════════════════════════════════
-- 1. PAYMENT METHODS
-- ════════════════════════════════════════════════════════════════════════════
-- last4 values are the well-known Stripe test-card tails (4242 Visa, 4444
-- Mastercard, 0005 Amex, 0341 the "attaches but fails on charge" card). They
-- are documentation, not credentials: only the last four digits are stored and
-- no card number exists anywhere in this file.
insert into public.customer_payment_methods
  (id, company_id, customer_id, stripe_customer_id, stripe_payment_method_id,
   payment_type, brand, last4, exp_month, exp_year, is_default, autopay_enabled,
   created_at)
select
  seed_autopay.rid(v.label),
  seed_autopay.target(),
  t.customer_id,
  'cus_SEEDTEST_' || lpad(t.slot::text, 2, '0'),
  'pm_SEEDTEST_'  || v.label,
  v.payment_type,
  v.brand,
  v.last4,
  v.exp_month,
  v.exp_year,
  v.is_default,
  v.autopay_enabled,
  now() - (v.age_days || ' days')::interval
from (values
  -- slot, label,   type,               brand,        last4, exp_m, exp_y, default, autopay, age
  ( 1, 'pm01',  'card',             'visa',        '4242',  11, 2030, true,  true,  180),
  ( 2, 'pm02',  'card',             'mastercard',  '4444',   4, 2029, true,  true,  150),
  ( 3, 'pm03',  'card',             'amex',        '0005',   9, 2028, true,  true,  120),
  -- The autopay customer whose latest invoice failed. Card is live; the charge
  -- was declined. This is the row that should make the office chase somebody.
  ( 4, 'pm04',  'card',             'visa',        '0341',   6, 2029, true,  true,   90),
  -- ACH on autopay.
  ( 5, 'pm05',  'us_bank_account',  'Wells Fargo', '6789', null, null, true,  true,   75),
  -- Cancelled subscription, card left behind with autopay switched off.
  ( 6, 'pm06',  'card',             'visa',        '4242',   3, 2029, true,  false,  200),
  -- A SAVED CARD WITH AUTOPAY OFF and no subscription at all: the customer
  -- keeps a card on file and pays each invoice by hand.
  ( 9, 'pm09',  'card',             'mastercard',  '4444',   8, 2027, true,  false,  100),
  -- AN EXPIRED CARD still flagged autopay ON. Nothing in the app looks at
  -- exp_month/exp_year, so this row is indistinguishable from a good one on
  -- every screen -- which is the point of seeding it.
  (10, 'pm10',  'card',             'visa',        '4242',   1, 2024, true,  true,   400),
  -- Two methods on one customer: a default card on autopay and a secondary
  -- bank account that is not.
  (11, 'pm11a', 'card',             'visa',        '4242',   5, 2030, true,  true,    60),
  (11, 'pm11b', 'us_bank_account',  'Chase',       '4321', null, null, false, false,   60),
  -- Autopay armed but never yet charged: no invoice, no payment.
  (12, 'pm12',  'card',             'discover',    '1117',  12, 2031, true,  true,    30)
) as v(slot, label, payment_type, brand, last4, exp_month, exp_year,
       is_default, autopay_enabled, age_days)
join seed_autopay.targets() t on t.slot = v.slot
on conflict (id) do update set
  customer_id       = excluded.customer_id,
  payment_type      = excluded.payment_type,
  brand             = excluded.brand,
  last4             = excluded.last4,
  exp_month         = excluded.exp_month,
  exp_year          = excluded.exp_year,
  is_default        = excluded.is_default,
  autopay_enabled   = excluded.autopay_enabled;


-- ════════════════════════════════════════════════════════════════════════════
-- 2. SUBSCRIPTIONS
-- ════════════════════════════════════════════════════════════════════════════
-- `status` is the sub_status enum, whose members are British:
--     active, past_due, paused, cancelled
-- Stripe spells it "canceled". Do not write the American spelling here; it is
-- a 22P02 that rejects the whole statement.
--
-- `amount` is in CENTS and is the amount charged PER `interval`. The annual
-- rows are a year's service in one number, not a monthly figure.
insert into public.customer_subscriptions
  (id, company_id, customer_id, property_id,
   stripe_subscription_id, stripe_customer_id, stripe_price_id,
   status, amount, "interval",
   current_period_start, current_period_end, canceled_at, created_at, updated_at)
select
  seed_autopay.rid(v.label),
  seed_autopay.target(),
  t.customer_id,
  t.property_id,
  case when v.has_stripe_id
       then 'sub_SEEDTEST_' || v.label
       else null end,
  'cus_SEEDTEST_' || lpad(t.slot::text, 2, '0'),
  'price_SEEDTEST_' || v.billing_interval,
  v.status::public.sub_status,
  case when v.billing_interval = 'year'
       then t.rate_cents * 12 - (t.rate_cents * 12 / 12)   -- one month free on annual
       else t.rate_cents end,
  v.billing_interval,
  v.period_start,
  v.period_end,
  v.canceled_at,
  v.period_start - interval '120 days',
  now()
from (values
  -- label,  slot, status,      interval, has_stripe_id, period_start,                     period_end,                       canceled_at
  ('sub01',   1,  'active',    'month',  true,  date_trunc('month', now()),               date_trunc('month', now()) + interval '1 month',  null::timestamptz),
  ('sub02',   2,  'active',    'month',  true,  date_trunc('month', now()),               date_trunc('month', now()) + interval '1 month',  null),
  -- ANNUAL. Renews eight months out. Every "/mo" on a screen is wrong for this row.
  ('sub03',   3,  'active',    'year',   true,  date_trunc('month', now()) - interval '4 months', date_trunc('month', now()) + interval '8 months', null),
  -- PAST DUE: the autopay charge bounced, see invoice inv04 / payment pay04.
  ('sub04',   4,  'past_due',  'month',  true,  date_trunc('month', now()) - interval '1 month',  date_trunc('month', now()),                       null),
  -- PAUSED over the winter; period_end is the agreed restart.
  ('sub05',   5,  'paused',    'month',  true,  date_trunc('month', now()) - interval '2 months', date_trunc('month', now()) + interval '2 months', null),
  -- CANCELLED, monthly. Note the British spelling in the data.
  ('sub06',   6,  'cancelled', 'month',  true,  date_trunc('month', now()) - interval '3 months', date_trunc('month', now()) - interval '2 months', now() - interval '68 days'),
  -- CANCELLED, annual, mid-term.
  ('sub07',   7,  'cancelled', 'year',   true,  date_trunc('month', now()) - interval '7 months', date_trunc('month', now()) + interval '5 months', now() - interval '40 days'),
  -- ACTIVE with NO stripe_subscription_id: "Send Link" was used, the customer
  -- never finished checkout, and the row was written anyway. The Sync and
  -- Cancel buttons on this row call Stripe with a null id.
  ('sub08',   8,  'active',    'month',  false, date_trunc('month', now()),               date_trunc('month', now()) + interval '1 month',  null),
  -- The commercial account: large monthly, and the invoice is only part paid.
  ('sub10',  10,  'active',    'month',  true,  date_trunc('month', now()),               date_trunc('month', now()) + interval '1 month',  null)
) as v(label, slot, status, billing_interval, has_stripe_id,
       period_start, period_end, canceled_at)
join seed_autopay.targets() t on t.slot = v.slot
on conflict (id) do update set
  customer_id            = excluded.customer_id,
  property_id            = excluded.property_id,
  stripe_subscription_id = excluded.stripe_subscription_id,
  stripe_price_id        = excluded.stripe_price_id,
  status                 = excluded.status,
  amount                 = excluded.amount,
  "interval"             = excluded."interval",
  current_period_start   = excluded.current_period_start,
  current_period_end     = excluded.current_period_end,
  canceled_at            = excluded.canceled_at;


-- ════════════════════════════════════════════════════════════════════════════
-- 3. INVOICES
-- ════════════════════════════════════════════════════════════════════════════
-- Guarded with NOT EXISTS rather than ON CONFLICT because invoices carry a
-- BEFORE INSERT trigger that draws the next invoice_number from the tenant's
-- counter. ON CONFLICT would still fire it and burn a number on every re-run.
insert into public.invoices
  (id, company_id, customer_id, property_id, status,
   issued_at, due_date, subtotal_cents, tax_cents, amount_due, amount_paid,
   currency, paid_at, sent_at,
   stripe_invoice_id, stripe_payment_intent_id, stripe_customer_id,
   description, notes, created_at, updated_at)
select
  seed_autopay.rid(v.label),
  seed_autopay.target(),
  t.customer_id,
  t.property_id,
  v.status::public.invoice_status,
  v.issued_at::date,
  v.due_date::date,
  v.amount, 0, v.amount, v.paid,
  'usd',
  v.paid_at,
  v.issued_at,
  'in_SEEDTEST_' || v.label,
  'pi_SEEDTEST_' || v.label,
  'cus_SEEDTEST_' || lpad(t.slot::text, 2, '0'),
  v.description,
  'SEEDED TEST DATA (seed-autopay-subscriptions.sql). Not a real Stripe '
    || 'invoice and not real settlement -- no money moved.',
  v.issued_at,
  now()
from (values
  -- label,  slot, status,   amount, paid,   issued_at,                                  due_date,                                    paid_at,                        description
  ('inv01',   1,  'paid',    17000, 17000, now() - interval '20 days', now() - interval '6 days',  now() - interval '19 days', 'Monthly pool service - autopay'),
  ('inv02',   2,  'paid',    16000, 16000, now() - interval '18 days', now() - interval '4 days',  now() - interval '18 days', 'Monthly pool service - autopay'),
  -- Annual subscription, billed as one invoice.
  ('inv03',   3,  'paid',   121000,121000, now() - interval '4 months',now() - interval '110 days',now() - interval '4 months','Annual pool service agreement - paid in advance'),
  -- The autopay customer's OLDER invoice, which DID clear. Seeded so that
  -- inv04 below is genuinely the LATEST one and genuinely the failure.
  ('inv04a',  4,  'paid',    13500, 13500, now() - interval '50 days', now() - interval '36 days', now() - interval '50 days', 'Monthly pool service - autopay'),
  -- >>> THE LATEST INVOICE FOR AN AUTOPAY CUSTOMER, AND IT FAILED. <<<
  -- Sent, overdue, nothing collected; payment pay04 is status 'failed'.
  ('inv04',   4,  'sent',    13500,     0, now() - interval '20 days', now() - interval '6 days',  null::timestamptz,          'Monthly pool service - autopay charge declined'),
  -- Partially paid: the club paid $200 of $440.
  ('inv10',  10,  'partial', 44000, 20000, now() - interval '15 days', now() - interval '1 day',   null,                       'Monthly pool service - commercial'),
  -- Sent and simply not paid yet. Customer 12 is on autopay but has never been
  -- charged, so InvoiceDetail should offer the "Charge Card" button here.
  ('inv12',  12,  'sent',    15000,     0, now() - interval '5 days',  now() + interval '9 days',  null,                       'Monthly pool service'),
  -- Refunded end to end.
  ('inv11',  11,  'refunded',17000, 17000, now() - interval '35 days', now() - interval '21 days', now() - interval '34 days', 'Monthly pool service - refunded after cancellation')
) as v(label, slot, status, amount, paid, issued_at, due_date, paid_at, description)
join seed_autopay.targets() t on t.slot = v.slot
where not exists (
  select 1 from public.invoices i where i.id = seed_autopay.rid(v.label)
);


-- ════════════════════════════════════════════════════════════════════════════
-- 4. PAYMENTS
-- ════════════════════════════════════════════════════════════════════════════
-- fee_cents is Stripe's standard 2.9% + 30c on card, 0.8% capped at $5 on ACH.
-- net_cents is what would have landed in the bank -- if any of this were real,
-- which it is not.
insert into public.payments
  (id, company_id, invoice_id, customer_id,
   amount_cents, fee_cents, net_cents, refunded_cents,
   method, status,
   stripe_charge_id, stripe_payment_intent_id, stripe_event_id,
   received_at, notes, created_at)
select
  seed_autopay.rid(v.label),
  seed_autopay.target(),
  seed_autopay.rid(v.invoice_label),
  t.customer_id,
  v.amount,
  v.fee,
  v.amount - v.fee,
  v.refunded,
  v.method::public.payment_method,
  v.status::public.payment_status,
  'ch_SEEDTEST_'  || v.label,
  'pi_SEEDTEST_'  || v.invoice_label,
  'evt_SEEDTEST_' || v.label,
  v.received_at,
  'SEEDED TEST DATA (seed-autopay-subscriptions.sql). Not a real Stripe charge '
    || 'and not real settlement -- no money moved, no payout will follow.'
    || case when v.status = 'failed'
            then ' Simulated decline: card_declined / insufficient_funds.'
            else '' end,
  v.received_at
from (values
  -- label,  slot, invoice_label, amount, fee,  refunded, method, status,       received_at
  ('pay01',   1,  'inv01',        17000,  523,    0, 'card', 'succeeded', now() - interval '19 days'),
  ('pay02',   2,  'inv02',        16000,  494,    0, 'card', 'succeeded', now() - interval '18 days'),
  ('pay03',   3,  'inv03',       121000, 3539,    0, 'card', 'succeeded', now() - interval '4 months'),
  ('pay04a',  4,  'inv04a',       13500,  422,    0, 'card', 'succeeded', now() - interval '50 days'),
  -- >>> THE FAILED AUTOPAY CHARGE. Nothing collected, no fee taken. <<<
  ('pay04',   4,  'inv04',        13500,    0,    0, 'card', 'failed',    now() - interval '19 days'),
  -- Part payment against a $440 invoice.
  ('pay10',  10,  'inv10',        20000,  610,    0, 'card', 'succeeded', now() - interval '13 days'),
  -- Refunded in full: amount stays, refunded_cents matches it.
  ('pay11',  11,  'inv11',        17000,  523,17000, 'card', 'refunded',  now() - interval '34 days'),
  -- ACH, still clearing against customer 12's open invoice. Tests the
  -- 'pending' branch and the ACH fee cap. Same customer as the invoice it
  -- pays -- payments.customer_id and invoices.customer_id are not tied
  -- together by any constraint, so it is on the seed to keep them coherent.
  ('pay12',  12,  'inv12',        15000,  120,    0, 'ach',  'pending',   now() - interval '2 days')
) as v(label, slot, invoice_label, amount, fee, refunded, method, status, received_at)
join seed_autopay.targets() t on t.slot = v.slot
where not exists (
  select 1 from public.payments p where p.id = seed_autopay.rid(v.label)
);


-- ── What landed ─────────────────────────────────────────────────────────────
select 'customer_payment_methods' as table_name,
       count(*) filter (where stripe_payment_method_id like '%SEEDTEST%') as seeded,
       count(*) as total_in_tenant
  from public.customer_payment_methods where company_id = seed_autopay.target()
union all
select 'customer_subscriptions',
       count(*) filter (where stripe_price_id like '%SEEDTEST%'),
       count(*)
  from public.customer_subscriptions where company_id = seed_autopay.target()
union all
select 'invoices',
       count(*) filter (where stripe_invoice_id like '%SEEDTEST%'),
       count(*)
  from public.invoices where company_id = seed_autopay.target()
union all
select 'payments',
       count(*) filter (where stripe_charge_id like '%SEEDTEST%'),
       count(*)
  from public.payments where company_id = seed_autopay.target();
