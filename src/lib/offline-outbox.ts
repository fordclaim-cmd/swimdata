/**
 * Offline write outbox.
 *
 * Reads were already cached; writes were not. A technician in a screened
 * enclosure used to tap Complete and lose the visit silently. Every mutation
 * routed through `mutateWithOutbox` is either committed to the server or
 * durably parked in IndexedDB and replayed when connectivity returns.
 *
 * Idempotency: inserts carry a client-generated UUID primary key and replay as
 * an upsert, so a retry after an ambiguous failure can never double-write.
 */
import { supabase } from "@/integrations/supabase/client";

const DB_NAME = "fbp-offline";
const DB_VERSION = 1;
const STORE = "outbox";

export interface OutboxOp {
  id: string;
  table: string;
  action: "insert" | "update";
  data: Record<string, any>;
  /** For updates: the row to match, e.g. { column: "id", value: "..." } */
  match?: { column: string; value: string };
  createdAt: number;
  attempts: number;
  lastError?: string;
  /** Earliest time this may be retried. Absent means "now". */
  nextAttemptAt?: number;
  /** Human label used in the UI ("Chemical reading") */
  label: string;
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
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(STORE, mode);
        const req = fn(t.objectStore(STORE));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      })
  );
}

// ---- subscription so the banner reflects reality instead of a constant 0 ----
type Listener = (count: number) => void;
const listeners = new Set<Listener>();

export function subscribeOutbox(fn: Listener): () => void {
  listeners.add(fn);
  void countOps().then(fn);
  return () => { listeners.delete(fn); };
}

async function notify() {
  const n = await countOps();
  listeners.forEach((l) => l(n));
}

export async function countOps(): Promise<number> {
  try {
    return await tx<number>("readonly", (s) => s.count());
  } catch {
    return 0;
  }
}

export async function listOps(): Promise<OutboxOp[]> {
  try {
    const all = await tx<any>("readonly", (s) => s.getAll());
    return ((all || []) as OutboxOp[]).sort((a, b) => a.createdAt - b.createdAt);
  } catch {
    return [];
  }
}

async function putOp(op: OutboxOp) {
  await tx("readwrite", (s) => s.put(op));
  await notify();
}

async function removeOp(id: string) {
  await tx("readwrite", (s) => s.delete(id));
  await notify();
}

/** Wipe every pending data op. Called on sign-out so queued writes (which embed customer data) never outlive the session. */
export async function clearAllOps() {
  await tx("readwrite", (s) => s.clear());
  await notify();
}

/**
 * A transport-level failure (no signal, DNS, timeout) — safe to retry later.
 * A server-side rejection (RLS, constraint, validation) is NOT retryable and
 * must be shown to the technician immediately.
 */
function isNetworkFailure(error: any): boolean {
  if (!error) return false;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  const msg = String(error.message || error).toLowerCase();
  return (
    error.name === "TypeError" ||
    msg.includes("failed to fetch") ||
    msg.includes("network") ||
    msg.includes("load failed") ||
    msg.includes("timeout") ||
    msg.includes("fetch failed")
  );
}

async function execute(op: OutboxOp): Promise<{ error: any }> {
  if (op.action === "insert") {
    // Upsert on the client-generated id makes replays idempotent.
    const { error } = await (supabase.from(op.table as any) as any)
      .upsert(op.data, { onConflict: "id" });
    return { error };
  }
  // .select("id") so a refused update is VISIBLE. An UPDATE that RLS filters
  // to zero rows is a success in Postgres -- {data: [], error: null} -- and
  // this used to check only `error`, so drainOutbox() removed the op as
  // synced and the tech's check-in or completion was silently gone. The
  // concrete case: the tech taps Check-in offline; meanwhile dispatch moves
  // the visit to someone else; the replay matches nothing because
  // visits.role_fence_update requires agent_id = auth.uid() for a tech. That
  // is a permanent refusal, not a network blip, so it is surfaced as a
  // non-network error and STAYS in the outbox where the tech can see it.
  const { data, error } = await (supabase.from(op.table as any) as any)
    .update(op.data)
    .eq(op.match!.column, op.match!.value)
    .select("id");
  if (error) return { error };
  if (!Array.isArray(data) || data.length === 0) {
    return {
      error: {
        code: "OUTBOX_ZERO_ROWS",
        message:
          `This change could not be saved: the ${op.table} record is no longer yours to update ` +
          `(it may have been reassigned). Ask the office to apply it.`,
      },
    };
  }
  return { error: null };
}

export interface MutateResult {
  ok: boolean;
  queued: boolean;
  op?: OutboxOp;
  error?: any;
}

/**
 * Attempt a write. On transport failure the write is parked in the outbox and
 * reported as `queued` — only then may the UI tell the tech it's saved.
 */
export async function mutateWithOutbox(input: {
  table: string;
  action: "insert" | "update";
  data: Record<string, any>;
  match?: { column: string; value: string };
  label: string;
}): Promise<MutateResult> {
  const data = { ...input.data };
  if (input.action === "insert" && !data.id) data.id = crypto.randomUUID();

  const op: OutboxOp = {
    id: crypto.randomUUID(),
    table: input.table,
    action: input.action,
    data,
    match: input.match,
    createdAt: Date.now(),
    attempts: 0,
    label: input.label,
  };

  try {
    // Cap how long we wait on a live request. On a weak signal a fetch can hang
    // for minutes — treat anything slower than 10s as offline and queue it.
    const { error } = await Promise.race([
      execute(op),
      new Promise<{ error: any }>((resolve) =>
        setTimeout(() => resolve({ error: new Error("Request timeout") }), 10000)
      ),
    ]);
    if (!error) {
      void drainOutbox();
      return { ok: true, queued: false };
    }
    if (isNetworkFailure(error)) {
      await putOp({ ...op, attempts: 1, lastError: String(error.message || error) });
      return { ok: true, queued: true, op };
    }
    return { ok: false, queued: false, error };
  } catch (err: any) {
    if (isNetworkFailure(err)) {
      await putOp({ ...op, attempts: 1, lastError: String(err?.message || err) });
      return { ok: true, queued: true, op };
    }
    return { ok: false, queued: false, error: err };
  }
}

let draining = false;

/** Replay everything parked in the outbox, oldest first. */
export async function drainOutbox(): Promise<{ synced: number; failed: number }> {
  if (draining) return { synced: 0, failed: 0 };
  draining = true;
  let synced = 0;
  let failed = 0;
  try {
    const ops = (await listOps()).filter((op) => isReady(op));
    for (const op of ops) {
      try {
        const { error } = await execute(op);
        if (!error) {
          await removeOp(op.id);
          synced++;
        } else if (isNetworkFailure(error)) {
          // Still offline — stop, keep the rest of the queue intact.
          break;
        } else {
          // Server rejected it permanently. Keep the record with the reason so
          // it is never silently dropped, but stop retrying in a hot loop.
          const attempts = op.attempts + 1;
          await putOp({
            ...op,
            attempts,
            nextAttemptAt: Date.now() + backoff(attempts),
            lastError: attempts >= MAX_ATTEMPTS
              ? `Gave up after ${attempts} attempts: ${String(error.message || error)}`
              : String(error.message || error),
          });
          failed++;
        }
      } catch (err: any) {
        if (isNetworkFailure(err)) break;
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

export async function discardOp(id: string) {
  await removeOp(id);
}

let wired = false;
/** Drain on startup and whenever connectivity returns. */
export function startOutboxAutoDrain() {
  if (wired || typeof window === "undefined") return;
  wired = true;
  void drainOutbox();
  window.addEventListener("online", () => { void drainOutbox(); });
  window.addEventListener("focus", () => { void drainOutbox(); });
}
