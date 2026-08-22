import { Capacitor } from "@capacitor/core";
import { useIsMobile } from "@/hooks/use-mobile";

function shouldDialLink(isMobile: boolean): boolean {
  return Capacitor.isNativePlatform() || isMobile;
}

export function getPhoneHref(phone: string | null | undefined, isMobile: boolean): string | undefined {
  if (!phone) return undefined;
  if (shouldDialLink(isMobile)) {
    return `openphone://dial?number=${encodeURIComponent(phone)}`;
  }
  return undefined;
}

export function getTelHref(phone: string | null | undefined, isMobile: boolean): string | undefined {
  if (!phone) return undefined;
  if (shouldDialLink(isMobile)) {
    return `tel:${phone}`;
  }
  return undefined;
}

/**
 * Returns a click-to-dial OpenPhone URL only on native/mobile platforms.
 * On desktop web the phone number is rendered as plain text so users can copy it.
 */
export function usePhoneHref(phone: string | null | undefined): string | undefined {
  const isMobile = useIsMobile();
  return getPhoneHref(phone, isMobile);
}

/**
 * Returns a standard tel: URL only on native/mobile platforms.
 * On desktop web the phone number is rendered as plain text so users can copy it.
 */
export function useTelHref(phone: string | null | undefined): string | undefined {
  const isMobile = useIsMobile();
  return getTelHref(phone, isMobile);
}

