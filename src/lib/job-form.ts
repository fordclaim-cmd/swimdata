/**
 * The values the job form (src/pages/JobCreate.tsx) writes, worked out apart
 * from the screen so the rules can be read and tested on their own.
 */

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
