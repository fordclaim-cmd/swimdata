import { describe, expect, it } from "vitest";
import { newInvoiceSendRoute } from "@/lib/invoice-send-route";

/**
 * IP-27. "Save and Send as Email" and "Review and Send" on a NEW invoice made a
 * sending create, which goes through Stripe, so a company without a finished
 * Stripe account was refused before anything was saved. Every other send
 * (the edit screen, the invoice page) uses the portal email, which needs no
 * Stripe account. A company that can take charges keeps the Stripe path, which
 * the connected e2e tenant's tests pin; every other company sends the way the
 * edit screen does.
 */
describe("newInvoiceSendRoute", () => {
  it("keeps the Stripe invoice while the company has not loaded yet", () => {
    expect(newInvoiceSendRoute(null)).toBe("stripe_invoice");
    expect(newInvoiceSendRoute(undefined)).toBe("stripe_invoice");
  });

  it("keeps the Stripe invoice for a company whose Stripe account can take charges", () => {
    expect(newInvoiceSendRoute({ stripe_connect_account_id: "acct_123", connect_charges_enabled: true })).toBe("stripe_invoice");
  });

  it("sends the portal email for a company with no Stripe account", () => {
    expect(newInvoiceSendRoute({ stripe_connect_account_id: null, connect_charges_enabled: false })).toBe("portal_email");
    // A flag without an account is not a usable account.
    expect(newInvoiceSendRoute({ stripe_connect_account_id: null, connect_charges_enabled: true })).toBe("portal_email");
    expect(newInvoiceSendRoute({ stripe_connect_account_id: "", connect_charges_enabled: true })).toBe("portal_email");
  });

  it("sends the portal email for a company whose Stripe account cannot take charges yet", () => {
    expect(newInvoiceSendRoute({ stripe_connect_account_id: "acct_123", connect_charges_enabled: false })).toBe("portal_email");
  });
});
