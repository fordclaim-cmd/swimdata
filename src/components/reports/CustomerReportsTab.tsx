import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { paginateAll } from "@/lib/paginate";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import QueryErrorState from "@/components/patterns/QueryErrorState";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import {
  Loader2,
  Mail,
  Save,
  Search,
  AlertTriangle,
  CheckCircle2,
  Eye,
  Copy,
  Check,
  FileText,
} from "lucide-react";

interface Settings {
  id: string;
  enabled: boolean;
  email_subject: string;
  intro_text: string;
  sign_off: string;
  include_notes: boolean;
  include_photos: boolean;
  max_inline_photos: number;
}

// What the tab shows before a tenant has ever saved a template. A new tenant
// has no customer_report_settings row, and the render gate below is
// `loading || !settings`, so until this existed every new tenant saw a
// spinner forever on this tab -- no Eligible Pools list, no way to opt a pool
// in. id "" means "not saved yet"; saveSettings inserts on first save.
const DEFAULT_SETTINGS: Settings = {
  id: "",
  enabled: false,
  email_subject: "Your pool service report",
  intro_text: "",
  sign_off: "",
  include_notes: true,
  include_photos: true,
  max_inline_photos: 4,
};

interface LocationRow {
  id: string;
  name: string;
  address: string;
  send_visit_reports: boolean;
  customer_id: string;
  customer_name: string | null;
  customer_business: string | null;
  customer_email: string | null;
}

interface SendRow {
  id: string;
  visit_id: string;
  recipient_email: string;
  status: string;
  error_message: string | null;
  created_at: string;
  property_id: string;
}

const PLACEHOLDER_HELP = [
  { token: "{{customer_name}}", desc: "Customer or business name" },
  { token: "{{company_name}}", desc: "Your company name" },
  { token: "{{visit_date}}", desc: "Date the visit was completed" },
  { token: "{{technician_name}}", desc: "Tech who performed the visit" },
  { token: "{{location_name}}", desc: "Pool / location name" },
];

export default function CustomerReportsTab() {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [locations, setLocations] = useState<LocationRow[]>([]);
  const [recentSends, setRecentSends] = useState<SendRow[]>([]);
  const [search, setSearch] = useState("");
  const [showOnlyOptedIn, setShowOnlyOptedIn] = useState(false);
  const [copiedToken, setCopiedToken] = useState<string | null>(null);
  const [previewLoc, setPreviewLoc] = useState<LocationRow | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [preview, setPreview] = useState<any | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewVisitId, setPreviewVisitId] = useState<string | null>(null);
  const [draftSaving, setDraftSaving] = useState(false);
  const [sendingNow, setSendingNow] = useState(false);

  const addToDrafts = async () => {
    if (!previewVisitId) return;
    setDraftSaving(true);
    const { data, error } = await supabase.functions.invoke(
      "create-visit-report-draft",
      { body: { visit_id: previewVisitId } }
    );
    setDraftSaving(false);
    if (error || (data as any)?.error) {
      toast.error("Could not add to drafts", {
        description: (data as any)?.error || error?.message,
      });
      return;
    }
    if ((data as any)?.skipped === "pool_not_opted_in") {
      toast.error("This pool isn't opted in to visit reports");
      return;
    }
    if ((data as any)?.existed) {
      toast.info("A draft already exists for this visit", {
        description: "Find it under the Drafts tab.",
      });
      return;
    }
    toast.success("Added to Drafts", {
      description: "Review and send it from the Drafts tab.",
    });
  };

  const sendNow = async () => {
    if (!previewVisitId) return;
    const to = previewLoc?.customer_email?.trim();
    if (!to) {
      toast.error("No email on file for this customer");
      return;
    }
    setSendingNow(true);
    const { data, error } = await supabase.functions.invoke("send-visit-report", {
      body: { visit_id: previewVisitId, recipient_email: to },
    });
    setSendingNow(false);
    if (error || (data as any)?.error) {
      toast.error("Could not send report", {
        description: (data as any)?.error || error?.message,
      });
      return;
    }
    toast.success("Visit report sent", { description: `Emailed to ${to}` });
    setPreviewLoc(null);
    setPreview(null);
  };

  const openPreview = async (loc: LocationRow) => {
    setPreviewLoc(loc);
    setPreview(null);
    setPreviewError(null);
    setPreviewVisitId(null);
    setPreviewLoading(true);

    const { data: visit, error: vErr } = await supabase
      .from("visits")
      .select("id, scheduled_date")
      .eq("property_id", loc.id)
      .eq("status", "completed")
      .order("scheduled_date", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (vErr) {
      setPreviewLoading(false);
      setPreviewError(vErr.message);
      return;
    }
    if (!visit) {
      setPreviewLoading(false);
      setPreviewError("No completed visit yet for this pool — nothing to preview.");
      return;
    }
    setPreviewVisitId(visit.id);

    const { data, error } = await supabase.functions.invoke("send-visit-report", {
      body: { visit_id: visit.id, preview: true },
    });
    setPreviewLoading(false);
    if (error || (data as any)?.error) {
      setPreviewError((data as any)?.error || error?.message || "Could not build preview");
      return;
    }
    setPreview((data as any)?.preview ?? null);
  };

  const copyToken = async (token: string) => {
    try {
      await navigator.clipboard.writeText(token);
      setCopiedToken(token);
      toast.success(`Copied ${token}`);
      setTimeout(() => setCopiedToken((t) => (t === token ? null : t)), 1500);
    } catch {
      toast.error("Failed to copy");
    }
  };

  const load = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      await loadInner();
    } catch (e: any) {
      // paginateAll rethrows PostgREST errors instead of handing back a null
      // data field, so the spinner would otherwise never come down.
      console.error(e);
      // A toast alone was not enough: it disappears, and the gate below is
      // `loading || !settings`, so a failed settings read left this tab
      // spinning forever with nothing on screen explaining why.
      setLoadError(e);
      toast.error(e?.message || "Could not load customer report settings");
    } finally {
      setLoading(false);
    }
  };

  const loadInner = async () => {
    // Promise.all resolves a failed Supabase read as { data: null, error }, so
    // binding only `data` here discarded both errors. The settings read failing
    // left `settings` null, which the render gate below reads as "still
    // loading" -- a permanent spinner; the sends read failing showed an empty
    // "recent sends" log, which is what a working, never-used feature looks
    // like. Only `locs` was ever safe, because paginateAll rethrows.
    const [{ data: s, error: sErr }, locs, { data: sends, error: sendsErr }] = await Promise.all([
      supabase.from("customer_report_settings").select("*").limit(1).maybeSingle(),
      // Every active pool has to appear: this list IS the send_visit_reports
      // switchboard, so a pool that never loads can never be opted in. Unpaged
      // this returned PostgREST's first 1000 of 1420 and the last 420 pools were
      // simply unreachable. Ordered by name for the UI, tie-broken on the
      // primary key because paging is offset paging — duplicate names would
      // otherwise let a pool land on two pages and another on none.
      paginateAll<any>((from, to) =>
        supabase
          .from("locations")
          .select(
            "id, name, address, send_visit_reports, customer_id, customers!inner(name, business_name, email)"
          )
          .eq("active", true)
          .order("name")
          .order("id")
          .range(from, to),
      ),
      supabase
        .from("customer_report_sends")
        .select("id, visit_id, recipient_email, status, error_message, created_at, property_id")
        .order("created_at", { ascending: false })
        .limit(25),
    ]);
    if (sErr) throw sErr;
    if (sendsErr) throw sendsErr;
    setSettings(s ? (s as Settings) : { ...DEFAULT_SETTINGS });
    setLocations(
      (locs as any[]).map((l) => ({
        id: l.id,
        name: l.name,
        address: l.address,
        send_visit_reports: l.send_visit_reports,
        customer_id: l.customer_id,
        customer_name: l.customers?.name ?? null,
        customer_business: l.customers?.business_name ?? null,
        customer_email: l.customers?.email ?? null,
      }))
    );
    if (sends) setRecentSends(sends as SendRow[]);
  };

  useEffect(() => {
    load();
  }, []);

  const saveSettings = async () => {
    if (!settings) return;
    setSaving(true);
    const values = {
      enabled: settings.enabled,
      email_subject: settings.email_subject,
      intro_text: settings.intro_text,
      sign_off: settings.sign_off,
      include_notes: settings.include_notes,
      include_photos: settings.include_photos,
      max_inline_photos: Math.max(0, Math.min(12, settings.max_inline_photos || 0)),
    };
    if (!settings.id) {
      // First save for this tenant: there is no row to update. company_id is
      // stamped by set_company_id from the session.
      const { data: created, error } = await supabase
        .from("customer_report_settings")
        .insert(values)
        .select("id")
        .single();
      setSaving(false);
      if (error || !created) {
        toast.error("Could not save settings", { description: error?.message });
        return;
      }
      setSettings({ ...settings, id: created.id });
      toast.success("Template saved");
      return;
    }
    // Row count CHECKED: a zero-row UPDATE is a success in PostgREST, and a
    // template that silently did not save is a report sent with the old words.
    const { data: updated, error } = await supabase
      .from("customer_report_settings")
      .update(values)
      .eq("id", settings.id)
      .select("id");
    setSaving(false);
    if (error) {
      toast.error("Could not save settings", { description: error.message });
      return;
    }
    if (!updated || updated.length === 0) {
      toast.error("Could not save settings", { description: "The template row was not found; reload and try again." });
      return;
    }
    toast.success("Template saved");
  };

  const toggleLocation = async (loc: LocationRow, value: boolean) => {
    setLocations((prev) =>
      prev.map((l) => (l.id === loc.id ? { ...l, send_visit_reports: value } : l))
    );
    const { error } = await supabase
      .from("properties")
      .update({ send_visit_reports: value })
      .eq("id", loc.id);
    if (error) {
      // revert
      setLocations((prev) =>
        prev.map((l) => (l.id === loc.id ? { ...l, send_visit_reports: !value } : l))
      );
      toast.error("Could not update", { description: error.message });
    }
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return locations.filter((l) => {
      if (showOnlyOptedIn && !l.send_visit_reports) return false;
      if (!q) return true;
      const hay = [
        l.name,
        l.address,
        l.customer_name,
        l.customer_business,
        l.customer_email,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [locations, search, showOnlyOptedIn]);

  const optedInCount = locations.filter((l) => l.send_visit_reports).length;
  const missingEmailCount = locations.filter(
    (l) => l.send_visit_reports && !l.customer_email
  ).length;

  if (!loading && loadError) {
    return (
      <QueryErrorState
        title="Couldn't load customer report settings"
        error={loadError}
        onRetry={() => load()}
      />
    );
  }

  if (loading || !settings) {
    return (
      <div className="flex items-center justify-center py-16">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Header KPIs */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <KpiTile label="Eligible Pools" value={optedInCount} icon={Mail} />
        <KpiTile
          label="Missing Email"
          value={missingEmailCount}
          icon={AlertTriangle}
          warn={missingEmailCount > 0}
        />
        <KpiTile
          label="Reports Sent"
          value={recentSends.filter((s) => s.status === "sent").length}
          icon={CheckCircle2}
        />
        <KpiTile
          label="Failed"
          value={recentSends.filter((s) => s.status === "failed").length}
          icon={AlertTriangle}
          warn={recentSends.some((s) => s.status === "failed")}
        />
      </div>

      {/* Template editor */}
      <div className="bg-card rounded-xl border border-border p-5 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-foreground">Email Template</h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              Used for every visit report email. Use the placeholders below.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Label htmlFor="enabled" className="text-xs">Enabled</Label>
            <Switch
              id="enabled"
              checked={settings.enabled}
              onCheckedChange={(v) => setSettings({ ...settings, enabled: v })}
            />
          </div>
        </div>

        <div>
          <Label className="text-xs">Subject Line</Label>
          <Input
            value={settings.email_subject}
            onChange={(e) => setSettings({ ...settings, email_subject: e.target.value })}
            className="mt-1"
          />
        </div>

        <div>
          <Label className="text-xs">Intro Paragraph</Label>
          <Textarea
            rows={9}
            value={settings.intro_text}
            onChange={(e) => setSettings({ ...settings, intro_text: e.target.value })}
            className="mt-1"
          />
        </div>

        <div>
          <Label className="text-xs">Sign-off</Label>
          <Textarea
            rows={6}
            value={settings.sign_off}
            onChange={(e) => setSettings({ ...settings, sign_off: e.target.value })}
            className="mt-1"
          />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="flex items-center justify-between rounded-lg border border-border p-3">
            <div>
              <p className="text-xs font-semibold">Include tech notes</p>
              <p className="text-[11px] text-muted-foreground">From the visit</p>
            </div>
            <Switch
              checked={settings.include_notes}
              onCheckedChange={(v) => setSettings({ ...settings, include_notes: v })}
            />
          </div>
          <div className="flex items-center justify-between rounded-lg border border-border p-3">
            <div>
              <p className="text-xs font-semibold">Include photos</p>
              <p className="text-[11px] text-muted-foreground">Inline thumbnails</p>
            </div>
            <Switch
              checked={settings.include_photos}
              onCheckedChange={(v) => setSettings({ ...settings, include_photos: v })}
            />
          </div>
          <div className="rounded-lg border border-border p-3">
            <Label className="text-[11px] font-semibold">Max inline photos</Label>
            <Input
              type="number"
              min={0}
              max={12}
              value={settings.max_inline_photos}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  max_inline_photos: Number(e.target.value || 0),
                })
              }
              className="mt-1 h-8"
            />
          </div>
        </div>

        <div className="rounded-lg bg-muted/40 p-3">
          <p className="text-[11px] font-semibold text-muted-foreground mb-1.5">
            Available placeholders <span className="font-normal">— click to copy</span>
          </p>
          <div className="flex flex-wrap gap-2">
            {PLACEHOLDER_HELP.map((p) => (
              <button
                type="button"
                key={p.token}
                title={p.desc}
                onClick={() => copyToken(p.token)}
                className="inline-flex items-center gap-1 text-[11px] font-mono bg-background border border-border hover:border-primary hover:bg-accent transition-colors px-2 py-1 rounded cursor-pointer"
              >
                {p.token}
                {copiedToken === p.token ? (
                  <Check className="h-3 w-3 text-primary" />
                ) : (
                  <Copy className="h-3 w-3 opacity-60" />
                )}
              </button>
            ))}
          </div>
        </div>

        <div className="flex justify-end">
          <Button onClick={saveSettings} disabled={saving} size="sm">
            {saving ? (
              <Loader2 className="h-4 w-4 animate-spin mr-2" />
            ) : (
              <Save className="h-4 w-4 mr-2" />
            )}
            Save Template
          </Button>
        </div>
      </div>

      {/* Eligible pools manager */}
      <div className="bg-card rounded-xl border border-border p-5 space-y-3">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <h3 className="text-sm font-bold text-foreground">Eligible Pools</h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              Toggle which pools should receive a visit report.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Label htmlFor="opted" className="text-xs">Only opted-in</Label>
            <Switch
              id="opted"
              checked={showOnlyOptedIn}
              onCheckedChange={setShowOnlyOptedIn}
            />
          </div>
        </div>
        <div className="relative">
          <Search className="h-4 w-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder="Search by pool, customer, or email..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9"
          />
        </div>

        <div className="rounded-lg border border-border divide-y divide-border max-h-[420px] overflow-y-auto">
          {filtered.length === 0 ? (
            <div className="text-center text-xs text-muted-foreground py-8">
              No pools match.
            </div>
          ) : (
            filtered.map((l) => {
              const displayName = l.customer_business || l.customer_name || "—";
              return (
                <div
                  key={l.id}
                  className="flex items-center gap-3 px-3 py-2.5 hover:bg-muted/30"
                >
                  <div className="flex-1 min-w-0">
                    <Link
                      to={`/location/${l.id}`}
                      className="text-sm font-semibold text-foreground hover:underline truncate block"
                    >
                      {displayName}
                    </Link>
                    <p className="text-[11px] text-muted-foreground truncate">
                      {l.name} · {l.address}
                    </p>
                    <p className="text-[11px] mt-0.5">
                      {l.customer_email ? (
                        <span className="text-muted-foreground">
                          {l.customer_email}
                        </span>
                      ) : (
                        <span className="text-amber-600 font-medium inline-flex items-center gap-1">
                          <AlertTriangle className="h-3 w-3" /> No email on file
                        </span>
                      )}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => openPreview(l)}
                    >
                      <Eye className="h-3.5 w-3.5 mr-1" /> Preview
                    </Button>
                    <Switch
                      checked={l.send_visit_reports}
                      onCheckedChange={(v) => toggleLocation(l, v)}
                    />
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Recent sends */}
      <div className="bg-card rounded-xl border border-border p-5 space-y-3">
        <h3 className="text-sm font-bold text-foreground">Recent Reports Sent</h3>
        {recentSends.length === 0 ? (
          <p className="text-xs text-muted-foreground py-4 text-center">
            No reports have been sent yet.
          </p>
        ) : (
          <div className="rounded-lg border border-border divide-y divide-border">
            {recentSends.map((s) => (
              <div
                key={s.id}
                className="flex items-center gap-3 px-3 py-2 text-xs"
              >
                <Badge
                  variant={
                    s.status === "sent"
                      ? "default"
                      : s.status === "failed"
                      ? "destructive"
                      : "secondary"
                  }
                  className="text-[10px]"
                >
                  {s.status}
                </Badge>
                <span className="font-medium truncate flex-1">
                  {s.recipient_email}
                </span>
                <span className="text-muted-foreground hidden sm:inline">
                  {new Date(s.created_at).toLocaleString()}
                </span>
                <Link
                  to={`/visit/${s.visit_id}`}
                  className="text-primary hover:underline inline-flex items-center gap-1"
                >
                  <Eye className="h-3 w-3" /> Visit
                </Link>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Report preview dialog */}
      <Dialog
        open={!!previewLoc}
        onOpenChange={(o) => {
          if (!o) {
            setPreviewLoc(null);
            setPreview(null);
            setPreviewError(null);
          }
        }}
      >
        <DialogContent className="max-w-2xl max-h-[88vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Report Preview</DialogTitle>
            <DialogDescription>
              Based on the most recent completed visit for{" "}
              {previewLoc?.customer_business || previewLoc?.customer_name || "this pool"}.
            </DialogDescription>
          </DialogHeader>

          {previewLoading ? (
            <div className="flex items-center justify-center py-12">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
            </div>
          ) : previewError ? (
            <div className="rounded-lg border border-dashed border-border p-4 text-xs text-muted-foreground">
              {previewError}
            </div>
          ) : preview ? (
            <div className="rounded-lg border border-border overflow-hidden">
              <div className="bg-muted/40 px-4 py-2 border-b border-border space-y-0.5">
                <p className="text-[11px] text-muted-foreground">
                  To:{" "}
                  <span className="font-medium text-foreground">
                    {previewLoc?.customer_email || "— no email on file —"}
                  </span>
                </p>
                <p className="text-[11px] text-muted-foreground">
                  Subject:{" "}
                  <span className="font-medium text-foreground">{preview.subject}</span>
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
          ) : null}

          {previewVisitId && (
            <div className="flex items-center justify-between gap-3 flex-wrap pt-1">
              <Link
                to={`/visit/${previewVisitId}`}
                className="text-[11px] text-primary hover:underline"
              >
                Open full visit detail →
              </Link>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={addToDrafts}
                  disabled={draftSaving || sendingNow}
                >
                  {draftSaving ? (
                    <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  ) : (
                    <FileText className="h-4 w-4 mr-2" strokeWidth={2.5} />
                  )}
                  Add to Drafts
                </Button>
                <Button
                  size="sm"
                  onClick={sendNow}
                  disabled={sendingNow || draftSaving || !previewLoc?.customer_email}
                  title={
                    !previewLoc?.customer_email
                      ? "No email on file for this customer"
                      : undefined
                  }
                >
                  {sendingNow ? (
                    <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  ) : (
                    <Mail className="h-4 w-4 mr-2" strokeWidth={2.5} />
                  )}
                  Send Now
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function KpiTile({
  label,
  value,
  icon: Icon,
  warn,
}: {
  label: string;
  value: number;
  icon: any;
  warn?: boolean;
}) {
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