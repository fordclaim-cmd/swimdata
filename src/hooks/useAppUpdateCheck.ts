import { useEffect, useState } from "react";
import { App } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import { supabase } from "@/integrations/supabase/client";

export type AppUpdateInfo = {
  platform: string;
  currentVersion: string;
  latestVersion: string;
  minimumVersion: string;
  storeUrl: string | null;
  releaseNotes: string | null;
  isBlocking: boolean;
};

type AppVersionRow = {
  platform: string;
  minimum_version: string;
  latest_version: string;
  store_url: string | null;
  release_notes: string | null;
  is_blocking: boolean;
  enabled: boolean;
};

/**
 * Compare two semantic-ish version strings (e.g. "1.2.3").
 * Returns 1 if a > b, -1 if a < b, 0 if equal.
 */
function compareVersions(a: string, b: string): number {
  const parse = (v: string) =>
    v
      .replace(/^[vV]/, "")
      .split(/[.-]/)
      .map((part) => {
        const num = parseInt(part, 10);
        return Number.isNaN(num) ? part.toLowerCase() : num;
      });

  const left = parse(a);
  const right = parse(b);
  const max = Math.max(left.length, right.length);

  for (let i = 0; i < max; i++) {
    const x = left[i] ?? 0;
    const y = right[i] ?? 0;

    if (typeof x === "number" && typeof y === "number") {
      if (x > y) return 1;
      if (x < y) return -1;
    } else {
      const xs = String(x);
      const ys = String(y);
      if (xs > ys) return 1;
      if (xs < ys) return -1;
    }
  }

  return 0;
}

async function getCurrentVersion(): Promise<string> {
  if (Capacitor.isNativePlatform()) {
    try {
      const info = await App.getInfo();
      return info.version || info.build || "0.0.0";
    } catch {
      return "0.0.0";
    }
  }
  return (import.meta.env.VITE_APP_VERSION as string | undefined) || "0.0.0";
}

/**
 * Checks the running app version against the configured latest/minimum
 * versions in public.app_versions. Works for web, iOS, and Android.
 *
 * The check is best-effort: failures never block the app.
 */
export function useAppUpdateCheck() {
  const [update, setUpdate] = useState<AppUpdateInfo | null>(null);
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    let cancelled = false;

    async function check() {
      try {
        // In-app download prompts are for native apps only. The web app updates
        // automatically on refresh, so we skip the check there.
        if (!Capacitor.isNativePlatform()) {
          if (!cancelled) setChecked(true);
          return;
        }

        const platform = Capacitor.getPlatform();
        const currentVersion = await getCurrentVersion();

        const { data, error } = (await (supabase as any)
          .from("app_versions")
          .select("*")
          .eq("platform", platform)
          .eq("enabled", true)
          .single()) as { data: AppVersionRow | null; error: Error | null };

        if (error || !data || cancelled) return;

        const isOutdated = compareVersions(currentVersion, data.latest_version) < 0;
        const isBlocked = compareVersions(currentVersion, data.minimum_version) < 0;

        if (isOutdated || isBlocked) {
          setUpdate({
            platform,
            currentVersion,
            latestVersion: data.latest_version,
            minimumVersion: data.minimum_version,
            storeUrl: data.store_url,
            releaseNotes: data.release_notes,
            isBlocking: isBlocked || data.is_blocking,
          });
        }
      } catch (err) {
        // Never let a version-check failure break the app.
        if (import.meta.env.DEV) console.debug("App version check failed:", err);
      } finally {
        if (!cancelled) setChecked(true);
      }
    }

    check();
    return () => {
      cancelled = true;
    };
  }, []);

  return { update, checked };
}
