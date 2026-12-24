// Форми панелі зі справжнім заповненням і кнопки шапки.
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { describe, test } from "node:test";
import { open } from "./helpers.mjs";

const form = (name, port, run) =>
  test(name, async () => {
    const demo = await open({ port });
    const { page, panel } = demo;
    const main = panel.locator("main");
    const wait = (ms = 500) => page.waitForTimeout(ms);
    const pick = async (label, text) => {
      const field = main.getByRole("combobox", { name: label }).first();
      await field.click();
      await field.fill(text).catch(() => {});
      await panel
        .getByRole("option", { name: new RegExp(text, "i") })
        .first()
        .click();
      await wait(250);
    };
    const save = async () => {
      await main
        .getByRole("button", { name: /^(Зберегти|Створити|Видати|Додати)$/ })
        .last()
        .click();
      await wait(1200);
    };
    const seen = async (path, pattern) => {
      await demo.go(path);
      let text = "";
      // Скільки малюється список, залежить від комп'ютера: чекаємо на текст, а не сталий час.
      for (let i = 0; i < 40 && !pattern.test(text); i++) {
        await wait(250);
        text = await main.first().innerText();
      }
      assert.match(text, pattern);
    };
    try {
      await run({ ...demo, main, wait, pick, save, seen });
      const { missing, failures } = await demo.report();
      assert.deepEqual({ missing, failures, problems: demo.problems }, { missing: [], failures: [], problems: [] });
    } catch (error) {
      await page.screenshot({ path: `.build/fail-${port}.png` }).catch(() => {});
      throw error;
    } finally {
      await demo.close();
    }
  });

describe("панель: форми", { concurrency: 4 }, () => {
  form("інструмент і його видача", 5601, async (d) => {
    await d.go("/tools/create");
    await d.wait(900);
    await d.main.getByLabel("Серійний номер").fill("NEW-777");
    await d.pick(/^Тип/, "дриль");
    await d.main.getByLabel(/Ціна/).fill("5000");
    await d.save();
    await d.seen("/tools", /NEW-777/);
  });

  form("працівник: логін і тимчасовий пароль", 5602, async (d) => {
    await d.go("/users/create");
    await d.wait(900);
    await d.main.getByLabel(/ПІБ/).fill("Тарас Новенький");
    await d.main.getByLabel(/логін/).fill("taras");
    await d.main.locator("div[role=combobox]").first().click();
    await d.panel.getByRole("option").last().click();
    await d.save();
    await d.seen("/users", /Тарас Новенький/);
  });

  form("техніка", 5603, async (d) => {
    await d.go("/vehicles/create");
    await d.wait(900);
    await d.pick(/^Категорія/, "бус");
    await d.wait(700);
    await d.main.locator("div[role=combobox]").first().click();
    await d.panel.getByRole("option", { name: /В роботі/i }).click();
    await d.main.getByRole("tab", { name: "Ідентифікація" }).click();
    await d.main.locator("input[name=plateNumber]").fill("AA 0001 XX");
    await d.save();
    await d.seen("/vehicles", /AA\s?0001\s?XX/);
  });

  form("нова оренда", 5604, async (d) => {
    await d.go("/rentals");
    await d.wait(900);
    await d.main.getByRole("button", { name: /Нова оренда/ }).click();
    const dialog = d.panel.getByRole("dialog");
    await dialog.getByLabel("Новий клієнт").fill("ТОВ «Тест»");
    await dialog.getByLabel("Додати інструмент").click();
    await dialog.getByLabel("Додати інструмент").fill("MAK-1140");
    await d.panel.getByRole("option").first().click();
    await d.wait();
    for (const price of await dialog.locator("input[type=number]").all())
      if (!(await price.inputValue())) await price.fill("100");
    await dialog.getByLabel("Повернути до").fill("2030-01-01T10:00");
    await dialog.getByRole("button", { name: "Оформити" }).click();
    await d.wait(1200);
    assert.match(await d.main.first().innerText(), /ТОВ «Тест»[\s\S]*MAK-1140/);
  });

  form("рішення щодо пошкодження", 5605, async (d) => {
    await d.go("/tool-valuations");
    await d.wait(1200);
    assert.match(await d.main.first().innerText(), /BLA-1007/);
    await d.go("/damage-reports");
    await d.wait(900);
    await d.main.getByRole("button", { name: "Відкрити" }).first().click();
    await d.wait(1200);
    assert.match(await d.panel.locator("body").innerText(), /Сергій Бондаренко/);
  });

  form("імпорт: шаблон, файл, перевірка, запис", 5606, async (d) => {
    await d.go("/import");
    await d.wait(1200);
    const download = d.page.waitForEvent("download");
    await d.main.getByRole("button", { name: /Завантажити шаблон/ }).click();
    const path = await (await download).path();
    // Дані починаються з третього рядка: другий — приклад.
    const book = new ExcelJS.Workbook();
    await book.xlsx.readFile(path);
    const sheet = book.worksheets[0];
    const titles = sheet.getRow(1).values.map((title) => String(title ?? "").replace(/\s*\*$/, ""));
    const values = {
      Статус: "доступний",
      Тип: "дриль",
      Бренд: "bosch",
      "Серійний номер": "XLS-1",
      Ціна: 4200,
    };
    for (const [title, value] of Object.entries(values)) {
      const column = titles.findIndex((known) => known?.startsWith(title));
      if (column > 0) sheet.getRow(3).getCell(column).value = value;
    }
    await d.main.locator("input[type=file]").setInputFiles({
      name: "tools.xlsx",
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      buffer: Buffer.from(await book.xlsx.writeBuffer()),
    });
    await d.wait(2500);
    await d.main.getByRole("button", { name: /^Імпортувати/ }).click();
    await d.wait(2000);
    await d.seen("/tools", /XLS-1/);
  });

  form("шапка: мова перезавантажує панель, а дані лишаються; тема, дзвіночок, оновити", 5607, async (d) => {
    await d.go("/brands/create");
    await d.wait(900);
    await d.main.locator("input").first().fill("Лишуся");
    await d.save();
    const header = d.panel.locator("header");
    await header.getByRole("button", { name: /Сповіщення/ }).click();
    await d.wait();
    await d.page.keyboard.press("Escape");
    await header.getByRole("button", { name: "Оформлення" }).click();
    await d.wait();
    await d.page.keyboard.press("Escape");
    await header.getByRole("button", { name: "Оновити" }).click();
    await d.wait();
    await header.getByRole("button", { name: /Українська/ }).click();
    await d.panel.getByRole("menuitem", { name: "English" }).click();
    await d.panel.getByText("Brands").or(d.panel.getByText("Overview")).first().waitFor({ timeout: 20_000 });
    await d.seen("/brands", /лишуся/i);
  });
});
