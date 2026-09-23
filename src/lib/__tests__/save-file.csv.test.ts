/**
 * XC-27. Every CSV export built a blob URL and clicked a detached
 * <a download>, which iOS WKWebView ignores, so Download CSV did nothing in
 * the app. saveCsv hands the file to the share sheet on a native build and
 * keeps a plain download on the web, so a desktop browser never offers a
 * share dialog for a spreadsheet.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({ on: false }));
const writeFile = vi.hoisted(() => vi.fn(async () => ({ uri: "file:///cache/report.csv" })));
const shareNative = vi.hoisted(() => vi.fn(async () => {}));

vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => native.on } }));
vi.mock("@capacitor/filesystem", () => ({ Filesystem: { writeFile }, Directory: { Cache: "CACHE" } }));
vi.mock("@capacitor/share", () => ({ Share: { share: shareNative } }));

import { saveCsv } from "@/lib/save-file";

let clicks: HTMLAnchorElement[];
let webShare: ReturnType<typeof vi.fn>;

beforeEach(() => {
  clicks = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    clicks.push(this);
  });
  URL.createObjectURL = vi.fn(() => "blob:csv");
  URL.revokeObjectURL = vi.fn();
  webShare = vi.fn(async () => {});
  Object.assign(navigator, { share: webShare, canShare: () => true });
  writeFile.mockClear();
  shareNative.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
  native.on = false;
});

describe("saveCsv", () => {
  it("on the web, downloads through an anchor and never opens a share dialog", async () => {
    await expect(saveCsv("a,b\r\n1,2", "report.csv")).resolves.toBe(true);
    expect(clicks).toHaveLength(1);
    expect(clicks[0].download).toBe("report.csv");
    expect(webShare).not.toHaveBeenCalled();
  });

  it("in the native app, writes the file and opens the share sheet, with no anchor", async () => {
    native.on = true;
    await expect(saveCsv("a,b\r\n1,2", "report.csv")).resolves.toBe(true);
    expect(writeFile).toHaveBeenCalledTimes(1);
    expect(shareNative).toHaveBeenCalledTimes(1);
    expect(clicks).toHaveLength(0);
  });
});

describe("the job page and Reports", () => {
  const HERE = path.dirname(fileURLToPath(import.meta.url));
  it("export their CSVs through saveCsv, not a bare <a download>", () => {
    for (const rel of ["src/pages/JobDetail.tsx", "src/pages/Reports.tsx"]) {
      const src = readFileSync(path.resolve(HERE, "../../..", rel), "utf8");
      expect(src, rel).not.toMatch(/\.download = /);
      expect(src, rel).toMatch(/void saveCsv\(/);
    }
  });
});
