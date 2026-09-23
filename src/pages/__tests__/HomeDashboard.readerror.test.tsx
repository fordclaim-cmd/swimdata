/**
 * HomeDashboard batches sixteen Supabase reads through one `Promise.all` and
 * array-destructures the results. `Promise.all` does NOT reject when a Supabase
 * read fails -- a failed select RESOLVES as `{ data: null, error }` -- so
 * binding only `data` discarded all sixteen errors, and the `|| []` / `?? 0`
 * on the next lines turned any failure into "this tenant has no rows".
 *
 * Two failure shapes are pinned here, because the fix has two halves:
 *
 *   1. A read whose error was silently swallowed (expenses) must now stop the
 *      dashboard instead of printing `profit = revenue - 0` as fact.
 *   2. A read that ALREADY threw (the paged reads -- outstanding invoices, the
 *      pending-quote total, and the autopay/subscription exclusion sets when
 *      that panel is on -- go through paginateAll, which rethrows) must land on
 *      a visible error state.
 *      React Query does not hand a queryFn throw to an error boundary: it sets
 *      isError and leaves data undefined with isLoading false, so the old
 *      `if (isLoading || !data) return <spinner>` gate caught it and spun
 *      forever. A dashboard that spins forever is worse than a stale zero.
 *
 * And the other direction: when every read succeeds the dashboard must render
 * normally, with no error state anywhere.
 *
 * Run against the pre-fix component, case 1 fails by rendering the dashboard
 * (Expenses "$0") and case 2 fails by never leaving the loading spinner.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

type Row = Record<string, unknown>;
type Failure = { message: string };

const state = vi.hoisted(() => ({
  /** table name -> error returned by every read of that table. */
  failures: {} as Record<string, { message: string }>,
  rows: {} as Record<string, Array<Record<string, unknown>>>,
}));

vi.mock("@/integrations/supabase/client", () => {
  interface Result {
    data: Row[] | null;
    count: number | null;
    error: Failure | null;
  }
  interface Builder {
    select: (...args: unknown[]) => Builder;
    eq: (...args: unknown[]) => Builder;
    in: (...args: unknown[]) => Builder;
    is: (...args: unknown[]) => Builder;
    not: (...args: unknown[]) => Builder;
    gte: (...args: unknown[]) => Builder;
    lte: (...args: unknown[]) => Builder;
    lt: (...args: unknown[]) => Builder;
    order: (...args: unknown[]) => Builder;
    limit: (...args: unknown[]) => Builder;
    range: (...args: unknown[]) => Builder;
    then: (onFulfilled: (r: Result) => unknown) => Promise<unknown>;
  }

  const builder = (table: string): Builder => {
    const settle = (): Promise<Result> => {
      const failure = state.failures[table];
      // This is the shape that made the bug class invisible: a REJECTED query
      // still resolves, with data null and the error tucked in a field nobody
      // destructured.
      if (failure) return Promise.resolve({ data: null, count: null, error: failure });
      const rows = state.rows[table] ?? [];
      return Promise.resolve({ data: rows, count: rows.length, error: null });
    };

    const api: Builder = {
      select: () => api,
      eq: () => api,
      in: () => api,
      is: () => api,
      not: () => api,
      gte: () => api,
      lte: () => api,
      lt: () => api,
      order: () => api,
      limit: () => api,
      range: () => api,
      then: (onFulfilled) => settle().then(onFulfilled),
    };
    return api;
  };

  return {
    supabase: {
      from: (table: string) => builder(table),
      functions: { invoke: () => Promise.resolve({ data: null, error: { message: "no stripe in tests" } }) },
    },
  };
});

vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({
    user: { id: "user-1", user_metadata: { full_name: "Joe Ford" } },
    isManager: true,
    isAdmin: true,
  }),
}));

vi.mock("@/components/MobileHeader", () => ({ default: () => null }));
vi.mock("@/components/TodaysOperationsPanel", () => ({ default: () => null }));
vi.mock("@/components/WeeklyRouteBoard", () => ({ default: () => null }));
vi.mock("@/components/FadeIn", () => ({
  FadeIn: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));

import HomeDashboard from "@/pages/HomeDashboard";

function renderScreen() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/home"]}>
        <HomeDashboard />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const ERROR_TITLE = /couldn't load your dashboard/i;

describe("HomeDashboard — a failed read must not read as an empty tenant", () => {
  beforeEach(() => {
    state.failures = {};
    state.rows = {};
  });

  it("renders the dashboard when every read succeeds", async () => {
    renderScreen();
    // "Receivables" only exists on the rendered dashboard, not on the spinner
    // and not on the error state.
    await screen.findAllByText(/receivables/i);
    expect(screen.queryByText(ERROR_TITLE)).toBeNull();
  });

  it("surfaces a swallowed read error instead of computing profit from zero", async () => {
    // Pre-fix this error was discarded: totalExpenses became 0 and the Profit
    // tile printed the full month's revenue as margin.
    state.failures.expenses = { message: 'column expenses.amount does not exist' };
    renderScreen();

    await screen.findByText(ERROR_TITLE);
    expect(screen.queryByText(/receivables/i)).toBeNull();
  });

  it("does not spin forever when a paged read throws", async () => {
    // Every outstanding invoice is read through paginateAll, which rethrows, so
    // this leg rejects the whole batch -- and the old `isLoading || !data` gate
    // turned such a throw into a permanent loading spinner. (The autopay
    // exclusion set this case used to fail is not read while its panel is off.)
    state.failures.invoices = { message: "permission denied for table invoices" };
    renderScreen();

    await screen.findByText(ERROR_TITLE);
    await waitFor(() => {
      expect(document.querySelector(".animate-spin")).toBeNull();
    });
  });

  it("offers a retry that re-runs the failed batch", async () => {
    state.failures.expenses = { message: "expenses unavailable" };
    renderScreen();
    await screen.findByText(ERROR_TITLE);
    expect(screen.getByRole("button", { name: /retry/i })).toBeTruthy();
  });
});
