"""Складає site/data.json із записаних відповідей: лише вигадана компанія, без токенів і технічних логінів."""
import json, re, uuid
raw = json.load(open(".build/raw.json", encoding="utf-8"))
get = lambda r: raw["GET /" + r]["body"]
skip = {"tool-valuations/inventory"}
lists = ("action-types brands damage-reports detected-tools fuel-logs languages location-types locations models modules "
         "photo-sessions photo-types photos-for-detection rentals renters roles tool-assignments tool-photos tool-statuses "
         "tool-subtypes tool-transfers tool-types tools users vehicle-assignments vehicle-brands vehicle-categories "
         "vehicle-couplings vehicle-document-types vehicle-documents vehicle-maintenance vehicle-models vehicle-photos "
         "vehicle-statuses vehicle-transfers vehicles work-reports work-shifts").split()
data = {k: get(k) for k in lists}
data["liabilities"] = get("tool-valuations/liabilities")
logins = {"Андрій Мельник": "andrii", "Сергій Бондаренко": "serhii", "Ігор Ткаченко": "ihor", "Марія Шевчук": "mariia",
          "Дмитро Лисенко": "dmytro", "Павло Гриценко": "pavlo", "Олена Ковальчук": "olena"}
for u in data["users"]: u["username"] = logins[u["fullName"]]
# Знімок для кожного файла: справжні байти не потрібні, усі фото взято з site/photos.
files = {}
for r in ("tool-photos", "photos-for-detection", "vehicle-photos"):
    for p in data[r]: files[p["fileId"]] = p["originalName"]
for l in data["fuel-logs"]: files[l["receiptFileId"]] = "receipt.jpg"
report_photos = {"Змонтовано": ["electric"], "Підчищено": ["metalwork"], "Знято": ["roadwork"], "Розвантажено": ["site"],
                 "Котлован": ["digging", "excavator"]}
for r in data["work-reports"]:
    names = next(v for k, v in report_photos.items() if r["note"].startswith(k))
    for p in r["photos"]: files[p["id"]] = names[p["position"]] + ".jpg"
data["files"] = files
data["contours"] = raw["GET /contours"]["body"]
data["import-schemas"] = get("import/schemas")
data["developer-tree"] = get("developer-access/tree")
data["subscription"] = get("subscription")
data["edit-policy"] = get("edit-policy")
data["sync-rental-worker"] = None
errors = json.load(open("../Server/docs/error-codes.json", encoding="utf-8"))
rows = errors if isinstance(errors, list) else errors.get("codes", errors)
data["recordedAt"] = max(f["fueledAt"] for f in data["fuel-logs"])[:10] + "T00:00:00Z"
data["recordedAt"] = "2026-12-24T16:12:00Z"
text = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
assert not re.search(r"eyJ[A-Za-z0-9_-]{10,}|refreshToken|accessToken|show-[0-9a-f]{8}", text), "у даних лишився токен чи технічний логін"
open("site/data.json", "w", encoding="utf-8", newline="\n").write(text)
print(len(text) // 1024, "КБ;", type(errors).__name__, str(rows)[:300])

# Що справжній сервер порахував із цих даних: з цим tests/contract.test.mjs звіряє підроблений.
computed = ("damage-reports/open fleet-stats fuel-logs/pending overdue-report statistics/company statistics/events "
            "statistics/locations statistics/rentals statistics/work-time statistics/workers subscription modules "
            "tool-valuations/inventory tool-valuations/liabilities tool-valuations/liabilities/debts tools tools/placements "
            "vehicle-documents/expiring vehicles rentals work-shifts tool-assignments vehicle-assignments").split()
recorded = {"GET /" + r: get(r) for r in computed}
owner, worker = raw["login owner"], raw["login worker"]
for who in ("owner", "worker"):
    s = raw["sync " + who]["body"]; s["cursor"] = 0
    # Список змін сервер віддає за 30 днів, а телефону — трохи більше: зайвих у демо немає.
    known = {x["id"] for x in data["work-shifts"]}
    s["changed"]["workShifts"] = [x for x in s["changed"]["workShifts"] if x["id"] in known]
    recorded["sync " + who] = s
recorded["users"] = {"owner": owner["id"], "worker": worker["id"]}
text = json.dumps(recorded, ensure_ascii=False, separators=(",", ":"))
assert not re.search(r"eyJ[A-Za-z0-9_-]{10,}|show-[0-9a-f]{8}", text)
import os; os.makedirs("tests", exist_ok=True)
open("tests/recorded.json", "w", encoding="utf-8", newline="\n").write(text)
