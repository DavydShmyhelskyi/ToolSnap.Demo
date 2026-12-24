// Показує dist/ за тією ж адресою, що й GitHub Pages: http://127.0.0.1:5310/ToolSnap.Demo/
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { pathToFileURL } from "node:url";

const BASE = "/ToolSnap.Demo/";
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};

export const serve = (port = 5310) =>
  new Promise((resolve) => {
    const server = createServer(async (request, response) => {
      const { pathname } = new URL(request.url, "http://127.0.0.1");
      if (!pathname.startsWith(BASE)) return response.writeHead(404).end();
      const path = normalize(decodeURIComponent(pathname.slice(BASE.length))) || ".";
      if (path.startsWith("..")) return response.writeHead(403).end();
      const file = join(
        "dist",
        path === "." || path.endsWith("\\") || path.endsWith("/") ? join(path, "index.html") : path,
      );
      try {
        const body = await readFile(file);
        response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" }).end(body);
      } catch {
        response.writeHead(404).end();
      }
    });
    server.listen(port, "127.0.0.1", () => resolve(server));
  });

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await serve(Number(process.env.PORT) || 5310);
  console.log(`http://127.0.0.1:5310${BASE}`);
}
