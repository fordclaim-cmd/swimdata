-- ════════════════════════════════════════════════════════════════════════════
-- THE ACH CLEARING WINDOW: a deposit that has been DEBITED but not SETTLED
-- ════════════════════════════════════════════════════════════════════════════
--
-- Every double-collection guard in this project answers "has this deposit been
-- paid?" from two records, and BOTH of them only exist once the money has
-- SETTLED:
--
--   quotes.deposit_paid_cents          — credited by the webhook / the portal
--   sum(invoices.amount_paid) over the matching deposit invoices
--
-- ACH does not settle for days. `checkout.session.completed` arrives for a
-- us_bank_account session IMMEDIATELY with payment_status "unpaid", and a
-- portal Elements ACH PaymentIntent answers "processing" — in both cases the
-- customer's bank account has been debited and NEITHER record above exists.
-- The only trace was free text appended to quotes.notes, and free text is not
-- a record any guard reads.
--
-- MEASURED live on the volume tenant before this migration (temp quote #363,
-- amount_total 40000, deposit 25%): with a $100.00 ACH deposit in flight and
-- the in-flight note written exactly as the handler writes it,
-- ledgerPaidCents=0, invoicePaidCents=0, paidCents=0, remainingCents=10000 —
-- the FULL deposit, offered again to all three routes.
--
-- ── Why a table and not a column on quotes ──
--
-- A column (deposit_in_flight_cents + intent id) is the smaller change and it
-- keeps the answer next to deposit_paid_cents. It was rejected for one
-- concrete reason: the office route does not KNOW the payment intent id when
-- the money starts moving. collect-deposit mints a Checkout SESSION; the
-- PaymentIntent does not exist until the customer pays, and the async
-- settle/fail events that resolve the hold are keyed on the SESSION id. The
-- portal route is keyed on the PaymentIntent id. One column cannot carry two
-- different Stripe object kinds, and it cannot carry two concurrent partial
-- deposits either.
--
-- A pending INVOICE was rejected because it puts a debt that is not owed onto
-- a customer's account, and because every other reader of `invoices` — the
-- portal, the dashboards, AR aging, the reconciliation screens — would have to
-- learn a new status to stay correct.
--
-- ── This is a NEW fact, not a fourth copy of an old one ──
--
-- The standing objection to a separate record is that the answer then lives in
-- several places (see the three copies of depositDescriptionMatcher). This row
-- does not answer "how much has been paid". It answers a DIFFERENT question —
-- "how much has been debited and has not landed yet" — and the rule for which
-- rows count is written ONCE, in quote_deposit_holds_in_flight() below. All
-- three routes call that function; none of them re-implements the predicate.
--
-- ── The phantom-hold problem ──
--
-- A hold that is placed and never resolved would block a legitimate deposit
-- for ever. Three independent things stop that:
--   1. expires_at. Every read filters `expires_at > now()`, so the WORST case
--      of a crash, a dropped webhook or a Stripe event we never see is a hold
--      that lapses on its own. Nothing has to run for that to happen — no
--      sweeper, no cron (the one in this project is switched off), no human.
--   2. Resolution is an idempotent UPDATE keyed on (company_id,
--      stripe_object_id), so a redelivered event resolves the same row again
--      harmlessly and can never resolve somebody else's.
--   3. Placement is ON CONFLICT DO UPDATE ... WHERE status = 'pending', so a
--      hold that has already settled can never be re-opened by a late or
--      redelivered in-flight event.
--
-- The failure direction is deliberate. A hold that lingers OVER-blocks: the
-- office is refused a deposit it could legitimately take, and is told exactly
-- why and until when. A hold that is missing UNDER-blocks: the customer is
-- charged twice. Over-blocking is the recoverable one.

create table if not exists public.quote_deposit_holds (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  quote_id uuid not null references public.quotes(id) on delete cascade,
  customer_id uuid,

  -- The BASE deposit in flight, in integer cents. Never base + card surcharge:
  -- every figure this is compared against (requiredCents in collect-deposit,
  -- `required` in client-portal, outstandingCents in CollectDeposit.tsx, and
  -- quotes.deposit_paid_cents itself) is a base figure.
  amount_cents integer not null check (amount_cents > 0),

  -- The Stripe object whose later event resolves this hold. Two kinds, because
  -- the two routes start the money moving with two different objects:
  --   checkout_session — collect-deposit's Checkout session. Resolved by
  --                      checkout.session.async_payment_succeeded / _failed,
  --                      both of which carry the session id.
  --   payment_intent   — client-portal's Elements intent. Resolved by
  --                      payment_intent.succeeded / .payment_failed.
  stripe_object_id text not null,
  stripe_object_kind text not null
    check (stripe_object_kind in ('checkout_session', 'payment_intent')),

  status text not null default 'pending'
    check (status in ('pending', 'settled', 'released')),
  source text not null
    check (source in ('collect_deposit', 'client_portal', 'stripe_webhook')),

  -- The outer bound on how long this row may block a deposit. See (1) above.
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolution_note text,

  -- One hold per Stripe object per tenant. This is what makes both placement
  -- and resolution idempotent under Stripe's at-least-once delivery, and it is
  -- a constraint rather than a "does one exist?" read because a read can lose
  -- the race with a concurrent redelivery and a unique index cannot.
  constraint quote_deposit_holds_object_uk unique (company_id, stripe_object_id)
);

create index if not exists quote_deposit_holds_quote_pending_idx
  on public.quote_deposit_holds (quote_id, status, expires_at);
create index if not exists quote_deposit_holds_company_id_idx
  on public.quote_deposit_holds (company_id);

alter table public.quote_deposit_holds enable row level security;
alter table public.quote_deposit_holds force row level security;

-- READ-ONLY from the browser, on purpose.
--
-- The office screen needs to SEE a hold so it can say "a $100.00 bank payment
-- is clearing" instead of refusing with no explanation. It must not be able to
-- write one, and above all it must not be able to DELETE one — a guard the
-- client it is guarding can drop is not a guard. Holds are placed and resolved
-- only by the service-role functions below, from the Stripe event path.
drop policy if exists tenant_select on public.quote_deposit_holds;
create policy tenant_select on public.quote_deposit_holds
  for select to authenticated
  using (company_id = (select public.auth_company_id()));

-- ── The predicate. ONE implementation, three callers. ──
--
-- `status = 'pending' AND expires_at > now()` is the whole rule for whether a
-- hold blocks a deposit, and it is written here and nowhere else.
-- collect-deposit, client-portal and CollectDeposit.tsx all reach it through
-- these two functions; none of them writes the predicate itself. That is
-- deliberate: the existing three-way duplication of depositDescriptionMatcher
-- is exactly the defect this design refuses to repeat.
create or replace function public.quote_deposit_holds_in_flight(
  p_quote_id uuid,
  p_company_id uuid default null
)
returns table (
  id uuid,
  amount_cents integer,
  stripe_object_id text,
  stripe_object_kind text,
  source text,
  created_at timestamptz,
  expires_at timestamptz
)
language sql
stable
security invoker
set search_path to ''
as $$
  select h.id, h.amount_cents, h.stripe_object_id, h.stripe_object_kind,
         h.source, h.created_at, h.expires_at
  from public.quote_deposit_holds h
  where h.quote_id = p_quote_id
    and h.status = 'pending'
    and h.expires_at > now()
    -- Service-role callers bypass RLS entirely, so they MUST pass their tenant
    -- and it is applied here. Browser callers pass null and are fenced by the
    -- tenant_select policy above instead.
    and (p_company_id is null or h.company_id = p_company_id)
  order by h.created_at
$$;

create or replace function public.quote_deposit_hold_cents(
  p_quote_id uuid,
  p_company_id uuid default null
)
returns integer
language sql
stable
security invoker
set search_path to ''
as $$
  -- Sums the SAME function the detail listing uses; the predicate is not
  -- repeated here.
  select coalesce(sum(f.amount_cents), 0)::integer
  from public.quote_deposit_holds_in_flight(p_quote_id, p_company_id) f
$$;

-- ── Placement. Service role only. ──
--
-- Called from the Stripe event path the moment the customer's bank account has
-- actually been debited — checkout.session.completed with payment_status
-- "unpaid", or payment_intent.processing — and NOT when a checkout page is
-- merely opened. Opening a checkout moves no money, and holding on it would
-- refuse a legitimate second attempt for no reason.
--
-- Returns the hold id, or null when the conflicting row is no longer pending
-- (already settled or released) — a late in-flight event must never re-open a
-- deposit that has already landed.
create or replace function public.place_quote_deposit_hold(
  p_company_id uuid,
  p_quote_id uuid,
  p_customer_id uuid,
  p_amount_cents integer,
  p_stripe_object_id text,
  p_stripe_object_kind text,
  p_source text,
  p_hold_days integer default 14
)
returns uuid
language sql
volatile
security invoker
set search_path to ''
as $$
  insert into public.quote_deposit_holds (
    company_id, quote_id, customer_id, amount_cents,
    stripe_object_id, stripe_object_kind, source, expires_at
  )
  values (
    p_company_id, p_quote_id, p_customer_id, p_amount_cents,
    p_stripe_object_id, p_stripe_object_kind, p_source,
    now() + make_interval(days => greatest(coalesce(p_hold_days, 14), 1))
  )
  on conflict (company_id, stripe_object_id) do update
    set amount_cents = excluded.amount_cents,
        -- Only ever extended, never shortened: a redelivery of an older event
        -- must not pull the expiry of a live hold in.
        expires_at = greatest(public.quote_deposit_holds.expires_at, excluded.expires_at)
    where public.quote_deposit_holds.status = 'pending'
  returning id
$$;

-- ── Resolution. Service role only. ──
--
-- 'settled'  — the money landed. Whoever settled it credited
--              quotes.deposit_paid_cents and wrote the deposit invoice, so the
--              hold must stop counting or the same deposit would be counted
--              twice and block a legitimate SECOND partial deposit.
-- 'released' — the bank returned it, or the intent failed/was cancelled.
--              Nothing was ever credited, so nothing is reversed; the customer
--              is left exactly where they were before they paid.
--
-- Idempotent: only a row still `pending` is touched, so a redelivered event
-- returns 0 and changes nothing. The row count is RETURNED rather than
-- discarded, because "the UPDATE matched no rows" is a success in Postgres and
-- the caller has to be able to tell that apart from "resolved".
create or replace function public.resolve_quote_deposit_hold(
  p_company_id uuid,
  p_stripe_object_id text,
  p_resolution text,
  p_note text default null
)
returns integer
language plpgsql
volatile
security invoker
set search_path to ''
as $$
declare
  v_rows integer;
begin
  if p_resolution not in ('settled', 'released') then
    raise exception 'resolve_quote_deposit_hold: resolution must be settled or released, got %', p_resolution
      using errcode = 'invalid_parameter_value';
  end if;
  update public.quote_deposit_holds
     set status = p_resolution,
         resolved_at = now(),
         resolution_note = p_note
   where company_id = p_company_id
     and stripe_object_id = p_stripe_object_id
     and status = 'pending';
  get diagnostics v_rows = row_count;
  return v_rows;
end
$$;

-- Reads are for the office screen as well as the edge functions; writes are
-- for the Stripe event path alone. `authenticated` is not granted the writers,
-- so the browser cannot place a hold and — the one that matters — cannot
-- release one to get past it.
--
-- `anon` and `authenticated` are named EXPLICITLY. `revoke ... from public`
-- alone was not enough: this project has ALTER DEFAULT PRIVILEGES granting
-- EXECUTE on new public functions to both roles, so after the revoke the ACL
-- still read `anon=X, authenticated=X` — measured. RLS would have caught it
-- anyway (these run SECURITY INVOKER and the table's only policy is SELECT, so
-- an UPDATE from the browser matches no rows), but a guard the guarded client
-- can call is not a guard worth relying on.
revoke all on function public.place_quote_deposit_hold(uuid, uuid, uuid, integer, text, text, text, integer) from public, anon, authenticated;
revoke all on function public.resolve_quote_deposit_hold(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.place_quote_deposit_hold(uuid, uuid, uuid, integer, text, text, text, integer) to service_role;
grant execute on function public.resolve_quote_deposit_hold(uuid, text, text, text) to service_role;
grant execute on function public.quote_deposit_holds_in_flight(uuid, uuid) to authenticated, service_role;
grant execute on function public.quote_deposit_hold_cents(uuid, uuid) to authenticated, service_role;
