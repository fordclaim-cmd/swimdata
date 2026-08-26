import { useCallback, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import type { ComponentKind, ConfirmedValue, EquipmentSnapshot, WriteBackPlan } from "../types";
import { PERSISTED_FIELDS, UNMAPPED_FIELDS, WRITABLE_FIELDS } from "../constants/writeBack";
import { planWriteBack } from "../lib/writeBack";

export interface WriteBackArgs {
  auditId: string;
  locationId: string;
  waterBodyId?: string | null;
  confirmed: ConfirmedValue[];
}

/**
 * Built from PERSISTED_FIELDS, not WRITABLE_FIELDS.
 *
 * This was a template literal over WRITABLE_FIELDS, which put seven columns
 * that do not exist on public.equipment into the select string -- and because
 * the string is assembled rather than written out, no scan of plain string
 * literals could see them. PostgREST answered 400/42703 on the first of them,
 * `loadActiveEquipment` does `if (error) throw`, and the audit therefore died
 * on the first statement it ever ran. See UNMAPPED_FIELDS for the measurement
 * and for the migration that closes the gap.
 *
 * `category` is what the normalized table calls the old `equipment_type`.
 */
const SELECT_COLS = `id, category, status, ${PERSISTED_FIELDS.join(", ")}`;

/** Keep only the keys public.equipment can store; report what was dropped. */
function splitByColumn(row: Record<string, string | null>) {
  const persisted: Record<string, string | null> = {};
  const dropped: string[] = [];
  for (const [key, value] of Object.entries(row)) {
    if ((UNMAPPED_FIELDS as readonly string[]).includes(key)) dropped.push(key);
    else persisted[key] = value;
  }
  return { persisted, dropped };
}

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
    // Still keyed by every WRITABLE_FIELD: an unmapped one simply reads null,
    // which is the truth -- there is nowhere for it to have been stored. That
    // keeps planWriteBack's view of a row shaped the same before and after the
    // migration lands.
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
      //
      // Every patch and every insert is filtered through splitByColumn for the
      // same reason SELECT_COLS is: one unmapped key makes PostgREST reject the
      // whole statement. What gets dropped is named on the returned plan rather
      // than thrown away silently -- a tech who confirmed a horsepower off a
      // motor plate must not be told it was saved when the column to save it in
      // does not exist.
      const unpersisted = new Set<string>();
      for (const op of plan.ops) {
        if (op.kind === "supersede") {
          const { error } = await supabase
            .from("equipment")
            .update({ status: "superseded" })
            .eq("id", op.equipmentId);
          if (error) throw error;
        } else if (op.kind === "verify") {
          const { persisted, dropped } = splitByColumn(op.patch);
          dropped.forEach((k) => unpersisted.add(k));
          // An all-dropped patch would otherwise send an empty UPDATE, which
          // PostgREST rejects outright.
          if (!Object.keys(persisted).length) continue;
          const { error } = await supabase
            .from("equipment")
            .update(persisted)
            .eq("id", op.equipmentId);
          if (error) throw error;
        } else {
          const { persisted, dropped } = splitByColumn(op.values);
          dropped.forEach((k) => unpersisted.add(k));
          const { error } = await supabase
            .from("equipment")
            .insert({
              ...persisted,
              property_id: args.locationId,
              body_of_water_id: args.waterBodyId ?? null,
              category: op.component,
              name: persisted.name ?? op.component,
              status: "active",
            })
            .select("id")
            .single();
          if (error) throw error;
        }
      }
      return unpersisted.size ? { ...plan, unpersistedFields: [...unpersisted].sort() } : plan;
    } finally {
      setRunning(false);
    }
  }, []);

  return { apply, running };
}