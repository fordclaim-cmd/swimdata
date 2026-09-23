import { useEffect, type ReactNode } from "react";
import { Navigate } from "react-router-dom";
import { toast } from "sonner";
import { useAuth } from "@/hooks/useAuth";

/**
 * A route to a create form that a read-only seat must not open.
 *
 * read_only can write nothing (the database's role fence refuses every insert),
 * so the form would be a page of work that can only fail on Save. Sent back to
 * `readOnlyTo` with a toast rather than shown a notice: a link to /jobs/new or
 * /requests/new also arrives from other pages' buttons and old tabs, and the
 * list is where that seat can actually do something. The toast id keeps
 * StrictMode's double effect from showing it twice.
 */
export default function WriterRoute({ readOnlyTo, children }: { readOnlyTo: string; children: ReactNode }) {
  const { isReporter } = useAuth();

  useEffect(() => {
    if (!isReporter) return;
    toast.error("Your account is read-only", {
      id: "read-only-seat",
      description: "It can view records and run reports, but can't add or change them.",
    });
  }, [isReporter]);

  if (isReporter) return <Navigate to={readOnlyTo} replace />;
  return <>{children}</>;
}
