import { ReactNode } from "react";

interface PageHeaderProps {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
  className?: string;
}

/**
 * Jobber-style page header: bold Poppins title, muted subtitle,
 * right-aligned primary/secondary actions.
 */
export default function PageHeader({ title, subtitle, actions, className = "" }: PageHeaderProps) {
  return (
    <div className={`flex items-start sm:items-center justify-between gap-3 mb-6 ${className}`}>
      <div className="min-w-0">
        <h1 className="font-display text-[26px] leading-tight font-bold text-heading">{title}</h1>
        {subtitle && (
          <p className="text-sm text-muted-foreground mt-0.5">{subtitle}</p>
        )}
      </div>
      {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
    </div>
  );
}
