import { toDateOnlyString } from "@/lib/date-only";

const todayDateOnly = () => toDateOnlyString(new Date());

/**
 * A stop is "Missed" when its scheduled date has passed and the tech never
 * completed, skipped or cancelled it. This is derived at render time only —
 * the stored status stays untouched so we never rewrite history.
 */
export function isMissedStop(
  status?: string | null,
  scheduledDate?: string | null
): boolean {
  if (!status || !scheduledDate) return false;
  if (status !== "scheduled" && status !== "in_progress") return false;
  return String(scheduledDate).slice(0, 10) < todayDateOnly();
}

export function isMissedVisit(v: any): boolean {
  return isMissedStop(v?.status, v?.scheduled_date);
}

/** Effective status used for display/counting (never written to the DB). */
export function displayStatus(v: any): string {
  return isMissedVisit(v) ? "missed" : String(v?.status ?? "");
}

export const MISSED_LABEL = "Missed";
export const MISSED_CLASS = "bg-red-100 text-red-700 border border-red-200";
