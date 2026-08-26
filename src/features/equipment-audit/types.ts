/** Equipment Audit module — shared types. Pure type declarations only. */

export type ComponentKind =
  | "pump"
  | "filter"
  | "heater"
  | "salt_cell"
  | "automation"
  | "cleaner"
  | "plumbing"
  | "pool";

export type FilterMedia = "cartridge" | "sand" | "de";

export type PoolShape = "rectangle" | "oval" | "round" | "kidney" | "freeform" | "geometric";

export type PipeMaterial = "pvc_sch40" | "pvc_sch80" | "flex";

export type AuditStatus = "draft" | "in_review" | "finalized";

export type Confidence = "high" | "medium" | "low";

/** A single extracted value plus its provenance. Never store a bare value. */
export interface ExtractedField<T = string> {
  key: string;
  value: T | null;
  confidence: Confidence;
  /** 0..1 model score backing `confidence`. */
  score: number;
  /** id of the audit photo the value was read from. */
  sourcePhotoId: string | null;
  /** true once a tech has explicitly confirmed or corrected the value. */
  confirmed: boolean;
  correctedValue?: T | null;
}

export interface ShotDefinition {
  code: string;
  title: string;
  instruction: string;
  kind: ComponentKind;
  required: boolean;
  /** Fields this shot is expected to yield. */
  yields: string[];
}

export interface PoolDimensions {
  shape: PoolShape;
  lengthFt: number | null;
  widthFt: number | null;
  diameterFt?: number | null;
  shallowDepthFt: number | null;
  deepDepthFt: number | null;
}

export interface SystemInput {
  volumeGal: number | null;
  turnoverHours: number;
  pumpFlowGpm: number | null;
  suctionPipeInches: number | null;
  returnPipeInches: number | null;
  pipeMaterial: PipeMaterial;
  filterMedia: FilterMedia | null;
  filterAreaSqFt: number | null;
  heaterBtu: number | null;
}

export interface SizingResult {
  requiredFlowGpm: number | null;
  actualTurnoverHours: number | null;
  suctionVelocityFps: number | null;
  returnVelocityFps: number | null;
  suctionCeilingGpm: number | null;
  returnCeilingGpm: number | null;
  filterRateGpmPerSqFt: number | null;
  filterCapacityGpm: number | null;
  heaterRiseDegFPerHour: number | null;
  systemCeilingGpm: number | null;
}

export type FlagSeverity = "critical" | "warning" | "info";

export interface Flag {
  code: string;
  severity: FlagSeverity;
  title: string;
  detail: string;
  component: ComponentKind;
}

export interface ForecastItem {
  component: ComponentKind;
  label: string;
  installedOn: string | null;
  expectedLifeYears: number;
  eolDate: string | null;
  remainingYears: number | null;
  /** 0..1 — fraction of expected life consumed. */
  lifeUsed: number | null;
}

export interface SerialPattern {
  id: string;
  brand: string;
  component: ComponentKind | null;
  pattern: string;
  /** Named capture groups drive decoding: year, year2, month, week, monthAlpha. */
  yearOffset: number | null;
  notes: string | null;
  priority: number;
}

export interface DecodedDate {
  date: string | null;
  year: number | null;
  month: number | null;
  patternId: string | null;
  confidence: Confidence;
}

export type EquipmentStatus = "active" | "superseded" | "removed";

/** An existing equipment row, reduced to the fields write-back reasons about. */
export interface EquipmentSnapshot {
  id: string;
  component: ComponentKind;
  status: EquipmentStatus;
  values: Record<string, string | null>;
}

/** A value the tech explicitly confirmed or corrected on the review screen. */
export interface ConfirmedValue {
  component: ComponentKind;
  fieldKey: string;
  value: string | null;
  sourcePhotoId: string | null;
}

export interface FieldChange {
  fieldName: string;
  oldValue: string | null;
  newValue: string | null;
  sourcePhotoId: string | null;
}

export type WriteBackOp =
  | {
      kind: "insert";
      component: ComponentKind;
      values: Record<string, string | null>;
      changes: FieldChange[];
      /** Set when this insert replaces a superseded row. */
      supersedesId: string | null;
    }
  | { kind: "supersede"; equipmentId: string; component: ComponentKind }
  | {
      kind: "verify";
      equipmentId: string;
      component: ComponentKind;
      patch: Record<string, string | null>;
      changes: FieldChange[];
    };

export interface WriteBackPlan {
  ops: WriteBackOp[];
  /** Fields skipped because the tech never confirmed them. */
  skippedUnconfirmed: number;
  /**
   * Confirmed fields the plan decided to write that public.equipment has no
   * column for, so they were dropped at the wire. Set by the write-back hook,
   * never by planWriteBack — the plan is schema-agnostic on purpose. Empty
   * (absent) once migration 20260815141240 reaches prod; see UNMAPPED_FIELDS.
   */
  unpersistedFields?: string[];
}