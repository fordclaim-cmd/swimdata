import { useOfflineSync } from "@/hooks/useOfflineSync";
import { WifiOff, RefreshCw } from "lucide-react";

/**
 * Top-of-app status pill. Hidden when online with empty queue.
 * - Offline: amber pill
 * - Online with pending queue: blue "Syncing N..." pill
 */
export default function OfflineBanner() {
  const { isOnline, queueLength } = useOfflineSync();

  if (isOnline && queueLength === 0) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className={
        "fixed left-0 right-0 z-50 flex items-center justify-center gap-2 px-3 py-1.5 text-xs font-semibold shadow-sm " +
        (isOnline
          ? "bg-[hsl(210,80%,45%)] text-white"
          : "bg-[hsl(38,92%,50%)] text-white")
      }
      style={{ top: "env(safe-area-inset-top, 0px)" }}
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
            Offline{queueLength > 0 ? ` — ${queueLength} pending` : ""} · your work is saved
          </span>
        </>
      )}
    </div>
  );
}