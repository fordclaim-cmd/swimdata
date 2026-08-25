import * as React from "react";

const MOBILE_BREAKPOINT = 768;

export function useIsMobile() {
  // Measured during the first render, not in an effect afterwards. Starting at
  // `undefined` and coercing with `!!` meant every one of the 25+ callers
  // reported "desktop" for the first paint and then corrected a frame later --
  // so a phone rendered the desktop branch, threw it away, and mounted the
  // mobile one. Anything that fetches on mount did it twice.
  const [isMobile, setIsMobile] = React.useState<boolean>(
    () => typeof window !== "undefined" && window.innerWidth < MOBILE_BREAKPOINT,
  );

  React.useEffect(() => {
    const mql = window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`);
    const onChange = () => {
      setIsMobile(window.innerWidth < MOBILE_BREAKPOINT);
    };
    mql.addEventListener("change", onChange);
    // Re-read on mount: the viewport can change between the first render and
    // the effect running (rotation, a restored window).
    onChange();
    return () => mql.removeEventListener("change", onChange);
  }, []);

  return isMobile;
}
