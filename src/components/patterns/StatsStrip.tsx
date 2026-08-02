import { ReactNode } from "react";

interface StatsStripProps {
  children: ReactNode;
  className?: string;
}

/**
 * Compact horizontal stats strip that sits directly under a page header.
 * Uses the navy→aqua gradient wash so it reads as a subtle brand accent,
 * not a giant colored slab. Content color is the standard foreground.
 */
export default function StatsStrip({ children, className = "" }: StatsStripProps) {
  return (
    <div
      className={`relative flex items-center justify-between gap-3 px-4 py-2.5 text-sm border-b border-border/60 bg-gradient-to-r from-primary/[0.04] via-transparent to-aqua/[0.06] ${className}`}
    >
      {children}
    </div>
  );
}