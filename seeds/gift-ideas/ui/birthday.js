// SPDX-License-Identifier: Apache-2.0
// A birthday as typed in a person's sheet, and a gift's price as its row shows it. `locale` is for tests: the page
// leaves it out and gets the browser's.

/** A month and a day as the owner's language writes them ("April 31", "31 april"), even a day the month doesn't have. */
export function dayMonth(m, d, locale) {
  const parts = new Intl.DateTimeFormat(locale, { month: "long", day: "numeric", timeZone: "UTC" }).formatToParts(new Date(Date.UTC(2000, m - 1, 1)));
  const s = parts.map((p) => (p.type === "day" ? String(d) : p.value)).join("");
  return s.charAt(0).toUpperCase() + s.slice(1); // it starts a sentence
}

/**
 * A birthday from its three boxes: "" when all are empty, "MM-DD" or "YYYY-MM-DD". Throws with what to fix when it's
 * half filled in, or names a day the month doesn't have (April 31, or February 29 in a year that isn't a leap year):
 * saving that again wouldn't help.
 */
export function birthdayValue(month, day, year, locale) {
  const m = String(month ?? "").trim();
  const d = String(day ?? "").trim();
  const y = String(year ?? "").trim();
  if (!m && !d && !y) return "";
  if (!m || !d) throw new Error("Pick both a month and a day for the birthday, or leave it empty.");
  if (y && !/^\d{4}$/.test(y)) throw new Error("The year needs four digits.");
  const days = new Date(Date.UTC(y ? Number(y) : 2000, Number(m), 0)).getUTCDate();
  if (!Number.isInteger(Number(d)) || Number(d) < 1 || Number(d) > days) {
    const named = dayMonth(Number(m), Number(d), locale);
    throw new Error(y && Number(m) === 2 && Number(d) === 29 ? `${named} doesn't exist in ${y}.` : `${named} doesn't exist.`);
  }
  const p = (n) => String(n).padStart(2, "0");
  const md = `${p(Number(m))}-${p(Number(d))}`;
  return y ? `${y}-${md}` : md;
}

/**
 * A price as a plain number: prices are kept without a currency, and the browser's region is no guide to the one the
 * owner meant (450 kr isn't $450).
 */
export function priceText(n, locale) {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(n);
}
