/**
 * Content fingerprinting for photos.
 *
 * Techs were re-uploading the same shot whenever the app looked like it hadn't
 * worked (weak signal, background upload with no visible progress), which
 * filled the feed with identical thumbnails. Hashing the original bytes lets
 * us recognise "this exact file is already saved for this pool" and skip it.
 */
import { supabase } from "@/integrations/supabase/client";

export async function sha256Hex(blob: Blob): Promise<string | null> {
  try {
    const buf = await blob.arrayBuffer();
    const digest = await crypto.subtle.digest("SHA-256", buf);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  } catch {
    return null;
  }
}

/** Postgres unique-violation raised by the dedupe index. */
export function isDuplicatePhotoError(err: any): boolean {
  const code = err?.code || err?.details?.code;
  const msg = String(err?.message || "").toLowerCase();
  return code === "23505" || msg.includes("location_photos_dedupe_idx");
}

/**
 * Returns the existing photo id when this exact file is already stored for the
 * same pool (or same uploader for unassigned photos). Best effort — a failed
 * lookup (offline) returns null and the unique index still protects us.
 */
export async function findDuplicatePhoto(
  hash: string,
  scopeId: string,
): Promise<string | null> {
  try {
    const { data } = await supabase
      .from("location_photos")
      .select("id, location_id, uploaded_by")
      .eq("content_hash", hash)
      .is("deleted_at", null)
      .limit(20);
    const match = (data || []).find(
      (r: any) => (r.location_id ?? r.uploaded_by) === scopeId,
    );
    return match?.id ?? null;
  } catch {
    return null;
  }
}
