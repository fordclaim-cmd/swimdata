/**
 * Rules a work order's conversions and edits follow. Pure, so the detail page,
 * both conversion forms and their tests share one reading of them.
 */
import type { AppRole } from "@/hooks/useAuth";

/** What a work order already became: its quotes, and its jobs that are not in the trash. */
export interface WorkOrderConversions {
  quotes: Array<{ id: string; quote_number: number | null }>;
  jobs: Array<{ id: string; job_number: number | null }>;
}

/**
 * A work order converts once. It counts as converted when its status says so OR
 * a quote or a live job already carries its id. The link term matters: Archive,
 * bulk Archive and the status select can all move a converted work order off
 * 'converted', and a status-only rule would then offer Convert again.
 *
 * Leaving trashed jobs out is the caller's job (see fetchWorkOrderConversions):
 * a job in the trash is not what the work order became.
 */
export function isWorkOrderConverted(
  status: string | null | undefined,
  conversions: WorkOrderConversions | null | undefined,
): boolean {
  return (
    status === "converted" ||
    (conversions?.quotes.length ?? 0) > 0 ||
    (conversions?.jobs.length ?? 0) > 0
  );
}

export type ConversionKind = "quote" | "job";

export interface ConversionRefusal {
  title: string;
  description: string;
}

const quoteName = (q: { quote_number: number | null }): string =>
  q.quote_number != null ? `Quote #${q.quote_number}` : "Quote";
const jobName = (j: { job_number: number | null }): string =>
  j.job_number != null ? `Job #${j.job_number}` : "Job";

/**
 * Why a conversion form must not save, or null when it may.
 *
 * A read that failed refuses too. The form cannot tell "not converted" from
 * "couldn't look", and guessing wrong makes a second quote or job.
 */
export function conversionRefusal(
  kind: ConversionKind,
  read:
    | { failed: true }
    | { failed?: false; row: { status: string } | null; conversions: WorkOrderConversions },
): ConversionRefusal | null {
  // Narrowed on "row", not on `failed`: without strictNullChecks an optional
  // `failed?: false` does not narrow the union.
  if (!("row" in read)) {
    return {
      title: "Couldn't check the work order",
      description: "Nothing was saved. There's no way to tell whether it was already converted, so try again.",
    };
  }
  if (!read.row) {
    return {
      title: "This work order no longer exists",
      description: "Nothing was saved. It may have been deleted since this form opened.",
    };
  }
  if (!isWorkOrderConverted(read.row.status, read.conversions)) return null;

  const { quotes, jobs } = read.conversions;
  const names = [...quotes.map(quoteName), ...jobs.map(jobName)];
  if (names.length === 0) {
    return {
      title: "This work order was already converted",
      description: "Nothing was saved. Open the work order to see what it became.",
    };
  }
  let description = `It became ${names.join(" and ")}. Nothing was saved.`;
  // A work order that became a quote reaches a job through that quote, so the
  // way forward is the quote's own Convert to Job.
  if (kind === "job" && quotes.length > 0 && jobs.length === 0) {
    description += ` Convert ${quoteName(quotes[0])} to a job instead.`;
  }
  return { title: "This work order was already converted", description };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A uuid from a link, or "" for anything else. 'null' and 'undefined' in a link
 * must read as "nothing chosen", so the form's own client check asks for one
 * instead of posting the word into a uuid column.
 */
export function uuidParam(value: string | null | undefined): string {
  return value && UUID.test(value) ? value : "";
}

/**
 * The Convert to Quote / Convert to Job link. A work order with no client or no
 * property leaves that parameter out rather than sending the string 'null'.
 */
export function workOrderConvertPath(
  kind: ConversionKind,
  wo: { id: string; customer_id: string | null; property_id: string | null },
): string {
  const params = new URLSearchParams();
  if (wo.customer_id) params.set("customer", wo.customer_id);
  if (wo.property_id) params.set("location", wo.property_id);
  params.set("requestId", wo.id);
  return `/${kind === "quote" ? "quotes" : "jobs"}/new?${params}`;
}

/**
 * Whether the viewer is offered the quote forms: Convert to Quote, and Open
 * Quote on a converted work order. QuoteCreate and QuoteDetail send anyone but
 * an admin or a manager to /home, so offering them to anyone else is a dead
 * end.
 */
export function canOpenQuotes(role: AppRole | null | undefined): boolean {
  return role === "admin" || role === "manager";
}

// The app roles the database lets delete a work order. Its role fence allows
// owner, dispatcher and office, which are admin, manager and office here.
export const WORK_ORDER_DELETE_ROLES: readonly AppRole[] = ["admin", "manager", "office"];

/**
 * Whether the viewer is offered Delete on a work order.
 *
 * Only a role the database lets delete gets it; a technician who created the
 * work order was offered Delete and always got "You don't have permission".
 * Within those roles an admin deletes any work order, and a manager or the
 * office only one they created that has not been converted. That is stricter
 * than the database on purpose: a converted work order is what its quote or
 * job points back to.
 */
export function canDeleteWorkOrder(
  viewer: { role: AppRole | null | undefined; userId?: string | null },
  wo: { created_by: string | null; status: string },
): boolean {
  if (!viewer.role || !WORK_ORDER_DELETE_ROLES.includes(viewer.role)) return false;
  if (viewer.role === "admin") return true;
  return !!viewer.userId && viewer.userId === wo.created_by && wo.status !== "converted";
}

/** The service window New Work Order enforces, and every edit and reschedule with it. */
export const SERVICE_TIME_WINDOW = { min: "06:00", max: "20:00" } as const;
export const SERVICE_TIME_WINDOW_MESSAGE = "Service time must be between 6:00 AM and 8:00 PM";

/**
 * Whether a service time falls between 6:00 AM and 8:00 PM inclusive. No time
 * at all is allowed, because the time is optional. scheduled_time is a text
 * column, so both 'HH:MM' and 'HH:MM:SS' occur.
 */
export function serviceTimeInWindow(value: string | null | undefined): boolean {
  if (!value) return true;
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim());
  if (!m) return false;
  const hours = Number(m[1]);
  const minutes = Number(m[2]);
  const seconds = m[3] ? Number(m[3]) : 0;
  if (hours > 23 || minutes > 59 || seconds > 59) return false;
  const total = hours * 3600 + minutes * 60 + seconds;
  return total >= 6 * 3600 && total <= 20 * 3600;
}
