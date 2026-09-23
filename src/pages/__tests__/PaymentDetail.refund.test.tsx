/**
 * A REFUND THAT LEFT STRIPE BUT COULD NOT BE BOOKED MUST SAY SO (IP-08).
 *
 * manage-invoices refund_charge answers 500 with
 * `{ error, refund, requires_reconciliation: true }` when Stripe refunded and
 * the ledger or invoice write failed. PaymentDetail looked for the flag in
 * `data`, which supabase-js leaves null on every non-2xx, so the office was
 * shown "Refund failed" for money that had already gone back, and the obvious
 * next move was to refund again.
 *
 * Two things hid the warning, and both are exercised here through the REAL
 * toast pipeline:
 *   1. the flag was never read off `error.context`;
 *   2. use-toast humanizes the description of every destructive toast, and
 *      friendly-errors' status-code rules match the digits inside "$500.00"
 *      (and $401.xx, $403.xx, $404.xx, $429.xx), replacing "Do NOT refund
 *      again" with "Please try again". $500.00 is the case that proves the
 *      warning survives that; $40.00 is the ordinary one.
 *
 * The client mock has the global readable-errors wrapper installed, as
 * main.tsx installs it in production, so the body has been read once already
 * by the time the page asks for it.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";

const state = vi.hoisted(() => ({
  invocations: [] as Array<{ name: string; body: Record<string, unknown> }>,
}));

const CHARGE = {
  id: "ch_test_1",
  amount: 150_000,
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
  receipt_url: "https://pay.stripe.com/receipts/ch_test_1",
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
        if (body.action === "get_charge_detail") return { data: { charge: CHARGE }, error: null };
        if (body.action === "refund_charge") {
          const cents = Number(body.amount_cents);
          // manage-invoices' real answer when stripe.refunds.create succeeded
          // and the books could not be written.
          const response = new Response(
            JSON.stringify({
              error:
                `Stripe refunded $${(cents / 100).toFixed(2)} (refund re_test), but it could not be written to the books. ` +
                `The money HAS left the account -- reconcile this invoice against Stripe by hand.`,
              refund: { id: "re_test", amount: cents, status: "succeeded" },
              requires_reconciliation: true,
            }),
            { status: 500, headers: { "Content-Type": "application/json" } },
          );
          return {
            data: null,
            error: Object.assign(new Error("Edge Function returned a non-2xx status code"), { context: response }),
          };
        }
        return { data: null, error: new Error(`unexpected invoke ${name}`) };
      },
    },
  };
  installReadableEdgeFunctionErrors(client);
  return { supabase: client };
});

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ isAdmin: true, isManager: false }) }));
vi.mock("@/lib/company", () => ({ useCompanyName: () => "Test Pools" }));
vi.mock("@/lib/open-external", () => ({ openExternal: vi.fn() }));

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

async function refund(amount: string) {
  const user = userEvent.setup();
  renderPage();
  await user.click(await screen.findByRole("button", { name: /more/i }));
  await user.click(await screen.findByRole("menuitem", { name: /issue a refund/i }));
  const input = await screen.findByLabelText(/amount/i);
  await user.clear(input);
  await user.type(input, amount);
  await user.click(screen.getByRole("button", { name: /confirm refund/i }));
  await waitFor(() => expect(state.invocations.some((c) => c.body.action === "refund_charge")).toBe(true));
}

describe("PaymentDetail — a refund Stripe made that the books did not record", () => {
  beforeEach(() => {
    state.invocations = [];
  });

  it.each([
    ["500.00", "$500.00"],
    ["40.00", "$40.00"],
  ])("warns the office not to refund %s again", async (typed, shown) => {
    await refund(typed);

    const title = await screen.findByText((text) => /Refund sent.*not recorded/.test(text) && text.includes(shown));
    expect(title).toBeInTheDocument();
    expect(await screen.findByText(/Do NOT refund again/)).toBeInTheDocument();
    expect(screen.queryByText("Refund failed")).not.toBeInTheDocument();
    expect(state.invocations.find((c) => c.body.action === "refund_charge")?.body).toMatchObject({
      charge_id: CHARGE.id,
      amount_cents: Math.round(Number(typed) * 100),
    });
  });
});
