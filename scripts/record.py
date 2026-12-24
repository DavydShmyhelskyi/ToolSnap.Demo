"""Записує відповіді тимчасового сервера (scripts/record-server.sh) у .build/raw.json."""
import json, urllib.request, urllib.error, re, sys
from concurrent.futures import ThreadPoolExecutor
API = "http://127.0.0.1:5077"
people = [l.strip().split("|") for l in open(".build/people.txt", encoding="utf-8") if l.strip()]
def call(method, path, token=None, body=None):
    req = urllib.request.Request(API + path, method=method, data=None if body is None else json.dumps(body).encode())
    req.add_header("Content-Type", "application/json")
    if token: req.add_header("Authorization", "Bearer " + token)
    try:
        with urllib.request.urlopen(req, timeout=40) as r: raw = r.read(); return r.status, dict(r.headers), raw
    except urllib.error.HTTPError as e: return e.code, dict(e.headers), e.read()
def js(raw):
    try: return json.loads(raw)
    except Exception: return None
login = lambda who: js(call("POST", "/auth/login", None, {"login": who, "password": "Demo-1234", "client": "mobile"})[2])
owner = next(p for p in people if p[2] == "owner"); worker = next(p for p in people if p[1].startswith("Андрій"))
O, W = login(owner[0]), login(worker[0])
spec = json.load(open("../Server/docs/openapi.json", encoding="utf-8"))
paths = [p for p, m in spec["paths"].items() if "get" in m and "{" not in p]
def one(p):
    s, h, raw = call("GET", p, O["accessToken"]); return p, s, js(raw), len(raw)
out = {}
with ThreadPoolExecutor(4) as ex:
    for p, s, d, n in ex.map(one, paths):
        out["GET " + p] = {"status": s, "body": d}
        print(s, n, p, (len(d) if isinstance(d, list) else list(d)[:12] if isinstance(d, dict) else d))
for name, tok in (("owner", O), ("worker", W)):
    s, h, raw = call("POST", "/sync", tok["accessToken"], {"cursor": None, "actions": []}); d = js(raw)
    out["sync " + name] = {"status": s, "body": d}; print("sync", name, s, len(raw), {k: len(v) for k, v in (d or {}).get("changed", {}).items() if v is not None} if d else raw[:300])
out["login owner"], out["login worker"] = O, W
json.dump(out, open(".build/raw.json", "w", encoding="utf-8"), ensure_ascii=False, indent=1)
