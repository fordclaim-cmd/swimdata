import { Capacitor } from "@capacitor/core";

/**
 * CompanyCam-style video compression.
 *
 * - Native (iOS/Android via Capacitor): uses the @capgo/capacitor-video-editor
 *   plugin to transcode to 720p H.264, ~2 Mbps. Typically 60-85% smaller.
 * - Web: no real transcoder in the browser. We return the original file but
 *   refuse anything over `maxBytes` (default 100 MB) so techs don't accidentally
 *   upload a 4K ProRes clip from a desktop.
 */
type UnknownRecord = Record<string, unknown>;

/** Dynamic import of an optional native-only dependency. */
async function optionalImport(spec: string): Promise<UnknownRecord | null> {
  try {
    return (await import(/* @vite-ignore */ spec)) as UnknownRecord;
  } catch {
    return null;
  }
}

export async function compressVideo(
  file: File | Blob,
  opts: { maxHeight?: number; bitrate?: number; maxBytes?: number } = {},
): Promise<Blob> {
  const { maxHeight = 720, bitrate = 2_000_000, maxBytes = 100 * 1024 * 1024 } = opts;
  if (!(file instanceof Blob)) return file;
  if (file.type && !file.type.startsWith("video/")) return file;

  if (Capacitor.isNativePlatform()) {
    try {
      // Dynamic import so web bundles don't choke if plugin isn't installed yet.
      const mod = await optionalImport("@capgo/capacitor-video-editor");
      const VideoEditor = mod?.VideoEditor as
        | { transcodeVideo?: (o: UnknownRecord) => Promise<{ outputPath: string }> }
        | undefined;
      if (!VideoEditor?.transcodeVideo) return file;

      // Plugin needs a file path. Write blob to a temp cache file.
      const fs = await optionalImport("@capacitor/filesystem");
      if (!fs) return file;
      const Filesystem = fs.Filesystem as {
        writeFile: (o: UnknownRecord) => Promise<{ uri: string }>;
        readFile: (o: UnknownRecord) => Promise<{ data: string | Blob }>;
      };
      const Directory = fs.Directory as Record<string, string>;
      const name = `vid_${Date.now()}.mp4`;
      const base64 = await blobToBase64(file);
      const written = await Filesystem.writeFile({
        path: name,
        data: base64,
        directory: Directory.Cache,
      });

      const out = await VideoEditor.transcodeVideo({
        path: written.uri,
        height: maxHeight,
        videoBitrate: bitrate,
      });

      const read = await Filesystem.readFile({ path: out.outputPath });
      return base64ToBlob(read.data as string, "video/mp4");
    } catch (e) {
      console.warn("[video-compress] native transcode failed, uploading original", e);
      return file;
    }
  }

  if (file.size > maxBytes) {
    throw new Error(
      `Video is ${(file.size / 1024 / 1024).toFixed(0)} MB. Please trim it under ${Math.round(maxBytes / 1024 / 1024)} MB before uploading.`,
    );
  }
  return file;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onloadend = () => {
      const s = String(r.result || "");
      resolve(s.split(",")[1] || "");
    };
    r.onerror = reject;
    r.readAsDataURL(blob);
  });
}

function base64ToBlob(b64: string, type: string): Blob {
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type });
}