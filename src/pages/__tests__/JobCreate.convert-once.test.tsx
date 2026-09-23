/**
 * Convert to Job saves at most one job per work order (XC-11), a job in the
 * trash is not a conversion, and a typed customer=null link asks for a client
 * instead of posting it (WO-09).
 *
 * As in QuoteCreate.convert-once, the form is rendered over the REAL conversion
 * check (@/lib/work-order-convertible is not mocked), because the fresh read
 * just before the insert is the only fence a stale tab or a typed URL meets.
 * The control case (j1) proves the harness reaches an insert.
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
vi.mock("@/hooks/use-products-services", () => ({
  useProductsServices: () => ({ data: [] }),
  useInvalidateProductsServices: () => () => undefined,
  productPrice: () => 0,
}));
vi.mock("@/lib/route-techs", () => ({ fetchRouteTechs: async () => [] }));
vi.mock("@/lib/activity-log", () => ({ logActivity: () => undefined }));
vi.mock("@/components/LineItemPickerSheet", () => ({ default: () => null }));
vi.mock("@/components/ProductServicePicker", () => ({ default: () => null }));
vi.mock("@/components/CustomerCombobox", () => ({ default: () => <div>client picker</div> }));

import { fakeDb, resetFakeDb } from "@/test/fake-supabase-db";
import JobCreate from "@/pages/JobCreate";

const CLIENT = "11111111-2222-4333-8444-555555555555";
const WO = "0b7a1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d";
const ORPHAN = "9f8e7d6c-5b4a-4938-8271-605f4e3d2c1b";

const workOrder = (id: string, status: string, customerId: string | null) => ({
  id,
  status,
  title: `Pump ${id.slice(0, 4)} will not prime`,
  description: "Hums, no flow.",
  customer_id: customerId,
  property_id: null,
});

function seed(opts: { status?: string; quotes?: Array<Record<string, unknown>>; jobs?: Array<Record<string, unknown>> } = {}) {
  resetFakeDb({
    work_orders: [workOrder(WO, opts.status ?? "new", CLIENT), workOrder(ORPHAN, "new", null)],
    quotes: opts.quotes ?? [],
    jobs: opts.jobs ?? [],
    customers: [{ id: CLIENT, name: "Client One", email: null, phone: null, address: null, city: null, state: null, zip: null }],
  });
}

function renderForm(search: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/jobs/new?${search}`]}>
        <Routes>
          <Route path="/jobs/new" element={<JobCreate />} />
          <Route path="/jobs" element={<p>jobs list</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function save(expectedTitle: string) {
  await waitFor(() => expect(screen.getAllByPlaceholderText("Title")[0]).toHaveValue(expectedTitle));
  fireEvent.click(screen.getByRole("button", { name: "Save Job" }));
}

const jobInserts = () => fakeDb.inserts.filter((i) => i.table === "jobs");

beforeEach(() => {
  toast.mockClear();
  seed();
});

describe("Convert to Job saves one job per work order", () => {
  it("(j1) an open work order saves its job, after checking it", async () => {
    renderForm(`customer=${CLIENT}&requestId=${WO}`);
    await save(workOrder(WO, "new", CLIENT).title);
    await screen.findByText("jobs list");
    expect(jobInserts()).toHaveLength(1);
    expect(jobInserts()[0].values).toMatchObject({ work_order_id: WO, customer_id: CLIENT });
    const checked = fakeDb.log.indexOf("work_orders:select:status");
    expect(checked, "the work order was never re-read before the job insert").toBeGreaterThanOrEqual(0);
    expect(checked).toBeLessThan(fakeDb.log.indexOf("jobs:insert"));
  });

  it("(j2) an open work order that became a quote saves nothing and points at the quote", async () => {
    seed({ quotes: [{ id: "q-12", quote_number: 12, work_order_id: WO }] });
    renderForm(`customer=${CLIENT}&requestId=${WO}`);
    await save(workOrder(WO, "new", CLIENT).title);
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "This work order was already converted",
          description: expect.stringContaining("Convert Quote #12 to a job instead."),
          variant: "destructive",
        }),
      ),
    );
    expect(jobInserts()).toEqual([]);
  });

  it("(j3) a converted work order with a live job saves nothing and names the job", async () => {
    seed({ status: "converted", jobs: [{ id: "j-7", job_number: 7, work_order_id: WO, deleted_at: null }] });
    renderForm(`customer=${CLIENT}&requestId=${WO}`);
    await save(workOrder(WO, "converted", CLIENT).title);
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: expect.stringContaining("Job #7") })),
    );
    expect(jobInserts()).toEqual([]);
  });

  it("(j4) a job in the trash is not a conversion, so the work order converts", async () => {
    seed({ jobs: [{ id: "j-7", job_number: 7, work_order_id: WO, deleted_at: "2026-09-01T00:00:00Z" }] });
    renderForm(`customer=${CLIENT}&requestId=${WO}`);
    await save(workOrder(WO, "new", CLIENT).title);
    await screen.findByText("jobs list");
    expect(jobInserts()).toHaveLength(1);
  });

  it("(j5) a typed customer=null link for a work order with no client asks for a client first", async () => {
    renderForm(`customer=null&requestId=${ORPHAN}`);
    await save(workOrder(ORPHAN, "new", null).title);
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Choose a client for this job" })),
    );
    expect(jobInserts()).toEqual([]);
    expect(fakeDb.log).not.toContain("work_orders:select:status");
  });

  it("(j6) a failed jobs read saves nothing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    fakeDb.failReads.push({ table: "jobs", columns: "id, job_number", error: { message: "read failed" } });
    renderForm(`customer=${CLIENT}&requestId=${WO}`);
    await save(workOrder(WO, "new", CLIENT).title);
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Couldn't check the work order" })),
    );
    expect(jobInserts()).toEqual([]);
  });
});
