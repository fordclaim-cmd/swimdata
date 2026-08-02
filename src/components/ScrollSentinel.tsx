import { Loader2 } from "lucide-react";

export function ScrollSentinel({
  sentinelRef,
  hasMore,
  visibleCount,
  totalCount,
}: {
  sentinelRef: (el: Element | null) => void;
  hasMore: boolean;
  visibleCount: number;
  totalCount: number;
}) {
  if (!hasMore) return null;
  return (
    <div ref={sentinelRef} className="flex items-center justify-center py-4 gap-2">
      <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
      <span className="text-xs text-muted-foreground">
        Showing {visibleCount} of {totalCount}
      </span>
    </div>
  );
}
