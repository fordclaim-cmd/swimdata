/**
 * The job page's "Job history" button opens ActivityFeedSheet. The sheet used
 * to take no job at all, so it read the whole company's latest 100 activity
 * rows under the heading "Activity Feed", and it also applied the viewer's
 * Customize Feed switches, so someone who had switched Jobs off saw an empty
 * history. With an entity the read is filtered to that job, the heading says
 * so, and the company-feed preferences do not apply. Without one (the top
 * bar's feed) nothing changes.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

const state = vi.hoisted(() => ({
  /** Every filter call made on an activity_log read, as [column, value]. */
  activityEqs: [] as Array<[string, unknown]>,
  activityRows: [] as Array<Record<string, unknown>>,
}));

vi.mock("@/integrations/supabase/client", () => {
  type Result = { data: unknown[]; error: null };
  interface Builder {
    select: (...args: unknown[]) => Builder;
    eq: (column: string, value: unknown) => Builder;
    order: (...args: unknown[]) => Builder;
    limit: (...args: unknown[]) => Builder;
    then: (onFulfilled: (r: Result) => unknown) => Promise<unknown>;
  }
  const builder = (table: string): Builder => {
    const api: Builder = {
      select: () => api,
      eq: (column, value) => {
        if (table === "activity_log") state.activityEqs.push([column, value]);
        return api;
      },
      order: () => api,
      limit: () => api,
      then: (onFulfilled) =>
        Promise.resolve({ data: table === "activity_log" ? state.activityRows : [], error: null }).then(onFulfilled),
    };
    return api;
  };
  return { supabase: { from: (table: string) => builder(table) } };
});

vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "U1" } }),
}));

import ActivityFeedSheet from "@/components/ActivityFeedSheet";

function renderSheet(entity?: { type: "job"; id: string }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ActivityFeedSheet open onOpenChange={() => {}} entity={entity} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const JOB_ROW = {
  id: "A1",
  user_id: "U1",
  entity_type: "job",
  entity_id: "J1",
  entity_label: "Green pool cleanup",
  action: "updated",
  metadata: {},
  created_at: "2026-09-20T12:00:00.000Z",
};

beforeEach(() => {
  state.activityEqs = [];
  state.activityRows = [JOB_ROW];
  localStorage.clear();
});

describe("ActivityFeedSheet for one job", () => {
  it("reads only that job's activity and calls itself Job history", async () => {
    renderSheet({ type: "job", id: "J1" });
    expect(await screen.findByRole("heading", { name: "Job history" })).toBeInTheDocument();
    await screen.findByText("Green pool cleanup");
    expect(state.activityEqs).toEqual(
      expect.arrayContaining([
        ["entity_type", "job"],
        ["entity_id", "J1"],
      ]),
    );
    expect(screen.queryByRole("button", { name: "Customize Feed" })).toBeNull();
  });

  it("keeps the company feed unfiltered when no entity is given", async () => {
    renderSheet();
    expect(await screen.findByRole("heading", { name: "Activity Feed" })).toBeInTheDocument();
    await screen.findByText("Green pool cleanup");
    expect(state.activityEqs).toEqual([]);
    expect(screen.getByRole("button", { name: "Customize Feed" })).toBeInTheDocument();
  });

  it("still lists the job's history when the viewer switched Jobs off in Customize Feed", async () => {
    localStorage.setItem("activity_feed_categories_v1", JSON.stringify({ jobs: false }));
    renderSheet({ type: "job", id: "J1" });
    expect(await screen.findByText("Green pool cleanup")).toBeInTheDocument();
  });

  it("says the job has no history yet rather than that the company has no activity", async () => {
    state.activityRows = [];
    renderSheet({ type: "job", id: "J1" });
    await waitFor(() => expect(screen.getByText("No history for this job yet")).toBeInTheDocument());
  });
});
