/* Scratch probe: what apply-route-changes says about each frequency label.
   Uses a bogus (but well-formed) location id so the call can never reach a
   write: the frequency check runs before the property check, which 400s. */
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const mem = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
  setItem: (k: string, v: string) => void mem.set(k, String(v)),
  removeItem: (k: string) => void mem.delete(k),
  clear: () => mem.clear(),
  key: (i: number) => [...mem.keys()][i] ?? null,
  get length() { return mem.size; },
};

const TECH = "d3f014c9-247a-4f44-90f9-9bd4eeb632e1";
const TOKEN_FILE = process.env.TOKEN_FILE!;

async function main() {
  const { supabase } = await import("@/integrations/supabase/client");

  let token: string | null = null;
  if (existsSync(TOKEN_FILE)) token = readFileSync(TOKEN_FILE, "utf8").trim();
  if (!token) {
    const { data, error } = await supabase.auth.signInWithPassword({
      email: "e2e@onepolerapp.com", password: "onepolerapp",
    });
    if (error) throw error;
    token = data.session!.access_token;
    writeFileSync(TOKEN_FILE, token);
  }

  const url = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/apply-route-changes`;
  for (const freq of ["weekly", "three_times_weekly", "four_times_weekly", "triweekly_maintenance"]) {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        tech_id: TECH,
        day_of_week: 3,
        boundary_date: "2026-08-29",
        stops: [{
          location_id: "00000000-0000-4000-8000-000000000000", // no such pool
          route_order: 1,
          agent_id: TECH,
          visit_frequency: freq,
        }],
      }),
    });
    console.log(`${freq.padEnd(24)} -> ${res.status} ${(await res.text()).slice(0, 160)}`);
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error("FAILED", e); process.exit(1); });
