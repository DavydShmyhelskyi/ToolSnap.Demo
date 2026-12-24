// Наскрізні сценарії: справжній застосунок і справжня панель поруч, стан спільний.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { open } from "./helpers.mjs";

const scenario = (name, port, run, person) =>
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
      assert.deepEqual({ missing, failures }, { missing: [], failures: [] });
    } catch (error) {
      await page.screenshot({ path: `.build/fail-${port}.png` }).catch(() => {});
      throw error;
    } finally {
      await demo.close();
    }
  });

describe("телефон і панель", { concurrency: 4 }, () => {
  scenario(
    "взяти інструмент за фото — видно в «Видачах»; повернути з тріщиною — у «Перевірках фото» і «Пошкодженнях»",
    5401,
    async (d) => {
      await d.go("/tool-assignments");
      await d.tap(/Взяти інструмент/);
      await d.shoot("Дриль");
      await d.tap(/^Розпізнати/);
      // Поле вибору злите з карткою в один вузол доступності, тож натискаємо по місцю поля.
      const card = await d.app.getByRole("progressbar").first().boundingBox();
      await d.page.mouse.click(card.x + card.width / 2, card.y + 102);
      await d.page.waitForTimeout(700);
      await d.tap(/BLA-10/);
      await d.tap(/^Підтвердити/);
      await d.firstRow(/BLA-10[\s\S]*Андрій Мельник/);

      await d.go("/photo-checks");
      await d.menu(/^Головна/);
      await d.tap(/Повернути інструмент/);
      await d.shoot("Дриль із тріщиною");
      await d.tap(/^Розпізнати/);
      await d.tap(/^Підтвердити/);
      await d.inPanel(/BLA-10[\s\S]*Андрій Мельник/);
    },
  );

  scenario("зміна з перервою: панель бачить її в «Робочому часі»", 5402, async (d) => {
    await d.go("/work-time");
    await d.menu(/^Робота/);
    await d.tap(/Почати зміну/);
    await d.inPanel(/Андрій Мельник/);
    await d.tap(/Почати перерву/);
    await d.tap(/Закінчити перерву/);
    await d.tap(/^Закінчити зміну/);
    await d.app
      .getByRole("button", { name: /^Закінчити зміну/ })
      .last()
      .click();
    await d.button(/Почати зміну/).waitFor({ timeout: 10_000 });
  });

  scenario("заправка з чеком: підтвердити в панелі", 5403, async (d) => {
    await d.go("/fuel-logs");
    await d.menu(/^Техніка/);
    await d.tap(/^Заправка/);
    await d.type("Літри", "40");
    await d.type(/Сума/, "2345");
    await d.shoot("Чек");
    await d.tap(/Зберегти заправку/);
    await d.inPanel(/2\s?345/);
  });

  scenario("прийняти передачу інструмента", 5404, async (d) => {
    await d.go("/tool-transfers");
    await d.menu(/^Мої інструменти/);
    await d.tap(/^Передачі/, "tab");
    await d.tap(/^Прийняти/);
    await d.shoot("Дриль", /^Фото інструмента/);
    await d.tap(/^Підтвердити/);
    await d.inPanel(/Прийнято/);
  });

  scenario("QR-наліпка: взяти без розпізнавання", 5405, async (d) => {
    await d.go("/tool-assignments");
    await d.tap(/Сканувати QR/);
    await d.tap(/MAK-1140/);
    await d.shoot("Дискова пила");
    await d.tap(/^Далі/);
    await d.tap(/^Підтвердити/);
    await d.firstRow(/MAK-1140[\s\S]*Андрій Мельник/);
  });

  scenario("дія в панелі доходить до телефона сповіщенням", 5406, async (d) => {
    await d.go("/work-reports");
    await d.panel.getByRole("button", { name: "Прийнято" }).first().click();
    await d.page.locator("#toast").getByText("Фотозвіт прийнято").waitFor({ timeout: 10_000 });
    await d.page.locator("#toast").click();
    await d.onPhone(/Прийнято/);
  });

  scenario(
    "власниця приймає інструмент з оренди телефоном",
    5407,
    async (d) => {
      await d.go("/rentals");
      await d.menu(/^Оренда/);
      await d.tap(/^Прийняти/);
      await d.shoot("Перфоратор", /^Зробити фото/);
      await d.app
        .getByRole("button", { name: /^Прийняти/ })
        .last()
        .click();
      await d.inPanel(/MAK-1070[\s\S]*Повернуто/);
    },
    "Олена Ковальчук — власниця компанії",
  );

  scenario(
    "вийти з панелі й увійти кодом із телефона",
    5408,
    async (d) => {
      await d.panel.locator("header button").last().click();
      await d.panel.getByRole("menuitem", { name: /Вийти/ }).click();
      await d.panel.getByRole("button", { name: "Увійти через застосунок" }).click();
      await d.page.waitForTimeout(1000);
      const [code] = (await d.panel.locator("body").innerText()).replace(/(\d{3})\s(\d{3})/, "$1$2").match(/\d{6}/);
      await d.menu(/Олена/);
      await d.tap(/^Вхід у панель/);
      await d.page.waitForTimeout(500);
      await d.app.locator("input").first().click();
      await d.page.keyboard.type(code);
      await d.page.waitForTimeout(500);
      await d.app
        .getByRole("button", { name: /Знайти запит/ })
        .first()
        .click();
      await d.tap(/^Підтвердити вхід/);
      await d.panel.getByText("Потребує уваги").first().waitFor({ timeout: 15_000 });
    },
    "Олена Ковальчук — власниця компанії",
  );

  scenario("фотозвіт із телефона — у «Фотозвітах» панелі", 5409, async (d) => {
    await d.go("/work-reports");
    await d.menu(/^Робота/);
    await d.tap(/^Фотозвіти/, "tab");
    await d.tap(/^Новий звіт/);
    await d.shoot("Електрощит");
    await d.type("Що зроблено", "Щит готовий");
    await d.tap(/^Надіслати звіт/);
    await d.inPanel(/Щит готовий/);
  });

  scenario("знайти техніку за номером", 5410, async (d) => {
    await d.go("/vehicle-assignments");
    await d.menu(/^Техніка/);
    await d.tap(/^Взяти транспорт/);
    await d.type(/Номерний знак/, "4409");
    await d.onPhone(/AA\s?4409/);
  });
});
