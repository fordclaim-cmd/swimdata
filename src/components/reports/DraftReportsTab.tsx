import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { toast } from "sonner";
import { parseDateOnly } from "@/lib/date-only";
import {
  Loader2,
  Mail,
  Eye,
  Trash2,
  Send,
  AlertTriangle,
  Search as SearchIcon,
  CheckCircle2,
  Clock,
} from "lucide-react";

interface DraftRow {
  id: string;
  visit_id: string;
  location_id: string;
  customer_id: string | null;
  recipient_email: string;
  created_at: string;
  // joined
  location_name?: string | null;
  location_address?: string | null;
  customer_name?: string | null;
  customer_business?: string | null;
  customer_email?: string | null;
  visit_date?: string | null;
  visit_notes?: string | null;
}

export default function DraftReportsTab() {
  const [loading, setLoading] = useState(true);
  const [drafts, setDrafts] = useState<DraftRow[]>([]);
  const [search, setSearch] = useState("");
  const [active, setActive] = useState<DraftRow | null>(null);
  const [recipient, setRecipient] = useState("");
  const [sending, setSending] = useState(false);
  const [confirmDiscardId, setConfirmDiscardId] = useState<string | null>(null);
  const [preview, setPreview] = useState<any | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);

  const load = async () => {
    setLoading(true);
    const { data, error } = await supabase
      .from("customer_report_sends")
      .select(
        "id, visit_id, property_id, customer_id, recipient_email, created_at, locations(name, address), customers(name, business_name, email), visits(scheduled_date, completed_at, notes)"
      )
      .eq("is_draft", true)
      .order("created_at", { ascending: false });
    setLoading(false);
    if (error) {
      toast.error("Could not load drafts", { description: error.message });
      return;
    }
    setDrafts(
      (data || []).map((r: any) => ({
        id: r.id,
        visit_id: r.visit_id,
        location_id: r.property_id,
        customer_id: r.customer_id,
        recipient_email: r.recipient_email,
        created_at: r.created_at,
        location_name: r.locations?.name ?? null,
        location_address: r.locations?.address ?? null,
        customer_name: r.customers?.name ?? null,
        customer_business: r.customers?.business_name ?? null,
        customer_email: r.customers?.email ?? null,
        visit_date: r.visits?.completed_at || r.visits?.scheduled_date || null,
        visit_notes: r.visits?.notes ?? null,
      }))
    );
  };

  useEffect(() => { load(); }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return drafts;
    return drafts.filter((d) => {
      const hay = [
        d.location_name,
        d.location_address,
        d.customer_name,
        d.customer_business,
        d.customer_email,
        d.recipient_email,
      ].filter(Boolean).join(" ").toLowerCase();
      return hay.includes(q);
    });
  }, [drafts, search]);

  const openDraft = async (d: DraftRow) => {
    setActive(d);
    setRecipient(
      d.recipient_email && d.recipient_email !== "unknown@pending.local"
        ? d.recipient_email
        : d.customer_email || ""
    );
    setPreview(null);
    setPreviewLoading(true);
    const { data, error } = await supabase.functions.invoke("send-visit-report", {
      body: { visit_id: d.visit_id, preview: true },
    });
    setPreviewLoading(false);
    if (error || (data as any)?.error) {
      toast.error("Could not build preview", {
        description: (data as any)?.error || error?.message,
      });
      return;
    }
    setPreview((data as any)?.preview ?? null);
  };

  const approveAndSend = async () => {
    if (!active) return;
    if (!recipient.trim() || !/^.+@.+\..+$/.test(recipient.trim())) {
      toast.error("Please enter a valid recipient email");
      return;
    }
    setSending(true);
    const { data, error } = await supabase.functions.invoke("send-visit-report", {
      body: { visit_id: active.visit_id, recipient_email: recipient.trim() },
    });
    if (error || (data as any)?.error) {
      setSending(false);
      toast.error("Could not send report", {
        description: (data as any)?.error || error?.message,
      });
      return;
    }
    // The send-visit-report function inserts its own send row; remove the draft.
    await supabase.from("customer_report_sends").delete().eq("id", active.id);
    setSending(false);
    setActive(null);
    setDrafts((prev) => prev.filter((d) => d.id !== active.id));
    toast.success("Report sent", { description: `Email queued for ${recipient.trim()}` });
  };

  const discard = async (id: string) => {
    const { error } = await supabase
      .from("customer_report_sends")
      .delete()
      .eq("id", id);
    setConfirmDiscardId(null);
    if (error) {
      toast.error("Could not discard", { description: error.message });
      return;
    }
    setDrafts((prev) => prev.filter((d) => d.id !== id));
    if (active?.id === id) setActive(null);
    toast.success("Draft discarded");
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
        <KpiTile label="Pending Drafts" value={drafts.length} icon={Clock} warn={drafts.length > 0} />
        <KpiTile
          label="Missing Email"
          value={drafts.filter((d) => !d.customer_email).length}
          icon={AlertTriangle}
          warn={drafts.some((d) => !d.customer_email)}
        />
        <KpiTile
          label="Ready to Send"
          value={drafts.filter((d) => !!d.customer_email).length}
          icon={CheckCircle2}
        />
      </div>

      <div className="bg-card rounded-xl border border-border p-5 space-y-3">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <h3 className="text-sm font-bold text-foreground">Drafts Awaiting Approval</h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              Auto-created when a tech completes a visit on an opted-in pool. Review, then send.
            </p>
          </div>
        </div>
        <div className="relative">
          <SearchIcon className="h-4 w-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder="Search by pool, customer, or email..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9"
          />
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-12">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        ) : filtered.length === 0 ? (
          <div className="text-center text-xs text-muted-foreground py-10">
            No drafts pending. Drafts are created automatically when a tech completes a visit at an opted-in pool.
          </div>
        ) : (
          <div className="rounded-lg border border-border divide-y divide-border">
            {filtered.map((d) => {
              const customerLabel = d.customer_business || d.customer_name || "—";
              const noEmail = !d.customer_email && (!d.recipient_email || d.recipient_email === "unknown@pending.local");
              return (
                <div key={d.id} className="flex items-center gap-3 px-3 py-2.5 hover:bg-muted/30">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <Link
                        to={`/visit/${d.visit_id}`}
                        className="text-sm font-semibold text-foreground hover:underline truncate"
                      >
                        {customerLabel}
                      </Link>
                      <Badge variant="secondary" className="text-[10px]">DRAFT</Badge>
                      {noEmail && (
                        <Badge variant="destructive" className="text-[10px] gap-1">
                          <AlertTriangle className="h-3 w-3" /> No email
                        </Badge>
                      )}
                    </div>
                    <p className="text-[11px] text-muted-foreground truncate">
                      {d.location_name} · {d.location_address}
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      Visit {d.visit_date ? parseDateOnly(d.visit_date).toLocaleDateString() : ""} · created {new Date(d.created_at).toLocaleString()}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => openDraft(d)}
                    >
                      <Eye className="h-3.5 w-3.5 mr-1" /> Review
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setConfirmDiscardId(d.id)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Review dialog */}
      <Dialog open={!!active} onOpenChange={(o) => { if (!o) { setActive(null); setPreview(null); } }}>
        <DialogContent className="max-w-2xl max-h-[88vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Review & Send Visit Report</DialogTitle>
            <DialogDescription>
              This is exactly what the customer will receive. Confirm the recipient, then send.
            </DialogDescription>
          </DialogHeader>
          {active && (
            <div className="space-y-3 py-1">
              <div>
                <Label className="text-xs">Recipient email</Label>
                <Input
                  type="email"
                  value={recipient}
                  onChange={(e) => setRecipient(e.target.value)}
                  placeholder="customer@example.com"
                  className="mt-1"
                />
              </div>

              {previewLoading ? (
                <div className="flex items-center justify-center py-10 rounded-lg border border-border">
                  <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
                </div>
              ) : preview ? (
                <div className="rounded-lg border border-border overflow-hidden">
                  <div className="bg-muted/40 px-4 py-2 border-b border-border space-y-0.5">
                    <p className="text-[11px] text-muted-foreground">
                      To: <span className="font-medium text-foreground">{recipient || "—"}</span>
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      Subject: <span className="font-medium text-foreground">{preview.subject}</span>
                    </p>
                  </div>
                  <div className="bg-background p-4 space-y-3">
                    <p className="text-xs font-semibold">
                      {preview.location_name} · {preview.location_address}
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      {preview.visit_date}
                      {preview.technician_name ? ` · ${preview.technician_name}` : ""}
                    </p>
                    {preview.intro_text && (
                      <p className="text-xs whitespace-pre-wrap leading-relaxed">
                        {preview.intro_text}
                      </p>
                    )}
                    {preview.notes && (
                      <div className="rounded-md bg-muted/40 p-3">
                        <p className="text-[11px] font-semibold mb-1">Technician notes</p>
                        <p className="text-xs whitespace-pre-wrap">{preview.notes}</p>
                      </div>
                    )}
                    {Array.isArray(preview.photo_urls) && preview.photo_urls.length > 0 && (
                      <div>
                        <p className="text-[11px] font-semibold mb-1.5">
                          {preview.photos_heading} ({preview.photo_urls.length})
                        </p>
                        <div className="grid grid-cols-3 gap-2">
                          {preview.photo_urls.map((u: string, i: number) => (
                            <img
                              key={i}
                              src={u}
                              alt={`Visit photo ${i + 1}`}
                              loading="lazy"
                              className="w-full h-24 object-cover rounded-md border border-border"
                            />
                          ))}
                        </div>
                      </div>
                    )}
                    {preview.sign_off && (
                      <p className="text-xs whitespace-pre-wrap text-muted-foreground leading-relaxed">
                        {preview.sign_off}
                      </p>
                    )}
                  </div>
                </div>
              ) : (
                <div className="rounded-lg border border-dashed border-border p-4 text-[11px] text-muted-foreground">
                  Preview unavailable. You can still send the report.
                </div>
              )}

              <div>
                <Link
                  to={`/visit/${active.visit_id}`}
                  className="text-[11px] text-primary hover:underline mt-1 inline-block"
                >
                  Open full visit detail →
                </Link>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => { setActive(null); setPreview(null); }} disabled={sending}>
              Cancel
            </Button>
            <Button onClick={approveAndSend} disabled={sending}>
              {sending ? (
                <Loader2 className="h-4 w-4 animate-spin mr-2" />
              ) : (
                <Send className="h-4 w-4 mr-2" strokeWidth={2.5} />
              )}
              Approve & Send
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!confirmDiscardId} onOpenChange={(o) => !o && setConfirmDiscardId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard this draft?</AlertDialogTitle>
            <AlertDialogDescription>
              The draft report will be permanently removed. The visit itself is unaffected.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => confirmDiscardId && discard(confirmDiscardId)}>
              Discard
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function KpiTile({
  label, value, icon: Icon, warn,
}: { label: string; value: number; icon: any; warn?: boolean }) {
  return (
    <div className="bg-card rounded-xl border border-border p-4">
      <div className="flex items-center justify-between">
        <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wide">
          {label}
        </p>
        <Icon
          className={`h-4 w-4 ${warn ? "text-amber-500" : "text-muted-foreground"}`}
          strokeWidth={2.5}
        />
      </div>
      <p className="text-2xl font-bold mt-1">{value}</p>
    </div>
  );
}