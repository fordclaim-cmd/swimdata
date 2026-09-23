import { test, expect, type Page } from "@playwright/test";
import { extendExpiredTrial, getCreds, login } from "./fixtures/auth";
import { invokeFunction, restSelect, restWrite } from "./fixtures/api";
import { NetworkWatcher, settle } from "./fixtures/network";

/**
 * The whole CRM lifecycle, walked as ONE journey.
 *
 *   work order -> quote -> job -> invoice
 *
 * e2e/workflow.spec.ts already checks that each conversion carries its source
 * id in the URL. That is the shallow half: a screen can accept `?requestId=…`,
 * prefill from it, mark the source "converted", and still never write the link
 * down — which is exactly what this app did. A work order was flipped to
 * converted with no record of what it became, and quotes.work_order_id /
 * jobs.quote_id sat permanently null. Nothing in the DOM said so.
 *
 * So every assertion here is on the ROW or on the RESPONSE, never on markup.
 * The UI is driven only where the behaviour under test lives in the UI (the
 * three conversion screens); the terminal accounting actions go through
 * manage-invoices, which is the same endpoint InvoiceDetail calls.
 *
 * The steps run in order and each one asserts the state the previous step left
 * behind, so a break in the chain shows up as the first failing step instead of
 * as five failures at once.
 *
 * TENANT: whatever E2E_EMAIL belongs to. Every row is created by this file,
 * registered for deletion the moment it exists (`track`), and backed by a
 * customer-scoped purge that also sweeps up after any run that died before it
 * could tidy up (`purgeCustomer`). Nothing pre-existing is read or written.
 */

test.describe.configure({ mode: "serial", timeout: 120_000 });

/** Marks every row this spec creates. Short enough to type into a name field. */
const TAG_PREFIX = "E2E-LC-";
const TAG = `${TAG_PREFIX}${Date.now().toString(36)}`;

/**
 * Two line items with exact binary fractions, so "the totals agree" is a real
 * equality and not a float-tolerance dance.
 *
 *   2 x 45.25 = 90.50 ->  9050c
 *   1 x 137.50        -> 13750c
 *                        ------
 *                        22800c
 */
const ITEM_A = { name: `${TAG} Filter Cartridge`, qty: 2, dollars: "45.25", cents: 4525, amount: 9050 };
const ITEM_B = { name: `${TAG} Pump Motor`, qty: 1, dollars: "137.50", cents: 13750, amount: 13750 };
const TOTAL_CENTS = ITEM_A.amount + ITEM_B.amount; // 22800

/** One browser context for the file: Supabase rate-limits logins. */
let page: Page;

/** Ids the journey produces, in the order the steps produce them. */
let customerId = "";
let workOrderId = "";
let quoteId = "";
let jobId = "";
let invoiceId = "";

/**
 * Every row this file creates, in creation order.
 *
 * Registered the instant a row exists rather than at the end of a setup block:
 * a throw halfway through setup otherwise strands rows permanently, and a
 * failing run then leaves a fresh set behind every time it is re-run.
 * Torn down in reverse, which is also child-before-parent — customers is the
 * root and its inbound FKs are ON DELETE RESTRICT.
 */
const created: Array<{ table: string; id: string }> = [];
function track<T extends string>(table: string, id: T): T {
  created.push({ table, id });
  return id;
}

/** Exactly one row, found by an explicit predicate — never "the first row". */
async function one<T>(path: string, what: string): Promise<T> {
  const rows = (await restSelect(page, path)) as T[];
  expect(rows.length, `${what}: expected exactly 1 row from ${path}, got ${rows.length}`).toBe(1);
  return rows[0];
}

/** Rows matching a predicate. Used for the "there is nothing here" assertions. */
async function many<T>(path: string): Promise<T[]> {
  return (await restSelect(page, path)) as T[];
}

/** The tables this journey is about. */
const CHAIN_TABLES = [
  "work_orders",
  "quotes",
  "quote_line_items",
  "jobs",
  "invoices",
  "invoice_line_items",
  "customers",
];

/**
 * Schema faults on the chain's own tables — a renamed column, a view that was
 * never created — which are silent in the UI and only visible in the response.
 *
 * Narrowed to CHAIN_TABLES on purpose. RequestDetail also mounts the work-order
 * custom-fields panel, and that panel asks for
 * `custom_field_definitions.internal_name`, which exists in a repo migration
 * that was never applied to this database (the live table has `key` /
 * `display_name` instead). It 400s on every load of that screen. Real, but a
 * different area's bug: letting it fail this spec would make the lifecycle look
 * broken and teach people to ignore the assertion.
 */
function chainSchemaFailures(net: NetworkWatcher): string[] {
  return net
    .schemaFailures()
    .filter((f) => CHAIN_TABLES.some((t) => f.startsWith(`${t}:`)));
}

/**
 * Pick an option out of whichever Radix Select on the page offers it.
 *
 * Positional selectors do not survive this app: a detail screen renders a
 * mobile bar and a desktop bar, plus an assignee picker, and which of them is
 * in the accessibility tree depends on the viewport. Asking "which combobox
 * knows the word Closed" is stable across all of that.
 */
async function chooseOption(label: string): Promise<boolean> {
  const triggers = page.getByRole("combobox");
  const n = await triggers.count();
  for (let i = 0; i < n; i++) {
    const trigger = triggers.nth(i);
    if (!(await trigger.isVisible().catch(() => false))) continue;
    await trigger.click();
    const option = page.getByRole("option", { name: label, exact: true });
    if ((await option.count()) > 0) {
      await option.first().click();
      return true;
    }
    // Close this dropdown before trying the next trigger. Radix treats a click
    // on another trigger while a menu is open as an OUTSIDE click: it dismisses
    // the open menu and does NOT open the new one. Without this, whichever
    // combobox came first on the page (the assignee picker, here) stayed open
    // and every later trigger -- including the status select this helper was
    // written for -- was silently skipped, so "Closed" was never on screen.
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
  }
  return false;
}

/**
 * Delete everything hanging off one of this spec's customers, then the customer.
 *
 * The per-row registry above records intent; this is the guarantee. It catches
 * rows the registry never learned about — an invoice the edge function created
 * a moment before the assertion that reads its id threw — and it is the only
 * thing that can recover a run whose teardown could not reach the network at
 * all (a dev server that dies mid-run takes `page` down with it).
 *
 * Every inbound FK to customers is ON DELETE RESTRICT, so the customer row is
 * both the handle for finding the wreckage and the last thing to go.
 */
async function purgeCustomer(cid: string): Promise<string[]> {
  const problems: string[] = [];
  for (const path of [
    `invoices?customer_id=eq.${cid}`,
    `jobs?customer_id=eq.${cid}`,
    `quotes?customer_id=eq.${cid}`,
    `work_orders?customer_id=eq.${cid}`,
    `properties?customer_id=eq.${cid}`,
    `customers?id=eq.${cid}`,
  ]) {
    const res = await restWrite(page, "DELETE", path).catch((e) => ({
      status: 0,
      text: (e as Error).message,
      json: null,
    }));
    if (res.status >= 300) problems.push(`${path} -> ${res.status} ${res.text.slice(0, 160)}`);
  }
  return problems;
}

test.beforeAll(async ({ browser }) => {
  // One context for the whole file, at a desktop viewport, in every project.
  //
  // Two reasons. Supabase rate-limits logins, so a per-test `signedIn` fixture
  // would sign in seven times for one journey. And the size is pinned rather
  // than inherited because useIsMobile() switches on window.innerWidth alone:
  // under 768px the create screens swap free-text line-item rows for a
  // catalog-picker sheet, which is a different flow deserving its own spec
  // rather than a fork in this one.
  page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  // This spec opens its own page outside the auth fixture, so it opts in here.
  await extendExpiredTrial(page.context());
  await login(page, getCreds("owner"));

  // Sweep anything a previous run could not clean up after itself. Without
  // this, every aborted run leaves a fresh set of rows in the tenant forever;
  // with it, a run that dies is tidied by the next one.
  const stale = (await restSelect(
    page,
    `customers?name=like.*${TAG_PREFIX}*&select=id`,
  )) as Array<{ id: string }>;
  for (const s of stale) {
    const problems = await purgeCustomer(s.id);
    if (problems.length > 0) console.error(`stale sweep of ${s.id}:\n${problems.join("\n")}`);
  }

  // Seed the customer through PostgREST with the user's own session, so
  // set_company_id stamps the tenant from the JWT and a seed cannot land in
  // another company even by mistake.
  //
  // No property is created. Every id on this path (work order, quote, job,
  // invoice) takes a nullable property_id, and QuoteCreate only demands one
  // when the customer HAS one — while bodies_of_water carries a per-plan cap
  // (10 pools on `free`) that a property insert would consume. Burning a plan
  // slot to test a nullable column is a bad trade.
  // `name` is not what you send it. sync_customer_display_name overwrites it
  // with "first last" whenever either is present, so the tag has to lead the
  // FIRST name or the sweep above can never find this row again — which is
  // precisely how one aborted run's records survived three later runs.
  const cust = await restWrite(page, "POST", "customers", {
    first_name: TAG,
    last_name: "Lifecycle",
    name: `${TAG} Lifecycle`,
    email: `${TAG.toLowerCase()}@example.test`,
    status: "active",
  });
  expect(cust.status, `seed customer failed: ${cust.text}`).toBe(201);
  customerId = track("customers", (cust.json as Array<{ id: string }>)[0].id);
});

test.afterAll(async () => {
  if (!page) return;
  const stranded: string[] = [];
  for (let i = created.length - 1; i >= 0; i--) {
    const { table, id } = created[i];
    const res = await restWrite(page, "DELETE", `${table}?id=eq.${id}`).catch((e) => ({
      status: 0,
      text: (e as Error).message,
      json: null,
    }));
    if (res.status >= 300) stranded.push(`${table} ${id} -> ${res.status} ${res.text.slice(0, 160)}`);
  }
  // Backstop for anything the registry never saw, and for the customer row.
  if (customerId) stranded.push(...(await purgeCustomer(customerId)));

  // Loud, but not a thrown error: a cleanup failure must not overwrite the
  // report of the assertion that actually failed. The next run's stale sweep
  // picks up whatever is listed here.
  if (stranded.length > 0) {
    console.error(`STRANDED ROWS — the next run will sweep these:\n${stranded.join("\n")}`);
  }
  await page.close();
});

// ───────────────────────────────────────────────────────────────────────────
// The happy path
// ───────────────────────────────────────────────────────────────────────────

test("1. a new work order starts at `new` with nothing downstream", async () => {
  const wo = await restWrite(page, "POST", "work_orders", {
    customer_id: customerId,
    title: `${TAG} Pump is making a noise`,
    description: "Customer reports grinding from the pump.",
    work_order_type: "quote",
  });
  expect(wo.status, `seed work order failed: ${wo.text}`).toBe(201);
  workOrderId = track("work_orders", (wo.json as Array<{ id: string }>)[0].id);

  const row = await one<{ status: string; customer_id: string }>(
    `work_orders?id=eq.${workOrderId}&select=status,customer_id`,
    "seeded work order",
  );
  expect(row.status, "work_order_status default").toBe("new");
  expect(row.customer_id).toBe(customerId);

  // Nothing claims to have come from it yet. This is the baseline the next
  // step's "the link got written" assertion is measured against.
  expect(await many(`quotes?work_order_id=eq.${workOrderId}&select=id`)).toEqual([]);
  expect(await many(`jobs?work_order_id=eq.${workOrderId}&select=id`)).toEqual([]);
});

test("2. work order -> quote writes the link on BOTH sides", async () => {
  const net = NetworkWatcher.attach(page);

  // The documented conversion route. QuoteCreate reads the work order and
  // prefills from it; waiting for the title to arrive proves the source query
  // ran rather than that the page merely rendered.
  await page.goto(`/quotes/new?customer=${customerId}&requestId=${workOrderId}`);
  await settle(page);

  const title = page.getByPlaceholder("Title", { exact: true });
  await expect(title, "quote form did not prefill from the work order").toHaveValue(
    `${TAG} Pump is making a noise`,
  );

  const names = page.getByPlaceholder("Search or type product/service name");
  // Quantity is the only number input on this screen while the tax row and the
  // deposit dialog are closed; unit price is the only inputmode=decimal one.
  const qtys = page.locator('input[type="number"]');
  const prices = page.locator('input[inputmode="decimal"]');

  await names.nth(0).fill(ITEM_A.name);
  await title.click(); // dismiss the type-ahead — never touch "Create new item"
  await qtys.nth(0).fill(String(ITEM_A.qty));
  await prices.nth(0).fill(ITEM_A.dollars);
  await prices.nth(0).blur();

  await page.getByRole("button", { name: "Add Line Item" }).click();
  await names.nth(1).fill(ITEM_B.name);
  await title.click();
  await prices.nth(1).fill(ITEM_B.dollars);
  await prices.nth(1).blur();

  const inserted = page.waitForResponse(
    (r) => /\/rest\/v1\/quotes(\?|$)/.test(r.url()) && r.request().method() === "POST",
    { timeout: 30_000 },
  );
  await page.getByRole("button", { name: "Save Quote" }).click();
  expect((await inserted).status(), "quote insert rejected").toBe(201);

  // The save marks the work order converted AFTER the insert and only then
  // navigates, so landing on /quotes is the signal that the whole handler ran.
  await page.waitForURL(/\/quotes(\?|$)/, { timeout: 30_000 });

  const quote = await one<{
    id: string;
    status: string;
    work_order_id: string | null;
    amount_total: number;
    converted_at: string | null;
  }>(
    `quotes?work_order_id=eq.${workOrderId}&select=id,status,work_order_id,amount_total,converted_at`,
    "quote created from the work order",
  );
  quoteId = track("quotes", quote.id);

  // THE regression. The work order used to be flipped to converted with the id
  // of what it became thrown away.
  expect(quote.work_order_id, "quotes.work_order_id was not persisted").toBe(workOrderId);
  expect(quote.status).toBe("draft");
  expect(quote.converted_at, "a brand new quote is not converted").toBeNull();

  const wo = await one<{ status: string }>(
    `work_orders?id=eq.${workOrderId}&select=status`,
    "source work order",
  );
  expect(wo.status, "work order was not advanced to converted").toBe("converted");

  // Money is cents, and the header total is the sum of the lines.
  const lines = await many<{ description: string; quantity: number; unit_amount: number; amount: number }>(
    `quote_line_items?quote_id=eq.${quoteId}&select=description,quantity,unit_amount,amount&order=sort_order`,
  );
  expect(lines.length).toBe(2);
  expect(lines[0].description).toContain(ITEM_A.name);
  expect(lines[1].description).toContain(ITEM_B.name);
  expect(Number(lines[0].quantity)).toBe(ITEM_A.qty);
  expect(lines[0].unit_amount, "unit price stored as dollars, not cents").toBe(ITEM_A.cents);
  expect(lines[1].unit_amount).toBe(ITEM_B.cents);
  expect(lines.map((l) => l.amount)).toEqual([ITEM_A.amount, ITEM_B.amount]);

  expect(quote.amount_total, "quote total disagrees with its line items").toBe(TOTAL_CENTS);
  expect(Number.isInteger(quote.amount_total), "cents columns must hold integers").toBe(true);

  expect(chainSchemaFailures(net), chainSchemaFailures(net).join("\n")).toEqual([]);
});

test("3. quote -> job links jobs.quote_id and converts the quote", async () => {
  const net = NetworkWatcher.attach(page);

  await page.goto(`/quotes/${quoteId}`);
  await settle(page);

  // The real conversion path in the product. `/jobs/new?quoteId=…` exists as a
  // route but nothing in the app navigates to it, and JobCreate does not
  // prefill from a quote — the office converts from the quote screen.
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: /Convert to Job/i }).click();

  await page.waitForURL(/\/jobs\/[0-9a-f-]{36}/i, { timeout: 30_000 });

  const job = await one<{
    id: string;
    quote_id: string | null;
    work_order_id: string | null;
    status: string;
    estimated_cost: string | number | null;
  }>(
    `jobs?quote_id=eq.${quoteId}&select=id,quote_id,work_order_id,status,estimated_cost`,
    "job created from the quote",
  );
  jobId = track("jobs", job.id);

  expect(job.quote_id, "jobs.quote_id was not persisted").toBe(quoteId);
  expect(job.status).toBe("unscheduled");

  const quote = await one<{ status: string; converted_at: string | null }>(
    `quotes?id=eq.${quoteId}&select=status,converted_at`,
    "converted quote",
  );
  expect(quote.status, "quote was not advanced to converted").toBe("converted");
  expect(quote.converted_at, "converted_at was not stamped").not.toBeNull();

  // The quote's cents become the job's DOLLARS. jobs.estimated_cost is numeric
  // dollars while jobs.estimated_cost_cents is a separate integer column that
  // this path leaves at 0 — asserted so the day someone unifies them, the
  // 100x is caught here and not in a customer's invoice.
  expect(Number(job.estimated_cost)).toBe(TOTAL_CENTS / 100);

  expect(chainSchemaFailures(net), chainSchemaFailures(net).join("\n")).toEqual([]);
});

test("4. job -> invoice links invoices.job_id, bills the quote's lines, and moves the job to `invoiced`", async () => {
  const net = NetworkWatcher.attach(page);

  // InvoiceCreate copies the QUOTE's line items via the job's quote_id, so the
  // quote_line_items response is the honest "prefill has arrived" signal.
  const prefill = page.waitForResponse(
    (r) => /\/rest\/v1\/quote_line_items/.test(r.url()) && r.status() === 200,
    { timeout: 30_000 },
  );
  await page.goto(`/invoices/new?jobId=${jobId}`);
  await prefill;
  await settle(page);

  const save = page.getByRole("button", { name: "Save Invoice" });
  await expect(save).toBeEnabled();

  const createCall = page.waitForResponse(
    (r) => r.url().includes("/functions/v1/manage-invoices") && r.request().method() === "POST",
    { timeout: 45_000 },
  );
  await save.click();
  const res = await createCall;
  expect(res.status(), `manage-invoices create failed: ${(await res.text()).slice(0, 300)}`).toBe(200);

  await page.waitForURL(/\/invoices(\?|$)/, { timeout: 30_000 });

  const invoice = await one<{
    id: string;
    job_id: string | null;
    status: string;
    amount_due: number;
    amount_paid: number;
  }>(
    `invoices?job_id=eq.${jobId}&select=id,job_id,status,amount_due,amount_paid`,
    "invoice created from the job",
  );
  invoiceId = track("invoices", invoice.id);

  expect(invoice.job_id, "invoices.job_id was not persisted").toBe(jobId);
  expect(invoice.status).toBe("draft");

  // amount_due / amount_paid are CENTS despite the missing suffix. 22800, not
  // 228 and not 2280000.
  expect(invoice.amount_due, "invoice total disagrees with the quote it was billed from").toBe(TOTAL_CENTS);
  expect(Number.isInteger(invoice.amount_due)).toBe(true);
  expect(invoice.amount_paid).toBe(0);

  const lines = await many<{ description: string; quantity: number; unit_amount: number; amount: number }>(
    `invoice_line_items?invoice_id=eq.${invoice.id}&select=description,quantity,unit_amount,amount`,
  );
  expect(lines.length, "the quote's lines were not carried onto the invoice").toBe(2);
  expect(lines.reduce((s, l) => s + l.amount, 0), "line items do not add up to amount_due").toBe(
    invoice.amount_due,
  );
  for (const l of lines) {
    expect(l.amount, "amount must equal quantity x unit_amount, in cents").toBe(
      Math.round(Number(l.quantity) * l.unit_amount),
    );
  }

  // The last link in the chain: a billed job must stop looking unbilled, or it
  // sits in the uninvoiced list forever and the obvious fix is to bill it twice.
  const job = await one<{ status: string }>(`jobs?id=eq.${jobId}&select=status`, "billed job");
  expect(job.status, "job was not advanced to invoiced").toBe("invoiced");

  expect(chainSchemaFailures(net), chainSchemaFailures(net).join("\n")).toEqual([]);
});

// ───────────────────────────────────────────────────────────────────────────
// The branches. The happy path is the easy half.
// ───────────────────────────────────────────────────────────────────────────

test("5. a declined quote stays declined and produces no job", async () => {
  // Its own work order and quote: the journey's quote is already converted.
  const wo = await restWrite(page, "POST", "work_orders", {
    customer_id: customerId,
    title: `${TAG} Resurface the deck`,
    work_order_type: "quote",
  });
  expect(wo.status, `seed work order failed: ${wo.text}`).toBe(201);
  const declinedWoId = track("work_orders", (wo.json as Array<{ id: string }>)[0].id);

  const q = await restWrite(page, "POST", "quotes", {
    customer_id: customerId,
    work_order_id: declinedWoId,
    subject: `${TAG} Deck resurfacing`,
    status: "sent",
    amount_total: 480000,
    sent_at: new Date().toISOString(),
  });
  expect(q.status, `seed quote failed: ${q.text}`).toBe(201);
  const declinedQuoteId = track("quotes", (q.json as Array<{ id: string }>)[0].id);

  // Exactly what the client portal writes when a customer presses Decline —
  // status, declined_at, and the legacy rejected_at the schema still carries.
  const decline = await restWrite(page, "PATCH", `quotes?id=eq.${declinedQuoteId}`, {
    status: "declined",
    declined_at: new Date().toISOString(),
    rejected_at: new Date().toISOString(),
    decline_reason: "Too expensive right now",
  });
  expect(decline.status, `decline failed: ${decline.text}`).toBe(200);

  const quote = await one<{
    status: string;
    declined_at: string | null;
    converted_at: string | null;
    decline_reason: string | null;
  }>(
    `quotes?id=eq.${declinedQuoteId}&select=status,declined_at,converted_at,decline_reason`,
    "declined quote",
  );
  expect(quote.status).toBe("declined");
  expect(quote.declined_at, "declined_at was not stamped").not.toBeNull();
  expect(quote.decline_reason).toBe("Too expensive right now");

  // A decline is terminal on this branch: it must not look like a sale.
  expect(quote.converted_at, "a declined quote must not carry converted_at").toBeNull();
  expect(
    await many(`jobs?quote_id=eq.${declinedQuoteId}&select=id`),
    "declining a quote created a job",
  ).toEqual([]);

  // NOT ASSERTED, deliberately, rather than left to pass vacuously: that the
  // office is *prevented* from converting a declined quote. QuoteDetail's
  // Convert to Job is disabled only for status === "converted", and no trigger
  // or constraint backs it up, so pressing it on this quote would build a job.
  // Whether that is a bug or a legitimate "they called back and said yes" is a
  // product call — see the deferred note rather than a test that would enshrine
  // either answer.
});

test("6. a work order closed without conversion leaves no orphan quote", async () => {
  const wo = await restWrite(page, "POST", "work_orders", {
    customer_id: customerId,
    title: `${TAG} Customer changed their mind`,
    work_order_type: "service",
  });
  expect(wo.status, `seed work order failed: ${wo.text}`).toBe(201);
  const closedWoId = track("work_orders", (wo.json as Array<{ id: string }>)[0].id);

  const net = NetworkWatcher.attach(page);
  await page.goto(`/requests/${closedWoId}`);
  await settle(page);

  const patched = page.waitForResponse(
    (r) => /\/rest\/v1\/work_orders/.test(r.url()) && r.request().method() === "PATCH",
    { timeout: 30_000 },
  );
  expect(await chooseOption("Closed"), "no status control offered `Closed`").toBe(true);
  expect((await patched).status(), "closing the work order was rejected").toBeLessThan(300);

  const row = await one<{ status: string }>(
    `work_orders?id=eq.${closedWoId}&select=status`,
    "closed work order",
  );
  // "closed", not "archived" — request_status has never had the latter.
  expect(row.status).toBe("closed");

  // Closing is not converting. Nothing may claim to have come out of it.
  expect(
    await many(`quotes?work_order_id=eq.${closedWoId}&select=id`),
    "closing a work order left an orphan quote behind",
  ).toEqual([]);
  expect(await many(`jobs?work_order_id=eq.${closedWoId}&select=id`)).toEqual([]);

  expect(chainSchemaFailures(net), chainSchemaFailures(net).join("\n")).toEqual([]);
});

test("7. voiding or writing off an invoice does not resurrect its job", async () => {
  // Straight to manage-invoices: this is the endpoint InvoiceDetail's Void and
  // Write off buttons call, and it is where the whole behaviour lives.
  const voided = await invokeFunction(page, "manage-invoices", {
    action: "void",
    invoice_id: invoiceId,
    reason: `${TAG} raised in error`,
  });
  expect(voided.status, `void failed: ${voided.body.slice(0, 300)}`).toBe(200);

  const voidRow = await one<{
    status: string;
    voided_at: string | null;
    void_reason: string | null;
    job_id: string | null;
    amount_paid: number;
  }>(
    `invoices?id=eq.${invoiceId}&select=status,voided_at,void_reason,job_id,amount_paid`,
    "voided invoice",
  );
  expect(voidRow.status).toBe("void");
  expect(voidRow.voided_at, "voided_at was not stamped").not.toBeNull();
  expect(voidRow.void_reason).toContain(TAG);
  // The audit trail survives the void: which job was billed is still knowable.
  expect(voidRow.job_id, "voiding severed the link back to the job").toBe(jobId);
  expect(voidRow.amount_paid, "voiding must not erase money actually collected").toBe(0);

  let job = await one<{ status: string }>(`jobs?id=eq.${jobId}&select=status`, "job behind a voided invoice");
  expect(job.status, "voiding an invoice rewound its job").toBe("invoiced");

  // Write-off is the other terminal state, and the distinction matters: void
  // says the invoice should never have existed, bad_debt says it was real and
  // will not be collected. A write-off needs an invoice that was issued, because
  // a draft is refused (IP-41), and the first one is now void. So a second
  // invoice is created and marked sent, the way the office's Mark as Sent does.
  const second = await invokeFunction(page, "manage-invoices", {
    action: "create",
    customer_id: customerId,
    job_id: jobId,
    draft_only: true,
    description: `${TAG} rebill`,
    line_items: [{ description: `${TAG} unpaid balance`, quantity: 1, unit_amount: 5000 }],
  });
  expect(second.status, `create failed: ${second.body.slice(0, 300)}`).toBe(200);
  const secondInvoiceId = track(
    "invoices",
    (second.json as { invoice: { id: string } }).invoice.id,
  );

  // It has no Stripe twin (draft_only), so finalize only marks it sent here and
  // emails nobody.
  const sentSecond = await invokeFunction(page, "manage-invoices", {
    action: "finalize",
    invoice_id: secondInvoiceId,
    mark_only: true,
  });
  expect(sentSecond.status, `finalize failed: ${sentSecond.body.slice(0, 300)}`).toBe(200);
  const sentRow = await one<{ status: string }>(
    `invoices?id=eq.${secondInvoiceId}&select=status`,
    "second invoice after Mark as Sent",
  );
  expect(sentRow.status, "Mark as Sent did not mark the rebill sent").toBe("sent");

  const writeOff = await invokeFunction(page, "manage-invoices", {
    action: "write_off",
    invoice_id: secondInvoiceId,
    reason: `${TAG} uncollectable`,
  });
  expect(writeOff.status, `write_off failed: ${writeOff.body.slice(0, 300)}`).toBe(200);
  expect((writeOff.json as { written_off_cents: number }).written_off_cents).toBe(5000);

  const wo = await one<{
    status: string;
    written_off_at: string | null;
    write_off_reason: string | null;
    job_id: string | null;
  }>(
    `invoices?id=eq.${secondInvoiceId}&select=status,written_off_at,write_off_reason,job_id`,
    "written-off invoice",
  );
  expect(wo.status).toBe("bad_debt");
  expect(wo.written_off_at, "written_off_at was not stamped").not.toBeNull();
  expect(wo.write_off_reason).toContain(TAG);
  expect(wo.job_id).toBe(jobId);

  job = await one<{ status: string }>(`jobs?id=eq.${jobId}&select=status`, "job behind a written-off invoice");
  expect(job.status, "writing off an invoice rewound its job").toBe("invoiced");

  // And the whole chain still reads end to end from either end.
  const chain = await one<{ quote_id: string | null }>(
    `jobs?id=eq.${jobId}&select=quote_id`,
    "job at the end of the chain",
  );
  expect(chain.quote_id).toBe(quoteId);
  const origin = await one<{ work_order_id: string | null }>(
    `quotes?id=eq.${quoteId}&select=work_order_id`,
    "quote at the start of the chain",
  );
  expect(origin.work_order_id).toBe(workOrderId);
});
