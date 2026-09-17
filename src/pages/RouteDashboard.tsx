import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useMapKey as __useMapKey } from "@/hooks/useMapKey";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/use-toast";
import { isMissedVisit, MISSED_LABEL, MISSED_CLASS } from "@/lib/visit-status";
import { getDayName, openNavigation, getNavigationUrl, VISIT_TYPE_LABELS, VISIT_FREQUENCY_LABELS, VISIT_STATUS_LABELS } from "@/lib/pool-data";
import { geocodeAddress } from "@/lib/geocode";
import { format, addDays, startOfWeek, isSameDay } from "date-fns";
import { cacheGet, cacheSet } from "@/lib/offline-cache";
import { cacheVisitDetail } from "@/lib/offline-route-cache";
import { haversineDistance } from "@/lib/geo-utils";
import { visitFrequencyIntervalDays, isDuplicateAssignmentError } from "@/lib/visit-cadence";
import { fetchRouteTechs } from "@/lib/route-techs";
import { LOCATION_EMBED, resolveLocationNames } from "@/lib/location-embed";
import PullToRefresh from "@/components/PullToRefresh";
import StopDetailsDrawer from "@/components/StopDetailsDrawer";
import BulkMoveStopsDialog from "@/components/BulkMoveStopsDialog";
import ReassignTechDialog from "@/components/ReassignTechDialog";

function raceTimeout<T>(p: PromiseLike<T>, ms = 6000): Promise<T | { __timeout: true }> {
  return Promise.race([
    Promise.resolve(p),
    new Promise<{ __timeout: true }>((resolve) => setTimeout(() => resolve({ __timeout: true }), ms)),
  ]) as any;
}
const isOffline = () => typeof navigator !== "undefined" && navigator.onLine === false;
// Bumped to v8 with the `deleted_at` fences added to the route prefetch, to
// orphan caches written before them. Kept in lockstep with
// src/lib/week-route-prefetch.ts and src/pages/TechRouteDetail.tsx — see the
// reasoning on the prefetch's copy.
const ROUTE_CACHE_VERSION = "v8";

/**
 * Page a query past PostgREST's 1000-row ceiling while keeping the
 * `{ data, error }` shape the day-load callers destructure, and while staying
 * lazy — nothing goes over the wire until the returned thunk is called, so the
 * existing staging (visits first and painted, jobs and work orders after)
 * is unchanged.
 *
 * paginateAll rejects on error; this resolves with `{ data: null, error }` so a
 * failed read lands in the caller's existing error branch — which keeps the
 * cached jobs/work orders on screen — instead of rejecting the race and being
 * read as a timeout.
 */
function pagedRead<T>(
  build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: any }>,
): () => Promise<{ data: T[] | null; error: any }> {
  return () =>
    paginateAll<T>(build).then(
      (data) => ({ data, error: null }),
      (error) => ({ data: null, error }),
    );
}

/** Full display address: street, city, ST ZIP — used for both display and navigation. */
function fullAddress(loc?: { address?: string | null; city?: string | null; state?: string | null; zip?: string | null } | null): string {
  if (!loc?.address) return "";
  const stateZip = [loc.state?.trim(), loc.zip?.trim()].filter(Boolean).join(" ");
  return [loc.address.trim(), loc.city?.trim(), stateZip].filter(Boolean).join(", ");
}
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
  RefreshCw, ChevronLeft, ChevronRight, ChevronDown, MapPin, Navigation, Clock, User, Users,
  Plus, Trash2, Zap, ArrowRight, Eye, RotateCcw,
  CheckCircle2, Circle, Loader2, Map as MapIcon, List, Calendar as CalendarIcon, Settings2, Search, Package, AlertCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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
import { toDateOnlyString } from "@/lib/date-only";
import { paginateAll } from "@/lib/paginate";
import { routeOrderSaveProblem } from "@/lib/route-order-save";
import { useTechNames, type TechNameMap } from "@/hooks/useTechNames";

/** "Added Aug 7, 2026 by Brian Reilly" — creation provenance for a route stop. */
function stopCreatedLabel(visit: any, techNames: TechNameMap): string | null {
  if (!visit?.created_at) return null;
  const when = format(new Date(visit.created_at), "MMM d, yyyy 'at' h:mm a");
  const who = visit.created_by ? techNames[visit.created_by] : null;
  return `Added ${when}${who ? ` by ${who}` : ""}`;
}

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

// Reads `properties`, aliased back to the `locations` shape the board renders.
// None of these eleven columns comes from the view's three laterals, and
// dropping them took this week-wide read from 18,535 shared buffers to 247.
const ROUTE_VISIT_SELECT = "id,agent_id,property_id,route_assignment_id,scheduled_date,scheduled_time,status,visit_type,notes,skip_reason,missed_reason,route_order,started_at,completed_at,no_photo_confirmed,created_at,created_by," + LOCATION_EMBED;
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

  const mapRef = useRef<any>(null);
  const located = visits.filter((v) => v.locations?.lat && v.locations?.lng);
  const unmapped = visits.length - located.length;
  const boundsKey = located.map((v) => `${v.locations!.lat},${v.locations!.lng}`).join("|");

  // Fit every located stop into view — a fixed zoom left far-flung stops off-screen.
  useEffect(() => {
    const map = mapRef.current;
    const maps = (window as any).google?.maps;
    if (!map || !maps || located.length === 0) return;
    if (located.length === 1) {
      map.setCenter({ lat: located[0].locations!.lat!, lng: located[0].locations!.lng! });
      map.setZoom(14);
      return;
    }
    const bounds = new maps.LatLngBounds();
    located.forEach((v) => bounds.extend({ lat: v.locations!.lat!, lng: v.locations!.lng! }));
    map.fitBounds(bounds, 48);
  }, [boundsKey, isLoaded]);

  if (!isLoaded) {
    return (
      <div className="flex items-center justify-center h-full text-muted-foreground">
        <Loader2 className="h-6 w-6 animate-spin mr-2" /> Loading map...
      </div>
    );
  }

  return (
    <div className="relative h-full w-full">
    <GoogleMap
      mapContainerStyle={{ width: "100%", height: "100%" }}
      center={mapCenter}
      zoom={11}
      onLoad={(map) => { mapRef.current = map; }}
      onUnmount={() => { mapRef.current = null; }}
    >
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
            <p className="mt-1">{fullAddress(selectedMapPin.locations)}</p>
            <p className="mt-1 font-medium">{VISIT_STATUS_LABELS[selectedMapPin.status]}</p>
            <a href={getNavigationUrl(fullAddress(selectedMapPin.locations))} onClick={(e) => openNavigation(fullAddress(selectedMapPin.locations), e)} target="_blank" rel="noopener noreferrer" className="text-blue-600 underline mt-1 inline-block">Navigate →</a>
          </div>
        </InfoWindow>
      )}
    </GoogleMap>
      {unmapped > 0 && (
        <div className="absolute bottom-3 left-3 z-10 rounded-md bg-background/95 border border-border px-3 py-1.5 text-xs font-medium text-muted-foreground shadow">
          {unmapped} stop{unmapped === 1 ? "" : "s"} not mapped yet — locating addresses…
        </div>
      )}
    </div>
  );
}

// Sortable Stop Card
function SortableStopCard({ visit, index, canReorder, onStatusChange, onRemove, onClick, selectMode, selected, onToggleSelect }: {
  visit: VisitWithLocation;
  index: number;
  canReorder: boolean;
  onStatusChange: (id: string, status: string) => void;
  onRemove: (id: string) => void;
  onClick: (visit: VisitWithLocation) => void;
  selectMode?: boolean;
  selected?: boolean;
  onToggleSelect?: (visit: VisitWithLocation) => void;
}) {
  const isLocked = visit.status === "completed";
  const techNames = useTechNames();
  const addedLabel = stopCreatedLabel(visit, techNames);
  // A handle that could not save its drop is not offered as a handle at all.
  const dragDisabled = isLocked || !canReorder;
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: visit.id, disabled: dragDisabled });
  const style = { transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.5 : 1 };

  const statusColor = {
    scheduled: "bg-blue-100 text-blue-700",
    in_progress: "bg-yellow-100 text-yellow-700",
    completed: "bg-green-100 text-green-700",
    skipped: "bg-gray-100 text-gray-500",
    cancelled: "bg-red-100 text-red-700",
  }[visit.status] || "bg-gray-100 text-gray-500";
  const missed = isMissedVisit(visit);
  const badgeColor = missed ? "bg-red-100 text-red-700" : statusColor;

  const StatusIcon = visit.status === "completed" ? CheckCircle2 : visit.status === "in_progress" ? Loader2 : Circle;

  return (
    <div ref={setNodeRef} style={style} className="rounded-lg glass-panel overflow-hidden hover:border-primary/30 transition-colors">
      <div className="flex items-stretch gap-2 p-3 pl-0">
        {selectMode ? (
          <Checkbox
            className="mt-1.5 ml-3"
            checked={Boolean(selected)}
            onCheckedChange={() => onToggleSelect?.(visit)}
            aria-label="Select stop"
          />
        ) : null}
        {!selectMode && (
          <div
            {...(dragDisabled ? {} : attributes)}
            {...(dragDisabled ? {} : listeners)}
            title={isLocked ? "Completed stops can't be reordered" : !canReorder ? "You can't reorder this route" : "Drag to reorder"}
            className={`-my-3 mr-1 flex w-12 shrink-0 select-none items-center justify-center self-stretch text-xl font-bold transition-colors ${
              dragDisabled
                ? "bg-muted/60 text-muted-foreground/50 cursor-not-allowed"
                : "bg-muted text-muted-foreground hover:bg-muted/80 hover:text-foreground cursor-grab active:cursor-grabbing"
            }`}
          >
            {index + 1}
          </div>
        )}
          <div className="flex-1 min-w-0 cursor-pointer" onClick={() => (selectMode ? onToggleSelect?.(visit) : onClick(visit))}>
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
            <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-medium ${badgeColor}`}>
              {missed ? MISSED_LABEL : (VISIT_STATUS_LABELS[visit.status] || visit.status)}
            </span>
            {visit.status === "completed" && (visit as any).no_photo_confirmed && (
              <AlertCircle className="h-4 w-4 shrink-0 text-destructive" strokeWidth={2.5} aria-label="Completed without a photo" />
            )}
          </div>
          <p className="text-xs text-muted-foreground truncate">{(visit as any)._customerName || visit.locations?.customers?.name}</p>
          {(visit as any)._isRequest && (visit as any)._requestDescription && (
            <p className="text-xs text-foreground/70 mt-0.5 line-clamp-2">{(visit as any)._requestDescription}</p>
          )}
          <p className="text-xs text-muted-foreground truncate flex items-center gap-1 mt-0.5">
            <MapPin className="h-3 w-3 shrink-0" />
            {fullAddress(visit.locations)}
          </p>
          {visit.scheduled_time && (
            <p className="text-xs text-muted-foreground mt-0.5 flex items-center gap-1">
              <Clock className="h-3 w-3" /> {visit.scheduled_time.slice(0, 5)}
            </p>
          )}
          {visit.locations?.gate_code && <p className="text-[10px] text-muted-foreground mt-0.5">🔑 {visit.locations.gate_code}</p>}
          {visit.locations?.pet_info && <p className="text-[10px] text-muted-foreground">🐾 {visit.locations.pet_info}</p>}
          {addedLabel && <p className="text-[10px] text-muted-foreground mt-1 italic">{addedLabel}</p>}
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
function MobileStopCard({ visit, index, onClick, selectMode, selected, onToggleSelect }: {
  visit: VisitWithLocation;
  index: number;
  onClick: (visit: VisitWithLocation) => void;
  selectMode?: boolean;
  selected?: boolean;
  onToggleSelect?: (visit: VisitWithLocation) => void;
}) {
  const isJob = Boolean((visit as any)._isJob);
  const isRequest = Boolean((visit as any)._isRequest);
  const name = isJob ? (visit as any)._jobTitle : isRequest ? (visit as any)._requestTitle : visit.locations?.name;
  const customer = (visit as any)._customerName || visit.locations?.customers?.name;
  const address = fullAddress(visit.locations);
  const techNames = useTechNames();
  const addedLabel = stopCreatedLabel(visit, techNames);

  const statusConfig: Record<string, { label: string; cls: string }> = {
    completed:   { label: "Completed",   cls: "bg-green-100 text-green-700 border border-green-200" },
    in_progress: { label: "In Progress", cls: "bg-amber-100 text-amber-700 border border-amber-200" },
    scheduled:   { label: "Scheduled",   cls: "bg-blue-50 text-blue-700 border border-blue-200" },
    skipped:     { label: "Skipped",     cls: "bg-gray-100 text-gray-500 border border-gray-200" },
    cancelled:   { label: "Cancelled",   cls: "bg-red-50 text-red-600 border border-red-200" },
  };
  const statusCfg = isMissedVisit(visit)
    ? { label: MISSED_LABEL, cls: MISSED_CLASS }
    : statusConfig[visit.status] || { label: visit.status, cls: "bg-gray-100 text-gray-500 border border-gray-200" };

  return (
    <button
      onClick={() => (selectMode ? onToggleSelect?.(visit) : onClick(visit))}
      className={`w-full text-left rounded-2xl glass-panel p-4 active:scale-[0.98] transition-transform flex items-start gap-3 min-h-[56px] ${selectMode && selected ? "ring-2 ring-primary" : ""}`}
    >
      {selectMode && (
        <Checkbox
          className="mt-2 pointer-events-none"
          checked={Boolean(selected)}
          aria-label="Select stop"
        />
      )}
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
        {isRequest && (visit as any)._requestDescription && (
          <p className="text-xs text-foreground/70 mt-0.5 line-clamp-2">{(visit as any)._requestDescription}</p>
        )}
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
        {addedLabel && <p className="text-[10px] text-muted-foreground mt-1 italic">{addedLabel}</p>}
      </div>

      {/* Chevron */}
      <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0 mt-1" strokeWidth={2.5} />
    </button>
  );
}

// Unscheduled Location Card (for the bin) — rows of data, no columns
function UnscheduledCard({ location, onAssign, selectedTechId, techName, techs }: { location: any; onAssign: (loc: any, recurring: boolean, techId: string) => void; selectedTechId: string | null; techName: string | null; techs: any[] }) {
  const [recurring, setRecurring] = useState(true);
  const [cardTechId, setCardTechId] = useState<string | null>(null);
  const effectiveTechId = selectedTechId || cardTechId;
  const effectiveTechName = selectedTechId ? techName : techs.find((t) => t.user_id === cardTechId)?.full_name || null;
  const customerName = location.customers?.name || "No customer";
  const address = fullAddress(location) || "No address";
  const regularDay = getDayName(location.day_of_week);
  return (
    <div className="rounded-xl border border-dashed border-border bg-muted/20 p-3 text-sm">
      {/* Pool name */}
      <p className="font-semibold text-foreground text-sm leading-tight">{location.name}</p>

      {/* Data rows */}
      <div className="mt-2 space-y-1">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <User className="h-3 w-3 shrink-0" strokeWidth={2.5} />
          <span className="text-foreground/80">{customerName}</span>
        </div>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <MapPin className="h-3 w-3 shrink-0" strokeWidth={2.5} />
          <span className="text-foreground/80">{address}</span>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-100">
            Regular day: {regularDay}
          </span>
          {location.visit_frequency && (
            <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-muted text-muted-foreground border border-border">
              {VISIT_FREQUENCY_LABELS[location.visit_frequency] || location.visit_frequency}
            </span>
          )}
        </div>
      </div>

      {/* Action row */}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {!selectedTechId && (
          <Select value={cardTechId ?? undefined} onValueChange={setCardTechId}>
            <SelectTrigger className="h-8 text-xs flex-1 min-w-[140px] max-w-[200px]">
              <SelectValue placeholder="Choose technician" />
            </SelectTrigger>
            <SelectContent className="bg-background z-50">
              {techs.map((t) => (
                <SelectItem key={t.user_id} value={t.user_id} className="text-xs">{t.full_name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        {selectedTechId && (
          <span className="text-xs text-foreground/80 px-2 py-1 rounded-md bg-muted border border-border">
            Assign to: {techName || "—"}
          </span>
        )}
        <div className="flex items-center gap-1.5" title="Add to route every week (recurring) or only for the selected date (one-time)">
          <Switch checked={recurring} onCheckedChange={setRecurring} className="scale-75" />
          <span className="text-[10px] text-muted-foreground leading-tight">{recurring ? "Weekly" : "Once"}</span>
        </div>
        <Button
          size="sm"
          variant={effectiveTechId ? "default" : "outline"}
          onClick={() => effectiveTechId && onAssign(location, recurring, effectiveTechId)}
          disabled={!effectiveTechId}
          className="h-8 text-xs ml-auto"
          title={effectiveTechId ? `Assign to ${effectiveTechName}` : "Choose a technician first"}
        >
          <Plus className="h-3 w-3 mr-1" /> Assign
        </Button>
      </div>
    </div>
  );
}

export default function RouteDashboard() {
  const { user, isAdmin, isManager, isOffice, isReporter, loading: authLoading } = useAuth();
  // Auth already hydrates the last verified role from local storage. A second
  // role query here used to block every route read (including cache hydration)
  // whenever cellular service was weak.
  const routeAccessLoading = false;
  const canViewAllRoutes = isAdmin || isManager;
  const canEditRoute = canViewAllRoutes;
  const { toast } = useToast();
  const navigate = useNavigate();

  const [selectedDate, setSelectedDate] = useState(new Date());
  const [techs, setTechs] = useState<TechProfile[]>([]);
  const [drawerStop, setDrawerStop] = useState<VisitWithLocation | null>(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedStopIds, setSelectedStopIds] = useState<Set<string>>(new Set());
  const [bulkMoveOpen, setBulkMoveOpen] = useState(false);
  const [reassignTech, setReassignTech] = useState<{ user_id: string; full_name: string; count: number } | null>(null);
  const [selectedTechId, setSelectedTechId] = useState<string | null>(null);
  // Who may drag the stops of the route on screen: only where the database will
  // save the new order. The visits role fence lets a technician change only
  // their own (or unassigned) visits and gives the read-only seat nothing, while
  // jobs and work orders take updates from every staff role but read-only. A
  // drag the fence refuses comes back as zero rows, not an error, so without
  // this gate a read-only seat or a technician on someone else's route was told
  // "Route order updated" over writes that never landed. The own-route rule is
  // TechRouteDetail's; office is added because the database treats it as back
  // office. Every drag that saved before still does.
  const canReorderStops = canEditRoute || isOffice || (!isReporter && !!user && selectedTechId === user.id);
  // True once the manager taps a tech: their choice is then never auto-overridden.
  const techSelectedByUserRef = useRef(false);
  const [expandedTechIds, setExpandedTechIds] = useState<Set<string>>(new Set());
  const [visits, setVisits] = useState<VisitWithLocation[]>([]);
  // BulkMoveStopsDialog / StopDetailsDrawer still declare their prop as
  // `location_id`. Until those components are migrated to `property_id` they
  // are fed both names — the row itself only ever carries `property_id`.
  const withLegacyStopKey = (v: VisitWithLocation) => ({ ...v, location_id: v.property_id });
  const selectedStops = useMemo(
    () => visits.filter((v) => selectedStopIds.has(v.id)).map(withLegacyStopKey),
    [visits, selectedStopIds]
  );
  const [allDayVisits, setAllDayVisits] = useState<VisitWithLocation[]>([]);
  const [unscheduledLocations, setUnscheduledLocations] = useState<any[]>([]);
  // Bumped whenever a mutation frees up / consumes a pool for the week.
  const [unscheduledTick, setUnscheduledTick] = useState(0);

  // Bulk move: only real visit rows can be shifted (work orders / jobs are
  // synthetic stops and keep their own edit screens).
  const isMovableStop = (v: VisitWithLocation) => !(v as any)._isRequest && !(v as any)._isJob;
  const toggleStopSelected = useCallback((v: VisitWithLocation) => {
    if (!isMovableStop(v)) return;
    setSelectedStopIds((prev) => {
      const next = new Set(prev);
      if (next.has(v.id)) next.delete(v.id);
      else next.add(v.id);
      return next;
    });
  }, []);
  const toggleSelectMode = useCallback(() => {
    setSelectMode((m) => { if (m) setSelectedStopIds(new Set()); return !m; });
  }, []);
  const [loading, setLoading] = useState(true);
  const [mapKey, setMapKey] = useState<string | null>(null);
  const [activeView, setActiveView] = useState<"list" | "map">("list");
  const [selectedMapPin, setSelectedMapPin] = useState<VisitWithLocation | null>(null);
  const [optimizing, setOptimizing] = useState(false);
  const [unscheduledQuery, setUnscheduledQuery] = useState("");
  const visitsRequestSeq = useRef(0);
  const isReorderingRef = useRef(false);

  // loadVisits needs the technician list, but only to label an offline cache
  // entry -- nothing it FETCHES depends on it. Holding techs in the dependency
  // array made the whole day reload every time loadTechs replaced the array
  // (once from cache, again from the network), and MEASURED as the day's
  // 259-stop joined query going out twice, ~840ms and ~1160ms, the first of
  // which the request-sequence guard below then threw away. Reading it through
  // a ref keeps the label current without making the fetch depend on it.
  const techsRef = useRef<TechProfile[]>([]);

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
      const cached = cacheGet<TechProfile[]>(cacheKey);
      if (cached) {
        setTechs(cached.data);
        // Admins and managers default to ALL technicians; only a technician gets
        // snapped to a single route. Previously everyone was forced onto
        // cached.data[0], so an owner opening this page saw one alphabetically
        // -first technician with no way to view the whole crew.
        setSelectedTechId((current) => {
          if (current && cached.data.some((tech) => tech.user_id === current)) return current;
          return canViewAllRoutes ? null : cached.data[0]?.user_id ?? null;
        });
      }
      if (isOffline()) return;
      const raced = await raceTimeout(fetchRouteTechs(true));
      if ((raced as any).__timeout) return;
      const rows = (raced as any) as TechProfile[];
      setTechs(rows);
      setSelectedTechId((current) => {
        if (current && rows.some((tech) => tech.user_id === current)) return current;
        return canViewAllRoutes ? null : rows[0]?.user_id ?? null;
      });
      cacheSet(cacheKey, rows);
    }
    loadTechs();
  }, [user, authLoading, routeAccessLoading]);

  // Mirror for loadVisits, which labels its offline cache entries from this
  // list but must not refetch the day when the list is replaced.
  useEffect(() => { techsRef.current = techs; }, [techs]);

  // Helpers
  const mapJobsToVisits = (jobsData: any[] | null): VisitWithLocation[] => {
    return (jobsData || []).map((j: any) => ({
      id: `job-${j.id}`,
      agent_id: j.assigned_agent_id || "",
      property_id: j.property_id || "",
      scheduled_date: j.scheduled_date,
      scheduled_time: j.scheduled_time,
      status: j.status === "unscheduled" ? "scheduled" : j.status === "complete" ? "completed" : j.status,
      visit_type: j.job_type,
      route_order: j.route_order ?? 9999,
      notes: j.notes,
      locations:
        j.locations ||
        (j.customers?.address
          ? {
              id: null,
              name: j.customers.name || null,
              address: j.customers.address,
              city: j.customers.city || null,
              state: j.customers.state || null,
              zip: j.customers.zip || null,
              lat: null,
              lng: null,
              customers: { name: j.customers.name },
            }
          : null),
      _isJob: true,
      _jobTitle: j.title,
      _customerName: j.customers?.name || j.locations?.customers?.name || null,
    })) as unknown as VisitWithLocation[];
  };

  const mapRequestsToVisits = (reqData: any[] | null): VisitWithLocation[] => {
    return (reqData || []).map((r: any) => {
      // Address hierarchy: work-order override → linked property → customer/lead address
      const ov = r.location_override as any;
      const cust = r.customers as any;
      const resolvedLocation =
        (ov && ov.address
          ? {
              id: r.property_id || null,
              name: ov.name || cust?.name || null,
              address: ov.address,
              city: ov.city || null,
              state: ov.state || null,
              zip: ov.zip || null,
              lat: typeof ov.lat === "number" ? ov.lat : null,
              lng: typeof ov.lng === "number" ? ov.lng : null,
              customers: cust ? { name: cust.name } : null,
            }
          : null) ||
        r.locations ||
        (cust?.address
          ? {
              id: null,
              name: cust.name || null,
              address: cust.address,
              city: cust.city || null,
              state: cust.state || null,
              zip: cust.zip || null,
              lat: null,
              lng: null,
              customers: { name: cust.name },
            }
          : null);
      return {
      id: `request-${r.id}`,
      agent_id: r.assigned_to || "",
      property_id: r.property_id || "",
      scheduled_date: r.scheduled_date,
      scheduled_time: r.scheduled_time,
      status:
        r.status === "new"
          ? "scheduled"
          : r.status === "assessment_complete" || r.status === "converted"
            ? "completed"
            : r.status,
      visit_type: r.work_order_type || "service_call",
      route_order: r.route_order ?? 9998,
      notes: r.description || null,
      locations: resolvedLocation,
      _isRequest: true,
      _requestTitle: r.title,
      _requestDescription: r.description || null,
      _customerName: r.customers?.name || r.locations?.customers?.name || null,
      };
    }) as unknown as VisitWithLocation[];
  };

  // Tiebreak on the raw record id (prefixes stripped) so the dashboard, the
  // mobile route list and the map all resolve tied route_order values the
  // same way and show identical stop numbers.
  const rawStopId = (id: string) => String(id).replace(/^(job|request|visit)-/, "");
  const sortStops = (stops: VisitWithLocation[]): VisitWithLocation[] =>
    [...stops].sort(
      (a, b) =>
        ((a.route_order ?? 9999) - (b.route_order ?? 9999)) ||
        rawStopId(a.id).localeCompare(rawStopId(b.id))
    );

  // Fetch visits + jobs for the selected date
  const loadVisits = useCallback(async () => {
    if (!user || authLoading || routeAccessLoading) return;
    const requestId = ++visitsRequestSeq.current;
    const cacheKey = `route-dash-${ROUTE_CACHE_VERSION}-day-${dateStr}-visible-${user.id}`;
    // Hydrate from cache immediately so the page paints even with no signal
    // Always paint the latest saved route first. A weak connection often still
    // reports navigator.onLine=true, so a five-minute TTL caused a blank spinner
    // while the refresh request struggled. The live request below still runs.
    const cached = cacheGet<VisitWithLocation[]>(cacheKey, { ttlMs: 7 * 24 * 60 * 60 * 1000 });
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

    // These three reads ARE the day board, and all three were unpaged, so each
    // stopped at PostgREST's 1000 rows with a 200 and no warning. MEASURED
    // 2026-08-26 across every tenant: the busiest single day is 318
    // non-cancelled visits, 6 jobs and 0 assigned work orders, and no day
    // anywhere is over 900 — so the board is complete today and no number on
    // screen moves. It stays complete until one big tenant or one heavy
    // catch-up day, and the failure then is a dispatcher working a day board
    // that is quietly missing stops.
    //
    // route_order is not a paging key — it repeats within a day and is null on
    // plenty of rows — so `id` is the unique tie-break range paging needs. The
    // server order is otherwise irrelevant: sortStops() re-sorts the combined
    // list before any of it renders.
    const readVisits = pagedRead<any>((from, to) =>
      supabase
        .from("visits")
        .select(ROUTE_VISIT_SELECT)
        .eq("scheduled_date", dateStr)
        // Cancelled stops are not work: counting them inflated the day totals and
        // the completion percentage, and surfaced stops for deactivated techs.
        .neq("status", "cancelled")
        .order("route_order", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to));

    const readJobs = pagedRead<any>((from, to) =>
      supabase
        .from("jobs")
        .select("*, customers(name, address, city, state, zip), " + LOCATION_EMBED)
        .eq("scheduled_date", dateStr)
        // `jobs` is SOFT-deleted: the row survives with `deleted_at` set, and
        // status is untouched, so status alone never fences the trash out. This
        // read IS the day board a dispatcher assigns from and a tech drives, so
        // a trashed job here is work somebody actually goes and does. The board
        // has no trash view of its own -- Trash lives on /jobs -- so the filter
        // is unconditional.
        .is("deleted_at", null)
        .in("status", ["unscheduled", "scheduled", "in_progress", "complete"])
        .order("id", { ascending: true })
        .range(from, to));

    const readRequests = pagedRead<any>((from, to) =>
      supabase
        .from("work_orders")
        .select("id, title, work_order_type, status, scheduled_date, scheduled_time, route_order, property_id, assigned_to, description, location_override, customers(name, address, city, state, zip), " + LOCATION_EMBED)
        .eq("scheduled_date", dateStr)
        .not("status", "in", "(closed,cancelled)")
        .not("assigned_to", "is", null)
        .order("id", { ascending: true })
        .range(from, to));

    const visitsRaced = await raceTimeout(readVisits(), 8000);
    if (requestId !== visitsRequestSeq.current) return;
    if ((visitsRaced as any).__timeout) { setLoading(false); return; }
    const { data, error } = visitsRaced as any;
    if (error) { console.error(error); setLoading(false); return; }

    // The embed returns the raw nickname; the view used to fold in the street
    // line, and the stop card still expects one `name` either way.
    const visitsForRender = resolveLocationNames((data || []) as any[]);
    const initialCombined = sortStops(visitsForRender as unknown as VisitWithLocation[]);
    visitsForRender.forEach(cacheVisitDetail);
    setAllDayVisits(initialCombined);
    cacheSet(cacheKey, initialCombined);

    const [jobsResult, requestsResult] = await Promise.allSettled([
      raceTimeout(readJobs(), 4000),
      raceTimeout(readRequests(), 4000),
    ]);
    if (requestId !== visitsRequestSeq.current) return;

    const jobsRes = jobsResult.status === "fulfilled" && !(jobsResult.value as any).__timeout ? jobsResult.value as any : null;
    const reqRes = requestsResult.status === "fulfilled" && !(requestsResult.value as any).__timeout ? requestsResult.value as any : null;
    if (jobsRes?.error) console.warn("Route dashboard work orders failed to load", jobsRes.error);
    if (reqRes?.error) console.warn("Route dashboard requests failed to load", reqRes.error);
    // A partial refresh must not erase cached jobs/work orders. If either
    // secondary request times out, retain that record type from the cache.
    const cachedJobs = (cached?.data || []).filter((v) => (v as any)._isJob);
    const cachedRequests = (cached?.data || []).filter((v) => (v as any)._isRequest);
    const jobsData = jobsRes?.error || !jobsRes ? null : resolveLocationNames(jobsRes.data || []);
    const requestsData = reqRes?.error || !reqRes ? null : resolveLocationNames(reqRes.data || []);

    // Visits are materialized server-side (materialize_route_visits). The dashboard
    // is read-only and must never create visits, or cancelled stops reappear.
    const filteredVisits = visitsForRender;
    const jobsAsVisits = jobsData === null ? cachedJobs : mapJobsToVisits(jobsData);
    const requestsAsVisits = requestsData === null ? cachedRequests : mapRequestsToVisits(requestsData);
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
        // Work orders MUST be included too: this cache is what TechRouteDetail
        // loads offline, and writing visits+jobs only made request stops vanish
        // from a tech's offline route after a manager scrolled the dashboard.
        for (const r of (requestsData || []) as any[]) {
          const aid = r.assigned_to ?? r.assigned_agent_id;
          if (!aid) continue;
          if (!byTech.has(aid)) byTech.set(aid, []);
          byTech.get(aid)!.push({ ...r, _isRequest: true });
        }
        for (const [techId, items] of byTech.entries()) {
          const techName = techsRef.current.find((t) => t.user_id === techId)?.full_name || "Technician";
          const stops = items.map((it: any) => {
            const isJob = !!it._isJob;
            const isRequest = !!it._isRequest;
            return {
              id: it.id,
            locationName: it.customers?.name || it.locations?.customers?.name || it.locations?.name || it.title || "Unknown",
              address: it.locations?.address || "",
              status: it.status,
              locationId: it.property_id || "",
              routeOrder: it.route_order ?? (isJob ? 9999 : isRequest ? 9998 : 999),
              startedAt: it.started_at ?? null,
              completedAt: it.completed_at ?? null,
              scheduledTime: it.scheduled_time ?? null,
              isJob,
              isRequest,
              requestType: isRequest ? it.work_order_type : undefined,
              description: isRequest ? (it.description ?? null) : undefined,
              visitType: !isJob && !isRequest ? it.visit_type : undefined,
              jobType: isJob ? (VISIT_TYPE_LABELS[it.job_type] || it.job_type) : undefined,
              jobId: it.job_id ?? undefined,
              gpsVerified: it.gps_verified ?? null,
              lat: it.locations?.lat ?? null,
              lng: it.locations?.lng ?? null,
              city: it.locations?.city ?? null,
              state: it.locations?.state ?? null,
              zip: it.locations?.zip ?? null,
            };
          }).sort((a: any, b: any) => a.routeOrder - b.routeOrder || String(a.id).localeCompare(String(b.id)));
          cacheSet(`tech-route-${ROUTE_CACHE_VERSION}-${techId}-${dateStr}`, { techName, stops }, techId);
        }
      } catch (e) { /* non-fatal */ }
    }

    setLoading(false);
  }, [dateStr, user, authLoading, routeAccessLoading, canViewAllRoutes]);

  useEffect(() => { if (user && !authLoading && !routeAccessLoading) loadVisits(); }, [loadVisits, user, authLoading, routeAccessLoading]);

  // Filter visits for the selected tech -- or show everyone when none is picked.
  //
  // This used to be `if (selectedTechId) { ... }` with no else, so a null
  // selection never called setVisits at all and the board sat empty. Combined
  // with the auto-select in loadTechs, "all technicians" was both unreachable
  // AND would have rendered nothing had it been reached.
  useEffect(() => {
    setVisits(
      selectedTechId
        ? allDayVisits.filter((v) => v.agent_id === selectedTechId)
        : allDayVisits,
    );
  }, [selectedTechId, allDayVisits]);

  // Unscheduled locations — keyed by week, not by every visit mutation.
  const weekKey = useMemo(() => {
    const d = selectedDate.getDay();
    const ws = new Date(selectedDate);
    ws.setDate(selectedDate.getDate() - d);
    return toDateOnlyString(ws);
  }, [selectedDate]);

  useEffect(() => {
    let cancelled = false;
    async function loadUnscheduled() {
      const weekStart = new Date(weekKey + "T00:00:00");
      const weekEnd = new Date(weekStart);
      weekEnd.setDate(weekStart.getDate() + 6);
      const weekEndStr = toDateOnlyString(weekEnd);

      // Paged — PostgREST caps at 1000 rows, which would silently hide pools
      // or make already-scheduled ones look unscheduled.
      //
      // Both queries now carry `.order("id")`. paginateAll fetches pages
      // concurrently, and an unordered `range()` is only ever "some 1000 rows
      // in whatever order the planner picked" -- overlapping requests made that
      // a real risk of a pool appearing on two pages while another appeared on
      // none. The id is unique, so the window is closed.
      //
      // The locations select was `*`: 33 columns per row, 1420 rows, to render
      // a name, an address, a regular day and a frequency badge. It asks for
      // what the bin prints and what handleDirectAssign needs to write.
      //
      // The owning customer's name is fetched BESIDE the pools rather than
      // embedded in them. That embed was this page's tail: MEASURED at 1178ms
      // for the two pages of 1420 pools against 949ms for the same pools
      // without it, while the whole 1503-row id/name list is 241ms on its own
      // and rides along in the same wave. locations is already the slowest
      // table here -- 569ms just to return 1000 bare ids where customers takes
      // 240ms -- so it is the last table worth asking to carry a join.
      const [allLocs, weekVisits, customerNames] = await Promise.all([
        paginateAll<any>((from, to) =>
          supabase
            // Stays on the view rather than `properties`: the regular-day and
            // frequency badges are day_of_week and visit_frequency, which the
            // view's route_assignment and service_agreement laterals produce.
            .from("locations")
            .select("id, name, address, city, state, zip, day_of_week, visit_frequency, customer_id")
            .eq("active", true)
            .order("id", { ascending: true })
            .range(from, to)
        ),
        paginateAll<any>((from, to) =>
          supabase
            .from("visits")
            .select("property_id")
            .gte("scheduled_date", weekKey)
            .lte("scheduled_date", weekEndStr)
            .neq("status", "cancelled")
            .order("id", { ascending: true })
            .range(from, to)
        ),
        paginateAll<any>((from, to) =>
          supabase
            .from("customers")
            .select("id, name")
            .order("id", { ascending: true })
            .range(from, to)
        ),
      ]).catch((err) => {
        console.error("[RouteDashboard] unscheduled load failed", err);
        return [null, null, null] as any;
      });
      if (cancelled || !allLocs) return;
      const scheduledLocIds = new Set((weekVisits || []).map((v: any) => v.property_id));
      const customerNameById = new Map<string, string>(
        (customerNames || []).map((c: any) => [c.id as string, c.name as string]),
      );
      setUnscheduledLocations(
        allLocs
          .filter((l: any) => !scheduledLocIds.has(l.id))
          // Re-shaped to the `customers: { name }` the bin's card and its
          // search box already read, so only the fetch changed.
          .map((l: any) => ({
            ...l,
            customers: l.customer_id ? { name: customerNameById.get(l.customer_id) ?? null } : null,
          })),
      );
    }
    loadUnscheduled();
    return () => { cancelled = true; };
  }, [weekKey, unscheduledTick]);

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
      .on("postgres_changes", { event: "*", schema: "public", table: "work_orders", filter: `scheduled_date=eq.${dateStr}` }, () => {
        if (!isReorderingRef.current) loadVisits();
      })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [dateStr, loadVisits]);

  // Drag and drop handler
  const handleDragEnd = async (event: DragEndEvent) => {
    // The handles are already inert without the right; this keeps a drop that
    // slipped through (a role that changed mid-drag) from writing anything.
    if (!canReorderStops) return;
    const { active, over } = event;
    if (!over || active.id === over.id) return;

    const oldIndex = visits.findIndex((v) => v.id === active.id);
    const newIndex = visits.findIndex((v) => v.id === over.id);
    if (oldIndex === -1 || newIndex === -1) return;

    // Completed stops are locked in: they can't be dragged, and no active stop
    // can land before or between them — only after the last completed stop.
    let lastCompletedIndex = -1;
    visits.forEach((v, i) => { if (v.status === "completed") lastCompletedIndex = i; });
    if (visits[oldIndex].status === "completed") {
      toast({ title: "Completed stops can't be moved" });
      return;
    }
    if (newIndex <= lastCompletedIndex) {
      toast({ title: "Can't move a stop before or between completed ones" });
      return;
    }

    const reordered = arrayMove(visits, oldIndex, newIndex);
    isReorderingRef.current = true;
    setVisits(reordered);
    // Optimistically patch the parent list too so a realtime ping doesn't clobber it.
    setAllDayVisits((curr) => {
      const orderMap = new Map(reordered.map((v, i) => [v.id, i]));
      return curr
        .map((v) => (orderMap.has(v.id) ? { ...v, route_order: orderMap.get(v.id)! } : v))
        .sort((a, b) => (a.route_order ?? 9999) - (b.route_order ?? 9999));
    });

    // Save one shared order across visits, jobs, and work orders. Each write
    // asks for its row back: a write the role fence refuses returns no error
    // and no row, and only the row count tells it apart from a save.
    const updates = reordered.map((v, i) => {
      if ((v as any)._isJob) {
        // Trashed jobs no longer reach this list, but a board loaded before the
        // delete still holds the old row; refuse to write route_order onto it.
        return supabase.from("jobs").update({ route_order: i }).eq("id", String(v.id).replace(/^job-/, "")).is("deleted_at", null).select("id");
      }
      if ((v as any)._isRequest) {
        return supabase.from("work_orders").update({ route_order: i }).eq("id", String(v.id).replace(/^request-/, "")).select("id");
      }
      return supabase.from("visits").update({ route_order: i }).eq("id", v.id).select("id");
    });
    const results = await Promise.all(updates);
    const problem = routeOrderSaveProblem(results);
    if (problem) {
      toast({ title: "Couldn't save route order", description: problem, variant: "destructive" });
      isReorderingRef.current = false;
      await loadVisits();
      return;
    }
    await loadVisits();
    isReorderingRef.current = false;
    toast({ title: "Route order updated" });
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
    // Collect linked location_photos BEFORE delete (visit_id is SET NULL on cascade).
    //
    // DANGEROUS shape, and the reason this one aborts rather than logging: this
    // read is the ONLY chance to learn which photos belong to the visit. Once
    // the delete below runs, visit_id is SET NULL and the link is gone forever.
    // Unbound, a failed read gave linkedPhotos:null -> photoIds:[] -> the
    // soft-delete below was skipped, and the photo rows survived with no visit
    // and no tombstone: precisely the orphaned rows rendering broken images
    // that the comment further down says were fixed. An empty list here is
    // indistinguishable from "this stop had no photos", so the delete does not
    // proceed on one we are not sure about.
    /* soft-delete-ok: soft-deleting an already-trashed photo is idempotent, while excluding them would leave exactly the orphans this block exists to prevent */
    const { data: linkedPhotos, error: linkedPhotosErr } = await supabase
      .from("location_photos")
      .select("id")
      .eq("visit_id", visitId);
    if (linkedPhotosErr) {
      setAllDayVisits(prev);
      toast({
        title: "Could not remove stop",
        description: "Its photos could not be read, and removing it would orphan them.",
        variant: "destructive",
      });
      return;
    }
    const { error } = await supabase.from("visits").delete().eq("id", visitId);
    if (error) {
      setAllDayVisits(prev);
      toast({ title: "Error", variant: "destructive" });
      return;
    }
    // Soft-delete the linked photo rows instead of deleting storage objects:
    // hard-deleting bytes left live rows behind that rendered broken images in
    // every gallery. Soft-delete keeps rows consistent and reversible.
    const photoIds = (linkedPhotos || []).map((p: any) => p.id).filter(Boolean);
    if (photoIds.length) {
      const { softDeletePhotos } = await import("@/lib/photo-trash");
      const userId = user?.id ?? null;
      softDeletePhotos(photoIds, userId).then(({ error: delErr }) => {
        if (delErr) console.error("Failed to hide removed stop's photos:", delErr);
      });
    }
    // Removing a stop frees the pool up for the week again.
    setUnscheduledTick((t) => t + 1);
    toast({ title: "Stop removed" });
  };

  // Direct assign location to selected tech (no dialog)
  const handleDirectAssign = async (loc: any, recurring: boolean, techId?: string) => {
    const assignTechId = techId || selectedTechId;
    if (!assignTechId) {
      toast({ title: "Choose a technician first", variant: "destructive" });
      return;
    }

    // Optimistically remove from unscheduled bin so the UI updates immediately.
    setUnscheduledLocations((curr) => curr.filter((l) => l.id !== loc.id));

    // Set only on the recurring path, where the series is upserted and some of
    // it may be absorbed by an existing booking.
    let scheduled: { written: number; intended: number } | null = null;

    if (recurring) {
      const dayOfWeek = loc.day_of_week ?? selectedDate.getDay();
      const frequency = loc.visit_frequency || "weekly_maintenance";
      const anchorDateStr = format(selectedDate, "yyyy-MM-dd");
      const { data: assignment, error: assignmentError } = await supabase
        .from("route_assignments")
        .insert({
          property_id: loc.id,
          agent_id: assignTechId,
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
          agent_id: assignTechId,
          route_assignment_id: assignment?.id ?? null,
          scheduled_date: format(d, "yyyy-MM-dd"),
          visit_type: frequency,
          route_order: visits.length,
        });
      }
      const uniqueDates = new Map<string, any>();
      inserts.forEach(i => uniqueDates.set(i.scheduled_date, i));
      const uniqueInserts = Array.from(uniqueDates.values());

      // The collision has to be found BEFORE the insert. PostgREST cannot
      // express the ON CONFLICT this needs.
      //
      // The old comment here claimed that dropping the onConflict target makes
      // PostgREST emit an untargeted ON CONFLICT DO NOTHING that absorbs either
      // unique key. MEASURED against this database, through the app's own
      // session, it does not: `Prefer: resolution=ignore-duplicates` with no
      // `on_conflict` parameter targets the PRIMARY KEY alone.
      //   * all-new rows                      -> 201, every row returned
      //   * a row carrying a duplicate id      -> 201, zero rows returned
      //   * a row hitting visits_assignment_date_uk        -> 409 / 23505
      //   * a row hitting visits_one_live_per_property_date -> 409 / 23505
      // Both partial indexes therefore reject the WHOLE batch, and 51 free
      // dates were being thrown away because the 52nd was taken -- after the
      // route_assignment row had already been written, leaving an assignment
      // with no visits behind it.
      //
      // So ask which dates are already live for this pool, insert only the
      // rest, and count what came back. Only the property/date key needs
      // asking about: the route_assignment row was created a few lines up, so
      // nothing can be pointing at it yet. The filter mirrors that index's
      // predicate exactly -- status <> 'cancelled' AND job_id IS NULL.
      const { data: booked, error: bookedErr } = await supabase
        .from("visits")
        .select("scheduled_date")
        .eq("property_id", loc.id)
        .in("scheduled_date", uniqueInserts.map((r) => r.scheduled_date))
        .neq("status", "cancelled")
        .is("job_id", null);
      if (bookedErr) {
        toast({ title: "Error", description: bookedErr.message, variant: "destructive" });
        setUnscheduledLocations((curr) => (curr.find((l) => l.id === loc.id) ? curr : [loc, ...curr]));
        return;
      }
      const taken = new Set((booked || []).map((r: any) => r.scheduled_date as string));
      const free = uniqueInserts.filter((r) => !taken.has(r.scheduled_date));

      let written = 0;
      for (let i = 0; i < free.length; i += 50) {
        const batch = free.slice(i, i + 50);
        const { data: landed, error } = await supabase.from("visits").insert(batch).select("id");
        if (error) {
          // 23505 here means another dispatcher claimed one of these dates
          // between the read above and this write. Stop and report the split
          // rather than dressing a race up as a failure of the whole assign.
          if ((error as any).code !== "23505") {
            toast({ title: "Error", description: error.message, variant: "destructive" });
            setUnscheduledLocations((curr) => (curr.find((l) => l.id === loc.id) ? curr : [loc, ...curr]));
            return;
          }
          break;
        }
        written += landed?.length ?? 0;
      }
      scheduled = { written, intended: uniqueInserts.length };
    } else {
      const { error } = await supabase.from("visits").insert({
        property_id: loc.id,
        agent_id: assignTechId,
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

    if (scheduled && scheduled.written < scheduled.intended) {
      // The dispatcher needs the shortfall, not a success toast that covers it:
      // the dates that collided are already on someone's route and were left
      // exactly as they were.
      const alreadyBooked = scheduled.intended - scheduled.written;
      toast({
        title: `Scheduled ${scheduled.written} of ${scheduled.intended} visits`,
        description: `${alreadyBooked} date${alreadyBooked === 1 ? " was" : "s were"} already booked for this pool and left unchanged.`,
        variant: scheduled.written === 0 ? "destructive" : undefined,
      });
    } else {
      toast({ title: `Assigned to route${recurring ? " (recurring + permanent)" : ""}` });
    }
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
            supabase.from("properties").update({ latitude: geo.lat, longitude: geo.lng }).eq("id", v.property_id)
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

    // Persist per entity kind — job/request ids written against `visits`
    // matched zero rows silently and the order snapped back after reload. The
    // rows come back for the same reason as the manual reorder's: a write that
    // matched nothing, or that the role fence refused, is not a save.
    const updates = final.map((v, i) => {
      if ((v as any)._isJob) {
        // Same fence as the manual reorder above: never write onto a trashed job.
        return supabase.from("jobs").update({ route_order: i }).eq("id", String(v.id).replace(/^job-/, "")).is("deleted_at", null).select("id");
      }
      if ((v as any)._isRequest) {
        return supabase.from("work_orders").update({ route_order: i }).eq("id", String(v.id).replace(/^request-/, "")).select("id");
      }
      return supabase.from("visits").update({ route_order: i }).eq("id", v.id).eq("agent_id", selectedTechId).eq("scheduled_date", dateStr).select("id");
    });
    let failedMsg: string | null = null;
    try {
      const results = await Promise.all(updates);
      failedMsg = routeOrderSaveProblem(results);
    } catch (err) {
      failedMsg = err instanceof Error ? err.message : "Please try again.";
    }

    setOptimizing(false);
    if (failedMsg) {
      toast({ title: "Optimize partially failed", description: failedMsg, variant: "destructive" });
      await loadVisits();
      return;
    }
    await loadVisits();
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
    () => techs.filter((tech) => allDayVisits.some((visit) => visit.agent_id === tech.user_id)),
    [techs, allDayVisits]
  );

  useEffect(() => {
    if (!canViewAllRoutes || loading) return;
    if (activeTechs.length === 0) {
      setExpandedTechIds(new Set());
      return;
    }
    // Keep the technician the user explicitly selected pinned while route data
    // refreshes. Visits, jobs, and work orders arrive in separate batches, so
    // briefly falling out of activeTechs must not jump the screen to another tech.
    // But an auto-picked tech (alphabetical first, often with zero stops) must
    // follow the day: otherwise changing the date shows an empty route while
    // other techs clearly have work.
    setSelectedTechId((current) => {
      // null now means "all technicians" for anyone allowed to see them, so it
      // must be preserved rather than read as "nothing picked yet".
      if (!current) return canViewAllRoutes ? null : activeTechs[0].user_id;
      if (techSelectedByUserRef.current) return current;
      return activeTechs.some((tech) => tech.user_id === current) ? current : activeTechs[0].user_id;
    });
    setExpandedTechIds((current) => {
      const valid = new Set(
        Array.from(current).filter((id) => activeTechs.some((tech) => tech.user_id === id))
      );
      return valid.size === current.size ? current : valid;
    });
  }, [activeTechs, canViewAllRoutes, loading]);

  // Next stop for mobile action bar
  const nextStop = visits.find((v) => v.status === "in_progress") || visits.find((v) => v.status === "scheduled");
  const nextStopAddress = fullAddress(nextStop?.locations);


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
    const pool = [...visits, ...allDayVisits];
    const missing = pool.filter(
      (v) =>
        v.locations &&
        v.locations.address &&
        (v.locations.lat == null || v.locations.lng == null) &&
        !geocodingRef.current.has(v.locations.id || v.id)
    );
    if (missing.length === 0) return;

    // Dedup by location id and cap per pass to respect API quotas
    const seen = new Set<string>();
    const batch = missing.filter((v) => {
      const id = v.locations!.id || v.id;
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    }).slice(0, 25);

    let cancelled = false;
    (async () => {
      for (const v of batch) {
        const loc = v.locations!;
        const key = loc.id || v.id;
        geocodingRef.current.add(key);
        const fullAddr = [fullAddress(loc), "USA"].filter(Boolean).join(", ");
        try {
          const browserResult = mapKey
            ? await geocodeAddressInBrowser(fullAddr, mapKey)
            : null;
          const result = browserResult || await geocodeAddress(fullAddr);
          if (cancelled) {
            geocodingRef.current.delete(key);
            return;
          }
          if (!result?.lat || !result?.lng) {
            // A Maps loader race or temporary network failure must not prevent
            // this stop from being retried on the next render.
            geocodingRef.current.delete(key);
            continue;
          }
          if (loc.id) {
            const { error: coordErr } = await supabase
              .from("properties")
              .update({ latitude: result.lat, longitude: result.lng })
              .eq("id", loc.id);
            if (coordErr) {
              // Let the next render retry this stop instead of leaving the key
              // in the in-flight set with nothing written.
              console.error("RouteDashboard: could not persist geocoded coords", coordErr);
              geocodingRef.current.delete(key);
              continue;
            }
          } else if (String(v.id).startsWith("request-")) {
            // Work order without a linked property: persist coords on the override
            const reqId = String(v.id).replace("request-", "");
            // DANGEROUS shape. `prev` is READ-MODIFY-WRITTEN into the same
            // jsonb column below. Unbound, a failed read gave reqRow:null,
            // `|| {}` turned that into an empty object, and the update then
            // wrote an override built from nothing but this render's `loc` --
            // silently DISCARDING every other key the column held. A value
            // derived from a read that failed must never reach a write.
            const { data: reqRow, error: reqRowErr } = await supabase
              .from("work_orders")
              .select("location_override")
              .eq("id", reqId)
              .maybeSingle();
            if (reqRowErr) {
              console.error("RouteDashboard: could not read work order override", reqRowErr);
              geocodingRef.current.delete(key);
              continue;
            }
            const prev = (reqRow?.location_override as any) || {};
            const { error: overrideErr } = await supabase
              .from("work_orders")
              .update({
                location_override: {
                  ...prev,
                  name: prev.name ?? loc.name ?? null,
                  address: prev.address ?? loc.address,
                  city: prev.city ?? loc.city ?? null,
                  state: prev.state ?? loc.state ?? null,
                  zip: prev.zip ?? loc.zip ?? null,
                  lat: result.lat,
                  lng: result.lng,
                },
              })
              .eq("id", reqId);
            if (overrideErr) {
              console.error("RouteDashboard: could not persist work order coords", overrideErr);
              geocodingRef.current.delete(key);
              continue;
            }
          }
          if (cancelled) {
            geocodingRef.current.delete(key);
            return;
          }
          const apply = (list: VisitWithLocation[]) =>
            list.map((row) =>
              (loc.id ? row.locations?.id === loc.id : row.id === v.id)
                ? { ...row, locations: { ...row.locations, lat: result.lat, lng: result.lng } }
                : row
            );
          setVisits((prev) => apply(prev));
          setAllDayVisits((prev) => apply(prev));
        } catch (err) {
          geocodingRef.current.delete(key);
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
          <div className="mt-2 flex items-center justify-center gap-0.5">
            <button
              onClick={() => setSelectedDate((d) => addDays(d, -7))}
              title="Previous week"
              aria-label="Previous week"
              className="p-1.5 rounded-lg hover:bg-muted min-h-[44px] w-8 flex items-center justify-center shrink-0"
            >
              <ChevronLeft className="h-4 w-4" strokeWidth={2.5} />
            </button>
            <div className="flex gap-1 overflow-x-auto no-scrollbar">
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
            <button
              onClick={() => setSelectedDate((d) => addDays(d, 7))}
              title="Next week"
              aria-label="Next week"
              className="p-1.5 rounded-lg hover:bg-muted min-h-[44px] w-8 flex items-center justify-center shrink-0"
            >
              <ChevronRight className="h-4 w-4" strokeWidth={2.5} />
            </button>
          </div>
        </div>
      </div>

      {/* ─── MOBILE STOP LIST ─────────────────────────────────── */}
      <PullToRefresh onRefresh={loadVisits} className="md:hidden">
      <div className="pb-28 pt-3 px-3 space-y-2">
        {canEditRoute && visits.length > 0 && (
          <div className="flex items-center justify-between gap-2 rounded-xl glass-panel px-3 py-2">
            <span className="text-xs font-semibold text-muted-foreground">
              {selectMode ? `${selectedStopIds.size} selected` : "Bulk move stops"}
            </span>
            <div className="flex items-center gap-2">
              {selectMode && (
                <Button size="sm" disabled={selectedStopIds.size === 0} onClick={() => setBulkMoveOpen(true)}>
                  Move
                </Button>
              )}
              <Button size="sm" variant="outline" onClick={toggleSelectMode}>
                {selectMode ? "Cancel" : "Select"}
              </Button>
            </div>
          </div>
        )}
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
              selectMode={selectMode}
              selected={selectedStopIds.has(visit.id)}
              onToggleSelect={toggleStopSelected}
              onClick={(v) => {
                if ((v as any)._isRequest) return navigate(`/requests/${String(v.id).replace(/^request-/, "")}`);
                if ((v as any)._isJob) return navigate(`/jobs/${String(v.id).replace(/^job-/, "")}`);
                setDrawerStop(v);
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
              href={getNavigationUrl(nextStopAddress)} onClick={(e) => openNavigation(nextStopAddress, e)}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center justify-center gap-2 w-full rounded-2xl bg-primary text-primary-foreground font-semibold text-sm min-h-[52px] shadow-md active:opacity-90 transition-opacity"
            >
              <Navigation className="h-4 w-4" strokeWidth={2.5} />
              {nextStop.status === "in_progress" ? "Continue Route" : "Start Route"}
            </a>
          ) : completed === total && total > 0 ? (
            <div className="flex items-center justify-center gap-2 w-full rounded-2xl bg-primary text-white font-semibold text-sm min-h-[52px]">
              <CheckCircle2 className="h-4 w-4" strokeWidth={2.5} /> Route Complete!
            </div>
          ) : null}
        </div>
      )}

      {/* ─── DESKTOP LAYOUT ───────────────────────────────────── */}
      <div className="hidden md:block">
      <div className="w-full px-4 pb-20 pt-4">
        {/* Page title: same card as Schedule and the Lead Pipeline */}
        <div className="rounded-2xl glass-panel overflow-hidden mb-4">
          <div className="bg-card px-4 py-5 flex items-center justify-between gap-3 flex-wrap">
            <div className="min-w-0">
              <h1 className="font-display text-2xl font-bold text-heading tracking-normal truncate">Route Dashboard</h1>
              <p className="text-sm text-muted-foreground mt-0.5">Live view of every technician's day</p>
            </div>
            {canEditRoute && (
              <Button onClick={() => navigate("/routes/assignments")} title="Manage route assignments" className="gap-2 shrink-0 font-semibold">
                <Settings2 className="h-4 w-4" /> Manage assignments
              </Button>
            )}
          </div>
        </div>

        {/* Gradient banner card: day nav + calendar */}
        <div className="glass-panel rounded-2xl px-4 py-3">
          {/* Single row: selected date · week nav · actions */}
          <div className="flex items-center gap-3">
            <span className="text-sm font-semibold text-foreground whitespace-nowrap">
              {format(selectedDate, "EEE, MMM do, yyyy")}
            </span>
            <div className="flex items-center gap-1.5 mx-auto">
            <button
              onClick={() => setSelectedDate((d) => addDays(d, -7))}
              className="p-2 rounded-xl bg-muted border border-border text-foreground hover:bg-accent transition-colors shrink-0"
              title="Previous week"
              aria-label="Previous week"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <div className="flex gap-1.5 overflow-x-auto">
              {weekDays.map((d) => {
                const active = isSameDay(d, selectedDate);
                return (
                  <button
                    key={d.toISOString()}
                    onClick={() => setSelectedDate(d)}
                    className={`flex flex-col items-center px-3 py-1 rounded-xl text-xs font-semibold transition-all min-w-[48px] border ${
                      active
                        ? "bg-primary text-primary-foreground border-primary shadow-sm"
                        : "bg-muted text-muted-foreground border-border hover:bg-accent hover:text-foreground"
                    }`}
                  >
                    <span className="opacity-90">{format(d, "EEE")}</span>
                    <span className="text-sm font-extrabold leading-tight">{format(d, "d")}</span>
                  </button>
                );
              })}
            </div>
            <button
              onClick={() => setSelectedDate((d) => addDays(d, 7))}
              className="p-2 rounded-xl bg-muted border border-border text-foreground hover:bg-accent transition-colors shrink-0"
              title="Next week"
              aria-label="Next week"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
            </div>

            {/* Actions */}
            <div className="flex items-center gap-2 shrink-0">
              <button
                onClick={() => setSelectedDate(new Date())}
                className="h-8 px-3 rounded-lg text-xs font-semibold bg-primary text-primary-foreground hover:bg-sofi-blue-hover transition-colors"
              >
                Today
              </button>
              <Popover>
                <PopoverTrigger asChild>
                  <button
                    title="Pick a date"
                    aria-label="Pick a date"
                    className="h-8 w-9 inline-flex items-center justify-center rounded-lg bg-primary text-primary-foreground hover:bg-sofi-blue-hover transition-colors"
                  >
                    <CalendarIcon className="h-4 w-4" />
                  </button>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-0" align="end">
                  <Calendar
                    mode="single"
                    selected={selectedDate}
                    onSelect={(d) => d && setSelectedDate(d)}
                    initialFocus
                    className={cn("p-3 pointer-events-auto")}
                  />
                </PopoverContent>
              </Popover>
              <button
                onClick={() => loadVisits()}
                className="h-8 px-3 inline-flex items-center gap-1.5 rounded-lg text-xs font-semibold bg-primary text-primary-foreground hover:bg-sofi-blue-hover transition-colors"
              >
                <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} /> Refresh
              </button>
            </div>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 lg:grid-cols-[280px_minmax(340px,1fr)_minmax(0,1.6fr)] gap-4 items-start">
          <div className="rounded-2xl glass-panel overflow-hidden">
            <div className="bg-card border-b border-border px-4 py-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-bold text-foreground flex items-center gap-1.5 tracking-tight">
                  <Users className="h-4 w-4" strokeWidth={2.5} /> {canViewAllRoutes ? "Technicians" : "My Route"}
                </h2>
                {canViewAllRoutes && (
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedTechIds((prev) =>
                        prev.size >= activeTechs.length && activeTechs.length > 0
                          ? new Set()
                          : new Set(activeTechs.map((t) => t.user_id))
                      )
                    }
                    className="text-[11px] font-semibold text-primary bg-sofi-tile border border-transparent rounded-full px-2 py-0.5 hover:bg-accent transition-colors whitespace-nowrap"
                  >
                    {expandedTechIds.size >= activeTechs.length && activeTechs.length > 0 ? "Collapse all" : "Expand all"}
                  </button>
                )}
              </div>
              {canViewAllRoutes && (
                <span className="text-[11px] font-semibold text-muted-foreground bg-muted border border-border rounded-full px-2 py-0.5 inline-block">
                  {activeTechs.length} techs - {allDayVisits.length} stops
                </span>
              )}
            </div>
            <div className="p-3 space-y-2">

            {activeTechs.length === 0 && !loading && (
              <p className="text-xs text-muted-foreground text-center py-4">No active routes for this day</p>
            )}

            {/* Everyone at once. Without this, picking a technician was a
                one-way door: null means "all", but nothing in the UI could set
                it back to null, so an owner was stuck on a single route for the
                rest of the session. Only shown to people allowed to see the
                whole crew -- a technician has exactly one route and does not
                need the option. */}
            {canViewAllRoutes && activeTechs.length > 1 && (
              <button
                type="button"
                onClick={() => {
                  techSelectedByUserRef.current = true;
                  setSelectedTechId(null);
                }}
                aria-pressed={selectedTechId === null}
                className={`w-full rounded-lg border p-3 text-left transition-colors ${
                  selectedTechId === null
                    ? "border-primary bg-primary/5"
                    : "border-transparent glass-panel hover:border-primary/30"
                }`}
              >
                <div className="flex items-center justify-between gap-3">
                  <span className="text-sm font-semibold text-foreground">All technicians</span>
                  <span className="text-xs tabular-nums text-muted-foreground">
                    {activeTechs.length} techs · {allDayVisits.length} stops
                  </span>
                </div>
              </button>
            )}

            {activeTechs.map((tech) => {
              const techVisits = allDayVisits.filter((v) => v.agent_id === tech.user_id);
              const techCompleted = techVisits.filter((v) => v.status === "completed").length;
              const techInProgress = techVisits.filter((v) => v.status === "in_progress").length;
              const techSkipped = techVisits.filter((v) => v.status === "skipped" || v.status === "cancelled").length;
              const techMissed = techVisits.filter((v) => isMissedVisit(v)).length;
              const techTotal = techVisits.length;
              const techRemaining = Math.max(techTotal - techCompleted - techSkipped - techMissed, 0);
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
              const isExpanded = expandedTechIds.has(tech.user_id);

              return (
                <div
                  key={tech.user_id}
                  className={`w-full rounded-lg border transition-colors ${
                    isSelected ? "border-primary bg-primary/5" : "border-transparent glass-panel hover:border-primary/30"
                  }`}
                >
                  <button
                    onClick={() => {
                      techSelectedByUserRef.current = true;
                      setSelectedTechId(tech.user_id);
                      setExpandedTechIds((prev) => {
                        const next = new Set(prev);
                        if (next.has(tech.user_id)) next.delete(tech.user_id);
                        else next.add(tech.user_id);
                        return next;
                      });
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
                          {techMissed > 0 && (
                            <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-red-100 text-red-700" title="Past-date stops never completed">
                              <AlertCircle className="h-2.5 w-2.5" strokeWidth={2.5} /> {techMissed} missed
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
                      {isAdmin && (
                        <Button
                          size="sm"
                          variant="outline"
                          className="mb-2 h-8 w-full justify-center text-xs"
                          onClick={() => setReassignTech({ user_id: tech.user_id, full_name: tech.full_name || "Unnamed", count: techVisits.filter(isMovableStop).length })}
                        >
                          <Users className="mr-1 h-3.5 w-3.5" strokeWidth={2.5} /> Reassign all stops
                        </Button>
                      )}
                      {techVisits.length === 0 ? (
                        <p className="text-xs text-muted-foreground py-1">No stops scheduled</p>
                      ) : (
                        techVisits.map((stop, idx) => {
                          const isJob = Boolean((stop as any)._isJob);
                          const typeLabel = isJob
                            ? (VISIT_TYPE_LABELS[stop.visit_type] || "Job")
                            : (VISIT_TYPE_LABELS[stop.visit_type] || "Maintenance");
                          const address = stop.locations?.address || "";
                          const name = isJob ? (stop as any)._jobTitle : (stop.locations?.name || "Unnamed");

                          return (
                            <button
                              key={stop.id}
                              onClick={() => {
                                techSelectedByUserRef.current = true;
                                setSelectedTechId(tech.user_id);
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
                                isJob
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
            <div className="mt-4 rounded-xl border border-dashed border-border bg-muted/10 p-3">
              <div className="mb-2">
                <h2 className="text-sm font-semibold text-foreground flex items-center gap-1.5">
                  <Package className="h-4 w-4 text-muted-foreground" strokeWidth={2.5} />
                  Pools not scheduled this week ({unscheduledLocations.length})
                </h2>
                <p className="text-[11px] text-muted-foreground mt-1 leading-snug">
                  These active pools have a regular route day but are not assigned on this 7-day week. Select a technician above, then click Assign to add them to a route.
                </p>
              </div>
              <div className="relative mb-2">
                <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground pointer-events-none" strokeWidth={2.5} />
                <Input
                  value={unscheduledQuery}
                  onChange={(e) => setUnscheduledQuery(e.target.value)}
                  placeholder="Search unscheduled pools..."
                  className="h-8 pl-8 text-xs bg-background"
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
                  <div className="max-h-60 overflow-y-auto space-y-2 pr-1">
                    {filtered.slice(0, 20).map((loc) => (
                      <UnscheduledCard key={loc.id} location={loc} selectedTechId={selectedTechId} techName={selectedTech?.full_name || null} techs={techs} onAssign={handleDirectAssign} />
                    ))}
                    {filtered.length === 0 && (
                      <p className="text-xs text-muted-foreground text-center py-4">
                        {q ? "No matches" : "All active pools are scheduled this week"}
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
            <div className="bg-card border-b border-border px-4 py-3 flex items-center justify-between gap-3 flex-wrap">
              <div className="min-w-0">
                <h2 className="text-sm font-bold text-foreground truncate tracking-tight">
                  {selectedTech ? `${selectedTech.full_name}'s Route` : "Route Stops"}
                </h2>
                {selectedTech && (
                  <div className="flex items-center gap-2 mt-1">
                    <span className="text-[11px] font-medium text-muted-foreground">{total} stops</span>
                    <div className="flex items-center gap-1.5">
                      <div className="h-1.5 w-20 rounded-full bg-muted overflow-hidden">
                        <div className="h-full rounded-full bg-[hsl(var(--aqua))] transition-all" style={{ width: `${progressPct}%` }} />
                      </div>
                      <span className="text-[11px] font-semibold text-foreground">{progressPct}%</span>
                    </div>
                    {inProgress > 0 && (
                      <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-muted border border-border text-foreground">
                        {inProgress} in progress
                      </span>
                    )}
                  </div>
                )}
              </div>
              {canEditRoute && visits.length > 0 && (
                <div className="flex items-center gap-2">
                  {selectMode && (
                    <>
                      <span className="text-[11px] font-semibold text-muted-foreground">{selectedStopIds.size} selected</span>
                      <button
                        onClick={() => setBulkMoveOpen(true)}
                        disabled={selectedStopIds.size === 0}
                        className="h-8 inline-flex items-center gap-1 px-3 rounded-full text-xs font-semibold bg-primary text-primary-foreground hover:bg-sofi-blue-hover disabled:opacity-50 transition-opacity"
                      >
                        <ArrowRight className="h-3.5 w-3.5" strokeWidth={2.5} /> Move
                      </button>
                    </>
                  )}
                  <button
                    onClick={toggleSelectMode}
                    className="h-8 inline-flex items-center gap-1 px-3 rounded-full text-xs font-semibold bg-muted border border-border text-foreground hover:bg-accent transition-colors"
                  >
                    {selectMode ? "Cancel" : "Select"}
                  </button>
                </div>
              )}
              {selectedTech && canEditRoute && (
                <button
                  onClick={optimizeRoute}
                  disabled={optimizing || visits.length < 2}
                  className="h-8 inline-flex items-center gap-1 px-3 rounded-full text-xs font-semibold bg-primary text-primary-foreground hover:bg-sofi-blue-hover disabled:opacity-50 transition-colors"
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
                          canReorder={canReorderStops}
                          selectMode={selectMode}
                          selected={selectedStopIds.has(visit.id)}
                          onToggleSelect={toggleStopSelected}
                          onStatusChange={handleStatusChange}
                          onRemove={handleRemoveVisit}
                          onClick={(v) => {
                            if ((v as any)._isRequest) return navigate(`/requests/${String(v.id).replace(/^request-/, "")}`);
                            if ((v as any)._isJob) return navigate(`/jobs/${String(v.id).replace(/^job-/, "")}`);
                            setDrawerStop(v);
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

      <BulkMoveStopsDialog
        open={bulkMoveOpen}
        onOpenChange={setBulkMoveOpen}
        stops={selectedStops as any}
        techs={techs}
        defaultDate={dateStr}
        onMoved={() => { setSelectedStopIds(new Set()); setSelectMode(false); loadVisits(); setUnscheduledTick((t) => t + 1); }}
      />

      <StopDetailsDrawer
        visit={drawerStop ? (withLegacyStopKey(drawerStop) as any) : null}
        open={Boolean(drawerStop)}
        onOpenChange={(o) => { if (!o) setDrawerStop(null); }}
        techName={techs.find((t) => t.user_id === drawerStop?.agent_id)?.full_name || null}
        onSaved={() => loadVisits()}
      />

      <ReassignTechDialog
        open={Boolean(reassignTech)}
        onOpenChange={(o) => { if (!o) setReassignTech(null); }}
        fromTech={reassignTech}
        techs={techs as any}
        dateStr={dateStr}
        stopCount={reassignTech?.count ?? 0}
        onReassigned={() => loadVisits()}
      />
    </div>
  );
}
