import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { format } from "date-fns";
import ReactMarkdown from "react-markdown";
import { Plus, ArrowLeft, Trash2, Pencil, Save, X, Loader2, FileText } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { Navigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";

interface Report {
  id: string;
  report_date: string;
  title: string;
  summary_md: string;
  source: string | null;
  created_at: string;
  metadata: any;
}

export default function CallIntelligenceReports() {
  const { isAdmin, isManager, loading: authLoading } = useAuth();
  const navigate = useNavigate();
  const [reports, setReports] = useState<Report[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Report | null>(null);
  const [editing, setEditing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ title: "", report_date: format(new Date(), "yyyy-MM-dd"), summary_md: "" });
  const [saving, setSaving] = useState(false);

  const load = async () => {
    setLoading(true);
    const { data, error } = await supabase
      .from("call_intelligence_reports")
      .select("*")
      .order("report_date", { ascending: false })
      .order("created_at", { ascending: false });
    if (error) toast.error("Failed to load", { description: error.message });
    setReports((data as Report[]) || []);
    setLoading(false);
  };

  useEffect(() => { load(); }, []);

  if (authLoading) return <div className="p-8 flex justify-center"><Loader2 className="animate-spin" /></div>;
  if (!isAdmin) return <Navigate to="/home" replace />;

  const startCreate = () => {
    setForm({ title: `Call & Text Intelligence — ${format(new Date(), "MMM d, yyyy")}`, report_date: format(new Date(), "yyyy-MM-dd"), summary_md: "" });
    setCreating(true);
    setSelected(null);
    setEditing(false);
  };

  const startEdit = (r: Report) => {
    setForm({ title: r.title, report_date: r.report_date, summary_md: r.summary_md });
    setEditing(true);
  };

  const save = async () => {
    if (!form.title.trim() || !form.summary_md.trim()) {
      toast.error("Title and summary are required");
      return;
    }
    setSaving(true);
    // created_by comes off this call; an unnoticed failure files the report
    // under nobody.
    const { data: userData, error: userError } = await supabase.auth.getUser();
    if (userError) {
      setSaving(false);
      toast.error("Save failed", { description: userError.message });
      return;
    }
    const user = userData.user;
    if (creating) {
      const { data, error } = await supabase
        .from("call_intelligence_reports")
        .insert({ ...form, created_by: user?.id, source: "manual" })
        .select()
        .single();
      setSaving(false);
      if (error) return toast.error("Save failed", { description: error.message });
      toast.success("Report created");
      setCreating(false);
      setSelected(data as Report);
      load();
    } else if (selected) {
      const { data, error } = await supabase
        .from("call_intelligence_reports")
        .update({ title: form.title, report_date: form.report_date, summary_md: form.summary_md })
        .eq("id", selected.id)
        .select()
        .single();
      setSaving(false);
      if (error) return toast.error("Save failed", { description: error.message });
      toast.success("Report updated");
      setEditing(false);
      setSelected(data as Report);
      load();
    }
  };

  const del = async (id: string) => {
    if (!confirm("Delete this report?")) return;
    const { error } = await supabase.from("call_intelligence_reports").delete().eq("id", id);
    if (error) return toast.error("Delete failed", { description: error.message });
    toast.success("Deleted");
    setSelected(null);
    load();
  };

  // Detail / edit / create view
  if (selected || creating) {
    const isEditMode = creating || editing;
    return (
      <div className="container w-full px-4 py-6 space-y-4">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <Button variant="ghost" size="sm" onClick={() => { setSelected(null); setCreating(false); setEditing(false); }}>
            <ArrowLeft className="w-4 h-4 mr-1" /> Back to list
          </Button>
          <div className="flex items-center gap-2">
            {!isEditMode && selected && (
              <>
                <Button variant="outline" size="sm" onClick={() => startEdit(selected)}>
                  <Pencil className="w-4 h-4 mr-1" /> Edit
                </Button>
                {isAdmin && (
                  <Button variant="outline" size="sm" onClick={() => del(selected.id)}>
                    <Trash2 className="w-4 h-4 mr-1" /> Delete
                  </Button>
                )}
              </>
            )}
            {isEditMode && (
              <>
                <Button variant="ghost" size="sm" onClick={() => { setEditing(false); setCreating(false); if (selected) setForm({ title: selected.title, report_date: selected.report_date, summary_md: selected.summary_md }); }}>
                  <X className="w-4 h-4 mr-1" /> Cancel
                </Button>
                <Button size="sm" onClick={save} disabled={saving}>
                  {saving ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <Save className="w-4 h-4 mr-1" />} Save
                </Button>
              </>
            )}
          </div>
        </div>

        {isEditMode ? (
          <Card className="p-4 space-y-3">
            <div>
              <label className="text-xs text-muted-foreground">Title</label>
              <Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
            </div>
            <div>
              <label className="text-xs text-muted-foreground">Report date</label>
              <Input type="date" value={form.report_date} onChange={(e) => setForm({ ...form, report_date: e.target.value })} />
            </div>
            <div>
              <label className="text-xs text-muted-foreground">Summary (markdown)</label>
              <Textarea value={form.summary_md} onChange={(e) => setForm({ ...form, summary_md: e.target.value })} rows={24} className="font-mono text-sm" />
            </div>
          </Card>
        ) : selected && (
          <Card className="p-6">
            <div className="mb-4">
              <h1 className="text-2xl font-bold">{selected.title}</h1>
              <div className="flex items-center gap-2 mt-1 text-sm text-muted-foreground">
                <span>{format(new Date(selected.report_date + "T00:00:00"), "EEEE, MMMM d, yyyy")}</span>
                {selected.source && <Badge variant="secondary">{selected.source}</Badge>}
              </div>
            </div>
            <div className="prose prose-sm max-w-none dark:prose-invert">
              <ReactMarkdown>{selected.summary_md}</ReactMarkdown>
            </div>
          </Card>
        )}
      </div>
    );
  }

  return (
    <div className="container w-full px-4 py-6 space-y-4">
      <div className="flex items-start justify-between gap-2 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold">Call Intelligence</h1>
          <p className="text-sm text-muted-foreground">Daily AI-generated reports on calls & texts.</p>
        </div>
        <Button onClick={startCreate}>
          <Plus className="w-4 h-4 mr-1" /> New report
        </Button>
      </div>

      {loading ? (
        <div className="flex justify-center py-12"><Loader2 className="animate-spin" /></div>
      ) : reports.length === 0 ? (
        <Card className="p-12 text-center text-muted-foreground">
          <FileText className="w-10 h-10 mx-auto mb-3 opacity-50" />
          <p className="font-medium">No reports yet</p>
          <p className="text-sm">Reports written by Claude (or manually added) will appear here.</p>
        </Card>
      ) : (
        <div className="space-y-2">
          {reports.map((r) => (
            <Card key={r.id} className="p-4 hover:bg-muted/30 cursor-pointer transition" onClick={() => setSelected(r)}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="font-semibold truncate">{r.title}</div>
                  <div className="text-xs text-muted-foreground mt-1">
                    {format(new Date(r.report_date + "T00:00:00"), "MMM d, yyyy")}
                    {r.source && <span className="ml-2">• {r.source}</span>}
                  </div>
                  <div className="text-sm text-muted-foreground mt-2 line-clamp-2">
                    {r.summary_md.replace(/[#*_>`]/g, "").slice(0, 200)}
                  </div>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}