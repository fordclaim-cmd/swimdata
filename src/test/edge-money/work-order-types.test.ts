import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  PORTAL_REQUEST_WORK_ORDER_TYPE,
  WORK_ORDER_TYPES,
  canonicalWorkOrderType,
} from "../../../supabase/functions/_shared/work-order-types";
import { REQUEST_TYPE_CONFIG } from "@/lib/request-types";

/**
 * ONE LIST OF WORK ORDER TYPES, AND A PORTAL REQUEST THAT USES IT (WO-17).
 *
 * client-portal's create_request stored work_order_type "service", a value no
 * office list knew: the Type filter on /requests matched types exactly, so no
 * option selected a homeowner's request, and its badge was blank. The type list
 * also lived in three copies, and the one RequestCreate used had no Filter
 * Clean. The list now lives in supabase/functions/_shared/work-order-types.ts,
 * the portal always writes one of its values, and the office reads legacy
 * spellings through canonicalWorkOrderType.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

describe("the work order type vocabulary", () => {
  it("includes Filter Clean, and the office config has exactly these keys", () => {
    expect(WORK_ORDER_TYPES).toContain("Filter Clean");
    expect(Object.keys(REQUEST_TYPE_CONFIG)).toEqual([...WORK_ORDER_TYPES]);
    expect(WORK_ORDER_TYPES as readonly string[]).toContain(PORTAL_REQUEST_WORK_ORDER_TYPE);
  });

  it("canonicalWorkOrderType maps legacy spellings onto the list and nothing else", () => {
    expect(canonicalWorkOrderType("Service Call")).toBe("Service Call");
    expect(canonicalWorkOrderType("service call")).toBe("Service Call");
    expect(canonicalWorkOrderType("service")).toBe("Service Call");
    expect(canonicalWorkOrderType(" repair ")).toBe("Repair");
    expect(canonicalWorkOrderType("green-to-clean")).toBeNull();
    expect(canonicalWorkOrderType("")).toBeNull();
    expect(canonicalWorkOrderType(null)).toBeNull();
    expect(canonicalWorkOrderType(undefined)).toBeNull();
  });
});

describe("the callers use the one list", () => {
  it("create_request writes the portal type and never a caller-supplied one", () => {
    const src = read("supabase/functions/client-portal/index.ts");
    const from = src.indexOf('if (action === "create_request") {');
    expect(from, "create_request anchor").toBeGreaterThan(-1);
    const to = src.indexOf('if (action === "', from + 10);
    const block = src.slice(from, to);
    expect(block).toContain("work_order_type: PORTAL_REQUEST_WORK_ORDER_TYPE");
    expect(block).not.toMatch(/\{[^}]*\bwork_order_type\b[^}]*\}\s*=\s*body/);
    expect(src).toMatch(/import\s*\{[^}]*\bPORTAL_REQUEST_WORK_ORDER_TYPE\b[^}]*\}\s*from\s*"\.\.\/_shared\/work-order-types\.ts"/);
  });

  it("Requests and RequestDetail keep no local copy of the type list", () => {
    for (const rel of ["src/pages/Requests.tsx", "src/pages/RequestDetail.tsx"]) {
      const src = read(rel);
      expect(src, rel).not.toContain('"Filter Clean": {');
      expect(src, rel).toContain("canonicalWorkOrderType");
    }
  });
});
