// Cadence helpers for route_assignments.visit_frequency + anchor_date.
// Interval days by frequency:
//   weekly_maintenance   = 7
//   biweekly_maintenance = 14
//   triweekly_maintenance = 21
export function visitFrequencyIntervalDays(freq: string | null | undefined): number {
  switch (freq) {
    case "biweekly_maintenance":
      return 14;
    case "triweekly_maintenance":
      return 21;
    default:
      return 7;
  }
}

/** True when `dateISO` is on or after the anchor and falls on a cadence step. */
export function isValidCadenceDate(
  dateISO: string,
  anchorISO: string | null | undefined,
  freq: string | null | undefined,
  dayOfWeek?: number | null,
): boolean {
  // No anchor set yet (legacy row) → be permissive so we don't drop visits.
  if (!anchorISO) return true;
  const iv = visitFrequencyIntervalDays(freq);
  const d = new Date(dateISO + "T00:00:00");
  const rawAnchor = new Date(anchorISO + "T00:00:00");
  // Mirror the SQL materialize_route_visits normalization: shift the anchor
  // forward to the first occurrence of the assignment's day_of_week on/after
  // the raw anchor, otherwise assignments anchored on a different weekday
  // never satisfy the modulo cadence check.
  let a = rawAnchor;
  if (dayOfWeek !== undefined && dayOfWeek !== null) {
    const shift = (dayOfWeek - rawAnchor.getDay() + 7) % 7;
    if (shift > 0) {
      a = new Date(rawAnchor.getTime() + shift * 86400000);
    }
  }
  const diffDays = Math.round((d.getTime() - a.getTime()) / 86400000);
  return diffDays >= 0 && diffDays % iv === 0;
}

/** Human toast for the uniq_active_assignment_per_location_day violation. */
export function isDuplicateAssignmentError(err: unknown): boolean {
  const e = err as { code?: string; message?: string } | null;
  if (!e) return false;
  if (e.code === "23505") return true;
  return !!e.message && /uniq_active_assignment_per_location_day/i.test(e.message);
}