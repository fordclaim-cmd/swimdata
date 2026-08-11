import { validateAddressParts, normalizeState } from "@/lib/address-validation";
import DeleteConfirmDialog from "@/components/DeleteConfirmDialog";
import { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { useIsMobile } from "@/hooks/use-mobile";
import { StorageImage } from "@/components/StorageImage";
import { useParams, useNavigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { takePhoto } from "@/lib/camera";
import { uploadLocationPhoto } from "@/lib/upload-location-photo";
import { captureGeotag } from "@/lib/image-compress";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/use-toast";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getDayName, getNavigationUrl, VISIT_TYPE_LABELS, VISIT_STATUS_LABELS } from "@/lib/pool-data";
import {
  ArrowLeft, Navigation, MapPin, Wrench, Droplets, Camera, ClipboardList,
  Plus, Trash2, Pencil, Info, Clock, Upload, BookOpen, Video, Mic, X, ScanSearch, Loader2, CheckCircle2
} from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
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
import { removeStoredPaths } from "@/lib/storage-utils";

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
  const { user, isAdmin, isManager } = useAuth();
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
  const [selectedPhotoDates, setSelectedPhotoDates] = useState<Set<string>>(new Set());
  const photoRef = useRef<HTMLInputElement>(null);
  const equipScanRef = useRef<HTMLInputElement>(null);
  const [scanning, setScanning] = useState(false);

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

  // ---- React Query: Main data ----
  const queryKey = ["location-detail", id];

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
          supabase.from("equipment").select("*").eq("property_id", id).order("created_at"),
          supabase.from("chemical_readings").select("*").eq("property_id", id).order("reading_date", { ascending: false }).limit(20),
          supabase.from("location_photos").select("*").eq("property_id", id).order("created_at", { ascending: false }),
          supabase.from("checklist_templates").select("*, checklist_items(*)").or(`property_id.eq.${id},is_global.eq.true`).order("created_at"),
          supabase.from("visits").select("*").eq("property_id", id).order("scheduled_date", { ascending: false }).limit(20),
          supabase.from("pool_guides").select("*, guide_media(*)").eq("property_id", id).order("updated_at", { ascending: false }).limit(1),
          supabase.from("profiles").select("user_id, full_name"),
        ]));
      } catch {
        return cached?.data ?? null;
      }
      if ((raced as any).__timeout) return cached?.data ?? null;
      const [locRes, eqRes, rdRes, phRes, tmRes, hisRes, guideRes, profilesRes] = raced as any;
      const loc = locRes.data;
      const profileMap = new Map((profilesRes.data || []).map((p: any) => [p.user_id, p.full_name]));
      const assignedTechName = loc?.assigned_agent_id ? profileMap.get(loc.assigned_agent_id) || null : null;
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
  const equipment = locationData?.equipment ?? [];
  const readings = locationData?.readings ?? [];
  const photos = locationData?.photos ?? [];
  const templates = locationData?.templates ?? [];
  const history = locationData?.history ?? [];
  const poolGuide = locationData?.poolGuide ?? null;
  const guideMedia = locationData?.guideMedia ?? [];
  const assignedTechName = locationData?.assignedTechName ?? null;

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
        day_of_week: location.day_of_week?.toString() || "1",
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
      setEquipForm({ name: eq.name, brand: eq.brand || "", model: eq.model || "", serial_number: eq.serial_number || "", condition: eq.condition || "", notes: eq.notes || "", install_date: eq.install_date || "" });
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
      notes: equipForm.notes.trim() || null, install_date: equipForm.install_date || null,
    };
    const { error } = editEquip
      ? await supabase.from("equipment").update(payload).eq("id", editEquip.id)
      : await supabase.from("equipment").insert(payload);
    if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }
    toast({ title: editEquip ? "Equipment updated" : "Equipment added" });
    setEquipDialog(false);
    invalidate();
  };

  // AI Equipment Scan
  const handleEquipmentScan = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !id) return;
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
      if (!data?.equipment?.length) { toast({ title: "No equipment detected", description: "Try a clearer photo of the equipment." }); return; }
      let created = 0;
      for (const eq of data.equipment) {
        const { error: insertError } = await supabase.from("equipment").insert({
          property_id: id, name: eq.name, brand: eq.brand || null, model: eq.model || null,
          serial_number: eq.serial_number || null, condition: eq.condition === "unknown" ? null : eq.condition || null, notes: eq.notes || null,
        });
        if (!insertError) created++;
      }
      toast({ title: `${created} equipment item${created !== 1 ? "s" : ""} added`, description: data.equipment.map((eq: any) => eq.name).join(", ") });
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
    const { error } = await supabase.from("chemical_readings").insert({ property_id: id!, recorded_by: user?.id, notes: readingForm.notes.trim() || null, ...nums });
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
          category: photoCategory !== "untagged" ? photoCategory : null,
        }, geoPromise);
      } catch (e: any) {
        toast({ title: `Upload failed: ${file.name}`, description: e?.message, variant: "destructive" });
        continue;
      }
      if (!result) { toast({ title: `Upload failed: ${file.name}`, variant: "destructive" }); continue; }
      const storedPath = result.storedPath;

      if (photoCategory === "Equipment") {
        setScanning(true);
        try {
          const reader = new FileReader();
          const base64 = await new Promise<string>((resolve, reject) => {
            reader.onload = () => resolve(reader.result as string);
            reader.onerror = reject;
            reader.readAsDataURL(file);
          });
          const { data, error: scanErr } = await supabase.functions.invoke("scan-equipment", { body: { imageBase64: base64 } });
          if (scanErr) throw scanErr;
          if (data?.equipment?.length) {
            let created = 0;
            for (const eq of data.equipment) {
              const { error: insertError } = await supabase.from("equipment").insert({
                property_id: id, name: eq.name, brand: eq.brand || null, model: eq.model || null,
                serial_number: eq.serial_number || null, condition: eq.condition === "unknown" ? null : eq.condition || null,
                notes: eq.notes || null, photo_url: storedPath,
              });
              if (!insertError) created++;
            }
            toast({ title: `${created} equipment item${created !== 1 ? "s" : ""} detected & added`, description: data.equipment.map((eq: any) => eq.name).join(", ") });
          }
        } catch (err: any) {
          console.error("Equipment scan error:", err);
        } finally {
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

  const toggleDateSelection = (dateKey: string) => {
    setSelectedPhotoDates(prev => {
      const next = new Set(prev);
      if (next.has(dateKey)) next.delete(dateKey);
      else next.add(dateKey);
      return next;
    });
  };

  const deleteSelectedPhotos = async () => {
    const idsToDelete: string[] = [];
    const pathsToRemove: string[] = [];
    for (const dateKey of selectedPhotoDates) {
      if (photosByDate[dateKey]) {
        for (const p of photosByDate[dateKey] as any[]) {
          idsToDelete.push(p.id);
          if (p.photo_url) pathsToRemove.push(p.photo_url);
        }
      }
    }
    if (!idsToDelete.length) return;
    const { error } = await supabase.from("location_photos").delete().in("id", idsToDelete);
    if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }
    removeStoredPaths(pathsToRemove).catch(() => {});
    toast({ title: `Deleted ${idsToDelete.length} photos` });
    setSelectedPhotoDates(new Set());
    invalidate();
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
    const table = type === "equipment" ? "equipment" : type === "reading" ? "chemical_readings" : type === "photo" ? "location_photos" : "checklist_templates";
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
    let guideId = poolGuide?.id;
    if (!guideId) {
      const { data, error } = await supabase.from("pool_guides").insert({
        property_id: id, content: guideFields.content.trim() || "", created_by: user?.id!,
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
    const path = `${id}/${Date.now()}.${ext}`;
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
      ({ error } = await supabase.from("pool_guides").insert({ ...payload, property_id: id!, created_by: user?.id! }));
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
      day_of_week: location?.day_of_week?.toString() || "1",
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
    // service_cost is stored in cents — convert dollars → cents on save.
    const { error } = await supabase.from("locations").update({
      // Name is an optional nickname ("Clubhouse Pool"). Left blank it stays blank —
      // the locations view falls back to the street address for display, and two pools
      // at one HOA address stop collapsing into identical rows.
      name: locForm.name?.trim() || "", address: locForm.address.trim(),
      city: locForm.city.trim(), state: normalizeState(locForm.state) || locForm.state.trim(), zip: locForm.zip.trim(),
      gate_code: locForm.gate_code || null, pet_info: locForm.pet_info || null,
      pool_size: locForm.pool_size || null, pool_type: locForm.pool_type || null,
      pool_surface: locForm.pool_surface || null, chemical_preferences: locForm.chemical_preferences || null,
      service_cost: costStr ? Math.round(parseFloat(costStr) * 100) : null,
      service_notes: locForm.service_notes || null, notes: locForm.notes || null,
      preferred_time: locForm.preferred_time || null,
      day_of_week: Number.isNaN(parseInt(locForm.day_of_week, 10)) ? 1 : parseInt(locForm.day_of_week, 10),
      visit_frequency: locForm.visit_frequency as any,
      zone: locForm.zone || null,
      has_spa: !!locForm.has_spa,
      has_screen_enclosure: !!locForm.has_screen_enclosure,
      heavy_debris_load: !!locForm.heavy_debris_load,
      active: !!locForm.active,
    }).eq("id", id!);
    if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }
    toast({ title: "Location updated" });
    setEditingDetails(false);
    invalidate();
  };

  const handleToggleMonthly = async (checked: boolean) => {
    if (!checked) {
      setConfirmDisableMonthly(true);
      return;
    }
    const { error } = await supabase.from("locations").update({ monthly_service_client: true }).eq("id", id!);
    if (error) { toast({ title: "Error", variant: "destructive" }); return; }
    invalidate();
  };

  const confirmDisableMonthlyNow = async () => {
    const { error } = await supabase.from("locations").update({ monthly_service_client: false }).eq("id", id!);
    setConfirmDisableMonthly(false);
    if (error) { toast({ title: "Error", variant: "destructive" }); return; }
    toast({ title: "Monthly disabled", description: "Removed from all route assignments." });
    invalidate();
    queryClient.invalidateQueries({ queryKey: ["route-assignments"] });
  };

  const handleToggleActive = async () => {
    if (!location) return;
    const newActive = !location.active;
    const { error } = await supabase.from("locations").update({ active: newActive }).eq("id", id!);
    if (error) { toast({ title: "Error", variant: "destructive" }); return; }
    if (!newActive) {
      const today = new Date().toISOString().split("T")[0];
      await supabase.from("visits").delete().eq("property_id", id!).gte("scheduled_date", today).in("status", ["scheduled"]);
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
          <h1 className="text-lg font-bold text-foreground truncate">{location.name || location.address}</h1>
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
              <span><span className="text-muted-foreground">Tech:</span> <span className="font-semibold text-foreground">{assignedTechName || "—"}</span></span>
              <span><span className="text-muted-foreground">Day:</span> <span className="text-foreground">{getDayName(location.day_of_week)}</span></span>
            </div>
            <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${location.monthly_service_client ? "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400" : "bg-destructive/10 text-destructive"}`}>
              {location.monthly_service_client ? "Monthly" : "Non-Monthly"}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-xs text-muted-foreground">{VISIT_TYPE_LABELS[location.visit_frequency] || location.visit_frequency}</span>
            <a href={getNavigationUrl(location.address)} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1 text-xs text-primary font-medium">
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
                <span className="text-sm font-semibold text-foreground">{assignedTechName || "Unassigned"}</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-muted-foreground">Day:</span>
                <span className="text-sm text-foreground">{getDayName(location.day_of_week)}</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-muted-foreground">Freq:</span>
                <span className="text-sm text-foreground">{VISIT_TYPE_LABELS[location.visit_frequency] || location.visit_frequency}</span>
              </div>
            </div>
            <div className="flex items-center gap-3">
              <div className="flex items-center gap-2">
                <span className={`text-xs font-semibold ${location.monthly_service_client ? "text-[hsl(var(--success))]" : "text-destructive"}`}>
                  {location.monthly_service_client ? "Monthly Active" : "Non-Monthly"}
                </span>
                {canEdit && <Switch checked={location.monthly_service_client} onCheckedChange={handleToggleMonthly} />}
              </div>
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
          <a href={getNavigationUrl(location.address)} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 text-sm text-primary hover:underline mb-3">
            <Navigation className="h-4 w-4" /> Navigate to location
          </a>
        </>
      )}

      {/* Tabs */}
      <Tabs defaultValue="details" className="w-full">
        <TabsList className={`w-full grid h-auto ${isMobile ? "grid-cols-5" : "grid-cols-7"}`}>
          <TabsTrigger value="details" className="text-xs py-2"><Info className="h-3.5 w-3.5 md:mr-1" /><span className="hidden md:inline">Details</span></TabsTrigger>
          <TabsTrigger value="guide" className="text-xs py-2"><BookOpen className="h-3.5 w-3.5 md:mr-1" /><span className="hidden md:inline">Guide</span></TabsTrigger>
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
                { key: "name", label: "Location Name (optional)" },
                { key: "city", label: "City *" }, { key: "state", label: "State *" }, { key: "zip", label: "Zip *" },
                { key: "gate_code", label: "Gate Code" }, { key: "pet_info", label: "Pet Info" },
                { key: "pool_size", label: "Pool Size" }, { key: "pool_type", label: "Pool Type" },
                { key: "pool_surface", label: "Pool Surface" }, { key: "chemical_preferences", label: "Chemical Prefs" },
                { key: "service_cost", label: "Service Cost ($)" }, { key: "preferred_time", label: "Preferred Time" },
                { key: "zone", label: "Zone (Inland / Coastal)" },
              ].map(({ key, label }) => (
                <div key={key} className="rounded-lg border border-border p-3">
                  <Label className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">{label}</Label>
                  <Input value={locForm[key] || ""} onChange={(e) => setLocForm(f => ({ ...f, [key]: e.target.value }))} className="mt-1" />
                </div>
              ))}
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
            <div className="grid gap-3 sm:grid-cols-2">
              {([
                { label: "Address", value: `${location.address}${location.city ? `, ${location.city}` : ""}${location.state ? ` ${location.state}` : ""} ${location.zip || ""}` },
                { label: "City", value: location.city },
                { label: "State", value: location.state },
                { label: "Zip", value: location.zip },
                { label: "Gate Code", value: location.gate_code },
                { label: "Pet Info", value: location.pet_info },
                // service_cost is stored in cents — display in dollars.
                { label: "Service Cost", value: location.service_cost ? `$${(Number(location.service_cost) / 100).toFixed(2)}` : null },
                { label: "Technician", value: assignedTechName || "Unassigned" },
                { label: "Visit Frequency", value: VISIT_TYPE_LABELS[location.visit_frequency] || location.visit_frequency },
                { label: "Day of Week", value: getDayName(location.day_of_week) },
                { label: "Preferred Time", value: location.preferred_time },
                { label: "Service Notes", value: location.service_notes },
                { label: "Notes", value: location.notes },
              ]).map((field) => (
                <div key={field.label} className="rounded-lg border border-border p-3">
                  <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">{field.label}</p>
                  <p className="text-sm text-foreground mt-0.5">{field.value || "—"}</p>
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
                  : "border-emerald-600/30 bg-emerald-600/10 text-emerald-600 hover:bg-emerald-600/20"}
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

        {/* Guide Tab */}
        <TabsContent value="guide" className="mt-3">
          <div className="space-y-4">
            <h3 className="font-semibold text-foreground">Pool Guide</h3>

            {/* Upload buttons */}
            {canEdit && (
              <div className="flex gap-2 flex-wrap">
                <input ref={guidePhotoRef} type="file" accept="image/*" className="hidden" onChange={(e) => handleGuideMediaUpload(e, "photo")} />
                <input ref={guideVideoRef} type="file" accept="video/*" className="hidden" onChange={(e) => handleGuideMediaUpload(e, "video")} />
                <input ref={guideAudioRef} type="file" accept="audio/*" className="hidden" onChange={(e) => handleGuideMediaUpload(e, "audio")} />
                <Button size="sm" variant="outline" onClick={() => guidePhotoRef.current?.click()} disabled={guideMediaUploading}>
                  {guideMediaUploading ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : <Camera className="h-3.5 w-3.5 mr-1" />} Photo
                </Button>
                <Button size="sm" variant="outline" onClick={() => guideVideoRef.current?.click()} disabled={guideMediaUploading}>
                  <Video className="h-3.5 w-3.5 mr-1" /> Video
                </Button>
                <Button size="sm" variant="outline" onClick={() => guideAudioRef.current?.click()} disabled={guideMediaUploading}>
                  <Mic className="h-3.5 w-3.5 mr-1" /> Audio
                </Button>
              </div>
            )}

            {/* Media items with thumbnails + caption boxes */}
            {guideMedia.length > 0 ? (
              <div className="space-y-3">
                {guideMedia.map((m: any) => (
                  <div key={m.id} className="flex gap-3 items-start rounded-lg border border-border p-3">
                    {/* Media preview - clickable to open full size */}
                    <div
                      className="relative shrink-0 w-40 h-32 rounded-md overflow-hidden border border-border bg-muted cursor-pointer"
                      onClick={() => setGuideMediaPreview({ url: m.media_url, type: m.media_type })}
                    >
                      {m.media_type === "video" ? (
                        <div className="w-full h-full flex items-center justify-center bg-muted/80">
                          <Video className="h-8 w-8 text-muted-foreground" />
                          <span className="absolute bottom-1 left-1 text-[10px] text-muted-foreground bg-background/80 px-1 rounded">Click to play</span>
                        </div>
                      ) : m.media_type === "audio" ? (
                        <div className="w-full h-full flex flex-col items-center justify-center bg-muted/80 gap-1">
                          <Mic className="h-8 w-8 text-muted-foreground" />
                          <span className="text-[10px] text-muted-foreground">Click to listen</span>
                        </div>
                      ) : (
                        <StorageImage storedPath={m.media_url} className="w-full h-full object-cover" alt="" />
                      )}
                      {canEdit && (
                        <button
                          onClick={(e) => { e.stopPropagation(); deleteGuideMedia(m.id); }}
                          className="absolute top-1 right-1 p-1 rounded bg-destructive/80 text-white opacity-0 hover:opacity-100 transition-opacity"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                    {/* Caption / context text box */}
                    <div className="flex-1 min-w-0">
                      <Label className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">
                        {m.media_type === "audio" ? "Audio Notes" : "Context"}
                      </Label>
                       {canEdit ? (
                         <GuideMediaCaption
                           mediaId={m.id}
                           initialValue={m.caption || ""}
                           placeholder={m.media_type === "audio" ? "Add notes about this audio..." : "Add context for this media..."}
                           onSave={(val) => updateGuideMediaCaption(m.id, val)}
                         />
                       ) : (
                        <p className="text-sm text-foreground mt-1">{m.caption || "—"}</p>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">No guide media yet. Use the buttons above to add photos, videos, or audio.</p>
            )}

            {/* General guide notes */}
            <div className="rounded-lg border border-border p-3">
              <Label className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">Guide Notes</Label>
              {canEdit ? (
                <div className="space-y-2 mt-1">
                  <Textarea
                    value={guideFields.content}
                    onChange={(e) => setGuideFields(f => ({ ...f, content: e.target.value }))}
                    placeholder="General notes about this pool..."
                    rows={3}
                  />
                  <Button size="sm" onClick={saveGuideNotes}>Save Notes</Button>
                </div>
              ) : (
                <p className="text-sm text-foreground mt-1">{poolGuide?.content || "—"}</p>
              )}
            </div>
          </div>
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
          {selectedPhotoDates.size > 0 && canEdit && (
            <div className="mb-3 flex items-center gap-2">
              <Button size="sm" variant="destructive" onClick={deleteSelectedPhotos}>
                <Trash2 className="h-3.5 w-3.5 mr-1" /> Delete {selectedPhotoDates.size} day(s)
              </Button>
              <Button size="sm" variant="outline" onClick={() => setSelectedPhotoDates(new Set())}>Clear</Button>
            </div>
          )}
          {Object.entries(photosByDate).map(([dateKey, datePhotos]) => (
            <div key={dateKey} className="mb-4">
              <div className="flex items-center gap-2 mb-2">
                {canEdit && <Checkbox checked={selectedPhotoDates.has(dateKey)} onCheckedChange={() => toggleDateSelection(dateKey)} />}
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
                    {canEdit && (
                      <button onClick={() => setDeleteTarget({ type: "photo", id: p.id, name: "photo" })}
                        className="absolute top-1 left-1 p-1 rounded bg-destructive/80 text-white opacity-0 group-hover:opacity-100 transition-opacity">
                        <Trash2 className="h-3 w-3" />
                      </button>
                    )}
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
                <Button size="sm" variant="outline" onClick={() => equipScanRef.current?.click()} disabled={scanning}>
                  {scanning ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : <ScanSearch className="h-3.5 w-3.5 mr-1" />}
                  {scanning ? "Scanning..." : "AI Scan"}
                </Button>
                <Button size="sm" onClick={() => openEquipForm()}><Plus className="h-3.5 w-3.5 mr-1" /> Add</Button>
              </div>
            )}
          </div>
          <div className="space-y-2">
            {equipment.map((eq: any) => (
              <div key={eq.id} className="rounded-lg border border-border p-3 flex items-start justify-between">
                <div>
                  <p className="font-medium text-sm text-foreground">{eq.name}</p>
                  <p className="text-xs text-muted-foreground">{[eq.brand, eq.model].filter(Boolean).join(" • ")}</p>
                  {eq.serial_number && <p className="text-xs text-muted-foreground">S/N: {eq.serial_number}</p>}
                  {eq.condition && <p className="text-xs text-muted-foreground">Condition: {eq.condition}</p>}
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
          <h3 className="font-semibold text-foreground mb-3">Recent Visits</h3>
          <div className="space-y-2">
            {history.map((v: any) => (
              <div key={v.id} className="rounded-lg border border-border p-3 flex items-center justify-between">
                <div>
                  <p className="text-sm font-medium text-foreground">{new Date(v.scheduled_date).toLocaleDateString()}</p>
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