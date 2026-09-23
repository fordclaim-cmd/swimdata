import { toCents, toDollars } from "@/lib/money";

/**
 * Money rules for Create Invoice (/invoices/new), kept out of the page so they
 * can be tested directly: src/test/edge-money/job-invoice-money.test.ts.
 */

/** An invoice already raised against the job, as the prefill reads it. */
export interface JobInvoiceStanding {
  status: string | null;
  amount_paid: number | null;
}

export interface JobPrefillDepositCreditInput {
  /** Lines the prefill puts on the form: the quote's billable lines, or the job's estimate. */
  prefilledLineCount: number;
  /** EVERY invoice on the job, whatever its status. */
  jobInvoices: readonly JobInvoiceStanding[] | null | undefined;
  /** quotes.deposit_paid_cents of the job's quote. */
  quoteDepositPaidCents: number | null | undefined;
}

/**
 * The "Less: Deposit already paid" credit Create Invoice prefills from a job,
 * in cents. 0 means no credit line.
 *
 * The credit has two sources, and each is right only in its own case.
 *
 * What earlier invoices on the job were paid (status 'paid'). A deposit
 * invoice is never among them: its writers set no job_id. The prefill bills
 * the quote's lines again on every invoice from the job, and this credit
 * cancels what was already paid for them. So it is credited only beside
 * prefilled lines. With no line prefilled it cancels nothing, and crediting it
 * billed a later invoice short by everything the customer had paid before.
 *
 * The deposit taken on the quote (the quote row is the deposit ledger, since
 * invoices carry no quote_id). Beside prefilled lines it is credited as it
 * always was. With no line prefilled (a quote of nothing but optional add-ons,
 * where a flat deposit can still be collected) it stands alone, but only while
 * the quote's deposit has not been billed against yet: while the job has no
 * invoice other than void ones. The first live invoice carried the deposit
 * whether or not it has been paid since, so a draft, sent, partial or refunded
 * invoice counts as much as a paid one. A void invoice billed nothing, so its
 * replacement carries the credit.
 */
export function jobPrefillDepositCreditCents({
  prefilledLineCount,
  jobInvoices,
  quoteDepositPaidCents,
}: JobPrefillDepositCreditInput): number {
  const invoices = jobInvoices ?? [];
  const paidOnJobCents = invoices
    .filter((inv) => inv.status === "paid")
    .reduce((sum, inv) => sum + (inv.amount_paid || 0), 0);
  if (paidOnJobCents > 0) return prefilledLineCount > 0 ? paidOnJobCents : 0;

  const quoteDepositCents = Number(quoteDepositPaidCents || 0);
  if (quoteDepositCents <= 0) return 0;
  if (prefilledLineCount > 0) return quoteDepositCents;

  const quoteDepositNotYetBilled = !invoices.some((inv) => inv.status !== "void");
  return quoteDepositNotYetBilled ? quoteDepositCents : 0;
}

/**
 * The amount_due manage-invoices writes for these form lines (unit_amount in
 * dollars, as the form holds it): the page sends each price as whole cents and
 * the function sums quantity * unit_amount.
 */
export function invoiceAmountDueCents(lines: readonly { quantity: number; unit_amount: number }[]): number {
  return lines.reduce((sum, li) => sum + li.quantity * toCents(li.unit_amount), 0);
}

/** A line as the Create Invoice form holds it: unit_amount in dollars. */
export interface InvoiceFormLine {
  description: string;
  detailDescription: string;
  quantity: number;
  unit_amount: number;
}

export type InvoiceDiscountType = "percent" | "dollar";

/** The line the job prefill adds for a deposit already paid on the job's quote. */
export const DEPOSIT_CREDIT_LABEL = "Less: Deposit already paid";

/**
 * XC-03. Whether this line is the job prefill's deposit credit: that exact
 * label (spacing aside) and a negative amount. Its detail text is ignored, so a
 * note typed on the credit does not make it taxable.
 *
 * A deposit is money already paid against the quote's total, tax included, so
 * it comes off after tax, as the Deposit field does and as the quote itself
 * does. The page summed the credit into the subtotal it took the discount and
 * tax from, so an invoice from a job charged tax on the goods less the deposit
 * and under-billed by deposit x rate.
 */
export function isDepositCreditLine(line: { description: string; quantity: number; unit_amount: number }): boolean {
  return (line.description ?? "").trim() === DEPOSIT_CREDIT_LABEL && line.quantity * line.unit_amount < 0;
}

/** What the form bills before discount, tax and credits: every line except the deposit credit. */
export function invoiceChargesSubtotal(lines: readonly InvoiceFormLine[]): number {
  return lines.reduce((sum, li) => (isDepositCreditLine(li) ? sum : sum + li.quantity * li.unit_amount), 0);
}

/** The deposit credits on the form, in dollars: 0 or negative. */
export function invoiceCreditsDollars(lines: readonly InvoiceFormLine[]): number {
  return lines.reduce((sum, li) => (isDepositCreditLine(li) ? sum + li.quantity * li.unit_amount : sum), 0);
}

/** The form's discount in dollars: a percentage of the subtotal, or a flat figure. */
export function invoiceDiscountDollars(subtotal: number, type: InvoiceDiscountType, value: number): number {
  if (value <= 0) return 0;
  return type === "percent" ? subtotal * (value / 100) : value;
}

/** The form's tax in dollars, on the subtotal after discount, rounded to whole cents. */
export function invoiceTaxDollars(subtotal: number, discountDollars: number, rate: number): number {
  if (rate <= 0) return 0;
  return toDollars(Math.round(toCents(Math.max(0, subtotal - discountDollars)) * rate / 100));
}

export interface InvoiceAdjustments {
  discountType: InvoiceDiscountType;
  discountValue: number;
  discountDollars: number;
  taxRate: number;
  taxDollars: number;
  depositDollars: number;
}

/**
 * The lines Save adds after the office's own: the discount, the tax and the
 * deposit. invoices has no discount, tax or deposit columns, so these lines are
 * the only record of them, and splitInvoiceAdjustmentLines reads them back.
 * Labels and order must stay exactly as they are, or saved invoices stop being
 * recognised.
 */
export function invoiceAdjustmentLines(a: InvoiceAdjustments): InvoiceFormLine[] {
  const lines: InvoiceFormLine[] = [];
  if (a.discountDollars > 0) {
    const label = a.discountType === "percent" ? `Discount (${a.discountValue}%)` : "Discount";
    lines.push({ description: label, detailDescription: "", quantity: 1, unit_amount: -a.discountDollars });
  }
  if (a.taxDollars > 0) {
    lines.push({ description: `Tax (${a.taxRate}%)`, detailDescription: "", quantity: 1, unit_amount: a.taxDollars });
  }
  if (a.depositDollars > 0) {
    lines.push({ description: "Less: Deposit", detailDescription: "", quantity: 1, unit_amount: -a.depositDollars });
  }
  return lines;
}

export interface SplitInvoiceLines {
  items: InvoiceFormLine[];
  discount: { type: InvoiceDiscountType; value: number } | null;
  taxRate: number | null;
  depositDollars: number | null;
}

type AdjustmentKind = "discount" | "tax" | "deposit";

const PERCENT_DISCOUNT = /^Discount \((\d+(?:\.\d+)?)%\)$/;
const TAX = /^Tax \((\d+(?:\.\d+)?)%\)$/;

/** Which generated line this could be, if any. Only exact labels, quantity 1, no detail. */
function adjustmentKind(line: InvoiceFormLine): AdjustmentKind | null {
  if (line.quantity !== 1 || (line.detailDescription ?? "") !== "") return null;
  if ((line.description === "Discount" || PERCENT_DISCOUNT.test(line.description)) && line.unit_amount < 0) return "discount";
  if (TAX.test(line.description) && line.unit_amount >= 0) return "tax";
  if (line.description === "Less: Deposit" && line.unit_amount < 0) return "deposit";
  return null;
}

/**
 * IP-12. Read an invoice's stored lines back into the form: the office's own
 * lines, and the discount, tax and deposit controls that generated the rest.
 *
 * The edit screen used to load the generated lines as ordinary items, with the
 * tax control off, so switching tax back on taxed a subtotal that already held
 * the old Tax line.
 *
 * Nothing about money may change by opening and saving an invoice, so the
 * controls are restored only when rebuilding the lines from them over the
 * remaining items gives back every stored line to the cent. Anything else (a
 * line typed by hand with one of these labels, a total edited elsewhere, a
 * label that appears twice) returns the lines unchanged and no controls. "Less:
 * Deposit already paid" (the job prefill's credit) and the card fee line are
 * never generated here, so they are always ordinary items.
 *
 * The deposit credit is still an item, but since XC-03 it is outside the
 * discount and tax base, as it is on the form. A job invoice saved before that,
 * whose Tax was worked out net of the credit, fails the to-the-cent rebuild and
 * loads unchanged with every control off (see invoiceFormControls), so opening
 * and saving it changes no money.
 */
export function splitInvoiceAdjustmentLines(lines: readonly InvoiceFormLine[]): SplitInvoiceLines {
  const unchanged: SplitInvoiceLines = { items: [...lines], discount: null, taxRate: null, depositDollars: null };
  const found: Partial<Record<AdjustmentKind, InvoiceFormLine>> = {};
  const items: InvoiceFormLine[] = [];
  for (const line of lines) {
    const kind = adjustmentKind(line);
    if (!kind) {
      items.push(line);
      continue;
    }
    if (found[kind]) return unchanged;
    found[kind] = line;
  }
  if (!found.discount && !found.tax && !found.deposit) return unchanged;

  const percent = found.discount ? PERCENT_DISCOUNT.exec(found.discount.description) : null;
  const discount = found.discount
    ? percent
      ? { type: "percent" as const, value: Number(percent[1]) }
      : { type: "dollar" as const, value: -found.discount.unit_amount }
    : null;
  const taxMatch = found.tax ? TAX.exec(found.tax.description) : null;
  const taxRate = taxMatch ? Number(taxMatch[1]) : null;
  const depositDollars = found.deposit ? -found.deposit.unit_amount : null;

  // The same base the form computes from its lines: the charges, not the credit.
  const subtotal = invoiceChargesSubtotal(items);
  const discountDollars = discount ? invoiceDiscountDollars(subtotal, discount.type, discount.value) : 0;
  const rebuilt = invoiceAdjustmentLines({
    discountType: discount?.type ?? "dollar",
    discountValue: discount?.value ?? 0,
    discountDollars,
    taxRate: taxRate ?? 0,
    taxDollars: taxRate !== null ? invoiceTaxDollars(subtotal, discountDollars, taxRate) : 0,
    depositDollars: depositDollars ?? 0,
  });

  const stored = [found.discount, found.tax, found.deposit].filter((l): l is InvoiceFormLine => !!l);
  if (rebuilt.length !== stored.length) return unchanged;
  for (const line of rebuilt) {
    const match = stored.find((s) => s.description === line.description);
    if (!match || toCents(match.unit_amount) !== toCents(line.unit_amount)) return unchanged;
  }
  return { items, discount, taxRate, depositDollars };
}

/** Everything the edit screen sets from an invoice's stored lines. */
export interface InvoiceFormControls {
  lineItems: InvoiceFormLine[];
  discountType: InvoiceDiscountType;
  discountValue: number;
  showDiscount: boolean;
  taxRate: number;
  showTax: boolean;
  depositAmount: number;
  showDeposit: boolean;
}

/**
 * IP-23. Every control, off included, so the edit form is exactly what the
 * stored lines say, whatever it held before.
 *
 * Since IP-23 a create that stays on the form reloads over its own session, and
 * the loader used to turn controls on and never off. A control left on over
 * lines that failed the rebuild (a line typed with a generated label, a priced
 * line with no name that Save dropped but the tax counted) charged the discount
 * or tax a second time on the next Save.
 */
export function invoiceFormControls(split: SplitInvoiceLines): InvoiceFormControls {
  return {
    lineItems: split.items,
    discountType: split.discount?.type ?? "dollar",
    discountValue: split.discount?.value ?? 0,
    showDiscount: !!split.discount,
    taxRate: split.taxRate ?? 0,
    showTax: split.taxRate !== null,
    depositAmount: split.depositDollars ?? 0,
    showDeposit: split.depositDollars !== null,
  };
}
