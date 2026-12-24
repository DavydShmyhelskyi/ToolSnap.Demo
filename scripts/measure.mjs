// Заміри плавності демо в Chrome зі справжньою відеокартою. Запускати окремо від іншої роботи.
//   node scripts/measure.mjs https://…/ToolSnap.Demo/ [файл.json]
import { writeFile } from "node:fs/promises";
import { chromium } from "playwright-core";

const [url, output] = process.argv.slice(2);
const DEVICES = {
  "комп'ютер": { viewport: { width: 1440, height: 900 }, slow: 1 },
  "слабкий, 375 px": { viewport: { width: 375, height: 760 }, slow: 4 },
};
// Де в меню застосунку «Мої інструменти», «Техніка», «Робота», «Головна».
const MENU = [188, 284, 332, 140];
const browser = await chromium.launch({ channel: "chrome", args: ["--use-angle=d3d11", "--enable-gpu"] });
const result = {};

for (const [device, { viewport, slow }] of Object.entries(DEVICES)) {
  const page = await browser.newPage({ viewport });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Performance.enable");
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: slow });
  let bytes = 0;
  let files = 0;
  cdp.on("Network.loadingFinished", (event) => ((bytes += event.encodedDataLength), files++));
  const row = (result[device] = {});
  const wait = (ms) => page.waitForTimeout(ms);
  const weight = () => `${(bytes / 1048576).toFixed(1)} МБ, ${files} ф.`;

  // Кадри рахує сама сторінка: усі рамки живуть в одному потоці з нею.
  const frames = async (action) => {
    await page.evaluate(() => {
      const state = (window.__frames = { gaps: [], last: performance.now(), on: true });
      const step = (now) => {
        state.gaps.push(now - state.last);
        state.last = now;
        if (state.on) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
    const before = await busy();
    const start = Date.now();
    await action();
    const spent = Date.now() - start;
    const gaps = await page.evaluate(() => ((window.__frames.on = false), window.__frames.gaps.slice(2)));
    const sorted = [...gaps].sort((a, b) => a - b);
    return {
      "кадрів/с": Math.round((gaps.length * 1000) / gaps.reduce((a, b) => a + b, 0)),
      "95 % кадрів, мс": Math.round(sorted[Math.floor(sorted.length * 0.95)]),
      "найдовший, мс": Math.round(sorted.at(-1)),
      "потік зайнятий, %": Math.round(((await busy()) - before) / spent / 0.01),
    };
  };
  const busy = async () => {
    const { metrics } = await cdp.send("Performance.getMetrics");
    return metrics.find((m) => m.name === "TaskDuration").value * 1000;
  };
  const go = (path) => page.locator("#panel").evaluate((f, to) => (f.contentWindow.location.hash = `#${to}`), path);
  const wheel = async (x, y, times = 20) => {
    await page.mouse.move(x, y);
    for (let i = 0; i < times; i++) {
      await page.mouse.wheel(0, i < times / 2 ? 240 : -240);
      await wait(50);
    }
  };
  const center = async (id) => {
    const box = await page.locator(id).boundingBox();
    return [box.x + box.width / 2, box.y + box.height * 0.6];
  };
  const panel = page.frameLocator("#panel");
  const idle = () => frames(() => wait(3000));
  const scrollPanel = async () => {
    await go("/tools");
    await panel.locator("main").getByText("BLA-1007").first().waitFor({ timeout: 60_000 });
    await wait(1500);
    const [x, y] = await center("#panel");
    return frames(() => wheel(x, y));
  };
  const switchPages = () =>
    frames(async () => {
      for (const path of ["/tool-assignments", "/vehicles", "/users", "/work-reports", "/"]) {
        await go(path);
        await wait(700);
      }
    });

  let start = Date.now();
  await page.goto(`${url}?quiet`);
  await panel.getByText("Потребує уваги").first().waitFor({ timeout: 120_000 });
  row["завантаження адмінки"] = { мс: Date.now() - start, вага: weight() };
  await wait(4000);
  row["вага через 4 с без телефона"] = weight();
  row["адмінка: спокій"] = await idle();
  row["адмінка: прокручування"] = await scrollPanel();
  row["адмінка: переходи"] = await switchPages();

  bytes = files = 0;
  start = Date.now();
  await page.locator("#phone-toggle").click();
  await page.locator("#app-loading").waitFor({ state: "hidden", timeout: 180_000 });
  row["відкриття телефона"] = { мс: Date.now() - start, вага: weight() };
  await wait(4000);
  row["телефон відкрито: спокій"] = await idle();
  const app = page.frameLocator("#app");
  // Без дерева доступності кнопок у DOM немає: екран відкриває оболонка.
  if (await page.evaluate(() => Boolean(window.toolsnapShell.open)))
    await page.evaluate(() => window.toolsnapShell.open("/where"));
  else
    await app
      .getByRole("button", { name: /Де інструмент/ })
      .first()
      .click();
  await wait(2500);
  const [x, y] = await center("#app");
  row["телефон: прокручування"] = await frames(() => wheel(x, y));
  // Меню відкриваємо й обираємо за координатами: так само, як людина, і однаково для всіх версій.
  const corner = await page.locator("#app").boundingBox();
  const tap = async (left, top) => {
    await page.mouse.click(corner.x + left, corner.y + top);
    await wait(700);
  };
  row["телефон: переходи"] = await frames(async () => {
    for (const top of MENU) {
      await tap(28, 28);
      await tap(120, top);
    }
  });
  if (viewport.width > 900) {
    row["обидва: прокручування адмінки"] = await scrollPanel();
    row["обидва: переходи адмінки"] = await switchPages();
  }
  await page.locator("#phone-toggle").click();
  await wait(1500);
  row["телефон закрито: спокій"] = await idle();
  row["телефон закрито: прокручування адмінки"] = await scrollPanel();
  row["телефон закрито: переходи адмінки"] = await switchPages();
  row["відеокарта"] = await page.evaluate(() => {
    const gl = document.createElement("canvas").getContext("webgl2");
    return (
      gl?.getParameter(gl.getExtension("WEBGL_debug_renderer_info")?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER) ?? "немає"
    );
  });
  await page.close();
}
await browser.close();
for (const [device, row] of Object.entries(result)) {
  console.log(`\n${device}`);
  for (const [name, value] of Object.entries(row))
    console.log(
      `  ${name}: ${
        typeof value === "string"
          ? value
          : Object.entries(value)
              .map(([k, v]) => `${k} ${v}`)
              .join(", ")
      }`,
    );
}
if (output) await writeFile(output, JSON.stringify(result, null, 2));
