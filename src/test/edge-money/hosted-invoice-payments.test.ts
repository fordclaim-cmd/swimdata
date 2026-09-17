import { describe, expect, it } from "vitest";
import {
  type BookedLedgerRow,
  type HostedInvoicePayment,
  type HostedLedgerRow,
  hostedInvoiceLedgerRows,
  hostedInvoiceSettlement,
  hostedInvoiceSyncStatus,
  hostedPaymentMethod,
  matchBookedHostedRows,
} from "../../../supabase/functions/_shared/hosted-invoice-payments";

/**
 * MONEY PAID ON A STRIPE-HOSTED INVOICE REACHES THE LEDGER, AND A REFUND OF IT STAYS REFUNDED (XC-06).
 *
 * The hosted-invoice writers (stripe-webhook's invoice.paid and manage-invoices
 * sync) marked the invoice paid and wrote no payments row. refund_charge,
 * charge.refunded and the Payments screen find money only through payments,
 * so a hosted payment could not be refunded in the app at all.
 *
 * Booking the row makes the refund recordable, and that opens the second
 * half: Stripe's Invoice.amount_paid and status do not move on a refund. A
 * late invoice.paid, or the Sync button pressed right after a refund, would
 * write Stripe's gross back over the refunded invoice. So both writers net the
 * refunds recorded on THIS Stripe invoice's own payments out of Stripe's
 * figure before merging it with the local one.
 */

const PAID_AT = 1_760_000_000;

function piPayment(id: string, pi: string, amount: number, status = "paid"): HostedInvoicePayment {
  return {
    id,
    status,
    amount_paid: status === "paid" ? amount : null,
    payment: { type: "payment_intent", payment_intent: pi },
    status_transitions: { paid_at: status === "paid" ? PAID_AT : null },
  };
}

describe("hostedPaymentMethod", () => {
  it("names the method from the charge, and from the intent only when it lists one type", () => {
    expect(hostedPaymentMethod("card", null)).toBe("card");
    expect(hostedPaymentMethod("card_present", null)).toBe("card");
    expect(hostedPaymentMethod("link", ["card", "link"])).toBe("card");
    expect(hostedPaymentMethod("us_bank_account", ["card", "us_bank_account"])).toBe("ach");
    expect(hostedPaymentMethod("ach_debit", null)).toBe("ach");
    expect(hostedPaymentMethod(null, ["card", "us_bank_account"])).toBe("other");
    expect(hostedPaymentMethod(null, ["us_bank_account"])).toBe("ach");
    expect(hostedPaymentMethod(null, ["card"])).toBe("card");
    expect(hostedPaymentMethod("sepa_debit", null)).toBe("other");
    expect(hostedPaymentMethod(null, null)).toBe("other");
  });
});

describe("hostedInvoiceLedgerRows", () => {
  it("books a paid PaymentIntent payment with its charge, gross as net, no fee", () => {
    const { rows, skipped } = hostedInvoiceLedgerRows([
      {
        payment: piPayment("inpay_1", "pi_1", 10_000),
        intent: {
          id: "pi_1",
          payment_method_types: ["card", "us_bank_account"],
          latest_charge: { id: "ch_1", payment_method_details: { type: "card" } },
        },
      },
    ]);
    expect(skipped).toEqual([]);
    expect(rows).toEqual<HostedLedgerRow[]>([
      {
        stripe_payment_intent_id: "pi_1",
        stripe_charge_id: "ch_1",
        amount_cents: 10_000,
        net_cents: 10_000,
        fee_cents: 0,
        method: "card",
        received_at: new Date(PAID_AT * 1000).toISOString(),
      },
    ]);
  });

  it("reads ACH from the charge, and falls back to the intent's single listed type", () => {
    const ach = hostedInvoiceLedgerRows([
      {
        payment: piPayment("inpay_1", "pi_1", 5_000),
        intent: { id: "pi_1", payment_method_types: ["card"], latest_charge: { id: "ch_1", payment_method_details: { type: "us_bank_account" } } },
      },
    ]);
    expect(ach.rows[0].method).toBe("ach");

    const unexpanded = hostedInvoiceLedgerRows([
      { payment: piPayment("inpay_2", "pi_2", 5_000), intent: { id: "pi_2", payment_method_types: ["card", "us_bank_account"], latest_charge: "ch_2" } },
      { payment: piPayment("inpay_3", "pi_3", 5_000), intent: { id: "pi_3", payment_method_types: ["us_bank_account"], latest_charge: "ch_3" } },
    ]);
    expect(unexpanded.rows.map((r) => [r.stripe_charge_id, r.method])).toEqual([
      ["ch_2", "other"],
      ["ch_3", "ach"],
    ]);
  });

  it("books a charge-type payment by its charge", () => {
    const { rows } = hostedInvoiceLedgerRows([
      {
        payment: { id: "inpay_c", status: "paid", amount_paid: 2_500, payment: { type: "charge", charge: "ch_legacy" }, status_transitions: null },
        charge: { id: "ch_legacy", payment_intent: null, payment_method_details: { type: "card" } },
      },
    ]);
    expect(rows).toEqual([
      expect.objectContaining({ stripe_payment_intent_id: null, stripe_charge_id: "ch_legacy", amount_cents: 2_500, method: "card", received_at: null }),
    ]);
  });

  it("skips what is not settled money, and says why", () => {
    const { rows, skipped } = hostedInvoiceLedgerRows([
      { payment: piPayment("inpay_open", "pi_o", 5_000, "open"), intent: null },
      { payment: piPayment("inpay_cancel", "pi_c", 5_000, "canceled"), intent: null },
      { payment: { id: "inpay_zero", status: "paid", amount_paid: 0, payment: { type: "payment_intent", payment_intent: "pi_z" } }, intent: null },
      { payment: { id: "inpay_rec", status: "paid", amount_paid: 5_000, payment: { type: "payment_record" } }, intent: null },
    ]);
    expect(rows).toEqual([]);
    expect(skipped.map((s) => s.id)).toEqual(["inpay_open", "inpay_cancel", "inpay_zero", "inpay_rec"]);
    for (const s of skipped) expect(s.reason).toBeTruthy();
  });

  it("books two partial payments as two rows", () => {
    const { rows } = hostedInvoiceLedgerRows([
      { payment: piPayment("inpay_1", "pi_1", 4_000), intent: { id: "pi_1", latest_charge: "ch_1", payment_method_types: ["card"] } },
      { payment: piPayment("inpay_2", "pi_2", 6_000), intent: { id: "pi_2", latest_charge: "ch_2", payment_method_types: ["card"] } },
    ]);
    expect(rows.map((r) => [r.stripe_payment_intent_id, r.amount_cents])).toEqual([
      ["pi_1", 4_000],
      ["pi_2", 6_000],
    ]);
  });
});

describe("matchBookedHostedRows", () => {
  const planned: HostedLedgerRow[] = [
    { stripe_payment_intent_id: "pi_1", stripe_charge_id: "ch_1", amount_cents: 6_000, net_cents: 6_000, fee_cents: 0, method: "card", received_at: null },
    { stripe_payment_intent_id: "pi_2", stripe_charge_id: "ch_2", amount_cents: 4_000, net_cents: 4_000, fee_cents: 0, method: "card", received_at: null },
  ];
  const row = (over: Partial<BookedLedgerRow>): BookedLedgerRow => ({
    id: "p",
    company_id: "C",
    invoice_id: "I",
    stripe_payment_intent_id: null,
    stripe_charge_id: null,
    amount_cents: 6_000,
    refunded_cents: 0,
    ...over,
  });

  it("treats a planned payment as booked when either of its ids is already in the ledger", () => {
    const result = matchBookedHostedRows(planned, [row({ id: "p1", stripe_charge_id: "ch_1", refunded_cents: 1_500 })], {
      companyId: "C",
      invoiceId: "I",
    });
    expect(result.toInsert.map((r) => r.stripe_payment_intent_id)).toEqual(["pi_2"]);
    expect(result.refundedCents).toBe(1_500);
    expect(result.foreign).toEqual([]);
  });

  it("nets only refunds on this company's rows linked to this invoice, each row once", () => {
    const shared = row({ id: "p1", stripe_payment_intent_id: "pi_1", stripe_charge_id: "ch_1", refunded_cents: 2_000 });
    const result = matchBookedHostedRows(
      planned,
      [
        shared,
        // Held money: invoice_id null never moved the invoice, so its refund is not netted.
        row({ id: "p2", stripe_payment_intent_id: "pi_2", invoice_id: null, amount_cents: 4_000, refunded_cents: 4_000 }),
        // Linked to another invoice: its refund came off that invoice, not this one.
        row({ id: "p3", stripe_charge_id: "ch_2", invoice_id: "OTHER", amount_cents: 4_000, refunded_cents: 4_000 }),
      ],
      { companyId: "C", invoiceId: "I" },
    );
    // p1 matches pi_1 by both ids and is counted once.
    expect(result.refundedCents).toBe(2_000);
    expect(result.toInsert).toEqual([]);
  });

  it("never inserts over, or counts, another company's row", () => {
    const result = matchBookedHostedRows(
      planned,
      [row({ id: "pD", company_id: "D", stripe_payment_intent_id: "pi_2", refunded_cents: 4_000 })],
      { companyId: "C", invoiceId: "I" },
    );
    expect(result.toInsert.map((r) => r.stripe_payment_intent_id)).toEqual(["pi_1"]);
    expect(result.refundedCents).toBe(0);
    expect(result.foreign.map((r) => r.id)).toEqual(["pD"]);
  });

  it("clamps a row's refund at what the row took in", () => {
    const result = matchBookedHostedRows(planned, [row({ id: "p1", stripe_payment_intent_id: "pi_1", amount_cents: 6_000, refunded_cents: 9_000 })], {
      companyId: "C",
      invoiceId: "I",
    });
    expect(result.refundedCents).toBe(6_000);
  });
});

describe("hostedInvoiceSettlement", () => {
  const base = { amountDueCents: 10_000, stripePaidCents: 10_000, stripeSaysPaid: true };

  it("(a) a $100 hosted payment refunded $40 stays partially refunded at $60", () => {
    expect(
      hostedInvoiceSettlement({ ...base, localStatus: "partially_refunded", localPaidCents: 6_000, refundedCents: 4_000 }),
    ).toEqual({ kind: "apply", netStripeCents: 6_000, amountPaid: 6_000, raisesPaid: false, status: null, changed: false });
  });

  it("(b) cash taken after that refund is not raised back to Stripe's gross", () => {
    const s = hostedInvoiceSettlement({ ...base, localStatus: "partial", localPaidCents: 8_000, refundedCents: 4_000 });
    expect(s).toMatchObject({ kind: "apply", amountPaid: 8_000, raisesPaid: false, status: "partial", changed: false });
  });

  it("(c) a full refund stays refunded", () => {
    const s = hostedInvoiceSettlement({ ...base, localStatus: "refunded", localPaidCents: 0, refundedCents: 10_000 });
    expect(s).toMatchObject({ kind: "apply", netStripeCents: 0, amountPaid: 0, raisesPaid: false, status: null, changed: false });
  });

  it("(d) the first payment marks the invoice paid", () => {
    const s = hostedInvoiceSettlement({ ...base, localStatus: "sent", localPaidCents: 0, refundedCents: 0 });
    expect(s).toMatchObject({ kind: "apply", amountPaid: 10_000, raisesPaid: true, status: "paid", changed: true });
  });

  it("(e) a new Stripe payment after a refund lands net of that refund", () => {
    const s = hostedInvoiceSettlement({ ...base, localStatus: "refunded", localPaidCents: 0, refundedCents: 6_000 });
    expect(s).toMatchObject({ kind: "apply", netStripeCents: 4_000, amountPaid: 4_000, raisesPaid: true, status: "partial", changed: true });
  });

  it("(f) an invoice paid at the counter is not demoted by a Stripe invoice that saw nothing", () => {
    const s = hostedInvoiceSettlement({
      localStatus: "paid",
      localPaidCents: 10_000,
      amountDueCents: 10_000,
      stripePaidCents: 0,
      stripeSaysPaid: false,
      refundedCents: 0,
    });
    expect(s).toMatchObject({ kind: "apply", amountPaid: 10_000, raisesPaid: false, status: null, changed: false });
  });

  it("(g) void is held, an unread status is held, a draft and a written-off invoice apply", () => {
    expect(hostedInvoiceSettlement({ ...base, localStatus: "void", localPaidCents: 0, refundedCents: 0 })).toEqual({
      kind: "hold",
      invoiceStatus: "void",
    });
    expect(hostedInvoiceSettlement({ ...base, localStatus: null, localPaidCents: 0, refundedCents: 0 })).toEqual({
      kind: "hold",
      invoiceStatus: "unknown",
    });
    expect(hostedInvoiceSettlement({ ...base, localStatus: "draft", localPaidCents: 0, refundedCents: 0 })).toMatchObject({
      kind: "apply",
      status: "paid",
      changed: true,
    });
    expect(hostedInvoiceSettlement({ ...base, localStatus: "bad_debt", localPaidCents: 0, refundedCents: 0 })).toMatchObject({
      kind: "apply",
      amountPaid: 10_000,
      status: "paid",
      changed: true,
    });
  });

  it("(h) a $0 invoice Stripe calls paid is marked paid", () => {
    const s = hostedInvoiceSettlement({
      localStatus: "sent",
      localPaidCents: 0,
      amountDueCents: 0,
      stripePaidCents: 0,
      stripeSaysPaid: true,
      refundedCents: 0,
    });
    expect(s).toMatchObject({ kind: "apply", amountPaid: 0, raisesPaid: false, status: "paid", changed: true });
  });

  it("an already-paid invoice redelivered is left alone", () => {
    const s = hostedInvoiceSettlement({ ...base, localStatus: "paid", localPaidCents: 10_000, refundedCents: 0 });
    expect(s).toMatchObject({ kind: "apply", raisesPaid: false, status: null, changed: false });
  });
});

describe("hostedInvoiceSyncStatus", () => {
  const settle = (localStatus: string | null, localPaidCents: number, refundedCents: number, stripePaidCents = 10_000) =>
    hostedInvoiceSettlement({
      localStatus,
      localPaidCents,
      amountDueCents: 10_000,
      stripePaidCents,
      stripeSaysPaid: stripePaidCents >= 10_000,
      refundedCents,
    });

  it("takes money statuses from the refund-netted figures, never from Stripe's word alone", () => {
    expect(hostedInvoiceSyncStatus("paid", settle("partially_refunded", 6_000, 4_000))).toBeNull();
    expect(hostedInvoiceSyncStatus("paid", settle("partial", 8_000, 4_000))).toBe("partial");
    expect(hostedInvoiceSyncStatus("paid", settle("sent", 0, 0))).toBe("paid");
    expect(hostedInvoiceSyncStatus("sent", settle("paid", 10_000, 0, 0))).toBeNull();
  });

  it("passes Stripe's non-money decisions through, and moves nothing for held or unmapped", () => {
    expect(hostedInvoiceSyncStatus("void", settle("sent", 0, 0, 0))).toBe("void");
    expect(hostedInvoiceSyncStatus("draft", settle("sent", 0, 0, 0))).toBe("draft");
    expect(hostedInvoiceSyncStatus("bad_debt", settle("sent", 0, 0, 0))).toBe("bad_debt");
    expect(hostedInvoiceSyncStatus("paid", settle("void", 0, 0))).toBeNull();
    expect(hostedInvoiceSyncStatus(null, settle("sent", 0, 0))).toBeNull();
  });
});
