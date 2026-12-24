// Решта дій працівника й власниці: передачі, техніка, борги, зміни, вхід.
import { describe } from "node:test";
import { scenario } from "./scenario.mjs";

const SERHII = "Сергій Бондаренко — працівник";
const OLENA = "Олена Ковальчук — власниця компанії";

describe("телефон: решта дій", { concurrency: 4 }, () => {
  scenario("техніка: скасувати передачу, повернути з фото з усіх боків", 5501, async (d) => {
    await d.go("/vehicle-transfers");
    await d.menu(/^Техніка/);
    await d.tap(/^Передачі/, "tab");
    await d.tap(/^Скасувати запит/);
    await d.inPanel(/AA\s?1247[\s\S]*Скасовано/);
    await d.go("/vehicle-assignments");
    await d.tap(/^Мій транспорт/, "tab");
    await d.tap(/^Повернути/);
    await d.tap(/^Головний склад/);
    for (const side of ["Спереду", "Ззаду", "Зліва", "Справа", "Панель з пробігом"])
      await d.shoot("Вантажівка", new RegExp(`^${side}`));
    await d.type(/Пробіг/, "214600");
    await d.tap(/^Підтвердити/);
    await d.onPhone(/Взяти транспорт/);
    await d.inPanel(/AA\s?1247[\s\S]{0,200}Повернуто/);
  });

  scenario("техніка: взяти й передати колезі", 5502, async (d) => {
    await d.go("/vehicle-assignments");
    await d.menu(/^Техніка/);
    await d.tap(/^Взяти транспорт/);
    await d.type(/Номерний знак/, "4409");
    await d.tap(/Ford/);
    await d.tap(/^Взяти/);
    for (const side of ["Спереду", "Ззаду", "Зліва", "Справа", "Панель з пробігом"])
      await d.shoot("Бус", new RegExp(`^${side}`));
    await d.type(/Пробіг/, "118800");
    await d.tap(/^Підтвердити/);
    await d.inPanel(/AA\s?4409[\s\S]{0,200}Андрій Мельник/);
  });

  scenario("пошкодження техніки з телефона — у «Пошкодженнях»", 5503, async (d) => {
    await d.go("/damage-reports");
    await d.menu(/^Техніка/);
    await d.tap(/^Повідомити про пошкодження/);
    await d.shoot("Вантажівка");
    await d.type(/Що саме/, "Розбита фара");
    await d.tap(/^Надіслати репорт/);
    await d.inPanel(/Розбита фара/);
  });

  scenario("відхилити передачу інструмента", 5504, async (d) => {
    await d.go("/tool-transfers");
    await d.menu(/^Мої інструменти/);
    await d.tap(/^Передачі/, "tab");
    await d.tap(/^Відхилити/);
    await d.page.waitForTimeout(500);
    if (await d.button(/^Відхилити/).count())
      await d.app
        .getByRole("button", { name: /^Відхилити/ })
        .last()
        .click();
    await d.inPanel(/BLA-1014[\s\S]{0,200}Відхилено/);
  });

  scenario("правка зміни з причиною — в історії правок", 5505, async (d) => {
    await d.menu(/^Робота/);
    await d.tap(/21\.12\.2026|\d\d\.\d\d\.\d{4} · ЖК/);
    await d.type("Причина", "Уточнення часу");
    await d.tap(/^Зберегти/);
    await d.onPhone(/змін/);
  });

  scenario("вийти, увійти іншою людиною, задати PIN", 5506, async (d) => {
    await d.menu(/Андрій/);
    await d.tap(/^Вийти/);
    await d.type(/Пошта/, "mariia");
    await d.type(/^Пароль/, "demo");
    await d.tap(/^Увійти/);
    for (let i = 0; i < 8; i++) await d.tap(/^5$/);
    await d.tap(/^Ні$/);
    await d.onPhone(/Марія Шевчук/);
  });

  scenario(
    "квитанція за борг — власниця бачить її в «Боргах»",
    5507,
    async (d) => {
      await d.go("/tool-valuations");
      await d.menu(/^Історія/);
      await d.tap(/^Борги/, "tab");
      await d.tap(/BLA-1007/);
      await d.shoot("Чек");
      await d.type(/Опис|Коментар|Примітка/, "Оплачено на картку");
      await d.tap(/^Відправити/);
      await d.onPhone(/розгляд/i);
      await d.go("/");
      await d.inPanel(/Потребує уваги[\s\S]*Заявка про відшкодування: 1/);
    },
    SERHII,
  );

  scenario(
    "власниця: підписка й пошук на карті",
    5508,
    async (d) => {
      await d.menu(/Олена/);
      await d.tap(/^Підписка/);
      await d.onPhone(/Квартал/);
      await d.page.locator("#app").evaluate((frame) => frame.contentWindow.history.back());
      await d.page.waitForTimeout(700);
      await d.menu(/^Карта/);
      await d.type(/Локація або адреса/, "Складська");
      await d.tap(/^Шукати за адресою/);
      await d.onPhone(/Складська/);
    },
    OLENA,
  );
});
