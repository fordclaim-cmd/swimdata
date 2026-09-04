import { Link } from "react-router-dom";
import { Clock, AlertCircle } from "lucide-react";
import { useCompany } from "@/hooks/useCompany";
import { useAuth } from "@/hooks/useAuth";
import { isNative } from "@/lib/native";

/**
 * Slim status strip for a trialing or past-due account.
 *
 * Silent for a healthy paid account and for the free plan — a permanent nag on
 * a tier that is free forever would just train people to ignore the bar.
 *
 * Only appears in the last week of a trial. Counting down from day 14 makes the
 * product feel like it is hassling you for two weeks; the last few days are when
 * the message is actually useful.
 */
const NAG_WITHIN_DAYS = 7;

export default function TrialBanner() {
  const { company, trialDaysLeft, blockedReason } = useCompany();
  const { isAdmin } = useAuth();

  if (!company) return null;

  // past_due keeps access (see useCompany) but must be visible — this is the
  // only signal the owner gets that payment failed.
  if (blockedReason === "past_due") {
    return (
      <div
        role="status"
        className="flex items-center justify-center gap-2 bg-destructive px-3 py-1.5 text-xs font-semibold text-destructive-foreground"
      >
        <AlertCircle className="h-3.5 w-3.5" />
        <span>
          We couldn&rsquo;t take payment for {company.name}.
          {isAdmin ? " Update your card to avoid interruption." : " Ask the owner to update the card."}
        </span>
        {isAdmin && !isNative() && (
          <Link to="/settings?tab=billing" className="underline underline-offset-2">
            Fix now
          </Link>
        )}
      </div>
    );
  }

  if (company.status !== "trialing" || trialDaysLeft === null) return null;
  if (trialDaysLeft > NAG_WITHIN_DAYS) return null;

  const urgent = trialDaysLeft <= 2;
  const dayLabel =
    trialDaysLeft === 0 ? "today" : trialDaysLeft === 1 ? "tomorrow" : `in ${trialDaysLeft} days`;

  return (
    <div
      role="status"
      className={
        "flex items-center justify-center gap-2 px-3 py-1.5 text-xs font-semibold " +
        (urgent ? "bg-destructive text-destructive-foreground" : "bg-primary text-primary-foreground")
      }
    >
      <Clock className="h-3.5 w-3.5" />
      <span>Your free trial ends {dayLabel}.</span>
      {isAdmin && !isNative() && (
        <Link to="/settings?tab=billing" className="underline underline-offset-2">
          Choose a plan
        </Link>
      )}
    </div>
  );
}
