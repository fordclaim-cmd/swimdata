import { createContext, useContext, useEffect, useState, useRef, ReactNode } from "react";
import { supabase } from "@/integrations/supabase/client";
import type { User, Session } from "@supabase/supabase-js";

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
  /** Tenant id from the JWT. Reads are already RLS-filtered; this is for UI only. */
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

/**
 * Roles come from the JWT, stamped by the `custom_access_token_hook` Postgres
 * function at token-mint time. Two consequences worth knowing:
 *
 *  - There is no network round-trip, so `role` is populated in the SAME commit
 *    as `user`. The old implementation queried a `user_roles` table and set
 *    `loading = false` before the answer arrived, so every role gate briefly
 *    saw `role === null` and bounced authorized users off /invoices, /payments
 *    and /quotes on any hard load.
 *  - A role change takes effect on the next token refresh rather than instantly.
 *    Deactivation and demotion should force a re-auth (see update-user).
 */
const DB_TO_APP_ROLE: Record<string, AppRole> = {
  owner: "admin",
  dispatcher: "manager",
  office: "office",
  tech: "agent",
  read_only: "reporter",
};

function roleFromSession(session: Session | null): AppRole | null {
  const raw = (session?.user?.app_metadata as Record<string, unknown> | undefined)?.role;
  if (typeof raw !== "string") return null;
  return DB_TO_APP_ROLE[raw] ?? null;
}

function companyFromSession(session: Session | null): string | null {
  const raw = (session?.user?.app_metadata as Record<string, unknown> | undefined)?.company_id;
  return typeof raw === "string" && raw.length > 0 ? raw : null;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);

  // Derived, not stored: no separate fetch means no window where the user is
  // known but the role is not.
  const role = roleFromSession(session);
  const companyId = companyFromSession(session);

  useEffect(() => {
    // Timeout to prevent infinite loading if getSession hangs (e.g. in preview proxy)
    const timeout = setTimeout(() => {
      setLoading(false);
    }, 4000);

    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (_event, session) => {
        clearTimeout(timeout);
        setSession(session);
        setUser(session?.user ?? null);
        setLoading(false);
      }
    );

    supabase.auth.getSession().then(({ data: { session } }) => {
      clearTimeout(timeout);
      setSession(session);
      setUser(session?.user ?? null);
      setLoading(false);
    }).catch(() => {
      clearTimeout(timeout);
      setLoading(false);
    });

    return () => {
      clearTimeout(timeout);
      subscription.unsubscribe();
    };
  }, []);

  const signOut = async () => {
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
