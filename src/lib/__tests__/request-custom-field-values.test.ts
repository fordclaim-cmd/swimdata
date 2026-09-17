/**
 * Seeding a work order's custom field card from its stored values (WO-16).
 *
 * The card defaulted its values read to a fresh [] on every render, and reset
 * the form from it each time, so what was typed while the read was pending was
 * wiped. The seeding itself is pure and lives here; the card decides when to
 * run it.
 */
import { describe, it, expect } from "vitest";
import {
  applyStoredFieldValues,
  storedFieldValue,
  type StoredFieldValue,
} from "@/lib/request-custom-field-values";

const row = (field_id: string, over: Partial<StoredFieldValue> = {}): StoredFieldValue => ({
  field_id,
  value_text: null,
  value_number: null,
  value_boolean: null,
  value_date: null,
  value_datetime: null,
  value_json: null,
  ...over,
});

const def = (id: string, field_type: string) => ({ id, field_type });

describe("applyStoredFieldValues", () => {
  const defs = [def("f-text", "text"), def("f-bool", "boolean")];
  const defaults = { "f-text": "", "f-bool": false };

  it("gives a copy of the defaults when there are no stored rows, loaded or not", () => {
    for (const rows of [undefined, []]) {
      const out = applyStoredFieldValues(defs, defaults, rows);
      expect(out).toEqual(defaults);
      expect(out).not.toBe(defaults);
    }
  });

  it("lays each stored value over its definition's default", () => {
    const out = applyStoredFieldValues(defs, defaults, [row("f-bool", { value_boolean: true })]);
    expect(out).toEqual({ "f-text": "", "f-bool": true });
  });

  it("ignores a stored row with no definition, and keeps the default of a definition with no row", () => {
    const out = applyStoredFieldValues(defs, { "f-text": "7.2", "f-bool": false }, [row("f-gone", { value_text: "old" })]);
    expect(out).toEqual({ "f-text": "7.2", "f-bool": false });
  });
});

describe("storedFieldValue", () => {
  it("reads numbers from value_number, or '' when there is none", () => {
    for (const type of ["number", "decimal", "currency"]) {
      expect(storedFieldValue(def("f", type), row("f", { value_number: 7.4 })), type).toBe(7.4);
      expect(storedFieldValue(def("f", type), row("f")), type).toBe("");
    }
  });

  it("reads a boolean from value_boolean, or false", () => {
    expect(storedFieldValue(def("f", "boolean"), row("f", { value_boolean: true }))).toBe(true);
    expect(storedFieldValue(def("f", "boolean"), row("f"))).toBe(false);
  });

  it("reads a date as stored, and a datetime to the minute for a datetime-local input", () => {
    expect(storedFieldValue(def("f", "date"), row("f", { value_date: "2026-09-17" }))).toBe("2026-09-17");
    expect(storedFieldValue(def("f", "date"), row("f"))).toBe("");
    expect(storedFieldValue(def("f", "datetime"), row("f", { value_datetime: "2026-09-17T14:05:33+00:00" }))).toBe("2026-09-17T14:05");
    expect(storedFieldValue(def("f", "datetime"), row("f"))).toBe("");
  });

  it("reads a multi-select as its array, or [] for anything else", () => {
    expect(storedFieldValue(def("f", "multi_select"), row("f", { value_json: ["Salt", "Heater"] }))).toEqual(["Salt", "Heater"]);
    expect(storedFieldValue(def("f", "multi_select"), row("f", { value_json: "Salt" }))).toEqual([]);
    expect(storedFieldValue(def("f", "multi_select"), row("f"))).toEqual([]);
  });

  it("reads every other type from value_text, or ''", () => {
    for (const type of ["text", "long_text", "single_select", "user"]) {
      expect(storedFieldValue(def("f", type), row("f", { value_text: "clear" })), type).toBe("clear");
      expect(storedFieldValue(def("f", type), row("f")), type).toBe("");
    }
  });
});
