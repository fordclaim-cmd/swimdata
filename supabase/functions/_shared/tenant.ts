/**
 * Tenant resolution for edge functions.
 *
 * WHY THIS EXISTS
 * ---------------
 * Almost every edge function builds its Supabase client with
 * SUPABASE_SERVICE_ROLE_KEY. The service role BYPASSES Row Level Security, so
 * the RESTRICTIVE `tenant_fence` policy (company_id = auth_company_id()) that
 * protects every tenant table does not apply to those clients. A function that
 * verifies "the caller is an admin" and then runs `.from("x").select()` gets
 * rows for EVERY company on the platform, not just the caller's.
 *
 * The fix is not to drop the service role — a lot of this work legitimately
 * needs it (auth.admin.*, writes across tables the caller cannot see). The fix
 * is to make the tenant boundary explicit in the function: resolve the caller's
 * company_id from an authoritative source, then filter every query by it.
 *
 * Usage:
 *
 *   import { requireTenant, TenantAuthError, corsHeaders } from "../_shared/tenant.ts";
 *
 *   Deno.serve(async (req) => {
 *     if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
 *     try {
 *       const caller = await requireTenant(req, { roles: ["owner", "dispatcher"] });
 *       const { data } = await caller.supabase
 *         .from("profiles")
 *         .select("id, full_name")
 *         .eq("company_id", caller.companyId);   // <- the boundary, every time
 *       // ...
 *     } catch (err) {
 *       if (err instanceof TenantAuthError) {
 *         return new Response(JSON.stringify({ error: err.message }), {
 *           status: err.status,
 *           headers: { ...corsHeaders, "Content-Type": "application/json" },
 *         });
 *       }
 *       // ...
 *     }
 *   });
 *
 * NOT for webhook receivers (Stripe / OpenPhone) or public magic-link
 * endpoints. Those have no caller JWT — their tenant comes from the payload or
 * from a signed token, and they must keep resolving it that way.
 */
import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.112.4";

/**
 * Shared CORS headers. `_shared` did not previously export any, so this is the
 * one definition new call sites should import.
 *
 * The allow-list is the SUPERSET of the two shapes already in the tree (16
 * functions use the short list, 12 add the x-supabase-client-* headers).
 * Widening the ALLOWED REQUEST headers can never break a client, but existing
 * functions should keep their own local `corsHeaders` const rather than being
 * switched over — response shapes and headers are load-bearing for the
 * frontend and are out of scope for a tenant-scoping change.
 */
export const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

/** Role vocabulary of `public.profiles.role` (enum `public.company_role`). */
export type CompanyRole = "owner" | "dispatcher" | "office" | "tech" | "read_only";

/** Role vocabulary exposed by the `public.user_roles` compat view. */
export type LegacyRole = "admin" | "manager" | "office" | "agent" | "reporter";

/**
 * The `public.user_roles` compat view is defined as this exact mapping over
 * `profiles.role`, so we can derive the legacy name locally instead of making a
 * second round trip.
 */
const LEGACY_BY_ROLE: Record<CompanyRole, LegacyRole> = {
  owner: "admin",
  dispatcher: "manager",
  office: "office",
  tech: "agent",
  read_only: "reporter",
};

const ROLE_BY_LEGACY: Record<LegacyRole, CompanyRole> = {
  admin: "owner",
  manager: "dispatcher",
  office: "office",
  agent: "tech",
  reporter: "read_only",
};

/** Roles that may administer the tenant. Matches the existing admin+manager checks. */
const ADMIN_ROLES: ReadonlySet<CompanyRole> = new Set<CompanyRole>(["owner", "dispatcher"]);

export interface TenantCaller {
  userId: string;
  companyId: string;
  role: CompanyRole;
  legacyRole: LegacyRole;
  /** owner or dispatcher — i.e. the legacy "admin" or "manager". */
  isAdmin: boolean;
  /**
   * SERVICE ROLE client. RLS is OFF for this client, including the
   * `tenant_fence` policy. Every query you run through it MUST carry
   * `.eq("company_id", caller.companyId)` (or go through assertRowInTenant)
   * or it will read and write across tenants.
   */
  supabase: SupabaseClient;
}

/**
 * Auth failure with an HTTP status attached so call sites can map it to a
 * response without string-matching the message.
 *
 * 401 = we could not establish who the caller is.
 * 403 = we know who they are, and they may not do this.
 * 404 = the target row is not in the caller's tenant (see assertRowInTenant —
 *       deliberately indistinguishable from "does not exist").
 */
export class TenantAuthError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "TenantAuthError";
    this.status = status;
  }
}

/** Accept either vocabulary at call sites; normalise to `company_role`. */
function normalizeRole(role: string): CompanyRole | null {
  const key = role.trim().toLowerCase();
  if (key in LEGACY_BY_ROLE) return key as CompanyRole;
  if (key in ROLE_BY_LEGACY) return ROLE_BY_LEGACY[key as LegacyRole];
  return null;
}

function requiredEnv(name: string): string {
  const value = Deno.env.get(name);
  if (!value) {
    // Misconfiguration, not the caller's fault — but still fail closed.
    throw new TenantAuthError(500, `${name} is not configured`);
  }
  return value;
}

/** Anon/publishable key, whichever this project's secrets use. */
function anonKey(): string {
  const value = Deno.env.get("SUPABASE_ANON_KEY") ?? Deno.env.get("SUPABASE_PUBLISHABLE_KEY");
  if (!value) {
    throw new TenantAuthError(500, "SUPABASE_ANON_KEY is not configured");
  }
  return value;
}

/**
 * Validate the bearer token and return the auth user id.
 *
 * Primary path is `auth.getClaims(token)` on a user-scoped anon client, which
 * is the pattern already used across this codebase and works with asymmetric
 * signing keys. If that comes back empty we fall back to `auth.getUser(token)`,
 * which verifies the same token against GoTrue — a second authoritative check,
 * never a looser one. If neither yields a subject we throw.
 */
async function verifyCaller(req: Request): Promise<string> {
  const authHeader = req.headers.get("Authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    throw new TenantAuthError(401, "Unauthorized");
  }

  const token = authHeader.slice("Bearer ".length).trim();
  if (!token) throw new TenantAuthError(401, "Unauthorized");

  const userClient = createClient(requiredEnv("SUPABASE_URL"), anonKey(), {
    auth: { persistSession: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });

  try {
    const { data, error } = await userClient.auth.getClaims(token);
    const sub = data?.claims?.sub;
    if (!error && typeof sub === "string" && sub) return sub;
    if (error) console.error("getClaims failed", error);
  } catch (err) {
    console.error("getClaims threw", err);
  }

  const { data: userData, error: userError } = await userClient.auth.getUser(token);
  if (userError || !userData?.user?.id) {
    throw new TenantAuthError(401, "Unauthorized");
  }
  return userData.user.id;
}

/**
 * Validate the caller's JWT, resolve their tenant, and hand back a service-role
 * client plus the company_id you must filter by.
 *
 * The tenant is read from `public.profiles`, NOT from the JWT and NOT from the
 * request body. The JWT does carry app_metadata.company_id (stamped by
 * custom_access_token_hook), but a claim is a cached copy: it goes stale when a
 * user is moved, and a body field is simply attacker-controlled. profiles is
 * the row RLS itself is defined against, so it is the only authoritative
 * answer.
 *
 * Fails closed: any missing profile, null company_id, or unmet role
 * requirement throws instead of returning a partially-populated caller.
 *
 * @param opts.roles Allowed roles. Accepts either vocabulary
 *   ("owner"/"dispatcher"/... or "admin"/"manager"/...); they are interchangeable.
 *   Omit to allow any authenticated member of a tenant.
 */
export async function requireTenant(
  req: Request,
  opts?: { roles?: string[] },
): Promise<TenantCaller> {
  const userId = await verifyCaller(req);

  const supabase = createClient(
    requiredEnv("SUPABASE_URL"),
    requiredEnv("SUPABASE_SERVICE_ROLE_KEY"),
    { auth: { persistSession: false } },
  );

  // profiles.id IS the auth user id (profiles.user_id is a mirrored compat
  // column). Keyed on the primary key so this cannot match another tenant's row.
  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("company_id, role")
    .eq("id", userId)
    .maybeSingle();

  if (profileError) {
    console.error("tenant lookup failed", profileError);
    throw new TenantAuthError(403, "Forbidden");
  }
  if (!profile?.company_id) {
    // No profile, or a profile with no tenant: there is no safe scope to run
    // in, so refuse rather than fall back to "all rows".
    throw new TenantAuthError(403, "Forbidden");
  }

  const role = normalizeRole(String(profile.role ?? ""));
  if (!role) {
    console.error("unrecognised profile role", profile.role);
    throw new TenantAuthError(403, "Forbidden");
  }

  if (opts?.roles?.length) {
    // Unrecognised entries normalise to null and simply never match, so a typo
    // in a call site's list denies rather than admits.
    const allowed = new Set(
      opts.roles.map(normalizeRole).filter((r): r is CompanyRole => r !== null),
    );
    if (!allowed.has(role)) {
      throw new TenantAuthError(403, "Forbidden");
    }
  }

  return {
    userId,
    companyId: profile.company_id as string,
    role,
    legacyRole: LEGACY_BY_ROLE[role],
    isAdmin: ADMIN_ROLES.has(role),
    supabase,
  };
}

/**
 * Assert that a row belongs to the caller's tenant before acting on it.
 *
 * Use this on any id that arrived in a request body or query string before you
 * update, delete, or read it with the service-role client. Without it, an
 * otherwise correct role check still lets a real admin of company A pass
 * company B's invoice id and have the service role act on it.
 *
 * A row in another tenant and a row that does not exist both raise the SAME
 * 404, on purpose: distinguishing them turns this into an existence oracle that
 * confirms which ids are live on the platform.
 *
 * `table` is a PostgREST resource name, not SQL — pass a literal, never
 * user input.
 *
 * @param opts.idColumn Key column to match on. Defaults to "id".
 */
export async function assertRowInTenant(
  c: TenantCaller,
  table: string,
  id: string,
  opts?: { idColumn?: string },
): Promise<void> {
  if (!id) throw new TenantAuthError(404, "Not found");

  const { data, error } = await c.supabase
    .from(table)
    .select("company_id")
    .eq(opts?.idColumn ?? "id", id)
    .eq("company_id", c.companyId)
    .maybeSingle();

  if (error) {
    console.error(`tenant check failed for ${table}`, error);
    throw new TenantAuthError(404, "Not found");
  }
  if (!data) throw new TenantAuthError(404, "Not found");
}
