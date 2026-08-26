import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { test, expect, login } from "./fixtures/auth";
import { invokeFunction, restSelect, projectUrl } from "./fixtures/api";

/**
 * ONE invoice, followed the whole way: office → customer → attempted payment.
 *
 * The other invoice specs each take a slice. invoices.spec.ts checks that the
 * create endpoint answers and that void and write-off stay distinct;
 * money.spec.ts pins the Stripe Connect refusal on every endpoint that can move
 * a homeowner's money; admin.spec.ts pins portal-token authentication in the
 * abstract. All three are true of an invoice nobody is looking at. None of them
 * asks the question a pool company actually has: if I bill a customer today,
 * does the thing I typed arrive intact in front of that customer, and does the
 * money land where it should?
 *
 * So this file is a chain, not a set. Each test opens by asserting the state the
 * previous test claimed to leave behind, which is the point — a regression in
 * step 2 surfaces as step 2 failing, not as five unrelated tests going red with
 * five unrelated messages. The steps run `serial`: once the chain breaks,
 * continuing would only assert against rubble.
 *
 * The route is deliberately the Stripe-free one — create draft_only, edit,
 * finalize a row whose stripe_invoice_id is NULL, read it back through a portal
 * token. Every step is pure Postgres, so the journey is reproducible on a tenant
 * that has never onboarded Connect, and the single 409 at the end is
 * attributable to the payment gate and nothing else.
 *
 * TWO REAL-WORLD ACTIONS ARE DELIBERATELY NOT EXERCISED, because they leave the
 * building:
 *   - manage-invoices 'send_portal_email' sends a branded email to the
 *     customer's real address AND rotates their portal token, killing whatever
 *     link is already in their inbox.
 *   - send-document-sms POSTs a real text through OpenPhone.
 * Both are the product's actual delivery mechanisms and both would succeed
 * without Connect. The link is therefore minted as a row, which is the same row
 * those two actions write, and the assertions are about what the customer can
 * reach with it. Delivery itself is untestable here; see "unreachable".
 */

const UNIT_CENTS = 12_500;
const QTY = 2;
/** What step 1 creates: 2 × $125.00. amount_due is CENTS despite the name. */
const CREATED_CENTS = UNIT_CENTS * QTY;
const DISCOUNT_CENTS = -5_000;
/** What step 2 leaves behind, and what every later step must still see. */
const EDITED_CENTS = CREATED_CENTS + DISCOUNT_CENTS;

/** Carried between steps. Serial mode means a later step never runs without it. */
const journey: {
  customerId?: string;
  customerName?: string;
  propertyId?: string;
  invoiceId?: string;
  invoiceNumber?: string;
  tokenRowId?: string;
  token?: string;
  neighborCustomerId?: string;
  neighborTokenRowId?: string;
  neighborToken?: string;
} = {};

/**
 * Reads a value the previous step was supposed to set.
 *
 * Serial mode already skips the rest of the chain after a failure, so this
 * mostly earns its keep under `--grep`: running step 4 alone otherwise fails
 * somewhere deep inside a URL built from `undefined`, which says nothing about
 * why.
 */
function carried<T>(value: T | undefined, what: string): T {
  if (value === undefined) {
    throw new Error(`${what} was never set — an earlier step in the journey did not complete`);
  }
  return value;
}

// ── talking to PostgREST ────────────────────────────────────────────────────
// fixtures/api.ts exports reads only, and this journey has to CREATE its own
// customer, property and link rather than borrow the tenant's. The write half
// is local for that reason; every request still rides the signed-in owner's own
// session, so RLS and the tenant fence apply exactly as they do in the app and
// nothing here can write outside the test company.

/** The anon key is not secret, but it is not in the repo — observe it once. */
let anonKey: string | null = null;

async function restHeaders(page: Page): Promise<Record<string, string>> {
  if (!anonKey) {
    const seen = page.waitForRequest(
      (r) => /\/rest\/v1\//.test(r.url()) && !!r.headers()["apikey"],
      { timeout: 20_000 },
    );
    await page.goto("/customers");
    anonKey = (await seen).headers()["apikey"];
  }
  const token = await page.evaluate(() => {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !/^sb-.+-auth-token$/.test(k)) continue;
      try {
        const v = JSON.parse(localStorage.getItem(k) ?? "");
        const t = v?.access_token ?? v?.currentSession?.access_token;
        if (typeof t === "string" && t.length > 0) return t;
      } catch {
        // Not the session blob; keep looking.
      }
    }
    return null;
  });
  if (!token) throw new Error("No Supabase session in localStorage — is the fixture signed in?");
  return { Authorization: `Bearer ${token}`, apikey: anonKey };
}

async function restWrite(
  page: Page,
  method: "POST" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
): Promise<{ status: number; body: string }> {
  const res = await page.request.fetch(`${await projectUrl(page)}/rest/v1/${path}`, {
    method,
    headers: {
      ...(await restHeaders(page)),
      "Content-Type": "application/json",
      Prefer: "return=representation",
    },
    data: body ?? undefined,
    failOnStatusCode: false,
    timeout: 30_000,
  });
  return { status: res.status(), body: await res.text() };
}

async function restInsert<T>(page: Page, table: string, row: unknown): Promise<T> {
  const res = await restWrite(page, "POST", table, row);
  if (res.status >= 400) {
    throw new Error(`could not seed ${table}: ${res.status} ${res.body.slice(0, 300)}`);
  }
  return (JSON.parse(res.body) as T[])[0];
}

// ── cleanup ─────────────────────────────────────────────────────────────────
// Every row is registered THE MOMENT it exists, never after a setup block
// finishes. A throw between "the insert returned" and "the block ended" would
// otherwise strand the row in a live tenant — permanently, and once per failing
// CI run, which is exactly when throws happen.
//
// Registrations are unshifted, so teardown runs newest-first: token, then
// invoice (whose own delete action clears its line items), then property, then
// customer. Children before parents; properties.customer_id is ON DELETE
// RESTRICT, so the reverse order would fail loudly and leave both behind.

interface Cleanup {
  label: string;
  run: (page: Page) => Promise<void>;
}
const cleanups: Cleanup[] = [];

function registerRow(table: string, id: string): void {
  cleanups.unshift({
    label: `${table} ${id}`,
    run: async (page) => {
      const res = await restWrite(page, "DELETE", `${table}?id=eq.${id}`);
      if (res.status >= 400) {
        throw new Error(`${res.status} ${res.body.slice(0, 200)}`);
      }
      // A DELETE that RLS filtered to nothing is a 200 with an empty body, so
      // the status alone would let a stranded row report itself as cleaned up.
      // `return=representation` makes the difference visible.
      const removed = (JSON.parse(res.body) as unknown[]).length;
      if (removed !== 1) {
        throw new Error(`delete matched ${removed} rows, not 1 — the row is still there`);
      }
    },
  });
}

function registerInvoice(id: string): void {
  cleanups.unshift({
    label: `invoice ${id}`,
    run: async (page) => {
      // The delete ACTION, not a row delete: it clears invoice_line_items and
      // invoice_properties too, and is Stripe-free while stripe_invoice_id is
      // NULL — which every assertion in this file depends on staying true.
      const res = await invokeFunction(page, "manage-invoices", { action: "delete", invoice_id: id });
      if (res.status >= 400) {
        throw new Error(`${res.status} ${res.body.slice(0, 200)}`);
      }
    },
  });
}

// ── the customer's side of the wire ─────────────────────────────────────────

/**
 * POST to client-portal with no credentials at all.
 *
 * The function runs verify_jwt=false behind a service-role client: the `token`
 * in the body is the only thing authenticating the caller. Sending the owner's
 * JWT would work too — the function ignores it — but it would also mean every
 * refusal below could be explained by something other than the link, which is
 * the one property worth proving about an endpoint the whole internet can reach.
 */
async function portal(
  page: Page,
  body: Record<string, unknown>,
): Promise<{ status: number; body: string; json: Record<string, any> }> {
  const res = await page.request.post(`${await projectUrl(page)}/functions/v1/client-portal`, {
    headers: { "Content-Type": "application/json" },
    data: body,
    failOnStatusCode: false,
    timeout: 45_000,
  });
  const text = await res.text();
  let json: Record<string, any> = {};
  try {
    json = JSON.parse(text);
  } catch {
    // A non-JSON body is itself the finding; the raw text is asserted on.
  }
  return { status: res.status(), body: text, json };
}

// ── reading the invoice back from the office side ───────────────────────────

interface InvoiceRow {
  id: string;
  status: string;
  amount_due: number;
  amount_paid: number | null;
  stripe_invoice_id: string | null;
  stripe_customer_id: string | null;
  customer_id: string;
  property_id: string | null;
  invoice_number: string | null;
  currency: string;
}

async function readInvoice(page: Page, id: string): Promise<InvoiceRow> {
  const [row] = (await restSelect(
    page,
    `invoices?select=id,status,amount_due,amount_paid,stripe_invoice_id,` +
      `stripe_customer_id,customer_id,property_id,invoice_number,currency&id=eq.${id}`,
  )) as InvoiceRow[];
  expect(row, `invoice ${id} is gone from the tenant`).toBeTruthy();
  return row;
}

/**
 * The invoices this customer currently owes on.
 *
 * `status` is the ONLY durable record that an invoice was sent, which is why
 * these two steps assert against this list rather than against a timestamp.
 * issued_at is `date not null default current_date`, so it is already stamped
 * on a draft nobody has looked at and says nothing about sending; the
 * timestamptz column that would say it — sent_at — is never written by
 * finalize at all. Everything downstream (the receivables list, the ageing, the
 * account-balance rollup on the invoice screen) filters on
 * `status in ('sent','partial')`, so this is the state that actually decides
 * whether the office is owed money.
 */
async function receivableIds(page: Page, customerId: string): Promise<string[]> {
  const rows = (await restSelect(
    page,
    `invoices?select=id&customer_id=eq.${customerId}&status=in.(sent,partial)`,
  )) as Array<{ id: string }>;
  return rows.map((r) => r.id);
}

async function readLineItems(page: Page, invoiceId: string) {
  return (await restSelect(
    page,
    `invoice_line_items?select=description,quantity,unit_amount,amount&invoice_id=eq.${invoiceId}&order=amount.desc`,
  )) as Array<{ description: string; quantity: number; unit_amount: number; amount: number }>;
}

test.describe.configure({ mode: "serial" });

test.afterAll(async ({ browser }, testInfo) => {
  if (cleanups.length === 0) return;
  // Teardown signs in again from scratch and then makes one call per row. The
  // default per-test budget does not cover that, and a hook that times out
  // halfway through leaves exactly the rows this file promises to clean up.
  testInfo.setTimeout(150_000);
  const context = await browser.newContext({ baseURL: testInfo.project.use.baseURL });
  const page = await context.newPage();
  const stranded: string[] = [];
  try {
    await login(page);
    for (const c of cleanups) {
      await c.run(page).catch((e: Error) => stranded.push(`${c.label}: ${e.message}`));
    }
  } finally {
    await context.close();
  }
  // Loud. A row left behind here is a row left behind in a real tenant, and
  // it accumulates one per run until someone notices the customer list
  // filling up with "E2E Lifecycle".
  expect(stranded, `rows were left behind in the tenant:\n${stranded.join("\n")}`).toEqual([]);
});


test.describe("one invoice, end to end", () => {
  test("1 — the office bills a new customer, and the draft never reaches Stripe", async ({
    signedIn,
  }) => {
    // Cold-starting manage-invoices on top of three PostgREST writes and a
    // sign-in does not fit in the default budget.
    test.setTimeout(120_000);

    const stamp = Date.now();

    const customer = await restInsert<{ id: string; name: string }>(signedIn, "customers", {
      name: `E2E Lifecycle Customer ${stamp}`,
      // .invalid is reserved by RFC 2606 and can never route. Nothing in this
      // journey sends mail, but the next person to add a step should have to
      // work at it before a real inbox is involved.
      email: `e2e-lifecycle-${stamp}@example.invalid`,
      status: "active",
      address: "1 Poolside Way",
      city: "Tampa",
      state: "FL",
      zip: "33601",
    });
    registerRow("customers", customer.id);
    journey.customerId = customer.id;
    journey.customerName = customer.name;

    const property = await restInsert<{ id: string }>(signedIn, "properties", {
      customer_id: customer.id,
      nickname: "E2E Lifecycle Pool",
      line1: "1 Poolside Way",
      city: "Tampa",
      state: "FL",
      postal_code: "33601",
    });
    registerRow("properties", property.id);
    journey.propertyId = property.id;

    const res = await invokeFunction(signedIn, "manage-invoices", {
      action: "create",
      customer_id: customer.id,
      // The wire field is still called location_id; the server maps it onto
      // invoices.property_id. There has never been a location_id COLUMN, and
      // reintroducing one is how this create path broke before.
      location_id: property.id,
      draft_only: true,
      description: `E2E invoice lifecycle ${stamp}`,
      line_items: [{ description: "Weekly service — E2E lifecycle", quantity: QTY, unit_amount: UNIT_CENTS }],
    });

    const created = (res.json as { invoice?: InvoiceRow } | null)?.invoice;
    // Registered before a single assertion runs: if the shape below is wrong,
    // the row still exists and still has to go.
    if (created?.id) {
      registerInvoice(created.id);
      journey.invoiceId = created.id;
    }

    expect(res.status, `invoice create failed:\n  ${res.body.slice(0, 400)}`).toBe(200);
    expect(created?.id, `create returned no invoice:\n  ${res.body.slice(0, 400)}`).toBeTruthy();

    expect(created!.status, "a draft_only create did not produce a draft").toBe("draft");
    // The whole journey rests on this being null: it is what keeps every later
    // step on the database-only branch, so the 409 in step 7 can only be the
    // payment gate. A create that started minting Stripe objects for drafts
    // would silently move this file onto a different code path.
    expect(created!.stripe_invoice_id, "a draft was given a Stripe invoice").toBeNull();
    expect(created!.stripe_customer_id, "a draft was given a Stripe customer").toBeNull();

    expect(created!.customer_id).toBe(customer.id);
    expect(created!.property_id, "location_id did not land on property_id").toBe(property.id);
    expect(created!.amount_due, "amount_due is CENTS — 2 × $125.00").toBe(CREATED_CENTS);
    expect(created!.currency).toBe("usd");
    // Assigned by the next_document_number trigger, not by the function. An
    // invoice with no number cannot be quoted over the phone or matched to a
    // customer's check.
    expect(created!.invoice_number, "the invoice was created without a number").toBeTruthy();
    journey.invoiceNumber = created!.invoice_number ?? undefined;

    const items = await readLineItems(signedIn, created!.id);
    expect(items.length, "the line items were not written").toBe(1);
    expect(items[0].amount, "amount must be quantity × unit_amount").toBe(CREATED_CENTS);
  });

  test("2 — the office discounts the draft before sending it", async ({ signedIn }) => {
    const invoiceId = carried(journey.invoiceId, "the invoice");

    const before = await readInvoice(signedIn, invoiceId);
    expect(before.status, "step 1 did not leave a draft").toBe("draft");
    expect(before.amount_due).toBe(CREATED_CENTS);

    // Discounts are not a column. The UI appends them as an extra line item
    // with a negative unit_amount, so the total is only ever the sum of the
    // lines — which is why a spec that asserts amount_due without also counting
    // the lines can miss a discount silently failing to persist.
    const res = await invokeFunction(signedIn, "manage-invoices", {
      action: "update",
      invoice_id: invoiceId,
      line_items: [
        { description: "Weekly service — E2E lifecycle", quantity: QTY, unit_amount: UNIT_CENTS },
        { description: "Loyalty discount", quantity: 1, unit_amount: DISCOUNT_CENTS },
      ],
    });
    expect(res.status, `updating the draft failed:\n  ${res.body.slice(0, 400)}`).toBe(200);

    const after = await readInvoice(signedIn, invoiceId);
    expect(after.amount_due, "the discount did not reach amount_due").toBe(EDITED_CENTS);
    expect(after.status, "editing a draft must not send it").toBe("draft");
    expect(after.stripe_invoice_id, "editing a draft reached out to Stripe").toBeNull();

    // Still nobody's debt. A draft that shows up in receivables is an invoice
    // the office chases a customer for without ever having sent it.
    expect(
      await receivableIds(signedIn, carried(journey.customerId, "the customer")),
      "an unsent draft is already being counted as owed",
    ).not.toContain(invoiceId);

    const items = await readLineItems(signedIn, invoiceId);
    expect(items.length, "the old line items were not replaced by the new set").toBe(2);
    expect(items.map((i) => i.amount)).toEqual([CREATED_CENTS, DISCOUNT_CENTS]);
  });

  test("3 — the office sends it, and sending does not move any money", async ({ signedIn }) => {
    const invoiceId = carried(journey.invoiceId, "the invoice");

    const before = await readInvoice(signedIn, invoiceId);
    expect(before.status, "step 2 did not leave an editable draft").toBe("draft");
    expect(before.amount_due).toBe(EDITED_CENTS);

    // 'finalize' against a row with no stripe_invoice_id is the DB-only send:
    // it stamps the invoice issued and nothing else. Worth being precise about
    // what that means — the office's "send" UI toasts "Invoice sent" off the
    // back of this call, but no email and no SMS leaves the building. The
    // invoice becoming receivable is the real product event here; delivery is a
    // separate, unexercised action (see the header).
    const res = await invokeFunction(signedIn, "manage-invoices", {
      action: "finalize",
      invoice_id: invoiceId,
    });
    expect(res.status, `finalize failed:\n  ${res.body.slice(0, 400)}`).toBe(200);
    expect((res.json as { success?: boolean } | null)?.success).toBe(true);

    const after = await readInvoice(signedIn, invoiceId);
    expect(after.status, "finalize did not move the invoice to sent").toBe("sent");

    // And now it is owed. This is the product event — the office's books moved
    // from "something we typed" to "something a customer owes us" — and it is
    // the state every ageing and balance calculation downstream reads.
    expect(
      await receivableIds(signedIn, carried(journey.customerId, "the customer")),
      "a sent invoice never entered receivables, so nobody will ever chase it",
    ).toContain(invoiceId);

    // Issuing an invoice is not a payment. If finalize ever started writing
    // amount_paid — or recomputing amount_due from a Stripe object that is not
    // there — the tenant's books would move without a cent changing hands.
    expect(after.amount_due, "sending the invoice changed what the customer owes").toBe(EDITED_CENTS);
    expect(after.amount_paid ?? 0, "sending the invoice recorded a payment").toBe(0);
    expect(after.stripe_invoice_id, "finalize created a Stripe invoice for a DB-only send").toBeNull();
  });

  test("4 — once sent, the amount the customer was quoted is frozen", async ({ signedIn }) => {
    const invoiceId = carried(journey.invoiceId, "the invoice");

    const before = await readInvoice(signedIn, invoiceId);
    expect(before.status, "step 3 did not leave a sent invoice").toBe("sent");

    // The customer is now holding a number. Re-pricing behind their back is the
    // failure this guard exists for: the CRM would say one thing, the document
    // they were sent another, and only a draft is ever re-synced to Stripe.
    // The correct path is void + reissue.
    const res = await invokeFunction(signedIn, "manage-invoices", {
      action: "update",
      invoice_id: invoiceId,
      line_items: [{ description: "Silently doubled", quantity: QTY, unit_amount: UNIT_CENTS * 2 }],
    });
    expect(res.status, `a sent invoice accepted new line items: ${res.body.slice(0, 300)}`).toBe(400);
    expect(res.body).toMatch(/no longer be edited/i);

    const after = await readInvoice(signedIn, invoiceId);
    expect(after.amount_due, "the refused edit changed the balance anyway").toBe(EDITED_CENTS);
    const items = await readLineItems(signedIn, invoiceId);
    expect(items.length, "the refused edit deleted the real line items").toBe(2);
    expect(items.map((i) => i.amount)).toEqual([CREATED_CENTS, DISCOUNT_CENTS]);
  });

  test("5 — the customer's link resolves to that customer and no one else", async ({ signedIn }) => {
    const customerId = carried(journey.customerId, "the customer");
    const invoiceId = carried(journey.invoiceId, "the invoice");

    // The row send_portal_email and send-document-sms both write, written
    // directly. See the header for why neither of those is called.
    const token = `e2e${randomUUID().replace(/-/g, "")}${randomUUID().replace(/-/g, "")}`;
    const row = await restInsert<{ id: string }>(signedIn, "client_portal_tokens", {
      customer_id: customerId,
      token,
      revoked: false,
      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    });
    registerRow("client_portal_tokens", row.id);
    journey.tokenRowId = row.id;
    journey.token = token;

    const boot = await portal(signedIn, { token, action: "bootstrap" });
    expect(boot.status, `a freshly minted link was refused: ${boot.body.slice(0, 300)}`).toBe(200);
    expect(boot.json.customer?.id, "the link resolved to the wrong customer").toBe(customerId);

    // The customer's own list is the first thing they see. The invoice the
    // office sent in step 3 has to be in it, at the money the office set in
    // step 2 — a link that resolves but shows nothing is the same outage as a
    // link that does not resolve.
    const list = await portal(signedIn, { token, action: "list_invoices" });
    expect(list.status, list.body.slice(0, 300)).toBe(200);
    const mine = (list.json.invoices as Array<{ id: string; status: string; amount_due: number }>).find(
      (i) => i.id === invoiceId,
    );
    expect(mine, "the invoice the office just sent is not in the customer's list").toBeTruthy();
    expect(mine!.status).toBe("sent");
    expect(mine!.amount_due, "the customer is shown a different balance than the office set").toBe(
      EDITED_CENTS,
    );
  });

  test("6 — the customer opens it and sees exactly what the office typed", async ({ signedIn }) => {
    const token = carried(journey.token, "the portal token");
    const invoiceId = carried(journey.invoiceId, "the invoice");
    const propertyId = carried(journey.propertyId, "the property");

    const res = await portal(signedIn, { token, action: "get_invoice", invoice_id: invoiceId });
    expect(res.status, `the customer could not open their own invoice: ${res.body.slice(0, 300)}`).toBe(200);

    const inv = res.json.invoice as InvoiceRow & { invoice_line_items: Array<{ amount: number }> };
    expect(inv.id).toBe(invoiceId);
    expect(inv.status).toBe("sent");
    expect(inv.invoice_number, "the customer cannot cite an invoice with no number").toBe(
      journey.invoiceNumber,
    );
    expect(inv.amount_due, "the customer is being shown a different total").toBe(EDITED_CENTS);

    // Both lines, discount included. A customer who sees the discounted total
    // but not the discount line has no way to check the arithmetic, and this is
    // the one place in the product where they can.
    expect(
      inv.invoice_line_items.map((i) => i.amount).sort((a, b) => b - a),
      "the discount line did not reach the customer",
    ).toEqual([CREATED_CENTS, DISCOUNT_CENTS]);

    // The service address, resolved through invoices.property_id. This lookup
    // used to read a location_id column that does not exist, so it silently
    // matched nothing and every portal invoice arrived with no address on it —
    // invisible in the response shape, obvious to a customer with two pools.
    expect(res.json.location, `no service address reached the portal for property ${propertyId}`).toBeTruthy();
    expect(res.json.location.address).toBe("1 Poolside Way");
    expect(res.json.location.city).toBe("Tampa");

    expect(res.json.customer?.name).toBe(journey.customerName);

    // `remaining` is what the Pay button charges. It is computed server-side
    // from two CENTS columns, and it is the number step 7 must not be able to
    // move.
    expect(res.json.computed?.remaining, "the portal computed a different balance").toBe(EDITED_CENTS);
    expect(res.json.computed?.is_paid).toBe(false);
  });

  test("7 — the customer tries to pay, and the charge is refused with nowhere to send it", async ({
    signedIn,
  }) => {
    const token = carried(journey.token, "the portal token");
    const invoiceId = carried(journey.invoiceId, "the invoice");

    const before = await readInvoice(signedIn, invoiceId);
    expect(before.status, "step 6 did not leave a sent, unpaid invoice").toBe("sent");

    // THE TERMINAL STEP, AND THE ONE THAT MUST NEVER TURN GREEN.
    //
    // This tenant cannot settle a card payment, so there is nowhere for this
    // money to go. A 200 here would mean the homeowner's card was charged onto
    // the PLATFORM account — the pool company's revenue landing in
    // OnePolerApp's balance, silently, with a receipt that looks perfectly
    // normal to everyone involved. That is the worst outcome this codebase can
    // produce, and it is what the fail-closed gate in _shared/stripe-connect.ts
    // exists to make impossible. The refusal is the product working.
    //
    // WHICH refusal is derived, not remembered. The gate has two closed states
    // — no account at all ('not_connected') and an account Stripe has not
    // finished verifying ('charges_disabled') — and this step used to name the
    // first outright. Onboarding the tenant moved it to the second and turned
    // a working gate into a red row. Both are read off the same two columns
    // connectedStripe() consults, so the expectation cannot drift from the
    // behaviour; what is asserted, either way, is that the charge was refused.
    const [company] = (await restSelect(
      signedIn,
      "companies?select=stripe_connect_account_id,connect_charges_enabled&limit=1",
    )) as Array<{ stripe_connect_account_id: string | null; connect_charges_enabled: boolean | null }>;
    const expectedCode = !company?.stripe_connect_account_id
      ? "not_connected"
      : company.connect_charges_enabled === true
        ? null
        : "charges_disabled";
    test.skip(
      expectedCode === null,
      `This tenant's Stripe account (${company?.stripe_connect_account_id}) has charges ENABLED. ` +
        `Attempting the charge would create a real PaymentIntent against a real account, so the ` +
        `journey stops here. Point the suite at a tenant that has not finished onboarding to ` +
        `exercise the refusal.`,
    );
    //
    // money.spec.ts already proves the gate holds across all eighteen money
    // endpoints, including this one with invoice_id omitted (which pins that
    // the gate runs before argument validation). This is not that sweep. This
    // is the last step of one real journey: a genuine, sent, unpaid invoice
    // that a customer is looking at right now, with a link that works.
    const res = await portal(signedIn, {
      token,
      action: "create_payment_intent",
      invoice_id: invoiceId,
      payment_method_type: "card",
    });

    expect(
      res.status,
      `the portal did not refuse a charge it has nowhere to settle: ${res.body.slice(0, 400)}`,
    ).toBe(409);
    // The code, not just the status: a bare 409 on this surface also means
    // "already_subscribed" or "not_declinable". The UI branches on the code, so
    // losing it turns a fixable state into an unexplained error.
    expect(res.json.code, `the refusal carried no code the UI can act on: ${res.body.slice(0, 300)}`).toBe(
      expectedCode,
    );

    // Nothing chargeable may come back with the refusal. A client_secret is a
    // live, confirmable intent; handing one back alongside a 409 would mean the
    // gate refused in words only.
    expect(res.body, "the refusal handed back a confirmable payment intent").not.toMatch(
      /client_secret|"payment_intent"|pi_[A-Za-z0-9]/,
    );

    // The homeowner is not told their pool company has not finished onboarding.
    // Deliberate: it is the vendor's problem to fix, not a fact about the
    // vendor to publish to their customers.
    expect(
      res.json.error,
      "the homeowner-facing refusal leaks the vendor's onboarding status",
    ).not.toMatch(/stripe|onboard/i);

    // And the books did not move. This is the assertion that would catch a
    // future refactor that optimistically marks an invoice paid before the
    // charge settles.
    const after = await readInvoice(signedIn, invoiceId);
    expect(after.amount_paid ?? 0, "a refused charge recorded a payment").toBe(0);
    expect(after.amount_due, "a refused charge changed what is owed").toBe(EDITED_CENTS);
    expect(after.status, "a refused charge changed the invoice status").toBe("sent");

    const payments = await restSelect(signedIn, `payments?select=id&invoice_id=eq.${invoiceId}`);
    expect(payments, "a refused charge wrote a payments row").toEqual([]);
  });
});

/**
 * The link is the only credential the customer half has.
 *
 * client-portal runs verify_jwt=false against a service-role client, so RLS is
 * not in play at all: the token row, and the explicit customer_id filter it
 * resolves to, are the entire authentication and authorization story for an
 * endpoint the whole internet can POST to.
 *
 * admin.spec.ts covers these mechanics generically. These run against the
 * invoice the journey above just put in front of a real customer, with a second
 * customer created here on purpose — so the cross-customer case is a fact about
 * two known rows rather than a search of the tenant that skips when it finds no
 * suitable pair. A skip here would report green while guarding nothing.
 */
test.describe("the link the customer was given", () => {
  test("8 — a garbage, revoked or expired link opens nothing", async ({ signedIn }) => {
    const token = carried(journey.token, "the portal token");
    const invoiceId = carried(journey.invoiceId, "the invoice");
    const tokenRowId = carried(journey.tokenRowId, "the portal token row");

    const junk = await portal(signedIn, {
      token: randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, ""),
      action: "get_invoice",
      invoice_id: invoiceId,
    });
    expect(junk.status, `a fabricated link resolved: ${junk.body.slice(0, 300)}`).toBe(401);
    expect(junk.body).toMatch(/Invalid or expired link/i);
    expect(junk.body, "the refusal leaked the invoice anyway").not.toMatch(/amount_due|"customer"/);

    // Revocation is how a link that was forwarded, or mailed to the wrong
    // address, gets shut off after the fact.
    const revoke = await restWrite(signedIn, "PATCH", `client_portal_tokens?id=eq.${tokenRowId}`, {
      revoked: true,
    });
    expect(revoke.status, `could not revoke the token: ${revoke.body.slice(0, 200)}`).toBeLessThan(400);
    const revoked = await portal(signedIn, { token, action: "get_invoice", invoice_id: invoiceId });
    expect(revoked.status, `a revoked link still opened the invoice: ${revoked.body.slice(0, 300)}`).toBe(401);

    // Un-revoking proves that 401 came from the flag and not from something
    // incidental about the row — without this, a portal that refused
    // unconditionally would pass every assertion above.
    await restWrite(signedIn, "PATCH", `client_portal_tokens?id=eq.${tokenRowId}`, { revoked: false });
    const restored = await portal(signedIn, { token, action: "get_invoice", invoice_id: invoiceId });
    expect(restored.status, `un-revoking did not restore access: ${restored.body.slice(0, 300)}`).toBe(200);

    // Expiry is the second shut-off, and the only one a mailed link ages into.
    const expire = await restWrite(signedIn, "PATCH", `client_portal_tokens?id=eq.${tokenRowId}`, {
      expires_at: new Date(Date.now() - 60_000).toISOString(),
    });
    expect(expire.status, `could not expire the token: ${expire.body.slice(0, 200)}`).toBeLessThan(400);
    const expired = await portal(signedIn, { token, action: "get_invoice", invoice_id: invoiceId });
    expect(expired.status, `an expired link still opened the invoice: ${expired.body.slice(0, 300)}`).toBe(401);
    expect(expired.body, "the refusal leaked the invoice anyway").not.toMatch(/amount_due/);

    await restWrite(signedIn, "PATCH", `client_portal_tokens?id=eq.${tokenRowId}`, {
      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    });
  });

  test("9 — the neighbour's link cannot open this customer's invoice", async ({ signedIn }) => {
    const invoiceId = carried(journey.invoiceId, "the invoice");
    const customerId = carried(journey.customerId, "the customer");

    const neighbour = await restInsert<{ id: string }>(signedIn, "customers", {
      name: `E2E Lifecycle Neighbour ${Date.now()}`,
      status: "active",
    });
    registerRow("customers", neighbour.id);
    journey.neighborCustomerId = neighbour.id;

    const token = `e2e${randomUUID().replace(/-/g, "")}${randomUUID().replace(/-/g, "")}`;
    const row = await restInsert<{ id: string }>(signedIn, "client_portal_tokens", {
      customer_id: neighbour.id,
      token,
      revoked: false,
      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    });
    registerRow("client_portal_tokens", row.id);
    journey.neighborTokenRowId = row.id;
    journey.neighborToken = token;

    // Positive control: this link is real and works, for its own customer. It
    // is what makes the 404 below attributable to ownership rather than to a
    // token that was never valid.
    const boot = await portal(signedIn, { token, action: "bootstrap" });
    expect(boot.status, `the neighbour's own link was refused: ${boot.body.slice(0, 300)}`).toBe(200);
    expect(boot.json.customer?.id).toBe(neighbour.id);
    expect(boot.json.customer?.id, "two customers resolved to the same identity").not.toBe(customerId);

    // Both customers belong to the same company, so the tenant fence is no help
    // here at all — every portal read is scoped `.eq("customer_id", ...)` and
    // that filter is the ONLY thing standing between a valid link plus a
    // guessed invoice id and one homeowner reading another's balance, address
    // and line items.
    const res = await portal(signedIn, { token, action: "get_invoice", invoice_id: invoiceId });
    expect(
      res.status,
      `one customer's link opened another customer's invoice: ${res.body.slice(0, 300)}`,
    ).toBe(404);
    expect(res.body).toMatch(/Invoice not found/i);
    expect(res.body, "the 404 handed over the invoice anyway").not.toMatch(/amount_due|invoice_number/);

    // Nor may it appear in their list, which needs no guessed id at all.
    const list = await portal(signedIn, { token, action: "list_invoices" });
    expect(list.status, list.body.slice(0, 300)).toBe(200);
    expect(
      (list.json.invoices as Array<{ id: string }>).map((i) => i.id),
      "another customer's invoice appeared in the neighbour's list",
    ).not.toContain(invoiceId);
  });
});
