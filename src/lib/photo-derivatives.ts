import { supabase } from "@/integrations/supabase/client";
import { compressImage } from "@/lib/image-compress";

/**
 * CompanyCam-style derivative ladder.
 *
 * At upload time we bake two fixed-size derivatives alongside the original:
 *   d320/<id>.jpg  — grid thumbnail (q0.6, ~15-40 KB)
 *   d1200/<id>.jpg — web/lightbox view (q0.72, ~120-220 KB)
 *
 * Serving pre-baked objects instead of on-the-fly transforms removes the
 * resize step AND the render-image round-trip from every gallery load. The
 * original (1600px) stays as the archive copy and is never displayed.
 */

export type DerivativeResult = {
  /** True when both derivatives uploaded cleanly. */
  ready: boolean;
};

const DERIVATIVES = [
  { folder: "d320", maxEdge: 320, quality: 0.6 },
  { folder: "d1200", maxEdge: 1200, quality: 0.72 },
] as const;

/**
 * Generate and upload derivatives for a photo that was just stored at
 * `folder/photoId.jpg` in the location-photos bucket.
 *
 * Best-effort by design: any failure resolves `{ ready: false }` and the
 * photo keeps working through the legacy transform path — never throws.
 */
export async function generateAndUploadDerivatives(
  compressedOriginal: Blob,
  bucketFolder: string,
  photoId: string,
): Promise<DerivativeResult> {
  try {
    await Promise.all(
      DERIVATIVES.map(async (d) => {
        const blob = await compressImage(compressedOriginal, {
          maxEdge: d.maxEdge,
          quality: d.quality,
        });
        const path = `${bucketFolder}/${d.folder}/${photoId}.jpg`;
        const { error } = await supabase.storage
          .from("location-photos")
          .upload(path, blob, { contentType: "image/jpeg", upsert: true });
        if (error) throw error;
      }),
    );
    return { ready: true };
  } catch (e) {
    // Never block the upload itself; the transform path still serves this row.
    console.warn("[derivatives] generation/upload failed (non-fatal):", e);
    return { ready: false };
  }
}

/**
 * Storage paths for a photo's derivatives. Callers use these with the signed
 * URL cache; a missing object surfaces later as an <img> onError fallback.
 */
export function derivativePaths(bucketFolder: string, photoId: string) {
  return {
    thumb: `location-photos/${bucketFolder}/d320/${photoId}.jpg`,
    web: `location-photos/${bucketFolder}/d1200/${photoId}.jpg`,
  };
}
