import assert from "node:assert/strict";
import { test } from "node:test";
import { json } from "../helpers.mjs";
import { open } from "./helpers.mjs";
import { routes } from "./pages.mjs";

const CONTROLS = "main button:visible, main [role=tab]:visible, main [role=combobox]:visible";

/** Натискає кожну кнопку, вкладку й список на частині сторінок панелі; однакові підписи — не більше двох разів. */
export const buttons = (part, of, port) =>
  test(`кнопки панелі ${part + 1}/${of}`, async () => {
    const all = routes(await json("site/data.json"));
    const demo = await open({ port });
    const found = [];
    const covered = [];
    let clicked = 0;
    try {
      for (const path of all.filter((_, i) => i % of === part)) {
        const seen = {};
        for (let i = 0; i < 40; i++) {
          // Щоразу з чистої сторінки: попередня кнопка могла відкрити вікно чи інший розділ.
          await demo.page.keyboard.press("Escape");
          await demo.go("/requests");
          await demo.go(path);
          await demo.page.waitForTimeout(300);
          const controls = demo.panel.locator(CONTROLS);
          if (i >= (await controls.count())) break;
          const control = controls.nth(i);
          const label = await control
            .evaluate((e) => (e.getAttribute("aria-label") ?? e.innerText).trim().slice(0, 50))
            .catch(() => null);
          if (label === null || (seen[label] = (seen[label] ?? 0) + 1) > 2) continue;
          if (await control.isDisabled().catch(() => true)) continue;
          const before = demo.problems.length;
          const missing = (await demo.report()).missing.length;
          const pressed = await control.click({ timeout: 1500 }).then(
            () => true,
            () => false,
          );
          if (!pressed) {
            // Кнопку перекрито або вона зникла: показуємо, а не вдаємо, що натиснули.
            covered.push(`${path} «${label}»`);
            continue;
          }
          clicked++;
          await demo.page.waitForTimeout(250);
          const now = await demo.report();
          if (now.missing.length > missing) found.push(`${path} «${label}»: ${now.missing.at(-1)}`);
          if (demo.problems.length > before) found.push(`${path} «${label}»: ${demo.problems.at(-1).slice(0, 200)}`);
        }
      }
      console.log(`натиснуто ${clicked}, не вдалося ${covered.length}: ${covered.join("; ")}`);
      assert.ok(covered.length <= clicked / 20, "надто багато кнопок не натиснуто");
      assert.deepEqual(found, []);
    } finally {
      await demo.close();
    }
  });
