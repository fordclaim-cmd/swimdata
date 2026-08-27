import { isMissedVisit, MISSED_LABEL } from "@/lib/visit-status";
import { RecordProvenance } from "@/components/RecordProvenance";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { format } from "date-fns";
import { Calendar, User, MapPin, ImagePlus, Loader2, ExternalLink, Save } from "lucide-react";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { toast } from "sonner";
import { uploadPhotoWithOutbox } from "@/lib/photo-outbox";
import { captureGeotag } from "@/lib/image-compress";
import { resolveSignedUrls } from "@/lib/signed-url-cache";
import { parseDateOnly } from "@/lib/date-only";
import { useTechNames } from "@/hooks/useTechNames";

export interface StopDrawerVisit {
  id: string;
  location_id: string | null;
  agent_id?: string | null;
  scheduled_date: string;
  scheduled_time?: string | null;
  status: string;
  visit_type?: string;
  notes?: string | null;
  skip_reason?: string | null;
  missed_reason?: string | null;
  created_at?: string | null;
  created_by?: string | null;
  locations?: {
    name?: string;
    address?: string | null;
    city?: string | null;
    state?: string | null;
    zip?: string | null;
    customers?: { name: string } | null;
  } | null;
}

const STATUS_STYLES: Record<string, string> = {
  completed: "bg-green-100 text-green-700 border-green-200",
  in_progress: "bg-blue-100 text-blue-700 border-blue-200",
  scheduled: "bg-muted text-muted-foreground",
  skipped: "bg-amber-100 text-amber-700 border-amber-200",
  cancelled: "bg-destructive/10 text-destructive border-destructive/20",
};

export default function StopDetailsDrawer({
  visit,
  open,
  onOpenChange,
  techName,
  onSaved,
}: {
  visit: StopDrawerVisit | null;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  techName?: string | null;
  onSaved?: () => void;
}) {
  const navigate = useNavigate();
  const { user, companyId } = useAuth();
  const techNames = useTechNames();
  const fileRef = useRef<HTMLInputElement>(null);
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [photos, setPhotos] = useState<string[]>([]);

  useEffect(() => {
    setNotes(visit?.notes ?? "");
  }, [visit?.id, visit?.notes]);

  async function loadPhotos() {
    if (!visit?.id) { setPhotos([]); return; }
    const { data, error: locationPhotosError } = await supabase
      .from("location_photos")
      .select("photo_url")
      .eq("visit_id", visit.id)
      .is("deleted_at", null)
      .order("created_at", { ascending: false })
      .limit(12);
    if (locationPhotosError) console.error("Couldn't read location_photos", locationPhotosError);
    const paths = (data || []).map((p: any) => p.photo_url).filter(Boolean);
    if (!paths.length) { setPhotos([]); return; }
    const map = await resolveSignedUrls(paths, { width: 300, height: 300, quality: 70 });
    setPhotos(paths.map((p: string) => map.get(p)).filter(Boolean) as string[]);
  }

  useEffect(() => {
    if (open) void loadPhotos();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, visit?.id]);

  async function handleFiles(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (!files.length || !visit?.location_id) {
      if (!visit?.location_id) toast.error("This stop has no property linked — open the full detail to upload.");
      return;
    }
    // Every object path starts with the tenant; storage rejects one without it.
    if (!companyId) { toast.error("Your account isn't linked to a company yet."); return; }
    setUploading(true);
    const geoPromise = captureGeotag();
    let ok = 0, queued = 0, lastErr: string | null = null;
    for (const file of files) {
      try {
        const r = await uploadPhotoWithOutbox(file, {
          locationId: visit.location_id,
          uploadedBy: user?.id || null,
          companyId,
          // `visit_photos_phase_check` allows only
          // (before, after, issue, equipment, other). "general" failed the
          // CHECK, so every service photo taken from this screen was
          // uploaded to storage and then lost when the row insert threw.
          category: "other",
          visitId: visit.id,
        }, geoPromise);
        if (r.queued) queued++;
        else if (r.ok) ok++;
        else lastErr = r.error?.message || "Upload failed";
      } catch (err: any) {
        lastErr = err?.message || "Upload failed";
      }
    }
    setUploading(false);
    if (ok) toast.success(`${ok} photo${ok > 1 ? "s" : ""} uploaded`);
    if (queued) toast.info(`${queued} photo${queued > 1 ? "s" : ""} queued — will upload when back online`);
    if (lastErr && !ok && !queued) toast.error(lastErr);
    await loadPhotos();
    onSaved?.();
  }

  async function saveNotes() {
    if (!visit) return;
    setSaving(true);
    const { error } = await supabase.from("visits").update({ notes: notes || null }).eq("id", visit.id);
    setSaving(false);
    if (error) { toast.error(error.message); return; }
    toast.success("Notes saved");
    onSaved?.();
  }

  const loc = visit?.locations;
  const address = [loc?.address, [loc?.city, loc?.state].filter(Boolean).join(", "), loc?.zip]
    .filter(Boolean).join(" ").trim();

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full sm:max-w-md overflow-y-auto">
        {visit && (
          <>
            <SheetHeader className="text-left">
              <SheetTitle className="pr-8">{loc?.name || loc?.customers?.name || "Stop details"}</SheetTitle>
              {address && (
                <SheetDescription className="flex items-start gap-1.5">
                  <MapPin className="h-3.5 w-3.5 mt-0.5 shrink-0" strokeWidth={2.5} />
                  <span>{address}</span>
                </SheetDescription>
              )}
            </SheetHeader>

            <div className="mt-5 space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-xl border bg-card p-3">
                  <p className="text-[11px] uppercase tracking-wide text-muted-foreground flex items-center gap-1">
                    <Calendar className="h-3 w-3" strokeWidth={2.5} /> Date
                  </p>
                  <p className="text-sm font-semibold mt-1">
                    {format(parseDateOnly(visit.scheduled_date), "EEE, MMM d, yyyy")}
                  </p>
                  {visit.scheduled_time && (
                    <p className="text-xs text-muted-foreground">{visit.scheduled_time}</p>
                  )}
                </div>
                <div className="rounded-xl border bg-card p-3">
                  <p className="text-[11px] uppercase tracking-wide text-muted-foreground flex items-center gap-1">
                    <User className="h-3 w-3" strokeWidth={2.5} /> Technician
                  </p>
                  <p className="text-sm font-semibold mt-1">{techName || "Unassigned"}</p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <span className="text-sm text-muted-foreground">Status</span>
                <Badge
                  variant="outline"
                  className={isMissedVisit(visit) ? "bg-red-50 text-red-700 border-red-200" : STATUS_STYLES[visit.status] || ""}
                >
                  {isMissedVisit(visit) ? MISSED_LABEL : visit.status.replace(/_/g, " ")}
                </Badge>
                {visit.visit_type && (
                  <Badge variant="secondary">{visit.visit_type.replace(/_/g, " ")}</Badge>
                )}
              </div>

              <RecordProvenance record={visit as any} variant="panel" createdLabel="Stop added" />

              {isMissedVisit(visit) && (
                <div className="rounded-xl border border-red-200 bg-red-50 p-3">
                  <p className="text-[11px] uppercase tracking-wide text-red-700 font-semibold">Missed stop</p>
                  <p className="text-sm mt-1 text-red-900">
                    Scheduled for a past date and never completed, skipped or cancelled.
                  </p>
                  {visit.missed_reason ? (
                    <p className="text-sm mt-2 text-red-900"><span className="font-semibold">Tech reason:</span> {visit.missed_reason}</p>
                  ) : (
                    <p className="text-xs mt-2 text-red-700">No reason entered yet — the tech is required to give one before working this stop.</p>
                  )}
                </div>
              )}

              {visit.status === "skipped" && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-3">
                  <p className="text-[11px] uppercase tracking-wide text-amber-700 font-semibold">Skip reason</p>
                  <p className="text-sm mt-1 text-amber-900">{visit.skip_reason || "No reason provided"}</p>
                </div>
              )}

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label className="text-sm">Photos</Label>
                  <Button size="sm" variant="outline" disabled={uploading} onClick={() => fileRef.current?.click()}>
                    {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <ImagePlus className="h-4 w-4" strokeWidth={2.5} />}
                    <span className="ml-1.5">Upload</span>
                  </Button>
                </div>
                <input ref={fileRef} type="file" accept="image/*" multiple className="hidden" onChange={handleFiles} />
                {photos.length > 0 ? (
                  <div className="grid grid-cols-3 gap-2">
                    {photos.map((url) => (
                      <img key={url} src={url} alt="Visit photo" loading="lazy" className="aspect-square w-full rounded-lg object-cover border" />
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">No photos on this stop yet.</p>
                )}
              </div>

              <div className="space-y-2">
                <Label htmlFor="stop-notes" className="text-sm">Notes</Label>
                <Textarea
                  id="stop-notes"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Add notes for this stop..."
                  rows={4}
                />
                <Button size="sm" onClick={saveNotes} disabled={saving || notes === (visit.notes ?? "")}>
                  {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" strokeWidth={2.5} />}
                  <span className="ml-1.5">Save notes</span>
                </Button>
              </div>

              <Button variant="outline" className="w-full" onClick={() => navigate(`/visit/${visit.id}`)}>
                <ExternalLink className="h-4 w-4" strokeWidth={2.5} />
                <span className="ml-1.5">Open full visit</span>
              </Button>
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
