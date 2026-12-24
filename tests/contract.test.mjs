import assert from "node:assert/strict";
import { test } from "node:test";
import { json, start } from "./helpers.mjs";

// Відповіді записано зі справжнього сервера, а він рахує добу за Києвом.
process.env.TZ = "Europe/Kyiv";

const recorded = await json("tests/recorded.json");

// Порядок списків сервер не обіцяє; дати пишуться по-різному; поточна зміна тривалості оренди росте.
const plain = (value) => {
  if (Array.isArray(value)) {
    const rows = value.map(plain);
    return rows.every((r) => r && typeof r === "object")
      ? rows.sort((a, b) => key(a).localeCompare(key(b)))
      : [...rows].sort();
  }
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort()
        .map(([k, v]) => [k, plain(v)]),
    );
  if (typeof value === "string" && /^\d{4}-\d\d-\d\dT/.test(value)) return new Date(value).toISOString();
  return typeof value === "number" ? Math.round(value * 1000) / 1000 : value;
};
const key = (row) => row.id ?? JSON.stringify(row);

for (const route of Object.keys(recorded).filter((r) => r.startsWith("GET ")))
  test(`${route}: те саме, що справжній сервер`, async () => {
    const { panel } = await start();
    const answer = await panel("GET", route.slice(4));
    assert.equal(answer.status, 200);
    assert.deepEqual(plain(answer.body), plain(recorded[route]));
  });

for (const who of ["owner", "worker"])
  test(`POST /sync для ${who}: ті самі розділи`, async () => {
    const { phone } = await start();
    const { body } = await phone(who === "owner" ? "olena" : "andrii")("POST", "/sync", { cursor: null, actions: [] });
    for (const section of Object.keys(recorded[`sync ${who}`].changed))
      assert.deepEqual(plain(body.changed[section]), plain(recorded[`sync ${who}`].changed[section]), section);
    assert.deepEqual(plain(body.subscription), plain(recorded[`sync ${who}`].subscription));
    assert.deepEqual(Object.keys(body).sort(), Object.keys(recorded[`sync ${who}`]).sort());
  });
