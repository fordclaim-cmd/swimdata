import { supabase } from "@/integrations/supabase/client";

/**
 * Google OAuth sign-in handled entirely by our own Supabase project
 * (Auth -> Providers -> Google). No third-party auth broker involved.
 *
 * Requires the Google provider to be enabled in the Supabase dashboard,
 * with the authorized redirect URI matching the deployed origin
 * (e.g. https://<our-vercel-domain>/, http://localhost:8080/ for dev).
 */
export async function signInWithGoogle(redirectTo: string = window.location.origin) {
  return supabase.auth.signInWithOAuth({
    provider: "google",
    options: {
      redirectTo,
      queryParams: { prompt: "select_account" },
    },
  });
}
