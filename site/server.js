// Підроблений сервер ToolSnap: ті самі адреси, форми відповідей і правила, що в справжнього, але все в пам'яті
// сторінки. Відповіді звіряє tests/contract.mjs із записами справжнього API.

const DAY = 86_400_000;
const REVIEW_AFTER = 16 * 3_600_000;
const MANAGERS = new Set(["owner", "admin"]);
const BLOCKED = { "на обслуговуванні": "service", втрачений: "lost", списаний: "written_off" };
const VEHICLE_MARKS = { "на то": "service", "в ремонті": "repair", списана: "written_off" };

class Refusal extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const refuse = (status, message, code) => {
  throw new Refusal(status, message, code);
};
const byAlphabet = new Intl.Collator("uk", { sensitivity: "base" });
const uuid = () => crypto.randomUUID();
const lower = (value) => String(value ?? "").toLowerCase();
const isDate = /^\d{4}-\d\d-\d\dT\d\d:\d\d/;

/** Дати в записах рахуються від дня запису: пересуваємо їх на цілі доби до сьогодні. */
export const shiftDates = (value, days) => {
  if (typeof value === "string" && isDate.test(value)) {
    const zoned = /Z$|[+-]\d\d:\d\d$/.test(value) ? value : `${value}Z`;
    return days ? new Date(Date.parse(zoned) + days * DAY).toISOString() : value;
  }
  if (Array.isArray(value)) return value.map((item) => shiftDates(item, days));
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, shiftDates(item, days)]));
  return value;
};

export function createServer(
  data,
  { clock = () => Date.now(), loadPhoto, onChange = () => {}, onPush = () => {} } = {},
) {
  const days = Math.max(0, Math.floor((clock() - Date.parse(data.recordedAt)) / DAY));
  const db = shiftDates(structuredClone(data), days);
  const files = new Map(Object.entries(db.files)); // id → назва знімка або { blob, name }
  Object.assign(db, { "photo-checks": [], "attention-flags": [], evidence: [], jobs: [], "developer-requests": [] });
  Object.assign(db, { grants: [], comparisons: {}, shiftEdits: {}, reportEdits: {}, sessions: {}, invoices: {} });
  db.translations = { uk: {}, en: {} };
  db.preferences = {};
  db.applied = new Map();
  let companyLanguage = "uk";
  const missing = [];

  const now = () => new Date(clock()).toISOString();
  const table = (name) => db[name] ?? refuse(404, "Не знайдено.", "not_found");
  const find = (name, id) => table(name).find((row) => row.id === id);
  const need = (name, id) => find(name, id) ?? refuse(404, "Запис не знайдено.", "not_found");
  const remove = (name, id) => table(name).splice(table(name).indexOf(need(name, id)), 1);
  const titleOf = (name, id) => find(name, id)?.title ?? null;
  const idByTitle = (name, title) => table(name).find((row) => row.title === title)?.id;
  const nameOf = (id) => find("users", id)?.fullName ?? null;
  const roleOf = (user) => titleOf("roles", user.roleId);
  const isManager = (user) => MANAGERS.has(roleOf(user));
  const managers = () => db.users.filter((u) => u.isActive && isManager(u));

  // ---------------------------------------------------------------- стан інструментів і техніки

  const overdue = (row) => Boolean(!row.returnedAt && row.dueAt && Date.parse(row.dueAt) < clock());
  const assignments = () => db["tool-assignments"].map((a) => ({ ...a, isOverdue: overdue(a) }));
  const openOf = (toolId) => db["tool-assignments"].find((a) => a.toolId === toolId && !a.returnedAt);
  const vehicleOpenOf = (id) => db["vehicle-assignments"].find((a) => a.vehicleId === id && !a.returnedAt);
  const lastOf = (toolId) =>
    openOf(toolId) ??
    db["tool-assignments"]
      .filter((a) => a.toolId === toolId && !a.cancelledAt)
      .sort((a, b) => Date.parse(b.takenAt) - Date.parse(a.takenAt))[0];
  const markOf = (tool) => BLOCKED[titleOf("tool-statuses", tool.toolStatusId)] ?? null;
  const rentedItem = (toolId) =>
    db.rentals
      .filter((r) => r.status === "open")
      .flatMap((r) => r.items)
      .find((i) => i.toolId === toolId && !i.returnedAt);
  const toolTitle = (tool) => titleOf("models", tool?.modelId) ?? "";
  const withModel = (tool) => {
    const model = find("models", tool.modelId);
    return {
      ...tool,
      toolTypeId: model?.toolTypeId ?? tool.toolTypeId,
      toolSubtypeId: model?.toolSubtypeId ?? null,
      brandId: model?.brandId ?? tool.brandId,
    };
  };
  const withVehicleModel = (vehicle) => {
    const model = find("vehicle-models", vehicle.vehicleModelId);
    return {
      ...vehicle,
      vehicleCategoryId: model?.vehicleCategoryId ?? vehicle.vehicleCategoryId,
      vehicleBrandId: model?.vehicleBrandId ?? vehicle.vehicleBrandId,
    };
  };
  const placement = (tool) => {
    const last = lastOf(tool.id);
    const held = last && !last.returnedAt;
    return { toolId: tool.id, locationId: held ? null : last?.returnedLocationId, userId: held ? last.userId : null };
  };

  // ---------------------------------------------------------------- фото й докази

  const keep = (file, name) => {
    const id = uuid();
    files.set(id, { blob: file, name: name || file.name || "photo.jpg" });
    return id;
  };
  const photoResponse = async (id, name) => {
    const file = id && files.get(id);
    if (!file && !name) return { status: 404, body: { code: "not_found", message: "Фото не знайдено." } };
    const blob = file && typeof file === "object" ? file.blob : await loadPhoto(name ?? file);
    return { status: 200, blob, headers: { "content-type": blob.type || "image/jpeg" } };
  };
  const base64 = async (blob) => {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let text = "";
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(text);
  };
  const photoFile = async (id) => {
    const answer = await photoResponse(id);
    const file = files.get(id);
    return { fileName: typeof file === "object" ? file.name : file, contentBase64: await base64(answer.blob) };
  };
  const session = (user, action, extra = {}) => {
    const row = {
      id: uuid(),
      latitude: extra.latitude ?? 0,
      longitude: extra.longitude ?? 0,
      actionTypeId: extra.actionTypeId ?? idByTitle("action-types", action),
      createdAt: now(),
      userId: user.id,
      toolId: extra.toolId ?? null,
      vehicleId: extra.vehicleId ?? null,
    };
    db["photo-sessions"].unshift(row);
    return row;
  };
  const addPhoto = (sessionId, file) => {
    const fileId = keep(file.blob, file.name);
    const row = { id: uuid(), photoSessionId: sessionId, originalName: file.name, uploadDate: now(), fileId };
    db["photos-for-detection"].unshift(row);
    return row;
  };
  const photosOf = (sessionId) => db["photos-for-detection"].filter((p) => p.photoSessionId === sessionId);
  const EVIDENCE = new Set(["photo", "front", "back", "left", "right", "dashboard"]);

  /** Сесія дії: створена телефоном під час розпізнавання або нова з фото, що приїхали з дією. */
  const sessionOf = (user, action, data, incoming) => {
    const link = { toolId: data.toolId ?? null, vehicleId: data.vehicleId ?? null };
    const known = data.photoSessionId && find("photo-sessions", data.photoSessionId);
    if (known) return Object.assign(known, link);
    const photos = incoming.filter((f) => EVIDENCE.has(f.kind));
    if (!photos.length) refuse(400, "Додайте фото: без нього дію не приймаємо.", "photo_required");
    const created = session(user, action, { ...data, ...link });
    photos.forEach((photo) => addPhoto(created.id, photo));
    return created;
  };
  const detected = (toolId, sessionId, data = {}) => {
    const tool = withModel(need("tools", toolId));
    const row = {
      id: uuid(),
      photoSessionId: sessionId,
      toolTypeId: tool.toolTypeId,
      brandId: tool.brandId,
      modelId: tool.modelId,
      serialNumber: tool.serialNumber,
      confidence: data.confidence ?? 0,
      redFlagged: data.redFlagged ?? false,
      typeText: null,
      brandText: null,
      modelText: null,
      isGenericModel: Boolean(find("models", tool.modelId)?.isGeneric),
    };
    db["detected-tools"].unshift(row);
    return row;
  };
  const prove = (subjectType, subjectId, action, user, sessionId, data = {}) => {
    db.evidence.push({
      subjectType,
      subjectId,
      row: {
        id: uuid(),
        action,
        userId: user.id,
        photoSessionId: sessionId,
        clientAt: now(),
        receivedAt: now(),
        latitude: data.latitude ?? null,
        longitude: data.longitude ?? null,
        distanceMeters: data.latitude ? 12 : null,
        usageValue: data.usage ?? null,
      },
    });
    const flag = (code, details = null) =>
      db["attention-flags"].unshift({
        id: uuid(),
        subjectType,
        subjectId,
        action,
        code,
        severity: "warning",
        details,
        createdAt: now(),
        reviewedAt: null,
        reviewedByUserId: null,
        reviewedByName: null,
        reviewComment: null,
      });
    if (data.manual) flag("manual_entry");
    if (data.lowQuality) flag("low_quality_photo");
  };
  /** Фотосесія дії за видачею: доказ, а для записаних даних — рядок розпізнавання. */
  const sessionFor = (assignment, action) =>
    db.evidence.find((e) => e.subjectId === assignment.id && e.row.action === action)?.row.photoSessionId ??
    find("detected-tools", action === "take" ? assignment.takenDetectedToolId : assignment.returnedDetectedToolId)
      ?.photoSessionId ??
    null;
  const shownSession = (assignment, action) => {
    const id = sessionFor(assignment, action);
    return id && photosOf(id).length ? id : null;
  };

  /** «Gemini»: що на знімку, видно з його назви; власний файл людини — невідомий предмет. */
  const SEEN = {
    "drill.jpg": "black+decker cd121",
    "drill-damaged.jpg": "black+decker cd121",
    "screwdriver.jpg": "black+decker bdcdc18",
    "hammerdrill.jpg": "makita hr2811",
    "grinder.jpg": "bosch gws 12v-76",
    "chainsaw.jpg": "oleo-mac gs 370",
    "saw.jpg": "makita 5008mg",
    "hammer.jpg": "stanley fatmax",
  };
  const seenOn = (sessionId) =>
    photosOf(sessionId).map((photo) => ({ name: photo.originalName, model: SEEN[photo.originalName] ?? null }));
  const checkPhotos = (user, subjectId, action, toolId, sessionId, previousSessionId) => {
    const tool = need("tools", toolId);
    const seen = seenOn(sessionId);
    if (!seen.length) return;
    const other = seen.find((s) => s.model && s.model !== toolTitle(tool));
    const damaged =
      seen.some((s) => s.name === "drill-damaged.jpg") &&
      !(previousSessionId && seenOn(previousSessionId).some((s) => s.name === "drill-damaged.jpg"));
    const attention = Boolean(other) || damaged;
    db["photo-checks"].unshift({
      id: uuid(),
      subjectType: "tool_assignment",
      subjectId,
      action,
      toolId,
      serialNumber: tool.serialNumber,
      toolTitle: toolTitle(tool),
      userId: user.id,
      userName: user.fullName,
      photoSessionId: sessionId,
      previousSessionId: previousSessionId ?? null,
      createdAt: now(),
      status: attention ? "attention" : "clean",
      waitReason: null,
      nextAttemptAt: null,
      mismatch: Boolean(other),
      seenTool: other?.model ?? null,
      damaged,
      comparable: Boolean(previousSessionId),
      findings: damaged
        ? [{ uk: "Тріщина на корпусі біля патрона", en: "Crack in the housing near the chuck", confidence: 0.91 }]
        : [],
      decision: null,
      decisionNote: null,
      decidedAt: null,
      decidedByName: null,
    });
    if (attention)
      managers().forEach((m) =>
        push(m.id, "Перевірте фото", `${user.fullName}: ${tool.serialNumber}`, "/photo-checks"),
      );
  };
  const push = (userId, title, body, route) => onPush({ userId, title, body, route });

  // ---------------------------------------------------------------- видачі

  const previousSession = (toolId, except) => {
    const past = db["tool-assignments"]
      .filter((a) => a.toolId === toolId && a.id !== except && a.returnedAt)
      .sort((a, b) => Date.parse(b.returnedAt) - Date.parse(a.returnedAt))[0];
    return past ? shownSession(past, "return") : null;
  };
  const issue = (user, toolId, locationId, sessionId, data = {}, at = now()) => {
    const tool = need("tools", toolId);
    const open = openOf(toolId);
    if (open)
      throw Object.assign(new Refusal(409, "Інструмент уже взято.", "tool_already_taken"), {
        holderName: nameOf(open.userId),
        holderSince: open.takenAt,
      });
    if (rentedItem(toolId)) refuse(409, "Інструмент в оренді в клієнта.", "tool_rented");
    if (markOf(tool)) refuse(409, "Інструмент втрачено, списано або він на обслуговуванні.", "tool_unavailable");
    need("locations", locationId);
    const row = {
      id: uuid(),
      takenDetectedToolId: detected(toolId, sessionId, data).id,
      returnedDetectedToolId: null,
      toolId,
      userId: user.id,
      takenLocationId: locationId,
      returnedLocationId: null,
      takenAt: at,
      returnedAt: null,
      dueAt: data.dueAt ?? null,
      isOverdue: false,
      isDamaged: false,
      damageNote: null,
      damagePhotoFileId: null,
      cancelledAt: null,
      cancelledByUserId: null,
      cancelReason: null,
    };
    db["tool-assignments"].unshift(row);
    if (tool.price !== null)
      db.liabilities.unshift({
        id: uuid(),
        toolId,
        toolAssignmentId: row.id,
        userId: user.id,
        priceAtAssignment: tool.price,
        assignedAt: at,
        closedAt: null,
        isOpen: true,
        status: "Active",
        isDebt: false,
        compensationAmount: null,
        note: null,
        createdAt: now(),
        damageNote: null,
        hasDamagePhoto: false,
        hasPendingClaim: false,
        claim: null,
      });
    prove("tool_assignment", row.id, "take", user, sessionId, data);
    checkPhotos(user, row.id, "take", toolId, sessionId, previousSession(toolId, row.id));
    return row;
  };
  const liabilityOf = (assignmentId) => db.liabilities.find((l) => l.toolAssignmentId === assignmentId);
  const cancelTransfers = (name, field, id) =>
    db[name]
      .filter((t) => t[field] === id && t.status === "Pending")
      .forEach((t) => Object.assign(t, { status: "Cancelled", respondedAt: now() }));
  const giveBack = (user, assignment, locationId, sessionId, data = {}, at = now()) => {
    if (assignment.returnedAt) refuse(409, "Інструмент уже повернуто.", "tool_already_returned");
    need("locations", locationId);
    Object.assign(assignment, {
      returnedDetectedToolId: detected(assignment.toolId, sessionId, data).id,
      returnedLocationId: locationId,
      returnedAt: at,
      isDamaged: Boolean(data.damaged),
      damageNote: data.damaged ? data.damageNote : null,
    });
    cancelTransfers("tool-transfers", "toolAssignmentId", assignment.id);
    const liability = liabilityOf(assignment.id);
    if (liability)
      Object.assign(
        liability,
        data.damaged ? { damageNote: data.damageNote } : { status: "Returned", isOpen: false, closedAt: at },
      );
    prove("tool_assignment", assignment.id, "return", user, sessionId, data);
    checkPhotos(user, assignment.id, "return", assignment.toolId, sessionId, sessionFor(assignment, "take"));
    return assignment;
  };
  const damageReport = (user, input) => {
    const assignment = input.toolId ? lastOf(input.toolId) : null;
    const vehicle = input.vehicleId
      ? (vehicleOpenOf(input.vehicleId) ?? db["vehicle-assignments"].find((a) => a.vehicleId === input.vehicleId))
      : null;
    const holder = assignment ?? vehicle;
    const row = {
      id: uuid(),
      toolId: input.toolId ?? null,
      vehicleId: input.vehicleId ?? null,
      assignmentId: holder?.id ?? null,
      responsibleUserId: holder?.userId ?? null,
      reportedByUserId: user.id,
      stage: input.stage ?? "card",
      type: input.type ?? "damage",
      severity: input.severity ?? "partial",
      description: input.description,
      place: input.place ?? null,
      usage: input.usage ?? null,
      occurredAt: now(),
      reportedAt: now(),
      photoSessionId: input.photoSessionId,
      status: "new",
      repairCost: null,
      payer: null,
      amount: null,
      paidAt: null,
      decidedAt: null,
      decisionNote: null,
      maintenanceId: null,
      hasInvoice: false,
    };
    db["damage-reports"].unshift(row);
    const item = input.toolId
      ? need("tools", input.toolId).serialNumber
      : need("vehicles", input.vehicleId).plateNumber;
    managers()
      .filter((m) => m.id !== user.id)
      .forEach((m) => push(m.id, "Нове пошкодження", `${user.fullName}: ${item}`, "/"));
    return row;
  };

  // ---------------------------------------------------------------- передачі

  const transferTool = (from, toId, toolId) => {
    const open = openOf(toolId);
    if (!open || open.userId !== from.id) refuse(409, "Це вже не числиться за вами.", "tool_not_assigned");
    if (markOf(need("tools", toolId)))
      refuse(409, "Інструмент втрачено, списано або він на обслуговуванні.", "tool_unavailable");
    if (db["tool-transfers"].some((t) => t.toolAssignmentId === open.id && t.status === "Pending"))
      refuse(409, "На це вже є запит на передачу.", "transfer_pending");
    need("users", toId);
    const row = {
      id: uuid(),
      toolId,
      toolAssignmentId: open.id,
      fromUserId: from.id,
      toUserId: toId,
      status: "Pending",
      initiatedAt: now(),
      respondedAt: null,
    };
    db["tool-transfers"].unshift(row);
    push(toId, "Вам передають інструмент", `${from.fullName}: ${need("tools", toolId).serialNumber}`, "/transfers");
    return row;
  };
  const transferVehicle = (from, toId, vehicleId) => {
    const open = vehicleOpenOf(vehicleId);
    if (!open || open.userId !== from.id) refuse(409, "Це вже не числиться за вами.", "vehicle_not_assigned");
    if (db["vehicle-transfers"].some((t) => t.vehicleAssignmentId === open.id && t.status === "Pending"))
      refuse(409, "На це вже є запит на передачу.", "transfer_pending");
    const row = {
      id: uuid(),
      vehicleAssignmentId: open.id,
      vehicleId,
      fromUserId: from.id,
      toUserId: toId,
      status: "Pending",
      initiatedAt: now(),
      respondedAt: null,
    };
    db["vehicle-transfers"].unshift(row);
    push(toId, "Вам передають техніку", `${from.fullName}: ${need("vehicles", vehicleId).plateNumber}`, "/transfers");
    return row;
  };
  const respond = (name, id, user, side) => {
    const row = need(name, id);
    if (row[side] !== user.id && !isManager(user)) refuse(403, "Ця передача адресована не вам.", "transfer_foreign");
    if (row.status !== "Pending") refuse(409, "Передачу вже опрацьовано або скасовано.", "transfer_not_pending");
    return row;
  };
  const acceptTool = (id, user, sessionId, data = {}) => {
    const row = respond("tool-transfers", id, user, "toUserId");
    const from = need("users", row.fromUserId);
    const to = need("users", row.toUserId);
    const old = need("tool-assignments", row.toolAssignmentId);
    if (old.returnedAt) refuse(409, "Це вже повернуто: прийняти передачу не можна.", "transfer_closed");
    Object.assign(row, { status: "Accepted", respondedAt: now() });
    const evidence = sessionId ?? sessionFor(old, "take");
    Object.assign(old, {
      returnedAt: now(),
      returnedLocationId: old.takenLocationId,
      returnedDetectedToolId: detected(old.toolId, evidence, data).id,
    });
    const liability = liabilityOf(old.id);
    if (liability) Object.assign(liability, { status: "Returned", isOpen: false, closedAt: now() });
    issue(to, old.toolId, old.takenLocationId, evidence, { ...data, dueAt: old.dueAt });
    push(from.id, "Передачу прийнято", `${to.fullName}: ${need("tools", old.toolId).serialNumber}`, "/tools");
    return row;
  };
  const acceptVehicle = (id, user, sessionId, data = {}) => {
    const row = respond("vehicle-transfers", id, user, "toUserId");
    const old = need("vehicle-assignments", row.vehicleAssignmentId);
    if (old.returnedAt) refuse(409, "Це вже повернуто: прийняти передачу не можна.", "transfer_closed");
    Object.assign(row, { status: "Accepted", respondedAt: now() });
    Object.assign(old, { returnedAt: now(), returnedLocationId: old.takenLocationId });
    const to = need("users", row.toUserId);
    const taken = takeVehicle(to, old.vehicleId, old.takenLocationId, old.dueAt);
    if (sessionId) prove("vehicle_assignment", taken.id, "take", to, sessionId, data);
    push(row.fromUserId, "Техніку прийнято", `${to.fullName}`, "/vehicles");
    return row;
  };
  const answer = (name, id, user, side, status) => {
    const row = Object.assign(respond(name, id, user, side), { status, respondedAt: now() });
    const other = side === "toUserId" ? row.fromUserId : row.toUserId;
    push(other, status === "Rejected" ? "Передачу відхилено" : "Передачу скасовано", user.fullName, "/transfers");
    return row;
  };

  // ---------------------------------------------------------------- техніка

  const takeVehicle = (user, vehicleId, locationId, dueAt = null, at = now()) => {
    const vehicle = need("vehicles", vehicleId);
    const open = vehicleOpenOf(vehicleId);
    if (open)
      throw Object.assign(new Refusal(409, "Техніку вже взято.", "vehicle_already_taken"), {
        holderName: nameOf(open.userId),
        holderSince: open.takenAt,
      });
    if (titleOf("vehicle-statuses", vehicle.vehicleStatusId) === "списана")
      refuse(409, "Техніку списано: взяти чи передати її не можна.", "vehicle_written_off");
    need("locations", locationId);
    const row = {
      id: uuid(),
      vehicleId,
      userId: user.id,
      takenLocationId: locationId,
      returnedLocationId: null,
      takenAt: at,
      returnedAt: null,
      dueAt,
      isOverdue: false,
    };
    db["vehicle-assignments"].unshift(row);
    return row;
  };
  const returnVehicle = (row, locationId, at = now()) => {
    if (row.returnedAt) refuse(409, "Техніку вже повернуто.", "vehicle_already_returned");
    cancelTransfers("vehicle-transfers", "vehicleAssignmentId", row.id);
    return Object.assign(row, { returnedAt: at, returnedLocationId: locationId });
  };
  const usageOf = (vehicleId) =>
    Math.max(
      0,
      ...db["fuel-logs"]
        .filter((l) => l.vehicleId === vehicleId && l.status !== "Rejected")
        .map((l) => l.usageAtEvent ?? 0),
      ...db["vehicle-maintenance"].filter((m) => m.vehicleId === vehicleId).map((m) => m.usageAtEvent ?? 0),
    );
  const vehicleAssignments = () => db["vehicle-assignments"].map((a) => ({ ...a, isOverdue: overdue(a) }));
  const documents = () =>
    db["vehicle-documents"].map((d) => ({ ...d, isExpired: Boolean(d.validTo && Date.parse(d.validTo) < clock()) }));
  const addFuel = (user, input, receipt, at = now()) => {
    need("vehicles", input.vehicleId);
    if (!(input.liters > 0) || !(input.amount > 0))
      refuse(400, "Літри й сума мають бути більшими за нуль.", "validation");
    const row = {
      id: uuid(),
      vehicleId: input.vehicleId,
      userId: user.id,
      fuelKind: input.fuelKind,
      liters: Number(input.liters),
      amount: Number(input.amount),
      usageAtEvent: input.usage ?? null,
      receiptFileId: keep(receipt.blob, receipt.name),
      status: "Pending",
      note: input.note ?? null,
      fueledAt: at,
      approvedBy: null,
      approvedAt: null,
    };
    db["fuel-logs"].unshift(row);
    managers().forEach((m) => push(m.id, "Нова заправка", `${user.fullName}: ${row.amount} грн`, "/"));
    return row;
  };

  // ---------------------------------------------------------------- робочий час і звіти

  // Підсумок за період сервер рахує з точних тривалостей, а не з уже округлених хвилин.
  const exactMinutes = new Map();
  const measured = (shift) => {
    const end = Date.parse(shift.endedAt ?? now());
    const rest = shift.breaks.reduce(
      (sum, b) => sum + (Date.parse(b.endedAt ?? shift.endedAt ?? now()) - Date.parse(b.startedAt)),
      0,
    );
    const minutes = Math.max(0, (end - Date.parse(shift.startedAt) - rest) / 60_000);
    exactMinutes.set(shift.id, minutes);
    const forgotten = !shift.endedAt && clock() - Date.parse(shift.startedAt) > REVIEW_AFTER;
    return { ...shift, workedMinutes: Math.floor(minutes), needsReview: forgotten };
  };
  const openShift = (user) => db["work-shifts"].find((s) => s.userId === user.id && !s.endedAt);
  const shiftRow = (user, input) => ({
    id: uuid(),
    userId: user.id,
    userName: user.fullName,
    locationId: input.locationId,
    locationName: need("locations", input.locationId).name,
    startedAt: input.startedAt,
    endedAt: input.endedAt ?? null,
    startLatitude: input.latitude ?? null,
    startLongitude: input.longitude ?? null,
    endLatitude: null,
    endLongitude: null,
    source: input.source ?? "phone",
    note: input.note ?? null,
    workedMinutes: 0,
    needsReview: false,
    breaks: (input.breaks ?? []).map((b) => ({ id: uuid(), ...b })),
    editedAt: null,
  });
  const correctShift = (user, shift, input) => {
    if (!input.reason?.trim()) refuse(400, "Вкажіть причину зміни.", "reason_required");
    if (input.endedAt && Date.parse(input.endedAt) <= Date.parse(input.startedAt))
      refuse(400, "Кінець зміни має бути пізніше за початок.", "shift_end_before_start");
    const old = measured(shift);
    Object.assign(shift, { startedAt: input.startedAt, endedAt: input.endedAt ?? null, editedAt: now() });
    if (input.locationId)
      Object.assign(shift, { locationId: input.locationId, locationName: need("locations", input.locationId).name });
    if (input.breaks) shift.breaks = input.breaks.map((b) => ({ id: uuid(), ...b }));
    (db.shiftEdits[shift.id] ??= []).unshift({
      id: uuid(),
      editedBy: user.id,
      editorName: user.fullName,
      editedAt: now(),
      reason: input.reason,
      oldStartedAt: old.startedAt,
      oldEndedAt: old.endedAt,
      oldWorkedMinutes: old.workedMinutes,
      newStartedAt: shift.startedAt,
      newEndedAt: shift.endedAt,
      newWorkedMinutes: measured(shift).workedMinutes,
    });
    return measured(shift);
  };
  const addReport = (user, input, photos, at = now()) => {
    if (!input.note?.trim()) refuse(400, "Опишіть, що зроблено.", "note_required");
    const row = {
      id: uuid(),
      userId: user.id,
      userName: user.fullName,
      locationId: input.locationId,
      locationName: need("locations", input.locationId).name,
      shiftId: openShift(user)?.id ?? null,
      occurredAt: at,
      note: input.note,
      latitude: input.latitude ?? null,
      longitude: input.longitude ?? null,
      status: "submitted",
      reviewerName: null,
      reviewedAt: null,
      photos: photos.map((photo, position) => ({ id: keep(photo.blob, photo.name), position })),
      toolIds: input.toolIds ?? [],
      comments: [],
      editedAt: null,
    };
    db["work-reports"].unshift(row);
    managers().forEach((m) => push(m.id, "Новий фотозвіт", `${user.fullName}: ${row.locationName}`, "/work-reports"));
    return row;
  };
  const comment = (user, id, text) => {
    const row = need("work-reports", id);
    if (!text?.trim()) refuse(400, "Коментар порожній.", "comment_required");
    row.comments.push({ id: uuid(), authorId: user.id, authorName: user.fullName, text, createdAt: now() });
    const to = isManager(user) ? [row.userId] : managers().map((m) => m.id);
    to.forEach((id) => push(id, "Коментар до фотозвіту", text, "/work-reports"));
    return row;
  };

  // ---------------------------------------------------------------- оренда

  const daysBetween = (from, to) => Math.max(1, Math.ceil((Date.parse(to) - Date.parse(from)) / DAY));
  const rentalView = (rental) => {
    const items = rental.items.map((item) => {
      const end = item.returnedAt ?? now();
      const used = item.handedOverAt ? daysBetween(item.handedOverAt, end) : 0;
      return { ...item, days: used, charge: used * item.dailyPrice };
    });
    const sum = (...kinds) =>
      rental.payments.filter((p) => kinds.includes(p.kind)).reduce((total, p) => total + p.amount, 0);
    const charge = items.reduce((total, item) => total + item.charge, 0);
    const paid = sum("prepayment", "final", "payment") - sum("refund");
    return {
      ...rental,
      items,
      charge,
      paid,
      balance: charge - paid,
      depositHeld: sum("deposit_in") - sum("deposit_out"),
      isOverdue: rental.status === "open" && Date.parse(rental.dueAt) < clock() && items.some((i) => !i.returnedAt),
    };
  };
  const payment = (rental, amount, kind, note = null) => {
    if (amount > 0) rental.payments.push({ id: uuid(), amount: Number(amount), kind, paidAt: now(), note });
  };
  const rentalItem = (itemId) => {
    for (const rental of db.rentals) {
      const item = rental.items.find((i) => i.id === itemId);
      if (item) return { rental, item };
    }
    return refuse(404, "Запис уже не існує.", "not_found");
  };
  const handOver = (itemId, photo, at = now()) => {
    const { rental, item } = rentalItem(itemId);
    if (item.handedOverAt) refuse(409, "Інструмент уже видано.", "rental_item_handed_over");
    if (openOf(item.toolId)) refuse(409, "Інструмент уже взято.", "tool_already_taken");
    Object.assign(item, { handedOverAt: at, hasHandoverPhoto: Boolean(photo) });
    if (photo) files.set(`${item.id}:handover`, { blob: photo.blob, name: photo.name });
    return rental;
  };
  const takeBack = (itemId, { damaged, damageNote }, photo, at = now()) => {
    const { rental, item } = rentalItem(itemId);
    if (!item.handedOverAt || item.returnedAt) refuse(409, "Інструмент уже повернуто.", "tool_already_returned");
    Object.assign(item, {
      returnedAt: at,
      isDamaged: Boolean(damaged),
      damageNote: damaged ? (damageNote ?? null) : null,
      hasReturnPhoto: Boolean(photo),
    });
    if (photo) files.set(`${item.id}:return`, { blob: photo.blob, name: photo.name });
    return rental;
  };

  // ---------------------------------------------------------------- борги

  const CLOSED = new Set(["Returned", "Compensated", "WrittenOff"]);
  const liabilityView = (row) => {
    const assignment = find("tool-assignments", row.toolAssignmentId);
    return {
      ...row,
      isOpen: !CLOSED.has(row.status) && !row.closedAt,
      isDebt: row.status === "Damaged" || row.status === "Lost",
      damageNote: assignment?.damageNote ?? null,
      hasDamagePhoto: Boolean(assignment?.damagePhotoFileId),
      hasPendingClaim: row.claim?.status === "Pending",
    };
  };
  const liabilities = () => db.liabilities.map(liabilityView);
  const setStatus = (toolId, title) => {
    const id = idByTitle("tool-statuses", title);
    if (id) need("tools", toolId).toolStatusId = id;
  };
  const claim = (user, id, description, receipt) => {
    const row = need("liabilities", id);
    if (!liabilityView(row).isDebt) refuse(409, "Цього боргу вже немає.", "liability_not_debt");
    if (row.claim?.status === "Pending")
      refuse(409, "Квитанція по цьому боргу вже на розгляді.", "claim_already_pending");
    if (!description?.trim()) refuse(400, "Додайте опис квитанції.", "claim_description_required");
    files.set(`claim:${row.id}`, { blob: receipt.blob, name: receipt.name });
    row.claim = {
      id: uuid(),
      status: "Pending",
      description,
      submittedAt: now(),
      reviewedAt: null,
      reviewNote: null,
      receiptName: receipt.name,
      receiptContentType: receipt.blob.type || "image/jpeg",
    };
    managers().forEach((m) => push(m.id, "Нова квитанція", user.fullName, "/"));
    return row;
  };

  // ---------------------------------------------------------------- дії з телефона (POST /sync)

  const ACTIONS = {
    "tool.take": (user, d, f, at) =>
      issue(user, d.toolId, d.locationId, (checkFree(d.toolId), sessionOf(user, "take", d, f).id), d, at),
    "tool.return": (user, d, f, at) => {
      const open = openOf(d.toolId);
      if (!open || open.userId !== user.id) refuse(409, "Інструмент уже не числиться за вами.", "tool_not_assigned");
      if (d.damaged && !d.damageNote?.trim()) refuse(400, "Опишіть пошкодження інструмента.", "damage_note_required");
      const place = sessionOf(user, "return", d, f);
      giveBack(user, open, d.locationId, place.id, d, at);
      if (d.damaged) {
        const shots = f.filter((x) => x.kind === "damage");
        let shown = place;
        if (shots.length) {
          shown = session(user, "return", d);
          shots.forEach((shot) => addPhoto(shown.id, shot));
          open.damagePhotoFileId = keep(shots[0].blob, shots[0].name);
        }
        damageReport(user, {
          toolId: d.toolId,
          stage: "return",
          severity: d.severity,
          description: d.damageNote,
          photoSessionId: shown.id,
        });
      }
      return open;
    },
    "tool.transfer": (user, d) => transferTool(user, d.toUserId, d.toolId),
    "transfer.accept": (user, d, f) => acceptTool(d.transferId, user, sessionOf(user, "take", d, f).id, d),
    "transfer.reject": (user, d) => answer("tool-transfers", d.transferId, user, "toUserId", "Rejected"),
    "transfer.cancel": (user, d) => answer("tool-transfers", d.transferId, user, "fromUserId", "Cancelled"),
    "vehicle.take": (user, d, f, at) => {
      const place = sessionOf(user, "take", d, f);
      const row = takeVehicle(user, d.vehicleId, d.locationId, d.dueAt ?? null, at);
      prove("vehicle_assignment", row.id, "take", user, place.id, d);
      return row;
    },
    "vehicle.return": (user, d, f, at) => {
      const open = vehicleOpenOf(d.vehicleId);
      if (!open || open.userId !== user.id) refuse(409, "Техніка вже не числиться за вами.", "vehicle_not_assigned");
      const place = sessionOf(user, "return", d, f);
      prove("vehicle_assignment", open.id, "return", user, place.id, d);
      return returnVehicle(open, d.locationId, at);
    },
    "vehicle.transfer": (user, d) => transferVehicle(user, d.toUserId, d.vehicleId),
    "vehicleTransfer.accept": (user, d, f) => acceptVehicle(d.transferId, user, sessionOf(user, "take", d, f).id, d),
    "vehicleTransfer.reject": (user, d) => answer("vehicle-transfers", d.transferId, user, "toUserId", "Rejected"),
    "vehicleTransfer.cancel": (user, d) => answer("vehicle-transfers", d.transferId, user, "fromUserId", "Cancelled"),
    "fuel.add": (user, d, f, at) =>
      addFuel(
        user,
        d,
        f.find((x) => x.kind === "receipt") ?? refuse(400, "Додайте фото чека.", "receipt_required"),
        at,
      ),
    "liability.claim": (user, d, f) =>
      claim(
        user,
        d.liabilityId,
        d.description,
        f.find((x) => x.kind === "receipt") ?? refuse(400, "Підходять лише фото та PDF.", "claim_file"),
      ),
    "damage.report": (user, d, f) =>
      damageReport(user, {
        ...d,
        type: d.reportType,
        description: d.description ?? d.damageNote ?? "",
        photoSessionId: sessionOf(user, "return", d, f).id,
      }),
    "damage.acknowledge": (user, d) => need("damage-reports", d.damageReportId),
    "shift.start": (user, d, f, at) => {
      if (openShift(user)) refuse(409, "Зміну вже розпочато.", "shift_already_open");
      const row = shiftRow(user, { ...d, startedAt: at });
      db["work-shifts"].unshift(row);
      return row;
    },
    "shift.end": (user, d, f, at) => {
      const row = openShift(user) ?? refuse(409, "Відкритої зміни немає.", "shift_not_open");
      row.breaks.filter((b) => !b.endedAt).forEach((b) => (b.endedAt = at));
      return Object.assign(row, { endedAt: at, endLatitude: d.latitude ?? null, endLongitude: d.longitude ?? null });
    },
    "break.start": (user, d, f, at) => {
      const row = openShift(user) ?? refuse(409, "Відкритої зміни немає.", "shift_not_open");
      if (row.breaks.some((b) => !b.endedAt)) refuse(409, "Перерву вже розпочато.", "break_already_open");
      row.breaks.push({ id: uuid(), startedAt: at, endedAt: null });
      return row;
    },
    "break.end": (user, d, f, at) => {
      const row = openShift(user) ?? refuse(409, "Відкритої зміни немає.", "shift_not_open");
      const open = row.breaks.find((b) => !b.endedAt) ?? refuse(409, "Перерви немає.", "break_not_open");
      open.endedAt = at;
      return row;
    },
    "report.create": (user, d, f, at) =>
      addReport(
        user,
        d,
        f.filter((x) => x.kind === "photo"),
        at,
      ),
    "report.comment": (user, d) => comment(user, d.reportId, d.note),
    "rental.handover": (user, d, f, at) =>
      handOver(
        d.rentalItemId,
        f.find((x) => x.kind === "photo"),
        at,
      ),
    "rental.return": (user, d, f, at) =>
      takeBack(
        d.rentalItemId,
        d,
        f.find((x) => x.kind === "photo"),
        at,
      ),
  };
  const checkFree = (toolId) => {
    const open = openOf(toolId);
    if (open)
      throw Object.assign(new Refusal(409, "Інструмент уже взято.", "tool_already_taken"), {
        holderName: nameOf(open.userId),
        holderSince: open.takenAt,
      });
  };
  const fromBase64 = (file) => {
    const bytes = Uint8Array.from(atob(file.contentBase64 ?? file.content ?? ""), (c) => c.charCodeAt(0));
    return {
      kind: file.kind,
      name: file.name ?? file.fileName ?? "photo.jpg",
      blob: new Blob([bytes], { type: file.contentType ?? "image/jpeg" }),
    };
  };
  const apply = (user, action) => {
    if (db.applied.has(action.id)) return db.applied.get(action.id).answer;
    const input = { ...action.data };
    const before = action.dependsOn && db.applied.get(action.dependsOn)?.result;
    if (before) {
      input.transferId ??= before;
      input.reportId ??= before;
    }
    let reply;
    let result = null;
    try {
      const run =
        ACTIONS[action.type] ?? refuse(400, "Сервер не знає такої дії. Оновіть застосунок.", "action_unknown");
      result = run(user, input, (action.files ?? []).map(fromBase64), action.occurredAt ?? now())?.id ?? null;
      reply = {
        id: action.id,
        status: "applied",
        error: null,
        holderName: null,
        holderSince: null,
        code: null,
        params: null,
      };
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      reply = {
        id: action.id,
        status: "rejected",
        error: error.message,
        holderName: error.holderName ?? null,
        holderSince: error.holderSince ?? null,
        code: error.code ?? null,
        params: null,
      };
    }
    db.applied.set(action.id, { answer: reply, result });
    return reply;
  };
  const enabledModules = () => db.modules.filter((m) => m.enabled).map((m) => m.module);
  const subscription = () => ({ ...db.subscription, modules: enabledModules() });
  const mine = (rows, user) => rows.filter((row) => row.userId === user.id);
  const between = (rows, user) => rows.filter((row) => row.fromUserId === user.id || row.toUserId === user.id);
  const damageFor = (user) => {
    const own = (r) => r.responsibleUserId === user.id || r.reportedByUserId === user.id;
    const open = (r) => !["closed", "rejected"].includes(r.status);
    const hidden = { repairCost: null, payer: null, amount: null, paidAt: null, decisionNote: null };
    return db["damage-reports"]
      .filter((r) => open(r) || own(r))
      .map((r) => (isManager(user) || r.responsibleUserId === user.id ? r : { ...r, ...hidden }));
  };
  const rentalFor = (rental, privileged) => {
    const view = rentalView(rental);
    if (privileged) {
      const { renterPhone: _phone, ...rest } = view;
      return rest;
    }
    const keepOnly = (row, keys) =>
      Object.fromEntries(Object.entries(row).map(([key, value]) => [key, keys.has(key) ? value : null]));
    const { renterPhone: _phone, ...rest } = keepOnly(view, new Set(["id", "dueAt", "isOverdue", "items"]));
    return {
      ...rest,
      items: view.items.map((i) => keepOnly(i, new Set(["id", "toolId", "handedOverAt", "returnedAt"]))),
    };
  };
  let cursor = 1000;
  const sync = (user, request) => {
    const results = (request.actions ?? []).map((action) => apply(user, action));
    const privileged = isManager(user);
    const contours = enabledModules().includes("camera_contours")
      ? db.contours
      : { ...db.contours, contours: [], choices: [] };
    const front = (id) => db["vehicle-photos"].find((p) => p.vehicleId === id)?.id ?? null;
    return {
      cursor: ++cursor,
      full: true,
      results,
      changed: {
        toolTypes: db["tool-types"],
        brands: db.brands,
        models: db.models,
        vehicleBrands: db["vehicle-brands"],
        vehicleCategories: db["vehicle-categories"],
        vehicleModels: db["vehicle-models"],
        locations: db.locations,
        users: db.users.map((u) => {
          const seen = privileged || u.id === user.id;
          return {
            id: u.id,
            fullName: u.fullName,
            isActive: u.isActive,
            latitude: seen ? u.latitude : null,
            longitude: seen ? u.longitude : null,
          };
        }),
        tools: db.tools.map((raw) => {
          const { toolSubtypeId: _s, nicknameNote: _n, nicknameInGemini: _g, ...tool } = withModel(raw);
          const last = lastOf(tool.id);
          const held = Boolean(last && !last.returnedAt);
          return {
            ...tool,
            holderId: held ? last.userId : null,
            locationId: held ? null : (last?.returnedLocationId ?? null),
            takenLocationId: held ? last.takenLocationId : null,
            dueAt: held ? last.dueAt : null,
            mark: markOf(tool),
          };
        }),
        assignments: mine(assignments(), user),
        transfers: between(db["tool-transfers"], user),
        liabilities: mine(liabilities(), user).filter((l) =>
          ["Damaged", "Lost", "Compensated", "WrittenOff"].includes(l.status),
        ),
        vehicles: db.vehicles.map((v) => ({
          id: v.id,
          vehicleModelId: v.vehicleModelId,
          plateNumber: v.plateNumber,
          vin: v.vin,
          yearMade: v.yearMade,
          price: v.price,
          holderId: vehicleOpenOf(v.id)?.userId ?? null,
          photoId: front(v.id),
          mark: VEHICLE_MARKS[titleOf("vehicle-statuses", v.vehicleStatusId)] ?? null,
        })),
        vehicleAssignments: mine(vehicleAssignments(), user),
        vehicleTransfers: between(db["vehicle-transfers"], user),
        fuelLogs: mine(db["fuel-logs"], user),
        workShifts: mine(db["work-shifts"], user).map((s) => ({ ...measured(s), userName: null, locationName: null })),
        workReports: mine(db["work-reports"], user),
        rentals: enabledModules().includes("tool_rental")
          ? db.rentals.filter((r) => r.status === "open").map((r) => rentalFor(r, privileged))
          : [],
        damageReports: damageFor(user),
      },
      deleted: {},
      subscription: subscription(),
      contours,
      editPolicy: db["edit-policy"],
    };
  };

  // ---------------------------------------------------------------- статистика

  const period = (query) => {
    const day = (text) => Date.parse(`${text.slice(0, 10)}T00:00:00Z`);
    const to = (query.get("to") ? day(query.get("to")) : day(now())) + DAY;
    const from = query.get("from") ? day(query.get("from")) : to - 30 * DAY;
    return { from, to, view: { from: new Date(from).toISOString(), to: new Date(to).toISOString() } };
  };
  const inside = (value, p) => value && Date.parse(value) >= p.from && Date.parse(value) < p.to;
  const hours = (rows) => {
    if (!rows.length) return null;
    const total = rows.reduce((sum, a) => sum + (Date.parse(a.returnedAt) - Date.parse(a.takenAt)), 0);
    return Math.round((total / rows.length / 3_600_000) * 10) / 10;
  };
  const real = () => assignments().filter((a) => !a.cancelledAt);
  const debts = () => liabilities().filter((l) => l.isDebt && l.isOpen);
  const perDay = (rows, p) => {
    const days = {};
    const add = (value, key) => {
      if (!inside(value, p)) return;
      const day = value.slice(0, 10);
      (days[day] ??= { day, takes: 0, returns: 0 })[key]++;
    };
    rows.forEach((a) => (add(a.takenAt, "takes"), add(a.returnedAt, "returns")));
    return Object.values(days).sort((a, b) => a.day.localeCompare(b.day));
  };
  const flow = (rows, p) => {
    const returns = rows.filter((a) => inside(a.returnedAt, p));
    return {
      takes: rows.filter((a) => inside(a.takenAt, p)).length,
      returns: returns.length,
      onHands: rows.filter((a) => !a.returnedAt).length,
      overdue: rows.filter((a) => a.isOverdue).length,
      damagedReturns: returns.filter((a) => a.isDamaged).length,
      averageHoldHours: hours(returns),
    };
  };
  const companyStats = (query) => {
    const p = period(query);
    const rows = real();
    const debt = debts();
    const states = { free: 0, onHands: 0, rented: 0, service: 0, lost: 0, writtenOff: 0 };
    const names = { service: "service", lost: "lost", written_off: "writtenOff" };
    for (const tool of db.tools) {
      const mark = markOf(tool);
      states[mark ? names[mark] : openOf(tool.id) ? "onHands" : rentedItem(tool.id) ? "rented" : "free"]++;
    }
    return {
      period: p.view,
      toolsTotal: db.tools.length,
      ...flow(rows, p),
      activeWorkers: new Set(rows.filter((a) => inside(a.takenAt, p)).map((a) => a.userId)).size,
      debtCount: debt.length,
      debtAmount: debt.reduce((sum, l) => sum + (l.compensationAmount ?? l.priceAtAssignment), 0),
      perDay: perDay(rows, p),
      states,
    };
  };
  const workerStats = (user, p) => {
    const rows = real().filter((a) => a.userId === user.id);
    const debt = debts().filter((l) => l.userId === user.id);
    const times = rows.flatMap((a) => [a.takenAt, a.returnedAt]).filter(Boolean);
    return {
      userId: user.id,
      fullName: user.fullName,
      ...flow(rows, p),
      debtCount: debt.length,
      debtAmount: debt.reduce((sum, l) => sum + (l.compensationAmount ?? l.priceAtAssignment), 0),
      lastActionAt: times.sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null,
    };
  };
  const locationStats = (query) => {
    const p = period(query);
    return db.locations
      .map((place) => {
        const taken = real().filter((a) => a.takenLocationId === place.id);
        const back = real().filter((a) => a.returnedLocationId === place.id && inside(a.returnedAt, p));
        return {
          locationId: place.id,
          name: place.name,
          takes: taken.filter((a) => inside(a.takenAt, p)).length,
          returns: back.length,
          onHands: taken.filter((a) => !a.returnedAt).length,
          overdue: taken.filter((a) => a.isOverdue).length,
          damagedReturns: back.filter((a) => a.isDamaged).length,
          averageHoldHours: hours(taken.filter((a) => inside(a.returnedAt, p))),
        };
      })
      .filter((row) => row.takes || row.returns || row.onHands);
  };
  const events = (take) => {
    const rows = real().flatMap((a) => {
      const tool = withModel(need("tools", a.toolId));
      const base = {
        assignmentId: a.id,
        toolId: a.toolId,
        brand: titleOf("brands", tool.brandId),
        model: toolTitle(tool),
        toolType: titleOf("tool-types", tool.toolTypeId),
        worker: nameOf(a.userId),
      };
      const place = (id) => find("locations", id)?.name ?? null;
      const list = [{ ...base, kind: "take", at: a.takenAt, location: place(a.takenLocationId) }];
      if (a.returnedAt)
        list.push({
          ...base,
          kind: a.isDamaged ? "damage" : "return",
          at: a.returnedAt,
          location: place(a.returnedLocationId),
        });
      return list;
    });
    return rows.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, take);
  };
  const rentalStats = (query) => {
    const p = period(query);
    const span = Math.round((p.to - p.from) / DAY);
    const rows = db.rentals.map(rentalView).filter((r) => r.status !== "cancelled");
    const tools = {};
    for (const item of rows.flatMap((r) => r.items).filter((i) => i.handedOverAt)) {
      const start = Math.max(Date.parse(item.handedOverAt), p.from);
      const end = Math.min(Date.parse(item.returnedAt ?? now()), p.to);
      if (end <= start) continue;
      const used = Math.max(1, Math.ceil((end - start) / DAY));
      const row = (tools[item.toolId] ??= {
        toolId: item.toolId,
        serialNumber: item.serialNumber,
        toolTitle: item.toolTitle,
        rentedDays: 0,
        utilization: 0,
        income: 0,
      });
      row.rentedDays += used;
      row.utilization = Math.min(1, row.rentedDays / span);
      row.income += used * item.dailyPrice;
    }
    const list = Object.values(tools).sort((a, b) => b.income - a.income);
    return {
      ...p.view,
      rentals: rows.length,
      open: rows.filter((r) => r.status === "open").length,
      overdue: rows.filter((r) => r.isOverdue).length,
      income: list.reduce((sum, t) => sum + t.income, 0),
      received: rows
        .flatMap((r) => r.payments)
        .filter((x) => ["prepayment", "final", "payment"].includes(x.kind) && inside(x.paidAt, p))
        .reduce((sum, x) => sum + x.amount, 0),
      tools: list,
    };
  };
  // Справжній сервер рахує добу в поясі компанії. Тут «компанія» живе там, де відвідувач: панель бере «сьогодні» з його
  // годинника, і з іншим поясом щойно надіслане випадало б із періоду.
  const localDay = (value) => new Date(value).toLocaleDateString("sv-SE");
  const dayStart = (day) => new Date(`${day}T00:00:00`).getTime();
  const workPeriod = (query) => {
    const last = query.get("to")?.slice(0, 10) ?? localDay(now());
    const next = new Date(Date.parse(`${last}T00:00:00Z`) + DAY).toISOString().slice(0, 10);
    const first =
      query.get("from")?.slice(0, 10) ??
      new Date(Date.parse(`${next}T00:00:00Z`) - 30 * DAY).toISOString().slice(0, 10);
    return { from: dayStart(first), to: dayStart(next) };
  };
  const workTime = (query) => {
    const p = workPeriod(query);
    const rows = db["work-shifts"].filter((s) => inside(s.startedAt, p)).map(measured);
    const workers = {};
    for (const shift of rows) {
      const row = (workers[shift.userId] ??= {
        userId: shift.userId,
        fullName: nameOf(shift.userId),
        shifts: 0,
        workedMinutes: 0,
        openShifts: 0,
        needsReview: 0,
        days: {},
      });
      row.shifts++;
      row.workedMinutes += exactMinutes.get(shift.id);
      if (!shift.endedAt) row.openShifts++;
      if (shift.needsReview) row.needsReview++;
      const day = localDay(shift.startedAt);
      (row.days[day] ??= { day, workedMinutes: 0 }).workedMinutes += exactMinutes.get(shift.id);
    }
    const list = Object.values(workers)
      .map((w) => ({
        ...w,
        workedMinutes: Math.floor(w.workedMinutes),
        days: Object.values(w.days)
          .map((d) => ({ ...d, workedMinutes: Math.floor(d.workedMinutes) }))
          .sort((a, b) => a.day.localeCompare(b.day)),
      }))
      .sort((a, b) => a.fullName.localeCompare(b.fullName, "uk"));
    return {
      from: new Date(p.from).toISOString(),
      to: new Date(p.to).toISOString(),
      workedMinutes: list.reduce((sum, w) => sum + w.workedMinutes, 0),
      shifts: rows.length,
      needsReview: rows.filter((s) => s.needsReview).length,
      workers: list,
    };
  };
  const fleetStats = () => {
    const today = now();
    const month = today.slice(0, 7);
    const months = Array.from({ length: 6 }, (_, i) => {
      const date = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)) - 6 + i, 1));
      return date.toISOString().slice(0, 7);
    });
    const spent = (m) =>
      db["fuel-logs"]
        .filter((l) => l.status === "Approved" && l.fueledAt.startsWith(m))
        .reduce((sum, l) => sum + l.amount, 0);
    const soon = (value) => value && Date.parse(value) >= clock() && Date.parse(value) <= clock() + 30 * DAY;
    return {
      totalVehicles: db.vehicles.length,
      assignedVehicles: db["vehicle-assignments"].filter((a) => !a.returnedAt).length,
      overdueAssignments: vehicleAssignments().filter((a) => a.isOverdue).length,
      fleetValue: db.vehicles.reduce((sum, v) => sum + (v.price ?? 0), 0),
      pendingFuelLogs: db["fuel-logs"].filter((l) => l.status === "Pending").length,
      fuelCostThisMonth: spent(month),
      expiringDocuments: documents().filter((d) => soon(d.validTo)).length,
      maintenanceDueSoon: db["vehicle-maintenance"].filter((m) => soon(m.nextDueAt)).length,
      fuelByMonth: months.map((m) => ({ month: `${m}-01`, amount: spent(m) })),
    };
  };
  const overdueReport = () => {
    const users = {};
    for (const a of assignments().filter((x) => x.isOverdue)) {
      const value = need("tools", a.toolId).price ?? 0;
      const row = (users[a.userId] ??= { userId: a.userId, overdueCount: 0, totalValueAtRisk: 0, assignments: [] });
      row.overdueCount++;
      row.totalValueAtRisk += value;
      row.assignments.push({
        assignmentId: a.id,
        toolId: a.toolId,
        dueAt: a.dueAt,
        overdueMinutes: Math.floor((clock() - Date.parse(a.dueAt)) / 60_000),
        valueAtRisk: value,
      });
    }
    return Object.values(users);
  };
  const holders = (toolId) =>
    db["tool-assignments"]
      .filter((a) => a.toolId === toolId && !a.cancelledAt)
      .sort((a, b) => Date.parse(b.takenAt) - Date.parse(a.takenAt))
      .slice(0, 10)
      .map((a) => ({
        assignmentId: a.id,
        userId: a.userId,
        userName: nameOf(a.userId),
        takenAt: a.takenAt,
        returnedAt: a.returnedAt,
        takePhotoSessionId: shownSession(a, "take"),
        returnPhotoSessionId: shownSession(a, "return"),
      }));
  const damageDetails = (id) => {
    const report = need("damage-reports", id);
    const item = report.toolId ? need("tools", report.toolId) : need("vehicles", report.vehicleId);
    const rows = report.toolId ? real().filter((a) => a.toolId === item.id) : [];
    const held = rows.reduce((sum, a) => sum + (Date.parse(a.returnedAt ?? now()) - Date.parse(a.takenAt)), 0);
    return {
      report,
      responsibleName: nameOf(report.responsibleUserId),
      reporterName: nameOf(report.reportedByUserId),
      itemPrice: item.price,
      itemCreatedAt: item.createdAt,
      heldHours: Math.round((held / 3_600_000) * 10) / 10,
      chain: report.toolId ? holders(item.id) : [],
      acknowledgedBy: [],
    };
  };

  // ---------------------------------------------------------------- довідники

  const USED = {
    brands: [["models", "brandId"]],
    models: [["tools", "modelId"]],
    "tool-types": [["models", "toolTypeId"]],
    "location-types": [["locations", "locationTypeId"]],
    locations: [
      ["tool-assignments", "takenLocationId"],
      ["tool-assignments", "returnedLocationId"],
      ["work-shifts", "locationId"],
      ["vehicle-assignments", "takenLocationId"],
    ],
    tools: [["tool-assignments", "toolId"]],
    users: [
      ["tool-assignments", "userId"],
      ["work-shifts", "userId"],
      ["vehicle-assignments", "userId"],
    ],
    vehicles: [
      ["vehicle-assignments", "vehicleId"],
      ["fuel-logs", "vehicleId"],
    ],
    "vehicle-brands": [["vehicle-models", "vehicleBrandId"]],
    "vehicle-models": [["vehicles", "vehicleModelId"]],
    "vehicle-categories": [["vehicle-models", "vehicleCategoryId"]],
    "vehicle-document-types": [["vehicle-documents", "vehicleDocumentTypeId"]],
    "tool-photos": [],
    "vehicle-photos": [],
    "vehicle-documents": [],
    "vehicle-maintenance": [],
    "photo-sessions": [],
    "detected-tools": [],
    "photos-for-detection": [],
  };
  // Поля, які сервер бере з форми; решту рахує сам.
  const FIELDS = {
    brands: { title: "" },
    "tool-types": { title: "" },
    "location-types": { title: "" },
    "vehicle-brands": { title: "" },
    "vehicle-document-types": { title: "" },
    "vehicle-categories": { title: "", usageUnit: "Kilometers" },
    models: { title: "", brandId: null, toolTypeId: null, toolSubtypeId: null },
    "vehicle-models": { title: "", vehicleBrandId: null, vehicleCategoryId: null },
    locations: { name: "", locationTypeId: null, address: "", latitude: 0, longitude: 0, isActive: true },
    tools: { modelId: null, serialNumber: null, toolStatusId: null, price: null },
    vehicles: { vehicleModelId: null, plateNumber: "", vin: null, yearMade: null, price: null, vehicleStatusId: null },
    users: { fullName: "", email: null, phone: null, username: null, roleId: null, isActive: true },
    "vehicle-documents": { vehicleId: null, vehicleDocumentTypeId: null, number: "", validFrom: null, validTo: null },
    "vehicle-maintenance": {
      vehicleId: null,
      kind: "Scheduled",
      performedAt: null,
      usageAtEvent: null,
      cost: null,
      note: null,
      nextDueAt: null,
      nextDueUsage: null,
    },
  };
  const DICTIONARY = new Set([
    "brands",
    "tool-types",
    "location-types",
    "vehicle-brands",
    "vehicle-document-types",
    "vehicle-categories",
    "models",
    "vehicle-models",
  ]);
  const EXTRA = {
    models: () => ({ isGeneric: false }),
    "vehicle-models": () => ({ isGeneric: false }),
    locations: () => ({ createdAt: now() }),
    tools: () => ({ createdAt: now(), nickname: null, nicknameNote: null, nicknameInGemini: false }),
    vehicles: () => ({ createdAt: now() }),
    users: () => ({
      confirmedEmail: false,
      createdAt: now(),
      latitude: null,
      longitude: null,
      mustChangePassword: true,
    }),
    "vehicle-documents": () => ({ fileId: null }),
    "vehicle-maintenance": () => ({ createdAt: now() }),
  };
  const UNIQUE = { tools: "serialNumber", vehicles: "plateNumber", users: "username", locations: "name" };
  const view = (name, row) => {
    if (name === "tools") return withModel(row);
    if (name === "vehicles") return withVehicleModel(row);
    if (name === "tool-assignments" || name === "vehicle-assignments") return { ...row, isOverdue: overdue(row) };
    if (name === "vehicle-documents") return documents().find((d) => d.id === row.id);
    if (name === "rentals") return rentalView(row);
    if (name === "work-shifts") return measured(row);
    if (name === "users") return { temporaryPassword: null, ...row };
    return row;
  };
  const genericModel = (models, kinds, kindField, kindId, brandField, brandId) => {
    const brands = models === "models" ? "brands" : "vehicle-brands";
    const brand = brandId || idByTitle(brands, "generic");
    const known = table(models).find((m) => m.isGeneric && m[kindField] === kindId && m[brandField] === brand);
    if (known) return known.id;
    const title = `${titleOf(kinds, kindId)} (generic)`;
    const row = { id: uuid(), title, [brandField]: brand, [kindField]: kindId, isGeneric: true, isSystem: false };
    if (models === "models") row.toolSubtypeId = null;
    table(models).push(row);
    return row.id;
  };
  const save = (name, id, input) => {
    const fields = FIELDS[name] ?? refuse(405, "Цей довідник веде розробник застосунку.", "read_only");
    const row = id ? need(name, id) : { id: uuid() };
    if (row.isSystem) refuse(403, "Системний запис змінити не можна.", "system_entry");
    const next = Object.fromEntries(
      Object.keys(fields).map((key) => [key, input[key] !== undefined ? input[key] : (row[key] ?? fields[key])]),
    );
    if (DICTIONARY.has(name)) next.title = lower(next.title).trim();
    // Модель можна не вказувати: сервер бере узагальнену для типу й бренду, а немає такої — створює.
    if (name === "tools" && !next.modelId && input.toolTypeId)
      next.modelId = genericModel("models", "tool-types", "toolTypeId", input.toolTypeId, "brandId", input.brandId);
    if (name === "vehicles" && !next.vehicleModelId && input.vehicleCategoryId)
      next.vehicleModelId = genericModel(
        "vehicle-models",
        "vehicle-categories",
        "vehicleCategoryId",
        input.vehicleCategoryId,
        "vehicleBrandId",
        input.vehicleBrandId,
      );
    if (name === "vehicles") next.plateNumber = next.plateNumber.replace(/[\s-]/g, "").toUpperCase();
    if (name === "tools") next.toolStatusId ??= idByTitle("tool-statuses", "доступний");
    if (name === "vehicles") next.vehicleStatusId ??= idByTitle("vehicle-statuses", "в роботі");
    const required = {
      title: "Вкажіть назву.",
      name: "Вкажіть назву.",
      fullName: "Вкажіть ім'я.",
      modelId: "Оберіть модель.",
      plateNumber: "Вкажіть номер.",
      vehicleModelId: "Оберіть модель.",
      roleId: "Оберіть роль.",
    };
    for (const [key, message] of Object.entries(required))
      if (key in next && !next[key]) refuse(400, message, "validation");
    const unique = DICTIONARY.has(name) ? "title" : UNIQUE[name];
    if (unique && next[unique] && table(name).some((r) => r.id !== row.id && lower(r[unique]) === lower(next[unique])))
      refuse(409, "Такий запис уже є.", "already_exists");
    Object.assign(row, next);
    if (!id) {
      Object.assign(row, EXTRA[name]?.() ?? {}, DICTIONARY.has(name) ? { isSystem: false } : {});
      if (name === "users") {
        row.temporaryPassword = "Demo-7421";
        table(name).push(row);
        const created = view(name, row);
        row.temporaryPassword = null;
        return created;
      }
      table(name).unshift(row);
    }
    return view(name, row);
  };
  const drop = (name, id) => {
    const row = need(name, id);
    if (row.isSystem) refuse(403, "Системний запис видалити не можна.", "system_entry");
    const links = USED[name] ?? refuse(405, "Цей довідник веде розробник застосунку.", "read_only");
    if (links.some(([other, field]) => table(other).some((r) => r[field] === id)))
      refuse(409, "Запис використовується, тому видалити його не можна.", "entry_in_use");
    remove(name, id);
    return { status: 204 };
  };

  // ---------------------------------------------------------------- імпорт

  const importRows = (type, input, commit) => {
    const schema =
      db["import-schemas"].types.find((t) => t.type === type) ?? refuse(404, "Невідомий тип.", "not_found");
    const errors = [];
    const good = [];
    for (const { row, cells } of input.rows ?? []) {
      const bad = schema.columns.filter((c) => c.required && !String(cells[c.key] ?? "").trim());
      bad.forEach((c) => errors.push({ row, column: c.key, message: `«${c.title}»: заповніть клітинку.` }));
      if (!bad.length) good.push({ row, cells });
    }
    const result = { applied: false, alreadyImported: false, created: 0, updated: 0, skipped: 0, errors, notes: [] };
    if (errors.length && !input.skipInvalid) return result;
    const text = (cells, key) => String(cells[key] ?? "").trim();
    const entry = (name, title, extra = {}) =>
      table(name).find((r) => lower(r.title) === lower(title)) ??
      (commit
        ? (save(name, null, { title, ...extra }), table(name).find((r) => r.title === lower(title)))
        : { id: null });
    const status = (name, title, fallback) =>
      table(name).find((r) => lower(r.title) === lower(title))?.id ?? idByTitle(name, fallback);
    const writers = {
      tools: (c) => {
        const typeId = entry("tool-types", text(c, "toolType")).id;
        const brandId = entry("brands", text(c, "brand") || "generic").id;
        const modelId = entry("models", text(c, "model") || text(c, "toolType"), { brandId, toolTypeId: typeId }).id;
        return {
          modelId,
          serialNumber: text(c, "serialNumber") || null,
          price: Number(text(c, "price")) || null,
          toolStatusId: status("tool-statuses", text(c, "status"), "доступний"),
        };
      },
      vehicles: (c) => {
        const vehicleCategoryId = entry("vehicle-categories", text(c, "category")).id;
        const vehicleBrandId = entry("vehicle-brands", text(c, "brand") || "generic").id;
        const vehicleModelId = entry("vehicle-models", text(c, "model") || text(c, "category"), {
          vehicleBrandId,
          vehicleCategoryId,
        }).id;
        return {
          vehicleModelId,
          plateNumber: text(c, "plateNumber"),
          vin: text(c, "vin") || null,
          yearMade: Number(text(c, "yearMade")) || null,
          price: Number(text(c, "price")) || null,
        };
      },
      users: (c) => ({
        fullName: text(c, "fullName"),
        phone: text(c, "phone") || null,
        email: text(c, "email") || null,
        username: text(c, "username") || null,
        roleId: idByTitle("roles", /адмін|admin/i.test(text(c, "role")) ? "admin" : "worker"),
      }),
      locations: (c) => ({
        name: text(c, "name"),
        address: text(c, "address"),
        latitude: Number(text(c, "latitude")) || 50.4501,
        longitude: Number(text(c, "longitude")) || 30.5234,
        locationTypeId: entry("location-types", text(c, "locationType") || text(c, "type") || "об'єкт").id,
      }),
    };
    const key = UNIQUE[type];
    for (const { row, cells } of good) {
      const same = key && text(cells, key) && table(type).find((r) => lower(r[key]) === lower(text(cells, key)));
      if (same && input.mode !== "update") {
        result.skipped++;
        continue;
      }
      result[same ? "updated" : "created"]++;
      if (!commit || !writers[type]) continue;
      const saved = save(type, same?.id ?? null, writers[type](cells));
      if (type === "users" && !same) result.notes.push({ row, key: saved.fullName, secret: saved.temporaryPassword });
    }
    result.applied = commit;
    return result;
  };

  // ---------------------------------------------------------------- маршрути

  const routes = [];
  const on = (method, path, run, { open = false, manager = false } = {}) => {
    const names = [];
    const pattern = path.replace(/:(\w+)/g, (_, name) => (names.push(name), "([^/]+)"));
    routes.push({ method, names, pattern: new RegExp(`^${pattern}$`), run, open, manager });
  };
  const get = (path, run, options) => on("GET", path, run, options);
  const file = (form, name = "File") => {
    const value = form?.find((x) => lower(x.name) === lower(name))?.value;
    return value && typeof value === "object" ? value : refuse(400, "Додайте файл.", "file_required");
  };
  const field = (form, name) => form?.find((x) => lower(x.name) === lower(name))?.value ?? null;

  const session200 = (user) => ({
    id: user.id,
    fullName: user.fullName,
    email: user.email,
    role: roleOf(user),
    isActive: true,
    emailConfirmed: user.confirmedEmail,
    accessToken: tokenFor(user),
    refreshToken: `demo-refresh.${user.id}`,
    companyId: "demo-company",
    mustChangePassword: false,
    username: user.username,
    phone: user.phone,
  });
  const profile = (user) => ({
    userId: user.id,
    email: user.email,
    fullName: user.fullName,
    role: roleOf(user),
    hasPhoto: files.has(`profile:${user.id}`),
    username: user.username,
    phone: user.phone,
    mustChangePassword: false,
    claims: [],
  });
  const people = { panel: () => db.users.find((u) => roleOf(u) === "owner") };
  const revoked = new Set();
  const login = (input, client) => {
    const wanted = lower(input.login).trim();
    // У демо підходить будь-який пароль; невідомий логін — перший працівник, у панелі — власниця.
    const known = db.users.find((u) => [u.username, u.email, u.phone].some((x) => x && lower(x) === wanted));
    const user = known ?? (client === "panel" ? people.panel() : db.users.find((u) => u.username === "andrii"));
    if (!user.isActive) refuse(401, "Обліковий запис вимкнено.", "user_inactive");
    revoked.delete(`${client}:${user.id}`);
    current[client] = user.id;
    return session200(user);
  };
  const current = { panel: people.panel().id };

  on("POST", "auth/login", ({ body, client }) => login(body, client), { open: true });
  on("POST", "auth/register", ({ client }) => login({}, client), { open: true });
  on(
    "POST",
    "auth/refresh",
    ({ body, client }) => {
      const id = body?.refreshToken?.split(".")[1] ?? current[client];
      const user = id && find("users", id);
      if (!user || !user.isActive || revoked.has(`${client}:${id}`)) refuse(401, "Сесію завершено.", "session_ended");
      return session200(user);
    },
    { open: true },
  );
  on(
    "POST",
    "auth/revoke",
    ({ client }) => {
      if (client === "panel") delete current.panel;
      return { status: 204 };
    },
    { open: true },
  );
  get("auth/admin-login/methods", () => ({ password: true }), { open: true });
  on(
    "POST",
    "auth/admin-login/request",
    () => {
      const code = String(Math.floor(100000 + Math.random() * 900000));
      db.adminLogin = { id: uuid(), code, approvedBy: null, expiresAt: new Date(clock() + 5 * 60_000).toISOString() };
      return {
        requestId: db.adminLogin.id,
        secret: "demo",
        code: db.adminLogin.code,
        expiresAt: new Date(clock() + 5 * 60_000).toISOString(),
      };
    },
    { open: true },
  );
  on(
    "POST",
    "auth/admin-login/complete",
    () => {
      if (!db.adminLogin?.approvedBy) return { status: 202 };
      const user = need("users", db.adminLogin.approvedBy);
      current.panel = user.id;
      return session200(user);
    },
    { open: true },
  );
  on("POST", "auth/admin-login/lookup", ({ body }) => {
    const digits = String(body?.code ?? "").replace(/\D/g, "");
    if (!db.adminLogin || digits !== db.adminLogin.code) refuse(404, "Код не знайдено.", "not_found");
    return {
      requestId: db.adminLogin.id,
      browser: "Chrome (демо)",
      requestedAt: now(),
      expiresAt: db.adminLogin.expiresAt,
    };
  });
  on("POST", "auth/admin-login/:id/approve", ({ user }) => ((db.adminLogin.approvedBy = user.id), { status: 204 }));
  on("POST", "auth/admin-login/:id/deny", () => ((db.adminLogin = null), { status: 204 }));
  get("auth/profile", ({ user }) => profile(user));
  get("auth/profile/photo", ({ user }) => photoResponse(`profile:${user.id}`));
  on("POST", "auth/profile/photo", ({ user, form }) => (files.set(`profile:${user.id}`, file(form)), {}));
  on("DELETE", "auth/profile/photo", ({ user }) => (files.delete(`profile:${user.id}`), { status: 204 }));
  get("auth/preferences", ({ user }) => ({
    languageCode: null,
    theme: null,
    accentColor: null,
    companyLanguageCode: companyLanguage,
    ...db.preferences[user.id],
  }));
  on("PUT", "auth/preferences", ({ user, body }) => {
    const known = Object.entries(body).filter(([, value]) => value !== undefined && value !== null);
    db.preferences[user.id] = { ...db.preferences[user.id], ...Object.fromEntries(known) };
    return { status: 204 };
  });
  on(
    "PUT",
    "auth/company-language",
    ({ body }) => ((companyLanguage = body.languageCode ?? body.language), { status: 204 }),
  );

  on("POST", "sync", ({ user, body }) => sync(user, body));
  on("POST", "sync/review", () => ({ status: 204 }), { open: true });
  get("sync/problems", () => []);
  get("subscription", () => subscription());
  on("POST", "subscription/pay", () => subscription());
  get("modules", () => db.modules);
  on("PUT", "modules/:name", ({ params, body }) => {
    const row = db.modules.find((m) => m.module === params.name) ?? refuse(404, "Модуль не знайдено.", "not_found");
    Object.assign(row, { enabled: body.enabled, enabledAt: body.enabled ? now() : null });
    return db.modules;
  });
  get("edit-policy", () => db["edit-policy"]);
  on("PUT", "edit-policy", ({ body }) => Object.assign(db["edit-policy"], body));
  get("contours", () => db.contours);
  on("PUT", "contours/tool-types/:id", ({ params, body }) => {
    const rest = db.contours.choices.filter((c) => c.toolTypeId !== params.id || c.isDefault);
    db.contours.choices = rest.map((c) =>
      c.toolTypeId === params.id && body.contourId ? { ...c, contourId: body.contourId, isDefault: false } : c,
    );
    return {};
  });
  on("PUT", "contours/vehicle-categories/:id", ({ params, body }) => {
    db.contours.rules = [
      ...db.contours.rules.filter((r) => r.vehicleCategoryId !== params.id),
      ...(body.sides ? [{ vehicleCategoryId: params.id, sides: body.sides }] : []),
    ];
    for (const [side, contourId] of Object.entries(body.contours ?? {})) {
      const row = db.contours.choices.find((c) => c.vehicleCategoryId === params.id && c.side === side);
      if (row) Object.assign(row, { contourId, isDefault: false });
      else
        db.contours.choices.push({ vehicleCategoryId: params.id, toolTypeId: null, side, contourId, isDefault: false });
    }
    return {};
  });
  get(
    "translations/:language",
    ({ params }) => ({
      language: params.language,
      version: "demo",
      entries: db.translations[params.language] ?? {},
    }),
    { open: true },
  );

  get("developer-access", () => ({ grants: db.grants, journal: [] }));
  get("developer-access/tree", () => db["developer-tree"]);
  on("POST", "developer-access", ({ body }) => {
    const id = uuid();
    const code = Array.from(
      crypto.getRandomValues(new Uint8Array(8)),
      (n) => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[n % 32],
    ).join("");
    db.grants.unshift({
      id,
      developerName: null,
      permissions: body.permissions,
      durationHours: body.durationHours,
      state: "waiting",
      createdAt: now(),
      expiresAt: new Date(clock() + 15 * 60_000).toISOString(),
    });
    return { id, code, codeExpiresAt: new Date(clock() + 15 * 60_000).toISOString() };
  });
  on("DELETE", "developer-access/:id", ({ params }) => {
    const grant = db.grants.find((g) => g.id === params.id);
    if (grant) grant.state = "revoked";
    return {};
  });
  get("developer-requests", () => db["developer-requests"]);
  on("POST", "developer-requests", ({ user, form }) => {
    const row = {
      id: uuid(),
      type: field(form, "Type"),
      text: field(form, "Text"),
      status: "new",
      hasFile: Boolean(form.find((x) => x.name === "File")),
      companyName: "Будівельна компанія «Приклад»",
      authorName: user.fullName,
      createdAt: now(),
      updatedAt: null,
    };
    if (row.hasFile) files.set(`request:${row.id}`, file(form));
    db["developer-requests"].unshift(row);
    return row;
  });
  get("developer-requests/:id/file", ({ params }) => photoResponse(`request:${params.id}`));

  // --- інструменти
  get("tools/placements", () => db.tools.map(placement).filter((p) => p.userId || p.locationId));
  get("tools/search-any", () => db.tools.map(withModel));
  get("tools/search-available", ({ query }) =>
    db.tools
      .map(withModel)
      .filter((t) => !openOf(t.id) && !markOf(t) && !rentedItem(t.id))
      .filter((t) => ["toolTypeId", "brandId", "modelId"].every((k) => !query.get(k) || t[k] === query.get(k))),
  );
  get("tools/:id/holders", ({ params }) => holders(params.id));
  on("PUT", "tools/:id/nickname", ({ params, body }) =>
    withModel(
      Object.assign(need("tools", params.id), {
        nickname: body.nickname?.trim() || null,
        nicknameNote: body.note?.trim() || null,
        nicknameInGemini: Boolean(body.inGemini),
      }),
    ),
  );
  on("PATCH", "tools/:id/change-status", ({ params, body }) =>
    withModel(Object.assign(need("tools", params.id), { toolStatusId: body.toolStatusId })),
  );
  get("tools", ({ query }) => {
    const ids = query.getAll("ids");
    return db.tools.map(withModel).filter((t) => !ids.length || ids.includes(t.id));
  });
  get("tool-photos/file", async ({ query }) => {
    const photo =
      db["tool-photos"].find((p) => p.toolId === query.get("toolId")) ?? refuse(404, "Фото не знайдено.", "not_found");
    return photoFile(photo.fileId);
  });
  get("tool-photos/tool/:id/cover", ({ params }) => {
    const photo = db["tool-photos"].find((p) => p.toolId === params.id);
    return photo ? photoResponse(photo.fileId) : { status: 204 };
  });
  get("tool-photos/tool/:id/files", ({ params }) =>
    Promise.all(db["tool-photos"].filter((p) => p.toolId === params.id).map((p) => photoFile(p.fileId))),
  );
  on("POST", "tool-photos", ({ form }) => {
    const photo = file(form);
    const row = {
      id: uuid(),
      originalName: photo.name,
      toolId: field(form, "ToolId"),
      uploadDate: now(),
      fileId: keep(photo.blob, photo.name),
    };
    db["tool-photos"].unshift(row);
    return row;
  });

  // --- видачі
  get("tool-assignments", ({ query }) =>
    assignments()
      .filter((a) => !query.get("toolId") || a.toolId === query.get("toolId"))
      .filter((a) => !query.get("userId") || a.userId === query.get("userId")),
  );
  get("tool-assignments/user/:id", ({ params }) => assignments().filter((a) => a.userId === params.id));
  on("POST", "tool-assignments", ({ user, body }) => {
    const who = need("users", body.userId ?? user.id);
    checkFree(body.toolId);
    const shot = body.takenDetectedToolId && find("detected-tools", body.takenDetectedToolId);
    const place = shot ? shot.photoSessionId : session(who, "take", { toolId: body.toolId }).id;
    return { status: 201, body: issue(who, body.toolId, body.locationId ?? body.takenLocationId, place, body) };
  });
  on("PATCH", "tool-assignments/:id/due", ({ params, body }) =>
    view("tool-assignments", Object.assign(need("tool-assignments", params.id), { dueAt: body.dueAt })),
  );
  on("PATCH", "tool-assignments/:id/cancel", ({ params, body, user }) => {
    const row = need("tool-assignments", params.id);
    if (row.returnedAt) refuse(409, "Інструмент уже повернуто.", "tool_already_returned");
    if (!body?.reason?.trim()) refuse(400, "Вкажіть причину.", "reason_required");
    Object.assign(row, {
      cancelledAt: now(),
      cancelledByUserId: user.id,
      cancelReason: body.reason,
      returnedAt: now(),
      returnedLocationId: row.takenLocationId,
    });
    const liability = liabilityOf(row.id);
    if (liability) Object.assign(liability, { status: "Returned", closedAt: now() });
    cancelTransfers("tool-transfers", "toolAssignmentId", row.id);
    push(row.userId, "Видачу скасовано", `${need("tools", row.toolId).serialNumber}: ${body.reason}`, "/tools");
    return view("tool-assignments", row);
  });
  on("PATCH", "tool-assignments/:id/return", ({ params, body, user }) => {
    const row = need("tool-assignments", params.id);
    return view(
      "tool-assignments",
      giveBack(
        need("users", row.userId),
        row,
        body.locationId,
        session(user, "return", { toolId: row.toolId }).id,
        body,
      ),
    );
  });
  get("tool-assignments/:id/damage-photo", ({ params }) =>
    photoResponse(need("tool-assignments", params.id).damagePhotoFileId),
  );
  get("attention-flags", ({ query }) =>
    db["attention-flags"].filter((f) => query.get("open") !== "true" || !f.reviewedAt),
  );
  get("attention-flags/evidence/:type/:id", ({ params }) => {
    const known = db.evidence.filter((e) => e.subjectId === params.id).map((e) => e.row);
    if (known.length || params.type !== "tool_assignment") return known;
    const row = need("tool-assignments", params.id);
    const from = (action, at) => ({
      id: `${row.id}-${action}`,
      action,
      userId: row.userId,
      photoSessionId: shownSession(row, action),
      clientAt: at,
      receivedAt: at,
      latitude: null,
      longitude: null,
      distanceMeters: null,
      usageValue: null,
    });
    return [from("take", row.takenAt), ...(row.returnedAt ? [from("return", row.returnedAt)] : [])].filter(
      (e) => e.photoSessionId,
    );
  });
  on("PATCH", "attention-flags/:id/review", ({ params, body, user }) => {
    Object.assign(need("attention-flags", params.id), {
      reviewedAt: now(),
      reviewedByUserId: user.id,
      reviewedByName: user.fullName,
      reviewComment: body?.comment ?? null,
    });
    return { status: 204 };
  });
  get("overdue-report", () => overdueReport());
  for (const [name, accept] of [
    ["tool-transfers", acceptTool],
    ["vehicle-transfers", acceptVehicle],
  ]) {
    on("PATCH", `${name}/:id/accept`, ({ params, user }) => accept(params.id, user));
    on("PATCH", `${name}/:id/reject`, ({ params, user }) => answer(name, params.id, user, "toUserId", "Rejected"));
    on("PATCH", `${name}/:id/cancel`, ({ params, user }) => answer(name, params.id, user, "fromUserId", "Cancelled"));
  }
  get("tool-transfers/tool/:id", ({ params }) => db["tool-transfers"].filter((t) => t.toolId === params.id));

  // --- розпізнавання
  get("action-types/by-title/:title", ({ params }) => db["action-types"].find((a) => a.title === params.title));
  on("POST", "photo-sessions", ({ user, body }) => ({ status: 201, body: session(user, "take", body) }));
  get("photo-sessions", ({ query }) => {
    const ids = query.getAll("ids");
    return db["photo-sessions"].filter((s) => !ids.length || ids.includes(s.id));
  });
  on("POST", "photos-for-detection", ({ form }) => ({
    status: 201,
    body: addPhoto(field(form, "PhotoSessionId"), file(form)),
  }));
  get("photos-for-detection/session/:id/files", ({ params }) =>
    Promise.all(photosOf(params.id).map((p) => photoFile(p.fileId))),
  );
  const detections = (sessionId) =>
    seenOn(sessionId).map(({ model }) => {
      const row = model && db.models.find((m) => m.title === model);
      if (!row) return { toolType: "", brand: null, model: null, nickname: null, confidence: 0.2, redFlagged: true };
      return {
        toolType: titleOf("tool-types", row.toolTypeId),
        brand: titleOf("brands", row.brandId),
        model: row.title,
        nickname: null,
        confidence: 0.94,
        redFlagged: false,
      };
    });
  on("POST", "photos-for-detection/detect/:id", ({ params }) => {
    const job = {
      jobId: uuid(),
      id: null,
      status: "succeeded",
      detections: detections(params.id).filter((d) => d.model),
    };
    job.id = job.jobId;
    db.jobs.push(job);
    return job;
  });
  get(
    "detection-jobs/:id",
    ({ params }) => db.jobs.find((j) => j.id === params.id) ?? refuse(404, "Не знайдено.", "not_found"),
  );
  on("PATCH", "detection-jobs/:id/cancel", () => ({ status: 204 }));
  get("photo-checks", ({ query }) =>
    db["photo-checks"].filter((c) => query.get("open") !== "true" || (c.status === "attention" && !c.decision)),
  );
  on("PATCH", "photo-checks/:id/decide", ({ params, body, user }) => {
    const row = need("photo-checks", params.id);
    if (row.decision) refuse(409, "Рішення вже прийнято.", "photo_check_decided");
    return Object.assign(row, {
      decision: body.confirmed ? "confirmed" : "rejected",
      decisionNote: body.note ?? null,
      decidedAt: now(),
      decidedByName: user.fullName,
    });
  });

  // --- пошкодження й борги
  get("damage-reports", () => db["damage-reports"]);
  get("damage-reports/open", () => db["damage-reports"].filter((r) => !["closed", "rejected"].includes(r.status)));
  get("damage-reports/:id", ({ params }) => damageDetails(params.id));
  on("POST", "damage-reports", ({ user, body }) => damageReport(user, body));
  on("PATCH", "damage-reports/:id/decide", ({ params, body, user }) => {
    const row = need("damage-reports", params.id);
    const debt = row.toolId && row.assignmentId && liabilityOf(row.assignmentId);
    // Закрили без платника, а борг уже підтвердили в «Боргах»: платить працівник, сума звідти.
    const confirmed = body.status === "closed" && !body.payer && debt?.status === "Damaged" && !debt.closedAt;
    Object.assign(row, {
      status: body.status,
      // Чого не надіслали, те лишається: так «Сплачено» не стирає суму.
      payer: confirmed ? "worker" : (body.payer ?? row.payer),
      amount: confirmed ? debt.compensationAmount : (body.amount ?? row.amount),
      repairCost: body.repairCost ?? row.repairCost,
      decisionNote: body.note ?? row.decisionNote,
      maintenanceId: body.maintenanceId ?? row.maintenanceId,
      decidedAt: row.decidedAt ?? now(),
      paidAt: body.paid ? (row.paidAt ?? now()) : row.paidAt,
    });
    const liability = debt;
    if (liability && row.payer === "worker" && row.amount > 0 && row.status !== "rejected")
      Object.assign(liability, {
        status: "Damaged",
        compensationAmount: row.amount,
        note: row.description,
        closedAt: null,
      });
    // Платить не працівник: повідомлення про пошкодження не лишається за ним боргом.
    else if (
      liability &&
      !liability.closedAt &&
      row.payer !== "worker" &&
      ["Active", "Damaged"].includes(liability.status)
    )
      Object.assign(
        liability,
        find("tool-assignments", row.assignmentId)?.returnedAt
          ? { status: "Returned", closedAt: now() }
          : { status: "Active", compensationAmount: null, note: null },
      );
    if (row.responsibleUserId && row.responsibleUserId !== user.id)
      push(row.responsibleUserId, "Рішення щодо пошкодження", row.description, "/liability");
    return row;
  });
  get("damage-reports/:id/comparisons", ({ params }) => db.comparisons[params.id] ?? []);
  on("POST", "damage-reports/:id/comparisons", ({ params, body }) => {
    const broken = seenOn(body.afterSessionId).some((s) => s.name === "drill-damaged.jpg");
    const row = {
      beforeSessionId: body.beforeSessionId,
      afterSessionId: body.afterSessionId,
      comparable: true,
      createdAt: now(),
      findings: broken
        ? [{ uk: "Тріщина на корпусі біля патрона", en: "Crack in the housing near the chuck", confidence: 0.91 }]
        : [],
    };
    (db.comparisons[params.id] ??= []).unshift(row);
    return row;
  });
  on("POST", "damage-reports/:id/invoice", ({ params, form }) => {
    files.set(`invoice:${params.id}`, file(form));
    need("damage-reports", params.id).hasInvoice = true;
    return {};
  });
  get("damage-reports/:id/invoice", ({ params }) => photoResponse(`invoice:${params.id}`));
  get("tool-valuations/inventory", () => ({
    totalValue: db.tools.reduce((sum, t) => sum + (t.price ?? 0), 0),
    toolCount: db.tools.length,
  }));
  get("tool-valuations/liabilities", () => liabilities());
  get("tool-valuations/liabilities/debts", () => debts());
  get("tool-valuations/liabilities/attention", () =>
    liabilities()
      .filter(
        (l) => l.hasPendingClaim || (l.status === "Active" && find("tool-assignments", l.toolAssignmentId)?.isDamaged),
      )
      .map((liability) => ({ liability, userName: nameOf(liability.userId) })),
  );
  get("tool-valuations/liabilities/worker/:id", ({ params }) => liabilities().filter((l) => l.userId === params.id));
  get("tool-valuations/liabilities/tool/:id", ({ params }) => liabilities().filter((l) => l.toolId === params.id));
  get("tool-valuations/liabilities/:id/claim/receipt", ({ params }) => photoResponse(`claim:${params.id}`));
  get("tool-valuations/liabilities/:id", ({ params }) => liabilityView(need("liabilities", params.id)));
  const LIABILITY = {
    damaged: (row, body) => ({
      status: "Damaged",
      compensationAmount: body.compensationAmount,
      note: body.note ?? null,
      closedAt: null,
    }),
    lost: (row, body) => (
      setStatus(row.toolId, "втрачений"),
      { status: "Lost", compensationAmount: body.compensationAmount, note: body.note ?? null, closedAt: null }
    ),
    compensate: (row, body) => ({
      status: "Compensated",
      compensationAmount: body.amount ?? row.compensationAmount,
      note: body.note ?? row.note,
      closedAt: now(),
      claim: row.claim && { ...row.claim, status: "Accepted", reviewedAt: now() },
    }),
    "write-off": (row, body) => ({ status: "WrittenOff", note: body.note ?? row.note, closedAt: now() }),
    "reject-damage": (row, body) => ({ status: "Returned", note: body.note ?? null, closedAt: now() }),
    "claim/reject": (row, body) => ({
      claim: row.claim && { ...row.claim, status: "Rejected", reviewedAt: now(), reviewNote: body.note ?? null },
    }),
  };
  for (const [action, change] of Object.entries(LIABILITY))
    on("PATCH", `tool-valuations/liabilities/:id/${action}`, ({ params, body }) => {
      const row = need("liabilities", params.id);
      Object.assign(row, change(row, body ?? {}));
      push(row.userId, "Борг змінено", need("tools", row.toolId).serialNumber, "/liability");
      return liabilityView(row);
    });
  on("PUT", "tool-valuations/liabilities/:id", ({ params, body }) => {
    const row = need("liabilities", params.id);
    return liabilityView(
      Object.assign(row, {
        compensationAmount: body.compensationAmount ?? row.compensationAmount,
        note: body.note ?? null,
      }),
    );
  });
  on("DELETE", "tool-valuations/liabilities/:id", ({ params }) => liabilityView(remove("liabilities", params.id)[0]));

  // --- техніка
  get("vehicles", () => db.vehicles.map(withVehicleModel));
  get("vehicles/search", ({ query }) => {
    const plate = lower(query.get("plate")).replace(/[\s-]/g, "");
    return db.vehicles
      .filter((v) => lower(v.plateNumber).includes(plate))
      .slice(0, Number(query.get("take")) || 20)
      .map((v) => {
        const row = withVehicleModel(v);
        const open = vehicleOpenOf(v.id);
        return {
          ...row,
          title: titleOf("vehicle-models", v.vehicleModelId),
          modelTitle: titleOf("vehicle-models", v.vehicleModelId),
          brandTitle: titleOf("vehicle-brands", row.vehicleBrandId),
          categoryTitle: titleOf("vehicle-categories", row.vehicleCategoryId),
          statusTitle: titleOf("vehicle-statuses", v.vehicleStatusId),
          holderUserId: open?.userId ?? null,
          holderName: open ? nameOf(open.userId) : null,
        };
      });
  });
  on("PATCH", "vehicles/:id/change-status", ({ params, body }) =>
    withVehicleModel(Object.assign(need("vehicles", params.id), { vehicleStatusId: body.vehicleStatusId })),
  );
  get("vehicle-photos/vehicle/:id", ({ params }) => db["vehicle-photos"].filter((p) => p.vehicleId === params.id));
  get("vehicle-photos/vehicle/:id/cover", ({ params }) => {
    const photo = db["vehicle-photos"].find((p) => p.vehicleId === params.id);
    return photo ? photoResponse(photo.fileId) : { status: 204 };
  });
  get("vehicle-photos/:id/file", ({ params }) => photoResponse(need("vehicle-photos", params.id).fileId));
  on("POST", "vehicle-photos", ({ form }) => {
    const photo = file(form);
    const row = {
      id: uuid(),
      vehicleId: field(form, "VehicleId"),
      photoTypeId: field(form, "PhotoTypeId"),
      fileId: keep(photo.blob, photo.name),
      originalName: photo.name,
      uploadDate: now(),
    };
    db["vehicle-photos"].unshift(row);
    return row;
  });
  get("vehicle-assignments", () => vehicleAssignments());
  on("POST", "vehicle-assignments", ({ body, user }) => ({
    status: 201,
    body: takeVehicle(need("users", body.userId ?? user.id), body.vehicleId, body.takenLocationId, body.dueAt ?? null),
  }));
  on("PATCH", "vehicle-assignments/:id/return", ({ params, body }) =>
    returnVehicle(need("vehicle-assignments", params.id), body.returnedLocationId ?? body.locationId),
  );
  on("PATCH", "vehicle-assignments/:id/due", ({ params, body }) =>
    view("vehicle-assignments", Object.assign(need("vehicle-assignments", params.id), { dueAt: body.dueAt })),
  );
  on("POST", "vehicle-couplings", ({ body }) => {
    const busy = db["vehicle-couplings"].some(
      (c) =>
        c.isActive &&
        [c.tractorVehicleId, c.trailerVehicleId].some(
          (id) => id === body.tractorVehicleId || id === body.trailerVehicleId,
        ),
    );
    if (busy) refuse(409, "Тягач або причіп уже зчеплено.", "already_coupled");
    const row = {
      id: uuid(),
      tractorVehicleId: body.tractorVehicleId,
      trailerVehicleId: body.trailerVehicleId,
      coupledAt: now(),
      uncoupledAt: null,
      isActive: true,
    };
    db["vehicle-couplings"].unshift(row);
    return row;
  });
  on("PATCH", "vehicle-couplings/:id/uncouple", ({ params }) =>
    Object.assign(need("vehicle-couplings", params.id), { uncoupledAt: now(), isActive: false }),
  );
  get("vehicle-maintenance/vehicle/:id/usage", ({ params }) => usageOf(params.id));
  get("vehicle-documents", () => documents());
  get("vehicle-documents/expiring", ({ query }) =>
    documents().filter((d) => d.validTo && Date.parse(d.validTo) <= clock() + (Number(query.get("days")) || 30) * DAY),
  );
  get("fuel-logs/pending", () => db["fuel-logs"].filter((l) => l.status === "Pending"));
  get("fuel-logs/:id/receipt", ({ params }) => photoResponse(need("fuel-logs", params.id).receiptFileId));
  for (const [action, status] of [
    ["approve", "Approved"],
    ["reject", "Rejected"],
  ])
    on("PATCH", `fuel-logs/:id/${action}`, ({ params, body, user }) => {
      const row = need("fuel-logs", params.id);
      if (row.status !== "Pending") refuse(409, "Заправку вже розглянуто.", "fuel_log_reviewed");
      push(
        row.userId,
        status === "Approved" ? "Заправку підтверджено" : "Заправку відхилено",
        `${row.amount} грн`,
        "/vehicles",
      );
      return Object.assign(row, { status, note: body?.note || row.note, approvedBy: user.id, approvedAt: now() });
    });
  get("fleet-stats", () => fleetStats());

  // --- робота
  const shiftsIn = (query) => {
    const p = workPeriod(query);
    return db["work-shifts"]
      .filter((s) => (!query.get("from") && !query.get("to")) || inside(s.startedAt, p))
      .filter((s) => !query.get("userId") || s.userId === query.get("userId"))
      .filter((s) => !query.get("locationId") || s.locationId === query.get("locationId"))
      .map(measured);
  };
  get("work-shifts", ({ query }) => shiftsIn(query));
  get("work-shifts/my", ({ query, user }) => shiftsIn(query).filter((s) => s.userId === user.id));
  get("work-shifts/:id/edits", ({ params }) => db.shiftEdits[params.id] ?? []);
  on("PATCH", "work-shifts/:id", ({ params, body, user }) => correctShift(user, need("work-shifts", params.id), body));
  on("PATCH", "work-shifts/:id/own", ({ params, body, user }) =>
    correctShift(user, need("work-shifts", params.id), body),
  );
  on("POST", "work-shifts/manual", ({ body, user }) => {
    const row = shiftRow(user, { ...body, source: "manual", note: body.reason });
    db["work-shifts"].unshift(row);
    return measured(row);
  });
  get("work-reports", ({ query }) => {
    const p = workPeriod(query);
    return db["work-reports"]
      .filter((r) => (!query.get("from") && !query.get("to")) || inside(r.occurredAt, p))
      .filter((r) => ["userId", "locationId", "status"].every((k) => !query.get(k) || r[k] === query.get(k)));
  });
  get("work-reports/my", ({ user }) => mine(db["work-reports"], user));
  get("work-reports/:id/edits", ({ params }) => db.reportEdits[params.id] ?? []);
  get("work-reports/:id/photos/:photo", ({ params }) => photoResponse(params.photo));
  on("PATCH", "work-reports/:id", ({ params, body, user }) => {
    const row = need("work-reports", params.id);
    (db.reportEdits[row.id] ??= []).unshift({
      editorName: user.fullName,
      editedAt: now(),
      oldNote: row.note,
      newNote: body.note,
      photosAdded: 0,
      photosRemoved: 0,
    });
    return Object.assign(row, { note: body.note, editedAt: now() });
  });
  on("POST", "work-reports/:id/photos", ({ params, form }) => {
    const row = need("work-reports", params.id);
    const photo = file(form);
    row.photos.push({ id: keep(photo.blob, photo.name), position: row.photos.length });
    return row;
  });
  on("DELETE", "work-reports/:id/photos/:photo", ({ params }) => {
    const row = need("work-reports", params.id);
    row.photos = row.photos.filter((p) => p.id !== params.photo);
    return {};
  });
  on("POST", "work-reports/:id/comments", ({ params, body, user }) => comment(user, params.id, body.text ?? body.note));
  on("PATCH", "work-reports/:id/review", ({ params, body, user }) => {
    const row = Object.assign(need("work-reports", params.id), {
      status: body.status,
      reviewerName: user.fullName,
      reviewedAt: now(),
    });
    push(
      row.userId,
      body.status === "accepted" ? "Фотозвіт прийнято" : "До фотозвіту є запитання",
      row.note,
      "/work-reports",
    );
    return row;
  });

  // --- оренда
  get("rentals", ({ query }) =>
    db.rentals.map(rentalView).filter((r) => !query.get("status") || r.status === query.get("status")),
  );
  on("POST", "renters", ({ body }) => {
    if (!body.name?.trim()) refuse(400, "Вкажіть клієнта.", "validation");
    const row = {
      id: uuid(),
      name: body.name,
      phone: body.phone ?? null,
      documentNote: body.documentNote ?? null,
      createdAt: now(),
    };
    db.renters.unshift(row);
    return row;
  });
  on("POST", "rentals", ({ body, user }) => {
    const renter = need("renters", body.renterId);
    if (!body.items?.length) refuse(400, "Додайте хоча б один інструмент.", "rental_items_required");
    for (const { toolId } of body.items) {
      if (rentedItem(toolId)) refuse(409, "Інструмент в оренді в клієнта.", "tool_rented");
      if (markOf(need("tools", toolId)))
        refuse(409, "Інструмент втрачено, списано або він на обслуговуванні.", "tool_unavailable");
    }
    const row = {
      id: uuid(),
      renterId: renter.id,
      renterName: renter.name,
      renterPhone: renter.phone,
      createdByName: user.fullName,
      startsAt: body.startsAt ?? now(),
      dueAt: body.dueAt,
      closedAt: null,
      status: "open",
      isOverdue: false,
      deposit: Number(body.deposit ?? 0),
      note: body.note ?? null,
      charge: 0,
      paid: 0,
      balance: 0,
      depositHeld: 0,
      items: body.items.map((item) => {
        const tool = need("tools", item.toolId);
        return {
          id: uuid(),
          toolId: tool.id,
          serialNumber: tool.serialNumber,
          toolTitle: toolTitle(tool),
          dailyPrice: Number(item.dailyPrice),
          handedOverAt: null,
          hasHandoverPhoto: false,
          returnedAt: null,
          hasReturnPhoto: false,
          isDamaged: false,
          damageNote: null,
          days: 0,
          charge: 0,
        };
      }),
      payments: [],
    };
    payment(row, body.deposit, "deposit_in");
    payment(row, body.prepayment, "prepayment");
    db.rentals.unshift(row);
    return { status: 201, body: rentalView(row) };
  });
  on("POST", "rentals/:id/items/:item/handover", ({ params }) => rentalView(handOver(params.item)));
  on("POST", "rentals/:id/items/:item/return", ({ params, body }) => rentalView(takeBack(params.item, body ?? {})));
  get("rentals/:id/items/:item/photos/:kind", ({ params }) => {
    const { item } = rentalItem(params.item);
    const known = `${item.id}:${params.kind}`;
    return files.has(known)
      ? photoResponse(known)
      : photoResponse(db["tool-photos"].find((p) => p.toolId === item.toolId)?.fileId);
  });
  const refundWithin = (row, amount) => {
    if (Number(amount ?? 0) > rentalView(row).depositHeld)
      refuse(400, "Повернути можна не більше за внесену заставу.", "rental_deposit_exceeded");
  };
  on("POST", "rentals/:id/payments", ({ params, body }) => {
    const row = need("rentals", params.id);
    if (body.kind === "deposit_out") refundWithin(row, body.amount);
    payment(row, body.amount, body.kind, body.note);
    return rentalView(row);
  });
  on("POST", "rentals/:id/close", ({ params, body }) => {
    const row = need("rentals", params.id);
    if (row.items.some((i) => i.handedOverAt && !i.returnedAt))
      refuse(409, "Спершу прийміть усі інструменти.", "rental_items_out");
    refundWithin(row, body?.depositReturned);
    payment(row, body?.finalPayment, "final");
    payment(row, body?.depositReturned, "deposit_out");
    return rentalView(Object.assign(row, { status: "closed", closedAt: now(), note: body?.note ?? row.note }));
  });
  on("POST", "rentals/:id/cancel", ({ params }) => {
    const row = need("rentals", params.id);
    if (row.items.some((i) => i.handedOverAt))
      refuse(409, "Інструмент уже видано: оренду можна лише закрити.", "rental_started");
    return rentalView(Object.assign(row, { status: "cancelled", closedAt: now() }));
  });

  // --- статистика
  get("statistics/company", ({ query }) => companyStats(query));
  get("statistics/locations", ({ query }) => locationStats(query));
  get("statistics/workers", ({ query }) => db.users.map((u) => workerStats(u, period(query))));
  get("statistics/workers/:id", ({ params, query }) => {
    const p = period(query);
    const user = need("users", params.id);
    return {
      period: p.view,
      worker: workerStats(user, p),
      perDay: perDay(
        real().filter((a) => a.userId === user.id),
        p,
      ),
    };
  });
  get("statistics/events", ({ query }) => events(Number(query.get("take")) || 8));
  get("statistics/rentals", ({ query }) => rentalStats(query));
  get("statistics/work-time", ({ query }) => workTime(query));

  // --- імпорт
  get("import/schemas", () => db["import-schemas"]);
  on("POST", "import/:type/preview", ({ params, body }) => importRows(params.type, body, false));
  on("POST", "import/:type/commit", ({ params, body }) => importRows(params.type, body, true));

  // --- люди
  get("users/:id/sessions", ({ params }) =>
    [
      {
        id: `s-${params.id}`,
        client: "mobile",
        deviceName: "Pixel 7 (демо)",
        createdAt: now(),
        lastUsedAt: now(),
        expiresAt: new Date(clock() + 60 * DAY).toISOString(),
        isCurrent: false,
      },
    ].filter((s) => !revoked.has(s.id)),
  );
  on("DELETE", "users/:id/sessions/:session", ({ params }) => {
    revoked.add(params.session);
    revoked.add(`app:${params.id}`);
    push(params.id, "", "", "");
    return {};
  });
  on("POST", "users/:id/reset-password", () => ({ temporaryPassword: "Demo-7421" }));
  on("PATCH", "users/:id/activate", ({ params }) =>
    view("users", Object.assign(need("users", params.id), { isActive: true })),
  );
  on("PATCH", "users/:id/deactivate", ({ params, user }) => {
    if (params.id === user.id) refuse(409, "Себе вимкнути не можна.", "cannot_deactivate_self");
    return view("users", Object.assign(need("users", params.id), { isActive: false }));
  });
  on("PATCH", "users/:id/change-password", ({ params }) => view("users", need("users", params.id)));
  on("PATCH", "users/:id/fcm-token", () => ({ status: 204 }));
  get("users/:id/email-change", () => ({ status: 204 }));
  on("POST", "users/:id/email-change", ({ body }) => ({
    email: body.email,
    newEmail: body.email,
    expiresAt: new Date(clock() + DAY).toISOString(),
  }));
  on("DELETE", "users/:id/email-change", () => ({}));

  // --- решта списків і записів
  const generic = ({ name, id }, method, body) => {
    if (!Array.isArray(db[name]) || ["jobs", "evidence", "liabilities"].includes(name)) return undefined;
    if (method === "GET") return id ? view(name, need(name, id)) : db[name].map((row) => view(name, row));
    if (method === "POST" && !id) return { status: 201, body: save(name, null, body) };
    if (method === "PUT" && id) return save(name, id, body);
    if (method === "DELETE" && id) return drop(name, id);
    return undefined;
  };

  // ---------------------------------------------------------------- порції списків, як у ListChunkFilter

  const RESERVED = new Set(["_from", "_take", "_sort", "_order", "_start", "_end", "q"]);
  const chunk = (rows, query) => {
    const take = Number(query.get("_take"));
    if (!take) return { rows };
    let list = rows;
    const q = lower(query.get("q")).trim();
    if (q) list = list.filter((row) => Object.values(row).some((v) => typeof v === "string" && lower(v).includes(q)));
    for (const [key, wanted] of query) {
      if (RESERVED.has(key) || !wanted) continue;
      if (key === "state" && list.length && "returnedAt" in list[0])
        list = list.filter((row) =>
          wanted === "returned"
            ? row.returnedAt && !row.cancelledAt
            : wanted === "overdue"
              ? !row.returnedAt && row.isOverdue
              : wanted === "issued"
                ? !row.returnedAt
                : true,
        );
      else if (key.startsWith("has") && rows[0] && `${key[3]?.toLowerCase()}${key.slice(4)}Id` in rows[0])
        list = list.filter((row) => String(row[`${key[3].toLowerCase()}${key.slice(4)}Id`] !== null) === wanted);
      else if (rows[0] && key in rows[0])
        list = list.filter((row) => {
          const value = row[key];
          if (value === null) return false;
          return typeof value === "string" && wanted.length > 2
            ? lower(value).includes(lower(wanted))
            : lower(value) === lower(wanted);
        });
    }
    const sort = query.get("_sort");
    if (sort && rows[0] && sort in rows[0]) {
      const side = query.get("_order") === "DESC" ? -1 : 1;
      list = [...list].sort((a, b) => {
        const [x, y] = [a[sort], b[sort]];
        if (x === null || y === null) return (x === null) - (y === null);
        return side * (typeof x === "string" ? byAlphabet.compare(x, y) : x - y);
      });
    }
    const from = Math.max(0, Number(query.get("_from")) || 0);
    const page = list.slice(from, from + take);
    return { rows: page, range: `items ${from}-${from + page.length - 1}/${list.length}` };
  };

  // ---------------------------------------------------------------- вхід

  const tokenFor = (user) => {
    const part = (value) => btoa(JSON.stringify(value)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
    return `${part({ alg: "none" })}.${part({ sub: user.id, exp: Math.floor(clock() / 1000) + 3600 })}.demo`;
  };
  const userOf = (headers, client) => {
    const token = headers.authorization?.split(" ")[1];
    if (!token) return null;
    try {
      const id = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).sub;
      const user = find("users", id);
      return user?.isActive && !revoked.has(`${client}:${id}`) ? user : null;
    } catch {
      return null;
    }
  };

  const handle = async ({ client, method, path, headers = {}, body, form }) => {
    const url = new URL(path, "http://demo/");
    const route = url.pathname.replace(/^\/+|\/+$/g, "");
    const reply = (answer) => {
      if (
        answer &&
        typeof answer === "object" &&
        !Array.isArray(answer) &&
        ("blob" in answer ||
          (typeof answer.status === "number" &&
            Object.keys(answer).every((k) => ["status", "body", "headers"].includes(k))))
      )
        return { headers: {}, ...answer };
      return { status: 200, headers: {}, body: answer };
    };
    try {
      const user = userOf(headers, client);
      const candidates = routes.filter((r) => r.method === method && r.pattern.test(route));
      // Точна адреса перемагає адресу з параметром: work-shifts/my проти work-shifts/:id.
      const known = candidates.sort((a, b) => a.names.length - b.names.length)[0];
      if (!known?.open && !user)
        return { status: 401, headers: {}, body: { code: "session_ended", message: "Сесію завершено." } };
      let answer;
      if (known) {
        const values = route.match(known.pattern).slice(1).map(decodeURIComponent);
        const params = Object.fromEntries(known.names.map((name, i) => [name, values[i]]));
        answer = await known.run({ user, client, params, query: url.searchParams, body, form });
      } else {
        const [name, id, extra] = route.split("/");
        answer = extra ? undefined : generic({ name, id }, method, body);
      }
      if (answer === undefined) {
        missing.push(`${method} /${route}`);
        console.error(`ToolSnap.Demo: немає маршруту ${method} /${route}`);
        return { status: 501, headers: {}, body: { message: "У демонстрації цієї дії немає." } };
      }
      const result = reply(answer);
      if (Array.isArray(result.body) && method === "GET") {
        const { rows, range } = chunk(result.body, url.searchParams);
        result.body = rows;
        if (range) result.headers["content-range"] = range;
      }
      const reads =
        method === "GET" || /^auth\//.test(route) || /detect|photo-sessions|photos-for|fcm-token|preview/.test(route);
      if (!reads && (route !== "sync" || body?.actions?.length)) onChange({ client, method, route, user });
      return { ...result, body: result.body === undefined ? undefined : structuredClone(result.body) };
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return {
        status: error.status,
        headers: {},
        body: { type: "error", title: error.message, status: error.status, code: error.code, message: error.message },
      };
    }
  };

  return {
    handle,
    missing,
    users: () => db.users.filter((u) => u.isActive).map((u) => ({ id: u.id, fullName: u.fullName, role: roleOf(u) })),
    sessionOf: (id) => session200(need("users", id)),
    stickers: () =>
      db.tools.map((t) => ({
        code: `TOOLSNAP:TOOL:${t.id.toUpperCase()}`,
        label: `${toolTitle(t)} · ${t.serialNumber}`,
      })),
  };
}
