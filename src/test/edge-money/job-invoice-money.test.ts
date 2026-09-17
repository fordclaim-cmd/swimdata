import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  invoiceAdjustmentLines,
  invoiceAmountDueCents,
  invoiceDiscountDollars,
  invoiceTaxDollars,
  jobPrefillDepositCreditCents,
  splitInvoiceAdjustmentLines,
  type InvoiceFormLine,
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

/**
 * IP-12. Create Invoice stores its discount, tax and deposit only as generated
 * lines ("Discount" / "Discount (N%)", "Tax (N%)", "Less: Deposit"). The edit
 * screen loaded every stored line back as an ordinary item and tried to restore
 * tax from `invoices.tax_rate`, a column that does not exist. So the tax toggle
 * came back off, and switching 7% back on taxed a subtotal that already held
 * the old Tax line: the e2e run sent [630, 674] and a total of $103.04 for a
 * $96.30 invoice. The edit screen now recognises the generated lines, but only
 * when rebuilding them from the controls reproduces every stored cent;
 * otherwise the lines stay exactly as they were.
 */
describe("discount, tax and deposit survive an edit (IP-12)", () => {
  const line = (description: string, unit_amount: number, quantity = 1, detailDescription = ""): InvoiceFormLine => ({
    description,
    detailDescription,
    quantity,
    unit_amount,
  });
  const cents = (lines: InvoiceFormLine[]) => lines.map((l) => [l.description, Math.round(l.quantity * l.unit_amount * 100)]);

  it("the discount and tax figures are the form's", () => {
    expect(invoiceDiscountDollars(120, "dollar", 10)).toBe(10);
    expect(invoiceDiscountDollars(120, "percent", 12.5)).toBe(15);
    expect(invoiceDiscountDollars(120, "percent", 0)).toBe(0);
    expect(invoiceDiscountDollars(120, "dollar", -5)).toBe(0);
    expect(invoiceTaxDollars(120, 10, 7)).toBe(7.7);
    expect(invoiceTaxDollars(10, 20, 7)).toBe(0);
    expect(invoiceTaxDollars(120, 0, 0)).toBe(0);
  });

  it("builds the lines the desktop draft test expects: 3 x $40, $10 off, 7% tax, $20 deposit", () => {
    const subtotal = 120;
    const discountDollars = invoiceDiscountDollars(subtotal, "dollar", 10);
    const taxDollars = invoiceTaxDollars(subtotal, discountDollars, 7);
    const lines = invoiceAdjustmentLines({
      discountType: "dollar",
      discountValue: 10,
      discountDollars,
      taxRate: 7,
      taxDollars,
      depositDollars: 20,
    });
    expect(cents(lines)).toEqual([
      ["Discount", -1_000],
      ["Tax (7%)", 770],
      ["Less: Deposit", -2_000],
    ]);
    expect(lines.every((l) => l.quantity === 1 && l.detailDescription === "")).toBe(true);
    expect(invoiceAdjustmentLines({ discountType: "percent", discountValue: 0, discountDollars: 0, taxRate: 0, taxDollars: 0, depositDollars: 0 })).toEqual([]);
  });

  it("round-trips a dollar discount, a 12.5% discount, 7.25% tax and a deposit", () => {
    const base = [line("Weekly service", 180, 2, "Pool and spa"), line("Filter", 42.5)];
    const subtotal = 2 * 180 + 42.5;
    for (const [discountType, discountValue] of [["dollar", 25], ["percent", 12.5]] as const) {
      const discountDollars = invoiceDiscountDollars(subtotal, discountType, discountValue);
      const taxDollars = invoiceTaxDollars(subtotal, discountDollars, 7.25);
      const stored = [
        ...base,
        ...invoiceAdjustmentLines({ discountType, discountValue, discountDollars, taxRate: 7.25, taxDollars, depositDollars: 50 }),
      ];
      const split = splitInvoiceAdjustmentLines(stored);
      expect(split.items, discountType).toEqual(base);
      expect(split.discount).toEqual({ type: discountType, value: discountValue });
      expect(split.taxRate).toBe(7.25);
      expect(split.depositDollars).toBe(50);
    }
  });

  it("the e2e draft reopens with its controls, and adding 7% back charges tax once", () => {
    const stored = [line("Service", 100), line("Discount", -10), line("Tax (7%)", 6.3)];
    const split = splitInvoiceAdjustmentLines(stored);
    expect(split.items).toEqual([line("Service", 100)]);
    expect(split.discount).toEqual({ type: "dollar", value: 10 });
    expect(split.taxRate).toBe(7);
    expect(split.depositDollars).toBeNull();

    const subtotal = 100;
    const discountDollars = invoiceDiscountDollars(subtotal, split.discount!.type, split.discount!.value);
    const taxDollars = invoiceTaxDollars(subtotal, discountDollars, split.taxRate!);
    const resaved = [
      ...split.items,
      ...invoiceAdjustmentLines({ discountType: "dollar", discountValue: 10, discountDollars, taxRate: 7, taxDollars, depositDollars: 0 }),
    ];
    expect(cents(resaved).filter(([d]) => String(d).startsWith("Tax"))).toEqual([["Tax (7%)", 630]]);
    expect(invoiceAmountDueCents(resaved)).toBe(9_630);
  });

  it("lines that the controls would not rebuild to the cent are left exactly as stored", () => {
    // 7% of $90 is $6.30. A Tax line of $7.00 was not produced by these controls.
    const stale = [line("Service", 100), line("Discount", -10), line("Tax (7%)", 7)];
    expect(splitInvoiceAdjustmentLines(stale)).toEqual({ items: stale, discount: null, taxRate: null, depositDollars: null });

    const twoTaxes = [line("Service", 100), line("Tax (7%)", 7), line("Tax (7%)", 7)];
    expect(splitInvoiceAdjustmentLines(twoTaxes)).toEqual({ items: twoTaxes, discount: null, taxRate: null, depositDollars: null });
  });

  it("the job's deposit credit, a card fee and look-alike lines stay ordinary items", () => {
    const lines = [
      line("Service", 100),
      line("Less: Deposit already paid", -20),
      line("Credit Card Processing Fee (3%)", 2.4),
      line("Discount", -5, 2),
      line("Discount", -5, 1, "loyalty"),
      line("Tax (7%)", -7),
    ];
    expect(splitInvoiceAdjustmentLines(lines)).toEqual({ items: lines, discount: null, taxRate: null, depositDollars: null });
  });

  it("an invoice with no generated lines comes back unchanged", () => {
    const lines = [line("Service", 100), line("Chemicals", 12.34)];
    expect(splitInvoiceAdjustmentLines(lines)).toEqual({ items: lines, discount: null, taxRate: null, depositDollars: null });
  });
});

describe("Create Invoice uses these rules", () => {
  const invoiceCreate = source("src/pages/InvoiceCreate.tsx");

  it("builds and recognises its discount, tax and deposit lines through the shared helpers (IP-12)", () => {
    expect(invoiceCreate).toContain("splitInvoiceAdjustmentLines(");
    expect(invoiceCreate).toContain("invoiceAdjustmentLines(");
    // invoices has no tax_rate column; the quote prefill's quotes.tax_rate is real.
    expect(invoiceCreate).not.toMatch(/editData[^\n]*tax_rate/);
  });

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
});
