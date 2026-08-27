import { describe, expect, it } from "vitest";
import {
  judgeDepositCapture,
  overCaptureNote,
  reconcileDepositPaid,
  REFUND_INVOICE_STATUSES,
} from "../../../supabase/functions/_shared/deposit-reconciliation";

/**
 * THE TWO DEPOSIT DECISIONS, RUN AGAINST THE REAL MODULE.
 *
 * This imports supabase/functions/_shared/deposit-reconciliation.ts itself — the
 * same file the three edge functions import — for the reason
 * scripts/money-guards-wired.mjs exists: the two Deno test files under
 * supabase/functions/ assert against COPIES of the money math declared inside
 * the test file, and neither has ever been executed by any runner. A guard that
 * tests a copy proves nothing about the handler.
 *
 * What is pinned here is exactly the behaviour that was wrong in production:
 *
 *   * `max(ledger, invoices)` outvoting a refund (S2). MEASURED on the volume
 *     tenant, quote #900101: deposit invoice at amount_paid 0 / status refunded,
 *     ledger 10000, and all three deposit routes answered
 *     `409 deposit_already_paid`.
 *   * a capture credited with no re-check of what was still outstanding (S4).
 */

describe("reconcileDepositPaid — the refund direction the ledger never moved", () => {
  it("lets a refunded invoice win over a stale ledger (the S2 repro, in figures)", () => {
    const r = reconcileDepositPaid(10000, [{ amount_paid: 0, status: "refunded" }]);
    expect(r.paidCents).toBe(0);
    expect(r.refundSeen).toBe(true);
    expect(r.ledgerAheadCents).toBe(10000);
  });

  it("reports a PARTIAL refund net, rather than dropping the invoice or keeping the ledger", () => {
    const r = reconcileDepositPaid(10000, [{ amount_paid: 6000, status: "partially_refunded" }]);
    expect(r.paidCents).toBe(6000);
    expect(r.refundSeen).toBe(true);
  });

  it("KEEPS max() when the ledger leads and nothing was refunded — the lost-credit case max() exists for", () => {
    // The description matcher could not see the deposit invoice, or the invoice
    // insert failed after the ledger was credited. Charging again here would
    // take a paid deposit twice.
    const r = reconcileDepositPaid(10000, []);
    expect(r.paidCents).toBe(10000);
    expect(r.refundSeen).toBe(false);
  });

  it("KEEPS max() when the INVOICES lead and nothing was refunded — the lost ledger credit", () => {
    const r = reconcileDepositPaid(0, [{ amount_paid: 10000, status: "paid" }]);
    expect(r.paidCents).toBe(10000);
    expect(r.ledgerAheadCents).toBe(0);
  });

  it("sums several deposit invoices, and one refund among them switches the whole quote to the invoice total", () => {
    const r = reconcileDepositPaid(10000, [
      { amount_paid: 4000, status: "paid" },
      { amount_paid: 0, status: "refunded" },
    ]);
    expect(r.invoicePaidCents).toBe(4000);
    expect(r.paidCents).toBe(4000);
  });

  it("treats a missing status as 'not a refund' — an absent field must never look like money coming back", () => {
    expect(reconcileDepositPaid(10000, [{ amount_paid: 0 }]).paidCents).toBe(10000);
    expect(reconcileDepositPaid(10000, [{ amount_paid: 0, status: null }]).paidCents).toBe(10000);
  });

  it("only `refunded` and `partially_refunded` count — void and bad_debt are not refunds", () => {
    // Both ARE members of invoice_status (verified live), and neither means the
    // customer got money back. Treating them as refunds would let a written-off
    // invoice reopen a paid deposit for collection.
    expect(REFUND_INVOICE_STATUSES).toEqual(["refunded", "partially_refunded"]);
    for (const status of ["void", "bad_debt", "paid", "partial", "sent", "draft"]) {
      expect(reconcileDepositPaid(10000, [{ amount_paid: 0, status }]).refundSeen).toBe(false);
    }
  });

  it("never returns a negative ledger, whatever PostgREST hands it", () => {
    expect(reconcileDepositPaid(null, []).paidCents).toBe(0);
    expect(reconcileDepositPaid("nonsense", []).paidCents).toBe(0);
    expect(reconcileDepositPaid(-500, []).ledgerPaidCents).toBe(0);
  });
});

describe("judgeDepositCapture — the authorisation/capture window", () => {
  it("passes a first capture of the full deposit", () => {
    const v = judgeDepositCapture({
      requiredCents: 10000,
      alreadyPaidCents: 0,
      heldCents: 0,
      capturedCents: 10000,
    });
    expect(v).toEqual({ outstandingCents: 10000, excessCents: 0, overCaptured: false });
  });

  it("flags the SECOND of two intents minted from two page loads — the S4 repro", () => {
    // The homeowner opened the deposit page twice. Intent A settled first and is
    // in alreadyPaidCents; intent B is this capture, and the quote owes nothing.
    const v = judgeDepositCapture({
      requiredCents: 10000,
      alreadyPaidCents: 10000,
      heldCents: 0,
      capturedCents: 10000,
    });
    expect(v.outstandingCents).toBe(0);
    expect(v.excessCents).toBe(10000);
    expect(v.overCaptured).toBe(true);
  });

  it("counts an unrelated in-flight payment against what was outstanding", () => {
    const v = judgeDepositCapture({
      requiredCents: 10000,
      alreadyPaidCents: 2000,
      heldCents: 5000,
      capturedCents: 6000,
    });
    expect(v.outstandingCents).toBe(3000);
    expect(v.excessCents).toBe(3000);
  });

  it("does not flag a capture SMALLER than the remainder", () => {
    const v = judgeDepositCapture({
      requiredCents: 10000,
      alreadyPaidCents: 4000,
      heldCents: 0,
      capturedCents: 3000,
    });
    expect(v.overCaptured).toBe(false);
    expect(v.outstandingCents).toBe(6000);
  });

  it("names the money in the note it writes onto the invoice", () => {
    const v = judgeDepositCapture({
      requiredCents: 10000,
      alreadyPaidCents: 10000,
      heldCents: 0,
      capturedCents: 10000,
    });
    const note = overCaptureNote(v, 10000);
    expect(note).toContain("OVER-COLLECTED DEPOSIT");
    expect(note).toContain("$100.00 was captured");
    expect(note).toContain("$0.00 was still outstanding");
    expect(note).toContain("$100.00 has been credited");
  });
});
