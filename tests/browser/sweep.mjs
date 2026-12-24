import assert from "node:assert/strict";
import { test } from "node:test";
import { json } from "../helpers.mjs";
import { open } from "./helpers.mjs";
import { routes } from "./pages.mjs";

const BAD =
  /Не вдалося завантажити|Щось пішло не так|Помилка завантаження|Сторінку не знайдено|Доступ заборонено|Не знайдено:/;

/** Відкриває частину сторінок панелі: жодної помилки, порожнього екрана чи незнайомого запиту. */
export const sweep = (part, of, size) =>
  test(`сторінки панелі ${part + 1}/${of}, ширина ${size.width}`, async () => {
    const all = routes(await json("site/data.json"));
    const demo = await open(size);
    const found = [];
    try {
      for (const path of all.filter((_, i) => i % of === part)) {
        const before = demo.problems.length;
        await demo.go(path);
        await demo.page.waitForTimeout(150);
        const text = async () => (await demo.panel.locator("#main-content, main").first().innerText()).trim();
        await demo.panel
          .locator(".MuiCircularProgress-root, .RaLoading-root")
          .first()
          .waitFor({ state: "detached", timeout: 15_000 })
          .catch(() => found.push(`${path}: завантаження не скінчилося`));
        await demo.page.waitForTimeout(350);
        // Екран вантажиться окремим файлом: на завантаженому комп'ютері текст з'являється не одразу.
        let shown = await text();
        for (let i = 0; i < 20 && shown.length < 15; i++) {
          await demo.page.waitForTimeout(250);
          shown = await text();
        }
        if (shown.length < 15) found.push(`${path}: порожньо «${shown}»`);
        if (BAD.test(shown)) found.push(`${path}: ${shown.match(BAD)[0]}`);
        const wide = await demo.page
          .locator("#panel")
          .evaluate((f) => f.contentDocument.documentElement.scrollWidth - f.clientWidth);
        if (wide > 1) found.push(`${path}: сторінка ширша за екран на ${wide}px`);
        if (demo.problems.length > before)
          found.push(`${path}: ${demo.problems.slice(before).join(" | ").slice(0, 300)}`);
      }
      const { missing, failures } = await demo.report();
      assert.deepEqual(
        {
          found,
          missing: [...new Set(missing)],
          failures,
          outside: [...demo.outside].filter((h) => !h.endsWith("tile.openstreetmap.org")),
        },
        { found: [], missing: [], failures: [], outside: [] },
      );
    } finally {
      await demo.close();
    }
  });
