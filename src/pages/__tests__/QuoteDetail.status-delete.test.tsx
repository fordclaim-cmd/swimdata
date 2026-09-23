/**
 * THE QUOTE PAGE'S STATUS BADGE, AND WHAT IT LETS AN OWNER DELETE.
 *
 * QT-12. QuoteDetail kept its own status map with no `viewed` or `declined`
 * key and fell back to Draft, so a quote the homeowner had opened or turned
 * down was badged "Draft" and looked unsent. The timeline showed only
 * rejected_at, which nothing writes, so viewed_at, declined_at and
 * decline_reason (all written by client-portal) were never on the page.
 *
 * QT-05. An owner could delete any quote, including a converted one with a paid
 * deposit and a job pointing at it. The quote row is the deposit ledger and the
 * job's only link to its lines, totals and deposit credit (jobs.quote_id is ON
 * DELETE SET NULL; deposit holds and lines cascade away with it).
 *
 * Rendered against a recording fake client (src/test/fake-supabase.ts), so the
 * delete cases below can assert on the DELETE that was, or was not, sent.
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

const auth = vi.hoisted(() => ({ isAdmin: true, isManager: false, userId: "user-1" }));
vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({
    isAdmin: auth.isAdmin,
    isManager: auth.isManager,
    user: { id: auth.userId },
    companyId: "co-1",
  }),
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

const BASE_QUOTE: Row = {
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
  viewed_at: null,
  approved_at: null,
  declined_at: null,
  decline_reason: null,
  converted_at: null,
  rejected_at: null,
  notes: null,
  internal_notes: null,
  contract_text: null,
  valid_until: null,
  customers: { name: "Jane Homeowner", email: "jane@example.com", phone: null },
  locations: null,
};

const LINES: Row[] = [
  { id: "li-1", quote_id: "q-1", description: "Pump: rebuild", quantity: 1, unit_amount: 15000, amount: 15000, sort_order: 0, product_id: null, image_url: null },
];

/** Answers the page's own reads; `extra` answers anything a case cares about first. */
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
          <Route path="/quotes/:id/collect-deposit" element={<div>collect deposit page</div>} />
          <Route path="*" element={<div>navigated away</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  fakeSupabase.reset();
  toasts.calls = [];
  auth.isAdmin = true;
  auth.isManager = false;
  auth.userId = "user-1";
});

describe("QuoteDetail status badge and timeline (QT-12)", () => {
  it("badges a viewed quote Viewed and shows when it was viewed", async () => {
    servePage({ ...BASE_QUOTE, status: "viewed", sent_at: "2026-09-10T12:00:00Z", viewed_at: "2026-09-13T12:00:00Z" });
    renderPage();

    expect((await screen.findAllByText("● Viewed")).length).toBeGreaterThan(0);
    expect(screen.queryByText("● Draft")).toBeNull();
    expect(screen.getByText("Sep 13, 2026")).toBeTruthy();
    expect(screen.getByText(/^Viewed: Sep 13, 2026/)).toBeTruthy();
  });

  it("badges a declined quote Declined, with its reason once and its date, and never says Rejected", async () => {
    servePage({
      ...BASE_QUOTE,
      status: "declined",
      sent_at: "2026-09-10T12:00:00Z",
      declined_at: "2026-09-12T12:00:00Z",
      decline_reason: "Too pricey this season",
      // Nothing writes rejected_at; a stray value must not put "Rejected" back.
      rejected_at: "2026-09-12T12:00:00Z",
    });
    renderPage();

    expect((await screen.findAllByText("● Declined")).length).toBeGreaterThan(0);
    expect(screen.queryByText("● Draft")).toBeNull();
    expect(screen.getAllByText(/Too pricey this season/)).toHaveLength(1);
    expect(screen.getByText("Sep 12, 2026")).toBeTruthy();
    expect(screen.getByText(/^Declined: Sep 12, 2026/)).toBeTruthy();
    expect(screen.queryByText(/Rejected/)).toBeNull();
  });

  it("still badges a draft Draft", async () => {
    servePage({ ...BASE_QUOTE });
    renderPage();
    expect((await screen.findAllByText("● Draft")).length).toBeGreaterThan(0);
  });
});

describe("QuoteDetail delete (QT-05)", () => {
  type User = ReturnType<typeof userEvent.setup>;

  async function openMore(user: User) {
    await screen.findAllByText(/^● /);
    await user.click(screen.getAllByRole("button", { name: "More" })[0]);
    await screen.findByRole("menuitem", { name: "Convert to Job" });
  }

  const quoteDeletes = () => fakeSupabase.writes("quotes").filter((c) => c.op === "delete");

  beforeEach(() => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
  });

  it("does not offer Delete on a converted quote with a paid deposit", async () => {
    servePage({
      ...BASE_QUOTE,
      status: "converted",
      converted_at: "2026-09-10T12:00:00Z",
      deposit_mode: "deposit",
      deposit_type: "percent",
      deposit_value: 50,
      deposit_paid_cents: 5000,
    });
    const user = userEvent.setup();
    renderPage();
    await openMore(user);

    expect(screen.queryByRole("menuitem", { name: "Delete" })).toBeNull();
  });

  it("an approved quote a job points at: Delete refuses and sends no DELETE", async () => {
    servePage({ ...BASE_QUOTE, status: "approved", approved_at: "2026-09-10T12:00:00Z" }, (call) =>
      call.table === "jobs" && call.op === "select" ? ok(null, 1) : undefined,
    );
    const user = userEvent.setup();
    renderPage();
    await openMore(user);
    await user.click(screen.getByRole("menuitem", { name: "Delete" }));

    await waitFor(() => expect(toasts.calls).toContainEqual(expect.objectContaining({ title: "Cannot delete" })));
    expect(quoteDeletes()).toEqual([]);
    expect(String(toasts.calls[0].description)).toMatch(/became a job/);
    expect(window.confirm).not.toHaveBeenCalled();
  });

  it("a deposit invoice for this quote refuses the delete", async () => {
    servePage({ ...BASE_QUOTE, status: "sent", sent_at: "2026-09-10T12:00:00Z" }, (call) => {
      if (call.table === "jobs" && call.op === "select") return ok(null, 0);
      if (call.table === "invoices" && call.op === "select") {
        return ok([{ description: "Deposit for Quote #042 (Q-1)" }, { description: "Deposit for Quote #9999 (ABCDEF12)" }]);
      }
      return undefined;
    });
    const user = userEvent.setup();
    renderPage();
    await openMore(user);
    await user.click(screen.getByRole("menuitem", { name: "Delete" }));

    await waitFor(() => expect(toasts.calls).toContainEqual(expect.objectContaining({ title: "Cannot delete" })));
    expect(quoteDeletes()).toEqual([]);
  });

  it("a failed jobs read refuses the delete", async () => {
    servePage({ ...BASE_QUOTE, status: "approved" }, (call) =>
      call.table === "jobs" && call.op === "select" ? failed("statement timeout") : undefined,
    );
    const user = userEvent.setup();
    renderPage();
    await openMore(user);
    await user.click(screen.getByRole("menuitem", { name: "Delete" }));

    await waitFor(() =>
      expect(toasts.calls).toContainEqual(
        expect.objectContaining({
          title: "Error",
          description: "Could not check this quote for a deposit or a job, so it was not deleted. Try again.",
        }),
      ),
    );
    expect(quoteDeletes()).toEqual([]);
  });

  it("a draft with nothing attached is deleted, with the delete itself fenced against conversion and deposits", async () => {
    servePage({ ...BASE_QUOTE }, (call) => (call.table === "jobs" && call.op === "select" ? ok(null, 0) : undefined));
    const user = userEvent.setup();
    renderPage();
    await openMore(user);
    await user.click(screen.getByRole("menuitem", { name: "Delete" }));

    await waitFor(() => expect(quoteDeletes()).toHaveLength(1));
    const filters = quoteDeletes()[0].filters.map((f) => [f.method, ...f.args]);
    expect(filters).toEqual(
      expect.arrayContaining([
        ["eq", "id", "q-1"],
        ["neq", "status", "converted"],
        ["is", "converted_at", null],
        ["eq", "deposit_paid_cents", 0],
      ]),
    );
    expect(fakeSupabase.rpcCalls).toEqual([{ fn: "quote_deposit_holds_in_flight", args: { p_quote_id: "q-1" } }]);
    await waitFor(() => expect(toasts.calls).toContainEqual(expect.objectContaining({ title: "Quote deleted" })));
  });
});

describe("QuoteDetail delete is offered to the account owner only (QT-28)", () => {
  it("a manager who created an unsent draft is not offered Delete, because the database lets only the owner delete a quote", async () => {
    auth.isAdmin = false;
    auth.isManager = true;
    auth.userId = "user-1"; // BASE_QUOTE.created_by
    servePage({ ...BASE_QUOTE });
    const user = userEvent.setup();
    renderPage();
    await screen.findAllByText(/^● /);

    for (const more of screen.getAllByRole("button", { name: "More" })) {
      await user.click(more);
      await screen.findByRole("menuitem", { name: "Convert to Job" });
      expect(screen.queryByRole("menuitem", { name: "Delete" })).toBeNull();
      await user.keyboard("{Escape}");
    }
  });
});

describe("QuoteDetail on a phone reaches Collect Deposit (QT-25)", () => {
  it("the phone bar's More menu has Collect Deposit, and it opens the deposit screen", async () => {
    servePage({ ...BASE_QUOTE });
    const user = userEvent.setup();
    renderPage();
    await screen.findAllByText(/^● /);

    // Both bars render in jsdom; the phone bar comes first in the DOM.
    await user.click(screen.getAllByRole("button", { name: "More" })[0]);
    await user.click(await screen.findByRole("menuitem", { name: "Collect Deposit" }));
    expect(await screen.findByText("collect deposit page")).toBeTruthy();
  });
});

describe("QuoteDetail read-only totals (QT-24)", () => {
  it("the footer subtotal leaves out an optional add-on, as amount_total does", async () => {
    servePage({ ...BASE_QUOTE, amount_total: 15000 }, (call) =>
      call.op === "select" && call.table === "quote_line_items"
        ? ok([
            ...LINES,
            { id: "li-2", quote_id: "q-1", description: "[OPTIONAL] Light: LED", quantity: 1, unit_amount: 4000, amount: 4000, sort_order: 1, product_id: null, image_url: null },
          ])
        : undefined,
    );
    renderPage();
    await screen.findByText("Light");

    const label = screen.getByText("Subtotal");
    expect(label.nextElementSibling?.textContent).toBe("$150.00");
  });
});
