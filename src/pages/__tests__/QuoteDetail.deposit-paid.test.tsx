/**
 * WHAT THE QUOTE PAGE SAYS HAS BEEN PAID TOWARDS ITS DEPOSIT.
 *
 * QT-32. The page read quotes.deposit_paid_cents alone. Collect Deposit, the
 * portal and collect-deposit all reconcile that ledger with the deposit
 * invoices matched to the quote (reconcileDepositPaid): a paid invoice whose
 * ledger credit was lost still counts, and a refunded one lowers the figure.
 * So the quote page said nothing was paid while Collect Deposit said $40 was.
 *
 * Rendered against a recording fake client (src/test/fake-supabase.ts).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { failed, fakeSupabase, ok, type FakeResult, type Row } from "@/test/fake-supabase";

vi.mock("@/integrations/supabase/client", async () => ({
  supabase: (await import("@/test/fake-supabase")).fakeSupabase.client,
}));
vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({ isAdmin: true, isManager: false, user: { id: "user-1" }, companyId: "co-1" }),
}));
vi.mock("@/lib/route-techs", () => ({ fetchRouteTechs: async () => [] }));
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

/** Quote #42: a 25% deposit on $400.00, so $100.00 is required. */
const QUOTE: Row = {
  id: "q-1",
  quote_number: 42,
  subject: "Heater install",
  status: "sent",
  customer_id: "cust-1",
  property_id: null,
  created_by: null,
  created_at: "2026-09-01T12:00:00Z",
  amount_total: 40000,
  discount_amount: 0,
  tax_rate: 0,
  deposit_mode: "deposit",
  deposit_type: "percent",
  deposit_value: 25,
  deposit_paid_cents: 0,
  sent_at: "2026-09-02T12:00:00Z",
  notes: null,
  internal_notes: null,
  contract_text: null,
  customers: { name: "Jane Homeowner", email: "jane@example.com", phone: null },
  locations: null,
};

const LINES: Row[] = [
  { id: "li-1", quote_id: "q-1", description: "Heater: install", quantity: 1, unit_amount: 40000, amount: 40000, sort_order: 0, product_id: null, image_url: null },
];

function servePage(quote: Row, invoices: FakeResult) {
  fakeSupabase.respond((call) => {
    if (call.op !== "select") return ok(null);
    if (call.table === "quotes") return ok(quote);
    if (call.table === "quote_line_items") return ok(LINES);
    if (call.table === "invoices") return invoices;
    if (call.table === "document_settings") return ok(null);
    if (call.table === "company_settings") return ok({ company_name: "Test Pools", email: "office@test" });
    return ok([]);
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

const invoiceReads = () => fakeSupabase.calls.filter((c) => c.table === "invoices" && c.op === "select");

beforeEach(() => {
  fakeSupabase.reset();
});

describe("QuoteDetail deposit paid (QT-32)", () => {
  it("a paid deposit invoice the ledger missed is shown as paid, with what remains", async () => {
    servePage(QUOTE, ok([{ amount_paid: 4000, status: "paid", description: "Deposit for Quote #042 (Q-1)" }]));
    renderPage();

    await waitFor(() => expect(screen.getAllByText("Deposit Paid").length).toBeGreaterThan(0));
    expect(screen.getAllByText("$40.00").length).toBeGreaterThan(0);
    expect(screen.getByText("Deposit Remaining")).toBeTruthy();
    expect(screen.getAllByText("$60.00").length).toBeGreaterThan(0);
    // The same read Collect Deposit makes, so the two screens share it.
    expect(invoiceReads()[0].columns).toBe("amount_paid, status, description");
    expect(invoiceReads()[0].filters).toContainEqual({ method: "ilike", args: ["description", "%Deposit for Quote%"] });
  });

  it("a refunded deposit invoice wins over a ledger that still says paid", async () => {
    servePage(
      { ...QUOTE, deposit_paid_cents: 10000 },
      ok([{ amount_paid: 0, status: "refunded", description: "Deposit for Quote #042 (Q-1)" }]),
    );
    renderPage();

    await screen.findAllByText("Required Deposit");
    await waitFor(() => expect(invoiceReads().length).toBeGreaterThan(0));
    // Let the invoices answer land before asserting on its absence.
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText("Deposit Paid")).toBeNull();
  });

  it("another quote's deposit (#420 on quote #42) is not counted", async () => {
    servePage(QUOTE, ok([{ amount_paid: 4000, status: "paid", description: "Deposit for Quote #420 (ABCDEF12)" }]));
    renderPage();

    await screen.findAllByText("Required Deposit");
    await waitFor(() => expect(invoiceReads().length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText("Deposit Paid")).toBeNull();
  });

  it("when the invoices can't be read, the ledger is shown and the page says it may be out of date", async () => {
    servePage({ ...QUOTE, deposit_paid_cents: 3000 }, failed("statement timeout"));
    renderPage();

    await waitFor(() => expect(screen.getAllByText("Deposit Paid").length).toBeGreaterThan(0));
    expect(screen.getAllByText("$30.00").length).toBeGreaterThan(0);
    expect(await screen.findByText("Deposit invoices couldn't be checked; this may be out of date.")).toBeTruthy();
  });
});
