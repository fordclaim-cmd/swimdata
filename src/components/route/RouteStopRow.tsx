import { cn } from "@/lib/utils";
import { useNavigate } from "react-router-dom";
import { ChevronRight, Wrench, ClipboardList, Navigation, CheckCircle2, GripVertical, Key, FileText, AlertCircle } from "lucide-react";
import { openNavigation, getNavigationUrl } from "@/lib/pool-data";
import { markVisitNavigated } from "@/lib/visit-start";

interface RouteStopRowProps {
  index: number;
  locationName: string;
  address: string;
  primaryTime?: string;
  secondaryTime?: string;
  isEstimate?: boolean;
  status: string;
  visitId: string;
  locationId: string;
  isJob?: boolean;
  isRequest?: boolean;
  requestType?: string;
  jobType?: string;
  visitType?: string;
  jobId?: string;
  gpsVerified?: boolean | null;
  noPhoto?: boolean;
  gate_code?: string | null;
  notes?: string | null;
  description?: string | null;
  dragHandleProps?: Record<string, any>;
}

export default function RouteStopRow({ index, locationName, address, primaryTime, secondaryTime, isEstimate, status, visitId, isJob, isRequest, requestType, jobType, visitType, jobId, gpsVerified, noPhoto, gate_code, notes, description, dragHandleProps }: RouteStopRowProps) {
  const navigate = useNavigate();
  const isCompleted = status === "completed";
  const isInProgress = status === "in_progress";
  const hasGateCode = !!gate_code;
  const hasNotes = !!notes;

  const handleClick = () => {
    if (isRequest) {
      navigate(`/requests/${visitId}`);
    } else if (isJob) {
      navigate(`/jobs/${visitId}`);
    } else if (visitType === "service_call" || visitType === "repair") {
      if (jobId) {
        navigate(`/jobs/${jobId}`);
      } else {
        navigate(`/visit/${visitId}`);
      }
    } else {
      navigate(`/visit/${visitId}`);
    }
  };

  const badgeLabel = isRequest
    ? (requestType || "Work Order")
    : isJob
      ? (jobType || "Job")
      : (visitType === "service_call" ? "Service Call" : visitType === "repair" ? "Repair" : null);

  return (
    <div className="flex border-b border-border last:border-b-0">
      {/* Number column with status color */}
      <div
        {...(dragHandleProps || {})}
        className={cn(
          "w-14 shrink-0 flex items-center justify-center gap-0.5 text-lg font-extrabold",
          dragHandleProps && "touch-none cursor-grab active:cursor-grabbing select-none",
          isCompleted
            ? "bg-[hsl(var(--success))] text-white"
            : isInProgress
              ? "bg-[hsl(var(--warning))] text-white"
              : "bg-muted/60 text-muted-foreground"
        )}
      >
        {dragHandleProps && (
          <GripVertical className="h-3.5 w-3.5 opacity-60 -ml-1" strokeWidth={2.5} />
        )}
        {isRequest ? <ClipboardList className="h-5 w-5" /> : isJob ? <Wrench className="h-5 w-5" /> : index}
      </div>

      {/* Content - clickable */}
      <button
        onClick={handleClick}
        className="flex-1 min-w-0 p-3.5 text-left active:bg-muted/40 transition-colors"
      >
        <div className="flex items-start gap-2 flex-wrap">
          <p className="font-bold text-card-foreground text-[15px] leading-tight break-words min-w-0">{locationName}</p>
          {(hasGateCode || hasNotes) && (
            <span className="shrink-0 inline-flex items-center gap-1 rounded-full bg-[hsl(var(--gold))]/10 border border-[hsl(var(--gold))]/20 px-1.5 py-0.5" title={hasGateCode && hasNotes ? "Gate code + notes" : hasGateCode ? "Gate code" : "Notes"}>
              {hasGateCode && <Key className="h-3 w-3 text-[hsl(var(--gold))]" />}
              {hasNotes && <FileText className="h-3 w-3 text-[hsl(var(--gold))]" />}
            </span>
          )}
          {/* GPS verification indicator */}
          {isCompleted && gpsVerified === true && (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-[hsl(var(--success))]" />
          )}
          {isCompleted && noPhoto && (
            <AlertCircle className="h-4 w-4 shrink-0 text-destructive" strokeWidth={2.5} aria-label="Completed without a photo" />
          )}

        </div>
        <p className="text-xs text-muted-foreground mt-0.5 break-words">{address}</p>
        {badgeLabel && (
          <span className="mt-1 inline-block text-[10px] font-semibold px-1.5 py-0.5 rounded bg-accent text-accent-foreground">
            {badgeLabel}
          </span>
        )}
        {description && (
          <p className="text-xs text-foreground/70 mt-1 line-clamp-2">{description}</p>
        )}
      </button>

      {/* Time + Nav + Chevron */}
      <div className="shrink-0 pr-2 flex items-center gap-1">
        {(primaryTime || secondaryTime) && (
          <div className={cn("text-right leading-tight", isEstimate ? "text-muted-foreground" : "text-card-foreground")}>
            {primaryTime && <div className="text-[12px] font-medium whitespace-nowrap">{primaryTime}</div>}
            {secondaryTime && <div className="text-[11px] text-muted-foreground whitespace-nowrap">{secondaryTime}</div>}
          </div>
        )}
        <a
          href={getNavigationUrl(address)}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => {
            e.stopPropagation();
            if (!isJob && !isRequest) markVisitNavigated(visitId);
            openNavigation(address, e);
          }}
          className="min-h-11 min-w-11 flex items-center justify-center rounded-full hover:bg-muted active:bg-muted/80 transition-colors"
          aria-label="Open in maps"
        >
          <Navigation className="h-4 w-4 text-primary" />
        </a>
        <ChevronRight className="h-4 w-4 text-muted-foreground/30" />
      </div>
    </div>
  );
}
