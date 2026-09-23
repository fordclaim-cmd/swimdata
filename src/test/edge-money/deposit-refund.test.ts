import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  isDepositInvoiceDescription,
  nextDepositPaidCents,
  pickRefundedDepositQuote,
} from "../../../supabase/functions/_shared/deposit-refund";

/**
 * charge.refunded's un-credit of quotes.deposit_paid_cents, and
 * charge.dispute.created's two-column invoice lookup, were both fixed inline in
 * stripe-webhook/index.ts without a test. The Deno test file next to the
 * webhook is inert in CI (no TEST_SUPABASE_* secrets) and asserts private
 * copies. This file pins the decision the refund handler now imports, and
 * pins the shape of the dispute handler at the source level, because the one
 * thing that must never regress there is "look in BOTH columns, and say so
 * when neither has it".
 */
const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEBHOOK = path.resolve(HERE, "../../../supabase/functions/stripe-webhook/index.ts");

const q30 = { id: "aaaaaaaa-0000-4000-8000-000000000030", quote_number: 30, deposit_paid_cents: 15000 };
const q302 = { id: "bbbbbbbb-0000-4000-8000-000000000302", quote_number: 302, deposit_paid_cents: 40000 };

describe("refunded deposit: which quote, and what its ledger becomes", () => {
  it("only deposit invoices carry a quote ledger", () => {
    expect(isDepositInvoiceDescription("Deposit for Quote #30")).toBe(true);
    expect(isDepositInvoiceDescription("DEPOSIT FOR QUOTE #30 - Smith")).toBe(true);
    expect(isDepositInvoiceDescription("Monthly Pool Service")).toBe(false);
    expect(isDepositInvoiceDescription(null)).toBe(false);
    expect(isDepositInvoiceDescription(undefined)).toBe(false);
    expect(pickRefundedDepositQuote([q30], "Monthly Pool Service", 5000)).toEqual({ kind: "not_a_deposit" });
  });

  it("picks exactly the quote the description names and decrements its ledger", () => {
    const pick = pickRefundedDepositQuote([q30, q302], "Deposit for Quote #30", 5000);
    expect(pick).toEqual({ kind: "match", quote: q30, nextDepositPaidCents: 10000 });
  });

  it("does not let #30 claim #302's refund, or the reverse", () => {
    // The matcher-level case is pinned in deposit-matcher.test.ts; this is the
    // handler-level consequence: the OTHER quote is never the pick.
    const a = pickRefundedDepositQuote([q30, q302], "Deposit for Quote #302", 5000);
    expect(a.kind).toBe("match");
    if (a.kind === "match") expect(a.quote.id).toBe(q302.id);
    const b = pickRefundedDepositQuote([q30, q302], "Deposit for Quote #30", 5000);
    if (b.kind === "match") expect(b.quote.id).toBe(q30.id);
  });

  it("writes nothing when no quote matches", () => {
    expect(pickRefundedDepositQuote([q302], "Deposit for Quote #30", 5000)).toEqual({
      kind: "no_match",
      count: 0,
      quoteIds: [],
    });
    expect(pickRefundedDepositQuote([], "Deposit for Quote #30", 5000)).toMatchObject({ kind: "no_match" });
  });

  it("writes nothing when more than one quote matches -- ambiguity is not a coin toss", () => {
    const twin = { ...q30, id: "cccccccc-0000-4000-8000-000000000030" };
    const pick = pickRefundedDepositQuote([q30, twin], "Deposit for Quote #30", 5000);
    expect(pick).toEqual({ kind: "ambiguous", count: 2, quoteIds: [q30.id, twin.id] });
  });

  it("never takes the ledger below zero, and ignores a non-positive refund", () => {
    expect(nextDepositPaidCents(15000, 20000)).toBe(0);
    expect(nextDepositPaidCents(15000, 15000)).toBe(0);
    expect(nextDepositPaidCents(15000, 0)).toBe(15000);
    expect(nextDepositPaidCents(15000, -500)).toBe(15000);
    expect(nextDepositPaidCents(null, 500)).toBe(0);
    expect(nextDepositPaidCents(undefined, 500)).toBe(0);
    expect(nextDepositPaidCents(15000, Number.NaN)).toBe(15000);
    expect(nextDepositPaidCents(1000.4, 250.6)).toBe(749);
  });
});

describe("charge.dispute.created looks in both columns and says so when neither has it", () => {
  // Source-level pin. The handler's inline comment records the exact prior
  // defect: a chargeback on a portal-settled deposit (stripe_payment_intent_id
  // set, stripe_invoice_id NULL) was found by neither lookup and, with no
  // `else`, was recorded nowhere -- on the one event that carries a response
  // deadline. A refactor that drops the second column or the else branch must
  // fail here, because nothing else executes that path.
  const src = readFileSync(WEBHOOK, "utf8");
  const start = src.indexOf('case "charge.dispute.created":');
  const end = src.indexOf("break;", start);
  const handler = src.slice(start, end);

  it("is present and bounded", () => {
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
  });

  it("looks the invoice up by payment intent id AND by Stripe invoice id, in that order", () => {
    const byIntent = handler.indexOf('.eq("stripe_payment_intent_id", paymentIntentId)');
    const byInvoice = handler.indexOf('.eq("stripe_invoice_id", paymentIntentId)');
    expect(byIntent, "lookup on stripe_payment_intent_id is gone").toBeGreaterThan(-1);
    expect(byInvoice, "lookup on stripe_invoice_id is gone").toBeGreaterThan(-1);
    expect(byIntent).toBeLessThan(byInvoice);
  });

  it("scopes both lookups to the event's tenant", () => {
    expect(handler.match(/q\.eq\("company_id", eventCompanyId\)/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
  });

  it("logs, loudly, when neither column has the invoice", () => {
    expect(handler).toMatch(/NO INVOICE FOUND for payment intent/);
    expect(handler).toMatch(/response deadline/);
  });

  it("checks the row count of the note it writes", () => {
    // The note goes through appendStaffNoteToInvoice (XC-10), which checks the
    // rows its internal_notes update touched.
    expect(handler).toMatch(/appendStaffNoteToInvoice\(/);
    const helperStart = src.indexOf("async function appendStaffNoteToInvoice(");
    const helper = src.slice(helperStart, src.indexOf("async function appendNoteToQuote(", helperStart));
    expect(helperStart).toBeGreaterThan(-1);
    expect(helper).toMatch(/matched NO ROWS on invoice/);
  });
});
