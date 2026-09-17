/**
 * MONEY PAID ON A STRIPE-HOSTED INVOICE: WHAT IT BOOKS, AND WHAT IT MAY DO TO THE INVOICE (XC-06).
 *
 * `finalize` sends a real Stripe Invoice, and the homeowner pays it on Stripe's
 * page. Two writers learn about that money: stripe-webhook's invoice.paid /
 * invoice.payment_succeeded and manage-invoices `sync`. Both used to mark the
 * invoice paid and write no payments row. Hosted invoices carry no metadata,
 * and on the basil API neither Invoice nor PaymentIntent links the two, so
 * payment_intent.succeeded writes nothing either. refund_charge, charge.refunded
 * and the Payments screen find money ONLY through payments, so a hosted payment
 * could not be refunded in the app ("Charge not found for this account").
 *
 * BOOKING THE ROW OPENS A SECOND HOLE, which is why this module nets refunds.
 * Once the row exists, a refund of it moves payments.refunded_cents and then
 * takes the refund off invoices.amount_paid (partially_refunded / refunded).
 * Stripe's Invoice.amount_paid and status do NOT move on a refund. So a late or
 * redelivered invoice.paid, or Sync pressed right after the refund, would write
 * Stripe's gross back and the refund would vanish from the invoice while the
 * ledger still carried it. Both writers therefore take Stripe's figure NET of
 * the refunds recorded on this Stripe invoice's own payments rows. Only those:
 * a portal payment or a Charge Card on the same invoice is not in Stripe's
 * hosted figure, and its refund is already out of the local amount_paid.
 *
 * ORDERING. Both refund writers move the ledger before the invoice. A hosted
 * writer that reads the invoice FIRST, then the ledger, and compare-and-sets on
 * the invoice figures it read, can never pair a refunded invoice with an
 * un-refunded ledger.
 *
 * VOID follows IP-01's rule (invoice-payable.ts): money that settled against a
 * void invoice is held. It is booked with invoice_id null, because a linked row
 * would let a refund turn the void invoice "refunded", and the invoice's figures
 * never move. bad_debt applies, as a recovery.
 *
 * The only import is invoice-payable.ts, as in portal-payment-credit.ts, so
 * src/test/edge-money/hosted-invoice-payments.test.ts tests this directly. The
 * Stripe and database reads live in hosted-invoice-ledger.ts. Integer cents.
 */
import { settledPaymentDisposition } from "./invoice-payable.ts";

type IdRef = string | { id: string } | null | undefined;

const idOf = (ref: IdRef): string | null => (typeof ref === "string" ? ref : (ref?.id ?? null));

const whole = (n: number | null | undefined): number => {
  const v = Math.round(Number(n) || 0);
  return v > 0 ? v : 0;
};

/** The fields of a Stripe InvoicePayment (GET /v1/invoice_payments) this module reads. */
export interface HostedInvoicePayment {
  id: string;
  status: string | null;
  amount_paid: number | null;
  payment: { type: string; payment_intent?: IdRef; charge?: IdRef } | null;
  status_transitions?: { paid_at?: number | null } | null;
}

export interface HostedCharge {
  id: string;
  payment_intent?: IdRef;
  payment_method_details?: { type?: string | null } | null;
}

export interface HostedIntent {
  id: string;
  payment_method_types?: string[] | null;
  /** Expanded when the caller asked for it; an id otherwise. */
  latest_charge?: string | HostedCharge | null;
}

/** One payments row to insert for a hosted payment. No fee: Stripe's hosted invoice adds none of ours. */
export interface HostedLedgerRow {
  stripe_payment_intent_id: string | null;
  stripe_charge_id: string | null;
  amount_cents: number;
  net_cents: number;
  fee_cents: 0;
  method: "card" | "ach" | "other";
  received_at: string | null;
}

/** A payments row already in the ledger that shares an id with a hosted payment. */
export interface BookedLedgerRow {
  id: string;
  company_id: string;
  invoice_id: string | null;
  stripe_payment_intent_id: string | null;
  stripe_charge_id: string | null;
  amount_cents: number | null;
  refunded_cents: number | null;
}

/**
 * payments.method from what the charge was paid with. When the charge is not
 * expanded, an intent that allows exactly one method type decides; one that
 * allows several cannot say which was used.
 */
export function hostedPaymentMethod(
  chargeType: string | null | undefined,
  intentTypes: readonly string[] | null | undefined,
): "card" | "ach" | "other" {
  const fromType = (t: string): "card" | "ach" | "other" => {
    if (t === "us_bank_account" || t === "ach_debit") return "ach";
    if (t === "card" || t === "card_present" || t === "link") return "card";
    return "other";
  };
  if (chargeType) return fromType(chargeType);
  if (intentTypes && intentTypes.length === 1) return fromType(intentTypes[0]);
  return "other";
}

/**
 * The payments rows a hosted invoice's payments call for. Only settled money
 * with a Stripe object behind it is booked: an open or canceled payment moved
 * nothing, and a payment_record (paid outside Stripe and recorded there) has
 * no charge that refund_charge could refund.
 */
export function hostedInvoiceLedgerRows(
  entries: ReadonlyArray<{ payment: HostedInvoicePayment; intent?: HostedIntent | null; charge?: HostedCharge | null }>,
): { rows: HostedLedgerRow[]; skipped: Array<{ id: string; reason: string }> } {
  const rows: HostedLedgerRow[] = [];
  const skipped: Array<{ id: string; reason: string }> = [];
  for (const { payment, intent, charge } of entries) {
    if (payment.status !== "paid") {
      skipped.push({ id: payment.id, reason: `status ${payment.status ?? "unknown"}` });
      continue;
    }
    const cents = whole(payment.amount_paid);
    if (cents <= 0) {
      skipped.push({ id: payment.id, reason: "no amount paid" });
      continue;
    }
    const paidAt = payment.status_transitions?.paid_at;
    const receivedAt = typeof paidAt === "number" && paidAt > 0 ? new Date(paidAt * 1000).toISOString() : null;
    const type = payment.payment?.type ?? null;

    if (type === "payment_intent") {
      const intentId = idOf(payment.payment?.payment_intent) ?? intent?.id ?? null;
      if (!intentId) {
        skipped.push({ id: payment.id, reason: "payment_intent payment with no intent id" });
        continue;
      }
      const latest = intent?.latest_charge;
      const chargeType = latest && typeof latest === "object" ? (latest.payment_method_details?.type ?? null) : null;
      rows.push({
        stripe_payment_intent_id: intentId,
        stripe_charge_id: idOf(latest),
        amount_cents: cents,
        net_cents: cents,
        fee_cents: 0,
        method: hostedPaymentMethod(chargeType, intent?.payment_method_types),
        received_at: receivedAt,
      });
    } else if (type === "charge") {
      const chargeId = idOf(payment.payment?.charge) ?? charge?.id ?? null;
      if (!chargeId) {
        skipped.push({ id: payment.id, reason: "charge payment with no charge id" });
        continue;
      }
      rows.push({
        stripe_payment_intent_id: idOf(charge?.payment_intent),
        stripe_charge_id: chargeId,
        amount_cents: cents,
        net_cents: cents,
        fee_cents: 0,
        method: hostedPaymentMethod(charge?.payment_method_details?.type ?? null, null),
        received_at: receivedAt,
      });
    } else {
      skipped.push({ id: payment.id, reason: `payment type ${type ?? "unknown"}` });
    }
  }
  return { rows, skipped };
}

/**
 * Which planned rows are already in the ledger, and how much has been refunded
 * off this invoice through them.
 *
 * A planned row is booked when any existing row shares its intent id or its
 * charge id; another writer may have stored only one of the two. A matching row
 * of ANOTHER company is never inserted over and never counted: it is reported
 * in `foreign` for a human. The refund is summed over distinct rows of this
 * company LINKED to this invoice, because only those rows' refunds came off its
 * amount_paid. A held row (invoice_id null) never moved the invoice.
 */
export function matchBookedHostedRows(
  planned: readonly HostedLedgerRow[],
  booked: readonly BookedLedgerRow[],
  scope: { companyId: string; invoiceId: string },
): { toInsert: HostedLedgerRow[]; refundedCents: number; foreign: BookedLedgerRow[] } {
  const shares = (p: HostedLedgerRow, b: BookedLedgerRow) =>
    (!!p.stripe_payment_intent_id && b.stripe_payment_intent_id === p.stripe_payment_intent_id) ||
    (!!p.stripe_charge_id && b.stripe_charge_id === p.stripe_charge_id);

  const toInsert = planned.filter((p) => !booked.some((b) => shares(p, b)));
  const matched = new Map<string, BookedLedgerRow>();
  for (const b of booked) {
    if (planned.some((p) => shares(p, b))) matched.set(b.id, b);
  }
  const foreign: BookedLedgerRow[] = [];
  let refundedCents = 0;
  for (const b of matched.values()) {
    if (b.company_id !== scope.companyId) {
      foreign.push(b);
      continue;
    }
    if (b.invoice_id !== scope.invoiceId) continue;
    const refunded = whole(b.refunded_cents);
    refundedCents += b.amount_cents == null ? refunded : Math.min(refunded, whole(b.amount_cents));
  }
  return { toInsert, refundedCents, foreign };
}

export type HostedInvoiceSettlement =
  | { kind: "hold"; invoiceStatus: string }
  | {
      kind: "apply";
      /** Stripe's amount_paid less the refunds recorded on its own rows. */
      netStripeCents: number;
      /**
       * max(local, net): the local ledger can be ahead of Stripe, never behind it once refunds are netted.
       * Not a sum, because the local figure may already hold this money. So a hosted payment on an
       * invoice another route already paid is booked linked without raising amount_paid, and
       * refund-ledger.ts unappliedLedgerCents gives that uncounted money back first when it is refunded.
       */
      amountPaid: number;
      /** True when Stripe's net figure is above the local one, i.e. amount_paid is to be written. */
      raisesPaid: boolean;
      /** The status to write, or null to leave the local status alone. */
      status: "paid" | "partial" | "sent" | null;
      changed: boolean;
    };

/** Statuses that say nothing about refunds or a write-off, so the merged figures may restate them. */
const RESTATABLE_STATUSES = ["draft", "sent", "partial"];

/**
 * What a hosted writer may do to the invoice, from the local row it read FIRST,
 * Stripe's invoice, and the refunds recorded on this Stripe invoice's rows.
 *
 * paid, partially_refunded, refunded and bad_debt already reflect everything
 * Stripe knows once refunds are netted, so their status is left alone unless
 * Stripe's net figure is above the local one (a new payment arrived). Money on
 * a void invoice, or on a row whose status did not come back, is held.
 */
export function hostedInvoiceSettlement(input: {
  localStatus: string | null;
  localPaidCents: number | null;
  amountDueCents: number | null;
  stripePaidCents: number | null;
  stripeSaysPaid: boolean;
  refundedCents: number;
}): HostedInvoiceSettlement {
  // source null: this is not a portal intent, so a draft applies as an office
  // charge would, and void (or an unknown status) is held.
  const disposition = settledPaymentDisposition({ status: input.localStatus, source: null });
  if (disposition.kind === "hold") return { kind: "hold", invoiceStatus: disposition.invoiceStatus };

  const localPaid = whole(input.localPaidCents);
  const due = whole(input.amountDueCents);
  const netStripeCents = Math.max(0, whole(input.stripePaidCents) - whole(input.refundedCents));
  const amountPaid = Math.max(localPaid, netStripeCents);
  const raisesPaid = netStripeCents > localPaid;
  const restate = raisesPaid || (typeof input.localStatus === "string" && RESTATABLE_STATUSES.includes(input.localStatus));
  const status: "paid" | "partial" | "sent" | null = restate
    ? amountPaid >= due && (due > 0 || input.stripeSaysPaid)
      ? "paid"
      : amountPaid > 0
        ? "partial"
        : "sent"
    : null;
  const changed = raisesPaid || (status !== null && status !== input.localStatus);
  return { kind: "apply", netStripeCents, amountPaid, raisesPaid, status, changed };
}

/**
 * The status Sync writes. Stripe's non-money decisions (void, uncollectible,
 * draft) pass through as they always have; the caller still refuses to demote
 * an issued invoice to draft. The money statuses (sent, partial, paid) come
 * from the merged, refund-netted figures and never from Stripe's word alone.
 */
export function hostedInvoiceSyncStatus(
  mappedStatus: "draft" | "sent" | "partial" | "paid" | "void" | "bad_debt" | null,
  settlement: HostedInvoiceSettlement,
): "draft" | "sent" | "partial" | "paid" | "void" | "bad_debt" | null {
  if (settlement.kind === "hold" || mappedStatus === null) return null;
  if (mappedStatus === "void" || mappedStatus === "bad_debt" || mappedStatus === "draft") return mappedStatus;
  return settlement.status;
}
