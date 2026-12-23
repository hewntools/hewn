// SPDX-License-Identifier: AGPL-3.0-or-later
// A widget is held to its fit on any date, not only on the day of the check (#611): its check draws it again with
// every date in its data at its widest, Wednesday 30 September.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { chromiumCheck, findBrowser } from "@hewntools/cli/visual.ts";
import type { VisualWidget } from "@hewntools/core/ports.ts";
import { ownViews, parseLayout } from "@hewntools/core/widgets.ts";
import { WIDEST_DATE, widestDates, widestDateText } from "@hewntools/core/widest-date.ts";
import { editText, FIXTURES, installFrom, setup } from "./helpers.ts";

describe("the widest date", () => {
  test("each date in English words is at its widest, in the case it was written in", () => {
    const cases: [string, string][] = [
      ["Tuesday 1 Dec", "Wednesday 30 Sep"],
      ["Wednesday 23 Dec", "Wednesday 30 Sep"],
      ["Sunday, 3 May 2026", "Wednesday, 30 September 2026"],
      ["Tue 1 Dec", "Wed 30 Sep"],
      ["Fri, Dec 4", "Wed, Sep 30"],
      ["THU 2 JAN", "WED 30 SEP"],
      ["Due on the 1st of June.", "Due on the 30th of September."],
      ["Next: the Monstera on Friday", "Next: the Monstera on Wednesday"],
      ["March 2027", "September 2027"],
      ["Mon", "Wed"],
      ["Sat.", "Wed."],
    ];
    for (const [from, to] of cases) assert.equal(widestDateText(from), to, from);
  });

  test("what isn't a date stays as it was: a month's name in a sentence, a short weekday in one, lower case, digits, other languages", () => {
    for (const text of ["May I water it?", "Sun on the balcony", "Sat with Grandma for an hour", "mon", "may", "wed", "2026-12-23", "23/12", "09:41", "onsdag 23 december", "3 notes", "Read 12 pages", "Marching band"])
      assert.equal(widestDateText(text), text);
  });

  test("a widget's data: every text in it at any depth, keys as they are; unchanged when it shows no date", () => {
    const data = { head: "Tuesday 1 Dec", Monday: 2, rows: [{ when: "Fri 4 Dec", n: 3 }], count: 2, on: true, none: null };
    const swapped = widestDates(data);
    assert.equal(swapped.changed, true);
    assert.deepEqual(swapped.data, { head: "Wednesday 30 Sep", Monday: 2, rows: [{ when: "Wed 30 Sep", n: 3 }], count: 2, on: true, none: null });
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
  const keep = "Keep the top right 36 × 36 px free at this size: Hewn puts the tool's icon there.";
  /**
   * The own-widget fixture, its note the day's date (what a widget that shows the date gets from its operation), and a
   * sheet that finds the small size's latest note under the icon when it is longer than `room` characters: the
   * measure's stand-in. The sheets it was asked for are kept.
   */
  const check = async (day: string, room: number) => {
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
        return { errors: latest.length > room ? [`widget notes · small: the text "${latest}" is under the tool's icon. ${keep}`] : [], screenshot: png, screenshotDark: png };
      },
    });
    const built = await installFrom(t.platform, dir).then(
      (b) => ({ ok: true, log: b.log.join("\n") }),
      (e: Error) => ({ ok: false, log: e.message }),
    );
    return { ...built, sheets };
  };

  test("a widget that fits Tuesday 1 Dec and not Wednesday 30 Sep fails on a Tuesday as on a Wednesday, and the line names the date and what to change", async () => {
    const tuesday = await check("Tuesday 1 Dec", 14);
    assert.equal(tuesday.ok, false, tuesday.log);
    assert.match(tuesday.log, new RegExp(`a widget doesn't fit on ${WIDEST_DATE}, the widest date`));
    assert.ok(
      tuesday.log.includes(`widget notes · small, on ${WIDEST_DATE}: the text "Wednesday 30 Sep" is under the tool's icon. ${keep} It fits on the day of the check, not on ${WIDEST_DATE}: give the date room for its longest weekday and month, or show a short weekday at this size.`),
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
    assert.match(wednesday.log, /widgets didn't render cleanly:\s+- widget notes · small: the text "Wednesday 23 Dec" is under the tool's icon/);
    assert.doesNotMatch(wednesday.log, /doesn't fit on Wednesday 30 September/);
  });

  test("a widget that fits the widest date passes whatever the day; one that shows no date is drawn once", async () => {
    for (const day of ["Tuesday 1 Dec", "Wednesday 23 Dec"]) {
      const r = await check(day, 16);
      assert.equal(r.ok, true, r.log);
      assert.match(r.log, new RegExp(`widgets that show a date fit with it at its widest, ${WIDEST_DATE}: notes, hostile`));
      assert.equal(r.sheets.length, 2);
      t.cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
    const plain = await check("Water the fern", 14);
    assert.equal(plain.ok, true, plain.log);
    assert.equal(plain.sheets.length, 1, "no date: drawn once, as it is");
    assert.doesNotMatch(plain.log, /at its widest|on Wednesday 30 September/);
  });
});

// The measure itself, in the fit's own fonts: the small size's head fits "Tuesday 1 Dec" beside the icon and not
// "Wednesday 30 Sep".
describe("the widest date, in a real browser", () => {
  const browser = findBrowser();
  const skip = !browser && "no Chromium-based browser on this machine";
  const layout = parseLayout(`<style>.t { box-sizing: border-box; height: 100%; padding: 10px 12px; } .t p { margin: 0; font: 600 14px Arial, sans-serif; white-space: nowrap; }</style><template data-size="small"><div class="t"><p>{{day}}</p></div></template>`, ["small"]).layout!;
  const widget = (name: string, data: unknown): VisualWidget => ({ name, title: name, sizes: ["small"], view: ownViews(layout, data, ["small"]), layout: "ui/widgets/day.html" });

  test("the same widget passes on its day and fails on the widest date, under the icon", { skip }, async () => {
    const t = setup({ attempts: 1 });
    try {
      const day = { day: "Tuesday 1 Dec" };
      const r = await chromiumCheck(browser)({ uiDir: t.home.root, manifest: {}, invoke: async () => null, widgets: [widget("today", day), widget("widest", widestDates(day).data)] } as any);
      assert.equal(r.notes, undefined, "the fit's fonts are here: it's measured");
      assert.deepEqual(
        r.errors.map((e) => e.replace(/^console\.error: /, "")),
        [`widget widest · small: the text "Wednesday 30 Sep" is under the tool's icon. Keep the top right 36 × 36 px free at this size: Hewn puts the tool's icon there.`],
      );
    } finally {
      t.cleanup();
    }
  });

  // Each Official Tool with a widget installs with the real sheet, its widgets drawn on the day and on the widest
  // date. Only the widget sheet is drawn: the screen's own check is another test's.
  const SEEDS = join(FIXTURES, "../../seeds");
  for (const id of readdirSync(SEEDS, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)) {
    const manifest = JSON.parse(readFileSync(join(SEEDS, id, "capability.json"), "utf8"));
    if (!manifest.widgets?.length) continue;
    test(`${id}'s widgets fit on any date`, { skip }, async () => {
      const real = chromiumCheck(browser);
      const t = setup({ attempts: 1, visualCheck: (req) => (req.widgets ? real(req) : Promise.resolve({ errors: [] })) });
      try {
        const needs = ((manifest.requires?.capabilities ?? []) as { id: string; optional?: boolean }[]).filter((d) => !d.optional);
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
