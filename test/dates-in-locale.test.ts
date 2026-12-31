// SPDX-License-Identifier: AGPL-3.0-or-later
// The owner's time zone and language (ABI 2.9, #749): ctx.timeZone and ctx.locale, and a widget's <time>.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join, resolve } from "node:path";
import { afterEach, describe, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { writeConfig } from "@hewntools/cli/config.ts";
import { DATE_FORMATS } from "@hewntools/spec/widgets.ts";
import { runOperation } from "@hewntools/core/abi.ts";
import { dateWords, DEFAULT_LOCAL, localeOf, localeOfPosix, localOf, writeDates, zoneOf } from "@hewntools/core/local.ts";
import { ownViews, parseLayout, readLayouts } from "@hewntools/core/widgets.ts";
import { ownerPrefProblems } from "@hewntools/host-workerd/surface/host.ts";
import { installFrom, setup } from "./helpers.ts";
import { operations as todoistToday } from "../seeds/todoist-today/src/index.ts";

type Reader = { dateWords: (value: string, format: string, locale: string, timeZone: string) => string | null; DATE_FORMATS: unknown };
const { dateWords: readerWords, DATE_FORMATS: READER_FORMATS } = (await import(new URL("../packages/ui/src/widget-own.js", import.meta.url).href)) as Reader;

const SE = { timeZone: "Europe/Stockholm", locale: "sv-SE" };
const US = { timeZone: "America/New_York", locale: "en-US" };
const layoutOf = (html: string) => `<style>.a{}</style><template data-size="small">${html}</template>`;

describe("the owner's time zone and language", () => {
  test("a zone and a language are checked where they come in; a bad one falls back, and nothing throws", () => {
    assert.equal(zoneOf("Europe/Stockholm"), "Europe/Stockholm");
    assert.equal(zoneOf("Mars/Olympus"), undefined);
    assert.equal(zoneOf(42), undefined);
    assert.equal(localeOf("sv-se"), "sv-SE", "canonical form");
    assert.equal(localeOf("not a tag"), undefined);
    assert.equal(localeOfPosix("sv_SE.UTF-8"), "sv-SE");
    assert.equal(localeOfPosix("C"), undefined);
    assert.deepEqual(localOf({ timeZone: "Nowhere/Here", locale: "sv-SE" }), { timeZone: "UTC", locale: "sv-SE" });
    assert.deepEqual(localOf(undefined), DEFAULT_LOCAL);
  });

  test("Settings takes a language only in its canonical form", () => {
    assert.deepEqual(ownerPrefProblems({ locale: "sv-SE" }), []);
    assert.match(ownerPrefProblems({ locale: "sv_se" }).join(), /locale must be a language tag/);
    assert.match(ownerPrefProblems({ locale: 5 }).join(), /locale must be a language tag/);
  });

  test("an operation gets them as ctx.timeZone and ctx.locale; without them, UTC and en-US", async () => {
    const mod = { operations: { "where@1": (_: unknown, ctx: { timeZone: string; locale: string }) => ({ timeZone: ctx.timeZone, locale: ctx.locale }) } };
    const db = {} as never;
    const call = async () => null;
    assert.deepEqual((await runOperation(mod, "where@1", {}, { db, call, local: SE })).output, SE);
    assert.deepEqual((await runOperation(mod, "where@1", {}, { db, call })).output, DEFAULT_LOCAL);
    assert.deepEqual((await runOperation(mod, "where@1", {}, { db, call, local: { timeZone: "Bad/Zone", locale: "!!" } })).output, DEFAULT_LOCAL);
  });
});

describe("a widget's <time>", () => {
  test("a plain date is the same day in every zone; an instant is written in the owner's", () => {
    assert.equal(dateWords("2026-12-27", "day-month", US), "Dec 27");
    assert.equal(dateWords("2026-12-27", "day-month", { ...SE, timeZone: "Pacific/Kiritimati" }), "27 dec.");
    assert.equal(dateWords("2026-12-27T23:30:00Z", "date-time", SE), "28 dec. 00:30");
    assert.equal(dateWords("2026-12-27T17:05:00Z", "time", US), "12:05 PM");
    assert.equal(dateWords("2026-12-27T06:05:00Z", "time", SE), "07:05", "a 24-hour clock's hour has two digits");
    assert.equal(dateWords("2026-13-40", "day-month", US), "");
    assert.equal(dateWords("2026-12-27", "fortnight", US), "");
  });

  test("the host writes each <time>'s words, in either quote style, over what the layout put inside", () => {
    const html = `<p><time datetime="2026-12-27" data-format="weekday">x</time> <time data-format='month-year' datetime='2026-03-15'></time> <time>kept</time></p>`;
    assert.equal(writeDates(html, SE), `<p><time datetime="2026-12-27" data-format="weekday">söndag</time> <time data-format='month-year' datetime='2026-03-15'>mars 2026</time> <time>kept</time></p>`);
  });

  test("a filled widget has its dates written in the owner's language, and the zone for the reader's", () => {
    const { layout, errors } = parseLayout(layoutOf(`<b><time datetime="{{due}}" data-format="weekday-day-month"></time></b>`), ["small"]);
    assert.deepEqual(errors, []);
    const out = ownViews(layout!, { due: "2026-12-27", text: "Due Sunday" }, ["small"], SE) as Record<string, { html: string; timeZone?: string; locale?: string }>;
    assert.equal(out.small!.html, `<b><time datetime="2026-12-27" data-format="weekday-day-month">sön 27 dec.</time></b>`);
    assert.equal(out.small!.timeZone, "Europe/Stockholm");
    assert.equal(out.small!.locale, SE.locale, "and the language, for a reader that writes them again (an agent's chat)");
    const plain = parseLayout(layoutOf("<b>{{n}}</b>"), ["small"]).layout!;
    assert.equal((ownViews(plain, { n: 1 }, ["small"], SE) as Record<string, { timeZone?: string }>).small!.timeZone, undefined, "no <time>, no zone");
  });

  test("a layout's dates are checked where it is read", () => {
    const problems = (html: string) => parseLayout(layoutOf(html), ["small"]).errors.join("\n");
    assert.match(problems(`<span datetime="{{d}}" data-format="day-month"></span>`), /data-format goes on a <time>/);
    assert.match(problems(`<time datetime="{{d}}" data-format="fortnight"></time>`), /data-format="fortnight" is one of weekday, /);
    assert.match(problems(`<time datetime="{{d}}"></time>`), /a <time> with a datetime says how it's written/);
    assert.match(problems(`<time data-format="day-month"></time>`), /holds its date in datetime/);
    assert.match(problems(`<time datetime="Sunday" data-format="day-month"></time>`), /datetime="Sunday" is a date/);
    assert.equal(problems(`<time datetime="2026-12-27" data-format="day-month"></time>`), "");
  });

  test("a layout with a <time data-format> needs ABI 2.9", () => {
    const file = new TextEncoder().encode(layoutOf(`<time datetime="{{d}}" data-format="day-month"></time>`));
    const manifest = (abi: string) => ({ abi, widgets: [{ name: "today", version: 1, title: "Today", operation: "widget_today@1", layout: "ui/widgets/today.html", sizes: ["small"] }] }) as never;
    assert.match(readLayouts(manifest("2.8"), { "ui/widgets/today.html": file }).errors.join(), /needs "abi": "2.9" or later/);
    assert.deepEqual(readLayouts(manifest("2.9"), { "ui/widgets/today.html": file }).errors, []);
  });

  test("where it's drawn, the reader's words come from the same formats as the host's", () => {
    assert.deepEqual(READER_FORMATS, DATE_FORMATS);
    for (const format of Object.keys(DATE_FORMATS))
      for (const value of ["2026-12-27", "2026-12-27T17:05:00Z"]) assert.equal(readerWords(value, format, "sv-SE", "Europe/Stockholm"), dateWords(value, format, SE), `${format} ${value}`);
    assert.equal(readerWords("Sunday", "day-month", "en-US", "UTC"), null, "not a date: the host's words stay");
    assert.equal(readerWords("2026-12-27T17:05:00Z", "time", "en-US", ""), null, "an instant with no zone: the host's words stay, not UTC's hour");
    assert.equal(readerWords("2026-12-27", "day-month", "en-US", ""), "Dec 27", "a plain date needs no zone");
  });
});

describe("the Dates default", () => {
  test("English as the browser's region writes it: en-SE for a Swedish browser, en-GB for a region without, en-US in the US", () => {
    // frame.js draws the page, so it can't load here: its englishFor, read from the file.
    const src = readFileSync(resolve(import.meta.dirname, "../packages/host-workerd/web/app/frame.js"), "utf8");
    const body = /export const englishFor = (\(tag\) => \{[\s\S]*?\n\});/.exec(src)?.[1];
    assert.ok(body, "englishFor is in frame.js");
    const englishFor = new Function(`return ${body}`)() as (tag: string) => string | undefined;
    assert.equal(englishFor("sv-SE"), "en-SE");
    assert.equal(englishFor("sv"), "en-SE", "a language alone: its likely region");
    assert.equal(englishFor("de-DE"), "en-DE");
    assert.equal(englishFor("en-US"), "en-US");
    assert.equal(englishFor("es-US"), "en-US");
    assert.equal(englishFor("en"), "en-US");
    assert.equal(englishFor("pt-BR"), "en-GB", "Intl has no en-BR");
    assert.equal(englishFor("not a tag"), undefined);
    assert.equal(new Intl.DateTimeFormat("en-SE", { day: "numeric", month: "long", hour: "numeric", minute: "2-digit", timeZone: "UTC" }).format(new Date("2026-12-27T17:05:00Z")), "27 December at 17:05", "English words, Swedish order and clock");
  });
});

describe("two calls at once", () => {
  test("each counts its own owner's day, across an await: the zone goes with the call's database handle", async () => {
    const SEED = resolve(import.meta.dirname, "../seeds/todoist-today");
    const db = () => {
      const d = new DatabaseSync(":memory:");
      for (const f of readdirSync(join(SEED, "migrations")).sort()) d.exec(readFileSync(join(SEED, "migrations", f), "utf8"));
      return d;
    };
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    // The first call waits longest on Todoist: the second starts, and ends, while it waits.
    const ctx = (timeZone: string, wait: number) => ({
      db: db(),
      timeZone,
      locale: "en-US",
      call: async (_cap: string, op: string) => (await sleep(wait), op.startsWith("list_tasks") ? { tasks: [], next_cursor: null } : { projects: [] }),
    });
    const [east, west] = ["Pacific/Kiritimati", "Pacific/Pago_Pago"];
    const run = (c: ReturnType<typeof ctx>) => (todoistToday["refresh@1"] as (i: object, c: unknown) => Promise<{ today: string }>)({}, c);
    const [a, b] = await Promise.all([run(ctx(east, 40)), (await sleep(5), run(ctx(west, 1)))]);
    const dayIn = (zone: string) => new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(new Date());
    assert.notEqual(dayIn(east), dayIn(west), "UTC+14 and UTC−11 are on different days");
    assert.deepEqual([a.today, b.today], [dayIn(east), dayIn(west)]);
  });
});

describe("on a Hewn", () => {
  let t: ReturnType<typeof setup> | undefined;
  afterEach(() => t?.cleanup?.());

  test("the owner's Settings reach an operation, and a widget's <time>s are written in them", async () => {
    t = setup();
    await installFrom(t.platform, join(resolve(import.meta.dirname, "../seeds"), "habits"));
    await t.platform.invoke(USER, { capabilityId: "habits", operation: "add_habit", input: { name: "Stretch" } });
    writeConfig(t.home, { timeZone: "Pacific/Kiritimati", locale: "sv-SE" });
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Pacific/Kiritimati" }).format(new Date());
    const weekday = new Intl.DateTimeFormat("sv-SE", { weekday: "long", timeZone: "UTC" }).format(new Date(`${today}T00:00:00Z`));
    const data = (await t.platform.invoke(USER, { capabilityId: "habits", operation: "widget_today", input: {} })).result as { date: string; text: string };
    assert.equal(data.date, today, "today in the owner's zone, UTC+14");
    assert.match(data.text, new RegExp(`^${weekday}: 0 of 1 habits done today`));
    const { view } = await t.platform.widget(USER, "habits", "today");
    const sizes = Object.values(view as Record<string, { html: string; timeZone?: string }>);
    const dated = sizes.filter((v) => v.html.includes("<time"));
    assert.ok(dated.length && dated.every((v) => v.timeZone === "Pacific/Kiritimati"), "a size with a <time> carries the owner's zone");
    assert.ok(sizes.some((v) => v.html.includes(`data-format="weekday">${weekday}</time>`)), sizes.map((v) => v.html).join("\n"));
  });

  test("a widget drawn before the owner's time zone or Dates changed is stale on Home, and not once it's drawn again", async () => {
    t = setup();
    await installFrom(t.platform, join(resolve(import.meta.dirname, "../seeds"), "habits"));
    await t.platform.invoke(USER, { capabilityId: "habits", operation: "add_habit", input: { name: "Stretch" } });
    writeConfig(t.home, { timeZone: "Europe/Stockholm", locale: "en-GB" });
    t.platform.placeWidget(USER, { id: "habits", widget: "today", size: "medium" });
    const placed = () => t!.platform.homeLayout(USER).find((e) => e.type === "widget") as { key: string; stale?: boolean };
    const refresh = () => t!.platform.refreshHomeWidget(USER, placed().key);
    await refresh();
    assert.equal(!!placed().stale, false, "drawn in the owner's Settings");
    writeConfig(t.home, { timeZone: "Europe/Stockholm", locale: "sv-SE" });
    assert.equal(placed().stale, true, "Dates changed");
    await refresh();
    assert.equal(!!placed().stale, false);
    writeConfig(t.home, { timeZone: "America/New_York", locale: "sv-SE" });
    assert.equal(placed().stale, true, "the time zone changed");
  });
});
