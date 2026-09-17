import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { JOB_ACTION_UNAVAILABLE } from "../job-action-reasons";

/**
 * JB-14. The job form's "Save and..." menu offered Create Another, Email
 * Booking Confirmation and Text Booking Confirmation, and all three ran the
 * plain save: nothing was ever sent, and Create Another went to the Jobs list.
 * The confirmations are now shown disabled with the same reasons the job page
 * gives, from one module, and Create Another asks the save for a new form.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(path.resolve(HERE, "../../../..", rel), "utf8");

describe("job action reasons", () => {
  it("keeps the wording the job page has always shown", () => {
    expect(JOB_ACTION_UNAVAILABLE.text_confirmation).toBe("This app doesn't send SMS.");
    expect(JOB_ACTION_UNAVAILABLE.email_confirmation).toBe("There's no booking-confirmation template for jobs yet.");
  });

  it("the job page and the job form both read them from one place", () => {
    for (const file of ["src/pages/JobDetail.tsx", "src/pages/JobCreate.tsx"]) {
      expect(read(file), file).toMatch(/import \{ JOB_ACTION_UNAVAILABLE \} from "@\/components\/job\/job-action-reasons"/);
    }
  });

  it("no job form control hands its click event to handleSave", () => {
    const src = read("src/pages/JobCreate.tsx");
    expect(src).not.toContain("onClick={handleSave}");
    expect(src).toContain('handleSave({ next: "another" })');
  });
});
