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
/**
 * A schedule's cadence in words: "daily at 9:30 AM", "weekly on Monday at 07:00", "hourly". A cron one, as an agent
 * may ask for, in words too when it reads as one (smoke round 2, B10): "weekdays at 7:00 AM", "every 15 minutes",
 * "monthly on the 1st at 09:00". Any other cron one as written.
 */
export const cadenceWords = (cadence, locale) => {
  const c = String(cadence ?? "").trim();
  const daily = /^daily (\d{1,2}:\d{2})$/.exec(c);
  if (daily) return `daily at ${clockWords(daily[1], locale)}`;
  const weekly = /^weekly (mon|tue|wed|thu|fri|sat|sun) (\d{1,2}:\d{2})$/.exec(c);
  if (weekly) return `weekly on ${DAYS[weekly[1]]} at ${clockWords(weekly[2], locale)}`;
  return cronWords(c, locale) ?? c;
};

const CRON_DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const CRON_NAMES = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
const and = (xs) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
const nth = (n) => `${n}${n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th"}`;
/** Days of the week from a cron field ("1-5", "1,3,5", "mon"), as numbers 0–6, or null for one that reads otherwise. */
const cronDays = (f) => {
  // 7 is Sunday too: kept as 7 here so "5-7" and "7-7" read right, and made 0 below.
  const one = (x) => (/^[0-7]$/.test(x) ? Number(x) : CRON_NAMES[x.toLowerCase()] ?? null);
  const days = [];
  for (const part of f.split(",")) {
    const [a, b] = part.split("-");
    const from = one(a);
    const to = b === undefined ? from : one(b);
    if (from === null || to === null || to < from) return null;
    for (let d = from; d <= to; d++) days.push(d % 7);
  }
  return [...new Set(days)];
};
/** A 5-field cron cadence in words, or null when it doesn't read as one of the usual kinds. */
const cronWords = (c, locale) => {
  const f = c.split(/\s+/);
  if (f.length !== 5) return null;
  const [mi, ho, dom, mon, dow] = f;
  if (mon !== "*") return null;
  const num = (x, max) => /^\d{1,2}$/.test(x) && Number(x) <= max;
  const every = /^\*\/(\d{1,2})$/;
  // A step reads "every N" only when it divides the hour or the day: */45 runs at :00 and :45, not every 45 minutes.
  const step = (x, whole) => { const n = every.test(x) ? Number(every.exec(x)[1]) : 0; return n > 0 && whole % n === 0 ? n : 0; };
  if (dom !== "*" || dow !== "*") {
    if (!num(mi, 59) || !ho.split(",").every((x) => num(x, 23))) return null;
  }
  if (dom === "*" && dow === "*") {
    if (mi === "*" && ho === "*") return "every minute";
    if (step(mi, 60) && ho === "*") return step(mi, 60) === 1 ? "every minute" : `every ${step(mi, 60)} minutes`;
    if (num(mi, 59) && ho === "*") return Number(mi) === 0 ? "hourly" : `every hour at ${Number(mi)} past`;
    if (mi === "0" && step(ho, 24)) return step(ho, 24) === 1 ? "hourly" : `every ${step(ho, 24)} hours`;
    if (!num(mi, 59) || !ho.split(",").every((x) => num(x, 23))) return null;
  }
  const at = `at ${and(ho.split(",").map((x) => clockWords(`${x}:${mi.padStart(2, "0")}`, locale)))}`;
  if (dom === "*" && dow === "*") return `daily ${at}`;
  if (dow === "*") return num(dom, 31) && Number(dom) > 0 ? `monthly on the ${nth(Number(dom))} ${at}` : null;
  if (dom !== "*") return null;
  const days = cronDays(dow);
  if (!days?.length) return null;
  const key = [...days].sort().join(",");
  if (key === "1,2,3,4,5") return `weekdays ${at}`;
  if (key === "0,6") return `weekends ${at}`;
  if (key === "0,1,2,3,4,5,6") return `daily ${at}`;
  if (days.length === 1) return `weekly on ${CRON_DAYS[days[0]]} ${at}`;
  return `on ${and(days.sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((d) => CRON_DAYS[d]))} ${at}`;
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
