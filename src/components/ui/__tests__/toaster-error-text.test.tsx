import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, act, cleanup } from "@testing-library/react";
import { Toaster } from "@/components/ui/toaster";
import { toast } from "@/hooks/use-toast";

/**
 * End-to-end guard for the bug the owner reported: a raw Postgres string
 * rendered on screen.
 *
 * The unit tests in `src/lib/__tests__/db-errors.test.ts` prove the translation
 * table is right. This file proves the translation is actually WIRED — that the
 * text a person reads out of the real <Toaster/> is the sentence and not the
 * SQLSTATE prose. That distinction is the entire bug: the humanizing layer
 * already existed and was already correct, and the error still reached the
 * screen, because it was installed over sonner and this screen uses the other
 * toast system.
 *
 * Verified against the running app first (dev server, real Chrome):
 *   before — [role=status] read 'Error creating job\ninvalid input syntax for type uuid: ""'
 *   after  — that string is absent from document.body, and the console carries
 *            '[toast] raw error hidden from user: invalid input syntax for type uuid: ""'
 */

const RAW_POSTGRES = 'invalid input syntax for type uuid: ""';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("<Toaster/> never renders raw database text", () => {
  it("replaces the message the owner was shown with an instruction", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    render(<Toaster />);

    await act(async () => {
      toast({ title: "Error creating job", description: RAW_POSTGRES, variant: "destructive" });
    });

    // The thing the owner objected to is gone from the rendered output...
    expect(document.body.textContent).not.toContain("invalid input syntax");
    expect(document.body.textContent).not.toContain("uuid");
    // ...replaced by something a person can act on.
    expect(screen.getByText(/required|blank/i)).toBeTruthy();
    // ...and still recoverable by whoever has to debug it.
    expect(logged).toHaveBeenCalledWith("[toast] raw error hidden from user:", RAW_POSTGRES);
  });

  it("does not touch a success toast", async () => {
    render(<Toaster />);
    await act(async () => {
      toast({ title: "Job created", description: "Scheduled for Tuesday." });
    });
    expect(screen.getByText("Scheduled for Tuesday.")).toBeTruthy();
  });

  it("catches an error toast that forgot to set the destructive variant", async () => {
    // A leak must not depend on every call site remembering the variant.
    vi.spyOn(console, "error").mockImplementation(() => {});
    render(<Toaster />);

    await act(async () => {
      toast({
        title: "Error",
        description: 'duplicate key value violates unique constraint "customers_email_unique_ci"',
      });
    });

    expect(document.body.textContent).not.toContain("duplicate key value");
    expect(screen.getByText(/email address is already used/i)).toBeTruthy();
  });

  it("leaves a message already written for people exactly as written", async () => {
    render(<Toaster />);
    await act(async () => {
      toast({ title: "Missing client", description: "Please choose a client for this job.", variant: "destructive" });
    });
    expect(screen.getByText("Please choose a client for this job.")).toBeTruthy();
  });
});
