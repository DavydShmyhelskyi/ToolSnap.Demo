import assert from "node:assert/strict";
import { test } from "node:test";
import { open } from "./helpers.mjs";

test("оболонка: позначка, документація, «Почати спочатку», чуже сховище не зачеплено", async () => {
  const demo = await open({ port: 5390 });
  const { page, panel } = demo;
  try {
    assert.equal(await page.locator("#badge").innerText(), "Демонстрація, дані вигадані");
    await page.locator(".docs summary").click();
    const links = await page.locator(".docs a").evaluateAll((all) => all.map((a) => a.href));
    for (const link of links) assert.equal((await fetch(link)).status, 200, link);

    await page.evaluate(() => localStorage.setItem("someone-else", "1"));
    await demo.go("/brands/create");
    await panel.locator("main input").first().fill("Тестовий бренд");
    await panel
      .getByRole("button", { name: /Зберегти/ })
      .first()
      .click();
    await page.waitForTimeout(1000);
    const names = async () => {
      await demo.go("/brands");
      await page.waitForTimeout(1200);
      return panel.locator("main").innerText();
    };
    assert.match(await names(), /тестовий бренд/i);

    await page.locator("#restart").click();
    await panel.getByText("Потребує уваги").first().waitFor({ timeout: 45_000 });
    assert.doesNotMatch(await names(), /тестовий бренд/i);
    const stored = await page.evaluate(() => Object.keys(localStorage));
    assert.deepEqual(stored, ["someone-else"]);
  } finally {
    await demo.close();
  }
});

test("закритий телефон не малює й не синхронізується, а відкритий наздоганяє", async () => {
  const demo = await open({ port: 5389 });
  const { page, app } = demo;
  try {
    assert.equal(
      await page.locator("#app").getAttribute("src"),
      null,
      "застосунок не вантажиться до натискання кнопки",
    );
    await demo.openPhone();
    await app
      .getByRole("button", { name: /Відкрити меню/ })
      .first()
      .waitFor();
    await page.evaluate(() => {
      const { handle } = window.toolsnapShell;
      window.requests = [];
      window.toolsnapShell.handle = (request) => (
        window.requests.push(`${request.client} ${request.path}`),
        handle(request)
      );
      const inside = document.getElementById("app").contentWindow;
      window.frames_ = 0;
      const step = () => (window.frames_++, inside.requestAnimationFrame(step));
      step();
    });
    await page.locator("#phone-toggle").click();
    await page.waitForTimeout(300);
    const drawn = await page.evaluate(() => window.frames_);
    await demo.go("/work-reports");
    await demo.panel.getByRole("button", { name: "Прийнято" }).first().click();
    await page.waitForTimeout(1500);
    assert.equal(await page.evaluate(() => window.frames_), drawn, "закритий телефон малює");
    const asked = () => page.evaluate(() => window.requests.filter((r) => r.startsWith("app")));
    assert.deepEqual(await asked(), []);

    await page.locator("#phone-toggle").click();
    await page.locator("#toast").getByText("Фотозвіт прийнято").waitFor({ timeout: 10_000 });
    await page.waitForFunction(() => window.requests.some((r) => r.startsWith("app") && r.includes("sync")));
    assert.ok((await page.evaluate(() => window.frames_)) > drawn);
  } finally {
    await demo.close();
  }
});
