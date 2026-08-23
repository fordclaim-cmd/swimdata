import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Plus, Trash2, TrendingUp, Loader2 } from "lucide-react";
import { toast } from "sonner";

interface Props {
  locationId: string;
  /** True when the signed-in user may add upgrades (assigned tech, manager or admin). */
  canAdd?: boolean;
}

/**
 * Recommended upgrades for a pool. Assigned technicians can add their own
 * suggestions from the field; admins/managers can manage everything.
 */
export function RecommendedUpgrades({ locationId, canAdd = true }: Props) {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [saving, setSaving] = useState(false);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");

  const { data: upgrades = [], isLoading } = useQuery({
    queryKey: ["recommended-upgrades", locationId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("recommended_upgrades")
        .select("id, title, description, created_by, created_at")
        .eq("property_id", locationId)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data || [];
    },
    enabled: !!locationId,
  });

  async function save() {
    if (!title.trim()) {
      toast.error("Add a short title for the upgrade.");
      return;
    }
    setSaving(true);
    const { error } = await supabase.from("recommended_upgrades").insert({
      property_id: locationId,
      title: title.trim(),
      description: description.trim() || null,
      created_by: user?.id ?? null,
    });
    setSaving(false);
    if (error) {
      toast.error(error.message || "Couldn't save the upgrade.");
      return;
    }
    setTitle("");
    setDescription("");
    setAdding(false);
    toast.success("Upgrade recommendation added");
    qc.invalidateQueries({ queryKey: ["recommended-upgrades", locationId] });
  }

  async function remove(id: string) {
    const { error } = await supabase.from("recommended_upgrades").delete().eq("id", id);
    if (error) {
      toast.error(error.message || "Couldn't delete that recommendation.");
      return;
    }
    qc.invalidateQueries({ queryKey: ["recommended-upgrades", locationId] });
  }

  return (
    <div className="mx-3 mt-3 rounded-2xl border border-border bg-card p-4">
      <div className="flex justify-between items-center mb-3">
        <h3 className="font-semibold text-primary flex items-center gap-2">
          <TrendingUp className="h-4 w-4" strokeWidth={2.5} />
          Recommended Upgrades
        </h3>
        {canAdd && !adding && (
          <button onClick={() => setAdding(true)} className="text-sm text-primary font-medium flex items-center gap-1">
            <Plus className="h-3.5 w-3.5" /> Add
          </button>
        )}
      </div>

      {adding && (
        <div className="space-y-2 border-t border-border pt-3 mb-3">
          <Input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g. Replace worn pump seal"
          />
          <Textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Details for the office (optional)"
            rows={3}
          />
          <div className="flex gap-2">
            <Button size="sm" onClick={save} disabled={saving}>
              {saving ? <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" /> : null}
              Save
            </Button>
            <Button size="sm" variant="outline" onClick={() => { setAdding(false); setTitle(""); setDescription(""); }}>
              Cancel
            </Button>
          </div>
        </div>
      )}

      <div className="border-t border-border pt-3">
        {isLoading ? (
          <p className="text-sm text-muted-foreground text-center py-4">Loading…</p>
        ) : upgrades.length === 0 ? (
          <p className="text-sm text-muted-foreground text-center py-4">No recommendations yet</p>
        ) : (
          <div className="space-y-2">
            {upgrades.map((u: any) => (
              <div key={u.id} className="flex items-start justify-between gap-2 py-2 border-b border-border last:border-0">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-foreground">{u.title}</p>
                  {u.description && <p className="text-xs text-muted-foreground">{u.description}</p>}
                  <p className="text-[10px] text-muted-foreground mt-0.5">{new Date(u.created_at).toLocaleDateString()}</p>
                </div>
                {u.created_by === user?.id && (
                  <button
                    onClick={() => remove(u.id)}
                    aria-label="Delete recommendation"
                    className="min-h-11 min-w-11 -mr-2 flex items-center justify-center hover:bg-destructive/10 rounded-lg transition-colors shrink-0"
                  >
                    <Trash2 className="h-4 w-4 text-destructive" />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
