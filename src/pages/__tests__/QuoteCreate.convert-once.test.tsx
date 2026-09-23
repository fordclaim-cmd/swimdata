/**
 * Convert to Quote saves at most one quote per work order (XC-11), and a typed
 * customer=null link asks for a client instead of posting it (WO-09).
 *
 * The detail page's menu hides Convert once a work order is converted, but a
 * stale tab, a second tab or a typed /quotes/new?requestId= never sees that
 * menu. The fresh read QuoteCreate makes just before its insert is the only
 * fence, so these cases render the real form over the REAL conversion check
 * (@/lib/work-order-convertible is not mocked) and assert on the writes the form
 * makes. The control case (q1) proves the harness reaches an insert, so a
 * broken harness reads as a failure rather than a pass.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";

vi.mock("@/integrations/supabase/client", async () => (await import("@/test/fake-supabase-db")).fakeClientModule());

const toast = vi.hoisted(() => vi.fn());

vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({ isAdmin: true, isManager: false, user: { id: "user-1" }, companyId: "company-1", role: "admin" }),
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }), toast }));
vi.mock("@/lib/company", () => ({ useCompanyIdentity: () => ({ name: "Test Pools", source: null, loading: false }) }));
vi.mock("@/hooks/use-products-services", () => ({
  useProductsServices: () => ({ data: [] }),
  useInvalidateProductsServices: () => () => undefined,
  productPrice: () => 0,
}));
vi.mock("@/lib/activity-log", () => ({ logActivity: () => undefined }));
vi.mock("@/components/QuoteSmsDialog", () => ({ default: () => null }));
vi.mock("@/components/QuoteEmailDialog", () => ({ default: () => null }));
vi.mock("@/components/ClientPreviewDialog", () => ({ ClientPreviewDialog: () => null }));
vi.mock("@/components/LineItemPickerSheet", () => ({ default: () => null }));
vi.mock("@/components/ProductServicePicker", () => ({ default: () => null }));
vi.mock("@/components/CustomerCombobox", () => ({ default: () => <div>client picker</div> }));

import { fakeDb, resetFakeDb } from "@/test/fake-supabase-db";
import QuoteCreate from "@/pages/QuoteCreate";

const CLIENT = "11111111-2222-4333-8444-555555555555";
const WO = "0b7a1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d";
const ORPHAN = "9f8e7d6c-5b4a-4938-8271-605f4e3d2c1b";

const workOrder = (id: string, status: string, customerId: string | null) => ({
  id,
  status,
  title: `Heater ${id.slice(0, 4)} will not fire`,
  description: "Came on cold.",
  customer_id: customerId,
  property_id: null,
});

function seed(opts: { status?: string; quotes?: Array<Record<string, unknown>>; jobs?: Array<Record<string, unknown>> } = {}) {
  resetFakeDb({
    work_orders: [workOrder(WO, opts.status ?? "new", CLIENT), workOrder(ORPHAN, "new", null)],
    quotes: opts.quotes ?? [],
    jobs: opts.jobs ?? [],
    customers: [{ id: CLIENT, name: "Client One", email: null, phone: null }],
  });
}

function renderForm(search: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/quotes/new?${search}`]}>
        <Routes>
          <Route path="/quotes/new" element={<QuoteCreate />} />
          <Route path="/quotes" element={<p>quotes list</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** Wait for the work order to prefill the form, name the one line, and press Save Quote. */
async function fillAndSave(expectedTitle: string) {
  await waitFor(() => expect(screen.getAllByPlaceholderText("Title")[0]).toHaveValue(expectedTitle));
  fireEvent.change(screen.getAllByPlaceholderText("Search or type product/service name")[0], {
    target: { value: "Heater diagnostic" },
  });
  fireEvent.click(screen.getByRole("button", { name: /Save Quote/ }));
}

const quoteInserts = () => fakeDb.inserts.filter((i) => i.table === "quotes");

beforeEach(() => {
  toast.mockClear();
  seed();
});

describe("Convert to Quote saves one quote per work order", () => {
  it("(q1) an open work order saves its quote, after checking it", async () => {
    renderForm(`customer=${CLIENT}&requestId=${WO}`);
    await fillAndSave(workOrder(WO, "new", CLIENT).title);
    await screen.findByText("quotes list");
    expect(quoteInserts()).toHaveLength(1);
    expect(quoteInserts()[0].values).toMatchObject({ work_order_id: WO, customer_id: CLIENT });
    const checked = fakeDb.log.indexOf("work_orders:select:status");
    const inserted = fakeDb.log.indexOf("quotes:insert");
    expect(checked, "the work order was never re-read before the quote insert").toBeGreaterThanOrEqual(0);
    expect(checked).toBeLessThan(inserted);
  });

  it("(q2) a work order marked converted saves nothing and says so", async () => {
    seed({ status: "converted" });
    renderForm(`customer=${CLIENT}&requestId=${WO}`);
    await fillAndSave(workOrder(WO, "converted", CLIENT).title);
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({ title: "This work order was already converted", variant: "destructive" }),
      ),
    );
    expect(quoteInserts()).toEqual([]);
    await waitFor(() => expect(screen.getByRole("button", { name: /Save Quote/ })).toBeEnabled());
  });

  it("(q3) an open work order that already has a quote saves nothing and names the quote", async () => {
    seed({ quotes: [{ id: "q-12", quote_number: 12, work_order_id: WO }] });
    renderForm(`customer=${CLIENT}&requestId=${WO}`);
    await fillAndSave(workOrder(WO, "new", CLIENT).title);
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: expect.stringContaining("Quote #12") })),
    );
    expect(quoteInserts()).toEqual([]);
  });

  it("(q4) a failed status read saves nothing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    fakeDb.failReads.push({ table: "work_orders", columns: "status", error: { message: "read failed" } });
    renderForm(`customer=${CLIENT}&requestId=${WO}`);
    await fillAndSave(workOrder(WO, "new", CLIENT).title);
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Couldn't check the work order" })),
    );
    expect(quoteInserts()).toEqual([]);
  });

  it("(q5) a typed customer=null link for a work order with no client asks for a client", async () => {
    renderForm(`customer=null&requestId=${ORPHAN}`);
    await fillAndSave(workOrder(ORPHAN, "new", null).title);
    expect(await screen.findByText("⚠ Client is required")).toBeInTheDocument();
    expect(quoteInserts()).toEqual([]);
  });
});
