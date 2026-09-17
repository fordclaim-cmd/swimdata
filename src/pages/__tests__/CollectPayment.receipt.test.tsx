/**
 * SAVE & EMAIL RECEIPT EMAILS THE AMOUNT THAT WAS RECORDED (IP-36).
 *
 * Collect Payment mounts its receipt dialog with the page, before any payment
 * exists, and the dialog used to write its message once at mount. So the
 * message the office confirmed, and the customer was emailed, said "your
 * payment of $0.00". The receipt request also named no payment, and the server
 * keyed the send on the invoice and the amount alone, so a second instalment of
 * the same amount on the same invoice within Resend's 24-hour window was never
 * delivered. The dialog now opens with the settled amount, and each recorded
 * payment carries its own receipt_key.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";

const state = vi.hoisted(() => ({
  invocations: [] as Array<{ name: string; body: Record<string, unknown> }>,
}));

const ANCHOR = {
  id: "inv-a",
  customer_id: "cust-1",
  customers: { name: "Jane Homeowner", email: "jane@example.com", address: "1 Pool Way", city: "Boca Raton", state: "FL", zip: "33431" },
};
const OUTSTANDING = [
  { id: "inv-a", invoice_number: 101, due_date: "2099-01-10", amount_due: 7000, amount_paid: 0, status: "sent", property_id: null, description: "A" },
  { id: "inv-b", invoice_number: 102, due_date: "2099-01-20", amount_due: 3000, amount_paid: 0, status: "sent", property_id: null, description: "B" },
];

vi.mock("@/integrations/supabase/client", () => {
  type Result = { data: unknown; error: null };
  const builder = (table: string) => {
    const result = (single: boolean): Result => {
      if (table === "invoices") return { data: single ? ANCHOR : OUTSTANDING, error: null };
      if (table === "company_settings") {
        return { data: { cc_surcharge_pct: 0, company_name: "Test Pools", email: "ops@test.example" }, error: null };
      }
      return { data: single ? null : [], error: null };
    };
    const api = {
      select: () => api,
      eq: () => api,
      in: () => api,
      single: () => Promise.resolve(result(true)),
      maybeSingle: () => Promise.resolve(result(true)),
      then: (onFulfilled: (r: Result) => unknown) => Promise.resolve(result(false)).then(onFulfilled),
    };
    return api;
  };
  return {
    supabase: {
      from: (table: string) => builder(table),
      functions: {
        invoke: async (name: string, opts: { body: Record<string, unknown> }) => {
          const body = opts?.body ?? {};
          state.invocations.push({ name, body });
          if (body.action === "list_payment_methods") return { data: { payment_methods: [] }, error: null };
          if (body.action === "collect_payment") return { data: { success: true, settled: true, amount_cents: 10000 }, error: null };
          if (name === "send-payment-receipt") return { data: { success: true, suppressed: false }, error: null };
          return { data: null, error: new Error(`unexpected invoke ${name}`) };
        },
      },
    },
  };
});

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ isAdmin: true, isManager: false }) }));
vi.mock("@/lib/activity-log", () => ({ logActivity: () => undefined }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: () => undefined }), toast: () => undefined }));

import CollectPayment from "@/pages/CollectPayment";

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/invoices/inv-a/collect-payment"]}>
        <Routes>
          <Route path="/invoices/:id/collect-payment" element={<CollectPayment />} />
          <Route path="*" element={<div>navigated away</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

describe("CollectPayment — Save & Email Receipt", () => {
  beforeEach(() => {
    state.invocations = [];
  });

  it("opens the receipt with the amount recorded and sends it with a key for this payment", async () => {
    const user = userEvent.setup();
    renderPage();

    // Check is a record method, the only kind that offers Save & Email Receipt.
    await user.click(await screen.findByRole("combobox"));
    await user.click(await screen.findByRole("option", { name: "Check" }));
    // Tick the second invoice so the payment is $70 + $30.
    const boxes = screen.getAllByRole("checkbox", { name: /Select invoice 102/ });
    await user.click(boxes[0]);
    await user.click(screen.getByRole("button", { name: /Save & Email Receipt/ }));

    const dialog = await screen.findByRole("dialog");
    const message = document.getElementById("receipt-body") as HTMLTextAreaElement;
    expect(message.value).toContain("$100.00");
    expect(message.value).not.toContain("$0.00");

    await user.click(within(dialog).getByRole("button", { name: /send email/i }));
    await waitFor(() => expect(state.invocations.filter((c) => c.name === "send-payment-receipt")).toHaveLength(1));
    const body = state.invocations.find((c) => c.name === "send-payment-receipt")!.body;
    expect(body.invoice_id).toBe("inv-a");
    expect(body.amount_cents).toBe(10000);
    expect(String(body.receipt_key)).toMatch(UUID);
  });
});
