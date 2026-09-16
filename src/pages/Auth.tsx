import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { signInWithGoogle } from "@/lib/oauth";
import { Eye, EyeOff, WifiOff } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { Helmet } from "react-helmet-async";
import { Preferences } from "@capacitor/preferences";
import { isNative } from "@/lib/native";
import { DEFAULT_COMPANY_NAME as COMPANY_NAME, DEFAULT_COMPANY_DOMAIN } from "@/lib/company";
import appIcon from "@/assets/logo-lockup.png"; // trimmed/compressed copy of assets/4-wordmark-lockup.png

const REMEMBER_ME_KEY = "auth_remember_email";

/** Extract a human-readable message from an unknown thrown value. */
function errMsg(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

export default function Auth() {
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [isOnline, setIsOnline] = useState(true);
  const [forgotOpen, setForgotOpen] = useState(false);
  const [forgotEmail, setForgotEmail] = useState("");
  const [forgotLoading, setForgotLoading] = useState(false);
  const { toast } = useToast();
  // /email-confirmed hands over the address it just confirmed, in router state
  // rather than the URL, so the person only has to type their password.
  const locationState = useLocation().state as { email?: unknown } | null;
  const handedOverEmail = useRef(typeof locationState?.email === "string" ? locationState.email : "");

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => {
      // navigator.onLine is unreliable in preview iframes — don't block sign-in.
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);

    if (handedOverEmail.current) {
      setIdentifier(handedOverEmail.current);
    }

    // Load remembered email from device storage
    Preferences.get({ key: REMEMBER_ME_KEY }).then((result) => {
      if (result.value && !handedOverEmail.current) {
        setIdentifier(result.value);
        setRememberMe(true);
      }
    });

    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);

  function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
    return Promise.race([
      p,
      new Promise<T>((_, reject) =>
        setTimeout(() => reject(new Error(`${label} timed out — check your connection.`)), ms)
      ),
    ]);
  }

  async function handleGoogleSignIn() {
    setGoogleLoading(true);
    try {
      // Redirect-based OAuth through our own Supabase project. The browser
      // navigates away; the session is picked up on return by onAuthStateChange.
      const { error } = await signInWithGoogle(window.location.origin);
      if (error) {
        toast({ title: "Error", description: error.message, variant: "destructive" });
        setGoogleLoading(false);
        return;
      }
      // Redirect in progress - don't reset loading state.
    } catch (err: unknown) {
      toast({ title: "Error", description: errMsg(err, "Google sign-in failed"), variant: "destructive" });
      setGoogleLoading(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);

    const loginEmail = identifier.trim();
    try {
      if (!loginEmail.includes("@")) {
        toast({ title: "Invalid login", description: "Enter your email address.", variant: "destructive" });
        setLoading(false);
        return;
      }

      let result = await withTimeout(
        supabase.auth.signInWithPassword({ email: loginEmail, password }),
        30000,
        "Sign in"
      ).catch((err: unknown) => ({ error: { message: errMsg(err, "Sign in failed.") }, retryable: true }));

      // One silent retry: the backend can be briefly slow right after a restart.
      if (result && "retryable" in result) {
        await new Promise((r) => setTimeout(r, 1200));
        result = await withTimeout(
          supabase.auth.signInWithPassword({ email: loginEmail, password }),
          30000,
          "Sign in"
        );
      }
      const { error } = result as { error: { message: string } | null };
      if (error) {
        const msg = /invalid login credentials/i.test(error.message)
          ? "Incorrect email or password. Please try again."
          : error.message;
        setLoginError(msg);
        toast({ title: "Error", description: error.message, variant: "destructive" });
      } else if (rememberMe) {
        await Preferences.set({ key: REMEMBER_ME_KEY, value: loginEmail });
      } else {
        await Preferences.remove({ key: REMEMBER_ME_KEY });
      }
    } catch (err: unknown) {
      const msg = errMsg(err, "Network error. Try again.");
      setLoginError(/network/i.test(msg) ? "Network error — check your connection and try again." : msg);
      toast({ title: "Sign-in failed", description: msg, variant: "destructive" });
    } finally {
      setLoading(false);
    }
  }

  async function handleForgotSubmit(e: React.FormEvent) {
    e.preventDefault();
    const email = forgotEmail.trim();
    if (!email) return;
    setForgotLoading(true);
    try {
      if (!email.includes("@")) {
        toast({ title: "Enter your email", description: "Please enter the email address on your account.", variant: "destructive" });
        setForgotLoading(false);
        return;
      }
      const { error } = await withTimeout(
        supabase.auth.resetPasswordForEmail(email, {
          redirectTo: `${window.location.origin}/reset-password`,
        }),
        15000,
        "Send reset email"
      );
      if (error) throw error;
      toast({ title: "Check your inbox", description: "If an account exists, a reset link has been sent." });
      setForgotOpen(false);
      setForgotEmail("");
    } catch (err: unknown) {
      toast({ title: "Couldn't send reset", description: errMsg(err, "Try again."), variant: "destructive" });
    } finally {
      setForgotLoading(false);
    }
  }

  const inputClasses =
    "w-full rounded-lg border border-input bg-background px-4 py-2.5 text-sm text-foreground placeholder:text-muted-foreground shadow-[0_1px_2px_rgba(11,42,66,0.04)] transition-colors focus:outline-none focus:border-ring focus:ring-[3px] focus:ring-ring/25";

  // The iOS build is login-only: no in-app account creation (App Store
  // 5.1.1(v) / 3.1.1) and no Google button (Google blocks OAuth inside
  // embedded web views, and App Store 4.8 would then require Sign in with Apple).
  const loginOnly = isNative();

  return (
    <div className="relative flex min-h-screen flex-col overflow-y-auto bg-background px-4 pb-[max(1.5rem,env(keyboard-inset-height))]">
      <Helmet>
        <title>{`Sign in to ${COMPANY_NAME}`}</title>
        <meta name="description" content={`Sign in to the ${COMPANY_NAME} staff CRM to manage routes, customers, invoices, and crew schedules.`} />
        <link rel="canonical" href={`https://${DEFAULT_COMPANY_DOMAIN}/auth`} />
        <meta property="og:title" content={`Sign in to ${COMPANY_NAME}`} />
        <meta property="og:description" content={`Sign in to the ${COMPANY_NAME} staff CRM.`} />
        <meta property="og:url" content={`https://${DEFAULT_COMPANY_DOMAIN}/auth`} />
      </Helmet>

      {/* Logo */}
      <header className="flex items-center justify-center pt-10 sm:pt-14">
        <Link to="/" aria-label={`${COMPANY_NAME} home`} className="shrink-0">
          <img
            src={appIcon}
            alt={`${COMPANY_NAME} logo`}
            className="h-16 w-auto sm:h-20"
          />
        </Link>
      </header>

      <main className="flex w-full flex-1 flex-col items-center">
        <h1 className="mt-6 text-3xl font-bold tracking-tight text-foreground font-display">Sign in</h1>
        {!loginOnly && (
          <p className="mt-2 text-sm text-muted-foreground">
            or{" "}
            <Link to="/signup" className="font-semibold text-primary hover:underline">
              create an account
            </Link>
          </p>
        )}

        {!isOnline && (
          <div className="mt-6 flex w-full max-w-sm items-center gap-2 rounded-lg border border-warning/30 bg-warning-surface px-3 py-2 text-xs font-semibold text-warning-on-surface">
            <WifiOff className="h-4 w-4" strokeWidth={2.5} />
            <span>You're offline. Sign-in needs an internet connection.</span>
          </div>
        )}

        <form onSubmit={handleSubmit} method="post" action="#" className="mt-8 w-full max-w-sm space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="username" className="block text-sm font-semibold text-foreground">
              Email
            </label>
            <input
              type="email"
              inputMode="email"
              name="username"
              id="username"
              autoComplete="username"
              placeholder="Enter your email"
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
              required
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              className={inputClasses}
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="password" className="block text-sm font-semibold text-foreground">
              Password
            </label>
            <div className="relative">
              <input
                type={showPassword ? "text" : "password"}
                name="password"
                id="password"
                autoComplete="current-password"
                placeholder="Enter your password"
                value={password}
                onChange={(e) => { setPassword(e.target.value); setLoginError(null); }}
                required
                minLength={8}
                className={`${inputClasses} pr-11`}
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? "Hide password" : "Show password"}
                aria-pressed={showPassword}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-muted-foreground hover:text-foreground hover:bg-muted/60 focus:outline-none focus:ring-2 focus:ring-ring"
              >
                {showPassword ? (
                  <EyeOff className="h-4 w-4" strokeWidth={2.5} />
                ) : (
                  <Eye className="h-4 w-4" strokeWidth={2.5} />
                )}
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between">
            <label className="flex cursor-pointer select-none items-center gap-2">
              <input
                type="checkbox"
                checked={rememberMe}
                onChange={(e) => setRememberMe(e.target.checked)}
                className="h-4 w-4 rounded border-border accent-aqua"
              />
              <span className="text-sm text-muted-foreground">Remember me</span>
            </label>
            <button
              type="button"
              onClick={() => { setForgotEmail(identifier); setForgotOpen(true); }}
              className="text-sm font-semibold text-primary hover:underline"
            >
              Forgot password?
            </button>
          </div>

          {loginError && (
            <p
              role="alert"
              data-testid="login-error"
              className="rounded-lg bg-destructive/10 px-3 py-2 text-sm font-medium text-destructive"
            >
              {loginError}
            </p>
          )}

          <button
            type="submit"
            disabled={loading || !isOnline}
            className="w-full rounded-lg bg-primary py-3 text-sm font-semibold text-white transition-colors duration-150 hover:bg-primary-hover active:bg-primary-active disabled:cursor-not-allowed disabled:opacity-50"
          >
            {loading ? "Signing in..." : "Continue"}
          </button>
        </form>

        {/* Google sign-in (desktop web only — hidden on native: Google blocks
            OAuth inside embedded web views, and App Store 4.8 would then
            require Sign in with Apple) */}
        {!loginOnly && (
          <div className="w-full max-w-sm">
            <div className="relative my-6 hidden md:block">
              <div className="absolute inset-0 flex items-center">
                <span className="w-full border-t border-border" />
              </div>
              <div className="relative flex justify-center text-xs uppercase">
                <span className="bg-background px-2 text-muted-foreground">Or</span>
              </div>
            </div>

            <button
              type="button"
              onClick={handleGoogleSignIn}
              disabled={googleLoading || !isOnline}
              className="hidden md:flex w-full items-center justify-center gap-2 rounded-lg border border-input bg-background px-4 py-2.5 text-sm font-medium text-foreground transition-colors hover:bg-muted/40 disabled:opacity-50"
            >
              <svg className="h-4 w-4" viewBox="0 0 24 24">
                <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" fill="#4285F4"/>
                <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84c3.99 3.45 9.53 2.84 12.38-1.55z" fill="#34A853"/>
                <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05"/>
                <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 2.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/>
              </svg>
              {googleLoading ? "Signing in..." : "Sign in with Google"}
            </button>
          </div>
        )}

        {/* Value line + CTA, HubSpot-style */}
        {!loginOnly && (
          <div className="mt-14 flex flex-col items-center gap-4 sm:flex-row">
            <p className="text-center text-base font-bold text-heading sm:text-right">
              See how {COMPANY_NAME} keeps your pool season-ready.
            </p>
            <Link
              to="/signup"
              className="shrink-0 rounded-lg border border-primary/50 px-5 py-2 text-sm font-medium text-primary transition-colors hover:bg-aqua-light/50"
            >
              Get started
            </Link>
          </div>
        )}
      </main>

      <footer className="pb-6 pt-10 text-center text-xs text-muted-foreground">
        <p>
          ©{new Date().getFullYear()} {COMPANY_NAME}, LLC. All Rights Reserved.{" "}
          <Link to="/privacy" className="ml-1 font-semibold text-primary hover:underline">
            Privacy Policy
          </Link>{" "}
          <Link to="/terms" className="ml-1 font-semibold text-primary hover:underline">
            Terms of Service
          </Link>
        </p>
      </footer>

      {forgotOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[hsl(212_60%_10%/0.55)] backdrop-blur-sm px-4" onClick={() => setForgotOpen(false)}>
          <div className="glass-panel w-full max-w-sm rounded-2xl p-6" onClick={(e) => e.stopPropagation()}>
            <h2 className="text-lg font-bold text-foreground">Reset your password</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Enter your email address. We'll send a link to set a new password.
            </p>
            <form onSubmit={handleForgotSubmit} className="mt-4 space-y-3">
              <input
                type="email"
                inputMode="email"
                autoComplete="email"
                placeholder="Email address"
                value={forgotEmail}
                onChange={(e) => setForgotEmail(e.target.value)}
                required
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                className={inputClasses}
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setForgotOpen(false)}
                  className="flex-1 rounded-lg border border-input bg-background py-2.5 text-sm font-semibold text-foreground hover:bg-muted/40"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={forgotLoading}
                  className="flex-1 rounded-lg bg-primary py-2.5 text-sm font-semibold text-white transition-colors duration-150 hover:bg-primary-hover active:bg-primary-active disabled:opacity-50"
                >
                  {forgotLoading ? "Sending..." : "Send link"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
