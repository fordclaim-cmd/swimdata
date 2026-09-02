import { RecordProvenance } from "@/components/RecordProvenance";
import PoolTimeline from "@/components/locations/PoolTimeline";
import { humanizeError } from "@/lib/friendly-errors";
import { validateAddressParts, normalizeState } from "@/lib/address-validation";
import { coordsFor } from "@/lib/geocode";
import DeleteConfirmDialog from "@/components/DeleteConfirmDialog";
import { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { useIsMobile } from "@/hooks/use-mobile";
import { StorageImage } from "@/components/StorageImage";
import { PhotoLightbox, type LightboxPhoto } from "@/components/PhotoLightbox";
import { useParams, useNavigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import {
  primaryBodyOfWaterId,
  setAttachedSpa,
  setMonthlyBilling,
  toVisitFrequency,
  updatePrimaryBodyOfWater,
  upsertServiceAgreement,
} from "@/lib/property-write";
import {
  SERVICE_FREQUENCY_OPTIONS,
  dayCountMismatch,
  setServiceDays,
  type VisitFrequency,
} from "@/lib/service-days";
import PoolClassSelect, { poolClassLabel, toPoolClass } from "@/components/locations/PoolClassSelect";
import ServiceDayPicker from "@/components/locations/ServiceDayPicker";
import { uploadLocationPhoto } from "@/lib/upload-location-photo";
import { queuePhotoForLater, isNetworkFailure } from "@/lib/photo-outbox";
import { captureGeotag } from "@/lib/image-compress";
import { useAuth } from "@/hooks/useAuth";
import { useTechNames } from "@/hooks/useTechNames";
import { useToast } from "@/hooks/use-toast";
import { toast as sonnerToast } from "sonner";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { openNavigation, getNavigationUrl, frequencyLabel, VISIT_TYPE_LABELS, VISIT_STATUS_LABELS } from "@/lib/pool-data";
import { formatDays } from "@/lib/route-schedule";
import {
  ArrowLeft, Navigation, MapPin, Wrench, Droplets, Camera, ClipboardList,
  Plus, Trash2, Pencil, Info, Clock, Upload, BookOpen, Video, Mic, X, ScanSearch, Loader2, CheckCircle2, FileText, Download
} from "lucide-react";
import LocationReportsTab from "@/components/LocationReportsTab";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import WaterBodySelector, { MAIN_BODY, bodyIdFor, filterByBody } from "@/components/WaterBodySelector";
import { Switch } from "@/components/ui/switch";

import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { cacheGet, cacheSet } from "@/lib/offline-cache";
import { removeStoredPaths, parseStoredPath, getSignedUrl } from "@/lib/storage-utils";
import { tenantPath } from "@/lib/storage-paths";
import { saveBlob } from "@/lib/save-file";
import { EQUIPMENT_SLOTS, scanImage, blobToDataUrl, upsertScannedEquipment, consolidateEquipment, scanPendingEquipmentPhotos } from "@/lib/equipment-scan";
import { parseDateOnly, toDateOnlyString } from "@/lib/date-only";
import { displayStatus, MISSED_LABEL } from "@/lib/visit-status";
import { PHOTO_TAGS, normalizePhotoPhase, photoPhaseLabel } from "@/lib/photo-tags";

/**
 * Sentinel for the technician select when the pool's days are split between
 * two or more techs. Picking it back is a no-op; picking a real name applies
 * that tech to every serviced day.
 */
const MULTI_TECH = "multiple";

/**
 * A location_photos row as this page holds it: select("*") plus the
 * uploader_name the query stitches on. Only the fields the grid and the
 * lightbox read are named; the read itself is untouched.
 */
interface PoolPhotoRow {
  id: string;
  photo_url: string;
  caption?: string | null;
  category?: string | null;
  created_at: string;
  property_id?: string | null;
  uploaded_by?: string | null;
  media_type?: string | null;
  taken_at?: string | null;
  lat?: number | null;
  lng?: number | null;
  uploader_name?: string | null;
}

/** The shape PhotoLightbox reads, mapped from the row the page already has. */
function toLightboxPhoto(p: PoolPhotoRow): LightboxPhoto {
  return {
    id: p.id,
    photo_url: p.photo_url,
    caption: p.caption ?? null,
    category: p.category ?? null,
    created_at: p.created_at,
    property_id: p.property_id ?? null,
    uploaded_by: p.uploaded_by ?? null,
    media_type: p.media_type === "video" ? "video" : "photo",
    taken_at: p.taken_at ?? null,
    lat: p.lat ?? null,
    lng: p.lng ?? null,
  };
}

function raceTimeout<T>(p: PromiseLike<T>, ms = 6000): Promise<T | { __timeout: true }> {
  return Promise.race([
    Promise.resolve(p),
    new Promise<{ __timeout: true }>((resolve) => setTimeout(() => resolve({ __timeout: true }), ms)),
  ]) as any;
}

function GuideMediaCaption({
  mediaId,
  initialValue,
  placeholder,
  onSave,
}: {
  mediaId: string;
  initialValue: string;
  placeholder: string;
  onSave: (val: string) => void | Promise<void>;
}) {
  const [value, setValue] = useState(initialValue);
  // Reset local state when the underlying row changes identity or server value changes.
  useEffect(() => { setValue(initialValue); }, [mediaId, initialValue]);
  return (
    <Textarea
      value={value}
      onChange={(e) => setValue(e.target.value)}
      placeholder={placeholder}
      rows={2}
      className="mt-1 text-sm"
      onBlur={() => {
        if (value !== initialValue) onSave(value);
      }}
    />
  );
}

export default function LocationDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { user, isAdmin, isManager, companyId } = useAuth();
  const isMobile = useIsMobile();
  const canEdit = isAdmin || isManager;
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [confirmDisableMonthly, setConfirmDisableMonthly] = useState(false);

  // Dialog state (kept as local state since it's purely UI)
  const [equipDialog, setEquipDialog] = useState(false);
  const [editEquip, setEditEquip] = useState<any>(null);
  const [equipForm, setEquipForm] = useState({ name: "", brand: "", model: "", serial_number: "", condition: "", notes: "", install_date: "" });

  const [readingDialog, setReadingDialog] = useState(false);
  const [readingForm, setReadingForm] = useState({ free_chlorine: "", total_chlorine: "", ph: "", alkalinity: "", calcium_hardness: "", cya: "", tds: "", salt_level: "", water_temperature: "", notes: "" });

  const [photoUploading, setPhotoUploading] = useState(false);
  const [photoCategory, setPhotoCategory] = useState<string>("untagged");
  const [activePhotoTag, setActivePhotoTag] = useState<string>("all");
  // The /photos lightbox, opened from a grid tile: the ids the grid was
  // showing at that moment (so prev/next walks exactly what was on screen)
  // and which one is up. Rows are resolved live from `photos` below, so a
  // caption or tag saved inside the lightbox shows there after the refetch.
  const [lightbox, setLightbox] = useState<{ ids: string[]; current: string } | null>(null);

  const photoRef = useRef<HTMLInputElement>(null);
  const equipScanRef = useRef<HTMLInputElement>(null);
  const [scanning, setScanning] = useState(false);
  const [merging, setMerging] = useState(false);
  const [activeTab, setActiveTab] = useState("details");
  const autoScanRef = useRef<string | null>(null);

  const [checklistDialog, setChecklistDialog] = useState(false);
  const [checklistForm, setChecklistForm] = useState<{ name: string; items: { label: string }[] }>({ name: "", items: [{ label: "" }] });

  const [deleteTarget, setDeleteTarget] = useState<{ type: string; id: string; name: string } | null>(null);
  const [archiveDialog, setArchiveDialog] = useState(false);
  const [archiveConfirmText, setArchiveConfirmText] = useState("");
  const [deleteDialog, setDeleteDialog] = useState(false);
  const [locFabOpen, setLocFabOpen] = useState(false);

  const [guideFields, setGuideFields] = useState({ content: "" });
  const [guideMediaUploading, setGuideMediaUploading] = useState(false);
  const [guideMediaPreview, setGuideMediaPreview] = useState<{ url: string; type: string } | null>(null);
  const guidePhotoRef = useRef<HTMLInputElement>(null);
  const guideVideoRef = useRef<HTMLInputElement>(null);
  const guideAudioRef = useRef<HTMLInputElement>(null);

  const [editingDetails, setEditingDetails] = useState(false);
  const [locForm, setLocForm] = useState<Record<string, any>>({});
  const [recordInfoOpen, setRecordInfoOpen] = useState(false);
  const [activeBody, setActiveBody] = useState<string>(MAIN_BODY);

  // Technicians available for assignment (agents + managers)
  const { data: techOptions = [] } = useQuery({
    queryKey: ["assignable-techs"],
    queryFn: async () => {
      // Promise.all resolves a failed read as { data: null, error }, so an
      // unbound error here became `roles || []` -- an EMPTY ALLOW-LIST, which
      // this function then INTERSECTS profiles against. The dropdown does not
      // show an error, it shows "no technicians available", and the pool cannot
      // be assigned to anyone until someone thinks to reload.
      const [{ data: roles, error: rolesErr }, { data: profs, error: profsErr }] = await Promise.all([
        supabase.from("user_roles").select("user_id, role").in("role", ["agent", "manager", "admin"]),
        supabase.from("profiles").select("user_id, full_name"),
      ]);
      if (rolesErr) throw rolesErr;
      if (profsErr) throw profsErr;
      const allowed = new Set((roles || []).map((r: any) => r.user_id));
      return (profs || [])
        .filter((p: any) => allowed.has(p.user_id))
        .map((p: any) => ({ id: p.user_id, name: p.full_name || "Unnamed" }))
        .sort((a, b) => a.name.localeCompare(b.name));
    },
    staleTime: 5 * 60 * 1000,
  });

  // ---- React Query: Main data ----
  const queryKey = ["location-detail", id];

  const techNames = useTechNames();
  const actorName = (uid: string | null | undefined) =>
    uid ? techNames[uid] || "Unknown user" : "System";

  const { data: locationChanges = [] } = useQuery({
    queryKey: ["location-changes", id],
    enabled: !!id && recordInfoOpen,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("activity_log")
        .select("id, action, created_at, user_id, metadata")
        .eq("entity_type", "location")
        .eq("entity_id", id)
        .order("created_at", { ascending: false })
        .limit(50);
      if (error) throw error;
      return data ?? [];
    },
  });

  const { data: locationData, isLoading: loading } = useQuery({
    queryKey,
    queryFn: async () => {
      if (!id) return null;
      const cacheName = `location-detail-${id}`;
      const cached = cacheGet<any>(cacheName, { ttlMs: 7 * 24 * 60 * 60 * 1000 });
      if (typeof navigator !== "undefined" && navigator.onLine === false) return cached?.data ?? null;
      let raced: any;
      try {
        raced = await raceTimeout(Promise.all([
          supabase.from("locations").select("*, customers(*)").eq("id", id).single(),
          supabase.from("equipment").select("*").eq("property_id", id).eq("status", "active").order("created_at"),
          supabase.from("chemical_readings").select("*").eq("property_id", id).order("reading_date", { ascending: false }).limit(20),
          supabase.from("location_photos").select("*").eq("property_id", id).is("deleted_at", null).order("created_at", { ascending: false }),
          // A template with no property is the company-wide one.
          supabase.from("checklist_templates").select("*, checklist_items(*)").or(`property_id.eq.${id},property_id.is.null`).order("created_at"),
          // Bound to the near future so the 20-row window covers recent past + the actual
          // next visit, not visits a year+ out (routes are generated far ahead).
          supabase
            .from("visits")
            .select("*")
            .eq("property_id", id)
            .lte("scheduled_date", toDateOnlyString(new Date(Date.now() + 60 * 86400000)))
            .order("scheduled_date", { ascending: false })
            .limit(20),
          supabase.from("pool_guides").select("*, guide_media(*)").eq("property_id", id).order("updated_at", { ascending: false }).limit(1),
          supabase.from("profiles").select("user_id, full_name"),
          supabase
            .from("route_assignments")
            .select("property_id, agent_id, day_of_week, visit_frequency, end_date, active")
            .eq("property_id", id)
            .eq("active", true),
        ]));
      } catch {
        return cached?.data ?? null;
      }
      if ((raced as any).__timeout) return cached?.data ?? null;
      const [locRes, eqRes, rdRes, phRes, tmRes, hisRes, guideRes, profilesRes, raRes] = raced as any;
      const loc = locRes.data;
      const profileMap = new Map((profilesRes.data || []).map((p: any) => [p.user_id, p.full_name]));
      const assignedTechName = loc?.assigned_agent_id ? profileMap.get(loc.assigned_agent_id) || null : null;
      const todayStr = toDateOnlyString(new Date());
      const activeAssignments = (raRes?.data || []).filter(
        (r: any) => !r.end_date || r.end_date >= todayStr
      );
      const scheduleDays = [...new Set(activeAssignments
        .map((r: any) => r.day_of_week)
        .filter((d: any) => typeof d === "number"))].sort((a: number, b: number) => a - b);
      const scheduleFreqs = [...new Set(activeAssignments
        .map((r: any) => r.visit_frequency)
        .filter(Boolean))] as string[];
      const scheduleTechNames = [...new Set(activeAssignments
        .map((r: any) => (r.agent_id ? profileMap.get(r.agent_id) : null))
        .filter(Boolean))] as string[];
      // Kept alongside the names because the edit form has to tell "one tech on
      // every day" apart from "two techs split across the days" before it
      // rewrites anybody's assignment.
      const scheduleTechIds = [...new Set(activeAssignments
        .map((r: any) => r.agent_id)
        .filter(Boolean))] as string[];
      const enrichedPhotos = (phRes.data || []).map((p: any) => ({
        ...p, uploader_name: profileMap.get(p.uploaded_by) || "Unknown",
      }));
      const guideRow = guideRes.data?.[0] || null;
      const guideMedia = guideRow?.guide_media
        ? [...guideRow.guide_media].sort((a: any, b: any) =>
            new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
        : [];
      const guide = guideRow ? (() => { const { guide_media: _gm, ...rest } = guideRow; return rest; })() : null;
      const result = {
        location: loc,
        equipment: eqRes.data || [],
        readings: rdRes.data || [],
        photos: enrichedPhotos,
        templates: tmRes.data || [],
        history: hisRes.data || [],
        poolGuide: guide,
        guideMedia,
        assignedTechName,
        scheduleDays,
        scheduleTechNames,
        scheduleTechIds,
        scheduleFreqs,
      };
      cacheSet(cacheName, result);
      return result;
    },
    enabled: !!id,
    retry: false,
    staleTime: 2 * 60 * 1000,
    gcTime: 10 * 60 * 1000,
  });

  const location = locationData?.location ?? null;
  // Service cost is a locked field once a value exists — admin-only to change.
  const serviceCostLocked = !isAdmin && Number(location?.service_cost || 0) > 0;
  const allEquipment = locationData?.equipment ?? [];
  const allReadings = locationData?.readings ?? [];
  const allPhotos = locationData?.photos ?? [];
  const equipment = useMemo(() => filterByBody(allEquipment as any[], activeBody), [allEquipment, activeBody]);
  const readings = useMemo(() => filterByBody(allReadings as any[], activeBody), [allReadings, activeBody]);
  const photos = useMemo(() => filterByBody(allPhotos as any[], activeBody), [allPhotos, activeBody]);
  const templates = locationData?.templates ?? [];
  const history = locationData?.history ?? [];
  const poolGuide = locationData?.poolGuide ?? null;
  const guideMedia = locationData?.guideMedia ?? [];
  const assignedTechName = locationData?.assignedTechName ?? null;
  const scheduleDays: number[] = locationData?.scheduleDays ?? [];
  const scheduleTechNames: string[] = locationData?.scheduleTechNames ?? [];
  const scheduleTechIds: string[] = locationData?.scheduleTechIds ?? [];
  const scheduleFreqs: string[] = locationData?.scheduleFreqs ?? [];
  // The frequency is a visit_frequency enum member, not a visit_type — reading
  // it through VISIT_TYPE_LABELS printed the raw "three_times_weekly".
  const freqLabel = (scheduleFreqs.length ? scheduleFreqs : [location?.visit_frequency].filter(Boolean))
    .map((f: string) => frequencyLabel(f))
    .join(", ") || "—";
  const poolClassLabelText = poolClassLabel(location?.pool_type);
  const daysLabel = formatDays(scheduleDays, location?.day_of_week);
  const techsLabel = scheduleTechNames.length
    ? scheduleTechNames.join(", ")
    : (assignedTechName || "Unassigned");

  // Sync guide fields when data loads
  useEffect(() => {
    if (poolGuide) {
      setGuideFields({ content: poolGuide.content || "" });
    }
  }, [poolGuide]);

  /**
   * One form shape, built the same way whether the page just loaded or the user
   * re-opened the editor. Service days and frequency come from the route
   * assignment ROWS, not from the flat `locations` projection, which only ever
   * exposes the first of them.
   */
  const buildLocForm = useCallback(() => ({
    name: location?.name || "", address: location?.address || "", city: location?.city || "",
    state: location?.state || "", zip: location?.zip || "", gate_code: location?.gate_code || "",
    pet_info: location?.pet_info || "", pool_size: location?.pool_size || "",
    // Pool class is three-state: null means nobody has decided yet.
    pool_type: toPoolClass(location?.pool_type),
    pool_surface: location?.pool_surface || "",
    chemical_preferences: location?.chemical_preferences || "",
    // service_cost is stored in cents — the input is dollars.
    service_cost: location?.service_cost != null ? (Number(location.service_cost) / 100).toFixed(2) : "",
    service_notes: location?.service_notes || "", notes: location?.notes || "",
    preferred_time: location?.preferred_time || "",
    service_days: scheduleDays,
    // A pool split between two techs must not be collapsed onto one of them by
    // the mere act of opening the editor.
    assigned_agent_id: scheduleTechIds.length > 1
      ? MULTI_TECH
      : (scheduleTechIds[0] || location?.assigned_agent_id || "none"),
    visit_frequency: (scheduleFreqs[0] as VisitFrequency | undefined)
      || toVisitFrequency(location?.visit_frequency)
      || "weekly",
    zone: location?.zone || "",
    has_spa: !!location?.has_spa,
    has_screen_enclosure: !!location?.has_screen_enclosure,
    heavy_debris_load: !!location?.heavy_debris_load,
    active: location?.active !== false,
  }), [location, scheduleDays, scheduleTechIds, scheduleFreqs]);

  // Sync loc form when location loads. A background refetch must not yank the
  // fields out from under someone mid-edit.
  useEffect(() => {
    if (location && !editingDetails) setLocForm(buildLocForm());
  }, [location, editingDetails, buildLocForm]);

  const invalidate = useCallback(() => {
    queryClient.invalidateQueries({ queryKey });
  }, [queryClient, queryKey]);

  // Equipment CRUD
  const openEquipForm = (eq?: any) => {
    if (eq) {
      setEditEquip(eq);
      setEquipForm({ name: eq.name, brand: eq.brand || "", model: eq.model || "", serial_number: eq.serial_number || "", condition: eq.condition || "", notes: eq.notes || "", install_date: eq.installed_on || "" });
    } else {
      setEditEquip(null);
      setEquipForm({ name: "", brand: "", model: "", serial_number: "", condition: "", notes: "", install_date: "" });
    }
    setEquipDialog(true);
  };

  const saveEquipment = async () => {
    if (!equipForm.name.trim()) { toast({ title: "Name required", variant: "destructive" }); return; }
    const payload = {
      property_id: id!, name: equipForm.name.trim(),
      brand: equipForm.brand.trim() || null, model: equipForm.model.trim() || null,
      serial_number: equipForm.serial_number.trim() || null, condition: equipForm.condition.trim() || null,
      notes: equipForm.notes.trim() || null, installed_on: equipForm.install_date || null,
      body_of_water_id: bodyIdFor(activeBody),
    };
    const { error } = editEquip
      ? await supabase.from("equipment").update(payload).eq("id", editEquip.id)
      : await supabase.from("equipment").insert(payload);
    if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }
    toast({ title: editEquip ? "Equipment updated" : "Equipment added" });
    setEquipDialog(false);
    invalidate();
  };

  // Auto-scan any Equipment-tagged photos that have never been analyzed (once each)
  useEffect(() => {
    if (activeTab !== "equipment" || !id || !canEdit) return;
    if (autoScanRef.current === id) return;
    autoScanRef.current = id;
    (async () => {
      setScanning(true);
      try {
        const { scanned, created, updated } = await scanPendingEquipmentPhotos(id, bodyIdFor(activeBody));
        if (scanned) {
          toast({
            title: `Scanned ${scanned} equipment photo${scanned !== 1 ? "s" : ""}`,
            description: created || updated
              ? `${created} item${created !== 1 ? "s" : ""} added, ${updated} updated with new details.`
              : "No new equipment details found.",
          });
          invalidate();
        }
      } finally {
        setScanning(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, id, canEdit]);

  // Collapse duplicate equipment records (multiple photos of the same device)
  const handleMergeDuplicates = async () => {
    if (!id) return;
    setMerging(true);
    try {
      const removed = await consolidateEquipment(id);
      toast({
        title: removed ? `Merged ${removed} duplicate record${removed !== 1 ? "s" : ""}` : "No duplicates found",
        description: removed ? "Details from the duplicates were kept on the surviving record." : undefined,
      });
      if (removed) invalidate();
    } catch (err: any) {
      toast({ title: "Merge failed", description: err?.message, variant: "destructive" });
    } finally {
      setMerging(false);
    }
  };

  // AI Equipment Scan
  const handleEquipmentScan = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !id) return;
    e.target.value = "";
    setScanning(true);
    try {
      const items = await scanImage(await blobToDataUrl(file));
      if (!items.length) { toast({ title: "No equipment detected", description: "Try a clearer photo of the equipment." }); return; }
      const { created, updated } = await upsertScannedEquipment(items, { locationId: id, waterBodyId: bodyIdFor(activeBody) });
      toast({
        title: `${created} added, ${updated} updated`,
        description: items.map((eq) => eq.name).join(", "),
      });
      invalidate();
    } catch (err: any) {
      console.error("Equipment scan error:", err);
      toast({ title: "Scan failed", description: err?.message || "Could not analyze the photo.", variant: "destructive" });
    } finally {
      setScanning(false);
    }
  };

  // Chemical reading.
  // `chemical_readings` is a read-only pivot over `readings`: one row per value,
  // each hanging off a visit and a body of water. Recording a reading from the
  // pool page therefore writes the visit first, then one row per entered value.
  const saveReading = async () => {
    if (!id) return;
    const entered: [string, number][] = [];
    for (const k of ["free_chlorine", "total_chlorine", "ph", "alkalinity", "calcium_hardness", "cya", "tds", "salt_level", "water_temperature"] as const) {
      const v = (readingForm as any)[k];
      if (v !== "" && Number.isFinite(parseFloat(v))) entered.push([k, parseFloat(v)]);
    }
    const notes = readingForm.notes.trim();
    if (entered.length === 0 && !notes) { toast({ title: "Nothing to save", description: "Enter at least one value.", variant: "destructive" }); return; }

    let bodyId = bodyIdFor(activeBody);
    if (!bodyId) {
      const lookup = await primaryBodyOfWaterId(id);
      // "Lookup failed" and "there is nothing to record against" used to render
      // the same message, which sent the tech looking for a data problem that
      // wasn't there.
      if (lookup.error) { toast({ title: "Error", description: `Couldn't look up this pool's body of water: ${lookup.error.message}`, variant: "destructive" }); return; }
      bodyId = lookup.id;
    }
    if (!bodyId) { toast({ title: "Error", description: "This pool has no body of water to record against.", variant: "destructive" }); return; }

    const recordedAt = new Date().toISOString();
    const { data: visit, error: visitError } = await supabase
      .from("visits")
      .insert({
        property_id: id,
        scheduled_date: toDateOnlyString(new Date()),
        status: "completed",
        visit_type: "one_off",
        agent_id: user?.id ?? null,
        completed_at: recordedAt,
      })
      .select("id")
      .single();
    if (visitError || !visit) { toast({ title: "Error", description: visitError?.message, variant: "destructive" }); return; }

    const defs = await Promise.all([
      ...entered.map(([code]) => supabase.rpc("reading_def", { p_code: code })),
      ...(notes ? [supabase.rpc("reading_def", { p_code: "notes", p_kind: "text" as const })] : []),
    ]);
    const defError = defs.find((d) => d.error)?.error;
    if (defError) { toast({ title: "Error", description: defError.message, variant: "destructive" }); return; }

    const rows = [
      ...entered.map(([, value], i) => ({
        visit_id: visit.id, body_of_water_id: bodyId, definition_id: defs[i].data as string,
        value_numeric: value, recorded_at: recordedAt, recorded_by: user?.id ?? null,
      })),
      ...(notes ? [{
        visit_id: visit.id, body_of_water_id: bodyId, definition_id: defs[defs.length - 1].data as string,
        value_text: notes, recorded_at: recordedAt, recorded_by: user?.id ?? null,
      }] : []),
    ];
    const { error } = await supabase.from("readings").insert(rows);
    if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }
    toast({ title: "Reading saved" });
    setReadingDialog(false);
    setReadingForm({ free_chlorine: "", total_chlorine: "", ph: "", alkalinity: "", calcium_hardness: "", cya: "", tds: "", salt_level: "", water_temperature: "", notes: "" });
    invalidate();
  };

  // Photo upload

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0 || !id) return;
    // Every object path starts with the tenant; storage rejects one without it.
    // Checked up front so the offline branch can't park a photo that would be
    // rejected on every future drain.
    if (!companyId) {
      toast({ title: "Upload failed", description: "Your account isn't linked to a company yet.", variant: "destructive" });
      return;
    }
    setPhotoUploading(true);

    // One GPS fix for the whole batch — same as Skimmer/CompanyCam.
    const geoPromise = captureGeotag();

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      let result: Awaited<ReturnType<typeof uploadLocationPhoto>> | null = null;
      try {
        result = await uploadLocationPhoto(file, {
          locationId: id,
          uploadedBy: user?.id ?? null,
          companyId,
          category: normalizePhotoPhase(photoCategory),
          waterBodyId: bodyIdFor(activeBody),
        }, geoPromise);
      } catch (e: any) {
        if (isNetworkFailure(e)) {
          await queuePhotoForLater(file, {
            locationId: id,
            uploadedBy: user?.id ?? null,
            companyId,
            category: normalizePhotoPhase(photoCategory),
            waterBodyId: bodyIdFor(activeBody),
            geo: await geoPromise,
          });
          toast({ title: "Saved — will upload when signal returns", description: file.name });
        } else {
          toast({ title: `Upload failed: ${file.name}`, description: e?.message, variant: "destructive" });
        }
        continue;
      }
      if (!result) { toast({ title: `Upload failed: ${file.name}`, variant: "destructive" }); continue; }
      const storedPath = result.storedPath;

      // Compared to the stored VALUE. This used to compare against the label
      // "Equipment" while the select stored "equipment", so the scan never ran.
      if (normalizePhotoPhase(photoCategory) === "equipment") {
        setScanning(true);
        try {
          const items = await scanImage(await blobToDataUrl(file));
          if (items.length) {
            const { created, updated } = await upsertScannedEquipment(items, {
              locationId: id,
              waterBodyId: bodyIdFor(activeBody),
              photoPath: storedPath,
              photoId: result?.rowId ?? null,
            });
            toast({ title: `${created} added, ${updated} updated`, description: items.map((eq) => eq.name).join(", ") });
          }
        } catch (err: any) {
          console.error("Equipment scan error:", err);
        } finally {
          if (result?.rowId) {
            await supabase
              .from("location_photos")
              .update({ equipment_scanned_at: new Date().toISOString() })
              .eq("id", result.rowId)
              // `result.rowId` is the photo this screen uploaded moments ago,
              // so it cannot realistically be in the trash. The fence costs
              // nothing and states the intent: never stamp a trashed row.
              .is("deleted_at", null);
          }
          setScanning(false);
        }
      }
    }

    const geo = await geoPromise;
    toast({
      title: `${files.length} photo${files.length !== 1 ? "s" : ""} uploaded`,
      description: geo
        ? `GPS: ${geo.lat.toFixed(5)}, ${geo.lng.toFixed(5)}`
        : "No GPS — enable Location permission so downloaded photos carry coordinates.",
    });
    setPhotoUploading(false);
    setPhotoCategory("untagged");
    e.target.value = "";
    invalidate();
  };

  // Group photos by date
  const photosByDate = useMemo(() => {
    const filtered = activePhotoTag === "all"
      ? photos
      : activePhotoTag === "untagged"
        ? photos.filter((p: any) => !p.category)
        : photos.filter((p: any) => p.category === activePhotoTag);

    const groups: Record<string, any[]> = {};
    for (const p of filtered) {
      const dateKey = new Date(p.created_at).toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric" });
      if (!groups[dateKey]) groups[dateKey] = [];
      groups[dateKey].push(p);
    }
    return groups;
  }, [photos, activePhotoTag]);

  // The grid's displayed order, flattened: what a tapped tile hands the lightbox.
  const displayedPhotos: PoolPhotoRow[] = useMemo(() => Object.values(photosByDate).flat(), [photosByDate]);
  const photoById = useMemo(
    () => new Map<string, PoolPhotoRow>(photos.map((p: PoolPhotoRow): [string, PoolPhotoRow] => [p.id, p])),
    [photos],
  );
  // A photo trashed since the lightbox opened simply drops out of the walk.
  const lightboxPhotos = useMemo(
    () =>
      lightbox
        ? lightbox.ids
            .map((pid) => photoById.get(pid))
            .filter((p): p is PoolPhotoRow => !!p)
            .map(toLightboxPhoto)
        : null,
    [lightbox, photoById],
  );
  const lightboxIndex =
    lightbox && lightboxPhotos ? Math.max(0, lightboxPhotos.findIndex((p) => p.id === lightbox.current)) : 0;
  const lightboxPhoto = lightboxPhotos?.[lightboxIndex] ?? null;
  const lightboxRow = lightboxPhoto ? photoById.get(lightboxPhoto.id) : undefined;
  const openPhotoLightbox = (p: PoolPhotoRow) =>
    setLightbox({ ids: displayedPhotos.map((d) => d.id), current: p.id });

  // /photos signs video URLs for its whole feed. This page holds no signed
  // URLs at all (StorageImage signs each thumbnail itself), so sign only the
  // one video actually up in the lightbox. Photos need nothing here: the
  // lightbox fetches its own full-size image.
  const lightboxVideoPath = lightboxPhoto?.media_type === "video" ? lightboxPhoto.photo_url : null;
  const { data: lightboxVideoUrl } = useQuery({
    queryKey: ["location-photo-video-url", lightboxVideoPath],
    queryFn: async () => (lightboxVideoPath ? getSignedUrl(lightboxVideoPath, 3600) : null),
    enabled: !!lightboxVideoPath,
    staleTime: 50 * 60 * 1000,
  });

  const getInitials = (name: string) => {
    if (!name) return "?";
    return name.split(" ").map((w: string) => w[0]).join("").toUpperCase().slice(0, 2);
  };

  const downloadPhoto = async (p: any) => {
    if (!p.photo_url) { toast({ title: "Error", description: "Photo file missing", variant: "destructive" }); return; }
    const parsed = parseStoredPath(p.photo_url);
    if (!parsed) { toast({ title: "Error", description: "Invalid photo path", variant: "destructive" }); return; }
    const { data, error } = await supabase.storage.from(parsed.bucket).download(parsed.path);
    if (error || !data) { toast({ title: "Error", description: error?.message || "Could not download photo", variant: "destructive" }); return; }
    const ext = parsed.path.split(".").pop() || "jpg";
    const filename = p.caption ? `${p.caption.replace(/[^\w.-]+/g, "_")}.${ext}` : parsed.path.split("/").pop() || `photo-${p.id}.${ext}`;
    const ok = await saveBlob(data, filename);
    if (ok) sonnerToast.success("Photo downloaded");
  };

  // Checklist
  const saveChecklist = async () => {
    if (!checklistForm.name.trim()) { toast({ title: "Recommendation required", variant: "destructive" }); return; }
    const validItems = checklistForm.items.filter(i => i.label.trim());
    if (!validItems.length) { toast({ title: "Add at least one note", variant: "destructive" }); return; }
    const { data: tmpl, error } = await supabase.from("checklist_templates").insert({
      name: checklistForm.name.trim(), property_id: id!, created_by: user?.id,
    }).select().single();
    if (error || !tmpl) { toast({ title: "Error", variant: "destructive" }); return; }
    await supabase.from("checklist_items").insert(validItems.map((item, i) => ({
      template_id: tmpl.id, label: item.label.trim(), sort_order: i,
    })));
    toast({ title: "Opportunity created" });
    setChecklistDialog(false);
    setChecklistForm({ name: "", items: [{ label: "" }] });
    invalidate();
  };

  // Generic delete. A "reading" is one row per value in `readings`, grouped by
  // visit — the delete target carries that visit id rather than a single row id.
  const confirmDelete = async () => {
    if (!deleteTarget) return;
    const { type, id: targetId } = deleteTarget;
    const { error } =
      type === "equipment"
        ? await supabase.from("equipment").delete().eq("id", targetId)
        : type === "reading"
          ? await supabase.from("readings").delete().eq("visit_id", targetId)
          : await supabase.from("checklist_templates").delete().eq("id", targetId);
    if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }
    toast({ title: "Deleted" });
    setDeleteTarget(null);
    invalidate();
  };

  // Pool Guide save

  // Guide media upload
  const handleGuideMediaUpload = async (e: React.ChangeEvent<HTMLInputElement>, mediaType: string) => {
    const file = e.target.files?.[0];
    if (!file || !id) return;
    if (!companyId) {
      toast({ title: "Upload failed", description: "Your account isn't linked to a company yet.", variant: "destructive" });
      return;
    }
    let guideId = poolGuide?.id;
    if (!guideId) {
      const { data, error } = await supabase.from("pool_guides").insert({
        property_id: id, title: "Pool Guide", content: guideFields.content.trim() || "", created_by: user?.id!,
      }).select().single();
      if (error || !data) { toast({ title: "Error creating guide", variant: "destructive" }); return; }
      guideId = data.id;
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
    const path = tenantPath(companyId, "guide-media", id, `${Date.now()}.${ext}`);
    const { error: upErr } = await supabase.storage.from("guide-media").upload(path, blob, { contentType: blob.type || file.type });
    if (upErr) { toast({ title: "Upload failed", description: upErr.message, variant: "destructive" }); setGuideMediaUploading(false); return; }
    const storedPath = `guide-media/${path}`;
    await supabase.from("guide_media").insert({
      guide_id: guideId, property_id: id, media_url: storedPath, media_type: mediaType, uploaded_by: user?.id,
    });
    setGuideMediaUploading(false);
    toast({ title: `${mediaType.charAt(0).toUpperCase() + mediaType.slice(1)} uploaded` });
    e.target.value = "";
    invalidate();
  };

  const deleteGuideMedia = async (mediaId: string) => {
    // Look up the storage path before deleting the row. The row is the only
    // record of where the blob lives, so if this read fails the delete must not
    // proceed — otherwise the pointer is gone and the file is stranded in the
    // bucket with nothing left that knows its name.
    const { data: row, error: lookupError } = await supabase.from("guide_media").select("media_url").eq("id", mediaId).maybeSingle();
    if (lookupError) { toast({ title: "Couldn't delete media", description: `Storage path lookup failed: ${lookupError.message}`, variant: "destructive" }); return; }
    const { error } = await supabase.from("guide_media").delete().eq("id", mediaId);
    if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }
    if (row?.media_url) removeStoredPaths([row.media_url]).catch(() => {});
    toast({ title: "Media deleted" });
    invalidate();
  };

  const updateGuideMediaCaption = async (mediaId: string, caption: string) => {
    const { error } = await supabase.from("guide_media").update({ caption: caption || null }).eq("id", mediaId);
    if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }
  };

  const saveGuideNotes = async () => {
    const payload = {
      content: guideFields.content.trim() || null,
      updated_by: user?.id,
    };
    let error;
    if (poolGuide) {
      ({ error } = await supabase.from("pool_guides").update(payload).eq("id", poolGuide.id));
    } else {
      ({ error } = await supabase.from("pool_guides").insert({ ...payload, property_id: id!, title: "Pool Guide", created_by: user?.id! }));
    }
    if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }
    toast({ title: "Notes saved" });
    invalidate();
  };

  const openLocEdit = () => {
    setLocForm(buildLocForm());
    setEditingDetails(true);
  };

  const saveLocEdit = async () => {
    if (!locForm.address?.trim()) { toast({ title: "Address is required", variant: "destructive" }); return; }
    if (!locForm.city?.trim()) { toast({ title: "City is required", variant: "destructive" }); return; }
    if (!locForm.state?.trim()) { toast({ title: "State is required", variant: "destructive" }); return; }
    if (!locForm.zip?.trim()) { toast({ title: "Zip is required", variant: "destructive" }); return; }
    const addrError = validateAddressParts({ address: locForm.address, state: locForm.state, zip: locForm.zip });
    if (addrError) { toast({ title: "Check the address", description: addrError, variant: "destructive" }); return; }
    const costStr = locForm.service_cost?.replace(/[^0-9.]/g, "");
    // "Multiple" is a display state, not a technician — it must never be written
    // to agent_id.
    const isMultiTech = locForm.assigned_agent_id === MULTI_TECH;
    const newAgent = !isMultiTech && locForm.assigned_agent_id && locForm.assigned_agent_id !== "none"
      ? locForm.assigned_agent_id
      : null;
    // A pool that is (or is becoming) Monthly Active must have a service cost.
    const willBeMonthly = !!location?.monthly_service_client || !!newAgent || isMultiTech;
    if (willBeMonthly && !(costStr && parseFloat(costStr) > 0)) {
      toast({ title: "Service Cost is required", description: "Monthly Active pools must have a service cost greater than $0.", variant: "destructive" });
      return;
    }
    // Days are rows, so "which days" is a set, not a number. Sunday is 0, and
    // an empty set is legitimate: the pool is simply not on anybody's route.
    const newDays: number[] = Array.isArray(locForm.service_days) ? locForm.service_days : [];
    const frequencyForDays = (locForm.visit_frequency as VisitFrequency) || "weekly";
    const mismatch = dayCountMismatch(frequencyForDays, newDays.length);
    if (mismatch) {
      toast({ title: "Days don't match the frequency", description: mismatch, variant: "destructive" });
      return;
    }
    // If any address part changed, re-geocode using the FULL address
    // (street + city + state + zip) so the map pin lands on the right house.
    const addressChanged =
      locForm.address.trim() !== (location?.address || "") ||
      locForm.city.trim() !== (location?.city || "") ||
      locForm.zip.trim() !== (location?.zip || "");
    const coords = addressChanged
      ? await coordsFor({
          address: locForm.address,
          city: locForm.city,
          state: normalizeState(locForm.state) || locForm.state,
          zip: locForm.zip,
        })
      : {};
    // The flat "location" is four records: the property itself, its primary body
    // of water, its active route assignment and its active service agreement.
    const frequency = toVisitFrequency(locForm.visit_frequency);
    const { error } = await supabase.from("properties").update({
      nickname: locForm.name?.trim() || locForm.address.trim(), line1: locForm.address.trim(),
      city: locForm.city.trim(), state: normalizeState(locForm.state) || locForm.state.trim(),
      postal_code: locForm.zip.trim(),
      ...(coords.lat != null ? { latitude: coords.lat, longitude: coords.lng } : {}),
      gate_code: locForm.gate_code || null, pet_info: locForm.pet_info || null,
      service_notes: locForm.service_notes || null, access_notes: locForm.notes || null,
      preferred_time: locForm.preferred_time || null,
      zone: locForm.zone || null,
      has_screen_enclosure: !!locForm.has_screen_enclosure,
      heavy_debris_load: !!locForm.heavy_debris_load,
      active: !!locForm.active,
    }).eq("id", id!);
    if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }

    const { error: waterError } = await updatePrimaryBodyOfWater(id!, {
      pool_size: locForm.pool_size || null,
      // Saving null is a real answer ("nobody has decided yet"), never a default.
      pool_type: toPoolClass(locForm.pool_type),
      surface_type: locForm.pool_surface || null, chemical_preferences: locForm.chemical_preferences || null,
    });
    if (waterError) { toast({ title: "Error", description: waterError.message, variant: "destructive" }); return; }
    const { error: spaError } = await setAttachedSpa(id!, !!locForm.has_spa);
    if (spaError) { toast({ title: "Error", description: spaError.message, variant: "destructive" }); return; }
    // One row per serviced weekday. Leaving the technician on "Multiple" passes
    // `undefined`, which tells the reconciler not to touch who runs each day.
    const { error: routeError, result: routeResult } = await setServiceDays(id!, {
      days: newDays,
      frequency,
      agentId: locForm.assigned_agent_id === MULTI_TECH ? undefined : newAgent,
    });
    if (routeError) { toast({ title: "Error", description: routeError.message, variant: "destructive" }); return; }
    const routeChanged = routeResult.changed;
    // Service cost is locked once set — only admins may change it.
    if (!serviceCostLocked && costStr && location?.customer_id) {
      // service_cost is stored in cents — convert dollars → cents on save.
      const { error: agreementError } = await upsertServiceAgreement(location.customer_id, id!, {
        serviceCost: Math.round(parseFloat(costStr) * 100),
        monthly: !!location?.monthly_service_client,
        visitFrequency: frequency,
      });
      if (agreementError) { toast({ title: "Error", description: agreementError.message, variant: "destructive" }); return; }
    }

    if (routeChanged) {
      const today = toDateOnlyString(new Date());
      // Clear future scheduled visits, then rebuild them from the updated route assignment
      await supabase.from("visits").delete().eq("property_id", id!).gte("scheduled_date", today).eq("status", "scheduled");
      const { error: matErr } = await supabase.functions.invoke("materialize-visits", { body: { days_ahead: 60 } });
      if (matErr) {
        toast({ title: "Saved, but visits didn't rebuild", description: matErr.message, variant: "destructive" });
      } else {
        toast({ title: "Location updated", description: "Future visits reassigned." });
      }
      queryClient.invalidateQueries({ queryKey: ["route-assignments"] });
      queryClient.invalidateQueries({ queryKey: ["visits"] });
    } else {
      toast({ title: "Location updated" });
    }
    setEditingDetails(false);
    invalidate();
  };

  const handleToggleMonthly = async (checked: boolean) => {
    if (!checked && !isAdmin) {
      setConfirmDisableMonthly(true);
      return;
    }
    if (checked && !(Number(location?.service_cost) > 0)) {
      toast({ title: "Service Cost is required", description: "Add a service cost in Details before making this pool Monthly Active.", variant: "destructive" });
      return;
    }
    if (checked && !isAdmin && location && location.active === false) {
      toast({ title: "Pool is archived", description: "Restore this pool to active before making it a Monthly Service Client.", variant: "destructive" });
      return;
    }
    // Monthly is the active agreement's rate type — there is no separate flag.
    const { error, applied } = await setMonthlyBilling(id!, checked);
    if (error) { toast({ title: checked ? "Couldn't turn on Monthly" : "Couldn't turn off Monthly", description: humanizeError(error), variant: "destructive" }); return; }
    if (!applied) { toast({ title: "No service agreement", description: "Add a service cost in Details before changing the Monthly status.", variant: "destructive" }); return; }
    toast({ title: checked ? "Monthly on" : "Non-Monthly" });
    invalidate();
    queryClient.invalidateQueries({ queryKey: ["route-assignments"] });
  };

  const confirmDisableMonthlyNow = async () => {
    const { error, applied } = await setMonthlyBilling(id!, false);
    setConfirmDisableMonthly(false);
    if (error) { toast({ title: "Couldn't turn off Monthly", description: humanizeError(error), variant: "destructive" }); return; }
    if (!applied) { toast({ title: "No service agreement", description: "This pool has no active agreement to bill monthly.", variant: "destructive" }); return; }
    toast({ title: "Monthly disabled", description: "Removed from all route assignments." });
    invalidate();
    queryClient.invalidateQueries({ queryKey: ["route-assignments"] });
  };

  const handleToggleActive = async () => {
    if (!location) return;
    const newActive = !location.active;
    const { error } = await supabase.from("properties").update({ active: newActive }).eq("id", id!);
    if (error) { toast({ title: newActive ? "Couldn't restore pool" : "Couldn't archive pool", description: humanizeError(error), variant: "destructive" }); return; }
    if (!newActive) {
      const today = toDateOnlyString(new Date());
      await supabase.from("visits").delete().eq("property_id", id!).gte("scheduled_date", today).in("status", ["scheduled"]);
    }
    toast({ title: newActive ? "Location restored" : "Location archived" });
    invalidate();
  };

  const handleDeleteLocation = async () => {
    const { error } = await supabase.from("properties").delete().eq("id", id!);
    if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }
    setDeleteDialog(false);
    toast({ title: "Location deleted" });
    navigate("/pools");
  };

  if (loading) return <div className="flex items-center justify-center min-h-[400px]"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;
  if (!location) return <div className="p-4"><p className="text-muted-foreground">Location not found</p></div>;

  const customer = location.customers;

  return (
    <div className="min-h-screen pb-24 pt-2 px-2 md:px-4 max-w-4xl mx-auto">
      {/* Header */}
      <div className="sticky top-0 z-30 md:static bg-background/95 md:bg-transparent backdrop-blur-sm md:backdrop-blur-none -mx-2 px-2 md:mx-0 md:px-0 py-2 md:py-0 mb-2 md:mb-3 border-b border-border/40 md:border-b-0 flex items-center gap-3">
        <button onClick={() => navigate(-1)} className="p-2 rounded-lg hover:bg-muted"><ArrowLeft className="h-5 w-5" /></button>
        <div className="flex-1 min-w-0">
          <h1 className="text-lg font-bold text-foreground truncate">{location.name}</h1>
          <p className="text-xs text-muted-foreground truncate"><span className="text-primary cursor-pointer hover:underline" onClick={() => navigate(`/customer/${customer?.id}`)}>{customer?.name}</span> • {location.address}</p>
        </div>
        {canEdit && !editingDetails && <Button size="sm" variant="outline" onClick={openLocEdit}><Pencil className="h-3.5 w-3.5 mr-1" /> Edit</Button>}
        {editingDetails && (
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => setEditingDetails(false)}>Cancel</Button>
            <Button size="sm" onClick={saveLocEdit}>Save</Button>
          </div>
        )}
      </div>

      {/* Route Assignment Summary - compact on mobile */}
      {isMobile ? (
        <div className="rounded-lg border border-border bg-card p-2.5 mb-2 space-y-1.5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-4 text-xs">
              <span><span className="text-muted-foreground">Tech:</span> <span className="font-semibold text-foreground">{techsLabel}</span></span>
              <span><span className="text-muted-foreground">Day:</span> <span className="text-foreground">{daysLabel}</span></span>
            </div>
            {canEdit && (
              <div className="flex items-center gap-2">
                <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${location.monthly_service_client ? "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400" : "bg-destructive/10 text-destructive"}`}>
                  {location.monthly_service_client ? "Monthly" : "Non-Monthly"}
                </span>
                {isAdmin && (
                  <Switch
                    checked={!!location.monthly_service_client}
                    onCheckedChange={handleToggleMonthly}
                    aria-label="Toggle monthly service status"
                  />
                )}
              </div>
            )}
          </div>
          <div className="flex items-center justify-between">
            <span className="text-xs text-muted-foreground">{freqLabel}</span>
            <a href={getNavigationUrl(location.address)} onClick={(e) => openNavigation(location.address, e)} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1 text-xs text-primary font-medium">
              <Navigation className="h-3.5 w-3.5" /> Navigate
            </a>
          </div>
        </div>
      ) : (
        <>
          <div className="rounded-lg border border-border bg-card p-3 mb-3 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-muted-foreground">Tech:</span>
                <span className="text-sm font-semibold text-foreground">{techsLabel}</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-muted-foreground">Day:</span>
                <span className="text-sm text-foreground">{daysLabel}</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-muted-foreground">Freq:</span>
                <span className="text-sm text-foreground">{freqLabel}</span>
              </div>
            </div>
            <div className="flex items-center gap-3">
            {canEdit && (
              <div className="flex items-center gap-2">
                <span className={`text-xs font-semibold ${location.monthly_service_client ? "text-[hsl(var(--success))]" : "text-destructive"}`}>
                  {location.monthly_service_client ? "Monthly Active" : "Non-Monthly"}
                </span>
                {isAdmin ? (
                  <>
                    <Switch
                      checked={!!location.monthly_service_client}
                      onCheckedChange={handleToggleMonthly}
                      aria-label="Toggle monthly service status"
                    />
                    <span className="text-[10px] text-muted-foreground">(billed monthly on the service agreement)</span>
                  </>
                ) : (
                  <span className="text-[10px] text-muted-foreground">
                    (billed monthly on the service agreement)
                  </span>
                )}
              </div>
            )}
              <div className="flex items-center gap-2 border-l border-border pl-3">
                <span className="text-xs font-semibold text-muted-foreground">
                  Visit Reports
                </span>
                {canEdit && (
                  <Switch
                    checked={!!location.send_visit_reports}
                    onCheckedChange={async (v) => {
                      const { error } = await supabase
                        .from("properties")
                        .update({ send_visit_reports: v })
                        .eq("id", id!);
                      if (error) {
                        toast({ title: "Update failed", description: error.message, variant: "destructive" });
                        return;
                      }
                      queryClient.invalidateQueries({ queryKey });
                      toast({ title: v ? "Visit reports enabled" : "Visit reports disabled" });
                    }}
                  />
                )}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-4 mb-3 flex-wrap">
            <a href={getNavigationUrl(location.address)} onClick={(e) => openNavigation(location.address, e)} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 text-sm text-primary hover:underline">
              <Navigation className="h-4 w-4" /> Navigate to location
            </a>
            {canEdit && (
              <button
                type="button"
                onClick={() => setRecordInfoOpen(true)}
                className="flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground underline-offset-2 hover:underline"
              >
                <Info className="h-4 w-4" /> Record details
              </button>
            )}
          </div>
        </>
      )}

      {/* Bodies of water */}
      {id && (
        <WaterBodySelector
          locationId={id}
          value={activeBody}
          onChange={setActiveBody}
          canEdit={canEdit}
          className="mb-3"
        />
      )}

      {/* Tabs */}
      <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
        <TabsList className={`w-full grid h-auto ${isMobile ? "grid-cols-5" : "grid-cols-7"}`}>
          <TabsTrigger value="details" className="text-xs py-2"><Info className="h-3.5 w-3.5 md:mr-1" /><span className="hidden md:inline">Details</span></TabsTrigger>
          <TabsTrigger value="reports" className="text-xs py-2"><FileText className="h-3.5 w-3.5 md:mr-1" /><span className="hidden md:inline">Reports</span></TabsTrigger>
          <TabsTrigger value="photos" className="text-xs py-2"><Camera className="h-3.5 w-3.5 md:mr-1" /><span className="hidden md:inline">Photos</span></TabsTrigger>
          <TabsTrigger value="equipment" className="text-xs py-2"><Wrench className="h-3.5 w-3.5 md:mr-1" /><span className="hidden md:inline">Equipment</span></TabsTrigger>
          {!isMobile && <TabsTrigger value="chemicals" className="text-xs py-2"><Droplets className="h-3.5 w-3.5 md:mr-1" /><span className="hidden md:inline">Chemicals</span></TabsTrigger>}
          {!isMobile && <TabsTrigger value="checklists" className="text-xs py-2"><ClipboardList className="h-3.5 w-3.5 md:mr-1" /><span className="hidden md:inline">Opportunities</span></TabsTrigger>}
          <TabsTrigger value="history" className="text-xs py-2"><Clock className="h-3.5 w-3.5 md:mr-1" /><span className="hidden md:inline">History</span></TabsTrigger>
        </TabsList>

        {/* Details Tab */}
        <TabsContent value="details" className="mt-3">
          {editingDetails ? (
            <div className="grid gap-3 sm:grid-cols-2">
              {[
                { key: "address", label: "Address *" },
                { key: "name", label: "Location Name" },
                { key: "city", label: "City *" }, { key: "state", label: "State *" }, { key: "zip", label: "Zip *" },
                { key: "gate_code", label: "Gate Code" }, { key: "pet_info", label: "Pet Info" },
                { key: "pool_size", label: "Pool Size" },
                { key: "pool_surface", label: "Pool Surface" }, { key: "chemical_preferences", label: "Chemical Prefs" },
                { key: "preferred_time", label: "Preferred Time" },
                { key: "zone", label: "Zone (Inland / Coastal)" },
                // Service cost is money data — managers and admins only.
                ...(canEdit
                  ? [{ key: "service_cost", label: (location?.monthly_service_client || (locForm.assigned_agent_id && locForm.assigned_agent_id !== "none")) ? "Service Cost ($) *" : "Service Cost ($)" }]
                  : []),
              ].map(({ key, label }) => {
                const locked = key === "service_cost" && serviceCostLocked;
                return (
                  <div key={key} className="rounded-lg border border-border p-3">
                    <Label className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">{label}</Label>
                    <Input value={locForm[key] || ""} disabled={locked} onChange={(e) => setLocForm(f => ({ ...f, [key]: e.target.value }))} className="mt-1" />
                    {locked && <p className="text-[10px] text-muted-foreground mt-1">Locked — only an admin can change the service cost once it is set.</p>}
                  </div>
                );
              })}
              <div className="rounded-lg border border-border p-3">
                <Label className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">Pool Class</Label>
                <PoolClassSelect
                  className="mt-1"
                  value={locForm.pool_type}
                  onChange={(v) => setLocForm(f => ({ ...f, pool_type: v }))}
                />
                <p className="text-[10px] text-muted-foreground mt-1">Drives pricing. Leave on “Please select” until it has been decided.</p>
              </div>
              <div className="rounded-lg border border-border p-3">
                <Label className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">Technician</Label>
                <Select value={locForm.assigned_agent_id || "none"} onValueChange={(v) => setLocForm(f => ({ ...f, assigned_agent_id: v }))}>
                  <SelectTrigger className="mt-1"><SelectValue placeholder="Unassigned" /></SelectTrigger>
                  <SelectContent className="bg-popover z-50">
                    <SelectItem value="none">Unassigned</SelectItem>
                    {/* Only offered while the days really are split; choosing a
                        name from here puts every day on that one tech. */}
                    {locForm.assigned_agent_id === MULTI_TECH && (
                      <SelectItem value={MULTI_TECH}>Multiple ({scheduleTechNames.join(", ")})</SelectItem>
                    )}
                    {techOptions.map((t: any) => (
                      <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {locForm.assigned_agent_id === MULTI_TECH && (
                  <p className="text-[10px] text-muted-foreground mt-1">Split across techs — pick a name to move every day to one of them.</p>
                )}
              </div>
              <div className="rounded-lg border border-border p-3">
                <Label className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">Frequency</Label>
                <Select
                  value={locForm.visit_frequency || "weekly"}
                  onValueChange={(v) => setLocForm(f => ({ ...f, visit_frequency: v }))}
                >
                  <SelectTrigger className="mt-1" data-testid="service-frequency-select"><SelectValue /></SelectTrigger>
                  <SelectContent className="bg-popover z-50">
                    {/* "custom" is not offered, only preserved: it is what the
                        importers record for a cadence with no enum member. */}
                    {locForm.visit_frequency === "custom" && <SelectItem value="custom">Custom</SelectItem>}
                    {SERVICE_FREQUENCY_OPTIONS.map((o) => (
                      <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="rounded-lg border border-border p-3">
                <Label className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">Days</Label>
                <ServiceDayPicker
                  className="mt-2"
                  value={Array.isArray(locForm.service_days) ? locForm.service_days : []}
                  onChange={(days) => setLocForm(f => ({ ...f, service_days: days }))}
                />
                {(() => {
                  const picked = Array.isArray(locForm.service_days) ? locForm.service_days : [];
                  const mismatch = dayCountMismatch(locForm.visit_frequency as VisitFrequency, picked.length);
                  if (mismatch) return <p className="text-[10px] text-destructive mt-1.5">{mismatch}</p>;
                  if (picked.length === 0) {
                    return <p className="text-[10px] text-muted-foreground mt-1.5">No days selected — saving takes this pool off the route.</p>;
                  }
                  return <p className="text-[10px] text-muted-foreground mt-1.5">Each day is its own stop. Changing the tech or days updates all future scheduled visits.</p>;
                })()}
              </div>
              <div className="rounded-lg border border-border p-3 sm:col-span-2">
                <Label className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">Add-ons</Label>
                <div className="mt-2 flex flex-wrap gap-4">
                  {[
                    { key: "has_spa", label: "Attached spa" },
                    { key: "has_screen_enclosure", label: "Screen enclosure" },
                    { key: "heavy_debris_load", label: "Heavy tree / debris load" },
                  ].map(({ key, label }) => (
                    <label key={key} className="flex items-center gap-2 text-sm cursor-pointer">
                      <input
                        type="checkbox"
                        checked={!!locForm[key]}
                        onChange={(e) => setLocForm(f => ({ ...f, [key]: e.target.checked }))}
                        className="h-4 w-4"
                      />
                      {label}
                    </label>
                  ))}
                </div>
              </div>
              <div className="rounded-lg border border-border p-3 sm:col-span-2 flex items-center justify-between">
                <div>
                  <Label className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">Status</Label>
                  <p className="text-sm mt-0.5">{locForm.active ? "Active" : "Archived"}</p>
                </div>
                <Switch
                  checked={!!locForm.active}
                  onCheckedChange={(v) => setLocForm(f => ({ ...f, active: v }))}
                />
              </div>
              <div className="rounded-lg border border-border p-3 sm:col-span-2">
                <Label className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">Service Notes</Label>
                <Textarea value={locForm.service_notes || ""} onChange={(e) => setLocForm(f => ({ ...f, service_notes: e.target.value }))} rows={2} className="mt-1" />
              </div>
              <div className="rounded-lg border border-border p-3 sm:col-span-2">
                <Label className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">Notes</Label>
                <Textarea value={locForm.notes || ""} onChange={(e) => setLocForm(f => ({ ...f, notes: e.target.value }))} rows={2} className="mt-1" />
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              {/* Visits: past in red, next in green */}
              <div className="rounded-lg border border-border overflow-hidden">
                <div className="px-3 py-2 border-b border-border bg-muted/30">
                  <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">Visits</p>
                </div>
                {(() => {
                  const today = toDateOnlyString(new Date());
                  const all = [...(history as any[])].sort((a, b) =>
                    String(a.scheduled_date).localeCompare(String(b.scheduled_date)));
                  const next = all.find((v) => String(v.scheduled_date) >= today && v.status === "scheduled");
                  const past = all
                    .filter((v) => String(v.scheduled_date) < today)
                    .slice(-2)
                    .reverse();
                  const rows = [
                    ...(next ? [{ v: next, upcoming: true }] : []),
                    ...past.map((v) => ({ v, upcoming: false })),
                  ];
                  if (rows.length === 0) {
                    return <p className="px-3 py-3 text-sm text-muted-foreground">No visits recorded</p>;
                  }
                  return rows.map(({ v, upcoming }) => (
                    <div key={v.id} className="flex items-center justify-between gap-2 px-3 py-2 border-b border-border/60 last:border-0">
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-foreground truncate">
                          {v.agent_id ? techNames[v.agent_id] || "Unknown tech" : "Unassigned"}
                        </p>
                        <p className="text-[11px] text-muted-foreground truncate">
                          {VISIT_TYPE_LABELS[v.visit_type] || v.visit_type}
                        </p>
                      </div>
                      <div className="text-right shrink-0">
                        <p className={`text-sm font-semibold ${upcoming ? "text-emerald-600" : "text-destructive"}`}>
                          {parseDateOnly(v.scheduled_date).toLocaleDateString()}
                        </p>
                        <p className={`text-[11px] ${upcoming ? "text-emerald-600/80" : "text-destructive/80"}`}>
                          {upcoming ? "Next visit" : VISIT_STATUS_LABELS[displayStatus(v)] || MISSED_LABEL}
                        </p>
                      </div>
                    </div>
                  ));
                })()}
              </div>

              {/* Compact service summary */}
              <div className="grid grid-cols-2 gap-2">
                {([
                  { label: scheduleTechNames.length > 1 ? "Technicians" : "Technician", value: techsLabel },
                  { label: scheduleDays.length > 1 ? "Days" : "Day", value: daysLabel },
                  { label: scheduleFreqs.length > 1 ? "Frequencies" : "Frequency", value: freqLabel },
                  // Not hidden behind the admin section: an undecided class is
                  // something the office needs to see, because it blocks pricing.
                  { label: "Pool Class", value: poolClassLabelText },
                  { label: "Preferred Time", value: location.preferred_time },
                  { label: "Gate Code", value: location.gate_code },
                  { label: "Pet Info", value: location.pet_info },
                  // service_cost is stored in cents — display in dollars.
                  // Money data: visible to managers and admins only.
                  ...(canEdit
                    ? [{ label: "Service Cost", value: location.service_cost ? `$${(Number(location.service_cost) / 100).toFixed(2)}` : null }]
                    : []),
                  { label: "Status", value: location.active ? "Active" : "Archived" },
                ]).map((field) => (
                  <div key={field.label} className="rounded-lg border border-border px-2.5 py-1.5">
                    <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">{field.label}</p>
                    <p className="text-sm text-foreground leading-tight truncate">{field.value || "—"}</p>
                  </div>
                ))}
              </div>

              {([
                { label: "Address", value: `${location.address}${location.city ? `, ${location.city}` : ""}${location.state ? ` ${location.state}` : ""} ${location.zip || ""}` },
                { label: "Service Notes", value: location.service_notes },
                { label: "Notes", value: location.notes },
              ]).filter((f) => f.value).map((field) => (
                <div key={field.label} className="rounded-lg border border-border px-2.5 py-1.5">
                  <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">{field.label}</p>
                  <p className="text-sm text-foreground leading-snug">{field.value}</p>
                </div>
              ))}
              {isAdmin && (
                <details className="sm:col-span-2 rounded-lg border border-border/60 bg-muted/20 group">
                  <summary className="cursor-pointer select-none px-3 py-2.5 text-xs font-semibold text-muted-foreground uppercase tracking-wider flex items-center justify-between">
                    <span>Pool Details (Admin Only)</span>
                    <span className="text-[10px] font-normal normal-case tracking-normal opacity-60 group-open:opacity-0 transition-opacity">Click to expand</span>
                  </summary>
                  <div className="grid gap-3 sm:grid-cols-2 p-3 pt-0">
                    {[
                      { label: "Pool Size", value: location.pool_size },
                      { label: "Pool Surface", value: location.pool_surface },
                      { label: "Zone", value: location.zone },
                      { label: "Add-ons", value: [
                        location.has_spa && "Attached spa",
                        location.has_screen_enclosure && "Screen enclosure",
                        location.heavy_debris_load && "Heavy tree / debris load",
                      ].filter(Boolean).join(", ") || null },
                      { label: "Chemical Prefs", value: location.chemical_preferences },
                    ].map((field) => (
                      <div key={field.label} className="rounded-lg border border-border p-3 bg-card">
                        <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">{field.label}</p>
                        <p className="text-sm text-foreground mt-0.5">{field.value || "—"}</p>
                      </div>
                    ))}
                  </div>
                </details>
              )}
            </div>
          )}

          {/* Archive/Restore Button - below notes, admin & manager only */}
          {canEdit && (
            <div className="mt-4 flex justify-end gap-2">
              {!location.active && isAdmin && (
                <Button
                  variant="outline"
                  className="border-destructive/30 bg-destructive/10 text-destructive hover:bg-destructive/20"
                  onClick={() => setDeleteDialog(true)}
                >
                  Delete Location
                </Button>
              )}
              <Button
                variant="outline"
                className={location.active
                  ? "border-destructive/30 bg-destructive/10 text-destructive hover:bg-destructive/20"
                  : "border-emerald-600/30 bg-primary/10 text-emerald-600 hover:bg-primary/20"}
                onClick={() => {
                  if (location.active) {
                    setArchiveConfirmText("");
                    setArchiveDialog(true);
                  } else {
                    handleToggleActive();
                  }
                }}
              >
                {location.active ? "Archive Location" : "Activate Location"}
              </Button>
            </div>
          )}
        </TabsContent>

        {/* Reports Tab */}
        <TabsContent value="reports" className="mt-3">
          {id && (
            <LocationReportsTab
              locationId={id}
              customerId={(location as any)?.customer_id ?? null}
              canEdit={canEdit}
            />
          )}
          <RecordProvenance record={location as any} className="px-1 mt-4" createdLabel="Property created" />
        </TabsContent>

        {/* Photos Tab */}
        <TabsContent value="photos" className="mt-3">
          <div className="flex items-center gap-2 mb-3 flex-wrap">
            {canEdit && (
              <>
                <Select value={photoCategory} onValueChange={setPhotoCategory}>
                  <SelectTrigger className="w-40 h-8 text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="untagged">Untagged</SelectItem>
                    {PHOTO_TAGS.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
                  </SelectContent>
                </Select>
                <Button size="sm" variant="outline" onClick={() => photoRef.current?.click()} disabled={photoUploading || scanning}>
                  {photoUploading ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : <Upload className="h-3.5 w-3.5 mr-1" />}
                  {scanning ? "Scanning..." : "Upload"}
                </Button>
              </>
            )}
            <div className="flex gap-1 ml-auto">
              {["all", "untagged", ...PHOTO_TAGS.map((t) => t.value)].map((tag) => (
                <button key={tag} onClick={() => setActivePhotoTag(tag)}
                  className={`px-2 py-1 text-[10px] font-medium rounded ${activePhotoTag === tag ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:bg-muted/80"}`}>
                  {tag === "all" ? "All" : tag === "untagged" ? "Untagged" : photoPhaseLabel(tag)}
                </button>
              ))}
            </div>
          </div>
          {Object.entries(photosByDate).map(([dateKey, datePhotos]) => (
            <div key={dateKey} className="mb-4">
              <div className="flex items-center gap-2 mb-2">
                <h3 className="text-xs font-semibold text-muted-foreground">{dateKey}</h3>
              </div>
              <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 gap-2">
                {datePhotos.map((p: any) => (
                  <div key={p.id} className="relative group rounded-lg overflow-hidden border border-border">
                    {/* The tile is a real button: tappable on a phone, focusable on a desktop, and it opens the same lightbox /photos uses. */}
                    <button
                      type="button"
                      onClick={() => openPhotoLightbox(p)}
                      aria-label={p.caption ? `Open photo: ${p.caption}` : "Open photo"}
                      className="block w-full cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
                    >
                      <StorageImage storedPath={p.photo_url} className="w-full aspect-square object-cover" alt={p.caption || ""} loading="lazy" />
                    </button>
                    <div className="absolute bottom-0 inset-x-0 bg-gradient-to-t from-black/60 to-transparent p-1.5 pointer-events-none">
                      <div className="flex items-center gap-1">
                        <div className="h-5 w-5 rounded-full bg-primary/20 text-primary text-[8px] font-bold flex items-center justify-center">{getInitials(p.uploader_name)}</div>
                        <span className="text-[9px] text-white/90 truncate">{p.uploader_name}</span>
                      </div>
                    </div>
                    {p.category && <span className="absolute top-1 right-1 text-[8px] font-semibold bg-primary/80 text-white px-1.5 py-0.5 rounded pointer-events-none">{photoPhaseLabel(p.category)}</span>}
                    <button
                      onClick={() => downloadPhoto(p)}
                      className="absolute top-1 left-1 p-1 rounded bg-black/60 text-white opacity-0 group-hover:opacity-100 transition-opacity hover:bg-black/80"
                      aria-label="Download photo"
                    >
                      <Download className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ))}
          {photos.length === 0 && <p className="text-sm text-muted-foreground text-center py-8">No photos yet</p>}
        </TabsContent>

        {/* Equipment Tab */}
        <TabsContent value="equipment" className="mt-3">
          <div className="flex items-center justify-between mb-3">
            <h3 className="font-semibold text-foreground">Equipment ({equipment.length})</h3>
            {canEdit && (
              <div className="flex gap-2">
                <input ref={equipScanRef} type="file" accept="image/*" className="hidden" onChange={handleEquipmentScan} />
                <Button size="sm" variant="outline" onClick={handleMergeDuplicates} disabled={merging}>
                  {merging ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : null}
                  Merge duplicates
                </Button>
                <Button size="sm" variant="outline" onClick={() => equipScanRef.current?.click()} disabled={scanning}>
                  {scanning ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : <ScanSearch className="h-3.5 w-3.5 mr-1" />}
                  {scanning ? "Scanning..." : "AI Scan"}
                </Button>
                <Button size="sm" onClick={() => openEquipForm()}><Plus className="h-3.5 w-3.5 mr-1" /> Add</Button>
              </div>
            )}
          </div>
          {/* Required / optional equipment coverage */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-3">
            {EQUIPMENT_SLOTS.map((slot) => {
              const found = (equipment as any[]).find((eq) => slot.match(eq.name || "", eq.equipment_type));
              return (
                <div
                  key={slot.key}
                  className={`rounded-lg border p-2 text-xs ${found ? "border-border bg-card" : slot.required ? "border-destructive/50 bg-destructive/5" : "border-dashed border-border"}`}
                >
                  <p className="font-medium text-foreground flex items-center gap-1">
                    {slot.label}
                    {slot.required && <span className="text-destructive">*</span>}
                  </p>
                  <p className={`truncate ${found ? "text-muted-foreground" : slot.required ? "text-destructive" : "text-muted-foreground"}`}>
                    {found ? [found.brand, found.model].filter(Boolean).join(" ") || found.name : slot.required ? "Missing" : "Not installed"}
                  </p>
                </div>
              );
            })}
          </div>
          <div className="space-y-2">
            {equipment.map((eq: any) => (
              <div key={eq.id} className="rounded-lg border border-border p-3 flex items-start justify-between">
                <div className="min-w-0">
                  <p className="font-medium text-sm text-foreground">{eq.name}</p>
                  <p className="text-xs text-muted-foreground">{[eq.brand, eq.model].filter(Boolean).join(" • ")}</p>
                  {eq.serial_number && <p className="text-xs text-muted-foreground">S/N: {eq.serial_number}</p>}
                  {eq.condition && <p className="text-xs text-muted-foreground">Condition: {eq.condition}</p>}
                  {eq.installed_on && <p className="text-xs text-muted-foreground">Installed: {eq.installed_on}</p>}
                </div>
                {canEdit && (
                  <div className="flex gap-1">
                    <button onClick={() => openEquipForm(eq)} className="p-1 rounded hover:bg-muted"><Pencil className="h-3.5 w-3.5 text-muted-foreground" /></button>
                    <button onClick={() => setDeleteTarget({ type: "equipment", id: eq.id, name: eq.name })} className="p-1 rounded hover:bg-destructive/10"><Trash2 className="h-3.5 w-3.5 text-destructive" /></button>
                  </div>
                )}
              </div>
            ))}
            {equipment.length === 0 && <p className="text-sm text-muted-foreground text-center py-8">No equipment recorded</p>}
          </div>
        </TabsContent>

        {/* Chemicals Tab */}
        <TabsContent value="chemicals" className="mt-3">
          <div className="flex items-center justify-between mb-3">
            <h3 className="font-semibold text-foreground">Chemical Readings</h3>
            {canEdit && <Button size="sm" onClick={() => setReadingDialog(true)}><Plus className="h-3.5 w-3.5 mr-1" /> Add Reading</Button>}
          </div>
          {readings.length > 0 ? (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs">Date</TableHead>
                    <TableHead className="text-xs">FC</TableHead>
                    <TableHead className="text-xs">TC</TableHead>
                    <TableHead className="text-xs">pH</TableHead>
                    <TableHead className="text-xs">Alk</TableHead>
                    <TableHead className="text-xs">CH</TableHead>
                    <TableHead className="text-xs">CYA</TableHead>
                    <TableHead className="text-xs">Salt</TableHead>
                    {canEdit && <TableHead className="w-10"></TableHead>}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {readings.map((r: any) => (
                    <TableRow key={r.id}>
                      <TableCell className="text-xs">{new Date(r.reading_date).toLocaleDateString()}</TableCell>
                      <TableCell className="text-xs">{r.free_chlorine ?? "—"}</TableCell>
                      <TableCell className="text-xs">{r.total_chlorine ?? "—"}</TableCell>
                      <TableCell className="text-xs">{r.ph ?? "—"}</TableCell>
                      <TableCell className="text-xs">{r.alkalinity ?? "—"}</TableCell>
                      <TableCell className="text-xs">{r.calcium_hardness ?? "—"}</TableCell>
                      <TableCell className="text-xs">{r.cya ?? "—"}</TableCell>
                      <TableCell className="text-xs">{r.salt_level ?? "—"}</TableCell>
                      {canEdit && (
                        <TableCell>
                          <button onClick={() => setDeleteTarget({ type: "reading", id: r.visit_id, name: "reading" })} className="p-1 hover:bg-destructive/10 rounded">
                            <Trash2 className="h-3 w-3 text-destructive" />
                          </button>
                        </TableCell>
                      )}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground text-center py-8">No chemical readings yet</p>
          )}
        </TabsContent>

        {/* Checklists Tab */}
        <TabsContent value="checklists" className="mt-3">
          <div className="flex items-center justify-between mb-3">
            <h3 className="font-semibold text-foreground">Opportunities</h3>
            {canEdit && <Button size="sm" onClick={() => setChecklistDialog(true)}><Plus className="h-3.5 w-3.5 mr-1" /> Create</Button>}
          </div>
          <div className="space-y-3">
            {templates.map((t: any) => (
              <div key={t.id} className="rounded-lg border border-border p-3">
                <div className="flex items-center justify-between mb-2">
                  <p className="font-medium text-sm text-foreground">{t.name}</p>
                  {canEdit && t.property_id === id && (
                    <button onClick={() => setDeleteTarget({ type: "checklist", id: t.id, name: t.name })} className="p-1 hover:bg-destructive/10 rounded">
                      <Trash2 className="h-3.5 w-3.5 text-destructive" />
                    </button>
                  )}
                </div>
                <div className="space-y-1">
                  {(t.checklist_items || []).sort((a: any, b: any) => a.sort_order - b.sort_order).map((item: any) => (
                    <div key={item.id} className="flex items-center gap-2 text-xs text-muted-foreground">
                      <CheckCircle2 className="h-3 w-3 text-muted-foreground/50" />
                      <span>{item.label}</span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
            {templates.length === 0 && <p className="text-sm text-muted-foreground text-center py-8">No opportunities</p>}
          </div>
        </TabsContent>

        {/* History Tab */}
        <TabsContent value="history" className="mt-3">
          {(isAdmin || isManager) && id && (
            <div className="mb-4">
              <PoolTimeline locationId={id} />
            </div>
          )}
          <h3 className="font-semibold text-foreground mb-3">Recent Visits</h3>
          <div className="space-y-2">
            {history.map((v: any) => (
              <div key={v.id} className="rounded-lg border border-border p-3 flex items-center justify-between">
                <div>
                  <p className="text-sm font-medium text-foreground">{parseDateOnly(v.scheduled_date).toLocaleDateString()}</p>
                  <p className="text-xs text-muted-foreground">{VISIT_TYPE_LABELS[v.visit_type] || v.visit_type}</p>
                </div>
                <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${
                  v.status === "completed" ? "bg-green-100 text-green-700" :
                  v.status === "in_progress" ? "bg-yellow-100 text-yellow-700" :
                  v.status === "skipped" ? "bg-gray-100 text-gray-500" :
                  "bg-blue-100 text-blue-700"
                }`}>{VISIT_STATUS_LABELS[v.status] || v.status}</span>
              </div>
            ))}
            {history.length === 0 && <p className="text-sm text-muted-foreground text-center py-8">No visit history</p>}
          </div>
        </TabsContent>
      </Tabs>

      {/* Equipment Dialog */}
      <Dialog open={equipDialog} onOpenChange={setEquipDialog}>
        <DialogContent>
          <DialogHeader><DialogTitle>{editEquip ? "Edit Equipment" : "Add Equipment"}</DialogTitle><DialogDescription>Enter equipment details</DialogDescription></DialogHeader>
          <div className="space-y-3 py-2">
            <div><Label>Name *</Label><Input value={equipForm.name} onChange={(e) => setEquipForm(f => ({ ...f, name: e.target.value }))} /></div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label>Brand</Label><Input value={equipForm.brand} onChange={(e) => setEquipForm(f => ({ ...f, brand: e.target.value }))} /></div>
              <div><Label>Model</Label><Input value={equipForm.model} onChange={(e) => setEquipForm(f => ({ ...f, model: e.target.value }))} /></div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label>Serial Number</Label><Input value={equipForm.serial_number} onChange={(e) => setEquipForm(f => ({ ...f, serial_number: e.target.value }))} /></div>
              <div><Label>Condition</Label><Input value={equipForm.condition} onChange={(e) => setEquipForm(f => ({ ...f, condition: e.target.value }))} /></div>
            </div>
            <div><Label>Install Date</Label><Input type="date" value={equipForm.install_date} onChange={(e) => setEquipForm(f => ({ ...f, install_date: e.target.value }))} /></div>
            <div><Label>Notes</Label><Textarea value={equipForm.notes} onChange={(e) => setEquipForm(f => ({ ...f, notes: e.target.value }))} rows={2} /></div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEquipDialog(false)}>Cancel</Button>
            <Button onClick={saveEquipment}>{editEquip ? "Save" : "Add"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Reading Dialog */}
      <Dialog open={readingDialog} onOpenChange={setReadingDialog}>
        <DialogContent>
          <DialogHeader><DialogTitle>Add Chemical Reading</DialogTitle><DialogDescription>Record water chemistry values</DialogDescription></DialogHeader>
          <div className="grid grid-cols-3 gap-3 py-2">
            {[
              { key: "free_chlorine", label: "Free Cl" }, { key: "total_chlorine", label: "Total Cl" },
              { key: "ph", label: "pH" }, { key: "alkalinity", label: "Alkalinity" },
              { key: "calcium_hardness", label: "Calcium" }, { key: "cya", label: "CYA" },
              { key: "tds", label: "TDS" }, { key: "salt_level", label: "Salt" },
              { key: "water_temperature", label: "Temp" },
            ].map(({ key, label }) => (
              <div key={key}><Label className="text-xs">{label}</Label><Input type="number" value={(readingForm as any)[key]} onChange={(e) => setReadingForm(f => ({ ...f, [key]: e.target.value }))} /></div>
            ))}
          </div>
          <div><Label className="text-xs">Notes</Label><Textarea value={readingForm.notes} onChange={(e) => setReadingForm(f => ({ ...f, notes: e.target.value }))} rows={2} /></div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setReadingDialog(false)}>Cancel</Button>
            <Button onClick={saveReading}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Checklist Dialog */}
      <Dialog open={checklistDialog} onOpenChange={setChecklistDialog}>
        <DialogContent>
          <DialogHeader><DialogTitle>Create Opportunity</DialogTitle><DialogDescription>Add a recommendation with optional notes</DialogDescription></DialogHeader>
          <div className="space-y-3 py-2">
            <div><Label>Recommendation <span className="text-destructive">*</span></Label><Input value={checklistForm.name} onChange={(e) => setChecklistForm(f => ({ ...f, name: e.target.value }))} placeholder="e.g. Replace pool pump" /></div>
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
                </div>
                {checklistForm.items.length > 1 && (
                  <button type="button" className="p-2" onClick={() => setChecklistForm(f => ({ ...f, items: f.items.filter((_, i) => i !== idx) }))}><X className="h-3.5 w-3.5 text-destructive" /></button>
                )}
              </div>
            ))}
            <Button size="sm" variant="outline" onClick={() => setChecklistForm(f => ({ ...f, items: [...f.items, { label: "" }] }))}>
              <Plus className="h-3 w-3 mr-1" /> Add Note
            </Button>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setChecklistDialog(false)}>Cancel</Button>
            <Button onClick={saveChecklist}>Create</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>


      {/* Delete Confirmation */}
      <Dialog open={!!deleteTarget} onOpenChange={() => setDeleteTarget(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Delete {deleteTarget?.type}?</DialogTitle><DialogDescription>This action cannot be undone.</DialogDescription></DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteTarget(null)}>Cancel</Button>
            <Button variant="destructive" onClick={confirmDelete}>Delete</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>


      {/* Archive Confirmation Dialog */}
      <Dialog open={archiveDialog} onOpenChange={(open) => { setArchiveDialog(open); if (!open) setArchiveConfirmText(""); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Archive Location</DialogTitle>
            <DialogDescription>This will deactivate the location and cancel all future scheduled visits. Type <span className="font-bold text-foreground">archive</span> to confirm.</DialogDescription>
          </DialogHeader>
          <div className="py-2">
            <Input
              placeholder='Type "archive" to confirm'
              value={archiveConfirmText}
              onChange={(e) => setArchiveConfirmText(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setArchiveDialog(false); setArchiveConfirmText(""); }}>Cancel</Button>
            <Button
              variant="destructive"
              disabled={archiveConfirmText.toLowerCase() !== "archive"}
              onClick={() => {
                setArchiveDialog(false);
                setArchiveConfirmText("");
                handleToggleActive();
              }}
            >
              Archive
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Guide Media Lightbox */}
      <DeleteConfirmDialog
        open={deleteDialog}
        onOpenChange={setDeleteDialog}
        title="Delete Location"
        description="This permanently deletes this location and all of its visits, photos, equipment and guides."
        onConfirm={handleDeleteLocation}
      />
      <Dialog open={!!guideMediaPreview} onOpenChange={() => setGuideMediaPreview(null)}>
        <DialogContent className="max-w-3xl p-2">
          <DialogHeader className="sr-only"><DialogTitle>Media Preview</DialogTitle><DialogDescription>Full size media preview</DialogDescription></DialogHeader>
          {guideMediaPreview?.type === "video" ? (
            <video src={guideMediaPreview.url} className="w-full max-h-[80vh] rounded-md" controls autoPlay />
          ) : guideMediaPreview?.type === "audio" ? (
            <div className="flex items-center justify-center p-8">
              <audio src={guideMediaPreview.url} controls autoPlay className="w-full" />
            </div>
          ) : guideMediaPreview ? (
            <img src={guideMediaPreview.url} className="w-full max-h-[80vh] object-contain rounded-md" alt="" />
          ) : null}
        </DialogContent>
      </Dialog>
      {/* A tile opens the same lightbox /photos uses: enlarged image, prev/next through the displayed grid, details panel. */}
      <PhotoLightbox
        photos={lightboxPhotos ?? undefined}
        index={lightboxIndex}
        onIndexChange={(i) => {
          const next = lightboxPhotos?.[i];
          if (next) setLightbox((lb) => (lb ? { ...lb, current: next.id } : lb));
        }}
        photo={lightboxPhoto}
        onClose={() => setLightbox(null)}
        location={location ? { id: location.id, name: location.name ?? "", address: location.address, city: location.city, state: location.state, zip: location.zip } : undefined}
        uploaderName={lightboxRow?.uploader_name || "Unknown"}
        uploaderInitials={getInitials(lightboxRow?.uploader_name || "")}
        videoUrl={lightboxVideoUrl ?? undefined}
        onChanged={invalidate}
      />
      {/* Mobile FAB - add reading / photo */}
      {locFabOpen && (
        <div className="fixed inset-0 z-40 bg-background/60 backdrop-blur-sm md:hidden" onClick={() => setLocFabOpen(false)} />
      )}
      {/* Hidden file input — always mounted so the mobile FAB "Add Photo" works on any tab and for techs */}
      <input ref={photoRef} type="file" accept="image/*" className="hidden" multiple onChange={handlePhotoUpload} />
      <div className="md:hidden fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom))] right-4 z-50 flex flex-col items-end gap-3">
        {locFabOpen && (
          <div className="flex flex-col items-end gap-2.5 animate-in fade-in slide-in-from-bottom-4 duration-200">
            {[
              { label: "Log Reading", icon: Droplets, action: () => { setLocFabOpen(false); setReadingDialog(true); } },
              { label: "Add Photo", icon: Camera, action: () => { setLocFabOpen(false); photoRef.current?.click(); } },
              { label: "Add Equipment", icon: Wrench, action: () => { setLocFabOpen(false); openEquipForm(); } },
            ].map((item) => (
              <button key={item.label} onClick={item.action} className="flex items-center gap-3">
                <span className="text-sm font-semibold text-foreground bg-card border border-border rounded-full px-3 py-1 shadow-sm">{item.label}</span>
                <div className="h-11 w-11 rounded-full flex items-center justify-center shadow-md bg-card border border-border">
                  <item.icon className="h-5 w-5 text-primary" />
                </div>
              </button>
            ))}
          </div>
        )}
        <button
          onClick={() => setLocFabOpen(!locFabOpen)}
          className={`h-14 w-14 rounded-full flex items-center justify-center shadow-lg transition-all duration-200 ${locFabOpen ? "bg-foreground rotate-45" : "bg-[hsl(43,90%,50%)]"}`}
        >
          <Plus className="h-7 w-7 text-[hsl(200,40%,15%)]" />
        </button>
      </div>
      <Dialog open={recordInfoOpen && canEdit} onOpenChange={setRecordInfoOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Record details</DialogTitle>
            <DialogDescription>Who created and last changed this pool record.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-sm">
            <div className="flex justify-between gap-3">
              <span className="text-muted-foreground">Date created</span>
              <span className="font-medium text-right">
                {location?.created_at ? new Date(location.created_at).toLocaleString() : "—"}
              </span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-muted-foreground">Created by</span>
              <span className="font-medium text-right">{actorName(location?.created_by)}</span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-muted-foreground">Last modified</span>
              <span className="font-medium text-right">
                {location?.updated_at ? new Date(location.updated_at).toLocaleString() : "—"}
              </span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-muted-foreground">Modified by</span>
              <span className="font-medium text-right">
                {actorName(location?.updated_by ?? location?.created_by)}
              </span>
            </div>
            <RecordProvenance record={location as any} variant="panel" createdLabel="Property created" />
            <div className="pt-2 border-t">
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">
                What changed
              </p>
              {locationChanges.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  No field-level changes recorded for this pool yet. Every edit from here on is
                  logged with the field, the old and new value, and who made it.
                </p>
              ) : (
                <div className="space-y-3 max-h-64 overflow-y-auto pr-1">
                  {locationChanges.map((entry: any) => {
                    const changes = Array.isArray(entry?.metadata?.changes) ? entry.metadata.changes : [];
                    return (
                      <div key={entry.id} className="rounded-lg bg-muted/50 p-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-medium capitalize">{entry.action}</span>
                          <span className="text-[11px] text-muted-foreground">
                            {new Date(entry.created_at).toLocaleString()}
                          </span>
                        </div>
                        <p className="text-[11px] text-muted-foreground">by {actorName(entry.user_id)}</p>
                        {changes.length > 0 && (
                          <ul className="mt-1.5 space-y-1">
                            {changes.map((c: any, i: number) => (
                              <li key={i} className="text-[11px] leading-snug">
                                <span className="font-medium">
                                  {String(c.field || "").replace(/_/g, " ").replace(/^\w/, (s: string) => s.toUpperCase())}
                                </span>
                                :{" "}
                                <span className="text-muted-foreground line-through">
                                  {c.from === null || c.from === undefined || c.from === ""
                                    ? "empty"
                                    : c.field === "assigned_agent_id"
                                      ? actorName(String(c.from))
                                      : String(c.from)}
                                </span>{" "}
                                <span aria-hidden>→</span>{" "}
                                <span className="font-medium">
                                  {c.to === null || c.to === undefined || c.to === ""
                                    ? "empty"
                                    : c.field === "assigned_agent_id"
                                      ? actorName(String(c.to))
                                      : String(c.to)}
                                </span>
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
            <Button variant="ghost" onClick={() => setRecordInfoOpen(false)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <AlertDialog open={confirmDisableMonthly} onOpenChange={setConfirmDisableMonthly}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Turn off Monthly Service?</AlertDialogTitle>
            <AlertDialogDescription>
              This will remove this pool from all tech routes. It will no longer
              appear on any weekly schedule until Monthly is turned back on.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={confirmDisableMonthlyNow} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
              Yes, remove from routes
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}