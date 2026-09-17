import { describe, expect, it } from "vitest";
import { quoteDeleteBlocker } from "@/lib/quote-delete";

/**
 * QT-05. An owner could delete a converted quote with a paid deposit and a job
 * pointing at it. The quote row is the deposit ledger (deposit_paid_cents) and
 * the only route from a job to its lines, totals and deposit credit, so the
 * delete removed the record of the money and cut the job loose.
 */

const draft = { status: "draft", converted_at: null, deposit_paid_cents: 0 };

describe("quoteDeleteBlocker", () => {
  it("lets a draft with nothing attached be deleted", () => {
    expect(quoteDeleteBlocker(draft)).toBeNull();
    expect(quoteDeleteBlocker({ ...draft, jobs: 0, depositInvoices: 0, depositHoldsInFlight: 0 })).toBeNull();
    // Status alone never blocks: an approved or sent quote with nothing attached can go.
    expect(quoteDeleteBlocker({ ...draft, status: "approved", jobs: 0, depositInvoices: 0, depositHoldsInFlight: 0 })).toBeNull();
  });

  it("refuses a quote with a deposit paid", () => {
    expect(quoteDeleteBlocker({ ...draft, deposit_paid_cents: 5000 })?.code).toBe("has_deposit");
    // A refund that overshot still leaves ledger history on the row.
    expect(quoteDeleteBlocker({ ...draft, deposit_paid_cents: -100 })?.code).toBe("has_deposit");
  });

  it("refuses a converted quote, by status or by converted_at", () => {
    expect(quoteDeleteBlocker({ ...draft, status: "converted" })?.code).toBe("has_job");
    expect(quoteDeleteBlocker({ ...draft, status: "approved", converted_at: "2026-09-01T12:00:00Z" })?.code).toBe("has_job");
  });

  it("refuses a quote a job points at, even when it was never marked converted", () => {
    expect(quoteDeleteBlocker({ ...draft, status: "approved", jobs: 1 })?.code).toBe("has_job");
  });

  it("refuses a quote with a deposit invoice or a deposit still clearing", () => {
    expect(quoteDeleteBlocker({ ...draft, depositInvoices: 1 })?.code).toBe("has_deposit");
    expect(quoteDeleteBlocker({ ...draft, depositHoldsInFlight: 1 })?.code).toBe("has_deposit");
  });

  it("names the money first when a quote has both a deposit and a job", () => {
    const blocker = quoteDeleteBlocker({ ...draft, status: "converted", deposit_paid_cents: 5000, jobs: 1 });
    expect(blocker?.code).toBe("has_deposit");
    expect(blocker?.message).toMatch(/Archive it instead/);
  });

  it("does not suggest Archive for a converted quote", () => {
    expect(quoteDeleteBlocker({ ...draft, status: "converted" })?.message).not.toMatch(/Archive/);
  });

  it("counts that were not taken do not block (a first pass only)", () => {
    expect(quoteDeleteBlocker({ ...draft, jobs: undefined, depositInvoices: undefined, depositHoldsInFlight: undefined })).toBeNull();
  });
});
