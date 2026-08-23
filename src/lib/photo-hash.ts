/**
 * Content fingerprinting for photos.
 *
 * Techs were re-uploading the same shot whenever the app looked like it hadn't
 * worked (weak signal, background upload with no visible progress), which
 * filled the feed with identical thumbnails. Hashing the original bytes lets
 * us recognise "this exact file is already saved for this pool" and skip it.
 *
 * SCOPE: the fingerprint is process-local. `visit_photos` — and the
 * `location_photos` compat view over it — has no `content_hash` column, so a
 * hash cannot be stored or looked up across sessions. The in-flight guard in
 * photo-outbox.ts and the queue guard in native-photo-queue.ts still compare
 * hashes and still catch the double-tap case they were written for; only the
 * cross-session database lookup is unavailable.
 */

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

/** Postgres unique-violation raised while recording a photo row. */
export function isDuplicatePhotoError(err: any): boolean {
  const code = err?.code || err?.details?.code;
  const msg = String(err?.message || "").toLowerCase();
  return code === "23505" || msg.includes("location_photos_dedupe_idx");
}

/**
 * Cross-session duplicate lookup. Always null: there is no `content_hash`
 * column on visit_photos to query, so issuing the request could only ever
 * return PostgREST 42703. Callers fall back to their local guards.
 */
export async function findDuplicatePhoto(
  _hash: string,
  _scopeId: string,
): Promise<string | null> {
  return null;
}
