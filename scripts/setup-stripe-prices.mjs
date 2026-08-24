#!/usr/bin/env node
/**
 * Create the OnePolerApp subscription products and prices in Stripe.
 *
 * Run this yourself so STRIPE_SECRET_KEY never leaves your machine:
 *
 *   STRIPE_SECRET_KEY=sk_test_xxx node scripts/setup-stripe-prices.mjs
 *
 * On Windows PowerShell:
 *   $env:STRIPE_SECRET_KEY="sk_test_xxx"; node scripts/setup-stripe-prices.mjs
 *
 * IDEMPOTENT. Every price is anchored to a Stripe `lookup_key`, which is unique
 * per account, so re-running finds what already exists instead of creating a
 * second $39/mo price. That matters: duplicate prices in Stripe are silent and
 * nearly impossible to tell apart later in the dashboard.
 *
 * Amounts are READ FROM src/marketing/plans.ts rather than repeated here.
 * That file is the single source of truth the marketing page, the signup picker
 * and checkout all read; hardcoding a second copy is how a site ends up quoting
 * one price and charging another.
 *
 * Prints a ready-to-paste `supabase secrets set` command at the end.
 *
 * Uses fetch against Stripe's REST API directly — no npm dependency needed.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const KEY = process.env.STRIPE_SECRET_KEY;
if (!KEY) {
  console.error("STRIPE_SECRET_KEY is not set.\n");
  console.error("  bash:       STRIPE_SECRET_KEY=sk_test_xxx node scripts/setup-stripe-prices.mjs");
  console.error('  PowerShell: $env:STRIPE_SECRET_KEY="sk_test_xxx"; node scripts/setup-stripe-prices.mjs');
  process.exit(1);
}
if (!/^sk_(test|live)_/.test(KEY)) {
  console.error("That does not look like a Stripe secret key (expected sk_test_… or sk_live_…).");
  console.error("Publishable keys (pk_…) and restricted keys cannot create products.");
  process.exit(1);
}

const LIVE = KEY.startsWith("sk_live_");
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Pull each paid plan's monthly and annual-per-month price out of plans.ts. */
function readPlans() {
  const src = readFileSync(join(ROOT, "src/marketing/plans.ts"), "utf8");
  const plans = {};
  for (const id of ["starter", "growth"]) {
    // Isolate this plan's object literal, then read its two price fields.
    const block = src.split(`id: "${id}"`)[1];
    if (!block) throw new Error(`plans.ts has no plan with id "${id}"`);
    const scope = block.slice(0, 600);
    const price = Number(scope.match(/\bprice:\s*(\d+)/)?.[1]);
    const annual = Number(scope.match(/\bannualPrice:\s*(\d+)/)?.[1]);
    const name = scope.match(/name:\s*"([^"]+)"/)?.[1];
    if (!Number.isFinite(price) || !Number.isFinite(annual) || !name) {
      throw new Error(`Could not parse price/annualPrice/name for "${id}" from plans.ts`);
    }
    plans[id] = { id, name, monthly: price, annualPerMonth: annual };
  }
  return plans;
}

async function stripe(method, path, params) {
  const url = `https://api.stripe.com/v1/${path}`;
  const init = {
    method,
    headers: {
      Authorization: `Bearer ${KEY}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
  };
  if (params) init.body = new URLSearchParams(params).toString();
  const res = await fetch(method === "GET" && params ? `${url}?${init.body}` : url, {
    ...init,
    body: method === "GET" ? undefined : init.body,
  });
  const json = await res.json();
  if (!res.ok) {
    // Stripe echoes the offending key back in auth errors. This output is
    // meant to be pasteable when something goes wrong, so scrub it -- the whole
    // point of running this locally is that the key stays on this machine.
    throw new Error(
      `Stripe ${method} /${path} failed (${res.status}): ${redact(json?.error?.message ?? "unknown")}`,
    );
  }
  return json;
}

/** Replace anything key-shaped, including the live key, with a placeholder. */
function redact(text) {
  return String(text)
    .split(KEY).join("sk_***REDACTED***")
    // '*' is in the class deliberately: Stripe partially redacts the key in
    // its own error text ("sk_test_******y123"), which would otherwise slip
    // past a strictly alphanumeric pattern and still expose the tail.
    .replace(/\b(sk|rk|pk)_(test|live)_[A-Za-z0-9*]+/g, "$1_$2_***REDACTED***");
}

/** Find a product tagged for this app and plan, or create one. */
async function findOrCreateProduct(plan) {
  const query = `metadata['app']:'onepolerapp' AND metadata['plan']:'${plan.id}'`;
  const found = await stripe("GET", "products/search", { query, limit: "1" });
  if (found.data?.length) {
    console.log(`  product  ${plan.name.padEnd(8)} reused   ${found.data[0].id}`);
    return found.data[0];
  }
  const created = await stripe("POST", "products", {
    name: `OnePolerApp ${plan.name}`,
    description: `${plan.name} plan — pool service management`,
    "metadata[app]": "onepolerapp",
    "metadata[plan]": plan.id,
  });
  console.log(`  product  ${plan.name.padEnd(8)} CREATED  ${created.id}`);
  return created;
}

/**
 * Find a price by lookup_key, or create it.
 *
 * `getProduct` is a LAZY getter, deliberately. Stripe's product search is
 * eventually consistent (it can lag about a minute), while price lookup_keys
 * are strongly consistent. Resolving the product up front meant a re-run soon
 * after the first could miss the product in search, create a second one, then
 * find the price already existed -- leaving an orphan duplicate product behind.
 * Touching the product only when a price is genuinely missing avoids that.
 */
async function findOrCreatePrice(getProduct, plan, interval) {
  const lookupKey = `onepolerapp_${plan.id}_${interval}`;
  const existing = await stripe("GET", "prices", {
    "lookup_keys[]": lookupKey,
    limit: "1",
  });
  if (existing.data?.length) {
    const p = existing.data[0];
    console.log(`  price    ${plan.id}/${interval.padEnd(5)} reused   ${p.id}  ($${(p.unit_amount / 100).toFixed(2)})`);
    return p;
  }

  const product = await getProduct();

  // Annual is billed as one payment of 12 x the discounted monthly rate.
  const cents = interval === "year" ? plan.annualPerMonth * 12 * 100 : plan.monthly * 100;

  const created = await stripe("POST", "prices", {
    product: product.id,
    currency: "usd",
    unit_amount: String(cents),
    "recurring[interval]": interval,
    lookup_key: lookupKey,
    "metadata[app]": "onepolerapp",
    "metadata[plan]": plan.id,
  });
  console.log(`  price    ${plan.id}/${interval.padEnd(5)} CREATED  ${created.id}  ($${(cents / 100).toFixed(2)})`);
  return created;
}

const plans = readPlans();

console.log(`\nStripe mode: ${LIVE ? "LIVE — real money" : "TEST"}`);
console.log("Amounts from src/marketing/plans.ts:");
for (const p of Object.values(plans)) {
  console.log(
    `  ${p.name.padEnd(8)} $${p.monthly}/mo   ·   $${p.annualPerMonth}/mo annual = $${p.annualPerMonth * 12}/yr`,
  );
}

if (LIVE) {
  console.log("\nRefusing to auto-run against a LIVE key without confirmation.");
  console.log("Re-run with --confirm-live if that is really what you want.");
  if (!process.argv.includes("--confirm-live")) process.exit(1);
}

console.log("");
const env = {};
for (const plan of Object.values(plans)) {
  // Resolved at most once per plan, and only if a price is actually missing.
  let productPromise = null;
  const getProduct = () => (productPromise ??= findOrCreateProduct(plan));

  for (const interval of ["month", "year"]) {
    const price = await findOrCreatePrice(getProduct, plan, interval);
    env[`STRIPE_PRICE_${plan.id.toUpperCase()}_${interval.toUpperCase()}`] = price.id;
  }
}

console.log("\nDone. Set these as Supabase secrets:\n");
const pairs = Object.entries(env).map(([k, v]) => `${k}=${v}`).join(" ");
console.log(`npx supabase secrets set ${pairs} --project-ref nehptsmfefgekpbjflqg\n`);
console.log("Still needed, from the Stripe dashboard (this script cannot create them):");
console.log("  STRIPE_SECRET_KEY               the key you just used");
console.log("  STRIPE_PLATFORM_WEBHOOK_SECRET  from the webhook endpoint you add");
console.log("  APP_URL=https://www.onepolerapp.com\n");
