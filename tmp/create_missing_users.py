import os, re, time, requests
os.chdir(r"C:\Users\floridasbestpools\Documents\GitHub\Pool New CRM")
sr = os.environ["SRKEY"]
envline = [l for l in open(".env") if l.startswith("VITE_SUPABASE_URL=")][0]
base = envline.split("=",1)[1].strip().strip('"').strip("'").rstrip("/")
h = {"apikey": sr, "Authorization": "Bearer "+sr, "Content-Type": "application/json"}

def find(email):
    rr = requests.get(base+"/auth/v1/admin/users", headers={"apikey": sr, "Authorization": "Bearer "+sr},
                      params={"email": email}, timeout=30)
    users = rr.json().get("users", [])
    return users[0] if users else None

accounts = [("qa-tech@onepolerapp.com",    "Qa!Tech2026",    "QA Tech")]
for i in range(1, 11):
    accounts.append((f"qa-tech{i:02d}@onepolerapp.com", f"Qa!Tech{i:02d}2026", f"QA Tech {i:02d}"))

created = failed = 0
for email, pw, name in accounts:
    u = find(email)
    if u:
        print(f"{email}: already exists id={u['id'][:8]}")
        continue
    payload = {"email": email, "password": pw, "email_confirm": True, "user_metadata": {"full_name": name}}
    r2 = requests.post(base+"/auth/v1/admin/users", headers=h, json=payload, timeout=30)
    body = {}
    try: body = r2.json()
    except Exception: pass
    if r2.status_code in (200, 201) and (body.get("id") or (body.get("user") or {}).get("id")) and body.get("email_confirmed_at"):
        created += 1
        print(f"{email}: CREATED+CONFIRMED id={(body.get('id') or body.get('user',{}).get('id'))[:8]}")
    else:
        failed += 1
        print(f"{email}: FAILED status={r2.status_code} body={str(body)[:200]}")
        # retry once after a pause on rate-limit errors
        if r2.status_code == 429 or "rate" in str(body).lower():
            time.sleep(3)
            r3 = requests.post(base+"/auth/v1/admin/users", headers=h, json=payload, timeout=30)
            try: b3 = r3.json()
            except Exception: b3 = {}
            if r3.status_code in (200, 201) and b3.get("email_confirmed_at"):
                created += 1; failed -= 1
                print(f"{email}: CREATED on retry id={b3.get('id','')[:8]}")
    time.sleep(0.5)
print(f"SUMMARY: {created} newly created, {failed} still failing")

# Final state of all 13
print("--- final check ---")
for email, pw, name in [("qa-admin@onepolerapp.com","x","x"), ("qa-manager@onepolerapp.com","x","x")] + accounts:
    u = find(email)
    print(f"{email}: exists={bool(u)} confirmed={bool(u and u.get('email_confirmed_at'))}")
