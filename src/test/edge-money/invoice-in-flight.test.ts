import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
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
 */

const INVOICE = "inv-1";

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
      }),
    ).toEqual({ kind: "in_flight", intentId: "pi_1", cents: 5_000, isAch: true, created: 1_000 });
  });

  it("falls back to the intent amount, and a card intent is not ACH", () => {
    expect(
      decideInFlightCharge({
        invoiceId: INVOICE,
        intents: [intent({ amount: 4_200, payment_method_types: ["card"] })],
        complete: true,
      }),
    ).toEqual({ kind: "in_flight", intentId: "pi_1", cents: 4_200, isAch: false, created: 1_000 });
  });

  it("anything else is clear: another invoice, a finished or failed intent, no metadata", () => {
    const clear = [
      intent({ metadata: { invoice_id: "inv-2" } }),
      intent({ status: "succeeded" }),
      intent({ status: "canceled" }),
      intent({ status: "requires_payment_method" }),
      intent({ metadata: null }),
      intent({ metadata: undefined }),
    ];
    for (const i of clear) {
      expect(decideInFlightCharge({ invoiceId: INVOICE, intents: [i], complete: true }), JSON.stringify(i)).toEqual({
        kind: "clear",
      });
    }
    expect(decideInFlightCharge({ invoiceId: INVOICE, intents: [], complete: true })).toEqual({ kind: "clear" });
  });

  it("an unfinished scan with no match is unknown, never clear", () => {
    expect(decideInFlightCharge({ invoiceId: INVOICE, intents: [intent({ status: "succeeded" })], complete: false })).toEqual({
      kind: "unknown",
    });
  });

  it("a match is in flight even when the scan was cut short", () => {
    expect(decideInFlightCharge({ invoiceId: INVOICE, intents: [intent()], complete: false }).kind).toBe("in_flight");
  });

  it("of two matches the newest wins", () => {
    const d = decideInFlightCharge({
      invoiceId: INVOICE,
      intents: [intent({ id: "pi_old", created: 100 }), intent({ id: "pi_new", created: 900 }), intent({ id: "pi_mid", created: 500 })],
      complete: true,
    });
    expect(d).toMatchObject({ kind: "in_flight", intentId: "pi_new" });
  });
});

describe("scanForInFlightInvoicePayment", () => {
  type Page = { data: IntentSummary[]; has_more: boolean };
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
    });
    expect(d).toEqual({ kind: "clear" });
    expect(calls.map((c) => c.customer)).toEqual(["cus_a", "cus_b"]);
  });

  it("finds a portal payment on the second customer", async () => {
    const { listPage } = fakeLister({
      cus_b: [{ data: [intent({ id: "pi_portal" })], has_more: false }],
    });
    const d = await scanForInFlightInvoicePayment({ invoiceId: INVOICE, customerIds: ["cus_a", "cus_b"], createdGte: 0, listPage });
    expect(d).toMatchObject({ kind: "in_flight", intentId: "pi_portal" });
  });

  it("pages with starting_after set to the last id of the previous page", async () => {
    const { calls, listPage } = fakeLister({
      cus_a: [
        { data: [intent({ id: "pi_1", status: "succeeded" }), intent({ id: "pi_2", status: "succeeded" })], has_more: true },
        { data: [intent({ id: "pi_3" })], has_more: false },
      ],
    });
    const d = await scanForInFlightInvoicePayment({ invoiceId: INVOICE, customerIds: ["cus_a"], createdGte: 0, listPage });
    expect(calls).toEqual([
      { customer: "cus_a", startingAfter: undefined },
      { customer: "cus_a", startingAfter: "pi_2" },
    ]);
    expect(d).toMatchObject({ kind: "in_flight", intentId: "pi_3" });
  });

  it("stops at the page cap and answers unknown rather than clear", async () => {
    const endless: Page = { data: [intent({ status: "succeeded" })], has_more: true };
    const { calls, listPage } = fakeLister({ cus_a: [endless, endless, endless, endless] });
    const d = await scanForInFlightInvoicePayment({ invoiceId: INVOICE, customerIds: ["cus_a"], createdGte: 0, maxPages: 2, listPage });
    expect(calls).toHaveLength(2);
    expect(d).toEqual({ kind: "unknown" });
  });

  it("stops listing at the first match", async () => {
    const { calls, listPage } = fakeLister({
      cus_a: [{ data: [intent()], has_more: true }],
    });
    await scanForInFlightInvoicePayment({ invoiceId: INVOICE, customerIds: ["cus_a", "cus_b"], createdGte: 0, listPage });
    expect(calls).toHaveLength(1);
  });

  it("a failed list is not a clear answer: the error reaches the caller", async () => {
    const listPage = async (): Promise<Page> => {
      throw new Error("stripe down");
    };
    await expect(
      scanForInFlightInvoicePayment({ invoiceId: INVOICE, customerIds: ["cus_a"], createdGte: 0, listPage }),
    ).rejects.toThrow("stripe down");
  });

  it("looks back thirty days and five pages by default", () => {
    expect(IN_FLIGHT_LOOKBACK_SECONDS).toBe(30 * 24 * 60 * 60);
    expect(IN_FLIGHT_MAX_PAGES).toBe(5);
  });
});

describe("inFlightChargeRefusal", () => {
  it("names the amount, the invoice and the kind of payment, and says nothing was charged", () => {
    const bank = inFlightChargeRefusal({ kind: "in_flight", intentId: "pi_1", cents: 12_345, isAch: true, created: 1 }, 1042);
    expect(bank.status).toBe(409);
    expect(bank.code).toBe("payment_in_flight");
    expect(bank.error).toContain("$123.45");
    expect(bank.error).toContain("#1042");
    expect(bank.error).toMatch(/bank payment/);
    expect(bank.error).toMatch(/business days/);
    expect(bank.error).toMatch(/Nothing was charged/);

    const card = inFlightChargeRefusal({ kind: "in_flight", intentId: "pi_1", cents: 500, isAch: false, created: 1 }, "77");
    expect(card.error).toMatch(/card payment of \$5\.00 for invoice #77/);
    expect(card.error).not.toMatch(/business days/);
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
});
