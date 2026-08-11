import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { lovable } from "@/integrations/lovable";
import { Droplets, WifiOff } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { Helmet } from "react-helmet-async";
import { Preferences } from "@capacitor/preferences";
import { DEFAULT_COMPANY_NAME as COMPANY_NAME, APP_ORIGIN } from "@/lib/company";

const REMEMBER_ME_KEY = "auth_remember_email";
// Same wording whether the username is unknown or the password is wrong — never confirm an account exists.
const INVALID_LOGIN_MESSAGE = "Incorrect email/username or password.";

export default function Auth() {
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [rememberMe, setRememberMe] = useState(false);
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [isOnline, setIsOnline] = useState(true);
  const [forgotOpen, setForgotOpen] = useState(false);
  const [forgotEmail, setForgotEmail] = useState("");
  const [forgotLoading, setForgotLoading] = useState(false);
  const { toast } = useToast();

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => {
      // navigator.onLine is unreliable in preview iframes — don't block sign-in.
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);

    // Load remembered email from device storage
    Preferences.get({ key: REMEMBER_ME_KEY }).then((result) => {
      if (result.value) {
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

  // Techs sign in with the username shown on their Profile page; only the edge function
  // (service role) can map it to an email. Returns "" when it can't be resolved.
  async function resolveToEmail(value: string): Promise<string> {
    if (value.includes("@")) return value;
    const { data, error } = await withTimeout(
      supabase.functions.invoke("resolve-username", { body: { username: value } }),
      10000,
      "Lookup"
    );
    if (data?.email) return data.email;
    // A 4xx means "no such username"; anything else is a transport failure and must not be
    // reported as a bad login.
    if (error && error.name !== "FunctionsHttpError") throw error;
    return "";
  }

  async function handleGoogleSignIn() {
    setGoogleLoading(true);
    try {
      const result = await withTimeout(
        lovable.auth.signInWithOAuth("google", { redirect_uri: window.location.origin }),
        15000,
        "Google sign-in"
      );

      if (result.error) {
        toast({ title: "Error", description: result.error.message, variant: "destructive" });
        setGoogleLoading(false);
        return;
      }

      if (result.redirected) {
        // Browser will redirect to Google - don't reset loading
        return;
      }

      // Tokens received and session set - user is authenticated
    } catch (err: any) {
      toast({ title: "Error", description: err?.message || "Google sign-in failed", variant: "destructive" });
      setGoogleLoading(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);

    const typed = identifier.trim();
    try {
      const loginEmail = await resolveToEmail(typed);
      if (!loginEmail) {
        toast({ title: "Sign-in failed", description: INVALID_LOGIN_MESSAGE, variant: "destructive" });
        setLoading(false);
        return;
      }

      const { error } = await withTimeout(
        supabase.auth.signInWithPassword({ email: loginEmail, password }),
        15000,
        "Sign in"
      );
      if (error) {
        // Collapse credential errors into one message; still surface rate limits / unconfirmed email as-is.
        const isCredentialError = error.status === 400 || /invalid login/i.test(error.message);
        toast({
          title: "Sign-in failed",
          description: isCredentialError ? INVALID_LOGIN_MESSAGE : error.message,
          variant: "destructive",
        });
      } else if (rememberMe) {
        // Remember what they typed, not the resolved email — a tech expects their username back.
        await Preferences.set({ key: REMEMBER_ME_KEY, value: typed });
      } else {
        await Preferences.remove({ key: REMEMBER_ME_KEY });
      }
    } catch (err: any) {
      toast({ title: "Sign-in failed", description: err?.message || "Network error. Try again.", variant: "destructive" });
    } finally {
      setLoading(false);
    }
  }

  async function handleForgotSubmit(e: React.FormEvent) {
    e.preventDefault();
    const typed = forgotEmail.trim();
    if (!typed) return;
    setForgotLoading(true);
    try {
      const email = await resolveToEmail(typed);
      // An unresolved username gets the same confirmation as a real one — no enumeration.
      if (email) {
        const { error } = await withTimeout(
          supabase.auth.resetPasswordForEmail(email, {
            redirectTo: `${window.location.origin}/reset-password`,
          }),
          15000,
          "Send reset email"
        );
        if (error) throw error;
      }
      toast({ title: "Check your inbox", description: "If an account exists, a reset link has been sent." });
      setForgotOpen(false);
      setForgotEmail("");
    } catch (err: any) {
      toast({ title: "Couldn't send reset", description: err?.message || "Try again.", variant: "destructive" });
    } finally {
      setForgotLoading(false);
    }
  }

  return (
    <div className="relative min-h-screen overflow-y-auto flex items-start sm:items-center justify-center px-4 py-8 pb-[max(2rem,env(keyboard-inset-height))] bg-background">
      {/* Miami ambient glow */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="absolute -top-40 -left-32 h-[420px] w-[420px] rounded-full bg-aqua/25 blur-[120px]" />
        <div className="absolute -bottom-40 -right-32 h-[420px] w-[420px] rounded-full bg-gold/20 blur-[120px]" />
        <div className="absolute top-1/3 left-1/2 -translate-x-1/2 h-[300px] w-[300px] rounded-full bg-primary/15 blur-[100px]" />
      </div>
      <Helmet>
        <title>{`Sign in to ${COMPANY_NAME}`}</title>
        <meta name="description" content={`Sign in to the ${COMPANY_NAME} staff CRM to manage routes, customers, invoices, and crew schedules.`} />
        <link rel="canonical" href={`${APP_ORIGIN}/auth`} />
        <meta property="og:title" content={`Sign in to ${COMPANY_NAME}`} />
        <meta property="og:description" content={`Staff sign-in for the ${COMPANY_NAME} CRM.`} />
        <meta property="og:url" content={`${APP_ORIGIN}/auth`} />
      </Helmet>
      <div className="relative w-full max-w-sm">
        {!isOnline && (
          <div className="mb-4 flex items-center gap-2 rounded-xl border border-amber-400/30 bg-amber-100/80 supports-[backdrop-filter]:bg-amber-100/60 backdrop-blur-md px-3 py-2 text-xs font-semibold text-amber-900">
            <WifiOff className="h-4 w-4" strokeWidth={2.5} />
            <span>You're offline. Sign-in needs an internet connection.</span>
          </div>
        )}
        <div className="flex flex-col items-center mb-8">
          <div className="flex h-16 w-16 items-center justify-center rounded-3xl pool-gradient shadow-glow ring-1 ring-white/30">
            <Droplets className="h-8 w-8 text-primary-foreground" strokeWidth={2.5} />
          </div>
          <h1 className="mt-4 text-2xl font-bold text-foreground tracking-tight font-display">{COMPANY_NAME}</h1>
          <p className="text-sm text-muted-foreground mt-1">Sign in to your staff CRM</p>
        </div>

        <div className="glass-panel rounded-2xl p-6">
        <form onSubmit={handleSubmit} className="space-y-4" method="post" action="#">
          <input
            type="text"
            name="username"
            id="username"
            autoComplete="username"
            placeholder="Email or username"
            value={identifier}
            onChange={(e) => setIdentifier(e.target.value)}
            required
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            className="w-full rounded-xl border border-input bg-background/80 px-4 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-[3px] focus:ring-ring/40 focus:border-ring/50"
          />
          <input
            type="password"
            name="password"
            id="password"
            autoComplete="current-password"
            placeholder="Password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            minLength={6}
            className="w-full rounded-xl border border-input bg-background/80 px-4 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-[3px] focus:ring-ring/40 focus:border-ring/50"
          />
          <label className="flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={rememberMe}
              onChange={(e) => setRememberMe(e.target.checked)}
              className="h-4 w-4 rounded border-border accent-aqua"
            />
            <span className="text-sm text-muted-foreground">Remember me</span>
          </label>
          <button
            type="submit"
            disabled={loading || !isOnline}
            className="w-full rounded-xl pool-gradient py-2.5 text-sm font-semibold text-primary-foreground shadow-[0_8px_24px_-8px_hsl(212_100%_18%/0.45)] transition-all hover:shadow-[0_12px_30px_-10px_hsl(188_92%_42%/0.5)] hover:-translate-y-px disabled:opacity-50 disabled:hover:translate-y-0"
          >
            {loading ? "Signing in..." : "Sign In"}
          </button>
          <div className="text-center">
            <button
              type="button"
              onClick={() => { setForgotEmail(identifier); setForgotOpen(true); }}
              className="text-xs font-semibold text-primary hover:underline"
            >
              Forgot password?
            </button>
          </div>
        </form>

        <div className="relative my-4 hidden md:block">
          <div className="absolute inset-0 flex items-center">
            <span className="w-full border-t border-border" />
          </div>
          <div className="relative flex justify-center text-xs uppercase">
            <span className="bg-card/60 backdrop-blur-sm px-2 text-muted-foreground">Or</span>
          </div>
        </div>

        <button
          type="button"
          onClick={handleGoogleSignIn}
          disabled={googleLoading || !isOnline}
          className="hidden md:flex w-full items-center justify-center gap-2 rounded-xl border border-input bg-background/80 px-4 py-2.5 text-sm font-medium text-foreground transition-colors hover:bg-muted/60 disabled:opacity-50"
        >
          <svg className="h-4 w-4" viewBox="0 0 24 24">
            <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" fill="#4285F4"/>
            <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/>
            <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05"/>
            <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/>
          </svg>
          {googleLoading ? "Signing in..." : "Sign in with Google"}
        </button>
        </div>

        <p className="mt-4 text-center text-xs text-muted-foreground">
          Access is by invitation only. Contact your administrator for an account.
        </p>
      </div>

      {forgotOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[hsl(212_60%_10%/0.55)] backdrop-blur-sm px-4" onClick={() => setForgotOpen(false)}>
          <div className="glass-panel w-full max-w-sm rounded-2xl p-6" onClick={(e) => e.stopPropagation()}>
            <h2 className="text-lg font-bold text-foreground">Reset your password</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Enter your email address or username. We'll send a link to set a new password.
            </p>
            <form onSubmit={handleForgotSubmit} className="mt-4 space-y-3">
              <input
                type="text"
                autoComplete="username"
                placeholder="Email or username"
                value={forgotEmail}
                onChange={(e) => setForgotEmail(e.target.value)}
                required
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                className="w-full rounded-xl border border-input bg-background px-4 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-[3px] focus:ring-ring/40 focus:border-ring/50"
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setForgotOpen(false)}
                  className="flex-1 rounded-xl border border-input bg-background py-2.5 text-sm font-semibold text-foreground hover:bg-muted/60"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={forgotLoading}
                  className="flex-1 rounded-xl pool-gradient py-2.5 text-sm font-semibold text-primary-foreground hover:-translate-y-px transition-transform disabled:opacity-50 disabled:hover:translate-y-0"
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
