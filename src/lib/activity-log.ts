import { supabase } from "@/integrations/supabase/client";

/** Entity types whose create/delete events are recorded automatically by database triggers. */
const DB_AUDITED = new Set([
  "request", "work_order", "customer", "lead", "location", "pool",
  "visit", "job", "quote", "invoice", "task", "expense",
]);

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
  // Avoid duplicates: creates/deletes for these entities are logged by DB triggers.
  const a = params.action.toLowerCase();
  if ((a.startsWith("create") || a.startsWith("delete")) && DB_AUDITED.has(params.entityType.toLowerCase())) {
    return;
  }

  supabase.auth.getUser().then(({ data, error }) => {
    // The audit trail is the thing that answers "who changed this"; a silent
    // gap in it is worse than a noisy one.
    if (error) { console.error("Activity not logged: couldn't identify the user", error); return; }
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
