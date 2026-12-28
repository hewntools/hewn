// SPDX-License-Identifier: AGPL-3.0-or-later
// Gift Ideas: a birthday a month doesn't have says so, and a price shows as typed, with no currency (ui/birthday.js).
import { test } from "node:test";
import assert from "node:assert/strict";

const { birthdayValue, dayFirst, dayMonth, priceText } = (await import(new URL("../seeds/gift-ideas/ui/birthday.js", import.meta.url).href)) as {
  birthdayValue: (m: string, d: string, y: string, locale?: string) => string;
  dayFirst: (locale?: string) => boolean;
  dayMonth: (m: number, d: number, locale?: string) => string;
  priceText: (n: number, locale?: string) => string;
};

test("a birthday reads as MM-DD or YYYY-MM-DD, and empty is no birthday", () => {
  assert.equal(birthdayValue("3", "14", ""), "03-14");
  assert.equal(birthdayValue("12", "1", "1990"), "1990-12-01");
  assert.equal(birthdayValue("", "", ""), "");
  assert.equal(birthdayValue("2", "29", ""), "02-29", "February 29 without a year is a birthday");
  assert.equal(birthdayValue("2", "29", "2024"), "2024-02-29");
});

test("a day the month doesn't have says so in the owner's date order, never a save that fails", () => {
  assert.throws(() => birthdayValue("4", "31", "", "en-US"), { message: "April 31 doesn't exist.", fields: ["month", "day"] });
  assert.throws(() => birthdayValue("4", "31", "", "sv-SE"), { message: "31 april doesn't exist." });
  assert.throws(() => birthdayValue("2", "29", "2025", "en-GB"), { message: "29 February doesn't exist in 2025.", fields: ["month", "day", "year"] });
  assert.throws(() => birthdayValue("2", "30", "", "en-US"), { message: "February 30 doesn't exist." });
  assert.throws(() => birthdayValue("4", "", ""), { message: "Pick both a month and a day for the birthday, or leave it empty.", fields: ["day"] });
  assert.throws(() => birthdayValue("4", "3", "90"), { message: "The year needs four digits.", fields: ["year"] });
  assert.equal(dayMonth(4, 31, "de-DE"), "31. April");
});

test("a price is a plain number, not the browser region's currency", () => {
  assert.equal(priceText(450, "en-US"), "450", "450 kr doesn't read as $450");
  assert.equal(priceText(1299.5, "en-US"), "1,299.5");
  assert.equal(priceText(450, "sv-SE"), "450");
});

test("the date boxes go in the order the locale writes a date (#843)", () => {
  assert.equal(dayFirst("en-GB"), true, "8 June");
  assert.equal(dayFirst("sv-SE"), true, "8 juni");
  assert.equal(dayFirst("en-US"), false, "June 8");
});
