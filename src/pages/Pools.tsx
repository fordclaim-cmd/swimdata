import { useState, useEffect, useMemo, useCallback } from "react";
import { useInfiniteScroll } from "@/hooks/useInfiniteScroll";
import { ScrollSentinel } from "@/components/ScrollSentinel";
import { fetchLocationSchedules, formatDays, formatTechs } from "@/lib/route-schedule";
import { fetchMyLocations, getDayName, openNavigation, getNavigationUrl, VISIT_TYPE_LABELS } from "@/lib/pool-data";
import { geocodeAddress, coordsFor } from "@/lib/geocode";
import { formatZip, formatState } from "@/lib/address-utils";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import LeadCreatePanel from "@/components/LeadCreatePanel";
import { supabase } from "@/integrations/supabase/client";
import { paginateAll } from "@/lib/paginate";
import { updatePrimaryBodyOfWater, upsertServiceAgreement } from "@/lib/property-write";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/use-toast";
import { Search, MapPin, Navigation, Plus, Pencil, Trash2, LayoutList, LayoutGrid, CheckSquare, Archive, ArchiveRestore, ArrowUpDown, ArrowUp, ArrowDown, Loader2, Filter, ChevronRight, User } from "lucide-react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useIsMobile } from "@/hooks/use-mobile";
import MobileHeader from "@/components/MobileHeader";
import PageHeader from "@/components/patterns/PageHeader";
import GradientPanelHeader from "@/components/patterns/GradientPanelHeader";
import {
  Popover, PopoverContent, PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { fetchRouteTechs } from "@/lib/route-techs";
import { useTechNames } from "@/hooks/useTechNames";
import { toDateOnlyString } from "@/lib/date-only";

// The select-all checkbox can hand the bulk actions below every pool in the
// tenant, and an `.in()` id list travels in the query string. The gateway
// rejects the request once that URL gets long enough — measured against this
// project: 600 uuids 200 OK, 700 Bad Request. At 1483 pools all three archive
// statements came back 400, so "archive all" archived nothing. Chunk at the
// same 200 AdminDuplicateCustomers and Payments already use.
const ID_CHUNK = 200;

async function eachIdChunk(
  ids: string[],
  run: (chunk: string[]) => PromiseLike<{ error: any }>,
): Promise<void> {
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const { error } = await run(ids.slice(i, i + ID_CHUNK));
    // Chunking means a later failure leaves earlier chunks committed, which is
    // exactly the partial state the caller's error toast already warns about.
    if (error) throw error;
  }
}

export default function Pools() {
  const { user, isAdmin, isManager, isOffice, isReporter } = useAuth();
  const isMobile = useIsMobile();
  const canEdit = isAdmin || isManager;
  // Mass/bulk actions (multi-select, select all) are admin-only.
  const canBulk = isAdmin;
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [search, setSearch] = useState("");
  const [showFilters, setShowFilters] = useState(false);
  const viewMode = "table";
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkArchiveOpen, setBulkArchiveOpen] = useState(false);
  // "+ New Location" opens the same side panel Clients uses, as a client with
  // an address, instead of leaving the page for /add.
  const [showAdd, setShowAdd] = useState(false);
  const [bulkUnarchiveOpen, setBulkUnarchiveOpen] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [archiveLoc, setArchiveLoc] = useState<any | null>(null);
  const [techFilter, setTechFilter] = useState<string>("all");
  const [cityFilter, setCityFilter] = useState<string>("all");
  const [typeFilter, setTypeFilter] = useState<"all" | "residential" | "commercial">("all");
  const [stopsFilter, setStopsFilter] = useState<"all" | "1" | "multi">("all");

  const [statusFilter, setStatusFilter] = useState<"all" | "archived" | "monthly" | "non_monthly">("all");

  // Apply deep-link filters from the URL (e.g. Home → Unassigned, Monthly Unassigned).
  // tech and status are applied independently so both can be combined.
  useEffect(() => {
    const tech = searchParams.get("tech");
    const status = searchParams.get("status");
    let changed = false;
    if (tech === "unassigned" || tech === "assigned" || tech === "all") {
      setTechFilter(tech);
      changed = true;
    }
    if (status === "monthly" || status === "non_monthly" || status === "archived" || status === "all") {
      setStatusFilter(status as any);
      changed = true;
    }
    if (changed) {
      setSearchParams({}, { replace: true });
    }
  }, [searchParams, setSearchParams]);


  const [editLoc, setEditLoc] = useState<any | null>(null);
  const [editForm, setEditForm] = useState({ name: "", address: "", city: "", state: "", zip: "", service_notes: "", service_cost: "", pool_size: "", gate_code: "", pet_info: "" });
  const [costEditId, setCostEditId] = useState<string | null>(null);
  const [costValue, setCostValue] = useState("");
  const [costSaving, setCostSaving] = useState(false);
  const [deleteLoc, setDeleteLoc] = useState<any | null>(null);
  const [singleDeleteText, setSingleDeleteText] = useState("");

  type PoolSortKey = "customer" | "sub" | "address" | "city" | "day" | "tech" | "cost" | "created" | "updated";
  type SortDir = "asc" | "desc";
  const [sortKey, setSortKey] = useState<PoolSortKey>("customer");
  const [sortDir, setSortDir] = useState<SortDir>("asc");

  const handleSort = (key: PoolSortKey) => {
    if (sortKey === key) {
      setSortDir(d => d === "asc" ? "desc" : "asc");
    } else {
      setSortKey(key);
      setSortDir("asc");
    }
  };

  const SortIcon = ({ col }: { col: PoolSortKey }) => {
    if (sortKey !== col) return <ArrowUpDown className="h-3 w-3 ml-1 opacity-40" />;
    return sortDir === "asc"
      ? <ArrowUp className="h-3 w-3 ml-1 text-primary" />
      : <ArrowDown className="h-3 w-3 ml-1 text-primary" />;
  };

  const { data: techs = [] } = useQuery({
    queryKey: ["pools-techs"],
    queryFn: async () => {
      return await fetchRouteTechs();
    },
    staleTime: 5 * 60 * 1000,
  });

  const { data: poolCounts } = useQuery({
    queryKey: ["pools-counts"],
    queryFn: async () => {
      const [activeRes, archivedRes, unassignedRes] = await Promise.all([
        supabase.from("locations").select("id", { count: "exact", head: true }).eq("active", true),
        supabase.from("locations").select("id", { count: "exact", head: true }).eq("active", false),
        supabase.from("locations").select("id", { count: "exact", head: true }).eq("active", true).is("assigned_agent_id", null),
      ]);
      if (activeRes.error) throw activeRes.error;
      if (archivedRes.error) throw archivedRes.error;
      if (unassignedRes.error) throw unassignedRes.error;
      return { active: activeRes.count ?? 0, archived: archivedRes.count ?? 0, unassigned: unassignedRes.count ?? 0 };
    },
    staleTime: 5 * 60 * 1000,
  });

  const isArchivedView = statusFilter === "archived";

  const { data: locations = [], isLoading: loading } = useQuery({
    queryKey: ["pools-locations", isArchivedView ? "archived" : "active", user?.id, isAdmin, isManager, isOffice, isReporter],
    queryFn: async () => {
      if (!user) return [];
      // Access level decides visibility — nothing else. This used to widen
      // access to EVERY property when `agent_type === "manager"`, i.e. a job
      // title granted company-wide data access without any role change and
      // without showing up anywhere in Manage Team. Office and read-only seats
      // see the company's pools, as their Clients list does; they hold no
      // route, so "my pools" was always empty for them.
      const showAll = isAdmin || isManager || isOffice || isReporter;
      if (showAll) {
        // `day_of_week` takes 7 values across 1420 rows, so on its own it puts
        // ~200 rows in a tie at every page boundary and leaves their order to
        // the planner — the page-1/page-2 seam can then repeat one row and
        // drop another between two requests that each look fine. `id` breaks
        // every tie, which is what range paging needs to be total.
        return await paginateAll((from, to) =>
          supabase
            .from("locations")
            .select("*, customers(id, name, customer_type)")
            .eq("active", !isArchivedView)
            .order("day_of_week")
            .order("id")
            .range(from, to)
        );
      } else {
        const locs = await fetchMyLocations();
        return isArchivedView ? locs.filter((l: any) => l.active === false) : locs.filter((l: any) => l.active !== false);
      }

    },
    enabled: !!user,
    staleTime: 2 * 60 * 1000,
    gcTime: 10 * 60 * 1000,
    placeholderData: (prev) => prev,
  });

  const invalidatePools = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ["pools-locations"] });
  }, [queryClient]);

  const { data: schedules = {} } = useQuery({
    queryKey: ["pools-schedules"],
    queryFn: () => fetchLocationSchedules(),
    staleTime: 2 * 60 * 1000,
  });

  const techNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of techs) {
      if (t.user_id) map.set(t.user_id, t.full_name || "Unknown");
    }
    return map;
  }, [techs]);

  const getTechName = useCallback(
    (agentId: string | null) => {
      if (!agentId) return "Unassigned";
      return techNameById.get(agentId) || "Unknown";
    },
    [techNameById],
  );

  const actorNames = useTechNames();
  const actorName = (userId: string | null | undefined) =>
    userId ? actorNames[userId] || "Unknown user" : "System";

  const uniqueCities = useMemo(() => {
    return [...new Set(locations.map(l => l.city).filter(Boolean))].sort();
  }, [locations]);


  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    let result = locations.filter((l) => {
      const matchesSearch =
        !q ||
        l.name.toLowerCase().includes(q) ||
        l.address.toLowerCase().includes(q) ||
        l.customers?.name?.toLowerCase().includes(q) ||
        l.city?.toLowerCase().includes(q) ||
        l.service_notes?.toLowerCase().includes(q);

      const matchesTech =
        techFilter === "all" ||
        (techFilter === "unassigned"
          ? !l.assigned_agent_id
          : techFilter === "assigned"
          ? !!l.assigned_agent_id
          : l.assigned_agent_id === techFilter);

      const matchesCity = cityFilter === "all" || l.city === cityFilter;

      const matchesStatus =
        statusFilter === "monthly"
          ? !!l.monthly_service_client
          : statusFilter === "non_monthly"
          ? !l.monthly_service_client
          : true;

      const matchesType =
        typeFilter === "all" ||
        (l.customers?.customer_type || "").toLowerCase() === typeFilter;

      const stopCount = (schedules[l.id]?.days?.length || (typeof l.day_of_week === "number" ? 1 : 0));
      const matchesStops =
        stopsFilter === "all" ||
        (stopsFilter === "1" ? stopCount === 1 : stopCount >= 2);

      return matchesSearch && matchesTech && matchesCity && matchesStatus && matchesType && matchesStops;
    });

    // Sort
    result = [...result].sort((a, b) => {
      let cmp = 0;
      switch (sortKey) {
        case "customer":
          cmp = (a.customers?.name || "").localeCompare(b.customers?.name || "");
          break;
        case "address":
          cmp = (a.address || "").localeCompare(b.address || "");
          break;
        case "city":
          cmp = (a.city || "").localeCompare(b.city || "");
          break;
        case "day":
          cmp = (a.day_of_week || 0) - (b.day_of_week || 0);
          break;
        case "tech":
          cmp = getTechName(a.assigned_agent_id).localeCompare(getTechName(b.assigned_agent_id));
          break;
        case "sub":
          cmp = (a.monthly_service_client ? 0 : 1) - (b.monthly_service_client ? 0 : 1);
          break;
        case "cost":
          cmp = (a.service_cost || 0) - (b.service_cost || 0);
          break;
        case "created":
          cmp = new Date(a.created_at || 0).getTime() - new Date(b.created_at || 0).getTime();
          break;
        case "updated":
          cmp = new Date(a.updated_at || 0).getTime() - new Date(b.updated_at || 0).getTime();
          break;
      }
      return sortDir === "asc" ? cmp : -cmp;
    });

    return result;
  }, [locations, search, techFilter, cityFilter, statusFilter, typeFilter, stopsFilter, schedules, sortKey, sortDir, getTechName]);

  const { visibleItems, hasMore, sentinelRef, totalCount } = useInfiniteScroll(filtered);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (selectedIds.size === filtered.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filtered.map((l) => l.id)));
    }
  };

  const handleBulkArchive = async () => {
    setArchiving(true);
    const ids = Array.from(selectedIds);
    try {
      // Archive locations
      await eachIdChunk(ids, (c) => supabase.from("properties").update({ active: false }).in("id", c));

      // Cancel future scheduled visits
      const today = toDateOnlyString(new Date());
      await eachIdChunk(ids, (c) =>
        supabase
          .from("visits")
          .delete()
          .in("property_id", c)
          .gte("scheduled_date", today)
          .in("status", ["scheduled"]),
      );

      // Unassign only live open work from the pool.
      //
      // Complete, invoiced and cancelled jobs are the record of work done at
      // that address, so they keep it. Clearing it unlinked finished and billed
      // work from its service address for good, since Unarchive only flips the
      // pool back to active. Trashed jobs stay exactly as they were deleted, so
      // a restore gives them back unchanged: the same fence as the job cancel
      // in src/lib/archive-customer.ts.
      //
      // Unarchive has no record of which open jobs were unassigned here, so it
      // cannot reassign them; the dialogs say so.
      await eachIdChunk(ids, (c) =>
        supabase
          .from("jobs")
          .update({ property_id: null })
          .is("deleted_at", null)
          .in("property_id", c)
          .in("status", ["unscheduled", "scheduled", "in_progress"]),
      );

      toast({ title: `${ids.length} location(s) archived`, description: "Removed from routes and unassigned from open jobs." });
      setSelectedIds(new Set());
      setBulkArchiveOpen(false);
      invalidatePools();
    } catch (err: any) {
      toast({
        title: "Bulk archive failed",
        description: err?.message || "Some records may be in a partial state. Please refresh and retry.",
        variant: "destructive",
      });
      invalidatePools();
    } finally {
      setArchiving(false);
    }
  };

  const handleBulkUnarchive = async () => {
    setArchiving(true);
    const ids = Array.from(selectedIds);
    try {
      await eachIdChunk(ids, (c) => supabase.from("properties").update({ active: true }).in("id", c));
      toast({ title: `${ids.length} location(s) restored`, description: "Locations are now active again." });
      setSelectedIds(new Set());
      setBulkUnarchiveOpen(false);
      invalidatePools();
    } catch (err: any) {
      toast({
        title: "Bulk restore failed",
        description: err?.message || "Please refresh and retry.",
        variant: "destructive",
      });
    } finally {
      setArchiving(false);
    }
  };

  const handleArchive = async (loc: any) => {
    if (loc.active) {
      setArchiveLoc(loc);
      return;
    }
    const { error } = await supabase.from("properties").update({ active: true }).eq("id", loc.id);
    if (error) {
      toast({ title: "Error", description: error.message, variant: "destructive" });
      return;
    }
    toast({ title: "Location restored" });
    invalidatePools();
  };

  const confirmArchive = async () => {
    if (!archiveLoc) return;
    // Archive the location
    const { error } = await supabase.from("properties").update({ active: false }).eq("id", archiveLoc.id);
    if (error) {
      toast({ title: "Error", description: error.message, variant: "destructive" });
      setArchiveLoc(null);
      return;
    }
    // Remove all future scheduled visits for this location
    const today = toDateOnlyString(new Date());
    const { error: visitError } = await supabase
      .from("visits")
      .delete()
      .eq("property_id", archiveLoc.id)
      .gte("scheduled_date", today)
      .in("status", ["scheduled"]);
    if (visitError) {
      console.error("Error removing future visits:", visitError);
    }
    toast({ title: "Location archived", description: "Future scheduled visits have been removed from routes." });
    invalidatePools();
    setArchiveLoc(null);
  };

  const handleEdit = (loc: any) => {
    setEditLoc(loc);
    setEditForm({
      name: loc.name || "",
      address: loc.address || "",
      city: loc.city || "",
      state: loc.state || "",
      zip: loc.zip || "",
      service_notes: loc.service_notes || "",
      // service_cost is stored in cents — the input is dollars.
      service_cost: loc.service_cost != null ? (Number(loc.service_cost) / 100).toFixed(2) : "",
      pool_size: loc.pool_size || "",
      gate_code: loc.gate_code || "",
      pet_info: loc.pet_info || "",
    });
  };

  const saveEdit = async () => {
    if (!editLoc) return;
    if (!editForm.address.trim()) { toast({ title: "Address is required", variant: "destructive" }); return; }
    if (!editForm.city.trim()) { toast({ title: "City is required", variant: "destructive" }); return; }
    if (!editForm.state.trim()) { toast({ title: "State is required", variant: "destructive" }); return; }
    if (!editForm.zip.trim()) { toast({ title: "Zip is required", variant: "destructive" }); return; }
    const costStr = editForm.service_cost.replace(/[^0-9.]/g, "");
    // Re-resolve the pin from the FULL address so a street-only match in
    // another part of the county can't linger on the map.
    const coords = await coordsFor(editForm);
    const { error } = await supabase.from("properties").update({
      // Keep the pool's own name (e.g. "Clubhouse Pool"); only fall back to the
      // address when the record has never been named.
      nickname: (editLoc as any)?.name?.trim() || editForm.address.trim(),
      line1: editForm.address.trim(),
      city: editForm.city.trim(),
      state: editForm.state.trim(),
      postal_code: editForm.zip.trim(),
      ...(coords.lat != null ? { latitude: coords.lat, longitude: coords.lng } : {}),
      service_notes: editForm.service_notes || null,
      gate_code: editForm.gate_code || null,
      pet_info: editForm.pet_info || null,
    }).eq("id", editLoc.id);
    if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }
    // Pool size lives on the body of water, the price on the service agreement.
    const { error: waterError } = await updatePrimaryBodyOfWater(editLoc.id, { pool_size: editForm.pool_size || null });
    if (waterError) { toast({ title: "Error", description: waterError.message, variant: "destructive" }); return; }
    if (costStr && editLoc.customer_id) {
      // service_cost is stored in cents — convert dollars → cents on save.
      const { error: agreementError } = await upsertServiceAgreement(editLoc.customer_id, editLoc.id, {
        serviceCost: Math.round(parseFloat(costStr) * 100),
        monthly: !!(editLoc as any).monthly_service_client,
      });
      if (agreementError) { toast({ title: "Error", description: agreementError.message, variant: "destructive" }); return; }
    }
    toast({ title: "Location updated" });
    setEditLoc(null);
    invalidatePools();
  };

  const [singleDeleting, setSingleDeleting] = useState(false);
  const [editGeocoding, setEditGeocoding] = useState(false);

  // Inline service-cost editing straight from the table (admins only).
  const startCostEdit = (loc: any) => {
    setCostEditId(loc.id);
    setCostValue(loc.service_cost != null ? (Number(loc.service_cost) / 100).toFixed(2) : "");
  };
  const saveCostEdit = async (loc: any) => {
    const raw = costValue.replace(/[^0-9.]/g, "");
    const cents = raw ? Math.round(parseFloat(raw) * 100) : null;
    if (raw && !Number.isFinite(cents as number)) { toast({ title: "Enter a valid amount", variant: "destructive" }); return; }
    if (cents == null || !loc.customer_id) { setCostEditId(null); return; }
    setCostSaving(true);
    // The price lives on the property's active service agreement.
    const { error } = await upsertServiceAgreement(loc.customer_id, loc.id, {
      serviceCost: cents,
      monthly: !!loc.monthly_service_client,
    });
    setCostSaving(false);
    if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }
    setCostEditId(null);
    toast({ title: "Service cost updated" });
    invalidatePools();
  };

  const handleEditGeocode = async () => {
    if (!editForm.address.trim()) { toast({ title: "Enter an address first", variant: "destructive" }); return; }
    setEditGeocoding(true);
    const result = await geocodeAddress(`${editForm.address}, ${editForm.city} ${editForm.state} ${editForm.zip}`.trim());
    setEditGeocoding(false);
    if (result) {
      setEditForm(f => ({
        ...f,
        city: result.city || f.city,
        state: result.state || f.state,
        zip: result.zip || f.zip,
      }));
      toast({ title: "Address verified", description: "City, state & zip auto-filled" });
    } else {
      toast({ title: "Could not verify address", variant: "destructive" });
    }
  };

  const confirmDelete = async () => {
    if (!deleteLoc || singleDeleteText.toLowerCase() !== "delete") return;
    setSingleDeleting(true);
    // Collect storage paths for related photos + guide media so we can best-effort
    // clean the storage buckets after the DB cascade delete completes.
    const [{ data: locPhotos, error: locPhotosErr }, { data: guideRows, error: guideRowsErr }] = await Promise.all([
      // Trashed photos INCLUDED, on purpose. Photos are soft-deleted, but the
      // properties delete below is a HARD delete and the DB cascade takes the
      // trashed rows with it. Fencing this read to live photos would leave every
      // trashed photo's blob in the bucket with no row left pointing at it —
      // unfindable, undeletable, and still holding customer property imagery.
      // The fence would silently create exactly the orphan the error handling
      // below exists to prevent.
      /* soft-delete-ok: storage sweep before a hard cascade delete must cover trashed photos or their blobs are stranded forever */
      supabase.from("location_photos").select("photo_url").eq("property_id", deleteLoc.id),
      supabase.from("guide_media").select("media_url").eq("property_id", deleteLoc.id),
    ]);
    // These two reads decide what gets cleaned out of the storage buckets, and
    // the row delete below is irreversible. Promise.all resolves a failed read
    // as { data: null, error }, so an unbound error here read as "this pool has
    // no photos": the DB cascade would still run and every photo and guide file
    // would be stranded in the bucket with no row left pointing at it -- unable
    // to be found, unable to be deleted, still holding customer property
    // imagery. Refuse to start a delete we cannot finish.
    if (locPhotosErr || guideRowsErr) {
      setSingleDeleting(false);
      toast({
        title: "Couldn't delete this location",
        description:
          (locPhotosErr || guideRowsErr)?.message ||
          "Its photos and guide media could not be listed, so nothing was deleted. Try again.",
        variant: "destructive",
      });
      return;
    }
    const { error } = await supabase.from("properties").delete().eq("id", deleteLoc.id);
    setSingleDeleting(false);
    if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }
    const locPaths = (locPhotos || []).map((p: any) => p.photo_url).filter(Boolean);
    const guidePaths = (guideRows || []).map((m: any) => m.media_url).filter(Boolean);
    if (locPaths.length || guidePaths.length) {
      const { removeStoredPaths } = await import("@/lib/storage-utils");
      const combined = [...locPaths, ...guidePaths];
      if (combined.length) removeStoredPaths(combined).catch(() => {});
    }
    toast({ title: "Location deleted" });
    setDeleteLoc(null);
    setSingleDeleteText("");
    invalidatePools();
  };

  const assignedTechIds = [...new Set(locations.map(l => l.assigned_agent_id).filter(Boolean))];
  const activeFilterCount = (statusFilter !== "all" ? 1 : 0) + (techFilter !== "all" ? 1 : 0) + (cityFilter !== "all" ? 1 : 0) + (typeFilter !== "all" ? 1 : 0) + (stopsFilter !== "all" ? 1 : 0);

  return (
    <div className="min-h-screen bg-background">
      <MobileHeader
        title={`Pools (${filtered.length})`}
        rightActions={canEdit ? (
          <button
            onClick={() => setShowAdd(true)}
            className="text-foreground p-1.5 rounded-lg hover:bg-muted transition-colors"
          >
            <Plus className="h-5 w-5" />
          </button>
        ) : undefined}
      />

      <div className="p-4 md:p-6 space-y-5 w-full">
        {/* Header */}
        <PageHeader
          title="Pools"
          subtitle="Every serviceable pool location"
          className="hidden md:flex mb-0"
          actions={canEdit ? (
            <Button onClick={() => setShowAdd(true)} className="gap-2">
              <Plus className="h-4 w-4" /> New Location
            </Button>
          ) : undefined}
        />

        {/* Summary Cards */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="rounded-xl glass-panel p-5">
            <h3 className="text-sm font-bold text-card-foreground mb-1">Active pools</h3>
            <p className="text-xs text-muted-foreground mb-3">Currently serviced</p>
            <span className="text-3xl font-extrabold text-foreground">{poolCounts?.active ?? "—"}</span>
          </div>
          <div className="rounded-xl glass-panel p-5">
            <h3 className="text-sm font-bold text-card-foreground mb-1">Assigned</h3>
            <p className="text-xs text-muted-foreground mb-3">With a tech</p>
            <span className="text-3xl font-extrabold text-foreground">{assignedTechIds.length > 0 ? locations.filter(l => l.assigned_agent_id).length : 0}</span>
          </div>
          <button
            type="button"
            onClick={() => { setStatusFilter("all"); setTechFilter("unassigned"); }}
            className={`rounded-xl glass-panel p-5 text-left transition-shadow hover:shadow-lg ${statusFilter === "all" && techFilter === "unassigned" ? "ring-2 ring-primary" : ""}`}
          >
            <h3 className="text-sm font-bold text-card-foreground mb-1">Unassigned</h3>
            <p className="text-xs text-muted-foreground mb-3">Active pools without a tech — tap to view</p>
            <span className="text-3xl font-extrabold text-foreground">{poolCounts?.unassigned ?? "—"}</span>
          </button>
        </div>

        {/* Mobile quick filter chips */}
        <div className="md:hidden flex flex-wrap gap-2">
          {[
            { label: "All", active: statusFilter === "all" && techFilter === "all" && typeFilter === "all" && stopsFilter === "all", onClick: () => { setStatusFilter("all"); setTechFilter("all"); setTypeFilter("all"); setStopsFilter("all"); } },
            { label: "Unassigned", active: techFilter === "unassigned", count: poolCounts?.unassigned, onClick: () => { setStatusFilter("all"); setTechFilter("unassigned"); } },
            { label: "Monthly", active: statusFilter === "monthly" && techFilter === "all", onClick: () => { setStatusFilter("monthly"); setTechFilter("all"); } },
            { label: "Non-Monthly", active: statusFilter === "non_monthly" && techFilter === "all", onClick: () => { setStatusFilter("non_monthly"); setTechFilter("all"); } },
            { label: "Archived", active: statusFilter === "archived", onClick: () => { setStatusFilter("archived"); setTechFilter("all"); } },
            { label: "Residential", active: typeFilter === "residential", onClick: () => { setTypeFilter(typeFilter === "residential" ? "all" : "residential"); } },
            { label: "Commercial", active: typeFilter === "commercial", onClick: () => { setTypeFilter(typeFilter === "commercial" ? "all" : "commercial"); } },
            { label: "1 Stop", active: stopsFilter === "1", onClick: () => { setStopsFilter(stopsFilter === "1" ? "all" : "1"); } },
            { label: "Multi Stop", active: stopsFilter === "multi", onClick: () => { setStopsFilter(stopsFilter === "multi" ? "all" : "multi"); } },
          ].map((chip) => (
            <button
              key={chip.label}
              type="button"
              onClick={chip.onClick}
              className={cn(
                "px-3 py-1.5 rounded-full border text-xs font-semibold transition-colors",
                chip.active
                  ? "bg-primary text-primary-foreground border-primary"
                  : "bg-card text-muted-foreground border-border hover:bg-muted"
              )}
            >
              {chip.label}
              {chip.count != null && chip.count > 0 && (
                <span className={cn("ml-1.5 rounded-full px-1.5 py-0.5 text-[10px]", chip.active ? "bg-primary/20 text-primary" : "bg-muted-foreground/10 text-muted-foreground")}>
                  {chip.count}
                </span>
              )}
            </button>
          ))}
        </div>

        {/* Filters row */}

        <GradientPanelHeader className="rounded-xl shadow-md flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <div className="flex items-center gap-3 overflow-x-auto flex-wrap">
            <h2 className="text-lg font-extrabold text-heading tracking-normal hidden md:block">
              {statusFilter === "archived" ? "Archived locations" : "All locations"}{" "}
              <span className="text-muted-foreground font-normal text-sm">
                ({filtered.length} {statusFilter === "archived" ? "archived" : "results"}
                {poolCounts && statusFilter !== "archived" ? ` · ${poolCounts.active} active` : ""})
              </span>
            </h2>

            <div className="flex items-center rounded-full bg-muted overflow-hidden">
              <span className="px-3 py-1.5 text-xs font-semibold text-muted-foreground border-r border-border bg-card">Status</span>
              <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v as any)}>
                <SelectTrigger className="border-0 shadow-none h-auto py-1.5 px-3 text-xs font-medium min-w-[60px] bg-transparent text-foreground focus:ring-ring/40">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All</SelectItem>
                  <SelectItem value="monthly">Monthly</SelectItem>
                  <SelectItem value="non_monthly">Non-Monthly</SelectItem>
                  <SelectItem value="archived">Archived</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {canEdit && (
              <div className="flex items-center rounded-full bg-muted overflow-hidden">
                <span className="px-3 py-1.5 text-xs font-semibold text-muted-foreground border-r border-border bg-card">Tech</span>
                <Select value={techFilter} onValueChange={setTechFilter}>
                  <SelectTrigger className="border-0 shadow-none h-auto py-1.5 px-3 text-xs font-medium min-w-[60px] bg-transparent text-foreground focus:ring-ring/40">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All</SelectItem>
                    <SelectItem value="assigned">Assigned</SelectItem>
                    <SelectItem value="unassigned">Unassigned</SelectItem>
                    {techs
                      .filter(t => assignedTechIds.includes(t.user_id))
                      .map(t => (
                        <SelectItem key={t.user_id} value={t.user_id}>{t.full_name}</SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            <div className="flex items-center rounded-full bg-muted overflow-hidden">
              <span className="px-3 py-1.5 text-xs font-semibold text-muted-foreground border-r border-border bg-card">City</span>
              <Select value={cityFilter} onValueChange={setCityFilter}>
                <SelectTrigger className="border-0 shadow-none h-auto py-1.5 px-3 text-xs font-medium min-w-[60px] bg-transparent text-foreground focus:ring-ring/40">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All</SelectItem>
                  {uniqueCities.map(city => (
                    <SelectItem key={city} value={city!}>{city}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex items-center rounded-full bg-muted overflow-hidden">
              <span className="px-3 py-1.5 text-xs font-semibold text-muted-foreground border-r border-border bg-card">Type</span>
              <Select value={typeFilter} onValueChange={(v) => setTypeFilter(v as any)}>
                <SelectTrigger className="border-0 shadow-none h-auto py-1.5 px-3 text-xs font-medium min-w-[60px] bg-transparent text-foreground focus:ring-ring/40">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All</SelectItem>
                  <SelectItem value="residential">Residential</SelectItem>
                  <SelectItem value="commercial">Commercial</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="flex items-center rounded-full bg-muted overflow-hidden">
              <span className="px-3 py-1.5 text-xs font-semibold text-muted-foreground border-r border-border bg-card">Stops</span>
              <Select value={stopsFilter} onValueChange={(v) => setStopsFilter(v as any)}>
                <SelectTrigger className="border-0 shadow-none h-auto py-1.5 px-3 text-xs font-medium min-w-[60px] bg-transparent text-foreground focus:ring-ring/40">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All</SelectItem>
                  <SelectItem value="1">1 Stop</SelectItem>
                  <SelectItem value="multi">Multi Stop</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {canBulk && (
              <button
                onClick={toggleSelectAll}
                className={cn(
                  "px-3 py-1.5 text-xs font-semibold rounded-full transition-all flex items-center gap-1 border",
                  selectedIds.size > 0
                    ? "bg-heading text-white border-heading"
                    : "text-foreground border-border bg-card hover:bg-muted"
                )}
              >
                <CheckSquare className="h-3.5 w-3.5" />
                <span>{selectedIds.size > 0 ? `${selectedIds.size} Selected` : "Select"}</span>
              </button>
            )}
          </div>

          <div className="relative w-full md:w-[220px]">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <input
              type="text"
              placeholder="Search locations..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full rounded-lg border border-border bg-card py-2 pl-9 pr-3 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring/40"
            />
          </div>
        </GradientPanelHeader>

        {canBulk && selectedIds.size > 0 && (
          <div className="rounded-lg bg-primary/10 border border-primary/20 px-4 py-2 flex items-center justify-between">
            <span className="text-sm font-medium text-primary">{selectedIds.size} location(s) selected</span>
            <div className="flex items-center gap-2">
              {statusFilter !== "archived" && (
                <Button variant="destructive" size="sm" className="text-xs gap-1.5" onClick={() => setBulkArchiveOpen(true)}>
                  <Archive className="h-3.5 w-3.5" />
                  Archive
                </Button>
              )}
              {statusFilter === "archived" && (
                <Button variant="default" size="sm" className="text-xs gap-1.5" onClick={() => setBulkUnarchiveOpen(true)}>
                  <ArchiveRestore className="h-3.5 w-3.5" />
                  Unarchive
                </Button>
              )}
              <Button variant="ghost" size="sm" className="text-xs text-muted-foreground" onClick={() => setSelectedIds(new Set())}>
                Deselect All
              </Button>
            </div>
          </div>
        )}

        {/* Table / Cards */}
        <div className={isMobile ? "bg-card rounded-xl border border-border" : "overflow-x-auto rounded-xl glass-panel"}>
        {loading ? (
          <div className="py-16 flex flex-col items-center gap-3">
            <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
            <p className="text-sm text-muted-foreground">Loading locations...</p>
          </div>
        ) : filtered.length === 0 ? (
          <div className="py-16 text-center">
            <p className="text-sm font-medium text-muted-foreground">No locations found</p>
            <p className="text-xs text-muted-foreground/70 mt-1">Try adjusting your search or filters</p>
          </div>
        ) : isMobile ? (
          /* ── Mobile card list ── */
          <div className="p-3 space-y-2">
            {visibleItems.map((loc) => (
              <div
                key={loc.id}
                className={cn(
                  "rounded-2xl border border-border bg-background transition-colors",
                  selectedIds.has(loc.id) && "border-primary/40 bg-primary/5"
                )}
              >
                <div className="flex items-center gap-3 p-3">
                  {canBulk && (
                    <Checkbox
                      checked={selectedIds.has(loc.id)}
                      onCheckedChange={() => toggleSelect(loc.id)}
                      className="shrink-0"
                    />
                  )}
                  <Link to={`/location/${loc.id}`} className="flex-1 min-w-0">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-semibold text-foreground truncate">{loc.address}</p>
                        <p className="text-xs text-muted-foreground truncate mt-0.5">
                          {loc.customers?.name || "—"}{loc.city ? ` · ${loc.city}` : ""}
                        </p>
                      </div>
                      {loc.monthly_service_client && (
                        <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-400 shrink-0">Monthly</span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 mt-2 flex-wrap">
                      <span className="text-[11px] font-medium text-muted-foreground bg-muted px-2 py-0.5 rounded-full">{formatDays(schedules[loc.id]?.days, loc.day_of_week)}</span>
                      <span className="text-[11px] text-muted-foreground flex items-center gap-1">
                        <User className="h-3 w-3" />{formatTechs(schedules[loc.id]?.techIds, getTechName, getTechName(loc.assigned_agent_id))}
                      </span>
                    </div>
                    {loc.created_at && (
                      <p className="text-[10px] text-muted-foreground/80 mt-1.5">
                        Added {new Date(loc.created_at).toLocaleDateString()} by {actorName(loc.created_by)}
                      </p>
                    )}
                  </Link>
                  <div className="flex items-center gap-1 shrink-0">
                    <a
                      href={getNavigationUrl(loc.address)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="h-9 w-9 rounded-xl flex items-center justify-center text-primary bg-primary/10 hover:bg-primary/20 transition-colors"
                      onClick={(e) => { e.stopPropagation(); openNavigation(loc.address, e); }}
                    >
                      <Navigation className="h-4 w-4" />
                    </a>
                    <ChevronRight className="h-4 w-4 text-muted-foreground/40" />
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : (
          /* ── Desktop table ── */
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/30">
                {canBulk && (
                  <TableHead className="w-10 px-2">
                    <Checkbox
                      checked={filtered.length > 0 && selectedIds.size === filtered.length}
                      onCheckedChange={toggleSelectAll}
                    />
                  </TableHead>
                )}
                <TableHead className="cursor-pointer select-none hover:text-foreground" onClick={() => handleSort("address")}>
                  <span className="flex items-center">Address <SortIcon col="address" /></span>
                </TableHead>
                <TableHead className="w-12 text-center cursor-pointer select-none hover:text-foreground" onClick={() => handleSort("sub")}>
                  <span className="flex items-center justify-center">Monthly <SortIcon col="sub" /></span>
                </TableHead>
                <TableHead className="cursor-pointer select-none hover:text-foreground" onClick={() => handleSort("customer")}>
                  <span className="flex items-center">Customer <SortIcon col="customer" /></span>
                </TableHead>
                <TableHead className="cursor-pointer select-none hover:text-foreground" onClick={() => handleSort("city")}>
                  <span className="flex items-center">City <SortIcon col="city" /></span>
                </TableHead>
                <TableHead className="cursor-pointer select-none hover:text-foreground" onClick={() => handleSort("day")}>
                  <span className="flex items-center">Day <SortIcon col="day" /></span>
                </TableHead>
                <TableHead className="cursor-pointer select-none hover:text-foreground" onClick={() => handleSort("tech")}>
                  <span className="flex items-center">Tech <SortIcon col="tech" /></span>
                </TableHead>
                <TableHead className="cursor-pointer select-none hover:text-foreground" onClick={() => handleSort("created")}>
                  <span className="flex items-center">Date Created <SortIcon col="created" /></span>
                </TableHead>
                {canEdit && (
                  <TableHead className="cursor-pointer select-none hover:text-foreground" onClick={() => handleSort("cost")}>
                    <span className="flex items-center">Service Cost <SortIcon col="cost" /></span>
                  </TableHead>
                )}
                <TableHead className="w-24">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visibleItems.map((loc) => (
                <TableRow key={loc.id} className={selectedIds.has(loc.id) ? "bg-accent/50" : ""}>
                  {canBulk && (
                    <TableCell className="px-2">
                      <Checkbox
                        checked={selectedIds.has(loc.id)}
                        onCheckedChange={() => toggleSelect(loc.id)}
                      />
                    </TableCell>
                  )}
                  <TableCell className="text-sm">
                    <Link to={`/location/${loc.id}`} className="text-primary hover:underline">
                      {loc.address}
                    </Link>
                  </TableCell>
                  <TableCell className="text-center">
                    {loc.monthly_service_client && <span className="inline-block h-2.5 w-2.5 rounded-full bg-[hsl(var(--success))]" title="Monthly Service Client" />}
                  </TableCell>
                  <TableCell className="font-medium">
                    <Link to={`/location/${loc.id}`} className="text-foreground hover:text-primary hover:underline">
                      {loc.customers?.name || "—"}
                    </Link>
                  </TableCell>
                  <TableCell className="text-sm">{loc.city || "—"}</TableCell>
                  <TableCell className="text-sm">{formatDays(schedules[loc.id]?.days, loc.day_of_week)}</TableCell>
                  <TableCell className="text-sm">{formatTechs(schedules[loc.id]?.techIds, getTechName, getTechName(loc.assigned_agent_id))}</TableCell>
                  <TableCell className="text-sm text-muted-foreground whitespace-nowrap">
                    {loc.created_at ? new Date(loc.created_at).toLocaleDateString() : "—"}
                    {loc.created_at && (
                      <span className="block text-[11px] text-muted-foreground/80">by {actorName(loc.created_by)}</span>
                    )}
                  </TableCell>
                  {canEdit && (
                  <TableCell className="text-sm text-muted-foreground whitespace-nowrap">
                    {isAdmin && costEditId === loc.id ? (
                      <Input
                        autoFocus
                        inputMode="decimal"
                        className="h-8 w-24"
                        value={costValue}
                        disabled={costSaving}
                        onChange={(e) => setCostValue(e.target.value)}
                        onBlur={() => saveCostEdit(loc)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") { e.preventDefault(); saveCostEdit(loc); }
                          if (e.key === "Escape") { e.preventDefault(); setCostEditId(null); }
                        }}
                      />
                    ) : isAdmin ? (
                      <button
                        type="button"
                        onClick={() => startCostEdit(loc)}
                        title="Click to edit service cost"
                        className="rounded px-1.5 py-0.5 hover:bg-primary/10 hover:text-primary transition-colors"
                      >
                        {loc.service_cost != null ? `$${(Number(loc.service_cost) / 100).toFixed(2)}` : "—"}
                      </button>
                    ) : (
                      loc.service_cost != null ? `$${(Number(loc.service_cost) / 100).toFixed(2)}` : "—"
                    )}
                  </TableCell>
                  )}
                  <TableCell>
                    <div className="flex gap-1">
                      <a
                        href={getNavigationUrl(loc.address)} onClick={(e) => openNavigation(loc.address, e)}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="Navigate"
                        className="p-1.5 rounded-md hover:bg-primary/10 text-primary transition-colors"
                      >
                        <Navigation className="h-3.5 w-3.5" />
                      </a>
                      {canEdit && (
                        <>
                          <button onClick={() => handleArchive(loc)} className="p-1.5 rounded-md hover:bg-muted text-muted-foreground hover:text-foreground transition-colors" title={loc.active ? "Archive" : "Restore"}>
                            {loc.active ? <Archive className="h-3.5 w-3.5" /> : <ArchiveRestore className="h-3.5 w-3.5" />}
                          </button>
                          <button title="Edit location" onClick={() => handleEdit(loc)} className="p-1.5 rounded-md hover:bg-muted text-muted-foreground hover:text-foreground transition-colors">
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          {isAdmin && !loc.active && (
                            <button title="Delete location" onClick={() => setDeleteLoc(loc)} className="p-1.5 rounded-md hover:bg-destructive/10 text-muted-foreground hover:text-destructive transition-colors">
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        </div>
        <ScrollSentinel sentinelRef={sentinelRef} hasMore={hasMore} visibleCount={visibleItems.length} totalCount={totalCount} />
      </div>

      {/* The global create button (MobileCreateFab) owns this corner on a phone,
          and the header's + already opens this panel. A second, gold button
          here sat underneath the blue one and could not be tapped. */}

      {/* New Location side panel: rail-coloured, content safe-centred, same as Clients */}
      {showAdd && (
        <div className="fixed inset-y-0 right-0 z-50 w-full sm:w-[520px] max-w-full border-l border-border bg-[var(--rail-bg)] shadow-[var(--elevation-3)] flex flex-col animate-in slide-in-from-right duration-200">
          <div className="flex flex-1 flex-col overflow-y-auto [justify-content:safe_center]">
            <LeadCreatePanel
              allowTypeSelect
              defaultType="client"
              onClose={() => setShowAdd(false)}
              onCreated={() => {
                setShowAdd(false);
                queryClient.invalidateQueries({ queryKey: ["pools-locations"] });
                queryClient.invalidateQueries({ queryKey: ["pools-counts"] });
              }}
            />
          </div>
        </div>
      )}

      {/* Bulk Archive Dialog */}
      <Dialog open={bulkArchiveOpen} onOpenChange={setBulkArchiveOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Archive {selectedIds.size} Location(s)</DialogTitle>
            <DialogDescription>This will archive the selected location(s), removing them from routes and unassigning them from open jobs. Finished, cancelled and trashed jobs keep their service address.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setBulkArchiveOpen(false)}>Cancel</Button>
            <Button variant="destructive" onClick={handleBulkArchive} disabled={archiving}>
              {archiving ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Archive className="h-4 w-4 mr-1" />}
              Archive
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Bulk Unarchive Dialog */}
      <Dialog open={bulkUnarchiveOpen} onOpenChange={setBulkUnarchiveOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Unarchive {selectedIds.size} Location(s)</DialogTitle>
            <DialogDescription>This will restore the selected location(s) back to active status. Open jobs that were unassigned when they were archived are not reassigned.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setBulkUnarchiveOpen(false)}>Cancel</Button>
            <Button onClick={handleBulkUnarchive} disabled={archiving}>
              {archiving ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <ArchiveRestore className="h-4 w-4 mr-1" />}
              Unarchive
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit: a side panel, like the create panels on Leads and Clients */}
      <Sheet open={!!editLoc} onOpenChange={() => setEditLoc(null)}>
        <SheetContent className="w-full sm:max-w-lg">
          <SheetHeader>
            <SheetTitle>Edit Location</SheetTitle>
            <SheetDescription>Update pool location details</SheetDescription>
          </SheetHeader>
          <div className="space-y-3 py-2">
            <div>
              <Label>Address *</Label>
              <div className="flex gap-2">
                <Input value={editForm.address} onChange={(e) => setEditForm(f => ({ ...f, address: e.target.value }))} />
                <Button type="button" variant="outline" size="sm" onClick={handleEditGeocode} disabled={editGeocoding} className="shrink-0">
                  {editGeocoding ? <Loader2 className="h-4 w-4 animate-spin" /> : "Verify"}
                </Button>
              </div>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div><Label>City *</Label><Input value={editForm.city} onChange={(e) => setEditForm(f => ({ ...f, city: e.target.value }))} /></div>
              <div><Label>State *</Label><Input value={editForm.state} onChange={(e) => setEditForm(f => ({ ...f, state: formatState(e.target.value) }))} maxLength={2} /></div>
              <div><Label>Zip *</Label><Input inputMode="numeric" value={editForm.zip} onChange={(e) => setEditForm(f => ({ ...f, zip: formatZip(e.target.value) }))} maxLength={5} /></div>
            </div>
            <div><Label>Pool Size</Label><Input value={editForm.pool_size} onChange={(e) => setEditForm(f => ({ ...f, pool_size: e.target.value }))} /></div>
            {canEdit && (
              <div><Label>Service Cost ($)</Label><Input value={editForm.service_cost} onChange={(e) => setEditForm(f => ({ ...f, service_cost: e.target.value }))} /></div>
            )}
            <div><Label>Service Notes</Label><Input value={editForm.service_notes} onChange={(e) => setEditForm(f => ({ ...f, service_notes: e.target.value }))} /></div>
            <div><Label>Gate Code</Label><Input value={editForm.gate_code} onChange={(e) => setEditForm(f => ({ ...f, gate_code: e.target.value }))} placeholder="e.g. #1234" /></div>
            <div><Label>Pet Info</Label><Input value={editForm.pet_info} onChange={(e) => setEditForm(f => ({ ...f, pet_info: e.target.value }))} placeholder="e.g. Friendly dog named Max" /></div>
          </div>
          <SheetFooter>
            <Button variant="outline" onClick={() => setEditLoc(null)}>Cancel</Button>
            <Button onClick={saveEdit}>Save</Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>

      {/* Delete Dialog */}
      <Dialog open={!!deleteLoc} onOpenChange={(open) => { if (!open) { setDeleteLoc(null); setSingleDeleteText(""); } }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="text-destructive">Delete Location</DialogTitle>
            <DialogDescription>This will permanently delete "{deleteLoc?.name}". This action cannot be undone.</DialogDescription>
          </DialogHeader>
          <div className="py-2">
            <Label className="text-xs font-semibold text-muted-foreground">Type "delete" to confirm</Label>
            <Input className="mt-1.5" value={singleDeleteText} onChange={(e) => setSingleDeleteText(e.target.value)} placeholder='Type "delete" here...' autoFocus />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setDeleteLoc(null); setSingleDeleteText(""); }}>Cancel</Button>
            <Button variant="destructive" onClick={confirmDelete} disabled={singleDeleteText.toLowerCase() !== "delete" || singleDeleting}>
              {singleDeleting ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Trash2 className="h-4 w-4 mr-1" />}
              Delete Forever
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Archive Confirmation Dialog */}
      <Dialog open={!!archiveLoc} onOpenChange={() => setArchiveLoc(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Archive Location</DialogTitle>
            <DialogDescription>
              Are you sure you want to archive "{archiveLoc?.name || archiveLoc?.address}"? Archiving will remove this location from all routes.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setArchiveLoc(null)}>Cancel</Button>
            <Button variant="destructive" onClick={confirmArchive}>Archive</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
