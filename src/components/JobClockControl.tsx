/**
 * Tech clock in / clock out, scoped to one job.
 *
 * The owner's requirement: "Time is needed to track repair work at jobs, techs
 * can clock in or clock out, on a job in their app." The tech's app is
 * `/my-routes`, which already lists today's job stops, so the control lives on
 * the job stop there.
 *
 * The table is `job_time_entries` (migration 20260828120251). One row per
 * clock-in; `ended_at is null` MEANS "clocked in right now"; `duration_minutes`
 * is a GENERATED column and must never be written from here.
 *
 * ── WHY THE UI GUARD IS NOT THE REAL GUARD ──────────────────────────────────
 * The migration puts a partial unique index on `(agent_id) where ended_at is
 * null`, so the database is the thing that actually prevents a tech from
 * holding two open entries. This component disables the button when another
 * job is already running, but that check is a courtesy: it loses the race
 * against a double tap on a phone with a bad connection. So the insert path
 * ALSO translates 23505 into a human sentence rather than assuming the UI
 * check held.
 *
 * ── WHY CLOCK-OUT COUNTS ROWS, NOT JUST `error` ─────────────────────────────
 * An UPDATE that matches nothing comes back `{ data: [], error: null }`. Under
 * RLS that is exactly what a REJECTED write looks like too. If clock-out
 * treated an empty result as success it would clear the running timer on
 * screen and leave the row open in the database — the tech's hours would be
 * silently lost, which is the one failure this feature cannot have. So the
 * mutation requires a returned row and throws when it does not get one.
 */
import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2, Play, Square, TimerOff } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import {
  openTimeEntryKey,
  useOpenJobTimeEntry,
  type OpenTimeEntry,
} from "@/hooks/useOpenJobTimeEntry";
import { useAuth } from "@/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { reportDbError } from "@/lib/db-errors";
import { cn } from "@/lib/utils";

/** `HH:MM:SS` since `startedAt`, re-rendered once a second. */
function useElapsed(startedAt: string | null | undefined): string {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!startedAt) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [startedAt]);
  if (!startedAt) return "0:00:00";
  const started = new Date(startedAt).getTime();
  if (!Number.isFinite(started)) return "0:00:00";
  // A phone clock that is behind the server's would otherwise render "-1:59:58".
  const secs = Math.max(0, Math.floor((now - started) / 1000));
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function useClockMutations() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const invalidate = () => queryClient.invalidateQueries({ queryKey: openTimeEntryKey(user?.id) });

  const clockIn = useMutation({
    mutationFn: async (jobId: string): Promise<OpenTimeEntry> => {
      if (!user?.id) throw new Error("You're signed out. Sign in again to clock in.");
      // company_id is filled by the table's own default/trigger (tenantize());
      // duration_minutes is GENERATED and is never sent.
      const { data, error } = await supabase
        .from("job_time_entries")
        .insert({ job_id: jobId, agent_id: user.id })
        .select("id, job_id, started_at")
        .maybeSingle();
      if (error) throw error;
      // insert().select() returning no row means the row was not written.
      if (!data) throw new Error("The clock-in wasn't saved. Please try again.");
      return data as OpenTimeEntry;
    },
    onSuccess: () => {
      toast.success("Clocked in");
      void invalidate();
    },
    onError: (error: unknown) => {
      const code = (error as { code?: string } | null)?.code;
      if (code === "23505") {
        // The database caught what the UI missed: this tech already has an
        // entry open. Re-read so the button flips to Clock Out.
        toast.error("You're already clocked in", {
          description: "Clock out of the job you're on before starting another.",
        });
        void invalidate();
        return;
      }
      toast.error("Couldn't clock in", {
        description: reportDbError("job clock-in", error, {
          fallback: "Your time wasn't started. Please try again.",
        }),
      });
    },
  });

  const clockOut = useMutation({
    mutationFn: async (entryId: string): Promise<{ duration_minutes: number | null }> => {
      if (!user?.id) throw new Error("You're signed out. Sign in again to clock out.");
      const { data, error } = await supabase
        .from("job_time_entries")
        .update({ ended_at: new Date().toISOString() })
        .eq("id", entryId)
        .eq("agent_id", user.id)
        // Only close an entry that is still open — a retry after a flaky
        // response must not overwrite an ended_at that already landed.
        .is("ended_at", null)
        .select("id, duration_minutes");
      if (error) throw error;
      // THE important branch. `data === []` with no error is what an RLS
      // refusal looks like, and it is also what a second tap looks like.
      // Either way this call did NOT close an entry, so it must not report
      // success and clear the tech's running timer.
      if (!data || data.length === 0) {
        throw new Error(
          "Your hours weren't saved — the clock is still running. Check your signal and try again.",
        );
      }
      return data[0] as { duration_minutes: number | null };
    },
    onSuccess: (row) => {
      const mins = row.duration_minutes;
      toast.success(
        mins === null || mins === undefined
          ? "Clocked out"
          : `Clocked out — ${Math.floor(mins / 60)}h ${mins % 60}m logged`,
      );
      void invalidate();
    },
    onError: (error: unknown) => {
      toast.error("Couldn't clock out", {
        description: reportDbError("job clock-out", error, {
          fallback: "Your hours weren't saved — the clock is still running. Please try again.",
        }),
      });
      // Re-read rather than guess: the entry may or may not still be open.
      void invalidate();
    },
  });

  return { clockIn, clockOut };
}

/**
 * The per-job control. Renders one of four states:
 *   - Clock In (nothing running)
 *   - Clock Out + live elapsed (this job is running)
 *   - disabled, "clocked in on another job" (another job is running)
 *   - disabled, "time clock unavailable" (the open-entry read failed)
 */
export function JobClockButton({
  jobId,
  className,
}: {
  jobId: string;
  className?: string;
}) {
  const { data: openEntry, isLoading, isError, refetch } = useOpenJobTimeEntry();
  const { clockIn, clockOut } = useClockMutations();
  const isThisJob = !!openEntry && openEntry.job_id === jobId;
  const elapsed = useElapsed(isThisJob ? openEntry!.started_at : null);
  const busy = clockIn.isPending || clockOut.isPending;

  if (isLoading) {
    return (
      <Button size="sm" variant="outline" disabled className={cn("h-9 gap-2", className)}>
        <Loader2 className="h-4 w-4 animate-spin" /> Time clock
      </Button>
    );
  }

  // A failed read is NOT "not clocked in". Say so instead of offering a button
  // that would either double-open an entry or 23505 in the tech's face.
  if (isError) {
    return (
      <Button
        size="sm"
        variant="outline"
        onClick={() => void refetch()}
        className={cn("h-9 gap-2 text-muted-foreground", className)}
      >
        <TimerOff className="h-4 w-4" /> Time clock unavailable — retry
      </Button>
    );
  }

  if (isThisJob) {
    return (
      <Button
        size="sm"
        variant="destructive"
        disabled={busy}
        onClick={() => clockOut.mutate(openEntry!.id)}
        className={cn("h-9 gap-2 tabular-nums", className)}
      >
        {clockOut.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Square className="h-4 w-4" />}
        Clock Out · {elapsed}
      </Button>
    );
  }

  if (openEntry) {
    return (
      <Button
        size="sm"
        variant="outline"
        disabled
        title="You're clocked in on another job. Clock out there first."
        className={cn("h-9 gap-2 text-muted-foreground", className)}
      >
        <TimerOff className="h-4 w-4" /> Clocked in on another job
      </Button>
    );
  }

  return (
    <Button
      size="sm"
      variant="outline"
      disabled={busy}
      onClick={() => clockIn.mutate(jobId)}
      className={cn("h-9 gap-2", className)}
    >
      {clockIn.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
      Clock In
    </Button>
  );
}

/**
 * The always-visible reminder that a clock is running, for the top of the
 * tech's route screen. Without it a tech who scrolls past the job — or opens
 * the app the next morning — has no way to notice they never clocked out.
 */
export function ActiveJobClockBanner({
  jobLabelFor,
  className,
}: {
  /** Optional: turn a job id into something a person recognises. */
  jobLabelFor?: (jobId: string) => string | null | undefined;
  className?: string;
}) {
  const { data: openEntry } = useOpenJobTimeEntry();
  const { clockOut } = useClockMutations();
  const elapsed = useElapsed(openEntry?.started_at ?? null);
  if (!openEntry) return null;
  const label = jobLabelFor?.(openEntry.job_id) || "a job";
  return (
    <div
      className={cn(
        "mb-4 rounded-xl border border-[hsl(38,92%,50%)]/40 bg-[hsl(38,92%,50%)]/10 p-3 flex items-center gap-3",
        className,
      )}
    >
      <div className="flex-1 min-w-0">
        <p className="text-xs font-bold uppercase tracking-wider text-[hsl(38,92%,35%)]">
          Clocked in
        </p>
        <p className="text-sm font-semibold text-foreground truncate">{label}</p>
        <p className="text-lg font-bold text-foreground tabular-nums">{elapsed}</p>
      </div>
      <Button
        size="sm"
        variant="destructive"
        disabled={clockOut.isPending}
        onClick={() => clockOut.mutate(openEntry.id)}
        className="h-9 gap-2 shrink-0"
      >
        {clockOut.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Square className="h-4 w-4" />}
        Clock Out
      </Button>
    </div>
  );
}
