import { isPayableInvoiceStatus } from "../../supabase/functions/_shared/invoice-payable";

/**
 * What the invoice list (src/pages/Invoices.tsx) calls each invoice, which
 * status filter lists it, and what the Overview and the filter counts add up.
 * Tested directly in src/lib/__tests__/invoice-list-status.test.ts.
 *
 * IP-20. The list treated "awaiting payment" as anything not paid, void or
 * draft, so an invoice written off as bad debt or refunded was counted, and
 * labelled, as past due. Its money lines summed invoice totals rather than what
 * is still owed, and the Sent option counted sent and partial invoices, past
 * due or not, while picking it listed only sent ones that are not past due.
 *
 * Awaiting payment is PAYABLE_INVOICE_STATUSES from the portal's shared rule:
 * sent, partial and partially_refunded, the invoices a homeowner is still asked
 * to pay. A later change to what homeowners may pay online changes this list
 * with it, on purpose.
 */

export interface InvoiceListRow {
  status: string | null;
  due_date?: string | null;
  amount_due: number | null;
  amount_paid: number | null;
}

export const INVOICE_STATUS_FILTERS = [
  "all",
  "past_due",
  "not_yet_due",
  "awaiting_all",
  "draft",
  "sent",
  "paid",
  "void",
  "bad_debt",
  "refunded",
  "partially_refunded",
] as const;

export type InvoiceStatusFilter = (typeof INVOICE_STATUS_FILTERS)[number];

/**
 * IP-35. The invoices that mean a customer was billed, for the Uninvoiced
 * worklist's "no invoice sent or paid this month". Every status but draft and
 * void was issued to the customer: partial is sent and part-paid, and a
 * refunded or written-off invoice was still sent. The worklist read only paid
 * and sent, so a part-paid customer was offered a second bill for the month.
 */
export const BILLED_INVOICE_STATUSES = ["sent", "partial", "paid", "partially_refunded", "refunded", "bad_debt"] as const;

/**
 * IP-47. Whether an invoice matches the list's search box. Every row prints
 * "#<invoice_number>", so the number the office reads off the list, with or
 * without its "#", must find the invoice as well as the customer's name, the
 * description and the id (whose prefix is what unnumbered rows print).
 */
export function matchesInvoiceSearch(
  inv: {
    invoice_number?: number | null;
    description?: string | null;
    id?: string | null;
    customers?: { name?: string | null } | null;
  },
  query: string,
): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (inv.customers?.name?.toLowerCase().includes(q)) return true;
  if (inv.description?.toLowerCase().includes(q)) return true;
  if (inv.id?.toLowerCase().includes(q)) return true;
  const number = q.replace(/^#/, "");
  return number !== "" && inv.invoice_number != null && String(inv.invoice_number).includes(number);
}

export function isAwaitingPayment(status: string | null | undefined): boolean {
  return isPayableInvoiceStatus(status);
}

/** What is still owed, in cents, never below zero. */
export function invoiceBalanceCents(inv: InvoiceListRow): number {
  return Math.max(0, (inv.amount_due || 0) - (inv.amount_paid || 0));
}

/**
 * What Online Payments' Receivables card shows: the cents still owed and how
 * many invoices owe it. The query fetches every payable status, and most
 * part-refunded invoices owe nothing, so the count takes only rows with a
 * balance; otherwise "N outstanding invoices" would list invoices the dollar
 * figure leaves out (IP-50 review).
 */
export function outstandingReceivables(
  rows: readonly Pick<InvoiceListRow, "amount_due" | "amount_paid">[],
): { cents: number; count: number } {
  let cents = 0;
  let count = 0;
  for (const r of rows) {
    const owed = Math.max(0, (r.amount_due || 0) - (r.amount_paid || 0));
    if (owed > 0) {
      cents += owed;
      count += 1;
    }
  }
  return { cents, count };
}

function isOverdue(inv: InvoiceListRow, todayIso: string): boolean {
  // Date-only: an invoice goes past due after its due day ends, in local time.
  return !!inv.due_date && String(inv.due_date).slice(0, 10) < todayIso;
}

/** The status the list shows: "past_due" for an overdue invoice awaiting payment, otherwise its own. */
export function invoiceListStatus(inv: InvoiceListRow, todayIso: string): string {
  if (isAwaitingPayment(inv.status) && isOverdue(inv, todayIso)) return "past_due";
  return inv.status ?? "";
}

/** Whether the list shows this invoice under this status filter. Void rows appear only under Void. */
export function matchesInvoiceStatusFilter(inv: InvoiceListRow, filter: InvoiceStatusFilter, todayIso: string): boolean {
  if (filter === "void") return inv.status === "void";
  if (inv.status === "void") return false;
  switch (filter) {
    case "all":
      return true;
    case "awaiting_all":
      return isAwaitingPayment(inv.status);
    case "not_yet_due":
      return isAwaitingPayment(inv.status) && invoiceListStatus(inv, todayIso) !== "past_due";
    default:
      return invoiceListStatus(inv, todayIso) === filter;
  }
}

export interface InvoiceListStats {
  pastDueCount: number;
  /** Cents still owed on past-due invoices. */
  pastDueAmount: number;
  notYetDueCount: number;
  awaitingAllCount: number;
  /** Sent and partial invoices, past due or not: the Overview's Sent line. */
  sentCount: number;
  /** Cents still owed on them. */
  sentAmount: number;
  draftCount: number;
  draftAmount: number;
  totalInvoices: number;
  totalAmount: number;
  avgInvoice: number;
  paidCount: number;
  /** For each status option, how many rows picking it lists. */
  optionCounts: Record<InvoiceStatusFilter, number>;
}

/** The Overview figures and the status options' counts. Void invoices are left out of every metric. */
export function invoiceListStats(invoices: readonly InvoiceListRow[], todayIso: string): InvoiceListStats {
  const live = invoices.filter((i) => i.status !== "void");
  const listed = (f: InvoiceStatusFilter) => live.filter((i) => matchesInvoiceStatusFilter(i, f, todayIso));
  const owed = (rows: readonly InvoiceListRow[]) => rows.reduce((s, i) => s + invoiceBalanceCents(i), 0);

  const pastDue = listed("past_due");
  const sent = live.filter((i) => i.status === "sent" || i.status === "partial");
  const drafts = live.filter((i) => i.status === "draft");
  const totalAmount = live.reduce((s, i) => s + (i.amount_due || 0), 0);

  const optionCounts = Object.fromEntries(
    INVOICE_STATUS_FILTERS.map((f) => [f, invoices.filter((i) => matchesInvoiceStatusFilter(i, f, todayIso)).length]),
  ) as Record<InvoiceStatusFilter, number>;

  return {
    pastDueCount: pastDue.length,
    pastDueAmount: owed(pastDue),
    notYetDueCount: listed("not_yet_due").length,
    awaitingAllCount: listed("awaiting_all").length,
    sentCount: sent.length,
    sentAmount: owed(sent),
    draftCount: drafts.length,
    draftAmount: drafts.reduce((s, i) => s + (i.amount_due || 0), 0),
    totalInvoices: live.length,
    totalAmount,
    avgInvoice: live.length > 0 ? totalAmount / live.length : 0,
    paidCount: live.filter((i) => i.status === "paid").length,
    optionCounts,
  };
}
