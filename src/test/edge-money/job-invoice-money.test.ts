import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  invoiceAmountDueCents,
  jobPrefillDepositCreditCents,
  type JobInvoiceStanding,
} from "@/lib/job-invoice-money";

/**
 * THE DEPOSIT CREDIT CREATE INVOICE PREFILLS FROM A JOB, AND THE TOTAL IT SAVES.
 *
 * /invoices/new?jobId= copies the job's billable quote lines onto the form and
 * adds a "Less: Deposit already paid" line. That credit has two sources, and
 * each is right only in its own case:
 *
 *   - What earlier invoices on the job were paid (status 'paid'). It cancels
 *     the quote lines the prefill bills a second time, so it is credited only
 *     beside prefilled lines.
 *   - The deposit taken on the quote (quotes.deposit_paid_cents). A quote of
 *     nothing but optional add-ons prefills no line, yet a deposit can have been
 *     paid on it, so this credit can stand alone. But only once: the first job
 *     invoice that is not void has already carried it, whether or not that
 *     invoice has been paid yet.
 *
 * Crediting the deposit again on a later invoice billed the customer short by
 * the deposit, and a form that opens with nothing but that credit sends a
 * negative invoice. Save now refuses any invoice that totals below zero before
 * manage-invoices is called, because "Review and Send" creates the Stripe
 * customer, invoice and items before the database refuses the row.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const source = (rel: string): string => readFileSync(path.join(ROOT, rel), "utf8");

const DEPOSIT = 5_000;
const inv = (status: string | null, amount_paid: number | null = 0): JobInvoiceStanding => ({ status, amount_paid });

describe("jobPrefillDepositCreditCents: beside prefilled quote lines (unchanged)", () => {
  it("the first invoice from a job credits the deposit paid on its quote", () => {
    expect(
      jobPrefillDepositCreditCents({ prefilledLineCount: 2, jobInvoices: [], quoteDepositPaidCents: DEPOSIT }),
    ).toBe(DEPOSIT);
  });

  it("once the job has paid invoices, what they were paid is the credit, and the quote deposit is not added on top", () => {
    expect(
      jobPrefillDepositCreditCents({
        prefilledLineCount: 1,
        jobInvoices: [inv("paid", 20_000), inv("paid", 3_000), inv("partial", 7_000), inv("void", 1_000)],
        quoteDepositPaidCents: DEPOSIT,
      }),
    ).toBe(23_000);
  });

  it("an earlier invoice that is not paid leaves the quote deposit as the credit beside the lines", () => {
    for (const status of ["draft", "sent", "partial", "refunded"]) {
      expect(
        jobPrefillDepositCreditCents({
          prefilledLineCount: 1,
          jobInvoices: [inv(status, status === "partial" ? 2_000 : 0)],
          quoteDepositPaidCents: DEPOSIT,
        }),
        status,
      ).toBe(DEPOSIT);
    }
  });
});

describe("jobPrefillDepositCreditCents: with no prefilled line", () => {
  it("the job's first invoice credits the quote deposit on its own", () => {
    expect(
      jobPrefillDepositCreditCents({ prefilledLineCount: 0, jobInvoices: [], quoteDepositPaidCents: DEPOSIT }),
    ).toBe(DEPOSIT);
    expect(
      jobPrefillDepositCreditCents({ prefilledLineCount: 0, jobInvoices: null, quoteDepositPaidCents: DEPOSIT }),
    ).toBe(DEPOSIT);
  });

  it("a later invoice credits nothing: any earlier invoice that is not void already carried the deposit, paid or not", () => {
    for (const status of ["draft", "sent", "partial", "refunded", "partially_refunded", "bad_debt", "paid", null]) {
      expect(
        jobPrefillDepositCreditCents({
          prefilledLineCount: 0,
          jobInvoices: [inv("void"), inv(status, 0)],
          quoteDepositPaidCents: DEPOSIT,
        }),
        String(status),
      ).toBe(0);
    }
  });

  it("what earlier invoices were paid offsets no line, so it is never credited alone", () => {
    expect(
      jobPrefillDepositCreditCents({
        prefilledLineCount: 0,
        jobInvoices: [inv("paid", 20_000)],
        quoteDepositPaidCents: DEPOSIT,
      }),
    ).toBe(0);
  });

  it("a job whose only earlier invoices were voided has billed nothing, so the replacement carries the deposit", () => {
    expect(
      jobPrefillDepositCreditCents({
        prefilledLineCount: 0,
        jobInvoices: [inv("void"), inv("void", 2_000)],
        quoteDepositPaidCents: DEPOSIT,
      }),
    ).toBe(DEPOSIT);
  });
});

describe("jobPrefillDepositCreditCents: nothing to credit", () => {
  it("no deposit and nothing paid is no credit line, however many lines are prefilled", () => {
    for (const prefilledLineCount of [0, 1]) {
      expect(jobPrefillDepositCreditCents({ prefilledLineCount, jobInvoices: [], quoteDepositPaidCents: 0 })).toBe(0);
      expect(
        jobPrefillDepositCreditCents({ prefilledLineCount, jobInvoices: undefined, quoteDepositPaidCents: null }),
      ).toBe(0);
      expect(
        jobPrefillDepositCreditCents({
          prefilledLineCount,
          jobInvoices: [inv("paid", 0), inv("paid", null)],
          quoteDepositPaidCents: undefined,
        }),
      ).toBe(0);
    }
  });
});

describe("invoiceAmountDueCents", () => {
  it("is the amount_due manage-invoices writes: quantity times each line's price in whole cents", () => {
    const lines = [
      { quantity: 1, unit_amount: 19.99 },
      { quantity: 3, unit_amount: 0.1 },
      { quantity: 1, unit_amount: -5 },
    ];
    // InvoiceCreate sends unit_amount as Math.round(dollars * 100); manage-invoices
    // create sums quantity * unit_amount.
    const wire = lines.map((l) => ({ quantity: l.quantity, unit_amount: Math.round(l.unit_amount * 100) }));
    expect(invoiceAmountDueCents(lines)).toBe(wire.reduce((sum, l) => sum + l.quantity * l.unit_amount, 0));
    expect(invoiceAmountDueCents(lines)).toBe(1_529);
  });

  it("a form that is only the deposit credit totals below zero", () => {
    expect(invoiceAmountDueCents([{ quantity: 1, unit_amount: -50 }])).toBe(-5_000);
    expect(invoiceAmountDueCents([])).toBe(0);
  });
});

describe("Create Invoice uses these rules", () => {
  const invoiceCreate = source("src/pages/InvoiceCreate.tsx");

  it("the job prefill reads every invoice on the job, not only paid ones, and takes its credit from the helper", () => {
    expect(invoiceCreate).toMatch(
      /import\s*\{[^}]*\bjobPrefillDepositCreditCents\b[^}]*\}\s*from\s*"@\/lib\/job-invoice-money"/,
    );
    expect(invoiceCreate).toMatch(
      /\.from\("invoices"\)\s*\.select\("status, amount_paid"\)\s*\.eq\("job_id", jobId\);/,
    );
    expect(invoiceCreate).not.toMatch(/\.in\(\s*"status"/);
    expect(invoiceCreate).toContain("jobPrefillDepositCreditCents({");
    expect(invoiceCreate).toContain("Less: Deposit already paid");
  });

  it("the prefill never runs on a cached snapshot of the job", () => {
    // A snapshot taken before the job's first invoice existed still says the
    // deposit has not been billed, so a second Create Invoice within the cache
    // window credited it again.
    const query = invoiceCreate.match(/queryKey:\s*\["job-for-invoice", jobId\],[\s\S]*?\n {2}\}\);/);
    expect(query, "the job-for-invoice query was not found").not.toBeNull();
    expect(query![0]).toMatch(/\bstaleTime:\s*0,/);
    expect(query![0]).toMatch(/\bgcTime:\s*0,/);
    expect(invoiceCreate).toMatch(/isFetchedAfterMount:\s*jobFetchedAfterMount/);
    expect(invoiceCreate).toMatch(/if\s*\(\s*jobData\s*&&\s*jobFetchedAfterMount\s*&&\s*!prepopulated/);
  });

  it("Save refuses an invoice below zero before any manage-invoices call", () => {
    expect(invoiceCreate).toMatch(
      /import\s*\{[^}]*\binvoiceAmountDueCents\b[^}]*\}\s*from\s*"@\/lib\/job-invoice-money"/,
    );
    const start = invoiceCreate.indexOf("const handleSave = async");
    const end = invoiceCreate.indexOf("\n  };\n", start);
    expect(start).toBeGreaterThan(-1);
    const handleSave = invoiceCreate.slice(start, end);
    const guard = handleSave.search(/if\s*\(\s*invoiceAmountDueCents\(finalItems\)\s*<\s*0\s*\)/);
    const firstInvoke = handleSave.indexOf('functions.invoke("manage-invoices"');
    expect(guard, "handleSave has no negative-total guard").toBeGreaterThan(-1);
    expect(firstInvoke).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(firstInvoke);
    expect(handleSave.slice(guard, firstInvoke)).toMatch(/return;/);
  });

  it("a quantity typed as 0 or negative is sent as 1, on the form and in the add-line sheet (IP-15)", () => {
    // parseInt("-2") || 1 is -2, and a negative quantity beside larger lines
    // passes the negative-total guard and reaches the database, which refuses
    // the line after the invoice row is written.
    expect(invoiceCreate).toContain('updateLineItem(idx, "quantity", Math.max(1, parseInt(e.target.value) || 1))');
    expect(invoiceCreate).not.toMatch(/"quantity", parseInt\(e\.target\.value\) \|\| 1\)/);
    const sheet = source("src/components/AddLineItemSheet.tsx");
    expect(sheet).toContain("const parsedQty = Math.max(1, parseInt(quantity) || 1);");
  });

  it("the invoice's property links are written and checked, never thrown away (IP-15)", () => {
    const src = invoiceCreate.replace(/\r\n/g, "\n");
    const start = src.indexOf("const handleSave = async");
    const end = src.indexOf("\n  };\n", start);
    expect(end, "the end of handleSave was not found").toBeGreaterThan(start);
    const handleSave = src.slice(start, end);
    const writes = [...handleSave.matchAll(/\.from\("invoice_locations"\)/g)];
    expect(writes.length, "handleSave no longer writes invoice_locations").toBeGreaterThanOrEqual(3);
    for (const w of writes) {
      const stmt = handleSave.lastIndexOf("await supabase", w.index);
      const lineStart = handleSave.lastIndexOf("\n", stmt);
      expect(handleSave.slice(lineStart, stmt), "an invoice_locations write does not bind its error").toMatch(/\berror\b/);
    }
    expect(invoiceCreate).toContain(
      'const LINKS_FAILED = "Invoice saved, but its properties could not be linked. Pick them again.";',
    );
    expect([...handleSave.matchAll(/title: LINKS_FAILED, variant: "destructive"/g)].length).toBe(2);
  });
});
