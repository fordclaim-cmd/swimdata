import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * JB-08. A job made by converting a quote wrote no "created" activity row for
 * the job: the quote page logged only its own "updated" row, and the new-quote
 * form logged nothing. No database trigger records creates, so the insert that
 * brings the job into existence has to log it. The quote page's conversion has
 * no unmarked e2e (its test is marked for XC-02), so this is its gate.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string): string => readFileSync(path.resolve(HERE, "../../..", rel), "utf8");

const JOB_CREATED_LOG = /logActivity\(\{\s*action: "created",\s*entityType: "job",\s*entityId: job\.id/;

describe("Convert to Job logs the job it creates", () => {
  for (const file of ["src/pages/QuoteDetail.tsx", "src/pages/QuoteCreate.tsx"]) {
    it(file, () => {
      const src = read(file);
      const insertAt = src.indexOf('from("jobs").insert(');
      expect(insertAt, `${file} no longer inserts a job`).toBeGreaterThan(-1);
      expect(JOB_CREATED_LOG.test(src.slice(insertAt)), `${file} creates a job without a "created" activity row`).toBe(true);
    });
  }
});
