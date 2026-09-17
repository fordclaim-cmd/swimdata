import { useSearchParams } from "react-router-dom";
import { CheckCircle2, XCircle } from "lucide-react";

/**
 * Where a homeowner lands after the monthly-billing invite's Stripe Checkout.
 *
 * The invite used to return them to /payments, an office page behind sign-in
 * that a homeowner cannot open, and that page was also the only thing that
 * recorded the enrollment (IP-06). stripe-webhook records it now, so this page
 * has nothing to do but say what happened. It is static on purpose: no session,
 * no query, no ids in the URL, and no product branding, because the person
 * reading it is the pool company's customer, not ours.
 */
export default function EnrollmentComplete() {
  const [searchParams] = useSearchParams();
  const cancelled = searchParams.get("cancelled") === "1";

  return (
    <div className="flex min-h-screen items-start justify-center bg-background px-4 py-10 sm:items-center">
      <div
        aria-live="polite"
        className="w-full max-w-md rounded-2xl border border-border bg-card p-8 text-center shadow-[var(--card-shadow)]"
      >
        <div
          className={
            cancelled
              ? "mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-muted"
              : "mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-primary/10"
          }
        >
          {cancelled ? (
            <XCircle className="h-8 w-8 text-muted-foreground" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="h-8 w-8 text-primary" aria-hidden="true" />
          )}
        </div>
        <h1 className="mt-5 text-xl font-semibold text-foreground">
          {cancelled ? "No enrollment was made." : "You're enrolled in monthly billing."}
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">You can close this window.</p>
      </div>
    </div>
  );
}
