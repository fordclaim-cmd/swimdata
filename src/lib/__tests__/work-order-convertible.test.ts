/**
 * The save-time conversion check QuoteCreate and JobCreate run before they
 * insert (XC-11).
 *
 * It is the only fence against a stale tab, a second tab or a typed URL, so
 * these cases pin the reads it makes (a trashed job must not count), that any
 * failed read refuses rather than lets the save through, and what it answers.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

interface Call {
  table: string;
  select: string | null;
  eq: Array<[string, unknown]>;
  is: Array<[string, unknown]>;
  order: string[];
  terminal: "then" | "maybeSingle" | null;
}

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  calls: [] as Call[],
  rows: {} as Record<string, Row[]>,
  errors: {} as Record<string, { message: string } | null>,
}));

vi.mock("@/integrations/supabase/client", () => {
  interface Result {
    data: unknown;
    error: { message: string } | null;
  }
  interface Builder {
    select: (columns: string) => Builder;
    eq: (column: string, value: unknown) => Builder;
    is: (column: string, value: unknown) => Builder;
    order: (column: string) => Builder;
    maybeSingle: () => Promise<Result>;
    then: (onFulfilled: (r: Result) => unknown, onRejected?: (e: unknown) => unknown) => Promise<unknown>;
  }
  const builder = (table: string): Builder => {
    const call: Call = { table, select: null, eq: [], is: [], order: [], terminal: null };
    state.calls.push(call);
    const matching = (): Row[] =>
      (state.rows[table] ?? []).filter(
        (row) =>
          call.eq.every(([column, value]) => row[column] === value) &&
          call.is.every(([column, value]) => (row[column] ?? null) === value),
      );
    const api: Builder = {
      select: (columns) => {
        call.select = columns;
        return api;
      },
      eq: (column, value) => {
        call.eq.push([column, value]);
        return api;
      },
      is: (column, value) => {
        call.is.push([column, value]);
        return api;
      },
      order: (column) => {
        call.order.push(column);
        return api;
      },
      maybeSingle: async () => {
        call.terminal = "maybeSingle";
        const error = state.errors[table] ?? null;
        return error ? { data: null, error } : { data: matching()[0] ?? null, error: null };
      },
      then: (onFulfilled, onRejected) => {
        call.terminal = "then";
        const error = state.errors[table] ?? null;
        const result: Result = error ? { data: null, error } : { data: matching(), error: null };
        return Promise.resolve(result).then(onFulfilled, onRejected);
      },
    };
    return api;
  };
  return { supabase: { from: (table: string) => builder(table) } };
});

import { checkWorkOrderConvertible, fetchWorkOrderConversions } from "@/lib/work-order-convertible";

const WO = "wo-1";

beforeEach(() => {
  state.calls = [];
  state.errors = {};
  state.rows = {
    work_orders: [{ id: WO, status: "new" }],
    quotes: [],
    jobs: [],
  };
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("fetchWorkOrderConversions", () => {
  it("reads the work order's quotes, and its jobs that are not in the trash", async () => {
    await fetchWorkOrderConversions(WO);
    const quotes = state.calls.find((c) => c.table === "quotes");
    const jobs = state.calls.find((c) => c.table === "jobs");
    expect(quotes?.select).toBe("id, quote_number");
    expect(quotes?.eq).toContainEqual(["work_order_id", WO]);
    expect(jobs?.select).toBe("id, job_number");
    expect(jobs?.eq).toContainEqual(["work_order_id", WO]);
    expect(jobs?.is).toContainEqual(["deleted_at", null]);
  });

  it("rejects when either read fails", async () => {
    state.errors.quotes = { message: "quotes down" };
    await expect(fetchWorkOrderConversions(WO)).rejects.toBeTruthy();
    state.errors = { jobs: { message: "jobs down" } };
    await expect(fetchWorkOrderConversions(WO)).rejects.toBeTruthy();
  });
});

describe("checkWorkOrderConvertible", () => {
  it("refuses when the work order, its quotes or its jobs cannot be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (const table of ["work_orders", "quotes", "jobs"]) {
      state.errors = { [table]: { message: `${table} down` } };
      const refusal = await checkWorkOrderConvertible("quote", WO);
      expect(refusal?.title, `a failed ${table} read let the save through`).toBe("Couldn't check the work order");
    }
  });

  it("refuses a work order that no longer exists", async () => {
    state.rows.work_orders = [];
    expect((await checkWorkOrderConvertible("job", WO))?.title).toBe("This work order no longer exists");
  });

  it("refuses an open work order that already became a quote, and names it", async () => {
    state.rows.quotes = [{ id: "q-1", quote_number: 12, work_order_id: WO }];
    const refusal = await checkWorkOrderConvertible("quote", WO);
    expect(refusal?.title).toBe("This work order was already converted");
    expect(refusal?.description).toContain("Quote #12");
  });

  it("refuses a work order marked converted with nothing linked", async () => {
    state.rows.work_orders = [{ id: WO, status: "converted" }];
    expect((await checkWorkOrderConvertible("job", WO))?.title).toBe("This work order was already converted");
  });

  it("lets an open work order with nothing linked convert", async () => {
    expect(await checkWorkOrderConvertible("quote", WO)).toBeNull();
    const status = state.calls.find((c) => c.table === "work_orders");
    expect(status?.select).toBe("status");
    expect(status?.eq).toContainEqual(["id", WO]);
    expect(status?.terminal).toBe("maybeSingle");
  });

  it("does not count a job in the trash as a conversion", async () => {
    state.rows.jobs = [{ id: "j-1", job_number: 7, work_order_id: WO, deleted_at: "2026-09-01T00:00:00Z" }];
    expect(await checkWorkOrderConvertible("job", WO)).toBeNull();
  });
});
