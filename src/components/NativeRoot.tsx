import { Navigate } from "react-router-dom";
import { useAuth } from "@/hooks/useAuth";

/**
 * Root route inside the native shell. The marketing landing page is a web
 * concern; a phone that opens the app wants the route list or the login form.
 */
export default function NativeRoot() {
  const { user, loading } = useAuth();
  if (loading) return null;
  return <Navigate to={user ? "/my-routes" : "/auth"} replace />;
}
