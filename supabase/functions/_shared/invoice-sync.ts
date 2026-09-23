/**
 * WHAT SYNC STATUS MAY TAKE FROM A STRIPE INVOICE, AND WHAT IT MUST LEAVE ALONE.
 *
 * IP-16. manage-invoices sync wrote Stripe's amount_due over the invoice's and
 * mapped the status from Stripe alone. But the invoice here knows things its
 * Stripe twin never sees:
 *
 *   - a card fee. Collect Payment, autopay and the webhook's fee_on_invoice path
 *     raise the LOCAL amount_due and never touch the Stripe invoice, so Sync
 *     dropped the fee and the invoice read over-paid;
 *   - cash, checks and card payments recorded here, so Stripe's "open" put a
 *     part-paid or paid invoice back to sent;
 *   - a write-off. write_off voids the Stripe twin, so Sync turned bad_debt
 *     into void;
 *   - a refund. Stripe's amount_paid never goes down for a refund, so Sync
 *     restored the money and turned refunded into paid.
 *
 * And a Stripe DRAFT's total is only a best-effort copy of the lines here
 * (update's Stripe sync swallows its failures), while a Stripe draft has
 * collected nothing. Taking the larger total from a stale draft would re-bill
 * an old amount. A draft HERE says nothing about what Stripe collected: finalize,
 * generate-recurring-invoices and the webhook can each finalize or collect on
 * the twin and then fail to write it here, and Sync is how that is recovered.
 *
 * So the rule is: the invoice here is the ledger. Stripe can add money it
 * collected and a total it finalized, and can move a status forward where the
 * two agree; it never takes away what was recorded here.
 *
 * Sync hands this Stripe's amount_paid NET of the refunds recorded on the
 * hosted invoice's own payments rows, and nothing for money held off a void
 * invoice (XC-06, hosted-invoice-payments.ts), with refunds_netted set. Only
 * then may new money land on a refunded or written-off invoice.
 *
 * No imports, like invoice-payable.ts, so src/test/edge-money/invoice-sync.test.ts
 * can test it directly.
 */

export type InvoiceStatus =
  | "draft"
  | "sent"
  | "partial"
  | "paid"
  | "void"
  | "bad_debt"
  | "refunded"
  | "partially_refunded";

/**
 * Stripe's INVOICE vocabulary -> our `invoice_status` enum.
 *
 * `sync` used to write `status: stripeInv.status || "draft"` straight into the
 * column, but the two vocabularies only overlap on three values:
 *
 *   Stripe: draft, open, paid, uncollectible, void
 *   Ours:   draft, sent, partial, paid, void, bad_debt, refunded,
 *           partially_refunded
 *
 * Proven live against this project:
 *   update invoices set status='open', amount_paid=9500 where id=...
 *     -> 22P02 invalid input value for enum invoice_status: "open"
 *   ... and the same for 'uncollectible'.
 *
 * Postgres rejects the WHOLE statement, so `amount_due` and `amount_paid` --
 * the numbers the office actually syncs for -- never landed either.
 *
 * `open` most nearly means `sent`: Stripe has finalised and issued it, nothing
 * has been collected. `uncollectible` most nearly means `bad_debt`: legitimate,
 * not going to be collected, stays in the history as a loss.
 *
 * Anything this map has never seen returns null and the caller OMITS `status`
 * rather than inventing one. A status that overstates what happened to the
 * money -- guessing "paid", or defaulting to "draft" over an invoice Stripe
 * already issued -- is worse than a status that did not move.
 */
const INVOICE_STATUS_BY_STRIPE: Record<string, "draft" | "sent" | "paid" | "void" | "bad_debt"> = {
  draft: "draft",
  open: "sent",
  paid: "paid",
  uncollectible: "bad_debt",
  void: "void",
};

export function toInvoiceStatus(stripeStatus: string | null | undefined) {
  return (stripeStatus && INVOICE_STATUS_BY_STRIPE[stripeStatus]) || null;
}

/** Statuses only this app records. Stripe has no way to know about them, so its status never replaces them. */
const LOCAL_ONLY_STATUSES: ReadonlySet<string> = new Set(["void", "bad_debt", "refunded", "partially_refunded"]);
/** A refund lowers amount_paid here and never at Stripe. */
const REFUND_STATUSES: ReadonlySet<string> = new Set(["refunded", "partially_refunded"]);

export interface LocalInvoiceForSync {
  status: string | null;
  amount_due: number | null;
  amount_paid: number | null;
}

export interface StripeInvoiceForSync {
  status: string | null | undefined;
  amount_due: number | null | undefined;
  amount_paid: number | null | undefined;
  /** status_transitions.paid_at, unix seconds. */
  paid_at_unix: number | null | undefined;
  /**
   * True when amount_paid is already NET of the refunds recorded here on this
   * Stripe invoice's own payments rows (hosted-invoice-payments.ts
   * hostedInvoiceSettlement, XC-06), and nothing when the money is held.
   *
   * Stripe's gross amount_paid never goes down for a refund, which is why a
   * refunded invoice keeps its own figure against it. A netted figure does go
   * down, so money it shows above the figure here is a NEW payment Stripe
   * collected: it lands, and a refunded or written-off invoice's status follows
   * the money again, as the webhook's invoice.paid applies it.
   */
  refunds_netted?: boolean;
}

export interface InvoiceSyncPatch {
  amount_due: number;
  amount_paid: number;
  status?: InvoiceStatus;
  paid_at?: string;
}

export interface InvoiceSyncMerge {
  /** Exactly what sync writes. */
  patch: InvoiceSyncPatch;
  /** The status the invoice has once the patch is written. */
  resultStatus: string | null;
  /** Whether the patch sets a status. */
  statusSynced: boolean;
  /** Why the status was left unchanged, for the office. */
  message?: string;
}

const cents = (n: number | null | undefined): number => {
  const v = Math.round(Number(n));
  return Number.isFinite(v) && v > 0 ? v : 0;
};

export function mergeStripeInvoiceSync(local: LocalInvoiceForSync, stripe: StripeInvoiceForSync): InvoiceSyncMerge {
  const localStatus = local.status;
  const stripeStatus = stripe.status ?? null;
  const localDue = cents(local.amount_due);
  const localPaid = cents(local.amount_paid);

  // ── Amounts ──
  // Either side a draft: the lines here are the total. Otherwise Stripe's
  // figures are a floor: the ledger here knows everything Stripe knows plus
  // what was taken at the counter.
  //
  // What was paid is a different question. Only a STRIPE draft has collected
  // nothing; a twin that is open or paid can hold money even when the invoice
  // here is still a draft, because the write that would have issued it here
  // failed after Stripe finalized it. A refund recorded here is the other
  // exception, since Stripe's gross amount_paid never goes down for one; a
  // figure already netted of the recorded refunds does (XC-06).
  const netted = stripe.refunds_netted === true;
  const stripePaid = cents(stripe.amount_paid);
  const eitherDraft = localStatus === "draft" || stripeStatus === "draft";
  const amount_due = eitherDraft ? localDue : Math.max(localDue, cents(stripe.amount_due));
  const amount_paid =
    stripeStatus === "draft" || (typeof localStatus === "string" && REFUND_STATUSES.has(localStatus) && !netted)
      ? localPaid
      : Math.max(localPaid, stripePaid);
  const patch: InvoiceSyncPatch = { amount_due, amount_paid };
  // A new payment on a refunded or written-off invoice: Stripe's netted figure
  // is above the one here. Void never recovers; its money is held (IP-01).
  const recovered = netted && stripeStatus !== "draft" && stripePaid > localPaid && localStatus !== "void";

  const unchanged = (message: string): InvoiceSyncMerge => ({
    patch,
    resultStatus: localStatus,
    statusSynced: false,
    message,
  });
  const set = (status: InvoiceStatus): InvoiceSyncMerge => {
    patch.status = status;
    return { patch, resultStatus: status, statusSynced: true };
  };

  // ── Status ──
  if (typeof localStatus === "string" && LOCAL_ONLY_STATUSES.has(localStatus) && !recovered) {
    return unchanged(
      `Amounts synced. This invoice is ${localStatus.replace("_", " ")} here, which Stripe does not track, so the status was left unchanged.`,
    );
  }

  const mapped = toInvoiceStatus(stripeStatus);
  if (!mapped) {
    return unchanged(
      `Amounts synced. Stripe status "${stripeStatus ?? "unknown"}" has no equivalent here, so the status was left unchanged.`,
    );
  }

  if (mapped === "draft") {
    // collect_payment and auto_charge issue a draft here without finalizing its
    // Stripe twin, so Stripe can still say draft for an invoice with a Checkout
    // session or an ACH debit in flight. Demoting it would make it deletable
    // again, which is exactly what issuing it prevents (IP-04).
    if (localStatus !== "draft") {
      return unchanged(
        "Amounts synced. Stripe still has this invoice as a draft, but it has already been issued here, so the status was left unchanged.",
      );
    }
    return set("draft");
  }

  if (mapped === "void") {
    if (amount_paid > 0) {
      return unchanged(
        "Amounts synced. Stripe voided this invoice but payments are recorded here; void it here if intended.",
      );
    }
    // IP-22. write_off voids the Stripe twin itself, and money collected here
    // is money Stripe never saw, so Stripe's void never replaces a paid,
    // written-off or refunded status, even at $0 recorded. The same list as
    // _shared/invoice-void.ts syncMayOverwriteWithVoid, kept inline because
    // this module imports nothing; invoice-void.test.ts checks they agree.
    if (localStatus === "paid" || localStatus === "bad_debt" || localStatus === "refunded" || localStatus === "partially_refunded") {
      return unchanged(
        `Amounts synced. Stripe has this invoice as void, but it is ${
          localStatus === "paid" ? "paid" : localStatus === "bad_debt" ? "written off" : "refunded"
        } here, so the status was left unchanged.`,
      );
    }
    return set("void");
  }

  if (mapped === "bad_debt") {
    return set(amount_paid > 0 && amount_paid >= amount_due ? "paid" : "bad_debt");
  }

  // open or paid: the status follows the merged money.
  const stripeSaysPaid = stripeStatus === "paid";
  let status: InvoiceStatus;
  if (amount_paid >= amount_due && (amount_paid > 0 || stripeSaysPaid)) status = "paid";
  else if (amount_paid > 0) status = "partial";
  else status = "sent";

  const merged = set(status);
  const paidAt = Number(stripe.paid_at_unix);
  if (status === "paid" && stripeSaysPaid && Number.isFinite(paidAt) && paidAt > 0) {
    patch.paid_at = new Date(paidAt * 1000).toISOString();
  }
  return merged;
}
