import { describe, expect, it } from "vitest";
import {
  pickSenderNumber,
  resolveOpenPhoneKey,
  sharedAccountDefaultSender,
} from "../../../supabase/functions/_shared/openphone";

/**
 * WHOSE PHONE ACCOUNT A TENANT'S TEXTS GO THROUGH.
 *
 * The OpenPhone (Quo) API key is the only thing that separates one company's
 * texts from another's. Everything after it talks to OpenPhone, not Postgres,
 * so a company_id filter does nothing there. send-document-sms,
 * send-autopay-link, process-automations and openphone-backfill all read the
 * platform's one QUO_API_KEY for every tenant: each company's invoice and quote
 * texts, carrying the customer's portal link, went out from the shared
 * workspace's first number, and a hand-made request could name any number on
 * it (IP-03). quo-comms alone had the right rule, written inline.
 *
 * The rule now lives in supabase/functions/_shared/openphone.ts, and this file
 * runs it directly. openphone-credential-wiring.test.ts holds the five edge
 * functions to it.
 */

const OWNER = "533b743b-0551-4b86-866b-dc602e6b0c2f";
const OTHER = "b3e9ffcb-5f2f-43bd-a2de-01b3b3698833";

/**
 * Stands in for Deno.env. get() reads through `this`, as Deno's does, so a
 * module that pulled `get` off the object and called it bare would throw here
 * instead of passing. Every name asked for is recorded, which pins the exact
 * secret names the module reads.
 */
class FakeEnv {
  readonly requested: string[] = [];
  private readonly values: Record<string, string | undefined>;

  constructor(values: Record<string, string | undefined>) {
    this.values = values;
  }

  get(name: string): string | undefined {
    this.requested.push(name);
    return this.values[name];
  }
}

// The documented shape of a GET /v1/phone-numbers `data` row. There is no
// `phoneNumber` field; the E.164 number is `number`.
const BOCA = { id: "PNboca0001", number: "+15615551234", formattedNumber: "(561) 555-1234", name: "Boca FBP" };
const JUPITER = { id: "PNjup0002", number: "+15615559876", formattedNumber: "(561) 555-9876", name: "Jupiter" };

describe("resolveOpenPhoneKey", () => {
  it("a company with no key of its own is refused, even though the platform key is set", () => {
    const env = new FakeEnv({ QUO_API_KEY: "platform-key" });

    const result = resolveOpenPhoneKey({ companyId: OTHER, integrationConfig: undefined, env });

    // This is the defect: every send function used the platform key for this
    // company and texted from the shared workspace.
    expect(result).toEqual({ ok: false, reason: "not_configured" });
    expect(env.requested).not.toContain("QUO_API_KEY");
  });

  it("a shared account owned by a different company is refused to the caller", () => {
    const env = new FakeEnv({ QUO_SHARED_ACCOUNT_COMPANY_ID: OWNER, QUO_API_KEY: "platform-key" });

    const result = resolveOpenPhoneKey({ companyId: OTHER, integrationConfig: null, env });

    expect(result).toEqual({ ok: false, reason: "not_configured" });
    expect(env.requested).toEqual(["QUO_SHARED_ACCOUNT_COMPANY_ID"]);
  });

  it("the company that owns the shared account gets the shared key, read under these exact names", () => {
    const env = new FakeEnv({ QUO_SHARED_ACCOUNT_COMPANY_ID: OWNER, QUO_API_KEY: " platform-key " });

    const result = resolveOpenPhoneKey({ companyId: OWNER, integrationConfig: null, env });

    expect(result).toEqual({ ok: true, apiKey: "platform-key", source: "shared" });
    // A renamed secret would leave the owner with no texting at all, silently.
    expect(env.requested).toEqual(["QUO_SHARED_ACCOUNT_COMPANY_ID", "QUO_API_KEY"]);
  });

  it.each([undefined, "", "   "])("the owner with QUO_API_KEY %j is told the shared key is missing, never ok", (key) => {
    const env = new FakeEnv({ QUO_SHARED_ACCOUNT_COMPANY_ID: OWNER, QUO_API_KEY: key });

    expect(resolveOpenPhoneKey({ companyId: OWNER, integrationConfig: undefined, env })).toEqual({
      ok: false,
      reason: "shared_key_missing",
    });
  });

  it("a company's own key wins, trimmed, even for the shared account's owner, and no secret is read", () => {
    const env = new FakeEnv({ QUO_SHARED_ACCOUNT_COMPANY_ID: OWNER, QUO_API_KEY: "platform-key" });

    const result = resolveOpenPhoneKey({ companyId: OWNER, integrationConfig: { api_key: " k " }, env });

    expect(result).toEqual({ ok: true, apiKey: "k", source: "tenant" });
    expect(env.requested).toEqual([]);
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["an array", [{ api_key: "k" }]],
    ["a string", "k"],
    ["an empty api_key", { api_key: "" }],
    ["a blank api_key", { api_key: "   " }],
    ["a numeric api_key", { api_key: 42 }],
  ])("config that is %s is not a key of the company's own", (_label, integrationConfig) => {
    const owner = new FakeEnv({ QUO_SHARED_ACCOUNT_COMPANY_ID: OWNER, QUO_API_KEY: "platform-key" });
    expect(resolveOpenPhoneKey({ companyId: OWNER, integrationConfig, env: owner })).toEqual({
      ok: true,
      apiKey: "platform-key",
      source: "shared",
    });

    const other = new FakeEnv({ QUO_SHARED_ACCOUNT_COMPANY_ID: OWNER, QUO_API_KEY: "platform-key" });
    expect(resolveOpenPhoneKey({ companyId: OTHER, integrationConfig, env: other })).toEqual({
      ok: false,
      reason: "not_configured",
    });
  });

  it.each([undefined, "", "   "])("an owner id of %j never matches a blank company id", (owner) => {
    const env = new FakeEnv({ QUO_SHARED_ACCOUNT_COMPANY_ID: owner, QUO_API_KEY: "platform-key" });

    expect(resolveOpenPhoneKey({ companyId: "", integrationConfig: null, env })).toEqual({
      ok: false,
      reason: "not_configured",
    });
    expect(resolveOpenPhoneKey({ companyId: "  ", integrationConfig: null, env })).toEqual({
      ok: false,
      reason: "not_configured",
    });
  });

  it("an owner id with stray whitespace still names its company", () => {
    const env = new FakeEnv({ QUO_SHARED_ACCOUNT_COMPANY_ID: `  ${OWNER}\n`, QUO_API_KEY: "platform-key" });

    expect(resolveOpenPhoneKey({ companyId: OWNER, integrationConfig: null, env })).toEqual({
      ok: true,
      apiKey: "platform-key",
      source: "shared",
    });
  });

  it("the env is called as a method, so passing Deno.env itself works", () => {
    const env = new FakeEnv({ QUO_SHARED_ACCOUNT_COMPANY_ID: OWNER, QUO_API_KEY: "platform-key" });
    const detached = env.get;

    // The fake really does depend on `this`; otherwise the test below proves nothing.
    expect(() => detached("QUO_API_KEY")).toThrow();
    expect(() => resolveOpenPhoneKey({ companyId: OWNER, integrationConfig: null, env })).not.toThrow();
  });
});

describe("sharedAccountDefaultSender", () => {
  it("never steers a company's own key to the shared workspace's line", () => {
    const env = new FakeEnv({ OPENPHONE_NUMBER: "+15615559876" });

    expect(sharedAccountDefaultSender("tenant", env)).toBeUndefined();
    expect(env.requested).toEqual([]);
  });

  it("gives the shared account its configured line, trimmed", () => {
    const env = new FakeEnv({ OPENPHONE_NUMBER: " PNjup0002 " });

    expect(sharedAccountDefaultSender("shared", env)).toBe("PNjup0002");
    expect(env.requested).toEqual(["OPENPHONE_NUMBER"]);
  });

  it.each([undefined, "", "   "])("gives nothing when OPENPHONE_NUMBER is %j", (value) => {
    expect(sharedAccountDefaultSender("shared", new FakeEnv({ OPENPHONE_NUMBER: value }))).toBeUndefined();
  });
});

describe("pickSenderNumber", () => {
  it.each([undefined, null, "", "   "])("with nothing requested (%j), sends from the account's first number", (requested) => {
    expect(pickSenderNumber([BOCA, JUPITER], requested)).toEqual({ ok: true, from: "PNboca0001" });
  });

  it.each([
    ["an empty list", []],
    ["no list", undefined],
    ["an object", { data: [BOCA] }],
    ["rows without an id", [{ number: "+15615551234" }, { id: "" }, { id: "   " }, { id: 7 }, null]],
  ])("an account with %s has no number to send from, whatever was requested", (_label, numbers) => {
    expect(pickSenderNumber(numbers, undefined)).toEqual({ ok: false, reason: "no_numbers" });
    expect(pickSenderNumber(numbers, "PNboca0001")).toEqual({ ok: false, reason: "no_numbers" });
  });

  it("skips malformed rows when choosing the first number", () => {
    expect(pickSenderNumber([{ number: "+15615550000" }, JUPITER], undefined)).toEqual({ ok: true, from: "PNjup0002" });
  });

  it("a requested id on the account is used", () => {
    expect(pickSenderNumber([BOCA, JUPITER], "PNjup0002")).toEqual({ ok: true, from: "PNjup0002" });
  });

  it.each(["+15615559876", "5615559876", "15615559876", "(561) 555-9876", "+1 561-555-9876"])(
    "a requested number %j on the account resolves to that line's id",
    (requested) => {
      expect(pickSenderNumber([BOCA, JUPITER], requested)).toEqual({ ok: true, from: "PNjup0002" });
    },
  );

  it("a row carrying only formattedNumber is matched by its digits", () => {
    const row = { id: "PNfmt0003", formattedNumber: "(561) 555-4321" };
    expect(pickSenderNumber([BOCA, row], "+15615554321")).toEqual({ ok: true, from: "PNfmt0003" });
  });

  it("a row in the older phoneNumber shape is still matched", () => {
    const row = { id: "PNold0004", phoneNumber: "+15615556789" };
    expect(pickSenderNumber([BOCA, row], "+15615556789")).toEqual({ ok: true, from: "PNold0004" });
  });

  it.each(["PNother", "+15615550001", "5550001"])(
    "a requested sender %j that is not on this account is refused, not passed through",
    (requested) => {
      // `body.from || first` sent whatever the caller named straight to OpenPhone.
      expect(pickSenderNumber([BOCA, JUPITER], requested)).toEqual({ ok: false, reason: "not_on_account" });
    },
  );

  it("an id-shaped value does not match a line by the digits inside it", () => {
    expect(pickSenderNumber([BOCA, JUPITER], "PN5615559876")).toEqual({ ok: false, reason: "not_on_account" });
  });

  it.each([
    ["a number", 5615559876],
    ["an object", { id: "PNjup0002" }],
    ["an array", ["PNjup0002"]],
    ["true", true],
  ])("a requested sender that is %s is refused", (_label, requested) => {
    expect(pickSenderNumber([BOCA, JUPITER], requested)).toEqual({ ok: false, reason: "not_on_account" });
  });
});
