import { type CSSProperties, type HTMLAttributes, type ReactNode } from "react";
import { cn } from "@/lib/utils";

interface FadeInProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
  /** Stagger delay in seconds (default 0) */
  delay?: number;
  /** Travel distance in px (default 8) */
  y?: number;
}

/**
 * Lightweight CSS entrance animation wrapper.
 * Drop-in for any block that should fade + lift in on mount.
 * Respects prefers-reduced-motion automatically via global CSS.
 */
export function FadeIn({ children, delay = 0, y = 8, className, style, ...rest }: FadeInProps) {
  const animStyle: CSSProperties & { "--fade-in-y"?: string } = {
    animationDelay: delay ? `${delay}s` : undefined,
    "--fade-in-y": `${y}px`,
    ...style,
  };

  return (
    <div className={cn("animate-fade-in-up", className)} style={animStyle} {...rest}>
      {children}
    </div>
  );
}

/**
 * Stagger children — wrap a list and use `<FadeIn delay={i * 0.04}>` on each child.
 */
export function StaggerList({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={className}>{children}</div>;
}
