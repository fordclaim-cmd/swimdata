/**
 * CollectDeposit writes money: it inserts a "paid" invoice, a card-fee line
 * item, and credits quotes.deposit_paid_cents. Every one of those numbers used
 * to be derived from `cc_surcharge_pct ?? 3` — a hardcoded rate that applied
 * whenever the company_settings read had not resolved or had thrown. The column
 * is NOT NULL DEFAULT 0 and every tenant stores 0.00, so that 3% was invented,
 * billed, marked paid and credited against the quote.
 *
 * These tests pin both directions:
 *   - an unresolved or failed settings read must BLOCK the write entirely
 *   - a settings read that succeeds must produce EXACTLY the configured rate,
 *     including 0
 *
 * Run against the pre-fix component, the two "blocked" cases fail by reporting
 * the invoice this screen inserted anyway: amount_due 10300 on a 10000 deposit.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";

const state = vi.hoisted(() => {
  type Row = Record<string, unknown>;
  return {
    /** null means the company_settings read never resolves (still in flight). */
    settings: null as { data: Row | null; error: { message: string } | null } | null,
    quote: {} as Row,
    invoiceInserts: [] as Row[],
    lineItemInserts: [] as Row[],
    quoteUpdates: [] as Row[],
    edgeInvocations: [] as string[],
  };
});

vi.mock("@/integrations/supabase/client", () => {
  type Row = Record<string, unknown>;
  type Result = { data: Row | null; error: { message: string } | null };
  interface Builder {
    select: (...args: unknown[]) => Builder;
    eq: (...args: unknown[]) => Builder;
    in: (...args: unknown[]) => Builder;
    order: (...args: unknown[]) => Builder;
    insert: (rows: Row) => Builder;
    update: (rows: Row) => Builder;
    single: () => Promise<Result>;
    maybeSingle: () => Promise<Result>;
    then: (onFulfilled: (r: Result) => unknown) => Promise<unknown>;
  }

  const ok = (data: Row | null): Result => ({ data, error: null });

  const builder = (table: string): Builder => {
    let op: "select" | "insert" | "update" = "select";

    const settle = (): Promise<Result> => {
      if (op === "insert") {
        return Promise.resolve(ok(table === "invoices" ? { id: "inv-1", invoice_number: 1001 } : null));
      }
      if (op === "update") return Promise.resolve(ok(null));
      if (table === "quotes") return Promise.resolve(ok(state.quote));
      if (table === "company_settings") {
        // A pending read stays pending — that is the exact state the old
        // `?? 3` fallback quietly papered over.
        return state.settings === null
          ? new Promise<Result>(() => undefined)
          : Promise.resolve(state.settings);
      }
      return Promise.resolve(ok(null));
    };

    const api: Builder = {
      select: () => api,
      eq: () => api,
      in: () => api,
      order: () => api,
      insert: (rows: Row) => {
        op = "insert";
        if (table === "invoices") state.invoiceInserts.push(rows);
        if (table === "invoice_line_items") state.lineItemInserts.push(rows);
        return api;
      },
      update: (rows: Row) => {
        op = "update";
        if (table === "quotes") state.quoteUpdates.push(rows);
        return api;
      },
      single: () => settle(),
      maybeSingle: () => settle(),
      then: (onFulfilled) => settle().then(onFulfilled),
    };
    return api;
  };

  return {
    supabase: {
      from: (table: string) => builder(table),
      auth: { getUser: () => Promise.resolve({ data: { user: { id: "user-1" } }, error: null }) },
      functions: {
        invoke: (name: string) => {
          state.edgeInvocations.push(name);
          return Promise.resolve({ data: { url: "https://stripe.test/checkout" }, error: null });
        },
      },
      rpc: () => Promise.resolve({ data: null, error: null }),
    },
  };
});

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ isAdmin: true, isManager: false }) }));
vi.mock("@/lib/activity-log", () => ({ logActivity: () => undefined }));
vi.mock("@/components/PaymentReceiptEmailDialog", () => ({ default: () => null }));

const toasts = vi.hoisted(() => ({ calls: [] as Array<Record<string, unknown>> }));
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: (t: Record<string, unknown>) => toasts.calls.push(t) }),
  toast: (t: Record<string, unknown>) => toasts.calls.push(t),
}));

import CollectDeposit from "@/pages/CollectDeposit";

/** A $200 quote with a $100 fixed deposit — 10000 cents before any card fee. */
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
          <Route path="*" element={<div>navigated away</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/**
 * Drives the screen the way an office user would to record a card payment:
 * pick "Credit/debit card" from the "Create a payment record" group, then hit
 * Save Payment. Returns false when the UI never offered the controls — which is
 * what "the write is blocked" looks like from the outside.
 */
async function attemptRecordedCardPayment(user: ReturnType<typeof userEvent.setup>) {
  const trigger = screen.queryByRole("combobox");
  if (!trigger) return false;
  await user.click(trigger);

  const cardOptions = (await screen.findAllByRole("option")).filter((o) =>
    /credit\/debit card/i.test(o.textContent ?? ""),
  );
  if (cardOptions.length === 0) return false;
  // Two entries match: the Stripe checkout one and the record-only one. The
  // record-only one is last, and it is the one that writes to the database.
  await user.click(cardOptions[cardOptions.length - 1]);

  const save = screen.queryByRole("button", { name: /^save payment$/i });
  if (!save) return false;
  await user.click(save);
  await waitFor(() => expect(state.invoiceInserts.length).toBeGreaterThan(0));
  return true;
}

describe("CollectDeposit — card surcharge", () => {
  beforeEach(() => {
    state.settings = { data: { cc_surcharge_pct: 0, company_name: "Test Pools", email: "ops@test" }, error: null };
    state.quote = { ...QUOTE };
    state.invoiceInserts = [];
    state.lineItemInserts = [];
    state.quoteUpdates = [];
    state.edgeInvocations = [];
    toasts.calls = [];
  });

  it("takes no payment while the surcharge rate is still loading", async () => {
    state.settings = null;
    const user = userEvent.setup();
    renderScreen();

    // Give the quote query time to land; the page must still not be payable.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });

    const attempted = await attemptRecordedCardPayment(user);
    expect(state.invoiceInserts).toEqual([]);
    expect(state.lineItemInserts).toEqual([]);
    expect(attempted).toBe(false);
    expect(screen.queryByRole("button", { name: /charge/i })).toBeNull();
  });

  it("refuses to collect when the surcharge rate cannot be read", async () => {
    state.settings = { data: null, error: { message: "company_settings unavailable" } };
    const user = userEvent.setup();
    renderScreen();

    await screen.findByText(/payment settings unavailable/i);

    const attempted = await attemptRecordedCardPayment(user);
    expect(state.invoiceInserts).toEqual([]);
    expect(state.lineItemInserts).toEqual([]);
    expect(state.quoteUpdates).toEqual([]);
    expect(attempted).toBe(false);
  });

  it("adds no card fee when the tenant's configured rate is 0", async () => {
    const user = userEvent.setup();
    renderScreen();
    await screen.findByRole("combobox");

    const attempted = await attemptRecordedCardPayment(user);
    expect(attempted).toBe(true);

    expect(state.invoiceInserts).toHaveLength(1);
    expect(state.invoiceInserts[0].amount_due).toBe(10000);
    expect(state.invoiceInserts[0].amount_paid).toBe(10000);
    // One line item only: the deposit. No "Credit Card Processing Fee".
    expect(state.lineItemInserts).toHaveLength(1);
    expect(String(state.lineItemInserts[0].description)).not.toMatch(/processing fee/i);
    await waitFor(() => expect(state.quoteUpdates).toHaveLength(1));
    expect(state.quoteUpdates[0].deposit_paid_cents).toBe(10000);
  });

  it("applies exactly the configured rate when one is set", async () => {
    state.settings = { data: { cc_surcharge_pct: 3.5, company_name: "Test Pools", email: "ops@test" }, error: null };
    const user = userEvent.setup();
    renderScreen();
    await screen.findByRole("combobox");

    const attempted = await attemptRecordedCardPayment(user);
    expect(attempted).toBe(true);

    expect(state.invoiceInserts[0].amount_due).toBe(10350);
    expect(state.lineItemInserts).toHaveLength(2);
    expect(state.lineItemInserts[1].description).toBe("Credit Card Processing Fee (3.5%)");
    expect(state.lineItemInserts[1].amount).toBe(350);
  });
});
