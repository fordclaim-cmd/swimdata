import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/hooks/useAuth";
import { checkPlatformAdmin } from "@/lib/platform-console";

/**
 * Is the signed-in user an operator of the OnePolerApp PLATFORM?
 *
 * Not a company role. `useAuth().isAdmin` means "owner of a tenant", and every
 * tenant has one of those; this asks a different question, answered only by
 * the `platform_admins` allow-list, which no browser can read directly.
 *
 * Used for VISIBILITY, never for access control. The route refuses on its own
 * and the edge function refuses on its own — this hook only decides whether a
 * link is drawn. That separation is the lesson from the technician who was
 * redirected away from /invoices by the router while the API stayed wide open:
 * a hidden nav item is not a control.
 *
 * `isPending` is distinct from `false` on purpose. The nav renders nothing
 * while the answer is unknown, so the box never flashes in and then out.
 */
export function usePlatformAdmin(): { isPlatformAdmin: boolean; isPending: boolean } {
  const { user, loading } = useAuth();

  const query = useQuery({
    queryKey: ["platform-admin", user?.id],
    enabled: !!user?.id,
    queryFn: checkPlatformAdmin,
    // The allow-list changes by migration, not by anything the app does, so a
    // long stale time costs nothing. Never retried: a failure here means "not
    // an operator" for now, and retrying would re-ask on every render pass.
    staleTime: 10 * 60 * 1000,
    retry: false,
  });

  if (loading || !user) return { isPlatformAdmin: false, isPending: loading };
  return {
    isPlatformAdmin: query.data === true,
    isPending: query.isPending,
  };
}
