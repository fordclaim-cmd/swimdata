/**
 * SEND RECEIPT SENDS THE CUSTOMER A RECEIPT (IP-25).
 *
 * The button on a charge's detail page only opened Stripe's receipt page in a
 * new tab, the same thing "Download PDF" does, and sent the customer nothing.
 * It now opens the same confirm dialog Collect Payment uses and, on Send Email,
 * asks send-payment-receipt to send it for THIS charge. The page names the
 * charge and nothing else: the amount and the recipient come from the tenant's
 * own payments ledger and customer row on the server, never from the browser.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";

const state = vi.hoisted(() => ({
  invocations: [] as Array<{ name: string; body: Record<string, unknown> }>,
  receipt: null as null | (() => { data: unknown; error: unknown }),
  charge: {} as Record<string, unknown>,
}));

const openExternal = vi.hoisted(() => vi.fn());

const CHARGE = {
  id: "ch_test_receipt",
  amount: 12_500,
  amount_refunded: 0,
  currency: "usd",
  status: "succeeded",
  paid: true,
  refunded: false,
  created: 1_760_000_000,
  customer_name: "Jane Homeowner",
  customer_email: "jane@example.com",
  customer_phone: null,
  customer_address: "1 Pool Way",
  payment_method_type: "card",
  card_brand: "visa",
  card_last4: "4242",
  card_exp_month: 12,
  card_exp_year: 2030,
  card_name: "Jane Homeowner",
  description: "Invoice payment",
  invoice_id: null,
  invoice_number: null,
  receipt_url: "https://pay.stripe.com/receipts/ch_test_receipt",
  billing_address: null,
  metadata: null,
};

vi.mock("@/integrations/supabase/client", async () => {
  const { installReadableEdgeFunctionErrors } = await vi.importActual<typeof import("@/lib/edge-errors")>(
    "@/lib/edge-errors",
  );
  const client = {
    functions: {
      invoke: async (name: string, opts: { body: Record<string, unknown> }) => {
        const body = opts?.body ?? {};
        state.invocations.push({ name, body });
        if (body.action === "get_charge_detail") return { data: { charge: state.charge }, error: null };
        if (name === "send-payment-receipt" && state.receipt) return state.receipt();
        return { data: null, error: new Error(`unexpected invoke ${name}`) };
      },
    },
  };
  installReadableEdgeFunctionErrors(client);
  return { supabase: client };
});

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ isAdmin: true, isManager: false }) }));
vi.mock("@/lib/company", () => ({ useCompanyName: () => "Test Pools" }));
vi.mock("@/lib/open-external", () => ({ openExternal }));

import PaymentDetail from "@/pages/PaymentDetail";
import { Toaster } from "@/components/ui/toaster";

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/payments/transaction/${CHARGE.id}`]}>
        <Routes>
          <Route path="/payments/transaction/:id" element={<PaymentDetail />} />
        </Routes>
      </MemoryRouter>
      <Toaster />
    </QueryClientProvider>,
  );
}

const receiptCalls = () => state.invocations.filter((c) => c.name === "send-payment-receipt");

describe("PaymentDetail — Send Receipt", () => {
  beforeEach(() => {
    state.invocations = [];
    state.charge = { ...CHARGE };
    state.receipt = () => ({ data: { success: true, suppressed: false, recipient: "jane@example.com" }, error: null });
    openExternal.mockClear();
  });

  it("confirms, then asks the server to send a receipt for this charge, naming no amount", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Send Receipt" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/Payment receipt sent to Jane Homeowner/)).toBeInTheDocument();
    // Nothing is sent until the office confirms.
    expect(receiptCalls()).toHaveLength(0);

    await user.click(within(dialog).getByRole("button", { name: /send email/i }));
    await waitFor(() => expect(receiptCalls()).toHaveLength(1));
    const body = receiptCalls()[0].body;
    expect(body.charge_id).toBe(CHARGE.id);
    expect(body).not.toHaveProperty("amount_cents");
    expect(body).not.toHaveProperty("invoice_id");
    expect(typeof body.subject).toBe("string");
    expect(typeof body.message).toBe("string");

    expect(await screen.findByText("Receipt emailed")).toBeInTheDocument();
    expect(openExternal).not.toHaveBeenCalled();
  });

  it("reports the server's refusal and keeps the dialog open", async () => {
    state.receipt = () => ({
      data: null,
      error: Object.assign(new Error("Edge Function returned a non-2xx status code"), {
        context: new Response(JSON.stringify({ error: "That payment was refunded in full; no receipt was sent" }), {
          status: 409,
          headers: { "Content-Type": "application/json" },
        }),
      }),
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Send Receipt" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: /send email/i }));

    expect(await screen.findByText("Receipt not sent")).toBeInTheDocument();
    expect(await screen.findByText(/refunded in full; no receipt was sent/)).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(openExternal).not.toHaveBeenCalled();
  });

  it("is not offered for a charge that was refunded in full", async () => {
    state.charge = { ...CHARGE, refunded: true, amount_refunded: CHARGE.amount };
    renderPage();
    expect(await screen.findByRole("button", { name: "Send Receipt" })).toBeDisabled();
  });
});
