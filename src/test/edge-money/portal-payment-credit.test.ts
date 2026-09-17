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
  const invoice680 = { amount_due: 68000, amount_paid: 0, status: "sent" };

  it("credits the base amount and marks a fully paid invoice paid", () => {
    const d = decidePortalCredit({
      intentStatus: "succeeded",
      intentSource: "client_portal",
      baseAmountCents: 68000,
      invoice: invoice680,
      alreadyBooked: false,
    });
    expect(d).toMatchObject({ kind: "credit", creditCents: 68000, newPaidCents: 68000, fullyPaid: true, status: "paid" });
  });

  it("ADDS to an earlier partial payment instead of overwriting it", () => {
    // $680 invoice, $200 taken in the office, $480 paid off in the portal.
    // The books must say $680 paid -- not $480, which is what an assignment
    // produced and what marked the invoice paid with $200 missing.
    const d = decidePortalCredit({
      intentStatus: "succeeded",
      intentSource: "client_portal",
      baseAmountCents: 48000,
      invoice: { amount_due: 68000, amount_paid: 20000, status: "partial" },
      alreadyBooked: false,
    });
    expect(d).toMatchObject({ kind: "credit", creditCents: 48000, newPaidCents: 68000, fullyPaid: true, status: "paid" });
  });

  it("leaves a still-open invoice partial", () => {
    const d = decidePortalCredit({
      intentStatus: "succeeded",
      intentSource: "client_portal",
      baseAmountCents: 20000,
      invoice: invoice680,
      alreadyBooked: false,
    });
    expect(d).toMatchObject({ kind: "credit", newPaidCents: 20000, fullyPaid: false, status: "partial" });
  });

  it("does nothing when this intent is already in the ledger", () => {
    expect(
      decidePortalCredit({ intentStatus: "succeeded", intentSource: "client_portal", baseAmountCents: 68000, invoice: invoice680, alreadyBooked: true }),
    ).toEqual({ kind: "already_recorded" });
  });

  // IP-02. The webhook credits the same intent. When it got there first the
  // invoice already carries this intent, and a portal credit on top of it is a
  // double credit. The ordering rule both writers keep lives in intent-credit.ts.
  it("does nothing when the invoice already carries this intent (the webhook credited it first)", () => {
    const d = decidePortalCredit({
      intentStatus: "succeeded",
      intentSource: "client_portal",
      intentId: "pi_portal",
      baseAmountCents: 68000,
      invoice: { amount_due: 68000, amount_paid: 68000, status: "paid", stripe_payment_intent_id: "pi_portal" },
      alreadyBooked: false,
    });
    expect(d).toEqual({ kind: "already_recorded" });
  });

  it("does not hold a payment the invoice already carries, even after the invoice was voided", () => {
    expect(
      decidePortalCredit({
        intentStatus: "succeeded",
        intentSource: "client_portal",
        intentId: "pi_portal",
        baseAmountCents: 6000,
        invoice: { amount_due: 6000, amount_paid: 6000, status: "void", stripe_payment_intent_id: "pi_portal" },
        alreadyBooked: false,
      }),
    ).toEqual({ kind: "already_recorded" });
  });

  it("a credit carries the invoice patch with the stamp, the compare-and-set values and the ledger row", () => {
    const d = decidePortalCredit({
      intentStatus: "succeeded",
      intentSource: "client_portal",
      intentId: "pi_portal",
      surchargeCents: 1400,
      nowIso: "2026-09-16T12:00:00.000Z",
      baseAmountCents: 48000,
      invoice: { amount_due: 68000, amount_paid: 20000, status: "partial", stripe_payment_intent_id: "pi_office" },
      alreadyBooked: false,
    });
    expect(d).toMatchObject({
      kind: "credit",
      creditCents: 48000,
      newPaidCents: 68000,
      casFrom: { amount_due: 68000, amount_paid: 20000, stripe_payment_intent_id: "pi_office" },
      invoicePatch: {
        status: "paid",
        amount_due: 68000,
        amount_paid: 68000,
        paid_at: "2026-09-16T12:00:00.000Z",
        stripe_payment_intent_id: "pi_portal",
      },
      ledger: { amount_cents: 49400, net_cents: 48000, fee_cents: 1400, stripe_payment_intent_id: "pi_portal" },
    });
  });

  it("refuses to credit when the ledger guard could not be read -- 503, not a second credit", () => {
    // null is "the read failed", and the old code read it as "not booked yet".
    const d = decidePortalCredit({
      intentStatus: "succeeded",
      intentSource: "client_portal",
      baseAmountCents: 68000,
      invoice: invoice680,
      alreadyBooked: null,
    });
    expect(d).toEqual({ kind: "guard_unreadable", httpStatus: 503 });
  });

  it("credits nothing for an intent that has not succeeded", () => {
    for (const status of ["requires_payment_method", "processing", "canceled", "requires_action"]) {
      expect(
        decidePortalCredit({ intentStatus: status, intentSource: "client_portal", baseAmountCents: 68000, invoice: invoice680, alreadyBooked: false }),
      ).toEqual({ kind: "not_succeeded", intentStatus: status });
    }
  });

  it("falls back to the invoice's face value only when the intent carries no base amount", () => {
    for (const missing of [null, 0, -5, Number.NaN]) {
      const d = decidePortalCredit({
        intentStatus: "succeeded",
        intentSource: "client_portal",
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
      intentSource: "client_portal",
      baseAmountCents: 68000,
      invoice: invoice680,
      alreadyBooked: false,
    });
    expect(d).toMatchObject({ kind: "credit", creditCents: 68000 });
  });

  it("treats null running totals as zero rather than NaN", () => {
    const d = decidePortalCredit({
      intentStatus: "succeeded",
      intentSource: "client_portal",
      baseAmountCents: 1500,
      invoice: { amount_due: null, amount_paid: null, status: "sent" },
      alreadyBooked: false,
    });
    expect(d).toMatchObject({ kind: "credit", creditCents: 1500, newPaidCents: 1500, fullyPaid: true });
  });

  // IP-01. A voided invoice opened from an old link was offered a pay form, and
  // this decision never read status: the card was credited and the VOID invoice
  // was written back as "paid". Applicability is decided in
  // _shared/invoice-payable.ts; these pin that this decision asks it.
  describe("an invoice that is not open for payment", () => {
    const succeeded = (invoice: { amount_due: number | null; amount_paid: number | null; status: string | null }, intentSource: string | null = "client_portal") =>
      decidePortalCredit({
        intentStatus: "succeeded",
        intentSource,
        baseAmountCents: 6000,
        invoice,
        alreadyBooked: false,
      });

    it("holds a portal payment against a void invoice instead of marking it paid", () => {
      expect(succeeded({ amount_due: 6000, amount_paid: 0, status: "void" })).toEqual({
        kind: "hold",
        invoiceStatus: "void",
        origin: "customer portal",
        heldCents: 6000,
      });
    });

    it("holds a portal payment against a draft", () => {
      expect(succeeded({ amount_due: 6000, amount_paid: 0, status: "draft" })).toEqual({
        kind: "hold",
        invoiceStatus: "draft",
        origin: "customer portal",
        heldCents: 6000,
      });
    });

    it("holds the base amount, not the invoice face value, when the intent carried one", () => {
      expect(succeeded({ amount_due: 10000, amount_paid: 0, status: "void" })).toMatchObject({ kind: "hold", heldCents: 6000 });
    });

    it("still credits written-off and refunded invoices: money that settled lands", () => {
      expect(succeeded({ amount_due: 6000, amount_paid: 0, status: "bad_debt" })).toMatchObject({ kind: "credit", status: "paid" });
      expect(succeeded({ amount_due: 6000, amount_paid: 0, status: "refunded" })).toMatchObject({ kind: "credit", status: "paid" });
    });

    it("credits an invoice already paid, as before (the second writer and autopay find it that way)", () => {
      expect(succeeded({ amount_due: 6000, amount_paid: 6000, status: "paid" })).toMatchObject({ kind: "credit", newPaidCents: 12000 });
    });

    it("credits a draft for an intent with no portal source (an office charge)", () => {
      expect(succeeded({ amount_due: 6000, amount_paid: 0, status: "draft" }, null)).toMatchObject({ kind: "credit" });
    });

    it("holds when status never reached the decision, rather than crediting blind", () => {
      expect(succeeded({ amount_due: 6000, amount_paid: 0, status: null })).toMatchObject({ kind: "hold" });
    });

    it("never lets a hold outrank the ledger guard", () => {
      const voided = { amount_due: 6000, amount_paid: 0, status: "void" };
      const base = { intentSource: "client_portal", baseAmountCents: 6000, invoice: voided };
      expect(decidePortalCredit({ ...base, intentStatus: "succeeded", alreadyBooked: null })).toEqual({
        kind: "guard_unreadable",
        httpStatus: 503,
      });
      expect(decidePortalCredit({ ...base, intentStatus: "succeeded", alreadyBooked: true })).toEqual({ kind: "already_recorded" });
      expect(decidePortalCredit({ ...base, intentStatus: "processing", alreadyBooked: false })).toEqual({
        kind: "not_succeeded",
        intentStatus: "processing",
      });
    });
  });
});
