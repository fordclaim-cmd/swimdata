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
 *
 * WHAT CHANGED. The manual "Save Payment" path no longer writes those rows from
 * the browser: it calls collect-deposit, which recomputes required / paid /
 * in-flight / remaining server-side and does the writing itself. So the
 * assertions moved from "the browser inserted this invoice" to "the browser
 * asked the server for exactly this, and wrote NOTHING of its own" — which is a
 * stronger statement of the same property, because the row-writing is now
 * behind a boundary a stale or tampered client cannot talk its way past.
 *
 * The surcharge assertions split accordingly: the RATE the screen shows the
 * office is still pinned here (it must never be invented), and the amount that
 * reaches the books is pinned in the edge function, which derives the fee from
 * its own read of company_settings and never from the request.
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
    edgeInvocations: [] as Array<{ name: string; body: Record<string, unknown> }>,
  };
});

vi.mock("@/integrations/supabase/client", () => {
  type Row = Record<string, unknown>;
  type Result = { data: Row | null; error: { message: string } | null };
  interface Builder {
    select: (...args: unknown[]) => Builder;
    limit: (...args: unknown[]) => Builder;
    eq: (...args: unknown[]) => Builder;
    ilike: (...args: unknown[]) => Builder;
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
    let columns = "*";

    const settle = (): Promise<Result> => {
      if (op === "insert") {
        return Promise.resolve(ok(table === "invoices" ? { id: "inv-1", invoice_number: 1001 } : null));
      }
      if (op === "update") return Promise.resolve(ok(null));
      if (table === "quotes") return Promise.resolve(ok(state.quote));
      if (table === "company_settings") {
        // A pending read stays pending — that is the exact state the old
        // `?? 3` fallback quietly papered over.
        if (state.settings === null) return new Promise<Result>(() => undefined);
        // Honour the column list, so a narrow reader gets a narrow row — the
        // way PostgREST answers it, and the shape a shared cache key hands on.
        const row = state.settings.data;
        if (columns === "*" || !row) return Promise.resolve(state.settings);
        const narrow: Row = {};
        for (const col of columns.split(",").map((c) => c.trim())) {
          if (col in row) narrow[col] = row[col];
        }
        return Promise.resolve({ data: narrow, error: state.settings.error });
      }
      return Promise.resolve(ok(null));
    };

    const api: Builder = {
      select: (...args: unknown[]) => {
        if (typeof args[0] === "string") columns = args[0];
        return api;
      },
      limit: () => api,
      eq: () => api,
      ilike: () => api,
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
    rpc: () => Promise.resolve({ data: [], error: null }),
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
      rest,
      // Reaches through `this`, like supabase-js's rpc(). A plain arrow function
      // here hid a detached `supabase.rpc` call that threw in production.
      rpc(this: { rest: typeof rest }) {
        return this.rest.rpc();
      },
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
import { DocumentCompanyHeader } from "@/components/DocumentCompanyHeader";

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
  // The write is the EDGE CALL now, not an insert from this component.
  await waitFor(() => expect(state.edgeInvocations.length).toBeGreaterThan(0));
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

    // Nothing on screen offers to charge a fee at 0%.
    expect(screen.queryByText(/processing fee/i)).toBeNull();

    const attempted = await attemptRecordedCardPayment(user);
    expect(attempted).toBe(true);

    // ONE call, carrying the BASE deposit and the method KEY. The surcharge is
    // not in it and must not be: collect-deposit reads cc_surcharge_pct itself
    // and derives the fee from its own read, so a client that believed in a fee
    // cannot put one on a homeowner's invoice.
    expect(state.edgeInvocations).toHaveLength(1);
    expect(state.edgeInvocations[0].name).toBe("collect-deposit");
    expect(state.edgeInvocations[0].body.action).toBe("record_manual_deposit");
    expect(state.edgeInvocations[0].body.amount_cents).toBe(10000);
    expect(state.edgeInvocations[0].body.payment_method).toBe("record_card");
    expect(state.edgeInvocations[0].body).not.toHaveProperty("surcharge_cents");

    // And the browser wrote nothing at all.
    expect(state.invoiceInserts).toEqual([]);
    expect(state.lineItemInserts).toEqual([]);
    expect(state.quoteUpdates).toEqual([]);
  });

  it("applies exactly the configured rate when one is set", async () => {
    state.settings = { data: { cc_surcharge_pct: 3.5, company_name: "Test Pools", email: "ops@test" }, error: null };
    const user = userEvent.setup();
    renderScreen();
    await screen.findByRole("combobox");

    // The rate the office is SHOWN is exactly the configured one — 3.5% of a
    // $100.00 deposit is $3.50, total $103.50. Asserted BEFORE the save,
    // because a successful save navigates away. This is the half that has to be
    // pinned in the browser: it is the number the office reads out to the
    // customer before running the card.
    await user.click(screen.getByRole("combobox"));
    const cardOptions = (await screen.findAllByRole("option")).filter((o) =>
      /credit\/debit card/i.test(o.textContent ?? ""),
    );
    await user.click(cardOptions[cardOptions.length - 1]);
    expect(screen.getByText("Credit Card Processing Fee (3.5%)")).toBeTruthy();
    expect(screen.getByText("$3.50")).toBeTruthy();
    // The total appears in the breakdown AND on the Charge button; both must
    // read $103.50, so assert on all of them rather than on "exactly one".
    expect(screen.getAllByText("$103.50").length).toBeGreaterThan(0);

    const attempted = await attemptRecordedCardPayment(user);
    expect(attempted).toBe(true);

    // The request still carries the BASE amount only.
    expect(state.edgeInvocations).toHaveLength(1);
    expect(state.edgeInvocations[0].body.amount_cents).toBe(10000);
    expect(state.edgeInvocations[0].body.payment_method).toBe("record_card");
    expect(state.invoiceInserts).toEqual([]);
    expect(state.quoteUpdates).toEqual([]);
  });

  it("shows the configured card fee when the quote page's header has already cached a narrower company_settings row", async () => {
    // The office opens a quote (its document header reads company_name, phone,
    // email, website and logo_path) and then taps Collect Deposit. Both screens
    // live in ONE QueryClient, exactly as in the app. The header used to share
    // the ["company-settings"] key with this page, so the page was handed the
    // header's row, found no cc_surcharge_pct in it, and showed no fee while
    // collect-deposit charged one.
    state.settings = {
      data: { company_name: "Test Pools", email: "ops@test", cc_surcharge_pct: 3 },
      error: null,
    };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const tree = (screenEl: JSX.Element) => (
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/quotes/q-1/collect-deposit"]}>
          <Routes>
            <Route path="/quotes/:id/collect-deposit" element={screenEl} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );
    const user = userEvent.setup();
    const { rerender } = render(tree(<DocumentCompanyHeader />));
    await screen.findByText("Test Pools");

    rerender(tree(<CollectDeposit />));
    await screen.findByRole("combobox");
    await user.click(screen.getByRole("combobox"));
    const cardOptions = (await screen.findAllByRole("option")).filter((o) =>
      /credit\/debit card/i.test(o.textContent ?? ""),
    );
    expect(cardOptions.some((o) => /\(\+3% fee\)/.test(o.textContent ?? ""))).toBe(true);
    await user.click(cardOptions[cardOptions.length - 1]);
    expect(screen.getByText(/includes 3% card fee/i)).toBeTruthy();
    expect(screen.getByText("Credit Card Processing Fee (3%)")).toBeTruthy();
  });
});
