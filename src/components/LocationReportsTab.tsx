import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { FileText, Loader2, Pencil, Plus, StickyNote, Trash2, Download } from "lucide-react";
import { toDateOnlyString } from "@/lib/date-only";
import { tenantPath } from "@/lib/storage-paths";
import { openExternal } from "@/lib/open-external";

export const REPORT_TYPE_LABELS: Record<string, string> = {
  pool_inspection: "Pool Inspection",
  initial_inspection: "Initial Pool Inspection",
  leak_detection: "Leak Detection",
  equipment_inspection: "Equipment Inspection",
  water_analysis: "Water Analysis",
  health_inspection: "Health Inspection",
  survey: "Survey",
  hoa_document: "HOA Document",
  permit: "Permit",
  warranty: "Warranty / Manual",
  other: "Other",
};

interface Props {
  locationId: string;
  customerId: string | null;
  canEdit: boolean;
}

export default function LocationReportsTab({ locationId, customerId, canEdit }: Props) {
  const { isAdmin, user, companyId } = useAuth();
  const { toast } = useToast();

  const [noteOpen, setNoteOpen] = useState(false);
  const [noteBody, setNoteBody] = useState("");
  const [noteSaving, setNoteSaving] = useState(false);
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);

  const [reportOpen, setReportOpen] = useState(false);
  const [reportSaving, setReportSaving] = useState(false);
  const [reportFile, setReportFile] = useState<File | null>(null);
  const [editingReportId, setEditingReportId] = useState<string | null>(null);
  const [reportForm, setReportForm] = useState({
    title: "", report_type: "pool_inspection", source: "internal",
    performed_by: "", report_date: toDateOnlyString(new Date()), notes: "",
  });

  const { data: profilesData = [] } = useQuery({
    queryKey: ["profiles-basic"],
    queryFn: async () => {
      const { data, error: profilesError } = await supabase.from("profiles").select("user_id, full_name").order("full_name");
      if (profilesError) throw profilesError;
      return data || [];
    },
    staleTime: 1000 * 60 * 10,
  });
  const names: Record<string, string> = {};
  (profilesData as any[]).forEach((p) => { if (p?.user_id) names[p.user_id] = p.full_name; });

  const { data: notes = [], refetch: refetchNotes } = useQuery({
    queryKey: ["location-notes", locationId],
    enabled: !!locationId,
    queryFn: async () => {
      const { data, error } = await (supabase as any).from("customer_comments")
        .select("id, body, user_id, created_at")
        .eq("property_id", locationId)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data || [];
    },
  });

  const { data: reports = [], refetch: refetchReports } = useQuery({
    queryKey: ["location-reports", locationId],
    enabled: !!locationId,
    queryFn: async () => {
      const { data, error } = await (supabase as any).from("customer_reports")
        .select("*")
        .eq("property_id", locationId)
        .order("report_date", { ascending: false });
      if (error) throw error;
      return data || [];
    },
  });

  const downloadFile = async (path: string, name?: string | null) => {
    const { data, error } = await supabase.storage.from("customer-reports").createSignedUrl(path, 3600);
    if (error || !data?.signedUrl) { toast({ title: "Could not open the file", variant: "destructive" }); return; }
    openExternal(data.signedUrl);
  };

  const feed = [
    ...reports.map((r: any) => ({ kind: "report" as const, date: r.report_date || r.created_at, data: r })),
    ...notes.map((n: any) => ({ kind: "note" as const, date: n.created_at, data: n })),
  ].sort((a, b) => (a.date < b.date ? 1 : -1));

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <h3 className="font-semibold text-foreground">Reports & Notes</h3>
        {canEdit && (
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => { setEditingNoteId(null); setNoteBody(""); setNoteOpen(true); }}>
              <StickyNote className="h-3.5 w-3.5 mr-1" /> New Note
            </Button>
            <Button size="sm" onClick={() => {
              setEditingReportId(null); setReportFile(null);
              setReportForm({ title: "", report_type: "pool_inspection", source: "internal", performed_by: "", report_date: toDateOnlyString(new Date()), notes: "" });
              setReportOpen(true);
            }}>
              <Plus className="h-3.5 w-3.5 mr-1" /> New Report
            </Button>
          </div>
        )}
      </div>

      {feed.length === 0 ? (
        <p className="text-sm text-muted-foreground">No reports or notes for this property yet.</p>
      ) : (
        <div className="rounded-lg border border-border divide-y divide-border">
          {feed.map((item) => {
            const r: any = item.data;
            const mine = item.kind === "note" ? r.user_id === user?.id : r.created_by === user?.id;
            return (
              <div key={`${item.kind}-${r.id}`} className="flex items-start gap-3 p-3">
                <div className="h-8 w-8 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
                  {item.kind === "note"
                    ? <StickyNote className="h-4 w-4 text-primary" strokeWidth={2.5} />
                    : <FileText className="h-4 w-4 text-primary" strokeWidth={2.5} />}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <Badge variant="secondary" className="text-[10px] px-1.5 py-0">{item.kind}</Badge>
                    {item.kind === "report" && (
                      <>
                        <Badge variant="outline" className="text-[10px] px-1.5 py-0">{REPORT_TYPE_LABELS[r.report_type] || r.report_type}</Badge>
                        <Badge variant="outline" className="text-[10px] px-1.5 py-0">{r.source === "external" ? "External" : "Internal"}</Badge>
                      </>
                    )}
                    <span className="text-xs text-muted-foreground">{item.date ? format(new Date(item.date), "MMM d, yyyy") : ""}</span>
                    <span className="text-xs text-muted-foreground">
                      · {item.kind === "note" ? (names[r.user_id] || "Unknown user") : (r.performed_by || names[r.created_by] || "—")}
                    </span>
                  </div>
                  {item.kind === "report" && <p className="text-sm font-medium text-foreground mt-1">{r.title}</p>}
                  {(item.kind === "note" ? r.body : r.notes) && (
                    <p className="text-sm text-foreground whitespace-pre-wrap break-words mt-1">{item.kind === "note" ? r.body : r.notes}</p>
                  )}
                  {item.kind === "report" && r.file_path && (
                    <Button variant="link" size="sm" className="px-0 h-auto text-xs" onClick={() => downloadFile(r.file_path, r.file_name)}>
                      <Download className="h-3 w-3 mr-1" /> {r.file_name || "Attachment"}
                    </Button>
                  )}
                  {item.kind === "report" && r.ai_status === "pending" && (
                    <p className="text-xs text-muted-foreground mt-1 flex items-center gap-1"><Loader2 className="h-3 w-3 animate-spin" /> Reading the document with AI…</p>
                  )}
                  {item.kind === "report" && r.ai_summary && (
                    <div className="mt-2 rounded-md bg-muted/40 p-2">
                      <p className="text-xs text-foreground whitespace-pre-wrap">{r.ai_summary}</p>
                      {Array.isArray(r.ai_key_points) && r.ai_key_points.length > 0 && (
                        <ul className="list-disc pl-4 mt-1 space-y-0.5">
                          {r.ai_key_points.map((p: string, i: number) => (<li key={i} className="text-xs text-muted-foreground">{p}</li>))}
                        </ul>
                      )}
                    </div>
                  )}
                </div>
                {(isAdmin || mine) && (
                  <div className="flex items-center gap-1 shrink-0">
                    <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => {
                      if (item.kind === "note") { setEditingNoteId(r.id); setNoteBody(r.body || ""); setNoteOpen(true); }
                      else {
                        setEditingReportId(r.id); setReportFile(null);
                        setReportForm({
                          title: r.title || "", report_type: r.report_type || "pool_inspection", source: r.source || "internal",
                          performed_by: r.performed_by || "", report_date: r.report_date || toDateOnlyString(new Date()), notes: r.notes || "",
                        });
                        setReportOpen(true);
                      }
                    }}>
                      <Pencil className="h-3.5 w-3.5 text-muted-foreground" />
                    </Button>
                    <Button variant="ghost" size="icon" className="h-7 w-7" onClick={async () => {
                      if (!window.confirm(`Delete this ${item.kind}?`)) return;
                      const table = item.kind === "note" ? "customer_comments" : "customer_reports";
                      // A delete that RLS refuses matches no rows and returns no error.
                      const { data, error } = await (supabase as any).from(table).delete().eq("id", r.id).select("id");
                      if (error) { toast({ title: `Could not delete ${item.kind}`, variant: "destructive" }); return; }
                      if (!data?.length) {
                        toast({ title: `Could not delete ${item.kind}`, description: `You may not have permission to remove this ${item.kind}.`, variant: "destructive" });
                        return;
                      }
                      if (item.kind === "note") refetchNotes(); else refetchReports();
                    }}>
                      <Trash2 className="h-3.5 w-3.5 text-muted-foreground" />
                    </Button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Note dialog */}
      <Dialog open={noteOpen} onOpenChange={(o) => { setNoteOpen(o); if (!o) { setEditingNoteId(null); setNoteBody(""); } }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{editingNoteId ? "Edit Note" : "New Note"}</DialogTitle>
            <DialogDescription>Internal note attached to this property.</DialogDescription>
          </DialogHeader>
          <Textarea value={noteBody} onChange={(e) => setNoteBody(e.target.value)} rows={5} placeholder="Write a note..." />
          <DialogFooter>
            <Button variant="outline" onClick={() => setNoteOpen(false)} disabled={noteSaving}>Cancel</Button>
            <Button disabled={!noteBody.trim() || noteSaving} onClick={async () => {
              if (!user) return;
              setNoteSaving(true);
              // An edit that RLS refuses matches no rows and returns no error, so
              // both writes return the row and an empty result is a refusal.
              const { data, error } = editingNoteId
                ? await (supabase as any).from("customer_comments").update({ body: noteBody.trim() }).eq("id", editingNoteId).select("id")
                : await (supabase as any).from("customer_comments").insert({ customer_id: customerId, property_id: locationId, user_id: user.id, body: noteBody.trim() }).select("id");
              setNoteSaving(false);
              if (error) { toast({ title: "Could not save note", variant: "destructive" }); return; }
              if (!data?.length) {
                toast({ title: "Note not saved", description: "You can only edit your own notes.", variant: "destructive" });
                return;
              }
              setNoteOpen(false); setNoteBody(""); setEditingNoteId(null); refetchNotes();
            }}>
              {noteSaving ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : null} Save Note
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Report dialog */}
      <Dialog open={reportOpen} onOpenChange={(o) => { setReportOpen(o); if (!o) { setEditingReportId(null); setReportFile(null); } }}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editingReportId ? "Edit Report" : "New Report"}</DialogTitle>
            <DialogDescription>
              Upload any report or document for this property — pool inspections, health inspection reports, surveys,
              HOA documents, permits and warranties. Performed by us or an outside company.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Title <span className="text-destructive">*</span></Label>
              <Input value={reportForm.title} onChange={(e) => setReportForm({ ...reportForm, title: e.target.value })} placeholder="e.g. Leak Detection Report" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Report type</Label>
                <Select value={reportForm.report_type} onValueChange={(v) => setReportForm({ ...reportForm, report_type: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {Object.entries(REPORT_TYPE_LABELS).map(([v, l]) => (<SelectItem key={v} value={v}>{l}</SelectItem>))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Source</Label>
                <Select value={reportForm.source} onValueChange={(v) => setReportForm({ ...reportForm, source: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="internal">Internal (us)</SelectItem>
                    <SelectItem value="external">External company</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>{reportForm.source === "external" ? "Company / inspector" : "Technician / inspector"}</Label>
                <Input value={reportForm.performed_by} onChange={(e) => setReportForm({ ...reportForm, performed_by: e.target.value })} />
              </div>
              <div>
                <Label>Report date</Label>
                <Input type="date" value={reportForm.report_date} onChange={(e) => setReportForm({ ...reportForm, report_date: e.target.value })} />
              </div>
            </div>
            <div>
              <Label>{editingReportId ? "Replace attachment (optional)" : "Attachment (PDF or image)"}</Label>
              <Input type="file" accept="application/pdf,image/*" onChange={(e) => setReportFile(e.target.files?.[0] || null)} />
            </div>
            <div>
              <Label>Notes</Label>
              <Textarea rows={3} value={reportForm.notes} onChange={(e) => setReportForm({ ...reportForm, notes: e.target.value })} placeholder="Findings, recommendations..." />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setReportOpen(false)} disabled={reportSaving}>Cancel</Button>
            <Button disabled={!reportForm.title.trim() || reportSaving} onClick={async () => {
              setReportSaving(true);
              let filePath: string | null = null;
              if (reportFile) {
                // Storage is tenant-fenced: every object path must start with the company id.
                if (!companyId) { setReportSaving(false); toast({ title: "Could not upload the file", variant: "destructive" }); return; }
                const ext = reportFile.name.split(".").pop() || "dat";
                const path = tenantPath(companyId, "customer-reports", customerId || locationId, `${crypto.randomUUID()}.${ext}`);
                const { error: upErr } = await supabase.storage.from("customer-reports")
                  .upload(path, reportFile, { contentType: reportFile.type || undefined, upsert: false });
                if (upErr) { setReportSaving(false); toast({ title: "Could not upload the file", variant: "destructive" }); return; }
                filePath = path;
              }
              const baseFields = {
                property_id: locationId,
                title: reportForm.title.trim(),
                report_type: reportForm.report_type,
                source: reportForm.source,
                performed_by: reportForm.performed_by.trim() || null,
                report_date: reportForm.report_date,
                notes: reportForm.notes.trim() || null,
              };
              const { data: saved, error } = editingReportId
                ? await (supabase as any).from("customer_reports").update({
                    ...baseFields,
                    ...(filePath ? { file_path: filePath, file_name: reportFile?.name || null, mime_type: reportFile?.type || null, ai_status: "pending", ai_summary: null, ai_key_points: [], ai_error: null } : {}),
                  }).eq("id", editingReportId).select("id").single()
                : await (supabase as any).from("customer_reports").insert({
                    customer_id: customerId,
                    ...baseFields,
                    file_path: filePath,
                    file_name: reportFile?.name || null,
                    mime_type: reportFile?.type || null,
                    ai_status: filePath ? "pending" : null,
                  }).select("id").single();
              setReportSaving(false);
              if (error) { toast({ title: "Could not save report", description: error.message, variant: "destructive" }); return; }
              const wasEditing = !!editingReportId;
              setReportOpen(false); setReportFile(null); setEditingReportId(null);
              refetchReports();
              toast({ title: wasEditing ? "Report updated" : "Report added" });
              if (filePath && saved?.id) {
                supabase.functions.invoke("summarize-customer-report", { body: { report_id: saved.id } })
                  .then(({ error: fnErr }) => {
                    refetchReports();
                    if (fnErr) toast({ title: "AI summary failed", variant: "destructive" });
                    else toast({ title: "AI summary ready" });
                  });
              }
            }}>
              {reportSaving ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : null} Save Report
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
