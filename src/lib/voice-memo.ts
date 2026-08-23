import { supabase } from "@/integrations/supabase/client";
import { tenantPath } from "@/lib/storage-paths";

export function pickAudioMime(): string {
  const candidates = ["audio/webm", "audio/mp4", "audio/ogg"];
  const MR: any = typeof window !== "undefined" ? (window as any).MediaRecorder : undefined;
  if (!MR?.isTypeSupported) return "";
  return candidates.find((t) => MR.isTypeSupported(t)) || "";
}

export function extForMime(mime: string): string {
  if (mime.includes("mp4")) return "m4a";
  if (mime.includes("ogg")) return "ogg";
  return "webm";
}

export type UploadVoiceMemoOpts = {
  locationId: string | null;
  uploadedBy: string | null;
  caption?: string | null;
  visitId?: string | null;
  jobId?: string | null;
  requestId?: string | null;
  /** Tenant that owns the memo. Required: location-photos is tenant-fenced. */
  companyId: string | null;
};

/** Uploads a recorded voice memo to the location-photos bucket and records it as an audio row. */
export async function uploadVoiceMemo(blob: Blob, opts: UploadVoiceMemoOpts) {
  const mime = blob.type || "audio/webm";
  // Unassigned memos live under the uploader's own folder so the path-based
  // storage policies still resolve.
  const folder = opts.locationId ?? opts.uploadedBy;
  if (!folder) throw new Error("Sign in required to record a voice memo.");
  // location-photos is tenant-fenced: the first path segment must be the
  // company id or storage RLS rejects the upload.
  if (!opts.companyId) throw new Error("Sign in required to record a voice memo.");
  const path = tenantPath(
    opts.companyId,
    "location-photos",
    folder,
    `${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${extForMime(mime)}`,
  );

  const { error: upErr } = await supabase.storage
    .from("location-photos")
    .upload(path, blob, { contentType: mime });
  if (upErr) {
    const offline = typeof navigator !== "undefined" && navigator.onLine === false;
    throw new Error(offline ? "You're offline — reconnect and try again." : (upErr.message || "Upload failed"));
  }

  const { error: insErr } = await supabase.from("location_photos").insert({
    location_id: opts.locationId ?? null,
    photo_url: `location-photos/${path}`,
    uploaded_by: opts.uploadedBy,
    caption: opts.caption ?? null,
    visit_id: opts.visitId ?? null,
    job_id: opts.jobId ?? null,
    request_id: opts.requestId ?? null,
    taken_at: new Date().toISOString(),
    media_type: "audio",
  } as any);
  if (insErr) throw new Error(insErr.message || "Couldn't save the voice memo.");
}
