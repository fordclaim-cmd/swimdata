import { useOfflineSync } from "@/hooks/useOfflineSync";
import { WifiOff, RefreshCw } from "lucide-react";
import { useNavigate } from "react-router-dom";

/**
 * Top-of-app status pill. Hidden when online with empty queue.
 * - Offline: amber pill
 * - Online with pending queue: blue "Syncing N..." pill
 */
export default function OfflineBanner() {
  const { isOnline, queueLength, pendingPhotos } = useOfflineSync();
  const navigate = useNavigate();

  if (isOnline && queueLength === 0) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      onClick={() => { if (pendingPhotos > 0) navigate("/photos/pending"); }}
      className={
        "print:hidden fixed left-0 right-0 z-50 flex items-center justify-center gap-2 px-3 py-1.5 text-xs font-semibold shadow-sm " +
        (pendingPhotos > 0 ? "cursor-pointer " : "") +
        (isOnline
          ? "bg-[hsl(210,80%,45%)] text-white"
          : "bg-[hsl(38,92%,50%)] text-white")
      }
      // Sits over the top of the page header (the original intent), below any
      // banner that TopBannerSlot publishes as --top-banner-h.
      style={{ top: "calc(env(safe-area-inset-top, 0px) + var(--top-banner-h, 0px))" }}
    >
      {isOnline ? (
        <>
          <RefreshCw className="h-3.5 w-3.5 animate-spin" strokeWidth={2.5} />
          <span>Syncing {queueLength} pending change{queueLength === 1 ? "" : "s"}…</span>
        </>
      ) : (
        <>
          <WifiOff className="h-3.5 w-3.5" strokeWidth={2.5} />
          <span>
            {queueLength > 0
              ? `Offline — ${queueLength} change${queueLength === 1 ? "" : "s"}${pendingPhotos > 0 ? ` (incl. ${pendingPhotos} photo${pendingPhotos === 1 ? "" : "s"})` : ""} saved on this device, will sync`
              : "Offline — new changes can't be saved until you reconnect"}
          </span>
        </>
      )}
    </div>
  );
}