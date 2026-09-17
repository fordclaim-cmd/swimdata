/**
 * CREATE SIMILAR QUOTE ON THE QUOTE PAGE.
 *
 * QT-16. Create Similar inserted a '(Copy)' quote carrying the original's total,
 * then its lines, and took nothing back when the lines failed, so a priced
 * quote with no lines was left behind. It also built the lines from the page's
 * cached line query, whose error was thrown away, so a copy made while that
 * read had failed or was still loading was a priced quote with no lines and no
 * error at all.
 *
 * QT-19. The copy reads the original's lines with select("*") and never names
 * image_url, which production has no column for until migration
 * 20260917120000 is applied: a read naming it would fail for every tenant.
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
vi.mock("@/components/StorageImage", () => ({ StorageImage: () => null }));
vi.mock("@/lib/activity-log", () => ({ logActivity: () => undefined }));

const nav = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => (to: string) => nav.calls.push(to),
}));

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
  status: "sent",
  customer_id: "cust-1",
  property_id: "prop-1",
  work_order_id: "wo-1",
  created_by: "user-1",
  created_at: "2026-09-01T12:00:00Z",
  amount_total: 15900,
  discount_amount: 500,
  tax_rate: 6,
  deposit_mode: "deposit",
  deposit_type: "percent",
  deposit_value: 25,
  deposit_paid_cents: 0,
  sent_at: "2026-09-02T12:00:00Z",
  converted_at: null,
  notes: "notes",
  internal_notes: "internal",
  contract_text: "contract",
  customers: { name: "Jane Homeowner", email: "jane@example.com", phone: null },
  locations: null,
};

/** The original's lines as select("*") returns them before the image_url migration: no such key. */
const LINES: Row[] = [
  { id: "li-1", quote_id: "q-1", description: "Pump: rebuild", quantity: 1, unit_amount: 10000, amount: 10000, sort_order: 0, product_id: "p-1" },
  { id: "li-2", quote_id: "q-1", description: "[OPTIONAL] Filter: clean", quantity: 2, unit_amount: 2500, amount: 5000, sort_order: 1, product_id: null },
];

const answers = {
  custom: null as null | ((call: FakeCall) => FakeResult | undefined),
  lines: LINES,
};

function serve() {
  fakeSupabase.respond((call) => {
    const custom = answers.custom?.(call);
    if (custom) return custom;
    if (call.op === "select") {
      if (call.table === "quotes") return ok(QUOTE);
      if (call.table === "quote_line_items") return ok(answers.lines);
      if (call.table === "company_settings") return ok({ company_name: "Test Pools", email: "office@test" });
      if (call.table === "document_settings") return ok(null);
      return ok([]);
    }
    if (call.op === "insert" && call.table === "quotes") return ok({ id: "q-copy" });
    if (call.op === "insert" && call.table === "quote_line_items") {
      return ok((call.payload as Row[]).map((_, i) => ({ id: `new-${i}` })));
    }
    return ok(call.columns ? [{ id: "q-copy" }] : null);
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

type User = ReturnType<typeof userEvent.setup>;

/** Opens More and presses Create Similar Quote; returns how many calls came before the press. */
async function createSimilar(user: User): Promise<number> {
  await screen.findAllByText(/^● /);
  await waitFor(() => expect(screen.getAllByText("Pump").length).toBeGreaterThan(0));
  await user.click(screen.getAllByRole("button", { name: "More" })[0]);
  const item = await screen.findByRole("menuitem", { name: "Create Similar Quote" });
  const before = fakeSupabase.calls.length;
  await user.click(item);
  return before;
}

const quoteWrites = () => fakeSupabase.writes("quotes");
const trail = () => fakeSupabase.writes().map((c) => `${c.op} ${c.table}`);
const destructive = () => toasts.calls.find((t) => t.variant === "destructive");

beforeEach(() => {
  fakeSupabase.reset();
  answers.custom = null;
  answers.lines = LINES;
  serve();
  nav.calls = [];
  toasts.calls = [];
});

describe("QuoteDetail Create Similar (QT-16)", () => {
  it("a failed line copy deletes the '(Copy)' quote and stays on the original", async () => {
    answers.custom = (call) =>
      call.op === "insert" && call.table === "quote_line_items" ? failed("E2E stubbed failure") : undefined;
    const user = userEvent.setup();
    renderPage();
    await createSimilar(user);

    await waitFor(() => expect(trail()).toEqual(["insert quotes", "insert quote_line_items", "delete quotes"]));
    const del = quoteWrites()[1];
    expect(eqValue(del, "id")).toBe("q-copy");
    expect(eqValue(del, "status")).toBe("draft");
    await waitFor(() => expect(destructive()).toBeTruthy());
    expect(String(destructive()?.description)).toBe("E2E stubbed failure");
    expect(nav.calls).toEqual([]);
  });

  it("a copy that can't be deleted (manager seat) is set to amount_total 0 and discount 0 and opens with a message that its lines weren't copied", async () => {
    answers.custom = (call) => {
      if (call.op === "insert" && call.table === "quote_line_items") return failed("E2E stubbed failure");
      if (call.op === "delete" && call.table === "quotes") return ok([]);
      return undefined;
    };
    const user = userEvent.setup();
    renderPage();
    await createSimilar(user);

    await waitFor(() => expect(nav.calls).toEqual(["/quotes/q-copy"]));
    expect(trail()).toEqual(["insert quotes", "insert quote_line_items", "delete quotes", "update quotes"]);
    const zero = quoteWrites()[2];
    expect(zero.payload).toEqual({ amount_total: 0, discount_amount: 0 });
    expect(eqValue(zero, "id")).toBe("q-copy");
    expect(eqValue(zero, "status")).toBe("draft");
    expect(destructive()).toMatchObject({
      title: "Copy saved without its lines",
      description:
        "E2E stubbed failure. It was kept as a $0 draft; add its lines and discount on the copy, or ask the owner to delete it.",
    });
  });

  it("when that copy's total can't be cleared either, the message says it still shows the original's total", async () => {
    answers.custom = (call) => {
      if (call.op === "insert" && call.table === "quote_line_items") return failed("E2E stubbed failure");
      if (call.op === "delete" && call.table === "quotes") return ok([]);
      if (call.op === "update" && call.table === "quotes") return ok([]);
      return undefined;
    };
    const user = userEvent.setup();
    renderPage();
    await createSimilar(user);

    await waitFor(() => expect(nav.calls).toEqual(["/quotes/q-copy"]));
    expect(destructive()).toMatchObject({
      title: "Copy saved without its lines",
      description:
        "E2E stubbed failure. Its total couldn't be cleared either, so it still shows the original's total; fix it on the copy or ask the owner to delete it.",
    });
  });

  it("a failed read of the original's lines makes no copy", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findAllByText(/^● /);
    await waitFor(() => expect(screen.getAllByText("Pump").length).toBeGreaterThan(0));
    answers.custom = (call) =>
      call.op === "select" && call.table === "quote_line_items" ? failed("statement timeout") : undefined;
    await createSimilar(user);

    await waitFor(() => expect(destructive()).toBeTruthy());
    expect(fakeSupabase.writes()).toEqual([]);
    expect(nav.calls).toEqual([]);
  });

  it("a good copy carries every line with its product_id, and work_order_id is null", async () => {
    const user = userEvent.setup();
    renderPage();
    await createSimilar(user);

    await waitFor(() => expect(nav.calls).toEqual(["/quotes/q-copy"]));
    expect(trail()).toEqual(["insert quotes", "insert quote_line_items"]);
    const [insert] = quoteWrites();
    expect(insert.payload).toMatchObject({ subject: "Pump rebuild (Copy)", status: "draft", amount_total: 15900, discount_amount: 500 });
    expect((insert.payload as Row).work_order_id ?? null).toBeNull();
    const lines = fakeSupabase.writes("quote_line_items")[0].payload as Row[];
    expect(lines.map((l) => [l.quote_id, l.description, l.quantity, l.unit_amount, l.amount, l.sort_order, l.product_id])).toEqual([
      ["q-copy", "Pump: rebuild", 1, 10000, 10000, 0, "p-1"],
      ["q-copy", "[OPTIONAL] Filter: clean", 2, 2500, 5000, 1, null],
    ]);
    expect(toasts.calls).toContainEqual(expect.objectContaining({ title: "Quote duplicated" }));
  });

  it("Create Similar's line read selects '*' and no call names image_url", async () => {
    const user = userEvent.setup();
    renderPage();
    const before = await createSimilar(user);
    await waitFor(() => expect(nav.calls).toEqual(["/quotes/q-copy"]));

    const read = fakeSupabase.calls.slice(before).find((c) => c.table === "quote_line_items" && c.op === "select");
    expect(read?.columns).toBe("*");
    expect(read && eqValue(read, "quote_id")).toBe("q-1");
    for (const call of fakeSupabase.calls) {
      expect(String(call.columns ?? "")).not.toContain("image_url");
      expect(JSON.stringify(call.filters)).not.toContain("image_url");
    }
    const lines = fakeSupabase.writes("quote_line_items")[0].payload as Row[];
    expect(lines.every((l) => !("image_url" in l))).toBe(true);
  });
});

describe("QuoteDetail Create Similar line photos (QT-19)", () => {
  it("a source line with image_url is copied with it, and a source row without the key sends none", async () => {
    answers.lines = [{ ...LINES[0], image_url: "quote-images/co-1/q-1/0-1.jpg" }, LINES[1]];
    const user = userEvent.setup();
    renderPage();
    await createSimilar(user);
    await waitFor(() => expect(nav.calls).toEqual(["/quotes/q-copy"]));

    const lines = fakeSupabase.writes("quote_line_items")[0].payload as Row[];
    expect(lines[0].image_url).toBe("quote-images/co-1/q-1/0-1.jpg");
    expect("image_url" in lines[1]).toBe(false);
  });
});
