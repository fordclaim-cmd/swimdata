import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Locator, Page, Request, Response as PwResponse, Route } from "@playwright/test";
import { test, expect } from "./fixtures/auth";
import { invokeFunction, restSelect, restWrite } from "./fixtures/api";
import { NetworkWatcher, settle } from "./fixtures/network";

/**
 * The office's invoice screens, driven the way the office drives them, and
 * checked against the database and the requests the app actually sends.
 *
 *   /invoices           list labels, counters, search, status filter, date
 *                       window, sort, CSV export, row Send / Void, bulk void,
 *                       recurring setups, the uninvoiced worklist, phone cards
 *   /invoices/new       client picker, New client, properties, terms, lines,
 *                       discount, tax, deposit, notes, preview, create-and-send,
 *                       save-and-text, subscription invite, edit, delete
 *   /invoices/:id       email, text, mark as sent, sync, write off, void,
 *                       print, view as client, phone bars, role guards
 *
 * WHAT MAY REALLY RUN. The shared test tenant has live Stripe Connect charges,
 * so every Stripe, email and SMS leg is intercepted in the browser with
 * page.route and answered with a realistic body; the request body the app sent
 * is what gets asserted. Only these reach the real manage-invoices function:
 * create with draft_only; update / finalize / void / write_off / delete / sync
 * on an invoice whose stripe_invoice_id is NULL (checked per request, not
 * assumed); collect_payment by cash or check; list_payment_methods (a read).
 *
 * WHAT IS OURS. Every row is created by this file, carries the run tag
 * E2E-IO-<project>-<run> in a text field, and is registered for removal the
 * moment it exists. afterEach tears it down whether the test passed or not, and
 * sweeps rows an aborted run left behind more than six hours ago. No assertion
 * depends on records this file did not create, except where a figure on screen
 * is recomputed from the exact response the page rendered it from.
 *
 * KNOWN BUGS. Every test asserts the CORRECT behaviour, with expect.soft where a
 * defect sits in the middle of a longer flow so the rest still runs and reports;
 * each message says what the office would actually see. A test marked
 * test.fail(...) fails today because of a known bug listed, by the claim id in
 * its marker, in docs/e2e-known-bugs-2026-09-16.md. When the bug is fixed
 * Playwright reports that test as "expected to fail, but passed": take the
 * marker off then.
 *
 * SCHEDULED JOBS. generate-recurring-invoices bills active setups whose
 * day_of_month is today's UTC day, so setups are made with day 0, or inactive,
 * or on a day two weeks away, and never outlive their test. process-automations
 * enrols sent invoices whose due date has passed, so past-due fixtures are
 * deleted inside the test that makes them and every customer email is
 * @example.test.
 */

/* ── Tags ────────────────────────────────────────────────────────────────── */

const TAG_PREFIX = "E2E-IO-";
const RUN = Date.now().toString(36);

/** E2E-IO-<project>-<run>. Only valid inside a running test. */
function runTag(): string {
  return `${TAG_PREFIX}${test.info().project.name}-${RUN}`;
}

let seq = 0;
/** A tag unique to one row: E2E-IO-<project>-<run>-<label><n>. */
function uniq(label: string): string {
  seq += 1;
  return `${runTag()}-${label}${seq}`;
}

/* ── Small helpers ───────────────────────────────────────────────────────── */

type Json = Record<string, unknown>;

const vis = (locator: Locator): Locator => locator.filter({ visible: true });
const isPhone = (page: Page): boolean => (page.viewportSize()?.width ?? 1280) < 768;
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** yyyy-MM-dd in local time, the convention the invoice screens use. */
function localDate(offsetDays: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** A day of the month two weeks from today's UTC day, always 1..28. */
function farDay(): number {
  return ((new Date().getUTCDate() + 13) % 28) + 1;
}

function testPhone(): string {
  const a = 200 + Math.floor(Math.random() * 800);
  const b = String(Math.floor(Math.random() * 10000)).padStart(4, "0");
  return `(555) ${a}-${b}`;
}

function safeDecode(url: string): string {
  try {
    return decodeURIComponent(url);
  } catch {
    return url;
  }
}

/** "$1,234.56" -> 123456. */
function parseCents(text: string): number {
  return Math.round(Number(text.replace(/[^0-9.-]/g, "")) * 100);
}

const sum = (values: number[]): number => values.reduce((s, v) => s + v, 0);

/** Invoices.tsx formatDollars, used by the Overview card. */
function overviewDollars(cents: number): string {
  const val = cents / 100;
  if (val >= 1000) return `$${(val / 1000).toFixed(1)}k`;
  return `$${val.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
}

function bodyOf(req: Request): Json {
  try {
    const v: unknown = req.postDataJSON();
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {};
  } catch {
    return {};
  }
}

function actionOf(req: Request): string | null {
  const a = bodyOf(req).action;
  return typeof a === "string" ? a : null;
}

/** The response to the next POST to an edge function, optionally for one action. */
function functionResponse(
  page: Page,
  fn: string,
  action: string | null,
  timeout = 45_000,
): Promise<PwResponse> {
  return page.waitForResponse(
    (r) =>
      r.url().includes(`/functions/v1/${fn}`) &&
      r.request().method() === "POST" &&
      (action === null || actionOf(r.request()) === action),
    { timeout },
  );
}

/** Text of whatever toasts are up (Radix role=status and sonner). */
async function toastTexts(page: Page, timeout = 10_000): Promise<string[]> {
  const toasts = page.locator('[role="status"], [data-sonner-toast]');
  await toasts
    .filter({ hasText: /\S/ })
    .first()
    .waitFor({ state: "visible", timeout })
    .catch(() => undefined);
  return (await toasts.allInnerTexts()).map((t) => t.trim()).filter(Boolean);
}

/** A CSV reader that survives quoted commas, quotes and newlines. */
function parseCsv(text: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      out.push(row);
      row = [];
      field = "";
    } else if (ch !== "\r") {
      field += ch;
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    out.push(row);
  }
  return out;
}

/* ── Row shapes ──────────────────────────────────────────────────────────── */

interface CustomerRow {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
}

interface LocationRow {
  id: string;
  name: string;
  customer_id: string;
  service_cost: number | null;
  monthly_service_client: boolean;
  active: boolean;
}

interface InvoiceRow {
  id: string;
  status: string;
  amount_due: number;
  amount_paid: number;
  invoice_number: number | null;
  description: string | null;
  notes: string | null;
  due_date: string | null;
  property_id: string | null;
  customer_id: string;
  stripe_invoice_id: string | null;
  void_reason: string | null;
  voided_at: string | null;
  write_off_reason: string | null;
  written_off_at: string | null;
}

interface LineRow {
  description: string;
  quantity: number;
  unit_amount: number;
  amount: number;
}

interface SentLine {
  description: string;
  quantity: number;
  unit_amount: number;
}

interface ProductRow {
  id: string;
  name: string;
  description: string | null;
  unit_price_cents: number;
}

interface PaymentRow {
  id: string;
  invoice_id: string | null;
  customer_id: string | null;
  amount_cents: number;
}

interface RecurringRow {
  id: string;
  customer_id: string;
  property_id: string | null;
  description: string | null;
  amount: number | string | null;
  day_of_month: number | null;
  active: boolean | null;
}

const INVOICE_COLUMNS =
  "id,status,amount_due,amount_paid,invoice_number,description,notes,due_date,property_id," +
  "customer_id,stripe_invoice_id,void_reason,voided_at,write_off_reason,written_off_at";

async function rows<T>(page: Page, path: string): Promise<T[]> {
  return (await restSelect(page, path)) as T[];
}

async function readInvoice(page: Page, id: string): Promise<InvoiceRow | undefined> {
  return (await rows<InvoiceRow>(page, `invoices?select=${INVOICE_COLUMNS}&id=eq.${id}`))[0];
}

async function readLines(page: Page, invoiceId: string): Promise<LineRow[]> {
  return rows<LineRow>(
    page,
    `invoice_line_items?select=description,quantity,unit_amount,amount&invoice_id=eq.${invoiceId}`,
  );
}

async function invoicesOf(page: Page, customerId: string): Promise<InvoiceRow[]> {
  return rows<InvoiceRow>(page, `invoices?select=${INVOICE_COLUMNS}&customer_id=eq.${customerId}`);
}

async function recurringRows(page: Page, customerId: string): Promise<RecurringRow[]> {
  return rows<RecurringRow>(
    page,
    `recurring_invoice_configs?select=id,customer_id,property_id,description,amount,day_of_month,active&customer_id=eq.${customerId}`,
  );
}

async function paymentsFor(page: Page, invoiceIds: string[]): Promise<PaymentRow[]> {
  return rows<PaymentRow>(
    page,
    `payments?select=id,invoice_id,customer_id,amount_cents&invoice_id=in.(${invoiceIds.join(",")})`,
  );
}

/* ── Cleanup ─────────────────────────────────────────────────────────────── */

interface Cleanup {
  label: string;
  run: (page: Page) => Promise<void>;
}

/** Drained newest-first after every test, whatever happened in it. */
let cleanups: Cleanup[] = [];
/** The owner session the rows were made with. Still open during afterEach. */
let cleanupPage: Page | null = null;

function onCleanup(page: Page, label: string, run: (page: Page) => Promise<void>): void {
  cleanupPage = page;
  cleanups.push({ label, run });
}

/**
 * Everything hanging off one of this file's customers, then the customer.
 *
 * Order is the FK order: payments point at invoices; invoice_properties (which
 * cascade with the invoice) RESTRICT the property; service agreements and
 * recurring setups cascade with the property; the customer is last.
 */
async function purgeCustomer(page: Page, customerId: string): Promise<void> {
  const problems: string[] = [];
  const del = async (path: string) => {
    const res = await restWrite(page, "DELETE", path).catch((e: Error) => ({
      status: 599,
      text: e.message,
      json: null,
    }));
    if (res.status >= 300) problems.push(`${path} -> ${res.status} ${res.text.slice(0, 160)}`);
  };
  const invoices = await rows<{ id: string }>(page, `invoices?select=id&customer_id=eq.${customerId}`).catch(
    () => [] as Array<{ id: string }>,
  );
  await del(`payments?customer_id=eq.${customerId}`);
  if (invoices.length > 0) await del(`payments?invoice_id=in.(${invoices.map((i) => i.id).join(",")})`);
  await del(`invoices?customer_id=eq.${customerId}`);
  await del(`recurring_invoice_configs?customer_id=eq.${customerId}`);
  await del(`service_agreements?customer_id=eq.${customerId}`);
  await del(`properties?customer_id=eq.${customerId}`);
  await del(`customers?id=eq.${customerId}`);
  const left = await rows<{ id: string }>(page, `customers?select=id&id=eq.${customerId}`).catch(
    () => [] as Array<{ id: string }>,
  );
  if (left.length > 0) problems.push(`customer ${customerId} is still there`);
  if (problems.length > 0) throw new Error(problems.join("\n"));
}

let swept = false;

/** Rows an aborted run of this file left behind more than six hours ago. */
async function sweepStale(page: Page): Promise<string[]> {
  if (swept) return [];
  swept = true;
  const cutoff = Date.now() - 6 * 3_600_000;
  const born = (name: string): number => {
    const m = /E2E-IO-[^-\s]+-([a-z0-9]+)-/.exec(name);
    return m ? parseInt(m[1], 36) : NaN;
  };
  const problems: string[] = [];
  const customers = await rows<{ id: string; name: string }>(
    page,
    `customers?select=id,name&name=like.${TAG_PREFIX}*`,
  ).catch(() => [] as Array<{ id: string; name: string }>);
  for (const c of customers) {
    const t = born(c.name);
    if (!Number.isFinite(t) || t > cutoff) continue;
    await purgeCustomer(page, c.id).catch((e: Error) => problems.push(`stale ${c.name}: ${e.message}`));
  }
  const products = await rows<{ id: string; name: string }>(
    page,
    `products_services?select=id,name&name=like.0%20${TAG_PREFIX}*`,
  ).catch(() => [] as Array<{ id: string; name: string }>);
  for (const p of products) {
    const t = born(p.name);
    if (!Number.isFinite(t) || t > cutoff) continue;
    const res = await restWrite(page, "DELETE", `products_services?id=eq.${p.id}`);
    if (res.status >= 300) problems.push(`stale product ${p.name}: ${res.status}`);
  }
  return problems;
}

test.afterEach(async ({ browserName }, testInfo) => {
  const page = cleanupPage;
  const pending = [...cleanups].reverse();
  cleanups = [];
  cleanupPage = null;
  if (!page || pending.length === 0) return;
  testInfo.setTimeout(testInfo.timeout + 180_000);
  const stuck: string[] = [];
  for (const c of pending) {
    try {
      await c.run(page);
    } catch (e) {
      stuck.push(`${c.label}: ${(e as Error).message}`);
    }
  }
  stuck.push(...(await sweepStale(page)));
  if (stuck.length > 0) {
    console.error(`[${browserName}] E2E-IO rows left behind:\n${stuck.join("\n")}`);
  }
  expect(stuck, `cleanup failed:\n${stuck.join("\n")}`).toEqual([]);
});

/* ── Seeding (as the signed-in owner, through REST and manage-invoices) ─── */

async function seedCustomer(page: Page, label: string, withPhone = false): Promise<CustomerRow> {
  const first = uniq(label);
  const body: Json = {
    first_name: first,
    last_name: "Invoices",
    name: `${first} Invoices`,
    email: `${first.toLowerCase()}@example.test`,
    status: "active",
  };
  if (withPhone) body.phone = testPhone();
  const res = await restWrite(page, "POST", "customers?select=id,name,email,phone", body);
  expect(res.status, `could not seed a customer: ${res.text.slice(0, 300)}`).toBe(201);
  const row = (res.json as CustomerRow[])[0];
  onCleanup(page, `customer ${row.name}`, (p) => purgeCustomer(p, row.id));
  return row;
}

/**
 * A property through the locations compat view. service_cost is written in the
 * unit the app reads it back in (it treats the projected value as cents), and a
 * price makes it a monthly agreement. Removed with its customer.
 */
async function seedLocation(
  page: Page,
  customer: CustomerRow,
  label: string,
  serviceCost: number | null,
): Promise<LocationRow> {
  const name = `${uniq(label)} Pool`;
  const body: Json = {
    customer_id: customer.id,
    name,
    address: `${100 + seq} Poolside Way`,
    city: "Tampa",
    state: "FL",
    zip: "33601",
    active: true,
    monthly_service_client: serviceCost !== null,
  };
  if (serviceCost !== null) body.service_cost = serviceCost;
  const res = await restWrite(page, "POST", "locations", body);
  expect(res.status, `could not seed a property: ${res.text.slice(0, 300)}`).toBeLessThan(300);
  const id = (res.json as Array<{ id: string }> | null)?.[0]?.id;
  expect(id, `the property insert returned no id: ${res.text.slice(0, 200)}`).toBeTruthy();
  const [row] = await rows<LocationRow>(
    page,
    `locations?select=id,name,customer_id,service_cost,monthly_service_client,active&id=eq.${id}`,
  );
  expect(row, "the seeded property is not readable through locations").toBeTruthy();
  return row;
}

async function seedProduct(
  page: Page,
  label: string,
  priceCents: number,
  description: string,
): Promise<ProductRow> {
  // Leading "0 " keeps it inside the first 1000 rows of the name-ordered,
  // unpaged catalogue read the pickers make.
  const name = `0 ${uniq(label)}`;
  const res = await restWrite(page, "POST", "products_services?select=id,name,description,unit_price_cents", {
    name,
    description,
    type: "service",
    unit_price_cents: priceCents,
  });
  expect(res.status, `could not seed a product: ${res.text.slice(0, 300)}`).toBe(201);
  const row = (res.json as ProductRow[])[0];
  onCleanup(page, `product ${row.name}`, async (p) => {
    const del = await restWrite(p, "DELETE", `products_services?id=eq.${row.id}`);
    if (del.status >= 300) throw new Error(`${del.status} ${del.text.slice(0, 160)}`);
  });
  return row;
}

interface SeedInvoice {
  description: string;
  cents?: number;
  lines?: SentLine[];
  dueDate?: string | null;
  locationId?: string | null;
  /** The customer's message: invoices.notes, printed and shown to the homeowner. */
  notes?: string;
  /** The office's own notes: invoices.internal_notes (IP-14). */
  internalNotes?: string;
}

/** A draft through manage-invoices create draft_only: no Stripe, removed with its customer. */
async function seedInvoice(page: Page, customerId: string, opts: SeedInvoice): Promise<InvoiceRow> {
  const lines = opts.lines ?? [
    { description: `${opts.description} line`, quantity: 1, unit_amount: opts.cents ?? 10_000 },
  ];
  const create = () =>
    invokeFunction(page, "manage-invoices", {
      action: "create",
      draft_only: true,
      customer_id: customerId,
      description: opts.description,
      notes: opts.notes,
      internal_notes: opts.internalNotes,
      due_date: opts.dueDate ?? null,
      location_id: opts.locationId ?? null,
      line_items: lines,
    });
  let res = await create();
  if (res.status >= 500) {
    // The edge gateway occasionally answers a crashed worker with 5xx (seen:
    // 555 "Internal server error"). Retry once, but only if the first attempt
    // wrote nothing, so a seed never turns into two invoices.
    const [already] = await rows<InvoiceRow>(
      page,
      `invoices?select=${INVOICE_COLUMNS}&customer_id=eq.${customerId}&description=eq.${encodeURIComponent(opts.description)}`,
    );
    if (already && (await readLines(page, already.id)).length === lines.length) return already;
    if (already) await restWrite(page, "DELETE", `invoices?id=eq.${already.id}`);
    res = await create();
  }
  expect(res.status, `could not seed an invoice: ${res.body.slice(0, 300)}`).toBe(200);
  const inv = (res.json as { invoice?: InvoiceRow } | null)?.invoice;
  expect(inv?.id, `create returned no invoice: ${res.body.slice(0, 300)}`).toBeTruthy();
  expect(inv?.stripe_invoice_id ?? null, "a draft_only seed was given a Stripe invoice").toBeNull();
  return inv as InvoiceRow;
}

async function patchInvoice(page: Page, id: string, patch: Json): Promise<InvoiceRow> {
  const res = await restWrite(page, "PATCH", `invoices?id=eq.${id}&select=${INVOICE_COLUMNS}`, patch);
  expect(res.status, `could not set up invoice ${id}: ${res.text.slice(0, 300)}`).toBeLessThan(300);
  const out = res.json as InvoiceRow[];
  expect(out.length, `the invoice PATCH matched ${out.length} rows`).toBe(1);
  return out[0];
}

/** A real, record-only cheque payment. Its ledger rows go with the customer. */
async function recordCheck(page: Page, invoiceId: string, cents: number): Promise<void> {
  const res = await invokeFunction(page, "manage-invoices", {
    action: "collect_payment",
    method: "check",
    allocations: [{ invoice_id: invoiceId, amount_cents: cents }],
    note: `${runTag()} check`,
  });
  expect(res.status, `recording a cheque failed: ${res.body.slice(0, 300)}`).toBeLessThan(400);
}

/* ── The interception layer ──────────────────────────────────────────────── */

interface FnCall {
  fn: string;
  action: string | null;
  body: Json;
  /** true when answered in the browser; false when it went to the real function. */
  fulfilled: boolean;
  response?: Json;
}

interface Tap {
  calls: FnCall[];
  options: { failUpdate: boolean };
  last(fn: string, action: string | null): FnCall | undefined;
  /** Anything that would have reached a customer, from call index `from` on. */
  deliveriesSince(from: number): FnCall[];
}

const FAKE_CHECKOUT = "https://checkout.stripe.com/c/pay/cs_test_e2e_";
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
/** Safe on an invoice with no Stripe counterpart; checked per request. */
const LOCAL_ONLY_ACTIONS = new Set(["update", "finalize", "void", "write_off", "delete", "sync"]);
const DELIVERY_FUNCTIONS = new Set([
  "send-document-sms",
  "send-transactional-email",
  "send-quote-email",
  "send-payment-receipt",
]);
const STUBBED_FUNCTIONS = [
  "send-quote-email",
  "send-transactional-email",
  "send-payment-receipt",
  "collect-deposit",
  "create-subscription-checkout",
  "billing-portal",
];
const CLIENT_PORTAL_STRIPE = new Set([
  "create_payment_intent",
  "confirm_payment",
  "wallet",
  "create_setup_intent",
  "delete_payment_method",
]);

async function isLocalOnlyInvoice(page: Page, id: unknown): Promise<boolean> {
  if (typeof id !== "string" || !UUID_RE.test(id)) return false;
  const found = await rows<{ stripe_invoice_id: string | null }>(
    page,
    `invoices?select=id,stripe_invoice_id&id=eq.${id}`,
  ).catch(() => [] as Array<{ stripe_invoice_id: string | null }>);
  return found.length === 1 && !found[0].stripe_invoice_id;
}

function fakeInvoice(body: Json): Json {
  const lines = Array.isArray(body.line_items) ? (body.line_items as SentLine[]) : [];
  return {
    id: randomUUID(),
    invoice_number: 999_999,
    status: "draft",
    customer_id: body.customer_id ?? null,
    description: body.description ?? null,
    amount_due: sum(lines.map((l) => Number(l.quantity) * Number(l.unit_amount))),
    amount_paid: 0,
    stripe_invoice_id: "in_e2e_stubbed",
    stripe_customer_id: "cus_e2e_stubbed",
  };
}

/**
 * Route every Stripe, email and SMS leg the invoice screens can reach.
 *
 * Installed before the page under test is opened. The REST read at the top
 * primes the project-URL cache in fixtures/api.ts, because the per-request
 * Stripe check below calls restSelect from inside a route handler, and an
 * unprimed cache would navigate the page out from under the test.
 */
async function installTap(page: Page, hooks: { onSms?: (body: Json) => Promise<void> } = {}): Promise<Tap> {
  await restSelect(page, "invoices?select=id&limit=1");
  const calls: FnCall[] = [];
  const options = { failUpdate: false };
  const reply = (route: Route, json: Json, status = 200) =>
    route.fulfill({ status, headers: CORS, contentType: "application/json", body: JSON.stringify(json) });

  await page.route("**/functions/v1/manage-invoices", async (route) => {
    const req = route.request();
    if (req.method() !== "POST") return route.fallback();
    const body = bodyOf(req);
    const action = typeof body.action === "string" ? body.action : null;
    const pass = async () => {
      calls.push({ fn: "manage-invoices", action, body, fulfilled: false });
      await route.fallback();
    };
    const stub = async (json: Json, status = 200) => {
      calls.push({ fn: "manage-invoices", action, body, fulfilled: true, response: json });
      await reply(route, json, status);
    };

    if (action === "create") {
      if (body.draft_only === true) return pass();
      return stub({ invoice: fakeInvoice(body) });
    }
    if (action === "update" && options.failUpdate) {
      return stub({ error: "E2E: update stubbed to fail" }, 500);
    }
    if (action !== null && LOCAL_ONLY_ACTIONS.has(action)) {
      if (await isLocalOnlyInvoice(page, body.invoice_id)) return pass();
      return stub(action === "sync" ? { status: "sent", status_synced: true } : { success: true });
    }
    if (action === "collect_payment" && (body.method === "cash" || body.method === "check")) return pass();
    if (action === "list_payment_methods") return pass();
    if (action === "send_portal_email") {
      return stub({ success: true, portal_url: "https://example.test/portal/e2e" });
    }
    if (action === "create_subscription_link") {
      const url = `${FAKE_CHECKOUT}${calls.length}`;
      return stub({ checkout_url: url, url });
    }
    // auto_charge, collect_payment by card/ach/saved, refund_charge,
    // get_charge_detail and anything else: never to the real function.
    return stub({ success: true, settled: false, url: `${FAKE_CHECKOUT}pay` });
  });

  await page.route("**/functions/v1/send-document-sms", async (route) => {
    const req = route.request();
    if (req.method() !== "POST") return route.fallback();
    const body = bodyOf(req);
    calls.push({ fn: "send-document-sms", action: null, body, fulfilled: true });
    if (hooks.onSms) await hooks.onSms(body);
    await reply(route, { success: true, portal_url: "https://example.test/portal/e2e", to: body.phone ?? null });
  });

  for (const fn of STUBBED_FUNCTIONS) {
    await page.route(`**/functions/v1/${fn}`, async (route) => {
      const req = route.request();
      if (req.method() !== "POST") return route.fallback();
      const body = bodyOf(req);
      calls.push({ fn, action: actionOf(req), body, fulfilled: true });
      await reply(route, { success: true, url: `${FAKE_CHECKOUT}${fn}` });
    });
  }

  await page.route("**/functions/v1/client-portal", async (route) => {
    const req = route.request();
    const action = req.method() === "POST" ? actionOf(req) : null;
    if (action === null || !CLIENT_PORTAL_STRIPE.has(action)) return route.fallback();
    calls.push({ fn: "client-portal", action, body: bodyOf(req), fulfilled: true });
    await reply(route, { success: true, client_secret: "pi_e2e_secret_stubbed" });
  });

  return {
    calls,
    options,
    last(fn, action) {
      return [...calls].reverse().find((c) => c.fn === fn && (action === null || c.action === action));
    },
    deliveriesSince(from) {
      return calls
        .slice(from)
        .filter((c) => DELIVERY_FUNCTIONS.has(c.fn) || (c.fn === "manage-invoices" && c.action === "send_portal_email"));
    },
  };
}

/* ── Screen helpers ──────────────────────────────────────────────────────── */

interface ListRow {
  id: string;
  status: string;
  description: string | null;
  invoice_number: number | null;
  amount_due: number;
  amount_paid: number;
  due_date: string | null;
  created_at: string;
  customer_id: string;
}

/**
 * Every row of the invoice list query, across its 1000-row pages, exactly as
 * the page received it. Register before opening /invoices.
 */
function captureInvoiceList(page: Page, timeout = 90_000): Promise<ListRow[]> {
  return new Promise((resolve, reject) => {
    const byId = new Map<string, ListRow>();
    const onResponse = async (res: PwResponse) => {
      const url = safeDecode(res.url());
      if (res.request().method() !== "GET") return;
      if (!/\/rest\/v1\/invoices\?/.test(url) || !url.includes("invoice_number") || !url.includes("customers(")) return;
      const pageRows = (await res.json().catch(() => null)) as ListRow[] | null;
      if (!Array.isArray(pageRows)) return;
      for (const r of pageRows) byId.set(r.id, r);
      if (pageRows.length < 1000) {
        clearTimeout(timer);
        page.off("response", onResponse);
        resolve([...byId.values()]);
      }
    };
    const timer = setTimeout(() => {
      page.off("response", onResponse);
      reject(new Error("the invoice list query never finished paging"));
    }, timeout);
    page.on("response", onResponse);
  });
}

async function searchList(page: Page, text: string): Promise<void> {
  await page.getByPlaceholder("Search invoices...").fill(text);
}

async function resultsCount(page: Page): Promise<number> {
  const text = await page.getByText(/^\(\d+ results\)$/).innerText();
  return Number(/\d+/.exec(text)?.[0] ?? NaN);
}

/** A desktop list row, keyed on the invoice number it prints. */
function listRow(page: Page, invoiceNumber: number | null): Locator {
  return page.locator("tbody tr").filter({ hasText: new RegExp(`#${invoiceNumber}(?!\\d)`) });
}

async function columnIndex(page: Page, label: string): Promise<number> {
  const headers = (await page.locator("thead tr").first().locator("th").allInnerTexts()).map((t) => t.trim());
  const i = headers.findIndex((h) => h === label);
  expect(i, `no "${label}" column in ${JSON.stringify(headers)}`).toBeGreaterThanOrEqual(0);
  return i;
}

/** The count a status option in the list's Status popover promises. */
async function statusOptionCount(page: Page, label: string): Promise<number> {
  await page.getByRole("button", { name: /^Status/ }).click();
  const option = page
    .getByRole("dialog")
    .getByRole("button")
    .filter({ hasText: new RegExp(`^${escapeRe(label)}\\s*\\(\\d+\\)$`) })
    .first();
  const text = await option.innerText();
  await page.keyboard.press("Escape");
  return Number(/\((\d+)\)/.exec(text)?.[1] ?? NaN);
}

async function pickStatus(page: Page, label: string): Promise<void> {
  await page.getByRole("button", { name: /^Status/ }).click();
  await page
    .getByRole("dialog")
    .getByRole("button")
    .filter({ hasText: new RegExp(`^${escapeRe(label)}(\\s*\\(\\d+\\))?$`) })
    .first()
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

async function exportCsv(page: Page): Promise<{ filename: string; rows: string[][] }> {
  await vis(page.getByRole("button", { name: "More Actions" })).first().click();
  const pending = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "Export CSV" }).click();
  const download = await pending;
  const path = await download.path();
  if (!path) throw new Error("the CSV download did not complete");
  const text = await readFile(path, "utf8");
  return { filename: download.suggestedFilename(), rows: parseCsv(text) };
}

async function waitForInvoicePage(page: Page, inv: InvoiceRow): Promise<void> {
  await expect(vis(page.getByText(`#${inv.invoice_number}`, { exact: true })).first()).toBeVisible({
    timeout: 30_000,
  });
}

async function openMoreActions(page: Page): Promise<void> {
  const menu = page.getByRole("menu");
  // A menu item that was just chosen leaves its menu closing for a moment; a
  // click on the trigger in that window is swallowed. Wait it out, then retry.
  await expect(menu).toHaveCount(0);
  await expect(async () => {
    if ((await menu.count()) === 0) await vis(page.getByRole("button", { name: "More Actions" })).first().click();
    await expect(menu).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
}

/**
 * Dialogs by DOM role, not accessibility role. When two Radix dialogs open at
 * once each marks the other aria-hidden, so getByRole("dialog") would report
 * none at all exactly when there are two.
 */
function domDialogs(page: Page, text: string | RegExp): Locator {
  return page.locator('[role="dialog"]').filter({ hasText: text });
}

/* InvoiceCreate, desktop form. Both forms are always mounted, so every
 * locator is filtered to what is on screen. */

const subjectInput = (page: Page): Locator => vis(page.getByPlaceholder("For Services Rendered")).first();

async function pickDesktopClient(page: Page, customer: CustomerRow): Promise<void> {
  await vis(page.getByRole("button", { name: "Select a client" })).first().click();
  await vis(page.getByPlaceholder("Search clients...")).first().fill(customer.name);
  const option = page.getByRole("dialog").getByRole("button").filter({ hasText: customer.name }).first();
  await expect(option, "the client picker never offered the seeded client").toBeVisible({ timeout: 45_000 });
  await option.click();
  await page.keyboard.press("Escape");
  await expect(vis(page.getByRole("button", { name: customer.name })).first()).toBeVisible();
}

/** The Name / Quantity / Unit price input of the idx-th desktop line. */
function lineField(page: Page, label: "Name" | "Quantity" | "Unit price", idx = 0): Locator {
  const lbl = vis(page.locator("label").filter({ hasText: new RegExp(`^${label}$`) })).nth(idx);
  return lbl.locator(label === "Quantity" ? "xpath=following-sibling::input[1]" : "xpath=following-sibling::div[1]//input");
}

/** The input beside Discount / Tax / Deposits in the desktop totals block. */
function totalsInput(page: Page, label: "Discount" | "Tax" | "Deposits"): Locator {
  return vis(page.locator("span").filter({ hasText: new RegExp(`^${label}$`) }))
    .first()
    .locator("xpath=following-sibling::div[1]//input");
}

async function chooseTerms(page: Page, option: string): Promise<void> {
  await vis(page.getByText("Payment terms", { exact: true }))
    .first()
    .locator("xpath=following-sibling::button[1]")
    .click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

async function addCustomLine(page: Page, name: string, dollars: string): Promise<void> {
  await vis(page.getByRole("button", { name: "Add Line Item" })).first().click();
  const count = await vis(page.locator("label").filter({ hasText: /^Name$/ })).count();
  const idx = count - 1;
  await lineField(page, "Name", idx).fill(name);
  // Close the catalogue type-ahead without touching "Create …".
  await subjectInput(page).click();
  const price = lineField(page, "Unit price", idx);
  await price.fill(dollars);
  await price.blur();
}

const RAW_DB_ERROR = /violates check constraint|invoice_totals_sane|quantity_check|23514|new row for relation/i;

/* ═════════════════════════════════════════════════════════════════════════
 * DESKTOP — the office at a desk
 * ═════════════════════════════════════════════════════════════════════════ */

test.describe("invoices office: desktop", () => {
  test.skip(({ isMobile }) => isMobile, "desktop office layout; the phone layout has its own block");

  test("the list labels every status, counts what it shows, and its search, sort and date window work", async ({
    signedIn: page,
  }) => {
    test.fail(
      test.info().project.name === "chromium",
      "Known bug T-invoices-office-0: search ignores the invoice number",
    );
    test.setTimeout(300_000);
    const cust = await seedCustomer(page, "list");
    const yesterday = localDate(-1);
    const mk = (label: string, cents: number) =>
      seedInvoice(page, cust.id, { description: `${runTag()} ${label}`, cents });

    let draft = await mk("L1", 11_000);
    let partial = await mk("L2", 500_000);
    let badDebt = await mk("L3", 12_000);
    let refunded = await mk("L4", 13_000);
    let partRefunded = await mk("L5", 14_000);
    let voided = await mk("L6", 15_000);
    let pastDue = await mk("L7", 16_000);

    try {
      // Past-due fixtures live only inside this try: process-automations
      // enrols sent invoices whose due date has passed.
      partial = await patchInvoice(page, partial.id, { status: "partial", amount_paid: 250_000, due_date: yesterday });
      badDebt = await patchInvoice(page, badDebt.id, {
        status: "bad_debt",
        written_off_at: new Date().toISOString(),
        write_off_reason: `${runTag()} seeded write-off`,
      });
      refunded = await patchInvoice(page, refunded.id, { status: "refunded" });
      partRefunded = await patchInvoice(page, partRefunded.id, { status: "partially_refunded", amount_paid: 7_000 });
      voided = await patchInvoice(page, voided.id, { status: "void", voided_at: new Date().toISOString() });
      pastDue = await patchInvoice(page, pastDue.id, { status: "sent", due_date: yesterday });
      draft = (await readInvoice(page, draft.id)) as InvoiceRow;
      const seeded = [draft, partial, badDebt, refunded, partRefunded, voided, pastDue];

      const net = NetworkWatcher.attach(page);
      const listed = captureInvoiceList(page);
      await page.goto("/invoices");
      const snapshot = await listed;
      for (const s of seeded) {
        expect(snapshot.find((r) => r.id === s.id)?.status, `seeded ${s.status} invoice missing from the list query`).toBe(
          s.status,
        );
      }

      // ── Labels. Only our customer's rows, found by searching its name.
      await searchList(page, cust.name);
      await expect(listRow(page, draft.invoice_number)).toBeVisible({ timeout: 30_000 });
      const statusCol = await columnIndex(page, "Status");
      const statusText = async (inv: InvoiceRow) =>
        (await listRow(page, inv.invoice_number).locator("td").nth(statusCol).innerText()).trim();
      expect(await statusText(draft), "control: a draft reads Draft").toBe("Draft");
      expect(await statusText(pastDue), "control: a sent invoice due yesterday reads Past due").toBe("Past due");
      const labelled: Array<[InvoiceRow, RegExp, string]> = [
        [badDebt, /bad debt|written off|uncollectible/i, "written off"],
        [refunded, /refunded/i, "refunded"],
        [partRefunded, /refunded/i, "partially refunded"],
      ];
      for (const [inv, want, what] of labelled) {
        const text = await statusText(inv);
        expect.soft(text, `a ${what} invoice is labelled "${text}" in the list`).toMatch(want);
        expect.soft(text, `a ${what} invoice is labelled "${text}" in the list`).not.toMatch(/^(Draft|Past due)$/);
      }

      // ── Void rows appear only under Void.
      await expect(listRow(page, voided.invoice_number), "a void invoice is listed under All").toHaveCount(0);
      await pickStatus(page, "Void");
      await expect(listRow(page, voided.invoice_number)).toBeVisible();
      await expect(listRow(page, draft.invoice_number), "a draft is listed under Void").toHaveCount(0);
      await pickStatus(page, "All");
      await expect(listRow(page, draft.invoice_number)).toBeVisible();

      // ── Search by the number every row prints.
      await searchList(page, String(partRefunded.invoice_number));
      await expect
        .soft(listRow(page, partRefunded.invoice_number), `searching "${partRefunded.invoice_number}" did not find invoice #${partRefunded.invoice_number}`)
        .toBeVisible({ timeout: 5_000 });

      // ── Counters and money, recomputed from the exact response the page
      //    rendered them from.
      await searchList(page, "");
      const today = localDate(0);
      const live = snapshot.filter((r) => r.status !== "void");
      const open = (r: ListRow) => ["sent", "open", "partial"].includes(r.status);
      // A partially refunded invoice still carries a balance the customer is
      // expected to pay: client-portal lists it for payment on purpose, and the
      // invoice page's balance block is asserted to include it further down.
      // Written-off and fully refunded invoices are not awaiting payment.
      const awaiting = (r: ListRow) => open(r) || r.status === "partially_refunded";
      const due = (r: ListRow) => !!r.due_date && r.due_date.slice(0, 10) < today;
      const balance = (r: ListRow) => (r.amount_due ?? 0) - (r.amount_paid ?? 0);
      const pastDueRows = live.filter((r) => awaiting(r) && due(r));
      const sentRows = live.filter(open);

      const pastDueLabel = page.getByText(/^Past due \(\d+\)$/);
      await expect(pastDueLabel).toBeVisible();
      const shownPastDue = Number(/\((\d+)\)/.exec(await pastDueLabel.innerText())?.[1] ?? NaN);
      expect
        .soft(shownPastDue, "Overview 'Past due' counts invoices that are not awaiting payment (written off, refunded)")
        .toBe(pastDueRows.length);
      const pastDueMoney = (await pastDueLabel.locator("xpath=../following-sibling::span[1]").innerText()).trim();
      expect
        .soft(pastDueMoney, "Overview 'Past due' money is the invoices' totals, not what is still owed on them")
        .toBe(overviewDollars(sum(pastDueRows.map(balance))));
      const sentLabel = page.getByText(/^Sent \(\d+\)$/);
      const sentMoney = (await sentLabel.locator("xpath=../following-sibling::span[1]").innerText()).trim();
      expect
        .soft(sentMoney, "Overview 'Sent' money is the invoices' totals, not what is still owed on them")
        .toBe(overviewDollars(sum(sentRows.map(balance))));

      const awaitingAll = await statusOptionCount(page, "Awaiting payment: all");
      expect
        .soft(awaitingAll, "'Awaiting payment: all' counts written-off and refunded invoices as awaiting payment")
        .toBe(live.filter(awaiting).length);

      const sentPromised = await statusOptionCount(page, "Sent");
      const sentShownExpected = live.filter((r) => r.status === "sent" && !due(r)).length;
      await pickStatus(page, "Sent");
      await expect
        .poll(() => resultsCount(page), { message: "the Sent filter disagrees with the rows the page loaded" })
        .toBe(sentShownExpected);
      expect
        .soft(sentPromised, `the Sent option promises ${sentPromised} invoices and picking it lists ${sentShownExpected}`)
        .toBe(sentShownExpected);
      await pickStatus(page, "All");

      // ── Sort by balance, over our six live rows.
      await searchList(page, cust.name);
      const liveSeeds = [draft, partial, badDebt, refunded, partRefunded, pastDue];
      await expect(page.locator("tbody tr")).toHaveCount(liveSeeds.length);
      const balanceCol = await columnIndex(page, "Balance");
      const readBalances = async () =>
        (
          await page
            .locator("tbody tr")
            .evaluateAll((trs, col) => trs.map((tr) => (tr.children[col] as HTMLElement | undefined)?.innerText ?? ""), balanceCol)
        ).map(parseCents);
      const expected = liveSeeds.map((i) => i.amount_due - i.amount_paid).sort((a, b) => a - b);
      // The header reads "Balance " plus a sort icon, so address it by the
      // column index already resolved from its trimmed text.
      await page.locator("thead tr").first().locator("th").nth(balanceCol).click();
      await expect.poll(readBalances, { message: "Balance ascending" }).toEqual(expected);
      await page.locator("thead tr").first().locator("th").nth(balanceCol).click();
      await expect.poll(readBalances, { message: "Balance descending" }).toEqual([...expected].reverse());

      // ── A custom created-date window goes to the server.
      const from = localDate(-30);
      const to = localDate(0);
      await page.getByRole("button", { name: /^All$/ }).click();
      const datePopover = page.getByRole("dialog");
      await datePopover.locator('input[type="date"]').nth(0).fill(from);
      await datePopover.locator('input[type="date"]').nth(1).fill(to);
      const windowed = page.waitForRequest((r) => {
        const u = safeDecode(r.url());
        return (
          r.method() === "GET" &&
          u.includes("/rest/v1/invoices?") &&
          u.includes("created_at=gte.") &&
          u.includes("created_at=lte.")
        );
      });
      await datePopover.getByRole("button", { name: "Apply" }).click();
      const windowUrl = safeDecode((await windowed).url());
      expect(windowUrl).toContain(`created_at=gte.${new Date(from).toISOString()}`);
      expect(windowUrl).toContain(`created_at=lte.${new Date(`${to}T23:59:59`).toISOString()}`);
      await expect(page.getByText("Custom range").first()).toBeVisible();
      await expect(listRow(page, draft.invoice_number), "an invoice made today fell outside a window ending today").toBeVisible({
        timeout: 30_000,
      });

      // ── A row opens its invoice.
      const clientCol = await columnIndex(page, "Client");
      await listRow(page, draft.invoice_number).locator("td").nth(clientCol).click();
      await page.waitForURL(new RegExp(`/invoices/${draft.id}$`));

      expect(net.schemaFailures(), net.schemaFailures().join("\n")).toEqual([]);
    } finally {
      await restWrite(page, "DELETE", `invoices?id=in.(${partial.id},${pastDue.id})`).catch(() => undefined);
    }
  });

  test("export and the row menu: the CSV holds every filtered row, Send and Void do what they say, a part-paid row matches its page", async ({
    signedIn: page,
  }) => {
    test.setTimeout(240_000);
    const cust = await seedCustomer(page, "rows");
    const draft = await seedInvoice(page, cust.id, { description: `${runTag()} R1`, cents: 10_100 });
    let sent = await seedInvoice(page, cust.id, { description: `${runTag()} R2`, cents: 20_200 });
    sent = await patchInvoice(page, sent.id, { status: "sent" });
    let partial = await seedInvoice(page, cust.id, { description: `${runTag()} R3`, cents: 30_300 });
    partial = await patchInvoice(page, partial.id, { status: "partial", amount_paid: 10_000 });
    const ours = [draft, sent, partial];

    const tap = await installTap(page);
    await page.goto("/invoices");
    await searchList(page, cust.name);
    await expect(page.locator("tbody tr")).toHaveCount(ours.length, { timeout: 45_000 });

    // ── Export of a filtered list: exactly our rows, every column.
    const filtered = await exportCsv(page);
    expect(filtered.filename).toBe("invoices.csv");
    expect(filtered.rows[0]).toEqual(["Client", "Invoice #", "Due Date", "Subject", "Status", "Total", "Balance"]);
    const filteredBody = filtered.rows.slice(1).filter((r) => r.length > 1);
    expect(filteredBody.map((r) => r[1]).sort()).toEqual(ours.map((i) => `#${i.invoice_number}`).sort());
    for (const inv of ours) {
      expect(filteredBody.find((r) => r[1] === `#${inv.invoice_number}`)).toEqual([
        cust.name,
        `#${inv.invoice_number}`,
        inv.due_date ?? "",
        inv.description ?? "",
        inv.status,
        (inv.amount_due / 100).toFixed(2),
        ((inv.amount_due - inv.amount_paid) / 100).toFixed(2),
      ]);
    }

    // ── Export of the whole list: every filtered row, not the 20 rendered.
    await searchList(page, "");
    const sentinel = vis(page.getByText(/^Showing \d+ of \d+$/)).first();
    await expect(sentinel, "the list rendered every row at once, so this proves nothing about unrendered rows").toBeVisible({
      timeout: 30_000,
    });
    const [, renderedCount, totalCount] = /Showing (\d+) of (\d+)/.exec(await sentinel.innerText()) ?? [];
    expect(Number(renderedCount)).toBeLessThan(Number(totalCount));
    const whole = await exportCsv(page);
    const wholeBody = whole.rows.slice(1).filter((r) => r.length > 1);
    expect(wholeBody.length, "the CSV left out rows that were not scrolled into view").toBe(Number(totalCount));
    for (const inv of ours) {
      expect(wholeBody.some((r) => r[1] === `#${inv.invoice_number}`), `#${inv.invoice_number} missing from the export`).toBe(true);
    }

    // ── Row menu: Mark as Sent on a draft with no Stripe invoice.
    await searchList(page, cust.name);
    await expect(listRow(page, draft.invoice_number)).toBeVisible();
    const before = tap.calls.length;
    const finalized = functionResponse(page, "manage-invoices", "finalize");
    await listRow(page, draft.invoice_number).getByRole("button", { name: "Invoice actions" }).click();
    await page.getByRole("menuitem", { name: "Mark as Sent" }).click();
    expect((await finalized).status()).toBe(200);
    expect(tap.last("manage-invoices", "finalize")?.body).toEqual({ action: "finalize", invoice_id: draft.id });
    await expect.poll(async () => (await readInvoice(page, draft.id))?.status).toBe("sent");
    const texts = await toastTexts(page);
    expect(texts.length, "no toast after Mark as Sent").toBeGreaterThan(0);
    expect
      .soft(
        texts.some((t) => /^Invoice sent\b/.test(t)),
        `the list says "Invoice sent" although nothing was emailed or texted: ${JSON.stringify(texts)}`,
      )
      .toBe(false);
    expect(tap.deliveriesSince(before), "Mark as Sent reached a delivery channel").toEqual([]);

    // ── Row menu: Void on a sent invoice asks first.
    await listRow(page, sent.invoice_number).getByRole("button", { name: "Invoice actions" }).click();
    await page.getByRole("menuitem", { name: "Void Invoice" }).click();
    const confirm = page.getByRole("alertdialog");
    await expect(confirm).toContainText("Void this invoice?");
    expect((await readInvoice(page, sent.id))?.status, "voided before the office confirmed").toBe("sent");
    const voidedRes = functionResponse(page, "manage-invoices", "void");
    await confirm.getByRole("button", { name: "Void Invoice" }).click();
    expect((await voidedRes).status()).toBe(200);
    expect(tap.last("manage-invoices", "void")?.body).toEqual({ action: "void", invoice_id: sent.id });
    await expect.poll(async () => (await readInvoice(page, sent.id))?.status).toBe("void");
    const v = await readInvoice(page, sent.id);
    expect(v?.voided_at, "voided_at was not stamped").not.toBeNull();
    expect(v?.void_reason, "the list sends no reason").toBeNull();
    expect(v?.amount_paid).toBe(0);

    // ── A part-paid row: the list and the invoice page must agree on Void.
    await listRow(page, partial.invoice_number).getByRole("button", { name: "Invoice actions" }).click();
    const rowMenu = page.getByRole("menu");
    await expect(rowMenu.getByRole("menuitem", { name: "Collect Payment" })).toBeVisible();
    const listOffersVoid = (await rowMenu.getByRole("menuitem", { name: "Void Invoice" }).count()) > 0;
    await page.keyboard.press("Escape");
    await page.goto(`/invoices/${partial.id}`);
    await waitForInvoicePage(page, partial);
    await openMoreActions(page);
    const detailOffersVoid = (await page.getByRole("menuitem", { name: "Void Invoice" }).count()) > 0;
    await page.keyboard.press("Escape");
    expect(detailOffersVoid, "control: the invoice page offers Void on a part-paid invoice").toBe(true);
    expect
      .soft(listOffersVoid, "a part-paid invoice can be voided from its page but the list row offers no Void")
      .toBe(detailOffersVoid);
  });

  test("bulk void leaves paid and written-off invoices alone and keeps every payment attached", async ({
    signedIn: page,
  }) => {
    test.fail(
      test.info().project.name === "chromium",
      "Known bug T-invoices-office-2: fixed in manage-invoices void (IP-22); stays until that function is deployed",
    );
    test.setTimeout(240_000);
    const cust = await seedCustomer(page, "bulk");
    const paid = await seedInvoice(page, cust.id, { description: `${runTag()} B1`, cents: 10_000 });
    const part = await seedInvoice(page, cust.id, { description: `${runTag()} B2`, cents: 20_000 });
    let bad = await seedInvoice(page, cust.id, { description: `${runTag()} B3`, cents: 15_000 });
    const draft = await seedInvoice(page, cust.id, { description: `${runTag()} B4`, cents: 5_000 });
    await recordCheck(page, paid.id, 10_000);
    await recordCheck(page, part.id, 5_000);
    bad = await patchInvoice(page, bad.id, {
      status: "bad_debt",
      written_off_at: new Date().toISOString(),
      write_off_reason: `${runTag()} seeded`,
    });
    expect((await readInvoice(page, paid.id))?.status).toBe("paid");
    expect((await readInvoice(page, part.id))?.status).toBe("partial");
    const ledger = await paymentsFor(page, [paid.id, part.id]);
    expect(ledger.length, "the two cheque payments were not booked").toBe(2);

    const tap = await installTap(page);
    await page.goto("/invoices");
    await searchList(page, cust.name);
    const all = [paid, part, bad, draft];
    await expect(page.locator("tbody tr")).toHaveCount(all.length, { timeout: 45_000 });
    for (const inv of all) {
      await page.getByRole("checkbox", { name: `Select invoice ${inv.invoice_number}`, exact: true }).click();
    }
    await expect(page.getByText(`${all.length} selected`, { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Void", exact: true }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText(`Void ${all.length} invoices?`);
    await dialog.getByRole("button", { name: "Void All" }).click();

    await expect
      .poll(() => tap.calls.filter((c) => c.fn === "manage-invoices" && c.action === "void").length, {
        timeout: 90_000,
      })
      .toBe(all.length);
    await expect(page.getByRole("status").filter({ hasText: /voided/i }).first()).toBeVisible({ timeout: 60_000 });
    expect(
      tap.calls
        .filter((c) => c.action === "void")
        .map((c) => String(c.body.invoice_id))
        .sort(),
    ).toEqual(all.map((i) => i.id).sort());

    await expect.poll(async () => (await readInvoice(page, draft.id))?.status).toBe("void");
    expect.soft((await readInvoice(page, paid.id))?.status, "bulk void voided a PAID invoice").toBe("paid");
    // A part-paid invoice MAY be voided: the invoice page offers Void on it
    // (InvoiceDetail isSentOrOpen includes partial) and void deliberately keeps
    // amount_paid, so bulk doing the same is the app's own rule. What must hold
    // is that its payment stays attached, checked below.
    expect.soft((await readInvoice(page, bad.id))?.status, "bulk void voided a written-off invoice").toBe("bad_debt");

    const after = await rows<PaymentRow>(
      page,
      `payments?select=id,invoice_id,customer_id,amount_cents&id=in.(${ledger.map((p) => p.id).join(",")})`,
    );
    for (const p of ledger) {
      expect(after.find((a) => a.id === p.id)?.invoice_id, "a payment lost its invoice").toBe(p.invoice_id);
    }
  });

  test("a manager gets no bulk selection, is offered single Void, and void on a draft answers for a manager", async ({
    signedIn: owner,
    signedInAsManager: manager,
  }) => {
    test.setTimeout(150_000);
    const cust = await seedCustomer(owner, "mgr");
    const draft = await seedInvoice(owner, cust.id, { description: `${runTag()} M1`, cents: 4_000 });
    let sent = await seedInvoice(owner, cust.id, { description: `${runTag()} M2`, cents: 4_100 });
    sent = await patchInvoice(owner, sent.id, { status: "sent" });

    await manager.goto("/invoices");
    await searchList(manager, cust.name);
    await expect(listRow(manager, draft.invoice_number)).toBeVisible({ timeout: 45_000 });
    await expect(manager.getByRole("checkbox", { name: /^Select (all invoices|invoice)/ })).toHaveCount(0);
    await expect(vis(manager.getByRole("button", { name: /^(Select All|Deselect All)$/ }))).toHaveCount(0);

    await listRow(manager, sent.invoice_number).getByRole("button", { name: "Invoice actions" }).click();
    await expect(manager.getByRole("menuitem", { name: "Void Invoice" })).toBeVisible();
    await manager.keyboard.press("Escape");

    const res = await invokeFunction(manager, "manage-invoices", { action: "void", invoice_id: draft.id });
    expect(res.status, `manager void: ${res.body.slice(0, 200)}`).toBe(200);
    await expect.poll(async () => (await readInvoice(owner, draft.id))?.status).toBe("void");
  });

  test("a manager is offered no Delete and the server refuses a manager's delete", async ({
    signedIn: owner,
    signedInAsManager: manager,
  }) => {
    test.fail(
      test.info().project.name === "chromium",
      "Known bug S-rp-invoice-delete-roles: manage-invoices lets a dispatcher hard-delete invoices the database reserves to the owner",
    );
    test.setTimeout(150_000);
    const cust = await seedCustomer(owner, "mgrdel");
    const draft = await seedInvoice(owner, cust.id, { description: `${runTag()} manager delete`, cents: 4_200 });

    await manager.goto(`/invoices/new?edit=${draft.id}`);
    await expect(subjectInput(manager)).toHaveValue(draft.description ?? "", { timeout: 30_000 });
    await expect(
      vis(manager.getByRole("button", { name: "Delete", exact: true })),
      "a manager is offered Delete on the invoice form",
    ).toHaveCount(0);

    // role_fence_delete keeps invoice deletes to the owner; the service-role
    // function must not be a way around it.
    const res = await invokeFunction(manager, "manage-invoices", { action: "delete", invoice_id: draft.id });
    expect.soft(res.status, `a manager's delete answered: ${res.body.slice(0, 200)}`).toBe(403);
    expect(await readInvoice(owner, draft.id), "a manager deleted the owner's invoice").toBeTruthy();
  });

  test("a recurring setup is created from the property's rate, then paused, activated and deleted", async ({
    signedIn: page,
  }) => {
    test.setTimeout(180_000);
    const cust = await seedCustomer(page, "rec");
    const loc = await seedLocation(page, cust, "rec", 14_500);
    expect(Number(loc.service_cost)).toBe(14_500);

    await page.goto("/invoices");
    await page.getByRole("button", { name: /^Recurring/ }).click();
    await vis(page.getByRole("button", { name: "New Recurring" })).click();
    await expect(page.getByText("New Recurring Invoice")).toBeVisible();

    await page.getByRole("combobox", { name: "Search or select a customer..." }).click();
    await page.getByPlaceholder("Type to search...").fill(cust.name);
    const option = page.getByRole("dialog").getByRole("button").filter({ hasText: cust.name }).first();
    await expect(option).toBeVisible({ timeout: 45_000 });
    await option.click();

    const select = page.locator("select");
    await expect(select.locator(`option[value="${loc.id}"]`)).toHaveCount(1, { timeout: 20_000 });
    await select.selectOption(loc.id);
    await expect(page.getByPlaceholder("0.00"), "the amount was not prefilled from the property's rate").toHaveValue(
      (Number(loc.service_cost) / 100).toFixed(2),
    );

    const description = `${runTag()} recurring`;
    const field = (label: string) =>
      page.locator("label").filter({ hasText: new RegExp(`^${escapeRe(label)}$`) }).locator("xpath=following-sibling::input[1]");
    await field("Description").fill(description);
    // Two weeks from today's UTC day: the generator matches the exact day.
    const day = farDay();
    await field("Day of Month (1-28)").fill(String(day));

    const posted = page.waitForRequest(
      (r) => r.method() === "POST" && /\/rest\/v1\/recurring_invoice_configs/.test(r.url()),
    );
    await page.getByRole("button", { name: "Save", exact: true }).click();
    const raw: unknown = (await posted).postDataJSON();
    const sentBody = (Array.isArray(raw) ? raw[0] : raw) as Json;
    expect(sentBody).toMatchObject({
      customer_id: cust.id,
      property_id: loc.id,
      description,
      amount: 14_500,
      day_of_month: day,
    });
    await expect(page.getByRole("status").filter({ hasText: "Recurring invoice created" }).first()).toBeVisible();
    const saved = await recurringRows(page, cust.id);
    expect(saved.length).toBe(1);
    expect(Number(saved[0].amount)).toBe(14_500);
    expect(saved[0]).toMatchObject({ property_id: loc.id, day_of_month: day, description });

    const row = page.locator("tbody tr").filter({ hasText: description });
    await expect(row).toBeVisible();
    for (let i = 0; i < 2; i++) {
      const wasActive = !!(await recurringRows(page, cust.id))[0]?.active;
      await row.getByRole("button", { name: "Recurring invoice actions" }).click();
      await page.getByRole("menuitem", { name: wasActive ? "Pause" : "Activate" }).click();
      await expect.poll(async () => !!(await recurringRows(page, cust.id))[0]?.active).toBe(!wasActive);
      await expect(row).toContainText(wasActive ? "Paused" : "Active");
    }

    await row.getByRole("button", { name: "Recurring invoice actions" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    const confirm = page.getByRole("alertdialog");
    await expect(confirm).toContainText("Delete recurring invoice?");
    expect((await recurringRows(page, cust.id)).length, "deleted before the office confirmed").toBe(1);
    await confirm.getByRole("button", { name: "Delete" }).click();
    await expect.poll(async () => (await recurringRows(page, cust.id)).length).toBe(0);
    await expect(row).toHaveCount(0);
  });

  test("a recurring setup with day 0 and a negative amount is refused", async ({ signedIn: page }) => {
    test.fail(
      test.info().project.name === "chromium",
      "Known bug T-invoices-office-3: the recurring form saves a negative amount and day 0, which the generator can never run",
    );
    test.setTimeout(120_000);
    const cust = await seedCustomer(page, "recbad");
    await page.goto("/invoices");
    await page.getByRole("button", { name: /^Recurring/ }).click();
    await vis(page.getByRole("button", { name: /^(New Recurring|Create Recurring)$/ })).first().click();
    await page.getByRole("combobox", { name: "Search or select a customer..." }).click();
    await page.getByPlaceholder("Type to search...").fill(cust.name);
    const option = page.getByRole("dialog").getByRole("button").filter({ hasText: cust.name }).first();
    await expect(option).toBeVisible({ timeout: 45_000 });
    await option.click();

    const field = (label: string) =>
      page.locator("label").filter({ hasText: new RegExp(`^${escapeRe(label)}$`) }).locator("xpath=following-sibling::input[1]");
    await field("Description").fill(`${runTag()} invalid recurring`);
    await page.getByPlaceholder("0.00").fill("-50");
    await field("Day of Month (1-28)").fill("0");
    const posted = page
      .waitForRequest((r) => r.method() === "POST" && /\/rest\/v1\/recurring_invoice_configs/.test(r.url()), {
        timeout: 10_000,
      })
      .catch(() => null);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await posted;
    await settle(page, 5_000);
    expect(
      await recurringRows(page, cust.id),
      "a recurring setup for day 0 and -$50.00 was saved; the generator can never run it",
    ).toEqual([]);
  });

  test("the uninvoiced worklist hides customers billed this month, part-paid included, matches what it loaded, and starts an invoice from a pool", async ({
    signedIn: page,
  }) => {
    test.fail(
      test.info().project.name === "chromium",
      "Known bug T-invoices-office-4: the worklist counts only paid and sent invoices as billed, so a pool whose invoice this month is part-paid is offered for invoicing again",
    );
    test.setTimeout(420_000);

    interface WorklistLocation {
      id: string;
      name: string;
      customer_id: string;
      service_cost: number | null;
    }

    /** One paged capture of a REST read, reassembled the way paginateAll does. */
    const capture = <T>(match: (url: string) => boolean) => {
      const pages: Array<{ offset: number; limit: number | null; rows: T[] }> = [];
      const onResponse = async (res: PwResponse) => {
        if (res.request().method() !== "GET" || res.status() >= 400) return;
        if (!match(safeDecode(res.url()))) return;
        const got = (await res.json().catch(() => null)) as T[] | null;
        if (!Array.isArray(got)) return;
        const q = new URL(res.url()).searchParams;
        pages.push({
          offset: Number(q.get("offset") ?? 0),
          limit: q.get("limit") === null ? null : Number(q.get("limit")),
          rows: got,
        });
      };
      page.on("response", onResponse);
      return {
        detach: () => page.off("response", onResponse),
        result: (): { complete: boolean; rows: T[] } => {
          const out: T[] = [];
          let next = 0;
          for (;;) {
            const p = [...pages].reverse().find((x) => x.offset === next);
            if (!p) return { complete: false, rows: out };
            out.push(...p.rows);
            if (p.limit === null || p.rows.length < p.limit) return { complete: true, rows: out };
            next += p.limit;
          }
        },
      };
    };

    const openWorklist = async () => {
      const locations = capture<WorklistLocation>(
        (u) => u.includes("/rest/v1/locations?") && u.includes("monthly_service_client=eq.true"),
      );
      const subs = capture<{ customer_id: string; property_id: string | null }>(
        (u) => u.includes("/rest/v1/customer_subscriptions?") && u.includes("status=eq.active"),
      );
      const autopay = capture<{ customer_id: string }>(
        (u) => u.includes("/rest/v1/customer_payment_methods?") && u.includes("autopay_enabled=eq.true"),
      );
      const billed = capture<{ customer_id: string }>(
        (u) => u.includes("/rest/v1/invoices?") && u.includes("select=customer_id,status,created_at"),
      );
      await page.goto("/invoices");
      await page.getByRole("button", { name: /^Uninvoiced/ }).click();
      const all = [locations, subs, autopay, billed];
      await expect
        .poll(() => all.every((c) => c.result().complete), {
          timeout: 90_000,
          message: "the worklist's four reads never all arrived",
        })
        .toBe(true);
      for (const c of all) c.detach();

      const subRows = subs.result().rows;
      const subCustomers = new Set(subRows.map((s) => s.customer_id));
      const subProperties = new Set(subRows.map((s) => s.property_id).filter(Boolean));
      const autopayCustomers = new Set(autopay.result().rows.map((m) => m.customer_id));
      const billedCustomers = new Set(billed.result().rows.map((i) => i.customer_id));
      const derived = locations
        .result()
        .rows.filter(
          (l) =>
            !(subProperties.has(l.id) || subCustomers.has(l.customer_id)) &&
            !autopayCustomers.has(l.customer_id) &&
            !billedCustomers.has(l.customer_id),
        );

      const header = page.getByText(/^\d+ Uninvoiced Monthly Pools?$/);
      await expect
        .poll(async () => Number(/^\d+/.exec(await header.innerText())?.[0] ?? NaN), {
          timeout: 30_000,
          message: "the worklist header disagrees with the rows derived from the reads it made",
        })
        .toBe(derived.length);
      if (derived.length > 0) {
        await expect(page.locator("tbody tr"), "the table and the reads disagree").toHaveCount(derived.length);
        const total = sum(derived.map((l) => Number(l.service_cost) || 0));
        await expect(page.getByText("uncollected", { exact: true }).locator("xpath=preceding-sibling::p[1]")).toHaveText(
          `$${(total / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`,
        );
      }
      return (loc: LocationRow) => page.locator("tbody tr").filter({ hasText: loc.name });
    };

    // The screen defines its list per customer: "Active monthly clients with no
    // subscription, no autopay, and no invoice sent or paid this month". Which
    // pool an invoice names, and recurring setups, are not part of that
    // definition, so they are not asserted here.

    // ── Phase 1: a part-paid invoice this month. A part-paid invoice has been
    //    both sent and paid, so listing its pool is wrong by the screen's own
    //    definition.
    const custA = await seedCustomer(page, "uninvA");
    const locA = await seedLocation(page, custA, "uninvA", 9_900);
    const billedA = await seedInvoice(page, custA.id, { description: `${runTag()} this month part-paid`, cents: 9_900, locationId: locA.id });
    await patchInvoice(page, billedA.id, { status: "partial", amount_paid: 4_000 });
    let rowFor = await openWorklist();
    expect
      .soft(await rowFor(locA).count(), "a pool with a part-paid invoice this month is still offered for invoicing")
      .toBe(0);
    await purgeCustomer(page, custA.id);

    // ── Phase 2: a sent invoice this month.
    const custC = await seedCustomer(page, "uninvC");
    const c1 = await seedLocation(page, custC, "uninvC1", 7_700);
    const billedPool = await seedInvoice(page, custC.id, {
      description: `${runTag()} pool one`,
      cents: 7_700,
      locationId: c1.id,
    });
    await patchInvoice(page, billedPool.id, { status: "sent" });
    rowFor = await openWorklist();
    await expect(rowFor(c1), "the billed pool is still on the worklist").toHaveCount(0);
    await purgeCustomer(page, custC.id);

    // ── Phase 3: Create Invoice from a genuinely uninvoiced pool.
    const custD = await seedCustomer(page, "uninvD");
    const d1 = await seedLocation(page, custD, "uninvD", 5_500);
    rowFor = await openWorklist();
    await expect(rowFor(d1)).toHaveCount(1);
    await rowFor(d1).getByRole("button", { name: "Create Invoice" }).click();
    await page.waitForURL(/\/invoices\/new\?/);
    const url = new URL(page.url());
    expect(url.searchParams.get("customer")).toBe(custD.id);
    expect(url.searchParams.get("location")).toBe(d1.id);
    expect(Number(url.searchParams.get("amount"))).toBe(Number(d1.service_cost));
    await expect(vis(page.getByRole("button", { name: custD.name })).first()).toBeVisible({ timeout: 45_000 });
    await expect(vis(page.locator("label").filter({ hasText: /^Name$/ }))).toHaveCount(1);
    await expect(lineField(page, "Name")).toHaveValue("Monthly Pool Service");
    await expect.poll(async () => Number(await lineField(page, "Unit price").inputValue())).toBe(Number(d1.service_cost) / 100);
    await expect(vis(page.getByRole("button", { name: "1 selected" }))).toBeVisible({ timeout: 20_000 });
  });

  test("the invoice form's New client dialog creates the client and its property and selects them", async ({
    signedIn: page,
  }) => {
    test.setTimeout(150_000);
    await restSelect(page, "customers?select=id&limit=1");
    const first = uniq("newclient");
    const name = `${first} Newclient`;
    const email = `${first.toLowerCase()}@example.test`;
    onCleanup(page, `new client ${name}`, async (p) => {
      const made = await rows<{ id: string }>(p, `customers?select=id&email=eq.${encodeURIComponent(email)}`);
      for (const c of made) await purgeCustomer(p, c.id);
    });

    await page.goto("/invoices/new");
    await vis(page.getByRole("button", { name: "Select a client" })).first().click();
    await page.getByRole("button", { name: "Create new client" }).click();
    const dialog = page.getByRole("dialog").filter({ hasText: "New client" });
    await expect(dialog).toBeVisible();
    await dialog.getByPlaceholder("First name").fill(first);
    await dialog.getByPlaceholder("Last name").fill("Newclient");
    await dialog.getByPlaceholder("Email").fill(email);
    await dialog.getByRole("combobox").filter({ hasText: "Lead source" }).click();
    await page.getByRole("option", { name: "Referral" }).click();
    await dialog.getByPlaceholder("Service requested *").fill("Weekly pool service");
    await dialog.getByPlaceholder("Street 1 *").fill("123 E2E Way");
    await dialog.getByPlaceholder("City").fill("Tampa");
    await dialog.getByPlaceholder("State").fill("FL");
    await dialog.getByPlaceholder("ZIP code").fill("33601");

    const customerInsert = page.waitForResponse(
      (r) => r.request().method() === "POST" && /\/rest\/v1\/customers(\?|$)/.test(r.url()),
    );
    const locationInsert = page.waitForResponse(
      (r) => r.request().method() === "POST" && /\/rest\/v1\/locations(\?|$)/.test(r.url()),
    );
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    expect((await customerInsert).status()).toBe(201);
    expect((await locationInsert).status()).toBeLessThan(300);
    await expect(dialog).toBeHidden({ timeout: 20_000 });

    const [made] = await rows<CustomerRow>(page, `customers?select=id,name,email,phone&email=eq.${encodeURIComponent(email)}`);
    expect(made?.name).toBe(name);
    const props = await rows<{ address: string; city: string; state: string; zip: string }>(
      page,
      `locations?select=address,city,state,zip&customer_id=eq.${made.id}`,
    );
    expect(props).toEqual([{ address: "123 E2E Way", city: "Tampa", state: "FL", zip: "33601" }]);

    await expect(vis(page.getByRole("button", { name })).first(), "the new client was not selected").toBeVisible({
      timeout: 45_000,
    });
    await expect(vis(page.getByRole("button", { name: "Select properties" }))).toBeVisible({ timeout: 20_000 });
  });

  test("a desktop draft saves properties, terms, a catalog line, quantity, discount, tax, deposit and every note the office typed", async ({
    signedIn: page,
  }) => {
    test.fail(
      test.info().project.name === "chromium",
      "Known bug T-invoices-office-5: the invoice form never sends the Client message or the Contract / Disclaimer text, so what the office typed there is discarded",
    );
    test.setTimeout(240_000);
    const cust = await seedCustomer(page, "draft");
    const loc1 = await seedLocation(page, cust, "draft1", 12_000);
    const loc2 = await seedLocation(page, cust, "draft2", 13_000);
    const product = await seedProduct(page, "catalog", 4_000, "Clean and inspect the filter");
    const tap = await installTap(page);

    await page.goto("/invoices/new");
    const subject = `${runTag()} desktop draft`;
    await subjectInput(page).fill(subject);
    await pickDesktopClient(page, cust);

    // Two properties, the second one first: property_id is the first ticked.
    await vis(page.getByRole("button", { name: "Select properties" })).first().click();
    const props = page.getByRole("dialog");
    await props.locator("label").filter({ hasText: loc2.name }).getByRole("checkbox").click();
    await props.locator("label").filter({ hasText: loc1.name }).getByRole("checkbox").click();
    await page.keyboard.press("Escape");
    await expect(vis(page.getByRole("button", { name: "2 selected" }))).toBeVisible();

    await chooseTerms(page, "Net 15");

    // A catalogue line.
    await vis(page.getByRole("button", { name: "Add Line Item" })).first().click();
    await lineField(page, "Name").fill(product.name);
    const pick = page.getByRole("button").filter({ hasText: product.name }).first();
    await expect(pick, "the seeded catalogue item was not offered").toBeVisible({ timeout: 20_000 });
    await pick.click();
    await expect.poll(async () => Number(await lineField(page, "Unit price").inputValue())).toBe(40);
    // Whole units: every create form (invoice, quote, job) takes integer
    // quantities by design, so a fractional quantity is not asserted.
    const qty = lineField(page, "Quantity");
    await qty.fill("3");
    await qty.blur();

    // Discount $10, tax 7%, deposit $20.
    await vis(page.getByRole("button", { name: "Add Discount" })).click();
    await totalsInput(page, "Discount").fill("10");
    await totalsInput(page, "Discount").blur();
    await vis(page.getByRole("button", { name: "Add Tax" })).click();
    await totalsInput(page, "Tax").fill("7");
    await vis(page.getByRole("button", { name: "Add Deposit" })).click();
    await totalsInput(page, "Deposits").fill("20");
    await totalsInput(page, "Deposits").blur();

    const message = `${runTag()} client message`;
    const contract = `${runTag()} contract terms`;
    const internal = `${runTag()} internal note`;
    await vis(page.getByPlaceholder("Add a message for the client...")).fill(message);
    await vis(page.getByRole("heading", { name: "Contract / Disclaimer" }))
      .first()
      .locator("xpath=following-sibling::textarea[1]")
      .fill(contract);
    await vis(page.getByPlaceholder("Note details")).fill(internal);

    const createRes = functionResponse(page, "manage-invoices", "create");
    await vis(page.getByRole("button", { name: "Save Invoice" })).click();
    const res = await createRes;
    expect(res.status(), await res.text()).toBe(200);
    const created = ((await res.json()) as { invoice: InvoiceRow }).invoice;
    const call = tap.last("manage-invoices", "create");
    expect(call?.fulfilled, "a draft save must reach the real function").toBe(false);
    const body = call?.body ?? {};
    expect(body).toMatchObject({
      action: "create",
      draft_only: true,
      customer_id: cust.id,
      location_id: loc2.id,
      due_date: localDate(15),
      description: subject,
      // Each box to its own column: the Client message is the customer's
      // notes, Internal notes the office's, the contract the invoice's own.
      notes: message,
      internal_notes: internal,
      contract_text: contract,
    });

    const lines = body.line_items as SentLine[];
    expect(lines[0].description).toBe(`${product.name} — ${product.description}`);
    expect(lines[0].unit_amount).toBe(4_000);
    expect(lines[0].quantity, "the typed quantity").toBe(3);
    const subtotalCents = 3 * 4_000;
    const taxCents = Math.round(((subtotalCents - 1_000) * 7) / 100);
    expect(lines.slice(1)).toEqual([
      { description: "Discount", quantity: 1, unit_amount: -1_000 },
      { description: "Tax (7%)", quantity: 1, unit_amount: taxCents },
      { description: "Less: Deposit", quantity: 1, unit_amount: -2_000 },
    ]);
    const wire = JSON.stringify(body);
    expect.soft(wire.includes(message), "the Client message never left the browser").toBe(true);
    expect.soft(wire.includes(contract), "the Contract / Disclaimer text never left the browser").toBe(true);

    await page.waitForURL(/\/invoices(\?|$)/, { timeout: 30_000 });
    const row = await readInvoice(page, created.id);
    expect(row).toMatchObject({
      status: "draft",
      customer_id: cust.id,
      notes: message,
      property_id: loc2.id,
      due_date: localDate(15),
      stripe_invoice_id: null,
    });
    // Read on their own: INVOICE_COLUMNS is shared by tests that must keep
    // working before the migration that adds these two columns.
    const [privateCols] = await rows<{ internal_notes: string | null; contract_text: string | null }>(
      page,
      `invoices?select=internal_notes,contract_text&id=eq.${created.id}`,
    );
    expect(privateCols).toEqual({ internal_notes: internal, contract_text: contract });
    expect(row?.invoice_number, "no invoice number was assigned").toBeTruthy();
    const dbLines = await readLines(page, created.id);
    expect(dbLines.map((l) => l.description).sort()).toEqual(lines.map((l) => l.description).sort());
    expect(sum(dbLines.map((l) => l.amount))).toBe(row?.amount_due);
    const links = await rows<{ property_id: string }>(page, `invoice_locations?select=property_id&invoice_id=eq.${created.id}`);
    expect(links.map((l) => l.property_id).sort()).toEqual([loc1.id, loc2.id].sort());

    // Upon receipt clears the due date, through edit.
    await page.goto(`/invoices/new?edit=${created.id}`);
    await expect(subjectInput(page)).toHaveValue(subject, { timeout: 30_000 });
    await chooseTerms(page, "Due upon receipt");
    const updateRes = functionResponse(page, "manage-invoices", "update");
    await vis(page.getByRole("button", { name: "Save Invoice" })).click();
    expect((await updateRes).status()).toBe(200);
    expect(tap.last("manage-invoices", "update")?.body.due_date).toBeNull();
    await expect.poll(async () => (await readInvoice(page, created.id))?.due_date).toBeNull();
  });

  test("impossible totals are refused in words: a negative quantity, and a discount larger than the subtotal", async ({
    signedIn: page,
  }) => {
    test.setTimeout(180_000);
    const cust = await seedCustomer(page, "neg");
    await installTap(page);
    await page.goto("/invoices/new");
    await subjectInput(page).fill(`${runTag()} impossible totals`);
    await pickDesktopClient(page, cust);
    await addCustomLine(page, `${runTag()} Custom work`, "10");

    const invariant = async (what: string) => {
      for (const inv of await invoicesOf(page, cust.id)) {
        const lines = await readLines(page, inv.id);
        expect.soft(lines.length, `${what}: invoice #${inv.invoice_number} was saved with no lines`).toBeGreaterThan(0);
        expect.soft(inv.amount_due, `${what}: a negative invoice total was saved`).toBeGreaterThanOrEqual(0);
        expect.soft(sum(lines.map((l) => l.amount)), `${what}: lines do not add up to the total`).toBe(inv.amount_due);
      }
    };

    // ── Negative quantity.
    const qty = lineField(page, "Quantity");
    await qty.fill("-2");
    await qty.blur();
    const first = functionResponse(page, "manage-invoices", "create", 20_000).catch(() => null);
    await vis(page.getByRole("button", { name: "Save Invoice" })).click();
    await first;
    const firstToasts = await toastTexts(page);
    expect
      .soft(firstToasts.filter((t) => RAW_DB_ERROR.test(t)), "a negative quantity reached the office as a raw database error")
      .toEqual([]);
    await invariant("negative quantity");

    // ── Discount above the subtotal: the screen stops at $0.00.
    await page.goto("/invoices/new");
    await subjectInput(page).fill(`${runTag()} over-discounted`);
    await pickDesktopClient(page, cust);
    await addCustomLine(page, `${runTag()} Small job`, "10");
    await vis(page.getByRole("button", { name: "Add Discount" })).click();
    await totalsInput(page, "Discount").fill("80");
    await totalsInput(page, "Discount").blur();
    await expect(
      vis(page.locator("span").filter({ hasText: /^Total$/ })).first().locator("xpath=following-sibling::span[1]"),
    ).toHaveText("$0.00");
    const second = functionResponse(page, "manage-invoices", "create", 20_000).catch(() => null);
    await vis(page.getByRole("button", { name: "Save Invoice" })).click();
    await second;
    const secondToasts = await toastTexts(page);
    expect
      .soft(
        secondToasts.filter((t) => RAW_DB_ERROR.test(t)),
        "a $80 discount on a $10 invoice showed $0.00 and then failed with a raw database error",
      )
      .toEqual([]);
    await invariant("discount above subtotal");
  });

  test("editing round-trips discount and tax, a refused edit leaves the invoice untouched, and a failed save opens no send dialog", async ({
    signedIn: page,
  }) => {
    test.fail(
      test.info().project.name === "chromium",
      "Known bug T-invoices-office-6: a refused edit still rewrites a sent invoice's header, two email dialogs stack, and the dialog opens after a failed save",
    );
    test.setTimeout(300_000);
    const cust = await seedCustomer(page, "edit");
    const tap = await installTap(page);

    // ── A draft saved the way the form saves discount and tax.
    const base = `${runTag()} Service`;
    const draft = await seedInvoice(page, cust.id, {
      description: `${runTag()} edit draft`,
      dueDate: localDate(15),
      lines: [
        { description: base, quantity: 1, unit_amount: 10_000 },
        { description: "Discount", quantity: 1, unit_amount: -1_000 },
        { description: "Tax (7%)", quantity: 1, unit_amount: 630 },
      ],
    });
    await page.goto(`/invoices/new?edit=${draft.id}`);
    await expect(subjectInput(page)).toHaveValue(draft.description ?? "", { timeout: 30_000 });
    const nameLabels = vis(page.locator("label").filter({ hasText: /^Name$/ }));
    await expect(nameLabels.first()).toBeVisible();
    const names: string[] = [];
    for (let i = 0; i < (await nameLabels.count()); i++) names.push(await lineField(page, "Name", i).inputValue());
    expect.soft(names, "the saved tax came back as an ordinary line item").not.toContain("Tax (7%)");
    expect.soft(names, "the saved discount came back as an ordinary line item").not.toContain("Discount");
    expect
      .soft(await vis(page.getByRole("button", { name: "Add Tax" })).count(), "the tax control is off on a taxed invoice")
      .toBe(0);

    if ((await vis(page.getByRole("button", { name: "Add Tax" })).count()) > 0) {
      await vis(page.getByRole("button", { name: "Add Tax" })).click();
    }
    await totalsInput(page, "Tax").fill("7");
    const updated = functionResponse(page, "manage-invoices", "update");
    await vis(page.getByRole("button", { name: "Save Invoice" })).click();
    expect((await updated).status()).toBe(200);
    const sentLines = (tap.last("manage-invoices", "update")?.body.line_items ?? []) as SentLine[];
    const taxLines = sentLines.filter((l) => /^Tax\b/.test(l.description));
    expect.soft(taxLines.length, `re-adding 7% tax on a reopened invoice: ${JSON.stringify(sentLines)}`).toBe(1);
    expect.soft(taxLines.map((l) => l.unit_amount), "7% was charged on a subtotal that already held the old tax").toEqual([630]);
    expect.soft(sum(sentLines.map((l) => l.quantity * l.unit_amount)), "the edited invoice total").toBe(9_630);
    await expect.poll(async () => (await readInvoice(page, draft.id))?.amount_due).toBe(
      sum(sentLines.map((l) => l.quantity * l.unit_amount)),
    );

    // ── A sent invoice: the refused edit must not half-save the header.
    const sentDescription = `${runTag()} sent original`;
    const sentNotes = `${runTag()} original notes`;
    // The Internal notes box edited below writes internal_notes (IP-14), so
    // that is the column a refused edit must leave alone.
    let sent = await seedInvoice(page, cust.id, { description: sentDescription, internalNotes: sentNotes, cents: 5_000 });
    sent = await patchInvoice(page, sent.id, { status: "sent" });
    await page.goto(`/invoices/new?edit=${sent.id}`);
    await expect(subjectInput(page)).toHaveValue(sentDescription, { timeout: 30_000 });
    await subjectInput(page).fill(`${runTag()} sent changed`);
    await vis(page.getByPlaceholder("Note details")).fill(`${runTag()} changed notes`);
    await chooseTerms(page, "Net 30");
    const refused = functionResponse(page, "manage-invoices", "update");
    await vis(page.getByRole("button", { name: "Save Invoice" })).click();
    const refusal = await refused;
    expect(refusal.status()).toBe(400);
    expect(await refusal.text()).toMatch(/can no longer be edited/);
    const after = await readInvoice(page, sent.id);
    expect(after?.status).toBe("sent");
    expect(after?.amount_due).toBe(5_000);
    expect.soft(after?.description, "a refused edit still rewrote the subject").toBe(sentDescription);
    // Soft, and read on its own, so the checks below still run on a database
    // without the column yet.
    const [afterPrivate] = await rows<{ internal_notes: string | null }>(
      page,
      `invoices?select=internal_notes&id=eq.${sent.id}`,
    ).catch(() => [] as Array<{ internal_notes: string | null }>);
    expect.soft(afterPrivate?.internal_notes, "a refused edit still rewrote the internal notes").toBe(sentNotes);
    expect.soft(after?.due_date ?? null, "a refused edit still set a due date").toBeNull();

    // ── Save and Send as Email after a save that worked: one dialog, not two.
    const toEmail = await seedInvoice(page, cust.id, { description: `${runTag()} email after save`, cents: 4_500 });
    await page.goto(`/invoices/new?edit=${toEmail.id}`);
    await expect(subjectInput(page)).toHaveValue(toEmail.description ?? "", { timeout: 30_000 });
    await vis(page.getByRole("button", { name: "More save options" })).click();
    const saved = functionResponse(page, "manage-invoices", "update");
    await page.getByRole("menuitem", { name: "Save and Send as Email" }).click();
    expect((await saved).status()).toBe(200);
    const emailDialogs = vis(domDialogs(page, /Email invoice #/));
    await expect(emailDialogs.first()).toBeVisible({ timeout: 15_000 });
    expect.soft(await emailDialogs.count(), "the edit screen stacked two email dialogs").toBe(1);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");

    // ── The same with the update failing: no send dialog may open.
    const failing = await seedInvoice(page, cust.id, { description: `${runTag()} failing update`, cents: 4_000 });
    tap.options.failUpdate = true;
    try {
      await page.goto(`/invoices/new?edit=${failing.id}`);
      await expect(subjectInput(page)).toHaveValue(failing.description ?? "", { timeout: 30_000 });
      await vis(page.getByRole("button", { name: "More save options" })).click();
      const failed = functionResponse(page, "manage-invoices", "update");
      await page.getByRole("menuitem", { name: "Save and Send as Email" }).click();
      expect((await failed).status()).toBe(500);
      await toastTexts(page);
      // The dialog would open in the same tick the failed save resolves; give
      // React a moment so an absence here is not just "not rendered yet".
      await page.waitForTimeout(1_500);
      await expect
        .soft(vis(domDialogs(page, /Email invoice #/)), "the email dialog opened after the save failed")
        .toHaveCount(0);
    } finally {
      tap.options.failUpdate = false;
    }
    expect(tap.calls.some((c) => c.action === "send_portal_email"), "nothing was sent").toBe(false);
  });

  test("internal notes stay off paper and out of the client preview, the print has no app chrome, and balances include part-refunded invoices", async ({
    signedIn: page,
  }) => {
    test.fail(
      test.info().project.name === "chromium",
      "Known bug T-invoices-office-7: notes the form calls internal print on the invoice and show in View as Client, the print carries the page's action buttons, and the account balance leaves out partially refunded invoices",
    );
    test.setTimeout(240_000);
    const cust = await seedCustomer(page, "print");
    const note = `${runTag()} E2E-INTERNAL do not show the client`;
    // The customer's message prints on purpose; the office's note must not.
    const message = `${runTag()} E2E-MESSAGE thank you for your business`;
    let inv = await seedInvoice(page, cust.id, {
      description: `${runTag()} printable`,
      cents: 10_000,
      notes: message,
      internalNotes: note,
    });
    inv = await patchInvoice(page, inv.id, { status: "sent" });
    const other = await seedInvoice(page, cust.id, { description: `${runTag()} other open`, cents: 4_000 });
    await patchInvoice(page, other.id, { status: "sent" });
    const partRefunded = await seedInvoice(page, cust.id, { description: `${runTag()} part refunded`, cents: 5_000 });
    await patchInvoice(page, partRefunded.id, { status: "partially_refunded", amount_paid: 2_000 });
    const [doc] = await rows<{ invoice_show_account_balance: boolean | null }>(
      page,
      "document_settings?select=invoice_show_account_balance",
    );

    await page.addInitScript(() => {
      const w = window as unknown as { __e2ePrints: number };
      w.__e2ePrints = 0;
      window.print = () => {
        w.__e2ePrints += 1;
      };
    });
    const downloads: string[] = [];
    page.on("download", (d) => downloads.push(d.suggestedFilename()));
    await installTap(page);

    await page.goto(`/invoices/${inv.id}`);
    await waitForInvoicePage(page, inv);
    await expect(vis(page.getByText(inv.description ?? "", { exact: true })).first()).toBeVisible();
    await expect(vis(page.getByText("$100.00")).first()).toBeVisible();
    await expect(vis(page.getByText(note)), "control: the office sees its own note on screen").toBeVisible();

    if (doc?.invoice_show_account_balance) {
      const balance = vis(page.getByText(/^Outstanding balance on other invoices:/)).first();
      await expect(balance).toBeVisible({ timeout: 20_000 });
      expect
        .soft(await balance.innerText(), "the account balance leaves out a partially refunded invoice's $30.00")
        .toContain("$70.00");
    } else {
      test.info().annotations.push({
        type: "not asserted",
        description: "account balance block is switched off in this tenant's document settings",
      });
    }

    // ── What the printer gets.
    for (const name of ["Collect Payment", "Edit", "More Actions"]) {
      await expect(vis(page.getByRole("button", { name, exact: true })), `control: ${name} is on screen`).toHaveCount(1);
    }
    await page.emulateMedia({ media: "print" });
    expect(await vis(page.getByText(message)).count(), "control: the customer's message does not print").toBeGreaterThan(0);
    expect.soft(await vis(page.getByText(note)).count(), "the internal note prints on the customer's invoice").toBe(0);
    for (const name of ["Collect Payment", "Edit", "More Actions"]) {
      expect.soft(await vis(page.getByRole("button", { name, exact: true })).count(), `the ${name} button prints`).toBe(0);
    }
    await page.emulateMedia({ media: "screen" });

    // ── Print and Download PDF both just print; nothing is generated.
    await openMoreActions(page);
    await page.getByRole("menuitem", { name: "Print" }).click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __e2ePrints: number }).__e2ePrints)).toBe(1);
    await openMoreActions(page);
    await page.getByRole("menuitem", { name: "Download PDF" }).click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __e2ePrints: number }).__e2ePrints)).toBe(2);
    expect(downloads).toEqual([]);

    // ── View as Client.
    await openMoreActions(page);
    await page.getByRole("menuitem", { name: "View as Client" }).click();
    const preview = page.getByRole("dialog").filter({ hasText: "Client Preview" });
    await expect(preview).toBeVisible();
    await expect(preview).toContainText(inv.description ?? "");
    await expect(preview, "control: View as Client leaves out the customer's message").toContainText(message);
    expect.soft(await preview.getByText(note).count(), "View as Client shows the internal note to the customer").toBe(0);
    await page.keyboard.press("Escape");

    // ── Preview on the create form writes nothing.
    const writes: string[] = [];
    page.on("request", (r) => {
      if (
        ["POST", "PATCH", "PUT", "DELETE"].includes(r.method()) &&
        /\/(rest|functions)\/v1\/(invoices|invoice_line_items|invoice_locations|manage-invoices)(\?|$|\/)/.test(r.url())
      ) {
        writes.push(`${r.method()} ${r.url()}`);
      }
    });
    await page.goto("/invoices/new");
    const previewSubject = `${runTag()} preview only`;
    await subjectInput(page).fill(previewSubject);
    await addCustomLine(page, `${runTag()} Preview line`, "25");
    await vis(page.getByRole("button", { name: "Preview", exact: true })).click();
    const formPreview = page.getByRole("dialog").filter({ hasText: "Client Preview" });
    await expect(formPreview).toContainText(previewSubject);
    await expect(formPreview).toContainText("$25.00");
    await page.keyboard.press("Escape");
    await expect(formPreview).toBeHidden();
    await settle(page, 3_000);
    expect(writes, "opening the client preview wrote to the database").toEqual([]);
    expect(
      await rows<{ id: string }>(page, `invoices?select=id&description=eq.${encodeURIComponent(previewSubject)}`),
    ).toEqual([]);
  });

  test("invoice page: Email posts the composed message, Mark as Sent sends nothing, Write Off needs a reason and is refused on a draft, Void confirms", async ({
    signedIn: page,
  }) => {
    test.fail(
      test.info().project.name === "chromium",
      "Known bug T-invoices-office-8: write_off accepts a draft that was never issued and books it as bad debt",
    );
    test.setTimeout(300_000);
    const cust = await seedCustomer(page, "actions");
    const paid = await seedInvoice(page, cust.id, { description: `${runTag()} paid`, cents: 7_500 });
    await recordCheck(page, paid.id, 7_500);
    const draft = await seedInvoice(page, cust.id, { description: `${runTag()} mark sent`, cents: 8_500 });
    const draftForWriteOff = await seedInvoice(page, cust.id, { description: `${runTag()} draft write-off`, cents: 8_600 });
    let sent = await seedInvoice(page, cust.id, { description: `${runTag()} write off`, cents: 9_500 });
    sent = await patchInvoice(page, sent.id, { status: "sent" });
    let toVoid = await seedInvoice(page, cust.id, { description: `${runTag()} void`, cents: 6_500 });
    toVoid = await patchInvoice(page, toVoid.id, { status: "sent" });
    const tap = await installTap(page);

    // ── Email, on a paid invoice, with a composed subject and message.
    await page.goto(`/invoices/${paid.id}`);
    await waitForInvoicePage(page, paid);
    await openMoreActions(page);
    await page.getByRole("menuitem", { name: "Email", exact: true }).click();
    const email = page.getByRole("dialog").filter({ hasText: `Email invoice #${paid.invoice_number}` });
    await expect(email).toBeVisible();
    await expect(email.getByText(cust.email ?? "")).toBeVisible();
    const subject = `${runTag()} receipt subject`;
    const message = `${runTag()} thank you for paying`;
    await email.getByLabel("Subject").fill(subject);
    await email.locator("textarea").fill(message);
    const emailed = functionResponse(page, "manage-invoices", "send_portal_email");
    await email.getByRole("button", { name: "Send Email" }).click();
    expect((await emailed).status()).toBe(200);
    const emailCall = tap.last("manage-invoices", "send_portal_email");
    expect(emailCall?.fulfilled, "send_portal_email must never reach the real function here").toBe(true);
    expect(emailCall?.body).toEqual({
      action: "send_portal_email",
      invoice_id: paid.id,
      custom_subject: subject,
      custom_message: message,
    });
    await expect(email).toBeHidden();

    // ── Mark as: Sent — a real finalize with no Stripe invoice.
    await page.goto(`/invoices/${draft.id}`);
    await waitForInvoicePage(page, draft);
    await openMoreActions(page);
    await expect(page.getByRole("menuitem", { name: /Write Off/ }), "Write Off is offered on a draft").toHaveCount(0);
    const beforeMark = tap.calls.length;
    const finalized = functionResponse(page, "manage-invoices", "finalize");
    await page.getByRole("menuitem", { name: "Sent", exact: true }).click();
    expect((await finalized).status()).toBe(200);
    expect(tap.last("manage-invoices", "finalize")?.body).toEqual({ action: "finalize", invoice_id: draft.id });
    await expect(page.getByRole("status").filter({ hasText: "No email was sent" }).first()).toBeVisible();
    await expect.poll(async () => (await readInvoice(page, draft.id))?.status).toBe("sent");
    expect(tap.deliveriesSince(beforeMark), "Mark as Sent contacted the customer").toEqual([]);

    // ── Write off on a draft, at the server the UI calls.
    const noReason = await invokeFunction(page, "manage-invoices", {
      action: "write_off",
      invoice_id: draftForWriteOff.id,
    });
    expect(noReason.status, "a write-off with no reason was accepted").toBeGreaterThanOrEqual(400);
    const onDraft = await invokeFunction(page, "manage-invoices", {
      action: "write_off",
      invoice_id: draftForWriteOff.id,
      reason: `${runTag()} draft write-off`,
    });
    expect.soft(onDraft.status, `a DRAFT was written off as bad debt: ${onDraft.body.slice(0, 200)}`).toBeGreaterThanOrEqual(400);
    expect.soft((await readInvoice(page, draftForWriteOff.id))?.status, "a draft became bad debt").toBe("draft");

    // ── Write off a sent invoice from the page.
    await page.goto(`/invoices/${sent.id}`);
    await waitForInvoicePage(page, sent);
    await openMoreActions(page);
    await page.getByRole("menuitem", { name: "Write Off as Bad Debt" }).click();
    const writeOff = page.getByRole("alertdialog");
    await expect(writeOff).toContainText("Write off $95.00 as bad debt?");
    const confirmWriteOff = writeOff.getByRole("button", { name: "Write Off", exact: true });
    await expect(confirmWriteOff, "a write-off could be confirmed without a reason").toBeDisabled();
    const reason = `${runTag()} unreachable after six attempts`;
    await writeOff.getByLabel("Reason").fill(reason);
    await expect(confirmWriteOff).toBeEnabled();
    const writtenOff = functionResponse(page, "manage-invoices", "write_off");
    await confirmWriteOff.click();
    expect((await writtenOff).status()).toBe(200);
    expect(tap.last("manage-invoices", "write_off")?.body).toEqual({ action: "write_off", invoice_id: sent.id, reason });
    await expect(page.getByRole("status").filter({ hasText: "Written off as bad debt" }).first()).toBeVisible();
    await expect.poll(async () => (await readInvoice(page, sent.id))?.status).toBe("bad_debt");
    const wo = await readInvoice(page, sent.id);
    expect(wo?.write_off_reason).toBe(reason);
    expect(wo?.written_off_at).not.toBeNull();
    expect(wo?.amount_paid).toBe(0);

    // ── Void from the page, after confirming.
    await page.goto(`/invoices/${toVoid.id}`);
    await waitForInvoicePage(page, toVoid);
    await openMoreActions(page);
    await page.getByRole("menuitem", { name: "Void Invoice" }).click();
    const confirmVoid = page.getByRole("alertdialog");
    await expect(confirmVoid).toContainText("Void this invoice?");
    expect((await readInvoice(page, toVoid.id))?.status).toBe("sent");
    const voided = functionResponse(page, "manage-invoices", "void");
    await confirmVoid.getByRole("button", { name: "Void Invoice" }).click();
    expect((await voided).status()).toBe(200);
    await expect.poll(async () => (await readInvoice(page, toVoid.id))?.status).toBe("void");
  });

  test("create-and-send: Save and Send as Email goes through Stripe stubs only, Save and Send as Text opens the text dialog, Save again makes no second invoice, and a tablet gets the phone form", async ({
    signedIn: page,
  }) => {
    test.setTimeout(240_000);
    const cust = await seedCustomer(page, "text", true);
    const tap = await installTap(page);

    // ── Save and Send as Email on a NEW invoice: a sending create, then finalize.
    await page.goto("/invoices/new");
    await subjectInput(page).fill(`${runTag()} send by email`);
    await pickDesktopClient(page, cust);
    await addCustomLine(page, `${runTag()} Email line`, "35");
    await vis(page.getByRole("button", { name: "More save options" })).click();
    const sendingCreate = functionResponse(page, "manage-invoices", "create");
    const sendingFinalize = functionResponse(page, "manage-invoices", "finalize");
    await page.getByRole("menuitem", { name: "Save and Send as Email" }).click();
    expect((await sendingCreate).status()).toBe(200);
    expect((await sendingFinalize).status()).toBe(200);
    const createCall = tap.last("manage-invoices", "create");
    expect(createCall?.fulfilled, "a sending create reached the real function").toBe(true);
    expect(createCall?.body).toMatchObject({ action: "create", draft_only: false, customer_id: cust.id });
    expect(createCall?.body.line_items).toEqual([{ description: `${runTag()} Email line`, quantity: 1, unit_amount: 3_500 }]);
    const fakeId = (createCall?.response?.invoice as Json | undefined)?.id;
    expect(tap.last("manage-invoices", "finalize")).toMatchObject({
      fulfilled: true,
      body: { action: "finalize", invoice_id: fakeId },
    });
    await expect(page.getByRole("status").filter({ hasText: "Invoice created and sent" }).first()).toBeVisible();
    await page.waitForURL(/\/invoices(\?|$)/, { timeout: 30_000 });
    expect(await invoicesOf(page, cust.id), "a stubbed send left an invoice behind").toEqual([]);

    // ── Save and Send as Text on a NEW invoice.
    await page.goto("/invoices/new");
    await subjectInput(page).fill(`${runTag()} send by text`);
    await pickDesktopClient(page, cust);
    await addCustomLine(page, `${runTag()} Text line`, "30");
    // A line typed with a generated label cannot be read back into the tax
    // control, so the invoice this saves reopens with its Tax lines as ordinary
    // lines. The form it stays on must then drop the session's tax control, or
    // the next Save charges tax a second time.
    await addCustomLine(page, "Tax (7%)", "1");
    await vis(page.getByRole("button", { name: "Add Tax" })).click();
    await totalsInput(page, "Tax").fill("7");
    await totalsInput(page, "Tax").blur();
    await vis(page.getByRole("button", { name: "More save options" })).click();
    const textCreate = functionResponse(page, "manage-invoices", "create");
    await page.getByRole("menuitem", { name: "Save and Send as Text" }).click();
    const textCreated = await textCreate;
    expect(textCreated.status()).toBe(200);
    const createdId = ((await textCreated.json()) as { invoice?: { id?: string } }).invoice?.id;
    expect(createdId, "the text create returned no invoice").toBeTruthy();
    const textCreateCall = tap.last("manage-invoices", "create");
    expect(textCreateCall?.body.draft_only).toBe(true);
    const createdLines = textCreateCall?.body.line_items as SentLine[];
    const asMultiset = (lines: SentLine[]) => lines.map((l) => `${l.description}|${l.quantity}|${l.unit_amount}`).sort();
    expect(asMultiset(createdLines)).toEqual(
      asMultiset([
        { description: `${runTag()} Text line`, quantity: 1, unit_amount: 3_000 },
        { description: "Tax (7%)", quantity: 1, unit_amount: 100 },
        { description: "Tax (7%)", quantity: 1, unit_amount: 217 },
      ]),
    );
    await expect(page.getByRole("status").filter({ hasText: /saved as draft/i }).first()).toBeVisible();
    expect(page.url()).toContain("/invoices/new");
    const textDialog = vis(domDialogs(page, "as a text message"));
    await expect
      .soft(textDialog.first(), "Save and Send as Text saved a draft and never opened the text dialog")
      .toBeVisible({ timeout: 5_000 });
    expect(tap.calls.filter((c) => c.fn === "send-document-sms"), "a text went out without the office pressing Send").toEqual([]);
    if ((await textDialog.count()) > 0) await page.keyboard.press("Escape");
    await expect(textDialog).toHaveCount(0);

    // The form is now the saved invoice's edit screen, reloaded from what was
    // stored: three lines, and the tax control off.
    await expect
      .poll(
        async () => ({
          url: page.url().includes(`edit=${createdId}`),
          names: await vis(page.locator("label").filter({ hasText: /^Name$/ })).count(),
          addTax: await vis(page.getByRole("button", { name: "Add Tax" })).count(),
        }),
        { message: "the form never reloaded the saved invoice", timeout: 30_000 },
      )
      .toEqual({ url: true, names: 3, addTax: 1 });

    const again = page.waitForResponse(
      (r) =>
        r.url().includes("/functions/v1/manage-invoices") &&
        ["create", "update"].includes(actionOf(r.request()) ?? ""),
      { timeout: 45_000 },
    );
    await vis(page.getByRole("button", { name: "Save Invoice" })).click();
    expect(actionOf((await again).request()), "Save after Save and Send as Text made a second create").toBe("update");
    const updateCall = tap.last("manage-invoices", "update");
    expect(updateCall?.body.invoice_id).toBe(createdId);
    expect(asMultiset(updateCall?.body.line_items as SentLine[]), "the update charged different money from the create").toEqual(
      asMultiset(createdLines),
    );
    await expect.poll(async () => (await readInvoice(page, createdId as string))?.amount_due, { timeout: 30_000 }).toBe(3_317);
    await settle(page, 3_000);
    expect((await invoicesOf(page, cust.id)).length, "pressing Save after Save and Send as Text created a second invoice").toBe(1);

    // ── A 900 px tablet gets the phone form.
    await page.setViewportSize({ width: 900, height: 1000 });
    await page.goto("/invoices/new");
    await expect(vis(page.getByRole("button", { name: "Review and Send" }))).toBeVisible({ timeout: 30_000 });
    await expect(vis(page.getByRole("button", { name: "Save Invoice" }))).toHaveCount(0);
    await expect(vis(page.getByRole("button", { name: "Select Existing Client" }))).toBeVisible();
  });

  test("a sent invoice that has taken money cannot be hard-deleted", async ({ signedIn: page }) => {
    test.fail(
      test.info().project.name === "chromium",
      "Known bug T-invoices-office-10: delete refuses only Stripe-paid invoices, so a local invoice with money collected on it is hard-deleted",
    );
    test.setTimeout(120_000);
    const cust = await seedCustomer(page, "delpaid");
    let inv = await seedInvoice(page, cust.id, { description: `${runTag()} paid in part`, cents: 12_000 });
    inv = await patchInvoice(page, inv.id, { status: "sent", amount_paid: 2_000 });
    expect(inv.stripe_invoice_id).toBeNull();
    const res = await invokeFunction(page, "manage-invoices", { action: "delete", invoice_id: inv.id });
    expect.soft(res.status, `an invoice with $20.00 collected was hard-deleted: ${res.body.slice(0, 200)}`).toBeGreaterThanOrEqual(400);
    const after = await readInvoice(page, inv.id);
    expect.soft(after, "the invoice and the record of the money taken on it are gone").toBeTruthy();
    if (after) expect((await readLines(page, inv.id)).length, "the invoice survived without its lines").toBe(1);
  });

  test("inviting to monthly billing asks for one checkout link per priced property and opens a mail draft", async ({
    signedIn: page,
  }) => {
    test.setTimeout(180_000);
    const cust = await seedCustomer(page, "sub");
    const priced = await seedLocation(page, cust, "subpriced", 15_000);
    const unpriced = await seedLocation(page, cust, "subunpriced", null);
    await page.addInitScript(() => {
      const w = window as unknown as { __e2eOpened: string[] };
      w.__e2eOpened = [];
      window.open = ((url?: string | URL) => {
        w.__e2eOpened.push(String(url));
        return null;
      }) as typeof window.open;
    });
    const tap = await installTap(page);

    await page.goto("/invoices/new");
    await subjectInput(page).fill(`${runTag()} with monthly invite`);
    await pickDesktopClient(page, cust);
    await vis(page.getByRole("button", { name: "Select properties" })).first().click();
    const props = page.getByRole("dialog");
    await props.locator("label").filter({ hasText: priced.name }).getByRole("checkbox").click();
    await props.locator("label").filter({ hasText: unpriced.name }).getByRole("checkbox").click();
    await page.keyboard.press("Escape");
    await addCustomLine(page, `${runTag()} First month`, "150");

    const toggle = vis(page.getByText("Invite client to enroll in monthly subscription"))
      .first()
      .locator("xpath=ancestor::div[contains(@class,'justify-between')][1]")
      .getByRole("switch");
    await expect(toggle).toBeEnabled();
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "true");

    const created = functionResponse(page, "manage-invoices", "create");
    await vis(page.getByRole("button", { name: "Save Invoice" })).click();
    expect((await created).status()).toBe(200);
    const dialog = page.getByRole("dialog").filter({ hasText: `Email subscription link to ${cust.name}` });
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    const links = tap.calls.filter((c) => c.action === "create_subscription_link");
    expect(links.every((c) => c.fulfilled), "a subscription link reached Stripe").toBe(true);
    expect(links.map((c) => c.body)).toEqual([
      { action: "create_subscription_link", customer_id: cust.id, location_id: priced.id },
    ]);
    await expect(dialog.locator("textarea")).toHaveValue(new RegExp(escapeRe(FAKE_CHECKOUT)));

    await dialog.getByRole("button", { name: "Send Email" }).click();
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __e2eOpened: string[] }).__e2eOpened.length))
      .toBe(1);
    const opened = await page.evaluate(() => (window as unknown as { __e2eOpened: string[] }).__e2eOpened[0]);
    expect(opened.startsWith(`mailto:${cust.email}?subject=`), opened).toBe(true);
    expect(safeDecode(opened)).toContain(FAKE_CHECKOUT);
    await page.waitForURL(/\/invoices(\?|$)/, { timeout: 30_000 });
  });
});

/* ═════════════════════════════════════════════════════════════════════════
 * PHONE — the office, or a manager, on a phone
 * ═════════════════════════════════════════════════════════════════════════ */

test.describe("invoices office: phone", () => {
  test.skip(({ isMobile }) => !isMobile, "phone layout only");

  test("recurring tab: with a setup on file there is still a way to add one, and its actions stay on screen", async ({
    signedIn: page,
  }) => {
    test.fail(
      test.info().project.name === "mobile",
      "Known bug T-invoices-office-14: on a phone, once one recurring setup exists there is no control to add another, and the table clips the row actions off the screen",
    );
    test.setTimeout(120_000);
    const cust = await seedCustomer(page, "recph");
    const description = `${runTag()} phone recurring`;
    const ins = await restWrite(page, "POST", "recurring_invoice_configs?select=id", {
      customer_id: cust.id,
      description,
      amount: 1_000,
      day_of_month: farDay(),
      active: false,
    });
    expect(ins.status, ins.text.slice(0, 200)).toBe(201);

    await page.goto("/invoices");
    await page.getByRole("button", { name: /^Recurring/ }).click();
    const row = page.locator("tbody tr").filter({ hasText: description });
    await expect(row).toBeVisible({ timeout: 30_000 });
    expect
      .soft(
        await vis(page.getByRole("button", { name: /^(New Recurring|Create Recurring)$/ })).count(),
        "once one setup exists, a phone has no control to add another",
      )
      .toBeGreaterThan(0);
    const actions = row.getByRole("button", { name: "Recurring invoice actions" });
    const box = await actions.boundingBox();
    const width = page.viewportSize()?.width ?? 412;
    expect(box, "the actions button has no box at all").not.toBeNull();
    if (box) {
      expect
        .soft(box.x + box.width, `Pause/Delete sits at x=${Math.round(box.x)} on a ${width}px screen, clipped out of reach`)
        .toBeLessThanOrEqual(width);
    }
  });

  test("list cards: Send on a draft and Void on a sent invoice work, part-paid matches its page, and no desktop-only controls show", async ({
    signedIn: page,
  }) => {
    test.setTimeout(240_000);
    const cust = await seedCustomer(page, "cards");
    const draft = await seedInvoice(page, cust.id, { description: `${runTag()} P1`, cents: 6_100 });
    let sent = await seedInvoice(page, cust.id, { description: `${runTag()} P2`, cents: 6_200 });
    sent = await patchInvoice(page, sent.id, { status: "sent" });
    let partial = await seedInvoice(page, cust.id, { description: `${runTag()} P3`, cents: 6_300 });
    partial = await patchInvoice(page, partial.id, { status: "partial", amount_paid: 1_000 });
    let bad = await seedInvoice(page, cust.id, { description: `${runTag()} P4`, cents: 6_400 });
    bad = await patchInvoice(page, bad.id, { status: "bad_debt", written_off_at: new Date().toISOString() });
    const tap = await installTap(page);

    await page.goto("/invoices");
    await searchList(page, cust.name);
    const card = (inv: InvoiceRow) =>
      vis(page.getByText(new RegExp(`^#${inv.invoice_number}(?!\\d)`)))
        .first()
        .locator("xpath=ancestor::div[contains(@class,'cursor-pointer')][1]");
    const button = (inv: InvoiceRow, name: string) => card(inv).getByRole("button", { name, exact: true });
    await expect(card(draft)).toBeVisible({ timeout: 45_000 });

    await expect(button(draft, "Mark as Sent")).toBeVisible();
    await expect(button(draft, "Void")).toHaveCount(0);
    await expect(button(sent, "Void")).toBeVisible();
    await expect(button(sent, "Mark as Sent")).toHaveCount(0);
    await expect(button(bad, "Mark as Sent")).toHaveCount(0);
    await expect(button(bad, "Void")).toHaveCount(0);
    await expect(button(partial, "Mark as Sent")).toHaveCount(0);
    expect
      .soft(await button(partial, "Void").count(), "a part-paid card offers no Void although its invoice page does")
      .toBe(1);

    await expect(vis(page.getByRole("button", { name: "New Invoice" }))).toHaveCount(0);
    await expect(vis(page.getByRole("button", { name: "More Actions" }))).toHaveCount(0);
    await expect(vis(page.getByRole("checkbox"))).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Create new" }), "the phone's only way to start an invoice").toBeVisible();

    // ── Send from a card.
    const before = tap.calls.length;
    const finalized = functionResponse(page, "manage-invoices", "finalize");
    await button(draft, "Mark as Sent").click();
    expect((await finalized).status()).toBe(200);
    expect(tap.last("manage-invoices", "finalize")?.body).toEqual({ action: "finalize", invoice_id: draft.id });
    await expect.poll(async () => (await readInvoice(page, draft.id))?.status).toBe("sent");
    const texts = await toastTexts(page);
    expect
      .soft(texts.some((t) => /^Invoice sent\b/.test(t)), `the card says "Invoice sent" although nothing was sent: ${JSON.stringify(texts)}`)
      .toBe(false);
    expect(tap.deliveriesSince(before)).toEqual([]);

    // ── Void from a card.
    await button(sent, "Void").click();
    const confirm = page.getByRole("alertdialog");
    await expect(confirm).toContainText("Void this invoice?");
    const voided = functionResponse(page, "manage-invoices", "void");
    await confirm.getByRole("button", { name: "Void Invoice" }).click();
    expect((await voided).status()).toBe(200);
    await expect.poll(async () => (await readInvoice(page, sent.id))?.status).toBe("void");
  });

  test("invoice page: Send Invoice texts the customer and the page moves on, and Sync Status does not claim a sync that did nothing", async ({
    signedIn: page,
  }) => {
    test.fail(
      test.info().project.name === "mobile",
      "Known bug T-invoices-office-16: after texting a draft the invoice page still reads Draft and offers Send Invoice again, and Sync Status toasts 'Status synced' for an invoice with nothing to sync",
    );
    test.setTimeout(180_000);
    const cust = await seedCustomer(page, "phonesms", true);
    const draft = await seedInvoice(page, cust.id, { description: `${runTag()} text me`, cents: 4_200 });
    let sent = await seedInvoice(page, cust.id, { description: `${runTag()} sync me`, cents: 4_300 });
    sent = await patchInvoice(page, sent.id, { status: "sent" });
    // The real send-document-sms moves a draft to sent after texting; the stub
    // does the same so the screen has something to catch up with.
    const tap = await installTap(page, {
      onSms: async (body) => {
        if (typeof body.doc_id !== "string" || !UUID_RE.test(body.doc_id)) return;
        await restWrite(page, "PATCH", `invoices?id=eq.${body.doc_id}&status=eq.draft`, {
          status: "sent",
          issued_at: new Date().toISOString(),
        });
      },
    });

    await page.goto(`/invoices/${draft.id}`);
    await waitForInvoicePage(page, draft);
    const primary = vis(page.getByRole("button", { name: "Send Invoice", exact: true }));
    await expect(primary).toBeVisible();
    await primary.click();
    const sms = page.getByRole("dialog").filter({ hasText: "as a text message" });
    await expect(sms, "a draft's primary Send Invoice did not open the text dialog").toBeVisible();
    await expect(sms).toContainText(cust.phone ?? "");
    const texted = functionResponse(page, "send-document-sms", null);
    await sms.getByRole("button", { name: "Send", exact: true }).click();
    expect((await texted).status()).toBe(200);
    const smsBody = tap.last("send-document-sms", null)?.body;
    expect(smsBody).toMatchObject({ doc_type: "invoice", doc_id: draft.id, phone: cust.phone });
    expect(String(smsBody?.message ?? "")).toContain("$42.00");
    await expect(sms).toBeHidden();
    await expect.poll(async () => (await readInvoice(page, draft.id))?.status).toBe("sent");
    await expect
      .soft(primary, "after texting, the page still reads Draft and still offers Send Invoice, inviting a second text")
      .toHaveCount(0, { timeout: 10_000 });

    // ── Sync Status on an invoice with no payment provider.
    await page.goto(`/invoices/${sent.id}`);
    await waitForInvoicePage(page, sent);
    const before = await readInvoice(page, sent.id);
    const synced = functionResponse(page, "manage-invoices", "sync");
    await vis(page.getByRole("button", { name: "Sync Status" })).click();
    const syncRes = await synced;
    expect(syncRes.status()).toBe(200);
    expect(tap.last("manage-invoices", "sync")?.fulfilled, "sync on a local invoice must be the real call").toBe(false);
    const texts = await toastTexts(page);
    expect
      .soft(texts.some((t) => /Status synced/.test(t)), `"Status synced" for an invoice with nothing to sync: ${JSON.stringify(texts)}`)
      .toBe(false);
    const after = await readInvoice(page, sent.id);
    expect({ status: after?.status, due: after?.amount_due, paid: after?.amount_paid }).toEqual({
      status: before?.status,
      due: before?.amount_due,
      paid: before?.amount_paid,
    });
  });

  test("Review and Send posts a sending create and then finalize, the phone form has its own shape, and a custom line carries a typed quantity and price", async ({
    signedIn: page,
  }) => {
    test.setTimeout(180_000);
    const cust = await seedCustomer(page, "review");
    const product = await seedProduct(page, "phoneline", 5_500, "Phone catalog line");
    const tap = await installTap(page);

    await page.goto("/invoices/new");
    await vis(page.getByRole("button", { name: "Select Existing Client" })).click();
    await vis(page.getByPlaceholder("Search clients...")).fill(cust.name);
    const option = vis(page.getByRole("button").filter({ hasText: cust.name })).first();
    await expect(option).toBeVisible({ timeout: 45_000 });
    await option.click();
    await expect(vis(page.getByText(cust.name, { exact: true })).first()).toBeVisible();
    const subject = `${runTag()} phone send`;
    await subjectInput(page).fill(subject);

    await expect(vis(page.getByText("Invite client to enroll in monthly subscription"))).toHaveCount(2);
    await expect(vis(page.getByPlaceholder("Note details"))).toHaveCount(0);
    await expect(vis(page.getByRole("button", { name: "Preview", exact: true }))).toHaveCount(0);

    await vis(page.getByRole("heading", { name: /^Line items/ })).locator("xpath=following-sibling::button[1]").click();
    await page.getByPlaceholder("Search line items").fill(product.name);
    await page.getByRole("button").filter({ hasText: product.name }).first().click();
    await page.getByRole("button", { name: "Add 1 item" }).click();
    await expect(vis(page.getByText("1 × $55.00"))).toBeVisible();

    // Phone line rows are read-only by design (a catalogue pick comes in at
    // quantity 1). Several units or a custom price go through the picker's "+",
    // which opens the custom line sheet. Its catalogue switch is turned off so
    // nothing is written to the shared products list.
    const customName = `${runTag()} phone custom`;
    onCleanup(page, `catalogue row ${customName}`, async (p) => {
      const del = await restWrite(p, "DELETE", `products_services?name=eq.${encodeURIComponent(customName)}`);
      if (del.status >= 300) throw new Error(`${del.status} ${del.text.slice(0, 160)}`);
    });
    await vis(page.getByRole("heading", { name: /^Line items/ })).locator("xpath=following-sibling::button[1]").click();
    await page
      .getByRole("heading", { name: "Add line item" })
      .locator("xpath=../following-sibling::div[1]/button[1]")
      .click();
    const sheet = page.getByRole("dialog").filter({ hasText: "Save to products and services" });
    await expect(sheet).toBeVisible();
    await sheet.getByPlaceholder("Name", { exact: true }).fill(customName);
    await sheet.getByPlaceholder("$0").fill("12.50");
    await sheet.getByPlaceholder("1", { exact: true }).fill("3");
    const catalogSwitch = sheet
      .getByText("Save to products and services", { exact: true })
      .locator("xpath=following-sibling::button[@role='switch'][1]");
    await catalogSwitch.click();
    await expect(catalogSwitch).toHaveAttribute("aria-checked", "false");
    await sheet.getByRole("button", { name: "Save Line Item" }).click();
    await expect(sheet).toBeHidden();
    await expect(vis(page.getByText("3 × $12.50"))).toBeVisible();

    const createRes = functionResponse(page, "manage-invoices", "create");
    const finalizeRes = functionResponse(page, "manage-invoices", "finalize");
    await vis(page.getByRole("button", { name: "Review and Send" })).click();
    expect((await createRes).status()).toBe(200);
    expect((await finalizeRes).status()).toBe(200);
    const createCall = tap.last("manage-invoices", "create");
    expect(createCall?.fulfilled, "a sending create reached the real function").toBe(true);
    expect(createCall?.body).toMatchObject({ action: "create", customer_id: cust.id, draft_only: false, description: subject });
    expect(createCall?.body.line_items).toEqual([
      { description: `${product.name} — ${product.description}`, quantity: 1, unit_amount: 5_500 },
      { description: customName, quantity: 3, unit_amount: 1_250 },
    ]);
    expect(
      await rows<{ id: string }>(page, `products_services?select=id&name=eq.${encodeURIComponent(customName)}`),
      "the custom line was saved to the catalogue with its switch off",
    ).toEqual([]);
    const fakeId = (createCall?.response?.invoice as Json | undefined)?.id;
    expect(tap.last("manage-invoices", "finalize")).toMatchObject({
      fulfilled: true,
      body: { action: "finalize", invoice_id: fakeId },
    });
    await expect(page.getByRole("dialog").filter({ hasText: /Email invoice #/ })).toHaveCount(0);
    await page.waitForURL(/\/invoices(\?|$)/, { timeout: 30_000 });
    expect(await invoicesOf(page, cust.id), "a stubbed send left an invoice behind").toEqual([]);
  });

  test("invoice page bars: More Actions stays on screen, and the sticky bar's menu reaches Write Off and Mark as Sent", async ({
    signedIn: page,
  }) => {
    test.fail(
      test.info().project.name === "mobile",
      "Known bug T-invoices-office-18: on a phone the invoice page's top action row runs off the right edge, and the sticky bar's menu has no Write Off or Mark as Sent",
    );
    test.setTimeout(180_000);
    const cust = await seedCustomer(page, "bars");
    let sent = await seedInvoice(page, cust.id, { description: `${runTag()} bars sent`, cents: 9_100 });
    sent = await patchInvoice(page, sent.id, { status: "sent" });
    const draft = await seedInvoice(page, cust.id, { description: `${runTag()} bars draft`, cents: 9_200 });
    await installTap(page);

    await page.goto(`/invoices/${sent.id}`);
    await waitForInvoicePage(page, sent);
    const width = page.viewportSize()?.width ?? 412;
    const more = vis(page.getByRole("button", { name: "More Actions" }));
    if ((await more.count()) > 0) {
      const box = await more.first().boundingBox();
      expect
        .soft(box ? box.x + box.width : Infinity, `More Actions ends past the right edge of a ${width}px screen`)
        .toBeLessThanOrEqual(width + 0.5);
    }

    // The sticky action bar drawn over the tab bar is not asserted: JobDetail
    // uses the same bar, so a detail page's actions replacing the tab bar is
    // the app's pattern.
    const sync = vis(page.getByRole("button", { name: "Sync Status" }));
    await expect(sync).toBeVisible();
    await sync.locator("xpath=following-sibling::button[1]").click();
    await expect(page.getByRole("menuitem", { name: "View as Client" })).toBeVisible();
    const sentMenu = (await page.getByRole("menuitem").allInnerTexts()).map((t) => t.trim());
    expect(sentMenu).toEqual(expect.arrayContaining(["Email", "Text Message", "Edit", "Print / PDF", "View as Client", "Void Invoice"]));
    expect
      .soft(sentMenu.some((l) => /write off/i.test(l)), `the phone bar's menu cannot write off: ${JSON.stringify(sentMenu)}`)
      .toBe(true);

    await page.getByRole("menuitem", { name: "Void Invoice" }).click();
    const confirm = page.getByRole("alertdialog");
    await expect(confirm).toContainText("Void this invoice?");
    const voided = functionResponse(page, "manage-invoices", "void");
    await confirm.getByRole("button", { name: "Void Invoice" }).click();
    expect((await voided).status()).toBe(200);
    await expect.poll(async () => (await readInvoice(page, sent.id))?.status).toBe("void");

    await page.goto(`/invoices/${draft.id}`);
    await waitForInvoicePage(page, draft);
    await vis(page.getByRole("button", { name: "Send Invoice", exact: true }))
      .locator("xpath=following-sibling::button[1]")
      .click();
    await expect(page.getByRole("menuitem", { name: "View as Client" })).toBeVisible();
    const draftMenu = (await page.getByRole("menuitem").allInnerTexts()).map((t) => t.trim());
    expect
      .soft(
        draftMenu.some((l) => /^sent$|mark as sent/i.test(l)),
        `the phone bar's menu cannot mark a draft as sent: ${JSON.stringify(draftMenu)}`,
      )
      .toBe(true);
    await page.keyboard.press("Escape");
  });
});

/* ═════════════════════════════════════════════════════════════════════════
 * BOTH LAYOUTS
 * ═════════════════════════════════════════════════════════════════════════ */

test.describe("invoices office: both layouts", () => {
  test("deleting an invoice that has a payment never leaves it without its lines or strands the payment", async ({
    signedIn: page,
  }) => {
    test.fail(
      true,
      "Known bug T-invoices-office-12, T-invoices-office-13: Delete on the invoice form hard-deletes an invoice that has a recorded payment and leaves the payment pointing at no invoice",
    );
    test.setTimeout(180_000);
    const cust = await seedCustomer(page, "del");
    const inv = await seedInvoice(page, cust.id, {
      description: `${runTag()} delete me`,
      lines: [
        { description: `${runTag()} part A`, quantity: 1, unit_amount: 5_000 },
        { description: `${runTag()} part B`, quantity: 1, unit_amount: 3_000 },
      ],
    });
    const linesBefore = (await readLines(page, inv.id)).length;
    expect(linesBefore).toBe(2);
    const tap = await installTap(page);

    // The screen is opened while the invoice is still a clean draft, so it
    // offers Delete. The payment is recorded after it loaded: a stale screen is
    // the one way Delete can still be pressed on an invoice with money on it,
    // and the server has to be the one that refuses. (invokeFunction goes
    // through page.request, which the tap does not see.)
    await page.goto(`/invoices/new?edit=${inv.id}`);
    await expect(subjectInput(page)).toHaveValue(inv.description ?? "", { timeout: 30_000 });
    const deleteButton = vis(page.getByRole("button", { name: "Delete", exact: true }));
    await expect(deleteButton, "an owner's clean draft is not offered Delete").toBeVisible();
    await recordCheck(page, inv.id, 3_000);
    const ledger = await paymentsFor(page, [inv.id]);
    expect(ledger.length).toBe(1);

    await deleteButton.click();
    const confirm = vis(page.getByRole("button", { name: isPhone(page) ? "Confirm?" : "Confirm Delete?", exact: true }));
    // The confirm resets itself after 3 s, so nothing slow runs between the taps.
    await expect(confirm).toBeVisible();
    expect(tap.calls.some((c) => c.action === "delete"), "one tap deleted the invoice").toBe(false);
    const deleted = functionResponse(page, "manage-invoices", "delete");
    await confirm.click();
    await deleted;
    await settle(page, 3_000);

    const after = await readInvoice(page, inv.id);
    const payments = await rows<PaymentRow>(
      page,
      `payments?select=id,invoice_id,customer_id,amount_cents&id=in.(${ledger.map((p) => p.id).join(",")})`,
    );
    if (after) {
      expect
        .soft((await readLines(page, inv.id)).length, "the delete failed but took the invoice's line items with it")
        .toBe(linesBefore);
      for (const p of payments) expect(p.invoice_id).toBe(inv.id);
      // Opened fresh, an invoice with a payment on it offers no Delete at all.
      await page.goto(`/invoices/new?edit=${inv.id}`);
      await expect(subjectInput(page)).toHaveValue(inv.description ?? "", { timeout: 30_000 });
      await expect(
        vis(page.getByRole("button", { name: "Delete", exact: true })),
        "a part-paid invoice is still offered Delete",
      ).toHaveCount(0);
    } else {
      for (const p of payments) {
        expect.soft(p.invoice_id, "the invoice is gone and its payment points at nothing").not.toBeNull();
      }
    }
  });

  test("a company that cannot take card payments yet emails a new invoice through the portal: a draft first, then the email dialog", async ({
    signedInWithoutConnect: page,
  }) => {
    // IP-27. Save and Send as Email and Review and Send made a sending create,
    // which goes through Stripe, so this company was refused before anything
    // was saved. It now saves a draft, the form becomes that invoice's edit
    // screen (IP-23), and the edit screen's email dialog sends the portal email.
    test.setTimeout(180_000);
    const cust = await seedCustomer(page, "noconnect-send");
    const tap = await installTap(page);
    const subject = `${runTag()} portal send`;
    const lineName = `${runTag()} portal line`;

    await page.goto("/invoices/new");
    if (isPhone(page)) {
      await vis(page.getByRole("button", { name: "Select Existing Client" })).click();
      await vis(page.getByPlaceholder("Search clients...")).fill(cust.name);
      const option = vis(page.getByRole("button").filter({ hasText: cust.name })).first();
      await expect(option).toBeVisible({ timeout: 45_000 });
      await option.click();
      await expect(vis(page.getByText(cust.name, { exact: true })).first()).toBeVisible();
      await subjectInput(page).fill(subject);
      // The custom line sheet, with its catalogue switch off so nothing is
      // written to the products list.
      onCleanup(page, `catalogue row ${lineName}`, async (p) => {
        const del = await restWrite(p, "DELETE", `products_services?name=eq.${encodeURIComponent(lineName)}`);
        if (del.status >= 300) throw new Error(`${del.status} ${del.text.slice(0, 160)}`);
      });
      await vis(page.getByRole("heading", { name: /^Line items/ })).locator("xpath=following-sibling::button[1]").click();
      await page
        .getByRole("heading", { name: "Add line item" })
        .locator("xpath=../following-sibling::div[1]/button[1]")
        .click();
      const sheet = page.getByRole("dialog").filter({ hasText: "Save to products and services" });
      await expect(sheet).toBeVisible();
      await sheet.getByPlaceholder("Name", { exact: true }).fill(lineName);
      await sheet.getByPlaceholder("$0").fill("42.50");
      await sheet.getByPlaceholder("1", { exact: true }).fill("1");
      const catalogSwitch = sheet
        .getByText("Save to products and services", { exact: true })
        .locator("xpath=following-sibling::button[@role='switch'][1]");
      await catalogSwitch.click();
      await expect(catalogSwitch).toHaveAttribute("aria-checked", "false");
      await sheet.getByRole("button", { name: "Save Line Item" }).click();
      await expect(sheet).toBeHidden();
      await expect(vis(page.getByText("1 × $42.50"))).toBeVisible();
    } else {
      await subjectInput(page).fill(subject);
      await pickDesktopClient(page, cust);
      await addCustomLine(page, lineName, "42.50");
    }

    const created = functionResponse(page, "manage-invoices", "create");
    if (isPhone(page)) {
      await vis(page.getByRole("button", { name: "Review and Send" })).click();
    } else {
      await vis(page.getByRole("button", { name: "More save options" })).click();
      await page.getByRole("menuitem", { name: "Save and Send as Email" }).click();
    }
    const createdRes = await created;
    expect(createdRes.status(), (await createdRes.text()).slice(0, 300)).toBe(200);
    const createdId = ((await createdRes.json()) as { invoice?: { id?: string } }).invoice?.id;
    expect(createdId, "the create returned no invoice").toBeTruthy();
    const creates = tap.calls.filter((c) => c.fn === "manage-invoices" && c.action === "create");
    expect(
      creates.map((c) => c.body.draft_only),
      "the send made a sending create, which a company without a Stripe account is refused",
    ).toEqual([true]);
    expect(creates[0].body.line_items).toEqual([{ description: lineName, quantity: 1, unit_amount: 4_250 }]);

    await page.waitForURL(new RegExp(`/invoices/new\\?edit=${createdId}$`), { timeout: 30_000 });
    // Both forms mount their own dialog (IP-32, a separate bug). The last one
    // is on top, and each marks the other aria-hidden, so role queries inside
    // it must include hidden elements.
    const dialog = vis(domDialogs(page, /Email invoice #/)).last();
    await expect(dialog, "the email dialog did not open on the saved invoice").toBeVisible({ timeout: 15_000 });
    await expect(dialog.locator("textarea")).toHaveValue(/The invoice total is \$42\.50,/);
    expect(tap.calls.some((c) => c.action === "finalize"), "a finalize ran").toBe(false);
    expect(tap.deliveriesSince(0), "something was sent before the office pressed Send").toEqual([]);

    const emailed = functionResponse(page, "manage-invoices", "send_portal_email");
    await dialog.getByRole("button", { name: "Send Email", includeHidden: true }).click();
    expect((await emailed).status()).toBe(200);
    const emailCall = tap.last("manage-invoices", "send_portal_email");
    expect(emailCall?.fulfilled, "send_portal_email must never reach the real function here").toBe(true);
    expect(emailCall?.body).toMatchObject({ action: "send_portal_email", invoice_id: createdId });
    await page.waitForURL(new RegExp(`/invoices/${createdId}$`), { timeout: 30_000 });

    expect(tap.calls.some((c) => c.action === "finalize"), "a finalize ran").toBe(false);
    const saved = await invoicesOf(page, cust.id);
    expect(saved.map((r) => r.id), "the send left anything but the one draft").toEqual([createdId]);
    expect(saved[0].amount_due).toBe(4_250);
    expect(saved[0].stripe_invoice_id, "the portal send reached Stripe").toBeNull();
  });

  test("a technician is sent home from an invoice, a new invoice and collect payment, fires no payment-method read, and cannot void or write off", async ({
    signedIn: owner,
    signedInAsTech: tech,
  }) => {
    test.setTimeout(180_000);
    const cust = await seedCustomer(owner, "tech");
    const inv = await seedInvoice(owner, cust.id, { description: `${runTag()} tech guard`, cents: 2_200 });

    const actions: string[] = [];
    tech.on("request", (r) => {
      if (r.method() === "POST" && r.url().includes("/functions/v1/manage-invoices")) actions.push(actionOf(r) ?? "?");
    });
    for (const path of [`/invoices/${inv.id}`, "/invoices/new", `/invoices/${inv.id}/collect-payment`]) {
      await tech.goto(path);
      await tech.waitForURL(/\/home(\?|$)/, { timeout: 30_000 });
    }
    await settle(tech, 5_000);
    expect
      .soft(
        actions.filter((a) => a === "list_payment_methods"),
        "a technician's visit to an invoice asked manage-invoices for payment methods before being redirected",
      )
      .toEqual([]);

    const voidAttempt = await invokeFunction(tech, "manage-invoices", { action: "void", invoice_id: inv.id });
    expect(voidAttempt.status, `a technician voided an invoice: ${voidAttempt.body.slice(0, 200)}`).toBeGreaterThanOrEqual(400);
    expect(voidAttempt.status).toBeLessThan(500);
    const writeOffAttempt = await invokeFunction(tech, "manage-invoices", {
      action: "write_off",
      invoice_id: inv.id,
      reason: `${runTag()} tech attempt`,
    });
    expect(
      writeOffAttempt.status,
      `a technician wrote off an invoice: ${writeOffAttempt.body.slice(0, 200)}`,
    ).toBeGreaterThanOrEqual(400);
    expect(writeOffAttempt.status).toBeLessThan(500);
    expect((await readInvoice(owner, inv.id))?.status).toBe("draft");
  });
});
