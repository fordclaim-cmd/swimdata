import { useRef, useState, useCallback, type ReactNode } from "react";
import { Loader2, ArrowDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { hapticLight } from "@/lib/haptics";

interface Props {
  onRefresh: () => Promise<unknown> | void;
  children: ReactNode;
  className?: string;
  /** Distance in px the user must pull before release triggers a refresh. */
  threshold?: number;
}

/**
 * Lightweight touch-only pull-to-refresh wrapper for mobile lists.
 * Only engages when the page is scrolled to the very top so it doesn't fight
 * normal scrolling. Does nothing on desktop / non-touch pointers.
 */
export default function PullToRefresh({ onRefresh, children, className, threshold = 70 }: Props) {
  const startY = useRef<number | null>(null);
  const [pull, setPull] = useState(0);
  const [refreshing, setRefreshing] = useState(false);

  const atTop = () =>
    (window.scrollY || document.documentElement.scrollTop || 0) <= 0;

  const onTouchStart = useCallback((e: React.TouchEvent) => {
    if (refreshing) return;
    if (!atTop()) { startY.current = null; return; }
    startY.current = e.touches[0].clientY;
  }, [refreshing]);

  const onTouchMove = useCallback((e: React.TouchEvent) => {
    if (startY.current == null || refreshing) return;
    const dy = e.touches[0].clientY - startY.current;
    if (dy <= 0) { setPull(0); return; }
    // Damped drag
    setPull(Math.min(threshold * 1.4, dy * 0.5));
  }, [refreshing, threshold]);

  const onTouchEnd = useCallback(async () => {
    if (startY.current == null) return;
    startY.current = null;
    if (pull >= threshold && !refreshing) {
      hapticLight();
      setRefreshing(true);
      try { await onRefresh(); } finally {
        setRefreshing(false);
        setPull(0);
      }
    } else {
      setPull(0);
    }
  }, [pull, threshold, refreshing, onRefresh]);

  const active = refreshing || pull > 8;
  const progress = Math.min(1, pull / threshold);

  return (
    <div
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
      onTouchCancel={onTouchEnd}
      className={cn("relative", className)}
    >
      <div
        aria-hidden={!active}
        className={cn(
          "pointer-events-none absolute inset-x-0 top-0 flex items-center justify-center transition-opacity",
          active ? "opacity-100" : "opacity-0"
        )}
        style={{ height: refreshing ? threshold : pull, transition: refreshing ? "height 150ms ease-out" : undefined }}
      >
        {refreshing ? (
          <Loader2 className="h-5 w-5 animate-spin text-primary" />
        ) : (
          <ArrowDown
            className="h-5 w-5 text-muted-foreground transition-transform"
            style={{ transform: `rotate(${progress >= 1 ? 180 : 0}deg)`, opacity: 0.4 + progress * 0.6 }}
          />
        )}
      </div>
      <div
        style={{
          // Avoid a persistent transform: any transform creates a containing block
          // for position:fixed children (e.g. dnd-kit DragOverlay) and offsets them.
          transform: refreshing || pull > 0 ? `translateY(${refreshing ? threshold : pull}px)` : undefined,
          transition: startY.current == null ? "transform 200ms ease-out" : undefined,
        }}
      >
        {children}
      </div>
    </div>
  );
}