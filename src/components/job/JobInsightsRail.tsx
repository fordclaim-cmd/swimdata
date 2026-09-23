import { useState } from "react";
import { formatDistanceToNow } from "date-fns";
import { AlertTriangle, ChevronDown, ChevronUp, Plus, StickyNote, Trash2 } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import QueryErrorState from "@/components/patterns/QueryErrorState";
import { STATUS_DOT, type StatusTone } from "@/lib/status-colors";
import { formatCents } from "@/lib/money";
import { cn } from "@/lib/utils";

/* ────────────────────────────────────────────────────────────────────────────
 * Props. Declared here on purpose: the five job-page components intentionally
 * share no module, so each owns its own shapes rather than racing for a sixth
 * shared types file.
 * ──────────────────────────────────────────────────────────────────────────── */

export interface JobPlanBadge {
  /** companies.plan — 'starter' | 'growth' today. Title-cased here; never hardcoded. */
  plan: string;
  /** companies.status — 'trialing' | 'active' | 'past_due' | 'canceled' | 'suspended'. */
  status: string;
  /** Null when not trialing. */
  trialDaysLeft: number | null;
}

export type JobRevenueSource = "job_estimate" | "quote_lines" | "none";
export type JobCostSource = "job_actual" | "expenses" | "job_actual_and_expenses" | "none";

export interface JobProfitMargin {
  /** Integer cents. 0 means "no price on this job", which suppresses the percentage. */
  revenueCents: number;
  revenueSource: JobRevenueSource;
  /** Integer cents, or NULL meaning "no cost is tracked" — render an em dash, never 0. */
  costCents: number | null;
  costSource: JobCostSource;
  /** Per-line cost coverage. total === 0 when the job has no line items. */
  lineCostCoverage: { known: number; total: number };
}

export interface JobNote {
  id: string;
  body: string;
  authorName: string;
  /** ISO timestamptz. */
  createdAt: string;
  canDelete: boolean;
}

export interface JobInsightsRailProps {
  collapsed: boolean;
  expanded: boolean;
  onToggleExpanded: () => void;
  plan: JobPlanBadge | null;
  margin: JobProfitMargin;
  /** UI constant supplied by the parent. There is no stored threshold. */
  lowMarginThresholdPct: number;
  /** company_settings.show_costs. false hides the whole margin card. */
  showCosts: boolean;
  notes: JobNote[];
  /** false until the job_notes migration is applied. */
  notesEnabled: boolean;
  /** true when the notes query FAILED (distinct from an empty list). */
  notesError: boolean;
  savingNote: boolean;
  /**
   * false for a read-only seat, whose job_notes insert the database refuses:
   * the notes are shown, with no composer and no Add note. Required, so a new
   * call site has to decide.
   */
  canAddNotes: boolean;
  /** Resolves true once the note is saved; false leaves the draft in the box. */
  onAddNote: (body: string) => Promise<boolean>;
  onDeleteNote: (noteId: string) => void;
}

/* ────────────────────────────────────────────────────────────────────────────
 * Local helpers
 * ──────────────────────────────────────────────────────────────────────────── */

/** The house dual-size icon button: 44px touch target, 28px on desktop. */
const ICON_BUTTON = "h-11 w-11 md:h-7 md:w-7";

const EM_DASH = "—";

function titleCase(value: string): string {
  return value
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(" ");
}

function planTone(status: string): StatusTone {
  switch (status) {
    case "trialing":
      return "info";
    case "active":
      return "success";
    case "past_due":
      return "warning";
    case "canceled":
    case "cancelled":
    case "suspended":
      return "destructive";
    default:
      return "neutral";
  }
}

/** e.g. "On Growth trial · 12 days left", "On Growth", "On Growth · Past Due". */
function planBadgeLabel(plan: JobPlanBadge): string {
  const name = titleCase(plan.plan);
  if (plan.status === "trialing") {
    const days = plan.trialDaysLeft;
    if (days === null) return `On ${name} trial`;
    if (days <= 0) return `On ${name} trial · ends today`;
    return `On ${name} trial · ${days} day${days === 1 ? "" : "s"} left`;
  }
  if (plan.status === "active") return `On ${name}`;
  return `On ${name} · ${titleCase(plan.status)}`;
}

/** date-fns throws on an unparseable timestamp; a note must not take the rail down. */
function timeAgo(iso: string): string {
  try {
    const parsed = new Date(iso);
    if (Number.isNaN(parsed.getTime())) return "";
    return formatDistanceToNow(parsed, { addSuffix: true });
  } catch {
    return "";
  }
}

const REVENUE_SOURCE_COPY: Record<JobRevenueSource, string> = {
  job_estimate: "Revenue is the job's own estimate.",
  quote_lines: "Revenue is summed from the linked quote's line items.",
  none: "No revenue source — nothing is priced on this job.",
};

const COST_SOURCE_COPY: Record<JobCostSource, string> = {
  job_actual: "Cost is the job's recorded actual cost.",
  expenses: "Cost is the sum of expenses booked to this job.",
  job_actual_and_expenses: "Cost is the job's actual cost plus expenses booked to it.",
  none: "No cost is tracked on this job.",
};

/**
 * The house token bar. Deliberately not ui/progress — its indicator is
 * --primary, and the brand blue is never used as a status signal.
 */
function MiniBar({
  label,
  value,
  fillClassName,
  widthPct,
}: {
  label: string;
  value: string;
  /** null renders an empty track — used when the figure is unknown. */
  fillClassName: string | null;
  widthPct: number;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">{label}</span>
        <span className="text-xs font-bold text-foreground">{value}</span>
      </div>
      <div className="w-full bg-muted rounded-full h-2.5">
        {fillClassName !== null && widthPct > 0 && (
          <div
            className={cn("h-2.5 rounded-full transition-all", fillClassName)}
            style={{ width: `${widthPct}%` }}
          />
        )}
      </div>
    </div>
  );
}

/* ────────────────────────────────────────────────────────────────────────────
 * Component
 * ──────────────────────────────────────────────────────────────────────────── */

/**
 * The job page's right rail: plan badge, profit margin, internal notes.
 *
 * Presentational only — every figure arrives as integer cents on props and the
 * parent owns all fetching and writing. The margin card's honesty rules are the
 * point of it: an untracked cost renders an em dash, never 0%, because a
 * rendered zero cost is indistinguishable from a genuinely free job.
 */
export default function JobInsightsRail({
  collapsed,
  expanded,
  onToggleExpanded,
  plan,
  margin,
  lowMarginThresholdPct,
  showCosts,
  notes,
  notesEnabled,
  notesError,
  savingNote,
  canAddNotes,
  onAddNote,
  onDeleteNote,
}: JobInsightsRailProps): JSX.Element | null {
  const [composerOpen, setComposerOpen] = useState(false);
  const [draft, setDraft] = useState("");

  // Hooks first, then the early return: the parent's grid drops to one column
  // and the toggle stays in the header, so the rail can be brought back.
  if (collapsed) return null;

  /* ── Margin maths. Integers only; nothing here divides money by 100. ─────── */
  const { revenueCents, costCents, lineCostCoverage } = margin;
  const hasRevenue = revenueCents > 0;
  const costTracked = costCents !== null;
  const profitCents = costCents === null ? null : revenueCents - costCents;

  // A percentage over partly-known line costs is a lie by omission.
  const partialCoverage = lineCostCoverage.total > 0 && lineCostCoverage.known < lineCostCoverage.total;

  const marginPct =
    costCents !== null && hasRevenue
      ? Math.round(((revenueCents - costCents) / revenueCents) * 100)
      : null;
  const showPct = marginPct !== null && !partialCoverage;
  const belowThreshold = showPct && marginPct !== null && marginPct < lowMarginThresholdPct;
  const showWarning = !costTracked || belowThreshold;

  // Revenue reads 100% only when there IS revenue — a full bar over $0 would be
  // the same flattering fiction the em-dash rules exist to prevent.
  const revenueBarPct = hasRevenue ? 100 : 0;
  // 5% floor so a tiny cost stays visible, matching today's profitability bar.
  const costBarPct =
    costCents === null
      ? 0
      : hasRevenue
        ? Math.min(100, Math.max(5, (costCents / revenueCents) * 100))
        : costCents > 0
          ? 100
          : 0;

  const trimmedDraft = draft.trim();

  async function handleSaveNote() {
    if (!trimmedDraft || savingNote) return;
    const saved = await onAddNote(trimmedDraft);
    // The parent owns the write and toasts on failure. The composer resets only
    // once the parent reports the note saved: a failed save leaves the typed
    // note in the box, which the error toast tells the user to copy.
    if (!saved) return;
    setDraft("");
    setComposerOpen(false);
  }

  function handleCancelNote() {
    setDraft("");
    setComposerOpen(false);
  }

  const addNoteButton = (
    <Button
      variant="outline"
      size="sm"
      className="w-full gap-1.5"
      disabled={!notesEnabled}
      onClick={() => setComposerOpen(true)}
    >
      <Plus className="h-3.5 w-3.5" />
      Add note
    </Button>
  );

  return (
    <aside className="space-y-4">
      {/* ── 1. Plan badge ─────────────────────────────────────────────────── */}
      {plan && (
        <Badge variant="outline" className="gap-1.5">
          <span className={cn("h-1.5 w-1.5 rounded-full", STATUS_DOT[planTone(plan.status)])} />
          {planBadgeLabel(plan)}
        </Badge>
      )}

      {/* ── 2. Profit margin ──────────────────────────────────────────────── */}
      {showCosts && (
        <Card>
          <CardContent className="p-4">
            <div className="flex items-center justify-between gap-2 mb-3">
              <h3 className="font-semibold text-sm text-foreground">Profit margin</h3>
              <Button
                variant="ghost"
                size="icon"
                className={cn(ICON_BUTTON, "text-muted-foreground hover:text-foreground")}
                aria-expanded={expanded}
                aria-label={expanded ? "Hide margin detail" : "Show margin detail"}
                onClick={onToggleExpanded}
              >
                {expanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
              </Button>
            </div>

            {/* Headline. An em dash whenever the number would be a fiction. */}
            <div className="flex items-center gap-2">
              <span className="text-3xl font-bold text-foreground leading-none">
                {showPct ? `${marginPct}%` : EM_DASH}
              </span>
              {showWarning && <AlertTriangle className="h-5 w-5 text-warning" aria-hidden="true" />}
            </div>

            {partialCoverage && (
              <p className="text-xs text-muted-foreground mt-1.5">
                Cost known for {lineCostCoverage.known} of {lineCostCoverage.total} lines
              </p>
            )}

            <div className="mt-1.5">
              {costCents === null ? (
                <p className="text-sm text-muted-foreground">Cost not tracked on this job</p>
              ) : !hasRevenue ? (
                <p className="text-sm text-muted-foreground">No price on this job</p>
              ) : (
                <p
                  className={cn(
                    "text-sm font-medium",
                    profitCents !== null && profitCents >= 0
                      ? "text-success-on-surface"
                      : "text-destructive",
                  )}
                >
                  {formatCents(profitCents)}
                </p>
              )}
            </div>

            {/* Revenue / Cost mini bars. */}
            <div className="mt-4 space-y-3">
              <MiniBar
                label="Revenue"
                value={formatCents(revenueCents)}
                fillClassName="bg-success"
                widthPct={revenueBarPct}
              />
              <MiniBar
                label="Cost"
                value={costCents === null ? EM_DASH : formatCents(costCents)}
                fillClassName={costCents === null ? null : "bg-destructive"}
                widthPct={costBarPct}
              />
            </div>

            {/* The chevron's detail block: where these two figures came from. */}
            {expanded && (
              <div className="mt-3 pt-3 border-t border-border space-y-1 text-xs text-muted-foreground">
                <p>{REVENUE_SOURCE_COPY[margin.revenueSource]}</p>
                <p>{COST_SOURCE_COPY[margin.costSource]}</p>
                <p>This is a job-level figure, not a per-line cost.</p>
              </div>
            )}

            <div className="mt-4 flex justify-end">
              <Tooltip>
                <TooltipTrigger asChild>
                  {/* A disabled button swallows pointer events, so the tooltip
                      hangs off a wrapper rather than the button itself. */}
                  <span className="inline-flex">
                    <Button variant="outline" size="sm" disabled>
                      Manage alert
                    </Button>
                  </span>
                </TooltipTrigger>
                <TooltipContent>Margin alerts aren't configurable yet.</TooltipContent>
              </Tooltip>
            </div>
          </CardContent>
        </Card>
      )}

      {/* ── 3. Notes ──────────────────────────────────────────────────────── */}
      <Card>
        <CardContent className="p-4">
          <h3 className="font-semibold text-sm text-foreground mb-3">Notes</h3>

          {notesError ? (
            // A failed note query and an empty note list must never look alike.
            <QueryErrorState variant="inline" title="Couldn't load notes" className="px-0 py-6" />
          ) : (
            <div className="space-y-3">
              {notes.length > 0 && (
                <div className="space-y-3">
                  {notes.map((note) => (
                    <div key={note.id} className="group flex items-start gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="text-sm text-foreground whitespace-pre-wrap break-words">
                          {note.body}
                        </p>
                        <p className="text-xs text-muted-foreground mt-0.5">
                          {note.authorName}
                          {timeAgo(note.createdAt) ? ` · ${timeAgo(note.createdAt)}` : ""}
                        </p>
                      </div>
                      {note.canDelete && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className={cn(
                            ICON_BUTTON,
                            "shrink-0 text-muted-foreground hover:text-destructive",
                          )}
                          aria-label="Delete note"
                          onClick={() => onDeleteNote(note.id)}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {notes.length === 0 && !composerOpen && (
                <div className="text-center py-6 text-muted-foreground">
                  <div className="mx-auto w-10 h-10 border-2 border-dashed border-border rounded-lg flex items-center justify-center mb-2">
                    <StickyNote className="h-4 w-4" />
                  </div>
                  <p className="text-xs">
                    {canAddNotes ? "Leave an internal note for yourself or a team member" : "No notes yet."}
                  </p>
                </div>
              )}

              {!canAddNotes ? null : composerOpen ? (
                <div className="space-y-3">
                  <Textarea
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    rows={4}
                    placeholder="Leave an internal note..."
                    autoFocus
                  />
                  <div className="flex justify-end gap-2">
                    <Button variant="ghost" size="sm" onClick={handleCancelNote}>
                      Cancel
                    </Button>
                    <Button size="sm" disabled={savingNote || !trimmedDraft} onClick={() => void handleSaveNote()}>
                      Save
                    </Button>
                  </div>
                </div>
              ) : notesEnabled ? (
                addNoteButton
              ) : (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="inline-flex w-full">{addNoteButton}</span>
                  </TooltipTrigger>
                  <TooltipContent>Notes aren't available yet.</TooltipContent>
                </Tooltip>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </aside>
  );
}
