import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  IN_FLIGHT_INTENT_STATUSES,
  IN_FLIGHT_LOOKBACK_SECONDS,
  IN_FLIGHT_MAX_PAGES,
  decideInFlightCharge,
  inFlightChargeRefusal,
  scanForInFlightInvoicePayment,
  type IntentSummary,
} from "../../../supabase/functions/_shared/invoice-in-flight";

/**
 * A PAYMENT STILL CLEARING BLOCKS A SECOND CHARGE FOR THE SAME INVOICE (IP-11).
 *
 * A saved bank account's off-session debit comes back "processing", and the
 * webhook credits it days later. Until then nothing on the invoice changes:
 * amount_paid, status and the intent stamp stay as they were, and the balance
 * still reads owed. auto_charge's idempotency key lasts ten minutes. So Charge
 * ACH clicked again the next day debited the customer's bank a second time for
 * the full balance while the first debit was still clearing.
 *
 * auto_charge now lists the recent PaymentIntents of both Stripe customers that
 * can carry metadata.invoice_id for this invoice (its own saved method's, and
 * the portal's on invoices.stripe_customer_id) and refuses while one is still
 * processing. It lists rather than searches because list reads are consistent
 * the moment the first debit exists, and search can lag.
 *
 * A succeeded intent nobody has recorded yet leaves the balance owed just the
 * same: in the seconds before the webhook lands, for Stripe's retry window when
 * the webhook throws, and after auto_charge's own "succeeded but the invoice
 * could not be updated" path. Every writer that credits an intent books a
 * payments row for it or stamps it on the invoice, so a succeeded intent that is
 * neither refuses the charge too.
 *
 * Collect Payment's saved-method debit is the other way the invoice page takes
 * a bank payment, and its intent names no invoice: its metadata is only
 * type "invoice_payment_batch", the CRM customer_id and the amounts. While one
 * of those is clearing for this invoice's customer, Charge ACH is refused too,
 * because it may be paying this invoice. (That the debit is never credited when
 * it settles, and that collect_payment runs no scan of its own, is IP-57.)
 *
 * A Collect Payment link (Checkout) used to put its metadata on the session
 * only, so its PaymentIntent carried none, and it sat on the Stripe customer
 * found by the payer's email, or on none at all. A link payment clearing for
 * days, or succeeded while its webhook lagged, was invisible and the office's
 * Charge ACH took the balance again. Its intent now carries the batch type, the
 * customer and the allocation list, on a Stripe customer auto_charge lists.
 */

const INVOICE = "inv-1";
/** The CRM customer the invoice belongs to (invoices.customer_id). */
const CUSTOMER = "cust-1";

/** Nothing stamped on the invoice and nothing in the payments ledger. */
const NOTHING_RECORDED = { invoiceStampIntentId: null, recordedIntentIds: new Set<string>() };

const intent = (over: Partial<IntentSummary> = {}): IntentSummary => ({
  id: "pi_1",
  status: "processing",
  amount: 5_000,
  created: 1_000,
  metadata: { invoice_id: INVOICE },
  payment_method_types: ["us_bank_account"],
  ...over,
});

describe("decideInFlightCharge", () => {
  it("a processing intent for this invoice is in flight, at its base amount, as a bank payment", () => {
    expect(
      decideInFlightCharge({
        invoiceId: INVOICE, crmCustomerId: CUSTOMER,
        intents: [intent({ amount: 5_150, metadata: { invoice_id: INVOICE, base_amount_cents: "5000" } })],
        complete: true,
        ...NOTHING_RECORDED,
      }),
    ).toEqual({ kind: "in_flight", state: "clearing", matchedBy: "invoice", intentId: "pi_1", cents: 5_000, isAch: true, created: 1_000 });
  });

  it("falls back to the intent amount, and a card intent is not ACH", () => {
    expect(
      decideInFlightCharge({
        invoiceId: INVOICE, crmCustomerId: CUSTOMER,
        intents: [intent({ amount: 4_200, payment_method_types: ["card"] })],
        complete: true,
        ...NOTHING_RECORDED,
      }),
    ).toEqual({ kind: "in_flight", state: "clearing", matchedBy: "invoice", intentId: "pi_1", cents: 4_200, isAch: false, created: 1_000 });
  });

  it("anything else is clear: another invoice, a canceled or failed intent, no metadata", () => {
    const clear = [
      intent({ metadata: { invoice_id: "inv-2" } }),
      intent({ metadata: { invoice_id: "inv-2" }, status: "succeeded" }),
      intent({ status: "canceled" }),
      intent({ status: "requires_payment_method" }),
      intent({ metadata: null }),
      intent({ metadata: undefined }),
    ];
    for (const i of clear) {
      expect(
        decideInFlightCharge({ invoiceId: INVOICE, crmCustomerId: CUSTOMER, intents: [i], complete: true, ...NOTHING_RECORDED }),
        JSON.stringify(i),
      ).toEqual({ kind: "clear" });
    }
    expect(decideInFlightCharge({ invoiceId: INVOICE, crmCustomerId: CUSTOMER, intents: [], complete: true, ...NOTHING_RECORDED })).toEqual({
      kind: "clear",
    });
  });

  it("an unfinished scan with no match is unknown, never clear", () => {
    expect(
      decideInFlightCharge({ invoiceId: INVOICE, crmCustomerId: CUSTOMER, intents: [intent({ status: "canceled" })], complete: false, ...NOTHING_RECORDED }),
    ).toEqual({ kind: "unknown" });
  });

  it("a match is in flight even when the scan was cut short", () => {
    expect(decideInFlightCharge({ invoiceId: INVOICE, crmCustomerId: CUSTOMER, intents: [intent()], complete: false, ...NOTHING_RECORDED }).kind).toBe(
      "in_flight",
    );
  });

  it("of two matches the newest wins", () => {
    const d = decideInFlightCharge({
      invoiceId: INVOICE, crmCustomerId: CUSTOMER,
      intents: [intent({ id: "pi_old", created: 100 }), intent({ id: "pi_new", created: 900 }), intent({ id: "pi_mid", created: 500 })],
      complete: true,
      ...NOTHING_RECORDED,
    });
    expect(d).toMatchObject({ kind: "in_flight", intentId: "pi_new" });
  });

  it("a manual-capture intent holding the money is clearing too", () => {
    expect(IN_FLIGHT_INTENT_STATUSES).toEqual(["processing", "requires_capture"]);
    expect(
      decideInFlightCharge({ invoiceId: INVOICE, crmCustomerId: CUSTOMER, intents: [intent({ status: "requires_capture" })], complete: true, ...NOTHING_RECORDED }),
    ).toMatchObject({ kind: "in_flight", state: "clearing", intentId: "pi_1" });
  });

  it("a succeeded intent that is neither booked in payments nor stamped on the invoice is unrecorded", () => {
    expect(
      decideInFlightCharge({
        invoiceId: INVOICE, crmCustomerId: CUSTOMER,
        intents: [intent({ status: "succeeded", payment_method_types: ["card"], amount: 9_630 })],
        complete: true,
        ...NOTHING_RECORDED,
      }),
    ).toEqual({ kind: "in_flight", state: "unrecorded", matchedBy: "invoice", intentId: "pi_1", cents: 9_630, isAch: false, created: 1_000 });
  });

  it("a succeeded intent booked in payments, or stamped on the invoice, is clear", () => {
    const succeeded = intent({ status: "succeeded" });
    expect(
      decideInFlightCharge({
        invoiceId: INVOICE, crmCustomerId: CUSTOMER,
        intents: [succeeded],
        complete: true,
        invoiceStampIntentId: null,
        recordedIntentIds: new Set(["pi_1"]),
      }),
    ).toEqual({ kind: "clear" });
    expect(
      decideInFlightCharge({
        invoiceId: INVOICE, crmCustomerId: CUSTOMER,
        intents: [succeeded],
        complete: true,
        invoiceStampIntentId: "pi_1",
        recordedIntentIds: new Set(),
      }),
    ).toEqual({ kind: "clear" });
    // The stamp alone settles it, with no ledger answer at all.
    expect(
      decideInFlightCharge({ invoiceId: INVOICE, crmCustomerId: CUSTOMER, intents: [succeeded], complete: true, invoiceStampIntentId: "pi_1", recordedIntentIds: null }),
    ).toEqual({ kind: "clear" });
  });

  it("an unstamped succeeded intent with no ledger answer is unknown, never clear", () => {
    expect(
      decideInFlightCharge({
        invoiceId: INVOICE, crmCustomerId: CUSTOMER,
        intents: [intent({ status: "succeeded" })],
        complete: true,
        invoiceStampIntentId: null,
        recordedIntentIds: null,
      }),
    ).toEqual({ kind: "unknown" });
  });

  it("a clearing intent wins over a newer unrecorded one", () => {
    const intents = [intent({ id: "pi_clearing", created: 100 }), intent({ id: "pi_done", status: "succeeded", created: 900 })];
    expect(decideInFlightCharge({ invoiceId: INVOICE, crmCustomerId: CUSTOMER, intents, complete: true, ...NOTHING_RECORDED })).toMatchObject({
      kind: "in_flight",
      state: "clearing",
      intentId: "pi_clearing",
    });
    // And it still wins when the ledger was never read.
    expect(
      decideInFlightCharge({ invoiceId: INVOICE, crmCustomerId: CUSTOMER, intents, complete: true, invoiceStampIntentId: null, recordedIntentIds: null }),
    ).toMatchObject({ kind: "in_flight", state: "clearing", intentId: "pi_clearing" });
  });

  it("of two unrecorded intents the newest is reported", () => {
    expect(
      decideInFlightCharge({
        invoiceId: INVOICE, crmCustomerId: CUSTOMER,
        intents: [intent({ id: "pi_a", status: "succeeded", created: 100 }), intent({ id: "pi_b", status: "succeeded", created: 900 })],
        complete: true,
        ...NOTHING_RECORDED,
      }),
    ).toMatchObject({ kind: "in_flight", state: "unrecorded", intentId: "pi_b" });
  });
});

describe("a Collect Payment debit that names the customer rather than the invoice", () => {
  // Exactly what manage-invoices' collect_payment writes on the off-session
  // intent for a saved method: no invoice_id and no allocations.
  const batchMetadata = (over: Record<string, string> = {}): Record<string, string> => ({
    type: "invoice_payment_batch",
    customer_id: CUSTOMER,
    base_amount_cents: "14000",
    surcharge_cents: "0",
    ...over,
  });
  const batch = (over: Partial<IntentSummary> = {}): IntentSummary =>
    intent({ id: "pi_batch", amount: 14_000, metadata: batchMetadata(), ...over });

  it("is clearing for every invoice of that customer, at the batch's base amount", () => {
    expect(
      decideInFlightCharge({ invoiceId: INVOICE, crmCustomerId: CUSTOMER, intents: [batch()], complete: true, ...NOTHING_RECORDED }),
    ).toEqual({
      kind: "in_flight",
      state: "clearing",
      matchedBy: "customer",
      intentId: "pi_batch",
      cents: 14_000,
      isAch: true,
      created: 1_000,
    });
    expect(
      decideInFlightCharge({
        invoiceId: INVOICE, crmCustomerId: CUSTOMER,
        intents: [batch({ status: "requires_capture", metadata: batchMetadata({ base_amount_cents: "9000", surcharge_cents: "270" }), amount: 9_270 })],
        complete: true,
        ...NOTHING_RECORDED,
      }),
    ).toMatchObject({ kind: "in_flight", state: "clearing", matchedBy: "customer", cents: 9_000 });
  });

  it("is not matched for another customer, once it has failed, or without the batch type", () => {
    const clear: IntentSummary[] = [
      batch({ metadata: batchMetadata({ customer_id: "cust-2" }) }),
      batch({ metadata: batchMetadata({ customer_id: "" }) }),
      batch({ status: "canceled" }),
      batch({ status: "requires_payment_method" }),
      // auto_charge's own intent for ANOTHER invoice carries this customer_id
      // too. It names its invoice, so it says nothing about this one.
      intent({ id: "pi_autopay_other", metadata: { invoice_id: "inv-2", customer_id: CUSTOMER, source: "autopay" } }),
      intent({ id: "pi_untyped", metadata: { customer_id: CUSTOMER, base_amount_cents: "14000" } }),
    ];
    for (const i of clear) {
      expect(
        decideInFlightCharge({ invoiceId: INVOICE, crmCustomerId: CUSTOMER, intents: [i], complete: true, ...NOTHING_RECORDED }),
        JSON.stringify(i),
      ).toEqual({ kind: "clear" });
    }
  });

  it("an invoice with no CRM customer never matches a batch that names none", () => {
    for (const crmCustomerId of [null, undefined, ""]) {
      expect(
        decideInFlightCharge({
          invoiceId: INVOICE,
          crmCustomerId,
          intents: [batch({ metadata: batchMetadata({ customer_id: "" }) }), batch({ metadata: { type: "invoice_payment_batch" } })],
          complete: true,
          ...NOTHING_RECORDED,
        }),
        String(crmCustomerId),
      ).toEqual({ kind: "clear" });
    }
  });

  it("a debit that names this invoice wins, and a batch wins over an unrecorded one without a ledger answer", () => {
    expect(
      decideInFlightCharge({
        invoiceId: INVOICE, crmCustomerId: CUSTOMER,
        intents: [batch({ created: 900 }), intent({ id: "pi_named", created: 100 })],
        complete: true,
        ...NOTHING_RECORDED,
      }),
    ).toMatchObject({ kind: "in_flight", matchedBy: "invoice", intentId: "pi_named" });
    expect(
      decideInFlightCharge({
        invoiceId: INVOICE, crmCustomerId: CUSTOMER,
        intents: [intent({ id: "pi_done", status: "succeeded", created: 900 }), batch({ created: 100 })],
        complete: false,
        invoiceStampIntentId: null,
        recordedIntentIds: null,
      }),
    ).toMatchObject({ kind: "in_flight", state: "clearing", matchedBy: "customer", intentId: "pi_batch" });
  });

  it("the scan keeps listing past a batch, so a debit that names this invoice is still the one reported", async () => {
    const calls: string[] = [];
    const d = await scanForInFlightInvoicePayment({
      invoiceId: INVOICE, crmCustomerId: CUSTOMER,
      customerIds: ["cus_saved", "cus_portal"],
      createdGte: 0,
      listPage: async (customer) => {
        calls.push(customer);
        return customer === "cus_saved"
          ? { data: [batch()], has_more: false }
          : { data: [intent({ id: "pi_portal" })], has_more: false };
      },
      invoiceStampIntentId: null,
      readRecordedIntentIds: async () => [],
    });
    expect(calls).toEqual(["cus_saved", "cus_portal"]);
    expect(d).toMatchObject({ kind: "in_flight", matchedBy: "invoice", intentId: "pi_portal" });
  });

  it("a batch found refuses without the ledger, even when the ledger is down or the scan is cut short", async () => {
    let ledgerReads = 0;
    const d = await scanForInFlightInvoicePayment({
      invoiceId: INVOICE, crmCustomerId: CUSTOMER,
      customerIds: ["cus_saved"],
      createdGte: 0,
      maxPages: 1,
      listPage: async () => ({ data: [batch(), intent({ id: "pi_done", status: "succeeded" })], has_more: true }),
      invoiceStampIntentId: null,
      readRecordedIntentIds: async () => {
        ledgerReads++;
        throw new Error("ledger down");
      },
    });
    expect(ledgerReads).toBe(0);
    expect(d).toMatchObject({ kind: "in_flight", state: "clearing", matchedBy: "customer", intentId: "pi_batch" });
  });
});

describe("a Collect Payment link names the invoices it pays in its allocation list", () => {
  // What manage-invoices' collect_payment Checkout branch now puts on the
  // session's PaymentIntent (payment_intent_data.metadata): $140.00 for this
  // invoice and $60.50 for another, with no invoice_id.
  const linkMetadata = (over: Record<string, string> = {}): Record<string, string> => ({
    type: "invoice_payment_batch",
    customer_id: CUSTOMER,
    base_amount_cents: "20050",
    surcharge_cents: "0",
    alloc_count: "1",
    alloc_0: `${INVOICE}:14000,inv-2:6050`,
    ...over,
  });
  const link = (over: Partial<IntentSummary> = {}): IntentSummary =>
    intent({ id: "pi_link", amount: 20_050, metadata: linkMetadata(), ...over });

  it("while it clears it refuses a charge on this invoice, at this invoice's share", () => {
    expect(
      decideInFlightCharge({ invoiceId: INVOICE, crmCustomerId: CUSTOMER, intents: [link()], complete: true, ...NOTHING_RECORDED }),
    ).toEqual({
      kind: "in_flight",
      state: "clearing",
      matchedBy: "invoice",
      intentId: "pi_link",
      cents: 14_000,
      isAch: true,
      created: 1_000,
    });
  });

  it("and not on an invoice of the customer it does not pay", () => {
    expect(
      decideInFlightCharge({ invoiceId: "inv-3", crmCustomerId: CUSTOMER, intents: [link()], complete: true, ...NOTHING_RECORDED }),
    ).toEqual({ kind: "clear" });
  });

  it("once it has succeeded it refuses until the webhook has booked it or stamped it on the invoice", () => {
    const paid = link({ status: "succeeded", payment_method_types: ["card"] });
    expect(
      decideInFlightCharge({ invoiceId: INVOICE, crmCustomerId: CUSTOMER, intents: [paid], complete: true, ...NOTHING_RECORDED }),
    ).toMatchObject({ kind: "in_flight", state: "unrecorded", matchedBy: "invoice", intentId: "pi_link", cents: 14_000, isAch: false });
    expect(
      decideInFlightCharge({
        invoiceId: INVOICE, crmCustomerId: CUSTOMER, intents: [paid], complete: true,
        invoiceStampIntentId: null, recordedIntentIds: new Set(["pi_link"]),
      }),
    ).toEqual({ kind: "clear" });
    expect(
      decideInFlightCharge({
        invoiceId: INVOICE, crmCustomerId: CUSTOMER, intents: [paid], complete: true,
        invoiceStampIntentId: "pi_link", recordedIntentIds: new Set<string>(),
      }),
    ).toEqual({ kind: "clear" });
  });

  it("a failed or abandoned link payment refuses nothing", () => {
    for (const status of ["requires_payment_method", "canceled"]) {
      expect(
        decideInFlightCharge({ invoiceId: INVOICE, crmCustomerId: CUSTOMER, intents: [link({ status })], complete: true, ...NOTHING_RECORDED }),
        status,
      ).toEqual({ kind: "clear" });
    }
  });

  it("a saved-method debit, which carries no list, still refuses on every invoice of the customer only while it clears", () => {
    const saved = intent({
      id: "pi_saved",
      metadata: { type: "invoice_payment_batch", customer_id: CUSTOMER, base_amount_cents: "14000", surcharge_cents: "0" },
    });
    expect(
      decideInFlightCharge({ invoiceId: "inv-3", crmCustomerId: CUSTOMER, intents: [saved], complete: true, ...NOTHING_RECORDED }),
    ).toMatchObject({ kind: "in_flight", matchedBy: "customer", intentId: "pi_saved" });
    expect(
      decideInFlightCharge({
        invoiceId: "inv-3", crmCustomerId: CUSTOMER, intents: [{ ...saved, status: "succeeded" }], complete: true, ...NOTHING_RECORDED,
      }),
    ).toEqual({ kind: "clear" });
  });

  it("the scan stops at a clearing link payment for this invoice without reading the ledger", async () => {
    let ledgerReads = 0;
    const d = await scanForInFlightInvoicePayment({
      invoiceId: INVOICE, crmCustomerId: CUSTOMER,
      customerIds: ["cus_link"],
      createdGte: 0,
      invoiceStampIntentId: null,
      listPage: async () => ({ data: [link()], has_more: true }),
      readRecordedIntentIds: async () => {
        ledgerReads++;
        return [];
      },
    });
    expect(d).toMatchObject({ kind: "in_flight", state: "clearing", matchedBy: "invoice", intentId: "pi_link" });
    expect(ledgerReads).toBe(0);
  });
});

describe("scanForInFlightInvoicePayment", () => {
  type Page = { data: IntentSummary[]; has_more: boolean };
  /** No stamp, and a ledger that has booked nothing. */
  const NO_LEDGER = { invoiceStampIntentId: null, readRecordedIntentIds: async (): Promise<string[]> => [] };
  /** A ledger that has booked every intent it is asked about. */
  const ALL_BOOKED = { invoiceStampIntentId: null, readRecordedIntentIds: async (ids: string[]): Promise<string[]> => ids };

  const fakeLister = (pages: Record<string, Page[]>) => {
    const calls: Array<{ customer: string; startingAfter: string | undefined }> = [];
    const listPage = async (customer: string, startingAfter: string | undefined): Promise<Page> => {
      calls.push({ customer, startingAfter });
      const perCustomer = pages[customer] ?? [{ data: [], has_more: false }];
      const index = calls.filter((c) => c.customer === customer).length - 1;
      return perCustomer[index] ?? { data: [], has_more: false };
    };
    return { calls, listPage };
  };

  it("lists each real customer once, skipping empty and duplicate ids", async () => {
    const { calls, listPage } = fakeLister({});
    const d = await scanForInFlightInvoicePayment({
      invoiceId: INVOICE, crmCustomerId: CUSTOMER,
      customerIds: ["cus_a", null, undefined, "", "cus_a", "cus_b"],
      createdGte: 0,
      listPage,
      ...NO_LEDGER,
    });
    expect(d).toEqual({ kind: "clear" });
    expect(calls.map((c) => c.customer)).toEqual(["cus_a", "cus_b"]);
  });

  it("finds a portal payment on the second customer", async () => {
    const { listPage } = fakeLister({
      cus_b: [{ data: [intent({ id: "pi_portal" })], has_more: false }],
    });
    const d = await scanForInFlightInvoicePayment({
      invoiceId: INVOICE, crmCustomerId: CUSTOMER,
      customerIds: ["cus_a", "cus_b"],
      createdGte: 0,
      listPage,
      ...NO_LEDGER,
    });
    expect(d).toMatchObject({ kind: "in_flight", intentId: "pi_portal" });
  });

  it("pages with starting_after set to the last id of the previous page", async () => {
    const { calls, listPage } = fakeLister({
      cus_a: [
        { data: [intent({ id: "pi_1", status: "succeeded" }), intent({ id: "pi_2", status: "succeeded" })], has_more: true },
        { data: [intent({ id: "pi_3" })], has_more: false },
      ],
    });
    const d = await scanForInFlightInvoicePayment({ invoiceId: INVOICE, crmCustomerId: CUSTOMER, customerIds: ["cus_a"], createdGte: 0, listPage, ...ALL_BOOKED });
    expect(calls).toEqual([
      { customer: "cus_a", startingAfter: undefined },
      { customer: "cus_a", startingAfter: "pi_2" },
    ]);
    expect(d).toMatchObject({ kind: "in_flight", intentId: "pi_3" });
  });

  it("stops at the page cap and answers unknown rather than clear", async () => {
    const endless: Page = { data: [intent({ status: "succeeded" })], has_more: true };
    const { calls, listPage } = fakeLister({ cus_a: [endless, endless, endless, endless] });
    const d = await scanForInFlightInvoicePayment({
      invoiceId: INVOICE, crmCustomerId: CUSTOMER,
      customerIds: ["cus_a"],
      createdGte: 0,
      maxPages: 2,
      listPage,
      ...ALL_BOOKED,
    });
    expect(calls).toHaveLength(2);
    expect(d).toEqual({ kind: "unknown" });
  });

  it("stops listing at the first match", async () => {
    const { calls, listPage } = fakeLister({
      cus_a: [{ data: [intent()], has_more: true }],
    });
    await scanForInFlightInvoicePayment({ invoiceId: INVOICE, crmCustomerId: CUSTOMER, customerIds: ["cus_a", "cus_b"], createdGte: 0, listPage, ...NO_LEDGER });
    expect(calls).toHaveLength(1);
  });

  it("does not stop at a succeeded match, because a clearing one may follow", async () => {
    const { calls, listPage } = fakeLister({
      cus_a: [{ data: [intent({ id: "pi_done", status: "succeeded", created: 900 })], has_more: false }],
      cus_b: [{ data: [intent({ id: "pi_clearing", created: 100 })], has_more: false }],
    });
    const d = await scanForInFlightInvoicePayment({
      invoiceId: INVOICE, crmCustomerId: CUSTOMER,
      customerIds: ["cus_a", "cus_b"],
      createdGte: 0,
      listPage,
      ...NO_LEDGER,
    });
    expect(calls.map((c) => c.customer)).toEqual(["cus_a", "cus_b"]);
    expect(d).toMatchObject({ kind: "in_flight", state: "clearing", intentId: "pi_clearing" });
  });

  it("a failed list is not a clear answer: the error reaches the caller", async () => {
    const listPage = async (): Promise<Page> => {
      throw new Error("stripe down");
    };
    await expect(
      scanForInFlightInvoicePayment({ invoiceId: INVOICE, crmCustomerId: CUSTOMER, customerIds: ["cus_a"], createdGte: 0, listPage, ...NO_LEDGER }),
    ).rejects.toThrow("stripe down");
  });

  it("reads the ledger only when an unstamped succeeded intent for this invoice turned up", async () => {
    const asked: string[][] = [];
    const { listPage } = fakeLister({
      cus_a: [
        {
          data: [
            intent({ id: "pi_other", status: "succeeded", metadata: { invoice_id: "inv-2" } }),
            intent({ id: "pi_stamped", status: "succeeded" }),
            intent({ id: "pi_failed", status: "requires_payment_method" }),
          ],
          has_more: false,
        },
      ],
    });
    const d = await scanForInFlightInvoicePayment({
      invoiceId: INVOICE, crmCustomerId: CUSTOMER,
      customerIds: ["cus_a"],
      createdGte: 0,
      listPage,
      invoiceStampIntentId: "pi_stamped",
      readRecordedIntentIds: async (ids) => {
        asked.push(ids);
        return [];
      },
    });
    expect(d).toEqual({ kind: "clear" });
    expect(asked).toEqual([]);
  });

  it("asks the ledger about exactly those intents, a hundred at a time", async () => {
    const ids = Array.from({ length: 250 }, (_, n) => `pi_${n}`);
    const asked: string[][] = [];
    const { listPage } = fakeLister({
      cus_a: [
        {
          data: [
            ...ids.map((id, n) => intent({ id, status: "succeeded", created: n })),
            intent({ id: "pi_other", status: "succeeded", metadata: { invoice_id: "inv-2" } }),
          ],
          has_more: false,
        },
      ],
    });
    const d = await scanForInFlightInvoicePayment({
      invoiceId: INVOICE, crmCustomerId: CUSTOMER,
      customerIds: ["cus_a"],
      createdGte: 0,
      listPage,
      invoiceStampIntentId: null,
      readRecordedIntentIds: async (chunk) => {
        asked.push(chunk);
        return chunk;
      },
    });
    expect(asked.map((c) => c.length)).toEqual([100, 100, 50]);
    expect(asked.flat().sort()).toEqual([...ids].sort());
    expect(d).toEqual({ kind: "clear" });
  });

  it("a failed ledger read is not a clear answer: the error reaches the caller", async () => {
    const { listPage } = fakeLister({ cus_a: [{ data: [intent({ status: "succeeded" })], has_more: false }] });
    await expect(
      scanForInFlightInvoicePayment({
        invoiceId: INVOICE, crmCustomerId: CUSTOMER,
        customerIds: ["cus_a"],
        createdGte: 0,
        listPage,
        invoiceStampIntentId: null,
        readRecordedIntentIds: async () => {
          throw new Error("ledger down");
        },
      }),
    ).rejects.toThrow("ledger down");
  });

  it("looks back thirty days and five pages by default", () => {
    expect(IN_FLIGHT_LOOKBACK_SECONDS).toBe(30 * 24 * 60 * 60);
    expect(IN_FLIGHT_MAX_PAGES).toBe(5);
  });
});

describe("a second Charge ACH is refused while the first debit is outstanding", () => {
  const TWO_DAYS_AGO = Math.floor(Date.now() / 1000) - 2 * 24 * 60 * 60;
  // The intent auto_charge itself mints for a $140.00 balance on a saved bank
  // account (see the metadata in manage-invoices' auto_charge).
  const firstDebit = (status: string): IntentSummary => ({
    id: "pi_first_debit",
    status,
    amount: 14_000,
    created: TWO_DAYS_AGO,
    metadata: {
      invoice_id: INVOICE,
      customer_id: "cust-1",
      base_amount_cents: "14000",
      surcharge_cents: "0",
      fee_on_invoice: "1",
      source: "autopay",
      payment_type: "ach",
    },
    payment_method_types: ["us_bank_account"],
  });
  const scan = (status: string, booked: string[]) =>
    scanForInFlightInvoicePayment({
      invoiceId: INVOICE, crmCustomerId: CUSTOMER,
      customerIds: ["cus_autopay", "cus_portal"],
      createdGte: Math.floor(Date.now() / 1000) - IN_FLIGHT_LOOKBACK_SECONDS,
      listPage: async (customer) =>
        customer === "cus_autopay" ? { data: [firstDebit(status)], has_more: false } : { data: [], has_more: false },
      invoiceStampIntentId: null,
      readRecordedIntentIds: async (ids) => ids.filter((id) => booked.includes(id)),
    });

  it("while the debit is processing", async () => {
    const d = await scan("processing", []);
    expect(d).toMatchObject({ kind: "in_flight", state: "clearing", intentId: "pi_first_debit", cents: 14_000, isAch: true });
    if (d.kind === "clear") throw new Error("expected a refusal");
    const r = inFlightChargeRefusal(d, 1042);
    expect(r.status).toBe(409);
    expect(r.code).toBe("payment_in_flight");
    expect(r.error).toContain("$140.00");
  });

  it("once it has settled but before the webhook has booked it", async () => {
    const d = await scan("succeeded", []);
    expect(d).toMatchObject({ kind: "in_flight", state: "unrecorded", intentId: "pi_first_debit", cents: 14_000 });
    if (d.kind === "clear") throw new Error("expected a refusal");
    const r = inFlightChargeRefusal(d, 1042);
    expect(r.status).toBe(409);
    expect(r.code).toBe("payment_in_flight");
  });

  it("while a Collect Payment debit from the saved bank account is processing, though it names no invoice", async () => {
    // What collect_payment's saved-method branch mints for the same $140.00,
    // on the same Stripe customer, and answers "Payment processing" about.
    const collectPaymentDebit: IntentSummary = {
      id: "pi_collect_payment",
      status: "processing",
      amount: 14_000,
      created: TWO_DAYS_AGO,
      metadata: { type: "invoice_payment_batch", customer_id: "cust-1", base_amount_cents: "14000", surcharge_cents: "0" },
      payment_method_types: ["us_bank_account"],
    };
    const d = await scanForInFlightInvoicePayment({
      invoiceId: INVOICE, crmCustomerId: "cust-1",
      customerIds: ["cus_autopay", "cus_portal"],
      createdGte: Math.floor(Date.now() / 1000) - IN_FLIGHT_LOOKBACK_SECONDS,
      listPage: async (customer) =>
        customer === "cus_autopay" ? { data: [collectPaymentDebit], has_more: false } : { data: [], has_more: false },
      invoiceStampIntentId: null,
      readRecordedIntentIds: async () => [],
    });
    expect(d).toMatchObject({ kind: "in_flight", state: "clearing", matchedBy: "customer", intentId: "pi_collect_payment", cents: 14_000 });
    if (d.kind === "clear") throw new Error("expected a refusal");
    const r = inFlightChargeRefusal(d, 1042);
    expect(r.status).toBe(409);
    expect(r.code).toBe("payment_in_flight");
  });

  it("while a Collect Payment link's bank debit is processing on the Stripe customer found by the payer's email", async () => {
    // The office sent a payment link for $140.00 and the homeowner paid by
    // bank. collect_payment resolved the Stripe customer by email, which is
    // neither the autopay method's nor the invoice's, and the intent carries
    // only the batch metadata. The invoice page never saw a charge submitted.
    const linkDebit: IntentSummary = {
      id: "pi_link_debit",
      status: "processing",
      amount: 14_000,
      created: TWO_DAYS_AGO,
      metadata: {
        type: "invoice_payment_batch",
        customer_id: "cust-1",
        base_amount_cents: "14000",
        surcharge_cents: "0",
        alloc_count: "1",
        alloc_0: `${INVOICE}:14000`,
      },
      payment_method_types: ["us_bank_account"],
    };
    const d = await scanForInFlightInvoicePayment({
      invoiceId: INVOICE, crmCustomerId: "cust-1",
      customerIds: ["cus_autopay", "cus_portal", "cus_by_email"],
      createdGte: Math.floor(Date.now() / 1000) - IN_FLIGHT_LOOKBACK_SECONDS,
      listPage: async (customer) =>
        customer === "cus_by_email" ? { data: [linkDebit], has_more: false } : { data: [], has_more: false },
      invoiceStampIntentId: null,
      readRecordedIntentIds: async () => [],
    });
    expect(d).toMatchObject({ kind: "in_flight", state: "clearing", matchedBy: "invoice", intentId: "pi_link_debit", cents: 14_000, isAch: true });
    if (d.kind === "clear") throw new Error("expected a refusal");
    const r = inFlightChargeRefusal(d, 1042);
    expect(r.status).toBe(409);
    expect(r.code).toBe("payment_in_flight");
    expect(r.error).toContain("$140.00");
    expect(r.error).toContain("invoice #1042");
  });

  it("but not once it is booked, or once it has failed", async () => {
    expect(await scan("succeeded", ["pi_first_debit"])).toEqual({ kind: "clear" });
    expect(await scan("requires_payment_method", [])).toEqual({ kind: "clear" });
  });
});

describe("inFlightChargeRefusal", () => {
  it("names the amount, the invoice and the kind of payment, and says nothing was charged", () => {
    const bank = inFlightChargeRefusal(
      { kind: "in_flight", state: "clearing", matchedBy: "invoice", intentId: "pi_1", cents: 12_345, isAch: true, created: 1 },
      1042,
    );
    expect(bank.status).toBe(409);
    expect(bank.code).toBe("payment_in_flight");
    expect(bank.error).toContain("$123.45");
    expect(bank.error).toContain("#1042");
    expect(bank.error).toMatch(/bank payment/);
    expect(bank.error).toMatch(/business days/);
    expect(bank.error).toMatch(/Nothing was charged/);

    const card = inFlightChargeRefusal(
      { kind: "in_flight", state: "clearing", matchedBy: "invoice", intentId: "pi_1", cents: 500, isAch: false, created: 1 },
      "77",
    );
    expect(card.error).toMatch(/card payment of \$5\.00 for invoice #77/);
    expect(card.error).not.toMatch(/business days/);
  });

  it("a payment that went through but is not recorded says so, and still says nothing was charged", () => {
    const r = inFlightChargeRefusal(
      { kind: "in_flight", state: "unrecorded", matchedBy: "invoice", intentId: "pi_1", cents: 14_000, isAch: true, created: 1 },
      1042,
    );
    expect(r.status).toBe(409);
    expect(r.code).toBe("payment_in_flight");
    expect(r.error).toMatch(/went through/);
    expect(r.error).toMatch(/nothing was charged/i);
    expect(r.error).toContain("$140.00");
    expect(r.error).toContain("#1042");
    expect(r.error).toMatch(/bank payment/);
    expect(r.error).not.toMatch(/still clearing/);
  });

  it("a batch debit is worded for the customer, says it names no invoice, and still says nothing was charged", () => {
    const r = inFlightChargeRefusal(
      { kind: "in_flight", state: "clearing", matchedBy: "customer", intentId: "pi_1", cents: 14_000, isAch: true, created: 1 },
      1042,
    );
    expect(r.status).toBe(409);
    expect(r.code).toBe("payment_in_flight");
    expect(r.error).toMatch(/bank payment of \$140\.00 for this customer is still clearing/);
    expect(r.error).toMatch(/does not say which invoices/);
    expect(r.error).toContain("#1042");
    expect(r.error).toMatch(/business days/);
    expect(r.error).toMatch(/Nothing was charged/);
    expect(r.error).not.toMatch(/for invoice #1042 is still clearing/);
  });

  it("an incomplete check refuses with its own code", () => {
    const r = inFlightChargeRefusal({ kind: "unknown" }, null);
    expect(r.status).toBe(409);
    expect(r.code).toBe("in_flight_check_incomplete");
    expect(r.error).toMatch(/nothing was charged/);
  });
});

describe("auto_charge looks for a payment in flight before it issues a draft or charges", () => {
  const HERE = path.dirname(fileURLToPath(import.meta.url));
  const ROOT = path.resolve(HERE, "..", "..", "..");
  const src = readFileSync(path.join(ROOT, "supabase/functions/manage-invoices/index.ts"), "utf8").replace(/\r\n/g, "\n");
  const start = src.indexOf('if (action === "auto_charge") {');
  const end = src.indexOf('if (action === "collect_payment") {');
  const block = src.slice(start, end);
  const at = (needle: string) => {
    const i = block.indexOf(needle);
    expect(i, `\`${needle}\` not found in auto_charge`).toBeGreaterThanOrEqual(0);
    return i;
  };

  it("finds the action", () => {
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    expect(src).toContain('from "../_shared/invoice-in-flight.ts"');
  });

  it("checks Connect first, so a tenant without it keeps getting that refusal", () => {
    expect(at("assertStripeReady();")).toBeLessThan(at("scanForInFlightInvoicePayment("));
  });

  it("scans both customers with a consistent list read, before the draft is issued and before the intent", () => {
    const scan = at("scanForInFlightInvoicePayment(");
    expect(scan).toBeLessThan(at("issueDraftsForCharge("));
    expect(scan).toBeLessThan(at("stripe.paymentIntents.create("));
    at("pm.stripe_customer_id,\n            inv.stripe_customer_id,");
    at("stripe.paymentIntents.list(");
    at("IN_FLIGHT_LOOKBACK_SECONDS");
    expect(at("inFlightChargeRefusal(")).toBeLessThan(at("issueDraftsForCharge("));
  });

  it("gives the scan the invoice's CRM customer, so a Collect Payment debit that names no invoice is matched", () => {
    at("crmCustomerId: inv.customer_id");
  });

  it("lists the Stripe customer of every saved method the customer has, read inside the check and before the draft", () => {
    const scan = at("scanForInFlightInvoicePayment(");
    // Collect Payment can debit any saved method, not only the autopay one, and
    // each may sit on its own Stripe customer.
    const read = block.indexOf('.select("stripe_customer_id")');
    expect(read, "a read of every saved method's Stripe customer").toBeGreaterThanOrEqual(0);
    const readStart = block.lastIndexOf('.from("customer_payment_methods")', read);
    expect(readStart).toBeGreaterThan(at("assertStripeReady();"));
    expect(readStart).toBeGreaterThan(at("let inFlight: InFlightDecision;"));
    expect(readStart).toBeLessThan(scan);
    const readBlock = block.slice(readStart, scan);
    expect(readBlock).toContain('.eq("customer_id", inv.customer_id)');
    expect(readBlock).toContain('.eq("company_id", companyId)');
    expect(readBlock).not.toContain('.eq("autopay_enabled"');
    expect(readBlock).toMatch(/if \(savedMethodsErr\) throw savedMethodsErr;/);
    at("...savedStripeCustomerIds,");
  });

  it("lists the Stripe customers a Collect Payment link can sit on, read inside the check and before the draft", () => {
    const scan = at("scanForInFlightInvoicePayment(");
    const checkStart = at("let inFlight: InFlightDecision;");
    // Every Stripe customer stamped on this customer's invoices, which is
    // where a link for a payer without an email puts its intent.
    const stamped = at(".not(\"stripe_customer_id\", \"is\", null)");
    const stampedRead = block.slice(block.lastIndexOf('.from("invoices")', stamped), stamped);
    expect(stampedRead).toContain('.eq("company_id", companyId)');
    expect(stampedRead).toContain('.eq("customer_id", inv.customer_id)');
    expect(block).toMatch(/if \(stampedInvoicesErr\) throw stampedInvoicesErr;/);
    // The customers Stripe finds by the payer's email, which collect_payment
    // resolves a link's customer by.
    const byEmail = at("stripe.customers.list({ email: payerEmail");
    for (const i of [stamped, byEmail]) {
      expect(i).toBeGreaterThan(checkStart);
      expect(i).toBeLessThan(scan);
    }
    at("...invoiceStripeCustomerIds,");
    at("...emailStripeCustomerIds,");
  });

  it("gives the scan the invoice's intent stamp and a payments ledger read, before the draft is issued", () => {
    at("invoiceStampIntentId: inv.stripe_payment_intent_id");
    at("readRecordedIntentIds");
    expect(at('.from("payments")')).toBeLessThan(at("issueDraftsForCharge("));
  });

  it("a failed Stripe or ledger read refuses with in_flight_check_incomplete instead of a 500", () => {
    expect(at('inFlightChargeRefusal({ kind: "unknown" }')).toBeLessThan(at("issueDraftsForCharge("));
    expect(block).not.toContain("Could not check whether a payment for this invoice is already clearing");
  });
});

describe("collect_payment puts a payment link's intent where auto_charge looks", () => {
  const HERE = path.dirname(fileURLToPath(import.meta.url));
  const ROOT = path.resolve(HERE, "..", "..", "..");
  const src = readFileSync(path.join(ROOT, "supabase/functions/manage-invoices/index.ts"), "utf8").replace(/\r\n/g, "\n");
  const start = src.indexOf('if (action === "collect_payment") {');
  const end = src.indexOf('if (action === "create_subscription") {');
  const block = src.slice(start, end);
  const checkoutStart = block.indexOf("// ── 3. Stripe Checkout");
  const checkout = block.slice(checkoutStart);
  const savedBranch = block.slice(block.indexOf("// ── 1. Charge a payment method already on file ──"), checkoutStart);
  const session = checkout.slice(checkout.indexOf("stripe.checkout.sessions.create("));
  const intentData = session.slice(session.indexOf("payment_intent_data: {"), session.indexOf("success_url:"));

  it("finds the Checkout branch", () => {
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    expect(checkoutStart).toBeGreaterThan(0);
    expect(intentData.length).toBeGreaterThan(0);
  });

  it("the session's PaymentIntent carries the batch type, the customer and the allocation list", () => {
    expect(intentData).toContain('type: "invoice_payment_batch"');
    expect(intentData).toContain("customer_id: payerId");
    expect(intentData).toContain("base_amount_cents: String(baseCents)");
    expect(intentData).toContain("...allocMeta");
    expect(checkout).toContain("const allocMeta = batchAllocationMetadata(");
  });

  it("and never an invoice_id, which stripe-webhook's PaymentIntent handler would credit a second time", () => {
    expect(intentData).not.toMatch(/\binvoice_id\b/);
  });

  it("keeps saving the method opt-in, for a payer found by email, inside the same payment_intent_data", () => {
    expect(intentData).toContain('...(save_payment_method && payerStripeId ? { setup_future_usage: "off_session" as const } : {})');
    expect(session.match(/payment_intent_data/g)).toHaveLength(1);
  });

  it("always names a Stripe customer, stamped on invoices that have none before the drafts are issued and the link exists", () => {
    expect(session).toContain("customer: sessionStripeId,");
    expect(session).not.toContain("customer_email:");
    const resolve = checkout.indexOf("const sessionStripeId = payerStripeId ??");
    const stamp = checkout.indexOf(".update({ stripe_customer_id: sessionStripeId })");
    const issue = checkout.indexOf("issueDraftsForCharge(drafts)");
    const create = checkout.indexOf("stripe.checkout.sessions.create(");
    expect(resolve).toBeGreaterThan(0);
    expect(stamp).toBeGreaterThan(resolve);
    expect(stamp).toBeLessThan(issue);
    expect(stamp).toBeLessThan(create);
    const stampWrite = checkout.slice(stamp, checkout.indexOf("if (stampErr)", stamp));
    expect(stampWrite).toContain('.eq("company_id", companyId)');
    expect(stampWrite).toContain('.is("stripe_customer_id", null)');
    expect(checkout).toMatch(/if \(stampErr\) \{/);
  });

  it("a saved-method debit carries the allocation list and collect_payment_saved source so stripe-webhook credits it on settlement (IP-57)", () => {
    const intent = savedBranch.slice(savedBranch.indexOf("stripe.paymentIntents.create("), savedBranch.indexOf("idempotencyKey:"));
    expect(intent).toContain('type: "invoice_payment_batch"');
    expect(intent).toContain('source: "collect_payment_saved"');
    expect(intent).toContain("...savedAllocMeta");
    expect(savedBranch).toContain("const savedAllocMeta = batchAllocationMetadata(");
  });
});
