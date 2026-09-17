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
 */

const INVOICE = "inv-1";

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
        invoiceId: INVOICE,
        intents: [intent({ amount: 5_150, metadata: { invoice_id: INVOICE, base_amount_cents: "5000" } })],
        complete: true,
        ...NOTHING_RECORDED,
      }),
    ).toEqual({ kind: "in_flight", state: "clearing", intentId: "pi_1", cents: 5_000, isAch: true, created: 1_000 });
  });

  it("falls back to the intent amount, and a card intent is not ACH", () => {
    expect(
      decideInFlightCharge({
        invoiceId: INVOICE,
        intents: [intent({ amount: 4_200, payment_method_types: ["card"] })],
        complete: true,
        ...NOTHING_RECORDED,
      }),
    ).toEqual({ kind: "in_flight", state: "clearing", intentId: "pi_1", cents: 4_200, isAch: false, created: 1_000 });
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
        decideInFlightCharge({ invoiceId: INVOICE, intents: [i], complete: true, ...NOTHING_RECORDED }),
        JSON.stringify(i),
      ).toEqual({ kind: "clear" });
    }
    expect(decideInFlightCharge({ invoiceId: INVOICE, intents: [], complete: true, ...NOTHING_RECORDED })).toEqual({
      kind: "clear",
    });
  });

  it("an unfinished scan with no match is unknown, never clear", () => {
    expect(
      decideInFlightCharge({ invoiceId: INVOICE, intents: [intent({ status: "canceled" })], complete: false, ...NOTHING_RECORDED }),
    ).toEqual({ kind: "unknown" });
  });

  it("a match is in flight even when the scan was cut short", () => {
    expect(decideInFlightCharge({ invoiceId: INVOICE, intents: [intent()], complete: false, ...NOTHING_RECORDED }).kind).toBe(
      "in_flight",
    );
  });

  it("of two matches the newest wins", () => {
    const d = decideInFlightCharge({
      invoiceId: INVOICE,
      intents: [intent({ id: "pi_old", created: 100 }), intent({ id: "pi_new", created: 900 }), intent({ id: "pi_mid", created: 500 })],
      complete: true,
      ...NOTHING_RECORDED,
    });
    expect(d).toMatchObject({ kind: "in_flight", intentId: "pi_new" });
  });

  it("a manual-capture intent holding the money is clearing too", () => {
    expect(IN_FLIGHT_INTENT_STATUSES).toEqual(["processing", "requires_capture"]);
    expect(
      decideInFlightCharge({ invoiceId: INVOICE, intents: [intent({ status: "requires_capture" })], complete: true, ...NOTHING_RECORDED }),
    ).toMatchObject({ kind: "in_flight", state: "clearing", intentId: "pi_1" });
  });

  it("a succeeded intent that is neither booked in payments nor stamped on the invoice is unrecorded", () => {
    expect(
      decideInFlightCharge({
        invoiceId: INVOICE,
        intents: [intent({ status: "succeeded", payment_method_types: ["card"], amount: 9_630 })],
        complete: true,
        ...NOTHING_RECORDED,
      }),
    ).toEqual({ kind: "in_flight", state: "unrecorded", intentId: "pi_1", cents: 9_630, isAch: false, created: 1_000 });
  });

  it("a succeeded intent booked in payments, or stamped on the invoice, is clear", () => {
    const succeeded = intent({ status: "succeeded" });
    expect(
      decideInFlightCharge({
        invoiceId: INVOICE,
        intents: [succeeded],
        complete: true,
        invoiceStampIntentId: null,
        recordedIntentIds: new Set(["pi_1"]),
      }),
    ).toEqual({ kind: "clear" });
    expect(
      decideInFlightCharge({
        invoiceId: INVOICE,
        intents: [succeeded],
        complete: true,
        invoiceStampIntentId: "pi_1",
        recordedIntentIds: new Set(),
      }),
    ).toEqual({ kind: "clear" });
    // The stamp alone settles it, with no ledger answer at all.
    expect(
      decideInFlightCharge({ invoiceId: INVOICE, intents: [succeeded], complete: true, invoiceStampIntentId: "pi_1", recordedIntentIds: null }),
    ).toEqual({ kind: "clear" });
  });

  it("an unstamped succeeded intent with no ledger answer is unknown, never clear", () => {
    expect(
      decideInFlightCharge({
        invoiceId: INVOICE,
        intents: [intent({ status: "succeeded" })],
        complete: true,
        invoiceStampIntentId: null,
        recordedIntentIds: null,
      }),
    ).toEqual({ kind: "unknown" });
  });

  it("a clearing intent wins over a newer unrecorded one", () => {
    const intents = [intent({ id: "pi_clearing", created: 100 }), intent({ id: "pi_done", status: "succeeded", created: 900 })];
    expect(decideInFlightCharge({ invoiceId: INVOICE, intents, complete: true, ...NOTHING_RECORDED })).toMatchObject({
      kind: "in_flight",
      state: "clearing",
      intentId: "pi_clearing",
    });
    // And it still wins when the ledger was never read.
    expect(
      decideInFlightCharge({ invoiceId: INVOICE, intents, complete: true, invoiceStampIntentId: null, recordedIntentIds: null }),
    ).toMatchObject({ kind: "in_flight", state: "clearing", intentId: "pi_clearing" });
  });

  it("of two unrecorded intents the newest is reported", () => {
    expect(
      decideInFlightCharge({
        invoiceId: INVOICE,
        intents: [intent({ id: "pi_a", status: "succeeded", created: 100 }), intent({ id: "pi_b", status: "succeeded", created: 900 })],
        complete: true,
        ...NOTHING_RECORDED,
      }),
    ).toMatchObject({ kind: "in_flight", state: "unrecorded", intentId: "pi_b" });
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
      invoiceId: INVOICE,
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
      invoiceId: INVOICE,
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
    const d = await scanForInFlightInvoicePayment({ invoiceId: INVOICE, customerIds: ["cus_a"], createdGte: 0, listPage, ...ALL_BOOKED });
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
      invoiceId: INVOICE,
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
    await scanForInFlightInvoicePayment({ invoiceId: INVOICE, customerIds: ["cus_a", "cus_b"], createdGte: 0, listPage, ...NO_LEDGER });
    expect(calls).toHaveLength(1);
  });

  it("does not stop at a succeeded match, because a clearing one may follow", async () => {
    const { calls, listPage } = fakeLister({
      cus_a: [{ data: [intent({ id: "pi_done", status: "succeeded", created: 900 })], has_more: false }],
      cus_b: [{ data: [intent({ id: "pi_clearing", created: 100 })], has_more: false }],
    });
    const d = await scanForInFlightInvoicePayment({
      invoiceId: INVOICE,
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
      scanForInFlightInvoicePayment({ invoiceId: INVOICE, customerIds: ["cus_a"], createdGte: 0, listPage, ...NO_LEDGER }),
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
      invoiceId: INVOICE,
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
      invoiceId: INVOICE,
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
        invoiceId: INVOICE,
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
      invoiceId: INVOICE,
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

  it("but not once it is booked, or once it has failed", async () => {
    expect(await scan("succeeded", ["pi_first_debit"])).toEqual({ kind: "clear" });
    expect(await scan("requires_payment_method", [])).toEqual({ kind: "clear" });
  });
});

describe("inFlightChargeRefusal", () => {
  it("names the amount, the invoice and the kind of payment, and says nothing was charged", () => {
    const bank = inFlightChargeRefusal(
      { kind: "in_flight", state: "clearing", intentId: "pi_1", cents: 12_345, isAch: true, created: 1 },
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
      { kind: "in_flight", state: "clearing", intentId: "pi_1", cents: 500, isAch: false, created: 1 },
      "77",
    );
    expect(card.error).toMatch(/card payment of \$5\.00 for invoice #77/);
    expect(card.error).not.toMatch(/business days/);
  });

  it("a payment that went through but is not recorded says so, and still says nothing was charged", () => {
    const r = inFlightChargeRefusal(
      { kind: "in_flight", state: "unrecorded", intentId: "pi_1", cents: 14_000, isAch: true, created: 1 },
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
    at("pm.stripe_customer_id, inv.stripe_customer_id");
    at("stripe.paymentIntents.list(");
    at("IN_FLIGHT_LOOKBACK_SECONDS");
    expect(at("inFlightChargeRefusal(")).toBeLessThan(at("issueDraftsForCharge("));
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
