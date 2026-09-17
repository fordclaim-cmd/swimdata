import { describe, expect, it } from "vitest";
import { decideIntentCredit, intentLedgerRow } from "../../../supabase/functions/_shared/intent-credit";

/**
 * IP-02. The office's Charge Card (manage-invoices auto_charge) credited the
 * invoice itself and never stamped invoices.stripe_payment_intent_id or wrote a
 * payments row. The webhook's payment_intent.succeeded then saw an unstamped
 * invoice and credited the same PaymentIntent a second time: a $680 invoice
 * with $200 paid and $480 charged ended at $1,160 paid.
 *
 * Every writer of an invoice-bound PaymentIntent now asks decideIntentCredit,
 * and spreads the invoicePatch it RETURNS into its UPDATE. So the cases below
 * that feed one writer's result into the next writer's decision are the real
 * hand-off, not a stamp built by hand in the test.
 */
const NOW = "2026-09-16T12:00:00.000Z";
const LATER = "2026-09-16T12:00:05.000Z";

describe("decideIntentCredit", () => {
  it("autopay's own patch makes the webhook stop (the IP-02 double credit)", () => {
    // $680 invoice, $200 taken in the office, $480 charged by Charge Card.
    const before = { amount_due: 68000, amount_paid: 20000, stripe_payment_intent_id: null };
    const autopay = decideIntentCredit({
      intentId: "pi_autopay",
      baseCents: 48000,
      surchargeCents: 0,
      surchargeOnInvoice: true,
      nowIso: NOW,
      invoice: before,
      ledgerBooked: false,
    });
    expect(autopay.kind).toBe("credit");
    if (autopay.kind !== "credit") return;
    const after = { ...before, ...autopay.invoicePatch };
    expect(after.amount_paid).toBe(68000);

    // The webhook arrives before auto_charge's payments insert has landed.
    const webhookEarly = decideIntentCredit({
      intentId: "pi_autopay",
      baseCents: 48000,
      surchargeCents: 0,
      surchargeOnInvoice: true,
      nowIso: LATER,
      invoice: after,
      ledgerBooked: false,
    });
    expect(webhookEarly).toMatchObject({ kind: "already_recorded", writeLedgerRow: true });
    expect(webhookEarly).not.toHaveProperty("invoicePatch");
    // Nothing more is added: before this fix the webhook made it 116000.
    expect(after.amount_paid).toBe(68000);

    // And after it has landed.
    expect(
      decideIntentCredit({
        intentId: "pi_autopay",
        baseCents: 48000,
        surchargeCents: 0,
        surchargeOnInvoice: true,
        nowIso: LATER,
        invoice: after,
        ledgerBooked: true,
      }),
    ).toEqual({ kind: "already_recorded", writeLedgerRow: false });
  });

  it("invoicePatch always carries stripe_payment_intent_id = intentId, and paid_at is nowIso only when fully paid", () => {
    const full = decideIntentCredit({
      intentId: "pi_full",
      baseCents: 68000,
      surchargeCents: 0,
      surchargeOnInvoice: false,
      nowIso: NOW,
      invoice: { amount_due: 68000, amount_paid: 0, stripe_payment_intent_id: "pi_older" },
      ledgerBooked: false,
    });
    expect(full).toMatchObject({
      kind: "credit",
      fullyPaid: true,
      invoicePatch: { status: "paid", amount_paid: 68000, amount_due: 68000, paid_at: NOW, stripe_payment_intent_id: "pi_full" },
    });

    const part = decideIntentCredit({
      intentId: "pi_part",
      baseCents: 20000,
      surchargeCents: 0,
      surchargeOnInvoice: false,
      nowIso: NOW,
      invoice: { amount_due: 68000, amount_paid: 0, stripe_payment_intent_id: null },
      ledgerBooked: false,
    });
    expect(part).toMatchObject({
      kind: "credit",
      fullyPaid: false,
      invoicePatch: { status: "partial", amount_paid: 20000, paid_at: null, stripe_payment_intent_id: "pi_part" },
    });
  });

  it("a ledger row present with the stamp absent is already_recorded, with no row to write", () => {
    // This depends on THE INVARIANT in intent-credit.ts: no writer inserts a
    // payments row for an invoice intent before its own invoice credit has
    // landed. If one did, this answer would strand an uncredited payment.
    expect(
      decideIntentCredit({
        intentId: "pi_x",
        baseCents: 5000,
        surchargeCents: 0,
        surchargeOnInvoice: false,
        nowIso: NOW,
        invoice: { amount_due: 5000, amount_paid: 5000, stripe_payment_intent_id: null },
        ledgerBooked: true,
      }),
    ).toEqual({ kind: "already_recorded", writeLedgerRow: false });
  });

  it("a late retry whose stamp a later payment overwrote is still already_recorded when the ledger holds the intent", () => {
    expect(
      decideIntentCredit({
        intentId: "pi_first",
        baseCents: 20000,
        surchargeCents: 0,
        surchargeOnInvoice: false,
        nowIso: NOW,
        invoice: { amount_due: 68000, amount_paid: 68000, stripe_payment_intent_id: "pi_second" },
        ledgerBooked: true,
      }),
    ).toEqual({ kind: "already_recorded", writeLedgerRow: false });
  });

  it("a ledger read that failed is guard_unreadable, never a credit", () => {
    expect(
      decideIntentCredit({
        intentId: "pi_x",
        baseCents: 5000,
        surchargeCents: 0,
        surchargeOnInvoice: false,
        nowIso: NOW,
        invoice: { amount_due: 5000, amount_paid: 0, stripe_payment_intent_id: null },
        ledgerBooked: null,
      }),
    ).toEqual({ kind: "guard_unreadable" });
  });

  it("stamp matches but no ledger row: already_recorded, and the row to repair it", () => {
    expect(
      decideIntentCredit({
        intentId: "pi_x",
        baseCents: 48000,
        surchargeCents: 1400,
        surchargeOnInvoice: false,
        nowIso: NOW,
        invoice: { amount_due: 68000, amount_paid: 68000, stripe_payment_intent_id: "pi_x" },
        ledgerBooked: false,
      }),
    ).toEqual({
      kind: "already_recorded",
      writeLedgerRow: true,
      ledger: { amount_cents: 49400, net_cents: 48000, fee_cents: 1400, stripe_payment_intent_id: "pi_x" },
    });
  });

  it("a surcharge booked on the invoice raises amount_due and amount_paid by the fee", () => {
    const d = decideIntentCredit({
      intentId: "pi_fee",
      baseCents: 48000,
      surchargeCents: 1400,
      surchargeOnInvoice: true,
      nowIso: NOW,
      invoice: { amount_due: 68000, amount_paid: 20000, stripe_payment_intent_id: null },
      ledgerBooked: false,
    });
    expect(d).toMatchObject({
      kind: "credit",
      creditCents: 48000,
      feeLineCents: 1400,
      fullyPaid: true,
      invoicePatch: { status: "paid", amount_due: 69400, amount_paid: 69400 },
      ledger: { amount_cents: 49400, net_cents: 48000, fee_cents: 1400, stripe_payment_intent_id: "pi_fee" },
    });
  });

  it("a portal-style credit adds only the base and leaves amount_due alone", () => {
    const d = decideIntentCredit({
      intentId: "pi_portal",
      baseCents: 48000,
      surchargeCents: 1400,
      surchargeOnInvoice: false,
      nowIso: NOW,
      invoice: { amount_due: 68000, amount_paid: 20000, stripe_payment_intent_id: null },
      ledgerBooked: false,
    });
    expect(d).toMatchObject({
      kind: "credit",
      creditCents: 48000,
      feeLineCents: 0,
      invoicePatch: { amount_due: 68000, amount_paid: 68000, status: "paid" },
      ledger: { amount_cents: 49400, net_cents: 48000, fee_cents: 1400 },
    });
  });

  it("an ACH partial stays partial with paid_at null", () => {
    const d = decideIntentCredit({
      intentId: "pi_ach",
      baseCents: 10000,
      surchargeCents: 0,
      surchargeOnInvoice: true,
      nowIso: NOW,
      invoice: { amount_due: 68000, amount_paid: 20000, stripe_payment_intent_id: null },
      ledgerBooked: false,
    });
    expect(d).toMatchObject({
      kind: "credit",
      fullyPaid: false,
      feeLineCents: 0,
      invoicePatch: { status: "partial", amount_due: 68000, amount_paid: 30000, paid_at: null },
    });
  });

  it("casFrom echoes the totals and the stamp that were read", () => {
    const d = decideIntentCredit({
      intentId: "pi_new",
      baseCents: 1000,
      surchargeCents: 0,
      surchargeOnInvoice: false,
      nowIso: NOW,
      invoice: { amount_due: 5000, amount_paid: 2000, stripe_payment_intent_id: "pi_old" },
      ledgerBooked: false,
    });
    expect(d).toMatchObject({
      kind: "credit",
      casFrom: { amount_due: 5000, amount_paid: 2000, stripe_payment_intent_id: "pi_old" },
    });
  });

  it("treats null totals as zero and never produces fractional cents", () => {
    const d = decideIntentCredit({
      intentId: "pi_n",
      baseCents: 1500.4,
      surchargeCents: 0,
      surchargeOnInvoice: false,
      nowIso: NOW,
      invoice: { amount_due: null, amount_paid: null, stripe_payment_intent_id: null },
      ledgerBooked: false,
    });
    expect(d).toMatchObject({
      kind: "credit",
      creditCents: 1500,
      casFrom: { amount_due: 0, amount_paid: 0, stripe_payment_intent_id: null },
      invoicePatch: { amount_due: 0, amount_paid: 1500, status: "paid" },
    });
  });
});

describe("intentLedgerRow", () => {
  it("books the gross charge, the base as net and the surcharge as fee", () => {
    expect(intentLedgerRow({ intentId: "pi_1", baseCents: 48000, surchargeCents: 1400 })).toEqual({
      amount_cents: 49400,
      net_cents: 48000,
      fee_cents: 1400,
      stripe_payment_intent_id: "pi_1",
    });
  });
});
