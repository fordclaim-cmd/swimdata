import { useState, useEffect } from "react";
import { getCachedSignedUrl, resolveSignedUrls } from "@/lib/signed-url-cache";

interface StorageImageProps extends React.ImgHTMLAttributes<HTMLImageElement> {
  /** The stored path (bucket/path) or legacy public URL */
  storedPath: string | null | undefined;
  /** Optional transform for thumbnails */
  transform?: { width?: number; height?: number; quality?: number };
}

/**
 * Drop-in replacement for <img> that automatically resolves
 * stored paths (or legacy public URLs) into signed URLs.
 */
export function StorageImage({ storedPath, alt, transform, loading, decoding, ...props }: StorageImageProps) {
  // Hydrate synchronously from cache to avoid a render flash and a redundant
  // network round-trip when the URL was already signed by a sibling component.
  const initial = storedPath && !storedPath.startsWith("data:") && !storedPath.startsWith("blob:")
    ? getCachedSignedUrl(storedPath, transform)
    : (storedPath ?? null);
  const [src, setSrc] = useState<string | null>(initial);

  useEffect(() => {
    if (!storedPath) {
      setSrc(null);
      return;
    }
    if (storedPath.startsWith("data:") || storedPath.startsWith("blob:")) {
      setSrc(storedPath);
      return;
    }
    const cached = getCachedSignedUrl(storedPath, transform);
    if (cached) {
      setSrc(cached);
      return;
    }
    let cancelled = false;
    resolveSignedUrls([storedPath], transform).then((map) => {
      if (!cancelled) setSrc(map.get(storedPath) ?? null);
    });
    return () => { cancelled = true; };
  }, [storedPath, transform?.width, transform?.height, transform?.quality]);

  if (!src) return null;

  return (
    <img
      src={src}
      alt={alt || ""}
      loading={loading ?? "lazy"}
      decoding={decoding ?? "async"}
      {...props}
    />
  );
}
