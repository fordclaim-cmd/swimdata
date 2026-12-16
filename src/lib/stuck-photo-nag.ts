export const STUCK_PHOTO_NAG_EVENT = "open-stuck-photo-nag";

/** Opens the stuck-photo prompt from anywhere (banner, pending list, etc.). */
export function openStuckPhotoNag() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(STUCK_PHOTO_NAG_EVENT));
}
