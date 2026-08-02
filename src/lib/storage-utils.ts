import { supabase } from "@/integrations/supabase/client";

/**
 * After uploading a file to Supabase storage, call this to get the storage path
 * (NOT a public URL). Store only the path in the database.
 */
export function storagePath(bucket: string, path: string): string {
  return `${bucket}/${path}`;
}

/**
 * Generate a short-lived signed URL from a stored path or legacy public URL.
 * Handles both new path format ("bucket/path") and legacy full public URLs.
 * @param storedValue - Either "bucket/path" or a full public URL
 * @param ttlSeconds - Time to live in seconds (default 1 hour)
 */
export async function getSignedUrl(
  storedValue: string,
  ttlSeconds: number = 3600,
  transform?: { width?: number; height?: number; quality?: number }
): Promise<string | null> {
  if (!storedValue) return null;

  let bucket: string;
  let path: string;

  // Check if it's a legacy full public URL
  if (storedValue.startsWith("http")) {
    const match = storedValue.match(/\/storage\/v1\/object\/public\/([^/]+)\/(.+)$/);
    if (!match) return storedValue;
    bucket = match[1];
    path = match[2];
  } else {
    const slashIdx = storedValue.indexOf("/");
    if (slashIdx === -1) return null;
    bucket = storedValue.substring(0, slashIdx);
    path = storedValue.substring(slashIdx + 1);
  }

  const options: { expiresIn: number; transform?: { width: number; height: number; quality?: number } } = { expiresIn: ttlSeconds };
  if (transform) {
    options.transform = {
      width: transform.width || 200,
      height: transform.height || 200,
      quality: transform.quality || 60,
    };
  }

  const { data, error } = await supabase.storage
    .from(bucket)
    .createSignedUrl(path, ttlSeconds, transform ? { transform: options.transform } : undefined);

  if (error || !data?.signedUrl) {
    console.error("Failed to create signed URL:", error);
    return storedValue;
  }

  return data.signedUrl;
}

/**
 * Parse a stored value into bucket + path.
 */
export function parseStoredPath(storedValue: string): { bucket: string; path: string } | null {
  if (storedValue.startsWith("http")) {
    const match = storedValue.match(/\/storage\/v1\/object\/public\/([^/]+)\/(.+)$/);
    if (!match) return null;
    return { bucket: match[1], path: match[2] };
  }
  const slashIdx = storedValue.indexOf("/");
  if (slashIdx === -1) return null;
  return { bucket: storedValue.substring(0, slashIdx), path: storedValue.substring(slashIdx + 1) };
}

/**
 * Get a signed URL for uploading — stores the path format.
 * Use after supabase.storage.from(bucket).upload(path, file).
 */
export function getStoragePath(bucket: string, path: string): string {
  return `${bucket}/${path}`;
}

/**
 * Remove one or more stored objects from Supabase Storage.
 * Accepts stored paths in either "bucket/path" form or legacy full public URLs.
 * Groups by bucket and issues a single remove() call per bucket.
 * Errors are logged and swallowed — storage cleanup must never block a DB delete.
 */
export async function removeStoredPaths(storedValues: Array<string | null | undefined>): Promise<void> {
  const byBucket: Record<string, string[]> = {};
  for (const v of storedValues) {
    if (!v) continue;
    const parsed = parseStoredPath(v);
    if (!parsed) continue;
    (byBucket[parsed.bucket] ||= []).push(parsed.path);
  }
  await Promise.all(
    Object.entries(byBucket).map(async ([bucket, paths]) => {
      try {
        const { error } = await supabase.storage.from(bucket).remove(paths);
        if (error) console.warn(`[storage] remove ${bucket} failed:`, error.message);
      } catch (e: any) {
        console.warn(`[storage] remove ${bucket} threw:`, e?.message || e);
      }
    })
  );
}
