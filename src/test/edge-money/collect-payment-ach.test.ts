import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { batchAllocationMetadata, parseBatchAllocations } from "../../../supabase/functions/_shared/batch-allocations";
import {
  IN_FLIGHT_LOOKBACK_SECONDS,
  decideInFlightCharge,
  inFlightChargeRefusal,
  scanForInFlightInvoicePayment,
  type IntentSummary,
} from "../../../supabase/functions/_shared/invoice-in-flight";

/**
 * IP-57: COLLECT PAYMENT WITH A SAVED BANK ACCOUNT (ACH).
 *
 * Pins every half of the fix:
 *   1. _shared/invoice-in-flight.ts matches saved-method batch allocations
 *      naming an invoice (both clearing and succeeded-but-unrecorded) while
 *      leaving unrelated invoices of the same customer clear.
 *   2. manage-invoices collect_payment runs scanForInFlightInvoicePayment for
 *      every allocated invoice before issueDraftsForCharge in BOTH the saved
 *      method branch and the Checkout branch, returning 409 refusals.
 *   3. manage-invoices collect_payment writes compact allocation metadata and
 *      source "collect_payment_saved" on saved-method PaymentIntents, answers
 *      success:true / status:"processing" (not an error) for ACH processing,
 *      and routes instant saved-card settle() through decideIntentCredit + CAS.
 *   4. stripe-webhook credits collect_payment_saved batch intents per
 *      allocation in payment_intent.succeeded via decideIntentCredit + CAS +
 *      per-invoice payments rows carrying stripe_payment_intent_id.
 *   5. CollectPayment.tsx treats status === "processing" as submitted rather
 *      than throwing an error.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

const MANAGE_INVOICES = "supabase/functions/manage-invoices/index.ts";
const WEBHOOK = "supabase/functions/stripe-webhook/index.ts";
const COLLECT_PAGE = "src/pages/CollectPayment.tsx";

describe("IP-57: saved-method batch allocations in invoice-in-flight", () => {
  const savedAchBatch = (status: string): IntentSummary => ({
    id: "pi_saved_ach_batch",
    status,
    amount: 25_000,
    created: Math.floor(Date.now() / 1000) - 3600,
    payment_method_types: ["us_bank_account"],
    metadata: {
      type: "invoice_payment_batch",
      source: "collect_payment_saved",
      customer_id: "cust-1",
      base_amount_cents: "25000",
      surcharge_cents: "0",
      ...batchAllocationMetadata([
        { invoiceId: "inv-a", cents: 10_000 },
        { invoiceId: "inv-b", cents: 15_000 },
      ]),
    },
  });

  it("round-trips compact batch allocations", () => {
    const meta = batchAllocationMetadata([
      { invoiceId: "inv-a", cents: 10_000 },
      { invoiceId: "inv-b", cents: 15_000 },
    ]);
    expect(parseBatchAllocations(meta)).toEqual([
      { invoiceId: "inv-a", cents: 10_000 },
      { invoiceId: "inv-b", cents: 15_000 },
    ]);
  });

  it("blocks each allocated invoice while clearing and leaves other customer invoices clear", () => {
    const intent = savedAchBatch("processing");

    const dA = decideInFlightCharge({
      invoiceId: "inv-a",
      crmCustomerId: "cust-1",
      intents: [intent],
      complete: true,
      invoiceStampIntentId: null,
      recordedIntentIds: new Set(),
    });
    expect(dA).toMatchObject({
      kind: "in_flight",
      state: "clearing",
      matchedBy: "invoice",
      intentId: "pi_saved_ach_batch",
      cents: 10_000,
      isAch: true,
    });

    const dB = decideInFlightCharge({
      invoiceId: "inv-b",
      crmCustomerId: "cust-1",
      intents: [intent],
      complete: true,
      invoiceStampIntentId: null,
      recordedIntentIds: new Set(),
    });
    expect(dB).toMatchObject({
      kind: "in_flight",
      state: "clearing",
      matchedBy: "invoice",
      intentId: "pi_saved_ach_batch",
      cents: 15_000,
      isAch: true,
    });

    // An unrelated invoice of the same customer is NOT blocked because the
    // saved-method batch explicitly names its allocations.
    const dC = decideInFlightCharge({
      invoiceId: "inv-c",
      crmCustomerId: "cust-1",
      intents: [intent],
      complete: true,
      invoiceStampIntentId: null,
      recordedIntentIds: new Set(),
    });
    expect(dC).toEqual({ kind: "clear" });
  });

  it("blocks a succeeded saved-method batch invoice until its own ledger row is booked", async () => {
    const intent = savedAchBatch("succeeded");
    const scanFor = (invoiceId: string, recordedForThisInvoice: string[]) =>
      scanForInFlightInvoicePayment({
        invoiceId,
        crmCustomerId: "cust-1",
        customerIds: ["cus_saved_bank"],
        createdGte: Math.floor(Date.now() / 1000) - IN_FLIGHT_LOOKBACK_SECONDS,
        invoiceStampIntentId: null,
        listPage: async () => ({ data: [intent], has_more: false }),
        readRecordedIntentIds: async () => recordedForThisInvoice,
      });

    // inv-a is recorded; inv-b has not been recorded yet.
    expect(await scanFor("inv-a", ["pi_saved_ach_batch"])).toEqual({ kind: "clear" });
    const dB = await scanFor("inv-b", []);
    expect(dB).toMatchObject({
      kind: "in_flight",
      state: "unrecorded",
      matchedBy: "invoice",
      intentId: "pi_saved_ach_batch",
      cents: 15_000,
    });
    if (dB.kind === "clear") throw new Error("expected refusal");
    expect(inFlightChargeRefusal(dB, 2002)).toMatchObject({
      status: 409,
      code: "payment_in_flight",
    });
  });
});

describe("IP-57: manage-invoices collect_payment wiring", () => {
  const src = read(MANAGE_INVOICES);
  const start = src.indexOf('if (action === "collect_payment") {');
  const end = src.indexOf('if (action === "create_subscription") {');
  const block = src.slice(start, end);
  const savedStart = block.indexOf("// ── 1. Charge a payment method already on file ──");
  const checkoutStart = block.indexOf("// ── 3. Stripe Checkout");
  const savedBranch = block.slice(savedStart, checkoutStart);
  const checkoutBranch = block.slice(checkoutStart);

  it("selects stripe_payment_intent_id on the allocated invoices", () => {
    expect(block).toContain("stripe_payment_intent_id");
  });

  it("runs scanForInFlightInvoicePayment before issueDraftsForCharge in both saved and Checkout branches", () => {
    expect(block).toContain("scanForInFlightInvoicePayment(");
    expect(block).toContain("inFlightChargeRefusal(");

    const savedCheck = savedBranch.indexOf("refuseIfAnyAllocationInFlight(");
    const savedIssue = savedBranch.indexOf("issueDraftsForCharge(drafts)");
    expect(savedCheck).toBeGreaterThan(0);
    expect(savedCheck).toBeLessThan(savedIssue);

    const checkoutCheck = checkoutBranch.indexOf("refuseIfAnyAllocationInFlight(");
    const checkoutIssue = checkoutBranch.indexOf("issueDraftsForCharge(drafts)");
    expect(checkoutCheck).toBeGreaterThan(0);
    expect(checkoutCheck).toBeLessThan(checkoutIssue);
  });

  it("returns processing as submitted (success: true, settled: false) rather than an error", () => {
    const procIdx = savedBranch.indexOf('if (paymentIntent.status === "processing")');
    const failIdx = savedBranch.indexOf('if (paymentIntent.status !== "succeeded")');
    expect(procIdx).toBeGreaterThan(0);
    expect(procIdx).toBeLessThan(failIdx);
    const procSlice = savedBranch.slice(procIdx, failIdx);
    expect(procSlice).toContain("success: true");
    expect(procSlice).toContain("settled: false");
    expect(procSlice).toContain('status: "processing"');
    expect(procSlice).not.toContain("error:");
  });

  it("routes instant saved-method settle() through decideIntentCredit + compare-and-set", () => {
    const settleBlock = block.slice(block.indexOf("const settle = async"), savedStart);
    expect(settleBlock).toContain("decideIntentCredit(");
    expect(settleBlock).toContain('.eq("amount_paid", decision.casFrom.amount_paid)');
    expect(settleBlock).toContain('.eq("stripe_payment_intent_id", opts.paymentIntentId)');
  });
});

describe("IP-57: stripe-webhook credits settled collect_payment_saved batch intents", () => {
  const src = read(WEBHOOK);
  const start = src.indexOf('} else if (md.type === "invoice_payment_batch" && md.source === "collect_payment_saved") {');
  const end = src.indexOf("} else if (md.invoice_id) {", start);
  const branch = start >= 0 && end > start ? src.slice(start, end) : "";

  it("exists before the md.invoice_id branch and parses batch allocations", () => {
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    expect(branch).toContain("parseBatchAllocations(md)");
  });

  it("credits each allocation via decideIntentCredit, CAS, and per-invoice payments rows with stripe_payment_intent_id", () => {
    const ledgerCheck = branch.indexOf('.eq("stripe_payment_intent_id", intent.id)');
    const decide = branch.indexOf("decideIntentCredit(");
    const cas = branch.indexOf('.eq("amount_paid", decision.casFrom.amount_paid)');
    const insert = branch.indexOf('from("payments").insert({');
    expect(ledgerCheck).toBeGreaterThan(0);
    expect(decide).toBeGreaterThan(ledgerCheck);
    expect(cas).toBeGreaterThan(decide);
    expect(insert).toBeGreaterThan(0);
    expect(branch).toContain('.eq("invoice_id", inv.id)');
    expect(branch).toContain("stripe_payment_intent_id: ledger.stripe_payment_intent_id");
    expect(branch).toContain("dispatchPaymentEmails(");
  });
});

describe("IP-57: CollectPayment page handles processing as submitted", () => {
  const page = read(COLLECT_PAGE);

  it("branches on data?.status === 'processing' and shows a submitted toast without error", () => {
    const idx = page.indexOf('if (data?.status === "processing" || data?.processing === true)');
    const after = page.indexOf("const settledCents =", idx);
    expect(idx).toBeGreaterThan(0);
    expect(after).toBeGreaterThan(idx);
    const slice = page.slice(idx, after);
    expect(slice).toContain('title: "Bank payment submitted"');
    expect(slice).toContain("return;");
    expect(page).toContain('"payment_in_flight"');
  });
});
