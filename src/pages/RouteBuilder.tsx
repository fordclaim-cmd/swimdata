import { useState, useEffect, useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { useQuery, useQueryClient, keepPreviousData } from "@tanstack/react-query";
import { useMapKey as __useMapKey } from "@/hooks/useMapKey";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/use-toast";
import { getDayName } from "@/lib/pool-data";
import { fetchRouteTechs } from "@/lib/route-techs";
import { format, addDays, nextDay, startOfDay } from "date-fns";
import { GoogleMap, useJsApiLoader, Marker, Polyline } from "@react-google-maps/api";
import {
  Zap, Loader2, Plus, X, UserCheck, Trash2, ChevronsUpDown, Check,
  RefreshCw, GripVertical, AlertTriangle,
} from "lucide-react";
import {
  DndContext, closestCenter, PointerSensor, KeyboardSensor, useSensor, useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { restrictToVerticalAxis, restrictToParentElement } from "@dnd-kit/modifiers";
import {
  arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { visitFrequencyIntervalDays, isDuplicateAssignmentError } from "@/lib/visit-cadence";
import { haversineDistance } from "@/lib/geo-utils";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { cn } from "@/lib/utils";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Label } from "@/components/ui/label";

interface TechProfile {
  user_id: string;
  full_name: string;
}

interface LocationOption {
  assignmentId?: string;
  visitId?: string;
  id: string;
  name: string;
  address: string;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
  lat: number | null;
  lng: number | null;
  day_of_week: number;
  visit_frequency: string;
  assigned_agent_id: string | null;
  customers: { name: string } | null;
  end_date?: string | null;
  created_at?: string | null;
}

interface RouteAssignmentRow {
  id: string;
  property_id: string;
  agent_id: string;
  day_of_week: number;
  visit_frequency: string;
  route_order: number;
  locations: LocationOption | null;
}

const DAYS = [
  { value: "0", label: "Sunday" },
  { value: "1", label: "Monday" },
  { value: "2", label: "Tuesday" },
  { value: "3", label: "Wednesday" },
  { value: "4", label: "Thursday" },
  { value: "5", label: "Friday" },
  { value: "6", label: "Saturday" },
];

const FREQUENCIES = [
  { value: "weekly_maintenance", label: "Weekly" },
  { value: "biweekly_maintenance", label: "Bi-Weekly" },
  { value: "triweekly_maintenance", label: "Tri-Weekly" },
];

// How far back the picker looks for a "last service" date. Bounded so the
// lookup stays a handful of pages instead of the whole visit history; anything
// older simply reads as "no service in the last 12 months", which is the answer
// the dispatcher needs anyway.
const LAST_SERVICE_LOOKBACK_DAYS = 365;

// 1,000-row cap workaround (same shape as Jobs.tsx / Pools.tsx).
async function paginateAll<T = any>(
  build: (from: number, to: number) => any,
  pageSize = 1000,
): Promise<T[]> {
  const all: T[] = [];
  let from = 0;
  for (;;) {
    const to = from + pageSize - 1;
    const { data, error } = await build(from, to);
    if (error) throw error;
    const rows = (data as T[]) || [];
    all.push(...rows);
    if (rows.length < pageSize) break;
    from += pageSize;
  }
  return all;
}

/**
 * Backfill the recurring visits for a freshly created route_assignment.
 *
 * Exported because RouteAssignments' quick-assign needs identical behaviour:
 * without these rows the tech has nothing to check into until the nightly
 * materialize-visits run catches up. Returns false if any batch failed so the
 * caller can warn.
 */
export async function scheduleVisitsForAssignment({
  propertyId,
  agentId,
  routeAssignmentId,
  startDate,
  frequency,
  routeOrder,
  endDate = null,
  occurrences = 52,
}: {
  propertyId: string;
  agentId: string;
  routeAssignmentId: string | null;
  startDate: string;
  frequency: string;
  routeOrder: number;
  endDate?: string | null;
  occurrences?: number;
}): Promise<boolean> {
  const intervalDays = visitFrequencyIntervalDays(frequency);
  const capDate = endDate ? new Date(endDate + "T12:00:00").getTime() : null;
  const inserts = [] as Array<{
    property_id: string; agent_id: string; scheduled_date: string; visit_type: string; route_order: number; route_assignment_id: string | null;
  }>;
  const start = new Date(startDate + "T12:00:00");
  for (let w = 0; w < occurrences; w++) {
    // Step by the frequency's interval so bi-weekly / tri-weekly are respected.
    const d = addDays(start, w * intervalDays);
    if (capDate !== null && d.getTime() > capDate) break;
    inserts.push({
      property_id: propertyId,
      agent_id: agentId,
      scheduled_date: format(d, "yyyy-MM-dd"),
      visit_type: frequency,
      route_order: routeOrder,
      route_assignment_id: routeAssignmentId,
    });
  }
  // Run batches in parallel — much faster than sequential 50/req loop
  const batches: typeof inserts[] = [];
  for (let i = 0; i < inserts.length; i += 50) batches.push(inserts.slice(i, i + 50));
  const results = await Promise.allSettled(
    batches.map((b) => supabase.from("visits").upsert(b as any, { onConflict: "route_assignment_id,scheduled_date", ignoreDuplicates: true })),
  );
  return !results.some((r) => r.status === "rejected" || (r.status === "fulfilled" && r.value.error));
}

export default function RouteBuilder() {
  const { user, isAdmin, isManager } = useAuth();
  const canEditRoute = isAdmin || isManager;
  const { toast } = useToast();
  const [searchParams] = useSearchParams();
  const queryClient = useQueryClient();

  const [selectedTechId, setSelectedTechId] = useState("");
  const [selectedDay, setSelectedDay] = useState("");
  const [weekView, setWeekView] = useState<"this" | "next">("this");
  const [selectedLocationId, setSelectedLocationId] = useState("");
  const [locFilter, setLocFilter] = useState<"unassigned" | "assigned">("unassigned");
  const [locSearch, setLocSearch] = useState("");
  const [locDropdownOpen, setLocDropdownOpen] = useState(false);
  const [frequency, setFrequency] = useState("weekly_maintenance");
  const [startDate, setStartDate] = useState("");
  const [stopAfter, setStopAfter] = useState<"never" | "3months" | "6months" | "1year">("never");
  const [optimizing, setOptimizing] = useState(false);
  const [loading, setLoading] = useState(false);
  const [mapKey, setMapKey] = useState<string | null>(null);
  const [assignAllTechId, setAssignAllTechId] = useState("");
  const [showAssignAllConfirm, setShowAssignAllConfirm] = useState(false);
  const [assigningAll, setAssigningAll] = useState(false);


  // Use cached map key
  const mapKeyFromHook = __useMapKey();
  useEffect(() => { if (mapKeyFromHook) setMapKey(mapKeyFromHook); }, [mapKeyFromHook]);

  // ---- React Query caches (Skimmer-style: switching tech/day reuses cached
  // results instantly, then revalidates in the background) ----
  const { data: techs = [] } = useQuery<TechProfile[]>({
    queryKey: ["route-builder", "techs", isAdmin ? "all" : user?.id],
    queryFn: async () => {
      if (isAdmin) {
        const rows = await fetchRouteTechs(false);
        return rows as TechProfile[];
      }
      const { data } = await supabase.from("profiles").select("user_id, full_name").eq("user_id", user!.id);
      return (data ?? []) as TechProfile[];
    },
    enabled: !!user,
    staleTime: 5 * 60 * 1000,
    gcTime: 30 * 60 * 1000,
  });

  const { data: locations = [] } = useQuery<LocationOption[]>({
    queryKey: ["route-builder", "locations"],
    queryFn: async () => {
      const { data } = await supabase
        .from("locations")
        .select("id, name, address, city, state, zip, lat, lng, day_of_week, visit_frequency, assigned_agent_id, created_at, customers(name)")
        .eq("active", true)
        .order("name");
      return (data ?? []) as unknown as LocationOption[];
    },
    enabled: !!user,
    staleTime: 0,
    refetchOnMount: "always",
    gcTime: 30 * 60 * 1000,
  });

  // Which pools are genuinely on somebody's route. locations.assigned_agent_id
  // is unreliable — new pools get stamped with whoever created them — so
  // "unassigned" has to mean "no live route_assignment".
  const assignedIdsKey = ["route-builder", "assigned-property-ids"] as const;
  const {
    data: assignedPropertyIds = [],
    isError: assignedIdsError,
    refetch: refetchAssignedIds,
  } = useQuery<string[]>({
    queryKey: assignedIdsKey as unknown as any[],
    queryFn: async () => {
      const today = format(startOfDay(new Date()), "yyyy-MM-dd");
      const rows = await paginateAll<{ property_id: string }>((from, to) =>
        supabase
          .from("route_assignments")
          .select("property_id")
          .eq("active", true)
          // apply-route-changes retires a stop by stamping end_date, not by
          // clearing active — an assignment that already ran out is free again.
          .or(`end_date.is.null,end_date.gte.${today}`)
          // id breaks ties — range() pagination over a non-unique sort key can
          // silently skip or repeat rows.
          .order("property_id")
          .order("id")
          .range(from, to),
      );
      return Array.from(new Set(rows.map((r) => r.property_id)));
    },
    enabled: !!user,
    staleTime: 60 * 1000,
    gcTime: 30 * 60 * 1000,
  });
  const assignedIdSet = useMemo(() => new Set(assignedPropertyIds), [assignedPropertyIds]);

  // Last completed visit per pool, for the picker. One paginated pass over the
  // look-back window — never one query per row.
  const { data: lastServiceByProperty } = useQuery<Record<string, string>>({
    queryKey: ["route-builder", "last-service"],
    queryFn: async () => {
      const cutoff = format(addDays(startOfDay(new Date()), -LAST_SERVICE_LOOKBACK_DAYS), "yyyy-MM-dd");
      const rows = await paginateAll<{ property_id: string; scheduled_date: string; completed_at: string | null }>((from, to) =>
        supabase
          .from("visits")
          .select("property_id, scheduled_date, completed_at")
          .eq("status", "completed")
          .gte("scheduled_date", cutoff)
          .order("scheduled_date")
          .order("id")
          .range(from, to),
      );
      const latest: Record<string, string> = {};
      for (const r of rows) {
        const day = r.completed_at ? r.completed_at.slice(0, 10) : r.scheduled_date;
        if (!latest[r.property_id] || day > latest[r.property_id]) latest[r.property_id] = day;
      }
      return latest;
    },
    // Only worth fetching once the dispatcher actually opens the picker.
    enabled: !!user && locDropdownOpen,
    staleTime: 5 * 60 * 1000,
    gcTime: 30 * 60 * 1000,
  });

  const techRouteKey = ["route-builder", "tech-route", selectedTechId, selectedDay] as const;
  const { data: techLocations = [] } = useQuery<LocationOption[]>({
    queryKey: techRouteKey,
    queryFn: async () => {
      const dayNum = parseInt(selectedDay);
      const { data } = await supabase
        .from("route_assignments")
        .select("id, property_id, agent_id, day_of_week, visit_frequency, route_order, locations(id, name, address, city, state, zip, lat, lng, day_of_week, visit_frequency, assigned_agent_id, customers(name))")
        .eq("agent_id", selectedTechId)
        .eq("day_of_week", dayNum)
        .eq("active", true)
        .order("route_order");
      return ((data ?? []) as unknown as RouteAssignmentRow[]).map((row) => ({
        ...(row.locations || { name: "Unnamed Pool", address: "", lat: null, lng: null, customers: null } as LocationOption),
        id: row.property_id,
        assignmentId: row.id,
        assigned_agent_id: row.agent_id,
        day_of_week: row.day_of_week,
        visit_frequency: row.visit_frequency,
      }));
    },
    enabled: !!selectedTechId && !!selectedDay,
    placeholderData: keepPreviousData,   // no blank flash on tech/day switch
    staleTime: 30 * 1000,
    gcTime: 10 * 60 * 1000,
  });


  // First-load defaults (tech + day) once techs land
  useEffect(() => {
    if (!techs.length) return;
    if (!selectedTechId) {
      const techParam = searchParams.get("tech");
      const chosen = techParam && techs.some(t => t.user_id === techParam) ? techParam : techs[0].user_id;
      setSelectedTechId(chosen);
    }
    if (!selectedDay) setSelectedDay(new Date().getDay().toString());
  }, [techs, searchParams, selectedTechId, selectedDay]);

  // Compute next 20 dates for the selected day of week
  const startDateOptions = useMemo(() => {
    if (!selectedDay) return [];
    const dayNum = parseInt(selectedDay);
    const today = startOfDay(new Date());
    // Find the first occurrence: if today is the target day, start with today
    let first: Date;
    if (today.getDay() === dayNum) {
      first = today;
    } else {
      first = nextDay(today, dayNum as 0 | 1 | 2 | 3 | 4 | 5 | 6);
    }
    const dates: { value: string; label: string }[] = [];
    for (let i = 0; i < 20; i++) {
      const d = addDays(first, i * 7);
      const prefix = i === 0 ? "This week — " : i === 1 ? "Next week — " : "";
      dates.push({
        value: format(d, "yyyy-MM-dd"),
        label: prefix + format(d, "EEEE, MMM d, yyyy"),
      });
    }
    return dates;
  }, [selectedDay]);

  // The date the left-panel route list is currently being planned for
  const viewDate = useMemo(() => {
    if (!selectedDay || startDateOptions.length === 0) return null;
    return startDateOptions[weekView === "this" ? 0 : 1]?.value ?? null;
  }, [startDateOptions, weekView, selectedDay]);

  // Sync startDate to the current week view whenever the view changes
  useEffect(() => {
    if (viewDate) setStartDate(viewDate);
  }, [viewDate]);

  // When planning next week, the left panel shows the actual visits for that
  // date, and edits are applied through apply-route-changes so this week is
  // not affected.
  const weekVisitsKey: (string | null)[] = ["route-builder", "week-visits", selectedTechId || null, selectedDay || null, viewDate];
  const { data: weekVisits = [] } = useQuery<LocationOption[]>({
    queryKey: weekVisitsKey,
    queryFn: async () => {
      const dayNum = parseInt(selectedDay);
      const { data } = await (supabase as any)
        .from("visits")
        .select("id, property_id, route_order, route_assignment_id, scheduled_date, visit_type, route_assignments(end_date), locations(id, name, address, city, state, zip, lat, lng, day_of_week, visit_frequency, assigned_agent_id, customers(name))")
        .eq("agent_id", selectedTechId)
        .eq("scheduled_date", viewDate)
        .not("status", "eq", "cancelled")
        .order("route_order");
      return ((data ?? []) as any[]).map((row) => ({
        ...(row.locations || { name: "Unnamed Pool", address: "", lat: null, lng: null, customers: null } as LocationOption),
        id: row.property_id,
        visitId: row.id,
        assignmentId: row.route_assignment_id,
        assigned_agent_id: selectedTechId,
        day_of_week: dayNum,
        visit_frequency: row.visit_type || "weekly_maintenance",
        end_date: row.route_assignments?.end_date ?? null,
      }));
    },
    enabled: weekView === "next" && !!selectedTechId && !!selectedDay && !!viewDate,
    placeholderData: keepPreviousData,
    staleTime: 30 * 1000,
    gcTime: 10 * 60 * 1000,
  });

  const displayStops = weekView === "next" ? weekVisits : techLocations;
  const activeQueryKey: any[] = weekView === "next" ? weekVisitsKey : (techRouteKey as unknown as any[]);


  // ---- Optimistic mutation helpers (Skimmer-style: UI updates instantly) ----
  const patchDisplayStops = (updater: (prev: LocationOption[]) => LocationOption[]) => {
    queryClient.setQueryData<LocationOption[]>(activeQueryKey, (prev) => updater(prev ?? []));
  };
  const patchLocations = (updater: (prev: LocationOption[]) => LocationOption[]) => {
    queryClient.setQueryData<LocationOption[]>(["route-builder", "locations"], (prev) => updater(prev ?? []));
  };
  const patchAssignedIds = (updater: (prev: string[]) => string[]) => {
    queryClient.setQueryData<string[]>(assignedIdsKey as unknown as any[], (prev) => updater(prev ?? []));
  };
  // A pool can sit on several days' routes, so removing one stop doesn't
  // necessarily free it — refetch rather than guess.
  const refreshAssignedIds = () => {
    queryClient.invalidateQueries({ queryKey: assignedIdsKey as unknown as any[] });
  };
  const rollback = () => {
    queryClient.invalidateQueries({ queryKey: techRouteKey as any });
    queryClient.invalidateQueries({ queryKey: weekVisitsKey as any });
    queryClient.invalidateQueries({ queryKey: ["route-builder", "locations"] });
    queryClient.invalidateQueries({ queryKey: assignedIdsKey as unknown as any[] });
  };

  const computeEndDate = (start: string, stopAfter: string): string | null => {
    if (stopAfter === "never") return null;
    const d = new Date(start + "T12:00:00");
    if (stopAfter === "3months") d.setMonth(d.getMonth() + 3);
    else if (stopAfter === "6months") d.setMonth(d.getMonth() + 6);
    else if (stopAfter === "1year") d.setFullYear(d.getFullYear() + 1);
    return format(d, "yyyy-MM-dd");
  };

  const toDesiredStop = (l: LocationOption, route_order: number) => ({
    property_id: l.id,
    route_order,
    agent_id: l.assigned_agent_id || selectedTechId,
    visit_frequency: l.visit_frequency,
    end_date: l.end_date || null,
  });

  const applyRouteChanges = async (
    techId: string,
    stops: Array<{ property_id: string; route_order: number; agent_id: string; visit_frequency: string; end_date: string | null }>,
  ) => {
    if (!selectedDay || !viewDate) throw new Error("Missing day or date");
    const boundaryDate = format(addDays(new Date(viewDate + "T12:00:00"), -7), "yyyy-MM-dd");
    const { data, error } = await supabase.functions.invoke("apply-route-changes", {
      body: {
        tech_id: techId,
        day_of_week: parseInt(selectedDay),
        boundary_date: boundaryDate,
        stops,
        default_stop_after: "never",
      },
    });
    if (error) throw error;
    return data;
  };

  const fetchNextWeekStops = async (techId: string, dayNum: number, date: string) => {
    const { data } = await (supabase as any)
      .from("visits")
      .select("id, route_order, route_assignment_id, scheduled_date, visit_type, route_assignments(end_date), locations(id, name, address, city, state, zip, lat, lng, day_of_week, visit_frequency, assigned_agent_id, customers(name))")
      .eq("agent_id", techId)
      .eq("scheduled_date", date)
      .not("status", "eq", "cancelled")
      .order("route_order");
    return ((data ?? []) as any[]).map((row) => ({
      ...(row.locations || { name: "Unnamed Pool", address: "", lat: null, lng: null, customers: null } as LocationOption),
      id: row.property_id,
      visitId: row.id,
      assignmentId: row.route_assignment_id,
      assigned_agent_id: techId,
      day_of_week: dayNum,
      visit_frequency: row.visit_type || "weekly_maintenance",
      end_date: row.route_assignments?.end_date ?? null,
    }));
  };

  const handleRemoveFromRoute = async (assignmentId: string) => {
    if (weekView === "next") {
      const removed = displayStops.find((l) => l.assignmentId === assignmentId);
      const desired = displayStops
        .filter((l) => l.assignmentId !== assignmentId)
        .map((l, i) => toDesiredStop(l, i + 1));
      patchDisplayStops((prev) => prev.filter((l) => l.assignmentId !== assignmentId));
      toast({ title: "Removed from next week's route" });
      try {
        await applyRouteChanges(selectedTechId, desired);
        refreshAssignedIds();
      } catch (err: any) {
        toast({ title: "Error", description: err?.message || String(err), variant: "destructive" });
        if (removed) patchDisplayStops((prev) => [...prev, removed]);
        rollback();
      }
      return;
    }

    const removed = displayStops.find((l) => l.assignmentId === assignmentId);
    patchDisplayStops((prev) => prev.filter((l) => l.assignmentId !== assignmentId));
    toast({ title: "Removed from route" });
    const { error } = await supabase.from("route_assignments").update({ active: false }).eq("id", assignmentId);
    if (error) {
      toast({ title: "Error", description: error.message, variant: "destructive" });
      if (removed) patchDisplayStops((prev) => [...prev, removed]);
      rollback();
      return;
    }
    refreshAssignedIds();
  };

  const handleReassign = async (assignmentId: string, newTechId: string) => {
    if (weekView === "next") {
      if (newTechId === selectedTechId) return;
      const techName = techs.find((t) => t.user_id === newTechId)?.full_name || "tech";
      const moved = displayStops.find((l) => l.assignmentId === assignmentId);
      if (!moved) return;
      const oldDesired = displayStops
        .filter((l) => l.assignmentId !== assignmentId)
        .map((l, i) => toDesiredStop(l, i + 1));
      patchDisplayStops((prev) => prev.filter((l) => l.assignmentId !== assignmentId));
      toast({ title: `Reassigned to ${techName}` });
      try {
        const newTechStops = await fetchNextWeekStops(newTechId, parseInt(selectedDay), viewDate!);
        if (newTechStops.some((s) => s.id === moved.id)) {
          // Already on target tech's route; just remove from current tech.
          await applyRouteChanges(selectedTechId, oldDesired);
        } else {
          const newDesired = [...newTechStops, { ...moved, assigned_agent_id: newTechId, end_date: moved.end_date || null }].map((l, i) =>
            toDesiredStop(l, i + 1)
          );
          await applyRouteChanges(newTechId, newDesired);
          await applyRouteChanges(selectedTechId, oldDesired);
        }
      } catch (err: any) {
        toast({ title: "Error", description: err?.message || String(err), variant: "destructive" });
        rollback();
      }
      return;
    }

    const techName = techs.find((t) => t.user_id === newTechId)?.full_name || "tech";
    patchDisplayStops((prev) => prev.filter((l) => l.assignmentId !== assignmentId));
    toast({ title: `Reassigned to ${techName}` });
    const { error } = await supabase.from("route_assignments").update({ agent_id: newTechId }).eq("id", assignmentId);
    if (error) {
      toast({ title: "Error", description: error.message, variant: "destructive" });
      rollback();
    }
  };

  const handleRemoveAll = async () => {
    if (weekView === "next") {
      const snapshot = displayStops;
      patchDisplayStops(() => []);
      toast({ title: `Removed ${snapshot.length} stops from next week's route` });
      try {
        await applyRouteChanges(selectedTechId, []);
        refreshAssignedIds();
      } catch (err: any) {
        toast({ title: "Error", description: err?.message || String(err), variant: "destructive" });
        patchDisplayStops(() => snapshot);
        rollback();
      }
      return;
    }

    const assignmentIds = displayStops.map((l) => l.assignmentId).filter(Boolean) as string[];
    const snapshot = displayStops;
    patchDisplayStops(() => []);
    toast({ title: `Removed ${assignmentIds.length} stops from route` });
    const { error } = await supabase.from("route_assignments").update({ active: false }).in("id", assignmentIds);
    if (error) {
      toast({ title: "Error", description: error.message, variant: "destructive" });
      patchDisplayStops(() => snapshot);
      rollback();
      return;
    }
    refreshAssignedIds();
  };

  const handleAssignAll = async () => {
    if (!assignAllTechId || displayStops.length === 0) return;
    if (weekView === "next") {
      if (assignAllTechId === selectedTechId) return;
      setAssigningAll(true);
      const targetTechId = assignAllTechId;
      const techName = techs.find((t) => t.user_id === targetTechId)?.full_name || "tech";
      const snapshot = displayStops;
      patchDisplayStops(() => []);
      toast({ title: `Reassigned ${snapshot.length} stops to ${techName}` });
      setShowAssignAllConfirm(false);
      setAssignAllTechId("");
      try {
        const newTechStops = await fetchNextWeekStops(targetTechId, parseInt(selectedDay), viewDate!);
        const existingIds = new Set(newTechStops.map((s) => s.id));
        const toMove = snapshot.filter((s) => !existingIds.has(s.id));
        const newDesired = [...newTechStops, ...toMove.map((s) => ({ ...s, assigned_agent_id: targetTechId }))].map((l, i) =>
          toDesiredStop(l, i + 1)
        );
        await applyRouteChanges(selectedTechId, []);
        await applyRouteChanges(targetTechId, newDesired);
      } catch (err: any) {
        toast({ title: "Error", description: err?.message || String(err), variant: "destructive" });
        patchDisplayStops(() => snapshot);
        rollback();
      } finally {
        setAssigningAll(false);
      }
      return;
    }

    setAssigningAll(true);
    const assignmentIds = displayStops.map((l) => l.assignmentId).filter(Boolean) as string[];
    const snapshot = displayStops;
    const targetTechId = assignAllTechId;
    const techName = techs.find((t) => t.user_id === targetTechId)?.full_name || "tech";
    patchDisplayStops(() => []);
    toast({ title: `Reassigned ${assignmentIds.length} stops to ${techName}` });
    setShowAssignAllConfirm(false);
    setAssignAllTechId("");
    const { error } = await supabase.from("route_assignments").update({ agent_id: targetTechId }).in("id", assignmentIds);
    setAssigningAll(false);
    if (error) {
      toast({ title: "Error", description: error.message, variant: "destructive" });
      patchDisplayStops(() => snapshot);
      rollback();
    }
  };

  // ---- Drag & drop reordering (desktop) ----
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const handleReorderEnd = async (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = displayStops.findIndex((l) => (l.assignmentId || l.id) === active.id);
    const newIndex = displayStops.findIndex((l) => (l.assignmentId || l.id) === over.id);
    if (oldIndex < 0 || newIndex < 0) return;
    const snapshot = displayStops;
    const reordered = arrayMove(displayStops, oldIndex, newIndex);
    patchDisplayStops(() => reordered);

    if (weekView === "next") {
      const desired = reordered.map((l, i) => toDesiredStop(l, i + 1));
      try {
        await applyRouteChanges(selectedTechId, desired);
      } catch (err: any) {
        toast({ title: "Couldn't save new order", variant: "destructive" });
        patchDisplayStops(() => snapshot);
        rollback();
      }
      return;
    }

    const updates = reordered
      .map((l, i) => (l.assignmentId ? { id: l.assignmentId, route_order: i + 1 } : null))
      .filter(Boolean) as { id: string; route_order: number }[];
    const results = await Promise.all(
      updates.map((u) => supabase.from("route_assignments").update({ route_order: u.route_order }).eq("id", u.id)),
    );
    if (results.some((r) => r.error)) {
      toast({ title: "Couldn't save new order", variant: "destructive" });
      patchDisplayStops(() => snapshot);
      rollback();
    }
  };

  // Nearest-neighbor optimizer over the current tech route. Stops without
  // lat/lng are held at the end in their current order. Reuses the
  // haversineDistance helper (same math as RouteDashboard).
  const handleOptimizeRoute = async () => {
    if (displayStops.length < 2) return;
    const withCoords = displayStops.filter((l) => l.lat != null && l.lng != null && l.assignmentId);
    const withoutCoords = displayStops.filter((l) => !(l.lat != null && l.lng != null) && l.assignmentId);
    if (withCoords.length < 2) {
      toast({ title: "Not enough stops have coordinates to optimize.", variant: "destructive" });
      return;
    }
    setOptimizing(true);
    // Seed: start at the first stop that has coords.
    const remaining = [...withCoords];
    const ordered: typeof withCoords = [remaining.shift()!];
    while (remaining.length > 0) {
      const last = ordered[ordered.length - 1];
      let bestIdx = 0;
      let bestDist = Infinity;
      for (let i = 0; i < remaining.length; i++) {
        const d = haversineDistance(last.lat!, last.lng!, remaining[i].lat!, remaining[i].lng!);
        if (d < bestDist) { bestDist = d; bestIdx = i; }
      }
      ordered.push(remaining.splice(bestIdx, 1)[0]);
    }
    const finalOrder = [...ordered, ...withoutCoords];
    const snapshot = displayStops;
    patchDisplayStops(() => finalOrder);

    if (weekView === "next") {
      const desired = finalOrder.map((l, i) => toDesiredStop(l, i + 1));
      try {
        await applyRouteChanges(selectedTechId, desired);
        toast({ title: "Route optimized", description: `Reordered ${withCoords.length} stops by nearest-neighbor.` });
      } catch (err: any) {
        toast({ title: "Couldn't save optimized order", variant: "destructive" });
        patchDisplayStops(() => snapshot);
        rollback();
      } finally {
        setOptimizing(false);
      }
      return;
    }

    const updates = finalOrder
      .map((l, i) => (l.assignmentId ? { id: l.assignmentId, route_order: i + 1 } : null))
      .filter(Boolean) as { id: string; route_order: number }[];
    const results = await Promise.all(
      updates.map((u) => supabase.from("route_assignments").update({ route_order: u.route_order }).eq("id", u.id)),
    );
    setOptimizing(false);
    if (results.some((r) => r.error)) {
      toast({ title: "Couldn't save optimized order", variant: "destructive" });
      patchDisplayStops(() => snapshot);
      rollback();
    } else {
      toast({ title: "Route optimized", description: `Reordered ${withCoords.length} stops by nearest-neighbor.` });
    }
  };

  const handleAddAssignment = async () => {
    if (!selectedTechId || !selectedLocationId) {
      toast({ title: "Select a tech and location", variant: "destructive" });
      return;
    }
    if (!startDate) {
      toast({ title: "Select a start date", variant: "destructive" });
      return;
    }
    setLoading(true);

    // Number.isNaN guard, not `||`: parseInt("0") is 0 and falsy, which silently
    // reassigned every Sunday route to today.
    const parsedDay = parseInt(selectedDay, 10);
    const dayNum = Number.isNaN(parsedDay) ? new Date().getDay() : parsedDay;
    const addedLoc = locations.find((l) => l.id === selectedLocationId);
    const routeOrder = displayStops.length + 1;
    let routeAssignmentId: string | null = null;
    let tempAssignmentId: string | null = null;

    // Compute optional end_date from Stop After (cap the recurring cadence).
    const endDate = computeEndDate(startDate, stopAfter);

    // When planning next week, add the stop through apply-route-changes so
    // this week's route stays untouched and the new stop starts next week.
    if (weekView === "next") {
      if (!addedLoc) {
        setLoading(false);
        return;
      }
      if (displayStops.some((l) => l.id === selectedLocationId)) {
        toast({ title: "This pool is already on next week's route for this day.", variant: "destructive" });
        setLoading(false);
        return;
      }
      const newStop: LocationOption = {
        ...addedLoc,
        id: selectedLocationId,
        assigned_agent_id: selectedTechId,
        day_of_week: dayNum,
        visit_frequency: frequency,
        end_date: endDate,
      };
      const desired = [...displayStops, newStop].map((l, i) => toDesiredStop(l, i + 1));
      patchDisplayStops(() => [...displayStops, newStop]);
      patchAssignedIds((prev) => (prev.includes(selectedLocationId) ? prev : [...prev, selectedLocationId]));
      setSelectedLocationId("");
      setLoading(false);
      toast({ title: "Added to next week's route", description: "Scheduling visits in the background…" });
      try {
        await applyRouteChanges(selectedTechId, desired);
      } catch (err: any) {
        toast({ title: "Error", description: err?.message || String(err), variant: "destructive" });
        rollback();
      }
      return;
    }

    // Optimistic: drop the row into the tech route + mark assigned in the locations cache
    if (addedLoc) {
      tempAssignmentId = `temp-${selectedLocationId}-${Date.now()}`;
      patchDisplayStops((prev) =>
        [...prev, { ...addedLoc, assignmentId: tempAssignmentId, assigned_agent_id: selectedTechId, day_of_week: dayNum, visit_frequency: frequency }],
      );
    }

    const { data: routeAssignment, error: updateErr } = await supabase
      .from("route_assignments")
      .insert({
        property_id: selectedLocationId,
        agent_id: selectedTechId,
        day_of_week: dayNum,
        visit_frequency: frequency as any,
        route_order: routeOrder,
        anchor_date: startDate,
        end_date: endDate,
      })
      .select("id")
      .single();

    if (updateErr) {
      if (isDuplicateAssignmentError(updateErr)) {
        toast({ title: "This pool is already on a route for that day.", variant: "destructive" });
      } else {
        toast({ title: "Error assigning location", description: updateErr.message, variant: "destructive" });
      }
      rollback();
      setLoading(false);
      return;
    }
    routeAssignmentId = routeAssignment?.id ?? null;
    if (tempAssignmentId && routeAssignmentId) {
      patchDisplayStops((prev) => prev.map((l) => l.assignmentId === tempAssignmentId ? { ...l, assignmentId: routeAssignmentId } : l));
    }
    patchAssignedIds((prev) => (prev.includes(selectedLocationId) ? prev : [...prev, selectedLocationId]));

    // Free the UI immediately; backfill 52 weeks of visits in the background.
    const backfillLocationId = selectedLocationId;
    setSelectedLocationId("");
    setLoading(false);
    toast({ title: "Route assignment added", description: "Scheduling visits in the background…" });

    void (async () => {
      const ok = await scheduleVisitsForAssignment({
        propertyId: backfillLocationId,
        agentId: selectedTechId,
        routeAssignmentId,
        startDate,
        frequency,
        routeOrder,
        endDate,
      });
      if (!ok) {
        toast({ title: "Some visits failed to schedule", description: "Retry from the route to fill in any gaps.", variant: "destructive" });
      }
    })();
  };

  // Map
  const mapCenter = useMemo(() => {
    const locs = displayStops.filter((l) => l.lat && l.lng);
    if (!locs.length) return { lat: 26.1224, lng: -80.1373 };
    return {
      lat: locs.reduce((s, l) => s + l.lat!, 0) / locs.length,
      lng: locs.reduce((s, l) => s + l.lng!, 0) / locs.length,
    };
  }, [displayStops]);

  // Build the full single-line address (street, city, state zip) for geocoding/display.
  const fullAddress = (l: LocationOption) =>
    [l.address, l.city, [l.state, l.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");

  // Map data: feed BuilderMap the FULL address so its geocoder fallback gets the right pin.
  const mapLocations = useMemo(
    () => displayStops.map((l) => ({ ...l, address: fullAddress(l) })),
    [displayStops],
  );

  // Re-sync map: re-geocode every stop using the full address and persist lat/lng to DB.
  const [resyncing, setResyncing] = useState(false);
  const handleResyncMap = async () => {
    if (!mapKey || displayStops.length === 0) return;
    setResyncing(true);
    try {
      const geocoder = new google.maps.Geocoder();
      // Geocode in parallel, then issue ONE bulk update instead of N
      // sequential round-trips to the DB.
      const results = await Promise.all(
        displayStops.map(async (l) => {
          const addr = fullAddress(l);
          if (!addr) return { id: l.id, ok: false as const };
          try {
            const res = await geocoder.geocode({ address: addr });
            const loc = res.results?.[0]?.geometry?.location;
            if (!loc) return { id: l.id, ok: false as const };
            return { id: l.id, ok: true as const, lat: loc.lat(), lng: loc.lng() };
          } catch {
            return { id: l.id, ok: false as const };
          }
        }),
      );
      let updated = 0;
      let failed = results.filter((r) => !r.ok).length;
      const successes = results.filter((r): r is { id: string; ok: true; lat: number; lng: number } => r.ok);
      // Run updates in parallel (small N, all bounded by the geocoder concurrency limits above)
      const writes = await Promise.all(
        successes.map((r) =>
          supabase.from("locations").update({ lat: r.lat, lng: r.lng }).eq("id", r.id),
        ),
      );
      for (const w of writes) {
        if (w.error) failed++; else updated++;
      }
      await queryClient.invalidateQueries({ queryKey: techRouteKey as any });
      toast({
        title: "Map re-synced",
        description: `${updated} pin${updated === 1 ? "" : "s"} updated${failed ? `, ${failed} failed` : ""}.`,
      });
    } finally {
      setResyncing(false);
    }
  };

  // Counts for the location filter dropdown
  const locationFilterCounts = useMemo(() => ({
    unassigned: locations.filter((l) => !assignedIdSet.has(l.id)).length,
    assigned: locations.filter((l) => assignedIdSet.has(l.id)).length,
  }), [locations, assignedIdSet]);

  // Memoize combobox list so each keystroke doesn't re-run filter() over 1000s of rows
  const comboboxLocations = useMemo(
    () => locations.filter((l) => locFilter === "unassigned" ? !assignedIdSet.has(l.id) : assignedIdSet.has(l.id)),
    [locations, locFilter, assignedIdSet],
  );

  // "Added Mar 4, 2026 · Last service Jul 28, 2026" for a picker row.
  const locationHistoryLabel = (l: LocationOption) => {
    const added = l.created_at ? `Added ${format(new Date(l.created_at), "MMM d, yyyy")}` : null;
    let service: string;
    // undefined = the lookup hasn't resolved yet; {} = resolved with no hits.
    if (lastServiceByProperty === undefined) {
      service = "checking service history…";
    } else {
      const last = lastServiceByProperty[l.id];
      service = last
        ? `Last service ${format(new Date(last + "T12:00:00"), "MMM d, yyyy")}`
        : "No service in 12 months";
    }
    return [added, service].filter(Boolean).join(" · ");
  };


  return (
    <div className="p-4 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-extrabold text-foreground tracking-tight">Route Builder</h1>
          <p className="text-sm text-muted-foreground mt-0.5">Manage technician route assignments</p>
        </div>
        {displayStops.length > 1 && canEditRoute && (
          <Button
            size="sm"
            className="pool-gradient text-primary-foreground gap-1.5 shadow-md"
            disabled={optimizing}
            onClick={handleOptimizeRoute}
          >
            {optimizing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Zap className="h-3.5 w-3.5" />}
            {optimizing ? "Optimizing…" : "Optimize Route"}
          </Button>
        )}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-[1fr_1fr] gap-6">
        {/* Left Panel: Route List — on mobile, show below assignment form */}
        <div className="rounded-xl border border-border bg-card overflow-hidden shadow-sm order-2 md:order-1">
          {/* Tech + Day selectors with dark blue header */}
          <div className="pool-gradient px-4 py-4 space-y-3">
            <div className="flex items-center gap-3">
              <Select value={selectedTechId} onValueChange={setSelectedTechId}>
                <SelectTrigger className="flex-1 h-10 bg-primary-foreground/10 border-primary-foreground/20 text-primary-foreground placeholder:text-primary-foreground/60">
                  <SelectValue placeholder="Choose Tech" />
                </SelectTrigger>
                <SelectContent>
                  {techs.map((t) => (
                    <SelectItem key={t.user_id} value={t.user_id}>{t.full_name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={selectedDay} onValueChange={setSelectedDay}>
                <SelectTrigger className="flex-1 h-10 bg-primary-foreground/10 border-primary-foreground/20 text-primary-foreground placeholder:text-primary-foreground/60">
                  <SelectValue placeholder="Choose Day" />
                </SelectTrigger>
                <SelectContent>
                  {DAYS.map((d) => (
                    <SelectItem key={d.value} value={d.value}>{d.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {/* Week selector for the route list */}
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setWeekView("this")}
                className={`flex-1 text-xs font-semibold px-2.5 py-1.5 rounded-md border transition-colors ${weekView === "this" ? "bg-primary-foreground text-primary border-primary-foreground" : "bg-primary-foreground/10 text-primary-foreground border-primary-foreground/20 hover:bg-primary-foreground/20"}`}
              >
                This week
              </button>
              <button
                type="button"
                onClick={() => setWeekView("next")}
                className={`flex-1 text-xs font-semibold px-2.5 py-1.5 rounded-md border transition-colors ${weekView === "next" ? "bg-primary-foreground text-primary border-primary-foreground" : "bg-primary-foreground/10 text-primary-foreground border-primary-foreground/20 hover:bg-primary-foreground/20"}`}
              >
                Next week
              </button>
            </div>
          </div>


          {/* Stats bar */}
          {selectedTechId && selectedDay && (
            <div className="flex items-center justify-between px-4 py-2.5 border-b border-border bg-gold-light text-sm">
              <div className="flex items-center gap-2">
                <span className="font-bold text-foreground">{displayStops.length} <span className="font-medium text-muted-foreground">pools on route</span></span>
                {viewDate && (
                  <span className="text-xs text-muted-foreground">— {format(new Date(viewDate + "T12:00:00"), "EEEE, MMM d, yyyy")}</span>
                )}
              </div>

              <div className="flex items-center gap-4">
                {displayStops.length > 0 && canEditRoute && (
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <button className="text-xs text-destructive hover:underline font-medium">Remove All</button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>Remove all stops?</AlertDialogTitle>
                        <AlertDialogDescription>
                          This will unassign all {displayStops.length} stops from this route.
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel>Cancel</AlertDialogCancel>
                        <AlertDialogAction onClick={handleRemoveAll} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
                          Remove All
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                )}
                {displayStops.length > 0 && canEditRoute && mapKey && (
                  <button
                    onClick={handleResyncMap}
                    disabled={resyncing}
                    className="text-xs text-primary hover:underline font-medium inline-flex items-center gap-1 disabled:opacity-60"
                    title="Re-geocode every stop on this route using the full address"
                  >
                    {resyncing ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
                    {resyncing ? "Re-syncing…" : "Re-sync map"}
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Assign All */}
          {displayStops.length > 0 && canEditRoute && (
            <div className="px-4 py-2.5 border-b border-border bg-muted/30">
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted-foreground shrink-0">Reassign all to:</span>
                <Select value={assignAllTechId} onValueChange={(v) => { setAssignAllTechId(v); setShowAssignAllConfirm(false); }}>
                  <SelectTrigger className="flex-1 h-8 text-xs"><SelectValue placeholder="Select tech..." /></SelectTrigger>
                  <SelectContent>
                    {techs.filter((t) => t.user_id !== selectedTechId).map((t) => (
                      <SelectItem key={t.user_id} value={t.user_id}>{t.full_name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {!showAssignAllConfirm ? (
                  <Button size="sm" className="h-8 text-xs pool-gradient text-primary-foreground" disabled={!assignAllTechId} onClick={() => setShowAssignAllConfirm(true)}>
                    <UserCheck className="mr-1 h-3 w-3" /> Assign All
                  </Button>
                ) : (
                  <div className="flex items-center gap-1">
                    <Button size="sm" variant="destructive" className="h-8 text-xs" disabled={assigningAll} onClick={handleAssignAll}>
                      {assigningAll ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : null}Confirm
                    </Button>
                    <Button size="sm" variant="outline" className="h-8 text-xs" onClick={() => setShowAssignAllConfirm(false)}>Cancel</Button>
                  </div>
                )}
              </div>
              {showAssignAllConfirm && (
                <p className="text-[10px] text-destructive mt-1">
                  This will reassign all {displayStops.length} stops to {techs.find(t => t.user_id === assignAllTechId)?.full_name}.
                </p>
              )}
            </div>
          )}

          {/* Route stops list */}
          <div className="max-h-[500px] overflow-y-auto divide-y divide-border">
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              modifiers={[restrictToVerticalAxis, restrictToParentElement]}
              onDragEnd={handleReorderEnd}
            >
              <SortableContext
                items={displayStops.map((l) => l.assignmentId || l.id)}
                strategy={verticalListSortingStrategy}
              >
                {displayStops.map((loc, i) => (
                  <SortableStopRow
                    key={loc.assignmentId || loc.id}
                    id={loc.assignmentId || loc.id}
                    loc={loc}
                    index={i}
                    canEdit={canEditRoute}
                    techs={techs}
                    selectedTechId={selectedTechId}
                    onReassign={handleReassign}
                    onRemove={handleRemoveFromRoute}
                  />
                ))}
              </SortableContext>
            </DndContext>
            {selectedTechId && selectedDay && displayStops.length === 0 && (
              <p className="text-center text-sm text-muted-foreground py-12">No stops on this route yet</p>
            )}
            {(!selectedTechId || !selectedDay) && (
              <p className="text-center text-sm text-muted-foreground py-12">Choose a tech and day to view route</p>
            )}
          </div>
        </div>

        {/* Right Panel: Assignment + Map */}
        {/* Right Panel: Assignment form */}
        <div className="space-y-4 order-1 md:order-2">
          {/* Customer / Location */}
          <div className="rounded-xl border border-border bg-card p-5 shadow-sm space-y-4">
            <h3 className="text-sm font-bold text-foreground tracking-tight">Add Route Assignment</h3>
            <div>
              <div className="flex items-center gap-2 mb-1.5">
                <Label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Customer / Location</Label>
                <Select value={locFilter} onValueChange={(v) => { setLocFilter(v as any); setSelectedLocationId(""); }}>
                  <SelectTrigger className="h-6 w-[110px] text-[10px] px-2 py-0 border-dashed">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="unassigned">Unassigned</SelectItem>
                    <SelectItem value="assigned">Assigned</SelectItem>
                  </SelectContent>
                </Select>
                {assignedIdsError ? (
                  // Without this lookup every pool falsely reads as unassigned,
                  // which invites double-booking — say so instead of showing a
                  // confident wrong count.
                  <button
                    type="button"
                    onClick={() => refetchAssignedIds()}
                    className="inline-flex items-center gap-1 text-[10px] font-semibold text-destructive hover:underline"
                    title="Couldn't check which pools are already on a route"
                  >
                    <AlertTriangle className="h-3 w-3" />
                    Can't tell what's assigned — retry
                  </button>
                ) : (
                  <span className="inline-flex items-center justify-center min-w-[1.25rem] h-5 px-1.5 rounded-full bg-primary/10 text-[10px] font-bold text-primary">
                    {locationFilterCounts[locFilter]}
                  </span>
                )}
              </div>

              <Popover open={locDropdownOpen} onOpenChange={setLocDropdownOpen}>
                <PopoverTrigger asChild>
                  <Button variant="outline" role="combobox" className="w-full justify-between font-normal text-sm h-10">
                    {selectedLocationId
                      ? (() => {
                          const loc = locations.find(l => l.id === selectedLocationId);
                          return loc ? `${loc.customers?.name ? loc.customers.name + " — " : ""}${loc.name}` : "Select location";
                        })()
                      : "Select location..."}
                    <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-[var(--radix-popover-trigger-width)] p-0" align="start">
                  <Command>
                    <CommandInput placeholder="Search customers or locations..." />
                    <CommandList>
                      <CommandEmpty>No locations found.</CommandEmpty>
                      <CommandGroup>
                        {comboboxLocations.map((l) => (
                            <CommandItem
                              key={l.id}
                              value={`${l.customers?.name || ""} ${l.name} ${l.address}`}
                              onSelect={() => {
                                setSelectedLocationId(l.id);
                                setLocDropdownOpen(false);
                              }}
                            >
                              <Check className={cn("mr-2 h-4 w-4 shrink-0", selectedLocationId === l.id ? "opacity-100" : "opacity-0")} />
                              <div className="min-w-0 flex-1">
                                <span className="truncate block">
                                  {l.customers?.name ? <span className="font-medium">{l.customers.name}</span> : null}
                                  {l.customers?.name ? " — " : ""}{l.name}
                                </span>
                                <span className="truncate block text-[10px] text-muted-foreground">
                                  {locationHistoryLabel(l)}
                                </span>
                              </div>
                            </CommandItem>
                          ))}
                      </CommandGroup>
                    </CommandList>
                  </Command>
                </PopoverContent>
              </Popover>
            </div>

            {/* Frequency / Start On / Stop After */}
            <div className="grid grid-cols-3 gap-3">
              <div>
                <Label className="text-xs text-muted-foreground mb-1 block uppercase tracking-wider">Frequency</Label>
                <Select value={frequency} onValueChange={setFrequency}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {FREQUENCIES.map((f) => (
                      <SelectItem key={f.value} value={f.value}>{f.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs text-muted-foreground mb-1 block uppercase tracking-wider">Start On</Label>
                <div className="flex gap-1.5 mb-1.5">
                  <button
                    type="button"
                    onClick={() => setWeekView("this")}
                    className={`text-xs font-semibold px-2.5 py-1 rounded-md border transition-colors ${weekView === "this" ? "bg-primary text-primary-foreground border-primary" : "bg-background border-border hover:bg-muted"}`}
                  >
                    This week
                  </button>
                  <button
                    type="button"
                    onClick={() => setWeekView("next")}
                    className={`text-xs font-semibold px-2.5 py-1 rounded-md border transition-colors ${weekView === "next" ? "bg-primary text-primary-foreground border-primary" : "bg-background border-border hover:bg-muted"}`}
                  >
                    Next week
                  </button>
                </div>

                <Select value={startDate} onValueChange={setStartDate}>
                  <SelectTrigger><SelectValue placeholder="Select date" /></SelectTrigger>
                  <SelectContent>
                    {startDateOptions.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs text-muted-foreground mb-1 block uppercase tracking-wider">Stop After</Label>
                <Select value={stopAfter} onValueChange={(v) => setStopAfter(v as any)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="never">no end</SelectItem>
                    <SelectItem value="3months">3 Months</SelectItem>
                    <SelectItem value="6months">6 Months</SelectItem>
                    <SelectItem value="1year">1 Year</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <Button className="w-full pool-gradient-gold text-gold-foreground h-11 text-sm font-bold shadow-md hover:opacity-90 transition-opacity" onClick={handleAddAssignment} disabled={loading || !selectedTechId || !selectedLocationId}>
              <Plus className="mr-1.5 h-4 w-4" /> {loading ? "Adding..." : "Add Route Assignment"}
            </Button>
          </div>

          {/* Map — visible on md+ inside right panel */}
          <div className="hidden md:block rounded-xl border border-border overflow-hidden shadow-sm" style={{ height: 400 }}>
            {mapKey ? (
              <BuilderMap apiKey={mapKey} locations={mapLocations as any} center={mapCenter} />
            ) : (
              <div className="flex items-center justify-center h-full text-muted-foreground bg-card">
                <Loader2 className="h-6 w-6 animate-spin mr-2" /> Loading map...
              </div>
            )}
          </div>
        </div>

        {/* Map — mobile only, at the very bottom */}
        <div className="md:hidden order-3 rounded-xl border border-border overflow-hidden shadow-sm" style={{ height: 300 }}>
          {mapKey ? (
            <BuilderMap apiKey={mapKey} locations={mapLocations as any} center={mapCenter} />
          ) : (
            <div className="flex items-center justify-center h-full text-muted-foreground bg-card">
              <Loader2 className="h-6 w-6 animate-spin mr-2" /> Loading map...
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function SortableStopRow({ id, loc, index, canEdit, techs, selectedTechId, onReassign, onRemove }: {
  id: string;
  loc: LocationOption;
  index: number;
  canEdit: boolean;
  techs: TechProfile[];
  selectedTechId: string;
  onReassign: (assignmentId: string, newTechId: string) => void;
  onRemove: (assignmentId: string) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id });
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.6 : 1,
    zIndex: isDragging ? 10 : "auto" as any,
  };
  return (
    <div
      ref={setNodeRef}
      style={style}
      className="flex items-center gap-0 group hover:bg-muted/40 transition-colors bg-card"
    >
      {/* Drag handle */}
      {canEdit && loc.assignmentId && (
        <button
          {...attributes}
          {...listeners}
          className="flex items-center justify-center w-7 shrink-0 self-stretch text-muted-foreground hover:text-foreground cursor-grab active:cursor-grabbing touch-none"
          aria-label="Drag to reorder"
          title="Drag to reorder"
        >
          <GripVertical className="h-4 w-4" />
        </button>
      )}
      {/* Number badge — gold */}
      <div className="flex items-center justify-center w-14 shrink-0 self-stretch pool-gradient-gold">
        <span className="text-lg font-extrabold text-gold-foreground">{index + 1}</span>
      </div>
      {/* Content */}
      <div className="flex-1 min-w-0 px-3 py-3">
        <button
          onClick={() => window.open(`/location/${loc.id}`, "_blank")}
          className="text-sm font-semibold text-primary hover:underline text-left truncate block"
        >
          {loc.customers?.name ? `${loc.customers.name}` : loc.name}
        </button>
        <p className="text-xs text-muted-foreground truncate mt-0.5">
          {[loc.address, loc.city, [loc.state, loc.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ")}
        </p>
      </div>
      {/* Actions — always visible on touch, hover-reveal on desktop */}
      <div className="flex items-center gap-1 pr-3 shrink-0 opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-opacity">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="icon" variant="ghost" className="h-11 w-11 md:h-7 md:w-7" title="Reassign">
              <UserCheck className="h-3.5 w-3.5 text-accent" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {techs.filter((t) => t.user_id !== selectedTechId).map((t) => (
              <DropdownMenuItem key={t.user_id} onClick={() => loc.assignmentId && onReassign(loc.assignmentId, t.user_id)}>
                {t.full_name}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        {canEdit && (
          <Button size="icon" variant="ghost" className="h-11 w-11 md:h-7 md:w-7 text-destructive hover:text-destructive" title="Remove" onClick={() => loc.assignmentId && onRemove(loc.assignmentId)}>
            <X className="h-3.5 w-3.5" />
          </Button>
        )}
      </div>
    </div>
  );
}

function builderPinIcon(label: string) {
  // Branded navy pin so route stops stand out on the basemap.
  const color = "#0B2545";
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='30' height='40' viewBox='0 0 30 40'>
    <path d='M15 0C6.7 0 0 6.7 0 15c0 11 15 25 15 25s15-14 15-25C30 6.7 23.3 0 15 0z' fill='${color}' stroke='white' stroke-width='1.5'/>
    <circle cx='15' cy='15' r='9' fill='white'/>
    <text x='15' y='19' text-anchor='middle' font-family='Arial,sans-serif' font-size='12' font-weight='700' fill='${color}'>${label}</text>
  </svg>`;
  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
}

function BuilderMap({ apiKey, locations, center }: {
  apiKey: string;
  locations: { id: string; lat: number | null; lng: number | null; name: string; address: string }[];
  center: { lat: number; lng: number };
}) {
  const { isLoaded } = useJsApiLoader({ googleMapsApiKey: apiKey, id: "google-maps-script" });
  const [geocoded, setGeocoded] = useState<Record<string, { lat: number; lng: number }>>({});
  const [map, setMap] = useState<google.maps.Map | null>(null);

  // Geocode any stops missing coordinates so the full route renders, not just
  // pre-geocoded entries. Cached in state by location id for the session.
  useEffect(() => {
    if (!isLoaded) return;
    const needs = locations.filter((l) => (!l.lat || !l.lng) && l.address && !geocoded[l.id]);
    if (!needs.length) return;
    const geocoder = new google.maps.Geocoder();
    let cancelled = false;
    (async () => {
      const updates: Record<string, { lat: number; lng: number }> = {};
      for (const l of needs) {
        try {
          const res = await geocoder.geocode({ address: l.address });
          const loc = res.results?.[0]?.geometry?.location;
          if (loc) updates[l.id] = { lat: loc.lat(), lng: loc.lng() };
        } catch { /* ignore individual failures */ }
      }
      if (!cancelled && Object.keys(updates).length) {
        setGeocoded((prev) => ({ ...prev, ...updates }));
      }
    })();
    return () => { cancelled = true; };
  }, [isLoaded, locations, geocoded]);

  const resolved = useMemo(
    () => locations
      .map((l) => {
        const lat = l.lat ?? geocoded[l.id]?.lat ?? null;
        const lng = l.lng ?? geocoded[l.id]?.lng ?? null;
        return lat != null && lng != null ? { id: l.id, name: l.name, lat, lng } : null;
      })
      .filter((x): x is { id: string; name: string; lat: number; lng: number } => !!x),
    [locations, geocoded],
  );

  // Fit the viewport to all stops whenever the resolved set changes.
  useEffect(() => {
    if (!map || !resolved.length) return;
    const bounds = new google.maps.LatLngBounds();
    resolved.forEach((p) => bounds.extend({ lat: p.lat, lng: p.lng }));
    map.fitBounds(bounds, 60);
  }, [map, resolved]);

  if (!isLoaded) return <div className="flex items-center justify-center h-full text-muted-foreground"><Loader2 className="h-6 w-6 animate-spin" /></div>;

  return (
    <GoogleMap
      mapContainerStyle={{ width: "100%", height: "100%" }}
      center={center}
      zoom={11}
      onLoad={(m) => setMap(m)}
      onUnmount={() => setMap(null)}
    >
      {resolved.length > 1 && (
        <Polyline
          path={resolved.map((p) => ({ lat: p.lat, lng: p.lng }))}
          options={{ strokeColor: "#0B2545", strokeOpacity: 0.85, strokeWeight: 3, geodesic: true }}
        />
      )}
      {resolved.map((p, i) => (
        <Marker
          key={p.id}
          position={{ lat: p.lat, lng: p.lng }}
          title={p.name}
          icon={{ url: builderPinIcon(String(i + 1)) } as any}
        />
      ))}
    </GoogleMap>
  );
}
