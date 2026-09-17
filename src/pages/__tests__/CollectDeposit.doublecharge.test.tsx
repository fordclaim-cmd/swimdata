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
 *
 * THE MOCK CLIENT HAS TO FAIL THE WAY THE REAL ONE DOES. supabase-js's rpc() is
 * a method whose body is `this.rest.rpc(...)`. This file used to fake it as a
 * plain arrow function that never touched `this`, so when the screen copied
 * `supabase.rpc` into a local and called it on its own, every test here stayed
 * green while production threw before a request went out and showed "Deposit
 * history unavailable" on every quote. The fake now reaches through `this`, so
 * a detached call throws here too (test modules are strict ESM).
 *
 * The same goes for what the screen reads: invoices honour the `.ilike` filter
 * the screen applies, the manual-record fake credits the ledger as
 * collect-deposit does, and the receipt dialog is captured rather than dropped,
 * because what it is handed after a save is what a homeowner is emailed.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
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
    /** Every invoice on the quote's customer, before the screen's filters. */
    invoices: [] as Row[],
    rpcCalls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
  };
});

/**
 * What the screen hands PaymentReceiptEmailDialog. The real dialog builds its
 * message body from `amountFormatted` when it mounts and again whenever it opens
 * (IP-36); the screen also keys it on the saved invoice, so `mounts` records
 * that prop at every mount and `latest` the props of the last render.
 */
const dialog = vi.hoisted(() => ({
  latest: null as null | {
    open: boolean;
    amountFormatted: string;
    onSend: (subject: string, body: string) => Promise<void>;
  },
  mounts: [] as string[],
}));

vi.mock("@/integrations/supabase/client", () => {
  type Row = Record<string, unknown>;
  type Result = { data: unknown; error: { message: string } | null };
  interface Builder {
    select: (...args: unknown[]) => Builder;
    eq: (...args: unknown[]) => Builder;
    ilike: (column: string, pattern: string) => Builder;
    in: (...args: unknown[]) => Builder;
    order: (...args: unknown[]) => Builder;
    insert: (rows: Row) => Builder;
    update: (rows: Row) => Builder;
    single: () => Promise<Result>;
    maybeSingle: () => Promise<Result>;
    then: (onFulfilled: (r: Result) => unknown) => Promise<unknown>;
  }

  const ok = (data: unknown): Result => ({ data, error: null });

  // SQL ILIKE: `%` is any run, `_` is one character, the whole value must
  // match, case is ignored, and a NULL column never matches.
  const ilikeMatches = (value: unknown, pattern: string) => {
    if (value === null || value === undefined) return false;
    const source = pattern
      .split("")
      .map((c) => (c === "%" ? ".*" : c === "_" ? "." : c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
      .join("");
    return new RegExp(`^${source}$`, "is").test(String(value));
  };

  const builder = (table: string): Builder => {
    let op: "select" | "insert" | "update" = "select";
    const ilikes: Array<[string, string]> = [];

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
      if (table === "invoices") {
        return Promise.resolve(
          ok(state.invoices.filter((row) => ilikes.every(([column, pattern]) => ilikeMatches(row[column], pattern)))),
        );
      }
      return Promise.resolve(ok(null));
    };

    const api: Builder = {
      select: () => api,
      eq: () => api,
      ilike: (column: string, pattern: string) => {
        ilikes.push([column, pattern]);
        return api;
      },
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

  const rest = {
    rpc(fn: string, args: Record<string, unknown> = {}) {
      state.rpcCalls.push({ fn, args });
      return Promise.resolve(
        fn === "quote_deposit_holds_in_flight" ? { data: state.holds, error: null } : { data: null, error: null },
      );
    },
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
            // Credited as collect-deposit credits it, so the refetch the screen
            // makes after a save sees what production sees: nothing left owing.
            state.quote = {
              ...state.quote,
              deposit_paid_cents: Number(state.quote.deposit_paid_cents || 0) + Number(body.amount_cents),
            };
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
          if (name === "send-payment-receipt") {
            return Promise.resolve({ data: { success: true, suppressed: false }, error: null });
          }
          return Promise.resolve({ data: { url: "https://stripe.test/checkout" }, error: null });
        },
      },
      rest,
      // Method shorthand reaching through `this`, exactly like supabase-js.
      rpc(this: { rest: typeof rest }, fn: string, args?: Record<string, unknown>) {
        return this.rest.rpc(fn, args);
      },
    },
  };
});

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ isAdmin: true, isManager: false }) }));
vi.mock("@/lib/activity-log", () => ({ logActivity: () => undefined }));
vi.mock("@/components/PaymentReceiptEmailDialog", async () => {
  const { useState } = await import("react");
  type Props = NonNullable<typeof dialog.latest>;
  return {
    default: function CapturedReceiptDialog(props: Props) {
      dialog.latest = props;
      useState(() => {
        dialog.mounts.push(props.amountFormatted);
        return null;
      });
      return null;
    },
  };
});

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

/** Picks the record-only card method and presses Save Payment (or `button`). */
async function attemptRecordedCardPayment(
  user: ReturnType<typeof userEvent.setup>,
  button: RegExp = /^save payment$/i,
) {
  const trigger = screen.queryByRole("combobox");
  if (!trigger) return false;
  await user.click(trigger);
  const cardOptions = (await screen.findAllByRole("option")).filter((o) =>
    /credit\/debit card/i.test(o.textContent ?? ""),
  );
  if (cardOptions.length === 0) return false;
  await user.click(cardOptions[cardOptions.length - 1]);

  const save = screen.queryByRole("button", { name: button });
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
    state.invoices = [];
    state.rpcCalls = [];
    dialog.latest = null;
    dialog.mounts = [];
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

  it("reads the in-flight holds through the client, so the screen renders", async () => {
    // From 2026-08-27 the screen copied supabase.rpc into a local and called it
    // on its own. rpc() reaches through `this`, so the read threw before any
    // request went out and every quote showed "Deposit history unavailable".
    renderScreen();
    await screen.findByRole("combobox");

    expect(screen.queryByText(/deposit history unavailable/i)).toBeNull();
    // No p_company_id: under the browser's JWT the table's RLS is the fence.
    expect(state.rpcCalls[0]).toEqual({ fn: "quote_deposit_holds_in_flight", args: { p_quote_id: "q-1" } });
  });

  it("a stale hold does not contradict a deposit paid in full", async () => {
    // Settled money already covers the deposit. A hold that is still pending
    // on top of it must not produce "becomes collectable again": collect-deposit
    // judges settled money first and answers 409 whatever the bank does.
    state.quote = { ...QUOTE, deposit_paid_cents: 10000 };
    state.holds = [
      {
        id: "hold-3",
        amount_cents: 10000,
        stripe_object_id: "pi_test_stale",
        stripe_object_kind: "payment_intent",
        source: "client_portal",
        created_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 14 * 86400000).toISOString(),
      },
    ];
    renderScreen();
    await screen.findByRole("combobox");

    expect(await screen.findByText(/already been paid in full/i)).toBeTruthy();
    expect(screen.queryByText(/becomes collectable again/i)).toBeNull();
    // The default method is ACH through Stripe: its Charge button is there,
    // and it must not be pressable.
    expect(screen.getByRole("button", { name: /charge via ach/i }).hasAttribute("disabled")).toBe(true);
    expect(state.edgeInvocations).toEqual([]);
  });

  it("a refunded deposit can be collected again, as collect-deposit judges it", async () => {
    // The ledger was credited and never decremented; the deposit invoice
    // records the refund. reconcileDepositPaid lets the invoice win, so the
    // server would take the deposit again, and the office must be offered it.
    state.quote = { ...QUOTE, deposit_paid_cents: 10000 };
    state.invoices = [{ amount_paid: 0, status: "refunded", description: "Deposit for Quote #Q-1" }];
    const user = userEvent.setup();
    renderScreen();
    await screen.findByRole("combobox");

    expect(screen.queryByText(/already been paid in full/i)).toBeNull();
    const attempted = await attemptRecordedCardPayment(user);
    expect(attempted).toBe(true);
    await waitFor(() => expect(state.edgeInvocations.length).toBeGreaterThan(0));
    expect(state.edgeInvocations[0].body.action).toBe("record_manual_deposit");
    expect(state.edgeInvocations[0].body.amount_cents).toBe(10000);
  });

  it("a refunded invoice that is not a deposit does not reopen a paid deposit", async () => {
    // The matcher accepts the quote's id prefix anywhere in a description, so
    // this row matches the rule. The edge functions never fetch it (their read
    // is narrowed by the deposit prefilter), so it must not reach this screen's
    // reconciliation either, or its refund would lower the paid figure here
    // alone and offer a deposit collect-deposit refuses.
    state.quote = { ...QUOTE, deposit_paid_cents: 10000 };
    state.invoices = [{ amount_paid: 0, status: "refunded", description: "Refund for Quote Q-1" }];
    const user = userEvent.setup();
    renderScreen();
    await screen.findByRole("combobox");

    expect(await screen.findByText(/already been paid in full/i)).toBeTruthy();
    const attempted = await attemptRecordedCardPayment(user);
    expect(attempted).toBe(false);
    expect(state.edgeInvocations).toEqual([]);
  });

  it("a lost ledger credit still counts the paid deposit invoice", async () => {
    // The ledger credit is the write that can be lost; the invoice is written
    // first. The paid deposit invoice must still count, and the prefilter must
    // keep it.
    state.quote = { ...QUOTE, deposit_paid_cents: 0 };
    state.invoices = [{ amount_paid: 4000, status: "paid", description: "Deposit for Quote #Q-1" }];
    const user = userEvent.setup();
    renderScreen();
    await screen.findByRole("combobox");

    const attempted = await attemptRecordedCardPayment(user);
    expect(attempted).toBe(true);
    await waitFor(() => expect(state.edgeInvocations.length).toBeGreaterThan(0));
    expect(state.edgeInvocations[0].body.amount_cents).toBe(6000);
  });

  it("a hold larger than what remains blocks as still clearing, not as paid", async () => {
    // $40 settled and $100 clearing on a $100 deposit. Nothing can be taken,
    // but the reason is the clearing money, and it is not paid.
    state.quote = { ...QUOTE, deposit_paid_cents: 4000 };
    state.holds = [
      {
        id: "hold-4",
        amount_cents: 10000,
        stripe_object_id: "pi_test_large",
        stripe_object_kind: "payment_intent",
        source: "client_portal",
        created_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 14 * 86400000).toISOString(),
      },
    ];
    renderScreen();
    await screen.findByRole("combobox");

    expect(await screen.findByText(/is still clearing/i)).toBeTruthy();
    expect(screen.getByText(/nothing further can be collected here/i)).toBeTruthy();
    expect(screen.queryByText(/already been paid in full/i)).toBeNull();
    // The default method is ACH through Stripe: its Charge button is there,
    // and it must not be pressable.
    expect(screen.getByRole("button", { name: /charge via ach/i }).hasAttribute("disabled")).toBe(true);
    expect(state.edgeInvocations).toEqual([]);
  });

  it("Save & Email Receipt sends the receipt for the amount recorded, not the recomputed zero", async () => {
    // After the save the screen refetches, sees the deposit paid, and its
    // outstanding figure drops to 0. The receipt must still say $60.00.
    state.quote = { ...QUOTE, deposit_paid_cents: 4000 };
    const user = userEvent.setup();
    renderScreen();
    await screen.findByRole("combobox");

    const attempted = await attemptRecordedCardPayment(user, /^save & email receipt$/i);
    expect(attempted).toBe(true);
    await waitFor(() => expect(dialog.latest?.open).toBe(true));
    expect(state.edgeInvocations[0].body.amount_cents).toBe(6000);
    expect(dialog.latest!.amountFormatted).toBe("$60.00");
    expect(dialog.mounts.at(-1)).toBe("$60.00");

    await act(() => dialog.latest!.onSend("Receipt", "Thanks"));
    const receipt = state.edgeInvocations.find((c) => c.name === "send-payment-receipt");
    expect(receipt?.body).toMatchObject({ invoice_id: "inv-1", amount_cents: 6000 });
  });

  it("the receipt message is rebuilt from a typed partial amount", async () => {
    // The dialog once wrote its message only when it mounted. Mounted with the
    // page, it quoted the $60.00 outstanding while $30.00 was recorded.
    state.quote = { ...QUOTE, deposit_paid_cents: 4000 };
    const user = userEvent.setup();
    renderScreen();
    await screen.findByRole("combobox");

    const amount = screen.getByRole("spinbutton");
    await user.clear(amount);
    await user.type(amount, "30");

    const attempted = await attemptRecordedCardPayment(user, /^save & email receipt$/i);
    expect(attempted).toBe(true);
    await waitFor(() => expect(dialog.latest?.open).toBe(true));
    expect(dialog.mounts.at(-1)).toBe("$30.00");

    await act(() => dialog.latest!.onSend("Receipt", "Thanks"));
    const receipt = state.edgeInvocations.find((c) => c.name === "send-payment-receipt");
    expect(receipt?.body).toMatchObject({ invoice_id: "inv-1", amount_cents: 3000 });
  });
});
