import { randomUUID } from "node:crypto";
import type { Locator, Page, Request, Route, TestInfo } from "@playwright/test";
import { test, expect } from "./fixtures/auth";
import { invokeFunction, restSelect, restWrite } from "./fixtures/api";

/**
 * Taking money, and the homeowner's side of an invoice.
 *
 * money.spec.ts proves the fail-closed Stripe Connect gate and a handful of
 * server contracts by calling endpoints directly. This file drives the SCREENS
 * the office and the homeowner actually use -- Collect Payment, the invoice
 * page's Charge Card, the charge detail and refund dialog, the Payments ledger,
 * and the client portal's invoice list, invoice view, pay form and wallet --
 * then checks the rows those screens wrote and the request bodies they sent.
 *
 * ─── NOTHING HERE MOVES REAL MONEY OR SENDS REAL MAIL ─────────────────────
 *
 * The shared test tenant has Stripe Connect charges ENABLED on a test key, so
 * every Stripe-touching action would really create Stripe objects. Each UI test
 * therefore installs, before the first navigation:
 *
 *   - guardOutbound(): every *.stripe.com / *.stripe.network request from the
 *     browser context is answered locally. js.stripe.com gets a tiny Stripe.js
 *     stub (so Elements can mount without the real library), checkout and
 *     receipt pages get a blank page, anything else is aborted and recorded as
 *     a leak. send-payment-receipt, send-transactional-email, send-quote-email,
 *     send-document-sms, collect-deposit, create-subscription-checkout and
 *     billing-portal are fulfilled in the browser and their bodies captured.
 *   - interceptManageInvoices(): only `list_payment_methods` and
 *     `collect_payment` with a RECORD method (cash, check, ...) reach the real
 *     function. Payments-page reads are answered empty; every other action is
 *     refused with a 409 unless the test supplies a handler.
 *   - interceptClientPortal(): only `bootstrap`, `list_invoices` and
 *     `get_invoice` reach the real function. Everything else -- intents,
 *     confirm, wallet, setup intents, detach -- is answered in the browser.
 *
 * `invokeFunction` bypasses page.route, so it is used only for database-only
 * actions: collect_payment by check, record_manual_refund, void, write_off and
 * finalize of an invoice with no stripe_invoice_id, and the role probes whose
 * refusal (or, if the refusal regressed, whose next check) happens before any
 * Stripe call.
 *
 * ─── EVERY ROW IS TAGGED, AND EVERY ROW GOES ─────────────────────────────
 *
 * Each test creates its own customer named `E2E-PP-<project>-<run>-<n> ...`,
 * registers it for purging the instant it exists, and hangs every invoice,
 * quote, payment, portal token and saved-method row off it. afterEach deletes
 * children first (payments, line items, tokens, methods, quotes, invoices) and
 * the customer last, whether the test passed or not. No assertion reads anything
 * this file did not create. Due dates are always in the future, so the hourly
 * reminder automation never picks a seeded invoice up.
 *
 * ─── KNOWN BUGS ─────────────────────────────────────────────────────────
 *
 * Every test asserts the CORRECT behaviour. Findings that sit in the middle of
 * a longer flow use expect.soft, so the rest of the flow still runs and every
 * finding is reported in one pass. A test marked test.fail(...) fails today
 * because of a known bug listed, by the claim id in its marker, in
 * docs/e2e-known-bugs-2026-09-16.md. When the bug is fixed Playwright reports
 * that test as "expected to fail, but passed": take the marker off then.
 *
 * ─── OUT OF REACH HERE ──────────────────────────────────────────────────
 *
 * Stripe webhook crediting (Checkout batches, the shared stripe_payment_intent_id
 * that trips invoices_stripe_pi_uk, the auto_charge double credit), settle()'s
 * lack of a transaction after a real saved-card charge, real refunds and their
 * webhook recompute, Resend's idempotency window on receipts, and customers
 * sharing an email in the wallet all need live Stripe or email traffic, which
 * this suite must not generate.
 */

test.describe.configure({ timeout: 150_000 });

/* ── Identity and plumbing ──────────────────────────────────────────────── */

const RUN = Date.now().toString(36);
let sequence = 0;

/** A tag unique to this project, this run and this test. */
function tagFor(testInfo: TestInfo): string {
  sequence += 1;
  return `E2E-PP-${testInfo.project.name}-${RUN}-${sequence}`;
}

const APP_ORIGIN = new URL(process.env.E2E_BASE_URL ?? "http://localhost:8080").origin;
const CHECKOUT_URL = "https://checkout.stripe.com/c/pay/cs_test_e2e";
const STUB_PUBLISHABLE_KEY = "pk_test_e2e_stub_never_reaches_stripe";

/** Only what is on screen: desktop and phone copies of a control both exist in the DOM. */
const vis = (locator: Locator): Locator => locator.filter({ visible: true });

/** Pixel 7 is 412px wide; Tailwind's `md` is 768. */
function isPhone(page: Page): boolean {
  return (page.viewportSize()?.width ?? 1280) < 768;
}

/** YYYY-MM-DD, `days` from today. Always future for seeded invoices. */
function isoDate(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

/** Integer cents the way the app renders them ("$1,234.50"). */
const usd = (cents: number): string =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);

/** A regex-safe copy of a literal. */
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The date format Payments.tsx uses (date-fns "MMM d, yyyy"). */
const shortDate = (d: Date): string =>
  new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" }).format(d);

/* ── Row shapes ─────────────────────────────────────────────────────────── */

interface CustomerRow {
  id: string;
  name: string;
  email: string | null;
}

interface InvoiceRow {
  id: string;
  invoice_number: number | null;
  customer_id: string;
  amount_due: number;
  amount_paid: number;
  status: string;
  paid_at: string | null;
  accept_card: boolean | null;
  accept_ach: boolean | null;
  notes: string | null;
  description: string | null;
}

interface PaymentRow {
  id: string;
  invoice_id: string | null;
  amount_cents: number;
  net_cents: number;
  fee_cents: number;
  refunded_cents: number;
  method: string;
  status: string;
  notes: string | null;
  received_at: string;
}

const INVOICE_COLS =
  "id,invoice_number,customer_id,amount_due,amount_paid,status,paid_at,accept_card,accept_ach,notes,description";
const PAYMENT_COLS =
  "id,invoice_id,amount_cents,net_cents,fee_cents,refunded_cents,method,status,notes,received_at";

/** What the office sees in lists: "#1234", or the id prefix when unnumbered. */
function invLabel(inv: InvoiceRow): string {
  return `#${inv.invoice_number ?? inv.id.slice(0, 6).toUpperCase()}`;
}

/* ── Cleanup ────────────────────────────────────────────────────────────── */

/**
 * Customers to purge after the current test, newest first.
 *
 * Registered the moment the insert returns. Everything a test creates hangs off
 * its customer, so purging the customer's children and then the customer
 * catches rows the test never learned the id of -- a payments row written by
 * the app, a token minted halfway through a failed step.
 */
let purgeQueue: string[] = [];
const purgeAfter = (customerId: string) => purgeQueue.push(customerId);

async function purgeCustomer(page: Page, customerId: string): Promise<string[]> {
  const problems: string[] = [];
  let invoiceIds: string[] = [];
  try {
    invoiceIds = ((await restSelect(page, `invoices?select=id&customer_id=eq.${customerId}`)) as Array<{
      id: string;
    }>).map((r) => r.id);
  } catch (e) {
    problems.push(`could not list invoices of ${customerId}: ${(e as Error).message}`);
  }
  const inList = invoiceIds.length > 0 ? `in.(${invoiceIds.join(",")})` : null;

  // Children before parents. payments.customer_id is ON DELETE RESTRICT, and a
  // payments row still pointing at an invoice trips the invoice delete.
  const steps: Array<{ path: string; fatal: boolean }> = [
    { path: `payments?customer_id=eq.${customerId}`, fatal: true },
    ...(inList
      ? [
          { path: `payments?invoice_id=${inList}`, fatal: true },
          // Cascades from invoices anyway; explicit so a view without the
          // cascade still ends up clean. Not fatal for the same reason.
          { path: `invoice_line_items?invoice_id=${inList}`, fatal: false },
        ]
      : []),
    { path: `client_portal_tokens?customer_id=eq.${customerId}`, fatal: true },
    { path: `customer_payment_methods?customer_id=eq.${customerId}`, fatal: true },
    { path: `quotes?customer_id=eq.${customerId}`, fatal: true },
    { path: `invoices?customer_id=eq.${customerId}`, fatal: true },
    { path: `properties?customer_id=eq.${customerId}`, fatal: false },
    { path: `customers?id=eq.${customerId}`, fatal: true },
  ];
  for (const step of steps) {
    const res = await restWrite(page, "DELETE", step.path).catch((e: Error) => ({
      status: 599,
      json: null,
      text: e.message,
    }));
    if (res.status >= 300 && step.fatal) problems.push(`${step.path} -> ${res.status} ${res.text.slice(0, 160)}`);
  }
  const left = (await restSelect(page, `customers?select=id&id=eq.${customerId}`).catch(() => [])) as unknown[];
  if (left.length > 0) problems.push(`customer ${customerId} is still in the tenant`);
  return problems;
}

async function drain(page: Page): Promise<void> {
  if (purgeQueue.length === 0) return;
  const ids = [...purgeQueue].reverse();
  purgeQueue = [];
  // restWrite reads the session out of localStorage, which only exists on the
  // app's origin. A test that ended on the Checkout stub has to come home first.
  if (!page.url().startsWith(APP_ORIGIN)) {
    await page.goto("/home").catch(() => undefined);
  }
  const stuck: string[] = [];
  for (const id of ids) stuck.push(...(await purgeCustomer(page, id)));
  expect(stuck, `rows were left behind in the shared tenant:\n${stuck.join("\n")}`).toEqual([]);
}

/* ── Seeding (always through the owner's own session) ───────────────────── */

async function seedCustomer(page: Page, tag: string, withEmail: boolean): Promise<CustomerRow> {
  const slug = tag.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const res = await restWrite(page, "POST", "customers?select=id,name,email", {
    name: `${tag} Homeowner`,
    // .invalid never routes (RFC 2606); receipts are intercepted regardless.
    email: withEmail ? `${slug}@example.invalid` : null,
    status: "active",
  });
  expect(res.status, `could not seed a customer: ${res.status} ${res.text.slice(0, 300)}`).toBeLessThan(300);
  const row = (res.json as CustomerRow[])[0];
  purgeAfter(row.id);
  return row;
}

async function seedInvoice(
  page: Page,
  customerId: string,
  opts: {
    label: string;
    cents: number;
    status?: "draft" | "sent";
    dueInDays?: number;
    notes?: string;
    extra?: Record<string, unknown>;
  },
): Promise<InvoiceRow> {
  const res = await restWrite(page, "POST", `invoices?select=${INVOICE_COLS}`, {
    customer_id: customerId,
    amount_due: opts.cents,
    status: opts.status ?? "sent",
    due_date: isoDate(opts.dueInDays ?? 14),
    description: opts.label,
    notes: opts.notes ?? `Seeded by e2e/payments-and-invoice-portal.spec.ts (${opts.label})`,
    ...(opts.extra ?? {}),
  });
  expect(res.status, `could not seed invoice "${opts.label}": ${res.status} ${res.text.slice(0, 300)}`).toBeLessThan(300);
  const row = (res.json as InvoiceRow[])[0];

  const line = await restWrite(page, "POST", "invoice_line_items", {
    invoice_id: row.id,
    description: `${opts.label} service`,
    quantity: 1,
    unit_amount: opts.cents,
    amount: opts.cents,
  });
  expect(line.status, `could not seed a line item for "${opts.label}": ${line.text.slice(0, 300)}`).toBeLessThan(300);
  return row;
}

/** Book money taken by cheque (or another record method). Database only. */
async function recordOffline(page: Page, invoiceId: string, cents: number, method = "check"): Promise<void> {
  const res = await invokeFunction(page, "manage-invoices", {
    action: "collect_payment",
    method,
    allocations: [{ invoice_id: invoiceId, amount_cents: cents }],
  });
  expect(res.status, `collect_payment(${method}, ${cents}) failed: ${res.body.slice(0, 300)}`).toBe(200);
}

/** void / write_off on an invoice with no stripe_invoice_id never reach Stripe. */
async function invoiceAction(page: Page, action: "void" | "write_off" | "finalize", invoiceId: string): Promise<void> {
  const res = await invokeFunction(page, "manage-invoices", {
    action,
    invoice_id: invoiceId,
    reason: "e2e: seeded state for payments-and-invoice-portal",
  });
  expect(res.status, `${action} failed: ${res.body.slice(0, 300)}`).toBe(200);
}

async function seedSavedCard(
  page: Page,
  customerId: string,
  tag: string,
  autopay: boolean,
  kind: "card" | "us_bank_account" = "card",
): Promise<{ id: string }> {
  const res = await restWrite(page, "POST", "customer_payment_methods?select=id", {
    customer_id: customerId,
    // Fiction on purpose. Every path that could present these to Stripe is
    // routed in the browser, and the only direct call (a technician's
    // auto_charge) runs against a customer with no row at all.
    stripe_customer_id: "cus_e2e_never_reaches_stripe",
    stripe_payment_method_id: `pm_e2e_${tag.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`,
    payment_type: kind,
    ...(kind === "card"
      ? { brand: "visa", last4: "4242", exp_month: 12, exp_year: 2030 }
      : { brand: null, last4: "6789", exp_month: null, exp_year: null }),
    autopay_enabled: autopay,
  });
  expect(res.status, `could not seed a saved card: ${res.status} ${res.text.slice(0, 300)}`).toBeLessThan(300);
  return (res.json as Array<{ id: string }>)[0];
}

async function seedPortalToken(page: Page, customerId: string): Promise<string> {
  // A row, not send_portal_email: that action emails the customer and rotates
  // whatever link they already hold.
  const token = `e2e${randomUUID().replace(/-/g, "")}${randomUUID().replace(/-/g, "")}`;
  const res = await restWrite(page, "POST", "client_portal_tokens?select=id", {
    customer_id: customerId,
    token,
    revoked: false,
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
  });
  expect(res.status, `could not mint a portal token: ${res.status} ${res.text.slice(0, 300)}`).toBeLessThan(300);
  return token;
}

async function readInvoice(page: Page, id: string): Promise<InvoiceRow> {
  const [row] = (await restSelect(page, `invoices?select=${INVOICE_COLS}&id=eq.${id}`)) as InvoiceRow[];
  expect(row, `invoice ${id} is gone`).toBeTruthy();
  return row;
}

async function paymentsFor(page: Page, customerId: string): Promise<PaymentRow[]> {
  return (await restSelect(
    page,
    `payments?select=${PAYMENT_COLS}&customer_id=eq.${customerId}&order=received_at.asc`,
  )) as PaymentRow[];
}

async function surchargePct(page: Page): Promise<number> {
  // Read only. This file never writes company_settings.
  const [row] = (await restSelect(page, "company_settings?select=cc_surcharge_pct&limit=1")) as Array<{
    cc_surcharge_pct: number | string | null;
  }>;
  return Number(row?.cc_surcharge_pct ?? 0);
}

/* ── Interception ───────────────────────────────────────────────────────── */

type JsonObject = Record<string, unknown>;

interface FnCall {
  fn: string;
  action: string;
  body: JsonObject;
  at: number;
}

type Reply = { status: number; json: unknown } | "fallback";
type Handler = (body: JsonObject) => Reply;

function bodyOf(req: Request): JsonObject {
  try {
    const parsed = req.postDataJSON() as unknown;
    return parsed && typeof parsed === "object" ? (parsed as JsonObject) : {};
  } catch {
    return {};
  }
}

function corsHeaders(req: Request): Record<string, string> {
  const headers = req.headers();
  return {
    "access-control-allow-origin": headers["origin"] ?? "*",
    // Echo whatever a preflight asked for, so a header supabase-js adds later
    // cannot turn an intercepted call into a CORS failure.
    "access-control-allow-headers":
      headers["access-control-request-headers"] ?? "authorization, x-client-info, apikey, content-type",
    "access-control-allow-methods": "GET, POST, OPTIONS",
  };
}

async function fulfillJson(route: Route, status: number, json: unknown): Promise<void> {
  await route
    .fulfill({
      status,
      contentType: "application/json",
      headers: corsHeaders(route.request()),
      body: JSON.stringify(json),
    })
    .catch(() => undefined);
}

const blocked = (): Reply => ({
  status: 409,
  json: { error: "Blocked in this test run", code: "e2e_blocked" },
});

/** Methods collect_payment only writes down. Everything else moves money. */
const RECORD_METHODS = new Set(["record_card", "record_ach", "cash", "check", "cashapp", "paypal", "venmo", "zelle", "other"]);

/** Payments-page reads that go to Stripe. Answered empty. */
const MANAGE_READ_STUBS = new Set(["list_payouts", "list_charges", "list_autopay_customers", "list_subscriptions", "get_payout_detail"]);

async function interceptManageInvoices(page: Page, handlers: Record<string, Handler> = {}): Promise<FnCall[]> {
  const calls: FnCall[] = [];
  await page.route("**/functions/v1/manage-invoices", async (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return fulfillJson(route, 200, {});
    const body = bodyOf(req);
    const action = typeof body.action === "string" ? body.action : "";
    calls.push({ fn: "manage-invoices", action, body, at: Date.now() });

    const handler = handlers[action];
    let decision: Reply;
    if (handler) decision = handler(body);
    else if (action === "list_payment_methods") decision = "fallback";
    else if (action === "collect_payment" && RECORD_METHODS.has(String(body.method))) decision = "fallback";
    else if (MANAGE_READ_STUBS.has(action)) {
      decision = { status: 200, json: { payouts: [], charges: [], has_more: false, balance: null, customers: [], subscriptions: [] } };
    } else decision = blocked();

    if (decision === "fallback") return route.fallback();
    return fulfillJson(route, decision.status, decision.json);
  });
  return calls;
}

async function interceptClientPortal(
  page: Page,
  opts: { handlers?: Record<string, Handler>; ensurePublishableKey?: boolean } = {},
): Promise<FnCall[]> {
  const calls: FnCall[] = [];
  await page.route("**/functions/v1/client-portal", async (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return fulfillJson(route, 200, {});
    const body = bodyOf(req);
    const action = typeof body.action === "string" ? body.action : "";
    calls.push({ fn: "client-portal", action, body, at: Date.now() });

    const handler = opts.handlers?.[action];
    if (handler) {
      const decision = handler(body);
      if (decision === "fallback") return route.fallback();
      return fulfillJson(route, decision.status, decision.json);
    }

    if (action === "bootstrap") {
      if (opts.ensurePublishableKey === false) return route.fallback();
      // Same request the page would make. The only change: when the deployment
      // has no publishable key, a stub one is filled in so the pay form renders
      // against the Stripe.js stub. It never reaches Stripe either way.
      // One retry: a single dropped connection to the real function otherwise
      // renders "Link unavailable: Failed to fetch" and fails an unrelated test.
      // 30s, not the 10s action timeout: client-portal cold-starts.
      const res = await route
        .fetch({ timeout: 30_000 })
        .catch((e: Error) => {
          const first = String(e?.message ?? e).split("\n")[0].replace(/Bearer\s+\S+/g, "Bearer ****").slice(0, 160);
          console.warn(`[e2e] client-portal bootstrap fetch failed once, retrying: ${first}`);
          return route.fetch({ timeout: 30_000 });
        })
        .catch(() => null);
      if (!res) return route.abort().catch(() => undefined);
      let json: JsonObject;
      try {
        json = (await res.json()) as JsonObject;
      } catch {
        return route.fulfill({ response: res }).catch(() => undefined);
      }
      if (res.ok() && !json.stripe_publishable_key) json.stripe_publishable_key = STUB_PUBLISHABLE_KEY;
      return route.fulfill({ response: res, json }).catch(() => undefined);
    }
    if (action === "list_invoices" || action === "get_invoice") return route.fallback();

    const decision = blocked();
    if (decision === "fallback") return route.fallback();
    return fulfillJson(route, decision.status, decision.json);
  });
  return calls;
}

/** Functions that email, text or take money outside manage-invoices/client-portal. */
const GUARDED_FUNCTIONS: Record<string, { status: number; json: unknown }> = {
  "send-payment-receipt": { status: 200, json: { success: true } },
  "send-transactional-email": { status: 200, json: { success: true } },
  "send-quote-email": { status: 200, json: { success: true } },
  "send-document-sms": { status: 200, json: { success: true } },
  "collect-deposit": { status: 409, json: { error: "Blocked in this test run", code: "e2e_blocked" } },
  "create-subscription-checkout": { status: 409, json: { error: "Blocked in this test run", code: "e2e_blocked" } },
  "billing-portal": { status: 409, json: { error: "Blocked in this test run", code: "e2e_blocked" } },
};

interface StripeStubOptions {
  /** What stripe.confirmPayment reports. ACH commonly comes back "processing". */
  confirmStatus?: string;
  /** The next_action stripe.confirmPayment reports with it, as for a "requires_action" bank payment. */
  confirmNextAction?: unknown;
  /**
   * An error stripe.confirmPayment answers instead, as Stripe.js does for an
   * intent that can no longer be confirmed (payment_intent_unexpected_state).
   */
  confirmError?: { code: string; message: string; paymentIntentStatus?: string };
  /** The SetupIntent id stripe.confirmSetup reports. */
  setupIntentId?: string;
  /** The status stripe.confirmSetup reports; "succeeded" unless a test says otherwise. */
  setupStatus?: string;
}

/**
 * A stand-in for Stripe.js, served at js.stripe.com so the real library never
 * loads and never talks to Stripe. It satisfies @stripe/react-stripe-js's
 * shape check and mounts PaymentElement as an empty box; confirmPayment and
 * confirmSetup resolve with whatever the test asks for and count their calls.
 */
function stripeJsStub(o: StripeStubOptions): string {
  return `(() => {
  const noop = () => {};
  const element = () => ({
    mount: noop, unmount: noop, destroy: noop, update: noop, focus: noop, blur: noop, clear: noop, collapse: noop,
    on() { return this; }, off() { return this; }, once() { return this; },
  });
  const Stripe = function () {
    return {
      elements: () => ({ create: element, getElement: () => null, update: noop, submit: () => Promise.resolve({}), fetchUpdates: () => Promise.resolve({}) }),
      createToken: () => Promise.resolve({ error: { message: "e2e stub" } }),
      createPaymentMethod: () => Promise.resolve({ error: { message: "e2e stub" } }),
      confirmCardPayment: () => Promise.resolve({ error: { message: "e2e stub" } }),
      retrievePaymentIntent: () => Promise.resolve({}),
      confirmPayment: () => {
        window.__e2eConfirmPayment = (window.__e2eConfirmPayment || 0) + 1;
        const confirmError = ${JSON.stringify(o.confirmError ?? null)};
        if (confirmError) {
          return Promise.resolve({
            error: {
              type: "invalid_request_error",
              code: confirmError.code,
              message: confirmError.message,
              payment_intent: { id: "pi_e2e_stub", status: confirmError.paymentIntentStatus || "canceled" },
            },
          });
        }
        return Promise.resolve({
          paymentIntent: {
            id: "pi_e2e_stub",
            status: ${JSON.stringify(o.confirmStatus ?? "processing")},
            next_action: ${JSON.stringify(o.confirmNextAction ?? null)},
          },
        });
      },
      confirmSetup: () => {
        window.__e2eConfirmSetup = (window.__e2eConfirmSetup || 0) + 1;
        return Promise.resolve({
          setupIntent: {
            id: ${JSON.stringify(o.setupIntentId ?? "seti_e2e_stub")},
            status: ${JSON.stringify(o.setupStatus ?? "succeeded")},
            payment_method: "pm_e2e_stub",
          },
        });
      },
      registerAppInfo: noop,
      _registerWrapper: noop,
    };
  };
  Stripe.version = "dahlia";
  window.Stripe = Stripe;
})();`;
}

interface Outbound {
  /** Bodies posted to the guarded messaging/money functions. */
  guarded: FnCall[];
  /** Stripe requests that were not a stubbed script or page. Must stay empty. */
  stripeLeaks: string[];
}

async function guardOutbound(page: Page, stripe: StripeStubOptions = {}): Promise<Outbound> {
  const out: Outbound = { guarded: [], stripeLeaks: [] };

  // Context-wide, so a popup (Send Receipt opens one) is covered too.
  await page.context().route(
    (url) => /(^|\.)stripe\.(com|network)$/i.test(url.hostname),
    async (route) => {
      const url = new URL(route.request().url());
      if (url.hostname === "js.stripe.com") {
        return route
          .fulfill({ status: 200, contentType: "application/javascript", body: stripeJsStub(stripe) })
          .catch(() => undefined);
      }
      if (url.hostname === "checkout.stripe.com" || url.hostname === "pay.stripe.com") {
        return route
          .fulfill({
            status: 200,
            contentType: "text/html",
            body: `<!doctype html><title>e2e stub</title><p>e2e stub for ${url.hostname}</p>`,
          })
          .catch(() => undefined);
      }
      out.stripeLeaks.push(`${route.request().method()} ${url.href}`);
      return route.abort("blockedbyclient").catch(() => undefined);
    },
  );

  for (const [fn, answer] of Object.entries(GUARDED_FUNCTIONS)) {
    await page.route(`**/functions/v1/${fn}`, async (route) => {
      const req = route.request();
      if (req.method() === "OPTIONS") return fulfillJson(route, 200, {});
      const body = bodyOf(req);
      out.guarded.push({ fn, action: typeof body.action === "string" ? body.action : fn, body, at: Date.now() });
      return fulfillJson(route, answer.status, answer.json);
    });
  }
  return out;
}

const callsOf = (calls: FnCall[], action: string): FnCall[] => calls.filter((c) => c.action === action);

/* ── Collect Payment screen helpers ─────────────────────────────────────── */

async function openCollectPayment(page: Page, invoiceId: string, customerName: string): Promise<void> {
  await page.goto(`/invoices/${invoiceId}/collect-payment`);
  await expect(
    vis(page.getByRole("heading", { name: `New Payment from ${customerName}` })).first(),
    "Collect Payment never finished loading",
  ).toBeVisible({ timeout: 30_000 });
}

/** The desktop <tr> or the phone card that carries this invoice's "#N" link. */
function invoiceEntry(page: Page, inv: InvoiceRow): Locator {
  return vis(page.getByRole("button", { name: invLabel(inv), exact: true }))
    .first()
    .locator("xpath=ancestor::*[self::tr or (self::div and .//input)][1]");
}

async function tick(page: Page, inv: InvoiceRow): Promise<void> {
  const box = invoiceEntry(page, inv).getByRole("checkbox");
  await box.click();
  await expect(box).toHaveAttribute("aria-checked", "true");
}

async function setAmount(page: Page, inv: InvoiceRow, dollars: string): Promise<Locator> {
  const input = invoiceEntry(page, inv).locator('input[inputmode="decimal"]');
  await input.fill(dollars);
  await input.press("Tab");
  return input;
}

async function chooseMethod(page: Page, option: RegExp): Promise<void> {
  const trigger = vis(page.getByText("Payment method", { exact: true }))
    .first()
    .locator("xpath=following-sibling::button[1]");
  await trigger.click();
  await page.getByRole("option", { name: option }).first().click();
}

/** "Save Payment $X" or "Charge $X" in the fixed action bar. */
const primaryAction = (page: Page): Locator =>
  vis(page.getByRole("button", { name: /^(Save Payment|Charge) \$/ })).first();

/**
 * Tap a control the way a thumb would, clear of the floating + on a phone.
 * Whether the + covers the control is asserted separately; this keeps that
 * one finding from also blocking every assertion after the tap.
 */
async function tapClearOfFab(page: Page, target: Locator): Promise<void> {
  if (!isPhone(page)) return target.click();
  const box = await target.boundingBox();
  if (!box) return target.click();
  await target.click({ position: { x: Math.min(14, box.width / 4), y: box.height / 2 } });
}

/** Points across a control that something else is drawn on top of. */
async function coveredPoints(target: Locator): Promise<string[]> {
  return target.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const misses: string[] = [];
    for (const fx of [0.1, 0.3, 0.5, 0.7, 0.9]) {
      const x = r.left + r.width * fx;
      const y = r.top + r.height / 2;
      const hit = document.elementFromPoint(x, y);
      if (!hit || !(hit === el || el.contains(hit))) {
        const cover = hit?.closest("button") ?? hit;
        const name = cover?.getAttribute("aria-label") || cover?.textContent?.trim().slice(0, 30) || cover?.tagName || "nothing";
        misses.push(`(${Math.round(x)}, ${Math.round(y)}) is covered by "${name}"`);
      }
    }
    return misses;
  });
}

const sortAllocations = (list: unknown): Array<{ invoice_id: string; amount_cents: number }> =>
  ([...((list as Array<{ invoice_id: string; amount_cents: number }>) ?? [])]).sort((a, b) =>
    a.invoice_id.localeCompare(b.invoice_id),
  );

/* ── Portal helpers ─────────────────────────────────────────────────────── */

const intentsFor = (calls: FnCall[], invoiceId: string): FnCall[] =>
  calls.filter((c) => c.action === "create_payment_intent" && c.body.invoice_id === invoiceId);

async function openPortalInvoice(page: Page, token: string, inv: InvoiceRow): Promise<void> {
  await page.goto(`/portal/${token}?invoice=${inv.id}`);
  await expect(
    vis(page.getByText(`Invoice #${inv.invoice_number ?? inv.id.slice(0, 8)}`)).first(),
    "the portal never rendered the invoice",
  ).toBeVisible({ timeout: 30_000 });
}

/**
 * Counts client-portal POSTs that have started and not yet finished.
 *
 * The dev server runs React in StrictMode, so InvoiceView's mount effect calls
 * get_invoice twice, and each answer (landing seconds apart from the real
 * function) re-runs ensureIntent. A test that acts before the second answer
 * lands can see an intent it did not cause. Attach before navigating.
 */
function trackPortalInFlight(page: Page): () => number {
  let open = 0;
  const isPortal = (r: Request) => r.method() === "POST" && r.url().includes("/functions/v1/client-portal");
  page.on("request", (r) => {
    if (isPortal(r)) open += 1;
  });
  const done = (r: Request) => {
    if (isPortal(r)) open = Math.max(0, open - 1);
  };
  page.on("requestfinished", done);
  page.on("requestfailed", done);
  return () => open;
}

/** Waits until no client-portal call is in flight and none has started for `quietMs`. */
async function portalSettled(calls: FnCall[], inFlight: () => number, quietMs = 2_500, timeout = 30_000): Promise<void> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const seen = calls.length;
    await new Promise((r) => setTimeout(r, quietMs));
    if (inFlight() === 0 && calls.length === seen) return;
  }
  throw new Error(`client-portal traffic never settled (${inFlight()} in flight, ${calls.length} calls)`);
}

const bankOption = (page: Page): Locator => vis(page.getByRole("button", { name: /Bank \(ACH\)/ }));
const cardOption = (page: Page): Locator => vis(page.getByRole("button", { name: /Credit\/Debit Card/ }));

/**
 * What client-portal answers when the company's Stripe account refuses a bank
 * intent (QT-11). Connected accounts are created asking for card payments only,
 * so this is the ordinary answer on most tenants.
 */
const bankUnavailable = (): Reply => ({
  status: 409,
  json: {
    error: "Bank payments aren't available online yet. Please pay by card.",
    code: "payment_method_unavailable",
    method: "us_bank_account",
  },
});

const MICRODEPOSIT_URL = "https://payments.stripe.com/microdeposit/pacs_e2e";

/** The next_action Stripe.js reports for a bank payment held until microdeposits verify the account. */
const MICRODEPOSIT_NEXT_ACTION = {
  type: "verify_with_microdeposits",
  verify_with_microdeposits: { hosted_verification_url: MICRODEPOSIT_URL },
};

const confirmPaymentCount = (page: Page): Promise<number> =>
  page.evaluate(() => (window as unknown as { __e2eConfirmPayment?: number }).__e2eConfirmPayment ?? 0);

function portalSection(page: Page, heading: "Past due" | "Open" | "Paid"): Locator {
  return page.getByRole("heading", { name: heading, exact: true }).locator("xpath=ancestor::section[1]");
}

/* ══════════════════════════════════════════════════════════════════════════
 * 1. Collect Payment: money taken outside Stripe
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("collect payment: recording money taken offline", () => {
  test.skip(({ isMobile }) => isMobile, "desktop office flow in the coverage plan; phone cards are covered in section 2");

  // `page`, not `signedIn`: a describe-level skip runs as a beforeEach, so
  // asking for signedIn here would sign in once per SKIPPED test. When the
  // test did run, `page` is the very page signedIn logged in.
  test.afterEach(async ({ page }) => {
    await drain(page);
  });

  test("a cash payment split across two sent invoices credits each and books one ledger row per invoice", async ({
    signedIn: page,
  }, testInfo) => {
    const tag = tagFor(testInfo);
    const customer = await seedCustomer(page, tag, false);
    const a = await seedInvoice(page, customer.id, { label: `${tag} A`, cents: 12_000, dueInDays: 10 });
    const b = await seedInvoice(page, customer.id, { label: `${tag} B`, cents: 8_000, dueInDays: 20 });
    const draft = await seedInvoice(page, customer.id, { label: `${tag} draft`, cents: 5_000, dueInDays: 30, status: "draft" });

    const outbound = await guardOutbound(page);
    const mi = await interceptManageInvoices(page);
    await openCollectPayment(page, a.id, customer.name);

    await expect(invoiceEntry(page, a), "the invoice the office came from is not listed").toBeVisible();
    await expect(invoiceEntry(page, b), "the customer's other sent invoice is not listed").toBeVisible();
    // A draft IS offered, by design: CollectPayment's PAYABLE_STATUSES has
    // included "draft" since the screen was written, InvoiceDetail shows
    // Collect Payment on drafts, and collect_payment refuses only void, paid
    // and bad_debt -- the office can take money on the spot before sending.
    // What must hold is that an UNTICKED draft is never credited (asserted
    // below), not that it is hidden.

    await chooseMethod(page, /^Cash$/);
    await expect(vis(page.getByText("This creates a payment record. No online charge is processed."))).toBeVisible();
    await tick(page, b);
    await setAmount(page, a, "50");

    const save = primaryAction(page);
    await expect(save, "the total is not $50.00 on A plus $80.00 on B").toHaveText(/Save Payment \$130\.00/);
    await save.click();

    await expect.poll(() => callsOf(mi, "collect_payment").length, { timeout: 15_000 }).toBe(1);
    const sent = callsOf(mi, "collect_payment")[0].body;
    expect(sent.method, "the payment was not sent as cash").toBe("cash");
    expect(sent.payment_method_id, "a record-only payment named a saved card").toBeUndefined();
    expect(sortAllocations(sent.allocations), "the allocation sent is not what was entered").toEqual(
      sortAllocations([
        { invoice_id: a.id, amount_cents: 5_000 },
        { invoice_id: b.id, amount_cents: 8_000 },
      ]),
    );

    await page.waitForURL(new RegExp(`/invoices/${a.id}(\\?|$)`), { timeout: 30_000 });

    const afterA = await readInvoice(page, a.id);
    const afterB = await readInvoice(page, b.id);
    expect(afterA, "the part-paid invoice").toMatchObject({ amount_due: 12_000, amount_paid: 5_000, status: "partial", paid_at: null });
    expect(afterB, "the fully paid invoice").toMatchObject({ amount_due: 8_000, amount_paid: 8_000, status: "paid" });
    expect(afterB.paid_at, "a fully paid invoice has no paid_at").toBeTruthy();
    expect(await readInvoice(page, draft.id), "the draft was touched").toMatchObject({ amount_paid: 0, status: "draft" });

    const ledger = await paymentsFor(page, customer.id);
    expect(ledger.length, "one payment must write one ledger row per invoice it covered").toBe(2);
    expect(ledger.find((p) => p.invoice_id === a.id), "ledger row for A").toMatchObject({
      method: "cash",
      amount_cents: 5_000,
      net_cents: 5_000,
      fee_cents: 0,
      status: "succeeded",
    });
    expect(ledger.find((p) => p.invoice_id === b.id), "ledger row for B").toMatchObject({
      method: "cash",
      amount_cents: 8_000,
      net_cents: 8_000,
      fee_cents: 0,
      status: "succeeded",
    });
    expect(outbound.stripeLeaks).toEqual([]);
  });

  test("the list sorts by balance, and an amount above a balance or at zero cannot be saved", async ({
    signedIn: page,
  }, testInfo) => {
    const tag = tagFor(testInfo);
    const customer = await seedCustomer(page, tag, false);
    const a = await seedInvoice(page, customer.id, { label: `${tag} A`, cents: 9_000, dueInDays: 10 });
    const b = await seedInvoice(page, customer.id, { label: `${tag} B`, cents: 4_000, dueInDays: 20 });

    await guardOutbound(page);
    const mi = await interceptManageInvoices(page);
    await openCollectPayment(page, a.id, customer.name);
    await expect(invoiceEntry(page, b)).toBeVisible();

    const order = async (): Promise<string[]> =>
      (await page.locator("tbody tr td:nth-child(2) button").allTextContents())
        .map((t) => t.trim())
        .filter((t) => t === invLabel(a) || t === invLabel(b));

    expect(await order(), "the default order is by due date").toEqual([invLabel(a), invLabel(b)]);
    await vis(page.getByRole("button", { name: "Balance", exact: true })).first().click();
    await expect.poll(order, { message: "sorting by balance ascending" }).toEqual([invLabel(b), invLabel(a)]);
    await vis(page.getByRole("button", { name: "Balance", exact: true })).first().click();
    await expect.poll(order, { message: "sorting by balance descending" }).toEqual([invLabel(a), invLabel(b)]);

    await chooseMethod(page, /^Check$/);
    const save = primaryAction(page);
    await expect(save).toHaveText(/Save Payment \$90\.00/);

    // $150.00 against a $90.00 balance.
    const input = await setAmount(page, a, "150");
    await expect(save, "an amount above the balance reached the total").toHaveText(/Save Payment \$90\.00/);
    await expect
      .soft(input, "the field still shows $150.00 while only $90.00 would be recorded")
      .toHaveValue("90.00");

    // Zero is not a payment.
    await setAmount(page, a, "0");
    await expect(save, "a zero payment can still be saved").toBeDisabled();
    await expect(save).toHaveText(/\$0\.00/);

    expect(callsOf(mi, "collect_payment"), "a payment was posted from a screen that should not allow one").toEqual([]);
    expect(await readInvoice(page, a.id)).toMatchObject({ amount_paid: 0, status: "sent" });
    expect(await readInvoice(page, b.id)).toMatchObject({ amount_paid: 0, status: "sent" });
    expect(await paymentsFor(page, customer.id)).toEqual([]);
  });

  test("recording a card payment taken elsewhere adds no card fee to the invoice", async ({ signedIn: page }, testInfo) => {
    const pct = await surchargePct(page);
    test.skip(
      !(pct > 0),
      `company_settings.cc_surcharge_pct is ${pct}; the fee path only exists when a surcharge is configured, and this suite never writes company settings`,
    );

    const tag = tagFor(testInfo);
    const customer = await seedCustomer(page, tag, false);
    const a = await seedInvoice(page, customer.id, { label: `${tag} A`, cents: 10_000, dueInDays: 10 });

    await guardOutbound(page);
    const mi = await interceptManageInvoices(page);
    await openCollectPayment(page, a.id, customer.name);

    await chooseMethod(page, /^Credit\/Debit Card/);
    await expect(
      vis(page.getByText("This creates a payment record. No online charge is processed.")),
      "the manual card option no longer says it is record-only",
    ).toBeVisible();
    await primaryAction(page).click();
    await expect.poll(() => callsOf(mi, "collect_payment").length, { timeout: 15_000 }).toBe(1);
    expect(callsOf(mi, "collect_payment")[0].body.method).toBe("record_card");
    await page.waitForURL(new RegExp(`/invoices/${a.id}(\\?|$)`), { timeout: 30_000 });

    // Nothing was processed, so nobody paid a processing fee.
    const after = await readInvoice(page, a.id);
    expect.soft(after.amount_due, "recording an offline card payment raised the invoice total by a card fee").toBe(10_000);
    expect.soft(after.amount_paid, "the recorded payment includes a fee nobody charged").toBe(10_000);
    const fees = (await restSelect(
      page,
      `invoice_line_items?select=description,amount&invoice_id=eq.${a.id}`,
    )) as Array<{ description: string; amount: number }>;
    expect
      .soft(fees.filter((f) => /processing fee/i.test(f.description)), "a card processing fee line was added")
      .toEqual([]);
    const [row] = await paymentsFor(page, customer.id);
    expect.soft(row?.fee_cents, "the ledger row carries a card fee").toBe(0);
  });

  test("Save & Email Receipt sends the amount recorded", async ({
    signedIn: page,
  }, testInfo) => {
    const tag = tagFor(testInfo);
    const customer = await seedCustomer(page, tag, true);
    const a = await seedInvoice(page, customer.id, { label: `${tag} A`, cents: 7_000, dueInDays: 10 });
    const b = await seedInvoice(page, customer.id, { label: `${tag} B`, cents: 3_000, dueInDays: 20 });

    const outbound = await guardOutbound(page);
    const mi = await interceptManageInvoices(page);
    await openCollectPayment(page, a.id, customer.name);

    await chooseMethod(page, /^Check$/);
    await tick(page, b);
    await expect(primaryAction(page)).toHaveText(/Save Payment \$100\.00/);

    await vis(page.getByRole("button", { name: /Save & Email Receipt/ })).first().click();
    await expect.poll(() => callsOf(mi, "collect_payment").length, { timeout: 15_000 }).toBe(1);
    expect(callsOf(mi, "collect_payment")[0].body.method).toBe("check");

    const dialog = page.getByRole("dialog").filter({ hasText: `Payment receipt sent to ${customer.name}` });
    await expect(dialog, "the receipt dialog did not open after the payment was saved").toBeVisible({ timeout: 20_000 });
    await expect(dialog.getByText(customer.email!), "the dialog is not addressed to the customer on file").toBeVisible();
    await expect
      .soft(page.locator("#receipt-body"), "the receipt message does not state the $100.00 that was recorded")
      .toHaveValue(/\$100\.00/);

    await dialog.getByRole("button", { name: "Send Email" }).click();
    await expect.poll(() => outbound.guarded.filter((c) => c.fn === "send-payment-receipt").length, { timeout: 15_000 }).toBe(1);
    const receipt = outbound.guarded.find((c) => c.fn === "send-payment-receipt")!.body;

    expect(receipt.invoice_id, "the receipt is not about the invoice the payment was taken from").toBe(a.id);
    expect(receipt, "the browser chose a recipient; the server must read it from the customer row").not.toHaveProperty("to");
    expect.soft(receipt.amount_cents, "the receipt reports a different amount than the $100.00 recorded").toBe(10_000);
    expect(
      receipt.receipt_key,
      "the receipt carries no per-payment key, so a second same-amount instalment on this invoice is deduped away",
    ).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    expect.soft(String(receipt.message ?? ""), "the emailed message misstates the amount").toMatch(/\$100\.00/);
    // Which invoices a receipt names is a product choice; the receipt is sent
    // for the invoice the screen was opened from.

    await page.waitForURL(new RegExp(`/invoices/${a.id}(\\?|$)`), { timeout: 30_000 });
    expect(await readInvoice(page, a.id)).toMatchObject({ amount_paid: 7_000, status: "paid" });
    expect(await readInvoice(page, b.id)).toMatchObject({ amount_paid: 3_000, status: "paid" });
    const ledger = await paymentsFor(page, customer.id);
    expect(ledger.map((p) => p.method).sort()).toEqual(["check", "check"]);
    // Only the intercepted receipt went anywhere.
    expect(outbound.guarded.map((c) => c.fn)).toEqual(["send-payment-receipt"]);
  });

  // Sending a technician away from Collect Payment is covered in
  // invoices-office.spec.ts; this covers the receipt function behind it.
  test("a technician cannot make the app email a customer a payment receipt", async ({
    signedIn: page,
    signedInAsTech: tech,
  }, testInfo) => {
    test.fail(
      test.info().project.name === "chromium",
      "Known bug T-payments-and-invoice-portal-21: send-payment-receipt admits technicians, so a tech can have any customer emailed a receipt for any amount",
    );
    const tag = tagFor(testInfo);
    // NO EMAIL, deliberately: if the role check is missing, the next thing the
    // function does is refuse for want of a recipient, so nothing is ever sent.
    const customer = await seedCustomer(page, tag, false);
    const inv = await seedInvoice(page, customer.id, { label: `${tag} A`, cents: 2_500, dueInDays: 10 });

    const res = await invokeFunction(tech, "send-payment-receipt", {
      invoice_id: inv.id,
      amount_cents: 999_900,
      payment_method: "Check",
    });
    expect(
      res.status,
      `a technician reached send-payment-receipt's customer lookup (${res.status}: ${res.body.slice(0, 200)}). ` +
        `Collect Payment is admin/manager only, so a tech could email any customer a receipt for any amount.`,
    ).toBe(403);
    expect(await readInvoice(page, inv.id)).toMatchObject({ amount_paid: 0, status: "sent" });
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 2. Collect Payment: the Stripe paths, intercepted (desktop and phone)
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("collect payment: Stripe Checkout and cards on file, intercepted", () => {
  // `page`, not `signedIn`: a describe-level skip runs as a beforeEach, so
  // asking for signedIn here would sign in once per SKIPPED test. When the
  // test did run, `page` is the very page signedIn logged in.
  test.afterEach(async ({ page }) => {
    await drain(page);
  });

  test("charging by card posts the allocation and the save-card choice, then hands off to Checkout", async ({
    signedIn: page,
  }, testInfo) => {
    const pct = await surchargePct(page);
    const tag = tagFor(testInfo);
    const customer = await seedCustomer(page, tag, true);
    const a = await seedInvoice(page, customer.id, { label: `${tag} A`, cents: 6_000, dueInDays: 10 });
    const b = await seedInvoice(page, customer.id, { label: `${tag} B`, cents: 2_500, dueInDays: 20 });
    const base = 8_500;
    const expectedTotal = base + Math.round((base * pct) / 100);

    const outbound = await guardOutbound(page);
    const mi = await interceptManageInvoices(page, {
      collect_payment: (body) =>
        body.method === "card"
          ? { status: 200, json: { success: true, settled: false, url: CHECKOUT_URL, amount_cents: expectedTotal } }
          : blocked(),
    });
    await openCollectPayment(page, a.id, customer.name);

    await expect(vis(page.getByText("Card details are entered securely on Stripe")), "card is not the default method").toBeVisible();
    await tick(page, b);
    const saveCard = vis(page.getByLabel("Save card for future use")).first();
    await saveCard.click();
    await expect(saveCard).toHaveAttribute("aria-checked", "true");

    const charge = primaryAction(page);
    await expect(charge).toHaveText(new RegExp(`Charge ${escapeRe(usd(expectedTotal))}`));
    await tapClearOfFab(page, charge);

    await expect.poll(() => callsOf(mi, "collect_payment").length, { timeout: 15_000 }).toBe(1);
    const sent = callsOf(mi, "collect_payment")[0].body;
    expect(sent.method).toBe("card");
    expect(sent.save_payment_method, "the save-card choice did not reach the server").toBe(true);
    expect(sortAllocations(sent.allocations)).toEqual(
      sortAllocations([
        { invoice_id: a.id, amount_cents: 6_000 },
        { invoice_id: b.id, amount_cents: 2_500 },
      ]),
    );
    expect(sent.origin).toBe(APP_ORIGIN);

    await page.waitForURL(CHECKOUT_URL, { timeout: 20_000 });
    // The session lives in the app origin's localStorage; the Checkout stub
    // page has none, so come home before reading the database.
    await page.goto("/home");

    // Checkout settles in the webhook. Until Stripe says so, nothing is paid.
    expect(await readInvoice(page, a.id)).toMatchObject({ amount_paid: 0, status: "sent" });
    expect(await readInvoice(page, b.id)).toMatchObject({ amount_paid: 0, status: "sent" });
    expect(await paymentsFor(page, customer.id)).toEqual([]);
    expect(outbound.stripeLeaks).toEqual([]);
  });

  test("a card on file is offered, and a charge the server rejects is reported without booking anything", async ({
    signedIn: page,
  }, testInfo) => {
    const pct = await surchargePct(page);
    const tag = tagFor(testInfo);
    const customer = await seedCustomer(page, tag, true);
    const a = await seedInvoice(page, customer.id, { label: `${tag} A`, cents: 4_500, dueInDays: 10 });
    const card = await seedSavedCard(page, customer.id, tag, false);
    const expectedTotal = 4_500 + Math.round((4_500 * pct) / 100);

    const outbound = await guardOutbound(page);
    const mi = await interceptManageInvoices(page, {
      collect_payment: (body) =>
        body.method === "saved"
          ? {
              status: 500,
              json: { error: 'duplicate key value violates unique constraint "invoices_stripe_pi_uk"' },
            }
          : blocked(),
    });
    await openCollectPayment(page, a.id, customer.name);

    await chooseMethod(page, /^visa •••• 4242/);
    await expect(vis(page.getByText("visa •••• 4242 will be charged immediately."))).toBeVisible();
    const charge = primaryAction(page);
    await expect(charge).toHaveText(new RegExp(`Charge ${escapeRe(usd(expectedTotal))}`));
    await tapClearOfFab(page, charge);

    await expect.poll(() => callsOf(mi, "collect_payment").length, { timeout: 15_000 }).toBe(1);
    const sent = callsOf(mi, "collect_payment")[0].body;
    expect(sent).toMatchObject({ method: "saved", payment_method_id: card.id, save_payment_method: false });
    expect(sortAllocations(sent.allocations)).toEqual([{ invoice_id: a.id, amount_cents: 4_500 }]);

    await expect(
      vis(page.getByText("Payment failed", { exact: true })).first(),
      "a rejected charge on a saved card was not reported",
    ).toBeVisible({ timeout: 15_000 });
    expect(page.url(), "the office was moved off the screen as if the charge had gone through").toContain("/collect-payment");
    expect(await readInvoice(page, a.id)).toMatchObject({ amount_paid: 0, status: "sent" });
    expect(await paymentsFor(page, customer.id)).toEqual([]);
    expect(outbound.stripeLeaks).toEqual([]);
  });
});

test.describe("phone: the floating create button", () => {
  test.skip(({ isMobile }) => !isMobile, "the floating + only exists below md");

  // `page`, not `signedIn`: a describe-level skip runs as a beforeEach, so
  // asking for signedIn here would sign in once per SKIPPED test. When the
  // test did run, `page` is the very page signedIn logged in.
  test.afterEach(async ({ page }) => {
    await drain(page);
  });

  // What the + offers, and to whom, is covered in roles-shell-dashboards-search.spec.ts.
  test("never covers Charge or Save Payment", async ({ signedIn: page }, testInfo) => {
    const tag = tagFor(testInfo);
    const customer = await seedCustomer(page, tag, false);
    const a = await seedInvoice(page, customer.id, { label: `${tag} A`, cents: 3_000, dueInDays: 10 });

    await guardOutbound(page);
    const mi = await interceptManageInvoices(page);
    await openCollectPayment(page, a.id, customer.name);

    // Collect Payment owns the bottom of the screen, as the create forms do, so
    // the + is not drawn here. The covered-point checks below still catch a
    // button that is drawn over or pushed off the edge.
    const fab = vis(page.getByRole("button", { name: "Create new" }));
    await expect(fab, "the floating + is drawn over Collect Payment's action bar").toHaveCount(0);

    const charge = primaryAction(page);
    await expect(charge).toHaveText(/^Charge \$/);
    expect.soft(await coveredPoints(charge), "the floating + sits on top of the Charge button").toEqual([]);

    await chooseMethod(page, /^Cash$/);
    const save = primaryAction(page);
    await expect(save).toHaveText(/Save Payment \$30\.00/);
    expect.soft(await coveredPoints(save), "the floating + sits on top of the Save Payment button").toEqual([]);
    expect(callsOf(mi, "collect_payment")).toEqual([]);
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 3. Autopay: Charge Card on an invoice
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("autopay: Charge Card on the invoice page", () => {
  test.skip(({ isMobile }) => isMobile, "desktop office flow in the coverage plan");

  // `page`, not `signedIn`: a describe-level skip runs as a beforeEach, so
  // asking for signedIn here would sign in once per SKIPPED test. When the
  // test did run, `page` is the very page signedIn logged in.
  test.afterEach(async ({ page }) => {
    await drain(page);
  });

  async function waitForAutopayLookup(page: Page, invoiceId: string): Promise<void> {
    const lookup = page
      .waitForResponse(
        (r) => r.url().includes("/functions/v1/manage-invoices") && (r.request().postData() ?? "").includes("list_payment_methods"),
        { timeout: 30_000 },
      )
      .catch(() => null);
    await page.goto(`/invoices/${invoiceId}`);
    await expect(vis(page.getByText("Invoice details", { exact: true })).first()).toBeVisible({ timeout: 30_000 });
    expect(await lookup, "the invoice page never asked whether the customer has autopay").not.toBeNull();
  }

  const chargeCard = (page: Page): Locator => vis(page.getByRole("button", { name: /Charge Card •••• 4242/ }));

  test("Charge Card is offered only on an invoice that can still be collected", async ({ signedIn: page }, testInfo) => {
    const tag = tagFor(testInfo);
    const customer = await seedCustomer(page, tag, false);
    await seedSavedCard(page, customer.id, tag, true);
    const sent = await seedInvoice(page, customer.id, { label: `${tag} sent`, cents: 5_000 });
    // No draft case: drafts are collectable by design (Collect Payment lists
    // them and InvoiceDetail offers Collect Payment on them), so Charge Card on
    // a draft is consistent with the product. bad_debt is not: collect_payment
    // refuses it outright, while auto_charge only refuses "paid".
    const writtenOff = await seedInvoice(page, customer.id, { label: `${tag} written off`, cents: 5_000 });
    await invoiceAction(page, "write_off", writtenOff.id);
    const voided = await seedInvoice(page, customer.id, { label: `${tag} void`, cents: 5_000 });
    await invoiceAction(page, "void", voided.id);
    const paid = await seedInvoice(page, customer.id, { label: `${tag} paid`, cents: 5_000 });
    await recordOffline(page, paid.id, 5_000);

    await guardOutbound(page);
    const mi = await interceptManageInvoices(page);

    await waitForAutopayLookup(page, sent.id);
    await expect(chargeCard(page), "a sent invoice for an autopay customer does not offer Charge Card").toBeVisible();

    const notOffered: Array<[InvoiceRow, string]> = [
      [writtenOff, "an invoice WRITTEN OFF as bad debt"],
      [voided, "a VOIDED invoice"],
      [paid, "a PAID invoice"],
    ];
    for (const [inv, what] of notOffered) {
      await waitForAutopayLookup(page, inv.id);
      // Give the autopay query's result a render to land before asserting absence.
      await expect(vis(page.getByRole("button", { name: /More Actions/ })).first()).toBeVisible();
      await page.waitForTimeout(750);
      await expect.soft(chargeCard(page), `Charge Card is offered on ${what}`).toHaveCount(0);
    }

    expect(callsOf(mi, "auto_charge"), "an autopay charge was posted while only looking").toEqual([]);
  });

  test("an autopay ACH charge that comes back processing is not announced as money collected", async ({
    signedIn: page,
  }, testInfo) => {
    const tag = tagFor(testInfo);
    const customer = await seedCustomer(page, tag, false);
    await seedSavedCard(page, customer.id, tag, true, "us_bank_account");
    const inv = await seedInvoice(page, customer.id, { label: `${tag} sent`, cents: 5_000 });

    await guardOutbound(page);
    const mi = await interceptManageInvoices(page, {
      // What auto_charge answers when the off-session PaymentIntent has not
      // succeeded, which is how an ACH debit normally comes back: HTTP 200,
      // success false, no `error` field, and the invoice left alone.
      auto_charge: () => ({
        status: 200,
        json: { success: false, status: "processing", payment_intent_id: "pi_e2e_processing" },
      }),
    });

    await waitForAutopayLookup(page, inv.id);
    // Whether a charge should ask "are you sure" first is a product choice and
    // is not asserted.
    await vis(page.getByRole("button", { name: /Charge ACH •••• 6789/ })).first().click();

    await expect.poll(() => callsOf(mi, "auto_charge").length, { timeout: 15_000 }).toBe(1);
    expect(callsOf(mi, "auto_charge")[0].body).toMatchObject({ action: "auto_charge", invoice_id: inv.id });

    // Read the toast the moment it appears. A retrying toHaveCount(0) would
    // simply wait out the toast's 5s lifetime and pass on a success message.
    const outcome = vis(
      page
        .getByRole("region", { name: /Notifications/ })
        .getByText(/Payment collected successfully!|Auto-charge failed|processing|submitted|pending|clears|not collected|could not|couldn't/i),
    ).first();
    await expect(outcome, "the office was told nothing after the charge").toBeVisible({ timeout: 15_000 });
    const told = (await outcome.textContent().catch(() => "")) ?? "";
    expect(told, "an ACH PaymentIntent still processing was announced as money collected").not.toMatch(
      /Payment collected successfully!/,
    );

    // The debit is still clearing, so the page must not invite a second one.
    // Charge locks; Collect Payment stays open, because recording cash or a
    // check there is still right, but warns against charging from it (its own
    // server check is IP-57).
    await expect(
      vis(page.getByRole("button", { name: /Charge ACH •••• 6789/ })).first(),
      "Charge ACH still invites a second debit while the first is clearing",
    ).toBeDisabled();
    await expect(
      vis(page.getByTestId("payment-in-progress-warning")),
      "nothing warns against charging again from Collect Payment",
    ).toBeVisible();
    await expect(vis(page.getByRole("button", { name: /^Collect Payment$/ })).first()).toBeEnabled();

    expect(await readInvoice(page, inv.id), "an uncollected charge moved the books").toMatchObject({ amount_paid: 0, status: "sent" });
    expect(await paymentsFor(page, customer.id)).toEqual([]);
  });

  test("a dispatcher is offered the same Charge Card and can open Collect Payment", async ({
    signedIn: page,
    signedInAsManager: manager,
  }, testInfo) => {
    const tag = tagFor(testInfo);
    const customer = await seedCustomer(page, tag, false);
    await seedSavedCard(page, customer.id, tag, true);
    const inv = await seedInvoice(page, customer.id, { label: `${tag} sent`, cents: 5_000 });

    await guardOutbound(manager);
    const mi = await interceptManageInvoices(manager);
    await waitForAutopayLookup(manager, inv.id);
    await expect(chargeCard(manager), "the manager seat is not offered Charge Card").toBeVisible();

    await openCollectPayment(manager, inv.id, customer.name);
    await expect(primaryAction(manager)).toBeVisible();
    expect(callsOf(mi, "auto_charge")).toEqual([]);
    expect(callsOf(mi, "collect_payment")).toEqual([]);
  });

  test("a technician's auto_charge is refused before anything else is read", async ({
    signedIn: page,
    signedInAsTech: tech,
  }, testInfo) => {
    const tag = tagFor(testInfo);
    // No saved method on this customer: even if the role check regressed, the
    // function would stop at "no autopay payment method" before Stripe.
    const customer = await seedCustomer(page, tag, false);
    const inv = await seedInvoice(page, customer.id, { label: `${tag} sent`, cents: 5_000 });

    const res = await invokeFunction(tech, "manage-invoices", { action: "auto_charge", invoice_id: inv.id });
    expect(res.status, `a technician reached auto_charge: ${res.body.slice(0, 300)}`).toBe(403);
    expect(res.body).toMatch(/forbidden/i);
    expect(await readInvoice(page, inv.id)).toMatchObject({ amount_paid: 0, status: "sent" });
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 4. The charge detail page and refunds, stubbed
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("payment detail and refunds, stubbed", () => {
  test.skip(({ isMobile }) => isMobile, "desktop office flow in the coverage plan");

  // `page`, not `signedIn`: a describe-level skip runs as a beforeEach, so
  // asking for signedIn here would sign in once per SKIPPED test. When the
  // test did run, `page` is the very page signedIn logged in.
  test.afterEach(async ({ page }) => {
    await drain(page);
  });

  function chargeFixture(chargeId: string, customer: CustomerRow, invoiceId: string | null, invoiceNumber: string | null) {
    return {
      charge: {
        id: chargeId,
        amount: 12_500,
        amount_refunded: 0,
        currency: "usd",
        status: "succeeded",
        paid: true,
        refunded: false,
        created: Math.floor(Date.now() / 1000) - 3_600,
        customer_name: customer.name,
        customer_email: customer.email,
        customer_phone: null,
        customer_address: "1 Poolside Way, Tampa, FL 33601",
        payment_method_type: "card",
        card_brand: "visa",
        card_last4: "4242",
        card_exp_month: 12,
        card_exp_year: 2030,
        card_name: customer.name,
        description: "Invoice payment",
        // The CRM invoice the charge paid, and its number. (Under Stripe's
        // basil API a Charge no longer carries an invoice, so the function has
        // to resolve this from the tenant's own payments ledger.)
        invoice_id: invoiceId,
        invoice_number: invoiceNumber,
        receipt_url: `https://pay.stripe.com/receipts/${chargeId}`,
        billing_address: "1 Poolside Way, Tampa, FL 33601",
        metadata: null,
      },
    };
  }

  test("'Applied to Invoice #' opens the CRM invoice the charge paid", async ({ signedIn: page }, testInfo) => {
    const tag = tagFor(testInfo);
    const customer = await seedCustomer(page, tag, true);
    // A draft, so nothing chases it.
    const inv = await seedInvoice(page, customer.id, { label: `${tag} charged`, cents: 12_500, status: "draft" });
    const chargeId = `ch_e2e_${RUN}_${sequence}`;

    const outbound = await guardOutbound(page);
    const mi = await interceptManageInvoices(page, {
      get_charge_detail: () => ({
        status: 200,
        json: chargeFixture(chargeId, customer, inv.id, String(inv.invoice_number ?? "")),
      }),
    });

    await page.goto(`/payments/transaction/${chargeId}`);
    await expect(vis(page.getByText("Payment summary", { exact: true })).first()).toBeVisible({ timeout: 30_000 });
    expect(callsOf(mi, "get_charge_detail")[0]?.body).toMatchObject({ charge_id: chargeId });
    await expect(vis(page.getByText(`Payment applied to Invoice #${inv.invoice_number ?? ""}`)).first()).toBeVisible();

    await vis(page.getByRole("button", { name: `Invoice #${inv.invoice_number ?? ""}` })).first().click();
    await page.waitForURL(new RegExp(`/invoices/${inv.id}(\\?|$)`), { timeout: 15_000 });
    await expect(
      vis(page.getByText("Invoice details", { exact: true })).first(),
      `"Applied to" lands on a page that cannot load the invoice (${page.url()})`,
    ).toBeVisible({ timeout: 30_000 });
    expect(outbound.stripeLeaks).toEqual([]);
  });

  test("Send Receipt sends the customer a receipt rather than only opening Stripe's page", async ({
    signedIn: page,
  }, testInfo) => {
    const tag = tagFor(testInfo);
    const customer = await seedCustomer(page, tag, true);
    const chargeId = `ch_e2e_${RUN}_${sequence}`;

    const outbound = await guardOutbound(page);
    const mi = await interceptManageInvoices(page, {
      get_charge_detail: () => ({ status: 200, json: chargeFixture(chargeId, customer, null, null) }),
    });
    const popups: string[] = [];
    page.context().on("page", (popup) => {
      popups.push(popup.url());
      void popup.close().catch(() => undefined);
    });

    await page.goto(`/payments/transaction/${chargeId}`);
    await expect(vis(page.getByText("Payment summary", { exact: true })).first()).toBeVisible({ timeout: 30_000 });
    await vis(page.getByRole("button", { name: "Send Receipt", exact: true })).first().click();
    // A receipt goes to a customer, so it is confirmed first, as on Collect Payment.
    const dialog = page.getByRole("dialog").filter({ hasText: `Payment receipt sent to ${customer.name}` });
    await expect(dialog, "Send Receipt opens no confirm dialog").toBeVisible({ timeout: 15_000 });
    await dialog.getByRole("button", { name: "Send Email" }).click();

    const receiptRequests = () => [
      ...outbound.guarded.filter((c) => c.fn === "send-payment-receipt" || c.fn === "send-transactional-email"),
      ...mi.filter((c) => /receipt/i.test(c.action)),
    ];
    await expect
      .poll(() => receiptRequests().length, {
        timeout: 8_000,
        message: "Send Receipt posted nothing: the customer is sent no receipt, the office only sees Stripe's page",
      })
      .toBeGreaterThan(0);
    expect.soft(JSON.stringify(receiptRequests()[0]?.body ?? {}), "the receipt request does not identify the charge").toContain(chargeId);
    expect(outbound.stripeLeaks).toEqual([]);
  });

  test("a refund that left Stripe but could not be booked warns the office not to refund again", async ({
    signedIn: page,
  }, testInfo) => {
    const tag = tagFor(testInfo);
    const customer = await seedCustomer(page, tag, true);
    const chargeId = `ch_e2e_${RUN}_${sequence}`;

    const outbound = await guardOutbound(page);
    const mi = await interceptManageInvoices(page, {
      get_charge_detail: () => ({ status: 200, json: chargeFixture(chargeId, customer, null, null) }),
      // manage-invoices' real answer when stripe.refunds.create succeeded and
      // the ledger write did not.
      refund_charge: () => ({
        status: 500,
        json: {
          error:
            "Stripe refunded $40.00 (refund re_e2e), but it could not be written to the books. The money HAS left the account -- reconcile this invoice against Stripe by hand.",
          refund: { id: "re_e2e", amount: 4_000, status: "succeeded" },
          requires_reconciliation: true,
        },
      }),
    });

    await page.goto(`/payments/transaction/${chargeId}`);
    await expect(vis(page.getByText("Payment summary", { exact: true })).first()).toBeVisible({ timeout: 30_000 });
    // The "More" beside Send Receipt, not any other "More" in the app chrome.
    await vis(page.getByRole("button", { name: "Send Receipt", exact: true }))
      .first()
      .locator("xpath=preceding-sibling::button[1]")
      .click();
    await page.getByRole("menuitem", { name: /Issue a Refund/ }).click();
    const amount = page.locator("#refund-amount");
    await expect(amount, "the refund dialog does not offer the full refundable amount").toHaveValue("125.00");
    await amount.fill("40.00");
    await page.getByRole("button", { name: "Confirm Refund" }).click();

    await expect.poll(() => callsOf(mi, "refund_charge").length, { timeout: 15_000 }).toBe(1);
    expect(callsOf(mi, "refund_charge")[0].body).toMatchObject({ charge_id: chargeId, amount_cents: 4_000 });

    await expect(
      vis(page.getByText(/Refund sent.*not recorded/)).first(),
      "money that already went back is reported as 'Refund failed', which invites a second refund",
    ).toBeVisible({ timeout: 15_000 });
    await expect.soft(vis(page.getByText(/Do NOT refund again/)).first()).toBeVisible();
    await expect.soft(vis(page.getByText("Refund failed", { exact: true }))).toHaveCount(0);
    expect(outbound.stripeLeaks).toEqual([]);
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 5. The Payments ledger
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("payments ledger", () => {
  test.skip(({ isMobile }) => isMobile, "the ledger rows are only clickable in the desktop table");

  // `page`, not `signedIn`: a describe-level skip runs as a beforeEach, so
  // asking for signedIn here would sign in once per SKIPPED test. When the
  // test did run, `page` is the very page signedIn logged in.
  test.afterEach(async ({ page }) => {
    await drain(page);
  });

  // The Payments tab is one row per invoice by design (Payments.tsx documents
  // last_payment_at as the newest payment for the invoice): an invoice paid in
  // instalments shows its total paid, its latest payment date and method.
  test("an invoice paid in instalments is one row with its total, its latest payment date and method, and opens its invoice", async ({
    signedIn: page,
  }, testInfo) => {
    const tag = tagFor(testInfo);
    const customer = await seedCustomer(page, tag, false);
    const inv = await seedInvoice(page, customer.id, { label: `${tag} instalments`, cents: 10_000 });
    await recordOffline(page, inv.id, 4_000);
    await recordOffline(page, inv.id, 6_000);

    const ledger = await paymentsFor(page, customer.id);
    expect(ledger.length).toBe(2);
    const first = ledger.find((p) => p.amount_cents === 4_000)!;
    const second = ledger.find((p) => p.amount_cents === 6_000)!;
    const firstAt = new Date(Date.now() - 2 * 86_400_000);
    const secondAt = new Date(Date.now() - 86_400_000);
    for (const [row, at] of [
      [first, firstAt],
      [second, secondAt],
    ] as const) {
      const res = await restWrite(page, "PATCH", `payments?id=eq.${row.id}`, { received_at: at.toISOString() });
      expect(res.status, `could not date a payment: ${res.text.slice(0, 200)}`).toBeLessThan(300);
    }

    await guardOutbound(page);
    await interceptManageInvoices(page);
    await page.goto("/payments");
    await expect(vis(page.getByRole("heading", { name: "All payments" })).first()).toBeVisible({ timeout: 30_000 });
    await vis(page.getByPlaceholder("Search payments...")).first().fill(customer.name);

    const rows = page.locator("tbody tr").filter({ hasText: customer.name });
    await expect(rows.first(), "the paid invoice does not appear on the Payments tab").toBeVisible({ timeout: 45_000 });

    await expect(rows, "one invoice is listed once on the Payments tab").toHaveCount(1);
    const text = (await rows.allTextContents()).join(" | ");
    expect(text, "the row does not show the date of the latest payment").toContain(shortDate(secondAt));
    expect(text, "the row does not show the total paid on the invoice").toContain("$100.00");
    expect(text, "the ledger does not say how the money came in").toContain("Check");

    await rows.first().click();
    await page.waitForURL(new RegExp(`/invoices/${inv.id}(\\?|$)`), { timeout: 15_000 });
  });

  // IP-48: the Status filter compared invoices to statuses they never have, so
  // a part-paid invoice was reachable only under All.
  test("the Status filter lists a part-paid invoice under Partial payment and not under Succeeded", async ({
    signedIn: page,
  }, testInfo) => {
    const tag = tagFor(testInfo);
    const customer = await seedCustomer(page, tag, false);
    const inv = await seedInvoice(page, customer.id, { label: `${tag} part paid`, cents: 10_000 });
    await recordOffline(page, inv.id, 4_000);
    expect(await readInvoice(page, inv.id)).toMatchObject({ amount_paid: 4_000, status: "partial" });

    await guardOutbound(page);
    await interceptManageInvoices(page);
    await page.goto("/payments");
    await expect(vis(page.getByRole("heading", { name: "All payments" })).first()).toBeVisible({ timeout: 30_000 });
    await vis(page.getByPlaceholder("Search payments...")).first().fill(customer.name);
    const rows = page.locator("tbody tr").filter({ hasText: customer.name });
    await expect(rows.first(), "the part-paid invoice does not appear on the Payments tab").toBeVisible({ timeout: 45_000 });

    const chooseStatus = async (label: string) => {
      await vis(page.getByRole("button", { name: /^Status/ })).first().click();
      await page.getByRole("button", { name: label, exact: true }).click();
    };
    await chooseStatus("Partial payment");
    await expect(rows, "a part-paid invoice is not listed under Partial payment").toHaveCount(1);
    await chooseStatus("Succeeded");
    await expect(rows, "a part-paid invoice is listed under Succeeded").toHaveCount(0);
    await chooseStatus("Partially refunded");
    await expect(rows, "a part-paid invoice is listed under Partially refunded").toHaveCount(0);
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 6. The homeowner's invoices in the portal (desktop and phone)
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("portal: the homeowner's invoice list and invoice page", () => {
  // `page`, not `signedIn`: a describe-level skip runs as a beforeEach, so
  // asking for signedIn here would sign in once per SKIPPED test. When the
  // test did run, `page` is the very page signedIn logged in.
  test.afterEach(async ({ page }) => {
    await drain(page);
  });

  test("the list groups invoices by what is actually owed and shows each card's balance", async ({
    signedIn: page,
  }, testInfo) => {
    const tag = tagFor(testInfo);
    const customer = await seedCustomer(page, tag, true);
    const token = await seedPortalToken(page, customer.id);

    const sent = await seedInvoice(page, customer.id, { label: `${tag} sent`, cents: 12_000 });
    const partial = await seedInvoice(page, customer.id, { label: `${tag} part paid`, cents: 10_000 });
    await recordOffline(page, partial.id, 4_000);
    const refunded = await seedInvoice(page, customer.id, { label: `${tag} refunded`, cents: 9_000 });
    await recordOffline(page, refunded.id, 9_000);
    const back = await invokeFunction(page, "manage-invoices", {
      action: "record_manual_refund",
      invoice_id: refunded.id,
      amount_cents: 9_000,
      note: `${tag} full refund`,
    });
    expect(back.status, back.body.slice(0, 300)).toBe(200);
    const writtenOff = await seedInvoice(page, customer.id, { label: `${tag} written off`, cents: 7_000 });
    await invoiceAction(page, "write_off", writtenOff.id);
    const voided = await seedInvoice(page, customer.id, { label: `${tag} voided`, cents: 6_000 });
    await invoiceAction(page, "void", voided.id);
    const draft = await seedInvoice(page, customer.id, { label: `${tag} draft`, cents: 5_000, status: "draft" });

    expect(await readInvoice(page, refunded.id), "the refunded fixture").toMatchObject({ amount_paid: 0, status: "refunded" });
    expect(await readInvoice(page, writtenOff.id), "the written-off fixture").toMatchObject({ status: "bad_debt" });

    const outbound = await guardOutbound(page);
    const portal = await interceptClientPortal(page);
    await page.goto(`/portal/${token}`);
    await expect(vis(page.getByRole("heading", { name: "Your invoices" })).first()).toBeVisible({ timeout: 30_000 });

    const open = portalSection(page, "Open");
    const pastDue = portalSection(page, "Past due");
    await expect(open.getByText(sent.description!, { exact: true }), "a sent invoice is not under Open").toBeVisible({ timeout: 20_000 });
    await expect(open.getByText(partial.description!, { exact: true }), "a part-paid invoice is not under Open").toBeVisible();

    const partialCard = open.getByRole("button").filter({ hasText: partial.description! });
    await expect
      .soft(partialCard, "the part-paid card shows its original total, not the $60.00 still owed")
      .toContainText("$60.00");

    for (const [inv, what] of [
      [refunded, "a fully REFUNDED invoice"],
      [writtenOff, "an invoice WRITTEN OFF as bad debt"],
    ] as const) {
      const owed =
        (await open.getByText(inv.description!, { exact: true }).count()) +
        (await pastDue.getByText(inv.description!, { exact: true }).count());
      expect.soft(owed, `${what} is shown to the homeowner as money they owe`).toBe(0);
    }
    for (const [inv, what] of [
      [voided, "a VOIDED invoice"],
      [draft, "a DRAFT invoice"],
    ] as const) {
      await expect.soft(page.getByText(inv.description!, { exact: true }), `the homeowner can see ${what}`).toHaveCount(0);
    }

    expect(callsOf(portal, "create_payment_intent"), "the list itself asked for a payment intent").toEqual([]);
    expect(outbound.stripeLeaks).toEqual([]);
  });

  test("a void or draft invoice opened by its link is not payable", async ({ signedIn: page }, testInfo) => {
    const tag = tagFor(testInfo);
    const customer = await seedCustomer(page, tag, true);
    const token = await seedPortalToken(page, customer.id);
    const sent = await seedInvoice(page, customer.id, { label: `${tag} sent`, cents: 4_000 });
    const voided = await seedInvoice(page, customer.id, { label: `${tag} voided`, cents: 6_000 });
    await invoiceAction(page, "void", voided.id);
    const draft = await seedInvoice(page, customer.id, { label: `${tag} draft`, cents: 5_000, status: "draft" });

    const outbound = await guardOutbound(page);
    const portal = await interceptClientPortal(page);

    // Positive control: a sent invoice with a balance does get a pay form, so
    // the absences below mean something.
    await openPortalInvoice(page, token, sent);
    await expect(bankOption(page).first(), "no pay form even for a sent invoice").toBeVisible({ timeout: 20_000 });
    await expect.poll(() => intentsFor(portal, sent.id).length, { timeout: 15_000 }).toBeGreaterThan(0);

    for (const [inv, what] of [
      [voided, "a VOIDED invoice"],
      [draft, "a DRAFT invoice"],
    ] as const) {
      const shown = page
        .waitForResponse(
          (r) => r.url().includes("/functions/v1/client-portal") && (r.request().postData() ?? "").includes(inv.id),
          { timeout: 30_000 },
        )
        .catch(() => null);
      await page.goto(`/portal/${token}?invoice=${inv.id}`);
      await shown;
      await page.waitForTimeout(2_500);
      expect.soft(intentsFor(portal, inv.id).length, `opening ${what} by link asked Stripe for a payment intent`).toBe(0);
      await expect.soft(bankOption(page), `${what} is offered a pay form`).toHaveCount(0);
      await expect.soft(cardOption(page), `${what} is offered a pay form`).toHaveCount(0);
    }
    expect(outbound.stripeLeaks).toEqual([]);
  });

  test("the homeowner never sees office notes, Download PDF prints, and the navigation fits the device", async ({
    signedIn: page,
  }, testInfo) => {
    test.fail(
      true,
      "Known bug T-payments-and-invoice-portal-33, T-payments-and-invoice-portal-34: the portal shows the homeowner the invoice notes the office form labels internal",
    );
    const tag = tagFor(testInfo);
    const customer = await seedCustomer(page, tag, true);
    const token = await seedPortalToken(page, customer.id);
    // invoices.notes is the customer's message and is shown on purpose; the
    // office's own notes live in invoices.internal_notes (IP-14).
    const message = `${tag} customer message: thanks for your business`;
    const internal = `${tag} INTERNAL: gate code 4411, dog bites`;
    const inv = await seedInvoice(page, customer.id, {
      label: `${tag} sent`,
      cents: 4_500,
      notes: message,
      extra: { internal_notes: internal },
    });

    const outbound = await guardOutbound(page);
    await interceptClientPortal(page);
    await page.addInitScript(() => {
      const w = window as unknown as { __e2ePrints: number };
      w.__e2ePrints = 0;
      window.print = () => {
        w.__e2ePrints += 1;
      };
    });

    const answered = page
      .waitForResponse(
        (r) =>
          r.url().includes("/functions/v1/client-portal") &&
          (r.request().postData() ?? "").includes("get_invoice") &&
          (r.request().postData() ?? "").includes(inv.id),
        { timeout: 30_000 },
      )
      .catch(() => null);
    await openPortalInvoice(page, token, inv);
    await expect(vis(page.getByText(`${tag} sent service`)).first(), "the line item is missing").toBeVisible();
    await expect(vis(page.getByText(message)).first(), "control: the customer's message is not shown").toBeVisible();
    await expect.soft(page.getByText(internal), "the office's internal invoice notes are shown to the homeowner").toHaveCount(0);
    const getInvoice = await answered;
    expect(getInvoice, "the portal never asked for the invoice").not.toBeNull();
    const wire = (await getInvoice!.text().catch(() => "")) ?? "";
    expect(wire, "get_invoice answered nothing readable").toContain(inv.id);
    expect.soft(wire.includes(internal), "get_invoice sent the office's internal notes to the homeowner's browser").toBe(false);

    await vis(page.getByRole("button", { name: /Download PDF/ })).first().click();
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __e2ePrints: number }).__e2ePrints), {
        message: "Download PDF did not open the print dialog",
      })
      .toBe(1);

    const tabs = ["Requests", "Quotes", "Appointments", "Invoices", "Wallet", "Contact Us"];
    if (isPhone(page)) {
      // A fixed bar of chips that scrolls sideways rather than wrapping.
      const wallet = vis(page.getByRole("button", { name: "Wallet", exact: true })).first();
      await expect(wallet).toBeVisible();
      const strip = await wallet.evaluate((el) => {
        const row = el.parentElement!;
        let fixed = false;
        for (let n: HTMLElement | null = row; n; n = n.parentElement) {
          if (getComputedStyle(n).position === "fixed") fixed = true;
        }
        return { overflowX: getComputedStyle(row).overflowX, fixed, top: row.getBoundingClientRect().top };
      });
      expect(strip.fixed, "the phone tab chips are not in a fixed top bar").toBe(true);
      expect(["auto", "scroll"], "the phone tab chips cannot scroll sideways").toContain(strip.overflowX);
      expect(strip.top, "the phone tab chips are not at the top of the screen").toBeLessThan(120);
      for (const t of tabs) await expect(vis(page.getByRole("button", { name: t, exact: true })).first()).toBeAttached();
      // The office is signed in on this very browser, so only the portal's own
      // exclusion keeps the staff create menu off a homeowner's screen.
      await expect(vis(page.getByRole("button", { name: "Create new" })), "the office create menu shows on the homeowner portal").toHaveCount(0);
    } else {
      for (const t of tabs) {
        await expect(vis(page.getByRole("button", { name: t, exact: true })).first(), `the sidebar has no "${t}"`).toBeVisible();
      }
    }
    expect(outbound.stripeLeaks).toEqual([]);
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 7. The homeowner paying in the portal, intercepted
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("portal: paying an invoice, intercepted", () => {
  test.skip(({ isMobile }) => isMobile, "desktop portal flow in the coverage plan");

  // `page`, not `signedIn`: a describe-level skip runs as a beforeEach, so
  // asking for signedIn here would sign in once per SKIPPED test. When the
  // test did run, `page` is the very page signedIn logged in.
  test.afterEach(async ({ page }) => {
    await drain(page);
  });

  const refused = (): Reply => ({ status: 409, json: { error: "Payments are paused in this test run", code: "e2e_blocked" } });

  test("switching Card off on the invoice form saves it, and the portal then offers no card", async ({
    signedIn: page,
  }, testInfo) => {
    const tag = tagFor(testInfo);
    const customer = await seedCustomer(page, tag, true);
    const inv = await seedInvoice(page, customer.id, {
      label: `${tag} bank only`,
      cents: 15_000,
      status: "draft",
      // Explicit: the column has no default on every schema generation.
      extra: { accept_card: true, accept_ach: true },
    });

    await guardOutbound(page);
    const mi = await interceptManageInvoices(page, {
      // A draft with no stripe_invoice_id: update is database-only.
      update: () => "fallback",
    });
    await page.goto(`/invoices/new?edit=${inv.id}`);
    await expect(vis(page.getByText(`Invoice #${inv.invoice_number ?? ""}`)).first()).toBeVisible({ timeout: 30_000 });
    // The edit form copies the row into state in an effect; wait for it, or
    // the toggle below is overwritten by the load.
    await expect
      .poll(() => page.locator("input").evaluateAll((els, v) => els.some((e) => (e as HTMLInputElement).value === v), inv.description))
      .toBe(true);

    const cardSwitch = vis(page.getByText("Accept card payments", { exact: true }))
      .first()
      .locator('xpath=following-sibling::button[@role="switch"][1]');
    const achSwitch = vis(page.getByText("Accept bank payments (ACH)", { exact: true }))
      .first()
      .locator('xpath=following-sibling::button[@role="switch"][1]');
    await expect(cardSwitch).toHaveAttribute("aria-checked", "true");
    await expect(achSwitch).toHaveAttribute("aria-checked", "true");
    await cardSwitch.click();
    await expect(cardSwitch).toHaveAttribute("aria-checked", "false");

    await vis(page.getByRole("button", { name: "Save Invoice", exact: true })).first().click();
    await expect.poll(() => callsOf(mi, "update").length, { timeout: 15_000 }).toBe(1);
    expect(callsOf(mi, "update")[0].body).toMatchObject({ invoice_id: inv.id, accept_card: false, accept_ach: true });
    await page.waitForURL(new RegExp(`/invoices/${inv.id}(\\?|$)`), { timeout: 30_000 });
    expect(await readInvoice(page, inv.id), "the toggles were not saved").toMatchObject({
      accept_card: false,
      accept_ach: true,
      amount_due: 15_000,
      status: "draft",
    });

    await invoiceAction(page, "finalize", inv.id);
    const token = await seedPortalToken(page, customer.id);
    const portal = await interceptClientPortal(page, { handlers: { create_payment_intent: refused, confirm_payment: refused } });

    await openPortalInvoice(page, token, inv);
    await expect(bankOption(page).first(), "bank payment should still be offered").toBeVisible({ timeout: 20_000 });
    await expect.soft(cardOption(page), "the portal offers Card on an invoice with card payments switched off").toHaveCount(0);
    if ((await cardOption(page).count()) > 0) {
      await cardOption(page).first().click();
      await page.waitForTimeout(2_000);
    }
    expect
      .soft(
        intentsFor(portal, inv.id).filter((c) => c.body.payment_method_type === "card").map((c) => c.body),
        "a CARD payment intent was requested for an invoice that does not accept cards",
      )
      .toEqual([]);
  });

  test("an invoice with bank payments switched off offers only Card and asks for a card intent", async ({
    signedIn: page,
  }, testInfo) => {
    const tag = tagFor(testInfo);
    const customer = await seedCustomer(page, tag, true);
    const token = await seedPortalToken(page, customer.id);
    const inv = await seedInvoice(page, customer.id, {
      label: `${tag} card only`,
      cents: 6_000,
      extra: { accept_card: true, accept_ach: false },
    });

    const outbound = await guardOutbound(page);
    const portal = await interceptClientPortal(page, { handlers: { create_payment_intent: refused, confirm_payment: refused } });

    await openPortalInvoice(page, token, inv);
    await expect(cardOption(page).first(), "card payment should still be offered").toBeVisible({ timeout: 20_000 });
    await expect.soft(bankOption(page), "the portal offers Bank on an invoice with bank payments switched off").toHaveCount(0);
    await expect.poll(() => intentsFor(portal, inv.id).length, { timeout: 15_000 }).toBeGreaterThan(0);
    expect(intentsFor(portal, inv.id)[0].body, "the first intent is not for the only accepted method").toMatchObject({
      payment_method_type: "card",
    });
    expect
      .soft(
        intentsFor(portal, inv.id).filter((c) => c.body.payment_method_type === "us_bank_account").map((c) => c.body),
        "a BANK payment intent was requested for an invoice that does not accept bank payments",
      )
      .toEqual([]);
    expect(outbound.stripeLeaks).toEqual([]);
  });

  test("a paid invoice asks for no payment intent, while an open one asks for a bank intent by default", async ({
    signedIn: page,
  }, testInfo) => {
    const tag = tagFor(testInfo);
    const customer = await seedCustomer(page, tag, true);
    const token = await seedPortalToken(page, customer.id);
    const paid = await seedInvoice(page, customer.id, { label: `${tag} paid`, cents: 3_000 });
    await recordOffline(page, paid.id, 3_000);
    const open = await seedInvoice(page, customer.id, { label: `${tag} open`, cents: 5_000 });

    const outbound = await guardOutbound(page);
    const portal = await interceptClientPortal(page, { handlers: { create_payment_intent: refused, confirm_payment: refused } });

    await openPortalInvoice(page, token, paid);
    await expect(vis(page.getByText("This invoice has been paid. Thank you!")).first()).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(2_500);
    expect.soft(intentsFor(portal, paid.id).length, "opening a PAID invoice asked Stripe for a payment intent").toBe(0);

    await openPortalInvoice(page, token, open);
    await expect(bankOption(page).first()).toBeVisible({ timeout: 20_000 });
    await expect.poll(() => intentsFor(portal, open.id).length, { timeout: 15_000 }).toBeGreaterThan(0);
    expect(intentsFor(portal, open.id)[0].body, "the first intent is not for the default bank method").toMatchObject({
      payment_method_type: "us_bank_account",
      save_method: false,
    });
    // How many intents a method switch may create is a design question and is
    // not asserted.
    expect(outbound.stripeLeaks).toEqual([]);
  });

  test("choosing to save the payment method after the form is ready reaches the server", async ({
    signedIn: page,
  }, testInfo) => {
    const tag = tagFor(testInfo);
    const customer = await seedCustomer(page, tag, true);
    const token = await seedPortalToken(page, customer.id);
    const inv = await seedInvoice(page, customer.id, { label: `${tag} open`, cents: 5_000 });

    const outbound = await guardOutbound(page, { confirmStatus: "processing" });
    const portal = await interceptClientPortal(page, {
      handlers: {
        create_payment_intent: (body) => ({
          status: 200,
          json: {
            client_secret: `pi_e2e_${RUN}_secret_stub`,
            payment_intent_id: `pi_e2e_${RUN}`,
            base_amount_cents: 5_000,
            surcharge_cents: 0,
            surcharge_pct: 0,
            total_amount_cents: 5_000,
            echo_method: body.payment_method_type,
          },
        }),
        confirm_payment: refused,
      },
    });

    const inFlight = trackPortalInFlight(page);
    await openPortalInvoice(page, token, inv);
    const saveLabel = vis(page.getByText("Save payment method for future services")).first();
    await expect(saveLabel, "the pay form never rendered").toBeVisible({ timeout: 20_000 });
    // Let every mount-time get_invoice answer land (and any intent it triggers
    // be requested) first, so a late one cannot pass for the toggle's effect.
    await portalSettled(portal, inFlight);
    const before = intentsFor(portal, inv.id);
    expect(before.length).toBeGreaterThan(0);
    expect(before.every((c) => c.body.save_method === false), "the intent asked to save the method before anyone chose to").toBe(true);
    const toggledAt = Date.now();

    const box = saveLabel.locator("xpath=ancestor-or-self::label[1]").getByRole("checkbox");
    await box.click();
    await expect(box).toHaveAttribute("aria-checked", "true");

    await expect
      .poll(
        () => portal.filter((c) => c.at >= toggledAt && c.body.save_method === true).length,
        {
          timeout: 6_000,
          message:
            "ticking 'Save payment method' after the form loaded sent nothing: the intent was already created without setup_future_usage, so the method is never saved",
        },
      )
      .toBeGreaterThan(0);
    expect(outbound.stripeLeaks).toEqual([]);
  });

  test("a bank payment that comes back processing tells the homeowner so and does not offer Pay again", async ({
    signedIn: page,
  }, testInfo) => {
    const tag = tagFor(testInfo);
    const customer = await seedCustomer(page, tag, true);
    const token = await seedPortalToken(page, customer.id);
    const inv = await seedInvoice(page, customer.id, { label: `${tag} open`, cents: 5_000 });

    const outbound = await guardOutbound(page, { confirmStatus: "processing" });
    const portal = await interceptClientPortal(page, {
      handlers: {
        create_payment_intent: () => ({
          status: 200,
          json: {
            client_secret: `pi_e2e_${RUN}_secret_stub`,
            payment_intent_id: `pi_e2e_${RUN}`,
            base_amount_cents: 5_000,
            surcharge_cents: 0,
            surcharge_pct: 0,
            total_amount_cents: 5_000,
          },
        }),
        confirm_payment: refused,
      },
    });

    await openPortalInvoice(page, token, inv);
    const pay = vis(page.getByRole("button", { name: /^Pay \$50\.00$/ }));
    await expect(pay.first(), "the pay form never rendered").toBeEnabled({ timeout: 20_000 });
    expect(intentsFor(portal, inv.id)[0]?.body.payment_method_type, "bank is not the default").toBe("us_bank_account");

    await pay.first().click();
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __e2eConfirmPayment?: number }).__e2eConfirmPayment ?? 0), {
        message: "Pay did not reach stripe.confirmPayment",
      })
      .toBe(1);

    await expect
      .soft(
        vis(page.getByText(/processing|pending|being processed|few (business )?days/i)).first(),
        "a bank payment in 'processing' shows the homeowner nothing",
      )
      .toBeVisible({ timeout: 6_000 });
    await page.waitForTimeout(1_000);
    const offeredAgain = (await pay.count()) > 0 && (await pay.first().isEnabled());
    expect.soft(offeredAgain, "Pay is offered again for a bank payment that is already processing").toBe(false);
    expect(outbound.stripeLeaks).toEqual([]);
  });

  test("a second tab whose form was cancelled because a bank payment is clearing explains it instead of failing", async ({
    signedIn: page,
  }, testInfo) => {
    const tag = tagFor(testInfo);
    const customer = await seedCustomer(page, tag, true);
    const token = await seedPortalToken(page, customer.id);
    const inv = await seedInvoice(page, customer.id, { label: `${tag} second tab`, cents: 5_000 });

    // This page stands in for the second tab. The first tab's bank payment went
    // to processing, and confirm_payment cancelled every other open portal intent
    // for the invoice, including the one this form holds, so Stripe.js refuses
    // to confirm it. Asked again, create_payment_intent answers that the whole
    // balance is clearing. The cancel itself happens inside client-portal against
    // Stripe and is pinned by invoice-payable.test.ts and its wiring test.
    const outbound = await guardOutbound(page, {
      confirmError: {
        code: "payment_intent_unexpected_state",
        message: "This PaymentIntent's payment_method could not be updated because it has a status of canceled.",
        paymentIntentStatus: "canceled",
      },
    });
    let cancelled = false;
    const portal = await interceptClientPortal(page, {
      handlers: {
        create_payment_intent: () =>
          cancelled
            ? {
                status: 409,
                json: {
                  error:
                    "A bank payment for this invoice is still processing. Bank payments can take a few business days to clear, and nothing more is due until it does.",
                  code: "invoice_payment_in_flight",
                  in_flight_cents: 5_000,
                },
              }
            : {
                status: 200,
                json: {
                  client_secret: `pi_e2e_${RUN}_secret_stub`,
                  payment_intent_id: `pi_e2e_${RUN}`,
                  base_amount_cents: 5_000,
                  surcharge_cents: 0,
                  surcharge_pct: 0,
                  total_amount_cents: 5_000,
                },
              },
        confirm_payment: refused,
      },
    });

    const inFlight = trackPortalInFlight(page);
    await openPortalInvoice(page, token, inv);
    const pay = vis(page.getByRole("button", { name: /^Pay \$50\.00$/ }));
    await expect(pay.first(), "the pay form never rendered").toBeEnabled({ timeout: 20_000 });
    await portalSettled(portal, inFlight);
    const intentsBefore = intentsFor(portal, inv.id).length;
    const readsBefore = portal.filter((c) => c.action === "get_invoice").length;

    cancelled = true;
    await pay.first().click();
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __e2eConfirmPayment?: number }).__e2eConfirmPayment ?? 0), {
        message: "Pay did not reach stripe.confirmPayment",
      })
      .toBe(1);

    await expect
      .soft(
        vis(page.locator("aside").getByText(/still processing/i)).first(),
        "a form cancelled because a bank payment is clearing does not say so",
      )
      .toBeVisible({ timeout: 15_000 });
    expect.soft(portal.filter((c) => c.action === "get_invoice").length, "the invoice was not read again").toBeGreaterThan(readsBefore);
    expect.soft(intentsFor(portal, inv.id).length, "no new intent was asked for after the cancelled one").toBeGreaterThan(intentsBefore);
    await page.waitForTimeout(1_500);
    await expect.soft(vis(page.getByText("Payment failed", { exact: true })), "a cancelled form is reported as a failed payment").toHaveCount(0);
    await expect.soft(vis(page.getByRole("button", { name: /^Pay \$/ })), "Pay is offered again while a payment is clearing").toHaveCount(0);
    expect(callsOf(portal, "confirm_payment"), "a refused confirm was reported to the server").toEqual([]);
    expect(outbound.stripeLeaks).toEqual([]);
  });

  test("reopening an invoice whose bank payment is still clearing explains it instead of an error", async ({
    signedIn: page,
  }, testInfo) => {
    const tag = tagFor(testInfo);
    const customer = await seedCustomer(page, tag, true);
    const token = await seedPortalToken(page, customer.id);
    const inv = await seedInvoice(page, customer.id, { label: `${tag} clearing`, cents: 5_000 });

    const outbound = await guardOutbound(page);
    // What create_payment_intent answers while a processing intent covers the
    // whole balance. The Stripe list behind it cannot be driven from here.
    const portal = await interceptClientPortal(page, {
      handlers: {
        create_payment_intent: () => ({
          status: 409,
          json: {
            error:
              "A bank payment for this invoice is still processing. Bank payments can take a few business days to clear, and nothing more is due until it does.",
            code: "invoice_payment_in_flight",
            in_flight_cents: 5_000,
          },
        }),
        confirm_payment: refused,
      },
    });

    await openPortalInvoice(page, token, inv);
    await expect.poll(() => intentsFor(portal, inv.id).length, { timeout: 15_000 }).toBeGreaterThan(0);
    // In the invoice's own pay panel, not a toast: the old page put the same
    // server text in an "Error" toast and left the panel spinning.
    await expect
      .soft(
        vis(page.locator("aside").getByText(/still processing/i)).first(),
        "an invoice whose bank payment is clearing does not say so",
      )
      .toBeVisible({ timeout: 10_000 });
    await page.waitForTimeout(1_500);
    await expect.soft(vis(page.getByRole("button", { name: /^Pay \$/ })), "Pay is offered while a payment is clearing").toHaveCount(0);
    await expect
      .soft(vis(page.getByText("Preparing secure payment…")), "the page spins for ever on a payment that is clearing")
      .toHaveCount(0);
    await expect.soft(vis(page.getByText("Error", { exact: true })), "a clearing payment is reported as an error").toHaveCount(0);
    expect(outbound.stripeLeaks).toEqual([]);
  });

  test("a company that cannot take bank payments is offered the invoice by card instead of an error", async ({
    signedIn: page,
  }, testInfo) => {
    const tag = tagFor(testInfo);
    const customer = await seedCustomer(page, tag, true);
    const token = await seedPortalToken(page, customer.id);
    const inv = await seedInvoice(page, customer.id, { label: `${tag} bank refused`, cents: 5_000 });

    const outbound = await guardOutbound(page);
    // The card answer carries a 3% fee so the Pay button proves it is the card
    // intent's total on screen.
    const portal = await interceptClientPortal(page, {
      handlers: {
        create_payment_intent: (body) =>
          body.payment_method_type === "us_bank_account"
            ? bankUnavailable()
            : {
                status: 200,
                json: {
                  client_secret: `pi_e2e_${RUN}_card_secret_stub`,
                  payment_intent_id: `pi_e2e_${RUN}_card`,
                  base_amount_cents: 5_000,
                  surcharge_cents: 150,
                  surcharge_pct: 3,
                  total_amount_cents: 5_150,
                },
              },
        confirm_payment: refused,
      },
    });

    await openPortalInvoice(page, token, inv);
    await expect
      .poll(() => intentsFor(portal, inv.id).filter((c) => c.body.payment_method_type === "card").length, {
        timeout: 20_000,
        message: "a refused bank intent was not followed by a card intent, so the panel spins for ever",
      })
      .toBeGreaterThan(0);
    await expect(vis(page.getByRole("button", { name: /^Pay \$51\.50$/ })).first(), "the card pay form never rendered").toBeVisible({
      timeout: 20_000,
    });
    await expect(bankOption(page), "Bank is still offered after Stripe refused it").toHaveCount(0);
    await expect(vis(page.getByText(/Bank payments aren't available online for/)).first()).toBeVisible();
    await expect(vis(page.getByText("Preparing secure payment…"))).toHaveCount(0);
    await expect(vis(page.getByText("Error", { exact: true })), "a refused bank method is reported as an error").toHaveCount(0);
    expect(outbound.stripeLeaks).toEqual([]);
  });

  test("a bank payment waiting on microdeposit verification says so and posts no confirm", async ({
    signedIn: page,
  }, testInfo) => {
    const tag = tagFor(testInfo);
    const customer = await seedCustomer(page, tag, true);
    const token = await seedPortalToken(page, customer.id);
    const inv = await seedInvoice(page, customer.id, { label: `${tag} microdeposits`, cents: 5_000 });

    const outbound = await guardOutbound(page, { confirmStatus: "requires_action", confirmNextAction: MICRODEPOSIT_NEXT_ACTION });
    const portal = await interceptClientPortal(page, {
      handlers: {
        create_payment_intent: () => ({
          status: 200,
          json: {
            client_secret: `pi_e2e_${RUN}_secret_stub`,
            payment_intent_id: `pi_e2e_${RUN}`,
            base_amount_cents: 5_000,
            surcharge_cents: 0,
            surcharge_pct: 0,
            total_amount_cents: 5_000,
          },
        }),
        confirm_payment: refused,
      },
    });

    await openPortalInvoice(page, token, inv);
    const pay = vis(page.getByRole("button", { name: /^Pay \$50\.00$/ }));
    await expect(pay.first(), "the pay form never rendered").toBeEnabled({ timeout: 20_000 });
    await pay.first().click();
    await expect.poll(() => confirmPaymentCount(page), { message: "Pay did not reach stripe.confirmPayment" }).toBe(1);

    await expect(
      vis(page.getByText(/This bank payment hasn't gone through yet/)).first(),
      "a bank payment waiting on microdeposits shows the homeowner nothing",
    ).toBeVisible({ timeout: 6_000 });
    await expect(vis(page.getByRole("link", { name: "Verify your bank account" })).first()).toHaveAttribute("href", MICRODEPOSIT_URL);
    await page.waitForTimeout(1_500);
    expect(callsOf(portal, "confirm_payment"), "a payment that moved no money was confirmed to the server").toEqual([]);
    await expect(pay, "Pay is offered again for a payment waiting on verification").toHaveCount(0);
    await expect(bankOption(page)).toHaveCount(0);
    await expect(cardOption(page), "Card is offered beside a bank payment that will still go through").toHaveCount(0);
    expect(outbound.stripeLeaks).toEqual([]);
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 7b. The homeowner paying a quote deposit, intercepted
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("portal: paying a quote deposit, intercepted", () => {
  test.skip(({ isMobile }) => isMobile, "desktop portal flow in the coverage plan");

  test.afterEach(async ({ page }) => {
    await drain(page);
  });

  /**
   * A sent quote with a 25% deposit of $400.00, so $100.00 is due. Only get_quote
   * reaches the real function; it reads this row and the tenant's deposit ledger.
   */
  async function seedDepositQuote(page: Page, customerId: string, subject: string): Promise<string> {
    const seeded = await restWrite(page, "POST", "quotes?select=id", {
      customer_id: customerId,
      subject,
      status: "sent",
      sent_at: new Date().toISOString(),
      amount_total: 40_000,
      deposit_mode: "deposit",
      deposit_type: "percent",
      deposit_value: 25,
    });
    expect(seeded.status, `could not seed a quote: ${seeded.status} ${seeded.text.slice(0, 300)}`).toBeLessThan(300);
    return (seeded.json as Array<{ id: string }>)[0].id;
  }

  // What create_deposit_payment_intent answers at a 3% card surcharge. The
  // tenant's own rate cannot be set from here, so the figures are the server's
  // shape with a fee in it.
  const depositIntentReply = (body: JsonObject): Reply => {
    const card = body.payment_method_type === "card";
    return {
      status: 200,
      json: {
        client_secret: `pi_e2e_${RUN}_${card ? "card" : "bank"}_secret_stub`,
        payment_intent_id: `pi_e2e_${RUN}_${card ? "card" : "bank"}`,
        amount: 10_000,
        base_amount_cents: 10_000,
        surcharge_cents: card ? 300 : 0,
        surcharge_pct: 3,
        total_amount_cents: card ? 10_300 : 10_000,
      },
    };
  };

  const depositConfirmRefused = (): Reply => ({ status: 409, json: { error: "Payments are paused in this test run", code: "e2e_blocked" } });

  async function openPortalQuote(page: Page, token: string, quoteId: string, subject: string): Promise<void> {
    await page.goto(`/portal/${token}?quote=${quoteId}`);
    await expect(vis(page.getByRole("heading", { name: subject, exact: true })).first()).toBeVisible({ timeout: 30_000 });
  }

  test("a deposit asks for a bank intent by default, and choosing Card shows and charges the card fee", async ({
    signedIn: page,
  }, testInfo) => {
    const tag = tagFor(testInfo);
    const customer = await seedCustomer(page, tag, true);
    const token = await seedPortalToken(page, customer.id);
    const subject = `${tag} Deposit quote`;
    const quoteId = await seedDepositQuote(page, customer.id, subject);

    const outbound = await guardOutbound(page);
    const portal = await interceptClientPortal(page, {
      handlers: {
        get_quote: () => "fallback",
        create_deposit_payment_intent: depositIntentReply,
        confirm_deposit_payment: depositConfirmRefused,
      },
    });
    const depositIntents = () => callsOf(portal, "create_deposit_payment_intent").filter((c) => c.body.quote_id === quoteId);

    await openPortalQuote(page, token, quoteId, subject);
    await expect.poll(() => depositIntents().length, { timeout: 15_000 }).toBeGreaterThan(0);
    expect(depositIntents()[0].body, "the deposit intent was asked for with no method, so the server charged a card").toMatchObject({
      payment_method_type: "us_bank_account",
      save_method: false,
    });
    await expect(vis(page.getByRole("button", { name: /^Pay \$100\.00$/ })).first(), "the bank pay form never rendered").toBeVisible({
      timeout: 20_000,
    });

    await cardOption(page).first().click();
    await expect.poll(() => depositIntents().filter((c) => c.body.payment_method_type === "card").length, { timeout: 15_000 }).toBeGreaterThan(0);
    await expect(
      vis(page.getByRole("button", { name: /^Pay \$103\.00$/ })).first(),
      "the card pay form does not say it charges the card fee",
    ).toBeVisible({ timeout: 20_000 });
    await expect(vis(page.getByText("3% Card Fee", { exact: true })).first()).toBeVisible();
    expect(outbound.stripeLeaks).toEqual([]);
  });

  test("a company that cannot take bank payments is offered the deposit by card instead of an error", async ({
    signedIn: page,
  }, testInfo) => {
    const tag = tagFor(testInfo);
    const customer = await seedCustomer(page, tag, true);
    const token = await seedPortalToken(page, customer.id);
    const subject = `${tag} Deposit quote, bank refused`;
    const quoteId = await seedDepositQuote(page, customer.id, subject);

    const outbound = await guardOutbound(page);
    const portal = await interceptClientPortal(page, {
      handlers: {
        get_quote: () => "fallback",
        create_deposit_payment_intent: (body) =>
          body.payment_method_type === "us_bank_account" ? bankUnavailable() : depositIntentReply(body),
        confirm_deposit_payment: depositConfirmRefused,
      },
    });
    const depositIntents = () => callsOf(portal, "create_deposit_payment_intent").filter((c) => c.body.quote_id === quoteId);

    await openPortalQuote(page, token, quoteId, subject);
    await expect
      .poll(() => depositIntents().filter((c) => c.body.payment_method_type === "card").length, {
        timeout: 20_000,
        message: "a refused bank intent was not followed by a card intent, so the deposit panel spins for ever",
      })
      .toBeGreaterThan(0);
    await expect(vis(page.getByRole("button", { name: /^Pay \$103\.00$/ })).first(), "the card pay form never rendered").toBeVisible({
      timeout: 20_000,
    });
    await expect(bankOption(page), "Bank is still offered after Stripe refused it").toHaveCount(0);
    await expect(vis(page.getByText(/Bank payments aren't available online for/)).first()).toBeVisible();
    await expect(vis(page.getByText("Preparing secure payment…"))).toHaveCount(0);
    await expect(vis(page.getByText("Error", { exact: true })), "a refused bank method is reported as an error").toHaveCount(0);
    expect(outbound.stripeLeaks).toEqual([]);
  });

  // Bank is the deposit default, and nothing cancels a deposit form. A bank
  // payment held for microdeposits that the page ignored left Pay and Card on
  // screen, and paying by card then would take the deposit twice once the bank
  // account was verified (QT-11).
  test("a bank deposit waiting on microdeposit verification says so and posts no confirm", async ({
    signedIn: page,
  }, testInfo) => {
    const tag = tagFor(testInfo);
    const customer = await seedCustomer(page, tag, true);
    const token = await seedPortalToken(page, customer.id);
    const subject = `${tag} Deposit quote, microdeposits`;
    const quoteId = await seedDepositQuote(page, customer.id, subject);

    const outbound = await guardOutbound(page, { confirmStatus: "requires_action", confirmNextAction: MICRODEPOSIT_NEXT_ACTION });
    const portal = await interceptClientPortal(page, {
      handlers: {
        get_quote: () => "fallback",
        create_deposit_payment_intent: depositIntentReply,
        confirm_deposit_payment: depositConfirmRefused,
      },
    });

    await openPortalQuote(page, token, quoteId, subject);
    const pay = vis(page.getByRole("button", { name: /^Pay \$100\.00$/ }));
    await expect(pay.first(), "the bank pay form never rendered").toBeEnabled({ timeout: 20_000 });
    await pay.first().click();
    await expect.poll(() => confirmPaymentCount(page), { message: "Pay did not reach stripe.confirmPayment" }).toBe(1);

    await expect(
      vis(page.getByText(/This bank payment hasn't gone through yet/)).first(),
      "a bank deposit waiting on microdeposits shows the homeowner nothing",
    ).toBeVisible({ timeout: 6_000 });
    await expect(vis(page.getByRole("link", { name: "Verify your bank account" })).first()).toHaveAttribute("href", MICRODEPOSIT_URL);
    await page.waitForTimeout(1_500);
    expect(callsOf(portal, "confirm_deposit_payment"), "a payment that moved no money was confirmed to the server").toEqual([]);
    await expect(pay, "Pay is offered again for a deposit waiting on verification").toHaveCount(0);
    await expect(bankOption(page)).toHaveCount(0);
    await expect(cardOption(page), "Card is offered beside a bank deposit that will still go through").toHaveCount(0);
    expect(outbound.stripeLeaks).toEqual([]);
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 8. The homeowner's wallet, intercepted
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("portal: the wallet, intercepted", () => {
  test.skip(({ isMobile }) => isMobile, "desktop portal flow in the coverage plan");

  // `page`, not `signedIn`: a describe-level skip runs as a beforeEach, so
  // asking for signedIn here would sign in once per SKIPPED test. When the
  // test did run, `page` is the very page signedIn logged in.
  test.afterEach(async ({ page }) => {
    await drain(page);
  });

  async function openWallet(page: Page, token: string): Promise<void> {
    await page.goto(`/portal/${token}`);
    await expect(vis(page.getByRole("heading", { name: "Your invoices" })).first()).toBeVisible({ timeout: 30_000 });
    await vis(page.getByRole("button", { name: "Wallet", exact: true })).first().click();
    await expect(vis(page.getByRole("heading", { name: "Your payment methods" })).first()).toBeVisible();
  }

  const setupRefused = (): Reply => ({ status: 409, json: { error: "Adding a method is switched off in this test run", code: "e2e_blocked" } });

  test("a wallet that fails to load says so instead of looking empty", async ({ signedIn: page }, testInfo) => {
    const tag = tagFor(testInfo);
    const customer = await seedCustomer(page, tag, true);
    const token = await seedPortalToken(page, customer.id);

    const outbound = await guardOutbound(page);
    const portal = await interceptClientPortal(page, {
      handlers: {
        wallet: () => ({ status: 500, json: { error: "Could not load your saved payment methods; please try again" } }),
        create_setup_intent: setupRefused,
      },
    });
    await openWallet(page, token);
    await expect.poll(() => callsOf(portal, "wallet").length, { timeout: 15_000 }).toBeGreaterThan(0);

    await expect(
      vis(page.getByText(/could not load|couldn't load|try again/i)).first(),
      "a failed wallet read is shown as an empty wallet, so a homeowner re-enters a card they already saved",
    ).toBeVisible({ timeout: 8_000 });
    expect(outbound.stripeLeaks).toEqual([]);
  });

  test("saved methods render, removing one detaches exactly that one, and adding asks for a setup intent", async ({
    signedIn: page,
  }, testInfo) => {
    const tag = tagFor(testInfo);
    const customer = await seedCustomer(page, tag, true);
    const token = await seedPortalToken(page, customer.id);
    const cardId = `pm_e2e_card_${RUN}`;
    const bankId = `pm_e2e_bank_${RUN}`;
    let removed = false;

    const outbound = await guardOutbound(page);
    const portal = await interceptClientPortal(page, {
      handlers: {
        wallet: () => ({
          status: 200,
          json: {
            methods: [
              ...(removed ? [] : [{ id: cardId, type: "card", brand: "visa", last4: "4242", exp_month: 12, exp_year: 2030 }]),
              { id: bankId, type: "bank", bank_name: "E2E Credit Union", last4: "6789" },
            ],
          },
        }),
        delete_payment_method: () => {
          removed = true;
          return { status: 200, json: { success: true } };
        },
        create_setup_intent: setupRefused,
      },
    });
    await openWallet(page, token);

    await expect(vis(page.getByText("VISA •••• 4242")).first(), "the saved card is not listed").toBeVisible({ timeout: 15_000 });
    await expect(vis(page.getByText("E2E Credit Union •••• 6789")).first(), "the saved bank account is not listed").toBeVisible();
    await expect(vis(page.getByText("Expires 12/2030")).first()).toBeVisible();

    page.once("dialog", (d) => void d.accept());
    await vis(page.getByText("VISA •••• 4242"))
      .first()
      .locator("xpath=ancestor::div[.//button][1]")
      .getByRole("button")
      .click();

    await expect.poll(() => callsOf(portal, "delete_payment_method").length, { timeout: 10_000 }).toBe(1);
    expect(callsOf(portal, "delete_payment_method")[0].body).toMatchObject({ token, payment_method_id: cardId });
    await expect(vis(page.getByText("VISA •••• 4242")), "the removed card is still listed").toHaveCount(0, { timeout: 10_000 });
    await expect(vis(page.getByText("E2E Credit Union •••• 6789")).first(), "removing the card removed the bank account too").toBeVisible();

    expect(callsOf(portal, "create_setup_intent").length, "the add form never asked for a setup intent").toBeGreaterThan(0);
    expect(callsOf(portal, "create_setup_intent")[0].body).toMatchObject({ token });
    await expect(vis(page.getByText("Adding a method is switched off in this test run")).first()).toBeVisible();
    expect(outbound.stripeLeaks, "a Stripe call left the browser").toEqual([]);
  });

  test("a method saved in the wallet is handed to the office, as the page promises", async ({
    signedIn: page,
  }, testInfo) => {
    // This checks that the browser reports the saved SetupIntent. A fix that
    // records the method from a setup_intent webhook instead would not be seen
    // here (no real Stripe traffic), so this check would need rewriting then.
    const tag = tagFor(testInfo);
    const customer = await seedCustomer(page, tag, true);
    const token = await seedPortalToken(page, customer.id);
    const setupIntentId = `seti_e2e_${RUN}_${sequence}`;

    const outbound = await guardOutbound(page, { setupIntentId });
    const portal = await interceptClientPortal(page, {
      handlers: {
        wallet: () => ({ status: 200, json: { methods: [] } }),
        create_setup_intent: () => ({
          status: 200,
          json: { client_secret: `${setupIntentId}_secret_stub`, setup_intent_id: setupIntentId },
        }),
      },
    });
    await openWallet(page, token);

    await expect(
      vis(page.getByText(/automatically pay for future invoices/)).first(),
      "the promise this test holds the page to is gone",
    ).toBeVisible();
    const save = vis(page.getByRole("button", { name: "Save Payment Method" })).first();
    await expect(save, "the add form never rendered").toBeEnabled({ timeout: 20_000 });
    await save.click();
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __e2eConfirmSetup?: number }).__e2eConfirmSetup ?? 0))
      .toBe(1);
    await expect(vis(page.getByText("Payment method saved")).first()).toBeVisible();

    const reported = () =>
      portal.filter(
        (c) => !["bootstrap", "list_invoices", "wallet", "create_setup_intent"].includes(c.action) && JSON.stringify(c.body).includes(setupIntentId),
      );
    const count = (await restSelect(page, `customer_payment_methods?select=id&customer_id=eq.${customer.id}`)) as unknown[];
    testInfo.annotations.push({
      type: "note",
      description: `customer_payment_methods rows for the customer after saving: ${count.length}`,
    });
    await expect
      .poll(() => reported().length, {
        timeout: 8_000,
        message:
          "the page promises the company can charge this method for future invoices, but the saved SetupIntent is never reported " +
          "to the server, so no customer_payment_methods row exists for autopay or Collect Payment to use",
      })
      .toBeGreaterThan(0);
    expect(outbound.stripeLeaks).toEqual([]);
  });

  // A bank account entered by hand ends in microdeposits, and nothing records it
  // once verified, so it never reaches the office. The page said nothing at all
  // (IP-26).
  test("a bank account that still needs verifying is not called saved", async ({ signedIn: page }, testInfo) => {
    const tag = tagFor(testInfo);
    const customer = await seedCustomer(page, tag, true);
    const token = await seedPortalToken(page, customer.id);
    const setupIntentId = `seti_e2e_${RUN}_${sequence}`;

    const outbound = await guardOutbound(page, { setupIntentId, setupStatus: "requires_action" });
    const portal = await interceptClientPortal(page, {
      handlers: {
        wallet: () => ({ status: 200, json: { methods: [] } }),
        create_setup_intent: () => ({
          status: 200,
          json: { client_secret: `${setupIntentId}_secret_stub`, setup_intent_id: setupIntentId },
        }),
        record_saved_method: () => ({ status: 200, json: { status: "succeeded", recorded: true, reason: "recorded" } }),
      },
    });
    await openWallet(page, token);

    const save = vis(page.getByRole("button", { name: "Save Payment Method" })).first();
    await expect(save, "the add form never rendered").toBeEnabled({ timeout: 20_000 });
    await save.click();
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __e2eConfirmSetup?: number }).__e2eConfirmSetup ?? 0))
      .toBe(1);
    await expect(
      vis(page.getByText("Payment method not saved", { exact: true })).first(),
      "a method that is not confirmed shows the homeowner nothing",
    ).toBeVisible({ timeout: 6_000 });
    await page.waitForTimeout(1_000);
    await expect(vis(page.getByText("Payment method saved", { exact: true })), "an unconfirmed method is called saved").toHaveCount(0);
    expect(callsOf(portal, "record_saved_method"), "an unconfirmed method was reported to the office").toEqual([]);
    expect(outbound.stripeLeaks).toEqual([]);
  });
});
