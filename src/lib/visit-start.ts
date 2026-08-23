import { supabase } from "@/integrations/supabase/client";

/**
 * Records the moment a technician first taps "navigate" for a route stop.
 * The tech's day start time is derived from this (or from check-in when they
 * never used navigation) — never from a scheduled work-order time.
 *
 * Persistence was disabled while `visits` had no `navigated_at` column: the
 * UPDATE was rejected 42703 on every tap. The column exists now, so the stamp
 * is written again — once per visit, first tap wins.
 *
 * Best-effort by design. Tapping Navigate must open the map instantly even
 * with no signal, so a failed write is swallowed rather than surfaced; the
 * in-memory guard still prevents a retry storm for the life of the session.
 */
const stamped = new Set<string>();

export async function markVisitNavigated(visitId?: string | null) {
  if (!visitId || stamped.has(visitId)) return;
  stamped.add(visitId);

  const { error } = await supabase
    .from("visits")
    .update({ navigated_at: new Date().toISOString() })
    .eq("id", visitId)
    .is("navigated_at", null); // first tap wins; later taps must not move it

  if (error) {
    // Allow a later attempt — the tech may simply have been out of range.
    stamped.delete(visitId);
  }
}
