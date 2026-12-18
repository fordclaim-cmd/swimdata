import { useAuth } from "@/hooks/useAuth";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { PermissionKey } from "@/lib/permission-keys";

export interface Permissions {
  /** Full CRM access — all features */
  canManageEverything: boolean;
  /** Can add/archive customers, pools, change routes */
  canManageData: boolean;
  /** Can only read data, add notes/tasks/photos */
  isReadOnly: boolean;
  /** Can add notes, tasks, and upload photos */
  canAddNotes: boolean;
  canAddTasks: boolean;
  canUploadPhotos: boolean;
  /** Can edit only their own photos */
  canEditOwnPhotos: boolean;
  /** Can edit fields on customers, locations, jobs, routes */
  canEditFields: boolean;
  /** Can delete records */
  canDelete: boolean;
  /** Can manage users and settings */
  canManageUsers: boolean;
  /**
   * Explicit per-key check that reads the user_permissions view (one row per
   * grant in user_grants).
   *
   * FAIL-CLOSED: no `granted = true` row means denied, and the check also
   * denies while the query is still loading or has errored. Admins and
   * managers bypass entirely. It is app-side only: nothing in the database
   * reads these keys, and writes are fenced by role (XC-20).
   */
  hasPermission: (key: PermissionKey) => boolean;
  /** True while the underlying user_permissions query is still loading. */
  permissionsLoading: boolean;
}

export function usePermissions(): Permissions {
  const { role, user } = useAuth();

  const isAdmin = role === "admin";
  const isManager = role === "manager";
  const isOffice = role === "office";
  const isReporter = role === "reporter";
  const isAgent = !isAdmin && !isManager && !isOffice && !isReporter;

  const { data: permMap, isLoading: permissionsLoading } = useQuery({
    queryKey: ["user-permissions", user?.id],
    enabled: !!user?.id && !isAdmin && !isManager,
    staleTime: 5 * 60 * 1000,
    queryFn: async () => {
      if (!user?.id) return {} as Record<string, boolean>;
      const { data, error } = await supabase
        .from("user_permissions")
        .select("permission_key, granted")
        .eq("user_id", user.id);
      if (error) throw error;
      const map: Record<string, boolean> = {};
      (data ?? []).forEach((r: any) => { map[r.permission_key] = r.granted; });
      return map;
    },
  });

  const hasPermission = (key: PermissionKey): boolean => {
    // Admins & managers always bypass permission checks.
    if (isAdmin || isManager) return true;
    // Fail closed: unknown map (loading/error) or a missing row means denied.
    if (!permMap) return false;
    return permMap[key] === true;
  };

  return {
    canManageEverything: isAdmin,
    // Reporter sees all data (like a manager) but cannot write anything.
    canManageData: isAdmin || isManager || isOffice || isReporter,
    isReadOnly: isAgent || isReporter,
    canAddNotes: !isReporter,
    canAddTasks: !isReporter,
    canUploadPhotos: !isReporter,
    canEditOwnPhotos: !isReporter,
    canEditFields: isAdmin || isManager || isOffice,
    canDelete: isAdmin,
    canManageUsers: isAdmin,
    hasPermission,
    permissionsLoading,
  };
}
