import { describe, expect, it } from "vitest";
import {
  depositCardSave,
  retainPaymentMethodTenant,
  savedPaymentMethodRow,
} from "../../../supabase/functions/_shared/checkout-payment-method";

/**
 * QT-20. "Save card for future use" on Collect Deposit was a checkbox wired to
 * nothing, and the one routine that keeps a card from a Checkout (the batch
 * branch of stripe-webhook) read the connected account's PaymentIntent with the
 * platform key, so for a Connect tenant it saved nothing either.
 *
 * A deposit Checkout that keeps a card now attaches it to the Stripe customer
 * found by the email on the CLIENT'S ROW, read inside the tenant, never by the
 * address the browser sent: the portal wallet and saved-method charges find the
 * customer that way, so a card kept on a customer the request chose could turn
 * up in another client's wallet. A session that keeps nothing is built exactly
 * as before.
 */

describe("depositCardSave", () => {
  const request = { requestEmail: "b@y.test", requestName: "Typed Name" };

  it("keeps a card on the client on file, not on the address the request named", () => {
    expect(
      depositCardSave({
        saveRequested: true,
        paymentMethodType: "card",
        payer: { email: "a@x.test", name: "Ann Client" },
        ...request,
      }),
    ).toEqual({ save: true, lookupEmail: "a@x.test", lookupName: "Ann Client" });
  });

  it("trims the email on file", () => {
    const out = depositCardSave({
      saveRequested: true,
      paymentMethodType: "card",
      payer: { email: "  a@x.test ", name: null },
      ...request,
    });
    expect(out.save).toBe(true);
    expect(out.lookupEmail).toBe("a@x.test");
    expect(out.lookupName).toBeUndefined();
  });

  it("keeps nothing when the client has no email on file, and passes the request's values through", () => {
    for (const payer of [null, { email: null, name: "Ann" }, { email: "   ", name: "Ann" }]) {
      expect(depositCardSave({ saveRequested: true, paymentMethodType: "card", payer, ...request })).toEqual({
        save: false,
        lookupEmail: "b@y.test",
        lookupName: "Typed Name",
      });
    }
  });

  it("keeps nothing for a bank account or a save that was not asked for exactly", () => {
    const payer = { email: "a@x.test", name: "Ann" };
    const cases: Array<[unknown, unknown]> = [
      [true, "us_bank_account"],
      ["true", "card"],
      [undefined, "card"],
      [false, "card"],
    ];
    for (const [saveRequested, paymentMethodType] of cases) {
      expect(depositCardSave({ saveRequested, paymentMethodType, payer, ...request })).toEqual({
        save: false,
        lookupEmail: "b@y.test",
        lookupName: "Typed Name",
      });
    }
    expect(
      depositCardSave({ saveRequested: undefined, paymentMethodType: "card", payer: null, requestEmail: undefined, requestName: undefined }),
    ).toEqual({ save: false, lookupEmail: undefined, lookupName: undefined });
  });
});

describe("retainPaymentMethodTenant", () => {
  const md = { save_pm: "1", customer_id: "cust-1", company_id: "co-1" };

  it("keeps nothing unless the session asked to", () => {
    expect(retainPaymentMethodTenant({ ...md, save_pm: "" }, "co-1", "pi_1")).toBeNull();
    expect(retainPaymentMethodTenant({ customer_id: "cust-1", company_id: "co-1" }, "co-1", "pi_1")).toBeNull();
  });

  it("needs an intent and a customer", () => {
    expect(retainPaymentMethodTenant(md, "co-1", null)).toBeNull();
    expect(retainPaymentMethodTenant({ ...md, customer_id: undefined }, "co-1", "pi_1")).toBeNull();
  });

  it("refuses metadata that names another tenant than the event", () => {
    expect(retainPaymentMethodTenant({ ...md, company_id: "co-2" }, "co-1", "pi_1")).toBeNull();
  });

  it("files the card in the event's tenant, or the metadata's for a platform event", () => {
    expect(retainPaymentMethodTenant(md, "co-1", "pi_1")).toBe("co-1");
    expect(retainPaymentMethodTenant({ save_pm: "1", customer_id: "cust-1" }, "co-1", "pi_1")).toBe("co-1");
    expect(retainPaymentMethodTenant(md, null, "pi_1")).toBe("co-1");
    expect(retainPaymentMethodTenant({ save_pm: "1", customer_id: "cust-1" }, null, "pi_1")).toBeNull();
  });
});

describe("savedPaymentMethodRow", () => {
  it("records a card's brand, last four and expiry", () => {
    expect(
      savedPaymentMethodRow({
        tenantId: "co-1",
        customerId: "cust-1",
        stripeCustomerId: "cus_1",
        pm: { id: "pm_card", type: "card", card: { brand: "visa", last4: "4242", exp_month: 12, exp_year: 2030 } },
      }),
    ).toEqual({
      company_id: "co-1",
      customer_id: "cust-1",
      stripe_customer_id: "cus_1",
      stripe_payment_method_id: "pm_card",
      payment_type: "card",
      brand: "visa",
      last4: "4242",
      exp_month: 12,
      exp_year: 2030,
      is_default: false,
      autopay_enabled: false,
    });
  });

  it("records a bank account's bank name and last four, with no expiry", () => {
    expect(
      savedPaymentMethodRow({
        tenantId: "co-1",
        customerId: "cust-1",
        stripeCustomerId: null,
        pm: { id: "pm_bank", type: "us_bank_account", us_bank_account: { bank_name: "STRIPE TEST BANK", last4: "6789" } },
      }),
    ).toMatchObject({
      stripe_customer_id: null,
      stripe_payment_method_id: "pm_bank",
      payment_type: "us_bank_account",
      brand: "STRIPE TEST BANK",
      last4: "6789",
      exp_month: null,
      exp_year: null,
    });
  });
});
