import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui/tooltip";
import JobInsightsRail from "@/components/job/JobInsightsRail";

function renderRail(onAddNote: (body: string) => Promise<boolean>) {
  return render(
    <TooltipProvider>
      <JobInsightsRail
        collapsed={false}
        expanded
        onToggleExpanded={() => {}}
        plan={null}
        margin={{
          revenueCents: 0,
          revenueSource: "none",
          costCents: null,
          costSource: "none",
          lineCostCoverage: { known: 0, total: 0 },
        }}
        lowMarginThresholdPct={20}
        showCosts={false}
        notes={[]}
        notesEnabled
        notesError={false}
        savingNote={false}
        canAddNotes
        onAddNote={onAddNote}
        onDeleteNote={() => {}}
      />
    </TooltipProvider>,
  );
}

async function typeAndSave(text: string) {
  fireEvent.click(screen.getByRole("button", { name: "Add note" }));
  fireEvent.change(screen.getByPlaceholderText("Leave an internal note..."), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
}

describe("JobInsightsRail note composer", () => {
  it("keeps the typed note in the box when the save fails, so it can be copied", async () => {
    const onAddNote = vi.fn().mockResolvedValue(false);
    renderRail(onAddNote);
    await typeAndSave("Pump seal is weeping");
    await waitFor(() => expect(onAddNote).toHaveBeenCalledWith("Pump seal is weeping"));
    // Let the rejected save settle before looking.
    await Promise.resolve();
    expect(screen.getByPlaceholderText("Leave an internal note...")).toHaveValue("Pump seal is weeping");
  });

  it("closes the composer once the note has saved", async () => {
    const onAddNote = vi.fn().mockResolvedValue(true);
    renderRail(onAddNote);
    await typeAndSave("Pump seal is weeping");
    await waitFor(() => expect(screen.queryByPlaceholderText("Leave an internal note...")).toBeNull());
    expect(screen.getByRole("button", { name: "Add note" })).toBeInTheDocument();
  });
});
