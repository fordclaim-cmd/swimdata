// Guards the augmentation in ../writable-views.ts against silent rot.
//
// That file hand-supplies Insert/Update types for views the Supabase generator
// omits, because the generator only looks at `is_insertable_into` and misses
// views made writable by an INSTEAD OF trigger. An augmentation that shadows a
// generated type is exactly the kind of thing that keeps compiling long after it
// has stopped being true, so the two facts it depends on are asserted here.

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import url from "node:url";
import { TRIGGER_WRITABLE_VIEWS } from "../writable-views";

const HERE = path.dirname(url.fileURLToPath(import.meta.url));
const TYPES = fs.readFileSync(path.join(HERE, "..", "types.ts"), "utf8");

/**
 * Slice out one `Views` entry from the generated file by brace depth. Cheap and
 * exact enough: the generator's indentation is machine-stable.
 */
function viewBlock(name: string): string | null {
  const viewsAt = TYPES.indexOf("\n    Views: {");
  const fnsAt = TYPES.indexOf("\n    Functions: {", viewsAt);
  if (viewsAt === -1 || fnsAt === -1) throw new Error("could not locate the Views section of types.ts");
  const views = TYPES.slice(viewsAt, fnsAt);

  const start = views.indexOf(`\n      ${name}: {`);
  if (start === -1) return null;

  let depth = 0;
  for (let i = views.indexOf("{", start); i < views.length; i++) {
    if (views[i] === "{") depth++;
    else if (views[i] === "}") {
      depth--;
      if (depth === 0) return views.slice(start, i + 1);
    }
  }
  throw new Error(`unbalanced braces reading view \`${name}\``);
}

describe("trigger-writable view augmentation", () => {
  it("lists at least one view (an empty list means the augmentation is dead code)", () => {
    expect(TRIGGER_WRITABLE_VIEWS.length).toBeGreaterThan(0);
  });

  for (const name of TRIGGER_WRITABLE_VIEWS) {
    it(`\`${name}\` is still emitted as a view in types.ts`, () => {
      expect(viewBlock(name)).not.toBeNull();
    });

    it(`\`${name}\` still has NO generated Insert -- otherwise delete the augmentation`, () => {
      const block = viewBlock(name);
      expect(block).not.toBeNull();
      // If this fails, Supabase has learned about trigger-updatable views. The
      // hand-written Insert in writable-views.ts is then shadowing a real,
      // more accurate generated one and must be removed, not updated.
      expect(block).not.toMatch(/^\s+Insert: \{/m);
    });
  }
});
