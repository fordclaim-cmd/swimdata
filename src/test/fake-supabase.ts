/**
 * A recording stand-in for the app's Supabase client, for page render tests.
 *
 * The quote pages make a dozen reads to render and a handful of writes to save,
 * and what those tests assert is the WRITES: which table, which payload, which
 * filters, in which order. So every request is recorded at the moment it is
 * awaited (which is when the real client sends it), and each test decides the
 * answer with a responder instead of a canned table.
 *
 * Used from a test file as
 *
 *   vi.mock("@/integrations/supabase/client", async () => ({
 *     supabase: (await import("@/test/fake-supabase")).fakeSupabase.client,
 *   }));
 *
 * and reset in beforeEach. rpc() reaches through `this` exactly as supabase-js
 * does, so a page that calls it on a detached copy fails here as it does in
 * production (see CollectDeposit.doublecharge.test.tsx for the defect that
 * taught this).
 */

export type Row = Record<string, unknown>;

export interface FakeError {
  message: string;
  code?: string;
}

export interface FakeResult {
  data: unknown;
  error: FakeError | null;
  count?: number | null;
}

export type FakeOp = "select" | "insert" | "update" | "delete" | "upsert";

export interface FakeFilter {
  method: string;
  args: unknown[];
}

export interface FakeCall {
  table: string;
  op: FakeOp;
  payload?: unknown;
  /** The columns passed to select(), on a read or chained onto a write. */
  columns?: string;
  options?: Record<string, unknown>;
  filters: FakeFilter[];
  /** single() or maybeSingle(), when the call ended in one. */
  mode?: "single" | "maybeSingle";
}

export interface FakeRpcCall {
  fn: string;
  args: Record<string, unknown>;
}

export interface FakeInvoke {
  name: string;
  body: Record<string, unknown>;
}

type Responder = (call: FakeCall) => FakeResult | Promise<FakeResult>;
type RpcResponder = (call: FakeRpcCall) => FakeResult | Promise<FakeResult>;
type InvokeResponder = (call: FakeInvoke) => FakeResult | Promise<FakeResult>;

const FILTERS = [
  "eq", "neq", "is", "in", "ilike", "like", "gt", "gte", "lt", "lte", "not", "or", "match", "filter",
  "order", "limit", "range", "contains",
] as const;

export interface FakeSupabase {
  client: Record<string, unknown>;
  calls: FakeCall[];
  rpcCalls: FakeRpcCall[];
  invokes: FakeInvoke[];
  respond: (fn: Responder) => void;
  respondRpc: (fn: RpcResponder) => void;
  respondInvoke: (fn: InvokeResponder) => void;
  reset: () => void;
  /** Every non-select call, optionally on one table. */
  writes: (table?: string) => FakeCall[];
}

export const ok = (data: unknown, count?: number | null): FakeResult => ({ data, error: null, count });
export const failed = (message: string): FakeResult => ({ data: null, error: { message } });

/** The value a call filtered a column on with eq(), or undefined. */
export function eqValue(call: FakeCall, column: string): unknown {
  return call.filters.find((f) => f.method === "eq" && f.args[0] === column)?.args[1];
}

export function createFakeSupabase(): FakeSupabase {
  const calls: FakeCall[] = [];
  const rpcCalls: FakeRpcCall[] = [];
  const invokes: FakeInvoke[] = [];
  let responder: Responder = () => ok(null);
  let rpcResponder: RpcResponder = () => ok([]);
  let invokeResponder: InvokeResponder = () => ok({});

  const from = (table: string) => {
    const call: FakeCall = { table, op: "select", filters: [] };
    let sent: Promise<FakeResult> | null = null;
    const send = (): Promise<FakeResult> => {
      if (!sent) {
        calls.push(call);
        sent = Promise.resolve().then(() => responder(call));
      }
      return sent;
    };
    const api: Record<string, unknown> = {};
    for (const method of FILTERS) {
      api[method] = (...args: unknown[]) => {
        call.filters.push({ method, args });
        return api;
      };
    }
    api.select = (columns?: string, options?: Record<string, unknown>) => {
      call.columns = columns;
      if (options) call.options = options;
      return api;
    };
    for (const op of ["insert", "update", "upsert"] as const) {
      api[op] = (payload: unknown) => {
        call.op = op;
        call.payload = payload;
        return api;
      };
    }
    api.delete = () => {
      call.op = "delete";
      return api;
    };
    api.single = () => {
      call.mode = "single";
      return send();
    };
    api.maybeSingle = () => {
      call.mode = "maybeSingle";
      return send();
    };
    api.then = (onFulfilled: (r: FakeResult) => unknown, onRejected?: (e: unknown) => unknown) =>
      send().then(onFulfilled, onRejected);
    return api;
  };

  const rest = {
    rpc(fn: string, args: Record<string, unknown> = {}) {
      const call = { fn, args };
      rpcCalls.push(call);
      return Promise.resolve().then(() => rpcResponder(call));
    },
  };

  const client = {
    from,
    rest,
    rpc(this: { rest: typeof rest }, fn: string, args?: Record<string, unknown>) {
      return this.rest.rpc(fn, args);
    },
    functions: {
      invoke: (name: string, opts?: { body?: Record<string, unknown> }) => {
        const call = { name, body: opts?.body ?? {} };
        invokes.push(call);
        return Promise.resolve().then(() => invokeResponder(call));
      },
    },
    storage: {
      from: (bucket: string) => ({
        upload: (path: string) => Promise.resolve({ data: { path: `${bucket}/${path}` }, error: null }),
        remove: () => Promise.resolve({ data: [], error: null }),
        createSignedUrl: () => Promise.resolve({ data: { signedUrl: "https://storage.test/signed" }, error: null }),
      }),
    },
    auth: {
      getUser: () => Promise.resolve({ data: { user: { id: "user-1" } }, error: null }),
      getSession: () => Promise.resolve({ data: { session: null }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
    },
  };

  return {
    client,
    calls,
    rpcCalls,
    invokes,
    respond: (fn) => {
      responder = fn;
    },
    respondRpc: (fn) => {
      rpcResponder = fn;
    },
    respondInvoke: (fn) => {
      invokeResponder = fn;
    },
    reset: () => {
      calls.length = 0;
      rpcCalls.length = 0;
      invokes.length = 0;
      responder = () => ok(null);
      rpcResponder = () => ok([]);
      invokeResponder = () => ok({});
    },
    writes: (table?: string) => calls.filter((c) => c.op !== "select" && (table === undefined || c.table === table)),
  };
}

export const fakeSupabase = createFakeSupabase();
