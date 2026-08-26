import { supabase } from "@/integrations/supabase/client";
import { paginateAll } from "@/lib/paginate";
import { tenantPath } from "@/lib/storage-paths";
import { cacheGet, cacheSet } from "@/lib/offline-cache";
import { toDateOnlyString } from "@/lib/date-only";

function raceTimeout<T>(p: PromiseLike<T>, ms = 6000): Promise<T | { __timeout: true }> {
  return Promise.race([
    Promise.resolve(p),
    new Promise<{ __timeout: true }>((resolve) => setTimeout(() => resolve({ __timeout: true }), ms)),
  ]) as any;
}

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function getDayName(day: number) {
  return DAYS[day];
}

export function isIOSDevice() {
  const ua = typeof navigator !== "undefined" ? navigator.userAgent || "" : "";
  // Capacitor native shell reports its platform reliably
  const cap = typeof window !== "undefined" ? (window as any).Capacitor : undefined;
  if (cap?.getPlatform?.() === "ios") return true;
  const platform = typeof navigator !== "undefined" ? (navigator as any).platform || "" : "";
  return (
    /iPad|iPhone|iPod/.test(ua) ||
    /iPad|iPhone|iPod/.test(platform) ||
    // iPadOS 13+ reports as Mac with touch support
    ((/Macintosh/.test(ua) || /MacIntel/.test(platform)) &&
      typeof navigator !== "undefined" &&
      (navigator as any).maxTouchPoints > 1)
  );
}

export function getNavigationUrl(address: string) {
  const dest = encodeURIComponent(address || "");
  const ua = typeof navigator !== "undefined" ? navigator.userAgent || "" : "";
  const isAndroid = /Android/.test(ua);

  // Apple devices: maps:// forces the native Apple Maps app (never Google Maps)
  if (isIOSDevice()) return `maps://?daddr=${dest}&dirflg=d`;
  // Android: google.navigation: starts turn-by-turn directions immediately in
  // Google Maps. (geo:0,0?q= only drops a search pin — techs then had to tap
  // "Directions" manually, and in some launchers it opened a browser instead.)
  if (isAndroid) return `google.navigation:q=${dest}`;
  // Desktop / other: web Google Maps
  return `https://www.google.com/maps/dir/?api=1&destination=${dest}`;
}

/**
 * Opens turn-by-turn directions. On iOS we must navigate the current window to
 * the maps:// scheme — `target="_blank"` / `window.open` gets swallowed by the
 * in-app browser and can fall back to Google Maps on the web.
 */
export function openNavigation(address: string, e?: { preventDefault: () => void; stopPropagation: () => void }) {
  const url = getNavigationUrl(address);
  if (isIOSDevice() || url.startsWith("geo:") || url.startsWith("google.navigation:")) {
    e?.preventDefault();
    e?.stopPropagation();
    window.location.href = url;
    return;
  }
  if (e) {
    e.stopPropagation();
    return; // let the anchor/handler do its thing
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

// Multi-stop directions. Apple Maps has no waypoint support, so on iOS we
// route to the final destination only (from current location).
export function getMultiStopNavigationUrl(
  origin: string,
  destination: string,
  waypoints: string[] = []
) {
  if (isIOSDevice()) {
    return `maps://?saddr=${encodeURIComponent(origin)}&daddr=${encodeURIComponent(destination)}&dirflg=d`;
  }
  let url = `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(origin)}&destination=${encodeURIComponent(destination)}`;
  if (waypoints.length) url += `&waypoints=${encodeURIComponent(waypoints.join("|"))}`;
  return url;
}

/**
 * The KIND of a visit -- public.visit_type (recurring | one_off | callback).
 *
 * This map used to hold the legacy single-enum vocabulary
 * (weekly_maintenance, biweekly_maintenance, triweekly_maintenance, ...) and
 * was used for BOTH a visit's type and a route's frequency, because the old
 * schema had one enum for both. The normalized schema splits them:
 *   visit_type      -> what kind of visit this is
 *   visit_frequency -> how often the route repeats
 * Conflating them is why Schedule's "Add Visit" dialog offered
 * "weekly_maintenance" as a visit_type -- a value the enum rejects, so every
 * manual visit insert failed.
 *
 * Legacy keys are retained so historical rows still render a friendly label.
 */
export const VISIT_TYPE_LABELS: Record<string, string> = {
  recurring: "Recurring Service",
  one_off: "One-Off",
  callback: "Callback",
  // legacy values, read-only
  weekly_maintenance: "Weekly Maintenance",
  biweekly_maintenance: "Bi-Weekly Maintenance",
  triweekly_maintenance: "Tri-Weekly Maintenance",
  repair: "Repair",
  service_call: "Service Call",
  sales_call: "Sales Call",
};

/** Visit types a user may pick when creating a visit by hand. */
export const VISIT_TYPE_OPTIONS: Record<string, string> = {
  recurring: "Recurring Service",
  one_off: "One-Off",
  callback: "Callback",
};

/**
 * How often a route stop repeats -- public.visit_frequency.
 * Distinct from VISIT_TYPE_LABELS; see the note above.
 */
export const VISIT_FREQUENCY_LABELS: Record<string, string> = {
  // "2x/3x/4x" is how the office says it out loud, and the multiplier is the
  // number of weekday rows the pool carries.
  weekly: "Weekly",
  twice_weekly: "Weekly 2x",
  three_times_weekly: "Weekly 3x",
  four_times_weekly: "Weekly 4x",
  biweekly: "Biweekly",
  monthly: "Monthly",
  custom: "Custom",
  // legacy values, read-only
  weekly_maintenance: "Weekly Maintenance",
  biweekly_maintenance: "Bi-Weekly Maintenance",
  triweekly_maintenance: "Tri-Weekly Maintenance",
};

/** Frequency as a person reads it, falling back to the raw enum member. */
export function frequencyLabel(value: string | null | undefined): string {
  if (!value) return "—";
  return VISIT_FREQUENCY_LABELS[value] || value;
}

export const VISIT_STATUS_LABELS: Record<string, string> = {
  scheduled: "Scheduled",
  in_progress: "In Progress",
  completed: "Completed",
  skipped: "Skipped",
  cancelled: "Cancelled",
};

export const AGENT_TYPE_LABELS: Record<string, string> = {
  technician: "Pool Technician",
  repairman: "Pool Repairman",
  sales: "Sales",
  contractor: "Contractor",
  manager: "Manager",
};

/**
 * The signed-in user's id, or null.
 *
 * WHY THIS EXISTS. Four functions below opened with
 *
 *     const { data: { user } } = await supabase.auth.getUser();
 *     if (!user) return [];
 *
 * `auth.getUser()` returns `{ data: { user, session }, error }` and on FAILURE
 * it still returns a well-formed `data` with `user: null` -- so the destructure
 * never throws and the error was simply dropped. A refresh token that has
 * expired, or a network blip against /auth/v1/user, produced exactly the same
 * `user: null` as "nobody is signed in", and every one of those four functions
 * then returned an EMPTY LIST. On the tech app that renders as "no pools
 * today", which is the same defect class as an empty query result being
 * subtracted from: the failure is invisible and the wrong answer is actionable.
 *
 * The empty-list contract of the callers is unchanged on purpose -- they are
 * spread across the field app and changing their return shape is a separate
 * decision -- but the failure now has a name in the console instead of none.
 */
async function currentUserId(): Promise<string | null> {
  const { data, error } = await supabase.auth.getUser();
  if (error) {
    console.error("pool-data: auth.getUser() failed; treating as signed out", error);
    return null;
  }
  return data.user?.id ?? null;
}

// Fetch today's visits for the logged-in agent
export async function fetchTodayVisits() {
  const today = toDateOnlyString(new Date());
  const userId = await currentUserId();
  if (!userId) return [];

  const { data, error } = await supabase
    .from("visits")
    .select("*, locations(*, customers(*))")
    .eq("agent_id", userId)
    .eq("scheduled_date", today)
    // Route position comes from route_order only; scheduled_time is a suggestion.
    .order("route_order", { ascending: true, nullsFirst: false })
    .order("id", { ascending: true });

  if (error) { console.error(error); return []; }
  return data || [];
}

// Fetch all visits for the logged-in agent on a given date
export async function fetchVisitsByDate(date: string) {
  const userId = await currentUserId();
  if (!userId) return [];

  const { data, error } = await supabase
    .from("visits")
    .select("*, locations(*, customers(*))")
    .eq("agent_id", userId)
    .eq("scheduled_date", date)
    .order("route_order", { ascending: true, nullsFirst: false })
    .order("id", { ascending: true });

  if (error) { console.error(error); return []; }
  return data || [];
}

// Fetch all locations assigned to the logged-in agent.
//
// Paged. "All" is the contract this function's callers rely on, and one route
// is not comfortably under PostgREST's 1000-row ceiling any more: the busiest
// agent in the volume tenant already holds 762 pools. Unpaged, the day that
// route passes 1000 the tech app would quietly drop the tail with no error.
// day_of_week is far from unique (seven values over hundreds of rows), so it
// cannot be the sort key on its own — the primary key breaks the ties.
export async function fetchMyLocations() {
  const userId = await currentUserId();
  if (!userId) return [];

  try {
    return await paginateAll<any>((from, to) =>
      supabase
        // The view, not `properties`: assigned_agent_id filters this and
        // day_of_week orders it, and both are produced by the view's
        // route_assignment lateral rather than stored on the property.
        .from("locations")
        .select("*, customers(*)")
        .eq("assigned_agent_id", userId)
        .eq("active", true)
        .order("day_of_week")
        .order("id")
        .range(from, to),
    );
  } catch (error) {
    console.error(error);
    return [];
  }
}

// Fetch a single visit with location info
export async function fetchVisit(visitId: string) {
  const cacheName = `visit-detail-${visitId}`;
  const cached = cacheGet<any>(cacheName, { ttlMs: 7 * 24 * 60 * 60 * 1000 });
  if (typeof navigator !== "undefined" && navigator.onLine === false) return cached?.data ?? null;

  let raced: any;
  try {
    raced = await raceTimeout(
      supabase
        .from("visits")
        // Keeps the view: the visit page reads pool_size off this row, and
        // gates the equipment editor on assigned_agent_id. Neither exists on
        // `properties` — they come from the view's laterals.
        .select("*, locations(*, customers(*))")
        .eq("id", visitId)
        .single()
    );
  } catch (error) {
    console.error(error);
    return cached?.data ?? null;
  }

  if ((raced as any).__timeout) return cached?.data ?? null;
  const { data, error } = raced as any;

  if (error) { console.error(error); return cached?.data ?? null; }
  cacheSet(cacheName, data);
  // Best-effort: create a draft customer report (only fires for opted-in pools)
  try {
    supabase.functions
      .invoke("create-visit-report-draft", { body: { visit_id: visitId } })
      .then(() => {});
  } catch (_) { /* non-fatal */ }
  return data;
}

/**
 * Complete a visit (upload photo + notes).
 *
 * CURRENTLY UNCALLED. Kept because the flow is obviously intended, but note it
 * uploaded to a `visit-photos` bucket that does not exist in this project --
 * the photo bucket is `location-photos` -- so it would have failed the moment
 * anything used it. Fixed rather than deleted so it is not a trap for whoever
 * wires it up, but it has never run in production and is unverified.
 */
export async function completeVisit(
  visitId: string,
  photoFile: File | null,
  notes: string,
  companyId?: string,
) {
  let photoUrl: string | undefined;

  if (photoFile) {
    if (!companyId) {
      console.error("completeVisit: companyId is required to upload a photo");
      return null;
    }
    const ext = photoFile.name.split(".").pop() || "jpg";
    // location-photos is fenced on the first path segment being the tenant.
    const path = tenantPath(companyId, "location-photos", visitId, `${crypto.randomUUID()}.${ext}`);
    const { error: uploadError } = await supabase.storage
      .from("location-photos")
      .upload(path, photoFile);

    if (uploadError) { console.error(uploadError); return null; }

    photoUrl = `location-photos/${path}`;
  }

  const { data, error } = await supabase
    .from("visits")
    .update({
      status: "completed" as const,
      completed_at: new Date().toISOString(),
      photo_url: photoUrl || undefined,
      notes: notes || undefined,
    })
    .eq("id", visitId)
    .select()
    .single();

  if (error) { console.error(error); return null; }
  return data;
}

// Fetch visit history for a property
export async function fetchLocationVisits(propertyId: string) {
  const { data, error } = await supabase
    .from("visits")
    .select("*")
    .eq("property_id", propertyId)
    .order("scheduled_date", { ascending: false })
    .limit(20);

  if (error) { console.error(error); return []; }
  return data || [];
}

// Fetch user profile
export async function fetchProfile() {
  const userId = await currentUserId();
  if (!userId) return null;

  const { data, error } = await supabase
    .from("profiles")
    .select("*")
    .eq("user_id", userId)
    .single();

  if (error) { console.error(error); return null; }
  return data;
}
