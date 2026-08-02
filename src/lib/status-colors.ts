// Shared status-badge palettes. Each tone is a full class string that pairs
// a tinted background with a foreground that stays legible in both light and
// dark mode. Border is a matching low-opacity ring. Dot colors are separate so
// individual badges can accent with the raw semantic hue.
//
// Visual parity target: in light mode these should look ~identical to the
// previous hardcoded `bg-<hue>-50 text-<hue>-700 border-<hue>-200` triples.

export type StatusTone =
  | "info"
  | "success"
  | "warning"
  | "destructive"
  | "neutral"
  | "primary"
  | "accent"
  | "purple"
  | "cyan";

export const STATUS_BADGE: Record<StatusTone, string> = {
  info: "bg-blue-500/10 text-blue-700 dark:text-blue-300 border-blue-500/20",
  success:
    "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20",
  warning:
    "bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/20",
  destructive:
    "bg-destructive/10 text-destructive dark:text-red-300 border-destructive/20",
  neutral: "bg-muted text-muted-foreground border-border",
  primary: "bg-primary/10 text-primary border-primary/20",
  accent:
    "bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/20",
  purple:
    "bg-purple-500/10 text-purple-700 dark:text-purple-300 border-purple-500/20",
  cyan: "bg-cyan-500/10 text-cyan-700 dark:text-cyan-300 border-cyan-500/20",
};

export const STATUS_DOT: Record<StatusTone, string> = {
  info: "bg-blue-500",
  success: "bg-emerald-500",
  warning: "bg-amber-500",
  destructive: "bg-destructive",
  neutral: "bg-muted-foreground",
  primary: "bg-primary",
  accent: "bg-amber-400",
  purple: "bg-purple-500",
  cyan: "bg-cyan-500",
};