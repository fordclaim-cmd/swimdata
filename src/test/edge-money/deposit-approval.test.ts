import { describe, expect, it } from "vitest";
import {
  DEPOSIT_APPROVES_FROM,
  depositApprovesQuote,
  depositRequiredCents,
  type DepositApprovalQuote,
} from "../../../supabase/functions/_shared/deposit-approval";

/**
 * A PAID DEPOSIT IS THE CUSTOMER'S YES (QT-09).
 *
 * The checkout webhook approved a deposit quote only while it was still `sent`.
 * Opening the quote in the portal moves it to `viewed`, so the homeowner who
 * read the quote and then paid, which is nearly all of them, was never
 * approved. The PaymentIntent webhook branch and the portal's own confirm never
 * approved at all, and the checkout check compared THIS payment with the whole
 * deposit, so a deposit finished by a second, partial payment never approved
 * either.
 *
 * The rule lives in _shared/deposit-approval.ts and reads the quote's deposit
 * ledger after the credit, so it answers "is the deposit paid?" rather than
 * "was this one payment big enough?".
 */

/** A $400.00 quote with a 25% deposit: 10000 cents required. */
const QUOTE: DepositApprovalQuote = {
  status: "sent",
  amount_total: 40_000,
  deposit_mode: "deposit",
  deposit_type: "percent",
  deposit_value: 25,
  deposit_paid_cents: 10_000,
};

describe("depositRequiredCents", () => {
  it("takes a percent of the quote total, rounded to the cent", () => {
    expect(depositRequiredCents(QUOTE)).toBe(10_000);
    expect(depositRequiredCents({ ...QUOTE, amount_total: 40_001 })).toBe(10_000);
    expect(depositRequiredCents({ ...QUOTE, amount_total: 40_002 })).toBe(10_001);
  });

  it("reads a flat deposit in dollars, including one stored as a numeric string", () => {
    expect(depositRequiredCents({ ...QUOTE, deposit_type: "fixed", deposit_value: 150 })).toBe(15_000);
    expect(depositRequiredCents({ ...QUOTE, deposit_type: "fixed", deposit_value: "99.99" })).toBe(9_999);
  });

  it("requires the whole quote when no deposit is configured, as collect-deposit does", () => {
    expect(depositRequiredCents({ ...QUOTE, deposit_mode: null, deposit_value: null })).toBe(40_000);
    expect(depositRequiredCents({ ...QUOTE, deposit_mode: "full" })).toBe(40_000);
    expect(depositRequiredCents({ ...QUOTE, deposit_value: null })).toBe(40_000);
  });
});

describe("depositApprovesQuote", () => {
  it("approves a sent quote and a VIEWED one once the deposit is paid", () => {
    expect(DEPOSIT_APPROVES_FROM).toEqual(["sent", "viewed"]);
    expect(depositApprovesQuote(QUOTE)).toBe(true);
    // The bug: the homeowner opened the quote before paying.
    expect(depositApprovesQuote({ ...QUOTE, status: "viewed" })).toBe(true);
  });

  it("approves a deposit completed by more than the required amount", () => {
    expect(depositApprovesQuote({ ...QUOTE, status: "viewed", deposit_paid_cents: 12_000 })).toBe(true);
  });

  it("does not approve a deposit one cent short", () => {
    expect(depositApprovesQuote({ ...QUOTE, deposit_paid_cents: 9_999 })).toBe(false);
    expect(depositApprovesQuote({ ...QUOTE, status: "viewed", deposit_paid_cents: null })).toBe(false);
  });

  it("never overwrites a decision, and never approves a quote that was not sent", () => {
    for (const status of ["draft", "approved", "converted", "declined", "expired", null]) {
      expect(depositApprovesQuote({ ...QUOTE, status }), String(status)).toBe(false);
    }
  });

  it("approves on the whole quote when no deposit is configured", () => {
    const noDeposit = { ...QUOTE, deposit_mode: null, deposit_type: null, deposit_value: null };
    expect(depositApprovesQuote({ ...noDeposit, deposit_paid_cents: 39_999 })).toBe(false);
    expect(depositApprovesQuote({ ...noDeposit, deposit_paid_cents: 40_000 })).toBe(true);
  });

  it("does not approve a $0 quote with no deposit on a zero ledger", () => {
    expect(
      depositApprovesQuote({ ...QUOTE, amount_total: 0, deposit_mode: null, deposit_value: null, deposit_paid_cents: 0 }),
    ).toBe(false);
  });
});
