import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

/**
 * QT-30. A new quote's "create new item" sheet parsed quantity with parseInt,
 * so 1.5 reached the quote as 1. Quotes take decimals, so the quote form opts
 * in with allowDecimalQuantity; the invoice and job forms take whole units by
 * design and keep them.
 */

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({
      insert: () => ({ select: () => ({ single: () => Promise.resolve({ data: { id: "p-new" }, error: null }) }) }),
    }),
  },
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import AddLineItemSheet from "@/components/AddLineItemSheet";

function fillAndSave(onSave: ReturnType<typeof vi.fn>, allowDecimalQuantity?: boolean) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AddLineItemSheet open onOpenChange={() => {}} onSave={onSave} allowDecimalQuantity={allowDecimalQuantity} />
    </QueryClientProvider>,
  );
  fireEvent.change(screen.getByPlaceholderText("Name"), { target: { value: "Labour" } });
  fireEvent.change(screen.getByPlaceholderText("$0"), { target: { value: "10" } });
  fireEvent.change(screen.getByPlaceholderText("1"), { target: { value: "1.5" } });
  fireEvent.click(screen.getByRole("button", { name: "Save Line Item" }));
}

describe("AddLineItemSheet quantity (QT-30)", () => {
  it("with allowDecimalQuantity, 1.5 is handed back as 1.5", async () => {
    const onSave = vi.fn();
    fillAndSave(onSave, true);
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ quantity: 1.5 }));
  });

  it("without it (invoices and jobs), 1.5 is still whole units: 1", async () => {
    const onSave = vi.fn();
    fillAndSave(onSave);
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ quantity: 1 }));
  });
});
