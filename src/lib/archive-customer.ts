import { supabase } from "@/integrations/supabase/client";
import { toDateOnlyString } from "@/lib/date-only";

export const ARCHIVE_REASONS = [
  "Moved / sold property",
  "Price too high",
  "Service quality complaint",
  "Switched to another company",
  "Seasonal / temporary pause",
  "Doing it themselves",
  "Non-payment",
  "Duplicate record",
  "Other",
] as const;

// Every filter below is an id list, and an id list travels in the query string.
// The gateway rejects a request whose URL gets too long -- measured against this
// project: 600 uuids 200 OK, 700 Bad Request. Customers.tsx offers a select-all
// checkbox over 1447 non-archived clients, so a real bulk archive was 53KB of
// URL and every statement here came back 400 (measured). Chunk at the same 200
// AdminDuplicateCustomers and Payments already use.
const ID_CHUNK = 200;

function chunks<T>(ids: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < ids.length; i += ID_CHUNK) out.push(ids.slice(i, i + ID_CHUNK));
  return out;
}

/**
 * A chunked statement is no longer atomic: chunk 3 can fail after chunks 1 and 2
 * have already committed. Say so, and name the step -- the operator needs to
 * know a half-archived client may be sitting on a live route, not just that
 * "something" returned Bad Request.
 */
class PartialArchiveError extends Error {
  constructor(step: string, done: number, total: number, cause: any) {
    super(
      `Archive failed during "${step}" after ${done} of ${total} records. ` +
        `Some clients may be partly archived and still on a route — refresh and retry. ` +
        `(${cause?.message || cause})`,
    );
    this.name = "PartialArchiveError";
  }
}

async function forEachChunk<T>(
  step: string,
  ids: T[],
  run: (chunk: T[]) => PromiseLike<{ error: any }>,
): Promise<void> {
  let done = 0;
  for (const chunk of chunks(ids)) {
    const { error } = await run(chunk);
    // Never discard this. A swallowed error here is what let the cascade below
    // be skipped in silence while the operator saw a success toast.
    if (error) throw new PartialArchiveError(step, done, ids.length, error);
    done += chunk.length;
  }
}

/**
 * Archives one or more clients and always cascades to their properties:
 * an archived client can never keep active pools on live routes, so the
 * cascade is mandatory (the UI asks for confirmation before calling this).
 */
export async function archiveCustomers(
  ids: string[],
  reason: string,
  notes: string,
  archivedBy?: string | null,
): Promise<void> {
  if (ids.length === 0) return;

  // This lookup decides whether the cascade runs at all, so its error is the
  // most dangerous one in the file: discarded, a 400 left propertyIds empty and
  // the entire block below was skipped without a word.
  const propertyIds: string[] = [];
  for (const chunk of chunks(ids)) {
    const { data, error } = await supabase.from("properties").select("id").in("customer_id", chunk);
    if (error) throw new PartialArchiveError("looking up properties", 0, ids.length, error);
    propertyIds.push(...(data || []).map((p) => p.id));
  }

  if (propertyIds.length > 0) {
    // Properties FIRST. Monthly Active comes off only when its pool is
    // archived (migration 20260902155825 enforces that in the database), so
    // the agreement write below is only allowed once the pool is inactive.
    // Archiving the pool also pauses its agreements and ends its route
    // assignments server-side; the two writes after it turn "paused" into
    // "cancelled", which is what a customer archive means, and are a no-op
    // wherever the trigger has already run.
    await forEachChunk("deactivating properties", propertyIds, (c) =>
      supabase.from("properties").update({ active: false }).in("id", c),
    );
    // Deactivating the route assignment is what clears the assigned agent now
    // that the agent lives on route_assignments rather than on the property row.
    await forEachChunk("removing pools from routes", propertyIds, (c) =>
      supabase.from("route_assignments").update({ active: false }).in("property_id", c),
    );
    // Cancelling the agreement is what stops monthly billing now that the
    // monthly flag is derived from service_agreements.rate_type. A customer
    // archive is final, so cancelled rather than paused.
    await forEachChunk("cancelling service agreements", propertyIds, (c) =>
      supabase.from("service_agreements").update({ status: "cancelled" }).in("property_id", c).in("status", ["active", "paused"]),
    );

    const today = toDateOnlyString(new Date());
    await forEachChunk("clearing future visits", propertyIds, (c) =>
      supabase.from("visits").delete().in("property_id", c).gte("scheduled_date", today).in("status", ["scheduled"]),
    );
  }

  // Close out open work orders and jobs for these clients.
  //
  // Almost every status here was invented. work_order_status has no "archived",
  // "assessment_complete", "overdue" or "unscheduled"; job_status has no
  // "pending" or "on_hold". So the work-order update raised 22P02 and changed
  // nothing, and the job update matched only "scheduled" — archiving a customer
  // left their open work behind.
  //
  // The `as never` casts are what let this compile: they silenced precisely the
  // type error that would have caught it. Removed along with the bad values.
  await forEachChunk("closing work orders", ids, (c) =>
    supabase.from("work_orders").update({ status: "closed" }).in("customer_id", c).in("status", ["new", "triaged", "scheduled"]),
  );

  // The `deleted_at` fence here is deliberate, and it is the one place in this
  // cascade where skipping rows is the correct answer.
  //
  // `jobs` is soft-deleted. Without the fence this UPDATE also rewrote jobs
  // already in the trash, overwriting the status they were carrying when they
  // were deleted. That status is the only record of what the job was, and
  // restoring from the trash is supposed to give the job back as it was — so a
  // job trashed while in_progress came back "cancelled", with nothing left
  // anywhere to say otherwise. The archive silently destroyed state belonging
  // to rows the operator could not see.
  //
  // The counter-argument — that an exhaustive cascade should not leave a
  // customer's job open — does not survive: a trashed job is not open work. It
  // is not on a route, not on the board, not clockable and not invoiceable. It
  // has nothing left to close out. The only thing cancelling it can change is
  // what a future restore hands back, and that change is a loss.
  //
  // Contrast the bulk-archive cascade in src/pages/Pools.tsx, which nulls a FK
  // to a record being archived and is marked `soft-delete-ok` for that reason.
  // Clearing a pointer to something that is going away is not the same as
  // rewriting a row's own business state.
  await forEachChunk("cancelling jobs", ids, (c) =>
    supabase.from("jobs").update({ status: "cancelled" }).is("deleted_at", null).in("customer_id", c).in("status", ["unscheduled", "scheduled", "in_progress"]),
  );

  // Last, so a client is only marked archived once its pools, routes, billing
  // and open work have actually been dealt with.
  const archivedAt = new Date().toISOString();
  await forEachChunk("archiving clients", ids, (c) =>
    supabase
      .from("customers")
      .update({
        status: "archived",
        archive_reason: reason,
        archive_notes: notes || null,
        archived_at: archivedAt,
        archived_by: archivedBy || null,
      })
      .in("id", c),
  );
}
