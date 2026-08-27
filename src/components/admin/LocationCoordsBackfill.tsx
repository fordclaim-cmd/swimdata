import { useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Loader2, MapPin, Play, Pause } from "lucide-react";
import { useToast } from "@/hooks/use-toast";

type BatchResult = {
  updated: number;
  skipped: number;
  failed: number;
  remainingBefore: number | null;
  remainingAfter: number;
  errors: { id: string; error: string }[];
};

const BATCH_SIZE = 25;

export default function LocationCoordsBackfill() {
  const { toast } = useToast();
  const [running, setRunning] = useState(false);
  const [stopRequested, setStopRequested] = useState(false);
  const [remaining, setRemaining] = useState<number | null>(null);
  const [totals, setTotals] = useState({ updated: 0, skipped: 0, failed: 0 });
  const [lastErrors, setLastErrors] = useState<{ id: string; error: string }[]>([]);
  const stopRef = useRef(false);
  useEffect(() => { stopRef.current = stopRequested; }, [stopRequested]);

  async function refreshRemaining() {
    const { count, error: locationsError } = await supabase
      .from("locations")
      .select("id", { count: "exact", head: true })
      .or("lat.is.null,lng.is.null")
      .eq("active", true);
    if (locationsError) console.error("Couldn't read locations", locationsError);
    setRemaining(count ?? 0);
  }
  useEffect(() => { refreshRemaining(); }, []);

  async function runOnce(): Promise<BatchResult | null> {
    const { data, error } = await supabase.functions.invoke("backfill-location-coords", {
      body: { batchSize: BATCH_SIZE },
    });
    if (error) {
      toast({ title: "Backfill error", description: error.message, variant: "destructive" });
      return null;
    }
    return data as BatchResult;
  }

  async function start() {
    setRunning(true);
    setStopRequested(false);
    stopRef.current = false;
    setTotals({ updated: 0, skipped: 0, failed: 0 });
    setLastErrors([]);
    let latest = remaining ?? 1;
    while (!stopRef.current && latest > 0) {
      const r = await runOnce();
      if (!r) break;
      setTotals((t) => ({
        updated: t.updated + r.updated,
        skipped: t.skipped + r.skipped,
        failed: t.failed + r.failed,
      }));
      setLastErrors(r.errors || []);
      setRemaining(r.remainingAfter);
      latest = r.remainingAfter;
      if (r.updated === 0 && r.skipped === 0 && r.failed === 0) break;
      // gentle pacing to respect Google rate limits
      await new Promise((res) => setTimeout(res, 250));
    }
    setRunning(false);
    setStopRequested(false);
    toast({
      title: stopRef.current || latest !== 0 ? "Backfill paused" : "Backfill complete",
      description: `Updated ${totals.updated} locations.`,
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <MapPin className="h-4 w-4" strokeWidth={2.5} />
          Backfill Location GPS Coordinates
        </CardTitle>
        <CardDescription>
          Geocodes any active pool location with a saved address but no lat/lng.
          Required for GPS-verified check-ins.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex items-center gap-2">
          <Badge variant={remaining === 0 ? "default" : "secondary"}>
            {remaining === null ? "…" : `${remaining} remaining`}
          </Badge>
          {(totals.updated || totals.failed || totals.skipped) > 0 && (
            <>
              <Badge variant="outline">Updated {totals.updated}</Badge>
              {totals.skipped > 0 && <Badge variant="outline">Skipped {totals.skipped}</Badge>}
              {totals.failed > 0 && <Badge variant="destructive">Failed {totals.failed}</Badge>}
            </>
          )}
        </div>
        <div className="flex items-center gap-2">
          {!running ? (
            <Button onClick={start} disabled={remaining === 0}>
              <Play className="h-4 w-4 mr-1.5" strokeWidth={2.5} />
              Start backfill
            </Button>
          ) : (
            <Button variant="outline" onClick={() => setStopRequested(true)}>
              <Pause className="h-4 w-4 mr-1.5" strokeWidth={2.5} />
              Pause
            </Button>
          )}
          {running && (
            <span className="text-xs text-muted-foreground flex items-center gap-1.5">
              <Loader2 className="h-3 w-3 animate-spin" /> Geocoding batches of {BATCH_SIZE}…
            </span>
          )}
        </div>
        {lastErrors.length > 0 && (
          <div className="text-xs text-muted-foreground">
            <p className="font-medium mb-1">Recent errors:</p>
            <ul className="space-y-0.5">
              {lastErrors.map((e) => (
                <li key={e.id} className="font-mono text-[11px] truncate">
                  {e.id.slice(0, 8)}… — {e.error}
                </li>
              ))}
            </ul>
          </div>
        )}
      </CardContent>
    </Card>
  );
}