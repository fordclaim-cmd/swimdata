"""Probe the live Supabase OpenAPI spec for the real location_photos columns."""
import json, os, urllib.request

url = os.environ["VITE_SUPABASE_URL"].rstrip("/") + "/rest/v1/"
key = os.environ["VITE_SUPABASE_PUBLISHABLE_KEY"]
req = urllib.request.Request(url, headers={"apikey": key, "Authorization": f"Bearer {key}"})
with urllib.request.urlopen(req, timeout=30) as r:
    spec = json.load(r)

props = spec.get("definitions", {}).get("location_photos", {}).get("properties", {})
print("location_photos columns:", sorted(props.keys()))
# Also check related tables we may seed
for t in ("customers", "customer_locations", "jobs", "quotes", "invoices", "profiles"):
    p = spec.get("definitions", {}).get(t, {}).get("properties", {})
    print(f"{t}: {len(p)} columns ->", sorted(p.keys())[:25])
