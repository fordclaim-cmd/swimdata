import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { MailCheck } from "lucide-react";
import { MarketingLayout } from "./MarketingLayout";
import { TRIAL_DAYS } from "./plans";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";

/**
 * Flip to true only when BOTH are done:
 *  1. Phase F tenant-hardening migrations applied to the live DB
 *  2. Phase B1 handle_new_user provisioning migration applied
 * Until then signups would create auth users with no company/workspace.
 */
const SIGNUP_ENABLED = false;

export default function SignupStart() {
  const navigate = useNavigate();
  const [companyName, setCompanyName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!companyName.trim()) return setError("Enter your business name.");
    if (!email.includes("@")) return setError("Enter a valid email address.");
    if (password.length < 8) return setError("Password must be at least 8 characters.");
    setBusy(true);
    try {
      const { data, error } = await supabase.auth.signUp({
        email: email.trim(),
        password,
        options: {
          data: { company_name: companyName.trim() },
          emailRedirectTo: `${window.location.origin}/app/auth`,
        },
      });
      if (error) throw error;
      if (data.session) {
        // Email confirmation disabled — straight into the app.
        navigate("/app/home", { replace: true });
        return;
      }
      setDone(true);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Could not create your account.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <MarketingLayout>
      <Helmet>
        <title>Start your free trial — OnePolerApp</title>
        <meta name="description" content={`Create your pool service account and start your ${TRIAL_DAYS}-day free trial.`} />
        <link rel="canonical" href="https://www.onepolerapp.com/signup" />
      </Helmet>

      <section className="py-16 md:py-24">
        <div className="mx-auto max-w-md px-4">
          {done ? (
            <div className="rounded-2xl border p-8 text-center">
              <MailCheck className="mx-auto size-10 text-green-600" />
              <h1 className="mt-4 text-xl font-bold">Confirm your email</h1>
              <p className="mt-2 text-sm text-slate-600">
                We sent a confirmation link to <strong>{email}</strong>. Click it to
                activate your workspace and start your {TRIAL_DAYS}-day trial.
              </p>
            </div>
          ) : (
            <>
              <h1 className="text-3xl font-extrabold tracking-tight text-center">
                Start your free trial
              </h1>
              <p className="mt-2 text-center text-sm text-slate-600">
                {TRIAL_DAYS} days free · No credit card required
              </p>

              {!SIGNUP_ENABLED ? (
                <div className="mt-8 rounded-2xl border bg-slate-50 p-8 text-center">
                  <p className="font-semibold">We're putting the finishing touches on self-serve signup.</p>
                  <p className="mt-2 text-sm text-slate-600">
                    Want in early? Email{" "}
                    <a href="mailto:support@onepolerapp.com" className="font-medium text-sky-700 hover:underline">
                      support@onepolerapp.com
                    </a>{" "}
                    and we'll create your workspace by hand.
                  </p>
                </div>
              ) : (
              <form onSubmit={handleSubmit} className="mt-8 space-y-4 rounded-2xl border p-6 shadow-sm">
                <div className="space-y-1.5">
                  <Label htmlFor="company">Business name</Label>
                  <Input
                    id="company"
                    placeholder="e.g. Crystal Clear Pools"
                    value={companyName}
                    onChange={(e) => setCompanyName(e.target.value)}
                    autoComplete="organization"
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="email">Work email</Label>
                  <Input
                    id="email"
                    type="email"
                    placeholder="you@yourcompany.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    autoComplete="email"
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="password">Password</Label>
                  <Input
                    id="password"
                    type="password"
                    placeholder="At least 8 characters"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    autoComplete="new-password"
                    minLength={8}
                    required
                  />
                </div>

                {error && (
                  <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>
                )}

                <Button type="submit" className="w-full h-11" disabled={busy}>
                  {busy ? "Creating your workspace…" : "Create my workspace"}
                </Button>

                <p className="text-center text-xs text-slate-500">
                  Already have an account?{" "}
                  <Link to="/app/auth" className="font-medium text-sky-700 hover:underline">
                    Sign in
                  </Link>
                </p>
                </form>
                )}
                </>
                )}
        </div>
      </section>
    </MarketingLayout>
  );
}
