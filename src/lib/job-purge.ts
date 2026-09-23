/**
 * WHAT GOES WITH A JOB THAT IS DELETED FOREVER.
 *
 * JB-11. visit_photos.job_id has no foreign key, so a job's photo rows do not
 * cascade when the job is hard-deleted. The Jobs trash used to remove only each
 * photo's original file and leave the row, which the property gallery then
 * showed as a broken image, and it never touched the two derivatives.
 *
 * No imports, so this stays free of the Supabase client and is tested directly.
 */

/** The photos whose job is in `deletedJobIds`: a refused job keeps its photos. */
export function photosOfDeletedJobs<T extends { id: string; job_id: string | null }>(
  photos: readonly T[],
  deletedJobIds: ReadonlySet<string>,
): T[] {
  return photos.filter((p) => !!p.job_id && deletedJobIds.has(p.job_id));
}

const BUCKET_PREFIX = "location-photos/";

/**
 * Every stored object a photo row has: the original, plus the d320 and d1200
 * derivatives when it lives in the location-photos bucket.
 *
 * This mirrors the upload ladder rather than importing it, so the module stays
 * free of the Supabase client: derivativePaths() in src/lib/photo-derivatives.ts,
 * the reader in PhotoLightbox.tsx, and upload-location-photo.ts, which stores
 * the original at location-photos/<company>/<property>/<id>.<ext> and bakes the
 * ladder under the company folder only. So the derivatives hang off the FIRST
 * folder after the bucket (the tenant today, the property on legacy rows),
 * never the photo's parent folder. A video has no derivatives, and removing a
 * path that does not exist is a no-op in storage.
 *
 * Anything else (a legacy public URL, another bucket, a file with no folder)
 * is returned as it is.
 */
export function photoStorageObjects(storedPath: string): string[] {
  if (!storedPath.startsWith(BUCKET_PREFIX)) return [storedPath];
  const segments = storedPath.slice(BUCKET_PREFIX.length).split("/");
  if (segments.length < 2) return [storedPath];
  const root = segments[0];
  const id = segments[segments.length - 1].replace(/\.[^.]+$/, "");
  return [storedPath, `${BUCKET_PREFIX}${root}/d320/${id}.jpg`, `${BUCKET_PREFIX}${root}/d1200/${id}.jpg`];
}
