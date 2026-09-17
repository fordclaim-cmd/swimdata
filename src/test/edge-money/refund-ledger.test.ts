import { describe, expect, it } from "vitest";
import {
  invoiceAfterRefund,
  invoiceShareOfRefund,
  planChargeRefund,
  surchargeOnInvoiceFrom,
  SURCHARGE_LINE_PREFIX,
} from "../../../supabase/functions/_shared/refund-ledger";
import { pickRefundedDepositQuote } from "../../../supabase/functions/_shared/deposit-refund";

/**
 * IP-05. charge.refunded set amount_paid = min(amount_paid, charge.amount -
 * charge.amount_refunded): it recomputed the whole invoice from ONE charge. A
 * $680 invoice paid $200 cash + $480 card, with $100 of the card refunded,
 * ended at $380 paid. $200 of cash was erased.
 *
 * Both refund writers (the webhook and manage-invoices refund_charge) now move
 * payments.refunded_cents up to Stripe's cumulative figure and apply only the
 * DIFFERENCE to the invoice. Whoever moves the ledger applies the invoice delta
 * and the deposit un-credit; the other finds nothing left to record.
 */

const cardRow = (over: Partial<{ id: string; invoice_id: string | null; amount_cents: number; fee_cents: number; refunded_cents: number }> = {}) => ({
  id: "pay-card",
  invoice_id: "inv-680",
  amount_cents: 48000,
  fee_cents: 0,
  refunded_cents: 0,
  ...over,
});

/** Run one writer end to end on in-memory rows: ledger first, then invoice. */
function applyRefund(
  rows: ReturnType<typeof cardRow>[],
  invoice: { amount_due: number; amount_paid: number },
  cumulative: number,
  surchargeOnInvoice = false,
) {
  const plan = planChargeRefund(rows, cumulative);
  if (plan.kind === "already_recorded") return { plan, rows, invoice, appliedBaseCents: 0 };
  let inv = invoice;
  let applied = 0;
  const next = rows.map((r) => ({ ...r }));
  for (const step of plan.steps) {
    const row = next.find((r) => r.id === step.rowId)!;
    row.refunded_cents = step.toCents;
    const after = invoiceAfterRefund(inv, invoiceShareOfRefund(row, step.fromCents, step.toCents, surchargeOnInvoice));
    if (after.kind === "write") {
      inv = { amount_due: after.amount_due, amount_paid: after.amount_paid };
      applied += after.appliedBaseCents;
    }
  }
  return { plan, rows: next, invoice: inv, appliedBaseCents: applied };
}

describe("planChargeRefund + invoiceShareOfRefund + invoiceAfterRefund", () => {
  it("a $100 refund of a $480 card charge on a $680 invoice also paid $200 cash leaves $580 paid, partially_refunded", () => {
    const plan = planChargeRefund([cardRow()], 10000);
    expect(plan).toEqual({
      kind: "apply",
      steps: [{ rowId: "pay-card", invoiceId: "inv-680", fromCents: 0, toCents: 10000 }],
      unallocatedCents: 0,
    });
    const after = invoiceAfterRefund(
      { amount_due: 68000, amount_paid: 68000 },
      invoiceShareOfRefund(cardRow(), 0, 10000, false),
    );
    // The old min() recompute gave 38000.
    expect(after).toEqual({
      kind: "write",
      amount_due: 68000,
      amount_paid: 58000,
      status: "partially_refunded",
      appliedBaseCents: 10000,
    });
  });

  it("two partial refunds (cumulative 5000 then 10000) take exactly 10000 off, and a replayed cumulative 10000 is already_recorded", () => {
    const first = applyRefund([cardRow()], { amount_due: 68000, amount_paid: 68000 }, 5000);
    expect(first.invoice.amount_paid).toBe(63000);
    const second = applyRefund(first.rows, first.invoice, 10000);
    expect(second.invoice.amount_paid).toBe(58000);
    expect(second.rows[0].refunded_cents).toBe(10000);
    const replay = applyRefund(second.rows, second.invoice, 10000);
    expect(replay.plan).toEqual({ kind: "already_recorded" });
    expect(replay.invoice.amount_paid).toBe(58000);
    // A lower cumulative (an older event delivered late) is not a negative refund.
    expect(planChargeRefund(second.rows, 5000)).toEqual({ kind: "already_recorded" });
  });

  it("manage-invoices records first, then charge.refunded arrives: the second writer has no steps, so no invoice delta and no deposit un-credit", () => {
    const office = applyRefund([cardRow()], { amount_due: 68000, amount_paid: 68000 }, 10000);
    expect(office.invoice.amount_paid).toBe(58000);
    const webhook = planChargeRefund(office.rows, 10000);
    expect(webhook).toEqual({ kind: "already_recorded" });
    expect(webhook).not.toHaveProperty("steps");
  });

  it("the mirror: the webhook records first, then refund_charge's target is already in the ledger", () => {
    const webhook = applyRefund([cardRow()], { amount_due: 68000, amount_paid: 68000 }, 10000);
    // refund_charge's target is the refund's charge.amount_refunded, or the row's
    // refunded_cents plus the refund when Stripe did not expand the charge.
    expect(planChargeRefund(webhook.rows, 10000)).toEqual({ kind: "already_recorded" });
  });

  it("a refunded deposit, recorded by the office, decrements its quote exactly once across both writers", () => {
    const description = "Deposit for Quote #990912 (2419B0F6)";
    const quote = { id: "2419b0f6-0000-4000-8000-000000990912", quote_number: 990912, deposit_paid_cents: 15000 };
    const depositRow = cardRow({ id: "pay-dep", invoice_id: "inv-dep", amount_cents: 15000 });

    const office = applyRefund([depositRow], { amount_due: 15000, amount_paid: 15000 }, 15000);
    expect(office.appliedBaseCents).toBe(15000);
    expect(office.invoice).toEqual({ amount_due: 15000, amount_paid: 0 });
    const pick = pickRefundedDepositQuote([quote], description, office.appliedBaseCents);
    expect(pick).toMatchObject({ kind: "match", nextDepositPaidCents: 0 });

    // charge.refunded then arrives with the same cumulative figure.
    const webhook = applyRefund(office.rows, office.invoice, 15000);
    expect(webhook.plan.kind).toBe("already_recorded");
    expect(webhook.appliedBaseCents).toBe(0);
    // Total decrement across both writers: exactly 15000.
    expect(office.appliedBaseCents + webhook.appliedBaseCents).toBe(15000);
  });

  it("surcharge NOT on the invoice: a full refund of 49400 with a 1400 fee takes 48000 off amount_paid and nothing off amount_due", () => {
    const row = cardRow({ amount_cents: 49400, fee_cents: 1400 });
    const share = invoiceShareOfRefund(row, 0, 49400, false);
    expect(share).toEqual({ paidDeltaCents: 48000, dueDeltaCents: 0 });
    expect(invoiceAfterRefund({ amount_due: 68000, amount_paid: 68000 }, share)).toEqual({
      kind: "write",
      amount_due: 68000,
      amount_paid: 20000,
      status: "partially_refunded",
      appliedBaseCents: 48000,
    });
  });

  it("surcharge ON the invoice: a full refund takes 49400 off amount_paid and 1400 off amount_due; the balance rises by exactly 48000", () => {
    const row = cardRow({ amount_cents: 49400, fee_cents: 1400 });
    const share = invoiceShareOfRefund(row, 0, 49400, true);
    expect(share).toEqual({ paidDeltaCents: 49400, dueDeltaCents: 1400 });
    const before = { amount_due: 69400, amount_paid: 69400 };
    const after = invoiceAfterRefund(before, share);
    expect(after).toEqual({
      kind: "write",
      amount_due: 68000,
      amount_paid: 20000,
      status: "partially_refunded",
      appliedBaseCents: 48000,
    });
    if (after.kind === "write") {
      expect(after.amount_due - after.amount_paid - (before.amount_due - before.amount_paid)).toBe(48000);
    }
  });

  it("three one-third refunds of a 10300 charge with a 300 fee add up to exactly 10000 of base", () => {
    const row = cardRow({ amount_cents: 10300, fee_cents: 300 });
    const cumulative = [3433, 6866, 10300];
    let from = 0;
    let base = 0;
    let fee = 0;
    for (const to of cumulative) {
      const s = invoiceShareOfRefund(row, from, to, true);
      base += s.paidDeltaCents - s.dueDeltaCents;
      fee += s.dueDeltaCents;
      expect(Number.isInteger(s.paidDeltaCents) && Number.isInteger(s.dueDeltaCents)).toBe(true);
      from = to;
    }
    expect(base).toBe(10000);
    expect(fee).toBe(300);
  });

  it("a batch charge with rows A 30000 and B 20000 refunded 40000 fills A then B; beyond the ledger total is unallocated", () => {
    const rows = [
      cardRow({ id: "A", invoice_id: "inv-A", amount_cents: 30000 }),
      cardRow({ id: "B", invoice_id: "inv-B", amount_cents: 20000 }),
    ];
    expect(planChargeRefund(rows, 40000)).toEqual({
      kind: "apply",
      steps: [
        { rowId: "A", invoiceId: "inv-A", fromCents: 0, toCents: 30000 },
        { rowId: "B", invoiceId: "inv-B", fromCents: 0, toCents: 10000 },
      ],
      unallocatedCents: 0,
    });
    expect(planChargeRefund(rows, 55000)).toMatchObject({ kind: "apply", unallocatedCents: 5000 });
    // A row already partly refunded is filled from where it stands.
    const partly = [{ ...rows[0], refunded_cents: 30000 }, { ...rows[1], refunded_cents: 5000 }];
    expect(planChargeRefund(partly, 40000)).toEqual({
      kind: "apply",
      steps: [{ rowId: "B", invoiceId: "inv-B", fromCents: 5000, toCents: 10000 }],
      unallocatedCents: 0,
    });
  });

  it("a zero delta is no_change", () => {
    expect(invoiceAfterRefund({ amount_due: 5000, amount_paid: 5000 }, { paidDeltaCents: 0, dueDeltaCents: 0 })).toEqual({
      kind: "no_change",
    });
  });

  it("status is refunded only when amount_paid reaches 0", () => {
    expect(invoiceAfterRefund({ amount_due: 5000, amount_paid: 5000 }, { paidDeltaCents: 4999, dueDeltaCents: 0 })).toMatchObject({
      status: "partially_refunded",
      amount_paid: 1,
    });
    expect(invoiceAfterRefund({ amount_due: 5000, amount_paid: 5000 }, { paidDeltaCents: 5000, dueDeltaCents: 0 })).toMatchObject({
      status: "refunded",
      amount_paid: 0,
    });
  });

  it("appliedBaseCents reflects the clamp when amount_paid would go negative", () => {
    expect(invoiceAfterRefund({ amount_due: 8000, amount_paid: 5000 }, { paidDeltaCents: 8000, dueDeltaCents: 0 })).toEqual({
      kind: "write",
      amount_due: 8000,
      amount_paid: 0,
      status: "refunded",
      appliedBaseCents: 5000,
    });
  });
});

describe("surchargeOnInvoiceFrom", () => {
  it("is true only for a card-fee line whose amount equals the row's fee", () => {
    const line = { amount: 1400, description: "Credit Card Processing Fee (3%)" };
    expect(SURCHARGE_LINE_PREFIX).toBe("Credit Card Processing Fee");
    expect(surchargeOnInvoiceFrom([line], 1400)).toBe(true);
    expect(surchargeOnInvoiceFrom([{ ...line, amount: 1300 }], 1400)).toBe(false);
    expect(surchargeOnInvoiceFrom([{ ...line, description: "Pool service" }], 1400)).toBe(false);
    expect(surchargeOnInvoiceFrom([], 1400)).toBe(false);
    expect(surchargeOnInvoiceFrom([line], 0)).toBe(false);
    expect(surchargeOnInvoiceFrom(null, 1400)).toBe(false);
  });
});
