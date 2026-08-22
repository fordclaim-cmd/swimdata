import { ReactNode } from "react";

interface GradientPanelHeaderProps {
  children: ReactNode;
  className?: string;
}

/**
 * List filter row — Jobber style: transparent, sits directly on the white
 * page canvas below the page title. Filter controls render as grey pill
 * chips (bg-muted, rounded-full).
 *
 * Controls inside should use:
 *   rounded-full bg-muted text-foreground border-transparent
 */
export default function GradientPanelHeader({ children, className = "" }: GradientPanelHeaderProps) {
  return (
    <div className={`space-y-3 ${className}`}>
      {children}
    </div>
  );
}
