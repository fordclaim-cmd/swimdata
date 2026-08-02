import { ReactNode } from "react";

interface PageHeaderProps {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
  className?: string;
}

/**
 * Route Builder page-header pattern:
 * extrabold title + muted subtitle + right-aligned actions.
 */
export default function PageHeader({ title, subtitle, actions, className = "" }: PageHeaderProps) {
  return (
    <div className={`flex items-start sm:items-center justify-between gap-3 mb-6 ${className}`}>
      <div className="min-w-0">
        <h1 className="text-2xl font-extrabold text-foreground tracking-tight truncate">{title}</h1>
        {subtitle && (
          <p className="text-sm text-muted-foreground mt-0.5">{subtitle}</p>
        )}
      </div>
      {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
    </div>
  );
}