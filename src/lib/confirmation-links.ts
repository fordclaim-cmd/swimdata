import { createClient } from "@supabase/supabase-js";

/**
 * Auth email link types that /email-confirmed verifies: a new signup and a
 * changed address. Recovery and invite links have their own pages. Must match
 * CONFIRMATION_TYPES in supabase/functions/_shared/auth-email-messages.ts.
 *
 * "email" is deliberately absent. The auth email hook sends nothing of that
 * type, and GoTrue's "email" verify type also accepts magic-link and recovery
 * token hashes, so accepting it would let a crafted link on our own domain
 * verify someone else's login token.
 */
export const CONFIRMATION_LINK_TYPES: ReadonlySet<string> = new Set(["signup", "email_change"]);

/**
 * A Supabase client used only to verify a confirmation link.
 *
 * verifyOtp on the app's shared client saves the session it gets back into the
 * app's storage and tells every open tab that someone signed in. A person
 * already signed in who opened a confirmation link for another account (or a
 * link someone sent them) would have had their session swapped for that
 * account's, and signing that session out again skipped the app's own
 * sign-out cleanup (offline outbox, route caches). This client keeps the
 * session in memory under its own storage key and never touches the app's.
 */
export function createConfirmationClient() {
  return createClient(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      storageKey: "onepoler-email-confirmation",
    },
  });
}
