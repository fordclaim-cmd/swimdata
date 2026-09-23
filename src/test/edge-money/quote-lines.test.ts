import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  OPTIONAL_QUOTE_LINE_PREFIX,
  billableQuoteLines,
  isOptionalQuoteLine,
  quoteDisplayNumber,
  quoteLineParts,
  quoteTotalsBreakdown,
  splitQuoteLineDescription,
  optionalQuoteLines,
  quoteAddOnDescription,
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
 * supabase/functions/_shared/quote-lines.ts, and the last test below holds
 * InvoiceCreate to it. The deposit credit that prefill adds is tested in
 * job-invoice-money.test.ts.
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

describe("optionalQuoteLines and quoteAddOnDescription (IP-56)", () => {
  it("the add-ons are exactly the lines billableQuoteLines leaves out, in order and as the same rows", () => {
    const sold: Line = { description: "Pump rebuild: labor and seals", unit_amount: 20000 };
    const heater: Line = { description: "[OPTIONAL] Gas heater: install", unit_amount: 25000 };
    const pump: Line = { description: "[OPTIONAL] Heat pump: install", unit_amount: 40000 };
    const lines = [heater, sold, pump];
    const addOns = optionalQuoteLines(lines);
    expect(addOns).toEqual([heater, pump]);
    expect(addOns[0]).toBe(heater);
    expect([...addOns, ...billableQuoteLines(lines)]).toHaveLength(lines.length);
    expect(optionalQuoteLines<Line>(null)).toEqual([]);
  });

  it("an add-on's name is its description without the one leading prefix; a second one in the body stays", () => {
    expect(quoteAddOnDescription("[OPTIONAL] Gas heater: install")).toBe("Gas heater: install");
    expect(quoteAddOnDescription("[OPTIONAL] Heater: see [OPTIONAL] bypass kit")).toBe("Heater: see [OPTIONAL] bypass kit");
    expect(quoteAddOnDescription("[OPTIONAL] [OPTIONAL] x")).toBe("[OPTIONAL] x");
    expect(quoteAddOnDescription("Pump rebuild")).toBe("Pump rebuild");
    expect(quoteAddOnDescription(null)).toBe("");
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
});

describe("how the portal shows a quote line and its totals (QT-23)", () => {
  it("quoteLineParts strips the storage prefix and splits the name from the detail on the first ': '", () => {
    expect(quoteLineParts("[OPTIONAL] Heater: upgrade")).toEqual({ name: "Heater", detail: "upgrade", optional: true });
    expect(quoteLineParts("Filter: clean")).toEqual({ name: "Filter", detail: "clean", optional: false });
    // A colon with no space after it is part of the name, not the separator.
    expect(quoteLineParts("Pump 2:1 Ratio: mounted")).toEqual({ name: "Pump 2:1 Ratio", detail: "mounted", optional: false });
    // Only the leading prefix is storage; a second one is the office's own text.
    expect(quoteLineParts("[OPTIONAL] Heater: [OPTIONAL] bypass")).toEqual({
      name: "Heater",
      detail: "[OPTIONAL] bypass",
      optional: true,
    });
    expect(quoteLineParts("Chlorine")).toEqual({ name: "Chlorine", detail: "", optional: false });
    expect(quoteLineParts(null)).toEqual({ name: "", detail: "", optional: false });
  });

  it("quoteDisplayNumber is the office's padded quote number, and an id prefix only when there is none", () => {
    expect(quoteDisplayNumber(824, "82fdd4e2-7eaa")).toBe("824");
    expect(quoteDisplayNumber(7, "82fdd4e2-7eaa")).toBe("007");
    expect(quoteDisplayNumber("12", "82fdd4e2-7eaa")).toBe("012");
    expect(quoteDisplayNumber(null, "82fdd4e2-7eaa")).toBe("82FDD4E2");
    expect(quoteDisplayNumber(undefined, "abcdef12-0000")).toBe("ABCDEF12");
  });

  it("quoteTotalsBreakdown rebuilds the writers' subtotal, discount and tax, leaving the optional add-on out", () => {
    const lines = [
      { description: "Pump: rebuild", amount: 40000 },
      { description: "[OPTIONAL] Heater: upgrade", amount: 15000 },
    ];
    expect(quoteTotalsBreakdown({ lines, amountTotalCents: 39600, discountCents: 4000, taxRate: 10 })).toEqual({
      subtotalCents: 40000,
      discountCents: 4000,
      taxRate: 10,
      taxCents: 3600,
      totalCents: 39600,
      reconciles: true,
    });
  });

  it("a quote whose lines do not add up to its stored total says so, rather than showing a wrong subtotal", () => {
    const b = quoteTotalsBreakdown({
      lines: [{ description: "Resurface", amount: 68000 }],
      amountTotalCents: 0,
      discountCents: 0,
      taxRate: 0,
    });
    expect(b.reconciles).toBe(false);
    expect(b.totalCents).toBe(0);
    // A missing or unreadable figure counts as zero rather than NaN.
    const junk = quoteTotalsBreakdown({
      lines: [{ description: "x", amount: null as unknown as number }],
      amountTotalCents: Number.NaN,
      discountCents: Number.NaN,
      taxRate: Number.NaN,
    });
    expect(junk).toEqual({ subtotalCents: 0, discountCents: 0, taxRate: 0, taxCents: 0, totalCents: 0, reconciles: true });
  });
});

describe("splitQuoteLineDescription (QT-31)", () => {
  it("splits the name from the description on the first ': '", () => {
    expect(splitQuoteLineDescription("Pump 2:1 Ratio: mounted on pad")).toEqual({
      name: "Pump 2:1 Ratio",
      description: "mounted on pad",
      optional: false,
    });
  });

  it("an add-on loses exactly one prefix, and keeps one written in its description", () => {
    expect(splitQuoteLineDescription("[OPTIONAL] Heater: see [OPTIONAL] note")).toEqual({
      name: "Heater",
      description: "see [OPTIONAL] note",
      optional: true,
    });
  });

  it("a line with no ': ' is all name, and nothing is an empty name", () => {
    expect(splitQuoteLineDescription("Labour")).toEqual({ name: "Labour", description: "", optional: false });
    expect(splitQuoteLineDescription(null)).toEqual({ name: "", description: "", optional: false });
  });
});
