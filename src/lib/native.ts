import { Capacitor } from "@capacitor/core";

/**
 * The one place gating code asks "am I inside the Capacitor shell?".
 * Tests mock this module instead of @capacitor/core.
 */
export function isNative(): boolean {
  return Capacitor.isNativePlatform();
}

export function nativePlatform(): "ios" | "android" | "web" {
  const p = Capacitor.getPlatform();
  return p === "ios" || p === "android" ? p : "web";
}
