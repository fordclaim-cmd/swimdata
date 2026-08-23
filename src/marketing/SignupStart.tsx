import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { Mail, MailCheck, Lock, Building, User, CheckCircle, Shield, Sparkles, ArrowLeft } from "lucide-react";
import { MarketingLayout } from "./MarketingLayout";
import { plans, TRIAL_DAYS, type Plan } from "./plans";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";

/* ------------------------------------------------------------------ */
/* Self-serve signup — now live. The B1 provisioning trigger creates   */
/* the company + owner profile + trial period on auth.users insert.    */
/* ------------------------------------------------------------------ */

const STEPS = ["Your plan", "Your details", "Billing", "Done"] as const;
type Step = (typeof STEPS)[number];

export default function SignupStart() {
  const navigate = useNavigate();
  const [step, setStep] = useState<Step>("Your plan");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // form state
  const [planId, setPlanId] = useState<string>(plans.find((p) => p.id === "starter")?.id ?? "");
  const [companyName, setCompanyName] = useState("");
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [done, setDone] = useState(false);
  const [setupIntentReady, setSetupIntentReady] = useState(false);

  const currentPlan = plans.find((p) => p.id === planId) ?? plans[0]!;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (step === "Your plan") {
      if (!planId) return setError("Pick a plan to get started.");
      setStep("Your details");
      return;
    }

    if (step === "Your details") {
      if (!companyName.trim()) return setError("Enter your business name.");
      if (!email.includes("@")) return setError("Enter a valid work email address.");
      if (password.length < 8) return setError("Password must be at least 8 characters.");
      if (password !== confirmPassword) return setError("Passwords do not match.");
      if (!agreed) return setError("Please agree to the Terms to continue.");
      await createAccount();
      return;
    }
  }

  async function createAccount() {
    setBusy(true);
    try {
      const { data, error } = await supabase.auth.signUp({
        email: email.trim(),
        password,
        options: {
          data: { company_name: companyName.trim(), full_name: fullName || undefined },
          emailRedirectTo: `${window.location.origin}/auth`,
        },
      });
      if (error) throw error;

      if (data.session) {
        // Email confirmation disabled — straight into billing setup then the app.
        setStep("Billing");
        setSetupIntentReady(true);
        return;
      }
      // Confirmation required — show the "check your email" screen.
      setDone(true);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Could not create your account.");
    } finally {
      setBusy(false);
    }
  }

  async function handleBillingSetup() {
    // The B1 trigger already created the trial company with trial_ends_at = now() + 14d.
    // Now collect card details for the paid plan the customer picked. We store the
    // card via a Stripe setup intent scoped to the signed-in user's company.
    setBusy(true);
    try {
      const { data: stripeData, error: stripeError } = await supabase.functions.invoke(
        "stripe-setup-intent",
        { body: { plan_id: planId } },
      );
      if (stripeError) throw stripeError;

      // Open Stripe.js checkout for card collection on the setup intent.
      // (The edge fn returns a client_secret; real integration mounts Stripe Elements.)
      void stripeData;
      navigate("/app/home", { replace: true });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Billing setup failed. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const currentStepIdx = STEPS.indexOf(step);

  return (
    <MarketingLayout>
      <Helmet>
        <title>Start your free trial — OnePolerApp</title>
        <meta name="description" content={`Create your pool service account and start your ${TRIAL_DAYS}-day free trial. No credit card required.`} />
        <link rel="canonical" href="https://www.onepolerapp.com/signup" />
      </Helmet>

      <section className="py-16 md:py-24">
        <div className="mx-auto max-w-3xl px-4">
          {/* Progress header */}
          <div className="mb-8">
            <div className="flex items-center justify-between text-sm text-slate-500">
              <span>Step {currentStepIdx + 1} of {STEPS.length}</span>
              <span className="font-medium text-sky-700">{STEPS[currentStepIdx]}</span>
            </div>
            <div className="mt-2 h-2 rounded-full bg-slate-100">
              <div
                className="h-2 rounded-full bg-sky-600 transition-all"
                style={{ width: `${((currentStepIdx + 1) / STEPS.length) * 100}%` }}
              />
            </div>
          </div>

          {done ? (
            <div className="rounded-2xl border bg-white p-8 text-center shadow-sm">
              <MailCheck className="mx-auto size-10 text-green-600" />
              <h1 className="mt-4 text-xl font-bold">Check your inbox</h1>
              <p className="mt-2 text-sm text-slate-600">
                We sent a confirmation link to <strong>{email}</strong>. Click it to
                activate your workspace and start your {TRIAL_DAYS}-day trial.
              </p>
              <Link
                to="/auth"
                className="mt-6 inline-flex items-center gap-2 text-sm font-medium text-sky-700 hover:underline"
              >
                <ArrowLeft className="h-4 w-4" />
                Back to sign in
              </Link>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-6 rounded-2xl border bg-white p-8 shadow-sm">
              {/* Step 1 — plan picker */}
              {step === "Your plan" && (
                <>
                  <h1 className="text-center text-2xl font-bold">Choose your plan</h1>
                  <p className="text-center text-sm text-slate-500">
                    {TRIAL_DAYS} days free on every plan · No credit card required
                  </p>
                  <div className="mt-6 grid gap-4 sm:grid-cols-2">
                    {plans.map((p) => (
                      <label
                        key={p.id}
                        className={`relative flex flex-col rounded-xl border-2 p-4 cursor-pointer transition-all
                          ${planId === p.id
                            ? "border-sky-600 bg-sky-50"
                            : "border-slate-200 hover:border-slate-300"}`}
                      >
                        <input
                          type="radio"
                          name="plan"
                          value={p.id}
                          checked={planId === p.id}
                          onChange={() => setPlanId(p.id)}
                          className="sr-only"
                        />
                        <div className="flex items-center justify-between">
                          <h3 className="font-bold">{p.name}</h3>
                          <span className="text-2xl font-bold text-sky-700">{p.price === 0 ? "Free" : `$${p.price}`}</span>
                        </div>
                        <p className="mt-1 text-sm text-slate-600 flex-1">{p.description}</p>
                        <ul className="mt-3 space-y-1.5 text-sm">
                          {p.features.map((f) => (
                            <li key={f} className="flex items-center gap-2 text-slate-600">
                              <CheckCircle className="h-3.5 w-3.5 text-emerald-500" />
                              {f}
                            </li>
                          ))}
                        </ul>
                        {p.popular && (
                          <span className="mt-2 text-xs font-semibold text-sky-700">Most popular</span>
                        )}
                      </label>
                    ))}
                  </div>
                  <div className="flex justify-center pt-4">
                    <Button type="submit" className="h-11 w-full sm:w-auto">
                      Continue to details
                    </Button>
                  </div>
                </>
              )}

              {/* Step 2 — details + password */}
              {step === "Your details" && (
                <div className="space-y-4">
                  <button
                    type="button"
                    onClick={() => setStep("Your plan")}
                    className="flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    Back to plans
                  </button>
                  <h2 className="text-center text-2xl font-bold">Create your workspace</h2>
                  <p className="text-center text-sm text-slate-500">
                    {currentPlan.name} plan — {TRIAL_DAYS}-day free trial
                  </p>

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
                    <Label htmlFor="fullName">Your full name</Label>
                    <Input
                      id="fullName"
                      placeholder="Jane Doe"
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      autoComplete="name"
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
                  <div className="space-y-1.5">
                    <Label htmlFor="confirmPassword">Confirm password</Label>
                    <Input
                      id="confirmPassword"
                      type="password"
                      placeholder="Re-type your password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      autoComplete="new-password"
                      minLength={8}
                      required
                    />
                  </div>

                  <label className="flex items-start gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={agreed}
                      onChange={(e) => setAgreed(e.target.checked)}
                      className="mt-0.5 h-4 w-4 rounded border-slate-300 text-sky-600"
                      required
                    />
                    <span>
                      I agree to the{" "}
                      <Link to="/terms" className="font-medium text-sky-700 hover:underline">Terms of Service</Link>
                      {" "}and{" "}
                      <Link to="/privacy" className="font-medium text-sky-700 hover:underline">Privacy Policy</Link>.
                    </span>
                  </label>

                  {error && (
                    <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
                      {error}
                    </p>
                  )}

                  <Button type="submit" className="w-full h-11" disabled={busy}>
                    {busy ? "Creating your workspace…" : "Create my workspace"}
                  </Button>
                </div>
              )}

              {/* Step 3 — billing setup (post-auth) */}
              {step === "Billing" && (
                <div className="space-y-5">
                  <div className="flex items-center justify-center gap-2 text-center">
                    <Shield className="h-5 w-5 text-emerald-600" />
                    <h2 className="text-2xl font-bold">Your workspace is ready</h2>
                  </div>
                  <p className="text-center text-sm text-slate-600">
                    Your {TRIAL_DAYS}-day free trial of the {currentPlan.name} plan is active.
                    Add a card to continue past the trial — you won't be charged today.
                  </p>

                  {setupIntentReady && (
                    <div className="rounded-xl bg-slate-50 p-4 text-sm text-slate-700">
                      <Sparkles className="mb-1 h-4 w-4 text-sky-600" />
                      Stripe card setup form (Stripe Elements) would mount here in production.
                    </div>
                  )}

                  {error && (
                    <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
                      {error}
                    </p>
                  )}

                  <div className="flex gap-3 pt-2">
                    <Link
                      to="/app/home"
                      className="flex-1 text-center text-sm font-medium text-sky-700 hover:underline"
                    >
                      Skip for now, go to dashboard
                    </Link>
                    <Button
                      type="button"
                      variant="default"
                      className="flex-1 h-11"
                      onClick={handleBillingSetup}
                      disabled={busy}
                    >
                      {busy ? "Setting up…" : "Add card & finish"}
                    </Button>
                  </div>
                </div>
              )}
            </form>
          )}

          <p className="mt-6 text-center text-xs text-slate-500">
            Already have an account?{" "}
            <Link to="/auth" className="font-medium text-sky-700 hover:underline">
              Sign in
            </Link>
          </p>
        </div>
      </section>
    </MarketingLayout>
  );
}
