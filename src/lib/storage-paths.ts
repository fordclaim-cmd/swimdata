/**
 * Tenant-scoped object storage paths.
 *
 * Every object in the nine app buckets lives under its owning company:
 *
 *     <bucket>/<company_id>/<...rest>
 *
 * The first path segment IS the tenant, and storage RLS keys on it
 * (migration 20260823120000). A path built without the prefix is rejected by
 * the storage fence rather than silently landing in a shared namespace, which
 * is how `company-branding/logos/logo-<ts>.png` used to let any tenant read or
 * overwrite another tenant's logo.
 *
 * Call sites must never hand-build these strings — always go through
 * `tenantPath()` so the prefix cannot be forgotten.
 */

/** Buckets covered by the storage tenant fence. Mirrors public.storage_tenant_buckets(). */
export const TENANT_BUCKETS = [
  "location-photos",
  "guide-media",
  "customer-reports",
  "quote-images",
  "task-attachments",
  "training-pdfs",
  "company-branding",
  // Folded into the fence by 20260831160014 when their un-scoped legacy
  // policies were dropped. Both buckets are empty and nothing writes them
  // today; if inspections are ever built, they inherit the same layout.
  "inspection-photos",
  "inspection-pdfs",
] as const;

export type TenantBucket = (typeof TENANT_BUCKETS)[number];

export class MissingTenantError extends Error {
  constructor(bucket: string) {
    super(
      `Cannot build a storage path for "${bucket}" without a company id. ` +
        `The user's session is missing app_metadata.company_id — they may not be fully provisioned.`,
    );
    this.name = "MissingTenantError";
  }
}

/** Strip leading/trailing slashes and collapse doubles so segments join cleanly. */
function clean(segment: string): string {
  return String(segment).replace(/^\/+|\/+$/g, "").replace(/\/{2,}/g, "/");
}

/**
 * Build a tenant-scoped object path.
 *
 *   tenantPath(companyId, "location-photos", locationId, `${photoId}.jpg`)
 *     -> "<company_id>/<locationId>/<photoId>.jpg"
 *
 * The bucket name is passed for error reporting only — it is NOT part of the
 * returned path, because `supabase.storage.from(bucket)` already scopes it.
 */
export function tenantPath(
  companyId: string | null | undefined,
  bucket: TenantBucket,
  ...segments: Array<string | number>
): string {
  if (!companyId) throw new MissingTenantError(bucket);
  const tail = segments.map((s) => clean(String(s))).filter(Boolean);
  return [clean(companyId), ...tail].join("/");
}

/**
 * True when a stored path already carries a tenant prefix.
 * Used to read legacy rows written before this layout existed.
 */
export function hasTenantPrefix(path: string, companyId: string | null | undefined): boolean {
  if (!companyId || !path) return false;
  return clean(path).startsWith(clean(companyId) + "/");
}

/**
 * Read-side helper. Stored `file_path` values are the full object path, so they
 * normally need no adjustment. This upgrades a legacy un-prefixed path so old
 * rows keep resolving after the layout change.
 */
export function resolveStoredPath(path: string, companyId: string | null | undefined): string {
  if (!path) return path;
  if (!companyId) return path;
  return hasTenantPrefix(path, companyId) ? clean(path) : tenantPathRaw(companyId, path);
}

function tenantPathRaw(companyId: string, rest: string): string {
  return [clean(companyId), clean(rest)].filter(Boolean).join("/");
}
