import type { PoolDimensions, PoolShape } from "../types";

/** Gallons per cubic foot of water. */
export const GALLONS_PER_CUBIC_FOOT = 7.48052;

/** Surface-area multipliers by shape, applied to length x width. */
export const SHAPE_FACTOR: Record<PoolShape, number> = {
  rectangle: 1,
  geometric: 1,
  oval: 0.893,
  round: 0.785,
  kidney: 0.85,
  freeform: 0.85,
};

export function averageDepthFt(shallowFt: number | null, deepFt: number | null): number | null {
  if (shallowFt == null && deepFt == null) return null;
  if (shallowFt == null) return deepFt;
  if (deepFt == null) return shallowFt;
  return (shallowFt + deepFt) / 2;
}

export function surfaceAreaSqFt(dims: PoolDimensions): number | null {
  const factor = SHAPE_FACTOR[dims.shape];
  if (dims.shape === "round") {
    const d = dims.diameterFt ?? dims.lengthFt;
    if (!d) return null;
    return factor * d * d;
  }
  if (!dims.lengthFt || !dims.widthFt) return null;
  return factor * dims.lengthFt * dims.widthFt;
}

/** Returns null rather than guessing when a dimension is missing. */
export function poolVolumeGal(dims: PoolDimensions): number | null {
  const area = surfaceAreaSqFt(dims);
  const depth = averageDepthFt(dims.shallowDepthFt, dims.deepDepthFt);
  if (area == null || depth == null || area <= 0 || depth <= 0) return null;
  return Math.round(area * depth * GALLONS_PER_CUBIC_FOOT);
}