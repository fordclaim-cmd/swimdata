import { motion, type HTMLMotionProps } from "framer-motion";
import { type ReactNode } from "react";

interface FadeInProps extends HTMLMotionProps<"div"> {
  children: ReactNode;
  /** Stagger delay in seconds (default 0) */
  delay?: number;
  /** Travel distance in px (default 8) */
  y?: number;
}

/**
 * Lightweight entrance animation wrapper.
 * Drop-in for any block that should fade + lift in on mount.
 * Respects prefers-reduced-motion automatically via framer-motion.
 */
export function FadeIn({ children, delay = 0, y = 8, ...rest }: FadeInProps) {
  return (
    <motion.div
      initial={{ opacity: 0, y }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.25, delay, ease: "easeOut" }}
      {...rest}
    >
      {children}
    </motion.div>
  );
}

/**
 * Stagger children — wrap a list and use `<FadeIn delay={i * 0.04}>` on each child.
 */
export function StaggerList({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={className}>{children}</div>;
}