import { openNavigation, isIOSDevice, getNavigationUrl, getMultiStopNavigationUrl } from "@/lib/pool-data";
import { openExternal } from "@/lib/open-external";
import { markVisitNavigated } from "@/lib/visit-start";
import { isNative, nativePlatform } from "@/lib/native";
import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { Capacitor } from "@capacitor/core";
import { useNavigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
// react-google-maps/api's <GoogleMap> rendered a blank container on this
// page even with window.google.maps fully loaded. We instantiate
// google.maps.Map manually instead.
import {
  Map as MapIcon,
  Navigation,
  ChevronUp,
  ChevronDown,
  Loader2,
  AlertTriangle,
  Route as RouteIcon,
  CheckCircle2,
  PlayCircle,
  GripVertical,
  GripHorizontal,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { toast } from "sonner";
import MobileHeader from "@/components/MobileHeader";
import { cn } from "@/lib/utils";
import { cacheGet, cacheSet } from "@/lib/offline-cache";
import { geocodeAddress } from "@/lib/geocode";
import { fetchRouteTechs } from "@/lib/route-techs";
import { parseDateOnly } from "@/lib/date-only";
import { invalidateRouteMapStops } from "@/lib/query-keys";

interface StopRow {
  id: string;
  kind: "visit" | "job" | "request";
  scheduled_time: string | null;
  status: string;
  route_order: number;
  agent_id?: string | null;
  description?: string | null;
  locations: {
    id?: string;
    name: string;
    address: string;
    city?: string | null;
    state?: string | null;
    zip?: string | null;
    lat: number | null;
    lng: number | null;
    customers: { name: string } | null;
  } | null;
}

const fullStopAddress = (location: StopRow["locations"]) => {
  if (!location?.address) return "";
  return [location.address, location.city, [location.state || "FL", location.zip].filter(Boolean).join(" "), "USA"]
    .filter(Boolean)
    .join(", ");
};

/** Human-readable full address (street, city, ST zip) — no country suffix. */
const displayStopAddress = (location: StopRow["locations"]) => {
  if (!location?.address) return "";
  return [location.address, location.city, [location.state || "FL", location.zip].filter(Boolean).join(" ")]
    .filter(Boolean)
    .join(", ");
};

async function geocodeAddressInBrowser(address: string): Promise<{ lat: number; lng: number } | null> {
  const maps = (window as any).google?.maps;
  if (!maps?.Geocoder || !address.trim()) return null;
  const result = await new Promise<any | null>((resolve) => {
    new maps.Geocoder().geocode(
      { address, componentRestrictions: { country: "US" } },
      (results: any[] | null, status: string) => resolve(status === "OK" && results?.[0] ? results[0] : null)
    );
  });
  const location = result?.geometry?.location;
  if (!location) return null;
  const lat = typeof location.lat === "function" ? location.lat() : location.lat;
  const lng = typeof location.lng === "function" ? location.lng() : location.lng;
  return lat && lng ? { lat, lng } : null;
}

const mapContainerStyle = {
  width: "100%",
  height: "100%",
};

async function fetchGoogleMapsKey(fallback = false): Promise<string | null> {
  try {
    const session = await supabase.auth.getSession();
    const token = session.data.session?.access_token;
    if (!token) return null;
    const projectId = import.meta.env.VITE_SUPABASE_PROJECT_ID;
    const res = await fetch(
      `https://${projectId}.supabase.co/functions/v1/maps-api${fallback ? "?fallback=1" : ""}`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
        },
        body: JSON.stringify({}),
      }
    );
    if (!res.ok) return null;
    const data = await res.json();
    return data?.key || null;
  } catch (e) {
    console.error("Failed to fetch maps key:", e);
    return null;
  }
}

function raceTimeout<T>(p: PromiseLike<T>, ms = 6000): Promise<T | { __timeout: true }> {
  return Promise.race([
    Promise.resolve(p),
    new Promise<{ __timeout: true }>((resolve) => setTimeout(() => resolve({ __timeout: true }), ms)),
  ]) as any;
}

// Inline SVG pin builder — no external HTTP, color encodes STATUS so techs
// can read the map at a glance: completed=green, in-progress=amber/primary,
// pending=navy. The number inside the pin is the route order.
function svgPin(color: string, stroke = "#ffffff") {
  const svg = `<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="40" height="52" viewBox="0 0 40 52"><path d="M20 0C9 0 0 9 0 20c0 14 20 32 20 32s20-18 20-32C40 9 31 0 20 0z" fill="${color}" stroke="${stroke}" stroke-width="2"/><circle cx="20" cy="20" r="11" fill="${stroke}"/></svg>`;
  return "data:image/svg+xml;charset=UTF-8," + encodeURIComponent(svg);
}
const PIN_COMPLETED = svgPin("hsl(142,71%,38%)");
const PIN_IN_PROGRESS = svgPin("hsl(38,92%,50%)");
const PIN_PENDING = svgPin("hsl(217,89%,38%)");
const PIN_SELECTED = svgPin("hsl(0,84%,55%)");
function pinForStatus(status: string, selected: boolean) {
  if (status === "completed") return PIN_COMPLETED;
  if (selected) return PIN_SELECTED;
  if (status === "in_progress") return PIN_IN_PROGRESS;
  return PIN_PENDING;
}

const completedRequestStatuses = new Set(["assessment_complete", "converted", "completed"]);

function normalizeStopStatus(kind: StopRow["kind"], status: string | null | undefined) {
  const normalized = String(status || "").trim().toLowerCase();
  if (kind === "request") {
    if (completedRequestStatuses.has(normalized)) return "completed";
    // The Route Dashboard treats a brand-new work order as a scheduled stop.
    if (normalized === "new") return "scheduled";
    return normalized;
  }
  // Jobs are "pending" until dispatched; the dashboard renders them scheduled.
  if (kind === "job" && normalized === "pending") return "scheduled";
  return normalized;
}

function isStopLockedIn(visit: StopRow) {
  return normalizeStopStatus(visit.kind, visit.status) === "completed";
}


// When a manager views "All Techs", pin color encodes the technician instead
// of the stop status so each route reads as its own colored cluster.
const TECH_COLORS = [
  "hsl(142,71%,45%)", "hsl(291,64%,52%)", "hsl(174,72%,40%)", "hsl(217,89%,45%)",
  "hsl(38,92%,50%)", "hsl(262,72%,55%)", "hsl(340,75%,55%)", "hsl(96,60%,40%)",
  "hsl(199,89%,48%)", "hsl(15,80%,52%)", "hsl(280,45%,40%)", "hsl(60,70%,40%)",
];
const techColorCache = new Map<string, string>();
function colorForTech(agentId: string | null | undefined) {
  const key = agentId || "unassigned";
  if (!techColorCache.has(key)) {
    let hash = 0;
    for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
    techColorCache.set(key, TECH_COLORS[hash % TECH_COLORS.length]);
  }
  return techColorCache.get(key)!;
}
const techPinCache = new Map<string, string>();
function pinForTech(agentId: string | null | undefined) {
  const color = colorForTech(agentId);
  if (!techPinCache.has(color)) techPinCache.set(color, svgPin(color));
  return techPinCache.get(color)!;
}

// Manual loader: inject the Google Maps JS script ourselves so we don't
// depend on @react-google-maps/api's useJsApiLoader, which has been
// flaky on this route (no <script> tag is ever appended in some sessions,
// leaving the map permanently blank).
/** Tear down a previously injected Maps JS bundle so a different key can load. */
function resetGoogleMapsScript() {
  const win = window as any;
  document.getElementById("google-maps-script")?.remove();
  document
    .querySelectorAll('script[src*="maps.googleapis.com/maps/api/js"]')
    .forEach((s) => s.remove());
  try { delete win.google; } catch { win.google = undefined; }
}

function useGoogleMapsScript(apiKey: string): { isLoaded: boolean; loadError: Error | null } {
  const [isLoaded, setIsLoaded] = useState(false);
  const [loadError, setLoadError] = useState<Error | null>(null);
  useEffect(() => {
    if (!apiKey) return;
    setIsLoaded(false);
    const win = window as any;
    let cancelled = false;
    // "Loaded" means google.maps.Map exists, never just that `google.maps`
    // does. With `loading=async` the bootstrap defines google.maps (with
    // importLibrary) well before the Map class is attached, and this effect
    // reaches that state three ways: a script another page already injected
    // (RouteDashboard uses the same bootstrap), the script left in the DOM
    // after navigating away and back, and React StrictMode's second effect
    // run finding the tag the first run appended. Each of those used to report
    // loaded on sight, so `new maps.Map` threw "not a constructor", the throw
    // was routed to gm_authFailure, and the tech's Map tab ended on a panel
    // blaming the API key. Checked on web and in the iOS shell 2026-09-13.
    const whenMapsReady = (): boolean => {
      const g = win.google?.maps;
      if (!g) return false;
      if (typeof g.Map === "function") {
        if (!cancelled) setIsLoaded(true);
        return true;
      }
      if (typeof g.importLibrary === "function") {
        g.importLibrary("maps")
          .then(() => { if (!cancelled) setIsLoaded(true); })
          .catch(() => { if (!cancelled) setLoadError(new Error("Google Maps failed to load")); });
        return true;
      }
      return false;
    };
    if (whenMapsReady()) return () => { cancelled = true; };
    const existing = document.getElementById("google-maps-script") as HTMLScriptElement | null;
    const waitForGoogle = () => {
      if (cancelled || whenMapsReady()) return;
      window.setTimeout(waitForGoogle, 100);
    };
    if (existing) { waitForGoogle(); return () => { cancelled = true; }; }
    // `loading=async` (set on the script URL below) means this callback fires
    // when the BOOTSTRAP is ready, not when google.maps.Map exists. The Map
    // class is attached only after importLibrary("maps") resolves. Reporting
    // "loaded" here directly meant the map effect ran `new maps.Map(...)`
    // against undefined and threw "maps.Map is not a constructor" on every
    // page load -- the smoke test caught it. Wait for the library, then report.
    win.__poolieGoogleMapsReady = () => {
      if (!whenMapsReady() && !cancelled) setLoadError(new Error("Google Maps failed to load"));
    };
    const params = new URLSearchParams({
      key: apiKey,
      loading: "async",
      callback: "__poolieGoogleMapsReady",
    });
    const script = document.createElement("script");
    script.id = "google-maps-script";
    script.src = `https://maps.googleapis.com/maps/api/js?${params.toString()}`;
    script.async = true;
    script.onerror = () => { if (!cancelled) setLoadError(new Error("Google Maps failed to load")); };
    document.head.appendChild(script);
    return () => { cancelled = true; };
  }, [apiKey]);
  return { isLoaded, loadError };
}

function MapView({
  apiKey,
  center,
  mapType,
  locatedVisits,
  stopNumbers,
  selectedId,
  onMarkerClick,
  colorByTech,
}: {
  apiKey: string;
  center: { lat: number; lng: number };
  mapType: "roadmap" | "satellite";
  locatedVisits: StopRow[];
  stopNumbers: Map<string, number>;
  selectedId: string | null;
  onMarkerClick: (id: string) => void;
  colorByTech?: boolean;
}) {
  // Capture Google Maps auth failures. On the native app the webview origin
  // (capacitor://localhost) is not on the browser key's HTTP-referrer
  // allowlist, so Google calls window.gm_authFailure and the map renders a
  // blank gray box. When that happens we transparently re-request an
  // unrestricted key from the maps-api edge function and reload the SDK, so
  // techs get a working map without any app-store rebuild.
  const [fallbackKey, setFallbackKey] = useState<string | null>(null);
  const [authFailed, setAuthFailed] = useState(false);
  const fallbackTried = useRef(false);
  const effectiveKey = fallbackKey || apiKey;
  const { isLoaded, loadError } = useGoogleMapsScript(effectiveKey);

  useEffect(() => {
    (window as any).gm_authFailure = () => {
      if (fallbackTried.current) { setAuthFailed(true); return; }
      fallbackTried.current = true;
      fetchGoogleMapsKey(true)
        .then((key) => {
          if (key && key !== apiKey) {
            resetGoogleMapsScript();
            setFallbackKey(key);
          } else {
            setAuthFailed(true);
          }
        })
        .catch(() => setAuthFailed(true));
    };
    return () => { try { delete (window as any).gm_authFailure; } catch {} };
  }, [apiKey]);

  if (loadError || authFailed) {
    return (
      <div className="absolute inset-0 flex flex-col items-center justify-center bg-muted/30 p-6 text-center">
        <AlertTriangle className="h-10 w-10 text-[hsl(38,92%,50%)] mx-auto mb-3" />
        <p className="text-sm font-semibold text-foreground">Map couldn't load</p>
        <p className="text-xs text-muted-foreground mt-1 max-w-xs">
          Google rejected the Maps API key for this app's origin
          (<code className="font-mono break-all">{window.location.origin}</code>). Add that origin to
          the Maps JS key's HTTP-referrer allowlist in Google Cloud Console. Stops below still work for
          navigation.
        </p>
        {loadError && (
          <p className="text-[10px] text-muted-foreground mt-2 font-mono break-all">
            {String((loadError as any)?.message || loadError)}
          </p>
        )}
      </div>
    );
  }

  if (!isLoaded) {
    return (
      <div className="absolute inset-0 flex items-center justify-center bg-muted/30">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <NativeMap
      center={center}
      mapType={mapType}
      locatedVisits={locatedVisits}
      stopNumbers={stopNumbers}
      selectedId={selectedId}
      onMarkerClick={onMarkerClick}
      colorByTech={colorByTech}
    />
  );
}

function NativeMap({
  center,
  mapType,
  locatedVisits,
  stopNumbers,
  selectedId,
  onMarkerClick,
  colorByTech,
}: {
  center: { lat: number; lng: number };
  mapType: "roadmap" | "satellite";
  locatedVisits: StopRow[];
  stopNumbers: Map<string, number>;
  selectedId: string | null;
  onMarkerClick: (id: string) => void;
  colorByTech?: boolean;
}) {
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const [map, setMap] = useState<any>(null);
  const markersRef = useRef<any[]>([]);

  useEffect(() => {
    if (!el || map) return;
    const maps = (window as any).google?.maps;
    if (!maps) return;
    // Constructing the map can throw when Google has rejected the key for this
    // origin. The SDK still reports itself loaded, and gm_authFailure fires on
    // its own schedule, so this effect can run first and throw straight through
    // React -- taking down the whole page with an error boundary.
    //
    // The parent already renders a genuinely useful panel for that case, naming
    // the origin and saying to allowlist it. Letting the constructor escape meant
    // that panel could never appear on the one failure it was written for.
    try {
      const m = new maps.Map(el, {
        center,
        zoom: 12,
        mapTypeId: mapType,
        mapTypeControl: false,
        streetViewControl: false,
        fullscreenControl: false,
        zoomControl: false,
        gestureHandling: "greedy",
        minZoom: 9,
        restriction: {
          // Cap the viewable region to South Florida, centered on Boca Raton
          // (26.3683, -80.1289) so zooming out settles on Boca, not the Everglades.
          latLngBounds: { north: 27.27, south: 25.47, west: -80.63, east: -79.63 },
          strictBounds: false,
        },
      });
      setMap(m);
      // When the user zooms far out, snap the view back to Boca Raton.
      maps.event.addListener(m, "zoom_changed", () => {
        if ((m.getZoom() ?? 12) <= 10) m.setCenter({ lat: 26.3683, lng: -80.1289 });
      });
      const fix = () => { try { maps.event.trigger(m, "resize"); m.setCenter(center); } catch { /* noop */ } };
      setTimeout(fix, 50);
      setTimeout(fix, 300);
      setTimeout(fix, 1000);
    } catch (e) {
      // Hand this to the same handler Google calls for an auth failure, so a
      // rejected key takes the existing recovery route -- retry with the
      // unrestricted key, and only then show the "Map couldn't load" panel.
      console.error("Google Maps failed to initialise:", e);
      (window as any).gm_authFailure?.();
    }
  }, [el, map, center, mapType]);

  useEffect(() => { if (map) map.setMapTypeId(mapType); }, [map, mapType]);

  useEffect(() => {
    if (!map) return;
    const maps = (window as any).google.maps;
    markersRef.current.forEach((mk) => mk.setMap(null));
    markersRef.current = [];
    locatedVisits.forEach((visit) => {
      const isSelected = visit.id === selectedId;
      const iconUrl = colorByTech && !isSelected && visit.status !== "completed"
        ? pinForTech(visit.agent_id)
        : pinForStatus(visit.status, isSelected);
      const labelColor = visit.status === "completed"
        ? "hsl(var(--success))"
        : isSelected
        ? "hsl(0,84%,55%)"
        : colorByTech
        ? colorForTech(visit.agent_id)
        : visit.status === "in_progress"
        ? "hsl(38,92%,50%)"
        : "hsl(217,89%,38%)";
      // Google Maps stringifies the whole MarkerLabel object when `text` is
      // empty, rendering "[object Object]" on the pin. Omit the label instead.
      const labelText = colorByTech ? "" : String(stopNumbers.get(visit.id) ?? "");
      const marker = new maps.Marker({
        position: { lat: visit.locations!.lat!, lng: visit.locations!.lng! },
        map,
        icon: {
          url: iconUrl,
          scaledSize: new maps.Size(40, 40),
          labelOrigin: new maps.Point(20, 20),
        },
        ...(labelText
          ? {
              label: {
                text: labelText,
                color: labelColor,
                fontSize: "13px",
                fontWeight: "bold",
              },
            }
          : {}),
        title: visit.locations?.customers?.name || visit.locations?.name || "Stop",
        zIndex: isSelected ? 999 : visit.status === "completed" ? 1 : 10,
      });
      marker.addListener("click", () => onMarkerClick(visit.id));
      markersRef.current.push(marker);
    });
    if (selectedId) {
      const sel = locatedVisits.find((v) => v.id === selectedId);
      if (sel?.locations?.lat && sel.locations.lng) {
        map.panTo({ lat: sel.locations.lat, lng: sel.locations.lng });
        if ((map.getZoom() ?? 12) < 14) map.setZoom(15);
      }
    } else if (locatedVisits.length > 1) {
      const bounds = new maps.LatLngBounds();
      locatedVisits.forEach((v) => bounds.extend({ lat: v.locations!.lat!, lng: v.locations!.lng! }));
      map.fitBounds(bounds, 60);
      // Once the map settles on the "all stops" view, lock that as the
      // furthest zoom-out so users can never scroll out past their route.
      const once = maps.event.addListenerOnce(map, "idle", () => {
        const z = map.getZoom();
        if (typeof z === "number") map.setOptions({ minZoom: Math.max(9, z) });
      });
      void once;
    } else if (locatedVisits.length === 1) {
      map.setCenter({ lat: locatedVisits[0].locations!.lat!, lng: locatedVisits[0].locations!.lng! });
      map.setZoom(14);
    }
  }, [map, locatedVisits, stopNumbers, onMarkerClick, selectedId, colorByTech]);

  return <div ref={setEl} className="absolute inset-0" />;
}

export default function RouteMap() {
  const shiftDay = (d: string, delta: number) => {
    const base = parseDateOnly(d);
    base.setDate(base.getDate() + delta);
    return format(base, "yyyy-MM-dd");
  };
  const { user, isAdmin, isManager } = useAuth();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const todayStr = format(new Date(), "yyyy-MM-dd");
  const [mapType, setMapType] = useState<"roadmap" | "satellite">("roadmap");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [sheetMode, setSheetMode] = useState<"open" | "compact">("open");
  const sheetDragStartY = useRef<number | null>(null);
  const didDragSheet = useRef(false);

  const cycleSheetMode = useCallback(() => {
    setSheetMode((m) => (m === "open" ? "compact" : "open"));
  }, []);

  const onSheetPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    sheetDragStartY.current = e.clientY;
    didDragSheet.current = false;
  }, []);

  const onSheetPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (sheetDragStartY.current === null) return;
    if (Math.abs(e.clientY - sheetDragStartY.current) > 8) {
      didDragSheet.current = true;
    }
  }, []);

  const onSheetPointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (sheetDragStartY.current === null) return;
      const delta = e.clientY - sheetDragStartY.current;
      if (didDragSheet.current) {
        setSheetMode((m) => {
          if (delta < -28) return "compact"; // dragged up -> more map
          if (delta > 28) return "open"; // dragged down -> more stops
          return m;
        });
      }
      sheetDragStartY.current = null;
    },
    []
  );
  // Managers/admins can browse any technician's day; techs stay on their own.
  const canViewAll = isAdmin || isManager;
  const [techFilter, setTechFilter] = useState<string>("all");
  // Default the tech filter to the signed-in user (admins/managers included),
  // falling back to "All Techs" only if they aren't a routed technician.
  const [dateStr, setDateStr] = useState<string>(todayStr);
  const { data: techs = [] } = useQuery({
    queryKey: ["route-map-techs"],
    enabled: canViewAll,
    queryFn: () => fetchRouteTechs(),
    staleTime: 5 * 60 * 1000,
  });
  // Admins/managers always start on "All Techs" — defaulting to their own user
  // showed an empty map (they rarely have stops of their own).
  const agentFilter = canViewAll ? (techFilter === "all" ? null : techFilter) : user?.id ?? null;
  const colorByTech = canViewAll && techFilter === "all";
  // Fetch Google Maps API key
  const { data: apiKey } = useQuery<string | null>({
    queryKey: ["google-maps-key"],
    queryFn: () => fetchGoogleMapsKey(),
    staleTime: Infinity,
    retry: false,
  });
  // Today's stops = visits + jobs + requests assigned to this tech, now read
  // from a single view that normalizes `assessment_complete`/`converted` to
  // `completed` so every screen sees the same shape and stale cached rows can
  // never render as "open".
  const { data: visitsResult, isLoading: visitsLoading } = useQuery({
    queryKey: ["route-map-today-stops", agentFilter ?? "all", dateStr],
    // apiKey gates only the map tiles — the stop list and its offline cache
    // must load regardless, or a slow/failed Maps-key fetch pins the page in
    // an infinite spinner even when cached stops are available.
    enabled: !!user,
    queryFn: async () => {
      // The `-v2` segment retires entries written while v_route_map_stops still
      // unioned `jobs` with no `deleted_at` predicate (fixed in migration
      // 20260828181012_route_map_stops_excludes_trashed_jobs.sql). Those rows
      // are read back verbatim on the offline / timeout / error paths below, so
      // fixing the view alone would leave trashed jobs pinned on the map until
      // each entry aged out. `refetchOnMount: "always"` refills the viewed
      // date immediately; other dates simply start empty rather than wrong.
      const cacheName = `route-map-today-stops-v2-${agentFilter ?? "all"}-${dateStr}`;
      if (typeof navigator !== "undefined" && !navigator.onLine) {
        const cached = cacheGet<StopRow[]>(cacheName, { userId: user!.id });
        return cached?.data ?? [];
      }
      let q = (supabase as any)
        .from("v_route_map_stops")
        .select(
          "id, kind, scheduled_date, scheduled_time, status, route_order, agent_id, description, location_id, location_name, location_address, location_city, location_state, location_zip, location_lat, location_lng, customer_name"
        )
        .eq("scheduled_date", dateStr)
        .order("route_order", { ascending: true })
        .order("id", { ascending: true });
      if (agentFilter) {
        q = q.eq("agent_id", agentFilter);
      }
      const raced = await raceTimeout(Promise.all([q]), 12000);
      if ((raced as any).__timeout) {
        const cached = cacheGet<StopRow[]>(cacheName, { userId: user!.id });
        return cached?.data ?? [];
      }
      const [res] = raced as any[];
      // A resolved-with-error response must fall back to cache too — mapping
      // it to [] and caching that would wipe good offline data.
      if (res?.error) {
        const cached = cacheGet<StopRow[]>(cacheName, { userId: user!.id });
        return cached?.data ?? [];
      }
      const rows: StopRow[] = (res?.data || []).map((r: any) => ({
        id: r.id,
        kind: r.kind,
        scheduled_time: r.scheduled_time,
        status: r.status,
        route_order: r.route_order ?? 9999,
        agent_id: r.agent_id,
        description: r.description ?? null,
        // Work orders/jobs without their own service location fall back to the
        // customer/lead address (the view already coalesces those columns).
        locations: {
          id: r.location_id ?? undefined,
          name: r.location_name || r.description || "Stop",
          address: r.location_address || "",
          city: r.location_city,
          state: r.location_state,
          zip: r.location_zip,
          lat: r.location_lat,
          lng: r.location_lng,
          customers: r.customer_name ? { name: r.customer_name } : null,
        },
      }));
      cacheSet(cacheName, rows, user!.id);
      return rows;
    },
    retry: false,
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
  });

  // Keep the native/mobile map current when a stop is completed elsewhere or
  // this mounted screen remains open while a technician updates a work order.
  useEffect(() => {
    if (!user) return;
    const channel = supabase
      .channel(`route-map-status-${user.id}`)
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "work_orders" }, () => invalidateRouteMapStops(queryClient))
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "visits" }, () => invalidateRouteMapStops(queryClient))
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "jobs" }, () => invalidateRouteMapStops(queryClient))
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [queryClient, user]);

  // Cached mobile rows may predate the request-status normalization and still
  // contain `assessment_complete` / `converted`. Canonicalize again at the UI
  // boundary so timeout/offline fallbacks render finished work orders green.
  const visits = useMemo(
    () => (visitsResult ?? []).map((stop) => ({
      ...stop,
      status: normalizeStopStatus(stop.kind, stop.status),
    })),
    [visitsResult]
  );

  // Work orders all share route_order 9998, so the database can hand back tied
  // rows in a different order on every refetch — which made a stop's number
  // jump (e.g. Peggy showing 7 in the list and 6 on the map). Sort locally on a
  // fully deterministic key so the list, the numbers, and the pins always agree.
  // Scheduled time is only a suggestion on work orders — it never influences
  // route position.
  const serverOrderedVisits = useMemo(
    () =>
      [...visits].sort(
        (a, b) =>
          (a.route_order ?? 9999) - (b.route_order ?? 9999) ||
          a.id.localeCompare(b.id)
      ),
    [visits]
  );

  // Local copy so a drag reorder can render instantly; it re-syncs whenever the
  // server hands back a fresh list.
  const [orderedVisits, setOrderedVisits] = useState<StopRow[]>([]);
  useEffect(() => {
    setOrderedVisits(serverOrderedVisits);
  }, [serverOrderedVisits]);

  // Reordering only makes sense for one technician's day (not the all-techs view).
  const canReorder = !colorByTech && !!agentFilter;
  // Tracks the start of a drag over the partially-hidden map so we can pull it
  // back into full view instead of panning it.
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 10 } }),
    // Android fires pointercancel far more aggressively while scrolling, so a
    // long 280ms press makes drags "slip". Shorter hold + looser tolerance
    // there; iOS keeps the longer press so list scrolling stays natural.
    useSensor(TouchSensor, {
      activationConstraint:
        Capacitor.getPlatform() === "android"
          ? { delay: 200, tolerance: 8 }
          : { delay: 280, tolerance: 6 },
    }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  const handleDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event;
    if (!canReorder || !over || active.id === over.id) return;
    const activeStop = orderedVisits.find((s) => s.id === active.id);
    if (activeStop && isStopLockedIn(activeStop)) return;
    const oldIndex = orderedVisits.findIndex((s) => s.id === active.id);
    const newIndex = orderedVisits.findIndex((s) => s.id === over.id);
    if (oldIndex < 0 || newIndex < 0) return;
    // Completed stops are locked in — an active stop can only be dropped after
    // the last completed stop, never before or between them.
    let lastCompletedIndex = -1;
    orderedVisits.forEach((s, i) => { if (isStopLockedIn(s)) lastCompletedIndex = i; });
    if (newIndex <= lastCompletedIndex) {
      toast.error("Can't move a stop before or between completed ones");
      return;
    }
    const next = arrayMove(orderedVisits, oldIndex, newIndex);
    setOrderedVisits(next);
    try {
      const results = await Promise.all(
        next.map((s, i) => {
          // The three tables genuinely disagree on the assignee column name --
          // jobs.assigned_agent_id, work_orders.assigned_to, visits.agent_id --
          // and each branch already uses the right one. They get distinct
          // variable names because sharing `q` across all three made the schema
          // audit resolve every `.eq()` against the last `.from()` in scope and
          // report the other two as errors against the wrong table.
          if (s.kind === "job") {
            // `jobs` is soft-deleted and the `as any` cast means tsc sees
            // nothing here, so the fence is the only thing stopping a
            // drag-reorder from rewriting a trashed row's route_order.
            let jobQ = (supabase as any)
              .from("jobs")
              .update({ route_order: i })
              .is("deleted_at", null)
              .eq("id", s.id);
            if (agentFilter) jobQ = jobQ.eq("assigned_agent_id", agentFilter);
            return jobQ.select("id");
          }
          if (s.kind === "request") {
            let workOrderQ = (supabase as any)
              .from("work_orders")
              .update({ route_order: i })
              .eq("id", s.id);
            if (agentFilter) workOrderQ = workOrderQ.eq("assigned_to", agentFilter);
            return workOrderQ.select("id");
          }
          let visitQ = (supabase as any)
            .from("visits")
            .update({ route_order: i })
            .eq("id", s.id);
          if (agentFilter) visitQ = visitQ.eq("agent_id", agentFilter);
          return visitQ.select("id");
        })
      );
      const failed = results.find((r: any) => r?.error);
      if (failed) throw (failed as any).error;
      // A permission/scoping mismatch returns no error but updates zero rows —
      // treat that as a failure instead of silently reverting on next refetch.
      if (results.some((r: any) => !r?.data || r.data.length === 0)) {
        throw new Error("You don't have permission to reorder these stops.");
      }
      invalidateRouteMapStops(queryClient);
    } catch (e: any) {
      toast.error("Couldn't save new order", { description: e?.message || "Please try again." });
      setOrderedVisits(serverOrderedVisits);
      invalidateRouteMapStops(queryClient);
    }
  };

  // Auto-geocode locations missing lat/lng so map markers can be displayed.
  const [geocoded, setGeocoded] = useState<Record<string, { lat: number; lng: number }>>({});
  useEffect(() => {
    let cancelled = false;
    const missing = visits.filter(
      (v) =>
        v.locations &&
        v.locations.address &&
        (!v.locations.lat || !v.locations.lng) &&
        !geocoded[v.locations.id ?? v.id]
    );
    if (missing.length === 0) return;
    (async () => {
      const updates: Record<string, { lat: number; lng: number }> = {};
      // Geocode in parallel (cap concurrency at 5 so we don't hammer the API).
      const hasBrowserGeocoder = typeof window !== "undefined" && !!(window as any).google?.maps?.Geocoder;
      const CONCURRENCY = 5;
      for (let i = 0; i < missing.length; i += CONCURRENCY) {
        if (cancelled) return;
        const batch = missing.slice(i, i + CONCURRENCY);
        const results = await Promise.all(
          batch.map(async (v) => {
            const loc = v.locations!;
            const address = fullStopAddress(loc);
            const res =
              (hasBrowserGeocoder ? await geocodeAddressInBrowser(address) : null) ||
              (await geocodeAddress(address));
            return { id: loc.id ?? v.id, locationId: loc.id ?? null, stop: v, res };
          })
        );
        if (cancelled) return;
        for (const { id, locationId, stop, res } of results) {
          if (res?.lat && res?.lng) {
            updates[id] = { lat: res.lat, lng: res.lng };
            // Only persist coords when the stop has a real service location row.
            if (locationId) {
              supabase.from("properties").update({ latitude: res.lat, longitude: res.lng }).eq("id", locationId).then(() => {});
            } else if (stop.kind === "request") {
              // Lead/customer-address work orders have no location row — cache the
              // resolved coords on the work order so the pin shows up instantly next time.
              // Store ONLY coords so the address itself keeps resolving live from
              // the linked property / customer record.
              (supabase as any)
                .from("work_orders")
                .update({ location_override: { lat: res.lat, lng: res.lng } })
                .eq("id", stop.id)
                .is("location_override", null)
                .then(() => {});
            }
          }
        }
      }
      if (!cancelled && Object.keys(updates).length) {
        setGeocoded((prev) => ({ ...prev, ...updates }));
      }
    })();
    return () => { cancelled = true; };
  }, [visits, geocoded]);

  // Merge geocoded coords into visits for rendering
  const visitsWithCoords = useMemo(() => {
    return orderedVisits.map((v) => {
      if (!v.locations) return v;
      const id = v.locations.id ?? v.id;
      if (geocoded[id] && (!v.locations.lat || !v.locations.lng)) {
        return { ...v, locations: { ...v.locations, lat: geocoded[id].lat, lng: geocoded[id].lng } };
      }
      return v;
    });
  }, [orderedVisits, geocoded]);

  // Filter to stops with coordinates
  const locatedVisits = useMemo(() => {
    return visitsWithCoords.filter((v) => v.locations?.lat && v.locations?.lng) as StopRow[];
  }, [visitsWithCoords]);

  // Stable stop numbers derived once from the ordered stop list, so a stop's
  // number never shifts because another stop geocoded late or changed status.
  const stopNumbers = useMemo(() => {
    const m = new Map<string, number>();
    orderedVisits.forEach((v, i) => m.set(v.id, i + 1));
    return m;
  }, [orderedVisits]);

  const center = useMemo(() => {
    if (locatedVisits.length === 0) return { lat: 26.3683, lng: -80.1289 }; // Boca Raton default
    const lats = locatedVisits.map((v) => v.locations!.lat!);
    const lngs = locatedVisits.map((v) => v.locations!.lng!);
    return {
      lat: (Math.min(...lats) + Math.max(...lats)) / 2,
      lng: (Math.min(...lngs) + Math.max(...lngs)) / 2,
    };
  }, [locatedVisits]);

  const nextStop = useMemo(() => {
    if (colorByTech) return undefined;
    // Skipped/cancelled stops are resolved — don't target them for directions.
    const actionable = orderedVisits.filter((v) => !["skipped", "cancelled"].includes(v.status));
    return actionable.find((v) => v.status !== "completed");
  }, [orderedVisits, colorByTech]);

  const techNameById = useMemo(() => {
    const m = new Map<string, string>();
    techs.forEach((t) => m.set(t.user_id, t.full_name || "Technician"));
    return m;
  }, [techs]);

  const activeTechCount = useMemo(() => {
    return new Set(visits.map((v) => v.agent_id).filter(Boolean)).size;
  }, [visits]);

  // "X/Y done" counts skipped/cancelled as resolved (not outstanding work),
  // matching the Route Complete behavior in TechRouteDetail.
  const completedCount = useMemo(
    () => visits.filter((v) => ["completed", "skipped", "cancelled"].includes(v.status)).length,
    [visits],
  );
  const completableCount = useMemo(
    () => visits.filter((v) => !["skipped", "cancelled"].includes(v.status)).length,
    [visits],
  );

  const directionsUrl = useMemo(() => {
    if (colorByTech) return null;
    if (locatedVisits.length < 2) {
      if (locatedVisits.length === 1) {
        const addr = fullStopAddress(locatedVisits[0].locations);
        return getNavigationUrl(addr);
      }
      return null;
    }
    const origin = fullStopAddress(locatedVisits[0].locations);
    const destination = fullStopAddress(locatedVisits[locatedVisits.length - 1].locations);
    const waypoints = locatedVisits.slice(1, -1).map((v) => fullStopAddress(v.locations));
    return getMultiStopNavigationUrl(origin, destination, waypoints);
  }, [locatedVisits, colorByTech]);

  const openDirections = useCallback(() => {
    if (nextStop?.locations?.address) {
      if (nextStop.kind !== "job" && nextStop.kind !== "request") markVisitNavigated(nextStop.id);
      openNavigation(fullStopAddress(nextStop.locations));
    }
  }, [nextStop]);

  const openFullRoute = useCallback(() => {
    if (!directionsUrl) return;
    // Android hands top-level navigations to the system (ACTION_VIEW), so Google Maps can claim the URL; a Custom Tab would not.
    if (isIOSDevice() || directionsUrl.startsWith("geo:") || (isNative() && nativePlatform() === "android")) { window.location.href = directionsUrl; return; }
    openExternal(directionsUrl);
  }, [directionsUrl]);

  const loading = visitsLoading || !apiKey;

  const stopHref = (s: StopRow) =>
    s.kind === "job" ? `/jobs/${s.id}`
    : s.kind === "request" ? `/requests/${s.id}`
    : `/visit/${s.id}`;

  return (
    <div className="min-h-screen bg-background flex flex-col">
      <MobileHeader title="Maps" showBack />

      {/* Tech / Date row */}
      <div className="sticky top-[calc(2.25rem+env(safe-area-inset-top))] md:top-0 z-40 px-4 py-2 flex items-center justify-between gap-3 bg-card border-b border-border shadow-sm">
        <div className="min-w-0">
          <p className="text-[10px] font-medium text-muted-foreground uppercase tracking-wider">tech</p>
          {canViewAll ? (
            <select
              value={techFilter}
              onChange={(e) => { setTechFilter(e.target.value); setSelectedId(null); }}
              className="mt-0.5 max-w-[46vw] truncate bg-transparent text-sm font-semibold text-foreground focus:outline-none"
            >
              <option value="all">All Techs</option>
              {techs.map((t) => (
                <option key={t.user_id} value={t.user_id}>{t.full_name || "Technician"}</option>
              ))}
            </select>
          ) : (
            <p className="text-sm font-semibold text-foreground">{user?.user_metadata?.full_name || "You"}</p>
          )}
        </div>
        <div className="text-right">
          <p className="text-[10px] font-medium text-muted-foreground uppercase tracking-wider">date</p>
          <div className="mt-0.5 flex items-center justify-end gap-1">
            <button
              type="button"
              aria-label="Previous day"
              onClick={() => { setDateStr(shiftDay(dateStr, -1)); setSelectedId(null); }}
              className="p-1 rounded-md text-muted-foreground hover:bg-muted active:scale-90 transition"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <div className="relative">
              <span className="text-sm font-semibold text-foreground whitespace-nowrap">
                {format(parseDateOnly(dateStr), "EEE, MMM d")}
              </span>
              <input
                type="date"
                value={dateStr}
                aria-label="Select date"
                onChange={(e) => { setDateStr(e.target.value || todayStr); setSelectedId(null); }}
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
              />
            </div>
            <button
              type="button"
              aria-label="Next day"
              onClick={() => { setDateStr(shiftDay(dateStr, 1)); setSelectedId(null); }}
              className="p-1 rounded-md text-muted-foreground hover:bg-muted active:scale-90 transition"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
          {dateStr !== todayStr && (
            <button
              type="button"
              onClick={() => { setDateStr(todayStr); setSelectedId(null); }}
              className="text-[10px] font-medium text-primary underline underline-offset-2"
            >
              Back to today
            </button>
          )}
        </div>
      </div>

      {/* Map */}
      <div className={cn(
        "flex-1 relative",
        sheetMode === "open" ? "min-h-[20vh] max-h-[28vh]" : "min-h-[45vh] max-h-[45vh]"
      )}>
        {loading ? (
          <div className="absolute inset-0 flex items-center justify-center bg-muted/30">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        ) : !apiKey ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-muted/30 p-6 text-center">
            <MapIcon className="h-10 w-10 text-muted-foreground mx-auto mb-3" />
            <p className="text-sm font-medium text-muted-foreground">Map unavailable offline.</p>
          </div>
        ) : locatedVisits.length === 0 ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-muted/30 p-6 text-center">
            <MapIcon className="h-10 w-10 text-muted-foreground mx-auto mb-3" />
            <p className="text-sm font-medium text-muted-foreground">
              {orderedVisits.length > 0
                ? `${orderedVisits.length} stop${orderedVisits.length === 1 ? "" : "s"} scheduled, but none could be placed on the map yet — check their addresses.`
                : "No stops scheduled for this day."}
            </p>
          </div>
        ) : (
          <MapView
            apiKey={apiKey}
            center={center}
            mapType={mapType}
            locatedVisits={locatedVisits}
            stopNumbers={stopNumbers}
            selectedId={selectedId}
            colorByTech={colorByTech}
            onMarkerClick={(id) => {
              setSelectedId(id);
              setSheetMode("open");
            }}
          />
        )}

        {/* Street / Satellite toggle */}
        {!loading && locatedVisits.length > 0 && orderedVisits.length > locatedVisits.length && (
          <div className="absolute left-2 top-2 z-10 rounded-md bg-background/90 px-2 py-1 text-[11px] font-medium text-muted-foreground shadow">
            {orderedVisits.length - locatedVisits.length} stop
            {orderedVisits.length - locatedVisits.length === 1 ? "" : "s"} not on map
          </div>
        )}
        {!loading && locatedVisits.length > 0 && (
          <div className="absolute top-3 right-3 z-10 flex bg-card/95 backdrop-blur rounded-lg border border-border shadow-lg overflow-hidden">
            <button
              onClick={() => setMapType("roadmap")}
              className={cn(
                "px-3 py-1.5 text-xs font-semibold transition-colors",
                mapType === "roadmap" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted/50"
              )}
            >
              Street
            </button>
            <button
              onClick={() => setMapType("satellite")}
              className={cn(
                "px-3 py-1.5 text-xs font-semibold transition-colors",
                mapType === "satellite" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted/50"
              )}
            >
              Satellite
            </button>
          </div>
        )}

        {/* Progress chip + Start full route */}
        {!loading && locatedVisits.length > 0 && (
          <div className="absolute top-3 left-3 z-10 flex flex-col gap-2">
            <div className="bg-card/95 backdrop-blur rounded-lg border border-border shadow-lg px-3 py-1.5 text-xs font-semibold text-foreground">
              {colorByTech
                ? `${activeTechCount} route${activeTechCount !== 1 ? "s" : ""} · ${visits.length} stops`
                : `${completedCount}/${completableCount} done`}
            </div>
            {directionsUrl && (
              <button
                onClick={openFullRoute}
                className="bg-primary text-primary-foreground rounded-lg shadow-lg px-3 py-1.5 text-xs font-semibold inline-flex items-center gap-1.5 active:opacity-90"
              >
                <RouteIcon className="h-3.5 w-3.5" /> Start full route
              </button>
            )}
          </div>
        )}

        {/* Recenter / fit-all */}
        {!loading && locatedVisits.length > 0 && selectedId && (
          <button
            onClick={() => setSelectedId(null)}
            className="absolute bottom-3 right-3 z-10 bg-card/95 backdrop-blur rounded-full border border-border shadow-lg px-3 py-1.5 text-xs font-semibold text-foreground active:opacity-90"
          >
            Show all stops
          </button>
        )}
      </div>

      {/* Collapsible bottom sheet: directions CTA + scrollable stop list */}
      <div className="shrink-0 bg-card border-t border-border">
        {/* Directions CTA — next stop; tapping the bar (except arrow) toggles the sheet */}
        {nextStop && (
          <div
            className="w-full bg-primary text-primary-foreground px-4 py-1 md:py-3 flex items-center gap-3 select-none touch-none"
            onClick={() => {
              if (didDragSheet.current) {
                didDragSheet.current = false;
                return;
              }
              cycleSheetMode();
            }}
            onPointerDown={onSheetPointerDown}
            onPointerMove={onSheetPointerMove}
            onPointerUp={onSheetPointerUp}
            onPointerCancel={onSheetPointerUp}
          >
            <Navigation className="h-5 w-5 shrink-0" />
            <div className="text-left flex-1 min-w-0">
              <p className="text-sm font-semibold truncate">
                Next: {nextStop.locations?.customers?.name || nextStop.locations?.name || "—"}
              </p>
              <p className="text-xs opacity-90 truncate">{displayStopAddress(nextStop.locations)}</p>
            </div>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                openDirections();
              }}
              aria-label="Start navigation to next stop"
              title="Start navigation"
              className="shrink-0 h-9 w-9 rounded-full bg-primary-foreground/15 inline-flex items-center justify-center active:scale-95 transition-transform"
            >
              <ChevronRightArrow />
            </button>
          </div>
        )}

        {/* Sheet header / drag handle — tap toggles, drag up/down snaps between open/compact */}
        <div
          role="button"
          tabIndex={0}
          onClick={() => {
            if (didDragSheet.current) {
              didDragSheet.current = false;
              return;
            }
            cycleSheetMode();
          }}
          onPointerDown={onSheetPointerDown}
          onPointerMove={onSheetPointerMove}
          onPointerUp={onSheetPointerUp}
          onPointerCancel={onSheetPointerUp}
          onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); cycleSheetMode(); } }}
          className="w-full px-4 py-4 md:py-[11px] flex items-center justify-between text-xs font-semibold text-muted-foreground uppercase tracking-wider hover:bg-muted/30 select-none touch-none"
          aria-expanded={sheetMode === "open"}
          aria-label={sheetMode === "open" ? "Collapse stops" : "Expand stops"}
        >
          <span className="inline-flex items-center gap-2">
            <GripHorizontal className="h-4 w-4 text-muted-foreground" />
            <span>{sheetMode === "open" ? "Collapse stops" : "Expand stops"} ({visits.length})</span>
          </span>
          {sheetMode === "open" ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}
        </div>

        {(
          <div className={cn(
            "overflow-y-auto overscroll-contain",
            orderedVisits.length === 0
              ? "pb-2"
              : "pb-[calc(6rem+env(safe-area-inset-bottom))]",
            sheetMode === "open" ? "max-h-[62vh]" : "max-h-[40vh]"
          )}>
            {orderedVisits.length === 0 && (
              <p className="px-4 py-6 text-center text-sm text-muted-foreground">
                No stops match the selected tech and date.
              </p>
            )}
            <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
            <SortableContext items={orderedVisits.map((v) => v.id)} strategy={verticalListSortingStrategy}>
            {(colorByTech
              ? [...orderedVisits].sort((a, b) => {
                  const an = techNameById.get(a.agent_id || "") || "zz";
                  const bn = techNameById.get(b.agent_id || "") || "zz";
                  return an === bn
                    ? (stopNumbers.get(a.id) ?? 0) - (stopNumbers.get(b.id) ?? 0)
                    : an.localeCompare(bn);
                })
              : orderedVisits
            ).map((visit) => (
              <SortableMapStopRow
                key={visit.id}
                visit={visit}
                disabled={!canReorder || isStopLockedIn(visit)}
                isSel={visit.id === selectedId}
                stopNumber={stopNumbers.get(visit.id) ?? "—"}
                onSelect={() => {
                  setSelectedId(visit.id);
                  setSheetMode("open");
                }}
                onOpen={() => navigate(stopHref(visit))}
                colorByTech={colorByTech}
                techName={visit.agent_id ? techNameById.get(visit.agent_id) : undefined}
                techColor={visit.agent_id ? colorForTech(visit.agent_id) : undefined}
              />
            ))}
            </SortableContext>
            </DndContext>
          </div>
        )}
      </div>
    </div>
  );
}

function SortableMapStopRow({
  visit,
  disabled,
  isSel,
  stopNumber,
  onSelect,
  onOpen,
  colorByTech,
  techName,
  techColor,
}: {
  visit: StopRow;
  disabled: boolean;
  isSel: boolean;
  stopNumber: number | string;
  onSelect: () => void;
  onOpen: () => void;
  colorByTech: boolean;
  techName?: string;
  techColor?: string;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: visit.id,
    disabled,
    // Slower, eased reflow so stops glide into place and are easier to drop
    // accurately on a phone.
    transition: { duration: 350, easing: "cubic-bezier(0.25, 1, 0.5, 1)" },
  });
  const isDone = visit.status === "completed";
  const isInProg = visit.status === "in_progress";
  return (
                <div
                  ref={setNodeRef}
                  style={{ transform: CSS.Transform.toString(transform), transition }}
                  className={cn(
                    "flex items-center gap-3 px-4 py-3 border-b border-border last:border-b-0 transition-colors bg-card",
                    isDone ? "bg-[hsl(var(--success)/0.08)]" : isSel && "bg-primary/5",
                    isDragging && "opacity-70 shadow-lg z-10 relative"
                  )}
                >
                  <div className="flex items-center gap-3 flex-1 min-w-0 text-left">
                    <button
                      {...(disabled ? {} : attributes)}
                      {...(disabled ? {} : listeners)}
                      onClick={onSelect}
                      aria-label={disabled ? "Select stop" : "Drag to reorder stop"}
                      className={cn(
                        "relative flex items-center justify-center h-7 w-7 rounded-full text-xs font-bold shrink-0 border-2 touch-none",
                        !disabled && "cursor-grab active:cursor-grabbing",
                        isDone
                          ? "bg-[hsl(var(--success))] text-[hsl(var(--success-foreground))] border-[hsl(var(--success))]"
                          : isInProg
                          ? "bg-[hsl(38,92%,50%)] text-white border-[hsl(38,92%,50%)]"
                          : isSel
                          ? "bg-[hsl(0,84%,55%)] text-white border-[hsl(0,84%,55%)]"
                          : "bg-card text-foreground border-border"
                      )}
                    >
                      {stopNumber}
                      {!disabled && (
                        <GripVertical className="absolute -top-1.5 -right-2 h-3 w-3 text-muted-foreground" />
                      )}
                    </button>
                    <button onClick={onSelect} className="flex-1 min-w-0 text-left">
                      <div className="flex items-center gap-2">
                        <p className={cn("text-sm font-semibold truncate", isDone && "text-[hsl(var(--success))]")}>
                          {visit.locations?.customers?.name || visit.locations?.name || "—"}
                        </p>
                        {colorByTech && techColor && (
                          <span
                            className="shrink-0 text-[10px] font-bold uppercase px-1.5 py-0.5 rounded text-white"
                            style={{ backgroundColor: techColor }}
                          >
                            {techName || "Tech"}
                          </span>
                        )}
                        {isInProg && (
                          <span className="shrink-0 text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-[hsl(38,92%,50%)/0.15] text-[hsl(38,92%,40%)] inline-flex items-center gap-1">
                            <PlayCircle className="h-3 w-3" /> In progress
                          </span>
                        )}
                        {isDone && (
                          <span className="shrink-0 text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-[hsl(var(--success)/0.15)] text-[hsl(var(--success))] inline-flex items-center gap-1">
                            <CheckCircle2 className="h-3 w-3" /> Completed
                          </span>
                        )}
                        {visit.kind !== "visit" && (
                          <span className="shrink-0 text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-accent text-accent-foreground">
                            {visit.kind === "job" ? "Job" : "Work Order"}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-muted-foreground">{displayStopAddress(visit.locations)}</p>
                      {visit.kind === "request" && visit.description && (
                        <p className="text-xs text-foreground/70 mt-0.5 line-clamp-2">{visit.description}</p>
                      )}
                    </button>
                  </div>
                  {!isDone && visit.locations?.address && (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        if (visit.kind !== "job" && visit.kind !== "request") markVisitNavigated(visit.id);
                        openNavigation(fullStopAddress(visit.locations));
                      }}
                      className="shrink-0 h-9 w-9 rounded-full bg-primary/10 text-primary inline-flex items-center justify-center active:scale-95 transition-transform"
                      aria-label="Get directions"
                      title="Get directions"
                    >
                      <Navigation className="h-4 w-4" />
                    </button>
                  )}
                  <button
                    onClick={onOpen}
                    className="shrink-0 text-xs font-semibold text-primary px-2 py-1 active:opacity-70"
                  >
                    Open
                  </button>
                </div>
  );
}

function ChevronRightArrow() {
  return (
    <svg className="h-4 w-4 opacity-90" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="m9 18 6-6-6-6" />
    </svg>
  );
}
