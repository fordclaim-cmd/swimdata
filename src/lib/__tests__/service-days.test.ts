import { describe, it, expect } from "vitest";
import { serviceDaysOf } from "@/lib/pool-data";

// The `locations` compat view picks ONE active route assignment per property
// (`ORDER BY created_at, id LIMIT 1`) and exposes its weekday as the scalar
// `day_of_week`. The service model is one row per weekday, so a 3x-weekly pool
// is three rows and the view admits to one of them. MEASURED on the volume
// tenant over assignments created before the E2E suite began churning them:
// 169 pools hold more than one active assignment and 274 service days are
// invisible through the view; a single technician loses 170 of their own days,
// 928 assignments collapsing to 758 rows.
//
// serviceDaysOf is the seam between "what the view says" and "what the route
// is". These cases pin the three inputs it has to survive: a live row with the
// embed, a row read back from the offline cache after the embed was flattened,
// and an old cached row that predates both and carries only the scalar.
describe("serviceDaysOf", () => {
  it("returns every day of a 3x-weekly pool from the embedded assignments", () => {
    expect(
      serviceDaysOf({
        day_of_week: 1,
        route_assignments: [{ day_of_week: 5 }, { day_of_week: 1 }, { day_of_week: 3 }],
      }),
    ).toEqual([1, 3, 5]);
  });

  it("prefers the embed over the view's collapsed scalar", () => {
    // The scalar is Monday because Monday's row is the oldest, not because
    // Monday is the only day. Trusting it here is exactly the defect.
    const days = serviceDaysOf({ day_of_week: 1, route_assignments: [{ day_of_week: 3 }] });
    expect(days).toEqual([3]);
  });

  it("de-duplicates and sorts, so two rows on one weekday are one appearance", () => {
    expect(
      serviceDaysOf({ day_of_week: 4, route_assignments: [{ day_of_week: 4 }, { day_of_week: 2 }, { day_of_week: 4 }] }),
    ).toEqual([2, 4]);
  });

  it("reads a flattened service_days list, which is what the offline cache stores", () => {
    expect(serviceDaysOf({ day_of_week: 1, service_days: [5, 1, 3] })).toEqual([1, 3, 5]);
  });

  it("falls back to the scalar for a cached row written before the day list existed", () => {
    // One day is a worse answer than three, but it is a far better answer than
    // none: an offline tech must still see a route.
    expect(serviceDaysOf({ day_of_week: 2 })).toEqual([2]);
  });

  it("keeps Sunday, which is 0 and must not be read as absent", () => {
    expect(serviceDaysOf({ day_of_week: 0 })).toEqual([0]);
    expect(serviceDaysOf({ day_of_week: 3, route_assignments: [{ day_of_week: 0 }, { day_of_week: 3 }] })).toEqual([0, 3]);
  });

  it("returns nothing for a pool with no route at all, rather than inventing Sunday", () => {
    // The view coalesces a missing assignment to 0, but a row that reaches here
    // with no day is unrouted -- putting it in the Sunday bucket would invent a
    // stop the tech does not have.
    expect(serviceDaysOf({ day_of_week: null, route_assignments: [] })).toEqual([]);
    expect(serviceDaysOf({})).toEqual([]);
    expect(serviceDaysOf(null)).toEqual([]);
    expect(serviceDaysOf(undefined)).toEqual([]);
  });

  it("ignores an embed whose days are all null instead of returning [null]", () => {
    expect(serviceDaysOf({ day_of_week: 2, route_assignments: [{ day_of_week: null }] })).toEqual([2]);
  });
});
