import { format } from "date-fns";
import { useTechNamesWithStatus } from "@/hooks/useTechNames";
import { cn } from "@/lib/utils";

export interface ProvenanceRecord {
  created_at?: string | null;
  created_by?: string | null;
  updated_at?: string | null;
  updated_by?: string | null;
}

function relative(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(ms / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return hrs === 1 ? "1 hour ago" : `${hrs} hours ago`;
  const days = Math.floor(hrs / 24);
  if (days === 1) return "1 day ago";
  if (days < 30) return `${days} days ago`;
  const months = Math.floor(days / 30);
  return months === 1 ? "1 month ago" : `${months} months ago`;
}

function line(
  verb: string,
  at: string | null | undefined,
  by: string | null | undefined,
  names: Record<string, string>,
  loading: boolean
): string | null {
  if (!at) return null;
  const when = format(new Date(at), "MMM d, yyyy 'at' h:mm a");
  const who = by ? names[by] || (loading ? "…" : "Unknown user") : "System";
  return `${verb} ${when} by ${who} · ${relative(at)}`;
}

/**
 * Shared record provenance display: who created/last changed a row and when.
 * Names resolve through the cached tech-name map so they paint instantly and
 * never surface a raw UUID.
 */
export function RecordProvenance({
  record,
  className,
  showUpdated = true,
  variant = "inline",
  createdLabel = "Added",
  updatedLabel = "Updated",
}: {
  record: ProvenanceRecord | null | undefined;
  className?: string;
  showUpdated?: boolean;
  variant?: "inline" | "panel";
  createdLabel?: string;
  updatedLabel?: string;
}) {
  const { names, isLoading } = useTechNamesWithStatus();
  if (!record?.created_at && !record?.updated_at) return null;

  const created = line(createdLabel, record?.created_at, record?.created_by, names, isLoading);
  const changed =
    showUpdated &&
    record?.updated_at &&
    record?.created_at &&
    new Date(record.updated_at).getTime() - new Date(record.created_at).getTime() > 60000
      ? line(updatedLabel, record.updated_at, record.updated_by, names, isLoading)
      : null;

  if (!created && !changed) return null;

  return (
    <div
      className={cn(
        variant === "panel"
          ? "rounded-xl border bg-muted/40 p-3 space-y-0.5"
          : "space-y-0.5",
        "text-xs text-muted-foreground",
        className
      )}
    >
      {created && <p>{created}</p>}
      {changed && <p>{changed}</p>}
    </div>
  );
}

export default RecordProvenance;