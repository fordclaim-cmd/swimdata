import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import EnrollmentComplete from "@/pages/EnrollmentComplete";

/**
 * Where a homeowner lands after the monthly-billing invite's Checkout (IP-06).
 * It used to be the office-only /payments page, which a homeowner cannot open.
 * The page is static: no session, no data, nothing to load.
 */
function open(query: string) {
  return render(
    <MemoryRouter initialEntries={[`/enrollment-complete${query}`]}>
      <Routes>
        <Route path="/enrollment-complete" element={<EnrollmentComplete />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("EnrollmentComplete", () => {
  it("tells the homeowner they are enrolled", () => {
    open("");
    expect(screen.getByRole("heading", { name: /you're enrolled in monthly billing/i })).toBeInTheDocument();
    expect(screen.getByText(/you can close this window/i)).toBeInTheDocument();
  });

  it("tells them nothing was set up when they cancelled", () => {
    open("?cancelled=1");
    expect(screen.getByRole("heading", { name: /no enrollment was made/i })).toBeInTheDocument();
    expect(screen.queryByText(/you're enrolled/i)).toBeNull();
    expect(screen.getByText(/you can close this window/i)).toBeInTheDocument();
  });
});
