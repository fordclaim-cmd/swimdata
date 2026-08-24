import { Capacitor } from "@capacitor/core";
import { Camera, CameraResultType, CameraSource } from "@capacitor/camera";
import { supabase } from "@/integrations/supabase/client";
import { compressImage, captureGeotag } from "@/lib/image-compress";
import { tenantPath } from "@/lib/storage-paths";
import { toast as sonnerToast } from "sonner";

/** Uploads here are silent-failure hazards: make every rejection visible. */
function reportFailure(where: string, err: unknown) {
  console.error(`[takePhoto] ${where}:`, err);
  sonnerToast.error("Photo could not be saved", {
    description: "Check your connection and try attaching it again.",
  });
}

export type PhotoMeta = {
  path: string;
  lat: number | null;
  lng: number | null;
  takenAt: string;
};

/**
 * THE BUCKET THIS USED TO WRITE TO DOES NOT EXIST.
 *
 * Every capture here uploaded to `visit-photos/mobile/<timestamp>.jpg`. There is
 * no `visit-photos` bucket in this project -- the photo bucket is
 * `location-photos` -- so every call failed with "Bucket not found" and the
 * technician got "Photo could not be saved". This is the checklist-photo button
 * on Visit Detail, i.e. a screen used on every single visit.
 *
 * It also had no tenant prefix. `location-photos` is fenced on the first path
 * segment being the company id, so even against the right bucket the upload
 * would have been rejected. companyId is now required rather than looked up
 * here, matching uploadLocationPhoto: the caller always knows it, and a lookup
 * that can return null turns a hard failure into a silent one.
 */
export async function takePhoto(
  companyId: string,
  source: "camera" | "library" = "camera",
): Promise<string | null> {
  const meta = await takePhotoWithMeta(companyId, source);
  return meta?.path ?? null;
}

/**
 * CompanyCam-style capture: client-side compress + geotag in parallel,
 * then upload. Returns the storage path plus capture metadata.
 */
export async function takePhotoWithMeta(
  companyId: string,
  source: "camera" | "library" = "camera",
): Promise<PhotoMeta | null> {
  if (!companyId) {
    reportFailure("missing tenant", new Error("companyId is required to upload a photo"));
    return null;
  }
  try {
    // Kick off geolocation immediately — runs in parallel with the capture UI.
    const geoPromise = source === "camera" ? captureGeotag() : Promise.resolve(null);

    if (Capacitor.isNativePlatform()) {
      const image = await Camera.getPhoto({
        quality: 75,
        allowEditing: false,
        // Uri keeps multi-MB images off the JS bridge: we read the file
        // straight from disk instead of round-tripping base64.
        resultType: CameraResultType.Uri,
        source: source === "library" ? CameraSource.Photos : CameraSource.Camera,
        width: 1600,
        height: 1600,
      });

      const src = image.webPath || image.path;
      if (!src) return null;

      // crypto.randomUUID over Date.now(): two captures inside the same
      // millisecond would otherwise collide and the second would overwrite the
      // first, which is easy to do with a burst of checklist photos.
      const path = tenantPath(companyId, "location-photos", "checklist", `${crypto.randomUUID()}.jpg`);
      const rawBlob = await (await fetch(src)).blob();
      const blob = await compressImage(rawBlob, { maxEdge: 1600, quality: 0.75 });

      const { error } = await supabase.storage
        .from("location-photos")
        .upload(path, blob, { contentType: "image/jpeg" });

      if (error) { reportFailure("native upload", error); return null; }

      const geo = await geoPromise;
      return { path: `location-photos/${path}`, lat: geo?.lat ?? null, lng: geo?.lng ?? null, takenAt: new Date().toISOString() };
    } else {
      // Web fallback - use file input
      return new Promise<PhotoMeta | null>((resolve) => {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = "image/*";
        if (source === "camera") input.capture = "environment";
        input.onchange = async (e) => {
          const file = (e.target as HTMLInputElement).files?.[0];
          if (!file) { resolve(null); return; }

          const compressed = await compressImage(file, { maxEdge: 1600, quality: 0.75 });
          const path = tenantPath(companyId, "location-photos", "checklist", `${crypto.randomUUID()}.jpg`);
          const { error } = await supabase.storage
            .from("location-photos")
            .upload(path, compressed, { contentType: "image/jpeg" });

          if (error) { reportFailure("web upload", error); resolve(null); return; }

          const geo = await geoPromise;
          resolve({ path: `location-photos/${path}`, lat: geo?.lat ?? null, lng: geo?.lng ?? null, takenAt: new Date().toISOString() });
        };
        input.click();
      });
    }
  } catch (err) {
    console.error("Camera error:", err);
    return null;
  }
}

