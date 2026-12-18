import { useEffect } from "react";
import { App as CapacitorApp } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import { Network } from "@capacitor/network";
import { useAuth } from "@/hooks/useAuth";
import {
  prefetchCurrentWeekDashboard,
  prefetchCurrentWeekRoutes,
  prefetchTodayDashboard,
  prefetchTodayRoute,
} from "@/lib/week-route-prefetch";

/**
 * Downloads the whole current week of routes + stops into the offline cache
 * as soon as the app opens, on resume from background, and whenever the
 * connection comes back — so techs can work in airplane mode.
 */
/** Guard so only the first mount per app session forces a fresh download;
 *  any later remount respects the 1-min (today) and 10-min (week) intervals. */
let forcedOnce = false;

export function useWeekRoutePrewarm() {
  const { user, isAdmin, isManager } = useAuth();

  useEffect(() => {
    if (!user?.id) return;
    let disposed = false;
    // TODAY first (small, fast, what everyone opens the app for), then the
    // rest of the week in the background.
    const run = (force = false) => {
      if (disposed) return;
      void (async () => {
        await Promise.all([
          prefetchTodayRoute(user.id, { force }),
          isAdmin || isManager ? prefetchTodayDashboard(user.id, { force }) : Promise.resolve(),
        ]);
        if (disposed) return;
        void prefetchCurrentWeekRoutes(user.id, { force });
        if (isAdmin || isManager) void prefetchCurrentWeekDashboard(user.id, { force });
      })();
    };

    run(!forcedOnce);
    forcedOnce = true;

    const handles: Array<{ remove: () => void }> = [];
    if (Capacitor.isNativePlatform()) {
      CapacitorApp.addListener("appStateChange", ({ isActive }) => { if (isActive) run(); })
        .then((h) => handles.push(h));
      Network.addListener("networkStatusChange", (s) => { if (s.connected) run(true); })
        .then((h) => handles.push(h));
    } else {
      const onOnline = () => run(true);
      const onFocus = () => run();
      window.addEventListener("online", onOnline);
      window.addEventListener("focus", onFocus);
      handles.push({ remove: () => { window.removeEventListener("online", onOnline); window.removeEventListener("focus", onFocus); } });
    }

    return () => {
      disposed = true;
      handles.forEach((h) => h.remove());
    };
  }, [user?.id, isAdmin, isManager]);
}
