/**
 * The one place an edge function learns where this app lives.
 *
 * WHY THIS EXISTS. Ten call sites had `https://swimdata-crm.vercel.app`
 * written into them as a literal or as a `||` fallback. That host is the
 * project's pre-rename Vercel URL, and the sites were not cosmetic:
 *
 *   * invite-user passed it to `inviteUserByEmail` as `redirectTo`, so EVERY
 *     user invite on EVERY tenant mailed a Supabase auth `token_hash` to the
 *     legacy host -- a working credential delivered to the wrong origin.
 *   * manage-invoices (x4), collect-deposit and send-autopay-link used it as
 *     the `success_url` / `cancel_url` / origin behind Stripe Checkout
 *     sessions and payment links, so a caller that sent no Origin header
 *     landed a paying customer on the wrong domain after their money moved.
 *   * process-automations built the invoice payment link from it whenever
 *     Stripe had no hosted invoice URL, and mailed that link to the customer.
 *   * send-visit-report built the report link from it under the same
 *     no-Origin fallback.
 *
 * APP_URL is already the convention here -- email-resend.ts read it for the
 * one-click unsubscribe link and nothing else did. Reading it from one shared
 * helper means the next rename is one environment variable, not a grep.
 *
 * The default is the live custom domain rather than "": a MISSING secret must
 * not be able to produce a URL that merely looks empty and gets mailed to a
 * customer as `https:///invoices/...`. It is still a default, not a policy --
 * set APP_URL in the project's function secrets and this never applies.
 */
export function appUrl(): string {
  // Trailing slashes stripped so every call site can write `${appUrl()}/path`
  // without producing a double slash.
  return (Deno.env.get("APP_URL") ?? "https://www.onepolerapp.com").replace(/\/+$/, "");
}
