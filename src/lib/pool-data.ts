import { supabase } from "@/integrations/supabase/client";
import { cacheGet, cacheSet } from "@/lib/offline-cache";
import { uploadLocationPhoto } from "@/lib/upload-location-photo";
import { captureGeotag } from "@/lib/image-compress";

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

export function getNavigationUrl(address: string) {
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(address)}`;
}

export const VISIT_TYPE_LABELS: Record<string, string> = {
  weekly_maintenance: "Weekly Maintenance",
  biweekly_maintenance: "Bi-Weekly Maintenance",
  triweekly_maintenance: "Tri-Weekly Maintenance",
  repair: "Repair",
  service_call: "Service Call",
  sales_call: "Sales Call",
};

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

// Fetch today's visits for the logged-in agent
export async function fetchTodayVisits() {
  const today = new Date().toISOString().split("T")[0];
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return [];

  const { data, error } = await supabase
    .from("visits")
    .select("*, locations(*, customers(*))")
    .eq("agent_id", user.id)
    .eq("scheduled_date", today)
    .order("scheduled_time", { ascending: true, nullsFirst: false });

  if (error) { console.error(error); return []; }
  return data || [];
}

// Fetch all visits for the logged-in agent on a given date
export async function fetchVisitsByDate(date: string) {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return [];

  const { data, error } = await supabase
    .from("visits")
    .select("*, locations(*, customers(*))")
    .eq("agent_id", user.id)
    .eq("scheduled_date", date)
    .order("scheduled_time", { ascending: true, nullsFirst: false });

  if (error) { console.error(error); return []; }
  return data || [];
}

// Fetch all locations assigned to the logged-in agent
export async function fetchMyLocations() {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return [];

  const { data, error } = await supabase
    .from("locations")
    .select("*, customers(*)")
    .eq("assigned_agent_id", user.id)
    .eq("active", true)
    .order("day_of_week");

  if (error) { console.error(error); return []; }
  return data || [];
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

export type VisitWorkPayload = {
  visitId: string;
  /** Photos are filed against the pool, so this is required whenever photoFiles is non-empty. */
  propertyId?: string | null;
  uploadedBy?: string | null;
  photoFiles?: File[];
  notes?: string;
};

export type VisitWorkResult = {
  photoUrls: string[];
  visit: any | null;
};

/**
 * Uploads every attached photo (not just the first) and files each one against
 * the visit. Throws on the first failure instead of swallowing it — the caller
 * needs to know so it can hold on to the technician's files for a retry.
 */
async function uploadVisitPhotos(payload: VisitWorkPayload): Promise<string[]> {
  const files = payload.photoFiles ?? [];
  if (!files.length) return [];
  if (!payload.propertyId) throw new Error("This visit has no pool attached — photos can't be saved.");

  // One geo capture for the whole batch, same as the Location Photos uploader.
  const geoPromise = captureGeotag();
  const urls: string[] = [];
  for (const file of files) {
    const r = await uploadLocationPhoto(file, {
      locationId: payload.propertyId,
      uploadedBy: payload.uploadedBy ?? null,
      category: "general",
      visitId: payload.visitId,
    }, geoPromise);
    if (!r) throw new Error("Photo upload failed");
    urls.push(r.storedPath);
  }
  return urls;
}

function buildVisitWorkUpdate(payload: VisitWorkPayload, photoUrls: string[]) {
  const update: { notes?: string; photo_url?: string } = {};
  // Never write an empty string: a tech who leaves the box blank on completion
  // must not wipe notes that were saved earlier in the visit.
  if (payload.notes && payload.notes.trim()) update.notes = payload.notes.trim();
  // visits carries a single cover photo; the full set lives in location_photos.
  if (photoUrls.length) update.photo_url = photoUrls[0];
  return update;
}

/**
 * Persist the technician's notes and photos WITHOUT touching visit status.
 * Completing is a separate, explicit action (completeVisit).
 */
export async function saveVisitProgress(payload: VisitWorkPayload): Promise<VisitWorkResult> {
  const photoUrls = await uploadVisitPhotos(payload);
  const update = buildVisitWorkUpdate(payload, photoUrls);
  if (!Object.keys(update).length) return { photoUrls, visit: null };

  const { data, error } = await supabase
    .from("visits")
    .update(update)
    .eq("id", payload.visitId)
    .select()
    .single();

  if (error) { console.error(error); throw new Error(error.message || "Could not save notes"); }
  return { photoUrls, visit: data };
}

// Complete a visit (uploads every photo + persists notes, then marks it done)
export async function completeVisit(payload: VisitWorkPayload): Promise<VisitWorkResult> {
  const photoUrls = await uploadVisitPhotos(payload);
  const update = {
    ...buildVisitWorkUpdate(payload, photoUrls),
    status: "completed" as const,
    completed_at: new Date().toISOString(),
  };

  const { data, error } = await supabase
    .from("visits")
    .update(update)
    .eq("id", payload.visitId)
    .select()
    .single();

  if (error) { console.error(error); throw new Error(error.message || "Could not complete the visit"); }
  return { photoUrls, visit: data };
}

// Fetch visit history for a location
export async function fetchLocationVisits(locationId: string) {
  const { data, error } = await supabase
    .from("visits")
    .select("*")
    .eq("property_id", locationId)
    .order("scheduled_date", { ascending: false })
    .limit(20);

  if (error) { console.error(error); return []; }
  return data || [];
}

// Fetch user profile
export async function fetchProfile() {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;

  const { data, error } = await supabase
    .from("profiles")
    .select("*")
    .eq("user_id", user.id)
    .single();

  if (error) { console.error(error); return null; }
  return data;
}
