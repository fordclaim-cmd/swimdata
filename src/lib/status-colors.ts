// Shared status-badge palettes, mapped to Jobber Atlantis status semantics:
// success = green (paid/active), warning = yellow (sent/open/pending),
// critical = red (void/past due), informative = light blue,
// inactive = grey-blue. Each tone is a full class string pairing a tinted
// background with a dark "on-surface" foreground for legibility in both
// light and dark mode.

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
  info: "bg-info-surface text-info-on-surface border-info/20",
  success: "bg-success-surface text-success-on-surface border-success/20",
  warning: "bg-warning-surface text-warning-on-surface border-warning/30",
  destructive:
    "bg-critical-surface text-critical-on-surface border-destructive/20",
  neutral: "bg-muted text-muted-foreground border-border",
  primary: "bg-primary/10 text-primary border-primary/20",
  accent: "bg-warning-surface text-warning-on-surface border-warning/30",
  purple: "bg-purple-500/10 text-purple-700 dark:text-purple-300 border-purple-500/20",
  cyan: "bg-teal-500/10 text-teal-700 dark:text-teal-300 border-teal-500/20",
};

export const STATUS_DOT: Record<StatusTone, string> = {
  info: "bg-info",
  success: "bg-success",
  warning: "bg-warning",
  destructive: "bg-destructive",
  neutral: "bg-muted-foreground",
  primary: "bg-primary",
  accent: "bg-warning",
  purple: "bg-purple-500",
  cyan: "bg-teal-500",
};
