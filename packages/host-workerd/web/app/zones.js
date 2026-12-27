// SPDX-License-Identifier: AGPL-3.0-or-later
// Time zones in words (no DOM here: the tests read it).
/** A time as the locale writes one: two-digit hours on a 24-hour clock ("07:05"), as they come on a 12-hour one ("7:05 AM"). */
export const clockStyle = (locale) => {
  const cycle = new Intl.DateTimeFormat(locale, { hour: "numeric" }).resolvedOptions().hourCycle;
  return { hour: cycle === "h23" || cycle === "h24" ? "2-digit" : "numeric", minute: "2-digit" };
};
const DAYS = { mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday", sun: "Sunday" };
/** "09:30" as this browser writes a time: "9:30 AM" in the US, "09:30" in Sweden. */
export const clockWords = (hhmm, locale) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm ?? "");
  if (!m) return hhmm ?? "";
  return new Date(2000, 0, 1, Number(m[1]), Number(m[2])).toLocaleTimeString(locale, clockStyle(locale));
};
/** A schedule's cadence in words: "daily at 9:30 AM", "weekly on Monday at 07:00", "hourly"; a cron one as written. */
export const cadenceWords = (cadence, locale) => {
  const c = String(cadence ?? "").trim();
  const daily = /^daily (\d{1,2}:\d{2})$/.exec(c);
  if (daily) return `daily at ${clockWords(daily[1], locale)}`;
  const weekly = /^weekly (mon|tue|wed|thu|fri|sat|sun) (\d{1,2}:\d{2})$/.exec(c);
  if (weekly) return `weekly on ${DAYS[weekly[1]]} at ${clockWords(weekly[2], locale)}`;
  return c;
};

/**
 * A time zone in words: its city and its name in the browser's language, "Stockholm (Central European Time)",
 * not its id "Europe/Stockholm". One without a city (UTC, Etc/GMT+5) is its name alone.
 */
export const zoneWords = (id, locale) => {
  if (!id) return "";
  const name = (style) => {
    try {
      return new Intl.DateTimeFormat(locale, { timeZone: id, timeZoneName: style }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value;
    } catch {
      return undefined;
    }
  };
  const city = id.includes("/") && !id.startsWith("Etc/") ? id.split("/").at(-1).replaceAll("_", " ") : "";
  const words = name("longGeneric") ?? name("long");
  if (!words) return city || id;
  return city ? `${city} (${words})` : words;
};
