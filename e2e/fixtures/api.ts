import type { Page, APIResponse } from "@playwright/test";

/**
 * Call an edge function with the signed-in session, from a test.
 *
 * Some contracts only exist on the server. `manage-invoices` is the clearest
 * case: the UI hands it a body and shows a toast, so a broken insert surfaces
 * as "Failed to create invoice" with the real Postgres error only in the
 * function's response. Driving the endpoint directly puts that error in the
 * test output instead of behind a toast.
 *
 * Nothing here handles a password. The session already exists because the
 * fixture signed in through the real form; this only reads the token the app
 * itself stored.
 */

interface Conn {
  url: string;
  anonKey: string;
  token: string;
}

let cached: Pick<Conn, "url" | "anonKey"> | null = null;

/** Project URL and anon key, observed from a request the app itself makes. */
async function connection(page: Page): Promise<Pick<Conn, "url" | "anonKey">> {
  if (cached) return cached;

  const seen = page.waitForRequest(
    (r) => /\/rest\/v1\//.test(r.url()) && !!r.headers()["apikey"],
    { timeout: 20_000 },
  );
  // Any authenticated screen will do; this one is cheap.
  await page.goto("/customers");
  const req = await seen;

  const m = req.url().match(/^(https?:\/\/[^/]+)/);
  if (!m) throw new Error(`Could not read the project URL from ${req.url()}`);
  cached = { url: m[1], anonKey: req.headers()["apikey"] };
  return cached;
}

/** The app's own access token, as it stored it. */
async function accessToken(page: Page): Promise<string> {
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
  return token;
}

/**
 * The project's API origin, observed from a request the app itself made.
 *
 * Exported because specs were reconstructing it as `https://${ref}.supabase.co`
 * from the localStorage key. That is right today and silently wrong the moment
 * the project sits behind a custom domain or a self-hosted gateway — the tests
 * would quietly talk to a host the app never uses.
 */
export async function projectUrl(page: Page): Promise<string> {
  return (await connection(page)).url;
}

/**
 * Read rows straight from PostgREST with the signed-in session.
 *
 * For tests whose subject is a server contract, not a screen. Fetching a
 * customer id by clicking through the customers list made an API test depend on
 * list rendering, row markup and navigation timing — three things that have
 * nothing to do with the endpoint under test, and one of which made it flake.
 *
 * Still goes through the user's own session, so RLS and the tenant fence apply
 * exactly as they would in the app.
 */
export async function restSelect(
  page: Page,
  path: string,
): Promise<unknown[]> {
  const { url, anonKey } = await connection(page);
  const token = await accessToken(page);

  let res;
  try {
    res = await page.request.get(`${url}/rest/v1/${path}`, {
      headers: { Authorization: `Bearer ${token}`, apikey: anonKey },
      failOnStatusCode: false,
      timeout: 30_000,
    });
  } catch (e) {
    throw new Error(scrubSecrets(`restSelect(${path}) failed: ${(e as Error).message}`));
  }
  if (!res.ok()) {
    throw new Error(scrubSecrets(`REST ${path} failed: ${res.status()} ${(await res.text()).slice(0, 200)}`));
  }
  return (await res.json()) as unknown[];
}

/**
 * Strip bearer tokens and api keys out of anything about to be printed.
 *
 * Playwright puts the full request -- headers included -- into the message of a
 * timeout or network error, and that message reaches the line reporter, the JSON
 * report and the trace zip. A timeout here published a live `Authorization:
 * Bearer <JWT>` for the test account, which decodes to the tenant id, the role
 * and the email. Any CI run that hit the flake would have leaked it.
 */
function scrubSecrets(text: string): string {
  return text
    .replace(/Bearer\s+[A-Za-z0-9._-]+/g, "Bearer ********")
    .replace(/(apikey"?\s*[:=]\s*"?)[A-Za-z0-9._-]{20,}/gi, "$1********")
    .replace(/eyJ[A-Za-z0-9._-]{20,}/g, "<jwt redacted>");
}

/** POST a body to an edge function and return the raw response. */
export async function invokeFunction(
  page: Page,
  name: string,
  body: unknown,
): Promise<{ status: number; body: string; json: unknown }> {
  const { url, anonKey } = await connection(page);
  const token = await accessToken(page);

  let res: APIResponse;
  try {
    res = await page.request.post(`${url}/functions/v1/${name}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        apikey: anonKey,
        "Content-Type": "application/json",
      },
      data: body,
      failOnStatusCode: false,
      // Edge functions cold-start. Without this the call inherits the 10s
      // actionTimeout and flakes on the first invocation of a function that has
      // been idle -- which is most of them, most runs.
      timeout: 45_000,
    });
  } catch (e) {
    throw new Error(scrubSecrets(`invokeFunction(${name}) failed: ${(e as Error).message}`));
  }

  const text = await res.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    // Non-JSON error pages are worth seeing verbatim.
  }
  return { status: res.status(), body: text, json };
}

/**
 * Write to PostgREST with the signed-in session — insert, patch or delete.
 *
 * Route bug-hunting needs a board that does not exist in the fixture tenant
 * (which has zero route_assignments), and it needs that board torn down again.
 * Doing it through the UI is impossible: the add-a-stop path is one of the
 * things under test. Going through the user's own JWT keeps every seeded row
 * inside the tenant fence — `set_company_id` stamps company_id from the
 * session, so a seed cannot land in another company even by mistake.
 *
 * Returns the status and parsed body rather than throwing, because a seed that
 * is REJECTED is sometimes the finding.
 */
export async function restWrite(
  page: Page,
  method: "POST" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
): Promise<{ status: number; json: unknown; text: string }> {
  const { url, anonKey } = await connection(page);
  const token = await accessToken(page);

  const res = await page.request.fetch(`${url}/rest/v1/${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      apikey: anonKey,
      "Content-Type": "application/json",
      Prefer: "return=representation",
    },
    data: body === undefined ? undefined : (body as any),
    failOnStatusCode: false,
    timeout: 30_000,
  });

  const text = await res.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    // DELETE with no representation returns an empty body.
  }
  return { status: res.status(), json, text: scrubSecrets(text) };
}
