import type { Database } from "@/integrations/supabase/types";

type InvoiceStatus = Database["public"]["Enums"]["invoice_status"];

/**
 * The Status filter on the Payments tab, which lists invoices that took money.
 *
 * IP-48. The filter used to compare invoice status to "open", "partial_refund",
 * "disputed" and "failed", none of which invoice_status has. Partially refunded
 * was always empty (the refund writers write "partially_refunded"), In dispute
 * and Failed could never match, and a part-paid invoice matched nothing but All.
 * Statuses are typed as invoice_status now, so a name the enum does not have
 * fails typecheck.
 *
 * There is no In dispute or Failed filter because no invoice status means
 * either: a dispute is recorded as a note on the invoice, and a failed charge
 * moves no invoice at all. Both are Stripe charges, on the Transactions tab.
 *
 * Labels match the badges the rows already show.
 */
export const PAYMENTS_TAB_STATUS_FILTERS: ReadonlyArray<{
  value: string;
  label: string;
  statuses?: readonly InvoiceStatus[];
}> = [
  { value: "all", label: "All" },
  { value: "paid", label: "Succeeded", statuses: ["paid"] },
  { value: "partial", label: "Partial payment", statuses: ["partial"] },
  { value: "pending", label: "Pending", statuses: ["sent"] },
  { value: "refunded", label: "Refunded", statuses: ["refunded"] },
  { value: "partially_refunded", label: "Partially refunded", statuses: ["partially_refunded"] },
];

/** Whether a row with this invoice status belongs under the chosen filter. "all", or a value that is not a filter, matches everything. */
export function matchesPaymentsTabFilter(value: string, status: string): boolean {
  const filter = PAYMENTS_TAB_STATUS_FILTERS.find((f) => f.value === value);
  if (!filter?.statuses) return true;
  return (filter.statuses as readonly string[]).includes(status);
}

/** The label the Status button shows for the chosen filter. */
export function paymentsTabFilterLabel(value: string): string {
  return PAYMENTS_TAB_STATUS_FILTERS.find((f) => f.value === value)?.label ?? "All";
}
