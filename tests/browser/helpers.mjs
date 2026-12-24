import { chromium } from "playwright-core";
import { serve } from "../../scripts/serve.mjs";

const PORT = Number(process.env.PORT) || 5311;
export const LIVE = process.env.DEMO_URL;

/** Запускає демо у Chrome. DEMO_URL — перевірити вже опубліковане. */
export const open = async ({ width = 1440, height = 900, port = PORT, phone = false } = {}) => {
  const server = LIVE ? null : await serve(port);
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage({ viewport: { width, height }, locale: "uk-UA" });
  const problems = [];
  const outside = new Set();
  page.on("console", (message) => {
    // Плитки карти в перевірці не завантажуємо: на роботу демо вони не впливають.
    if (message.type() === "error" && !/openstreetmap|ERR_FAILED/.test(message.text() + message.location().url))
      problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(String(error)));
  const own = LIVE ? new URL(LIVE).host : `127.0.0.1:${port}`;
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.protocol.startsWith("http") && url.host !== own) outside.add(url.host);
  });
  await page.route(/tile\.openstreetmap\.org/, (route) => route.abort());
  await page.goto(`${LIVE ?? `http://127.0.0.1:${port}/ToolSnap.Demo/`}?quiet&checks`);
  const panel = page.frameLocator("#panel");
  await panel.getByText("Потребує уваги").first().waitFor({ timeout: 45_000 });
  await page.waitForTimeout(700);
  const demo = {
    page,
    panel,
    app: page.frameLocator("#app"),
    problems,
    outside,
    report: () => page.evaluate(() => window.toolsnapShell.report()),
    go: async (path) => {
      // Карта Leaflet кидає помилку, якщо піти зі сторінки посеред її анімації: дочекаймося кінця.
      if (await panel.locator(".leaflet-container").count()) await page.waitForTimeout(1200);
      await page.locator("#panel").evaluate((frame, to) => (frame.contentWindow.location.hash = to), `#${path}`);
    },
    openPhone: async () => {
      await page.locator("#phone-toggle").click();
      await page.locator("#app-loading").waitFor({ state: "hidden", timeout: 45_000 });
    },
    close: async () => {
      await browser.close();
      server?.close();
    },
  };
  if (phone) await demo.openPhone();
  return demo;
};
