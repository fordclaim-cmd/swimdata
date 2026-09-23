/**
 * THE QUOTE PAGE'S "PRINT OR SAVE PDF".
 *
 * QT-31. It printed the raw "[OPTIONAL] " prefix and left out the company, the
 * contract and the required deposit.
 *
 * XC-28. In the iOS app window.open gives no window, and the entry returned
 * without printing, sharing or saying anything; on the web a popup blocker
 * did the same. The app now shares the document as a file, and a blocked
 * window is reported.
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
vi.mock("@/lib/route-techs", () => ({ fetchRouteTechs: async () => [] }));
vi.mock("@/lib/company", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/company")>()),
  useCompanyIdentity: () => ({ name: "Test Pools" }),
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/components/DocumentCompanyHeader", () => ({ DocumentCompanyHeader: () => null }));
vi.mock("@/components/RecordProvenance", () => ({ RecordProvenance: () => null }));
vi.mock("@/lib/activity-log", () => ({ logActivity: () => undefined }));

const h = vi.hoisted(() => ({ native: false, saveBlob: vi.fn(), toasts: [] as Array<Record<string, unknown>> }));
vi.mock("@/lib/native", () => ({ isNative: () => h.native, nativePlatform: () => (h.native ? "ios" : "web") }));
vi.mock("@/lib/save-file", () => ({ saveBlob: h.saveBlob }));
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: (t: Record<string, unknown>) => h.toasts.push(t) }),
  toast: (t: Record<string, unknown>) => h.toasts.push(t),
}));

import QuoteDetail from "@/pages/QuoteDetail";

const QUOTE: Row = {
  id: "q-1",
  quote_number: 42,
  subject: "Heater install",
  status: "draft",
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
  sent_at: null,
  notes: null,
  internal_notes: null,
  contract_text: "Work is warranted for one year.",
  customers: { name: "Jane Homeowner", email: "jane@example.com", phone: null },
  locations: null,
};

const LINES: Row[] = [
  { id: "li-1", quote_id: "q-1", description: "Heater: install", quantity: 1, unit_amount: 40000, amount: 40000, sort_order: 0, product_id: null, image_url: null },
  { id: "li-2", quote_id: "q-1", description: "[OPTIONAL] Cover: solar blanket", quantity: 1, unit_amount: 9900, amount: 9900, sort_order: 1, product_id: null, image_url: null },
];

function servePage() {
  fakeSupabase.respond((call) => {
    if (call.op !== "select") return ok(null);
    if (call.table === "quotes") return ok(QUOTE);
    if (call.table === "quote_line_items") return ok(LINES);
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

async function pressPrint() {
  const user = userEvent.setup();
  renderPage();
  await screen.findAllByText("Heater");
  await user.click(screen.getAllByRole("button", { name: "More" })[0]);
  await user.click(await screen.findByRole("menuitem", { name: "Print or Save PDF" }));
}

beforeEach(() => {
  fakeSupabase.reset();
  servePage();
  h.native = false;
  h.saveBlob.mockReset();
  h.toasts = [];
  vi.restoreAllMocks();
});

describe("QuoteDetail Print or Save PDF (QT-31, XC-28)", () => {
  it("on the web, prints the company, the contract and the deposit, and no '[OPTIONAL] ' prefix", async () => {
    const written: string[] = [];
    const fake = { document: { write: (s: string) => written.push(s), close: vi.fn() }, print: vi.fn() };
    vi.spyOn(window, "open").mockReturnValue(fake as unknown as Window);
    await pressPrint();

    await waitFor(() => expect(fake.print).toHaveBeenCalledTimes(1));
    const html = written.join("");
    expect(html).toContain("Test Pools");
    expect(html).toContain("Work is warranted for one year.");
    expect(html).toContain("Required Deposit: $100.00");
    expect(html).toContain("(Optional)");
    expect(html).not.toContain("[OPTIONAL] ");
  });

  it("on the web, a blocked print window is reported", async () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    await pressPrint();

    await waitFor(() =>
      expect(h.toasts).toContainEqual(expect.objectContaining({ title: "Print window blocked", variant: "destructive" })),
    );
  });

  it("in the iOS app, the quote is shared as a file and no window is opened", async () => {
    h.native = true;
    h.saveBlob.mockResolvedValue(true);
    const open = vi.spyOn(window, "open");
    await pressPrint();

    await waitFor(() => expect(h.saveBlob).toHaveBeenCalledTimes(1));
    expect(h.saveBlob.mock.calls[0][1]).toBe("Quote-042.html");
    expect(open).not.toHaveBeenCalled();
  });
});
