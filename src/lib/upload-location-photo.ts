import { supabase } from "@/integrations/supabase/client";
import { compressImage, captureGeotag } from "@/lib/image-compress";
import { injectExif } from "@/lib/exif";

export type UploadLocationPhotoOpts = {
  locationId: string;
  uploadedBy: string | null;
  category?: string | null;
  caption?: string | null;
  visitId?: string | null;
  jobId?: string | null;
  /** If provided, reuse a pre-captured geotag (e.g. one geo capture for a batch). */
  geo?: { lat: number; lng: number } | null;
};

export type UploadLocationPhotoResult = {
  storedPath: string;
  lat: number | null;
  lng: number | null;
  takenAt: string;
  rowId: string | null;
  mediaType: "photo" | "video";
};

/**
 * Single source of truth for uploading a photo to the `location-photos` bucket
 * and recording it in `location_photos`. Always compresses (CompanyCam-style)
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

  // For photos, re-attach EXIF (GPS + DateTimeOriginal) so downloads retain
  // the technician's capture location and original capture timestamp.
  const finalBlob = isVideo
    ? compressed
    : await injectExif(compressed, { lat: geo?.lat ?? null, lng: geo?.lng ?? null, takenAt });

  const ext = isVideo ? "mp4" : "jpg";
  const contentType = isVideo ? (file.type || "video/mp4") : "image/jpeg";
  const path = `${opts.locationId}/${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`;
  let upErr: any = null;
  try {
    const res = await supabase.storage
      .from("location-photos")
      .upload(path, finalBlob, { contentType });
    upErr = res.error;
  } catch (e: any) {
    // Network failure (offline, DNS, TLS, aborted) lands here.
    upErr = e;
  }
  if (upErr) {
    console.error("Media upload failed:", upErr);
    const offline = typeof navigator !== "undefined" && navigator.onLine === false;
    const msg = offline
      ? "You're offline — connect to Wi-Fi or cellular and try again."
      : (upErr?.message?.toLowerCase?.().includes("fetch") || upErr?.name === "TypeError")
        ? "Network error — weak signal. Move to better service and retry."
        : (upErr?.message || "Upload failed");
    throw new Error(msg);
  }

  const storedPath = `location-photos/${path}`;
  const { data, error: insErr } = await supabase
    .from("location_photos")
    .insert({
      location_id: opts.locationId,
      photo_url: storedPath,
      uploaded_by: opts.uploadedBy,
      category: opts.category ?? null,
      caption: opts.caption ?? null,
      visit_id: opts.visitId ?? null,
      job_id: opts.jobId ?? null,
      lat: geo?.lat ?? null,
      lng: geo?.lng ?? null,
      taken_at: takenAt,
      media_type: isVideo ? "video" : "photo",
    })
    .select("id")
    .maybeSingle();

  if (insErr) {
    console.error("location_photos insert failed:", insErr);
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