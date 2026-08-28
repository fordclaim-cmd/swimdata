import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Play, Plus, Square } from "lucide-react";

import QueryErrorState from "@/components/patterns/QueryErrorState";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { formatDateOnly } from "@/lib/date-only";
import { formatCents } from "@/lib/money";
import { STATUS_BADGE } from "@/lib/status-colors";
import { cn } from "@/lib/utils";

/* ────────────────────────────────────────────────────────────────────────────
 * Props. Exhaustive and fully typed on purpose: this file is in
 * src/components/job/*, which has NO lint baseline, so a single `any` fails
 * `npm run lint:ci` outright. It is also purely presentational — every read
 * and every write lives in src/pages/JobDetail.tsx.
 * ──────────────────────────────────────────────────────────────────────────── */

export interface JobTimeEntry {
  id: string;
  /** profiles.id of the tech (NOT profiles.user_id — see the migration note). */
  techId: string;
  techName: string;
  /** ISO timestamptz. */
  startedAt: string;
  /** ISO timestamptz, or null while the entry is running. */
  endedAt: string | null;
  /** Generated in the database; null while running. */
  durationMinutes: number | null;
  note: string | null;
  /** True when this entry belongs to the signed-in user. */
  isMine: boolean;
}

export interface JobOpenTimeEntry {
  id: string;
  jobId: string;
  jobTitle: string;
  startedAt: string;
}

export interface JobExpenseRow {
  id: string;
  title: string;
  category: string | null;
  /** YYYY-MM-DD date-only. */
  date: string;
  amountCents: number;
  status: string | null;
  /** false => listed but excluded from expenseTotalCents; render dimmed. */
  countsToward: boolean;
}

export interface JobCostTrackingProps {
  jobId: string;
  entries: JobTimeEntry[];
  /** false until the job_time_entries migration is applied. */
  entriesEnabled: boolean;
  /** true when the entries query FAILED (distinct from an empty list). */
  entriesError: boolean;
  totalMinutes: number;
  /** ALWAYS null. No labour rate exists in this schema; do not invent one. */
  laborCostCents: null;
  /** The signed-in user's currently open entry, on ANY job, or null. */
  myOpenEntry: JobOpenTimeEntry | null;
  canClock: boolean;
  canManageEntries: boolean;
  clockBusy: boolean;
  onClockIn: () => void;
  onClockOut: (entryId: string) => void;
  onAddManualEntry: () => void;
  expenses: JobExpenseRow[];
  expensesError: boolean;
  expenseTotalCents: number;
  onAddExpense: () => void;
}

/* ────────────────────────────────────────────────────────────────────────────
 * Local helpers. Deliberately NOT hoisted into a shared module: the five job
 * components are built in parallel and a sixth shared file is a merge conflict
 * waiting to happen. These shapes are small enough to duplicate.
 * ──────────────────────────────────────────────────────────────────────────── */

const TIME_TRACKING_UNAVAILABLE = "Time tracking isn't available yet.";

/** timestamptz parses raw; only date-only columns go through parseDateOnly. */
function parseStamp(value: string | null | undefined): Date | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function formatStampTime(value: string | null | undefined, fallback = "—"): string {
  const d = parseStamp(value);
  if (!d) return fallback;
  return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

function formatStampDate(value: string | null | undefined, fallback = "—"): string {
  const d = parseStamp(value);
  if (!d) return fallback;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

/** "1h 12m" / "45m". Used for display only — never written back. */
function formatDuration(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined || !Number.isFinite(minutes)) return "—";
  const total = Math.max(0, Math.floor(minutes));
  const h = Math.floor(total / 60);
  const m = total % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

/**
 * "rejected" -> "Rejected". Underscores become spaces so a value like
 * `bad_debt` never reaches the screen with the underscore intact.
 */
function humanizeStatus(status: string | null | undefined, fallback: string): string {
  const raw = status?.trim();
  if (!raw) return fallback;
  const spaced = raw.replace(/_/g, " ");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** The footer total always shows both units, e.g. "0h 0m". */
function formatTotal(minutes: number): string {
  const total = Number.isFinite(minutes) ? Math.max(0, Math.floor(minutes)) : 0;
  return `${Math.floor(total / 60)}h ${total % 60}m`;
}

/**
 * Live elapsed minutes for an open entry, recomputed once a minute.
 * This is a running clock on screen, not a second record of duration:
 * job_time_entries.duration_minutes is a generated column and is never
 * computed client-side (see migration 20260827233541 for why).
 */
function useLiveMinutes(startedAt: string | null): number | null {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!startedAt) return;
    const id = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, [startedAt]);

  return useMemo(() => {
    const start = parseStamp(startedAt);
    if (!start) return null;
    return Math.max(0, Math.floor((now - start.getTime()) / 60_000));
  }, [startedAt, now]);
}

/** Disabled buttons swallow pointer events, so the tooltip wraps a span. */
function DisabledHint({ reason, children }: { reason: string; children: ReactNode }) {
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex">{children}</span>
        </TooltipTrigger>
        <TooltipContent>{reason}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

export default function JobCostTracking({
  jobId,
  entries,
  entriesEnabled,
  entriesError,
  totalMinutes,
  // laborCostCents is intentionally not rendered: there is no hourly rate
  // anywhere in this schema, and inventing one would fabricate payroll.
  myOpenEntry,
  canClock,
  canManageEntries,
  clockBusy,
  onClockIn,
  onClockOut,
  onAddManualEntry,
  expenses,
  expensesError,
  expenseTotalCents,
  onAddExpense,
}: JobCostTrackingProps): JSX.Element {
  const openOnThisJob = myOpenEntry !== null && myOpenEntry.jobId === jobId;
  const openElsewhere = myOpenEntry !== null && myOpenEntry.jobId !== jobId;
  const liveMinutes = useLiveMinutes(openOnThisJob ? myOpenEntry.startedAt : null);

  const excludedCount = useMemo(
    () => expenses.filter((e) => !e.countsToward).length,
    [expenses],
  );

  /* ── The clock control ────────────────────────────────────────────────── */
  let clockControl: ReactNode = null;
  if (canClock) {
    if (!entriesEnabled) {
      clockControl = (
        <DisabledHint reason={TIME_TRACKING_UNAVAILABLE}>
          <Button size="sm" className="gap-1.5" disabled>
            <Play className="h-4 w-4" />
            Clock In
          </Button>
        </DisabledHint>
      );
    } else if (openOnThisJob) {
      clockControl = (
        <Button
          size="sm"
          variant="destructive"
          className="gap-1.5"
          disabled={clockBusy}
          onClick={() => onClockOut(myOpenEntry.id)}
        >
          <Square className="h-4 w-4" />
          Clock Out · {formatDuration(liveMinutes)}
        </Button>
      );
    } else if (openElsewhere) {
      clockControl = (
        <DisabledHint
          reason={`You're clocked in on ${myOpenEntry.jobTitle}. Clock out there first.`}
        >
          <Button size="sm" className="gap-1.5" disabled>
            <Play className="h-4 w-4" />
            Clock In
          </Button>
        </DisabledHint>
      );
    } else {
      clockControl = (
        <Button size="sm" className="gap-1.5" disabled={clockBusy} onClick={onClockIn}>
          <Play className="h-4 w-4" />
          Clock In
        </Button>
      );
    }
  }

  const addEntryButton = canManageEntries ? (
    entriesEnabled ? (
      <Button
        variant="outline"
        size="sm"
        className="gap-1.5 bg-card"
        onClick={onAddManualEntry}
      >
        <Plus className="h-3.5 w-3.5" />
        Add Time Entry
      </Button>
    ) : (
      <DisabledHint reason={TIME_TRACKING_UNAVAILABLE}>
        <Button variant="outline" size="sm" className="gap-1.5 bg-card" disabled>
          <Plus className="h-3.5 w-3.5" />
          Add Time Entry
        </Button>
      </DisabledHint>
    )
  ) : null;

  const runningBadge = (
    <Badge variant="outline" className="gap-1.5">
      <span className="h-1.5 w-1.5 rounded-full bg-success animate-pulse" />
      Running
    </Badge>
  );

  return (
    <div className="space-y-6">
      {/* ── LABOR ──────────────────────────────────────────────────────── */}
      <Card>
        <CardContent className="p-0">
          <div className="px-6 py-4 border-b border-border flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-bold text-foreground">Labor</h2>
            <div className="flex items-center gap-2">
              {clockControl}
              {addEntryButton}
            </div>
          </div>

          {entriesError ? (
            <QueryErrorState variant="inline" title="Couldn't load time entries" />
          ) : entries.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              Time tracked to this job will show here.
            </p>
          ) : (
            <>
              {/* Desktop table. The table scrolls inside its own container so
                  the page body never scrolls sideways. */}
              <div className="hidden md:block overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow className="bg-muted/30">
                      <TableHead className="text-xs">TECH</TableHead>
                      <TableHead className="text-xs">STARTED</TableHead>
                      <TableHead className="text-xs">ENDED</TableHead>
                      <TableHead className="text-xs text-right">DURATION</TableHead>
                      <TableHead className="text-xs">NOTE</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {entries.map((entry) => (
                      <TableRow key={entry.id}>
                        <TableCell className="font-medium text-foreground whitespace-nowrap">
                          {entry.techName}
                          {entry.isMine && (
                            <span className="ml-2 text-xs font-normal text-muted-foreground">
                              You
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="text-sm text-muted-foreground whitespace-nowrap">
                          {formatStampDate(entry.startedAt)} · {formatStampTime(entry.startedAt)}
                        </TableCell>
                        <TableCell className="text-sm text-muted-foreground whitespace-nowrap">
                          {entry.endedAt ? formatStampTime(entry.endedAt) : runningBadge}
                        </TableCell>
                        <TableCell className="text-sm text-right font-medium text-foreground whitespace-nowrap">
                          {formatDuration(entry.durationMinutes)}
                        </TableCell>
                        <TableCell className="text-sm text-muted-foreground">
                          {entry.note?.trim() ? (
                            <span className="whitespace-pre-wrap">{entry.note}</span>
                          ) : (
                            "—"
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>

              {/* Mobile stack — a bare scrolling table is not shipped here. */}
              <div className="md:hidden space-y-2 p-4">
                {entries.map((entry) => (
                  <div
                    key={entry.id}
                    className="rounded-lg border border-border p-3 flex items-start justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-foreground truncate">
                        {entry.techName}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {formatStampDate(entry.startedAt)} · {formatStampTime(entry.startedAt)}–
                        {entry.endedAt ? formatStampTime(entry.endedAt) : "now"}
                      </p>
                      {entry.note?.trim() && (
                        <p className="text-xs text-muted-foreground mt-1 whitespace-pre-wrap">
                          {entry.note}
                        </p>
                      )}
                    </div>
                    <div className="shrink-0 text-right">
                      {entry.endedAt ? (
                        <span className="text-sm font-semibold text-foreground">
                          {formatDuration(entry.durationMinutes)}
                        </span>
                      ) : (
                        runningBadge
                      )}
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 p-4 border-t border-border">
                <span className="text-sm font-semibold text-foreground">
                  Total: {formatTotal(totalMinutes)}
                </span>
                {/* No dollar figure: profiles has no hourly/cost rate column and
                    company_settings has mileage_rate_cents only. */}
                <span className="text-xs text-muted-foreground">
                  Labour cost isn't tracked — no hourly rate is on file.
                </span>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      {/* ── EXPENSES ───────────────────────────────────────────────────── */}
      <Card>
        <CardContent className="p-0">
          <div className="px-6 py-4 border-b border-border flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-bold text-foreground">Expenses</h2>
            <Button variant="outline" size="sm" className="gap-1.5 bg-card" onClick={onAddExpense}>
              <Plus className="h-3.5 w-3.5" />
              Add Expense
            </Button>
          </div>

          {expensesError ? (
            <QueryErrorState variant="inline" title="Couldn't load expenses" />
          ) : expenses.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              Track all expenses for this job in one place.
            </p>
          ) : (
            <>
              <div className="hidden md:block overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow className="bg-muted/30">
                      <TableHead className="text-xs">TITLE</TableHead>
                      <TableHead className="text-xs">CATEGORY</TableHead>
                      <TableHead className="text-xs">DATE</TableHead>
                      <TableHead className="text-xs text-right">AMOUNT</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {expenses.map((expense) => (
                      <TableRow
                        key={expense.id}
                        className={cn(!expense.countsToward && "opacity-60")}
                      >
                        <TableCell className="font-medium text-foreground">
                          <span className="flex flex-wrap items-center gap-2">
                            {expense.title}
                            {/* A row the footer total ignores says so on screen. */}
                            {!expense.countsToward && (
                              <Badge className={cn("text-[10px]", STATUS_BADGE.neutral)}>
                                {humanizeStatus(expense.status, "Excluded")}
                              </Badge>
                            )}
                          </span>
                        </TableCell>
                        <TableCell className="text-sm text-muted-foreground">
                          {expense.category?.trim() || "—"}
                        </TableCell>
                        <TableCell className="text-sm text-muted-foreground whitespace-nowrap">
                          {formatDateOnly(expense.date)}
                        </TableCell>
                        <TableCell className="text-sm text-right font-medium text-foreground whitespace-nowrap">
                          {formatCents(expense.amountCents)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>

              <div className="md:hidden space-y-2 p-4">
                {expenses.map((expense) => (
                  <div
                    key={expense.id}
                    className={cn(
                      "rounded-lg border border-border p-3 flex items-start justify-between gap-3",
                      !expense.countsToward && "opacity-60",
                    )}
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-foreground truncate">
                        {expense.title}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {expense.category?.trim() || "—"} · {formatDateOnly(expense.date)}
                      </p>
                      {!expense.countsToward && (
                        <Badge className={cn("mt-1 text-[10px]", STATUS_BADGE.neutral)}>
                          {humanizeStatus(expense.status, "Excluded")}
                        </Badge>
                      )}
                    </div>
                    <span className="shrink-0 text-sm font-semibold text-foreground">
                      {formatCents(expense.amountCents)}
                    </span>
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 p-4 border-t border-border">
                {/* The rows are unfiltered while the total is filtered; say so
                    rather than leaving the mismatch unexplained. */}
                {excludedCount > 0 && (
                  <span className="text-xs text-muted-foreground">
                    {excludedCount} {excludedCount === 1 ? "expense is" : "expenses are"} listed
                    but excluded from the total.
                  </span>
                )}
                <span className="ml-auto text-sm font-semibold text-foreground">
                  Total: {formatCents(expenseTotalCents)}
                </span>
              </div>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
