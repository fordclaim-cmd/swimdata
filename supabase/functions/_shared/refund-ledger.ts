/**
 * RECORDING A STRIPE REFUND: THE LEDGER FIRST, THEN ONLY THE DIFFERENCE ON THE INVOICE.
 *
 * IP-05. stripe-webhook's charge.refunded set
 *
 *     amount_paid = min(amount_paid, charge.amount - charge.amount_refunded)
 *
 * which recomputes the WHOLE invoice from ONE charge. A $680 invoice paid $200
 * in cash and $480 by card, with $100 of the card refunded, ended at $380 paid:
 * the cash was erased. manage-invoices refund_charge meanwhile took the whole
 * refund off amount_paid itself, with nothing to tell the webhook it had. Only
 * the min() hid that double application, and only on single-payment invoices.
 *
 * The rule both writers follow now:
 *
 *   1. payments.refunded_cents is the HIGH-WATER MARK. Stripe reports a charge's
 *      refunds CUMULATIVELY (charge.amount_refunded), so what is still to record
 *      is that figure minus what the ledger rows for the charge already say.
 *      Nothing left means another writer, or an earlier delivery, recorded it.
 *   2. The ledger row moves first, by compare-and-set on the value read. Only
 *      the writer whose ledger UPDATE matched a row goes on to the invoice, so
 *      two writers racing on one refund apply it once.
 *   3. The invoice moves by that DELTA, never by a recomputed total, and the
 *      deposit un-credit on a quote uses what the invoice write actually applied.
 *   4. Money the invoice never counted goes back first (XC-06 review). A
 *      payment on a Stripe-hosted invoice is settled by max(local amount_paid,
 *      Stripe's net figure), because the local figure may already hold it. So
 *      a homeowner who pays the hosted invoice after paying in the portal has a
 *      linked payments row whose money amount_paid never took in. Taking a
 *      refund of that duplicate off amount_paid turned a paid invoice
 *      "refunded" while the portal's money was still collected. What this
 *      invoice's ledger holds beyond amount_paid is given back before
 *      amount_paid moves (unappliedLedgerCents, refundDeltaNetOfUnapplied).
 *
 * The surcharge. Some writers book the card fee onto the invoice (a fee line,
 * with amount_due and amount_paid both raised by it: auto_charge, collect_payment
 * and the Checkout batch). Others keep it off the invoice (the portal, deposits).
 * A refund of such a charge takes its fee share off the same way it went on.
 *
 * No imports, so the Deno functions load it and
 * src/test/edge-money/refund-ledger.test.ts tests it directly.
 * ledger-writers-wired.test.ts holds charge.refunded and refund_charge to
 * calling it. Integer cents throughout.
 */

export interface RefundLedgerRow {
  id: string;
  invoice_id: string | null;
  amount_cents: number;
  fee_cents: number;
  refunded_cents: number;
}

export interface RefundStep {
  rowId: string;
  invoiceId: string | null;
  /** refunded_cents as read. The ledger UPDATE must still find it. */
  fromCents: number;
  toCents: number;
}

export type ChargeRefundPlan =
  | { kind: "already_recorded" }
  | { kind: "apply"; steps: RefundStep[]; unallocatedCents: number };

const whole = (n: number | null | undefined): number => {
  const v = Math.round(Number(n) || 0);
  return v > 0 ? v : 0;
};

/** How much of one row is refunded, never more than the row took in. */
const refundedOf = (row: RefundLedgerRow): number => Math.min(whole(row.refunded_cents), whole(row.amount_cents));

/**
 * What of a charge's cumulative refund is not in the ledger yet, and which rows
 * take it. `rows` are every payments row for the charge, in the order a partial
 * refund fills them (a batch payment has one row per invoice).
 */
export function planChargeRefund(rows: readonly RefundLedgerRow[], stripeCumulativeRefundedCents: number): ChargeRefundPlan {
  const recorded = rows.reduce((sum, r) => sum + refundedOf(r), 0);
  let remaining = whole(stripeCumulativeRefundedCents) - recorded;
  if (remaining <= 0) return { kind: "already_recorded" };
  const steps: RefundStep[] = [];
  for (const row of rows) {
    if (remaining <= 0) break;
    const from = refundedOf(row);
    const take = Math.min(whole(row.amount_cents) - from, remaining);
    if (take <= 0) continue;
    steps.push({ rowId: row.id, invoiceId: row.invoice_id, fromCents: from, toCents: from + take });
    remaining -= take;
  }
  return { kind: "apply", steps, unallocatedCents: remaining };
}

/** The payment_status a ledger row carries at a given refunded total. */
export function ledgerRefundStatus(amountCents: number, refundedCents: number): "refunded" | "partially_refunded" {
  return whole(refundedCents) >= whole(amountCents) ? "refunded" : "partially_refunded";
}

/**
 * How much of one row's refund, from `fromCents` to `toCents` refunded, comes
 * off the invoice.
 *
 * The fee share is computed on CUMULATIVE amounts, floor(c * base / amount), so
 * three partial refunds add up to exactly the base and the fee, never a cent
 * adrift.
 */
export function invoiceShareOfRefund(
  row: { amount_cents: number; fee_cents: number },
  fromCents: number,
  toCents: number,
  surchargeOnInvoice: boolean,
): { paidDeltaCents: number; dueDeltaCents: number } {
  const amount = whole(row.amount_cents);
  const fee = Math.min(whole(row.fee_cents), amount);
  const baseTotal = amount - fee;
  const clamp = (c: number) => Math.min(whole(c), amount);
  const share = (c: number) => (fee === 0 || amount === 0 ? clamp(c) : Math.floor((clamp(c) * baseTotal) / amount));
  const from = clamp(fromCents);
  const to = Math.max(from, clamp(toCents));
  const base = share(to) - share(from);
  const feePart = to - from - base;
  if (surchargeOnInvoice) return { paidDeltaCents: base + feePart, dueDeltaCents: feePart };
  return { paidDeltaCents: base, dueDeltaCents: 0 };
}

export type InvoiceAfterRefund =
  | { kind: "no_change" }
  | {
      kind: "write";
      amount_due: number;
      amount_paid: number;
      status: "refunded" | "partially_refunded";
      /**
       * How far the balance (amount_due - amount_paid) actually rose, after the
       * clamps at zero. It is the money that went back against the invoice
       * itself, and the only figure a deposit un-credit may use.
       */
      appliedBaseCents: number;
    };

export function invoiceAfterRefund(
  invoice: { amount_due: number | null; amount_paid: number | null },
  delta: { paidDeltaCents: number; dueDeltaCents: number },
): InvoiceAfterRefund {
  const paidDelta = whole(delta.paidDeltaCents);
  const dueDelta = whole(delta.dueDeltaCents);
  if (paidDelta === 0 && dueDelta === 0) return { kind: "no_change" };
  const due = whole(invoice.amount_due);
  const paid = whole(invoice.amount_paid);
  const newDue = Math.max(0, due - dueDelta);
  const newPaid = Math.max(0, paid - paidDelta);
  return {
    kind: "write",
    amount_due: newDue,
    amount_paid: newPaid,
    // Invoice-level truth is amount_paid, not any one charge: "refunded" means
    // no cash is still applied to the invoice.
    status: newPaid === 0 ? "refunded" : "partially_refunded",
    appliedBaseCents: Math.max(0, paid - newPaid - (due - newDue)),
  };
}

/** A payments row LINKED to the invoice a refund is being taken off. */
export interface InvoiceLedgerEntry {
  id: string;
  amount_cents: number | null;
  net_cents: number | null;
  refunded_cents: number | null;
  status: string | null;
}

/** payment_status values of money that settled. A pending or failed row never raised amount_paid. */
const SETTLED_PAYMENT_STATUSES = ["succeeded", "partially_refunded", "refunded"];

/**
 * How much of an invoice's ledger amount_paid never took in, as seen by the
 * refund of `refunding`, whose ledger row has already moved.
 *
 * `rows` are this company's payments rows with invoice_id = the invoice, read
 * AFTER the invoice (see the ordering note in both writers). Each counts its
 * net_cents less what is refunded on it. net_cents leaves out a card fee, so a
 * row whose fee was booked onto the invoice counts for less than it put there:
 * the answer can only be too small, and too small is today's behaviour.
 *
 * The refunded row counts back only THIS refund's own step, not the figure it
 * was read at: a later refund of the same row may already have reached the
 * invoice, and reading the row from `fromCents` would call that refund money
 * the invoice never counted.
 *
 * 0 when the refunded row is not in this invoice's ledger (a held row, one
 * matched through its Stripe invoice, a manual refund): its money was never in
 * the sum, so it may not use up other rows' excess.
 */
export function unappliedLedgerCents(
  amountPaidCents: number | null,
  rows: readonly InvoiceLedgerEntry[],
  refunding: { rowId: string; fromCents: number; toCents: number },
): number {
  const settled = (r: InvoiceLedgerEntry) => typeof r.status === "string" && SETTLED_PAYMENT_STATUSES.includes(r.status);
  const own = rows.find((r) => r.id === refunding.rowId);
  if (!own || !settled(own)) return 0;
  const step = Math.max(0, whole(refunding.toCents) - whole(refunding.fromCents));
  let ledger = 0;
  for (const r of rows) {
    if (!settled(r)) continue;
    const refunded = r.id === refunding.rowId ? Math.max(0, whole(r.refunded_cents) - step) : whole(r.refunded_cents);
    ledger += Math.max(0, whole(r.net_cents) - Math.min(refunded, whole(r.amount_cents)));
  }
  return Math.max(0, ledger - whole(amountPaidCents));
}

/**
 * A refund's invoice delta once the money the invoice never counted has gone
 * back first. Only the base share is absorbed: a card fee booked onto the
 * invoice raised amount_due and amount_paid together, so its share still comes
 * off both, and uncounted money (a hosted payment, which carries no fee of ours)
 * is never fee.
 */
export function refundDeltaNetOfUnapplied(
  delta: { paidDeltaCents: number; dueDeltaCents: number },
  unappliedCents: number,
): { paidDeltaCents: number; dueDeltaCents: number } {
  const paid = whole(delta.paidDeltaCents);
  const due = whole(delta.dueDeltaCents);
  const fee = Math.min(paid, due);
  const base = Math.max(0, paid - fee - whole(unappliedCents));
  return { paidDeltaCents: base + fee, dueDeltaCents: due };
}

/** How every writer that books the card fee onto an invoice starts the line's description. */
export const SURCHARGE_LINE_PREFIX = "Credit Card Processing Fee";

/**
 * Whether a ledger row's fee was booked onto its invoice: a fee line of exactly
 * that amount exists. Only asked when fee_cents > 0. A wrong answer moves the
 * absolute amount_due and amount_paid by the refunded fee share, never the
 * balance, the status or appliedBaseCents.
 */
export function surchargeOnInvoiceFrom(
  lines: ReadonlyArray<{ amount: number | null; description: string | null }> | null | undefined,
  feeCents: number,
): boolean {
  const fee = whole(feeCents);
  if (fee === 0 || !lines) return false;
  return lines.some(
    (l) => whole(l.amount) === fee && typeof l.description === "string" && l.description.startsWith(SURCHARGE_LINE_PREFIX),
  );
}
