import { supabase } from "@/integrations/supabase/client";

/**
 * Records the moment a technician first taps "navigate" for a route stop.
 * The tech's day start time is derived from this (or from check-in when they
 * never used navigation) — never from a scheduled work-order time.
 *
 * Best-effort and idempotent: only stamps when the visit has no value yet.
 */
const stamped = new Set<string>();

export async function markVisitNavigated(visitId?: string | null) {
  if (!visitId || stamped.has(visitId)) return;
  stamped.add(visitId);
  try {
    if (typeof navigator !== "undefined" && !navigator.onLine) return;
    await supabase
      .from("visits")
      .update({ navigated_at: new Date().toISOString() })
      .eq("id", visitId)
      .is("navigated_at", null);
  } catch {
    stamped.delete(visitId);
  }
}
