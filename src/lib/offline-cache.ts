/**
 * Lightweight offline cache for tech route data.
 * Uses localStorage (works in browsers + Capacitor WebView, sync access).
 * Each entry stores { data, savedAt, userId } and has a TTL check on read.
 */

const PREFIX = "fbp_cache_";
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000; // 24h — enough for "today's work"

interface CacheEntry<T> {
  data: T;
  savedAt: number;
  userId?: string;
}

function key(name: string) {
  return PREFIX + name;
}

export function cacheSet<T>(name: string, data: T, userId?: string) {
  try {
    const entry: CacheEntry<T> = { data, savedAt: Date.now(), userId };
    localStorage.setItem(key(name), JSON.stringify(entry));
  } catch {
    // Quota or serialization issue — drop silently
  }
}

export function cacheGet<T>(name: string, opts?: { userId?: string; ttlMs?: number }): { data: T; savedAt: number } | null {
  try {
    const raw = localStorage.getItem(key(name));
    if (!raw) return null;
    const entry = JSON.parse(raw) as CacheEntry<T>;
    if (opts?.userId && entry.userId && entry.userId !== opts.userId) return null;
    const ttl = opts?.ttlMs ?? DEFAULT_TTL_MS;
    if (Date.now() - entry.savedAt > ttl) return null;
    return { data: entry.data, savedAt: entry.savedAt };
  } catch {
    return null;
  }
}

export function cacheClear(name: string) {
  try { localStorage.removeItem(key(name)); } catch { /* best effort */ }
}

export function cacheClearAll() {
  try {
    Object.keys(localStorage)
      .filter((k) => k.startsWith(PREFIX))
      .forEach((k) => localStorage.removeItem(k));
  } catch { /* best effort */ }
}

/** Format a cache timestamp as "cached at h:mma" for UI hints. */
export function formatCachedAt(ts: number): string {
  const d = new Date(ts);
  const h = d.getHours();
  const m = d.getMinutes().toString().padStart(2, "0");
  const period = h >= 12 ? "pm" : "am";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${m}${period}`;
}