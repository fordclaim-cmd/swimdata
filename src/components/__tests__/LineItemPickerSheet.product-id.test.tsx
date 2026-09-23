import { describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";

/**
 * QT-13. A line created in the phone sheet and saved to the catalog reached the
 * form with product_id null, because the create sheet never said which row it
 * inserted. It now does, and the picker passes it on.
 */

const h = vi.hoisted(() => ({
  createSheet: null as null | { onSave: (item: Record<string, unknown>) => void },
}));

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/components/AddLineItemSheet", () => ({
  default: (props: NonNullable<typeof h.createSheet>) => {
    h.createSheet = props;
    return null;
  },
}));
vi.mock("@/hooks/use-products-services", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/use-products-services")>();
  return { ...actual, useProductsServices: () => ({ data: [] }) };
});

import LineItemPickerSheet from "@/components/LineItemPickerSheet";

describe("LineItemPickerSheet create (QT-13)", () => {
  it("a line created in the sheet and saved to the catalog is handed on with that row's product_id", () => {
    const onItemsSelected = vi.fn();
    render(<LineItemPickerSheet open onOpenChange={() => {}} onItemsSelected={onItemsSelected} />);

    h.createSheet!.onSave({ name: "Skimmer lid", description: "", type: "service", unit_price: 30.25, quantity: 1, product_id: "p-new" });
    h.createSheet!.onSave({ name: "Typed only", description: "", type: "service", unit_price: 5, quantity: 1, product_id: null });

    expect(onItemsSelected.mock.calls.map((c) => c[0][0])).toEqual([
      expect.objectContaining({ description: "Skimmer lid", unit_amount: 30.25, unit_cost: 0, product_id: "p-new" }),
      expect.objectContaining({ description: "Typed only", unit_cost: 0, product_id: null }),
    ]);
  });
});
