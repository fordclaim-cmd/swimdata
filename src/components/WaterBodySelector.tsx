import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { toast } from "@/hooks/use-toast";
import { Droplets, Plus, Pencil, Trash2 } from "lucide-react";

export type WaterBody = {
  id: string;
  location_id: string;
  name: string;
  pool_type: string | null;
  pool_surface: string | null;
  pool_size: string | null;
  notes: string | null;
  sort_order: number;
};

export const MAIN_BODY = "main";

export function useWaterBodies(locationId?: string | null) {
  return useQuery({
    queryKey: ["water-bodies", locationId],
    queryFn: async () => {
      if (!locationId) return [] as WaterBody[];
      const { data, error } = await supabase
        .from("water_bodies")
        .select("*")
        .eq("location_id", locationId)
        .order("sort_order")
        .order("created_at");
      if (error) { console.error(error); return [] as WaterBody[]; }
      return (data || []) as WaterBody[];
    },
    enabled: !!locationId,
    staleTime: 60 * 1000,
  });
}

/** Resolve the water_body_id value to write on a new record. */
export function bodyIdFor(active: string) {
  return active === MAIN_BODY ? null : active;
}

/** Filter any rows that carry a water_body_id column. */
export function filterByBody<T extends { water_body_id?: string | null }>(rows: T[], active: string) {
  return active === MAIN_BODY
    ? rows.filter((r) => !r.water_body_id)
    : rows.filter((r) => r.water_body_id === active);
}

interface Props {
  locationId: string;
  value: string;
  onChange: (v: string) => void;
  canEdit?: boolean;
  /** Label used for the location's primary pool. */
  mainLabel?: string;
  className?: string;
}

export default function WaterBodySelector({ locationId, value, onChange, canEdit = false, mainLabel = "Main Pool", className = "" }: Props) {
  const queryClient = useQueryClient();
  const { data: bodies = [] } = useWaterBodies(locationId);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<WaterBody | null>(null);
  const [form, setForm] = useState({ name: "", pool_type: "", pool_surface: "", pool_size: "", notes: "" });
  const [saving, setSaving] = useState(false);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["water-bodies", locationId] });

  const openNew = () => {
    setEditing(null);
    setForm({ name: "", pool_type: "", pool_surface: "", pool_size: "", notes: "" });
    setDialogOpen(true);
  };

  const openEdit = (b: WaterBody) => {
    setEditing(b);
    setForm({
      name: b.name, pool_type: b.pool_type || "", pool_surface: b.pool_surface || "",
      pool_size: b.pool_size || "", notes: b.notes || "",
    });
    setDialogOpen(true);
  };

  const save = async () => {
    if (!form.name.trim()) { toast({ title: "Name required", variant: "destructive" }); return; }
    setSaving(true);
    const payload = {
      location_id: locationId,
      name: form.name.trim(),
      pool_type: form.pool_type.trim() || null,
      pool_surface: form.pool_surface.trim() || null,
      pool_size: form.pool_size.trim() || null,
      notes: form.notes.trim() || null,
      sort_order: editing ? editing.sort_order : bodies.length + 1,
    };
    const { data, error } = editing
      ? await supabase.from("water_bodies").update(payload).eq("id", editing.id).select("id").maybeSingle()
      : await supabase.from("water_bodies").insert(payload).select("id").maybeSingle();
    setSaving(false);
    if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }
    toast({ title: editing ? "Body of water updated" : "Body of water added" });
    setDialogOpen(false);
    await refresh();
    if (!editing && data?.id) onChange(data.id);
  };

  const remove = async (b: WaterBody) => {
    const { error } = await supabase.from("water_bodies").delete().eq("id", b.id);
    if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }
    toast({ title: "Body of water removed", description: "Its equipment, readings and photos moved back to the main pool." });
    if (value === b.id) onChange(MAIN_BODY);
    refresh();
  };

  if (!canEdit && bodies.length === 0) return null;

  const active = bodies.find((b) => b.id === value) || null;

  return (
    <div className={`flex flex-wrap items-center gap-2 ${className}`}>
      <Droplets className="h-4 w-4 text-primary shrink-0" />
      <button
        type="button"
        onClick={() => onChange(MAIN_BODY)}
        className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
          value === MAIN_BODY ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card text-muted-foreground hover:bg-muted"
        }`}
      >
        {mainLabel}
      </button>
      {bodies.map((b) => (
        <button
          key={b.id}
          type="button"
          onClick={() => onChange(b.id)}
          className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
            value === b.id ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card text-muted-foreground hover:bg-muted"
          }`}
        >
          {b.name}
        </button>
      ))}
      {canEdit && (
        <>
          <button
            type="button"
            onClick={openNew}
            className="inline-flex items-center gap-1 rounded-full border border-dashed border-border px-3 py-1 text-xs font-medium text-muted-foreground hover:bg-muted"
          >
            <Plus className="h-3 w-3" /> Body of water
          </button>
          {active && (
            <>
              <button type="button" onClick={() => openEdit(active)} className="p-1 rounded hover:bg-muted" title="Edit body of water">
                <Pencil className="h-3.5 w-3.5 text-muted-foreground" />
              </button>
              <button type="button" onClick={() => remove(active)} className="p-1 rounded hover:bg-destructive/10" title="Remove body of water">
                <Trash2 className="h-3.5 w-3.5 text-destructive" />
              </button>
            </>
          )}
        </>
      )}

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editing ? "Edit Body of Water" : "Add Body of Water"}</DialogTitle>
            <DialogDescription>
              Each body of water keeps its own equipment, chemical readings and photos, all on the same stop.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <div>
              <Label>Name *</Label>
              <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Spa, Kiddie Pool, Fountain…" />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div><Label>Type</Label><Input value={form.pool_type} onChange={(e) => setForm({ ...form, pool_type: e.target.value })} /></div>
              <div><Label>Surface</Label><Input value={form.pool_surface} onChange={(e) => setForm({ ...form, pool_surface: e.target.value })} /></div>
            </div>
            <div><Label>Size (gallons)</Label><Input value={form.pool_size} onChange={(e) => setForm({ ...form, pool_size: e.target.value })} /></div>
            <div><Label>Notes</Label><Input value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)}>Cancel</Button>
            <Button onClick={save} disabled={saving}>{saving ? "Saving…" : "Save"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
