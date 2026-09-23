/**
 * An in-memory stand-in for the Supabase client, for component tests that
 * render a whole form and need to see what it reads and writes, in order.
 *
 * Use it from a test file as
 *
 *   vi.mock("@/integrations/supabase/client", async () =>
 *     (await import("@/test/fake-supabase-db")).fakeClientModule());
 *   import { fakeDb, resetFakeDb } from "@/test/fake-supabase-db";
 *
 * Both imports resolve to this one module, so the test and the mocked client
 * share `fakeDb`.
 *
 * It is permissive on purpose: any filter or modifier it does not model (order,
 * limit, neq, or, ilike...) returns the query unchanged, so a form growing an
 * extra call does not break the harness. What it does model is what these tests
 * assert on:
 *   - eq / is / in filter the rows a select returns, and the rows an update or
 *     delete matches;
 *   - range pages, so paginateAll ends;
 *   - single() errors on no row, as PostgREST does; maybeSingle() gives null;
 *   - every insert, update and delete is recorded, and `log` keeps the order
 *     of reads and writes as `${table}:${op}:${detail}`;
 *   - `failReads` makes a select fail, `refuseWrites` makes an update or delete
 *     match no rows, which is what RLS gives a refused write.
 */

type Row = Record<string, unknown>;

export interface FakeError {
  message: string;
  code?: string;
}

interface Result {
  data: unknown;
  error: FakeError | null;
}

export interface FakeDb {
  rows: Record<string, Row[]>;
  failReads: Array<{ table: string; columns?: string; error: FakeError }>;
  refuseWrites: Set<string>;
  inserts: Array<{ table: string; values: Row | Row[] }>;
  updates: Array<{ table: string; values: Row; filters: Array<[string, unknown]> }>;
  deletes: Array<{ table: string; filters: Array<[string, unknown]> }>;
  log: string[];
  rpc: Record<string, unknown>;
}

export const fakeDb: FakeDb = {
  rows: {},
  failReads: [],
  refuseWrites: new Set(),
  inserts: [],
  updates: [],
  deletes: [],
  log: [],
  rpc: {},
};

export function resetFakeDb(rows: Record<string, Row[]> = {}): void {
  fakeDb.rows = rows;
  fakeDb.failReads = [];
  fakeDb.refuseWrites = new Set();
  fakeDb.inserts = [];
  fakeDb.updates = [];
  fakeDb.deletes = [];
  fakeDb.log = [];
  fakeDb.rpc = {};
}

let nextId = 1;

class FakeQuery implements PromiseLike<Result> {
  private op: "select" | "insert" | "update" | "delete" | "upsert" = "select";
  private columns = "*";
  private values: Row | Row[] | null = null;
  private filters: Array<(row: Row) => boolean> = [];
  private filterLog: Array<[string, unknown]> = [];
  private from = 0;
  private to = Number.MAX_SAFE_INTEGER;

  constructor(private readonly table: string) {}

  select(columns = "*"): this {
    if (this.op === "select") {
      this.columns = columns;
      fakeDb.log.push(`${this.table}:select:${columns}`);
    }
    return this;
  }

  insert(values: Row | Row[]): this {
    this.op = "insert";
    this.values = values;
    fakeDb.inserts.push({ table: this.table, values });
    fakeDb.log.push(`${this.table}:insert`);
    return this;
  }

  upsert(values: Row | Row[]): this {
    this.op = "upsert";
    this.values = values;
    fakeDb.log.push(`${this.table}:upsert`);
    return this;
  }

  update(values: Row): this {
    this.op = "update";
    this.values = values;
    fakeDb.updates.push({ table: this.table, values, filters: this.filterLog });
    fakeDb.log.push(`${this.table}:update`);
    return this;
  }

  delete(): this {
    this.op = "delete";
    fakeDb.deletes.push({ table: this.table, filters: this.filterLog });
    fakeDb.log.push(`${this.table}:delete`);
    return this;
  }

  eq(column: string, value: unknown): this {
    this.filterLog.push([column, value]);
    this.filters.push((row) => row[column] === value);
    return this;
  }

  is(column: string, value: unknown): this {
    this.filterLog.push([column, value]);
    this.filters.push((row) => (row[column] ?? null) === value);
    return this;
  }

  in(column: string, values: unknown[]): this {
    this.filterLog.push([column, values]);
    this.filters.push((row) => values.includes(row[column]));
    return this;
  }

  range(from: number, to: number): this {
    this.from = from;
    this.to = to;
    return this;
  }

  async single(): Promise<Result> {
    const result = this.run();
    if (result.error) return result;
    const rows = Array.isArray(result.data) ? result.data : [];
    if (rows.length === 0) {
      return { data: null, error: { message: "JSON object requested, multiple (or no) rows returned", code: "PGRST116" } };
    }
    return { data: rows[0], error: null };
  }

  async maybeSingle(): Promise<Result> {
    const result = this.run();
    if (result.error) return result;
    const rows = Array.isArray(result.data) ? result.data : [];
    return { data: rows[0] ?? null, error: null };
  }

  then<A = Result, B = never>(
    onFulfilled?: ((value: Result) => A | PromiseLike<A>) | null,
    onRejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): PromiseLike<A | B> {
    return Promise.resolve(this.run()).then(onFulfilled, onRejected);
  }

  private matching(): Row[] {
    return (fakeDb.rows[this.table] ?? []).filter((row) => this.filters.every((f) => f(row)));
  }

  private run(): Result {
    if (this.op === "select") {
      const failure = fakeDb.failReads.find(
        (f) => f.table === this.table && (f.columns === undefined || f.columns === this.columns),
      );
      if (failure) return { data: null, error: failure.error };
      return { data: this.matching().slice(this.from, this.to + 1), error: null };
    }
    if (this.op === "insert" || this.op === "upsert") {
      const list = Array.isArray(this.values) ? this.values : [this.values ?? {}];
      const created = list.map((row) => ({ id: `${this.table}-new-${nextId++}`, ...row }));
      return { data: created, error: null };
    }
    const matched = fakeDb.refuseWrites.has(this.table) ? [] : this.matching();
    return { data: matched.map((row) => ({ id: row.id })), error: null };
  }
}

/** Any method the fake does not model returns the query itself. */
function permissive(query: FakeQuery): FakeQuery {
  return new Proxy(query, {
    get(target, prop, receiver) {
      if (Reflect.has(target, prop)) {
        const value: unknown = Reflect.get(target, prop, target);
        return typeof value === "function" ? value.bind(receiver) : value;
      }
      return () => receiver;
    },
  });
}

export function fakeClientModule() {
  const noop = () => undefined;
  const channel = { on: () => channel, subscribe: () => channel, unsubscribe: noop };
  return {
    supabase: {
      from: (table: string) => permissive(new FakeQuery(table)),
      rpc: async (fn: string) => {
        fakeDb.log.push(`rpc:${fn}`);
        return { data: fakeDb.rpc[fn] ?? null, error: null };
      },
      functions: { invoke: async () => ({ data: null, error: null }) },
      storage: {
        from: () => ({
          upload: async () => ({ data: null, error: null }),
          remove: async () => ({ data: null, error: null }),
          createSignedUrl: async () => ({ data: null, error: null }),
          createSignedUrls: async () => ({ data: [], error: null }),
        }),
      },
      auth: {
        getSession: async () => ({ data: { session: null }, error: null }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe: noop } } }),
      },
      channel: () => channel,
      removeChannel: noop,
    },
  };
}
