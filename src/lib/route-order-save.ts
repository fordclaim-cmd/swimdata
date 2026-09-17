/**
 * The verdict on a route reorder, which the Route Dashboard saves as one
 * route_order UPDATE per stop.
 *
 * An UPDATE that row-level security refuses is not an error to PostgREST: it
 * matches no row and comes back with no error and zero rows. The dashboard
 * used to check `.error` alone, so a read-only seat, or a technician dragging
 * another technician's route, was told "Route order updated" while some or all
 * of the writes had been dropped, and the order snapped back on the next load.
 * Each write now asks for its row back (`.select("id")`), and a write that
 * returns none counts as not saved.
 */

export type RouteOrderWriteResult = {
  error: { message: string } | null;
  data: ReadonlyArray<unknown> | null;
};

export const ROUTE_ORDER_NOT_SAVED =
  "Some stops were not saved. They may have changed, or you may not have permission to reorder this route.";

/** The message to show when the reorder did not fully save, or null when every stop did. */
export function routeOrderSaveProblem(results: ReadonlyArray<RouteOrderWriteResult>): string | null {
  const failed = results.find((r) => r.error);
  if (failed?.error) return failed.error.message;
  if (results.some((r) => !r.data || r.data.length === 0)) return ROUTE_ORDER_NOT_SAVED;
  return null;
}
