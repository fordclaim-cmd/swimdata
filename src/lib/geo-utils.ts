/** Max distance in meters to allow GPS-verified check-in/out */
export const PROXIMITY_RADIUS_METERS = 150;

/** Haversine distance between two lat/lng points in meters */
export function haversineDistance(
  lat1: number, lng1: number,
  lat2: number, lng2: number
): number {
  const R = 6371000; // Earth radius in meters
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Hard ceiling on any position lookup. Platform `timeout` options are not
 * always honored (a pending permission prompt or a disabled location service
 * can hang forever), and GPS is monitoring-only here — it must never stall a
 * technician's check-in.
 */
const POSITION_TIMEOUT_MS = 8000;

function withTimeout<T>(p: Promise<T>, ms = POSITION_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("Location request timed out")), ms);
    p.then(
      (v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e); }
    );
  });
}

/** Get current position as a promise (works in browser + Capacitor) */
export async function getCurrentPosition(): Promise<{ lat: number; lng: number }> {
  return withTimeout(getCurrentPositionInner());
}

async function getCurrentPositionInner(): Promise<{ lat: number; lng: number }> {
  // Try Capacitor Geolocation first
  try {
    const { Geolocation } = await import("@capacitor/geolocation");
    const pos = await Geolocation.getCurrentPosition({ enableHighAccuracy: true, timeout: 7000 });
    return { lat: pos.coords.latitude, lng: pos.coords.longitude };
  } catch {
    // Fallback to browser Geolocation API
  }

  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error("Geolocation is not supported by this browser."));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
      (err) => reject(err),
      { enableHighAccuracy: true, timeout: 7000 }
    );
  });
}

/** Check if the user's current GPS position is within the proximity radius of a target */
export async function isNearLocation(
  targetLat: number,
  targetLng: number
): Promise<{ near: boolean; distance: number; userLat: number; userLng: number }> {
  const { lat, lng } = await getCurrentPosition();
  const distance = haversineDistance(lat, lng, targetLat, targetLng);
  return { near: distance <= PROXIMITY_RADIUS_METERS, distance, userLat: lat, userLng: lng };
}
