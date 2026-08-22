/**
 * Persistent thumbnail cache — CompanyCam-style.
 *
 * Problem this solves: gallery thumbnails were signed URLs that rotate every
 * hour. A new token each visit means the HTTP cache never matches, so every
 * tile re-downloaded on every visit to /photos.
 *
 * Fix: store the actual thumb BYTES in Cache Storage, keyed by the stable
 * storage path + transform size (never the rotating token). First visit
 * fetches; every visit after paints from local bytes with zero network.
 *
 * LRU-capped and best-effort: any Cache Storage failure falls back cleanly
 * (callers just get null and use the signed URL directly).
 */

const CACHE_NAME = "lvbl:photo-thumbs:v1";
const MAX_ENTRIES = 4_000;
// Concurrency cap so a 500-tile gallery doesn't open 500 sockets at once.
const MAX_INFLIGHT = 12;

let inflightCount = 0;
const queue: (() => void)[] = [];

async function acquireSlot(): Promise<() => void> {
  if (inflightCount < MAX_INFLIGHT) {
    inflightCount++;
    return () => { inflightCount--; };
  }
  return new Promise((release) => {
    queue.push(() => {
      inflightCount++;
      release(() => { inflightCount--; });
    });
  });
}

function releaseSlot(release?: () => void) {
  release?.();
  const next = queue.shift();
  if (next) next();
}

export function cacheStorageAvailable(): boolean {
  return typeof caches !== "undefined";
}

/** Stable key — storage path + transform dims, NOT the signed token. */
function cacheKey(storedPath: string, transformKey: string): string {
  return `https://thumb.local/${transformKey}/${storedPath}`;
}

export function transformKeyOf(transform?: { width?: number; height?: number; quality?: number }): string {
  if (!transform) return "orig";
  return `${transform.width ?? ""}x${transform.height ?? ""}q${transform.quality ?? ""}`;
}

/** Synchronous check is impossible with Cache Storage; use match() (fast, local). */
export async function getCachedThumbBytes(
  storedPath: string,
  transformKey: string,
): Promise<Blob | null> {
  if (!cacheStorageAvailable()) return null;
  try {
    const cache = await caches.open(CACHE_NAME);
    const hit = await cache.match(cacheKey(storedPath, transformKey));
    if (!hit) return null;
    return await hit.blob();
  } catch {
    return null;
  }
}

/** Store fetched thumb bytes for next time. Fire-and-forget. */
export async function putCachedThumbBytes(
  storedPath: string,
  transformKey: string,
  blob: Blob,
): Promise<void> {
  if (!cacheStorageAvailable()) return;
  try {
    const cache = await caches.open(CACHE_NAME);
    const res = new Response(blob, {
      headers: { "Content-Type": blob.type || "image/jpeg" },
    });
    await cache.put(cacheKey(storedPath, transformKey), res);
    void evictIfNeeded();
  } catch {
    /* quota or serialization failure — best-effort only */
  }
}

/**
 * Fetch a thumbnail through the disk cache:
 *   hit  → local bytes as an object URL (no network)
 *   miss → fetch the URL, persist the bytes, return an object URL
 * Caller owns revoking the returned object URL.
 */
export async function fetchThumbViaCache(
  url: string,
  storedPath: string,
  transformKey: string,
): Promise<string | null> {
  const cached = await getCachedThumbBytes(storedPath, transformKey);
  if (cached) return URL.createObjectURL(cached);

  const release = await acquireSlot();
  try {
    // Double-check after waiting in the queue.
    const again = await getCachedThumbBytes(storedPath, transformKey);
    if (again) return URL.createObjectURL(again);

    const res = await fetch(url);
    if (!res.ok) return null;
    const blob = await res.blob();
    await putCachedThumbBytes(storedPath, transformKey, blob);
    return URL.createObjectURL(blob);
  } catch {
    return null;
  } finally {
    releaseSlot(release);
  }
}

/** LRU-ish eviction: trim oldest entries when over capacity. */
async function evictIfNeeded(): Promise<void> {
  try {
    const cache = await caches.open(CACHE_NAME);
    const keys = await cache.keys();
    if (keys.length <= MAX_ENTRIES) return;
    // Cache Storage has no native LRU; delete oldest-first by request order.
    const excess = keys.length - MAX_ENTRIES;
    for (let i = 0; i < excess; i++) {
      await cache.delete(keys[i]);
    }
  } catch {
    /* ignore */
  }
}

/** Remove cached entries for a deleted photo (original + derivatives). */
export async function purgeCachedThumbs(storedPath: string): Promise<void> {
  if (!cacheStorageAvailable()) return;
  try {
    const cache = await caches.open(CACHE_NAME);
    const keys = await cache.keys();
    await Promise.all(
      keys
        .filter((req) => req.url.includes(encodeURIComponent(storedPath)) || req.url.includes(storedPath))
        .map((req) => cache.delete(req)),
    );
  } catch {
    /* ignore */
  }
}
