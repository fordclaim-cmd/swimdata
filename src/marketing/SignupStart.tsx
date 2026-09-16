import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { Mail, MailCheck, Lock, Building, User, CheckCircle, Shield, Sparkles, ArrowLeft } from "lucide-react";
import { MarketingLayout } from "./MarketingLayout";
import {
  plans,
  getPlan,
  priceLabel,
  priceLabelAnnual,
  ANNUAL_SAVING_PCT,
  TRIAL_DAYS,
  type PlanId,
} from "./plans";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";

/* ------------------------------------------------------------------ */
/* Self-serve signup. The B1 provisioning trigger creates the company  */
/* + owner profile + 14-day trial on auth.users insert.                */
/*                                                                     */
/* The Billing step hands off to Stripe Checkout via the               */
/* create-subscription-checkout edge function. It used to invoke a     */
/* function named "stripe-setup-intent" that was never written, throw  */
/* away the response, and navigate on regardless — so nobody could     */
/* actually buy anything. Free-tier signups skip billing entirely.     */
/* ------------------------------------------------------------------ */

const STEPS = ["Your plan", "Your details", "Billing", "Done"] as const;
type Step = (typeof STEPS)[number];

export default function SignupStart() {
  const navigate = useNavigate();
  // A browser that still holds a session (a test account, an old login) must
  // not quietly sign up a second user underneath it: signUp would swap the
  // session and the person would land on the wrong company's paywall with no
  // idea why. Say who is signed in and offer the two honest exits.
  const { user: signedInUser, loading: authLoading, signOut } = useAuth();
  const alreadySignedIn = !authLoading && !!signedInUser;
  const [step, setStep] = useState<Step>("Your plan");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // form state
  const [planId, setPlanId] = useState<PlanId>(
    plans.find((p) => p.defaultChoice)?.id ?? "starter",
  );
  const [annual, setAnnual] = useState(false);
  const [companyName, setCompanyName] = useState("");
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [done, setDone] = useState(false);

  const currentPlan = getPlan(planId);
  const isFree = currentPlan.price === 0;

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
          emailRedirectTo: `${window.location.origin}/email-confirmed`,
        },
      });
      if (error) throw error;

      if (data.session) {
        // Email confirmation disabled — the account is live now.
        // Free tier has nothing to pay for, so go straight into the app.
        if (isFree) {
          navigate("/home", { replace: true });
          return;
        }
        setStep("Billing");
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

  /**
   * Hand off to Stripe Checkout. The trial is already running (the signup
   * trigger set trial_ends_at), and create-subscription-checkout carries the
   * remaining days across as the subscription's trial_end — so adding a card
   * today never costs the customer days they were promised.
   *
   * The account only becomes `active` when stripe-platform-webhook receives
   * checkout.session.completed. Returning from Stripe is not proof of payment.
   */
  async function handleBillingSetup() {
    setBusy(true);
    setError(null);
    try {
      const { data, error: fnError } = await supabase.functions.invoke(
        "create-subscription-checkout",
        { body: { plan_id: planId, interval: annual ? "year" : "month" } },
      );
      if (fnError) throw fnError;
      if (!data?.url) throw new Error("Stripe did not return a checkout URL.");

      // Full-page navigation, not SPA routing — this leaves our origin.
      window.location.assign(data.url as string);
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : "We couldn't open checkout. Your trial is still active — you can add a card any time from Settings → Billing.",
      );
      setBusy(false);
    }
  }

  /** Skip payment for now; the trial runs either way. */
  function handleSkipBilling() {
    navigate("/home", { replace: true });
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
          {!alreadySignedIn && <div className="mb-8">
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
          </div>}

          {alreadySignedIn ? (
            <div className="rounded-2xl border bg-white p-8 text-center shadow-sm">
              <User className="mx-auto size-10 text-sky-600" />
              <h1 className="mt-4 text-xl font-bold">You&apos;re already signed in</h1>
              <p className="mt-2 text-sm text-slate-600">
                This browser is signed in as <strong>{signedInUser?.email}</strong>. To create a
                separate company, sign out first. To keep using that account, go to your dashboard.
              </p>
              <div className="mt-6 flex flex-col gap-2 sm:flex-row sm:justify-center">
                <Button type="button" variant="outline" onClick={() => void signOut()}>
                  Sign out and start fresh
                </Button>
                <Button type="button" onClick={() => navigate("/home")}>
                  Go to my dashboard
                </Button>
              </div>
            </div>
          ) : done ? (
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
                    {TRIAL_DAYS} days free on paid plans · No credit card required · Free plan is free forever
                  </p>

                  <div className="mt-5 flex justify-center">
                    <div
                      role="group"
                      aria-label="Billing interval"
                      className="inline-flex items-center gap-1 rounded-full border bg-slate-50 p-1 text-sm font-medium"
                    >
                      <button
                        type="button"
                        aria-pressed={!annual}
                        className={`rounded-full px-4 py-1.5 ${!annual ? "bg-white shadow" : "text-slate-500"}`}
                        onClick={() => setAnnual(false)}
                      >
                        Monthly
                      </button>
                      <button
                        type="button"
                        aria-pressed={annual}
                        className={`rounded-full px-4 py-1.5 ${annual ? "bg-white shadow" : "text-slate-500"}`}
                        onClick={() => setAnnual(true)}
                      >
                        Annual
                        <span className="ml-1 rounded-full bg-green-100 px-2 py-0.5 text-xs text-green-700">
                          save {ANNUAL_SAVING_PCT}%
                        </span>
                      </button>
                    </div>
                  </div>

                  <div className="mt-6 grid gap-4 sm:grid-cols-3">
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
                        <div className="flex items-baseline justify-between gap-2">
                          <h3 className="font-bold">{p.name}</h3>
                          <span className="text-2xl font-bold text-sky-700">
                            {annual ? priceLabelAnnual(p) : priceLabel(p)}
                            {p.price > 0 && <span className="text-sm font-medium text-slate-500">/mo</span>}
                          </span>
                        </div>
                        {annual && p.price > 0 && (
                          <p className="text-xs text-slate-400">billed annually</p>
                        )}
                        <p className="mt-1 text-sm text-slate-600 flex-1">{p.description}</p>
                        <ul className="mt-3 space-y-1.5 text-sm">
                          {p.features.map((f) => (
                            <li key={f} className="flex items-start gap-2 text-slate-600">
                              <CheckCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" />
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
                    Add a card now and you won't be charged until{" "}
                    {new Date(Date.now() + TRIAL_DAYS * 86_400_000).toLocaleDateString(undefined, {
                      month: "long",
                      day: "numeric",
                    })}
                    .
                  </p>

                  <div className="rounded-xl bg-slate-50 p-4">
                    <div className="flex items-baseline justify-between">
                      <span className="font-semibold">{currentPlan.name}</span>
                      <span className="text-lg font-bold text-sky-700">
                        {annual ? priceLabelAnnual(currentPlan) : priceLabel(currentPlan)}
                        <span className="text-sm font-medium text-slate-500">/mo</span>
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-500">
                      {annual ? "Billed annually" : "Billed monthly"} · {currentPlan.blurb} · Cancel any time
                    </p>
                    <p className="mt-3 flex items-center gap-1.5 text-xs text-slate-500">
                      <Sparkles className="h-3.5 w-3.5 text-sky-600" />
                      Payment is handled by Stripe. We never see your card details.
                    </p>
                  </div>

                  {error && (
                    <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
                      {error}
                    </p>
                  )}

                  <div className="flex flex-col-reverse gap-3 pt-2 sm:flex-row">
                    <button
                      type="button"
                      onClick={handleSkipBilling}
                      className="flex-1 text-center text-sm font-medium text-sky-700 hover:underline"
                    >
                      Skip for now, go to dashboard
                    </button>
                    <Button
                      type="button"
                      variant="default"
                      className="flex-1 h-11"
                      onClick={handleBillingSetup}
                      disabled={busy}
                    >
                      {busy ? "Opening Stripe…" : "Continue to payment"}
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
