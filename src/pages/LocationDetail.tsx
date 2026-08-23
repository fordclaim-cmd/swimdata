import { RecordProvenance } from "@/components/RecordProvenance";
import PoolTimeline from "@/components/locations/PoolTimeline";
import { humanizeError } from "@/lib/friendly-errors";
import { validateAddressParts, normalizeState } from "@/lib/address-validation";
import { coordsFor } from "@/lib/geocode";
import DeleteConfirmDialog from "@/components/DeleteConfirmDialog";
import { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { useIsMobile } from "@/hooks/use-mobile";
import { StorageImage } from "@/components/StorageImage";
import { useParams, useNavigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { takePhoto } from "@/lib/camera";
import { uploadLocationPhoto } from "@/lib/upload-location-photo";
import { queuePhotoForLater, isNetworkFailure } from "@/lib/photo-outbox";
import { captureGeotag } from "@/lib/image-compress";
import { useAuth } from "@/hooks/useAuth";
import { useTechNames } from "@/hooks/useTechNames";
import { useToast } from "@/hooks/use-toast";
import { toast as sonnerToast } from "sonner";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getDayName, openNavigation, getNavigationUrl, VISIT_TYPE_LABELS, VISIT_STATUS_LABELS } from "@/lib/pool-data";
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
import { removeStoredPaths, parseStoredPath } from "@/lib/storage-utils";
import { tenantPath } from "@/lib/storage-paths";
import { saveBlob } from "@/lib/save-file";
import { EQUIPMENT_SLOTS, scanImage, blobToDataUrl, upsertScannedEquipment, consolidateEquipment, scanPendingEquipmentPhotos } from "@/lib/equipment-scan";
import { parseDateOnly, toDateOnlyString } from "@/lib/date-only";
import { displayStatus, MISSED_LABEL } from "@/lib/visit-status";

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
  const [equipForm, setEquipForm] = useState({ name: "", brand: "", model: "", serial_number: "", condition: "", notes: "", install_date: "", horsepower: "", voltage: "", amperage: "", speed_type: "", size: "", year: "" });

  const [readingDialog, setReadingDialog] = useState(false);
  const [readingForm, setReadingForm] = useState({ free_chlorine: "", total_chlorine: "", ph: "", alkalinity: "", calcium_hardness: "", cya: "", tds: "", salt_level: "", water_temperature: "", notes: "" });

  const [photoUploading, setPhotoUploading] = useState(false);
  const [photoCategory, setPhotoCategory] = useState<string>("untagged");
  const [activePhotoTag, setActivePhotoTag] = useState<string>("all");
  
  const photoRef = useRef<HTMLInputElement>(null);
  const equipScanRef = useRef<HTMLInputElement>(null);
  const [scanning, setScanning] = useState(false);
  const [merging, setMerging] = useState(false);
  const [activeTab, setActiveTab] = useState("details");
  const autoScanRef = useRef<string | null>(null);

  const [checklistDialog, setChecklistDialog] = useState(false);
  const [checklistForm, setChecklistForm] = useState<{ name: string; items: { label: string; requires_photo: boolean; photo_path?: string | null }[] }>({ name: "", items: [{ label: "", requires_photo: false, photo_path: null }] });

  const [deleteTarget, setDeleteTarget] = useState<{ type: string; id: string; name: string } | null>(null);
  const [archiveDialog, setArchiveDialog] = useState(false);
  const [archiveConfirmText, setArchiveConfirmText] = useState("");
  const [deleteDialog, setDeleteDialog] = useState(false);
  const [locFabOpen, setLocFabOpen] = useState(false);

  const [guideFields, setGuideFields] = useState({
    content: "", pool_type_notes: "", unique_items: "", tech_notes: "", instructions: "",
  });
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
      const [{ data: roles }, { data: profs }] = await Promise.all([
        supabase.from("user_roles").select("user_id, role").in("role", ["agent", "manager", "admin"]),
        supabase.from("profiles").select("user_id, full_name"),
      ]);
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
          supabase.from("equipment").select("*").eq("location_id", id).eq("status", "active").order("created_at"),
          supabase.from("chemical_readings").select("*").eq("location_id", id).order("reading_date", { ascending: false }).limit(20),
          supabase.from("location_photos").select("*").eq("location_id", id).is("deleted_at", null).order("created_at", { ascending: false }),
          supabase.from("checklist_templates").select("*, checklist_items(*)").or(`location_id.eq.${id},is_global.eq.true`).order("created_at"),
          // Bound to the near future so the 20-row window covers recent past + the actual
          // next visit, not visits a year+ out (routes are generated far ahead).
          supabase
            .from("visits")
            .select("*")
            .eq("location_id", id)
            .lte("scheduled_date", toDateOnlyString(new Date(Date.now() + 60 * 86400000)))
            .order("scheduled_date", { ascending: false })
            .limit(20),
          supabase.from("pool_guides").select("*, guide_media(*)").eq("location_id", id).order("updated_at", { ascending: false }).limit(1),
          supabase.from("profiles").select("user_id, full_name"),
          supabase
            .from("route_assignments")
            .select("location_id, agent_id, day_of_week, visit_frequency, end_date, active")
            .eq("location_id", id)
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
  const scheduleFreqs: string[] = locationData?.scheduleFreqs ?? [];
  const freqLabel = (scheduleFreqs.length ? scheduleFreqs : [location?.visit_frequency].filter(Boolean))
    .map((f: string) => VISIT_TYPE_LABELS[f] || f)
    .join(", ") || "—";
  const daysLabel = formatDays(scheduleDays, location?.day_of_week);
  const techsLabel = scheduleTechNames.length
    ? scheduleTechNames.join(", ")
    : (assignedTechName || "Unassigned");

  // Sync guide fields when data loads
  useEffect(() => {
    if (poolGuide) {
      setGuideFields({
        content: poolGuide.content || "",
        pool_type_notes: poolGuide.pool_type_notes || "",
        unique_items: poolGuide.unique_items || "",
        tech_notes: poolGuide.tech_notes || "",
        instructions: poolGuide.instructions || "",
      });
    }
  }, [poolGuide]);

  // Sync loc form when location loads
  useEffect(() => {
    if (location) {
      setLocForm({
        name: location.name || "", address: location.address || "", city: location.city || "",
        state: location.state || "", zip: location.zip || "", gate_code: location.gate_code || "",
        pet_info: location.pet_info || "", pool_size: location.pool_size || "",
        pool_type: location.pool_type || "", pool_surface: location.pool_surface || "",
        chemical_preferences: location.chemical_preferences || "",
        // service_cost is stored in cents — the input is dollars.
        service_cost: location.service_cost != null ? (Number(location.service_cost) / 100).toFixed(2) : "",
        service_notes: location.service_notes || "", notes: location.notes || "",
        preferred_time: location.preferred_time || "",
        day_of_week: location.day_of_week == null ? "unassigned" : String(location.day_of_week),
        assigned_agent_id: location.assigned_agent_id || "none",
        visit_frequency: location.visit_frequency || "weekly_maintenance",
        zone: location.zone || "",
        has_spa: !!location.has_spa,
        has_screen_enclosure: !!location.has_screen_enclosure,
        heavy_debris_load: !!location.heavy_debris_load,
        active: location.active !== false,
      });
    }
  }, [location]);

  const invalidate = useCallback(() => {
    queryClient.invalidateQueries({ queryKey });
  }, [queryClient, queryKey]);

  // Equipment CRUD
  const openEquipForm = (eq?: any) => {
    if (eq) {
      setEditEquip(eq);
      setEquipForm({ name: eq.name, brand: eq.brand || "", model: eq.model || "", serial_number: eq.serial_number || "", condition: eq.condition || "", notes: eq.notes || "", install_date: eq.install_date || "", horsepower: eq.horsepower || "", voltage: eq.voltage || "", amperage: eq.amperage || "", speed_type: eq.speed_type || "", size: eq.size || "", year: eq.year || "" });
    } else {
      setEditEquip(null);
      setEquipForm({ name: "", brand: "", model: "", serial_number: "", condition: "", notes: "", install_date: "", horsepower: "", voltage: "", amperage: "", speed_type: "", size: "", year: "" });
    }
    setEquipDialog(true);
  };

  const saveEquipment = async () => {
    if (!equipForm.name.trim()) { toast({ title: "Name required", variant: "destructive" }); return; }
    const payload = {
      location_id: id!, name: equipForm.name.trim(),
      brand: equipForm.brand.trim() || null, model: equipForm.model.trim() || null,
      serial_number: equipForm.serial_number.trim() || null, condition: equipForm.condition.trim() || null,
      notes: equipForm.notes.trim() || null, install_date: equipForm.install_date || null,
      horsepower: equipForm.horsepower.trim() || null, voltage: equipForm.voltage.trim() || null,
      amperage: equipForm.amperage.trim() || null, speed_type: equipForm.speed_type.trim() || null,
      size: equipForm.size.trim() || null, year: equipForm.year.trim() || null,
      water_body_id: bodyIdFor(activeBody),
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

  // Chemical reading
  const saveReading = async () => {
    const nums: Record<string, number | null> = {};
    for (const k of ["free_chlorine", "total_chlorine", "ph", "alkalinity", "calcium_hardness", "cya", "tds", "salt_level", "water_temperature"] as const) {
      const v = (readingForm as any)[k];
      nums[k] = v !== "" ? parseFloat(v) : null;
    }
    const { error } = await supabase.from("chemical_readings").insert({ location_id: id!, recorded_by: user?.id, notes: readingForm.notes.trim() || null, water_body_id: bodyIdFor(activeBody), ...nums });
    if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }
    toast({ title: "Reading saved" });
    setReadingDialog(false);
    setReadingForm({ free_chlorine: "", total_chlorine: "", ph: "", alkalinity: "", calcium_hardness: "", cya: "", tds: "", salt_level: "", water_temperature: "", notes: "" });
    invalidate();
  };

  // Photo upload
  const PHOTO_TAGS = ["Untagged", "Before and After", "Equipment", "Water Condition"];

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
          category: photoCategory !== "untagged" ? photoCategory : null,
          waterBodyId: bodyIdFor(activeBody),
        }, geoPromise);
      } catch (e: any) {
        if (isNetworkFailure(e)) {
          await queuePhotoForLater(file, {
            locationId: id,
            uploadedBy: user?.id ?? null,
            companyId,
            category: photoCategory !== "untagged" ? photoCategory : null,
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

      if (photoCategory === "Equipment") {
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
              .update({ equipment_scanned_at: new Date().toISOString() } as never)
              .eq("id", result.rowId);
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
      name: checklistForm.name.trim(), location_id: id!, created_by: user?.id,
    }).select().single();
    if (error || !tmpl) { toast({ title: "Error", variant: "destructive" }); return; }
    await supabase.from("checklist_items").insert(validItems.map((item, i) => ({
      template_id: tmpl.id, label: item.label.trim(), requires_photo: item.requires_photo, photo_path: item.photo_path || null, sort_order: i,
    })));
    toast({ title: "Opportunity created" });
    setChecklistDialog(false);
    setChecklistForm({ name: "", items: [{ label: "", requires_photo: false, photo_path: null }] });
    invalidate();
  };

  // Generic delete
  const confirmDelete = async () => {
    if (!deleteTarget) return;
    const { type, id: targetId } = deleteTarget;
    const table = type === "equipment" ? "equipment" : type === "reading" ? "chemical_readings" : "checklist_templates";
    const { error } = await supabase.from(table).delete().eq("id", targetId);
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
        location_id: id, content: guideFields.content.trim() || "", created_by: user?.id!,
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
      guide_id: guideId, location_id: id, media_url: storedPath, media_type: mediaType, uploaded_by: user?.id,
    });
    setGuideMediaUploading(false);
    toast({ title: `${mediaType.charAt(0).toUpperCase() + mediaType.slice(1)} uploaded` });
    e.target.value = "";
    invalidate();
  };

  const deleteGuideMedia = async (mediaId: string) => {
    // Look up the storage path before deleting the row.
    const { data: row } = await supabase.from("guide_media").select("media_url").eq("id", mediaId).maybeSingle();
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
      pool_type_notes: guideFields.pool_type_notes.trim() || null,
      unique_items: guideFields.unique_items.trim() || null,
      tech_notes: guideFields.tech_notes.trim() || null,
      instructions: guideFields.instructions.trim() || null,
      updated_by: user?.id,
    };
    let error;
    if (poolGuide) {
      ({ error } = await supabase.from("pool_guides").update(payload).eq("id", poolGuide.id));
    } else {
      ({ error } = await supabase.from("pool_guides").insert({ ...payload, location_id: id!, created_by: user?.id! }));
    }
    if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }
    toast({ title: "Notes saved" });
    invalidate();
  };

  const openLocEdit = () => {
    setLocForm({
      name: location?.name || "", address: location?.address || "", city: location?.city || "",
      state: location?.state || "", zip: location?.zip || "", gate_code: location?.gate_code || "",
      pet_info: location?.pet_info || "", pool_size: location?.pool_size || "",
      pool_type: location?.pool_type || "", pool_surface: location?.pool_surface || "",
      chemical_preferences: location?.chemical_preferences || "",
      // service_cost is stored in cents — the input is dollars.
      service_cost: location?.service_cost != null ? (Number(location.service_cost) / 100).toFixed(2) : "",
      service_notes: location?.service_notes || "", notes: location?.notes || "",
      preferred_time: location?.preferred_time || "",
      day_of_week: location?.day_of_week == null ? "unassigned" : String(location.day_of_week),
      assigned_agent_id: location?.assigned_agent_id || "none",
      visit_frequency: location?.visit_frequency || "weekly_maintenance",
      zone: location?.zone || "",
      has_spa: !!location?.has_spa,
      has_screen_enclosure: !!location?.has_screen_enclosure,
      heavy_debris_load: !!location?.heavy_debris_load,
      active: location?.active !== false,
    });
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
    const newAgent = locForm.assigned_agent_id && locForm.assigned_agent_id !== "none" ? locForm.assigned_agent_id : null;
    // A pool that is (or is becoming) Monthly Active must have a service cost.
    const willBeMonthly = !!location?.monthly_service_client || !!newAgent;
    if (willBeMonthly && !(costStr && parseFloat(costStr) > 0)) {
      toast({ title: "Service Cost is required", description: "Monthly Active pools must have a service cost greater than $0.", variant: "destructive" });
      return;
    }
    // NOTE: Sunday is 0 — `|| 1` silently converted Sunday to Monday.
    const parsedDay = parseInt(locForm.day_of_week, 10);
    const newDay = locForm.day_of_week === "unassigned" || !Number.isFinite(parsedDay) ? null : parsedDay;
    const routeChanged = newAgent !== (location?.assigned_agent_id || null) || newDay !== (location?.day_of_week ?? null);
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
    // service_cost is stored in cents — convert dollars → cents on save.
    const { error } = await supabase.from("locations").update({
      name: locForm.name?.trim() || locForm.address.trim(), address: locForm.address.trim(),
      city: locForm.city.trim(), state: normalizeState(locForm.state) || locForm.state.trim(), zip: locForm.zip.trim(),
      ...coords,
      gate_code: locForm.gate_code || null, pet_info: locForm.pet_info || null,
      pool_size: locForm.pool_size || null, pool_type: locForm.pool_type || null,
      pool_surface: locForm.pool_surface || null, chemical_preferences: locForm.chemical_preferences || null,
      // Service cost is locked once set — only admins may change it.
      ...(serviceCostLocked ? {} : { service_cost: costStr ? Math.round(parseFloat(costStr) * 100) : null }),
      service_notes: locForm.service_notes || null, notes: locForm.notes || null,
      preferred_time: locForm.preferred_time || null,
      day_of_week: newDay,
      assigned_agent_id: newAgent,
      visit_frequency: locForm.visit_frequency as any,
      zone: locForm.zone || null,
      has_spa: !!locForm.has_spa,
      has_screen_enclosure: !!locForm.has_screen_enclosure,
      heavy_debris_load: !!locForm.heavy_debris_load,
      active: !!locForm.active,
    }).eq("id", id!);
    if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }
    if (routeChanged) {
      const today = toDateOnlyString(new Date());
      // Clear future scheduled visits, then rebuild them from the updated route assignment
      await supabase.from("visits").delete().eq("location_id", id!).gte("scheduled_date", today).eq("status", "scheduled");
      const { error: matErr } = await supabase.rpc("materialize_route_visits", { days_ahead: 60 });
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
    // Admins force the status with an override that survives archiving and tech changes.
    const patch = isAdmin
      ? { monthly_override: checked, monthly_service_client: checked }
      : { monthly_service_client: true };
    const { error } = await supabase.from("locations").update(patch).eq("id", id!);
    if (error) { toast({ title: checked ? "Couldn't turn on Monthly" : "Couldn't turn off Monthly", description: humanizeError(error), variant: "destructive" }); return; }
    if (isAdmin) toast({ title: checked ? "Monthly on (admin override)" : "Non-Monthly (admin override)" });
    invalidate();
    queryClient.invalidateQueries({ queryKey: ["route-assignments"] });
  };

  // Clear the admin override and hand the status back to the automatic rules.
  const handleResetMonthlyAuto = async () => {
    const { error } = await supabase.from("locations").update({ monthly_override: null }).eq("id", id!);
    if (error) { toast({ title: "Couldn't switch back to auto", description: humanizeError(error), variant: "destructive" }); return; }
    toast({ title: "Monthly status back to automatic" });
    invalidate();
  };

  const confirmDisableMonthlyNow = async () => {
    const { error } = await supabase.from("locations").update({ monthly_service_client: false }).eq("id", id!);
    setConfirmDisableMonthly(false);
    if (error) { toast({ title: "Couldn't turn off Monthly", description: humanizeError(error), variant: "destructive" }); return; }
    toast({ title: "Monthly disabled", description: "Removed from all route assignments." });
    invalidate();
    queryClient.invalidateQueries({ queryKey: ["route-assignments"] });
  };

  const handleToggleActive = async () => {
    if (!location) return;
    const newActive = !location.active;
    const { error } = await supabase.from("locations").update({ active: newActive }).eq("id", id!);
    if (error) { toast({ title: newActive ? "Couldn't restore pool" : "Couldn't archive pool", description: humanizeError(error), variant: "destructive" }); return; }
    if (!newActive) {
      const today = toDateOnlyString(new Date());
      await supabase.from("visits").delete().eq("location_id", id!).gte("scheduled_date", today).in("status", ["scheduled"]);
    }
    toast({ title: newActive ? "Location restored" : "Location archived" });
    invalidate();
  };

  const handleDeleteLocation = async () => {
    const { error } = await supabase.from("locations").delete().eq("id", id!);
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
                    {location.monthly_override === null || location.monthly_override === undefined ? (
                      <span className="text-[10px] text-muted-foreground">(auto — based on assigned tech)</span>
                    ) : (
                      <button
                        type="button"
                        onClick={handleResetMonthlyAuto}
                        className="text-[10px] text-primary hover:underline"
                      >
                        (admin override — set back to auto)
                      </button>
                    )}
                  </>
                ) : (
                  <span className="text-[10px] text-muted-foreground">
                    (auto — based on assigned tech)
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
                        .from("locations")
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
                { key: "pool_size", label: "Pool Size" }, { key: "pool_type", label: "Pool Type" },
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
                <Label className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">Technician</Label>
                <Select value={locForm.assigned_agent_id || "none"} onValueChange={(v) => setLocForm(f => ({ ...f, assigned_agent_id: v }))}>
                  <SelectTrigger className="mt-1"><SelectValue placeholder="Unassigned" /></SelectTrigger>
                  <SelectContent className="bg-popover z-50">
                    <SelectItem value="none">Unassigned</SelectItem>
                    {techOptions.map((t: any) => (
                      <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="rounded-lg border border-border p-3">
                <Label className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">Day of Week</Label>
                <Select value={locForm.day_of_week || "unassigned"} onValueChange={(v) => setLocForm(f => ({ ...f, day_of_week: v }))}>
                  <SelectTrigger className="mt-1"><SelectValue placeholder="Unassigned" /></SelectTrigger>
                  <SelectContent className="bg-popover z-50">
                    <SelectItem value="unassigned">Unassigned</SelectItem>
                    {[1, 2, 3, 4, 5, 6, 0].map((d) => (
                      <SelectItem key={d} value={String(d)}>{getDayName(d)}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-[10px] text-muted-foreground mt-1">Changing the tech or day updates all future scheduled visits.</p>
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
                      { label: "Pool Type", value: location.pool_type },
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
                    {PHOTO_TAGS.map((t) => <SelectItem key={t} value={t.toLowerCase().replace(/ /g, "_") || "untagged"}>{t}</SelectItem>)}
                  </SelectContent>
                </Select>
                <Button size="sm" variant="outline" onClick={() => photoRef.current?.click()} disabled={photoUploading || scanning}>
                  {photoUploading ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : <Upload className="h-3.5 w-3.5 mr-1" />}
                  {scanning ? "Scanning..." : "Upload"}
                </Button>
              </>
            )}
            <div className="flex gap-1 ml-auto">
              {["all", "untagged", ...PHOTO_TAGS.slice(1).map(t => t)].map((tag) => (
                <button key={tag} onClick={() => setActivePhotoTag(tag)}
                  className={`px-2 py-1 text-[10px] font-medium rounded ${activePhotoTag === tag ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:bg-muted/80"}`}>
                  {tag === "all" ? "All" : tag}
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
                    <StorageImage storedPath={p.photo_url} className="w-full aspect-square object-cover" alt={p.caption || ""} loading="lazy" />
                    <div className="absolute bottom-0 inset-x-0 bg-gradient-to-t from-black/60 to-transparent p-1.5">
                      <div className="flex items-center gap-1">
                        <div className="h-5 w-5 rounded-full bg-primary/20 text-primary text-[8px] font-bold flex items-center justify-center">{getInitials(p.uploader_name)}</div>
                        <span className="text-[9px] text-white/90 truncate">{p.uploader_name}</span>
                      </div>
                    </div>
                    {p.category && <span className="absolute top-1 right-1 text-[8px] font-semibold bg-primary/80 text-white px-1.5 py-0.5 rounded">{p.category}</span>}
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
                  {(() => {
                    const fields: [string, string][] = ([
                      ["Horsepower", eq.horsepower], ["Volts", eq.voltage], ["Amps", eq.amperage],
                      ["Speed", eq.speed_type], ["Size", eq.size], ["Year", eq.year],
                    ] as [string, any][]).filter(([, v]) => !!v) as [string, string][];
                    if (!fields.length) return null;
                    return (
                      <dl className="mt-2 grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-1">
                        {fields.map(([k, v]) => (
                          <div key={k} className="min-w-0">
                            <dt className="text-[10px] uppercase tracking-wide text-muted-foreground">{k}</dt>
                            <dd className="text-xs font-medium text-foreground truncate">{v}</dd>
                          </div>
                        ))}
                      </dl>
                    );
                  })()}
                  {eq.ai_detected && <p className="text-[10px] text-muted-foreground mt-1">Detected by AI from photo</p>}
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
                          <button onClick={() => setDeleteTarget({ type: "reading", id: r.id, name: "reading" })} className="p-1 hover:bg-destructive/10 rounded">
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
                  {canEdit && t.location_id === id && (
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
                      {item.requires_photo && <Camera className="h-3 w-3 text-primary/50" />}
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
            <div className="grid grid-cols-3 gap-3">
              <div><Label>Horsepower</Label><Input value={equipForm.horsepower} onChange={(e) => setEquipForm(f => ({ ...f, horsepower: e.target.value }))} /></div>
              <div><Label>Volts</Label><Input value={equipForm.voltage} onChange={(e) => setEquipForm(f => ({ ...f, voltage: e.target.value }))} /></div>
              <div><Label>Amps</Label><Input value={equipForm.amperage} onChange={(e) => setEquipForm(f => ({ ...f, amperage: e.target.value }))} /></div>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div><Label>Speed</Label><Input value={equipForm.speed_type} onChange={(e) => setEquipForm(f => ({ ...f, speed_type: e.target.value }))} /></div>
              <div><Label>Size</Label><Input value={equipForm.size} onChange={(e) => setEquipForm(f => ({ ...f, size: e.target.value }))} /></div>
              <div><Label>Year</Label><Input value={equipForm.year} onChange={(e) => setEquipForm(f => ({ ...f, year: e.target.value }))} /></div>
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
          <DialogHeader><DialogTitle>Create Opportunity</DialogTitle><DialogDescription>Add a recommendation with optional notes and photos</DialogDescription></DialogHeader>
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
                <button
                  type="button"
                  title="Attach photo"
                  onClick={async () => {
                    const path = await takePhoto();
                    if (!path) return;
                    const items = [...checklistForm.items];
                    items[idx] = { ...items[idx], photo_path: path, requires_photo: true };
                    setChecklistForm(f => ({ ...f, items }));
                  }}
                  className="p-2 rounded border hover:bg-accent"
                >
                  <Camera className="h-4 w-4 text-muted-foreground" />
                </button>
                {checklistForm.items.length > 1 && (
                  <button type="button" className="p-2" onClick={() => setChecklistForm(f => ({ ...f, items: f.items.filter((_, i) => i !== idx) }))}><X className="h-3.5 w-3.5 text-destructive" /></button>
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