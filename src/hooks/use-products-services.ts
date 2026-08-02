import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

export interface ProductService {
  id: string;
  name: string;
  description: string | null;
  type: string;
  unit_cost: number | null;
}

export const PRODUCTS_SERVICES_QUERY_KEY = ["products-services"] as const;

const PROJECTION = "id, name, description, type, unit_cost";

export function useProductsServices(enabled = true) {
  return useQuery({
    queryKey: PRODUCTS_SERVICES_QUERY_KEY,
    queryFn: async (): Promise<ProductService[]> => {
      const { data, error } = await supabase
        .from("products_services")
        .select(PROJECTION)
        .order("name");
      if (error) throw error;
      return (data || []) as ProductService[];
    },
    staleTime: 1000 * 60 * 30,
    enabled,
  });
}

export function useInvalidateProductsServices() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: PRODUCTS_SERVICES_QUERY_KEY });
}