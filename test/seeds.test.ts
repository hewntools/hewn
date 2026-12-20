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
import { BLUR_PAD, widgetData as auroraWidget } from "../seeds/aurora-watch/src/widget.ts";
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
    assert.equal((await call("aurora-watch", "widget_aurora")).noplace, true, "the widget asks for a place");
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

  test("aurora watch: the widget's sky keeps every star, curtain, cloud and the moon out of the icon corner, at every size", () => {
    // The strongest night drawn: Kp 9, half cloud, a full moon. Hewn keeps the top right 36 × 36 px for the tool's icon.
    const place = { name: "Tromsø", latitude: 69.65, longitude: 18.96, timezone: "Europe/Oslo" };
    const slots = Array.from({ length: 6 }, (_, i) => new Date(Date.parse("2026-12-15T15:00:00Z") + i * 3 * 3_600_000).toISOString());
    const f = {
      night_date: "2026-12-15", fetched_at: "2026-12-15T15:00:00Z", dark_start: "2026-12-15T14:37:00Z", dark_end: "2026-12-16T06:43:00Z",
      kp_max: 9, kp_slots: slots.map((time) => ({ time, kp: 9 })), cloud_avg_pct: 50, cloud_slots: slots.map((time) => ({ time, pct: 50 })),
      rating: "good" as const, reason: "", best_hour: null, moon_brightness: 1, moon_label: "full moon", verdict: "Worth a look",
    };
    const w = auroraWidget(place, f, Date.parse("2026-12-15T16:00:00Z")) as any;
    for (const key of ["x", "s", "m", "l"]) {
      const sky = w[key];
      // What the layout blurs paints past its shape, so it keeps that much further off.
      const free = (x0: number, y0: number, x1: number, pad = 0) => x1 <= sky.w - 36 - pad || y0 >= 36 + pad;
      for (const s of sky.stars) assert.ok(free(s.x - s.r, s.y - s.r, s.x + s.r), `${key}: a star in the corner`);
      for (const c of sky.clouds) assert.ok(free(c.cx - c.rx, c.cy - c.ry, c.cx + c.rx, BLUR_PAD.clouds), `${key}: a cloud's blur in the corner`);
      if (sky.moon) assert.ok(free(sky.moon.cx - sky.moon.halo, sky.moon.cy - sky.moon.halo, sky.moon.cx + sky.moon.halo), `${key}: the moon in the corner`);
      assert.ok(sky.curtains.length > 0, `${key}: Kp 9 draws curtains`);
      for (const c of sky.curtains) {
        // Each path holds rays drawn as M x top h width V bottom …; a path's box is what the check measures.
        const rays = [...c.d.matchAll(/M([\d.-]+) ([\d.-]+)h([\d.-]+)V/g)].map((m) => m.slice(1).map(Number));
        const [x0, y0, x1] = [Math.min(...rays.map((r) => r[0])), Math.min(...rays.map((r) => r[1])), Math.max(...rays.map((r) => r[0] + r[2]))];
        assert.ok(free(x0, y0, x1, BLUR_PAD.curtains), `${key}: a curtain's blur in the corner`);
      }
    }
  });

  test("habits: check-ins, streaks across days, undo, the widget's tick", async () => {
    await installFrom(t.platform, join(SEEDS, "habits"));
    const { habitId } = await call("habits", "add_habit", { name: "Stretch" });
    for (const date of ["2026-01-10", "2026-01-11", "2026-01-12"]) await call("habits", "check_in", { habitId, date });
    assert.equal((await call("habits", "check_in", { habitId, date: "2026-01-12" })).streak, 3, "twice is once");
    assert.equal((await call("habits", "get_day", { date: "2026-01-13" })).habits[0].streak, 3, "a day not done yet doesn't break it");
    assert.deepEqual(await call("habits", "undo_check_in", { habitId, date: "2026-01-11" }), { undone: true });
    assert.equal((await call("habits", "get_day", { date: "2026-01-12" })).habits[0].streak, 1);
    // The widget is drawn by the tool: its tick checks in the next open habit (data-run="check_in@1" with its id).
    const w = await call("habits", "widget_today");
    assert.deepEqual(w.next, { id: habitId, name: "Stretch" });
    assert.match(w.text, /: 0 of 1 habits done today\. Stretch: not yet\.$/);
    await call("habits", "check_in", { habitId: w.next.id });
    const after = await call("habits", "widget_today");
    assert.deepEqual([after.count, after.total, after.all, after.next], [1, 1, true, null]);
    // The next one is the first open habit, in the habits' order.
    const { habitId: read } = await call("habits", "add_habit", { name: "Read twenty pages daily" });
    await call("habits", "add_habit", { name: "Meditationwithoutanyspaces" });
    assert.deepEqual((await call("habits", "widget_today")).next, { id: read, name: "Read twenty pages daily" });
  });

  test("habits: with more habits than links, the chain lights every link only when all are done, and one when any is", async () => {
    await installFrom(t.platform, join(SEEDS, "habits"));
    const ids: string[] = [];
    for (let i = 0; i < 9; i++) ids.push((await call("habits", "add_habit", { name: `Habit ${i + 1}` })).habitId);
    const lit = async () => ((await call("habits", "widget_today")).links4 as { on: boolean }[]).filter((l) => l.on).length;
    await call("habits", "check_in", { habitId: ids[0] });
    assert.equal(await lit(), 1, "1 of 9 done lights one of 4");
    for (const id of ids.slice(1, 8)) await call("habits", "check_in", { habitId: id });
    assert.equal(await lit(), 3, "8 of 9 done leaves a link dark");
    await call("habits", "check_in", { habitId: ids[8] });
    assert.equal(await lit(), 4);
  });

  test("kid quotes: the widget's avatar is the name's first grapheme; Another only when another quote fits", async () => {
    await installFrom(t.platform, join(SEEDS, "kid-quotes"));
    await call("kid-quotes", "add_kid", { name: "🦊 Fox" });
    await call("kid-quotes", "add_quote", { kid: "🦊 Fox", text: "Foxes say hello with their tails.", said_on: "2025-05-01" });
    assert.equal((await call("kid-quotes", "widget_kid_quote", { date: "2026-10-11" })).quote.initial, "🦊");
    // A quote too long for the widget (over 280 characters) is no other quote to show.
    await call("kid-quotes", "add_quote", { kid: "🦊 Fox", text: "And then ".repeat(40).trim() + ".", said_on: "2025-06-01" });
    assert.equal((await call("kid-quotes", "widget_kid_quote", { date: "2026-10-11" })).more, false);
    await call("kid-quotes", "add_quote", { kid: "🦊 Fox", text: "Clouds are sky pillows.", said_on: "2025-07-01" });
    assert.equal((await call("kid-quotes", "widget_kid_quote", { date: "2026-10-11" })).more, true);
  });
});
