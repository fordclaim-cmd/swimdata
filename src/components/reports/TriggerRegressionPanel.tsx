import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { CheckCircle2, XCircle, ShieldCheck, Loader2 } from "lucide-react";
import { toast } from "sonner";

type TestResult = { test: string; status: "pass" | "fail"; error?: string; audit_entries?: number };
type Report = { ok: boolean; passed: number; failed: number; ran_at: string; results: TestResult[] };

export default function TriggerRegressionPanel() {
  const [running, setRunning] = useState(false);
  const [report, setReport] = useState<Report | null>(null);

  const run = async () => {
    setRunning(true);
    try {
      const { data, error } = await supabase.rpc("run_route_trigger_regression_tests" as never);
      if (error) throw error;
      const result = data as unknown as Report;
      setReport(result);
      if (result.ok) toast.success(`All ${result.passed} safety checks passed`);
      else toast.error("Route safety checks failed — see details below");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not run safety checks");
    } finally {
      setRunning(false);
    }
  };

  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between gap-3 space-y-0">
        <div className="space-y-1">
          <CardTitle className="text-base flex items-center gap-2">
            <ShieldCheck className="h-4 w-4" strokeWidth={2.5} />
            Route &amp; Monthly safety checks
          </CardTitle>
          <CardDescription>
            Runs a throwaway pool through assignment, unassignment, archiving and admin overrides to confirm route history
            is never deleted and Monthly / Non-Monthly stays correct. All test data is rolled back automatically.
          </CardDescription>
        </div>
        <Button size="sm" onClick={run} disabled={running}>
          {running ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : null}
          Run checks
        </Button>
      </CardHeader>
      {report && (
        <CardContent className="space-y-2">
          <div className="flex items-center gap-2">
            <Badge variant={report.ok ? "secondary" : "destructive"}>
              {report.passed} passed · {report.failed} failed
            </Badge>
            <span className="text-xs text-muted-foreground">
              {new Date(report.ran_at).toLocaleString()}
            </span>
          </div>
          <ul className="space-y-1">
            {report.results.map((r, i) => (
              <li key={i} className="flex items-start gap-2 text-sm">
                {r.status === "pass" ? (
                  <CheckCircle2 className="h-4 w-4 mt-0.5 shrink-0 text-emerald-600" strokeWidth={2.5} />
                ) : (
                  <XCircle className="h-4 w-4 mt-0.5 shrink-0 text-destructive" strokeWidth={2.5} />
                )}
                <span>
                  {r.test}
                  {r.error ? <span className="text-destructive"> — {r.error}</span> : null}
                </span>
              </li>
            ))}
          </ul>
        </CardContent>
      )}
    </Card>
  );
}
