import * as Sentry from "@sentry/react";

const DSN = import.meta.env.VITE_SENTRY_DSN as string | undefined;

/** Query and hash parameters that are live credentials in an auth link. */
const SECRET_URL_PARAMS = ["token_hash", "token", "code", "access_token", "refresh_token", "provider_token"];

/**
 * Replaces the value of any credential-bearing parameter or path-segment bearer
 * token in a URL, relative or absolute. Sentry's navigation breadcrumbs record
 * path + query + hash, and sendDefaultPii: false does not scrub them, so an
 * email confirmation, password reset, client portal, visit report, or autopay
 * short link would otherwise put a usable bearer token in the error reporter.
 */
export function scrubSecretUrl(url: string): string {
  return url
    .replace(
      new RegExp(`([?#&](?:${SECRET_URL_PARAMS.join("|")})=)[^&#]*`, "g"),
      "$1[redacted]",
    )
    .replace(
      /(\/(?:portal|r\/visit|go)\/)([^/?#]+)/g,
      "$1[redacted]",
    );
}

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
    beforeBreadcrumb(breadcrumb) {
      const data = breadcrumb.data;
      if (data) {
        for (const key of ["from", "to", "url"]) {
          if (typeof data[key] === "string") data[key] = scrubSecretUrl(data[key]);
        }
      }
      return breadcrumb;
    },
    beforeSend(event) {
      if (event.request?.url) event.request.url = scrubSecretUrl(event.request.url);
      return event;
    },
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