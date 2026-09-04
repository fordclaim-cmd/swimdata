/**
 * THE PUBLISHABLE KEY THIS PROJECT ACTUALLY HAS, whichever generation it is.
 *
 * Supabase is migrating from the legacy `anon` JWT to `sb_publishable_...`
 * keys. During the migration a project can have both, and the platform injects
 * whichever it has under a different name: SUPABASE_ANON_KEY for the legacy
 * one, SUPABASE_PUBLISHABLE_KEY for the new. Ten functions read only the first,
 * seven of them with a `!`, so the day the legacy key is disabled those seven
 * start building a Supabase client with `undefined` as its API key -- which is
 * not a startup error, it is a 401 on the first request the function makes,
 * from ten places at once, on a change made in a dashboard rather than in a
 * deploy.
 *
 * Reading both names is what lets the legacy key be turned off without a code
 * change and without a coordinated redeploy.
 *
 * WHY THIS THROWS RATHER THAN RETURNING "".
 *   missed-visit-alerts used `Deno.env.get('SUPABASE_ANON_KEY') ?? ''` and
 *   handed the empty string to createClient. That is the fail-open shape this
 *   codebase keeps paying for: an absent credential became a present-but-empty
 *   one, the client was built, and the failure surfaced later as an
 *   unauthorized read that reads like a data problem rather than a
 *   configuration one. A missing key is a configuration fault and says so.
 */
export function publishableKey(): string {
  const value = Deno.env.get("SUPABASE_ANON_KEY") ?? Deno.env.get("SUPABASE_PUBLISHABLE_KEY");
  if (!value) {
    throw new Error(
      "Neither SUPABASE_ANON_KEY nor SUPABASE_PUBLISHABLE_KEY is set; this function cannot call the API on a caller's behalf",
    );
  }
  return value;
}
