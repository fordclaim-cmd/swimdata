/**
 * A read-only seat that follows a link to a create form (XC-14).
 *
 * /jobs/new and /requests/new were plain ProtectedRoutes, so a read-only seat
 * got the whole form and a guaranteed database refusal on Save. It is now sent
 * back to the list with one toast saying why; everyone else gets the form.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";

const auth = vi.hoisted(() => ({ isReporter: false }));
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => auth }));
vi.mock("sonner", () => ({ toast }));

import WriterRoute from "@/components/WriterRoute";

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/jobs" element={<p>jobs list</p>} />
        <Route
          path="/jobs/new"
          element={
            <WriterRoute readOnlyTo="/jobs">
              <p>job form</p>
            </WriterRoute>
          }
        />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  toast.error.mockClear();
  auth.isReporter = false;
});

describe("WriterRoute", () => {
  it("sends a read-only seat back to the list, and says why once", async () => {
    auth.isReporter = true;
    renderAt("/jobs/new");
    expect(await screen.findByText("jobs list")).toBeInTheDocument();
    expect(screen.queryByText("job form")).toBeNull();
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.error.mock.calls[0][0]).toBe("Your account is read-only");
  });

  it("shows anyone else the form", () => {
    renderAt("/jobs/new");
    expect(screen.getByText("job form")).toBeInTheDocument();
    expect(toast.error).not.toHaveBeenCalled();
  });
});
