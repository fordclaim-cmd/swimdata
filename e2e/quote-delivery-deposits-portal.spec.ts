import { randomUUID } from "node:crypto";
import type { Locator, Page, Request, Route } from "@playwright/test";
import { test, expect } from "./fixtures/auth";
import { invokeFunction, restSelect, restWrite } from "./fixtures/api";
import { NetworkWatcher, settle } from "./fixtures/network";

/**
 * Quote delivery, deposits and the homeowner's portal view of a quote.
 *
 *   office sends a quote (email / SMS / "Mark as Awaiting Response")
 *   -> office collects a deposit (manual record, receipt, Stripe Checkout)
 *   -> deposit holds and the job page read that deposit back
 *   -> the homeowner opens the quote in the client portal
 *
 * ─── NOTHING LEAVES THE BUILDING ───────────────────────────────────────────
 *
 * The shared test tenant has live Stripe Connect on a test key and real email
 * and SMS providers. Every test installs `Outbound` BEFORE its first click. It
 * fulfils send-quote-email, send-document-sms, send-transactional-email,
 * send-payment-receipt, collect-deposit (except record_manual_deposit, which is
 * database-only), create-subscription-checkout, billing-portal, the Stripe
 * actions of manage-invoices and the Stripe actions of client-portal, and it
 * records the body the app sent. The assertions are on those bodies.
 *
 * invokeFunction goes around page.route, so it is used ONLY for database-only
 * actions: client-portal list_quotes / get_quote / decline_quote /
 * approve_quote, and collect-deposit record_manual_deposit. It reaches the
 * DEPLOYED client-portal, so those checks follow what is deployed, not the
 * branch under test.
 *
 * Because the sends are stubbed, the server-side draft->sent flip inside
 * send-quote-email and send-document-sms never runs. Only writes the BROWSER
 * makes are asserted.
 *
 * company_settings is never written. Where a test needs a setting it stubs the
 * GET (`stubCompanySettings`), column-aware: a patched key is only added to a
 * response whose `select` asked for it, so a screen reading a narrow select
 * still sees what it would really see.
 *
 * ─── KNOWN BUGS ────────────────────────────────────────────────────────────
 *
 * Every test asserts the CORRECT product behaviour. Tests marked
 * `test.fail(...)` fail today because of a known bug listed, by the claim id
 * in the marker, in docs/e2e-known-bugs-2026-09-16.md. When the bug is fixed
 * the test reports "expected to fail, but passed": take the marker off then.
 * Checks on a defect mostly use expect.soft, so one run reports every gap on
 * a screen instead of stopping at the first, and each message says what the
 * homeowner or the office actually experiences.
 *
 * ─── DATA ──────────────────────────────────────────────────────────────────
 *
 * Every test seeds its OWN customer, tagged `E2E-QDDP-<run>-<n>` in first_name
 * (sync_customer_display_name rebuilds `name` from it), with an example.test
 * email and a 555-01xx phone. Everything else hangs off that customer and is
 * purged in afterEach by customer id, children first: invoice line items,
 * invoices, jobs, quote line items, quotes, portal tokens, then the customer.
 * A run that dies before its afterEach is swept by the next run
 * (`sweepStale`). No assertion reads a record this file did not create.
 */

/* ── Tagging ──────────────────────────────────────────────────────────────── */

const TAG_PREFIX = "E2E-QDDP-";
const RUN_TAG = `${TAG_PREFIX}${Date.now().toString(36)}`;
let tagSerial = 0;
const nextTag = () => `${RUN_TAG}-${++tagSerial}`;

/* ── Small helpers ────────────────────────────────────────────────────────── */

type JsonObject = Record<string, unknown>;

function asObject(value: unknown): JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as JsonObject) : {};
}

/** Only what is on screen. Several screens mount a phone tree and a desktop tree at once. */
const vis = (locator: Locator): Locator => locator.filter({ visible: true });

/** Pixel 7 is 412px wide; Tailwind's `md` is 768. */
function isPhone(page: Page): boolean {
  return (page.viewportSize()?.width ?? 1280) < 768;
}

/** Integer cents the way the quote, deposit and job screens print them. */
const usd = (cents: number): string =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);

const nowIso = () => new Date().toISOString();

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Poll a synchronous condition without asserting on it. */
async function waitUntil(condition: () => boolean, ms: number): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end && !condition()) await sleep(200);
}

/** The value half of a `<span>label</span><span>value</span>` pair. */
function valueBeside(page: Page, label: string): Locator {
  return vis(page.getByText(label, { exact: true })).first().locator("xpath=following-sibling::span[1]");
}

async function rows<T>(page: Page, path: string): Promise<T[]> {
  return (await restSelect(page, path)) as T[];
}

async function one<T>(page: Page, path: string, what: string): Promise<T> {
  const found = await rows<T>(page, path);
  expect(found.length, `${what}: expected exactly one row from ${path}, got ${found.length}`).toBe(1);
  return found[0];
}

/* ── Outbound: every email, SMS and Stripe call is intercepted ────────────── */

interface Reply {
  status: number;
  json: unknown;
}
type Responder = (body: JsonObject) => Reply | "passthrough";

interface OutboundCall {
  fn: string;
  action: string | null;
  body: JsonObject;
  stubbed: boolean;
}

const CHECKOUT_STUB_URL = "https://checkout.stripe.com/c/pay/cs_test_e2e";

const CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers":
    "authorization, x-client-info, apikey, content-type, accept, prefer, x-region, x-supabase-api-version",
};

const MANAGE_INVOICES_STRIPE_ACTIONS = new Set(["collect_payment", "auto_charge", "refund_charge", "get_charge_detail"]);

const PORTAL_STRIPE_ACTIONS = new Set([
  "create_payment_intent",
  "confirm_payment",
  "wallet",
  "create_setup_intent",
  "delete_payment_method",
  "create_deposit_payment_intent",
  "confirm_deposit_payment",
  // Retrieves a SetupIntent from Stripe and writes customer_payment_methods.
  "record_saved_method",
]);

/**
 * What each intercepted function answers when a test does not say otherwise.
 * Success-shaped, matching the real handlers' return statements, except the
 * portal's Stripe actions: a fabricated client secret makes Stripe Elements
 * throw, so those answer 409 the way an un-onboarded tenant would.
 */
const DEFAULT_RESPONDERS: Record<string, Responder> = {
  "send-quote-email": (b) => ({
    status: 200,
    json: {
      success: true,
      portal_url: "https://example.test/portal/e2e-stub",
      recipient: "stubbed-recipient@example.test",
      copy_sent: b.send_copy === true,
    },
  }),
  "send-document-sms": (b) => ({
    status: 200,
    json: { success: true, portal_url: "https://example.test/portal/e2e-stub", to: b.phone ?? null },
  }),
  "send-transactional-email": () => ({ status: 200, json: { success: true } }),
  "send-payment-receipt": () => ({ status: 200, json: { success: true, suppressed: false, recipient: null } }),
  // record_manual_deposit writes invoices and the ledger and touches no
  // provider, so it is the ONE collect-deposit action allowed through.
  "collect-deposit": (b) =>
    b.action === "record_manual_deposit"
      ? "passthrough"
      : { status: 200, json: { url: CHECKOUT_STUB_URL, session_id: "cs_test_e2e" } },
  "create-subscription-checkout": () => ({ status: 200, json: { url: CHECKOUT_STUB_URL } }),
  "billing-portal": () => ({ status: 200, json: { url: "https://billing.stripe.com/p/session/test_e2e" } }),
  "manage-invoices": (b) =>
    MANAGE_INVOICES_STRIPE_ACTIONS.has(String(b.action))
      ? { status: 200, json: { success: true, stubbed: true } }
      : "passthrough",
  "client-portal": (b) =>
    PORTAL_STRIPE_ACTIONS.has(String(b.action))
      ? { status: 409, json: { error: "Online payment is stubbed in this test", code: "e2e_stubbed" } }
      : "passthrough",
};

/** Functions whose passthrough rule is a safety property and may not be overridden. */
const NOT_OVERRIDABLE = new Set(["collect-deposit", "manage-invoices", "client-portal"]);

class Outbound {
  readonly calls: OutboundCall[] = [];
  private readonly overrides = new Map<string, Responder>();

  /** Install on a page BEFORE its first navigation or click. */
  static async install(page: Page): Promise<Outbound> {
    const out = new Outbound();
    for (const fn of Object.keys(DEFAULT_RESPONDERS)) {
      await page.route(`**/functions/v1/${fn}`, (route) => out.handle(fn, route));
    }
    return out;
  }

  /** Replace the stubbed answer of a messaging function (never a money one). */
  respond(fn: string, responder: (body: JsonObject) => Reply): void {
    if (NOT_OVERRIDABLE.has(fn)) throw new Error(`${fn} keeps its fixed passthrough rule`);
    this.overrides.set(fn, responder);
  }

  bodies(fn: string, action?: string | null): JsonObject[] {
    return this.calls
      .filter((c) => c.fn === fn && (action === undefined || c.action === action))
      .map((c) => c.body);
  }

  count(fn: string, action?: string | null): number {
    return this.bodies(fn, action).length;
  }

  private async handle(fn: string, route: Route): Promise<void> {
    const request = route.request();
    if (request.method() === "OPTIONS") {
      await route.fulfill({ status: 204, headers: CORS_HEADERS }).catch(() => undefined);
      return;
    }
    let body: JsonObject = {};
    try {
      body = asObject(request.postDataJSON());
    } catch {
      body = {};
    }
    const action = typeof body.action === "string" ? body.action : null;
    const responder = this.overrides.get(fn) ?? DEFAULT_RESPONDERS[fn];
    const reply = responder(body);
    if (reply === "passthrough") {
      this.calls.push({ fn, action, body, stubbed: false });
      await route.fallback();
      return;
    }
    this.calls.push({ fn, action, body, stubbed: true });
    await route
      .fulfill({
        status: reply.status,
        headers: CORS_HEADERS,
        contentType: "application/json",
        body: JSON.stringify(reply.json),
      })
      .catch(() => undefined);
  }
}

/* ── company_settings: stubbed GET, never written ─────────────────────────── */

interface SettingsStub {
  patch: JsonObject;
}

/**
 * Overlay `patch` on every company_settings GET this page makes.
 *
 * Column-aware on purpose. QuoteDetail and DocumentCompanyHeader read narrow
 * selects under the SAME React Query key CollectDeposit reads `*` under; a stub
 * that pasted cc_surcharge_pct into every response would hide exactly the kind
 * of cache collision this cluster is about. A patched key is added only when
 * the request's `select` is `*` or names it.
 *
 * When the tenant has no settings row at all, a row made of the applicable
 * patch keys is served, in this browser only.
 */
async function stubCompanySettings(page: Page, patch: JsonObject): Promise<SettingsStub> {
  const stub: SettingsStub = { patch };
  await page.route(/\/rest\/v1\/company_settings(\?|$)/, async (route) => {
    const request = route.request();
    if (request.method() !== "GET") return route.fallback();
    const response = await route.fetch().catch(() => null);
    if (!response) return;

    const select = new URL(request.url()).searchParams.get("select");
    const columns = select === null ? null : select.split(",").map((c) => c.trim());
    const applicable = Object.fromEntries(
      Object.entries(stub.patch).filter(([key]) => columns === null || columns.includes("*") || columns.includes(key)),
    );
    const wantsObject = /vnd\.pgrst\.object/.test(request.headers()["accept"] ?? "");
    const noRow = response.status() === 406;
    if ((!response.ok() && !noRow) || Object.keys(applicable).length === 0) {
      return route.fulfill({ response }).catch(() => undefined);
    }

    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    if (wantsObject) {
      const row = response.ok() ? asObject(body) : {};
      return route.fulfill({ response, status: 200, json: { ...row, ...applicable } }).catch(() => undefined);
    }
    const list = Array.isArray(body) ? body.map(asObject) : [];
    const patched = list.length > 0 ? list.map((r) => ({ ...r, ...applicable })) : [applicable];
    return route.fulfill({ response, status: 200, json: patched }).catch(() => undefined);
  });
  return stub;
}

/* ── Seeding and cleanup ──────────────────────────────────────────────────── */

interface SeededCustomer {
  id: string;
  name: string;
  email: string;
  phone: string;
  tag: string;
}

interface SeededQuote {
  id: string;
  quote_number: number | null;
  company_id: string;
  status: string;
  subject: string;
}

interface QuoteState {
  id: string;
  status: string;
  sent_at: string | null;
  viewed_at: string | null;
  subject: string | null;
  internal_notes: string | null;
  deposit_paid_cents: number;
}

const QUOTE_STATE = "id,status,sent_at,viewed_at,subject,internal_notes,deposit_paid_cents";

interface InvoiceRow {
  id: string;
  status: string;
  amount_due: number;
  amount_paid: number;
  description: string | null;
}

/** Customers to purge after the current test. */
let customersToPurge: string[] = [];

/**
 * Delete everything hanging off one of this file's customers, then the customer.
 * Returns what could not be removed.
 */
async function purgeCustomer(page: Page, customerId: string): Promise<string[]> {
  const problems: string[] = [];
  const del = async (path: string) => {
    const res = await restWrite(page, "DELETE", path).catch((e: Error) => ({
      status: 599,
      json: null,
      text: e.message,
    }));
    if (res.status >= 300) problems.push(`${path} -> ${res.status} ${res.text.slice(0, 160)}`);
  };
  const ids = async (path: string): Promise<string[]> =>
    ((await restSelect(page, path).catch(() => [])) as Array<{ id: string }>).map((r) => r.id);

  const invoiceIds = await ids(`invoices?select=id&customer_id=eq.${customerId}`);
  const quoteIds = await ids(`quotes?select=id&customer_id=eq.${customerId}`);

  if (invoiceIds.length > 0) await del(`invoice_line_items?invoice_id=in.(${invoiceIds.join(",")})`);
  await del(`invoices?customer_id=eq.${customerId}`);
  await del(`jobs?customer_id=eq.${customerId}`);
  if (quoteIds.length > 0) {
    const inList = `in.(${quoteIds.join(",")})`;
    // quote_deposit_holds is SELECT-only from the browser, so a refused DELETE
    // is the fence working. Nothing in this file can place a hold (Checkout is
    // stubbed, so no webhook fires), and holds cascade with their quote; only a
    // hold that is actually present is worth reporting.
    const holds = await ids(`quote_deposit_holds?select=id&quote_id=${inList}`);
    if (holds.length > 0) {
      await restWrite(page, "DELETE", `quote_deposit_holds?quote_id=${inList}`).catch(() => null);
    }
    await del(`quote_line_items?quote_id=${inList}`);
  }
  await del(`quotes?customer_id=eq.${customerId}`);
  await del(`client_portal_tokens?customer_id=eq.${customerId}`);
  await del(`customers?id=eq.${customerId}`);

  const left = await ids(`customers?select=id&id=eq.${customerId}`);
  if (left.length > 0) problems.push(`customer ${customerId} still exists`);
  return problems;
}

let staleSwept = false;

/** Once per worker: remove this file's customers left behind by a run that died hours ago. */
async function sweepStale(page: Page): Promise<void> {
  if (staleSwept) return;
  staleSwept = true;
  // Six hours, so a copy of this spec running right now on another project or
  // another engineer's machine is never swept out from under itself.
  const cutoff = new Date(Date.now() - 6 * 3_600_000).toISOString();
  const stale = await rows<{ id: string }>(
    page,
    `customers?select=id&first_name=like.${encodeURIComponent(TAG_PREFIX)}*&created_at=lt.${encodeURIComponent(cutoff)}&limit=25`,
  ).catch(() => []);
  for (const s of stale) {
    const problems = await purgeCustomer(page, s.id);
    if (problems.length > 0) console.error(`stale sweep of ${s.id}:\n${problems.join("\n")}`);
  }
}

test.afterEach(async ({ page }) => {
  if (customersToPurge.length === 0) return;
  const ids = [...customersToPurge].reverse();
  customersToPurge = [];
  const stranded: string[] = [];
  for (const id of ids) stranded.push(...(await purgeCustomer(page, id)));
  // Loud, but not thrown: a cleanup failure must not replace the report of
  // the assertion that actually failed. The next run's sweep retries.
  if (stranded.length > 0) {
    console.error(`STRANDED ROWS - the next run will sweep these:\n${stranded.join("\n")}`);
    test.info().annotations.push({ type: "stranded", description: stranded.join("\n") });
  }
});

async function seedCustomer(page: Page): Promise<SeededCustomer> {
  await sweepStale(page);
  const tag = nextTag();
  const lastTwo = String(10 + Math.floor(Math.random() * 90));
  const res = await restWrite(page, "POST", "customers?select=id,name,email,phone", {
    first_name: tag,
    last_name: "Homeowner",
    name: `${tag} Homeowner`,
    email: `${tag.toLowerCase()}@example.test`,
    // 555-0100..0199 is reserved for fiction.
    phone: `(555) 555-01${lastTwo}`,
    status: "active",
  });
  expect(res.status, `seed customer failed: ${res.text}`).toBe(201);
  const row = (res.json as Array<{ id: string; name: string | null; email: string | null; phone: string | null }>)[0];
  customersToPurge.push(row.id);
  expect(row.email, "the seeded customer lost its email").toBeTruthy();
  expect(row.phone, "the seeded customer lost its phone").toBeTruthy();
  expect(row.email!.endsWith("@example.test"), `seeded email ${row.email} is not on example.test`).toBe(true);
  return { id: row.id, name: row.name ?? `${tag} Homeowner`, email: row.email!, phone: row.phone!, tag };
}

async function seedQuote(page: Page, customer: SeededCustomer, fields: JsonObject): Promise<SeededQuote> {
  const res = await restWrite(page, "POST", "quotes?select=id,quote_number,company_id,status,subject", {
    customer_id: customer.id,
    subject: `${customer.tag} quote`,
    ...fields,
  });
  expect(res.status, `seed quote failed: ${res.text}`).toBe(201);
  const row = (res.json as Array<SeededQuote & { subject: string | null }>)[0];
  return { ...row, subject: row.subject ?? "" };
}

/** Quote lines, each description ending in the customer's tag. */
async function seedLines(
  page: Page,
  customer: SeededCustomer,
  quoteId: string,
  lines: Array<{ description: string; quantity: number; unit_amount: number }>,
): Promise<void> {
  const res = await restWrite(
    page,
    "POST",
    "quote_line_items",
    lines.map((l, i) => ({
      ...l,
      description: `${l.description} ${customer.tag}`,
      quote_id: quoteId,
      amount: l.quantity * l.unit_amount,
      sort_order: i,
    })),
  );
  expect(res.status, `seed quote lines failed: ${res.text}`).toBe(201);
}

/**
 * A portal link for the seeded customer: a token row, never minted through
 * send_portal_email (which rotates the customer's real token and emails them).
 * One per test that opens the portal; it goes with the customer in afterEach.
 */
async function seedPortalToken(page: Page, customer: SeededCustomer): Promise<string> {
  const token = `e2e${randomUUID().replace(/-/g, "")}${randomUUID().replace(/-/g, "")}`;
  const res = await restWrite(page, "POST", "client_portal_tokens?select=id", {
    customer_id: customer.id,
    token,
    revoked: false,
    expires_at: new Date(Date.now() + 2 * 3_600_000).toISOString(),
  });
  expect(res.status, `seed portal token failed: ${res.text}`).toBe(201);
  return token;
}

/* ── Screen plumbing ──────────────────────────────────────────────────────── */

/** What QuoteDetail prints after "#": quote_number padded to 3, else the id prefix. */
function quoteLabel(quote: SeededQuote): string {
  return quote.quote_number !== null
    ? String(quote.quote_number).padStart(3, "0")
    : quote.id.slice(0, 8).toUpperCase();
}

const idPrefix = (quoteId: string) => quoteId.slice(0, 8).toUpperCase();

async function quotePageReady(page: Page, subject: string): Promise<void> {
  await expect(vis(page.getByText(subject, { exact: true })).first()).toBeVisible({ timeout: 30_000 });
}

/**
 * The quote page's own More button, on either bar. The phone tab bar has a
 * "More" tab too, inside a <nav>, so that one is excluded by ancestry.
 */
function quoteMoreButton(page: Page): Locator {
  return vis(page.locator('xpath=//button[not(ancestor::nav)][normalize-space(.)="More"]')).first();
}

function quoteInsert(page: Page) {
  return page.waitForResponse(
    (r) => r.request().method() === "POST" && /\/rest\/v1\/quotes(\?|$)/.test(r.url()),
    { timeout: 30_000 },
  );
}

/** Open /quotes/new for a customer and fill one priced line. Desktop create form. */
async function startNewQuote(
  page: Page,
  customer: SeededCustomer,
  title: string,
  line: { name: string; dollars: string },
): Promise<void> {
  await page.goto(`/quotes/new?customer=${customer.id}`);
  // The client card and both send dialogs render only once the paginated
  // customer list (1,500 rows here) contains this customer.
  await expect(vis(page.getByText(customer.name, { exact: true })).first()).toBeVisible({ timeout: 30_000 });
  const titleInput = page.getByPlaceholder("Title", { exact: true });
  await titleInput.fill(title);
  const nameInput = vis(page.getByPlaceholder("Search or type product/service name")).first();
  await nameInput.fill(line.name);
  await titleInput.click(); // dismiss the type-ahead; never touch "Create new item"
  const price = vis(page.locator('input[inputmode="decimal"]')).first();
  await price.fill(line.dollars);
  await price.blur();
}

/** The create form's split button: the chevron beside Save Quote, then an item. */
async function chooseSaveMenu(page: Page, item: string): Promise<void> {
  await page
    .getByRole("button", { name: "Save Quote", exact: true })
    .locator("xpath=following-sibling::button[1]")
    .click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
}

/** CollectDeposit's payment method select. */
async function chooseMethod(page: Page, option: string | RegExp): Promise<void> {
  await vis(
    page
      .getByRole("combobox")
      .filter({ hasText: /Bank payment|Credit\/debit card|Cash|Check|Other|Zelle|Venmo|PayPal/ }),
  )
    .first()
    .click();
  const choice =
    typeof option === "string"
      ? page.getByRole("option", { name: option, exact: true })
      : page.getByRole("option", { name: option });
  // "Credit/debit card" is listed twice (Stripe, then record-only); the Stripe
  // one comes first in the list.
  await choice.first().click();
}

/** The single row of CollectDeposit's table: total, required, paid, outstanding. */
function depositCells(page: Page) {
  const cells = page.locator("tbody tr").first().locator("td");
  return { total: cells.nth(2), required: cells.nth(3), paid: cells.nth(4), outstanding: cells.nth(5) };
}

async function collectDepositReady(page: Page, customer: SeededCustomer): Promise<void> {
  await expect(page.getByRole("heading", { name: `Collect Deposit for ${customer.name}` })).toBeVisible({
    timeout: 30_000,
  });
}

/** Money-moving writes a screen makes, for "this control must not write anything". */
function watchMoneyWrites(page: Page): string[] {
  const seen: string[] = [];
  page.on("request", (r: Request) => {
    const method = r.method();
    if (method === "GET" || method === "HEAD" || method === "OPTIONS") return;
    const url = r.url();
    if (
      /\/functions\/v1\/(collect-deposit|manage-invoices|client-portal|send-[a-z-]+|create-subscription-checkout|billing-portal|stripe[a-z-]*)(\?|$)/.test(url) ||
      /\/rest\/v1\/(quotes|invoices|invoice_line_items|payments|customer_payment_methods|quote_deposit_holds|customers)(\?|$)/.test(url)
    ) {
      seen.push(`${method} ${url.replace(/\?.*$/, "")}`);
    }
  });
  return seen;
}

const DEPOSIT_TABLES = ["quotes", "invoices", "invoice_line_items", "company_settings", "rpc/quote_deposit_holds_in_flight"];

const softly = expect.configure({ soft: true });

/* ══════════════════════════════════════════════════════════════════════════
 * 1. Quote delivery and the portal API: desktop office screens
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("quote delivery from the office (desktop)", () => {
  test.skip(({ isMobile }) => isMobile, "Desktop create-form and dialog flows; the phone variants run in 'both layouts'.");

  test("emailing a draft from its page sends one stubbed request with the edited subject, message and copy flag", async ({
    signedIn: page,
  }) => {
    test.setTimeout(120_000);
    const out = await Outbound.install(page);
    const customer = await seedCustomer(page);
    const quote = await seedQuote(page, customer, {
      status: "draft",
      amount_total: 25000,
      subject: `${customer.tag} Heater tune-up`,
    });
    await seedLines(page, customer, quote.id, [{ description: "Heater tune-up: annual service", quantity: 1, unit_amount: 25000 }]);

    out.respond("send-quote-email", (b) => ({
      status: 200,
      json: { success: true, portal_url: "https://example.test/portal/e2e-stub", recipient: customer.email, copy_sent: b.send_copy === true },
    }));

    await page.goto(`/quotes/${quote.id}`);
    await quotePageReady(page, quote.subject);
    // The email dialog is keyed on the tenant name, which resolves a beat after
    // mount; opening it first and typing would be undone by the remount.
    await settle(page);

    await quoteMoreButton(page).click();
    await page.getByRole("menuitem", { name: "Email", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { level: 2 })).toHaveText(`Email quote #${quoteLabel(quote)} to ${customer.name}`);

    // The quote goes to the email on the client's record. (Whether the office
    // may change that address in the dialog is a product decision, not checked.)
    await expect(dialog.getByText(customer.email, { exact: true }), "the dialog does not show who the quote goes to").toBeVisible();
    expect(out.calls.filter((c) => c.stubbed), "opening the email dialog sent something").toEqual([]);

    const subject = `${customer.tag} Your heater quote`;
    const message = `Hi from the e2e run ${customer.tag}.\n\nHere is the quote we discussed.`;
    await dialog.locator("#quote-email-subject").fill(subject);
    await dialog.locator("textarea").fill(message);
    const copy = dialog.getByRole("checkbox", { name: "Send me a copy" });
    await copy.click();
    await expect(copy).toBeChecked();
    await expect(dialog.locator("#quote-email-subject"), "the dialog remounted and lost the edited subject").toHaveValue(subject);

    await dialog.getByRole("button", { name: "Send Email" }).click();
    await expect.poll(() => out.count("send-quote-email"), { timeout: 30_000 }).toBe(1);
    await expect(dialog).toBeHidden({ timeout: 15_000 });
    await expect(vis(page.getByText(`Quote emailed to ${customer.email}`)).first()).toBeVisible();

    const [sent] = out.bodies("send-quote-email");
    expect(sent).toMatchObject({
      quote_id: quote.id,
      subject,
      message,
      send_copy: true,
      origin: new URL(page.url()).origin,
    });
    // No retry and no second send behind the one the office pressed.
    await settle(page, 5_000);
    expect(out.count("send-quote-email"), "the quote was emailed more than once").toBe(1);
    expect(out.count("send-transactional-email"), "a request reached send-transactional-email from the browser").toBe(0);
  });

  test("a create-form email that fails to deliver leaves the new quote a draft", async ({ signedIn: page }) => {
    test.fail(
      test.info().project.name === "chromium",
      "Known bug T-quote-delivery-deposits-portal-34: Send as Email on the create form saves the quote as sent before the email is attempted, so a failed send leaves it 'Awaiting response'",
    );
    test.setTimeout(120_000);
    const out = await Outbound.install(page);
    const customer = await seedCustomer(page);
    out.respond("send-quote-email", () => ({ status: 500, json: { error: "Could not send email" } }));
    await stubCompanySettings(page, { allow_deposits: false });

    const title = `${customer.tag} Emailed from the form`;
    await startNewQuote(page, customer, title, { name: `${customer.tag} Filter cartridge`, dollars: "180.00" });
    await chooseSaveMenu(page, "Send as Email");

    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { level: 2 })).toHaveText(`Email quote #Auto to ${customer.name}`);

    const inserted = quoteInsert(page);
    await dialog.getByRole("button", { name: "Send Email" }).click();
    expect((await inserted).status(), "the create form did not insert the quote").toBe(201);
    await expect.poll(() => out.count("send-quote-email"), { timeout: 30_000 }).toBe(1);

    const quote = await one<QuoteState>(
      page,
      `quotes?select=${QUOTE_STATE}&customer_id=eq.${customer.id}&subject=eq.${encodeURIComponent(title)}`,
      "quote saved by Send as Email",
    );
    const [attempt] = out.bodies("send-quote-email");
    expect(attempt.quote_id, "the email was requested for a different quote than the one saved").toBe(quote.id);
    expect(attempt.send_copy).toBe(false);
    expect(out.count("send-transactional-email")).toBe(0);

    // QuoteCreate.tsx:899 saves as 'sent' with sent_at BEFORE the email is
    // attempted, so a failed send leaves "Awaiting response" on a quote nobody
    // received -- and its non-admin creator can no longer delete it.
    expect
      .soft(quote.sent_at, "sent_at was stamped although send-quote-email failed and nothing was delivered")
      .toBeNull();
    expect(quote.status, "the quote reads as sent although the email failed (it should stay a draft)").toBe("draft");
  });

  test("after Send as Text Message on the create form, later edits and Mark as Awaiting Response still save", async ({
    signedIn: page,
  }) => {
    test.fail(
      test.info().project.name === "chromium",
      "Known bug T-quote-delivery-deposits-portal-35, T-quote-builder-7: once Send as Text Message has saved the new quote, handleSave returns early, so later edits and Mark as Awaiting Response are silently dropped",
    );
    test.setTimeout(120_000);
    const out = await Outbound.install(page);
    const customer = await seedCustomer(page);
    await stubCompanySettings(page, { allow_deposits: false });

    const firstTitle = `${customer.tag} Texted from the form`;
    await startNewQuote(page, customer, firstTitle, { name: `${customer.tag} Salt cell`, dollars: "320.00" });

    const inserted = quoteInsert(page);
    await chooseSaveMenu(page, "Send as Text Message");
    expect((await inserted).status(), "Send as Text Message did not save the quote").toBe(201);

    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { level: 2 })).toHaveText(`Send quote #Auto to ${customer.name} as a text message`);
    await expect(page, "Send as Text Message should keep the form open").toHaveURL(/\/quotes\/new/);

    const saved = await one<QuoteState>(
      page,
      `quotes?select=${QUOTE_STATE}&customer_id=eq.${customer.id}`,
      "quote saved by Send as Text Message",
    );
    expect(saved.status).toBe("draft");
    expect(saved.subject).toBe(firstTitle);

    await dialog.getByRole("button", { name: "Send", exact: true }).click();
    await expect.poll(() => out.count("send-document-sms"), { timeout: 30_000 }).toBe(1);
    expect(out.bodies("send-document-sms")[0]).toMatchObject({
      doc_type: "quote",
      doc_id: saved.id,
      phone: customer.phone,
    });
    await expect(dialog).toBeHidden({ timeout: 15_000 });

    // The office keeps working on the form it is still looking at.
    const secondTitle = `${customer.tag} Retitled after texting`;
    await page.getByPlaceholder("Title", { exact: true }).fill(secondTitle);
    await page.getByRole("button", { name: "Save Quote", exact: true }).click();
    await softly
      .poll(
        async () => (await rows<QuoteState>(page, `quotes?select=subject&id=eq.${saved.id}`))[0]?.subject,
        {
          message:
            "Save Quote after a text was sent issued no write: handleSave returns the earlier id immediately (QuoteCreate.tsx:318-320), so the new title is silently discarded",
          timeout: 10_000,
        },
      )
      .toBe(secondTitle);

    if (/\/quotes\/new/.test(page.url())) {
      await chooseSaveMenu(page, "Mark as Awaiting Response");
      await softly
        .poll(async () => (await rows<QuoteState>(page, `quotes?select=status&id=eq.${saved.id}`))[0]?.status, {
          message:
            "Mark as Awaiting Response after a text was sent left the quote a draft: the same retry guard returns before any status logic",
          timeout: 10_000,
        })
        .toBe("sent");
    } else {
      test.info().annotations.push({
        type: "note",
        description: "Save Quote left the form, so Mark as Awaiting Response was not exercised on the same session.",
      });
    }

    const all = await rows<{ id: string }>(page, `quotes?select=id&customer_id=eq.${customer.id}`);
    expect(all.map((q) => q.id), "the later saves inserted a duplicate quote instead of updating the first").toEqual([saved.id]);
    expect(out.count("send-quote-email")).toBe(0);
  });

  test("a manager's Mark as Awaiting Response saves a sent quote without sending anything, then emails it from the quote page", async ({
    signedIn: owner,
    signedInAsManager: manager,
  }) => {
    test.setTimeout(150_000);
    await Outbound.install(owner);
    const out = await Outbound.install(manager);
    const customer = await seedCustomer(owner);

    out.respond("send-quote-email", (b) => ({
      status: 200,
      json: { success: true, portal_url: "https://example.test/portal/e2e-stub", recipient: customer.email, copy_sent: b.send_copy === true },
    }));
    await stubCompanySettings(manager, { allow_deposits: false });

    const title = `${customer.tag} Awaiting from a manager`;
    await startNewQuote(manager, customer, title, { name: `${customer.tag} Pool pump`, dollars: "640.00" });
    const inserted = quoteInsert(manager);
    await chooseSaveMenu(manager, "Mark as Awaiting Response");
    expect((await inserted).status(), "Mark as Awaiting Response did not insert").toBe(201);
    await manager.waitForURL(/\/quotes(\?|$)/, { timeout: 30_000 });

    const quote = await one<QuoteState & { quote_number: number | null }>(
      owner,
      `quotes?select=${QUOTE_STATE},quote_number&customer_id=eq.${customer.id}`,
      "quote saved by Mark as Awaiting Response",
    );
    expect(quote.status).toBe("sent");
    expect(quote.sent_at, "Mark as Awaiting Response did not stamp sent_at").not.toBeNull();
    expect(quote.subject).toBe(title);
    expect(out.count("send-quote-email"), "Mark as Awaiting Response emailed the customer").toBe(0);
    expect(out.count("send-document-sms"), "Mark as Awaiting Response texted the customer").toBe(0);
    expect(out.count("send-transactional-email")).toBe(0);

    // The manager seat can deliver it: More > Email on the quote page.
    await manager.goto(`/quotes/${quote.id}`);
    await quotePageReady(manager, title);
    await settle(manager);
    await quoteMoreButton(manager).click();
    await manager.getByRole("menuitem", { name: "Email", exact: true }).click();
    const dialog = manager.getByRole("dialog");
    await expect(dialog.getByRole("heading", { level: 2 })).toContainText(`to ${customer.name}`);
    await dialog.getByRole("button", { name: "Send Email" }).click();
    await expect.poll(() => out.count("send-quote-email"), { timeout: 30_000 }).toBe(1);
    expect(out.bodies("send-quote-email")[0]).toMatchObject({ quote_id: quote.id, send_copy: false });
    await expect(dialog).toBeHidden({ timeout: 15_000 });
  });

  test("the portal API hides drafts and internal notes, records a view, gates declines, and lets the homeowner approve", async ({
    signedIn: page,
  }) => {
    test.fail(
      test.info().project.name === "chromium",
      "Known bug T-quote-delivery-deposits-portal-31: the quote page badges a viewed quote Draft (the client-portal checks for internal notes, drafts, declines and approve pass once client-portal from fix/portal is deployed)",
    );
    test.setTimeout(180_000);
    const out = await Outbound.install(page);
    const customer = await seedCustomer(page);
    const token = await seedPortalToken(page, customer);
    const secret = `E2E-SECRET-${customer.tag}`;
    await stubCompanySettings(page, { allow_deposits: false });

    // 1. An internal note typed on the create form of a quote saved as sent.
    const formTitle = `${customer.tag} Notes from the form`;
    await startNewQuote(page, customer, formTitle, { name: `${customer.tag} Tile repair`, dollars: "450.00" });
    await page.getByPlaceholder("Leave an internal note for yourself or a team member").fill(`${secret} form`);
    const inserted = quoteInsert(page);
    await chooseSaveMenu(page, "Mark as Awaiting Response");
    expect((await inserted).status()).toBe(201);
    const formQuote = await one<QuoteState>(
      page,
      `quotes?select=${QUOTE_STATE}&customer_id=eq.${customer.id}&subject=eq.${encodeURIComponent(formTitle)}`,
      "create-form quote",
    );
    expect(formQuote.status).toBe("sent");
    expect(formQuote.internal_notes, "the create form did not save the internal note").toBe(`${secret} form`);

    // 2. An internal note typed into the quote page's Notes editor.
    const editorQuote = await seedQuote(page, customer, {
      status: "sent",
      sent_at: nowIso(),
      amount_total: 18000,
      subject: `${customer.tag} Notes from the editor`,
    });
    await page.goto(`/quotes/${editorQuote.id}`);
    await quotePageReady(page, editorQuote.subject);
    await vis(page.getByRole("heading", { name: "Notes", exact: true }))
      .first()
      .locator("xpath=following-sibling::button[1]")
      .click();
    const notes = page.getByPlaceholder("Leave an internal note...");
    await notes.fill(`${secret} editor`);
    const patched = page.waitForResponse(
      (r) => r.request().method() === "PATCH" && /\/rest\/v1\/quotes(\?|$)/.test(r.url()),
      { timeout: 30_000 },
    );
    await notes.locator("xpath=following-sibling::div[1]").getByRole("button", { name: "Save", exact: true }).click();
    expect((await patched).status(), "the Notes editor's save was rejected").toBeLessThan(300);
    await expect(vis(page.getByText(`${secret} editor`, { exact: true })).first()).toBeVisible();
    const editorRow = await one<QuoteState>(page, `quotes?select=${QUOTE_STATE}&id=eq.${editorQuote.id}`, "editor quote");
    expect(editorRow.internal_notes).toBe(`${secret} editor`);

    // 3. An unsent draft, and a quote the office already approved.
    const draft = await seedQuote(page, customer, { status: "draft", amount_total: 5000, subject: `${customer.tag} Unsent draft` });
    const approved = await seedQuote(page, customer, {
      status: "approved",
      sent_at: nowIso(),
      approved_at: nowIso(),
      amount_total: 9000,
      subject: `${customer.tag} Already approved`,
    });

    // list_quotes
    const list = await invokeFunction(page, "client-portal", { token, action: "list_quotes" });
    expect(list.status, `list_quotes: ${list.body.slice(0, 300)}`).toBe(200);
    const listed = ((asObject(list.json).quotes as Array<{ id: string }> | undefined) ?? []).map((q) => q.id);
    expect(listed).toEqual(expect.arrayContaining([formQuote.id, editorQuote.id, approved.id]));
    expect
      .soft(listed, "list_quotes hands the homeowner a draft the office never sent (no status filter, client-portal/index.ts:939-944)")
      .not.toContain(draft.id);

    // get_quote on both noted quotes
    for (const q of [formQuote, editorRow]) {
      const read = await invokeFunction(page, "client-portal", { token, action: "get_quote", quote_id: q.id });
      expect(read.status, `get_quote: ${read.body.slice(0, 300)}`).toBe(200);
      const served = asObject(asObject(read.json).quote);
      expect(served.id).toBe(q.id);
      expect
        .soft("internal_notes" in served, `get_quote returned internal_notes to the portal link holder: "${String(served.internal_notes)}"`)
        .toBe(false);
      expect.soft(read.body, "the office's internal note reached the homeowner's browser").not.toContain(secret);
      expect.soft("created_by" in served, "get_quote returned created_by (an office user id) to the homeowner").toBe(false);

      expect(served.status, "opening a sent quote in the portal must record the view").toBe("viewed");
      expect(served.viewed_at, "the response says viewed with no viewed_at").toBeTruthy();
      await expect
        .poll(async () => (await rows<QuoteState>(page, `quotes?select=status,viewed_at&id=eq.${q.id}`))[0]?.status, {
          timeout: 15_000,
        })
        .toBe("viewed");
      const viewedRow = await one<QuoteState>(page, `quotes?select=${QUOTE_STATE}&id=eq.${q.id}`, "viewed quote");
      expect(viewedRow.viewed_at, "viewed_at was not written").not.toBeNull();
    }

    const draftRead = await invokeFunction(page, "client-portal", { token, action: "get_quote", quote_id: draft.id });
    expect.soft(draftRead.status, "get_quote serves a draft the office never sent").toBe(404);

    // The office's own page for a quote the homeowner has opened.
    await page.goto(`/quotes/${editorQuote.id}`);
    await quotePageReady(page, editorQuote.subject);
    await expect
      .soft(
        vis(page.getByText(/^● /)).first(),
        "QuoteDetail's statusConfig has no 'viewed', so a quote the homeowner opened is badged Draft on its own page",
      )
      .not.toHaveText("● Draft");

    // decline_quote on the draft
    const declineDraft = await invokeFunction(page, "client-portal", {
      token,
      action: "decline_quote",
      quote_id: draft.id,
      reason: `${customer.tag} not interested`,
    });
    expect.soft(declineDraft.status, `decline_quote accepted a draft the homeowner was never sent: ${declineDraft.body.slice(0, 200)}`).toBeGreaterThanOrEqual(400);
    const draftAfter = await one<QuoteState>(page, `quotes?select=${QUOTE_STATE}&id=eq.${draft.id}`, "draft after decline");
    expect.soft(draftAfter.status, "a draft was moved to declined through the portal").toBe("draft");

    // decline_quote on an approved quote
    const declineApproved = await invokeFunction(page, "client-portal", {
      token,
      action: "decline_quote",
      quote_id: approved.id,
      reason: `${customer.tag} changed my mind`,
    });
    expect(declineApproved.status, declineApproved.body.slice(0, 300)).toBe(409);
    expect(asObject(declineApproved.json).code).toBe("not_declinable");
    const approvedAfter = await one<QuoteState>(page, `quotes?select=${QUOTE_STATE}&id=eq.${approved.id}`, "approved quote");
    expect(approvedAfter.status, "a refused decline still changed the quote").toBe("approved");

    // The email and SMS both promise the link lets the client "view and
    // approve" the quote. approve_quote records it from sent or viewed.
    const approve = await invokeFunction(page, "client-portal", { token, action: "approve_quote", quote_id: formQuote.id });
    expect
      .soft(approve.status, `the homeowner has no way to approve a quote through the portal: ${approve.body.slice(0, 200)}`)
      .toBe(200);
    const formAfter = await one<QuoteState>(page, `quotes?select=${QUOTE_STATE}&id=eq.${formQuote.id}`, "form quote after approve");
    expect.soft(formAfter.status, "nothing the homeowner can do sets a quote to approved").toBe("approved");

    expect(out.count("send-quote-email") + out.count("send-document-sms") + out.count("send-transactional-email")).toBe(0);
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 2. Both layouts: texting a quote, the portal screen, Stripe Checkout
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("quote delivery, portal and checkout (desktop and phone)", () => {
  test("texting a draft from its page sends one stubbed SMS and the page marks the quote sent", async ({
    signedIn: page,
  }) => {
    test.setTimeout(120_000);
    const out = await Outbound.install(page);
    const customer = await seedCustomer(page);
    const quote = await seedQuote(page, customer, {
      status: "draft",
      amount_total: 15000,
      subject: `${customer.tag} Text me the quote`,
    });
    await seedLines(page, customer, quote.id, [{ description: "Chlorinator: replace", quantity: 1, unit_amount: 15000 }]);

    await page.goto(`/quotes/${quote.id}`);
    await quotePageReady(page, quote.subject);
    await settle(page);

    if (isPhone(page)) {
      // Phone: both sends live in More, and the bar's primary action for a
      // draft is Send Quote, which opens the SMS dialog.
      await quoteMoreButton(page).click();
      await expect(page.getByRole("menuitem", { name: "Email", exact: true })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: "Send Text", exact: true })).toBeVisible();
      await page.keyboard.press("Escape");
      await vis(page.getByRole("button", { name: "Send Quote" })).first().click();
    } else {
      await quoteMoreButton(page).click();
      await page.getByRole("menuitem", { name: "Send Text", exact: true }).click();
    }

    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { level: 2 })).toHaveText(
      `Send quote #${quoteLabel(quote)} to ${customer.name} as a text message`,
    );
    await expect(dialog.getByText(customer.phone, { exact: true })).toBeVisible();

    const statusWrite = page.waitForResponse(
      (r) => r.request().method() === "PATCH" && /\/rest\/v1\/quotes(\?|$)/.test(r.url()),
      { timeout: 30_000 },
    );
    await dialog.getByRole("button", { name: "Send", exact: true }).click();
    await expect.poll(() => out.count("send-document-sms"), { timeout: 30_000 }).toBe(1);

    const [sms] = out.bodies("send-document-sms");
    expect(sms).toMatchObject({
      doc_type: "quote",
      doc_id: quote.id,
      phone: customer.phone,
      origin: new URL(page.url()).origin,
    });
    expect(String(sms.message)).toContain(customer.name.split(" ")[0]);

    // The server-side flip is stubbed away; this is the browser's own write.
    expect((await statusWrite).status(), "the page's status update was rejected").toBeLessThan(300);
    await expect
      .poll(async () => (await rows<QuoteState>(page, `quotes?select=status&id=eq.${quote.id}`))[0]?.status, {
        timeout: 15_000,
      })
      .toBe("sent");
    const after = await one<QuoteState>(page, `quotes?select=${QUOTE_STATE}&id=eq.${quote.id}`, "texted quote");
    expect(after.sent_at, "the page marked the quote sent without sent_at").not.toBeNull();
    await expect(dialog).toBeHidden({ timeout: 15_000 });

    expect(out.count("send-document-sms"), "the quote was texted more than once").toBe(1);
    expect(out.count("send-quote-email") + out.count("send-transactional-email")).toBe(0);
  });

  test("the portal quote screen: no deposit intent on a declined quote, readable lines and totals, approve and decline, print", async ({
    signedIn: page,
  }) => {
    test.fail(
      true,
      "Known bug T-quote-delivery-deposits-portal-32, T-quote-delivery-deposits-portal-33: the portal shows the raw '[OPTIONAL] ' prefix and an id-prefix quote number, never shows discount or tax, and files a declined quote under Awaiting Response",
    );
    test.setTimeout(150_000);
    const out = await Outbound.install(page);
    const customer = await seedCustomer(page);
    const token = await seedPortalToken(page, customer);

    // 40000 of lines (the optional heater is excluded), less a 4000 discount,
    // plus 10% tax = 39600. A 25% deposit of that is 9900.
    const declined = await seedQuote(page, customer, {
      status: "declined",
      sent_at: nowIso(),
      declined_at: nowIso(),
      subject: `${customer.tag} Pump and heater`,
      amount_total: 39600,
      discount_amount: 4000,
      tax_rate: 10,
      deposit_mode: "deposit",
      deposit_type: "percent",
      deposit_value: 25,
    });
    await seedLines(page, customer, declined.id, [
      { description: "Pump motor: 1.5 HP install", quantity: 1, unit_amount: 40000 },
      { description: "[OPTIONAL] Heater: upgrade", quantity: 1, unit_amount: 15000 },
    ]);
    const open = await seedQuote(page, customer, {
      status: "sent",
      sent_at: nowIso(),
      subject: `${customer.tag} Quarterly filter clean`,
      amount_total: 12500,
    });
    await seedLines(page, customer, open.id, [{ description: "Filter clean: quarterly", quantity: 1, unit_amount: 12500 }]);
    const draft = await seedQuote(page, customer, { status: "draft", subject: `${customer.tag} Office draft`, amount_total: 5000 });

    // A stubbed client secret makes Elements throw; nothing from Stripe loads.
    await page.route(/^https:\/\/js\.stripe\.com\//, (route) => route.abort());
    await page.addInitScript(() => {
      const w = window as unknown as { __e2ePrints: number };
      w.__e2ePrints = 0;
      window.print = () => {
        w.__e2ePrints += 1;
      };
    });

    await page.goto(`/portal/${token}?quote=${declined.id}`);
    await expect(page.getByRole("heading", { name: declined.subject, exact: true })).toBeVisible({ timeout: 30_000 });
    // QuoteView asks for an intent the moment get_quote lands, if it is going to.
    await waitUntil(() => out.count("client-portal", "create_deposit_payment_intent") > 0, 5_000);

    const intents = out.bodies("client-portal", "create_deposit_payment_intent");
    expect
      .soft(
        intents.length,
        "the portal requested a Stripe deposit intent for a DECLINED quote (no status gate in QuoteView or create_deposit_payment_intent)",
      )
      .toBe(0);
    for (const body of intents) {
      expect(body.quote_id).toBe(declined.id);
      expect(body.token).toBe(token);
      expect
        .soft(
          body.payment_method_type,
          "create_deposit_payment_intent was requested with no payment_method_type, so the server builds a card intent with the surcharge while the page shows the base amount",
        )
        .toBeTruthy();
    }

    // Line items
    await expect(page.getByText("Heater: upgrade", { exact: false }).first()).toBeVisible();
    await expect
      .soft(page.getByText("[OPTIONAL]", { exact: false }), "line items are shown to the homeowner with the raw '[OPTIONAL] ' storage prefix")
      .toHaveCount(0);

    // Heading number
    if (declined.quote_number !== null) {
      await expect
        .soft(
          page.getByText(new RegExp(`^Quote #0*${declined.quote_number}$`)),
          `the portal heading shows Quote #${idPrefix(declined.id)} (an id prefix) while the email and the office call it quote ${declined.quote_number}`,
        )
        .toBeVisible({ timeout: 5_000 });
    }

    // Totals
    await expect(page.getByText(usd(39600), { exact: true }).first()).toBeVisible();
    await expect
      .soft(page.getByText(/discount/i).first(), "the portal never shows the quote's discount, so the lines do not add up to the Total")
      .toBeVisible({ timeout: 5_000 });
    await expect
      .soft(page.getByText(/\btax\b/i).first(), "the portal never shows the quote's tax, so the lines do not add up to the Total")
      .toBeVisible({ timeout: 5_000 });

    // Print
    await page.getByRole("button", { name: "Download PDF" }).click();
    expect(
      await page.evaluate(() => (window as unknown as { __e2ePrints: number }).__e2ePrints),
      "Download PDF did not call window.print",
    ).toBe(1);

    // The list
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Your quotes" })).toBeVisible({ timeout: 30_000 });
    const card = (q: SeededQuote) =>
      page.getByText(
        new RegExp(`^Quote #(${idPrefix(q.id)}${q.quote_number !== null ? `|0*${q.quote_number}` : ""})$`),
      );
    await expect(card(open)).toBeVisible();
    await expect.soft(card(draft), "the homeowner's quote list shows a draft the office never sent").toHaveCount(0);
    const awaiting = page
      .getByRole("heading", { name: "Awaiting Response", exact: true })
      .locator("xpath=ancestor::section[1]");
    await expect
      .soft(awaiting.getByText(new RegExp(`^Quote #(${idPrefix(declined.id)}|0*${declined.quote_number ?? "x"})$`)), "a quote the homeowner DECLINED is listed under 'Awaiting Response'")
      .toHaveCount(0);

    // A sent quote with no deposit: the homeowner is told they can approve it.
    await card(open).click();
    await expect(page.getByRole("heading", { name: open.subject, exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(usd(12500), { exact: true }).first()).toBeVisible();
    await expect
      .soft(page.getByRole("button", { name: /approve|accept/i }), "the portal quote screen has no Approve control although the email and SMS promise one")
      .not.toHaveCount(0);
    await expect
      .soft(page.getByRole("button", { name: /decline/i }), "the portal quote screen has no Decline control (decline_quote has no caller)")
      .not.toHaveCount(0);

    // Counted by quote id: the dev build's StrictMode loads the declined quote
    // twice, so a second intent for IT can land after `intents` was read.
    expect(
      out.bodies("client-portal", "create_deposit_payment_intent").filter((b) => b.quote_id === open.id),
      "a quote with no deposit requested a deposit intent",
    ).toEqual([]);
    expect(out.count("client-portal", "confirm_deposit_payment")).toBe(0);
  });

  test("the portal deposit panel asks for a deposit only on an open quote and says why a closed one owes none", async ({
    signedIn: page,
  }) => {
    test.setTimeout(150_000);
    const out = await Outbound.install(page);
    const customer = await seedCustomer(page);
    const token = await seedPortalToken(page, customer);
    // A 25% deposit of $400.00 on each; only the status differs.
    const deposit = { amount_total: 40000, deposit_mode: "deposit", deposit_type: "percent", deposit_value: 25 };
    const open = await seedQuote(page, customer, {
      ...deposit,
      status: "sent",
      sent_at: nowIso(),
      subject: `${customer.tag} Open deposit`,
    });
    const declined = await seedQuote(page, customer, {
      ...deposit,
      status: "declined",
      sent_at: nowIso(),
      declined_at: nowIso(),
      subject: `${customer.tag} Declined deposit`,
    });
    const converted = await seedQuote(page, customer, {
      ...deposit,
      status: "converted",
      sent_at: nowIso(),
      converted_at: nowIso(),
      subject: `${customer.tag} Converted deposit`,
    });
    await page.route(/^https:\/\/js\.stripe\.com\//, (route) => route.abort());

    // Positive control: an open quote with its deposit outstanding asks for an
    // intent, so the absences below mean something.
    await page.goto(`/portal/${token}?quote=${open.id}`);
    await expect(page.getByRole("heading", { name: open.subject, exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(vis(page.getByText("Deposit due", { exact: true })).first()).toBeVisible();
    await expect(vis(page.getByText(usd(10000), { exact: true })).first()).toBeVisible();
    await expect
      .poll(() => out.bodies("client-portal", "create_deposit_payment_intent").filter((b) => b.quote_id === open.id).length, {
        timeout: 15_000,
      })
      .toBeGreaterThan(0);

    for (const [quote, says] of [
      [declined, /You declined this quote, so no deposit is due/],
      [converted, /already been turned into a job, so no deposit is due/],
    ] as const) {
      await page.goto(`/portal/${token}?quote=${quote.id}`);
      await expect(page.getByRole("heading", { name: quote.subject, exact: true })).toBeVisible({ timeout: 30_000 });
      await expect.soft(vis(page.getByText(says)).first(), `a ${quote.status} quote does not say why no deposit is due`).toBeVisible();
      await sleep(2_500);
      await expect.soft(vis(page.getByText("Deposit due", { exact: true })), `a ${quote.status} quote shows Deposit due`).toHaveCount(0);
      await expect.soft(vis(page.getByText("Preparing secure payment…")), `a ${quote.status} quote spins for a payment`).toHaveCount(0);
      expect
        .soft(
          out.bodies("client-portal", "create_deposit_payment_intent").filter((b) => b.quote_id === quote.id),
          `the portal requested a deposit intent for a ${quote.status} quote`,
        )
        .toEqual([]);
    }
    expect(out.count("client-portal", "confirm_deposit_payment")).toBe(0);
  });

  test("a manager charges part of a card deposit through a stubbed Stripe Checkout", async ({
    signedIn: owner,
    signedInAsManager: manager,
  }) => {
    test.fail(
      true,
      "Known bug T-quote-delivery-deposits-portal-25, T-quote-delivery-deposits-portal-26: Collect Deposit ignores Name on card, Save card and Change, loses the card fee after in-app navigation, and the phone quote page has no way to reach it",
    );
    test.setTimeout(150_000);
    await Outbound.install(owner);
    const out = await Outbound.install(manager);
    const customer = await seedCustomer(owner);
    const quote = await seedQuote(owner, customer, {
      status: "sent",
      sent_at: nowIso(),
      subject: `${customer.tag} Card deposit`,
      amount_total: 40000,
      deposit_mode: "deposit",
      deposit_type: "percent",
      deposit_value: 25,
    });

    await stubCompanySettings(manager, { cc_surcharge_pct: 3 });
    await manager
      .context()
      .route(/^https:\/\/checkout\.stripe\.com\//, (route) =>
        route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>Checkout stub</title>" }),
      );

    await manager.goto(`/quotes/${quote.id}`);
    await quotePageReady(manager, quote.subject);

    if (isPhone(manager)) {
      const inBar = await vis(manager.getByRole("button", { name: /collect d/i })).count();
      await quoteMoreButton(manager).click();
      await manager.getByRole("menuitem").first().waitFor();
      const inMenu = await manager.getByRole("menuitem", { name: /collect/i }).count();
      await manager.keyboard.press("Escape");
      expect
        .soft(
          inBar + inMenu,
          "the phone quote page has no Collect Deposit control in its sticky bar or More menu; the office can only reach it by typing the URL",
        )
        .toBeGreaterThan(0);
      await manager.goto(`/quotes/${quote.id}/collect-deposit`);
      await collectDepositReady(manager, customer);
    } else {
      await manager.getByRole("button", { name: "Collect D." }).click();
      await manager.waitForURL(new RegExp(`/quotes/${quote.id}/collect-deposit$`), { timeout: 30_000 });
      // Arriving from the quote page: QuoteDetail and DocumentCompanyHeader
      // cache ["company-settings"] with narrow selects, and CollectDeposit
      // reads the same key expecting `*` (cc_surcharge_pct above all). Checked
      // softly here, then the page is reloaded so the charge itself runs on a
      // fresh read either way.
      const arrived = await manager
        .getByRole("heading", { name: `Collect Deposit for ${customer.name}` })
        .waitFor({ timeout: 20_000 })
        .then(() => true)
        .catch(() => false);
      expect
        .soft(arrived, "Collect Deposit did not render after in-app navigation from the quote page")
        .toBe(true);
      if (arrived) {
        await chooseMethod(manager, /^Credit\/debit card/);
        await expect
          .soft(
            manager.getByText("includes 3% card fee"),
            "after in-app navigation from the quote page, Collect Deposit shows no card fee: it reuses the quote page's narrow ['company-settings'] cache entry, which has no cc_surcharge_pct",
          )
          .toBeVisible({ timeout: 5_000 });
      }
      await manager.reload();
      await collectDepositReady(manager, customer);
    }

    await expect(depositCells(manager).outstanding).toHaveText(usd(10000));
    await chooseMethod(manager, /^Credit\/debit card/);
    await manager.locator('tbody input[type="number"]').fill("40");

    // 4000 of base + 3% = 4120
    await expect(manager.getByText(usd(4120), { exact: true }).first()).toBeVisible();
    await expect(manager.getByText("includes 3% card fee")).toBeVisible();
    await expect(manager.getByText("Credit Card Processing Fee (3%)")).toBeVisible();

    // The card form's own controls.
    const typedName = `${customer.tag} Cardholder`;
    await manager.getByPlaceholder("Name on card").fill(typedName);
    const saveCard = manager.getByRole("checkbox", { name: "Save card for future use" });
    await saveCard.click();
    await expect(saveCard).toBeChecked();
    const dialogsBefore = await manager.getByRole("dialog").count();
    await manager.getByRole("button", { name: "Change", exact: true }).click();
    const dialogsOpened = (await manager.getByRole("dialog").count()) - dialogsBefore;
    const addressEditors = dialogsOpened + (await manager.getByRole("textbox", { name: /address|street/i }).count());
    expect.soft(addressEditors, "the billing address 'Change' link does nothing").toBeGreaterThan(0);
    if (dialogsOpened > 0) await manager.keyboard.press("Escape");

    const popup = manager.context().waitForEvent("page", { timeout: 30_000 });
    await manager.getByRole("button", { name: `Charge ${usd(4120)}`, exact: true }).click();
    await expect.poll(() => out.count("collect-deposit"), { timeout: 30_000 }).toBe(1);

    const [charge] = out.bodies("collect-deposit");
    expect(charge).toMatchObject({
      quote_id: quote.id,
      amount_cents: 4000,
      payment_method_type: "card",
      customer_email: customer.email,
      description: `Deposit for Quote #${idPrefix(quote.id)}`,
    });
    expect(charge.action, "the card charge went down the manual-record path").toBeUndefined();
    expect.soft(charge.customer_name, "the name typed into 'Name on card' is never sent").toBe(typedName);
    expect
      .soft(
        [charge.save_card, charge.save_method, charge.setup_future_usage].some(Boolean),
        "'Save card for future use' was ticked but nothing in the charge request asks to save it",
      )
      .toBe(true);

    const checkout = await popup;
    await checkout.waitForURL(/^https:\/\/checkout\.stripe\.com\/c\/pay\/cs_test_e2e/, { timeout: 15_000 });
    await checkout.close();

    // Nothing is recorded until Stripe says so, and Stripe was never asked.
    expect(await rows<InvoiceRow>(owner, `invoices?select=id&customer_id=eq.${customer.id}`)).toEqual([]);
    const after = await one<QuoteState>(owner, `quotes?select=${QUOTE_STATE}&id=eq.${quote.id}`, "charged quote");
    expect(after.deposit_paid_cents, "opening a checkout credited the deposit ledger").toBe(0);
    expect(out.count("collect-deposit", "record_manual_deposit")).toBe(0);
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 3. Deposits in the office (desktop): manual records, receipts, holds, jobs
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("deposits in the office (desktop)", () => {
  test.skip(({ isMobile }) => isMobile, "Collect Deposit has no phone entry point; the phone path is covered by the checkout test.");

  test("a cash deposit writes one paid invoice, credits the quote, refuses a second, and shows on the quote page", async ({
    signedIn: page,
  }) => {
    test.setTimeout(150_000);
    const out = await Outbound.install(page);
    const customer = await seedCustomer(page);
    const quote = await seedQuote(page, customer, {
      status: "sent",
      sent_at: nowIso(),
      subject: `${customer.tag} Resurface deposit`,
      amount_total: 40000,
      deposit_mode: "deposit",
      deposit_type: "percent",
      deposit_value: 25,
    });

    await stubCompanySettings(page, {
      cc_surcharge_pct: 0,
      accept_online_quote_deposits: true,
      allow_deposits: true,
    });
    const net = NetworkWatcher.attach(page);
    const writes = watchMoneyWrites(page);

    const holdsRead = page.waitForRequest(
      (r) => r.method() === "POST" && r.url().includes("/rest/v1/rpc/quote_deposit_holds_in_flight"),
      { timeout: 30_000 },
    );
    await page.goto(`/quotes/${quote.id}/collect-deposit`);
    const holdsRequest = await holdsRead.catch(() => null);
    expect(
      holdsRequest,
      "Collect Deposit never sent rpc/quote_deposit_holds_in_flight: the read failed in the browser before any request went out",
    ).not.toBeNull();
    expect(asObject(holdsRequest!.postDataJSON()).p_quote_id, "the in-flight holds read asked about another quote").toBe(quote.id);
    await collectDepositReady(page, customer);

    await expect(page.getByRole("columnheader", { name: "Required Deposit" })).toBeVisible();
    const cells = depositCells(page);
    await expect(cells.total).toHaveText(usd(40000));
    await expect(cells.required).toHaveText(usd(10000));
    await expect(cells.paid).toHaveText(usd(0));
    await expect(cells.outstanding).toHaveText(usd(10000));

    // Name on card, the billing Change link and Save card must not write or charge anything.
    writes.length = 0;
    const nameOnCard = page.getByPlaceholder("Name on card");
    await expect(nameOnCard).toHaveValue(customer.name);
    await nameOnCard.fill(`${customer.tag} Cardholder`);
    await page.getByRole("button", { name: "Change", exact: true }).click();
    await page.getByRole("checkbox", { name: "Save card for future use" }).click();
    await settle(page, 3_000);
    expect(writes, "a card-form control wrote or charged something").toEqual([]);
    expect(out.calls.filter((c) => c.stubbed || c.fn === "collect-deposit")).toEqual([]);

    await chooseMethod(page, "Cash");
    await expect(page.getByText("This will create a manual payment record. No online charge will be processed.")).toBeVisible();

    const recorded = page.waitForResponse(
      (r) => r.request().method() === "POST" && r.url().includes("/functions/v1/collect-deposit"),
      { timeout: 45_000 },
    );
    await page.getByRole("button", { name: "Save Payment" }).click();
    const response = await recorded;
    expect(response.status(), `record_manual_deposit failed: ${(await response.text()).slice(0, 300)}`).toBe(200);
    await page.waitForURL(new RegExp(`/quotes/${quote.id}$`), { timeout: 30_000 });

    const manual = out.bodies("collect-deposit", "record_manual_deposit");
    expect(manual).toHaveLength(1);
    expect(manual[0]).toMatchObject({ quote_id: quote.id, amount_cents: 10000, payment_method: "cash" });
    expect(out.count("collect-deposit"), "Save Payment also opened a Stripe checkout").toBe(1);

    const invoices = await rows<InvoiceRow>(
      page,
      `invoices?select=id,status,amount_due,amount_paid,description&customer_id=eq.${customer.id}`,
    );
    expect(invoices, "Save Payment did not write exactly one invoice").toHaveLength(1);
    expect(invoices[0]).toMatchObject({
      status: "paid",
      amount_due: 10000,
      amount_paid: 10000,
      description: `Deposit for Quote #${idPrefix(quote.id)}`,
    });
    const lines = await rows<{ amount: number; quantity: number; unit_amount: number }>(
      page,
      `invoice_line_items?select=amount,quantity,unit_amount&invoice_id=eq.${invoices[0].id}`,
    );
    expect(lines, "the deposit invoice has no single line item").toHaveLength(1);
    expect(lines[0]).toMatchObject({ amount: 10000, unit_amount: 10000 });
    expect(Number(lines[0].quantity)).toBe(1);

    let ledger = await one<QuoteState>(page, `quotes?select=${QUOTE_STATE}&id=eq.${quote.id}`, "deposit quote");
    expect(ledger.deposit_paid_cents, "the quote's deposit ledger was not credited").toBe(10000);
    expect(ledger.status, "recording a deposit changed the quote's status").toBe("sent");

    // The server refuses to take the deposit twice.
    const again = await invokeFunction(page, "collect-deposit", {
      action: "record_manual_deposit",
      quote_id: quote.id,
      amount_cents: 1,
      payment_method: "cash",
    });
    expect(again.status, `a second deposit was accepted: ${again.body.slice(0, 300)}`).toBe(409);
    expect(await rows<InvoiceRow>(page, `invoices?select=id&customer_id=eq.${customer.id}`)).toHaveLength(1);
    ledger = await one<QuoteState>(page, `quotes?select=${QUOTE_STATE}&id=eq.${quote.id}`, "deposit quote after refusal");
    expect(ledger.deposit_paid_cents).toBe(10000);

    // The quote page reads it back.
    await quotePageReady(page, quote.subject);
    await expect(valueBeside(page, "Required Deposit")).toHaveText(usd(10000));
    await expect(valueBeside(page, "Deposit Paid")).toHaveText(usd(10000));
    await expect(vis(page.getByText("✓ Deposit Complete")).first()).toBeVisible();

    const schema = net.schemaFailures().filter((f) => DEPOSIT_TABLES.some((t) => f.startsWith(`${t}:`)));
    expect(schema, schema.join("\n")).toEqual([]);
  });

  test("a manual deposit on a declined quote is refused", async ({ signedIn: page }) => {
    test.fail(
      test.info().project.name === "chromium",
      "Known bug T-quote-delivery-deposits-portal-27: collect-deposit records a paid deposit against a declined quote",
    );
    test.setTimeout(120_000);
    const out = await Outbound.install(page);
    const customer = await seedCustomer(page);
    const quote = await seedQuote(page, customer, {
      status: "declined",
      sent_at: nowIso(),
      declined_at: nowIso(),
      subject: `${customer.tag} Declined deposit`,
      amount_total: 40000,
      deposit_mode: "deposit",
      deposit_type: "percent",
      deposit_value: 25,
    });
    await stubCompanySettings(page, { cc_surcharge_pct: 0 });

    await page.goto(`/quotes/${quote.id}`);
    await quotePageReady(page, quote.subject);
    await expect
      .soft(vis(page.getByRole("button", { name: "Collect D." })), "Collect Deposit is offered on a quote the homeowner declined")
      .toHaveCount(0);

    await page.goto(`/quotes/${quote.id}/collect-deposit`);
    await collectDepositReady(page, customer);
    await chooseMethod(page, "Cash");

    const recorded = page.waitForResponse(
      (r) => r.request().method() === "POST" && r.url().includes("/functions/v1/collect-deposit"),
      { timeout: 45_000 },
    );
    await page.getByRole("button", { name: "Save Payment" }).click();
    const response = await recorded;
    expect
      .soft(response.status(), "collect-deposit recorded a paid deposit against a DECLINED quote (loadDepositState never reads quotes.status)")
      .toBeGreaterThanOrEqual(400);
    expect(out.count("collect-deposit", "record_manual_deposit")).toBe(1);

    const invoices = await rows<InvoiceRow>(page, `invoices?select=id,amount_paid,description&customer_id=eq.${customer.id}`);
    expect(invoices, "a paid deposit invoice was written for a declined quote").toEqual([]);
    const after = await one<QuoteState>(page, `quotes?select=${QUOTE_STATE}&id=eq.${quote.id}`, "declined quote");
    expect(after.deposit_paid_cents, "a declined quote's deposit ledger was credited").toBe(0);
    expect(after.status).toBe("declined");
  });

  test("Save & Email Receipt sends the receipt for the amount that was recorded", async ({ signedIn: page }) => {
    test.setTimeout(120_000);
    const out = await Outbound.install(page);
    const customer = await seedCustomer(page);
    const quote = await seedQuote(page, customer, {
      status: "sent",
      sent_at: nowIso(),
      subject: `${customer.tag} Receipt deposit`,
      amount_total: 20000,
      deposit_mode: "deposit",
      deposit_type: "percent",
      deposit_value: 25,
    });
    out.respond("send-payment-receipt", () => ({
      status: 200,
      json: { success: true, suppressed: false, recipient: customer.email },
    }));
    await stubCompanySettings(page, { cc_surcharge_pct: 0 });

    await page.goto(`/quotes/${quote.id}/collect-deposit`);
    await collectDepositReady(page, customer);
    await expect(depositCells(page).outstanding).toHaveText(usd(5000));

    await chooseMethod(page, "Check");
    const recorded = page.waitForResponse(
      (r) => r.request().method() === "POST" && r.url().includes("/functions/v1/collect-deposit"),
      { timeout: 45_000 },
    );
    await page.getByRole("button", { name: "Save & Email Receipt" }).click();
    const response = await recorded;
    expect(response.status(), `record_manual_deposit failed: ${(await response.text()).slice(0, 300)}`).toBe(200);
    expect(out.bodies("collect-deposit", "record_manual_deposit")[0]).toMatchObject({
      quote_id: quote.id,
      amount_cents: 5000,
      payment_method: "check",
    });

    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { level: 2 })).toHaveText(`Payment receipt sent to ${customer.name}`, { timeout: 30_000 });
    const invoice = await one<InvoiceRow>(
      page,
      `invoices?select=id,status,amount_due,amount_paid,description&customer_id=eq.${customer.id}`,
      "receipted deposit invoice",
    );
    expect(invoice.amount_paid).toBe(5000);

    const message = await dialog.locator("#receipt-body").inputValue();
    expect.soft(message, "the receipt email the office is about to send does not state the amount recorded").toContain(usd(5000));
    expect.soft(message, "the receipt email says the homeowner paid $0.00").not.toContain("$0.00");

    await dialog.getByRole("button", { name: "Send Email" }).click();
    await expect.poll(() => out.count("send-payment-receipt"), { timeout: 30_000 }).toBe(1);
    const [receipt] = out.bodies("send-payment-receipt");
    expect(receipt.invoice_id, "the receipt was sent for a different invoice").toBe(invoice.id);
    expect(receipt.payment_method).toBe("Check");
    expect(
      receipt.amount_cents,
      `the receipt tells the homeowner ${usd(Number(receipt.amount_cents))} while the recorded invoice holds ${usd(invoice.amount_paid)} (CollectDeposit.tsx:585 sends chargeAmountCents after the refetch zeroed it)`,
    ).toBe(invoice.amount_paid);
  });

  test("the quote page and Collect Deposit agree on what has been paid", async ({ signedIn: page }) => {
    test.fail(
      test.info().project.name === "chromium",
      "Known bug T-quote-delivery-deposits-portal-29: the quote page reads quotes.deposit_paid_cents alone and misses a paid deposit invoice",
    );
    test.setTimeout(120_000);
    await Outbound.install(page);
    const customer = await seedCustomer(page);
    const quote = await seedQuote(page, customer, {
      status: "sent",
      sent_at: nowIso(),
      subject: `${customer.tag} Ledger behind invoices`,
      amount_total: 40000,
      deposit_mode: "deposit",
      deposit_type: "percent",
      deposit_value: 25,
    });
    // A deposit invoice with the ledger credit lost: the state every deposit
    // route documents (the webhook writes the invoice first and logs a failed
    // ledger credit with a 200).
    const invoice = await restWrite(page, "POST", "invoices?select=id", {
      customer_id: customer.id,
      description: `Deposit for Quote #${idPrefix(quote.id)}`,
      amount_due: 4000,
      subtotal_cents: 4000,
      amount_paid: 4000,
      status: "paid",
      paid_at: nowIso(),
      issued_at: nowIso(),
      notes: `${customer.tag} seeded deposit invoice`,
    });
    expect(invoice.status, `seed deposit invoice failed: ${invoice.text}`).toBe(201);

    await stubCompanySettings(page, { cc_surcharge_pct: 0 });

    // The quote page first (soft), so a broken Collect Deposit screen cannot
    // hide what the quote page reports.
    await page.goto(`/quotes/${quote.id}`);
    await quotePageReady(page, quote.subject);
    await expect
      .soft(
        valueBeside(page, "Deposit Paid"),
        "the quote page reads quotes.deposit_paid_cents alone (QuoteDetail.tsx:188) and shows no deposit paid, while Collect Deposit shows $40.00 already paid",
      )
      .toHaveText(usd(4000), { timeout: 10_000 });
    await expect.soft(valueBeside(page, "Deposit Remaining")).toHaveText(usd(6000), { timeout: 5_000 });

    await page.goto(`/quotes/${quote.id}/collect-deposit`);
    await collectDepositReady(page, customer);
    const cells = depositCells(page);
    await expect(cells.paid, "Collect Deposit did not reconcile the deposit invoice").toHaveText(usd(4000));
    await expect(cells.outstanding).toHaveText(usd(6000));
  });

  test("deposit holds are read-only from the browser, a payment schedule collects the full total, and the job page shows the quote's deposit", async ({
    signedIn: page,
  }) => {
    test.fail(
      test.info().project.name === "chromium",
      "Known bug T-quote-delivery-deposits-portal-30: the job page reads quotes.subtotal_cents and deposit_required_cents, which nothing writes",
    );
    test.setTimeout(150_000);
    await Outbound.install(page);
    const customer = await seedCustomer(page);
    const quote = await seedQuote(page, customer, {
      status: "sent",
      sent_at: nowIso(),
      subject: `${customer.tag} Replaster`,
      amount_total: 40000,
      deposit_mode: "deposit",
      deposit_type: "percent",
      deposit_value: 25,
    });
    await seedLines(page, customer, quote.id, [{ description: "Replaster: full pool", quantity: 1, unit_amount: 40000 }]);
    const schedule = await seedQuote(page, customer, {
      status: "sent",
      sent_at: nowIso(),
      subject: `${customer.tag} Payment schedule`,
      amount_total: 30000,
      deposit_mode: "schedule",
      deposit_type: "percent",
      deposit_value: 0,
    });

    // The browser cannot place a hold.
    const hold = await restWrite(page, "POST", "quote_deposit_holds", {
      company_id: quote.company_id,
      quote_id: quote.id,
      customer_id: customer.id,
      amount_cents: 100,
      stripe_object_id: `cs_e2e_${customer.tag}`,
      stripe_object_kind: "checkout_session",
      status: "pending",
      source: "collect_deposit",
      expires_at: new Date(Date.now() + 86_400_000).toISOString(),
    });
    expect(hold.status, `the browser placed a deposit hold: ${hold.status} ${hold.text.slice(0, 200)}`).toBeGreaterThanOrEqual(400);
    expect(hold.status).toBeLessThan(500);
    expect(await rows<{ id: string }>(page, `quote_deposit_holds?select=id&quote_id=eq.${quote.id}`)).toEqual([]);

    // The in-flight readers answer zero for a quote with nothing clearing.
    const inFlight = await restWrite(page, "POST", "rpc/quote_deposit_holds_in_flight", { p_quote_id: quote.id });
    expect(inFlight.status, inFlight.text.slice(0, 200)).toBe(200);
    const holds = (inFlight.json as Array<{ amount_cents: number }> | null) ?? [];
    expect(holds.reduce((sum, h) => sum + Number(h.amount_cents), 0)).toBe(0);
    const heldCents = await restWrite(page, "POST", "rpc/quote_deposit_hold_cents", { p_quote_id: quote.id });
    expect(heldCents.status, heldCents.text.slice(0, 200)).toBe(200);
    expect(Number(heldCents.json)).toBe(0);

    // The job built from the deposit quote.
    const job = await restWrite(page, "POST", "jobs?select=id", {
      title: `${customer.tag} Replaster job`,
      customer_id: customer.id,
      quote_id: quote.id,
      status: "unscheduled",
    });
    expect(job.status, `seed job failed: ${job.text}`).toBeLessThan(300);
    const jobId = (job.json as Array<{ id: string }>)[0].id;

    await page.goto(`/jobs/${jobId}`);
    await expect(vis(page.getByText("Job Stage", { exact: true })).first()).toBeVisible({ timeout: 30_000 });
    await expect(valueBeside(page, "Total price")).toHaveText(usd(40000));
    await expect
      .soft(
        valueBeside(page, "Subtotal"),
        "the job page reads quotes.subtotal_cents, which no app writer sets, so a $400.00 quote shows Subtotal $0.00",
      )
      .toHaveText(usd(40000));
    await expect
      .soft(
        valueBeside(page, "Required deposit (25%)"),
        "the job page reads quotes.deposit_required_cents, which no app writer sets, so the 25% deposit never appears",
      )
      .toHaveText(usd(10000), { timeout: 5_000 });
    await expect
      .soft(valueBeside(page, "Outstanding deposit"), "the job page never shows the outstanding deposit for an app-created quote")
      .toHaveText(usd(10000), { timeout: 5_000 });

    // A payment schedule has no configured deposit, so the whole total is due.
    // Last, so a broken Collect Deposit screen cannot hide the job page.
    await stubCompanySettings(page, { cc_surcharge_pct: 0 });
    await page.goto(`/quotes/${schedule.id}/collect-deposit`);
    await collectDepositReady(page, customer);
    await expect(page.getByRole("columnheader", { name: "Full Amount Due" })).toBeVisible();
    const cells = depositCells(page);
    await expect(cells.total).toHaveText(usd(30000));
    await expect(cells.required).toHaveText(usd(30000));
    await expect(cells.paid).toHaveText(usd(0));
    await expect(cells.outstanding).toHaveText(usd(30000));
  });
});
