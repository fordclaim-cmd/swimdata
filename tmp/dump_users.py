import os, requests
os.chdir(r"C:\Users\floridasbestpools\Documents\GitHub\Pool New CRM")
sr = os.environ["SRKEY"]
envline = [l for l in open(".env") if l.startswith("VITE_SUPABASE_URL=")][0]
base = envline.split("=",1)[1].strip().strip('"').strip("'").rstrip("/")
h = {"apikey": sr, "Authorization": "Bearer "+sr}
all_users, page = [], 1
while True:
    rr = requests.get(base+"/auth/v1/admin/users", headers=h, params={"page": page, "per_page": 200}, timeout=30)
    batch = rr.json().get("users", [])
    all_users.extend(batch)
    if len(batch) < 200: break
    page += 1
for u in sorted(all_users, key=lambda x: x.get("email") or ""):
    print(repr(u.get("email")), "| confirmed:", bool(u.get("email_confirmed_at")), "| id:", u["id"][:8], "| created:", (u.get("created_at") or "")[:19])
