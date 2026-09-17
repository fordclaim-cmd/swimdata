import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

/**
 * QT-13. "Save to products and services" created the catalog row but handed
 * back only the typed values, so the line it added was linked to no catalog row
 * and the job page could never find its cost. The sheet now hands back the new
 * row's id, and null when it saved none or the catalog refused it.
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
        return { select: () => ({ single: () => Promise.resolve(result) }) };
      },
    }),
  },
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: h.toast }) }));

import AddLineItemSheet from "@/components/AddLineItemSheet";

function fillAndSave(onSave: ReturnType<typeof vi.fn>, catalog: boolean) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AddLineItemSheet open onOpenChange={() => {}} onSave={onSave} />
    </QueryClientProvider>,
  );
  fireEvent.change(screen.getByPlaceholderText("Name"), { target: { value: "Skimmer lid" } });
  fireEvent.change(screen.getByPlaceholderText("$0"), { target: { value: "30.25" } });
  if (!catalog) fireEvent.click(screen.getByRole("switch"));
  fireEvent.click(screen.getByRole("button", { name: "Save Line Item" }));
}

describe("AddLineItemSheet hands back the catalog row it created (QT-13)", () => {
  beforeEach(() => {
    h.inserts.length = 0;
    h.insertError = null;
    h.toast.mockReset();
  });

  it("with Save to products and services on, onSave hands back the new catalog row's id", async () => {
    const onSave = vi.fn();
    fillAndSave(onSave, true);
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(h.inserts).toHaveLength(1);
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ name: "Skimmer lid", unit_price: 30.25, product_id: "p-new" }));
  });

  it("switched off, nothing is inserted and product_id is null", async () => {
    const onSave = vi.fn();
    fillAndSave(onSave, false);
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(h.inserts).toEqual([]);
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ name: "Skimmer lid", product_id: null }));
  });

  it("refused, JB-10's toast shows and product_id is null", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    h.insertError = { message: "new row violates row-level security policy", code: "42501" };
    const onSave = vi.fn();
    fillAndSave(onSave, true);
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(h.toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Added to this form, but not saved to your catalog", variant: "destructive" }),
    );
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ name: "Skimmer lid", product_id: null }));
  });
});
