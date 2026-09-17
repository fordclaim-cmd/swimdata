/**
 * THE NEW QUOTE FORM'S FIRST SAVE: WHAT IT WRITES, IN WHICH ORDER, AND WHAT IT
 * REFUSES.
 *
 * QT-15. A discount above the subtotal saved a negative amount_total.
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
