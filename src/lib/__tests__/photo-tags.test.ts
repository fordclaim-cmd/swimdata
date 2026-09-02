import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  PHOTO_PHASES,
  PHOTO_TAGS,
  isPhotoPhase,
  normalizePhotoPhase,
  photoPhaseLabel,
} from "../photo-tags";

/**
 * ONE VOCABULARY FOR visit_photos.phase, PINNED FROM BOTH ENDS.
 *
 * The column's CHECK lives in a migration file; the list the screens offer
 * lives in src/lib/photo-tags.ts. They drifted apart once already -- three
 * app-side spellings against a five-value CHECK -- and the result was that no
 * tagged photo was ever stored. This test reads the migration and asserts the
 * two lists are identical, so a change to either without the other fails here
 * instead of in a technician's upload.
 */
const HERE = path.dirname(fileURLToPath(import.meta.url));
const MIGRATION = path.resolve(
  HERE,
  "../../../supabase/migrations/20260902123000_visit_photos_phase_one_vocabulary.sql",
);

function checkValuesFromMigration(): string[] {
  const sql = readFileSync(MIGRATION, "utf8");
  const start = sql.indexOf("add constraint visit_photos_phase_check");
  expect(start).toBeGreaterThan(-1);
  const body = sql.slice(start);
  const end = body.indexOf("]));");
  expect(end).toBeGreaterThan(-1);
  return Array.from(body.slice(0, end).matchAll(/'([a-z_]+)'::text/g), (m) => m[1]);
}

describe("photo tag vocabulary", () => {
  it("every offered tag is a value the column accepts, and every value is offered", () => {
    const offered = PHOTO_TAGS.map((t) => t.value);
    expect(new Set(offered).size).toBe(offered.length);
    expect(new Set(PHOTO_TAGS.map((t) => t.label)).size).toBe(PHOTO_TAGS.length);
    expect([...offered].sort()).toEqual([...PHOTO_PHASES].sort());
  });

  it("matches the CHECK constraint in the migration file exactly", () => {
    expect(checkValuesFromMigration()).toEqual([...PHOTO_PHASES]);
  });

  it("maps every label the screens show onto its own value", () => {
    for (const tag of PHOTO_TAGS) {
      expect(normalizePhotoPhase(tag.label)).toBe(tag.value);
      expect(normalizePhotoPhase(tag.value)).toBe(tag.value);
      expect(photoPhaseLabel(tag.value)).toBe(tag.label);
    }
  });

  it("maps every spelling the app used to write onto an accepted value", () => {
    // LocationDetail wrote these (label.toLowerCase().replace(/ /g, "_")).
    expect(normalizePhotoPhase("before_and_after")).toBe("other");
    expect(normalizePhotoPhase("equipment")).toBe("equipment");
    expect(normalizePhotoPhase("water_condition")).toBe("water_condition");
    // Photos / PhotoCaptureBar wrote the labels verbatim.
    for (const legacy of ["Before & After", "Equipment", "Water Condition", "Repair", "General", "Issue"]) {
      const v = normalizePhotoPhase(legacy);
      expect(isPhotoPhase(v)).toBe(true);
    }
    expect(normalizePhotoPhase("Before & After")).toBe("other");
    expect(normalizePhotoPhase("General")).toBe("other");
    expect(normalizePhotoPhase("  Water Condition ")).toBe("water_condition");
  });

  it("treats every 'no tag' spelling as untagged, never as a tag", () => {
    for (const none of [null, undefined, "", "   ", "none", "No tag", "untagged", "Untagged", "all"]) {
      expect(normalizePhotoPhase(none)).toBeNull();
    }
    expect(photoPhaseLabel(null)).toBe("");
    expect(photoPhaseLabel("untagged")).toBe("");
  });

  it("never returns a value outside the vocabulary, whatever it is given", () => {
    for (const weird of ["Pump Room", "before/after", "AFTER!!", "🙂", "drop table"]) {
      const v = normalizePhotoPhase(weird);
      expect(v === null || isPhotoPhase(v)).toBe(true);
    }
    expect(normalizePhotoPhase("Pump Room")).toBe("other");
    expect(normalizePhotoPhase("AFTER!!")).toBe("after");
  });
});

describe("no screen keeps a private tag list", () => {
  // PhotoLightbox kept its own title-cased list after the vocabulary was
  // unified, and wrote those labels straight into the column: the fourth
  // copy of a bug fixed three times. Any label literal outside the one
  // module is that bug coming back.
  it("the label literals live only in src/lib/photo-tags.ts", () => {
    const root = path.resolve(HERE, "../../");
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === "node_modules" || entry.name === "__tests__") continue;
          walk(full);
        } else if (/\.(ts|tsx)$/.test(entry.name) && !full.endsWith(path.join("lib", "photo-tags.ts"))) {
          const text = readFileSync(full, "utf8");
          if (/"(Before & After|Water Condition)"/.test(text)) offenders.push(path.relative(root, full));
        }
      }
    };
    walk(root);
    expect(offenders).toEqual([]);
  });
});
