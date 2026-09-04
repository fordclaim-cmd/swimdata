import { openExternal } from "@/lib/open-external";

/**
 * Scheme-safe URL helpers for anything that originates from a DB field
 * (company.website, resource.external_url, receipt_url, mailto links...).
 * React 18 does NOT block javascript: URLs in href/window.open — audit M5.
 */

const SAFE_WINDOW_OPEN_HOSTS = new Set([
  "buy.stripe.com",
  "checkout.stripe.com",
  "js.stripe.com",
  "invoice.stripe.com",
]);

/** True when a URL is safe to hand to window.open / <a target="_blank">. */
export function isSafeExternalUrl(raw: unknown): boolean {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2048) return false;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:") return false;
    // eslint-disable-next-line no-restricted-globals
    if (u.origin === globalThis.location?.origin) return true;
    return (
      u.hostname.endsWith(".stripe.com") ||
      u.hostname.endsWith(".google.com") ||
      u.hostname.endsWith(".cloudflarestream.com") ||
      u.hostname.endsWith(".supabase.co") ||
      u.hostname === "maps.google.com"
    );
  } catch {
    return false;
  }
}

/** Sanitized href for anchors built from DB fields. Returns undefined if unsafe. */
export function safeHref(raw: unknown): string | undefined {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2048) return;
  const trimmed = raw.trim();
  try {
    const u = new URL(trimmed);
    if (u.protocol === "http:" || u.protocol === "https:") return u.toString();
    if (u.protocol === "mailto:" || u.protocol === "tel:") return trimmed;
    return; // javascript:, data:, vbscript:, unknown schemes — reject
  } catch {
    return;
  }
}

/** mailto: built from a possibly-dirty email field (?-injection guard). */
export function safeMailto(emailRaw: unknown, subject?: string): string | undefined {
  if (typeof emailRaw !== "string") return;
  const email = emailRaw.trim();
  // strict-enough: local@domain.tld, no spaces/quotes/?
  if (!/^[^\s"'?<>@,;:]+@[^\s."'?<>@,;:]+\.[A-Za-z]{2,}$/.test(email)) return;
  const q = subject ? `?subject=${encodeURIComponent(subject)}` : "";
  return `mailto:${email}${q}`;
}

/** Gate for window.open on DB-sourced URLs. Returns false (and does nothing) when unsafe. */
export function safeOpenExternal(url: unknown): boolean {
  if (!isSafeExternalUrl(url)) return false;
  openExternal(url as string);
  return true;
}
