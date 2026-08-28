-- ============================================================================
-- D4 — line items: ONE unit price, enforced by the database.
--
-- ---------------------------------------------------------------------------
-- THE DEFECT, measured
-- ---------------------------------------------------------------------------
-- invoice_line_items and quote_line_items each carry TWO records of the same
-- money:
--
--   unit_price_cents  integer NOT NULL DEFAULT 0   -- the normalized column
--   unit_amount       integer NULL                 -- the legacy pair, cents
--   amount            integer NULL                 -- legacy line total, cents
--
-- Every application write path -- manage-invoices, generate-recurring-invoices,
-- collect-deposit, client-portal, stripe-webhook, QuoteCreate, QuoteDetail,
-- InvoiceCreate, qa-pipeline-test -- writes ONLY the legacy pair. The SQL seed
-- (supabase/scripts/seed-volume-book.sql) writes all three. Nothing in the app
-- writes unit_price_cents on a line item at all.
--
-- Measured on 2026-08-27 across every tenant, before this migration:
--
--   invoice_line_items   1142 rows   1 row: unit_price_cents 0, unit_amount 10000
--                                    6 rows: unit_amount NULL, unit_price_cents set
--   quote_line_items      499 rows   0 rows: unit_price_cents 0, unit_amount set
--                                    1 row : unit_amount NULL, unit_price_cents set
--
-- So the divergence runs in BOTH directions. The deposit path leaves the
-- NOT NULL normalized column at 0 while the real price sits in unit_amount
-- ("Deposit for Quote #953C130E", unit_price_cents 0 / unit_amount 10000).
-- Older seeded rows do the opposite: unit_price_cents 68000 with unit_amount
-- NULL, which also means `amount` is NULL and QuoteDetail.tsx:553 renders that
-- line's total from a NULL.
--
-- Nothing renders wrong for the deposit rows TODAY because every renderer reads
-- unit_amount (InvoiceDetail.tsx:547,582; ClientPreviewDialog.tsx:120,248;
-- ClientPortal.tsx:407,703). That is luck, not design: the NOT NULL column is
-- the one a new reader will trust, and it says $0.00.
--
-- ---------------------------------------------------------------------------
-- THE DECISION: derive, in ONE place, in the database
-- ---------------------------------------------------------------------------
-- Three options were on the table.
--
--   (a) Write both columns at every call site. REJECTED. There are nine write
--       paths across src/ and supabase/functions/, three of them being edited
--       concurrently, and any tenth one added later starts out wrong. "Two
--       writers that must stay in step" is precisely the shape that produced
--       this gap, the handle_new_user/create_company provisioning gap, and the
--       deposit-ledger-versus-invoice-sum gap. Fixing a drift bug with more
--       duplication is not a fix.
--
--   (b) Make one column GENERATED from the other. REJECTED, and the reason is
--       written down in baseline_11 (20260802160000): generated columns are
--       read-only and the app WRITES unit_amount and amount on every insert, so
--       generating unit_amount would 428 every line-item insert in the product.
--       Generating the other direction -- unit_price_cents from unit_amount --
--       would break the SQL seed and any future writer that uses the
--       normalized name, and would leave the NOT NULL column undefined whenever
--       unit_amount is NULL.
--
--   (c) A BEFORE INSERT OR UPDATE trigger that RECONCILES them. CHOSEN.
--       Both columns stay writable, so no existing write path changes and none
--       had to be touched (including the three edge functions owned by another
--       agent this session). A writer may supply either name, and the row that
--       lands always holds one number under both names. It covers write paths
--       that do not exist yet, which is the only property that actually
--       prevents this from recurring.
--
-- The tie-break rules, and why each is safe:
--
--   INSERT, unit_amount NULL              -> the normalized column is the only
--                                            value supplied; copy it outward.
--   INSERT, unit_price_cents = 0          -> 0 is the column DEFAULT, so this
--                                            is "not supplied"; unit_amount
--                                            wins. A deliberate zero-price line
--                                            supplies unit_amount 0 too, and
--                                            0 = 0 resolves identically.
--   INSERT, both supplied and equal       -> nothing to do.
--   INSERT, both supplied, both non-zero,
--           and DIFFERENT                 -> RAISE. Two different non-zero
--                                            prices for one line is never
--                                            correct, and silently picking a
--                                            winner is how a money column ends
--                                            up lying. No row in any tenant is
--                                            in this state, and no write path
--                                            can produce it: every one of them
--                                            writes exactly one of the two
--                                            names.
--   UPDATE                                -> the column that MOVED wins, so a
--                                            partial update through either name
--                                            propagates instead of conflicting.
--
-- `amount` is NOT a second copy of the unit price -- it is the line TOTAL --
-- so it is derived rather than reconciled: amount = round(quantity * price).
-- That is exactly what all nine write paths already compute, and 0 of 1641 rows
-- disagree with it, so deriving it changes no existing value. It also fills the
-- 7 rows where it was NULL. Line-level discounts do not need an independent
-- `amount`: the app already expresses every discount as its own negative line
-- (InvoiceCreate.tsx:562,568), which this preserves untouched -- negative unit
-- prices are allowed and there is no non-negativity check on either column.
--
-- A CHECK constraint backs the trigger up, so the invariant is DECLARED and not
-- merely maintained. If the trigger is ever dropped, disabled, or bypassed
-- (session_replication_role), the constraint still refuses a divergent row
-- rather than letting the two columns quietly part company again.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Refuse to guess. If any row already holds two DIFFERENT non-zero prices,
--    a human has to say which is real; this migration must not pick.
-- ---------------------------------------------------------------------------
do $$
declare
  n integer;
begin
  select count(*) into n from (
    select unit_price_cents, unit_amount from public.invoice_line_items
    union all
    select unit_price_cents, unit_amount from public.quote_line_items
  ) s
  where s.unit_amount is not null
    and s.unit_price_cents <> 0
    and s.unit_amount <> s.unit_price_cents;

  if n > 0 then
    raise exception
      'line item unit price: % row(s) hold two different non-zero prices; resolve by hand, this migration will not choose a winner', n;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 2. Backfill, both directions.
-- ---------------------------------------------------------------------------

-- 2a. Legacy pair is the only truth (the deposit rows).
update public.invoice_line_items
   set unit_price_cents = unit_amount
 where unit_amount is not null
   and unit_price_cents = 0
   and unit_amount <> 0;

update public.quote_line_items
   set unit_price_cents = unit_amount
 where unit_amount is not null
   and unit_price_cents = 0
   and unit_amount <> 0;

-- 2b. Normalized column is the only truth (the seeded rows). `amount` is NULL
--     on exactly these rows, so it is filled in the same statement.
update public.invoice_line_items
   set unit_amount = unit_price_cents,
       amount      = round(quantity * unit_price_cents)::integer
 where unit_amount is null;

update public.quote_line_items
   set unit_amount = unit_price_cents,
       amount      = round(quantity * unit_price_cents)::integer
 where unit_amount is null;

-- 2c. Any remaining line total that is NULL or disagrees with quantity x price.
update public.invoice_line_items
   set amount = round(quantity * unit_amount)::integer
 where amount is distinct from round(quantity * unit_amount)::integer;

update public.quote_line_items
   set amount = round(quantity * unit_amount)::integer
 where amount is distinct from round(quantity * unit_amount)::integer;

-- ---------------------------------------------------------------------------
-- 3. The reconciler.
-- ---------------------------------------------------------------------------
create or replace function public.line_item_unit_price_single_truth()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  price integer;
begin
  if tg_op = 'INSERT' then
    if new.unit_amount is null then
      -- Only the normalized column was supplied.
      price := new.unit_price_cents;
    elsif new.unit_price_cents = 0 or new.unit_price_cents = new.unit_amount then
      -- 0 is the column default, i.e. "not supplied"; the legacy pair wins.
      price := new.unit_amount;
    else
      raise exception
        'line item unit price disagrees: unit_price_cents=% but unit_amount=% (table %). They are the same number under two names; supply one, or supply both equal.',
        new.unit_price_cents, new.unit_amount, tg_table_name;
    end if;

  else -- UPDATE: whichever column actually moved is the writer's intent.
    if new.unit_amount is distinct from old.unit_amount
       and new.unit_price_cents is not distinct from old.unit_price_cents then
      price := new.unit_amount;
    elsif new.unit_price_cents is distinct from old.unit_price_cents
       and new.unit_amount is not distinct from old.unit_amount then
      price := new.unit_price_cents;
    elsif new.unit_amount is null then
      price := new.unit_price_cents;
    elsif new.unit_amount <> new.unit_price_cents then
      raise exception
        'line item unit price disagrees: unit_price_cents=% but unit_amount=% (table %). They are the same number under two names; supply one, or supply both equal.',
        new.unit_price_cents, new.unit_amount, tg_table_name;
    else
      price := new.unit_price_cents;
    end if;
  end if;

  new.unit_price_cents := price;
  new.unit_amount      := price;
  new.amount           := round(new.quantity * price)::integer;

  return new;
end;
$$;

comment on function public.line_item_unit_price_single_truth() is
  'D4: unit_price_cents and unit_amount are the same money under two names. Reconciles them on every write so no call site has to remember both, and derives amount = quantity * price. See migration 20260827233541.';

drop trigger if exists line_item_unit_price_single_truth on public.invoice_line_items;
create trigger line_item_unit_price_single_truth
  before insert or update on public.invoice_line_items
  for each row execute function public.line_item_unit_price_single_truth();

drop trigger if exists line_item_unit_price_single_truth on public.quote_line_items;
create trigger line_item_unit_price_single_truth
  before insert or update on public.quote_line_items
  for each row execute function public.line_item_unit_price_single_truth();

-- ---------------------------------------------------------------------------
-- 4. Declare the invariant, so it survives the trigger being dropped.
--    unit_amount stays NULLABLE on purpose: making it NOT NULL would change the
--    generated types.ts shape and put the schema oracle out of date, and the
--    trigger already guarantees it is never null on a new row.
-- ---------------------------------------------------------------------------
alter table public.invoice_line_items
  drop constraint if exists invoice_line_items_unit_price_one_number;
alter table public.invoice_line_items
  add constraint invoice_line_items_unit_price_one_number
  check (unit_amount is null or unit_amount = unit_price_cents);

alter table public.quote_line_items
  drop constraint if exists quote_line_items_unit_price_one_number;
alter table public.quote_line_items
  add constraint quote_line_items_unit_price_one_number
  check (unit_amount is null or unit_amount = unit_price_cents);

-- ---------------------------------------------------------------------------
-- 5. Prove it, in the migration, on real rows.
-- ---------------------------------------------------------------------------
do $$
declare
  bad_price  integer;
  bad_amount integer;
begin
  select count(*) into bad_price from (
    select unit_price_cents, unit_amount from public.invoice_line_items
    union all
    select unit_price_cents, unit_amount from public.quote_line_items
  ) s
  where s.unit_amount is distinct from s.unit_price_cents;

  select count(*) into bad_amount from (
    select quantity, unit_amount, amount from public.invoice_line_items
    union all
    select quantity, unit_amount, amount from public.quote_line_items
  ) s
  where s.amount is distinct from round(s.quantity * s.unit_amount)::integer;

  if bad_price > 0 or bad_amount > 0 then
    raise exception
      'backfill incomplete: % row(s) with disagreeing unit price, % row(s) with a wrong line total', bad_price, bad_amount;
  end if;
end $$;
