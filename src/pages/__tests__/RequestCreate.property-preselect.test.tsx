/**
 * New Work Order opened from a client (/requests/new?customer=<id>).
 *
 * The form set only the client, so a client with a pool got a work order with
 * no property and the client's billing address snapshotted in its place, and
 * the trigger called every such client '(Lead)'. The fix preselects the
 * client's only active property and labels a lead by customers.status.
 *
 * The stale-cache case can only be reached here: every e2e page load starts
 * with an empty query cache. ['all-locations'] refetches on mount, but the list
 * cached on an earlier visit to the form is handed back while that read runs
 * (gcTime is 15 minutes), and adding a pool on a client's page does not
 * invalidate it. A preselect that trusted that list would pick the old single
 * pool for a client who now has two.
 *
 * So is the window after a failed read, while the retry Save starts is still
 * running: React Query puts a query that has never held data back to pending
 * with no error, so neither isError nor isFetchedAfterMount tells that window
 * apart from a read that landed with no pools.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

type Row = Record<string, unknown>;
type Rows = Array<Record<string, unknown>>;
interface Result {
  data: Row[] | null;
  error: { message: string } | null;
}

const state = vi.hoisted(() => ({
  customers: [] as Array<Record<string, unknown>>,
  /** Resolves the locations read, to its rows or to the error it fails with; replaced per test. */
  locations: Promise.resolve([] as Array<Record<string, unknown>> | { message: string }),
}));

vi.mock("@/integrations/supabase/client", () => {
  interface Builder {
    select: (...args: unknown[]) => Builder;
    eq: (...args: unknown[]) => Builder;
    in: (...args: unknown[]) => Builder;
    is: (...args: unknown[]) => Builder;
    order: (...args: unknown[]) => Builder;
    limit: (...args: unknown[]) => Builder;
    range: (from: number, to: number) => Builder;
    then: (onFulfilled: (r: Result) => unknown) => Promise<unknown>;
  }
  const builder = (table: string): Builder => {
    let from = 0;
    let to = Number.MAX_SAFE_INTEGER;
    const settle = async (): Promise<Result> => {
      const rows = table === "customers" ? state.customers : table === "locations" ? await state.locations : [];
      if (!Array.isArray(rows)) return { data: null, error: rows };
      return { data: rows.slice(from, to + 1), error: null };
    };
    const api: Builder = {
      select: () => api,
      eq: () => api,
      in: () => api,
      is: () => api,
      order: () => api,
      limit: () => api,
      range: (f, t) => {
        from = f;
        to = t;
        return api;
      },
      then: (onFulfilled) => settle().then(onFulfilled),
    };
    return api;
  };
  return { supabase: { from: (table: string) => builder(table) } };
});

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "u-1" } }) }));
vi.mock("@/lib/route-techs", () => ({ fetchRouteTechs: async () => [] }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/lib/activity-log", () => ({ logActivity: () => undefined }));
vi.mock("@/components/WorkOrderCustomFields", () => ({
  useRequestFieldDefs: () => ({ data: [] }),
  RequestCustomFieldInputs: () => null,
  defaultsFor: () => ({}),
  isFieldEmpty: () => false,
  saveRequestCustomFields: async () => undefined,
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import RequestCreate from "@/pages/RequestCreate";

const CLIENT = {
  id: "c-1",
  name: "Client One",
  email: null,
  phone: null,
  address: "1 Billing Way",
  city: "Jupiter",
  state: "FL",
  zip: "33458",
  status: "active",
  // Converting a lead sets status 'active' and leaves this column behind.
  lead_pipeline_status: "won",
};
const POOL_A = { id: "p-1", name: "Pool A", address: "2 Pool Rd", city: "Jupiter", state: "FL", zip: "33458", customer_id: "c-1", active: true };
const POOL_B = { id: "p-2", name: "Pool B", address: "3 Spa Ln", city: "Jupiter", state: "FL", zip: "33458", customer_id: "c-1", active: true };

function held(): { promise: Promise<Rows>; release: (rows: Rows) => void } {
  let release: (rows: Rows) => void = () => undefined;
  const promise = new Promise<Rows>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

function renderForm(client: QueryClient) {
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/requests/new?customer=c-1"]}>
        <RequestCreate />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const freshClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

beforeEach(() => {
  state.customers = [CLIENT];
  state.locations = Promise.resolve([]);
});

describe("New Work Order from a client", () => {
  it("a fresh read with one active pool picks it", async () => {
    state.locations = Promise.resolve([POOL_A]);
    renderForm(freshClient());
    expect(await screen.findByText("Client One — Pool A")).toBeInTheDocument();
  });

  it("a client who is not a lead is not labelled a lead", async () => {
    renderForm(freshClient());
    await waitFor(() => expect(screen.getAllByText(/Client One/).length).toBeGreaterThan(0));
    expect(screen.queryByText(/\(Lead\)/)).toBeNull();
    expect(screen.getAllByText("Client One").length).toBeGreaterThan(0);
  });

  it("a cached pool list never picks the pool", async () => {
    const client = freshClient();
    client.setQueryData(["all-locations"], [POOL_A]);
    const read = held();
    state.locations = read.promise;
    renderForm(client);

    await waitFor(() => expect(screen.getAllByText(/Client One/).length).toBeGreaterThan(0));
    expect(screen.queryByText("Client One — Pool A")).toBeNull();

    const before = client.getQueryState(["all-locations"])?.dataUpdateCount ?? 0;
    await act(async () => {
      read.release([POOL_A, POOL_B]);
    });
    await waitFor(() => expect(client.getQueryState(["all-locations"])?.dataUpdateCount ?? 0).toBeGreaterThan(before));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    // Two pools now: nothing is guessed.
    expect(screen.queryByText("Client One — Pool A")).toBeNull();
    expect(screen.queryByText("Client One — Pool B")).toBeNull();
  });

  it("a failed read decides nothing, and neither does the retry while it runs; the pool is picked when the retry lands", async () => {
    const client = freshClient();
    state.locations = Promise.resolve({ message: "locations read failed" });
    renderForm(client);
    await waitFor(() => expect(client.getQueryState(["all-locations"])?.status).toBe("error"));

    // The retry Save starts after a failed read, held open.
    const retry = held();
    state.locations = retry.promise;
    let retrying: Promise<unknown> = Promise.resolve();
    await act(async () => {
      retrying = client.refetchQueries({ queryKey: ["all-locations"] });
    });
    await waitFor(() => expect(client.getQueryState(["all-locations"])?.fetchStatus).toBe("fetching"));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(screen.queryByText("Client One — Pool A")).toBeNull();

    await act(async () => {
      retry.release([POOL_A]);
      await retrying;
    });
    expect(await screen.findByText("Client One — Pool A")).toBeInTheDocument();
  });
});
