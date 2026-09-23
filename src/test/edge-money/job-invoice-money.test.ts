import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  DEPOSIT_CREDIT_LABEL,
  invoiceAdjustmentLines,
  invoiceAmountDueCents,
  invoiceChargesSubtotal,
  invoiceCreditsDollars,
  invoiceDiscountDollars,
  invoiceFormControls,
  invoiceTaxDollars,
  isDepositCreditLine,
  jobHasLiveInvoice,
  jobInvoicePrefill,
  splitInvoiceAdjustmentLines,
  unbilledQuoteAddOns,
  type InvoiceFormControls,
  type InvoiceFormLine,
  type JobInvoiceStanding,
} from "@/lib/job-invoice-money";

/**
 * WHAT CREATE INVOICE PREFILLS FROM A JOB, AND THE TOTAL IT SAVES.
 *
 * /invoices/new?jobId= copies the job's billable quote lines onto the form, the
 * quote's discount, and a "Less: Deposit already paid" line for the deposit
 * taken on the quote (quotes.deposit_paid_cents). A job with no quote lines to
 * bill prefills its estimate instead.
 *
 * All of that belongs to the job's FIRST live invoice, and only to it (IP-51,
 * IP-52). The prefill used to copy the whole quote onto every invoice from the
 * job and then credit what earlier invoices had been paid, or the deposit
 * again, so a second invoice for a separate repair billed the quote a second
 * time, took the deposit off twice while the first was unpaid, and took the
 * quote's discount off again. Now a job whose invoices are all void (or that
 * has none) prefills the quote, its deposit credit and its discount; any
 * earlier invoice that is not void means none of them is copied, and the form
 * says so. A void invoice billed nothing, so its replacement is the first.
 *
 * A form that opens with nothing but the credit sends a negative invoice, so
 * Save refuses any invoice that totals below zero before manage-invoices is
 * called, because "Review and Send" creates the Stripe customer, invoice and
 * items before the database refuses the row.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const source = (rel: string): string => readFileSync(path.join(ROOT, rel), "utf8");

const DEPOSIT = 5_000;
const DISCOUNT = 2_000;
const inv = (status: string | null, lines: string[] = []): JobInvoiceStanding => ({
  status,
  lines: lines.map((description) => ({ description })),
});
const formLine = (description: string, dollars: number): InvoiceFormLine => ({
  description,
  detailDescription: "",
  quantity: 1,
  unit_amount: dollars,
});
const QUOTE_LINES = [formLine("Pump rebuild: labor and seals", 200), formLine("Filter: clean", 15)];
const NO_ESTIMATE = { title: "Pump rebuild", cents: 0 };
const prefill = (
  jobInvoices: readonly JobInvoiceStanding[] | null | undefined,
  over: Partial<Parameters<typeof jobInvoicePrefill>[0]> = {},
) =>
  jobInvoicePrefill({
    jobInvoices,
    billableQuoteLines: QUOTE_LINES,
    estimate: NO_ESTIMATE,
    quoteDepositPaidCents: DEPOSIT,
    quoteDiscountCents: DISCOUNT,
    ...over,
  });
const LIVE_STATUSES = ["draft", "sent", "partial", "paid", "refunded", "partially_refunded", "bad_debt", null];

describe("jobHasLiveInvoice", () => {
  it("any invoice that is not void is live, a null status included; none, or only void ones, is not", () => {
    expect(jobHasLiveInvoice([])).toBe(false);
    expect(jobHasLiveInvoice(null)).toBe(false);
    expect(jobHasLiveInvoice(undefined)).toBe(false);
    expect(jobHasLiveInvoice([inv("void"), inv("void")])).toBe(false);
    for (const status of LIVE_STATUSES) expect(jobHasLiveInvoice([inv("void"), inv(status)]), String(status)).toBe(true);
  });
});

describe("jobInvoicePrefill: the job's first live invoice bills the quote (IP-51, IP-52)", () => {
  it("with no invoice yet, the quote's lines, its deposit credit and its discount are all carried", () => {
    for (const none of [[], null, undefined]) {
      expect(prefill(none)).toEqual({
        items: QUOTE_LINES,
        depositCreditCents: DEPOSIT,
        discountCents: DISCOUNT,
        earlierLiveInvoiceCount: 0,
        uncreditedNoticeDepositCents: 0,
      });
    }
  });

  it("a job whose only invoices were voided has billed nothing, so the replacement is the first", () => {
    expect(prefill([inv("void"), inv("void", ["Pump rebuild: labor and seals"])])).toEqual(prefill([]));
  });

  it("a quote with no deposit or discount carries neither", () => {
    const p = prefill([], { quoteDepositPaidCents: 0, quoteDiscountCents: null });
    expect(p.items).toEqual(QUOTE_LINES);
    expect(p.depositCreditCents).toBe(0);
    expect(p.discountCents).toBe(0);
    expect(prefill([], { quoteDepositPaidCents: -100, quoteDiscountCents: -5 })).toMatchObject({
      depositCreditCents: 0,
      discountCents: 0,
    });
  });

  it("a quote of optional add-ons only prefills no line and still credits its deposit on the first invoice", () => {
    const p = prefill([], { billableQuoteLines: [] });
    expect(p.items).toEqual([]);
    expect(p.depositCreditCents).toBe(DEPOSIT);
  });

  it("the items are a copy: editing the form does not reach back into the query's data", () => {
    expect(prefill([]).items).not.toBe(QUOTE_LINES);
  });
});

describe("jobInvoicePrefill: a later invoice copies none of the quote (IP-51, IP-52)", () => {
  it("any earlier live invoice, paid or not, means no quote line, no deposit credit and no discount", () => {
    for (const status of LIVE_STATUSES) {
      expect(prefill([inv("void"), inv(status)]), String(status)).toEqual({
        items: [],
        depositCreditCents: 0,
        discountCents: 0,
        earlierLiveInvoiceCount: 1,
        uncreditedNoticeDepositCents: DEPOSIT,
      });
    }
  });

  it("counts every earlier live invoice, and names no deposit when the quote had none", () => {
    const p = prefill([inv("paid"), inv("void"), inv("draft")], { quoteDepositPaidCents: 0 });
    expect(p.earlierLiveInvoiceCount).toBe(2);
    expect(p.uncreditedNoticeDepositCents).toBe(0);
  });

  it("a first invoice whose credit line was removed by hand still leaves the second with no credit, only the notice", () => {
    const p = prefill([inv("sent", ["Pump rebuild: labor and seals", "Filter: clean", "Tax (7%)"])]);
    expect(p.depositCreditCents).toBe(0);
    expect(p.uncreditedNoticeDepositCents).toBe(DEPOSIT);
    expect(p.items).toEqual([]);
  });

  it("whatever the deposit ledger says, a later invoice is credited nothing", () => {
    for (const ledger of [DEPOSIT, 23_000, 0, null]) {
      expect(prefill([inv("paid", [DEPOSIT_CREDIT_LABEL])], { quoteDepositPaidCents: ledger }).depositCreditCents).toBe(0);
    }
  });
});

describe("jobInvoicePrefill: a job billed from its estimate", () => {
  const ESTIMATE = { title: "Heater: igniter repair", cents: 12_550 };

  it("the first invoice bills the estimate as one line, named after the job", () => {
    const p = prefill([], { billableQuoteLines: [], estimate: ESTIMATE, quoteDepositPaidCents: 0, quoteDiscountCents: 0 });
    expect(p.items).toEqual([formLine("Heater: igniter repair", 125.5)]);
  });

  it("a later invoice does not bill the estimate again", () => {
    const p = prefill([inv("draft")], { billableQuoteLines: [], estimate: ESTIMATE, quoteDepositPaidCents: 0 });
    expect(p.items).toEqual([]);
    expect(p.earlierLiveInvoiceCount).toBe(1);
  });

  it("only a positive estimate becomes a line, and quote lines win over it", () => {
    for (const cents of [0, -2_000]) {
      expect(prefill([], { billableQuoteLines: [], estimate: { title: "x", cents } }).items).toEqual([]);
    }
    expect(prefill([], { estimate: ESTIMATE }).items).toEqual(QUOTE_LINES);
  });
});

describe("unbilledQuoteAddOns: the quote's optional add-ons, offered on the form (IP-56)", () => {
  const heater = { description: "[OPTIONAL] Gas heater: install", quantity: 1, unit_amount: 25_000 };
  const pump = { description: "[OPTIONAL] Heat pump: install", quantity: 2, unit_amount: 40_050 };

  it("lists each add-on without the prefix, its price in dollars, and nothing billed yet", () => {
    expect(unbilledQuoteAddOns([heater, pump], [], [])).toEqual([
      { description: "Gas heater: install", quantity: 1, unit_amount: 250, alreadyOn: null },
      { description: "Heat pump: install", quantity: 2, unit_amount: 400.5, alreadyOn: null },
    ]);
    expect(unbilledQuoteAddOns(null, null, [])).toEqual([]);
  });

  it("an add-on already on a live job invoice is marked, including one saved with a note after ' — '", () => {
    const res = unbilledQuoteAddOns(
      [heater, pump],
      [inv("paid", ["Gas heater: install — 40k BTU, per the customer's call"]), inv("draft", ["Heat pump: install"])],
      [],
    );
    expect(res.map((a) => a.alreadyOn)).toEqual(["invoice", "invoice"]);
  });

  it("a void invoice billed nothing, so its add-on is offered again", () => {
    expect(unbilledQuoteAddOns([heater], [inv("void", ["Gas heater: install"])], [])[0].alreadyOn).toBeNull();
  });

  it("an add-on already on this form is marked, whatever its detail text", () => {
    const onForm = { ...formLine("Gas heater: install", 250), detailDescription: "per the call" };
    expect(unbilledQuoteAddOns([heater, pump], [], [onForm]).map((a) => a.alreadyOn)).toEqual(["form", null]);
  });

  it("a line that is not an add-on is not offered", () => {
    expect(unbilledQuoteAddOns([{ description: "Pump rebuild", quantity: 1, unit_amount: 100 }], [], [])).toEqual([]);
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

  it("the job prefill reads every invoice on every job, and takes what to copy from jobInvoicePrefill (IP-51, IP-52)", () => {
    expect(invoiceCreate).toMatch(
      /import\s*\{[^}]*\bjobInvoicePrefill\b[^}]*\}\s*from\s*"@\/lib\/job-invoice-money"/,
    );
    expect(invoiceCreate).toMatch(
      /\.from\("invoices"\)\s*\.select\("status, invoice_line_items\(description\)"\)\s*\.eq\("job_id", jobId\);/,
    );
    expect(invoiceCreate).not.toMatch(/\.in\(\s*"status"/);
    expect(invoiceCreate).toContain("jobInvoicePrefill({");
    expect(invoiceCreate).not.toContain("jobPrefillDepositCreditCents");
    expect(invoiceCreate).toMatch(/description: DEPOSIT_CREDIT_LABEL,/);
    // A job with no quote bills its estimate, so its earlier invoices must be
    // read too: the invoices read is not inside the quote branch.
    const quoteBranch = invoiceCreate.indexOf("if ((job as any).quote_id) {");
    const invoicesRead = invoiceCreate.indexOf('.select("status, invoice_line_items(description)")');
    expect(quoteBranch).toBeGreaterThan(-1);
    const branchEnd = invoiceCreate.indexOf("\n      }\n", quoteBranch);
    expect(invoicesRead, "the job's invoices are read only when it has a quote").toBeGreaterThan(branchEnd);
    // The estimate fallback lives in the helper now, not inline in the page.
    expect(invoiceCreate).not.toMatch(/items\.length === 0 && Number\(job\.estimated_cost\)/);
  });

  it("the quote's discount reaches the form only through the helper (IP-52)", () => {
    const effect = invoiceCreate.slice(invoiceCreate.indexOf("if (jobData && jobFetchedAfterMount && !prepopulated"));
    const body = effect.slice(0, effect.indexOf("setPrepopulated(true);"));
    expect(body).toMatch(/setDiscountValue\(toDollars\(discountCents\)\)/);
    expect(body).not.toContain("quoteDiscountCents");
  });

  it("the prefill never runs on a cached snapshot of the job", () => {
    // A snapshot taken before the job's first invoice existed still says the
    // deposit has not been billed, so a second Create Invoice within the cache
    // window credited it again.
    const query = invoiceCreate.match(/queryKey:\s*\["job-for-invoice", jobId\],[\s\S]*?\n {2}\}\);/);
    expect(query, "the job-for-invoice query was not found").not.toBeNull();
    expect(query![0]).toMatch(/\bstaleTime:\s*0,/);
    expect(query![0]).toMatch(/\bgcTime:\s*0,/);
    // IP-55. The read seeds the form once, so a refetch can only hide a form
    // in progress behind the error screen when it fails.
    expect(query![0]).toMatch(/\brefetchOnReconnect:\s*false,/);
    expect(query![0]).toMatch(/\brefetchOnWindowFocus:\s*false,/);
    expect(invoiceCreate).toMatch(/isFetchedAfterMount:\s*jobFetchedAfterMount/);
    expect(invoiceCreate).toMatch(/if\s*\(\s*jobData\s*&&\s*jobFetchedAfterMount\s*&&\s*!prepopulated/);
  });

  it("a failed refetch after a good read does not hide the form or block Save (IP-55)", () => {
    expect(invoiceCreate).toMatch(/if \(jobId && jobReadFailed && !jobData\)/);
    expect(invoiceCreate).not.toMatch(/if \(jobId && jobReadFailed\) \{/);
    expect(invoiceCreate).toMatch(/const jobBlocked = !!jobId && \(trashedJob \|\| \(jobReadFailed && !jobData\)\);/);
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

/**
 * XC-03. The job prefill puts the quote's paid deposit on the form as an
 * ordinary line, "Less: Deposit already paid", and the page worked its
 * discount and tax out from a subtotal that already had the credit taken off.
 * A deposit is money already paid against the quote's total, tax included (the
 * quote taxes before its deposit, and so does the Deposit field), so the invoice
 * charged tax on goods less the deposit and under-billed by deposit x rate. The
 * credit stays an editable line, but it is outside the discount and tax base and
 * prints after the Tax line.
 */
describe("the deposit credit comes off after tax (XC-03)", () => {
  const line = (description: string, unit_amount: number, quantity = 1, detailDescription = ""): InvoiceFormLine => ({
    description,
    detailDescription,
    quantity,
    unit_amount,
  });
  const credit = (dollars: number, detail = "") => line(DEPOSIT_CREDIT_LABEL, -dollars, 1, detail);

  it("the label is the one every job invoice already carries", () => {
    expect(DEPOSIT_CREDIT_LABEL).toBe("Less: Deposit already paid");
  });

  it("a $200 job with a $50 deposit, $10 off and 7% tax is taxed on $190, not $140", () => {
    const form = [line("Pump rebuild", 200), credit(50)];
    expect(invoiceChargesSubtotal(form)).toBe(200);
    expect(invoiceCreditsDollars(form)).toBe(-50);
    const discount = invoiceDiscountDollars(invoiceChargesSubtotal(form), "dollar", 10);
    const tax = invoiceTaxDollars(invoiceChargesSubtotal(form), discount, 7);
    expect(tax).toBe(13.3);
    // The old base: every line, credit included.
    const everyLine = form.reduce((s, l) => s + l.quantity * l.unit_amount, 0);
    expect(invoiceTaxDollars(everyLine, discount, 7)).toBe(9.8);

    const saved = [line("Pump rebuild", 200), line("Discount", -10), line("Tax (7%)", tax), credit(50)];
    expect(invoiceAmountDueCents(saved)).toBe(15_330);
  });

  it("a percent discount comes off the goods, not the goods less the deposit", () => {
    const form = [line("Pump rebuild", 200), credit(50)];
    expect(invoiceDiscountDollars(invoiceChargesSubtotal(form), "percent", 10)).toBe(20);
  });

  it("a job invoice saved this way reopens with its discount and tax controls, the credit still a line", () => {
    const stored = [line("Pump rebuild", 200), credit(50), line("Discount", -10), line("Tax (7%)", 13.3)];
    const split = splitInvoiceAdjustmentLines(stored);
    expect(split.items).toEqual([line("Pump rebuild", 200), credit(50)]);
    expect(split.discount).toEqual({ type: "dollar", value: 10 });
    expect(split.taxRate).toBe(7);
    expect(split.depositDollars).toBeNull();
  });

  it("an invoice taxed the old way, net of the credit, comes back exactly as stored", () => {
    const legacy = [line("Pump rebuild", 200), credit(50), line("Discount", -10), line("Tax (7%)", 9.8)];
    expect(splitInvoiceAdjustmentLines(legacy)).toEqual({ items: legacy, discount: null, taxRate: null, depositDollars: null });
  });

  it("only a negative line with exactly that label is a credit; a note on it changes nothing", () => {
    expect(isDepositCreditLine(credit(50))).toBe(true);
    expect(isDepositCreditLine(line(`  ${DEPOSIT_CREDIT_LABEL} `, -50))).toBe(true);
    expect(isDepositCreditLine(credit(50, "paid by check 1042"))).toBe(true);
    expect(isDepositCreditLine(line(DEPOSIT_CREDIT_LABEL, 50))).toBe(false);
    expect(isDepositCreditLine(line(DEPOSIT_CREDIT_LABEL, 0))).toBe(false);
    for (const lookAlike of ["Less: Deposit", "less: deposit already paid", "Less: Deposit already paid (quote)", "Deposit already paid"]) {
      expect(isDepositCreditLine(line(lookAlike, -50)), lookAlike).toBe(false);
    }
    // Two credit units at -$25 are still a credit.
    expect(isDepositCreditLine(line(DEPOSIT_CREDIT_LABEL, -25, 2))).toBe(true);
    expect(invoiceCreditsDollars([line(DEPOSIT_CREDIT_LABEL, -25, 2), line("Service", 90)])).toBe(-50);
  });
});

/**
 * IP-23. A new invoice saved with "Save and Send as Text" (or Email, where the
 * portal email is used) stays on the form, which now becomes that invoice's
 * edit screen, and the edit loader reads the stored invoice back over the live
 * form. The loader only ever turned controls on, so when the stored lines did
 * not rebuild to the cent (a line typed with a generated label, a priced line
 * with no name that Save drops but the subtotal counted) the Discount and Tax
 * came back as ordinary lines while the session's controls stayed on, and the
 * next Save charged them a second time.
 */
describe("reopening an invoice sets every control from its stored lines (IP-23)", () => {
  const line = (description: string, unit_amount: number, quantity = 1, detailDescription = ""): InvoiceFormLine => ({
    description,
    detailDescription,
    quantity,
    unit_amount,
  });
  const OFF: Omit<InvoiceFormControls, "lineItems"> = {
    discountType: "dollar",
    discountValue: 0,
    showDiscount: false,
    taxRate: 0,
    showTax: false,
    depositAmount: 0,
    showDeposit: false,
  };

  type WireLine = { description: string; quantity: number; unit_amount: number };

  /** What handleSave sends for this form: InvoiceCreate's own steps, in order. */
  function saveCents(form: InvoiceFormControls): WireLine[] {
    // The page works discount and tax out from every line on the form, named
    // or not, and leaves the deposit credit out of that base (XC-03).
    const base = invoiceChargesSubtotal(form.lineItems);
    const discountDollars = invoiceDiscountDollars(base, form.discountType, form.discountValue);
    const taxDollars = invoiceTaxDollars(base, discountDollars, form.taxRate);
    const valid = form.lineItems.filter((l) => l.description?.trim());
    const finalItems = [
      ...valid.filter((l) => !isDepositCreditLine(l)),
      ...invoiceAdjustmentLines({
        discountType: form.discountType,
        discountValue: form.discountValue,
        discountDollars,
        taxRate: form.taxRate,
        taxDollars,
        depositDollars: form.depositAmount,
      }),
      ...valid.filter((l) => isDepositCreditLine(l)),
    ];
    return finalItems.map((l) => ({
      description: l.detailDescription?.trim() ? `${l.description} — ${l.detailDescription.trim()}` : l.description,
      quantity: l.quantity,
      unit_amount: Math.round(l.unit_amount * 100),
    }));
  }

  /** The edit loader: stored wire lines back to form lines, then the controls. */
  function reopen(stored: WireLine[]): InvoiceFormControls {
    const items = stored.map((li) => {
      const sep = li.description.indexOf(" — ");
      return {
        description: sep >= 0 ? li.description.slice(0, sep) : li.description,
        detailDescription: sep >= 0 ? li.description.slice(sep + 3) : "",
        quantity: li.quantity,
        unit_amount: li.unit_amount / 100,
      };
    });
    return invoiceFormControls(splitInvoiceAdjustmentLines(items));
  }

  const multiset = (lines: WireLine[]) =>
    lines.map((l) => `${l.description}|${l.quantity}|${l.unit_amount}`).sort();

  it("an invoice whose lines do not rebuild reopens with every control off and every line as stored", () => {
    const stored = [line("Service", 30), line("Tax (7%)", 1), line("Tax (7%)", 2.17)];
    expect(invoiceFormControls(splitInvoiceAdjustmentLines(stored))).toEqual({ ...OFF, lineItems: stored });
  });

  it("an invoice whose lines rebuild reopens with each control on and only the office's lines", () => {
    const stored = [line("Service", 100), line("Discount (10%)", -10), line("Tax (7%)", 6.3), line("Less: Deposit", -20)];
    expect(invoiceFormControls(splitInvoiceAdjustmentLines(stored))).toEqual({
      lineItems: [line("Service", 100)],
      discountType: "percent",
      discountValue: 10,
      showDiscount: true,
      taxRate: 7,
      showTax: true,
      depositAmount: 20,
      showDeposit: true,
    });
  });

  const sessions: Array<[string, InvoiceFormControls, WireLine[]]> = [
    [
      "a line typed with the generated label, then 7% tax",
      { ...OFF, lineItems: [line("Service", 30), line("Tax (7%)", 1)], taxRate: 7, showTax: true },
      [
        { description: "Service", quantity: 1, unit_amount: 3_000 },
        { description: "Tax (7%)", quantity: 1, unit_amount: 100 },
        { description: "Tax (7%)", quantity: 1, unit_amount: 217 },
      ],
    ],
    [
      "a priced line with no name, taxed but not saved",
      { ...OFF, lineItems: [line("Service", 30), line("", 5)], taxRate: 7, showTax: true },
      [
        { description: "Service", quantity: 1, unit_amount: 3_000 },
        { description: "Tax (7%)", quantity: 1, unit_amount: 245 },
      ],
    ],
    [
      "a line typed as Discount, and nothing else",
      { ...OFF, lineItems: [line("Discount", -5)] },
      [{ description: "Discount", quantity: 1, unit_amount: -500 }],
    ],
    [
      "a service with $10 off and 7% tax",
      { ...OFF, lineItems: [line("Service", 100)], discountValue: 10, showDiscount: true, taxRate: 7, showTax: true },
      [
        { description: "Service", quantity: 1, unit_amount: 10_000 },
        { description: "Discount", quantity: 1, unit_amount: -1_000 },
        { description: "Tax (7%)", quantity: 1, unit_amount: 630 },
      ],
    ],
    [
      "a job invoice with its deposit credit, $10 off and 7% tax",
      {
        ...OFF,
        lineItems: [line("Pump rebuild", 200), line(DEPOSIT_CREDIT_LABEL, -50)],
        discountValue: 10,
        showDiscount: true,
        taxRate: 7,
        showTax: true,
      },
      [
        { description: "Pump rebuild", quantity: 1, unit_amount: 20_000 },
        { description: "Discount", quantity: 1, unit_amount: -1_000 },
        { description: "Tax (7%)", quantity: 1, unit_amount: 1_330 },
        { description: DEPOSIT_CREDIT_LABEL, quantity: 1, unit_amount: -5_000 },
      ],
    ],
  ];

  for (const [name, session, expected] of sessions) {
    it(`saving the reopened form sends the stored lines again: ${name}`, () => {
      const created = saveCents(session);
      expect(multiset(created), "the create").toEqual(multiset(expected));
      const reopened = reopen(created);
      expect(multiset(saveCents(reopened)), "the update after reopening").toEqual(multiset(created));
    });
  }

  it("a line typed as Discount alone reopens as the discount control, with no second Discount line", () => {
    const reopened = reopen([{ description: "Discount", quantity: 1, unit_amount: -500 }]);
    expect(reopened).toEqual({ ...OFF, lineItems: [], discountValue: 5, showDiscount: true });
  });

  it("keeping the session's tax control on over lines that did not rebuild charges tax a second time", () => {
    const created = saveCents(sessions[0][1]);
    const reopened = reopen(created);
    const stale = saveCents({ ...reopened, taxRate: 7, showTax: true });
    expect(stale.filter((l) => l.description === "Tax (7%)").map((l) => l.unit_amount)).toEqual([100, 217, 232]);
  });
});

describe("Create Invoice saves, reopens and sends by these rules", () => {
  const invoiceCreate = source("src/pages/InvoiceCreate.tsx").replace(/\r\n/g, "\n");
  const handleSave = (() => {
    const start = invoiceCreate.indexOf("const handleSave = async");
    return invoiceCreate.slice(start, invoiceCreate.indexOf("\n  };\n", start));
  })();
  const loader = (() => {
    const start = invoiceCreate.indexOf("if (editData && !editPrepopulated) {");
    const end = invoiceCreate.indexOf("setEditPrepopulated(true);", start);
    expect(start, "the edit loader was not found").toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    return invoiceCreate.slice(start, end);
  })();

  it("works discount and tax out from the charges, and prints the deposit credit after the tax (XC-03)", () => {
    expect(invoiceCreate).toMatch(/invoiceChargesSubtotal\(lineItems\)/);
    expect(invoiceCreate).toMatch(/invoiceDiscountDollars\(\s*chargesSubtotal/);
    expect(invoiceCreate).toMatch(/invoiceTaxDollars\(\s*chargesSubtotal/);
    expect(invoiceCreate).not.toMatch(/invoiceTaxDollars\(\s*subtotal\b/);
    const finalItems = handleSave.slice(handleSave.indexOf("const finalItems = ["));
    const adjustments = finalItems.indexOf("invoiceAdjustmentLines(");
    const credits = finalItems.indexOf(".filter(isDepositCreditLine)");
    expect(finalItems.indexOf(".filter((l) => !isDepositCreditLine(l))")).toBeGreaterThan(-1);
    expect(adjustments).toBeGreaterThan(-1);
    expect(credits, "the deposit credit is not printed after the discount and tax").toBeGreaterThan(adjustments);
  });

  it("a create that stays on the form becomes that invoice's edit screen (IP-23)", () => {
    const create = handleSave.slice(handleSave.indexOf('action: "create"'));
    const nav = /if \((.*)\)\s*navigate\(`\/invoices\/new\?edit=\$\{newInvoiceId\}`,\s*\{\s*replace:\s*true\s*\}\)/.exec(create);
    expect(nav, "the create branch does not switch to the edit screen").not.toBeNull();
    expect(nav![1]).toContain("stayOnPage");
    expect(nav![1]).toContain("newInvoiceId");
  });

  it("the loader sets every control from the stored lines, and leaves a form with no stored lines alone (IP-23)", () => {
    expect(loader).toContain("(editData.invoice_line_items || []).length > 0");
    expect(loader).toContain("invoiceFormControls(splitInvoiceAdjustmentLines(");
    for (const [setter, field] of [
      ["setLineItems", "lineItems"],
      ["setDiscountType", "discountType"],
      ["setDiscountValue", "discountValue"],
      ["setShowDiscount", "showDiscount"],
      ["setTaxRate", "taxRate"],
      ["setShowTax", "showTax"],
      ["setDepositAmount", "depositAmount"],
      ["setShowDeposit", "showDeposit"],
    ]) {
      expect(loader, setter).toContain(`${setter}(controls.${field})`);
    }
    for (const onlyOn of ["setShowDiscount(true)", "setShowTax(true)", "setShowDeposit(true)", "split.items.length > 0"]) {
      expect(loader, onlyOn).not.toContain(onlyOn);
    }
  });

  it("the loader does not empty the internal notes box when the row has no such column (IP-23)", () => {
    expect(loader).toMatch(/if \(editData\.internal_notes !== undefined\)\s*\{?\s*setInternalNotes\(editData\.internal_notes/);
  });

  it("a new invoice is emailed through the route its company can use (IP-27)", () => {
    expect(invoiceCreate).toMatch(/import\s*\{[^}]*\bnewInvoiceSendRoute\b[^}]*\}\s*from\s*"@\/lib\/invoice-send-route"/);
    const fn = invoiceCreate.slice(invoiceCreate.indexOf("const sendNewInvoiceByEmail = async"));
    const body = fn.slice(0, fn.indexOf("\n  };\n"));
    expect(body).toContain("newInvoiceSendRoute(");
    const draft = body.indexOf("handleSave(false, true)");
    const dialog = body.indexOf("setEmailDialogOpen(true)");
    expect(draft, "the portal route does not save a draft first").toBeGreaterThan(-1);
    expect(dialog).toBeGreaterThan(draft);

    const review = invoiceCreate.slice(0, invoiceCreate.indexOf("Review and Send"));
    expect(review.slice(review.lastIndexOf("<Button"))).toContain("sendNewInvoiceByEmail()");
    const saveAndEmail = invoiceCreate.slice(0, invoiceCreate.indexOf("Save and Send as Email"));
    const item = saveAndEmail.slice(saveAndEmail.lastIndexOf("<DropdownMenuItem"));
    expect(item).toContain("sendNewInvoiceByEmail()");
    expect(item).not.toContain("handleSave(true)");
  });

  it("the email dialog opens only after a save returned an invoice (IP-53)", () => {
    expect(invoiceCreate).not.toMatch(/\.then\(\(\) => setEmailDialogOpen\(true\)\)/);
    const opens = [...invoiceCreate.matchAll(/handleSave\(false, true\)[\s\S]{0,80}?setEmailDialogOpen\(true\)/g)];
    expect(opens.length, "no save-then-email path was found").toBeGreaterThan(0);
    for (const m of opens) expect(m[0], m[0]).toMatch(/if \(id\) setEmailDialogOpen\(true\)/);
  });
});
