/**
 * THE PAYMENTS ROWS FOR A STRIPE-HOSTED INVOICE (XC-06).
 *
 * The decisions are hosted-invoice-payments.ts. This file does the reading and
 * the inserting for the two hosted-invoice writers, stripe-webhook's
 * invoice.paid / invoice.payment_succeeded and manage-invoices sync.
 *
 * WHY THE ROW MATTERS. refund_charge (manage-invoices), charge.refunded
 * (stripe-webhook) and Payments.tsx find money ONLY through public.payments,
 * by charge id and then by intent. A hosted payment with no row cannot be
 * refunded in the app ("Charge not found for this account"), and a refund made
 * in Stripe's dashboard is recorded nowhere.
 *
 * WHAT ARBITRATES TWO WRITERS. The webhook and Sync can both book one payment.
 * The read in readHostedInvoiceLedger skips whatever is already in the ledger,
 * and payments_stripe_charge_uk, UNIQUE (company_id, stripe_charge_id) where not
 * null, turns a race into a 23505 that bookHostedInvoicePayments steps over.
 * There is deliberately no unique key on stripe_payment_intent_id; see
 * recordDepositPaymentRow in stripe-webhook for why.
 *
 * The client is typed from the specifier both callers already import, and the
 * Stripe import is type-only, so this adds nothing to either module graph.
 */
import type Stripe from "https://esm.sh/stripe@18.5.0";
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.57.2";
import {
  type BookedLedgerRow,
  type HostedCharge,
  type HostedIntent,
  type HostedInvoicePayment,
  type HostedLedgerRow,
  hostedInvoiceLedgerRows,
  matchBookedHostedRows,
} from "./hosted-invoice-payments.ts";

const idOf = (ref: unknown): string | null =>
  typeof ref === "string" ? ref : ((ref as { id?: string } | null | undefined)?.id ?? null);

export interface HostedInvoiceLedger {
  /** Every row this Stripe invoice's paid payments call for. */
  planned: HostedLedgerRow[];
  skipped: Array<{ id: string; reason: string }>;
  /** The planned rows not in the ledger yet. */
  toInsert: HostedLedgerRow[];
  /** Refunds recorded on this invoice through this Stripe invoice's own rows. */
  refundedCents: number;
  /** Rows of ANOTHER company sharing a Stripe id with this invoice's payments. */
  foreign: BookedLedgerRow[];
}

/**
 * Reads the Stripe invoice's paid payments and the ledger rows that already
 * carry them. Throws on any Stripe or database error: both callers have
 * written nothing yet, so a throw costs a retry and never a half-applied
 * payment.
 *
 * @param requestOptions For the webhook, `{ stripeAccount: event.account }`,
 *   because its client is the platform's. Omitted for a client already bound to
 *   the tenant's account; a trailing undefined must never be passed, because
 *   bindStripeToAccount appends its own options object.
 */
export async function readHostedInvoiceLedger(
  supabase: SupabaseClient,
  stripe: Stripe,
  opts: { companyId: string; invoiceId: string; stripeInvoiceId: string; requestOptions?: { stripeAccount: string } },
): Promise<HostedInvoiceLedger> {
  const extra = opts.requestOptions ? [opts.requestOptions] : [];

  const list = await stripe.invoicePayments.list({ invoice: opts.stripeInvoiceId, status: "paid", limit: 100 }, ...extra);
  if (list.has_more) {
    console.error(
      `hosted invoice ${opts.stripeInvoiceId} has more than 100 paid payments; only the first 100 are booked`,
      { companyId: opts.companyId, invoiceId: opts.invoiceId },
    );
  }

  const entries: Array<{ payment: HostedInvoicePayment; intent?: HostedIntent | null; charge?: HostedCharge | null }> = [];
  for (const payment of (list.data || []) as HostedInvoicePayment[]) {
    const type = payment.payment?.type;
    if (payment.status === "paid" && type === "payment_intent") {
      const intentId = idOf(payment.payment?.payment_intent);
      // Expanded for the method it was paid with, and for its charge id: the
      // charge is what payments_stripe_charge_uk and refund_charge key on.
      const intent = intentId
        ? ((await stripe.paymentIntents.retrieve(intentId, { expand: ["latest_charge"] }, ...extra)) as HostedIntent)
        : null;
      entries.push({ payment, intent });
    } else if (payment.status === "paid" && type === "charge") {
      const chargeId = idOf(payment.payment?.charge);
      const charge = chargeId ? ((await stripe.charges.retrieve(chargeId, ...extra)) as HostedCharge) : null;
      entries.push({ payment, charge });
    } else {
      entries.push({ payment });
    }
  }

  const { rows: planned, skipped } = hostedInvoiceLedgerRows(entries);

  // Deliberately NOT filtered by company_id. A guard reads wider than it
  // writes: a company filter could only hide an existing row and turn this
  // read into a second booking of one payment. A row of another company is
  // reported, never counted and never inserted over.
  const booked: BookedLedgerRow[] = [];
  const intentIds = [...new Set(planned.map((r) => r.stripe_payment_intent_id).filter((v): v is string => !!v))];
  const chargeIds = [...new Set(planned.map((r) => r.stripe_charge_id).filter((v): v is string => !!v))];
  if (intentIds.length > 0) {
    const { data, error } = await supabase
      .from("payments")
      .select("id, company_id, invoice_id, stripe_payment_intent_id, stripe_charge_id, amount_cents, refunded_cents")
      .in("stripe_payment_intent_id", intentIds);
    if (error) {
      throw new Error(`could not read the payments ledger for hosted invoice ${opts.stripeInvoiceId} (${error.message})`);
    }
    booked.push(...((data || []) as BookedLedgerRow[]));
  }
  if (chargeIds.length > 0) {
    const { data, error } = await supabase
      .from("payments")
      .select("id, company_id, invoice_id, stripe_payment_intent_id, stripe_charge_id, amount_cents, refunded_cents")
      .in("stripe_charge_id", chargeIds);
    if (error) {
      throw new Error(`could not read the payments ledger for hosted invoice ${opts.stripeInvoiceId} (${error.message})`);
    }
    booked.push(...((data || []) as BookedLedgerRow[]));
  }

  const { toInsert, refundedCents, foreign } = matchBookedHostedRows(planned, booked, {
    companyId: opts.companyId,
    invoiceId: opts.invoiceId,
  });
  for (const row of foreign) {
    console.error(
      `hosted invoice ${opts.stripeInvoiceId}: payments row ${row.id} of company ${row.company_id} carries this invoice's Stripe payment; NOT booked again and NOT counted, reconcile by hand`,
      { companyId: opts.companyId, invoiceId: opts.invoiceId },
    );
  }
  for (const s of skipped) {
    console.log(`hosted invoice ${opts.stripeInvoiceId}: payment ${s.id} not booked (${s.reason})`);
  }
  return { planned, skipped, toInsert, refundedCents, foreign };
}

/**
 * Inserts the rows readHostedInvoiceLedger found missing. A 23505 on the charge
 * key means another writer booked it in between and is stepped over; any other
 * error throws, and a retry books only what is still missing.
 *
 * @param invoiceId null for money HELD off a void invoice, never linked, so a
 *   refund of it cannot turn the void invoice "refunded".
 */
export async function bookHostedInvoicePayments(
  supabase: SupabaseClient,
  sender: string,
  opts: {
    companyId: string;
    invoiceId: string | null;
    customerId: string | null;
    rows: readonly HostedLedgerRow[];
    notes: string;
  },
): Promise<{ booked: number }> {
  if (opts.rows.length === 0) return { booked: 0 };
  // payments.customer_id is NOT NULL, so this cannot be retried into success.
  if (!opts.customerId) {
    console.error(
      `[${sender}] ${opts.rows.length} hosted-invoice payment row(s) NOT booked: the invoice has no customer_id (the column is NOT NULL); refunds of them cannot be recorded`,
      { companyId: opts.companyId, invoiceId: opts.invoiceId },
    );
    return { booked: 0 };
  }

  let booked = 0;
  for (const row of opts.rows) {
    const { error } = await supabase.from("payments").insert({
      company_id: opts.companyId,
      invoice_id: opts.invoiceId,
      customer_id: opts.customerId,
      amount_cents: row.amount_cents,
      net_cents: row.net_cents,
      fee_cents: 0,
      method: row.method,
      status: "succeeded",
      notes: opts.notes,
      stripe_payment_intent_id: row.stripe_payment_intent_id,
      stripe_charge_id: row.stripe_charge_id,
      // received_at is NOT NULL DEFAULT now(): omitted rather than sent as null.
      ...(row.received_at ? { received_at: row.received_at } : {}),
    });
    if (error && error.code === "23505") {
      console.log(`[${sender}] hosted payment ${row.stripe_charge_id ?? row.stripe_payment_intent_id} already in the ledger — skipping`);
    } else if (error) {
      throw new Error(
        `could not book hosted payment ${row.stripe_charge_id ?? row.stripe_payment_intent_id} (${row.amount_cents} cents) in the payments ledger (${error.message})`,
      );
    } else {
      booked++;
    }
  }
  return { booked };
}
