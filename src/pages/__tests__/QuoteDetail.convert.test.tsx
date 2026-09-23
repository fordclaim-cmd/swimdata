/**
 * ONE QUOTE, ONE JOB, ON THE QUOTE PAGE.
 *
 * XC-02. Approved and Archive wrote the new status whatever the quote's current
 * one was, and Convert to Job was turned off only by status === 'converted'. So
 * Approved (or Archive) on a quote that had already become a job overwrote
 * 'converted', Convert to Job came back, and pressing it inserted a second job
 * from the same quote.
 *
 * Rendered against a recording fake client (src/test/fake-supabase.ts), so each
 * case asserts on the writes that were, or were not, sent.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { eqValue, failed, fakeSupabase, ok, type FakeCall, type FakeResult, type Row } from "@/test/fake-supabase";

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

const toasts = vi.hoisted(() => ({ calls: [] as Array<Record<string, unknown>> }));
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: (t: Record<string, unknown>) => toasts.calls.push(t) }),
  toast: (t: Record<string, unknown>) => toasts.calls.push(t),
}));

import QuoteDetail from "@/pages/QuoteDetail";

const QUOTE: Row = {
  id: "q-1",
  quote_number: 42,
  subject: "Pump rebuild",
  status: "approved",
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
  sent_at: "2026-09-02T12:00:00Z",
  approved_at: "2026-09-03T12:00:00Z",
  converted_at: null,
  notes: null,
  internal_notes: null,
  contract_text: null,
  customers: { name: "Jane Homeowner", email: "jane@example.com", phone: null },
  locations: null,
};

const LINES: Row[] = [
  { id: "li-1", quote_id: "q-1", description: "Pump: rebuild", quantity: 1, unit_amount: 15000, amount: 15000, sort_order: 0, product_id: null },
];

function servePage(quote: Row, extra?: (call: FakeCall) => FakeResult | undefined) {
  fakeSupabase.respond((call) => {
    const custom = extra?.(call);
    if (custom) return custom;
    if (call.op === "select") {
      if (call.table === "quotes") return ok(quote);
      if (call.table === "quote_line_items") return ok(LINES);
      if (call.table === "company_settings") return ok({ company_name: "Test Pools", email: "office@test" });
      if (call.table === "document_settings") return ok(null);
      return ok([]);
    }
    if (call.op === "insert" && call.table === "jobs") return ok({ id: "job-1" });
    return ok(call.columns ? [{ id: quote.id }] : null);
  });
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/quotes/q-1"]}>
        <Routes>
          <Route path="/quotes/:id" element={<QuoteDetail />} />
          <Route path="*" element={<div>navigated away</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

type User = ReturnType<typeof userEvent.setup>;

async function openMore(user: User) {
  await screen.findAllByText(/^● /);
  await user.click(screen.getAllByRole("button", { name: "More" })[0]);
  await screen.findByRole("menuitem", { name: "Convert to Job" });
}

const item = (name: string) => screen.getByRole("menuitem", { name });
const isDisabled = (el: HTMLElement) => el.getAttribute("aria-disabled") === "true";
const titles = () => toasts.calls.map((t) => t.title);
const jobInserts = () => fakeSupabase.writes("jobs").filter((c) => c.op === "insert");

beforeEach(() => {
  fakeSupabase.reset();
  toasts.calls = [];
});

describe("QuoteDetail on a quote that became a job (XC-02)", () => {
  it("on a converted quote, Approved, Archive and Convert to Job are disabled", async () => {
    servePage({ ...QUOTE, status: "converted", converted_at: "2026-09-04T12:00:00Z" });
    const user = userEvent.setup();
    renderPage();
    await openMore(user);

    expect(isDisabled(item("Convert to Job"))).toBe(true);
    expect(isDisabled(item("Approved"))).toBe(true);
    expect(isDisabled(item("Archive"))).toBe(true);
  });

  it("an approved quote whose converted_at is set offers no Convert to Job", async () => {
    servePage({ ...QUOTE, status: "approved", converted_at: "2026-09-04T12:00:00Z" });
    const user = userEvent.setup();
    renderPage();
    await screen.findAllByText(/^● /);

    // The phone bar's primary button offers Convert to Job on an approved quote.
    expect(screen.queryByRole("button", { name: "Convert to Job" })).toBeNull();
    await openMore(user);
    expect(isDisabled(item("Convert to Job"))).toBe(true);
    expect(isDisabled(item("Approved"))).toBe(true);
  });

  it("Archive sends an update fenced to a quote that is not converted, and a zero-row answer says the status was not changed", async () => {
    servePage({ ...QUOTE, status: "sent", approved_at: null }, (call) =>
      call.op === "update" && call.table === "quotes" ? ok([]) : undefined,
    );
    const user = userEvent.setup();
    renderPage();
    await openMore(user);
    await user.click(item("Archive"));

    await waitFor(() => expect(fakeSupabase.writes("quotes")).toHaveLength(1));
    const [update] = fakeSupabase.writes("quotes");
    expect(update.payload).toMatchObject({ status: "expired" });
    const filters = update.filters.map((f) => [f.method, ...f.args]);
    expect(filters).toEqual(
      expect.arrayContaining([
        ["eq", "id", "q-1"],
        ["neq", "status", "converted"],
        ["is", "converted_at", null],
      ]),
    );
    expect(update.columns).toBe("id");
    await waitFor(() => expect(toasts.calls.length).toBeGreaterThan(0));
    expect(toasts.calls).toContainEqual(expect.objectContaining({ variant: "destructive" }));
    expect(titles()).not.toContain("Quote expired");
  });

  it("Convert to Job on an approved quote that already has a job inserts no job and says Already converted", async () => {
    servePage(QUOTE, (call) => (call.op === "select" && call.table === "jobs" ? ok([{ id: "job-0" }]) : undefined));
    const user = userEvent.setup();
    renderPage();
    await openMore(user);
    await user.click(item("Convert to Job"));

    await waitFor(() => expect(titles()).toContain("Already converted"));
    const jobsRead = fakeSupabase.calls.find((c) => c.table === "jobs" && c.op === "select");
    expect(jobsRead && eqValue(jobsRead, "quote_id")).toBe("q-1");
    expect(jobInserts()).toEqual([]);
    expect(fakeSupabase.writes("quotes")).toEqual([]);
  });

  it("Convert to Job inserts nothing when the quote's jobs can't be read", async () => {
    servePage(QUOTE, (call) => (call.op === "select" && call.table === "jobs" ? failed("statement timeout") : undefined));
    const user = userEvent.setup();
    renderPage();
    await openMore(user);
    await user.click(item("Convert to Job"));

    await waitFor(() => expect(toasts.calls).toContainEqual(expect.objectContaining({ variant: "destructive" })));
    expect(jobInserts()).toEqual([]);
    expect(fakeSupabase.writes("quotes")).toEqual([]);
  });

  it("an approved quote with no job gets one job insert, then an update to converted", async () => {
    servePage(QUOTE);
    const user = userEvent.setup();
    renderPage();
    await openMore(user);
    await user.click(item("Convert to Job"));

    await waitFor(() => expect(titles()).toContain("Quote converted to job"));
    expect(fakeSupabase.writes().map((c) => `${c.op} ${c.table}`)).toEqual(["insert jobs", "update quotes"]);
    expect(jobInserts()[0].payload).toMatchObject({ quote_id: "q-1" });
    expect(fakeSupabase.writes("quotes")[0].payload).toMatchObject({ status: "converted" });
    await screen.findByText("navigated away");
  });

  it("a job insert refused by jobs_one_job_per_quote says Already converted and does not update the quote", async () => {
    servePage(QUOTE, (call) => {
      if (call.op === "select" && call.table === "jobs") return ok([]);
      if (call.op === "insert" && call.table === "jobs") {
        return {
          data: null,
          error: { code: "23505", message: 'duplicate key value violates unique constraint "jobs_one_job_per_quote"' },
        };
      }
      return undefined;
    });
    const user = userEvent.setup();
    renderPage();
    await openMore(user);
    await user.click(item("Convert to Job"));

    await waitFor(() => expect(titles()).toContain("Already converted"));
    expect(jobInserts()).toHaveLength(1);
    expect(fakeSupabase.writes("quotes")).toEqual([]);
    expect(titles()).not.toContain("Error");
  });
});
