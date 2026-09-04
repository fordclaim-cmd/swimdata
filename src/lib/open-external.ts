import { isNative } from "@/lib/native";

/**
 * Open an http(s) URL outside the app's own router. On the web that is a new
 * tab. Inside the native shell a new tab would replace the whole app, so it
 * opens SFSafariViewController instead and the user swipes back into the app.
 *
 * Callers pass URLs they already trust; DB-sourced URLs go through
 * safeOpenExternal in safe-href.ts, which delegates here after validating.
 * If the sheet fails to open, the URL falls back to window.open.
 */
export function openExternal(url: string): void {
  if (isNative()) {
    import("@capacitor/browser")
      .then(({ Browser }) => Browser.open({ url }))
      .catch(() => {
        // The in-app Safari sheet could not open (plugin missing, odd URL).
        // Capacitor routes a _blank window.open to the system browser, so the
        // link still opens and the app is not replaced.
        window.open(url, "_blank", "noopener,noreferrer");
      });
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}
