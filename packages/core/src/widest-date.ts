// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * The widest date, in place of each date a widget's data shows (#611). A widget is drawn with what its operation
 * returns on the day of the check; a date in it is as wide as that day's. Its check draws it again with every date in
 * that data as wide as dates get, so it is held to its fit on any day, and gives the same answer whichever day it runs.
 *
 * Dates in English words: a weekday's name, and a month's name beside a day number, a year or a weekday, or alone in
 * its text, with that day number; and a day of the month sent on its own, under a key that says so (`day`). A date in
 * digits or in another language stays as it is, except a date a `<time>` takes (ABI 2.9): a plain date ("2026-12-27")
 * is the widest day (WIDEST_ISO), an instant the widest day at the widest time. Pure: what's stored is never touched.
 */

/**
 * Each part of a date at its widest, in the form it's written: measured in the fit's font (Arial, and so Liberation
 * Sans and Arimo; regular and bold, 10 to 40 px, with the fit's 0.6 px between letters), where the order is the same
 * at every size. A part is swapped only for the widest of its own form: a three-letter weekday for "Wed", "Thurs" for
 * "Tues" or "Thurs", in capitals "MON" (wider than "WED" there). test/widest-date.test.ts measures them again.
 */
export const WIDEST = {
  weekday: { title: "Wednesday", upper: "WEDNESDAY" },
  /** Three letters: Mon … Sun. */
  shortWeekday: { title: "Wed", upper: "MON" },
  /** Longer short forms: Tues, Thur, Thurs. */
  longShortWeekday: { title: "Thurs", upper: "THURS" },
  month: { title: "September", upper: "SEPTEMBER" },
  /** Three letters: Jan … Dec, May included. */
  shortMonth: { title: "May", upper: "MAR" },
  /** Sept. */
  longShortMonth: { title: "Sept", upper: "SEPT" },
  /** A day as digits (the digits are as wide as each other, but "11" is kerned narrower). */
  day: "10",
  /** A day with its ordinal ending. */
  ordinal: "22nd",
} as const;
/** The widest date, as the log and the docs name it. */
export const WIDEST_DATE = "Wednesday 22nd September";
/**
 * The same day as a `<time>` takes it (a Wednesday in September, the 22nd), and as an instant at 22:58 UTC: two-digit
 * hours and minutes, and "10:58 PM" on a 12-hour clock.
 */
export const WIDEST_ISO = { date: "2027-09-22", instant: "2027-09-22T22:58:00Z" } as const;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const SHORT_WEEKDAYS = ["mon", "tue", "tues", "wed", "thu", "thur", "thurs", "fri", "sat", "sun"];
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const SHORT_MONTHS = ["jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec"];

type Kind = "weekday" | "shortWeekday" | "month" | "shortMonth" | "day" | "year" | "of" | "other";

// English writes a weekday's and a month's name with a capital: "mon" or "may" in lower case is a key or a word.
const kindOf = (word: string): Kind => {
  const w = word.toLowerCase();
  const named = /^\p{Lu}/u.test(word);
  if (!named && /^\p{L}/u.test(word)) return w === "of" ? "of" : "other";
  if (WEEKDAYS.includes(w)) return "weekday";
  if (SHORT_WEEKDAYS.includes(w)) return "shortWeekday";
  if (MONTHS.includes(w)) return "month";
  if (SHORT_MONTHS.includes(w)) return "shortMonth";
  if (w === "of") return "of";
  const n = /^(\d{1,2})(st|nd|rd|th)?$/.exec(w);
  if (n && +n[1] >= 1 && +n[1] <= 31) return "day";
  if (/^\d{4}$/.test(w)) return "year";
  return "other";
};

/** The widest of a form in the case the original was written in: "MON" for "TUE", "Wed" for "Tue". */
const inCase = (original: string, widest: { title: string; upper: string }) => (original.length > 1 && original === original.toUpperCase() ? widest.upper : widest.title);
/** A day of the month at its widest: with an ordinal ending as it had one, in its case. */
const widestDay = (original: string) => {
  const end = /\D+$/.exec(original)?.[0];
  return end ? (end === end.toUpperCase() ? WIDEST.ordinal.toUpperCase() : WIDEST.ordinal) : WIDEST.day;
};
/**
 * "May" is a month's name and its short form at once. How the rest of the data writes months says which (`short`
 * from "Dec", `full` from "December"); with nothing else to go by, it counts as a full name, the wider.
 */
export type MonthStyle = "full" | "short";

// A word, or a number with its ordinal ending. What stands between two of them decides whether they're one date:
// only spaces, a comma or a full stop.
const TOKEN = /\p{L}+|\d+(?:st|nd|rd|th)?/giu;
const JOINS = /^[\s,.]*$/u;

/** One text with every date in English words at its widest; the same text when it holds none. */
export function widestDateText(text: string, months: MonthStyle = "full"): string {
  const tokens = [...text.matchAll(TOKEN)].map((m) => ({ word: m[0], at: m.index!, kind: kindOf(m[0]) }));
  if (!tokens.some((t) => t.kind !== "other" && t.kind !== "of" && t.kind !== "day" && t.kind !== "year")) return text;
  // A token's neighbours in a date: the one before and the one after it, past an "of" ("30th of September"), when only
  // spaces, a comma or a full stop stand between.
  const joined = (a: number, b: number) => JOINS.test(text.slice(tokens[a].at + tokens[a].word.length, tokens[b].at));
  const neighbour = (i: number, step: 1 | -1): Kind | undefined => {
    let j = i + step;
    if (tokens[j]?.kind === "of" && joined(Math.min(i, j), Math.max(i, j))) j += step;
    if (!tokens[j]) return undefined;
    for (let k = Math.min(i, j); k < Math.max(i, j); k++) if (!joined(k, k + 1)) return undefined;
    return tokens[j].kind;
  };
  const near = (i: number) => [neighbour(i, -1), neighbour(i, 1)];
  const isMonth = (k?: Kind) => k === "month" || k === "shortMonth";
  const isWeekday = (k?: Kind) => k === "weekday" || k === "shortWeekday";
  const alone = (i: number) => text.trim().replace(/\.$/, "") === tokens[i].word;
  const out: string[] = [];
  let last = 0;
  tokens.forEach((t, i) => {
    const around = near(i);
    let widest: string | undefined;
    const short = (word: string) => word.length === 3;
    if (t.kind === "weekday") widest = inCase(t.word, WIDEST.weekday);
    // A short weekday is a date's ("Tue 1 Dec", "Tue, Dec 1") or a text of its own ("Tue"): "Sun" in a sentence isn't one.
    else if (t.kind === "shortWeekday" && (alone(i) || around.some((k) => isMonth(k) || k === "day"))) widest = inCase(t.word, short(t.word) ? WIDEST.shortWeekday : WIDEST.longShortWeekday);
    // A month is a date's beside a day number, a year or a weekday, or alone in its text (a calendar's month): "May" in
    // a sentence isn't one.
    else if ((t.kind === "month" || t.kind === "shortMonth") && (alone(i) || around.some((k) => k === "day" || k === "year" || isWeekday(k)))) {
      const full = t.kind === "month" && !(t.word.toLowerCase() === "may" && months === "short");
      widest = inCase(t.word, full ? WIDEST.month : short(t.word) ? WIDEST.shortMonth : WIDEST.longShortMonth);
    }
    // The day of a month, with its ordinal ending as it had one.
    else if (t.kind === "day" && around.some(isMonth)) widest = widestDay(t.word);
    if (widest === undefined) return;
    out.push(text.slice(last, t.at), widest);
    last = t.at + t.word.length;
  });
  return out.length ? out.join("") + text.slice(last) : text;
}

/** A key that holds a day of the month on its own (a calendar tile's 1 to 31): `day`, `dayOfMonth`, `dom`, `mday`. */
const DAY_KEY = /^(day|day_?of_?month|dom|mday)$/i;
/** A day of the month on its own: 1 to 31, as a number or as digits with or without an ordinal ending. */
const dayAlone = (v: unknown) =>
  typeof v === "number" ? Number.isInteger(v) && v >= 1 && v <= 31 : typeof v === "string" && /^(\d{1,2})(st|nd|rd|th)?$/i.test(v.trim()) && +v.trim().replace(/\D+$/, "") >= 1 && +v.trim().replace(/\D+$/, "") <= 31;

/** How a widget's data writes months, for "May": `full` once any other month is written in full, else `short` once one is written short. */
function monthStyle(data: unknown): MonthStyle {
  let short = false;
  let full = false;
  const walk = (v: unknown) => {
    if (typeof v === "string")
      for (const [word] of v.matchAll(TOKEN)) {
        if (!/^\p{Lu}/u.test(word)) continue;
        const w = word.toLowerCase();
        if (w !== "may" && MONTHS.includes(w)) full = true;
        else if (SHORT_MONTHS.includes(w)) short = true;
      }
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(data);
  return full || !short ? "full" : "short";
}

/**
 * A widget's data with every date at its widest: each text in it, at any depth, through widestDateText, and a day of
 * the month on its own under a day key (a number stays a number). Keys are left as they are (a layout reads them).
 * `changed` is false when it shows no date: its widget is drawn once then.
 */
export function widestDates(data: unknown): { data: unknown; changed: boolean } {
  let changed = false;
  const months = monthStyle(data);
  const walk = (v: unknown, key?: string): unknown => {
    if (key !== undefined && DAY_KEY.test(key) && dayAlone(v)) {
      const w = typeof v === "number" ? Number(WIDEST.day) : widestDay(v as string);
      if (w !== v) changed = true;
      return w;
    }
    if (typeof v === "string") {
      const w = ISO_DATE.test(v) ? WIDEST_ISO.date : ISO_INSTANT.test(v) ? WIDEST_ISO.instant : widestDateText(v, months);
      if (w !== v) changed = true;
      return w;
    }
    if (Array.isArray(v)) return v.map((x) => walk(x));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k)]));
    return v;
  };
  const out = walk(data);
  return { data: changed ? out : data, changed };
}
