import { useOfflineSync } from "@/hooks/useOfflineSync";
import { WifiOff, RefreshCw, AlertTriangle, ChevronRight } from "lucide-react";
import { useNavigate } from "react-router-dom";
import StuckPhotoNag from "@/components/StuckPhotoNag";
import { openStuckPhotoNag } from "@/lib/stuck-photo-nag";

/**
 * Top/bottom upload status indicator. Hidden when online with empty queue.
 * - Stuck photos: full-width red alert bar (above MobileTabBar on mobile so it
 *   never collides with MobileHeader; normal flow on desktop). Tapping opens
 *   StuckPhotoNag to retry or review pending photos.
 * - Offline: amber bar respecting --top-banner-h
 * - Online with pending queue: blue "Syncing N..." bar respecting --top-banner-h
 */
export default function OfflineBanner() {
  const { isOnline, queueLength, pendingPhotos, stuckPhotos } = useOfflineSync();
  const navigate = useNavigate();

  const showStuck = stuckPhotos > 0;

  if (showStuck) {
    return (
      <>
        <button
          type="button"
          role="alert"
          onClick={openStuckPhotoNag}
          className="print:hidden fixed z-[45] left-0 right-0 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] md:bottom-auto md:static md:z-auto shrink-0 flex items-center gap-3 bg-destructive text-destructive-foreground px-4 py-3 pr-20 md:pr-4 text-left shadow-[0_-2px_12px_-2px_rgb(0_0_0/0.25)] active:bg-destructive/90 transition-colors"
        >
          <span className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/15">
            <AlertTriangle className="h-5 w-5 animate-pulse" strokeWidth={2.5} />
          </span>
          <span className="flex-1 min-w-0">
            <span className="block text-sm font-bold leading-tight">
              {stuckPhotos} photo{stuckPhotos === 1 ? "" : "s"} still not uploaded
            </span>
            <span className="block text-xs font-medium text-destructive-foreground/85 leading-tight mt-0.5">
              They won't show on the pool until they finish — tap to fix
            </span>
          </span>
          <ChevronRight className="h-5 w-5 shrink-0 opacity-80" strokeWidth={2.5} />
        </button>
        <StuckPhotoNag />
      </>
    );
  }

  if (isOnline && queueLength === 0) {
    return <StuckPhotoNag />;
  }

  return (
    <>
      <div
        role="status"
        aria-live="polite"
        onClick={() => {
          if (pendingPhotos > 0) navigate("/photos/pending");
        }}
        className={
          "print:hidden fixed left-2 z-[55] md:left-0 md:right-0 md:rounded-none flex items-center justify-center gap-1.5 rounded-full px-2.5 py-1 md:px-3 md:py-1.5 text-[11px] md:text-xs font-semibold shadow-sm " +
          (pendingPhotos > 0 ? "cursor-pointer " : "") +
          (isOnline
            ? "bg-[hsl(210,80%,45%)] text-white"
            : "bg-[hsl(38,92%,50%)] text-white")
        }
        // Sits below any banner published as --top-banner-h without colliding
        // with the MobileHeader title or back button (compact pill at top-left
        // on mobile, full-width bar on desktop).
        style={{ top: "calc(env(safe-area-inset-top, 0px) + var(--top-banner-h, 0px) + 4px)" }}
      >
        {isOnline ? (
          <>
            <RefreshCw className="h-3.5 w-3.5 animate-spin" strokeWidth={2.5} />
            <span>
              Syncing {queueLength} pending change{queueLength === 1 ? "" : "s"}…
            </span>
          </>
        ) : (
          <>
            <WifiOff className="h-3.5 w-3.5" strokeWidth={2.5} />
            <span>
              {queueLength > 0
                ? `Offline — ${queueLength} saved${pendingPhotos > 0 ? ` (${pendingPhotos} photo${pendingPhotos === 1 ? "" : "s"})` : ""}`
                : "Offline — changes will sync when reconnected"}
            </span>
          </>
        )}
      </div>
      <StuckPhotoNag />
    </>
  );
}
