// SPDX-License-Identifier: AGPL-3.0-or-later
// The owner's time zone and language (ABI 2.9: ctx.timeZone, ctx.locale), checked where they come in, and a widget's
// `<time>` written out in them.
import { DATE_FORMATS, type DateFormat } from "@hewntools/spec/widgets.ts";

/** Where the owner is: an IANA time zone and a BCP 47 language tag. */
export interface Local {
  timeZone: string;
  locale: string;
}

/** What a call gets when nothing better is known: a test's, a host's with no settings and no system zone. */
export const DEFAULT_LOCAL: Local = { timeZone: "UTC", locale: "en-US" };

/** The zone, if Intl knows it (its canonical name: "europe/stockholm" is "Europe/Stockholm"); else undefined. */
export function zoneOf(zone: unknown): string | undefined {
  if (typeof zone !== "string" || !zone || zone.length > 64) return undefined;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: zone }).resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

/** The language tag in its canonical form ("en-gb" is "en-GB"), if it is one; else undefined. */
export function localeOf(tag: unknown): string | undefined {
  if (typeof tag !== "string" || !tag || tag.length > 64) return undefined;
  try {
    return Intl.getCanonicalLocales(tag)[0];
  } catch {
    return undefined;
  }
}

/** A system's locale ("sv_SE.UTF-8", "en_US") as a language tag ("sv-SE"); none for "C", "POSIX" or nothing. */
export function localeOfPosix(lang: string | undefined): string | undefined {
  const m = /^([a-z]{2,3})(?:_([A-Z]{2}))?(?:[.@]|$)/.exec(lang ?? "");
  return m ? localeOf(m[2] ? `${m[1]}-${m[2]}` : m[1]) : undefined;
}

/** Each value checked, a bad or missing one replaced by the fallback's (never a throw inside an operation). */
export function localOf(given: Partial<Record<keyof Local, unknown>> | undefined, fallback: Local = DEFAULT_LOCAL): Local {
  return { timeZone: zoneOf(given?.timeZone) ?? fallback.timeZone, locale: localeOf(given?.locale) ?? fallback.locale };
}

/** A plain date ("2026-12-27"): a calendar day, the same in every zone. */
const PLAIN_DATE = /^\d{4}-\d{2}-\d{2}$/;
/** An instant: a date, a time and a zone ("2026-12-27T17:00:00Z", "…+01:00"), seconds and their fraction optional. */
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

/** Whether a `<time>`'s `datetime` is one Hewn writes out: a plain date or an instant. */
export const isDateValue = (v: string): boolean => (PLAIN_DATE.test(v) || INSTANT.test(v)) && !Number.isNaN(Date.parse(PLAIN_DATE.test(v) ? `${v}T00:00:00Z` : v));

export const isDateFormat = (f: string): f is DateFormat => Object.hasOwn(DATE_FORMATS, f);

/**
 * A `<time>`'s value in words, in `locale`: a plain date as that day, an instant in `timeZone`. The hour is 2-digit on
 * a 24-hour clock ("07:05", as a clock reads), else as the language writes it ("7:05 PM"). Empty for a value that isn't
 * a date or a format that isn't one of DATE_FORMATS.
 */
export function dateWords(value: string, format: string, { timeZone, locale }: Local): string {
  if (!isDateValue(value) || !isDateFormat(format)) return "";
  const plain = PLAIN_DATE.test(value);
  const options: Intl.DateTimeFormatOptions = { ...DATE_FORMATS[format], timeZone: plain ? "UTC" : timeZone };
  if (options.hour && /^h2[34]$/.test(new Intl.DateTimeFormat(locale, { hour: "numeric" }).resolvedOptions().hourCycle ?? "")) options.hour = "2-digit";
  return new Intl.DateTimeFormat(locale, options).format(new Date(plain ? `${value}T00:00:00Z` : value));
}

/**
 * A filled layout's `<time datetime="…" data-format="…">`s with the words for their values, in place of what each held.
 * The values are escaped as any filled value is; a date's characters need no escaping, so one that had any isn't a date.
 * A value that isn't a date throws: the widget would show a blank where its date goes, and the check says why.
 */
export function writeDates(html: string, local: Local): string {
  return html.replace(/(<time\b[^>]*>)([\s\S]*?)(<\/time>)/gi, (whole, open: string, _inside: string, close: string) => {
    const attr = (name: string) => {
      const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(open);
      return m ? (m[1] ?? m[2]) : undefined;
    };
    const value = attr("datetime");
    const format = attr("data-format");
    if (value === undefined || format === undefined) return whole;
    if (!isDateValue(value)) throw new Error(`the datetime "${value.slice(0, 40)}" of a <time> is a date ("2026-12-27") or an instant ("2026-12-27T17:00:00Z")`);
    return `${open}${escapeText(dateWords(value, format, local))}${close}`;
  });
}

const escapeText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
