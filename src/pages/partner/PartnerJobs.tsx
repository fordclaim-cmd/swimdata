import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { usePartner } from "@/hooks/usePartner";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { parseDateOnly } from "@/lib/date-only";

interface Job {
  id: string;
  job_number: number;
  title: string;
  status: string;
  scheduled_date: string | null;
  estimated_cost: number | null;
  actual_cost: number | null;
  created_at: string;
}

const statusColor: Record<string, string> = {
  pending: "bg-muted text-muted-foreground",
  scheduled: "bg-blue-500/15 text-blue-700 dark:text-blue-300",
  in_progress: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  completed: "bg-green-500/15 text-green-700 dark:text-green-300",
  cancelled: "bg-red-500/15 text-red-700 dark:text-red-300",
  on_hold: "bg-muted text-muted-foreground",
};

export default function PartnerJobs() {
  const { company } = usePartner();
  const [jobs, setJobs] = useState<Job[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!company) return;
    let cancelled = false;
    (async () => {
      const { data } = await supabase
        .from("jobs")
        .select("id, job_number, title, status, scheduled_date, estimated_cost, actual_cost, created_at")
        .eq("partner_company_id", company.id)
        .order("created_at", { ascending: false });
      if (!cancelled) {
        setJobs((data as Job[]) || []);
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [company]);

  return (
    <div className="space-y-4">
      <h2 className="text-2xl font-bold">Jobs</h2>
      {loading ? (
        <p className="text-muted-foreground">Loading…</p>
      ) : jobs.length === 0 ? (
        <Card className="p-8 text-center text-muted-foreground">No referred jobs yet.</Card>
      ) : (
        <div className="space-y-2">
          {jobs.map((j) => (
            <Card key={j.id} className="p-4 flex items-center justify-between gap-4">
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <span>#{j.job_number}</span>
                  {j.scheduled_date && (
                    <span>• {parseDateOnly(j.scheduled_date).toLocaleDateString()}</span>
                  )}
                </div>
                <p className="font-medium truncate">{j.title}</p>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                {(j.actual_cost ?? j.estimated_cost) != null && (
                  <span className="text-sm font-medium">
                    ${Number(j.actual_cost ?? j.estimated_cost).toFixed(2)}
                  </span>
                )}
                <Badge className={statusColor[j.status] || ""} variant="secondary">
                  {j.status.replace("_", " ")}
                </Badge>
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
