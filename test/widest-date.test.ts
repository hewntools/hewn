// SPDX-License-Identifier: AGPL-3.0-or-later
// A widget is held to its fit on any date, not only on the day of the check (#611): its check draws it again with
// every date in its data at its widest, each part in the widest of its own form in the fit's font.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { chromiumCheck, findBrowser, FIT_FONT, FIT_TRACK, launchBrowser } from "@hewntools/cli/visual.ts";
import type { VisualWidget } from "@hewntools/core/ports.ts";
import { ownViews, parseLayout } from "@hewntools/core/widgets.ts";
import { WIDEST, widestDates, widestDateText } from "@hewntools/core/widest-date.ts";
import { editText, FIXTURES, installFrom, setup } from "./helpers.ts";

describe("the widest date", () => {
  test("each date in English words is at its widest, in the case it was written in", () => {
    const cases: [string, string][] = [
      ["Tuesday 1 Dec", "Wednesday 10 May"],
      ["Wednesday 23 Dec", "Wednesday 10 May"],
      ["Sunday, 3 May 2026", "Wednesday, 10 September 2026"],
      ["Tue 1 Dec", "Wed 10 May"],
      ["Fri, Dec 4", "Wed, May 10"],
      ["THU 2 JAN", "MON 10 MAR"],
      ["Due on the 1st of June.", "Due on the 22nd of September."],
      ["Next: the Monstera on Friday", "Next: the Monstera on Wednesday"],
      ["March 2027", "September 2027"],
      ["Mon", "Wed"],
      ["Sat.", "Wed."],
      // The widest of its own form: a longer short form stays one ("Thurs", "Sept"), a capital day's ending stays so.
      ["Tues 3 Sept", "Thurs 10 Sept"],
      ["THUR 3RD SEPT", "THURS 22ND SEPT"],
      // A month alone in its text (a calendar's): at its widest too.
      ["Dec", "May"],
      ["December", "September"],
    ];
    for (const [from, to] of cases) assert.equal(widestDateText(from), to, from);
  });

  test("May is a full name and a short one: the data's other months say which; with none, it counts as the wider, full", () => {
    assert.equal(widestDateText("Wed 27 May", "short"), "Wed 10 May");
    assert.equal(widestDateText("WED 27 MAY", "short"), "MON 10 MAR");
    assert.equal(widestDateText("Wed 27 May"), "Wed 10 September");
    assert.deepEqual(widestDates({ a: "Wed 27 May", b: "Thu 28 May", c: "Fri 5 Jun" }).data, { a: "Wed 10 May", b: "Wed 10 May", c: "Wed 10 May" });
    assert.deepEqual(widestDates({ a: "Wednesday 27 May", b: "Friday 5 June" }).data, { a: "Wednesday 10 September", b: "Wednesday 10 September" });
    assert.deepEqual(widestDates({ a: "Wed 27 May" }).data, { a: "Wed 10 September" });
  });

  test("a date split across a widget's data: a day of the month under a day key, as a number or digits, and a month or weekday alone", () => {
    const tile = { day: 1, month: "Dec", weekday: "Tue", days: [{ day: 1 }, { day: "2nd" }, { dayOfMonth: "31" }], date: "2026-12-01", count: 1 };
    const swapped = widestDates(tile);
    assert.equal(swapped.changed, true);
    assert.deepEqual(swapped.data, { day: 10, month: "May", weekday: "Wed", days: [{ day: 10 }, { day: "22nd" }, { dayOfMonth: "10" }], date: "2027-09-22", count: 1 });
    // The 1st and the 30th give the same data, so the same answer.
    assert.deepEqual(widestDates({ day: 30, month: "Sep" }).data, widestDates({ day: 1, month: "Dec" }).data);
    // A number under another key, or out of a month's range, is left alone.
    const other = { day: 40, days: 3, n: 1 };
    assert.deepEqual(widestDates(other), { data: other, changed: false });
  });

  test("a date a <time> takes (ABI 2.9): a plain date is the widest day, an instant the widest day at the widest time", () => {
    const swapped = widestDates({ date: "2026-12-27", axis: [{ day: "2026-12-23" }], at: "2026-12-27T09:00:00Z", near: "2026-12-27T09:00:00.000+01:00", n: 3 });
    assert.equal(swapped.changed, true);
    assert.deepEqual(swapped.data, { date: "2027-09-22", axis: [{ day: "2027-09-22" }], at: "2027-09-22T22:58:00Z", near: "2027-09-22T22:58:00Z", n: 3 });
    assert.equal(new Date("2027-09-22T00:00:00Z").toLocaleDateString("en-US", { weekday: "long", month: "long", timeZone: "UTC" }), "September Wednesday", "a Wednesday in September");
    // Already the widest: nothing changes, so the widget is drawn once.
    const widest = { date: "2027-09-22", at: "2027-09-22T22:58:00Z" };
    assert.deepEqual(widestDates(widest), { data: widest, changed: false });
  });

  test("what isn't a date stays as it was: a month's name in a sentence, a short weekday in one, lower case, digits, other languages", () => {
    for (const text of ["May I water it?", "Sun on the balcony", "Sat with Grandma for an hour", "mon", "may", "wed", "2026-12-23", "23/12", "09:41", "onsdag 23 december", "3 notes", "Read 12 pages", "Marching band"])
      assert.equal(widestDateText(text), text);
  });

  test("a widget's data: every text in it at any depth, keys as they are; unchanged when it shows no date", () => {
    const data = { head: "Tuesday 1 Dec", Monday: 2, rows: [{ when: "Fri 4 Dec", n: 3 }], count: 2, on: true, none: null };
    const swapped = widestDates(data);
    assert.equal(swapped.changed, true);
    assert.deepEqual(swapped.data, { head: "Wednesday 10 May", Monday: 2, rows: [{ when: "Wed 10 May", n: 3 }], count: 2, on: true, none: null });
    assert.equal(data.head, "Tuesday 1 Dec", "what it was given is left alone");
    const plain = { text: "2 notes", notes: [{ text: "Water the fern" }] };
    assert.deepEqual(widestDates(plain), { data: plain, changed: false });
  });
});

describe("the widget check on the widest date", () => {
  let t: ReturnType<typeof setup>;
  let dir: string;
  afterEach(() => (t.cleanup(), rmSync(dir, { recursive: true, force: true })));
  const png = Buffer.from("png");
  const keep = "Keep the top right 36 × 36 px free at this size: Hewn puts the icon of the app there.";
  /**
   * The own-widget fixture, its note the day's date (what a widget that shows the date gets from its operation), and a
   * sheet that finds the small size's latest note under the icon when it is longer than `room` characters: the
   * measure's stand-in. The sheets it was asked for are kept.
   */
  const check = async (day: string, room: number, o: { also?: string; unmeasured?: boolean } = {}) => {
    dir = mkdtempSync(join(tmpdir(), "hewn-widest-"));
    cpSync(join(FIXTURES, "own-widget"), dir, { recursive: true });
    // Its first case of the widget's operation is what the sheet shows: the note, not "No notes yet".
    editText(join(dir, "tests/cases.json"), (x) => JSON.stringify(JSON.parse(x.replaceAll("Water the fern", day)).filter((c: { name: string }) => c.name !== "no notes")));
    const sheets: VisualWidget[][] = [];
    t = setup({
      attempts: 1,
      visualCheck: async (req) => {
        if (!req.widgets) return { errors: [], screenshot: png, screenshotDark: png };
        sheets.push(req.widgets);
        const notes = req.widgets.find((w) => w.name === "notes");
        const latest = /class="latest">([^<]*)</.exec((notes?.view as Record<string, { html: string }> | undefined)?.small.html ?? "")?.[1] ?? "";
        // `also`: another defect of that size, on every drawing; `unmeasured`: the fit's fonts aren't here, nothing is measured.
        if (o.unmeasured) return { errors: [], screenshot: png, screenshotDark: png, notes: ["the widgets' fit, tap sizes and icon corner aren't measured"] };
        const errors = [...(o.also ? [o.also] : []), ...(latest.length > room ? [`widget Notes, small: the text "${latest}" is under the icon of the app. ${keep}`] : [])];
        return { errors, screenshot: png, screenshotDark: png };
      },
    });
    const built = await installFrom(t.platform, dir).then(
      (b) => ({ ok: true, log: b.log.join("\n") }),
      (e: Error) => ({ ok: false, log: e.message }),
    );
    return { ...built, sheets };
  };

  test("a widget that fits Tuesday 1 Dec and not Wednesday 10 May fails on a Tuesday as on a Wednesday, and the line says what to change", async () => {
    const tuesday = await check("Tuesday 1 Dec", 14);
    assert.equal(tuesday.ok, false, tuesday.log);
    assert.match(tuesday.log, /a widget doesn't fit with its dates at their widest/);
    assert.ok(
      tuesday.log.includes(`widget Notes, small, with its dates at their widest: the text "Wednesday 10 May" is under the icon of the app. ${keep} It fits on the day of the check, not with its dates at their widest: give the date room for its longest weekday, day and month, or show a short weekday at this size.`),
      tuesday.log,
    );
    assert.equal(tuesday.sheets.length, 2, "drawn as it is, then on the widest date");
    // Only the widgets whose data holds a date are drawn again: both of its layouts read the note, the card doesn't.
    assert.deepEqual(tuesday.sheets[1].map((w) => w.name), ["notes", "hostile"]);
    t.cleanup();
    rmSync(dir, { recursive: true, force: true });
    // On a Wednesday it fails too, with the day's own line, said once: the widest drawing finds the same.
    const wednesday = await check("Wednesday 23 Dec", 14);
    assert.equal(wednesday.ok, false, wednesday.log);
    assert.match(wednesday.log, /widgets didn't render cleanly:\s+- widget Notes, small: the text "Wednesday 23 Dec" is under the icon of the app/);
    assert.doesNotMatch(wednesday.log, /doesn't fit with its dates at their widest/);
  });

  test("a size that already fails on the day of the check isn't said to fit then: what the widest drawing finds there isn't said again", async () => {
    const tap = "widget Notes, small: a tap target is 20 × 20 px; make it at least 36 × 36 px.";
    const r = await check("Tuesday 1 Dec", 14, { also: tap });
    assert.equal(r.ok, false, r.log);
    assert.ok(r.log.includes(tap), r.log);
    assert.doesNotMatch(r.log, /It fits on the day of the check/);
    assert.doesNotMatch(r.log, /doesn't fit with its dates at their widest/);
  });

  test("without the fit's fonts nothing is measured, and the log doesn't say the widgets fit at the widest date", async () => {
    const r = await check("Tuesday 1 Dec", 14, { unmeasured: true });
    assert.equal(r.ok, true, r.log);
    assert.match(r.log, /widgets that show a date drawn again with their dates at their widest, fit not measured: notes, hostile/);
    assert.doesNotMatch(r.log, /fit with their dates at their widest/);
  });

  test("a widget that fits the widest date passes whatever the day; one that shows no date is drawn once", async () => {
    for (const day of ["Tuesday 1 Dec", "Wednesday 23 Dec"]) {
      const r = await check(day, 16);
      assert.equal(r.ok, true, r.log);
      assert.match(r.log, /widgets that show a date fit with their dates at their widest: notes, hostile/);
      assert.equal(r.sheets.length, 2);
      t.cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
    const plain = await check("Water the fern", 14);
    assert.equal(plain.ok, true, plain.log);
    assert.equal(plain.sheets.length, 1, "no date: drawn once, as it is");
    assert.doesNotMatch(plain.log, /at their widest/);
  });
});

// The measure itself, in the fit's own fonts: the small size's head fits "Tuesday 1 Dec" beside the icon and not
// "Wednesday 30 Sep".
describe("the widest date, in a real browser", () => {
  const browser = findBrowser();
  const skip = !browser && "no Chromium-based browser on this machine";
  const layout = parseLayout(`<style>.t { box-sizing: border-box; height: 100%; padding: 10px 12px; } .t p { margin: 0; font: 600 14px Arial, sans-serif; white-space: nowrap; }</style><template data-size="small"><div class="t"><p>{{day}}</p></div></template>`, ["small"]).layout!;
  const widget = (name: string, data: unknown): VisualWidget => ({ name, title: name, sizes: ["small"], view: ownViews(layout, data, ["small"]), layout: "ui/widgets/day.html" });

  // The widest forms are a table: measured again here in the fit's font, so a change in it (or in the table) shows.
  test("each widest form is the widest of its own form in the fit's font, regular and bold, at every size", { skip }, async () => {
    const suffix = (n: number) => (n >= 11 && n <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th"));
    const forms: [keyof typeof WIDEST, string[]][] = [
      ["weekday", ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]],
      ["shortWeekday", ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]],
      ["longShortWeekday", ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun", "Tues", "Thur", "Thurs"]],
      ["month", ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]],
      ["shortMonth", ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]],
      ["longShortMonth", ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Sept", "Oct", "Nov", "Dec"]],
      ["day", Array.from({ length: 31 }, (_, i) => String(i + 1))],
      ["ordinal", Array.from({ length: 31 }, (_, i) => `${i + 1}${suffix(i + 1)}`)],
    ];
    const b = await launchBrowser(browser!);
    try {
      const page = await b.page({ name: "desktop", width: 800, height: 600, mobile: false, scale: 1 });
      await page.goto("about:blank", 0);
      const track = parseFloat(FIT_TRACK);
      for (const [form, words] of forms) {
        const cases = typeof WIDEST[form] === "string" ? [[WIDEST[form] as string, words]] : [[(WIDEST[form] as { title: string }).title, words], [(WIDEST[form] as { upper: string }).upper, words.map((w) => w.toUpperCase())]];
        for (const [widest, all] of cases as [string, string[]][])
          for (const weight of [400, 700])
            for (const size of [10, 11, 13, 16, 20, 28, 40]) {
              const widths = await page.eval<number[]>(`(() => { const c = document.createElement("canvas").getContext("2d"); c.font = ${JSON.stringify(`${weight} ${size}px `)} + ${JSON.stringify(FIT_FONT)}; return ${JSON.stringify(all)}.map((w) => c.measureText(w).width + w.length * ${track}); })()`);
              const best = all[widths.indexOf(Math.max(...widths))];
              assert.equal(best, widest, `${form}, ${weight} ${size}px: ${best} is wider than ${widest}`);
            }
      }
    } finally {
      await b.close();
    }
  });

  test("the same widget passes on its day and fails on the widest date, under the icon", { skip }, async () => {
    const t = setup({ attempts: 1 });
    try {
      const day = { day: "Tuesday 1 Dec" };
      const r = await chromiumCheck(browser)({ uiDir: t.home.root, manifest: {}, invoke: async () => null, widgets: [widget("today", day), widget("widest", widestDates(day).data)] } as any);
      assert.equal(r.notes, undefined, "the fit's fonts are here: it's measured");
      assert.deepEqual(
        r.errors.map((e) => e.replace(/^console\.error: /, "")),
        [`widget widest, small: the text "Wednesday 10 May" is under the icon of the app. Keep the top right 36 × 36 px free at this size: Hewn puts the icon of the app there.`],
      );
    } finally {
      t.cleanup();
    }
  });

  // Each Official Tool with a widget installs with the real sheet, its widgets drawn on the day and on the widest
  // date. Only the widget sheet is drawn: the screen's own check is another test's.
  const SEEDS = join(FIXTURES, "../../seeds");
  for (const id of readdirSync(SEEDS, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)) {
    const manifest = JSON.parse(readFileSync(join(SEEDS, id, "app.json"), "utf8"));
    if (!manifest.widgets?.length) continue;
    test(`${id}'s widgets fit on any date`, { skip }, async () => {
      const real = chromiumCheck(browser);
      const t = setup({ attempts: 1, visualCheck: (req) => (req.widgets ? real(req) : Promise.resolve({ errors: [] })) });
      try {
        const needs = ((manifest.requires?.apps ?? []) as { id: string; optional?: boolean }[]).filter((d) => !d.optional);
        for (const d of needs) await installFrom(t.platform, join(SEEDS, d.id));
        const r = await installFrom(t.platform, join(SEEDS, id));
        assert.equal(r.status, "promoted", r.log.join("\n"));
        assert.doesNotMatch(r.log.join("\n"), /fit not measured|widget check skipped/);
      } finally {
        t.cleanup();
      }
    });
  }
});
