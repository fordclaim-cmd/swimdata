import { describe, expect, it } from "vitest";
import {
  PORTAL_STRIPE_CUSTOMER_OWNER_KEY,
  PORTAL_STRIPE_CUSTOMER_RETRIEVE_CAP,
  portalDepositStripeCustomer,
  portalOwnedStripeCustomerIds,
  portalReferencedIdsToRetrieve,
} from "../../../supabase/functions/_shared/portal-stripe-customer";

/**
 * WHICH STRIPE CUSTOMERS ARE THIS HOMEOWNER'S (IP-46).
 *
 * client-portal picked the homeowner's Stripe customer with
 * customers.list({ email, limit: 1 }) in the wallet, the wallet's setup and
 * delete, and the deposit. Two CRM customers of one company who share an email
 * resolved to the same Stripe customer, so each saw, and could detach, the
 * other's saved cards. A card saved while paying an invoice sat on the
 * invoice's Stripe customer, which the wallet missed unless it was the newest
 * one for the email.
 *
 * Ownership now comes from what this CRM customer references (its
 * customer_payment_methods rows and its invoices), the customer_id the portal
 * stamps in a Stripe customer's metadata, and the email only when no other CRM
 * customer of the company shares it. The rules live in
 * supabase/functions/_shared/portal-stripe-customer.ts.
 */

const ME = "crm-me";
const OTHER = "crm-other";

type Candidate = { id: string; deleted?: boolean; metadataCustomerId: string | null; viaEmail: boolean };

function owned(candidates: Candidate[], opts: { referencedIds?: string[]; referencedByOthers?: string[]; emailShared?: boolean } = {}) {
  return portalOwnedStripeCustomerIds({
    customerId: ME,
    referencedIds: opts.referencedIds ?? [],
    referencedByOthers: new Set(opts.referencedByOthers ?? []),
    candidates,
    emailSharedInCompany: opts.emailShared ?? false,
  }).map((c) => c.id);
}

describe("portalOwnedStripeCustomerIds", () => {
  it("an unmarked customer found only by a shared email belongs to neither CRM customer", () => {
    const shared: Candidate = { id: "cus_shared", metadataCustomerId: null, viaEmail: true };
    expect(owned([shared], { emailShared: true })).toEqual([]);
    // The other CRM customer, asking the same question, gets the same answer.
    expect(
      portalOwnedStripeCustomerIds({
        customerId: OTHER,
        referencedIds: [],
        referencedByOthers: new Set(),
        candidates: [shared],
        emailSharedInCompany: true,
      }),
    ).toEqual([]);
  });

  it("a customer the portal marked as this one's is kept despite a shared email", () => {
    expect(owned([{ id: "cus_mine", metadataCustomerId: ME, viaEmail: true }], { emailShared: true })).toEqual(["cus_mine"]);
  });

  it("a customer marked as another CRM customer's is dropped, even when this one references it", () => {
    expect(
      owned([{ id: "cus_theirs", metadataCustomerId: OTHER, viaEmail: true }], { referencedIds: ["cus_theirs"] }),
    ).toEqual([]);
  });

  it("an invoice's customer that is not the newest for the email is included", () => {
    const candidates: Candidate[] = [
      { id: "cus_newest", metadataCustomerId: null, viaEmail: true },
      { id: "cus_invoice", metadataCustomerId: null, viaEmail: false },
    ];
    expect(owned(candidates, { referencedIds: ["cus_invoice"] })).toEqual(["cus_invoice", "cus_newest"]);
  });

  it("an unmarked id another CRM customer references is dropped", () => {
    expect(
      owned([{ id: "cus_x", metadataCustomerId: null, viaEmail: true }], {
        referencedIds: ["cus_x"],
        referencedByOthers: ["cus_x"],
      }),
    ).toEqual([]);
  });

  it("a deleted customer is dropped", () => {
    expect(owned([{ id: "cus_gone", deleted: true, metadataCustomerId: ME, viaEmail: false }], { referencedIds: ["cus_gone"] })).toEqual([]);
  });

  it("an unshared legacy email customer is kept, as the portal used to find it", () => {
    expect(owned([{ id: "cus_legacy", metadataCustomerId: null, viaEmail: true }])).toEqual(["cus_legacy"]);
  });

  it("orders marked ids first, then referenced, then email-only, and lists each once", () => {
    const candidates: Candidate[] = [
      { id: "cus_email", metadataCustomerId: null, viaEmail: true },
      { id: "cus_ref_b", metadataCustomerId: null, viaEmail: false },
      { id: "cus_marked", metadataCustomerId: ME, viaEmail: true },
      { id: "cus_ref_a", metadataCustomerId: null, viaEmail: false },
      { id: "cus_email", metadataCustomerId: null, viaEmail: true },
    ];
    expect(
      portalOwnedStripeCustomerIds({
        customerId: ME,
        referencedIds: ["cus_ref_a", "cus_ref_b"],
        referencedByOthers: new Set(),
        candidates,
        emailSharedInCompany: false,
      }),
    ).toEqual([
      { id: "cus_marked", viaEmail: true },
      { id: "cus_ref_a", viaEmail: false },
      { id: "cus_ref_b", viaEmail: false },
      { id: "cus_email", viaEmail: true },
    ]);
  });

  it("the metadata key is the one the portal stamps", () => {
    expect(PORTAL_STRIPE_CUSTOMER_OWNER_KEY).toBe("customer_id");
  });
});

describe("portalReferencedIdsToRetrieve", () => {
  it("takes saved-method ids first, then invoice ids newest first, skips listed ones, and drops the rest past the cap", () => {
    const saved = ["cus_s1", "cus_s2"];
    const invoices = Array.from({ length: 11 }, (_, i) => `cus_i${i}`);
    const out = portalReferencedIdsToRetrieve({
      savedMethodIds: saved,
      invoiceIdsNewestFirst: ["cus_s1", ...invoices],
      alreadyListed: new Set(["cus_i0"]),
      cap: PORTAL_STRIPE_CUSTOMER_RETRIEVE_CAP,
    });
    expect(PORTAL_STRIPE_CUSTOMER_RETRIEVE_CAP).toBe(10);
    expect(out.retrieve).toEqual(["cus_s1", "cus_s2", "cus_i1", "cus_i2", "cus_i3", "cus_i4", "cus_i5", "cus_i6", "cus_i7", "cus_i8"]);
    expect(out.dropped).toEqual(["cus_i9", "cus_i10"]);
    // It returns a plan, never a refusal: past the cap is hidden, not a 503.
    expect(Object.keys(out).sort()).toEqual(["dropped", "retrieve"]);
  });

  it("twelve referenced ids still resolve to an owned list from the ten retrieved", () => {
    const ids = Array.from({ length: 12 }, (_, i) => `cus_${i}`);
    const plan = portalReferencedIdsToRetrieve({ savedMethodIds: [], invoiceIdsNewestFirst: ids, alreadyListed: new Set(), cap: 10 });
    expect(plan.retrieve).toHaveLength(10);
    expect(plan.dropped).toEqual(["cus_10", "cus_11"]);
    const resolved = portalOwnedStripeCustomerIds({
      customerId: ME,
      referencedIds: ids,
      referencedByOthers: new Set(),
      candidates: plan.retrieve.map((id) => ({ id, metadataCustomerId: null, viaEmail: false })),
      emailSharedInCompany: false,
    });
    expect(resolved.map((c) => c.id)).toEqual(plan.retrieve);
  });

  it("ignores blank ids", () => {
    expect(
      portalReferencedIdsToRetrieve({ savedMethodIds: ["", "cus_a"], invoiceIdsNewestFirst: ["cus_a"], alreadyListed: new Set(), cap: 10 }),
    ).toEqual({ retrieve: ["cus_a"], dropped: [] });
  });
});

describe("portalDepositStripeCustomer: a deposit is minted only where decline can find it", () => {
  it("with an email, returns an owned customer the email list returned, even when a referenced-only one is first", () => {
    expect(
      portalDepositStripeCustomer(
        [
          { id: "cus_ref", viaEmail: false },
          { id: "cus_email", viaEmail: true },
        ],
        true,
      ),
    ).toBe("cus_email");
  });

  it("with an email and only referenced-only customers, returns null so the caller creates one", () => {
    expect(portalDepositStripeCustomer([{ id: "cus_ref", viaEmail: false }], true)).toBeNull();
    expect(portalDepositStripeCustomer([], true)).toBeNull();
  });

  it("with no email, returns the first owned customer, since decline then lists the whole account", () => {
    expect(portalDepositStripeCustomer([{ id: "cus_ref", viaEmail: false }], false)).toBe("cus_ref");
    expect(portalDepositStripeCustomer([], false)).toBeNull();
  });
});
