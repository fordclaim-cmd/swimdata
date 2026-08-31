/**
 * CLIENT PORTAL TOKENS — the one place a portal credential is minted.
 *
 * `client_portal_tokens.token` is a bearer credential. client-portal runs with
 * verify_jwt=false and a service-role client, so possession of this string is
 * the entire authentication story for a homeowner's quotes, invoices and
 * payment surface. It is a password that gets emailed and texted.
 *
 * It was being minted in four places, each with its own copy of the byte loop
 * and its own idea of how long a link should live (365 days in three of them,
 * nothing at all on the INSERT path, which is how links became immortal). Four
 * copies of a credential generator is four places for one of them to quietly
 * become Math.random(), and nobody would notice until it was in an audit.
 *
 * ENTROPY: 32 bytes from crypto.getRandomValues — 256 bits, CSPRNG. Rendered
 * as 64 lowercase hex characters, which survives being pasted into a URL, an
 * SMS and an email client that likes to "helpfully" linkify things. 256 bits is
 * far past guessing: there is no rate limit on POST /client-portal, so the only
 * thing standing between an attacker and another customer's invoices is the
 * width of this number.
 *
 * LIFETIME: 90 days. The database is the authority — expires_at is NOT NULL
 * with a 90-day default and client_portal_token_guard() caps any value handed
 * to it at 90 days out — but the callers state it explicitly anyway, because a
 * mint site that says nothing about expiry is exactly what shipped the
 * immortal-token finding.
 */

/** How long a freshly issued portal link lives. Mirrored by the DB default. */
export const PORTAL_TOKEN_TTL_DAYS = 90;

/**
 * A fresh portal token: 256 bits of CSPRNG randomness as 64 hex characters.
 */
export function newPortalToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The expiry to write alongside a freshly minted token. */
export function portalTokenExpiry(): string {
  return new Date(Date.now() + PORTAL_TOKEN_TTL_DAYS * 86_400_000).toISOString();
}

/**
 * Is a token row still usable? Both revocation columns are consulted:
 * `revoked` is what client-portal historically read, `revoked_at` is the column
 * the original schema shipped and the one a hand-written revocation reaches
 * for. A null expiry counts as UNUSABLE — a credential with no stated lifetime
 * is one this codebase has already been bitten by.
 */
export function portalTokenIsLive(
  row: { revoked?: boolean | null; revoked_at?: string | null; expires_at?: string | null } | null,
): boolean {
  if (!row) return false;
  if (row.revoked || row.revoked_at) return false;
  if (!row.expires_at) return false;
  return new Date(row.expires_at).getTime() > Date.now();
}
