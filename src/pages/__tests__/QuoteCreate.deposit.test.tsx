/**
 * THE NEW QUOTE FORM'S DEPOSIT DIALOG.
 *
 * QT-03. The dialog offered "Deposit or Payment Schedule". A payment schedule
 * (rows of % or $, the first one flaggable as the required deposit) lived in
 * React state only: the save wrote deposit_mode 'schedule' with deposit_value 0
 * and the rows nowhere, and every deposit reader treats 'schedule' as no
 * deposit, so Collect Deposit and the portal asked for the whole quote. Until a
 * schedule can be stored and honoured, the form offers only a deposit.
 *
 * Rendered against a recording fake client (src/test/fake-supabase.ts), so the
 * case asserts on the insert the Save actually sent.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { fakeSupabase, ok, type FakeCall, type Row } from "@/test/fake-supabase";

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
vi.mock("@/components/DocumentCompanyHeader", () => ({ DocumentCompanyHeader: () => null }));
vi.mock("@/lib/activity-log", () => ({ logActivity: () => undefined }));
vi.mock("@/components/QuoteSmsDialog", () => ({ default: () => null }));
vi.mock("@/components/QuoteEmailDialog", () => ({ default: () => null }));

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

import QuoteCreate from "@/pages/QuoteCreate";

function serve() {
  fakeSupabase.respond((call: FakeCall) => {
    const { table, op } = call;
    if (op === "select") {
      if (table === "customers") return ok([{ id: "0c1c1c1c-0000-4000-8000-000000000001", name: "Jane Homeowner", email: "jane@example.com", phone: null }]);
      if (table === "company_settings") {
        return ok({ company_name: "Test Pools", email: "office@test", allow_deposits: true, default_deposit_type: "percent", default_deposit_value: 0 });
      }
      if (table === "document_settings") return ok(null);
      return ok([]);
    }
    if (op === "insert" && table === "quotes") return ok({ id: "q1" });
    return ok(null);
  });
}

function renderForm() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/quotes/new?customer=0c1c1c1c-0000-4000-8000-000000000001"]}>
        <Routes>
          <Route path="/quotes/new" element={<QuoteCreate />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  fakeSupabase.reset();
  serve();
  nav.calls = [];
  toasts.calls = [];
});

describe("QuoteCreate deposit dialog (QT-03)", () => {
  it("the deposit dialog offers only a deposit, and Save Quote writes that deposit", async () => {
    const user = userEvent.setup();
    renderForm();
    await screen.findByText("Jane Homeowner");
    await user.type(screen.getByPlaceholderText("Title"), "Resurface");
    await user.type(screen.getByPlaceholderText("Search or type product/service name"), "Plaster");
    // The one line's unit price; the deposit dialog is not open yet.
    await user.type(screen.getByPlaceholderText("0.00"), "300.00");

    const link = await screen.findByRole("button", { name: /^Add Deposit/ });
    expect(link.textContent?.trim()).toBe("Add Deposit");
    await user.click(link);
    const dialog = await screen.findByRole("dialog", { name: "Required Deposit" });
    expect(within(dialog).queryAllByRole("radio")).toEqual([]);
    expect(within(dialog).queryByRole("checkbox")).toBeNull();
    expect(screen.queryByText(/Payment Schedule/)).toBeNull();

    await user.click(within(dialog).getByRole("button", { name: "$" }));
    await user.type(within(dialog).getByPlaceholderText("0.00"), "100.00");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("button", { name: "Required Deposit" })).toBeTruthy();
    expect(screen.queryByText(/Split into/)).toBeNull();

    await user.click(screen.getByRole("button", { name: "Save Quote" }));
    await waitFor(() => expect(nav.calls).toContain("/quotes"));

    const inserts = fakeSupabase.writes("quotes").filter((c) => c.op === "insert");
    expect(inserts).toHaveLength(1);
    expect(inserts[0].payload as Row).toMatchObject({
      amount_total: 30000,
      deposit_mode: "deposit",
      deposit_type: "flat",
      deposit_value: 100,
    });
  });
});
