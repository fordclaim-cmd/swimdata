/** Pipe velocity ceilings and internal areas. No magic numbers in lib/. */

/** Max safe water velocity, feet per second. */
export const MAX_SUCTION_VELOCITY_FPS = 6;
export const MAX_RETURN_VELOCITY_FPS = 8;

/** Warning threshold as a fraction of the max before it becomes critical. */
export const VELOCITY_WARN_FRACTION = 0.9;

/** gpm = fps * area(sq in) * this. (7.48 gal/cuft / 144 sqin/sqft * 60 s/min) */
export const GPM_PER_FPS_PER_SQIN = 3.117;

/** Internal diameter in inches by nominal pipe size, Schedule 40 PVC. */
export const SCH40_ID_INCHES: Record<string, number> = {
  "1.5": 1.59,
  "2": 2.047,
  "2.5": 2.445,
  "3": 3.042,
  "4": 3.998,
};

/** Internal diameter in inches by nominal pipe size, Schedule 80 PVC. */
export const SCH80_ID_INCHES: Record<string, number> = {
  "1.5": 1.5,
  "2": 1.913,
  "2.5": 2.29,
  "3": 2.864,
  "4": 3.786,
};

/** Flex PVC runs slightly tighter than Sch40. */
export const FLEX_ID_INCHES: Record<string, number> = {
  "1.5": 1.55,
  "2": 2.0,
  "2.5": 2.4,
  "3": 3.0,
  "4": 3.95,
};

export const NOMINAL_PIPE_SIZES = [1.5, 2, 2.5, 3, 4] as const;