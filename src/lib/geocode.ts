import { supabase } from "@/integrations/supabase/client";

export interface GeocodeResult {
  city: string;
  state: string;
  zip: string;
  lat: number;
  lng: number;
}

export interface PlacePrediction {
  place_id: string;
  description: string;
}

export interface PlaceDetailsResult extends GeocodeResult {
  address: string;
  formatted_address?: string;
}

async function mapsApiFetch(action: string, body: Record<string, unknown>): Promise<any | null> {
  try {
    const session = await supabase.auth.getSession();
    const token = session.data.session?.access_token;
    if (!token) return null;

    const projectId = import.meta.env.VITE_SUPABASE_PROJECT_ID;
    const res = await fetch(
      `https://${projectId}.supabase.co/functions/v1/maps-api?action=${action}`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
        },
        body: JSON.stringify(body),
      }
    );

    if (!res.ok) return null;
    return await res.json();
  } catch (e) {
    console.error(`Maps API (${action}) error:`, e);
    return null;
  }
}

export async function geocodeAddress(address: string): Promise<GeocodeResult | null> {
  if (!address.trim()) return null;
  const result = await mapsApiFetch("geocode", { address });
  if (result && (result.lat || result.lng || result.city || result.state || result.zip)) return result;
  return null;
}

export async function autocompleteAddress(input: string, sessiontoken?: string): Promise<PlacePrediction[]> {
  if (!input.trim() || input.trim().length < 3) return [];
  const result = await mapsApiFetch("autocomplete", { input, sessiontoken });
  return result?.predictions || [];
}

export async function getPlaceDetails(place_id: string, sessiontoken?: string): Promise<PlaceDetailsResult | null> {
  const result = await mapsApiFetch("place-details", { place_id, sessiontoken });
  if (!result || result.error) return null;
  return result;
}
