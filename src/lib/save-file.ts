import { Capacitor } from "@capacitor/core";

/**
 * Saving a blob from a mobile webview: anchor `download` is ignored inside
 * iOS WKWebView (and most in-app browsers). On a native build we write the
 * file to the app cache and open the OS share sheet (Save to Photos / Files);
 * on the web we fall back to Web Share, then to a plain anchor download.
 */
export async function saveBlob(blob: Blob, filename: string): Promise<boolean> {
  // 1. Native (Capacitor) — most reliable path on iOS/Android.
  if (Capacitor.isNativePlatform()) {
    try {
      const [{ Filesystem, Directory }, { Share }] = await Promise.all([
        import("@capacitor/filesystem"),
        import("@capacitor/share"),
      ]);
      const base64 = await blobToBase64(blob);
      const safeName = filename.replace(/[^\w.-]+/g, "_") || `download-${Date.now()}.jpg`;
      const written = await Filesystem.writeFile({
        path: safeName,
        data: base64,
        directory: Directory.Cache,
      });
      await Share.share({ title: safeName, url: written.uri });
      return true;
    } catch (e: unknown) {
      // User dismissed the share sheet — nothing went wrong.
      const msg = e instanceof Error ? e.message : String(e ?? "");
      if (/cancel|abort|dismiss/i.test(msg)) return true;
      // Otherwise fall through to the web paths below.
    }
  }

  // 2. Web Share with files (mobile browsers).
  try {
    const nav = navigator as Navigator & {
      canShare?: (data?: ShareData) => boolean;
      share?: (data: ShareData) => Promise<void>;
    };
    const file = new File([blob], filename, { type: blob.type || "image/jpeg" });
    if (nav.share && nav.canShare?.({ files: [file] })) {
      await nav.share({ files: [file], title: filename });
      return true;
    }
  } catch (e: unknown) {
    if (e instanceof DOMException && e.name === "AbortError") return true;
  }

  // 3. Classic anchor download (desktop).
  downloadViaAnchor(blob, filename);
  return true;
}

/**
 * A plain browser download. The anchor is attached before the click (Firefox
 * ignores a detached one) and the URL is revoked a minute later rather than
 * straight away, which some browsers do before the download has started.
 */
export function downloadViaAnchor(blob: Blob, filename: string): void {
  const objUrl = URL.createObjectURL(blob);
  try {
    const a = document.createElement("a");
    a.href = objUrl;
    a.download = filename;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(objUrl), 60_000);
  }
}

/**
 * Saves a CSV export. In the native app it goes to the share sheet through
 * saveBlob, because WKWebView ignores `<a download>` and the export did
 * nothing. The web keeps a plain download and skips saveBlob's Web Share
 * step, so a desktop browser never opens a share dialog for a spreadsheet.
 * Resolves false only when every route failed.
 */
export async function saveCsv(csv: string, filename: string): Promise<boolean> {
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  if (Capacitor.isNativePlatform()) return saveBlob(blob, filename);
  try {
    downloadViaAnchor(blob, filename);
    return true;
  } catch {
    return false;
  }
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => {
      const result = String(reader.result || "");
      resolve(result.slice(result.indexOf(",") + 1));
    };
    reader.readAsDataURL(blob);
  });
}
