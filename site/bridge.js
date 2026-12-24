// Підключається першим у рамках панелі й застосунку: запити до API віддає серверові в оболонці, а сховища браузера
// замінює пам'яттю. Після оновлення сторінки все починається спочатку, і чужі дані цього домену не зачіпаються.
(() => {
  const client = document.currentScript.dataset.client;
  const shell = window.parent !== window ? window.parent.toolsnapShell : null;
  // Відкрили рамку окремо: без оболонки немає ні сервера, ні даних.
  if (!shell) {
    window.location.replace(new URL("../", window.location.href));
    return;
  }

  for (const name of ["localStorage", "sessionStorage"]) {
    const values = shell.storage(client, name);
    Object.defineProperty(window, name, {
      configurable: true,
      value: {
        getItem: (key) => (values.has(String(key)) ? values.get(String(key)) : null),
        setItem: (key, value) => void values.set(String(key), String(value)),
        removeItem: (key) => void values.delete(String(key)),
        clear: () => values.clear(),
        key: (index) => [...values.keys()][index] ?? null,
        get length() {
          return values.size;
        },
      },
    });
  }

  const entries = (form) =>
    [...form.entries()].map(([name, value]) => ({
      name,
      value: typeof value === "string" ? value : { name: value.name, blob: value },
    }));
  const read = async (request) => {
    const type = request.headers.get("content-type") ?? "";
    if (type.includes("multipart/form-data")) return { form: entries(await request.formData()) };
    const text = await request.text();
    return { body: text ? JSON.parse(text) : undefined };
  };

  const original = window.fetch.bind(window);
  const API = client === "panel" ? `${window.location.origin}/api/` : "https://api.demo.invalid/";
  window.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url, window.location.href);
    if (url.hostname === "nominatim.openstreetmap.org") return shell.geocode(url).then((body) => Response.json(body));
    if (!url.href.startsWith(API)) return original(input, init);
    const request = new Request(input, init);
    const headers = Object.fromEntries(request.headers.entries());
    const answer = await shell.handle({
      client,
      method: request.method,
      path: url.href.slice(API.length - 1),
      headers,
      ...(["GET", "HEAD"].includes(request.method) ? {} : await read(request)),
    });
    if (init?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    if (answer.blob) return new Response(answer.blob, { status: answer.status, headers: answer.headers });
    const empty = answer.status === 204 || answer.body === undefined;
    return new Response(empty ? null : JSON.stringify(answer.body), {
      status: answer.status,
      headers: { ...(empty ? {} : { "content-type": "application/json" }), ...answer.headers },
    });
  };

  if (client === "app") {
    window.toolsnapDemo = shell.phone(window);
    // Закритий телефон не малює: його кадри чекають, поки телефон відкриють.
    const draw = window.requestAnimationFrame.bind(window);
    const waiting = [];
    window.requestAnimationFrame = (frame) => (shell.phoneOpen() ? draw(frame) : waiting.push(frame) && 0);
    shell.onPhoneOpen(() => waiting.splice(0).forEach((frame) => draw(frame)));
  }
  window.addEventListener("error", (event) => shell.failed(client, event.message));
  window.addEventListener("unhandledrejection", (event) => shell.failed(client, String(event.reason)));
})();
