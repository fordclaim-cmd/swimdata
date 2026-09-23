import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { finalizeActionLabel, finalizeOutcomeToast } from "@/lib/invoice-finalize-outcome";

/**
 * IP-24 review. finalize on a draft with no Stripe invoice contacts nobody, but
 * on a draft that already has a Stripe twin it finalizes that invoice and Stripe
 * emails the customer. Such a draft exists when a sending create saved the row
 * and then its finalize call failed. Telling the office "No email or text was
 * sent" there sends it to contact the customer a second time.
 */
describe("finalizeOutcomeToast", () => {
  const read = (p: string) => readFileSync(resolve(__dirname, "../../..", p), "utf8");

  it("says Stripe emailed the customer when the server says so", () => {
    const t = finalizeOutcomeToast({ emailed: true }, null);
    expect(t.title).toBe("Invoice sent");
    expect(t.description).toMatch(/Stripe emailed the invoice to the customer/);
  });

  it("says nothing was sent when the server says nobody was emailed, whatever the row says", () => {
    const t = finalizeOutcomeToast({ emailed: false }, "in_123");
    expect(t.title).toBe("Marked as sent");
    expect(t.description).toMatch(/No email or text was sent/);
  });

  it("falls back on the row's Stripe invoice while the deployed function does not answer emailed", () => {
    expect(finalizeOutcomeToast({ success: true }, "in_123").title).toBe("Invoice sent");
    expect(finalizeOutcomeToast({ success: true }, null).title).toBe("Marked as sent");
    expect(finalizeOutcomeToast(undefined, "").title).toBe("Marked as sent");
    expect(finalizeOutcomeToast({ emailed: false }, null, "No email was sent.").description).toBe("No email was sent.");
    expect(finalizeOutcomeToast({ emailed: true }, null, "No email was sent.").description).toMatch(/Stripe emailed/);
  });

  it("labels the draft action by what it will do", () => {
    expect(finalizeActionLabel("in_123")).toBe("Send via Stripe");
    expect(finalizeActionLabel(null)).toBe("Mark as Sent");
    expect(finalizeActionLabel(undefined)).toBe("Mark as Sent");
  });

  it("manage-invoices finalize answers whether a customer was emailed", () => {
    const src = read("supabase/functions/manage-invoices/index.ts");
    const start = src.indexOf('if (action === "finalize")');
    const end = src.indexOf('if (action === "send_portal_email")');
    const block = src.slice(start, end);
    expect(block).toMatch(/success: true, emailed: false/);
    expect(block).toMatch(/success: true, emailed\b/);
    expect(block).toMatch(/emailed = true/);
  });

  it("every screen that calls finalize toasts through the shared outcome and selects stripe_invoice_id", () => {
    for (const page of ["src/pages/Invoices.tsx", "src/pages/CustomerDetail.tsx", "src/pages/InvoiceDetail.tsx"]) {
      const src = read(page);
      expect(src, page).toMatch(/finalizeOutcomeToast\(/);
    }
    for (const page of ["src/pages/Invoices.tsx", "src/pages/CustomerDetail.tsx"]) {
      expect(read(page), page).toMatch(/finalizeActionLabel\(/);
    }
    // The list and billing-tab selects carry stripe_invoice_id for the fallback.
    expect(read("src/pages/Invoices.tsx")).toMatch(/\.select\("id, status, [^"]*stripe_invoice_id/);
    expect(read("src/pages/CustomerDetail.tsx")).toMatch(/\.select\("id, invoice_number[^"]*stripe_invoice_id/);
  });
});
