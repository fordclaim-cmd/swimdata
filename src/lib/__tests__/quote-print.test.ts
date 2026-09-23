/**
 * QT-31. Print or Save PDF built its own page that printed "[OPTIONAL] " in the
 * line text, ignored the document settings, called an estimate a Quote, and
 * left out the company, the subtotal, the deposit, what had been paid and the
 * contract. buildQuotePrintHtml prints what the quote page shows.
 */
import { describe, it, expect } from "vitest";
import { buildQuotePrintHtml, type QuotePrintInput } from "@/lib/quote-print";

const BASE: QuotePrintInput = {
  docLabel: "Quote",
  quoteNumber: "042",
  subject: "Heater install",
  createdAt: "2026-09-01T12:00:00Z",
  companyName: "Test Pools",
  showCompanyName: true,
  customer: { name: "Jane Homeowner", email: "jane@example.com", phone: null },
  location: { name: "Home", address: "1 Pool Ln", city: "Tampa", state: "FL", zip: "33601" },
  lines: [
    { description: "Heater: install and plumb", quantity: 1.5, unit_amount: 20000, amount: 30000 },
    { description: "[OPTIONAL] Cover: solar blanket", quantity: 1, unit_amount: 9900, amount: 9900 },
  ],
  show: { qty: true, unitPrice: true, lineTotal: true, totalsFooter: true },
  discountCents: 0,
  taxRate: 0,
  amountTotalCents: 30000,
  depositMode: "deposit",
  depositAmountCents: 7500,
  depositLanguage: "A deposit of {{DEPOSIT_AMOUNT}} is due on approval.",
  depositPaidCents: 2500,
  notes: "Thanks for choosing us.",
  contractText: "Work is warranted for one year.",
};

describe("buildQuotePrintHtml (QT-31)", () => {
  it("prints line names, marks add-ons (Optional), and leaves them out of the subtotal", () => {
    const html = buildQuotePrintHtml(BASE);
    expect(html).not.toContain("[OPTIONAL] ");
    expect(html).toContain("<strong>Cover</strong> <span class=\"tag\">(Optional)</span>");
    expect(html).toContain("solar blanket");
    expect(html).toContain("Subtotal: $300.00");
    expect(html).toContain("Total: $300.00");
    // The quantity as stored.
    expect(html).toContain(">1.5<");
  });

  it("carries the company, the deposit with its wording, what was paid, the message and the contract", () => {
    const html = buildQuotePrintHtml(BASE);
    expect(html).toContain('<div class="company">Test Pools</div>');
    expect(html).toContain("Quote #042");
    expect(html).toContain("Required Deposit: $75.00");
    expect(html).toContain("A deposit of $75.00 is due on approval.");
    expect(html).toContain("Deposit Paid: $25.00");
    expect(html).toContain("Thanks for choosing us.");
    expect(html).toContain("Contract / Disclaimer");
    expect(html).toContain("Work is warranted for one year.");
  });

  it("a company name with an apostrophe is printed as written", () => {
    expect(buildQuotePrintHtml({ ...BASE, companyName: "Smith's Best Pool Guys" })).toContain("Smith's Best Pool Guys");
  });

  it("names no company when it is unknown or hidden", () => {
    expect(buildQuotePrintHtml({ ...BASE, companyName: "" })).not.toContain('class="company"');
    expect(buildQuotePrintHtml({ ...BASE, showCompanyName: false })).not.toContain("Test Pools");
  });

  it("an estimate is printed as one", () => {
    expect(buildQuotePrintHtml({ ...BASE, docLabel: "Estimate" })).toContain("Estimate #042");
  });

  it("the document settings hide the unit price column and the totals block", () => {
    const html = buildQuotePrintHtml({ ...BASE, show: { ...BASE.show, unitPrice: false, totalsFooter: false } });
    expect(html).not.toContain("Unit Price");
    expect(html).not.toContain("$200.00");
    expect(html).not.toContain("Subtotal");
    expect(html).not.toContain("Total: $300.00");
  });

  it("escapes what the office typed", () => {
    const html = buildQuotePrintHtml({
      ...BASE,
      lines: [{ description: "Pump: <script>alert(1)</script>", quantity: 1, unit_amount: 100, amount: 100 }],
    });
    expect(html).not.toContain("<script>alert");
    expect(html).toContain("&lt;script&gt;");
  });
});
