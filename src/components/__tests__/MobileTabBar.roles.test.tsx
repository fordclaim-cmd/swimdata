import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const auth = vi.hoisted(() => ({ state: { isAdmin: false, isManager: false } }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => auth.state }));
vi.mock("@/hooks/useUnreadLeads", () => ({ useUnreadLeads: () => ({ count: 0 }) }));
vi.mock("@/lib/route-prefetch", () => ({ prefetchRoute: () => {} }));

import MobileTabBar from "@/components/MobileTabBar";

function renderBar() {
  return render(
    <MemoryRouter initialEntries={["/my-routes"]}>
      <MobileTabBar />
    </MemoryRouter>,
  );
}

describe("MobileTabBar role tabs", () => {
  beforeEach(() => { auth.state = { isAdmin: false, isManager: false }; });

  it("gives a technician no Alerts tab, since Notifications bounces techs to Home", () => {
    renderBar();
    expect(screen.queryByText("Alerts")).not.toBeInTheDocument();
    expect(screen.getByText("Route")).toBeInTheDocument();
    expect(screen.getByText("Map")).toBeInTheDocument();
  });

  it("shows Alerts to a manager", () => {
    auth.state = { isAdmin: false, isManager: true };
    renderBar();
    expect(screen.getByText("Alerts")).toBeInTheDocument();
  });
});
