import assert from "node:assert/strict";
import { test } from "node:test";
import { open } from "./helpers.mjs";

/** Сценарій: справжній застосунок і справжня панель поруч, стан спільний. */
export const scenario = (name, port, run, person) =>
  test(name, async () => {
    const demo = await open({ port, phone: true });
    const { app, page, panel } = demo;
    const button = (label) => app.getByRole("button", { name: label }).first();
    const tap = async (label, role = "button") => {
      await app.getByRole(role, { name: label }).first().click({ timeout: 10_000 });
      await page.waitForTimeout(500);
    };
    const type = async (label, text) => {
      await app.getByLabel(label).first().click();
      await page.waitForTimeout(250);
      await page.keyboard.type(text);
      await page.waitForTimeout(250);
    };
    const shoot = async (shot, opener = /^Камера/) => {
      await tap(opener);
      await tap(new RegExp(`^${shot}$`));
      await tap(/^Зняти/);
    };
    const menu = async (label) => {
      await tap(/Відкрити меню/);
      await tap(label);
    };
    const hold = async (label) => {
      await page.locator("#person").selectOption({ label });
      await page.waitForTimeout(400);
      await page.locator("#app-loading").waitFor({ state: "hidden" });
      await button(/Відкрити меню/).waitFor({ timeout: 20_000 });
      await page.waitForTimeout(700);
    };
    const until = async (what, read, pattern) => {
      let last = "";
      for (let i = 0; i < 40; i++) {
        last = await read();
        if (pattern.test(last)) return;
        await page.waitForTimeout(250);
      }
      assert.fail(`${what}: немає ${pattern}. Є: ${last.slice(0, 600)}`);
    };
    const inPanel = (pattern) => until("панель", () => panel.locator("main").first().innerText(), pattern);
    const firstRow = (pattern) =>
      until("перший рядок", () => panel.locator("main tbody tr").first().innerText(), pattern);
    // Flutter дає підписи то текстом, то aria-label.
    const nodes = () =>
      app
        .locator("flt-semantics")
        .evaluateAll((all) => all.map((e) => e.getAttribute("aria-label") ?? e.textContent).join("\n"));
    const onPhone = (pattern) => until("телефон", nodes, pattern);
    try {
      if (person) await hold(person);
      await run({ ...demo, tap, type, shoot, menu, hold, inPanel, firstRow, onPhone, button });
      const { missing, failures } = await demo.report();
      // Лише плитки карти беруться з іншого сайту: ні шрифтів, ні телеметрії, ні сервера.
      const outside = [...demo.outside].filter((host) => !host.endsWith("tile.openstreetmap.org"));
      assert.deepEqual({ missing, failures, outside }, { missing: [], failures: [], outside: [] });
    } catch (error) {
      await page.screenshot({ path: `.build/fail-${port}.png` }).catch(() => {});
      throw error;
    } finally {
      await demo.close();
    }
  });
