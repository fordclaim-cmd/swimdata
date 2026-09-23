import { billableQuoteLines, splitQuoteLineDescription } from "../../supabase/functions/_shared/quote-lines";

/**
 * The printed quote: the document "Print or Save PDF" hands to the printer or,
 * in the app, to the share sheet.
 *
 * It was built inline in QuoteDetail and printed each line's raw description
 * ("[OPTIONAL] Heater: install"), always showed Qty and Unit Price whatever the
 * document settings said, called an estimate a Quote, and left out the company
 * name, the subtotal, the required deposit and its wording, what had been paid,
 * and the contract (QT-31). This builds it from the same facts the quote page
 * shows. Pure, so it is tested without a browser.
 */

export interface QuotePrintLine {
  description: string | null;
  quantity: number | string | null;
  unit_amount: number | null;
  amount: number | null;
}

export interface QuotePrintInput {
  /** "Quote" or "Estimate", per quote_refer_as_estimate. */
  docLabel: string;
  quoteNumber: string;
  subject: string | null;
  createdAt: string | null;
  /** The tenant's own name; "" means it is unknown and is left off, never guessed. */
  companyName: string;
  showCompanyName: boolean;
  customer: {
    name?: string | null;
    business_name?: string | null;
    customer_type?: string | null;
    email?: string | null;
    phone?: string | null;
  } | null;
  location: {
    name?: string | null;
    address?: string | null;
    city?: string | null;
    state?: string | null;
    zip?: string | null;
  } | null;
  lines: readonly QuotePrintLine[];
  show: { qty: boolean; unitPrice: boolean; lineTotal: boolean; totalsFooter: boolean };
  discountCents: number;
  taxRate: number;
  amountTotalCents: number;
  depositMode: string | null;
  depositAmountCents: number;
  depositLanguage: string | null;
  depositPaidCents: number;
  notes: string | null;
  contractText: string | null;
}

// Every value lands in text content or a double-quoted attribute, so an
// apostrophe needs no escaping and "Smith's Pools" stays readable in the source
// of the saved file.
const esc = (s: unknown) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/** Integer cents as dollars, e.g. 150000 -> "$1,500.00". */
const money = (cents: number) =>
  `$${((Number(cents) || 0) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Text that keeps its line breaks once printed. */
const para = (s: string) => esc(s).replace(/\r?\n/g, "<br/>");

const formatDate = (iso: string | null) => {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
};

export function buildQuotePrintHtml(input: QuotePrintInput): string {
  const { show } = input;
  const title = `${input.docLabel} #${input.quoteNumber}`;
  const company = input.showCompanyName && input.companyName.trim() ? input.companyName.trim() : "";

  const customer = input.customer ?? {};
  const clientBlock = [
    customer.customer_type === "commercial" && customer.business_name ? `<div><strong>${esc(customer.business_name)}</strong></div>` : "",
    customer.name ? `<div>${esc(customer.name)}</div>` : "",
    customer.email ? `<div>${esc(customer.email)}</div>` : "",
    customer.phone ? `<div>${esc(customer.phone)}</div>` : "",
  ].join("");
  const loc = input.location ?? {};
  const cityLine = [loc.city, [loc.state, loc.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  const propertyBlock = [
    loc.name ? `<div>${esc(loc.name)}</div>` : "",
    loc.address ? `<div>${esc(loc.address)}</div>` : "",
    cityLine ? `<div>${esc(cityLine)}</div>` : "",
  ].join("");

  const head = [
    "<th>Description</th>",
    show.qty ? '<th class="num">Qty</th>' : "",
    show.unitPrice ? '<th class="num">Unit Price</th>' : "",
    show.lineTotal ? '<th class="num">Total</th>' : "",
  ].join("");
  const rows = input.lines
    .map((li) => {
      const { name, description, optional } = splitQuoteLineDescription(li.description);
      return [
        "<tr><td>",
        `<div><strong>${esc(name)}</strong>${optional ? ' <span class="tag">(Optional)</span>' : ""}</div>`,
        description ? `<div class="muted">${para(description)}</div>` : "",
        "</td>",
        show.qty ? `<td class="num">${esc(Number(li.quantity))}</td>` : "",
        show.unitPrice ? `<td class="num">${money(li.unit_amount ?? 0)}</td>` : "",
        show.lineTotal ? `<td class="num">${money(li.amount ?? 0)}</td>` : "",
        "</tr>",
      ].join("");
    })
    .join("");

  const totals: string[] = [];
  if (show.totalsFooter) {
    // Optional add-ons are listed but are not in the total, so not in the
    // subtotal either (QT-24).
    const subtotal = billableQuoteLines(input.lines).reduce((s, li) => s + (Number(li.amount) || 0), 0);
    totals.push(`<div>Subtotal: ${money(subtotal)}</div>`);
    if (input.discountCents > 0) totals.push(`<div>Discount: -${money(input.discountCents)}</div>`);
    if (input.taxRate > 0) {
      // The quote page's own figure: the tax inside a tax-inclusive total.
      const tax = Math.round((input.amountTotalCents * input.taxRate) / (100 + input.taxRate));
      totals.push(`<div>Tax (${esc(input.taxRate)}%): ${money(tax)}</div>`);
    }
    totals.push(`<div class="total-row">Total: ${money(input.amountTotalCents)}</div>`);
  }
  const hasDeposit = input.depositMode === "deposit" && input.depositAmountCents > 0;
  if (hasDeposit) {
    totals.push(`<div class="total-row">Required Deposit: ${money(input.depositAmountCents)}</div>`);
    if (input.depositLanguage) {
      const wording = input.depositLanguage.replace(/\{\{DEPOSIT_AMOUNT\}\}/gi, money(input.depositAmountCents));
      totals.push(`<div class="muted">${para(wording)}</div>`);
    }
  }
  if (input.depositPaidCents > 0) totals.push(`<div>Deposit Paid: ${money(input.depositPaidCents)}</div>`);

  return `<!doctype html>
<html><head><meta charset="utf-8"><title>${esc(title)}${input.subject ? ` - ${esc(input.subject)}` : ""}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; padding: 40px; color: #1a1a1a; }
  table { width: 100%; border-collapse: collapse; margin: 20px 0; }
  th, td { text-align: left; padding: 10px 12px; border-bottom: 1px solid #e5e5e5; vertical-align: top; }
  th { background: #f5f5f5; font-size: 12px; font-weight: 600; text-transform: uppercase; }
  .num { text-align: right; white-space: nowrap; }
  .header { display: flex; justify-content: space-between; margin-bottom: 30px; }
  .company { font-size: 18px; font-weight: 700; margin-bottom: 12px; }
  .title { font-size: 28px; font-weight: 700; }
  .muted { color: #666; font-size: 14px; }
  .tag { color: #666; font-size: 12px; font-weight: 400; }
  .totals { text-align: right; margin-top: 20px; }
  .total-row { font-weight: 700; font-size: 16px; }
  .section { margin-bottom: 20px; }
  .section h3 { font-size: 13px; font-weight: 600; color: #888; margin-bottom: 6px; }
  .box { margin-top: 30px; padding: 16px; background: #f9f9f9; border-radius: 8px; }
  @media print { body { padding: 20px; } }
</style></head><body>
${company ? `<div class="company">${esc(company)}</div>` : ""}
<div class="header">
  <div><div class="title">${esc(title)}</div><div class="muted">${esc(input.subject ?? "")}</div></div>
  <div class="muted">${esc(formatDate(input.createdAt))}</div>
</div>
<div style="display:grid;grid-template-columns:1fr 1fr;gap:20px;margin-bottom:30px">
  <div class="section"><h3>Client</h3>${clientBlock}</div>
  <div class="section"><h3>Property</h3>${propertyBlock}</div>
</div>
<table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table>
${totals.length ? `<div class="totals">${totals.join("")}</div>` : ""}
${input.notes ? `<div class="box"><h3>Client Message</h3>${para(input.notes)}</div>` : ""}
${input.contractText ? `<div class="box"><h3>Contract / Disclaimer</h3>${para(input.contractText)}</div>` : ""}
</body></html>`;
}
