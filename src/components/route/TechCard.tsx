import React from "react";
import { cn } from "@/lib/utils";
import { ChevronRight, Camera, MapPin, Hammer, Inbox } from "lucide-react";

interface TechCardProps {
  name: string;
  completed: number;
  total: number;
  startTime?: string;
  endTime?: string;
  photoCount?: number;
  visitCount?: number;
  jobCount?: number;
  requestCount?: number;
  onClick: () => void;
}

const TechCard = React.memo(React.forwardRef<HTMLButtonElement, TechCardProps>(function TechCard({ name, completed, total, startTime, endTime, photoCount, visitCount = 0, jobCount = 0, requestCount = 0, onClick }, ref) {
  const pct = total > 0 ? (completed / total) * 100 : 0;
  const isComplete = completed === total && total > 0;

  const ringStroke = isComplete
    ? "stroke-[hsl(152,58%,40%)]"
    : pct > 0
      ? "stroke-primary"
      : "stroke-muted";
  const progressLabel = isComplete
    ? "text-[hsl(var(--success))]"
    : pct > 0
      ? "text-primary"
      : "text-muted-foreground";

  return (
    <button
      ref={ref}
      onClick={onClick}
      className="w-full rounded-2xl border border-border bg-card p-4 card-shadow flex items-center gap-4 text-left transition-all duration-200 hover:card-shadow-hover active:scale-[0.98] group"
    >
      {/* Circular Progress Ring */}
      <div className="relative h-[5rem] w-[5rem] shrink-0">
        <svg className="h-full w-full -rotate-90" viewBox="0 0 36 36">
          <circle cx="18" cy="18" r="15" fill="none" strokeWidth="2.5" className="stroke-muted" />
          <circle
            cx="18" cy="18" r="15" fill="none" strokeWidth="2.5"
            className={cn(ringStroke, "transition-all duration-700")}
            strokeDasharray={`${pct} ${100 - pct}`}
            strokeLinecap="round"
          />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className={cn("text-lg font-extrabold leading-none", progressLabel)}>
            {completed}/{total}
          </span>
          <span className="text-[8px] uppercase tracking-wider text-muted-foreground leading-none mt-1 font-semibold">
            stops
          </span>
        </div>
      </div>

      {/* Details */}
      <div className="flex-1 min-w-0">
        <p className="font-bold text-card-foreground truncate text-[17px] leading-tight">{name}</p>

        {/* Progress bar */}
        <div className="mt-2 h-[5px] rounded-full bg-muted overflow-hidden">
          <div
            className={cn(
              "h-full rounded-full transition-all duration-700 ease-out",
              isComplete ? "bg-[hsl(var(--success))]" : "pool-gradient"
            )}
            style={{ width: `${pct}%` }}
          />
        </div>

        {/* Breakdown chips */}
        {(visitCount + jobCount + requestCount > 0) && (
          <div className="mt-1.5 flex flex-wrap gap-1.5 text-[10px] font-semibold">
            {visitCount > 0 && (
              <span className="inline-flex items-center gap-0.5 rounded-full bg-primary/10 text-primary px-1.5 py-0.5">
                <MapPin className="h-3 w-3" />{visitCount} {visitCount === 1 ? "visit" : "visits"}
              </span>
            )}
            {jobCount > 0 && (
              <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-500/10 text-amber-700 dark:text-amber-400 px-1.5 py-0.5">
                <Hammer className="h-3 w-3" />{jobCount} {jobCount === 1 ? "job" : "jobs"}
              </span>
            )}
            {requestCount > 0 && (
              <span className="inline-flex items-center gap-0.5 rounded-full bg-violet-500/10 text-violet-700 dark:text-violet-400 px-1.5 py-0.5">
                <Inbox className="h-3 w-3" />{requestCount} {requestCount === 1 ? "work order" : "work orders"}
              </span>
            )}
          </div>
        )}

        {/* Time row + photo count */}
        <div className="mt-1.5 flex justify-between text-[11px] text-muted-foreground font-medium">
          <span>{startTime || "—"}</span>
          {(photoCount !== undefined && photoCount > 0) && (
            <span className="inline-flex items-center gap-0.5">
              <Camera className="h-3 w-3" />
              {photoCount}
            </span>
          )}
          <span>{endTime || "—"}</span>
        </div>
      </div>

      {/* Chevron */}
      <ChevronRight className="h-5 w-5 text-muted-foreground/40 group-hover:text-muted-foreground transition-colors shrink-0" />
    </button>
  );
}));

export default TechCard;
