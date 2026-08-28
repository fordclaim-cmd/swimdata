import { isSamePasswordError } from "@/lib/password-errors";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { Droplets } from "lucide-react";
import { Helmet } from "react-helmet-async";
import { PRODUCT_NAME } from "@/lib/company";

type ResetStatus = "checking" | "ready" | "invalid";

const expiredMessage = "This reset link is invalid or expired. Send yourself a fresh reset link to continue.";

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`${label} timed out — check your connection.`)), ms)
    ),
  ]);
}

export default function ResetPassword() {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState<ResetStatus>("checking");
  const [statusMessage, setStatusMessage] = useState("");
  const [resendIdentifier, setResendIdentifier] = useState("");
  const [resendLoading, setResendLoading] = useState(false);
  const { toast } = useToast();
  const navigate = useNavigate();

  useEffect(() => {
    let cancelled = false;

    const markReady = () => {
      setStatus("ready");
      setStatusMessage("");
    };

    const markInvalid = (message = expiredMessage) => {
      setStatus("invalid");
      setStatusMessage(message);
    };

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (cancelled) return;
      if (event === "PASSWORD_RECOVERY" || event === "SIGNED_IN" || session?.user) markReady();
    });

    (async () => {
      try {
        const url = new URL(window.location.href);
        const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
        const cleanUrl = () => window.history.replaceState({}, "", url.pathname);
        const urlError = url.searchParams.get("error_description") || hash.get("error_description");
        let lastError = urlError ? decodeURIComponent(urlError.replace(/\+/g, " ")) : "";

        // 1. PKCE / magic link style: ?code=...
        const code = url.searchParams.get("code");
        if (code) {
          const { error } = await supabase.auth.exchangeCodeForSession(code);
          if (!error && !cancelled) {
            markReady();
            cleanUrl();
            return;
          }
          if (error) {
            console.warn("exchangeCodeForSession failed", error);
            lastError = error.message;
          }
        }

        // 2. OTP style: ?token_hash=...&type=recovery
        const tokenHash = url.searchParams.get("token_hash");
        const type = url.searchParams.get("type");
        if (tokenHash && type === "recovery") {
          const { error } = await supabase.auth.verifyOtp({ type: "recovery", token_hash: tokenHash });
          if (!error && !cancelled) {
            markReady();
            cleanUrl();
            return;
          }
          if (error) {
            console.warn("verifyOtp failed", error);
            lastError = error.message;
          }
        }

        // 3. Hash-based: #access_token=...&refresh_token=...
        const accessToken = hash.get("access_token");
        const refreshToken = hash.get("refresh_token");
        if (accessToken && refreshToken) {
          const { error } = await supabase.auth.setSession({ access_token: accessToken, refresh_token: refreshToken });
          if (!error && !cancelled) {
            markReady();
            cleanUrl();
            return;
          }
          if (error) lastError = error.message;
        }

        // 4. Already have a session
        const { data: { session }, error: sessionError } = await supabase.auth.getSession();
        if (cancelled) return;
        // Distinguish "no session on this link" (expired) from "we couldn't
        // check"; both used to render the same expired-link dead end.
        if (sessionError) { markInvalid(sessionError.message); return; }
        if (session?.user) {
          markReady();
          return;
        }

        markInvalid(lastError || expiredMessage);
      } catch (err) {
        console.error("Reset link processing error", err);
        if (!cancelled) markInvalid(err instanceof Error ? err.message : expiredMessage);
      }
    })();

    return () => {
      cancelled = true;
      subscription.unsubscribe();
    };
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (password.length < 8) {
      toast({ title: "Password too short", description: "Must be at least 8 characters.", variant: "destructive" });
      return;
    }
    if (password !== confirm) {
      toast({ title: "Passwords don't match", variant: "destructive" });
      return;
    }
    setLoading(true);
    const { error } = await supabase.auth.updateUser({ password });
    setLoading(false);
    if (error && !isSamePasswordError(error)) {
      toast({ title: "Error", description: error.message, variant: "destructive" });
      return;
    }
    toast({ title: "Password updated", description: "You're signed in." });
    navigate("/home", { replace: true });
  }

  async function handleResend(e: React.FormEvent) {
    e.preventDefault();
    const email = resendIdentifier.trim();
    if (!email) return;
    setResendLoading(true);
    try {
      if (!email.includes("@")) {
        // Username flow: the edge function resolves the username server-side and
        // sends the reset email itself. For privacy it never returns the address,
        // so we only learn whether the request was accepted.
        const { error: fnErr } = await withTimeout(
          supabase.functions.invoke("resolve-username", { body: { username: email } }),
          10000,
          "Lookup"
        );
        // A 4xx means rejection; anything else is transport-level and must not be
        // swallowed as success.
        if (fnErr && fnErr.name !== "FunctionsHttpError") throw fnErr;
        toast({ title: "Check your inbox", description: "If an account exists, a fresh reset link has been sent." });
        setStatusMessage("A fresh reset link has been sent. Open the newest email only.");
        setResendIdentifier("");
        return;
      }

      if (email.includes("@")) {
        const { error } = await withTimeout(
          supabase.auth.resetPasswordForEmail(email, {
            redirectTo: `${window.location.origin}/reset-password`,
          }),
          15000,
          "Send reset email"
        );
        if (error) throw error;
      }

      toast({ title: "Check your inbox", description: "If an account exists, a fresh reset link has been sent." });
      setStatusMessage("A fresh reset link has been sent. Open the newest email only.");
      setResendIdentifier("");
    } catch (err: unknown) {
      toast({ title: "Couldn't send reset", description: err instanceof Error ? err.message : "Try again.", variant: "destructive" });
    } finally {
      setResendLoading(false);
    }
  }

  return (
    <div className="min-h-screen flex items-start sm:items-center justify-center px-4 py-8">
      {/* Pre-auth: there is no tenant to name here (the user is not signed in,
          and a reset link carries no company). The product is the only honest
          label — the previous title put one tenant's name on every other
          tenant's password reset. */}
      <Helmet>
        <title>{`Reset password — ${PRODUCT_NAME}`}</title>
        <meta name="robots" content="noindex" />
      </Helmet>
      <div className="w-full max-w-sm">
        <div className="flex flex-col items-center mb-8">
          <div className="flex h-14 w-14 items-center justify-center rounded-full pool-gradient">
            <Droplets className="h-7 w-7 text-primary-foreground" />
          </div>
          <h1 className="mt-3 text-2xl font-bold text-foreground">Set a new password</h1>
          <p className="text-sm text-muted-foreground">Choose something at least 8 characters.</p>
        </div>
        {status === "checking" ? (
          <p className="text-center text-sm text-muted-foreground">Checking your reset link…</p>
        ) : status === "invalid" ? (
          <div className="space-y-4">
            <p className="text-center text-sm text-muted-foreground">{statusMessage || expiredMessage}</p>
            <form onSubmit={handleResend} className="space-y-3">
              <input
                type="text"
                autoComplete="username"
                placeholder="Email or username"
                value={resendIdentifier}
                onChange={(e) => setResendIdentifier(e.target.value)}
                required
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                className="w-full rounded-lg border border-input bg-card px-4 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              />
              <button
                type="submit"
                disabled={resendLoading}
                className="w-full rounded-lg pool-gradient py-2.5 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                {resendLoading ? "Sending..." : "Send new reset link"}
              </button>
              <button
                type="button"
                onClick={() => navigate("/auth", { replace: true })}
                className="w-full rounded-lg border border-input bg-card px-4 py-2.5 text-sm font-semibold text-foreground transition-colors hover:bg-accent"
              >
                Back to sign in
              </button>
            </form>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <input
              type="password"
              autoComplete="new-password"
              placeholder="New password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              minLength={8}
              className="w-full rounded-lg border border-input bg-card px-4 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
            />
            <input
              type="password"
              autoComplete="new-password"
              placeholder="Confirm new password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              required
              minLength={8}
              className="w-full rounded-lg border border-input bg-card px-4 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
            />
            <button
              type="submit"
              disabled={loading}
              className="w-full rounded-lg pool-gradient py-2.5 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              {loading ? "Saving..." : "Update password"}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}