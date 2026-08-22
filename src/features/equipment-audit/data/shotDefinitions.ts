import type { ComponentKind, ShotDefinition } from "../types";

/** [code, title, instruction, kind, required, yields] */
type Row = [string, string, string, ComponentKind, boolean, string[]];

const ROWS: Row[] = [
  ["pad_wide", "Equipment pad — wide", "Stand back so the whole pad fits in frame.", "plumbing", true, ["layout"]],
  ["pad_plumbing", "Plumbing runs", "Show suction and return lines leaving the pad.", "plumbing", true, ["pipe_layout"]],
  ["suction_pipe", "Suction pipe size", "Get the printed pipe stamp in focus.", "plumbing", true, ["suction_pipe_inches", "pipe_material"]],
  ["return_pipe", "Return pipe size", "Get the printed pipe stamp on the return line.", "plumbing", true, ["return_pipe_inches"]],
  ["valves", "Valve configuration", "Show all diverter valves and their handles.", "plumbing", false, ["valve_config"]],
  ["pump_wide", "Pump — full unit", "Frame the whole pump, wet end to motor.", "pump", true, ["pump_present"]],
  ["pump_wetend_label", "Pump wet-end label", "Hold the phone square to the label, no glare.", "pump", true, ["brand", "model"]],
  ["pump_motor_plate", "Pump motor data plate", "Capture HP, volts, amps and RPM.", "pump", true, ["horsepower", "voltage", "amperage", "speed_type"]],
  ["pump_serial", "Pump serial number", "Fill the frame with the serial line only.", "pump", true, ["serial_number"]],
  ["pump_basket", "Pump basket", "Open the lid and shoot straight down.", "pump", false, ["condition"]],
  ["filter_wide", "Filter — full unit", "Frame the whole tank including the base.", "filter", true, ["filter_present"]],
  ["filter_label", "Filter label", "Capture model and square footage.", "filter", true, ["brand", "model", "filter_area_sqft", "filter_media"]],
  ["filter_serial", "Filter serial number", "Fill the frame with the serial line only.", "filter", true, ["serial_number"]],
  ["filter_gauge", "Pressure gauge", "Shoot the needle straight on, pump running.", "filter", true, ["pressure_psi"]],
  ["heater_wide", "Heater — full unit", "Frame the cabinet and its clearances.", "heater", false, ["heater_present"]],
  ["heater_plate", "Heater data plate", "Capture BTU input, gas type and model.", "heater", false, ["heater_btu", "brand", "model"]],
  ["heater_serial", "Heater serial number", "Fill the frame with the serial line only.", "heater", false, ["serial_number"]],
  ["salt_cell_label", "Salt cell label", "Capture the cell model and rated pool size.", "salt_cell", false, ["brand", "model", "rated_gallons"]],
  ["salt_controller", "Salt controller display", "Power on and show the display readout.", "salt_cell", false, ["output_pct", "salt_ppm"]],
  ["automation_panel", "Automation panel", "Open the door and shoot the board label.", "automation", false, ["brand", "model"]],
  ["electrical_subpanel", "Electrical sub-panel", "Show breakers and their labels.", "automation", false, ["breaker_sizes"]],
  ["cleaner", "Pool cleaner", "Photograph the cleaner and its label.", "cleaner", false, ["brand", "model"]],
  ["pool_wide", "Pool — full view", "Stand at a corner so both ends are visible.", "pool", true, ["shape"]],
  ["pool_length", "Pool length measurement", "Lay the tape along the long edge and shoot the reading.", "pool", true, ["length_ft"]],
  ["pool_width", "Pool width measurement", "Lay the tape across the short edge and shoot the reading.", "pool", true, ["width_ft"]],
  ["pool_depth_markers", "Depth markers", "Capture both the shallow and deep depth markings.", "pool", true, ["shallow_depth_ft", "deep_depth_ft"]],
];

export const SHOT_DEFINITIONS: ShotDefinition[] = ROWS.map(
  ([code, title, instruction, kind, required, yields]) => ({
    code,
    title,
    instruction,
    kind,
    required,
    yields,
  }),
);

export const SHOT_COUNT = SHOT_DEFINITIONS.length;

export const REQUIRED_SHOT_CODES = SHOT_DEFINITIONS.filter((s) => s.required).map((s) => s.code);

export function shotsForKind(kind: ComponentKind): ShotDefinition[] {
  return SHOT_DEFINITIONS.filter((s) => s.kind === kind);
}

export function findShot(code: string): ShotDefinition | undefined {
  return SHOT_DEFINITIONS.find((s) => s.code === code);
}