import { differenceInDays } from "date-fns";

/**
 * A work order as Reports reads it for stage timing: its own status and
 * created_at, and the created_at of every quote and job whose work_order_id
 * points at it.
 */
export interface WorkOrderConversionRow {
  status: string | null;
  created_at: string | null;
  quotes?: ReadonlyArray<{ created_at: string | null }> | null;
  jobs?: ReadonlyArray<{ created_at: string | null }> | null;
}

/**
 * When the work order was converted: the created_at of the first quote or job
 * made from it. QuoteCreate and JobCreate write that record, with its
 * work_order_id, before they flip the order to converted, and nothing else
 * converts one, so its created_at is the conversion. updated_at is not:
 * touch_updated_at moves it on every later write (a route-order change, an
 * edit, a departing user's assignment being cleared).
 *
 * Null means a conversion from before work_order_id was recorded, or one whose
 * quote or job has since been deleted. Timestamps are compared as times, not
 * strings, because offsets differ between writers.
 */
export function workOrderConvertedAt(row: WorkOrderConversionRow): string | null {
  let earliest: string | null = null;
  let earliestMs = Number.POSITIVE_INFINITY;
  for (const link of [...(row.quotes ?? []), ...(row.jobs ?? [])]) {
    if (!link.created_at) continue;
    const ms = Date.parse(link.created_at);
    if (Number.isNaN(ms) || ms >= earliestMs) continue;
    earliest = link.created_at;
    earliestMs = ms;
  }
  return earliest;
}

/**
 * Average whole days from a work order's creation to its conversion, over the
 * converted orders that can be timed. Orders with nothing linked are left out
 * rather than timed by their last edit. A linked record older than its order
 * (imported data) counts as 0 days, the same clamp Reports puts on invoice
 * paid_at against issued_at. 0 when nothing qualifies.
 */
export function averageDaysToConversion(rows: ReadonlyArray<WorkOrderConversionRow>): number {
  let total = 0;
  let timed = 0;
  for (const row of rows) {
    if (row.status !== "converted" || !row.created_at) continue;
    const convertedAt = workOrderConvertedAt(row);
    if (!convertedAt) continue;
    total += Math.max(0, differenceInDays(new Date(convertedAt), new Date(row.created_at)));
    timed += 1;
  }
  return timed === 0 ? 0 : Math.round(total / timed);
}
