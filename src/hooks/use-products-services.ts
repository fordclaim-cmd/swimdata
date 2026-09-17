import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

export interface ProductService {
  id: string;
  name: string;
  description: string | null;
  type: string;
  unit_cost: number | null;
  unit_cost_cents: number;
  unit_price_cents: number;
}

export const PRODUCTS_SERVICES_QUERY_KEY = ["products-services"] as const;

const PROJECTION = "id, name, description, type, unit_cost, unit_cost_cents, unit_price_cents";

/**
 * Price charged to the client, in dollars. The catalog stores the price as
 * `unit_price_cents`; `unit_cost` is the legacy dollar-denominated cost kept as
 * the fallback for rows that never got a price.
 */
export function productPrice(p: { unit_price_cents?: number | null; unit_cost?: number | null }): number {
  const price = Number(p?.unit_price_cents ?? 0) / 100;
  if (price > 0) return price;
  return Number(p?.unit_cost ?? 0) || 0;
}

/**
 * Cost to the company, in dollars, with 0 meaning UNKNOWN.
 *
 * `unit_cost_cents` is the only column today's writers keep a real cost in
 * (Settings > Products & Services, its CSV import, and the job form's Create
 * new item all write it beside `unit_cost`), so it wins whenever it is set.
 *
 * The legacy dollar `unit_cost` counts only when the row also has its own
 * price and the two differ. Otherwise it is not a cost at all: either
 * productPrice above already reads it as the PRICE (unit_price_cents is 0,
 * as on ten legacy catalog rows that keep their sale price there), or the old
 * phone sheet mirrored the price into it. Counting either as the cost too is
 * what saved picked job lines at cost = price, a 0% margin (JB-10).
 */
export function productCost(p: {
  unit_cost_cents?: number | null;
  unit_cost?: number | string | null;
  unit_price_cents?: number | null;
}): number {
  const costCents = Number(p?.unit_cost_cents ?? 0);
  if (costCents > 0) return costCents / 100;
  const priceCents = Number(p?.unit_price_cents ?? 0);
  const legacyCost = Number(p?.unit_cost ?? 0) || 0;
  if (priceCents > 0 && Math.round(legacyCost * 100) !== priceCents) return legacyCost;
  return 0;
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