import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { configuredDepositCents, requiredDepositCents } from "../../../supabase/functions/_shared/quote-deposit";

/**
 * WHAT A QUOTE'S DEPOSIT ASKS FOR, AND THAT IT NEVER ASKS FOR MORE THAN THE QUOTE.
 *
 * QT-06. The quote page's editor accepted a $500 deposit on a $150 quote (the
 * new-quote form refused the same thing), and nothing downstream capped it:
 * ten places recomputed the required figure from deposit_mode, deposit_type and
 * deposit_value, and not one compared it with amount_total. So the portal's
 * payment intent and Collect Deposit asked the homeowner for $500.
 *
 * The rule now lives once, in supabase/functions/_shared/quote-deposit.ts:
 * `configuredDepositCents` is what the office typed (uncapped, for the editors
 * to refuse), and `requiredDepositCents` is what a homeowner can be asked for
 * (never above the total). The last block holds every reader to it.
 */

const quote = (over: Record<string, unknown>) => ({
  deposit_mode: "deposit",
  deposit_type: "percent",
  deposit_value: 20,
  amount_total: 500000,
  ...over,
});

describe("requiredDepositCents", () => {
  it("a percent deposit is that share of the total, rounded to the cent", () => {
    expect(requiredDepositCents(quote({}))).toBe(100000);
    expect(requiredDepositCents(quote({ deposit_value: 33.333, amount_total: 1000 }))).toBe(333);
  });

  it("a flat deposit is stored in dollars and asked for in cents", () => {
    expect(requiredDepositCents(quote({ deposit_type: "flat", deposit_value: 250 }))).toBe(25000);
    // numeric columns can arrive as strings
    expect(requiredDepositCents(quote({ deposit_type: "flat", deposit_value: "250.50" }))).toBe(25050);
  });

  it("never asks for more than the quote total", () => {
    expect(requiredDepositCents(quote({ deposit_type: "flat", deposit_value: 500, amount_total: 15000 }))).toBe(15000);
    expect(requiredDepositCents(quote({ deposit_value: 150, amount_total: 15000 }))).toBe(15000);
  });

  it("a zero or negative total asks for nothing", () => {
    expect(requiredDepositCents(quote({ amount_total: 0 }))).toBe(0);
    expect(requiredDepositCents(quote({ deposit_type: "flat", deposit_value: 100, amount_total: -500 }))).toBe(0);
    expect(requiredDepositCents(quote({ amount_total: null }))).toBe(0);
  });

  it("is null when no deposit is configured", () => {
    expect(requiredDepositCents(quote({ deposit_mode: "none" }))).toBeNull();
    expect(requiredDepositCents(quote({ deposit_mode: null }))).toBeNull();
    // A payment schedule has never been stored or honoured as a deposit.
    expect(requiredDepositCents(quote({ deposit_mode: "schedule" }))).toBeNull();
    expect(requiredDepositCents(quote({ deposit_value: 0 }))).toBeNull();
    expect(requiredDepositCents(quote({ deposit_value: null }))).toBeNull();
    expect(requiredDepositCents(quote({ deposit_value: -10 }))).toBeNull();
  });
});

describe("configuredDepositCents", () => {
  it("is what the office typed, not capped, so an editor can refuse it", () => {
    expect(configuredDepositCents({ deposit_mode: "deposit", deposit_type: "flat", deposit_value: 500 }, 15000)).toBe(50000);
    expect(configuredDepositCents({ deposit_mode: "deposit", deposit_type: "percent", deposit_value: 150 }, 15000)).toBe(22500);
    expect(configuredDepositCents({ deposit_mode: "none", deposit_type: "flat", deposit_value: 500 }, 15000)).toBeNull();
  });
});

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");

/** Every place that turns a quote's deposit settings into cents. */
const READERS = [
  "supabase/functions/collect-deposit/index.ts",
  "supabase/functions/client-portal/index.ts",
  "supabase/functions/stripe-webhook/index.ts",
  "supabase/functions/send-quote-email/index.ts",
  "supabase/functions/_shared/deposit-approval.ts",
  "src/pages/CollectDeposit.tsx",
  "src/components/ClientPreviewDialog.tsx",
  "src/pages/QuoteDetail.tsx",
  "src/pages/QuoteCreate.tsx",
];

describe("every deposit reader uses the one rule", () => {
  for (const rel of READERS) {
    it(`${rel} imports _shared/quote-deposit and keeps no copy of the formula`, () => {
      const src = readFileSync(path.join(ROOT, rel), "utf8");
      expect(src).toMatch(/from\s+["'][./]+(?:(?:supabase\/functions\/)?_shared\/)?quote-deposit(?:\.ts)?["']/);
      // The flat half of every former copy: a stored dollar value times 100.
      expect(src).not.toMatch(/deposit_?[vV]alue\)?\s*\*\s*100\b/);
    });
  }
});
