import { useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Loader2, ImageDown, Play, Pause } from "lucide-react";
import { useToast } from "@/hooks/use-toast";

type BatchResult = {
  processed: number;
  skipped: number;
  failed: number;
  remainingBefore: number | null;
  remainingAfter: number;
  bytesBefore: number;
  bytesAfter: number;
  savedBytes: number;
  errors: { id: string; error: string }[];
};

const BATCH_SIZE = 25;

function fmtBytes(b: number) {
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  if (b < 1024 * 1024 * 1024) return `${(b / 1024 / 1024).toFixed(1)} MB`;
  return `${(b / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export default function PhotoCompressionBackfill() {
  const { toast } = useToast();
  const [running, setRunning] = useState(false);
  const [stopRequested, setStopRequested] = useState(false);
  const [remaining, setRemaining] = useState<number | null>(null);
  const [totals, setTotals] = useState({ processed: 0, skipped: 0, failed: 0, saved: 0 });
  const [lastErrors, setLastErrors] = useState<{ id: string; error: string }[]>([]);
  const stopRequestedRef = useRef(false);
  useEffect(() => { stopRequestedRef.current = stopRequested; }, [stopRequested]);

  async function refreshRemaining() {
    const { count, error: locationPhotosError } = await supabase
      .from("location_photos")
      .select("id", { count: "exact", head: true })
      .is("compressed_at", null)
      .eq("media_type", "photo")
      // Must match the fence in supabase/functions/backfill-photo-compression,
      // which will not pick up a trashed photo. Counting rows the worker never
      // processes leaves a residue that never clears, so this readout would sit
      // at some non-zero number forever and the backfill would look stuck.
      // PhotoDerivativesBackfill already fences its equivalent count this way.
      .is("deleted_at", null);
    if (locationPhotosError) console.error("Couldn't read location_photos", locationPhotosError);
    setRemaining(count ?? 0);
  }

  useEffect(() => { refreshRemaining(); }, []);

  async function runOnce(): Promise<BatchResult | null> {
    const { data, error } = await supabase.functions.invoke("backfill-photo-compression", {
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
    setLastErrors([]);
    try {
      // Loop batches until done or user stops
      // (each batch = 25 photos, ~30s)
      let keepGoing = true;
      let latestRemaining: number | null = remaining;
      while (keepGoing) {
        const res = await runOnce();
        if (!res) break;
        setTotals((t) => ({
          processed: t.processed + res.processed,
          skipped: t.skipped + res.skipped,
          failed: t.failed + res.failed,
          saved: t.saved + res.savedBytes,
        }));
        setRemaining(res.remainingAfter);
        latestRemaining = res.remainingAfter;
        if (res.errors.length) setLastErrors(res.errors);
        if (res.remainingAfter === 0 || (res.processed === 0 && res.skipped === 0)) {
          keepGoing = false;
        }
        // Allow stop button to break the loop
        if (stopRequestedRef.current) keepGoing = false;
      }
      toast({
        title: stopRequestedRef.current || latestRemaining !== 0 ? "Backfill paused" : "Backfill complete",
        description: stopRequestedRef.current || latestRemaining !== 0
          ? "Run again any time to continue."
          : "All available photos have been processed.",
      });
    } finally {
      setRunning(false);
      refreshRemaining();
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-lg">
          <ImageDown className="h-5 w-5" strokeWidth={2.5} />
          Compress existing photos
        </CardTitle>
        <CardDescription>
          Resizes every original photo to max 1600px JPEG (q75) in place. Photo
          metadata (caption, tag, uploader, date, location) is preserved — only
          the file bytes change. Safe to run multiple times; already-processed
          photos are skipped.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap gap-2 text-sm">
          <Badge variant="outline">
            {remaining === null ? "…" : remaining.toLocaleString()} remaining
          </Badge>
          <Badge variant="secondary">{totals.processed} compressed</Badge>
          <Badge variant="secondary">{totals.skipped} skipped</Badge>
          {totals.failed > 0 && <Badge variant="destructive">{totals.failed} failed</Badge>}
          {totals.saved > 0 && <Badge variant="secondary">{fmtBytes(totals.saved)} saved</Badge>}
        </div>

        {!running ? (
          <Button onClick={start} disabled={remaining === 0} className="gap-2">
            <Play className="h-4 w-4" strokeWidth={2.5} />
            {remaining === 0 ? "All photos compressed" : "Start backfill"}
          </Button>
        ) : (
          <Button variant="outline" onClick={() => setStopRequested(true)} className="gap-2">
            <Loader2 className="h-4 w-4 animate-spin" />
            Running… click to pause after current batch
          </Button>
        )}

        {lastErrors.length > 0 && (
          <div className="text-xs text-destructive space-y-0.5 pt-2">
            <p className="font-medium">Recent errors:</p>
            {lastErrors.slice(0, 5).map((e) => (
              <p key={e.id}>• {e.id.slice(0, 8)}: {e.error}</p>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}