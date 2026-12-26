// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * A time as the person at this terminal reads it: their locale and their zone, a short date and the time
 * ("Dec 22, 2026, 9:13 AM" in the US, "22 Dec 2026, 15:13" in Sweden). Times are kept in UTC; this is
 * only how one is shown. `locale` and `timeZone` are for tests.
 */
export function localTime(at: string | number | Date, locale?: string, timeZone?: string): string {
  const d = at instanceof Date ? at : new Date(at);
  if (Number.isNaN(d.getTime())) return String(at);
  return d.toLocaleString(locale, { dateStyle: "medium", timeStyle: "short", ...(timeZone ? { timeZone } : {}) });
}
