/**
 * KEEPING THE CARD A HOMEOWNER PAID WITH ON A STRIPE CHECKOUT.
 *
 * QT-20. "Save card for future use" on Collect Deposit was wired to nothing:
 * the checkbox had no state, collect-deposit never asked Stripe to keep the
 * card, and stripe-webhook's deposit branch never recorded one. The routine
 * that did exist, in the webhook's Collect Payment batch branch, read the
 * PaymentIntent and PaymentMethod with the platform key, while those Checkouts
 * run on the tenant's connected account, so for every Connect tenant it failed
 * with "no such payment_intent", logged, and saved nothing either.
 *
 * Three decisions live here so both functions make them the same way and
 * src/test/edge-money/checkout-payment-method.test.ts can test them directly.
 * It imports nothing, like the other modules in this directory.
 */

/**
 * Whether a deposit Checkout keeps the card, and which email and name find (or
 * create) the Stripe customer the session is for.
 *
 * The card is attached to the Stripe customer the session names, and the
 * portal wallet and saved-method charges find that customer by the email on
 * the client's row. So a session that keeps a card is pointed at the customer
 * found by that row, read inside the tenant, never at an address the request
 * chose: a stale screen or an edited request would otherwise put client A's
 * card in client B's wallet while the CRM filed it under A. manage-invoices
 * reads the payer the same way for Collect Payment.
 *
 * Anything else passes the request's own values through untouched, so a
 * session that keeps nothing is built exactly as it was before this existed.
 * A save asked for on a client with no email on file checks out without keeping
 * the card rather than refusing a deposit the office is taking by phone.
 */
export function depositCardSave(opts: {
  saveRequested: unknown;
  paymentMethodType: unknown;
  payer: { email: string | null; name: string | null } | null;
  requestEmail: string | null | undefined;
  requestName: string | null | undefined;
}): { save: boolean; lookupEmail: string | null | undefined; lookupName: string | null | undefined } {
  const email = opts.payer?.email?.trim();
  if (opts.saveRequested === true && opts.paymentMethodType === "card" && email) {
    return { save: true, lookupEmail: email, lookupName: opts.payer?.name || undefined };
  }
  return { save: false, lookupEmail: opts.requestEmail, lookupName: opts.requestName };
}

/**
 * The tenant a Checkout's kept payment method is recorded in, or null when
 * nothing should be recorded.
 *
 * The EVENT's tenant wins over metadata.company_id. Metadata is written by
 * whoever created the session, and on a Connect endpoint that is any tenant's
 * owner on their own account, so naming another company there must not file a
 * card in that company's customer_payment_methods. Metadata that contradicts
 * the event is refused outright. A legacy platform event carries no tenant of
 * its own, so metadata is all there is.
 */
export function retainPaymentMethodTenant(
  metadata: Record<string, string | undefined>,
  eventCompanyId: string | null,
  paymentIntentId: string | null,
): string | null {
  if (metadata.save_pm !== "1" || !paymentIntentId || !metadata.customer_id) return null;
  if (eventCompanyId && metadata.company_id && metadata.company_id !== eventCompanyId) return null;
  return eventCompanyId ?? metadata.company_id ?? null;
}

/** The parts of a Stripe PaymentMethod a customer_payment_methods row is built from. */
export interface RetainedPaymentMethod {
  id: string;
  type: string;
  card?: { brand?: string | null; last4?: string | null; exp_month?: number | null; exp_year?: number | null } | null;
  us_bank_account?: { bank_name?: string | null; last4?: string | null } | null;
}

/** The customer_payment_methods row for a kept card or bank account. Never the default, never on autopay: the office opts in to those separately. */
export function savedPaymentMethodRow(opts: {
  tenantId: string;
  customerId: string;
  stripeCustomerId: string | null | undefined;
  pm: RetainedPaymentMethod;
}) {
  const { pm } = opts;
  return {
    company_id: opts.tenantId,
    customer_id: opts.customerId,
    stripe_customer_id: opts.stripeCustomerId,
    stripe_payment_method_id: pm.id,
    payment_type: pm.type,
    brand: pm.card?.brand || pm.us_bank_account?.bank_name || null,
    last4: pm.card?.last4 || pm.us_bank_account?.last4 || null,
    exp_month: pm.card?.exp_month || null,
    exp_year: pm.card?.exp_year || null,
    is_default: false,
    autopay_enabled: false,
  };
}
