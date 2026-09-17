/**
 * The values the job form (src/pages/JobCreate.tsx) writes, worked out apart
 * from the screen so the rules can be read and tested on their own.
 */
import type { Database } from "@/integrations/supabase/types";

type JobStatus = Database["public"]["Enums"]["job_status"];

/**
 * The products_services row the job form's "Create new item" saves from a
 * line the office has just typed.
 *
 * It used to send only the line's COST, as both unit_cost and
 * unit_price_cents, so the item was priced at what it costs. productPrice()
 * reads unit_price_cents first, so every later pick of that item quietly
 * billed the client at cost. This is the shape the catalog's own editor
 * (Settings > Products & Services) writes: cost and price in cents, each from
 * its own field, with unit_cost kept as the legacy dollar mirror that the job
 * form's pickers still read for the cost.
 */
export function catalogRowFromJobLine({
  name,
  description,
  unitCost,
  unitPrice,
}: {
  name: string;
  description: string;
  unitCost: number;
  unitPrice: number;
}): {
  name: string;
  description: string | null;
  type: "service";
  unit_cost: number;
  unit_cost_cents: number;
  unit_price_cents: number;
} {
  return {
    name,
    description: description || null,
    type: "service",
    unit_cost: unitCost,
    unit_cost_cents: Math.round(unitCost * 100),
    unit_price_cents: Math.round(unitPrice * 100),
  };
}

/**
 * jobs.description as the job form saves it: the Instructions box first, then
 * each line item's description, one per line.
 *
 * The form used to build it from the line items alone and never read
 * Instructions, although Convert to Job fills that box with the work order's
 * reported problem and Edit Job lets the office type into it. Both were lost
 * on Save. Empty parts are skipped, so a form with no instructions saves
 * exactly the line descriptions it always did.
 */
export function jobDescriptionOnSave(instructions: string, lines: readonly { description: string }[]): string | null {
  return [instructions.trim(), ...lines.map((l) => l.description)].filter(Boolean).join("\n") || null;
}

/**
 * The status the job form writes, or undefined to leave the job's status as it
 * is.
 *
 * The form has no status control, yet every save used to send "scheduled" or
 * "unscheduled" from the date alone. A title-only edit of an in-progress,
 * completed, invoiced or cancelled job put it back to scheduled. Now:
 *
 * - A new job (no source) is scheduled when it has a date, unscheduled when not.
 * - An edit writes the status only for a job that is still scheduled or
 *   unscheduled AND whose date the office actually set or cleared. Anything
 *   further along is never touched from here; the job page's status select is
 *   where that moves.
 */
export function jobStatusOnSave(
  source: { status: JobStatus; scheduled_date: string | null } | null,
  finalDate: string | null,
): JobStatus | undefined {
  const fromDate: JobStatus = finalDate ? "scheduled" : "unscheduled";
  if (!source) return fromDate;
  if (source.status !== "scheduled" && source.status !== "unscheduled") return undefined;
  if (!!source.scheduled_date === !!finalDate) return undefined;
  return fromDate;
}

/**
 * The job's price and cost, in cents, from the form's lines.
 *
 * Sent as cents, 0 included. The form used to send the dollar columns with
 * `total || null`, and jobs_reconcile_money leaves the cents alone when an
 * update brings a null dollar value, so a price set to $0 kept the old price.
 * Cents are the truth there and the dollar columns are mirrored from them.
 */
export function jobMoneyCentsOnSave(lines: readonly { quantity: number; unit_cost: number; unit_price: number }[]): {
  estimated_cost_cents: number;
  actual_cost_cents: number;
} {
  const price = lines.reduce((sum, l) => sum + l.quantity * l.unit_price, 0);
  const cost = lines.reduce((sum, l) => sum + l.quantity * l.unit_cost, 0);
  return { estimated_cost_cents: Math.round(price * 100), actual_cost_cents: Math.round(cost * 100) };
}

/**
 * The single line the edit and copy forms open with. A job stores only its
 * totals, not its lines, so the form shows one line that carries both.
 *
 * Keyed on cents, and on the cost as well as the price: a job with a cost but
 * no price used to open with an empty line, and saving it would now write that
 * cost away as 0. The description is not on the line; it comes back through
 * Instructions.
 */
export function summaryLineFromJob(job: { title: string | null; estimated_cost_cents: number; actual_cost_cents: number }): {
  name: string;
  description: string;
  quantity: number;
  unit_cost: number;
  unit_price: number;
} | null {
  if (!job.estimated_cost_cents && !job.actual_cost_cents) return null;
  return {
    name: job.title ?? "",
    description: "",
    quantity: 1,
    unit_cost: job.actual_cost_cents / 100,
    unit_price: job.estimated_cost_cents / 100,
  };
}
