/**
 * Mirror of the pool_profiles volume trigger (public.pool_profile_volume_gal /
 * public.spa_volume_gal). Keep both in sync — the database is the source of truth.
 */
export type ProfileShape =
  | "rectangle"
  | "clipped_corner"
  | "freeform"
  | "kidney"
  | "l_shape"
  | "other";

/** Gallons per cubic foot by shape family. */
export const STRAIGHT_SIDED_FACTOR = 7.5;
export const FREEFORM_FACTOR = 6.7;
const STRAIGHT_SIDED: ProfileShape[] = ["rectangle", "clipped_corner", "l_shape"];

export interface ProfileDims {
  shape: ProfileShape | null;
  lengthFt: number | null;
  widthFt: number | null;
  shallowDepthFt: number | null;
  deepDepthFt: number | null;
}

export interface SpaDims {
  spaPresent: boolean;
  spaLengthFt: number | null;
  spaWidthFt: number | null;
  spaDepthFt: number | null;
}

const missing = (...vals: (number | null | undefined)[]) => vals.some((v) => v == null);

/** Truncate down to the nearest step so a volume is never overstated. */
const toStep = (raw: number, step: number): number => Math.floor(raw / step) * step;

export function computedVolumeGal(dims: ProfileDims): number | null {
  const { shape, lengthFt, widthFt, shallowDepthFt, deepDepthFt } = dims;
  if (!shape || missing(lengthFt, widthFt, shallowDepthFt, deepDepthFt)) return null;
  const averageDepth = ((shallowDepthFt as number) + (deepDepthFt as number)) / 2;
  const factor = STRAIGHT_SIDED.includes(shape) ? STRAIGHT_SIDED_FACTOR : FREEFORM_FACTOR;
  const raw = (lengthFt as number) * (widthFt as number) * averageDepth * factor;
  if (raw <= 0) return null;
  return toStep(raw, 100);
}

export function computedSpaVolumeGal(dims: SpaDims): number | null {
  const { spaPresent, spaLengthFt, spaWidthFt, spaDepthFt } = dims;
  if (!spaPresent || missing(spaLengthFt, spaWidthFt, spaDepthFt)) return null;
  const raw =
    (spaLengthFt as number) * (spaWidthFt as number) * (spaDepthFt as number) * STRAIGHT_SIDED_FACTOR;
  if (raw <= 0) return null;
  return toStep(raw, 50);
}