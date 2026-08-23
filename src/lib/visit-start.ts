/**
 * Records the moment a technician first taps "navigate" for a route stop.
 * The tech's day start time is derived from this (or from check-in when they
 * never used navigation) — never from a scheduled work-order time.
 *
 * NOTE: `visits` has no `navigated_at` column in the live schema, so there is
 * nowhere to persist this yet. The stamp is tracked in-memory for the life of
 * the session only; the previous implementation issued an UPDATE that the
 * database rejected (42703) on every tap. Callers stay unchanged so that
 * persistence can be restored once the column exists.
 */
const stamped = new Set<string>();

export async function markVisitNavigated(visitId?: string | null) {
  if (!visitId || stamped.has(visitId)) return;
  stamped.add(visitId);
}
