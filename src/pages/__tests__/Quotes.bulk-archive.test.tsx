/**
 * BULK ARCHIVE ON THE QUOTES LIST.
 *
 * XC-02. Archive set status 'expired' on every selected quote whatever its
 * status, so a quote that had become a job lost 'converted', its page offered
 * Convert to Job again, and one quote could make a second job. The update is
 * now fenced in the database to quotes that are not converted, and the toast
 * counts what was really archived.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { fakeSupabase, ok, type Row } from "@/test/fake-supabase";

vi.mock("@/integrations/supabase/client", async () => ({
  supabase: (await import("@/test/fake-supabase")).fakeSupabase.client,
}));
vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({ isAdmin: true, isManager: false, user: { id: "user-1" }, companyId: "co-1" }),
}));
vi.mock("@/hooks/usePermissions", () => ({ usePermissions: () => ({ hasPermission: () => true }) }));
vi.mock("@/lib/route-techs", () => ({ fetchRouteTechs: async () => [] }));

const QUOTES = vi.hoisted(() => [
  {
    id: "q-sent",
    quote_number: 7,
    subject: "Heater repair",
    status: "sent",
    converted_at: null,
    created_by: "user-1",
    created_at: "2026-09-02T12:00:00Z",
    amount_total: 40000,
    customers: { name: "Jane Homeowner", email: null },
    locations: null,
  },
  {
    id: "q-converted",
    quote_number: 8,
    subject: "Pool resurfacing",
    status: "converted",
    converted_at: "2026-09-04T12:00:00Z",
    created_by: "user-1",
    created_at: "2026-09-01T12:00:00Z",
    amount_total: 250000,
    customers: { name: "John Homeowner", email: null },
    locations: null,
  },
]);
vi.mock("@/lib/paginate", () => ({ paginateAll: async () => QUOTES }));

const toasts = vi.hoisted(() => ({ calls: [] as Array<Record<string, unknown>> }));
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: (t: Record<string, unknown>) => toasts.calls.push(t) }),
  toast: (t: Record<string, unknown>) => toasts.calls.push(t),
}));

import Quotes from "@/pages/Quotes";

function renderList() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/quotes"]}>
        <Quotes />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  fakeSupabase.reset();
  toasts.calls = [];
  // The database leaves the converted quote alone, so only the sent one comes back.
  fakeSupabase.respond((call) => (call.op === "update" ? ok([{ id: "q-sent" }]) : ok([])));
});

describe("Quotes bulk Archive (XC-02)", () => {
  it("bulk Archive fences out converted quotes in the database and says how many it skipped", async () => {
    const user = userEvent.setup();
    renderList();
    await waitFor(() => expect(screen.getAllByText("Pool resurfacing").length).toBeGreaterThan(0));

    // The header checkbox selects every listed quote, the converted one included.
    await user.click(screen.getAllByRole("checkbox")[0]);
    await user.click(await screen.findByRole("button", { name: /^Archive$/ }));

    await waitFor(() => expect(fakeSupabase.writes("quotes")).toHaveLength(1));
    const [update] = fakeSupabase.writes("quotes");
    expect(update.payload).toEqual({ status: "expired" });
    const filters = update.filters.map((f) => [f.method, ...f.args]);
    const inIds = filters.find((f) => f[0] === "in");
    expect(inIds?.[1]).toBe("id");
    expect([...(inIds?.[2] as string[])].sort()).toEqual(["q-converted", "q-sent"]);
    expect(filters).toEqual(
      expect.arrayContaining([
        ["neq", "status", "converted"],
        ["is", "converted_at", null],
      ]),
    );
    expect(update.columns).toBe("id");

    await waitFor(() => expect(toasts.calls.length).toBeGreaterThan(0));
    const toast = toasts.calls[0] as Row;
    expect(toast.title).toBe("1 quote(s) archived");
    expect(String(toast.description)).toMatch(/^1 not archived/);
  });
});
