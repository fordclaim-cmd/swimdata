import {
  MAX_RETURN_VELOCITY_FPS,
  MAX_SUCTION_VELOCITY_FPS,
  VELOCITY_WARN_FRACTION,
} from "../constants/pipeLimits";
import { FILTER_RATE_WARN_FRACTION, MAX_FILTER_RATE_GPM_PER_SQFT } from "../constants/filterRates";
import type { Flag, SizingResult, SystemInput } from "../types";

function velocityFlag(
  value: number | null,
  max: number,
  code: string,
  label: string,
): Flag | null {
  if (value == null) return null;
  if (value > max) {
    return {
      code,
      severity: "critical",
      title: `${label} velocity over limit`,
      detail: `${value} ft/s exceeds the ${max} ft/s ceiling. Expect noise, cavitation risk and premature wear.`,
      component: "plumbing",
    };
  }
  if (value > max * VELOCITY_WARN_FRACTION) {
    return {
      code: `${code}_near`,
      severity: "warning",
      title: `${label} velocity near limit`,
      detail: `${value} ft/s is within ${Math.round((1 - VELOCITY_WARN_FRACTION) * 100)}% of the ${max} ft/s ceiling.`,
      component: "plumbing",
    };
  }
  return null;
}

function turnoverFlags(input: SystemInput, r: SizingResult): Flag[] {
  if (r.actualTurnoverHours == null) return [];
  if (r.actualTurnoverHours > input.turnoverHours) {
    return [
      {
        code: "turnover_slow",
        severity: "warning",
        title: "Turnover slower than target",
        detail: `Full turnover takes ${r.actualTurnoverHours} h against a ${input.turnoverHours} h target. Increase run time or flow.`,
        component: "pump",
      },
    ];
  }
  return [];
}

function filterFlags(input: SystemInput, r: SizingResult): Flag[] {
  if (!input.filterMedia || r.filterRateGpmPerSqFt == null) return [];
  const max = MAX_FILTER_RATE_GPM_PER_SQFT[input.filterMedia];
  if (r.filterRateGpmPerSqFt > max) {
    return [
      {
        code: "filter_overrate",
        severity: "critical",
        title: "Filter undersized for pump",
        detail: `${r.filterRateGpmPerSqFt} gpm/sq ft exceeds the ${max} gpm/sq ft limit for ${input.filterMedia}. Media will channel and short-cycle.`,
        component: "filter",
      },
    ];
  }
  if (r.filterRateGpmPerSqFt > max * FILTER_RATE_WARN_FRACTION) {
    return [
      {
        code: "filter_near_limit",
        severity: "warning",
        title: "Filter near rated capacity",
        detail: `${r.filterRateGpmPerSqFt} gpm/sq ft against a ${max} gpm/sq ft limit.`,
        component: "filter",
      },
    ];
  }
  return [];
}

function pumpCeilingFlag(input: SystemInput, r: SizingResult): Flag[] {
  if (input.pumpFlowGpm == null || r.systemCeilingGpm == null) return [];
  if (input.pumpFlowGpm <= r.systemCeilingGpm) return [];
  return [
    {
      code: "pump_over_system_ceiling",
      severity: "critical",
      title: "Pump outruns the system",
      detail: `Pump moves ${input.pumpFlowGpm} gpm but the system tops out at ${r.systemCeilingGpm} gpm.`,
      component: "pump",
    },
  ];
}

/** Deterministic: same inputs always produce the same flags, in the same order. */
export function generateFlags(input: SystemInput, r: SizingResult): Flag[] {
  return [
    velocityFlag(r.suctionVelocityFps, MAX_SUCTION_VELOCITY_FPS, "suction_velocity", "Suction"),
    velocityFlag(r.returnVelocityFps, MAX_RETURN_VELOCITY_FPS, "return_velocity", "Return"),
    ...pumpCeilingFlag(input, r),
    ...filterFlags(input, r),
    ...turnoverFlags(input, r),
  ].filter((f): f is Flag => f !== null);
}

export const SEVERITY_RANK = { critical: 0, warning: 1, info: 2 } as const;

export function sortFlags(flags: Flag[]): Flag[] {
  return [...flags].sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
}