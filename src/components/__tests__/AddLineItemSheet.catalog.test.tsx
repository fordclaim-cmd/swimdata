import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

/**
 * JB-10. The phone sheet's "Save to products and services" used to write the
 * typed sale price into the catalog's legacy unit_cost as well, so every later
 * pick of that item recorded the price as its cost. It also swallowed a refused
 * insert. The sheet collects no cost, so it writes none, and a refusal is said
 * out loud while the line still reaches the form.
 */

const h = vi.hoisted(() => ({
  inserts: [] as Array<Record<string, unknown>>,
  insertError: null as null | { message: string; code?: string },
  toast: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({
      insert: (row: Record<string, unknown>) => {
        h.inserts.push(row);
        const result = { data: h.insertError ? null : { id: "p-new" }, error: h.insertError };
        return Object.assign(Promise.resolve(result), { select: () => ({ single: () => Promise.resolve(result) }) });
      },
    }),
  },
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: h.toast }) }));

import AddLineItemSheet from "@/components/AddLineItemSheet";

function renderSheet(onSave = vi.fn()) {
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <AddLineItemSheet open onOpenChange={() => {}} onSave={onSave} />
    </QueryClientProvider>,
  );
  fireEvent.change(screen.getByPlaceholderText("Name"), { target: { value: "Skimmer lid" } });
  fireEvent.change(screen.getByPlaceholderText("$0"), { target: { value: "30.25" } });
  fireEvent.click(screen.getByRole("button", { name: "Save Line Item" }));
  return onSave;
}

describe("AddLineItemSheet save to catalog", () => {
  beforeEach(() => {
    h.inserts.length = 0;
    h.insertError = null;
    h.toast.mockReset();
  });

  it("saves the price in cents and no cost", async () => {
    const onSave = renderSheet();
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(h.inserts).toHaveLength(1);
    expect(h.inserts[0]).toEqual(expect.objectContaining({ name: "Skimmer lid", unit_price_cents: 3025 }));
    expect(h.inserts[0]).not.toHaveProperty("unit_cost");
    expect(h.toast).not.toHaveBeenCalled();
  });

  it("says so when the catalog refuses the row, and still adds the line", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    h.insertError = { message: "new row violates row-level security policy", code: "42501" };
    const onSave = renderSheet();
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ name: "Skimmer lid", unit_price: 30.25 }));
    expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ variant: "destructive" }));
  });
});
