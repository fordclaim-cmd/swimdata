import { test, expect } from "./fixtures/auth";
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
 * The test tenant deliberately has stripe_connect_account_id = null, so the
 * code is always 'not_connected'. Nothing here calls connect-onboarding
 * action:'start' — that creates a real Express account, cannot be undone, and
 * would silently retire every assertion in this file.
 */

/** 409 + a code the UI can branch on. Both halves matter — see the header. */
function expectConnectRefusal(
  res: { status: number; body: string; json: unknown },
  where: string,
) {
  const code = (res.json as { code?: string } | null)?.code;
  expect(
    res.status,
    `${where} did not refuse without Stripe Connect — it answered ${res.status}:\n  ${res.body.slice(0, 400)}`,
  ).toBe(409);
  expect(
    code,
    `${where} refused but without a code the UI can act on:\n  ${res.body.slice(0, 400)}`,
  ).toBe("not_connected");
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
 */
async function invoiceWithBalance(page: Page): Promise<InvoiceRow | null> {
  const rows = (await restSelect(
    page,
    "invoices?select=id,amount_due,amount_paid,status,customer_id&limit=50",
  )) as InvoiceRow[];
  return (
    rows.find(
      (r) =>
        !["paid", "void", "bad_debt"].includes(r.status) &&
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

  test("collect_payment by card or ACH is refused, not routed to the platform", async ({ signedIn }) => {
    const inv = await invoiceWithBalance(signedIn);
    if (!inv) test.skip(true, "No invoice on this account has an outstanding balance");

    const before = await invoiceMoney(signedIn, inv!.id);

    // The main homeowner-charging path in the app. On the checkout branch the
    // refusal is thrown by the first property access on `stripe`, before any
    // Stripe network call and before anything is written — so this creates
    // nothing here and nothing in Stripe.
    for (const method of ["card", "ach"] as const) {
      const res = await invokeFunction(signedIn, "manage-invoices", {
        action: "collect_payment",
        method,
        allocations: [{ invoice_id: inv!.id, amount_cents: 1 }],
        origin: "http://localhost:8080",
      });
      expectConnectRefusal(res, `collect_payment method="${method}"`);

      // A checkout URL would be the regression: it means a card form opened
      // against an account we cannot pay out from.
      expect(
        /checkout\.stripe\.com|"url"/.test(res.body),
        `the ${method} refusal still handed back a payment URL:\n  ${res.body.slice(0, 300)}`,
      ).toBe(false);
    }

    const after = await invoiceMoney(signedIn, inv!.id);
    expect(after, "a refused charge changed the invoice").toEqual(before);
  });

  test("creating a non-draft invoice refuses before writing a half-made row", async ({ signedIn }) => {
    // invoices.spec covers create with draft_only:true, which by design never
    // touches Stripe — so the covered path is the one that cannot regress into
    // a mis-routed charge. This is the other one: it creates a Stripe Customer
    // and a Stripe Invoice, and the local insert sits AFTER both.
    const customers = (await restSelect(signedIn, "customers?select=id&limit=1")) as Array<{ id: string }>;
    const customerId = customers[0]?.id;
    if (!customerId) test.skip(true, "No customers on this account");

    const marker = `E2E connect-gate ${Date.now()}`;
    const res = await invokeFunction(signedIn, "manage-invoices", {
      action: "create",
      customer_id: customerId,
      line_items: [{ description: marker, quantity: 1, unit_amount: 1 }],
      description: marker,
    });
    expectConnectRefusal(res, "manage-invoices create (non-draft)");

    // The second assertion is the one that catches a future reordering: if the
    // insert ever moves above the Stripe calls, the tenant is left holding an
    // invoice that exists here and nowhere in Stripe.
    const orphans = await restSelect(
      signedIn,
      `invoices?select=id&description=eq.${encodeURIComponent(marker)}`,
    );
    expect(orphans, "the refused create still wrote an invoice row").toEqual([]);
  });

  test("collect-deposit refuses the largest single payment this product takes", async ({ signedIn }) => {
    // Quote deposits are the biggest one-off homeowner charges here, and
    // collect-deposit is the only function that calls connectedStripe()
    // directly rather than through manage-invoices' lazy proxy. Two mechanisms,
    // one contract — both must answer 409 + code.
    //
    // The quote is created here rather than borrowed. The charge is derived
    // from amount_total, and a zero-value quote throws "Nothing to charge"
    // BEFORE the gate — so running against the tenant's existing quote (which
    // is worth nothing) would report green while asserting nothing at all.
    const customers = (await restSelect(signedIn, "customers?select=id&limit=1")) as Array<{ id: string }>;
    const customerId = customers[0]?.id;
    if (!customerId) test.skip(true, "No customers on this account");

    const quote = await restInsert<{ id: string }>(signedIn, "quotes", {
      customer_id: customerId,
      status: "draft",
      subtotal_cents: 50_000,
      amount_total: 50_000,
    });

    try {
      const res = await invokeFunction(signedIn, "collect-deposit", {
        quote_id: quote.id,
        amount_cents: 100,
      });
      expectConnectRefusal(res, "collect-deposit");
      expect(
        res.body,
        "the refusal still handed back a deposit checkout URL",
      ).not.toMatch(/checkout\.stripe\.com/);
    } finally {
      await restDelete(signedIn, "quotes", quote.id);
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

  test("the public client portal refuses, and does not name Stripe to a homeowner", async ({ signedIn }) => {
    // The widest-reachable money endpoint in the deployment: verify_jwt=false,
    // authenticated only by a link token. Every money action opens with
    // getStripe(customerId) BEFORE argument validation, so the refusal is the
    // first thing that happens.
    //
    // The token row is written directly and torn down again. It is NOT minted
    // through send_portal_email: that action rotates the customer's real token
    // — invalidating any link they already hold — and sends them a branded
    // email. A row insert reaches neither the customer nor their inbox.
    const customers = (await restSelect(signedIn, "customers?select=id&limit=1")) as Array<{ id: string }>;
    const customerId = customers[0]?.id;
    if (!customerId) test.skip(true, "No customers on this account");

    const seeded = await restInsert<{ id: string; token: string }>(
      signedIn,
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
      const res = await postAnonymously(signedIn, "client-portal", {
        data: { token: seeded.token, action: "create_payment_intent" },
      });
      const json = JSON.parse(res.body) as { error?: string; code?: string };

      expect(res.status, `client-portal answered ${res.status}: ${res.body.slice(0, 300)}`).toBe(409);
      expect(json.code).toBe("not_connected");
      // The vagueness is the contract, not sloppiness: a homeowner should not
      // be told their vendor has not finished onboarding. A refactor that
      // flattens this into a raw Stripe error breaks a deliberate decision.
      expect(
        json.error,
        "the homeowner-facing message leaks the vendor's onboarding status",
      ).not.toMatch(/stripe|onboard/i);
      expect(res.body).not.toMatch(/invoice_id required/);
    } finally {
      await restDelete(signedIn, "client_portal_tokens", seeded.id);
    }
  });

  test("an unattended charge against a saved card refuses too", async ({ signedIn }) => {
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
    const inv = await invoiceWithBalance(signedIn);
    if (!inv) test.skip(true, "No invoice on this account has an outstanding balance");

    const pm = await restInsert<{ id: string }>(signedIn, "customer_payment_methods", {
      customer_id: inv!.customer_id,
      stripe_customer_id: "cus_e2e_never_reaches_stripe",
      stripe_payment_method_id: "pm_e2e_never_reaches_stripe",
      payment_type: "card",
      autopay_enabled: true,
    });

    try {
      const before = await invoiceMoney(signedIn, inv!.id);

      const auto = await invokeFunction(signedIn, "manage-invoices", {
        action: "auto_charge",
        invoice_id: inv!.id,
      });
      expectConnectRefusal(auto, "auto_charge");

      const saved = await invokeFunction(signedIn, "manage-invoices", {
        action: "collect_payment",
        method: "saved",
        payment_method_id: pm.id,
        allocations: [{ invoice_id: inv!.id, amount_cents: 1 }],
      });
      expectConnectRefusal(saved, 'collect_payment method="saved"');

      const after = await invoiceMoney(signedIn, inv!.id);
      expect(after, "a refused off_session charge still moved the books").toEqual(before);
    } finally {
      await restDelete(signedIn, "customer_payment_methods", pm.id);
    }
  });
});

test.describe("Stripe Connect gating — reading other tenants' money", () => {
  test("platform-wide payout and charge reads hand back nothing, not someone else's books", async ({
    signedIn,
  }) => {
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
      const res = await invokeFunction(signedIn, "manage-invoices", { action });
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
      const res = await invokeFunction(signedIn, "manage-invoices", {
        action,
        payout_id: "po_e2e_not_ours",
        charge_id: "ch_e2e_not_ours",
      });
      expect(res.status, `${action}: ${res.body.slice(0, 300)}`).toBe(200);
      expect((res.json as { error?: string } | null)?.error).toBe("connect_required");
    }
  });

  test("refunding a charge we never recorded is refused on ownership, not on Connect", async ({
    signedIn,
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
    const res = await invokeFunction(signedIn, "manage-invoices", {
      action: "refund_charge",
      charge_id: `ch_e2e_${Date.now()}`,
    });

    expect(res.status, `refund_charge answered ${res.status}: ${res.body.slice(0, 300)}`).toBe(404);
    expect(res.body).toMatch(/not found for this account/i);
  });

  test("connect status reports the tenant as unconnected, and refuses a dashboard link", async ({
    signedIn,
  }) => {
    // The Payments settings screen is built on `status`. billing.spec asserts
    // that EITHER a Connect button OR an "accepting card payments" string is
    // visible, which would also pass if status started reporting connected:true
    // for an unonboarded tenant. This pins the contract underneath it.
    const status = await invokeFunction(signedIn, "connect-onboarding", { action: "status" });
    const json = status.json as { connected?: boolean; charges_enabled?: boolean } | null;

    expect(status.status, status.body.slice(0, 300)).toBe(200);
    expect(
      json?.connected,
      "the tenant reports a connected Stripe account — every fail-closed assertion in this file is now vacuous",
    ).toBe(false);
    expect(json?.charges_enabled).toBe(false);

    const dashboard = await invokeFunction(signedIn, "connect-onboarding", { action: "dashboard" });
    expect(dashboard.status, dashboard.body.slice(0, 300)).toBe(409);
    expect(dashboard.body).toMatch(/no stripe account connected/i);

    const nonsense = await invokeFunction(signedIn, "connect-onboarding", { action: "wat" });
    expect(nonsense.status, nonsense.body.slice(0, 300)).toBe(400);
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
      company?.stripe_platform_customer_id,
      "a refused checkout still created a Stripe customer",
    ).toBeNull();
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

  // Shaped exactly like the event that upgrades a company's plan.
  const forged = {
    id: "evt_e2e_forged",
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_e2e_forged",
        client_reference_id: "00000000-0000-0000-0000-000000000000",
        metadata: { plan_id: "growth", interval: "year" },
      },
    },
  };

  test("neither webhook accepts an unsigned or forged event", async ({ signedIn }) => {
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
    const [company] = (await restSelect(
      signedIn,
      "companies?select=plan,status,stripe_subscription_id&limit=1",
    )) as Array<{ plan: string; status: string; stripe_subscription_id: string | null }>;

    expect(company?.stripe_subscription_id, "a forged webhook created a subscription").toBeNull();
    expect(
      company?.plan,
      `the company is on plan "${company?.plan}" — an unsigned webhook may have upgraded it`,
    ).toBe("free");
  });
});

test.describe("what the office actually sees", () => {
  test("charging without Connect names the problem and offers the fix", async ({ signedIn }) => {
    // The one place the fail-closed refusal becomes something staff can act on.
    // supabase-js renders a 409 as "Edge Function returned a non-2xx status
    // code"; CollectPayment reads the `code` and shows a named toast plus a
    // route to the settings that fix it. CollectDeposit does NOT (it shows the
    // raw message), which is why this half is worth pinning.
    const inv = await invoiceWithBalance(signedIn);
    if (!inv) test.skip(true, "No invoice on this account has an outstanding balance");

    const before = await invoiceMoney(signedIn, inv!.id);

    await signedIn.goto(`/invoices/${inv!.id}/collect-payment`);
    const charge = signedIn.getByRole("button", { name: /^charge|collect|record payment/i }).first();
    await expect(charge).toBeVisible({ timeout: 15_000 });

    // Card is the default method; anything else would not reach the gate.
    const card = signedIn.getByRole("button", { name: /^(credit|debit)?\s*card$/i }).first();
    if (await card.isVisible().catch(() => false)) await card.click();

    // Centre it first. The mobile bottom nav is `fixed bottom-0 z-40`, and
    // Playwright clicks an element's centre wherever auto-scroll leaves it — at
    // the foot of the viewport that lands under the nav, which swallows the
    // event. The page itself is fine (CollectPayment carries pb-28, more than
    // the nav's 4.25rem), so this reproduces what a person does — scroll until
    // the button is clear — rather than forcing the click past a real overlay.
    await charge.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await charge.click();

    // .first() because the toast text is also mirrored into the aria-live
    // region — two nodes, one message, and the duplicate is a feature.
    await expect(
      signedIn.getByText(/connect a stripe account first/i).first(),
      "the office saw a generic edge-function error instead of the reason",
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      signedIn.getByRole("button", { name: /set up/i }).first(),
      "the toast named the problem but offered no way to fix it",
    ).toBeVisible();

    // Never left the app, and never booked the money.
    expect(signedIn.url()).not.toMatch(/stripe\.com/);
    expect(await invoiceMoney(signedIn, inv!.id), "the failed charge still credited the invoice")
      .toEqual(before);
  });
});
