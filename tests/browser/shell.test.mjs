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
