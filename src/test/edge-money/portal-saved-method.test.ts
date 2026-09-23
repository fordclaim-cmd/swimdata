import { describe, expect, it } from "vitest";
import {
  PORTAL_SAVABLE_METHOD_TYPES,
  paymentIntentSaveDecision,
  savedMethodRecordable,
  stripeObjectId,
  walletSetupIntentDecision,
} from "../../../supabase/functions/_shared/portal-saved-method";

/**
 * A METHOD THE HOMEOWNER SAVES IN THE PORTAL REACHES THE OFFICE (IP-26, IP-37).
 *
 * Office autopay and Collect Payment read only public.customer_payment_methods.
 * The portal wallet confirmed a SetupIntent and only toasted, and a payment made
 * with "Save payment method" ticked saved the method at Stripe and nowhere else,
 * so the office could never charge what the homeowner chose to save.
 *
 * client-portal now records the method, and every decision it makes about
 * whether to is in supabase/functions/_shared/portal-saved-method.ts:
 *   - the wallet records only its own SetupIntent, for this customer, once it
 *     succeeded with a customer and a method;
 *   - a payment records only when the homeowner asked to save and the intent
 *     was confirmed (succeeded, or a bank debit processing);
 *   - only a card or a US bank account attached to that Stripe customer is
 *     written. The office classifies every other payment_type as a bank payment,
 *     and the wallet cannot list or remove it.
 */

describe("PORTAL_SAVABLE_METHOD_TYPES", () => {
  it("is card and US bank account, nothing else", () => {
    expect([...PORTAL_SAVABLE_METHOD_TYPES]).toEqual(["card", "us_bank_account"]);
  });
});

describe("stripeObjectId", () => {
  it("reads an id string or an expanded object, and nothing else", () => {
    expect(stripeObjectId("cus_1")).toBe("cus_1");
    expect(stripeObjectId({ id: "cus_1", object: "customer" })).toBe("cus_1");
    expect(stripeObjectId(null)).toBeNull();
    expect(stripeObjectId(undefined)).toBeNull();
    expect(stripeObjectId("")).toBeNull();
    expect(stripeObjectId({})).toBeNull();
  });
});

describe("walletSetupIntentDecision", () => {
  const si = (over: Record<string, unknown> = {}) => ({
    id: "seti_1",
    status: "succeeded",
    customer: "cus_1",
    payment_method: "pm_1",
    metadata: { source: "client_portal_wallet", customer_id: "cust-a" },
    ...over,
  });

  it("records the wallet's own succeeded SetupIntent for this customer", () => {
    expect(walletSetupIntentDecision(si(), "cust-a")).toEqual({
      kind: "record",
      stripeCustomerId: "cus_1",
      paymentMethodId: "pm_1",
    });
    expect(
      walletSetupIntentDecision(si({ customer: { id: "cus_1" }, payment_method: { id: "pm_1", type: "card" } }), "cust-a"),
    ).toEqual({ kind: "record", stripeCustomerId: "cus_1", paymentMethodId: "pm_1" });
  });

  it("refuses a SetupIntent from somewhere else, or for another customer", () => {
    expect(walletSetupIntentDecision(si({ metadata: { source: "office", customer_id: "cust-a" } }), "cust-a")).toEqual({
      kind: "refused",
      reason: "wrong_source",
    });
    expect(walletSetupIntentDecision(si({ metadata: {} }), "cust-a")).toEqual({ kind: "refused", reason: "wrong_source" });
    expect(walletSetupIntentDecision(si(), "cust-b")).toEqual({ kind: "refused", reason: "wrong_customer" });
  });

  it("waits for a SetupIntent that has not succeeded, and will not guess at a missing half", () => {
    expect(walletSetupIntentDecision(si({ status: "requires_action" }), "cust-a")).toEqual({
      kind: "not_yet",
      status: "requires_action",
    });
    expect(walletSetupIntentDecision(si({ customer: null }), "cust-a")).toEqual({ kind: "incomplete" });
    expect(walletSetupIntentDecision(si({ payment_method: null }), "cust-a")).toEqual({ kind: "incomplete" });
  });
});

describe("paymentIntentSaveDecision", () => {
  const pi = (over: Record<string, unknown> = {}) => ({
    id: "pi_1",
    status: "succeeded",
    setup_future_usage: "off_session",
    customer: "cus_1",
    payment_method: "pm_1",
    ...over,
  });

  it("records a confirmed payment the homeowner asked to save", () => {
    const record = { kind: "record", stripeCustomerId: "cus_1", paymentMethodId: "pm_1" };
    expect(paymentIntentSaveDecision(pi())).toEqual(record);
    expect(paymentIntentSaveDecision(pi({ status: "processing" }))).toEqual(record);
    expect(paymentIntentSaveDecision(pi({ payment_method: { id: "pm_1" }, customer: { id: "cus_1" } }))).toEqual(record);
    expect(paymentIntentSaveDecision(pi({ setup_future_usage: "on_session" }))).toEqual(record);
  });

  it("does nothing when the homeowner did not ask to save", () => {
    expect(paymentIntentSaveDecision(pi({ setup_future_usage: null }))).toEqual({ kind: "not_saved" });
    expect(paymentIntentSaveDecision(pi({ setup_future_usage: undefined }))).toEqual({ kind: "not_saved" });
  });

  it("waits for an intent that was not confirmed, and will not guess at a missing half", () => {
    expect(paymentIntentSaveDecision(pi({ status: "requires_payment_method" }))).toEqual({
      kind: "not_yet",
      status: "requires_payment_method",
    });
    expect(paymentIntentSaveDecision(pi({ status: "requires_action" }))).toEqual({ kind: "not_yet", status: "requires_action" });
    expect(paymentIntentSaveDecision(pi({ customer: null }))).toEqual({ kind: "incomplete" });
    expect(paymentIntentSaveDecision(pi({ payment_method: null }))).toEqual({ kind: "incomplete" });
  });
});

describe("savedMethodRecordable", () => {
  it("records a card attached to the customer, with the columns the webhook writes", () => {
    const card = {
      id: "pm_card",
      type: "card",
      customer: "cus_1",
      card: { brand: "visa", last4: "4242", exp_month: 12, exp_year: 2030 },
    };
    expect(savedMethodRecordable(card, "cus_1")).toEqual({
      kind: "record",
      details: { payment_type: "card", brand: "visa", last4: "4242", exp_month: 12, exp_year: 2030 },
    });
    expect(savedMethodRecordable({ ...card, customer: { id: "cus_1" } }, "cus_1").kind).toBe("record");
  });

  it("records a US bank account, with the bank's name as the brand", () => {
    const bank = {
      id: "pm_bank",
      type: "us_bank_account",
      customer: "cus_1",
      us_bank_account: { bank_name: "E2E Credit Union", last4: "6789" },
    };
    expect(savedMethodRecordable(bank, "cus_1")).toEqual({
      kind: "record",
      details: { payment_type: "us_bank_account", brand: "E2E Credit Union", last4: "6789", exp_month: null, exp_year: null },
    });
  });

  it("refuses Link, Cash App Pay and anything else the office would book as a bank payment", () => {
    for (const type of ["link", "cashapp", "sepa_debit", undefined]) {
      expect(savedMethodRecordable({ id: "pm_x", type, customer: "cus_1" }, "cus_1"), String(type)).toEqual({
        kind: "unsupported_type",
        type: type ?? "unknown",
      });
    }
  });

  it("refuses a method attached to another Stripe customer, or to none", () => {
    const card = { id: "pm_card", type: "card", card: { brand: "visa", last4: "4242", exp_month: 1, exp_year: 2031 } };
    expect(savedMethodRecordable({ ...card, customer: "cus_other" }, "cus_1")).toEqual({ kind: "not_attached" });
    expect(savedMethodRecordable({ ...card, customer: null }, "cus_1")).toEqual({ kind: "not_attached" });
    expect(savedMethodRecordable({ ...card, customer: { id: "cus_other" } }, "cus_1")).toEqual({ kind: "not_attached" });
  });
});
