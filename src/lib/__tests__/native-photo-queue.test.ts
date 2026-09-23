/**
 * State-machine tests for the native background photo queue.
 *
 * These cover the failure modes that are invisible in the UI: a photo that
 * enqueues but never hands off, a retry storm, a 2xx whose database row never
 * lands, a force-quit mid-transfer, and a reconnect that should drain the
 * queue.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

/* ------------------------------------------------------------------ */
/* Mocks                                                               */
/* ------------------------------------------------------------------ */

const h = vi.hoisted(() => {
  const prefs = new Map<string, string>();
  const files = new Map<string, string>();
  const state = {
    uploads: [] as any[],
    startUploadImpl: null as null | ((o: any) => any),
    acknowledged: [] as string[],
    upserts: [] as any[],
    upsertError: null as any,
    token: "jwt-token" as string | null,
    conditions: { allowed: true, online: true, reason: null as string | null },
    resumeCbs: [] as (() => void)[],
    networkCbs: [] as ((s: { connected: boolean }) => void)[],
    uploaderCbs: [] as ((e: any) => void)[],
  };
  return { prefs, files, state };
});

vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: () => "ios", isPluginAvailable: () => true },
}));

vi.mock("@capacitor/preferences", () => ({
  Preferences: {
    get: async ({ key }: any) => ({ value: h.prefs.get(key) ?? null }),
    set: async ({ key, value }: any) => { h.prefs.set(key, value); },
    remove: async ({ key }: any) => { h.prefs.delete(key); },
  },
}));

vi.mock("@capacitor/filesystem", () => ({
  Directory: { Data: "DATA" },
  Encoding: { UTF8: "utf8" },
  Filesystem: {
    mkdir: async () => undefined,
    writeFile: async ({ path, data }: any) => { h.files.set(path, data); },
    readFile: async ({ path }: any) => {
      if (!h.files.has(path)) throw new Error("ENOENT");
      return { data: h.files.get(path) };
    },
    deleteFile: async ({ path }: any) => { h.files.delete(path); },
    getUri: async ({ path }: any) => ({ uri: `file:///data/${path}` }),
    copy: async ({ to }: any) => {
      h.files.set(String(to).replace("file:///data/", ""), btoa("copied"));
    },
    stat: async () => ({ mtime: 1_700_000_000_000 }),
  },
}));

vi.mock("@capacitor/network", () => ({
  Network: {
    getStatus: async () => ({ connected: h.state.conditions.online, connectionType: "wifi" }),
    addListener: async (_e: string, cb: any) => { h.state.networkCbs.push(cb); return { remove: () => {} }; },
  },
}));

vi.mock("@capgo/capacitor-uploader", () => ({
  Uploader: {
    startUpload: async (o: any) => {
      if (h.state.startUploadImpl) return h.state.startUploadImpl(o);
      h.state.uploads.push(o);
      return { id: `up-${h.state.uploads.length}` };
    },
    acknowledgeEvent: async ({ eventId }: any) => { h.state.acknowledged.push(eventId); },
    addListener: async (_e: string, cb: any) => { h.state.uploaderCbs.push(cb); return { remove: () => {} }; },
  },
}));

vi.mock("@/lib/upload-conditions", () => ({
  canUploadNow: async () => ({ ...h.state.conditions }),
  onUploadsResumable: (fn: () => void) => { h.state.resumeCbs.push(fn); return () => {}; },
  startUploadConditionsWatch: () => {},
}));

vi.mock("@/lib/image-compress", () => ({ compressImage: async (b: Blob) => b }));
vi.mock("@/lib/exif", () => ({ injectExif: async (b: Blob) => b }));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getSession: async () => ({
        data: {
          session: h.state.token
            // app_metadata.company_id is the tenant claim the storage fence reads.
            ? { access_token: h.state.token, user: { id: "user-1", app_metadata: { company_id: "co-1" } } }
            : null,
        },
      }),
    },
    from: () => ({
      upsert: async (row: any) => {
        h.state.upserts.push(row);
        return { error: h.state.upsertError };
      },
    }),
  },
}));

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

type Q = typeof import("@/lib/native-photo-queue");

async function loadQueue(): Promise<Q> {
  vi.resetModules();
  return import("@/lib/native-photo-queue");
}

function photo(name = "a.jpg") {
  return new File([new Uint8Array([1, 2, 3])], name, { type: "image/jpeg", lastModified: 1_700_000_000_000 });
}

const OPTS = { locationId: "loc-1", uploadedBy: "user-1", companyId: "co-1", geo: { lat: 26.3, lng: -80.1 } } as any;

async function tick(n = 4) {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
}

/**
 * Enqueue without letting the automatic post-enqueue flush race the test:
 * hold conditions closed, let the auto-flush no-op, then reopen them.
 */
async function enqueueQuiet(q: Q, name = "a.jpg", opts: any = OPTS) {
  const prev = h.state.conditions;
  h.state.conditions = { allowed: false, online: true, reason: "metered" };
  const item = await q.enqueueNativePhoto(photo(name), opts);
  await tick();
  h.state.conditions = prev;
  return item;
}

/** Drive the uploader event listener registered by init. */
async function emit(event: any) {
  for (const cb of h.state.uploaderCbs) await cb(event);
  // The plugin listener is fire-and-forget; let the handler settle.
  await tick();
}

beforeEach(() => {
  h.prefs.clear();
  h.files.clear();
  Object.assign(h.state, {
    uploads: [],
    startUploadImpl: null,
    acknowledged: [],
    upserts: [],
    upsertError: null,
    token: "jwt-token",
    conditions: { allowed: true, online: true, reason: null },
    resumeCbs: [],
    networkCbs: [],
    uploaderCbs: [],
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

/* ------------------------------------------------------------------ */
/* Enqueue                                                             */
/* ------------------------------------------------------------------ */

describe("enqueue", () => {
  it("persists bytes to disk and metadata to preferences before returning", async () => {
    const q = await loadQueue();
    const item = await q.enqueueNativePhoto(photo(), OPTS);

    expect(item.status).toBe("pending");
    expect(item.attempts).toBe(0);
    expect(h.files.has(item.localPath)).toBe(true);

    const list = await q.listNativeQueue();
    expect(list.map((i) => i.id)).toEqual([item.id]);
    // Tenant first: storage RLS rejects anything not under the company folder.
    expect(list[0].storagePath).toBe(`co-1/loc-1/${item.id}.jpg`);
  });

  it("freezes the tenant onto the queued item so a later replay stays fenced", async () => {
    const q = await loadQueue();
    const item = await enqueueQuiet(q);

    // Reload the module — the drain that ships this photo may happen in a
    // different session entirely, with no auth state in memory.
    const relaunch = await loadQueue();
    const [queued] = await relaunch.listNativeQueue();
    expect(queued.storagePath.startsWith("co-1/")).toBe(true);
    expect(queued.opts.companyId).toBe("co-1");

    h.state.conditions = { allowed: true, online: true, reason: null };
    await relaunch.flushNativeQueue();
    expect(h.state.uploads[0].serverUrl).toContain(`location-photos/co-1/loc-1/${item.id}.jpg`);
  });

  it("refuses a capture with no tenant rather than queueing bytes that can never ship", async () => {
    const q = await loadQueue();
    await expect(
      q.enqueueNativePhoto(photo(), { locationId: "loc-1", uploadedBy: "user-1", companyId: "" }),
    ).rejects.toThrow(/sign in/i);
    expect(await q.countNativeQueue()).toBe(0);
  });

  it("carries geo + captured time onto the queued item", async () => {
    const q = await loadQueue();
    const item = await q.enqueueNativePhoto(photo(), OPTS);
    expect(item.lat).toBe(26.3);
    expect(item.lng).toBe(-80.1);
    expect(item.capturedAt).toBe(new Date(1_700_000_000_000).toISOString());
  });

  it("refuses to queue a photo with no owner and no location", async () => {
    const q = await loadQueue();
    await expect(
      q.enqueueNativePhoto(photo(), { locationId: null, uploadedBy: null, companyId: "co-1" }),
    ).rejects.toThrow(/sign in/i);
    expect(await q.countNativeQueue()).toBe(0);
  });

  it("keeps every capture distinct — rapid shutter presses never collapse", async () => {
    const q = await loadQueue();
    const a = await q.enqueueNativePhoto(photo("1.jpg"), OPTS);
    const b = await q.enqueueNativePhoto(photo("2.jpg"), OPTS);
    expect(a.id).not.toBe(b.id);
    expect(await q.countNativeQueue()).toBe(2);
  });
});

/* ------------------------------------------------------------------ */
/* Flush / handoff                                                     */
/* ------------------------------------------------------------------ */

describe("flush", () => {
  it("hands the transfer to the OS uploader and marks the item uploading", async () => {
    const q = await loadQueue();
    const item = await enqueueQuiet(q);
    await q.flushNativeQueue();

    expect(h.state.uploads).toHaveLength(1);
    expect(h.state.uploads[0].serverUrl).toContain(`location-photos/${item.storagePath}`);
    expect(h.state.uploads[0].headers.Authorization).toBe("Bearer jwt-token");

    const [queued] = await q.listNativeQueue();
    expect(queued.status).toBe("uploading");
    expect(queued.uploadId).toBeTruthy();
  });

  it("never exceeds two concurrent transfers", async () => {
    const q = await loadQueue();
    for (let i = 0; i < 5; i++) await enqueueQuiet(q, `${i}.jpg`);
    await q.flushNativeQueue();

    expect(h.state.uploads).toHaveLength(2);
    const list = await q.listNativeQueue();
    expect(list.filter((i) => i.status === "uploading")).toHaveLength(2);
    expect(list.filter((i) => i.status === "pending")).toHaveLength(3);
  });

  it("holds everything when conditions disallow uploads for a non-offline reason", async () => {
    const q = await loadQueue();
    await enqueueQuiet(q);
    h.state.conditions = { allowed: false, online: true, reason: "metered" };
    await q.flushNativeQueue();

    expect(h.state.uploads).toHaveLength(0);
    expect((await q.listNativeQueue())[0].status).toBe("pending");
  });

  it("still hands off while offline so the OS can resume on signal", async () => {
    const q = await loadQueue();
    await enqueueQuiet(q);
    h.state.conditions = { allowed: false, online: false, reason: "offline" };
    await q.flushNativeQueue();

    expect(h.state.uploads).toHaveLength(1);
  });

  it("does not burn a retry attempt when the offline handoff itself fails", async () => {
    const q = await loadQueue();
    await enqueueQuiet(q);
    h.state.conditions = { allowed: false, online: false, reason: "offline" };
    h.state.startUploadImpl = () => { throw new Error("no route to host"); };
    await q.flushNativeQueue();

    const [item] = await q.listNativeQueue();
    expect(item.status).toBe("error");
    expect(item.attempts).toBe(0);
    expect(item.nextAttemptAt).toBeGreaterThan(Date.now());
  });

  it("backs off exponentially when an online handoff fails", async () => {
    const q = await loadQueue();
    await enqueueQuiet(q);
    h.state.startUploadImpl = () => { throw new Error("boom"); };

    await q.flushNativeQueue();
    const first = (await q.listNativeQueue())[0];
    expect(first.attempts).toBe(1);
    expect(first.lastError).toContain("boom");
    const firstDelay = first.nextAttemptAt - Date.now();
    expect(firstDelay).toBeGreaterThan(0);

    // Clear the backoff window and fail again — the wait must grow.
    h.prefs.set("ppp_photo_queue_v1", JSON.stringify([{ ...first, nextAttemptAt: 0 }]));
    await q.flushNativeQueue();
    const second = (await q.listNativeQueue())[0];
    expect(second.attempts).toBe(2);
    expect(second.nextAttemptAt - Date.now()).toBeGreaterThan(firstDelay);
  });

  it("skips items whose backoff window has not elapsed", async () => {
    const q = await loadQueue();
    await enqueueQuiet(q);
    h.state.startUploadImpl = () => { throw new Error("boom"); };
    await q.flushNativeQueue();

    h.state.startUploadImpl = null;
    await q.flushNativeQueue();
    expect(h.state.uploads).toHaveLength(0);
  });

  it("gives up handing off after the attempt ceiling", async () => {
    const q = await loadQueue();
    const item = await enqueueQuiet(q);
    h.prefs.set(
      "ppp_photo_queue_v1",
      JSON.stringify([{ ...item, status: "error", attempts: 10, nextAttemptAt: 0 }]),
    );
    await q.flushNativeQueue();

    expect(h.state.uploads).toHaveLength(0);
    // Still retained on disk so the tech can retry or discard by hand.
    expect(await q.countNativeQueue()).toBe(1);
  });

  it("requeues a transfer left uploading by a force-quit", async () => {
    const q = await loadQueue();
    const item = await enqueueQuiet(q);
    h.prefs.set(
      "ppp_photo_queue_v1",
      JSON.stringify([
        { ...item, status: "uploading", uploadId: "up-dead", startedAt: Date.now() - 31 * 60 * 1000 },
      ]),
    );
    await q.flushNativeQueue();

    expect(h.state.uploads).toHaveLength(1);
    expect((await q.listNativeQueue())[0].status).toBe("uploading");
  });

  it("waits for a session rather than uploading anonymously", async () => {
    const q = await loadQueue();
    await enqueueQuiet(q);
    h.state.token = null;
    await q.flushNativeQueue();

    expect(h.state.uploads).toHaveLength(0);
    expect((await q.listNativeQueue())[0].status).toBe("pending");
  });
});

/* ------------------------------------------------------------------ */
/* Upload events                                                       */
/* ------------------------------------------------------------------ */

describe("upload events", () => {
  async function initWithOneUploading() {
    const q = await loadQueue();
    await q.initNativePhotoQueue();
    const item = await enqueueQuiet(q);
    await q.flushNativeQueue();
    await tick();
    const [queued] = await q.listNativeQueue();
    return { q, item, uploadId: queued.uploadId! };
  }

  it("tracks progress without completing the item", async () => {
    const { q, uploadId } = await initWithOneUploading();
    await emit({ name: "uploading", id: uploadId, payload: { percent: 42 } });

    const [item] = await q.listNativeQueue();
    expect(item.progress).toBe(42);
    expect(item.status).toBe("uploading");
  });

  it("writes the database row and clears the item on 2xx", async () => {
    const { q, item, uploadId } = await initWithOneUploading();
    await emit({ name: "completed", id: uploadId, eventId: "e1", payload: { statusCode: 200 } });

    expect(h.state.upserts).toHaveLength(1);
    expect(h.state.upserts[0].id).toBe(item.id);
    // The queue writes the REAL table (visit_photos), not the location_photos
    // compat view, so the column is storage_path — photo_url is only the view's
    // alias for it.
    expect(h.state.upserts[0].storage_path).toBe(`location-photos/${item.storagePath}`);
    expect(h.state.upserts[0].taken_at).toBe(item.capturedAt);
    // Not taken on a work order, so the row says so rather than leaving the
    // column to whatever a retried upsert last wrote.
    expect(h.state.upserts[0].work_order_id).toBeNull();
    expect(await q.countNativeQueue()).toBe(0);
    expect(h.files.has(item.localPath)).toBe(false);
    expect(h.state.acknowledged).toContain("e1");
  });

  it("records the work order a queued photo was taken on", async () => {
    // A photo from a work order's Photos card used to be written with no work
    // order at all, so that card (which reads by work order) could never show it.
    const q = await loadQueue();
    await q.initNativePhotoQueue();
    await enqueueQuiet(q, "a.jpg", { ...OPTS, workOrderId: "wo-1" });
    await q.flushNativeQueue();
    await tick();
    const [queued] = await q.listNativeQueue();
    await emit({ name: "completed", id: queued.uploadId!, eventId: "e1", payload: { statusCode: 200 } });

    expect(h.state.upserts).toHaveLength(1);
    expect(h.state.upserts[0].work_order_id).toBe("wo-1");
  });

  it("keeps the item and leaves the event unacknowledged when the row write fails", async () => {
    const { q, item, uploadId } = await initWithOneUploading();
    h.state.upsertError = { message: "network" };
    await emit({ name: "completed", id: uploadId, eventId: "e1", payload: { statusCode: 200 } });

    expect(await q.countNativeQueue()).toBe(1);
    expect(h.files.has(item.localPath)).toBe(true);
    expect(h.state.acknowledged).not.toContain("e1");
    expect((await q.listNativeQueue())[0].status).toBe("error");
  });

  it("re-mints the token once on 401 without spending an attempt", async () => {
    const { q, uploadId } = await initWithOneUploading();
    await emit({ name: "completed", id: uploadId, eventId: "e1", payload: { statusCode: 401 } });

    const [item] = await q.listNativeQueue();
    expect(item.status).not.toBe("error");
    expect(item.attempts).toBe(0);
    expect(item.authRetried).toBe(true);
  });

  it("treats a second auth failure as a real error with backoff", async () => {
    const { q, uploadId } = await initWithOneUploading();
    await emit({ name: "completed", id: uploadId, eventId: "e1", payload: { statusCode: 401 } });
    const retried = (await q.listNativeQueue())[0];
    await emit({ name: "completed", id: retried.uploadId ?? uploadId, eventId: "e2", payload: { statusCode: 401 } });

    const [item] = await q.listNativeQueue();
    expect(item.attempts).toBe(1);
    expect(item.status).toBe("error");
  });

  it("marks a 5xx as an error, retains the bytes, and schedules a retry", async () => {
    const { q, item, uploadId } = await initWithOneUploading();
    await emit({ name: "completed", id: uploadId, eventId: "e1", payload: { statusCode: 500 } });

    const [queued] = await q.listNativeQueue();
    expect(queued.status).toBe("error");
    expect(queued.attempts).toBe(1);
    expect(queued.nextAttemptAt).toBeGreaterThan(Date.now());
    expect(h.files.has(item.localPath)).toBe(true);
    expect(h.state.upserts).toHaveLength(0);
  });

  it("acknowledges replayed events for photos already completed on a past launch", async () => {
    const q = await loadQueue();
    await q.initNativePhotoQueue();
    await emit({ name: "completed", id: "unknown-upload", eventId: "ghost", payload: { statusCode: 200 } });

    expect(h.state.acknowledged).toContain("ghost");
    expect(h.state.upserts).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------ */
/* Reconnect                                                           */
/* ------------------------------------------------------------------ */

describe("reconnect", () => {
  it("drains the queue when the network comes back", async () => {
    const q = await loadQueue();
    await q.initNativePhotoQueue();

    h.state.conditions = { allowed: false, online: true, reason: "metered" };
    await q.enqueueNativePhoto(photo(), OPTS);
    await q.flushNativeQueue();
    expect(h.state.uploads).toHaveLength(0);

    h.state.conditions = { allowed: true, online: true, reason: null };
    for (const cb of h.state.networkCbs) cb({ connected: true });
    await vi.waitFor(() => expect(h.state.uploads).toHaveLength(1));
  });

  it("drains the queue when upload conditions become favourable again", async () => {
    const q = await loadQueue();
    await q.initNativePhotoQueue();

    h.state.conditions = { allowed: false, online: true, reason: "low-power" };
    await q.enqueueNativePhoto(photo(), OPTS);
    await q.flushNativeQueue();
    expect(h.state.uploads).toHaveLength(0);

    h.state.conditions = { allowed: true, online: true, reason: null };
    for (const cb of h.state.resumeCbs) cb();
    await vi.waitFor(() => expect(h.state.uploads).toHaveLength(1));
  });
});

/* ------------------------------------------------------------------ */
/* Staging + orphan rescue                                             */
/* ------------------------------------------------------------------ */

describe("staging", () => {
  it("keeps the staged id so finalizing cannot duplicate the photo", async () => {
    const q = await loadQueue();
    const staged = await q.stageNativeCapture({ blob: photo(), mimeType: "image/jpeg" });
    expect(h.files.has(staged.localPath)).toBe(true);

    const item = await q.finalizeStagedCapture(staged, OPTS);
    expect(item.id).toBe(staged.id);
    expect(h.files.has(staged.localPath)).toBe(false);
    expect(await q.countNativeQueue()).toBe(1);
  });

  it("discards a staged capture and its bytes", async () => {
    const q = await loadQueue();
    const staged = await q.stageNativeCapture({ blob: photo(), mimeType: "image/jpeg" });
    await q.discardStagedCapture(staged.id);

    expect(h.files.has(staged.localPath)).toBe(false);
    expect(await q.countNativeQueue()).toBe(0);
  });

  it("adopts an orphan staged photo as unassigned on the next launch", async () => {
    const first = await loadQueue();
    const staged = await first.stageNativeCapture({ blob: photo(), mimeType: "image/jpeg" });

    // Simulate a force-quit between the shutter and the assign dialog.
    const relaunch = await loadQueue();
    await relaunch.initNativePhotoQueue();

    const list = await relaunch.listNativeQueue();
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe(staged.id);
    expect(list[0].opts.locationId).toBeNull();
    expect(list[0].storagePath).toBe(`co-1/user-1/${staged.id}.jpg`);
  });
});

/* ------------------------------------------------------------------ */
/* Manual controls                                                     */
/* ------------------------------------------------------------------ */

describe("manual controls", () => {
  it("resets attempts and backoff on retry", async () => {
    const q = await loadQueue();
    await enqueueQuiet(q);
    h.state.startUploadImpl = () => { throw new Error("boom"); };
    await q.flushNativeQueue();

    const failed = (await q.listNativeQueue())[0];
    h.state.startUploadImpl = null;
    await q.retryNativeQueueItem(failed.id);

    await vi.waitFor(async () => {
      const [item] = await q.listNativeQueue();
      expect(item.attempts).toBe(0);
      expect(item.lastError).toBeUndefined();
    });
  });

  it("discard removes both the metadata and the bytes", async () => {
    const q = await loadQueue();
    const item = await q.enqueueNativePhoto(photo(), OPTS);
    await q.discardNativeQueueItem(item.id);

    expect(await q.countNativeQueue()).toBe(0);
    expect(h.files.has(item.localPath)).toBe(false);
  });

  it("notifies subscribers on every queue mutation", async () => {
    const q = await loadQueue();
    const seen: number[] = [];
    const unsub = q.subscribeNativeQueue((items) => seen.push(items.length));
    await q.enqueueNativePhoto(photo(), OPTS);
    await vi.waitFor(() => expect(seen).toContain(1));
    unsub();
  });
});