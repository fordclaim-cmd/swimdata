/**
 * Paying and saving a payment method in the client portal (QT-11, IP-37, IP-26).
 *
 * QT-11: the deposit page asked for its intent with no payment method, so the
 * server built a card intent with the tenant's surcharge while "Deposit due" and
 * "Pay" showed the deposit alone. There was no bank option.
 *
 * IP-37: "Save payment method for future services" lived inside the pay form,
 * which mounts only after the intent exists, and the intent was never asked for
 * again, so ticking it changed nothing.
 *
 * IP-26: a method saved in the wallet was confirmed at Stripe and never reported,
 * so it never reached the office's saved methods.
 *
 * QT-11, the follow-up: most connected accounts cannot take bank payments, so a
 * bank-first page must learn that once for the whole portal session and offer
 * card; and a bank payment Stripe holds for microdeposit verification is still a
 * live payment, so the page must say so and offer no second way to pay.
 *
 * And the review items these fixes must not reopen:
 *   - a figure from an earlier intent is never shown once the panel moved on
 *     (a deposit received, or a failed switch to the other method);
 *   - a reload after a payment never clears the form or asks for a second
 *     intent, even when the confirm action failed and the balance still shows;
 *   - nothing that asks for a new intent can be used while a payment is being
 *     confirmed, because that would unmount the form confirming it.
 *
 * The page is real; client-portal is a fetch stub answering by action, and
 * Stripe.js is a stub whose confirmPayment the test controls.
 */
import type { ReactNode } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";

type ConfirmResult = {
  error?: { message: string; type?: string; code?: string; payment_intent?: { id: string; status: string } };
  paymentIntent?: { id: string; status: string; next_action?: unknown };
};

const MICRODEPOSIT_URL = "https://payments.stripe.com/microdeposit/pacs_test";

/** What Stripe.js answers for a bank payment held until microdeposits verify the account. */
const microdepositResult = (id: string): ConfirmResult => ({
  paymentIntent: {
    id,
    status: "requires_action",
    next_action: { type: "verify_with_microdeposits", verify_with_microdeposits: { hosted_verification_url: MICRODEPOSIT_URL } },
  },
});

/** What Stripe.js answers for confirming an intent the server has since cancelled. */
const canceledIntentError = (id: string): ConfirmResult => ({
  error: {
    type: "invalid_request_error",
    code: "payment_intent_unexpected_state",
    message: "This PaymentIntent's payment_method could not be updated because it has a status of canceled.",
    payment_intent: { id, status: "canceled" },
  },
});

const stripeState = vi.hoisted(() => ({
  confirmPayment: (() => Promise.resolve({})) as () => Promise<ConfirmResult>,
  confirmPaymentCalls: 0,
  confirmSetup: (() => Promise.resolve({})) as () => Promise<{ setupIntent?: { id: string; status: string } }>,
  confirmSetupCalls: 0,
}));
const toasts = vi.hoisted(() => [] as Array<{ title?: string; description?: string; variant?: string }>);

vi.mock("@/hooks/use-toast", () => ({
  toast: (t: { title?: string; description?: string; variant?: string }) => {
    toasts.push(t);
  },
}));
vi.mock("@stripe/stripe-js", () => ({ loadStripe: () => Promise.resolve({}) }));
vi.mock("@stripe/react-stripe-js", () => ({
  Elements: ({ children, options }: { children: ReactNode; options?: { clientSecret?: string } }) => (
    <div data-testid="elements" data-client-secret={options?.clientSecret}>
      {children}
    </div>
  ),
  PaymentElement: () => <div data-testid="payment-element" />,
  useStripe: () => ({
    confirmPayment: () => {
      stripeState.confirmPaymentCalls += 1;
      return stripeState.confirmPayment();
    },
    confirmSetup: () => {
      stripeState.confirmSetupCalls += 1;
      return stripeState.confirmSetup();
    },
  }),
  useElements: () => ({}),
}));

import ClientPortal from "../portal/ClientPortal";

type Json = Record<string, unknown>;
type Answer = { status: number; json: unknown };
type Handler = (body: Json) => Answer | Promise<Answer>;

const calls: Json[] = [];
const ok = (json: unknown): Answer => ({ status: 200, json });

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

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

/** What client-portal answers when the company's Stripe account refuses a bank intent. */
const bankUnavailable = (): Answer => ({
  status: 409,
  json: {
    error: "Bank payments aren't available online yet. Please pay by card.",
    code: "payment_method_unavailable",
    method: "us_bank_account",
  },
});

/** Settle any effect a render set off, so a call it should not make would have been made. */
const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/portal/:token" element={<ClientPortal />} />
      </Routes>
    </MemoryRouter>,
  );
}

const renderedSecret = () => screen.queryByTestId("elements")?.getAttribute("data-client-secret") ?? null;
const bankButton = () => screen.getByRole("button", { name: /Bank \(ACH\)/ });
const cardButton = () => screen.getByRole("button", { name: /Credit\/Debit Card/ });
const saveBox = () => screen.getByRole("checkbox", { name: "Save payment method for future services" });

beforeEach(() => {
  calls.length = 0;
  toasts.length = 0;
  stripeState.confirmPaymentCalls = 0;
  stripeState.confirmSetupCalls = 0;
  stripeState.confirmPayment = () => Promise.resolve({});
  stripeState.confirmSetup = () => Promise.resolve({});
});
afterEach(() => {
  cleanup();
});

/* ── Deposits ────────────────────────────────────────────────────────────── */

const QUOTE_ID = "aaaaaaaa-1111-4111-8111-111111111111";

function quoteAnswer(deposit: Partial<Record<string, number>>, status = "sent"): Answer {
  return ok({
    quote: { id: QUOTE_ID, quote_number: 1042, subject: "Pump and filter", status, amount_total: 40000, quote_line_items: [] },
    customer: { name: "Pat Homeowner" },
    deposit: { required_cents: 10000, paid_cents: 0, in_flight_cents: 0, remaining_cents: 10000, ...deposit },
  });
}

/** What create_deposit_payment_intent answers for a $100 deposit at a 3% card surcharge. */
function depositIntent(body: Json): Answer {
  const card = body.payment_method_type === "card";
  const save = body.save_method === true ? "_save" : "";
  return ok({
    client_secret: `pi_${card ? "card" : "bank"}${save}_secret`,
    payment_intent_id: `pi_${card ? "card" : "bank"}${save}`,
    amount: 10000,
    base_amount_cents: 10000,
    surcharge_cents: card ? 300 : 0,
    surcharge_pct: 3,
    total_amount_cents: card ? 10300 : 10000,
  });
}

const openQuote = async () => {
  renderAt(`/portal/tok_1?quote=${QUOTE_ID}`);
  await screen.findByRole("heading", { name: "Pump and filter" });
};

describe("paying a quote deposit", () => {
  it("asks for a bank intent by default, and a card intent when Card is chosen", async () => {
    installFetch({ get_quote: () => quoteAnswer({}), create_deposit_payment_intent: depositIntent });
    await openQuote();
    await waitFor(() => expect(renderedSecret()).toBe("pi_bank_secret"));
    expect(callsTo("create_deposit_payment_intent")[0]).toMatchObject({
      quote_id: QUOTE_ID,
      save_method: false,
      payment_method_type: "us_bank_account",
    });
    await userEvent.click(cardButton());
    await waitFor(() => expect(renderedSecret()).toBe("pi_card_secret"));
    expect(callsTo("create_deposit_payment_intent").at(-1)).toMatchObject({ payment_method_type: "card" });
  });

  it("shows the card fee and charges the total the server will take", async () => {
    installFetch({ get_quote: () => quoteAnswer({}), create_deposit_payment_intent: depositIntent });
    await openQuote();
    await waitFor(() => expect(renderedSecret()).toBe("pi_bank_secret"));
    expect(screen.getByRole("button", { name: "Pay $100.00" })).toBeInTheDocument();
    await userEvent.click(cardButton());
    await screen.findByRole("button", { name: "Pay $103.00" });
    expect(screen.getByText("3% Card Fee")).toBeInTheDocument();
    expect(screen.getByText("$3.00")).toBeInTheDocument();
    expect(screen.getAllByText("$103.00").length).toBeGreaterThan(0);
    expect(screen.getByText("includes 3% card fee")).toBeInTheDocument();
  });

  it("shows Preparing secure payment while the other method's intent is on its way", async () => {
    const pending = deferred<Answer>();
    installFetch({
      get_quote: () => quoteAnswer({}),
      create_deposit_payment_intent: (body) => (body.payment_method_type === "card" ? pending.promise : depositIntent(body)),
    });
    await openQuote();
    await waitFor(() => expect(renderedSecret()).toBe("pi_bank_secret"));
    await userEvent.click(cardButton());
    await screen.findByText("Preparing secure payment…");
    expect(screen.queryByTestId("payment-element")).toBeNull();
    await act(async () => pending.resolve(depositIntent({ payment_method_type: "card" })));
    await waitFor(() => expect(renderedSecret()).toBe("pi_card_secret"));
  });

  it("shows no card total once the deposit is received", async () => {
    let reads = 0;
    installFetch({
      get_quote: () => (++reads === 1 ? quoteAnswer({}) : quoteAnswer({ paid_cents: 10000, remaining_cents: 0 })),
      create_deposit_payment_intent: depositIntent,
      confirm_deposit_payment: () => ok({ status: "succeeded", recorded: true }),
    });
    stripeState.confirmPayment = () => Promise.resolve({ paymentIntent: { id: "pi_card", status: "succeeded" } });
    await openQuote();
    await waitFor(() => expect(renderedSecret()).toBe("pi_bank_secret"));
    await userEvent.click(cardButton());
    await userEvent.click(await screen.findByRole("button", { name: "Pay $103.00" }));
    await screen.findByText("Deposit received — thank you!");
    expect(screen.queryByText("$103.00")).toBeNull();
    expect(screen.queryByText(/card fee/i)).toBeNull();
  });

  it("shows no card total after a switch back to Bank fails", async () => {
    installFetch({
      get_quote: () => quoteAnswer({}),
      create_deposit_payment_intent: (body) => {
        if (body.payment_method_type === "card") return depositIntent(body);
        return callsTo("create_deposit_payment_intent").length > 1
          ? { status: 502, json: { error: "We could not start this payment. Please try again in a moment.", code: "deposit_intent_failed" } }
          : depositIntent(body);
      },
    });
    await openQuote();
    await waitFor(() => expect(renderedSecret()).toBe("pi_bank_secret"));
    await userEvent.click(cardButton());
    await screen.findByRole("button", { name: "Pay $103.00" });
    await userEvent.click(bankButton());
    await waitFor(() => expect(toasts.some((t) => t.description === "We could not start this payment. Please try again in a moment.")).toBe(true));
    expect(screen.queryByText("$103.00")).toBeNull();
    expect(screen.queryByText(/card fee/i)).toBeNull();
  });

  it("after a payment whose confirm failed, keeps Payment received and never asks for a second intent", async () => {
    installFetch({
      get_quote: () => quoteAnswer({}),
      create_deposit_payment_intent: depositIntent,
      confirm_deposit_payment: () => ({ status: 503, json: { error: "Could not confirm this payment; please refresh in a moment" } }),
    });
    stripeState.confirmPayment = () => Promise.resolve({ paymentIntent: { id: "pi_bank", status: "succeeded" } });
    await openQuote();
    await waitFor(() => expect(renderedSecret()).toBe("pi_bank_secret"));
    await userEvent.click(screen.getByRole("button", { name: "Pay $100.00" }));
    // A 503 is asked once more, and only once, before the outcome shows.
    await waitFor(() => expect(callsTo("get_quote")).toHaveLength(2), { timeout: 4000 });
    expect(callsTo("confirm_deposit_payment")).toHaveLength(2);
    await screen.findByText("Payment received — thank you!");
    // Let any effect the reload triggers run before counting.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(callsTo("create_deposit_payment_intent")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /Bank \(ACH\)/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Credit\/Debit Card/ })).toBeNull();
  });

  it("while a payment is confirming, the method and save controls are disabled and the form stays mounted", async () => {
    const confirming = deferred<ConfirmResult>();
    installFetch({ get_quote: () => quoteAnswer({}), create_deposit_payment_intent: depositIntent });
    stripeState.confirmPayment = () => confirming.promise;
    await openQuote();
    await waitFor(() => expect(renderedSecret()).toBe("pi_bank_secret"));
    await userEvent.click(screen.getByRole("button", { name: "Pay $100.00" }));
    await waitFor(() => expect(stripeState.confirmPaymentCalls).toBe(1));
    await waitFor(() => expect(cardButton()).toBeDisabled());
    expect(bankButton()).toBeDisabled();
    expect(saveBox()).toBeDisabled();
    await userEvent.click(cardButton());
    await userEvent.click(saveBox());
    expect(callsTo("create_deposit_payment_intent")).toHaveLength(1);
    expect(screen.getByTestId("payment-element")).toBeInTheDocument();
    expect(renderedSecret()).toBe("pi_bank_secret");
  });

  it("says a bank payment is clearing instead of offering a form", async () => {
    installFetch({
      get_quote: () => quoteAnswer({}),
      create_deposit_payment_intent: () => ({
        status: 409,
        json: { error: "A bank payment for this deposit is still clearing.", code: "deposit_payment_in_flight", in_flight_cents: 10000 },
      }),
    });
    await openQuote();
    await screen.findByText(/A bank payment for this deposit is still processing/);
    expect(screen.queryByTestId("payment-element")).toBeNull();
    expect(screen.queryByText("Preparing secure payment…")).toBeNull();
    expect(toasts.filter((t) => t.variant === "destructive")).toEqual([]);
  });

  it("a cancelled deposit intent is still reported as a failed payment: only invoice intents are cancelled for a sibling payment", async () => {
    installFetch({ get_quote: () => quoteAnswer({}), create_deposit_payment_intent: depositIntent });
    stripeState.confirmPayment = () => Promise.resolve(canceledIntentError("pi_bank"));
    await openQuote();
    await waitFor(() => expect(renderedSecret()).toBe("pi_bank_secret"));
    await userEvent.click(screen.getByRole("button", { name: "Pay $100.00" }));
    await waitFor(() => expect(toasts.some((t) => t.title === "Payment failed")).toBe(true));
  });

  it("ticking Save asks for a deposit intent that saves the method, and renders that one", async () => {
    installFetch({ get_quote: () => quoteAnswer({}), create_deposit_payment_intent: depositIntent });
    await openQuote();
    await waitFor(() => expect(renderedSecret()).toBe("pi_bank_secret"));
    await userEvent.click(saveBox());
    await waitFor(() => expect(renderedSecret()).toBe("pi_bank_save_secret"));
    expect(callsTo("create_deposit_payment_intent").at(-1)).toMatchObject({ save_method: true, payment_method_type: "us_bank_account" });
  });

  it("a company whose Stripe account refuses bank payments is offered the deposit by card, with no error (QT-11)", async () => {
    installFetch({
      get_quote: () => quoteAnswer({}),
      create_deposit_payment_intent: (body) => (body.payment_method_type === "us_bank_account" ? bankUnavailable() : depositIntent(body)),
    });
    await openQuote();
    await waitFor(() => expect(renderedSecret()).toBe("pi_card_secret"));
    expect(callsTo("create_deposit_payment_intent").map((c) => c.payment_method_type)).toEqual(["us_bank_account", "card"]);
    expect(screen.getByRole("button", { name: "Pay $103.00" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Bank \(ACH\)/ })).toBeNull();
    expect(screen.getByText("Bank payments aren't available online for Blue Water Pools yet.")).toBeInTheDocument();
    expect(toasts.filter((t) => t.variant === "destructive")).toEqual([]);
  });

  it("a bank payment waiting on microdeposit verification says so and asks for nothing more (QT-11)", async () => {
    installFetch({
      get_quote: () => quoteAnswer({}),
      create_deposit_payment_intent: depositIntent,
      confirm_deposit_payment: () => ok({ status: "requires_action", recorded: false }),
    });
    stripeState.confirmPayment = () => Promise.resolve(microdepositResult("pi_bank"));
    await openQuote();
    await waitFor(() => expect(renderedSecret()).toBe("pi_bank_secret"));
    await userEvent.click(screen.getByRole("button", { name: "Pay $100.00" }));
    await screen.findByText(/This bank payment hasn't gone through yet/);
    expect(screen.getByRole("link", { name: "Verify your bank account" })).toHaveAttribute("href", MICRODEPOSIT_URL);
    await settle();
    expect(callsTo("confirm_deposit_payment")).toEqual([]);
    expect(callsTo("create_deposit_payment_intent")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /^Pay \$/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Bank \(ACH\)/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Credit\/Debit Card/ })).toBeNull();
    expect(screen.queryByText("Deposit due")).toBeNull();
    expect(toasts.filter((t) => t.variant === "destructive")).toEqual([]);
  });
});

/* ── Invoices ────────────────────────────────────────────────────────────── */

const INVOICE_ID = "dddddddd-4444-4444-8444-444444444444";

function invoiceAnswer(): Answer {
  return invoiceAnswerWith({});
}

/** The same invoice with some of its columns changed. */
function invoiceAnswerWith(invoice: Json): Answer {
  return ok({
    invoice: {
      id: INVOICE_ID,
      invoice_number: 2051,
      status: "sent",
      amount_due: 5000,
      amount_paid: 0,
      currency: "usd",
      accept_card: true,
      accept_ach: true,
      invoice_line_items: [],
      ...invoice,
    },
    customer: { name: "Pat Homeowner" },
    computed: { is_paid: false, is_past_due: false, remaining: 5000, payable: true, standing: "payable" },
  });
}

function invoiceIntent(body: Json, tag = ""): Answer {
  const card = body.payment_method_type === "card";
  const save = body.save_method === true ? "_save" : "";
  return ok({
    client_secret: `pi_inv_${card ? "card" : "bank"}${save}${tag}_secret`,
    payment_intent_id: `pi_inv_${card ? "card" : "bank"}${save}${tag}`,
    base_amount_cents: 5000,
    surcharge_cents: 0,
    surcharge_pct: 0,
    total_amount_cents: 5000,
  });
}

const openInvoice = async () => {
  renderAt(`/portal/tok_1?invoice=${INVOICE_ID}`);
  await screen.findByText("Invoice #2051");
};

describe("paying an invoice", () => {
  it("ticking Save after the form is ready asks for an intent that saves the method, and renders that one", async () => {
    installFetch({ get_invoice: invoiceAnswer, create_payment_intent: (b) => invoiceIntent(b) });
    await openInvoice();
    await waitFor(() => expect(renderedSecret()).toBe("pi_inv_bank_secret"));
    expect(callsTo("create_payment_intent")[0]).toMatchObject({ invoice_id: INVOICE_ID, save_method: false });
    await userEvent.click(saveBox());
    await waitFor(() => expect(renderedSecret()).toBe("pi_inv_bank_save_secret"));
    expect(callsTo("create_payment_intent").at(-1)).toMatchObject({ save_method: true, payment_method_type: "us_bank_account" });
  });

  it("a toggle while the first request is pending still ends on the later intent, whatever order they answer in", async () => {
    const first = deferred<Answer>();
    const second = deferred<Answer>();
    installFetch({
      get_invoice: invoiceAnswer,
      create_payment_intent: (b) => (b.save_method === true ? second.promise : first.promise),
    });
    await openInvoice();
    await waitFor(() => expect(callsTo("create_payment_intent")).toHaveLength(1));
    await userEvent.click(saveBox());
    await waitFor(() => expect(callsTo("create_payment_intent")).toHaveLength(2));
    expect(callsTo("create_payment_intent")[1]).toMatchObject({ save_method: true });
    await act(async () => second.resolve(invoiceIntent({ save_method: true })));
    await waitFor(() => expect(renderedSecret()).toBe("pi_inv_bank_save_secret"));
    await act(async () => first.resolve(invoiceIntent({ save_method: false }, "_stale")));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(renderedSecret()).toBe("pi_inv_bank_save_secret");
  });

  it("while a payment is confirming, the method and save controls are disabled and the form stays mounted", async () => {
    const confirming = deferred<ConfirmResult>();
    installFetch({ get_invoice: invoiceAnswer, create_payment_intent: (b) => invoiceIntent(b) });
    stripeState.confirmPayment = () => confirming.promise;
    await openInvoice();
    await waitFor(() => expect(renderedSecret()).toBe("pi_inv_bank_secret"));
    await userEvent.click(screen.getByRole("button", { name: "Pay $50.00" }));
    await waitFor(() => expect(stripeState.confirmPaymentCalls).toBe(1));
    await waitFor(() => expect(cardButton()).toBeDisabled());
    expect(bankButton()).toBeDisabled();
    expect(saveBox()).toBeDisabled();
    await userEvent.click(cardButton());
    await userEvent.click(saveBox());
    expect(callsTo("create_payment_intent")).toHaveLength(1);
    expect(screen.getByTestId("payment-element")).toBeInTheDocument();
    await act(async () => confirming.resolve({ error: { message: "Your card was declined." } }));
    await waitFor(() => expect(cardButton()).not.toBeDisabled());
  });

  it("a form cancelled because a bank payment from another tab is clearing re-reads the invoice and says so, with no failure", async () => {
    // The other tab's payment went to processing, and confirm_payment cancelled
    // this tab's intent. Asked again, create_payment_intent answers that the
    // whole balance is clearing.
    let clearing = false;
    installFetch({
      get_invoice: invoiceAnswer,
      create_payment_intent: (b) =>
        clearing
          ? {
              status: 409,
              json: { error: "A bank payment for this invoice is still processing.", code: "invoice_payment_in_flight", in_flight_cents: 5000 },
            }
          : invoiceIntent(b),
    });
    stripeState.confirmPayment = () => {
      clearing = true;
      return Promise.resolve(canceledIntentError("pi_inv_bank"));
    };
    await openInvoice();
    await waitFor(() => expect(renderedSecret()).toBe("pi_inv_bank_secret"));
    const readsBefore = callsTo("get_invoice").length;
    await userEvent.click(screen.getByRole("button", { name: "Pay $50.00" }));
    await screen.findByText(/A bank payment for this invoice is still processing/);
    expect(callsTo("get_invoice").length).toBeGreaterThan(readsBefore);
    expect(callsTo("create_payment_intent")).toHaveLength(2);
    expect(callsTo("confirm_payment")).toEqual([]);
    expect(screen.queryByRole("button", { name: /^Pay \$/ })).toBeNull();
    expect(screen.queryByTestId("payment-element")).toBeNull();
    expect(toasts.filter((t) => t.variant === "destructive")).toEqual([]);
  });

  it("a form cancelled because the invoice was paid elsewhere shows it paid", async () => {
    let settled = false;
    installFetch({
      get_invoice: () => {
        const answer = invoiceAnswer();
        if (!settled) return answer;
        const json = answer.json as { invoice: Json };
        return ok({ ...json, invoice: { ...json.invoice, status: "paid", amount_paid: 5000 } });
      },
      create_payment_intent: (b) => invoiceIntent(b),
    });
    stripeState.confirmPayment = () => {
      settled = true;
      return Promise.resolve(canceledIntentError("pi_inv_bank"));
    };
    await openInvoice();
    await waitFor(() => expect(renderedSecret()).toBe("pi_inv_bank_secret"));
    await userEvent.click(screen.getByRole("button", { name: "Pay $50.00" }));
    await screen.findByText("This invoice has been paid. Thank you!");
    expect(callsTo("create_payment_intent")).toHaveLength(1);
    expect(toasts.filter((t) => t.variant === "destructive")).toEqual([]);
  });

  // confirm_payment is what cancels the invoice's other open forms once a payment
  // moved money (IP-07 review), so a confirm lost to a throttle or a blip left a
  // second tab able to pay again. It is idempotent, so asking once more is safe.
  it.each([
    ["throttled", () => ({ status: 429, json: { error: "Too many requests. Please wait a moment and try again." } }) as Answer],
    ["unreachable", (): Answer => {
      throw new TypeError("Failed to fetch");
    }],
  ])("a confirm the server %s is asked once more before the payment is reported (IP-07 review)", async (_label, firstAnswer) => {
    const second = deferred<Answer>();
    let confirms = 0;
    installFetch({
      get_invoice: invoiceAnswer,
      create_payment_intent: (b) => invoiceIntent(b),
      confirm_payment: () => (++confirms === 1 ? firstAnswer() : second.promise),
    });
    stripeState.confirmPayment = () => Promise.resolve({ paymentIntent: { id: "pi_inv_bank", status: "processing" } });
    await openInvoice();
    await waitFor(() => expect(renderedSecret()).toBe("pi_inv_bank_secret"));
    await userEvent.click(screen.getByRole("button", { name: "Pay $50.00" }));
    await waitFor(() => expect(callsTo("confirm_payment")).toHaveLength(2), { timeout: 4000 });
    expect(callsTo("confirm_payment")[1]).toMatchObject({ payment_intent_id: "pi_inv_bank" });
    expect(screen.queryByText(/Your bank payment is processing/)).toBeNull();
    await act(async () => second.resolve(ok({ success: true, status: "processing" })));
    await screen.findByText(/Your bank payment is processing/);
    expect(callsTo("confirm_payment")).toHaveLength(2);
    expect(callsTo("create_payment_intent")).toHaveLength(1);
    expect(toasts.filter((t) => t.variant === "destructive")).toEqual([]);
  });

  it("a confirm the server refused outright is not asked again, and the payment is still reported", async () => {
    installFetch({
      get_invoice: invoiceAnswer,
      create_payment_intent: (b) => invoiceIntent(b),
      confirm_payment: () => ({ status: 404, json: { error: "Invoice not found" } }),
    });
    stripeState.confirmPayment = () => Promise.resolve({ paymentIntent: { id: "pi_inv_bank", status: "succeeded" } });
    await openInvoice();
    await waitFor(() => expect(renderedSecret()).toBe("pi_inv_bank_secret"));
    await userEvent.click(screen.getByRole("button", { name: "Pay $50.00" }));
    await screen.findByText("Payment received — thank you!");
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(callsTo("confirm_payment")).toHaveLength(1);
    expect(toasts.filter((t) => t.variant === "destructive")).toEqual([]);
  });

  it("any other confirm error is still reported as a failed payment", async () => {
    installFetch({ get_invoice: invoiceAnswer, create_payment_intent: (b) => invoiceIntent(b) });
    stripeState.confirmPayment = () => Promise.resolve({ error: { type: "card_error", code: "card_declined", message: "Your card was declined." } });
    await openInvoice();
    await waitFor(() => expect(renderedSecret()).toBe("pi_inv_bank_secret"));
    const readsBefore = callsTo("get_invoice").length;
    await userEvent.click(screen.getByRole("button", { name: "Pay $50.00" }));
    await waitFor(() => expect(toasts.some((t) => t.title === "Payment failed")).toBe(true));
    expect(callsTo("get_invoice")).toHaveLength(readsBefore);
  });

  it("a company whose Stripe account refuses bank payments is offered the invoice by card, with no error (QT-11)", async () => {
    installFetch({
      get_invoice: invoiceAnswer,
      create_payment_intent: (b) => (b.payment_method_type === "us_bank_account" ? bankUnavailable() : invoiceIntent(b)),
    });
    await openInvoice();
    await waitFor(() => expect(renderedSecret()).toBe("pi_inv_card_secret"));
    expect(callsTo("create_payment_intent").map((c) => c.payment_method_type)).toEqual(["us_bank_account", "card"]);
    expect(screen.getByRole("button", { name: "Pay $50.00" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Bank \(ACH\)/ })).toBeNull();
    expect(screen.getByText("Bank payments aren't available online for Blue Water Pools yet.")).toBeInTheDocument();
    expect(toasts.filter((t) => t.variant === "destructive")).toEqual([]);
  });

  it("an invoice that takes only bank, on such an account, says online payment isn't available and asks for no card intent (QT-11)", async () => {
    installFetch({
      get_invoice: () => invoiceAnswerWith({ accept_card: false }),
      create_payment_intent: (b) => (b.payment_method_type === "us_bank_account" ? bankUnavailable() : invoiceIntent(b)),
    });
    await openInvoice();
    await screen.findByText(/Online payment isn't available for this invoice/);
    await settle();
    expect(callsTo("create_payment_intent").map((c) => c.payment_method_type)).toEqual(["us_bank_account"]);
    expect(screen.queryByText("Preparing secure payment…")).toBeNull();
    expect(toasts.filter((t) => t.variant === "destructive")).toEqual([]);
  });

  it("a bank payment waiting on microdeposit verification says so and asks for nothing more (QT-11)", async () => {
    installFetch({
      get_invoice: invoiceAnswer,
      create_payment_intent: (b) => invoiceIntent(b),
      confirm_payment: () => ok({ success: true, status: "requires_action" }),
    });
    stripeState.confirmPayment = () => Promise.resolve(microdepositResult("pi_inv_bank"));
    await openInvoice();
    await waitFor(() => expect(renderedSecret()).toBe("pi_inv_bank_secret"));
    await userEvent.click(screen.getByRole("button", { name: "Pay $50.00" }));
    await screen.findByText(/This bank payment hasn't gone through yet/);
    expect(screen.getByRole("link", { name: "Verify your bank account" })).toHaveAttribute("href", MICRODEPOSIT_URL);
    await settle();
    expect(callsTo("confirm_payment")).toEqual([]);
    expect(callsTo("create_payment_intent")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /^Pay \$/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Bank \(ACH\)/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Credit\/Debit Card/ })).toBeNull();
    expect(toasts.filter((t) => t.variant === "destructive")).toEqual([]);
  });

  it("any other requires_action result is reported, not ignored (QT-11)", async () => {
    installFetch({ get_invoice: invoiceAnswer, create_payment_intent: (b) => invoiceIntent(b) });
    stripeState.confirmPayment = () =>
      Promise.resolve({
        paymentIntent: { id: "pi_inv_bank", status: "requires_action", next_action: { type: "redirect_to_url" } },
      });
    await openInvoice();
    await waitFor(() => expect(renderedSecret()).toBe("pi_inv_bank_secret"));
    await userEvent.click(screen.getByRole("button", { name: "Pay $50.00" }));
    await waitFor(() =>
      expect(toasts.filter((t) => t.title === "Payment not completed" && t.variant === "destructive")).toHaveLength(1),
    );
    expect(callsTo("confirm_payment")).toEqual([]);
    expect(screen.queryByText(/This bank payment hasn't gone through yet/)).toBeNull();
  });
});

/* ── A portal session ────────────────────────────────────────────────────── */

describe("a portal session", () => {
  const INVOICE_B = "eeeeeeee-5555-4555-8555-555555555555";
  const listed = (id: string, invoiceNumber: number) => ({
    id,
    invoice_number: invoiceNumber,
    status: "sent",
    amount_due: 5000,
    amount_paid: 0,
    currency: "usd",
    created_at: "2026-09-01T12:00:00Z",
    description: `Service ${invoiceNumber}`,
  });

  // Every document a token opens belongs to one company, so one Stripe account.
  // Asking again for each spent two of the ten-per-ten-minutes payment-form
  // budget on every invoice and deposit opened.
  it("bank refused once is not asked for again in the same session (QT-11)", async () => {
    installFetch({
      list_invoices: () => ok({ invoices: [listed(INVOICE_ID, 2051), listed(INVOICE_B, 2052)] }),
      get_invoice: (b) => invoiceAnswerWith({ id: b.invoice_id, invoice_number: b.invoice_id === INVOICE_B ? 2052 : 2051 }),
      create_payment_intent: (b) => (b.payment_method_type === "us_bank_account" ? bankUnavailable() : invoiceIntent(b)),
      list_quotes: () =>
        ok({ quotes: [{ id: QUOTE_ID, status: "sent", amount_total: 40000, created_at: "2026-09-01T12:00:00Z", sent_at: "2026-09-01T12:00:00Z" }] }),
      get_quote: () => quoteAnswer({}),
      create_deposit_payment_intent: (b) => (b.payment_method_type === "us_bank_account" ? bankUnavailable() : depositIntent(b)),
    });
    await openInvoice();
    await waitFor(() => expect(renderedSecret()).toBe("pi_inv_card_secret"));

    await userEvent.click(screen.getByRole("button", { name: /Back/ }));
    await userEvent.click(await screen.findByRole("button", { name: /#2052/ }));
    await screen.findByText("Invoice #2052");
    await waitFor(() => expect(callsTo("create_payment_intent").filter((c) => c.invoice_id === INVOICE_B)).toHaveLength(1));
    expect(callsTo("create_payment_intent").filter((c) => c.invoice_id === INVOICE_B)[0]).toMatchObject({ payment_method_type: "card" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Pay $50.00" })).toBeInTheDocument());

    await userEvent.click(screen.getAllByRole("button", { name: "Quotes" })[0]);
    await userEvent.click(await screen.findByRole("button", { name: /Quote #AAAAAAAA/ }));
    await screen.findByRole("heading", { name: "Pump and filter" });
    await waitFor(() => expect(callsTo("create_deposit_payment_intent")).toHaveLength(1));
    expect(callsTo("create_deposit_payment_intent")[0]).toMatchObject({ payment_method_type: "card" });
    await screen.findByRole("button", { name: "Pay $103.00" });

    await settle();
    const bankAsks = [...callsTo("create_payment_intent"), ...callsTo("create_deposit_payment_intent")].filter(
      (c) => c.payment_method_type === "us_bank_account",
    );
    expect(bankAsks).toHaveLength(1);
    expect(toasts.filter((t) => t.variant === "destructive")).toEqual([]);
  });
});

/* ── The wallet ──────────────────────────────────────────────────────────── */

describe("saving a method in the wallet", () => {
  const openWalletAndSave = async (recordAnswer: Handler) => {
    installFetch({
      wallet: () => ok({ methods: [] }),
      create_setup_intent: () => ok({ client_secret: "seti_1_secret", setup_intent_id: "seti_1" }),
      record_saved_method: recordAnswer,
    });
    stripeState.confirmSetup = () => Promise.resolve({ setupIntent: { id: "seti_1", status: "succeeded" } });
    renderAt("/portal/tok_1");
    await screen.findByRole("heading", { name: "Your invoices" });
    await userEvent.click(screen.getAllByRole("button", { name: "Wallet" })[0]);
    await userEvent.click(await screen.findByRole("button", { name: "Save Payment Method" }));
    await waitFor(() => expect(callsTo("record_saved_method")).toHaveLength(1));
    expect(callsTo("record_saved_method")[0]).toMatchObject({ token: "tok_1", setup_intent_id: "seti_1" });
    await waitFor(() => expect(toasts.some((t) => t.title === "Payment method saved")).toBe(true));
    return toasts.find((t) => t.title === "Payment method saved")!;
  };

  it("reports the saved SetupIntent to the server", async () => {
    const t = await openWalletAndSave(() => ok({ status: "succeeded", recorded: true, reason: "recorded" }));
    expect(t.description).toBeUndefined();
  });

  it("still says saved when the server could not record it, and says the company may ask", async () => {
    const t = await openWalletAndSave(() => ok({ status: "succeeded", recorded: false, reason: "failed" }));
    expect(t.description).toMatch(/couldn't pass it on to Blue Water Pools/);
  });

  it("still says saved when the report is refused", async () => {
    const t = await openWalletAndSave(() => ({ status: 409, json: { error: "Blocked" } }));
    expect(t.description).toMatch(/couldn't pass it on to Blue Water Pools/);
  });

  // A bank account entered by hand ends in microdeposits. Nothing records it once
  // it is verified, so it would never reach the office, and the page said nothing.
  it("a method that is not confirmed yet is not called saved and is not reported (IP-26)", async () => {
    let setups = 0;
    installFetch({
      wallet: () => ok({ methods: [] }),
      create_setup_intent: () => {
        setups += 1;
        return ok({ client_secret: `seti_${setups}_secret`, setup_intent_id: `seti_${setups}` });
      },
      record_saved_method: () => ok({ status: "succeeded", recorded: true, reason: "recorded" }),
    });
    stripeState.confirmSetup = () => Promise.resolve({ setupIntent: { id: "seti_1", status: "requires_action" } });
    renderAt("/portal/tok_1");
    await screen.findByRole("heading", { name: "Your invoices" });
    await userEvent.click(screen.getAllByRole("button", { name: "Wallet" })[0]);
    await userEvent.click(await screen.findByRole("button", { name: "Save Payment Method" }));
    await waitFor(() => expect(toasts.some((t) => t.title === "Payment method not saved")).toBe(true));
    expect(toasts.find((t) => t.title === "Payment method not saved")).toMatchObject({ variant: "destructive" });
    expect(toasts.some((t) => t.title === "Payment method saved")).toBe(false);
    expect(callsTo("record_saved_method")).toEqual([]);
    // "Try again" starts clean: the form is rebuilt on a new SetupIntent, not on
    // the one left waiting.
    await waitFor(() => expect(callsTo("create_setup_intent")).toHaveLength(2));
    expect(await screen.findByRole("button", { name: "Save Payment Method" })).not.toBeDisabled();
    expect(stripeState.confirmSetupCalls).toBe(1);
  });
});
