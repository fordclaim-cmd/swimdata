/**
 * THE NEW QUOTE FORM'S FIRST SAVE: WHAT IT WRITES, IN WHICH ORDER, AND WHAT IT
 * REFUSES.
 *
 * QT-15. A discount above the subtotal saved a negative amount_total.
 *
 * QT-13. "Create new item" wrote the line's sale price into the catalog row's
 * unit_cost, and never put the new row's id on the line, so the job page could
 * find no cost for it and the catalog showed cost equal to price.
 *
 * Rendered against a recording fake client (src/test/fake-supabase.ts), so each
 * case asserts on the requests the form actually sent.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { fakeSupabase, ok, type FakeCall, type FakeResult, type Row } from "@/test/fake-supabase";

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

vi.mock("@/components/QuoteSmsDialog", () => ({ default: () => null }));
vi.mock("@/components/QuoteEmailDialog", () => ({ default: () => null }));

import QuoteCreate from "@/pages/QuoteCreate";

/** Per-case overrides; anything left undefined gets the ordinary answer. */
const answers = {
  custom: null as null | ((call: FakeCall) => FakeResult | Promise<FakeResult> | undefined),
};

function serve() {
  fakeSupabase.respond((call: FakeCall) => {
    const custom = answers.custom?.(call);
    if (custom) return custom;
    const { table, op } = call;
    if (op === "select") {
      if (table === "customers") return ok([{ id: "c1", name: "Jane Homeowner", email: "jane@example.com", phone: "+15555550100" }]);
      if (table === "company_settings") return ok({ company_name: "Test Pools", email: "office@test", allow_deposits: false });
      if (table === "document_settings") return ok(null);
      if (table === "quotes") return ok({ status: "draft" });
      return ok([]);
    }
    if (op === "insert" && table === "quotes") return ok({ id: "q1" });
    if (op === "insert" && table === "products_services") return ok(call.columns ? { id: "p-new" } : null);
    if (op === "insert" && table === "quote_line_items") {
      return ok((call.payload as Row[]).map((_, i) => ({ id: `li-new-${i}` })));
    }
    if (op === "delete") return ok(call.columns ? [{ id: "q1" }] : null);
    if (op === "update") return ok(call.columns ? [{ id: "q1" }] : null);
    return ok(null);
  });
}

function renderForm() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/quotes/new?customer=c1"]}>
        <Routes>
          <Route path="/quotes/new" element={<QuoteCreate />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

type User = ReturnType<typeof userEvent.setup>;

/** Opens the form with one line named `name` priced at `price` dollars. */
async function fillForm(user: User, name = "Pump", price = "20.00") {
  renderForm();
  await screen.findByText("Jane Homeowner");
  await user.type(screen.getByPlaceholderText("Title"), "First save");
  await user.type(screen.getByPlaceholderText("Search or type product/service name"), name);
  await user.click(screen.getByPlaceholderText("Title"));
  const [unitPrice] = screen.getAllByPlaceholderText("0.00");
  await user.type(unitPrice, price);
  await user.tab();
}

const trail = () => fakeSupabase.writes().map((c) => `${c.op} ${c.table}`);

beforeEach(() => {
  fakeSupabase.reset();
  answers.custom = null;
  serve();
  nav.calls = [];
  toasts.calls = [];
});

describe("QuoteCreate totals (QT-15)", () => {
  it("a discount above the subtotal is refused: a destructive toast and no write of any kind", async () => {
    const user = userEvent.setup();
    await fillForm(user, "Small job", "20.00");
    await user.click(screen.getByRole("button", { name: "Add Discount" }));
    const inputs = screen.getAllByPlaceholderText("0.00");
    await user.type(inputs[inputs.length - 1], "50.00");
    await user.tab();

    expect(screen.getByText("⚠ Discount must not exceed subtotal")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Save Quote" }));
    await waitFor(() =>
      expect(toasts.calls).toContainEqual(expect.objectContaining({ title: "Discount exceeds subtotal", variant: "destructive" })),
    );
    expect(trail()).toEqual([]);
    expect(nav.calls).toEqual([]);
  });
});

describe("QuoteCreate Create new item (QT-13)", () => {
  it("Create new item writes the typed price as unit_price_cents with no cost, and Save Quote links the line to the new item", async () => {
    const user = userEvent.setup();
    await fillForm(user, "Skimmer lid", "45.25");
    await user.click(screen.getByPlaceholderText("Search or type product/service name"));
    await user.click(await screen.findByRole("button", { name: "Create new item" }));

    await waitFor(() => expect(toasts.calls).toContainEqual(expect.objectContaining({ title: "Saved to catalog" })));
    const [catalog] = fakeSupabase.writes("products_services");
    expect(catalog.payload).toMatchObject({ name: "Skimmer lid", unit_price_cents: 4525, type: "service" });
    expect(catalog.payload).not.toHaveProperty("unit_cost");
    expect(catalog.payload).not.toHaveProperty("unit_cost_cents");

    await user.click(screen.getByRole("button", { name: "Save Quote" }));
    await waitFor(() => expect(nav.calls).toContain("/quotes"));
    const [lines] = fakeSupabase.writes("quote_line_items");
    expect((lines.payload as Row[])[0]).toMatchObject({ product_id: "p-new", unit_amount: 4525 });
  });

  it("a name retyped after Create new item leaves the line unlinked", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    answers.custom = (call) =>
      call.op === "insert" && call.table === "products_services" ? held.then(() => ok({ id: "p-new" })) : undefined;
    const user = userEvent.setup();
    await fillForm(user, "Skimmer lid", "45.25");
    const name = screen.getByPlaceholderText("Search or type product/service name");
    await user.click(name);
    await user.click(await screen.findByRole("button", { name: "Create new item" }));
    await user.type(name, " cover");
    release();
    await waitFor(() => expect(toasts.calls).toContainEqual(expect.objectContaining({ title: "Saved to catalog" })));

    await user.click(screen.getByRole("button", { name: "Save Quote" }));
    await waitFor(() => expect(nav.calls).toContain("/quotes"));
    const [lines] = fakeSupabase.writes("quote_line_items");
    expect((lines.payload as Row[])[0]).toMatchObject({ product_id: null });
  });
});
