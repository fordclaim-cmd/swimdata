import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { portalRateLimitRules } from "../../../supabase/functions/_shared/portal-rate-limits";
import type { RateLimitRule } from "../../../supabase/functions/_shared/rate-limit";

/**
 * WHICH BUDGETS A PORTAL ACTION SPENDS (IP-07 review).
 *
 * rate-limit.test.ts pins how a rule is counted. This pins which rules each
 * client-portal action is counted against, and one of those choices protects
 * money that has already moved.
 *
 * confirm_payment and confirm_deposit_payment used to share the Stripe budget,
 * 10 per token in 10 minutes, with create_payment_intent. The page asks for a
 * new intent on every invoice open, method switch, Save toggle and cancelled
 * form, and every tab of one emailed link shares the token. A homeowner who had
 * spent that budget got a 429 from confirm_payment after a bank payment went to
 * processing. The page swallows a confirm failure, so nothing cancelled the
 * other tab's open form, and that form could debit the balance a second time.
 * The confirmations mint nothing: they write down money that has already moved.
 * They get their own budget, which nothing a homeowner does before paying can
 * spend.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

const CLIENT_PORTAL = "supabase/functions/client-portal/index.ts";
const TOKEN = "tok_portal";
const IP = "203.0.113.7";

const rules = (action: string | undefined): RateLimitRule[] => portalRateLimitRules(action, TOKEN, IP);
const scopes = (action: string | undefined): string[] => rules(action).map((r) => r.scope);
const rule = (action: string, scope: string): RateLimitRule => {
  const found = rules(action).find((r) => r.scope === scope);
  if (!found) throw new Error(`${action}: no ${scope} rule`);
  return found;
};

const BASE = ["client-portal:ip", "client-portal:ip:hour", "client-portal:token", "client-portal:token:hour"];
const STRIPE_ACTIONS = ["create_payment_intent", "create_deposit_payment_intent", "create_setup_intent", "record_saved_method"];
const CONFIRM_ACTIONS = ["confirm_payment", "confirm_deposit_payment"];

describe("every action", () => {
  it("pays the burst and sustained rules on its IP and its token, first", () => {
    for (const action of ["bootstrap", "get_invoice", ...STRIPE_ACTIONS, ...CONFIRM_ACTIONS, "create_request", undefined]) {
      expect(scopes(action).slice(0, 4), String(action)).toEqual(BASE);
    }
    expect(rule("bootstrap", "client-portal:ip")).toMatchObject({ identity: IP, limit: 120, windowSeconds: 60 });
    expect(rule("bootstrap", "client-portal:ip:hour")).toMatchObject({ identity: IP, limit: 1200, windowSeconds: 3600 });
    expect(rule("bootstrap", "client-portal:token")).toMatchObject({ identity: TOKEN, limit: 60, windowSeconds: 60 });
    expect(rule("bootstrap", "client-portal:token:hour")).toMatchObject({ identity: TOKEN, limit: 400, windowSeconds: 3600 });
  });

  it("a read, or no action, pays only those", () => {
    expect(scopes("bootstrap")).toEqual(BASE);
    expect(scopes("get_invoice")).toEqual(BASE);
    expect(scopes(undefined)).toEqual(BASE);
  });

  it("keeps a missing IP as a missing identity, so the limiter skips the rule rather than pooling callers", () => {
    for (const r of portalRateLimitRules("confirm_payment", TOKEN, null)) {
      if (r.scope.endsWith(":ip") || r.scope.endsWith(":ip:hour")) expect(r.identity).toBeNull();
      else expect(r.identity).toBe(TOKEN);
    }
  });
});

describe("the actions that mint or retrieve a Stripe intent", () => {
  it("spend the Stripe budget, 30 per IP and 10 per token in 10 minutes", () => {
    for (const action of STRIPE_ACTIONS) {
      expect(rule(action, "client-portal:stripe:ip"), action).toMatchObject({ identity: IP, limit: 30, windowSeconds: 600 });
      expect(rule(action, "client-portal:stripe:token"), action).toMatchObject({ identity: TOKEN, limit: 10, windowSeconds: 600 });
      expect(scopes(action).some((s) => s.startsWith("client-portal:confirm:")), action).toBe(false);
    }
  });
});

describe("the payment confirmations", () => {
  it("spend no Stripe budget, so asking for payment forms cannot starve them", () => {
    for (const action of CONFIRM_ACTIONS) {
      expect(scopes(action).filter((s) => s.startsWith("client-portal:stripe:")), action).toEqual([]);
    }
  });

  it("have their own budget, 60 per IP and 20 per token in 10 minutes", () => {
    for (const action of CONFIRM_ACTIONS) {
      expect(rule(action, "client-portal:confirm:ip"), action).toMatchObject({ identity: IP, limit: 60, windowSeconds: 600 });
      expect(rule(action, "client-portal:confirm:token"), action).toMatchObject({ identity: TOKEN, limit: 20, windowSeconds: 600 });
    }
  });

  it("share no bucket beyond the base rules with any action that asks for a form", () => {
    const confirm = new Set(CONFIRM_ACTIONS.flatMap(scopes).filter((s) => !BASE.includes(s)));
    for (const action of STRIPE_ACTIONS) {
      for (const s of scopes(action)) expect(confirm.has(s), `${action} spends ${s}`).toBe(false);
    }
  });
});

describe("the actions that write a record into the tenant's CRM", () => {
  it("spend the create budget, 20 per IP and 5 per token an hour, and nothing else", () => {
    for (const action of ["create_request", "refer_friend"]) {
      expect(rule(action, "client-portal:create:ip"), action).toMatchObject({ identity: IP, limit: 20, windowSeconds: 3600 });
      expect(rule(action, "client-portal:create:token"), action).toMatchObject({ identity: TOKEN, limit: 5, windowSeconds: 3600 });
      expect(scopes(action), action).toHaveLength(6);
    }
  });
});

describe("client-portal", () => {
  it("limits every request by the shared rules, before it looks the token up", () => {
    const src = read(CLIENT_PORTAL);
    expect(src).toContain('from "../_shared/portal-rate-limits.ts"');
    const handler = src.slice(src.indexOf("Deno.serve("));
    const limit = handler.indexOf("enforceRateLimits(supabase, portalRateLimitRules(action, token, clientIp(req)))");
    expect(limit, "the limiter call is not where it was").toBeGreaterThanOrEqual(0);
    expect(limit).toBeLessThan(handler.indexOf("await resolveCustomer(token)"));
  });

  it("keeps no local copy of the action lists the rules are built from", () => {
    const src = read(CLIENT_PORTAL);
    expect(src).not.toContain("STRIPE_MINTING_ACTIONS");
    expect(src).not.toContain("RECORD_CREATING_ACTIONS");
    expect(src).not.toMatch(/function rateLimitRules\(/);
  });
});
