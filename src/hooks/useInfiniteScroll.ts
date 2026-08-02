import { useState, useEffect, useCallback, useRef } from "react";

const PAGE_SIZE = 20;

export function useInfiniteScroll<T>(items: T[], pageSize = PAGE_SIZE) {
  const [visibleCount, setVisibleCount] = useState(pageSize);
  const nodesRef = useRef<Set<Element>>(new Set());
  const observerRef = useRef<IntersectionObserver | null>(null);

  // Reset when items change (filter/sort)
  useEffect(() => {
    setVisibleCount(pageSize);
  }, [items.length, pageSize]);

  const visibleItems = items.slice(0, visibleCount);
  const hasMore = visibleCount < items.length;

  const loadMore = useCallback(() => {
    setVisibleCount((prev) => Math.min(prev + pageSize, items.length));
  }, [items.length, pageSize]);

  // IntersectionObserver for auto-loading — supports multiple sentinel nodes
  // (e.g. separate mobile + desktop breakpoints).
  useEffect(() => {
    if (!hasMore) {
      observerRef.current?.disconnect();
      observerRef.current = null;
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) loadMore();
      },
      { rootMargin: "200px" }
    );
    observerRef.current = observer;
    nodesRef.current.forEach((n) => observer.observe(n));
    return () => {
      observer.disconnect();
      observerRef.current = null;
    };
  }, [hasMore, loadMore]);

  const sentinelRef = useCallback((el: Element | null) => {
    // React calls with null on unmount for the previous node; we can't tell
    // which node is being removed, so re-sync by pruning detached nodes.
    if (el) {
      if (!nodesRef.current.has(el)) {
        nodesRef.current.add(el);
        observerRef.current?.observe(el);
      }
    } else {
      // Prune any nodes no longer in the document.
      const stale: Element[] = [];
      nodesRef.current.forEach((n) => {
        if (!n.isConnected) stale.push(n);
      });
      stale.forEach((n) => {
        nodesRef.current.delete(n);
        observerRef.current?.unobserve(n);
      });
    }
  }, []);

  return { visibleItems, hasMore, loadMore, sentinelRef, totalCount: items.length };
}
