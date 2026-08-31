import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clientIp,
  enforceRateLimits,
  type RateLimitRule,
  rateLimitedResponse,
} from "../../../supabase/functions/_shared/rate-limit";

/**
 * THE SHARED RATE LIMITER, ASSERTED DIRECTLY.
 *
 * The counting itself lives in SQL (public.rate_limit_hit) and its boundary was
 * measured against the deployed endpoints: get-visit-report served 30x 404 then
 * 429, and client-portal served exactly 60x 401 and 20x 429 out of 80 requests
 * fired twelve-at-a-time. Those runs prove the atomic upsert. They cannot be
 * repeated in CI, and they say nothing about the four decisions this MODULE
 * makes on top of it, each of which is a security property in its own right:
 *
 *   1. it hashes the identity, so the counter table never accumulates a
 *      plaintext list of live portal tokens;
 *   2. it skips a rule whose identity is missing, rather than pooling every
 *      unidentifiable caller into one shared bucket that any of them can drain;
 *   3. it stops at the first rejection, so a flood on one identity cannot spend
 *      an unrelated identity's budget;
 *   4. it fails OPEN when the counter is unreachable, because every endpoint
 *      behind it is a database client that is about to fail anyway, and a
 *      limiter that takes the customer portal down to protect it has cost more
 *      than it saved.
 *
 * Those are what this file is about.
 */

/** Records every rpc() call and answers with whatever the test queued. */
function fakeClient(answers: Array<{ data: unknown; error: unknown }>) {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  let i = 0;
  return {
    calls,
    rpc(fn: string, args: Record<string, unknown>) {
      calls.push({ fn, args });
      const answer = answers[i++] ?? { data: [{ is_allowed: true }], error: null };
      return Promise.resolve(answer);
    },
  };
}

const allow = { data: [{ is_allowed: true, hit_count: 1, retry_after_seconds: 0 }], error: null };
const deny = { data: [{ is_allowed: false, hit_count: 99, retry_after_seconds: 42 }], error: null };

let warn: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  error = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  warn.mockRestore();
  error.mockRestore();
});

describe("bucket keys", () => {
  it("never sends the raw identity to the database", async () => {
    const token = "a-real-looking-portal-token-9f3c1e";
    const client = fakeClient([allow]);
    await enforceRateLimits(client, [
      { scope: "client-portal:token", identity: token, limit: 60, windowSeconds: 60 },
    ]);

    const sent = JSON.stringify(client.calls[0]!.args);
    // The whole point of hashing. If this ever fails, the limiter table has
    // become a list of every valid portal token in the product.
    expect(sent).not.toContain(token);
    expect(client.calls[0]!.args.p_bucket).toMatch(/^client-portal:token:[0-9a-f]{32}$/);
  });

  it("keys the same identity differently per scope", async () => {
    const client = fakeClient([allow, allow]);
    await enforceRateLimits(client, [
      { scope: "client-portal:ip", identity: "203.0.113.7", limit: 120, windowSeconds: 60 },
      { scope: "get-visit-report:ip", identity: "203.0.113.7", limit: 60, windowSeconds: 60 },
    ]);
    // One visitor hitting two endpoints must not spend one budget twice.
    expect(client.calls[0]!.args.p_bucket).not.toBe(client.calls[1]!.args.p_bucket);
  });

  it("is stable for the same scope and identity", async () => {
    const client = fakeClient([allow, allow]);
    const rule: RateLimitRule = {
      scope: "client-portal:token", identity: "tok", limit: 60, windowSeconds: 60,
    };
    await enforceRateLimits(client, [rule]);
    await enforceRateLimits(client, [rule]);
    // A key that drifted between requests would reset the count every time and
    // limit nothing at all.
    expect(client.calls[0]!.args.p_bucket).toBe(client.calls[1]!.args.p_bucket);
  });
});

describe("missing identities", () => {
  it.each([null, undefined, "", "   "])("skips the rule entirely for %o", async (identity) => {
    const client = fakeClient([allow]);
    const decision = await enforceRateLimits(client, [
      { scope: "x:ip", identity: identity as string | null, limit: 5, windowSeconds: 60 },
    ]);
    // NOT a shared "unknown" bucket: that would let one caller with no
    // X-Forwarded-For lock out every other caller who also has none.
    expect(client.calls).toHaveLength(0);
    expect(decision.allowed).toBe(true);
  });

  it("still applies the rules that do have an identity", async () => {
    const client = fakeClient([deny]);
    const decision = await enforceRateLimits(client, [
      { scope: "x:ip", identity: null, limit: 5, windowSeconds: 60 },
      { scope: "x:token", identity: "tok", limit: 5, windowSeconds: 60 },
    ]);
    expect(client.calls).toHaveLength(1);
    expect(decision.allowed).toBe(false);
    expect(decision.rejectedBy).toBe("x:token");
  });
});

describe("ordering", () => {
  it("stops at the first rejection and does not charge later rules", async () => {
    const client = fakeClient([deny, allow]);
    const decision = await enforceRateLimits(client, [
      { scope: "first", identity: "a", limit: 1, windowSeconds: 60 },
      { scope: "second", identity: "b", limit: 1, windowSeconds: 60 },
    ]);
    expect(decision).toEqual({ allowed: false, retryAfterSeconds: 42, rejectedBy: "first" });
    // "second" was never incremented. A flood on one identity must not drain
    // the budget of an unrelated one that shares a later rule.
    expect(client.calls).toHaveLength(1);
  });

  it("evaluates every rule when all of them allow", async () => {
    const client = fakeClient([allow, allow, allow]);
    const decision = await enforceRateLimits(client, [
      { scope: "a", identity: "1", limit: 9, windowSeconds: 60 },
      { scope: "b", identity: "2", limit: 9, windowSeconds: 60 },
      { scope: "c", identity: "3", limit: 9, windowSeconds: 60 },
    ]);
    expect(decision.allowed).toBe(true);
    expect(client.calls).toHaveLength(3);
  });

  it("passes each rule its own window and limit", async () => {
    const client = fakeClient([allow]);
    await enforceRateLimits(client, [
      { scope: "s", identity: "i", limit: 10, windowSeconds: 600 },
    ]);
    expect(client.calls[0]!.fn).toBe("rate_limit_hit");
    expect(client.calls[0]!.args.p_max_hits).toBe(10);
    expect(client.calls[0]!.args.p_window_seconds).toBe(600);
  });
});

describe("failing open", () => {
  it("allows the request when the counter errors, and says so", async () => {
    const client = fakeClient([{ data: null, error: { message: "connection refused" } }]);
    const decision = await enforceRateLimits(client, [
      { scope: "s", identity: "i", limit: 1, windowSeconds: 60 },
    ]);
    expect(decision.allowed).toBe(true);
    // Silence here would mean the limiter could be off for weeks unnoticed.
    expect(error).toHaveBeenCalled();
  });

  it("allows the request when the counter answers in a shape it does not recognise", async () => {
    const client = fakeClient([{ data: [{ unexpected: true }], error: null }]);
    const decision = await enforceRateLimits(client, [
      { scope: "s", identity: "i", limit: 1, windowSeconds: 60 },
    ]);
    expect(decision.allowed).toBe(true);
    expect(error).toHaveBeenCalled();
  });

  it("keeps checking the remaining rules after one fails", async () => {
    const client = fakeClient([{ data: null, error: { message: "boom" } }, deny]);
    const decision = await enforceRateLimits(client, [
      { scope: "broken", identity: "i", limit: 1, windowSeconds: 60 },
      { scope: "working", identity: "j", limit: 1, windowSeconds: 60 },
    ]);
    // One rule losing its counter must not disable the others.
    expect(decision.allowed).toBe(false);
    expect(decision.rejectedBy).toBe("working");
  });

  it("reads a single row as well as an array", async () => {
    const client = fakeClient([{ data: { is_allowed: false, retry_after_seconds: 7 }, error: null }]);
    const decision = await enforceRateLimits(client, [
      { scope: "s", identity: "i", limit: 1, windowSeconds: 60 },
    ]);
    expect(decision).toEqual({ allowed: false, retryAfterSeconds: 7, rejectedBy: "s" });
  });
});

describe("the 429", () => {
  it("carries Retry-After and refuses to be cached", async () => {
    const res = rateLimitedResponse(
      { allowed: false, retryAfterSeconds: 48, rejectedBy: "client-portal:token" },
      { "Access-Control-Allow-Origin": "*" },
    );
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("48");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
  });

  it("says the same thing to everybody", async () => {
    const res = rateLimitedResponse(
      { allowed: false, retryAfterSeconds: 30, rejectedBy: "lead-intake:failed-auth:ip" },
      {},
    );
    const body = await res.text();
    // A 429 that named the rule would confirm the caller's secret was wrong,
    // or that their token was the one being counted -- the exact disclosure the
    // 401 next to it is careful not to make.
    expect(body).not.toContain("failed-auth");
    expect(body).not.toContain("lead-intake");
    expect(JSON.parse(body)).toEqual({
      error: "Too many requests. Please wait a moment and try again.",
    });
  });

  it("never emits a Retry-After of zero", () => {
    const res = rateLimitedResponse(
      { allowed: false, retryAfterSeconds: 0, rejectedBy: "s" },
      {},
    );
    // The SQL side already floors this at 1; a 0 here would invite an
    // immediate retry and turn the limiter into a busy-wait.
    expect(Number(res.headers.get("Retry-After"))).toBeGreaterThan(0);
  });
});

describe("clientIp", () => {
  const req = (headers: Record<string, string>) =>
    new Request("https://example.test/", { headers });

  it("takes the left-most X-Forwarded-For entry", () => {
    // Everything after the first entry is a proxy hop, not the caller.
    expect(clientIp(req({ "x-forwarded-for": "203.0.113.7, 70.41.3.18, 150.172.238.178" })))
      .toBe("203.0.113.7");
  });

  it("trims whitespace", () => {
    expect(clientIp(req({ "x-forwarded-for": "  203.0.113.7 " }))).toBe("203.0.113.7");
  });

  it("falls back to CF-Connecting-IP", () => {
    expect(clientIp(req({ "cf-connecting-ip": "198.51.100.4" }))).toBe("198.51.100.4");
  });

  it("returns null rather than a placeholder when it cannot tell", () => {
    // Feeds the identity: null path above, which SKIPS the rule instead of
    // inventing a bucket that every anonymous caller would share.
    expect(clientIp(req({}))).toBeNull();
    expect(clientIp(req({ "x-forwarded-for": "" }))).toBeNull();
    expect(clientIp(req({ "x-forwarded-for": " , 70.41.3.18" }))).toBeNull();
  });
});
