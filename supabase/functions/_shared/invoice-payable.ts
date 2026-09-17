/**
 * WHETHER AN INVOICE MAY BE PAID, AND WHETHER MONEY THAT SETTLED AGAINST IT MAY BE APPLIED.
 *
 * IP-01. The portal checked an invoice's status in exactly one place, the
 * invoice list. Everything that showed ONE invoice or took money for it judged
 * `amount_due - amount_paid` alone, and voiding an invoice keeps both figures.
 * So a voided invoice opened from the link in an old email read as open: the
 * page offered Bank and Card, create_payment_intent minted an intent and wrote
 * a Stripe customer onto the invoice, and confirm_payment and the webhook both
 * credited the payment and wrote the VOID invoice back as "paid". get_invoice,
 * create_payment_intent, confirm_payment, the webhook and the page each decided
 * it their own way, and none of them agreed with the list.
 *
 * This module is where it is decided now. It makes two decisions, and they are
 * deliberately different widths:
 *
 *   - OFFERING payment to a homeowner (portalInvoiceStanding) is narrow. Only an
 *     invoice that is open and still owes something gets a pay form or an
 *     intent. Anything unrecognised is closed.
 *   - APPLYING money that has already settled (settledPaymentDisposition) is
 *     wide. The cash is at Stripe whatever we decide; refusing to apply it
 *     strands it in a payments row with no invoice, which no office screen
 *     lists. Only the states where applying it would be wrong are held.
 *
 * It sits under supabase/functions/_shared/ with no imports, like
 * portal-payment-credit.ts, so the Deno functions and the Vite page load the
 * same file and src/test/edge-money/invoice-payable.test.ts can test it
 * directly. invoice-payable-wiring.test.ts holds the handlers to calling it.
 */

/**
 * The statuses a homeowner may be offered payment on, and an intent minted for.
 *
 * Deliberately narrower than the office's list: CollectPayment.tsx's
 * PAYABLE_STATUSES also takes "draft", because the office may take money
 * against an invoice it has not sent yet and a homeowner may not. Do not
 * "align" the two.
 */
export const PAYABLE_INVOICE_STATUSES = ["sent", "partial", "partially_refunded"] as const;

export function isPayableInvoiceStatus(status: string | null | undefined): boolean {
  return typeof status === "string" && (PAYABLE_INVOICE_STATUSES as readonly string[]).includes(status);
}

export type PortalInvoiceStanding =
  | { kind: "payable"; remainingCents: number }
  | { kind: "paid" }
  | { kind: "void" }
  | { kind: "closed"; status: string }
  | { kind: "hidden" };

/**
 * What the portal shows for one invoice. "hidden" is a draft: the office is
 * still working on it, and it is answered exactly like an invoice that does not
 * exist, as the list already does. "void" is still shown, because the homeowner
 * was emailed its link, but with nothing to pay. bad_debt, refunded and any
 * status this code does not know are "closed": fail closed on offering money.
 */
export function portalInvoiceStanding(inv: {
  status: string | null;
  amount_due: number | null;
  amount_paid: number | null;
}): PortalInvoiceStanding {
  const status = inv.status;
  if (status === "draft") return { kind: "hidden" };
  if (status === "void") return { kind: "void" };
  if (status === "paid") return { kind: "paid" };
  if (isPayableInvoiceStatus(status)) {
    const remainingCents = Math.max(0, Math.round(inv.amount_due || 0) - Math.round(inv.amount_paid || 0));
    return remainingCents > 0 ? { kind: "payable", remainingCents } : { kind: "paid" };
  }
  return { kind: "closed", status: status || "unknown" };
}

/**
 * ── A BANK PAYMENT STILL CLEARING ON AN INVOICE (IP-07) ──
 *
 * A portal bank payment normally comes back "processing" and settles days
 * later. Until it does, amount_paid is unchanged, so create_payment_intent
 * charged the whole balance again for anyone who reopened or refreshed the
 * invoice. The deposit path already subtracts what is clearing (required -
 * paid - held); these three give the invoice path the same arithmetic, read
 * from the tenant's own Stripe intent list for the customer the invoice names.
 *
 * The list API is used rather than Search because Search is eventually
 * consistent, and an intent confirmed seconds ago is exactly the one to find.
 */

/**
 * The most intents the in-flight read accepts. The read asks for one more than
 * this, so a longer list means it was cut short, and a sum over a cut list is
 * too low: it fails open. More than this many intents on one customer since the
 * invoice was created is not a real homeowner, and answering "try again" to it
 * costs nothing.
 */
export const PORTAL_IN_FLIGHT_LIST_CAP = 500;

/**
 * The `created[gte]` bound for the intent list, in Unix seconds, or null for no
 * bound at all.
 *
 * PaymentIntents never expire, so a client_secret minted weeks ago can still be
 * confirmed today, and a window measured back from now would miss it. The bound
 * comes from the invoice row instead, which no intent for it can predate. A day
 * of slack covers clock skew between Postgres and Stripe. An unreadable date
 * lists with no bound rather than a guessed one.
 */
export function portalInFlightListCreatedGte(invoiceCreatedAt: string | null | undefined): number | null {
  if (typeof invoiceCreatedAt !== "string" || !invoiceCreatedAt) return null;
  // PostgREST writes "2026-08-01T09:30:15.750123+00:00". psql's spelling,
  // "2026-08-01 09:30:15+00", is normalised first because Date.parse rejects it.
  const iso = invoiceCreatedAt.replace(" ", "T").replace(/(\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?[+-]\d{2})$/, "$1:00");
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return Math.floor(ms / 1000) - 86400;
}

/** The fields of a Stripe PaymentIntent the in-flight sum reads. */
export interface PortalInFlightIntent {
  status?: string | null;
  amount?: number | null;
  metadata?: Record<string, string | undefined> | null;
}

/**
 * Cents already clearing for this invoice: the sum over "processing" intents
 * whose metadata names it, by the base they were minted for (the surcharge is
 * never credit), else the intent amount. A batch intent's base covers several
 * invoices and names none, so it is skipped. Null when the list is longer than
 * the cap, which means the read was truncated and the sum cannot be trusted.
 */
export function portalInvoiceInFlightCents(
  invoiceId: string,
  intents: ReadonlyArray<PortalInFlightIntent>,
): number | null {
  if (intents.length > PORTAL_IN_FLIGHT_LIST_CAP) return null;
  let cents = 0;
  for (const intent of intents) {
    if (intent.status !== "processing") continue;
    const md = intent.metadata ?? {};
    if (md.invoice_id !== invoiceId) continue;
    if (md.type === "invoice_payment_batch") continue;
    const base = Number(md.base_amount_cents);
    cents += Number.isInteger(base) && base > 0 ? base : Math.max(0, Math.round(Number(intent.amount) || 0));
  }
  return cents;
}

export type PortalChargeable = { kind: "charge"; cents: number } | { kind: "in_flight"; inFlightCents: number };

/** What may be charged now: the balance less what is clearing, or nothing while all of it is. */
export function portalChargeableCents(remainingCents: number, inFlightCents: number): PortalChargeable {
  const clearing = Math.max(0, Math.round(inFlightCents || 0));
  const cents = Math.round(remainingCents || 0) - clearing;
  return cents > 0 ? { kind: "charge", cents } : { kind: "in_flight", inFlightCents: clearing };
}

export type PortalPaymentMethod = "us_bank_account" | "card";

/**
 * The ways the portal may take payment on this invoice, bank first.
 *
 * IP-21. The invoice form saves "Accept card payments" and "Accept bank
 * payments (ACH)", and the Stripe-hosted invoice honours them, but the portal
 * offered both methods whatever they said and create_payment_intent took the
 * method straight from the request. Both columns are nullable with no default,
 * and every invoice on production carried NULL for both when this was written,
 * so only an explicit false switches a method off.
 *
 * This binds what the portal offers a homeowner. Office-run collection (Charge
 * Card, Checkout from Collect Payment) does not consult it: the office picks the
 * method with the customer. That is a recorded product decision, not an oversight.
 */
export function portalPaymentMethods(inv: {
  accept_card?: boolean | null;
  accept_ach?: boolean | null;
}): PortalPaymentMethod[] {
  const methods: PortalPaymentMethod[] = [];
  if (inv.accept_ach !== false) methods.push("us_bank_account");
  if (inv.accept_card !== false) methods.push("card");
  return methods;
}

export type PortalInvoiceListGroup = "past_due" | "open" | "paid" | "closed";

/**
 * Which section of the homeowner's invoice list an invoice goes under, or null
 * for one the list does not show.
 *
 * IP-19. The list filed anything not "paid" with `amount_due - amount_paid > 0`
 * as owed. A written-off invoice keeps its balance, and a manual refund puts
 * amount_paid back to 0 and leaves amount_due, so both were listed under Open or
 * Past due at full value. The list now asks the same standing the invoice page
 * does, so the two cannot disagree: only a payable invoice is owed, and only a
 * payable invoice can be past due. Void, bad_debt, refunded and any status this
 * code does not know go under "closed".
 *
 * `dueDateMs` is parsed by the caller (the page reads due_date as a local date),
 * and null means the invoice has no due date.
 */
export function portalInvoiceListGroup(
  inv: { status: string | null; amount_due: number | null; amount_paid: number | null },
  dueDateMs: number | null,
  nowMs: number,
): PortalInvoiceListGroup | null {
  const standing = portalInvoiceStanding(inv);
  if (standing.kind === "hidden") return null;
  if (standing.kind === "payable") return dueDateMs !== null && dueDateMs < nowMs ? "past_due" : "open";
  if (standing.kind === "paid") return "paid";
  return "closed";
}

/**
 * The statuses a payment that has ALREADY SETTLED is applied to.
 *
 *   - "paid": the second of the two writers (confirm_payment and the webhook),
 *     and autopay's own credit, normally find the invoice already paid. The
 *     duplicate guards decide that case, not status.
 *   - "refunded": cash went back but the amount is still on the invoice. An ACH
 *     payment in flight while a duplicate card payment was refunded in full
 *     must still land when it clears. If the office did not want it,
 *     refund_charge on the linked payments row puts the invoice back to
 *     refunded cleanly.
 *   - "bad_debt": settled money on a written-off invoice is a recovery, so it
 *     is applied. Holding it would leave it unlinked, and no in-app tool can
 *     apply an unlinked payments row.
 *
 * Never "void". "draft" only for an office charge; see settledPaymentDisposition.
 */
export const SETTLED_PAYMENT_APPLIES_TO = [
  "sent",
  "partial",
  "partially_refunded",
  "paid",
  "refunded",
  "bad_debt",
] as const;

/** What client-portal's create_payment_intent puts in metadata.source. */
const PORTAL_INTENT_SOURCE = "client_portal";

export type HeldPaymentOrigin = "customer portal" | "office autopay charge";

export type SettledPaymentDisposition =
  | { kind: "apply" }
  | { kind: "hold"; invoiceStatus: string; origin: HeldPaymentOrigin };

/**
 * Apply a settled payment to its invoice, or hold it off the invoice.
 *
 * Two things mint PaymentIntents carrying metadata.invoice_id: the portal,
 * which always tags source "client_portal", and manage-invoices auto_charge,
 * which tags source "autopay" (its intents from before IP-02 tag none). Only
 * the portal's source is special here. For an ACH autopay debit the webhook is
 * the ONLY writer of that money, so an office charge against a draft keeps
 * crediting as it always has (until auto_charge itself refuses drafts, IP-10).
 * A portal intent against a draft cannot have been offered by anything this
 * module allows, so it is held. Void is held under every source. A null or unknown status is held
 * too: it means a select lost the column, and holding is loud where crediting
 * would be silent.
 *
 * `creditedByThisIntent` wins over everything: the invoice already carries this
 * intent, so a redelivery after a later void must not re-book it as held.
 *
 * Any new code that mints an invoice_id intent must set a source, or it is
 * treated (and described to the office) as an autopay charge.
 */
export function settledPaymentDisposition(input: {
  status: string | null | undefined;
  source: string | null | undefined;
  creditedByThisIntent?: boolean;
}): SettledPaymentDisposition {
  if (input.creditedByThisIntent) return { kind: "apply" };
  const status = input.status;
  if (typeof status === "string" && (SETTLED_PAYMENT_APPLIES_TO as readonly string[]).includes(status)) {
    return { kind: "apply" };
  }
  const fromPortal = input.source === PORTAL_INTENT_SOURCE;
  if (status === "draft" && !fromPortal) return { kind: "apply" };
  return {
    kind: "hold",
    invoiceStatus: typeof status === "string" && status ? status : "unknown",
    origin: fromPortal ? "customer portal" : "office autopay charge",
  };
}

/** Integer cents to "$1,234.56" with no float arithmetic. */
function dollars(cents: number): string {
  const c = Math.max(0, Math.round(cents || 0));
  const whole = String(Math.floor(c / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `$${whole}.${String(c % 100).padStart(2, "0")}`;
}

/** How the customer-visible note describes the status. */
function statusPhrase(status: string): string {
  if (status === "void") return "void";
  if (status === "draft") return "a draft";
  if (status === "unknown") return "not open for payment";
  return status.replace(/_/g, " ");
}

/**
 * The words that go with held money: a line appended to the invoice's notes
 * (shown on the office InvoiceDetail AND to the homeowner in the portal, so it
 * names no intent id and no internal origin), the payments row's notes, and the
 * reference and label on the office's payment email.
 *
 * The date is the intent's own `created`, in UTC, so confirm_payment and the
 * webhook produce the identical note and the substring check before appending
 * keeps it to one line.
 */
export function heldPaymentNotice(input: {
  cents: number;
  invoiceStatus: string;
  origin: HeldPaymentOrigin;
  invoiceNumber: string | number | null;
  invoiceId: string;
  paidAtUnix: number;
}): { invoiceNote: string; ledgerNote: string; officeReference: string; paymentTypeLabel: string } {
  const amount = dollars(input.cents);
  const date = Number.isFinite(input.paidAtUnix)
    ? new Date(input.paidAtUnix * 1000).toISOString().slice(0, 10)
    : "an unknown date";
  const ref =
    input.invoiceNumber != null && String(input.invoiceNumber) !== ""
      ? `#${input.invoiceNumber}`
      : `#${String(input.invoiceId).slice(0, 8)}`;
  const action = "Refund it under Payments > Transactions, or apply it by hand.";
  return {
    invoiceNote:
      `Payment of ${amount} received on ${date} was not applied because this invoice is ${statusPhrase(input.invoiceStatus)}. ` +
      `It is held for the office to refund or apply.`,
    ledgerNote:
      `Paid through the ${input.origin} against invoice ${ref} while it was ${input.invoiceStatus}; ` +
      `NOT applied to that invoice. ${action}`,
    officeReference:
      `Invoice ${ref} (${input.invoiceStatus.toUpperCase()}) - paid through the ${input.origin}; payment NOT applied. ${action}`,
    paymentTypeLabel: "Invoice payment - NOT APPLIED",
  };
}

/**
 * Where the office's payment email goes. The tenant's payment notification
 * address when it has one. Held money needs a human, and when this was written
 * no tenant on production had payment_notification_email set, so ONLY for held
 * money it falls back to the company's own email. An ordinary payment with no notification
 * address still sends nothing, as before.
 */
export function officeNotificationAddress(input: {
  paymentNotificationEmail: string | null;
  companyEmail: string | null;
  held: boolean;
}): string | null {
  const usable = (s: string | null) => typeof s === "string" && s.includes("@");
  if (usable(input.paymentNotificationEmail)) return input.paymentNotificationEmail;
  if (input.held && usable(input.companyEmail)) return input.companyEmail;
  return null;
}
