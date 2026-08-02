import piexif from "piexifjs";

/**
 * Inject EXIF GPS + DateTimeOriginal into a JPEG blob so that downloaded
 * photos carry the technician's capture location and original timestamp.
 * The canvas re-encode in compressImage() strips EXIF, so this runs after.
 */
export async function injectExif(
  jpegBlob: Blob,
  meta: { lat?: number | null; lng?: number | null; takenAt?: string | null },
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
    }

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