import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

export interface ProductService {
  id: string;
  name: string;
  description: string | null;
  type: string;
  unit_cost: number | null;
  unit_price?: number | null;
}

export const PRODUCTS_SERVICES_QUERY_KEY = ["products-services"] as const;

const PROJECTION = "id, name, description, type, unit_cost, unit_price";

/** Price charged to the client. Falls back to internal cost for legacy rows. */
export function productPrice(p: { unit_price?: number | null; unit_cost?: number | null }): number {
  const price = Number(p?.unit_price ?? 0);
  if (price > 0) return price;
  return Number(p?.unit_cost ?? 0) || 0;
}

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