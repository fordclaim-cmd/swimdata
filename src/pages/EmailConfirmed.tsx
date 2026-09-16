import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { CheckCircle2, Loader2, MailCheck, MailWarning } from "lucide-react";
import { isAuthRetryableFetchError, type EmailOtpType } from "@supabase/supabase-js";
import { PRODUCT_NAME } from "@/lib/company";
import { CONFIRMATION_LINK_TYPES, createConfirmationClient } from "@/lib/confirmation-links";
import appIcon from "@/assets/logo-lockup.png";

/**
 * Where the "Confirm your email" link lands.
 *
 * The auth-email-hook sends links of the form
 *   /email-confirmed?token_hash=…&type=signup|email_change
 * Nothing in the app used to read that token for a signup, so clicking the link
 * confirmed nothing and dropped the person on the marketing home page. This
 * page is the reader.
 *
 * It verifies only when the person presses the button. Corporate mail
 * filters (Defender Safe Links, Proofpoint, Mimecast) open links in a real
 * browser that runs JavaScript; verifying on load let them use up the
 * one-time token, and confirm an account someone else signed up with this
 * address, before the inbox owner ever saw the email.
 *
 * Verification runs on a separate, in-memory Supabase client, so a person who
 * is already signed in keeps their own session. The session the verification
 * creates is signed out straight away and the person is asked to log in: they
 * may be confirming on a different device from the one they signed up on, and
 * a login they perform themselves is the clearest proof the account works.
 */

type Status = "ready" | "checking" | "confirmed" | "half-confirmed" | "invalid";

type VerifyResult =
  | { kind: "confirmed"; email: string | null }
  /** The first of the two links a secure email change sends. */
  | { kind: "half-confirmed" }
  | { kind: "invalid"; message: string }
  /** The server could not be reached. The token was not used; try again. */
  | { kind: "unreachable"; message: string };

let confirmationClient: ReturnType<typeof createConfirmationClient> | null = null;
function client() {
  confirmationClient ??= createConfirmationClient();
  return confirmationClient;
}

/**
 * One verification per token for the life of the tab. verifyOtp consumes the
 * token, so a double press or a remount must not send it twice and turn
 * "confirmed" into "invalid". A result that says the server was unreachable is
 * dropped from the cache so the person can try again.
 */
const verifications = new Map<string, Promise<VerifyResult>>();

function verifyOnce(tokenHash: string, type: EmailOtpType): Promise<VerifyResult> {
  let pending = verifications.get(tokenHash);
  if (!pending) {
    pending = (async (): Promise<VerifyResult> => {
      const auth = client().auth;
      const { data, error } = await auth
        .verifyOtp({ type, token_hash: tokenHash })
        .catch((thrown: unknown) => ({
          data: { user: null, session: null },
          error: Object.assign(new Error(thrown instanceof Error ? thrown.message : "Network error"), { status: 0 }),
        }));
      if (error) {
        const status = (error as { status?: number }).status;
        const transient =
          isAuthRetryableFetchError(error) || status === 0 || status === 429 || (typeof status === "number" && status >= 500);
        return transient ? { kind: "unreachable", message: error.message } : { kind: "invalid", message: error.message };
      }
      // Secure email change: the first link answers with neither a user nor a
      // session. The change finishes only when the other address confirms too.
      if (type === "email_change" && !data.user && !data.session) return { kind: "half-confirmed" };
      if (data.session) {
        // Confirmation is done server-side. Revoke the session it created so
        // the person logs in themselves.
        await auth.signOut({ scope: "local" }).catch(() => undefined);
      }
      return { kind: "confirmed", email: data.user?.email ?? null };
    })();
    verifications.set(tokenHash, pending);
    pending.then((result) => {
      if (result.kind === "unreachable") verifications.delete(tokenHash);
    });
  }
  return pending;
}

const TITLES: Record<Status, string> = {
  ready: "Confirm your email",
  checking: "Confirm your email",
  confirmed: "Email confirmed",
  "half-confirmed": "Almost done",
  invalid: "Link can't be used",
};

const PRIMARY_BUTTON =
  "mt-6 w-full rounded-lg bg-primary py-3 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 disabled:opacity-60";

export default function EmailConfirmed() {
  const navigate = useNavigate();
  // Read the link once, at first render. The effect below strips the token from
  // the address bar, and StrictMode runs effects twice, so the second run must
  // not go back to the (now clean) URL for it.
  const [link] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    const tokenHash = params.get("token_hash");
    const type = params.get("type");
    return { tokenHash, type, usable: Boolean(tokenHash && type && CONFIRMATION_LINK_TYPES.has(type)) };
  });
  const isEmailChange = link.type === "email_change";
  const [status, setStatus] = useState<Status>(link.usable ? "ready" : "invalid");
  const [unreachable, setUnreachable] = useState(false);
  const [confirmedEmail, setConfirmedEmail] = useState<string | null>(null);
  const [resendEmail, setResendEmail] = useState("");
  const [resendState, setResendState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [resendError, setResendError] = useState<string | null>(null);

  useEffect(() => {
    // Take the one-time token out of the address bar and history straight away,
    // so it is not left in a shared screenshot, a bookmark, a Referer header or
    // an error reporter's navigation breadcrumbs.
    if (window.location.search) {
      window.history.replaceState(window.history.state, "", window.location.pathname);
    }
  }, []);

  async function confirm() {
    if (!link.usable || !link.tokenHash || !link.type) return;
    setStatus("checking");
    setUnreachable(false);
    const result = await verifyOnce(link.tokenHash, link.type as EmailOtpType);
    switch (result.kind) {
      case "confirmed":
        setConfirmedEmail(result.email);
        setStatus("confirmed");
        break;
      case "half-confirmed":
        setStatus("half-confirmed");
        break;
      case "unreachable":
        console.warn("Email confirmation could not reach the server:", result.message);
        setUnreachable(true);
        setStatus("ready");
        break;
      case "invalid":
        console.warn("Email confirmation failed:", result.message);
        setStatus("invalid");
        break;
    }
  }

  const goToLogin = () => {
    // The address goes in router state, not the URL: it must not land in
    // server logs or analytics. A visitor who is already signed in is sent on
    // from /auth to the app.
    navigate("/auth", { replace: true, state: confirmedEmail ? { email: confirmedEmail } : undefined });
  };

  async function handleResend(e: React.FormEvent) {
    e.preventDefault();
    const email = resendEmail.trim();
    if (!email) return;
    setResendState("sending");
    setResendError(null);
    const { error } = await client().auth.resend({
      type: "signup",
      email,
      options: { emailRedirectTo: `${window.location.origin}/email-confirmed` },
    });
    if (error) {
      setResendError(error.message);
      setResendState("error");
      return;
    }
    setResendState("sent");
  }

  return (
    <div className="flex min-h-screen items-start justify-center bg-background px-4 py-10 sm:items-center">
      <Helmet>
        <title>{`${TITLES[status]} — ${PRODUCT_NAME}`}</title>
        <meta name="robots" content="noindex" />
      </Helmet>

      <div className="w-full max-w-md">
        <div className="mb-8 flex justify-center">
          <img src={appIcon} alt={`${PRODUCT_NAME} logo`} className="h-14 w-auto" />
        </div>

        <div
          aria-live="polite"
          className="rounded-2xl border border-border bg-card p-8 text-center shadow-[var(--card-shadow)]"
        >
          {(status === "ready" || status === "checking") && (
            <>
              <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-primary/10">
                <MailCheck className="h-8 w-8 text-primary" aria-hidden="true" />
              </div>
              <h1 className="mt-5 font-display text-2xl font-bold text-heading">
                {isEmailChange ? "Confirm your email change" : "Confirm your email"}
              </h1>
              <p className="mt-2 text-sm text-muted-foreground">
                {isEmailChange
                  ? "Press the button to confirm this address for your account."
                  : `Press the button to finish setting up your ${PRODUCT_NAME} account.`}
              </p>
              {unreachable && (
                <p role="alert" className="mt-4 rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
                  We couldn't reach the server. Your link still works, so check your connection and try again.
                </p>
              )}
              <button type="button" onClick={confirm} disabled={status === "checking"} className={PRIMARY_BUTTON}>
                {status === "checking" ? (
                  <span className="inline-flex items-center justify-center gap-2">
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    Confirming…
                  </span>
                ) : unreachable ? (
                  "Try again"
                ) : isEmailChange ? (
                  "Confirm email change"
                ) : (
                  "Confirm my email"
                )}
              </button>
            </>
          )}

          {status === "confirmed" && (
            <>
              <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-success/10">
                <CheckCircle2 className="h-9 w-9 text-success" aria-hidden="true" />
              </div>
              <h1 className="mt-5 font-display text-2xl font-bold text-heading">
                {isEmailChange ? "Your new email is confirmed" : "Thanks for confirming your email"}
              </h1>
              <p className="mt-2 text-sm text-muted-foreground">
                {isEmailChange
                  ? "Use your new address the next time you log in."
                  : `Your ${PRODUCT_NAME} account is ready. Log in to get started.`}
              </p>
              {confirmedEmail && (
                <p className="mt-4 break-all rounded-lg bg-muted px-3 py-2 text-sm font-medium text-foreground">
                  {confirmedEmail}
                </p>
              )}
              <button type="button" onClick={goToLogin} className={PRIMARY_BUTTON}>
                {isEmailChange ? "Continue" : "Log in"}
              </button>
            </>
          )}

          {status === "half-confirmed" && (
            <>
              <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-primary/10">
                <MailCheck className="h-8 w-8 text-primary" aria-hidden="true" />
              </div>
              <h1 className="mt-5 font-display text-2xl font-bold text-heading">Almost done</h1>
              <p className="mt-2 text-sm text-muted-foreground">
                This address is confirmed. We also sent a link to your other address. Your email changes once you
                confirm that one too.
              </p>
              <button type="button" onClick={goToLogin} className={PRIMARY_BUTTON}>
                Continue
              </button>
            </>
          )}

          {status === "invalid" && (
            <>
              <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-muted">
                <MailWarning className="h-8 w-8 text-muted-foreground" aria-hidden="true" />
              </div>
              <h1 className="mt-5 font-display text-2xl font-bold text-heading">This link can't be used</h1>
              <p className="mt-2 text-sm text-muted-foreground">
                It has already been used or has expired. If you already confirmed your email, just log in.
              </p>
              <button type="button" onClick={goToLogin} className={PRIMARY_BUTTON}>
                Log in
              </button>

              {!isEmailChange && (
                <form onSubmit={handleResend} className="mt-6 space-y-3 border-t border-border pt-6 text-left">
                  <label htmlFor="resend-email" className="block text-sm font-medium text-foreground">
                    Need a new confirmation link?
                  </label>
                  <input
                    id="resend-email"
                    type="email"
                    autoComplete="email"
                    placeholder="you@company.com"
                    value={resendEmail}
                    onChange={(e) => setResendEmail(e.target.value)}
                    required
                    className="w-full rounded-lg border border-input bg-background px-4 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:border-ring focus:outline-none focus:ring-[3px] focus:ring-ring/25"
                  />
                  <button
                    type="submit"
                    disabled={resendState === "sending"}
                    className="w-full rounded-lg border border-input bg-card py-2.5 text-sm font-semibold text-foreground transition-colors hover:bg-accent disabled:opacity-50"
                  >
                    {resendState === "sending" ? "Sending…" : "Send a new link"}
                  </button>
                  {resendState === "sent" && (
                    <p role="status" className="text-sm text-muted-foreground">
                      If that address still needs confirming, a new link is on its way.
                    </p>
                  )}
                  {resendState === "error" && resendError && (
                    <p role="alert" className="text-sm text-destructive">
                      {resendError}
                    </p>
                  )}
                </form>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
