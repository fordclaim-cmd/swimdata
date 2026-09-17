import { supabase } from "@/integrations/supabase/client";

/**
 * ONE QUOTE, ONE JOB.
 *
 * XC-02. Mark as Approved and Archive wrote their status over any quote, and
 * the only thing that turned Convert to Job off was status === 'converted'. So
 * Approved (or Archive, or the list's bulk Archive) on a quote that had already
 * become a job overwrote 'converted', Convert to Job came back, and pressing it
 * inserted a second job from the same quote.
 *
 * The screens now share three rules. A quote that became a job keeps saying so
 * (its status writes are fenced away from it). Convert to Job looks for a job
 * made from the quote before it inserts one. And once the held migration
 * 20260917121000 adds the unique index jobs_one_job_per_quote, a second job
 * that slips past both (two tabs pressing Convert at once, a stale tab) is
 * refused by the database, and the screens say "Already converted" instead of
 * showing the raw error.
 */

/**
 * Whether a quote already became a job. converted_at counts on its own, because
 * the status is the part the old screens could overwrite.
 */
export function quoteWasConverted(
  q: { status?: string | null; converted_at?: string | null } | null | undefined,
): boolean {
  return q?.status === "converted" || !!q?.converted_at;
}

/**
 * The id of a job made from this quote, or null when there is none. A failed
 * read throws: making a job without knowing is how the duplicate happened.
 */
export async function existingJobForQuote(quoteId: string): Promise<string | null> {
  /* soft-delete-ok: a trashed job still came from this quote and can be restored, so it counts (same rule as QT-05's delete check) */
  const { data, error } = await supabase.from("jobs").select("id").eq("quote_id", quoteId).limit(1);
  if (error) {
    throw new Error("Could not check whether this quote already has a job, so no job was made. Try again.");
  }
  return (data ?? [])[0]?.id ?? null;
}

/**
 * Whether a job insert was refused because the quote already has a job. The
 * constraint is named because jobs_company_number_uk raises 23505 on jobs too.
 */
export function isSecondJobForQuote(error: { code?: string; message?: string } | null | undefined): boolean {
  return error?.code === "23505" && /jobs_one_job_per_quote/.test(error.message ?? "");
}
