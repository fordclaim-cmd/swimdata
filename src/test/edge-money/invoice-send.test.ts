import { describe, expect, it } from "vitest";
import {
  invoiceSendDecision,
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
 * from the invoice.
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
    localStatus: "sent" as string | null,
    localAmountDue: 10_000 as number | null,
    localAmountPaid: 0 as number | null,
  };

  it("finalizes only a draft twin of a now-sent, unpaid invoice with the same total", () => {
    expect(stripeTwinFinalizeDecision(base)).toEqual({ finalize: true, reason: "ok" });
  });

  it("leaves a twin that is already open alone", () => {
    expect(stripeTwinFinalizeDecision({ ...base, twinStatus: "open" })).toEqual({ finalize: false, reason: "not_draft" });
  });

  it("does not finalize while the invoice here is still a draft (its mark failed)", () => {
    expect(stripeTwinFinalizeDecision({ ...base, localStatus: "draft" })).toEqual({ finalize: false, reason: "not_sent" });
  });

  it("does not finalize for an invoice with money on it", () => {
    expect(stripeTwinFinalizeDecision({ ...base, localStatus: "sent", localAmountPaid: 2_000 })).toEqual({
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

describe("stripeTwinTotalsAgree", () => {
  it("agrees only on the same whole number of cents", () => {
    expect(stripeTwinTotalsAgree(10_000, 10_000)).toBe(true);
    expect(stripeTwinTotalsAgree(10_000, 10_300)).toBe(false);
    expect(stripeTwinTotalsAgree(null, 0)).toBe(false);
    expect(stripeTwinTotalsAgree(undefined, undefined)).toBe(false);
    expect(stripeTwinTotalsAgree(Number.NaN, Number.NaN)).toBe(false);
  });
});
