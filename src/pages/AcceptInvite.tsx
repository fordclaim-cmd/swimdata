import { isSamePasswordError } from "@/lib/password-errors";
import { useState, useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { isAuthRetryableFetchError } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import { Droplets, CheckCircle2 } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import PhoneInput from "@/components/PhoneInput";

export default function AcceptInvite() {
  const navigate = useNavigate();
  const { toast } = useToast();
  const [checking, setChecking] = useState(true);
  const [hasSession, setHasSession] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [saving, setSaving] = useState(false);
  // Tokens straight from the invite link hash — kept so we can re-establish the
  // session if it got dropped (multiple tabs, reopened link, storage cleared).
  const inviteTokens = useRef<{ access_token: string; refresh_token: string } | null>(null);

  // The invite email from auth-email-hook links here with
  // ?token_hash=…&type=invite. Nothing used to read it (only the #access_token
  // form Supabase's own /verify link produces), so every invite ended on
  // "Invitation expired". It is verified when the invitee presses Accept, not on
  // load, so a mail filter that opens links cannot use it up first. Read once:
  // the effect strips it from the address bar.
  const [inviteTokenHash] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    const tokenHash = params.get("token_hash");
    return tokenHash && params.get("type") === "invite" ? tokenHash : null;
  });
  const [awaitingAccept, setAwaitingAccept] = useState(Boolean(inviteTokenHash));
  const [accepting, setAccepting] = useState(false);
  const [acceptError, setAcceptError] = useState<string | null>(null);

  const adoptSession = (sessionUser: { email?: string; user_metadata?: unknown }) => {
    setHasSession(true);
    setEmail(sessionUser.email || "");
    const meta = sessionUser.user_metadata as { full_name?: string; phone?: string } | undefined;
    if (meta?.full_name) setFullName(meta.full_name);
    if (meta?.phone) setPhone(meta.phone);
  };

  async function acceptInvite() {
    if (!inviteTokenHash) return;
    setAccepting(true);
    setAcceptError(null);
    const { data, error } = await supabase.auth.verifyOtp({ type: "invite", token_hash: inviteTokenHash });
    setAccepting(false);
    if (error || !data.session?.user) {
      const status = (error as { status?: number } | null)?.status;
      if (error && (isAuthRetryableFetchError(error) || (typeof status === "number" && status >= 500))) {
        // The token was not used. Stay on this screen so they can press Accept again.
        setAcceptError("We couldn't reach the server. Check your connection and try again.");
        return;
      }
      setAwaitingAccept(false);
      setLinkError("This invitation link has expired or was already used. Ask your administrator to send a new invite.");
      return;
    }
    adoptSession(data.session.user);
    setAwaitingAccept(false);
  }

  // Detect invite/recovery session from URL hash
  useEffect(() => {
    let isMounted = true;

    // Supabase /verify appends error params on expired/invalid links, e.g.
    // #error=access_denied&error_code=otp_expired&error_description=...
    const parseErrorFromUrl = (): string | null => {
      const sources = [window.location.hash.replace(/^#/, ""), window.location.search.replace(/^\?/, "")];
      for (const src of sources) {
        if (!src) continue;
        const params = new URLSearchParams(src);
        const errorCode = params.get("error_code") || params.get("error");
        const errorDesc = params.get("error_description");
        if (errorCode || errorDesc) {
          if (errorCode === "otp_expired" || errorDesc?.toLowerCase().includes("expired")) {
            return "This invitation link has expired or was already used. Ask your administrator to send a new invite.";
          }
          return errorDesc?.replace(/\+/g, " ") || "This invitation link is no longer valid.";
        }
      }
      return null;
    };

    const init = async () => {
      const urlError = parseErrorFromUrl();
      if (urlError) {
        setLinkError(urlError);
        setChecking(false);
        return () => {};
      }

      if (inviteTokenHash) {
        // Keep the one-time token out of history, bookmarks and error reports.
        window.history.replaceState(window.history.state, "", window.location.pathname);
        setChecking(false);
        return () => {};
      }

      const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ""));
      const at = hashParams.get("access_token");
      const rt = hashParams.get("refresh_token");
      if (at && rt) {
        inviteTokens.current = { access_token: at, refresh_token: rt };
      }

      const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
        if (!isMounted) return;
        if (session?.user) {
          setHasSession(true);
          setEmail(session.user.email || "");
          const meta = session.user.user_metadata as any;
          if (meta?.full_name) setFullName(meta.full_name);
          if (meta?.phone) setPhone(meta.phone);
          setChecking(false);
        }
      });

      const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
      if (sessionError) console.error("Couldn't read the current session while accepting an invite", sessionError);
      let session = sessionData.session;
      if (!session && inviteTokens.current) {
        const { data, error: sessionError } = await supabase.auth.setSession(inviteTokens.current);
        if (sessionError) console.error("Couldn't read session", sessionError);
        session = data.session;
      }
      if (!isMounted) return;
      if (session?.user) {
        setHasSession(true);
        setEmail(session.user.email || "");
        const meta = session.user.user_metadata as any;
        if (meta?.full_name) setFullName(meta.full_name);
        if (meta?.phone) setPhone(meta.phone);
        setChecking(false);
      } else {
        setTimeout(() => {
          if (isMounted) setChecking(false);
        }, 1500);
      }

      return () => {
        subscription.unsubscribe();
      };
    };

    const cleanup = init();
    return () => {
      isMounted = false;
      cleanup.then((fn) => fn?.());
    };
  }, [inviteTokenHash]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (password !== confirmPassword) {
      toast({ title: "Passwords don't match", description: "Please re-enter your password.", variant: "destructive" });
      return;
    }
    if (password.length < 6) {
      toast({ title: "Password too short", description: "Use at least 6 characters.", variant: "destructive" });
      return;
    }

    setSaving(true);
    try {
      // The invite session can be dropped (link reopened, another tab, cleared
      // storage). Re-establish it from the link tokens before updating.
      // A failed read here reads as "no session" and drops into the re-establish
      // branch, which then reports an expired invite for what was a transient
      // failure. Surface the real reason.
      const { data: { session: current }, error: currentError } = await supabase.auth.getSession();
      if (currentError) throw currentError;
      if (!current) {
        if (inviteTokens.current) {
          const { error: setErr } = await supabase.auth.setSession(inviteTokens.current);
          if (setErr) throw setErr;
        } else {
          throw new Error(
            "Your invite link has already been used or expired. Go to the sign-in page and choose \"Forgot password\" to set your password."
          );
        }
      }

      // 1. Set password + update auth metadata
      const { data: { user }, error: updateError } = await supabase.auth.updateUser({
        password,
        data: { full_name: fullName, phone },
      });
      if (updateError && !isSamePasswordError(updateError)) {
        if (updateError.message?.toLowerCase().includes("session")) {
          throw new Error(
            "Your invite link has already been used or expired. Go to the sign-in page and choose \"Forgot password\" to set your password."
          );
        }
        throw updateError;
      }

      // 2. Update profile record
      if (user) {
        await supabase
          .from("profiles")
          .update({ full_name: fullName, phone })
          .eq("user_id", user.id);
      }

      toast({ title: "Welcome aboard!", description: "Your account is ready." });
      navigate("/home", { replace: true });
    } catch (err: any) {
      toast({ title: "Error", description: err?.message || "Could not save your account.", variant: "destructive" });
      setSaving(false);
    }
  }

  if (checking) {
    return (
      <div className="flex min-h-screen items-center justify-center px-4">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
      </div>
    );
  }

  if (awaitingAccept && !hasSession) {
    return (
      <div className="flex min-h-screen items-center justify-center px-4">
        <div className="w-full max-w-sm text-center" aria-live="polite">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full pool-gradient">
            <Droplets className="h-7 w-7 text-primary-foreground" />
          </div>
          <h1 className="mt-3 text-2xl font-bold text-foreground">You've been invited</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Accept the invitation to set your password and join your team.
          </p>
          {acceptError && (
            <p role="alert" className="mt-4 rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {acceptError}
            </p>
          )}
          <button
            onClick={acceptInvite}
            disabled={accepting}
            className="mt-6 w-full rounded-lg pool-gradient py-2.5 text-sm font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50"
          >
            {accepting ? "Accepting..." : acceptError ? "Try again" : "Accept invitation"}
          </button>
        </div>
      </div>
    );
  }

  if (!hasSession) {
    return (
      <div className="flex min-h-screen items-center justify-center px-4">
        <div className="w-full max-w-sm text-center">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full pool-gradient">
            <Droplets className="h-7 w-7 text-primary-foreground" />
          </div>
          <h1 className="mt-3 text-2xl font-bold text-foreground">
            {linkError ? "Link no longer valid" : "Invitation expired"}
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {linkError ?? "This invitation link is no longer valid. Please ask your administrator to send a new invite."}
          </p>
          <button
            onClick={() => navigate("/auth")}
            className="mt-6 w-full rounded-lg pool-gradient py-2.5 text-sm font-semibold text-primary-foreground hover:opacity-90"
          >
            Go to sign in
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center px-4 py-8">
      <div className="w-full max-w-sm">
        <div className="flex flex-col items-center mb-6">
          <div className="flex h-14 w-14 items-center justify-center rounded-full pool-gradient">
            <CheckCircle2 className="h-7 w-7 text-primary-foreground" />
          </div>
          <h1 className="mt-3 text-2xl font-bold text-foreground text-center">Welcome to the team!</h1>
          <p className="text-sm text-muted-foreground text-center mt-1">
            Set your password and confirm your details to activate your account.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-muted-foreground mb-1">Email</label>
            <input
              type="email"
              value={email}
              disabled
              className="w-full rounded-lg border border-input bg-muted px-4 py-2.5 text-sm text-muted-foreground"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-muted-foreground mb-1">
              Full name <span className="text-destructive">*</span>
            </label>
            <input
              type="text"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              required
              placeholder="Jane Doe"
              className="w-full rounded-lg border border-input bg-card px-4 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-muted-foreground mb-1">Phone</label>
            <PhoneInput
              value={phone}
              onChange={setPhone}
              placeholder="(555) 555-5555"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-muted-foreground mb-1">
              Password <span className="text-destructive">*</span>
            </label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              minLength={6}
              placeholder="At least 8 characters"
              className="w-full rounded-lg border border-input bg-card px-4 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-muted-foreground mb-1">
              Confirm password <span className="text-destructive">*</span>
            </label>
            <input
              type="password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              required
              minLength={6}
              placeholder="Re-enter password"
              className="w-full rounded-lg border border-input bg-card px-4 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
            />
          </div>

          <button
            type="submit"
            disabled={saving}
            className="w-full rounded-lg pool-gradient py-2.5 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {saving ? "Activating..." : "Activate account"}
          </button>
        </form>
      </div>
    </div>
  );
}
