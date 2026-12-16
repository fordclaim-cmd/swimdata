import { useEffect, useState } from "react";
import { Loader2, RefreshCw, AlertTriangle, Clock, Trash2 } from "lucide-react";
import { toast } from "sonner";
import {
  listQueuedPhotosForScope,
  subscribePhotoOutbox,
  retryPhotoOp,
  discardPhotoOp,
  drainPhotoOutbox,
  type QueuedPhotoItem,
} from "@/lib/photo-outbox";
import {
  subscribeUploadConditions,
  pauseLabel,
  type UploadConditions,
} from "@/lib/upload-conditions";
import {
  isNativeQueueAvailable,
  subscribeNativeQueue,
  retryNativeQueueItem,
  discardNativeQueueItem,
  flushNativeQueue,
} from "@/lib/native-photo-queue";

interface Props {
  visitId?: string | null;
  workOrderId?: string | null;
  requestId?: string | null;
  jobId?: string | null;
  locationId?: string | null;
  /** Show every queued photo across the app (used on /photos). */
  showAll?: boolean;
  className?: string;
}

function stateLabel(item: QueuedPhotoItem): { text: string; tone: string } {
  switch (item.state) {
    case "uploading":
      return {
        text: item.progress ? `Uploading ${Math.round(item.progress)}%` : "Uploading",
        tone: "text-primary",
      };
    case "retrying": {
      const mins = Math.max(1, Math.round(((item.nextAttemptAt ?? 0) - Date.now()) / 60_000));
      return { text: `Retrying in ${mins}m`, tone: "text-amber-600" };
    }
    case "attention":
      return { text: "Needs a retry", tone: "text-destructive" };
    default:
      return { text: "Waiting to upload", tone: "text-amber-600" };
  }
}

/**
 * Per-photo upload state for one stop. Each queued photo displays its own
 * status (uploading / waiting / retrying / needs attention) with Retry and
 * Remove controls so techs can see exactly what is still on their device.
 */
export function QueuedPhotoStrip({
  visitId,
  workOrderId,
  requestId,
  jobId,
  locationId,
  showAll,
  className,
}: Props) {
  const [items, setItems] = useState<QueuedPhotoItem[]>([]);
  const [conditions, setConditions] = useState<UploadConditions | null>(null);

  useEffect(() => subscribeUploadConditions(setConditions), []);

  useEffect(() => {
    let cancelled = false;
    let urls: string[] = [];

    const load = async () => {
      const next = await listQueuedPhotosForScope({
        visitId,
        workOrderId,
        requestId,
        jobId,
        locationId,
        all: showAll,
      });
      if (cancelled) {
        next.forEach((i) => {
          if (i.source === "web" && i.previewUrl) URL.revokeObjectURL(i.previewUrl);
        });
        return;
      }
      urls.forEach((u) => URL.revokeObjectURL(u));
      urls = next
        .filter((i) => i.source === "web" && i.previewUrl)
        .map((i) => i.previewUrl!);
      setItems(next);
    };

    void load();
    const timer = setInterval(() => {
      void load();
    }, 5000);
    const unsubWeb = subscribePhotoOutbox(() => {
      void load();
    });
    const unsubNative = isNativeQueueAvailable()
      ? subscribeNativeQueue(() => {
          void load();
        })
      : undefined;

    return () => {
      cancelled = true;
      clearInterval(timer);
      unsubWeb();
      unsubNative?.();
      urls.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [visitId, workOrderId, requestId, jobId, locationId, showAll]);

  if (items.length === 0) return null;

  const retry = async (item: QueuedPhotoItem) => {
    if (item.source === "native") await retryNativeQueueItem(item.id);
    else await retryPhotoOp(item.id);
    toast.info("Trying that photo again…");
    if (item.source === "native") void flushNativeQueue();
    else void drainPhotoOutbox();
  };

  const discard = async (item: QueuedPhotoItem) => {
    if (!window.confirm("Delete this photo without uploading it?")) return;
    if (item.source === "native") await discardNativeQueueItem(item.id);
    else await discardPhotoOp(item.id);
    toast.success("Photo removed from the queue");
  };

  const heading = showAll
    ? `${items.length} photo${items.length === 1 ? "" : "s"} saved on this device · waiting to upload`
    : `${items.length} photo${items.length === 1 ? "" : "s"} saved on this device · uploading`;
  const pauseText = conditions && !conditions.allowed ? pauseLabel(conditions.reason) : "";

  return (
    <div className={className}>
      <p className="text-xs font-semibold text-amber-700 dark:text-amber-400 mb-1">
        {heading}
      </p>
      {pauseText && (
        <p className="text-[11px] text-muted-foreground mb-2">{pauseText}</p>
      )}
      <div className="grid grid-cols-3 gap-2">
        {items.map((item) => {
          const { text, tone } = stateLabel(item);
          return (
            <div
              key={item.id}
              className="rounded-lg overflow-hidden border border-amber-300 bg-amber-50/60 dark:bg-amber-950/20 dark:border-amber-700/60"
            >
              <div className="relative h-20 bg-muted">
                {item.previewUrl ? (
                  <img src={item.previewUrl} alt="" className="w-full h-full object-cover" />
                ) : null}
                <div className="absolute inset-0 flex items-center justify-center bg-black/25">
                  {item.state === "uploading" ? (
                    <Loader2 className="h-5 w-5 text-white animate-spin" strokeWidth={2.5} />
                  ) : item.state === "attention" ? (
                    <AlertTriangle className="h-5 w-5 text-white" strokeWidth={2.5} />
                  ) : (
                    <Clock className="h-5 w-5 text-white" strokeWidth={2.5} />
                  )}
                </div>
              </div>
              <div className="p-1.5 space-y-1">
                <p className={`text-[10px] font-semibold leading-tight ${tone}`}>{text}</p>
                {item.state !== "uploading" && (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => void retry(item)}
                      className="flex-1 inline-flex items-center justify-center gap-1 rounded bg-primary/10 text-primary text-[10px] font-semibold py-1"
                    >
                      <RefreshCw className="h-3 w-3" strokeWidth={2.5} /> Retry
                    </button>
                    <button
                      type="button"
                      onClick={() => void discard(item)}
                      aria-label="Remove photo"
                      className="rounded bg-destructive/10 text-destructive p-1"
                    >
                      <Trash2 className="h-3 w-3" strokeWidth={2.5} />
                    </button>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export default QueuedPhotoStrip;
