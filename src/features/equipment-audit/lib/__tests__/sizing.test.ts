import { describe, expect, it } from "vitest";
import { poolVolumeGal, surfaceAreaSqFt } from "../volume";
import {
  actualTurnoverHours,
  computeSizing,
  filterCapacityGpm,
  filterRateGpmPerSqFt,
  heaterRiseDegFPerHour,
  pipeAreaSqIn,
  pipeIdInches,
  requiredFlowGpm,
  velocityFps,
} from "../sizing";
import { generateFlags } from "../flags";

describe("volume", () => {
  it("computes a rectangle pool", () => {
    const v = poolVolumeGal({
      shape: "rectangle",
      lengthFt: 30,
      widthFt: 15,
      shallowDepthFt: 3,
      deepDepthFt: 6,
    });
    expect(v).toBe(15148);
  });

  it("returns null when a dimension is missing", () => {
    expect(
      poolVolumeGal({
        shape: "rectangle",
        lengthFt: 30,
        widthFt: null,
        shallowDepthFt: 3,
        deepDepthFt: 6,
      }),
    ).toBeNull();
  });

  it("applies a shape factor for freeform pools", () => {
    const area = surfaceAreaSqFt({
      shape: "freeform",
      lengthFt: 30,
      widthFt: 15,
      shallowDepthFt: 3,
      deepDepthFt: 6,
    });
    expect(area).toBeCloseTo(382.5, 1);
  });
});

describe("sizing", () => {
  it("derives required flow from turnover", () => {
    expect(requiredFlowGpm(16000, 8)).toBe(33.3);
    expect(requiredFlowGpm(null, 8)).toBeNull();
  });

  it("derives actual turnover from flow", () => {
    expect(actualTurnoverHours(16000, 40)).toBe(6.7);
  });

  it("uses the pipe ID table, not nominal size", () => {
    expect(pipeIdInches(2, "pvc_sch40")).toBe(2.047);
    expect(pipeIdInches(2, "pvc_sch80")).toBe(1.913);
    expect(pipeIdInches(5, "pvc_sch40")).toBeNull();
  });

  it("computes velocity from flow and pipe area", () => {
    const area = pipeAreaSqIn(pipeIdInches(2, "pvc_sch40"));
    expect(velocityFps(60, area)).toBeCloseTo(5.8, 1);
  });

  it("rates filters per media", () => {
    expect(filterCapacityGpm("cartridge", 420)).toBe(157.5);
    expect(filterRateGpmPerSqFt(60, 420)).toBe(0.14);
  });

  it("computes heater temperature rise", () => {
    expect(heaterRiseDegFPerHour(400000, 16000)).toBeCloseTo(3, 1);
  });
});

const OVERSPEC = {
  volumeGal: 16000,
  turnoverHours: 8,
  pumpFlowGpm: 100,
  suctionPipeInches: 1.5,
  returnPipeInches: 1.5,
  pipeMaterial: "pvc_sch40",
  filterMedia: "cartridge",
  filterAreaSqFt: 100,
  heaterBtu: 400000,
} as const;

describe("flags", () => {
  it("flags an over-pumped, undersized system", () => {
    const result = computeSizing({ ...OVERSPEC });
    const codes = generateFlags({ ...OVERSPEC }, result).map((f) => f.code);
    expect(codes).toContain("suction_velocity");
    expect(codes).toContain("return_velocity");
    expect(codes).toContain("filter_overrate");
    expect(codes).toContain("pump_over_system_ceiling");
  });

  it("returns no flags for a correctly sized system", () => {
    const input = {
      ...OVERSPEC,
      pumpFlowGpm: 40,
      suctionPipeInches: 2.5,
      returnPipeInches: 2,
      filterAreaSqFt: 420,
    };
    expect(generateFlags(input, computeSizing(input))).toHaveLength(0);
  });

  it("skips flags when inputs are unknown", () => {
    const input = { ...OVERSPEC, pumpFlowGpm: null, volumeGal: null, filterMedia: null };
    expect(generateFlags(input, computeSizing(input))).toHaveLength(0);
  });
});