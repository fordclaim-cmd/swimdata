
import json, re, subprocess, requests
os_chdir_ok = True
import os
os.chdir(r"C:\Users\floridasbestpools\Documents\GitHub\Pool New CRM")
out = subprocess.run(["npx","supabase","projects","api-keys","--project-ref","nehptsmfefgekpbjflqg"],
                     capture_output=True, text=True, timeout=120)
m = re.search(r"service_role \| (eyJ[A-Za-z0-9._-]+)", out.stdout)
if not m:
    print("NO SERVICE KEY FOUND"); print(out.stdout[-500:]); raise SystemExit(1)
sr = m.group(1)
envline = [l for l in open(".env") if l.startswith("VITE_SUPABASE_URL=")][0]
base = envline.split("=",1)[1].strip().strip('"').strip("'").rstrip("/")
h = {"apikey": sr, "Authorization": "Bearer "+sr, "Content-Type":"application/json"}

wanted = [
    ("qa-admin@onepolerapp.com",   "Qa!Admin2026",   "QA Admin"),
    ("qa-manager@onepolerapp.com", "Qa!Manager2026", "QA Manager"),
    ("qa-tech@onepolerapp.com",    "Qa!Tech2026",    "QA Tech"),
]
for email, pw, name in wanted:
    rr = requests.get(base+"/auth/v1/admin/users", params={"email": email}, headers=h, timeout=30)
    users = rr.json().get("users", [])
    if not users:
        payload = {"email": email, "password": pw, "email_confirm": True, "user_metadata": {"full_name": name}}
        r2 = requests.post(base+"/auth/v1/admin/users", headers=h, json=payload, timeout=30)
        ok = r2.status_code in (200, 201) and r2.json().get("email_confirmed_at")
        print(email, "-> CREATED:", ok, "| status:", r2.status_code)
        if r2.status_code >= 400:
            print("   ", r2.text[:200])
    else:
        uid = users[0]["id"]
        r2 = requests.put(base+"/auth/v1/admin/users/"+uid, headers=h,
                          json={"email_confirm": True, "password": pw}, timeout=30)
        ok = r2.status_code == 200 and r2.json().get("email_confirmed_at")
        print(email, "-> CONFIRMED+PW SET:", ok)
