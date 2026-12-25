import assert from "node:assert/strict";
import { test } from "node:test";
import { start } from "./helpers.mjs";

const photo = (name, kind = "photo") => ({ kind, name, contentType: "image/jpeg", content: "/9j/" });
let number = 0;
const act = async (phone, type, data = {}, files = []) => {
  const id = `00000000-0000-4000-8000-${String(++number).padStart(12, "0")}`;
  const action = { id, type, data, files, occurredAt: new Date(Date.parse("2026-12-24T16:12:00Z")).toISOString() };
  const { body } = await phone("POST", "/sync", { cursor: null, actions: [action] });
  return { result: body.results[0], changed: body.changed, action };
};
const freeTool = async (demo, title) => {
  const { body } = await demo.panel("GET", "/tools/search-available");
  const models = (await demo.panel("GET", "/models")).body;
  return body.find((tool) => models.find((m) => m.id === tool.modelId).title === title);
};
const rows = async (demo, path) => (await demo.panel("GET", path)).body;

test("взяте на телефоні видно в кожному розділі панелі, повернене — теж", async () => {
  const demo = await start();
  const phone = demo.phone("andrii");
  const tool = await freeTool(demo, "makita 5008mg");
  const before = await rows(demo, "/statistics/company");
  const place = demo.data.locations[0].id;
  const taken = await act(phone, "tool.take", { toolId: tool.id, locationId: place }, [photo("saw.jpg")]);
  assert.equal(taken.result.status, "applied");
  assert.equal(taken.changed.tools.find((t) => t.id === tool.id).holderId, demo.people.andrii);

  const open = (await rows(demo, "/tool-assignments")).find((a) => a.toolId === tool.id && !a.returnedAt);
  assert.equal(open.userId, demo.people.andrii);
  const after = await rows(demo, "/statistics/company");
  assert.equal(after.onHands, before.onHands + 1);
  assert.equal(after.states.free, before.states.free - 1);
  assert.ok((await rows(demo, "/tool-valuations/liabilities")).some((l) => l.toolAssignmentId === open.id && l.isOpen));
  assert.equal((await rows(demo, "/tools/placements")).find((p) => p.toolId === tool.id).userId, demo.people.andrii);
  assert.equal((await rows(demo, "/photo-checks"))[0].status, "clean");
  assert.equal(demo.changes.length, 1);

  const second = await act(demo.phone("ihor"), "tool.take", { toolId: tool.id, locationId: place }, [photo("saw.jpg")]);
  assert.equal(second.result.status, "rejected");
  assert.equal(second.result.holderName, "Андрій Мельник");

  const back = await act(phone, "tool.return", { toolId: tool.id, locationId: place }, [photo("saw.jpg")]);
  assert.equal(back.result.status, "applied");
  assert.equal((await rows(demo, "/statistics/company")).onHands, before.onHands);
});

test("повторна відправка тієї самої дії нічого не змінює", async () => {
  const demo = await start();
  const phone = demo.phone("andrii");
  const tool = await freeTool(demo, "makita 5008mg");
  const { action } = await act(phone, "tool.take", { toolId: tool.id, locationId: demo.data.locations[0].id }, [
    photo("saw.jpg"),
  ]);
  const count = (await rows(demo, "/tool-assignments")).length;
  const again = await phone("POST", "/sync", { actions: [action] });
  assert.equal(again.body.results[0].status, "applied");
  assert.equal((await rows(demo, "/tool-assignments")).length, count);
});

test("без фото інструмент не взяти; чужий інструмент на знімку потребує уваги", async () => {
  const demo = await start();
  const phone = demo.phone("andrii");
  const tool = await freeTool(demo, "makita 5008mg");
  const data = { toolId: tool.id, locationId: demo.data.locations[0].id };
  assert.equal((await act(phone, "tool.take", data)).result.code, "photo_required");
  assert.equal((await act(phone, "tool.take", data, [photo("hammer.jpg")])).result.status, "applied");
  const [check] = await rows(demo, "/photo-checks?open=true");
  assert.equal(check.mismatch, true);
  assert.equal(check.seenTool, "stanley fatmax");
  assert.ok(demo.pushes.some((p) => p.userId === demo.people.olena && p.route === "/photo-checks"));
  const decided = await demo.panel("PATCH", `/photo-checks/${check.id}/decide`, { confirmed: true, note: null });
  assert.equal(decided.body.decision, "confirmed");
  assert.equal((await rows(demo, "/photo-checks?open=true")).length, 0);
});

test("повернення з пошкодженням: репорт, рішення, борг, квитанція, закриття", async () => {
  const demo = await start();
  const phone = demo.phone("mariia");
  const tool = await freeTool(demo, "black+decker cd121");
  const locationId = demo.data.locations[0].id;
  await act(phone, "tool.take", { toolId: tool.id, locationId }, [photo("drill.jpg")]);
  const data = { toolId: tool.id, locationId, damaged: true, damageNote: "Тріщина", severity: "partial" };
  const back = await act(phone, "tool.return", data, [
    photo("drill-damaged.jpg"),
    photo("drill-damaged.jpg", "damage"),
  ]);
  assert.equal(back.result.status, "applied");
  const report = (await rows(demo, "/damage-reports/open")).find((r) => r.toolId === tool.id && r.status === "new");
  assert.equal(report.description, "Тріщина");
  assert.equal((await rows(demo, "/tool-valuations/liabilities/attention")).length, 1);

  await demo.panel("PATCH", `/damage-reports/${report.id}/decide`, {
    status: "repair",
    payer: "worker",
    amount: 500,
    repairCost: 500,
    note: null,
    maintenanceId: null,
  });
  const debt = (await phone("POST", "/sync", {})).body.changed.liabilities.find((l) => l.toolId === tool.id);
  assert.equal(debt.compensationAmount, 500);
  const claim = await act(phone, "liability.claim", { liabilityId: debt.id, description: "Оплачено" }, [
    photo("receipt.jpg", "receipt"),
  ]);
  assert.equal(claim.result.status, "applied");
  await demo.panel("PATCH", `/tool-valuations/liabilities/${debt.id}/compensate`, { amount: 500, note: null });
  assert.ok(!(await rows(demo, "/tool-valuations/liabilities/debts")).some((l) => l.id === debt.id));
});

test("за пошкодження платить компанія: працівник нічого не винен", async () => {
  const demo = await start();
  const phone = demo.phone("mariia");
  const tool = await freeTool(demo, "black+decker cd121");
  const locationId = demo.data.locations[0].id;
  await act(phone, "tool.take", { toolId: tool.id, locationId }, [photo("drill.jpg")]);
  await act(phone, "tool.return", { toolId: tool.id, locationId, damaged: true, damageNote: "Тріщина" }, [
    photo("drill-damaged.jpg"),
    photo("drill-damaged.jpg", "damage"),
  ]);
  const report = (await rows(demo, "/damage-reports/open")).find((r) => r.toolId === tool.id && r.status === "new");
  await demo.panel("PATCH", `/damage-reports/${report.id}/decide`, {
    status: "closed",
    payer: "company",
    amount: null,
  });

  const mine = (await rows(demo, `/tool-valuations/liabilities/tool/${tool.id}`)).filter((l) => !l.closedAt);
  assert.deepEqual(mine, []);
});

test("закрити репорт без платника не стирає борг, підтверджений у «Боргах»", async () => {
  const demo = await start();
  const phone = demo.phone("mariia");
  const tool = await freeTool(demo, "black+decker cd121");
  const locationId = demo.data.locations[0].id;
  await act(phone, "tool.take", { toolId: tool.id, locationId }, [photo("drill.jpg")]);
  await act(phone, "tool.return", { toolId: tool.id, locationId, damaged: true, damageNote: "Тріщина" }, [
    photo("drill-damaged.jpg"),
    photo("drill-damaged.jpg", "damage"),
  ]);
  const [debt] = await rows(demo, `/tool-valuations/liabilities/tool/${tool.id}`);
  await demo.panel("PATCH", `/tool-valuations/liabilities/${debt.id}/damaged`, { compensationAmount: 100 });
  const report = (await rows(demo, "/damage-reports/open")).find((r) => r.toolId === tool.id && r.status === "new");
  const closed = await demo.panel("PATCH", `/damage-reports/${report.id}/decide`, { status: "closed" });

  assert.deepEqual([closed.body.payer, closed.body.amount], ["worker", 100]);
  const [after] = await rows(demo, `/tool-valuations/liabilities/tool/${tool.id}`);
  assert.deepEqual([after.isDebt, after.compensationAmount], [true, 100]);
});

test("борг за техніку: змінити суму й позначити сплаченим", async () => {
  const demo = await start();
  const [report] = await rows(demo, "/damage-reports");
  const decide = async (body) => (await demo.panel("PATCH", `/damage-reports/${report.id}/decide`, body)).body;
  Object.assign(report, { vehicleId: demo.data.vehicles[0].id, toolId: null });
  await decide({ status: "closed", payer: "worker", amount: 5000 });
  assert.equal((await decide({ status: "closed", payer: "worker", amount: 3000 })).amount, 3000);
  const paid = await decide({ status: "closed", payer: "worker", paid: true });
  assert.equal(paid.amount, 3000);
  assert.ok(paid.paidAt);
});

test("передача інструмента й техніки між людьми", async () => {
  const demo = await start();
  const tool = await freeTool(demo, "makita 5008mg");
  await act(demo.phone("andrii"), "tool.take", { toolId: tool.id, locationId: demo.data.locations[0].id }, [
    photo("saw.jpg"),
  ]);
  await act(demo.phone("andrii"), "tool.transfer", { toolId: tool.id, toUserId: demo.people.ihor });
  assert.ok(demo.pushes.some((p) => p.userId === demo.people.ihor && p.route === "/transfers"));
  const incoming = (await demo.phone("ihor")("POST", "/sync", {})).body.changed;
  const transfer = incoming.transfers.find((t) => t.toolId === tool.id && t.status === "Pending");
  const accepted = await act(demo.phone("ihor"), "transfer.accept", { transferId: transfer.id }, [photo("saw.jpg")]);
  assert.equal(accepted.result.status, "applied");
  assert.equal(accepted.changed.tools.find((t) => t.id === tool.id).holderId, demo.people.ihor);

  const vehicle = incoming.vehicleTransfers.find((t) => t.status === "Pending");
  const reply = await act(demo.phone("ihor"), "vehicleTransfer.accept", { transferId: vehicle.id }, [
    photo("truck.jpg", "front"),
  ]);
  assert.equal(reply.result.status, "applied");
  assert.equal(reply.changed.vehicles.find((v) => v.id === vehicle.vehicleId).holderId, demo.people.ihor);
});

test("зміна, перерва, фотозвіт, коментар, заправка — від телефона до рішення в панелі", async () => {
  const demo = await start();
  const phone = demo.phone("dmytro");
  const locationId = demo.data.locations[2].id;
  for (const [type, data] of [["shift.start", { locationId }], ["break.start"], ["break.end"]])
    assert.equal((await act(phone, type, data)).result.status, "applied", type);
  assert.equal((await act(phone, "shift.start", { locationId })).result.status, "rejected");
  assert.equal(
    (await rows(demo, "/statistics/work-time")).workers.find((w) => w.userId === demo.people.dmytro).openShifts,
    1,
  );
  assert.equal((await act(phone, "shift.end")).result.status, "applied");

  await act(phone, "report.create", { locationId, note: "Готово", toolIds: [] }, [photo("site.jpg")]);
  const report = (await rows(demo, "/work-reports")).find((r) => r.note === "Готово");
  await demo.panel("POST", `/work-reports/${report.id}/comments`, { text: "Дякую" });
  await demo.panel("PATCH", `/work-reports/${report.id}/review`, { status: "accepted" });
  const mine = (await phone("POST", "/sync", {})).body.changed.workReports.find((r) => r.id === report.id);
  assert.equal(mine.status, "accepted");
  assert.equal(mine.comments[0].text, "Дякую");

  const vehicleId = demo.data.vehicles[0].id;
  await act(phone, "fuel.add", { vehicleId, fuelKind: "Diesel", liters: 50, amount: 2900 }, [
    photo("receipt.jpg", "receipt"),
  ]);
  const fuel = (await rows(demo, "/fuel-logs/pending"))[0];
  assert.equal(fuel.amount, 2900);
  const cost = (await rows(demo, "/fleet-stats")).fuelCostThisMonth;
  await demo.panel("PATCH", `/fuel-logs/${fuel.id}/approve`, { note: null });
  assert.equal((await rows(demo, "/fleet-stats")).fuelCostThisMonth, cost + 2900);
});

test("оренда: створити, видати, прийняти, закрити", async () => {
  const demo = await start();
  const tool = await freeTool(demo, "makita 5008mg");
  const body = {
    renterId: demo.data.renters[0].id,
    dueAt: "2026-12-30T10:00:00Z",
    deposit: 1000,
    prepayment: 0,
    items: [{ toolId: tool.id, dailyPrice: 200 }],
  };
  const { body: rental } = await demo.panel("POST", "/rentals", body);
  const item = rental.items[0].id;
  assert.equal((await demo.panel("POST", `/rentals/${rental.id}/close`, {})).status, 200);
  const again = (await demo.panel("POST", "/rentals", body)).body;
  await demo.panel("POST", `/rentals/${again.id}/items/${again.items[0].id}/handover`);
  assert.equal((await demo.panel("POST", `/rentals/${again.id}/close`, {})).status, 409);
  await demo.panel("POST", `/rentals/${again.id}/items/${again.items[0].id}/return`, { damaged: false });
  const tooMuch = await demo.panel("POST", `/rentals/${again.id}/payments`, { amount: 1001, kind: "deposit_out" });
  assert.deepEqual([tooMuch.status, tooMuch.body.code], [400, "rental_deposit_exceeded"]);
  const closed = await demo.panel("POST", `/rentals/${again.id}/close`, { finalPayment: 200, depositReturned: 1000 });
  assert.equal(closed.body.balance, 0);
  assert.ok(item);
});

test("довідники: створити, змінити, заборонити зайве", async () => {
  const demo = await start();
  const created = await demo.panel("POST", "/brands", { title: "Hilti" });
  assert.equal(created.status, 201);
  assert.equal((await demo.panel("POST", "/brands", { title: "hilti" })).status, 409);
  assert.equal((await demo.panel("PUT", `/brands/${created.body.id}`, { title: "Hilti UA" })).body.title, "hilti ua");
  assert.equal((await demo.panel("DELETE", `/brands/${created.body.id}`)).status, 204);
  const system = demo.data.brands.find((b) => b.isSystem);
  assert.equal((await demo.panel("DELETE", `/brands/${system.id}`)).status, 403);
  const used = demo.data.models.find((m) => demo.data.tools.some((t) => t.modelId === m.id));
  assert.equal((await demo.panel("DELETE", `/models/${used.id}`)).status, 409);
});

test("через тиждень дані лишаються свіжими", async () => {
  const demo = await start("2027-01-02T09:00:00Z");
  const stats = await rows(demo, "/statistics/company");
  assert.ok(stats.takes > 50, "статистика за місяць не порожня");
  assert.equal(stats.overdue, 2);
  const future = (await rows(demo, "/tool-assignments")).filter(
    (a) => Date.parse(a.takenAt) > Date.parse("2027-01-02T09:00:00Z"),
  );
  assert.equal(future.length, 0);
});

test("щойно надісланий фотозвіт належить сьогоднішньому дню відвідувача в будь-якому поясі", async () => {
  const before = process.env.TZ;
  try {
    // 18:30 у Нью-Йорку, у Києві вже 25-те; і навпаки — опівночі в Києві, коли за UTC ще 24-те.
    for (const [zone, at, today] of [
      ["America/New_York", "2026-12-24T23:30:00Z", "2026-12-24"],
      ["Europe/Kyiv", "2026-12-24T22:46:00Z", "2026-12-25"],
    ]) {
      process.env.TZ = zone;
      const demo = await start(at);
      const data = { locationId: demo.data.locations[0].id, note: "Нічний", toolIds: [] };
      const id = `00000000-0000-4000-9000-${String(++number).padStart(12, "0")}`;
      const action = { id, type: "report.create", data, files: [photo("site.jpg")], occurredAt: at };
      await demo.phone("andrii")("POST", "/sync", { cursor: null, actions: [action] });
      const list = await rows(demo, `/work-reports?from=${today}&to=${today}`);
      assert.ok(
        list.some((r) => r.note === "Нічний"),
        zone,
      );
    }
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
});

test("невідома адреса — помітна відмова, а не тиша", async () => {
  const demo = await start();
  const answer = await demo.panel("GET", "/nothing/here/at/all");
  assert.equal(answer.status, 501);
  assert.equal(demo.server.missing.length, 1);
});
