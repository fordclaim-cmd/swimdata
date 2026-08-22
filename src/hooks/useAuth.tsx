import { createContext, useContext, useEffect, useState, ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { User, Session } from "@supabase/supabase-js";

export type AppRole = "admin" | "manager" | "office" | "agent" | "partner" | "hr" | "reporter";

interface AuthContextType {
  user: User | null;
  session: Session | null;
  loading: boolean;
  isAdmin: boolean;
  isManager: boolean;
  isPartner: boolean;
  isHR: boolean;
  isOffice: boolean;
  isReporter: boolean;
  role: AppRole | null;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  session: null,
  loading: true,
  isAdmin: false,
  isManager: false,
  isPartner: false,
  isHR: false,
  isOffice: false,
  isReporter: false,
  role: null,
  signOut: async () => {},
});

const ROLE_CACHE_KEY = "fbp_role_";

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
    // Priority: admin > manager > office > hr > reporter > partner > agent
    if (roles.some((r) => r.role === "admin")) return "admin";
    if (roles.some((r) => r.role === "manager")) return "manager";
    if (roles.some((r) => r.role === "office")) return "office";
    if (roles.some((r) => r.role === "hr")) return "hr";
    if (roles.some((r) => r.role === "reporter")) return "reporter";
    if (roles.some((r) => r.role === "partner")) return "partner";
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

  useEffect(() => {
    // Timeout to prevent infinite loading if getSession hangs (e.g. in preview proxy)
    const timeout = setTimeout(() => {
      setSessionLoading(false);
    }, 4000);

    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (_event, session) => {
        clearTimeout(timeout);
        // Offline / transient refresh failures must never sign a tech out mid-route.
        if (!session && _event !== "SIGNED_OUT") {
          setSessionLoading(false);
          return;
        }
        setSession(session);
        setUser(session?.user ?? null);
        setSessionLoading(false);
      }
    );

    supabase.auth.getSession().then(({ data: { session } }) => {
      clearTimeout(timeout);
      if (session) {
        setSession(session);
        setUser(session.user);
      } else if (!readStoredSession()) {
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
  }, []);

  // Never report ready while a signed-in user's role is still unknown —
  // otherwise guards see (user, role === null) and bounce them off money pages.
  const loading = sessionLoading || (!!user && role === null && !roleQuery.isError);

  const signOut = async () => {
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
      if (user?.id) localStorage.removeItem(ROLE_CACHE_KEY + user.id);
    } catch { /* ignore */ }
    await supabase.auth.signOut();
  };

  const isAdmin = role === "admin";
  const isManager = role === "manager";
  const isPartner = role === "partner";
  const isHR = role === "hr" || role === "admin";
  const isOffice = role === "office";
  const isReporter = role === "reporter";

  return (
    <AuthContext.Provider value={{ user, session, loading, isAdmin, isManager, isPartner, isHR, isOffice, isReporter, role, signOut }}>
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => useContext(AuthContext);
