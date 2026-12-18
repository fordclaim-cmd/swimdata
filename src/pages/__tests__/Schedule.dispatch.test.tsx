/**
 * Who sees the whole company on /schedule, and what the Unscheduled bin lists.
 *
 * The dispatcher is the `manager` role (useAuth maps dispatcher -> manager),
 * and the Route Dashboard, the home page and the route map all give that seat
 * the whole crew through `isAdmin || isManager`. Schedule read `isAdmin` alone,
 * so a dispatcher's week was scoped to their own assignments: one row, no
 * crew, no Unassigned row, and an Add Visit picker that could only assign the
 * dispatcher. These cases pin the company view to owner and dispatcher, keep
 * the technician's one-person view, and keep the week load from running with
 * one-person filters before the role is known.
 *
 * The bin cases pin what "Unscheduled" means: no date (the Jobs list's own
 * test), and not a work order that has already become a quote or a job.
 *
 * jsdom applies no CSS, so the md:hidden phone layout and the hidden md:flex
 * desktop layout both render. Text is therefore always matched with
 * getAllByText / queryAllByText, never getByText.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { format } from "date-fns";

type Row = Record<string, unknown>;
type Call = { method: string; args: unknown[] };
type Chain = { table: string; calls: Call[] };

const state = vi.hoisted(() => ({
  rows: {} as Record<string, Array<Record<string, unknown>>>,
  chains: [] as Array<{ table: string; calls: Array<{ method: string; args: unknown[] }> }>,
  rpcs: [] as Array<{ name: string; args: unknown }>,
  auth: {
    user: { id: "me" } as { id: string } | null,
    isAdmin: false,
    isManager: false,
    loading: false,
  },
}));

vi.mock("@/integrations/supabase/client", () => {
  interface Result {
    data: unknown;
    error: { message: string } | null;
  }
  type Method = (...args: unknown[]) => Builder;
  interface Builder {
    select: Method;
    eq: Method;
    in: Method;
    is: Method;
    not: Method;
    gte: Method;
    lte: Method;
    order: Method;
    range: Method;
    limit: Method;
    single: Method;
    then: (onFulfilled: (r: Result) => unknown, onRejected?: (e: unknown) => unknown) => Promise<unknown>;
  }

  const builder = (table: string): Builder => {
    const chain = { table, calls: [] as Array<{ method: string; args: unknown[] }> };
    state.chains.push(chain);

    // Only the filters that decide which rows a seat sees are applied; the
    // date bounds and ordering are recorded and otherwise ignored.
    const settle = (): Result => {
      let rows: Row[] = [...(state.rows[table] ?? [])];
      let single = false;
      let range: [number, number] | null = null;
      for (const c of chain.calls) {
        if (c.method === "eq") rows = rows.filter((r) => r[c.args[0] as string] === c.args[1]);
        if (c.method === "is" && c.args[1] === null) rows = rows.filter((r) => r[c.args[0] as string] == null);
        if (c.method === "in") rows = rows.filter((r) => (c.args[1] as unknown[]).includes(r[c.args[0] as string]));
        if (c.method === "range") range = [c.args[0] as number, c.args[1] as number];
        if (c.method === "single") single = true;
      }
      if (range) rows = rows.slice(range[0], range[1] + 1);
      if (single) return rows[0] ? { data: rows[0], error: null } : { data: null, error: { message: "no rows" } };
      return { data: rows, error: null };
    };

    const record = (method: string): Method => (...args: unknown[]) => {
      chain.calls.push({ method, args });
      return api;
    };
    const api: Builder = {
      select: record("select"),
      eq: record("eq"),
      in: record("in"),
      is: record("is"),
      not: record("not"),
      gte: record("gte"),
      lte: record("lte"),
      order: record("order"),
      range: record("range"),
      limit: record("limit"),
      single: record("single"),
      then: (onFulfilled, onRejected) => Promise.resolve(settle()).then(onFulfilled, onRejected),
    };
    return api;
  };

  return {
    supabase: {
      from: (table: string) => builder(table),
      rpc: (name: string, args: unknown) => {
        state.rpcs.push({ name, args });
        return Promise.resolve({ data: null, error: null });
      },
    },
  };
});

vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => state.auth,
}));
vi.mock("@/hooks/useMapKey", () => ({ useMapKey: () => null }));
// One function for every render, as the real module-scope toast is: the tech
// list effect lists `toast` in its deps, so a fresh one per render loops.
vi.mock("@/hooks/use-toast", () => {
  const toast = () => undefined;
  return { useToast: () => ({ toast }) };
});
vi.mock("@react-google-maps/api", () => ({
  useJsApiLoader: () => ({ isLoaded: false }),
  GoogleMap: () => null,
  Marker: () => null,
}));

import Schedule from "@/pages/Schedule";

const TODAY = format(new Date(), "yyyy-MM-dd");

function seed() {
  state.rows = {
    profiles: [
      { user_id: "tina", full_name: "Tina Tech" },
      { user_id: "me", full_name: "Val Viewer" },
    ],
    visits: [],
    work_orders: [],
    job_team_members: [],
    jobs: [
      {
        id: "job-1",
        assigned_agent_id: null,
        property_id: "p1",
        customer_id: "c1",
        scheduled_date: TODAY,
        scheduled_time: null,
        status: "scheduled",
        job_type: "repair",
        title: "Unowned repair",
        priority: null,
        completed_at: null,
        locations: null,
      },
    ],
  };
}

const has = (chain: Chain, method: string, ...args: unknown[]) =>
  chain.calls.some((c) => c.method === method && args.every((a, i) => c.args[i] === a));
const chainsOf = (table: string) => state.chains.filter((c) => c.table === table);
/** The week load's dated reads, as opposed to the bin's undated ones. */
const weekReads = (table: string) => chainsOf(table).filter((c) => has(c, "gte", "scheduled_date"));

function renderSchedule() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/schedule"]}>
        <Schedule />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("Schedule — the company view and the Unscheduled bin", () => {
  beforeEach(() => {
    seed();
    state.chains = [];
    state.rpcs = [];
    state.auth = { user: { id: "me" }, isAdmin: false, isManager: false, loading: false };
  });

  it("gives a dispatcher (manager seat) the whole crew and the Unassigned row", async () => {
    state.auth = { user: { id: "me" }, isAdmin: false, isManager: true, loading: false };
    renderSchedule();

    await waitFor(() => expect(screen.getAllByText("Tina Tech").length).toBeGreaterThanOrEqual(1));
    await waitFor(() => expect(screen.getAllByText("Unassigned").length).toBeGreaterThanOrEqual(1));

    const scoped = state.chains.filter(
      (c) => has(c, "eq", "agent_id", "me") || has(c, "eq", "assigned_agent_id", "me") || has(c, "eq", "assigned_to", "me"),
    );
    expect(scoped.map((c) => c.table), "a dispatcher's reads were scoped to the dispatcher").toEqual([]);
    expect(chainsOf("job_team_members"), "the one-person team-jobs lookup ran for a dispatcher").toEqual([]);
    const profiles = chainsOf("profiles");
    expect(profiles.length).toBeGreaterThanOrEqual(1);
    expect(profiles.some((c) => has(c, "eq", "user_id")), "a dispatcher loaded only their own profile").toBe(false);
  });

  it("keeps a technician's view to their own work, with no Unassigned row", async () => {
    renderSchedule();

    // paginateAll asks for two pages at once, so each read is one chain per page.
    await waitFor(() => expect(weekReads("work_orders").length).toBeGreaterThanOrEqual(1));
    await waitFor(() => expect(screen.getAllByText("No stops scheduled").length).toBeGreaterThanOrEqual(1));

    expect(chainsOf("visits").length).toBeGreaterThanOrEqual(1);
    expect(chainsOf("visits").every((c) => has(c, "eq", "agent_id", "me"))).toBe(true);
    expect(weekReads("jobs").length).toBeGreaterThanOrEqual(1);
    expect(weekReads("jobs").filter((c) => !has(c, "in", "id")).every((c) => has(c, "eq", "assigned_agent_id", "me"))).toBe(true);
    expect(weekReads("work_orders").every((c) => has(c, "eq", "assigned_to", "me"))).toBe(true);
    expect(screen.queryAllByText("Unassigned").length).toBe(0);
    expect(screen.queryAllByText("Tina Tech").length).toBe(0);
  });

  it("does not start the week load before the role is known", async () => {
    state.auth = { user: { id: "me" }, isAdmin: false, isManager: false, loading: true };
    renderSchedule();

    // The bin reads carry no role filter and go out regardless; they are the
    // sync point that proves the effects have run.
    await waitFor(() => expect(chainsOf("work_orders").some((c) => has(c, "is", "assigned_to", null))).toBe(true));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    expect(state.rpcs.map((r) => r.name), "visits were materialised with the role unknown").toEqual([]);
    expect(chainsOf("visits").length, "visits were read with the role unknown").toBe(0);
    expect(weekReads("jobs").length, "the week's jobs were read with the role unknown").toBe(0);
    expect(weekReads("work_orders").length, "the week's work orders were read with the role unknown").toBe(0);
    expect(chainsOf("job_team_members").length).toBe(0);
    expect(chainsOf("profiles").length, "the tech list was read with the role unknown").toBe(0);
  });

  it("lists only undated jobs in the Unscheduled bin, oldest first", async () => {
    renderSchedule();

    await waitFor(() => expect(chainsOf("jobs").some((c) => has(c, "in", "status"))).toBe(true));
    const bin = chainsOf("jobs").find((c) => has(c, "in", "status"))!;
    expect(has(bin, "is", "scheduled_date", null), "the bin lists jobs that already have a date").toBe(true);
    expect(has(bin, "order", "created_at")).toBe(true);
    expect(has(bin, "is", "deleted_at", null)).toBe(true);
  });

  it("leaves converted work orders out of the Unscheduled bin", async () => {
    renderSchedule();

    await waitFor(() => expect(chainsOf("work_orders").some((c) => has(c, "is", "assigned_to", null))).toBe(true));
    const bin = chainsOf("work_orders").find((c) => has(c, "is", "assigned_to", null))!;
    expect(
      has(bin, "not", "status", "in", "(closed,cancelled,converted)"),
      "a converted work order stays in the bin next to the quote or job it became",
    ).toBe(true);
  });
});
