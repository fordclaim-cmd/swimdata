/**
 * A QUOTE MADE FROM A WORK ORDER SAYS WHEN THE WORK ORDER IS STILL OPEN.
 *
 * XC-26. The first save marked the work order converted with an update whose
 * error and row count were thrown away, then said "Quote saved as draft". A
 * refused update left the work order open, where anyone could convert it into
 * a second quote, and nobody was told. The update now reads back the row it
 * changed, and when none came back the save's last word is a warning. It must
 * be the LAST toast: only one is shown at a time (TOAST_LIMIT = 1).
 *
 * Rendered against a recording fake client (src/test/fake-supabase.ts).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { failed, fakeSupabase, ok, type FakeCall, type FakeResult, type Row } from "@/test/fake-supabase";

vi.mock("@/integrations/supabase/client", async () => ({
  supabase: (await import("@/test/fake-supabase")).fakeSupabase.client,
}));
vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({ isAdmin: true, isManager: false, user: { id: "user-1" }, companyId: "co-1" }),
}));
vi.mock("@/lib/company", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/company")>()),
  useCompanyIdentity: () => ({ name: "Test Pools" }),
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/lib/activity-log", () => ({ logActivity: () => undefined }));
vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => () => undefined,
}));
const toasts = vi.hoisted(() => ({ calls: [] as Array<Record<string, unknown>> }));
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: (t: Record<string, unknown>) => toasts.calls.push(t) }),
  toast: (t: Record<string, unknown>) => toasts.calls.push(t),
}));
vi.mock("@/components/QuoteSmsDialog", () => ({ default: () => null }));
vi.mock("@/components/QuoteEmailDialog", () => ({ default: () => null }));

import QuoteCreate from "@/pages/QuoteCreate";

function serve(workOrderUpdate: FakeResult) {
  fakeSupabase.respond((call: FakeCall) => {
    const { table, op } = call;
    if (op === "select") {
      if (table === "customers") return ok([{ id: "0c1c1c1c-0000-4000-8000-000000000001", name: "Jane Homeowner", email: "jane@example.com", phone: null }]);
      if (table === "company_settings") return ok({ company_name: "Test Pools", email: "office@test" });
      if (table === "document_settings") return ok(null);
      return ok([]);
    }
    if (op === "insert" && table === "quotes") return ok({ id: "q1" });
    if (op === "insert" && table === "quote_line_items") return ok((call.payload as Row[]).map((_, i) => ({ id: `li-${i}` })));
    if (op === "update" && table === "work_orders") return workOrderUpdate;
    return ok(call.columns ? [{ id: "q1" }] : null);
  });
}

async function saveNewQuote() {
  const user = userEvent.setup();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/quotes/new?customer=0c1c1c1c-0000-4000-8000-000000000001&requestId=wo-1"]}>
        <Routes>
          <Route path="/quotes/new" element={<QuoteCreate />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByText("Jane Homeowner");
  await user.type(screen.getByPlaceholderText("Search or type product/service name"), "Pump");
  await user.click(screen.getByPlaceholderText("Title"));
  const [unitPrice] = screen.getAllByPlaceholderText("0.00");
  await user.type(unitPrice, "20.00");
  await user.tab();
  await user.click(screen.getByRole("button", { name: "Save Quote" }));
}

const workOrderUpdates = () => fakeSupabase.writes("work_orders").filter((c) => c.op === "update");
const lastToast = () => toasts.calls[toasts.calls.length - 1];

beforeEach(() => {
  fakeSupabase.reset();
  toasts.calls = [];
});

describe("QuoteCreate from a work order (XC-26)", () => {
  it("a refused 'converted' update: the quote is saved, and the last word is that the work order is still open", async () => {
    serve(failed("permission denied for table work_orders"));
    await saveNewQuote();

    await waitFor(() => expect(workOrderUpdates()).toHaveLength(1));
    await waitFor(() => expect(toasts.calls.length).toBeGreaterThan(0));
    expect(fakeSupabase.writes("quote_line_items")).toHaveLength(1);
    expect(lastToast()).toMatchObject({ title: "Quote saved, but the work order is still open", variant: "destructive" });
    expect(toasts.calls.map((t) => t.title)).not.toContain("Quote saved as draft");
  });

  it("an update that changed no row is the same warning", async () => {
    serve(ok([]));
    await saveNewQuote();

    await waitFor(() => expect(toasts.calls.length).toBeGreaterThan(0));
    expect(lastToast()).toMatchObject({ title: "Quote saved, but the work order is still open", variant: "destructive" });
  });

  it("a converted work order: 'Quote saved as draft', and the update read back its row", async () => {
    serve(ok([{ id: "wo-1" }]));
    await saveNewQuote();

    await waitFor(() => expect(toasts.calls.length).toBeGreaterThan(0));
    expect(lastToast()).toMatchObject({ title: "Quote saved as draft" });
    expect(workOrderUpdates()[0]).toMatchObject({ payload: { status: "converted" }, columns: "id" });
  });
});
