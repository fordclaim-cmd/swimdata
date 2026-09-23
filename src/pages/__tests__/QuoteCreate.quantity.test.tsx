/**
 * A NEW QUOTE KEEPS A FRACTIONAL QUANTITY, AND ONLY ONE INVOICING CAN BILL.
 *
 * QT-30. The line's Quantity parsed with parseInt, so 1.5 hours of labour was
 * saved as 1 and the quote was priced for one. The phone's "create new item"
 * sheet did the same. Decimals are kept now, and a line whose quantity times
 * price does not come to whole cents is refused with manage-invoices' own
 * words, because that is the line the invoice would refuse later.
 *
 * Rendered against a recording fake client (src/test/fake-supabase.ts).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { fakeSupabase, ok, type FakeCall, type Row } from "@/test/fake-supabase";
import type { PickedLineItem } from "@/components/LineItemPickerSheet";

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
const device = vi.hoisted(() => ({ mobile: false }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => device.mobile }));
vi.mock("@/lib/activity-log", () => ({ logActivity: () => undefined }));
vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => () => undefined,
}));

const toasts = vi.hoisted(() => ({ calls: [] as Array<Record<string, unknown>> }));
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: (t: Record<string, unknown>) => toasts.calls.push(t) }),
  toast: (t: Record<string, unknown>) => toasts.calls.push(t),
}));
vi.mock("@/components/QuoteSmsDialog", () => ({ default: () => null }));
vi.mock("@/components/QuoteEmailDialog", () => ({ default: () => null }));

/** The phone's picker, reduced to what it hands the form and the prop it was given. */
const picker = vi.hoisted(() => ({ allowDecimalQuantity: undefined as boolean | undefined }));
vi.mock("@/components/LineItemPickerSheet", () => ({
  default: (props: { open: boolean; allowDecimalQuantity?: boolean; onItemsSelected: (items: PickedLineItem[]) => void }) => {
    picker.allowDecimalQuantity = props.allowDecimalQuantity;
    if (!props.open) return null;
    return (
      <button
        type="button"
        onClick={() =>
          props.onItemsSelected([
            { description: "Labour", detailDescription: "hours", quantity: 1.5, unit_amount: 10, unit_cost: 0, product_id: "p-new" },
          ])
        }
      >
        pick labour
      </button>
    );
  },
}));

import QuoteCreate from "@/pages/QuoteCreate";

function serve() {
  fakeSupabase.respond((call: FakeCall) => {
    const { table, op } = call;
    if (op === "select") {
      if (table === "customers") return ok([{ id: "0c1c1c1c-0000-4000-8000-000000000001", name: "Jane Homeowner", email: "jane@example.com", phone: null }]);
      if (table === "company_settings") return ok({ company_name: "Test Pools", email: "office@test" });
      if (table === "document_settings") return ok(null);
      return ok([]);
    }
    if (op === "insert" && table === "quotes") return ok({ id: "q1" });
    if (op === "insert" && table === "quote_line_items") return ok((call.payload as Row[]).map((_, i) => ({ id: `li-${i}` })));
    return ok(call.columns ? [{ id: "q1" }] : null);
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

type User = ReturnType<typeof userEvent.setup>;

async function fillLine(user: User, quantity: string, price: string) {
  renderForm();
  await screen.findByText("Jane Homeowner");
  await user.type(screen.getByPlaceholderText("Search or type product/service name"), "Labour");
  await user.click(screen.getByPlaceholderText("Title"));
  const qty = screen.getAllByRole("spinbutton")[0];
  await user.clear(qty);
  await user.type(qty, quantity);
  const [unitPrice] = screen.getAllByPlaceholderText("0.00");
  await user.type(unitPrice, price);
  await user.tab();
}

const lineInserts = () => fakeSupabase.writes("quote_line_items").filter((c) => c.op === "insert");
const quoteInserts = () => fakeSupabase.writes("quotes").filter((c) => c.op === "insert");
const REFUSAL = "Line 1: quantity times price must come to a whole number of cents.";

beforeEach(() => {
  fakeSupabase.reset();
  serve();
  toasts.calls = [];
  device.mobile = false;
  picker.allowDecimalQuantity = undefined;
});

describe("QuoteCreate quantity (QT-30)", () => {
  it("1.5 x $10.00 saves quantity 1.5, amount 1500 and a total of 1500", async () => {
    const user = userEvent.setup();
    await fillLine(user, "1.5", "10.00");
    await user.click(screen.getByRole("button", { name: "Save Quote" }));

    await waitFor(() => expect(lineInserts()).toHaveLength(1));
    const [line] = lineInserts()[0].payload as Row[];
    expect(line).toMatchObject({ quantity: 1.5, unit_amount: 1000, amount: 1500 });
    expect(quoteInserts()[0].payload).toMatchObject({ amount_total: 1500 });
  });

  it("1.5 x $10.33 does not come to whole cents: nothing is written and the invoice's words are shown", async () => {
    const user = userEvent.setup();
    await fillLine(user, "1.5", "10.33");
    await user.click(screen.getByRole("button", { name: "Save Quote" }));

    await waitFor(() => expect(toasts.calls).toContainEqual(expect.objectContaining({ title: REFUSAL, variant: "destructive" })));
    expect(fakeSupabase.writes()).toEqual([]);
  });

  it("2.3 x $1.00 is refused too, as manage-invoices would refuse it", async () => {
    const user = userEvent.setup();
    await fillLine(user, "2.3", "1.00");
    await user.click(screen.getByRole("button", { name: "Save Quote" }));

    await waitFor(() => expect(toasts.calls).toContainEqual(expect.objectContaining({ title: REFUSAL })));
    expect(fakeSupabase.writes()).toEqual([]);
  });

  it("on a phone, the picker is told to keep decimals and its 1.5 is saved as 1.5", async () => {
    device.mobile = true;
    const user = userEvent.setup();
    renderForm();
    await screen.findByText("Jane Homeowner");
    expect(picker.allowDecimalQuantity).toBe(true);
    const header = screen.getByText("Line items").parentElement as HTMLElement;
    await user.click(header.querySelector("button") as HTMLElement);
    await user.click(await screen.findByRole("button", { name: "pick labour" }));
    await user.click(screen.getByRole("button", { name: "Save Quote" }));

    await waitFor(() => expect(lineInserts()).toHaveLength(1));
    const [line] = lineInserts()[0].payload as Row[];
    expect(line).toMatchObject({ quantity: 1.5, unit_amount: 1000, amount: 1500 });
  });
});
