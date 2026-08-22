import { openNavigation, getNavigationUrl, VISIT_TYPE_LABELS, VISIT_STATUS_LABELS } from "@/lib/pool-data";
import { MapPin, Navigation, Camera, Check, Clock, Wrench, Phone, DollarSign } from "lucide-react";
import { Link } from "react-router-dom";

interface PoolCardProps {
  visit: any;
  showDay?: boolean;
}

const visitTypeIcons: Record<string, typeof Wrench> = {
  weekly_maintenance: Clock,
  biweekly_maintenance: Clock,
  triweekly_maintenance: Clock,
  repair: Wrench,
  service_call: Phone,
  sales_call: DollarSign,
};

export default function PoolCard({ visit, showDay }: PoolCardProps) {
  const location = visit.locations;
  const customer = location?.customers;
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const TypeIcon = visitTypeIcons[visit.visit_type] || Clock;

  return (
    <div className="animate-slide-up rounded-lg border border-border bg-card p-4 card-shadow transition-all hover:card-shadow-hover">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h3 className="truncate font-semibold text-card-foreground">
              {location?.name || "Unknown Location"}
            </h3>
            {visit.status === "completed" && (
              <span className="inline-flex items-center gap-1 rounded-full bg-success/15 px-2 py-0.5 text-xs font-medium text-success">
                <Check className="h-3 w-3" /> Done
              </span>
            )}
            {visit.status === "scheduled" && (
              <span className="inline-flex items-center gap-1 rounded-full bg-warning/15 px-2 py-0.5 text-xs font-medium text-warning">
                <Clock className="h-3 w-3" /> Pending
              </span>
            )}
          </div>
          {customer && (
            <Link to={`/customer/${customer.id}`} className="text-xs text-primary hover:underline">
              {customer.name}
            </Link>
          )}
          <p className="mt-1 flex items-center gap-1 text-sm text-muted-foreground">
            <MapPin className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{location?.address}</span>
          </p>
          <div className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
            <TypeIcon className="h-3 w-3" />
            <span>{VISIT_TYPE_LABELS[visit.visit_type] || visit.visit_type}</span>
            {visit.scheduled_time && (
              <span className="ml-1">• {visit.scheduled_time.slice(0, 5)}</span>
            )}
          </div>
          {showDay && location && (
            <p className="mt-1 text-xs text-muted-foreground">
              Every {days[location.day_of_week]}
            </p>
          )}
        </div>
        <div className="flex shrink-0 gap-1.5">
          {location?.address && (
            <a
              href={getNavigationUrl(location.address)} onClick={(e) => openNavigation(location.address, e)}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-primary text-primary-foreground transition-colors hover:bg-primary/90"
              title="Navigate"
            >
              <Navigation className="h-4 w-4" />
            </a>
          )}
          <Link
            to={`/visit/${visit.id}`}
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-secondary text-secondary-foreground transition-colors hover:bg-secondary/80"
            title="Check in"
          >
            <Camera className="h-4 w-4" />
          </Link>
        </div>
      </div>
    </div>
  );
}
