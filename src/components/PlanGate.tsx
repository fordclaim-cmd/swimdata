import { useState } from "react";
import { Link } from "react-router-dom";
import { Lock, CreditCard, AlertTriangle, Clock, LogOut } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { useCompany } from "@/hooks/useCompany";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { functionErrorMessage } from "@/lib/function-error";
import { toast } from "sonner";
import { isNative } from "@/lib/native";
import NativePlanNotice from "@/components/NativePlanNotice";

/**
 * Access gate for the authenticated app.
 *
 * Until now nothing enforced the trial or the plan: `companies.status`,
 * `trial_ends_at` and `plan` were written at signup and then never read — there
 * were zero `.from("companies")` call sites in the whole app. A trial that
 * expired did nothing at all.
 *
 * Deliberately generous about *when* it blocks:
 *   - It never blocks while the company row is still loading, or if the row
 *     cannot be read. A paywall must not be the failure mode of a network blip.
 *   - `past_due` keeps working. Dunning should nag, not lock a pool company out
 *     of today's route because a card expired overnight.
 * Only a definitely-known terminal state closes the door.
 */

const COPY: Record<string, { title: string; body: string; icon: typeof Lock }> = {
  trial_expired: {
    title: "Your free trial has ended",
    body: "Pick a plan to get back to your routes. Everything you added during the trial is still here — nothing was deleted.",
    icon: Clock,
  },
  canceled: {
    title: "Your subscription was cancelled",
    body: "Your data is safe and unchanged. Start a plan again whenever you're ready and you'll pick up exactly where you left off.",
    icon: CreditCard,
  },
  suspended: {
    title: "This account is paused",
    body: "Your workspace is temporarily on hold. Get in touch and we'll sort it out.",
    icon: AlertTriangle,
  },
  no_company: {
    title: "This account isn't set up yet",
    body: "We couldn't find a company attached to your login. That's on us, not you — contact support and we'll fix it.",
    icon: AlertTriangle,
  },
};

export default function PlanGate({ children }: { children: React.ReactNode }) {
  const { hasAccess, blockedReason, company } = useCompany();
  const { isAdmin, user, signOut } = useAuth();
  const [busy, setBusy] = useState(false);

  if (hasAccess || !blockedReason) return <>{children}</>;

  const copy = COPY[blockedReason] ?? COPY.no_company!;
  const Icon = copy.icon;
  const canSelfServe = blockedReason === "trial_expired" || blockedReason === "canceled";

  async function openCheckout(planId: "starter" | "growth") {
    setBusy(true);
    try {
      const { data, error } = await supabase.functions.invoke("create-subscription-checkout", {
        body: { plan_id: planId, interval: "month" },
      });
      if (error) throw error;
      if (!data?.url) throw new Error("Stripe did not return a checkout URL.");
      window.location.assign(data.url as string);
    } catch (err) {
      toast.error(await functionErrorMessage(err, "Couldn't open checkout."));
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-6">
      <div className="w-full max-w-md rounded-2xl border bg-card p-8 text-center shadow-sm">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/10 text-primary">
          <Icon className="h-7 w-7" />
        </div>
        <h1 className="mt-5 text-xl font-bold text-foreground">{copy.title}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{copy.body}</p>

        {canSelfServe && isAdmin && isNative() && <NativePlanNotice className="mt-6" />}

        {canSelfServe && isAdmin && !isNative() && (
          <div className="mt-6 space-y-2">
            <Button className="w-full h-11" disabled={busy} onClick={() => openCheckout("starter")}>
              {busy ? "Opening Stripe…" : "Continue on Starter — $39/mo"}
            </Button>
            <Button
              variant="outline"
              className="w-full h-11"
              disabled={busy}
              onClick={() => openCheckout("growth")}
            >
              Go unlimited on Growth — $79/mo
            </Button>
            <Link
              to="/pricing"
              className="mt-1 block text-xs font-medium text-muted-foreground hover:text-foreground hover:underline"
            >
              Compare plans
            </Link>
          </div>
        )}

        {canSelfServe && !isAdmin && (
          // A technician cannot buy anything. Telling them to "pick a plan" is a
          // dead end — point them at the person who can.
          <p className="mt-6 rounded-lg bg-muted px-3 py-2 text-sm text-muted-foreground">
            Ask the owner of {company?.name ?? "your company"} to renew the subscription.
          </p>
        )}

        {!canSelfServe && (
          <a
            href="mailto:support@onepolerapp.com"
            className="mt-6 inline-block text-sm font-medium text-primary hover:underline"
          >
            Contact support
          </a>
        )}

        {/* Whose door this is, and a way out. This gate replaces the whole
            shell, so the avatar menu's Sign out is not on screen: a person
            whose browser still held a test or old account had no way to reach
            the login page, and "Sign up" bounced straight back here. */}
        <div className="mt-6 border-t border-border pt-4">
          <p className="text-xs text-muted-foreground">
            Signed in as <span className="font-medium text-foreground">{user?.email ?? "…"}</span>
            {company?.name ? <> · {company.name}</> : null}
          </p>
          <button
            type="button"
            onClick={() => void signOut()}
            className="mt-2 inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 rounded"
          >
            <LogOut className="h-4 w-4" aria-hidden="true" /> Not you? Sign out
          </button>
        </div>
      </div>
    </div>
  );
}
