/**
 * THE DEPOSIT CAN BE TAKEN TWICE, VIA THE OFFICE ROUTE.
 *
 * quotes.deposit_paid_cents is the deposit ledger. The client portal credits
 * it, the Stripe-checkout webhook credits it, and this screen credits it at the
 * bottom of handleManualPayment. It was written here and READ nowhere:
 *
 *   const outstandingCents = displayDepositCents;   // a pure alias
 *
 * "Outstanding Deposit" was therefore just the CONFIGURED deposit restated, and
 * the amount guard capped on quote.amount_total. A homeowner who had already
 * paid their deposit through the portal was shown the full amount still owing,
 * and the office collected it a second time.
 *
 * These tests pin the ledger as a gate:
 *   - fully paid  -> the screen refuses; nothing is inserted, nothing credited
 *   - part paid   -> only the REMAINDER is offered and charged
 *   - over-typing -> capped on what remains, not on the quote total
 *
 * Run against the pre-fix component, the first case fails by reporting the
 * second full-deposit invoice this screen inserted anyway.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";

const state = vi.hoisted(() => {
  type Row = Record<string, unknown>;
  return {
    settings: null as { data: Row | null; error: { message: string } | null } | null,
    quote: {} as Row,
    invoiceInserts: [] as Row[],
    lineItemInserts: [] as Row[],
    quoteUpdates: [] as Row[],
    edgeInvocations: [] as Array<{ name: string; body: Record<string, unknown> }>,
    /** quote_deposit_holds rows still pending for this quote. */
    holds: [] as Row[],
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
        invoke: (name: string, opts: { body: Record<string, unknown> }) => {
          const body = opts?.body ?? {};
          state.edgeInvocations.push({ name, body });
          // The manual path now goes through collect-deposit as well, so the
          // fake has to answer in that action's shape. The row-writing that
          // used to happen in the browser happens behind this call now.
          if (body.action === "record_manual_deposit") {
            return Promise.resolve({
              data: {
                recorded: true,
                invoice_id: "inv-1",
                invoice_number: 1001,
                amount_cents: body.amount_cents,
              },
              error: null,
            });
          }
          return Promise.resolve({ data: { url: "https://stripe.test/checkout" }, error: null });
        },
      },
      rpc: (fn: string) =>
        Promise.resolve(
          fn === "quote_deposit_holds_in_flight"
            ? { data: state.holds, error: null }
            : { data: null, error: null },
        ),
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

/** A $200 quote with a $100 fixed deposit — 10000 cents required. */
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

/** Picks the record-only card method and presses Save Payment. */
async function attemptRecordedCardPayment(user: ReturnType<typeof userEvent.setup>) {
  const trigger = screen.queryByRole("combobox");
  if (!trigger) return false;
  await user.click(trigger);
  const cardOptions = (await screen.findAllByRole("option")).filter((o) =>
    /credit\/debit card/i.test(o.textContent ?? ""),
  );
  if (cardOptions.length === 0) return false;
  await user.click(cardOptions[cardOptions.length - 1]);

  const save = screen.queryByRole("button", { name: /^save payment$/i });
  if (!save) return false;
  if (save.hasAttribute("disabled")) return false;
  await user.click(save);
  return true;
}

describe("CollectDeposit — the deposit ledger gates the office route", () => {
  beforeEach(() => {
    state.settings = { data: { cc_surcharge_pct: 0, company_name: "Test Pools", email: "ops@test" }, error: null };
    state.quote = { ...QUOTE };
    state.invoiceInserts = [];
    state.lineItemInserts = [];
    state.quoteUpdates = [];
    state.edgeInvocations = [];
    state.holds = [];
    toasts.calls = [];
  });

  it("refuses to take a deposit that the ledger says is already paid in full", async () => {
    // The homeowner already paid $100 through the portal; the webhook credited
    // quotes.deposit_paid_cents. Nothing about the quote itself changed.
    state.quote = { ...QUOTE, deposit_paid_cents: 10000 };
    const user = userEvent.setup();
    renderScreen();
    await screen.findByRole("combobox");

    expect(await screen.findByText(/already been paid in full/i)).toBeTruthy();

    const attempted = await attemptRecordedCardPayment(user);
    expect(attempted).toBe(false);
    expect(state.invoiceInserts).toEqual([]);
    expect(state.lineItemInserts).toEqual([]);
    expect(state.quoteUpdates).toEqual([]);

    // The Stripe route is closed too — not just the record-only one.
    expect(screen.queryByRole("button", { name: /charge/i })).toBeNull();
    expect(state.edgeInvocations).toEqual([]);
  });

  it("offers and charges only the remainder when the ledger shows a part payment", async () => {
    // $40 already collected against a $100 deposit.
    state.quote = { ...QUOTE, deposit_paid_cents: 4000 };
    const user = userEvent.setup();
    renderScreen();
    await screen.findByRole("combobox");

    const attempted = await attemptRecordedCardPayment(user);
    expect(attempted).toBe(true);
    await waitFor(() => expect(state.edgeInvocations.length).toBeGreaterThan(0));

    // 6000, not the full 10000 the pre-fix screen would have taken again.
    expect(state.edgeInvocations[0].name).toBe("collect-deposit");
    expect(state.edgeInvocations[0].body.action).toBe("record_manual_deposit");
    expect(state.edgeInvocations[0].body.amount_cents).toBe(6000);

    // THE POINT OF THE MOVE: the browser writes none of it. The paid invoice,
    // its line item and the deposit credit are all the edge function's now, so
    // a client with a stale cache — or one that has been tampered with — has
    // nothing to write to. It can only ask, and be told 409.
    expect(state.invoiceInserts).toEqual([]);
    expect(state.lineItemInserts).toEqual([]);
    expect(state.quoteUpdates).toEqual([]);
  });

  it("caps a typed amount on what remains, not on the quote total", async () => {
    state.quote = { ...QUOTE, deposit_paid_cents: 4000 };
    const user = userEvent.setup();
    renderScreen();
    await screen.findByRole("combobox");

    // $150 is well inside the $200 quote total — the old guard's only cap — but
    // only $60 of the deposit remains.
    const amount = screen.getByRole("spinbutton");
    await user.clear(amount);
    await user.type(amount, "150");

    const attempted = await attemptRecordedCardPayment(user);
    expect(attempted).toBe(true);
    // The click landed but the write was refused.
    await waitFor(() =>
      expect(toasts.calls.some((t) => /exceeds what is outstanding/i.test(String(t.title)))).toBe(true),
    );
    expect(state.invoiceInserts).toEqual([]);
    expect(state.quoteUpdates).toEqual([]);
    // The convenience check stopped it before the round trip — but the server
    // caps on the remainder as well, and that cap is the one that counts.
    expect(state.edgeInvocations).toEqual([]);
  });

  it("refuses while a bank payment for the deposit is still clearing", async () => {
    // NOTHING has settled: deposit_paid_cents is 0 and there is no deposit
    // invoice. What exists is a quote_deposit_holds row — the customer's bank
    // has been debited for the full $100 and ACH will not settle it for days.
    //
    // Before that record existed, both figures this screen reads were 0, it
    // showed the FULL deposit outstanding, and Save Payment took it again. The
    // only trace of the in-flight money was a line of prose on quotes.notes.
    state.quote = { ...QUOTE, deposit_paid_cents: 0 };
    state.holds = [
      {
        id: "hold-1",
        amount_cents: 10000,
        stripe_object_id: "pi_test_inflight",
        stripe_object_kind: "payment_intent",
        source: "client_portal",
        created_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 14 * 86400000).toISOString(),
      },
    ];
    const user = userEvent.setup();
    renderScreen();
    await screen.findByRole("combobox");

    // Said in its own words. "Already paid" would be a false statement about
    // money the bank can still return.
    expect(await screen.findByText(/is still clearing/i)).toBeTruthy();
    expect(screen.queryByText(/already been paid in full/i)).toBeNull();

    const attempted = await attemptRecordedCardPayment(user);
    expect(attempted).toBe(false);
    expect(state.invoiceInserts).toEqual([]);
    expect(state.quoteUpdates).toEqual([]);
    expect(state.edgeInvocations).toEqual([]);
    // The Stripe route is closed too — not just the record-only one.
    expect(screen.queryByRole("button", { name: /charge/i })).toBeNull();
  });

  it("offers only what a partial in-flight payment leaves", async () => {
    // $40 settled, $30 debited and clearing, against a $100 deposit. The
    // remainder is $30 — the in-flight money is subtracted but is NOT added to
    // "already paid", because it has not been paid.
    state.quote = { ...QUOTE, deposit_paid_cents: 4000 };
    state.holds = [
      {
        id: "hold-2",
        amount_cents: 3000,
        stripe_object_id: "cs_test_inflight",
        stripe_object_kind: "checkout_session",
        source: "collect_deposit",
        created_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 14 * 86400000).toISOString(),
      },
    ];
    const user = userEvent.setup();
    renderScreen();
    await screen.findByRole("combobox");

    const attempted = await attemptRecordedCardPayment(user);
    expect(attempted).toBe(true);
    await waitFor(() => expect(state.edgeInvocations.length).toBeGreaterThan(0));
    expect(state.edgeInvocations[0].body.amount_cents).toBe(3000);
    expect(state.invoiceInserts).toEqual([]);
    expect(state.quoteUpdates).toEqual([]);
  });
});
