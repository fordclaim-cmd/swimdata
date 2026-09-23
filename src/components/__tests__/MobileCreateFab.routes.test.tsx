import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const auth = vi.hoisted(() => ({ state: { isAdmin: true, isManager: false, loading: false } }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => auth.state }));

import MobileCreateFab from "@/components/MobileCreateFab";

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <MobileCreateFab />
    </MemoryRouter>,
  );
}

describe("MobileCreateFab placement", () => {
  beforeEach(() => { auth.state = { isAdmin: true, isManager: false, loading: false }; });

  // These screens put their own control in the + corner: a record-scoped +, the
  // route's Optimize button, or Charge / Save Payment. The global + drew on top.
  it.each([
    "/customer/c1",
    "/lead/l1",
    "/location/p1",
    "/route/t1/2026-09-16",
    "/invoices/i1/collect-payment",
    "/quotes/q1/collect-deposit",
  ])("is not drawn on %s", (path) => {
    renderAt(path);
    expect(screen.queryByRole("button", { name: "Create new" })).not.toBeInTheDocument();
  });

  it.each(["/requests/new", "/requests/w1"])("stays hidden on %s", (path) => {
    renderAt(path);
    expect(screen.queryByRole("button", { name: "Create new" })).not.toBeInTheDocument();
  });

  it.each(["/customers", "/leads", "/tasks", "/invoices/i1", "/quotes/q1", "/routes/dashboard"])(
    "is still offered on %s",
    (path) => {
      renderAt(path);
      expect(screen.getByRole("button", { name: "Create new" })).toBeInTheDocument();
    },
  );

  it("is never offered to a technician", () => {
    auth.state = { isAdmin: false, isManager: false, loading: false };
    renderAt("/customers");
    expect(screen.queryByRole("button", { name: "Create new" })).not.toBeInTheDocument();
  });
});
