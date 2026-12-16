/**
 * Native background photo queue.
 *
 * The JS outbox only runs while the webview is alive: iOS suspends the app a
 * few seconds after backgrounding, so a `fetch`-based upload dies the moment a
 * tech pockets the phone. On native we hand the actual transfer to
 * @capgo/capacitor-uploader (background URLSession on iOS, WorkManager on
 * Android) so bytes keep moving with the app closed, and we only mark a photo
 * done once we've seen a 2xx AND written the database row.
 *
 * Bytes live on the filesystem (Directory.Data/queued-photos), metadata lives
 * in Preferences (UserDefaults / SharedPreferences) — both survive a
 * force-quit and a webview cache wipe.
 */
import { Capacitor } from "@capacitor/core";
import { Filesystem, Directory, Encoding } from "@capacitor/filesystem";
import { Preferences } from "@capacitor/preferences";
import { Network } from "@capacitor/network";
import { Uploader } from "@capgo/capacitor-uploader";
import type { Session } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import { tenantPath } from "@/lib/storage-paths";
import { canUploadNow, onUploadsResumable, startUploadConditionsWatch } from "@/lib/upload-conditions";
import { compressImage } from "@/lib/image-compress";
import { injectExif } from "@/lib/exif";
import { sha256Hex, findDuplicatePhoto, isDuplicatePhotoError } from "@/lib/photo-hash";
import type { UploadLocationPhotoOpts } from "@/lib/upload-location-photo";
import { normalizePhotoPhase } from "@/lib/photo-tags";

const QUEUE_KEY = "ppp_photo_queue_v1";
const STAGE_KEY = "ppp_photo_staging_v1";
const DIR = "queued-photos";
const BUCKET = "location-photos";
const MAX_ATTEMPTS = 10;
const MAX_CONCURRENT = 2;
const STUCK_MS = 30 * 60 * 1000;
const BASE_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 60 * 60 * 1000;

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string;
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string;

export interface NativeQueueItem {
  /** Client-generated UUID — also the storage filename and the DB row id. */
  id: string;
  /** Path inside Directory.Data. */
  localPath: string;
  /**
   * Path inside the storage bucket: `${companyId}/${folder}/${id}.jpg`.
   *
   * Resolved once at enqueue time and persisted, because the background
   * uploader replays it hours later — after a reload, a force-quit, or a
   * relaunch — and the tenant prefix the storage fence checks must be the one
   * that captured the photo, not whoever happens to be signed in at flush.
   */
  storagePath: string;
  mimeType: string;
  mediaType: "photo" | "video";
  opts: UploadLocationPhotoOpts;
  capturedAt: string;
  /**
   * Epoch ms when the photo entered the upload queue. `capturedAt` comes from
   * EXIF/file mtime and can be hours old at upload time, so stuck-age checks
   * must use this, not capturedAt, or fresh uploads flash as "stuck".
   */
  enqueuedAt?: number;
  lat: number | null;
  lng: number | null;
  status: "pending" | "uploading" | "error";
  attempts: number;
  /** SHA-256 of the captured bytes — the duplicate fingerprint. */
  contentHash?: string | null;
  nextAttemptAt: number;
  startedAt?: number;
  uploadId?: string;
  progress?: number;
  lastError?: string;
  /** One free re-mint after a 401/403 before we fall back to backoff. */
  authRetried?: boolean;
  /**
   * The bytes are confirmed in the bucket; only the database row is missing.
   * Retries must NOT re-upload the file — they only replay the row insert.
   */
  storageDone?: boolean;
}

/**
 * A photo that has been written to durable storage at shutter press but not
 * yet assigned to a pool. Survives a force-quit: on next launch anything left
 * here is adopted into the upload queue as an unassigned photo.
 */
export interface StagedCapture {
  id: string;
  localPath: string;
  mimeType: string;
  capturedAt: string;
  createdAt: number;
}

/**
 * Set once a native plugin turns out to be missing at runtime so every later
 * capture takes the web upload path instead of failing.
 */
let nativeQueueDisabled = false;

export function isNativeQueueAvailable(): boolean {
  if (!Capacitor.isNativePlatform()) return false;
  // An app binary built before the Filesystem/Uploader plugins were added
  // throws "…plugin is not implemented on ios" at call time; the first such
  // failure flips this flag and every capture falls back to the web path.
  return !nativeQueueDisabled;
}

export function isMissingPluginError(err: unknown): boolean {
  const msg = String((err as any)?.message || err || "").toLowerCase();
  return msg.includes("not implemented") || msg.includes("not available");
}

export function disableNativeQueue() {
  nativeQueueDisabled = true;
}

/** Thrown when a capture is byte-identical to one already saved/queued. */
export class DuplicatePhotoError extends Error {
  constructor() { super("Duplicate photo — already saved for this pool."); }
}

export function isDuplicateCaptureError(err: unknown): boolean {
  return err instanceof DuplicatePhotoError;
}

/**
 * Retries are exhausted — the photo is still on the phone but nothing will
 * happen automatically. It must be shown as "Needs attention", never as a
 * quietly-retrying item.
 */
export function isGivenUp(item: NativeQueueItem): boolean {
  return item.attempts >= MAX_ATTEMPTS;
}

/* ------------------------------------------------------------------ */
/* Serialized queue storage                                            */
/* ------------------------------------------------------------------ */

let writeChain: Promise<unknown> = Promise.resolve();

async function readQueue(): Promise<NativeQueueItem[]> {
  try {
    const { value } = await Preferences.get({ key: QUEUE_KEY });
    if (!value) return [];
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? (parsed as NativeQueueItem[]) : [];
  } catch {
    return [];
  }
}

/**
 * Every mutation funnels through here. Native upload events fire off-thread
 * and would otherwise interleave with UI writes and clobber the queue.
 */
function mutate<T>(fn: (items: NativeQueueItem[]) => NativeQueueItem[] | Promise<NativeQueueItem[]>): Promise<T> {
  const next = writeChain.then(async () => {
    const current = await readQueue();
    const updated = await fn(current);
    await Preferences.set({ key: QUEUE_KEY, value: JSON.stringify(updated) });
    notify(updated);
    return updated as unknown as T;
  });
  writeChain = next.catch(() => undefined);
  return next;
}

type Listener = (items: NativeQueueItem[]) => void;
const listeners = new Set<Listener>();

function notify(items: NativeQueueItem[]) {
  listeners.forEach((l) => { try { l(items); } catch { /* ignore */ } });
}

export function subscribeNativeQueue(fn: Listener): () => void {
  listeners.add(fn);
  void readQueue().then(fn);
  return () => { listeners.delete(fn); };
}

export async function listNativeQueue(): Promise<NativeQueueItem[]> {
  const items = await readQueue();
  return items.sort((a, b) => a.capturedAt.localeCompare(b.capturedAt));
}

export async function countNativeQueue(): Promise<number> {
  return (await readQueue()).length;
}

/* ------------------------------------------------------------------ */
/* Enqueue                                                             */
/* ------------------------------------------------------------------ */

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => {
      const s = String(r.result || "");
      resolve(s.slice(s.indexOf(",") + 1));
    };
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

async function ensureDir() {
  try {
    await Filesystem.mkdir({ path: DIR, directory: Directory.Data, recursive: true });
  } catch { /* already exists */ }
}

/**
 * Park a photo on disk and return immediately — capture must never block on
 * the network.
 */
export async function enqueueNativePhoto(
  file: File | Blob,
  opts: UploadLocationPhotoOpts,
): Promise<NativeQueueItem> {
  const capturedAt = (file instanceof File && file.lastModified)
    ? new Date(file.lastModified).toISOString()
    : new Date().toISOString();
  return enqueueBlob(file, opts, capturedAt);
}

async function enqueueBlob(
  file: File | Blob,
  opts: UploadLocationPhotoOpts,
  capturedAt: string,
  presetId?: string,
): Promise<NativeQueueItem> {
  const isVideo = (file.type || "").startsWith("video/");
  const id = presetId ?? crypto.randomUUID();
  const geo = opts.geo ?? null;

  // Duplicate guard: the same bytes for the same pool are dropped before they
  // ever hit the queue, so a tech re-uploading "just in case" is a no-op.
  const contentHash = opts.contentHash ?? (await sha256Hex(file));
  const scopeId = opts.locationId ?? opts.uploadedBy;
  if (contentHash && scopeId) {
    const queued = await readQueue();
    const inQueue = queued.some(
      (i) => i.contentHash === contentHash && (i.opts.locationId ?? i.opts.uploadedBy) === scopeId,
    );
    if (inQueue || (await findDuplicatePhoto(contentHash, scopeId))) {
      throw new DuplicatePhotoError();
    }
  }

  let blob: Blob = file;
  if (!isVideo) {
    try { blob = await compressImage(file, { maxEdge: 1600, quality: 0.75 }); } catch { /* keep original */ }
    try {
      blob = await injectExif(blob, { lat: geo?.lat ?? null, lng: geo?.lng ?? null, takenAt: capturedAt });
    } catch { /* best effort */ }
  }

  const ext = isVideo ? "mp4" : "jpg";
  const localPath = `${DIR}/${id}.${ext}`;
  await ensureDir();
  await Filesystem.writeFile({
    path: localPath,
    directory: Directory.Data,
    data: await blobToBase64(blob),
  });

  const folder = opts.locationId ?? opts.uploadedBy;
  if (!folder) throw new Error("Sign in required to upload photos.");
  // Same guard as a missing uploader: without the tenant there is no path the
  // storage fence would accept, so refuse the capture instead of queueing bytes
  // that could never ship.
  if (!opts.companyId) throw new Error("Sign in required to upload photos.");

  const item: NativeQueueItem = {
    id,
    localPath,
    storagePath: tenantPath(opts.companyId, BUCKET, folder, `${id}.${ext}`),
    mimeType: isVideo ? (file.type || "video/mp4") : "image/jpeg",
    mediaType: isVideo ? "video" : "photo",
    opts: { ...opts, geo },
    capturedAt,
    enqueuedAt: Date.now(),
    lat: geo?.lat ?? null,
    lng: geo?.lng ?? null,
    status: "pending",
    attempts: 0,
    contentHash,
    nextAttemptAt: 0,
  };

  await mutate((items) => [...items, item]);
  void flushNativeQueue();
  return item;
}

/* ------------------------------------------------------------------ */
/* Staging — durable at shutter press, before the assign dialog        */
/* ------------------------------------------------------------------ */

function base64ToBlobLocal(base64: string, mime: string): Blob {
  const chars = atob(base64);
  const bytes = new Uint8Array(chars.length);
  for (let i = 0; i < chars.length; i++) bytes[i] = chars.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

async function readStage(): Promise<StagedCapture[]> {
  try {
    const { value } = await Preferences.get({ key: STAGE_KEY });
    const parsed = value ? JSON.parse(value) : [];
    return Array.isArray(parsed) ? (parsed as StagedCapture[]) : [];
  } catch {
    return [];
  }
}

async function writeStage(items: StagedCapture[]) {
  await Preferences.set({ key: STAGE_KEY, value: JSON.stringify(items) });
}

/**
 * Copy a freshly captured photo out of the OS camera cache (which is
 * purgeable) into app storage and record it. Returns immediately — nothing
 * touches the network here.
 */
export async function stageNativeCapture(src: {
  /** Native file URI from CameraResultType.Uri (preferred). */
  uri?: string;
  /** Fallback for platforms/paths that only give us bytes. */
  blob?: Blob;
  mimeType?: string;
}): Promise<StagedCapture> {
  await ensureDir();
  const id = crypto.randomUUID();
  const mimeType = src.mimeType || "image/jpeg";
  const ext = mimeType.startsWith("video/") ? "mp4" : "jpg";
  const localPath = `${DIR}/staged-${id}.${ext}`;
  let capturedAt = new Date().toISOString();

  if (src.uri) {
    const { uri: dest } = await Filesystem.getUri({ path: localPath, directory: Directory.Data });
    await Filesystem.copy({ from: src.uri, to: dest });
    // Prefer the file's own mtime (real shutter time) over "now".
    try {
      const st = await Filesystem.stat({ path: localPath, directory: Directory.Data });
      if (st.mtime) capturedAt = new Date(st.mtime).toISOString();
    } catch { /* keep now() */ }
  } else if (src.blob) {
    await Filesystem.writeFile({
      path: localPath,
      directory: Directory.Data,
      data: await blobToBase64(src.blob),
    });
    if (src.blob instanceof File && src.blob.lastModified) {
      capturedAt = new Date(src.blob.lastModified).toISOString();
    }
  } else {
    throw new Error("stageNativeCapture needs a uri or a blob");
  }

  const staged: StagedCapture = { id, localPath, mimeType, capturedAt, createdAt: Date.now() };
  await writeStage([...(await readStage()), staged]);
  return staged;
}

async function stagedToBlob(staged: StagedCapture): Promise<Blob> {
  const res = await Filesystem.readFile({ path: staged.localPath, directory: Directory.Data });
  return base64ToBlobLocal(String(res.data), staged.mimeType);
}

/** Move a staged capture into the upload queue once metadata is known. */
export async function finalizeStagedCapture(
  staged: StagedCapture,
  opts: UploadLocationPhotoOpts,
): Promise<NativeQueueItem> {
  const blob = await stagedToBlob(staged);
  const item = await enqueueBlob(blob, opts, staged.capturedAt, staged.id);
  await deleteLocal(staged.localPath);
  await writeStage((await readStage()).filter((s) => s.id !== staged.id));
  return item;
}

export async function discardStagedCapture(id: string) {
  const list = await readStage();
  const s = list.find((x) => x.id === id);
  if (s) await deleteLocal(s.localPath);
  await writeStage(list.filter((x) => x.id !== id));
}

/**
 * The tenant stamped on the access token by `custom_access_token_hook` — the
 * same claim `auth_company_id()` reads inside every RLS policy. Read from the
 * live session (never a module global) because this rescue path runs at launch,
 * outside React, where there is no `useAuth()` to ask.
 */
function companyIdFromSession(session: Session | null | undefined): string | null {
  const meta = session?.user?.app_metadata as Record<string, unknown> | undefined;
  const id = meta?.company_id;
  return typeof id === "string" && id.length > 0 ? id : null;
}

/**
 * Anything still staged at launch means the app died between the shutter and
 * the assign dialog. Rather than lose the photo, queue it as unassigned — the
 * tech can tag it to a pool later from the Photos feed.
 */
async function adoptOrphanStaged() {
  const list = await readStage();
  if (list.length === 0) return;
  const { data: sess, error: sessError } = await supabase.auth.getSession();
  if (sessError) console.error("Couldn't read session", sessError);
  const uid = sess.session?.user?.id ?? null;
  // The tenant comes off the same session that will authorize the upload — the
  // value RLS reads. Missing means the token predates provisioning; the
  // captures stay staged and a later launch adopts them.
  const companyId = companyIdFromSession(sess.session);
  if (!uid || !companyId) return;
  for (const staged of list) {
    try {
      await finalizeStagedCapture(staged, { locationId: null, uploadedBy: uid, companyId, geo: null });
    } catch (err) {
      console.error("Failed to adopt staged photo:", err);
    }
  }
}

/* ------------------------------------------------------------------ */
/* Cleanup helpers                                                     */
/* ------------------------------------------------------------------ */

async function deleteLocal(path: string) {
  try { await Filesystem.deleteFile({ path, directory: Directory.Data }); } catch { /* already gone */ }
}

export async function discardNativeQueueItem(id: string) {
  const items = await readQueue();
  const item = items.find((i) => i.id === id);
  if (item) await deleteLocal(item.localPath);
  await mutate((list) => list.filter((i) => i.id !== id));
}

export async function retryNativeQueueItem(id: string) {
  await mutate((list) =>
    list.map((i) => (i.id === id ? { ...i, status: "pending" as const, attempts: 0, nextAttemptAt: 0, lastError: undefined } : i)),
  );
  void flushNativeQueue();
}

/* ------------------------------------------------------------------ */
/* Database row                                                        */
/* ------------------------------------------------------------------ */

async function writeRow(item: NativeQueueItem): Promise<boolean> {
  // Same target as uploadLocationPhoto: the real visit_photos table, because
  // the location_photos compat view neither exposes body_of_water_id nor
  // supports the ON CONFLICT this replay-safe upsert needs.
  //
  // There is a residual risk the marker below does not paper over: the id is
  // client-generated and the upsert is replay-safe, so if the user trashes a
  // photo while its upload is still queued, a later retry resurrects the row.
  // The fix for that belongs in the queue's own logic -- it should drop items
  // whose row has been deleted before replaying them -- not in this statement,
  // which has no way to express the condition.
  /* soft-delete-ok: PostgREST cannot attach a filter to an upsert, so there is no fence to add here */
  const { error } = await supabase.from("visit_photos").upsert(
    {
      id: item.id,
      property_id: item.opts.locationId as string,
      storage_path: `${BUCKET}/${item.storagePath}`,
      taken_by: item.opts.uploadedBy,
      phase: normalizePhotoPhase(item.opts.category),
      caption: item.opts.caption ?? null,
      visit_id: item.opts.visitId ?? null,
      job_id: item.opts.jobId ?? null,
      // Items queued before this field existed carry no workOrderId and write
      // null, which is what every photo got until then.
      work_order_id: item.opts.workOrderId ?? null,
      body_of_water_id: item.opts.waterBodyId ?? null,
      lat: item.lat,
      lng: item.lng,
      taken_at: item.capturedAt,
      media_type: item.mediaType,
    },
    { onConflict: "id" },
  );
  if (error) {
    // A unique violation means the identical photo is already recorded. Treat
    // the queue item as done and drop the redundant storage object.
    if (isDuplicatePhotoError(error)) {
      try { await supabase.storage.from(BUCKET).remove([item.storagePath]); } catch { /* best effort */ }
      return true;
    }
    console.error("visit_photos upsert failed:", error);
    return false;
  }
  return true;
}

/**
 * Launch / resume reconciliation.
 *
 * A photo whose bytes reached the bucket while backgrounded without delivering
 * the JS completion event (or after an app kill / event loss) would otherwise
 * sit in the queue re-uploading forever. Ask storage directly: if the object
 * is already there, flip `storageDone` so the next flush writes only the
 * missing database row.
 */
export async function reconcileQueueWithStorage(): Promise<void> {
  if (typeof supabase.storage?.from !== "function") return;
  const items = (await readQueue()).filter((i) => !i.storageDone && i.status !== "uploading");
  if (items.length === 0) return;
  const confirmed: string[] = [];
  for (const item of items) {
    const slash = item.storagePath.lastIndexOf("/");
    if (slash <= 0) continue;
    const folder = item.storagePath.slice(0, slash);
    const name = item.storagePath.slice(slash + 1);
    try {
      const { data, error } = await supabase.storage
        .from(BUCKET)
        .list(folder, { search: name, limit: 1 });
      if (error) continue;
      if (data?.some((o) => o.name === name)) confirmed.push(item.id);
    } catch {
      /* offline — try again on next launch/resume */
    }
  }
  if (confirmed.length === 0) return;
  await mutate((list) =>
    list.map((i) =>
      confirmed.includes(i.id)
        ? { ...i, storageDone: true, status: "pending" as const, nextAttemptAt: 0, attempts: 0 }
        : i,
    ),
  );
}

/* ------------------------------------------------------------------ */
/* Flush                                                               */
/* ------------------------------------------------------------------ */

let flushing = false;

function backoff(attempts: number) {
  return Math.min(BASE_BACKOFF_MS * Math.pow(2, Math.max(0, attempts - 1)), MAX_BACKOFF_MS);
}

export async function flushNativeQueue(): Promise<void> {
  if (flushing || !isNativeQueueAvailable()) return;
  // Connectivity-aware scheduling: hold the queue on metered data or low
  // battery. Nothing is dropped — the resume hook re-runs this flush the
  // moment conditions improve.
  //
  // Being offline is deliberately NOT a reason to hold: we still hand the
  // transfer to the OS (background URLSession / WorkManager) so it resumes on
  // its own the moment the truck hits signal, even with the app force-quit.
  const conditions = await canUploadNow();
  if (!conditions.allowed && conditions.reason !== "offline") return;
  const offline = !conditions.online;

  flushing = true;
  try {
    const now = Date.now();

    // Anything "uploading" for over 30 minutes means the app was killed
    // mid-transfer and the event never came back — put it back in line.
    await mutate((items) =>
      items.map((i) =>
        i.status === "uploading" && i.startedAt && now - i.startedAt > STUCK_MS
          ? { ...i, status: "pending" as const, startedAt: undefined, uploadId: undefined }
          : i,
      ),
    );

    // Mint a fresh JWT at flush time: a photo queued at 8am and sent at 2pm
    // needs a 2pm token. If the cached token is expired/expiring soon and we're
    // online, proactively refresh before handing off to the OS uploader.
    const { data: initialSess, error: sessError } = await supabase.auth.getSession();
    if (sessError) console.error("Couldn't read session", sessError);
    let sess = initialSess;
    const expiresAtMs = (sess.session?.expires_at ?? 0) * 1000;
    if (
      !offline &&
      sess.session &&
      expiresAtMs > 0 &&
      expiresAtMs - Date.now() < 60_000 &&
      typeof supabase.auth.refreshSession === "function"
    ) {
      try {
        const { data: refreshed, error: refreshError } = await supabase.auth.refreshSession();
        if (!refreshError && refreshed?.session) {
          sess = { session: refreshed.session };
        }
      } catch {
        /* fall back to existing session */
      }
    }
    const token = sess.session?.access_token;
    if (!token) return;

    const items = await readQueue();
    const inFlight = items.filter((i) => i.status === "uploading").length;
    const slots = Math.max(0, MAX_CONCURRENT - inFlight);
    if (slots === 0) return;

    const ready = items
      .filter((i) => i.status !== "uploading" && i.nextAttemptAt <= now && i.attempts < MAX_ATTEMPTS)
      .sort((a, b) => a.capturedAt.localeCompare(b.capturedAt))
      .slice(0, slots);

    for (const item of ready) {
      try {
        // Bytes already in the bucket — only the row write is missing. Replay
        // just the row so a rejected insert never re-uploads the file.
        if (item.storageDone) {
          const rowOk = await writeRow(item);
          if (rowOk) {
            await deleteLocal(item.localPath);
            await mutate((list) => list.filter((i) => i.id !== item.id));
          } else {
            const attempts = item.attempts + 1;
            const dead = attempts >= MAX_ATTEMPTS;
            await mutate((list) =>
              list.map((i) =>
                i.id === item.id
                  ? {
                      ...i,
                      status: "error" as const,
                      attempts,
                      nextAttemptAt: Date.now() + backoff(attempts),
                      lastError: dead
                        ? "Photo saved to storage but its record failed after repeated attempts"
                        : "Saved to storage, saving details…",
                    }
                  : i,
              ),
            );
          }
          continue;
        }
        const { uri } = await Filesystem.getUri({ path: item.localPath, directory: Directory.Data });
        const { id: uploadId } = await Uploader.startUpload({
          filePath: uri,
          serverUrl: `${SUPABASE_URL}/storage/v1/object/${BUCKET}/${item.storagePath}`,
          method: "POST",
          uploadType: "binary",
          mimeType: item.mimeType,
          maxRetries: 0,
          headers: {
            Authorization: `Bearer ${token}`,
            apikey: SUPABASE_ANON_KEY,
            "Content-Type": item.mimeType,
            "x-upsert": "true",
          },
        });
        await mutate((list) =>
          list.map((i) =>
            i.id === item.id
              ? { ...i, status: "uploading" as const, uploadId, startedAt: Date.now(), progress: 0 }
              : i,
          ),
        );
      } catch (err: any) {
        // Handing off while offline can legitimately fail on some platforms —
        // don't burn a retry attempt for that.
        const attempts = offline ? item.attempts : item.attempts + 1;
        await mutate((list) =>
          list.map((i) =>
            i.id === item.id
              ? {
                  ...i,
                  status: "error" as const,
                  attempts,
                  nextAttemptAt: Date.now() + (offline ? BASE_BACKOFF_MS : backoff(attempts)),
                  lastError: String(err?.message || err),
                }
              : i,
          ),
        );
      }
    }
  } finally {
    flushing = false;
  }
}

/* ------------------------------------------------------------------ */
/* Events                                                              */
/* ------------------------------------------------------------------ */

async function handleEvent(event: any) {
  const items = await readQueue();
  const item = items.find((i) => i.uploadId === event.id);
  if (!item) {
    // Nothing left to reconcile (already completed on a previous launch).
    if (event.eventId) { try { await Uploader.acknowledgeEvent({ eventId: event.eventId }); } catch { /* ignore */ } }
    return;
  }

  if (event.name === "uploading") {
    const percent = event.payload?.percent ?? 0;
    await mutate((list) => list.map((i) => (i.id === item.id ? { ...i, progress: percent } : i)));
    return;
  }

  const statusCode = event.payload?.statusCode ?? 0;
  const ok = event.name === "completed" && statusCode >= 200 && statusCode < 300;

  if (!ok) {
    // An expired token is not a real failure: re-mint and retry immediately,
    // once, before falling back to exponential backoff.
    const authFail = (statusCode === 401 || statusCode === 403) && !item.authRetried;
    const attempts = authFail ? item.attempts : item.attempts + 1;
    await mutate((list) =>
      list.map((i) =>
        i.id === item.id
          ? {
              ...i,
              status: (authFail ? "pending" : "error") as "pending" | "error",
              attempts,
              authRetried: item.authRetried || authFail,
              uploadId: undefined,
              startedAt: undefined,
              nextAttemptAt: authFail ? 0 : Date.now() + backoff(attempts),
              lastError: event.payload?.error || `Upload failed (HTTP ${statusCode || "?"})`,
            }
          : i,
      ),
    );
    if (event.eventId) { try { await Uploader.acknowledgeEvent({ eventId: event.eventId }); } catch { /* ignore */ } }
    if (authFail && typeof supabase.auth.refreshSession === "function") {
      try {
        const { error: refreshErr } = await supabase.auth.refreshSession();
        if (refreshErr) console.error("Session refresh failed:", refreshErr);
      } catch {
        /* ignore */
      }
    }
    void flushNativeQueue();
    return;
  }

  // 2xx: write the row first. If it fails we deliberately do NOT acknowledge,
  // so the plugin replays this event on the next launch and we try again.
  // Also record storageDone so flush retries only the row write without
  // re-uploading the bytes.
  const rowOk = await writeRow(item);
  if (!rowOk) {
    const attempts = (item.attempts ?? 0) + 1;
    const dead = attempts >= MAX_ATTEMPTS;
    await mutate((list) =>
      list.map((i) =>
        i.id === item.id
          ? {
              ...i,
              attempts,
              storageDone: true,
              uploadId: undefined,
              startedAt: undefined,
              status: "error" as const,
              nextAttemptAt: Date.now() + backoff(attempts),
              lastError: dead
                ? "Photo saved to storage but its record failed after repeated attempts"
                : "Saved to storage, saving details…",
            }
          : i,
      ),
    );
    return;
  }

  await deleteLocal(item.localPath);
  await mutate((list) => list.filter((i) => i.id !== item.id));
  if (event.eventId) { try { await Uploader.acknowledgeEvent({ eventId: event.eventId }); } catch { /* ignore */ } }
  void flushNativeQueue();
}

let initialized = false;

export async function initNativePhotoQueue(): Promise<void> {
  if (initialized || !isNativeQueueAvailable()) return;
  initialized = true;

  await ensureDir();

  startUploadConditionsWatch();
  onUploadsResumable(() => { void flushNativeQueue(); });

  // Rescue photos captured but never assigned before the app died.
  try { await adoptOrphanStaged(); } catch { /* best effort */ }

  // Recover photos whose OS background upload succeeded without delivering the
  // JS completion event.
  try { await reconcileQueueWithStorage(); } catch { /* best effort */ }

  // Register the upload listener FIRST: the plugin replays completed/failed
  // events that landed while the app was closed, and that replay is how a
  // photo that uploaded at 2pm gets its database row at 4pm.
  try {
    await Uploader.addListener("events", (event) => { void handleEvent(event); });
  } catch (err) {
    console.error("Uploader listener failed:", err);
  }

  try {
    await Network.addListener("networkStatusChange", (s) => {
      if (!s.connected) return;
      // Signal just returned: clear backoff timers & one-shot auth flags on
      // waiting error items so dead-zone photos drain immediately.
      void mutate((list) =>
        list.map((i) =>
          i.status === "error" && i.attempts < MAX_ATTEMPTS
            ? { ...i, status: "pending" as const, nextAttemptAt: 0, authRetried: false }
            : i,
        ),
      ).then(() => { void flushNativeQueue(); });
    });
  } catch { /* ignore */ }

  try {
    const { App } = await import("@capacitor/app");
    await App.addListener("appStateChange", ({ isActive }) => {
      if (isActive) void reconcileQueueWithStorage().then(() => flushNativeQueue());
    });
    await App.addListener("resume", () => {
      void reconcileQueueWithStorage().then(() => flushNativeQueue());
    });
  } catch { /* ignore */ }

  setInterval(() => { void flushNativeQueue(); }, 30_000);
  void flushNativeQueue();
}

// Keep the import used on platforms where Encoding is tree-shaken away.
void Encoding;