/**
 * COLLECT DEPOSIT'S CARD FORM CONTROLS DO WHAT THEY SAY (QT-20).
 *
 * Three controls on the screen did nothing. "Name on card" was an uncontrolled
 * field nothing read, the billing address "Change" link had no handler, and
 * "Save card for future use" had no state and rendered for a bank payment too.
 *
 *   - Name on card is gone. Stripe Checkout collects the cardholder's name, and
 *     sending the typed name would rename the client's Stripe customer.
 *   - Change opens the client record, as it does on Collect Payment. The address
 *     is the client's, and it is not sent to Stripe.
 *   - Save card is offered for a card charge to a client with an email on file,
 *     because a kept card lives on the Stripe customer found by that email, and
 *     the charge request says whether it was ticked.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";

const state = vi.hoisted(() => ({
  quote: {} as Record<string, unknown>,
  edgeInvocations: [] as Array<{ name: string; body: Record<string, unknown> }>,
}));

vi.mock("@/integrations/supabase/client", () => {
  type Row = Record<string, unknown>;
  type Result = { data: Row | null; error: null };
  const builder = (table: string) => {
    const settle = (): Promise<Result> => {
      if (table === "quotes") return Promise.resolve({ data: state.quote, error: null });
      if (table === "company_settings") {
        return Promise.resolve({ data: { cc_surcharge_pct: 0, company_name: "Test Pools", email: "ops@test" }, error: null });
      }
      return Promise.resolve({ data: null, error: null });
    };
    const api = {
      select: () => api,
      eq: () => api,
      ilike: () => api,
      in: () => api,
      order: () => api,
      single: () => settle(),
      maybeSingle: () => settle(),
      then: (onFulfilled: (r: Result) => unknown) => settle().then(onFulfilled),
    };
    return api;
  };
  const rest = { rpc: () => Promise.resolve({ data: [], error: null }) };
  return {
    supabase: {
      from: (table: string) => builder(table),
      auth: { getUser: () => Promise.resolve({ data: { user: { id: "user-1" } }, error: null }) },
      functions: {
        invoke: (name: string, opts: { body: Record<string, unknown> }) => {
          state.edgeInvocations.push({ name, body: opts?.body ?? {} });
          return Promise.resolve({ data: { url: "https://checkout.stripe.test/c/pay/cs_test" }, error: null });
        },
      },
      rest,
      rpc(this: { rest: typeof rest }) {
        return this.rest.rpc();
      },
    },
  };
});

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ isAdmin: true, isManager: false }) }));
vi.mock("@/lib/activity-log", () => ({ logActivity: () => undefined }));
vi.mock("@/lib/open-external", () => ({ openExternal: () => undefined }));
vi.mock("@/components/PaymentReceiptEmailDialog", () => ({ default: () => null }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: () => undefined }), toast: () => undefined }));

import CollectDeposit from "@/pages/CollectDeposit";

/** A $200 quote with a $100 fixed deposit. */
const QUOTE = {
  id: "q-1",
  customer_id: "cust-1",
  property_id: "loc-1",
  amount_total: 20000,
  deposit_mode: "deposit",
  deposit_type: "fixed",
  deposit_value: 100,
  deposit_paid_cents: 0,
  customers: { name: "Jane Homeowner", email: "jane@example.com", address: "1 Pool Way" },
  locations: { name: "Main", address: "1 Pool Way", city: "Boca Raton", state: "FL", zip: "33431" },
};

function renderScreen() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/quotes/q-1/collect-deposit"]}>
        <Routes>
          <Route path="/quotes/:id/collect-deposit" element={<CollectDeposit />} />
          <Route path="/customer/:id" element={<div>client record</div>} />
          <Route path="*" element={<div>navigated away</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function chooseCard(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("combobox"));
  // The Stripe card option is listed first; the record-only one comes later.
  const options = (await screen.findAllByRole("option")).filter((o) => /credit\/debit card/i.test(o.textContent ?? ""));
  await user.click(options[0]);
}

const saveCardBox = () => screen.queryByRole("checkbox", { name: "Save card for future use" });
const charges = () => state.edgeInvocations.filter((c) => c.name === "collect-deposit");

describe("CollectDeposit — card form controls", () => {
  beforeEach(() => {
    state.quote = { ...QUOTE, customers: { ...QUOTE.customers } };
    state.edgeInvocations = [];
  });

  it("asks to save the card when Save card is ticked on a card charge", async () => {
    const user = userEvent.setup();
    renderScreen();
    await chooseCard(user);
    await user.click(saveCardBox()!);
    expect(saveCardBox()).toBeChecked();
    await user.click(screen.getByRole("button", { name: /^Charge \$100\.00$/ }));
    await waitFor(() => expect(charges()).toHaveLength(1));
    expect(charges()[0].body).toMatchObject({ payment_method_type: "card", save_payment_method: true });
  });

  it("offers no Save card for a bank payment, and a bank charge asks to save nothing", async () => {
    const user = userEvent.setup();
    renderScreen();
    await screen.findByRole("combobox");
    expect(saveCardBox()).toBeNull();
    await user.click(screen.getByRole("button", { name: /^Charge via ACH/ }));
    await waitFor(() => expect(charges()).toHaveLength(1));
    expect(charges()[0].body).toMatchObject({ payment_method_type: "us_bank_account", save_payment_method: false });
  });

  it("offers no Save card for a client with no email on file", async () => {
    state.quote = { ...QUOTE, customers: { ...QUOTE.customers, email: null } };
    const user = userEvent.setup();
    renderScreen();
    await chooseCard(user);
    expect(saveCardBox()).toBeNull();
    await user.click(screen.getByRole("button", { name: /^Charge \$100\.00$/ }));
    await waitFor(() => expect(charges()).toHaveLength(1));
    expect(charges()[0].body.save_payment_method).toBe(false);
  });

  it("has no Name on card field", async () => {
    renderScreen();
    await screen.findByRole("combobox");
    expect(screen.queryByPlaceholderText("Name on card")).toBeNull();
  });

  it("opens the client record from the billing address Change link", async () => {
    const user = userEvent.setup();
    renderScreen();
    await user.click(await screen.findByRole("button", { name: "Change" }));
    expect(await screen.findByText("client record")).toBeInTheDocument();
  });
});
