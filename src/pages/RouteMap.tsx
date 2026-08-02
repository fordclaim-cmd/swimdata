import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useQuery } from "@tanstack/react-query";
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
} from "lucide-react";
import MobileHeader from "@/components/MobileHeader";
import { cn } from "@/lib/utils";
import { cacheGet, cacheSet } from "@/lib/offline-cache";
import { geocodeAddress } from "@/lib/geocode";

interface StopRow {
  id: string;
  kind: "visit" | "job" | "request";
  scheduled_time: string | null;
  status: string;
  route_order: number;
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

async function fetchGoogleMapsKey(): Promise<string | null> {
  try {
    const session = await supabase.auth.getSession();
    const token = session.data.session?.access_token;
    if (!token) return null;
    const projectId = import.meta.env.VITE_SUPABASE_PROJECT_ID;
    const res = await fetch(
      `https://${projectId}.supabase.co/functions/v1/maps-api`,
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
  if (selected) return PIN_SELECTED;
  if (status === "completed") return PIN_COMPLETED;
  if (status === "in_progress") return PIN_IN_PROGRESS;
  return PIN_PENDING;
}

// Manual loader: inject the Google Maps JS script ourselves so we don't
// depend on @react-google-maps/api's useJsApiLoader, which has been
// flaky on this route (no <script> tag is ever appended in some sessions,
// leaving the map permanently blank).
function useGoogleMapsScript(apiKey: string): { isLoaded: boolean; loadError: Error | null } {
  const [isLoaded, setIsLoaded] = useState(false);
  const [loadError, setLoadError] = useState<Error | null>(null);
  useEffect(() => {
    if (!apiKey) return;
    const win = window as any;
    if (win.google?.maps) { setIsLoaded(true); return; }
    const existing = document.getElementById("google-maps-script") as HTMLScriptElement | null;
    const waitForGoogle = () => {
      if (win.google?.maps) { setIsLoaded(true); return; }
      window.setTimeout(waitForGoogle, 100);
    };
    if (existing) { waitForGoogle(); return; }
    win.__poolieGoogleMapsReady = () => setIsLoaded(true);
    const params = new URLSearchParams({
      key: apiKey,
      loading: "async",
      callback: "__poolieGoogleMapsReady",
    });
    const script = document.createElement("script");
    script.id = "google-maps-script";
    script.src = `https://maps.googleapis.com/maps/api/js?${params.toString()}`;
    script.async = true;
    script.onerror = () => setLoadError(new Error("Google Maps failed to load"));
    document.head.appendChild(script);
  }, [apiKey]);
  return { isLoaded, loadError };
}

function MapView({
  apiKey,
  center,
  mapType,
  locatedVisits,
  selectedId,
  onMarkerClick,
}: {
  apiKey: string;
  center: { lat: number; lng: number };
  mapType: "roadmap" | "satellite";
  locatedVisits: StopRow[];
  selectedId: string | null;
  onMarkerClick: (id: string) => void;
}) {
  const { isLoaded, loadError } = useGoogleMapsScript(apiKey);

  // Capture Google Maps auth failures (e.g. referrer-restricted key blocked
  // on capacitor://localhost). Google calls window.gm_authFailure on bad key /
  // restricted referrer — the script otherwise loads silently and the map
  // renders a blank gray box.
  const [authFailed, setAuthFailed] = useState(false);
  useEffect(() => {
    (window as any).gm_authFailure = () => setAuthFailed(true);
    return () => { try { delete (window as any).gm_authFailure; } catch {} };
  }, []);

  if (loadError || authFailed) {
    return (
      <div className="absolute inset-0 flex flex-col items-center justify-center bg-muted/30 p-6 text-center">
        <AlertTriangle className="h-10 w-10 text-[hsl(38,92%,50%)] mx-auto mb-3" />
        <p className="text-sm font-semibold text-foreground">Map couldn't load</p>
        <p className="text-xs text-muted-foreground mt-1 max-w-xs">
          Google rejected the Maps API key. On the native app this usually means the key's
          HTTP-referrer allowlist is missing <code className="font-mono">capacitor://localhost/*</code>.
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
      selectedId={selectedId}
      onMarkerClick={onMarkerClick}
    />
  );
}

function NativeMap({
  center,
  mapType,
  locatedVisits,
  selectedId,
  onMarkerClick,
}: {
  center: { lat: number; lng: number };
  mapType: "roadmap" | "satellite";
  locatedVisits: StopRow[];
  selectedId: string | null;
  onMarkerClick: (id: string) => void;
}) {
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const [map, setMap] = useState<any>(null);
  const markersRef = useRef<any[]>([]);

  useEffect(() => {
    if (!el || map) return;
    const maps = (window as any).google?.maps;
    if (!maps) return;
    const m = new maps.Map(el, {
      center,
      zoom: 12,
      mapTypeId: mapType,
      mapTypeControl: false,
      streetViewControl: false,
      fullscreenControl: false,
      zoomControl: false,
      gestureHandling: "greedy",
    });
    setMap(m);
    const fix = () => { try { maps.event.trigger(m, "resize"); m.setCenter(center); } catch { /* noop */ } };
    setTimeout(fix, 50);
    setTimeout(fix, 300);
    setTimeout(fix, 1000);
  }, [el, map, center, mapType]);

  useEffect(() => { if (map) map.setMapTypeId(mapType); }, [map, mapType]);

  useEffect(() => {
    if (!map) return;
    const maps = (window as any).google.maps;
    markersRef.current.forEach((mk) => mk.setMap(null));
    markersRef.current = [];
    locatedVisits.forEach((visit, idx) => {
      const isSelected = visit.id === selectedId;
      const marker = new maps.Marker({
        position: { lat: visit.locations!.lat!, lng: visit.locations!.lng! },
        map,
        icon: {
          url: pinForStatus(visit.status, isSelected),
          scaledSize: new maps.Size(40, 40),
          labelOrigin: new maps.Point(20, 20),
        },
        label: {
          text: String(idx + 1),
          color: isSelected
            ? "hsl(0,84%,55%)"
            : visit.status === "completed"
            ? "hsl(142,71%,38%)"
            : visit.status === "in_progress"
            ? "hsl(38,92%,50%)"
            : "hsl(217,89%,38%)",
          fontSize: "13px",
          fontWeight: "bold",
        },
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
    } else if (locatedVisits.length === 1) {
      map.setCenter({ lat: locatedVisits[0].locations!.lat!, lng: locatedVisits[0].locations!.lng! });
      map.setZoom(14);
    }
  }, [map, locatedVisits, onMarkerClick, selectedId]);

  return <div ref={setEl} className="absolute inset-0" />;
}

export default function RouteMap() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const todayStr = format(new Date(), "yyyy-MM-dd");
  const [mapType, setMapType] = useState<"roadmap" | "satellite">("roadmap");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [sheetOpen, setSheetOpen] = useState(true);
  // Fetch Google Maps API key
  const { data: apiKey } = useQuery({
    queryKey: ["google-maps-key"],
    queryFn: fetchGoogleMapsKey,
    staleTime: Infinity,
    retry: false,
  });
  // Today's stops = visits + jobs + requests assigned to this tech
  const { data: visitsResult, isLoading: visitsLoading } = useQuery({
    queryKey: ["route-map-today-stops", user?.id, todayStr],
    enabled: !!user && !!apiKey,
    queryFn: async () => {
      const cacheName = `route-map-today-stops-${todayStr}`;
      if (typeof navigator !== "undefined" && !navigator.onLine) {
        const cached = cacheGet<StopRow[]>(cacheName, { userId: user!.id });
        return cached?.data ?? [];
      }
      const raced = await raceTimeout(
        Promise.all([
          supabase
            .from("visits")
            .select("id, scheduled_time, status, route_order, locations(id, name, address, city, state, zip, lat, lng, customers(name))")
            .eq("agent_id", user!.id)
            .eq("scheduled_date", todayStr)
            .not("status", "eq", "cancelled"),
          supabase
            .from("jobs")
            .select("id, scheduled_time, status, locations(id, name, address, city, state, zip, lat, lng, customers(name))")
            .eq("assigned_agent_id", user!.id)
            .eq("scheduled_date", todayStr)
            .in("status", ["pending", "scheduled", "in_progress", "completed"]),
          supabase
            .from("requests")
            .select("id, scheduled_time, status, title, locations(id, name, address, city, state, zip, lat, lng, customers(name))")
            .eq("assigned_to", user!.id)
            .eq("scheduled_date", todayStr)
            .not("status", "eq", "archived"),
        ])
      );
      if ((raced as any).__timeout) {
        const cached = cacheGet<StopRow[]>(cacheName, { userId: user!.id });
        return cached?.data ?? [];
      }
      const [vRes, jRes, rRes] = raced as any[];
      const visitRows: StopRow[] = (vRes?.data || []).map((v: any) => ({
        id: v.id, kind: "visit", scheduled_time: v.scheduled_time, status: v.status,
        route_order: v.route_order ?? 0, locations: v.locations,
      }));
      const jobRows: StopRow[] = (jRes?.data || []).map((j: any) => ({
        id: j.id, kind: "job", scheduled_time: j.scheduled_time, status: j.status,
        route_order: 9999, locations: j.locations,
      }));
      const reqRows: StopRow[] = (rRes?.data || []).map((r: any) => ({
        id: r.id, kind: "request", scheduled_time: r.scheduled_time, status: r.status,
        route_order: 9998,
        locations: r.locations || { name: r.title || "Work Order", address: "", lat: null, lng: null, customers: null },
      }));
      const rows = [...visitRows, ...jobRows, ...reqRows].sort((a, b) => a.route_order - b.route_order);
      cacheSet(cacheName, rows, user!.id);
      return rows;
    },
    retry: false,
  });

  const visits = visitsResult ?? [];

  // Auto-geocode locations missing lat/lng so map markers can be displayed.
  const [geocoded, setGeocoded] = useState<Record<string, { lat: number; lng: number }>>({});
  useEffect(() => {
    let cancelled = false;
    const missing = visits.filter(
      (v) =>
        v.locations &&
        v.locations.address &&
        (!v.locations.lat || !v.locations.lng) &&
        v.locations.id &&
        !geocoded[v.locations.id!]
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
            return { id: loc.id!, res };
          })
        );
        if (cancelled) return;
        for (const { id, res } of results) {
          if (res?.lat && res?.lng) {
            updates[id] = { lat: res.lat, lng: res.lng };
            supabase.from("locations").update({ lat: res.lat, lng: res.lng }).eq("id", id).then(() => {});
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
    return visits.map((v) => {
      if (!v.locations) return v;
      const id = v.locations.id;
      if (id && geocoded[id] && (!v.locations.lat || !v.locations.lng)) {
        return { ...v, locations: { ...v.locations, lat: geocoded[id].lat, lng: geocoded[id].lng } };
      }
      return v;
    });
  }, [visits, geocoded]);

  // Filter to stops with coordinates
  const locatedVisits = useMemo(() => {
    return visitsWithCoords.filter((v) => v.locations?.lat && v.locations?.lng) as StopRow[];
  }, [visitsWithCoords]);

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
    return visits.find((v) => v.status !== "completed");
  }, [visits]);

  const completedCount = useMemo(() => visits.filter((v) => v.status === "completed").length, [visits]);

  const directionsUrl = useMemo(() => {
    if (locatedVisits.length < 2) {
      if (locatedVisits.length === 1) {
        const addr = fullStopAddress(locatedVisits[0].locations);
        return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(addr)}`;
      }
      return null;
    }
    const origin = fullStopAddress(locatedVisits[0].locations);
    const destination = fullStopAddress(locatedVisits[locatedVisits.length - 1].locations);
    const waypoints = locatedVisits.slice(1, -1).map((v) => fullStopAddress(v.locations));
    let url = `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(origin)}&destination=${encodeURIComponent(destination)}`;
    if (waypoints.length) {
      url += `&waypoints=${encodeURIComponent(waypoints.join("|"))}`;
    }
    return url;
  }, [locatedVisits]);

  const openDirections = useCallback(() => {
    if (nextStop?.locations?.address) {
      const url = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(fullStopAddress(nextStop.locations))}`;
      window.open(url, "_blank");
    }
  }, [nextStop]);

  const openFullRoute = useCallback(() => {
    if (directionsUrl) window.open(directionsUrl, "_blank");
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
      <div className="px-4 py-2 flex items-center justify-between bg-card border-b border-border">
        <div>
          <p className="text-[10px] font-medium text-muted-foreground uppercase tracking-wider">tech</p>
          <p className="text-sm font-semibold text-foreground">{user?.user_metadata?.full_name || "You"}</p>
        </div>
        <div className="text-right">
          <p className="text-[10px] font-medium text-muted-foreground uppercase tracking-wider">date</p>
          <p className="text-sm font-semibold text-foreground">{format(new Date(), "EEE, MMMM d")}</p>
        </div>
      </div>

      {/* Map */}
      <div className="flex-1 relative min-h-[50vh]">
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
            <p className="text-sm font-medium text-muted-foreground">No stops with coordinates for today.</p>
          </div>
        ) : (
          <MapView
            apiKey={apiKey}
            center={center}
            mapType={mapType}
            locatedVisits={locatedVisits}
            selectedId={selectedId}
            onMarkerClick={(id) => {
              setSelectedId(id);
              setSheetOpen(true);
            }}
          />
        )}

        {/* Street / Satellite toggle */}
        {!loading && locatedVisits.length > 0 && (
          <div className="absolute top-3 right-3 flex bg-card/95 backdrop-blur rounded-lg border border-border shadow-lg overflow-hidden">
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
          <div className="absolute top-3 left-3 flex flex-col gap-2">
            <div className="bg-card/95 backdrop-blur rounded-lg border border-border shadow-lg px-3 py-1.5 text-xs font-semibold text-foreground">
              {completedCount}/{visits.length} done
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
            className="absolute bottom-3 right-3 bg-card/95 backdrop-blur rounded-full border border-border shadow-lg px-3 py-1.5 text-xs font-semibold text-foreground active:opacity-90"
          >
            Show all stops
          </button>
        )}
      </div>

      {/* Collapsible bottom sheet: directions CTA + scrollable stop list */}
      <div className="shrink-0 bg-card border-t border-border">
        {/* Directions CTA — next stop */}
        {nextStop && (
          <button
            onClick={openDirections}
            className="w-full bg-primary text-primary-foreground px-4 py-3 flex items-center gap-3 active:opacity-90 transition-opacity"
          >
            <Navigation className="h-5 w-5 shrink-0" />
            <div className="text-left flex-1 min-w-0">
              <p className="text-sm font-semibold truncate">
                Next: {nextStop.locations?.customers?.name || nextStop.locations?.name || "—"}
              </p>
              <p className="text-xs opacity-90 truncate">{nextStop.locations?.address}</p>
            </div>
            <ChevronRightArrow />
          </button>
        )}

        {/* Sheet header toggle */}
        <button
          onClick={() => setSheetOpen((s) => !s)}
          className="w-full px-4 py-2 flex items-center justify-between text-xs font-semibold text-muted-foreground uppercase tracking-wider hover:bg-muted/30"
          aria-expanded={sheetOpen}
        >
          <span>Stops ({visits.length})</span>
          {sheetOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}
        </button>

        {sheetOpen && (
          <div className="max-h-[38vh] overflow-y-auto">
            {visits.map((visit, idx) => {
              const isSel = visit.id === selectedId;
              const isDone = visit.status === "completed";
              const isInProg = visit.status === "in_progress";
              return (
                <div
                  key={visit.id}
                  className={cn(
                    "flex items-center gap-3 px-4 py-3 border-b border-border last:border-b-0 transition-colors",
                    isSel && "bg-primary/5"
                  )}
                >
                  <button
                    onClick={() => {
                      setSelectedId(visit.id);
                      setSheetOpen(true);
                    }}
                    className="flex items-center gap-3 flex-1 min-w-0 text-left"
                  >
                    <span
                      className={cn(
                        "flex items-center justify-center h-7 w-7 rounded-full text-xs font-bold shrink-0 border-2",
                        isDone
                          ? "bg-[hsl(142,71%,38%)] text-white border-[hsl(142,71%,38%)]"
                          : isInProg
                          ? "bg-[hsl(38,92%,50%)] text-white border-[hsl(38,92%,50%)]"
                          : isSel
                          ? "bg-[hsl(0,84%,55%)] text-white border-[hsl(0,84%,55%)]"
                          : "bg-card text-foreground border-border"
                      )}
                    >
                      {isDone ? <CheckCircle2 className="h-4 w-4" /> : idx + 1}
                    </span>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <p className={cn("text-sm font-semibold truncate", isDone && "text-muted-foreground line-through")}>
                          {visit.locations?.customers?.name || visit.locations?.name || "—"}
                        </p>
                        {isInProg && (
                          <span className="shrink-0 text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-[hsl(38,92%,50%)/0.15] text-[hsl(38,92%,40%)] inline-flex items-center gap-1">
                            <PlayCircle className="h-3 w-3" /> In progress
                          </span>
                        )}
                        {visit.kind !== "visit" && (
                          <span className="shrink-0 text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-accent text-accent-foreground">
                            {visit.kind === "job" ? "Job" : "Work Order"}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-muted-foreground truncate">{visit.locations?.address}</p>
                    </div>
                  </button>
                  {!isDone && visit.locations?.address && (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        const url = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(
                          fullStopAddress(visit.locations)
                        )}`;
                        window.open(url, "_blank");
                      }}
                      className="shrink-0 h-9 w-9 rounded-full bg-primary/10 text-primary inline-flex items-center justify-center active:scale-95 transition-transform"
                      aria-label="Get directions"
                      title="Get directions"
                    >
                      <Navigation className="h-4 w-4" />
                    </button>
                  )}
                  <button
                    onClick={() => navigate(stopHref(visit))}
                    className="shrink-0 text-xs font-semibold text-primary px-2 py-1 active:opacity-70"
                  >
                    Open
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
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
