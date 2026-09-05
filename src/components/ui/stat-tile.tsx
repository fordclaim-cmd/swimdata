import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { ChevronRight } from "lucide-react";

/**
 * The dashboard tile language, in one place.
 *
 * Before this file, Home carried its own StatTile, WorkflowPipeline carried a
 * StageCard with a different top bar per stage (yellow, cyan, green, blue), the
 * operations board carried a third header style, and the three read as three
 * products stacked on one page. The marketing site the app is meant to match
 * has one vocabulary: navy ink, one blue for anything interactive, a soft blue
 * chip behind every icon, hairline borders, and a single sunshine yellow held
 * back for the one thing that needs a hand right now.
 *
 * ── THE THREE COLOURS AND WHAT EACH ONE MEANS ───────────────────────────────
 *
 *   blue    money and workflow: work orders, quotes, jobs, invoices, revenue.
 *   aqua    water: routes, stops, the day's operations. The Florida in the app.
 *   yellow  attention. Past due, overdue, unassigned. Never decoration, so
 *           that when it appears it still means something.
 *
 * A tile that wants a fourth colour is a tile that wants to be louder than its
 * neighbours, and the answer is a pill in yellow, not a new hue.
 */

export const FOCUS_RING =
  "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 focus-visible:ring-offset-1";

/** Every clickable card on a dashboard: same radius, border, lift and press. */
export const TILE_BUTTON = `w-full h-full rounded-2xl glass-panel p-3.5 text-left transition-all duration-200 hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-[var(--card-shadow-hover)] active:translate-y-0 active:scale-[0.99] ${FOCUS_RING}`;

export type TileTone = "primary" | "aqua" | "destructive" | "muted";

const CHIP: Record<TileTone, string> = {
  primary: "bg-sofi-tile text-sofi-blue",
  aqua: "bg-[hsl(var(--aqua)/0.14)] text-[hsl(var(--aqua))]",
  destructive: "bg-destructive/10 text-destructive",
  muted: "bg-muted text-muted-foreground",
};

/** The soft square behind an icon. Same size everywhere, so rows line up. */
export function IconChip({
  icon: Icon,
  tone = "primary",
  size = "sm",
  className = "",
}: {
  icon: LucideIcon;
  tone?: TileTone;
  size?: "sm" | "md";
  className?: string;
}) {
  const box = size === "md" ? "h-9 w-9 rounded-xl" : "h-7 w-7 rounded-lg";
  const glyph = size === "md" ? "h-4 w-4" : "h-3.5 w-3.5";
  return (
    <span
      className={`flex shrink-0 items-center justify-center ${box} ${CHIP[tone]} ${className}`}
      aria-hidden="true"
    >
      <Icon className={glyph} strokeWidth={2.5} />
    </span>
  );
}

/**
 * The sunshine pill. One per tile at most, and only when the number in it is
 * something a person should act on today.
 */
export function AttentionPill({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full bg-sofi-yellow px-2 py-0.5 text-[10px] font-bold tabular-nums text-sofi-navy ${className}`}
    >
      {children}
    </span>
  );
}

/** Uppercase micro-label with a hairline running to the edge of the section. */
export function SectionHeading({
  id,
  children,
  action,
}: {
  id: string;
  children: ReactNode;
  /** Optional right-aligned control, e.g. a "See all" link. */
  action?: ReactNode;
}) {
  return (
    <div className="flex items-center gap-3">
      <h2 id={id} className="shrink-0 text-[11px] font-bold uppercase tracking-[0.14em] text-muted-foreground">
        {children}
      </h2>
      <div className="h-px flex-1 bg-border" aria-hidden="true" />
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}

export function StatTile({
  icon,
  tone = "primary",
  label,
  value,
  valueClassName,
  sub,
  pill,
  open,
  onClick,
}: {
  icon: LucideIcon;
  tone?: TileTone;
  label: string;
  value: string;
  /** Replaces the figure's colour, e.g. red when the count is a problem. */
  valueClassName?: string;
  sub?: ReactNode;
  /** An AttentionPill's contents; rendered only when given. */
  pill?: ReactNode;
  /** Set when the tile toggles a drill-down; leave undefined when it navigates. */
  open?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={open === undefined ? undefined : open}
      className={`${TILE_BUTTON} ${open ? "border-primary ring-1 ring-primary/30" : "border-border"}`}
    >
      <div className="mb-2 flex items-center justify-between">
        <IconChip icon={icon} tone={tone} />
        <div className="flex items-center gap-1.5">
          {pill ? <AttentionPill>{pill}</AttentionPill> : null}
          <ChevronRight
            aria-hidden="true"
            className={`h-3.5 w-3.5 text-muted-foreground/60 transition-transform ${open ? "rotate-90" : ""}`}
          />
        </div>
      </div>
      <p className="text-[10px] font-semibold uppercase leading-tight tracking-wider text-muted-foreground">{label}</p>
      <p
        className={`mt-1 font-display text-[22px] font-extrabold leading-none tracking-tight tabular-nums ${valueClassName ?? "text-foreground"}`}
      >
        {value}
      </p>
      {sub ? <p className="mt-1.5 text-[10px] leading-snug text-muted-foreground">{sub}</p> : null}
    </button>
  );
}
