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
emails = {}
for u in all_users:
    e = (u.get("email") or "").lower()
    emails.setdefault(e, []).append(u["id"])
want = ["qa-admin@onepolerapp.com","qa-manager@onepolerapp.com","qa-tech@onepolerapp.com"] + [f"qa-tech{i:02d}@onepolerapp.com" for i in range(1,11)]
ok = True
for w in want:
    ids = emails.get(w, [])
    conf = [u.get("email_confirmed_at") for u in all_users if u.get("email","").lower()==w]
    status = "OK" if len(ids)==1 and conf and conf[0] else "PROBLEM"
    if status=="PROBLEM": ok=False
    print(f"{w}: count={len(ids)} confirmed={bool(conf and conf[0])} {status}")
print("total users in project:", len(all_users))
print("ALL GOOD" if ok else "NEEDS FIX")
