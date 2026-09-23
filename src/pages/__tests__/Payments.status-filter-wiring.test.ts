import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * THE PAYMENTS TAB FILTERS ON STATUSES INVOICES ACTUALLY HAVE (IP-48).
 *
 * payments-tab-status.test.ts proves the filter list is right; this proves the
 * page uses it and that none of the invented status names survive on the
 * screens that had them.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

describe("Payments status filter wiring (IP-48)", () => {
  it("builds the Status filter from the shared list", () => {
    const src = read("src/pages/Payments.tsx");
    expect(src).toContain('from "@/lib/payments-tab-status"');
    expect(src).toContain("matchesPaymentsTabFilter(statusFilter, p.status)");
    expect(src).toContain("paymentsTabFilterLabel(statusFilter)");
    expect(src).toContain("PAYMENTS_TAB_STATUS_FILTERS");
  });

  it("no longer names statuses the invoice_status enum does not have", () => {
    const src = read("src/pages/Payments.tsx");
    expect(src).not.toContain("partial_refund\"");
    expect(src).not.toContain('p.status === "disputed"');
    expect(src).not.toContain('p.status === "failed"');
    expect(src).not.toContain('p.status === "open"');
  });

  it("badges a sent invoice as sent in the client's billing history", () => {
    const src = read("src/pages/CustomerDetail.tsx");
    expect(src).not.toContain('entry.status === "open"');
    expect(src).toContain('entry.status === "sent" && entry.type === "invoice"');
  });
});
