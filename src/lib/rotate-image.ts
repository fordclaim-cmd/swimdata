import { supabase } from "@/integrations/supabase/client";
import { parseStoredPath } from "@/lib/storage-utils";

/**
 * Rotate an image blob by 90/180/270 degrees clockwise on a canvas and
 * re-encode as JPEG. Free, client-side — no AI, no server work.
 */
export async function rotateImageBlob(blob: Blob, degrees: number, quality = 0.9): Promise<Blob> {
  const deg = ((degrees % 360) + 360) % 360;
  if (deg === 0) return blob;

  const bitmap = await createImageBitmap(blob);
  const swap = deg === 90 || deg === 270;
  const outW = swap ? bitmap.height : bitmap.width;
  const outH = swap ? bitmap.width : bitmap.height;

  const canvas = document.createElement("canvas");
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    bitmap.close?.();
    return blob;
  }
  ctx.translate(outW / 2, outH / 2);
  ctx.rotate((deg * Math.PI) / 180);
  ctx.drawImage(bitmap, -bitmap.width / 2, -bitmap.height / 2);
  bitmap.close?.();

  return await new Promise<Blob>((resolve) =>
    canvas.toBlob((b) => resolve(b ?? blob), "image/jpeg", quality),
  );
}

/**
 * Download the stored original, rotate it, and overwrite the same storage
 * object so every view (gallery thumbnails, lightbox, downloads) picks up the
 * corrected orientation.
 */
export async function rotateStoredImage(storedValue: string, degrees: number): Promise<void> {
  const parsed = parseStoredPath(storedValue);
  if (!parsed) throw new Error("Unrecognized storage path");

  const { data: original, error: dlError } = await supabase.storage
    .from(parsed.bucket)
    .download(parsed.path);
  if (dlError || !original) throw dlError || new Error("Could not download photo");

  const rotated = await rotateImageBlob(original, degrees);

  const { error: upError } = await supabase.storage
    .from(parsed.bucket)
    .upload(parsed.path, rotated, {
      upsert: true,
      contentType: "image/jpeg",
      cacheControl: "3600",
    });
  if (upError) throw upError;
}
