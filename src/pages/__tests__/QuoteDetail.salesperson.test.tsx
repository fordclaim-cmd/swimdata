/**
 * THE QUOTE'S SALES PERSON IS NOT THE PERSON WHO CREATED IT.
 *
 * QT-29. The "Sales person" picker showed and saved quotes.created_by, which
 * means who saved the quote: the Quotes list's "Created by" filter and the
 * record's provenance read it. Picking a sales person rewrote the creator and
 * moved the quote in that filter. The sales person has its own column now,
 * quotes.salesperson_id (migration 20260923120000, held until applied). Until
 * the column exists the row is not offered at all, and created_by is never
 * written by it.
 *
 * Rendered against a recording fake client (src/test/fake-supabase.ts).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { fakeSupabase, ok, type Row } from "@/test/fake-supabase";

vi.mock("@/integrations/supabase/client", async () => ({
  supabase: (await import("@/test/fake-supabase")).fakeSupabase.client,
}));
vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({ isAdmin: true, isManager: false, user: { id: "user-1" }, companyId: "co-1" }),
}));
vi.mock("@/lib/route-techs", () => ({
  fetchRouteTechs: async () => [
    { user_id: "mgr-1", full_name: "Mia Manager" },
    { user_id: "user-1", full_name: "Owen Owner" },
  ],
}));
vi.mock("@/lib/company", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/company")>()),
  useCompanyIdentity: () => ({ name: "Test Pools" }),
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/components/DocumentCompanyHeader", () => ({ DocumentCompanyHeader: () => null }));
vi.mock("@/components/RecordProvenance", () => ({ RecordProvenance: () => null }));
vi.mock("@/lib/activity-log", () => ({ logActivity: () => undefined }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: () => undefined }), toast: () => undefined }));

import QuoteDetail from "@/pages/QuoteDetail";

const QUOTE: Row = {
  id: "q-1",
  quote_number: 42,
  subject: "Pump rebuild",
  status: "draft",
  customer_id: "cust-1",
  property_id: null,
  created_by: "user-1",
  created_at: "2026-09-01T12:00:00Z",
  amount_total: 15000,
  discount_amount: 0,
  tax_rate: 0,
  deposit_mode: null,
  deposit_type: null,
  deposit_value: null,
  deposit_paid_cents: 0,
  sent_at: null,
  notes: null,
  internal_notes: null,
  contract_text: null,
  customers: { name: "Jane Homeowner", email: "jane@example.com", phone: null },
  locations: null,
};

function servePage(quote: Row) {
  fakeSupabase.respond((call) => {
    if (call.op === "select") {
      if (call.table === "quotes") return ok(quote);
      if (call.table === "document_settings") return ok(null);
      if (call.table === "company_settings") return ok({ company_name: "Test Pools", email: "office@test" });
      return ok([]);
    }
    return ok(call.columns ? [{ id: "q-1" }] : null);
  });
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/quotes/q-1"]}>
        <Routes>
          <Route path="/quotes/:id" element={<QuoteDetail />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const quoteUpdates = () => fakeSupabase.writes("quotes").filter((c) => c.op === "update");

beforeEach(() => {
  fakeSupabase.reset();
  // Radix Select measures and scrolls; jsdom has neither.
  Element.prototype.scrollIntoView = () => undefined;
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.releasePointerCapture = () => undefined;
});

describe("QuoteDetail sales person (QT-29)", () => {
  it("choosing a sales person writes salesperson_id only, never created_by", async () => {
    servePage({ ...QUOTE, salesperson_id: null });
    const user = userEvent.setup();
    renderPage();

    await screen.findByText("Sales person");
    const picker = await screen.findByRole("combobox");
    await user.click(picker);
    await user.click(await screen.findByRole("option", { name: /Mia Manager/ }));

    await waitFor(() => expect(quoteUpdates()).toHaveLength(1));
    expect(quoteUpdates()[0].payload).toEqual({ salesperson_id: "mgr-1" });
  });

  it("before the migration (no salesperson_id on the row) the row is not offered and created_by is not written", async () => {
    servePage(QUOTE);
    renderPage();

    await screen.findAllByText("Pump rebuild");
    await screen.findByText("Created");
    expect(screen.queryByText("Sales person")).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(quoteUpdates().filter((c) => "created_by" in (c.payload as Row))).toEqual([]);
  });

  it("shows the sales person from salesperson_id, not the creator", async () => {
    servePage({ ...QUOTE, status: "sent", salesperson_id: "mgr-1" });
    renderPage();

    await screen.findByText("Sales person");
    expect(await screen.findByText("Mia Manager")).toBeTruthy();
    expect(screen.queryByText("Owen Owner")).toBeNull();
  });
});
