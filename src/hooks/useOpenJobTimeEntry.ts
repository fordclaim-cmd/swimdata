/**
 * "Does this tech have a clock running right now, and on which job?"
 *
 * Extracted out of src/components/JobClockControl.tsx so that file exports
 * components only: two surfaces now share this read — the tech's route screen
 * (JobClockControl) and the job page's Labor card (src/pages/JobDetail.tsx) —
 * and a shared hook living beside components breaks Fast Refresh, which is
 * exactly what react-refresh/only-export-components was reporting.
 *
 * Sharing the QUERY KEY is the point. Clocking in from one surface has to make
 * the other stop offering "Clock In"; two independently-named keys would let
 * the two screens disagree about whether the tech is on the clock.
 */
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";

export interface OpenTimeEntry {
  id: string;
  job_id: string;
  started_at: string;
}

/** Query key for "which entry does this tech have open, if any". */
export const openTimeEntryKey = (userId: string | undefined) =>
  ["job-time-entry", "open", userId ?? "anon"] as const;

/**
 * The tech's single open entry across every job, or null.
 *
 * Scoped to `agent_id = auth uid` on purpose: `job_time_entries` SELECT is
 * tenant-wide (the office needs to total everyone's hours), so without this
 * filter a tech would see a colleague's running clock as their own.
 */
export function useOpenJobTimeEntry() {
  const { user } = useAuth();
  return useQuery({
    queryKey: openTimeEntryKey(user?.id),
    enabled: !!user?.id,
    // A running clock is time-sensitive; don't serve a stale "not clocked in".
    staleTime: 0,
    queryFn: async (): Promise<OpenTimeEntry | null> => {
      const { data, error } = await supabase
        .from("job_time_entries")
        .select("id, job_id, started_at")
        .eq("agent_id", user!.id)
        .is("ended_at", null)
        .order("started_at", { ascending: false })
        .limit(1);
      // Never swallow this. An empty array here would read as "not clocked in"
      // and offer a Clock In that the unique index is going to reject.
      if (error) throw error;
      return (data?.[0] as OpenTimeEntry | undefined) ?? null;
    },
  });
}
