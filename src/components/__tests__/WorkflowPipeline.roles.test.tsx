/**
 * Quotes, Invoices and Payments send every role below dispatcher back to Home,
 * so Home must not print those pages' dollar totals to them either (XC-17).
 * A technician keeps the pipeline and its counts; owners and dispatchers keep
 * the dollars.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

const auth = vi.hoisted(() => ({
  state: { user: { id: "user-1" }, isAdmin: false, isManager: false },
}));

// Every key the parser requires, with money large enough to abbreviate.
const SUMMARY = {
  work_orders: { new: 49, triaged: 12, overdue: 3 },
  quotes: {
    approved_count: 59,
    approved_cents: 24_400_000,
    draft_count: 40,
    draft_cents: 1_250_000,
    awaiting_count: 71,
    awaiting_cents: 34_120_000,
  },
  jobs: {
    requires_invoicing_count: 75,
    requires_invoicing_cents: 6_837_500,
    active_count: 99,
    active_cents: 8_353_500,
    unscheduled_count: 47,
    unscheduled_cents: 4_434_000,
  },
  invoices: {
    awaiting_count: 269,
    awaiting_cents: 10_800_000,
    draft_count: 8,
    draft_cents: 96_000,
    past_due_count: 198,
    past_due_cents: 7_380_000,
  },
};

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: () => Promise.resolve({ data: SUMMARY, error: null }) },
}));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => auth.state }));

import WorkflowPipeline from "@/components/WorkflowPipeline";

function renderPipeline() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/home"]}>
        <WorkflowPipeline />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("WorkflowPipeline by role", () => {
  beforeEach(() => {
    auth.state = { user: { id: "user-1" }, isAdmin: false, isManager: false };
  });

  it("a technician gets the counts and no dollars", async () => {
    renderPipeline();

    await screen.findByRole("link", { name: "Approved: 59 Quotes" });
    expect(screen.getByRole("link", { name: "Awaiting payment: 269 Invoices" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "New: 49 Work Orders" })).toBeTruthy();

    for (const link of screen.getAllByRole("link")) {
      expect(link.getAttribute("aria-label") ?? "").not.toContain("$");
      expect(link.textContent ?? "").not.toContain("$");
    }
    expect(screen.queryByText(/\$/)).toBeNull();
  });

  it.each([
    ["an owner", { isAdmin: true, isManager: false }],
    ["a dispatcher", { isAdmin: false, isManager: true }],
  ])("%s gets the dollars", async (_who, roles) => {
    auth.state = { user: { id: "user-1" }, ...roles };
    renderPipeline();

    await screen.findByRole("link", { name: "Approved: 59 Quotes, $244k" });
    expect(screen.getByRole("link", { name: "Awaiting payment: 269 Invoices, $108k" })).toBeTruthy();
  });
});
