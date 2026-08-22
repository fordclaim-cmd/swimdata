import { useCallback, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import type { ComponentKind, ConfirmedValue, EquipmentSnapshot, WriteBackPlan } from "../types";
import { WRITABLE_FIELDS } from "../constants/writeBack";
import { planWriteBack } from "../lib/writeBack";

export interface WriteBackArgs {
  auditId: string;
  locationId: string;
  waterBodyId?: string | null;
  confirmed: ConfirmedValue[];
}

const SELECT_COLS = `id, equipment_type, status, ${WRITABLE_FIELDS.join(", ")}`;

export async function loadActiveEquipment(locationId: string): Promise<EquipmentSnapshot[]> {
  const { data, error } = await supabase
    .from("equipment")
    .select(SELECT_COLS)
    .eq("location_id", locationId)
    .eq("status", "active")
    .order("created_at");
  if (error) throw error;
  return ((data || []) as unknown as Record<string, unknown>[]).map((r) => {
    const values: Record<string, string | null> = {};
    for (const key of WRITABLE_FIELDS) {
      const v = r[key];
      values[key] = v == null ? null : String(v);
    }
    return {
      id: String(r.id),
      component: String(r.equipment_type || "other").toLowerCase() as ComponentKind,
      status: "active" as const,
      values,
    };
  });
}

async function logChanges(
  equipmentItemId: string,
  auditId: string,
  changes: { fieldName: string; oldValue: string | null; newValue: string | null; sourcePhotoId: string | null }[],
) {
  if (!changes.length) return;
  await supabase.from("equipment_field_history").insert(
    changes.map((c) => ({
      equipment_item_id: equipmentItemId,
      field_name: c.fieldName,
      old_value: c.oldValue,
      new_value: c.newValue,
      audit_id: auditId,
      source_photo_id: c.sourcePhotoId,
    })),
  );
}

export function useAuditWriteBack() {
  const [running, setRunning] = useState(false);

  const apply = useCallback(async (args: WriteBackArgs): Promise<WriteBackPlan> => {
    setRunning(true);
    try {
      const existing = await loadActiveEquipment(args.locationId);
      const plan = planWriteBack(existing, args.confirmed);
      const now = new Date().toISOString();

      for (const op of plan.ops) {
        if (op.kind === "supersede") {
          const { error } = await supabase
            .from("equipment")
            .update({ status: "superseded", superseded_at: now, superseded_by_audit_id: args.auditId })
            .eq("id", op.equipmentId);
          if (error) throw error;
        } else if (op.kind === "verify") {
          const { error } = await supabase
            .from("equipment")
            .update({
              ...op.patch,
              last_verified_at: now,
              last_verified_audit_id: args.auditId,
            } as never)
            .eq("id", op.equipmentId);
          if (error) throw error;
          await logChanges(op.equipmentId, args.auditId, op.changes);
        } else {
          const { data, error } = await supabase
            .from("equipment")
            .insert({
              ...op.values,
              location_id: args.locationId,
              water_body_id: args.waterBodyId ?? null,
              equipment_type: op.component,
              name: op.values.name ?? op.component,
              status: "active",
              last_verified_at: now,
              last_verified_audit_id: args.auditId,
            } as never)
            .select("id")
            .single();
          if (error) throw error;
          await logChanges(String((data as { id: string }).id), args.auditId, op.changes);
        }
      }
      return plan;
    } finally {
      setRunning(false);
    }
  }, []);

  return { apply, running };
}