/**
 * Connectivity-aware upload scheduling.
 *
 * Photo/video uploads are big and slow. A tech on a metered hotspot burns
 * their data plan, and a phone at 12% battery drains itself pushing a 4 MB
 * video. This module owns the "may we upload right now?" decision and tells
 * the outboxes to resume the moment conditions improve.
 *
 * Nothing is ever dropped: pausing only delays the queue.
 */
import { Capacitor } from "@capacitor/core";
import { Network } from "@capacitor/network";
import { Device } from "@capacitor/device";

export type PauseReason = "offline" | "metered" | "low-power" | null;

export interface UploadConditions {
  online: boolean;
  /** "wifi" | "cellular" | "none" | "unknown" */
  connectionType: string;
  /** Cellular, a data-saver hint, or a Wi-Fi link the OS reports as metered. */
  metered: boolean;
  /** 0-1, or null when the platform won't say. */
  batteryLevel: number | null;
  charging: boolean;
  lowPower: boolean;
  allowed: boolean;
  reason: PauseReason;
}

export interface UploadPrefs {
  /** Hold uploads until the device is on unmetered Wi-Fi. */
  wifiOnly: boolean;
  /** Hold uploads while the battery is low and unplugged. */
  pauseOnLowPower: boolean;
}

const PREFS_KEY = "fbp_upload_prefs_v1";
const LOW_BATTERY = 0.2;

const DEFAULT_PREFS: UploadPrefs = { wifiOnly: false, pauseOnLowPower: true };

export function getUploadPrefs(): UploadPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_PREFS;
    return { ...DEFAULT_PREFS, ...(JSON.parse(raw) as Partial<UploadPrefs>) };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function setUploadPrefs(next: Partial<UploadPrefs>) {
  const merged = { ...getUploadPrefs(), ...next };
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(merged)); } catch { /* ignore */ }
  void refreshUploadConditions();
}

/* ------------------------------------------------------------------ */
/* Sampling                                                            */
/* ------------------------------------------------------------------ */

function webConnection(): any {
  if (typeof navigator === "undefined") return null;
  return (navigator as any).connection || (navigator as any).mozConnection || (navigator as any).webkitConnection || null;
}

async function sampleNetwork(): Promise<{ online: boolean; connectionType: string; metered: boolean }> {
  const conn = webConnection();
  const saveData = !!conn?.saveData;

  if (Capacitor.isNativePlatform()) {
    try {
      const s = await Network.getStatus();
      const type = s.connectionType || "unknown";
      return {
        online: s.connected,
        connectionType: type,
        // iOS/Android report "cellular" for hotspots too; saveData covers a
        // Wi-Fi link the user has flagged as metered.
        metered: type === "cellular" || saveData,
      };
    } catch { /* fall through to web sampling */ }
  }

  const type = conn?.type || (conn?.effectiveType ? "cellular" : "unknown");
  const online = typeof navigator === "undefined" ? true : navigator.onLine !== false;
  return {
    online,
    connectionType: type === "unknown" && online ? "unknown" : type,
    metered: saveData || type === "cellular",
  };
}

let batteryManager: any = null;

async function sampleBattery(): Promise<{ batteryLevel: number | null; charging: boolean }> {
  if (Capacitor.isNativePlatform()) {
    try {
      const info = await Device.getBatteryInfo();
      return {
        // -1 means "unknown" (the simulator, and a phone whose battery
        // monitoring is off). Unknown is not low: treating it as low paused
        // every upload at "-100%".
        batteryLevel: typeof info.batteryLevel === "number" && info.batteryLevel >= 0 ? info.batteryLevel : null,
        charging: !!info.isCharging,
      };
    } catch { /* fall through */ }
  }
  try {
    if (!batteryManager && typeof navigator !== "undefined" && (navigator as any).getBattery) {
      batteryManager = await (navigator as any).getBattery();
      ["levelchange", "chargingchange"].forEach((e) =>
        batteryManager.addEventListener(e, () => { void refreshUploadConditions(); }),
      );
    }
  } catch { /* unsupported */ }
  if (!batteryManager) return { batteryLevel: null, charging: false };
  return { batteryLevel: batteryManager.level ?? null, charging: !!batteryManager.charging };
}

/* ------------------------------------------------------------------ */
/* State                                                               */
/* ------------------------------------------------------------------ */

let current: UploadConditions = {
  online: true,
  connectionType: "unknown",
  metered: false,
  batteryLevel: null,
  charging: false,
  lowPower: false,
  allowed: true,
  reason: null,
};

type Listener = (c: UploadConditions) => void;
const listeners = new Set<Listener>();
const resumeHandlers = new Set<() => void>();

export function getUploadConditions(): UploadConditions {
  return current;
}

export function subscribeUploadConditions(fn: Listener): () => void {
  listeners.add(fn);
  fn(current);
  return () => { listeners.delete(fn); };
}

/** Called whenever uploads transition from paused to allowed. */
export function onUploadsResumable(fn: () => void): () => void {
  resumeHandlers.add(fn);
  return () => { resumeHandlers.delete(fn); };
}

function evaluate(
  net: { online: boolean; connectionType: string; metered: boolean },
  batt: { batteryLevel: number | null; charging: boolean },
): UploadConditions {
  const prefs = getUploadPrefs();
  const lowPower =
    batt.batteryLevel !== null && batt.batteryLevel >= 0 && batt.batteryLevel <= LOW_BATTERY && !batt.charging;

  let reason: PauseReason = null;
  if (!net.online) reason = "offline";
  else if (prefs.pauseOnLowPower && lowPower) reason = "low-power";
  else if (prefs.wifiOnly && net.metered) reason = "metered";

  return {
    ...net,
    ...batt,
    lowPower,
    allowed: reason === null,
    reason,
  };
}

export async function refreshUploadConditions(): Promise<UploadConditions> {
  const [net, batt] = await Promise.all([sampleNetwork(), sampleBattery()]);
  const next = evaluate(net, batt);
  const wasBlocked = !current.allowed;
  const changed =
    next.allowed !== current.allowed ||
    next.reason !== current.reason ||
    next.connectionType !== current.connectionType ||
    next.metered !== current.metered ||
    next.lowPower !== current.lowPower ||
    next.batteryLevel !== current.batteryLevel ||
    next.charging !== current.charging;

  current = next;
  if (changed) listeners.forEach((l) => { try { l(next); } catch { /* ignore */ } });
  if (wasBlocked && next.allowed) {
    resumeHandlers.forEach((h) => { try { h(); } catch { /* ignore */ } });
  }
  return next;
}

/** Fresh read — use this to gate an upload attempt. */
export async function canUploadNow(): Promise<UploadConditions> {
  return refreshUploadConditions();
}

export function pauseLabel(reason: PauseReason): string {
  switch (reason) {
    case "offline": return "No connection — photos are saved and will upload automatically.";
    case "metered": return "Paused on cellular/metered data — will resume on Wi-Fi.";
    case "low-power": return "Paused to save battery — will resume when charging or above 20%.";
    default: return "";
  }
}

let started = false;

export function startUploadConditionsWatch() {
  if (started || typeof window === "undefined") return;
  started = true;

  void refreshUploadConditions();

  window.addEventListener("online", () => { void refreshUploadConditions(); });
  window.addEventListener("offline", () => { void refreshUploadConditions(); });

  const conn = webConnection();
  try { conn?.addEventListener?.("change", () => { void refreshUploadConditions(); }); } catch { /* ignore */ }

  if (Capacitor.isNativePlatform()) {
    try { void Network.addListener("networkStatusChange", () => { void refreshUploadConditions(); }); } catch { /* ignore */ }
  }

  // Battery level and metered flags change without firing any event on some
  // devices, so poll slowly as a backstop.
  setInterval(() => { void refreshUploadConditions(); }, 60_000);
}
