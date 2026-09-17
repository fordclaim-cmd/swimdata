/**
 * The Route Dashboard saves a reorder as one route_order UPDATE per stop. An
 * UPDATE the role fence refuses does not come back as an error: PostgREST
 * answers it with no error and zero rows. Checking `.error` alone therefore
 * told a read-only seat, or a technician dragging someone else's route,
 * "Route order updated" while nothing had saved, and the order snapped back
 * on the next load. Each write now asks for its row back, and a write that
 * returns no row counts as not saved.
 */
import { describe, it, expect } from "vitest";
import { routeOrderSaveProblem, ROUTE_ORDER_NOT_SAVED } from "@/lib/route-order-save";

const saved = { error: null, data: [{ id: "a" }] };

describe("routeOrderSaveProblem", () => {
  it("reports the first write's error message", () => {
    expect(
      routeOrderSaveProblem([saved, { error: { message: "first failure" }, data: null }, { error: { message: "second" }, data: null }]),
    ).toBe("first failure");
  });

  it("an error wins over a refused write earlier in the list", () => {
    expect(routeOrderSaveProblem([{ error: null, data: [] }, { error: { message: "boom" }, data: null }])).toBe("boom");
  });

  it("treats a write that returned no row as not saved", () => {
    expect(routeOrderSaveProblem([saved, { error: null, data: [] }])).toBe(ROUTE_ORDER_NOT_SAVED);
    expect(routeOrderSaveProblem([{ error: null, data: null }, saved])).toBe(ROUTE_ORDER_NOT_SAVED);
  });

  it("is quiet when every write returned its row", () => {
    expect(routeOrderSaveProblem([saved, { error: null, data: [{ id: "b" }] }])).toBeNull();
    expect(routeOrderSaveProblem([])).toBeNull();
  });
});
