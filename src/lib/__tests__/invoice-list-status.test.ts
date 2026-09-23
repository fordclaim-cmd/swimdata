import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  BILLED_INVOICE_STATUSES,
  INVOICE_STATUS_FILTERS,
  invoiceBalanceCents,
  invoiceListStats,
  invoiceListStatus,
  isAwaitingPayment,
  matchesInvoiceSearch,
  matchesInvoiceStatusFilter,
  outstandingReceivables,
  type InvoiceListRow,
} from "@/lib/invoice-list-status";

/**
 * WHAT THE INVOICE LIST CALLS EACH INVOICE, AND WHAT ITS COUNTERS ADD UP (IP-20).
 *
 * The list knew draft, sent, partial, paid and void. A written-off, refunded or
 * part-refunded invoice fell back to the "Draft" badge, and "awaiting payment"
 * meant anything not paid, void or draft, so those invoices were counted as
 * past due and awaiting payment. The Overview added up invoice totals rather
 * than what is still owed, and the Sent option counted sent and partial
 * invoices, past due or not, while picking it listed only sent ones that are not
 * past due.
 *
 * Awaiting payment is now what a homeowner may still pay online
 * (PAYABLE_INVOICE_STATUSES: sent, partial, partially_refunded), and every
 * option's count is the length of the list that option shows.
 */

const TODAY = "2026-09-17";
const YESTERDAY = "2026-09-16";

const row = (id: string, status: string, amount_due: number, amount_paid = 0, due_date: string | null = null): InvoiceListRow & { id: string } => ({
  id,
  status,
  amount_due,
  amount_paid,
  due_date,
});

// The seed of the e2e list test.
const draft = row("draft", "draft", 11_000);
const partial = row("partial", "partial", 500_000, 250_000, YESTERDAY);
const badDebt = row("bad_debt", "bad_debt", 12_000);
const refunded = row("refunded", "refunded", 13_000);
const partRefunded = row("part_refunded", "partially_refunded", 14_000, 7_000);
const voided = row("void", "void", 15_000);
const pastDue = row("past_due", "sent", 16_000, 0, YESTERDAY);
const seeded = [draft, partial, badDebt, refunded, partRefunded, voided, pastDue];

describe("isAwaitingPayment", () => {
  it("is sent, partial and partially_refunded", () => {
    const awaiting = ["draft", "sent", "partial", "paid", "void", "bad_debt", "refunded", "partially_refunded", null, "open"].filter((s) =>
      isAwaitingPayment(s),
    );
    expect(awaiting).toEqual(["sent", "partial", "partially_refunded"]);
  });
});

describe("invoiceListStatus", () => {
  it("only an invoice awaiting payment goes past due", () => {
    expect(invoiceListStatus(pastDue, TODAY)).toBe("past_due");
    expect(invoiceListStatus(partial, TODAY)).toBe("past_due");
    expect(invoiceListStatus({ ...partRefunded, due_date: YESTERDAY }, TODAY)).toBe("past_due");
    expect(invoiceListStatus(partRefunded, TODAY)).toBe("partially_refunded");
    expect(invoiceListStatus({ ...pastDue, due_date: TODAY }, TODAY)).toBe("sent");
    for (const s of ["draft", "bad_debt", "refunded", "paid", "void"]) {
      expect(invoiceListStatus(row(s, s, 1_000, 0, YESTERDAY), TODAY), s).toBe(s);
    }
  });

  it("reads a timestamp due date by its day", () => {
    expect(invoiceListStatus({ ...pastDue, due_date: `${YESTERDAY}T23:59:59+00:00` }, TODAY)).toBe("past_due");
  });
});

describe("invoiceBalanceCents", () => {
  it("is what is still owed, never below zero", () => {
    expect(invoiceBalanceCents(partial)).toBe(250_000);
    expect(invoiceBalanceCents(row("x", "paid", 1_000, 1_200))).toBe(0);
    expect(invoiceBalanceCents({ status: "sent", amount_due: null, amount_paid: null })).toBe(0);
  });
});

describe("invoiceListStats over the e2e seed", () => {
  const stats = invoiceListStats(seeded, TODAY);

  it("past due counts and sums only invoices awaiting payment, by what is still owed", () => {
    expect(stats.pastDueCount).toBe(2);
    expect(stats.pastDueAmount).toBe(250_000 + 16_000);
  });

  it("awaiting payment is sent, partial and part-refunded", () => {
    expect(stats.awaitingAllCount).toBe(3);
    expect(stats.notYetDueCount).toBe(1);
  });

  it("the Overview's Sent line sums what is still owed on sent and partial invoices", () => {
    expect(stats.sentCount).toBe(2);
    expect(stats.sentAmount).toBe(250_000 + 16_000);
  });

  it("drafts, paid, totals and the average leave void out", () => {
    expect(stats.draftCount).toBe(1);
    expect(stats.draftAmount).toBe(11_000);
    expect(stats.paidCount).toBe(0);
    expect(stats.totalInvoices).toBe(6);
    expect(stats.totalAmount).toBe(11_000 + 500_000 + 12_000 + 13_000 + 14_000 + 16_000);
    expect(stats.avgInvoice).toBe(stats.totalAmount / 6);
  });

  it("every option promises exactly the rows it lists", () => {
    for (const f of INVOICE_STATUS_FILTERS) {
      const listed = seeded.filter((i) => matchesInvoiceStatusFilter(i, f, TODAY)).length;
      expect(stats.optionCounts[f], f).toBe(listed);
    }
    expect(stats.optionCounts.sent).toBe(0);
    expect(stats.optionCounts.past_due).toBe(2);
    expect(stats.optionCounts.bad_debt).toBe(1);
    expect(stats.optionCounts.refunded).toBe(1);
    expect(stats.optionCounts.partially_refunded).toBe(1);
  });

  it("a void invoice is listed only under Void", () => {
    for (const f of INVOICE_STATUS_FILTERS) {
      expect(matchesInvoiceStatusFilter(voided, f, TODAY), f).toBe(f === "void");
    }
  });

  it("an empty list divides by nothing", () => {
    expect(invoiceListStats([], TODAY).avgInvoice).toBe(0);
  });
});

describe("the pages use these rules", () => {
  const HERE = path.dirname(fileURLToPath(import.meta.url));
  const ROOT = path.resolve(HERE, "..", "..", "..");
  const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

  it("the invoice list labels every status and counts through the shared module", () => {
    const list = read("src/pages/Invoices.tsx");
    expect(list).toContain('from "@/lib/invoice-list-status"');
    const config = list.slice(list.indexOf("const STATUS_CONFIG"), list.indexOf("};", list.indexOf("const STATUS_CONFIG")));
    for (const key of ["bad_debt:", "refunded:", "partially_refunded:"]) expect(config, key).toContain(key);
    expect(list).not.toContain('["paid", "void", "draft"]');
    expect(list).toContain("invoiceListStats(");
    expect(list).toContain("matchesInvoiceStatusFilter(");
    expect(list).toContain("stats.optionCounts");
  });

  it("the printed invoice and the client preview stamp Past Due only on an invoice still awaiting payment", () => {
    const detail = read("src/pages/InvoiceDetail.tsx");
    expect(detail).toMatch(/invoice_late_stamp && invoice\.due_date && isPayableInvoiceStatus\(invoice\.status\)/);
    expect(detail).toMatch(/invoice_return_stub && \(invoice\.status === "draft" \|\| isPayableInvoiceStatus\(invoice\.status\)\)/);
    const preview = read("src/components/ClientPreviewDialog.tsx");
    expect(preview).toMatch(/const isOverdue = [^\n]*isPayableInvoiceStatus\(data\.status\)/);
    expect(preview).toMatch(/invoice_return_stub && \(data\.status === "draft" \|\| isPayableInvoiceStatus\(data\.status\)\)/);
  });
});

describe("which invoices count as billed this month on the uninvoiced worklist (IP-35)", () => {
  it("counts every issued invoice, part-paid and refunded included, and leaves out drafts and void ones", () => {
    const billed: readonly string[] = BILLED_INVOICE_STATUSES;
    for (const s of ["sent", "partial", "paid", "partially_refunded", "refunded", "bad_debt"]) {
      expect(billed).toContain(s);
    }
    expect(billed).not.toContain("draft");
    expect(billed).not.toContain("void");
  });

  it("is what the worklist's this-month query reads", () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
    const page = readFileSync(path.join(root, "src/pages/Invoices.tsx"), "utf8");
    expect(page).toMatch(/\.in\("status", \[\.\.\.BILLED_INVOICE_STATUSES\]\)/);
    expect(page).not.toMatch(/\.in\("status", \["paid", "sent"\]\)/);
  });
});

/**
 * SEARCH FINDS THE NUMBER EVERY ROW PRINTS (IP-47).
 *
 * Each row shows "#1924", but the search matched only the customer's name, the
 * description and the id, so typing the number the office sees found nothing.
 */
describe("matchesInvoiceSearch", () => {
  const inv = {
    id: "3f2a9c10-0000-4000-8000-000000000000",
    invoice_number: 1924,
    description: "Pump repair",
    customers: { name: "Jane Rivera" },
  };

  it("finds an invoice by its number, with or without the #, and by part of it", () => {
    expect(matchesInvoiceSearch(inv, "1924")).toBe(true);
    expect(matchesInvoiceSearch(inv, "#1924")).toBe(true);
    expect(matchesInvoiceSearch(inv, " #1924 ")).toBe(true);
    expect(matchesInvoiceSearch(inv, "192")).toBe(true);
  });

  it("still finds it by customer name, description and id prefix", () => {
    expect(matchesInvoiceSearch(inv, "rivera")).toBe(true);
    expect(matchesInvoiceSearch(inv, "PUMP")).toBe(true);
    expect(matchesInvoiceSearch(inv, "3F2A9C")).toBe(true);
  });

  it("does not match an unrelated number, and an empty query matches everything", () => {
    expect(matchesInvoiceSearch(inv, "5555")).toBe(false);
    expect(matchesInvoiceSearch(inv, "")).toBe(true);
    expect(matchesInvoiceSearch(inv, "   ")).toBe(true);
  });

  it("never matches an unnumbered invoice on a lone #", () => {
    const unnumbered = { id: "abcdef12-0000", invoice_number: null, description: null, customers: null };
    expect(matchesInvoiceSearch(unnumbered, "#")).toBe(false);
    expect(matchesInvoiceSearch(unnumbered, "abcdef")).toBe(true);
  });

  it("is what the invoice list filters with", () => {
    const HERE = path.dirname(fileURLToPath(import.meta.url));
    const page = readFileSync(path.resolve(HERE, "..", "..", "pages", "Invoices.tsx"), "utf8");
    expect(page).toContain("matchesInvoiceSearch(inv, searchQuery)");
  });
});

describe("outstandingReceivables (IP-50 review)", () => {
  it("counts and sums only invoices that still owe money", () => {
    const rows = [
      { amount_due: 10000, amount_paid: 2500 }, // partial: owes 75.00
      { amount_due: 5000, amount_paid: 0 }, // sent: owes 50.00
      { amount_due: 8000, amount_paid: 8000 }, // partially_refunded, settled: owes nothing
      { amount_due: 3000, amount_paid: 4000 }, // overpaid: never negative, never counted
    ];
    expect(outstandingReceivables(rows)).toEqual({ cents: 12500, count: 2 });
  });

  it("a part-refunded invoice with no balance adds to neither figure", () => {
    expect(outstandingReceivables([{ amount_due: 8000, amount_paid: 8000 }])).toEqual({ cents: 0, count: 0 });
    expect(outstandingReceivables([{ amount_due: null, amount_paid: null }])).toEqual({ cents: 0, count: 0 });
  });
});
