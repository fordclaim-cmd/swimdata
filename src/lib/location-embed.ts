/**
 * Embedding `properties` instead of the `locations` compat view.
 *
 * `locations` is a view over `properties` that LATERAL-joins one body of
 * water, one active route_assignment and one active service_agreement per row.
 * Those three subqueries are the only source of pool_type, pool_size,
 * pool_surface, chemical_preferences, has_spa, assigned_agent_id, day_of_week,
 * visit_frequency, service_cost and monthly_service_client. A caller that
 * reads none of them pays for all three anyway: MEASURED at ~7 shared buffers
 * per row, which on a week of route stops is most of the query.
 *
 * The view also renames columns, so the embed has to alias them back or the
 * dispatch board renders addressless stops:
 *   name -> nickname (see below)   address -> line1      zip   -> postal_code
 *   lat  -> latitude               lng     -> longitude  notes -> access_notes
 * city, state, gate_code, pet_info and service_notes keep their names.
 */

/** Route-board shape: the eleven columns the stop card and the map pin print. */
export const LOCATION_EMBED =
  "locations:properties(id,name:nickname,address:line1,city,state,zip:postal_code,lat:latitude,lng:longitude,gate_code,pet_info,service_notes,customers(name))";

/** Same, for the job/work-order reads that want access notes over pet/service notes. */
export const LOCATION_EMBED_NOTES =
  "locations:properties(id,name:nickname,address:line1,city,state,zip:postal_code,lat:latitude,lng:longitude,gate_code,notes:access_notes,customers(name))";

/**
 * The view's `name` is COALESCE(NULLIF(nickname,''), line1) and PostgREST can
 * only alias a plain column, so the embed above hands back the raw nickname —
 * null or '' for the 90% of pools that have never been given one. Fill it in
 * from the street line, which is what the view did. Both null and '' are
 * falsy, so `||` reproduces NULLIF + COALESCE exactly.
 *
 * Call this on the raw rows before anything reads them; every consumer then
 * sees the same `locations.name` the view used to return.
 */
export function resolveLocationNames<T>(rows: T[] | null | undefined): T[] {
  const list = rows ?? [];
  for (const row of list) {
    const loc = (row as any)?.locations;
    if (loc && !loc.name) loc.name = loc.address ?? null;
  }
  return list as T[];
}
