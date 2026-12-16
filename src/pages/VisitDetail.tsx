import { isMissedVisit } from "@/lib/visit-status";
import { RecordProvenance } from "@/components/RecordProvenance";
import { useTechNames } from "@/hooks/useTechNames";
import { useState, useRef, useEffect, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { logActivity } from "@/lib/activity-log";
import { StorageImage } from "@/components/StorageImage";
import { PhotoLightbox, type LightboxPhoto } from "@/components/PhotoLightbox";
import { QueuedPhotoStrip } from "@/components/QueuedPhotoStrip";
import { useIsMobile } from "@/hooks/use-mobile";
import { PhoneLink } from "@/components/PhoneLink";

import { useParams, useNavigate } from "react-router-dom";
import { mutateWithOutbox } from "@/lib/offline-outbox";
import { markVisitNavigated } from "@/lib/visit-start";
import { fetchVisit, fetchLocationVisits, openNavigation, getNavigationUrl, VISIT_TYPE_LABELS } from "@/lib/pool-data";
import { isNearLocation } from "@/lib/geo-utils";
import { supabase } from "@/integrations/supabase/client";
import { parseDateOnly } from "@/lib/date-only";
import { useAuth } from "@/hooks/useAuth";
import { usePermissions } from "@/hooks/usePermissions";
import { useToast } from "@/hooks/use-toast";
import { Navigation, Camera, Send, MapPin, Clock, CheckCircle2, MessageCircle, LogIn, Loader2, AlertTriangle, AlertCircle, ImagePlus, X, BookOpen, Video, Mic, Plus, Wrench, ScanSearch, Pencil, Trash2, Paperclip, Key, FileText } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { takePhoto } from "@/lib/camera";
import WaterBodySelector, { MAIN_BODY, bodyIdFor, filterByBody, useWaterBodies } from "@/components/WaterBodySelector";
import { uploadPhotoWithOutbox, countQueuedPhotosForVisit, subscribePhotoOutbox } from "@/lib/photo-outbox";
import { cacheGet } from "@/lib/offline-cache";
import { cacheVisitDetail } from "@/lib/offline-route-cache";
import { RecommendedUpgrades } from "@/components/RecommendedUpgrades";
import { captureGeotag } from "@/lib/image-compress";
import { hapticMedium } from "@/lib/haptics";
import { Capacitor } from "@capacitor/core";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import MobileHeader from "@/components/MobileHeader";
import SendVisitReportButton from "@/components/SendVisitReportButton";
import { Skeleton } from "@/components/ui/skeleton";
import { removeStoredPaths } from "@/lib/storage-utils";
import { tenantPath } from "@/lib/storage-paths";

const DAY_NAMES: Record<number, string> = {
  0: "Sunday",
  1: "Monday",
  2: "Tuesday",
  3: "Wednesday",
  4: "Thursday",
  5: "Friday",
  6: "Saturday",
};

// `pool_guides.title` is NOT NULL. The visit screen only ever maintains the one
// guide per pool and never surfaces its title, so it writes a fixed one.
const GUIDE_TITLE = "Pool Guide";

// GPS-only RPC used so assigned techs (who cannot UPDATE properties directly
// under RLS) can stamp missing pool coordinates on check-in. Referenced via
// constant until the migration is deployed and types.ts regenerated; falls back
// gracefully when not yet present.
const STAMP_VISIT_GPS_RPC = "stamp_visit_location_gps";

const FIELD_LABELS: Record<string, string> = {
  status: "Status",
  scheduled_date: "Scheduled date",
  scheduled_time: "Scheduled time",
  agent_id: "Technician",
  notes: "Notes",
  skip_reason: "Skip reason",
  missed_reason: "Missed reason",
  route_order: "Route order",
  visit_type: "Visit type",
  checked_in_at: "Checked in",
  completed_at: "Completed",
  started_at: "Started",
  navigated_at: "Navigated",
  property_id: "Property",
  route_assignment_id: "Route assignment",
  duration_minutes: "Duration (min)",
};

function fieldLabel(f: string) {
  return FIELD_LABELS[f] ?? f.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

function fmtVal(v: unknown, field?: string, names?: Record<string, string>): string {
  if (v === null || v === undefined || v === "") return "empty";
  if (field && (field === "agent_id" || field.endsWith("_by")) && names) {
    return names[String(v)] || "Unknown user";
  }
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "object") return JSON.stringify(v);
  const s = String(v);
  return s.length > 60 ? `${s.slice(0, 60)}…` : s;
}

export default function VisitDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { user, isAdmin, isManager, companyId } = useAuth();
  const canViewStaffTools = isAdmin || isManager;
  const { toast } = useToast();
  const { canEditFields } = usePermissions();
  const fileRef = useRef<HTMLInputElement>(null);
  const cameraFileRef = useRef<HTMLInputElement>(null);
  const [photoSourceOpen, setPhotoSourceOpen] = useState(false);
  const queryClient = useQueryClient();

  const [visit, setVisit] = useState<any>(null);
  const [photoFiles, setPhotoFiles] = useState<File[]>([]);
  const [photoPreviews, setPhotoPreviews] = useState<string[]>([]);
  // Count of photos uploaded or queued during this visit session.
  const photosAddedRef = useRef(0);
  const [visitPendingPhotos, setVisitPendingPhotos] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [loading, setLoading] = useState(true);
  // photos loaded via React Query below
  const [lightboxPhoto, setLightboxPhoto] = useState<LightboxPhoto | null>(null);
  const [lightboxPhotos, setLightboxPhotos] = useState<LightboxPhoto[] | null>(null);
  const [readings, setReadings] = useState<any[]>([]);
  const [gpsChecking, setGpsChecking] = useState(false);
  const [readingDialogOpen, setReadingDialogOpen] = useState(false);
  const [readingForm, setReadingForm] = useState({ free_chlorine: "", ph: "", alkalinity: "", cya: "", salt_level: "", calcium_hardness: "", water_temperature: "", notes: "" });
  const [savingReading, setSavingReading] = useState(false);
  const [skipConfirmOpen, setSkipConfirmOpen] = useState(false);
  const [skipReason, setSkipReason] = useState("");
  const [skipSaving, setSkipSaving] = useState(false);
  const [missedReasonOpen, setMissedReasonOpen] = useState(false);
  const [missedReason, setMissedReason] = useState("");
  const [missedSaving, setMissedSaving] = useState(false);
  const [reopenOpen, setReopenOpen] = useState(false);
  const [noPhotoOpen, setNoPhotoOpen] = useState(false);
  const [baDialogOpen, setBaDialogOpen] = useState(false);
  const [baType, setBaType] = useState<"before" | "after">("before");
  const [baFile, setBaFile] = useState<File | null>(null);
  const [baPreview, setBaPreview] = useState<string | null>(null);
  const [baUploading, setBaUploading] = useState(false);
  // before/after derived from the same photos query below
  const baFileRef = useRef<HTMLInputElement>(null);

  // Consolidated location_photos query — derives before/after client-side.
  const photosQueryKey = ["visit-location-photos", visit?.property_id];
  const { data: photosData = [] } = useQuery({
    queryKey: photosQueryKey,
    queryFn: async () => {
      if (!visit?.property_id) return [];
      const { data, error: locationPhotosError } = await supabase
        .from("location_photos")
        .select("*")
        .eq("property_id", visit.property_id)
        .is("deleted_at", null)
        .order("created_at", { ascending: false });
      if (locationPhotosError) throw locationPhotosError;
      return data || [];
    },
    enabled: !!visit?.property_id,
    staleTime: 30 * 1000,
  });
  // Photos count as "this stop" when tagged with the visit, or (for older
  // uploads that never got tagged) taken at this pool on the visit's date.
  const isThisVisit = (p: any) => {
    if (p.visit_id) return p.visit_id === visit?.id;
    if (p.visit_id === null && !p.job_id && !p.request_id && visit?.scheduled_date) {
      // Compare against the scheduled calendar day with a small tolerance so a
      // photo taken just past midnight (or in another timezone) still matches.
      const taken = new Date(p.taken_at || p.created_at).getTime();
      const scheduled = parseDateOnly(String(visit.scheduled_date).slice(0, 10)).getTime();
      const diff = Math.abs(taken - scheduled);
      return diff < 36 * 60 * 60 * 1000;
    }
    return false;
  };
  const visitPhotos = useMemo(
    () => photosData.filter(isThisVisit),
    [photosData, visit?.id, visit?.scheduled_date]
  );
  const [activeBody, setActiveBody] = useState<string>(MAIN_BODY);
  const { data: waterBodies = [] } = useWaterBodies(visit?.property_id);
  // When the pool has extra bodies of water, the grid shows only the selected one.
  const shownVisitPhotos = useMemo(
    () => (waterBodies.length ? filterByBody(visitPhotos as any[], activeBody) : visitPhotos),
    [visitPhotos, waterBodies.length, activeBody]
  );
  const shownReadings = useMemo(
    () => (waterBodies.length ? filterByBody(readings as any[], activeBody) : readings),
    [readings, waterBodies.length, activeBody]
  );

  const beforePhotos = useMemo(
    () => photosData.filter((p: any) => isThisVisit(p) && p.category === "before"),
    [photosData, visit?.id, visit?.scheduled_date]
  );
  const afterPhotos = useMemo(
    () => photosData.filter((p: any) => isThisVisit(p) && p.category === "after"),
    [photosData, visit?.id, visit?.scheduled_date]
  );
  const invalidatePhotos = () => queryClient.invalidateQueries({ queryKey: ["visit-location-photos", visit?.property_id] });

  useEffect(() => {
    if (!visit?.id) return;
    let alive = true;
    const refresh = () => {
      void countQueuedPhotosForVisit(visit.id).then((n) => {
        if (alive) setVisitPendingPhotos(n);
      });
    };
    refresh();
    const unsub = subscribePhotoOutbox(() => refresh());
    return () => {
      alive = false;
      unsub();
    };
  }, [visit?.id]);

  // Guide state
  const [poolGuide, setPoolGuide] = useState<any>(null);
  const [guideMedia, setGuideMedia] = useState<any[]>([]);
  const [guideMediaPreview, setGuideMediaPreview] = useState<{ url: string; type: string } | null>(null);
  const [guideMediaUploading, setGuideMediaUploading] = useState(false);
  const [guideNotes, setGuideNotes] = useState("");
  const [guideNotesEditing, setGuideNotesEditing] = useState(false);
  const guidePhotoRef = useRef<HTMLInputElement>(null);
  const guideVideoRef = useRef<HTMLInputElement>(null);
  const guideAudioRef = useRef<HTMLInputElement>(null);

  // Equipment state
  const [equipmentList, setEquipmentList] = useState<any[]>([]);
  const [equipDialog, setEquipDialog] = useState(false);
  const [editEquip, setEditEquip] = useState<any>(null);
  const [equipForm, setEquipForm] = useState({ name: "", brand: "", model: "", serial_number: "", condition: "", notes: "", installed_on: "" });
  const [scanning, setScanning] = useState(false);
  const equipScanRef = useRef<HTMLInputElement>(null);
  const shownEquipment = useMemo(
    // `equipment` names the vessel `body_of_water_id`; filterByBody reads the
    // legacy `water_body_id`, so map it across before filtering.
    () => (waterBodies.length
      ? filterByBody(equipmentList.map((e: any) => ({ ...e, water_body_id: e.body_of_water_id })), activeBody)
      : equipmentList),
    [equipmentList, waterBodies.length, activeBody]
  );

  // Opportunities (checklist templates) state
  const [templates, setTemplates] = useState<any[]>([]);
  const [checklistDialog, setChecklistDialog] = useState(false);
  const [checklistForm, setChecklistForm] = useState<{ name: string; items: { label: string; requires_photo: boolean; photo_path?: string | null }[] }>({ name: "", items: [{ label: "", requires_photo: false, photo_path: null }] });
  const [deleteOppId, setDeleteOppId] = useState<string | null>(null);
  const techNames = useTechNames();
  const [stopInfoOpen, setStopInfoOpen] = useState(false);

  const { data: stopChanges = [] } = useQuery({
    queryKey: ["visit-changes", id],
    enabled: !!id && stopInfoOpen,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("activity_log")
        .select("id, action, created_at, user_id, metadata")
        .eq("entity_type", "visit")
        .eq("entity_id", id)
        .order("created_at", { ascending: false })
        .limit(50);
      if (error) throw error;
      return data ?? [];
    },
  });

  const { data: routeAssignment } = useQuery({
    queryKey: ["visit-route-assignment", visit?.route_assignment_id],
    enabled: !!visit?.route_assignment_id && stopInfoOpen,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("route_assignments")
        .select("id, agent_id, day_of_week, anchor_date, created_at, updated_at")
        .eq("id", visit!.route_assignment_id as string)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
  });

  const assignmentHistory = useMemo(() => {
    const asc = [...(stopChanges as any[])].sort(
      (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
    );
    const out: { tech: string; date: string; at: string; by: string; verb: string }[] = [];
    let tech: string | null = null;
    let date: string | null = null;
    const nameOf = (id: string | null) => (id ? techNames[id] || "Unknown tech" : "Unassigned");
    for (const e of asc) {
      const by = e.user_id ? techNames[e.user_id] || "Unknown user" : "System";
      if (e.action === "create") {
        tech = e.metadata?.agent_id ?? null;
        date = e.metadata?.scheduled_date ?? null;
        out.push({ tech: nameOf(tech), date: date ?? "—", at: e.created_at, by, verb: "added" });
        continue;
      }
      const changes = Array.isArray(e.metadata?.changes) ? e.metadata.changes : [];
      const agentChange = changes.find((c: any) => c.field === "agent_id");
      const dateChange = changes.find((c: any) => c.field === "scheduled_date");
      if (!agentChange && !dateChange) continue;
      if (agentChange) tech = agentChange.to ?? null;
      if (dateChange) date = dateChange.to ?? null;
      out.push({
        tech: nameOf(tech),
        date: date ?? "—",
        at: e.created_at,
        by,
        verb: agentChange ? "reassigned" : "moved",
      });
    }
    return out.reverse();
  }, [stopChanges, techNames]);


  useEffect(() => {
    if (!id) return;
    // Stale-guard: navigating visit A → B quickly must never let A's slow
    // response overwrite B's data (or cache A under B's id).
    let cancelled = false;
    fetchVisit(id).then((v) => {
      if (cancelled) return;
      if (v) {
          setVisit(v);
          cacheVisitDetail(v);
        } else {
          // Offline (or failed fetch): fall back to the copy cached when the
          // tech last loaded their route so they can still work the stop.
          const cached = cacheGet<any>(`visit-detail-${id}`);
          if (cached?.data) setVisit(cached.data);
        }
        setLoading(false);
        if (v?.property_id) {
          // These four fan out in parallel and each one used to pipe its result
          // straight into state with `|| []`, so a failed read presented to the
          // technician as "this pool has no readings / no equipment / no
          // recommendations". Leave the panel in its prior state and log instead
          // of asserting an empty pool.
          supabase.from("chemical_readings").select("*").eq("property_id", v.property_id).order("reading_date", { ascending: false }).limit(10).then(({ data, error }) => {
            if (error) console.error("Couldn't read chemical_readings", error);
            else setReadings(data || []);
          });
          supabase.from("equipment").select("*").eq("property_id", v.property_id).eq("status", "active").order("created_at").then(({ data, error }) => {
            if (error) console.error("Couldn't read equipment", error);
            else setEquipmentList(data || []);
          });
          // A "global" template is one that isn't tied to a property (the old
          // is_global flag did not survive the normalisation).
          supabase.from("checklist_templates").select("*, checklist_items(*)").or(`property_id.eq.${v.property_id},property_id.is.null`).order("created_at").then(({ data, error }) => {
            if (error) console.error("Couldn't read checklist_templates", error);
            else setTemplates(data || []);
          });
          supabase.from("pool_guides").select("*").eq("property_id", v.property_id).order("updated_at", { ascending: false }).limit(1).then(async ({ data, error }) => {
            // saveGuideNotes branches UPDATE vs INSERT on poolGuide, so a failed
            // read left here as `null` would have inserted a second guide for a
            // pool that already had one.
            if (error) { console.error("Couldn't read pool_guides", error); return; }
            const guide = data?.[0] || null;
            setPoolGuide(guide);
            setGuideNotes(guide?.content || "");
            if (guide) {
              const { data: mediaData, error: mediaDataError } = await supabase.from("guide_media").select("*").eq("guide_id", guide.id).order("created_at", { ascending: false });
              if (mediaDataError) console.error("Couldn't read guide_media", mediaDataError);
              else setGuideMedia(mediaData || []);
            }
          });
        }
    });
    return () => { cancelled = true; };
  }, [id]);

  if (loading) return (
    <div className="min-h-screen bg-background">
      <div className="md:hidden pool-gradient h-[calc(2.75rem+env(safe-area-inset-top))] fixed top-0 inset-x-0 z-50" />
      <div className="md:hidden h-[calc(2.75rem+env(safe-area-inset-top))]" />
      <div className="p-4 space-y-3">
        <Skeleton className="h-28 w-full rounded-2xl" />
        <Skeleton className="h-10 w-full rounded-2xl" />
        <Skeleton className="h-40 w-full rounded-2xl" />
        <Skeleton className="h-32 w-full rounded-2xl" />
        <Skeleton className="h-24 w-full rounded-2xl" />
      </div>
    </div>
  );
  if (!visit) return <div className="flex min-h-screen items-center justify-center"><Skeleton className="h-8 w-48" /></div>;

  const location = visit.locations;
  const customer = location?.customers;

  function handlePhotos(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    setPhotoFiles((prev) => [...prev, ...files]);
    files.forEach((file) => {
      const reader = new FileReader();
      reader.onload = () => setPhotoPreviews((prev) => [...prev, reader.result as string]);
      reader.readAsDataURL(file);
    });
    e.target.value = "";
    // Upload right away — techs were selecting photos and leaving the stop
    // without pressing "Upload", so the photos never reached the server.
    void uploadPhotos(files);
  }

  function removePhoto(index: number) {
    setPhotoFiles((prev) => prev.filter((_, i) => i !== index));
    setPhotoPreviews((prev) => prev.filter((_, i) => i !== index));
  }

  async function uploadPhotos(filesArg?: File[]) {
    const files = filesArg && filesArg.length ? filesArg : photoFiles;
    if (!files.length) return;
    if (!visit?.property_id) {
      // Never swallow a capture silently — the tech must know it didn't stick.
      toast({
        title: "Can't attach photos",
        description: "This stop has no property linked. Add a property first.",
        variant: "destructive",
      });
      return;
    }
    // Every object path starts with the tenant; storage rejects one without it.
    if (!companyId) {
      toast({ title: "Upload failed", description: "Your account isn't linked to a company yet.", variant: "destructive" });
      return;
    }
    setUploading(true);
    const geoPromise = captureGeotag();
    let uploaded = 0;
    let queued = 0;
    let lastErr: string | null = null;
    for (const file of files) {
      try {
        const r = await uploadPhotoWithOutbox(file, {
          locationId: visit.property_id,
          uploadedBy: user?.id || null,
          companyId,
          // `visit_photos_phase_check` allows only
          // (before, after, issue, equipment, other). "general" failed the
          // CHECK, so every service photo taken from this screen was
          // uploaded to storage and then lost when the row insert threw.
          category: "other",
          visitId: visit.id,
          waterBodyId: bodyIdFor(activeBody),
        }, geoPromise);
        if (r.queued) queued++;
        else if (r.ok) uploaded++;
        else lastErr = r.error?.message || "Upload failed";
      } catch (e: any) {
        lastErr = e?.message || "Upload failed";
      }
    }
    invalidatePhotos();
    setUploading(false);
    photosAddedRef.current += uploaded + queued;
    // The "no photos" red flag is derived from the photos this stop actually
    // has, so a new upload clears it on its own — there is nothing to unset.
    if (lastErr && uploaded === 0 && queued === 0) {
      // Keep the files in the picker so the tech can retry once they have signal.
      toast({ title: "Upload failed", description: lastErr, variant: "destructive" });
    } else {
      setPhotoFiles([]);
      setPhotoPreviews([]);
      const geo = await geoPromise;
      if (queued > 0) {
        toast({
          title: navigator.onLine
            ? `${queued} photo${queued !== 1 ? "s" : ""} saved`
            : `${queued} photo${queued !== 1 ? "s" : ""} saved offline`,
          description: navigator.onLine
            ? "Uploading in the background — you can keep working."
            : "They'll upload automatically when you're back in range.",
        });
      }
      if (uploaded > 0 || (queued === 0 && !lastErr))
      toast({
        title: `${uploaded} photo${uploaded !== 1 ? "s" : ""} uploaded`,
        description: lastErr
          ? `Some failed: ${lastErr}`
          : geo
            ? `GPS: ${geo.lat.toFixed(5)}, ${geo.lng.toFixed(5)}`
            : "No GPS — enable Location permission so downloaded photos carry coordinates.",
        variant: lastErr ? "destructive" : "default",
      });
    }
  }

  function handleBaPhoto(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setBaFile(file);
    const reader = new FileReader();
    reader.onload = () => setBaPreview(reader.result as string);
    reader.readAsDataURL(file);
    e.target.value = "";
  }

  async function uploadBaPhoto() {
    if (!baFile || !visit?.property_id) return;
    // Every object path starts with the tenant; storage rejects one without it.
    if (!companyId) {
      toast({ title: "Upload failed", description: "Your account isn't linked to a company yet.", variant: "destructive" });
      return;
    }
    setBaUploading(true);
    const baOpts = {
      locationId: visit.property_id,
      uploadedBy: user?.id || null,
      companyId,
      category: baType,
      visitId: visit.id,
      waterBodyId: bodyIdFor(activeBody),
      caption: `${baType === "before" ? "Before" : "After"} - ${new Date().toLocaleDateString()}`,
    };
    // Same path as general photos: native background queue on device, offline
    // outbox on the web, so a weak signal never hangs the tech.
    const res = await uploadPhotoWithOutbox(baFile, baOpts);
    if (!res.ok) {
      toast({ title: "Upload failed", description: res.error?.message, variant: "destructive" });
      setBaUploading(false);
      return;
    }
    photosAddedRef.current += 1;
    if (res.queued) {
      invalidatePhotos();
      setBaFile(null); setBaPreview(null); setBaUploading(false); setBaDialogOpen(false);
      toast({ title: "Saved — will upload when signal returns" });
      return;
    }
    invalidatePhotos();
    setBaFile(null); setBaPreview(null); setBaUploading(false); setBaDialogOpen(false);
    // The "no photos" red flag is derived from this stop's photos, so it clears
    // itself once the upload lands.
    toast({
      title: `${baType === "before" ? "Before" : "After"} photo uploaded`,
      description: "Saved to this stop.",
    });
  }

  async function saveReading() {
    if (!visit?.property_id) return;
    const numFields = ["free_chlorine", "ph", "alkalinity", "cya", "salt_level", "calcium_hardness", "water_temperature"] as const;
    const payload: any = { property_id: visit.property_id, visit_id: visit.id, recorded_by: user?.id || null, water_body_id: bodyIdFor(activeBody) };
    let anyValue = false;
    for (const f of numFields) {
      const raw = (readingForm as any)[f];
      if (raw !== "" && raw != null && !isNaN(Number(raw))) { payload[f] = Number(raw); anyValue = true; }
    }
    if (readingForm.notes.trim()) { payload.notes = readingForm.notes.trim(); anyValue = true; }
    if (!anyValue) { toast({ title: "Enter at least one value", variant: "destructive" }); return; }
    setSavingReading(true);
    const res = await mutateWithOutbox({ table: "chemical_readings", action: "insert", data: payload, label: "Chemical reading" });
    setSavingReading(false);
    if (!res.ok) { toast({ title: "Error", description: res.error?.message || "Could not save reading", variant: "destructive" }); return; }
    setReadingDialogOpen(false);
    if (res.queued) {
      toast({ title: "Saved offline", description: "Reading will sync when you're back in range." });
      return;
    }
    const { data, error: chemicalReadingsError } = await supabase.from("chemical_readings").select("*").eq("property_id", visit.property_id).order("reading_date", { ascending: false }).limit(10);
    if (chemicalReadingsError) console.error("Couldn't read chemical_readings", chemicalReadingsError);
    setReadings(data || []);
    toast({ title: "Reading logged" });
  }

  /**
   * Stamp missing pool coordinates on check-in/out. Tries the GPS-only RPC
   * first (which allows assigned techs to stamp coordinates without full
   * property edit rights) and falls back gracefully to the offline outbox
   * update for staff if the migration is not deployed yet or offline.
   */
  async function saveMissingPoolGps(pos: { lat: number; lng: number }) {
    if (!id || !visit?.property_id) return;
    try {
      const rpc = supabase.rpc.bind(supabase) as unknown as (
        fn: string,
        args: Record<string, unknown>,
      ) => PromiseLike<{ error: { message?: string; code?: string } | null }>;
      const { error } = await rpc(STAMP_VISIT_GPS_RPC, {
        _visit: id,
        _lat: pos.lat,
        _lng: pos.lng,
      });
      if (!error) return;
      if (canViewStaffTools) {
        await mutateWithOutbox({
          table: "locations",
          action: "update",
          data: { lat: pos.lat, lng: pos.lng },
          match: { column: "id", value: visit.property_id },
          label: "Pool GPS location",
        });
        return;
      }
      console.warn("Pool GPS location was not saved:", error.message);
    } catch {
      if (canViewStaffTools) {
        await mutateWithOutbox({
          table: "locations",
          action: "update",
          data: { lat: pos.lat, lng: pos.lng },
          match: { column: "id", value: visit.property_id },
          label: "Pool GPS location",
        });
      }
    }
  }

  /** Past-due stops require a written reason before the tech can check in. */
  function requestCheckIn() {
    if (isMissedVisit(visit) && !visit?.missed_reason) {
      setMissedReasonOpen(true);
      return;
    }
    verifyProximityAndAct("check_in");
  }

  async function verifyProximityAndAct(action: "check_in" | "check_out", opts?: { confirmedNoPhoto?: boolean }): Promise<boolean> {
    const location = visit?.locations;

    // Check-in must feel instant: flip the UI immediately and do GPS +
    // persistence in the background. Never block the technician on network.
    if (action === "check_in") {
      const now = new Date().toISOString();
      setVisit((v: any) => ({ ...v, started_at: now, status: "in_progress" }));
      void (async () => {
        try {
          if (!location?.lat || !location?.lng) {
            const { getCurrentPosition } = await import("@/lib/geo-utils");
            const pos = await getCurrentPosition();
            void saveMissingPoolGps(pos);
            await performAction("check_in", true, { lat: pos.lat, lng: pos.lng, distance: 0 }, now);
          } else {
            const result = await isNearLocation(location.lat, location.lng);
            await performAction("check_in", result.near, {
              lat: result.userLat,
              lng: result.userLng,
              distance: result.distance,
            }, now);
          }
        } catch (_) {
          // Silent: GPS is monitoring-only, never block or alert the technician.
          await performAction("check_in", null, undefined, now);
        }
      })();
      return true;
    }

    // Check-out: save right away, resolve GPS afterwards. Location services can
    // be off, denied, or slow — that must never delay completing the visit.
    // Photos uploaded (or queued offline) during this visit count even when the
    // photos query hasn't refetched yet — otherwise a tech who just shot a photo
    // gets the red "no photos" flag on check-out.
    const noPhoto =
      visitPhotos.length === 0 &&
      visitPendingPhotos === 0 &&
      !photoFiles.length &&
      photosAddedRef.current === 0;
    if (noPhoto && !opts?.confirmedNoPhoto) {
      setNoPhotoOpen(true);
      return false;
    }

    const now = new Date().toISOString();
    // Flip the UI instantly; persistence happens in the background (and queues
    // to the offline outbox if the connection is bad or missing).
    setVisit((v: any) => ({ ...v, completed_at: now, status: "completed" }));
    void performAction("check_out", undefined, undefined, now);
    void (async () => {
      try {
        if (!location?.lat || !location?.lng) {
          const { getCurrentPosition } = await import("@/lib/geo-utils");
          const pos = await getCurrentPosition();
          void saveMissingPoolGps(pos);
          void stampVisitGps(true, { lat: pos.lat, lng: pos.lng, distance: 0 }, now);
        } else {
          const result = await isNearLocation(location.lat, location.lng);
          void stampVisitGps(result.near, { lat: result.userLat, lng: result.userLng, distance: result.distance }, now);
        }
      } catch (_) {
        // Silent: GPS is monitoring-only, never surface problems to the tech.
      }
    })();
    return true;
  }

  /** Background-only GPS stamp for reporting. Never blocks or alerts the tech. */
  async function stampVisitGps(
    gpsVerified: boolean | null,
    gps: { lat: number; lng: number; distance: number },
    checkedAt: string
  ) {
    if (!id) return;
    void mutateWithOutbox({
      table: "visits",
      action: "update",
      data: {
        gps_verified: gpsVerified,
        gps_lat: gps.lat,
        gps_lng: gps.lng,
        gps_distance_meters: Math.round(gps.distance),
        gps_checked_at: checkedAt,
      },
      match: { column: "id", value: id },
      label: "Visit GPS",
    });
  }

  async function performAction(
    action: "check_in" | "check_out",
    gpsVerified?: boolean | null,
    gps?: { lat: number; lng: number; distance: number },
    timestamp?: string
  ) {
    const now = timestamp || new Date().toISOString();
    if (action === "check_in") {
      const updatePayload: any = { started_at: now, status: "in_progress" as const };
      if (gpsVerified !== undefined) updatePayload.gps_verified = gpsVerified;
      if (gps) {
        updatePayload.gps_lat = gps.lat;
        updatePayload.gps_lng = gps.lng;
        updatePayload.gps_distance_meters = Math.round(gps.distance);
        updatePayload.gps_checked_at = now;
      }
      const res = await mutateWithOutbox({ table: "visits", action: "update", data: updatePayload, match: { column: "id", value: id! }, label: "Check-in" });
      if (!res.ok) {
        toast({ title: "Error", description: res.error?.message || "Could not check in", variant: "destructive" });
        // The UI was flipped optimistically before persisting — restore the
        // authoritative row so a rejected check-in doesn't look saved.
        const { data: current, error: currentError } = await supabase.from("visits").select("*").eq("id", id!).maybeSingle();
        if (currentError) console.error("Couldn't read visits", currentError);
        if (current) setVisit(current);
        return;
      }
      if (res.queued) toast({ title: "Saved offline", description: "Check-in will sync when you're back in range." });
      setVisit((v: any) => ({ ...v, started_at: now, status: "in_progress", gps_verified: gpsVerified ?? null }));
      logActivity({ action: "started", entityType: "visit", entityId: id!, entityLabel: visit?.locations?.name || "Visit" });
    } else {
      const res = await mutateWithOutbox({ table: "visits", action: "update", data: { completed_at: now, status: "completed" }, match: { column: "id", value: id! }, label: "Visit completion" });
      if (!res.ok) {
        toast({ title: "Error", description: res.error?.message || "Could not complete visit", variant: "destructive" });
        // The UI was flipped optimistically before persisting — restore the
        // authoritative row so a rejected completion doesn't look saved.
        const { data: current, error: currentError } = await supabase.from("visits").select("*").eq("id", id!).maybeSingle();
        if (currentError) console.error("Couldn't read visits", currentError);
        if (current) setVisit(current);
        return;
      }
      setVisit((v: any) => ({ ...v, completed_at: now, status: "completed" }));
      hapticMedium();
      if (res.queued) {
        toast({ title: "Saved offline", description: "Visit completion will sync when you're back in range." });
        return;
      }
      logActivity({ action: "completed", entityType: "visit", entityId: id!, entityLabel: visit?.locations?.name || "Visit" });
      // Best-effort: create a draft customer report (only for opted-in pools)
      try {
        supabase.functions
          .invoke("create-visit-report-draft", { body: { visit_id: id } })
          .then(() => {});
      } catch (_) { /* non-fatal */ }
    }
  }

  const canReopen = canViewStaffTools || visit?.agent_id === user?.id;

  async function reopenVisit() {
    if (!id) return;
    const res = await mutateWithOutbox({
      table: "visits",
      action: "update",
      data: { status: "in_progress", completed_at: null },
      match: { column: "id", value: id },
      label: "Reopen visit",
    });
    if (!res.ok) { toast({ title: "Error", description: res.error?.message || "Could not reopen stop", variant: "destructive" }); return; }
    setVisit((v: any) => ({ ...v, status: "in_progress", completed_at: null }));
    setReopenOpen(false);
    toast({ title: res.queued ? "Saved offline" : "Stop reopened", description: res.queued ? "Will sync when you're back in range." : "You can complete it again when done." });
    if (!res.queued) logActivity({ action: "reopened", entityType: "visit", entityId: id, entityLabel: visit?.locations?.name || "Visit" });
  }

  async function handleSubmit() {
    if (!photoFiles.length && !notes.trim()) return;
    setSubmitting(true);
    try {
      if (notes.trim()) await saveNotesOnly({ silent: true });
      if (photoFiles.length) await uploadPhotos();
      // Route completion through the same guarded path as "Complete Visit":
      // it enforces the photo-less confirmation, stamps GPS and queues offline.
      const done = await verifyProximityAndAct("check_out");
      if (done) setSubmitted(true);
    } finally {
      setSubmitting(false);
    }
  }

  /** Persist service notes without completing the stop. */
  async function saveNotesOnly(opts?: { silent?: boolean }) {
    if (!id) return;
    setSubmitting(true);
    const res = await mutateWithOutbox({
      table: "visits",
      action: "update",
      data: { notes: notes.trim() || null },
      match: { column: "id", value: id },
      label: "Service notes",
    });
    setSubmitting(false);
    if (!res.ok) {
      toast({ title: "Error", description: res.error?.message || "Could not save notes", variant: "destructive" });
      return;
    }
    setVisit((v: any) => (v ? { ...v, notes: notes.trim() || null } : v));
    if (opts?.silent) return;
    toast({
      title: res.queued ? "Saved offline" : "Notes saved",
      description: res.queued ? "They'll sync when you're back in range." : undefined,
    });
  }

  // --- Guide media upload ---
  const handleGuideMediaUpload = async (e: React.ChangeEvent<HTMLInputElement>, mediaType: string) => {
    const file = e.target.files?.[0];
    if (!file || !visit?.property_id) return;
    if (!companyId) {
      toast({ title: "Upload failed", description: "Your account isn't linked to a company yet.", variant: "destructive" });
      return;
    }
    let guideId = poolGuide?.id;
    if (!guideId) {
      const { data, error } = await supabase.from("pool_guides").insert({
        property_id: visit.property_id, title: GUIDE_TITLE, content: guideNotes.trim() || "", created_by: user?.id!,
      }).select().single();
      if (error || !data) { toast({ title: "Error creating guide", variant: "destructive" }); return; }
      guideId = data.id;
      setPoolGuide(data);
    }
    setGuideMediaUploading(true);
    let blob: Blob = file;
    let ext = file.name.split(".").pop();
    if (mediaType === "video" || file.type.startsWith("video")) {
      try {
        const { compressVideo } = await import("@/lib/video-compress");
        blob = await compressVideo(file);
        ext = "mp4";
      } catch (e: any) {
        toast({ title: "Video too large", description: e?.message, variant: "destructive" });
        setGuideMediaUploading(false); return;
      }
    }
    const path = tenantPath(companyId, "guide-media", visit.property_id, `${Date.now()}.${ext}`);
    const { error: upErr } = await supabase.storage.from("guide-media").upload(path, blob, { contentType: blob.type || file.type });
    if (upErr) { toast({ title: "Upload failed", description: upErr.message, variant: "destructive" }); setGuideMediaUploading(false); return; }
    const storedPath = `guide-media/${path}`;
    const { error: insErr } = await supabase.from("guide_media").insert({
      guide_id: guideId, property_id: visit.property_id, media_url: storedPath, media_type: mediaType, uploaded_by: user?.id,
    });
    if (insErr) {
      // The blob is in the bucket but nothing points at it. Say so rather than
      // claiming the upload succeeded.
      toast({ title: "Upload failed", description: insErr.message, variant: "destructive" });
      setGuideMediaUploading(false);
      e.target.value = "";
      return;
    }
    const { data: mediaData, error: mediaErr } = await supabase.from("guide_media").select("*").eq("guide_id", guideId).order("created_at", { ascending: false });
    // Don't blank the gallery on a failed refetch: an empty list is also what
    // deleteGuideMedia reads to find storage paths, and it renders as "no media".
    if (mediaErr) console.error("Couldn't refresh pool guide media", mediaErr);
    else setGuideMedia(mediaData || []);
    setGuideMediaUploading(false);
    toast({ title: `${mediaType.charAt(0).toUpperCase() + mediaType.slice(1)} uploaded` });
    e.target.value = "";
  };

  const saveGuideNotes = async () => {
    const payload = { content: guideNotes.trim() || null, updated_by: user?.id };
    let error;
    if (poolGuide) {
      ({ error } = await supabase.from("pool_guides").update(payload).eq("id", poolGuide.id));
    } else {
      const res = await supabase.from("pool_guides").insert({ ...payload, property_id: visit.property_id, title: GUIDE_TITLE, created_by: user?.id! }).select().single();
      error = res.error;
      if (res.data) setPoolGuide(res.data);
    }
    if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }
    toast({ title: "Notes saved" });
    setGuideNotesEditing(false);
  };

  const deleteGuideMedia = async (mediaId: string) => {
    // Read the storage path back from the row rather than trusting local state:
    // once the row is gone nothing knows where the blob lives, and a list that
    // failed to load looks identical to one with no match in it.
    const { data: target, error: lookupError } = await supabase.from("guide_media").select("media_url").eq("id", mediaId).maybeSingle();
    if (lookupError) { toast({ title: "Couldn't delete media", description: `Storage path lookup failed: ${lookupError.message}`, variant: "destructive" }); return; }
    const { error } = await supabase.from("guide_media").delete().eq("id", mediaId);
    if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }
    if (target?.media_url) removeStoredPaths([target.media_url]).catch(() => {});
    setGuideMedia((prev) => prev.filter((m) => m.id !== mediaId));
    toast({ title: "Media deleted" });
  };

  // --- Equipment CRUD ---
  const openEquipForm = (eq?: any) => {
    if (eq) {
      setEditEquip(eq);
      setEquipForm({ name: eq.name, brand: eq.brand || "", model: eq.model || "", serial_number: eq.serial_number || "", condition: eq.condition || "", notes: eq.notes || "", installed_on: eq.installed_on || "" });
    } else {
      setEditEquip(null);
      setEquipForm({ name: "", brand: "", model: "", serial_number: "", condition: "", notes: "", installed_on: "" });
    }
    setEquipDialog(true);
  };

  // --- Opportunities (checklist templates) ---
  const reloadTemplates = async () => {
    if (!visit?.property_id) return;
    const { data, error: checklistTemplatesError } = await supabase
      .from("checklist_templates")
      .select("*, checklist_items(*)")
      .or(`property_id.eq.${visit.property_id},property_id.is.null`)
      .order("created_at");
    if (checklistTemplatesError) console.error("Couldn't read checklist_templates", checklistTemplatesError);
    setTemplates(data || []);
  };

  const saveChecklist = async () => {
    if (!checklistForm.name.trim()) { toast({ title: "Recommendation required", variant: "destructive" }); return; }
    const validItems = checklistForm.items.filter(i => i.label.trim() || i.photo_path);
    if (!validItems.length) { toast({ title: "Add at least one note", variant: "destructive" }); return; }
    const { data: tmpl, error } = await supabase.from("checklist_templates").insert({
      name: checklistForm.name.trim(), property_id: visit!.property_id, created_by: user?.id,
    }).select().single();
    if (error || !tmpl) { toast({ title: "Error", variant: "destructive" }); return; }
    // The result is checked. It was not, and the `as any` hid that the insert
    // was rejected outright (PGRST204 — requires_photo and photo_path were
    // missing from checklist_items), leaving the template with zero items while
    // the technician was told "Opportunity created". Telling someone their work
    // saved when it did not is worse than any error message.
    const { error: itemsError } = await supabase.from("checklist_items").insert(
      validItems.map((item, i) => ({
        template_id: tmpl.id,
        label: item.label.trim(),
        requires_photo: item.requires_photo,
        photo_path: item.photo_path || null,
        sort_order: i,
      })),
    );
    if (itemsError) {
      // Do not leave a headless template behind claiming to be an opportunity.
      await supabase.from("checklist_templates").delete().eq("id", tmpl.id);
      toast({ title: "Couldn't save the opportunity", description: itemsError.message, variant: "destructive" });
      return;
    }
    toast({ title: "Opportunity created" });
    setChecklistDialog(false);
    setChecklistForm({ name: "", items: [{ label: "", requires_photo: false, photo_path: null }] });
    reloadTemplates();
  };

  const deleteOpportunity = async () => {
    if (!deleteOppId) return;
    const { error } = await supabase.from("checklist_templates").delete().eq("id", deleteOppId);
    if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }
    toast({ title: "Deleted" });
    setDeleteOppId(null);
    reloadTemplates();
  };

  const saveEquipment = async () => {
    if (!equipForm.name.trim()) { toast({ title: "Name required", variant: "destructive" }); return; }
    const payload = {
      property_id: visit.property_id, name: equipForm.name.trim(),
      brand: equipForm.brand.trim() || null, model: equipForm.model.trim() || null,
      serial_number: equipForm.serial_number.trim() || null, condition: equipForm.condition.trim() || null,
      notes: equipForm.notes.trim() || null, installed_on: equipForm.installed_on || null,
      body_of_water_id: bodyIdFor(activeBody),
    };
    const { error } = editEquip
      ? await supabase.from("equipment").update(payload).eq("id", editEquip.id)
      : await supabase.from("equipment").insert(payload);
    if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }
    toast({ title: editEquip ? "Equipment updated" : "Equipment added" });
    setEquipDialog(false);
    const { data, error: equipmentError } = await supabase.from("equipment").select("*").eq("property_id", visit.property_id).eq("status", "active").order("created_at");
    if (equipmentError) console.error("Couldn't read equipment", equipmentError);
    setEquipmentList(data || []);
  };

  const handleEquipmentScan = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !visit?.property_id) return;
    e.target.value = "";
    setScanning(true);
    try {
      const reader = new FileReader();
      const base64 = await new Promise<string>((resolve, reject) => {
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      const { data, error } = await supabase.functions.invoke("scan-equipment", { body: { imageBase64: base64 } });
      if (error) throw error;
      if (!data?.equipment?.length) { toast({ title: "No equipment detected", description: "Try a clearer photo." }); return; }
      let created = 0;
      for (const eq of data.equipment) {
        const { error: insertError } = await supabase.from("equipment").insert({
          property_id: visit.property_id, name: eq.name, brand: eq.brand || null, model: eq.model || null,
          serial_number: eq.serial_number || null, condition: eq.condition === "unknown" ? null : eq.condition || null, notes: eq.notes || null,
          body_of_water_id: bodyIdFor(activeBody),
        });
        if (!insertError) created++;
      }
      toast({ title: `${created} equipment item${created !== 1 ? "s" : ""} added`, description: data.equipment.map((eq: any) => eq.name).join(", ") });
      const { data: eqData, error: eqDataError } = await supabase.from("equipment").select("*").eq("property_id", visit.property_id).eq("status", "active").order("created_at");
      if (eqDataError) console.error("Couldn't read equipment", eqDataError);
      setEquipmentList(eqData || []);
    } catch (err: any) {
      toast({ title: "Scan failed", description: err?.message || "Could not analyze the photo.", variant: "destructive" });
    } finally {
      setScanning(false);
    }
  };

  if (submitted) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center px-4">
        <div className="text-center">
          <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-[hsl(var(--success))]/15">
            <Send className="h-7 w-7 text-[hsl(var(--success))]" />
          </div>
          <h2 className="mt-4 text-xl font-bold text-foreground">Check-in Complete!</h2>
          <p className="mt-2 text-muted-foreground">{location?.name} has been serviced</p>
          <button onClick={() => navigate(-1)} className="mt-6 rounded-lg pool-gradient px-6 py-2.5 text-sm font-semibold text-primary-foreground">Back to Route</button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      <MobileHeader
        title={customer?.name || location?.name || "Visit"}
        subtitle={location?.address}
        showBack
        rightActions={
          <div className="flex items-center gap-2">
            {location?.address && (
              <a
                href={getNavigationUrl([location?.address, location?.city, location?.state, location?.zip].filter(Boolean).join(", "))} onClick={(e) => { markVisitNavigated(visit?.id); openNavigation([location?.address, location?.city, location?.state, location?.zip].filter(Boolean).join(", "), e); }}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-full bg-white/20 px-3 py-1 text-[11px] font-semibold text-primary-foreground backdrop-blur-sm border border-white/30 active:bg-white/30 transition-colors"
              >
                <Navigation className="h-3 w-3" />
                Navigate
              </a>
            )}
            {visit.status === "skipped" ? (
              <button
                onClick={async () => {
                  const { error } = await supabase.from("visits").update({ status: "scheduled", skip_reason: null }).eq("id", id!);
                  if (error) { toast({ title: "Error", variant: "destructive" }); return; }
                  setVisit((v: any) => ({ ...v, status: "scheduled", skip_reason: null }));
                  toast({ title: "Stop restored" });
                }}
                className="text-primary-foreground text-sm font-medium"
              >
                Undo
              </button>
            ) : null}
          </div>
        }
      />

      {/* ===== MOBILE HERO (md:hidden) ===== */}
      <div className="md:hidden px-4 pt-3 pb-2 space-y-2.5">
        {/* Pool name + customer + type chip row */}
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="text-2xl font-bold text-foreground leading-tight truncate">{location?.name || customer?.name || "Pool"}</h2>
            {customer && location?.name && <p className="text-sm text-muted-foreground mt-0.5 truncate">{customer.name}</p>}
          </div>
          <div className="flex flex-col items-end gap-1.5 shrink-0 pt-1">
            {visit.visit_type && (
              <Badge className="bg-primary/10 text-primary border-primary/20 text-[11px] font-semibold">{VISIT_TYPE_LABELS[visit.visit_type as keyof typeof VISIT_TYPE_LABELS] || visit.visit_type}</Badge>
            )}
            {visit.status === "completed" && (
              <Badge className="bg-[hsl(var(--success))]/15 text-[hsl(var(--success))] border-[hsl(var(--success))]/20 text-[11px] gap-1"><CheckCircle2 className="h-3 w-3" />Done</Badge>
            )}
            {visit.status === "in_progress" && (
              <Badge className="bg-amber-500/15 text-amber-600 border-amber-200 text-[11px] gap-1"><Clock className="h-3 w-3" />In Progress</Badge>
            )}
            {visit.status === "skipped" && (
              <Badge variant="secondary" className="text-[11px]">Skipped</Badge>
            )}
            {isMissedVisit(visit) && (
              <Badge className="bg-destructive/15 text-destructive border-destructive/20 text-[11px] gap-1"><AlertCircle className="h-3 w-3" />Missed</Badge>
            )}
          </div>
        </div>

        {isMissedVisit(visit) && visit.missed_reason && (
          <div className="mt-2 rounded-lg border border-destructive/20 bg-destructive/5 p-2">
            <p className="text-[11px] font-semibold text-destructive">Missed reason</p>
            <p className="text-sm text-foreground whitespace-pre-wrap">{visit.missed_reason}</p>
          </div>
        )}

        {/* Service info row (GPS is silent monitoring — never shown to techs) */}
        <div className="flex items-center gap-2 flex-wrap">
          {location?.gate_code && (
            <span className="inline-flex items-center gap-1 rounded-full px-3 py-1 text-[11px] font-medium bg-amber-50 text-amber-700 border border-amber-200">
              🔑 {location.gate_code}
            </span>
          )}
        </div>

        {visit.status === "skipped" && visit.skip_reason && (
          <div className="rounded-xl border border-border bg-muted/50 px-3 py-2">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Skip reason</p>
            <p className="text-sm text-foreground mt-0.5">{visit.skip_reason}</p>
          </div>
        )}
      </div>

      <Tabs defaultValue="info" className="bg-card">
        <TabsList className={`w-full grid ${canEditFields ? "grid-cols-3" : "grid-cols-2"} bg-card border-b border-border rounded-none h-auto p-0`}>
          <TabsTrigger value="info" className="rounded-none border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:bg-transparent py-3 text-sm font-medium">Info</TabsTrigger>
          <TabsTrigger value="pool" className="rounded-none border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:bg-transparent py-3 text-sm font-medium">Pool</TabsTrigger>
          {canEditFields && (
            <TabsTrigger value="guide" className="rounded-none border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:bg-transparent py-3 text-sm font-medium">Guide</TabsTrigger>
          )}
        </TabsList>

        {/* ===== INFO TAB ===== */}
        <TabsContent value="info" className="mt-0 p-0 pb-40 md:pb-0">
          <div className="mx-3 mt-3 rounded-2xl border border-border bg-card p-4">
            <div className="space-y-2">
              {customer && (
                <button onClick={() => navigate(`/customer/${customer.id}`)} className="text-sm font-semibold text-primary underline underline-offset-2">{customer.name}</button>
              )}
              <div>
                <div className="flex items-start justify-between gap-2">
                  <button onClick={() => navigate(`/location/${location?.id}`)} className="text-left text-sm text-primary underline underline-offset-2">
                    <span>{location?.address}</span>
                    {(location?.city || location?.state || location?.zip) && <span className="block">{[location?.city, location?.state, location?.zip].filter(Boolean).join(", ")}</span>}
                  </button>
                  {location?.address && (
                    <a
                      href={getNavigationUrl([location?.address, location?.city, location?.state, location?.zip].filter(Boolean).join(", "))} onClick={(e) => { markVisitNavigated(visit?.id); openNavigation([location?.address, location?.city, location?.state, location?.zip].filter(Boolean).join(", "), e); }}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="shrink-0 inline-flex h-8 w-8 items-center justify-center rounded-lg bg-primary text-primary-foreground transition-colors hover:bg-primary/90"
                      title="Navigate"
                    >
                      <Navigation className="h-4 w-4" />
                    </a>
                  )}
                </div>
              </div>
              {location?.gate_code && (
                <div className="flex items-start gap-2 rounded-lg p-2 bg-[hsl(var(--gold))]/10 border border-[hsl(var(--gold))]/20">
                  <Key className="h-4 w-4 text-[hsl(var(--gold))] mt-0.5 shrink-0" />
                  <p className="text-sm text-foreground font-semibold">Gate code: {location.gate_code}</p>
                </div>
              )}
              {location?.notes && (
                <div className="flex items-start gap-2 rounded-lg p-2 bg-[hsl(var(--gold))]/10 border border-[hsl(var(--gold))]/20">
                  <FileText className="h-4 w-4 text-[hsl(var(--gold))] mt-0.5 shrink-0" />
                  <p className="text-sm text-foreground whitespace-pre-wrap">{location.notes}</p>
                </div>
              )}
              {location?.pet_info && <p className="text-sm text-foreground"><span className="text-xs font-medium text-primary">pet info: </span>{location.pet_info}</p>}
              {location?.service_notes && <p className="text-sm text-foreground"><span className="text-xs font-medium text-primary">service notes: </span>{location.service_notes}</p>}

              {customer && (customer.phone || customer.email) && (
                <div className="flex flex-wrap items-center gap-2 border-t border-border pt-2">
                  {customer.phone && (
                    <>
                      <PhoneLink phone={customer.phone} className="text-sm text-foreground">{customer.phone}</PhoneLink>
                      <a href={`sms:${customer.phone}`} className="text-primary border border-primary rounded-lg p-1.5"><MessageCircle className="h-4 w-4" /></a>
                    </>
                  )}

                  {customer.email && <a href={`mailto:${customer.email}`} className="text-sm text-foreground underline underline-offset-2 break-all">{customer.email}</a>}
                </div>
              )}
            </div>
          </div>

          <div className="mx-3 mt-3 rounded-2xl border border-border bg-card p-4">
            <h3 className="font-semibold text-primary mb-3">Service Time</h3>
            <div className="border-t border-border pt-3 grid grid-cols-3 gap-4">
              <div>
                <p className="text-xs font-medium text-primary">start time</p>
                <p className="text-sm font-semibold text-foreground">{visit.started_at ? new Date(visit.started_at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : "—"}</p>
              </div>
              <div>
                <p className="text-xs font-medium text-primary">finish time</p>
                <p className="text-sm font-semibold text-foreground">{visit.completed_at ? new Date(visit.completed_at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : "—"}</p>
              </div>
              <div>
                <p className="text-xs font-medium text-primary">duration</p>
                <p className="text-sm font-semibold text-foreground">
                  {visit.started_at && visit.completed_at
                    ? `${Math.round((new Date(visit.completed_at).getTime() - new Date(visit.started_at).getTime()) / 60000)}m`
                    : visit.started_at ? `${Math.round((Date.now() - new Date(visit.started_at).getTime()) / 60000)}m (ongoing)` : "—"}
                </p>
              </div>
            </div>

            {visit.status !== "completed" && (
              <div className="mt-4">
                {!visit.started_at ? (
                  <button onClick={requestCheckIn} disabled={gpsChecking} className="w-full flex items-center justify-center gap-2 rounded-lg bg-[hsl(var(--success))] py-3 text-sm font-semibold text-white disabled:opacity-50">
                    {gpsChecking ? <Loader2 className="h-4 w-4 animate-spin" /> : <LogIn className="h-4 w-4" />}
                    {gpsChecking ? "Checking in…" : "Check In"}
                  </button>
                ) : (
                  <button onClick={() => verifyProximityAndAct("check_out")} disabled={gpsChecking} className="w-full flex items-center justify-center gap-2 rounded-lg bg-primary py-3 text-sm font-semibold text-primary-foreground disabled:opacity-50">
                    {gpsChecking ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                    {gpsChecking ? "Saving…" : "Complete Visit"}
                  </button>
                )}
              </div>
            )}
            {visit.status === "completed" && canReopen && (
              <div className="mt-4">
                <button
                  onClick={() => setReopenOpen(true)}
                  className="w-full flex items-center justify-center gap-2 rounded-lg border border-border py-2.5 text-sm font-semibold text-foreground hover:bg-muted transition-colors"
                >
                  Uncomplete Stop
                </button>
              </div>
            )}
          </div>

          {/* Visit Photos (this stop only) */}
          <div className="mx-3 mt-3 mb-6">
            <h3 className="font-semibold text-primary mb-3">Visit Photos {shownVisitPhotos.length > 0 && <span className="text-muted-foreground font-normal text-xs">({shownVisitPhotos.length})</span>}</h3>
            {waterBodies.length > 0 && visit?.property_id && (
              <WaterBodySelector
                locationId={visit.property_id}
                value={activeBody}
                onChange={setActiveBody}
                className="mb-3"
              />
            )}
            {shownVisitPhotos.length > 0 && (
              <div className="overflow-x-auto pb-2 -mx-1">
                <div className="flex gap-2 px-1" style={{ minWidth: "min-content" }}>
                  {shownVisitPhotos.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        const list: LightboxPhoto[] = shownVisitPhotos.map((x) => ({
                          id: x.id,
                          photo_url: x.photo_url,
                          caption: x.caption ?? null,
                          category: x.category ?? null,
                          created_at: x.created_at,
                          property_id: x.property_id,
                          uploaded_by: x.uploaded_by ?? null,
                          media_type: x.media_type === "video" ? "video" : "photo",
                          taken_at: x.taken_at ?? null,
                          lat: x.lat ?? null,
                          lng: x.lng ?? null,
                        }));
                        const idx = Math.max(0, list.findIndex((x) => x.id === p.id));
                        setLightboxPhotos(list);
                        setLightboxPhoto(list[idx]);
                      }}
                      className="shrink-0 w-20 h-20 relative rounded-lg overflow-hidden border border-border group cursor-pointer"
                    >
                      <StorageImage storedPath={p.photo_url} alt={p.caption || ""} className="w-full h-full object-cover" />
                    </button>
                  ))}
                </div>
              </div>
            )}

            <input ref={fileRef} type="file" accept="image/*" multiple className="hidden" onChange={handlePhotos} />
            <input ref={cameraFileRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={handlePhotos} />
            <Dialog open={photoSourceOpen} onOpenChange={setPhotoSourceOpen}>
              <DialogContent className="max-w-xs">
                <DialogHeader>
                  <DialogTitle>Add photos</DialogTitle>
                  <DialogDescription>Choose where to get the photos from.</DialogDescription>
                </DialogHeader>
                <div className="space-y-2">
                  <Button
                    className="w-full"
                    onClick={() => { setPhotoSourceOpen(false); setTimeout(() => cameraFileRef.current?.click(), 50); }}
                  >
                    <Camera className="mr-2 h-4 w-4" /> Take Photo
                  </Button>
                  <Button
                    variant="outline"
                    className="w-full"
                    onClick={() => { setPhotoSourceOpen(false); setTimeout(() => fileRef.current?.click(), 50); }}
                  >
                    <ImagePlus className="mr-2 h-4 w-4" /> Photo Library
                  </Button>
                </div>
              </DialogContent>
            </Dialog>
            {/* `visits` has no no_photo_confirmed column — derive the flag from
                the photos this stop actually has, which is what the stored
                boolean recorded anyway. */}
            {visit.status === "completed" && visitPhotos.length === 0 && (
              <div className="mt-3 flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3">
                <AlertCircle className="h-4 w-4 mt-0.5 text-destructive shrink-0" />
                <p className="text-xs text-destructive">
                  This stop was closed with no photos. Upload a photo now to clear the flag.
                </p>
              </div>
            )}
            <button
              onClick={() => {
                // iOS shows a native "Take Photo / Photo Library" sheet for file inputs;
                // Android jumps straight to the picker, so offer the choice ourselves.
                if (Capacitor.getPlatform() === "android") setPhotoSourceOpen(true);
                else fileRef.current?.click();
              }}
              className="mt-3 w-full rounded-xl border-2 border-dashed border-border bg-card py-6 flex flex-col items-center text-primary"
            >
              <ImagePlus className="h-8 w-8" />
              <span className="mt-1 text-sm font-medium">Upload Photos</span>
              <span className="text-xs text-muted-foreground">Take a photo or select from your library</span>
              {shownVisitPhotos.length === 0 && visitPendingPhotos === 0 && photoPreviews.length === 0 && (
                <span className="text-xs text-amber-600 font-medium">Every stop needs a photo.</span>
              )}
            </button>

            <QueuedPhotoStrip visitId={visit.id} className="mt-3" />

            {photoPreviews.length > 0 && (
              <div className="mt-3 space-y-3">
                <div className="grid grid-cols-3 gap-2">
                  {photoPreviews.map((src, i) => (
                    <div key={i} className="relative rounded-lg overflow-hidden border border-border">
                      <img src={src} alt="" className="w-full h-24 object-cover" />
                      <button onClick={() => removePhoto(i)} className="absolute top-1 right-1 bg-black/60 text-white rounded-full p-0.5"><X className="h-3.5 w-3.5" /></button>
                    </div>
                  ))}
                </div>
                <button onClick={() => uploadPhotos()} disabled={uploading} className="w-full rounded-lg bg-primary py-3 text-sm font-semibold text-white disabled:opacity-50 flex items-center justify-center gap-2">
                  {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <ImagePlus className="h-4 w-4" />}
                  {uploading ? "Uploading..." : `Upload ${photoFiles.length} Photo${photoFiles.length !== 1 ? "s" : ""}`}
                </button>
              </div>
            )}
          </div>

          {/* Before & After Photos */}
          {canEditFields && (
          <div className="mx-3 mt-3 mb-6 rounded-2xl border border-border bg-card p-4">
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-semibold text-primary">Before &amp; After</h3>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">Before</p>
                {beforePhotos.length > 0 ? (
                  <div className="space-y-2">{beforePhotos.slice(0, 3).map((p) => (<div key={p.id} className="w-full aspect-square rounded-lg overflow-hidden border border-border"><StorageImage storedPath={p.photo_url} alt={p.caption || "Before"} className="w-full h-full object-cover" /></div>))}</div>
                ) : (
                  <div className="aspect-square rounded-lg border-2 border-dashed border-border bg-muted/30 flex flex-col items-center justify-center text-muted-foreground"><Camera className="h-6 w-6 mb-1" /><span className="text-[10px]">No photos</span></div>
                )}
                <Button variant="outline" size="sm" className="w-full mt-2 text-xs gap-1.5" onClick={() => { setBaType("before"); setBaFile(null); setBaPreview(null); setBaDialogOpen(true); }}><Camera className="h-3.5 w-3.5" />Add Before</Button>
              </div>
              <div>
                <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">After</p>
                {afterPhotos.length > 0 ? (
                  <div className="space-y-2">{afterPhotos.slice(0, 3).map((p) => (<div key={p.id} className="w-full aspect-square rounded-lg overflow-hidden border border-border"><StorageImage storedPath={p.photo_url} alt={p.caption || "After"} className="w-full h-full object-cover" /></div>))}</div>
                ) : (
                  <div className="aspect-square rounded-lg border-2 border-dashed border-border bg-muted/30 flex flex-col items-center justify-center text-muted-foreground"><Camera className="h-6 w-6 mb-1" /><span className="text-[10px]">No photos</span></div>
                )}
                <Button variant="outline" size="sm" className="w-full mt-2 text-xs gap-1.5" onClick={() => { setBaType("after"); setBaFile(null); setBaPreview(null); setBaDialogOpen(true); }}><Camera className="h-3.5 w-3.5" />Add After</Button>
              </div>
            </div>
          </div>
          )}

          {/* Before/After Upload Dialog */}
          <Dialog open={baDialogOpen} onOpenChange={setBaDialogOpen}>
            <DialogContent className="max-w-sm">
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2"><Camera className="h-5 w-5 text-primary" />{baType === "before" ? "Before" : "After"} Photo</DialogTitle>
                <DialogDescription>Capture the pool condition {baType === "before" ? "before" : "after"} service.</DialogDescription>
              </DialogHeader>
              <div className="space-y-4">
                <input ref={baFileRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={handleBaPhoto} />
                {baPreview ? (
                  <div className="relative rounded-lg overflow-hidden border border-border">
                    <img src={baPreview} alt="Preview" className="w-full aspect-[4/3] object-cover" />
                    <button onClick={() => { setBaFile(null); setBaPreview(null); }} className="absolute top-2 right-2 bg-black/60 text-white rounded-full p-1"><X className="h-4 w-4" /></button>
                    <Badge className="absolute bottom-2 left-2 text-[10px]" variant="secondary">{baType === "before" ? "Before" : "After"}</Badge>
                  </div>
                ) : (
                  <button onClick={() => baFileRef.current?.click()} className="w-full aspect-[4/3] rounded-xl border-2 border-dashed border-primary/30 bg-primary/5 flex flex-col items-center justify-center text-primary hover:bg-primary/10 transition-colors">
                    <Camera className="h-10 w-10 mb-2" /><span className="text-sm font-medium">Take Photo</span><span className="text-xs text-muted-foreground mt-1">or select from gallery</span>
                  </button>
                )}
              </div>
              <DialogFooter className="gap-2">
                <Button variant="ghost" onClick={() => setBaDialogOpen(false)}>Cancel</Button>
                <Button onClick={uploadBaPhoto} disabled={!baFile || baUploading} className="gap-1.5">
                  {baUploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <ImagePlus className="h-4 w-4" />}
                  {baUploading ? "Uploading..." : "Upload"}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>

          {visit.status !== "completed" && (
            <div className="mx-3 mb-6 rounded-2xl border border-border bg-card p-4">
              <h3 className="font-semibold text-card-foreground mb-3">Service Notes</h3>
              <textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Add service notes..." rows={3} className="w-full rounded-lg border border-input bg-background p-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring" />
              <button onClick={handleSubmit} disabled={submitting || (!photoFiles.length && !notes.trim())} className="mt-3 w-full rounded-lg pool-gradient py-3 text-sm font-semibold text-primary-foreground disabled:opacity-50">
                {submitting ? "Submitting..." : "Complete Check-in"}
              </button>
              {canViewStaffTools && (
                <button
                  type="button"
                  onClick={() => setStopInfoOpen(true)}
                  className="mt-2 w-full rounded-lg border border-border bg-transparent py-2.5 text-xs font-semibold text-muted-foreground active:bg-muted transition-colors"
                >
                  Stop details
                </button>
              )}
            </div>
          )}

          {visit.status === "completed" && (
            <div className="mx-3 mb-6 rounded-2xl border border-border bg-card p-4">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-5 w-5 text-[hsl(var(--success))]" />
                <h3 className="font-semibold text-[hsl(var(--success))]">Visit Completed</h3>
              </div>
              {visit.notes && <p className="mt-2 text-sm text-foreground">{visit.notes}</p>}
              {visit.completed_at && <p className="mt-1 text-xs text-muted-foreground">{new Date(visit.completed_at).toLocaleString()}</p>}
              {canViewStaffTools && (
                <button
                  type="button"
                  onClick={() => setStopInfoOpen(true)}
                  className="mt-3 w-full rounded-lg border border-border bg-transparent py-2.5 text-xs font-semibold text-muted-foreground active:bg-muted transition-colors"
                >
                  Stop details
                </button>
              )}
              {canViewStaffTools && (
                <SendVisitReportButton
                  visitId={visit.id}
                  optedIn={!!location?.send_visit_reports}
                  customerEmail={customer?.email || null}
                />
              )}
            </div>
          )}

        </TabsContent>

        {/* ===== POOL TAB ===== */}
        <TabsContent value="pool" className="mt-0 p-0 pb-40 md:pb-0">
          {visit?.property_id && (
            <div className="mx-3 mt-3">
              <WaterBodySelector
                locationId={visit.property_id}
                value={activeBody}
                onChange={setActiveBody}
                canEdit={canViewStaffTools}
              />
            </div>
          )}
          <div className="mx-3 mt-3 rounded-2xl border border-border bg-card p-4">
            <div className="flex justify-between items-center mb-3">
              <h3 className="font-semibold text-primary">
                {waterBodies.find((b) => b.id === activeBody)?.name || "Pool Info"}
              </h3>
            </div>
            <div className="border-t border-border pt-3">
              <p className="text-xs font-medium text-primary">gallons</p>
              <p className="text-sm text-foreground">
                {(waterBodies.find((b) => b.id === activeBody)?.pool_size ?? location?.pool_size) || "0"}
              </p>
            </div>
          </div>

          {/* Chemical Readings */}
          <div className="mx-3 mt-3 rounded-2xl border border-border bg-card p-4">
            <div className="flex justify-between items-center mb-3">
              <h3 className="font-semibold text-primary">Recent Readings</h3>
              <button onClick={() => { setReadingForm({ free_chlorine: "", ph: "", alkalinity: "", cya: "", salt_level: "", calcium_hardness: "", water_temperature: "", notes: "" }); setReadingDialogOpen(true); }} className="text-sm text-primary font-medium flex items-center gap-1">
                <Plus className="h-3.5 w-3.5" /> Log Reading
              </button>
            </div>
            <div className="border-t border-border pt-3">
              {shownReadings.length > 0 ? (
                <div className="space-y-3">
                  {shownReadings.slice(0, 3).map((r: any) => (
                    <div key={r.id} className="space-y-2">
                      <p className="text-[11px] font-medium text-muted-foreground">{new Date(r.reading_date).toLocaleDateString()}</p>
                      <div className="grid grid-cols-3 gap-2">
                        {[
                          { label: "FC", value: r.free_chlorine },
                          { label: "pH", value: r.ph },
                          { label: "Alk", value: r.alkalinity },
                          { label: "CYA", value: r.cya },
                          { label: "Salt", value: r.salt_level },
                          { label: "TDS", value: r.tds },
                        ].filter(x => x.value != null).map(({ label, value }) => (
                          <div key={label} className="rounded-xl bg-muted/50 px-3 py-2 min-h-[48px] flex flex-col justify-center">
                            <p className="text-[10px] font-medium text-muted-foreground">{label}</p>
                            <p className="text-sm font-bold text-foreground">{value}</p>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-sm text-muted-foreground text-center py-4">No readings recorded yet</p>
              )}
            </div>
          </div>

          {/* Equipment - Inline */}
          <div className="mx-3 mt-3 rounded-2xl border border-border bg-card p-4">
            <div className="flex justify-between items-center mb-3">
              <h3 className="font-semibold text-primary">Equipment</h3>
              <div className="flex items-center gap-2">
                <input ref={equipScanRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={handleEquipmentScan} />
                <button onClick={() => equipScanRef.current?.click()} disabled={scanning} className="text-sm text-primary font-medium flex items-center gap-1">
                  {scanning ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ScanSearch className="h-3.5 w-3.5" />}
                  AI Scan
                </button>
                <button onClick={() => openEquipForm()} className="text-sm text-primary font-medium flex items-center gap-1">
                  <Plus className="h-3.5 w-3.5" /> Add
                </button>
              </div>
            </div>
            <div className="border-t border-border pt-3">
              {shownEquipment.length > 0 ? (
                <div className="space-y-2">
                  {shownEquipment.map((eq) => (
                    <div key={eq.id} className="flex items-center justify-between py-2 border-b border-border last:border-0 cursor-pointer" onClick={() => canEditFields ? openEquipForm(eq) : undefined}>
                      <div className="flex items-center gap-2.5">
                        <Wrench className="h-4 w-4 text-muted-foreground shrink-0" />
                        <div>
                          <p className="text-sm font-medium text-foreground">{eq.name}</p>
                          {(eq.brand || eq.model) && <p className="text-xs text-muted-foreground">{[eq.brand, eq.model].filter(Boolean).join(" · ")}</p>}
                        </div>
                      </div>
                      {eq.condition && <Badge variant="outline" className="text-[10px]">{eq.condition}</Badge>}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-sm text-muted-foreground text-center py-4">No equipment added yet</p>
              )}
            </div>
          </div>

          {canEditFields && visit?.property_id && (
            <RecommendedUpgrades
              locationId={visit.property_id}
              canAdd={canEditFields || (location as any)?.assigned_agent_id === user?.id}
            />
          )}

          <div className="mx-3 mt-3 rounded-2xl border border-border bg-card p-4">
            <div className="flex justify-between items-center mb-3">
              <h3 className="font-semibold text-primary">Opportunities</h3>
              {canEditFields && (
                <Button size="sm" onClick={() => setChecklistDialog(true)}>
                  <Plus className="h-3.5 w-3.5 mr-1" /> Create
                </Button>
              )}
            </div>
            <div className="space-y-3">
              {templates.map((t: any) => (
                <div key={t.id} className="rounded-lg border border-border p-3">
                  <div className="flex items-center justify-between mb-2">
                    <p className="font-medium text-sm text-foreground">{t.name}</p>
                    {canEditFields && t.property_id === location?.id && (
                      <button
                        onClick={() => setDeleteOppId(t.id)}
                        aria-label="Delete opportunity"
                        className="min-h-11 min-w-11 -mr-2 flex items-center justify-center hover:bg-destructive/10 active:bg-destructive/20 rounded-lg transition-colors"
                      >
                        <Trash2 className="h-4 w-4 text-destructive" />
                      </button>
                    )}
                  </div>
                  <div className="space-y-2">
                    {(t.checklist_items || []).sort((a: any, b: any) => a.sort_order - b.sort_order).map((item: any) => (
                      <div key={item.id} className="flex items-start gap-2 text-xs text-muted-foreground">
                        <CheckCircle2 className="h-3 w-3 text-muted-foreground/50 mt-0.5 shrink-0" />
                        <div className="flex-1">
                          <span>{item.label}</span>
                          {item.photo_path && (
                            <div className="mt-1">
                              <StorageImage storedPath={item.photo_path} className="h-20 w-20 object-cover rounded border" alt="" />
                            </div>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
              {templates.length === 0 && <p className="text-sm text-muted-foreground text-center py-4">No opportunities</p>}
            </div>
          </div>

        </TabsContent>

        {/* ===== GUIDE TAB ===== */}
        {canEditFields && (
        <TabsContent value="guide" className="mt-0 p-0 pb-40 md:pb-0">
          <div className="mx-3 mt-3 mb-20 space-y-3">
            {/* Admin/Manager: Upload media */}
            {canEditFields && (
              <div className="rounded-xl border border-border bg-card p-4">
                <h3 className="font-semibold text-primary mb-3">Add Guide Media</h3>
                <div className="flex gap-2">
                  <input ref={guidePhotoRef} type="file" accept="image/*" className="hidden" onChange={(e) => handleGuideMediaUpload(e, "photo")} />
                  <input ref={guideVideoRef} type="file" accept="video/*" className="hidden" onChange={(e) => handleGuideMediaUpload(e, "video")} />
                  <input ref={guideAudioRef} type="file" accept="audio/*" className="hidden" onChange={(e) => handleGuideMediaUpload(e, "audio")} />
                  <Button variant="outline" size="sm" className="gap-1.5 flex-1" onClick={() => guidePhotoRef.current?.click()} disabled={guideMediaUploading}>
                    <Camera className="h-3.5 w-3.5" /> Photo
                  </Button>
                  <Button variant="outline" size="sm" className="gap-1.5 flex-1" onClick={() => guideVideoRef.current?.click()} disabled={guideMediaUploading}>
                    <Video className="h-3.5 w-3.5" /> Video
                  </Button>
                  <Button variant="outline" size="sm" className="gap-1.5 flex-1" onClick={() => guideAudioRef.current?.click()} disabled={guideMediaUploading}>
                    <Mic className="h-3.5 w-3.5" /> Audio
                  </Button>
                </div>
                {guideMediaUploading && (
                  <div className="flex items-center gap-2 mt-2 text-xs text-muted-foreground">
                    <Loader2 className="h-3 w-3 animate-spin" /> Uploading...
                  </div>
                )}
              </div>
            )}

            {/* Guide Media */}
            {guideMedia.map((m: any) => (
              <div key={m.id} className="rounded-xl border border-border bg-card overflow-hidden">
                <div className="relative w-full cursor-pointer" onClick={() => setGuideMediaPreview({ url: m.media_url, type: m.media_type })}>
                  {m.media_type === "video" ? (
                    <div className="w-full h-40 flex items-center justify-center bg-muted/80">
                      <Video className="h-10 w-10 text-muted-foreground" />
                      <span className="absolute bottom-2 left-2 text-[10px] text-muted-foreground bg-background/80 px-1.5 py-0.5 rounded">Tap to play</span>
                    </div>
                  ) : m.media_type === "audio" ? (
                    <div className="w-full h-24 flex flex-col items-center justify-center bg-muted/80 gap-1">
                      <Mic className="h-8 w-8 text-muted-foreground" />
                      <span className="text-[10px] text-muted-foreground">Tap to listen</span>
                    </div>
                  ) : (
                    <StorageImage storedPath={m.media_url} className="w-full h-48 object-cover" alt="" />
                  )}
                </div>
                <div className="p-3 flex items-center justify-between">
                  <p className="text-sm text-foreground">{m.caption || ""}</p>
                  {canEditFields && (
                    <button onClick={(e) => { e.stopPropagation(); deleteGuideMedia(m.id); }} className="text-destructive p-1">
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>
              </div>
            ))}

            {/* Guide Notes */}
            <div className="rounded-xl border border-border bg-card p-4">
              <div className="flex items-center justify-between mb-2">
                <h3 className="font-semibold text-primary flex items-center gap-2">
                  <BookOpen className="h-4 w-4" /> Guide Notes
                </h3>
                {canEditFields && !guideNotesEditing && (
                  <button onClick={() => setGuideNotesEditing(true)} className="text-sm text-primary font-medium flex items-center gap-1">
                    <Pencil className="h-3.5 w-3.5" /> Edit
                  </button>
                )}
              </div>
              <div className="border-t border-border pt-3">
                {guideNotesEditing ? (
                  <div className="space-y-2">
                    <Textarea value={guideNotes} onChange={(e) => setGuideNotes(e.target.value)} placeholder="Add guide notes for this pool..." rows={5} />
                    <div className="flex gap-2 justify-end">
                      <Button variant="ghost" size="sm" onClick={() => { setGuideNotesEditing(false); setGuideNotes(poolGuide?.content || ""); }}>Cancel</Button>
                      <Button size="sm" onClick={saveGuideNotes}>Save</Button>
                    </div>
                  </div>
                ) : (
                  <p className="text-sm text-foreground whitespace-pre-wrap">
                    {poolGuide?.content || <span className="text-muted-foreground">No notes yet{canEditFields ? " — tap Edit to add" : ""}</span>}
                  </p>
                )}
              </div>
            </div>

            {!guideMedia.length && !poolGuide?.content && !canEditFields && (
              <div className="py-16 text-center">
                <BookOpen className="h-8 w-8 text-muted-foreground mx-auto mb-2" />
                <p className="text-sm text-muted-foreground">No pool guide yet</p>
              </div>
            )}
          </div>
        </TabsContent>
        )}
      </Tabs>

      {/* Log Reading Dialog (hoisted outside Tabs so it works from any tab) */}
      <Dialog open={readingDialogOpen} onOpenChange={setReadingDialogOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Log Chemical Reading</DialogTitle>
            <DialogDescription>Enter the values you tested. Leave blank what you didn't measure.</DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-3">
            {[
              { key: "free_chlorine", label: "Free Cl (ppm)" },
              { key: "ph", label: "pH" },
              { key: "alkalinity", label: "Alkalinity (ppm)" },
              { key: "cya", label: "CYA (ppm)" },
              { key: "salt_level", label: "Salt (ppm)" },
              { key: "calcium_hardness", label: "Ca Hardness (ppm)" },
              { key: "water_temperature", label: "Temp (°F)" },
            ].map((f) => (
              <div key={f.key}>
                <Label className="text-xs">{f.label}</Label>
                <Input
                  type="number"
                  inputMode="decimal"
                  step="any"
                  value={(readingForm as any)[f.key]}
                  onChange={(e) => setReadingForm((p) => ({ ...p, [f.key]: e.target.value }))}
                />
              </div>
            ))}
          </div>
          <div>
            <Label className="text-xs">Notes</Label>
            <Textarea rows={2} value={readingForm.notes} onChange={(e) => setReadingForm((p) => ({ ...p, notes: e.target.value }))} placeholder="Chemicals added, observations..." />
          </div>
          <DialogFooter className="gap-2">
            <Button variant="ghost" onClick={() => setReadingDialogOpen(false)}>Cancel</Button>
            <Button onClick={saveReading} disabled={savingReading}>
              {savingReading ? <Loader2 className="h-4 w-4 animate-spin" /> : "Save Reading"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Equipment Add/Edit Dialog */}
      <Dialog open={equipDialog} onOpenChange={setEquipDialog}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{editEquip ? "Edit Equipment" : "Add Equipment"}</DialogTitle>
            <DialogDescription>Enter the equipment details below.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 max-h-[60vh] overflow-y-auto">
            <div><Label>Name *</Label><Input value={equipForm.name} onChange={(e) => setEquipForm((f) => ({ ...f, name: e.target.value }))} placeholder="e.g. Pool Pump" /></div>
            <div className="grid grid-cols-2 gap-2">
              <div><Label>Brand</Label><Input value={equipForm.brand} onChange={(e) => setEquipForm((f) => ({ ...f, brand: e.target.value }))} placeholder="Brand" /></div>
              <div><Label>Model</Label><Input value={equipForm.model} onChange={(e) => setEquipForm((f) => ({ ...f, model: e.target.value }))} placeholder="Model" /></div>
            </div>
            <div><Label>Serial Number</Label><Input value={equipForm.serial_number} onChange={(e) => setEquipForm((f) => ({ ...f, serial_number: e.target.value }))} placeholder="Serial #" /></div>
            <div><Label>Condition</Label><Input value={equipForm.condition} onChange={(e) => setEquipForm((f) => ({ ...f, condition: e.target.value }))} placeholder="e.g. Good, Fair, Replace" /></div>
            <div><Label>Notes</Label><Textarea value={equipForm.notes} onChange={(e) => setEquipForm((f) => ({ ...f, notes: e.target.value }))} placeholder="Notes" rows={2} /></div>
          </div>
          <DialogFooter className="gap-2">
            <Button variant="ghost" onClick={() => setEquipDialog(false)}>Cancel</Button>
            <Button onClick={saveEquipment}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Guide Media Lightbox */}
      <Dialog open={!!guideMediaPreview} onOpenChange={() => setGuideMediaPreview(null)}>
        <DialogContent className="max-w-[95vw] p-2">
          <DialogHeader className="sr-only"><DialogTitle>Media Preview</DialogTitle><DialogDescription>Full size media preview</DialogDescription></DialogHeader>
          {guideMediaPreview?.type === "video" ? (
            <video src={guideMediaPreview.url} className="w-full max-h-[80vh] rounded-md" controls autoPlay />
          ) : guideMediaPreview?.type === "audio" ? (
            <div className="flex items-center justify-center p-8"><audio src={guideMediaPreview.url} controls autoPlay className="w-full" /></div>
          ) : guideMediaPreview ? (
            <img src={guideMediaPreview.url} className="w-full max-h-[80vh] object-contain rounded-md" alt="" />
          ) : null}
        </DialogContent>
      </Dialog>

      {/* Skip Confirmation */}
      {/* Missed stop — reason required before working a past-due stop */}
      <AlertDialog open={missedReasonOpen} onOpenChange={(o) => { setMissedReasonOpen(o); if (!o) setMissedReason(""); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>This stop was missed</AlertDialogTitle>
            <AlertDialogDescription>
              It was scheduled for {visit?.scheduled_date ? new Date(`${String(visit.scheduled_date).slice(0, 10)}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "an earlier date"} and never completed. A reason is required before you can work it.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-1.5">
            <Label>Why was this stop missed? <span className="text-destructive">*</span></Label>
            <Textarea
              value={missedReason}
              onChange={(e) => setMissedReason(e.target.value)}
              rows={3}
              maxLength={500}
              placeholder="e.g. Ran out of daylight, truck broke down, storm…"
            />
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={missedReason.trim().length < 3 || missedSaving}
              onClick={async (e) => {
                const reason = missedReason.trim();
                if (reason.length < 3) { e.preventDefault(); toast({ title: "Please enter a reason", variant: "destructive" }); return; }
                setMissedSaving(true);
                const { error } = await supabase.from("visits").update({ missed_reason: reason }).eq("id", id!);
                setMissedSaving(false);
                if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }
                setVisit((v: any) => ({ ...v, missed_reason: reason }));
                setMissedReason("");
                setMissedReasonOpen(false);
                logActivity({ action: "missed_reason", entityType: "visit", entityId: id!, entityLabel: visit?.locations?.name || "Visit", metadata: { reason } });
                verifyProximityAndAct("check_in");
              }}
            >Save & Check In</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={skipConfirmOpen} onOpenChange={(o) => { setSkipConfirmOpen(o); if (!o) setSkipReason(""); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Skip this stop?</AlertDialogTitle>
            <AlertDialogDescription>A reason is required so management knows why this stop was skipped.</AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-1.5">
            <Label>Reason for skipping <span className="text-destructive">*</span></Label>
            <Textarea
              value={skipReason}
              onChange={(e) => setSkipReason(e.target.value)}
              rows={3}
              maxLength={500}
              placeholder="e.g. Gate locked, dog in yard, customer requested skip…"
            />
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={skipReason.trim().length < 3 || skipSaving}
              onClick={async (e) => {
                const reason = skipReason.trim();
                if (reason.length < 3) { e.preventDefault(); toast({ title: "Please enter a reason", variant: "destructive" }); return; }
                setSkipSaving(true);
                const { error } = await supabase.from("visits").update({ status: "skipped", skip_reason: reason }).eq("id", id!);
                setSkipSaving(false);
                if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }
                setVisit((v: any) => ({ ...v, status: "skipped", skip_reason: reason }));
                setSkipReason("");
                toast({ title: "Stop skipped" });
                logActivity({ action: "skipped", entityType: "visit", entityId: id!, entityLabel: visit?.locations?.name || "Visit", metadata: { reason } });
              }}
            >Skip</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* No-photo completion confirmation */}
      <AlertDialog open={noPhotoOpen} onOpenChange={setNoPhotoOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>No photos on this stop</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure there are no photos for this stop? Every stop should have at least one photo. If you continue, this stop will be flagged as photo-less for your manager.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Add a photo</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => { setNoPhotoOpen(false); verifyProximityAndAct("check_out", { confirmedNoPhoto: true }); }}
            >
              Yes, complete without photos
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Reopen (uncomplete) Confirmation */}
      <AlertDialog open={reopenOpen} onOpenChange={setReopenOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Reopen this stop?</AlertDialogTitle>
            <AlertDialogDescription>
              This clears the finish time and puts the stop back in progress so it can be completed again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={reopenVisit}>Reopen stop</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Create Opportunity Dialog */}
      <Dialog open={checklistDialog} onOpenChange={setChecklistDialog}>
        <DialogContent>
          <DialogHeader><DialogTitle>Create Opportunity</DialogTitle><DialogDescription>Add a recommendation with optional notes and photos</DialogDescription></DialogHeader>
          <div className="space-y-3 py-2">
            <div>
              <Label>Recommendation <span className="text-destructive">*</span></Label>
              <Input value={checklistForm.name} onChange={(e) => setChecklistForm(f => ({ ...f, name: e.target.value }))} placeholder="e.g. Replace pool pump" />
            </div>
            {checklistForm.items.map((item, idx) => (
              <div key={idx} className="flex items-start gap-2">
                <div className="flex-1 space-y-2">
                  <Textarea
                    value={item.label}
                    onChange={(e) => {
                      const items = [...checklistForm.items];
                      items[idx] = { ...items[idx], label: e.target.value };
                      setChecklistForm(f => ({ ...f, items }));
                    }}
                    placeholder={`Additional note ${idx + 1}`}
                    rows={2}
                  />
                  {item.photo_path && (
                    <div className="relative inline-block">
                      <StorageImage storedPath={item.photo_path} className="h-20 w-20 object-cover rounded border" alt="" />
                      <button
                        type="button"
                        onClick={() => {
                          const items = [...checklistForm.items];
                          items[idx] = { ...items[idx], photo_path: null };
                          setChecklistForm(f => ({ ...f, items }));
                        }}
                        className="absolute -top-1 -right-1 bg-destructive text-destructive-foreground rounded-full p-0.5"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  )}
                </div>
                {Capacitor.isNativePlatform() ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button type="button" title="Add photo" className="p-2 rounded border hover:bg-accent">
                        <Camera className="h-4 w-4 text-muted-foreground" />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onClick={async () => {
                        const path = await takePhoto(companyId!, "camera");
                        if (!path) return;
                        const items = [...checklistForm.items];
                        items[idx] = { ...items[idx], photo_path: path, requires_photo: true };
                        setChecklistForm(f => ({ ...f, items }));
                      }}>
                        <Camera className="h-4 w-4 mr-2" /> Take photo
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={async () => {
                        const path = await takePhoto(companyId!, "library");
                        if (!path) return;
                        const items = [...checklistForm.items];
                        items[idx] = { ...items[idx], photo_path: path, requires_photo: true };
                        setChecklistForm(f => ({ ...f, items }));
                      }}>
                        <Paperclip className="h-4 w-4 mr-2" /> Attach file
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : (
                  <button
                    type="button"
                    title="Attach file"
                    className="p-2 rounded border hover:bg-accent"
                    onClick={async () => {
                      const path = await takePhoto(companyId!, "library");
                      if (!path) return;
                      const items = [...checklistForm.items];
                      items[idx] = { ...items[idx], photo_path: path, requires_photo: true };
                      setChecklistForm(f => ({ ...f, items }));
                    }}
                  >
                    <Paperclip className="h-4 w-4 text-muted-foreground" />
                  </button>
                )}
                {checklistForm.items.length > 1 && (
                  <button type="button" className="p-2" onClick={() => setChecklistForm(f => ({ ...f, items: f.items.filter((_, i) => i !== idx) }))}>
                    <X className="h-3.5 w-3.5 text-destructive" />
                  </button>
                )}
              </div>
            ))}
            <Button size="sm" variant="outline" onClick={() => setChecklistForm(f => ({ ...f, items: [...f.items, { label: "", requires_photo: false, photo_path: null }] }))}>
              <Plus className="h-3 w-3 mr-1" /> Add Note
            </Button>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setChecklistDialog(false)}>Cancel</Button>
            <Button onClick={saveChecklist}>Create</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Opportunity Dialog */}
      <Dialog open={!!deleteOppId} onOpenChange={() => setDeleteOppId(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Delete opportunity?</DialogTitle><DialogDescription>This action cannot be undone.</DialogDescription></DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteOppId(null)}>Cancel</Button>
            <Button variant="destructive" onClick={deleteOpportunity}>Delete</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ===== MOBILE STICKY BOTTOM ACTION BAR (md:hidden) ===== */}
      <div className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-card/95 backdrop-blur-lg border-t border-border px-4 pt-3" style={{ paddingBottom: 'max(env(safe-area-inset-bottom), 0.75rem)' }}>
        {visit.status === "completed" ? (
          <div className="py-2 space-y-2">
            <div className="flex items-center justify-center gap-2">
              <CheckCircle2 className="h-5 w-5 text-[hsl(var(--success))]" />
              <span className="font-semibold text-[hsl(var(--success))]">Visit Completed</span>
            </div>
            {canReopen && (
              <button
                onClick={() => setReopenOpen(true)}
                className="w-full flex items-center justify-center gap-2 rounded-2xl border border-border bg-transparent py-3 text-sm font-semibold text-foreground min-h-[44px] active:bg-muted transition-colors"
              >
                Uncomplete Stop
              </button>
            )}
          </div>
        ) : visit.status === "skipped" ? (
          <button
            onClick={async () => {
              const { error } = await supabase.from("visits").update({ status: "scheduled", skip_reason: null }).eq("id", id!);
              if (error) { toast({ title: "Error", variant: "destructive" }); return; }
              setVisit((v: any) => ({ ...v, status: "scheduled", skip_reason: null }));
              toast({ title: "Stop restored" });
            }}
            className="w-full flex items-center justify-center gap-2 rounded-2xl border border-border bg-muted py-3 text-sm font-semibold text-foreground"
          >
            Undo Skip
          </button>
        ) : (
          <>
            {/* Secondary actions */}
            <div className="flex gap-2 mb-2">
              <button
                onClick={() => setSkipConfirmOpen(true)}
                className="flex-1 flex items-center justify-center gap-1.5 rounded-2xl border border-border bg-transparent py-3 text-sm font-semibold text-foreground min-h-[44px] active:bg-muted transition-colors"
              >
                Skip Stop
              </button>
              {notes.trim() || photoFiles.length > 0 ? (
                <button
                  onClick={() => saveNotesOnly()}
                  disabled={submitting}
                  className="flex-1 flex items-center justify-center gap-1.5 rounded-2xl border border-primary/50 bg-transparent py-3 text-sm font-semibold text-primary min-h-[44px] active:bg-primary/5 transition-colors disabled:opacity-50"
                >
                  {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                  Save Notes
                </button>
              ) : null}
            </div>
            {/* Primary action */}
            {!visit.started_at ? (
              <button
                onClick={requestCheckIn}
                disabled={gpsChecking}
                className="w-full flex items-center justify-center gap-2 rounded-2xl bg-[hsl(var(--success))] py-3.5 text-sm font-bold text-white min-h-[48px] disabled:opacity-50 active:opacity-80 transition-opacity shadow-sm"
              >
                {gpsChecking ? <Loader2 className="h-4 w-4 animate-spin" /> : <LogIn className="h-4 w-4" />}
                {gpsChecking ? "Checking in…" : "Check In"}
              </button>
            ) : (
              <button
                onClick={() => verifyProximityAndAct("check_out")}
                disabled={gpsChecking}
                className="w-full flex items-center justify-center gap-2 rounded-2xl pool-gradient py-3.5 text-sm font-bold text-primary-foreground min-h-[48px] disabled:opacity-50 active:opacity-80 transition-opacity shadow-sm"
              >
                {gpsChecking ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                {gpsChecking ? "Saving…" : "Complete Visit"}
              </button>
            )}
          </>
        )}
      </div>
      <Dialog open={stopInfoOpen && canViewStaffTools} onOpenChange={setStopInfoOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Stop details</DialogTitle>
            <DialogDescription>Record history for this stop.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-sm">
            <div className="flex justify-between gap-3">
              <span className="text-muted-foreground">Date created</span>
              <span className="font-medium text-right">
                {visit?.created_at ? new Date(visit.created_at).toLocaleString() : "—"}
              </span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-muted-foreground">Created by</span>
              <span className="font-medium text-right">
                {visit?.created_by
                  ? techNames[visit.created_by] || "Unknown user"
                  : visit?.route_assignment_id
                    ? "Route scheduler (auto)"
                    : "System"}
              </span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-muted-foreground">Last modified</span>
              <span className="font-medium text-right">
                {visit?.updated_at ? new Date(visit.updated_at).toLocaleString() : "—"}
              </span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-muted-foreground">Modified by</span>
              <span className="font-medium text-right">
                {visit?.updated_by
                  ? techNames[visit.updated_by] || "Unknown user"
                  : visit?.created_by
                    ? techNames[visit.created_by] || "Unknown user"
                    : "Route scheduler (auto)"}
              </span>
            </div>
            <RecordProvenance record={visit as any} variant="panel" createdLabel="Stop added" />
            <div className="pt-2 border-t">
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">
                Assignment history
              </p>
              <div className="rounded-lg bg-muted/50 p-2 mb-2">
                <p className="text-[11px] leading-snug">
                  <span className="font-medium">
                    {visit?.agent_id ? techNames[visit.agent_id] || "Unknown tech" : "Unassigned"}
                  </span>{" "}
                  has had this stop since{" "}
                  <span className="font-medium">
                    {routeAssignment?.created_at
                      ? new Date(routeAssignment.created_at).toLocaleString()
                      : visit?.created_at
                        ? new Date(visit.created_at).toLocaleString()
                        : "—"}
                  </span>
                  .
                </p>
                <p className="text-[11px] text-muted-foreground leading-snug mt-1">
                  {/* `route_assignments` records no author, so the sentence
                      names the scheduler rather than a user. */}
                  {routeAssignment
                    ? `Came from the recurring ${DAY_NAMES[routeAssignment.day_of_week] ?? ""} route (route scheduler), which generated this stop on ${
                        visit?.created_at ? new Date(visit.created_at).toLocaleString() : "—"
                      }.`
                    : "Created as a one-off stop, not from a recurring route."}
                </p>
              </div>
              {assignmentHistory.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  Never reassigned or rescheduled — the tech and the date ({visit?.scheduled_date ?? "—"})
                  have not changed since the stop was created. Any later edit to the tech or date would
                  be listed here with who made it and when.
                </p>
              ) : (
                <ul className="space-y-1.5">
                  {assignmentHistory.map((h, i) => (
                    <li key={i} className="text-[11px] leading-snug">
                      <span className="font-medium">{h.tech}</span> · {h.date}
                      <span className="text-muted-foreground">
                        {" "}— {h.verb} {new Date(h.at).toLocaleString()} by {h.by}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="pt-2 border-t">
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">
                What changed
              </p>
              {stopChanges.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  No field-level changes recorded for this stop. Detailed change tracking
                  (field, old value, new value and who made it) records every edit from
                  Aug 7, 2026 onward — edits made before then only appear in the activity log.
                </p>
              ) : (
                <div className="space-y-3 max-h-64 overflow-y-auto pr-1">
                  {stopChanges.map((entry: any) => {
                    const changes = Array.isArray(entry?.metadata?.changes) ? entry.metadata.changes : [];
                    const who = entry.user_id ? techNames[entry.user_id] || "Unknown user" : "System";
                    return (
                      <div key={entry.id} className="rounded-lg bg-muted/50 p-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-medium capitalize">{entry.action}</span>
                          <span className="text-[11px] text-muted-foreground">
                            {new Date(entry.created_at).toLocaleString()}
                          </span>
                        </div>
                        <p className="text-[11px] text-muted-foreground">by {who}</p>
                        {changes.length > 0 && (
                          <ul className="mt-1.5 space-y-1">
                            {changes.map((c: any, i: number) => (
                              <li key={i} className="text-[11px] leading-snug">
                                <span className="font-medium">{fieldLabel(c.field)}</span>:{" "}
                                <span className="text-muted-foreground line-through">{fmtVal(c.from, c.field, techNames)}</span>{" "}
                                <span aria-hidden>→</span>{" "}
                                <span className="font-medium">{fmtVal(c.to, c.field, techNames)}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setStopInfoOpen(false)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <PhotoLightbox
        photos={lightboxPhotos ?? undefined}
        index={lightboxPhotos && lightboxPhoto ? Math.max(0, lightboxPhotos.findIndex((p) => p.id === lightboxPhoto.id)) : 0}
        onIndexChange={(i) => { if (lightboxPhotos) setLightboxPhoto(lightboxPhotos[i] ?? null); }}
        photo={lightboxPhoto}
        onClose={() => { setLightboxPhoto(null); setLightboxPhotos(null); }}
        location={location ? { id: location.id, name: location.name, address: location.address ?? null } : undefined}
        uploaderName={""}
        uploaderInitials={""}
        onChanged={() => {
          invalidatePhotos();
        }}
      />
    </div>
  );
}
