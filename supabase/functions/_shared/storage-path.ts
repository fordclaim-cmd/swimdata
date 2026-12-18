/**
 * Tenant-scoped storage path parser and validator for edge functions.
 *
 * Service-role clients bypass storage RLS. Any edge function that signs or
 * downloads a storage object named in a database row or request MUST validate
 * the path with `parseTenantStoragePath` before calling `storage.from(...)`.
 *
 * Rejects:
 *   - missing / non-string paths or company IDs
 *   - ASCII control chars, null bytes, backslashes, query strings, fragments
 *   - URL schemes (http://, https://, data:, etc.)
 *   - path traversal (".", "..", or percent-encoded %2e / %2f / %5c / %00)
 *   - empty path segments (leading/trailing slash or "//")
 *   - buckets outside `allowedBuckets`
 *   - object keys not starting with `${companyId}/`
 */

export interface ParsedTenantStoragePath {
  bucket: string;
  /** Object key inside `bucket`, guaranteed to start with `${companyId}/`. */
  path: string;
}

export interface ParseTenantStoragePathOptions {
  /**
   * Optional bucket to assume when the stored path omits the `<bucket>/`
   * prefix (e.g. `customer_reports.file_path` stores `<company_id>/<rest>`).
   * Ignored unless also listed in `allowedBuckets`.
   */
  defaultBucket?: string;
}

function hasControlOrUnsafeChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
    const ch = value[i];
    if (ch === "\\" || ch === "?" || ch === "#") return true;
  }
  return false;
}
const ENCODED_TRAVERSAL = /%(?:2e|2f|5c|00)/i;
const SCHEME_PREFIX = /^[a-z][a-z0-9+.-]*:/i;

function isSafeCompanyId(companyId: string): boolean {
  if (!companyId || companyId.length > 128) return false;
  if (hasControlOrUnsafeChar(companyId) || ENCODED_TRAVERSAL.test(companyId)) return false;
  if (companyId.includes("/") || companyId === "." || companyId === "..") return false;
  return true;
}

export function parseTenantStoragePath(
  rawPath: string | null | undefined,
  companyId: string | null | undefined,
  allowedBuckets: readonly string[],
  opts?: ParseTenantStoragePathOptions,
): ParsedTenantStoragePath | null {
  if (typeof rawPath !== "string" || typeof companyId !== "string") return null;
  if (!rawPath || !isSafeCompanyId(companyId)) return null;
  if (!Array.isArray(allowedBuckets) || allowedBuckets.length === 0) return null;

  if (hasControlOrUnsafeChar(rawPath) || ENCODED_TRAVERSAL.test(rawPath)) return null;
  if (SCHEME_PREFIX.test(rawPath)) return null;

  const segments = rawPath.split("/");
  if (segments.length < 2) return null;
  for (const seg of segments) {
    if (!seg || seg === "." || seg === "..") return null;
  }

  const allowed = new Set(allowedBuckets);
  let bucket: string;
  let objectSegments: string[];

  if (allowed.has(segments[0])) {
    bucket = segments[0];
    objectSegments = segments.slice(1);
  } else if (
    opts?.defaultBucket &&
    allowed.has(opts.defaultBucket) &&
    segments[0] === companyId
  ) {
    bucket = opts.defaultBucket;
    objectSegments = segments;
  } else {
    return null;
  }

  // Must contain `${companyId}` followed by at least one object segment.
  if (objectSegments.length < 2) return null;
  if (objectSegments[0] !== companyId) return null;

  return {
    bucket,
    path: objectSegments.join("/"),
  };
}
