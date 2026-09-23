import { supabase } from "@/integrations/supabase/client";

/**
 * Log a user action to the activity_log table.
 * Non-blocking — fire and forget.
 *
 * Every action is written, creates and deletes included. This used to skip
 * creates and deletes for jobs, clients, quotes, invoices, requests and more,
 * on the belief that a database audit trigger (tg_audit_row) wrote those rows.
 * No such trigger exists in production (checked 2026-09-17: no audit function,
 * no audit_* trigger on any table, and not one create or delete row in
 * activity_log), so creating a job left no trace at all. This function is the
 * only writer of those rows. If a database audit trigger is ever restored, it
 * must not also log what the app logs, or every create is recorded twice.
 */
export function logActivity(params: {
  action: string;
  entityType: string;
  entityId?: string;
  entityLabel?: string;
  metadata?: Record<string, unknown>;
}) {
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
      .then(({ error: insertError }) => {
        if (insertError) console.error("Activity not logged", insertError);
      });
  });
}
