import { cn } from "@/lib/utils";

/**
 * Jobber-style status accent stripe for document detail pages.
 * Sits at the very top of the page content; color reflects the record status.
 * (Seen in Jobber: red stripe on quotes & invoices awaiting response,
 * green once approved/paid.)
 *
 * Tokens only — no hardcoded hex. Success stays GREEN (paid/complete);
 * the brand blue primary is never used as a status signal.
 */
export default function StatusStripe({
  status,
  className = "",
}: {
  status: string;
  className?: string;
}) {
  const tone =
    status === "paid" || status === "approved" || status === "completed"
      ? "bg-success"
      : status === "draft" || status === "void"
        ? "bg-muted-foreground"
        : // sent / open / past due / awaiting response
          "bg-destructive";
  return <div className={cn("h-1.5 w-full", tone, className)} aria-hidden="true" />;
}
