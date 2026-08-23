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

// `category` is what the normalized equipment table calls the old
// `equipment_type` column.
const SELECT_COLS = `id, category, status, ${WRITABLE_FIELDS.join(", ")}`;

export async function loadActiveEquipment(locationId: string): Promise<EquipmentSnapshot[]> {
  const { data, error } = await supabase
    .from("equipment")
    .select(SELECT_COLS)
    .eq("property_id", locationId)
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
      component: String(r.category || "other").toLowerCase() as ComponentKind,
      status: "active" as const,
      values,
    };
  });
}

export function useAuditWriteBack() {
  const [running, setRunning] = useState(false);

  const apply = useCallback(async (args: WriteBackArgs): Promise<WriteBackPlan> => {
    setRunning(true);
    try {
      const existing = await loadActiveEquipment(args.locationId);
      const plan = planWriteBack(existing, args.confirmed);

      // The equipment table has no superseded_at / superseded_by_audit_id /
      // last_verified_at / last_verified_audit_id columns and there is no
      // equipment_field_history relation, so an audit leaves no provenance
      // trail beyond the status flip and the values themselves.
      for (const op of plan.ops) {
        if (op.kind === "supersede") {
          const { error } = await supabase
            .from("equipment")
            .update({ status: "superseded" })
            .eq("id", op.equipmentId);
          if (error) throw error;
        } else if (op.kind === "verify") {
          const { error } = await supabase
            .from("equipment")
            .update({ ...op.patch } as never)
            .eq("id", op.equipmentId);
          if (error) throw error;
        } else {
          const { error } = await supabase
            .from("equipment")
            .insert({
              ...op.values,
              property_id: args.locationId,
              body_of_water_id: args.waterBodyId ?? null,
              category: op.component,
              name: op.values.name ?? op.component,
              status: "active",
            } as never)
            .select("id")
            .single();
          if (error) throw error;
        }
      }
      return plan;
    } finally {
      setRunning(false);
    }
  }, []);

  return { apply, running };
}