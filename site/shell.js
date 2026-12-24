import { createServer } from "./server.js";

const $ = (id) => document.getElementById(id);
const here = new URL("./", document.baseURI);
const data = await fetch(new URL("data.json", here)).then((response) => response.json());

const photos = new Map();
const loadPhoto = (name) => {
  if (!photos.has(name))
    photos.set(
      name,
      fetch(new URL(`photos/${name}`, here)).then((response) => response.blob()),
    );
  return photos.get(name);
};

const phone = { user: null, push: null, open: null, wake: null };
const failures = [];

const refreshPanel = () => {
  const panel = $("panel").contentWindow;
  // Панель сама перечитує дані, коли вкладка знову стає видимою: інших змін у ній не треба.
  panel?.dispatchEvent(new panel.Event("visibilitychange"));
};
// Закритий телефон спить: зміни й останнє сповіщення чекають, поки його відкриють.
const isOpen = () => !$("phone").hidden;
let missed = null;
const wakePhone = () => {
  phone.wake?.();
  if (missed) deliver(missed);
  missed = null;
};
const deliver = ({ title, body, route }) => {
  if (!isOpen()) missed = title || !missed ? { title, body, route } : missed;
  else if (phone.push) phone.push(title, body, route);
  else toast(title, body, route);
};
let waiting;
const server = createServer(data, {
  loadPhoto,
  onChange: ({ client }) => {
    clearTimeout(waiting);
    // Порожнє сповіщення лише просить застосунок синхронізуватися.
    waiting = setTimeout(() => (client === "app" ? refreshPanel() : deliver({ title: "", body: "", route: "" })), 150);
  },
  onPush: (push) => {
    // Застосунок покаже сповіщення сам і заодно синхронізується.
    if (push.userId === phone.user) setTimeout(() => deliver(push), 400);
  },
});

let hide;
const toast = (title, body, route) => {
  if (!title) return;
  const line = document.createElement("b");
  line.textContent = title;
  $("toast").replaceChildren(line, document.createTextNode(body));
  $("toast").hidden = false;
  $("toast").onclick = () => {
    $("toast").hidden = true;
    phone.open?.(route);
  };
  clearTimeout(hide);
  hide = setTimeout(() => ($("toast").hidden = true), 7000);
};

const SHOTS = [
  ["drill.jpg", "Дриль"],
  ["drill-damaged.jpg", "Дриль із тріщиною"],
  ["screwdriver.jpg", "Шуруповерт"],
  ["hammerdrill.jpg", "Перфоратор"],
  ["grinder.jpg", "Болгарка"],
  ["chainsaw.jpg", "Бензопила"],
  ["saw.jpg", "Дискова пила"],
  ["hammer.jpg", "Молоток"],
  ["truck.jpg", "Вантажівка"],
  ["van.jpg", "Бус"],
  ["excavator.jpg", "Екскаватор"],
  ["electric.jpg", "Електрощит"],
  ["site.jpg", "Об'єкт"],
  ["receipt.jpg", "Чек"],
];

// Пошук адрес теж без мережі: місця демокомпанії.
const geocode = async (url) => {
  const places = data.locations.map((place) => ({
    display_name: `${place.address}, Київ`,
    lat: String(place.latitude),
    lon: String(place.longitude),
  }));
  if (url.pathname.startsWith("/reverse")) {
    const [lat, lon] = [Number(url.searchParams.get("lat")), Number(url.searchParams.get("lon"))];
    const far = (p) => Math.hypot(p.lat - lat, p.lon - lon);
    return { ...places.sort((a, b) => far(a) - far(b))[0], address: {} };
  }
  const words = (url.searchParams.get("q") ?? "")
    .toLowerCase()
    .split(/[\s,.]+/)
    .filter((word) => word.length > 2);
  const found = places.filter((place) => words.some((word) => place.display_name.toLowerCase().includes(word)));
  return found.length ? found : places.slice(0, 1);
};

const storages = new Map();
const owner = server.users().find((user) => user.role === "owner");
const ownerSession = server.sessionOf(owner.id);
window.toolsnapShell = {
  handle: (request) => server.handle(request),
  geocode,
  storage: (client, name) => {
    const key = `${client}:${name}`;
    if (!storages.has(key)) storages.set(key, new Map());
    return storages.get(key);
  },
  failed: (client, message) => failures.push(`${client}: ${message}`),
  phoneOpen: isOpen,
  onPhoneOpen: (handler) => (phone.wake = handler),
  phone: () => {
    const session = server.sessionOf(phone.user);
    const { accessToken, refreshToken, ...user } = session;
    const main = data.locations[0];
    return {
      user: JSON.stringify(user),
      token: accessToken,
      refresh: refreshToken,
      photosUrl: new URL("photos/", here).href,
      checks: new URLSearchParams(window.location.search).has("checks"),
      shots: JSON.stringify(SHOTS.map(([file, label]) => ({ file, label }))),
      get stickers() {
        return JSON.stringify(server.stickers());
      },
      latitude: main.latitude,
      longitude: main.longitude,
      notify: toast,
      set onPush(handler) {
        phone.push = handler;
      },
      set onOpen(handler) {
        phone.open = handler;
      },
      ready: () => ($("app-loading").hidden = true),
    };
  },
  // Відкрити екран застосунку за адресою, як натискання на сповіщення: для перевірок і замірів.
  open: (route) => phone.open?.(route),
  // Для автоматичної перевірки (tests/): чого демо не вміє і що впало.
  report: () => ({ missing: server.missing, failures }),
};
const { accessToken: _a, refreshToken: _r, ...userInfo } = ownerSession;
window.toolsnapShell.storage("panel", "localStorage").set("user_info", JSON.stringify(userInfo));

const startApp = () => {
  Object.assign(phone, { push: null, open: null, wake: null });
  $("toast").hidden = true;
  $("app-loading").hidden = false;
  $("app").src = new URL("app/index.html", here).href;
};
const person = $("person");
const ROLES = { owner: "власниця компанії", admin: "адміністратор", worker: "працівник" };
const fillPeople = () => {
  const users = server.users().sort((a, b) => (a.role === "owner") - (b.role === "owner"));
  person.replaceChildren(
    ...users.map((user) => new Option(`${user.fullName} — ${ROLES[user.role] ?? user.role}`, user.id)),
  );
  person.value = phone.user;
};
phone.user = server.users().find((user) => user.fullName === "Андрій Мельник").id;
fillPeople();
person.onpointerdown = fillPeople;
person.onchange = () => {
  phone.user = person.value;
  startApp();
};

$("phone-toggle").onclick = () => {
  const open = $("phone").hidden;
  $("phone").hidden = !open;
  $("phone-toggle").setAttribute("aria-expanded", String(open));
  $("phone-toggle").textContent = open ? "Закрити телефон" : "Відкрити телефон";
  if (open && !$("app").src) startApp();
  else if (open) wakePhone();
};
$("restart").onclick = () => window.location.reload();
$("hint-open").onclick = () => $("hint").showModal();
document.addEventListener("click", (event) => {
  if (!event.target.closest(".docs")) document.querySelector(".docs").open = false;
});

$("panel").src = new URL("panel/index.html", here).href;
if (!new URLSearchParams(window.location.search).has("quiet")) $("hint").showModal();
