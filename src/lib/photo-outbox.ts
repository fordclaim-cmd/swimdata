/**
 * Offline photo outbox.
 *
 * Image uploads used to require live connectivity: a tech in a screened
 * enclosure with no signal lost the photo entirely. Blobs are now parked in
 * IndexedDB (compressed first, so a queued photo is ~200-500 KB) and replayed
 * through the normal `uploadLocationPhoto` path once connectivity returns.
 */
import { compressImage } from "@/lib/image-compress";
import { uploadLocationPhoto, type UploadLocationPhotoOpts } from "@/lib/upload-location-photo";
import { Capacitor } from "@capacitor/core";
import { Filesystem, Directory } from "@capacitor/filesystem";
import {
  isNativeQueueAvailable,
  enqueueNativePhoto,
  flushNativeQueue,
  initNativePhotoQueue,
  countNativeQueue,
  listNativeQueue,
  isGivenUp,
  subscribeNativeQueue,
  isMissingPluginError,
  disableNativeQueue,
  isDuplicateCaptureError,
} from "@/lib/native-photo-queue";
import {
  canUploadNow,
  onUploadsResumable,
  startUploadConditionsWatch,
  getUploadConditions,
} from "@/lib/upload-conditions";
import { sha256Hex, findDuplicatePhoto } from "@/lib/photo-hash";

const DB_NAME = "fbp-photo-outbox";
const DB_VERSION = 1;
const STORE = "photos";

export interface PhotoOp {
  id: string;
  blob: Blob;
  contentType: string;
  /**
   * Frozen at enqueue time and replayed verbatim — including `companyId`, the
   * tenant the object path is built from. A drain after a reload must not go
   * looking for the tenant again: the photo belongs to whoever captured it.
   */
  opts: UploadLocationPhotoOpts;
  createdAt: number;
  attempts: number;
  lastError?: string;
  /** Earliest time this may be retried. Absent means "now". */
  nextAttemptAt?: number;
}


/**
 * Retry accounting, matching native-photo-queue.
 *
 * These two web queues incremented `attempts` and never read it back, and had
 * no backoff at all. A permanently-rejected op therefore retried on EVERY
 * `online` and `focus` event, forever: the queue never emptied, the pending-sync
 * indicator stayed lit for good, and for a photo op the same multi-MB blob was
 * re-uploaded each time.
 *
 * native-photo-queue already solved this and the fix was never brought across.
 * A dead op is kept, not deleted -- it stays visible and discardable, it just
 * stops consuming bandwidth.
 */
const MAX_ATTEMPTS = 10;
const BASE_BACKOFF_MS = 5_000;
const MAX_BACKOFF_MS = 5 * 60_000;

function backoff(attempts: number): number {
  return Math.min(BASE_BACKOFF_MS * Math.pow(2, Math.max(0, attempts - 1)), MAX_BACKOFF_MS);
}

/** Ops eligible for another try right now. */
function isReady(op: { attempts?: number; nextAttemptAt?: number }, now = Date.now()): boolean {
  if ((op.attempts ?? 0) >= MAX_ATTEMPTS) return false;
  return (op.nextAttemptAt ?? 0) <= now;
}

/** True once an op has exhausted its retries and needs a human. */
export function isDeadOp(op: { attempts?: number }): boolean {
  return (op.attempts ?? 0) >= MAX_ATTEMPTS;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "id" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(STORE, mode);
        const req = fn(t.objectStore(STORE));
        let result: T;
        req.onsuccess = () => { result = req.result; };
        req.onerror = () => reject(req.error);
        t.oncomplete = () => resolve(result);
        t.onerror = () => reject(t.error ?? req.error);
        t.onabort = () => reject(t.error ?? new Error("Photo could not be saved on this device."));
      })
  );
}

type Listener = (count: number) => void;
const listeners = new Set<Listener>();

export function subscribePhotoOutbox(fn: Listener): () => void {
  listeners.add(fn);
  void countPhotoOps().then(fn);
  return () => { listeners.delete(fn); };
}

async function notify() {
  const n = await countPhotoOps();
  listeners.forEach((l) => l(n));
}

export async function countPhotoOps(): Promise<number> {
  let n = 0;
  try { n = await tx<number>("readonly", (s) => s.count()); } catch { n = 0; }
  if (isNativeQueueAvailable()) {
    try { n += await countNativeQueue(); } catch { /* ignore */ }
  }
  return n;
}

export async function listPhotoOps(): Promise<PhotoOp[]> {
  try {
    const all = await tx<any>("readonly", (s) => s.getAll());
    return ((all || []) as PhotoOp[]).sort((a, b) => a.createdAt - b.createdAt);
  } catch { return []; }
}

async function putOp(op: PhotoOp) { await tx("readwrite", (s) => s.put(op)); await notify(); }
async function removeOp(id: string) { await tx("readwrite", (s) => s.delete(id)); await notify(); }

export async function discardPhotoOp(id: string) {
  const op = (await listPhotoOps()).find((o) => o.id === id);
  if (op) releasePhotoHash(op.opts.locationId ?? op.opts.uploadedBy, op.opts.contentHash);
  await removeOp(id);
}

/** Wipe every queued photo op. Called on sign-out so queued photos (customer-identifiable bytes) never outlive the session. */
export async function clearAllPhotoOps() {
  await tx("readwrite", (s) => s.clear());
  await notify();
}

/**
 * Retry a single queued web-outbox photo. Returns true once it's uploaded and
 * removed from the queue.
 */
export async function retryPhotoOp(id: string): Promise<boolean> {
  const ops = await listPhotoOps();
  const op = ops.find((o) => o.id === id);
  if (!op) return false;
  try {
    const file = new File(
      [op.blob],
      `queued-${op.id}.${op.contentType.startsWith("video/") ? "mp4" : "jpg"}`,
      { type: op.contentType, lastModified: op.createdAt },
    );
    const r = await uploadLocationPhoto(file, op.opts);
    if (r) { await removeOp(op.id); return true; }
    await putOp({ ...op, attempts: 1, nextAttemptAt: 0, lastError: "Upload failed" });
    return false;
  } catch (err: any) {
    await putOp({ ...op, attempts: 1, nextAttemptAt: 0, lastError: String(err?.message || err) });
    return false;
  }
}

export function isNetworkFailure(error: any): boolean {
  if (!error) return false;
  // navigator.onLine lies inside a Capacitor webview — trust the Network
  // plugin sample the conditions watcher keeps fresh.
  if (Capacitor.isNativePlatform()) {
    if (getUploadConditions().online === false) return true;
  } else if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return true;
  }
  const msg = String(error.message || error).toLowerCase();
  return (
    error.name === "TypeError" ||
    msg.includes("failed to fetch") ||
    msg.includes("network") ||
    msg.includes("load failed") ||
    msg.includes("weak signal") ||
    msg.includes("you're offline") ||
    msg.includes("timeout") ||
    msg.includes("will retry") ||
    msg.includes("fetch failed")
  );
}

/**
 * Hand a photo to the native background queue. Returns false when the native
 * queue isn't usable (e.g. an older app binary without the Filesystem plugin)
 * so the caller can fall back to the web upload path.
 */
async function tryNativeEnqueue(
  file: File | Blob,
  opts: UploadLocationPhotoOpts,
): Promise<boolean> {
  if (!isNativeQueueAvailable()) return false;
  try {
    await enqueueNativePhoto(file, opts);
    await notify();
    return true;
  } catch (err) {
    if (isMissingPluginError(err)) { disableNativeQueue(); return false; }
    if (isDuplicateCaptureError(err)) return true;
    throw err;
  }
}

/**
 * Park a photo in the outbox without attempting an upload first. Used by call
 * sites that already tried an upload themselves and hit a transport failure.
 */
export async function queuePhotoForLater(
  file: File | Blob,
  opts: UploadLocationPhotoOpts,
): Promise<void> {
  // Never park a photo the storage fence would reject on every future drain —
  // the caller's upload-failure path must own this instead.
  if (!opts.companyId) throw new Error("Sign in required to upload photos.");
  // On device the queue is filesystem-backed and drained by the native
  // background uploader, so it keeps going with the app closed.
  if (await tryNativeEnqueue(file, opts)) return;
  const isVideo = (file.type || "").startsWith("video/");
  let blob: Blob = file;
  try { if (!isVideo) blob = await compressImage(file, { maxEdge: 1600, quality: 0.75 }); } catch { /* keep original */ }
  await putOp({
    id: crypto.randomUUID(),
    blob,
    contentType: isVideo ? (file.type || "video/mp4") : "image/jpeg",
    opts,
    createdAt: Date.now(),
    attempts: 1,
  });
}

export interface QueuePhotoResult {
  ok: boolean;
  queued: boolean;
  /** This exact file was already saved for this pool — nothing was uploaded. */
  duplicate?: boolean;
  error?: any;
}

/**
 * Fingerprints handed to the queue this session. Guards the offline case where
 * a tech taps upload twice: the database can't be consulted, but we still know
 * we already accepted these exact bytes.
 */
const seenHashes = new Set<string>();

/** Forget a fingerprint so the same frame can be captured again. */
export function releasePhotoHash(
  scopeId: string | null | undefined,
  contentHash: string | null | undefined,
) {
  if (scopeId && contentHash) seenHashes.delete(`${scopeId}:${contentHash}`);
}

/**
 * Upload a photo, parking it in the outbox on transport failure. Only a
 * `queued: true` result means "kept on this device"; `ok: false` is a real
 * rejection the tech must see.
 */
export async function uploadPhotoWithOutbox(
  file: File | Blob,
  opts: UploadLocationPhotoOpts,
  geoPromise?: Promise<{ lat: number; lng: number } | null>,
): Promise<QueuePhotoResult> {
  // No tenant, no path the storage fence accepts — and queueing would only
  // defer the same rejection. Report it as the rejection it is.
  if (!opts.companyId) {
    return { ok: false, queued: false, error: new Error("Sign in required to upload photos.") };
  }
  const geo = opts.geo !== undefined ? opts.geo : (geoPromise ? await geoPromise : undefined);
  const contentHash = opts.contentHash ?? (await sha256Hex(file));
  const resolvedOpts: UploadLocationPhotoOpts = { ...opts, geo: geo ?? null, contentHash };

  const scopeId = opts.locationId ?? opts.uploadedBy;
  const dedupeKey = contentHash && scopeId ? `${scopeId}:${contentHash}` : null;
  if (dedupeKey && contentHash && scopeId) {
    if (seenHashes.has(dedupeKey)) return { ok: true, queued: false, duplicate: true };
    if (await findDuplicatePhoto(contentHash, scopeId)) {
      seenHashes.add(dedupeKey);
      return { ok: true, queued: false, duplicate: true };
    }
  }

  // On device: never attempt a foreground fetch. A weak-signal upload from the
  // webview hangs and then dies when the tech pockets the phone. Hand every
  // photo straight to the native background uploader instead.
  if (await tryNativeEnqueue(file, resolvedOpts)) {
    if (dedupeKey) seenHashes.add(dedupeKey);
    return { ok: true, queued: true };
  }

  try {
    const r = await uploadLocationPhoto(file, resolvedOpts);
    if (r) {
      // Persisted — only now may the fingerprint be marked seen. Registering
      // earlier meant one permanent failure poisoned the key: retaking the
      // same shot reported "already saved" while nothing was stored.
      if (dedupeKey) seenHashes.add(dedupeKey);
      void drainPhotoOutbox();
      return { ok: true, queued: false };
    }
    return { ok: false, queued: false, error: new Error("Upload failed") };
  } catch (err: any) {
    if (!isNetworkFailure(err)) return { ok: false, queued: false, error: err };
    if (await tryNativeEnqueue(file, resolvedOpts)) {
      if (dedupeKey) seenHashes.add(dedupeKey);
      return { ok: true, queued: true };
    }
    // Park a compressed copy so IndexedDB doesn't fill with 8 MB originals.
    const isVideo = (file.type || "").startsWith("video/");
    let blob: Blob = file;
    try { if (!isVideo) blob = await compressImage(file, { maxEdge: 1600, quality: 0.75 }); } catch { /* keep original */ }
    await putOp({
      id: crypto.randomUUID(),
      blob,
      contentType: isVideo ? (file.type || "video/mp4") : "image/jpeg",
      // Stable photo identity reused by every drain retry so retries upsert
      // instead of duplicating storage objects and rows.
      opts: { ...resolvedOpts, photoId: resolvedOpts.photoId ?? crypto.randomUUID() },
      createdAt: Date.now(),
      attempts: 1,
      lastError: String(err?.message || err),
    });
    // Queued ≠ saved. Until the flush lands, a duplicate capture must stay
    // possible — otherwise the original dies with the queue.
    return { ok: true, queued: true };
  }
}

let draining = false;

export async function drainPhotoOutbox(): Promise<{ synced: number; failed: number }> {
  if (isNativeQueueAvailable()) void flushNativeQueue();
  if (draining) return { synced: 0, failed: 0 };
  // Hold the queue on metered data / low battery; the resume hook restarts it.
  const conditions = await canUploadNow();
  if (!conditions.allowed) return { synced: 0, failed: 0 };
  draining = true;
  let synced = 0;
  let failed = 0;
  try {
    // Automatic drain honours backoff and the attempt cap. retryPhotoOp()
    // deliberately does NOT: a person tapping "retry" has asked for it, and
    // making them wait out a five-minute backoff would be baffling.
    const ops = (await listPhotoOps()).filter((op) => isReady(op));
    for (const op of ops) {
      try {
        const file = new File([op.blob], `queued-${op.id}.${op.contentType.startsWith("video/") ? "mp4" : "jpg"}`, {
          type: op.contentType,
          lastModified: op.createdAt,
        });
        const r = await uploadLocationPhoto(file, { ...op.opts, photoId: op.opts.photoId ?? op.id });
        if (r) { await removeOp(op.id); synced++; }
        else {
          const attempts = op.attempts + 1;
          await putOp({
            ...op,
            attempts,
            nextAttemptAt: Date.now() + backoff(attempts),
            lastError: attempts >= MAX_ATTEMPTS ? `Upload failed after ${attempts} attempts` : "Upload failed",
          });
          failed++;
        }
      } catch (err: any) {
        if (isNetworkFailure(err)) break; // still offline — keep the queue intact
        const attempts = op.attempts + 1;
        await putOp({
          ...op,
          attempts,
          nextAttemptAt: Date.now() + backoff(attempts),
          lastError: String(err?.message || err),
        });
        failed++;
      }
    }
  } finally {
    draining = false;
  }
  return { synced, failed };
}

let wired = false;
export function startPhotoOutboxAutoDrain() {
  if (wired || typeof window === "undefined") return;
  wired = true;
  startUploadConditionsWatch();
  onUploadsResumable(() => { void drainPhotoOutbox(); });
  void initNativePhotoQueue();
  if (isNativeQueueAvailable()) subscribeNativeQueue(() => { void notify(); });
  void drainPhotoOutbox();
  window.addEventListener("online", () => { void drainPhotoOutbox(); });
  window.addEventListener("focus", () => { void drainPhotoOutbox(); });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void drainPhotoOutbox();
  });
  // Signal can come back without any of the events above firing (cell tower
  // handoff, screen never leaves the app), so also retry on a timer whenever
  // anything is still queued.
  setInterval(() => {
    void countPhotoOps().then((n) => { if (n > 0) void drainPhotoOutbox(); });
  }, 30_000);
}

/** A photo is "stuck" once it has been waiting this long without succeeding. */
export const STUCK_PHOTO_MS = 30 * 60 * 1000;

export interface StuckPhotoSummary {
  /** Queued longer than STUCK_PHOTO_MS, or out of automatic retries. */
  stuck: number;
  /** Out of automatic retries — nothing happens without a manual retry. */
  needsAttention: number;
  /** Oldest queued timestamp (epoch ms) across both queues, or null. */
  oldestAt: number | null;
}

/**
 * Combined health of both queues. Measures native stuck age from `enqueuedAt`
 * (never EXIF `capturedAt`) so gallery photos taken earlier in the day do not
 * falsely trigger stuck alarms.
 */
export async function summarizeStuckPhotos(): Promise<StuckPhotoSummary> {
  const now = Date.now();
  let stuck = 0;
  let needsAttention = 0;
  let oldestAt: number | null = null;

  const track = (at: number) => {
    if (oldestAt === null || at < oldestAt) oldestAt = at;
  };

  for (const op of await listPhotoOps()) {
    track(op.createdAt);
    if (isDeadOp(op)) {
      needsAttention++;
      stuck++;
    } else if (now - op.createdAt > STUCK_PHOTO_MS) {
      stuck++;
    }
  }

  if (isNativeQueueAvailable()) {
    try {
      for (const item of await listNativeQueue()) {
        // Stuck age is measured from enqueue time, not capture time — a photo
        // taken hours ago from the gallery and uploaded now isn't stuck.
        const at = item.enqueuedAt ?? Math.min(Date.parse(item.capturedAt) || now, now);
        track(at);
        if (isGivenUp(item)) {
          needsAttention++;
          stuck++;
        } else if (now - at > STUCK_PHOTO_MS) {
          stuck++;
        }
      }
    } catch {
      /* ignore */
    }
  }

  return { stuck, needsAttention, oldestAt };
}

/** How many photos from this visit are still waiting to upload. */
export async function countQueuedPhotosForVisit(visitId: string): Promise<number> {
  let n = 0;
  try {
    n += (await listPhotoOps()).filter((o) => o.opts.visitId === visitId).length;
  } catch {
    /* ignore */
  }
  if (isNativeQueueAvailable()) {
    try {
      n += (await listNativeQueue()).filter((i) => i.opts.visitId === visitId).length;
    } catch {
      /* ignore */
    }
  }
  return n;
}

/**
 * Queued (not yet uploaded) photo counts keyed by visitId across both queues.
 */
export async function queuedPhotosByVisit(): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  const add = (visitId: string | undefined | null) => {
    if (!visitId) return;
    counts[visitId] = (counts[visitId] || 0) + 1;
  };
  try {
    (await listPhotoOps()).forEach((o) => add(o.opts.visitId));
  } catch {
    /* ignore */
  }
  if (isNativeQueueAvailable()) {
    try {
      (await listNativeQueue()).forEach((i) => add(i.opts.visitId));
    } catch {
      /* ignore */
    }
  }
  return counts;
}

/** One queued photo, in the shape the per-stop photo strip renders. */
export interface QueuedPhotoItem {
  id: string;
  source: "web" | "native";
  state: "uploading" | "waiting" | "retrying" | "attention";
  createdAt: number;
  attempts: number;
  lastError?: string | null;
  nextAttemptAt?: number | null;
  progress?: number | null;
  previewUrl?: string | null;
}

export interface QueuedPhotoScope {
  visitId?: string | null;
  workOrderId?: string | null;
  requestId?: string | null;
  jobId?: string | null;
  locationId?: string | null;
  /** When true, return every queued photo across the entire app. */
  all?: boolean;
}

function matchesScope(opts: UploadLocationPhotoOpts, scope: QueuedPhotoScope): boolean {
  if (scope.all) return true;
  if (scope.visitId) return opts.visitId === scope.visitId;
  if (scope.workOrderId) return opts.workOrderId === scope.workOrderId;
  if (scope.requestId) return opts.workOrderId === scope.requestId;
  if (scope.jobId) return opts.jobId === scope.jobId;
  if (scope.locationId) return opts.locationId === scope.locationId;
  return false;
}

async function nativePreviewUrl(localPath: string): Promise<string | null> {
  try {
    const { uri } = await Filesystem.getUri({ path: localPath, directory: Directory.Data });
    return uri ? Capacitor.convertFileSrc(uri) : null;
  } catch {
    return null;
  }
}

/**
 * Per-photo state for a stop, work order, job, pool, or the whole app.
 * Caller owns any object URLs returned for web items — revoke them on unmount.
 */
export async function listQueuedPhotosForScope(scope: QueuedPhotoScope): Promise<QueuedPhotoItem[]> {
  const now = Date.now();
  const out: QueuedPhotoItem[] = [];

  try {
    for (const op of await listPhotoOps()) {
      if (!matchesScope(op.opts, scope)) continue;
      out.push({
        id: op.id,
        source: "web",
        state: isDeadOp(op)
          ? "attention"
          : op.nextAttemptAt && op.nextAttemptAt > now
            ? "retrying"
            : "waiting",
        createdAt: op.createdAt,
        attempts: op.attempts,
        lastError: op.lastError ?? null,
        nextAttemptAt: op.nextAttemptAt ?? null,
        previewUrl: op.blob ? URL.createObjectURL(op.blob) : null,
      });
    }
  } catch {
    /* ignore */
  }

  if (isNativeQueueAvailable()) {
    try {
      for (const item of await listNativeQueue()) {
        if (!matchesScope(item.opts, scope)) continue;
        out.push({
          id: item.id,
          source: "native",
          state: isGivenUp(item)
            ? "attention"
            : item.status === "uploading"
              ? "uploading"
              : item.nextAttemptAt && item.nextAttemptAt > now
                ? "retrying"
                : "waiting",
          createdAt: item.enqueuedAt ?? (Date.parse(item.capturedAt) || now),
          attempts: item.attempts,
          lastError: item.lastError ?? null,
          nextAttemptAt: item.nextAttemptAt ?? null,
          progress: item.progress ?? null,
          previewUrl: await nativePreviewUrl(item.localPath),
        });
      }
    } catch {
      /* ignore */
    }
  }

  return out.sort((a, b) => a.createdAt - b.createdAt);
}

/** Per-photo state for one visit. Caller owns web object URLs — revoke on unmount. */
export async function listQueuedPhotosForVisit(visitId: string): Promise<QueuedPhotoItem[]> {
  return listQueuedPhotosForScope({ visitId });
}
