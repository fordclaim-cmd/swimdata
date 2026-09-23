import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { fetchRouteTechs } from "@/lib/route-techs";
import { useAuth } from "@/hooks/useAuth";
import { applyStoredFieldValues } from "@/lib/request-custom-field-values";

import { toast } from "sonner";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";

export type RequestFieldDef = {
  id: string;
  field_type: string;
  /** The definition's stable slug. Stored as `key`; aliased on read so this shape
   *  survives the rename without a second column to keep in step. */
  internal_name: string;
  display_name: string;
  description: string | null;
  is_required: boolean;
  default_value: string | null;
  options: string[] | null;
  applies_to_types: string[] | null;
  sort_order: number;
};

export type FieldValueMap = Record<string, unknown>;

/** Definitions that apply to a given work order type (null/empty applies_to_types = all types). */
export function useRequestFieldDefs(requestType: string | null | undefined) {
  return useQuery({
    queryKey: ["request-custom-field-defs"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("custom_field_definitions")
        .select("id, field_type, internal_name:key, display_name, description, is_required, default_value, options, applies_to_types, sort_order")
        .eq("entity_type", "request" as any)
        .eq("is_active", true)
        .order("sort_order", { ascending: true });
      if (error) throw error;
      return (data ?? []) as unknown as RequestFieldDef[];
    },
    staleTime: 5 * 60 * 1000,
    select: (defs) =>
      defs.filter((d) => !d.applies_to_types || d.applies_to_types.length === 0 || (requestType ? d.applies_to_types.includes(requestType) : false)),
  });
}

function valueToRow(def: RequestFieldDef, value: unknown) {
  const base = {
    value_text: null as string | null,
    value_number: null as number | null,
    value_boolean: null as boolean | null,
    value_date: null as string | null,
    value_datetime: null as string | null,
    value_json: null as unknown,
  };
  switch (def.field_type) {
    case "number":
    case "decimal":
    case "currency":
      base.value_number = value === "" || value == null ? null : Number(value);
      break;
    case "boolean":
      base.value_boolean = !!value;
      break;
    case "date":
      base.value_date = value ? String(value) : null;
      break;
    case "datetime":
      base.value_datetime = value ? new Date(String(value)).toISOString() : null;
      break;
    case "multi_select":
      base.value_json = Array.isArray(value) && value.length ? value : null;
      break;
    default:
      base.value_text = value ? String(value) : null;
  }
  return base;
}

export function isFieldEmpty(def: RequestFieldDef, value: unknown) {
  if (def.field_type === "boolean") return false;
  if (def.field_type === "multi_select") return !Array.isArray(value) || value.length === 0;
  return value === "" || value == null;
}

export function defaultsFor(defs: RequestFieldDef[]): FieldValueMap {
  const out: FieldValueMap = {};
  defs.forEach((d) => {
    if (d.field_type === "boolean") out[d.id] = d.default_value === "true";
    else if (d.field_type === "multi_select") out[d.id] = d.default_value ? [d.default_value] : [];
    else out[d.id] = d.default_value ?? "";
  });
  return out;
}

export async function saveRequestCustomFields(requestId: string, defs: RequestFieldDef[], values: FieldValueMap) {
  if (!defs.length) return;
  const rows = defs.map((d) => ({ field_id: d.id, entity_id: requestId, ...valueToRow(d, values[d.id]) }));
  const { error } = await supabase
    .from("custom_field_values")
    .upsert(rows as any, { onConflict: "field_id,entity_id" });
  if (error) throw error;
}

/** Controlled inputs — used by both the create page and the detail card. */
export function RequestCustomFieldInputs({
  defs,
  values,
  onChange,
}: {
  defs: RequestFieldDef[];
  values: FieldValueMap;
  onChange: (id: string, value: unknown) => void;
}) {
  const { data: staff = [] } = useQuery({
    queryKey: ["assignable-staff-custom-field"],
    queryFn: async () => {
      const list = await fetchRouteTechs();
      return list.map((p) => ({ user_id: p.user_id, full_name: p.full_name }));
    },
    enabled: defs.some((d) => d.field_type === "user"),
    staleTime: 10 * 60 * 1000,
  });


  return (
    <div className="space-y-3">
      {defs.map((def) => {
        const value = values[def.id];
        const label = (
          <Label className="text-xs font-semibold text-muted-foreground">
            {def.is_required && <span className="text-destructive mr-0.5">*</span>}
            {def.display_name}
          </Label>
        );
        return (
          <div key={def.id} className="space-y-1.5">
            {def.field_type === "boolean" ? (
              <div className="flex items-center justify-between gap-3">
                {label}
                <Switch checked={!!value} onCheckedChange={(v) => onChange(def.id, v)} />
              </div>
            ) : (
              <>
                {label}
                {def.field_type === "long_text" ? (
                  <Textarea rows={3} value={String(value ?? "")} onChange={(e) => onChange(def.id, e.target.value)} />
                ) : def.field_type === "single_select" ? (
                  <Select value={String(value ?? "")} onValueChange={(v) => onChange(def.id, v)}>
                    <SelectTrigger className="h-9 text-sm"><SelectValue placeholder="Select..." /></SelectTrigger>
                    <SelectContent>
                      {(def.options ?? []).map((o) => <SelectItem key={o} value={o}>{o}</SelectItem>)}
                    </SelectContent>
                  </Select>
                ) : def.field_type === "multi_select" ? (
                  <div className="flex flex-wrap gap-1.5">
                    {(def.options ?? []).map((o) => {
                      const arr = Array.isArray(value) ? (value as string[]) : [];
                      const on = arr.includes(o);
                      return (
                        <Badge
                          key={o}
                          variant={on ? "default" : "outline"}
                          className="cursor-pointer"
                          onClick={() => onChange(def.id, on ? arr.filter((x) => x !== o) : [...arr, o])}
                        >
                          {o}
                        </Badge>
                      );
                    })}
                  </div>
                ) : def.field_type === "user" ? (
                  <Select value={String(value ?? "")} onValueChange={(v) => onChange(def.id, v)}>
                    <SelectTrigger className="h-9 text-sm"><SelectValue placeholder="Select person..." /></SelectTrigger>
                    <SelectContent>
                      {staff.map((s) => <SelectItem key={s.user_id} value={s.user_id}>{s.full_name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                ) : (
                  <Input
                    className="h-9 text-sm"
                    type={
                      def.field_type === "date" ? "date"
                        : def.field_type === "datetime" ? "datetime-local"
                        : ["number", "decimal", "currency"].includes(def.field_type) ? "number"
                        : "text"
                    }
                    step={def.field_type === "number" ? "1" : ["decimal", "currency"].includes(def.field_type) ? "0.01" : undefined}
                    value={String(value ?? "")}
                    onChange={(e) => onChange(def.id, e.target.value)}
                  />
                )}
              </>
            )}
            {def.description && <p className="text-[11px] text-muted-foreground">{def.description}</p>}
          </div>
        );
      })}
    </div>
  );
}

/** Card shown on the work order detail page. */
export default function WorkOrderCustomFields({ requestId, requestType }: { requestId: string; requestType: string | null }) {
  const qc = useQueryClient();
  // A read-only seat sees the values but cannot change them: custom_field_values
  // refuses its writes.
  const { isReporter } = useAuth();
  const { data: defs = [] } = useRequestFieldDefs(requestType);
  const defIds = useMemo(() => defs.map((d) => d.id), [defs]);

  // No `= []` default on rows. A default array is a new array on every render,
  // and the effect below ran on each one while the read was pending (and
  // forever after a failed read), resetting whatever had been typed.
  const {
    data: rows,
    isError: valuesFailed,
    error: valuesError,
    refetch: refetchValues,
  } = useQuery({
    queryKey: ["request-custom-field-values", requestId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("custom_field_values")
        .select("field_id, value_text, value_number, value_boolean, value_date, value_datetime, value_json")
        .eq("entity_id", requestId);
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!requestId,
  });

  const [values, setValues] = useState<FieldValueMap>({});
  const [saving, setSaving] = useState(false);
  // Fields changed by hand since the last save.
  const edited = useRef(new Set<string>());

  // rows stays undefined, and so stable, while the read is pending or after it
  // failed, and React Query hands back the same array when a refetch finds the
  // same values. So this runs when the definitions arrive and when the stored
  // values actually change, not on every render. A field changed by hand keeps
  // what was typed when stored values land after it.
  useEffect(() => {
    if (!defs.length) return;
    setValues((prev) => {
      const next = applyStoredFieldValues(defs, defaultsFor(defs), rows);
      edited.current.forEach((id) => {
        if (id in prev) next[id] = prev[id];
      });
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [defIds.join(","), rows]);

  if (!defs.length) return null;

  // Save writes every field, so it waits until the stored values are known:
  // saved before they loaded, or after the read failed, it would overwrite
  // them with defaults.
  const valuesKnown = rows !== undefined;

  const handleSave = async () => {
    if (!valuesKnown) return;
    const missing = defs.filter((d) => d.is_required && isFieldEmpty(d, values[d.id]));
    if (missing.length) {
      toast.error(`Required: ${missing.map((m) => m.display_name).join(", ")}`);
      return;
    }
    setSaving(true);
    try {
      await saveRequestCustomFields(requestId, defs, values);
      await qc.invalidateQueries({ queryKey: ["request-custom-field-values", requestId] });
      edited.current.clear();
      toast.success("Saved");
    } catch (e: any) {
      toast.error(e.message || "Could not save");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <CardContent className="p-3 space-y-3">
        <div className="text-sm font-semibold text-foreground">{requestType || "Type"} Details</div>
        <fieldset disabled={isReporter} className="min-w-0 space-y-3">
          <RequestCustomFieldInputs
            defs={defs}
            values={values}
            onChange={(id, v) => {
              edited.current.add(id);
              setValues((p) => ({ ...p, [id]: v }));
            }}
          />
        </fieldset>
        {valuesFailed && (
          <div className="flex items-center justify-between gap-2 text-xs text-destructive">
            <p>Couldn't load the saved values{valuesError?.message ? `: ${valuesError.message}` : ""}</p>
            <Button size="sm" variant="outline" onClick={() => void refetchValues()}>Retry</Button>
          </div>
        )}
        {!isReporter && (
          <Button className="w-full" onClick={handleSave} disabled={saving || !valuesKnown}>
            {saving ? "Saving..." : valuesKnown ? "Save" : "Loading..."}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}