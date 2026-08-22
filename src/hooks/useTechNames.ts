import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { sbData } from "@/lib/sb";

export type TechNameMap = Record<string, string>;

const CACHE_KEY = "tech-names-v2";

function readCache(): TechNameMap | undefined {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as TechNameMap) : undefined;
  } catch {
    return undefined;
  }
}

function writeCache(map: TechNameMap) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(map));
  } catch {
    /* storage full or unavailable — non-fatal */
  }
}

/**
 * Shared, instantly-available map of user id -> display name.
 * Seeded synchronously from localStorage so names render on first paint,
 * then refreshed in the background.
 */
export function useTechNamesQuery() {
  return useQuery({
    queryKey: ["tech-names"],
    initialData: readCache,
    // Persisted data is only a first-paint seed. Always verify it on mount so
    // a newly assigned or newly created technician cannot remain unresolved.
    initialDataUpdatedAt: 0,
    staleTime: 30 * 60 * 1000,
    gcTime: 24 * 60 * 60 * 1000,
    refetchOnMount: "always",
    queryFn: async () => {
      const rows = await sbData<any[]>(
        supabase.from("profiles").select("id, user_id, full_name, username")
      );
      const map: TechNameMap = {};
      (rows || []).forEach((p: any) => {
        const label = p?.full_name?.trim() || p?.username || "";
        if (!label) return;
        // assigned_agent_id references auth.users(id), which matches profiles.user_id
        if (p.user_id) map[p.user_id] = label;
        if (p.id) map[p.id] = label;
      });
      writeCache(map);
      return map;
    },
  });
}

/** Map of user id -> display name. Empty object until the first load resolves. */
export function useTechNames(): TechNameMap {
  const { data } = useTechNamesQuery();
  return (data || {}) as TechNameMap;
}

/** Same map, plus whether we are still waiting on the very first load. */
export function useTechNamesWithStatus() {
  const { data, isPending, isFetching } = useTechNamesQuery();
  return {
    names: (data || {}) as TechNameMap,
    isLoading: (isPending && !data) || isFetching,
  };
}
