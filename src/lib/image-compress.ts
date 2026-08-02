/**
 * CompanyCam-style client-side compression. Downscales images to a
 * max edge (default 1600px) and re-encodes as JPEG ~q0.75 before upload.
 * Cuts typical phone-camera uploads from 4-8 MB → 200-500 KB.
 */
export async function compressImage(
  file: File | Blob,
  opts: { maxEdge?: number; quality?: number; mimeType?: string } = {},
): Promise<Blob> {
  const { maxEdge = 1600, quality = 0.75, mimeType = "image/jpeg" } = opts;
  if (!(file instanceof Blob)) return file;
  if (file.type && file.type.startsWith("image/") === false) return file;

  const supportsAutoOrient = await hasCreateImageBitmapOrientation();
  // If native orientation is supported, read EXIF as 1 (no-op transform).
  // Otherwise, read EXIF from the raw JPEG bytes and rotate on canvas.
  let orientation = 1;
  if (!supportsAutoOrient && (file.type === "image/jpeg" || file.type === "image/jpg" || !file.type)) {
    try { orientation = (await readExifOrientation(file)) || 1; } catch { orientation = 1; }
  }

  const bitmap = await createImageBitmapSafe(file, supportsAutoOrient);
  if (!bitmap) return file;

  const { width, height } = bitmap;
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  const w = Math.round(width * scale);
  const h = Math.round(height * scale);

  // Swap output dimensions for 90/270deg rotations.
  const swap = orientation >= 5 && orientation <= 8;
  const outW = swap ? h : w;
  const outH = swap ? w : h;

  const canvas = typeof OffscreenCanvas !== "undefined"
    ? new OffscreenCanvas(outW, outH)
    : Object.assign(document.createElement("canvas"), { width: outW, height: outH });
  const ctx = (canvas as HTMLCanvasElement).getContext("2d");
  if (!ctx) return file;
  applyExifTransform(ctx as CanvasRenderingContext2D, orientation, w, h);
  ctx.drawImage(bitmap as CanvasImageSource, 0, 0, w, h);
  if ("close" in bitmap && typeof (bitmap as ImageBitmap).close === "function") {
    (bitmap as ImageBitmap).close();
  }

  if ("convertToBlob" in canvas) {
    try {
      return await (canvas as OffscreenCanvas).convertToBlob({ type: mimeType, quality });
    } catch {
      /* fall through */
    }
  }
  return await new Promise<Blob>((resolve) =>
    (canvas as HTMLCanvasElement).toBlob((b) => resolve(b ?? (file as Blob)), mimeType, quality),
  );
}

async function createImageBitmapSafe(
  blob: Blob,
  autoOrient: boolean,
): Promise<ImageBitmap | HTMLImageElement | null> {
  try {
    if (typeof createImageBitmap === "function") {
      if (autoOrient) {
        // Ask the browser to auto-orient via EXIF.
        return await createImageBitmap(blob, { imageOrientation: "from-image" } as any);
      }
      return await createImageBitmap(blob);
    }
  } catch { /* HEIC / unsupported – fall through */ }
  return await new Promise<HTMLImageElement | null>((resolve) => {
    const img = new Image();
    const url = URL.createObjectURL(blob);
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
    img.src = url;
  });
}

/**
 * Feature-detect whether createImageBitmap honors
 * { imageOrientation: "from-image" }. Older Safari/Android WebViews accept
 * the option but silently ignore it, so we probe with a tiny EXIF-rotated
 * JPEG (orientation=6, i.e. 90deg CW). If the returned bitmap has the
 * rotated dimensions, auto-orient is supported.
 */
let _autoOrientCache: boolean | null = null;
async function hasCreateImageBitmapOrientation(): Promise<boolean> {
  if (_autoOrientCache !== null) return _autoOrientCache;
  if (typeof createImageBitmap !== "function") return (_autoOrientCache = false);
  try {
    // 2x1 JPEG with EXIF orientation=6 (rotate 90 CW → should appear 1x2)
    const bytes = Uint8Array.from(atob(ORIENTATION_PROBE_B64), (c) => c.charCodeAt(0));
    const probe = new Blob([bytes], { type: "image/jpeg" });
    const bmp = await createImageBitmap(probe, { imageOrientation: "from-image" } as any);
    const oriented = bmp.width === 1 && bmp.height === 2;
    if ("close" in bmp) bmp.close();
    return (_autoOrientCache = oriented);
  } catch {
    return (_autoOrientCache = false);
  }
}

// Minimal 2x1 white JPEG with EXIF Orientation=6. Generated offline.
const ORIENTATION_PROBE_B64 =
  "/9j/4AAQSkZJRgABAQEASABIAAD/4QA4RXhpZgAATU0AKgAAAAgAAQEyAAIAAAAEAAAAGgAAAAAABgADAQMAAQAAAAYAAAAAAAAAAAA=";

/** Read EXIF Orientation tag (1..8) from a JPEG blob. Returns 1 on any failure. */
async function readExifOrientation(blob: Blob): Promise<number> {
  const buf = await blob.slice(0, 128 * 1024).arrayBuffer();
  const view = new DataView(buf);
  if (view.byteLength < 4 || view.getUint16(0) !== 0xffd8) return 1; // not JPEG
  let offset = 2;
  while (offset < view.byteLength) {
    if (view.getUint8(offset) !== 0xff) return 1;
    const marker = view.getUint8(offset + 1);
    offset += 2;
    if (marker === 0xe1) {
      // APP1
      const size = view.getUint16(offset);
      if (view.getUint32(offset + 2) !== 0x45786966) return 1; // "Exif"
      const tiff = offset + 8;
      const little = view.getUint16(tiff) === 0x4949;
      const get16 = (o: number) => view.getUint16(o, little);
      const get32 = (o: number) => view.getUint32(o, little);
      if (get16(tiff + 2) !== 0x002a) return 1;
      const ifd0 = tiff + get32(tiff + 4);
      const entries = get16(ifd0);
      for (let i = 0; i < entries; i++) {
        const entry = ifd0 + 2 + i * 12;
        if (get16(entry) === 0x0112) {
          return get16(entry + 8) || 1;
        }
      }
      offset += size;
    } else if ((marker & 0xff00) === 0xff00) {
      const size = view.getUint16(offset);
      offset += size;
    } else {
      break;
    }
  }
  return 1;
}

/** Apply the canvas transform matching a given EXIF orientation (w,h = un-rotated bitmap size). */
function applyExifTransform(
  ctx: CanvasRenderingContext2D,
  orientation: number,
  w: number,
  h: number,
) {
  switch (orientation) {
    case 2: ctx.transform(-1, 0, 0, 1, w, 0); break;               // flip X
    case 3: ctx.transform(-1, 0, 0, -1, w, h); break;              // 180
    case 4: ctx.transform(1, 0, 0, -1, 0, h); break;               // flip Y
    case 5: ctx.transform(0, 1, 1, 0, 0, 0); break;                // transpose
    case 6: ctx.transform(0, 1, -1, 0, h, 0); break;               // 90 CW
    case 7: ctx.transform(0, -1, -1, 0, h, w); break;              // transverse
    case 8: ctx.transform(0, -1, 1, 0, 0, w); break;               // 90 CCW
    default: break;
  }
}

/**
 * Best-effort geotag capture (CompanyCam-style). Uses the Capacitor
 * Geolocation plugin on native (iOS/Android) so we go through the
 * platform permission flow, and falls back to the browser API on web.
 * Resolves quickly so upload UX isn't blocked.
 */
export async function captureGeotag(timeoutMs = 8000): Promise<{ lat: number; lng: number } | null> {
  // Native path — required on iOS/Android because navigator.geolocation
  // in a WKWebView often resolves with no error but never fires.
  try {
    const { Capacitor } = await import("@capacitor/core");
    if (Capacitor?.isNativePlatform?.()) {
      const { Geolocation } = await import("@capacitor/geolocation");
      try {
        const perm = await Geolocation.checkPermissions();
        if (perm.location !== "granted") {
          const req = await Geolocation.requestPermissions();
          if (req.location !== "granted") return null;
        }
        const pos = await Geolocation.getCurrentPosition({
          enableHighAccuracy: true,
          timeout: timeoutMs,
          maximumAge: 60_000,
        });
        return { lat: pos.coords.latitude, lng: pos.coords.longitude };
      } catch (e) {
        console.warn("[geotag] native capture failed:", e);
        return null;
      }
    }
  } catch { /* not running under Capacitor — fall through to web */ }

  if (typeof navigator === "undefined" || !navigator.geolocation) return null;
  return await new Promise((resolve) => {
    const done = (v: { lat: number; lng: number } | null) => resolve(v);
    const t = setTimeout(() => {
      console.warn("[geotag] web capture timed out after", timeoutMs, "ms");
      done(null);
    }, timeoutMs);
    navigator.geolocation.getCurrentPosition(
      (pos) => { clearTimeout(t); done({ lat: pos.coords.latitude, lng: pos.coords.longitude }); },
      (err) => {
        clearTimeout(t);
        console.warn("[geotag] web capture denied/failed:", err.code, err.message);
        done(null);
      },
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 60_000 },
    );
  });
}