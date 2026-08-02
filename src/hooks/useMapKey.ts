import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

export function useMapKey() {
  const { data: mapKey } = useQuery({
    queryKey: ["maps-api-key"],
    queryFn: async () => {
      const { data, error } = await supabase.functions.invoke("maps-api");
      if (error || !data?.key) return null;
      return data.key as string;
    },
    staleTime: 30 * 60 * 1000, // 30 min
    gcTime: 60 * 60 * 1000, // 1 hour
  });
  return mapKey ?? null;
}
