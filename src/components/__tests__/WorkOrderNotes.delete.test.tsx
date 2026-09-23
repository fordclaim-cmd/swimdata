/**
 * WO-12. A work order note's trash icon must not report a refused delete as
 * done. PostgREST answers a DELETE that RLS refuses with no error and no rows,
 * so the only way to tell is to ask for the deleted row back.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
const db = vi.hoisted(() => ({ deleted: [] as Array<{ id: string }> }));

vi.mock("sonner", () => ({ toast }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "u1" }, isReporter: false }) }));
vi.mock("@/hooks/useTechNames", () => ({ useTechNames: () => ({ u1: "Ann Author" }) }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => {
      if (table !== "work_order_comments") throw new Error(`unexpected table ${table}`);
      return {
        select: () => ({
          eq: () => ({
            order: async () => ({
              data: [{ id: "n1", body: "hello", user_id: "u1", created_at: new Date().toISOString() }],
              error: null,
            }),
          }),
        }),
        delete: () => ({
          eq: () => ({ select: async () => ({ data: db.deleted, error: null }) }),
        }),
      };
    },
  },
}));

import WorkOrderNotes from "@/components/WorkOrderNotes";

function renderNotes() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <WorkOrderNotes requestId="wo1" />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  toast.error.mockReset();
  toast.success.mockReset();
  db.deleted = [];
});

describe("WorkOrderNotes delete", () => {
  it("says so when the database removed nothing", async () => {
    renderNotes();
    fireEvent.click(await screen.findByRole("button", { name: "Delete note" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
  });

  it("stays quiet when the note was removed", async () => {
    db.deleted = [{ id: "n1" }];
    renderNotes();
    fireEvent.click(await screen.findByRole("button", { name: "Delete note" }));
    // Give the click's promise chain a turn to finish before asserting silence.
    await new Promise((r) => setTimeout(r, 50));
    expect(toast.error).not.toHaveBeenCalled();
  });
});
