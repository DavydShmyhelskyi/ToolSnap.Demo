// Складає демо в dist/: справжні панель і застосунок із закріплених комітів (sources.json) плюс оболонка з site/.
//   node scripts/build.mjs panel app site      # усе; можна назвати лише потрібні частини
import { execFileSync } from "node:child_process";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";

const BASE = process.env.DEMO_BASE ?? "/ToolSnap.Demo/";
const parts = process.argv.slice(2);
const sources = JSON.parse(await readFile("sources.json", "utf8"));
const windows = process.platform === "win32";

const run = (command, args, cwd) => {
  console.log(`> ${command} ${args.join(" ")}`);
  // У Windows npm і flutter — це .cmd/.bat: їх запускає оболонка.
  execFileSync(command, args, { cwd, stdio: "inherit", shell: windows && command !== "git" });
};

/** Чиста копія репозиторію на закріпленому коміті. */
const checkout = (repository, folder) => {
  if (!existsSync(folder))
    run("git", ["clone", "-q", `https://github.com/DavydShmyhelskyi/ToolSnap.${repository}.git`, folder]);
  run("git", ["fetch", "-q", "origin"], folder);
  run("git", ["checkout", "-q", "--force", sources[repository]], folder);
};

/** Заміна у скопійованому коді; якщо місця вже немає, збірка зупиняється, а не мовчить. */
const patch = async (file, what, replacement) => {
  const before = await readFile(file, "utf8");
  const after = before.replace(what, replacement);
  if (after === before) throw new Error(`Немає що замінити у ${file}: ${what}`);
  await writeFile(file, after);
};

if (parts.includes("panel")) {
  const folder = ".build/panel";
  checkout("AdminReact", folder);
  // react-admin у робочій збірці повідомляє розробникам адресу сайту; демо нікуди нічого не надсилає.
  await patch(`${folder}/src/admin/AdminApp.jsx`, /<Admin\r?\n/, "<Admin\n      disableTelemetry\n");
  // Панель живе не в корені домену, а логотип шукає від кореня.
  for (const file of ["admin/layout/Layout.jsx", "pages/sign-in/SignIn.jsx"])
    await patch(`${folder}/src/${file}`, /url\(\/logo\.png\)/g, `url(${BASE}panel/logo.png)`);
  run("npm", ["ci", "--no-audit", "--no-fund"], folder);
  run("npx", ["vite", "build", `--base=${BASE}panel/`], folder);
  await rm("dist/panel", { recursive: true, force: true });
  await cp(`${folder}/dist`, "dist/panel", { recursive: true });
  const page = await readFile("dist/panel/index.html", "utf8");
  const bridge = '<script src="../bridge.js" data-client="panel"></script>';
  // Міст має спрацювати раніше за панель, тому стоїть першим у <head>.
  await writeFile("dist/panel/index.html", page.replace("<head>", `<head>\n    ${bridge}`));
}

if (parts.includes("app")) {
  const folder = ".build/app";
  checkout("Flutter", folder);
  await cp("overlay/app", folder, { recursive: true });
  await patch(
    `${folder}/lib/data/sync/sync_service.dart`,
    "import 'dart:io' show IOException;",
    "import '../../demo/io_stub.dart' show IOException;",
  );
  run("flutter", ["pub", "get"], folder);
  // WebAssembly малює помітно плавніше; для браузерів без нього в збірці лишається варіант на JavaScript.
  const args = ["build", "web", "--release", "-t", "lib/main_demo.dart", "--no-web-resources-cdn", "--wasm"];
  run("flutter", [...args, `--base-href=${BASE}app/`, "--dart-define=API_BASE_URL=https://api.demo.invalid"], folder);
  await rm("dist/app", { recursive: true, force: true });
  // Карти символів потрібні лише розробникам Flutter, а важать більше за сам застосунок.
  const useful = (path) => !/\.(symbols|map)$/.test(path);
  await cp(`${folder}/build/web`, "dist/app", { recursive: true, filter: useful });
}

if (parts.includes("site")) {
  await mkdir("dist", { recursive: true });
  await cp("site", "dist", { recursive: true });
}
