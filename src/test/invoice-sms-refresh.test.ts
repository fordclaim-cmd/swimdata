import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * A TEXTED DRAFT IS SENT, AND THE SCREEN SAYS SO (IP-43).
 *
 * send-document-sms moves a draft invoice to sent after texting it. The invoice
 * page and the edit screen mounted InvoiceSmsDialog without onSent, so neither
 * refetched: the page kept offering "Send Invoice", and the edit screen kept
 * editing a draft whose next Save manage-invoices refuses.
 */
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

function smsDialog(rel: string): string {
  const src = read(rel);
  const start = src.indexOf("<InvoiceSmsDialog");
  if (start < 0) throw new Error(`<InvoiceSmsDialog not found in ${rel}`);
  const end = src.indexOf("\n      />", start);
  if (end < 0) throw new Error(`end of <InvoiceSmsDialog not found in ${rel}`);
  return src.slice(start, end);
}

describe("InvoiceSmsDialog refreshes the invoice after a text", () => {
  it("the invoice page refetches the invoice", () => {
    const el = smsDialog("src/pages/InvoiceDetail.tsx");
    expect(el).toContain("onSent=");
    expect(el).toContain('queryKey: ["invoice", id]');
    expect(el).toContain('queryKey: ["invoices"]');
  });

  it("the edit screen refetches and leaves for the invoice page, like the email path", () => {
    const el = smsDialog("src/pages/InvoiceCreate.tsx");
    expect(el).toContain("onSent=");
    expect(el).toContain('queryKey: ["invoice", sentId]');
    expect(el).toContain('queryKey: ["invoice-edit", sentId]');
    expect(el).toContain("navigate(`/invoices/${sentId}`)");
  });
});
