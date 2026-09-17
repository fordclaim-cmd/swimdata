import { describe, expect, it } from "vitest";
import { jobPrefillDepositCreditCents } from "@/lib/job-invoice-money";
import {
  depositBilledOnJobInvoice,
  officeDepositRefusal,
  officeJobInvoicedRefusal,
  portalDepositPanel,
  portalQuoteDepositStanding,
} from "../../../supabase/functions/_shared/quote-deposit-open";

/**
 * WHICH QUOTES A DEPOSIT MAY STILL BE TAKEN ON (QT-02).
 *
 * The portal asked Stripe for a deposit intent whenever a deposit was
 * outstanding, whatever the quote's status, and collect-deposit never read the
 * status at all. So a homeowner who had declined a quote was shown "Deposit due"
 * with a live pay form, and the office's Collect D. recorded a paid deposit
 * against a declined or archived quote.
 *
 * The decision, recorded in supabase/functions/_shared/quote-deposit-open.ts:
 *   - portal: payable only while the quote is sent, viewed or approved. A draft
 *     is hidden. Converted is closed, because a deposit paid after the job's
 *     invoice exists is credited by no invoice.
 *   - office: declined and expired (archived) are refused, with the way back
 *     (Mark as Approved) in the message. Draft and converted stay collectable.
 *   - both: once a job made from the quote has an invoice that is not void, no
 *     deposit is taken at all. A deposit is credited only by an invoice created
 *     after it, so one taken then reduces nothing and the homeowner pays twice.
 */

const QUOTE_STATUS_ENUM = ["draft", "sent", "viewed", "approved", "declined", "expired", "converted"] as const;

describe("portalQuoteDepositStanding: whether the homeowner may pay a deposit", () => {
  it("maps every quote_status value, plus none and an unknown one", () => {
    const kinds = Object.fromEntries(
      [...QUOTE_STATUS_ENUM, null, undefined, "", "archived"].map((s) => [String(s), portalQuoteDepositStanding(s).kind]),
    );
    expect(kinds).toEqual({
      draft: "hidden",
      sent: "open",
      viewed: "open",
      approved: "open",
      declined: "closed",
      expired: "closed",
      converted: "closed",
      null: "closed",
      undefined: "closed",
      "": "closed",
      archived: "closed",
    });
  });

  it("names the status it closed on, so the page can say why", () => {
    expect(portalQuoteDepositStanding("declined")).toEqual({ kind: "closed", status: "declined" });
    expect(portalQuoteDepositStanding("converted")).toEqual({ kind: "closed", status: "converted" });
    expect(portalQuoteDepositStanding(null)).toEqual({ kind: "closed", status: "unknown" });
  });
});

describe("officeDepositRefusal: whether the office may take a deposit", () => {
  it("allows draft, sent, viewed, approved and converted", () => {
    for (const s of ["draft", "sent", "viewed", "approved", "converted"]) expect(officeDepositRefusal(s), s).toBeNull();
  });

  it("refuses a declined quote and says how to go ahead", () => {
    const r = officeDepositRefusal("declined");
    expect(r).toMatchObject({ code: "quote_not_collectable", quote_status: "declined" });
    expect(r?.error).toMatch(/declined/);
    expect(r?.error).toMatch(/mark it Approved/i);
  });

  it("refuses an expired quote, which the office calls archived", () => {
    const r = officeDepositRefusal("expired");
    expect(r).toMatchObject({ code: "quote_not_collectable", quote_status: "expired" });
    expect(r?.error).toMatch(/archived/);
    expect(r?.error).toMatch(/Approved/);
  });

  it("refuses a status it cannot read, and says nothing was taken", () => {
    for (const s of [null, undefined, "", "archived"]) {
      const r = officeDepositRefusal(s);
      expect(r, String(s)).toMatchObject({ code: "quote_not_collectable" });
      expect(r?.error).toMatch(/no deposit was taken/);
    }
    expect(officeDepositRefusal(null)?.quote_status).toBe("unknown");
  });

  it("the two sides differ only where the decision says: converted and draft", () => {
    for (const s of QUOTE_STATUS_ENUM) {
      const portalOpen = portalQuoteDepositStanding(s).kind === "open";
      const officeOpen = officeDepositRefusal(s) === null;
      if (s === "converted" || s === "draft") expect([portalOpen, officeOpen], s).toEqual([false, true]);
      else expect(portalOpen, s).toBe(officeOpen);
    }
  });
});

describe("portalDepositPanel: what the quote page's deposit panel shows", () => {
  const panel = (over: Partial<Parameters<typeof portalDepositPanel>[0]>) =>
    portalDepositPanel({ requiredCents: 10000, paidCents: 0, inFlightCents: 0, remainingCents: 10000, status: "sent", ...over });

  it("shows nothing about a deposit on a quote that asks for none", () => {
    expect(panel({ requiredCents: 0, remainingCents: 0 })).toBe("none");
    expect(panel({ requiredCents: 0, remainingCents: 0, status: "declined" })).toBe("none");
  });

  it("offers payment on an open quote with a deposit outstanding", () => {
    for (const status of ["sent", "viewed", "approved"]) expect(panel({ status }), status).toBe("pay");
    expect(panel({ paidCents: 4000, remainingCents: 6000 })).toBe("pay");
  });

  it("closes a declined, expired, converted, draft or unreadable quote with a deposit outstanding", () => {
    for (const status of ["declined", "expired", "converted", "draft", null]) expect(panel({ status }), String(status)).toBe("closed");
  });

  it("thanks the homeowner for a deposit that was paid, whatever became of the quote since", () => {
    expect(panel({ paidCents: 10000, remainingCents: 0 })).toBe("received");
    expect(panel({ paidCents: 10000, remainingCents: 0, status: "declined" })).toBe("received");
    expect(panel({ paidCents: 10000, remainingCents: 0, status: "converted" })).toBe("received");
  });

  it("says a deposit is clearing, never that it was received, while a bank payment covers it (IP-07)", () => {
    expect(panel({ inFlightCents: 10000, remainingCents: 0 })).toBe("in_flight");
    expect(panel({ paidCents: 4000, inFlightCents: 6000, remainingCents: 0 })).toBe("in_flight");
    expect(panel({ inFlightCents: 10000, remainingCents: 0, status: "converted" })).toBe("in_flight");
  });
});

describe("depositBilledOnJobInvoice: whether the quote's job has already billed the work", () => {
  it("is not billed while the job has no invoice, or only void ones", () => {
    expect(depositBilledOnJobInvoice([])).toBe(false);
    expect(depositBilledOnJobInvoice(["void"])).toBe(false);
    expect(depositBilledOnJobInvoice(["void", "void"])).toBe(false);
  });

  it("is billed by any live invoice, paid or not, and by one whose status could not be read", () => {
    for (const list of [["draft"], ["sent"], ["partial"], ["paid"], ["refunded"], ["bad_debt"], ["partially_refunded"], ["void", "sent"], [null], [undefined]]) {
      expect(depositBilledOnJobInvoice(list), JSON.stringify(list)).toBe(true);
    }
  });

  it("agrees with Create Invoice about when a quote's deposit has already been billed", () => {
    // jobPrefillDepositCreditCents stops crediting the quote's deposit on a job
    // invoice with no prefilled line once the job has a live invoice. That is the
    // moment a new deposit would be credited by no invoice, so the portal and the
    // office refuse from exactly the same point.
    const lists: Array<Array<string | null>> = [
      [], ["void"], ["void", "void"], ["draft"], ["sent"], ["partial"], ["paid"], ["refunded"], ["bad_debt"],
      ["partially_refunded"], ["void", "sent"], ["void", "paid"], [null],
    ];
    for (const list of lists) {
      const jobInvoices = list.map((status) => ({ status, amount_paid: 0 }));
      const prefillStillCredits = jobPrefillDepositCreditCents({ prefilledLineCount: 0, jobInvoices, quoteDepositPaidCents: 100 }) > 0;
      expect(depositBilledOnJobInvoice(list), JSON.stringify(list)).toBe(!prefillStillCredits);
    }
  });
});

describe("officeJobInvoicedRefusal: what the office is told", () => {
  it("refuses with its own code on every status, and says where to collect instead", () => {
    for (const s of [...QUOTE_STATUS_ENUM, null]) {
      const r = officeJobInvoicedRefusal(s);
      expect(r, String(s)).toMatchObject({ code: "quote_job_invoiced", quote_status: s ?? "unknown" });
      expect(r.error).toMatch(/already been invoiced/);
      expect(r.error).toMatch(/job's invoice/);
    }
  });
});
