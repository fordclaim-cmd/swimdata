import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Routes, Route } from "react-router-dom";

const auth = vi.hoisted(() => ({ state: { user: null as null | { id: string }, loading: false } }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => auth.state }));

import NativeRoot from "@/components/NativeRoot";

function renderAt() {
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <Routes>
        <Route path="/" element={<NativeRoot />} />
        <Route path="/auth" element={<p>AUTH PAGE</p>} />
        <Route path="/my-routes" element={<p>MY ROUTES</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("NativeRoot", () => {
  beforeEach(() => { auth.state = { user: null, loading: false }; });

  it("sends a signed-out user to /auth", () => {
    renderAt();
    expect(screen.getByText("AUTH PAGE")).toBeInTheDocument();
  });

  it("sends a signed-in user to /my-routes", () => {
    auth.state = { user: { id: "u1" }, loading: false };
    renderAt();
    expect(screen.getByText("MY ROUTES")).toBeInTheDocument();
  });

  it("renders nothing while auth is loading", () => {
    auth.state = { user: null, loading: true };
    const { container } = renderAt();
    expect(container.textContent).toBe("");
  });
});
