/**
 * Home by role, and the Open items figures (XC-17, XC-24, XC-25).
 *
 *   - Quotes, Invoices and Payments send every role below dispatcher back to
 *     Home, so Home must not show those roles the company's revenue, net
 *     profit or receivables, must not call list_payouts for them (it refuses),
 *     and must not read the money tables only those sections use.
 *   - Open items was gated on two user ids that exist in no tenant. It belongs
 *     to every tenant's owners and dispatchers.
 *   - Its figures are database counts in the pipeline's buckets, not the
 *     lengths of the capped five- or twenty-row lists it draws, so the mock
 *     below answers head counts separately from the rows it lists.
 *   - A late, partly paid invoice is as past due as a late sent one.
 *
 * The mock records every table read, every filter, and every function call,
 * and honours limit() and range(), so a capped read really is capped.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { format, subDays, subHours } from "date-fns";

type Row = Record<string, unknown>;

interface CountRule {
  table: string;
  /** Every one of these must be among the read's recorded filters. */
  filters: string[];
  count: number;
}

const state = vi.hoisted(() => ({
  rows: {} as Record<string, Array<Record<string, unknown>>>,
  counts: [] as Array<{ table: string; filters: string[]; count: number }>,
  reads: [] as string[],
  invokes: [] as string[],
  auth: {
    user: { id: "owner-of-any-tenant", user_metadata: {} as Record<string, unknown> },
    isAdmin: false,
    isManager: false,
  },
}));

vi.mock("@/integrations/supabase/client", () => {
  interface Result {
    data: Row[] | null;
    count: number | null;
    error: null;
  }
  interface Builder {
    select: (columns?: string, options?: { head?: boolean }) => Builder;
    eq: (column: string, value?: unknown) => Builder;
    in: (column: string, value?: unknown) => Builder;
    is: (column: string, value?: unknown) => Builder;
    not: (column: string, value?: unknown) => Builder;
    gte: (column: string, value?: unknown) => Builder;
    lte: (column: string, value?: unknown) => Builder;
    lt: (column: string, value?: unknown) => Builder;
    order: (...args: unknown[]) => Builder;
    limit: (n: number) => Builder;
    range: (from: number, to: number) => Builder;
    then: (onFulfilled: (r: Result) => unknown) => Promise<unknown>;
  }

  const builder = (table: string): Builder => {
    state.reads.push(table);
    const filters: string[] = [];
    let head = false;
    let limit: number | null = null;
    let range: [number, number] | null = null;

    const settle = (): Promise<Result> => {
      let rows = state.rows[table] ?? [];
      if (range) rows = rows.slice(range[0], range[1] + 1);
      if (limit !== null) rows = rows.slice(0, limit);
      if (head) {
        const rule: CountRule | undefined = state.counts.find(
          (c) => c.table === table && c.filters.every((f) => filters.includes(f)),
        );
        return Promise.resolve({ data: null, count: rule ? rule.count : rows.length, error: null });
      }
      return Promise.resolve({ data: rows, count: rows.length, error: null });
    };

    const filter = (method: string) => (column: string, value?: unknown): Builder => {
      filters.push(`${method} ${column}`);
      filters.push(`${method} ${column} ${JSON.stringify(value)}`);
      return api;
    };

    const api: Builder = {
      select: (_columns, options) => {
        head = options?.head === true;
        return api;
      },
      eq: filter("eq"),
      in: filter("in"),
      is: filter("is"),
      not: filter("not"),
      gte: filter("gte"),
      lte: filter("lte"),
      lt: filter("lt"),
      order: () => api,
      limit: (n) => {
        limit = n;
        return api;
      },
      range: (from, to) => {
        range = [from, to];
        return api;
      },
      then: (onFulfilled) => settle().then(onFulfilled),
    };
    return api;
  };

  return {
    supabase: {
      from: (table: string) => builder(table),
      functions: {
        invoke: (name: string, options?: { body?: { action?: string } }) => {
          state.invokes.push(`${name}:${options?.body?.action ?? ""}`);
          return Promise.resolve({ data: null, error: { message: "no stripe in tests" } });
        },
      },
    },
  };
});

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => state.auth }));
vi.mock("@/components/MobileHeader", () => ({ default: () => null }));
vi.mock("@/components/TodaysOperationsPanel", () => ({ default: () => null }));
vi.mock("@/components/WeeklyRouteBoard", () => ({ default: () => null }));
vi.mock("@/components/WorkflowPipeline", () => ({ default: () => null }));

import HomeDashboard from "@/pages/HomeDashboard";

function renderHome() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/home"]}>
        <HomeDashboard />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function signIn(roles: { isAdmin: boolean; isManager: boolean }) {
  state.auth = { user: { id: "owner-of-any-tenant", user_metadata: {} }, ...roles };
}

const TECHNICIAN = { isAdmin: false, isManager: false };
const OWNER = { isAdmin: true, isManager: false };
const DISPATCHER = { isAdmin: false, isManager: true };

const MONEY_TABLES = [
  "invoices",
  "expenses",
  "quotes",
  "jobs",
  "work_orders",
  "customer_subscriptions",
  "customer_payment_methods",
];

describe("HomeDashboard by role", () => {
  beforeEach(() => {
    state.rows = {};
    state.counts = [];
    state.reads = [];
    state.invokes = [];
    signIn(TECHNICIAN);
  });

  it("a technician's Home shows no money, makes no payouts call and reads no money tables", async () => {
    renderHome();
    await screen.findByRole("heading", { name: "Clients & pools" });

    expect(screen.queryByRole("heading", { name: "Revenue" })).toBeNull();
    expect(screen.queryByText(/net profit/i)).toBeNull();
    expect(screen.queryByRole("heading", { name: "Open items" })).toBeNull();
    expect(state.invokes).toEqual([]);
    for (const table of MONEY_TABLES) {
      expect(state.reads, `a technician's Home read ${table}`).not.toContain(table);
    }
  });

  it.each([
    ["an owner", OWNER],
    ["a dispatcher", DISPATCHER],
  ])("%s still gets Revenue, Open items and the payouts call", async (_who, roles) => {
    signIn(roles);
    renderHome();

    await screen.findByRole("heading", { name: "Revenue" });
    // user id "owner-of-any-tenant" is not one of the ids Open items was once
    // gated on: every tenant's owners and dispatchers get it.
    expect(screen.getByRole("heading", { name: "Open items" })).toBeTruthy();
    await waitFor(() => expect(state.invokes).toContain("manage-invoices:list_payouts"));
  });

  it("Open items counts come from the database, not from the capped lists", async () => {
    signIn(OWNER);
    const now = new Date();
    state.rows.quotes = Array.from({ length: 25 }, (_, i) => ({
      id: `q-${i}`,
      status: "draft",
      amount_total: 10_000,
      subject: `Quote ${i}`,
      created_at: subHours(now, i).toISOString(),
      customers: { name: "Quote Client" },
    }));
    state.rows.jobs = [0, 1].map((i) => ({
      id: `job-${i}`,
      status: "scheduled",
      estimated_cost: 100,
      scheduled_date: format(now, "yyyy-MM-dd"),
      title: `Job ${i}`,
      customer_id: "c-1",
      customers: { name: "Job Client" },
    }));
    state.rows.work_orders = [0, 1, 2].map((i) => ({
      id: `wo-${i}`,
      title: `Work order ${i}`,
      status: "new",
      requested_date: format(now, "yyyy-MM-dd"),
      customers: { name: "Work Order Client" },
    }));
    // First match wins, so the narrower overdue rule goes before plain "new".
    state.counts = [
      { table: "work_orders", filters: ["lt scheduled_date"], count: 7 },
      { table: "work_orders", filters: ['eq status "new"'], count: 50 },
      { table: "jobs", filters: ['in status ["scheduled","in_progress"]'], count: 37 },
      { table: "jobs", filters: ['eq status "complete"'], count: 12 },
    ];

    renderHome();
    const region = await screen.findByRole("region", { name: "Open items" });

    const quotesTile = within(region).getByRole("button", { name: /Quotes/ });
    expect(within(quotesTile).getByText("25")).toBeTruthy();
    expect(within(quotesTile).getByText("$2,500")).toBeTruthy();

    const jobsTile = within(region).getByRole("button", { name: /Jobs/ });
    expect(within(jobsTile).getByText("37")).toBeTruthy();
    expect(within(jobsTile).getByText("12 done")).toBeTruthy();

    const workOrdersTile = within(region).getByRole("button", { name: /Work Orders/ });
    expect(within(workOrdersTile).getByText("50")).toBeTruthy();
    expect(within(workOrdersTile).getByText("7 late")).toBeTruthy();

    fireEvent.click(quotesTile);
    expect(within(region).getAllByRole("button", { name: /Quote Client/ })).toHaveLength(5);
    expect(within(region).getByText("25 pending")).toBeTruthy();
    expect(within(region).getByText("$2,500 total")).toBeTruthy();

    fireEvent.click(jobsTile);
    expect(within(region).getByText("37 active")).toBeTruthy();
    expect(within(region).getByText("12 to invoice")).toBeTruthy();
  });

  it("a late, partly paid invoice in Open items is marked Past due", async () => {
    signIn(OWNER);
    state.rows.invoices = [
      {
        id: "inv-late-partial",
        status: "partial",
        amount_due: 20_000,
        amount_paid: 5_000,
        created_at: new Date().toISOString(),
        due_date: format(subDays(new Date(), 1), "yyyy-MM-dd"),
        customer_id: "c-1",
        customers: { name: "Partly Paid Pool Co" },
      },
    ];

    renderHome();
    const region = await screen.findByRole("region", { name: "Open items" });
    fireEvent.click(within(region).getByRole("button", { name: /Invoices/ }));

    const row = within(region).getByRole("button", { name: /Partly Paid Pool Co/ });
    expect(within(row).getByText("Past due")).toBeTruthy();
  });
});
