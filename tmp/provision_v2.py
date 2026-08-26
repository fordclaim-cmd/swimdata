import os, time, requests

os.chdir(r"C:\Users\floridasbestpools\Documents\GitHub\Pool New CRM")
sr = os.environ["SRKEY"]
envline = [l for l in open(".env") if l.startswith("VITE_SUPABASE_URL=")][0]
base = envline.split("=",1)[1].strip().strip('"').strip("'").rstrip("/")
H = {"apikey": sr, "Authorization": "Bearer "+sr, "Content-Type": "application/json"}

def all_users():
    out, page = [], 1
    while True:
        rr = requests.get(base+"/auth/v1/admin/users", headers={"apikey": sr, "Authorization": "Bearer "+sr},
                          params={"page": page, "per_page": 200}, timeout=30)
        rr.raise_for_status()
        batch = rr.json().get("users", [])
        out.extend(batch)
        if len(batch) < 200: return out
        page += 1

accounts = [("qa-admin@onepolerapp.com",   "Qa!Admin2026",   "QA Admin"),
            ("qa-manager@onepolerapp.com", "Qa!Manager2026", "QA Manager"),
            ("qa-tech@onepolerapp.com",    "Qa!Tech2026",    "QA Tech")]
for i in range(1, 11):
    accounts.append((f"qa-tech{i:02d}@onepolerapp.com", f"Qa!Tech{i:02d}2026", f"QA Tech {i:02d}"))

index = {}
for u in all_users():
    e = (u.get("email") or "").lower()
    if e not in index:          # keep oldest if dupes
        index[e] = u

for email, pw, name in accounts:
    e = email.lower()
    u = index.get(e)
    if u is None:
        r = requests.post(base+"/auth/v1/admin/users", headers=H, timeout=30,
                          json={"email": email, "password": pw, "email_confirm": True,
                                "user_metadata": {"full_name": name}})
        try: body = r.json()
        except Exception: body = {}
        if r.status_code in (200, 201) and body.get("id") and body.get("email_confirmed_at"):
            print(f"{email}: CREATED+CONFIRMED {body['id'][:8]}")
        elif r.status_code == 429:
            print(f"{email}: RATE LIMITED, will need retry"); time.sleep(5)
        else:
            print(f"{email}: CREATE FAILED {r.status_code} {str(body)[:150]}")
    else:
        needs = []
        if not u.get("email_confirmed_at"): needs.append("confirm")
        r = requests.put(base+f"/auth/v1/admin/users/{u['id']}", headers=H, timeout=30,
                         json={"email_confirm": True, "password": pw})
        ok = r.status_code == 200
        print(f"{email}: UPDATED({'ok' if ok else r.status_code}) id={u['id'][:8]} ({'+'.join(needs) or 'pw sync'})")

# ---- verification pass: fresh pagination ----
print("--- VERIFY ---")
index = {}
for u in all_users():
    index[(u.get('email') or '').lower()] = u
allok = True
for email, pw, name in accounts:
    u = index.get(email.lower())
    good = bool(u and u.get("email_confirmed_at"))
    allok &= good
    print(f"{email}: exists={bool(u)} confirmed={bool(u and u.get('email_confirmed_at'))}")
print("RESULT:", "ALL GOOD" if allok else "STILL BROKEN")
