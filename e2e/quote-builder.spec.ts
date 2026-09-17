import type {
  Browser,
  BrowserContext,
  BrowserContextOptions,
  Locator,
  Page,
  Route,
  TestInfo,
} from "@playwright/test";
import { test, expect, extendExpiredTrial, getCreds, hasCreds, login } from "./fixtures/auth";
import { projectUrl, restSelect, restWrite } from "./fixtures/api";
import { NetworkWatcher, settle } from "./fixtures/network";

/**
 * The quote builder: the Quotes list, the New Quote form and the draft editor
 * on the quote page, checked against the rows they write.
 *
 * Every screen here is driven the way the office drives it (desktop) or the
 * way an owner builds a quote from a phone (Pixel 7), and every write is then
 * read back through PostgREST with the signed-in session. Nothing is asserted
 * on markup alone when a row can say it instead.
 *
 * KNOWN BUGS. Every test asserts the CORRECT product behaviour. Tests marked
 * `test.fail(...)` fail today because of a known bug listed, by the claim id
 * in the marker, in docs/e2e-known-bugs-2026-09-16.md ("Unconfirmed bug"
 * markers name a defect the reviewers split on). When the bug is fixed the
 * test reports "expected to fail, but passed": take the marker off then.
 * Checks on a defect mostly use `expect.soft`, so one defect does not hide
 * the next one in the same flow.
 *
 * SHARED TENANT. Other specs run against "My Pool Company" at the same time.
 *  - Every record carries a per-run tag (E2E-QB-<project>-<run>) in a text
 *    field, and is registered for deletion the moment it exists.
 *  - List counts come from the list response the page itself received, never
 *    from before/after database deltas.
 *  - company_settings and document_settings are never written. Where a test
 *    needs a company setting, the GET is rewritten in the test browser only;
 *    the contract test stubs any write to document_settings and restores the
 *    prior value in a finally block if anything slipped through.
 *  - Nothing is sent. Every messaging and Stripe-creating function is aborted
 *    at the network layer, and afterEach fails the test if one was attempted.
 *
 * ONE SIGN-IN PER ROLE PER FILE. Supabase rate-limits logins, so each role gets
 * one browser context (with the project's device profile), and each test opens
 * a fresh page in it. Pages, routes and init scripts die with the page.
 */

test.describe.configure({ timeout: 240_000 });

/* ── Sessions ─────────────────────────────────────────────────────────────── */

type Role = "owner" | "manager" | "tech";

interface Session {
  context: BrowserContext;
  /** A page that only ever makes REST calls, so a test's UI page is never yanked. */
  api: Page;
  userId: string;
}

const sessions = new Map<Role, Session>();
let testPages: Page[] = [];
/** The anon key, observed from a request the app itself made. */
let apiKey = "";

function contextOptions(testInfo: TestInfo): BrowserContextOptions {
  const u = testInfo.project.use;
  return {
    baseURL: u.baseURL ?? process.env.E2E_BASE_URL ?? "http://localhost:8080",
    viewport: u.viewport,
    userAgent: u.userAgent,
    deviceScaleFactor: u.deviceScaleFactor,
    isMobile: u.isMobile,
    hasTouch: u.hasTouch,
    locale: u.locale,
    timezoneId: u.timezoneId,
  };
}

function watchApiKey(page: Page): void {
  page.on("request", (r) => {
    if (apiKey) return;
    const key = r.headers()["apikey"];
    if (key) apiKey = key;
  });
}

async function readSession(page: Page): Promise<{ token: string | null; userId: string | null }> {
  return page.evaluate(() => {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !/^sb-.+-auth-token$/.test(k)) continue;
      try {
        const v = JSON.parse(localStorage.getItem(k) ?? "");
        const token = v?.access_token ?? v?.currentSession?.access_token ?? null;
        const userId = v?.user?.id ?? v?.currentSession?.user?.id ?? null;
        if (typeof token === "string") return { token, userId: typeof userId === "string" ? userId : null };
      } catch {
        // not the session blob
      }
    }
    return { token: null, userId: null };
  });
}

async function session(browser: Browser, role: Role): Promise<Session> {
  if (role !== "owner") {
    test.skip(
      !hasCreds(role),
      `No ${role} account configured -- see e2e/README.md and e2e/provision-test-staff.sql`,
    );
  }
  const existing = sessions.get(role);
  if (existing) return existing;

  const context = await browser.newContext(contextOptions(test.info()));
  await extendExpiredTrial(context);
  const api = await context.newPage();
  watchApiKey(api);
  await login(api, getCreds(role));
  await settle(api, 8_000);
  const { userId } = await readSession(api);
  if (!userId) throw new Error(`Signed in as ${role} but no user id is in the stored session`);
  const s: Session = { context, api, userId };
  sessions.set(role, s);
  return s;
}

/* ── Outbound safety net ──────────────────────────────────────────────────── */

/** Every call this cluster must never make. Aborted, and the test fails. */
const blocked: string[] = [];

const FORBIDDEN_FUNCTIONS =
  /\/functions\/v1\/(send-quote-email|send-document-sms|send-transactional-email|send-payment-receipt|collect-deposit|create-subscription-checkout|billing-portal)(\?|$)/;

const STRIPE_ACTIONS = new Set([
  "collect_payment",
  "auto_charge",
  "refund_charge",
  "get_charge_detail",
  "create_payment_intent",
  "confirm_payment",
  "wallet",
  "create_setup_intent",
  "delete_payment_method",
]);

async function guardOutbound(page: Page): Promise<void> {
  await page.route(FORBIDDEN_FUNCTIONS, async (route) => {
    blocked.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`);
    await route.abort("blockedbyclient").catch(() => undefined);
  });
  await page.route(/\/functions\/v1\/(manage-invoices|client-portal)(\?|$)/, async (route) => {
    let action = "";
    try {
      const body = route.request().postDataJSON() as { action?: unknown } | null;
      action = typeof body?.action === "string" ? body.action : "";
    } catch {
      action = "";
    }
    if (STRIPE_ACTIONS.has(action)) {
      blocked.push(`${new URL(route.request().url()).pathname} action=${action}`);
      await route.abort("blockedbyclient").catch(() => undefined);
      return;
    }
    await route.fallback();
  });
}

/** A fresh page in the role's signed-in context, closed after the test. */
async function openPage(browser: Browser, role: Role): Promise<Page> {
  const s = await session(browser, role);
  const page = await s.context.newPage();
  watchApiKey(page);
  await guardOutbound(page);
  testPages.push(page);
  return page;
}

/* ── Cleanup ──────────────────────────────────────────────────────────────── */

/** REST paths to DELETE after the current test, drained newest first. */
let trash: string[] = [];
const disposeAfter = (path: string) => trash.push(path);
/** quote-images object paths (without the bucket) to remove after the test. */
let storageTrash: string[] = [];

async function drain(api: Page): Promise<string[]> {
  const stuck: string[] = [];
  const paths = [...trash].reverse();
  trash = [];
  for (const path of paths) {
    const res = await restWrite(api, "DELETE", path).catch((e: Error) => ({
      status: 599,
      json: null,
      text: e.message,
    }));
    if (res.status >= 300) stuck.push(`${path} -> ${res.status} ${res.text.slice(0, 160)}`);
  }
  const objects = [...storageTrash];
  storageTrash = [];
  if (objects.length > 0) {
    const status = await storageRemove(api, objects).catch(() => 599);
    if (status >= 300) stuck.push(`quote-images ${objects.join(", ")} -> ${status}`);
  }
  return stuck;
}

test.afterEach(async () => {
  const leaked = blocked.splice(0);
  for (const p of testPages) await p.close().catch(() => undefined);
  testPages = [];
  const owner = sessions.get("owner");
  const stuck = owner ? await drain(owner.api) : [];
  expect(leaked, `the page tried to send or charge something:\n${leaked.join("\n")}`).toEqual([]);
  expect(stuck, `cleanup failed:\n${stuck.join("\n")}`).toEqual([]);
});

test.afterAll(async () => {
  const owner = sessions.get("owner");
  try {
    if (owner) {
      const stuck = await drain(owner.api);
      if (fixture) {
        for (const id of [fixture.alpha.id, fixture.zulu.id]) stuck.push(...(await purgeCustomer(owner.api, id)));
        const res = await restWrite(
          owner.api,
          "DELETE",
          `products_services?name=like.${encodeURIComponent(`${fixture.tag}*`)}`,
        );
        if (res.status >= 300) stuck.push(`products_services ${fixture.tag}* -> ${res.status}`);
      }
      if (stuck.length > 0) console.error(`STRANDED quote-builder rows:\n${stuck.join("\n")}`);
    }
  } finally {
    for (const s of sessions.values()) await s.context.close().catch(() => undefined);
    sessions.clear();
    fixture = null;
  }
});

/* ── Storage (quote-images) ───────────────────────────────────────────────── */

async function storageHeaders(page: Page): Promise<Record<string, string>> {
  const { token } = await readSession(page);
  if (!token || !apiKey) throw new Error("No session token or api key to call storage with");
  return { Authorization: `Bearer ${token}`, apikey: apiKey, "Content-Type": "application/json" };
}

async function storageList(page: Page, prefix: string): Promise<string[]> {
  const base = await projectUrl(page);
  const res = await page.request.post(`${base}/storage/v1/object/list/quote-images`, {
    headers: await storageHeaders(page),
    data: { prefix, limit: 100, offset: 0 },
    failOnStatusCode: false,
  });
  if (!res.ok()) throw new Error(`listing quote-images/${prefix} answered ${res.status()}`);
  return ((await res.json()) as Array<{ name: string }>).map((o) => o.name);
}

async function storageRemove(page: Page, paths: string[]): Promise<number> {
  const base = await projectUrl(page);
  const res = await page.request.delete(`${base}/storage/v1/object/quote-images`, {
    headers: await storageHeaders(page),
    data: { prefixes: paths },
    failOnStatusCode: false,
  });
  return res.status();
}

/* ── Rows ─────────────────────────────────────────────────────────────────── */

interface QuoteRow {
  id: string;
  company_id: string;
  quote_number: number | null;
  subject: string | null;
  status: string;
  customer_id: string;
  property_id: string | null;
  created_by: string | null;
  amount_total: number;
  discount_amount: number | null;
  tax_rate: number | string | null;
  subtotal_cents: number;
  tax_cents: number;
  deposit_mode: string | null;
  deposit_type: string | null;
  deposit_value: number | string | null;
  deposit_required_cents: number;
  deposit_paid_cents: number;
  notes: string | null;
  internal_notes: string | null;
  contract_text: string | null;
  work_order_id: string | null;
  sent_at: string | null;
  created_at: string;
}

interface LineRow {
  id: string;
  quote_id: string;
  description: string;
  quantity: number | string;
  unit_amount: number | null;
  amount: number | null;
  sort_order: number;
  product_id: string | null;
}

interface ProductRow {
  id: string;
  name: string;
  unit_cost: number | string | null;
  unit_cost_cents: number;
  unit_price_cents: number;
}

const enc = encodeURIComponent;

async function rowsOf<T>(api: Page, path: string): Promise<T[]> {
  return (await restSelect(api, path)) as T[];
}

async function quoteById(api: Page, id: string): Promise<QuoteRow | undefined> {
  return (await rowsOf<QuoteRow>(api, `quotes?id=eq.${id}&select=*`))[0];
}

async function quotesBySubject(api: Page, subject: string): Promise<QuoteRow[]> {
  return rowsOf<QuoteRow>(api, `quotes?subject=eq.${enc(subject)}&select=*&order=created_at.asc`);
}

async function linesOf(api: Page, quoteId: string): Promise<LineRow[]> {
  return rowsOf<LineRow>(api, `quote_line_items?quote_id=eq.${quoteId}&select=*&order=sort_order.asc`);
}

async function insertRow<T extends { id: string }>(
  api: Page,
  table: string,
  body: Record<string, unknown>,
  register = true,
): Promise<T> {
  const res = await restWrite(api, "POST", table, body);
  expect(res.status, `could not seed ${table}: ${res.status} ${res.text.slice(0, 300)}`).toBeLessThan(300);
  const row = (res.json as T[])[0];
  if (register) disposeAfter(`${table}?id=eq.${row.id}`);
  return row;
}

interface SeedLine {
  name: string;
  desc?: string;
  qty?: number;
  cents: number;
  optional?: boolean;
  productId?: string | null;
}

const lineDescription = (l: SeedLine) => `${l.optional ? "[OPTIONAL] " : ""}${l.name}: ${l.desc ?? ""}`;

async function seedQuote(api: Page, fields: Record<string, unknown>, lines: SeedLine[] = []): Promise<QuoteRow> {
  const nonOptional = lines
    .filter((l) => !l.optional)
    .reduce((s, l) => s + Math.round((l.qty ?? 1) * l.cents), 0);
  const quote = await insertRow<QuoteRow>(api, "quotes", { status: "draft", amount_total: nonOptional, ...fields });
  if (lines.length > 0) {
    const res = await restWrite(
      api,
      "POST",
      "quote_line_items",
      lines.map((l, i) => ({
        quote_id: quote.id,
        description: lineDescription(l),
        quantity: l.qty ?? 1,
        unit_amount: l.cents,
        amount: Math.round((l.qty ?? 1) * l.cents),
        sort_order: i,
        product_id: l.productId ?? null,
      })),
    );
    expect(res.status, `could not seed quote lines: ${res.text.slice(0, 300)}`).toBeLessThan(300);
  }
  return quote;
}

/* ── The file's own customers and catalog item ────────────────────────────── */

interface Fixture {
  tag: string;
  alpha: { id: string; name: string };
  zulu: { id: string; name: string };
  property: { id: string; nickname: string; line1: string };
  /** What the property picker on the quote form shows for it. */
  propertyOption: string;
  addrToken: string;
  catalog: { id: string; name: string; cents: number };
}

let fixture: Fixture | null = null;

const rand = () => Math.random().toString(36).slice(2, 8);

async function purgeCustomer(api: Page, customerId: string): Promise<string[]> {
  const problems: string[] = [];
  for (const path of [
    `jobs?customer_id=eq.${customerId}`,
    `quotes?customer_id=eq.${customerId}`,
    `work_orders?customer_id=eq.${customerId}`,
    `properties?customer_id=eq.${customerId}`,
    `customers?id=eq.${customerId}`,
  ]) {
    const res = await restWrite(api, "DELETE", path).catch((e: Error) => ({ status: 599, json: null, text: e.message }));
    if (res.status >= 300) problems.push(`${path} -> ${res.status} ${res.text.slice(0, 160)}`);
  }
  return problems;
}

/** Tidy up after runs of this file that died before their afterAll (3h+ old only). */
async function sweepStale(api: Page): Promise<void> {
  const cutoff = enc(new Date(Date.now() - 3 * 3_600_000).toISOString());
  const stale = await rowsOf<{ id: string }>(
    api,
    `customers?select=id&first_name=like.${enc("E2E-QB-*")}&created_at=lt.${cutoff}`,
  );
  for (const s of stale) {
    const problems = await purgeCustomer(api, s.id);
    if (problems.length > 0) console.error(`stale sweep of ${s.id}:\n${problems.join("\n")}`);
  }
  await restWrite(api, "DELETE", `products_services?name=like.${enc("E2E-QB-*")}&created_at=lt.${cutoff}`);
}

async function ensureFixture(browser: Browser): Promise<Fixture> {
  if (fixture) return fixture;
  const { api } = await session(browser, "owner");
  const tag = `E2E-QB-${test.info().project.name}-${Date.now().toString(36)}`;
  await sweepStale(api);

  // `name` is overwritten by sync_customer_display_name as "first last", so the
  // tag leads first_name or a stale sweep could never find the row again.
  const alpha = await insertRow<{ id: string; name: string }>(
    api,
    "customers",
    { first_name: tag, last_name: "Alpha", name: `${tag} Alpha`, email: `${tag.toLowerCase()}-a@example.invalid`, status: "active" },
    false,
  );
  const zulu = await insertRow<{ id: string; name: string }>(
    api,
    "customers",
    { first_name: tag, last_name: "Zulu", name: `${tag} Zulu`, email: `${tag.toLowerCase()}-z@example.invalid`, status: "active" },
    false,
  );
  fixture = {
    tag,
    alpha,
    zulu,
    property: { id: "", nickname: "", line1: "" },
    propertyOption: "",
    addrToken: `Addr${rand()}`,
    catalog: { id: "", name: "", cents: 13750 },
  };
  const nickname = `${tag} Home Pool`;
  const line1 = `${fixture.addrToken} Poolside Way`;
  const property = await insertRow<{ id: string }>(
    api,
    "properties",
    { customer_id: alpha.id, nickname, line1, city: "Tampa", state: "FL", postal_code: "33601" },
    false,
  );
  fixture.property = { id: property.id, nickname, line1 };
  fixture.propertyOption = `${nickname} — ${line1}`;
  const catalogName = `${tag} Catalog Filter`;
  const catalog = await insertRow<{ id: string }>(
    api,
    "products_services",
    { name: catalogName, description: "E2E quote-builder catalog item", type: "service", unit_price_cents: 13750 },
    false,
  );
  fixture.catalog = { id: catalog.id, name: catalogName, cents: 13750 };
  return fixture;
}

async function managerIdentity(browser: Browser): Promise<{ id: string; fullName: string } | null> {
  if (!hasCreds("manager")) return null;
  const owner = await session(browser, "owner");
  const email = getCreds("manager").email;
  const [p] = await rowsOf<{ id: string; user_id: string | null; full_name: string }>(
    owner.api,
    `profiles?select=id,user_id,full_name&email=ilike.${enc(email)}`,
  );
  if (!p) return null;
  const loggedIn = sessions.get("manager");
  return { id: loggedIn?.userId ?? p.user_id ?? p.id, fullName: p.full_name };
}

/* ── UI plumbing ──────────────────────────────────────────────────────────── */

const vis = (l: Locator): Locator => l.filter({ visible: true });
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** How Quotes.tsx and QuoteDetail.tsx render integer cents. */
const appMoney = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;
/** Quotes.tsx formatCentsShort, reproduced so the card check is independent of it. */
function shortMoney(cents: number): string {
  if (cents >= 100000) return `$${Math.round(cents / 100000)}k`;
  if (cents >= 1000) return `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
  return `$${(cents / 100).toFixed(2)}`;
}
const localDate = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const shortDate = (iso: string) => {
  const d = new Date(iso);
  return `${d.toLocaleString("en-US", { month: "short" })} ${d.getDate()}, ${d.getFullYear()}`;
};

const NAME_PH = "Search or type product/service name";
/** A 1x1 PNG. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

function lineRow(page: Page, index: number): Locator {
  return page
    .getByPlaceholder(NAME_PH)
    .nth(index)
    .locator(`xpath=ancestor::div[contains(concat(" ", normalize-space(@class), " "), " pb-5 ")][1]`);
}

/** The name type-ahead closes on a mousedown outside it; the section heading is always safe to press. */
async function closeDropdown(page: Page): Promise<void> {
  await vis(page.getByRole("heading", { name: "Product / Service" })).first().click();
}

async function fillLine(
  page: Page,
  index: number,
  line: { name: string; qty?: string; dollars?: string },
): Promise<void> {
  const row = lineRow(page, index);
  await row.getByPlaceholder(NAME_PH).fill(line.name);
  await closeDropdown(page);
  if (line.qty !== undefined) await row.locator('input[type="number"]').fill(line.qty);
  if (line.dollars !== undefined) {
    const price = row.locator('input[inputmode="decimal"]');
    await price.fill(line.dollars);
    await price.blur();
  }
}

/** The input beside a totals label ("Discount", "Tax") on the form or in the editor. */
function totalsInput(page: Page, label: string): Locator {
  return vis(page.getByText(label, { exact: true })).first().locator("xpath=following-sibling::div[1]//input");
}

function totalsValue(page: Page, label: string): Locator {
  return vis(page.locator(`xpath=//span[normalize-space()="${label}"]/following-sibling::span[1]`)).first();
}

async function pickProperty(page: Page, fx: Fixture): Promise<void> {
  await expect(vis(page.getByText(fx.alpha.name, { exact: true })).first(), "the client card never loaded").toBeVisible({
    timeout: 30_000,
  });
  await vis(page.getByRole("combobox").filter({ hasText: "Select a property" })).first().click();
  await page.getByRole("option", { name: fx.propertyOption }).click();
  await expect(vis(page.getByRole("combobox").filter({ hasText: fx.property.line1 })).first()).toBeVisible();
}

/** Open the New Quote form for the file's client and wait for it to be usable. */
async function openNewQuote(page: Page, fx: Fixture): Promise<void> {
  await page.goto(`/quotes/new?customer=${fx.alpha.id}`);
  await expect(page.getByPlaceholder("Title", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(vis(page.getByText(fx.alpha.name, { exact: true })).first()).toBeVisible({ timeout: 30_000 });
}

async function pressSaveQuote(page: Page): Promise<{ quote: number | null; lines: number | null }> {
  const quote = page
    .waitForResponse((r) => /\/rest\/v1\/quotes(\?|$)/.test(r.url()) && r.request().method() === "POST", {
      timeout: 30_000,
    })
    .catch(() => null);
  const lines = page
    .waitForResponse(
      (r) => /\/rest\/v1\/quote_line_items(\?|$)/.test(r.url()) && r.request().method() === "POST",
      { timeout: 60_000 },
    )
    .catch(() => null);
  await vis(page.getByRole("button", { name: "Save Quote" })).first().click();
  const q = await quote;
  const l = q && q.status() < 300 ? await lines : null;
  return { quote: q?.status() ?? null, lines: l?.status() ?? null };
}

interface Write {
  method: string;
  url: string;
  body: string;
}

/** Every non-GET the page sends to the project, with its body. */
function recordWrites(page: Page): Write[] {
  const writes: Write[] = [];
  page.on("request", (r) => {
    if (["GET", "HEAD", "OPTIONS"].includes(r.method())) return;
    if (!/\/(rest|functions|storage)\/v1\//.test(r.url())) return;
    let body = "";
    try {
      body = r.postData() ?? "";
    } catch {
      body = "";
    }
    writes.push({ method: r.method(), url: r.url(), body });
  });
  return writes;
}

/** Fail the next POST to a table with a 500, the way a dropped connection would. */
async function failPostsTo(page: Page, table: string): Promise<void> {
  await page.route(new RegExp(`/rest/v1/${table}(\\?|$)`), async (route: Route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route
      .fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ code: "XX000", message: "E2E stubbed failure", details: null, hint: null }),
      })
      .catch(() => undefined);
  });
}

/**
 * Rewrite company_settings as the browser reads it. The row itself is never
 * written: this is a tenant-wide setting shared with every other spec.
 */
async function stubCompanySettings(page: Page, patch: Record<string, unknown>): Promise<{ hits: number }> {
  const counter = { hits: 0 };
  await page.route(/\/rest\/v1\/company_settings(\?|$)/, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    counter.hits++;
    const wantsObject = (route.request().headers()["accept"] ?? "").includes("vnd.pgrst.object");
    const res = await route.fetch().catch(() => null);
    let body: unknown = null;
    if (res && res.ok()) {
      try {
        body = await res.json();
      } catch {
        body = null;
      }
    }
    let out: unknown;
    if (Array.isArray(body)) {
      out = body.length > 0 ? body.map((r) => ({ ...(r as Record<string, unknown>), ...patch })) : [patch];
    } else if (body && typeof body === "object") {
      out = { ...(body as Record<string, unknown>), ...patch };
    } else {
      out = wantsObject ? patch : [patch];
    }
    await route
      .fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(out) })
      .catch(() => undefined);
  });
  return counter;
}

async function openMore(page: Page): Promise<void> {
  // A menu that was just used (Print or Save PDF, say) is still animating
  // closed for a moment, and a press on the trigger in that window is dropped.
  // Wait for it to finish closing, then press until the menu is actually open.
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(async () => {
    if (await page.getByRole("menuitem").first().isVisible()) return;
    await vis(page.getByRole("button", { name: "More", exact: true })).first().click();
    await expect(page.getByRole("menuitem").first()).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
}

async function quotePageReady(page: Page): Promise<void> {
  await expect(vis(page.getByText("Job Name", { exact: true })).first()).toBeVisible({ timeout: 30_000 });
}

function quoteSchemaFailures(net: NetworkWatcher): string[] {
  return net
    .schemaFailures()
    .filter((f) => /^(quotes|quote_line_items|products_services|locations|customers|document_settings|company_settings):/.test(f));
}

async function dragLine(page: Page, from: number, to: number): Promise<void> {
  const handles = page.locator('[title="Drag to reorder"]');
  await handles.nth(to).scrollIntoViewIfNeeded();
  const src = await handles.nth(from).boundingBox();
  const dst = await handles.nth(to).boundingBox();
  if (!src || !dst) throw new Error("the drag handles are not on screen");
  const x = src.x + src.width / 2;
  const y = src.y + src.height / 2;
  const targetY = dst.y + dst.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 10, { steps: 5 });
  await page.mouse.move(x, targetY - 20, { steps: 30 });
  await page.mouse.move(x, targetY - 10, { steps: 5 });
  await page.mouse.up();
}

/* ══════════════════════════════════════════════════════════════════════════
 * DESKTOP
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("quote builder, desktop", () => {
  test.skip(({ isMobile }) => !!isMobile, "Desktop layout -- the chromium project runs these");

  /* ── The list ─────────────────────────────────────────────────────────── */

  test("the list searches, filters, sorts, summarises its own response and opens a quote", async ({ browser }) => {
    const fx = await ensureFixture(browser);
    const owner = await session(browser, "owner");
    const manager = await managerIdentity(browser);
    const managerId = manager?.id ?? owner.userId;
    const subjToken = `Subj${rand()}`;
    const now = new Date();
    const iso = (daysAgo: number) => new Date(now.getTime() - daysAgo * 86_400_000).toISOString();

    const specs = [
      { key: "Draft1", status: "draft", cust: fx.alpha, by: owner.userId, cents: 10100, extra: {} },
      { key: "Sent2", status: "sent", cust: fx.zulu, by: owner.userId, cents: 20200, extra: { sent_at: iso(1) } },
      { key: "Viewed3", status: "viewed", cust: fx.alpha, by: owner.userId, cents: 30300, extra: { sent_at: iso(1), viewed_at: iso(0) } },
      { key: "Approved4", status: "approved", cust: fx.alpha, by: owner.userId, cents: 40400, extra: { property_id: fx.property.id, approved_at: iso(0) } },
      { key: "Converted5", status: "converted", cust: fx.zulu, by: managerId, cents: 50500, extra: { converted_at: iso(0) } },
      { key: "Declined6", status: "declined", cust: fx.alpha, by: managerId, cents: 60600, extra: { declined_at: iso(0) } },
      { key: "Expired7", status: "expired", cust: fx.zulu, by: managerId, cents: 70700, extra: {} },
    ];
    const seeded: Array<{ key: string; id: string; subject: string; cust: string; cents: number; by: string }> = [];
    for (const s of specs) {
      const subject = s.key === "Draft1" ? `${fx.tag} ${s.key} ${subjToken}` : `${fx.tag} ${s.key}`;
      const q = await seedQuote(owner.api, {
        customer_id: s.cust.id,
        subject,
        status: s.status,
        amount_total: s.cents,
        created_by: s.by,
        ...s.extra,
      });
      seeded.push({ key: s.key, id: q.id, subject, cust: s.cust.id, cents: s.cents, by: s.by });
    }
    const allKeys = seeded.map((s) => s.key);

    const page = await openPage(browser, "owner");
    const net = NetworkWatcher.attach(page);

    // The rows the page rendered from, page by page, stopping where paginateAll stops.
    const listPages = new Map<number, { limit: number; rows: Promise<QuoteRow[]> }>();
    page.on("response", (res) => {
      const url = res.url();
      if (res.request().method() !== "GET" || !/\/rest\/v1\/quotes\?/.test(url)) return;
      const decoded = decodeURIComponent(url);
      if (!decoded.includes("customers(") || !decoded.includes("locations(") || decoded.includes("id=eq.")) return;
      const params = new URL(url).searchParams;
      listPages.set(Number(params.get("offset") ?? "0"), {
        limit: Number(params.get("limit") ?? "1000"),
        rows: res
          .json()
          .then((b: unknown) => (Array.isArray(b) ? (b as QuoteRow[]) : []))
          .catch(() => [] as QuoteRow[]),
      });
    });
    const listRows = async (): Promise<QuoteRow[]> => {
      const out: QuoteRow[] = [];
      for (const offset of [...listPages.keys()].sort((a, b) => a - b)) {
        const entry = listPages.get(offset);
        if (!entry) continue;
        const rows = await entry.rows;
        out.push(...rows);
        if (rows.length < entry.limit) break;
      }
      return out;
    };

    await page.goto("/quotes");
    await expect(vis(page.locator("tbody tr")).first(), "the quotes table never rendered").toBeVisible({ timeout: 30_000 });
    await settle(page);
    expect(listPages.size, "the list never asked for quotes").toBeGreaterThan(0);

    // ── summary cards, recomputed from the captured response ──
    const all = await listRows();
    for (const s of seeded) {
      expect(all.some((r) => r.id === s.id), `the list response is missing seeded quote ${s.key}`).toBe(true);
    }
    const count = (st: string[]) => all.filter((r) => st.includes(r.status)).length;
    const sum = (st: string[]) => all.filter((r) => st.includes(r.status)).reduce((a, r) => a + (r.amount_total || 0), 0);
    await expect(vis(page.getByText(/^Draft \(\d+\)$/)).first()).toHaveText(`Draft (${count(["draft"])})`);
    await expect(vis(page.getByText(/^Awaiting response \(\d+\)$/)).first()).toHaveText(
      `Awaiting response (${count(["sent", "viewed"])})`,
    );
    await expect(vis(page.getByText(/^Declined \(\d+\)$/)).first()).toHaveText(`Declined (${count(["declined"])})`);
    await expect(vis(page.getByText(/^Approved \(\d+\)$/)).first()).toHaveText(`Approved (${count(["approved"])})`);
    const rate = all.length > 0 ? Math.round((count(["converted"]) / all.length) * 100) : 0;
    await expect(
      vis(page.getByRole("heading", { name: "Conversion rate" })).first().locator("xpath=..").locator("span"),
    ).toHaveText(`${rate}%`);
    const card = (heading: string) =>
      vis(page.getByRole("heading", { name: heading, exact: true }))
        .first()
        .locator(`xpath=ancestor::div[contains(@class,"glass-panel")][1]`);
    await expect(card("Sent").locator("span.text-3xl")).toHaveText(String(count(["sent", "viewed"])));
    await expect(card("Sent").locator("p").last()).toHaveText(shortMoney(sum(["sent", "viewed"])));
    await expect(card("Converted").locator("span.text-3xl")).toHaveText(String(count(["converted"])));
    await expect(card("Converted").locator("p").last()).toHaveText(shortMoney(sum(["converted"])));

    const expectShown = async (keys: string[], why: string) => {
      for (const s of seeded) {
        const shown = keys.includes(s.key);
        await expect(
          vis(page.locator("tbody tr").filter({ hasText: s.subject })),
          `${why}: ${s.key} should be ${shown ? "listed" : "filtered out"}`,
        ).toHaveCount(shown ? 1 : 0);
      }
    };
    const seededOrder = async (): Promise<string[]> => {
      const texts = await vis(page.locator("tbody tr")).allInnerTexts();
      const order: string[] = [];
      for (const t of texts) {
        const hit = seeded.find((s) => t.includes(s.subject));
        if (hit) order.push(hit.key);
      }
      return order;
    };

    // ── search: subject, client name, property address ──
    const search = page.getByPlaceholder("Search quotes...");
    await search.fill(subjToken);
    await expectShown(["Draft1"], "search by subject");
    await search.fill(fx.addrToken);
    await expectShown(["Approved4"], "search by property address");
    await search.fill(fx.zulu.name);
    await expectShown(["Sent2", "Converted5", "Expired7"], "search by client name");
    await search.fill(fx.tag);
    await expectShown(allKeys, "search by the run tag");

    // ── status filter ──
    const statusTrigger = () => vis(page.getByRole("button", { name: /^Status \|/ })).first();
    const popover = () => vis(page.getByRole("dialog")).last();
    await statusTrigger().click();
    await expect(popover().getByRole("button", { name: /^Draft/ })).toBeVisible();
    await popover().getByRole("button", { name: /^Awaiting response/ }).click();
    await expectShown(["Sent2", "Viewed3"], "status Awaiting response");
    await statusTrigger().click();
    await popover().getByRole("button", { name: /^Converted/ }).click();
    await expectShown(["Converted5"], "status Converted");
    await statusTrigger().click();
    await popover().getByRole("button", { name: /^All/ }).click();
    await expectShown(allKeys, "status All");

    // ── created date: a preset and a custom range around today keep them, one in 2000 drops them ──
    await vis(page.getByRole("button", { name: "All", exact: true })).first().click();
    await popover().getByRole("button", { name: "Last 30 days", exact: true }).click();
    await expectShown(allKeys, "created in the last 30 days");
    await vis(page.getByRole("button", { name: "Last 30 days", exact: true })).first().click();
    await popover().locator('input[type="date"]').nth(0).fill(localDate(new Date(now.getTime() - 86_400_000)));
    await popover().locator('input[type="date"]').nth(1).fill(localDate(new Date(now.getTime() + 86_400_000)));
    await popover().getByRole("button", { name: "Apply" }).click();
    await expectShown(allKeys, "custom range around today");
    await vis(page.getByRole("button", { name: "Custom range", exact: true })).first().click();
    await popover().locator('input[type="date"]').nth(0).fill("2000-01-01");
    await popover().locator('input[type="date"]').nth(1).fill("2000-01-02");
    await popover().getByRole("button", { name: "Apply" }).click();
    await expectShown([], "custom range in 2000");
    await vis(page.getByRole("button", { name: "Custom range", exact: true })).first().click();
    await popover().getByRole("button", { name: "All", exact: true }).click();
    await expectShown(allKeys, "date All");

    // ── created by ──
    if (manager) {
      await vis(page.getByRole("button", { name: /^Created by \|/ })).first().click();
      const option = popover().getByRole("button", { name: manager.fullName, exact: true });
      await expect(option, "Created by does not list the manager").toBeVisible();
      await option.click();
      await expectShown(["Converted5", "Declined6", "Expired7"], "created by the manager");
      await vis(page.getByRole("button", { name: /^Created by \|/ })).first().click();
      await popover().getByRole("button", { name: "All", exact: true }).click();
      await expectShown(allKeys, "created by All");
    } else {
      test.info().annotations.push({ type: "skipped-part", description: "no manager account: Created by was not checked" });
    }

    // ── sorting, both ways ──
    const byCents = [...seeded].sort((a, b) => a.cents - b.cents).map((s) => s.key);
    await vis(page.getByRole("columnheader", { name: /Total/ })).first().click();
    await expect.poll(seededOrder, { message: "Total ascending" }).toEqual(byCents);
    await vis(page.getByRole("columnheader", { name: /Total/ })).first().click();
    await expect.poll(seededOrder, { message: "Total descending" }).toEqual([...byCents].reverse());
    const alphaKeys = seeded.filter((s) => s.cust === fx.alpha.id).map((s) => s.key);
    const grouped = (order: string[], firstGroup: string[]) => {
      const lastFirst = Math.max(...firstGroup.map((k) => order.indexOf(k)));
      const firstSecond = Math.min(...order.filter((k) => !firstGroup.includes(k)).map((k) => order.indexOf(k)));
      return order.length === seeded.length && lastFirst < firstSecond;
    };
    await vis(page.getByRole("columnheader", { name: /Client/ })).first().click();
    await expect.poll(async () => grouped(await seededOrder(), alphaKeys), { message: "Client ascending" }).toBe(true);
    await vis(page.getByRole("columnheader", { name: /Client/ })).first().click();
    const zuluKeys = seeded.filter((s) => s.cust === fx.zulu.id).map((s) => s.key);
    await expect.poll(async () => grouped(await seededOrder(), zuluKeys), { message: "Client descending" }).toBe(true);

    // ── a row opens the quote ──
    const draft = seeded[0];
    await vis(page.locator("tbody tr").filter({ hasText: draft.subject })).first().click();
    await expect(page).toHaveURL(new RegExp(`/quotes/${draft.id}$`));

    expect(quoteSchemaFailures(net), quoteSchemaFailures(net).join("\n")).toEqual([]);
  });

  test("the status filter isolates archived quotes, and the Sent and Converted cards drill into their status", async ({
    browser,
  }) => {
    test.fail(
      test.info().project.name === "chromium",
      "Unconfirmed bug T-quote-builder-0: the Status filter has no Archived option, and the Sent and Converted cards show a chevron but do nothing when pressed",
    );
    const fx = await ensureFixture(browser);
    const owner = await session(browser, "owner");
    const draft = await seedQuote(owner.api, {
      customer_id: fx.alpha.id,
      subject: `${fx.tag} ArchDraft ${rand()}`,
      amount_total: 1100,
      created_by: owner.userId,
    });
    const archived = await seedQuote(owner.api, {
      customer_id: fx.alpha.id,
      subject: `${fx.tag} ArchExpired ${rand()}`,
      status: "expired",
      amount_total: 2200,
      created_by: owner.userId,
    });

    const page = await openPage(browser, "owner");
    await page.goto("/quotes");
    await expect(vis(page.locator("tbody tr")).first(), "the quotes table never rendered").toBeVisible({ timeout: 30_000 });
    await page.getByPlaceholder("Search quotes...").fill(fx.tag);
    await expect(vis(page.locator("tbody tr").filter({ hasText: archived.subject ?? "" }))).toHaveCount(1);

    const statusTrigger = () => vis(page.getByRole("button", { name: /^Status \|/ })).first();
    const popover = () => vis(page.getByRole("dialog")).last();
    await statusTrigger().click();
    await expect(popover().getByRole("button", { name: /^Draft/ })).toBeVisible();
    const statusLabels = await popover().getByRole("button").allInnerTexts();
    const archivedOption = popover().getByRole("button", { name: /Archived|Expired/i });
    const archivedOffered = (await archivedOption.count()) > 0;
    expect
      .soft(archivedOffered, `no status option isolates expired (Archived) quotes; offered: ${statusLabels.join(" | ")}`)
      .toBe(true);
    if (archivedOffered) {
      await archivedOption.first().click();
      await expect.soft(vis(page.locator("tbody tr").filter({ hasText: archived.subject ?? "" }))).toHaveCount(1);
      await expect.soft(vis(page.locator("tbody tr").filter({ hasText: draft.subject ?? "" }))).toHaveCount(0);
    } else {
      await page.keyboard.press("Escape");
    }

    // The Sent and Converted cards carry a chevron; pressing one should drill in.
    const card = (heading: string) =>
      vis(page.getByRole("heading", { name: heading, exact: true }))
        .first()
        .locator(`xpath=ancestor::div[contains(@class,"glass-panel")][1]`);
    await page.goto("/quotes");
    await expect(vis(page.locator("tbody tr")).first()).toBeVisible({ timeout: 30_000 });
    await card("Sent").click();
    await expect
      .soft(statusTrigger(), "the Sent card shows a chevron but pressing it does nothing")
      .toHaveText(/Awaiting response/, { timeout: 3_000 });
    await page.goto("/quotes");
    await expect(vis(page.locator("tbody tr")).first()).toBeVisible({ timeout: 30_000 });
    await card("Converted").click();
    await expect
      .soft(statusTrigger(), "the Converted card shows a chevron but pressing it does nothing")
      .toHaveText(/Converted/, { timeout: 3_000 });
  });

  /* ── Creating a quote ─────────────────────────────────────────────────── */

  test("New > Quote from a client page builds a priced draft: catalog, new item, optional, drag, remove, discount, tax", async ({
    browser,
  }) => {
    test.fail(
      test.info().project.name === "chromium",
      "Known bug T-quote-builder-1: the create form never writes quotes.subtotal_cents or tax_cents, and 'Create new item' writes the sale price as the catalog cost without linking the line to the new item",
    );
    const fx = await ensureFixture(browser);
    const owner = await session(browser, "owner");
    const page = await openPage(browser, "owner");
    await page.setViewportSize({ width: 1280, height: 2200 });
    const net = NetworkWatcher.attach(page);
    const writes = recordWrites(page);

    const subject = `${fx.tag} Create ${rand()}`;
    const customName = `${fx.tag} Custom Resurface ${rand()}`;
    const optionalName = `${fx.tag} Optional Heater`;
    const spareName = `${fx.tag} Spare line`;
    disposeAfter(`quotes?subject=eq.${enc(subject)}`);
    disposeAfter(`products_services?name=eq.${enc(customName)}`);

    await page.goto(`/customer/${fx.alpha.id}`);
    await vis(page.getByRole("button", { name: "New", exact: true })).first().click({ timeout: 30_000 });
    await page.getByRole("menuitem", { name: "Quote", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/quotes/new\\?customer=${fx.alpha.id}`));
    await expect(vis(page.getByText(fx.alpha.name, { exact: true })).first(), "the client was not preselected").toBeVisible({
      timeout: 30_000,
    });

    // The client has an active property, so one is required.
    await page.getByPlaceholder("Title", { exact: true }).fill(subject);
    await vis(page.getByRole("button", { name: "Save Quote" })).first().click();
    await expect(page.getByText("⚠ Property is required")).toBeVisible();
    expect(writes.filter((w) => /\/rest\/v1\/quotes(\?|$)/.test(w.url)), "saved without a property").toEqual([]);
    await pickProperty(page, fx);

    // Line 0: typed, then saved to the catalog with "Create new item".
    await fillLine(page, 0, { name: customName, qty: "2", dollars: "45.25" });
    await page.getByPlaceholder(NAME_PH).nth(0).focus();
    const createdItem = page.waitForResponse(
      (r) => /\/rest\/v1\/products_services(\?|$)/.test(r.url()) && r.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Create new item" }).click();
    expect((await createdItem).status(), "Create new item was rejected").toBeLessThan(300);
    await closeDropdown(page);

    // Line 1: picked from the catalog through the name type-ahead.
    await page.getByRole("button", { name: "Add Line Item" }).click();
    await page.getByPlaceholder(NAME_PH).nth(1).fill(fx.catalog.name);
    await page.getByRole("button", { name: new RegExp(`^${escapeRe(fx.catalog.name)}`) }).first().click();
    await expect(lineRow(page, 1).locator('input[inputmode="decimal"]')).toHaveValue(/^137\.50?$/);

    // Line 2: optional.
    await page.getByRole("button", { name: "Add Line Item" }).click();
    await fillLine(page, 2, { name: optionalName, dollars: "60.00" });
    await lineRow(page, 2).getByRole("checkbox").click();
    await expect(lineRow(page, 2).getByRole("checkbox")).toBeChecked();

    // Drag the last line to the top.
    const names = page.getByPlaceholder(NAME_PH);
    await dragLine(page, 2, 0);
    await expect(names.nth(0), "the drag did not move the last line to the top").toHaveValue(optionalName);
    await expect(names.nth(1)).toHaveValue(customName);
    await expect(names.nth(2)).toHaveValue(fx.catalog.name);

    // A spare line, removed again.
    await page.getByRole("button", { name: "Add Line Item" }).click();
    await names.nth(3).fill(spareName);
    await closeDropdown(page);
    await lineRow(page, 3).getByRole("button", { name: "Remove" }).click();
    await expect(names).toHaveCount(3);

    await page.getByRole("button", { name: "Add Discount" }).click();
    await totalsInput(page, "Discount").fill("10.00");
    await totalsInput(page, "Discount").blur();
    await page.getByRole("button", { name: "Add Tax" }).click();
    await totalsInput(page, "Tax").fill("7");

    const subtotal = 2 * 4525 + fx.catalog.cents; // optional line excluded
    const discount = 1000;
    const tax = Math.round(((subtotal - discount) * 7) / 100);
    const total = subtotal - discount + tax;
    await expect(totalsValue(page, "Total")).toHaveText(appMoney(total));

    const saved = await pressSaveQuote(page);
    expect(saved.quote, "quote insert").toBe(201);
    expect(saved.lines, "line item insert").toBe(201);
    await page.waitForURL(/\/quotes(\?|$)/, { timeout: 30_000 });

    const quotes = await quotesBySubject(owner.api, subject);
    expect(quotes.length, "exactly one quote should have been saved").toBe(1);
    const quote = quotes[0];
    expect(quote.status).toBe("draft");
    expect(quote.quote_number, "zz_assign_document_number did not number the quote").not.toBeNull();
    expect(quote.customer_id).toBe(fx.alpha.id);
    expect(quote.property_id).toBe(fx.property.id);
    expect(quote.created_by).toBe(owner.userId);
    expect(quote.discount_amount).toBe(discount);
    expect(Number(quote.tax_rate)).toBe(7);
    expect(quote.amount_total, "amount_total = (non-optional subtotal - discount) x 1.07").toBe(total);
    expect.soft(quote.tax_cents, "quotes.tax_cents is never written by the form").toBe(tax);
    expect
      .soft([subtotal, subtotal - discount], "quotes.subtotal_cents is never written by the form")
      .toContain(quote.subtotal_cents);

    const lines = await linesOf(owner.api, quote.id);
    expect(lines.map((l) => l.sort_order), "sort_order must follow the drag").toEqual([0, 1, 2]);
    expect(lines[0].description).toContain(optionalName);
    expect(lines[0].description.startsWith("[OPTIONAL] "), "the optional line is not marked optional").toBe(true);
    expect(lines[1].description).toContain(customName);
    expect(Number(lines[1].quantity)).toBe(2);
    expect(lines[1].unit_amount).toBe(4525);
    expect(lines[1].amount).toBe(9050);
    expect(lines[2].description).toContain(fx.catalog.name);
    expect(lines[2].product_id, "the type-ahead line lost its catalog row").toBe(fx.catalog.id);
    expect(lines[2].unit_amount).toBe(fx.catalog.cents);
    expect(lines.some((l) => l.description.includes(spareName)), "the removed line was saved").toBe(false);

    const [item] = await rowsOf<ProductRow>(owner.api, `products_services?name=eq.${enc(customName)}&select=*`);
    expect(item, "Create new item wrote no catalog row").toBeTruthy();
    expect(item.unit_price_cents, "the typed sale price").toBe(4525);
    expect
      .soft(Number(item.unit_cost ?? 0), "the sale price was written into the catalog's COST column")
      .not.toBe(45.25);
    expect.soft(lines[1].product_id, "the new catalog row is not linked to the line it was created from").toBe(item.id);

    expect(quoteSchemaFailures(net), quoteSchemaFailures(net).join("\n")).toEqual([]);
  });

  test("a fractional quantity is saved as typed", async ({ browser }) => {
    test.fail(
      test.info().project.name === "chromium",
      "Unconfirmed bug T-quote-builder-2: the Quantity field parses with parseInt, so a quantity of 1.5 is saved as 1",
    );
    const fx = await ensureFixture(browser);
    const owner = await session(browser, "owner");
    const page = await openPage(browser, "owner");
    const subject = `${fx.tag} Qty15 ${rand()}`;
    disposeAfter(`quotes?subject=eq.${enc(subject)}`);

    await openNewQuote(page, fx);
    await page.getByPlaceholder("Title", { exact: true }).fill(subject);
    await pickProperty(page, fx);
    await fillLine(page, 0, { name: `${fx.tag} Chlorine by the gallon`, qty: "1.5", dollars: "10.00" });
    const saved = await pressSaveQuote(page);
    expect(saved.quote).toBe(201);
    expect(saved.lines).toBe(201);

    const [quote] = await quotesBySubject(owner.api, subject);
    const [line] = await linesOf(owner.api, quote.id);
    expect(Number(line.quantity), "quantity 1.5 was truncated (parseInt)").toBe(1.5);
    expect(line.amount).toBe(1500);
    expect(quote.amount_total).toBe(1500);
  });

  test("a zero quantity snaps back to one on the form, and the saved line is what the form showed", async ({ browser }) => {
    const fx = await ensureFixture(browser);
    const owner = await session(browser, "owner");
    const page = await openPage(browser, "owner");
    const subject = `${fx.tag} Qty0 ${rand()}`;
    disposeAfter(`quotes?subject=eq.${enc(subject)}`);

    await openNewQuote(page, fx);
    await page.getByPlaceholder("Title", { exact: true }).fill(subject);
    await pickProperty(page, fx);
    await fillLine(page, 0, { name: `${fx.tag} Nothing at all`, qty: "0", dollars: "25.00" });

    // The field has a minimum of 1 and shows the 1 it will save, before Save is pressed.
    await expect(lineRow(page, 0).locator('input[type="number"]'), "a quantity of 0 was left on the form").toHaveValue("1");
    await expect(lineRow(page, 0).locator("input[disabled]")).toHaveValue("$25.00");
    await expect(totalsValue(page, "Total")).toHaveText(appMoney(2500));

    const saved = await pressSaveQuote(page);
    expect(saved.quote).toBe(201);
    expect(saved.lines).toBe(201);
    const quotes = await quotesBySubject(owner.api, subject);
    expect(quotes.length, "exactly one quote should have been saved").toBe(1);
    const lines = await linesOf(owner.api, quotes[0].id);
    expect(
      lines.map((l) => ({ quantity: Number(l.quantity), unit_amount: l.unit_amount, amount: l.amount })),
      "the saved line differs from what the form showed",
    ).toEqual([{ quantity: 1, unit_amount: 2500, amount: 2500 }]);
    expect(quotes[0].amount_total).toBe(2500);
  });

  test("the Client view preview lists the lines being typed", async ({ browser }) => {
    test.fail(
      test.info().project.name === "chromium",
      "Known bug T-quote-builder-4: the create form's Client view preview shows no lines and no discount, and 'Add Text' adds another priced line",
    );
    const fx = await ensureFixture(browser);
    const page = await openPage(browser, "owner");
    const lineA = `${fx.tag} Preview pump`;
    const lineB = `${fx.tag} Preview optional`;

    await openNewQuote(page, fx);
    await fillLine(page, 0, { name: lineA, dollars: "10.00" });
    await page.getByRole("button", { name: "Add Line Item" }).click();
    await fillLine(page, 1, { name: lineB, dollars: "5.00" });
    await lineRow(page, 1).getByRole("checkbox").click();
    await page.getByRole("button", { name: "Add Discount" }).click();
    await totalsInput(page, "Discount").fill("2.00");
    await totalsInput(page, "Discount").blur();

    // "Add Text" promises a text-only line, not a third priced one.
    await page.getByRole("button", { name: "Add Text" }).click();
    await expect(page.getByPlaceholder(NAME_PH)).toHaveCount(3);
    await expect
      .soft(lineRow(page, 2).locator('input[type="number"], input[inputmode="decimal"]'), "'Add Text' adds an ordinary priced line")
      .toHaveCount(0);
    await lineRow(page, 2).getByRole("button", { name: "Remove" }).click();
    await expect(page.getByPlaceholder(NAME_PH)).toHaveCount(2);

    await page.getByRole("button", { name: "Change" }).click();
    const preview = page.getByRole("dialog").filter({ hasText: "Client Preview" });
    await expect(preview).toBeVisible();
    await expect.soft(preview.getByText(lineA), "the Client view preview shows none of the typed lines").toBeVisible();
    await expect.soft(preview.getByText(lineB), "the optional line is missing from the preview").toBeVisible();
    await expect.soft(preview.getByText("Discount", { exact: true }), "the discount is missing from the preview").toBeVisible();
  });

  test("'Apply to all future quotes' saves the contract as the tenant default, without this run changing document_settings", async ({
    browser,
  }) => {
    test.fail(
      test.info().project.name === "chromium",
      "Known bug T-quote-builder-5: 'Apply to all future quotes' is a checkbox wired to nothing, so ticking it never saves the contract as the default",
    );
    const fx = await ensureFixture(browser);
    const owner = await session(browser, "owner");
    const page = await openPage(browser, "owner");
    const writes = recordWrites(page);
    const subject = `${fx.tag} Contract ${rand()}`;
    const contract = `${fx.tag} Payment is due on completion.`;
    disposeAfter(`quotes?subject=eq.${enc(subject)}`);

    type Settings = { company_id: string; quote_contract_disclaimer: string | null };
    const before = await rowsOf<Settings>(owner.api, "document_settings?select=company_id,quote_contract_disclaimer&order=company_id.asc");
    const settingsWrites: Write[] = [];
    // Any write to document_settings is answered here and never reaches the
    // database: the row is tenant-wide and other specs read it.
    await page.route(/\/rest\/v1\/document_settings(\?|$)/, async (route) => {
      const method = route.request().method();
      if (method === "GET") return route.fallback();
      settingsWrites.push({ method, url: route.request().url(), body: route.request().postData() ?? "" });
      await route.fulfill({ status: method === "POST" ? 201 : 204, body: "" }).catch(() => undefined);
    });

    let after: Settings[] = before;
    try {
      await openNewQuote(page, fx);
      await page.getByPlaceholder("Title", { exact: true }).fill(subject);
      await pickProperty(page, fx);
      await fillLine(page, 0, { name: `${fx.tag} Contract line`, dollars: "80.00" });
      const contractCard = page.getByRole("heading", { name: "Contract / Disclaimer" }).locator("xpath=../..");
      await contractCard.locator("textarea").fill(contract);
      const applyAll = page.getByRole("checkbox", { name: "Apply to all future quotes" });
      await applyAll.click();
      await expect(applyAll).toBeChecked();

      const saved = await pressSaveQuote(page);
      expect(saved.quote).toBe(201);
      await page.waitForURL(/\/quotes(\?|$)/, { timeout: 30_000 });
      await settle(page, 5_000);

      const [quote] = await quotesBySubject(owner.api, subject);
      expect(quote.contract_text).toBe(contract);
      const defaultWrites = [...settingsWrites, ...writes].filter(
        (w) => !/\/rest\/v1\/quotes(\?|$)/.test(w.url) && w.body.includes(contract),
      );
      expect
        .soft(defaultWrites.length, "'Apply to all future quotes' was ticked but the contract was never saved as the default")
        .toBeGreaterThan(0);
    } finally {
      after = await rowsOf<Settings>(owner.api, "document_settings?select=company_id,quote_contract_disclaimer&order=company_id.asc");
      for (const row of before) {
        const now = after.find((a) => a.company_id === row.company_id);
        if (now && now.quote_contract_disclaimer !== row.quote_contract_disclaimer) {
          await restWrite(owner.api, "PATCH", `document_settings?company_id=eq.${row.company_id}`, {
            quote_contract_disclaimer: row.quote_contract_disclaimer,
          });
        }
      }
    }
    expect(after, "document_settings changed during a test that must only read it").toEqual(before);
  });

  test("removing the contract section saves contract_text null", async ({ browser }) => {
    const fx = await ensureFixture(browser);
    const owner = await session(browser, "owner");
    const page = await openPage(browser, "owner");
    const subject = `${fx.tag} NoContract ${rand()}`;
    disposeAfter(`quotes?subject=eq.${enc(subject)}`);

    await openNewQuote(page, fx);
    await page.getByPlaceholder("Title", { exact: true }).fill(subject);
    await pickProperty(page, fx);
    await fillLine(page, 0, { name: `${fx.tag} No contract line`, dollars: "15.00" });
    const heading = page.getByRole("heading", { name: "Contract / Disclaimer" });
    await heading.locator("xpath=..").getByRole("button").click();
    await expect(heading).toHaveCount(0);

    const saved = await pressSaveQuote(page);
    expect(saved.quote).toBe(201);
    const [quote] = await quotesBySubject(owner.api, subject);
    expect(quote.contract_text).toBeNull();
  });

  test("once the contract section is removed from the new quote form, the form offers a way to add it back", async ({
    browser,
  }) => {
    test.fail(
      test.info().project.name === "chromium",
      "Unconfirmed bug T-quote-builder-6: the create form's contract trash button hides the section for good; nothing on the form brings it back",
    );
    const fx = await ensureFixture(browser);
    const page = await openPage(browser, "owner");

    await openNewQuote(page, fx);
    const heading = page.getByRole("heading", { name: "Contract / Disclaimer" });
    await heading.locator("xpath=..").getByRole("button").click();
    await expect(heading).toHaveCount(0);
    await expect(
      vis(page.getByRole("button", { name: /contract|disclaimer/i })),
      "once removed, nothing on the form brings the contract section back",
    ).not.toHaveCount(0, { timeout: 2_000 });
  });

  test("a discount larger than the subtotal is refused instead of saving a negative total", async ({ browser }) => {
    test.fail(
      test.info().project.name === "chromium",
      "Known bug T-quote-builder-8: a discount larger than the subtotal is accepted and saves a negative amount_total",
    );
    const fx = await ensureFixture(browser);
    const owner = await session(browser, "owner");
    const page = await openPage(browser, "owner");
    const subject = `${fx.tag} BigDiscount ${rand()}`;
    disposeAfter(`quotes?subject=eq.${enc(subject)}`);

    await openNewQuote(page, fx);
    await page.getByPlaceholder("Title", { exact: true }).fill(subject);
    await pickProperty(page, fx);
    await fillLine(page, 0, { name: `${fx.tag} Small job`, dollars: "20.00" });
    await page.getByRole("button", { name: "Add Discount" }).click();
    await totalsInput(page, "Discount").fill("50.00");
    await totalsInput(page, "Discount").blur();
    await pressSaveQuote(page);
    await settle(page, 5_000);

    const quotes = await quotesBySubject(owner.api, subject);
    expect(
      quotes.filter((q) => q.amount_total < 0).map((q) => q.amount_total),
      "a discount above the subtotal saved a negative amount_total",
    ).toEqual([]);
  });

  test("New Quote from the list, client picked and cleared, a photo picked, then Cancel: back to the list and nothing uploaded", async ({
    browser,
  }) => {
    const fx = await ensureFixture(browser);
    const page = await openPage(browser, "owner");
    const writes = recordWrites(page);

    // The top bar's Create menu reaches the form too.
    await page.goto("/quotes");
    await page.getByRole("button", { name: "Create", exact: true }).click({ timeout: 30_000 });
    await page.getByRole("menuitem", { name: "Quote", exact: true }).click();
    await expect(page).toHaveURL(/\/quotes\/new$/);
    await page.goto("/quotes");
    await vis(page.getByRole("button", { name: "New Quote" })).first().click({ timeout: 30_000 });
    await expect(page).toHaveURL(/\/quotes\/new$/);

    const combo = page.getByRole("combobox", { name: "Search or select a client..." });
    await combo.click({ timeout: 30_000 });
    await page.getByPlaceholder("Type to search...").fill(fx.alpha.name);
    await page.getByRole("button", { name: new RegExp(escapeRe(fx.alpha.name)) }).first().click({ timeout: 30_000 });
    const clientName = vis(page.getByText(fx.alpha.name, { exact: true })).first();
    await expect(clientName).toBeVisible();
    // The "..." beside the name on the client card clears the client.
    await clientName.locator(`xpath=ancestor::div[contains(@class,"justify-between")][1]`).getByRole("button").click();
    await expect(combo).toBeVisible();
    await combo.click();
    await page.getByPlaceholder("Type to search...").fill(fx.alpha.name);
    await page.getByRole("button", { name: new RegExp(escapeRe(fx.alpha.name)) }).first().click({ timeout: 30_000 });
    await pickProperty(page, fx);

    await fillLine(page, 0, { name: `${fx.tag} Photo never saved`, dollars: "12.00" });
    await lineRow(page, 0).locator('input[type="file"]').setInputFiles({ name: "pool.png", mimeType: "image/png", buffer: PNG });
    await expect(lineRow(page, 0).locator("img")).toBeVisible();

    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(page).toHaveURL(/\/quotes$/);
    await settle(page, 5_000);
    expect(writes.filter((w) => /\/storage\/v1\/object\/quote-images\//.test(w.url)), "an unsaved photo was uploaded").toEqual([]);
    expect(writes.filter((w) => /\/rest\/v1\/quotes(\?|$)/.test(w.url)), "Cancel saved a quote").toEqual([]);
  });

  /* ── Deposits and payment schedules ───────────────────────────────────── */

  test("the company default deposit is applied, a dollar deposit above the total is blocked, and the deposit is saved in full", async ({
    browser,
  }) => {
    test.fail(
      test.info().project.name === "chromium",
      "Known bug T-quote-builder-9: the create form never writes quotes.deposit_required_cents, so a job made from the quote never shows its deposit",
    );
    const fx = await ensureFixture(browser);
    const owner = await session(browser, "owner");
    const page = await openPage(browser, "owner");
    const writes = recordWrites(page);
    const stub = await stubCompanySettings(page, {
      allow_deposits: true,
      default_deposit_type: "percent",
      default_deposit_value: 50,
    });
    const subject = `${fx.tag} Deposit ${rand()}`;
    disposeAfter(`quotes?subject=eq.${enc(subject)}`);

    await openNewQuote(page, fx);
    await page.getByPlaceholder("Title", { exact: true }).fill(subject);
    await pickProperty(page, fx);
    await fillLine(page, 0, { name: `${fx.tag} Deposit line`, dollars: "200.00" });
    expect(stub.hits, "company_settings was never read, so the stub proves nothing").toBeGreaterThan(0);

    const depositLink = page.getByRole("button", { name: "Required Deposit" });
    await expect(depositLink, "the 50% company default was not applied").toBeVisible();

    // A $250 deposit on a $200 quote.
    await depositLink.click();
    let dialog = page.getByRole("dialog", { name: "Deposit or Payment Schedule" });
    await dialog.getByRole("button", { name: "$", exact: true }).click();
    await dialog.locator('input[inputmode="decimal"]').fill("250.00");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText("⚠ Deposit must not exceed total")).toBeVisible();
    await vis(page.getByRole("button", { name: "Save Quote" })).first().click();
    const blockedToast = page.getByText("Deposit exceeds total", { exact: true });
    await expect(blockedToast).toBeVisible();
    await settle(page, 3_000);
    expect(writes.filter((w) => /\/rest\/v1\/quotes(\?|$)/.test(w.url)), "a deposit above the total was saved").toEqual([]);

    // Back to 50%. The toast sits over the totals column until it times out.
    await blockedToast.waitFor({ state: "hidden", timeout: 15_000 }).catch(() => undefined);
    await depositLink.click();
    dialog = page.getByRole("dialog", { name: "Deposit or Payment Schedule" });
    await dialog.getByRole("button", { name: "%", exact: true }).click();
    await dialog.locator('input[type="number"]').fill("50");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog).toBeHidden();
    const saved = await pressSaveQuote(page);
    expect(saved.quote).toBe(201);

    const [quote] = await quotesBySubject(owner.api, subject);
    expect(quote.deposit_mode).toBe("deposit");
    expect(quote.deposit_type).toBe("percent");
    expect(Number(quote.deposit_value)).toBe(50);
    expect(quote.amount_total).toBe(20000);
    expect
      .soft(quote.deposit_required_cents, "deposit_required_cents is never written, so the job never shows the deposit")
      .toBe(10000);
  });

  test("a two-row payment schedule with a required deposit is stored, not dropped", async ({ browser }) => {
    test.fail(
      test.info().project.name === "chromium",
      "Known bug T-quote-builder-10: the create form saves deposit_mode 'schedule' but writes the schedule's rows and required-deposit flag nowhere",
    );
    const fx = await ensureFixture(browser);
    const owner = await session(browser, "owner");
    const page = await openPage(browser, "owner");
    const writes = recordWrites(page);
    await stubCompanySettings(page, { allow_deposits: true, default_deposit_type: "percent", default_deposit_value: 0 });
    const subject = `${fx.tag} Schedule ${rand()}`;
    const milestoneA = `${fx.tag} Milestone A`;
    const milestoneB = `${fx.tag} Milestone B`;
    disposeAfter(`quotes?subject=eq.${enc(subject)}`);

    await openNewQuote(page, fx);
    await page.getByPlaceholder("Title", { exact: true }).fill(subject);
    await pickProperty(page, fx);
    await fillLine(page, 0, { name: `${fx.tag} Schedule line`, dollars: "300.00" });

    await page.getByRole("button", { name: "Add Deposit or Payment Schedule" }).click();
    const dialog = page.getByRole("dialog", { name: "Deposit or Payment Schedule" });
    await dialog.getByText("Payment Schedule", { exact: true }).click();
    const amounts = dialog.locator('input[type="number"]');
    await expect(amounts).toHaveCount(2);
    await amounts.nth(0).fill("40");
    await amounts.nth(0).locator("xpath=following-sibling::input[1]").fill(milestoneA);
    await amounts.nth(1).fill("60");
    await amounts.nth(1).locator("xpath=following-sibling::input[1]").fill(milestoneB);
    await dialog.getByRole("checkbox", { name: "Required quote deposit" }).click();
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("button", { name: "Payment Schedule" })).toBeVisible();
    await expect(page.getByText("Split into 2 invoices")).toBeVisible();

    const saved = await pressSaveQuote(page);
    expect(saved.quote).toBe(201);
    await settle(page, 5_000);

    const [quote] = await quotesBySubject(owner.api, subject);
    expect(quote.deposit_mode).toBe("schedule");
    expect(Number(quote.deposit_value)).toBe(0);
    const carried = writes.filter((w) => w.body.includes(milestoneA) && w.body.includes(milestoneB));
    expect(carried.length, "the payment schedule rows (and their required-deposit flag) were saved nowhere").toBeGreaterThan(0);
  });

  test("with deposits switched off for the company, the form offers no deposit link", async ({ browser }) => {
    const fx = await ensureFixture(browser);
    const page = await openPage(browser, "owner");
    await stubCompanySettings(page, { allow_deposits: false, default_deposit_value: 0 });
    await openNewQuote(page, fx);
    await expect(page.getByText("Deposits are disabled in Online payments settings.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Add Deposit or Payment Schedule" })).toHaveCount(0);
  });

  /* ── Line photos and the non-atomic save ──────────────────────────────── */

  test("a line photo is uploaded on save and its path is kept on the line", async ({ browser }) => {
    test.fail(
      test.info().project.name === "chromium",
      "Known bug T-quote-builder-11: a line photo is uploaded on save, but its path is recorded on no line, so the photo is lost",
    );
    const fx = await ensureFixture(browser);
    const owner = await session(browser, "owner");
    const page = await openPage(browser, "owner");
    const subject = `${fx.tag} Photo ${rand()}`;
    disposeAfter(`quotes?subject=eq.${enc(subject)}`);

    await openNewQuote(page, fx);
    await page.getByPlaceholder("Title", { exact: true }).fill(subject);
    await pickProperty(page, fx);
    await fillLine(page, 0, { name: `${fx.tag} Photo line`, dollars: "90.00" });
    await lineRow(page, 0).locator('input[type="file"]').setInputFiles({ name: "pool.png", mimeType: "image/png", buffer: PNG });
    await expect(lineRow(page, 0).locator("img")).toBeVisible();

    const upload = page.waitForRequest(
      (r) => r.method() === "POST" && /\/storage\/v1\/object\/quote-images\//.test(r.url()),
      { timeout: 60_000 },
    );
    const saved = await pressSaveQuote(page);
    const uploadRequest = await upload;
    const objectPath = decodeURIComponent(new URL(uploadRequest.url()).pathname.split("/object/quote-images/")[1] ?? "");
    storageTrash.push(objectPath);
    expect(saved.quote).toBe(201);
    expect(saved.lines).toBe(201);
    expect((await uploadRequest.response())?.status() ?? 0, "the photo upload was rejected").toBeLessThan(300);

    const [quote] = await quotesBySubject(owner.api, subject);
    expect(objectPath.startsWith(`${quote.company_id}/${quote.id}/`), `object path ${objectPath} is not tenant/quote scoped`).toBe(true);
    const objects = await storageList(owner.api, `${quote.company_id}/${quote.id}`);
    expect(objects, "the uploaded photo is not in quote-images").toContain(objectPath.split("/").pop() ?? "");

    const lines = await linesOf(owner.api, quote.id);
    expect.soft(JSON.stringify(lines), "the photo was uploaded but no line item records it: the photo is lost").toContain(objectPath);
  });

  test("a failed line-item insert does not leave an empty quote behind, and pressing Save again does not duplicate it", async ({
    browser,
  }) => {
    test.fail(
      test.info().project.name === "chromium",
      "Known bug T-quote-builder-12: the create form's save is not atomic; a failed line insert leaves a priced quote with no lines, and Save again inserts a second one",
    );
    const fx = await ensureFixture(browser);
    const owner = await session(browser, "owner");
    const page = await openPage(browser, "owner");
    const subject = `${fx.tag} Atomic ${rand()}`;
    disposeAfter(`quotes?subject=eq.${enc(subject)}`);
    await failPostsTo(page, "quote_line_items");

    await openNewQuote(page, fx);
    await page.getByPlaceholder("Title", { exact: true }).fill(subject);
    await pickProperty(page, fx);
    await fillLine(page, 0, { name: `${fx.tag} Atomic line`, dollars: "70.00" });

    const first = await pressSaveQuote(page);
    expect(first.quote, "the quote insert itself was not attempted").not.toBeNull();
    expect(first.lines, "the stubbed line insert was not reached").toBe(500);
    await settle(page, 3_000);
    const afterFirst = await quotesBySubject(owner.api, subject);
    for (const q of afterFirst) {
      expect.soft((await linesOf(owner.api, q.id)).length).toBe(0);
    }
    expect
      .soft(
        afterFirst.map((q) => q.amount_total),
        "a quote with its amount_total but no line items was left behind",
      )
      .toEqual([]);

    await pressSaveQuote(page);
    await settle(page, 3_000);
    const afterSecond = await quotesBySubject(owner.api, subject);
    expect(afterSecond.length, "pressing Save Quote again inserted another quote").toBeLessThanOrEqual(1);
  });

  /* ── Editing a draft on the quote page ────────────────────────────────── */

  test("the draft page saves the title, the client message and the contract", async ({ browser }) => {
    const fx = await ensureFixture(browser);
    const owner = await session(browser, "owner");
    const quote = await seedQuote(
      owner.api,
      { customer_id: fx.alpha.id, subject: `${fx.tag} Inline ${rand()}`, created_by: owner.userId },
      [{ name: `${fx.tag} Inline line`, cents: 5000 }],
    );
    const page = await openPage(browser, "owner");
    await page.goto(`/quotes/${quote.id}`);
    await quotePageReady(page);

    const patched = () =>
      page.waitForResponse((r) => /\/rest\/v1\/quotes\?/.test(r.url()) && r.request().method() === "PATCH");

    const newSubject = `${fx.tag} Inline renamed`;
    const titleBlock = vis(page.getByText("Job Name", { exact: true })).first().locator("xpath=..");
    await titleBlock.getByRole("button").first().click();
    await titleBlock.locator("input").fill(newSubject);
    let wait = patched();
    await titleBlock.getByRole("button", { name: "Save", exact: true }).click();
    expect((await wait).status()).toBeLessThan(300);
    expect((await quoteById(owner.api, quote.id))?.subject).toBe(newSubject);

    const message = `${fx.tag} We will start Monday.`;
    const messageCard = page.getByRole("heading", { name: "Client Message" }).locator("xpath=../..");
    await messageCard.getByRole("button").first().click();
    await messageCard.locator("textarea").fill(message);
    wait = patched();
    await messageCard.getByRole("button", { name: "Save", exact: true }).click();
    expect((await wait).status()).toBeLessThan(300);
    expect((await quoteById(owner.api, quote.id))?.notes).toBe(message);

    const contract = `${fx.tag} Net 15.`;
    const contractCard = page.getByRole("heading", { name: "Contract / Disclaimer" }).locator("xpath=../..");
    await contractCard.getByRole("button").first().click();
    await contractCard.locator("textarea").fill(contract);
    wait = patched();
    await contractCard.getByRole("button", { name: "Save", exact: true }).click();
    expect((await wait).status()).toBeLessThan(300);
    expect((await quoteById(owner.api, quote.id))?.contract_text).toBe(contract);

    await expect(page.getByText(message)).toBeVisible();
    await expect(page.getByText(contract)).toBeVisible();
  });

  test("assigning a sales person is saved without rewriting who created the quote", async ({ browser }) => {
    test.fail(
      test.info().project.name === "chromium",
      "Known bug T-quote-builder-13: the Sales person select saves by rewriting quotes.created_by, which moves the Created by filter and Delete to the sales person",
    );
    const fx = await ensureFixture(browser);
    const owner = await session(browser, "owner");
    const manager = await managerIdentity(browser);
    test.skip(!manager, "No manager account configured");
    if (!manager) return;
    const subject = `${fx.tag} SalesPerson ${rand()}`;
    const quote = await seedQuote(
      owner.api,
      { customer_id: fx.alpha.id, subject, created_by: owner.userId },
      [{ name: `${fx.tag} Sales line`, cents: 8000 }],
    );

    const page = await openPage(browser, "owner");
    await page.goto(`/quotes/${quote.id}`);
    await quotePageReady(page);
    const trigger = vis(page.getByText("Sales person", { exact: true })).first().locator("xpath=following-sibling::*[1]");
    await trigger.click();
    const wait = page.waitForResponse((r) => /\/rest\/v1\/quotes\?/.test(r.url()) && r.request().method() === "PATCH");
    await page.getByRole("option").filter({ hasText: manager.fullName }).first().click();
    expect((await wait).status()).toBeLessThan(300);

    await page.reload();
    await quotePageReady(page);
    await expect(trigger, "the chosen sales person did not stick").toContainText(manager.fullName);
    const row = await quoteById(owner.api, quote.id);
    expect.soft(row?.created_by, "assigning a sales person rewrote quotes.created_by").toBe(owner.userId);

    // The list's Created by filter must still attribute the quote to its creator.
    await page.goto("/quotes");
    await page.getByPlaceholder("Search quotes...").fill(subject);
    await expect(vis(page.locator("tbody tr").filter({ hasText: subject }))).toHaveCount(1, { timeout: 30_000 });
    await vis(page.getByRole("button", { name: /^Created by \|/ })).first().click();
    const managerOption = vis(page.getByRole("dialog")).last().getByRole("button", { name: manager.fullName, exact: true });
    if ((await managerOption.count()) > 0) {
      await managerOption.click();
      await expect
        .soft(vis(page.locator("tbody tr").filter({ hasText: subject })), "the quote moved to the sales person under Created by")
        .toHaveCount(0);
    } else {
      await page.keyboard.press("Escape");
    }

    // ...and delete ownership must not move to the sales person.
    const managerPage = await openPage(browser, "manager");
    await managerPage.goto(`/quotes/${quote.id}`);
    await quotePageReady(managerPage);
    await openMore(managerPage);
    await expect
      .soft(managerPage.getByRole("menuitem", { name: "Delete" }), "the sales person inherited the creator's Delete")
      .toHaveCount(0);
    await managerPage.keyboard.press("Escape");
  });

  test("the line editor replaces the lines and totals; the footer subtotal leaves out the optional line", async ({ browser }) => {
    test.fail(
      test.info().project.name === "chromium",
      "Known bug T-quote-builder-14: the line editor's footer Subtotal counts optional lines, 'Create new item' writes the price as the catalog cost and links no line, and the editor's photo is recorded on no line",
    );
    const fx = await ensureFixture(browser);
    const owner = await session(browser, "owner");
    const quote = await seedQuote(
      owner.api,
      { customer_id: fx.alpha.id, subject: `${fx.tag} Editor ${rand()}`, created_by: owner.userId },
      [
        { name: `${fx.tag} Seed A`, desc: "first", qty: 1, cents: 10000 },
        { name: `${fx.tag} Seed B`, desc: "second", qty: 2, cents: 2500 },
      ],
    );
    const originalIds = (await linesOf(owner.api, quote.id)).map((l) => l.id);
    const optionalName = `${fx.tag} Editor Optional ${rand()}`;
    disposeAfter(`products_services?name=eq.${enc(optionalName)}`);

    const page = await openPage(browser, "owner");
    await page.setViewportSize({ width: 1280, height: 2000 });
    await page.goto(`/quotes/${quote.id}`);
    await quotePageReady(page);
    await vis(page.getByRole("heading", { name: "Product / Service" })).first().locator("xpath=..").getByRole("button").click();
    const names = page.getByPlaceholder(NAME_PH);
    await expect(names).toHaveCount(2);

    // Remove Seed B.
    await lineRow(page, 1).getByRole("button", { name: "Remove" }).click();
    await expect(names).toHaveCount(1);

    // Add from the catalog.
    await page.getByRole("button", { name: /From Catalog/ }).click();
    await page.getByPlaceholder("Search products & services...").fill(fx.catalog.name);
    await vis(page.getByRole("dialog")).last().getByRole("button", { name: new RegExp(escapeRe(fx.catalog.name)) }).first().click();
    await expect(names).toHaveCount(2);
    await expect(names.nth(1)).toHaveValue(fx.catalog.name);

    // A typed optional line, saved to the catalog.
    await page.getByRole("button", { name: "Add Line Item" }).click();
    await fillLine(page, 2, { name: optionalName, dollars: "40.00" });
    await names.nth(2).focus();
    const createdItem = page.waitForResponse(
      (r) => /\/rest\/v1\/products_services(\?|$)/.test(r.url()) && r.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Create new item" }).click();
    expect((await createdItem).status()).toBeLessThan(300);
    await closeDropdown(page);
    await lineRow(page, 2).getByRole("checkbox").click();

    // A photo on Seed A.
    await lineRow(page, 0).locator('input[type="file"]').setInputFiles({ name: "pool.png", mimeType: "image/png", buffer: PNG });

    await page.getByRole("button", { name: "Add Discount" }).click();
    await totalsInput(page, "Discount").fill("5.00");
    await totalsInput(page, "Discount").blur();
    await page.getByRole("button", { name: "Add Tax" }).click();
    await totalsInput(page, "Tax").fill("6");

    const subtotal = 10000 + fx.catalog.cents;
    const tax = Math.round(((subtotal - 500) * 6) / 100);
    const total = subtotal - 500 + tax;
    await expect(totalsValue(page, "Total")).toHaveText(appMoney(total));

    const upload = page
      .waitForRequest((r) => r.method() === "POST" && /\/storage\/v1\/object\/quote-images\//.test(r.url()), { timeout: 60_000 })
      .catch(() => null);
    const patched = page.waitForResponse(
      (r) => /\/rest\/v1\/quotes\?/.test(r.url()) && r.request().method() === "PATCH",
      { timeout: 60_000 },
    );
    await page.getByRole("button", { name: "Save", exact: true }).click();
    expect((await patched).status()).toBeLessThan(300);
    const uploadRequest = await upload;
    const objectPath = uploadRequest
      ? decodeURIComponent(new URL(uploadRequest.url()).pathname.split("/object/quote-images/")[1] ?? "")
      : "";
    if (objectPath) storageTrash.push(objectPath);
    await expect(page.getByRole("button", { name: "Add Line Item" })).toHaveCount(0);

    const row = await quoteById(owner.api, quote.id);
    expect(row?.amount_total).toBe(total);
    expect(row?.discount_amount).toBe(500);
    expect(Number(row?.tax_rate)).toBe(6);

    const lines = await linesOf(owner.api, quote.id);
    expect(lines.length).toBe(3);
    expect(lines.filter((l) => originalIds.includes(l.id)), "the old line rows were not replaced").toEqual([]);
    expect(lines.map((l) => l.sort_order)).toEqual([0, 1, 2]);
    expect(lines[0].description).toBe(`${fx.tag} Seed A: first`);
    expect(lines[0].unit_amount).toBe(10000);
    expect(lines[1].product_id).toBe(fx.catalog.id);
    expect(lines[2].description.startsWith("[OPTIONAL] ")).toBe(true);
    expect(lines.some((l) => l.description.includes("Seed B")), "the removed line survived").toBe(false);

    const [item] = await rowsOf<ProductRow>(owner.api, `products_services?name=eq.${enc(optionalName)}&select=*`);
    expect(item?.unit_price_cents).toBe(4000);
    expect.soft(Number(item?.unit_cost ?? 0), "the editor wrote the sale price into the catalog cost column").not.toBe(40);
    expect.soft(lines[2].product_id, "the catalog row created in the editor is not linked to its line").toBe(item?.id);
    expect.soft(objectPath, "the editor never uploaded the photo").not.toBe("");
    expect.soft(JSON.stringify(lines), "the editor's photo is recorded on no line").toContain(objectPath || "<no upload>");

    await expect.soft(totalsValue(page, "Subtotal"), "the footer Subtotal counts the optional line").toHaveText(appMoney(subtotal));
    await expect(totalsValue(page, "Total")).toHaveText(appMoney(total));
  });

  test("the editor's deposit dialog refuses a deposit above the total, and offers the payment schedule it names", async ({
    browser,
  }) => {
    test.fail(
      test.info().project.name === "chromium",
      "Known bug T-quote-builder-15: the quote page's deposit dialog accepts a deposit above the quote total, and offers no payment schedule although its link names one",
    );
    const fx = await ensureFixture(browser);
    const owner = await session(browser, "owner");
    const quote = await seedQuote(
      owner.api,
      { customer_id: fx.alpha.id, subject: `${fx.tag} EditDeposit ${rand()}`, created_by: owner.userId },
      [{ name: `${fx.tag} Deposit edit line`, cents: 15000 }],
    );
    const page = await openPage(browser, "owner");
    await page.goto(`/quotes/${quote.id}`);
    await quotePageReady(page);
    await vis(page.getByRole("heading", { name: "Product / Service" })).first().locator("xpath=..").getByRole("button").click();

    await page.getByRole("button", { name: "Add Deposit or Payment Schedule" }).click();
    const dialog = page.getByRole("dialog", { name: "Required Deposit" });
    await expect(dialog).toBeVisible();
    await expect
      .soft(dialog.getByText(/Payment Schedule/), "the link promises a payment schedule the dialog cannot set")
      .toBeVisible({ timeout: 2_000 });
    await dialog.getByRole("button", { name: "$", exact: true }).click();
    await dialog.locator('input[inputmode="decimal"]').fill("500.00");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog).toBeHidden();

    const patched = page
      .waitForResponse((r) => /\/rest\/v1\/quotes\?/.test(r.url()) && r.request().method() === "PATCH", { timeout: 20_000 })
      .catch(() => null);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await patched;
    await settle(page, 3_000);

    const row = await quoteById(owner.api, quote.id);
    const depositCents =
      row?.deposit_mode === "deposit"
        ? row.deposit_type === "percent"
          ? Math.round((row.amount_total * Number(row.deposit_value)) / 100)
          : Math.round(Number(row.deposit_value) * 100)
        : 0;
    expect(depositCents, `a $${depositCents / 100} deposit was accepted on a $${(row?.amount_total ?? 0) / 100} quote`).toBeLessThanOrEqual(
      row?.amount_total ?? 0,
    );
  });

  test("saving a payment-schedule quote in the line editor keeps its schedule", async ({ browser }) => {
    test.fail(
      test.info().project.name === "chromium",
      "Known bug T-quote-builder-16: saving the quote page's line editor rewrites deposit_mode 'schedule' to 'none'",
    );
    const fx = await ensureFixture(browser);
    const owner = await session(browser, "owner");
    const quote = await seedQuote(
      owner.api,
      {
        customer_id: fx.alpha.id,
        subject: `${fx.tag} KeepSchedule ${rand()}`,
        created_by: owner.userId,
        deposit_mode: "schedule",
        deposit_type: "percent",
        deposit_value: 0,
      },
      [{ name: `${fx.tag} Schedule edit line`, cents: 30000 }],
    );
    const page = await openPage(browser, "owner");
    await page.goto(`/quotes/${quote.id}`);
    await quotePageReady(page);
    await vis(page.getByRole("heading", { name: "Product / Service" })).first().locator("xpath=..").getByRole("button").click();
    const patched = page.waitForResponse((r) => /\/rest\/v1\/quotes\?/.test(r.url()) && r.request().method() === "PATCH");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    expect((await patched).status()).toBeLessThan(300);

    const row = await quoteById(owner.api, quote.id);
    expect(row?.deposit_mode, "the line editor rewrote deposit_mode 'schedule' to 'none'").toBe("schedule");
  });

  test("a failed line insert during the editor save leaves the quote's lines in place", async ({ browser }) => {
    test.fail(
      test.info().project.name === "chromium",
      "Known bug T-quote-builder-17: the line editor deletes every line before inserting the new set, so a failed insert leaves the quote with no lines",
    );
    const fx = await ensureFixture(browser);
    const owner = await session(browser, "owner");
    const quote = await seedQuote(
      owner.api,
      { customer_id: fx.alpha.id, subject: `${fx.tag} EditorAtomic ${rand()}`, created_by: owner.userId },
      [
        { name: `${fx.tag} Keep A`, cents: 10000 },
        { name: `${fx.tag} Keep B`, cents: 5000 },
      ],
    );
    const page = await openPage(browser, "owner");
    await failPostsTo(page, "quote_line_items");
    await page.goto(`/quotes/${quote.id}`);
    await quotePageReady(page);
    await vis(page.getByRole("heading", { name: "Product / Service" })).first().locator("xpath=..").getByRole("button").click();

    const failed = page.waitForResponse(
      (r) => /\/rest\/v1\/quote_line_items(\?|$)/.test(r.url()) && r.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Save", exact: true }).click();
    expect((await failed).status()).toBe(500);
    await settle(page, 3_000);

    const lines = await linesOf(owner.api, quote.id);
    const row = await quoteById(owner.api, quote.id);
    expect(row?.amount_total, "amount_total moved although nothing was saved").toBe(15000);
    expect(lines.length, "the editor deleted every line before the insert failed").toBe(2);
  });

  /* ── Create Similar and delete ────────────────────────────────────────── */

  test("Create Similar copies the draft and its lines, and a failed copy leaves no empty '(Copy)' behind", async ({ browser }) => {
    test.fail(
      test.info().project.name === "chromium",
      "Known bug T-quote-builder-18: when Create Similar's line insert fails, the '(Copy)' quote it already inserted stays behind with a total and no lines",
    );
    const fx = await ensureFixture(browser);
    const owner = await session(browser, "owner");
    const workOrder = await insertRow<{ id: string }>(owner.api, "work_orders", {
      customer_id: fx.alpha.id,
      title: `${fx.tag} Work order for similar`,
      work_order_type: "quote",
    });
    const subject = `${fx.tag} Similar ${rand()}`;
    const copySubject = `${subject} (Copy)`;
    disposeAfter(`quotes?subject=eq.${enc(copySubject)}`);
    const original = await seedQuote(
      owner.api,
      {
        customer_id: fx.alpha.id,
        property_id: fx.property.id,
        subject,
        notes: `${fx.tag} similar notes`,
        contract_text: `${fx.tag} similar contract`,
        internal_notes: `${fx.tag} similar internal`,
        discount_amount: 500,
        tax_rate: 6,
        deposit_mode: "deposit",
        deposit_type: "percent",
        deposit_value: 25,
        work_order_id: workOrder.id,
        created_by: owner.userId,
        amount_total: 14045,
      },
      [
        { name: fx.catalog.name, desc: "from catalog", cents: fx.catalog.cents, productId: fx.catalog.id },
        { name: `${fx.tag} Similar optional`, cents: 2500, optional: true },
      ],
    );
    const originalLines = await linesOf(owner.api, original.id);

    const page = await openPage(browser, "owner");
    await page.goto(`/quotes/${original.id}`);
    await quotePageReady(page);
    await openMore(page);
    await page.getByRole("menuitem", { name: "Create Similar Quote" }).click();
    await page.waitForURL((url) => /\/quotes\/[0-9a-f-]{36}$/.test(url.pathname) && !url.pathname.endsWith(original.id), {
      timeout: 30_000,
    });
    const copyId = page.url().split("/quotes/")[1];
    disposeAfter(`quotes?id=eq.${copyId}`);

    const copy = await quoteById(owner.api, copyId);
    expect(copy, "the copy was not saved").toBeTruthy();
    if (!copy) return;
    expect(copy.subject).toBe(copySubject);
    expect(copy.status).toBe("draft");
    expect(copy.customer_id).toBe(original.customer_id);
    expect(copy.property_id).toBe(original.property_id);
    expect(copy.notes).toBe(original.notes);
    expect(copy.contract_text).toBe(original.contract_text);
    expect(copy.internal_notes).toBe(original.internal_notes);
    expect(copy.amount_total).toBe(original.amount_total);
    expect(copy.discount_amount).toBe(original.discount_amount);
    expect(Number(copy.tax_rate)).toBe(Number(original.tax_rate));
    expect([copy.deposit_mode, copy.deposit_type, Number(copy.deposit_value)]).toEqual(["deposit", "percent", 25]);
    expect(copy.work_order_id, "the copy claims the original's work order").toBeNull();
    const shape = (ls: LineRow[]) =>
      ls.map((l) => ({
        description: l.description,
        quantity: Number(l.quantity),
        unit_amount: l.unit_amount,
        amount: l.amount,
        sort_order: l.sort_order,
        product_id: l.product_id,
      }));
    expect(shape(await linesOf(owner.api, copyId))).toEqual(shape(originalLines));

    // Again, with the line-item insert failing.
    await page.goto(`/quotes/${original.id}`);
    await quotePageReady(page);
    await failPostsTo(page, "quote_line_items");
    await openMore(page);
    const failed = page.waitForResponse(
      (r) => /\/rest\/v1\/quote_line_items(\?|$)/.test(r.url()) && r.request().method() === "POST",
    );
    await page.getByRole("menuitem", { name: "Create Similar Quote" }).click();
    expect((await failed).status()).toBe(500);
    await settle(page, 3_000);
    const copies = await quotesBySubject(owner.api, copySubject);
    expect(
      copies.filter((c) => c.id !== copyId).map((c) => c.amount_total),
      "a failed copy left an empty '(Copy)' quote carrying the original's total",
    ).toEqual([]);
  });

  test("a manager offered Delete on their own unsent draft can actually delete it", async ({ browser }) => {
    test.fail(
      test.info().project.name === "chromium",
      "Known bug T-quote-builder-19: the quote page offers Delete to the creator of an unsent draft whatever their role, but the database lets only the owner delete",
    );
    const fx = await ensureFixture(browser);
    const owner = await session(browser, "owner");
    const managerSession = await session(browser, "manager");
    const quote = await seedQuote(
      owner.api,
      { customer_id: fx.alpha.id, subject: `${fx.tag} ManagerDelete ${rand()}`, created_by: managerSession.userId },
      [{ name: `${fx.tag} Manager line`, cents: 4000 }],
    );

    const page = await openPage(browser, "manager");
    await page.goto(`/quotes/${quote.id}`);
    await quotePageReady(page);
    await openMore(page);
    const deleteItem = page.getByRole("menuitem", { name: "Delete" });
    const offered = (await deleteItem.count()) > 0;
    if (offered) {
      page.once("dialog", (d) => {
        d.accept().catch(() => undefined);
      });
      const deleted = page
        .waitForResponse((r) => /\/rest\/v1\/quotes\?/.test(r.url()) && r.request().method() === "DELETE", { timeout: 20_000 })
        .catch(() => null);
      await deleteItem.click();
      await deleted;
      await settle(page, 3_000);
    } else {
      await page.keyboard.press("Escape");
    }
    const survived = (await quoteById(owner.api, quote.id)) !== undefined;
    expect(
      offered && survived,
      "the manager was offered Delete on their own draft, but the database refused it ('You don't have permission')",
    ).toBe(false);
  });

  test("an owner cannot delete a converted quote that holds a paid deposit and a linked job", async ({ browser }) => {
    test.fail(
      test.info().project.name === "chromium",
      "Unconfirmed bug T-quote-builder-20: an owner can delete a converted quote that holds a paid deposit, which removes the deposit record and unlinks its job",
    );
    const fx = await ensureFixture(browser);
    const owner = await session(browser, "owner");
    const quote = await seedQuote(
      owner.api,
      {
        customer_id: fx.alpha.id,
        subject: `${fx.tag} ConvertedDelete ${rand()}`,
        created_by: owner.userId,
        status: "converted",
        converted_at: new Date().toISOString(),
        deposit_mode: "deposit",
        deposit_type: "percent",
        deposit_value: 50,
        deposit_paid_cents: 5000,
      },
      [{ name: `${fx.tag} Converted line`, cents: 10000 }],
    );
    const job = await insertRow<{ id: string }>(owner.api, "jobs", {
      title: `${fx.tag} Job from converted quote`,
      customer_id: fx.alpha.id,
      quote_id: quote.id,
      status: "unscheduled",
    });

    const page = await openPage(browser, "owner");
    await page.goto(`/quotes/${quote.id}`);
    await quotePageReady(page);
    await openMore(page);
    const deleteItem = page.getByRole("menuitem", { name: "Delete" });
    if ((await deleteItem.count()) > 0) {
      page.once("dialog", (d) => {
        d.accept().catch(() => undefined);
      });
      const deleted = page
        .waitForResponse((r) => /\/rest\/v1\/quotes\?/.test(r.url()) && r.request().method() === "DELETE", { timeout: 20_000 })
        .catch(() => null);
      await deleteItem.click();
      await deleted;
      await settle(page, 3_000);
    } else {
      await page.keyboard.press("Escape");
    }

    const [jobRow] = await rowsOf<{ quote_id: string | null }>(owner.api, `jobs?id=eq.${job.id}&select=quote_id`);
    expect.soft(await quoteById(owner.api, quote.id), "a converted quote with $50.00 deposit paid was deleted").toBeTruthy();
    expect(jobRow?.quote_id, "deleting the quote cut its job loose (jobs.quote_id is now null)").toBe(quote.id);
  });

  /* ── How the quote page renders ───────────────────────────────────────── */

  test("the quote page labels every status, shows decline and view details, and offers Collect D. only where a deposit can be taken", async ({ browser }) => {
    test.fail(
      test.info().project.name === "chromium",
      "Known bug T-quote-builder-21: the quote page badges viewed and declined quotes as Draft, and never shows viewed_at, declined_at or decline_reason",
    );
    const fx = await ensureFixture(browser);
    const owner = await session(browser, "owner");
    const now = Date.now();
    const noonDaysAgo = (days: number) => {
      const d = new Date(now - days * 86_400_000);
      d.setHours(12, 0, 0, 0);
      return d.toISOString();
    };
    const declineReason = `${fx.tag} too pricey this season`;
    // `collect`: QT-02's decision. A declined or archived quote takes no
    // deposit (collect-deposit refuses it; Mark as -> Approved reopens it), so
    // the page does not offer Collect D. there.
    const states = [
      { status: "draft", label: "Draft", collect: true, extra: {} },
      { status: "sent", label: "Awaiting response", collect: true, extra: { sent_at: noonDaysAgo(5) } },
      { status: "viewed", label: "Viewed", collect: true, extra: { sent_at: noonDaysAgo(5), viewed_at: noonDaysAgo(3) } },
      { status: "approved", label: "Approved", collect: true, extra: { approved_at: noonDaysAgo(1) } },
      { status: "converted", label: "Converted", collect: true, extra: { converted_at: noonDaysAgo(1) } },
      { status: "declined", label: "Declined", collect: false, extra: { declined_at: noonDaysAgo(2), decline_reason: declineReason } },
      { status: "expired", label: "Archived", collect: false, extra: {} },
    ];
    const page = await openPage(browser, "owner");
    for (const s of states) {
      const q = await seedQuote(
        owner.api,
        { customer_id: fx.alpha.id, subject: `${fx.tag} State ${s.status}`, status: s.status, created_by: owner.userId, ...s.extra },
        [{ name: `${fx.tag} State line`, cents: 9900 }],
      );
      await page.goto(`/quotes/${q.id}`);
      await quotePageReady(page);
      await expect
        .soft(vis(page.getByText(/^●\s/)).first(), `a ${s.status} quote is badged wrongly`)
        .toHaveText(`● ${s.label}`);
      if (s.collect) {
        await expect.soft(page.getByRole("button", { name: "Collect D." }), `no Collect D. on a ${s.status} quote`).toBeVisible();
      } else {
        await expect
          .soft(
            page.getByRole("button", { name: "Collect D." }),
            `Collect D. offered on a ${s.status} quote, where no deposit can be taken`,
          )
          .toHaveCount(0);
      }
      if (s.status === "viewed") {
        await expect
          .soft(page.locator("body"), "viewed_at is never shown")
          .toContainText(new RegExp(`Viewed[\\s\\S]{0,40}${escapeRe(shortDate(noonDaysAgo(3)))}`));
      }
      if (s.status === "declined") {
        await expect.soft(page.getByText(declineReason), "decline_reason is never shown").toBeVisible();
        await expect
          .soft(page.locator("body"), "declined_at is never shown")
          .toContainText(new RegExp(`Declined[\\s\\S]{0,40}${escapeRe(shortDate(noonDaysAgo(2)))}`));
      }
    }
  });

  test("the quote page shows the draft, Print or Save PDF carries the whole quote, View as Client previews it, and the client link opens the client", async ({
    browser,
  }) => {
    test.fail(
      test.info().project.name === "chromium",
      "Known bug T-quote-builder-22: Print or Save PDF prints the raw '[OPTIONAL] ' prefix and leaves out the contract, the required deposit and the company name",
    );
    const fx = await ensureFixture(browser);
    const owner = await session(browser, "owner");
    const contract = `${fx.tag} print contract`;
    const notes = `${fx.tag} print notes`;
    const lineA = `${fx.tag} Print pump`;
    const lineB = `${fx.tag} Print optional`;
    const quote = await seedQuote(
      owner.api,
      {
        customer_id: fx.alpha.id,
        property_id: fx.property.id,
        subject: `${fx.tag} Print ${rand()}`,
        notes,
        contract_text: contract,
        deposit_mode: "deposit",
        deposit_type: "percent",
        deposit_value: 50,
        created_by: owner.userId,
      },
      [
        { name: lineA, desc: "installed", qty: 2, cents: 5000 },
        { name: lineB, cents: 2500, optional: true },
      ],
    );
    const [settingsRow] = await rowsOf<{ company_name: string | null }>(owner.api, "company_settings?select=company_name&limit=1");
    const companyName = settingsRow?.company_name ?? "";

    const page = await openPage(browser, "owner");
    await page.addInitScript(() => {
      const w = window as unknown as { __qbPrint: { html: string; printed: boolean }; open: () => unknown };
      w.__qbPrint = { html: "", printed: false };
      w.open = () => ({
        document: {
          write: (s: string) => {
            w.__qbPrint.html += String(s);
          },
          close: () => undefined,
        },
        print: () => {
          w.__qbPrint.printed = true;
        },
        close: () => undefined,
        focus: () => undefined,
      });
    });
    await page.goto(`/quotes/${quote.id}`);
    await quotePageReady(page);

    // What the office reads.
    await expect(vis(page.getByText(quote.subject ?? "", { exact: true })).first()).toBeVisible();
    await expect(vis(page.getByText(fx.alpha.name, { exact: true })).first()).toBeVisible();
    await expect(vis(page.getByText(new RegExp(escapeRe(fx.property.line1)))).first()).toBeVisible();
    await expect(vis(page.getByText(lineA, { exact: true })).first()).toBeVisible();
    await expect(vis(page.getByText(lineB, { exact: true })).first()).toBeVisible();
    await expect(vis(page.getByText("Optional", { exact: true })).first()).toBeVisible();
    await expect(totalsValue(page, "Total")).toHaveText(appMoney(10000));
    await expect(vis(page.getByText("Required Deposit", { exact: true })).first()).toBeVisible();
    await expect(vis(page.getByText(notes)).first()).toBeVisible();
    await expect(vis(page.getByText(contract)).first()).toBeVisible();
    await expect(vis(page.getByText(/^Created: /)).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Collect D." })).toBeVisible();

    // Print or Save PDF. ('Changes Requested' in the same menu is deliberately
    // disabled until the quote_status enum gains that value; not checked here.)
    await openMore(page);
    await page.getByRole("menuitem", { name: "Print or Save PDF" }).click();
    const readPrint = () =>
      page.evaluate(() => (window as unknown as { __qbPrint?: { html: string } }).__qbPrint?.html ?? "");
    await expect.poll(readPrint, { message: "Print or Save PDF wrote nothing" }).not.toBe("");
    const html = await readPrint();
    expect(html).toContain(lineA);
    expect.soft(html, "the printed quote shows the raw '[OPTIONAL] ' storage prefix").not.toContain("[OPTIONAL] ");
    expect.soft(html, "the printed quote omits the contract").toContain(contract);
    expect.soft(html, "the printed quote omits the required deposit").toMatch(/deposit/i);
    if (companyName) {
      expect.soft(html, "the printed quote has no company header").toContain(companyName);
    }
    expect(await page.evaluate(() => (window as unknown as { __qbPrint?: { printed: boolean } }).__qbPrint?.printed)).toBe(true);

    // View as Client.
    await openMore(page);
    await page.getByRole("menuitem", { name: "View as Client" }).click();
    const preview = page.getByRole("dialog").filter({ hasText: "Client Preview" });
    await expect(preview).toBeVisible();
    await expect(preview.getByText(lineA)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(preview).toHaveCount(0);

    // The client link.
    await vis(page.getByText(fx.alpha.name, { exact: true })).first().click();
    await expect(page).toHaveURL(new RegExp(`/customer/${fx.alpha.id}$`));
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * PHONE
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("quote builder, phone", () => {
  test.skip(({ isMobile }) => !isMobile, "Phone layout -- the mobile project runs these");

  test("the phone list shows cards without bulk selection or sorting, and the create button starts a quote", async ({ browser }) => {
    const fx = await ensureFixture(browser);
    const owner = await session(browser, "owner");
    const subject = `${fx.tag} PhoneCard ${rand()}`;
    const quote = await seedQuote(
      owner.api,
      {
        customer_id: fx.alpha.id,
        subject,
        status: "sent",
        sent_at: new Date().toISOString(),
        amount_total: 12345,
        created_by: owner.userId,
      },
      [{ name: `${fx.tag} Phone card line`, cents: 12345 }],
    );

    const page = await openPage(browser, "owner");
    await page.goto("/quotes");
    const search = page.getByPlaceholder("Search quotes...");
    await search.fill(subject, { timeout: 30_000 });
    const number = quote.quote_number != null ? `#${String(quote.quote_number).padStart(3, "0")}` : "#—";
    const card = vis(page.getByText(`${number} · ${subject}`, { exact: true }))
      .first()
      .locator(`xpath=ancestor::div[contains(@class,"cursor-pointer")][1]`);
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(card).toContainText(fx.alpha.name);
    await expect(card).toContainText("Awaiting response");
    await expect(card).toContainText(appMoney(12345));
    await expect(vis(page.getByRole("checkbox")), "bulk-select checkboxes on a phone").toHaveCount(0);
    await expect(vis(page.getByRole("columnheader")), "sort headers on a phone").toHaveCount(0);
    await expect(vis(page.getByRole("button", { name: "New Quote" })), "the header New Quote is desktop-only").toHaveCount(0);

    // The card opens the quote.
    await card.click();
    await expect(page).toHaveURL(new RegExp(`/quotes/${quote.id}$`));

    // The empty state offers a way in.
    await page.goto("/quotes");
    await page.getByPlaceholder("Search quotes...").fill(`${fx.tag}-matches-nothing`, { timeout: 30_000 });
    await expect(page.getByText("No quotes found")).toBeVisible();
    await vis(page.getByRole("button", { name: "Create your first quote" })).first().click();
    await expect(page).toHaveURL(/\/quotes\/new$/);

    // So does the floating create button.
    await page.goto("/quotes");
    await page.getByRole("button", { name: "Create new" }).click({ timeout: 30_000 });
    await page.getByRole("button", { name: "Quote", exact: true }).click();
    await expect(page).toHaveURL(/\/quotes\/new$/);
    await expect(vis(page.getByRole("button", { name: "Create new" })), "the create button covers the quote form").toHaveCount(0);

    // The phone header's X leaves the form.
    await vis(page.getByText("New Quote", { exact: true })).first().locator("xpath=preceding-sibling::button[1]").click();
    await expect(page).toHaveURL(/\/quotes$/);
  });

  // Screens only. Quote READS stay open to a technician's session on purpose
  // (the role fence migration fences writes and leaves SELECT alone, and the
  // job page a technician can open reads the linked quote and its lines).
  test("a technician is bounced from every quote screen", async ({ browser }) => {
    const fx = await ensureFixture(browser);
    const owner = await session(browser, "owner");
    const quote = await seedQuote(
      owner.api,
      { customer_id: fx.alpha.id, subject: `${fx.tag} TechGuard ${rand()}`, created_by: owner.userId },
      [{ name: `${fx.tag} Tech guard line`, cents: 7700 }],
    );

    const page = await openPage(browser, "tech");
    for (const path of ["/quotes", `/quotes/${quote.id}`, "/quotes/new", `/quotes/${quote.id}/collect-deposit`]) {
      await page.goto(path);
      await expect(page, `a technician stayed on ${path}`).toHaveURL(/\/home(\?|$)/, { timeout: 20_000 });
    }
  });

  test("building a quote on a phone: the line picker adds a catalog item and a custom item, and Save Quote writes both", async ({
    browser,
  }) => {
    const fx = await ensureFixture(browser);
    const owner = await session(browser, "owner");
    const page = await openPage(browser, "owner");
    const subject = `${fx.tag} PhoneCreate ${rand()}`;
    const customName = `${fx.tag} Phone custom ${rand()}`;
    disposeAfter(`quotes?subject=eq.${enc(subject)}`);
    disposeAfter(`products_services?name=eq.${enc(customName)}`);

    await openNewQuote(page, fx);
    await expect(vis(page.getByRole("button", { name: "Create new" })), "the create button covers the quote form").toHaveCount(0);
    await page.getByPlaceholder("Title", { exact: true }).fill(subject);
    await pickProperty(page, fx);

    // The footer offers the same actions as on a desktop. Only looked at, never pressed.
    await vis(page.getByRole("button", { name: "Save Quote" })).first().locator("xpath=following-sibling::button[1]").click();
    for (const item of ["Send as Email", "Send as Text Message", "Convert to Job", "Mark as Awaiting Response"]) {
      await expect(page.getByRole("menuitem", { name: item }), `the phone footer has no ${item}`).toBeVisible();
    }
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menuitem")).toHaveCount(0);

    const names = page.getByPlaceholder(NAME_PH);
    await expect(names, "the form should start with one blank line").toHaveCount(1);
    const plus = page.getByRole("heading", { name: "Line items" }).locator("xpath=following-sibling::button[1]");

    // A catalog item from the picker sheet.
    await plus.click();
    const picker = page.getByRole("dialog").filter({ has: page.getByPlaceholder("Search line items") });
    await picker.getByPlaceholder("Search line items").fill(fx.catalog.name);
    await picker.getByRole("button", { name: new RegExp(escapeRe(fx.catalog.name)) }).first().click();
    await picker.getByRole("button", { name: "Add 1 item" }).click();
    await expect(names, "the blank starting row was not dropped").toHaveCount(1);
    await expect(names.nth(0)).toHaveValue(fx.catalog.name);

    // A custom item through the sheet's "+".
    await plus.click();
    const picker2 = page.getByRole("dialog").filter({ has: page.getByPlaceholder("Search line items") });
    await picker2.locator("button:has(svg.lucide-plus)").first().click();
    const create = page.getByRole("dialog").filter({ has: page.getByPlaceholder("Name", { exact: true }) });
    await create.getByPlaceholder("Name", { exact: true }).fill(customName);
    await create.getByPlaceholder("$0").fill("35.50");
    await create.getByPlaceholder("1", { exact: true }).fill("2");
    const saveToCatalog = create.getByRole("switch");
    await saveToCatalog.click();
    await expect(saveToCatalog).not.toBeChecked();
    await create.getByRole("button", { name: "Save Line Item" }).click();
    await expect(names).toHaveCount(2);
    await expect(names.nth(1)).toHaveValue(customName);

    await expect(vis(page.locator('[title="Drag to reorder"]')), "a drag handle on a phone").toHaveCount(0);

    const saved = await pressSaveQuote(page);
    expect(saved.quote).toBe(201);
    expect(saved.lines).toBe(201);
    await page.waitForURL(/\/quotes(\?|$)/, { timeout: 30_000 });

    const [quote] = await quotesBySubject(owner.api, subject);
    expect(quote, "the phone form saved no quote").toBeTruthy();
    const lines = await linesOf(owner.api, quote.id);
    expect(lines.length).toBe(2);
    expect(lines[0].description).toContain(fx.catalog.name);
    expect(lines[0].product_id, "the picker's catalog line lost its product_id").toBe(fx.catalog.id);
    expect(lines[0].unit_amount).toBe(fx.catalog.cents);
    expect(lines[1].description).toContain(customName);
    expect(lines[1].product_id).toBeNull();
    expect(Number(lines[1].quantity)).toBe(2);
    expect(lines[1].unit_amount).toBe(3550);
    expect(quote.amount_total).toBe(fx.catalog.cents + 7100);
    expect(
      await rowsOf<ProductRow>(owner.api, `products_services?name=eq.${enc(customName)}&select=id`),
      "'Save to products and services' was switched off, yet a catalog row was written",
    ).toEqual([]);
  });
});
