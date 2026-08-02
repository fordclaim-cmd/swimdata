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
  signOut: async () => {},
});

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [role, setRole] = useState<AppRole | null>(null);
  const checkedUserId = useRef<string | null>(null);

  const checkRoles = async (userId: string) => {
    if (checkedUserId.current === userId) return;

    const { data: roles, error } = await supabase
      .from("user_roles")
      .select("role")
      .eq("user_id", userId);

    if (error) {
      console.warn("Role check failed; will retry", error);
      window.setTimeout(() => checkRoles(userId), 1500);
      return;
    }

    checkedUserId.current = userId;

    if (roles && roles.length > 0) {
      // Priority: admin > manager > office > reporter > agent
      if (roles.some((r) => r.role === "admin")) setRole("admin");
      else if (roles.some((r) => r.role === "manager")) setRole("manager");
      else if (roles.some((r) => r.role === "office")) setRole("office");
      else if (roles.some((r) => r.role === "reporter")) setRole("reporter");
      else setRole("agent");
    } else {
      setRole("agent");
    }
  };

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
        if (session?.user) {
          setTimeout(() => checkRoles(session.user.id), 0);
        } else {
          setRole(null);
          checkedUserId.current = null;
        }
      }
    );

    supabase.auth.getSession().then(({ data: { session } }) => {
      clearTimeout(timeout);
      setSession(session);
      setUser(session?.user ?? null);
      setLoading(false);
      if (session?.user) {
        checkRoles(session.user.id);
      }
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
    <AuthContext.Provider value={{ user, session, loading, isAdmin, isManager, isOffice, isReporter, role, signOut }}>
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => useContext(AuthContext);
