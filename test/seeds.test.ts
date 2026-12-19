// SPDX-License-Identifier: AGPL-3.0-or-later
// The example tools in seeds/ install through the full validation (manifest, bundle, contracts,
// migrations, their own test cases, widgets drawn in every size), and do what they say.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { readSample, scanFiles } from "@hewntools/core/bundle.ts";
import { text } from "@hewntools/core/files.ts";
import { readShelf } from "@hewntools/cli/shelf.ts";
import { installFrom, setup } from "./helpers.ts";

const SEEDS = resolve(import.meta.dirname, "../seeds");

describe("seeds", () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => (t = setup()));
  afterEach(() => t.cleanup());
  const call = async (capabilityId: string, operation: string, input: Record<string, unknown> = {}) =>
    (await t.platform.invoke(USER, { capabilityId, operation, input })).result as any;

  for (const id of readdirSync(SEEDS, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)) {
    test(`${id} installs and passes its own tests`, async () => {
      const r = await installFrom(t.platform, join(SEEDS, id));
      assert.equal(r.status, "promoted");
    });
  }

  test("the Official shelf: each tool on it has sample data, Hewn's reading and a screen; .hub/ never enters a version", () => {
    const shelf = readShelf(SEEDS);
    assert.ok(shelf.tools.length >= 8, shelf.tools.map((t) => t.id).join());
    assert.equal(shelf.firstRun.length, 3);
    for (const t of shelf.tools) {
      assert.ok(readSample(t.files)?.length, `${t.id}: sample data`);
      assert.ok(t.listing.line && t.listing.summary.message && t.listing.versions.length, `${t.id}: listing`);
      // Show opens the code at a finding's line: the file is the tool's, and the line is in it.
      for (const f of (t.listing.summary.findings ?? []).filter((f) => f.file)) assert.ok(t.files[f.file!] && text(t.files[f.file!]).split("\n").length >= (f.line ?? 1), `${t.id}: ${f.file}:${f.line}`);
      assert.ok(t.images.includes("screen"), `${t.id}: a screen`);
      assert.ok(!Object.keys(t.files).some((p) => p.startsWith(".hub/")), `${t.id}: .hub/ isn't the tool's`);
      assert.equal(scanFiles(t.files).filter((f) => f.kind !== "key").length, 0, `${t.id}: nothing personal-looking in it`);
    }
  });

  test("macOS metadata files (._*, .DS_Store) are ignored, not refused", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hewn-appledouble-"));
    try {
      cpSync(join(SEEDS, "running-log"), dir, { recursive: true });
      for (const f of ["._capability.json", "migrations/._001_init.sql", ".DS_Store", "src/.DS_Store"]) writeFileSync(join(dir, f), "\u0000\u0005\u0016\u0007Mac OS X");
      const r = await installFrom(t.platform, dir);
      assert.equal(r.status, "promoted");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("reading list: progress, finishing, the nightstand", async () => {
    await installFrom(t.platform, join(SEEDS, "reading-list"));
    const { bookId } = await call("reading-list", "add_book", { title: "Middlemarch", author: "George Eliot", pages: 880 });
    assert.deepEqual(await call("reading-list", "set_progress", { bookId, page: 440 }), { bookId, page: 440, percent: 50 });
    assert.equal((await call("reading-list", "list_books", { status: "reading" })).books.length, 1, "progress moves it to reading");
    const w = await call("reading-list", "widget_nightstand");
    // The widget is drawn by the tool: its operation returns the data its layout is filled with, and its plain words.
    assert.deepEqual(w.first, { title: "Middlemarch", author: "George Eliot", cloth: w.first.cloth, counted: true, percent: 50, page: 440, left: "440 pages to go" });
    assert.equal(w.text, "On the nightstand: Middlemarch by George Eliot, 50% read.");
    await call("reading-list", "finish_book", { bookId, rating: 5, date: "2026-10-19" });
    assert.deepEqual((await call("reading-list", "list_books", { status: "finished" })).books[0], {
      bookId, title: "Middlemarch", author: "George Eliot", status: "finished", pages: 880, page: 880, rating: 5, finishedOn: "2026-10-19",
    });
    await assert.rejects(call("reading-list", "set_progress", { bookId, page: 1 }), /already finished/);
  });

  test("aurora watch: no place of its own; the owner's place sets the nights, their time zone and the Kp it takes", async () => {
    await installFrom(t.platform, join(SEEDS, "aurora-watch"));
    t.platform.approveGrants(USER, "aurora-watch");
    assert.equal(await call("aurora-watch", "get_place"), null);
    assert.equal(await call("aurora-watch", "fetch_tonight"), null, "a schedule set up before a place does nothing, and fetches nothing");
    assert.deepEqual((await call("aurora-watch", "widget_aurora")).small, { template: "text", text: "Choose your place" });
    const place = await call("aurora-watch", "set_place", { name: "Fairbanks", latitude: 64.84, longitude: -147.72, timezone: "America/Anchorage" });
    assert.deepEqual([place.kp_possible, place.kp_good], [0.67, 2], "far closer to the oval than its latitude says");
    const dark = await call("aurora-watch", "dark_window", { date: "2026-12-15" });
    assert.deepEqual([dark.dark_start_local, dark.dark_end_local], ["17:16", "08:18"], "in Alaska's time");
    await assert.rejects(call("aurora-watch", "set_place", { name: "Fairbanks", latitude: 64.84, longitude: -147.72, timezone: "Alaska" }), /Unknown time zone/);
  });

  test("aurora watch: moving deletes the nights and the cloud forecasts cached for the old place; NOAA's Kp stays cached", async () => {
    await installFrom(t.platform, join(SEEDS, "aurora-watch"));
    t.platform.approveGrants(USER, "aurora-watch");
    const at = (h: number) => new Date(Date.parse("2026-12-16T00:00:00Z") + h * 3_600_000).toISOString();
    const noaa = [["time_tag", "kp", "observed", "noaa_scale"], ...[0, 3, 6, 9, 12, 15, 18].map((h) => [at(h).slice(0, 19).replace("T", " "), "2.00", "predicted", null])];
    const met = { properties: { timeseries: Array.from({ length: 20 }, (_, h) => ({ time: at(h).replace(".000", ""), data: { instant: { details: { cloud_area_fraction: 20 } } } })) } };
    const hosts: string[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = (async (url: string | URL) => {
      const host = new URL(String(url)).host;
      hosts.push(host);
      return Response.json(host === "api.met.no" ? met : noaa);
    }) as typeof fetch;
    try {
      const fairbanks = { name: "Fairbanks", latitude: 64.84, longitude: -147.72, timezone: "America/Anchorage" };
      const night = { date: "2026-12-15", now: "2026-12-15T20:00:00Z" };
      await call("aurora-watch", "set_place", fairbanks);
      assert.equal((await call("aurora-watch", "fetch_tonight", night)).rating, "good");
      await call("aurora-watch", "fetch_tonight", night);
      assert.deepEqual(hosts, ["services.swpc.noaa.gov", "api.met.no"], "the second fetch is served from the cache");
      await call("aurora-watch", "set_place", { ...fairbanks, name: "Fairbanks, the dome" });
      assert.equal((await call("aurora-watch", "list_nights")).nights.length, 1, "a new name keeps them");
      await call("aurora-watch", "set_place", { name: "Yellowknife", latitude: 62.45, longitude: -114.37, timezone: "America/Edmonton" });
      assert.deepEqual((await call("aurora-watch", "list_nights")).nights, []);
      await call("aurora-watch", "set_place", fairbanks);
      await call("aurora-watch", "fetch_tonight", night);
      assert.deepEqual(hosts, ["services.swpc.noaa.gov", "api.met.no", "api.met.no"], "back in Fairbanks: its clouds are fetched again, NOAA's Kp isn't");
    } finally {
      globalThis.fetch = real;
    }
  });

  test("habits: check-ins, streaks across days, undo, the widget's button", async () => {
    await installFrom(t.platform, join(SEEDS, "habits"));
    const { habitId } = await call("habits", "add_habit", { name: "Stretch" });
    for (const date of ["2026-01-10", "2026-01-11", "2026-01-12"]) await call("habits", "check_in", { habitId, date });
    assert.equal((await call("habits", "check_in", { habitId, date: "2026-01-12" })).streak, 3, "twice is once");
    assert.equal((await call("habits", "get_day", { date: "2026-01-13" })).habits[0].streak, 3, "a day not done yet doesn't break it");
    assert.deepEqual(await call("habits", "undo_check_in", { habitId, date: "2026-01-11" }), { undone: true });
    assert.equal((await call("habits", "get_day", { date: "2026-01-12" })).habits[0].streak, 1);
    const w = await call("habits", "widget_today");
    assert.deepEqual(w.small.buttons, [{ label: "Done: Stretch", operation: "check_in@1", input: { habitId } }]);
    await call("habits", w.small.buttons[0].operation.split("@")[0], w.small.buttons[0].input);
    assert.equal((await call("habits", "widget_today")).small.value, 1);
    // A name too long for the button's 24 characters ends at a word, with an ellipsis.
    await call("habits", "add_habit", { name: "Stretch for ten minutes" });
    assert.equal((await call("habits", "widget_today")).small.buttons[0].label, "Done: Stretch for ten…");
    // A word that ends right where the label must stop keeps its place: "Done: Read twenty pages" is 23 characters.
    const { habitId: read } = await call("habits", "add_habit", { name: "Read twenty pages daily" });
    for (const h of (await call("habits", "get_day", { date: "2026-01-12" })).habits.filter((h: any) => h.habitId !== read && h.name.startsWith("Stretch "))) await call("habits", "check_in", { habitId: h.habitId });
    assert.equal((await call("habits", "widget_today")).small.buttons[0].label, "Done: Read twenty pages…");
    await call("habits", "check_in", { habitId: read });
    await call("habits", "add_habit", { name: "Meditationwithoutanyspaces" });
    const all = (await call("habits", "get_day", { date: "2026-01-12" })).habits;
    for (const h of all.filter((h: any) => h.name.startsWith("Stretch "))) await call("habits", "check_in", { habitId: h.habitId });
    assert.equal((await call("habits", "widget_today")).small.buttons[0].label, "Done: Meditationwithout…", "no word to end at: cut, with the ellipsis");
    // Emoji count as one character each, as Hewn counts them, and the cut never splits one.
    for (const h of (await call("habits", "get_day", { date: "2026-01-12" })).habits.filter((h: any) => h.name.startsWith("Meditation"))) await call("habits", "check_in", { habitId: h.habitId });
    await call("habits", "add_habit", { name: "🧘".repeat(20) });
    assert.equal((await call("habits", "widget_today")).small.buttons[0].label, `Done: ${"🧘".repeat(17)}…`);
    // One that shows as one but is made of several (🧘‍♀️ is four) is never cut part-way.
    for (const h of (await call("habits", "get_day", { date: "2026-01-12" })).habits.filter((h: any) => h.name.startsWith("🧘"))) await call("habits", "check_in", { habitId: h.habitId });
    await call("habits", "add_habit", { name: "🧘‍♀️".repeat(6) });
    assert.equal((await call("habits", "widget_today")).small.buttons[0].label, `Done: ${"🧘‍♀️".repeat(4)}…`);
  });
});
