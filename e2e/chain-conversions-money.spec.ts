import { randomUUID } from "node:crypto";
import type { Locator, Page, Request, Route, TestInfo } from "@playwright/test";
import { test, expect } from "./fixtures/auth";
import { invokeFunction, restSelect, restWrite } from "./fixtures/api";
import { settle } from "./fixtures/network";

/**
 * The conversion chain, walked through the real menus, and the money it moves.
 *
 *   work order --(More > Convert to Quote)--> quote --(Convert to Job)--> job
 *   work order --(More > Convert to Job)----------------------------------> job
 *   job --(Create Invoice)--> invoice (draft)
 *
 * lifecycle.spec.ts proves each link gets WRITTEN when the conversion screen is
 * opened by URL. This file asks the next questions: what does each conversion
 * carry across and what does it silently drop; can the same source be converted
 * twice; does the quote's money (optional lines, discount, tax, deposit) arrive
 * on the invoice correctly; what happens to a job when its invoice is deleted,
 * voided or raised against the trash; what do archive cascades do to closed
 * work; and which database contracts back all of it up.
 *
 * KNOWN BUGS
 *
 *   Every test asserts the CORRECT behaviour. A test marked `test.fail(...)`
 *   fails today because of a known bug listed in
 *   docs/e2e-known-bugs-2026-09-16.md, named by claim id in the marker. When
 *   the bug is fixed, Playwright reports "expected to fail, but passed": take
 *   the marker off then.
 *
 * HOW TO READ THE ASSERTIONS
 *
 *   expect(...)       — behaviour this file depends on (a control, or a contract
 *                       that holds today). A failure means the test itself can no
 *                       longer prove anything past that line.
 *   expect.soft(...)  — the correct behaviour where a known bug makes it fail
 *                       today. Soft, so one known defect does not hide the next
 *                       one in the same flow.
 *
 * SHARED TENANT RULES (see e2e/README.md)
 *
 *   - Every row hangs off a customer this file creates, tagged
 *     E2E-CH-<project>-<run>… in first_name, registered for cleanup the instant
 *     it exists, and purged child-first in afterEach whether the test passed or
 *     not. A stale-run sweep removes anything an aborted run left (older than
 *     three hours, so a concurrent run of this same file is never touched).
 *   - No assertion reads a tenant-wide count or a row this file did not create.
 *   - Nothing leaves the building. Every page gets a Fence: send-* is aborted,
 *     the Stripe-creating functions are fulfilled locally, and manage-invoices
 *     reaches the real server ONLY for `create` with draft_only (and `delete` of
 *     a draft this test created). Each test ends by asserting the fence stayed
 *     quiet, and the create bodies the app sent are asserted field by field.
 *   - The only direct manage-invoices calls are the database-only ones the
 *     cluster allows: create draft_only, collect_payment method=check, void and
 *     delete on invoices that have no Stripe id.
 *   - At most two properties exist at once (the archive test); every other test
 *     makes one and removes it in its own afterEach.
 *   - The no-Connect tenant is only ever READ.
 *
 * DELIBERATELY NOT ASSERTED (judged product decisions, not defects)
 *
 *   - Convert to Job does not copy the work order's booked date, time or
 *     assignee: the work order keeps its own visit, and copying it would book
 *     the same stop twice.
 *   - A draft invoice moves its job to 'invoiced' (lifecycle.spec.ts step 4).
 *   - A job converted from a quote reaches its work order through the quote,
 *     not through jobs.work_order_id, and gets no salesperson from created_by.
 *   - /jobs/new?quoteId= is not linked from anywhere in the app.
 *   - Archiving a client leaves its quotes as they were; the dialog lists what
 *     the cascade touches, and quotes are not on it.
 */

/* ── Tags and small utilities ─────────────────────────────────────────────── */

const RUN = Date.now().toString(36);

/** Unique per seeded customer; prefix E2E-CH-<project>- is what the sweep keys on. */
function tagFor(testInfo: TestInfo): string {
  return `E2E-CH-${testInfo.project.name}-${RUN}${Math.random().toString(36).slice(2, 6)}`;
}

type Json = Record<string, unknown>;

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const JOB_PAGE = new RegExp(`/jobs/(${UUID})(?:[?#]|$)`, "i");
const QUOTE_FORM = /\/quotes\/new\?/;
const JOB_FORM = /\/jobs\/new\?/;
const QUOTES_LIST = /\/quotes(?:\?|$)/;
const JOBS_LIST = /\/jobs(?:\?|$)/;
const INVOICES_LIST = /\/invoices(?:\?|$)/;

function idIn(url: string, pattern: RegExp): string {
  const m = url.match(pattern);
  if (!m) throw new Error(`no record id in ${url}`);
  return m[1];
}

/** Only what is on screen. Several pages mount a phone tree and a desktop tree. */
const vis = (locator: Locator): Locator => locator.filter({ visible: true });

/** Pixel 7 is 412px; Tailwind's md breakpoint (useIsMobile) is 768. */
function isPhone(page: Page): boolean {
  return (page.viewportSize()?.width ?? 1280) < 768;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * A page-level button by its visible label, EXCLUDING the phone tab bar.
 * MobileTabBar renders its own "More" inside <nav>, and on /quotes/:id both it
 * and the quote's sticky-bar "More" are on screen at once.
 */
function pageButton(page: Page, label: string): Locator {
  return vis(
    page
      .locator("xpath=//button[not(ancestor::nav)]")
      .filter({ hasText: new RegExp(`^\\s*${escapeRe(label)}\\s*$`) }),
  );
}

/** Local calendar date, the way JobCreate and the schedule compute "today". */
function localDate(offsetDays = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function firstRow<T>(json: unknown): T | undefined {
  return Array.isArray(json) ? (json[0] as T | undefined) : undefined;
}

async function select<T>(page: Page, path: string): Promise<T[]> {
  return (await restSelect(page, path)) as T[];
}

/** Exactly one row, found by an explicit predicate — never "the first row". */
async function one<T>(page: Page, path: string, what: string): Promise<T> {
  const rows = await select<T>(page, path);
  expect(rows.length, `${what}: expected exactly one row from ${path}, got ${rows.length}`).toBe(1);
  return rows[0];
}

async function statusOf(
  page: Page,
  table: "work_orders" | "quotes" | "jobs" | "invoices",
  id: string,
): Promise<string | null> {
  const rows = await select<{ status: string }>(page, `${table}?select=status&id=eq.${id}`);
  return rows[0]?.status ?? null;
}

/** Non-throwing: whether an input comes to hold `value` within `ms`. */
async function inputShows(page: Page, input: Locator, value: string, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  for (;;) {
    const current = await input.first().inputValue({ timeout: 1_000 }).catch(() => null);
    if (current === value) return true;
    if (Date.now() > deadline) return false;
    await page.waitForTimeout(250);
  }
}

async function waitUntil(page: Page, check: () => boolean, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  for (;;) {
    if (check()) return true;
    if (Date.now() > deadline) return false;
    await page.waitForTimeout(250);
  }
}

interface Captured {
  status: number;
  body: string;
  url: string;
}

/** Wait for the app's own write while `act` runs. Registered BEFORE the click. */
async function captureResponse(
  page: Page,
  method: string,
  url: RegExp,
  act: () => Promise<void>,
  timeout = 30_000,
): Promise<Captured | null> {
  const pending = page
    .waitForResponse((r) => r.request().method() === method && url.test(r.url()), { timeout })
    .catch(() => null);
  await act();
  const res = await pending;
  return res ? { status: res.status(), body: await res.text().catch(() => ""), url: res.url() } : null;
}

/* ── Cleanup ──────────────────────────────────────────────────────────────── */

/**
 * What the current test owns. Customers are purged child-first (their inbound
 * FKs are ON DELETE RESTRICT); `paths` are rows with no customer to hang off
 * (a customer-less work order, a visit) and are deleted first, newest first.
 */
const owned = { customers: [] as string[], paths: [] as string[] };
let swept = false;

async function del(page: Page, path: string, problems: string[]): Promise<void> {
  const res = await restWrite(page, "DELETE", path).catch((e: Error) => ({
    status: 0,
    json: null as unknown,
    text: e.message,
  }));
  if (res.status === 0 || res.status >= 300) {
    problems.push(`${path} -> ${res.status} ${res.text.slice(0, 160)}`);
  }
}

async function idsOf(page: Page, path: string): Promise<string[]> {
  const rows = await select<{ id: string }>(page, path).catch(() => [] as Array<{ id: string }>);
  return rows.map((r) => r.id);
}

async function purgeCustomer(page: Page, customerId: string): Promise<string[]> {
  const problems: string[] = [];
  const jobIds = await idsOf(page, `jobs?select=id&customer_id=eq.${customerId}`);
  const propertyIds = await idsOf(page, `properties?select=id&customer_id=eq.${customerId}`);
  const quoteIds = await idsOf(page, `quotes?select=id&customer_id=eq.${customerId}`);

  if (jobIds.length > 0) await del(page, `visits?job_id=in.(${jobIds.join(",")})`, problems);
  if (propertyIds.length > 0) await del(page, `visits?property_id=in.(${propertyIds.join(",")})`, problems);

  // payments.customer_id is RESTRICT; a collect_payment check writes one.
  await del(page, `payments?customer_id=eq.${customerId}`, problems);

  const invoices = await select<{ id: string; stripe_invoice_id: string | null }>(
    page,
    `invoices?select=id,stripe_invoice_id&customer_id=eq.${customerId}`,
  ).catch(() => [] as Array<{ id: string; stripe_invoice_id: string | null }>);
  for (const inv of invoices) {
    // The delete ACTION clears line items and property links too, and is
    // database-only while stripe_invoice_id is null — which every invoice this
    // file creates must be. It succeeds only for an owner's draft with no money
    // on it (IP-04); anything it refuses falls through to the row deletes.
    if (inv.stripe_invoice_id === null) {
      const res = await invokeFunction(page, "manage-invoices", { action: "delete", invoice_id: inv.id }).catch(
        () => null,
      );
      if (res?.status === 200) continue;
    }
    await del(page, `invoice_line_items?invoice_id=eq.${inv.id}`, problems);
    await del(page, `invoices?id=eq.${inv.id}`, problems);
  }

  await del(page, `jobs?customer_id=eq.${customerId}`, problems);
  if (quoteIds.length > 0) await del(page, `quote_line_items?quote_id=in.(${quoteIds.join(",")})`, problems);
  await del(page, `quotes?customer_id=eq.${customerId}`, problems);
  await del(page, `work_orders?customer_id=eq.${customerId}`, problems);
  await del(page, `properties?customer_id=eq.${customerId}`, problems);
  await del(page, `customers?id=eq.${customerId}`, problems);
  return problems;
}

/**
 * Tidy up after a run that died before its afterEach could. Only this
 * project's prefix, and only rows older than three hours: a concurrent run of
 * this file (same prefix, fresh rows) is never swept out from under itself.
 */
async function sweepStale(page: Page, project: string): Promise<void> {
  const prefix = `E2E-CH-${project}-`;
  const cutoff = encodeURIComponent(new Date(Date.now() - 3 * 3_600_000).toISOString());
  const problems: string[] = [];
  for (const id of await idsOf(page, `customers?select=id&first_name=like.${prefix}*&created_at=lt.${cutoff}`)) {
    problems.push(...(await purgeCustomer(page, id)));
  }
  for (const id of await idsOf(
    page,
    `work_orders?select=id&customer_id=is.null&title=like.${prefix}*&created_at=lt.${cutoff}`,
  )) {
    await del(page, `work_orders?id=eq.${id}`, problems);
  }
  if (problems.length > 0) console.warn(`stale sweep could not remove:\n${problems.join("\n")}`);
}

/**
 * `page` here is the same instance the test's `signedIn` fixture logged in, so
 * the owner's session does the purge. A test that was skipped owns nothing and
 * never touches the network.
 */
test.afterEach(async ({ page }) => {
  const paths = owned.paths.splice(0).reverse();
  const customers = owned.customers.splice(0);
  if (paths.length === 0 && customers.length === 0) return;
  const problems: string[] = [];
  for (const path of paths) await del(page, path, problems);
  for (const id of customers) problems.push(...(await purgeCustomer(page, id)));
  expect(problems, `cleanup left rows behind in the shared tenant:\n${problems.join("\n")}`).toEqual([]);
});

/* ── Seeding (the signed-in user's own session; set_company_id stamps the tenant) ── */

interface SeededCustomer {
  id: string;
  tag: string;
  name: string;
}

async function seedCustomer(page: Page, testInfo: TestInfo, label: string): Promise<SeededCustomer> {
  if (!swept) {
    swept = true;
    await sweepStale(page, testInfo.project.name);
  }
  const tag = tagFor(testInfo);
  // sync_customer_display_name rewrites `name` as "first last", so the tag
  // leads first_name or the sweep could never find this row again.
  const res = await restWrite(page, "POST", "customers", {
    first_name: tag,
    last_name: label,
    name: `${tag} ${label}`,
    email: `${tag.toLowerCase()}@example.invalid`,
    status: "active",
  });
  const row = firstRow<{ id: string; name: string | null }>(res.json);
  if (row?.id) owned.customers.push(row.id);
  expect(res.status, `seed customer failed: ${res.text.slice(0, 300)}`).toBe(201);
  return { id: row!.id, tag, name: row!.name ?? `${tag} ${label}` };
}

/**
 * Insert one row. Rows with a customer_id are removed by that customer's purge;
 * pass `registerPath` for a row that has none.
 */
async function seed<T extends { id: string }>(
  page: Page,
  table: string,
  body: Json,
  registerPath = false,
): Promise<T> {
  const res = await restWrite(page, "POST", table, body);
  const row = firstRow<T>(res.json);
  if (row?.id && registerPath) owned.paths.push(`${table}?id=eq.${row.id}`);
  expect(res.status, `seeding ${table} failed: ${res.status} ${res.text.slice(0, 300)}`).toBe(201);
  return row as T;
}

interface QuoteSeed {
  subject: string;
  status: "draft" | "sent" | "approved";
  lines: Array<{ description: string; cents: number }>;
  amountTotal?: number;
  taxRate?: number;
  discountCents?: number;
  depositPaidCents?: number;
  extra?: Json;
}

interface QuoteRow {
  id: string;
  amount_total: number;
  quote_number: number | null;
}

async function seedQuote(page: Page, customerId: string, s: QuoteSeed): Promise<QuoteRow> {
  const now = new Date().toISOString();
  const quote = await seed<QuoteRow>(page, "quotes", {
    customer_id: customerId,
    subject: s.subject,
    status: s.status,
    ...(s.status !== "draft" ? { sent_at: now } : {}),
    ...(s.status === "approved" ? { approved_at: now } : {}),
    amount_total: s.amountTotal ?? s.lines.reduce((sum, l) => sum + l.cents, 0),
    tax_rate: s.taxRate ?? 0,
    discount_amount: s.discountCents ?? 0,
    deposit_paid_cents: s.depositPaidCents ?? 0,
    ...(s.extra ?? {}),
  });
  if (s.lines.length > 0) {
    const res = await restWrite(
      page,
      "POST",
      "quote_line_items",
      s.lines.map((l, i) => ({
        quote_id: quote.id,
        description: l.description,
        quantity: 1,
        unit_amount: l.cents,
        amount: l.cents,
        sort_order: i,
      })),
    );
    expect(res.status, `seeding quote_line_items failed: ${res.text.slice(0, 300)}`).toBe(201);
  }
  return quote;
}

interface DraftInvoice {
  id: string;
  invoice_number: number | null;
  status: string;
  stripe_invoice_id: string | null;
}

/** manage-invoices create with draft_only: the one create path this cluster may run. */
async function createDraftInvoice(
  page: Page,
  args: { customerId: string; jobId?: string; description: string; cents: number },
): Promise<DraftInvoice> {
  const res = await invokeFunction(page, "manage-invoices", {
    action: "create",
    customer_id: args.customerId,
    job_id: args.jobId ?? null,
    draft_only: true,
    description: args.description,
    line_items: [{ description: args.description, quantity: 1, unit_amount: args.cents }],
  });
  const inv = (res.json as { invoice?: DraftInvoice } | null)?.invoice;
  expect(res.status, `draft invoice create failed: ${res.body.slice(0, 300)}`).toBe(200);
  expect(inv?.id, `create returned no invoice: ${res.body.slice(0, 300)}`).toBeTruthy();
  expect(inv!.stripe_invoice_id, "a draft_only create reached Stripe").toBeNull();
  return inv!;
}

/**
 * A quote of nothing but optional add-ons with a flat deposit paid on it, and
 * the job made from it. QuoteCreate leaves every optional line out of
 * amount_total, so the quote totals 0, yet a deposit can still be collected on
 * it. No tax and no discount, so the tax-after-deposit bug cannot move the numbers.
 */
async function seedOptionsOnlyJob(
  page: Page,
  customer: SeededCustomer,
  s: { heaterCents: number; depositCents: number },
): Promise<string> {
  const quote = await seedQuote(page, customer.id, {
    subject: `${customer.tag} Heater options`,
    status: "approved",
    lines: [
      { description: `[OPTIONAL] ${customer.tag} Gas heater: install`, cents: s.heaterCents },
      { description: `[OPTIONAL] ${customer.tag} Heat pump: install`, cents: 40_000 },
    ],
    amountTotal: 0,
    depositPaidCents: s.depositCents,
  });
  const job = await seed<{ id: string }>(page, "jobs", {
    customer_id: customer.id,
    title: `${customer.tag} Heater options`,
    quote_id: quote.id,
    status: "complete",
  });
  return job.id;
}

/** Put a job in the trash and prove it landed there (a zero-row PATCH is a 200). */
async function trashJob(page: Page, id: string): Promise<void> {
  const res = await restWrite(page, "PATCH", `jobs?id=eq.${id}&select=id`, {
    deleted_at: new Date().toISOString(),
  });
  expect(res.status, `could not trash the job: ${res.text.slice(0, 200)}`).toBeLessThan(300);
  expect(((res.json as unknown[] | null) ?? []).length, "the trash write matched no rows").toBe(1);
}

/* ── The outbound fence ───────────────────────────────────────────────────── */

async function fulfillPreflight(route: Route): Promise<void> {
  const asked =
    route.request().headers()["access-control-request-headers"] ??
    "authorization, apikey, content-type, x-client-info, prefer";
  await route
    .fulfill({
      status: 204,
      headers: {
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "GET, POST, PATCH, DELETE, OPTIONS",
        "access-control-allow-headers": asked,
      },
    })
    .catch(() => undefined);
}

async function fulfillJson(route: Route, status: number, json: unknown): Promise<void> {
  await route
    .fulfill({
      status,
      contentType: "application/json",
      headers: { "access-control-allow-origin": "*" },
      body: JSON.stringify(json),
    })
    .catch(() => undefined);
}

function bodyOf(req: Request): Json {
  try {
    const parsed: unknown = req.postDataJSON();
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Json) : {};
  } catch {
    // Not JSON: nothing this fence needs to inspect.
    return {};
  }
}

/**
 * manage-invoices actions that only READ (a Stripe list, or the saved-method
 * table), answered locally in the shapes the pages consume
 * (HomeDashboard.tsx:591, InvoiceDetail.tsx:158). They never reach the server.
 */
const READ_ONLY_INVOICE_ACTIONS: Record<string, Json> = {
  list_payouts: { payouts: [], has_more: false, balance: { available: [], pending: [] } },
  list_payment_methods: { payment_methods: [] },
};

/**
 * Nothing on a page under test may email, text, or create a Stripe object.
 *
 *   send-*                         aborted, and recorded
 *   client-portal, collect-deposit,
 *   create-subscription-checkout,
 *   billing-portal                 fulfilled locally with a success body, and recorded
 *   manage-invoices                real ONLY for create+draft_only, or delete of a
 *                                  draft this test put in `allowInvoiceDelete`;
 *                                  anything else is fulfilled locally, and recorded
 */
class Fence {
  readonly invoiceCalls: Json[] = [];
  readonly outbound: string[] = [];
  readonly allowInvoiceDelete = new Set<string>();

  static async install(page: Page): Promise<Fence> {
    const fence = new Fence();

    await page.route(/\/functions\/v1\/send-[a-z0-9-]+/i, async (route) => {
      const req = route.request();
      if (req.method() === "OPTIONS") return fulfillPreflight(route);
      fence.outbound.push(`${req.method()} ${new URL(req.url()).pathname} ${JSON.stringify(bodyOf(req)).slice(0, 200)}`);
      await route.abort("blockedbyclient").catch(() => undefined);
    });

    await page.route(
      /\/functions\/v1\/(client-portal|collect-deposit|create-subscription-checkout|billing-portal)(?:\?|$)/,
      async (route) => {
        const req = route.request();
        if (req.method() === "OPTIONS") return fulfillPreflight(route);
        fence.outbound.push(`${req.method()} ${new URL(req.url()).pathname} ${JSON.stringify(bodyOf(req)).slice(0, 200)}`);
        await fulfillJson(route, 200, { success: true });
      },
    );

    await page.route(/\/functions\/v1\/manage-invoices(?:\?|$)/, async (route) => {
      const req = route.request();
      if (req.method() === "OPTIONS") return fulfillPreflight(route);
      const body = bodyOf(req);
      fence.invoiceCalls.push(body);
      if (fence.isAllowed(body)) return route.fallback();
      const read = READ_ONLY_INVOICE_ACTIONS[String(body.action)];
      if (read) return fulfillJson(route, 200, read);
      await fulfillJson(route, 200, { success: true });
    });

    return fence;
  }

  isAllowed(body: Json): boolean {
    if (body.action === "create" && body.draft_only === true) return true;
    return body.action === "delete" && this.allowInvoiceDelete.has(String(body.invoice_id));
  }

  /** Every test ends here: the fence must never have had to stop anything. */
  expectQuiet(): void {
    expect(this.outbound, `a messaging or Stripe endpoint was called:\n${this.outbound.join("\n")}`).toEqual([]);
    // Page-load lookups (the Home payouts card, InvoiceDetail's autopay check)
    // create nothing and are answered locally above, so they are not strays.
    const stray = this.invoiceCalls.filter(
      (b) => !this.isAllowed(b) && !(String(b.action) in READ_ONLY_INVOICE_ACTIONS),
    );
    expect(
      stray,
      "manage-invoices was asked for something other than a draft create (it would have reached Stripe or sent mail)",
    ).toEqual([]);
  }
}

/* ── Screen helpers ───────────────────────────────────────────────────────── */

/** RequestDetail's More: a dropdown on desktop, the "Work Order Actions" sheet on a phone. */
async function workOrderAction(page: Page, action: "Convert to Quote" | "Convert to Job"): Promise<boolean> {
  const more = pageButton(page, "More").first();
  await expect(more, "the work order page never rendered its More control").toBeVisible({ timeout: 30_000 });
  await more.click();
  const item = isPhone(page)
    ? vis(page.getByRole("dialog").getByRole("button", { name: action })).first()
    : vis(page.getByRole("menuitem", { name: action })).first();
  const offered = await item
    .waitFor({ state: "visible", timeout: 5_000 })
    .then(() => true)
    .catch(() => false);
  if (!offered || !(await item.isEnabled())) {
    await page.keyboard.press("Escape");
    return false;
  }
  await item.click();
  return true;
}

/**
 * The labels RequestDetail's More offers: the desktop dropdown's items, or the
 * phone's "Work Order Actions" sheet's buttons. `until` waits for one label to
 * appear first, because what a work order became is read beside the work order
 * and its items can arrive a moment after the menu opens. The menu is closed
 * again before returning.
 */
async function workOrderMenuItems(page: Page, until?: RegExp): Promise<string[]> {
  const more = pageButton(page, "More").first();
  await expect(more, "the work order page never rendered its More control").toBeVisible({ timeout: 30_000 });
  await more.click();
  if (isPhone(page)) {
    const sheet = vis(page.getByRole("dialog").filter({ hasText: "Work Order Actions" }));
    await expect(sheet).toBeVisible();
    if (until) await expect(sheet.getByRole("button", { name: until }).first()).toBeVisible({ timeout: 15_000 });
    const labels = (await sheet.getByRole("button").allTextContents()).map((s) => s.trim()).filter(Boolean);
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0, { timeout: 5_000 });
    return labels;
  }
  await expect(page.getByRole("menuitem", { name: "Print" })).toBeVisible();
  if (until) await expect(page.getByRole("menuitem", { name: until }).first()).toBeVisible({ timeout: 15_000 });
  const labels = (await page.getByRole("menuitem").allTextContents()).map((s) => s.trim());
  await closeMenu(page);
  return labels;
}

/**
 * Close an open Radix dropdown and wait until it is really gone. Clicking the
 * trigger again while the closing menu is still mounted lands as an "outside"
 * pointerdown on the old layer, and the new menu never opens.
 */
async function closeMenu(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0, { timeout: 5_000 });
}

async function openQuoteMore(page: Page): Promise<void> {
  const more = pageButton(page, "More").first();
  await expect(more, "the quote page never rendered its More menu").toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("menu")).toHaveCount(0, { timeout: 5_000 });
  const firstItem = page.getByRole("menuitem").first();
  for (let attempt = 0; attempt < 3; attempt++) {
    if (await firstItem.isVisible()) break;
    await more.click();
    const opened = await firstItem
      .waitFor({ state: "visible", timeout: 3_000 })
      .then(() => true)
      .catch(() => false);
    if (opened) break;
  }
  await expect(firstItem).toBeVisible();
}

/**
 * QuoteDetail's Convert to Job: the phone's primary sticky-bar button when the
 * quote is approved (QuoteDetail.tsx:708-716), otherwise More > Convert to Job.
 */
async function convertQuoteFromDetail(page: Page): Promise<boolean> {
  if (isPhone(page)) {
    const primary = vis(page.getByRole("button", { name: "Convert to Job", exact: true })).first();
    const shown = await primary
      .waitFor({ state: "visible", timeout: 20_000 })
      .then(() => true)
      .catch(() => false);
    if (shown) {
      if (!(await primary.isEnabled())) return false;
      await primary.click();
      return true;
    }
  }
  await openQuoteMore(page);
  const item = page.getByRole("menuitem", { name: "Convert to Job" });
  if (!(await item.isEnabled())) {
    await closeMenu(page);
    return false;
  }
  await item.click();
  return true;
}

/** A status-changing More item, pressed only when offered. Returns the PATCH, if any. */
async function pressQuoteStatusItem(page: Page, label: "Approved" | "Archive"): Promise<Captured | null> {
  await openQuoteMore(page);
  const item = page.getByRole("menuitem", { name: label, exact: true });
  if (!(await item.isEnabled())) {
    await closeMenu(page);
    return null;
  }
  return captureResponse(page, "PATCH", /\/rest\/v1\/quotes\?/, () => item.click());
}

/** Fill the first free-text line on the desktop quote form (lifecycle.spec's recipe). */
async function fillFirstQuoteLine(page: Page, name: string, dollars: string): Promise<void> {
  const title = page.getByPlaceholder("Title", { exact: true });
  await page.getByPlaceholder("Search or type product/service name").first().fill(name);
  await title.click(); // dismiss the type-ahead; never touch "Create new item"
  const price = page.locator('input[inputmode="decimal"]').first();
  await price.fill(dollars);
  await price.blur();
}

async function saveConvertedQuote(page: Page, expectedTitle: string, item: string): Promise<Captured | null> {
  await expect(
    page.getByPlaceholder("Title", { exact: true }),
    "the quote form did not prefill from the work order",
  ).toHaveValue(expectedTitle, { timeout: 30_000 });
  await fillFirstQuoteLine(page, item, "95.00");
  return captureResponse(page, "POST", /\/rest\/v1\/quotes(?:\?|$)/, () =>
    page.getByRole("button", { name: "Save Quote" }).click(),
  );
}

async function jobPageReady(page: Page): Promise<void> {
  await expect(vis(page.getByText("Job Stage", { exact: true })).first()).toBeVisible({ timeout: 30_000 });
}

/**
 * Create Invoice wherever this layout puts it: the desktop header, the phone
 * bottom bar's main button, or — when Clock In holds that slot — the bottom
 * bar's More actions menu.
 */
async function pressCreateInvoice(page: Page): Promise<void> {
  const direct = vis(page.getByRole("button", { name: "Create Invoice", exact: true }));
  if (!isPhone(page)) {
    await expect(direct.first(), "the job page offers no Create Invoice").toBeVisible({ timeout: 20_000 });
    await direct.first().click();
    return;
  }
  const moreActions = vis(page.getByRole("button", { name: "More actions" })).first();
  await expect(moreActions).toBeVisible({ timeout: 20_000 });
  if ((await direct.count()) > 0) {
    await direct.first().click();
    return;
  }
  await moreActions.click();
  await page.getByRole("menuitem", { name: "Create Invoice" }).click();
}

interface WireLine {
  description: string;
  quantity: number;
  unit_amount: number;
}

const lineCents = (l: WireLine): number => Math.round(Number(l.quantity) * Number(l.unit_amount));

function wireLines(body: Json): WireLine[] {
  return Array.isArray(body.line_items) ? (body.line_items as WireLine[]) : [];
}

const DEPOSIT_CREDIT = "Less: Deposit already paid";

/** The deposit credit lines on a create body, in cents. */
function depositCredits(body: Json): number[] {
  return wireLines(body)
    .filter((l) => l.description.startsWith(DEPOSIT_CREDIT))
    .map(lineCents);
}

interface InvoiceSave {
  body: Json;
  invoiceId: string;
}

/**
 * Move to `path` without loading a page, the way the app's own navigate()
 * does: a history push React Router picks up. The React Query cache survives
 * the move, as it does when the office clicks from screen to screen, so a
 * screen that trusts a cached read shows it.
 */
async function navigateInApp(page: Page, path: string): Promise<void> {
  await page.evaluate((to) => {
    const idx = (window.history.state as { idx?: number } | null)?.idx;
    window.history.pushState({ usr: null, key: Math.random().toString(36).slice(2, 10), idx: (idx ?? 0) + 1 }, "", to);
    window.dispatchEvent(new PopStateEvent("popstate", { state: window.history.state }));
  }, path);
  await page.waitForURL((url) => url.pathname + url.search === path, { timeout: 10_000 });
}

/**
 * Mark the current document, so a test can prove later that it was never
 * reloaded in between (see sameDocument).
 */
async function markDocument(page: Page): Promise<string> {
  const mark = randomUUID();
  await page.evaluate((m) => {
    (window as unknown as { __e2eDocument?: string }).__e2eDocument = m;
  }, mark);
  return mark;
}

async function sameDocument(page: Page, mark: string): Promise<boolean> {
  return page.evaluate((m) => (window as unknown as { __e2eDocument?: string }).__e2eDocument === m, mark);
}

/**
 * Job page > Create Invoice, and wait until the form has been prefilled.
 * `via: "load"` opens the job page with a page load; `via: "in-app"` moves
 * there without one (navigateInApp).
 */
async function openInvoiceFromJobPage(page: Page, jobId: string, via: "load" | "in-app" = "load"): Promise<void> {
  if (via === "load") await page.goto(`/jobs/${jobId}`);
  else await navigateInApp(page, `/jobs/${jobId}`);
  await jobPageReady(page);

  // InvoiceCreate's LAST prefill read is every invoice on the job, which decides
  // whether the quote is copied (select=status,invoice_line_items(description)).
  // JobDetail's own invoices query selects id first.
  const prefilled = page
    .waitForResponse(
      (r) =>
        r.request().method() === "GET" &&
        /\/rest\/v1\/invoices\?/.test(r.url()) &&
        decodeURIComponent(r.url()).includes(`job_id=eq.${jobId}`) &&
        decodeURIComponent(r.url()).includes("select=status,invoice_line_items(description)"),
      { timeout: 45_000 },
    )
    .catch(() => null);
  await pressCreateInvoice(page);
  await page.waitForURL(new RegExp(`/invoices/new\\?jobId=${jobId}`), { timeout: 30_000 });
  await prefilled;
  await settle(page, 5_000);
}

/** The form's plain save: Save Invoice (desktop) or Save (phone). */
function invoiceSaveButton(page: Page): Locator {
  return isPhone(page)
    ? vis(page.getByRole("button", { name: "Save", exact: true })).first()
    : vis(page.getByRole("button", { name: "Save Invoice", exact: true })).first();
}

/**
 * Job page > Create Invoice > Save Invoice (desktop) or Save (phone). Never
 * "Review and Send": that is draft_only:false and reaches Stripe.
 * The office's own edits to the prefilled form go in `prepare`.
 */
async function saveInvoiceFromJobPage(
  page: Page,
  jobId: string,
  fence: Fence,
  prepare?: (page: Page) => Promise<void>,
  via: "load" | "in-app" = "load",
): Promise<InvoiceSave> {
  await openInvoiceFromJobPage(page, jobId, via);
  if (prepare) await prepare(page);

  const submit = invoiceSaveButton(page);
  await expect(submit).toBeEnabled({ timeout: 20_000 });

  const before = fence.invoiceCalls.length;
  const res = await captureResponse(page, "POST", /\/functions\/v1\/manage-invoices/, () => submit.click(), 60_000);
  expect(res, "saving the invoice never called manage-invoices").not.toBeNull();
  const body = fence.invoiceCalls[before] ?? {};
  expect(res!.status, `manage-invoices create failed: ${res!.body.slice(0, 300)}`).toBe(200);
  let invoiceId = "";
  try {
    invoiceId = String((JSON.parse(res!.body) as { invoice?: { id?: string } }).invoice?.id ?? "");
  } catch {
    // Asserted below.
  }
  expect(invoiceId, `create returned no invoice: ${res!.body.slice(0, 300)}`).not.toBe("");
  await page.waitForURL(INVOICES_LIST, { timeout: 30_000 });
  return { body, invoiceId };
}

/** Add a custom line on the desktop invoice form (copied from invoices-office.spec.ts's addCustomLine). */
async function addInvoiceLine(page: Page, name: string, dollars: string): Promise<void> {
  await vis(page.getByRole("button", { name: "Add Line Item" })).first().click();
  const idx = (await vis(page.locator("label").filter({ hasText: /^Name$/ })).count()) - 1;
  await vis(page.locator("label").filter({ hasText: /^Name$/ }))
    .nth(idx)
    .locator("xpath=following-sibling::div[1]//input")
    .fill(name);
  // Close the catalogue type-ahead without touching "Create …".
  await vis(page.getByPlaceholder("For Services Rendered")).first().click();
  const price = vis(page.locator("label").filter({ hasText: /^Unit price$/ }))
    .nth(idx)
    .locator("xpath=following-sibling::div[1]//input");
  await price.fill(dollars);
  await price.blur();
}

function quoteRow(page: Page, subject: string): Locator {
  return vis(page.getByText(subject, { exact: true })).first().locator("xpath=ancestor::tr[1]");
}

function poolRow(page: Page, address: string): Locator {
  return vis(page.getByRole("link", { name: address })).first().locator("xpath=ancestor::tr[1]");
}

async function choosePoolStatus(page: Page, label: "All" | "Archived"): Promise<void> {
  await vis(page.getByText("Status", { exact: true }))
    .first()
    .locator("xpath=following-sibling::*[@role='combobox'][1]")
    .click();
  await page.getByRole("option", { name: label, exact: true }).click();
}

async function propertyActive(page: Page, id: string): Promise<boolean | null> {
  const rows = await select<{ active: boolean }>(page, `properties?select=active&id=eq.${id}`);
  return rows[0]?.active ?? null;
}

async function jobPropertyLinks(page: Page, ids: string[]): Promise<Record<string, string | null>> {
  const rows = await select<{ id: string; property_id: string | null }>(
    page,
    `jobs?select=id,property_id&id=in.(${ids.join(",")})`,
  );
  return Object.fromEntries(rows.map((r) => [r.id, r.property_id]));
}

/* ══════════════════════════════════════════════════════════════════════════
 * 1. Work order -> quote, through RequestDetail's More menu
 *    wo-convert-to-quote · quotes-new-from-work-order · chain-wo-to-quote
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("work order -> quote (desktop)", () => {
  // Below 768px QuoteCreate swaps free-text rows for the catalog picker sheet;
  // the menu path and every write are the same.
  test.skip(({ isMobile }) => isMobile, "Desktop quote form; the phone line-item picker is a different flow");

  test("Convert to Quote carries the work order and its property, refuses a second conversion, and reports a failed status update", async ({
    signedIn: page,
  }, testInfo) => {
    test.setTimeout(240_000);
    const fence = await Fence.install(page);
    const customer = await seedCustomer(page, testInfo, "WO Quote");
    const property = await seed<{ id: string }>(page, "properties", {
      customer_id: customer.id,
      nickname: `${customer.tag} Pool`,
      line1: `12 ${customer.tag} Heater Way`,
      city: "Tampa",
      state: "FL",
      postal_code: "33601",
    });

    const wo = await seed<{ id: string; title: string }>(page, "work_orders", {
      customer_id: customer.id,
      property_id: property.id,
      title: `${customer.tag} Heater will not fire`,
      description: "Heater will not fire after the cold snap.",
    });

    await page.goto(`/requests/${wo.id}`);
    expect(await workOrderAction(page, "Convert to Quote"), "Convert to Quote is not offered").toBe(true);
    await page.waitForURL(QUOTE_FORM, { timeout: 30_000 });

    const params = new URL(page.url()).searchParams;
    expect(params.get("customer"), "the conversion URL lost the client").toBe(customer.id);
    expect(params.get("requestId"), "the conversion URL lost the work order").toBe(wo.id);

    const saved = await saveConvertedQuote(page, wo.title, `${customer.tag} Heater diagnostic`);
    expect(saved, "Save Quote never POSTed").not.toBeNull();
    expect(saved!.status, `quote insert rejected: ${saved!.body.slice(0, 300)}`).toBe(201);
    await page.waitForURL(QUOTES_LIST, { timeout: 30_000 });

    const quote = await one<{
      id: string;
      work_order_id: string | null;
      property_id: string | null;
      status: string;
    }>(
      page,
      `quotes?select=id,work_order_id,property_id,status&work_order_id=eq.${wo.id}`,
      "quote converted from the work order",
    );
    expect(quote.work_order_id).toBe(wo.id);
    expect(quote.property_id, "the work order's property did not reach the quote").toBe(property.id);
    expect(quote.status).toBe("draft");
    await expect
      .poll(() => statusOf(page, "work_orders", wo.id), { message: "the work order was not marked converted" })
      .toBe("converted");

    // ── Converting the already-converted work order again. A fix may hide the
    //    menu item OR refuse on the form, so neither absence fails here — only
    //    a second quote row does. The unmarked describe 'a work order converts
    //    once' asserts the menu and the form refusal outright.
    await page.goto(`/requests/${wo.id}`);
    await expect
      .soft(
        vis(page.getByRole("combobox").filter({ hasText: /^Converted$/ })),
        "the converted work order's status control does not say Converted",
      )
      .toBeVisible({ timeout: 20_000 });
    expect
      .soft(
        (await workOrderMenuItems(page, /^Open Quote #\d+$/)).some((l) => /^Open Quote #\d+$/.test(l)),
        "a converted work order does not offer the quote it became",
      )
      .toBe(true);
    if (await workOrderAction(page, "Convert to Quote")) {
      await page.waitForURL(QUOTE_FORM, { timeout: 30_000 }).catch(() => undefined);
      const titleInput = page.getByPlaceholder("Title", { exact: true });
      if (await inputShows(page, titleInput, wo.title, 20_000)) {
        await fillFirstQuoteLine(page, `${customer.tag} Heater diagnostic again`, "95.00");
        await captureResponse(page, "POST", /\/rest\/v1\/quotes(?:\?|$)/, () =>
          page.getByRole("button", { name: "Save Quote" }).click(),
        );
        await settle(page, 5_000);
      }
    }
    const quotesForWo = await select<{ id: string }>(page, `quotes?select=id&work_order_id=eq.${wo.id}`);
    expect
      .soft(
        quotesForWo.length,
        "a work order that is already 'converted' produced a second quote: neither RequestDetail nor QuoteCreate checks its status",
      )
      .toBe(1);

    // ── The status flip fails: the quote saves, and the office must be told.
    const wo3 = await seed<{ id: string; title: string }>(page, "work_orders", {
      customer_id: customer.id,
      property_id: property.id,
      title: `${customer.tag} Replace the heater igniter`,
      description: "Igniter cracked.",
    });
    let flipAttempts = 0;
    const WORK_ORDERS = /\/rest\/v1\/work_orders\?/;
    await page.route(WORK_ORDERS, async (route) => {
      const req = route.request();
      if (req.method() === "OPTIONS") return fulfillPreflight(route);
      if (req.method() === "PATCH" && req.url().includes(`id=eq.${wo3.id}`)) {
        flipAttempts += 1;
        return fulfillJson(route, 500, {
          code: "XX000",
          message: "e2e: work order status update stubbed to fail",
          details: null,
          hint: null,
        });
      }
      return route.fallback();
    });

    await page.goto(`/requests/${wo3.id}`);
    expect(await workOrderAction(page, "Convert to Quote"), "Convert to Quote is not offered").toBe(true);
    await page.waitForURL(QUOTE_FORM, { timeout: 30_000 });
    const third = await saveConvertedQuote(page, wo3.title, `${customer.tag} Igniter`);
    expect(third?.status, `quote insert rejected: ${third?.body.slice(0, 300)}`).toBe(201);
    expect(
      await waitUntil(page, () => flipAttempts > 0, 15_000),
      "control: QuoteCreate never tried to mark the work order converted, so the stub proves nothing",
    ).toBe(true);
    await expect
      .soft(
        page
          .getByText(/still open|not (been )?(marked|converted)|couldn.t (mark|update|convert)|failed to (mark|update)/i)
          .first(),
        "the work order's 'converted' update failed and nobody was told — QuoteCreate.tsx:404 discards the error, " +
          "so the work order stays open and will be converted twice",
      )
      .toBeVisible({ timeout: 8_000 });
    await page.unroute(WORK_ORDERS);
    expect(await statusOf(page, "work_orders", wo3.id), "control: the stubbed update still landed").not.toBe("converted");
    expect(await select(page, `quotes?select=id&work_order_id=eq.${wo3.id}`)).toHaveLength(1);

    fence.expectQuiet();
  });

  test("Convert to Quote keeps the work order's description in the office's notes, not the homeowner's Client Message", async ({
    signedIn: page,
  }, testInfo) => {
    test.setTimeout(180_000);
    const fence = await Fence.install(page);
    const customer = await seedCustomer(page, testInfo, "WO Message");
    const property = await seed<{ id: string }>(page, "properties", {
      customer_id: customer.id,
      nickname: `${customer.tag} Pool`,
      line1: `14 ${customer.tag} Gate Way`,
      city: "Tampa",
      state: "FL",
      postal_code: "33601",
    });
    // What a work order raised from a lead carries (its Phone and Source
    // lines) next to the office's own triage: none of it was written for the
    // homeowner.
    const description = `Phone: (561) 555-0100\nSource: ${customer.tag} referral\nOffice: gate code 4411, owner disputes last bill`;
    const wo = await seed<{ id: string; title: string }>(page, "work_orders", {
      customer_id: customer.id,
      property_id: property.id,
      title: `${customer.tag} Check the gate latch`,
      description,
    });

    await page.goto(`/requests/${wo.id}`);
    expect(await workOrderAction(page, "Convert to Quote"), "Convert to Quote is not offered").toBe(true);
    await page.waitForURL(QUOTE_FORM, { timeout: 30_000 });
    await expect(
      page.getByPlaceholder("Leave an internal note for yourself or a team member"),
      "the work order's description is not in the quote's internal notes, where staff can see it",
    ).toHaveValue(description, { timeout: 30_000 });

    const saved = await saveConvertedQuote(page, wo.title, `${customer.tag} Latch check`);
    expect(saved, "Save Quote never POSTed").not.toBeNull();
    expect(saved!.status, `quote insert rejected: ${saved!.body.slice(0, 300)}`).toBe(201);

    const quote = await one<{ id: string; notes: string | null; internal_notes: string | null }>(
      page,
      `quotes?select=id,notes,internal_notes&work_order_id=eq.${wo.id}`,
      "quote converted from the work order",
    );
    expect(
      quote.notes,
      "the work order's description became the homeowner's Client Message (QuoteCreate prefilled setNotes)",
    ).toBeNull();
    expect(quote.internal_notes).toBe(description);

    fence.expectQuiet();
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 2. Work order -> job
 *    wo-convert-to-job · chain-work-order-to-job · chain-wo-to-job
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("work order -> job (desktop and phone)", () => {
  test("Convert to Job links and closes the work order, and keeps the reported problem", async ({
    signedIn: page,
  }, testInfo) => {
    test.setTimeout(240_000);
    const fence = await Fence.install(page);
    const customer = await seedCustomer(page, testInfo, "WO Job");

    const problem = `${customer.tag}: pump hums but will not prime; started after the storm.`;
    const wo = await seed<{ id: string; title: string }>(page, "work_orders", {
      customer_id: customer.id,
      title: `${customer.tag} Pump will not prime`,
      description: problem,
    });

    await page.goto(`/requests/${wo.id}`);
    expect(await workOrderAction(page, "Convert to Job"), "Convert to Job is not offered").toBe(true);
    await page.waitForURL(JOB_FORM, { timeout: 30_000 });
    const params = new URL(page.url()).searchParams;
    expect(params.get("requestId")).toBe(wo.id);
    expect(params.get("customer")).toBe(customer.id);

    await expect(
      vis(page.getByPlaceholder("Title", { exact: true })).first(),
      "the job form did not prefill from the work order",
    ).toHaveValue(wo.title, { timeout: 30_000 });

    // Saved untouched, exactly as a dispatcher in a hurry would.
    const post = await captureResponse(page, "POST", /\/rest\/v1\/jobs(?:\?|$)/, () =>
      vis(page.getByRole("button", { name: "Save Job", exact: true })).first().click(),
    );
    expect(post, "Save Job never POSTed").not.toBeNull();
    expect(post!.status, `job insert rejected: ${post!.body.slice(0, 300)}`).toBe(201);
    await page.waitForURL(JOBS_LIST, { timeout: 30_000 });

    const job = await one<{
      id: string;
      work_order_id: string | null;
      customer_id: string;
      description: string | null;
    }>(
      page,
      `jobs?select=id,work_order_id,customer_id,description&work_order_id=eq.${wo.id}`,
      "job converted from the work order",
    );
    expect(job.work_order_id).toBe(wo.id);
    expect(job.customer_id).toBe(customer.id);
    await expect
      .poll(() => statusOf(page, "work_orders", wo.id), { message: "the work order was not marked converted" })
      .toBe("converted");

    expect
      .soft(
        job.description ?? "",
        "the customer's reported problem was lost: JobCreate prefills it into Instructions, but the saved job's description does not carry it",
      )
      .toContain(problem);

    // ── A converted work order is not offered Convert to Job again. The
    //    unmarked describe 'a work order converts once' asserts this outright.
    await page.goto(`/requests/${wo.id}`);
    expect
      .soft(await workOrderAction(page, "Convert to Job"), "the converted work order still offers Convert to Job")
      .toBe(false);

    fence.expectQuiet();
  });

  test("a work order with no client asks for a client on Save Job instead of posting customer null", async ({
    signedIn: page,
  }, testInfo) => {
    test.setTimeout(180_000);
    const fence = await Fence.install(page);
    // Only for the tag and the stale-run sweep: the work order has no client.
    const customer = await seedCustomer(page, testInfo, "WO Orphan");
    const orphan = await seed<{ id: string; title: string }>(
      page,
      "work_orders",
      { title: `${customer.tag} Walk-in with no client yet`, description: "Came to the counter." },
      true,
    );

    await page.goto(`/requests/${orphan.id}`);
    // An open work order with no client is still offered the conversion; the
    // form asks for the client.
    expect(await workOrderAction(page, "Convert to Job"), "Convert to Job is not offered").toBe(true);
    await page.waitForURL(JOB_FORM, { timeout: 30_000 });
    expect(
      new URL(page.url()).searchParams.has("customer"),
      "a work order with no client put customer= in the conversion link",
    ).toBe(false);
    await expect(vis(page.getByPlaceholder("Title", { exact: true })).first()).toHaveValue(orphan.title, {
      timeout: 30_000,
    });

    const jobPosts: string[] = [];
    const onRequest = (r: Request): void => {
      if (r.method() === "POST" && /\/rest\/v1\/jobs(?:\?|$)/.test(r.url())) jobPosts.push(r.postData() ?? "");
    };
    page.on("request", onRequest);
    try {
      await vis(page.getByRole("button", { name: "Save Job", exact: true })).first().click();
      await expect(vis(page.getByText("Choose a client for this job")).first()).toBeVisible({ timeout: 10_000 });
      await waitUntil(page, () => jobPosts.length > 0, 3_000);
    } finally {
      page.off("request", onRequest);
    }
    expect(jobPosts, "Save Job posted a job for a work order with no client").toEqual([]);
    expect(await select(page, `jobs?select=id&work_order_id=eq.${orphan.id}`)).toEqual([]);
    expect(await statusOf(page, "work_orders", orphan.id), "a failed conversion closed the work order").not.toBe(
      "converted",
    );

    fence.expectQuiet();
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 2b. A work order converts once
 *     XC-11: once a work order became a quote or a job, the menu offers what it
 *     became instead of Convert, and a stale or typed conversion link saves
 *     nothing. A job in the trash is not a conversion.
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("a work order converts once", () => {
  test.describe("with a quote (desktop)", () => {
    test.skip(({ isMobile }) => isMobile, "Desktop quote form; the phone line-item picker is a different flow");

    test("a work order that became a quote offers Open Quote instead of Convert, and stale quote and job links save nothing", async ({
      signedIn: page,
    }, testInfo) => {
      test.setTimeout(240_000);
      const fence = await Fence.install(page);
      const customer = await seedCustomer(page, testInfo, "WO Once");
      const wo = await seed<{ id: string; title: string }>(page, "work_orders", {
        customer_id: customer.id,
        title: `${customer.tag} Heater once`,
        description: "Converted once already.",
        status: "new",
      });
      const quote = await seedQuote(page, customer.id, {
        subject: `${customer.tag} Heater once quote`,
        status: "sent",
        lines: [{ description: `${customer.tag} Heater diagnostic`, cents: 9_500 }],
        extra: { work_order_id: wo.id },
      });

      // ── The menu offers the quote, not a conversion
      await page.goto(`/requests/${wo.id}`);
      const labels = await workOrderMenuItems(page, /^Open Quote #\d+$/);
      expect(labels, "a work order with a quote still offers Convert to Quote").not.toContain("Convert to Quote");
      expect(labels, "a work order with a quote still offers Convert to Job").not.toContain("Convert to Job");
      expect(labels.filter((l) => /^Open Quote #\d+$/.test(l)), `More offers ${labels.join(" | ")}`).toHaveLength(1);
      await pageButton(page, "More").first().click();
      await page.getByRole("menuitem", { name: /^Open Quote #\d+$/ }).click();
      await page.waitForURL(new RegExp(`/quotes/${quote.id}(?:[?#]|$)`), { timeout: 30_000 });

      const posts: string[] = [];
      const onRequest = (r: Request): void => {
        if (r.method() === "POST" && /\/rest\/v1\/(quotes|jobs)(?:\?|$)/.test(r.url())) posts.push(r.url());
      };
      page.on("request", onRequest);
      try {
        // ── A stale Convert to Quote link
        await page.goto(`/quotes/new?customer=${customer.id}&requestId=${wo.id}`);
        await expect(page.getByPlaceholder("Title", { exact: true })).toHaveValue(wo.title, { timeout: 30_000 });
        await fillFirstQuoteLine(page, `${customer.tag} Heater diagnostic again`, "95.00");
        await page.getByRole("button", { name: "Save Quote" }).click();
        await expect(vis(page.getByText(/already converted/)).first()).toBeVisible({ timeout: 15_000 });
        await waitUntil(page, () => posts.length > 0, 2_000);
        expect(posts, "a stale Convert to Quote link posted a second quote").toEqual([]);

        // ── A stale Convert to Job link
        await page.goto(`/jobs/new?customer=${customer.id}&requestId=${wo.id}`);
        await expect(vis(page.getByPlaceholder("Title", { exact: true })).first()).toHaveValue(wo.title, {
          timeout: 30_000,
        });
        await vis(page.getByRole("button", { name: "Save Job", exact: true })).first().click();
        await expect(vis(page.getByText(/already converted/)).first()).toBeVisible({ timeout: 15_000 });
        await expect(vis(page.getByText(/Convert Quote #\d+ to a job instead/)).first()).toBeVisible();
        await waitUntil(page, () => posts.length > 0, 2_000);
        expect(posts, "a stale Convert to Job link posted a job").toEqual([]);
      } finally {
        page.off("request", onRequest);
      }

      expect(await select(page, `quotes?select=id&work_order_id=eq.${wo.id}`)).toHaveLength(1);
      expect(await select(page, `jobs?select=id&work_order_id=eq.${wo.id}`)).toEqual([]);
      expect(await statusOf(page, "work_orders", wo.id), "a refused conversion changed the work order").toBe("new");

      fence.expectQuiet();
    });
  });

  test("a converted work order offers no Convert and refuses a stale job link, and a job in the trash does not count as a conversion", async ({
    signedIn: page,
  }, testInfo) => {
    test.setTimeout(240_000);
    const fence = await Fence.install(page);
    const customer = await seedCustomer(page, testInfo, "WO Converted");

    // ── Marked converted, nothing linked (how 46 legacy work orders look)
    const converted = await seed<{ id: string; title: string }>(page, "work_orders", {
      customer_id: customer.id,
      title: `${customer.tag} Converted long ago`,
      status: "converted",
    });
    await page.goto(`/requests/${converted.id}`);
    await expect(
      vis(page.getByRole("combobox").filter({ hasText: /^Converted$/ })),
      "a converted work order's status control does not say Converted",
    ).toBeVisible({ timeout: 30_000 });
    const labels = await workOrderMenuItems(page);
    expect(labels, `More offers ${labels.join(" | ")}`).not.toContain("Convert to Quote");
    expect(labels, `More offers ${labels.join(" | ")}`).not.toContain("Convert to Job");

    const jobPosts: string[] = [];
    const onRequest = (r: Request): void => {
      if (r.method() === "POST" && /\/rest\/v1\/jobs(?:\?|$)/.test(r.url())) jobPosts.push(r.postData() ?? "");
    };
    page.on("request", onRequest);
    try {
      await page.goto(`/jobs/new?customer=${customer.id}&requestId=${converted.id}`);
      await expect(vis(page.getByPlaceholder("Title", { exact: true })).first()).toHaveValue(converted.title, {
        timeout: 30_000,
      });
      await vis(page.getByRole("button", { name: "Save Job", exact: true })).first().click();
      await expect(vis(page.getByText(/already converted/)).first()).toBeVisible({ timeout: 15_000 });
      await waitUntil(page, () => jobPosts.length > 0, 2_000);
    } finally {
      page.off("request", onRequest);
    }
    expect(jobPosts, "a stale Convert to Job link posted a job for a converted work order").toEqual([]);
    expect(await select(page, `jobs?select=id&work_order_id=eq.${converted.id}`)).toEqual([]);

    // ── Its only job is in the trash, so it converts
    const reopened = await seed<{ id: string; title: string }>(page, "work_orders", {
      customer_id: customer.id,
      title: `${customer.tag} Job was trashed`,
      status: "new",
    });
    const trashed = await seed<{ id: string }>(page, "jobs", {
      customer_id: customer.id,
      title: `${customer.tag} Mistaken job`,
      work_order_id: reopened.id,
      status: "unscheduled",
    });
    await trashJob(page, trashed.id);
    await page.goto(`/requests/${reopened.id}`);
    expect(
      await workOrderAction(page, "Convert to Job"),
      "a work order whose only job is in the trash is not offered Convert to Job",
    ).toBe(true);
    await page.waitForURL(JOB_FORM, { timeout: 30_000 });
    await expect(vis(page.getByPlaceholder("Title", { exact: true })).first()).toHaveValue(reopened.title, {
      timeout: 30_000,
    });
    const post = await captureResponse(page, "POST", /\/rest\/v1\/jobs(?:\?|$)/, () =>
      vis(page.getByRole("button", { name: "Save Job", exact: true })).first().click(),
    );
    expect(post, "Save Job never POSTed").not.toBeNull();
    expect(post!.status, `job insert rejected: ${post!.body.slice(0, 300)}`).toBe(201);
    expect(
      await select(page, `jobs?select=id&work_order_id=eq.${reopened.id}&deleted_at=is.null`),
      "the work order should have exactly one live job",
    ).toHaveLength(1);

    fence.expectQuiet();
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 3. Quote -> job, and every way a converted quote becomes convertible again
 *    chain-quote-to-job · quote-detail-convert-to-job · quote-detail-mark-approved
 *    quote-detail-archive · chain-quote-manual-status · rp-quote-mark-status
 *    quotes-list-bulk-archive · chain-quote-bulk-archive · rp-quotes-bulk-archive
 *    chain-quotecreate-convert-to-job · quote-create-convert-to-job · chain-jobs-money-trigger
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("quote -> job (desktop)", () => {
  // Bulk archive exists only in the desktop table (Quotes.tsx:585).
  test.skip(({ isMobile }) => isMobile, "Desktop quote screens; bulk archive has no phone layout");

  test("one quote, one job: the manager's conversion holds, and neither Approved, Archive nor bulk Archive reopens it", async ({
    signedIn: owner,
    signedInAsManager: manager,
  }, testInfo) => {
    test.setTimeout(420_000);
    const ownerFence = await Fence.install(owner);
    const managerFence = await Fence.install(manager);
    const customer = await seedCustomer(owner, testInfo, "Quote Job");

    const wo = await seed<{ id: string }>(owner, "work_orders", {
      customer_id: customer.id,
      title: `${customer.tag} Resurface the pool`,
      description: "Plaster is etched.",
    });

    const subject = `${customer.tag} Pool resurfacing`;
    const quote = await seedQuote(manager, customer.id, {
      subject,
      status: "sent",
      lines: [{ description: `${customer.tag} Resurface: full white plaster`, cents: 250_000 }],
      extra: { work_order_id: wo.id },
    });

    // ── rp-quote-mark-status: the manager can mark a live quote Approved.
    await manager.goto(`/quotes/${quote.id}`);
    await openQuoteMore(manager);
    await expect(
      manager.getByRole("menuitem", { name: "Changes Requested" }),
      "Changes Requested is offered although quote_status has no such value",
    ).toBeDisabled();
    await closeMenu(manager);
    const approvedPatch = await pressQuoteStatusItem(manager, "Approved");
    expect(approvedPatch?.status ?? 0, "Mark as Approved did not reach the database").toBeLessThan(300);
    const approved = await one<{ status: string; approved_at: string | null }>(
      owner,
      `quotes?select=status,approved_at&id=eq.${quote.id}`,
      "approved quote",
    );
    expect(approved.status).toBe("approved");
    expect(approved.approved_at, "approved_at was not stamped").not.toBeNull();

    // ── The manager converts it.
    await manager.goto(`/quotes/${quote.id}`);
    expect(await convertQuoteFromDetail(manager), "Convert to Job is not offered on an approved quote").toBe(true);
    await manager.waitForURL(JOB_PAGE, { timeout: 30_000 });

    const job = await one<{
      id: string;
      quote_id: string | null;
      estimated_cost: number | string | null;
      estimated_cost_cents: number;
      status: string;
    }>(
      owner,
      `jobs?select=id,quote_id,estimated_cost,estimated_cost_cents,status&quote_id=eq.${quote.id}`,
      "job converted from the quote",
    );
    expect(idIn(manager.url(), JOB_PAGE), "Convert to Job opened a different job").toBe(job.id);
    expect(job.status).toBe("unscheduled");
    const quoteNow = await one<{
      status: string;
      converted_at: string | null;
      amount_total: number;
      work_order_id: string | null;
    }>(owner, `quotes?select=status,converted_at,amount_total,work_order_id&id=eq.${quote.id}`, "converted quote");
    expect(quoteNow.status).toBe("converted");
    expect(quoteNow.converted_at, "converted_at was not stamped").not.toBeNull();
    // The job reaches its work order through the quote it was converted from.
    expect(quoteNow.work_order_id, "work order -> quote -> job lost the work order link").toBe(wo.id);
    // chain-jobs-money-trigger: the conversion writes DOLLARS; the trigger owns cents.
    expect(job.estimated_cost_cents, "estimated_cost_cents does not equal the quote total").toBe(quoteNow.amount_total);
    expect(Number(job.estimated_cost)).toBe(quoteNow.amount_total / 100);

    // ── Mark as Approved on the CONVERTED quote, then Convert again.
    await manager.goto(`/quotes/${quote.id}`);
    await openQuoteMore(manager);
    await expect(
      manager.getByRole("menuitem", { name: "Convert to Job" }),
      "control: Convert to Job is still enabled on a converted quote",
    ).toBeDisabled();
    await closeMenu(manager);
    await pressQuoteStatusItem(manager, "Approved");
    expect
      .soft(
        await statusOf(owner, "quotes", quote.id),
        "Mark as Approved overwrote 'converted' (QuoteDetail.tsx:662/:764 has no status guard)",
      )
      .toBe("converted");
    await manager.goto(`/quotes/${quote.id}`);
    if (await convertQuoteFromDetail(manager)) {
      await manager.waitForURL(JOB_PAGE, { timeout: 30_000 }).catch(() => undefined);
    }
    expect
      .soft(
        (await select(owner, `jobs?select=id&quote_id=eq.${quote.id}`)).length,
        "a second job was created from one quote: re-approving re-enabled Convert to Job, and jobs.quote_id has no unique constraint",
      )
      .toBe(1);

    // ── The owner's single Archive.
    if ((await statusOf(owner, "quotes", quote.id)) !== "converted") {
      // Restore the precondition this step is about, rather than testing Archive on some other status.
      await restWrite(owner, "PATCH", `quotes?id=eq.${quote.id}`, { status: "converted" });
    }
    await owner.goto(`/quotes/${quote.id}`);
    await pressQuoteStatusItem(owner, "Archive");
    expect
      .soft(
        await statusOf(owner, "quotes", quote.id),
        "Archive overwrote 'converted' with 'expired' (QuoteDetail.tsx:681/:783 has no status guard)",
      )
      .toBe("converted");
    await owner.goto(`/quotes/${quote.id}`);
    await openQuoteMore(owner);
    await expect
      .soft(
        owner.getByRole("menuitem", { name: "Convert to Job" }),
        "archiving a converted quote made Convert to Job available again",
      )
      .toBeDisabled();
    await closeMenu(owner);

    // ── rp-quotes-bulk-archive: the dispatcher is not offered bulk selection.
    await manager.goto("/quotes");
    await manager.getByPlaceholder("Search quotes...").fill(customer.tag);
    const managerRow = quoteRow(manager, subject);
    await expect(managerRow, "the quote is not in the manager's list").toBeVisible({ timeout: 45_000 });
    await expect(managerRow.getByRole("checkbox"), "bulk selection is admin-only (Quotes.tsx:67)").toHaveCount(0);

    // ── The owner's bulk Archive, after searching the tag (Select All takes every filtered row).
    if ((await statusOf(owner, "quotes", quote.id)) !== "converted") {
      await restWrite(owner, "PATCH", `quotes?id=eq.${quote.id}`, { status: "converted" });
    }
    await owner.goto("/quotes");
    await owner.getByPlaceholder("Search quotes...").fill(customer.tag);
    const ownerRow = quoteRow(owner, subject);
    await expect(ownerRow, "the quote is not in the owner's list").toBeVisible({ timeout: 45_000 });
    await ownerRow.getByRole("checkbox").click();
    const bulk = await captureResponse(owner, "PATCH", /\/rest\/v1\/quotes\?/, () =>
      vis(owner.getByRole("button", { name: /^Archive$/ })).first().click(),
    );
    expect(bulk, "bulk Archive never reached the database").not.toBeNull();
    expect(bulk!.status, bulk!.body.slice(0, 200)).toBeLessThan(300);
    const archivedIds = decodeURIComponent(bulk!.url).match(/id=in\.\(([^)]*)\)/)?.[1].split(",") ?? [];
    expect(archivedIds, "bulk Archive touched quotes other than the one selected").toEqual([quote.id]);
    expect
      .soft(
        await statusOf(owner, "quotes", quote.id),
        "bulk Archive overwrote a converted quote (Quotes.tsx:254 archives any status), re-enabling Convert to Job",
      )
      .toBe("converted");

    ownerFence.expectQuiet();
    managerFence.expectQuiet();
  });

  test("Convert to Job straight from the new-quote form converts the quote, and a failed quote read makes no job and says so", async ({
    signedIn: page,
  }, testInfo) => {
    test.setTimeout(240_000);
    const fence = await Fence.install(page);
    const customer = await seedCustomer(page, testInfo, "QuoteCreate Job");

    const openForm = async (woId: string, woTitle: string, item: string): Promise<void> => {
      await page.goto(`/quotes/new?customer=${customer.id}&requestId=${woId}`);
      await expect(page.getByPlaceholder("Title", { exact: true })).toHaveValue(woTitle, { timeout: 30_000 });
      await fillFirstQuoteLine(page, item, "310.00");
      // The chevron beside Save Quote opens the save dropdown; it has no name of its own.
      await page.getByRole("button", { name: "Save Quote" }).locator("xpath=following-sibling::button[1]").click();
    };

    const wo = await seed<{ id: string; title: string }>(page, "work_orders", {
      customer_id: customer.id,
      title: `${customer.tag} Green pool clean-up`,
      description: "Pool went green over vacation.",
    });
    await openForm(wo.id, wo.title, `${customer.tag} Green-to-clean`);
    await page.getByRole("menuitem", { name: "Convert to Job" }).click();
    await page.waitForURL(JOB_PAGE, { timeout: 45_000 });

    // The work order -> quote -> job chain: the quote carries the work order,
    // the job carries the quote.
    const quote = await one<{ id: string; status: string; converted_at: string | null }>(
      page,
      `quotes?select=id,status,converted_at&work_order_id=eq.${wo.id}`,
      "quote saved by Convert to Job",
    );
    expect(quote.status, "the quote was not marked converted").toBe("converted");
    expect(quote.converted_at, "converted_at was not stamped").not.toBeNull();
    const job = await one<{ id: string; quote_id: string; customer_id: string }>(
      page,
      `jobs?select=id,quote_id,customer_id&quote_id=eq.${quote.id}`,
      "job converted from the new quote",
    );
    expect(idIn(page.url(), JOB_PAGE), "the flow did not land on the new job").toBe(job.id);
    expect(job.customer_id).toBe(customer.id);
    // The job's own "created" row (JB-08). No database trigger writes it, so
    // the conversion has to. activity_log admits no delete, so this row stays.
    await expect
      .poll(
        async () =>
          (await select(page, `activity_log?select=id&entity_type=eq.job&action=eq.created&entity_id=eq.${job.id}`)).length > 0,
        { message: "converting the quote wrote no 'created' activity row for the job", timeout: 15_000 },
      )
      .toBe(true);
    await expect
      .poll(() => statusOf(page, "work_orders", wo.id), { message: "the work order was not marked converted" })
      .toBe("converted");

    // ── The quote re-read fails: the conversion must end with no job, a quote
    //    that is not marked converted, and a message saying it failed.
    const wo2 = await seed<{ id: string; title: string }>(page, "work_orders", {
      customer_id: customer.id,
      title: `${customer.tag} Replace the skimmer lid`,
      description: "Lid cracked.",
    });
    let rereadStubbed = 0;
    const QUOTES = /\/rest\/v1\/quotes\?/;
    await page.route(QUOTES, async (route) => {
      const req = route.request();
      if (req.method() === "OPTIONS") return fulfillPreflight(route);
      if (
        req.method() === "GET" &&
        decodeURIComponent(req.url()).includes("select=subject,notes,customer_id,property_id,amount_total")
      ) {
        rereadStubbed += 1;
        return fulfillJson(route, 500, { code: "XX000", message: "e2e: quote re-read stubbed to fail", details: null, hint: null });
      }
      return route.fallback();
    });
    await openForm(wo2.id, wo2.title, `${customer.tag} Skimmer lid`);
    await page.getByRole("menuitem", { name: "Convert to Job" }).click();
    expect(
      await waitUntil(page, () => rereadStubbed > 0, 30_000),
      "control: the conversion never re-read the quote, so the stub proves nothing",
    ).toBe(true);
    await expect(
      vis(page.getByText("Conversion failed", { exact: true })).first(),
      "the conversion failed and the office was not told",
    ).toBeVisible({ timeout: 20_000 });
    await page.unroute(QUOTES);

    const quote2 = await one<{ id: string; status: string }>(
      page,
      `quotes?select=id,status&work_order_id=eq.${wo2.id}`,
      "second quote",
    );
    expect(await select(page, `jobs?select=id&quote_id=eq.${quote2.id}`), "a job exists built from a failed read").toEqual([]);
    expect(quote2.status, "a conversion that made no job marked the quote converted").not.toBe("converted");

    fence.expectQuiet();
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 4. Job -> invoice, and the quote's money on it
 *    chain-job-to-invoice · chain-invoice-quote-money-carry · chain-job-invoice-deposit-credit
 *    chain-quote-to-job (phone primary button)
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("job -> invoice (desktop and phone)", () => {
  test("Create Invoice from the job page bills the quote: its deposit, discount and tax, and no optional line", async ({
    signedIn: page,
  }, testInfo) => {
    test.setTimeout(240_000);
    const fence = await Fence.install(page);
    const customer = await seedCustomer(page, testInfo, "Job Invoice");

    const MAIN = 20_000;
    const OPTIONAL = 3_000; // not 5_000: an optional line equal to the deposit would cancel the deposit bug out
    const DISCOUNT = 1_000;
    const DEPOSIT = 5_000;
    const RATE = 7;
    const quoteTotal = MAIN - DISCOUNT + Math.round(((MAIN - DISCOUNT) * RATE) / 100); // QuoteCreate's own formula

    const quote = await seedQuote(page, customer.id, {
      subject: `${customer.tag} Pump rebuild`,
      status: "approved",
      lines: [
        { description: `${customer.tag} Pump rebuild: labor and seals`, cents: MAIN },
        { description: `[OPTIONAL] ${customer.tag} Salt cell: upgrade`, cents: OPTIONAL },
      ],
      amountTotal: quoteTotal,
      taxRate: RATE,
      discountCents: DISCOUNT,
      depositPaidCents: DEPOSIT,
    });

    await page.goto(`/quotes/${quote.id}`);
    expect(await convertQuoteFromDetail(page), "Convert to Job is not offered on an approved quote").toBe(true);
    await page.waitForURL(JOB_PAGE, { timeout: 30_000 });
    const jobId = idIn(page.url(), JOB_PAGE);

    const { body, invoiceId } = await saveInvoiceFromJobPage(page, jobId, fence);

    expect(body.action).toBe("create");
    expect(body.draft_only, "Save must be a draft-only create; anything else reaches Stripe").toBe(true);
    expect(body.job_id).toBe(jobId);
    expect(body.customer_id).toBe(customer.id);

    const lines = wireLines(body);
    const deposit = lines.filter((l) => l.description.startsWith("Less: Deposit already paid"));
    const discount = lines.filter((l) => /^Discount\b/.test(l.description));
    const tax = lines.filter((l) => l.description.startsWith("Tax ("));
    expect(deposit.map(lineCents), "the quote's paid deposit was not credited exactly once").toEqual([-DEPOSIT]);
    expect(discount.map(lineCents), "the quote's discount did not reach the invoice").toEqual([-DISCOUNT]);
    expect(tax.length, "the quote's tax rate did not reach the invoice").toBe(1);

    expect
      .soft(
        lines.filter((l) => l.description.includes("[OPTIONAL]")).map((l) => `${l.description} ${lineCents(l)}`),
        "an optional quote line — excluded from the quote total (QuoteCreate.tsx:238) — is billed at full price " +
          "(InvoiceCreate.tsx:185-187)",
      )
      .toEqual([]);

    // The tax base is whatever goods the app billed, less the discount, BEFORE the deposit credit.
    const goods = lines.filter((l) => !deposit.includes(l) && !discount.includes(l) && !tax.includes(l));
    const goodsCents = goods.reduce((sum, l) => sum + lineCents(l), 0);
    expect
      .soft(
        lineCents(tax[0]),
        "tax was computed after the automatic deposit line was already in the subtotal, so the invoice under-bills " +
          "by deposit x rate (InvoiceCreate.tsx:275-278, :510-513)",
      )
      .toBe(Math.round(((goodsCents - DISCOUNT) * RATE) / 100));

    const invoice = await one<{
      id: string;
      status: string;
      job_id: string | null;
      amount_due: number;
      stripe_invoice_id: string | null;
    }>(page, `invoices?select=id,status,job_id,amount_due,stripe_invoice_id&job_id=eq.${jobId}`, "invoice from the job");
    expect(invoice.id).toBe(invoiceId);
    expect(invoice.status).toBe("draft");
    expect(invoice.stripe_invoice_id, "a saved draft reached Stripe").toBeNull();
    expect(invoice.amount_due, "amount_due disagrees with the line items the app sent").toBe(
      lines.reduce((sum, l) => sum + lineCents(l), 0),
    );

    fence.expectQuiet();
  });

  test("an options-only job opens with nothing but the deposit credit, and neither Save nor Send lets that below-zero invoice through to manage-invoices", async ({
    signedIn: page,
  }, testInfo) => {
    test.setTimeout(240_000);
    const fence = await Fence.install(page);
    const customer = await seedCustomer(page, testInfo, "Options Refused");
    const DEPOSIT = 5_000;
    const jobId = await seedOptionsOnlyJob(page, customer, { heaterCents: 25_000, depositCents: DEPOSIT });
    const REFUSED = "Invoice total is below $0";

    await openInvoiceFromJobPage(page, jobId);
    await expect
      .poll(
        () =>
          page.evaluate((credit) => [...document.querySelectorAll("input")].some((i) => i.value === credit), DEPOSIT_CREDIT),
        { message: "control: the form did not open with the deposit credit", timeout: 20_000 },
      )
      .toBe(true);

    const toast = vis(page.getByText(REFUSED, { exact: true })).first();

    // Send first: the phone's Review and Send, the desktop's Save and Send as
    // Email. Both are draft_only:false, which creates Stripe objects before the
    // database sees the row.
    if (isPhone(page)) {
      await vis(page.getByRole("button", { name: "Review and Send", exact: true })).first().click();
    } else {
      await vis(page.getByRole("button", { name: "More save options" })).first().click();
      await page.getByRole("menuitem", { name: "Save and Send as Email" }).click();
    }
    await expect(toast, "Send gave no reason for refusing a below-zero invoice").toBeVisible({ timeout: 10_000 });
    await page.locator("[toast-close]").first().click();
    await expect(toast).toHaveCount(0, { timeout: 10_000 });

    await invoiceSaveButton(page).click();
    await expect(toast, "Save gave no reason for refusing a below-zero invoice").toBeVisible({ timeout: 10_000 });
    await settle(page, 5_000);

    expect(
      fence.invoiceCalls.filter((b) => b.action === "create"),
      "a below-zero invoice reached manage-invoices create",
    ).toEqual([]);
    expect(page.url(), "the form navigated away as if it had saved").toMatch(/\/invoices\/new\?jobId=/);
    expect(await select(page, `invoices?select=id&job_id=eq.${jobId}`), "an invoice was saved").toEqual([]);

    fence.expectQuiet();
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 5. Invoices against job state
 *    chain-job-invoice-deposit-credit · chain-invoice-quote-money-carry (c)
 *    chain-invoice-delete-job · jobs-billing-invoices-tab · chain-trash-fence-invoice
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("invoices against job state (desktop)", () => {
  test.skip(({ isMobile }) => isMobile, "The phone path to the invoice form is covered by the job -> invoice test");

  test("a second invoice from a job copies none of the quote and credits nothing", async ({ signedIn: page }, testInfo) => {
    test.setTimeout(240_000);
    const fence = await Fence.install(page);
    const customer = await seedCustomer(page, testInfo, "Second Paid");
    const REPAIR = 40_000;

    // ── A job whose first invoice was paid by check. No deposit anywhere.
    const plain = await seedQuote(page, customer.id, {
      subject: `${customer.tag} Filter replacement`,
      status: "approved",
      lines: [{ description: `${customer.tag} Cartridge filter: install`, cents: 20_000 }],
    });
    const job1 = await seed<{ id: string }>(page, "jobs", {
      customer_id: customer.id,
      title: `${customer.tag} Filter replacement`,
      quote_id: plain.id,
      status: "complete",
    });
    const first = await createDraftInvoice(page, {
      customerId: customer.id,
      jobId: job1.id,
      description: `${customer.tag} Filter replacement, first visit`,
      cents: 20_000,
    });
    const paid = await invokeFunction(page, "manage-invoices", {
      action: "collect_payment",
      allocations: [{ invoice_id: first.id, amount_cents: 20_000 }],
      method: "check",
      note: `${customer.tag} check #1001`,
    });
    expect(paid.status, `recording the check failed: ${paid.body.slice(0, 300)}`).toBe(200);
    const firstAfter = await one<{ status: string; amount_paid: number }>(
      page,
      `invoices?select=status,amount_paid&id=eq.${first.id}`,
      "invoice paid by check",
    );
    expect(firstAfter.status).toBe("paid");
    expect(firstAfter.amount_paid).toBe(20_000);

    // The first invoice billed the quote. The second is a separate repair: it
    // opens with none of the quote and says why, and bills only what is added.
    const again = await saveInvoiceFromJobPage(page, job1.id, fence, async (p) => {
      await expect(
        vis(p.getByRole("note").filter({ hasText: "This job already has 1 invoice" })).first(),
        "the form does not say why the quote was not copied",
      ).toBeVisible({ timeout: 20_000 });
      await addInvoiceLine(p, `${customer.tag} Pump: seal repair`, "400");
    });
    expect(again.body.draft_only, "Save must be a draft-only create; anything else reaches Stripe").toBe(true);
    const lines = wireLines(again.body);
    expect(
      lines.filter((l) => l.description.includes("Cartridge filter")).map(lineCents),
      `the second invoice billed the quote's line again (IP-51): ${JSON.stringify(lines)}`,
    ).toEqual([]);
    expect(depositCredits(again.body), `the second invoice carries a credit: ${JSON.stringify(lines)}`).toEqual([]);
    expect(
      lines.reduce((sum, l) => sum + lineCents(l), 0),
      `the second invoice is not the repair the office added: ${JSON.stringify(lines)}`,
    ).toBe(REPAIR);
    const invoice = await one<{ amount_due: number }>(
      page,
      `invoices?select=amount_due&id=eq.${again.invoiceId}`,
      "second invoice from the job",
    );
    expect(invoice.amount_due).toBe(REPAIR);

    fence.expectQuiet();
  });

  test("a second invoice while the first is still a draft bills neither the quote, its deposit nor its discount again", async ({
    signedIn: page,
  }, testInfo) => {
    test.setTimeout(300_000);
    const fence = await Fence.install(page);
    const customer = await seedCustomer(page, testInfo, "Second Unpaid");
    const MAIN = 20_000;
    const DEPOSIT = 5_000;
    const DISCOUNT = 2_000;
    const REPAIR = 40_000;

    const quote = await seedQuote(page, customer.id, {
      subject: `${customer.tag} Pump rebuild`,
      status: "approved",
      lines: [{ description: `${customer.tag} Pump rebuild: labor and seals`, cents: MAIN }],
      amountTotal: MAIN - DISCOUNT,
      discountCents: DISCOUNT,
      depositPaidCents: DEPOSIT,
    });
    const job = await seed<{ id: string }>(page, "jobs", {
      customer_id: customer.id,
      title: `${customer.tag} Pump rebuild`,
      quote_id: quote.id,
      status: "complete",
    });

    // The first invoice, through the page: the quote, less its discount and deposit. Left a draft.
    const first = await saveInvoiceFromJobPage(page, job.id, fence);
    const firstLines = wireLines(first.body);
    expect(depositCredits(first.body), "control: the first invoice did not credit the deposit").toEqual([-DEPOSIT]);
    expect(
      firstLines.filter((l) => /^Discount\b/.test(l.description)).map(lineCents),
      "control: the first invoice did not carry the quote's discount",
    ).toEqual([-DISCOUNT]);
    expect(await statusOf(page, "invoices", first.invoiceId)).toBe("draft");
    const mark = await markDocument(page);

    const second = await saveInvoiceFromJobPage(
      page,
      job.id,
      fence,
      async (p) => {
        await expect(
          vis(p.getByRole("note").filter({ hasText: "deposit is credited only on the job's first invoice" })).first(),
          "the form does not name the quote's deposit",
        ).toBeVisible({ timeout: 20_000 });
        await addInvoiceLine(p, `${customer.tag} Heater: igniter repair`, "400");
      },
      "in-app",
    );
    expect(await sameDocument(page, mark), "the page reloaded between the two invoices, so no cached read was tested").toBe(
      true,
    );
    expect(second.body.draft_only, "Save must be a draft-only create; anything else reaches Stripe").toBe(true);
    const lines = wireLines(second.body);
    expect(
      lines.filter((l) => l.description.includes("Pump rebuild")).map(lineCents),
      `the second invoice billed the quote's line again (IP-51): ${JSON.stringify(lines)}`,
    ).toEqual([]);
    expect(depositCredits(second.body), `the second invoice credited the deposit again (IP-51): ${JSON.stringify(lines)}`).toEqual(
      [],
    );
    expect(
      lines.filter((l) => /^Discount\b/.test(l.description)).map(lineCents),
      `the second invoice took the quote's discount off again (IP-52): ${JSON.stringify(lines)}`,
    ).toEqual([]);
    expect(lines.reduce((sum, l) => sum + lineCents(l), 0)).toBe(REPAIR);

    fence.expectQuiet();
  });

  test("an add-on the customer accepted is billed from the quote's add-on list, once", async ({ signedIn: page }, testInfo) => {
    test.setTimeout(300_000);
    const fence = await Fence.install(page);
    const customer = await seedCustomer(page, testInfo, "Options Add");
    const PICKED = 25_000;
    const OTHER = 40_000;
    const DEPOSIT = 5_000;
    const jobId = await seedOptionsOnlyJob(page, customer, { heaterCents: PICKED, depositCents: DEPOSIT });
    const heater = `${customer.tag} Gas heater: install`;
    const pump = `${customer.tag} Heat pump: install`;
    const addOnRow = (p: Page, name: string): Locator => vis(p.getByRole("listitem").filter({ hasText: name })).first();

    const first = await saveInvoiceFromJobPage(page, jobId, fence, async (p) => {
      await expect(addOnRow(p, heater), "the form does not list the quote's add-ons (IP-56)").toBeVisible({ timeout: 20_000 });
      await expect(addOnRow(p, pump)).toBeVisible();
      await addOnRow(p, heater).getByRole("button", { name: "Add", exact: true }).click();
      await expect(addOnRow(p, heater).getByRole("button", { name: "On this invoice" })).toBeDisabled();
    });
    const lines = wireLines(first.body);
    expect(
      lines.filter((l) => l.description.includes("[OPTIONAL]")).map((l) => l.description),
      "an add-on was billed with its [OPTIONAL] prefix",
    ).toEqual([]);
    expect(lines.filter((l) => l.description === heater).map(lineCents)).toEqual([PICKED]);
    expect(depositCredits(first.body)).toEqual([-DEPOSIT]);
    expect(lines.reduce((sum, l) => sum + lineCents(l), 0)).toBe(PICKED - DEPOSIT);
    const mark = await markDocument(page);

    // The customer later takes the heat pump too. The heater is marked billed,
    // and adding the pump brings back no deposit credit.
    const second = await saveInvoiceFromJobPage(
      page,
      jobId,
      fence,
      async (p) => {
        await expect(addOnRow(p, heater).getByRole("button", { name: "Already billed" })).toBeDisabled({ timeout: 20_000 });
        await addOnRow(p, pump).getByRole("button", { name: "Add", exact: true }).click();
      },
      "in-app",
    );
    expect(await sameDocument(page, mark)).toBe(true);
    const secondLines = wireLines(second.body);
    expect(secondLines.map((l) => l.description)).toEqual([pump]);
    expect(depositCredits(second.body)).toEqual([]);
    expect(secondLines.reduce((sum, l) => sum + lineCents(l), 0)).toBe(OTHER);

    fence.expectQuiet();
  });

  test("a quote of optional add-ons only: the invoice bills none of them and still credits the deposit the customer paid", async ({
    signedIn: page,
  }, testInfo) => {
    test.setTimeout(240_000);
    const fence = await Fence.install(page);
    const customer = await seedCustomer(page, testInfo, "Options Deposit");

    const PICKED = 25_000;
    const OTHER = 40_000;
    const DEPOSIT = 5_000;

    // An options quote: QuoteCreate leaves every optional line out of
    // amount_total, so it is 0, yet a flat deposit was still collected on it.
    // No tax and no discount, so the tax-after-deposit bug cannot move the numbers.
    const quote = await seedQuote(page, customer.id, {
      subject: `${customer.tag} Heater options`,
      status: "approved",
      lines: [
        { description: `[OPTIONAL] ${customer.tag} Gas heater: install`, cents: PICKED },
        { description: `[OPTIONAL] ${customer.tag} Heat pump: install`, cents: OTHER },
      ],
      amountTotal: 0,
      depositPaidCents: DEPOSIT,
    });
    const job = await seed<{ id: string }>(page, "jobs", {
      customer_id: customer.id,
      title: `${customer.tag} Heater options`,
      quote_id: quote.id,
      status: "complete",
    });

    // Nobody unticked "Mark as optional", so the office types in the add-on the customer chose.
    const { body, invoiceId } = await saveInvoiceFromJobPage(page, job.id, fence, (p) =>
      addInvoiceLine(p, `${customer.tag} Gas heater: install`, "250"),
    );
    expect(body.draft_only, "Save must be a draft-only create; anything else reaches Stripe").toBe(true);

    const lines = wireLines(body);
    expect
      .soft(
        lines.filter((l) => l.description.includes("[OPTIONAL]")).map((l) => `${l.description} ${lineCents(l)}`),
        "an optional quote line the customer never ordered was billed (InvoiceCreate.tsx job prefill)",
      )
      .toEqual([]);
    expect
      .soft(
        lines.filter((l) => l.description.startsWith("Less: Deposit already paid")).map(lineCents),
        "the deposit paid on a quote of optional lines only was not credited: the credit was gated on there being billable quote lines",
      )
      .toEqual([-DEPOSIT]);
    expect(
      lines.reduce((sum, l) => sum + lineCents(l), 0),
      `the invoice total is not the chosen add-on less the deposit: ${JSON.stringify(lines)}`,
    ).toBe(PICKED - DEPOSIT);

    const invoice = await one<{ id: string; amount_due: number }>(
      page,
      `invoices?select=id,amount_due&job_id=eq.${job.id}`,
      "invoice from the options-only job",
    );
    expect(invoice.id).toBe(invoiceId);
    expect(invoice.amount_due).toBe(PICKED - DEPOSIT);

    fence.expectQuiet();
  });

  test("a later invoice on an options-only job credits nothing, even straight after the first was paid: the deposit came off the first invoice, and what it paid offsets no line", async ({
    signedIn: page,
  }, testInfo) => {
    test.setTimeout(300_000);
    const fence = await Fence.install(page);
    const customer = await seedCustomer(page, testInfo, "Options Second");

    const PICKED = 25_000;
    const DEPOSIT = 5_000;
    const REPAIR = 40_000;
    const jobId = await seedOptionsOnlyJob(page, customer, { heaterCents: PICKED, depositCents: DEPOSIT });

    // The first invoice, through the page: the heater the customer chose, less the deposit.
    const first = await saveInvoiceFromJobPage(page, jobId, fence, (p) =>
      addInvoiceLine(p, `${customer.tag} Gas heater: install`, "250"),
    );
    expect(depositCredits(first.body), "control: the first invoice did not credit the deposit").toEqual([-DEPOSIT]);
    const mark = await markDocument(page);

    // The customer pays it by check.
    const paid = await invokeFunction(page, "manage-invoices", {
      action: "collect_payment",
      allocations: [{ invoice_id: first.invoiceId, amount_cents: PICKED - DEPOSIT }],
      method: "check",
      note: `${customer.tag} check #1002`,
    });
    expect(paid.status, `recording the check failed: ${paid.body.slice(0, 300)}`).toBe(200);
    const firstAfter = await one<{ status: string; amount_paid: number }>(
      page,
      `invoices?select=status,amount_paid&id=eq.${first.invoiceId}`,
      "first invoice paid by check",
    );
    expect(firstAfter.status).toBe("paid");
    expect(firstAfter.amount_paid).toBe(PICKED - DEPOSIT);

    // The office goes back to the job without a page load and bills a repair.
    // The quote bills no line, so the $200 already paid has nothing to cancel,
    // and the deposit was credited once already. A prefill from the snapshot
    // read before the first invoice existed would credit the deposit again.
    const second = await saveInvoiceFromJobPage(
      page,
      jobId,
      fence,
      (p) => addInvoiceLine(p, `${customer.tag} Heater: igniter repair`, "400"),
      "in-app",
    );
    expect(await sameDocument(page, mark), "the page reloaded between the two invoices, so no cached read was tested").toBe(
      true,
    );
    expect(second.body.draft_only, "Save must be a draft-only create; anything else reaches Stripe").toBe(true);

    const lines = wireLines(second.body);
    expect(
      depositCredits(second.body),
      `the second invoice credited the deposit or the first invoice's payment again (InvoiceCreate.tsx job prefill): ${JSON.stringify(lines)}`,
    ).toEqual([]);
    expect(
      lines.reduce((sum, l) => sum + lineCents(l), 0),
      `the second invoice is not the repair the office added: ${JSON.stringify(lines)}`,
    ).toBe(REPAIR);

    const invoice = await one<{ amount_due: number }>(
      page,
      `invoices?select=amount_due&id=eq.${second.invoiceId}`,
      "second invoice from the options-only job",
    );
    expect(invoice.amount_due).toBe(REPAIR);

    fence.expectQuiet();
  });

  test("a later invoice on an options-only job credits nothing while the first is still unpaid: the first invoice carried the deposit", async ({
    signedIn: page,
  }, testInfo) => {
    test.setTimeout(300_000);
    const fence = await Fence.install(page);
    const customer = await seedCustomer(page, testInfo, "Options Unpaid");

    const PICKED = 25_000;
    const DEPOSIT = 5_000;
    const REPAIR = 40_000;
    const jobId = await seedOptionsOnlyJob(page, customer, { heaterCents: PICKED, depositCents: DEPOSIT });

    const first = await saveInvoiceFromJobPage(page, jobId, fence, (p) =>
      addInvoiceLine(p, `${customer.tag} Gas heater: install`, "250"),
    );
    expect(depositCredits(first.body), "control: the first invoice did not credit the deposit").toEqual([-DEPOSIT]);
    const mark = await markDocument(page);
    const firstRow = await one<{ status: string; amount_due: number; amount_paid: number }>(
      page,
      `invoices?select=status,amount_due,amount_paid&id=eq.${first.invoiceId}`,
      "first invoice, unpaid",
    );
    expect(firstRow).toEqual({ status: "draft", amount_due: PICKED - DEPOSIT, amount_paid: 0 });

    // Net-30 billing: the first invoice is out, nothing is paid on it yet, and
    // the office bills a repair from the same job.
    const second = await saveInvoiceFromJobPage(
      page,
      jobId,
      fence,
      (p) => addInvoiceLine(p, `${customer.tag} Heater: igniter repair`, "400"),
      "in-app",
    );
    expect(await sameDocument(page, mark), "the page reloaded between the two invoices, so no cached read was tested").toBe(
      true,
    );
    expect(second.body.draft_only, "Save must be a draft-only create; anything else reaches Stripe").toBe(true);

    const lines = wireLines(second.body);
    expect(
      depositCredits(second.body),
      `the second invoice credited the deposit the unpaid first invoice already carries (InvoiceCreate.tsx job prefill): ${JSON.stringify(lines)}`,
    ).toEqual([]);
    expect(
      lines.reduce((sum, l) => sum + lineCents(l), 0),
      `the second invoice is not the repair the office added: ${JSON.stringify(lines)}`,
    ).toBe(REPAIR);
    const invoice = await one<{ amount_due: number }>(
      page,
      `invoices?select=amount_due&id=eq.${second.invoiceId}`,
      "second invoice from the options-only job",
    );
    expect(invoice.amount_due).toBe(REPAIR);

    fence.expectQuiet();
  });

  test("an options-only job whose only invoice was voided credits the deposit on the replacement: a void invoice billed nothing", async ({
    signedIn: page,
  }, testInfo) => {
    test.setTimeout(240_000);
    const fence = await Fence.install(page);
    const customer = await seedCustomer(page, testInfo, "Options Void");

    const PICKED = 25_000;
    const DEPOSIT = 5_000;
    const jobId = await seedOptionsOnlyJob(page, customer, { heaterCents: PICKED, depositCents: DEPOSIT });

    const voided = await createDraftInvoice(page, {
      customerId: customer.id,
      jobId,
      description: `${customer.tag} Gas heater: install, less deposit`,
      cents: PICKED - DEPOSIT,
    });
    const voidRes = await invokeFunction(page, "manage-invoices", {
      action: "void",
      invoice_id: voided.id,
      reason: `${customer.tag} wrong heater`,
    });
    expect(voidRes.status, `voiding the draft failed: ${voidRes.body.slice(0, 300)}`).toBe(200);
    expect(await statusOf(page, "invoices", voided.id)).toBe("void");

    const { body, invoiceId } = await saveInvoiceFromJobPage(page, jobId, fence, (p) =>
      addInvoiceLine(p, `${customer.tag} Gas heater: install`, "250"),
    );
    expect(body.draft_only, "Save must be a draft-only create; anything else reaches Stripe").toBe(true);
    expect(
      depositCredits(body),
      `the replacement for a voided invoice did not credit the deposit: ${JSON.stringify(wireLines(body))}`,
    ).toEqual([-DEPOSIT]);
    const invoice = await one<{ amount_due: number }>(
      page,
      `invoices?select=amount_due&id=eq.${invoiceId}`,
      "replacement invoice",
    );
    expect(invoice.amount_due).toBe(PICKED - DEPOSIT);

    fence.expectQuiet();
  });

  test("invoice outcomes: a deleted draft, a void invoice and a trashed job each leave the job in the right state", async ({
    signedIn: page,
  }, testInfo) => {
    test.fail(
      testInfo.project.name === "chromium",
      "Known bug T-chain-conversions-money-19, T-chain-conversions-money-21: deleting a job's only invoice leaves the job 'invoiced', and manage-invoices bills a job in the trash",
    );
    test.setTimeout(300_000);
    const fence = await Fence.install(page);
    const customer = await seedCustomer(page, testInfo, "Invoice Outcomes");

    // ── Delete the job's only draft from its edit screen.
    const jobA = await seed<{ id: string }>(page, "jobs", {
      customer_id: customer.id,
      title: `${customer.tag} Tile cleaning`,
      status: "complete",
    });
    const draft = await createDraftInvoice(page, {
      customerId: customer.id,
      jobId: jobA.id,
      description: `${customer.tag} Tile cleaning`,
      cents: 10_000,
    });
    const statusWithDraft = await statusOf(page, "jobs", jobA.id);
    const draftRow = await one<{ status: string; stripe_invoice_id: string | null }>(
      page,
      `invoices?select=status,stripe_invoice_id&id=eq.${draft.id}`,
      "draft invoice",
    );
    expect(draftRow.status).toBe("draft");
    expect(draftRow.stripe_invoice_id, "the draft has a Stripe invoice, so deleting it is not database-only").toBeNull();
    fence.allowInvoiceDelete.add(draft.id);

    await page.goto(`/invoices/new?edit=${draft.id}`);
    const deleteButton = vis(page.getByRole("button", { name: "Delete", exact: true })).first();
    await expect(deleteButton).toBeVisible({ timeout: 30_000 });
    await deleteButton.click();
    const deleted = await captureResponse(
      page,
      "POST",
      /\/functions\/v1\/manage-invoices/,
      () => vis(page.getByRole("button", { name: /^Confirm( Delete)?\?$/ })).first().click(),
      45_000,
    );
    expect(deleted?.status, `delete failed: ${deleted?.body.slice(0, 300)}`).toBe(200);
    expect(fence.invoiceCalls[fence.invoiceCalls.length - 1]).toMatchObject({ action: "delete", invoice_id: draft.id });
    await page.waitForURL(INVOICES_LIST, { timeout: 30_000 });
    expect(await select(page, `invoices?select=id&id=eq.${draft.id}`), "the invoice is still there").toEqual([]);
    expect
      .soft(
        await statusOf(page, "jobs", jobA.id),
        `the job was '${statusWithDraft}' with the draft and stays that way after its only invoice is deleted ` +
          "(manage-invoices/index.ts:1054-1105 never touches jobs), so it never returns to Requires Invoicing",
      )
      .toBe("complete");
    await page.goto(`/jobs/${jobA.id}`);
    await jobPageReady(page);
    await expect
      .soft(
        vis(page.getByText("Requires Invoicing", { exact: true })).first(),
        "a finished job with no invoice left is not flagged Requires Invoicing",
      )
      .toBeVisible();

    // ── Void another job's only invoice, then set the job back to Completed.
    const jobB = await seed<{ id: string }>(page, "jobs", {
      customer_id: customer.id,
      title: `${customer.tag} Light replacement`,
      status: "complete",
    });
    const toVoid = await createDraftInvoice(page, {
      customerId: customer.id,
      jobId: jobB.id,
      description: `${customer.tag} Light replacement`,
      cents: 12_345,
    });
    const voided = await invokeFunction(page, "manage-invoices", {
      action: "void",
      invoice_id: toVoid.id,
      reason: `${customer.tag} raised in error`,
    });
    expect(voided.status, `void failed: ${voided.body.slice(0, 300)}`).toBe(200);
    expect(await statusOf(page, "invoices", toVoid.id)).toBe("void");
    const reset = await restWrite(page, "PATCH", `jobs?id=eq.${jobB.id}&select=id`, { status: "complete" });
    expect(((reset.json as unknown[] | null) ?? []).length, `could not set the job to complete: ${reset.text}`).toBe(1);

    await page.goto(`/jobs/${jobB.id}`);
    await jobPageReady(page);
    expect(toVoid.invoice_number, "the invoice has no number to find it by").not.toBeNull();
    // By table CELL: the job header can print "#<job_number>", and the two
    // counters are independent, so a bare text match could land on the job.
    const billingRow = vis(
      page
        .getByRole("row")
        .filter({ has: page.getByRole("cell", { name: `#${toVoid.invoice_number}`, exact: true }) }),
    ).first();
    await expect(billingRow, "the void invoice is missing from the job's Billing card").toBeVisible({ timeout: 30_000 });
    await expect(billingRow).toContainText("Void");
    await expect(billingRow.locator("td").nth(4), "the Billing card's total").toHaveText("$123.45");
    await expect
      .soft(
        vis(page.getByText("Requires Invoicing", { exact: true })).first(),
        "a completed job whose only invoice is void still counts as invoiced (JobDetail.tsx:1641-1644)",
      )
      .toBeVisible();
    await billingRow.click();
    await page.waitForURL(new RegExp(`/invoices/${toVoid.id}`), { timeout: 30_000 });

    // ── Bill a job that is in the trash, going around the screen.
    const jobC = await seed<{ id: string }>(page, "jobs", {
      customer_id: customer.id,
      title: `${customer.tag} Deleted by mistake`,
      status: "complete",
    });
    await trashJob(page, jobC.id);
    await page.goto(`/invoices/new?jobId=${jobC.id}`);
    await expect(
      vis(page.getByText(/is in the trash/i)).first(),
      "control: the invoice screen's own trash fence did not hold",
    ).toBeVisible({ timeout: 30_000 });
    const billedTrash = await invokeFunction(page, "manage-invoices", {
      action: "create",
      customer_id: customer.id,
      job_id: jobC.id,
      draft_only: true,
      description: `${customer.tag} should be refused`,
      line_items: [{ description: `${customer.tag} should be refused`, quantity: 1, unit_amount: 5_000 }],
    });
    expect
      .soft(
        billedTrash.status,
        "manage-invoices created an invoice against a job in the trash — the fence is client-only " +
          `(manage-invoices/index.ts:421): ${billedTrash.body.slice(0, 200)}`,
      )
      .toBeGreaterThanOrEqual(400);
    expect
      .soft(await select(page, `invoices?select=id&job_id=eq.${jobC.id}`), "an invoice exists on a trashed job")
      .toEqual([]);

    fence.expectQuiet();
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 6. Database contracts
 *    chain-tenant-safe-links · chain-jobs-money-trigger · chain-document-numbers
 *    quote-number-assignment · invoice-numbering
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("database contracts", () => {
  test.skip(({ isMobile }) => isMobile, "Viewport-independent; runs once, in the desktop project");

  test("links refuse rows that do not exist, the jobs money trigger owns cents, and document numbers only go up", async ({
    signedIn: page,
  }, testInfo) => {
    test.fail(
      testInfo.project.name === "chromium",
      "Known bug T-chain-conversions-money-22: visits.job_id has no foreign key, so a visit can point at a job that does not exist",
    );
    test.setTimeout(180_000);
    const customer = await seedCustomer(page, testInfo, "Contracts");
    const errorCode = (json: unknown): string | undefined => (json as { code?: string } | null)?.code;

    // ── Composite same-tenant FKs refuse a link to nothing.
    for (const [table, column, body] of [
      ["jobs", "quote_id", { title: `${customer.tag} dangling quote` }],
      ["jobs", "property_id", { title: `${customer.tag} dangling property` }],
      ["jobs", "work_order_id", { title: `${customer.tag} dangling work order` }],
      ["quotes", "work_order_id", { subject: `${customer.tag} dangling work order` }],
      ["quotes", "property_id", { subject: `${customer.tag} dangling property` }],
    ] as const) {
      const res = await restWrite(page, "POST", table, { customer_id: customer.id, ...body, [column]: randomUUID() });
      expect(res.status, `${table}.${column} accepted a row that does not exist: ${res.text.slice(0, 200)}`).toBe(409);
      expect(errorCode(res.json), res.text.slice(0, 200)).toBe("23503");
    }
    const ghostInvoiceJob = randomUUID();
    const ghostInvoice = await invokeFunction(page, "manage-invoices", {
      action: "create",
      customer_id: customer.id,
      job_id: ghostInvoiceJob,
      draft_only: true,
      description: `${customer.tag} dangling job`,
      line_items: [{ description: `${customer.tag} dangling job`, quantity: 1, unit_amount: 100 }],
    });
    expect(
      ghostInvoice.status,
      `invoices.job_id accepted a job that does not exist: ${ghostInvoice.body.slice(0, 200)}`,
    ).toBeGreaterThanOrEqual(400);
    expect(await select(page, `invoices?select=id&job_id=eq.${ghostInvoiceJob}`)).toEqual([]);

    // ── visits.job_id has no FK at all (baseline_09_app_reconciliation.sql:154).
    const property = await seed<{ id: string }>(page, "properties", {
      customer_id: customer.id,
      nickname: `${customer.tag} Contracts Pool`,
      line1: `7 ${customer.tag} Contract Way`,
      city: "Tampa",
      state: "FL",
      postal_code: "33601",
    });
    const visit = await restWrite(page, "POST", "visits", {
      property_id: property.id,
      job_id: randomUUID(),
      scheduled_date: localDate(400),
      status: "scheduled",
      title: `${customer.tag} visit for a job that does not exist`,
    });
    const visitRow = firstRow<{ id: string }>(visit.json);
    if (visitRow?.id) owned.paths.push(`visits?id=eq.${visitRow.id}`);
    try {
      expect
        .soft(visit.status, `a visit was accepted for a job that does not exist: ${visit.text.slice(0, 200)}`)
        .toBe(409);
      expect.soft(errorCode(visit.json), visit.text.slice(0, 200)).toBe("23503");
    } finally {
      if (visitRow?.id) {
        const gone = await restWrite(page, "DELETE", `visits?id=eq.${visitRow.id}`);
        expect(gone.status, `could not delete the ghost visit: ${gone.text.slice(0, 200)}`).toBeLessThan(300);
      }
    }

    // ── jobs_reconcile_money: dollars in, cents owned; a NULL dollar write leaves cents alone.
    const priced = await seed<{ id: string; estimated_cost: number | string | null; estimated_cost_cents: number }>(
      page,
      "jobs",
      { customer_id: customer.id, title: `${customer.tag} priced in dollars`, estimated_cost: 123.45 },
    );
    expect(priced.estimated_cost_cents, "the trigger did not fill estimated_cost_cents from dollars").toBe(12_345);
    expect(Number(priced.estimated_cost)).toBe(123.45);
    const cleared = await restWrite(page, "PATCH", `jobs?id=eq.${priced.id}`, { estimated_cost: null });
    expect(cleared.status, cleared.text.slice(0, 200)).toBe(200);
    const clearedRow = firstRow<{ estimated_cost: number | string | null; estimated_cost_cents: number }>(cleared.json);
    expect(clearedRow?.estimated_cost_cents, "a NULL dollar write changed the cents").toBe(12_345);
    expect(Number(clearedRow?.estimated_cost), "dollars must mirror cents after the write").toBe(123.45);

    // ── Numbers: strictly increasing and unique within this sequence. Gaps are
    //    expected — other specs insert into the same tenant concurrently.
    const quoteNumbers: number[] = [];
    for (let i = 1; i <= 3; i++) {
      const q = await seed<{ id: string; quote_number: number | null }>(page, "quotes", {
        customer_id: customer.id,
        subject: `${customer.tag} numbering quote ${i}`,
      });
      quoteNumbers.push(Number(q.quote_number));
    }
    const jobNumbers: number[] = [];
    for (let i = 1; i <= 3; i++) {
      const j = await seed<{ id: string; job_number: number | null }>(page, "jobs", {
        customer_id: customer.id,
        title: `${customer.tag} numbering job ${i}`,
      });
      jobNumbers.push(Number(j.job_number));
    }
    const invoiceNumbers: number[] = [];
    for (let i = 1; i <= 2; i++) {
      const inv = await createDraftInvoice(page, {
        customerId: customer.id,
        description: `${customer.tag} numbering invoice ${i}`,
        cents: 100,
      });
      invoiceNumbers.push(Number(inv.invoice_number));
    }
    for (const [label, numbers] of [
      ["quote_number", quoteNumbers],
      ["job_number", jobNumbers],
      ["invoice_number", invoiceNumbers],
    ] as const) {
      expect(numbers.every((n) => Number.isInteger(n) && n > 0), `${label} was not assigned: ${numbers}`).toBe(true);
      expect(new Set(numbers).size, `${label} repeated: ${numbers}`).toBe(numbers.length);
      for (let i = 1; i < numbers.length; i++) {
        expect(numbers[i], `${label} went backwards: ${numbers}`).toBeGreaterThan(numbers[i - 1]);
      }
    }
  });

  test("a job cannot point at another tenant's property, client, quote or work order", async ({
    signedIn: page,
    signedInWithoutConnect: otherTenant,
  }, testInfo) => {
    test.setTimeout(120_000);
    // READ ONLY in the other tenant: money.spec depends on its rows as they are.
    // Whichever of the other tenant's rows its own owner can read. That tenant
    // may hold no properties, so the client, quote and work order links are
    // tried too; each is a composite same-tenant foreign key on jobs.
    const links: Array<{ table: string; column: string }> = [
      { table: "properties", column: "property_id" },
      { table: "customers", column: "customer_id" },
      { table: "quotes", column: "quote_id" },
      { table: "work_orders", column: "work_order_id" },
    ];
    const found: Array<{ table: string; column: string; id: string }> = [];
    for (const link of links) {
      const rows = await select<{ id: string }>(otherTenant, `${link.table}?select=id&limit=1`).catch(() => []);
      if (rows[0]?.id) found.push({ ...link, id: rows[0].id });
    }
    test.skip(found.length === 0, "The no-Connect tenant has no property, client, quote or work order its session can read");
    testInfo.annotations.push({ type: "links checked", description: found.map((f) => `jobs.${f.column}`).join(", ") });

    const customer = await seedCustomer(page, testInfo, "Foreign Link");
    for (const { table, column, id } of found) {
      expect(
        await select(page, `${table}?select=id&id=eq.${id}`),
        `control: the owner can already read this ${table} row, so it is not another tenant's`,
      ).toEqual([]);
      const res = await restWrite(page, "POST", "jobs?select=id", {
        customer_id: customer.id,
        title: `${customer.tag} pointing at another tenant's ${table}`,
        [column]: id,
      });
      // A row the database wrongly accepted is removed after the test, even
      // when it hangs off the other tenant's client rather than ours.
      const accepted = firstRow<{ id: string }>(res.json);
      if (accepted?.id) owned.paths.push(`jobs?id=eq.${accepted.id}`);
      expect.soft(res.status, `a job was linked to another tenant's ${table} row: ${res.text.slice(0, 200)}`).toBe(409);
      expect.soft((res.json as { code?: string } | null)?.code, res.text.slice(0, 200)).toBe("23503");
    }
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 7. Archive cascades
 *    chain-pool-archive-unlinks-jobs (the client-archive cascade is crm-writes.spec.ts)
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("archive cascades (desktop)", () => {
  test.skip(({ isMobile }) => isMobile, "Bulk selection on /pools is the desktop table");

  test("archiving pools, one at a time or in bulk, leaves finished jobs linked to their pool", async ({
    signedIn: page,
  }, testInfo) => {
    test.setTimeout(420_000);
    const fence = await Fence.install(page);
    const customer = await seedCustomer(page, testInfo, "Archive Cascade");

    // Two properties: the most this file ever holds at once (plan pool cap).
    const addressA = `101 ${customer.tag} Alpha Way`;
    const addressB = `202 ${customer.tag} Bravo Way`;
    const propertyA = await seed<{ id: string }>(page, "properties", {
      customer_id: customer.id,
      nickname: `${customer.tag} A`,
      line1: addressA,
      city: "Tampa",
      state: "FL",
      postal_code: "33601",
    });
    const propertyB = await seed<{ id: string }>(page, "properties", {
      customer_id: customer.id,
      nickname: `${customer.tag} B`,
      line1: addressB,
      city: "Tampa",
      state: "FL",
      postal_code: "33601",
    });

    const jobOn = (propertyId: string, label: string, extra: Json): Promise<{ id: string }> =>
      seed<{ id: string }>(page, "jobs", {
        customer_id: customer.id,
        property_id: propertyId,
        title: `${customer.tag} ${label}`,
        ...extra,
      });
    // Whether a TRASHED job should keep its link is left to the product owner,
    // so only complete and invoiced work is asserted on.
    const completeA = await jobOn(propertyA.id, "complete on A", { status: "complete" });
    const invoicedA = await jobOn(propertyA.id, "invoiced on A", { status: "invoiced" });
    const openB = await jobOn(propertyB.id, "open on B", { status: "scheduled", scheduled_date: localDate(3) });
    const closedOnA = [completeA.id, invoicedA.id];

    // ── Bulk-archive A on /pools.
    await page.goto("/pools");
    const search = page.getByPlaceholder("Search locations...");
    await search.fill(customer.tag);
    const rowA = poolRow(page, addressA);
    await expect(rowA, "property A is not on /pools").toBeVisible({ timeout: 90_000 });
    await rowA.getByRole("checkbox").click();
    const selectionBar = vis(page.getByText(/location\(s\) selected/)).first().locator("xpath=..");
    await expect(selectionBar).toContainText("1 location(s) selected");
    const jobsUnlink = page
      .waitForResponse((r) => r.request().method() === "PATCH" && /\/rest\/v1\/jobs\?/.test(r.url()), {
        timeout: 60_000,
      })
      .catch(() => null);
    await selectionBar.getByRole("button", { name: "Archive", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Archive", exact: true }).click();
    const unlink = await jobsUnlink;
    expect(unlink, "the bulk archive never reached jobs").not.toBeNull();
    expect(unlink!.status()).toBeLessThan(300);
    const unlinkUrl = decodeURIComponent(unlink!.url());
    expect(unlinkUrl, "the bulk archive did not target property A").toContain(propertyA.id);
    expect(unlinkUrl, "the bulk archive touched property B, which was not selected").not.toContain(propertyB.id);
    await expect.poll(() => propertyActive(page, propertyA.id), { timeout: 30_000 }).toBe(false);

    const afterArchive = await jobPropertyLinks(page, closedOnA);
    for (const id of closedOnA) {
      expect
        .soft(
          afterArchive[id],
          "bulk-archiving a pool unlinked a closed job (Pools.tsx:362-364 has no status filter), " +
            "so finished work loses its service address",
        )
        .toBe(propertyA.id);
    }

    // ── Bulk Unarchive A.
    await choosePoolStatus(page, "Archived");
    await search.fill(customer.tag);
    const archivedRowA = poolRow(page, addressA);
    await expect(archivedRowA, "property A is not in the archived list").toBeVisible({ timeout: 90_000 });
    await archivedRowA.getByRole("checkbox").click();
    await selectionBar.getByRole("button", { name: "Unarchive", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Unarchive", exact: true }).click();
    await expect.poll(() => propertyActive(page, propertyA.id), { timeout: 30_000 }).toBe(true);
    const afterRestore = await jobPropertyLinks(page, closedOnA);
    for (const id of closedOnA) {
      expect
        .soft(afterRestore[id], "Unarchive brought the pool back but not the jobs' link to it (Pools.tsx:383-398)")
        .toBe(propertyA.id);
    }

    // ── Archive B on its own.
    await choosePoolStatus(page, "All");
    await search.fill(customer.tag);
    const rowB = poolRow(page, addressB);
    await expect(rowB, "property B is not on /pools").toBeVisible({ timeout: 90_000 });
    await rowB.getByRole("button", { name: "Archive", exact: true }).click();
    await page
      .getByRole("dialog")
      .filter({ hasText: "Archive Location" })
      .getByRole("button", { name: "Archive", exact: true })
      .click();
    await expect.poll(() => propertyActive(page, propertyB.id), { timeout: 30_000 }).toBe(false);
    expect(
      (await jobPropertyLinks(page, [openB.id]))[openB.id],
      "archiving a single pool unlinked its job",
    ).toBe(propertyB.id);

    fence.expectQuiet();
  });
});
