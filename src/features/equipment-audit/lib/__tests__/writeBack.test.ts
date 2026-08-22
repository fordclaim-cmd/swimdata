import { describe, expect, it } from "vitest";
import { planWriteBack } from "../writeBack";
import type { ConfirmedValue, EquipmentSnapshot } from "../../types";

const pump = (values: Record<string, string | null>): EquipmentSnapshot => ({
  id: "eq-1",
  component: "pump",
  status: "active",
  values,
});

const conf = (fieldKey: string, value: string | null): ConfirmedValue => ({
  component: "pump",
  fieldKey,
  value,
  sourcePhotoId: "photo-1",
});

describe("planWriteBack", () => {
  it("inserts when no active row exists for the component", () => {
    const plan = planWriteBack([], [conf("brand", "Pentair"), conf("model", "IF3")]);
    expect(plan.ops).toHaveLength(1);
    expect(plan.ops[0]).toMatchObject({ kind: "insert", supersedesId: null });
  });

  it("verifies in place when identity matches", () => {
    const existing = pump({ brand: "Pentair", model: "IF3", serial_number: "S1", horsepower: "1.5" });
    const plan = planWriteBack([existing], [conf("brand", "pentair "), conf("horsepower", "2")]);
    expect(plan.ops).toHaveLength(1);
    const op = plan.ops[0];
    expect(op.kind).toBe("verify");
    if (op.kind === "verify") {
      expect(op.patch).toEqual({ horsepower: "2" });
      expect(op.changes).toHaveLength(1);
      expect(op.changes[0]).toMatchObject({ fieldName: "horsepower", oldValue: "1.5", newValue: "2" });
    }
  });

  it("supersedes and inserts when an identity field differs", () => {
    const existing = pump({ brand: "Pentair", model: "IF3", serial_number: "S1", horsepower: "1.5" });
    const plan = planWriteBack([existing], [conf("serial_number", "S2")]);
    expect(plan.ops.map((o) => o.kind)).toEqual(["supersede", "insert"]);
    const insert = plan.ops[1];
    if (insert.kind === "insert") {
      expect(insert.supersedesId).toBe("eq-1");
      expect(insert.values.horsepower).toBe("1.5");
      expect(insert.values.serial_number).toBe("S2");
    }
  });

  it("never writes unknown or unconfirmed fields", () => {
    const plan = planWriteBack([], [{ ...conf("brand", "Pentair"), fieldKey: "mystery" }]);
    expect(plan.ops).toHaveLength(0);
    expect(plan.skippedUnconfirmed).toBe(1);
  });

  it("ignores superseded rows when matching the slot", () => {
    const old: EquipmentSnapshot = { ...pump({ brand: "Hayward" }), id: "old", status: "superseded" };
    const plan = planWriteBack([old], [conf("brand", "Pentair")]);
    expect(plan.ops[0]).toMatchObject({ kind: "insert", supersedesId: null });
  });
});