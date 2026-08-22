import * as Sentry from "@sentry/react";

const DSN = import.meta.env.VITE_SENTRY_DSN as string | undefined;

/**
 * Initialises Sentry when a DSN is configured. Without VITE_SENTRY_DSN this is
 * a no-op, so local dev and preview builds stay silent.
 */
export function initErrorReporting() {
  if (!DSN) return;
  Sentry.init({
    dsn: DSN,
    environment: import.meta.env.MODE,
    release: (import.meta.env.VITE_RELEASE as string | undefined) ?? undefined,
    tracesSampleRate: 0,
    sendDefaultPii: false,
  });
}

export function isErrorReportingEnabled() {
  return Boolean(DSN);
}

/** Reports an error to Sentry (when configured) and always logs it locally. */
export function reportError(error: unknown, context?: Record<string, unknown>) {
  console.error("[error]", error, context ?? {});
  if (!DSN) return;
  Sentry.captureException(error, context ? { extra: context } : undefined);
}

/**
 * True only for genuine dynamic-import / chunk-load failures, i.e. the app
 * really could not download a lazy route (offline, stale deploy).
 */
export function isChunkLoadError(error: unknown): boolean {
  const err = error as { name?: string; message?: string } | null;
  const message = `${err?.name ?? ""} ${err?.message ?? ""}`.toLowerCase();
  return (
    message.includes("failed to fetch dynamically imported module") ||
    message.includes("error loading dynamically imported module") ||
    message.includes("importing a module script failed") ||
    message.includes("chunkloaderror") ||
    message.includes("dynamically imported module")
  );
}