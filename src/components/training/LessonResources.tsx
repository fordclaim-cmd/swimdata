import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useCanEditTraining } from "@/hooks/useCanEditTraining";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Paperclip, Plus, Trash2, Download, ExternalLink, FileText, Loader2 } from "lucide-react";
import { getSignedUrl } from "@/lib/storage-utils";
import { safeOpenExternal } from "@/lib/safe-href";
import { toast } from "sonner";

interface Resource {
  id: string;
  title: string;
  file_path: string | null;
  external_url: string | null;
  file_size_bytes: number | null;
  mime_type: string | null;
}

function formatBytes(b: number | null) {
  if (!b) return "";
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(0)} KB`;
  return `${(b / 1024 / 1024).toFixed(1)} MB`;
}

export function LessonResources({ lessonId }: { lessonId: string }) {
  const isAdmin = useCanEditTraining();
  const [items, setItems] = useState<Resource[]>([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"file" | "link">("file");
  const [title, setTitle] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [url, setUrl] = useState("");
  const [saving, setSaving] = useState(false);

  const load = async () => {
    setLoading(true);
    const { data } = await supabase
      .from("training_lesson_resources")
      .select("*")
      .eq("lesson_id", lessonId)
      .order("sort_order")
      .order("created_at");
    setItems((data || []) as Resource[]);
    setLoading(false);
  };

  useEffect(() => { load(); }, [lessonId]);

  const reset = () => { setTitle(""); setFile(null); setUrl(""); setTab("file"); };

  const add = async () => {
    if (!title.trim()) { toast.error("Title required"); return; }
    if (tab === "file" && !file) { toast.error("Select a file"); return; }
    if (tab === "link" && !url.trim()) { toast.error("Enter a URL"); return; }
    setSaving(true);
    const payload: Record<string, unknown> = { lesson_id: lessonId, title: title.trim(), sort_order: items.length };
    if (tab === "file" && file) {
      const ext = file.name.split(".").pop() || "bin";
      const path = `${lessonId}/${crypto.randomUUID()}.${ext}`;
      const { error: upErr } = await supabase.storage.from("training-pdfs").upload(path, file);
      if (upErr) { setSaving(false); toast.error(upErr.message); return; }
      payload.file_path = `training-pdfs/${path}`;
      payload.file_size_bytes = file.size;
      payload.mime_type = file.type || null;
    } else {
      payload.external_url = url.trim();
    }
    const { error } = await supabase
      .from("training_lesson_resources")
      .insert(payload as { lesson_id: string; title: string; sort_order: number; external_url?: string; file_path?: string; file_size_bytes?: number; mime_type?: string; });
    setSaving(false);
    if (error) { toast.error(error.message); return; }
    setOpen(false); reset(); load();
    toast.success("Resource added");
  };

  const remove = async (r: Resource) => {
    if (!confirm(`Remove "${r.title}"?`)) return;
    await supabase.from("training_lesson_resources").delete().eq("id", r.id);
    if (r.file_path) {
      const slash = r.file_path.indexOf("/");
      const bucket = r.file_path.substring(0, slash);
      const path = r.file_path.substring(slash + 1);
      await supabase.storage.from(bucket).remove([path]);
    }
    load();
    toast.success("Removed");
  };

  const openResource = async (r: Resource) => {
    if (r.external_url) { safeOpenExternal(r.external_url); return; }
    if (r.file_path) {
      const signed = await getSignedUrl(r.file_path, 3600);
      safeOpenExternal(signed);
    }
  };

  if (loading) return null;
  if (!items.length && !isAdmin) return null;

  return (
    <Card>
      <CardContent className="p-4 space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold flex items-center gap-2">
            <Paperclip className="h-4 w-4 text-primary" strokeWidth={2.5} />
            Resources {items.length > 0 && <span className="text-muted-foreground font-normal">({items.length})</span>}
          </h3>
          {isAdmin && (
            <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
              <Plus className="h-4 w-4 mr-1" strokeWidth={2.5} /> Add
            </Button>
          )}
        </div>
        {items.length === 0 ? (
          <p className="text-sm text-muted-foreground py-2">No resources attached.</p>
        ) : (
          <div className="space-y-1">
            {items.map((r) => (
              <div key={r.id} className="flex items-center gap-2 p-2 rounded-md hover:bg-muted/50 group">
                {r.external_url ? (
                  <ExternalLink className="h-4 w-4 text-primary shrink-0" strokeWidth={2.5} />
                ) : (
                  <FileText className="h-4 w-4 text-primary shrink-0" strokeWidth={2.5} />
                )}
                <button onClick={() => openResource(r)} className="flex-1 text-left text-sm hover:underline truncate">
                  {r.title}
                </button>
                {r.file_size_bytes && <span className="text-xs text-muted-foreground">{formatBytes(r.file_size_bytes)}</span>}
                <Button size="sm" variant="ghost" onClick={() => openResource(r)} title={r.external_url ? "Open" : "Download"}>
                  {r.external_url ? <ExternalLink className="h-4 w-4" strokeWidth={2.5} /> : <Download className="h-4 w-4" strokeWidth={2.5} />}
                </Button>
                {isAdmin && (
                  <Button size="sm" variant="ghost" onClick={() => remove(r)} className="opacity-0 group-hover:opacity-100">
                    <Trash2 className="h-4 w-4 text-destructive" strokeWidth={2.5} />
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
      </CardContent>

      <Dialog open={open} onOpenChange={(v) => { setOpen(v); if (!v) reset(); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Add resource</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Title <span className="text-destructive">*</span></Label>
              <Input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Pool chemistry handout" />
            </div>
            <Tabs value={tab} onValueChange={(v: string) => setTab(v as "file" | "link")}>
              <TabsList className="grid w-full grid-cols-2">
                <TabsTrigger value="file">Upload file</TabsTrigger>
                <TabsTrigger value="link">External link</TabsTrigger>
              </TabsList>
              <TabsContent value="file" className="pt-2">
                <Input type="file" onChange={(e) => setFile(e.target.files?.[0] || null)} />
                <p className="text-xs text-muted-foreground mt-1">PDF, image, doc, video — any file type.</p>
              </TabsContent>
              <TabsContent value="link" className="pt-2">
                <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://..." />
              </TabsContent>
            </Tabs>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setOpen(false); reset(); }}>Cancel</Button>
            <Button onClick={add} disabled={saving}>
              {saving && <Loader2 className="h-4 w-4 animate-spin mr-1" />} Add resource
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}