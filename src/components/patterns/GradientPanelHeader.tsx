import { ReactNode } from "react";

interface GradientPanelHeaderProps {
  children: ReactNode;
  className?: string;
}

/**
 * Route Builder navy→teal panel header for card-top filter clusters.
 *
 * Translucent controls inside should use:
 *   bg-primary-foreground/10 border-primary-foreground/20 text-primary-foreground
 *   placeholder:text-primary-foreground/60
 */
export default function GradientPanelHeader({ children, className = "" }: GradientPanelHeaderProps) {
  return (
    <div className={`pool-gradient px-4 py-4 ${className}`}>
      {children}
    </div>
  );
}