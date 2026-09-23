import { describe, expect, it } from "vitest";
import { invoiceWriteOffDecision } from "../../../supabase/functions/_shared/invoice-write-off";

/**
 * WHICH INVOICES MAY BE WRITTEN OFF AS BAD DEBT (IP-41).
 *
 * write_off refused only a void invoice and one with nothing left to pay, so a
 * draft that was never sent to anyone ($86 in the e2e run) was booked as a loss,
 * and so could a fully refunded invoice, whose amount_due survives the refund.
 * A write-off says a real debt will not be collected. Only an invoice the
 * customer was actually asked to pay, and still owes on, is one.
 */

const inv = (status: string | null, amount_due: number | null = 10_000, amount_paid: number | null = 0) => ({
  status,
  amount_due,
  amount_paid,
});

describe("invoiceWriteOffDecision", () => {
  it("a draft that was never sent is refused, with its balance untouched (T-invoices-office-8)", () => {
    expect(invoiceWriteOffDecision(inv("draft", 8_600, 0))).toEqual({
      kind: "refuse",
      code: "not_sent",
      message:
        "This invoice is still a draft and was never sent, so there is no debt to write off. Void or delete it instead.",
    });
  });

  it("a sent, part-paid or part-refunded invoice writes off exactly what is still owed", () => {
    expect(invoiceWriteOffDecision(inv("sent", 9_500, 0))).toEqual({ kind: "write_off", outstandingCents: 9_500 });
    expect(invoiceWriteOffDecision(inv("partial", 10_000, 2_500))).toEqual({ kind: "write_off", outstandingCents: 7_500 });
    expect(invoiceWriteOffDecision(inv("partially_refunded", 10_000, 7_000))).toEqual({
      kind: "write_off",
      outstandingCents: 3_000,
    });
  });

  it("a void invoice is refused", () => {
    expect(invoiceWriteOffDecision(inv("void"))).toEqual({
      kind: "refuse",
      code: "void",
      message: "This invoice was voided, so there is no debt to write off.",
    });
  });

  it("an invoice with nothing left to pay is refused, whether it reads paid or sent", () => {
    for (const status of ["paid", "sent", "partial"]) {
      expect(invoiceWriteOffDecision(inv(status, 5_000, 5_000)), status).toEqual({
        kind: "refuse",
        code: "nothing_owed",
        message: "Nothing to write off — this invoice is fully paid.",
      });
    }
    // A paid row that somehow still shows a balance is not a debt either.
    expect(invoiceWriteOffDecision(inv("paid", 5_000, 1_000))).toMatchObject({ kind: "refuse", code: "nothing_owed" });
  });

  it("a fully refunded invoice is refused: its amount_due survives the refund, but a refund is not a loss", () => {
    expect(invoiceWriteOffDecision(inv("refunded", 10_000, 0))).toEqual({
      kind: "refuse",
      code: "refunded",
      message: "Every payment on this invoice was refunded, so nothing is owed on it to write off.",
    });
  });

  it("a missing or unknown status is refused rather than booked as a loss", () => {
    for (const status of [null, "open", "something_new"]) {
      expect(invoiceWriteOffDecision(inv(status)), String(status)).toEqual({
        kind: "refuse",
        code: "not_writable",
        message: "This invoice can't be written off in its current state.",
      });
    }
  });

  it("an invoice already written off is answered as done", () => {
    expect(invoiceWriteOffDecision(inv("bad_debt"))).toEqual({ kind: "already" });
  });

  it("missing amounts read as zero, so a sent invoice with no total has nothing to write off", () => {
    expect(invoiceWriteOffDecision(inv("sent", null, null))).toMatchObject({ kind: "refuse", code: "nothing_owed" });
    expect(invoiceWriteOffDecision(inv("sent", 4_000, null))).toEqual({ kind: "write_off", outstandingCents: 4_000 });
  });
});
