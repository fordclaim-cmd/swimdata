import { createContext, useContext, useEffect, useRef, useState, ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { User, Session } from "@supabase/supabase-js";

// The user_roles compat view maps company_role -> these names:
//   owner->admin, dispatcher->manager, office->office, tech->agent, read_only->reporter.
// "partner" and "hr" were removed with those product areas; the view can
// never return them, so the app must not branch on them either.
export type AppRole = "admin" | "manager" | "office" | "agent" | "reporter";

interface AuthContextType {
  user: User | null;
  session: Session | null;
  loading: boolean;
  isAdmin: boolean;
  isManager: boolean;
  isOffice: boolean;
  isReporter: boolean;
  role: AppRole | null;
  /** The signed-in user's tenant. Null until resolved, or if unprovisioned. */
  companyId: string | null;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  session: null,
  loading: true,
  isAdmin: false,
  isManager: false,
  isOffice: false,
  isReporter: false,
  role: null,
  companyId: null,
  signOut: async () => {},
});

const ROLE_CACHE_KEY = "fbp_role_";
const COMPANY_CACHE_KEY = "op_company_";

/**
 * The tenant id, preferred straight off the JWT.
 *
 * `custom_access_token_hook` stamps app_metadata.company_id at token issue, so
 * this is normally free and synchronous — the same value `auth_company_id()`
 * reads inside every RLS policy. It is only absent if the Auth hook is
 * disabled or the token predates provisioning, which is why `fetchCompanyId`
 * below falls back to the authoritative `profiles` row.
 */
function companyIdFromSession(user: User | null): string | null {
  const meta = user?.app_metadata as Record<string, unknown> | undefined;
  const id = meta?.company_id;
  return typeof id === "string" && id.length > 0 ? id : null;
}

function readCachedCompanyId(userId: string): string | null {
  try {
    return localStorage.getItem(COMPANY_CACHE_KEY + userId) || null;
  } catch {
    return null;
  }
}

async function fetchCompanyId(userId: string): Promise<string | null> {
  const { data, error } = await supabase
    .from("profiles")
    .select("company_id")
    .eq("id", userId)
    .maybeSingle();
  if (error) {
    const cached = readCachedCompanyId(userId);
    if (cached) return cached;
    throw error;
  }
  const id = (data?.company_id as string | null) ?? null;
  try {
    if (id) localStorage.setItem(COMPANY_CACHE_KEY + userId, id);
  } catch {
    /* ignore */
  }
  return id;
}

/**
 * Reads the persisted Supabase session straight out of localStorage.
 * Used so a slow/offline boot never bounces a signed-in user to /auth.
 */
function readStoredSession(): Session | null {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !/^sb-.*-auth-token$/.test(k)) continue;
      const raw = localStorage.getItem(k);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      const session = parsed?.currentSession ?? parsed;
      if (session?.user) return session as Session;
    }
  } catch {
    /* ignore */
  }
  return null;
}

function readCachedRole(userId: string): AppRole | null {
  try {
    return (localStorage.getItem(ROLE_CACHE_KEY + userId) as AppRole) || null;
  } catch {
    return null;
  }
}

async function fetchRole(userId: string): Promise<AppRole> {
  // Offline: trust the last known role so the app boots instantly with no signal.
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    const cached = readCachedRole(userId);
    if (cached) return cached;
  }
  // Never look up roles without a live sign-in. If the saved session has died
  // (e.g. a phone restored from a backup whose sign-in was already used), the
  // request goes out anonymously, comes back with zero rows, and would wrongly
  // resolve — and cache — an admin as "agent" (technician view).
  const { data: { session: live }, error: sessionError } = await supabase.auth.getSession();
  if (sessionError || !live || live.user.id !== userId) {
    // Show the last verified role meanwhile (never re-cached from here); the
    // SIGNED_IN listener re-checks as soon as a real session exists.
    const cached = readCachedRole(userId);
    if (cached) return cached;
    throw sessionError ?? new Error("No active session for role lookup");
  }
  const { data: roles, error } = await supabase
    .from("user_roles")
    .select("role")
    .eq("user_id", userId);

  if (error) {
    const cached = readCachedRole(userId);
    if (cached) return cached;
    throw error;
  }

  const resolve = (): AppRole => {
  if (roles && roles.length > 0) {
    // Priority: admin > manager > office > reporter > agent
    if (roles.some((r) => r.role === "admin")) return "admin";
    if (roles.some((r) => r.role === "manager")) return "manager";
    if (roles.some((r) => r.role === "office")) return "office";
    if (roles.some((r) => r.role === "reporter")) return "reporter";
  }
  return "agent";
  };
  const resolved = resolve();
  try { localStorage.setItem(ROLE_CACHE_KEY + userId, resolved); } catch {}
  return resolved;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const stored = readStoredSession();
  const [user, setUser] = useState<User | null>(stored?.user ?? null);
  const [session, setSession] = useState<Session | null>(stored);
  // If we already have a persisted session we can render immediately —
  // the real getSession() call below refreshes it in the background.
  const [sessionLoading, setSessionLoading] = useState(!stored);

  // The query cache outlives a sign-out, and signing in does not reload the
  // page. Most lists key their cache by what they show rather than by who is
  // looking, and stay fresh for minutes, so without a hand-over the next person
  // on a shared tablet or office PC -- possibly in another company -- is shown
  // the last person's cached lists with no refetch. The cache is cleared when
  // the auth event names a different person (or nobody), not only in signOut()
  // below, because ForcePasswordChange and a revoked refresh token sign out
  // without going through it. Search's user-scoped query keys stay as a second
  // fence.
  const queryClient = useQueryClient();
  const cacheOwnerId = useRef<string | null>(stored?.user?.id ?? null);

  // Role lives in React Query keyed by user id, so a role change picks up on
  // refetch/invalidation without needing to close the tab.
  const roleQuery = useQuery({
    queryKey: ["auth-role", user?.id],
    queryFn: () => fetchRole(user!.id),
    enabled: !!user?.id,
    // Let the authenticated shell and offline route caches render immediately.
    // The verified role is refreshed in the background when service permits.
    initialData: user?.id ? readCachedRole(user.id) ?? undefined : undefined,
    // Treat the cached role as instantly stale: it renders immediately, but a
    // verification fetch fires right away. Without this, a promoted user keeps
    // booting with their old (lower) role on every reload for 5 minutes.
    initialDataUpdatedAt: 0,
    staleTime: 5 * 60 * 1000,
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
    retry: 3,
    retryDelay: 1500,
  });

  const role: AppRole | null = user ? (roleQuery.data ?? null) : null;

  // Tenant id. The JWT claim is authoritative and free; the profiles query is a
  // fallback for tokens issued without the claim, and is skipped entirely when
  // the claim is present.
  const claimCompanyId = companyIdFromSession(user);
  const companyQuery = useQuery({
    queryKey: ["auth-company-id", user?.id],
    queryFn: () => fetchCompanyId(user!.id),
    enabled: !!user?.id && !claimCompanyId,
    initialData: user?.id ? readCachedCompanyId(user.id) ?? undefined : undefined,
    initialDataUpdatedAt: 0,
    staleTime: 5 * 60 * 1000,
    retry: 2,
    retryDelay: 1500,
  });

  const companyId: string | null = user ? (claimCompanyId ?? companyQuery.data ?? null) : null;

  useEffect(() => {
    // Timeout to prevent infinite loading if getSession hangs (e.g. in preview proxy)
    const timeout = setTimeout(() => {
      setSessionLoading(false);
    }, 4000);

    const handOverCache = (next: User | null) => {
      const nextId = next?.id ?? null;
      if (cacheOwnerId.current !== null && cacheOwnerId.current !== nextId) queryClient.clear();
      cacheOwnerId.current = nextId;
    };

    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (_event, session) => {
        clearTimeout(timeout);
        // Offline / transient refresh failures must never sign a tech out mid-route.
        if (!session && _event !== "SIGNED_OUT") {
          setSessionLoading(false);
          return;
        }
        // Reached only with a session or a real sign-out, so a technician whose
        // refresh failed out of signal keeps the cache their route depends on.
        handOverCache(session?.user ?? null);
        setSession(session);
        setUser(session?.user ?? null);
        setSessionLoading(false);
        if (_event === "SIGNED_IN") {
          setTimeout(() => {
            queryClient.invalidateQueries({ queryKey: ["auth-role"] });
          }, 0);
        }
      }
    );

    supabase.auth.getSession().then(({ data: { session }, error }) => {
      clearTimeout(timeout);
      // getSession resolves rather than rejects on failure, so the .catch below
      // never saw this: a failed read arrived as session === null and, absent a
      // stored session, signed the user out.
      if (error) {
        console.error("Couldn't read the stored session", error);
        setSessionLoading(false);
        return;
      }
      if (session) {
        handOverCache(session.user);
        setSession(session);
        setUser(session.user);
      } else if (!readStoredSession()) {
        handOverCache(null);
        setSession(null);
        setUser(null);
      }
      setSessionLoading(false);
    }).catch(() => {
      clearTimeout(timeout);
      setSessionLoading(false);
    });

    return () => {
      clearTimeout(timeout);
      subscription.unsubscribe();
    };
    // queryClient is the app's singleton, so this still runs once.
  }, [queryClient]);

  // Never report ready while a signed-in user's role is still unknown —
  // otherwise guards see (user, role === null) and bounce them off money pages.
  const loading = sessionLoading || (!!user && role === null && !roleQuery.isError);

  const signOut = async () => {
    // Warn before destroying unsynced work.
    //
    // The wipe below is deliberate and correct -- shared tablets must not leak
    // PII to the next tech -- but it also throws away anything still queued.
    // A tech who finishes a route out of signal and signs out would lose every
    // photo and reading they captured that day, with no indication it happened.
    //
    // Guarded here rather than at the five sign-out buttons so no future one
    // can miss it. A blocking confirm is deliberate: it works identically in
    // the browser and the Capacitor WebView, and this is exactly the kind of
    // irreversible action that should interrupt.
    try {
      const [{ countOps }, { countPhotoOps }, nativeQueue] = await Promise.all([
        import("@/lib/offline-outbox"),
        import("@/lib/photo-outbox"),
        import("@/lib/native-photo-queue"),
      ]);
      const [ops, photos, native] = await Promise.all([
        countOps().catch(() => 0),
        countPhotoOps().catch(() => 0),
        nativeQueue.isNativeQueueAvailable()
          ? nativeQueue.countNativeQueue().catch(() => 0)
          : Promise.resolve(0),
      ]);
      const pending = ops + photos + native;
      if (pending > 0 && typeof window !== "undefined") {
        const noun = pending === 1 ? "item" : "items";
        const ok = window.confirm(
          `${pending} ${noun} still need to sync (photos or readings taken offline).

` +
            `Signing out will delete them permanently. Reconnect and let them upload first, ` +
            `or sign out anyway?`,
        );
        if (!ok) return;
      }
    } catch { /* counting must never block sign-out */ }

    // Wipe every on-device trace of customer data BEFORE killing the session:
    // route caches, per-entity detail caches, IndexedDB outboxes, and the
    // cached role. Shared/tablet devices must not leak PII to the next user.
    try {
      const { cacheClearAll } = await import("@/lib/offline-cache");
      const { clearAllOps } = await import("@/lib/offline-outbox");
      const { clearAllPhotoOps } = await import("@/lib/photo-outbox");
      cacheClearAll();
      await Promise.allSettled([clearAllOps(), clearAllPhotoOps()]);
    } catch { /* best-effort — sign-out must always proceed */ }
    try {
      if (user?.id) {
        localStorage.removeItem(ROLE_CACHE_KEY + user.id);
        localStorage.removeItem(COMPANY_CACHE_KEY + user.id);
      }
    } catch { /* ignore */ }
    await supabase.auth.signOut();
  };

  const isAdmin = role === "admin";
  const isManager = role === "manager";
  const isOffice = role === "office";
  const isReporter = role === "reporter";

  return (
    <AuthContext.Provider value={{ user, session, loading, isAdmin, isManager, isOffice, isReporter, role, companyId, signOut }}>
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => useContext(AuthContext);
