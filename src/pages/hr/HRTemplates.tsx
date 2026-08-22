import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { ArrowLeft, Plus, Pencil, Trash2 } from "lucide-react";
import { toast } from "@/components/ui/use-toast";
import { useAuth } from "@/hooks/useAuth";
import MobileHeader from "@/components/MobileHeader";

const MERGE_FIELDS = [
  "first_name","last_name","full_name","email","phone","title","department",
  "hire_date","pay_rate","pay_type","address","today",
];

export default function HRTemplates() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const [templates, setTemplates] = useState<any[]>([]);
  const [editing, setEditing] = useState<any>(null);
  const [open, setOpen] = useState(false);

  const load = async () => {
    const { data } = await supabase.from("hr_document_templates").select("*").order("name");
    setTemplates(data || []);
  };
  useEffect(() => { load(); }, []);

  const startNew = () => {
    setEditing({ name: "", description: "", category: "", body_html: "", is_active: true });
    setOpen(true);
  };

  const save = async () => {
    if (!editing.name) {
      toast({ title: "Name required", variant: "destructive" });
      return;
    }
    const payload = {
      name: editing.name,
      description: editing.description,
      category: editing.category,
      body_html: editing.body_html,
      is_active: editing.is_active,
    };
    const { error } = editing.id
      ? await supabase.from("hr_document_templates").update(payload).eq("id", editing.id)
      : await supabase.from("hr_document_templates").insert({ ...payload, created_by: user?.id });
    if (error) {
      toast({ title: "Error", description: error.message, variant: "destructive" });
      return;
    }
    toast({ title: "Saved" });
    setOpen(false);
    setEditing(null);
    load();
  };

  const remove = async (id: string) => {
    if (!confirm("Delete this template?")) return;
    await supabase.from("hr_document_templates").delete().eq("id", id);
    load();
  };

  return (
    <>
      <MobileHeader title="Document Templates" showBack />
      <div className="w-full p-4 space-y-2">
        <div className="flex items-center justify-between">
          <Button variant="ghost" size="sm" onClick={() => navigate("/hr")}>
            <ArrowLeft className="h-4 w-4 mr-1" />Back to HR
          </Button>
          <Button onClick={startNew}><Plus className="h-4 w-4 mr-2" />New Template</Button>
        </div>

        <Card>
          <CardHeader>
            <CardTitle>Templates</CardTitle>
            <p className="text-xs text-muted-foreground">
              Use <code className="bg-muted px-1 rounded">{`{{first_name}}`}</code>, <code className="bg-muted px-1 rounded">{`{{title}}`}</code>, etc. — they'll be replaced with employee data when generating a document.
            </p>
          </CardHeader>
          <CardContent className="p-0">
            {templates.length === 0 ? (
              <div className="p-6 text-center text-muted-foreground text-sm">No templates yet.</div>
            ) : (
              <div className="divide-y">
                {templates.map(t => (
                  <div key={t.id} className="flex items-center justify-between p-3">
                    <div>
                      <div className="font-medium">{t.name}</div>
                      <div className="text-xs text-muted-foreground">{t.category || "Uncategorized"} · {t.description || "No description"}</div>
                    </div>
                    <div className="flex gap-1">
                      <Button size="icon" variant="ghost" onClick={() => { setEditing(t); setOpen(true); }}>
                        <Pencil className="h-4 w-4" />
                      </Button>
                      <Button size="icon" variant="ghost" onClick={() => remove(t.id)}>
                        <Trash2 className="h-4 w-4 text-destructive" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      <Dialog open={open} onOpenChange={(v) => { setOpen(v); if (!v) setEditing(null); }}>
        <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>{editing?.id ? "Edit" : "New"} Template</DialogTitle></DialogHeader>
          {editing && (
            <div className="space-y-3">
              <div><Label>Name</Label><Input value={editing.name} onChange={e => setEditing({ ...editing, name: e.target.value })} /></div>
              <div className="grid grid-cols-2 gap-3">
                <div><Label>Category</Label><Input placeholder="Onboarding, Tax, Agreement…" value={editing.category || ""} onChange={e => setEditing({ ...editing, category: e.target.value })} /></div>
                <div><Label>Description</Label><Input value={editing.description || ""} onChange={e => setEditing({ ...editing, description: e.target.value })} /></div>
              </div>
              <div>
                <Label>Body</Label>
                <Textarea
                  rows={14}
                  value={editing.body_html || ""}
                  onChange={e => setEditing({ ...editing, body_html: e.target.value })}
                  placeholder="Dear {{first_name}}, ..."
                  className="font-mono text-sm"
                />
              </div>
              <div className="text-xs text-muted-foreground">
                <div className="font-semibold mb-1">Available merge fields (click to copy):</div>
                <div className="flex flex-wrap gap-1">
                  {MERGE_FIELDS.map(f => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => {
                        const tag = `{{${f}}}`;
                        setEditing({ ...editing, body_html: (editing.body_html || "") + tag });
                      }}
                      className="bg-muted hover:bg-muted/70 px-2 py-0.5 rounded text-xs"
                    >
                      {`{{${f}}}`}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button onClick={save}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}