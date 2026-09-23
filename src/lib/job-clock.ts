import type { Database } from "@/integrations/supabase/types";

type JobStatus = Database["public"]["Enums"]["job_status"];

/**
 * Whether a job takes NEW time on the clock. Only complete and cancelled jobs
 * are closed to it.
 *
 * Invoiced stays open on purpose. manage-invoices marks a job invoiced the
 * moment an invoice row is created, a draft included, and Create Invoice is
 * offered on every live job whatever its status. So an office that pre-bills,
 * takes a deposit or bills in stages flips a job that is still being worked to
 * "invoiced", and a technician has no way to reopen it. Closing the clock there
 * would drop hours someone is really working. e2e/jobs.spec.ts records the same
 * rule next to its clock-in tests.
 */
export function jobTakesNewTime(status: JobStatus): boolean {
  return status !== "complete" && status !== "cancelled";
}

export interface ClockInRefusal {
  reason: "missing" | "trashed" | "closed";
  message: string;
}

/**
 * Why a clock-in on this job must be refused, read from the job as it is NOW,
 * or null when it may go ahead.
 *
 * Both places that start a clock (the job page and a route stop) call this
 * with a row they have just re-read. The flags they rendered with were loaded
 * earlier, and a phone left open keeps them: that is how a stale tab booked
 * payroll onto a job the office had since trashed. The database does not
 * refuse it either, because a soft-deleted job still satisfies the foreign key.
 */
export function clockInRefusal(job: { deleted_at: string | null; status: JobStatus } | null): ClockInRefusal | null {
  // No row: the job is gone, or RLS will not show it to this person. Neither is
  // something to accrue hours against.
  if (!job) return { reason: "missing", message: "This job isn't available any more." };
  if (job.deleted_at) {
    return {
      reason: "trashed",
      message: "This job is in the trash. It has to be restored before time can be logged against it.",
    };
  }
  if (!jobTakesNewTime(job.status)) {
    // No "reopen it": Reopen Job is for admins and managers, and a cancelled
    // job is not offered it at all, so the sentence says who has to act.
    return {
      reason: "closed",
      message:
        job.status === "complete"
          ? "This job is marked Complete. The office has to reopen it before more time can be logged against it."
          : "This job was cancelled, so no more time can be logged against it.",
    };
  }
  return null;
}
