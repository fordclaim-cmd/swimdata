/**
 * The job page's status rules, worked out apart from the screen so they can
 * be read and tested on their own.
 */
import type { Database } from "@/integrations/supabase/types";

type JobStatus = Database["public"]["Enums"]["job_status"];

/**
 * The completed_at the job page's status select writes with a new status.
 *
 * Closed means complete or invoiced: both count as done work (Reopen Job and
 * the reports treat them alike). The old rule looked only at "complete", so
 * moving an invoiced job back to scheduled kept its date and the header still
 * said "Marked closed", and marking a complete job invoiced wiped the day the
 * work was closed. Now:
 *
 * - Moving between complete and invoiced keeps the date the work was closed.
 * - Completing an open job (or a closed one with no date) stamps now.
 * - Picking Invoiced on an open job leaves its date as it is.
 * - Any open status, or cancelled, clears the date, the same way Reopen does.
 */
export function completedAtOnStatusChange(
  prev: { status: JobStatus; completed_at: string | null },
  next: JobStatus,
  nowIso: string,
): string | null {
  const wasClosed = prev.status === "complete" || prev.status === "invoiced";
  if (next === "complete") return wasClosed && prev.completed_at ? prev.completed_at : nowIso;
  if (next === "invoiced") return prev.completed_at;
  return null;
}

export interface JobStatusFilterOption {
  key: string;
  label: string;
  dot: string;
}

/**
 * The Jobs page's status filter, in the order both popovers show it.
 *
 * "Unscheduled" here is the derived rule the overview counter uses: an open
 * job with no date. The job_status value `unscheduled` is already offered as
 * "Action Required", so it is left out of the plain status entries; keeping
 * it gave two "Unscheduled" rows with one React key and a count that did not
 * match the rows the filter showed.
 */
export function jobStatusFilterOptions(
  config: Record<string, { label: string; dot: string }>,
): JobStatusFilterOption[] {
  return [
    { key: "late", label: "Late", dot: "bg-destructive" },
    { key: "requires_invoicing", label: "Requires Invoicing", dot: "bg-amber-500" },
    { key: "action_required", label: "Action Required", dot: "bg-amber-500" },
    { key: "unscheduled", label: "Unscheduled", dot: "bg-amber-400" },
    ...Object.entries(config)
      .filter(([k]) => k !== "unscheduled")
      .map(([k, v]) => ({ key: k, label: v.label, dot: v.dot })),
  ];
}

/**
 * A completed job still needs an invoice until one that bills something is
 * linked to it. A void invoice billed nothing, the same rule the Home
 * pipeline (which goes by job status alone) and the deposit credit apply.
 */
export function jobNeedsInvoice(status: string, invoiceStatuses: readonly (string | null)[]): boolean {
  return status === "complete" && !invoiceStatuses.some((s) => s !== "void");
}
