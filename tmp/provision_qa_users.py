
import json, os, re, requests
os.chdir(r"C:\Users\floridasbestpools\Documents\GitHub\Pool New CRM")
sr = os.environ["SRKEY"]
envline = [l for l in open(".env") if l.startswith("VITE_SUPABASE_URL=")][0]
base = envline.split("=",1)[1].strip().strip('"').strip("'").rstrip("/")
h = {"apikey": sr, "Authorization": "Bearer "+sr, "Content-Type":"application/json"}

accounts = [("qa-admin@onepolerapp.com",   "Qa!Admin2026",   "QA Admin"),
            ("qa-manager@onepolerapp.com", "Qa!Manager2026", "QA Manager"),
            ("qa-tech@onepolerapp.com",    "Qa!Tech2026",    "QA Tech")]
for i in range(1, 11):
    accounts.append((f"qa-tech{i:02d}@onepolerapp.com", f"Qa!Tech{i:02d}2026", f"QA Tech {i:02d}"))

created = confirmed = failed = 0
for email, pw, name in accounts:
    rr = requests.get(base+"/auth/v1/admin/users", params={"email": email}, headers=h, timeout=30)
    users = rr.json().get("users", [])
    if not users:
        payload = {"email": email, "password": pw, "email_confirm": True, "user_metadata": {"full_name": name}}
        r2 = requests.post(base+"/auth/v1/admin/users", headers=h, json=payload, timeout=30)
        if r2.status_code in (200, 201) and r2.json().get("email_confirmed_at"):
            created += 1; print(f"{email}: created+confirmed")
        else:
            failed += 1; print(f"{email}: FAILED {r2.status_code} {r2.text[:120]}")
    else:
        uid = users[0]["id"]
        r2 = requests.put(base+"/auth/v1/admin/users/"+uid, headers=h,
                          json={"email_confirm": True, "password": pw}, timeout=30)
        if r2.status_code == 200 and r2.json().get("email_confirmed_at"):
            confirmed += 1; print(f"{email}: confirmed+pw set")
        else:
            failed += 1; print(f"{email}: UPDATE FAILED {r2.status_code}")
print(f"SUMMARY: {created} created, {confirmed} confirmed, {failed} failed")
