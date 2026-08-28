import { useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Loader2, Images, Play, Pause } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { compressImage } from "@/lib/image-compress";
import { getSignedUrl } from "@/lib/storage-utils";

const BATCH_SIZE = 20;

/**
 * Backfills the CompanyCam-style derivative ladder (d320 + d1200) for photos
 * uploaded before the pipeline existed. Reads the original through a signed
 * URL, bakes both derivatives client-side, uploads them, and flags the row
 * derivatives_ready. Safe to re-run: rows already flagged are skipped.
 */
export default function PhotoDerivativesBackfill() {
  const { toast } = useToast();
  const [running, setRunning] = useState(false);
  const [stopRequested, setStopRequested] = useState(false);
  const [remaining, setRemaining] = useState<number | null>(null);
  const [done, setDone] = useState(0);
  const [failed, setFailed] = useState(0);
  const stopRef = useRef(false);
  // Rows that failed this session; retried on next page load, never persisted.
  const skipRef = useRef<Set<string>>(new Set());
  useEffect(() => { stopRef.current = stopRequested; }, [stopRequested]);

  async function refreshRemaining() {
    const { count, error: locationPhotosError } = await supabase
      .from("location_photos")
      .select("id", { count: "exact", head: true })
      .eq("derivatives_ready", false)
      .eq("media_type", "photo")
      .is("deleted_at", null);
    if (locationPhotosError) console.error("Couldn't read location_photos", locationPhotosError);
    setRemaining(count ?? 0);
  }

  useEffect(() => { refreshRemaining(); }, []);

  async function processBatch(): Promise<number> {
    const { data: rows, error } = await supabase
      .from("location_photos")
      .select("id, photo_url")
      .eq("derivatives_ready", false)
      .eq("media_type", "photo")
      .is("deleted_at", null)
      .order("created_at", { ascending: true })
      .limit(BATCH_SIZE);
    if (error || !rows) return 0;
    const pending = rows.filter((r) => !skipRef.current.has(r.id));
    if (pending.length === 0) return 0;

    let okCount = 0;
    for (const row of pending) {
      if (stopRef.current) break;
      try {
        // photo_url is "location-photos/<folder>/<id>.jpg"
        const stripped = row.photo_url.replace(/^location-photos\//, "");
        const folder = stripped.split("/")[0];
        const photoId = stripped.split("/").pop()?.replace(/\.[^.]+$/, "");
        if (!folder || !photoId || folder === stripped) throw new Error("unrecognized path");

        const url = await getSignedUrl(row.photo_url, 600);
        if (!url) throw new Error("could not sign original");
        const res = await fetch(url);
        if (!res.ok) throw new Error(`fetch ${res.status}`);
        const original = await res.blob();

        const uploads = await Promise.all(
          [
            { folder: "d320", maxEdge: 320, quality: 0.6 },
            { folder: "d1200", maxEdge: 1200, quality: 0.72 },
          ].map(async (d) => {
            const blob = await compressImage(original, { maxEdge: d.maxEdge, quality: d.quality });
            const path = `${folder}/${d.folder}/${photoId}.jpg`;
            const { error: upErr } = await supabase.storage
              .from("location-photos")
              .upload(path, blob, { contentType: "image/jpeg", upsert: true });
            if (upErr) throw upErr;
          }),
        );
        void uploads;

        await supabase
          .from("location_photos")
          .update({ derivatives_ready: true })
          .eq("id", row.id)
          // Both selects that feed this loop already fence on deleted_at, so
          // this is unreachable today. Stating it here makes that a local fact
          // rather than a dependency on two queries 60 lines up staying fenced.
          .is("deleted_at", null);
        okCount++;
      } catch (e) {
        console.warn("[derivatives-backfill] failed:", row.id, e instanceof Error ? e.message : e);
        // Skip this row for the rest of the session, but do NOT write
        // derivatives_ready. Marking a failed row as ready is a lie the gallery
        // acts on: it then serves the pre-baked d320/d1200 objects directly,
        // which do not exist for this photo, so the image is permanently broken
        // AND permanently excluded from any future backfill attempt.
        skipRef.current.add(row.id);
        setFailed((f) => f + 1);
      }
    }
    return okCount;
  }

  async function start() {
    setRunning(true);
    setStopRequested(false);
    setDone(0);
    setFailed(0);
    try {
      let total = 0;
      while (!stopRef.current) {
        const n = await processBatch();
        total += n;
        setDone(total);
        await refreshRemaining();
        if (n === 0) break;
      }
      toast({
        title: stopRef.current ? "Backfill paused" : "Backfill complete",
        description: `${total} photos now have fast thumbnails.`,
      });
    } finally {
      setRunning(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-lg">
          <Images className="h-5 w-5" strokeWidth={2.5} />
          Fast thumbnails backfill
        </CardTitle>
        <CardDescription>
          Builds pre-baked 320px and 1200px copies of older photos so the gallery
          serves small static files instead of resizing on every view. Safe to run
          multiple times — already-processed photos are skipped.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap gap-2 text-sm">
          <Badge variant="outline">
            {remaining === null ? "…" : remaining.toLocaleString()} remaining
          </Badge>
          <Badge variant="secondary">{done} done</Badge>
          {failed > 0 && <Badge variant="destructive">{failed} failed</Badge>}
        </div>

        {!running ? (
          <Button onClick={start} disabled={remaining === 0} className="gap-2">
            <Play className="h-4 w-4" strokeWidth={2.5} />
            {remaining === 0 ? "All photos processed" : "Start backfill"}
          </Button>
        ) : (
          <Button variant="outline" onClick={() => setStopRequested(true)} className="gap-2">
            <Loader2 className="h-4 w-4 animate-spin" />
            Running… click to pause after current batch
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
