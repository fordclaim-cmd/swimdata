import { ReactNode } from "react";
import { LucideIcon } from "lucide-react";

interface EmptyStateProps {
  icon?: LucideIcon;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}

/**
 * Standard empty state for list/detail views.
 * Glass surface, aqua-tinted icon halo, generous vertical rhythm.
 */
export default function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  className = "",
}: EmptyStateProps) {
  return (
    <div
      className={`glass-panel rounded-2xl mx-4 my-6 px-6 py-12 flex flex-col items-center text-center ${className}`}
    >
      {Icon && (
        <div className="relative mb-4">
          <div className="absolute inset-0 -m-3 rounded-full bg-aqua/15 blur-xl" />
          <div className="relative h-14 w-14 rounded-2xl bg-gradient-to-br from-primary/10 to-aqua/15 border border-primary/10 flex items-center justify-center">
            <Icon className="h-6 w-6 text-primary" strokeWidth={2.5} />
          </div>
        </div>
      )}
      <h3 className="text-base font-bold text-foreground tracking-tight">{title}</h3>
      {description && (
        <p className="mt-1.5 max-w-sm text-sm text-muted-foreground">{description}</p>
      )}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}