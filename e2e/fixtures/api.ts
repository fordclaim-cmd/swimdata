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

/** POST a body to an edge function and return the raw response. */
export async function invokeFunction(
  page: Page,
  name: string,
  body: unknown,
): Promise<{ status: number; body: string; json: unknown }> {
  const { url, anonKey } = await connection(page);
  const token = await accessToken(page);

  const res: APIResponse = await page.request.post(`${url}/functions/v1/${name}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      apikey: anonKey,
      "Content-Type": "application/json",
    },
    data: body,
    failOnStatusCode: false,
  });

  const text = await res.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    // Non-JSON error pages are worth seeing verbatim.
  }
  return { status: res.status(), body: text, json };
}
