import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  OPTIONAL_QUOTE_LINE_PREFIX,
  billableQuoteLines,
  isOptionalQuoteLine,
} from "../../../supabase/functions/_shared/quote-lines";

/**
 * WHICH QUOTE LINES A CUSTOMER ACTUALLY BOUGHT.
 *
 * A quote line has no "optional" column. QuoteCreate and QuoteDetail mark an
 * add-on by writing "[OPTIONAL] " in front of its description, and leave that
 * line out of quotes.amount_total. Nothing records a customer taking one up:
 * the office accepts an add-on by unticking "Mark as optional", which removes
 * the prefix. So a line that still carries it when the job is invoiced was
 * never ordered.
 *
 * Create Invoice from a job (/invoices/new?jobId=) copied every quote line onto
 * the invoice, so the customer was billed for add-ons they had declined. The
 * filter that prevented it was lost once in a merge; the rule now lives in
 * supabase/functions/_shared/quote-lines.ts, and the last two tests below hold
 * InvoiceCreate to it.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const source = (rel: string): string => readFileSync(path.join(ROOT, rel), "utf8");

interface Line {
  description: string | null;
  unit_amount: number;
}

describe("billableQuoteLines", () => {
  it("a quote's [OPTIONAL] add-on is not billable, its sold lines are, in their original order", () => {
    const sold: Line = { description: "Pump rebuild: labor and seals", unit_amount: 20000 };
    const addOn: Line = { description: "[OPTIONAL] Salt cell: upgrade", unit_amount: 3000 };
    const later: Line = { description: "Filter: clean", unit_amount: 1500 };

    const billable = billableQuoteLines([sold, addOn, later]);

    expect(billable).toEqual([sold, later]);
    // The rows themselves, untouched: the invoice prefill maps their quantity
    // and price, so a copy that dropped a field would bill the wrong amount.
    expect(billable[0]).toBe(sold);
    expect(billable[1]).toBe(later);
  });

  it("the billable lines rebuild quotes.amount_total with QuoteCreate's own formula", () => {
    const lines: Line[] = [
      { description: "Pump rebuild: labor and seals", unit_amount: 20000 },
      { description: "[OPTIONAL] Salt cell: upgrade", unit_amount: 3000 },
    ];
    const discountCents = 1000;
    const taxRate = 7;
    // QuoteCreate.tsx: subtotal of the non-optional lines, less the discount,
    // plus tax on what is left. Integer cents throughout.
    const totalOf = (rows: Line[]): number => {
      const subtotal = rows.reduce((sum, l) => sum + l.unit_amount, 0);
      return subtotal - discountCents + Math.round(((subtotal - discountCents) * taxRate) / 100);
    };

    expect(totalOf(billableQuoteLines(lines))).toBe(20330);
    // Billing every line is not the total the customer approved.
    expect(totalOf(lines)).toBe(23540);
  });

  it("only the exact storage prefix marks a line optional", () => {
    const lines: Line[] = [
      { description: "Heater: [OPTIONAL] bypass kit", unit_amount: 100 },
      { description: "[optional] Heater: x", unit_amount: 200 },
      { description: "[OPTIONAL]Heater: x", unit_amount: 300 },
      { description: "", unit_amount: 400 },
      { description: null, unit_amount: 500 },
    ];

    expect(billableQuoteLines(lines)).toEqual(lines);
    for (const line of lines) expect(isOptionalQuoteLine(line.description)).toBe(false);
    expect(isOptionalQuoteLine(undefined)).toBe(false);
    expect(isOptionalQuoteLine("[OPTIONAL] Heater: x")).toBe(true);
  });

  it("a quote whose lines are all optional bills no line, and a missing list is an empty list", () => {
    expect(
      billableQuoteLines<Line>([
        { description: "[OPTIONAL] Gas heater: install", unit_amount: 25000 },
        { description: "[OPTIONAL] Heat pump: install", unit_amount: 40000 },
      ]),
    ).toEqual([]);
    expect(billableQuoteLines<Line>(null)).toEqual([]);
    expect(billableQuoteLines<Line>(undefined)).toEqual([]);
  });

  it("OPTIONAL_QUOTE_LINE_PREFIX is the spelling the quote writers use", () => {
    expect(OPTIONAL_QUOTE_LINE_PREFIX).toBe("[OPTIONAL] ");
    const template = "`[OPTIONAL] ${li.name}";
    expect(source("src/pages/QuoteCreate.tsx")).toContain(template);
    expect(source("src/pages/QuoteDetail.tsx")).toContain(template);
  });
});

describe("Create Invoice from a job", () => {
  const invoiceCreate = source("src/pages/InvoiceCreate.tsx");

  it("the job prefill on /invoices/new goes through billableQuoteLines", () => {
    expect(invoiceCreate).toMatch(
      /import\s*\{[^}]*\bbillableQuoteLines\b[^}]*\}\s*from\s*"[./]*supabase\/functions\/_shared\/quote-lines"/,
    );
    expect(invoiceCreate).toContain("billableQuoteLines(qli)");
    expect(invoiceCreate).not.toMatch(/\bqli\.map\(/);
  });

  it("the job prefill credits the quote's own deposit even when no quote line is billable", () => {
    // A quote of nothing but optional add-ons prefills no line, yet a deposit
    // can still have been paid on it. That credit must not wait for a line.
    expect(invoiceCreate).toMatch(
      /if\s*\(\s*depositPaidCents\s*>\s*0\s*&&\s*\(\s*items\.length\s*>\s*0\s*\|\|\s*depositFromQuoteLedger\s*\)\s*\)/,
    );
    expect(invoiceCreate).toContain("Less: Deposit already paid");
  });

  it("what earlier job invoices paid is credited only beside the prefilled lines it offsets", () => {
    // depositPaidCents is either the quote's deposit or the sum paid on earlier
    // invoices for this job. The second only cancels quote lines billed again,
    // so the flag that lets a credit stand without lines must be raised in the
    // quote-ledger branch and nowhere else. Raised for the paid-invoices sum, a
    // later invoice from an options-only job would be billed short by
    // everything the customer had already paid.
    const assignments = invoiceCreate.match(/\bdepositFromQuoteLedger\s*=(?!=)[^;]*;/g) ?? [];
    expect(assignments.map((a) => a.replace(/\s+/g, " "))).toEqual([
      "depositFromQuoteLedger = false;",
      "depositFromQuoteLedger = depositPaidCents > 0;",
    ]);

    const ledgerBranch = invoiceCreate.match(
      /if\s*\(\s*depositPaidCents\s*===\s*0\s*&&\s*quote\s*\)\s*\{([^}]*)\}/,
    );
    expect(ledgerBranch?.[1]).toMatch(/depositPaidCents\s*=\s*Number\(quote\.deposit_paid_cents/);
    expect(ledgerBranch?.[1]).toContain("depositFromQuoteLedger = depositPaidCents > 0;");

    const paidInvoicesSum = invoiceCreate.match(/if\s*\(\s*paidInvoices\s*&&[^{]*\{([^}]*)\}/);
    expect(paidInvoicesSum?.[1]).toContain("depositPaidCents = paidInvoices.reduce(");
    expect(paidInvoicesSum?.[1]).not.toContain("depositFromQuoteLedger");
  });
});
