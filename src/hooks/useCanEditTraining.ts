import { useAuth } from "@/hooks/useAuth";

/**
 * Training editing is admin-only for now.
 *
 * This previously carried a hardcoded allowlist of auth.users UUIDs belonging to
 * a different company's staff, mirrored in a `public.can_edit_training()` database
 * function. Per-user allowlists compiled into the client cannot work in a
 * multi-tenant product: the IDs are meaningless in any other tenant, and the check
 * is unenforceable server-side. When training editors need to be broader than
 * admins, add a role to `user_roles` and back it with an RLS policy.
 */
export function useCanEditTraining(): boolean {
  const { isAdmin } = useAuth();
  return isAdmin;
}
