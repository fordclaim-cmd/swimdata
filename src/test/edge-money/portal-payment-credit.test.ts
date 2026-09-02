import { describe, expect, it } from "vitest";
import { decidePortalCredit } from "../../../supabase/functions/_shared/portal-payment-credit";

/**
 * confirm_payment credits a homeowner's card payment to an invoice AFTER the
 * card has been charged. Two regressions documented inline in
 * client-portal/index.ts had no guard in any runner until this file: a partial
 * payment erased because amount_paid was overwritten, and a double credit off a
 * page refresh when the ledger guard's read failed. Each case here is one of
 * those, or one adjacent to them.
 */
describe("portal payment credit decision", () => {
  const invoice680 = { amount_due: 68000, amount_paid: 0 };

  it("credits the base amount and marks a fully paid invoice paid", () => {
    const d = decidePortalCredit({
      intentStatus: "succeeded",
      baseAmountCents: 68000,
      invoice: invoice680,
      alreadyBooked: false,
    });
    expect(d).toEqual({ kind: "credit", creditCents: 68000, newPaidCents: 68000, fullyPaid: true, status: "paid" });
  });

  it("ADDS to an earlier partial payment instead of overwriting it", () => {
    // $680 invoice, $200 taken in the office, $480 paid off in the portal.
    // The books must say $680 paid -- not $480, which is what an assignment
    // produced and what marked the invoice paid with $200 missing.
    const d = decidePortalCredit({
      intentStatus: "succeeded",
      baseAmountCents: 48000,
      invoice: { amount_due: 68000, amount_paid: 20000 },
      alreadyBooked: false,
    });
    expect(d).toMatchObject({ kind: "credit", creditCents: 48000, newPaidCents: 68000, fullyPaid: true, status: "paid" });
  });

  it("leaves a still-open invoice partial", () => {
    const d = decidePortalCredit({
      intentStatus: "succeeded",
      baseAmountCents: 20000,
      invoice: invoice680,
      alreadyBooked: false,
    });
    expect(d).toMatchObject({ kind: "credit", newPaidCents: 20000, fullyPaid: false, status: "partial" });
  });

  it("does nothing when this intent is already in the ledger", () => {
    expect(
      decidePortalCredit({ intentStatus: "succeeded", baseAmountCents: 68000, invoice: invoice680, alreadyBooked: true }),
    ).toEqual({ kind: "already_recorded" });
  });

  it("refuses to credit when the ledger guard could not be read -- 503, not a second credit", () => {
    // null is "the read failed", and the old code read it as "not booked yet".
    const d = decidePortalCredit({
      intentStatus: "succeeded",
      baseAmountCents: 68000,
      invoice: invoice680,
      alreadyBooked: null,
    });
    expect(d).toEqual({ kind: "guard_unreadable", httpStatus: 503 });
  });

  it("credits nothing for an intent that has not succeeded", () => {
    for (const status of ["requires_payment_method", "processing", "canceled", "requires_action"]) {
      expect(
        decidePortalCredit({ intentStatus: status, baseAmountCents: 68000, invoice: invoice680, alreadyBooked: false }),
      ).toEqual({ kind: "not_succeeded", intentStatus: status });
    }
  });

  it("falls back to the invoice's face value only when the intent carries no base amount", () => {
    for (const missing of [null, 0, -5, Number.NaN]) {
      const d = decidePortalCredit({
        intentStatus: "succeeded",
        baseAmountCents: missing,
        invoice: invoice680,
        alreadyBooked: false,
      });
      expect(d).toMatchObject({ kind: "credit", creditCents: 68000, fullyPaid: true });
    }
  });

  it("never credits the surcharge: the base is what is booked, whatever the charge total was", () => {
    // A 3% surcharge on $680 makes the charge $700.40; the invoice gets $680.
    const d = decidePortalCredit({
      intentStatus: "succeeded",
      baseAmountCents: 68000,
      invoice: invoice680,
      alreadyBooked: false,
    });
    expect(d).toMatchObject({ kind: "credit", creditCents: 68000 });
  });

  it("treats null running totals as zero rather than NaN", () => {
    const d = decidePortalCredit({
      intentStatus: "succeeded",
      baseAmountCents: 1500,
      invoice: { amount_due: null, amount_paid: null },
      alreadyBooked: false,
    });
    expect(d).toMatchObject({ kind: "credit", creditCents: 1500, newPaidCents: 1500, fullyPaid: true });
  });
});
