import { useState, useRef, useEffect, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { logActivity } from "@/lib/activity-log";
import { StorageImage } from "@/components/StorageImage";
import { PhotoLightbox, type LightboxPhoto } from "@/components/PhotoLightbox";
import { useIsMobile } from "@/hooks/use-mobile";
import { useParams, useNavigate } from "react-router-dom";
import { fetchVisit, completeVisit, saveVisitProgress, fetchLocationVisits, getNavigationUrl, VISIT_TYPE_LABELS } from "@/lib/pool-data";
import { isNearLocation, PROXIMITY_RADIUS_METERS } from "@/lib/geo-utils";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { usePermissions } from "@/hooks/usePermissions";
import { useToast } from "@/hooks/use-toast";
import { Navigation, Camera, Send, MapPin, Clock, CheckCircle2, MessageCircle, LogIn, LogOut, Loader2, AlertTriangle, ImagePlus, X, BookOpen, Video, Mic, Plus, Wrench, ScanSearch, Pencil, Trash2, Paperclip, Sparkles, Key, FileText } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { takePhoto } from "@/lib/camera";
import { uploadLocationPhoto } from "@/lib/upload-location-photo";
import { captureGeotag } from "@/lib/image-compress";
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

export default function VisitDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { user } = useAuth();
  const { toast } = useToast();
  const { canEditFields } = usePermissions();
  const fileRef = useRef<HTMLInputElement>(null);
  const queryClient = useQueryClient();

  const [visit, setVisit] = useState<any>(null);
  const [photoFiles, setPhotoFiles] = useState<File[]>([]);
  const [photoPreviews, setPhotoPreviews] = useState<string[]>([]);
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
      const { data } = await supabase
        .from("location_photos")
        .select("*")
        .eq("property_id", visit.property_id)
        .order("created_at", { ascending: false });
      return data || [];
    },
    enabled: !!visit?.property_id,
    staleTime: 30 * 1000,
  });
  const photos = photosData;
  const beforePhotos = useMemo(
    () => photosData.filter((p: any) => p.visit_id === visit?.id && p.category === "before"),
    [photosData, visit?.id]
  );
  const afterPhotos = useMemo(
    () => photosData.filter((p: any) => p.visit_id === visit?.id && p.category === "after"),
    [photosData, visit?.id]
  );
  const invalidatePhotos = () => queryClient.invalidateQueries({ queryKey: ["visit-location-photos", visit?.property_id] });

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
  const [equipForm, setEquipForm] = useState({ name: "", brand: "", model: "", serial_number: "", condition: "", notes: "", install_date: "" });
  const [scanning, setScanning] = useState(false);
  const equipScanRef = useRef<HTMLInputElement>(null);

  // Opportunities (checklist templates) state
  const [templates, setTemplates] = useState<any[]>([]);
  const [checklistDialog, setChecklistDialog] = useState(false);
  const [checklistForm, setChecklistForm] = useState<{ name: string; items: { label: string; requires_photo: boolean; photo_path?: string | null }[] }>({ name: "", items: [{ label: "", requires_photo: false, photo_path: null }] });
  const [deleteOppId, setDeleteOppId] = useState<string | null>(null);

  // AI photo QA
  const [qaResult, setQaResult] = useState<any>(null);
  const [qaRunning, setQaRunning] = useState(false);
  const [gpsProximity, setGpsProximity] = useState<{ distance: number; near: boolean } | null>(null);

  async function reloadQa(visitId: string) {
    const { data } = await supabase
      .from("visit_qa_results")
      .select("*")
      .eq("visit_id", visitId)
      .maybeSingle();
    setQaResult(data || null);
  }

  async function runQa(visitId: string) {
    setQaRunning(true);
    try {
      await supabase.functions.invoke("analyze-visit-photos", { body: { visit_id: visitId } });
      await reloadQa(visitId);
    } catch (e: any) {
      toast({ title: "AI review failed", description: e?.message || "Try again later", variant: "destructive" });
    } finally {
      setQaRunning(false);
    }
  }

  useEffect(() => {
    if (id) {
      fetchVisit(id).then((v) => {
        setVisit(v);
        setLoading(false);
        if (v?.property_id) {
          reloadQa(v.id);
          supabase.from("chemical_readings").select("*").eq("property_id", v.property_id).order("reading_date", { ascending: false }).limit(10).then(({ data }) => setReadings(data || []));
          supabase.from("equipment").select("*").eq("property_id", v.property_id).order("created_at").then(({ data }) => setEquipmentList(data || []));
          supabase.from("checklist_templates").select("*, checklist_items(*)").or(`property_id.eq.${v.property_id},is_global.eq.true`).order("created_at").then(({ data }) => setTemplates(data || []));
          supabase.from("pool_guides").select("*").eq("property_id", v.property_id).order("updated_at", { ascending: false }).limit(1).then(async ({ data }) => {
            const guide = data?.[0] || null;
            setPoolGuide(guide);
            setGuideNotes(guide?.content || "");
            if (guide) {
              const { data: mediaData } = await supabase.from("guide_media").select("*").eq("guide_id", guide.id).order("created_at", { ascending: false });
              setGuideMedia(mediaData || []);
            }
          });
        }
      });
    }
  }, [id]);

  useEffect(() => {
    if (!visit?.locations?.lat || !visit?.locations?.lng) return;
    isNearLocation(visit.locations.lat, visit.locations.lng)
      .then(setGpsProximity)
      .catch(() => {});
  }, [visit?.locations?.lat, visit?.locations?.lng]);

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
  }

  function removePhoto(index: number) {
    setPhotoFiles((prev) => prev.filter((_, i) => i !== index));
    setPhotoPreviews((prev) => prev.filter((_, i) => i !== index));
  }

  async function uploadPhotos() {
    if (!photoFiles.length || !visit?.property_id) return;
    setUploading(true);
    const geoPromise = captureGeotag();
    let uploaded = 0;
    let lastErr: string | null = null;
    for (const file of photoFiles) {
      try {
        const r = await uploadLocationPhoto(file, {
          locationId: visit.property_id,
          uploadedBy: user?.id || null,
          category: "general",
        }, geoPromise);
        if (r) uploaded++;
      } catch (e: any) {
        lastErr = e?.message || "Upload failed";
      }
    }
    invalidatePhotos();
    setUploading(false);
    if (lastErr && uploaded === 0) {
      // Keep the files in the picker so the tech can retry once they have signal.
      toast({ title: "Upload failed", description: lastErr, variant: "destructive" });
    } else {
      setPhotoFiles([]);
      setPhotoPreviews([]);
      const geo = await geoPromise;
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
    setBaUploading(true);
    let r: Awaited<ReturnType<typeof uploadLocationPhoto>> | null = null;
    try {
      r = await uploadLocationPhoto(baFile, {
        locationId: visit.property_id,
        uploadedBy: user?.id || null,
        category: baType,
        visitId: visit.id,
        caption: `${baType === "before" ? "Before" : "After"} - ${new Date().toLocaleDateString()}`,
      });
    } catch (e: any) {
      toast({ title: "Upload failed", description: e?.message, variant: "destructive" });
      setBaUploading(false);
      return;
    }
    if (!r) { toast({ title: "Upload failed", variant: "destructive" }); setBaUploading(false); return; }
    invalidatePhotos();
    setBaFile(null); setBaPreview(null); setBaUploading(false); setBaDialogOpen(false);
    toast({
      title: `${baType === "before" ? "Before" : "After"} photo uploaded`,
      description: r.lat != null && r.lng != null
        ? `GPS: ${r.lat.toFixed(5)}, ${r.lng.toFixed(5)}`
        : "No GPS — enable Location permission so downloaded photos carry coordinates.",
    });
  }

  async function saveReading() {
    if (!visit?.property_id) return;
    const numFields = ["free_chlorine", "ph", "alkalinity", "cya", "salt_level", "calcium_hardness", "water_temperature"] as const;
    const payload: any = { property_id: visit.property_id, visit_id: visit.id, recorded_by: user?.id || null };
    let anyValue = false;
    for (const f of numFields) {
      const raw = (readingForm as any)[f];
      if (raw !== "" && raw != null && !isNaN(Number(raw))) { payload[f] = Number(raw); anyValue = true; }
    }
    if (readingForm.notes.trim()) { payload.notes = readingForm.notes.trim(); anyValue = true; }
    if (!anyValue) { toast({ title: "Enter at least one value", variant: "destructive" }); return; }
    setSavingReading(true);
    const { error } = await supabase.from("chemical_readings").insert(payload);
    setSavingReading(false);
    if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }
    const { data } = await supabase.from("chemical_readings").select("*").eq("property_id", visit.property_id).order("reading_date", { ascending: false }).limit(10);
    setReadings(data || []);
    setReadingDialogOpen(false);
    toast({ title: "Reading logged" });
  }

  async function verifyProximityAndAct(action: "check_in" | "check_out") {
    const location = visit?.locations;
    if (!location?.lat || !location?.lng) {
      // No coords saved on the location yet — try to capture them from the
      // technician's phone (they're standing at the pool). Stamps the location
      // so every future visit gets GPS-verified.
      setGpsChecking(true);
      try {
        const { getCurrentPosition } = await import("@/lib/geo-utils");
        const pos = await getCurrentPosition();
        if (visit?.property_id) {
          await supabase
            .from("locations")
            .update({ lat: pos.lat, lng: pos.lng })
            .eq("id", visit.property_id);
          setVisit((v: any) => ({
            ...v,
            locations: { ...(v?.locations || {}), lat: pos.lat, lng: pos.lng },
          }));
        }
        // Don't claim success if the write failed — performAction has already
        // explained why and kept the tech's notes/photos for a retry.
        if (!(await performAction(action, true))) return;
        toast({
          title: action === "check_in" ? "Checked in ✓" : "Visit completed ✓",
          description: "GPS coordinates saved to this pool — future visits will auto-verify.",
        });
      } catch (err: any) {
        toast({
          title: "No GPS available",
          description: "Couldn't read your phone's location. Check-in saved without GPS verification.",
          variant: "default",
        });
        await performAction(action, null);
      } finally {
        setGpsChecking(false);
      }
      return;
    }
    setGpsChecking(true);
    try {
      const result = await isNearLocation(location.lat, location.lng);
      const verified = result.near;
      const distStr = result.distance < 1000 ? `${Math.round(result.distance)}m` : `${(result.distance / 1000).toFixed(1)}km`;
      if (!(await performAction(action, verified))) return;
      const label = action === "check_in" ? "Check-in" : "Visit";
      if (verified) {
        toast({ title: action === "check_in" ? "Checked in ✓" : "Visit completed ✓", description: `GPS verified — ${distStr} from location.` });
      } else {
        toast({ title: action === "check_in" ? "Checked in ✗" : "Visit completed ✗", description: `You are ${distStr} away (outside ${PROXIMITY_RADIUS_METERS}m). ${label} saved but not GPS-verified.`, variant: "default" });
      }
    } catch (err: any) {
      toast({ title: "GPS unavailable", description: "Could not verify location. Check-in saved without GPS verification.", variant: "default" });
      await performAction(action, null);
    } finally {
      setGpsChecking(false);
    }
  }

  async function performAction(action: "check_in" | "check_out", gpsVerified?: boolean | null): Promise<boolean> {
    const now = new Date().toISOString();
    if (action === "check_in") {
      const updatePayload: any = { started_at: now, status: "in_progress" as const };
      if (gpsVerified !== undefined) updatePayload.gps_verified = gpsVerified;
      const { error } = await supabase.from("visits").update(updatePayload).eq("id", id!);
      if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return false; }
      setVisit((v: any) => ({ ...v, started_at: now, status: "in_progress", gps_verified: gpsVerified ?? null }));
      logActivity({ action: "started", entityType: "visit", entityId: id!, entityLabel: visit?.locations?.name || "Visit" });
      return true;
    }
    return submitCompletion();
  }

  /**
   * The one path that marks a visit completed. It writes the notes the tech just
   * typed and every photo they picked, and on failure keeps both in state so the
   * work survives a dropped connection and can be retried.
   */
  async function submitCompletion(): Promise<boolean> {
    let result: Awaited<ReturnType<typeof completeVisit>>;
    try {
      result = await completeVisit({
        visitId: id!,
        propertyId: visit?.property_id,
        uploadedBy: user?.id || null,
        photoFiles,
        notes,
      });
    } catch (e: any) {
      toast({
        title: "Couldn't complete visit",
        description: `${e?.message || "Save failed."} Your notes and photos are still here — try again when you have signal.`,
        variant: "destructive",
      });
      return false;
    }
    if (result.photoUrls.length) {
      setPhotoFiles([]);
      setPhotoPreviews([]);
      invalidatePhotos();
    }
    setVisit((v: any) => ({
      ...v,
      status: "completed",
      completed_at: result.visit?.completed_at ?? new Date().toISOString(),
      notes: result.visit?.notes ?? v?.notes,
    }));
    logActivity({ action: "completed", entityType: "visit", entityId: id!, entityLabel: visit?.locations?.name || "Visit" });
    // Best-effort: create a draft customer report (only for opted-in pools)
    try {
      supabase.functions
        .invoke("create-visit-report-draft", { body: { visit_id: id } })
        .then(() => {});
    } catch (_) { /* non-fatal */ }
    // Fire-and-forget: AI photo QA review
    runQa(id!);
    return true;
  }

  // "Save Notes" — persists work in progress only. It must never complete the visit.
  async function handleSaveNotes() {
    if (!photoFiles.length && !notes.trim()) return;
    setSubmitting(true);
    try {
      const result = await saveVisitProgress({
        visitId: id!,
        propertyId: visit?.property_id,
        uploadedBy: user?.id || null,
        photoFiles,
        notes,
      });
      const saved = result.photoUrls.length;
      // Only clear the picker once the files are actually on the server.
      if (saved) {
        setPhotoFiles([]);
        setPhotoPreviews([]);
        invalidatePhotos();
      }
      if (result.visit) setVisit((v: any) => ({ ...v, notes: result.visit.notes }));
      toast({
        title: "Saved",
        description: saved ? `Notes and ${saved} photo${saved !== 1 ? "s" : ""} saved.` : "Notes saved.",
      });
    } catch (e: any) {
      toast({
        title: "Couldn't save",
        description: `${e?.message || "Save failed."} Your notes and photos are still here — try again when you have signal.`,
        variant: "destructive",
      });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSubmit() {
    if (!photoFiles.length && !notes.trim()) return;
    setSubmitting(true);
    const ok = await submitCompletion();
    setSubmitting(false);
    if (ok) setSubmitted(true);
  }

  // --- Guide media upload ---
  const handleGuideMediaUpload = async (e: React.ChangeEvent<HTMLInputElement>, mediaType: string) => {
    const file = e.target.files?.[0];
    if (!file || !visit?.property_id) return;
    let guideId = poolGuide?.id;
    if (!guideId) {
      const { data, error } = await supabase.from("pool_guides").insert({
        property_id: visit.property_id, content: guideNotes.trim() || "", created_by: user?.id!,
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
    const path = `${visit.property_id}/${Date.now()}.${ext}`;
    const { error: upErr } = await supabase.storage.from("guide-media").upload(path, blob, { contentType: blob.type || file.type });
    if (upErr) { toast({ title: "Upload failed", description: upErr.message, variant: "destructive" }); setGuideMediaUploading(false); return; }
    const storedPath = `guide-media/${path}`;
    await supabase.from("guide_media").insert({
      guide_id: guideId, property_id: visit.property_id, media_url: storedPath, media_type: mediaType, uploaded_by: user?.id,
    });
    const { data: mediaData } = await supabase.from("guide_media").select("*").eq("guide_id", guideId).order("created_at", { ascending: false });
    setGuideMedia(mediaData || []);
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
      const res = await supabase.from("pool_guides").insert({ ...payload, property_id: visit.property_id, created_by: user?.id! }).select().single();
      error = res.error;
      if (res.data) setPoolGuide(res.data);
    }
    if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }
    toast({ title: "Notes saved" });
    setGuideNotesEditing(false);
  };

  const deleteGuideMedia = async (mediaId: string) => {
    const target = guideMedia.find((m: any) => m.id === mediaId);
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
      setEquipForm({ name: eq.name, brand: eq.brand || "", model: eq.model || "", serial_number: eq.serial_number || "", condition: eq.condition || "", notes: eq.notes || "", install_date: eq.install_date || "" });
    } else {
      setEditEquip(null);
      setEquipForm({ name: "", brand: "", model: "", serial_number: "", condition: "", notes: "", install_date: "" });
    }
    setEquipDialog(true);
  };

  // --- Opportunities (checklist templates) ---
  const reloadTemplates = async () => {
    if (!visit?.property_id) return;
    const { data } = await supabase
      .from("checklist_templates")
      .select("*, checklist_items(*)")
      .or(`property_id.eq.${visit.property_id},is_global.eq.true`)
      .order("created_at");
    setTemplates(data || []);
  };

  const saveChecklist = async () => {
    if (!checklistForm.name.trim()) { toast({ title: "Recommendation required", variant: "destructive" }); return; }
    const validItems = checklistForm.items.filter(i => i.label.trim() || i.photo_path);
    if (!validItems.length) { toast({ title: "Add at least one note", variant: "destructive" }); return; }
    const { data: tmpl, error } = await supabase.from("checklist_templates").insert({
      name: checklistForm.name.trim(), property_id: visit!.property_id, created_by: user?.id,
    } as any).select().single();
    if (error || !tmpl) { toast({ title: "Error", variant: "destructive" }); return; }
    await supabase.from("checklist_items").insert(validItems.map((item, i) => ({
      template_id: tmpl.id, label: item.label.trim(), requires_photo: item.requires_photo, photo_path: item.photo_path || null, sort_order: i,
    })) as any);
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
      notes: equipForm.notes.trim() || null, install_date: equipForm.install_date || null,
    };
    const { error } = editEquip
      ? await supabase.from("equipment").update(payload).eq("id", editEquip.id)
      : await supabase.from("equipment").insert(payload);
    if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }
    toast({ title: editEquip ? "Equipment updated" : "Equipment added" });
    setEquipDialog(false);
    const { data } = await supabase.from("equipment").select("*").eq("property_id", visit.property_id).order("created_at");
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
        });
        if (!insertError) created++;
      }
      toast({ title: `${created} equipment item${created !== 1 ? "s" : ""} added`, description: data.equipment.map((eq: any) => eq.name).join(", ") });
      const { data: eqData } = await supabase.from("equipment").select("*").eq("property_id", visit.property_id).order("created_at");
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
                href={getNavigationUrl([location?.address, location?.city, location?.state, location?.zip].filter(Boolean).join(", "))}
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
                  const { error } = await supabase.from("visits").update({ status: "scheduled" }).eq("id", id!);
                  if (error) { toast({ title: "Error", variant: "destructive" }); return; }
                  setVisit((v: any) => ({ ...v, status: "scheduled" }));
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
          </div>
        </div>

        {/* GPS proximity + service info row */}
        <div className="flex items-center gap-2 flex-wrap">
          {gpsProximity !== null ? (
            <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-semibold border ${gpsProximity.near ? "bg-[hsl(var(--success))]/10 text-[hsl(var(--success))] border-[hsl(var(--success))]/20" : "bg-amber-50 text-amber-700 border-amber-200"}`}>
              <MapPin className="h-3 w-3" />
              {gpsProximity.distance < 1000
                ? `${Math.round(gpsProximity.distance)}m away`
                : `${(gpsProximity.distance / 1000).toFixed(1)}km away`}
              {gpsProximity.near ? " · In range" : " · Out of range"}
            </span>
          ) : location?.lat ? (
            <span className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-medium bg-muted text-muted-foreground border border-border">
              <MapPin className="h-3 w-3 animate-pulse" /> Locating…
            </span>
          ) : null}
          {location?.gate_code && (
            <span className="inline-flex items-center gap-1 rounded-full px-3 py-1 text-[11px] font-medium bg-amber-50 text-amber-700 border border-amber-200">
              🔑 {location.gate_code}
            </span>
          )}
        </div>
      </div>

      <Tabs defaultValue="info" className="bg-card">
        <TabsList className="w-full grid grid-cols-3 bg-card border-b border-border rounded-none h-auto p-0">
          <TabsTrigger value="info" className="rounded-none border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:bg-transparent py-3 text-sm font-medium">Info</TabsTrigger>
          <TabsTrigger value="pool" className="rounded-none border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:bg-transparent py-3 text-sm font-medium">Pool</TabsTrigger>
          <TabsTrigger value="guide" className="rounded-none border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:bg-transparent py-3 text-sm font-medium">Guide</TabsTrigger>
        </TabsList>

        {/* ===== INFO TAB ===== */}
        <TabsContent value="info" className="mt-0 p-0 pb-40 md:pb-0">
          {customer && (
            <div className="mx-3 mt-3 rounded-2xl border border-border bg-card p-4">
              <h3 className="font-semibold text-primary mb-3">Customer</h3>
              <div className="border-t border-border pt-3">
                <button onClick={() => navigate(`/customer/${customer.id}`)} className="text-sm font-medium text-primary underline underline-offset-2">{customer.name}</button>
              </div>
            </div>
          )}

          <div className="mx-3 mt-3 rounded-2xl border border-border bg-card p-4">
            <h3 className="font-semibold text-primary mb-3">Location Info</h3>
            <div className="border-t border-border pt-3 space-y-2">
              <div>
                <p className="text-xs font-medium text-primary">address</p>
                <div className="flex items-start justify-between gap-2">
                  <button onClick={() => navigate(`/location/${location?.id}`)} className="text-left text-sm text-primary underline underline-offset-2">
                    <span>{location?.address}</span>
                    {(location?.city || location?.state || location?.zip) && <span className="block">{[location?.city, location?.state, location?.zip].filter(Boolean).join(", ")}</span>}
                  </button>
                  {location?.address && (
                    <a
                      href={getNavigationUrl([location?.address, location?.city, location?.state, location?.zip].filter(Boolean).join(", "))}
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
              <div className={`flex items-start gap-2 rounded-lg ${location?.gate_code ? "p-2 bg-[hsl(var(--gold))]/10 border border-[hsl(var(--gold))]/20" : ""}`}>
                {location?.gate_code && <Key className="h-4 w-4 text-[hsl(var(--gold))] mt-0.5 shrink-0" />}
                <div>
                  <p className="text-xs font-medium text-primary">gate code</p>
                  <p className="text-sm text-foreground font-semibold">{location?.gate_code || "—"}</p>
                </div>
              </div>
              <div className={`flex items-start gap-2 rounded-lg ${location?.notes ? "p-2 bg-[hsl(var(--gold))]/10 border border-[hsl(var(--gold))]/20" : ""}`}>
                {location?.notes && <FileText className="h-4 w-4 text-[hsl(var(--gold))] mt-0.5 shrink-0" />}
                <div>
                  <p className="text-xs font-medium text-primary">notes</p>
                  <p className="text-sm text-foreground whitespace-pre-wrap">{location?.notes || "—"}</p>
                </div>
              </div>
              {location?.pet_info && <div><p className="text-xs font-medium text-primary">pet info</p><p className="text-sm text-foreground">{location.pet_info}</p></div>}
              {location?.service_notes && <div><p className="text-xs font-medium text-primary">service notes</p><p className="text-sm text-foreground">{location.service_notes}</p></div>}
            </div>
          </div>

          {customer && (customer.phone || customer.email) && (
            <div className="mx-3 mt-3 rounded-2xl border border-border bg-card p-4">
              <h3 className="font-semibold text-primary mb-3">Contact Info</h3>
              <div className="border-t border-border pt-3 space-y-3">
                {customer.phone && (
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-xs font-medium text-primary">mobile phone</p>
                      <a href={`openphone://dial?number=${encodeURIComponent(customer.phone)}`} target="_blank" rel="noopener noreferrer" className="text-sm text-foreground">{customer.phone}</a>
                    </div>
                    <a href={`sms:${customer.phone}`} className="text-primary border border-primary rounded-lg p-1.5"><MessageCircle className="h-4 w-4" /></a>
                  </div>
                )}
                {customer.email && <div><p className="text-xs font-medium text-primary">email</p><a href={`mailto:${customer.email}`} className="text-sm text-foreground underline underline-offset-2">{customer.email}</a></div>}
              </div>
            </div>
          )}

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
                  <button onClick={() => verifyProximityAndAct("check_in")} disabled={gpsChecking} className="w-full flex items-center justify-center gap-2 rounded-lg bg-[hsl(var(--success))] py-3 text-sm font-semibold text-white disabled:opacity-50">
                    {gpsChecking ? <Loader2 className="h-4 w-4 animate-spin" /> : <LogIn className="h-4 w-4" />}
                    {gpsChecking ? "Verifying location..." : "Check In (GPS Verified)"}
                  </button>
                ) : (
                  <button onClick={() => verifyProximityAndAct("check_out")} disabled={gpsChecking} className="w-full flex items-center justify-center gap-2 rounded-lg bg-destructive py-3 text-sm font-semibold text-destructive-foreground disabled:opacity-50">
                    {gpsChecking ? <Loader2 className="h-4 w-4 animate-spin" /> : <LogOut className="h-4 w-4" />}
                    {gpsChecking ? "Verifying location..." : "Check Out (GPS Verified)"}
                  </button>
                )}
                <p className="mt-1.5 text-[11px] text-muted-foreground text-center flex items-center justify-center gap-1">
                  <MapPin className="h-3 w-3" /> Must be within {PROXIMITY_RADIUS_METERS}m of the property
                </p>
              </div>
            )}
          </div>

          {/* Location Photos */}
          <div className="mx-3 mt-3 mb-6">
            <h3 className="font-semibold text-primary mb-3">Location Photos {photos.length > 0 && <span className="text-muted-foreground font-normal text-xs">({photos.length})</span>}</h3>
            {photos.length > 0 && (
              <div className="overflow-x-auto pb-2 -mx-1">
                <div className="flex gap-2 px-1" style={{ minWidth: "min-content" }}>
                  {photos.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        const list: LightboxPhoto[] = photos.map((x) => ({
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
            <button onClick={() => fileRef.current?.click()} className="mt-3 w-full rounded-xl border-2 border-dashed border-border bg-card py-6 flex flex-col items-center text-primary">
              <ImagePlus className="h-8 w-8" />
              <span className="mt-1 text-sm font-medium">Upload Photos</span>
              <span className="text-xs text-muted-foreground">Select multiple from your library</span>
            </button>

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
                <button onClick={uploadPhotos} disabled={uploading} className="w-full rounded-lg pool-gradient-gold py-3 text-sm font-semibold text-white disabled:opacity-50 flex items-center justify-center gap-2">
                  {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <ImagePlus className="h-4 w-4" />}
                  {uploading ? "Uploading..." : `Upload ${photoFiles.length} Photo${photoFiles.length !== 1 ? "s" : ""}`}
                </button>
              </div>
            )}
          </div>

          {/* Before & After Photos */}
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
              <SendVisitReportButton
                visitId={visit.id}
                optedIn={!!location?.send_visit_reports}
                customerEmail={customer?.email || null}
              />
            </div>
          )}

          {visit.status === "completed" && (
            <div className="mx-3 mb-6 rounded-2xl border border-border bg-card p-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Sparkles className="h-5 w-5 text-primary" />
                  <h3 className="font-semibold text-foreground">AI Photo QA</h3>
                  {qaResult?.overall_score != null && (
                    <Badge
                      className={
                        qaResult.overall_score >= 4
                          ? "bg-[hsl(var(--success))] text-white"
                          : qaResult.overall_score === 3
                          ? "bg-yellow-500 text-white"
                          : "bg-destructive text-destructive-foreground"
                      }
                    >
                      {qaResult.overall_score}/5
                    </Badge>
                  )}
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => runQa(visit.id)}
                  disabled={qaRunning}
                >
                  {qaRunning ? <Loader2 className="h-4 w-4 animate-spin" /> : qaResult ? "Re-run" : "Run"}
                </Button>
              </div>

              {!qaResult && !qaRunning && (
                <p className="mt-2 text-xs text-muted-foreground">
                  Runs automatically on checkout. Reviews after photos for water clarity, debris, equipment readings, and test strip values.
                </p>
              )}

              {qaResult?.status === "no_photos" && (
                <p className="mt-2 text-xs text-muted-foreground">No photos on this visit to analyze.</p>
              )}

              {qaResult?.status === "complete" && (
                <div className="mt-3 space-y-2 text-sm">
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div className="rounded-md border border-border p-2">
                      <div className="text-muted-foreground">Water</div>
                      <div className="font-medium capitalize">{(qaResult.water_clarity || "—").replace("_", " ")}</div>
                    </div>
                    <div className="rounded-md border border-border p-2">
                      <div className="text-muted-foreground">Debris</div>
                      <div className="font-medium capitalize">{qaResult.debris_severity || "—"}</div>
                    </div>
                  </div>

                  {Array.isArray(qaResult.flags) && qaResult.flags.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {qaResult.flags.map((f: string, i: number) => (
                        <Badge key={i} variant="outline" className="text-xs">
                          {f}
                        </Badge>
                      ))}
                    </div>
                  )}

                  {Array.isArray(qaResult.equipment_issues) && qaResult.equipment_issues.length > 0 && (
                    <div className="rounded-md border border-border p-2 text-xs">
                      <div className="text-muted-foreground mb-1">Equipment</div>
                      <ul className="space-y-1">
                        {qaResult.equipment_issues.map((eq: any, i: number) => (
                          <li key={i}>
                            <span className="font-medium">{eq.item}</span>
                            {eq.reading ? ` — ${eq.reading}` : ""}
                            {eq.concern ? ` (${eq.concern})` : ""}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {qaResult.test_strip_detected && qaResult.test_strip_readings && (
                    <div className="rounded-md border border-border p-2 text-xs">
                      <div className="text-muted-foreground mb-1">Test strip</div>
                      <ul className="grid grid-cols-2 gap-x-3">
                        {Object.entries(qaResult.test_strip_readings).map(([k, v]) =>
                          v ? (
                            <li key={k}>
                              <span className="text-muted-foreground capitalize">{k.replace(/_/g, " ")}: </span>
                              <span className="font-medium">{String(v)}</span>
                            </li>
                          ) : null
                        )}
                      </ul>
                    </div>
                  )}

                  {qaResult.tech_coaching_notes && (
                    <div className="rounded-md bg-muted p-2 text-xs">
                      <div className="font-medium mb-1">Coaching</div>
                      <p className="text-muted-foreground">{qaResult.tech_coaching_notes}</p>
                    </div>
                  )}

                  <p className="text-[10px] text-muted-foreground italic">
                    AI-generated flag for technician/admin review. Not a safety certification.
                  </p>
                </div>
              )}

              {qaResult?.status === "failed" && (
                <p className="mt-2 text-xs text-destructive">Analysis failed. Tap Re-run to try again.</p>
              )}
            </div>
          )}
        </TabsContent>

        {/* ===== POOL TAB ===== */}
        <TabsContent value="pool" className="mt-0 p-0 pb-40 md:pb-0">
          <div className="mx-3 mt-3 rounded-2xl border border-border bg-card p-4">
            <div className="flex justify-between items-center mb-3">
              <h3 className="font-semibold text-primary">Pool Info</h3>
            </div>
            <div className="border-t border-border pt-3">
              <p className="text-xs font-medium text-primary">gallons</p>
              <p className="text-sm text-foreground">{location?.pool_size || "0"}</p>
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
              {readings.length > 0 ? (
                <div className="space-y-3">
                  {readings.slice(0, 3).map((r: any) => (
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
              {equipmentList.length > 0 ? (
                <div className="space-y-2">
                  {equipmentList.map((eq) => (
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
      <AlertDialog open={skipConfirmOpen} onOpenChange={setSkipConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Skip this stop?</AlertDialogTitle>
            <AlertDialogDescription>This will mark the stop as skipped. You can undo this later.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={async () => {
              const { error } = await supabase.from("visits").update({ status: "skipped" }).eq("id", id!);
              if (error) { toast({ title: "Error", variant: "destructive" }); return; }
              setVisit((v: any) => ({ ...v, status: "skipped" }));
              toast({ title: "Stop skipped" });
              logActivity({ action: "skipped", entityType: "visit", entityId: id!, entityLabel: visit?.locations?.name || "Visit" });
            }}>Skip</AlertDialogAction>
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
                        const path = await takePhoto("camera");
                        if (!path) return;
                        const items = [...checklistForm.items];
                        items[idx] = { ...items[idx], photo_path: path, requires_photo: true };
                        setChecklistForm(f => ({ ...f, items }));
                      }}>
                        <Camera className="h-4 w-4 mr-2" /> Take photo
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={async () => {
                        const path = await takePhoto("library");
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
                      const path = await takePhoto("library");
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
          <div className="flex items-center justify-center gap-2 py-2.5">
            <CheckCircle2 className="h-5 w-5 text-[hsl(var(--success))]" />
            <span className="font-semibold text-[hsl(var(--success))]">Visit Completed</span>
          </div>
        ) : visit.status === "skipped" ? (
          <button
            onClick={async () => {
              const { error } = await supabase.from("visits").update({ status: "scheduled" }).eq("id", id!);
              if (error) { toast({ title: "Error", variant: "destructive" }); return; }
              setVisit((v: any) => ({ ...v, status: "scheduled" }));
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
                  onClick={handleSaveNotes}
                  disabled={submitting}
                  className="flex-1 flex items-center justify-center gap-1.5 rounded-2xl border border-primary/50 bg-transparent py-3 text-sm font-semibold text-primary min-h-[44px] active:bg-primary/5 transition-colors disabled:opacity-50"
                >
                  {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                  {submitting ? "Saving…" : "Save Notes"}
                </button>
              ) : null}
            </div>
            {/* Primary action */}
            {!visit.started_at ? (
              <button
                onClick={() => verifyProximityAndAct("check_in")}
                disabled={gpsChecking}
                className="w-full flex items-center justify-center gap-2 rounded-2xl bg-[hsl(var(--success))] py-3.5 text-sm font-bold text-white min-h-[48px] disabled:opacity-50 active:opacity-80 transition-opacity shadow-sm"
              >
                {gpsChecking ? <Loader2 className="h-4 w-4 animate-spin" /> : <LogIn className="h-4 w-4" />}
                {gpsChecking ? "Verifying GPS…" : "Check In"}
              </button>
            ) : (
              <button
                onClick={() => verifyProximityAndAct("check_out")}
                disabled={gpsChecking}
                className="w-full flex items-center justify-center gap-2 rounded-2xl pool-gradient py-3.5 text-sm font-bold text-primary-foreground min-h-[48px] disabled:opacity-50 active:opacity-80 transition-opacity shadow-sm"
              >
                {gpsChecking ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                {gpsChecking ? "Verifying GPS…" : "Complete Visit"}
              </button>
            )}
          </>
        )}
      </div>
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
