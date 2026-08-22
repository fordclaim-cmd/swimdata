import { describe, expect, it } from "vitest";
import { computedSpaVolumeGal, computedVolumeGal } from "../profileVolume";

describe("computedVolumeGal", () => {
  it("returns 13,900 gal for a 14 x 28 clipped_corner, 3.5 shallow / 6 deep", () => {
    expect(
      computedVolumeGal({
        shape: "clipped_corner",
        lengthFt: 28,
        widthFt: 14,
        shallowDepthFt: 3.5,
        deepDepthFt: 6,
      }),
    ).toBe(13900);
  });

  it("uses the 6.7 factor for freeform shapes", () => {
    expect(
      computedVolumeGal({
        shape: "freeform",
        lengthFt: 28,
        widthFt: 14,
        shallowDepthFt: 3.5,
        deepDepthFt: 6,
      }),
    ).toBe(12400);
  });

  it("never guesses when a dimension is missing", () => {
    expect(
      computedVolumeGal({
        shape: "rectangle",
        lengthFt: 28,
        widthFt: null,
        shallowDepthFt: 3.5,
        deepDepthFt: 6,
      }),
    ).toBeNull();
  });
});

describe("computedSpaVolumeGal", () => {
  it("rounds spa volume down to the nearest 50 gal", () => {
    expect(
      computedSpaVolumeGal({ spaPresent: true, spaLengthFt: 7, spaWidthFt: 7, spaDepthFt: 3 }),
    ).toBe(1100);
  });

  it("is null when no spa is present", () => {
    expect(
      computedSpaVolumeGal({ spaPresent: false, spaLengthFt: 7, spaWidthFt: 7, spaDepthFt: 3 }),
    ).toBeNull();
  });
});