import { describe, expect, it } from "vitest";
import {
  invoiceAfterRefund,
  invoiceShareOfRefund,
  ledgerRefundStatus,
  planChargeRefund,
  refundDeltaNetOfUnapplied,
  surchargeOnInvoiceFrom,
  SURCHARGE_LINE_PREFIX,
  unappliedLedgerCents,
} from "../../../supabase/functions/_shared/refund-ledger";
import { hostedInvoiceSettlement } from "../../../supabase/functions/_shared/hosted-invoice-payments";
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

/**
 * XC-06 review. A payment on a Stripe-hosted invoice is settled by
 * max(local amount_paid, Stripe's net figure), because the local figure can
 * already hold the hosted money (an earlier delivery, or a payment from before
 * hosted payments were booked). So when a homeowner pays an invoice that another
 * route had already paid, the hosted row is booked LINKED but its money never
 * reaches amount_paid. A refund of that duplicate used to come straight off
 * amount_paid anyway: $100 paid in the portal and again on the hosted invoice,
 * the duplicate refunded, and the invoice read "refunded" at $0 while the
 * portal's $100 was still collected.
 *
 * The rule: the money this invoice's ledger holds beyond amount_paid was never
 * counted, so a refund of one of its rows gives that back first.
 */
describe("a refund gives back money the invoice never counted first (XC-06 review)", () => {
  type Row = {
    id: string;
    invoice_id: string | null;
    amount_cents: number;
    net_cents: number;
    fee_cents: number;
    refunded_cents: number;
    status: string;
  };
  type Invoice = { amount_due: number; amount_paid: number; status: string };

  const row = (id: string, cents: number, over: Partial<Row> = {}): Row => ({
    id,
    invoice_id: "inv-100",
    amount_cents: cents,
    net_cents: cents,
    fee_cents: 0,
    refunded_cents: 0,
    status: "succeeded",
    ...over,
  });

  /**
   * One refund writer end to end, as refund_charge and charge.refunded run it:
   * the row's ledger moves first, then the invoice is read, then this invoice's
   * ledger, then the write.
   */
  function refund(state: { invoice: Invoice; rows: Row[] }, rowId: string, cumulative: number, surchargeOnInvoice = false) {
    const target = state.rows.find((r) => r.id === rowId)!;
    const plan = planChargeRefund([target], cumulative);
    if (plan.kind === "already_recorded") throw new Error("nothing to refund");
    const step = plan.steps[0];
    const rows = state.rows.map((r) =>
      r.id === rowId ? { ...r, refunded_cents: step.toCents, status: ledgerRefundStatus(r.amount_cents, step.toCents) } : r,
    );
    const unapplied = unappliedLedgerCents(state.invoice.amount_paid, rows, step);
    const delta = refundDeltaNetOfUnapplied(invoiceShareOfRefund(target, step.fromCents, step.toCents, surchargeOnInvoice), unapplied);
    const after = invoiceAfterRefund(state.invoice, delta);
    const invoice: Invoice =
      after.kind === "write" ? { amount_due: after.amount_due, amount_paid: after.amount_paid, status: after.status } : state.invoice;
    return { after, invoice, rows, unapplied, appliedBaseCents: after.kind === "write" ? after.appliedBaseCents : 0 };
  }

  /** The hosted writer's settlement, with the row it books linked when it applies. */
  function hostedPayment(state: { invoice: Invoice; rows: Row[] }, hosted: Row, stripePaidCents: number) {
    const s = hostedInvoiceSettlement({
      localStatus: state.invoice.status,
      localPaidCents: state.invoice.amount_paid,
      amountDueCents: state.invoice.amount_due,
      stripePaidCents,
      stripeSaysPaid: true,
      refundedCents: 0,
    });
    if (s.kind !== "apply") throw new Error("expected the hosted payment to apply");
    const invoice = s.changed ? { ...state.invoice, amount_paid: s.amountPaid, status: s.status ?? state.invoice.status } : state.invoice;
    return { settlement: s, state: { invoice, rows: [...state.rows, hosted] } };
  }

  it("1. paid $100 in the portal and again on the hosted invoice: refunding the hosted $100 leaves the invoice paid at $100 and un-credits no deposit", () => {
    const portalPaid = { invoice: { amount_due: 10_000, amount_paid: 10_000, status: "paid" }, rows: [row("portal", 10_000)] };
    const { settlement, state } = hostedPayment(portalPaid, row("hosted", 10_000), 10_000);
    expect(settlement).toMatchObject({ raisesPaid: false, changed: false });

    const r = refund(state, "hosted", 10_000);
    expect(r.unapplied).toBe(10_000);
    expect(r.after).toEqual({ kind: "no_change" });
    expect(r.invoice).toEqual({ amount_due: 10_000, amount_paid: 10_000, status: "paid" });
    expect(r.appliedBaseCents).toBe(0);

    // The portal's $100 is still refundable, and refunding it empties the invoice.
    const r2 = refund({ invoice: r.invoice, rows: r.rows }, "portal", 10_000);
    expect(r2.unapplied).toBe(0);
    expect(r2.invoice).toEqual({ amount_due: 10_000, amount_paid: 0, status: "refunded" });
    expect(r2.appliedBaseCents).toBe(10_000);
  });

  it("1b. the same with the portal payment refunded first: whichever duplicate goes back, the other still pays the invoice", () => {
    const { state } = hostedPayment(
      { invoice: { amount_due: 10_000, amount_paid: 10_000, status: "paid" }, rows: [row("portal", 10_000)] },
      row("hosted", 10_000),
      10_000,
    );
    const r = refund(state, "portal", 10_000);
    expect(r.after).toEqual({ kind: "no_change" });
    const r2 = refund({ invoice: r.invoice, rows: r.rows }, "hosted", 10_000);
    expect(r2.invoice).toMatchObject({ amount_paid: 0, status: "refunded" });
  });

  it("2. a $50 check, then the $100 hosted payment: refunding $50 of it changes nothing, refunding all of it leaves the check, partially_refunded", () => {
    const { settlement, state } = hostedPayment(
      { invoice: { amount_due: 10_000, amount_paid: 5_000, status: "partial" }, rows: [row("check", 5_000)] },
      row("hosted", 10_000),
      10_000,
    );
    expect(settlement).toMatchObject({ raisesPaid: true, amountPaid: 10_000, status: "paid" });
    expect(state.invoice).toEqual({ amount_due: 10_000, amount_paid: 10_000, status: "paid" });

    const half = refund(state, "hosted", 5_000);
    expect(half.unapplied).toBe(5_000);
    expect(half.after).toEqual({ kind: "no_change" });
    expect(half.invoice.amount_paid).toBe(10_000);

    // The rest of it, as a second refund.
    const rest = refund({ invoice: half.invoice, rows: half.rows }, "hosted", 10_000);
    expect(rest.invoice).toEqual({ amount_due: 10_000, amount_paid: 5_000, status: "partially_refunded" });
    expect(rest.appliedBaseCents).toBe(5_000);

    // All of it at once.
    const full = refund(state, "hosted", 10_000);
    expect(full.invoice).toEqual({ amount_due: 10_000, amount_paid: 5_000, status: "partially_refunded" });
    expect(full.appliedBaseCents).toBe(5_000);
  });

  it("3. a single hosted $100 refunded $40 leaves $60, partially_refunded, as before; so does one whose row a redelivery booked", () => {
    const { state } = hostedPayment(
      { invoice: { amount_due: 10_000, amount_paid: 0, status: "sent" }, rows: [] },
      row("hosted", 10_000),
      10_000,
    );
    const r = refund(state, "hosted", 4_000);
    expect(r.unapplied).toBe(0);
    expect(r.invoice).toEqual({ amount_due: 10_000, amount_paid: 6_000, status: "partially_refunded" });
    expect(r.appliedBaseCents).toBe(4_000);

    // The first delivery marked the invoice paid and died before booking; the
    // redelivery changes nothing on the invoice and books the row, linked.
    const redelivered = hostedPayment(
      { invoice: { amount_due: 10_000, amount_paid: 10_000, status: "paid" }, rows: [] },
      row("hosted", 10_000),
      10_000,
    );
    expect(redelivered.settlement).toMatchObject({ changed: false });
    expect(refund(redelivered.state, "hosted", 4_000).invoice).toEqual({
      amount_due: 10_000,
      amount_paid: 6_000,
      status: "partially_refunded",
    });
  });

  it("4. amount_paid the ledger does not carry (cash from before the payments table) is refunded exactly as before", () => {
    // $200 cash with no row, $480 by card with one.
    const state = { invoice: { amount_due: 68_000, amount_paid: 68_000, status: "paid" }, rows: [row("card", 48_000)] };
    const r = refund(state, "card", 10_000);
    expect(r.unapplied).toBe(0);
    expect(r.invoice).toEqual({ amount_due: 68_000, amount_paid: 58_000, status: "partially_refunded" });
    // A refund of a row that is not in this invoice's ledger is never absorbed.
    expect(unappliedLedgerCents(0, [row("other", 10_000)], { rowId: "held", fromCents: 0, toCents: 10_000 })).toBe(0);
  });

  it("pending and failed rows never raised amount_paid, so they are not money the invoice failed to count", () => {
    const rows = [
      row("card", 10_000, { refunded_cents: 4_000, status: "partially_refunded" }),
      row("ach", 10_000, { status: "pending" }),
      row("bad", 10_000, { status: "failed" }),
    ];
    expect(unappliedLedgerCents(10_000, rows, { rowId: "card", fromCents: 0, toCents: 4_000 })).toBe(0);
  });

  it("two partial refunds of one row, the later one reaching the invoice first, still take exactly both off", () => {
    // Refund A moved the ledger 0 -> 3000 and refund B 3000 -> 6000, and B's
    // invoice write landed first. A counts back only its own 3000; reading the
    // row as it was before A would call B's 3000 money the invoice never counted.
    const rows = [row("hosted", 10_000, { refunded_cents: 6_000, status: "partially_refunded" })];
    const b = { rowId: "hosted", fromCents: 3_000, toCents: 6_000 };
    const a = { rowId: "hosted", fromCents: 0, toCents: 3_000 };
    const threeThousand = { paidDeltaCents: 3_000, dueDeltaCents: 0 };
    const bAfter = invoiceAfterRefund(
      { amount_due: 10_000, amount_paid: 10_000 },
      refundDeltaNetOfUnapplied(threeThousand, unappliedLedgerCents(10_000, rows, b)),
    );
    expect(bAfter).toMatchObject({ kind: "write", amount_paid: 7_000 });
    const aAfter = invoiceAfterRefund(
      { amount_due: 10_000, amount_paid: 7_000 },
      refundDeltaNetOfUnapplied(threeThousand, unappliedLedgerCents(7_000, rows, a)),
    );
    expect(aAfter).toMatchObject({ kind: "write", amount_paid: 4_000, status: "partially_refunded" });
  });

  it("a card fee booked onto the invoice still comes off both figures; uncounted money only absorbs the base", () => {
    // Collect Payment by card: $100 plus a $3 fee line, then the same $100 again on the hosted invoice.
    const card = row("card", 10_300, { net_cents: 10_000, fee_cents: 300 });
    const { state } = hostedPayment(
      { invoice: { amount_due: 10_300, amount_paid: 10_300, status: "paid" }, rows: [card] },
      row("hosted", 10_000),
      10_000,
    );
    const r = refund(state, "card", 10_300, true);
    expect(r.after).toMatchObject({ kind: "write", amount_due: 10_000 });
    // net_cents understates what the card row put on the invoice by its fee, so
    // at most that fee is still taken off the hosted $100.
    expect(r.invoice.amount_paid).toBeGreaterThanOrEqual(9_700);
    expect(r.invoice.amount_due - r.invoice.amount_paid).toBeLessThanOrEqual(300);
    expect(refundDeltaNetOfUnapplied({ paidDeltaCents: 10_300, dueDeltaCents: 300 }, 50_000)).toEqual({
      paidDeltaCents: 300,
      dueDeltaCents: 300,
    });
    expect(refundDeltaNetOfUnapplied({ paidDeltaCents: 10_300, dueDeltaCents: 300 }, 0)).toEqual({
      paidDeltaCents: 10_300,
      dueDeltaCents: 300,
    });
  });
});
