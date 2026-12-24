import { readFile } from "node:fs/promises";
import { createServer } from "../site/server.js";

const root = new URL("../", import.meta.url);
export const json = async (path) => JSON.parse(await readFile(new URL(path, root), "utf8"));

/** Сервер, клієнти й журнал «push» — так, як їх збирає оболонка. */
export const start = async (at) => {
  const data = await json("site/data.json");
  const pushes = [];
  const changes = [];
  const server = createServer(data, {
    clock: () => Date.parse(at ?? data.recordedAt),
    loadPhoto: async (name) => new Blob([await readFile(new URL(`site/photos/${name}`, root))], { type: "image/jpeg" }),
    onChange: (change) => changes.push(change),
    onPush: (push) => pushes.push(push),
  });
  const as = (id, client) => {
    const authorization = `Bearer ${server.sessionOf(id).accessToken}`;
    return (method, path, body, form) =>
      server.handle({ client, method, path, body, form, headers: { authorization } });
  };
  const people = Object.fromEntries(data.users.map((u) => [u.username, u.id]));
  return {
    server,
    data,
    pushes,
    changes,
    people,
    panel: as(people.olena, "panel"),
    phone: (name) => as(people[name], "app"),
  };
};
