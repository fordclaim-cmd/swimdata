/**
 * WHICH STRIPE CUSTOMERS ON THE CONNECTED ACCOUNT ARE THIS HOMEOWNER'S (IP-46).
 *
 * client-portal picked the homeowner's Stripe customer with
 * customers.list({ email, limit: 1 }) in the wallet, the wallet's setup and
 * delete, and the deposit. Two CRM customers of one company who share an email
 * (a couple with two properties, a landlord and a tenant) resolved to the same
 * Stripe customer, so each saw the other's saved cards and could detach them:
 * the delete's ownership check compared against that same email-resolved id. A
 * card saved while paying an invoice sat on the invoice's own Stripe customer,
 * which the wallet missed unless it happened to be the newest for the email.
 *
 * Ownership is decided from three things, in this order:
 *
 *   - the CRM customer id the portal now stamps in a Stripe customer's metadata
 *     (PORTAL_STRIPE_CUSTOMER_OWNER_KEY). It is authoritative both ways: a
 *     customer marked as someone else's is never this one's;
 *   - the Stripe customer ids this CRM customer's own rows reference
 *     (customer_payment_methods and invoices);
 *   - the email, only for an unmarked customer no other CRM customer of the
 *     company shares the email with.
 *
 * An unmarked customer that another CRM customer references is nobody's here.
 * The product choice, recorded: an ambiguous legacy customer is hidden, and the
 * homeowner re-adds the card, rather than risk showing them someone else's.
 *
 * It sits under supabase/functions/_shared/ with no imports so that client-portal
 * and src/test/edge-money/portal-stripe-customer.test.ts load the same file.
 */

/** The Stripe customer metadata key naming the CRM customer it belongs to. */
export const PORTAL_STRIPE_CUSTOMER_OWNER_KEY = "customer_id";

/**
 * How many referenced Stripe customers the resolver fetches one by one. Past it
 * the rest are hidden, never refused: a regular payer with many invoices must
 * not be locked out of the wallet and the deposit by the count.
 */
export const PORTAL_STRIPE_CUSTOMER_RETRIEVE_CAP = 10;

/**
 * Which referenced ids to fetch from Stripe: saved-method customers first (a
 * wallet save is recorded there), then invoice customers newest first. Ids the
 * email list already returned are skipped. What is past the cap comes back as
 * `dropped` for the caller to log. It never signals a failure.
 */
export function portalReferencedIdsToRetrieve(input: {
  savedMethodIds: readonly string[];
  invoiceIdsNewestFirst: readonly string[];
  alreadyListed: ReadonlySet<string>;
  cap: number;
}): { retrieve: string[]; dropped: string[] } {
  const seen = new Set<string>();
  const wanted: string[] = [];
  for (const id of [...input.savedMethodIds, ...input.invoiceIdsNewestFirst]) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    if (!input.alreadyListed.has(id)) wanted.push(id);
  }
  const cap = Math.max(0, Math.floor(input.cap));
  return { retrieve: wanted.slice(0, cap), dropped: wanted.slice(cap) };
}

export interface PortalStripeCustomerCandidate {
  id: string;
  deleted?: boolean;
  /** The metadata owner id, or null when the customer carries none. */
  metadataCustomerId: string | null;
  /** True when customers.list({ email }) returned it. */
  viaEmail: boolean;
}

/**
 * The Stripe customers this CRM customer owns, marked ones first, then the ones
 * its rows reference (in reference order), then ones found only by email.
 */
export function portalOwnedStripeCustomerIds(input: {
  customerId: string;
  referencedIds: readonly string[];
  referencedByOthers: ReadonlySet<string>;
  candidates: readonly PortalStripeCustomerCandidate[];
  emailSharedInCompany: boolean;
}): Array<{ id: string; viaEmail: boolean }> {
  const refIndex = new Map<string, number>();
  input.referencedIds.forEach((id, i) => {
    if (id && !refIndex.has(id)) refIndex.set(id, i);
  });

  // One entry per id; a customer seen both by email and by reference counts as
  // found by email, which is what decides where a deposit may be minted.
  const byId = new Map<string, { c: PortalStripeCustomerCandidate; order: number; viaEmail: boolean }>();
  input.candidates.forEach((c, order) => {
    const prior = byId.get(c.id);
    if (prior) prior.viaEmail = prior.viaEmail || c.viaEmail;
    else byId.set(c.id, { c, order, viaEmail: c.viaEmail });
  });

  const kept: Array<{ id: string; viaEmail: boolean; rank: number; sub: number }> = [];
  for (const { c, order, viaEmail } of byId.values()) {
    if (c.deleted) continue;
    const owner = c.metadataCustomerId;
    if (owner) {
      if (owner !== input.customerId) continue;
      kept.push({ id: c.id, viaEmail, rank: 0, sub: order });
      continue;
    }
    if (input.referencedByOthers.has(c.id)) continue;
    const ref = refIndex.get(c.id);
    if (ref !== undefined) {
      kept.push({ id: c.id, viaEmail, rank: 1, sub: ref });
      continue;
    }
    if (viaEmail && !input.emailSharedInCompany) kept.push({ id: c.id, viaEmail, rank: 2, sub: order });
  }
  kept.sort((a, b) => a.rank - b.rank || a.sub - b.sub);
  return kept.map(({ id, viaEmail }) => ({ id, viaEmail }));
}

/**
 * The owned customer a deposit intent may be minted on, or null for "create a
 * new one". decline_quote cancels a quote's open deposit forms by listing the
 * customers with the homeowner's email (or the whole account when there is no
 * email), so with an email a deposit goes only on a customer that list returns.
 * Minting elsewhere would hide the form from decline, and a declined quote could
 * be paid (QT-02).
 */
export function portalDepositStripeCustomer(
  owned: ReadonlyArray<{ id: string; viaEmail: boolean }>,
  hasEmail: boolean,
): string | null {
  if (hasEmail) return owned.find((c) => c.viaEmail)?.id ?? null;
  return owned[0]?.id ?? null;
}
