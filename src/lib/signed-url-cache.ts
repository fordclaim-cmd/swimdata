import { supabase } from "@/integrations/supabase/client";

type Transform = { width?: number; height?: number; quality?: number };

const TTL_SECONDS = 60 * 60; // 1h tokens
const SOFT_TTL_MS = 50 * 60 * 1000; // refresh ~10min before expiry

type CacheEntry = { url: string; expiresAt: number };
const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<string | null>>();

const STORAGE_KEY = "lvbl:signedUrlCache:v1";

// Hydrate from sessionStorage so navigating away and back to a gallery
// doesn't re-sign every thumbnail.
(function hydrate() {
  if (typeof sessionStorage === "undefined") return;
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, CacheEntry>;
    const now = Date.now();
    for (const [k, v] of Object.entries(parsed)) {
      if (v && typeof v.url === "string" && v.expiresAt > now) {
        cache.set(k, v);
      }
    }
  } catch {
    /* ignore corrupted cache */
  }
})();

let persistScheduled = false;
function schedulePersist() {
  if (persistScheduled || typeof sessionStorage === "undefined") return;
  persistScheduled = true;
  setTimeout(() => {
    persistScheduled = false;
    try {
      const now = Date.now();
      const obj: Record<string, CacheEntry> = {};
      for (const [k, v] of cache) {
        if (v.expiresAt > now) obj[k] = v;
      }
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(obj));
    } catch {
      /* quota / serialization issues — best-effort only */
    }
  }, 500);
}

/** Synchronously read a previously-resolved signed URL from cache. */
export function getCachedSignedUrl(storedPath: string, transform?: Transform): string | null {
  const hit = cache.get(keyOf(storedPath, transform));
  if (hit && hit.expiresAt > Date.now()) return hit.url;
  return null;
}

function keyOf(storedPath: string, transform?: Transform): string {
  if (!transform) return storedPath;
  return `${storedPath}|${transform.width ?? ""}x${transform.height ?? ""}q${transform.quality ?? ""}`;
}

function splitPath(storedValue: string): { bucket: string; path: string } | null {
  if (!storedValue) return null;
  if (storedValue.startsWith("http")) {
    const m = storedValue.match(/\/storage\/v1\/object\/(?:public|sign)\/([^/]+)\/([^?]+)/);
    if (!m) return null;
    return { bucket: m[1], path: m[2] };
  }
  const i = storedValue.indexOf("/");
  if (i === -1) return null;
  return { bucket: storedValue.slice(0, i), path: storedValue.slice(i + 1) };
}

/**
 * Batched signed-URL resolver.
 * Groups paths by bucket and uses Supabase's `createSignedUrls` (plural) so
 * one HTTP round-trip resolves an entire gallery instead of N. Results are
 * cached in-memory until ~10 min before token expiry.
 */
export async function resolveSignedUrls(
  storedPaths: string[],
  transform?: Transform,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const now = Date.now();
  const byBucket = new Map<string, { path: string; cacheKey: string; storedPath: string }[]>();

  for (const sp of storedPaths) {
    if (!sp) continue;
    const cacheKey = keyOf(sp, transform);
    const hit = cache.get(cacheKey);
    if (hit && hit.expiresAt > now) {
      out.set(sp, hit.url);
      continue;
    }
    const parsed = splitPath(sp);
    if (!parsed) continue;
    const arr = byBucket.get(parsed.bucket) ?? [];
    arr.push({ path: parsed.path, cacheKey, storedPath: sp });
    byBucket.set(parsed.bucket, arr);
  }

  const tasks: Promise<unknown>[] = [];
  for (const [bucket, items] of byBucket) {
    // De-dupe paths within the bucket request
    const uniquePaths = Array.from(new Set(items.map((i) => i.path)));
    const taskKey = `${bucket}::${uniquePaths.join(",")}::${transform?.width ?? ""}x${transform?.height ?? ""}q${transform?.quality ?? ""}`;

    let p = inflight.get(taskKey);
    if (!p) {
      p = (async () => {
        // Note: createSignedUrls (plural) doesn't accept `transform`, so we
        // append the render-image transform query params to each returned URL.
        const { data, error } = await supabase.storage
          .from(bucket)
          .createSignedUrls(uniquePaths, TTL_SECONDS);
        if (error || !data) return null;
        const pathToUrl = new Map<string, string>();
        for (const row of data) {
          if (!row.signedUrl || !row.path) continue;
          let url = row.signedUrl;
          if (transform) {
            // Swap /object/sign/ → /render/image/sign/ and append transform params
            url = url.replace("/object/sign/", "/render/image/sign/");
            const sep = url.includes("?") ? "&" : "?";
            const params = new URLSearchParams();
            if (transform.width) params.set("width", String(transform.width));
            if (transform.height) params.set("height", String(transform.height));
            if (transform.quality) params.set("quality", String(transform.quality));
            params.set("resize", "cover");
            url = `${url}${sep}${params.toString()}`;
          }
          pathToUrl.set(row.path, url);
        }
        // Persist into cache for every requesting item that mapped to this bucket
        const expiresAt = Date.now() + SOFT_TTL_MS;
        for (const it of items) {
          const url = pathToUrl.get(it.path);
          if (url) cache.set(it.cacheKey, { url, expiresAt });
        }
        schedulePersist();
        return null;
      })().finally(() => inflight.delete(taskKey));
      inflight.set(taskKey, p as Promise<string | null>);
    }
    tasks.push(p);
  }

  await Promise.all(tasks);

  // Fill out from cache (now populated)
  for (const sp of storedPaths) {
    if (out.has(sp)) continue;
    const hit = cache.get(keyOf(sp, transform));
    if (hit) out.set(sp, hit.url);
  }
  return out;
}

export function primeSignedUrl(storedPath: string, url: string, transform?: Transform) {
  cache.set(keyOf(storedPath, transform), { url, expiresAt: Date.now() + SOFT_TTL_MS });
  schedulePersist();
}