import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { useSearchParams, useNavigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { paginateAll } from "@/lib/paginate";
import { useQuery, useQueryClient, keepPreviousData } from "@tanstack/react-query";
import { useMapKey as __useMapKey } from "@/hooks/useMapKey";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/use-toast";
import { getDayName } from "@/lib/pool-data";
import { fetchRouteTechs } from "@/lib/route-techs";
import { RouteRebuildWizard } from "@/components/routes/RouteRebuildWizard";
import RouteSyncIssuesPanel, { SyncIssuesButton } from "@/components/routes/RouteSyncIssuesPanel";
import { MoveRouteDayDialog } from "@/components/routes/MoveRouteDayDialog";
import { DayCrewDialog, UNASSIGNED_TECH } from "@/components/routes/DayCrewDialog";
import { format, addDays, nextDay, startOfDay } from "date-fns";
import { GoogleMap, useJsApiLoader, MarkerF, InfoWindowF, PolylineF } from "@react-google-maps/api";
import {
  Zap, Loader2, Plus, X, UserCheck, Trash2, ChevronsUpDown, Check, Wand2,
  RefreshCw, GripVertical, ArrowRightLeft, CalendarDays, LocateFixed,
} from "lucide-react";
import { parseRouteDateParam, parseRouteDayParam, parseRouteWeekParam } from "@/lib/routes-url";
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
import { estimateRoute, SERVICE_MINUTES, type StopEstimate } from "@/lib/route-eta";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { cn } from "@/lib/utils";
import { logActivity } from "@/lib/activity-log";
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
  monthly_service_client?: boolean | null;
  customers: { name: string } | null;
  end_date?: string | null;
  created_at?: string | null;
  last_service_date?: string | null;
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

// "weekly" — the enum value, not a label.
//
// This was "weekly_maintenance", which is not a member of visit_frequency
// (weekly | twice_weekly | biweekly | monthly | custom). Every attempt to add a
// stop from this screen therefore came back 22P02 "invalid input value for enum
// visit_frequency" and nothing was written: adding a stop to a route was
// completely broken, and the label had simply been mistaken for the value.
const DEFAULT_FREQUENCY = "weekly";

const fmtDate = (d: string | null | undefined) => {
  if (!d) return null;
  try {
    return format(new Date(d.includes("T") ? d : `${d}T12:00:00`), "MM/dd/yyyy");
  } catch {
    return null;
  }
};

export default function RouteBuilder() {
  const { user, isAdmin, isManager, role } = useAuth();
  const canEditRoute = isAdmin || isManager;
  const { toast } = useToast();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();

  const [selectedTechId, setSelectedTechId] = useState("");
  const [selectedDay, setSelectedDay] = useState("");
  const [rebuildOpen, setRebuildOpen] = useState(false);
  const [moveDayOpen, setMoveDayOpen] = useState(false);
  const [dayCrewOpen, setDayCrewOpen] = useState(false);
  const [syncOpen, setSyncOpen] = useState(false);
  const [weekView, setWeekView] = useState<"this" | "next">(
    () => parseRouteWeekParam(searchParams.get("week")) ?? "this",
  );

  const [selectedLocationId, setSelectedLocationId] = useState("");
  const [locFilter, setLocFilter] = useState<"unassigned" | "unassigned_monthly" | "assigned">("unassigned");
  const [locSearch, setLocSearch] = useState("");
  const [locDropdownOpen, setLocDropdownOpen] = useState(false);
  const frequency = DEFAULT_FREQUENCY;
  const [startDate, setStartDate] = useState("");
  const [stopAfter, setStopAfter] = useState<string>("never");
  const [optimizing, setOptimizing] = useState(false);
  // Serializes edge-function route writes so rapid drags can't interleave.
  const applyChainRef = useRef<Promise<void>>(Promise.resolve());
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
    // Key on the resolved role so the list is refetched once the role loads —
    // otherwise a manager who lands before role hydration gets stuck on the
    // "just me" cache entry.
    queryKey: ["route-builder", "techs", role ?? "pending", canEditRoute ? "all" : user?.id],
    queryFn: async () => {
      if (canEditRoute) {
        const rows = await fetchRouteTechs(false);
        return rows as TechProfile[];
      }
      const { data, error } = await supabase.from("profiles").select("user_id, full_name").eq("user_id", user!.id);
      if (error) throw error;
      return (data ?? []) as TechProfile[];
    },
    enabled: !!user && !!role,
    staleTime: 5 * 60 * 1000,
    gcTime: 30 * 60 * 1000,
  });

  // Every pool the combobox can offer, and the population the "Unassigned"
  // filter counts. 1420 rows in the volume tenant, so it has to page: unpaged
  // this returned PostgREST's first 1000 and the filter badge read 272
  // unassigned against a true 378.
  //
  // src/lib/route-data-prefetch.ts warms this exact key, and because this query
  // is staleTime 0 / refetchOnMount "always", whatever the mount refetch
  // returns is what the screen ends up showing — a truncated read here silently
  // overwrote the prefetcher's complete one, so the count on screen depended on
  // whether the click beat the prefetch. Both halves must run the SAME query;
  // if you change the select string or the ordering, change it there too.
  //
  // .order("name") alone cannot page this table — seven names repeat in the
  // volume tenant, and a tie straddling a page boundary duplicates one row and
  // drops another. `id` is the unique tiebreak paginateAll requires.
  const {
    data: locations = [],
    error: locationsError,
    isFetching: locationsFetching,
    refetch: refetchLocations,
  } = useQuery<LocationOption[]>({
    queryKey: ["route-builder", "locations"],
    // paginateAll throws on a failed page instead of resolving empty, so a
    // broken read surfaces as a query error rather than caching as a
    // successful empty array and rendering an empty builder with no retry.
    queryFn: () =>
      paginateAll<any>((from, to) =>
        supabase
          .from("locations")
          .select("id, name, address, city, state, zip, lat, lng, day_of_week, visit_frequency, assigned_agent_id, monthly_service_client, created_at, customers(name)")
          .eq("active", true)
          .order("name")
          .order("id")
          .range(from, to),
      ) as Promise<LocationOption[]>,
    enabled: !!user,
    staleTime: 0,
    refetchOnMount: "always",
    gcTime: 30 * 60 * 1000,
  });

  // Most recent completed visit date per location (used in the customer dropdown).
  //
  // This is a per-pool aggregate built from a whole-table scan, so it has to
  // read the whole table: unpaged, it saw 1000 of 3462 completed visits and
  // knew a last-service date for 826 of the 1163 pools that have ever been
  // serviced. Sorting by scheduled_date desc made that look deliberate — the
  // newest visits, so surely the newest dates — but the truncation is by DATE,
  // not by pool, so the pools it dropped were the ones serviced longest ago:
  // exactly the ones a dispatcher opens this dropdown to find.
  //
  // Grouping by property_id first means the winner for each pool is the first
  // row of its own run, so the reducer below still takes one pass. `id` is the
  // unique tiebreaker paginateAll requires — (property_id, scheduled_date) is
  // not unique, and a page boundary inside a tie would duplicate one row and
  // lose another. Two columns over four pages is a cheap read.
  const { data: lastServiceDates = {} } = useQuery<Record<string, string>>({
    queryKey: ["route-builder", "last-service-dates"],
    queryFn: async () => {
      const rows = await paginateAll<{ property_id: string; scheduled_date: string }>((from, to) =>
        supabase
          .from("visits")
          .select("property_id, scheduled_date")
          .eq("status", "completed")
          .order("property_id")
          .order("scheduled_date", { ascending: false })
          .order("id")
          .range(from, to),
      );
      const result: Record<string, string> = {};
      rows.forEach((v) => {
        if (!result[v.property_id]) result[v.property_id] = v.scheduled_date;
      });
      return result;
    },
    enabled: !!user,
    staleTime: 5 * 60 * 1000,
    gcTime: 30 * 60 * 1000,
  });

  // Existing active assignments for the picked property (all techs / all days).
  const {
    data: locAssignments = [],
    refetch: refetchLocAssignments,
  } = useQuery<{ id: string; agent_id: string; day_of_week: number; visit_frequency: string; tech_name: string }[]>({
    queryKey: ["route-builder", "loc-assignments", selectedLocationId],
    enabled: !!selectedLocationId,
    staleTime: 0,
    queryFn: async () => {
      // This list is what "Currently Assigned" reads, and the Remove buttons
      // beside it act on. A swallowed error rendered "Not assigned to any route
      // yet" for a pool that IS on a route — an invitation to double-book it.
      const { data, error } = await supabase
        .from("route_assignments")
        .select("id, agent_id, day_of_week, visit_frequency")
        .eq("property_id", selectedLocationId)
        .eq("active", true)
        .or(`end_date.is.null,end_date.gte.${format(new Date(), "yyyy-MM-dd")}`)
        .order("day_of_week");
      if (error) throw error;
      const rows = data ?? [];
      const ids = [...new Set(rows.map((r) => r.agent_id).filter(Boolean))] as string[];
      let names: Record<string, string> = {};
      if (ids.length > 0) {
        const { data: profs, error: profErr } = await supabase.from("profiles").select("user_id, full_name").in("user_id", ids);
        if (profErr) throw profErr;
        names = Object.fromEntries((profs ?? []).map((p) => [p.user_id, p.full_name as string]));
      }
      return rows.map((r) => ({ ...r, tech_name: names[r.agent_id] || "Unassigned" }));
    },
  });

  /**
   * The date to stamp on a stop that is coming off the board.
   *
   * `assignment_dates_ordered` is CHECK (end_date is null or end_date >=
   * start_date), and the two dates are kept on different clocks: start_date
   * defaults to the database's CURRENT_DATE, which is UTC, while this screen's
   * "today" is the browser's local date. Every evening after 8pm Eastern the
   * browser is a day behind the database, so a plain `end_date = today` closes
   * the row before it started and Postgres rejects the whole PATCH with 23514.
   * Never write a close date earlier than the row's own start.
   */
  const closeDateFor = (startDate: string | null | undefined) => {
    const today = format(new Date(), "yyyy-MM-dd");
    return startDate && startDate > today ? startDate : today;
  };

  /** Close one assignment. Returns why it did not close, or null on success. */
  const closeAssignment = async (assignmentId: string): Promise<string | null> => {
    const { data: row, error: readErr } = await supabase
      .from("route_assignments")
      .select("start_date")
      .eq("id", assignmentId)
      .maybeSingle();
    if (readErr) return readErr.message;
    const { data, error } = await supabase
      .from("route_assignments")
      .update({ active: false, end_date: closeDateFor(row?.start_date) })
      .eq("id", assignmentId)
      .select("id");
    if (error) return error.message;
    // PostgREST answers a PATCH that matched no row with a cheerful 200 and an
    // empty body. That is not an error, and it is not a removal either — asking
    // for the rows back is the only way to tell the two apart.
    if (!data || data.length === 0) return "That stop is no longer on this route.";
    return null;
  };

  const removeLocationAssignment = async (assignmentId: string) => {
    const today = format(new Date(), "yyyy-MM-dd");
    const failure = await closeAssignment(assignmentId);
    if (failure) {
      toast({ title: "Error removing assignment", description: failure, variant: "destructive" });
      return;
    }
    // Drop future scheduled visits tied to this assignment.
    const { error: visitError } = await supabase
      .from("visits")
      .delete()
      .eq("route_assignment_id", assignmentId)
      .gte("scheduled_date", today)
      .eq("status", "scheduled");
    toast(
      visitError
        ? { title: "Assignment removed, but scheduled visits remain", description: visitError.message, variant: "destructive" }
        : { title: "Assignment removed" }
    );
    refetchLocAssignments();
    queryClient.invalidateQueries({ queryKey: ["route-builder"] });
  };

  const techRouteKey = ["route-builder", "tech-route", selectedTechId, selectedDay] as const;
  const { data: techLocations = [] } = useQuery<LocationOption[]>({
    queryKey: techRouteKey,
    queryFn: async () => {
      const dayNum = parseInt(selectedDay);
      // One tech-day is 208 stops at the top of the volume tenant, so this
      // fits in a page today — but the board it feeds is the thing a
      // dispatcher reorders and reassigns from, and a route silently missing
      // its tail would be reassigned without it. Page it, and tiebreak on `id`:
      // nothing constrains route_order to be unique within a tech-day (the
      // sibling visits table already has a duplicate pair), and offset paging
      // on a non-unique key repeats rows on one page and loses them on another.
      // Sequential — one page of results means a speculative second request
      // would be pure waste on a tech's tablet.
      const rows = await paginateAll<RouteAssignmentRow>(
        (from, to) => {
          let q = supabase
            .from("route_assignments")
            .select("id, property_id, agent_id, day_of_week, visit_frequency, route_order, locations(id, name, address, city, state, zip, lat, lng, day_of_week, visit_frequency, assigned_agent_id, customers(name))")
            .eq("day_of_week", dayNum)
            .eq("active", true)
            // Assignments closed at a past boundary are still flagged active until
            // their last visit passes — showing them duplicates every stop.
            .or(`end_date.is.null,end_date.gte.${format(new Date(), "yyyy-MM-dd")}`);
          q = selectedTechId === UNASSIGNED_TECH
            ? q.is("agent_id", null)
            : q.eq("agent_id", selectedTechId);
          return q.order("route_order").order("id").range(from, to) as unknown as PromiseLike<{
            data: RouteAssignmentRow[] | null; error: any;
          }>;
        },
        1000,
        50000,
        1,
      );
      return rows.map((row) => ({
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
    // Unassigned stops have no visits yet, so next-week planning does not apply.
    if (selectedTechId === UNASSIGNED_TECH && weekView === "next") setWeekView("this");
  }, [selectedTechId, weekView]);

  useEffect(() => {
    if (selectedTechId === UNASSIGNED_TECH) return;
    if (!techs.length) return;
    if (!selectedTechId) {
      const techParam = searchParams.get("tech");
      const chosen =
        techParam === UNASSIGNED_TECH
          ? UNASSIGNED_TECH
          : techParam && techs.some((t) => t.user_id === techParam)
            ? techParam
            : techs[0].user_id;
      setSelectedTechId(chosen);
    }
    if (!selectedDay) {
      const dayParam = parseRouteDayParam(searchParams.get("day"));
      const dateParam = parseRouteDateParam(searchParams.get("date"));
      const chosenDay = dayParam ?? (dateParam ? String(dateParam.getDay()) : new Date().getDay().toString());
      setSelectedDay(chosenDay);
    }
  }, [techs, searchParams, selectedTechId, selectedDay]);

  // Keep tech / weekday / week selection in the URL so switching /routes/* tabs preserves context.
  useEffect(() => {
    if (!selectedTechId || !selectedDay) return;
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set("tech", selectedTechId);
      next.set("day", selectedDay);
      if (weekView === "next") next.set("week", "next");
      else next.delete("week");
      next.delete("date");
      return next.toString() === prev.toString() ? prev : next;
    }, { replace: true });
  }, [selectedTechId, selectedDay, weekView, setSearchParams]);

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

  // Stop After options: "No End" plus the selected start date and the next 24 same-weekday dates after it.
  const stopAfterOptions = useMemo(() => {
    if (!startDate) return [];
    const start = new Date(startDate + "T12:00:00");
    const dates: { value: string; label: string }[] = [];
    for (let i = 0; i <= 24; i++) {
      const d = addDays(start, i * 7);
      dates.push({ value: format(d, "yyyy-MM-dd"), label: format(d, "EEEE, MMM d, yyyy") });
    }
    return dates;
  }, [startDate]);

  // Keep Stop After valid whenever the start date changes
  useEffect(() => {
    if (stopAfter !== "never" && !stopAfterOptions.some((o) => o.value === stopAfter)) {
      setStopAfter("never");
    }
  }, [stopAfterOptions]);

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

  // One tech's visits for one date. Both the displayed next-week board and the
  // reassign handlers read this; they used to carry two copies of the select
  // string and drifted apart once already, so there is exactly one now.
  // `route_order` is NOT unique within a tech-day — one duplicated pair exists
  // in the volume tenant right now — so `id` is the unique tiebreak paginateAll
  // requires. Sequential: the busiest tech-day is 198 visits, one page, and a
  // speculative second request would be pure waste on a tech's tablet.
  const fetchWeekVisitRows = (techId: string, date: string) =>
    paginateAll<any>(
      (from, to) =>
        (supabase as any)
          .from("visits")
          .select("id, property_id, route_order, route_assignment_id, scheduled_date, visit_type, route_assignments(end_date), locations(id, name, address, city, state, zip, lat, lng, day_of_week, visit_frequency, assigned_agent_id, customers(name))")
          .eq("agent_id", techId)
          .eq("scheduled_date", date)
          .not("status", "eq", "cancelled")
          .order("route_order")
          .order("id")
          .range(from, to),
      1000,
      50000,
      1,
    );

  const { data: weekVisits = [] } = useQuery<LocationOption[]>({
    queryKey: weekVisitsKey,
    queryFn: async () => {
      const dayNum = parseInt(selectedDay);
      const data = await fetchWeekVisitRows(selectedTechId, viewDate!);
      return (data as any[]).map((row) => ({
        ...(row.locations || { name: "Unnamed Pool", address: "", lat: null, lng: null, customers: null } as LocationOption),
        id: row.property_id,
        visitId: row.id,
        assignmentId: row.route_assignment_id,
        assigned_agent_id: selectedTechId,
        day_of_week: dayNum,
        // The frequency comes from the LOCATION, which resolves it from the
        // service agreement or the route assignment. This read row.visit_type — a
        // recurring/one_off/callback value — as if it were a frequency, and fell
        // back to "weekly_maintenance", which is not a visit_frequency member
        // either. Both halves fed apply-route-changes and broke next-week edits.
        visit_frequency: row.locations?.visit_frequency || "weekly",
        end_date: row.route_assignments?.end_date ?? null,
      }));
    },
    enabled: weekView === "next" && !!selectedTechId && selectedTechId !== UNASSIGNED_TECH && !!selectedDay && !!viewDate,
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
  const rollback = () => {
    queryClient.invalidateQueries({ queryKey: techRouteKey as any });
    queryClient.invalidateQueries({ queryKey: weekVisitsKey as any });
    queryClient.invalidateQueries({ queryKey: ["route-builder", "locations"] });
  };

  const computeEndDate = (_start: string, stopAfter: string): string | null => {
    // "never" = open-ended; otherwise the value is the last service date (yyyy-MM-dd).
    if (!stopAfter || stopAfter === "never") return null;
    return stopAfter;
  };

  // `location_id` here is the apply-route-changes edge function's payload key
  // (its zod schema requires that exact name), not a database column.
  const toDesiredStop = (l: LocationOption, route_order: number) => ({
    location_id: l.id,
    route_order,
    agent_id: l.assigned_agent_id || selectedTechId,
    visit_frequency: l.visit_frequency,
    end_date: l.end_date || null,
  });

  // Stable identity for a stop row. Next-week stops come from `visits`, and
  // ad-hoc visits have no route_assignment_id — keying on assignmentId alone
  // made those rows undraggable and their Remove/Reassign buttons dead.
  const stopKey = (l: LocationOption) =>
    l.assignmentId || (l.visitId ? `visit:${l.visitId}` : l.id);

  /**
   * apply-route-changes refuses to book a visit on a day the pool already has
   * a live one, and returns every date it skipped in `blocked`. The dispatcher
   * used to see none of that: the route redrew, the skipped dates simply were
   * not on it, and the only way to notice was to count stops. A date the
   * server deliberately declined is information, not noise — say so.
   */
  const reportBlocked = (data: any) => {
    const blocked: { location_id: string; scheduled_date: string; reason: string }[] =
      Array.isArray(data?.blocked) ? data.blocked : [];
    if (blocked.length === 0) return;
    const nameOf = (id: string) =>
      locations.find((l) => l.id === id)?.name || locations.find((l) => l.id === id)?.address || "a pool";
    const first = blocked
      .slice(0, 3)
      .map((b) => `${nameOf(b.location_id)} on ${b.scheduled_date}`)
      .join("; ");
    toast({
      title: `${blocked.length} visit${blocked.length === 1 ? "" : "s"} not scheduled`,
      description:
        `${first}${blocked.length > 3 ? `; and ${blocked.length - 3} more` : ""}` +
        ` — ${blocked[0].reason}.`,
    });
  };

  const applyRouteChanges = async (
    techId: string,
    stops: Array<{ location_id: string; route_order: number; agent_id: string; visit_frequency: string; end_date: string | null }>,
  ) => {
    if (!selectedDay || !viewDate) throw new Error("Missing day or date");
    if (techId === UNASSIGNED_TECH) {
      throw new Error("Assign a technician to this day before editing its stops.");
    }
    // Serialize: two overlapping applies for the same tech/day race each other
    // and can resurrect a stop that the first call just closed.
    const run = applyChainRef.current.then(async () => {
    const boundaryDate = format(addDays(new Date(viewDate + "T12:00:00"), -7), "yyyy-MM-dd");
    // A stop row can inherit the end_date of an assignment that a previous edit
    // already closed (closing stamps end_date = that edit's boundary). Re-sending
    // that stale date caps the brand-new assignment on its very first service
    // date, so the pool silently stops repeating. Only forward end dates that are
    // still in the future relative to the week being planned.
    const safeStops = stops.map((s) => ({
      ...s,
      end_date: s.end_date && s.end_date > viewDate ? s.end_date : null,
    }));
    const { data, error } = await supabase.functions.invoke("apply-route-changes", {
      body: {
        tech_id: techId,
        day_of_week: parseInt(selectedDay),
        boundary_date: boundaryDate,
        stops: safeStops,
        default_stop_after: "never",
      },
    });
    if (error) throw error;
    reportBlocked(data);
    return data;
    });
    // Keep the chain alive even if this call rejects.
    applyChainRef.current = run.then(() => undefined, () => undefined);
    return run;
  };

  // ---- Audit logging for schedule/route changes ----
  const techNameOf = (id: string) => techs.find((t) => t.user_id === id)?.full_name || "Unassigned";
  const logRoute = (
    action: string,
    label: string,
    metadata: Record<string, unknown> = {},
    entityId?: string,
  ) =>
    logActivity({
      action,
      entityType: "route_assignment",
      entityId,
      entityLabel: label,
      metadata: {
        tech: techNameOf(selectedTechId),
        tech_id: selectedTechId,
        day: selectedDay ? getDayName(parseInt(selectedDay)) : null,
        week: weekView === "next" ? "next week" : "this week",
        date: viewDate || null,
        ...metadata,
      },
    });

  // The TARGET tech's existing next-week route, read so a reassignment can be
  // appended to it. Every caller then hands the result straight to
  // apply-route-changes, which treats the array as the tech's WHOLE day — so a
  // read that failed quietly and returned [] did not lose the incoming stop,
  // it erased everything the target tech already had. It throws now; both
  // callers already sit inside a try/catch that toasts and rolls back.
  const fetchNextWeekStops = async (techId: string, dayNum: number, date: string) => {
    const data = await fetchWeekVisitRows(techId, date);
    return (data as any[]).map((row) => ({
      ...(row.locations || { name: "Unnamed Pool", address: "", lat: null, lng: null, customers: null } as LocationOption),
      id: row.property_id,
      visitId: row.id,
      assignmentId: row.route_assignment_id,
      assigned_agent_id: techId,
      day_of_week: dayNum,
      // The frequency comes from the LOCATION, which resolves it from the
      // service agreement or the route assignment. This read row.visit_type — a
      // recurring/one_off/callback value — as if it were a frequency, and fell
      // back to "weekly_maintenance", which is not a visit_frequency member
      // either. Both halves fed apply-route-changes and broke next-week edits.
      visit_frequency: row.locations?.visit_frequency || "weekly",
      end_date: row.route_assignments?.end_date ?? null,
    }));
  };

  const handleRemoveFromRoute = async (stopKeyValue: string) => {
    if (weekView === "next") {
      const removed = displayStops.find((l) => stopKey(l) === stopKeyValue);
      const desired = displayStops
        .filter((l) => stopKey(l) !== stopKeyValue)
        .map((l, i) => toDesiredStop(l, i + 1));
      patchDisplayStops((prev) => prev.filter((l) => stopKey(l) !== stopKeyValue));
      toast({ title: "Removed from next week's route" });
      try {
        await applyRouteChanges(selectedTechId, desired);
        logRoute("removed stop from route", removed?.name || "Stop", { location_id: removed?.id }, removed?.assignmentId);
      } catch (err: any) {
        toast({ title: "Error", description: err?.message || String(err), variant: "destructive" });
        if (removed) patchDisplayStops((prev) => [...prev, removed]);
        rollback();
      }
      return;
    }
    const assignmentId = displayStops.find((l) => stopKey(l) === stopKeyValue)?.assignmentId || stopKeyValue;

    const removed = displayStops.find((l) => l.assignmentId === assignmentId);
    // The row leaves the list immediately, but nothing is CLAIMED until the
    // write answers. The success toast used to fire before the await, so a
    // rejected close still read as "Removed from route" while the pool stayed
    // live on the board and could not be cleanly added back.
    patchDisplayStops((prev) => prev.filter((l) => l.assignmentId !== assignmentId));
    const restore = () => {
      if (removed) patchDisplayStops((prev) => [...prev, removed]);
      rollback();
    };

    if (selectedTechId && selectedTechId !== UNASSIGNED_TECH) {
      // The same RPC "Remove All" uses, for one stop. It closes the assignment
      // and deletes its future visits in one transaction and dates the close
      // with the database's own clock, so neither half can land without the
      // other and the date constraint cannot reject it.
      const { data, error } = await supabase.rpc("clear_route_stops", {
        _agent: selectedTechId,
        _day: Number(selectedDay),
        _ids: [assignmentId],
      });
      if (error) {
        toast({ title: "Error", description: error.message, variant: "destructive" });
        restore();
        return;
      }
      if (Number(data ?? 0) === 0) {
        toast({ title: "Nothing to remove", description: "That stop is no longer on this route.", variant: "destructive" });
        restore();
        return;
      }
      toast({ title: "Removed from route" });
      logRoute("removed stop from route", removed?.name || "Stop", { location_id: removed?.id }, assignmentId);
      return;
    }

    // The unassigned pile has no technician for clear_route_stops to match on,
    // so it still takes two requests.
    const failure = await closeAssignment(assignmentId);
    if (failure) {
      toast({ title: "Error", description: failure, variant: "destructive" });
      restore();
      return;
    }
    // Already-materialized future visits must go too, otherwise the tech app
    // keeps showing a "removed" stop for weeks.
    const { error: visitError } = await supabase
      .from("visits")
      .delete()
      .eq("route_assignment_id", assignmentId)
      .eq("status", "scheduled")
      .gte("scheduled_date", format(new Date(), "yyyy-MM-dd"));
    if (visitError) {
      toast({ title: "Removed from the route, but the tech's scheduled visits remain", description: visitError.message, variant: "destructive" });
      rollback();
    } else {
      toast({ title: "Removed from route" });
    }
    logRoute("removed stop from route", removed?.name || "Stop", { location_id: removed?.id }, assignmentId);
  };

  const handleReassign = async (stopKeyValue: string, newTechId: string) => {
    if (weekView === "next") {
      if (newTechId === selectedTechId) return;
      const techName = techs.find((t) => t.user_id === newTechId)?.full_name || "tech";
      const moved = displayStops.find((l) => stopKey(l) === stopKeyValue);
      if (!moved) return;
      const oldDesired = displayStops
        .filter((l) => stopKey(l) !== stopKeyValue)
        .map((l, i) => toDesiredStop(l, i + 1));
      patchDisplayStops((prev) => prev.filter((l) => stopKey(l) !== stopKeyValue));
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
          // Close the stop on the current tech FIRST so the new assignment does
          // not collide with the still-open one (one open assignment per pool/day).
          await applyRouteChanges(selectedTechId, oldDesired);
          await applyRouteChanges(newTechId, newDesired);
        }
        logRoute("reassigned stop", `${moved.name || "Stop"} → ${techName}`, { to_tech: techName, to_tech_id: newTechId, location_id: moved.id }, moved.assignmentId);
      } catch (err: any) {
        toast({ title: "Error", description: err?.message || String(err), variant: "destructive" });
        rollback();
      }
      return;
    }

    const techName = techs.find((t) => t.user_id === newTechId)?.full_name || "tech";
    const assignmentId = displayStops.find((l) => stopKey(l) === stopKeyValue)?.assignmentId || stopKeyValue;
    patchDisplayStops((prev) => prev.filter((l) => stopKey(l) !== stopKeyValue));
    toast({ title: `Reassigned to ${techName}` });
    const { error } = await supabase.rpc("reassign_route_stops", {
      _agent: selectedTechId,
      _day: Number(selectedDay),
      _ids: [assignmentId],
      _new_agent: newTechId,
    });
    if (error) {
      toast({ title: "Error", description: error.message, variant: "destructive" });
      rollback();
    } else {
      logRoute("reassigned stop", `Stop → ${techName}`, { to_tech: techName, to_tech_id: newTechId }, assignmentId);
    }
  };

  const handleRemoveAll = async () => {
    if (weekView === "next") {
      const snapshot = displayStops;
      patchDisplayStops(() => []);
      toast({ title: `Removed ${snapshot.length} stops from next week's route` });
      try {
        await applyRouteChanges(selectedTechId, []);
        logRoute("cleared route", `${snapshot.length} stops removed`, { count: snapshot.length });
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
    // One atomic call: deactivating rows and deleting future visits must not
    // half-apply, or the tech app keeps showing removed stops.
    const { error } = await supabase.rpc("clear_route_stops", {
      _agent: selectedTechId,
      _day: Number(selectedDay),
      _ids: assignmentIds,
    });
    if (error) {
      toast({ title: "Error", description: error.message, variant: "destructive" });
      patchDisplayStops(() => snapshot);
      rollback();
    } else {
      logRoute("cleared route", `${assignmentIds.length} stops removed`, { count: assignmentIds.length });
    }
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
        logRoute("reassigned route", `${snapshot.length} stops → ${techName}`, {
          count: snapshot.length, to_tech: techName, to_tech_id: targetTechId,
        });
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
    // Atomic: move assignments and their future visits in one transaction and
    // renumber them at the end of the target tech's day.
    const { error } = await supabase.rpc("reassign_route_stops", {
      _agent: selectedTechId,
      _day: Number(selectedDay),
      _ids: assignmentIds,
      _new_agent: targetTechId,
    });
    setAssigningAll(false);
    if (error) {
      toast({ title: "Error", description: error.message, variant: "destructive" });
      patchDisplayStops(() => snapshot);
      rollback();
    } else {
      logRoute("reassigned route", `${assignmentIds.length} stops → ${techName}`, {
        count: assignmentIds.length, to_tech: techName, to_tech_id: targetTechId,
      });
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
    const oldIndex = displayStops.findIndex((l) => stopKey(l) === active.id);
    const newIndex = displayStops.findIndex((l) => stopKey(l) === over.id);
    if (oldIndex < 0 || newIndex < 0) return;
    const snapshot = displayStops;
    const reordered = arrayMove(displayStops, oldIndex, newIndex);
    patchDisplayStops(() => reordered);

    if (weekView === "next") {
      const desired = reordered.map((l, i) => toDesiredStop(l, i + 1));
      try {
        await applyRouteChanges(selectedTechId, desired);
        logRoute("reordered route", `${reordered.length} stops reordered`, {
          count: reordered.length, moved: reordered[newIndex]?.name,
          from_position: oldIndex + 1, to_position: newIndex + 1,
        });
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
    // One atomic call: renumbering row-by-row let the completed-stop trigger
    // fire mid-drag and rebuild ranks from a half-applied order.
    const { error: reorderError } = await supabase.rpc("reorder_route_stops", {
      _agent: selectedTechId,
      _day: Number(selectedDay),
      _ids: updates.map((u) => u.id),
    });
    if (reorderError) {
      toast({ title: "Couldn't save new order", variant: "destructive" });
      patchDisplayStops(() => snapshot);
      rollback();
    } else {
      logRoute("reordered route", `${reordered.length} stops reordered`, {
        count: reordered.length, moved: reordered[newIndex]?.name,
        from_position: oldIndex + 1, to_position: newIndex + 1,
      });
    }
  };

  // Keep already-generated future visits in sync with the assignment order so
  // the route map, dashboard and tech app show the same numbering.
  const syncVisitOrder = async (updates: { id: string; route_order: number }[]) => {
    const today = format(new Date(), "yyyy-MM-dd");
    const results = await Promise.all(
      updates.map((u) =>
        supabase
          .from("visits")
          .update({ route_order: u.route_order })
          .eq("route_assignment_id", u.id)
          .eq("status", "scheduled")
          .gte("scheduled_date", today),
      ),
    );
    if (results.some((r) => r.error)) {
      toast({ title: "Order saved, but some stops kept their old number", variant: "destructive" });
      rollback();
    }
  };

  // Nearest-neighbor optimizer over the current tech route. Stops without
  // lat/lng are held at the end in their current order. Reuses the
  // haversineDistance helper (same math as RouteDashboard).
  const handleOptimizeRoute = async () => {
    if (displayStops.length < 2) return;
    // Stops the tech already finished (or started) keep their position and
    // number — re-ranking them would rewrite history on the route sheet.
    let lockedIds = new Set<string>();
    if (viewDate && selectedTechId) {
      // This read is the ONLY thing holding finished stops in place. Swallowing
      // its error produced an empty lock set, which reads as "nothing is done
      // yet" and lets the optimizer renumber stops the tech already serviced.
      // Refuse to optimize rather than optimize on an unknown.
      const { data: doneVisits, error: doneErr } = await supabase
        .from("visits")
        .select("property_id, status")
        .eq("agent_id", selectedTechId)
        .eq("scheduled_date", viewDate)
        .in("status", ["completed", "in_progress", "skipped"]);
      if (doneErr) {
        toast({
          title: "Couldn't optimize",
          description: `Couldn't check which stops are already done: ${doneErr.message}`,
          variant: "destructive",
        });
        return;
      }
      lockedIds = new Set((doneVisits || []).map((v) => v.property_id).filter(Boolean));
    }
    const locked = displayStops.filter((l) => lockedIds.has(l.id) && l.assignmentId);
    const movable = displayStops.filter((l) => !lockedIds.has(l.id));
    const withCoords = movable.filter((l) => l.lat != null && l.lng != null && l.assignmentId);
    const withoutCoords = movable.filter((l) => !(l.lat != null && l.lng != null) && l.assignmentId);
    if (withCoords.length < 2) {
      toast({ title: "Not enough stops have coordinates to optimize.", variant: "destructive" });
      return;
    }
    setOptimizing(true);
    // Seed: continue from the last completed stop when there is one, so the
    // optimized tail picks up where the tech actually is.
    const remaining = [...withCoords];
    const anchor = [...locked].reverse().find((l) => l.lat != null && l.lng != null);
    let seedIdx = 0;
    if (anchor) {
      let best = Infinity;
      remaining.forEach((r, i) => {
        const d = haversineDistance(anchor.lat!, anchor.lng!, r.lat!, r.lng!);
        if (d < best) { best = d; seedIdx = i; }
      });
    }
    const ordered: typeof withCoords = [remaining.splice(seedIdx, 1)[0]];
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
    const finalOrder = [...locked, ...ordered, ...withoutCoords];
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
      await syncVisitOrder(updates);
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

    // parseInt("0") is 0 (falsy), so a plain || fallback silently turned Sunday
    // assignments into today's weekday. NaN-check instead.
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
      setSelectedLocationId("");
      setLoading(false);
      toast({ title: "Added to next week's route", description: "Scheduling visits in the background…" });
      try {
        await applyRouteChanges(selectedTechId, desired);
        logRoute("added stop to route", addedLoc.name || "Stop", {
          location_id: selectedLocationId, frequency, start_date: startDate, end_date: endDate,
        }, selectedLocationId);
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

    // Free the UI immediately; backfill 52 weeks of visits in the background.
    setSelectedLocationId("");
    setLoading(false);
    toast({ title: "Route assignment added", description: "Scheduling visits in the background…" });
    logRoute("added stop to route", addedLoc?.name || "Stop", {
      location_id: selectedLocationId, frequency, start_date: startDate, end_date: endDate,
    }, routeAssignmentId || undefined);

    void (async () => {
      const intervalDays = visitFrequencyIntervalDays(frequency);
      const capDate = endDate ? new Date(endDate + "T12:00:00").getTime() : null;
      const inserts = [] as Array<{
        property_id: string; agent_id: string; scheduled_date: string; visit_type: string; route_order: number; route_assignment_id: string | null;
      }>;
      const start = new Date(startDate + "T12:00:00");
      for (let w = 0; w < 52; w++) {
        // Step by the frequency's interval so bi-weekly / tri-weekly are respected.
        const d = addDays(start, w * intervalDays);
        if (capDate !== null && d.getTime() > capDate) break;
        inserts.push({
          property_id: selectedLocationId,
          agent_id: selectedTechId,
          scheduled_date: format(d, "yyyy-MM-dd"),
          // "recurring" — visit_type is (recurring | one_off | callback); it
          // says WHAT KIND of visit this is, not how often. The frequency was
          // written here, so every backfill came back 22P02 "invalid input
          // value for enum visit_type" and the stop was created with NO visits.
          // `as any` is what let a frequency masquerade as a type. A route stop
          // is by definition recurring; the cadence lives on
          // route_assignments.visit_frequency and drives intervalDays above.
          visit_type: "recurring",
          route_order: routeOrder,
          route_assignment_id: routeAssignmentId,
        });
      }
      // Run batches in parallel — much faster than sequential 50/req loop
      const batches: typeof inserts[] = [];
      for (let i = 0; i < inserts.length; i += 50) batches.push(inserts.slice(i, i + 50));
      const results = await Promise.allSettled(
        batches.map((b) => supabase.from("visits").upsert(b as any, {
        // No onConflict target, deliberately.
        //
        // This named "route_assignment_id,scheduled_date", which matches no
        // index: the real one is visits_assignment_date_uk on
        // (company_id, route_assignment_id, scheduled_date) WHERE
        // route_assignment_id IS NOT NULL -- three columns and PARTIAL. Postgres
        // cannot infer a partial index from a bare column list, so every one of
        // these inserts came back 42P10 "there is no unique or exclusion
        // constraint matching the ON CONFLICT specification" and wrote nothing.
        //
        // Dropping the target makes PostgREST emit an untargeted
        // ON CONFLICT DO NOTHING, which is what is actually wanted here: there
        // are now TWO keys a route visit can collide on -- that one, and
        // visits_one_live_per_property_date (company_id, property_id,
        // scheduled_date) -- and an untargeted clause absorbs either.
        ignoreDuplicates: true,
      })),
      );
      const failed = results.some((r) => r.status === "rejected" || (r.status === "fulfilled" && r.value.error));
      if (failed) {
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
  // Estimated arrival times + drive distances (8am start, 25 min per pool).
  const routeEstimate = useMemo(
    () => estimateRoute(displayStops.map((l) => ({ lat: l.lat, lng: l.lng }))),
    [displayStops]
  );

  const fullAddress = (l: LocationOption) =>
    [l.address, l.city, [l.state, l.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");

  // Map data: feed BuilderMap the FULL address so its geocoder fallback gets the right pin.
  const mapLocations = useMemo<BuilderMapLocation[]>(
    () => displayStops.map((l) => ({
      id: l.id,
      stopKey: stopKey(l),
      lat: l.lat,
      lng: l.lng,
      name: l.name,
      customerName: l.customers?.name ?? null,
      address: fullAddress(l),
    })),
    [displayStops],
  );

  const routeFrameKey = `${selectedTechId}:${selectedDay}:${weekView}`;
  const handleOpenLocation = useCallback((locationId: string) => {
    navigate(`/location/${locationId}`);
  }, [navigate]);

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
          supabase.from("properties").update({ latitude: r.lat, longitude: r.lng }).eq("id", r.id),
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
    unassigned: locations.filter((l) => !l.assigned_agent_id).length,
    unassigned_monthly: locations.filter((l) => !l.assigned_agent_id && !!l.monthly_service_client).length,
    assigned: locations.filter((l) => !!l.assigned_agent_id).length,
  }), [locations]);

  // Memoize combobox list so each keystroke doesn't re-run filter() over 1000s of rows
  const comboboxLocations = useMemo(
    () => locations
      .filter((l) =>
        locFilter === "unassigned"
          ? !l.assigned_agent_id
          : locFilter === "unassigned_monthly"
            ? !l.assigned_agent_id && !!l.monthly_service_client
            : !!l.assigned_agent_id,
      )
      .map((l) => ({ ...l, last_service_date: lastServiceDates[l.id] || null })),
    [locations, locFilter, lastServiceDates],
  );


  return (
    <div className="p-4 w-full md:h-[calc(100vh-1rem)] md:flex md:flex-col md:overflow-hidden">
      {/* Header: same card as Schedule and the Lead Pipeline */}
      <div className="rounded-2xl glass-panel overflow-hidden mb-4 shrink-0">
      <div className="bg-card px-4 py-5 flex items-center justify-between gap-3 flex-wrap">
        <div className="min-w-0">
          <h1 className="font-display text-2xl font-bold text-heading tracking-normal truncate">Route Builder</h1>
          <p className="text-sm text-muted-foreground mt-0.5">Manage technician route assignments</p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {canEditRoute && (
            <SyncIssuesButton onClick={() => setSyncOpen(true)} />
          )}
          {canEditRoute && (
            <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setMoveDayOpen(true)}>
              <ArrowRightLeft className="h-3.5 w-3.5" />
              Move Day
            </Button>
          )}
          {canEditRoute && (
            <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setDayCrewOpen(true)}>
              <CalendarDays className="h-3.5 w-3.5" />
              Day Crews
            </Button>
          )}
          {isAdmin && (
            <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setRebuildOpen(true)}>
              <Wand2 className="h-3.5 w-3.5" />
              Rebuild Route
            </Button>
          )}
          {displayStops.length > 1 && canEditRoute && (
            <Button
              size="sm"
              className="gap-1.5 font-semibold"
              disabled={optimizing}
              onClick={handleOptimizeRoute}
            >
              {optimizing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Zap className="h-3.5 w-3.5" />}
              {optimizing ? "Optimizing…" : "Optimize Route"}
            </Button>
          )}
        </div>
      </div>
      </div>

      {canEditRoute && (
        <MoveRouteDayDialog
          open={moveDayOpen}
          onOpenChange={setMoveDayOpen}
          techs={techs}
          defaultTechId={selectedTechId}
          defaultDay={selectedDay}
          onMoved={() => queryClient.invalidateQueries({ queryKey: ["route-builder"] })}
        />
      )}

      {canEditRoute && (
        <DayCrewDialog
          open={dayCrewOpen}
          onOpenChange={setDayCrewOpen}
          techs={techs}
          onChanged={() => queryClient.invalidateQueries({ queryKey: ["route-builder"] })}
        />
      )}

      {canEditRoute && (
        <RouteSyncIssuesPanel
          open={syncOpen}
          onOpenChange={setSyncOpen}
          onFixed={() => queryClient.invalidateQueries({ queryKey: ["route-builder"] })}
        />
      )}

      {isAdmin && (
        <RouteRebuildWizard
          open={rebuildOpen}
          onOpenChange={setRebuildOpen}
          techs={techs}
          defaultTechId={selectedTechId}
          defaultDay={selectedDay}
          onRebuilt={() => queryClient.invalidateQueries({ queryKey: ["route-builder"] })}
        />
      )}

      <div className="grid grid-cols-1 md:grid-cols-[minmax(340px,26rem)_1fr] gap-4 md:flex-1 md:min-h-0">
        {/* Left Panel: Route List — on mobile, show below assignment form */}
        <div className="rounded-xl border border-border bg-card overflow-hidden shadow-sm order-2 md:order-1 md:h-full md:flex md:flex-col md:min-h-0">
          {/* Tech + Day selectors with dark blue header */}
          <div className="bg-card border-b border-border px-4 py-4 space-y-3">
            <div className="flex items-center gap-3">
              <Select value={selectedTechId} onValueChange={setSelectedTechId}>
                <SelectTrigger className="flex-1 h-10">
                  <SelectValue placeholder="Choose Tech" />
                </SelectTrigger>
                <SelectContent>
                  {techs.map((t) => (
                    <SelectItem key={t.user_id} value={t.user_id}>{t.full_name}</SelectItem>
                  ))}
                  <SelectItem value={UNASSIGNED_TECH}>Unassigned stops</SelectItem>
                </SelectContent>
              </Select>
              <Select value={selectedDay} onValueChange={setSelectedDay}>
                <SelectTrigger className="flex-1 h-10">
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
                className={`flex-1 text-xs font-semibold px-2.5 py-1.5 rounded-md border transition-colors ${weekView === "this" ? "bg-primary text-primary-foreground border-primary" : "bg-muted text-foreground border-border hover:bg-accent"}`}
              >
                This week
              </button>
              <button
                type="button"
                onClick={() => setWeekView("next")}
                className={`flex-1 text-xs font-semibold px-2.5 py-1.5 rounded-md border transition-colors ${weekView === "next" ? "bg-primary text-primary-foreground border-primary" : "bg-muted text-foreground border-border hover:bg-accent"}`}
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
                  <Button size="sm" className="h-8 text-xs" disabled={!assignAllTechId} onClick={() => setShowAssignAllConfirm(true)}>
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
          {displayStops.length > 0 && (
            <div className="flex items-center justify-between px-3 py-2 border-b border-border bg-muted/40 text-xs font-semibold text-muted-foreground">
              <span>{displayStops.length} pools</span>
              <span title={`Assumes ${SERVICE_MINUTES} min per pool, 8:00 am start, 30 mph average drive`}>
                {routeEstimate.totalDuration}
              </span>
              <span>{routeEstimate.totalMiles.toFixed(1)} mi</span>
            </div>
          )}
          <div className="max-h-[500px] md:max-h-none md:flex-1 md:min-h-0 overflow-y-auto divide-y divide-border">
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              modifiers={[restrictToVerticalAxis, restrictToParentElement]}
              onDragEnd={handleReorderEnd}
            >
              <SortableContext
                items={displayStops.map((l) => stopKey(l))}
                strategy={verticalListSortingStrategy}
              >
                {displayStops.map((loc, i) => (
                  <SortableStopRow
                    key={stopKey(loc)}
                    id={stopKey(loc)}
                    loc={loc}
                    index={i}
                    estimate={routeEstimate.stops[i]}
                    canEdit={canEditRoute}
                    techs={techs}
                    selectedTechId={selectedTechId}
                    onReassign={handleReassign}
                    onRemove={handleRemoveFromRoute}
                    onOpenLocation={handleOpenLocation}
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
        <div className="space-y-4 order-1 md:order-2 md:h-full md:flex md:flex-col md:min-h-0 md:overflow-y-auto">
          {/* Customer / Location */}
          <div className={`rounded-xl border border-border bg-card p-5 shadow-sm space-y-4 md:shrink-0 ${canEditRoute ? "" : "hidden"}`}>
            <h3 className="text-sm font-bold text-foreground tracking-tight">Add Route Assignment</h3>
            <div>
              <div className="flex items-center gap-2 mb-1.5">
                <Label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Customer / Location</Label>
                <Select value={locFilter} onValueChange={(v) => { setLocFilter(v as any); setSelectedLocationId(""); }}>
                  <SelectTrigger className="h-6 w-[170px] text-[10px] px-2 py-0 border-dashed">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="unassigned">Unassigned</SelectItem>
                    <SelectItem value="unassigned_monthly">Unassigned — Monthly Active</SelectItem>
                    <SelectItem value="assigned">Assigned</SelectItem>
                  </SelectContent>
                </Select>
                <span className="inline-flex items-center justify-center min-w-[1.25rem] h-5 px-1.5 rounded-full bg-primary/10 text-[10px] font-bold text-primary">
                  {locationFilterCounts[locFilter]}
                </span>
              </div>

              {/* A failed read used to be indistinguishable from a tenant with
                  no pools: an empty combobox, a zero badge, no way back. Say so
                  and offer the retry. */}
              {locationsError && (
                <div className="mb-1.5 flex items-start justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-2">
                  <p className="text-xs text-destructive">
                    Couldn't load the location list. The count and the dropdown below are incomplete.
                    {" "}{(locationsError as any)?.message || String(locationsError)}
                  </p>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-6 shrink-0 px-2 text-[10px]"
                    disabled={locationsFetching}
                    onClick={() => refetchLocations()}
                  >
                    {locationsFetching ? <Loader2 className="h-3 w-3 animate-spin" /> : "Retry"}
                  </Button>
                </div>
              )}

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
                                <p className="truncate text-sm">
                                  {l.customers?.name ? <span className="font-medium">{l.customers.name}</span> : null}
                                  {l.customers?.name ? " — " : ""}{l.name}
                                </p>
                                <p className="text-xs text-muted-foreground truncate">
                                  {[l.address, l.city, [l.state, l.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ")}
                                  {l.created_at && ` • Created ${fmtDate(l.created_at)}`}
                                  {l.last_service_date ? ` • Last service ${fmtDate(l.last_service_date)}` : " • Last service: Never"}
                                </p>
                              </div>
                            </CommandItem>
                          ))}
                      </CommandGroup>
                    </CommandList>
                  </Command>
                </PopoverContent>
              </Popover>
            </div>

            {/* Current assignments for the picked property */}
            {selectedLocationId && (
              <div className="rounded-lg border border-border bg-muted/30 p-3">
                <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">
                  Currently Assigned
                </p>
                {locAssignments.length === 0 ? (
                  <p className="text-xs text-muted-foreground">Not assigned to any route yet.</p>
                ) : (
                  <ul className="space-y-1.5">
                    {locAssignments.map((a) => (
                      <li key={a.id} className="flex items-center justify-between gap-2 rounded-md bg-card border border-border px-2.5 py-1.5">
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-foreground truncate">
                            {DAYS.find((d) => d.value === String(a.day_of_week))?.label ?? "—"} — {a.tech_name}
                          </p>
                          <p className="text-[11px] text-muted-foreground">Weekly</p>
                        </div>
                        {canEditRoute && (
                          <button
                            type="button"
                            aria-label={`Remove ${a.tech_name} assignment`}
                            onClick={() => removeLocationAssignment(a.id)}
                            className="shrink-0 rounded-md p-1 text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors"
                          >
                            <X className="h-4 w-4" />
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {/* Start On / Stop After */}
            <div className="grid grid-cols-2 gap-3">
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
                <Select value={stopAfter} onValueChange={(v) => setStopAfter(v)}>
                  <SelectTrigger><SelectValue placeholder="No End" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="never">No End</SelectItem>
                    {stopAfterOptions.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <Button className="w-full h-11 text-sm" onClick={handleAddAssignment} disabled={loading || !selectedTechId || !selectedLocationId}>
              <Plus className="mr-1.5 h-4 w-4" /> {loading ? "Adding..." : "Add Route Assignment"}
            </Button>
          </div>

          {/* Map — visible on md+ inside right panel */}
          <div className="hidden md:block rounded-xl border border-border overflow-hidden shadow-sm md:flex-1 md:min-h-[320px]">
            {mapKey ? (
              <BuilderMap
                apiKey={mapKey}
                locations={mapLocations}
                center={mapCenter}
                routeFrameKey={routeFrameKey}
                onOpenLocation={handleOpenLocation}
              />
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
            <BuilderMap
              apiKey={mapKey}
              locations={mapLocations}
              center={mapCenter}
              routeFrameKey={routeFrameKey}
              onOpenLocation={handleOpenLocation}
            />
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

function SortableStopRow({ id, loc, index, estimate, canEdit, techs, selectedTechId, onReassign, onRemove, onOpenLocation }: {
  id: string;
  loc: LocationOption;
  index: number;
  estimate?: StopEstimate;
  canEdit: boolean;
  techs: TechProfile[];
  selectedTechId: string;
  onReassign: (stopKey: string, newTechId: string) => void;
  onRemove: (stopKey: string) => void;
  onOpenLocation: (locationId: string) => void;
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
      {canEdit && (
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
      {/* Number badge — muted neutral */}
      <div className="flex items-center justify-center w-14 shrink-0 self-stretch bg-muted">
        <span className="text-lg font-extrabold text-muted-foreground">{index + 1}</span>
      </div>
      {/* Content */}
      <div className="flex-1 min-w-0 px-3 py-3">
        <button
          type="button"
          onClick={() => onOpenLocation(loc.id)}
          className="text-sm font-semibold text-primary hover:underline text-left truncate block"
        >
          {loc.customers?.name ? `${loc.customers.name}` : loc.name}
        </button>
        <p className="text-xs text-muted-foreground truncate mt-0.5">
          {[loc.address, loc.city, [loc.state, loc.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ")}
        </p>
        {estimate && (
          <p className="text-[11px] text-muted-foreground mt-1 flex items-center gap-3">
            <span>est {estimate.arrival}</span>
            {estimate.driveMiles != null && <span>&gt; {estimate.driveMiles.toFixed(1)} mi</span>}
          </p>
        )}
      </div>
      {/* Actions — always visible on touch, hover-reveal on desktop */}
      <div className="flex items-center gap-1 pr-3 shrink-0 opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-opacity">
        {canEdit && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="icon" variant="ghost" className="h-11 w-11 md:h-7 md:w-7" title="Reassign">
              <UserCheck className="h-3.5 w-3.5 text-accent" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {techs.filter((t) => t.user_id !== selectedTechId).map((t) => (
              <DropdownMenuItem key={t.user_id} onClick={() => onReassign(id, t.user_id)}>
                {t.full_name}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        )}
        {canEdit && (
          <Button size="icon" variant="ghost" className="h-11 w-11 md:h-7 md:w-7 text-destructive hover:text-destructive" title="Remove" onClick={() => onRemove(id)}>
            <X className="h-3.5 w-3.5" />
          </Button>
        )}
      </div>
    </div>
  );
}

interface BuilderMapLocation {
  id: string;
  stopKey: string;
  lat: number | null;
  lng: number | null;
  name: string;
  customerName: string | null;
  address: string;
}

function builderPinIcon(label: string, selected = false) {
  // Branded navy pin so route stops stand out on the basemap.
  const color = selected ? "#2563eb" : "#0B2545";
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='30' height='40' viewBox='0 0 30 40'>
    <path d='M15 0C6.7 0 0 6.7 0 15c0 11 15 25 15 25s15-14 15-25C30 6.7 23.3 0 15 0z' fill='${color}' stroke='white' stroke-width='1.5'/>
    <circle cx='15' cy='15' r='9' fill='white'/>
    <text x='15' y='19' text-anchor='middle' font-family='Arial,sans-serif' font-size='12' font-weight='700' fill='${color}'>${label}</text>
  </svg>`;
  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
}

function BuilderMap({
  apiKey,
  locations,
  center,
  routeFrameKey,
  onOpenLocation,
}: {
  apiKey: string;
  locations: BuilderMapLocation[];
  center: { lat: number; lng: number };
  routeFrameKey: string;
  onOpenLocation: (locationId: string) => void;
}) {
  const { isLoaded } = useJsApiLoader({ googleMapsApiKey: apiKey, id: "google-maps-script" });
  const [geocoded, setGeocoded] = useState<Record<string, { lat: number; lng: number }>>({});
  const [map, setMap] = useState<google.maps.Map | null>(null);
  const [selectedPinKey, setSelectedPinKey] = useState<string | null>(null);
  const initialCenterRef = useRef(center);
  const framedSignatureRef = useRef<string | null>(null);
  const mapOptions = useMemo<google.maps.MapOptions>(
    () => ({ center: initialCenterRef.current, zoom: 11 }),
    [],
  );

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
      .map((l, idx) => {
        const lat = l.lat ?? geocoded[l.id]?.lat ?? null;
        const lng = l.lng ?? geocoded[l.id]?.lng ?? null;
        return lat != null && lng != null
          ? {
              id: l.id,
              stopKey: l.stopKey,
              stopNumber: idx + 1,
              name: l.name,
              customerName: l.customerName,
              address: l.address,
              lat,
              lng,
            }
          : null;
      })
      .filter((x): x is {
        id: string;
        stopKey: string;
        stopNumber: number;
        name: string;
        customerName: string | null;
        address: string;
        lat: number;
        lng: number;
      } => !!x),
    [locations, geocoded],
  );

  // Order-insensitive signature of the stops on screen: reordering via drag-and-drop
  // keeps this signature identical so user zoom/pan is preserved, while switching
  // tech/day/week or adding/removing stops reframes the viewport cleanly.
  const frameSignature = useMemo(() => {
    const sortedStopIds = resolved.map((p) => p.stopKey).sort().join(",");
    return `${routeFrameKey}::${sortedStopIds}`;
  }, [routeFrameKey, resolved]);

  const fitRouteBounds = useCallback(() => {
    if (!map || !resolved.length) return;
    if (resolved.length === 1) {
      map.panTo({ lat: resolved[0].lat, lng: resolved[0].lng });
      map.setZoom(14);
      return;
    }
    const bounds = new google.maps.LatLngBounds();
    resolved.forEach((p) => bounds.extend({ lat: p.lat, lng: p.lng }));
    map.fitBounds(bounds, 60);
  }, [map, resolved]);

  useEffect(() => {
    if (!map || !resolved.length) return;
    if (framedSignatureRef.current === frameSignature) return;
    framedSignatureRef.current = frameSignature;
    fitRouteBounds();
  }, [map, frameSignature, resolved.length, fitRouteBounds]);

  useEffect(() => {
    setSelectedPinKey(null);
  }, [routeFrameKey]);

  const activePin = useMemo(
    () => (selectedPinKey ? resolved.find((p) => p.stopKey === selectedPinKey) ?? null : null),
    [selectedPinKey, resolved],
  );

  if (!isLoaded) return <div className="flex items-center justify-center h-full text-muted-foreground"><Loader2 className="h-6 w-6 animate-spin" /></div>;

  return (
    <div className="relative h-full w-full">
      {resolved.length > 0 && (
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={fitRouteBounds}
          className="absolute top-2.5 right-14 z-10 h-8 px-2.5 text-xs shadow-md bg-card/95 hover:bg-card"
          title="Recenter map to fit all stops"
        >
          <LocateFixed className="mr-1.5 h-3.5 w-3.5" /> Recenter Map
        </Button>
      )}
      <GoogleMap
        mapContainerStyle={{ width: "100%", height: "100%" }}
        options={mapOptions}
        onLoad={(m) => {
          framedSignatureRef.current = null;
          setMap(m);
        }}
        onUnmount={() => {
          framedSignatureRef.current = null;
          setMap(null);
        }}
        onClick={() => setSelectedPinKey(null)}
      >
        {resolved.length > 1 && (
          <PolylineF
            key={resolved.map((p) => p.stopKey).join("|")}
            path={resolved.map((p) => ({ lat: p.lat, lng: p.lng }))}
            options={{ strokeColor: "#0B2545", strokeOpacity: 0.85, strokeWeight: 3, geodesic: true }}
          />
        )}
        {resolved.map((p) => (
          <MarkerF
            key={p.stopKey}
            position={{ lat: p.lat, lng: p.lng }}
            title={`#${p.stopNumber} ${p.customerName || p.name}`}
            zIndex={selectedPinKey === p.stopKey ? 200 : p.stopNumber}
            icon={{ url: builderPinIcon(String(p.stopNumber), selectedPinKey === p.stopKey) }}
            onClick={() => setSelectedPinKey(p.stopKey)}
          />
        ))}
        {activePin && (
          <InfoWindowF
            position={{ lat: activePin.lat, lng: activePin.lng }}
            onCloseClick={() => setSelectedPinKey(null)}
          >
            <div className="min-w-[180px] max-w-[240px] space-y-1 p-0.5 text-xs text-slate-900">
              <div className="font-bold">
                #{activePin.stopNumber} · {activePin.customerName || activePin.name}
              </div>
              {activePin.customerName && activePin.name && activePin.name !== activePin.customerName && (
                <div className="text-slate-600">{activePin.name}</div>
              )}
              {activePin.address && <div className="text-slate-500">{activePin.address}</div>}
              <button
                type="button"
                onClick={() => onOpenLocation(activePin.id)}
                className="pt-1 font-semibold text-blue-700 hover:underline"
              >
                Open pool →
              </button>
            </div>
          </InfoWindowF>
        )}
      </GoogleMap>
    </div>
  );
}
