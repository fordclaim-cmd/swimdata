/**
 * The homeowner's quotes in the client portal (QT-08, QT-17).
 *
 * The portal listed and opened quotes the office had not sent, and a quote that
 * failed to load left the page spinning. There was no way to approve a quote
 * and no button for the decline action the server already had, although the
 * send dialogs and the email promise the link lets the homeowner approve.
 *
 * These render the real page against a stubbed client-portal (fetch answers by
 * action) and a stubbed Stripe, and pin what the homeowner sees and what the
 * page posts:
 *   - a draft is never listed, and a quote that answers 404 says it is not
 *     available instead of spinning;
 *   - a reload that fails once the quote is on screen keeps it there;
 *   - an open quote offers Approve and Decline, each behind a confirmation;
 *   - Decline is withheld once deposit money is paid or clearing, because
 *     nothing online refunds it, and the homeowner is told to contact the
 *     company instead;
 *   - an answered quote offers neither, and a declined one is not told the work
 *     will be scheduled;
 *   - a deposit refused because the quote's job has already been invoiced, or
 *     because the quote closed since the page loaded, is explained in the
 *     deposit panel, not as an error beside a spinner (QT-02).
 */
import type { ReactNode } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";

const toasts = vi.hoisted(() => [] as Array<{ title?: string; description?: string; variant?: string }>);

vi.mock("@/hooks/use-toast", () => ({
  toast: (t: { title?: string; description?: string; variant?: string }) => {
    toasts.push(t);
  },
}));
vi.mock("@stripe/stripe-js", () => ({ loadStripe: () => Promise.resolve({}) }));
vi.mock("@stripe/react-stripe-js", () => ({
  Elements: ({ children }: { children: ReactNode }) => <div data-testid="elements">{children}</div>,
  PaymentElement: () => <div data-testid="payment-element" />,
  useStripe: () => ({ confirmPayment: () => new Promise(() => undefined) }),
  useElements: () => ({}),
}));

import ClientPortal from "../portal/ClientPortal";

type Json = Record<string, unknown>;
type Answer = { status: number; json: unknown };
type Handler = (body: Json) => Answer | Promise<Answer>;

const calls: Json[] = [];
const ok = (json: unknown): Answer => ({ status: 200, json });

const QUOTE_ID = "aaaaaaaa-1111-4111-8111-111111111111";

function installFetch(handlers: Record<string, Handler>) {
  const all: Record<string, Handler> = {
    bootstrap: () =>
      ok({
        customer: { name: "Pat Homeowner" },
        company: { company_name: "Blue Water Pools" },
        stripe_publishable_key: "pk_test_stub",
        stripe_account: null,
      }),
    list_invoices: () => ok({ invoices: [] }),
    ...handlers,
  };
  globalThis.fetch = vi.fn(async (_url: unknown, init?: { body?: unknown }) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as Json;
    calls.push(body);
    const handler = all[String(body.action)];
    const answer = handler ? await handler(body) : { status: 409, json: { error: `unhandled ${String(body.action)}` } };
    return { ok: answer.status >= 200 && answer.status < 300, status: answer.status, json: async () => answer.json } as Response;
  }) as unknown as typeof fetch;
}

const callsTo = (action: string) => calls.filter((c) => c.action === action);

function quoteAnswer(status: string, deposit: Partial<Record<string, number>> = {}, over: Json = {}): Answer {
  return ok({
    quote: {
      id: QUOTE_ID,
      quote_number: 1042,
      subject: "Pump and filter",
      status,
      amount_total: 40000,
      quote_line_items: [{ id: "li-1", description: "Pump motor", quantity: 1, unit_amount: 40000, amount: 40000 }],
      ...over,
    },
    customer: { name: "Pat Homeowner" },
    deposit: { required_cents: 0, paid_cents: 0, in_flight_cents: 0, remaining_cents: 0, ...deposit },
  });
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/portal/:token" element={<ClientPortal />} />
      </Routes>
    </MemoryRouter>,
  );
}

const openQuote = async () => {
  renderAt(`/portal/tok_1?quote=${QUOTE_ID}`);
  await screen.findByRole("heading", { name: "Pump and filter" });
};

beforeEach(() => {
  calls.length = 0;
  toasts.length = 0;
});
afterEach(() => {
  cleanup();
});

describe("the quote list", () => {
  it("never lists a draft, even from a server that still sends one", async () => {
    const sent = { id: "bbbbbbbb-2222-4222-8222-222222222222", status: "sent", amount_total: 12500, created_at: "2026-09-01T00:00:00Z", sent_at: "2026-09-01T00:00:00Z" };
    const draft = { id: "cccccccc-3333-4333-8333-333333333333", status: "draft", amount_total: 5000, created_at: "2026-09-02T00:00:00Z", sent_at: null };
    installFetch({ list_quotes: () => ok({ quotes: [draft, sent] }) });
    renderAt("/portal/tok_1");
    await screen.findByRole("heading", { name: "Your invoices" });
    await userEvent.click(screen.getAllByRole("button", { name: "Quotes" })[0]);
    await screen.findByText("Quote #BBBBBBBB");
    expect(screen.queryByText("Quote #CCCCCCCC")).toBeNull();
  });

  it("says there are no quotes when the only one is a draft", async () => {
    const draft = { id: "cccccccc-3333-4333-8333-333333333333", status: "draft", amount_total: 5000, created_at: "2026-09-02T00:00:00Z" };
    installFetch({ list_quotes: () => ok({ quotes: [draft] }) });
    renderAt("/portal/tok_1");
    await screen.findByRole("heading", { name: "Your invoices" });
    await userEvent.click(screen.getAllByRole("button", { name: "Quotes" })[0]);
    await screen.findByText("No quotes yet.");
  });
});

describe("opening a quote", () => {
  it("says a quote that answers 404 is not available, and stops spinning", async () => {
    installFetch({ get_quote: () => ({ status: 404, json: { error: "Quote not found" } }) });
    renderAt(`/portal/tok_1?quote=${QUOTE_ID}`);
    await screen.findByRole("heading", { name: "This quote isn't available" });
    expect(document.querySelector(".animate-spin")).toBeNull();
  });

  it("treats a draft from a server without the status gate as not available", async () => {
    installFetch({ get_quote: () => quoteAnswer("draft") });
    renderAt(`/portal/tok_1?quote=${QUOTE_ID}`);
    await screen.findByRole("heading", { name: "This quote isn't available" });
    expect(screen.queryByRole("button", { name: /approve/i })).toBeNull();
  });

  it("keeps the quote on screen when a reload fails", async () => {
    let reads = 0;
    installFetch({
      get_quote: () => (++reads === 1 ? quoteAnswer("viewed") : { status: 503, json: { error: "Could not load this quote; please try again" } }),
      approve_quote: () => ok({ ok: true, status: "approved" }),
    });
    await openQuote();
    await userEvent.click(screen.getByRole("button", { name: "Approve quote" }));
    await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(reads).toBe(2));
    await waitFor(() => expect(toasts.some((t) => t.title === "Could not refresh this quote")).toBe(true));
    expect(screen.getByRole("heading", { name: "Pump and filter" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "This quote isn't available" })).toBeNull();
  });
});

describe("approving and declining", () => {
  it("offers Approve and Decline on a viewed quote with no deposit, and approving posts approve_quote then reloads", async () => {
    let reads = 0;
    installFetch({
      get_quote: () => (++reads === 1 ? quoteAnswer("viewed") : quoteAnswer("approved")),
      approve_quote: () => ok({ ok: true, status: "approved" }),
    });
    await openQuote();
    expect(screen.getByRole("button", { name: "Decline" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Approve quote" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Approve this quote?")).toBeInTheDocument();
    expect(within(dialog).getByText(/\$400\.00/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(callsTo("approve_quote")).toHaveLength(1));
    expect(callsTo("approve_quote")[0]).toMatchObject({ token: "tok_1", quote_id: QUOTE_ID });
    await waitFor(() => expect(callsTo("get_quote")).toHaveLength(2));
    const approveAt = calls.indexOf(callsTo("approve_quote")[0]);
    expect(calls.indexOf(callsTo("get_quote")[1])).toBeGreaterThan(approveAt);
    expect(toasts.some((t) => t.title === "Quote approved")).toBe(true);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Approve quote" })).toBeNull());
    expect(screen.queryByRole("button", { name: "Decline" })).toBeNull();
    expect(screen.getByText(/You approved this quote/)).toBeInTheDocument();
  });

  it("declining posts decline_quote with the typed reason", async () => {
    installFetch({
      get_quote: () => quoteAnswer("viewed"),
      decline_quote: () => ok({ ok: true, status: "declined" }),
    });
    await openQuote();
    await userEvent.click(screen.getByRole("button", { name: "Decline" }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.type(within(dialog).getByRole("textbox"), "Went with another company");
    await userEvent.click(within(dialog).getByRole("button", { name: "Decline quote" }));
    await waitFor(() => expect(callsTo("decline_quote")).toHaveLength(1));
    expect(callsTo("decline_quote")[0]).toMatchObject({ quote_id: QUOTE_ID, reason: "Went with another company" });
    expect(toasts.some((t) => t.title === "Quote declined")).toBe(true);
  });

  it("withholds Decline once part of the deposit is paid, and says how to cancel", async () => {
    installFetch({
      get_quote: () => quoteAnswer("viewed", { required_cents: 10000, paid_cents: 5000, remaining_cents: 5000 }),
      create_deposit_payment_intent: () => ({ status: 409, json: { error: "blocked in this test" } }),
    });
    await openQuote();
    expect(screen.getByRole("button", { name: "Approve quote" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Decline" })).toBeNull();
    expect(screen.getByText(/To cancel it, contact Blue Water Pools/)).toBeInTheDocument();
  });

  it("withholds Decline while a bank payment for the deposit is clearing", async () => {
    installFetch({
      get_quote: () => quoteAnswer("sent", { required_cents: 10000, paid_cents: 0, in_flight_cents: 10000, remaining_cents: 0 }),
    });
    await openQuote();
    expect(screen.getByRole("button", { name: "Approve quote" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Decline" })).toBeNull();
  });

  it("the Approve dialog says a deposit is still due on a quote that asks for one", async () => {
    installFetch({
      get_quote: () => quoteAnswer("viewed", { required_cents: 10000, remaining_cents: 10000 }),
      create_deposit_payment_intent: () => ({ status: 409, json: { error: "blocked in this test" } }),
    });
    await openQuote();
    await userEvent.click(screen.getByRole("button", { name: "Approve quote" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/A deposit of \$100\.00 is due on this quote/)).toBeInTheDocument();
  });

  it.each(["declined", "approved", "converted", "expired"])("offers neither on a %s quote", async (status) => {
    installFetch({ get_quote: () => quoteAnswer(status) });
    await openQuote();
    expect(screen.queryByRole("button", { name: "Approve quote" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Decline" })).toBeNull();
  });

  it("does not tell a homeowner who declined that the work will be scheduled", async () => {
    installFetch({ get_quote: () => quoteAnswer("declined") });
    await openQuote();
    expect(screen.getByText(/You declined this quote/)).toBeInTheDocument();
    expect(screen.queryByText(/We'll be in touch to schedule the work/)).toBeNull();
  });

  it("a decline refused for a deposit on file shows the server's reason and reloads", async () => {
    installFetch({
      get_quote: () => quoteAnswer("viewed"),
      decline_quote: () => ({
        status: 409,
        json: {
          error: "A deposit has been paid on this quote, so it can't be declined online. Please contact us to cancel it.",
          code: "deposit_on_file",
        },
      }),
    });
    await openQuote();
    await userEvent.click(screen.getByRole("button", { name: "Decline" }));
    await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Decline quote" }));
    await waitFor(() =>
      expect(toasts.some((t) => t.description === "A deposit has been paid on this quote, so it can't be declined online. Please contact us to cancel it.")).toBe(true),
    );
    await waitFor(() => expect(callsTo("get_quote")).toHaveLength(2));
  });
});

describe("a deposit that is no longer due (QT-02)", () => {
  const depositOwed = { required_cents: 10000, remaining_cents: 10000 };

  it("says the work was invoiced when the server refuses the deposit for that, with no error and no pay form", async () => {
    installFetch({
      get_quote: () => quoteAnswer("approved", depositOwed),
      create_deposit_payment_intent: () => ({
        status: 409,
        json: {
          error: "Work on this quote has already been invoiced, so no deposit is due here. Anything owed is on that invoice.",
          code: "quote_deposit_billed_on_invoice",
        },
      }),
    });
    await openQuote();
    await screen.findByText(/Work on this quote has already been invoiced, so no deposit is due here\. Anything owed is on that invoice\. Contact Blue Water Pools with any questions\./);
    expect(screen.queryByText("Deposit due")).toBeNull();
    expect(screen.queryByText("Preparing secure payment…")).toBeNull();
    expect(screen.queryByTestId("payment-element")).toBeNull();
    expect(toasts.filter((t) => t.variant === "destructive")).toEqual([]);
    expect(callsTo("create_deposit_payment_intent")).toHaveLength(1);
  });

  it("the Approve dialog does not say a deposit is due once the work was invoiced", async () => {
    installFetch({
      get_quote: () => quoteAnswer("viewed", depositOwed),
      create_deposit_payment_intent: () => ({
        status: 409,
        json: { error: "Work on this quote has already been invoiced.", code: "quote_deposit_billed_on_invoice" },
      }),
    });
    await openQuote();
    await screen.findByText(/Work on this quote has already been invoiced/);
    await userEvent.click(screen.getByRole("button", { name: "Approve quote" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByText(/A deposit of/)).toBeNull();
  });

  it("says the quote is no longer open when it closed after the page loaded, with no error", async () => {
    installFetch({
      get_quote: () => quoteAnswer("sent", depositOwed),
      create_deposit_payment_intent: () => ({
        status: 409,
        json: { error: "This quote is no longer open, so no deposit can be paid on it. Please contact us.", code: "quote_not_payable", status: "declined" },
      }),
    });
    await openQuote();
    await screen.findByText(/This quote is no longer open, so no deposit is due\. Contact Blue Water Pools with any questions\./);
    expect(screen.queryByText("Deposit due")).toBeNull();
    expect(screen.queryByText("Preparing secure payment…")).toBeNull();
    expect(toasts.filter((t) => t.variant === "destructive")).toEqual([]);
  });

  it("says a converted quote's deposit is billed on the job's invoice, and asks for no intent", async () => {
    installFetch({ get_quote: () => quoteAnswer("converted", depositOwed) });
    await openQuote();
    expect(
      screen.getByText(
        "This quote is now a job, so no deposit is due here. Anything owed will be billed on the job's invoice. Contact Blue Water Pools with any questions.",
      ),
    ).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText("Deposit due")).toBeNull();
    expect(callsTo("create_deposit_payment_intent")).toEqual([]);
  });
});
