/**
 * Which OpenPhone (Quo) account a company's texts and call history go through.
 *
 * The API key is the tenant boundary. Everything after it talks to OpenPhone,
 * not Postgres, so a company_id filter does nothing there. Four functions read
 * the platform's one QUO_API_KEY for every company: each tenant's invoice and
 * quote texts, with the customer's portal link in them, went out from the
 * shared workspace's first number, replies landed in that workspace, and a
 * backfill copied its transcripts into whichever tenant asked (IP-03).
 *
 * quo-comms already had the right rule, written inline. It lives here now, and
 * so do the secret NAMES. Call sites pass `Deno.env` itself, so no call site
 * can hand in a different owner id or key.
 *
 * A company's own key lives in tenant_integrations.config.api_key. DO NOT
 * store one until supabase/migrations/
 * 20260916210000_openphone_keys_are_readable_only_by_the_service_role.sql is
 * applied; it is NOT YET APPLIED. Until then any signed-in member of that
 * company, technicians and read-only users included, can read config through
 * PostgREST, and the key opens the whole workspace: every transcript and text,
 * and sending as the business. After it, only the service role can read
 * config, which is how every caller of resolveOpenPhoneKey already reads it.
 *
 * Kept free of imports and of the Deno global so the app's unit tests run the
 * real rule (src/test/edge-security/openphone-credential.test.ts). The wiring
 * test next to it holds every OpenPhone caller to these helpers.
 */

/** The shape of Deno.env this module uses. Always called as env.get(), never detached. */
export type OpenPhoneEnv = { get(name: string): string | undefined };

export type OpenPhoneKeySource = "tenant" | "shared";

// The fields a branch lacks are spelled out as absent. Edge functions compile
// without strictNullChecks, and there `if (!result.ok)` does not narrow a
// union, so `result.reason` would not type-check otherwise.
export type OpenPhoneKeyResult =
  | { ok: true; apiKey: string; source: OpenPhoneKeySource; reason?: undefined }
  | { ok: false; reason: "not_configured" | "shared_key_missing"; apiKey?: undefined; source?: undefined };

export type SenderPick =
  | { ok: true; from: string; reason?: undefined }
  | { ok: false; reason: "no_numbers" | "not_on_account"; from?: undefined };

const trimmed = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/**
 * The key for this company's own OpenPhone workspace.
 *
 * A company's own key (tenant_integrations, provider 'openphone', active) wins.
 * Without one, the platform key is used only by the one company named in
 * QUO_SHARED_ACCOUNT_COMPANY_ID, because that workspace is theirs. Every other
 * company is refused. An unset or blank owner id matches nobody.
 */
export function resolveOpenPhoneKey(input: {
  companyId: string;
  integrationConfig: unknown;
  env: OpenPhoneEnv;
}): OpenPhoneKeyResult {
  const { companyId, integrationConfig, env } = input;

  if (integrationConfig && typeof integrationConfig === "object" && !Array.isArray(integrationConfig)) {
    const ownKey = trimmed((integrationConfig as Record<string, unknown>).api_key);
    if (ownKey) return { ok: true, apiKey: ownKey, source: "tenant" };
  }

  const owner = trimmed(env.get("QUO_SHARED_ACCOUNT_COMPANY_ID"));
  const caller = trimmed(companyId);
  if (!owner || !caller || owner !== caller) return { ok: false, reason: "not_configured" };

  const sharedKey = trimmed(env.get("QUO_API_KEY"));
  return sharedKey
    ? { ok: true, apiKey: sharedKey, source: "shared" }
    : { ok: false, reason: "shared_key_missing" };
}

/**
 * The line automations send from by default. OPENPHONE_NUMBER names a line on
 * the shared workspace, so it must never steer a company's own key.
 */
export function sharedAccountDefaultSender(source: OpenPhoneKeySource, env: OpenPhoneEnv): string | undefined {
  if (source !== "shared") return undefined;
  return trimmed(env.get("OPENPHONE_NUMBER")) || undefined;
}

// Only a value shaped like a phone number is compared by digits, so an id such
// as "PN5615559876" cannot match a line whose number has the same digits.
const PHONE_SHAPE = /^\+?[\d\s().-]+$/;

/** Digits in E.164 form without the plus; null when too short to compare safely. */
function comparableDigits(value: unknown): string | null {
  if (typeof value !== "string") return null;
  let digits = value.replace(/\D/g, "");
  if (digits.length === 10) digits = `1${digits}`;
  return digits.length >= 11 ? digits : null;
}

/**
 * The number to send from, chosen from the `data` rows of GET /v1/phone-numbers
 * made with this company's key.
 *
 * Nothing requested means the account's first line. A requested value must be
 * one of those lines, by id or by number, and comes back as the line's id,
 * which POST /v1/messages accepts. It used to be `body.from || first`, which
 * sent from whatever number the caller named.
 *
 * The documented row fields are `number` (E.164) and `formattedNumber`.
 * `phoneNumber` is not in the API; it is only tolerated here.
 */
export function pickSenderNumber(numbers: unknown, requested: unknown): SenderPick {
  const lines = Array.isArray(numbers)
    ? numbers.filter((row): row is Record<string, unknown> & { id: string } => {
      const id = row && typeof row === "object" ? (row as Record<string, unknown>).id : undefined;
      return typeof id === "string" && id.trim() !== "";
    })
    : [];
  if (lines.length === 0) return { ok: false, reason: "no_numbers" };

  if (requested === undefined || requested === null || (typeof requested === "string" && !requested.trim())) {
    return { ok: true, from: lines[0].id };
  }
  if (typeof requested !== "string") return { ok: false, reason: "not_on_account" };

  const wanted = requested.trim();
  const byId = lines.find((line) => line.id === wanted);
  if (byId) return { ok: true, from: byId.id };

  const wantedDigits = PHONE_SHAPE.test(wanted) ? comparableDigits(wanted) : null;
  if (wantedDigits) {
    for (const field of ["number", "formattedNumber", "phoneNumber"]) {
      const byNumber = lines.find((line) => comparableDigits(line[field]) === wantedDigits);
      if (byNumber) return { ok: true, from: byNumber.id };
    }
  }
  return { ok: false, reason: "not_on_account" };
}
