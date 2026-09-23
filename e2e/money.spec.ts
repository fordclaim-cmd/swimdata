import { test, expect, hasCreds } from "./fixtures/auth";
import { invokeFunction, restSelect, projectUrl } from "./fixtures/api";
import type { Page } from "@playwright/test";

/**
 * The money surface: who can take a homeowner's card, and where it lands.
 *
 * This product has TWO Stripe integrations and they must never be confused:
 *
 *   (A) a homeowner pays a pool company — must settle into THAT company's
 *       connected account, via Stripe Connect;
 *   (B) a pool company pays OnePolerApp for the SaaS — settles into the
 *       platform account, via create-subscription-checkout.
 *
 * Before Connect existed here, (A) ran on the platform key: every tenant's
 * customer payments landed in our account. The fix is a fail-closed gate — no
 * connected account means no Stripe client at all, so there is no code path
 * that charges a card without a destination. The gate answers HTTP 409 with a
 * machine-readable `code`.
 *
 * THE 409 IS THE ASSERTION. If the gate were replaced with a plain
 * `new Stripe(key)`, every one of these endpoints would answer 200 with a
 * perfectly valid checkout URL — pointing at the platform account — and a suite
 * that only checked for "no failed requests" would stay green while homeowners'
 * money was misrouted. So each test below pins the status AND the code: a bare
 * 409 also means "already_subscribed" or "no_subscription", which are unrelated
 * conditions on the very same money surface.
 *
 * ─── THE GATE HAS THREE STATES, NOT TWO ────────────────────────────────────
 *
 * This file used to hardcode `code === 'not_connected'`, because the test
 * tenant had stripe_connect_account_id = null and nothing here calls
 * connect-onboarding action:'start'. Someone then onboarded the tenant by hand
 * and sixteen assertions went red — not because the gate broke, but because it
 * moved to its SECOND fail-closed state and the tests only knew about the
 * first. Sixteen red rows for working code is how a suite gets ignored.
 *
 * _shared/stripe-connect.ts refuses in two distinct ways, and they are not
 * interchangeable:
 *
 *   no stripe_connect_account_id            -> 409 not_connected
 *   account, connect_charges_enabled false  -> 409 charges_disabled
 *   account, charges enabled                -> no refusal; money moves
 *
 * So the expected code is DERIVED, per test, from the same two columns
 * `connectedStripe` itself reads — not asserted from memory. That keeps the
 * assertion exact (a gate that answered not_connected while an account exists
 * would have stopped consulting charges_enabled, and fails here), keeps it
 * honest as the tenant's onboarding progresses, and restores full
 * `not_connected` coverage the instant this suite is pointed at a tenant with
 * no Connect account.
 *
 * THE REFUSAL IS STILL THE ASSERTION. Both codes mean the same thing about
 * money: there is no Stripe client, so there is no code path that charges a
 * card. What changed is which sentence the office is shown, and the UI branches
 * on the code to decide between "connect an account" and "Stripe is still
 * verifying you".
 *
 * The third state is the dangerous one for a TEST, not for a user: with charges
 * enabled these endpoints succeed, open real Checkout sessions and charge real
 * cards.
 *
 * ─── THIS FILE USES TWO TENANTS, AND THAT IS THE POINT ─────────────────────
 *
 * Deriving the expected code kept the assertions honest, but it could still be
 * satisfied vacuously. On 2026-08-27 somebody completed Connect onboarding for
 * the shared test tenant, the gate moved into its third state, and every test
 * here that drives a charge skipped itself rather than charge a real card. The
 * run was green. Nothing in CI proved that a tenant without Connect cannot
 * charge a homeowner — which is the single most important assertion in this
 * suite — and the only thing that said so was one deliberately red canary.
 *
 * A precondition the suite depends on cannot be a checkbox somebody can tick in
 * the Stripe dashboard. So the fail-closed half now runs against its OWN
 * tenant:
 *
 *   signedIn                (E2E_EMAIL)           the shared test tenant. May
 *                                                 be onboarded or not; used for
 *                                                 everything whose answer does
 *                                                 not depend on the gate —
 *                                                 platform billing, webhook
 *                                                 signatures, re-pricing,
 *                                                 manual refunds.
 *   signedInWithoutConnect  (E2E_NOCONNECT_EMAIL) owner of a SECOND company
 *                                                 that has never completed
 *                                                 onboarding. Every refusal
 *                                                 below runs here, so
 *                                                 `not_connected` coverage is
 *                                                 exercised on every run rather
 *                                                 than whenever the shared
 *                                                 tenant happens to be
 *                                                 unconfigured.
 *
 * The expectation stays DERIVED — that tenant could reach `charges_disabled` if
 * someone half-onboards it, and both codes are equally fail-closed — but a
 * charges-ENABLED reading there is now a test failure, not a skip. See
 * `requireFailClosed`, and the two canaries in "reading other tenants' money"
 * that make an unconfigured or onboarded fail-closed tenant impossible to miss.
 *
 * Nothing here calls connect-onboarding action:'start' — that creates a real
 * connected account and cannot be undone.
 */

/** The two ways the gate says no. Both are fail-closed; neither moves money. */
type RefusalCode = "not_connected" | "charges_disabled";

interface GateState {
  accountId: string | null;
  chargesEnabled: boolean;
  /** The code the gate must answer with, or null when the gate is open. */
  expected: RefusalCode | null;
}

/**
 * What this tenant's gate must do, read from the columns the gate reads.
 *
 * Deliberately the DB row and not connect-onboarding's `status` action: status
 * asks Stripe live and writes the answer back, so using it here would let the
 * expectation and the behaviour drift apart mid-test, and would make every
 * assertion in this file depend on a Stripe round-trip.
 */
async function gateState(page: Page): Promise<GateState> {
  const [row] = (await restSelect(
    page,
    "companies?select=stripe_connect_account_id,connect_charges_enabled&limit=1",
  )) as Array<{ stripe_connect_account_id: string | null; connect_charges_enabled: boolean | null }>;

  const accountId = row?.stripe_connect_account_id ?? null;
  const chargesEnabled = row?.connect_charges_enabled === true;
  return {
    accountId,
    chargesEnabled,
    expected: !accountId ? "not_connected" : !chargesEnabled ? "charges_disabled" : null,
  };
}

/**
 * The fail-closed tenant must still be fail-closed. FAIL, do not skip.
 *
 * This used to be `skipIfChargesEnabled`, and the skip is what let the coverage
 * vanish: the tenant was onboarded, six tests reported themselves skipped, and
 * a green run meant nothing. `signedInWithoutConnect` points at a company that
 * exists in order to have no connected account, so charges being enabled there
 * is not a legitimate deployment state — it is the finding.
 *
 * Called before any charge endpoint is driven, which also matters: against a
 * charges-enabled account these calls open real Checkout sessions.
 */
function requireFailClosed(gate: GateState): void {
  expect(
    { accountId: gate.accountId, chargesEnabled: gate.chargesEnabled, refusesWith: gate.expected },
    `The fail-closed tenant (E2E_NOCONNECT_EMAIL) has Stripe account ${gate.accountId} with ` +
      `charges ENABLED, so it has no fail-closed path left and driving these endpoints against ` +
      `it would open real Checkout sessions. Nothing in this run proves a tenant without Connect ` +
      `cannot charge a homeowner. Point E2E_NOCONNECT_* at a company that has not completed ` +
      `onboarding — see e2e/provision-test-no-connect.sql.`,
  ).toMatchObject({ refusesWith: expect.stringMatching(/^(not_connected|charges_disabled)$/) });
}

/** 409 + the code this tenant's state demands. Both halves matter — see the header. */
function expectConnectRefusal(
  res: { status: number; body: string; json: unknown },
  where: string,
  expected: RefusalCode,
) {
  const code = (res.json as { code?: string } | null)?.code;
  expect(
    res.status,
    `${where} did not refuse without a usable Stripe Connect account — it answered ${res.status}:\n  ${res.body.slice(0, 400)}`,
  ).toBe(409);
  expect(
    code,
    `${where} refused, but with code "${code}" where this tenant's state demands "${expected}". ` +
      `A gate that stops distinguishing the two states shows the office the wrong instruction:\n  ${res.body.slice(0, 400)}`,
  ).toBe(expected);
}

interface InvoiceRow {
  id: string;
  amount_due: number;
  amount_paid: number;
  status: string;
  customer_id: string;
}

/**
 * An invoice that can still take a payment.
 *
 * amount_due and amount_paid are CENTS despite lacking the `_cents` suffix
 * every other money column here uses, so the balance is computed, not read.
 *
 * The statuses are the office's payable list (OFFICE_PAYABLE_INVOICE_STATUSES in
 * supabase/functions/_shared/invoice-payable.ts, written out because specs do
 * not import from supabase/functions). auto_charge and collect_payment refuse
 * anything else as invoice_not_payable BEFORE the first Stripe access, so a
 * refunded invoice with a balance, possible since IP-05, would never reach the
 * Connect refusal the tests below assert.
 */
async function invoiceWithBalance(page: Page): Promise<InvoiceRow | null> {
  const rows = (await restSelect(
    page,
    "invoices?select=id,amount_due,amount_paid,status,customer_id&limit=50",
  )) as InvoiceRow[];
  return (
    rows.find(
      (r) =>
        ["draft", "sent", "partial", "partially_refunded"].includes(r.status) &&
        (r.amount_due || 0) - (r.amount_paid || 0) > 0,
    ) ?? null
  );
}

/** Re-read the money columns, to prove a refusal moved nothing. */
async function invoiceMoney(page: Page, id: string) {
  const [row] = (await restSelect(
    page,
    `invoices?select=amount_due,amount_paid,status&id=eq.${id}`,
  )) as Array<{ amount_due: number; amount_paid: number; status: string }>;
  return row;
}

/**
 * The project's REST/Functions origin, derived from the session key the app
 * itself wrote (`sb-<ref>-auth-token`).
 *
 * Needed because three of the endpoints under test are deliberately
 * UNauthenticated — both Stripe webhooks and the client portal run with
 * verify_jwt=false, so anyone on the internet can POST to them, and sending a
 * staff token would test something no attacker would ever send.
 */
async function projectOrigin(page: Page): Promise<string> {
  // Observed from a real request rather than rebuilt from the session key.
  // `https://${ref}.supabase.co` is right today and silently wrong behind a
  // custom domain — the anonymous POSTs below would then be probing a host the
  // app never talks to and passing for the wrong reason.
  return projectUrl(page);
}

/** POST with no credentials at all, the way the public internet reaches these. */
async function postAnonymously(
  page: Page,
  fn: string,
  opts: { data: unknown; headers?: Record<string, string> },
) {
  const res = await page.request.post(`${await projectOrigin(page)}/functions/v1/${fn}`, {
    headers: { "Content-Type": "application/json", ...(opts.headers ?? {}) },
    data: opts.data,
    failOnStatusCode: false,
  });
  return { status: res.status(), body: await res.text() };
}

/**
 * Seed and remove a row through PostgREST, with the signed-in session.
 *
 * restSelect only reads, and two of the refusals below cannot be reached at all
 * without a row to refuse against — an unattended charge needs a saved card, a
 * deposit needs a quote worth something. Both seeds are torn down in the same
 * test. Going through the user's own session keeps RLS and the tenant fence in
 * force, so nothing here can write outside the test company.
 */
async function restHeaders(page: Page): Promise<Record<string, string>> {
  const token = await page.evaluate(() => {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !/^sb-.+-auth-token$/.test(k)) continue;
      const v = JSON.parse(localStorage.getItem(k) ?? "{}");
      const t = v?.access_token ?? v?.currentSession?.access_token;
      if (typeof t === "string") return t;
    }
    return null;
  });
  if (!token) throw new Error("No Supabase session in localStorage — is the fixture signed in?");

  // The anon key is not a secret — it rides on every request the app makes —
  // but it is not in the repo either, so it is observed rather than guessed.
  const seen = page.waitForRequest(
    (r) => /\/rest\/v1\//.test(r.url()) && !!r.headers()["apikey"],
    { timeout: 20_000 },
  );
  await page.goto("/customers");
  return { Authorization: `Bearer ${token}`, apikey: (await seen).headers()["apikey"] };
}

async function restInsert<T>(page: Page, table: string, row: unknown): Promise<T> {
  const res = await page.request.post(`${await projectOrigin(page)}/rest/v1/${table}`, {
    headers: {
      ...(await restHeaders(page)),
      "Content-Type": "application/json",
      Prefer: "return=representation",
    },
    data: row,
    failOnStatusCode: false,
  });
  const body = await res.text();
  if (!res.ok()) {
    throw new Error(`could not seed ${table}: ${res.status()} ${body.slice(0, 300)}`);
  }
  return (JSON.parse(body) as T[])[0];
}

async function restDelete(page: Page, table: string, id: string): Promise<void> {
  const res = await page.request.delete(
    `${await projectOrigin(page)}/rest/v1/${table}?id=eq.${id}`,
    { headers: await restHeaders(page), failOnStatusCode: false },
  );
  // Loud, because a seed left behind accumulates one row per CI run.
  expect(res.ok(), `seeded ${table} row ${id} was left behind: ${res.status()}`).toBe(true);
}

test.describe("Stripe Connect gating — a homeowner's card", () => {
  test("the deployment is on a TEST Stripe key", async ({ signedIn }) => {
    // check_stripe is the one action that deliberately bypasses the Connect
    // proxy and probes the PLATFORM key directly. Pinning mode==='test' is a
    // live guard against a production key reaching the e2e deployment — the
    // alternative way to discover that is by charging a real card.
    //
    // Note the confusable shape: `connected: true` here means "the platform key
    // works", NOT "this tenant can take payments". Everything below asserts the
    // second thing, and it is false.
    const res = await invokeFunction(signedIn, "manage-invoices", { action: "check_stripe" });
    const json = res.json as { connected?: boolean; mode?: string } | null;

    expect(res.status, res.body.slice(0, 300)).toBe(200);
    expect(json?.connected, `platform Stripe key is not usable: ${res.body.slice(0, 300)}`).toBe(true);
    expect(
      json?.mode,
      "the e2e deployment is pointed at a LIVE Stripe key — a test run could charge a real card",
    ).toBe("test");
  });

  test("collect_payment by card or ACH is refused, not routed to the platform", async ({ signedInWithoutConnect }) => {
    const gate = await gateState(signedInWithoutConnect);
    requireFailClosed(gate);

    const inv = await invoiceWithBalance(signedInWithoutConnect);
    if (!inv) test.skip(true, "No invoice on this account has an outstanding balance");

    const before = await invoiceMoney(signedInWithoutConnect, inv!.id);

    // The main homeowner-charging path in the app. On the checkout branch the
    // refusal is thrown by the first property access on `stripe`, before any
    // Stripe network call and before anything is written — so this creates
    // nothing here and nothing in Stripe.
    for (const method of ["card", "ach"] as const) {
      const res = await invokeFunction(signedInWithoutConnect, "manage-invoices", {
        action: "collect_payment",
        method,
        allocations: [{ invoice_id: inv!.id, amount_cents: 1 }],
        origin: "http://localhost:8080",
      });
      expectConnectRefusal(res, `collect_payment method="${method}"`, gate.expected!);

      // A checkout URL would be the regression: it means a card form opened
      // against an account we cannot pay out from.
      expect(
        /checkout\.stripe\.com|"url"/.test(res.body),
        `the ${method} refusal still handed back a payment URL:\n  ${res.body.slice(0, 300)}`,
      ).toBe(false);
    }

    const after = await invoiceMoney(signedInWithoutConnect, inv!.id);
    expect(after, "a refused charge changed the invoice").toEqual(before);
  });

  test("creating a non-draft invoice refuses before writing a half-made row", async ({ signedInWithoutConnect }) => {
    // invoices.spec covers create with draft_only:true, which by design never
    // touches Stripe — so the covered path is the one that cannot regress into
    // a mis-routed charge. This is the other one: it creates a Stripe Customer
    // and a Stripe Invoice, and the local insert sits AFTER both.
    const gate = await gateState(signedInWithoutConnect);
    requireFailClosed(gate);

    const customers = (await restSelect(signedInWithoutConnect, "customers?select=id&limit=1")) as Array<{ id: string }>;
    const customerId = customers[0]?.id;
    if (!customerId) test.skip(true, "No customers on this account");

    const marker = `E2E connect-gate ${Date.now()}`;
    const res = await invokeFunction(signedInWithoutConnect, "manage-invoices", {
      action: "create",
      customer_id: customerId,
      line_items: [{ description: marker, quantity: 1, unit_amount: 1 }],
      description: marker,
    });
    expectConnectRefusal(res, "manage-invoices create (non-draft)", gate.expected!);

    // The second assertion is the one that catches a future reordering: if the
    // insert ever moves above the Stripe calls, the tenant is left holding an
    // invoice that exists here and nowhere in Stripe.
    const orphans = await restSelect(
      signedInWithoutConnect,
      `invoices?select=id&description=eq.${encodeURIComponent(marker)}`,
    );
    expect(orphans, "the refused create still wrote an invoice row").toEqual([]);
  });

  test("collect-deposit refuses the largest single payment this product takes", async ({ signedInWithoutConnect }) => {
    // Quote deposits are the biggest one-off homeowner charges here, and
    // collect-deposit is the only function that calls connectedStripe()
    // directly rather than through manage-invoices' lazy proxy. Two mechanisms,
    // one contract — both must answer 409 + code.
    //
    // The quote is created here rather than borrowed. The charge is derived
    // from amount_total, and a zero-value quote throws "Nothing to charge"
    // BEFORE the gate — so running against the tenant's existing quote (which
    // is worth nothing) would report green while asserting nothing at all.
    const gate = await gateState(signedInWithoutConnect);
    requireFailClosed(gate);

    const customers = (await restSelect(signedInWithoutConnect, "customers?select=id&limit=1")) as Array<{ id: string }>;
    const customerId = customers[0]?.id;
    if (!customerId) test.skip(true, "No customers on this account");

    const quote = await restInsert<{ id: string }>(signedInWithoutConnect, "quotes", {
      customer_id: customerId,
      status: "draft",
      subtotal_cents: 50_000,
      amount_total: 50_000,
    });

    try {
      const res = await invokeFunction(signedInWithoutConnect, "collect-deposit", {
        quote_id: quote.id,
        amount_cents: 100,
      });
      expectConnectRefusal(res, "collect-deposit", gate.expected!);
      expect(
        res.body,
        "the refusal still handed back a deposit checkout URL",
      ).not.toMatch(/checkout\.stripe\.com/);
    } finally {
      await restDelete(signedInWithoutConnect, "quotes", quote.id);
    }
  });

  test("a technician cannot originate a deposit charge at all", async ({ signedInAsTech }) => {
    // "Only admins/managers may originate a charge against a quote" is an
    // authorization rule with no test behind it. It runs before the quote is
    // even read, so a junk id is enough — and a technician must never learn
    // whether it exists.
    const res = await invokeFunction(signedInAsTech, "collect-deposit", {
      quote_id: "00000000-0000-0000-0000-000000000000",
      amount_cents: 100,
    });
    expect(res.status, `a technician reached collect-deposit: ${res.body.slice(0, 300)}`).toBe(403);
    expect(res.body).toMatch(/not authorized/i);
  });

  test("the public client portal refuses, and does not name Stripe to a homeowner", async ({ signedInWithoutConnect }) => {
    // The widest-reachable money endpoint in the deployment: verify_jwt=false,
    // authenticated only by a link token. Every money action opens with
    // getStripe(customerId) BEFORE argument validation, so the refusal is the
    // first thing that happens.
    //
    // The token row is written directly and torn down again. It is NOT minted
    // through send_portal_email: that action rotates the customer's real token
    // — invalidating any link they already hold — and sends them a branded
    // email. A row insert reaches neither the customer nor their inbox.
    const gate = await gateState(signedInWithoutConnect);
    requireFailClosed(gate);

    const customers = (await restSelect(signedInWithoutConnect, "customers?select=id&limit=1")) as Array<{ id: string }>;
    const customerId = customers[0]?.id;
    if (!customerId) test.skip(true, "No customers on this account");

    const seeded = await restInsert<{ id: string; token: string }>(
      signedInWithoutConnect,
      "client_portal_tokens",
      {
        customer_id: customerId,
        token: `e2e-${crypto.randomUUID()}`,
        revoked: false,
        expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
      },
    );

    try {
      // invoice_id is omitted deliberately. Its 400 sits AFTER getStripe, so a
      // 409 here also pins the ordering: the gate runs before validation, which
      // is what makes it impossible to reach Stripe with a crafted payload.
      const res = await postAnonymously(signedInWithoutConnect, "client-portal", {
        data: { token: seeded.token, action: "create_payment_intent" },
      });
      const json = JSON.parse(res.body) as { error?: string; code?: string };

      expect(res.status, `client-portal answered ${res.status}: ${res.body.slice(0, 300)}`).toBe(409);
      // The code travels all the way out to the homeowner's browser even though
      // the MESSAGE is deliberately vague, because the portal branches on it to
      // decide whether to offer the pay button at all.
      expect(json.code, `client-portal answered ${res.body.slice(0, 300)}`).toBe(gate.expected!);
      // The vagueness is the contract, not sloppiness: a homeowner should not
      // be told their vendor has not finished onboarding. A refactor that
      // flattens this into a raw Stripe error breaks a deliberate decision.
      expect(
        json.error,
        "the homeowner-facing message leaks the vendor's onboarding status",
      ).not.toMatch(/stripe|onboard/i);
      expect(res.body).not.toMatch(/invoice_id required/);
    } finally {
      await restDelete(signedInWithoutConnect, "client_portal_tokens", seeded.id);
    }
  });

  test("an unattended charge against a saved card refuses too", async ({ signedInWithoutConnect }) => {
    // auto_charge and collect_payment method='saved' are the two off_session
    // paths — a card charged with no human present, the highest blast radius on
    // this surface. As the tenant stands they bail out earlier with "no autopay
    // payment method found", so there is currently NO evidence at all that they
    // refuse without Connect.
    //
    // One seeded row buys that evidence. Because the proxy throws on the first
    // property access, the Stripe ids never leave the function — they can be
    // fiction. The row is deleted in a finally: one row per CI run accumulating
    // is a defect.
    const gate = await gateState(signedInWithoutConnect);
    requireFailClosed(gate);

    const inv = await invoiceWithBalance(signedInWithoutConnect);
    if (!inv) test.skip(true, "No invoice on this account has an outstanding balance");

    const pm = await restInsert<{ id: string }>(signedInWithoutConnect, "customer_payment_methods", {
      customer_id: inv!.customer_id,
      stripe_customer_id: "cus_e2e_never_reaches_stripe",
      stripe_payment_method_id: "pm_e2e_never_reaches_stripe",
      payment_type: "card",
      autopay_enabled: true,
    });

    try {
      const before = await invoiceMoney(signedInWithoutConnect, inv!.id);

      const auto = await invokeFunction(signedInWithoutConnect, "manage-invoices", {
        action: "auto_charge",
        invoice_id: inv!.id,
      });
      expectConnectRefusal(auto, "auto_charge", gate.expected!);

      const saved = await invokeFunction(signedInWithoutConnect, "manage-invoices", {
        action: "collect_payment",
        method: "saved",
        payment_method_id: pm.id,
        allocations: [{ invoice_id: inv!.id, amount_cents: 1 }],
      });
      expectConnectRefusal(saved, 'collect_payment method="saved"', gate.expected!);

      const after = await invoiceMoney(signedInWithoutConnect, inv!.id);
      expect(after, "a refused off_session charge still moved the books").toEqual(before);
    } finally {
      await restDelete(signedInWithoutConnect, "customer_payment_methods", pm.id);
    }
  });

  test("a draft that cannot be charged stays a draft", async ({ signedInWithoutConnect }) => {
    // manage-invoices issues a draft (moves it to sent) before it creates any
    // Stripe object that can move its money, so that a draft with a Checkout
    // session or an ACH debit in flight can't be deleted (IP-04). That promotion
    // must come AFTER the Connect gate: a tenant that cannot take card payments
    // is refused with its draft untouched, not left with it sent.
    //
    // The customer has no email, so the Checkout branch makes no Stripe
    // customer lookup and reaches the issuing step itself. Every row is seeded
    // here and removed in the finally; the Stripe ids are fiction because the
    // gate refuses before any of them leaves the function.
    const page = signedInWithoutConnect;
    const gate = await gateState(page);
    requireFailClosed(gate);

    const customer = await restInsert<{ id: string }>(page, "customers", {
      name: `e2e draft stays draft ${Date.now().toString(36)}`,
    });
    let invoiceId: string | null = null;
    let methodId: string | null = null;
    try {
      const inv = await restInsert<{ id: string }>(page, "invoices", {
        customer_id: customer.id,
        status: "draft",
        amount_due: 500,
        description: "e2e: a refused charge leaves a draft a draft",
        notes: "Seeded by e2e/money.spec.ts; deleted by the same test.",
      });
      invoiceId = inv.id;
      const pm = await restInsert<{ id: string }>(page, "customer_payment_methods", {
        customer_id: customer.id,
        stripe_customer_id: "cus_e2e_never_reaches_stripe",
        stripe_payment_method_id: "pm_e2e_never_reaches_stripe",
        payment_type: "ach",
        autopay_enabled: true,
      });
      methodId = pm.id;

      const attempts: Array<{ where: string; body: Record<string, unknown> }> = [
        ...(["card", "ach"] as const).map((method) => ({
          where: `collect_payment method="${method}"`,
          body: { action: "collect_payment", method, allocations: [{ invoice_id: inv.id, amount_cents: 100 }] },
        })),
        {
          where: 'collect_payment method="saved"',
          body: {
            action: "collect_payment",
            method: "saved",
            payment_method_id: pm.id,
            allocations: [{ invoice_id: inv.id, amount_cents: 100 }],
          },
        },
        { where: "auto_charge", body: { action: "auto_charge", invoice_id: inv.id } },
      ];
      for (const { where, body } of attempts) {
        const res = await invokeFunction(page, "manage-invoices", body);
        expectConnectRefusal(res, where, gate.expected!);
        expect(
          await invoiceMoney(page, inv.id),
          `${where} was refused but left the draft changed`,
        ).toMatchObject({ status: "draft", amount_paid: 0 });
      }
    } finally {
      if (methodId) await restDelete(page, "customer_payment_methods", methodId);
      if (invoiceId) await restDelete(page, "invoices", invoiceId);
      await restDelete(page, "customers", customer.id);
    }
  });
});

test.describe("Stripe Connect gating — reading other tenants' money", () => {
  test("platform-wide payout and charge reads hand back nothing, not someone else's books", async ({
    signedInWithoutConnect,
  }) => {
    // This asserts the FAIL-CLOSED branch: a tenant without Connect gets empty
    // collections and a `connect_required` marker.
    //
    // It was hardcoded to that branch, so when the SHARED test tenant completed
    // Connect onboarding (2026-08-27) it failed with "did not report why it is
    // empty" -- the gate correctly did not fire and the test read that as a
    // leak. The first fix was a skip, which traded a false red for no coverage
    // at all. The real fix is the fixture: this runs against a tenant that has
    // no connected account by construction, so the branch is exercised on every
    // run rather than whenever the shared tenant happens to be unconfigured.
    //
    // Note this endpoint gates on connect_charges_enabled alone, not on the
    // account id -- so it fires in BOTH fail-closed states.
    const gate = await gateState(signedInWithoutConnect);
    requireFailClosed(gate);
    // These four read the PLATFORM Stripe account, which still holds every
    // tenant's legacy charges — amounts, customer names, payout schedules —
    // with no company_id to filter on. The gate answers 200 with empty
    // collections and a `connect_required` marker.
    //
    // invoices.spec's "payout and charge views degrade honestly" asserts only
    // that nothing 4xx'd, which passes identically whether the gate fires or
    // the endpoint returns another company's financials. This is the missing
    // half: that the collections are EMPTY.
    for (const action of ["list_payouts", "list_charges"]) {
      const res = await invokeFunction(signedInWithoutConnect, "manage-invoices", { action });
      const json = res.json as { error?: string; payouts?: unknown; charges?: unknown } | null;

      expect(res.status, `${action}: ${res.body.slice(0, 300)}`).toBe(200);
      expect(json?.error, `${action} did not report why it is empty`).toBe("connect_required");
      // Arrays, not just falsy: a populated array is the leak this guards.
      expect(json?.payouts, `${action} leaked payouts`).toEqual([]);
      expect(json?.charges, `${action} leaked charges`).toEqual([]);
    }

    // The detail reads take an id, but the gate returns before it is read — so
    // a junk id proves the block is on the action, not on the lookup.
    for (const action of ["get_payout_detail", "get_charge_detail"]) {
      const res = await invokeFunction(signedInWithoutConnect, "manage-invoices", {
        action,
        payout_id: "po_e2e_not_ours",
        charge_id: "ch_e2e_not_ours",
      });
      expect(res.status, `${action}: ${res.body.slice(0, 300)}`).toBe(200);
      expect((res.json as { error?: string } | null)?.error).toBe("connect_required");
    }
  });

  test("refunding a charge we never recorded is refused on ownership, not on Connect", async ({
    signedInWithoutConnect,
  }) => {
    // refund_charge once refunded whatever charge_id the body named, applying
    // the company filter only AFTER the money moved. Combined with an unscoped
    // list_charges that was an enumerate-then-refund path into another tenant's
    // revenue. The fix is a DB ownership lookup against `payments`.
    //
    // 404, deliberately indistinguishable from "no such charge": confirming a
    // charge exists but belongs to someone else is itself a disclosure. And
    // NOT 409 — a 409 here would mean the ownership check moved back behind
    // the Stripe call.
    const res = await invokeFunction(signedInWithoutConnect, "manage-invoices", {
      action: "refund_charge",
      charge_id: `ch_e2e_${Date.now()}`,
    });

    expect(res.status, `refund_charge answered ${res.status}: ${res.body.slice(0, 300)}`).toBe(404);
    expect(res.body).toMatch(/not found for this account/i);
  });

  /**
   * Run against BOTH tenants, because the three branches at the bottom are
   * mutually exclusive and one deployment can only ever be in one of them.
   * With a single tenant the other two were dead code that no live response
   * ever exercised -- and "no stripe account connected" is precisely the branch
   * the shared tenant stopped reaching when somebody onboarded it.
   */
  async function assertPaymentsScreenMatchesGate(page: Page): Promise<void> {
    // The Payments settings screen is built on `status`; every money endpoint is
    // built on connectedStripe(). They read the SAME two columns, and the whole
    // product depends on them agreeing: a screen that says "Active" over a gate
    // that refuses is a support call, and a screen that says "Not set up" over a
    // gate that charges is a misrouted payment.
    //
    // This used to assert connected:false outright. That was true of the tenant
    // on the day it was written and stopped being true the moment somebody
    // onboarded it — so it failed for a state change rather than a regression.
    // What actually has to hold is the agreement, in every state.
    const status = await invokeFunction(page, "connect-onboarding", { action: "status" });
    const json = status.json as {
      connected?: boolean;
      account_id?: string;
      charges_enabled?: boolean;
    } | null;
    expect(status.status, status.body.slice(0, 300)).toBe(200);

    // Read the row AFTER status, not before: an authoritative status refreshes
    // these columns from Stripe as a side effect, so reading first would compare
    // a pre-refresh row against a post-refresh answer and flake exactly once,
    // right after somebody finished onboarding.
    const gate = await gateState(page);

    expect(
      json?.connected,
      `Payments says connected=${json?.connected} while companies.stripe_connect_account_id is ` +
        `${gate.accountId ?? "null"} — the screen and the gate disagree about whether there is an account`,
    ).toBe(gate.accountId !== null);
    expect(
      json?.charges_enabled,
      `Payments says charges_enabled=${json?.charges_enabled} while the column the gate reads says ` +
        `${gate.chargesEnabled}. connectedStripe() consults the column, so the office would be told ` +
        `one thing and every charge would do the other.`,
    ).toBe(gate.chargesEnabled);
    if (gate.accountId) expect(json?.account_id).toBe(gate.accountId);

    // The dashboard link refuses in all three states, for three different
    // reasons, and the UI needs the reason. Asserting only "409" would let two
    // of them collapse into each other unnoticed.
    const dashboard = await invokeFunction(page, "connect-onboarding", { action: "dashboard" });
    const dash = dashboard.json as { code?: string; dashboard_url?: string } | null;
    expect(dashboard.status, dashboard.body.slice(0, 300)).toBe(409);

    if (!gate.accountId) {
      expect(dashboard.body).toMatch(/no stripe account connected/i);
    } else if (!gate.chargesEnabled) {
      // Stripe rejects login links for an account that has not finished
      // onboarding, so the function answers before calling Stripe at all.
      expect(dash?.code, dashboard.body.slice(0, 300)).toBe("onboarding_incomplete");
    } else {
      // These accounts are created with dashboard:"full", and login links are
      // an Express-only API — so there is no link to mint and the tenant is
      // handed the address they sign into with their own Stripe credentials.
      expect(dash?.code, dashboard.body.slice(0, 300)).toBe("login_link_unsupported");
      expect(dash?.dashboard_url, "the refusal offered no way to reach Stripe").toMatch(/^https:\/\/dashboard\.stripe\.com/);
    }

    const nonsense = await invokeFunction(page, "connect-onboarding", { action: "wat" });
    expect(nonsense.status, nonsense.body.slice(0, 300)).toBe(400);
  }

  test("what the Payments screen is told matches what the gate will do", async ({ signedIn }) => {
    await assertPaymentsScreenMatchesGate(signedIn);
  });

  test("...and on the tenant that has no Stripe account at all", async ({
    signedInWithoutConnect,
  }) => {
    await assertPaymentsScreenMatchesGate(signedInWithoutConnect);
  });

  test("the suite still has a tenant that cannot charge a card", async () => {
    // THE ANCHOR. The only test in this file that takes no fixture, on purpose.
    //
    // Every fail-closed assertion here runs on `signedInWithoutConnect`, and
    // that fixture SKIPS when the account is not configured - which is exactly
    // how this coverage went missing before. The shared tenant was onboarded,
    // six tests skipped themselves, the run stayed green, and nothing proved a
    // tenant without Connect cannot charge a homeowner. A skip is invisible; a
    // failure is not. So the absence of the account is stated once, out loud,
    // here, rather than six quiet times elsewhere.
    //
    // It reads the environment rather than a session because it has to answer
    // even when there is no session to be had.
    expect(
      hasCreds("noConnect"),
      `E2E_NOCONNECT_EMAIL / E2E_NOCONNECT_PASSWORD are not set, so every fail-closed assertion ` +
        `in this file skipped and NOTHING in this run proves that a tenant without Stripe Connect ` +
        `is unable to charge a homeowner's card - the most important thing this suite checks. ` +
        `Set the account up (create the user, run e2e/provision-test-no-connect.sql, fill in the ` +
        `password) - see e2e/README.md.`,
    ).toBe(true);
  });

  test("that tenant is in one of the two states where no card can be charged", async ({
    signedInWithoutConnect,
  }) => {
    // The state itself, named in the output, so which refusal the run exercised
    // is on the record rather than in someone's head. requireFailClosed says
    // the same thing inside each charging test; this says it once, up front,
    // and reports the account id when it goes wrong.
    const gate = await gateState(signedInWithoutConnect);

    expect(
      { accountId: gate.accountId, chargesEnabled: gate.chargesEnabled, refusesWith: gate.expected },
      `The tenant behind E2E_NOCONNECT_EMAIL CAN take card payments, so it is no longer the ` +
        `un-onboarded tenant this file needs. Either somebody onboarded it by hand, or the ` +
        `credentials point at the wrong company. Nothing here is proving the fail-closed path ` +
        `any more.`,
    ).toMatchObject({ refusesWith: expect.stringMatching(/^(not_connected|charges_disabled)$/) });
  });

  test("a dispatcher cannot read or change where the money goes", async ({ signedInAsManager }) => {
    // Connecting a bank account is the owner's decision. requireTenant's
    // roles:['owner'] is the only thing between a dispatcher and the screen
    // that names the payout destination.
    const res = await invokeFunction(signedInAsManager, "connect-onboarding", { action: "status" });
    expect(res.status, `a dispatcher read Connect status: ${res.body.slice(0, 300)}`).toBe(403);
  });
});

test.describe("server-side re-pricing", () => {
  // collect_payment's comment claims the client chooses which invoices and how
  // much, but every balance is re-derived here "so a tampered payload can never
  // move more money than the invoices actually owe". That claim had no test.
  // All three refusals fire before any Stripe access and before settle(), so
  // they are provable with nothing written.

  test("a payload cannot move more money than the invoices owe", async ({ signedIn }) => {
    const inv = await invoiceWithBalance(signedIn);
    if (!inv) test.skip(true, "No invoice on this account has an outstanding balance");

    const before = await invoiceMoney(signedIn, inv!.id);
    const balance = (inv!.amount_due || 0) - (inv!.amount_paid || 0);

    const over = await invokeFunction(signedIn, "manage-invoices", {
      action: "collect_payment",
      method: "check",
      allocations: [{ invoice_id: inv!.id, amount_cents: balance + 1000 }],
    });
    expect(over.status, `an over-balance payment was accepted: ${over.body.slice(0, 300)}`)
      .toBeGreaterThanOrEqual(400);
    expect(over.body).toMatch(/exceeds the balance/i);

    // method 'check' is deliberate: it is a RECORD-only method that settles
    // without Stripe, so if the amount check ever stopped running this would
    // really book the money. That is what makes it the honest probe.
    const zero = await invokeFunction(signedIn, "manage-invoices", {
      action: "collect_payment",
      method: "check",
      allocations: [{ invoice_id: inv!.id, amount_cents: 0 }],
    });
    expect(zero.status, `a zero payment was accepted: ${zero.body.slice(0, 300)}`)
      .toBeGreaterThanOrEqual(400);
    expect(zero.body).toMatch(/valid amount/i);

    const after = await invoiceMoney(signedIn, inv!.id);
    expect(after, "a rejected payment still touched the invoice").toEqual(before);
  });

  test("an invoice outside the tenant is indistinguishable from one that never existed", async ({
    signedIn,
  }) => {
    // A short read on the .in() lookup raises TenantAuthError(404). The
    // sameness is the security property: a distinguishable answer turns this
    // endpoint into an existence oracle over every other company's invoices.
    const res = await invokeFunction(signedIn, "manage-invoices", {
      action: "collect_payment",
      method: "check",
      allocations: [{ invoice_id: "11111111-2222-3333-4444-555555555555", amount_cents: 100 }],
    });

    expect(res.status, `a foreign invoice id answered ${res.status}: ${res.body.slice(0, 300)}`).toBe(404);
    expect(
      res.body,
      "the 404 says which tenant the invoice belongs to",
    ).not.toMatch(/company|tenant|belongs|another/i);
  });
});

test.describe("platform billing — the pool company's own subscription", () => {
  /**
   * ORDERING NOTE: billing-portal's no_subscription answer is only true while
   * companies.stripe_platform_customer_id is null, and a successful
   * create-subscription-checkout populates it permanently. Nothing here runs
   * that happy path — every case below returns before Stripe is touched — so
   * the two never collide. Do not add a checkout test to this file without
   * deciding which assertion you are giving up.
   */

  test("an account that never subscribed is sent to checkout, not into an empty portal", async ({
    signedIn,
  }) => {
    // billing.spec asserts the Billing panel renders; it never calls the
    // function. Without this 409 the UI has nothing to branch on and would open
    // a Stripe portal for a customer that does not exist.
    const res = await invokeFunction(signedIn, "billing-portal", {});
    const json = res.json as { error?: string } | null;

    expect(res.status, `billing-portal answered ${res.status}: ${res.body.slice(0, 300)}`).toBe(409);
    expect(json?.error).toBe("no_subscription");
  });

  test("checkout rejects an unknown plan and an unknown interval", async ({ signedIn }) => {
    // Both are validated before any Stripe or DB work. Without the plan check,
    // an unknown id falls through to priceIdFor() and surfaces as a
    // "STRIPE_PRICE_ENTERPRISE_MONTH is not configured" 500 — a config-looking
    // error for what is really a bad request.
    const plan = await invokeFunction(signedIn, "create-subscription-checkout", {
      plan_id: "enterprise",
      interval: "month",
    });
    expect(plan.status, plan.body.slice(0, 300)).toBe(400);
    expect(plan.body, "the rejection does not say which plans exist").toMatch(/starter/i);
    expect(plan.body).toMatch(/growth/i);

    const interval = await invokeFunction(signedIn, "create-subscription-checkout", {
      plan_id: "starter",
      interval: "decade",
    });
    expect(interval.status, interval.body.slice(0, 300)).toBe(400);
    expect(interval.body).toMatch(/interval/i);
  });

  test("a dispatcher can neither subscribe nor open the card-on-file", async ({ signedInAsManager }) => {
    // roles:['owner'] on both functions is the only thing between a dispatcher
    // and the company's payment method. A VALID plan is used, so this proves
    // the role check rather than the validation — and because the role check
    // runs first, no Stripe Customer is created by the attempt.
    // Compared before and after, not against null: an owner who once opened
    // checkout legitimately leaves a customer id behind, and that says
    // nothing about what a dispatcher can do.
    const customerBefore = ((await restSelect(
      signedInAsManager,
      "companies?select=stripe_platform_customer_id&limit=1",
    )) as Array<{ stripe_platform_customer_id: string | null }>)[0]?.stripe_platform_customer_id ?? null;
    const checkout = await invokeFunction(signedInAsManager, "create-subscription-checkout", {
      plan_id: "starter",
      interval: "month",
    });
    expect(checkout.status, `a dispatcher started a subscription: ${checkout.body.slice(0, 300)}`).toBe(403);

    const portal = await invokeFunction(signedInAsManager, "billing-portal", {});
    expect(portal.status, `a dispatcher opened the billing portal: ${portal.body.slice(0, 300)}`).toBe(403);

    const [company] = (await restSelect(
      signedInAsManager,
      "companies?select=stripe_platform_customer_id,stripe_subscription_id&limit=1",
    )) as Array<{ stripe_platform_customer_id: string | null; stripe_subscription_id: string | null }>;
    expect(
      company?.stripe_platform_customer_id ?? null,
      "a refused checkout created or changed the Stripe customer",
    ).toBe(customerBefore);
  });
});

test.describe("webhook authentication", () => {
  /**
   * Both receivers run with verify_jwt=false, so anyone on the internet can
   * POST to them. The signature check IS the authentication for the entire
   * money-in path: if either ever regressed to trusting the body, an
   * unauthenticated request could mark invoices paid or flip a company to
   * plan=growth/status=active.
   *
   * Both refuse before any DB write — the dedup insert happens strictly after
   * constructEventAsync — so a forged event never reaches storage.
   */

  /**
   * Shaped exactly like the event that upgrades a company's plan.
   *
   * The plan is chosen at run time to be one the tenant is NOT already on. It
   * used to name "growth" unconditionally, which was a real hole the moment the
   * tenant was moved onto growth: a webhook that had stopped checking
   * signatures would have "upgraded" it to the plan it already had, changed
   * nothing observable, and the test would still have gone green.
   */
  const forgedUpgrade = (planId: string) => ({
    id: "evt_e2e_forged",
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_e2e_forged",
        client_reference_id: "00000000-0000-0000-0000-000000000000",
        metadata: { plan_id: planId, interval: "year" },
      },
    },
  });

  test("neither webhook accepts an unsigned or forged event", async ({ signedIn }) => {
    const before = (
      (await restSelect(
        signedIn,
        "companies?select=id,plan,status,stripe_subscription_id&limit=1",
      )) as Array<{ id: string; plan: string; status: string; stripe_subscription_id: string | null }>
    )[0];
    expect(before, "no company row to assert against").toBeTruthy();

    const target = before.plan === "growth" ? "starter" : "growth";
    const forged = forgedUpgrade(target);

    for (const fn of ["stripe-platform-webhook", "stripe-webhook"]) {
      const unsigned = await postAnonymously(signedIn, fn, { data: forged });
      // Status, not the string: stripe-webhook answers a missing header with
      // "Webhook secret not configured", blaming its own config for a caller
      // error, while stripe-platform-webhook splits the two cases correctly.
      // Asserting the text would pin that known inconsistency in place.
      expect(
        unsigned.status,
        `${fn} accepted an unsigned event: ${unsigned.body.slice(0, 200)}`,
      ).toBe(400);

      const signed = await postAnonymously(signedIn, fn, {
        data: forged,
        headers: { "stripe-signature": "t=1,v1=deadbeef" },
      });
      expect(
        signed.status,
        `${fn} accepted a forged signature: ${signed.body.slice(0, 200)}`,
      ).toBe(400);
    }

    // Stated as state rather than status codes: whatever they answered, the
    // subscription columns are untouched.
    //
    // Compared against what was read a moment ago rather than against a
    // hardcoded "free". The tenant's plan is somebody's configuration and will
    // change again; what must never change is that an UNSIGNED request changed
    // it. Pinning the literal turned an ordinary plan change into a red row on
    // the security assertion, which is the fastest way to teach people that red
    // here does not mean anything.
    const [after] = (await restSelect(
      signedIn,
      `companies?select=plan,status,stripe_subscription_id&id=eq.${before.id}`,
    )) as Array<{ plan: string; status: string; stripe_subscription_id: string | null }>;

    expect(after?.stripe_subscription_id, "a forged webhook created a subscription").toBeNull();
    expect(
      { plan: after?.plan, status: after?.status },
      `an unsigned webhook asking for plan "${target}" moved the company from ` +
        `${before.plan}/${before.status} to ${after?.plan}/${after?.status}`,
    ).toEqual({ plan: before.plan, status: before.status });
  });
});

test.describe("what the office actually sees", () => {
  test("charging without Connect names the problem and offers the fix", async ({ signedInWithoutConnect }) => {
    // The one place the fail-closed refusal becomes something staff can act on.
    // supabase-js renders a 409 as "Edge Function returned a non-2xx status
    // code"; CollectPayment reads the `code` and shows a named toast plus a
    // route to the settings that fix it. CollectDeposit does NOT (it shows the
    // raw message), which is why this half is worth pinning.
    const gate = await gateState(signedInWithoutConnect);
    requireFailClosed(gate);

    const inv = await invoiceWithBalance(signedInWithoutConnect);
    if (!inv) test.skip(true, "No invoice on this account has an outstanding balance");

    const before = await invoiceMoney(signedInWithoutConnect, inv!.id);

    await signedInWithoutConnect.goto(`/invoices/${inv!.id}/collect-payment`);
    const charge = signedInWithoutConnect.getByRole("button", { name: /^charge|collect|record payment/i }).first();
    await expect(charge).toBeVisible({ timeout: 15_000 });

    // Card is the default method; anything else would not reach the gate.
    const card = signedInWithoutConnect.getByRole("button", { name: /^(credit|debit)?\s*card$/i }).first();
    if (await card.isVisible().catch(() => false)) await card.click();

    // Centre it first. The mobile bottom nav is `fixed bottom-0 z-40`, and
    // Playwright clicks an element's centre wherever auto-scroll leaves it — at
    // the foot of the viewport that lands under the nav, which swallows the
    // event. The page itself is fine (CollectPayment carries pb-28, more than
    // the nav's 4.25rem), so this reproduces what a person does — scroll until
    // the button is clear — rather than forcing the click past a real overlay.
    await charge.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await charge.click();

    // The two fail-closed states are two different jobs for the office: one
    // person has to go and connect an account, the other has to wait for Stripe
    // and possibly hand over a document. CollectPayment branches on the code to
    // pick the title, so the title is what proves the code survived the trip
    // out through supabase-js — which renders every 409 as the same useless
    // "Edge Function returned a non-2xx status code".
    const expectedTitle =
      gate.expected === "not_connected"
        ? /connect a stripe account first/i
        : /stripe account still verifying/i;

    // .first() because the toast text is also mirrored into the aria-live
    // region — two nodes, one message, and the duplicate is a feature.
    await expect(
      signedInWithoutConnect.getByText(expectedTitle).first(),
      `the office saw a generic edge-function error instead of the reason ` +
        `(this tenant's gate refuses with "${gate.expected}")`,
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      signedInWithoutConnect.getByRole("button", { name: /set up/i }).first(),
      "the toast named the problem but offered no way to fix it",
    ).toBeVisible();

    // Never left the app, and never booked the money.
    expect(signedInWithoutConnect.url()).not.toMatch(/stripe\.com/);
    expect(await invoiceMoney(signedInWithoutConnect, inv!.id), "the failed charge still credited the invoice")
      .toEqual(before);
  });
});

test.describe("manual refunds move the books, newest payment first", () => {
  // record_manual_refund is record-only -- no Stripe -- which makes it the one
  // refund path that can be driven end to end against real rows. It lowers the
  // invoice, raises payments.refunded_cents newest-first, and refuses to refund
  // more than was ever collected. None of that had a test, and NO screen calls
  // it yet either: it is a live, authenticated, tenant-callable endpoint whose
  // only exercise is this file.
  //
  // Everything here is seeded and torn down through the owner's own session,
  // so every row is stamped into this tenant by set_company_id and nothing can
  // land anywhere else.
  test("a partial refund is allocated newest-first and an over-refund is refused", async ({ signedIn }) => {
    await signedIn.goto("/home");
    const [customer] = (await restSelect(signedIn, "customers?select=id&limit=1")) as Array<{ id: string }>;
    if (!customer) test.skip(true, "The fixture tenant has no customers to hang an invoice on");

    const invoice = await restInsert<{ id: string }>(signedIn, "invoices", {
      customer_id: customer!.id,
      amount_due: 8000,
      status: "sent",
      description: "e2e: manual refund allocation probe",
      notes: "Seeded by e2e/money.spec.ts; deleted by the same test.",
    });

    try {
      // Two cheque payments, older 50.00 then newer 30.00. Method 'check' is
      // record-only, so these really book: that is the point.
      for (const cents of [5000, 3000]) {
        const paid = await invokeFunction(signedIn, "manage-invoices", {
          action: "collect_payment",
          method: "check",
          allocations: [{ invoice_id: invoice.id, amount_cents: cents }],
        });
        expect(paid.status, `collect_payment(${cents}) failed: ${paid.body.slice(0, 300)}`).toBeLessThan(400);
      }
      expect(await invoiceMoney(signedIn, invoice.id)).toMatchObject({ amount_paid: 8000, status: "paid" });

      // Refund 40.00: the newer 30.00 is consumed in full, the older 50.00
      // gives up 10.00. Order matters -- newest-first is what the handler
      // promises -- so the two rows are asserted by amount, not by position.
      const refund = await invokeFunction(signedIn, "manage-invoices", {
        action: "record_manual_refund",
        invoice_id: invoice.id,
        amount_cents: 4000,
        note: "e2e partial refund",
      });
      expect(refund.status, `record_manual_refund(4000) failed: ${refund.body.slice(0, 300)}`).toBeLessThan(400);

      expect(await invoiceMoney(signedIn, invoice.id)).toMatchObject({ amount_paid: 4000 });
      const ledger = (await restSelect(
        signedIn,
        `payments?select=id,amount_cents,refunded_cents,status&invoice_id=eq.${invoice.id}`,
      )) as Array<{ id: string; amount_cents: number; refunded_cents: number | null; status: string }>;
      expect(ledger.length, "collect_payment did not book two ledger rows").toBe(2);
      const newer = ledger.find((r) => r.amount_cents === 3000);
      const older = ledger.find((r) => r.amount_cents === 5000);
      expect(newer, "the 30.00 payment row is missing").toBeTruthy();
      expect(older, "the 50.00 payment row is missing").toBeTruthy();
      expect(newer).toMatchObject({ refunded_cents: 3000, status: "refunded" });
      expect(older).toMatchObject({ refunded_cents: 1000, status: "partially_refunded" });

      // 90.00 back on an invoice that has 40.00 left collected is a typo, not
      // an intention. The old code clamped it to "fully refunded" and kept no
      // trace of the difference; it must refuse and leave the books alone.
      const before = await invoiceMoney(signedIn, invoice.id);
      const over = await invokeFunction(signedIn, "manage-invoices", {
        action: "record_manual_refund",
        invoice_id: invoice.id,
        amount_cents: 9000,
      });
      expect(over.status, `an over-refund was accepted: ${over.body.slice(0, 300)}`).toBeGreaterThanOrEqual(400);
      expect(over.body).toMatch(/exceeds/i);
      expect(await invoiceMoney(signedIn, invoice.id), "a refused refund still touched the invoice").toEqual(before);
    } finally {
      // Ledger rows first: until 20260902122000 lands, deleting an invoice a
      // payments row points at trips the bare SET NULL on company_id.
      const rows = (await restSelect(
        signedIn,
        `payments?select=id&invoice_id=eq.${invoice.id}`,
      )) as Array<{ id: string }>;
      for (const r of rows) await restDelete(signedIn, "payments", r.id);
      await restDelete(signedIn, "invoices", invoice.id);
    }
  });
});
