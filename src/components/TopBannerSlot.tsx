import { useLayoutEffect, useRef, type ReactNode } from "react";

/**
 * Wraps whatever sits above <main> in the app shell (the trial banner today)
 * and publishes its height as the CSS variable --top-banner-h on <html>.
 * MobileHeader is position: fixed at that offset, so a banner pushes the
 * header down instead of covering its title and back button.
 */
export default function TopBannerSlot({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const root = document.documentElement;
    const publish = () => root.style.setProperty("--top-banner-h", `${el.offsetHeight}px`);
    publish();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(publish) : null;
    observer?.observe(el);
    return () => {
      observer?.disconnect();
      root.style.removeProperty("--top-banner-h");
    };
  }, []);

  // The trial banner is app chrome, not part of a printed page.
  return <div ref={ref} className="print:hidden">{children}</div>;
}
