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
 * Deliberately narrower than the office's list, OFFICE_PAYABLE_INVOICE_STATUSES
 * below, which also takes "draft": the office may take money against an
 * invoice it has not sent yet and a homeowner may not. Do not "align" the two.
 */
export const PAYABLE_INVOICE_STATUSES = ["sent", "partial", "partially_refunded"] as const;

export function isPayableInvoiceStatus(status: string | null | undefined): boolean {
  return typeof status === "string" && (PAYABLE_INVOICE_STATUSES as readonly string[]).includes(status);
}

/** What client-portal's create_payment_intent puts in metadata.source. */
const PORTAL_INTENT_SOURCE = "client_portal";

/**
 * The statuses the OFFICE may take a payment on: Collect Payment's list, the
 * invoice page's Collect Payment and Charge Card buttons, and the auto_charge
 * and collect_payment actions (IP-10).
 *
 * The invoice page used to offer Charge Card on anything not paid or void, and
 * auto_charge refused only "paid", so an invoice written off as bad debt, or
 * refunded, could be charged to the customer's saved card, and a void one
 * through a direct call.
 *
 *   - "draft" is in: the office may charge an invoice it has not sent.
 *     auto_charge and collect_payment issue it before any Stripe object can move
 *     its money (IP-04).
 *   - "partially_refunded" is in: refunding part of a paid invoice leaves a real
 *     balance, and leaving it out made that balance uncollectable.
 *   - "refunded" is out: every cent went back, so there is nothing to collect
 *     until someone raises a new invoice. "bad_debt" is out: the office gave up
 *     collecting it on purpose. "paid" and "void" take no payment.
 *
 * A status this code does not know is out: fail closed on taking money.
 */
export const OFFICE_PAYABLE_INVOICE_STATUSES = ["draft", "sent", "partial", "partially_refunded"] as const;

export function isOfficePayableInvoiceStatus(status: string | null | undefined): boolean {
  return typeof status === "string" && (OFFICE_PAYABLE_INVOICE_STATUSES as readonly string[]).includes(status);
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
 *
 * Two things the first version missed, both found in review:
 *
 *   - A SUCCEEDED intent counts as clearing until it is written down. For a
 *     portal bank payment the webhook's payment_intent.succeeded is the only
 *     writer: the page called confirm_payment days earlier, at "processing",
 *     and that writes nothing. If a delivery fails (a database error, a
 *     compare-and-set that lost, a bad deploy), Stripe retries for days, and
 *     all that time amount_paid still shows the whole balance. Counting only
 *     "processing" let a reopened invoice charge that balance again. Now a
 *     succeeded intent stops counting once a payments row carries its id or the
 *     invoice is stamped with it, which is when amount_paid has it.
 *   - Every earlier portal intent keeps a live client_secret, because a
 *     PaymentIntent never expires, and stripe.confirmPayment goes straight to
 *     Stripe without asking this server. A second tab or device opened before
 *     the payment could debit the bank again. So once a payment moves money the
 *     other open portal intents for the invoice are cancelled, and a mint
 *     cancels any open one asking for more than is still chargeable.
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

/** The fields of a Stripe PaymentIntent the in-flight rules read. */
export interface PortalInFlightIntent {
  id?: string | null;
  status?: string | null;
  amount?: number | null;
  metadata?: Record<string, string | undefined> | null;
}

/**
 * The statuses in which an intent's client_secret can still be confirmed. A
 * form holding one of these is a debit waiting to happen.
 */
export const PORTAL_OPEN_INTENT_STATUSES = ["requires_payment_method", "requires_confirmation", "requires_action"] as const;

function isOpenIntentStatus(status: string | null | undefined): boolean {
  return typeof status === "string" && (PORTAL_OPEN_INTENT_STATUSES as readonly string[]).includes(status);
}

/** Whether this intent pays this one invoice. A batch intent's base covers several invoices and names none. */
function paysThisInvoice(intent: PortalInFlightIntent, invoiceId: string): boolean {
  const md = intent.metadata ?? {};
  return md.invoice_id === invoiceId && md.type !== "invoice_payment_batch";
}

/** The base an intent was minted for (the surcharge is never credit), else its amount. */
function intentBaseCents(intent: PortalInFlightIntent): number {
  const base = Number(intent.metadata?.base_amount_cents);
  return Number.isInteger(base) && base > 0 ? base : Math.max(0, Math.round(Number(intent.amount) || 0));
}

/** What is already written down for an invoice: the intents with a payments row, and the one it is stamped with. */
export interface PortalSettledIntents {
  bookedIntentIds: ReadonlySet<string>;
  stampedIntentId: string | null;
}

/**
 * Cents already clearing for this invoice: the sum over "processing" intents
 * that pay it, by base. Null when the list is longer than the cap, which means
 * the read was truncated and the sum cannot be trusted.
 *
 * With `settled`, a "succeeded" intent that pays it counts too until it is
 * written down: no payments row carries its id and the invoice is not stamped
 * with it. Any source counts, because the ledger row is what says the money
 * reached amount_paid. An intent with no id cannot be shown to be booked, so it
 * counts. Without `settled` a succeeded intent does not count, as before.
 */
export function portalInvoiceInFlightCents(
  invoiceId: string,
  intents: ReadonlyArray<PortalInFlightIntent>,
  settled?: PortalSettledIntents,
): number | null {
  if (intents.length > PORTAL_IN_FLIGHT_LIST_CAP) return null;
  let cents = 0;
  for (const intent of intents) {
    if (!paysThisInvoice(intent, invoiceId)) continue;
    if (intent.status === "processing") {
      cents += intentBaseCents(intent);
    } else if (intent.status === "succeeded" && settled) {
      const id = intent.id;
      const writtenDown = typeof id === "string" && id !== "" &&
        (settled.bookedIntentIds.has(id) || id === settled.stampedIntentId);
      if (!writtenDown) cents += intentBaseCents(intent);
    }
  }
  return cents;
}

/**
 * The succeeded intents for this invoice whose ledger rows have to be looked
 * for, each once. The stamped intent needs no lookup, and one with no id cannot
 * have one.
 */
export function portalSucceededIntentIdsToCheck(
  invoiceId: string,
  intents: ReadonlyArray<PortalInFlightIntent>,
  stampedIntentId: string | null | undefined,
): string[] {
  const ids = new Set<string>();
  for (const intent of intents) {
    if (intent.status !== "succeeded" || !paysThisInvoice(intent, invoiceId)) continue;
    if (typeof intent.id !== "string" || intent.id === "" || intent.id === stampedIntentId) continue;
    ids.add(intent.id);
  }
  return [...ids];
}

/**
 * The open portal intents for this invoice to cancel, each once.
 *
 * Only intents the portal minted for this one invoice (source "client_portal"):
 * never an office autopay or unlabelled one, which the office runs itself, and
 * never the intent being confirmed. Only open ones: a processing or succeeded
 * intent has already moved money, and a cancelled one needs nothing.
 *
 * `keepAtOrBelowCents` is what may still be charged. A form minted for no more
 * than that stays usable, so another tab that is still right keeps working;
 * one minted for more would overpay. confirm_payment passes 0, because the
 * payment it confirms covers what the other forms were for.
 */
export function portalStaleIntentsToCancel(
  invoiceId: string,
  intents: ReadonlyArray<PortalInFlightIntent>,
  opts: { keepAtOrBelowCents: number; exceptIntentId: string | null },
): string[] {
  const keep = Math.max(0, Math.round(opts.keepAtOrBelowCents || 0));
  const ids = new Set<string>();
  for (const intent of intents) {
    if (typeof intent.id !== "string" || intent.id === "" || intent.id === opts.exceptIntentId) continue;
    if (!isOpenIntentStatus(intent.status)) continue;
    if (!paysThisInvoice(intent, invoiceId) || intent.metadata?.source !== PORTAL_INTENT_SOURCE) continue;
    if (intentBaseCents(intent) > keep) ids.add(intent.id);
  }
  return [...ids];
}

/**
 * Whether an intent an idempotent create handed back is one the list already
 * shows past its open states. Stripe replays a key's first response for a day,
 * even after that intent was cancelled, and a form built on it could never be
 * confirmed.
 */
export function portalReplayedIntentUnusable(intentId: string, listed: ReadonlyArray<PortalInFlightIntent>): boolean {
  return listed.some((intent) => intent.id === intentId && !isOpenIntentStatus(intent.status));
}

/** One payment on the emailed Stripe invoice, with the status of the intent behind it. */
export interface PortalHostedInvoicePayment {
  status?: string | null;
  amount_requested?: number | null;
  intentStatus?: string | null;
}

/**
 * Cents the emailed Stripe-hosted invoice has taken, or is taking, that the
 * invoice row does not show yet; null when that cannot be told (IP-07 review).
 *
 * manage-invoices sends a Stripe invoice alongside the portal link, and Stripe
 * mints that invoice's PaymentIntent itself. It carries no invoice_id in its
 * metadata, so portalInvoiceInFlightCents never counts it, and a bank payment
 * made through the emailed link stays "processing" for days while the portal
 * would mint a second intent for the whole balance.
 *
 * Two parts. First, what Stripe says it collected beyond the row's amount_paid:
 * the webhook's invoice.paid books max(local, stripe), so this is exactly what
 * it will book. Second, every open payment whose intent is processing, or has
 * succeeded before invoice.paid landed. An open payment whose intent still asks
 * for a method is a page the homeowner opened and nothing more, and a canceled
 * one moved nothing. An open payment whose intent status is unknown answers
 * null, as does a list longer than the cap.
 *
 * The portal never cancels any of these intents: they belong to Stripe's
 * invoice, and cancelling one would break the link the homeowner was sent.
 */
export function portalHostedInvoiceInFlightCents(input: {
  stripeAmountPaidCents: number | null | undefined;
  localAmountPaidCents: number | null | undefined;
  payments: ReadonlyArray<PortalHostedInvoicePayment>;
}): number | null {
  if (input.payments.length > PORTAL_IN_FLIGHT_LIST_CAP) return null;
  const unbooked = Math.max(
    0,
    Math.round(Number(input.stripeAmountPaidCents) || 0) - Math.round(Number(input.localAmountPaidCents) || 0),
  );
  let clearing = 0;
  for (const payment of input.payments) {
    if (payment.status !== "open") continue;
    if (typeof payment.intentStatus !== "string" || payment.intentStatus === "") return null;
    if (payment.intentStatus === "processing" || payment.intentStatus === "succeeded") {
      clearing += Math.max(0, Math.round(Number(payment.amount_requested) || 0));
    }
  }
  return unbooked + clearing;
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

/**
 * Whether Stripe refused a request because this connected account cannot take a
 * bank method, or cannot verify bank accounts instantly (QT-11, IP-26).
 *
 * connect-onboarding asks for the card_payments capability only, so on most
 * tenants' accounts neither ACH nor its instant verification is active, and
 * Stripe refuses a request naming them as an invalid request on that parameter.
 * The portal answers that by offering card. Anything else (an amount, a card
 * option, a declined card) is not this, and is reported as the failure it is.
 */
export function stripeRefusedPaymentMethodType(e: unknown): boolean {
  if (!e || typeof e !== "object") return false;
  const err = e as { type?: unknown; rawType?: unknown; param?: unknown };
  const invalidRequest = err.type === "StripeInvalidRequestError" || err.rawType === "invalid_request_error";
  if (!invalidRequest || typeof err.param !== "string") return false;
  return err.param.startsWith("payment_method_types") || err.param.startsWith("payment_method_options[us_bank_account]");
}

/**
 * Whether an invoices.stripe_invoice_id names a Stripe invoice (IP-07 review).
 *
 * manage-invoices stores an in_ id there, but the webhook's checkout credit
 * stamps the Checkout PaymentIntent's pi_ id in the same column and can leave
 * the invoice partial, which is still payable. Only an in_ id can be read as
 * the emailed hosted invoice.
 */
export function stripeInvoiceIdIsHosted(id: string | null | undefined): boolean {
  return typeof id === "string" && id.startsWith("in_");
}

/**
 * Whether Stripe refused a request because the object it names does not exist
 * on this account: deleted, or made on a connected account the company has
 * since reconnected away from. Stripe calls that an invalid request with code
 * resource_missing and a "No such ..." message; manage-invoices' delete tells
 * it apart the same way. A network failure or Stripe outage is not this.
 */
export function stripeResourceMissing(e: unknown): boolean {
  if (!e || typeof e !== "object") return false;
  const err = e as { type?: unknown; rawType?: unknown; code?: unknown; message?: unknown };
  const invalidRequest = err.type === "StripeInvalidRequestError" || err.rawType === "invalid_request_error";
  if (!invalidRequest) return false;
  if (err.code === "resource_missing") return true;
  return typeof err.message === "string" && err.message.toLowerCase().startsWith("no such ");
}

/**
 * The methods the portal page offers, less bank once Stripe refused it in this
 * portal session (QT-11). Every document a token opens belongs to one company,
 * so one refusal holds for all of them.
 */
export function portalMethodsOffered(methods: ReadonlyArray<PortalPaymentMethod>, bankRefused: boolean): PortalPaymentMethod[] {
  return bankRefused ? methods.filter((m) => m !== "us_bank_account") : [...methods];
}

/**
 * The payment_method_options for a portal intent or wallet SetupIntent: a bank
 * account must verify instantly (QT-11, IP-26).
 *
 * With Stripe's default (automatic) verification the Payment Element lets a
 * homeowner type bank details by hand. Those end in microdeposits the page cannot
 * finish: the confirm comes back requires_action with nothing charged yet, and
 * nothing cancels a deposit form, so a homeowner who then paid the deposit by
 * card would be debited twice once they verified. A wallet save waiting on
 * microdeposits was never recorded for the office. Recorded as a product decision: portal bank payments and wallet
 * bank saves take instantly verified accounts only.
 *
 * Card gets undefined, not an empty object, so a card intent's params, and so
 * its params-hashed idempotency key, are exactly what they were.
 */
export function portalBankPaymentOptions(
  method: PortalPaymentMethod,
): { us_bank_account: { verification_method: "instant" } } | undefined {
  return method === "us_bank_account" ? { us_bank_account: { verification_method: "instant" } } : undefined;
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

/**
 * Who took money that is being held. The portal and autopay intents are judged
 * by settledPaymentDisposition below; the hosted-invoice writers (stripe-webhook
 * invoice.paid and manage-invoices sync, via hosted-invoice-payments.ts) ask the
 * same rule and name themselves as the third origin.
 */
export type HeldPaymentOrigin = IntentPaymentOrigin | "Stripe-hosted invoice";

/** The two origins an intent carrying metadata.invoice_id can have; see settledPaymentDisposition. */
export type IntentPaymentOrigin = "customer portal" | "office autopay charge";

export type SettledPaymentDisposition =
  | { kind: "apply" }
  | { kind: "hold"; invoiceStatus: string; origin: IntentPaymentOrigin };

/**
 * Apply a settled payment to its invoice, or hold it off the invoice.
 *
 * Two things mint PaymentIntents carrying metadata.invoice_id: the portal,
 * which always tags source "client_portal", and manage-invoices auto_charge,
 * which tags source "autopay" (its intents from before IP-02 tag none). Only
 * the portal's source is special here. For an ACH autopay debit the webhook is
 * the ONLY writer of that money, so an office charge against a draft keeps
 * crediting as it always has. Office charges on drafts stay allowed (see
 * OFFICE_PAYABLE_INVOICE_STATUSES), and the charge issues the draft first.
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
