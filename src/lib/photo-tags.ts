/**
 * THE photo tag vocabulary. One list; three former spellings.
 *
 * visit_photos.phase is CHECK-constrained to exactly these values (migration
 * 20260902123000_visit_photos_phase_one_vocabulary.sql). Before this module
 * existed, LocationDetail wrote `before_and_after` / `water_condition`,
 * Photos and PhotoCaptureBar wrote the title-cased labels ("Before & After",
 * "Water Condition") straight into the column, and the column accepted
 * neither -- so no tagged photo was ever stored, and every tag attempt was a
 * 23514 wearing an "Upload failed" toast.
 *
 * Rules:
 *   - VALUES are what is stored and filtered on; LABELS are what people see.
 *     Never compare a stored value to a label.
 *   - Every write path runs the user's choice through normalizePhotoPhase(),
 *     so a stale offline-outbox item or an older client cannot reach the
 *     column with a spelling it refuses.
 *   - null means untagged. It is not a tag and never appears in PHOTO_TAGS.
 *   - src/lib/__tests__/photo-tags.test.ts pins PHOTO_PHASES to the CHECK in
 *     the migration file. Change both or neither.
 */
export const PHOTO_PHASES = [
  "before",
  "after",
  "issue",
  "equipment",
  "water_condition",
  "repair",
  "other",
] as const;

export type PhotoPhase = (typeof PHOTO_PHASES)[number];

export interface PhotoTag {
  readonly value: PhotoPhase;
  readonly label: string;
}

export const PHOTO_TAGS: ReadonlyArray<PhotoTag> = [
  { value: "before", label: "Before" },
  { value: "after", label: "After" },
  { value: "issue", label: "Issue" },
  { value: "equipment", label: "Equipment" },
  { value: "water_condition", label: "Water Condition" },
  { value: "repair", label: "Repair" },
  { value: "other", label: "General" },
];

/** Inputs that mean "no tag", after normalisation. */
const UNTAGGED = new Set(["", "none", "no_tag", "untagged", "all", "null", "undefined"]);

/** Spellings the app has written historically, mapped onto the vocabulary. */
const ALIASES: Readonly<Record<string, PhotoPhase>> = {
  general: "other",
  misc: "other",
  water: "water_condition",
  // A single photo is not both. The old combined tag asserted nothing about
  // which side of the work it shows, so it lands in the bucket that asserts
  // nothing either, rather than guessing "before".
  before_and_after: "other",
};

function normalizeKey(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

export function isPhotoPhase(value: unknown): value is PhotoPhase {
  return typeof value === "string" && (PHOTO_PHASES as readonly string[]).includes(value);
}

/**
 * Map any spelling a screen, an outbox item or an older client might carry
 * onto a value the column accepts. Untagged inputs return null; a spelling
 * nobody recognises returns "other" -- the photo WAS tagged, we just cannot
 * say with what, and losing the tag entirely would be the bigger lie.
 */
export function normalizePhotoPhase(input: string | null | undefined): PhotoPhase | null {
  if (input == null) return null;
  const key = normalizeKey(String(input));
  if (UNTAGGED.has(key)) return null;
  if (isPhotoPhase(key)) return key;
  if (key in ALIASES) return ALIASES[key];
  return "other";
}

/** The label people see for a stored value. "" for untagged. */
export function photoPhaseLabel(phase: string | null | undefined): string {
  const value = normalizePhotoPhase(phase);
  if (!value) return "";
  return PHOTO_TAGS.find((t) => t.value === value)?.label ?? value;
}
