import os, requests

os.chdir(r"C:\Users\floridasbestpools\Documents\GitHub\Pool New CRM")
sr = os.environ["SRKEY"]
envline = [l for l in open(".env") if l.startswith("VITE_SUPABASE_URL=")][0]
base = envline.split("=",1)[1].strip().strip('"').strip("'").rstrip("/")
H = {"apikey": sr, "Authorization": "Bearer "+sr, "Content-Type": "application/json",
     "Prefer": "return=representation"}

def rest(table, params=None):
    r = requests.get(base+"/rest/v1/"+table, headers={"apikey": sr, "Authorization": "Bearer "+sr},
                     params=params or {}, timeout=30)
    r.raise_for_status()
    return r.json()

# 1) locate demo tenant
companies = rest("companies", {"select": "id,name", "name": "eq.Swimdata Demo Co"})
assert companies, "Swimdata Demo Co not found"
demo = companies[0]["id"]
print("demo tenant:", demo)

# 2) safety guard like repo script: refuse if demo looks real
cust = requests.get(base+"/rest/v1/customers", headers={"apikey": sr, "Authorization": "Bearer "+sr},
                    params={"company_id": "eq."+demo, "select": "id"}, timeout=30)
n_cust = len(cust.json())
print("demo customers:", n_cust)
if n_cust > 200:
    raise SystemExit("Demo tenant too big — aborting")

# 3) map qa users
users = {}
page = 1
while True:
    rr = requests.get(base+"/auth/v1/admin/users", headers={"apikey": sr, "Authorization": "Bearer "+sr},
                      params={"page": page, "per_page": 200}, timeout=30)
    batch = rr.json().get("users", [])
    for u in batch:
        if (u.get("email") or "").startswith("qa-"):
            users[u["email"].lower()] = u["id"]
    if len(batch) < 200: break
    page += 1
print("qa users found:", len(users))

roles = {"qa-admin@onepolerapp.com": ("owner", "manager"),
         "qa-manager@onepolerapp.com": ("dispatcher", "manager")}
for i in range(11):
    k = "qa-tech@onepolerapp.com" if i == 0 else f"qa-tech{i:02d}@onepolerapp.com"
    roles[k] = ("tech", "technician")

for email, uid in sorted(users.items()):
    role, agent = roles.get(email, ("tech", "technician"))
    # current profile & stray company
    profs = rest("profiles", {"select": "id,company_id,full_name", "id": "eq."+uid})
    if profs and profs[0]["company_id"] == demo:
        print(f"{email}: already in demo tenant")
        continue
    if profs:
        stray = profs[0]["company_id"]
        # verify stray is empty before deleting (guard)
        sc = requests.get(base+"/rest/v1/customers", headers={"apikey": sr, "Authorization": "Bearer "+sr},
                          params={"company_id": "eq."+stray, "select": "id"}, timeout=30)
        if len(sc.json()) > 0:
            print(f"{email}: stray tenant has customers — SKIPPING delete")
            continue
        d = requests.delete(base+"/rest/v1/companies", headers=H,
                            params={"id": "eq."+stray}, timeout=30)
        print(f"{email}: deleted stray tenant {stray[:8]} -> {d.status_code}")
    ins = requests.post(base+"/rest/v1/profiles", headers=H, timeout=30,
                        json={"id": uid, "company_id": demo, "email": email,
                              "full_name": email.split("@")[0].replace("qa-", "QA ").title(),
                              "role": role, "agent_type": agent, "active": True})
    print(f"{email}: profile insert -> {ins.status_code} {'' if ins.status_code in (200,201) else ins.text[:150]}")

# 4) confirm final roster
final = rest("profiles", {"select": "email,full_name,role,agent_type,active,company_id",
                          "company_id": "eq."+demo,
                          "email": "like.qa-*"})
print(f"--- QA roster in demo tenant: {len(final)} ---")
for p in sorted(final, key=lambda x: x["email"]):
    print(f"{p['email']}: {p['full_name']} | {p['role']}/{p['agent_type']} | active={p['active']}")
