import { supabase } from "@/integrations/supabase/client";

/**
 * Log a user action to the activity_log table.
 * Non-blocking — fire and forget.
 */
export function logActivity(params: {
  action: string;
  entityType: string;
  entityId?: string;
  entityLabel?: string;
  metadata?: Record<string, unknown>;
}) {
  supabase.auth.getUser().then(({ data }) => {
    const userId = data.user?.id;
    if (!userId) return;

    supabase
      .from("activity_log")
      .insert([{
        user_id: userId,
        action: params.action,
        entity_type: params.entityType,
        entity_id: params.entityId || null,
        entity_label: params.entityLabel || null,
        metadata: (params.metadata as any) || null,
      }])
      .then(() => {});
  });
}
