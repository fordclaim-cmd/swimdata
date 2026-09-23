import { supabase } from "@/integrations/supabase/client";
import { tenantPath } from "@/lib/storage-paths";
import { compressImage, captureGeotag } from "@/lib/image-compress";
import { injectExif } from "@/lib/exif";
import { generateAndUploadDerivatives } from "@/lib/photo-derivatives";
import { Capacitor } from "@capacitor/core";
import { getUploadConditions } from "@/lib/upload-conditions";
import { sha256Hex, findDuplicatePhoto, isDuplicatePhotoError } from "@/lib/photo-hash";
import { normalizePhotoPhase } from "@/lib/photo-tags";

export type UploadLocationPhotoOpts = {
  /** Null means "unassigned" — the photo isn't tied to a pool yet. */
  locationId: string | null;
  uploadedBy: string | null;
  /**
   * Tenant that owns the object. It is the FIRST segment of every storage path
   * and storage RLS keys on it, so an upload without it is rejected outright.
   *
   * Required rather than looked up here on purpose: the offline queues persist
   * these opts and replay them later (possibly after a reload), so the tenant
   * must be captured at capture time and travel with the queued item.
   */
  companyId: string;
  category?: string | null;
  caption?: string | null;
  visitId?: string | null;
  jobId?: string | null;
  /** Work order the photo was taken on (visit_photos.work_order_id). */
  workOrderId?: string | null;
  /** Optional body of water (extra pool/spa) this photo belongs to. */
  waterBodyId?: string | null;
  /** If provided, reuse a pre-captured geotag (e.g. one geo capture for a batch). */
  geo?: { lat: number; lng: number } | null;
  /**
   * Client-generated UUID used as BOTH the storage filename and the database
   * row id. Retries with the same id overwrite instead of duplicating.
   */
  photoId?: string;
  /** Precomputed SHA-256 of the original bytes (dedupe fingerprint). */
  contentHash?: string | null;
};

export type UploadLocationPhotoResult = {
  storedPath: string;
  lat: number | null;
  lng: number | null;
  takenAt: string;
  rowId: string | null;
  mediaType: "photo" | "video";
  /** True when this exact file was already stored for this pool. */
  duplicate?: boolean;
};

/**
 * Weak-signal guard. Supabase storage uploads have no built-in timeout, so a
 * half-open cellular socket could hang the request forever: the tech saw a
 * spinner, backgrounded the app, and the photo silently vanished. Anything
 * slower than this is treated as a transport failure so the outbox can keep
 * the photo and retry it later.
 */
const UPLOAD_TIMEOUT_MS = 90_000;
const VIDEO_UPLOAD_TIMEOUT_MS = 300_000;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(
      () => reject(new Error("Network error — weak signal. Move to better service and retry.")),
      ms,
    );
    p.then(
      (v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e); },
    );
  });
}

/**
 * True for transport-shaped failures (timeouts/offline). Kept local because
 * photo-outbox.ts imports this module — pulling its classifier back in here
 * would create a circular import.
 */
function isTransportError(error: unknown): boolean {
  if (!error) return false;
  const err = error as { name?: string; message?: string };
  if (err.name === "TypeError") return true;
  const msg = String(err.message || error).toLowerCase();
  return (
    msg.includes("failed to fetch") ||
    msg.includes("network") ||
    msg.includes("load failed") ||
    msg.includes("weak signal") ||
    msg.includes("you're offline") ||
    msg.includes("timeout") ||
    msg.includes("will retry") ||
    msg.includes("fetch failed")
  );
}

/**
 * Single source of truth for uploading a photo to the `location-photos` bucket
 * and recording it in `visit_photos`. Always compresses (CompanyCam-style)
 * and always writes lat/lng/taken_at metadata so Google can ingest the EXIF
 * data when we feed photos into Google Business Profile / Maps.
 */
export async function uploadLocationPhoto(
  file: File | Blob,
  opts: UploadLocationPhotoOpts,
  geoPromise?: Promise<{ lat: number; lng: number } | null>,
): Promise<UploadLocationPhotoResult | null> {
  const isVideo = (file.type || "").startsWith("video/");

  // 1. Compress in parallel with the geo capture so we don't block.
  const geoP = opts.geo !== undefined
    ? Promise.resolve(opts.geo ?? null)
    : (geoPromise ?? captureGeotag());
  const compressedP: Promise<Blob> = isVideo
    ? Promise.resolve(file)
    : compressImage(file, { maxEdge: 1600, quality: 0.75 });

  // taken_at prefers the file's own timestamp (== camera capture time on mobile)
  const takenAt = (file instanceof File && file.lastModified)
    ? new Date(file.lastModified).toISOString()
    : new Date().toISOString();

  const [compressed, geo] = await Promise.all([compressedP, geoP]);

  // Fingerprint the ORIGINAL bytes (deterministic across retries) and bail out
  // early if this exact file is already saved for the same pool/uploader.
  const contentHash = opts.contentHash ?? (await sha256Hex(file));
  const scopeId = opts.locationId ?? opts.uploadedBy;
  if (contentHash && scopeId) {
    const existing = await findDuplicatePhoto(contentHash, scopeId);
    if (existing) {
      return {
        storedPath: "",
        lat: geo?.lat ?? null,
        lng: geo?.lng ?? null,
        takenAt,
        rowId: existing,
        mediaType: isVideo ? "video" : "photo",
        duplicate: true,
      };
    }
  }

  // For photos, re-attach EXIF (GPS + DateTimeOriginal) so downloads retain
  // the technician's capture location and original capture timestamp.
  const finalBlob = isVideo
    ? compressed
    : await injectExif(compressed, { lat: geo?.lat ?? null, lng: geo?.lng ?? null, takenAt });

  const ext = isVideo ? "mp4" : "jpg";
  const contentType = isVideo ? (file.type || "video/mp4") : "image/jpeg";
  // Unassigned photos live under the uploader's own folder so the path-based
  // storage policies still resolve (and don't choke on a non-uuid prefix).
  const folder = opts.locationId ?? opts.uploadedBy;
  if (!folder) throw new Error("Sign in required to upload photos.");
  // Same failure path as a missing uploader: without the tenant the storage
  // fence rejects the write, so fail here rather than after burning the bytes.
  // A queued item written before the tenant layout existed lands here too.
  if (!opts.companyId) throw new Error("Sign in required to upload photos.");
  // One identity per photo, minted once. The outbox passes this back on every
  // retry (opts.photoId), so retries overwrite the same storage object and row
  // instead of creating duplicates.
  const photoId = opts.photoId ?? crypto.randomUUID();
  const path = tenantPath(opts.companyId, "location-photos", folder, `${photoId}.${ext}`);
  let upErr: any = null;
  try {
    const res = await withTimeout(
      supabase.storage.from("location-photos").upload(path, finalBlob, { contentType, upsert: true }),
      isVideo ? VIDEO_UPLOAD_TIMEOUT_MS : UPLOAD_TIMEOUT_MS,
    );
    upErr = res.error;
  } catch (e: any) {
    // Network failure (offline, DNS, TLS, aborted) lands here.
    upErr = e;
  }
  if (upErr) {
    console.error("Media upload failed:", upErr);
    // navigator.onLine is unreliable in a Capacitor webview.
    const offline = Capacitor.isNativePlatform()
      ? getUploadConditions().online === false
      : (typeof navigator !== "undefined" && navigator.onLine === false);
    const msg = offline
      ? "You're offline — connect to Wi-Fi or cellular and try again."
      : (upErr?.message?.toLowerCase?.().includes("fetch") || upErr?.name === "TypeError")
        ? "Network error — weak signal. Move to better service and retry."
        : (upErr?.message || "Upload failed");
    throw new Error(msg);
  }

  // Bake the d320/d1200 derivative ladder (CompanyCam model). Best-effort:
  // failure here never fails the upload — the row just keeps using the
  // on-the-fly transform path until a backfill covers it.
  let derivativesReady = false;
  if (!isVideo) {
    // The ladder is addressed as `<first path segment>/d320|d1200/<photoId>.jpg`
    // by every reader (PhotoLightbox, the Photos grid, the backfill), which they
    // rebuild by splitting the stored path. That first segment is now the
    // tenant, so the derivatives hang off the company folder: inside the storage
    // fence, and still exactly where those readers look. photoId is a UUID, so
    // one folder per tenant cannot collide.
    const deriv = await generateAndUploadDerivatives(
      compressed,
      tenantPath(opts.companyId, "location-photos"),
      photoId,
    );
    derivativesReady = deriv.ready;
  }

  const storedPath = `location-photos/${path}`;
  // Written straight to visit_photos, not through the location_photos compat
  // view: the view does not expose body_of_water_id (so the pool/spa a photo
  // belongs to would be dropped), and ON CONFLICT — which the photoId upsert
  // depends on for clean retries — needs the real table's primary key.
  //
  // NOTE FOR THE SOFT-DELETE GUARD. `swimdata/no-unfenced-soft-deleted-read`
  // does not report this site and cannot: the builder is handed to
  // `Promise.resolve(...)` and then to the imported `withTimeout`, so the rule
  // loses track of the chain and stays silent. Its own census prints this file
  // by name every run as the single ESCAPED site for exactly that reason. The
  // marker below is therefore documentation rather than a suppression — it
  // keeps `grep -rn "soft-delete-ok" src/ supabase/functions/` an honest list
  // of every query in the product that can touch a trashed row, and it means
  // this site is already explained if the rule ever learns to see through the
  // wrapper.
  //
  // Same shape and same residual risk as src/lib/native-photo-queue.ts: a
  // PostgREST upsert takes no filters, so there is no fence to add, and a retry
  // of a queued upload can resurrect a photo the user trashed in the meantime.
  // That belongs in the queue's replay logic, not in this statement.
  /* soft-delete-ok: PostgREST cannot attach a filter to an upsert, so there is no fence to add here */
  const insertRes = await withTimeout<{ data: { id: string } | null; error: any }>(
    Promise.resolve(
      supabase
        .from("visit_photos")
        .upsert({
      id: photoId,
      property_id: opts.locationId as string,
      storage_path: storedPath,
      taken_by: opts.uploadedBy,
      // Through the ONE vocabulary. The column's CHECK refuses anything else,
      // and the tag arrives here from three screens and an offline outbox.
      phase: normalizePhotoPhase(opts.category),
      caption: opts.caption ?? null,
      visit_id: opts.visitId ?? null,
      job_id: opts.jobId ?? null,
      work_order_id: opts.workOrderId ?? null,
      body_of_water_id: opts.waterBodyId ?? null,
      lat: geo?.lat ?? null,
      lng: geo?.lng ?? null,
      taken_at: takenAt,
      media_type: isVideo ? "video" : "photo",
      derivatives_ready: derivativesReady,
        }, { onConflict: "id" })
        .select("id")
        .maybeSingle(),
    ) as Promise<{ data: { id: string } | null; error: any }>,
    UPLOAD_TIMEOUT_MS,
  ).catch((e: any) => ({ data: null, error: e }));
  const { data, error: insErr } = insertRes;

  if (insErr) {
    // The dedupe index caught a race (two devices / double tap). Not an error
    // the tech should see — drop the redundant object and report it.
    if (isDuplicatePhotoError(insErr)) {
      try { await supabase.storage.from("location-photos").remove([path]); } catch { /* best effort */ }
      return {
        storedPath: "",
        lat: geo?.lat ?? null,
        lng: geo?.lng ?? null,
        takenAt,
        rowId: null,
        mediaType: isVideo ? "video" : "photo",
        duplicate: true,
      };
    }
    // The bytes landed in storage but the row didn't — previously we swallowed
    // this, which is exactly the "I uploaded it and it never showed up" bug.
    //
    // Timeout-shaped failures are AMBIGUOUS: the insert may have committed just
    // after we stopped waiting. Deleting the object then would leave a
    // committed row pointing at missing bytes. Keep the object (the retry path
    // upserts the same photoId, so nothing duplicates) and throw a
    // network-classified error so the outbox retries cleanly.
    console.error("visit_photos insert failed:", insErr);
    const ambiguousTimeout = isTransportError(insErr);
    if (!ambiguousTimeout) {
      try { await supabase.storage.from("location-photos").remove([path]); } catch { /* best effort */ }
    }
    throw new Error(ambiguousTimeout
      ? "Network error — weak signal. Move to better service and retry."
      : (insErr.message || "Upload failed to save — will retry."));
  }

  return {
    storedPath,
    lat: geo?.lat ?? null,
    lng: geo?.lng ?? null,
    takenAt,
    rowId: data?.id ?? null,
    mediaType: isVideo ? "video" : "photo",
  };
}