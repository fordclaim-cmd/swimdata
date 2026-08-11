import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useMapKey as __useMapKey } from "@/hooks/useMapKey";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/use-toast";
import { getDayName, getNavigationUrl, VISIT_TYPE_LABELS, VISIT_STATUS_LABELS } from "@/lib/pool-data";
import { geocodeAddress } from "@/lib/geocode";
import { format, addDays, startOfWeek, isSameDay } from "date-fns";
import { cacheGet, cacheSet } from "@/lib/offline-cache";
import { cacheVisitDetail } from "@/lib/offline-route-cache";
import { haversineDistance } from "@/lib/geo-utils";
import { visitFrequencyIntervalDays, isValidCadenceDate, isDuplicateAssignmentError } from "@/lib/visit-cadence";
import { fetchRouteTechs } from "@/lib/route-techs";
import { persistRouteOrder, toRouteStopOrders } from "@/lib/route-order";
import PullToRefresh from "@/components/PullToRefresh";

function raceTimeout<T>(p: PromiseLike<T>, ms = 6000): Promise<T | { __timeout: true }> {
  return Promise.race([
    Promise.resolve(p),
    new Promise<{ __timeout: true }>((resolve) => setTimeout(() => resolve({ __timeout: true }), ms)),
  ]) as any;
}
const isOffline = () => typeof navigator !== "undefined" && navigator.onLine === false;
const ROUTE_CACHE_VERSION = "v6";
import {
  DndContext, closestCenter, PointerSensor, useSensor, useSensors,
  DragEndEvent, DragOverEvent, DragStartEvent, DragOverlay,
} from "@dnd-kit/core";
import {
  SortableContext, verticalListSortingStrategy, useSortable, arrayMove,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GoogleMap, useJsApiLoader, Marker, InfoWindow } from "@react-google-maps/api";
import {
  ChevronLeft, ChevronRight, ChevronDown, MapPin, Navigation, Clock, User, Users,
  Plus, Trash2, Zap, GripVertical, ArrowRight, Eye, RotateCcw,
  CheckCircle2, Circle, Loader2, Map as MapIcon, List, Calendar as CalendarIcon, Settings2, Search,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useNavigate } from "react-router-dom";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

interface BrowserGeocodeResult {
  address_components?: { long_name: string; short_name: string; types?: string[] }[];
  geometry?: { location?: { lat: number | (() => number); lng: number | (() => number) } };
}

interface BrowserMapsNamespace {
  Geocoder: new () => {
    geocode: (
      request: { address: string; componentRestrictions: { country: string } },
      callback: (results: BrowserGeocodeResult[] | null, status: string) => void
    ) => void;
  };
}

type MapsWindow = Window & typeof globalThis & {
  google?: { maps?: BrowserMapsNamespace };
  __poolieGoogleMapsPromise?: Promise<void>;
  __poolieGoogleMapsReady?: () => void;
};

async function loadGoogleMapsForGeocoding(apiKey: string): Promise<BrowserMapsNamespace | null> {
  if (!apiKey) return null;
  const win = window as MapsWindow;
  const existingGoogle = win.google?.maps;
  if (existingGoogle?.Geocoder) return existingGoogle;

  if (!win.__poolieGoogleMapsPromise) {
    win.__poolieGoogleMapsPromise = new Promise<void>((resolve, reject) => {
      const existingScript = document.getElementById("google-maps-script") as HTMLScriptElement | null;
      const waitForGoogle = () => {
        if (win.google?.maps?.Geocoder) {
          resolve();
          return;
        }
        window.setTimeout(waitForGoogle, 100);
      };

      if (existingScript) {
        existingScript.addEventListener("error", () => reject(new Error("Google Maps failed to load")), { once: true });
        waitForGoogle();
        return;
      }

      win.__poolieGoogleMapsReady = () => resolve();
      const params = new URLSearchParams({ key: apiKey, loading: "async", callback: "__poolieGoogleMapsReady" });
      const trackingId = import.meta.env.VITE_LOVABLE_CONNECTOR_GOOGLE_MAPS_TRACKING_ID;
      if (trackingId) params.set("channel", trackingId);

      const script = document.createElement("script");
      script.id = "google-maps-script";
      script.src = `https://maps.googleapis.com/maps/api/js?${params.toString()}`;
      script.async = true;
      script.onerror = () => reject(new Error("Google Maps failed to load"));
      document.head.appendChild(script);
    });
  }

  try {
    await win.__poolieGoogleMapsPromise;
    return win.google?.maps ?? null;
  } catch (error) {
    console.warn("[optimize] browser geocoder unavailable", error);
    return null;
  }
}

async function geocodeAddressInBrowser(address: string, apiKey: string): Promise<{ city: string; state: string; zip: string; lat: number; lng: number } | null> {
  const maps = await loadGoogleMapsForGeocoding(apiKey);
  if (!maps?.Geocoder || !address.trim()) return null;

  const result = await new Promise<BrowserGeocodeResult | null>((resolve) => {
    new maps.Geocoder().geocode(
      { address, componentRestrictions: { country: "US" } },
      (results, status) => resolve(status === "OK" && results?.[0] ? results[0] : null)
    );
  });

  const location = result?.geometry?.location;
  if (!location) return null;
  const lat = typeof location.lat === "function" ? location.lat() : location.lat;
  const lng = typeof location.lng === "function" ? location.lng() : location.lng;
  if (!lat || !lng) return null;

  let city = "", state = "", zip = "";
  for (const comp of result.address_components || []) {
    if (comp.types?.includes("locality")) city = comp.long_name;
    else if (!city && comp.types?.includes("sublocality_level_1")) city = comp.long_name;
    else if (comp.types?.includes("administrative_area_level_1")) state = comp.short_name;
    else if (comp.types?.includes("postal_code")) zip = comp.long_name;
  }

  return { city, state, zip, lat, lng };
}

// Types
interface VisitWithLocation {
  id: string;
  agent_id: string;
  property_id: string;
  route_assignment_id?: string | null;
  scheduled_date: string;
  scheduled_time: string | null;
  status: string;
  visit_type: string;
  route_order: number;
  notes: string | null;
  locations: {
    id: string;
    name: string;
    address: string;
    city: string | null;
    state: string | null;
    zip: string | null;
    lat: number | null;
    lng: number | null;
    gate_code: string | null;
    pet_info: string | null;
    service_notes: string | null;
    customers: { name: string } | null;
  } | null;
}

interface TechProfile {
  user_id: string;
  full_name: string;
  agent_type: string;
}

const ROUTE_VISIT_SELECT = "id,agent_id,property_id,route_assignment_id,scheduled_date,scheduled_time,status,visit_type,notes,route_order,started_at,completed_at,locations(id,name,address,city,state,zip,lat,lng,gate_code,pet_info,service_notes,customers(name))";
// Route Map View - isolated component to avoid Google Maps Loader conflicts
function RouteMapView({ apiKey, visits, mapCenter, selectedMapPin, setSelectedMapPin }: {
  apiKey: string;
  visits: VisitWithLocation[];
  mapCenter: { lat: number; lng: number };
  selectedMapPin: VisitWithLocation | null;
  setSelectedMapPin: (v: VisitWithLocation | null) => void;
}) {
  const { isLoaded } = useJsApiLoader({
    googleMapsApiKey: apiKey,
    id: "google-maps-script",
  });

  if (!isLoaded) {
    return (
      <div className="flex items-center justify-center h-full text-muted-foreground">
        <Loader2 className="h-6 w-6 animate-spin mr-2" /> Loading map...
      </div>
    );
  }

  return (
    <GoogleMap mapContainerStyle={{ width: "100%", height: "100%" }} center={mapCenter} zoom={11}>
      {visits.map((v, i) => v.locations?.lat && v.locations?.lng && (
        <Marker
          key={v.id}
          position={{ lat: v.locations.lat, lng: v.locations.lng }}
          label={{ text: `${i + 1}`, color: "white", fontWeight: "bold", fontSize: "12px" }}
          icon={v.status === "completed"
            ? { url: "https://maps.google.com/mapfiles/ms/icons/green-dot.png" }
            : v.status === "in_progress"
              ? { url: "https://maps.google.com/mapfiles/ms/icons/yellow-dot.png" }
              : undefined}
          onClick={() => setSelectedMapPin(v)}
        />
      ))}
      {selectedMapPin?.locations && (
        <InfoWindow
          position={{ lat: selectedMapPin.locations.lat!, lng: selectedMapPin.locations.lng! }}
          onCloseClick={() => setSelectedMapPin(null)}
        >
          <div className="text-xs max-w-[200px]">
            <p className="font-bold">{selectedMapPin.locations.name}</p>
            <p>{selectedMapPin.locations.customers?.name}</p>
            <p className="mt-1">{selectedMapPin.locations.address}</p>
            <p className="mt-1 font-medium">{VISIT_STATUS_LABELS[selectedMapPin.status]}</p>
            <a href={getNavigationUrl(selectedMapPin.locations.address)} target="_blank" rel="noopener noreferrer" className="text-blue-600 underline mt-1 inline-block">Navigate →</a>
          </div>
        </InfoWindow>
      )}
    </GoogleMap>
  );
}

// Sortable Stop Card
function SortableStopCard({ visit, index, canEditRoute, onStatusChange, onRemove, onClick }: {
  visit: VisitWithLocation;
  index: number;
  canEditRoute: boolean;
  onStatusChange: (id: string, status: string) => void;
  onRemove: (id: string) => void;
  onClick: (visit: VisitWithLocation) => void;
}) {
  const isLocked = visit.status === "completed";
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: visit.id, disabled: isLocked });
  const style = { transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.5 : 1 };

  const statusColor = {
    scheduled: "bg-blue-100 text-blue-700",
    in_progress: "bg-yellow-100 text-yellow-700",
    completed: "bg-green-100 text-green-700",
    skipped: "bg-gray-100 text-gray-500",
    cancelled: "bg-red-100 text-red-700",
  }[visit.status] || "bg-gray-100 text-gray-500";

  const StatusIcon = visit.status === "completed" ? CheckCircle2 : visit.status === "in_progress" ? Loader2 : Circle;

  const isWorkOrder = Boolean((visit as any)._isJob || (visit as any)._isRequest);
  // Work orders often have no property row, so fall back to the client name we
  // carried over from the job/request itself.
  const clientName = visit.locations?.customers?.name || (visit as any)._clientName || null;
  const description = isWorkOrder ? ((visit as any)._description as string | null) : null;

  return (
    <div ref={setNodeRef} style={style} className="rounded-lg glass-panel p-3 hover:border-primary/30 transition-colors">
      <div className="flex items-start gap-2">
        {isLocked ? (
          <div className="mt-1 text-muted-foreground/40" title="Completed stops can't be reordered">
            <GripVertical className="h-4 w-4" />
          </div>
        ) : (
          <div {...attributes} {...listeners} className="mt-1 cursor-grab text-muted-foreground hover:text-foreground">
            <GripVertical className="h-4 w-4" />
          </div>
        )}
        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-bold text-primary">{index + 1}</span>
          <div className="flex-1 min-w-0 cursor-pointer" onClick={() => onClick(visit)}>
          <div className="flex items-center gap-2">
            <p className="font-medium text-sm text-card-foreground truncate">{(visit as any)._isJob ? (visit as any)._jobTitle : (visit as any)._isRequest ? (visit as any)._requestTitle : visit.locations?.name}</p>
            {(visit as any)._isJob && (
              <span className="shrink-0 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-accent text-accent-foreground">
                {VISIT_TYPE_LABELS[visit.visit_type] || "Job"}
              </span>
            )}
            {(visit as any)._isRequest && (
              <span className="shrink-0 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-200">
                Work Order
              </span>
            )}
            <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-medium ${statusColor}`}>
              {VISIT_STATUS_LABELS[visit.status] || visit.status}
            </span>
          </div>
          {clientName && <p className="text-xs text-muted-foreground truncate">{clientName}</p>}
          {description && <p className="text-xs text-muted-foreground/80 truncate">{description}</p>}
          {visit.locations?.address && (
            <p className="text-xs text-muted-foreground truncate flex items-center gap-1 mt-0.5">
              <MapPin className="h-3 w-3 shrink-0" />
              {visit.locations.address}
              {visit.locations.city && `, ${visit.locations.city}`}
            </p>
          )}
          {visit.scheduled_time && (
            <p className="text-xs text-muted-foreground mt-0.5 flex items-center gap-1">
              <Clock className="h-3 w-3" /> {visit.scheduled_time.slice(0, 5)}
            </p>
          )}
          {visit.locations?.gate_code && <p className="text-[10px] text-muted-foreground mt-0.5">🔑 {visit.locations.gate_code}</p>}
          {visit.locations?.pet_info && <p className="text-[10px] text-muted-foreground">🐾 {visit.locations.pet_info}</p>}
        </div>
        <div className="flex flex-col gap-1 shrink-0">
          {visit.status === "in_progress" && (
            <button onClick={() => onStatusChange(visit.id, "completed")} className="p-1 rounded hover:bg-green-100 text-green-600" title="Complete">
              <CheckCircle2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

// Mobile Stop Card
function MobileStopCard({ visit, index, onClick }: {
  visit: VisitWithLocation;
  index: number;
  onClick: (visit: VisitWithLocation) => void;
}) {
  const isJob = Boolean((visit as any)._isJob);
  const isRequest = Boolean((visit as any)._isRequest);
  const name = isJob ? (visit as any)._jobTitle : isRequest ? (visit as any)._requestTitle : visit.locations?.name;
  const customer = visit.locations?.customers?.name || (visit as any)._clientName || null;
  const description = isJob || isRequest ? ((visit as any)._description as string | null) : null;
  const address = [visit.locations?.address, visit.locations?.city].filter(Boolean).join(", ");

  const statusConfig: Record<string, { label: string; cls: string }> = {
    completed:   { label: "Completed",   cls: "bg-green-100 text-green-700 border border-green-200" },
    in_progress: { label: "In Progress", cls: "bg-amber-100 text-amber-700 border border-amber-200" },
    scheduled:   { label: "Scheduled",   cls: "bg-blue-50 text-blue-700 border border-blue-200" },
    skipped:     { label: "Skipped",     cls: "bg-gray-100 text-gray-500 border border-gray-200" },
    cancelled:   { label: "Cancelled",   cls: "bg-red-50 text-red-600 border border-red-200" },
  };
  const statusCfg = statusConfig[visit.status] || { label: visit.status, cls: "bg-gray-100 text-gray-500 border border-gray-200" };

  return (
    <button
      onClick={() => onClick(visit)}
      className="w-full text-left rounded-2xl glass-panel p-4 active:scale-[0.98] transition-transform flex items-start gap-3 min-h-[56px]"
    >
      {/* Route order badge */}
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground text-xs font-bold">
        {index + 1}
      </span>

      {/* Content */}
      <div className="flex-1 min-w-0">
        <div className="flex items-start justify-between gap-2">
          <p className="font-bold text-sm text-foreground truncate leading-snug">{name || "Unnamed Stop"}</p>
          <span className={`shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full ${statusCfg.cls}`}>
            {statusCfg.label}
          </span>
        </div>
        {customer && <p className="text-xs text-muted-foreground mt-0.5">{customer}</p>}
        {description && <p className="text-xs text-muted-foreground/80 mt-0.5 truncate">{description}</p>}
        {address && (
          <p className="flex items-center gap-1 text-xs text-muted-foreground mt-1 truncate">
            <MapPin className="h-3 w-3 shrink-0 text-muted-foreground" strokeWidth={2.5} />
            {address}
          </p>
        )}
        {visit.scheduled_time && (
          <p className="flex items-center gap-1 text-xs text-muted-foreground mt-0.5">
            <Clock className="h-3 w-3 shrink-0" strokeWidth={2.5} />
            {visit.scheduled_time.slice(0, 5)}
          </p>
        )}
      </div>

      {/* Chevron */}
      <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0 mt-1" strokeWidth={2.5} />
    </button>
  );
}

// Unscheduled Location Card (for the bin)
function UnscheduledCard({ location, onAssign, selectedTechId, techName }: { location: any; onAssign: (loc: any, recurring: boolean) => void; selectedTechId: string | null; techName: string | null }) {
  const [recurring, setRecurring] = useState(true);
  return (
    <div className="rounded-lg border border-dashed border-border/60 bg-muted/25 p-2.5 text-sm">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium text-card-foreground truncate">{location.name}</p>
          <p className="text-xs text-muted-foreground truncate">{location.customers?.name} • {location.address}</p>
          <p className="text-xs text-muted-foreground">{getDayName(location.day_of_week)}</p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <div className="flex items-center gap-1.5" title="Recurring weekly">
            <Switch checked={recurring} onCheckedChange={setRecurring} className="scale-75" />
            <span className="text-[10px] text-muted-foreground leading-tight">{recurring ? "Weekly" : "Once"}</span>
          </div>
          <Button size="sm" variant="outline" onClick={() => onAssign(location, recurring)} disabled={!selectedTechId} title={selectedTechId ? `Assign to ${techName}` : "Select a tech first"}>
            <Plus className="h-3 w-3 mr-1" /> Assign
          </Button>
        </div>
      </div>
    </div>
  );
}

export default function RouteDashboard() {
  const { user, isAdmin, isManager, loading: authLoading } = useAuth();
  // Role is on the session (JWT claim) — no fetch, so no loading state and no
  // window where an admin is treated as a tech.
  const routeAccessRole: "admin" | "manager" | "agent" = isAdmin ? "admin" : isManager ? "manager" : "agent";
  const routeAccessLoading = false;
  const canViewAllRoutes = isAdmin || isManager;
  const canEditRoute = canViewAllRoutes;
  const { toast } = useToast();
  const navigate = useNavigate();

  const [selectedDate, setSelectedDate] = useState(new Date());
  const [techs, setTechs] = useState<TechProfile[]>([]);
  const [selectedTechId, setSelectedTechId] = useState<string | null>(null);
  const [expandedTechId, setExpandedTechId] = useState<string | null>(null);
  const [visits, setVisits] = useState<VisitWithLocation[]>([]);
  const [allDayVisits, setAllDayVisits] = useState<VisitWithLocation[]>([]);
  const [unscheduledLocations, setUnscheduledLocations] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [mapKey, setMapKey] = useState<string | null>(null);
  const [activeView, setActiveView] = useState<"list" | "map">("list");
  const [selectedMapPin, setSelectedMapPin] = useState<VisitWithLocation | null>(null);
  const [optimizing, setOptimizing] = useState(false);
  const [unscheduledQuery, setUnscheduledQuery] = useState("");
  const visitsRequestSeq = useRef(0);
  // The tech the dispatcher explicitly clicked. Mirrored into a ref so the async
  // loaders can read it without a stale closure.
  const [pinnedTechId, setPinnedTechId] = useState<string | null>(null);
  const pinnedTechIdRef = useRef<string | null>(null);
  // Suppresses the realtime reload triggered by our own reorder writes, which
  // would otherwise re-read a half-written order and snap the list back.
  const isReorderingRef = useRef(false);

  const pinTech = useCallback((techId: string) => {
    pinnedTechIdRef.current = techId;
    setPinnedTechId(techId);
    setSelectedTechId(techId);
  }, []);

  // Dialogs
  const [moveDialog, setMoveDialog] = useState<{ visitId: string; newTechId: string } | null>(null);
  const [movePermanent, setMovePermanent] = useState(false);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));

  const dateStr = format(selectedDate, "yyyy-MM-dd");
  const weekStart = startOfWeek(selectedDate, { weekStartsOn: 1 });
  const weekDays = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));

  // Fetch Maps API key (cached globally)
  const mapKeyFromHook = __useMapKey();
  useEffect(() => { if (mapKeyFromHook) setMapKey(mapKeyFromHook); }, [mapKeyFromHook]);

  // Maps loader moved to RouteMapView child component



  // Fetch techs
  useEffect(() => {
    async function loadTechs() {
      if (!user || authLoading || routeAccessLoading) return;
      const cacheKey = `route-dash-${ROUTE_CACHE_VERSION}-techs-all`;
      // Hydrate from cache immediately
      // Keep an explicitly picked tech selected whenever they're still in the list.
      const resolveSelection = (rows: TechProfile[]) => (current: string | null) => {
        const pinned = pinnedTechIdRef.current;
        if (pinned && rows.some((tech) => tech.user_id === pinned)) return pinned;
        return current && rows.some((tech) => tech.user_id === current) ? current : rows[0]?.user_id ?? null;
      };

      const cached = cacheGet<TechProfile[]>(cacheKey);
      if (cached) {
        setTechs(cached.data);
        setSelectedTechId(resolveSelection(cached.data));
      }
      if (isOffline()) return;
      const raced = await raceTimeout(fetchRouteTechs(true));
      if ((raced as any).__timeout) return;
      const rows = (raced as any) as TechProfile[];
      setTechs(rows);
      setSelectedTechId(resolveSelection(rows));
      cacheSet(cacheKey, rows);
    }
    loadTechs();
  }, [user, authLoading, routeAccessLoading]);

  // Helpers
  const mapJobsToVisits = (jobsData: any[] | null): VisitWithLocation[] => {
    return (jobsData || []).map((j: any) => ({
      id: `job-${j.id}`,
      agent_id: j.assigned_agent_id || "",
      property_id: j.property_id || "",
      scheduled_date: j.scheduled_date,
      scheduled_time: j.scheduled_time,
      status: j.status === "pending" ? "scheduled" : j.status,
      visit_type: j.job_type,
      // Jobs now carry a real route_order — only unordered ones sink to the bottom.
      route_order: j.route_order ?? 9999,
      notes: j.notes,
      locations: j.locations,
      _isJob: true,
      _jobTitle: j.title,
      _clientName: j.locations?.customers?.name || null,
      _description: j.description || j.notes || null,
    })) as unknown as VisitWithLocation[];
  };

  const mapRequestsToVisits = (reqData: any[] | null): VisitWithLocation[] => {
    return (reqData || []).map((r: any) => ({
      id: `request-${r.id}`,
      agent_id: r.assigned_to || "",
      property_id: r.property_id || "",
      scheduled_date: r.scheduled_date,
      scheduled_time: r.scheduled_time,
      status: r.status === "new" ? "scheduled" : r.status,
      visit_type: r.request_type || "service_call",
      route_order: r.route_order ?? 9998,
      notes: r.description || null,
      locations: r.locations,
      _isRequest: true,
      _requestTitle: r.title,
      _clientName: r.locations?.customers?.name || null,
      _description: r.description || null,
    })) as unknown as VisitWithLocation[];
  };

  const sortStops = (stops: VisitWithLocation[]): VisitWithLocation[] =>
    [...stops].sort((a, b) => (a.route_order ?? 9999) - (b.route_order ?? 9999));

  // Fetch visits + jobs for the selected date
  const loadVisits = useCallback(async () => {
    if (!user || authLoading || routeAccessLoading) return;
    const requestId = ++visitsRequestSeq.current;
    const cacheKey = `route-dash-${ROUTE_CACHE_VERSION}-day-${dateStr}-visible-${user.id}`;
    // Hydrate from cache immediately so the page paints even with no signal
    const cached = cacheGet<VisitWithLocation[]>(cacheKey, { ttlMs: 5 * 60 * 1000 });
    if (cached) {
      setAllDayVisits(cached.data);
      setLoading(false);
    } else {
      setLoading(true);
    }
    if (isOffline()) {
      setLoading(false);
      return;
    }

    const selectedDayOfWeek = new Date(dateStr + "T12:00:00").getDay();

    const query = supabase
      .from("visits")
      .select(ROUTE_VISIT_SELECT)
      .eq("scheduled_date", dateStr)
      .order("route_order", { ascending: true });

    const jobsQuery = supabase
      .from("jobs")
      .select("*, locations(id, name, address, city, state, zip, lat, lng, gate_code, pet_info, service_notes, customers(name))")
      .eq("scheduled_date", dateStr)
      .in("status", ["pending", "scheduled", "in_progress", "completed"]);

    // Cast: requests.route_order exists in the schema but not yet in the generated types.
    const requestsQuery = (supabase.from("requests") as any)
      .select("id, title, request_type, status, scheduled_date, scheduled_time, property_id, assigned_to, description, route_order, locations(id, name, address, city, state, zip, lat, lng, gate_code, pet_info, service_notes, customers(name))")
      .eq("scheduled_date", dateStr)
      .not("status", "eq", "archived")
      .not("assigned_to", "is", null);

    const locsQuery = supabase
      .from("route_assignments")
      .select("id, property_id, agent_id, visit_frequency, route_order, anchor_date")
      .eq("day_of_week", selectedDayOfWeek)
      .eq("active", true);

    const visitsRaced = await raceTimeout(query, 8000);
    if (requestId !== visitsRequestSeq.current) return;
    if ((visitsRaced as any).__timeout) { setLoading(false); return; }
    const { data, error } = visitsRaced as any;
    if (error) { console.error(error); setLoading(false); return; }

    let visitsForRender = (data || []) as any[];
    const initialCombined = sortStops(visitsForRender as unknown as VisitWithLocation[]);
    visitsForRender.forEach(cacheVisitDetail);
    setAllDayVisits(initialCombined);
    cacheSet(cacheKey, initialCombined);
    setLoading(false);

    const [jobsResult, locsResult, requestsResult] = await Promise.allSettled([
      raceTimeout(jobsQuery, 4000),
      raceTimeout(locsQuery, 4000),
      raceTimeout(requestsQuery, 4000),
    ]);
    if (requestId !== visitsRequestSeq.current) return;

    const jobsRes = jobsResult.status === "fulfilled" && !(jobsResult.value as any).__timeout ? jobsResult.value as any : null;
    const locsRes = locsResult.status === "fulfilled" && !(locsResult.value as any).__timeout ? locsResult.value as any : null;
    const reqRes = requestsResult.status === "fulfilled" && !(requestsResult.value as any).__timeout ? requestsResult.value as any : null;
    if (jobsRes?.error) console.warn("Route dashboard work orders failed to load", jobsRes.error);
    if (locsRes?.error) console.warn("Route dashboard assignments failed to load", locsRes.error);
    if (reqRes?.error) console.warn("Route dashboard requests failed to load", reqRes.error);
    const jobsData = jobsRes?.error ? [] : jobsRes?.data || [];
    const assignedLocs = locsRes?.error ? [] : locsRes?.data || [];
    const requestsData = reqRes?.error ? [] : reqRes?.data || [];

    // Auto-generate missing visits once per weekly route assignment for this date.
    const existingAssignmentIds = new Set((data || []).map((v: any) => v.route_assignment_id).filter(Boolean));
    // Only auto-create a visit when the selected date is a valid occurrence for the
    // assignment's cadence (anchor_date + frequency interval).
    const maybeMissing = (assignedLocs || [])
      .filter((l: any) => !existingAssignmentIds.has(l.id))
      .filter((l: any) => isValidCadenceDate(dateStr, l.anchor_date, l.visit_frequency, selectedDayOfWeek));

    if (maybeMissing.length > 0) {
      // Upsert with ignoreDuplicates handles race conditions atomically — no pre-check needed.
      const baseOrder = visitsForRender.length;
      const newVisits = maybeMissing.map((loc, i) => ({
        property_id: loc.property_id,
        agent_id: loc.agent_id!,
        route_assignment_id: loc.id,
        scheduled_date: dateStr,
        visit_type: (loc as any).visit_frequency || "weekly_maintenance",
        route_order: loc.route_order ?? baseOrder + i,
        status: "scheduled" as const,
      }));
      const { data: inserted } = await supabase
        .from("visits")
        .upsert(newVisits, { onConflict: "route_assignment_id,scheduled_date", ignoreDuplicates: true })
        .select(ROUTE_VISIT_SELECT);
      if (requestId !== visitsRequestSeq.current) return;
      if (inserted && inserted.length) {
        visitsForRender = [...visitsForRender, ...inserted];
      }
    }

    const filteredVisits = visitsForRender;
    const jobsAsVisits = mapJobsToVisits(jobsData);
    const requestsAsVisits = mapRequestsToVisits(requestsData);
    const combined = sortStops([...(filteredVisits as any[]), ...jobsAsVisits, ...requestsAsVisits] as unknown as VisitWithLocation[]);
    filteredVisits.forEach(cacheVisitDetail);
    setAllDayVisits(combined);
    cacheSet(cacheKey, combined);

    // Admin: pre-cache per-tech route pages so they load offline for ALL techs,
    // not just whichever tech the admin happened to open first.
    if (canViewAllRoutes) {
      try {
        const byTech = new Map<string, any[]>();
        for (const v of filteredVisits as any[]) {
          if (!v.agent_id) continue;
          if (!byTech.has(v.agent_id)) byTech.set(v.agent_id, []);
          byTech.get(v.agent_id)!.push(v);
        }
        for (const j of (jobsData || []) as any[]) {
          const aid = j.assigned_agent_id;
          if (!aid) continue;
          if (!byTech.has(aid)) byTech.set(aid, []);
          byTech.get(aid)!.push({ ...j, _isJob: true });
        }
        for (const [techId, items] of byTech.entries()) {
          const techName = techs.find((t) => t.user_id === techId)?.full_name || "Technician";
          const stops = items.map((it: any) => {
            const isJob = !!it._isJob;
            return {
              id: it.id,
              locationName: it.locations?.customers?.name || it.locations?.name || it.title || "Unknown",
              address: it.locations?.address || "",
              status: it.status,
              locationId: it.property_id || "",
              routeOrder: isJob ? 9999 : (it.route_order ?? 999),
              startedAt: it.started_at ?? null,
              completedAt: it.completed_at ?? null,
              scheduledTime: it.scheduled_time ?? null,
              isJob,
              visitType: isJob ? undefined : it.visit_type,
              jobType: isJob ? (VISIT_TYPE_LABELS[it.job_type] || it.job_type) : undefined,
              jobId: it.job_id ?? undefined,
              gpsVerified: it.gps_verified ?? null,
              lat: it.locations?.lat ?? null,
              lng: it.locations?.lng ?? null,
              city: it.locations?.city ?? null,
              state: it.locations?.state ?? null,
              zip: it.locations?.zip ?? null,
            };
          }).sort((a: any, b: any) => a.routeOrder - b.routeOrder);
          cacheSet(`tech-route-${ROUTE_CACHE_VERSION}-${techId}-${dateStr}`, { techName, stops }, techId);
        }
      } catch (e) { /* non-fatal */ }
    }

    setLoading(false);
  }, [dateStr, user, techs, authLoading, routeAccessLoading, canViewAllRoutes]);

  useEffect(() => { if (user && !authLoading && !routeAccessLoading) loadVisits(); }, [loadVisits, user, authLoading, routeAccessLoading]);

  // Filter visits for the selected tech
  useEffect(() => {
    if (selectedTechId) {
      setVisits(allDayVisits.filter((v) => v.agent_id === selectedTechId));
    }
  }, [selectedTechId, allDayVisits]);

  // Unscheduled locations — keyed by week, not by every visit mutation.
  const weekKey = useMemo(() => {
    const d = selectedDate.getDay();
    const ws = new Date(selectedDate);
    ws.setDate(selectedDate.getDate() - d);
    return ws.toISOString().split("T")[0];
  }, [selectedDate]);

  useEffect(() => {
    let cancelled = false;
    async function loadUnscheduled() {
      const weekStart = new Date(weekKey + "T00:00:00");
      const weekEnd = new Date(weekStart);
      weekEnd.setDate(weekStart.getDate() + 6);
      const weekEndStr = weekEnd.toISOString().split("T")[0];

      const [{ data: allLocs }, { data: weekVisits }] = await Promise.all([
        supabase.from("locations").select("*, customers(name)").eq("active", true),
        supabase.from("visits").select("property_id").gte("scheduled_date", weekKey).lte("scheduled_date", weekEndStr),
      ]);
      if (cancelled || !allLocs) return;
      const scheduledLocIds = new Set((weekVisits || []).map((v) => v.property_id));
      setUnscheduledLocations(allLocs.filter((l) => !scheduledLocIds.has(l.id)));
    }
    loadUnscheduled();
    return () => { cancelled = true; };
  }, [weekKey]);

  // Real-time updates
  useEffect(() => {
    const channel = supabase
      .channel("route-visits")
      .on("postgres_changes", { event: "*", schema: "public", table: "visits", filter: `scheduled_date=eq.${dateStr}` }, () => {
        if (!isReorderingRef.current) loadVisits();
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "jobs", filter: `scheduled_date=eq.${dateStr}` }, () => {
        if (!isReorderingRef.current) loadVisits();
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "requests", filter: `scheduled_date=eq.${dateStr}` }, () => {
        if (!isReorderingRef.current) loadVisits();
      })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [dateStr, loadVisits]);

  // Drag and drop handler
  const handleDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;

    const oldIndex = visits.findIndex((v) => v.id === active.id);
    const newIndex = visits.findIndex((v) => v.id === over.id);
    if (oldIndex === -1 || newIndex === -1) return;

    // Completed stops are locked — they can't be dragged, and incomplete stops
    // can't be moved into the completed prefix of the list.
    const firstIncompleteIndex = visits.findIndex((v) => v.status !== "completed");
    const lockedUntil = firstIncompleteIndex === -1 ? visits.length : firstIncompleteIndex;
    if (visits[oldIndex].status === "completed") {
      toast({ title: "Completed stops can't be moved" });
      return;
    }
    if (newIndex < lockedUntil) {
      toast({ title: "Can't move a stop above completed ones" });
      return;
    }

    const reordered = arrayMove(visits, oldIndex, newIndex);
    setVisits(reordered);
    // Optimistically patch the parent list too so a realtime ping doesn't clobber it.
    setAllDayVisits((curr) => {
      const orderMap = new Map(reordered.map((v, i) => [v.id, i]));
      return curr
        .map((v) => (orderMap.has(v.id) ? { ...v, route_order: orderMap.get(v.id)! } : v))
        .sort((a, b) => (a.route_order ?? 9999) - (b.route_order ?? 9999));
    });

    // One list, three tables — the shared helper writes visits, jobs and requests
    // and pushes the visit order down to future occurrences of the assignment.
    isReorderingRef.current = true;
    try {
      const result = await persistRouteOrder(toRouteStopOrders(reordered.map((v) => v.id)), {
        agentId: selectedTechId,
        date: dateStr,
      });
      if (!result.ok) {
        toast({ title: "Couldn't save new order", description: result.error?.message, variant: "destructive" });
        loadVisits();
        return;
      }
      toast({ title: "Route order updated" });
    } finally {
      window.setTimeout(() => { isReorderingRef.current = false; }, 750);
    }
  };

  // Optimistic status change
  const handleStatusChange = async (visitId: string, newStatus: string) => {
    const prev = allDayVisits;
    setAllDayVisits((curr) => curr.map((v) => (v.id === visitId ? { ...v, status: newStatus } : v)));

    const updateData: any = { status: newStatus };
    if (newStatus === "in_progress") updateData.started_at = new Date().toISOString();
    if (newStatus === "completed") updateData.completed_at = new Date().toISOString();

    const { error } = await supabase.from("visits").update(updateData).eq("id", visitId);
    if (error) {
      setAllDayVisits(prev);
      toast({ title: "Error", variant: "destructive" });
    }
  };

  // Optimistic remove
  const handleRemoveVisit = async (visitId: string) => {
    const prev = allDayVisits;
    setAllDayVisits((curr) => curr.filter((v) => v.id !== visitId));
    // Collect linked location_photos storage paths before delete (visit_id is SET NULL on cascade,
    // so we look up ahead of time to avoid orphaning bucket objects).
    const { data: linkedPhotos } = await supabase
      .from("location_photos")
      .select("photo_url")
      .eq("visit_id", visitId);
    const { error } = await supabase.from("visits").delete().eq("id", visitId);
    if (error) {
      setAllDayVisits(prev);
      toast({ title: "Error", variant: "destructive" });
      return;
    }
    const paths = (linkedPhotos || []).map((p: any) => p.photo_url).filter(Boolean);
    if (paths.length) {
      const { removeStoredPaths } = await import("@/lib/storage-utils");
      removeStoredPaths(paths).catch(() => {});
    }
    toast({ title: "Stop removed" });
  };

  // Direct assign location to selected tech (no dialog)
  const handleDirectAssign = async (loc: any, recurring: boolean) => {
    if (!selectedTechId) return;

    // Optimistically remove from unscheduled bin so the UI updates immediately.
    setUnscheduledLocations((curr) => curr.filter((l) => l.id !== loc.id));

    if (recurring) {
      const dayOfWeek = loc.day_of_week ?? selectedDate.getDay();
      const frequency = loc.visit_frequency || "weekly_maintenance";
      const anchorDateStr = format(selectedDate, "yyyy-MM-dd");
      const { data: assignment, error: assignmentError } = await supabase
        .from("route_assignments")
        .insert({
          property_id: loc.id,
          agent_id: selectedTechId,
          day_of_week: dayOfWeek,
          visit_frequency: frequency,
          route_order: visits.length,
          anchor_date: anchorDateStr,
        })
        .select("id")
        .single();
      if (assignmentError) {
        if (isDuplicateAssignmentError(assignmentError)) {
          toast({ title: "This pool is already on a route for that day.", variant: "destructive" });
        } else {
          toast({ title: "Error", description: assignmentError.message, variant: "destructive" });
        }
        setUnscheduledLocations((curr) => (curr.find((l) => l.id === loc.id) ? curr : [loc, ...curr]));
        return;
      }
      // Step by the frequency's interval so bi-weekly / tri-weekly are respected.
      const intervalDays = visitFrequencyIntervalDays(frequency);
      const inserts = [] as any[];
      for (let w = 0; w < 52; w++) {
        const d = addDays(selectedDate, w * intervalDays);
        inserts.push({
          property_id: loc.id,
          agent_id: selectedTechId,
          route_assignment_id: assignment?.id ?? null,
          scheduled_date: format(d, "yyyy-MM-dd"),
          visit_type: frequency,
          route_order: visits.length,
        });
      }
      const uniqueDates = new Map<string, any>();
      inserts.forEach(i => uniqueDates.set(i.scheduled_date, i));
      const uniqueInserts = Array.from(uniqueDates.values());
      for (let i = 0; i < uniqueInserts.length; i += 50) {
        const batch = uniqueInserts.slice(i, i + 50);
        const { error } = await supabase.from("visits").upsert(batch, { onConflict: "route_assignment_id,scheduled_date", ignoreDuplicates: true });
        if (error) {
          toast({ title: "Error", description: error.message, variant: "destructive" });
          setUnscheduledLocations((curr) => (curr.find((l) => l.id === loc.id) ? curr : [loc, ...curr]));
          return;
        }
      }
    } else {
      const { error } = await supabase.from("visits").insert({
        property_id: loc.id,
        agent_id: selectedTechId,
        scheduled_date: dateStr,
        visit_type: loc.visit_frequency || "weekly_maintenance",
        route_order: visits.length,
      });
      if (error) {
        toast({ title: "Error", description: error.message, variant: "destructive" });
        // Roll back optimistic removal.
        setUnscheduledLocations((curr) => (curr.find((l) => l.id === loc.id) ? curr : [loc, ...curr]));
        return;
      }
    }

    toast({ title: `Assigned to route${recurring ? " (recurring + permanent)" : ""}` });
    loadVisits();
  };

  // Route optimizer (nearest neighbor)
  const optimizeRoute = async () => {
    if (!selectedTechId) {
      toast({ title: "Select a technician first", description: "Optimize works on the selected tech's route for the selected date.", variant: "destructive" });
      return;
    }
    if (visits.length < 2) return;
    // Defensive: ensure we only operate on visits belonging to the selected tech + date
    const scoped = visits.filter((v) => v.agent_id === selectedTechId && (v as any).scheduled_date === dateStr);
    if (scoped.length !== visits.length) {
      console.warn("[optimize] dropping", visits.length - scoped.length, "out-of-scope visits");
    }
    if (scoped.length < 2) return;
    setOptimizing(true);

    // Geocode any stops that don't yet have lat/lng so optimization works on first run.
    const working = [...scoped];
    const needGeocode = working.filter(
      (v) => (!v.locations?.lat || !v.locations?.lng) && v.locations?.address
    );
    if (needGeocode.length > 0) {
      toast({ title: `Geocoding ${needGeocode.length} stop${needGeocode.length === 1 ? "" : "s"}…` });
      const results = await Promise.all(
        needGeocode.map(async (v) => {
          const city = v.locations?.city?.trim();
          const state = v.locations?.state?.trim() || "FL";
          const zip = v.locations?.zip?.trim();
          const queries = [
            [v.locations?.address, city, [state, zip].filter(Boolean).join(" "), "USA"].filter(Boolean).join(", "),
            [v.locations?.address, city, state, zip, "USA"].filter(Boolean).join(", "),
            [v.locations?.name, city, state, zip, "USA"].filter(Boolean).join(", "),
          ].filter((query, index, arr) => query && arr.indexOf(query) === index);

          let geo = null;
          for (const query of queries) {
            geo = mapKey ? await geocodeAddressInBrowser(query, mapKey) : await geocodeAddress(query);
            if (geo?.lat && geo?.lng) break;
          }
          return { v, geo };
        })
      );
      const dbUpdates: PromiseLike<unknown>[] = [];
      let failed = 0;
      for (const { v, geo } of results) {
        if (geo?.lat && geo?.lng) {
          v.locations.lat = geo.lat;
          v.locations.lng = geo.lng;
          dbUpdates.push(
            supabase.from("locations").update({ lat: geo.lat, lng: geo.lng }).eq("id", v.property_id)
          );
        } else {
          failed++;
          console.warn("[optimize] geocode failed for", v.locations?.address, v.locations?.city);
        }
      }
      if (dbUpdates.length) await Promise.all(dbUpdates);
      if (failed > 0) {
        toast({ title: `${failed} stop${failed === 1 ? "" : "s"} couldn't be geocoded`, description: "Those will be placed at the end of the route." });
      }
    }

    // Completed stops are LOCKED at the front of the route — same invariant as drag-and-drop.
    // Sort them by their existing route_order so their prefix stays stable.
    const isCompleted = (v: any) => v?.status === "completed";
    const completedLocked = working
      .filter(isCompleted)
      .slice()
      .sort((a: any, b: any) => (a.route_order ?? 0) - (b.route_order ?? 0));
    const pending = working.filter((v) => !isCompleted(v));

    const pendingLocated = pending.filter((v) => v.locations?.lat && v.locations?.lng);
    if (pendingLocated.length < 1) {
      const missingAddr = working.filter((v) => !v.locations?.address).length;
      toast({
        title: "Couldn't geocode enough stops",
        description: missingAddr > 0
          ? `${missingAddr} of ${working.length} stops have no street address. Add an address on the location and try again.`
            : "Google couldn't resolve enough addresses. Check the street address, city, state, and ZIP on these locations.",
        variant: "destructive",
      });
      setOptimizing(false);
      return;
    }

    // Simple nearest-neighbor over PENDING stops only. Seed from the last completed
    // stop's location if we have one (so the technician's next hop starts near where
    // they left off), otherwise start at the first pending stop.
    const lastCompletedWithGeo = [...completedLocked]
      .reverse()
      .find((v: any) => v.locations?.lat && v.locations?.lng);
    const remaining = [...pendingLocated];
    const ordered: typeof remaining = [];
    let seedLat: number | undefined;
    let seedLng: number | undefined;
    if (lastCompletedWithGeo) {
      seedLat = lastCompletedWithGeo.locations!.lat!;
      seedLng = lastCompletedWithGeo.locations!.lng!;
    } else {
      const first = remaining.shift()!;
      ordered.push(first);
      seedLat = first.locations!.lat!;
      seedLng = first.locations!.lng!;
    }
    while (remaining.length > 0) {
      let nearestIdx = 0;
      let nearestDist = Infinity;
      remaining.forEach((v, i) => {
        const d = haversine(seedLat!, seedLng!, v.locations!.lat!, v.locations!.lng!);
        if (d < nearestDist) { nearestDist = d; nearestIdx = i; }
      });
      const next = remaining.splice(nearestIdx, 1)[0];
      ordered.push(next);
      seedLat = next.locations!.lat!;
      seedLng = next.locations!.lng!;
    }

    // Non-geocoded PENDING visits go at the end. Completed stays locked at the front.
    const pendingNonLocated = pending.filter((v) => !v.locations?.lat || !v.locations?.lng);
    const final = [...completedLocked, ...ordered, ...pendingNonLocated];
    setVisits(final);

    isReorderingRef.current = true;
    const result = await persistRouteOrder(toRouteStopOrders(final.map((v) => v.id)), {
      agentId: selectedTechId,
      date: dateStr,
    });
    window.setTimeout(() => { isReorderingRef.current = false; }, 750);
    if (!result.ok) {
      toast({ title: "Couldn't save the optimized order", description: result.error?.message, variant: "destructive" });
      setOptimizing(false);
      loadVisits();
      return;
    }

    setOptimizing(false);
    const techName = techs.find((t) => t.user_id === selectedTechId)?.full_name || "selected tech";
    toast({ title: `Route optimized for ${techName}`, description: `${ordered.length} stops on ${dateStr}` });
  };

  // Haversine distance
  function haversine(lat1: number, lon1: number, lat2: number, lon2: number) {
    const R = 3959;
    const dLat = ((lat2 - lat1) * Math.PI) / 180;
    const dLon = ((lon2 - lon1) * Math.PI) / 180;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
    return R * 2 * Math.asin(Math.sqrt(a));
  }

  // Progress stats
  const completed = visits.filter((v) => v.status === "completed").length;
  const inProgress = visits.filter((v) => v.status === "in_progress").length;
  const total = visits.length;
  const progressPct = total > 0 ? Math.round((completed / total) * 100) : 0;

  const activeTechs = useMemo(
    () =>
      techs.filter(
        (tech) =>
          allDayVisits.some((visit) => visit.agent_id === tech.user_id) ||
          // Keep an explicitly picked tech on screen even on a day they have no
          // stops, so the pinned selection is always visible.
          tech.user_id === pinnedTechId
      ),
    [techs, allDayVisits, pinnedTechId]
  );

  useEffect(() => {
    if (!canViewAllRoutes || loading) return;
    // A refetch briefly repopulates allDayVisits with visits only, so a tech whose
    // stops are all jobs/requests drops out of activeTechs for a tick. Honour the
    // pinned tech instead of letting the selection jump to whoever is first.
    if (pinnedTechId && techs.some((tech) => tech.user_id === pinnedTechId)) {
      setSelectedTechId(pinnedTechId);
      return;
    }
    if (activeTechs.length === 0) {
      setSelectedTechId(null);
      setExpandedTechId(null);
      return;
    }
    setSelectedTechId((current) =>
      current && activeTechs.some((tech) => tech.user_id === current) ? current : activeTechs[0].user_id
    );
    setExpandedTechId((current) =>
      current && activeTechs.some((tech) => tech.user_id === current) ? current : null
    );
  }, [activeTechs, techs, pinnedTechId, canViewAllRoutes, loading]);

  // Next stop for mobile action bar
  const nextStop = visits.find((v) => v.status === "in_progress") || visits.find((v) => v.status === "scheduled");
  const nextStopAddress = nextStop?.locations?.address || "";


  // Map center
  const mapCenter = useMemo(() => {
    const located = visits.filter((v) => v.locations?.lat && v.locations?.lng);
    if (!located.length) return { lat: 26.1224, lng: -80.1373 }; // Fort Lauderdale default
    const avgLat = located.reduce((s, v) => s + v.locations!.lat!, 0) / located.length;
    const avgLng = located.reduce((s, v) => s + v.locations!.lng!, 0) / located.length;
    return { lat: avgLat, lng: avgLng };
  }, [visits]);

  const selectedTech = techs.find((t) => t.user_id === selectedTechId);

  // Auto-geocode visible visits/locations missing lat/lng so pins appear on the map.
  const geocodingRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!mapKey) return;
    const pool = [...visits, ...allDayVisits];
    const missing = pool.filter(
      (v) =>
        v.locations &&
        v.locations.address &&
        (v.locations.lat == null || v.locations.lng == null) &&
        !geocodingRef.current.has(v.locations.id)
    );
    if (missing.length === 0) return;

    // Dedup by location id and cap to 8 per pass to respect API quotas
    const seen = new Set<string>();
    const batch = missing.filter((v) => {
      const id = v.locations!.id;
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    }).slice(0, 8);

    let cancelled = false;
    (async () => {
      for (const v of batch) {
        const loc = v.locations!;
        geocodingRef.current.add(loc.id);
        const fullAddr = [loc.address, loc.city, loc.state, loc.zip].filter(Boolean).join(", ");
        try {
          const result = await geocodeAddressInBrowser(fullAddr, mapKey);
          if (cancelled || !result?.lat || !result?.lng) continue;
          await supabase
            .from("locations")
            .update({ lat: result.lat, lng: result.lng })
            .eq("id", loc.id);
          if (cancelled) return;
          const apply = (list: VisitWithLocation[]) =>
            list.map((row) =>
              row.locations?.id === loc.id
                ? { ...row, locations: { ...row.locations, lat: result.lat, lng: result.lng } }
                : row
            );
          setVisits((prev) => apply(prev));
          setAllDayVisits((prev) => apply(prev));
        } catch (err) {
          console.warn("[route-dashboard] geocode failed", loc.address, err);
        }
      }
    })();
    return () => { cancelled = true; };
  }, [visits, allDayVisits, mapKey]);

  return (
    <div className="min-h-screen">
      {/* ─── MOBILE HEADER ─────────────────────────────────── */}
      <div className="md:hidden sticky top-0 z-40 bg-background border-b border-border shadow-sm">
        <div className="px-4 pt-3 pb-2">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wide">
                {format(selectedDate, "EEEE, MMMM d")}
              </p>
              {selectedTech && (
                <p className="text-base font-bold text-foreground leading-tight">{selectedTech.full_name}</p>
              )}
            </div>
            <div className="text-right">
              <p className="text-sm font-bold text-foreground">{completed} / {total} done</p>
              {inProgress > 0 && <p className="text-[10px] text-amber-600 font-medium">{inProgress} in progress</p>}
            </div>
          </div>
          {/* Gold progress bar */}
          <div className="mt-2 h-1 rounded-full bg-muted overflow-hidden">
            <div
              className="h-full rounded-full transition-all duration-500"
              style={{ width: `${progressPct}%`, background: "hsl(var(--accent, 43 96% 56%))", backgroundColor: "#D4AF37" }}
            />
          </div>
          {/* Date nav strip */}
          <div className="mt-2 flex items-center gap-1">
            <button onClick={() => setSelectedDate((d) => addDays(d, -1))} className="p-2 rounded-lg hover:bg-muted min-h-[44px] min-w-[44px] flex items-center justify-center">
              <ChevronLeft className="h-4 w-4" strokeWidth={2.5} />
            </button>
            <div className="flex gap-1 overflow-x-auto flex-1 no-scrollbar">
              {weekDays.map((d) => (
                <button
                  key={d.toISOString()}
                  onClick={() => setSelectedDate(d)}
                  className={`flex flex-col items-center px-2 py-1 rounded-xl text-xs font-medium transition-colors min-w-[40px] min-h-[44px] justify-center ${
                    isSameDay(d, selectedDate) ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted"
                  }`}
                >
                  <span className="text-[9px]">{format(d, "EEE")}</span>
                  <span className="text-sm font-bold">{format(d, "d")}</span>
                </button>
              ))}
            </div>
            <button onClick={() => setSelectedDate((d) => addDays(d, 1))} className="p-2 rounded-lg hover:bg-muted min-h-[44px] min-w-[44px] flex items-center justify-center">
              <ChevronRight className="h-4 w-4" strokeWidth={2.5} />
            </button>
          </div>
        </div>
      </div>

      {/* ─── MOBILE STOP LIST ─────────────────────────────────── */}
      <PullToRefresh onRefresh={loadVisits} className="md:hidden">
      <div className="pb-28 pt-3 px-3 space-y-2">
        {loading ? (
          <div className="flex flex-col items-center justify-center py-20 gap-3">
            <Loader2 className="h-8 w-8 animate-spin text-primary" strokeWidth={2.5} />
            <p className="text-sm text-muted-foreground">Loading route…</p>
          </div>
        ) : visits.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 gap-4 text-center px-6">
            <div className="h-16 w-16 rounded-2xl bg-muted flex items-center justify-center">
              <MapPin className="h-8 w-8 text-muted-foreground" strokeWidth={2.5} />
            </div>
            <div>
              <p className="font-semibold text-foreground text-base">No stops today</p>
              <p className="text-sm text-muted-foreground mt-1">No visits are scheduled for this date. Check another day or contact your manager.</p>
            </div>
          </div>
        ) : (
          visits.map((visit, i) => (
            <MobileStopCard
              key={visit.id}
              visit={visit}
              index={i}
              onClick={(v) => {
                if ((v as any)._isRequest) return navigate(`/requests/${String(v.id).replace(/^request-/, "")}`);
                if ((v as any)._isJob) return navigate(`/jobs/${String(v.id).replace(/^job-/, "")}`);
                return navigate(`/visit/${v.id}`);
              }}
            />
          ))
        )}
      </div>
      </PullToRefresh>

      {/* ─── MOBILE BOTTOM ACTION BAR ─────────────────────────── */}
      {visits.length > 0 && (
        <div className="md:hidden fixed bottom-0 left-0 right-0 z-50 bg-background border-t border-border px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))]">
          {nextStop ? (
            <a
              href={getNavigationUrl(nextStopAddress)}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center justify-center gap-2 w-full rounded-2xl bg-primary text-primary-foreground font-semibold text-sm min-h-[52px] shadow-md active:opacity-90 transition-opacity"
            >
              <Navigation className="h-4 w-4" strokeWidth={2.5} />
              {nextStop.status === "in_progress" ? "Continue Route" : "Start Route"}
            </a>
          ) : completed === total && total > 0 ? (
            <div className="flex items-center justify-center gap-2 w-full rounded-2xl bg-green-600 text-white font-semibold text-sm min-h-[52px]">
              <CheckCircle2 className="h-4 w-4" strokeWidth={2.5} /> Route Complete!
            </div>
          ) : null}
        </div>
      )}

      {/* ─── DESKTOP LAYOUT ───────────────────────────────────── */}
      <div className="hidden md:block">
      <div className="mx-auto max-w-[1400px] px-4 pb-20 pt-4">
        {/* Page title */}
        <div className="flex items-start justify-between flex-wrap gap-2 mb-3">
          <div>
            <h1 className="text-2xl font-extrabold text-foreground tracking-tight">Route Dashboard</h1>
            <p className="text-sm text-muted-foreground mt-0.5">Live view of every technician's day</p>
          </div>
          {canEditRoute && (
            <Button size="sm" variant="outline" onClick={() => navigate("/routes/assignments")} title="Manage route assignments">
              <Settings2 className="mr-1 h-3.5 w-3.5" /> Manage
            </Button>
          )}
        </div>

        {/* Gradient banner card: day nav + calendar */}
        <div className="pool-gradient rounded-2xl shadow-[0_10px_30px_-10px_hsl(211_60%_20%/0.35)] p-4 space-y-3">
          {/* Day pills row */}
          <div className="flex items-center gap-2">
            <button
              onClick={() => setSelectedDate((d) => addDays(d, -1))}
              className="p-2 rounded-xl bg-primary-foreground/10 border border-primary-foreground/20 text-primary-foreground hover:bg-primary-foreground/15 transition-colors"
              title="Previous day"
              aria-label="Previous day"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <div className="flex gap-1.5 overflow-x-auto flex-1">
              {weekDays.map((d) => {
                const active = isSameDay(d, selectedDate);
                return (
                  <button
                    key={d.toISOString()}
                    onClick={() => setSelectedDate(d)}
                    className={`flex flex-col items-center px-3.5 py-1.5 rounded-xl text-xs font-semibold transition-all min-w-[56px] border ${
                      active
                        ? "bg-primary-foreground text-primary border-primary-foreground shadow-md"
                        : "bg-primary-foreground/10 text-primary-foreground/85 border-primary-foreground/15 hover:bg-primary-foreground/15"
                    }`}
                  >
                    <span className="opacity-90">{format(d, "EEE")}</span>
                    <span className="text-base font-extrabold leading-tight">{format(d, "d")}</span>
                  </button>
                );
              })}
            </div>
            <button
              onClick={() => setSelectedDate((d) => addDays(d, 1))}
              className="p-2 rounded-xl bg-primary-foreground/10 border border-primary-foreground/20 text-primary-foreground hover:bg-primary-foreground/15 transition-colors"
              title="Next day"
              aria-label="Next day"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>

          {/* Meta row: today + date picker + selected day */}
          <div className="flex items-center gap-2 flex-wrap">
            <button
              onClick={() => setSelectedDate(new Date())}
              className="h-8 px-3 rounded-full text-xs font-semibold bg-primary-foreground text-primary hover:bg-primary-foreground/90 transition-colors"
            >
              Today
            </button>
            <Popover>
              <PopoverTrigger asChild>
                <button className="h-8 inline-flex items-center gap-1.5 px-3 rounded-full text-xs font-semibold bg-primary-foreground/10 text-primary-foreground border border-primary-foreground/20 hover:bg-primary-foreground/15 transition-colors">
                  <CalendarIcon className="h-3.5 w-3.5" /> {format(selectedDate, "MMM d, yyyy")}
                </button>
              </PopoverTrigger>
              <PopoverContent className="w-auto p-0" align="start">
                <Calendar
                  mode="single"
                  selected={selectedDate}
                  onSelect={(d) => d && setSelectedDate(d)}
                  initialFocus
                  className={cn("p-3 pointer-events-auto")}
                />
              </PopoverContent>
            </Popover>
            <span className="ml-auto text-xs font-medium text-primary-foreground/85 truncate">
              {format(selectedDate, "EEEE, MMMM d, yyyy")}
            </span>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 lg:grid-cols-[280px_minmax(340px,1fr)_minmax(0,1.6fr)] gap-4 items-start">
          {/* Left: Tech List */}
          <div className="rounded-2xl glass-panel overflow-hidden">
            <div className="pool-gradient px-4 py-3 flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-primary-foreground flex items-center gap-1.5 tracking-tight">
                <Users className="h-4 w-4" strokeWidth={2.5} /> {canViewAllRoutes ? "Technicians" : "My Route"}
              </h2>
              {canViewAllRoutes && (
                <span className="text-[11px] font-semibold text-primary-foreground/85 bg-primary-foreground/10 border border-primary-foreground/20 rounded-full px-2 py-0.5">
                  {activeTechs.length} techs · {allDayVisits.length} stops
                </span>
              )}
            </div>
            <div className="p-3 space-y-2">

            {activeTechs.length === 0 && !loading && (
              <p className="text-xs text-muted-foreground text-center py-4">No active routes for this day</p>
            )}
            {activeTechs.map((tech) => {
              const techVisits = allDayVisits.filter((v) => v.agent_id === tech.user_id);
              const techCompleted = techVisits.filter((v) => v.status === "completed").length;
              const techInProgress = techVisits.filter((v) => v.status === "in_progress").length;
              const techSkipped = techVisits.filter((v) => v.status === "skipped" || v.status === "cancelled").length;
              const techTotal = techVisits.length;
              const techRemaining = Math.max(techTotal - techCompleted - techSkipped, 0);
              const pct = techTotal > 0 ? (techCompleted / techTotal) * 100 : 0;
              const allDone = techTotal > 0 && techCompleted === techTotal;
              const ringRadius = 18;
              const ringCirc = 2 * Math.PI * ringRadius;

              // Route metrics: total miles between consecutive stops & start/end times
              const ordered = [...techVisits].sort(
                (a, b) => (a.route_order ?? 0) - (b.route_order ?? 0)
              );
              let totalMeters = 0;
              for (let i = 1; i < ordered.length; i++) {
                const a = ordered[i - 1].locations;
                const b = ordered[i].locations;
                if (a?.lat && a?.lng && b?.lat && b?.lng) {
                  totalMeters += haversineDistance(a.lat, a.lng, b.lat, b.lng);
                }
              }
              const totalMiles = totalMeters / 1609.34;
              const times = ordered.map((v) => v.scheduled_time).filter(Boolean) as string[];
              const fmtTime = (t: string) => {
                const [h, m] = t.split(":").map(Number);
                const period = h >= 12 ? "pm" : "am";
                const hh = ((h + 11) % 12) + 1;
                return `${hh}:${m.toString().padStart(2, "0")} ${period}`;
              };
              const startTime = times[0] ? fmtTime(times[0]) : null;
              const endTime = times[times.length - 1] ? fmtTime(times[times.length - 1]) : null;

              const isSelected = selectedTechId === tech.user_id;
              const isExpanded = expandedTechId === tech.user_id;

              return (
                <div
                  key={tech.user_id}
                  className={`w-full rounded-lg border transition-colors ${
                    isSelected ? "border-primary bg-primary/5" : "border-transparent glass-panel hover:border-primary/30"
                  }`}
                >
                  <button
                    onClick={() => {
                      pinTech(tech.user_id);
                      setExpandedTechId((prev) => (prev === tech.user_id ? null : tech.user_id));
                    }}
                    className="w-full p-3 text-left"
                  >
                    <div className="flex items-center gap-3">
                      {/* Circular progress ring */}
                      <div className="relative h-12 w-12 shrink-0">
                        <svg viewBox="0 0 44 44" className="h-12 w-12 -rotate-90">
                          <circle cx="22" cy="22" r={ringRadius} fill="none" className="stroke-muted" strokeWidth="3.5" />
                          {techTotal > 0 && (
                            <circle
                              cx="22" cy="22" r={ringRadius} fill="none"
                              className={allDone ? "stroke-green-500" : "stroke-primary"}
                              strokeWidth="3.5" strokeLinecap="round"
                              strokeDasharray={ringCirc}
                              strokeDashoffset={ringCirc - (pct / 100) * ringCirc}
                              style={{ transition: "stroke-dashoffset 0.4s" }}
                            />
                          )}
                        </svg>
                        <div className="absolute inset-0 flex flex-col items-center justify-center leading-none">
                          <span className={`text-[11px] font-bold ${allDone ? "text-green-600" : "text-foreground"}`}>
                            {techCompleted}/{techTotal}
                          </span>
                          <span className="text-[8px] text-muted-foreground mt-0.5">pools</span>
                        </div>
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-semibold text-card-foreground truncate">{tech.full_name || "Unnamed"}</p>
                        <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                          {techCompleted > 0 && (
                            <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-green-100 text-green-700">
                              <CheckCircle2 className="h-2.5 w-2.5" strokeWidth={2.5} /> {techCompleted}
                            </span>
                          )}
                          {techInProgress > 0 && (
                            <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-100 text-amber-700">
                              <Loader2 className="h-2.5 w-2.5" strokeWidth={2.5} /> {techInProgress}
                            </span>
                          )}
                          {techRemaining > 0 && (
                            <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-blue-50 text-blue-700">
                              <Circle className="h-2.5 w-2.5" strokeWidth={2.5} /> {techRemaining}
                            </span>
                          )}
                          {techSkipped > 0 && (
                            <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-gray-100 text-gray-600">
                              · {techSkipped}
                            </span>
                          )}
                          {techTotal === 0 && (
                            <span className="text-[10px] text-muted-foreground">No stops</span>
                          )}
                        </div>
                        {techTotal > 0 && (totalMiles > 0 || startTime) && (
                          <div className="flex items-center justify-between gap-2 mt-1.5 text-[10px] text-muted-foreground">
                            {totalMiles > 0 && (
                              <span className="font-medium">{totalMiles.toFixed(1)} mi</span>
                            )}
                            {startTime && endTime && (
                              <span className="font-medium">{startTime} – {endTime}</span>
                            )}
                          </div>
                        )}
                      </div>
                      <ChevronDown className={`h-4 w-4 text-muted-foreground transition-transform shrink-0 ${isExpanded ? "rotate-180" : ""}`} />
                    </div>
                  </button>

                  {isExpanded && (
                    <div className="border-t border-border px-3 py-2 space-y-0.5 max-h-52 overflow-y-auto">
                      <Button
                        size="sm"
                        variant="outline"
                        className="mb-2 h-8 w-full justify-center text-xs"
                        onClick={() => navigate(`/route/${tech.user_id}/${dateStr}`)}
                      >
                        Open full route <ChevronRight className="ml-1 h-3.5 w-3.5" strokeWidth={2.5} />
                      </Button>
                      {techVisits.length === 0 ? (
                        <p className="text-xs text-muted-foreground py-1">No stops scheduled</p>
                      ) : (
                        techVisits.map((stop, idx) => {
                          const isJob = Boolean((stop as any)._isJob);
                          const isRequest = Boolean((stop as any)._isRequest);
                          const typeLabel = isRequest
                            ? "Work Order"
                            : isJob
                              ? (VISIT_TYPE_LABELS[stop.visit_type] || "Job")
                              : (VISIT_TYPE_LABELS[stop.visit_type] || "Maintenance");
                          // Work orders lead with the client, then the job title as the detail line.
                          const clientName = stop.locations?.customers?.name || (stop as any)._clientName || null;
                          const workOrderTitle = isJob ? (stop as any)._jobTitle : isRequest ? (stop as any)._requestTitle : null;
                          const name = workOrderTitle
                            ? (clientName || workOrderTitle)
                            : (stop.locations?.name || "Unnamed");
                          const address = workOrderTitle && clientName
                            ? workOrderTitle
                            : (stop.locations?.address || "");

                          return (
                            <button
                              key={stop.id}
                              onClick={() => {
                                pinTech(tech.user_id);
                                setActiveView("list");
                              }}
                              className="w-full text-left rounded-md px-2 py-1.5 hover:bg-muted transition-colors flex items-center gap-2"
                            >
                              <span className="text-[10px] font-bold text-muted-foreground w-4 shrink-0">{idx + 1}</span>
                              <div className="flex-1 min-w-0">
                                <p className="text-xs font-medium text-foreground truncate">{name}</p>
                                {address && <p className="text-[10px] text-muted-foreground truncate">{address}</p>}
                              </div>
                              <span className={`shrink-0 text-[9px] font-semibold px-1.5 py-0.5 rounded-full ${
                                isJob || isRequest
                                  ? "bg-accent text-accent-foreground"
                                  : "bg-primary/10 text-primary"
                              }`}>
                                {typeLabel.length > 12 ? typeLabel.slice(0, 10) + "…" : typeLabel}
                              </span>
                            </button>
                          );
                        })
                      )}
                    </div>
                  )}
                </div>
              );
            })}

            {/* Unscheduled Stops Bin - admin/manager only */}
            {canEditRoute && (
            <div className="mt-4">
              <h2 className="text-sm font-semibold text-foreground mb-2 flex items-center gap-1.5">
                📦 Unscheduled ({unscheduledLocations.length})
              </h2>
              <div className="relative mb-2">
                <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground pointer-events-none" strokeWidth={2.5} />
                <Input
                  value={unscheduledQuery}
                  onChange={(e) => setUnscheduledQuery(e.target.value)}
                  placeholder="Search unscheduled..."
                  className="h-8 pl-8 text-xs"
                />
              </div>
              {(() => {
                const q = unscheduledQuery.trim().toLowerCase();
                const filtered = q
                  ? unscheduledLocations.filter((loc) =>
                      [loc.name, loc.address, loc.city, loc.customers?.name]
                        .filter(Boolean)
                        .some((s: string) => s.toLowerCase().includes(q))
                    )
                  : unscheduledLocations;
                return (
                  <div className="max-h-60 overflow-y-auto space-y-2">
                    {filtered.slice(0, 20).map((loc) => (
                      <UnscheduledCard key={loc.id} location={loc} selectedTechId={selectedTechId} techName={selectedTech?.full_name || null} onAssign={handleDirectAssign} />
                    ))}
                    {filtered.length === 0 && (
                      <p className="text-xs text-muted-foreground text-center py-4">
                        {q ? "No matches" : "All locations scheduled"}
                      </p>
                    )}
                  </div>
                );
              })()}
            </div>
            )}
            </div>
          </div>

          {/* Middle: Selected Tech Route stops */}
          <div className="rounded-2xl glass-panel overflow-hidden">
            <div className="pool-gradient px-4 py-3 flex items-center justify-between gap-3 flex-wrap">
              <div className="min-w-0">
                <h2 className="text-sm font-bold text-primary-foreground truncate tracking-tight">
                  {selectedTech ? `${selectedTech.full_name}'s Route` : "Route Stops"}
                </h2>
                {selectedTech && (
                  <div className="flex items-center gap-2 mt-1">
                    <span className="text-[11px] font-medium text-primary-foreground/85">{total} stops</span>
                    <div className="flex items-center gap-1.5">
                      <div className="h-1.5 w-20 rounded-full bg-primary-foreground/15 overflow-hidden">
                        <div className="h-full rounded-full bg-gold transition-all" style={{ width: `${progressPct}%` }} />
                      </div>
                      <span className="text-[11px] font-semibold text-primary-foreground">{progressPct}%</span>
                    </div>
                    {inProgress > 0 && (
                      <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-primary-foreground/10 border border-primary-foreground/20 text-primary-foreground">
                        {inProgress} in progress
                      </span>
                    )}
                  </div>
                )}
              </div>
              {selectedTech && canEditRoute && (
                <button
                  onClick={optimizeRoute}
                  disabled={optimizing || visits.length < 2}
                  className="h-8 inline-flex items-center gap-1 px-3 rounded-full text-xs font-semibold bg-primary-foreground text-primary hover:bg-primary-foreground/90 disabled:opacity-50 transition-colors"
                >
                  <Zap className="h-3.5 w-3.5" strokeWidth={2.5} /> {optimizing ? "Optimizing..." : "Optimize"}
                </button>
              )}
            </div>
            <div className="p-3 space-y-2 max-h-[calc(100vh-220px)] overflow-y-auto">
                {loading ? (
                  <div className="flex items-center justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
                ) : visits.length === 0 ? (
                  <p className="text-center text-sm text-muted-foreground py-12">No stops scheduled for this day</p>
                ) : (
                  <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
                    <SortableContext items={visits.map((v) => v.id)} strategy={verticalListSortingStrategy}>
                      {visits.map((visit, i) => (
                        <SortableStopCard
                          key={visit.id}
                          visit={visit}
                          index={i}
                          canEditRoute={canEditRoute}
                          onStatusChange={handleStatusChange}
                          onRemove={handleRemoveVisit}
                          onClick={(v) => {
                            if ((v as any)._isRequest) return navigate(`/requests/${String(v.id).replace(/^request-/, "")}`);
                            if ((v as any)._isJob) return navigate(`/jobs/${String(v.id).replace(/^job-/, "")}`);
                            return navigate(`/visit/${v.id}`);
                          }}
                        />
                      ))}
                    </SortableContext>
                  </DndContext>
                )}
            </div>
          </div>

          {/* Right: Map (always visible on desktop) */}
          <div className="rounded-2xl glass-panel overflow-hidden sticky top-4" style={{ height: "calc(100vh - 120px)" }}>
            {mapKey ? (
              <RouteMapView
                apiKey={mapKey}
                visits={visits}
                mapCenter={mapCenter}
                selectedMapPin={selectedMapPin}
                setSelectedMapPin={setSelectedMapPin}
              />
            ) : (
              <div className="flex items-center justify-center h-full text-muted-foreground">
                <Loader2 className="h-6 w-6 animate-spin mr-2" /> Loading map...
              </div>
            )}
          </div>
        </div>
      </div>
      </div>

    </div>
  );
}
