import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

/**
 * JB-10. The phone's line-item sheet hands back each picked line's catalog
 * cost beside its price, so JobCreate no longer saves the sale price as the
 * job's cost.
 */

const h = vi.hoisted(() => ({
  products: [
    { id: "a", name: "Pump seal", description: null, type: "product", unit_price_cents: 10000, unit_cost_cents: 4000, unit_cost: 40 },
    // A legacy row: its only number is a sale price kept in unit_cost.
    { id: "b", name: "Weekly Pool Service", description: null, type: "service", unit_price_cents: 0, unit_cost_cents: 0, unit_cost: 145 },
  ],
}));

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/components/AddLineItemSheet", () => ({ default: () => null }));
vi.mock("@/hooks/use-products-services", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/use-products-services")>();
  return { ...actual, useProductsServices: () => ({ data: h.products }) };
});

import LineItemPickerSheet from "@/components/LineItemPickerSheet";

describe("LineItemPickerSheet", () => {
  it("returns each picked line's cost as well as its price", () => {
    const onItemsSelected = vi.fn();
    render(<LineItemPickerSheet open onOpenChange={() => {}} onItemsSelected={onItemsSelected} />);

    fireEvent.click(screen.getByText("Pump seal"));
    fireEvent.click(screen.getByText("Weekly Pool Service"));
    fireEvent.click(screen.getByRole("button", { name: "Add 2 items" }));

    expect(onItemsSelected).toHaveBeenCalledTimes(1);
    const items = onItemsSelected.mock.calls[0][0];
    expect(items).toEqual([
      expect.objectContaining({ description: "Pump seal", unit_amount: 100, unit_cost: 40, product_id: "a" }),
      expect.objectContaining({ description: "Weekly Pool Service", unit_amount: 145, unit_cost: 0, product_id: "b" }),
    ]);
  });
});
