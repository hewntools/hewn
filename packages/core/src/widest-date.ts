// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * The widest date, in place of each date a widget's data shows (#611). A widget is drawn with what its operation
 * returns on the day of the check; a date in it is as wide as that day's. Its check draws it again with every date in
 * that data as wide as dates get, so it is held to its fit on any day, and gives the same answer whichever day it runs.
 *
 * Dates in English words only: a weekday's name, and a month's name beside a day number, a year or a weekday, with
 * that day number. A date in digits or in another language stays as it is. Pure: what's stored is never touched.
 */

/** The widest date in English: the longest weekday in the longest month. */
export const WIDEST_DATE = "Wednesday 30 September";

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

/** The widest word in the case the original was written in: "WED" or "Wed". */
const inCase = (original: string, widest: string) => (original.length > 1 && original === original.toUpperCase() ? widest.toUpperCase() : widest);

// A word, or a number with its ordinal ending. What stands between two of them decides whether they're one date:
// only spaces, a comma or a full stop.
const TOKEN = /\p{L}+|\d+(?:st|nd|rd|th)?/gu;
const JOINS = /^[\s,.]*$/u;

/** One text with every date in English words at its widest; the same text when it holds none. */
export function widestDateText(text: string): string {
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
    if (t.kind === "weekday") widest = "Wednesday";
    // A short weekday is a date's ("Tue 1 Dec", "Tue, Dec 1") or a text of its own ("Tue"): "Sun" in a sentence isn't one.
    else if (t.kind === "shortWeekday" && (alone(i) || around.some((k) => isMonth(k) || k === "day"))) widest = "Wed";
    // A month is a date's beside a day number, a year or a weekday: "May" in a sentence isn't one.
    else if (t.kind === "month" && around.some((k) => k === "day" || k === "year" || isWeekday(k))) widest = "September";
    else if (t.kind === "shortMonth" && around.some((k) => k === "day" || k === "year" || isWeekday(k))) widest = "Sep";
    // The day of a month: 30, with its ordinal ending as it had one.
    else if (t.kind === "day" && around.some(isMonth)) widest = /\D$/.test(t.word) ? "30th" : "30";
    if (widest === undefined) return;
    out.push(text.slice(last, t.at), /\d/.test(widest) ? widest : inCase(t.word, widest));
    last = t.at + t.word.length;
  });
  return out.length ? out.join("") + text.slice(last) : text;
}

/**
 * A widget's data with every date at its widest: each text in it, at any depth, through widestDateText. Keys are left
 * as they are (a layout reads them). `changed` is false when it shows no date: its widget is drawn once then.
 */
export function widestDates(data: unknown): { data: unknown; changed: boolean } {
  let changed = false;
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") {
      const w = widestDateText(v);
      if (w !== v) changed = true;
      return w;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  const out = walk(data);
  return { data: changed ? out : data, changed };
}
