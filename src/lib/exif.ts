import piexif from "piexifjs";

/**
 * Value for the EXIF `Software` tag.
 *
 * Deliberately the PRODUCT, not a company. Three reasons:
 *
 * 1. The tag was "Florida's Best Pools CRM" for every photo of every tenant.
 *    These files go to homeowners in visit reports and are kept as evidence of
 *    work done, and EXIF travels with the file long after it leaves the app —
 *    so that string was a durable, false claim of provenance on 25 other
 *    companies' work.
 * 2. `Software` is defined as the software that produced the image, not who
 *    took it. Attribution to a person or company belongs in `Artist` /
 *    `Copyright`, and `injectExif` is not given the tenant to put there.
 * 3. It keeps this leaf module dependency-free. Importing `PRODUCT_NAME` from
 *    `@/lib/company` would pull the supabase client and the auth context into
 *    `native-photo-queue`, which imports this file. Kept in sync by hand with
 *    `PRODUCT_NAME` in src/lib/company.ts — safe to duplicate precisely
 *    because it names no tenant.
 */
const EXIF_SOFTWARE = "OnePolerApp";

/**
 * Inject EXIF GPS + DateTimeOriginal into a JPEG blob so that downloaded
 * photos carry the technician's capture location and original timestamp.
 * The canvas re-encode in compressImage() strips EXIF, so this runs after.
 */
export async function injectExif(
  jpegBlob: Blob,
  meta: {
    lat?: number | null;
    lng?: number | null;
    takenAt?: string | null;
    caption?: string | null;
  },
): Promise<Blob> {
  // Coerce to image/jpeg — storage downloads sometimes come back as
  // application/octet-stream which would otherwise skip EXIF injection.
  const src = jpegBlob.type === "image/jpeg"
    ? jpegBlob
    : new Blob([jpegBlob], { type: "image/jpeg" });
  try {
    let dataUrl = await blobToDataUrl(src);
    // piexifjs requires a data:image/jpeg;base64 prefix. Rewrite if needed.
    if (!dataUrl.startsWith("data:image/jpeg")) {
      const commaIdx = dataUrl.indexOf(",");
      if (commaIdx > -1) {
        dataUrl = "data:image/jpeg;base64," + dataUrl.slice(commaIdx + 1);
      }
    }
    const exifObj: any = { "0th": {}, Exif: {}, GPS: {}, Interop: {}, "1st": {}, thumbnail: null };

    if (meta.takenAt) {
      const d = new Date(meta.takenAt);
      if (!isNaN(d.getTime())) {
        const s = formatExifDate(d);
        exifObj.Exif[piexif.ExifIFD.DateTimeOriginal] = s;
        exifObj.Exif[piexif.ExifIFD.DateTimeDigitized] = s;
        exifObj["0th"][piexif.ImageIFD.DateTime] = s;
      }
    }

    if (meta.lat != null && meta.lng != null) {
      exifObj.GPS[piexif.GPSIFD.GPSLatitudeRef] = meta.lat >= 0 ? "N" : "S";
      exifObj.GPS[piexif.GPSIFD.GPSLatitude] = piexif.GPSHelper.degToDmsRational(Math.abs(meta.lat));
      exifObj.GPS[piexif.GPSIFD.GPSLongitudeRef] = meta.lng >= 0 ? "E" : "W";
      exifObj.GPS[piexif.GPSIFD.GPSLongitude] = piexif.GPSHelper.degToDmsRational(Math.abs(meta.lng));
      // GPS timestamp (UTC) so Photos/Lightroom/Google Photos read a complete GPS block.
      if (meta.takenAt) {
        const d = new Date(meta.takenAt);
        if (!isNaN(d.getTime())) {
          exifObj.GPS[piexif.GPSIFD.GPSDateStamp] =
            `${d.getUTCFullYear()}:${pad(d.getUTCMonth() + 1)}:${pad(d.getUTCDate())}`;
          exifObj.GPS[piexif.GPSIFD.GPSTimeStamp] = [
            [d.getUTCHours(), 1],
            [d.getUTCMinutes(), 1],
            [d.getUTCSeconds(), 1],
          ];
        }
      }
    }

    if (meta.caption) {
      // ASCII-only tags: strip anything piexifjs can't encode.
      const ascii = meta.caption.replace(/[^\x20-\x7E]/g, "").slice(0, 200);
      if (ascii) exifObj["0th"][piexif.ImageIFD.ImageDescription] = ascii;
    }
    exifObj["0th"][piexif.ImageIFD.Software] = EXIF_SOFTWARE;

    const exifBytes = piexif.dump(exifObj);
    const newDataUrl = piexif.insert(exifBytes, dataUrl);
    return dataUrlToBlob(newDataUrl);
  } catch (e) {
    console.warn("[exif] inject failed:", e);
    return src;
  }
}

function pad(n: number) { return n.toString().padStart(2, "0"); }
function formatExifDate(d: Date) {
  return `${d.getFullYear()}:${pad(d.getMonth() + 1)}:${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result as string);
    fr.onerror = () => reject(fr.error);
    fr.readAsDataURL(blob);
  });
}

function dataUrlToBlob(dataUrl: string): Blob {
  const [head, b64] = dataUrl.split(",");
  const mime = /data:(.*?);base64/.exec(head)?.[1] || "image/jpeg";
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: mime });
}