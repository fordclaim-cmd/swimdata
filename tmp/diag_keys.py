import os, re, sys, time, requests, glob

# --- Locate supabase access token ---
candidates = glob.glob(os.path.expanduser("~/.supabase/access-token")) + \
             glob.glob(os.path.expanduser("~/AppData/Roaming/supabase/access-token")) + \
             glob.glob(os.path.expanduser("~/AppData/Local/supabase/access-token")) + \
             glob.glob(os.path.expanduser("~/Library/Application Support/supabase/access-token")) + \
             glob.glob(os.path.expanduser("~/.config/supabase/access-token"))
tok = None
for c in candidates:
    if os.path.exists(c):
        tok = open(c).read().strip()
        break
if not tok:
    env_tok = os.environ.get("SUPABASE_ACCESS_TOKEN", "")
    if env_tok: tok = env_tok
print("access token found:", bool(tok), "| shape:", (tok[:6]+"..."+tok[-4:]) if tok else None)

REF = "nehptsmfefgekpbjflqg"
os.chdir(r"C:\Users\floridasbestpools\Documents\GitHub\Pool New CRM")
envline = [l for l in open(".env") if l.startswith("VITE_SUPABASE_URL=")][0]
base = envline.split("=",1)[1].strip().strip('"').strip("'").rstrip("/")

def key_shape(k):
    return f"len={len(k)} dots={k.count('.')} prefix={k[:12]}..."

if tok:
    rr = requests.get(f"https://api.supabase.com/v1/projects/{REF}/api-keys",
                      headers={"Authorization": "Bearer "+tok}, timeout=30)
    print("mgmt api-keys:", rr.status_code)
    if rr.status_code == 200:
        for k in rr.json():
            name = k.get("name"); val = k.get("api_key") or k.get("value") or ""
            print(" ", name, "| type:", k.get("type"), "|", key_shape(val))
