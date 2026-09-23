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
