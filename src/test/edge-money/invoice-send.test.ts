import { describe, expect, it } from "vitest";
import {
  invoiceSendDecision,
  isStripeResourceMissing,
  stripeTwinFinalizeDecision,
  stripeTwinTotalsAgree,
} from "../../../supabase/functions/_shared/invoice-send";

/**
 * WHAT EMAILING AN INVOICE MAY DO TO IT (IP-13).
 *
 * send_portal_email finalized the Stripe twin, minted the portal token, wrote
 * status 'sent' with no condition and only then sent the email. So emailing a
 * part-paid, paid, written-off or voided invoice put it back to sent, and a
 * failed send left it marked sent anyway. Email was offered for every status.
 *
 * invoiceSendDecision says whether an invoice may be emailed and whether the
 * send moves it off draft. stripeTwinFinalizeDecision says whether its Stripe
 * twin may be finalized after the email is out: an open twin's hosted page is
 * what payment reminders link to, so it must never bill a different amount
 * from the invoice, and a resend must never open one while a debit may be in
 * flight.
 */

const inv = (status: string | null, amount_due = 10_000, amount_paid = 0) => ({ status, amount_due, amount_paid });

describe("invoiceSendDecision", () => {
  it("a draft is sent and marked sent", () => {
    expect(invoiceSendDecision(inv("draft"))).toEqual({ kind: "send", markSent: true });
  });

  it("an open, part-paid, part-refunded or paid invoice is sent as it stands, never re-marked", () => {
    for (const [status, paid] of [
      ["sent", 0],
      ["partial", 4_000],
      ["partially_refunded", 6_000],
      ["paid", 10_000],
    ] as const) {
      expect(invoiceSendDecision(inv(status, 10_000, paid)), status).toEqual({ kind: "send", markSent: false });
    }
    // A sent invoice with nothing left to pay reads as paid in the portal; a copy is still fine.
    expect(invoiceSendDecision(inv("sent", 10_000, 10_000))).toEqual({ kind: "send", markSent: false });
  });

  it("a void invoice is refused", () => {
    expect(invoiceSendDecision(inv("void"))).toEqual({
      kind: "refuse",
      code: "void",
      message: "This invoice is void, so there is nothing to send.",
    });
  });

  it("written off, refunded, missing and unknown statuses are refused as closed", () => {
    for (const status of ["bad_debt", "refunded", null, "something_new"]) {
      const decision = invoiceSendDecision(inv(status));
      expect(decision.kind, String(status)).toBe("refuse");
      expect(decision.kind === "refuse" && decision.code, String(status)).toBe("closed");
    }
  });
});

describe("stripeTwinFinalizeDecision", () => {
  const base = {
    twinStatus: "draft" as string | null,
    twinAmountDue: 10_000 as number | null,
    markedByThisSend: true,
    localAmountDue: 10_000 as number | null,
    localAmountPaid: 0 as number | null,
  };

  it("finalizes only a draft twin of an invoice this send marked sent, unpaid, with the same total", () => {
    expect(stripeTwinFinalizeDecision(base)).toEqual({ finalize: true, reason: "ok" });
  });

  it("leaves a twin that is already open alone", () => {
    expect(stripeTwinFinalizeDecision({ ...base, twinStatus: "open" })).toEqual({ finalize: false, reason: "not_draft" });
  });

  it("a resend of an invoice that was already sent never finalizes its draft twin, even unpaid with matching totals (an ACH debit may be in flight)", () => {
    // collect_payment and auto_charge issue a draft here without finalizing its
    // twin, and an ACH debit books nothing for days, so amount_paid reads 0 the
    // whole time. Finalizing then would give the twin a hosted page that the
    // payment reminders mail, and the customer could pay twice.
    expect(stripeTwinFinalizeDecision({ ...base, markedByThisSend: false })).toEqual({
      finalize: false,
      reason: "not_marked_here",
    });
  });

  it("does not finalize when this send's mark did not land", () => {
    expect(stripeTwinFinalizeDecision({ ...base, markedByThisSend: false, localAmountDue: null, localAmountPaid: null })).toEqual({
      finalize: false,
      reason: "not_marked_here",
    });
  });

  it("does not finalize for an invoice with money on it", () => {
    expect(stripeTwinFinalizeDecision({ ...base, localAmountPaid: 2_000 })).toEqual({
      finalize: false,
      reason: "has_payments",
    });
  });

  it("does not finalize a twin whose total differs from the invoice", () => {
    expect(stripeTwinFinalizeDecision({ ...base, twinAmountDue: 12_000 })).toEqual({
      finalize: false,
      reason: "totals_differ",
    });
    expect(stripeTwinFinalizeDecision({ ...base, twinAmountDue: null })).toEqual({
      finalize: false,
      reason: "totals_differ",
    });
  });
});

describe("isStripeResourceMissing", () => {
  it("recognises Stripe's answer for an object that no longer exists, and nothing else", () => {
    // The shape stripe-node's StripeInvalidRequestError carries for a deleted draft.
    expect(isStripeResourceMissing({ type: "StripeInvalidRequestError", code: "resource_missing", statusCode: 404 })).toBe(true);
    expect(isStripeResourceMissing({ raw: { code: "resource_missing" } })).toBe(true);
    expect(isStripeResourceMissing({ code: "rate_limit", statusCode: 429 })).toBe(false);
    expect(isStripeResourceMissing(new Error("No such invoice: in_123"))).toBe(false);
    expect(isStripeResourceMissing(null)).toBe(false);
    expect(isStripeResourceMissing("resource_missing")).toBe(false);
  });
});

describe("stripeTwinTotalsAgree", () => {
  it("agrees only on the same whole number of cents", () => {
    expect(stripeTwinTotalsAgree(10_000, 10_000)).toBe(true);
    expect(stripeTwinTotalsAgree(10_000, 10_300)).toBe(false);
    expect(stripeTwinTotalsAgree(null, 0)).toBe(false);
    expect(stripeTwinTotalsAgree(undefined, undefined)).toBe(false);
    expect(stripeTwinTotalsAgree(Number.NaN, Number.NaN)).toBe(false);
  });
});
