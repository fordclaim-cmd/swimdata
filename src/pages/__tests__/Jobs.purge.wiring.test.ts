import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * JB-11. Delete Forever removed each linked photo's original file and left its
 * visit_photos row, on the belief that photo rows cascade with the job. They do
 * not (visit_photos.job_id has no foreign key), so the property gallery showed a
 * broken image, and the d320/d1200 derivatives were never touched.
 *
 * src/lib/__tests__/job-purge.test.ts covers the helpers; this checks the trash
 * handler still uses them, so reverting the handler fails `npm run test` too and
 * not only the e2e.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const JOBS = readFileSync(path.resolve(HERE, "../Jobs.tsx"), "utf8");

function bulkDeleteHandler(): string {
  const start = JOBS.indexOf("const handleBulkDeleteJobs = async");
  const end = JOBS.indexOf("const handleRestoreJobs = async", start);
  expect(start, "Jobs.tsx no longer has handleBulkDeleteJobs").toBeGreaterThan(-1);
  expect(end, "handleRestoreJobs no longer follows handleBulkDeleteJobs, so the handler cannot be cut out").toBeGreaterThan(start);
  return JOBS.slice(start, end);
}

describe("Jobs trash Delete Forever takes the job's photos with it", () => {
  it("deletes the photo rows from the base table and reads back what went", () => {
    expect(bulkDeleteHandler()).toMatch(/\.from\("visit_photos"\)\s*\.delete\(\)[\s\S]*?\.select\("id, storage_path"\)/);
  });

  it("narrows to the jobs the delete removed, and sweeps the original and both derivatives", () => {
    const handler = bulkDeleteHandler();
    expect(handler).toContain("photosOfDeletedJobs(");
    expect(handler).toContain("photoStorageObjects(");
  });

  it("no longer hands each photo_url straight to the storage sweep", () => {
    expect(bulkDeleteHandler()).not.toMatch(/\.map\(\s*\(?\s*\w+\s*\)?\s*=>\s*\w+\.photo_url\s*\)/);
  });
});
