import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseTenantStoragePath } from "../../../supabase/functions/_shared/storage-path.ts";

const COMPANY_A = "11111111-1111-4111-8111-111111111111";
const COMPANY_B = "22222222-2222-4222-8222-222222222222";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");

describe("parseTenantStoragePath", () => {
  it("accepts a valid bucket-prefixed tenant path", () => {
    expect(
      parseTenantStoragePath(
        `location-photos/${COMPANY_A}/prop-1/photo.jpg`,
        COMPANY_A,
        ["location-photos"],
      ),
    ).toEqual({
      bucket: "location-photos",
      path: `${COMPANY_A}/prop-1/photo.jpg`,
    });
  });

  it("accepts an unprefixed tenant path when defaultBucket is allowed", () => {
    expect(
      parseTenantStoragePath(
        `${COMPANY_A}/cust-1/report.pdf`,
        COMPANY_A,
        ["customer-reports"],
        { defaultBucket: "customer-reports" },
      ),
    ).toEqual({
      bucket: "customer-reports",
      path: `${COMPANY_A}/cust-1/report.pdf`,
    });
  });

  it("accepts a bucket-prefixed path even when defaultBucket is provided", () => {
    expect(
      parseTenantStoragePath(
        `customer-reports/${COMPANY_A}/cust-1/report.pdf`,
        COMPANY_A,
        ["customer-reports"],
        { defaultBucket: "customer-reports" },
      ),
    ).toEqual({
      bucket: "customer-reports",
      path: `${COMPANY_A}/cust-1/report.pdf`,
    });
  });

  it("rejects cross-tenant object keys", () => {
    expect(
      parseTenantStoragePath(
        `location-photos/${COMPANY_B}/prop-1/photo.jpg`,
        COMPANY_A,
        ["location-photos"],
      ),
    ).toBeNull();
    expect(
      parseTenantStoragePath(
        `${COMPANY_B}/cust-1/report.pdf`,
        COMPANY_A,
        ["customer-reports"],
        { defaultBucket: "customer-reports" },
      ),
    ).toBeNull();
  });

  it("rejects disallowed buckets even when the company prefix matches", () => {
    expect(
      parseTenantStoragePath(
        `company-branding/${COMPANY_A}/logo.png`,
        COMPANY_A,
        ["location-photos"],
      ),
    ).toBeNull();
    expect(
      parseTenantStoragePath(
        `location-photos/${COMPANY_A}/photo.jpg`,
        COMPANY_A,
        ["customer-reports"],
        { defaultBucket: "customer-reports" },
      ),
    ).toBeNull();
  });

  it("rejects path traversal, dot segments, and encoded traversal", () => {
    const cases = [
      `location-photos/${COMPANY_A}/../${COMPANY_B}/photo.jpg`,
      `location-photos/${COMPANY_A}/./photo.jpg`,
      `location-photos/../${COMPANY_A}/photo.jpg`,
      `location-photos/${COMPANY_A}/%2e%2e/${COMPANY_B}/photo.jpg`,
      `location-photos/${COMPANY_A}/foo%2fbar.jpg`,
      `location-photos/${COMPANY_A}/foo%5cbar.jpg`,
      `location-photos/${COMPANY_A}/foo\\bar.jpg`,
      `location-photos/${COMPANY_A}//photo.jpg`,
      `/location-photos/${COMPANY_A}/photo.jpg`,
      `location-photos/${COMPANY_A}/photo.jpg/`,
    ];
    for (const raw of cases) {
      expect(parseTenantStoragePath(raw, COMPANY_A, ["location-photos"]), raw).toBeNull();
    }
  });

  it("rejects control chars, query strings, fragments, and external URLs", () => {
    const cases = [
      `location-photos/${COMPANY_A}/photo.jpg\x00.png`,
      `location-photos/${COMPANY_A}/photo\n.jpg`,
      `location-photos/${COMPANY_A}/photo.jpg?download=1`,
      `location-photos/${COMPANY_A}/photo.jpg#frag`,
      `https://evil.example/location-photos/${COMPANY_A}/photo.jpg`,
      `http://example.com/a.jpg`,
      `data:image/png;base64,AAAA`,
    ];
    for (const raw of cases) {
      expect(parseTenantStoragePath(raw, COMPANY_A, ["location-photos"]), raw).toBeNull();
    }
  });

  it("rejects unprefixed paths without defaultBucket, empty inputs, and bare company prefix", () => {
    expect(parseTenantStoragePath(`${COMPANY_A}/photo.jpg`, COMPANY_A, ["location-photos"])).toBeNull();
    expect(parseTenantStoragePath(`location-photos/${COMPANY_A}`, COMPANY_A, ["location-photos"])).toBeNull();
    expect(parseTenantStoragePath("", COMPANY_A, ["location-photos"])).toBeNull();
    expect(parseTenantStoragePath(null, COMPANY_A, ["location-photos"])).toBeNull();
    expect(parseTenantStoragePath(`location-photos/${COMPANY_A}/a.jpg`, "", ["location-photos"])).toBeNull();
    expect(parseTenantStoragePath(`location-photos/${COMPANY_A}/a.jpg`, "../evil", ["location-photos"])).toBeNull();
  });
});

describe("service-role storage callers wire parseTenantStoragePath", () => {
  const CALLERS = [
    "supabase/functions/get-visit-report/index.ts",
    "supabase/functions/send-visit-report/index.ts",
    "supabase/functions/analyze-visit-photos/index.ts",
    "supabase/functions/summarize-customer-report/index.ts",
  ];

  for (const rel of CALLERS) {
    it(rel, () => {
      const src = readFileSync(path.join(ROOT, rel), "utf8");
      expect(src).toContain("parseTenantStoragePath");
    });
  }
});
