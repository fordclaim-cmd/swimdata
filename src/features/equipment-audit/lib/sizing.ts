import {
  FLEX_ID_INCHES,
  GPM_PER_FPS_PER_SQIN,
  MAX_RETURN_VELOCITY_FPS,
  MAX_SUCTION_VELOCITY_FPS,
  SCH40_ID_INCHES,
  SCH80_ID_INCHES,
} from "../constants/pipeLimits";
import { MAX_FILTER_RATE_GPM_PER_SQFT, MINUTES_PER_HOUR } from "../constants/filterRates";
import type { FilterMedia, PipeMaterial, SizingResult, SystemInput } from "../types";

const ID_TABLE: Record<PipeMaterial, Record<string, number>> = {
  pvc_sch40: SCH40_ID_INCHES,
  pvc_sch80: SCH80_ID_INCHES,
  flex: FLEX_ID_INCHES,
};

export function pipeIdInches(nominal: number | null, material: PipeMaterial): number | null {
  if (nominal == null) return null;
  return ID_TABLE[material][String(nominal)] ?? null;
}

export function pipeAreaSqIn(idInches: number | null): number | null {
  if (idInches == null || idInches <= 0) return null;
  return Math.PI * (idInches / 2) ** 2;
}

/** Flow required to turn the pool over once in `turnoverHours`. */
export function requiredFlowGpm(volumeGal: number | null, turnoverHours: number): number | null {
  if (!volumeGal || turnoverHours <= 0) return null;
  return round1(volumeGal / (turnoverHours * MINUTES_PER_HOUR));
}

/** Hours to turn the pool over at the pump's actual flow. */
export function actualTurnoverHours(volumeGal: number | null, flowGpm: number | null): number | null {
  if (!volumeGal || !flowGpm || flowGpm <= 0) return null;
  return round1(volumeGal / (flowGpm * MINUTES_PER_HOUR));
}

export function velocityFps(flowGpm: number | null, areaSqIn: number | null): number | null {
  if (!flowGpm || !areaSqIn || areaSqIn <= 0) return null;
  return round1(flowGpm / (areaSqIn * GPM_PER_FPS_PER_SQIN));
}

/** Max flow the pipe can carry without exceeding its velocity ceiling. */
export function pipeCeilingGpm(areaSqIn: number | null, maxFps: number): number | null {
  if (!areaSqIn || areaSqIn <= 0) return null;
  return round1(areaSqIn * GPM_PER_FPS_PER_SQIN * maxFps);
}

export function filterRateGpmPerSqFt(flowGpm: number | null, areaSqFt: number | null): number | null {
  if (!flowGpm || !areaSqFt || areaSqFt <= 0) return null;
  return round2(flowGpm / areaSqFt);
}

export function filterCapacityGpm(media: FilterMedia | null, areaSqFt: number | null): number | null {
  if (!media || !areaSqFt || areaSqFt <= 0) return null;
  return round1(areaSqFt * MAX_FILTER_RATE_GPM_PER_SQFT[media]);
}

/** Degrees F the heater can add to the whole body of water per hour. */
export function heaterRiseDegFPerHour(btu: number | null, volumeGal: number | null): number | null {
  if (!btu || !volumeGal || volumeGal <= 0) return null;
  return round2(btu / (volumeGal * BTU_PER_GAL_PER_DEG_F));
}

/** 1 gallon of water = 8.34 lb; 1 BTU raises 1 lb by 1 degF. */
export const BTU_PER_GAL_PER_DEG_F = 8.34;

export function computeSizing(input: SystemInput): SizingResult {
  const suctionArea = pipeAreaSqIn(pipeIdInches(input.suctionPipeInches, input.pipeMaterial));
  const returnArea = pipeAreaSqIn(pipeIdInches(input.returnPipeInches, input.pipeMaterial));
  const suctionCeilingGpm = pipeCeilingGpm(suctionArea, MAX_SUCTION_VELOCITY_FPS);
  const returnCeilingGpm = pipeCeilingGpm(returnArea, MAX_RETURN_VELOCITY_FPS);
  const capacity = filterCapacityGpm(input.filterMedia, input.filterAreaSqFt);
  const ceilings = [suctionCeilingGpm, returnCeilingGpm, capacity].filter(
    (v): v is number => v != null,
  );

  return {
    requiredFlowGpm: requiredFlowGpm(input.volumeGal, input.turnoverHours),
    actualTurnoverHours: actualTurnoverHours(input.volumeGal, input.pumpFlowGpm),
    suctionVelocityFps: velocityFps(input.pumpFlowGpm, suctionArea),
    returnVelocityFps: velocityFps(input.pumpFlowGpm, returnArea),
    suctionCeilingGpm,
    returnCeilingGpm,
    filterRateGpmPerSqFt: filterRateGpmPerSqFt(input.pumpFlowGpm, input.filterAreaSqFt),
    filterCapacityGpm: capacity,
    heaterRiseDegFPerHour: heaterRiseDegFPerHour(input.heaterBtu, input.volumeGal),
    systemCeilingGpm: ceilings.length ? Math.min(...ceilings) : null,
  };
}

function round1(n: number) {
  return Math.round(n * 10) / 10;
}
function round2(n: number) {
  return Math.round(n * 100) / 100;
}