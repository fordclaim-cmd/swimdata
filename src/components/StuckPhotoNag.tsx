import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useOfflineSync } from "@/hooks/useOfflineSync";
import { drainPhotoOutbox } from "@/lib/photo-outbox";
import { Button } from "@/components/ui/button";
import { AlertTriangle, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { STUCK_PHOTO_NAG_EVENT } from "@/lib/stuck-photo-nag";

/**
 * Prompt for photos still sitting in the upload queue on this device.
 *
 * It never opens on its own — a flashing modal in the middle of a visit is
 * disruptive. Tapping the stuck-photo alert banner opens this prompt, and it
 * stays put until the tech retries, reviews the pending list, or closes it.
 */
export default function StuckPhotoNag() {
  const { oldestStuckAt, stuckPhotos } = useOfflineSync();
  const navigate = useNavigate();
  const [retrying, setRetrying] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener(STUCK_PHOTO_NAG_EVENT, onOpen);
    return () => window.removeEventListener(STUCK_PHOTO_NAG_EVENT, onOpen);
  }, []);

  // Nothing left to nag about — close it out.
  useEffect(() => {
    if (stuckPhotos === 0) setOpen(false);
  }, [stuckPhotos]);

  if (!open || stuckPhotos === 0) return null;

  const elapsedMin = Math.max(
    1,
    Math.round((Date.now() - (oldestStuckAt || Date.now())) / 60_000),
  );
  const ageText =
    elapsedMin >= 60
      ? `about ${Math.round(elapsedMin / 60)} hour${Math.round(elapsedMin / 60) === 1 ? "" : "s"}`
      : `${elapsedMin} minute${elapsedMin === 1 ? "" : "s"}`;

  const retry = async () => {
    setRetrying(true);
    try {
      await drainPhotoOutbox();
      toast.success("Retrying uploads…");
      setOpen(false);
    } finally {
      setRetrying(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      data-state="open"
      className="fixed inset-0 z-[100] bg-background/95 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <div className="w-full max-w-sm rounded-2xl border border-destructive/40 bg-card p-4 space-y-2 shadow-lg">
        <div className="flex items-center gap-2 text-destructive">
          <AlertTriangle className="h-5 w-5 shrink-0" strokeWidth={2.5} />
          <h2 className="text-base font-bold text-destructive">
            {stuckPhotos} photo{stuckPhotos === 1 ? "" : "s"} not uploaded yet
          </h2>
          <button
            type="button"
            aria-label="Dismiss"
            onClick={() => setOpen(false)}
            className="ml-auto rounded-md p-1 text-muted-foreground hover:text-foreground hover:bg-muted"
          >
            <X className="h-4 w-4" strokeWidth={2.5} />
          </button>
        </div>
        <p className="text-sm text-muted-foreground">
          {stuckPhotos === 1 ? "A photo has" : "Photos have"} been waiting on this device for{" "}
          {ageText}. {stuckPhotos === 1 ? "It won't" : "They won't"} show up on the pool until the
          upload finishes. Connect to a decent signal and retry.
        </p>
        <div className="flex flex-col gap-2 pt-1">
          <Button onClick={retry} disabled={retrying}>
            {retrying && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
            Retry now
          </Button>
          <Button
            variant="outline"
            onClick={() => {
              setOpen(false);
              navigate("/photos/pending");
            }}
          >
            Review pending photos
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
            Not now
          </Button>
        </div>
      </div>
    </div>
  );
}
