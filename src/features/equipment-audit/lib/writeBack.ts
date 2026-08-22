import type {
  ComponentKind,
  ConfirmedValue,
  EquipmentSnapshot,
  FieldChange,
  WriteBackOp,
  WriteBackPlan,
} from "../types";
import { CARRIED_FIELDS, IDENTITY_FIELDS, WRITABLE_FIELDS } from "../constants/writeBack";

const norm = (v: string | null | undefined): string | null => {
  const t = (v ?? "").trim();
  return t.length ? t.toLowerCase() : null;
};

const isWritable = (key: string) => (WRITABLE_FIELDS as readonly string[]).includes(key);

function groupConfirmed(confirmed: ConfirmedValue[]) {
  const byComponent = new Map<ComponentKind, Map<string, ConfirmedValue>>();
  let skipped = 0;
  for (const c of confirmed) {
    if (!isWritable(c.fieldKey)) {
      skipped += 1;
      continue;
    }
    const bucket = byComponent.get(c.component) ?? new Map<string, ConfirmedValue>();
    bucket.set(c.fieldKey, c);
    byComponent.set(c.component, bucket);
  }
  return { byComponent, skipped };
}

function identityChanged(existing: EquipmentSnapshot, fields: Map<string, ConfirmedValue>): boolean {
  return IDENTITY_FIELDS.some((key) => {
    const c = fields.get(key);
    if (!c) return false;
    const next = norm(c.value);
    if (next === null) return false;
    return next !== norm(existing.values[key]);
  });
}

function changesFor(
  existing: EquipmentSnapshot | null,
  fields: Map<string, ConfirmedValue>,
): { patch: Record<string, string | null>; changes: FieldChange[] } {
  const patch: Record<string, string | null> = {};
  const changes: FieldChange[] = [];
  for (const [key, c] of fields) {
    const oldValue = existing ? (existing.values[key] ?? null) : null;
    if (norm(c.value) === norm(oldValue)) continue;
    patch[key] = c.value;
    changes.push({ fieldName: key, oldValue, newValue: c.value, sourcePhotoId: c.sourcePhotoId });
  }
  return { patch, changes };
}

/**
 * Deterministically plan how a finalized audit writes back to equipment rows.
 * Only tech-confirmed values are considered; nothing else is ever written.
 */
export function planWriteBack(
  existingItems: EquipmentSnapshot[],
  confirmed: ConfirmedValue[],
): WriteBackPlan {
  const { byComponent, skipped } = groupConfirmed(confirmed);
  const activeByComponent = new Map<ComponentKind, EquipmentSnapshot>();
  for (const item of existingItems) {
    if (item.status !== "active") continue;
    if (!activeByComponent.has(item.component)) activeByComponent.set(item.component, item);
  }

  const ops: WriteBackOp[] = [];
  for (const [component, fields] of byComponent) {
    const existing = activeByComponent.get(component) ?? null;

    if (!existing) {
      const { patch, changes } = changesFor(null, fields);
      if (!changes.length) continue;
      ops.push({ kind: "insert", component, values: patch, changes, supersedesId: null });
      continue;
    }

    if (identityChanged(existing, fields)) {
      const values: Record<string, string | null> = {};
      for (const key of CARRIED_FIELDS) {
        const carried = existing.values[key] ?? null;
        if (carried !== null) values[key] = carried;
      }
      const changes: FieldChange[] = [];
      for (const [key, c] of fields) {
        values[key] = c.value;
        changes.push({
          fieldName: key,
          oldValue: existing.values[key] ?? null,
          newValue: c.value,
          sourcePhotoId: c.sourcePhotoId,
        });
      }
      ops.push({ kind: "supersede", equipmentId: existing.id, component });
      ops.push({ kind: "insert", component, values, changes, supersedesId: existing.id });
      continue;
    }

    const { patch, changes } = changesFor(existing, fields);
    ops.push({ kind: "verify", equipmentId: existing.id, component, patch, changes });
  }

  return { ops, skippedUnconfirmed: skipped };
}