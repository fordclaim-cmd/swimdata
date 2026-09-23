import { supabase } from "@/integrations/supabase/client";
import {
  conversionRefusal,
  type ConversionKind,
  type ConversionRefusal,
  type WorkOrderConversions,
} from "@/lib/work-order-rules";

/**
 * What a work order already became: every quote that carries its id, and every
 * job that does and is not in the trash. A trashed job is not a conversion, so
 * trashing a mistaken job lets the work order be converted again on purpose.
 * Throws when either read fails.
 */
export async function fetchWorkOrderConversions(workOrderId: string): Promise<WorkOrderConversions> {
  const [quotes, jobs] = await Promise.all([
    supabase.from("quotes").select("id, quote_number").eq("work_order_id", workOrderId).order("created_at"),
    supabase
      .from("jobs")
      .select("id, job_number")
      .eq("work_order_id", workOrderId)
      .is("deleted_at", null)
      .order("created_at"),
  ]);
  if (quotes.error) throw quotes.error;
  if (jobs.error) throw jobs.error;
  return {
    quotes: (quotes.data ?? []).map((q) => ({ id: q.id, quote_number: q.quote_number ?? null })),
    jobs: (jobs.data ?? []).map((j) => ({ id: j.id, job_number: j.job_number ?? null })),
  };
}

/**
 * The save-time check both conversion forms run just before they insert. The
 * menu hides Convert once a work order is converted, but a stale tab, a second
 * tab or a typed URL never sees that menu, so this fresh read is the fence.
 *
 * It fails closed: any read error refuses the save. It is a read then an
 * insert, not an atomic claim, so two saves within milliseconds of each other
 * could still both pass; closing that needs a database rule.
 */
export async function checkWorkOrderConvertible(
  kind: ConversionKind,
  workOrderId: string,
): Promise<ConversionRefusal | null> {
  try {
    const [workOrder, conversions] = await Promise.all([
      supabase.from("work_orders").select("status").eq("id", workOrderId).maybeSingle(),
      fetchWorkOrderConversions(workOrderId),
    ]);
    if (workOrder.error) throw workOrder.error;
    return conversionRefusal(kind, { row: workOrder.data, conversions });
  } catch (error) {
    console.error("Couldn't check whether the work order was already converted", error);
    return conversionRefusal(kind, { failed: true });
  }
}
