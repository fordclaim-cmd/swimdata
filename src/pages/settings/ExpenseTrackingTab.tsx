import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Loader2, Plus, Trash2, Save } from "lucide-react";

interface Category {
  id: string;
  name: string;
  active: boolean;
  sort_order: number;
}

export default function ExpenseTrackingTab() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [newName, setNewName] = useState("");
  const [adding, setAdding] = useState(false);

  const { data: categories = [], isLoading } = useQuery({
    queryKey: ["expense-categories"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("expense_categories")
        .select("*")
        .order("sort_order", { ascending: true });
      if (error) throw error;
      return (data ?? []) as Category[];
    },
  });

  // Mileage rate
  const [mileageCents, setMileageCents] = useState<number>(67);
  const [savingMileage, setSavingMileage] = useState(false);
  useEffect(() => {
    (async () => {
      const { data, error: companySettingsError } = await supabase
        .from("company_settings")
        .select("mileage_rate_cents")
        .maybeSingle();
      if (companySettingsError) console.error("Couldn't read company_settings", companySettingsError);
      if (data?.mileage_rate_cents != null) setMileageCents(data.mileage_rate_cents);
    })();
  }, []);

  const saveMileage = async () => {
    setSavingMileage(true);
    // Upsert so a missing singleton row can't silently no-op the save. The row
    // is keyed on company_id, which defaults to the caller's tenant.
    const { error } = await supabase
      .from("company_settings")
      .upsert({ mileage_rate_cents: mileageCents, updated_at: new Date().toISOString() }, { onConflict: "company_id" });
    setSavingMileage(false);
    if (error) toast({ title: "Couldn't save mileage rate", description: error.message, variant: "destructive" });
    else toast({ title: "Mileage rate saved" });
  };

  const addCategory = async () => {
    const name = newName.trim();
    if (!name) return;
    setAdding(true);
    const nextOrder = (categories[categories.length - 1]?.sort_order ?? 0) + 10;
    const { error } = await supabase
      .from("expense_categories")
      .insert({ name, sort_order: nextOrder });
    setAdding(false);
    if (error) {
      toast({ title: "Couldn't add category", description: error.message, variant: "destructive" });
      return;
    }
    setNewName("");
    qc.invalidateQueries({ queryKey: ["expense-categories"] });
  };

  const toggleActive = async (cat: Category, next: boolean) => {
    // Optimistic
    const prev = qc.getQueryData<Category[]>(["expense-categories"]) ?? [];
    qc.setQueryData<Category[]>(["expense-categories"], prev.map(c => c.id === cat.id ? { ...c, active: next } : c));
    const { error } = await supabase.from("expense_categories").update({ active: next }).eq("id", cat.id);
    if (error) {
      qc.setQueryData(["expense-categories"], prev);
      toast({ title: "Couldn't update", description: error.message, variant: "destructive" });
    }
  };

  const rename = async (cat: Category, name: string) => {
    if (!name.trim() || name === cat.name) return;
    const { error } = await supabase.from("expense_categories").update({ name: name.trim() }).eq("id", cat.id);
    if (error) toast({ title: "Couldn't rename", description: error.message, variant: "destructive" });
    qc.invalidateQueries({ queryKey: ["expense-categories"] });
  };

  const remove = async (cat: Category) => {
    if (!confirm(`Delete category "${cat.name}"? Existing expenses using it will keep the text label.`)) return;
    const { error } = await supabase.from("expense_categories").delete().eq("id", cat.id);
    if (error) toast({ title: "Couldn't delete", description: error.message, variant: "destructive" });
    qc.invalidateQueries({ queryKey: ["expense-categories"] });
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-bold text-foreground">Expense Tracking</h2>
        <p className="text-sm text-muted-foreground mt-1">
          Manage expense categories and the default mileage reimbursement rate.
        </p>
      </div>

      {/* Categories */}
      <Card className="border-border">
        <CardHeader>
          <CardTitle className="text-base font-semibold">Expense categories</CardTitle>
          <CardDescription>Categories users can pick from when logging expenses.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {isLoading ? (
            <div className="flex items-center justify-center py-6">
              <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
            </div>
          ) : (
            <div className="space-y-2">
              {categories.map((c) => (
                <div key={c.id} className="flex items-center gap-3 rounded-md border border-border px-3 py-2">
                  <Input
                    defaultValue={c.name}
                    onBlur={(e) => rename(c, e.target.value)}
                    className="flex-1 border-0 shadow-none focus-visible:ring-0 px-1"
                  />
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs text-muted-foreground">Active</span>
                    <Switch checked={c.active} onCheckedChange={(v) => toggleActive(c, v)} />
                  </div>
                  <Button variant="ghost" size="icon" onClick={() => remove(c)} className="h-8 w-8 text-muted-foreground hover:text-destructive">
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              ))}
              {categories.length === 0 && (
                <p className="text-sm text-muted-foreground text-center py-4">No categories yet.</p>
              )}
            </div>
          )}

          <div className="flex items-center gap-2 pt-2 border-t border-border">
            <Input
              placeholder="New category name"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") addCategory(); }}
            />
            <Button onClick={addCategory} disabled={adding || !newName.trim()} className="gap-1.5">
              <Plus className="h-4 w-4" /> Add
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Mileage rate */}
      <Card className="border-border">
        <CardHeader>
          <CardTitle className="text-base font-semibold">Default mileage rate</CardTitle>
          <CardDescription>Used when reimbursing mileage on expense reports (cents per mile).</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-1.5 max-w-xs">
            <Label>Rate (cents per mile)</Label>
            <Input
              type="number"
              min={0}
              value={mileageCents}
              onChange={(e) => setMileageCents(Number(e.target.value) || 0)}
            />
            <p className="text-xs text-muted-foreground">
              {`≈ $${(mileageCents / 100).toFixed(2)} per mile`}
            </p>
          </div>
          <div>
            <Button onClick={saveMileage} disabled={savingMileage} className="gap-1.5">
              {savingMileage ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
              {savingMileage ? "Saving…" : "Save rate"}
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}