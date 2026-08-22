import { useState, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { Plus, Pencil, Trash2, GripVertical, ToggleLeft, ToggleRight, Search, Filter } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Checkbox } from "@/components/ui/checkbox";
import { Card, CardContent } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { REQUEST_TYPES } from "@/lib/request-types";

const FIELD_TYPES = [
  { value: "text", label: "Text" },
  { value: "long_text", label: "Long Text" },
  { value: "number", label: "Number" },
  { value: "decimal", label: "Decimal" },
  { value: "currency", label: "Currency" },
  { value: "date", label: "Date" },
  { value: "datetime", label: "Date & Time" },
  { value: "boolean", label: "Boolean" },
  { value: "single_select", label: "Single Select" },
  { value: "multi_select", label: "Multi Select" },
  { value: "user", label: "User" },
] as const;

const ENTITY_TYPES = [
  { value: "location", label: "Locations" },
  { value: "customer", label: "Customers" },
  { value: "visit", label: "Visits" },
  { value: "request", label: "Work Orders" },
] as const;

const FIELD_TYPE_COLORS: Record<string, string> = {
  text: "bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200",
  long_text: "bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200",
  number: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200",
  decimal: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200",
  currency: "bg-amber-100 text-amber-800 dark:bg-amber-900 dark:text-amber-200",
  date: "bg-purple-100 text-purple-800 dark:bg-purple-900 dark:text-purple-200",
  datetime: "bg-purple-100 text-purple-800 dark:bg-purple-900 dark:text-purple-200",
  boolean: "bg-slate-100 text-slate-800 dark:bg-slate-900 dark:text-slate-200",
  single_select: "bg-orange-100 text-orange-800 dark:bg-orange-900 dark:text-orange-200",
  multi_select: "bg-orange-100 text-orange-800 dark:bg-orange-900 dark:text-orange-200",
  user: "bg-pink-100 text-pink-800 dark:bg-pink-900 dark:text-pink-200",
};

type FieldDef = {
  id: string;
  entity_type: string;
  field_type: string;
  applies_to_types: string[] | null;
  internal_name: string;
  display_name: string;
  description: string | null;
  is_required: boolean;
  default_value: string | null;
  options: string[] | null;
  validation_rules: Record<string, unknown> | null;
  is_filterable: boolean;
  is_sortable: boolean;
  is_groupable: boolean;
  is_summable: boolean;
  is_chartable: boolean;
  sort_order: number;
  is_active: boolean;
  created_at: string;
};

const emptyForm = {
  entity_type: "location" as string,
  field_type: "text" as string,
  applies_to_types: [] as string[],
  internal_name: "",
  display_name: "",
  description: "",
  is_required: false,
  default_value: "",
  options: [] as string[],
  validation_rules: {} as Record<string, unknown>,
  is_filterable: true,
  is_sortable: true,
  is_groupable: false,
  is_summable: false,
  is_chartable: false,
};

export default function AdminCustomFields() {
  const qc = useQueryClient();
  const [entityTab, setEntityTab] = useState("location");
  const [search, setSearch] = useState("");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState({ ...emptyForm });
  const [optionInput, setOptionInput] = useState("");

  const { data: fields = [], isLoading } = useQuery({
    queryKey: ["custom-field-definitions"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("custom_field_definitions")
        .select("*")
        .order("sort_order", { ascending: true });
      if (error) throw error;
      return (data ?? []) as FieldDef[];
    },
  });

  const saveMutation = useMutation({
    mutationFn: async (payload: typeof form & { id?: string }) => {
      const row = {
        entity_type: payload.entity_type as any,
        applies_to_types: payload.entity_type === "request" && payload.applies_to_types.length ? payload.applies_to_types : null,
        field_type: payload.field_type as "text" | "long_text" | "number" | "decimal" | "currency" | "date" | "datetime" | "boolean" | "single_select" | "multi_select" | "user",
        internal_name: payload.internal_name,
        display_name: payload.display_name,
        description: payload.description || null,
        is_required: payload.is_required,
        default_value: payload.default_value || null,
        options: payload.options.length ? (payload.options as unknown as any) : null,
        validation_rules: Object.keys(payload.validation_rules).length ? (payload.validation_rules as unknown as any) : null,
        is_filterable: payload.is_filterable,
        is_sortable: payload.is_sortable,
        is_groupable: payload.is_groupable,
        is_summable: payload.is_summable,
        is_chartable: payload.is_chartable,
      };
      if (payload.id) {
        const { error } = await supabase.from("custom_field_definitions").update(row).eq("id", payload.id);
        if (error) throw error;
      } else {
        const { error } = await supabase.from("custom_field_definitions").insert(row);
        if (error) throw error;
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["custom-field-definitions"] });
      toast.success(editingId ? "Field updated" : "Field created");
      closeDialog();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("custom_field_definitions").delete().eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["custom-field-definitions"] });
      toast.success("Field deleted");
      setDeleteId(null);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const toggleMutation = useMutation({
    mutationFn: async ({ id, active }: { id: string; active: boolean }) => {
      const { error } = await supabase.from("custom_field_definitions").update({ is_active: active }).eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["custom-field-definitions"] }),
    onError: (e: Error) => toast.error(e.message),
  });

  const filtered = useMemo(() => {
    return fields
      .filter((f) => f.entity_type === entityTab)
      .filter((f) => !search || f.display_name.toLowerCase().includes(search.toLowerCase()) || f.internal_name.toLowerCase().includes(search.toLowerCase()));
  }, [fields, entityTab, search]);

  const entityCounts = useMemo(() => {
    const counts: Record<string, number> = { location: 0, customer: 0, visit: 0, request: 0 };
    fields.forEach((f) => { counts[f.entity_type] = (counts[f.entity_type] || 0) + 1; });
    return counts;
  }, [fields]);

  function openCreate() {
    setEditingId(null);
    setForm({ ...emptyForm, entity_type: entityTab });
    setOptionInput("");
    setDialogOpen(true);
  }

  function openEdit(f: FieldDef) {
    setEditingId(f.id);
    setForm({
      entity_type: f.entity_type,
      field_type: f.field_type,
      applies_to_types: f.applies_to_types ?? [],
      internal_name: f.internal_name,
      display_name: f.display_name,
      description: f.description || "",
      is_required: f.is_required,
      default_value: f.default_value || "",
      options: (f.options as string[]) || [],
      validation_rules: (f.validation_rules as Record<string, unknown>) || {},
      is_filterable: f.is_filterable,
      is_sortable: f.is_sortable,
      is_groupable: f.is_groupable,
      is_summable: f.is_summable,
      is_chartable: f.is_chartable,
    });
    setOptionInput("");
    setDialogOpen(true);
  }

  function closeDialog() {
    setDialogOpen(false);
    setEditingId(null);
  }

  function autoInternalName(display: string) {
    return display.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
  }

  function handleDisplayNameChange(val: string) {
    const updates: Partial<typeof form> = { display_name: val };
    if (!editingId) updates.internal_name = autoInternalName(val);
    setForm((p) => ({ ...p, ...updates }));
  }

  function addOption() {
    const trimmed = optionInput.trim();
    if (!trimmed || form.options.includes(trimmed)) return;
    setForm((p) => ({ ...p, options: [...p.options, trimmed] }));
    setOptionInput("");
  }

  function removeOption(idx: number) {
    setForm((p) => ({ ...p, options: p.options.filter((_, i) => i !== idx) }));
  }

  function handleSave() {
    if (!form.display_name.trim()) { toast.error("Display name is required"); return; }
    if (!form.internal_name.trim()) { toast.error("Internal name is required"); return; }
    if ((form.field_type === "single_select" || form.field_type === "multi_select") && form.options.length === 0) {
      toast.error("Add at least one option for select fields"); return;
    }
    saveMutation.mutate(editingId ? { ...form, id: editingId } : form);
  }

  const isNumericType = ["number", "decimal", "currency"].includes(form.field_type);
  const isSelectType = ["single_select", "multi_select"].includes(form.field_type);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 className="text-lg font-semibold text-foreground">Custom Fields</h3>
          <p className="text-sm text-muted-foreground">
            Define custom fields for locations, customers, and visits.
          </p>
        </div>
        <Button onClick={openCreate} size="sm">
          <Plus className="mr-1.5 h-4 w-4" /> New Field
        </Button>
      </div>

      {/* Entity tabs */}
      <Tabs value={entityTab} onValueChange={setEntityTab}>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <TabsList>
            {ENTITY_TYPES.map((e) => (
              <TabsTrigger key={e.value} value={e.value} className="gap-1.5">
                {e.label}
                <Badge variant="secondary" className="ml-1 text-xs px-1.5 py-0">
                  {entityCounts[e.value] || 0}
                </Badge>
              </TabsTrigger>
            ))}
          </TabsList>
          <div className="relative w-full sm:w-64">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input placeholder="Search fields..." value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9" />
          </div>
        </div>

        {ENTITY_TYPES.map((e) => (
          <TabsContent key={e.value} value={e.value} className="mt-4">
            {isLoading ? (
              <div className="py-12 text-center text-muted-foreground">Loading...</div>
            ) : filtered.length === 0 ? (
              <Card>
                <CardContent className="flex flex-col items-center justify-center py-12 text-center">
                  <Filter className="mb-3 h-10 w-10 text-muted-foreground/40" />
                  <p className="font-medium text-foreground">No custom fields yet</p>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Create your first custom field for {e.label.toLowerCase()}.
                  </p>
                  <Button onClick={openCreate} size="sm" className="mt-4">
                    <Plus className="mr-1.5 h-4 w-4" /> Create Field
                  </Button>
                </CardContent>
              </Card>
            ) : (
              <div className="space-y-2">
                {filtered.map((f) => (
                  <Card key={f.id} className={`transition-opacity ${!f.is_active ? "opacity-50" : ""}`}>
                    <CardContent className="flex items-center gap-4 py-3 px-4">
                      <GripVertical className="h-4 w-4 shrink-0 text-muted-foreground/40 cursor-grab" />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-medium text-foreground truncate">{f.display_name}</span>
                          <code className="text-xs text-muted-foreground bg-muted px-1.5 py-0.5 rounded">{f.internal_name}</code>
                          <Badge className={`text-xs ${FIELD_TYPE_COLORS[f.field_type] || ""}`} variant="secondary">
                            {FIELD_TYPES.find((t) => t.value === f.field_type)?.label}
                          </Badge>
                          {f.is_required && <Badge variant="destructive" className="text-xs">Required</Badge>}
                        </div>
                        {f.description && <p className="text-xs text-muted-foreground mt-0.5 truncate">{f.description}</p>}
                        <div className="flex gap-2 mt-1 flex-wrap">
                          {f.is_filterable && <span className="text-[10px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground">Filterable</span>}
                          {f.is_sortable && <span className="text-[10px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground">Sortable</span>}
                          {f.is_groupable && <span className="text-[10px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground">Groupable</span>}
                          {f.is_summable && <span className="text-[10px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground">Summable</span>}
                          {f.is_chartable && <span className="text-[10px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground">Chartable</span>}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <Switch
                          checked={f.is_active}
                          onCheckedChange={(v) => toggleMutation.mutate({ id: f.id, active: v })}
                          aria-label="Toggle active"
                        />
                        <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => openEdit(f)}>
                          <Pencil className="h-3.5 w-3.5" />
                        </Button>
                        <Button variant="ghost" size="icon" className="h-8 w-8 text-destructive hover:text-destructive" onClick={() => setDeleteId(f.id)}>
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </TabsContent>
        ))}
      </Tabs>

      {/* Create / Edit Dialog */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editingId ? "Edit Custom Field" : "New Custom Field"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            {/* Entity + Type */}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Entity</Label>
                <Select value={form.entity_type} onValueChange={(v) => setForm((p) => ({ ...p, entity_type: v }))} disabled={!!editingId}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {ENTITY_TYPES.map((e) => <SelectItem key={e.value} value={e.value}>{e.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Field Type</Label>
                <Select value={form.field_type} onValueChange={(v) => setForm((p) => ({ ...p, field_type: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {FIELD_TYPES.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            </div>

            {/* Names */}
            <div className="space-y-1.5">
              <Label>Display Name</Label>
              <Input placeholder="e.g. Pool Volume" value={form.display_name} onChange={(e) => handleDisplayNameChange(e.target.value)} />
            </div>

            {form.entity_type === "request" && (
              <div className="space-y-1.5">
                <Label>Applies to work order types</Label>
                <div className="flex flex-wrap gap-1.5">
                  {REQUEST_TYPES.map((t) => {
                    const on = form.applies_to_types.includes(t);
                    return (
                      <Badge
                        key={t}
                        variant={on ? "default" : "outline"}
                        className="cursor-pointer"
                        onClick={() =>
                          setForm((p) => ({
                            ...p,
                            applies_to_types: on ? p.applies_to_types.filter((x) => x !== t) : [...p.applies_to_types, t],
                          }))
                        }
                      >
                        {t}
                      </Badge>
                    );
                  })}
                </div>
                <p className="text-xs text-muted-foreground">Leave empty to show on all work order types.</p>
              </div>
            )}
            <div className="space-y-1.5">
              <Label>Internal Name</Label>
              <Input placeholder="pool_volume" value={form.internal_name} onChange={(e) => setForm((p) => ({ ...p, internal_name: e.target.value }))} disabled={!!editingId} className="font-mono text-sm" />
              <p className="text-xs text-muted-foreground">Snake_case identifier. Cannot be changed after creation.</p>
            </div>
            <div className="space-y-1.5">
              <Label>Description</Label>
              <Textarea placeholder="Optional description..." value={form.description} onChange={(e) => setForm((p) => ({ ...p, description: e.target.value }))} rows={2} />
            </div>

            {/* Options for select types */}
            {isSelectType && (
              <div className="space-y-1.5">
                <Label>Options</Label>
                <div className="flex gap-2">
                  <Input
                    placeholder="Add an option..."
                    value={optionInput}
                    onChange={(e) => setOptionInput(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), addOption())}
                  />
                  <Button type="button" variant="outline" size="sm" onClick={addOption}>Add</Button>
                </div>
                {form.options.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 mt-2">
                    {form.options.map((opt, i) => (
                      <Badge key={i} variant="secondary" className="gap-1 pr-1">
                        {opt}
                        <button onClick={() => removeOption(i)} className="ml-0.5 rounded-full hover:bg-muted-foreground/20 p-0.5">×</button>
                      </Badge>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Default + Required */}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Default Value</Label>
                <Input placeholder="Optional" value={form.default_value} onChange={(e) => setForm((p) => ({ ...p, default_value: e.target.value }))} />
              </div>
              <div className="flex items-end pb-1">
                <div className="flex items-center gap-2">
                  <Checkbox checked={form.is_required} onCheckedChange={(v) => setForm((p) => ({ ...p, is_required: !!v }))} id="req" />
                  <Label htmlFor="req" className="text-sm font-normal">Required field</Label>
                </div>
              </div>
            </div>

            {/* Validation for numeric */}
            {isNumericType && (
              <div className="space-y-1.5">
                <Label>Validation</Label>
                <div className="grid grid-cols-2 gap-3">
                  <Input
                    type="number"
                    placeholder="Min value"
                    value={(form.validation_rules as any)?.min ?? ""}
                    onChange={(e) => setForm((p) => ({ ...p, validation_rules: { ...p.validation_rules, min: e.target.value ? Number(e.target.value) : undefined } }))}
                  />
                  <Input
                    type="number"
                    placeholder="Max value"
                    value={(form.validation_rules as any)?.max ?? ""}
                    onChange={(e) => setForm((p) => ({ ...p, validation_rules: { ...p.validation_rules, max: e.target.value ? Number(e.target.value) : undefined } }))}
                  />
                </div>
              </div>
            )}

            <Separator />

            {/* Reporting */}
            <div className="space-y-2">
              <Label className="text-sm font-medium">Reporting Properties</Label>
              <div className="grid grid-cols-2 gap-x-4 gap-y-2">
                {[
                  { key: "is_filterable", label: "Filterable" },
                  { key: "is_sortable", label: "Sortable" },
                  { key: "is_groupable", label: "Groupable" },
                  { key: "is_summable", label: "Summable", numeric: true },
                  { key: "is_chartable", label: "Use in Charts" },
                ].map((prop) => (
                  <div key={prop.key} className="flex items-center gap-2">
                    <Checkbox
                      checked={(form as any)[prop.key]}
                      onCheckedChange={(v) => setForm((p) => ({ ...p, [prop.key]: !!v }))}
                      id={prop.key}
                      disabled={prop.numeric && !isNumericType}
                    />
                    <Label htmlFor={prop.key} className="text-sm font-normal">{prop.label}</Label>
                  </div>
                ))}
              </div>
            </div>
          </div>
          <DialogFooter className="mt-4">
            <Button variant="outline" onClick={closeDialog}>Cancel</Button>
            <Button onClick={handleSave} disabled={saveMutation.isPending}>
              {saveMutation.isPending ? "Saving..." : editingId ? "Update Field" : "Create Field"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete confirmation */}
      <AlertDialog open={!!deleteId} onOpenChange={(o) => !o && setDeleteId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Custom Field?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently delete this field definition and all associated values. This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => deleteId && deleteMutation.mutate(deleteId)} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
