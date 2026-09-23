/**
 * XC-27. The iOS app ignores a bare <a download>, so every CSV export that
 * clicked one of its own did nothing there. They all go through saveCsv in
 * src/lib/save-file.ts now; this keeps a new one from creeping back in.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

describe("CSV exporters", () => {
  const HERE = path.dirname(fileURLToPath(import.meta.url));
  const SRC = path.resolve(HERE, "../..");

  function walk(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) {
        if (name !== "__tests__") walk(full, out);
      } else if (/\.tsx?$/.test(name) && !/\.test\./.test(name)) {
        out.push(full);
      }
    }
    return out;
  }

  it("no screen clicks a bare <a download> of its own; they go through save-file", () => {
    const offenders = walk(SRC)
      .filter((f) => !f.endsWith(path.join("lib", "save-file.ts")))
      .filter((f) => /\.download = /.test(readFileSync(f, "utf8")))
      .map((f) => path.relative(SRC, f));
    expect(offenders).toEqual([]);
  });
});
