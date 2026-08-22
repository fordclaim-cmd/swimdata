import { cn } from "@/lib/utils";

/**
 * Jobber-style status accent stripe for document detail pages.
 * Sits at the very top of the page content; color reflects the record status.
 * (Seen in Jobber: red/maroon stripe on quotes & invoices awaiting response,
 * green once approved/paid.)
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
      ? "bg-primary"
      : status === "draft" || status === "void"
        ? "bg-muted-foreground"
        : // sent / open / past due / awaiting response
          "bg-[#A6373F]";
  return <div className={cn("h-1.5 w-full", tone, className)} aria-hidden="true" />;
}
