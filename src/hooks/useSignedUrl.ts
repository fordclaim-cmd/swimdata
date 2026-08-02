import { useState, useEffect } from "react";
import { getSignedUrl } from "@/lib/storage-utils";

/**
 * React hook to resolve a stored path (or legacy public URL) into a signed URL.
 * Returns the signed URL or null while loading.
 */
export function useSignedUrl(storedValue: string | null | undefined): string | null {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!storedValue) {
      setUrl(null);
      return;
    }
    let cancelled = false;
    getSignedUrl(storedValue).then((signed) => {
      if (!cancelled) setUrl(signed);
    });
    return () => { cancelled = true; };
  }, [storedValue]);

  return url;
}

/**
 * React hook to resolve an array of objects with a URL field into signed URLs.
 * Returns the same array with the URL field replaced by signed URLs.
 */
export function useSignedUrls<T extends Record<string, any>>(
  items: T[],
  urlField: keyof T
): T[] {
  const [resolved, setResolved] = useState<T[]>(items);

  useEffect(() => {
    if (!items.length) {
      setResolved([]);
      return;
    }

    let cancelled = false;
    Promise.all(
      items.map(async (item) => {
        const original = item[urlField] as string;
        if (!original) return item;
        const signed = await getSignedUrl(original);
        return { ...item, [urlField]: signed || original };
      })
    ).then((result) => {
      if (!cancelled) setResolved(result);
    });

    return () => { cancelled = true; };
  }, [items, urlField]);

  return resolved;
}
