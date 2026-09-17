/**
 * Who Search reads for, and what it keeps in the query cache.
 *
 * Only a technician's search is fenced to their own route. Office and
 * read-only seats read the whole company, as RLS and their role intent allow;
 * the old "not an owner or dispatcher" test gave them the technician fence, and
 * with no route of their own they found nothing. A technician's work order
 * with no pool (a lead's or client's address) was never looked up at all, and
 * a pool shared across days dropped out for every tech but the one the view's
 * assigned_agent_id names.
 *
 * The cache cases pin the other half: the query cache outlives a sign-out and
 * the next sign-in does not reload the page, so rows cached for one person must
 * never be served to whoever signs in next on the same device.
 *
 * The Supabase client is a small in-memory PostgREST: rows carry company_id and
 * only the current company's come back, the way RLS scopes them.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

type Row = Record<string, unknown>;

const db = vi.hoisted(() => ({
  company: "X",
  tables: {} as Record<string, Row[]>,
  calls: [] as Array<{ table: string; select: string; filters: string[] }>,
}));

const auth = vi.hoisted(() => ({
  state: {} as {
    user: { id: string } | null;
    isAdmin: boolean;
    isManager: boolean;
    isOffice: boolean;
    isReporter: boolean;
    loading: boolean;
  },
}));

vi.mock("@/integrations/supabase/client", () => {
  const builder = (table: string) => {
    const call = { table, select: "", filters: [] as string[] };
    db.calls.push(call);
    const steps: Array<(rows: Row[]) => Row[]> = [];
    let from = 0;
    let to = Number.POSITIVE_INFINITY;

    // A filter on "rel.col" narrows the embedded rows; with rel!inner in the
    // select, a parent left with none is dropped, as PostgREST does.
    const where = (col: string, test: (v: unknown) => boolean) => {
      const dot = col.indexOf(".");
      if (dot === -1) {
        steps.push((rows) => rows.filter((r) => test(r[col])));
        return;
      }
      const rel = col.slice(0, dot);
      const child = col.slice(dot + 1);
      steps.push((rows) =>
        rows
          .map((r) => ({ ...r, [rel]: ((r[rel] as Row[] | undefined) ?? []).filter((c) => test(c[child])) }))
          .filter((r) => !call.select.includes(`${rel}!inner`) || (r[rel] as Row[]).length > 0),
      );
    };

    interface Query {
      select: (cols: string) => Query;
      eq: (col: string, val: unknown) => Query;
      neq: (col: string, val: unknown) => Query;
      in: (col: string, vals: unknown[]) => Query;
      is: (col: string, val: unknown) => Query;
      order: () => Query;
      range: (f: number, t: number) => Query;
      then: (ok: (r: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise<unknown>;
    }
    const api: Query = {
      select: (cols: string) => { call.select = cols; return api; },
      eq: (col: string, val: unknown) => { call.filters.push(`eq:${col}=${val}`); where(col, (v) => v === val); return api; },
      neq: (col: string, val: unknown) => { call.filters.push(`neq:${col}=${val}`); where(col, (v) => v !== val); return api; },
      in: (col: string, vals: unknown[]) => { call.filters.push(`in:${col}`); where(col, (v) => vals.includes(v)); return api; },
      is: (col: string, val: unknown) => { call.filters.push(`is:${col}=${val}`); where(col, (v) => (v ?? null) === val); return api; },
      order: () => api,
      range: (f: number, t: number) => { from = f; to = t; return api; },
      then: (ok: (r: unknown) => unknown, bad?: (e: unknown) => unknown) => {
        let rows = (db.tables[table] ?? []).filter((r) => r.company_id === db.company);
        for (const step of steps) rows = step(rows);
        return Promise.resolve({ data: rows.slice(from, to + 1), error: null }).then(ok, bad);
      },
    };
    return api;
  };
  return { supabase: { from: (table: string) => builder(table) } };
});

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => auth.state }));
vi.mock("@/hooks/useTechNames", () => ({ useTechNamesWithStatus: () => ({ names: {}, isLoading: false }) }));
vi.mock("@/components/MobileHeader", () => ({ default: () => null }));

import Search from "@/pages/Search";

const seat = (id: string, role: "admin" | "office" | "tech") => ({
  user: { id },
  isAdmin: role === "admin",
  isManager: false,
  isOffice: role === "office",
  isReporter: false,
  loading: false,
});

/** The app's own cache settings (src/lib/query-client.ts), minus retries. */
const appClient = () =>
  new QueryClient({
    defaultOptions: { queries: { staleTime: 5 * 60_000, gcTime: 15 * 60_000, retry: false, refetchOnWindowFocus: false } },
  });

function renderSearch(client: QueryClient) {
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/search"]}>
        <Search />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const T = "2026-09-01T12:00:00Z";

const pool = (id: string, extra: Row): Row => ({
  id,
  company_id: "X",
  name: `${id} pool`,
  address: `${id} Palm Way`,
  active: true,
  customer_id: null,
  assigned_agent_id: null,
  day_of_week: 1,
  customers: null,
  route_assignments: [],
  updated_at: T,
  ...extra,
});

const workOrder = (id: string, extra: Row): Row => ({
  id,
  company_id: "X",
  title: `${id} title`,
  status: "new",
  requested_date: null,
  updated_at: T,
  customers: null,
  locations: null,
  assigned_to: null,
  property_id: null,
  ...extra,
});

const pill = (name: string) => screen.queryByRole("button", { name });

describe("Search scope by role", () => {
  beforeEach(() => {
    db.company = "X";
    db.tables = {};
    db.calls = [];
  });

  it("finds a technician's work order that has no pool", async () => {
    auth.state = seat("tech-1", "tech");
    db.tables.work_orders = [
      workOrder("w1", { title: "Unplaced visit", assigned_to: "tech-1", customers: { name: "Rivera" } }),
    ];
    renderSearch(appClient());
    expect(await screen.findByText("Rivera — Unplaced visit")).toBeInTheDocument();
  });

  it("finds a pool the technician services on a day whose assignment is not the oldest, and its work orders", async () => {
    auth.state = seat("tech-1", "tech");
    db.tables.locations = [
      pool("p1", {
        address: "12 Palm Way",
        customer_id: "c1",
        customers: { name: "Delgado" },
        // The view names only the oldest active assignment's agent.
        assigned_agent_id: "tech-2",
        route_assignments: [
          { agent_id: "tech-2", day_of_week: 1, active: true, updated_at: T },
          { agent_id: "tech-1", day_of_week: 4, active: true, updated_at: T },
        ],
      }),
    ];
    db.tables.customers = [{ id: "c1", company_id: "X", name: "Delgado", address: "PO Box 9", status: "active", updated_at: T }];
    db.tables.work_orders = [
      workOrder("w2", { title: "Filter clean", assigned_to: "tech-2", property_id: "p1", customers: { name: "Delgado" } }),
    ];
    renderSearch(appClient());
    expect(await screen.findByText(/12 Palm Way/)).toBeInTheDocument();
    expect(await screen.findByText("Delgado — Filter clean")).toBeInTheDocument();
  });

  it("gives an office seat with no route the company's clients, pools and work orders, but no back-office lists", async () => {
    auth.state = seat("office-1", "office");
    db.tables.customers = [{ id: "c2", company_id: "X", name: "Acme Pools", address: "1 Main St", status: "active", updated_at: T }];
    db.tables.locations = [pool("p2", { address: "7 Reef Rd", customer_id: "c2", customers: { name: "Acme Pools" } })];
    db.tables.work_orders = [workOrder("w3", { title: "Green water", property_id: "p2", customers: { name: "Acme Pools" } })];
    renderSearch(appClient());
    expect(await screen.findByText("Acme Pools — Green water")).toBeInTheDocument();
    expect(await screen.findByText(/7 Reef Rd/)).toBeInTheDocument();
    expect(await screen.findByText(/1 Main St/)).toBeInTheDocument();
    expect(pill("Clients")).toBeInTheDocument();
    expect(pill("Quotes")).not.toBeInTheDocument();
    expect(pill("Jobs")).not.toBeInTheDocument();
    expect(pill("Invoices")).not.toBeInTheDocument();
    expect(db.calls.map((c) => c.table)).not.toEqual(expect.arrayContaining(["quotes"]));
    expect(db.calls.map((c) => c.table)).not.toEqual(expect.arrayContaining(["jobs"]));
    expect(db.calls.map((c) => c.table)).not.toEqual(expect.arrayContaining(["invoices"]));
  });

  it("does not show a technician a work order that is neither theirs nor at their pools", async () => {
    auth.state = seat("tech-1", "tech");
    db.tables.locations = [
      pool("p1", {
        assigned_agent_id: "tech-1",
        route_assignments: [{ agent_id: "tech-1", day_of_week: 2, active: true, updated_at: T }],
      }),
      pool("p9", {
        assigned_agent_id: "tech-3",
        route_assignments: [{ agent_id: "tech-3", day_of_week: 2, active: true, updated_at: T }],
      }),
    ];
    db.tables.work_orders = [
      workOrder("w-mine", { title: "At my pool", property_id: "p1" }),
      workOrder("w-other", { title: "Someone else's", property_id: "p9", assigned_to: "tech-3" }),
    ];
    renderSearch(appClient());
    expect(await screen.findByText("At my pool")).toBeInTheDocument();
    expect(screen.queryByText("Someone else's")).not.toBeInTheDocument();
    expect(screen.queryByText(/p9 Palm Way/)).not.toBeInTheDocument();
  });

  it("gives an owner all six lists, read unscoped", async () => {
    auth.state = seat("admin-1", "admin");
    db.tables.work_orders = [workOrder("w4", { title: "Owner sees this", assigned_to: "tech-9" })];
    renderSearch(appClient());
    expect(await screen.findByText("Owner sees this")).toBeInTheDocument();
    for (const name of ["Pools", "Work Orders", "Quotes", "Jobs", "Invoices", "Clients"]) {
      expect(pill(name)).toBeInTheDocument();
    }
    await waitFor(() => expect(db.calls.map((c) => c.table)).toEqual(expect.arrayContaining(["quotes", "jobs", "invoices"])));
    const scoped = db.calls.filter((c) => c.filters.some((f) => f.startsWith("eq:route_assignments.") || f.startsWith("eq:assigned")));
    expect(scoped).toEqual([]);
  });
});

describe("Search results are never served to the next person on the device", () => {
  beforeEach(() => {
    db.company = "X";
    db.tables = {};
    db.calls = [];
  });

  it("a second technician does not get the first one's cached work orders", async () => {
    const client = appClient();
    db.tables.work_orders = [
      workOrder("w1", { title: "Unplaced visit", assigned_to: "tech-1" }),
      workOrder("w2", { title: "Second tech visit", assigned_to: "tech-2" }),
    ];

    auth.state = seat("tech-1", "tech");
    const first = renderSearch(client);
    expect(await screen.findByText("Unplaced visit")).toBeInTheDocument();
    first.unmount();

    auth.state = seat("tech-2", "tech");
    renderSearch(client);
    expect(await screen.findByText("Second tech visit")).toBeInTheDocument();
    expect(screen.queryByText("Unplaced visit")).not.toBeInTheDocument();
  });

  it("an office seat in another company does not get an owner's cached clients", async () => {
    const client = appClient();
    db.tables.customers = [
      { id: "cx", company_id: "X", name: "Xavier Pools", status: "active", updated_at: T },
      { id: "cy", company_id: "Y", name: "Yellow Pools", status: "active", updated_at: T },
    ];

    db.company = "X";
    auth.state = seat("admin-x", "admin");
    const first = renderSearch(client);
    expect(await screen.findByText("Xavier Pools")).toBeInTheDocument();
    first.unmount();

    db.company = "Y";
    auth.state = seat("office-y", "office");
    renderSearch(client);
    expect(await screen.findByText("Yellow Pools")).toBeInTheDocument();
    expect(screen.queryByText("Xavier Pools")).not.toBeInTheDocument();
  });
});
