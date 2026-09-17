import { describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));

import { productCost, productPrice } from "../use-products-services";

/**
 * JB-10. A catalog line picked for a job carries a cost as well as a price.
 * The phone picker used to hand back only the price, and JobCreate used it for
 * both, so the job saved at a 0% margin. productCost is the one rule every
 * picker now uses, and it must never answer with the number productPrice
 * already took as the price.
 */
describe("productCost", () => {
  it("reads the cents cost first", () => {
    expect(productCost({ unit_cost_cents: 4000, unit_cost: 40, unit_price_cents: 10000 })).toBe(40);
  });

  it("keeps a legacy dollar cost when the row has a separate price", () => {
    expect(productCost({ unit_cost_cents: 0, unit_cost: 40, unit_price_cents: 10000 })).toBe(40);
  });

  it("does not count a legacy unit_cost that productPrice already uses as the price", () => {
    // Tile Cleaning (Bead Blast): a sale price kept in the legacy column.
    expect(productCost({ unit_cost_cents: 0, unit_cost: 12.5, unit_price_cents: 0 })).toBe(0);
    expect(productCost({ unit_cost_cents: 0, unit_cost: "145.00", unit_price_cents: 0 })).toBe(0);
  });

  it("does not count a unit_cost that only mirrors the price", () => {
    // What the old AddLineItemSheet wrote: unit_cost = price, beside unit_price_cents.
    expect(productCost({ unit_cost_cents: 0, unit_cost: 145, unit_price_cents: 14500 })).toBe(0);
  });

  it("is 0, meaning unknown, for a row with nothing on file", () => {
    expect(productCost({})).toBe(0);
  });

  it("never equals productPrice for a legacy price-in-unit_cost row", () => {
    const tile = { unit_cost_cents: 0, unit_cost: 12.5, unit_price_cents: 0 };
    const cost = productCost(tile);
    const price = productPrice(tile);
    expect(price).toBe(12.5);
    expect(cost === price && price !== 0).toBe(false);
  });
});
