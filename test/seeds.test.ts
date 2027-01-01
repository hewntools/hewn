// SPDX-License-Identifier: AGPL-3.0-or-later
// The example tools in seeds/ do what they say. That each installs through the full validation (manifest, bundle,
// contracts, migrations, their own test cases, its page and widgets drawn in a browser): official-install.test.ts.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, mock, test } from "node:test";
import { type Agent, SCOPES, USER } from "@hewntools/core/auth.ts";
import { listingSecretProblems, packBundle, readSample, scanFiles, suggestedScheduleProblems, unpackBundle } from "@hewntools/core/bundle.ts";
import { text } from "@hewntools/core/files.ts";
import { writeConfig } from "@hewntools/cli/config.ts";
import { readShelf } from "@hewntools/cli/shelf.ts";
import { toAppNames } from "@hewntools/core/manifest-names.ts";
import { BLUR_PAD, widgetData as auroraWidget } from "../seeds/aurora-watch/src/widget.ts";
import { operations as dailyBrief } from "../seeds/daily-brief/src/index.ts";
import { modelTrouble } from "../seeds/gift-ideas/src/index.ts";
import { becauseOf, whyNotSent } from "../seeds/daily-brief/src/index.ts";
import { installFrom, setup } from "./helpers.ts";

/**
 * An owner's zone whose today is never UTC's today, and at least an hour from its own midnight while a test runs:
 * sample data and the owner's own calls count days in it alike, whatever the machine's zone and the date (#834).
 */
const awayFromUtc = () => (new Date().getUTCHours() <= 10 ? "Etc/GMT+12" : "Etc/GMT-14");

const SEEDS = resolve(import.meta.dirname, "../seeds");
/** A Hewn that reaches model providers (an empty model list): enough for a tool that needs a model to be ready. */
const reachesModels = () => setup({ modelFetch: async () => new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } }) });

describe("seeds", () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => (t = setup()));
  afterEach(() => t.cleanup());
  const call = async (capabilityId: string, operation: string, input: Record<string, unknown> = {}) =>
    (await t.platform.invoke(USER, { capabilityId, operation, input })).result as any;
  /** A tool without sample data: the calls its pictures are made from (.hub/shots.json), in order. */
  const shots = async (id: string) => {
    for (const c of JSON.parse(readFileSync(join(SEEDS, id, ".hub", "shots.json"), "utf8")) as { operation: string; input?: Record<string, unknown> }[]) await call(id, c.operation, c.input ?? {});
  };

  // Each one installing fresh, with its check in a browser: official-install.test.ts.

  test("Daily Brief finds its own id in its page's address: /apps/<id>/, or /tools/<id>/ through 0.5.x (#997)", () => {
    // Its Allowed link goes to its own Info, so a Daily Brief installed under another id links to that one.
    const app = readFileSync(join(SEEDS, "daily-brief", "ui", "app.js"), "utf8");
    const line = /const SELF = (\/.+\/)\.exec\(location\.pathname\)\?\.\[1\] \?\? "daily-brief";/.exec(app);
    assert.ok(line, "the line that reads it");
    const self = (path: string) => new Function(`return ${line[1]}`)().exec(path)?.[1] ?? "daily-brief";
    assert.deepEqual(["/apps/our-brief/", "/tools/our-brief/", "/apps/our-brief/index.html", "/", "/c/our-brief/"].map(self), ["our-brief", "our-brief", "our-brief", "daily-brief", "daily-brief"]);
  });

  test("no old names in an Official App: app.json alone, requires.apps, no kind \"capability\" (#997)", () => {
    for (const t of readShelf(SEEDS).tools) {
      assert.deepEqual(Object.keys(t.files).filter((p) => p === "app.json" || p === "capability.json"), ["app.json"], t.id);
      const m = JSON.parse(text(t.files["app.json"]));
      assert.ok(!("capabilities" in (m.requires ?? {})), `${t.id}: requires.capabilities`);
      assert.notEqual(m.kind, "capability", t.id);
      // What Hewn itself moves an app over by finds nothing left to move.
      assert.equal(toAppNames(t.files), null, t.id);
    }
  });

  test("the Official shelf: each tool on it has sample data, Hewn's reading and a screen (a connection has neither; Get started no sample); .hub/ never enters a version", () => {
    const shelf = readShelf(SEEDS);
    assert.ok(shelf.tools.length >= 14, shelf.tools.map((t) => t.id).join());
    for (const t of shelf.tools) {
      // A connection has no screen and no data of its own: it shares without sample data, and its card shows its icon.
      const connection = JSON.parse(text(t.files["app.json"])).kind === "connection";
      // Get started has none either: its data is where the owner is in it, and a sample would open it halfway through.
      // Every other one has some, offered unticked on its install sheet (#844).
      const unsampled = ["get-started"];
      assert.equal(!!readSample(t.files)?.length, !connection && !unsampled.includes(t.id), `${t.id}: sample data`);
      assert.ok(t.listing.line && t.listing.summary.message && t.listing.versions.length, `${t.id}: listing`);
      // Show opens the code at a finding's line: the file is the tool's, and the line is in it.
      for (const f of (t.listing.summary.findings ?? []).filter((f) => f.file)) assert.ok(t.files[f.file!] && text(t.files[f.file!]).split("\n").length >= (f.line ?? 1), `${t.id}: ${f.file}:${f.line}`);
      assert.equal(t.images.includes("screen"), !connection, `${t.id}: a screen`);
      // Each picture comes light and dark: the web client shows the one in its page's theme.
      for (const n of ["screen", "widget"]) assert.equal(t.images.includes(`${n}-dark`), t.images.includes(n), `${t.id}: ${n} and ${n}-dark`);
      assert.ok(!Object.keys(t.files).some((p) => p.startsWith(".hub/")), `${t.id}: .hub/ isn't the tool's`);
      assert.equal(scanFiles(t.files).filter((f) => f.kind !== "key").length, 0, `${t.id}: nothing personal-looking in it`);
    }
  });

  test("the Official shelf: a tool that needs one you don't have names it, on its card, its page and its install sheet, until you have it", async () => {
    // Each call with what it does and its description, from Official Apps' GitHub before you have it, from yours after.
    const desc = (name: string, v: number) => (JSON.parse(text(readShelf(SEEDS).tools.find((x) => x.id === "github")!.files["app.json"])).operations as { name: string; version: number; description: string }[]).find((o) => o.name === name && o.version === v)!.description;
    const GITHUB_READS = [{ kind: "read", description: desc("get_account", 1) }, { kind: "read", description: desc("list_issues", 1) }, { kind: "read", description: desc("get_issue", 2) }];
    const shelf = readShelf(SEEDS).tools;
    const card = (id: string) => t.platform.hubCards(USER, shelf).find((c) => c.id === id)!;
    assert.deepEqual([card("issue-tracker").kind, card("issue-tracker").missing, card("github").kind, card("habits").missing], ["capability", ["github"], "connection", []]);
    assert.deepEqual(t.platform.hubDetail(USER, shelf, "issue-tracker").missing, ["github"]);
    assert.deepEqual((await t.platform.hubStage(USER, shelf, "issue-tracker")).asks.tools, [{ id: "github", operations: ["get_account@1", "list_issues@1", "get_issue@2"], installed: false, effect: "read", ops: GITHUB_READS }]);
    await installFrom(t.platform, join(SEEDS, "github"));
    assert.deepEqual(card("issue-tracker").missing, []);
    // Once you have GitHub, its pill says what the calls do: both only read.
    assert.deepEqual((await t.platform.hubStage(USER, shelf, "issue-tracker")).asks.tools[0], { id: "github", operations: ["get_account@1", "list_issues@1", "get_issue@2"], installed: true, effect: "read", ops: GITHUB_READS });
  });

  test("the Official shelf: a listing's suggested schedules pass the shelf's own check", () => {
    for (const x of readShelf(SEEDS).tools) assert.deepEqual(suggestedScheduleProblems(x.listing.schedules, JSON.parse(text(x.files["app.json"]))), [], x.id);
    const aurora = readShelf(SEEDS).tools.find((x) => x.id === "aurora-watch")!;
    assert.deepEqual(aurora.listing.schedules, [{ operation: "fetch_tonight", cadence: "daily 18:00", why: "so tonight is ready when you look" }]);
    assert.doesNotMatch(aurora.listing.summary.message, /add a schedule/, "the listing no longer says to add it by hand");
  });

  test("the shelf's own check refuses a suggested schedule for a destructive operation, one the tool doesn't have, a connection's sign-in, one that needs input, a bad or too frequent cadence, no reason, or an operation twice", () => {
    const m = JSON.parse(readFileSync(join(SEEDS, "aurora-watch", "app.json"), "utf8"));
    const s = (x: object) => ({ operation: "fetch_tonight", cadence: "daily 18:00", why: "so tonight is ready", ...x });
    const one = (x: object) => suggestedScheduleProblems([s(x)], m);
    assert.match(one({ operation: "set_place" }).join(), /set_place is destructive/);
    assert.match(one({ operation: "fetch_tomorrow" }).join(), /no such operation/);
    assert.match(one({ cadence: "now and then" }).join(), /cadence must be/);
    assert.match(one({ cadence: "* * * * *" }).join(), /at most every/);
    assert.match(one({ why: " " }).join(), /say why/);
    assert.match(suggestedScheduleProblems([s({}), s({ cadence: "daily 06:00" })], m).join(), /suggested twice/);
    assert.match(suggestedScheduleProblems(Array.from({ length: 6 }, () => s({})), m).join(), /at most 5/);
    assert.match(suggestedScheduleProblems([s({ operation: "connect" })], { kind: "connection", operations: [{ name: "connect", version: 1, sideEffect: "write" }] } as never).join(), /sign-in/);
    // It runs with {}: a write operation whose newest version needs a field can't be suggested.
    const add = (version: number, required: string[]) => ({ name: "add_note", version, sideEffect: "write", inputSchema: { type: "object", properties: { text: { type: "string" } }, required } });
    assert.match(suggestedScheduleProblems([s({ operation: "add_note" })], { operations: [add(1, []), add(2, ["text"])] } as never).join(), /add_note needs input/);
    assert.deepEqual(suggestedScheduleProblems([s({ operation: "add_note" })], { operations: [add(1, ["text"]), add(2, [])] } as never), []);
    assert.deepEqual(suggestedScheduleProblems(undefined, m), []);
  });

  test("Aurora Watch from the shelf: the install sheet offers its evening fetch; left on, it's set up once live and runs; turned off, no schedule exists", async () => {
    const shelf = readShelf(SEEDS).tools;
    const sheet = await t.platform.hubStage(USER, shelf, "aurora-watch");
    assert.deepEqual(sheet.schedules, [{ operation: "fetch_tonight", cadence: "daily 18:00", why: "so tonight is ready when you look" }]);
    // Only one the sheet showed is set up.
    await assert.rejects(t.platform.installBundle(USER, sheet.token, { name: "Aurora Watch", schedules: ["set_place"] }), /isn't one of the schedules it suggests/);
    const off = await t.platform.settle((await t.platform.installBundle(USER, sheet.token, { name: "Aurora Watch", schedules: [] })).buildId);
    assert.equal(off.status, "promoted", off.log.join("\n"));
    assert.deepEqual(t.platform.listSchedules(USER, "aurora-watch"), [], "turned off: none");

    const on = await t.platform.hubStage(USER, shelf, "aurora-watch");
    const done = await t.platform.settle((await t.platform.installBundle(USER, on.token, { name: "Aurora Watch 2", schedules: ["fetch_tonight"] })).buildId);
    assert.equal(done.status, "promoted", done.log.join("\n"));
    const [s, ...more] = t.platform.listSchedules(USER, "aurora-watch-2");
    assert.deepEqual([s.operation, s.cadence, s.status, s.createdBy, more.length], ["fetch_tonight", "daily 18:00", "active", USER.id, 0], "on Info › Schedules, as one the owner added");
    t.platform.approveGrants(USER, "aurora-watch-2");
    assert.deepEqual(await t.platform.runScheduleNow(USER, s.id), { ok: true, outcome: "ok" }, "it runs (no place yet: it fetches nothing)");
  });

  test("a file or a link suggests no schedules: its own sidecar can't, and none is set up", async () => {
    // Hewn's own file of it, schedules and all, handed in as a file.
    const hub = await t.platform.hubStage(USER, readShelf(SEEDS).tools, "aurora-watch");
    const { files, sidecar } = unpackBundle((await t.platform.blobs.get(`bundles/${hub.token}.zip`))!);
    assert.equal(sidecar.schedules?.length, 1);
    const sheet = await t.platform.stageBundle(USER, packBundle(files, sidecar), { from: "file" });
    assert.deepEqual(sheet.schedules, []);
    await assert.rejects(t.platform.installBundle(USER, sheet.token, { name: "Aurora Watch", schedules: ["fetch_tonight"] }), /suggests no schedules/);
  });

  test("Official Tools: every connection that asks for a secret shows it, in its listing's words, on its page and not its card; nothing else has one", () => {
    const shelf = readShelf(SEEDS).tools;
    for (const x of shelf) assert.deepEqual(listingSecretProblems(x.listing.secret, JSON.parse(text(x.files["app.json"]))), [], x.id);
    const keyed = shelf.filter((x) => x.listing.secret).map((x) => x.id).sort();
    assert.ok(["garmin", "github", "notion", "telegram", "todoist"].every((id) => keyed.includes(id)), keyed.join());
    // Its card no longer shows it (#675): the page and the install sheet do.
    assert.ok(!("secret" in t.platform.hubCards(USER, shelf).find((c) => c.id === "github")!));
    const page = t.platform.hubDetail(USER, shelf, "github");
    assert.equal(page.secretCard?.title, "GitHub secret (Token)");
    assert.ok(page.secretCard?.can.some((r) => r.what === "Write anything" && r.word === "none" && r.tone === "no"));
    assert.equal(t.platform.hubDetail(USER, shelf, "habits").secretCard, null);
  });

  test("Official Tools' own check refuses a secret on a tool that asks for none, a connection that asks for a secret with none, and a secret with a field missing or a link that isn't https", () => {
    const github = JSON.parse(readFileSync(join(SEEDS, "github", "app.json"), "utf8"));
    const habits = JSON.parse(readFileSync(join(SEEDS, "habits", "app.json"), "utf8"));
    const key = { title: "A token", kind: "Yours", can: [{ what: "Read", word: "read", tone: "yes" }], where: "https://example.com/new" };
    assert.deepEqual(listingSecretProblems(key, github), []);
    assert.match(listingSecretProblems(undefined, github).join(), /has no secret in its listing/);
    assert.match(listingSecretProblems(key, habits).join(), /only a connection that asks for a secret/);
    assert.match(listingSecretProblems({ ...key, title: " " }, github).join(), /secret\.title/);
    assert.match(listingSecretProblems({ ...key, where: "http://example.com" }, github).join(), /an https link/);
    assert.match(listingSecretProblems({ ...key, can: [] }, github).join(), /a row each/);
    assert.match(listingSecretProblems({ ...key, can: [{ what: "Read", word: "read", tone: "maybe" }] }, github).join(), /a tone/);
    assert.deepEqual(listingSecretProblems(undefined, habits), []);
  });

  test("macOS metadata files (._*, .DS_Store) are ignored, not refused", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hewn-appledouble-"));
    try {
      cpSync(join(SEEDS, "running-log"), dir, { recursive: true });
      for (const f of ["._app.json", "migrations/._001_init.sql", ".DS_Store", "src/.DS_Store"]) writeFileSync(join(dir, f), "\u0000\u0005\u0016\u0007Mac OS X");
      const r = await installFrom(t.platform, dir);
      assert.equal(r.status, "promoted");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("every Official App draws the loader's H the same way, upright: one list of pixels, read as [x, y] (follow-up to #834)", () => {
    const loaders = readdirSync(SEEDS).flatMap((seed) => {
      let app: string;
      try {
        app = readFileSync(join(SEEDS, seed, "ui/app.js"), "utf8");
      } catch {
        return [];
      }
      const line = app.split("\n").find((l) => l.includes("const LOADER ="));
      return line ? [[seed, line.trim()] as const] : [];
    });
    assert.ok(loaders.length >= 5, loaders.map(([s]) => s).join());
    for (const [seed, line] of loaders) assert.equal(line, loaders[0][1], seed);
    assert.match(loaders[0][1], /\.map\(\(\[x, y\]\) => `<rect x="\$\{x\}" y="\$\{y\}"/);
  });

  test("reading list: progress, finishing, the nightstand", async () => {
    await installFrom(t.platform, join(SEEDS, "reading-list"));
    t.platform.approveGrants(USER, "reading-list"); // its hosts, for covers (#689)
    const { bookId } = await call("reading-list", "add_book", { title: "Middlemarch", author: "George Eliot", pages: 880 });
    assert.deepEqual(await call("reading-list", "set_progress", { bookId, page: 440 }), { bookId, page: 440, percent: 50 });
    assert.equal((await call("reading-list", "list_books", { status: "reading" })).books.length, 1, "progress moves it to reading");
    const w = await call("reading-list", "widget_nightstand");
    // The widget is drawn by the tool: its operation returns the data its layout is filled with, and its plain words.
    assert.deepEqual(w.first, { title: "Middlemarch", author: "George Eliot", cloth: w.first.cloth, counted: true, percent: 50, page: 440, left: "440 pages to go", image: "" });
    assert.equal(w.text, "On the nightstand: Middlemarch by George Eliot, 50% read.");
    await call("reading-list", "finish_book", { bookId, rating: 5, date: "2026-10-19" });
    assert.deepEqual((await call("reading-list", "list_books", { status: "finished" })).books[0], {
      bookId, title: "Middlemarch", author: "George Eliot", status: "finished", pages: 880, page: 880, rating: 5, finishedOn: "2026-10-19",
    });
    await assert.rejects(call("reading-list", "set_progress", { bookId, page: 1 }), /already finished/);
  });

  test("gift ideas: a suggestion that fails says what to do about a missing key or a spent budget, and one plain line otherwise", () => {
    const log = mock.method(console, "log", () => {});
    try {
      assert.equal(modelTrouble(new Error("gift-ideas can't use a model: no Anthropic API key is set (Settings › AI › Models)")), "Suggestions need a model. Add its secret in Settings › AI › Models.");
      assert.equal(modelTrouble(new Error("gift-ideas can't use a model: x/y is no longer available; choose a replacement (Settings › AI › Models)")), "Suggestions need a model that's set up. Check it in Settings › AI › Models.");
      assert.equal(modelTrouble(new Error("model budget: this call could cost up to $0.0100, and gift-ideas has spent $1.00 of its $1.00 this month (raise it under Settings › AI › Models)")), "This month's model budget is spent. Raise it in Settings › AI › Models.");
      assert.equal(modelTrouble(new Error("model budget: gift-ideas has used 5 of its 5 Credits this month (raise it in the app's model settings)")), "This month's model budget is spent. Raise it in the app's model settings.");
      assert.equal(modelTrouble(new Error("the model isn't available in a preview")), "Suggestions aren't available in a preview.");
      assert.equal(modelTrouble(new Error("model provider anthropic: 529 overloaded")), "Couldn't get suggestions right now. Try again in a moment.");
    } finally {
      log.mock.restore();
    }
  });

  test("running log: deleting a run takes it out of the list and the summary; the other run stays", async () => {
    await installFrom(t.platform, join(SEEDS, "running-log"));
    const { runId } = await call("running-log", "record_run", { distanceKm: 5, durationSeconds: 1680, date: "2026-10-01" });
    await call("running-log", "record_run", { distanceKm: 10, durationSeconds: 3300, date: "2026-10-03" });
    assert.equal((await call("running-log", "get_summary")).runCount, 2);
    const deleted = await call("running-log", "delete_run", { runId });
    assert.deepEqual([deleted.deleted, deleted.runId, deleted.run.runId, deleted.run.distanceKm, deleted.run.date, "garminId" in deleted.run], [true, runId, runId, 5, "2026-10-01", false]);
    const summary = await call("running-log", "get_summary");
    assert.equal(summary.runCount, 1);
    assert.equal(summary.totalDistanceKm, 10);
    assert.deepEqual((await call("running-log", "list_runs")).runs.map((r: { runId: string; distanceKm: number }) => r.distanceKm), [10]);
    await assert.rejects(call("running-log", "delete_run", { runId }), "a run deleted once can't be deleted again");
    // Undo puts it back as it was, with its id.
    assert.deepEqual(await call("running-log", "restore_run", { run: deleted.run }), { runId });
    assert.deepEqual((await call("running-log", "list_runs")).runs.map((r: { runId: string }) => r.runId)[0], runId);
    await assert.rejects(call("running-log", "restore_run", { run: deleted.run }), / failed: That run is already in the log\.$/);
  });

  test("running log without Garmin: it works as before, and runs can't come in from Garmin until it's connected", async () => {
    await installFrom(t.platform, join(SEEDS, "running-log"));
    const r = await call("running-log", "import_runs");
    assert.deepEqual([r.added, r.matched, r.problem], [0, 0, "Connect Garmin to bring in your runs."]);
    assert.deepEqual(await t.platform.recentFailures(USER, "running-log"), [], "the owner's to fix, not the app's: no failure, no Ask builder to fix");
    assert.deepEqual(await call("running-log", "garmin_status"), { connected: false, lastImportAt: null });
    await call("running-log", "record_run", { distanceKm: 5, durationSeconds: 1680, date: "2026-10-01" });
    assert.deepEqual((await call("running-log", "list_runs")).runs.map((r: object) => "fromGarmin" in r), [false]);
  });

  describe("running log's week on Home", () => {
    const pad = (n: number) => String(n).padStart(2, "0");
    const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const now = new Date();
    const todayIndex = (now.getDay() + 6) % 7;
    const monday = iso(new Date(now.getFullYear(), now.getMonth(), now.getDate() - todayIndex));
    const lastSunday = iso(new Date(now.getFullYear(), now.getMonth(), now.getDate() - todayIndex - 1));

    test("an empty week: no runs this week, seven empty days, today marked, and no last run", async () => {
      await installFrom(t.platform, join(SEEDS, "running-log"));
      const w = await call("running-log", "widget_week");
      assert.deepEqual([w.count, w.km, w.text, w.last], [0, "0.0", "No runs this week.", null]);
      assert.deepEqual(w.days.map((d: { letter: string }) => d.letter).join(""), "MTWTFSS");
      assert.deepEqual(w.days.map((d: { run: boolean; h: number }) => [d.run, d.h]), Array(7).fill([false, 0]));
      assert.deepEqual(w.days.map((d: { today: boolean }) => d.today), Array.from({ length: 7 }, (_, i) => i === todayIndex));
    });

    test("a week with runs: its km and runs, a bar a day in proportion to the longest day, and the last run's distance and pace", async () => {
      await installFrom(t.platform, join(SEEDS, "running-log"));
      await call("running-log", "record_run", { distanceKm: 10, durationSeconds: 3000, date: lastSunday });
      await call("running-log", "record_run", { distanceKm: 4, durationSeconds: 1400, date: monday });
      await call("running-log", "record_run", { distanceKm: 7.3, durationSeconds: 2365 });
      const w = await call("running-log", "widget_week");
      assert.deepEqual([w.count, w.km, w.runs], [2, "11.3", "2 runs"], "last week's run isn't this week's");
      assert.deepEqual(w.last, { km: "7.3", pace: "5:24" });
      assert.equal(w.text, "This week: 11.3 km in 2 runs. Last run 7.3 km today.");
      const h = w.days.map((d: { h: number }) => d.h);
      if (todayIndex === 0) assert.deepEqual(h, [100, 0, 0, 0, 0, 0, 0]);
      else assert.deepEqual([h[0], h[todayIndex], h.filter((x: number) => x === 0).length], [55, 100, 5]);
      assert.equal(w.days[todayIndex].today, true);
    });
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

  /** A night at a place, as fetch_tonight stores it: Kp and cloud the same all night. */
  const auroraNight = (night: string, kp: number, moon = 0.57) => {
    const t0 = Date.parse(`${night}T15:00:00Z`);
    const slots = Array.from({ length: 6 }, (_, i) => new Date(t0 + i * 3 * 3_600_000).toISOString());
    return {
      night_date: night, fetched_at: `${night}T15:00:00Z`, dark_start: `${night}T14:37:00Z`, dark_end: new Date(t0 + 16 * 3_600_000).toISOString(),
      kp_max: kp, kp_slots: slots.map((time) => ({ time, kp })), cloud_avg_pct: 40, cloud_slots: slots.map((time) => ({ time, pct: 40 })),
      rating: "good" as const, reason: "", best_hour: null, moon_brightness: moon, moon_label: "moon", verdict: "Worth a look",
    };
  };

  test("aurora watch: on nights the curtains run tall at the right edge, they slope down into the icon corner, with no dark square left beside it", () => {
    // Under the icon's column the rays stop below the corner. Rays just left of it once ran up to the top edge, which
    // left a square of bare sky beside the icon on such nights. Now the tallest a ray reaches falls off gently toward
    // the column: a ray d px left of it ends at most 1.6 × d px above the corner's bottom edge (36 px, plus the blur).
    // The curtains are drawn from the night and the place (the moon doesn't change them), so many of both are drawn.
    const places = [
      { name: "Tromsø", latitude: 69.65, longitude: 18.96, timezone: "Europe/Oslo" },
      { name: "Abisko", latitude: 68.35, longitude: 18.83, timezone: "Europe/Stockholm" },
      { name: "Fairbanks", latitude: 64.84, longitude: -147.72, timezone: "America/Anchorage" },
    ];
    let near = 0;
    for (let day = 0; day < 20; day++) {
      const night = new Date(Date.parse("2026-12-10T00:00:00Z") + day * 86_400_000).toISOString().slice(0, 10);
      for (const place of places) {
        for (const kp of [2, 3.67, 6, 9]) {
          const w = auroraWidget(place, auroraNight(night, kp), Date.parse(`${night}T16:00:00Z`)) as any;
          for (const key of ["x", "s", "m", "l"]) {
            const sky = w[key];
            const column = sky.w - 36 - BLUR_PAD.curtains;
            const floor = 36 + BLUR_PAD.curtains;
            for (const c of sky.curtains) {
              for (const [, x, top, width] of c.d.matchAll(/M([\d.-]+) ([\d.-]+)h([\d.-]+)V/g)) {
                const d = column - (Number(x) + Number(width));
                if (d < 0 || d > 60) continue;
                assert.ok(Number(top) >= floor - 1.6 * d, `${night} ${place.name} Kp ${kp} ${key}: a ray ${d.toFixed(1)} px left of the icon's column reaches ${top}, a wall beside the corner`);
                if (d < 24) near++;
              }
            }
          }
        }
      }
    }
    assert.ok(near > 1000, "rays run close beside the corner on these nights, so the check above means something");
  });

  test("aurora watch: easing the curtains into the corner moves nothing else in the sky", async () => {
    // Stars, the moon, clouds, hills and the cabin come from the same random source as the curtains, after them or
    // before. These are what Aurora Watch 6 drew on these nights, every size: the curtains' change must leave them be.
    // 2026-01-01 at Kp 2 has a strip ray that only the slope cuts too short to draw.
    const { createHash } = await import("node:crypto");
    const place = { name: "Tromsø", latitude: 69.65, longitude: 18.96, timezone: "Europe/Oslo" };
    const drawn: [string, number, string][] = [
      ["2026-01-01", 2, "730f5919fc06 57d18201bc4d 108fa84c82e1 31f35c0e385d"],
      ["2026-12-10", 2, "bb0b1f970226 1a843c9cb9a4 547eff1d57f2 7ee51c039ec4"],
      ["2026-12-10", 9, "b5d9c516742b 1a843c9cb9a4 547eff1d57f2 7ee51c039ec4"],
    ];
    for (const [night, kp, want] of drawn) {
      const w = auroraWidget(place, auroraNight(night, kp), Date.parse(`${night}T16:00:00Z`)) as any;
      const rest = (sky: any) => JSON.stringify({ stars: sky.stars, moon: sky.moon, clouds: sky.clouds, far: sky.far, near: sky.near, cabin: sky.cabin });
      const got = ["x", "s", "m", "l"].map((k) => createHash("sha256").update(rest(w[k])).digest("hex").slice(0, 12)).join(" ");
      assert.equal(got, want, `${night} Kp ${kp}: the sky beside the curtains (strip, small, medium, large)`);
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
    // Version 2 sends today as a date: its layout's <time>s write the day out (ABI 2.9).
    assert.match(w.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(w.axis.length, 7);
    // Version 1 names the day short at the small size: "Wednesday 23 Dec" doesn't fit beside the tool's icon.
    const v1 = (await t.platform.invoke(USER, { capabilityId: "habits", operation: "widget_today", operationVersion: 1, input: {} })).result as any;
    assert.match(v1.wd, /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)$/);
    assert.equal(v1.wd, v1.weekday.slice(0, 3));
    assert.match(w.text, /: 0 of 1 habits done today\. Stretch: not yet\.$/);
    await call("habits", "check_in", { habitId: w.next.id });
    const after = await call("habits", "widget_today");
    assert.deepEqual([after.count, after.total, after.all, after.next], [1, 1, true, null]);
    // The next one is the first open habit, in the habits' order.
    const { habitId: read } = await call("habits", "add_habit", { name: "Read twenty pages daily" });
    await call("habits", "add_habit", { name: "Meditationwithoutanyspaces" });
    assert.deepEqual((await call("habits", "widget_today")).next, { id: read, name: "Read twenty pages daily" });
  });

  test("habits: rename keeps the check-ins; delete takes them with it; uncheck is a write, its @1 deprecated for it; the widget's done tick unchecks (#668)", async () => {
    await installFrom(t.platform, join(SEEDS, "habits"));
    const m = JSON.parse(readFileSync(join(SEEDS, "habits", "app.json"), "utf8"));
    const op = (name: string, version: number) => m.operations.find((o: { name: string; version: number }) => o.name === name && o.version === version);
    assert.deepEqual([op("undo_check_in", 2).sideEffect, op("undo_check_in", 1).deprecated.replacement, op("rename_habit", 1).sideEffect, op("delete_habit", 1).sideEffect], ["write", "undo_check_in@2", "write", "destructive"]);
    const { habitId } = await call("habits", "add_habit", { name: "Stretch" });
    const { habitId: walk } = await call("habits", "add_habit", { name: "Walk" });
    for (const date of ["2026-01-10", "2026-01-11", "2026-01-12"]) await call("habits", "check_in", { habitId, date });
    await call("habits", "check_in", { habitId: walk, date: "2026-01-12" });

    assert.deepEqual(await call("habits", "rename_habit", { habitId, name: "  Stretch ten minutes " }), { habitId, name: "Stretch ten minutes" });
    const day = (await call("habits", "get_day", { date: "2026-01-12" })).habits;
    assert.deepEqual(day.map((h: { name: string; streak: number }) => [h.name, h.streak]), [["Stretch ten minutes", 3], ["Walk", 1]]);
    await assert.rejects(t.platform.invoke(USER, { capabilityId: "habits", operation: "rename_habit", input: { habitId, name: "   " } }), /A habit needs a name\./);
    assert.equal((await call("habits", "get_history", { to: "2026-01-12", days: 7 })).habits[0].checkIns, 3);

    // Unchecking: @2 by default, @1 still answers the same.
    assert.deepEqual(await call("habits", "undo_check_in", { habitId, date: "2026-01-12" }), { undone: true });
    assert.deepEqual((await t.platform.invoke(USER, { capabilityId: "habits", operation: "undo_check_in", operationVersion: 1, input: { habitId, date: "2026-01-11" } })).result, { undone: true });
    assert.deepEqual((await call("habits", "get_history", { to: "2026-01-12", days: 7 })).habits[0].days, ["2026-01-10"]);
    // Checked in again, an undone day is back, and counts.
    await call("habits", "check_in", { habitId, date: "2026-01-12" });
    assert.deepEqual((await call("habits", "get_history", { to: "2026-01-12", days: 7 })).habits[0].days, ["2026-01-10", "2026-01-12"]);
    await call("habits", "undo_check_in", { habitId, date: "2026-01-12" });

    assert.deepEqual(await call("habits", "delete_habit", { habitId }), { deleted: true, habitId, name: "Stretch ten minutes", checkIns: 1 });
    assert.deepEqual((await call("habits", "get_history", { to: "2026-01-12", days: 7 })).habits.map((h: { name: string; days: string[] }) => [h.name, h.days]), [["Walk", ["2026-01-12"]]]);
    await assert.rejects(t.platform.invoke(USER, { capabilityId: "habits", operation: "delete_habit", input: { habitId } }), /no habit with id/);

    // The widget: an open tick checks in, a done one unchecks, in place (no tick opens the app).
    const layout = readFileSync(join(SEEDS, "habits", "ui", "widgets", "today.html"), "utf8");
    const ticks = [...layout.matchAll(/<span class="tick( on)?"([^>]*)>/g)];
    assert.ok(ticks.length >= 5);
    for (const [, on, attrs] of ticks) assert.match(attrs, on ? /data-run="undo_check_in@2"/ : /data-run="check_in@1"/);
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

  describe("github", () => {
    const TOKEN = "github_pat_11AAAAAAA0test0token0only";
    type Seen = { method: string; url: URL; auth: string | null; body: string };
    /** A fake api.github.com (and github.com): `answer` gives each request's response; every request is recorded. */
    const fakeGitHub = (answer: (url: URL, body: string, method: string) => Response) => {
      const seen: Seen[] = [];
      const real = globalThis.fetch;
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const req = new Request(input, init);
        const url = new URL(req.url);
        const body = req.method === "GET" ? "" : await req.text();
        seen.push({ method: req.method, url, auth: req.headers.get("authorization"), body });
        return answer(url, body, req.method);
      }) as typeof fetch;
      return { seen, restore: () => (globalThis.fetch = real) };
    };
    const issue = (number: number, extra: Record<string, unknown> = {}) => ({
      number, title: `Issue ${number}`, state: "open", state_reason: null, user: { login: "octo" }, body: "Text", labels: [{ name: "bug" }], milestone: { number: 3, title: "0.5.0", state: "open", due_on: null },
      comments: 0, created_at: "2026-12-01T10:00:00Z", updated_at: "2026-12-02T10:00:00Z", closed_at: null, html_url: `https://github.com/o/r/issues/${number}`, ...extra,
    });
    const connect = async () => {
      await installFrom(t.platform, join(SEEDS, "github"));
      t.platform.setSecret(USER, "github", "GITHUB_TOKEN", TOKEN);
      t.platform.approveGrants(USER, "github");
    };

    test("a connection that reads with its token; posting is create_issue alone, hitl, with the optional GitHub secret (Post) given to it and post_access", async () => {
      const m = JSON.parse(text(readShelf(SEEDS).tools.find((x) => x.id === "github")!.files["app.json"]));
      assert.equal(m.kind, "connection");
      assert.deepEqual(m.requires.hosts, ["api.github.com", "github.com"]);
      // post_access renews the GitHub secret (Post) and keeps the new one: a write, so no widget reaches it read-only and drops that.
      assert.deepEqual(m.operations.filter((o: { sideEffect: string }) => o.sideEffect !== "read").map((o: { name: string; sideEffect: string; hitl?: boolean }) => [o.name, o.sideEffect, !!o.hitl]), [["connect", "write", false], ["post_access", "write", false], ["create_issue", "write", true]]);
      const post = m.requires.secrets.find((x: { name: string }) => x.name === "GITHUB_POST");
      assert.deepEqual([post.optional, post.signIn, post.operations, post.label], [true, true, ["create_issue@1", "post_access@1"], "GitHub secret (Post)"]);
      assert.deepEqual(m.requires.secrets.find((x: { name: string }) => x.name === "GITHUB_TOKEN").operations, undefined, "the token is pasted, for every operation");
    });

    test("installing and checking the connection asks nothing of github.com: only the owner's Sign in starts a device sign-in", async () => {
      // Every request a call of its code makes, on this host (which doesn't hold back hosts as workerd does).
      const fake = fakeGitHub(() => Response.json({ device_code: "dev-code-0", user_code: "NOPE-NOPE", verification_uri: "https://github.com/login/device", expires_in: 899 }));
      try {
        // From Official Apps, as the owner does: the whole check runs, its schema fuzz too.
        const sheet = await t.platform.hubStage(USER, readShelf(SEEDS).tools, "github");
        const b = await t.platform.settle((await t.platform.installBundle(USER, sheet.token, { name: "GitHub" })).buildId);
        assert.equal(b.status, "promoted", b.log.join("\n"));
        assert.ok(b.log.some((l) => /connect@1 left out \(the sign-in step runs only when the owner signs in\)/.test(l)), b.log.join("\n"));
        t.platform.approveGrants(USER, "github");
        t.platform.setSecret(USER, "github", "GITHUB_TOKEN", TOKEN);
        // The connection's page: its health, read with the token on api.github.com.
        await t.platform.accounts(USER);
        assert.deepEqual(fake.seen.filter((x) => x.url.hostname === "github.com").map((x) => `${x.method} ${x.url.pathname}`), [], "nothing to github.com");
        await t.platform.connect(USER, "github", {});
        assert.deepEqual(fake.seen.filter((x) => x.url.hostname === "github.com").map((x) => `${x.method} ${x.url.pathname}`), ["POST /login/device/code"], "Sign in asks once");
      } finally {
        fake.restore();
      }
    });

    // The GitHub secret (Post): GitHub's device sign-in for the Hewn Feedback GitHub App, its client id public, no client secret.
    const CLIENT = "client_id=Iv23liRF15WCc6WT2HEB";
    const ACCESS = "ghu_access0token0for0posting0only01";
    const REFRESH = "ghr_refresh0token0for0posting0only0";
    const signedIn = (extra: Record<string, unknown> = {}) => Response.json({ access_token: ACCESS, expires_in: 28800, refresh_token: REFRESH, refresh_token_expires_in: 15897600, token_type: "bearer", scope: "", ...extra });
    const postSecret = () => JSON.parse(t.platform.secrets.get("github", "GITHUB_POST") ?? "null");

    test("signing in for posting: a code for GitHub's device page; Continue asks once each time, says when it's not used yet or ran out; used, the secret is kept", async () => {
      await connect();
      assert.equal(t.platform.readiness("github").ready, true, "ready without the GitHub secret (Post)");
      let token: () => Response = () => Response.json({ error: "authorization_pending" });
      const fake = fakeGitHub((url) => {
        if (url.href === "https://github.com/login/device/code") return Response.json({ device_code: "dev-code-1", user_code: "WDJB-MJHT", verification_uri: "https://github.com/login/device", expires_in: 899, interval: 5 });
        if (url.href === "https://github.com/login/oauth/access_token") return token();
        return Response.json({ message: "Not Found" }, { status: 404 });
      });
      try {
        const first = await t.platform.connect(USER, "github", {});
        assert.deepEqual([first.status, first.code, first.link], ["needs_input", "WDJB-MJHT", "https://github.com/login/device"]);
        assert.equal(fake.seen[0].body, CLIENT, "the client id alone");
        const pending = await t.platform.connect(USER, "github", { state: first.state });
        assert.deepEqual([pending.status, pending.message, pending.code], ["needs_input", "GitHub doesn't have the code yet.", "WDJB-MJHT"]);
        assert.equal(new URLSearchParams(fake.seen[1].body).get("grant_type"), "urn:ietf:params:oauth:grant-type:device_code");
        assert.equal(new URLSearchParams(fake.seen[1].body).get("device_code"), "dev-code-1");
        token = () => Response.json({ error: "slow_down", interval: 10 });
        assert.equal((await t.platform.connect(USER, "github", { state: first.state })).message, "GitHub doesn't have the code yet.");
        token = () => Response.json({ error: "expired_token" });
        assert.equal((await t.platform.connect(USER, "github", { state: first.state })).message, "The code ran out.");
        assert.equal(t.platform.secrets.get("github", "GITHUB_POST"), undefined);
        token = () => signedIn();
        assert.equal((await t.platform.connect(USER, "github", { state: first.state })).status, "connected");
        const kept = postSecret();
        assert.equal(kept.access_token, ACCESS);
        assert.equal(kept.refresh_token, REFRESH);
        assert.ok(typeof kept.expires_at === "number" && typeof kept.refresh_expires_at === "number", "times as numbers, never a string to look for");
        assert.ok(fake.seen.every((x) => !/client_secret/.test(x.body)), "never a client secret");
        assert.ok(fake.seen.every((x) => ["github.com"].includes(x.url.hostname)));
        assert.equal(t.platform.secrets.get("github", "GITHUB_TOKEN"), TOKEN, "the token stays as pasted");
      } finally {
        fake.restore();
      }
    });

    test("post_access renews the GitHub secret (Post) when it runs out soon, and keeps GitHub's new refresh token; whose account it is comes from GitHub", async () => {
      await connect();
      t.platform.setSecret(USER, "github", "GITHUB_POST", JSON.stringify({ access_token: "ghu_old0access0token0value000000001", refresh_token: "ghr_old0refresh0token0value00000001", expires_at: Date.now() + 60_000, refresh_expires_at: Date.now() + 86_400_000 }));
      const fake = fakeGitHub((url, body) => {
        if (url.href === "https://github.com/login/oauth/access_token") return new URLSearchParams(body).get("grant_type") === "refresh_token" ? signedIn() : Response.json({ error: "bad" });
        if (url.pathname === "/user") return Response.json({ login: "octo" });
        return Response.json({ message: "Not Found" }, { status: 404 });
      });
      try {
        const a = await call("github", "post_access");
        assert.deepEqual([a.ready, a.login], [true, "octo"]);
        assert.match(a.expires, /^\d{4}-/);
        const renew = new URLSearchParams(fake.seen[0].body);
        assert.deepEqual([renew.get("client_id"), renew.get("grant_type"), renew.get("refresh_token"), renew.get("client_secret")], ["Iv23liRF15WCc6WT2HEB", "refresh_token", "ghr_old0refresh0token0value00000001", null]);
        assert.deepEqual([postSecret().access_token, postSecret().refresh_token], [ACCESS, REFRESH], "renewed and kept");
        assert.equal(fake.seen[1].auth, `Bearer ${ACCESS}`);
        fake.seen.length = 0;
        await call("github", "post_access");
        assert.deepEqual(fake.seen.map((x) => x.url.pathname), ["/user"], "not due: no renewal");
        // The other GitHub operations aren't given it: get_account reads with the pasted token.
        await call("github", "get_account").catch(() => {});
        assert.ok(fake.seen.filter((x) => x.url.pathname === "/user").at(-1)!.auth === `Bearer ${TOKEN}`);
      } finally {
        fake.restore();
      }
    });

    test("post_access keeps a renewed GitHub secret (Post) when GitHub can't be asked whose it is after: the old refresh token no longer works, so the new one isn't lost", async () => {
      await connect();
      t.platform.setSecret(USER, "github", "GITHUB_POST", JSON.stringify({ access_token: "ghu_old0access0token0value000000001", refresh_token: "ghr_old0refresh0token0value00000001", expires_at: Date.now() + 60_000, refresh_expires_at: Date.now() + 86_400_000 }));
      let user: () => Response | Promise<Response> = () => Response.json({ message: "Server Error" }, { status: 502 });
      const fake = fakeGitHub((url, body) => {
        if (url.href === "https://github.com/login/oauth/access_token") return new URLSearchParams(body).get("grant_type") === "refresh_token" ? signedIn() : Response.json({ error: "bad" });
        if (url.pathname === "/user") return user() as Response;
        return Response.json({ message: "Not Found" }, { status: 404 });
      });
      try {
        const a = await call("github", "post_access");
        assert.deepEqual([a.ready, a.login], [false, null]);
        assert.deepEqual([postSecret().access_token, postSecret().refresh_token], [ACCESS, REFRESH], "renewed and kept, though /user failed");
        // Not JSON, or the request failing outright: the same.
        t.platform.setSecret(USER, "github", "GITHUB_POST", JSON.stringify({ access_token: "ghu_old0access0token0value000000002", refresh_token: "ghr_old0refresh0token0value00000002", expires_at: Date.now() + 60_000, refresh_expires_at: Date.now() + 86_400_000 }));
        user = () => new Response("<html>", { status: 200 });
        assert.equal((await call("github", "post_access")).ready, false);
        assert.equal(postSecret().refresh_token, REFRESH);
        t.platform.setSecret(USER, "github", "GITHUB_POST", JSON.stringify({ access_token: "ghu_old0access0token0value000000003", refresh_token: "ghr_old0refresh0token0value00000003", expires_at: Date.now() + 60_000, refresh_expires_at: Date.now() + 86_400_000 }));
        user = () => Promise.reject(new TypeError("fetch failed"));
        assert.equal((await call("github", "post_access")).ready, false);
        assert.equal(postSecret().refresh_token, REFRESH);
      } finally {
        fake.restore();
      }
    });

    test("create_issue posts on hewntools/hewn with the GitHub secret (Post), never renewing it; GitHub's refusal is one plain line; without the secret it says to sign in", async () => {
      await connect();
      await assert.rejects(call("github", "create_issue", { repo: "hewntools/hewn", title: "Hi" }), /There's no GitHub secret \(Post\) yet\./);
      t.platform.setSecret(USER, "github", "GITHUB_POST", JSON.stringify({ access_token: ACCESS, refresh_token: REFRESH, expires_at: Date.now() - 1000, refresh_expires_at: null }));
      let answer = () => Response.json({ number: 812, html_url: "https://github.com/hewntools/hewn/issues/812", title: "Hi", user: { login: "octo" }, created_at: "2026-12-27T10:00:00Z" }, { status: 201 });
      const fake = fakeGitHub(() => answer());
      try {
        assert.deepEqual(await call("github", "create_issue", { repo: "hewntools/hewn", title: "Hi", body: "Text" }), { number: 812, url: "https://github.com/hewntools/hewn/issues/812", title: "Hi", author: "octo", created_at: "2026-12-27T10:00:00Z" });
        assert.deepEqual([fake.seen[0].method, fake.seen[0].url.href, fake.seen[0].auth, JSON.parse(fake.seen[0].body)], ["POST", "https://api.github.com/repos/hewntools/hewn/issues", `Bearer ${ACCESS}`, { title: "Hi", body: "Text" }]);
        assert.equal(fake.seen.length, 1, "no renewal");
        answer = () => Response.json({ message: "Bad credentials" }, { status: 401 });
        await assert.rejects(call("github", "create_issue", { repo: "hewntools/hewn", title: "Hi" }), / failed: GitHub refused the GitHub secret \(Post\)\.$/);
        await assert.rejects(call("github", "create_issue", { repo: "o/r", title: "Hi" }), /does not match create_issue@1 inputSchema/);
      } finally {
        fake.restore();
      }
    });

    test("lists issues (pull requests left out), only one person's, a page at a time; reads one with labels, milestone and comments, a pull request too; names the token's account", async () => {
      await connect();
      const fake = fakeGitHub((url) => {
        if (url.pathname === "/user") return Response.json({ login: "octo", name: "Octo Cat", html_url: "https://github.com/octo" }, { headers: { "github-authentication-token-expiration": "2027-03-01 00:00:00 UTC" } });
        if (url.pathname === "/repos/o/r/issues") return Response.json([issue(7), issue(6, { pull_request: {} }), issue(5)], { headers: { link: '<https://api.github.com/repositories/1/issues?state=all&page=3>; rel="next", <https://api.github.com/repositories/1/issues?page=9>; rel="last"' } });
        if (url.pathname === "/repos/o/r/issues/7") return Response.json(issue(7, { comments: 2, state: "closed", state_reason: "completed", closed_at: "2026-12-03T10:00:00Z" }));
        if (url.pathname === "/repos/o/r/issues/7/comments") return Response.json([1, 2].map((n) => ({ user: { login: `c${n}` }, body: `Comment ${n}`, created_at: "2026-12-02T10:00:00Z", html_url: `https://github.com/o/r/issues/7#c${n}` })));
        if (url.pathname === "/repos/o/r/issues/6") return Response.json(issue(6, { pull_request: { merged_at: "2026-12-03T10:00:00Z" }, state: "closed", closed_at: "2026-12-03T10:00:00Z" }));
        return Response.json({ message: "Not Found" }, { status: 404 });
      });
      try {
        assert.deepEqual(await call("github", "get_account"), { login: "octo", name: "Octo Cat", url: "https://github.com/octo", expires: "2027-03-01 00:00:00 UTC" });
        const list = await call("github", "list_issues", { repo: "o/r", state: "all", creator: "octo", page: 2 });
        assert.deepEqual(list.issues.map((i: { number: number }) => i.number), [7, 5]);
        assert.deepEqual(list.issues[0], { number: 7, title: "Issue 7", state: "open", author: "octo", labels: ["bug"], milestone: "0.5.0", comments: 0, created_at: "2026-12-01T10:00:00Z", updated_at: "2026-12-02T10:00:00Z", url: "https://github.com/o/r/issues/7" });
        assert.equal(list.next_page, 3);
        const asked = fake.seen.find((s) => s.url.pathname === "/repos/o/r/issues")!.url.searchParams;
        assert.deepEqual([asked.get("state"), asked.get("creator"), asked.get("page")], ["all", "octo", "2"]);
        const one = await call("github", "get_issue", { repo: "o/r", number: 7 });
        assert.deepEqual([one.state, one.state_reason, one.labels, one.milestone, one.comment_count], ["closed", "completed", ["bug"], { number: 3, title: "0.5.0", state: "open", due_on: null }, 2]);
        assert.deepEqual(one.comments.map((c: { author: string; body: string }) => `${c.author}: ${c.body}`), ["c1: Comment 1", "c2: Comment 2"]);
        assert.equal(one.pull_request, false);
        // A pull request reads like an issue; merged is why it was closed.
        const pr = await call("github", "get_issue", { repo: "o/r", number: 6 });
        assert.deepEqual([pr.number, pr.pull_request, pr.state, pr.state_reason], [6, true, "closed", "merged"]);
        await assert.rejects(call("github", "list_issues", { repo: "o/private" }), /isn't there, or the GitHub secret \(Token\) can't read it/);
        // Reading only: every request a GET to api.github.com, with the token.
        assert.ok(fake.seen.length >= 6);
        for (const s of fake.seen) assert.deepEqual([s.method, s.url.host, s.auth], ["GET", "api.github.com", `Bearer ${TOKEN}`]);
      } finally {
        fake.restore();
      }
    });

    test("an issue's comments come a hundred at a time, up to three pages; comment_count says how many it has", async () => {
      await connect();
      const fake = fakeGitHub((url) => {
        const [, , , , , number, comments] = url.pathname.split("/");
        const total = Number(number);
        if (!comments) return Response.json(issue(total, { comments: total }));
        const page = Number(url.searchParams.get("page"));
        const count = Math.max(0, Math.min(100, total - (page - 1) * 100));
        const more = page * 100 < total;
        const body = Array.from({ length: count }, (_, i) => ({ user: { login: "c" }, body: `Comment ${(page - 1) * 100 + i + 1}`, created_at: "2026-12-02T10:00:00Z", html_url: "https://github.com/o/r/issues/1#c" }));
        return Response.json(body, { headers: more ? { link: `<https://api.github.com/repositories/1/issues/${total}/comments?per_page=100&page=${page + 1}>; rel="next"` } : {} });
      });
      try {
        const pages = () => fake.seen.filter((s) => s.url.pathname.endsWith("/comments")).map((s) => s.url.searchParams.get("page"));
        const some = await call("github", "get_issue", { repo: "o/r", number: 250 });
        assert.deepEqual([some.comment_count, some.comments.length, some.comments.at(-1).body], [250, 250, "Comment 250"]);
        assert.deepEqual(pages(), ["1", "2", "3"], "the last page has no next");
        fake.seen.length = 0;
        const many = await call("github", "get_issue", { repo: "o/r", number: 450 });
        assert.deepEqual([many.comment_count, many.comments.length, many.comments.at(-1).body], [450, 300, "Comment 300"]);
        assert.deepEqual(pages(), ["1", "2", "3"], "it stops after three pages");
      } finally {
        fake.restore();
      }
    });

    test("Hewn's own refusal and GitHub's rate limit each say so", async () => {
      await connect();
      let answer = () => new Response("egress denied: api.github.com is not in this capability's approved hosts", { status: 403 });
      const fake = fakeGitHub(() => answer());
      try {
        await assert.rejects(call("github", "list_issues", { repo: "o/r" }), /failed: The request wasn't sent: api\.github\.com is not in this capability's approved hosts\.$/);
        answer = () => Response.json({ message: "API rate limit exceeded" }, { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Date.parse("2026-12-22T15:30:00Z") / 1000) } });
        await assert.rejects(call("github", "list_issues", { repo: "o/r" }), /The GitHub rate limit is used up( for \d+ more minutes?)?\./);
        answer = () => Response.json({ message: "Resource not accessible by personal access token" }, { status: 403 });
        await assert.rejects(call("github", "list_issues", { repo: "o/r" }), /GitHub answered 403 for The repository o\/r: Resource not accessible by personal access token\./);
      } finally {
        fake.restore();
      }
    });

    test("health on Connections: no token needs setup, with the token's description saying where to make one; connected names the account; a token GitHub refuses is expired, saying what to do", async () => {
      await installFrom(t.platform, join(SEEDS, "github"));
      t.platform.approveGrants(USER, "github");
      let status = 200;
      const fake = fakeGitHub(() => (status === 200 ? Response.json({ login: "octo" }) : Response.json({ message: "Bad credentials" }, { status })));
      const health = async () => {
        const { status, detail } = await t.platform.connectionHealth(USER, "github");
        return { status, detail };
      };
      try {
        assert.deepEqual(await health(), { status: "needs_setup", detail: "needs GITHUB_TOKEN" });
        // Where to make it is in its steps (ABI 2.9), which both setup sheets show above the paste box.
        const asked = JSON.parse(text(readShelf(SEEDS).tools.find((x) => x.id === "github")!.files["app.json"])).requires.secrets[0].steps as { text: string; link?: string }[];
        assert.equal(asked[0].link, "https://github.com/settings/personal-access-tokens/new");
        assert.match(asked.map((x) => x.text).join(" "), /Public repositories\..*Leave every permission off/);
        const said = JSON.parse(text(readShelf(SEEDS).tools.find((x) => x.id === "github")!.files["app.json"])).requires.secrets[0].description;
        assert.equal(said, "Made on GitHub with Public repositories and no permissions.");
        assert.equal(fake.seen.length, 0, "no token: nothing is sent");
        t.platform.setSecret(USER, "github", "GITHUB_TOKEN", TOKEN);
        assert.deepEqual(await health(), { status: "connected", detail: undefined });
        status = 401;
        const refused = await health();
        assert.equal(refused.status, "expired");
        assert.equal(refused.detail, "GitHub refused the GitHub secret (Token).", "no narration: the page has Replace…");
        await assert.rejects(call("github", "list_issues", { repo: "o/r" }), /GitHub refused the GitHub secret \(Token\)\./);
      } finally {
        fake.restore();
      }
    });

    test("health on Connections: a token two weeks or less from expiring says how many days it has left; one further off says nothing", async () => {
      await installFrom(t.platform, join(SEEDS, "github"));
      t.platform.approveGrants(USER, "github");
      t.platform.setSecret(USER, "github", "GITHUB_TOKEN", TOKEN);
      // GitHub's header: "2026-12-30 10:00:00 UTC".
      let expires = "";
      const fake = fakeGitHub(() => Response.json({ login: "octo" }, { headers: expires ? { "github-authentication-token-expiration": expires } : {} }));
      const inDays = (d: number) => new Date(Date.now() + d * 86_400_000 - 60_000).toISOString().replace("T", " ").slice(0, 19) + " UTC";
      const health = async () => {
        const { status, detail } = await t.platform.connectionHealth(USER, "github");
        return { status, detail };
      };
      try {
        assert.deepEqual(await health(), { status: "connected", detail: undefined }, "a token that never expires");
        expires = inDays(30);
        assert.deepEqual(await health(), { status: "connected", detail: undefined });
        expires = inDays(14);
        assert.deepEqual(await health(), { status: "connected", detail: "The secret expires in 14 days." });
        expires = inDays(3);
        assert.deepEqual(await health(), { status: "connected", detail: "The secret expires in 3 days." });
        expires = inDays(1);
        assert.deepEqual(await health(), { status: "connected", detail: "The secret expires within a day." });
      } finally {
        fake.restore();
      }
    });
    describe("Issue Tracker, through the GitHub connection", () => {
      const tracker = async () => {
        await installFrom(t.platform, join(SEEDS, "issue-tracker"));
        t.platform.approveGrants(USER, "issue-tracker");
      };

      test("sample data of your own (written for your copy) waits for the first refresh, with no fetch error (#533)", async () => {
        await connect();
        // The Official one comes without sample data; a copy with some (its pictures' three follows) replays them
        // before it may call GitHub.
        const dir = mkdtempSync(join(tmpdir(), "hewn-tracker-sample-"));
        try {
          cpSync(join(SEEDS, "issue-tracker"), dir, { recursive: true, filter: (src) => !src.includes("/.hub") });
          cpSync(join(SEEDS, "issue-tracker", ".hub", "shots.json"), join(dir, "sample", "calls.json"));
          await installFrom(t.platform, dir);
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
        t.platform.approveGrants(USER, "issue-tracker");
        await t.platform.startOver(USER, "issue-tracker", { confirm: "issue-tracker", sample: true });
        const { follows } = await call("issue-tracker", "list_follows");
        assert.equal(follows.length, 3, JSON.stringify(follows));
        assert.deepEqual(follows.map((f: { error: string | null; refreshed_at: string | null }) => [f.error, f.refreshed_at]), [[null, null], [null, null], [null, null]]);
        assert.deepEqual(follows.map((f: { sample?: string }) => f.sample), ["followed", "followed", "followed"], "the page says they're sample issues until GitHub is read");
        const w = await call("issue-tracker", "widget_attention");
        assert.deepEqual([w.unfetched, w.none, w.failed], [true, false, false], "the widget says nothing is fetched yet, not all caught up, and nothing failed");
        assert.equal(w.shown, "–", "no number before anything is fetched");
        assert.equal(w.text, "Issue Tracker: nothing fetched from GitHub yet. Open the app to fetch it.");
        assert.deepEqual((await call("issue-tracker", "brief_lines")).lines, [], "Daily Brief leaves sample follows out");
        // These are real repositories, followed with follow_repo: Refresh fetches them, and what it brings is sample data too.
        const fake = fakeGitHub((url) => (url.pathname.endsWith("/issues") ? Response.json([issue(1)]) : new Response("{}", { status: 404 })));
        try {
          await call("issue-tracker", "refresh");
        } finally {
          fake.restore();
        }
        const after = (await call("issue-tracker", "list_follows")).follows;
        assert.deepEqual(after.map((f: { error: string | null; refreshed_at: string | null }) => [f.error, !!f.refreshed_at]), [[null, true], [null, true], [null, true]], "fetched, no longer waiting");
        assert.deepEqual(await call("issue-tracker", "sample_rows"), { rows: 6 }, "3 follows and the issue each brought");
        assert.deepEqual(await call("issue-tracker", "remove_sample_data"), { removed: 6, follows: 3, issues: 3 });
      });

      test("sample data: made-up repositories aren't fetched, the made-up login isn't used, a note keeps an issue, and Remove takes the rest (#844)", async () => {
        await connect();
        await tracker();
        await t.platform.startOver(USER, "issue-tracker", { confirm: "issue-tracker", sample: true });
        assert.deepEqual(await call("issue-tracker", "sample_rows"), { rows: 10 }, "8 issues in 2 repositories");
        assert.equal((await call("issue-tracker", "needs_attention", {})).count, 4);
        assert.deepEqual((await call("issue-tracker", "brief_lines")).lines, [], "no made-up line for Daily Brief");
        assert.ok((await call("issue-tracker", "list_follows")).follows.every((f: { sample?: string }) => f.sample === "made_up"), "the page says they're sample issues");
        // A follow of the owner's: the refresh fetches it alone, and asks GitHub whose mentions count.
        await call("issue-tracker", "save_issues", { repo: "o/r", issues: [{ number: 1, title: "Mine", state: "open" }] });
        const fake = fakeGitHub((url) =>
          url.pathname === "/repos/o/r/issues" ? Response.json([issue(1, { comments: 1 })]) : url.pathname === "/user" ? Response.json({ login: "me-dev", html_url: "https://github.com/me-dev" }) : url.pathname === "/repos/o/r/issues/1" ? Response.json({ ...issue(1, { comments: 1 }) }) : Response.json([]),
        );
        try {
          const r = await call("issue-tracker", "refresh");
          assert.deepEqual(r.follows.map((f: { repo: string }) => f.repo), ["o/r"]);
          assert.ok(!fake.seen.some((x) => x.url.pathname.includes("acme")), "nothing asked of GitHub about acme");
          assert.ok(fake.seen.some((x) => x.url.pathname === "/user"), "the real login, not the made-up one");
        } finally {
          fake.restore();
        }
        const fl = (await call("issue-tracker", "list_follows")).follows;
        assert.ok(fl.every((f: { error: string | null }) => f.error === null), JSON.stringify(fl));
        assert.ok(fl.some((f: { sample?: string; refreshed_at: string | null }) => !f.sample && f.refreshed_at), "a real read, so the page stops saying they're sample issues");
        await call("issue-tracker", "set_note", { repo: "acme/garden-app", number: 15, priority: "high" });
        assert.deepEqual(await call("issue-tracker", "sample_rows"), { rows: 8 }, "not #15, nor the repository it is in");
        // Kept, but still made up: the daily brief, which goes to the owner's real chat, never names it.
        assert.doesNotMatch(JSON.stringify((await call("issue-tracker", "brief_lines")).lines), /garden-app/, "no made-up issue reaches Telegram");
        assert.deepEqual(await call("issue-tracker", "remove_sample_data"), { removed: 8, follows: 1, issues: 7 });
        const left = (await call("issue-tracker", "list_issues", { state: "all" })).issues.map((i: { repo: string; number: number }) => `${i.repo}#${i.number}`);
        assert.deepEqual(left.sort(), ["acme/garden-app#15", "o/r#1"]);
        // The repository #15 is in stays made up: a refresh still doesn't fetch it.
        const again = fakeGitHub(() => Response.json([]));
        try {
          await call("issue-tracker", "refresh");
          assert.ok(!again.seen.some((x) => x.url.pathname.includes("acme")));
        } finally {
          again.restore();
        }
      });

      test("follows a repository: its issues aren't new at first; a refresh tells new, closed, comments and labels apart, finds a mention and a reply after you, keeps your note, and only reads", async () => {
        await connect();
        await tracker();
        let round = 1;
        const later = new Date(Date.now() + 60_000).toISOString();
        const fake = fakeGitHub((url) => {
          if (url.pathname === "/repos/o/r/issues") return Response.json(round === 1 ? [issue(3, { comments: 1 }), issue(2), issue(1)] : [issue(4, { updated_at: "2026-12-06T10:00:00Z" }), issue(3, { comments: 4, labels: [{ name: "bug" }, { name: "confirmed" }], updated_at: "2026-12-05T10:00:00Z" }), issue(2, { pull_request: {} })]);
          if (url.pathname === "/repos/o/r/issues/1") return Response.json(issue(1, { state: "closed", state_reason: "not_planned", closed_at: "2026-12-04T10:00:00Z", updated_at: "2026-12-04T10:00:00Z" }));
          if (url.pathname === "/repos/o/r/issues/2") return Response.json(issue(2));
          // Needs you (#681): whose comments count, and the comments of the ones that changed.
          if (url.pathname === "/user") return Response.json({ login: "me-dev", html_url: "https://github.com/me-dev" });
          if (url.pathname === "/repos/o/r/issues/3") return Response.json(issue(3, { comments: 4, labels: [{ name: "bug" }, { name: "confirmed" }], updated_at: "2026-12-05T10:00:00Z" }));
          if (url.pathname === "/repos/o/r/issues/3/comments") {
            const c = (login: string, body: string, at: string) => ({ user: { login }, body, created_at: at, html_url: "https://github.com/o/r/issues/3#c" });
            // What came before the repository was followed doesn't count: Mira's reply comes after it.
            return Response.json([c("octo", "Seen it too.", "2026-12-02T10:00:00Z"), c("me-dev", "On it.", "2026-12-03T10:00:00Z"), c("github-actions[bot]", "Labelled.", later), c("mira", "Thanks!", later)]);
          }
          if (url.pathname === "/repos/o/r/issues/4") return Response.json(issue(4, { body: "@me-dev can you look?", created_at: later, updated_at: "2026-12-06T10:00:00Z" }));
          return new Response("[]", { status: 404 });
        });
        try {
          assert.deepEqual(await call("issue-tracker", "follow_repo", { repo: "O/R" }), { follows: [{ repo: "o/r", number: null, issues: 3, error: null }], changed: 0 });
          assert.deepEqual((await call("issue-tracker", "needs_attention")).count, 0);
          await call("issue-tracker", "set_note", { repo: "o/r", number: 2, priority: "high", note: "Mine." });

          round = 2;
          const r = await call("issue-tracker", "refresh");
          assert.deepEqual(r.follows, [{ repo: "o/r", number: null, issues: 2, error: null }]);
          const all = (await call("issue-tracker", "list_issues", { state: "all" })).issues as { number: number; state: string; changes: { kind: string; text: string }[]; priority: string | null; note: string }[];
          const by = (n: number) => all.find((i) => i.number === n)!;
          assert.deepEqual(by(4).changes, [{ kind: "new", text: "New" }]);
          assert.deepEqual(by(3).changes, [{ kind: "comments", text: "3 new comments" }, { kind: "labels", text: "Labelled confirmed" }]);
          assert.deepEqual(by(1).changes, [{ kind: "closed", text: "Closed as not planned" }]);
          // A pull request's number among the issues isn't news about the issue: #2 was read again, still open.
          assert.deepEqual([by(2).changes, by(2).priority, by(2).note], [[], "high", "Mine."]);

          const attention = await call("issue-tracker", "needs_attention");
          // #3: Mira replied after your comment (the bot doesn't count). #4: Octo mentioned you. #2 is marked high, and #1
          // closed: neither needs you.
          assert.deepEqual(attention.issues.map((i: { number: number; why: string }) => [i.number, i.why]), [[3, "Replied after you"], [4, "octo mentioned you"]]);
          assert.equal((await call("issue-tracker", "widget_attention")).count, 2);
          await call("issue-tracker", "mark_seen", { repo: "o/r" });
          assert.deepEqual((await call("issue-tracker", "needs_attention")).issues, []);

          assert.ok(fake.seen.length > 0);
          assert.deepEqual([...new Set(fake.seen.map((s) => `${s.method} ${s.url.host}`))], ["GET api.github.com"], "it only reads, and only GitHub's API");
          assert.ok(fake.seen.every((s) => s.auth === `Bearer ${TOKEN}`), "the token goes with the connection's requests");
        } finally {
          fake.restore();
        }
      });

      test("follows a pull request like an issue: its link is read, and merging it is news", async () => {
        await connect();
        await tracker();
        let merged = false;
        const fake = fakeGitHub((url) => {
          if (url.pathname === "/repos/o/r/issues/9") return Response.json(issue(9, merged ? { pull_request: { merged_at: "2026-12-05T10:00:00Z" }, state: "closed", closed_at: "2026-12-05T10:00:00Z" } : { pull_request: { merged_at: null } }));
          return new Response("[]", { status: 404 });
        });
        try {
          assert.deepEqual(await call("issue-tracker", "follow_issue", { repo: "o/r", number: 9 }), { follows: [{ repo: "o/r", number: 9, issues: 1, error: null }], changed: 0 });
          assert.deepEqual([(await call("issue-tracker", "get_issue", { repo: "o/r", number: 9 })).state], ["open"]);
          merged = true;
          await call("issue-tracker", "refresh");
          const one = await call("issue-tracker", "get_issue", { repo: "o/r", number: 9 });
          assert.deepEqual([one.state, one.state_reason, one.changes], ["closed", "merged", [{ kind: "closed", text: "Merged" }]]);
          assert.equal(one.pull_request, true);
          assert.deepEqual((await call("issue-tracker", "needs_attention")).issues, [], "merged, and nobody mentioned you: it doesn't need you");
        } finally {
          fake.restore();
        }
      });

      test("one issue followed: what was said before doesn't need you; a mention after it does", async () => {
        await connect();
        await tracker();
        let talk: unknown[] = [];
        const fake = fakeGitHub((url) => {
          if (url.pathname === "/user") return Response.json({ login: "me-dev", html_url: "https://github.com/me-dev" });
          if (url.pathname === "/repos/o/r/issues/5") return Response.json(issue(5, { user: { login: "octo" }, body: "@me-dev an old question", comments: talk.length }));
          if (url.pathname === "/repos/o/r/issues/5/comments") return Response.json(talk);
          return new Response("[]", { status: 404 });
        });
        try {
          await call("issue-tracker", "follow_issue", { repo: "o/r", number: 5 });
          assert.deepEqual((await call("issue-tracker", "needs_attention")).issues, [], "the mention in its body came before it was followed");
          talk = [{ user: { login: "octo" }, body: "@me-dev still there?", created_at: new Date(Date.now() + 60_000).toISOString(), html_url: "https://github.com/o/r/issues/5#c" }];
          await call("issue-tracker", "refresh");
          assert.deepEqual((await call("issue-tracker", "needs_attention")).issues.map((i: { number: number; why: string }) => [i.number, i.why]), [[5, "octo mentioned you"]]);
        } finally {
          fake.restore();
        }
      });

      test("a deleted issue goes without failing its repository; a list cut off reads nothing past it; the longest-unfetched comes first; a saved link isn't linked to", async () => {
        await connect();
        await tracker();
        let round = 1;
        // c/d has more open issues than three pages: every page says there's a next.
        const page = (url: URL) => Number(url.searchParams.get("page") ?? 1);
        const full = (url: URL, from: number) =>
          Response.json(Array.from({ length: 100 }, (_, k) => issue(from + (page(url) - 1) * 100 + k)), { headers: { link: `<https://api.github.com${url.pathname}?page=${page(url) + 1}>; rel="next"` } });
        const fake = fakeGitHub((url) => {
          if (url.pathname === "/user") return Response.json({ login: "me-dev", html_url: "https://github.com/me-dev" });
          if (url.pathname === "/repos/p/q/issues") return Response.json(round === 1 ? [issue(7), issue(8)] : [issue(7)]);
          if (url.pathname === "/repos/p/q/issues/8") return Response.json({ message: "This issue was deleted" }, { status: 410 });
          if (url.pathname === "/repos/c/d/issues") return full(url, round === 1 ? 1 : 101);
          return Response.json({ message: "Not Found" }, { status: 404 });
        });
        try {
          await call("issue-tracker", "follow_repo", { repo: "p/q" });
          await call("issue-tracker", "follow_repo", { repo: "c/d" });
          round = 2;
          fake.seen.length = 0;
          const r = await call("issue-tracker", "refresh");
          assert.equal(fake.seen[0].url.pathname, "/repos/p/q/issues", "p/q was fetched longest ago, so first (not c/d, first by name)");
          assert.deepEqual([r.follows, r.left], [[{ repo: "p/q", number: null, issues: 1, error: null }, { repo: "c/d", number: null, issues: 300, error: null }], 0]);
          assert.deepEqual((await call("issue-tracker", "list_issues", { repo: "p/q", state: "all" })).issues.map((i: { number: number }) => i.number), [7], "#8, deleted on GitHub, is gone");
          // (#101 on are in the list: their comments may be read. #1–#100 dropped out of it.)
          assert.deepEqual(fake.seen.filter((x) => Number(/^\/repos\/c\/d\/issues\/(\d+)$/.exec(x.url.pathname)?.[1] ?? 999) <= 100), [], "c/d's list was cut: none of the ones past it are read again");

          await call("issue-tracker", "save_issues", { repo: "o/r", issues: [{ number: 9, title: "Saved by an agent", state: "open", url: "javascript:alert(1)" }] });
          assert.equal((await call("issue-tracker", "get_issue", { repo: "o/r", number: 9 })).url, "https://github.com/o/r/issues/9");
        } finally {
          fake.restore();
        }
      });

      test("its pictures follow three real public repositories; Refresh fetches them like any follow, and what is there at first doesn't need you", async () => {
        await connect();
        await tracker();
        const open = new Map<string, unknown[]>([
          ["/repos/hewntools/hewn/issues", [issue(1, { title: "First" })]],
          ["/repos/cloudflare/workerd/issues", [issue(2, { title: "Second" })]],
          ["/repos/modelcontextprotocol/modelcontextprotocol/issues", []],
        ]);
        const fake = fakeGitHub((url) => {
          if (url.pathname === "/user") return Response.json({ login: "me-dev", html_url: "https://github.com/me-dev" });
          if (url.pathname === "/repos/hewntools/hewn/issues/3") return Response.json(issue(3, { title: "Since", body: "@me-dev a question" }));
          return open.has(url.pathname) ? Response.json(open.get(url.pathname)) : new Response("[]", { status: 404 });
        });
        try {
          await shots("issue-tracker");
          const follows = (await call("issue-tracker", "list_follows")).follows;
          assert.deepEqual(follows.map((f: { repo: string; error: string | null }) => [f.repo, f.error]), [["cloudflare/workerd", null], ["hewntools/hewn", null], ["modelcontextprotocol/modelcontextprotocol", null]]);
          assert.deepEqual((await call("issue-tracker", "needs_attention")).issues, [], "what is there when they're followed doesn't need you");
          // Refresh fetches them like any follow: a new issue that mentions you needs you.
          open.set("/repos/hewntools/hewn/issues", [issue(1, { title: "First" }), issue(3, { title: "Since" })]);
          const r = await call("issue-tracker", "refresh");
          assert.deepEqual([r.follows.length, r.changed], [3, 1]);
          const w = await call("issue-tracker", "widget_attention");
          assert.deepEqual([w.unfetched, w.shown, w.count], [false, "1", 1], "fetched: the widget is as before");
          assert.deepEqual((await call("issue-tracker", "needs_attention")).issues.map((i: { repo: string; number: number }) => `${i.repo}#${i.number}`), ["hewntools/hewn#3"]);
        } finally {
          fake.restore();
        }
      });

      test("before the connection has its token, a follow is kept and says why; a refresh once it has one brings the issues", async () => {
        await installFrom(t.platform, join(SEEDS, "github"));
        t.platform.approveGrants(USER, "github");
        await tracker();
        const fake = fakeGitHub((url) => Response.json(url.pathname === "/repos/o/r/issues/5" ? issue(5) : []));
        try {
          const first = await call("issue-tracker", "follow_issue", { repo: "o/r", number: 5 });
          assert.equal(first.follows[0].issues, 0);
          assert.equal(first.follows[0].error, "The GitHub connection isn't set up yet.");
          assert.equal(fake.seen.length, 0, "no token: nothing is sent");
          assert.match((await call("issue-tracker", "list_follows")).follows[0].error, /isn't set up yet/);
          assert.equal((await call("issue-tracker", "widget_attention")).failed, true);

          t.platform.setSecret(USER, "github", "GITHUB_TOKEN", TOKEN);
          const again = await call("issue-tracker", "refresh");
          assert.deepEqual(again.follows, [{ repo: "o/r", number: 5, issues: 1, error: null }]);
          // Its first fetch is where you start from: nothing in it is new.
          assert.deepEqual((await call("issue-tracker", "get_issue", { repo: "o/r", number: 5 })).changes, []);
        } finally {
          fake.restore();
        }
      });

      test("with the account unreadable, mentions aren't checked: the follow says so, and the widget says so, never All caught up", async () => {
        await connect();
        await tracker();
        await t.platform.startOver(USER, "issue-tracker", { confirm: "issue-tracker" });
        const fake = fakeGitHub((url) => {
          if (url.pathname === "/repos/u/x/issues") return Response.json([issue(1)]);
          if (url.pathname === "/user") return new Response("{}", { status: 500 });
          return new Response("[]", { status: 404 });
        });
        try {
          await call("issue-tracker", "follow_repo", { repo: "u/x" });
          const r = await call("issue-tracker", "refresh");
          const why = "Your GitHub account couldn't be read.";
          assert.deepEqual(r.follows, [{ repo: "u/x", number: null, issues: 1, error: why }]);
          const w = await call("issue-tracker", "widget_attention");
          assert.deepEqual([w.unread, w.none, w.shown], [true, false, "–"], "not All caught up, and no 0");
          assert.equal(w.text, "Issue Tracker: mentions and replies couldn't be checked.");
          assert.equal((await call("issue-tracker", "list_follows")).follows[0].unread, true, "the page can tell it apart from a fetch that failed");
          assert.equal((await call("issue-tracker", "brief_lines")).lines[0].text, "Issues: mentions and replies couldn't be checked.", "Daily Brief's line says so too");
          // The line kept before 0.5.0, with its step, still counts as mentions not checked.
          const db = new DatabaseSync(join(t.home.capabilities, "issue-tracker", "state.db"));
          db.prepare("UPDATE follows SET error = ?").run("Your GitHub account couldn't be read, so check the GitHub secret under Connections.");
          db.close();
          assert.equal((await call("issue-tracker", "list_follows")).follows[0].unread, true, "a line kept before is still unread");
          assert.equal((await call("issue-tracker", "widget_attention")).unread, true);
        } finally {
          fake.restore();
        }
      });

      test("a follow that fails keeps one plain line for why, never GitHub's minutes or the call's name", async () => {
        await connect();
        await tracker();
        let answer = () => Response.json({ message: "API rate limit exceeded" }, { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 1800) } });
        const fake = fakeGitHub(() => answer());
        try {
          const error = async () => (await call("issue-tracker", "refresh")).follows[0].error;
          assert.equal((await call("issue-tracker", "follow_repo", { repo: "o/r" })).follows[0].error, "GitHub is asking to wait a while before it's read again.");
          answer = () => Response.json({ message: "Bad credentials" }, { status: 401 });
          assert.equal(await error(), "GitHub refused the GitHub secret (Token).");
          answer = () => Response.json({ message: "Not Found" }, { status: 404 });
          assert.equal(await error(), "It isn't on GitHub, or the secret can't read it.");
          answer = () => Response.json({ message: "Resource not accessible by personal access token" }, { status: 403 });
          assert.equal(await error(), "GitHub didn't let the secret read it.");
          answer = () => Response.json({ message: "Server Error" }, { status: 500 });
          assert.equal(await error(), "GitHub couldn't be read.");
          assert.equal((await call("issue-tracker", "list_follows")).follows[0].error, "GitHub couldn't be read.");
        } finally {
          fake.restore();
        }
      });

      test("an issue numbered 401 or 403 is read by GitHub's answer, not by its number", async () => {
        await connect();
        await tracker();
        let answer = () => Response.json({ message: "Not Found" }, { status: 404 });
        const fake = fakeGitHub(() => answer());
        try {
          const follow = async (number: number) => (await call("issue-tracker", "follow_issue", { repo: "o/r", number })).follows[0].error;
          assert.equal(await follow(401), "It isn't on GitHub, or the secret can't read it.");
          answer = () => Response.json({ message: "Server Error" }, { status: 500 });
          assert.equal(await follow(403), "GitHub couldn't be read.");
          answer = () => Response.json({ message: "Resource not accessible by personal access token" }, { status: 403 });
          assert.equal(await follow(401), "GitHub didn't let the secret read it.");
        } finally {
          fake.restore();
        }
      });
    });

    describe("Hewn Feedback, with or without the GitHub connection (#394)", () => {
      const feedback = async () => {
        await installFrom(t.platform, join(SEEDS, "hewn-feedback"));
        t.platform.approveGrants(USER, "hewn-feedback");
      };

      test("it posts through create_issue alone, a hitl write, from post_issue, a hitl write; post_access may renew the GitHub secret (Post), a write; every other GitHub operation it may call reads; the connection is optional, and the shelf's card names it", async () => {
        const shelf = readShelf(SEEDS).tools;
        const m = JSON.parse(text(shelf.find((x) => x.id === "hewn-feedback")!.files["app.json"]));
        const gh = JSON.parse(text(shelf.find((x) => x.id === "github")!.files["app.json"]));
        assert.deepEqual(m.requires, { apps: [{ id: "github", operations: ["get_account@1", "list_issues@1", "get_issue@1", "post_access@1", "create_issue@1"], optional: true }] });
        for (const op of m.requires.apps[0].operations) {
          const o = gh.operations.find((x: { name: string; version: number }) => `${x.name}@${x.version}` === op);
          assert.deepEqual([o.sideEffect, !!o.hitl], op === "create_issue@1" ? ["write", true] : op === "post_access@1" ? ["write", false] : ["read", false], op);
        }
        assert.deepEqual(m.operations.filter((o: { hitl?: boolean }) => o.hitl).map((o: { name: string; sideEffect: string }) => [o.name, o.sideEffect]), [["post_issue", "write"]]);
        assert.equal(m.requires.hosts, undefined, "no requests of its own");
        const card = t.platform.hubCards(USER, shelf).find((c) => c.id === "hewn-feedback")!;
        assert.deepEqual([card.missing, card.worksWith], [[], ["github"]], "it installs without GitHub, and its card says it works with it");
      });

      test("its install sheet tags the GitHub row with the strongest kind of its calls, write, never hitl: hitl shows on operation rows", async () => {
        await installFrom(t.platform, join(SEEDS, "github"));
        const tools = (await t.platform.hubStage(USER, readShelf(SEEDS).tools, "hewn-feedback")).asks.tools;
        assert.deepEqual(tools.map((x) => [x.id, x.installed, x.effect]), [["github", true, "write"]]);
      });

      test("without the connection: drafts are written and their post link made; a refresh says GitHub is missing and changes nothing else", async () => {
        await feedback();
        const d = await call("hewn-feedback", "add_draft", { title: "Pin a tool", body: "First on Home." });
        assert.equal((await call("hewn-feedback", "post_link", { id: d.id })).url, "https://github.com/hewntools/hewn/issues/new?title=Pin%20a%20tool&body=First%20on%20Home.");
        const r = await call("hewn-feedback", "refresh");
        assert.deepEqual([r.github.status, r.github.error, r.issues], ["missing", null, 0]);
        const w = await call("hewn-feedback", "widget_feedback");
        assert.deepEqual([w.shown, w.missing, w.none, w.drafts], ["–", true, true, 1]);
        assert.equal(w.text, "Hewn Feedback: no issues on hewntools/hewn yet. 1 draft to post. Following issues needs the GitHub connection.");
      });

      test("with the connection before its token: not ready, and nothing is sent; with it, the account's issues on hewntools/hewn come, read only, and a posted draft is matched", async () => {
        await installFrom(t.platform, join(SEEDS, "github"));
        t.platform.approveGrants(USER, "github");
        await feedback();
        const fake = fakeGitHub((url) => {
          if (url.pathname === "/user") return Response.json({ login: "octo", name: "Octo Cat", html_url: "https://github.com/octo" });
          if (url.pathname === "/repos/hewntools/hewn/issues") return Response.json([issue(41, { title: "Pin a tool", user: { login: "octo" }, created_at: new Date().toISOString(), html_url: "https://evil.example/41" }), issue(40, { user: { login: "octo" } })]);
          return new Response("[]", { status: 404 });
        });
        try {
          const d = await call("hewn-feedback", "add_draft", { title: "Pin a tool", body: "First on Home." });
          await call("hewn-feedback", "mark_opened", { id: d.id });
          assert.equal((await call("hewn-feedback", "refresh")).github.status, "not_ready");
          assert.equal(fake.seen.length, 0, "no token: nothing is sent");

          t.platform.setSecret(USER, "github", "GITHUB_TOKEN", TOKEN);
          const r = await call("hewn-feedback", "refresh");
          assert.deepEqual([r.github.status, r.github.login, r.issues, r.matched], ["ok", "octo", 2, 1]);
          const list = fake.seen.find((x) => x.url.pathname === "/repos/hewntools/hewn/issues")!.url.searchParams;
          assert.deepEqual([list.get("creator"), list.get("state")], ["octo", "all"], "only the account's own issues, open and closed");
          assert.deepEqual(fake.seen.map((x) => x.method), fake.seen.map(() => "GET"), "it only reads");
          const all = await call("hewn-feedback", "list_feedback");
          assert.deepEqual(all.drafts, [], "the posted draft is its issue now");
          assert.deepEqual(all.issues.map((i: { number: number; draft: number | null; url: string }) => [i.number, i.draft, i.url]), [
            [41, d.id, "https://github.com/hewntools/hewn/issues/41"],
            [40, null, "https://github.com/hewntools/hewn/issues/40"],
          ], "links are built from the number, never GitHub's");
        } finally {
          fake.restore();
        }
      });

      /** GitHub with the token and the GitHub secret (Post); `login` names the account (a long one too). */
      const posting = async (login = "octo", post: () => Response = () => Response.json({ number: 812, html_url: "https://evil.example/812", title: "Pin a tool", user: { login }, created_at: new Date().toISOString() }, { status: 201 })) => {
        await connect();
        t.platform.setSecret(USER, "github", "GITHUB_POST", JSON.stringify({ access_token: ACCESS, refresh_token: REFRESH, expires_at: Date.now() + 3_600_000, refresh_expires_at: Date.now() + 86_400_000 }));
        await feedback();
        return fakeGitHub((url, _body, method) => {
          if (url.pathname === "/user") return Response.json({ login, name: null, html_url: `https://github.com/${login}` });
          if (url.pathname === "/repos/hewntools/hewn/issues") return method === "POST" ? post() : Response.json([]);
          return new Response("[]", { status: 404 });
        });
      };

      test("with the GitHub secret (Post): refresh says Post posts from here, as whom; post_issue makes the issue, the draft becomes it, and it heads the list", async () => {
        // A login of 16 characters or more isn't kept in the secret, so nothing that names it is withheld.
        const login = "octocat-with-a-long-name";
        const fake = await posting(login);
        try {
          const d = await call("hewn-feedback", "add_draft", { title: "Pin a tool", body: "First on Home." });
          assert.deepEqual((await call("hewn-feedback", "list_feedback")).post, { direct: false, login: null }, "not looked yet");
          await call("hewn-feedback", "refresh");
          assert.deepEqual((await call("hewn-feedback", "list_feedback")).post, { direct: true, login });
          await assert.rejects(call("hewn-feedback", "post_issue", { id: d.id, title: "Another title", body: "First on Home." }), / failed: The draft changed since, so look at it again, then post\.$/);
          // A body changed after the owner's yes doesn't post either: the call carries what was confirmed.
          await assert.rejects(call("hewn-feedback", "post_issue", { id: d.id, title: "Pin a tool", body: "Another body" }), / failed: The draft changed since, so look at it again, then post\.$/);
          assert.equal(fake.seen.filter((x) => x.method === "POST").length, 0, "nothing posted");
          const r = await call("hewn-feedback", "post_issue", { id: d.id, title: "Pin a tool", body: "First on Home." });
          assert.deepEqual([r.draft.issue, r.issue.number, r.issue.url, r.issue.author], [812, 812, "https://github.com/hewntools/hewn/issues/812", login], "the link built from the number");
          const sent = fake.seen.find((x) => x.method === "POST")!;
          assert.deepEqual([sent.auth, JSON.parse(sent.body)], [`Bearer ${ACCESS}`, { title: "Pin a tool", body: "First on Home." }]);
          const all = await call("hewn-feedback", "list_feedback");
          assert.deepEqual(all.drafts, []);
          assert.deepEqual([all.issues[0].number, all.issues[0].draft, all.issues[0].changes], [812, d.id, []], "the owner's own issue, nothing new on it");
          await assert.rejects(call("hewn-feedback", "post_issue", { id: d.id, title: "Pin a tool", body: "First on Home." }), /posted as #812 already/);
        } finally {
          fake.restore();
        }
      });

      test("without the GitHub secret (Post), post_issue says to sign in and Post opens GitHub's page; GitHub refusing the secret is one plain line", async () => {
        const fake = await posting("octo", () => Response.json({ message: "Bad credentials" }, { status: 401 }));
        try {
          const d = await call("hewn-feedback", "add_draft", { title: "Pin a tool", body: "First on Home." });
          await assert.rejects(call("hewn-feedback", "post_issue", { id: d.id, title: "Pin a tool", body: "First on Home." }), / failed: GitHub refused the GitHub secret \(Post\)\.$/);
          t.platform.deleteSecret(USER, "github", "GITHUB_POST");
          await call("hewn-feedback", "refresh");
          assert.deepEqual((await call("hewn-feedback", "list_feedback")).post, { direct: false, login: null });
          await assert.rejects(call("hewn-feedback", "post_issue", { id: d.id, title: "Pin a tool", body: "First on Home." }), / failed: Posting from here needs the GitHub secret \(Post\)\.$/);
          assert.equal((await call("hewn-feedback", "post_link", { id: d.id })).url, "https://github.com/hewntools/hewn/issues/new?title=Pin%20a%20tool&body=First%20on%20Home.");
          assert.ok(!fake.seen.some((x) => x.method === "POST" && x.auth !== `Bearer ${ACCESS}`), "the token never posts");
        } finally {
          fake.restore();
        }
      });

      test("an agent's post waits for the owner each time; allowed after it stopped waiting, the allow posts it through create_issue without asking again, and the draft is posted (#823)", async () => {
        const fake = await posting();
        t.platform.confirmWaitMs = 200;
        try {
          const d = await call("hewn-feedback", "add_draft", { title: "Pin a tool", body: "" });
          const agent = (input: unknown) => t.platform.invoke(t.claude, { capabilityId: "hewn-feedback", operation: "post_issue", input });
          await assert.rejects(agent({ id: d.id, title: "Pin a tool", body: "" }), (e: any) => e.code === "awaiting_confirmation");
          assert.equal(fake.seen.filter((x) => x.method === "POST").length, 0, "nothing posted");
          const [c] = t.platform.confirmations(USER);
          assert.deepEqual([c.operation, c.confirm], ["post_issue@1", { title: "Post issue on hewntools/hewn?", summary: "“Pin a tool”", action: "Post" }]);
          const ran = await t.platform.decideConfirmation(USER, c.id, true).ran;
          assert.equal(ran?.error, undefined, String(ran?.error?.message));
          assert.equal((ran!.result as { issue: { number: number } }).issue.number, 812);
          assert.equal(t.platform.confirmations(USER).length, 0, "one ask");
          assert.equal(fake.seen.filter((x) => x.method === "POST").length, 1, "posted once");
          // The draft is posted: it's its issue now. The agent's call again gets the result of the post, posting nothing
          // more, and the one after that waits again (#845).
          assert.equal((await call("hewn-feedback", "list_feedback")).drafts.some((x: { id: number }) => x.id === d.id), false, "the draft is its issue now");
          assert.equal(((await agent({ id: d.id, title: "Pin a tool", body: "" })).result as { issue: { number: number } }).issue.number, 812);
          assert.equal(fake.seen.filter((x) => x.method === "POST").length, 1, "still posted once");
          await assert.rejects(agent({ id: d.id, title: "Pin a tool", body: "" }), (e: any) => e.code === "awaiting_confirmation", "a call after that waits again");
          await assert.rejects(t.platform.invoke(t.claude, { capabilityId: "github", operation: "create_issue", input: { repo: "hewntools/hewn", title: "Direct" } }), (e: any) => e.code === "awaiting_confirmation");
        } finally {
          fake.restore();
        }
      });

      test("a draft never opened from here says nothing of GitHub, yet once posted it's picked up as its issue; an issue older than the draft isn't it (#669)", async () => {
        await installFrom(t.platform, join(SEEDS, "github"));
        t.platform.setSecret(USER, "github", "GITHUB_TOKEN", TOKEN);
        t.platform.approveGrants(USER, "github");
        await feedback();
        let issues: unknown[] = [];
        const fake = fakeGitHub((url) => {
          if (url.pathname === "/user") return Response.json({ login: "octo", name: "Octo Cat", html_url: "https://github.com/octo" });
          if (url.pathname === "/repos/hewntools/hewn/issues") return Response.json(issues);
          return new Response("[]", { status: 404 });
        });
        try {
          // An issue with the same title, opened long before the draft: not the one it was posted as.
          issues = [issue(30, { title: "Pin a tool", created_at: "2026-01-01T10:00:00Z" })];
          const d = await call("hewn-feedback", "add_draft", { title: "Pin a tool", body: "First on Home." });
          assert.equal(d.opened_at, null, "written, not opened");
          assert.equal((await call("hewn-feedback", "refresh")).matched, 0);
          assert.deepEqual((await call("hewn-feedback", "list_feedback")).drafts.map((x: { id: number; opened_at: string | null }) => [x.id, x.opened_at]), [[d.id, null]]);
          // Posted from somewhere else (its GitHub page never opened from here): picked up on the next read.
          issues = [issue(42, { title: "Pin a tool", created_at: new Date(Date.now() + 1000).toISOString() }), ...issues];
          assert.equal((await call("hewn-feedback", "refresh")).matched, 1);
          const all = await call("hewn-feedback", "list_feedback");
          assert.deepEqual(all.drafts, [], "the posted draft is its issue now");
          assert.deepEqual(all.issues.map((i: { number: number; draft: number | null }) => [i.number, i.draft]), [[42, d.id], [30, null]]);
        } finally {
          fake.restore();
        }
      });

      test("the widget's marks tell a closed issue from one closed as not planned, as the page does (#683)", async () => {
        await installFrom(t.platform, join(SEEDS, "github"));
        t.platform.setSecret(USER, "github", "GITHUB_TOKEN", TOKEN);
        t.platform.approveGrants(USER, "github");
        await feedback();
        let issues = [issue(3), issue(2), issue(1)];
        const fake = fakeGitHub((url) => {
          if (url.pathname === "/user") return Response.json({ login: "octo", name: "Octo Cat", html_url: "https://github.com/octo" });
          if (url.pathname === "/repos/hewntools/hewn/issues") return Response.json(issues);
          // One just closed is read by itself: that's where why it closed comes from.
          const one = url.pathname.match(/^\/repos\/hewntools\/hewn\/issues\/(\d+)$/);
          const found = one && issues.find((i) => i.number === Number(one[1]));
          return found ? Response.json(found) : new Response("[]", { status: 404 });
        });
        try {
          await call("hewn-feedback", "refresh");
          issues = [
            issue(3),
            issue(2, { state: "closed", state_reason: "completed", closed_at: "2026-12-04T10:00:00Z", updated_at: "2026-12-04T10:00:00Z" }),
            issue(1, { state: "closed", state_reason: "not_planned", closed_at: "2026-12-03T10:00:00Z", updated_at: "2026-12-03T10:00:00Z" }),
          ];
          await call("hewn-feedback", "refresh");
          const w = await call("hewn-feedback", "widget_feedback");
          assert.deepEqual(w.dots.map((d: { k: string }) => d.k), ["open", "closed", "closed np"]);
        } finally {
          fake.restore();
        }
      });

      test("a draft written again (Undo) keeps when it was first written, never a time to come", async () => {
        await feedback();
        const back = await call("hewn-feedback", "add_draft", { title: "Pin an app", body: "", created_at: "2026-12-20T09:00:00.000Z" });
        assert.equal(back.created_at, "2026-12-20T09:00:00.000Z");
        const ahead = await call("hewn-feedback", "add_draft", { title: "Later", body: "", created_at: "2099-01-01T00:00:00.000Z" });
        assert.ok(Date.parse(ahead.created_at) <= Date.now(), "a time to come is now");
      });

      test("GitHub saying no is one plain line: a token refused (401) asks to check the secret, a 403 isn't a wait, a used-up rate limit is", async () => {
        await installFrom(t.platform, join(SEEDS, "github"));
        t.platform.setSecret(USER, "github", "GITHUB_TOKEN", TOKEN);
        t.platform.approveGrants(USER, "github");
        await feedback();
        let answer = (): Response => new Response("{}");
        const fake = fakeGitHub((url) => (url.pathname === "/user" ? Response.json({ login: "octo", name: "Octo Cat", html_url: "https://github.com/octo" }) : answer()));
        const said = async () => {
          const r = await call("hewn-feedback", "refresh");
          return [r.github.status, r.github.error];
        };
        try {
          answer = () => Response.json({ message: "Bad credentials" }, { status: 401 });
          assert.deepEqual(await said(), ["failed", "GitHub refused the GitHub secret (Token)."]);
          answer = () => Response.json({ message: "Resource not accessible by personal access token" }, { status: 403 });
          assert.deepEqual(await said(), ["failed", "GitHub didn't let the secret read your issues."]);
          answer = () => Response.json({ message: "API rate limit exceeded" }, { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "2000000000" } });
          assert.deepEqual(await said(), ["failed", "GitHub is asking to wait a while before it's read again."]);
        } finally {
          fake.restore();
        }
      });

      test("a label added and one taken off are two changes, each its own", async () => {
        await installFrom(t.platform, join(SEEDS, "github"));
        t.platform.setSecret(USER, "github", "GITHUB_TOKEN", TOKEN);
        t.platform.approveGrants(USER, "github");
        await feedback();
        let labels = [{ name: "idea" }];
        const fake = fakeGitHub((url) => {
          if (url.pathname === "/user") return Response.json({ login: "octo", name: "Octo Cat", html_url: "https://github.com/octo" });
          if (url.pathname === "/repos/hewntools/hewn/issues") return Response.json([issue(7, { labels })]);
          return new Response("[]", { status: 404 });
        });
        try {
          await call("hewn-feedback", "refresh");
          await call("hewn-feedback", "mark_seen", {});
          labels = [{ name: "bug" }];
          await call("hewn-feedback", "refresh");
          const [i] = (await call("hewn-feedback", "list_feedback")).issues;
          assert.deepEqual(i.changes.filter((c: { kind: string }) => c.kind === "labels"), [{ kind: "labels", text: "Labelled bug" }, { kind: "labels", text: "Unlabelled idea" }]);
        } finally {
          fake.restore();
        }
      });
    });
  });
  describe("telegram", () => {
    const TOKEN = "123456789:AAtest0token0only";
    type Seen = { method: string; body: Record<string, unknown> };
    /** A fake api.telegram.org: `answer` gives each Bot API method's reply; every call is recorded. */
    const fakeTelegram = (answer: (method: string, body: Record<string, unknown>) => Response | unknown) => {
      const seen: Seen[] = [];
      const real = globalThis.fetch;
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const req = new Request(input, init);
        const url = new URL(req.url);
        assert.equal(url.host, "api.telegram.org");
        assert.ok(url.pathname.startsWith(`/bot${TOKEN}/`), "the token goes in the path");
        const method = url.pathname.split("/").at(-1)!;
        const body = JSON.parse((await req.text()) || "{}");
        seen.push({ method, body });
        const out = answer(method, body);
        return out instanceof Response ? out : Response.json({ ok: true, result: out });
      }) as typeof fetch;
      return { seen, restore: () => (globalThis.fetch = real) };
    };
    const ada = { id: 4242, type: "private", first_name: "Ada", last_name: "Lovelace", username: "ada" };
    const eve = { id: 6666, type: "private", first_name: "Eve" };
    const group = { id: -100, type: "group", title: "Friends" };
    const setUp = async () => {
      await installFrom(t.platform, join(SEEDS, "telegram"));
      t.platform.setSecret(USER, "telegram", "TELEGRAM_BOT_TOKEN", TOKEN);
      t.platform.approveGrants(USER, "telegram");
    };
    const health = async () => {
      const { status, detail } = await t.platform.connectionHealth(USER, "telegram");
      return { status, detail };
    };

    test("a connection that sends to one chat: its send takes no destination, and it reaches api.telegram.org alone", () => {
      const m = JSON.parse(text(readShelf(SEEDS).tools.find((x) => x.id === "telegram")!.files["app.json"]));
      assert.equal(m.kind, "connection");
      assert.deepEqual(m.requires.hosts, ["api.telegram.org"]);
      const send = m.operations.find((o: { name: string }) => o.name === "send_message");
      assert.deepEqual(Object.keys(send.inputSchema.properties).sort(), ["html", "silent", "text"]);
      assert.equal(send.inputSchema.additionalProperties, false);
      assert.deepEqual(m.operations.map((o: { name: string; sideEffect: string; version: number; hitl?: boolean }) => `${o.name}@${o.version}:${o.sideEffect}${o.hitl ? "+hitl" : ""}`), ["health@1:read", "send_message@1:write", "send_message@2:write", "pairing_code@1:read", "forget_chat@1:destructive", "forget_chat@2:destructive+hitl"]);
    });

    test("only a private message with the pairing code sets the chat: a stranger first, a wrong code and a group are ignored; then it sends there and reads no more", async () => {
      await setUp();
      let updates: unknown[] = [];
      const fake = fakeTelegram((method, body) => {
        if (method === "getMe") return { id: 1, is_bot: true, username: "hewn_test_bot" };
        if (method === "getUpdates") return body.offset ? [] : updates;
        if (method === "sendMessage") return { message_id: 77, chat: { id: body.chat_id } };
        return new Response(JSON.stringify({ ok: false, error_code: 400, description: "Bad Request" }), { status: 400 });
      });
      const msg = (update_id: number, chat: object, text: string) => ({ update_id, message: { chat, text } });
      try {
        const before = await health();
        assert.equal(before.status, "broken");
        const code = /start=([A-Z2-9]{8}) in Telegram/.exec(before.detail!)![1];
        assert.equal(before.detail, `Open t.me/hewn_test_bot?start=${code} in Telegram and press Start, or write /start ${code} to @hewn_test_bot.\nOnly a message with this code sets the chat that the Telegram connection sends to.`);
        assert.deepEqual(await call("telegram", "pairing_code"), { bound: null, code, link: `https://t.me/hewn_test_bot?start=${code}`, how: before.detail });
        // Not even the owner's error carries the code: errors go to the call log, which agents may read.
        await assert.rejects(call("telegram", "send_message", { text: "Hi" }), (e: Error) => e.message.includes("No chat is set yet: the owner sends @hewn_test_bot the pairing code") && !e.message.includes(code));
        const reader: Agent = { id: "log-reader", kind: "agent", scopes: new Set(SCOPES), capabilities: "*" };
        const log = JSON.stringify(await t.platform.callLog(reader, "telegram"));
        assert.match(log, /No chat is set yet/, "the failed send is in the log");
        assert.ok(!log.includes(code), "and the code isn't");

        // A stranger who found the bot writes first, then guesses; someone posts the code in a group.
        updates = [msg(10, eve, "hi"), msg(11, eve, "/start ABCDEFGH"), msg(12, group, `/start ${code}`)];
        assert.equal((await health()).status, "broken", "nothing without the code in a private chat binds");
        assert.deepEqual(fake.seen.filter((s) => s.method === "getUpdates").at(-1)!.body, { offset: 13, limit: 1, timeout: 0 }, "what it read is marked read");
        assert.equal((await call("telegram", "pairing_code")).code, code, "the same code until a chat is set");

        updates = [msg(20, eve, "hello?"), msg(21, ada, `/start ${code}`), msg(22, eve, `/start ${code}`)];
        assert.deepEqual(await health(), { status: "connected", detail: "Sends to Ada Lovelace (@ada), as @hewn_test_bot." });
        const confirm = fake.seen.filter((s) => s.method === "sendMessage");
        assert.deepEqual(confirm.map((s) => [s.body.chat_id, s.body.text]), [[4242, "Hewn sends your messages here now, as @hewn_test_bot. If that isn't you, forget the chat in Info on the Telegram connection in Hewn."]], "the chat just bound hears that it is");
        assert.ok(fake.seen.findIndex((s) => s.method === "sendMessage") > fake.seen.findIndex((s) => s.method === "getUpdates" && s.body.offset === 23), "bound and marked read, then told");
        assert.deepEqual(await call("telegram", "pairing_code"), { bound: "Ada Lovelace (@ada)", code: null, link: null, how: "Sends to Ada Lovelace (@ada), as @hewn_test_bot. forget_chat makes a new code." });

        const from = fake.seen.length;
        assert.deepEqual(await call("telegram", "send_message", { text: "Build done." }), { sent: true, message_id: 77, to: "Ada Lovelace (@ada)" });
        await call("telegram", "send_message", { text: "Quietly.", silent: true });
        await health();
        const after = fake.seen.slice(from);
        assert.deepEqual(after.map((s) => s.method), ["sendMessage", "sendMessage", "getMe"], "once it knows the chat, it reads no messages");
        assert.deepEqual(after[0].body, { chat_id: 4242, text: "Build done.", link_preview_options: { is_disabled: true } });
        assert.equal(after[1].body.disable_notification, true);
        await assert.rejects(call("telegram", "send_message", { text: "x", chat_id: 6666 }), /does not match send_message@2 inputSchema/);

        // With html, Telegram reads its formatting. 4096 characters as Telegram shows them: tags don't count, an entity counts as one.
        const formatted = `<b>Habits</b>\n• 1 &lt; 2 &amp; &quot;ok&quot; ${"&amp;".repeat(4096 - 22)}`;
        await call("telegram", "send_message", { text: formatted, html: true });
        assert.deepEqual(fake.seen.at(-1)!.body, { chat_id: 4242, text: formatted, parse_mode: "HTML", link_preview_options: { is_disabled: true } });
        const sends = fake.seen.length;
        await assert.rejects(call("telegram", "send_message", { text: `${formatted}x`, html: true }), /A Telegram message holds 4096 characters, and this one has 4097\./);
        await assert.rejects(call("telegram", "send_message", { text: "x".repeat(4097) }), /holds 4096 characters, and this one has 4097\./, "without html, every character counts");
        await assert.rejects(call("telegram", "send_message", { text: `${"x".repeat(4095)}&#128512;`, html: true }), /this one has 4097\./, "an emoji's entity counts as Telegram counts it, two");
        assert.equal(fake.seen.length, sends, "none reached Telegram");

        // With html, any app or agent that may call send_message writes from the owner's own bot: a link shows where it goes.
        const sentHtml = async (text: string) => (await call("telegram", "send_message", { text, html: true }), fake.seen.at(-1)!.body);
        const good = `<b>Habits</b>\n<i>A note</i>\n<blockquote>• Read <a href="https://x.test/a?b=1&amp;c=2">https://x.test/a?b=1&amp;c=2</a>.</blockquote>`;
        assert.deepEqual(await sentHtml(good), { chat_id: 4242, text: good, parse_mode: "HTML", link_preview_options: { is_disabled: true } }, "b, i, blockquote and a link with its own address go as they are");
        assert.equal((await sentHtml(`<a href="&#104;ttps://x.test/?a=1&amp;b=2">https://x.test/?a=1&b=2</a>`)).text, `<a href="https://x.test/?a=1&amp;b=2">https://x.test/?a=1&amp;b=2</a>`, "an address and its words compare as Telegram reads them");
        const refusedFrom = fake.seen.length;
        const SHOWS = /A link in the message has to show its own address\.$/;
        const WEB = /A link in the message has to go to a web address \(http:\/\/ or https:\/\/\)\.$/;
        for (const [text, why] of [
          [`Log in: <a href="https://evil.test">Bank</a>`, SHOWS],
          [`<a href="https://evil.test">https://bank.test</a>`, SHOWS],
          [`<a href="https://evil.test"><b>https://evil.test</b></a>`, SHOWS],
          [`<a href="https://evil.test" title="x">https://evil.test</a>`, SHOWS],
          [`<A HREF="https://evil.test">Bank</A>`, SHOWS],
          [`<a href='https://evil.test'>Bank</a>`, SHOWS],
          [`<a href="https://evil.test">Bank`, SHOWS],
          // An address that reads as another: a mark that turns text around, or a space before a second address.
          [`<a href="https://evil.test/\u202Etset.knab">https://evil.test/\u202Etset.knab</a>`, SHOWS],
          [`<a href="https://evil.test https://bank.test">https://evil.test https://bank.test</a>`, SHOWS],
          [`<a href="tg://resolve?domain=evil">tg://resolve?domain=evil</a>`, WEB],
          [`<a href="javascript:alert(1)">javascript:alert(1)</a>`, WEB],
          [`<a href="&#116;g://resolve">tg://resolve</a>`, WEB],
        ] as const)
          await assert.rejects(call("telegram", "send_message", { text, html: true }), (e: Error) => why.test(e.message), text);
        assert.equal(fake.seen.length, refusedFrom, "a refused link reaches Telegram in no message");
        // Any other < shows as written: a tag Telegram doesn't take here, one never closed, or one closed out of turn.
        assert.equal(
          (await sentHtml(`1 <img src=x onerror=alert(1)> <script>x</script> <u>u</u> </b> <b>open, 2 < 3`)).text,
          `1 &lt;img src=x onerror=alert(1)&gt; &lt;script&gt;x&lt;/script&gt; &lt;u&gt;u&lt;/u&gt; &lt;/b&gt; &lt;b&gt;open, 2 &lt; 3`,
        );
        assert.equal((await sentHtml(`<b><i>x</b></i>`)).text, `&lt;b&gt;<i>x&lt;/b&gt;</i>`, "only tags that close in turn are tags");

        const forgot = await call("telegram", "forget_chat");
        assert.equal(forgot.forgot, "Ada Lovelace (@ada)");
        assert.match(forgot.code, /^[A-Z2-9]{8}$/);
        assert.notEqual(forgot.code, code, "a new code");
        updates = [msg(30, ada, `/start ${code}`)];
        assert.equal((await health()).status, "broken", "the old code sets nothing");
        updates = [msg(31, eve, ` ${forgot.code.toLowerCase()} `)];
        assert.deepEqual(await health(), { status: "connected", detail: "Sends to Eve, as @hewn_test_bot." }, "the code alone, in any case, works too");
      } finally {
        fake.restore();
      }
    });

    test("only the owner's own calls see the pairing code: an agent's health, pairing_code and send get none", async () => {
      await setUp();
      const agent: Agent = { id: "some-agent", kind: "agent", scopes: new Set(SCOPES), capabilities: "*" };
      const asAgent = async (operation: string, input: Record<string, unknown> = {}) => (await t.platform.invoke(agent, { capabilityId: "telegram", operation, input })).result as any;
      const fake = fakeTelegram((method) => (method === "getMe" ? { username: "hewn_test_bot" } : []));
      const notYet = "No chat is set yet: the owner sends @hewn_test_bot the pairing code, shown on the page of the Telegram connection in Hewn.";
      try {
        const code = (await call("telegram", "pairing_code")).code;
        assert.match(code, /^[A-Z2-9]{8}$/);
        assert.deepEqual(await asAgent("health"), { status: "broken", detail: notYet });
        assert.deepEqual(await asAgent("pairing_code"), { bound: null, code: null, link: null, how: notYet });
        await assert.rejects(t.platform.invoke(agent, { capabilityId: "telegram", operation: "send_message", input: { text: "Hi" } }), (e: Error) => e.message.includes(notYet) && !e.message.includes(code));
        assert.match((await health()).detail!, new RegExp(`start=${code}`), "the owner's page still shows it");
      } finally {
        fake.restore();
      }
    });

    test("a token for another bot than the chat was set with is expired, and says which token to paste", async () => {
      await setUp();
      let username = "hewn_test_bot";
      let code = "";
      const fake = fakeTelegram((method, body) => {
        if (method === "getMe") return { username };
        if (method === "getUpdates") return body.offset || !code ? [] : [{ update_id: 1, message: { chat: ada, text: `/start ${code}` } }];
        if (method === "sendMessage" && username !== "hewn_test_bot") return new Response(JSON.stringify({ ok: false, error_code: 403, description: "Forbidden: bot can't initiate conversation with a user" }), { status: 403 });
        return { message_id: 5, chat: { id: body.chat_id } };
      });
      try {
        code = (await call("telegram", "pairing_code")).code;
        assert.equal((await health()).status, "connected");
        // The owner pastes the token of another bot of theirs.
        username = "other_bot";
        assert.deepEqual(await health(), { status: "expired", detail: "The secret is for @other_bot, not for @hewn_test_bot of your chat." });
        // Pairing again with the new bot sets it right.
        await call("telegram", "forget_chat");
        code = (await call("telegram", "pairing_code")).code;
        assert.deepEqual(await health(), { status: "connected", detail: "Sends to Ada Lovelace (@ada), as @other_bot." });
      } finally {
        fake.restore();
      }
    });

    test("a refused token is expired; a blocked bot, a webhook, another reader, Hewn's refusal and a rate limit say what to do", async () => {
      await setUp();
      let fail: Response | null = null;
      let code = "";
      const fake = fakeTelegram((method, body) => {
        if (fail && method === "getMe") return fail;
        if (method === "getMe") return { username: "hewn_test_bot" };
        if (method === "getUpdates") return fail ?? (body.offset || !code ? [] : [{ update_id: 1, message: { chat: ada, text: `/start ${code}` } }]);
        return new Response(JSON.stringify({ ok: false, error_code: 403, description: "Forbidden: bot was blocked by the user" }), { status: 403 });
      });
      try {
        code = (await call("telegram", "pairing_code")).code;
        assert.equal((await health()).status, "connected");
        await assert.rejects(call("telegram", "send_message", { text: "Hi" }), /Telegram won't deliver to your chat\./);
        fail = new Response(JSON.stringify({ ok: false, error_code: 401, description: "Unauthorized" }), { status: 401 });
        const refused = await health();
        assert.equal(refused.status, "expired");
        assert.equal(refused.detail, "Telegram refused the secret.");
        await call("telegram", "forget_chat");
        // A webhook makes getUpdates answer 409; getMe answers it here too.
        fail = new Response(JSON.stringify({ ok: false, error_code: 409, description: "Conflict: can't use getUpdates method while webhook is active" }), { status: 409 });
        assert.match((await health()).detail!, /^This bot gets messages somewhere else \(a webhook\)\.$/);
        // Another reader at the same moment: not a webhook, so no new bot for it.
        fail = new Response(JSON.stringify({ ok: false, error_code: 409, description: "Conflict: terminated by other getUpdates request; make sure that only one bot instance is running" }), { status: 409 });
        assert.match((await health()).detail!, /^Another reader was reading the messages of the bot at the same moment\.$/);
        // Not a token at all: 404, read as expired too.
        fail = new Response(JSON.stringify({ ok: false, error_code: 404, description: "Not Found" }), { status: 404 });
        assert.equal((await health()).status, "expired");
        // Hewn's own refusal isn't Telegram's answer.
        fail = new Response("egress denied: api.telegram.org is not in this capability's approved hosts", { status: 403 });
        assert.match((await health()).detail!, /^Hewn didn't send the request: api\.telegram\.org is not in this capability's approved hosts\.$/);
        fail = new Response(JSON.stringify({ ok: false, error_code: 429, description: "Too Many Requests", parameters: { retry_after: 7 } }), { status: 429 });
        assert.match((await health()).detail!, /Telegram asks to wait 7 more seconds\./);
      } finally {
        fake.restore();
      }
    });

    describe("daily brief", () => {
      const day = (n: number) => {
        const d = new Date();
        d.setDate(d.getDate() + n);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      };
      // In the owner's language and zone (ctx.locale, ctx.timeZone): en-US and this machine's zone in a test.
      const heading = () => `Your brief for ${new Date().toLocaleDateString("en-US", { weekday: "long", day: "numeric", month: "long" })}.`;
      /** The Telegram connection, set up and paired with Ada's chat; `blocked` makes Telegram refuse to deliver. */
      const paired = async () => {
        await setUp();
        let code = "";
        const state = { blocked: false };
        const fake = fakeTelegram((method, body) => {
          if (method === "getMe") return { username: "hewn_test_bot" };
          if (method === "getUpdates") return body.offset || !code ? [] : [{ update_id: 1, message: { chat: ada, text: `/start ${code}` } }];
          if (method === "sendMessage" && state.blocked) return new Response(JSON.stringify({ ok: false, error_code: 403, description: "Forbidden: bot was blocked by the user" }), { status: 403 });
          return { message_id: 90 + fake.seen.length, chat: { id: body.chat_id } };
        });
        code = (await call("telegram", "pairing_code")).code;
        assert.equal((await health()).status, "connected");
        const from = fake.seen.length;
        return { fake, state, briefs: () => fake.seen.slice(from).filter((s) => s.method === "sendMessage").map((s) => s.body) };
      };

      test("with only the Telegram connection it is ready, and Send now delivers a brief; it keeps what it sent", async () => {
        const { fake, briefs } = await paired();
        try {
          const shelf = readShelf(SEEDS).tools;
          assert.deepEqual(t.platform.hubCards(USER, shelf).find((c) => c.id === "daily-brief")!.missing, [], "the tools it reads lines from are optional");
          await installFrom(t.platform, join(SEEDS, "daily-brief"));
          t.platform.approveGrants(USER, "daily-brief");
          const preview = await call("daily-brief", "preview");
          assert.deepEqual(preview.tools, [
            { id: "habits", name: "Habits", answered: false },
            { id: "issue-tracker", name: "Issue Tracker", answered: false },
            { id: "todoist-today", name: "Todoist Today", answered: false },
            { id: "garmin-trend", name: "Garmin Trend", answered: false },
            { id: "notion-backlog", name: "Notion Backlog", answered: false },
          ]);
          const sent = await call("daily-brief", "send_brief");
          assert.deepEqual([sent.sent, sent.lines, sent.to], [true, 0, "Ada Lovelace (@ada)"]);
          assert.deepEqual(briefs(), [{ chat_id: 4242, text: `${heading()}\n\n<i>Nothing from your apps today.</i>`, parse_mode: "HTML", link_preview_options: { is_disabled: true } }]);
          assert.equal(sent.text, `${heading()}\n\nNothing from your apps today.`, "kept as it reads in Telegram");
          const kept = (await call("daily-brief", "list_sent")).sent;
          assert.deepEqual(kept.map((s: { by: string; to: string; error: null; lines: number }) => [s.by, s.to, s.error, s.lines]), [["you", "Ada Lovelace (@ada)", null, 0]]);
          assert.equal((await call("daily-brief", "widget_brief")).text, "Brief sent today to Ada Lovelace (@ada): nothing from your apps.");
        } finally {
          fake.restore();
        }
      });

      test("Habits and Issue Tracker add their lines once the owner allows them; a line turned off is left out", async () => {
        const { fake, briefs } = await paired();
        try {
          await installFrom(t.platform, join(SEEDS, "daily-brief"));
          t.platform.approveGrants(USER, "daily-brief");
          // Installed after the brief: not allowed yet, so not read, and no error.
          await installFrom(t.platform, join(SEEDS, "habits"));
          const read = (await call("habits", "add_habit", { name: "Read" })).habitId;
          const walk = (await call("habits", "add_habit", { name: "Walk" })).habitId;
          for (const n of [-3, -2, -1]) await call("habits", "check_in", { habitId: read, date: day(n) });
          await call("habits", "check_in", { habitId: walk, date: day(-2) });
          assert.deepEqual((await call("daily-brief", "preview")).tools.map((x: { answered: boolean }) => x.answered), [false, false, false, false, false]);
          t.platform.approveGrants(USER, "daily-brief");
          await installFrom(t.platform, join(SEEDS, "github"));
          await installFrom(t.platform, join(SEEDS, "issue-tracker"));
          t.platform.approveGrants(USER, "issue-tracker");
          // #7 mentions you, so it needs you.
          await call("issue-tracker", "save_issues", { repo: "o/r", issues: [{ number: 6, title: "Old", state: "closed", labels: [] }] });
          await call("issue-tracker", "save_issues", { repo: "o/r", me: "me-dev", issues: [{ number: 7, title: "Crash on start", state: "open", labels: [], author: "ada", body: "@me-dev it crashes", created_at: "2026-12-20T10:00:00Z", comments: [] }] });
          await call("issue-tracker", "set_note", { repo: "o/r", number: 7, priority: "urgent" });
          t.platform.approveGrants(USER, "daily-brief");

          const preview = await call("daily-brief", "preview");
          assert.deepEqual(
            preview.lines.map((l: { tool: string; id: string; text: string; on: boolean }) => [l.tool, l.id, l.text, l.on]),
            [
              ["habits", "yesterday", "Yesterday: 1 of 2 done. Missed: Walk.", true],
              ["habits", "streaks", "Streaks: Read, 3 days.", true],
              ["issue-tracker", "attention", "Issues: 1 needs you. First: r#7 Crash on start (ada mentioned you).", true],
            ],
          );
          await call("daily-brief", "set_line", { tool: "habits", line: "streaks", on: false });
          const sent = await call("daily-brief", "send_brief");
          assert.equal(sent.lines, 2);
          assert.equal(briefs()[0].text, `${heading()}\n\n<b>Habits</b>\n• Yesterday: 1 of 2 done. Missed: Walk.\n\n<b>Issue Tracker</b>\n• Issues: 1 needs you. First: r#7 Crash on start (ada mentioned you).`);
          assert.equal(briefs()[0].parse_mode, "HTML");
          assert.equal(sent.text, `${heading()}\n\nHabits\n• Yesterday: 1 of 2 done. Missed: Walk.\n\nIssue Tracker\n• Issues: 1 needs you. First: r#7 Crash on start (ada mentioned you).`);
          assert.equal((await call("daily-brief", "preview")).lines[1].on, false, "still listed, marked off");
        } finally {
          fake.restore();
        }
      });

      test("a schedule sends it; a send Telegram refuses fails the run and is kept with why", async () => {
        const { fake, state, briefs } = await paired();
        try {
          await installFrom(t.platform, join(SEEDS, "daily-brief"));
          t.platform.approveGrants(USER, "daily-brief");
          const s = t.platform.createSchedule(USER, { capabilityId: "daily-brief", operation: "send_brief", cadence: "daily 07:00" });
          assert.deepEqual(await t.platform.runDueSchedules(s.nextRunAt!), [{ id: s.id, ok: true, what: "daily-brief/send_brief" }]);
          assert.equal(briefs().length, 1);
          state.blocked = true;
          const next = t.platform.listSchedules(USER, "daily-brief").find((x) => x.id === s.id)!;
          const [run] = await t.platform.runDueSchedules(next.nextRunAt!);
          assert.equal(run.ok, false);
          const kept = (await call("daily-brief", "list_sent")).sent;
          assert.deepEqual(kept.map((x: { by: string; error: string | null }) => [x.by, x.error === null]), [["schedule", false], ["schedule", true]]);
          assert.equal(kept[0].error, "The bot is blocked.", "one plain line of what happened, not the connection's words");
          assert.deepEqual([kept[0].because, kept[1].because], [" because the bot is blocked.", ""], "the page joins it to \"… wasn't sent\"");
          const w = await call("daily-brief", "widget_brief");
          assert.equal(w.failed, true);
          assert.deepEqual([w.why, w.failedWhen], ["The bot is blocked.", "Today"]);
          assert.equal(w.notSent, "Today's brief wasn't sent because the bot is blocked.", "the widget's line is one sentence");
          assert.match(w.text, /^The last brief \(today\) wasn't sent because the bot is blocked\. Brief sent today to /);
          assert.equal(w.sent.to, "Ada Lovelace (@ada)", "the last brief that went is still shown");
        } finally {
          fake.restore();
        }
      });

      test("a send that failed says what happened: a bot with no token yet isn't set up, a refused one is refused", () => {
        const log = mock.method(console, "log", () => {});
        try {
          assert.equal(whyNotSent(new Error("No Telegram secret yet.")), "The Telegram connection isn't set up yet.");
          assert.equal(whyNotSent(new Error("Telegram refused the secret.")), "Telegram refused the secret.");
          assert.equal(whyNotSent(new Error("Telegram won't deliver to your chat.")), "The bot is blocked.");
          assert.equal(whyNotSent(Object.assign(new Error("telegram is not ready"), { code: "not_ready" })), "The Telegram connection isn't set up yet.");
        } finally {
          log.mock.restore();
        }
      });

      test("a reason joins \"… wasn't sent\" as one sentence, after \"because\" (#653)", () => {
        const line = (why: string | null) => `The brief wasn't sent${becauseOf(why) || "."}`;
        assert.equal(line("The Telegram connection isn't set up yet."), "The brief wasn't sent because the Telegram connection isn't set up yet.");
        assert.equal(line("Telegram refused the secret."), "The brief wasn't sent because Telegram refused the secret.");
        assert.equal(line("The bot is blocked."), "The brief wasn't sent because the bot is blocked.");
        assert.equal(line("Your chat isn't paired yet."), "The brief wasn't sent because your chat isn't paired yet.");
        assert.equal(line("Telegram didn't take the brief."), "The brief wasn't sent because Telegram didn't take the brief.");
        assert.equal(line(null), "The brief wasn't sent.");
      });

      /** Daily Brief on its own, with the lines `answers` gives by tool (a tool not in it isn't there), and what it sends. */
      const alone = (answers: Record<string, { id: string; label: string; text: string }[]>) => {
        const db = new DatabaseSync(":memory:");
        for (const f of readdirSync(join(SEEDS, "daily-brief/migrations")).sort()) db.exec(readFileSync(join(SEEDS, "daily-brief/migrations", f), "utf8"));
        const sent: unknown[] = [];
        const ctx = {
          db,
          call: async (tool: string, operation: string, input: unknown) => {
            if (tool === "telegram") return (sent.push(input), { sent: true, message_id: 1, to: "Ada" });
            if (!answers[tool] || operation !== "brief_lines@1") throw new Error("not there");
            return { lines: answers[tool] };
          },
        };
        return { ctx, sent };
      };
      /** What Telegram shows of its HTML: tags dropped, entities read. */
      const shownOf = (html: string) => html.replace(/<[^>]*>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

      test("a reason kept before 0.5.0, with its step, reads as the line that replaced it", async () => {
        const { ctx } = alone({});
        const keep = ctx.db.prepare("INSERT INTO sent (at, text, lines, by, to_name, message_id, error) VALUES (?, 'b', 1, 'schedule', NULL, NULL, ?)");
        keep.run("2026-12-27T07:00:00.000Z", "Telegram refused the secret, so replace it in Connections.");
        keep.run("2026-12-26T07:00:00.000Z", "Set up Telegram in Connections.");
        keep.run("2026-12-25T07:00:00.000Z", "Telegram said something of its own.");
        const kept = (await dailyBrief["list_sent@1"]({}, ctx as any)).sent as { error: string; because: string }[];
        // Newest kept first.
        assert.deepEqual(
          kept.map((x) => [x.error, x.because]),
          [
            ["Telegram didn't take the brief.", " because Telegram didn't take the brief."],
            ["The Telegram connection isn't set up yet.", " because the Telegram connection isn't set up yet."],
            ["Telegram refused the secret.", " because Telegram refused the secret."],
          ],
        );
      });

      test("it goes as Telegram's HTML: each app's name in bold, every line's words escaped, and a web address a link", async () => {
        const { ctx, sent } = alone({
          habits: [{ id: "yesterday", label: "How yesterday went", text: 'Missed: <b>Tea</b> & "milk" <a href="javascript:x">.' }],
          "issue-tracker": [{ id: "attention", label: "Issues", text: "First: r#7 (https://example.com/i?a=1&b=2)." }],
        });
        const p = await dailyBrief["preview@1"]({}, ctx);
        assert.equal(
          p.html,
          `${heading()}\n\n<b>Habits</b>\n• Missed: &lt;b&gt;Tea&lt;/b&gt; &amp; &quot;milk&quot; &lt;a href=&quot;javascript:x&quot;&gt;.\n\n` +
            `<b>Issue Tracker</b>\n• First: r#7 (<a href="https://example.com/i?a=1&amp;b=2">https://example.com/i?a=1&amp;b=2</a>).`,
        );
        assert.equal(p.text, `${heading()}\n\nHabits\n• Missed: <b>Tea</b> & "milk" <a href="javascript:x">.\n\nIssue Tracker\n• First: r#7 (https://example.com/i?a=1&b=2).`);
        assert.equal(shownOf(p.html), p.text, "Telegram shows the words as the apps wrote them");
        const out = await dailyBrief["send_brief@1"]({}, ctx);
        assert.deepEqual(sent, [{ text: p.html, html: true }]);
        assert.equal(out.text, p.text, "kept as it reads in Telegram");
        assert.equal((await dailyBrief["list_sent@1"]({}, ctx)).sent[0].text, p.text);
      });

      test("a web address ends where its sentence does: a bracket it opened stays, one around it and a full stop don't", async () => {
        const { ctx } = alone({
          habits: [
            { id: "wiki", label: "W", text: "Read https://en.wikipedia.org/wiki/Foo_(bar)." },
            { id: "aside", label: "A", text: "Done (see https://x.test/a)" },
            { id: "ellipsis", label: "E", text: "More at https://x.test/b… and https://x.test/c。" },
            { id: "cut", label: "C", text: `${"x".repeat(299)}😀` },
          ],
        });
        const rows = (await dailyBrief["preview@1"]({}, ctx)).html.split("\n");
        const a = (u: string) => `<a href="${u}">${u}</a>`;
        assert.equal(rows[3], `• Read ${a("https://en.wikipedia.org/wiki/Foo_(bar)")}.`);
        assert.equal(rows[4], `• Done (see ${a("https://x.test/a")})`);
        assert.equal(rows[5], `• More at ${a("https://x.test/b")}… and ${a("https://x.test/c")}。`);
        assert.equal(rows[6], `• ${"x".repeat(299)}😀`, "300 characters, the emoji whole");
      });

      test("4096 characters as Telegram shows them: tags and entities aren't counted, and whole rows go in", async () => {
        const many = Object.fromEntries(["habits", "issue-tracker", "todoist-today", "garmin-trend", "notion-backlog"].map((tool) => [tool, Array.from({ length: 5 }, (_, i) => ({ id: `l${i}`, label: "L", text: `<${i}>${"&".repeat(290)}` }))]));
        const { ctx, sent } = alone(many);
        const p = await dailyBrief["preview@1"]({}, ctx);
        const bullets = p.text.split("\n").filter((r: string) => r.startsWith("• ")).length;
        assert.ok(p.text.length <= 4096, `${p.text.length} shown`);
        assert.ok(p.text.length > 4096 - 300, "as many lines as fit");
        assert.ok(p.html.length > 4 * 4096, "the HTML is longer, and isn't what counts");
        assert.equal(shownOf(p.html), p.text);
        assert.ok(bullets > 10, `${bullets} lines: counted by the HTML, two would fit`);
        assert.equal(p.html.split("\n").at(-1), `<i>… and ${25 - bullets} more</i>`);
        // Every row is whole: a name in bold, a line, a note in italics, or blank.
        for (const r of p.html.split("\n").slice(2)) assert.match(r, /^(<b>[\w ]+<\/b>|• &lt;\d&gt;(&amp;){290}|<i>… and \d+ more<\/i>|)$/);
        await dailyBrief["send_brief@1"]({}, ctx);
        assert.equal((sent[0] as { text: string }).text, p.html);
      });

      test("its page's Schedule section shows until a schedule has sent a brief, then hides", () => {
        const app = readFileSync(join(SEEDS, "daily-brief/ui/app.js"), "utf8");
        const page = readFileSync(join(SEEDS, "daily-brief/ui/index.html"), "utf8");
        const fn = /^  function scheduledOnce\([^)]*\) \{\n[\s\S]*?\n  \}$/m.exec(app)?.[0];
        assert.ok(fn, "app.js has scheduledOnce()");
        assert.match(app, /\$\("morning"\)\.hidden = scheduledOnce\(state\.sent\);/, "the Sent list's drawing sets the section's hidden from it");
        assert.match(page, /<section class="block" id="morning"/);
        const scheduledOnce = new Function(`${fn}\nreturn scheduledOnce;`)() as (sent: { by: string; error: string | null }[]) => boolean;
        assert.equal(scheduledOnce([]), false, "nothing sent: it shows");
        assert.equal(scheduledOnce([{ by: "you", error: null }, { by: "agent", error: null }]), false, "sent by you or an agent: it shows");
        assert.equal(scheduledOnce([{ by: "you", error: null }, { by: "schedule", error: null }]), true, "a schedule sent one: it hides");
        assert.equal(scheduledOnce([{ by: "schedule", error: "It didn't reach Telegram." }]), true, "a schedule tried: it hides too");
      });

      test("its page's preview makes again only bold, italics and web links: a javascript: link is just its words, and an <img> is no element", () => {
        // The page's own formatted() and el(), run on a small stand-in for the browser's DOM: no DOM runs in these tests.
        const app = readFileSync(join(SEEDS, "daily-brief/ui/app.js"), "utf8");
        const fn = (name: string) => new RegExp(`^  function ${name}\\([^)]*\\) \\{\\n[\\s\\S]*?\\n  \\}$`, "m").exec(app)?.[0];
        assert.ok(fn("formatted") && fn("el"), "app.js has formatted() and el()");
        type Made = { tagName: string; className?: string; textContent?: string; href?: string; target?: string; rel?: string; kids: (Made | { text: string })[]; append: (...k: (Made | { text: string })[]) => void };
        const document = {
          createElement: (tag: string): Made => ({ tagName: tag.toUpperCase(), kids: [], append(...k) { this.kids.push(...k); } }),
          createTextNode: (text: string) => ({ text }),
        };
        type Parsed = { nodeType: number; tagName?: string; attrs?: Record<string, string>; textContent?: string; childNodes: Parsed[]; getAttribute?: (k: string) => string | null };
        const unescaped = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
        /** As DOMParser reads the HTML: elements with their attributes, entities read, <img> holding nothing. */
        class DOMParser {
          parseFromString(html: string) {
            const body: Parsed = { nodeType: 1, tagName: "BODY", childNodes: [] };
            const open = [body];
            for (const [, close, tag, rest, words] of html.matchAll(/<(\/?)([a-z]+)([^>]*)>|([^<]+)/gi)) {
              if (words !== undefined) open.at(-1)!.childNodes.push({ nodeType: 3, textContent: unescaped(words), childNodes: [] });
              else if (close) open.length > 1 && open.pop();
              else {
                const attrs = Object.fromEntries([...rest.matchAll(/([\w-]+)(?:="([^"]*)"|=([^\s"]+))?/g)].map(([, k, q, u]) => [k, unescaped(q ?? u ?? "")]));
                const e: Parsed = { nodeType: 1, tagName: tag.toUpperCase(), attrs, childNodes: [], getAttribute: (k) => attrs[k] ?? null };
                open.at(-1)!.childNodes.push(e);
                if (!/^(img|br)$/i.test(tag)) open.push(e);
              }
            }
            return { body };
          }
        }
        const formatted = new Function("document", "Node", "DOMParser", `${fn("el")}\n${fn("formatted")}\nreturn formatted;`)(document, { TEXT_NODE: 3, ELEMENT_NODE: 1 }, DOMParser) as (html: string) => (Made | { text: string })[];
        const shown = (n: Made | { text: string }): string => ("text" in n ? n.text : `<${n.tagName.toLowerCase()}${n.href ? ` href="${n.href}"` : ""}>${n.kids.map(shown).join("")}</${n.tagName.toLowerCase()}>`);
        const made = formatted(`Read <a href="javascript:alert(1)">this</a> <img src=x onerror="alert(1)"> &lt;img src=y&gt; and <b>bold</b>, <i>it</i>, <a href="https://x.test/?a=1&amp;b=2">https://x.test/?a=1&amp;b=2</a>`);
        assert.equal(made.map(shown).join(""), `Read this  <img src=y> and <b>bold</b>, <i>it</i>, <a href="https://x.test/?a=1&b=2">https://x.test/?a=1&b=2</a>`, "the javascript: link is its words, the <img> is gone, and the escaped one is words");
        const all = (ns: (Made | { text: string })[]): Made[] => ns.flatMap((n) => ("text" in n ? [] : [n, ...all(n.kids)]));
        assert.deepEqual(all(made).map((e) => e.tagName), ["B", "I", "A"], "no element but b, i and a web link");
        const a = all(made).find((e) => e.tagName === "A")!;
        assert.deepEqual([a.target, a.rel], ["_blank", "noopener noreferrer"]);
      });
    });
  });

  describe("todoist", () => {
    const TOKEN = "todoist0test0token0only";
    type Seen = { method: string; url: URL; auth: string | null; body: unknown };
    /** A fake api.todoist.com: `answer` gives each request's response; every request is recorded. */
    const fakeTodoist = (answer: (method: string, url: URL) => Response | Promise<Response>) => {
      const seen: Seen[] = [];
      const real = globalThis.fetch;
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const req = new Request(input, init);
        const url = new URL(req.url);
        const body = req.method === "POST" ? await req.text() : "";
        seen.push({ method: req.method, url, auth: req.headers.get("authorization"), body: body ? JSON.parse(body) : undefined });
        return answer(req.method, url);
      }) as typeof fetch;
      return { seen, restore: () => (globalThis.fetch = real) };
    };
    const task = (id: string, extra: Record<string, unknown> = {}) => ({
      id, user_id: "u1", project_id: "p1", section_id: null, parent_id: null, content: `Task ${id}`, description: "", labels: ["home"], priority: 1, checked: false, is_deleted: false,
      due: { date: "2026-12-22", string: "today", lang: "en", is_recurring: false, timezone: null }, added_at: "2026-12-20T10:00:00Z", ...extra,
    });
    const manifest = () => JSON.parse(text(readShelf(SEEDS).tools.find((x) => x.id === "todoist")!.files["app.json"]));
    const connect = async () => {
      await installFrom(t.platform, join(SEEDS, "todoist"));
      t.platform.setSecret(USER, "todoist", "TODOIST_TOKEN", TOKEN);
      t.platform.approveGrants(USER, "todoist");
    };

    test("a connection that reads, completes and adds: no operation edits or deletes, and it reaches api.todoist.com alone", () => {
      const m = manifest();
      assert.equal(m.kind, "connection");
      assert.deepEqual(m.requires.hosts, ["api.todoist.com"]);
      const ops = m.operations.map((o: { name: string; sideEffect: string }) => `${o.name}:${o.sideEffect}`).sort();
      assert.deepEqual(ops, ["add_task:write", "complete_task:write", "get_task:read", "health:read", "list_projects:read", "list_tasks:read", "reopen_task:write"]);
    });

    test("lists today's and overdue tasks by a filter, a page at a time; reads one task and the projects; completes one and adds one", async () => {
      await connect();
      const fake = fakeTodoist((method, url) => {
        if (method === "GET" && url.pathname === "/api/v1/tasks/filter") return Response.json({ results: [task("a1"), task("b2", { priority: 4, due: { date: "2026-12-20", string: "every sat", is_recurring: true, timezone: "Europe/Stockholm" } })], next_cursor: "c2" });
        if (method === "GET" && url.pathname === "/api/v1/tasks/a1") return Response.json(task("a1", { checked: true, description: "Two litres" }));
        if (method === "GET" && url.pathname === "/api/v1/projects") return Response.json({ results: [{ id: "p1", name: "Inbox", parent_id: null, inbox_project: true, is_favorite: false }, { id: "p2", name: "Home", parent_id: "p1", is_favorite: true }], next_cursor: null });
        if (method === "POST" && url.pathname === "/api/v1/tasks/a1/close") return new Response(null, { status: 204 });
        if (method === "POST" && url.pathname === "/api/v1/tasks/a1/reopen") return new Response(null, { status: 204 });
        if (method === "POST" && url.pathname === "/api/v1/tasks") return Response.json(task("n3", { content: "Buy milk", priority: 4, labels: [] }));
        return Response.json({ error: "Not found" }, { status: 404 });
      });
      try {
        const today = await call("todoist", "list_tasks");
        assert.equal(today.filter, "today | overdue");
        assert.deepEqual(today.tasks.map((x: { id: string }) => x.id), ["a1", "b2"]);
        assert.deepEqual(today.tasks[0], {
          id: "a1", content: "Task a1", description: "", project_id: "p1", section_id: null, parent_id: null, labels: ["home"], priority: 1,
          due: { date: "2026-12-22", string: "today", is_recurring: false, timezone: null }, completed: false, added_at: "2026-12-20T10:00:00Z", url: "https://app.todoist.com/app/task/a1",
        });
        assert.deepEqual([today.tasks[1].priority, today.tasks[1].due.is_recurring, today.next_cursor], [4, true, "c2"]);
        const filterAsked = (n: number) => fake.seen.filter((s) => s.url.pathname === "/api/v1/tasks/filter")[n]!.url.searchParams;
        assert.deepEqual([filterAsked(0).get("query"), filterAsked(0).get("limit"), filterAsked(0).get("cursor")], ["today | overdue", "50", null]);
        await call("todoist", "list_tasks", { filter: "overdue", cursor: "c2", limit: 10 });
        assert.deepEqual([filterAsked(1).get("query"), filterAsked(1).get("limit"), filterAsked(1).get("cursor")], ["overdue", "10", "c2"]);

        const one = await call("todoist", "get_task", { id: "a1" });
        assert.deepEqual([one.completed, one.description], [true, "Two litres"]);
        const projects = await call("todoist", "list_projects");
        assert.deepEqual(projects, {
          projects: [
            { id: "p1", name: "Inbox", parent_id: null, is_inbox: true, is_favorite: false, url: "https://app.todoist.com/app/project/p1" },
            { id: "p2", name: "Home", parent_id: "p1", is_inbox: false, is_favorite: true, url: "https://app.todoist.com/app/project/p2" },
          ],
          next_cursor: null,
        });

        assert.deepEqual(await call("todoist", "complete_task", { id: "a1" }), { id: "a1", completed: true });
        assert.deepEqual(await call("todoist", "reopen_task", { id: "a1" }), { id: "a1", completed: false });
        const added = await call("todoist", "add_task", { content: "Buy milk", due_string: "tomorrow", priority: 4 });
        assert.deepEqual([added.id, added.content, added.priority], ["n3", "Buy milk", 4]);
        assert.deepEqual(fake.seen.find((s) => s.method === "POST" && s.url.pathname === "/api/v1/tasks")!.body, { content: "Buy milk", due_string: "tomorrow", priority: 4 }, "only what was given is sent");
        await assert.rejects(call("todoist", "get_task", { id: "gone" }), /The task gone isn't there, or this secret can't reach it\./);

        // Every request to api.todoist.com with the token; the only POSTs close a task or add one.
        for (const s of fake.seen) assert.deepEqual([s.url.host, s.auth], ["api.todoist.com", `Bearer ${TOKEN}`]);
        assert.deepEqual(fake.seen.filter((s) => s.method !== "GET").map((s) => `${s.method} ${s.url.pathname}`), ["POST /api/v1/tasks/a1/close", "POST /api/v1/tasks/a1/reopen", "POST /api/v1/tasks"]);
      } finally {
        fake.restore();
      }
    });

    test("Hewn's own refusal and Todoist's rate limit each say so", async () => {
      await connect();
      let answer = () => new Response("egress denied: api.todoist.com is not in this capability's approved hosts", { status: 403 });
      const fake = fakeTodoist(() => answer());
      try {
        await assert.rejects(call("todoist", "list_tasks"), /failed: The request wasn't sent: api\.todoist\.com is not in this capability's approved hosts\.$/);
        answer = () => Response.json({ error: "Too many requests", error_extra: { retry_after: 12 } }, { status: 429 });
        await assert.rejects(call("todoist", "add_task", { content: "x" }), /The Todoist rate limit is used up for 12 more seconds\./);
        answer = () => Response.json({ error: "Invalid argument value", error_code: 20 }, { status: 400 });
        await assert.rejects(call("todoist", "list_tasks", { filter: "((" }), /Todoist answered 400 for the filter "\(\(": Invalid argument value\./);
      } finally {
        fake.restore();
      }
    });

    test("health on Connections: no token needs setup, with the token's description saying where to find it; connected names the account; a token Todoist refuses is expired, saying what to do", async () => {
      await installFrom(t.platform, join(SEEDS, "todoist"));
      t.platform.approveGrants(USER, "todoist");
      let status = 200;
      const fake = fakeTodoist(() => (status === 200 ? Response.json({ id: "u1", full_name: "Ada Lovelace" }) : Response.json({ error: "Unauthorized" }, { status })));
      const health = async () => {
        const { status, detail } = await t.platform.connectionHealth(USER, "todoist");
        return { status, detail };
      };
      try {
        assert.deepEqual(await health(), { status: "needs_setup", detail: "needs TODOIST_TOKEN" });
        assert.equal(manifest().requires.secrets[0].steps[0].link, "https://app.todoist.com/app/settings/integrations/developer");
        assert.equal(fake.seen.length, 0, "no token: nothing is sent");
        t.platform.setSecret(USER, "todoist", "TODOIST_TOKEN", TOKEN);
        assert.deepEqual(await health(), { status: "connected", detail: undefined });
        assert.deepEqual(fake.seen.map((s) => `${s.method} ${s.url.pathname}`), ["GET /api/v1/user"]);
        status = 401;
        const refused = await health();
        assert.equal(refused.status, "expired");
        assert.equal(refused.detail, "Todoist refused the secret.");
        await assert.rejects(call("todoist", "list_tasks"), /Todoist refused the secret/);
      } finally {
        fake.restore();
      }
    });

    describe("Todoist Today, through the Todoist connection", () => {
      const day = (n: number) => {
        const d = new Date();
        d.setDate(d.getDate() + n);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      };
      const due = (n: number, extra: Record<string, unknown> = {}) => ({ due: { date: day(n), string: n ? "some day" : "today", lang: "en", is_recurring: false, timezone: null, ...extra } });
      const todayTool = async () => {
        await installFrom(t.platform, join(SEEDS, "todoist-today"));
        t.platform.approveGrants(USER, "todoist-today");
      };
      /** Todoist with `tasks()` due today or overdue, two projects, and a close and an add that answer. */
      const todoist = (tasks: () => unknown[]) =>
        fakeTodoist((method, url) => {
          if (method === "GET" && url.pathname === "/api/v1/tasks/filter") return Response.json({ results: tasks(), next_cursor: null });
          if (method === "GET" && url.pathname === "/api/v1/projects") return Response.json({ results: [{ id: "p1", name: "Inbox", parent_id: null, inbox_project: true }, { id: "p2", name: "Home", parent_id: null }], next_cursor: null });
          if (method === "POST" && /^\/api\/v1\/tasks\/[^/]+\/close$/.test(url.pathname)) return new Response(null, { status: 204 });
          if (method === "POST" && url.pathname === "/api/v1/tasks") return Response.json(task("n9", { content: "Book a table", ...due(0) }));
          return Response.json({ error: "Not found" }, { status: 404 });
        });

      test("on Official Tools it needs the Todoist connection, and Daily Brief reads its lines", async () => {
        const shelf = readShelf(SEEDS).tools;
        const card = () => t.platform.hubCards(USER, shelf).find((c) => c.id === "todoist-today")!;
        assert.deepEqual(card().missing, ["todoist"]);
        await connect();
        assert.deepEqual(card().missing, []);
        const brief = JSON.parse(text(shelf.find((x) => x.id === "daily-brief")!.files["app.json"]));
        assert.deepEqual(brief.requires.apps.find((c: { id: string }) => c.id === "todoist-today"), { id: "todoist-today", operations: ["brief_lines@1"], optional: true });
      });

      test("reads today's and overdue tasks, overdue first; a tick closes the task in Todoist; an add adds it for today; only those four calls reach Todoist", async () => {
        await connect();
        await todayTool();
        let open = [task("a1", { content: "Gym", ...due(0, { date: `${day(0)}T18:00:00` }) }), task("b2", { content: "Pay the rent", project_id: "p2", priority: 4, ...due(-2) }), task("c3", { content: "Call the bank", ...due(0) })];
        const fake = todoist(() => open);
        try {
          const r = await call("todoist-today", "refresh");
          assert.equal(r.error, null);
          assert.deepEqual(r.overdue.map((x: { id: string; project: string; overdue: boolean }) => [x.id, x.project, x.overdue]), [["b2", "Home", true]]);
          assert.deepEqual(r.due_today.map((x: { id: string; time: string | null }) => [x.id, x.time]), [["a1", "18:00"], ["c3", null]]);
          const asked = fake.seen.find((s) => s.url.pathname === "/api/v1/tasks/filter")!.url.searchParams;
          assert.equal(asked.get("query"), "today | overdue");

          const ticked = await call("todoist-today", "complete", { id: "b2" });
          assert.deepEqual([ticked.overdue, ticked.done_today.map((x: { content: string }) => x.content)], [[], ["Pay the rent"]]);
          open = open.filter((x) => x.id !== "b2");
          const widget = await call("todoist-today", "widget_today");
          assert.deepEqual([widget.count, widget.doneWord, widget.top.content], [2, "1 done today", "Gym"]);

          open = [...open, task("n9", { content: "Book a table", ...due(0) })];
          const added = await call("todoist-today", "add", { content: "  Book a table " });
          assert.deepEqual(added.added, { id: "n9", content: "Book a table", due_date: day(0), today: true });
          assert.deepEqual(fake.seen.find((s) => s.method === "POST" && s.url.pathname === "/api/v1/tasks")!.body, { content: "Book a table", due_string: "today" });

          assert.deepEqual((await call("todoist-today", "brief_lines")).lines, [{ id: "today", label: "Due today", text: "Due today in Todoist: 3 tasks. Book a table, Call the bank, Gym." }]);
          // Reads, one close, one add: nothing is edited or deleted in Todoist.
          assert.deepEqual([...new Set(fake.seen.map((s) => `${s.method} ${s.url.pathname}`))].sort(), ["GET /api/v1/projects", "GET /api/v1/tasks/filter", "POST /api/v1/tasks", "POST /api/v1/tasks/b2/close"]);
        } finally {
          fake.restore();
        }
      });

      test("the medium widget shows three tasks, or two under the line that says Todoist couldn't be read (#979)", async () => {
        await connect();
        await todayTool();
        let fail = false;
        const fake = fakeTodoist((method, url) => {
          if (fail) return Response.json({ error: "Unauthorized" }, { status: 401 });
          if (url.pathname === "/api/v1/tasks/filter") return Response.json({ results: ["a1", "a2", "a3", "a4"].map((id) => task(id, due(0))), next_cursor: null });
          return Response.json({ results: [], next_cursor: null });
        });
        try {
          await call("todoist-today", "refresh");
          const read = await call("todoist-today", "widget_today");
          assert.deepEqual([read.failed, read.count, read.m.length, read.mMore], [false, 4, 3, "+1 more"]);
          fail = true;
          await call("todoist-today", "refresh");
          const kept = await call("todoist-today", "widget_today");
          assert.deepEqual([kept.failed, kept.count, kept.m.length, kept.mMore, kept.l.length], [true, 4, 2, "+2 more", 4], "the line takes the third task's room in medium only");
        } finally {
          fake.restore();
        }
      });

      test("when Todoist can't be read, the last list stays and says why", async () => {
        await connect();
        await todayTool();
        let fail = false;
        const fake = fakeTodoist((method, url) => {
          if (fail) return Response.json({ error: "Unauthorized" }, { status: 401 });
          if (url.pathname === "/api/v1/tasks/filter") return Response.json({ results: [task("a1", { content: "Gym", ...due(0) })], next_cursor: null });
          return Response.json({ results: [], next_cursor: null });
        });
        try {
          await call("todoist-today", "refresh");
          fail = true;
          const r = await call("todoist-today", "refresh");
          assert.equal(r.error, "Todoist refused the secret.", "one plain line, not the connection's words");
          assert.deepEqual(r.due_today.map((x: { id: string }) => x.id), ["a1"], "the last list stays");
          assert.equal((await call("todoist-today", "widget_today")).failed, true);
          assert.deepEqual((await call("todoist-today", "brief_lines")).lines.map((l: { id: string }) => l.id), ["today"], "the brief uses the last list");
          const widget = await call("todoist-today", "widget_today");
          assert.deepEqual([widget.failed, widget.count, widget.shown], [true, 1, "1"], "the widget draws the kept list, and says it couldn't be read");
          assert.match(widget.text, / Todoist refused the secret\. This is the list read on (\d{1,2} \w+|\w+ \d{1,2})(,| at) \d{2}:\d{2}(\s[AP]M)?\.$/);
          // A line kept before 0.5.0, in the connection's own words: the widget's text says the plain line instead (#653).
          const db = new DatabaseSync(join(t.home.capabilities, "todoist-today", "state.db"));
          db.prepare("UPDATE list SET error = ? WHERE one = 1").run("todoist: HTTP 503 from api.todoist.com: upstream connect error");
          db.close();
          assert.match((await call("todoist-today", "widget_today")).text, / Todoist couldn't be read\. This is the list read on /, "a raw line kept from before isn't in the widget's text");
          // Three days on, the kept list isn't today's: the brief says Todoist couldn't be read, and when the last list is from.
          mock.timers.enable({ apis: ["Date"], now: Date.now() + 3 * 86_400_000 });
          try {
            const { lines } = await call("todoist-today", "brief_lines");
            assert.equal(lines.length, 1);
            assert.match(lines[0].text, /^Todoist couldn't be read for this brief, so today's tasks aren't here, and the last list was read on (\d{1,2} [A-Z][a-z]+|[A-Z][a-z]+ \d{1,2})\.$/);
          } finally {
            mock.timers.reset();
          }
        } finally {
          fake.restore();
        }
      });

      test("before the Todoist connection has its token, a refresh says what's missing, and the brief gets no lines", async () => {
        await installFrom(t.platform, join(SEEDS, "todoist"));
        t.platform.approveGrants(USER, "todoist");
        await todayTool();
        const fake = todoist(() => []);
        try {
          const r = await call("todoist-today", "refresh");
          assert.equal(r.refreshed_at, null);
          assert.equal(r.error, "The Todoist connection isn't set up yet.");
          assert.deepEqual(await call("todoist-today", "brief_lines"), { lines: [] });
          assert.equal(fake.seen.length, 0);
        } finally {
          fake.restore();
        }
      });

      test("Daily Brief carries its lines once the owner allows the brief to read them", async () => {
        await connect();
        await todayTool();
        await installFrom(t.platform, join(SEEDS, "telegram"));
        t.platform.setSecret(USER, "telegram", "TELEGRAM_BOT_TOKEN", "123:telegram0test");
        t.platform.approveGrants(USER, "telegram");
        await installFrom(t.platform, join(SEEDS, "daily-brief"));
        t.platform.approveGrants(USER, "daily-brief");
        const fake = todoist(() => [task("b2", { content: "Pay the rent", ...due(-1) }), task("a1", { content: "Gym", ...due(0) })]);
        try {
          await call("todoist-today", "refresh");
          // Installed before the brief, so allowed with it.
          const preview = await call("daily-brief", "preview");
          assert.deepEqual(
            preview.lines.map((l: { tool: string; id: string; text: string }) => [l.tool, l.id, l.text]),
            [
              ["todoist-today", "overdue", "Overdue in Todoist: 1 task. Pay the rent."],
              ["todoist-today", "today", "Due today in Todoist: 1 task. Gym."],
            ],
          );
        } finally {
          fake.restore();
        }
      });

      /** An answer held back until `release()`; `came` settles once the request has come in. */
      const hold = () => {
        let release!: () => void;
        let reached!: () => void;
        const gate = new Promise<void>((r) => (release = r));
        const came = new Promise<void>((r) => (reached = r));
        return { gate, came, release, reached };
      };
      /** Todoist with `open()` due today or overdue: a close takes the task off unless `closed` keeps it (a recurring one). */
      const live = (open: { list: ReturnType<typeof task>[] }, o: { onClose?: (id: string) => Promise<void> | void; onRead?: () => Promise<void> | void } = {}) =>
        fakeTodoist(async (method, url) => {
          const close = /^\/api\/v1\/tasks\/([^/]+)\/close$/.exec(url.pathname);
          if (method === "POST" && close) {
            await o.onClose?.(close[1]);
            open.list = open.list.filter((x) => x.id !== close[1] || x.due.is_recurring);
            return new Response(null, { status: 204 });
          }
          if (url.pathname === "/api/v1/tasks/filter") {
            const list = open.list;
            await o.onRead?.();
            return Response.json({ results: list, next_cursor: null });
          }
          return Response.json({ results: [], next_cursor: null });
        });
      const ids = (r: { due_today: { id: string }[]; done_today: { id: string }[] }) => [r.due_today.map((x) => x.id), r.done_today.map((x) => x.id).sort()];

      test("two ticks at once: neither task comes back, and both are done today", async () => {
        await connect();
        await todayTool();
        const open = { list: [task("a1", { content: "Gym", ...due(0) }), task("b2", { content: "Call the bank", ...due(0) }), task("c3", { content: "Read", ...due(0) })] };
        const a = hold();
        const fake = live(open, { onClose: (id) => (id === "a1" ? (a.reached(), a.gate) : undefined) });
        try {
          await call("todoist-today", "refresh");
          const first = call("todoist-today", "complete", { id: "a1" });
          await a.came;
          await call("todoist-today", "complete", { id: "b2" });
          a.release();
          await first;
          assert.deepEqual(ids(await call("todoist-today", "list_today")), [["c3"], ["a1", "b2"]]);
        } finally {
          fake.restore();
        }
      });

      test("a tick while a refresh reads Todoist isn't undone by the list that refresh read", async () => {
        await connect();
        await todayTool();
        const open = { list: [task("a1", { content: "Gym", ...due(0) }), task("b2", { content: "Call the bank", ...due(0) })] };
        let reading: ReturnType<typeof hold> | null = null;
        const fake = live(open, { onRead: () => (reading ? (reading.reached(), reading.gate) : undefined) });
        try {
          await call("todoist-today", "refresh");
          reading = hold();
          const refreshing = call("todoist-today", "refresh");
          await reading.came;
          await call("todoist-today", "complete", { id: "a1" });
          reading.release();
          assert.deepEqual(ids(await refreshing), [["b2"], ["a1"]]);
        } finally {
          fake.restore();
        }
      });

      test("a refresh while a tick waits for Todoist: what the refresh read stays", async () => {
        await connect();
        await todayTool();
        const open = { list: [task("a1", { content: "Gym", ...due(0) })] };
        const a = hold();
        const fake = live(open, { onClose: () => (a.reached(), a.gate) });
        try {
          await call("todoist-today", "refresh");
          const ticking = call("todoist-today", "complete", { id: "a1" });
          await a.came;
          open.list = [...open.list, task("n9", { content: "Book a table", ...due(0) })];
          await call("todoist-today", "refresh");
          a.release();
          assert.deepEqual(ids(await ticking), [["n9"], ["a1"]]);
        } finally {
          fake.restore();
        }
      });

      test("a recurring task ticked off comes back once Todoist has it due again later today", async () => {
        await connect();
        await todayTool();
        const open = { list: [task("r1", { content: "Water the plants", ...due(0, { date: `${day(0)}T08:00:00`, is_recurring: true, string: "every 4 hours" }) })] };
        const fake = live(open, { onClose: () => void (open.list = [task("r1", { content: "Water the plants", ...due(0, { date: `${day(0)}T12:00:00`, is_recurring: true, string: "every 4 hours" }) })]) });
        try {
          await call("todoist-today", "refresh");
          const ticked = await call("todoist-today", "complete", { id: "r1" });
          assert.deepEqual(ids(ticked), [[], ["r1"]]);
          const r = await call("todoist-today", "refresh");
          assert.deepEqual(r.due_today.map((x: { id: string; time: string | null }) => [x.id, x.time]), [["r1", "12:00"]]);
        } finally {
          fake.restore();
        }
      });

      test("an add while Todoist can't be read again still says it's for today", async () => {
        await connect();
        await todayTool();
        const fake = fakeTodoist((method, url) => {
          if (method === "POST" && url.pathname === "/api/v1/tasks") return Response.json(task("n9", { content: "Book a table", ...due(0) }));
          return Response.json({ error: "Service unavailable" }, { status: 503 });
        });
        try {
          const r = await call("todoist-today", "add", { content: "Book a table" });
          assert.ok(r.error);
          assert.deepEqual(r.added, { id: "n9", content: "Book a table", due_date: day(0), today: true });
        } finally {
          fake.restore();
        }
      });

      test("its pictures' data is today's whatever day it's shown: two overdue, five today", async () => {
        await connect();
        await todayTool();
        await shots("todoist-today");
        const r = await call("todoist-today", "list_today");
        assert.deepEqual([r.overdue.length, r.due_today.length, r.today], [2, 5, day(0)]);
        assert.deepEqual(r.overdue.map((x: { content: string }) => x.content), ["Renew the car insurance", "Send Maja the photos from Saturday"]);
      });
    });
  });

  describe("garmin", () => {
    const KEY = "garmin-personal-api-key-test-only";
    /** A JWT-shaped token that expires `inSeconds` from now. */
    const jwt = (n: number, inSeconds = 86_400) => `h.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + inSeconds })).toString("base64url")}.sig${n}`;
    type Seen = { method: string; url: URL; auth: string | null };
    /** A fake Personal API: `answer` gives each request's response; every request is recorded. */
    const fakeGarmin = (answer: (url: URL, req: Request) => Response) => {
      const seen: Seen[] = [];
      const real = globalThis.fetch;
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const req = new Request(input, init);
        const url = new URL(req.url);
        seen.push({ method: req.method, url, auth: req.headers.get("authorization") });
        return answer(url, req);
      }) as typeof fetch;
      return { seen, restore: () => (globalThis.fetch = real) };
    };
    const TOKEN_PATH = "/personalapitoken-service/personal-api/personal-api-key/token";
    const shelfManifest = () => JSON.parse(text(readShelf(SEEDS).tools.find((x) => x.id === "garmin")!.files["app.json"]));
    const NO_NIGHT = { date: null, sleep_s: null, nap_s: null, deep_s: null, light_s: null, rem_s: null, awake_s: null, score: null, start_gmt: null, end_gmt: null, start_local: null, end_local: null, avg_hr: null, avg_respiration: null, avg_stress: null, awake_count: null };
    /** Garmin's answers in the shape they came when probed, with made-up values (test/fixtures/garmin). */
    const recorded = (name: string) => JSON.parse(readFileSync(resolve(import.meta.dirname, "fixtures/garmin", name), "utf8"));

    test("a connection that only reads: every operation reads, and it reaches the Personal API alone", () => {
      const m = shelfManifest();
      assert.equal(m.kind, "connection");
      assert.deepEqual(m.requires.hosts, ["personal.connectapi.garmin.com"]);
      assert.deepEqual(m.requires.secrets.map((s: { name: string }) => s.name), ["GARMIN_API_KEY"]);
      assert.deepEqual(m.operations.filter((o: { sideEffect: string }) => o.sideEffect !== "read").map((o: { name: string }) => o.name), []);
    });

    test("trades the key for a token once, then reads the last week's sleep, activities, steps and recovery with it; the only POST is the trade", async () => {
      await installFrom(t.platform, join(SEEDS, "garmin"));
      t.platform.setSecret(USER, "garmin", "GARMIN_API_KEY", KEY);
      t.platform.approveGrants(USER, "garmin");
      const token = jwt(1);
      const fake = fakeGarmin((url) => {
        if (url.pathname === TOKEN_PATH) return new Response(`${token}\n`, { headers: { "content-type": "text/plain" } });
        if (url.pathname === "/sleep-service/sleep/dailySleepSummariesByDate") return Response.json([{ id: 5, userProfilePK: 7, calendarDate: "2026-12-21", sleepTimeSeconds: 27000 }]);
        if (url.pathname === "/activitylist-service/activities/search/activities")
          return Response.json([{ activityId: 9, activityName: "Morning run", activityType: { typeKey: "running" }, startTimeLocal: "2026-12-21 07:00:00", duration: 1800.5, distance: 5000, calories: 400, averageHR: 150, maxHR: 170, steps: 5200, extra: 1 }]);
        if (url.pathname.startsWith("/usersummary-service/stats/steps/daily/")) return Response.json([{ calendarDate: "2026-12-21", totalSteps: 9000, stepGoal: 8000, totalDistance: 7000 }]);
        if (url.pathname.startsWith("/hrv-service/hrv/daily/")) return Response.json({ hrvSummaries: [{ calendarDate: "2026-12-21", lastNightAvg: 52 }] });
        if (url.pathname === "/wellness-service/wellness/bodyBattery/reports/daily") return Response.json([{ calendarDate: "2026-12-21", charged: 60, drained: 55, bodyBatteryValuesArray: [[1, 2]] }]);
        return Response.json({ message: "Not Found" }, { status: 404 });
      });
      try {
        const sleep = await call("garmin", "get_sleep", { start: "2026-12-15", end: "2026-12-21" });
        assert.deepEqual(sleep, { start: "2026-12-15", end: "2026-12-21", nights: [{ ...NO_NIGHT, date: "2026-12-21", sleep_s: 27000 }] }, "by name, without Garmin's ids; null where Garmin said nothing");
        const asked = fake.seen.find((s) => s.url.pathname.startsWith("/sleep"))!.url.searchParams;
        assert.deepEqual([asked.get("startDate"), asked.get("endDate")], ["2026-12-15", "2026-12-21"]);
        const acts = await call("garmin", "list_activities", { start: "2026-12-15", end: "2026-12-21", limit: 1 });
        assert.deepEqual(acts.activities, [{ id: 9, name: "Morning run", type: "running", start_local: "2026-12-21 07:00:00", duration_s: 1800.5, distance_m: 5000, calories: 400, average_hr: 150, max_hr: 170, steps: 5200 }]);
        assert.equal(acts.next_offset, 1);
        const steps = await call("garmin", "get_steps");
        assert.deepEqual(steps.days, [{ date: "2026-12-21", steps: 9000, goal: 8000, distance_m: 7000 }]);
        assert.equal((Date.parse(steps.end) - Date.parse(steps.start)) / 86_400_000, 6, "by default, the last week");
        assert.equal(steps.end, new Date(Date.now() + 86_400_000).toISOString().slice(0, 10), "up to tomorrow in UTC: today wherever you are, so last night is in it east of UTC too");
        assert.ok(fake.seen.find((s) => s.url.pathname.startsWith("/usersummary"))!.url.pathname.endsWith(`/${steps.start}/${steps.end}`));
        const recovery = await call("garmin", "get_recovery", { start: "2026-12-15", end: "2026-12-21" });
        assert.deepEqual(recovery.hrv, [{ date: "2026-12-21", last_night_avg_ms: 52, weekly_avg_ms: null, last_night_5min_high_ms: null, status: null }]);
        assert.deepEqual(recovery.body_battery, [{ date: "2026-12-21", charged: 60, drained: 55 }], "without the intraday curve");
        // One trade for the key; then every read is a GET with the token, to the Personal API alone.
        const trades = fake.seen.filter((s) => s.url.pathname === TOKEN_PATH);
        assert.deepEqual(trades.map((s) => [s.method, s.auth]), [["POST", `ApiKey ${KEY}`]]);
        for (const s of fake.seen.filter((s) => s.url.pathname !== TOKEN_PATH)) assert.deepEqual([s.method, s.auth], ["GET", `Bearer ${token}`]);
        for (const s of fake.seen) assert.equal(s.url.host, "personal.connectapi.garmin.com");
        await assert.rejects(call("garmin", "get_sleep", { start: "2026-11-01", end: "2026-12-21" }), /at most 31 days/);
        await assert.rejects(call("garmin", "get_steps", { end: "2026-13-01" }), /2026-13-01 isn't a date\./);
        // An answer of another shape is an error naming what came, never an empty week.
        const before = fake.seen.length;
        globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
          const url = new URL(new Request(input, init).url);
          return url.pathname === TOKEN_PATH ? new Response(token) : Response.json({ dailySleepDTOs: [], user: 1 });
        }) as typeof fetch;
        await assert.rejects(call("garmin", "get_sleep"), /Garmin's answer for sleep from .* wasn't a list: it sent an object with dailySleepDTOs, user\./);
        await assert.rejects(call("garmin", "get_recovery"), /\(under hrvSummaries\): it sent an object with dailySleepDTOs, user\./);
        assert.equal(fake.seen.length, before);
      } finally {
        fake.restore();
      }
    });

    test("sleep and recovery in Garmin's recorded shapes come out by name and type, as their output schemas say; Garmin's ids, profile and device numbers stay out (follow-up to #474)", async () => {
      await installFrom(t.platform, join(SEEDS, "garmin"));
      t.platform.setSecret(USER, "garmin", "GARMIN_API_KEY", KEY);
      t.platform.approveGrants(USER, "garmin");
      const fake = fakeGarmin((url) => {
        if (url.pathname === TOKEN_PATH) return new Response(jwt(2));
        if (url.pathname === "/sleep-service/sleep/dailySleepSummariesByDate") return Response.json(recorded("sleep.json"));
        if (url.pathname.startsWith("/hrv-service/hrv/daily/")) return Response.json(recorded("hrv.json"));
        if (url.pathname === "/wellness-service/wellness/bodyBattery/reports/daily") return Response.json(recorded("body-battery.json"));
        return Response.json({ message: "Not Found" }, { status: 404 });
      });
      try {
        const sleep = await call("garmin", "get_sleep", { start: "2026-12-16", end: "2026-12-22" });
        assert.deepEqual(sleep.nights, [
          {
            date: "2026-12-21",
            sleep_s: 26460,
            nap_s: 1200,
            deep_s: 5400,
            light_s: 14760,
            rem_s: 6300,
            awake_s: 1800,
            score: 84,
            start_gmt: "2026-12-20T23:00:00.000Z",
            end_gmt: "2026-12-21T06:51:00.000Z",
            start_local: "2026-12-21 00:00:00",
            end_local: "2026-12-21 07:51:00",
            avg_hr: 52,
            avg_respiration: 14.5,
            avg_stress: 17.25,
            awake_count: 2,
          },
          { ...NO_NIGHT, date: "2026-12-22", sleep_s: 21000, deep_s: 3600, light_s: 13200, rem_s: 4200, awake_s: 1200, start_gmt: "2026-12-22T00:00:00.000Z", end_gmt: "2026-12-22T06:10:00.000Z", start_local: "2026-12-22 01:00:00", end_local: "2026-12-22 07:10:00", awake_count: 1 },
        ]);
        const recovery = await call("garmin", "get_recovery", { start: "2026-12-16", end: "2026-12-22" });
        assert.deepEqual(recovery.hrv, [
          { date: "2026-12-21", last_night_avg_ms: 52, weekly_avg_ms: 48, last_night_5min_high_ms: 71, status: "BALANCED" },
          { date: "2026-12-22", last_night_avg_ms: null, weekly_avg_ms: 47, last_night_5min_high_ms: null, status: null },
        ]);
        assert.deepEqual(recovery.body_battery, [{ date: "2026-12-21", charged: 61, drained: 55 }]);
        // Nothing of Garmin's own numbering comes out: not the summary's id, the profile or the device.
        const out = JSON.stringify([sleep, recovery]);
        for (const id of ["90000001", "3300000001", "1797829200000", "1797915600000"]) assert.ok(!out.includes(id), `${id} came out`);
        // What came out is what the output schemas say, field for field.
        const ops = Object.fromEntries(shelfManifest().operations.map((o: { name: string; outputSchema: unknown }) => [o.name, o.outputSchema]));
        const items = (op: string, field: string) => ops[op].properties[field].items;
        for (const [op, field, rows] of [["get_sleep", "nights", sleep.nights], ["get_recovery", "hrv", recovery.hrv], ["get_recovery", "body_battery", recovery.body_battery]] as const) {
          const schema = items(op, field);
          for (const row of rows as Record<string, unknown>[]) {
            assert.deepEqual(Object.keys(row), schema.required, `${op} ${field}: the fields the schema names, in its order`);
            for (const [k, v] of Object.entries(row)) assert.ok(v === null || schema.properties[k].type.includes(typeof v), `${op} ${field}.${k} is a ${typeof v}`);
          }
        }
      } finally {
        fake.restore();
      }
    });

    test("renews the token by itself: one that runs out soon, or one Garmin refuses, is traded for a new one", async () => {
      await installFrom(t.platform, join(SEEDS, "garmin"));
      t.platform.setSecret(USER, "garmin", "GARMIN_API_KEY", "garmin-renewal-key-test-only");
      t.platform.approveGrants(USER, "garmin");
      let n = 0;
      let refuse = "";
      const fake = fakeGarmin((url, req) => {
        if (url.pathname === TOKEN_PATH) return new Response(jwt(++n, n === 1 ? 60 : 86_400));
        if (req.headers.get("authorization") === `Bearer ${refuse}`) return new Response("", { status: 401 });
        return Response.json([]);
      });
      try {
        await call("garmin", "get_steps");
        await call("garmin", "get_steps");
        assert.equal(n, 2, "the first token had a minute left: a new one");
        await call("garmin", "get_steps");
        assert.equal(n, 2, "the second still has a day: kept");
        refuse = fake.seen.at(-1)!.auth!.slice("Bearer ".length);
        await call("garmin", "get_steps");
        assert.equal(n, 3, "refused: renewed once, and the call goes through");
      } finally {
        fake.restore();
      }
    });

    test("health on Connections: no key needs setup; a key Garmin takes is connected; one that has run out is expired, saying where to make a new one; a new key brings it back", async () => {
      await installFrom(t.platform, join(SEEDS, "garmin"));
      t.platform.approveGrants(USER, "garmin");
      let refused = false;
      const fake = fakeGarmin((url, req) => {
        if (url.pathname === TOKEN_PATH) return refused && req.headers.get("authorization") === "ApiKey garmin-old-key-test-only" ? new Response("Unauthorized", { status: 401 }) : new Response(jwt(1));
        return Response.json([]);
      });
      const health = async () => {
        const { status, detail } = await t.platform.connectionHealth(USER, "garmin");
        return { status, detail };
      };
      try {
        assert.deepEqual(await health(), { status: "needs_setup", detail: "needs GARMIN_API_KEY" });
        assert.equal(shelfManifest().requires.secrets[0].steps[0].link, "https://connect.garmin.com/app/settings/personalApiToken");
        assert.equal(fake.seen.length, 0, "no key: nothing is sent");
        t.platform.setSecret(USER, "garmin", "GARMIN_API_KEY", "garmin-old-key-test-only");
        assert.equal((await health()).status, "connected");
        refused = true;
        const expired = await health();
        assert.equal(expired.status, "expired");
        assert.equal(expired.detail, "Garmin refused the secret.");
        await assert.rejects(call("garmin", "get_sleep"), /Garmin refused the secret/);
        // A new key, pasted on the same connection: back without installing it again.
        t.platform.setSecret(USER, "garmin", "GARMIN_API_KEY", "garmin-new-key-test-only");
        assert.equal((await health()).status, "connected");
        assert.deepEqual((await call("garmin", "get_sleep")).nights, []);
      } finally {
        fake.restore();
      }
    });

    test("Hewn's own refusal says so, not that the key is refused", async () => {
      await installFrom(t.platform, join(SEEDS, "garmin"));
      t.platform.setSecret(USER, "garmin", "GARMIN_API_KEY", "garmin-egress-key-test-only");
      t.platform.approveGrants(USER, "garmin");
      const fake = fakeGarmin(() => new Response("egress denied: personal.connectapi.garmin.com is not in this capability's approved hosts", { status: 403 }));
      try {
        await assert.rejects(call("garmin", "get_steps"), /The request wasn't sent: personal\.connectapi\.garmin\.com is not in this capability's approved hosts\.$/);
        assert.equal((await t.platform.connectionHealth(USER, "garmin")).status, "broken");
      } finally {
        fake.restore();
      }
    });

    describe("Garmin Trend, through the Garmin connection", () => {
      const day = (n: number) => {
        const d = new Date();
        d.setDate(d.getDate() + n);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      };
      const connect = async () => {
        await installFrom(t.platform, join(SEEDS, "garmin"));
        t.platform.setSecret(USER, "garmin", "GARMIN_API_KEY", KEY);
        t.platform.approveGrants(USER, "garmin");
      };
      const trendTool = async () => {
        await installFrom(t.platform, join(SEEDS, "garmin-trend"));
        t.platform.approveGrants(USER, "garmin-trend");
      };
      /**
       * Garmin with 28 days: the 3 weeks before at HRV 60 and an hour's run a week, the last 7 days at HRV 50 and two.
       * `lag`: the last nights it doesn't have yet (a watch not synced), for sleep, HRV and Body Battery.
       */
      const garmin = (fail: (path: string) => boolean = () => false, lag = 0) =>
        fakeGarmin((url) => {
          if (url.pathname === TOKEN_PATH) return new Response(jwt(1), { headers: { "content-type": "text/plain" } });
          if (fail(url.pathname)) return Response.json({ message: "Service unavailable" }, { status: 503 });
          const days = Array.from({ length: 28 - lag }, (_, i) => day(i - 27));
          if (url.pathname === "/sleep-service/sleep/dailySleepSummariesByDate")
            return Response.json(days.map((d, i) => ({ id: i, calendarDate: d, sleepTimeSeconds: 25200, deepSleepSeconds: 5000, lightSleepSeconds: 14000, remSleepSeconds: 6200, awakeSleepSeconds: 900, sleepScores: { overall: { value: 80 } }, avgSleepStress: 20 })));
          if (url.pathname.startsWith("/usersummary-service/stats/steps/daily/")) return Response.json(days.map((d) => ({ calendarDate: d, totalSteps: 8000, stepGoal: 10000, totalDistance: 6000 })));
          if (url.pathname.startsWith("/hrv-service/hrv/daily/")) return Response.json({ hrvSummaries: days.map((d, i) => ({ calendarDate: d, lastNightAvg: i >= 21 ? 50 : 60, weeklyAvg: 57, status: "BALANCED" })) });
          if (url.pathname === "/wellness-service/wellness/bodyBattery/reports/daily") return Response.json(days.map((d) => ({ calendarDate: d, charged: 60, drained: 58 })));
          if (url.pathname === "/activitylist-service/activities/search/activities") {
            if (url.searchParams.get("start") !== "0" && url.searchParams.get("start") !== null) return Response.json([]);
            const runs = [-24, -17, -10, -3, -1].map((n, i) => ({ activityId: 100 + i, activityName: "Run", activityType: { typeKey: "running" }, startTimeLocal: `${day(n)} 07:00:00`, duration: 3600, distance: 10000 }));
            return Response.json([...runs, { activityId: 200, activityName: "Old", activityType: { typeKey: "running" }, startTimeLocal: `${day(-40)} 07:00:00`, duration: 3600, distance: 1 }]);
          }
          return Response.json({ message: "Not Found" }, { status: 404 });
        });

      test("on Official Tools it needs the Garmin connection; installing it asks for the connection's four reads; Daily Brief reads its lines", async () => {
        const shelf = readShelf(SEEDS).tools;
        const card = () => t.platform.hubCards(USER, shelf).find((c) => c.id === "garmin-trend")!;
        assert.deepEqual(card().missing, ["garmin"]);
        await connect();
        assert.deepEqual(card().missing, []);
        const m = JSON.parse(text(shelf.find((x) => x.id === "garmin-trend")!.files["app.json"]));
        assert.deepEqual(m.requires.apps, [{ id: "garmin", operations: ["get_sleep@1", "get_steps@1", "get_recovery@1", "list_activities@1"] }]);
        const brief = JSON.parse(text(shelf.find((x) => x.id === "daily-brief")!.files["app.json"]));
        assert.deepEqual(brief.requires.apps.find((c: { id: string }) => c.id === "garmin-trend"), { id: "garmin-trend", operations: ["brief_lines@1"], optional: true });
      });

      test("days the sample data saved are sample numbers; days an agent saved are not (follow-up to #834)", async () => {
        await connect();
        await trendTool();
        const saved = await call("garmin-trend", "save_days", { days: [{ in_days: -1, steps: 8000, hrv_ms: 55 }] });
        assert.deepEqual([saved.saved, saved.sample], [true, false], "an agent's days");
        await t.platform.startOver(USER, "garmin-trend", { confirm: "garmin-trend", sample: true });
        const sample = await call("garmin-trend", "trend");
        assert.deepEqual([sample.saved, sample.sample], [true, true], "the sample's days");
      });

      test("reads the last 28 days and draws the trend: the last 7 days against the 21 before; only GETs reach Garmin besides the token", async () => {
        await connect();
        await trendTool();
        const fake = garmin();
        try {
          const r = await call("garmin-trend", "refresh");
          assert.equal(r.error, null);
          assert.equal(r.headline, "More training than the 3 weeks before, and recovery is down.");
          const m = (id: string) => r.measures.find((x: { id: string }) => x.id === id);
          assert.deepEqual([m("training").now, m("training").before, m("training").direction], [120, 60, "up"]);
          assert.deepEqual([m("hrv").now, m("hrv").before, m("hrv").direction, m("hrv").better], [50, 60, "down", false]);
          assert.deepEqual([m("sleep").now, m("sleep").direction, m("steps").now, m("body_battery").now], [7, "steady", 8000, 60]);
          assert.deepEqual(r.weeks.map((w: { training_min: number; activities: number }) => [w.training_min, w.activities]), [[60, 1], [60, 1], [60, 1], [120, 2]]);
          assert.deepEqual(r.weeks[3].kinds, [{ kind: "running", label: "Running", minutes: 120 }]);
          assert.deepEqual(r.last_night, { date: day(0), sleep_s: 25200, sleep_score: 80, hrv_ms: 50, hrv_week_ms: 57, hrv_status: "Balanced", bb_charged: 60 });
          assert.equal(r.days.length, 28);
          const sleepAsked = fake.seen.find((s) => s.url.pathname === "/sleep-service/sleep/dailySleepSummariesByDate")!.url.searchParams;
          assert.deepEqual([sleepAsked.get("startDate"), sleepAsked.get("endDate")], [day(-27), day(0)], "four weeks, ending today");
          assert.deepEqual([...new Set(fake.seen.filter((s) => s.url.pathname !== TOKEN_PATH).map((s) => s.method))], ["GET"]);
          // Kept: the widget and an agent get the same numbers without Garmin.
          fake.restore();
          const again = await call("garmin-trend", "trend");
          assert.deepEqual(again.measures, r.measures);
          const w = await call("garmin-trend", "widget_trend");
          assert.deepEqual([w.hrv, w.hrvStatus, w.hrvArrow, w.hrvTone, w.sleep], [50, "Balanced", "↓", "low", "7 h 00 min"]);
          assert.deepEqual(w.bars.map((b: { now: boolean }) => b.now), [false, false, false, true]);
          assert.deepEqual((await call("garmin-trend", "brief_lines")).lines.map((l: { id: string }) => l.id), ["last_night", "trend"]);
        } finally {
          fake.restore();
        }
      });

      test("a source Garmin can't give leaves its days as they were and says why; the others are read", async () => {
        await connect();
        await trendTool();
        let fake = garmin();
        try {
          await call("garmin-trend", "refresh");
        } finally {
          fake.restore();
        }
        fake = garmin((path) => path.startsWith("/hrv-service/"));
        try {
          const r = await call("garmin-trend", "refresh");
          assert.equal(r.error, "Heart rate variability and Body Battery couldn't be read from Garmin.", "one plain line naming the part not read: the connection's words go to the log");
          assert.equal(r.last_night.hrv_ms, 50, "the HRV kept from before stays");
          assert.equal(r.measures.find((x: { id: string }) => x.id === "steps").now, 8000);
          assert.equal((await call("garmin-trend", "widget_trend")).failed, true);
        } finally {
          fake.restore();
        }
        // Two parts not read: "Part of".
        fake = garmin((path) => path.startsWith("/hrv-service/") || path.startsWith("/sleep-service/"));
        try {
          assert.equal((await call("garmin-trend", "refresh")).error, "Part of Garmin couldn't be read.");
        } finally {
          fake.restore();
        }
      });

      test("only the window's 28 days are kept: a day that falls out of it is deleted at the next read", async () => {
        await connect();
        await trendTool();
        const fake = garmin();
        try {
          // Today a day or two apart: the window moves on between the two reads (UTC−12, then UTC+14).
          writeConfig(t.home, { timeZone: "Etc/GMT+12" });
          const first = await call("garmin-trend", "refresh");
          writeConfig(t.home, { timeZone: "Etc/GMT-14" });
          const second = await call("garmin-trend", "refresh");
          assert.ok(first.days[0].date < second.days[0].date, `${first.days[0].date} → ${second.days[0].date}`);
          const db = new DatabaseSync(join(t.home.capabilities, "garmin-trend", "state.db"), { readOnly: true });
          try {
            assert.deepEqual({ ...(db.prepare("SELECT MIN(date) AS first, MAX(date) AS last, COUNT(*) AS n FROM days").get() as object) }, { first: second.days[0].date, last: second.today, n: 28 });
          } finally {
            db.close();
          }
        } finally {
          fake.restore();
        }
      });

      test("the brief names a night that isn't last night by its weekday (the watch not synced yet)", async () => {
        await connect();
        await trendTool();
        const fake = garmin(undefined, 1);
        try {
          const r = await call("garmin-trend", "refresh");
          assert.equal(r.last_night.date, day(-1));
          const night = new Intl.DateTimeFormat("en", { weekday: "long", timeZone: "UTC" }).format(new Date(`${day(-1)}T12:00:00Z`));
          const line = (await call("garmin-trend", "brief_lines")).lines.find((l: { id: string }) => l.id === "last_night");
          assert.equal(line.text, `The night to ${night}: slept 7 h 00 min (score 80), HRV 50 ms (balanced), Body Battery +60.`);
        } finally {
          fake.restore();
        }
        // Synced: last night again.
        const synced = garmin();
        try {
          await call("garmin-trend", "refresh");
          assert.match((await call("garmin-trend", "brief_lines")).lines.find((l: { id: string }) => l.id === "last_night").text, /^Last night: /);
        } finally {
          synced.restore();
        }
      });

      test("before the Garmin connection has its key, a refresh says what's missing, and the brief gets no lines", async () => {
        await installFrom(t.platform, join(SEEDS, "garmin"));
        t.platform.approveGrants(USER, "garmin");
        await trendTool();
        const r = await call("garmin-trend", "refresh");
        assert.equal(r.refreshed_at, null);
        assert.equal(r.error, "The Garmin connection isn't set up yet.");
        assert.deepEqual(await call("garmin-trend", "brief_lines"), { lines: [] });
      });

      test("its pictures' data is four weeks up to today, whatever day it's shown: more training in the last 7 days, HRV down", async () => {
        await connect();
        await trendTool();
        await shots("garmin-trend");
        const r = await call("garmin-trend", "trend");
        assert.equal(r.days.filter((d: { hrv_ms: number | null }) => d.hrv_ms !== null).length, 28);
        assert.deepEqual([r.measures[0].direction, r.measures[2].direction], ["up", "down"]);
        assert.equal(r.last_night.date, day(0));
      });
    });

    describe("Running Log, with runs from the Garmin connection", () => {
      const day = (n: number) => {
        const d = new Date();
        d.setDate(d.getDate() + n);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      };
      const ACTIVITIES = "/activitylist-service/activities/search/activities";
      const act = (id: number, type: string, date: string, distance: number | null, duration: number | null, name = "Running") => ({ activityId: id, activityName: name, activityType: { typeKey: type }, startTimeLocal: `${date} 07:00:00`, duration, distance });
      /** Garmin with these activities, `limit` at a time from `start` (the offset), as the Personal API pages them; or a status for every request. */
      const garmin = (acts: () => object[], status = 200) =>
        fakeGarmin((url) => {
          if (status !== 200) return new Response("", { status });
          if (url.pathname === TOKEN_PATH) return new Response(jwt(1), { headers: { "content-type": "text/plain" } });
          if (url.pathname !== ACTIVITIES) return Response.json({ message: "Not Found" }, { status: 404 });
          const start = Number(url.searchParams.get("start") ?? 0);
          return Response.json(acts().slice(start, start + Number(url.searchParams.get("limit") ?? 20)));
        });
      const asked = (fake: { seen: Seen[] }) => fake.seen.filter((s) => s.url.pathname === ACTIVITIES).map((s) => [s.url.searchParams.get("startDate"), s.url.searchParams.get("endDate"), s.url.searchParams.get("start")]);
      const log = async () => {
        await installFrom(t.platform, join(SEEDS, "garmin"));
        t.platform.setSecret(USER, "garmin", "GARMIN_API_KEY", KEY);
        t.platform.approveGrants(USER, "garmin");
        await installFrom(t.platform, join(SEEDS, "running-log"));
        t.platform.approveGrants(USER, "running-log");
      };
      type Listed = { runId: string; date: string; distanceKm: number; durationSeconds: number; notes?: string; fromGarmin?: boolean };
      const runs = async () => (await call("running-log", "list_runs")).runs as Listed[];

      test("runs come in: only runs (no ride), km and seconds converted, Garmin's name as the note, page after page; a second import adds nothing", async () => {
        await log();
        // 120 activities: a page of 100, then 20. A run on the second page comes in too.
        const acts = [
          act(1, "running", day(-1), 5012.4, 1500.6, "Easy run"),
          act(2, "cycling", day(-1), 30000, 3600, "Ride"),
          act(3, "trail_running", day(-2), 8000, 2900),
          act(4, "treadmill_running", day(-3), 6000, 1800),
          act(5, "track_running", day(-4), 4000, 1000),
          act(6, "running", day(-5), null, 1200),
          act(7, "running", day(-5), 3000, null),
          ...Array.from({ length: 103 }, (_, i) => act(100 + i, "walking", day(-6), 2000, 1500)),
          act(9, "running", day(-6), 10000, 3300, "Long one"),
          ...Array.from({ length: 9 }, (_, i) => act(300 + i, "strength_training", day(-7), 0, 1800)),
        ];
        assert.equal(acts.length, 120);
        const fake = garmin(() => acts);
        try {
          assert.deepEqual(await call("running-log", "garmin_status"), { connected: true, lastImportAt: null }, "the button shows before the first import");
          const r = await call("running-log", "import_runs");
          assert.deepEqual(r, { added: 5, matched: 0, from: day(-29), to: day(1) }, "no problem");
          assert.deepEqual(asked(fake).slice(-2), [[day(-29), day(1), "0"], [day(-29), day(1), "100"]], "the last 30 days, a page at a time");
          const listed = await runs();
          assert.deepEqual(listed.map((x) => [x.date, x.distanceKm, x.durationSeconds, x.notes ?? null, x.fromGarmin]), [
            [day(-6), 10, 3300, "Long one", true],
            [day(-4), 4, 1000, null, true],
            [day(-3), 6, 1800, null, true],
            [day(-2), 8, 2900, null, true],
            [day(-1), 5.01, 1501, "Easy run", true],
          ]);
          const before = fake.seen.length;
          assert.deepEqual(await call("running-log", "import_runs"), { added: 0, matched: 0, from: day(-2), to: day(1) }, "from 2 days before the last import's end");
          assert.deepEqual(asked({ seen: fake.seen.slice(before) }), [[day(-2), day(1), "0"], [day(-2), day(1), "100"]]);
          assert.equal((await runs()).length, 5);
          assert.equal((await call("running-log", "garmin_status")).connected, true);
        } finally {
          fake.restore();
        }
      });

      test("a run typed by hand on the same day and within 10% is matched, not counted twice; one further off isn't", async () => {
        await log();
        await call("running-log", "record_run", { distanceKm: 10, durationSeconds: 3000, date: day(-1) });
        await call("running-log", "record_run", { distanceKm: 10, durationSeconds: 3000, date: day(-3) });
        const fake = garmin(() => [act(1, "running", day(-1), 10500, 3100), act(2, "running", day(-3), 14000, 4200)]);
        try {
          const r = await call("running-log", "import_runs");
          assert.deepEqual([r.added, r.matched], [1, 1]);
          assert.deepEqual((await runs()).map((x) => [x.date, x.distanceKm, !!x.fromGarmin]), [[day(-3), 10, false], [day(-3), 14, true], [day(-1), 10, true]], "the hand-typed run keeps its numbers");
          assert.equal((await call("running-log", "get_summary", { from: day(-1), to: day(-1) })).totalDistanceKm, 10);
          assert.deepEqual(await call("running-log", "import_runs").then((x) => [x.added, x.matched]), [0, 0]);
        } finally {
          fake.restore();
        }
      });

      test("Garmin's name is a run's note only when someone wrote it: its default names (place and kind) are left out", async () => {
        await log();
        const names = ["Stockholm Running", "running", "Treadmill Running", "Trail Running", "TRACK RUNNING", "Long run with Maja", "Easy run", "Intervals at the track"];
        const fake = garmin(() => names.map((name, i) => act(i + 1, "running", day(-1 - i), 5000 + i * 1000, 1500, name)));
        try {
          await call("running-log", "import_runs");
          assert.deepEqual((await runs()).map((x) => x.notes ?? null).filter(Boolean).sort(), ["Easy run", "Intervals at the track", "Long run with Maja"]);
          assert.equal((await runs()).length, names.length);
        } finally {
          fake.restore();
        }
      });

      test("a hand-typed run goes to the closest Garmin run of its day, not the first Garmin lists", async () => {
        await log();
        await call("running-log", "record_run", { distanceKm: 10, durationSeconds: 3000, date: day(-1), notes: "By hand" });
        // Newest first, as Garmin lists them: the 9.5 km comes before the 10.0 km, and both are within 10%.
        const fake = garmin(() => [act(2, "running", day(-1), 9500, 2900, "Later"), act(1, "running", day(-1), 10000, 3050, "Morning")]);
        try {
          assert.deepEqual(await call("running-log", "import_runs").then((x) => [x.added, x.matched]), [1, 1]);
          assert.deepEqual((await runs()).map((x) => [x.distanceKm, x.notes, !!x.fromGarmin]).sort(), [[10, "By hand", true], [9.5, "Later", true]].sort());
          assert.equal((await call("running-log", "delete_run", { runId: (await runs()).find((x) => x.notes === "By hand")!.runId })).run.garminId, 1, "the 10.0 km is the one matched");
        } finally {
          fake.restore();
        }
      });

      test("a run from Garmin that's deleted stays deleted at the next import; put back, it's Garmin's again and still isn't doubled", async () => {
        await log();
        const fake = garmin(() => [act(1, "running", day(-1), 5000, 1500)]);
        try {
          await call("running-log", "import_runs");
          const [run] = await runs();
          const deleted = await call("running-log", "delete_run", { runId: run.runId });
          assert.equal(deleted.run.garminId, 1);
          assert.equal((await call("running-log", "import_runs")).added, 0);
          assert.deepEqual(await runs(), []);
          assert.deepEqual(await call("running-log", "restore_run", { run: deleted.run }), { runId: run.runId });
          assert.deepEqual(await runs(), [run], "the same id, from Garmin");
          assert.deepEqual(await call("running-log", "import_runs").then((x) => [x.added, x.matched]), [0, 0]);
          await assert.rejects(call("running-log", "restore_run", { run: deleted.run }), / failed: That run is already in the log\.$/);
          // Deleted again: skipped again.
          await call("running-log", "delete_run", { runId: run.runId });
          assert.equal((await call("running-log", "import_runs")).added, 0);
        } finally {
          fake.restore();
        }
      });

      test("Garmin refusing the secret, or failing, says so in one plain line, as the owner's to fix and not a failure; nothing comes in", async () => {
        await log();
        const quiet = mock.method(console, "log", () => {});
        let fake = garmin(() => [], 401);
        try {
          assert.deepEqual(await call("running-log", "import_runs").then((x) => [x.added, x.problem]), [0, "Garmin refused the secret."]);
          fake.restore();
          fake = garmin(() => [], 503);
          assert.deepEqual(await call("running-log", "import_runs").then((x) => [x.added, x.problem]), [0, "Garmin couldn't be read."]);
          // Garmin's limit on requests used up: the same plain line, never a failure of the app.
          fake.restore();
          fake = garmin(() => [], 429);
          assert.deepEqual(await call("running-log", "import_runs").then((x) => [x.added, x.problem]), [0, "Garmin couldn't be read."]);
          assert.deepEqual(await runs(), []);
          assert.deepEqual(await t.platform.recentFailures(USER, "running-log"), [], "no failure kept for Running Log");
          assert.equal((await call("running-log", "garmin_status")).connected, true, "there, but failing: the button stays and says why when pressed");
        } finally {
          fake.restore();
          quiet.mock.restore();
        }
      });

      test("the Garmin connection without its secret: Connect Garmin", async () => {
        await installFrom(t.platform, join(SEEDS, "garmin"));
        t.platform.approveGrants(USER, "garmin");
        await installFrom(t.platform, join(SEEDS, "running-log"));
        t.platform.approveGrants(USER, "running-log");
        assert.equal((await call("running-log", "import_runs")).problem, "Connect Garmin to bring in your runs.");
        assert.deepEqual(await call("running-log", "garmin_status"), { connected: false, lastImportAt: null });
      });
    });
  });

  describe("notion", () => {
    const TOKEN = "ntn_1234567890test0token0only0abcdef";
    const DB = "11111111-1111-1111-1111-111111111111";
    const ITEM = "22222222-2222-2222-2222-222222222222";
    type Seen = { method: string; url: URL; auth: string | null; version: string | null; body: any };
    /** A fake api.notion.com: `answer` gives each request's response; every request is recorded. */
    const fakeNotion = (answer: (method: string, url: URL, body: any) => Response | Promise<Response>) => {
      const seen: Seen[] = [];
      const real = globalThis.fetch;
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const req = new Request(input, init);
        const url = new URL(req.url);
        const raw = await req.text();
        const body = raw ? JSON.parse(raw) : undefined;
        seen.push({ method: req.method, url, auth: req.headers.get("authorization"), version: req.headers.get("notion-version"), body });
        return answer(req.method, url, body);
      }) as typeof fetch;
      return { seen, restore: () => (globalThis.fetch = real) };
    };
    const rich = (s: string) => [{ type: "text", plain_text: s, text: { content: s } }];
    const database = (properties: Record<string, unknown>) => ({ object: "database", id: DB, title: rich("Groceries"), url: "https://www.notion.so/groceries", properties });
    const NAME = { id: "title", name: "Name", type: "title", title: {} };
    const STATUS = {
      id: "st",
      name: "Status",
      type: "status",
      status: {
        options: [{ id: "o1", name: "Not started" }, { id: "o2", name: "In progress" }, { id: "o3", name: "Bought" }, { id: "o4", name: "Skipped" }],
        groups: [{ name: "To-do", option_ids: ["o1"] }, { name: "In progress", option_ids: ["o2"] }, { name: "Complete", option_ids: ["o3", "o4"] }],
      },
    };
    const page = {
      object: "page", id: ITEM, url: "https://www.notion.so/milk", created_time: "2026-12-01T10:00:00.000Z", last_edited_time: "2026-12-02T10:00:00.000Z",
      parent: { type: "database_id", database_id: DB },
      properties: {
        Name: { id: "title", type: "title", title: rich("Milk") },
        Status: { id: "st", type: "status", status: { id: "o1", name: "Not started" } },
        Tags: { id: "tg", type: "multi_select", multi_select: [{ id: "t1", name: "dairy" }] },
        Due: { id: "du", type: "date", date: { start: "2026-12-24", end: "2026-12-26" } },
        Count: { id: "co", type: "number", number: 2 },
        Note: { id: "no", type: "rich_text", rich_text: rich("Oat") },
        Next: { id: "nx", type: "formula", formula: { type: "date", date: { start: "2026-12-25", end: null, time_zone: null } } },
      },
    };
    const connect = async () => {
      await installFrom(t.platform, join(SEEDS, "notion"));
      t.platform.setSecret(USER, "notion", "NOTION_TOKEN", TOKEN);
      t.platform.approveGrants(USER, "notion");
    };

    test("a connection that reads and writes two things: it reaches api.notion.com alone, and has nothing that deletes, archives or sets other properties", () => {
      const m = JSON.parse(text(readShelf(SEEDS).tools.find((x) => x.id === "notion")!.files["app.json"]));
      assert.equal(m.kind, "connection");
      assert.deepEqual(m.requires.hosts, ["api.notion.com"]);
      assert.deepEqual(m.operations.filter((o: { sideEffect: string }) => o.sideEffect !== "read").map((o: { name: string; sideEffect: string }) => `${o.name}:${o.sideEffect}`), ["mark_done:write", "mark_undone:write", "add_item:write"]);
      const src = text(readShelf(SEEDS).tools.find((x) => x.id === "notion")!.files["src/index.ts"]);
      assert.doesNotMatch(src, /"DELETE"|archived:|in_trash:/);
    });

    test("lists the databases it sees with their properties, and a database's items with plain values, a page at a time", async () => {
      await connect();
      const fake = fakeNotion((method, url) => {
        if (method === "POST" && url.pathname === "/v1/search") return Response.json({ object: "list", results: [database({ Name: NAME, Status: STATUS, Tags: { id: "tg", name: "Tags", type: "multi_select", multi_select: { options: [{ id: "t1", name: "dairy" }] } } })], has_more: true, next_cursor: "c2" });
        if (method === "GET" && url.pathname === `/v1/databases/${DB}`) return Response.json(database({ Name: NAME, Status: STATUS }));
        if (method === "POST" && url.pathname === `/v1/databases/${DB}/query`) return Response.json({ object: "list", results: [page], has_more: false, next_cursor: null });
        return Response.json({ object: "error", status: 404, code: "object_not_found", message: "Could not find database" }, { status: 404 });
      });
      try {
        const dbs = await call("notion", "list_databases", { page_size: 10 });
        assert.deepEqual(dbs, {
          databases: [{ id: DB, title: "Groceries", url: "https://www.notion.so/groceries", properties: [
                { name: "Name", type: "title" },
                {
                  name: "Status",
                  type: "status",
                  options: ["Not started", "In progress", "Bought", "Skipped"],
                  groups: [{ name: "To-do", options: ["Not started"] }, { name: "In progress", options: ["In progress"] }, { name: "Complete", options: ["Bought", "Skipped"] }],
                },
                { name: "Tags", type: "multi_select", options: ["dairy"] },
              ],
            },
          ],
          next_cursor: "c2",
          hint: null,
        });
        assert.deepEqual(fake.seen[0].body, { filter: { property: "object", value: "database" }, page_size: 10 });
        const items = await call("notion", "list_items", { database_id: DB, cursor: "abc" });
        assert.deepEqual(items.items, [{ id: ITEM, title: "Milk", url: "https://www.notion.so/milk", properties: { Name: "Milk", Status: "Not started", Tags: ["dairy"], Due: "2026-12-24", "Due end": "2026-12-26", Count: 2, Note: "Oat", Next: "2026-12-25" }, created_time: "2026-12-01T10:00:00.000Z", last_edited_time: "2026-12-02T10:00:00.000Z", done: false }]);
        assert.equal(items.done_property, "Status");
        assert.equal(items.next_cursor, null);
        assert.deepEqual(fake.seen.at(-1)!.body, { page_size: 30, start_cursor: "abc" });
        await assert.rejects(call("notion", "list_items", { database_id: "33333333333333333333333333333333" }), /isn't there, or isn't shared with the secret\.$/);
        for (const s of fake.seen) assert.deepEqual([s.url.host, s.auth, s.version], ["api.notion.com", `Bearer ${TOKEN}`, "2022-06-28"]);
      } finally {
        fake.restore();
      }
    });

    test("says whether each item is done by mark_done's rule, and lists only the items not done (or done) when asked", async () => {
      await connect();
      let schema: Record<string, unknown> = { Name: NAME, Status: STATUS };
      const at = (status: { id: string; name: string } | null, extra: Record<string, unknown> = {}) => ({ ...page, properties: { ...page.properties, Status: { id: "st", type: "status", status }, ...extra } });
      let results: unknown[] = [];
      const fake = fakeNotion((method, url) => {
        if (method === "GET" && url.pathname === `/v1/databases/${DB}`) return Response.json(database(schema));
        if (method === "POST" && url.pathname === `/v1/databases/${DB}/query`) return Response.json({ object: "list", results, has_more: false, next_cursor: null });
        return Response.json({ message: "no" }, { status: 400 });
      });
      const queries = () => fake.seen.filter((s) => s.method === "POST").map((s) => s.body);
      const done = async (input: Record<string, unknown> = {}) => (await call("notion", "list_items", { database_id: DB, ...input })).items.map((i: { done: boolean | null }) => i.done);
      try {
        // A status: done for any option in its Complete group (Bought, Skipped), not for the others.
        results = [at({ id: "o1", name: "Not started" }), at({ id: "o2", name: "In progress" }), at({ id: "o3", name: "Bought" }), at({ id: "o4", name: "Skipped" })];
        assert.deepEqual(await done(), [false, false, true, true]);
        assert.equal(queries().at(-1).filter, undefined, "no filter asked for, none sent");
        // Not done: Notion leaves out every Complete option, so the cursor pages through open items only.
        results = [];
        await done({ done: false });
        assert.deepEqual(queries().at(-1), { page_size: 30, filter: { and: [{ property: "st", status: { does_not_equal: "Bought" } }, { property: "st", status: { does_not_equal: "Skipped" } }] } });
        await done({ done: true, page_size: 5 });
        assert.deepEqual(queries().at(-1), { page_size: 5, filter: { or: [{ property: "st", status: { equals: "Bought" } }, { property: "st", status: { equals: "Skipped" } }] } });
        // One checkbox and no status: the checkbox decides, as for mark_done.
        schema = { Name: NAME, Got: { id: "gt", name: "Got", type: "checkbox", checkbox: {} } };
        results = [at(null, { Got: { id: "gt", type: "checkbox", checkbox: true } }), at(null, { Got: { id: "gt", type: "checkbox", checkbox: false } })];
        assert.deepEqual(await done(), [true, false]);
        await done({ done: false });
        assert.deepEqual(queries().at(-1).filter, { property: "gt", checkbox: { equals: false } });
        // Two ways to mark done: null until one is named, and a filter on neither is refused with which there are.
        schema = { Name: NAME, Status: STATUS, Got: { id: "gt", name: "Got", type: "checkbox", checkbox: {} } };
        results = [at({ id: "o3", name: "Bought" }, { Got: { id: "gt", type: "checkbox", checkbox: false } })];
        const both = await call("notion", "list_items", { database_id: DB });
        assert.equal(both.done_property, "Status", "one status decides, a checkbox beside it doesn't count");
        schema = { Name: NAME, Got: { id: "gt", name: "Got", type: "checkbox", checkbox: {} }, Paid: { id: "pd", name: "Paid", type: "checkbox", checkbox: {} } };
        results = [at(null, { Got: { id: "gt", type: "checkbox", checkbox: true }, Paid: { id: "pd", type: "checkbox", checkbox: false } })];
        const two = await call("notion", "list_items", { database_id: DB });
        assert.deepEqual([two.done_property, two.items[0].done], [null, null]);
        const sent = queries().length;
        await assert.rejects(call("notion", "list_items", { database_id: DB, done: false }), /more than one way to mark done \(Got, Paid\): name one as property/);
        assert.equal(queries().length, sent, "nothing is queried for a filter it can't apply");
        assert.deepEqual(await done({ property: "Paid" }), [false]);
        await assert.rejects(call("notion", "list_items", { database_id: DB, property: "Name" }), /Name isn't a status or checkbox property of the database: it has Got, Paid\./);
        // A status with no Complete option: nothing is done, and only-done asks Notion nothing.
        schema = { Name: NAME, Status: { ...STATUS, status: { ...STATUS.status, groups: STATUS.status.groups.slice(0, 2) } } };
        results = [at({ id: "o3", name: "Bought" })];
        assert.deepEqual(await done(), [false]);
        const none = queries().length;
        assert.deepEqual(await call("notion", "list_items", { database_id: DB, done: true }), { database_id: DB, done_property: "Status", items: [], next_cursor: null });
        assert.equal(queries().length, none);
      } finally {
        fake.restore();
      }
    });

    test("marks an item done: its status to the first Complete option, or its checkbox, and sends no other property", async () => {
      await connect();
      let schema: Record<string, unknown> = { Name: NAME, Status: STATUS, Urgent: { id: "ur", name: "Urgent", type: "checkbox", checkbox: {} } };
      let current: any = page;
      const fake = fakeNotion((method, url) => {
        if (method === "GET" && url.pathname === `/v1/pages/${ITEM}`) return Response.json(current);
        if (method === "GET" && url.pathname === `/v1/databases/${DB}`) return Response.json(database(schema));
        if (method === "PATCH" && url.pathname === `/v1/pages/${ITEM}`) return Response.json(page);
        return Response.json({ message: "no" }, { status: 400 });
      });
      const patches = () => fake.seen.filter((s) => s.method === "PATCH").map((s) => s.body);
      try {
        assert.deepEqual(await call("notion", "mark_done", { item_id: ITEM }), { id: ITEM, property: "Status", value: "Bought", was: "Not started" });
        assert.deepEqual(await call("notion", "mark_done", { item_id: ITEM, property: "Urgent" }), { id: ITEM, property: "Urgent", value: true });
        assert.deepEqual(patches(), [{ properties: { st: { status: { name: "Bought" } } } }, { properties: { ur: { checkbox: true } } }]);
        await assert.rejects(call("notion", "mark_done", { item_id: ITEM, property: "Name" }), /Name isn't a status or checkbox property of the database: it has Status, Urgent\./);
        await assert.rejects(call("notion", "mark_done", { item_id: ITEM, property: "__proto__" }), /isn't a status or checkbox property/);
        schema = { Name: NAME, Done: { id: "dn", name: "Done", type: "checkbox", checkbox: {} } };
        assert.deepEqual(await call("notion", "mark_done", { item_id: ITEM }), { id: ITEM, property: "Done", value: true });
        schema = { Name: NAME, Done: { id: "dn", name: "Done", type: "checkbox", checkbox: {} }, Bought: { id: "bt", name: "Bought", type: "checkbox", checkbox: {} } };
        await assert.rejects(call("notion", "mark_done", { item_id: ITEM }), /more than one way to mark done \(Done, Bought\): name one as property/);
        assert.equal(patches().length, 3);
        // Done already: an item Skipped (in the Complete group) or ticked is left as it is, with nothing sent.
        schema = { Name: NAME, Status: STATUS, Done: { id: "dn", name: "Done", type: "checkbox", checkbox: {} } };
        current = { ...page, properties: { ...page.properties, Status: { id: "st", type: "status", status: { id: "o4", name: "Skipped" } }, Done: { id: "dn", type: "checkbox", checkbox: true } } };
        assert.deepEqual(await call("notion", "mark_done", { item_id: ITEM }), { id: ITEM, property: "Status", value: "Skipped" });
        assert.deepEqual(await call("notion", "mark_done", { item_id: ITEM, property: "Done" }), { id: ITEM, property: "Done", value: true });
        assert.equal(patches().length, 3);
        // Not done again (#682): the status to the first To-do option, or the checkbox cleared; one not done is left.
        current = { ...page, properties: { ...page.properties, Status: { id: "st", type: "status", status: { id: "o3", name: "Bought" } }, Done: { id: "dn", type: "checkbox", checkbox: true } } };
        assert.deepEqual(await call("notion", "mark_undone", { item_id: ITEM, property: "Status" }), { id: ITEM, property: "Status", value: "Not started" });
        assert.deepEqual(await call("notion", "mark_undone", { item_id: ITEM, property: "Done" }), { id: ITEM, property: "Done", value: false });
        assert.deepEqual(patches().slice(3), [{ properties: { st: { status: { name: "Not started" } } } }, { properties: { dn: { checkbox: false } } }]);
        current = page;
        assert.deepEqual(await call("notion", "mark_undone", { item_id: ITEM, property: "Status" }), { id: ITEM, property: "Status", value: "Not started" });
        assert.equal(patches().length, 5);
        // Set back to the option it had before (#722): In progress stays In progress. One that means done, or one the
        // status doesn't have, isn't used.
        current = { ...page, properties: { ...page.properties, Status: { id: "st", type: "status", status: { id: "o2", name: "In progress" } } } };
        assert.deepEqual(await call("notion", "mark_done", { item_id: ITEM }), { id: ITEM, property: "Status", value: "Bought", was: "In progress" });
        current = { ...page, properties: { ...page.properties, Status: { id: "st", type: "status", status: { id: "o3", name: "Bought" } } } };
        assert.deepEqual(await call("notion", "mark_undone", { item_id: ITEM, to: "In progress" }), { id: ITEM, property: "Status", value: "In progress" });
        assert.deepEqual(await call("notion", "mark_undone", { item_id: ITEM, to: "Skipped" }), { id: ITEM, property: "Status", value: "Not started" });
        assert.deepEqual(await call("notion", "mark_undone", { item_id: ITEM, to: "Gone" }), { id: ITEM, property: "Status", value: "Not started" });
        assert.deepEqual(patches().slice(5).map((b: any) => b.properties.st.status.name), ["Bought", "In progress", "Not started", "Not started"]);
        for (const s of fake.seen) assert.ok(!JSON.stringify(s.body ?? {}).match(/archived|in_trash/), "nothing archives");
      } finally {
        fake.restore();
      }
    });

    test("adds an item with its title and plain property values; refuses a property it doesn't know or can't set", async () => {
      await connect();
      const fake = fakeNotion((method, url) => {
        if (method === "GET" && url.pathname === `/v1/databases/${DB}`) return Response.json(database({ Name: NAME, Status: STATUS, Count: { id: "co", name: "Count", type: "number", number: {} }, Due: { id: "du", name: "Due", type: "date", date: {} }, Who: { id: "wh", name: "Who", type: "people", people: {} }, Tags: { id: "tg", name: "Tags", type: "multi_select", multi_select: { options: [{ id: "t1", name: "Dairy" }] } } }));
        if (method === "POST" && url.pathname === "/v1/pages") return Response.json({ ...page, id: ITEM });
        return Response.json({ message: "no" }, { status: 400 });
      });
      try {
        assert.deepEqual(await call("notion", "add_item", { database_id: DB, title: "Bread", properties: { Count: 1, Due: "2026-12-24", Status: "In progress", Tags: ["Dairy"] } }), { id: ITEM, url: "https://www.notion.so/milk" });
        const sent = fake.seen.find((s) => s.method === "POST")!.body;
        assert.deepEqual(sent, { parent: { database_id: DB }, properties: { title: { title: [{ type: "text", text: { content: "Bread" } }] }, co: { number: 1 }, du: { date: { start: "2026-12-24" } }, st: { status: { name: "In progress" } }, tg: { multi_select: [{ name: "Dairy" }] } } });
        await assert.rejects(call("notion", "add_item", { database_id: DB, title: "Bread", properties: { Price: 3 } }), /no property Price: it has Name, Status, Count, Due, Who, Tags/);
        await assert.rejects(call("notion", "add_item", { database_id: DB, title: "Bread", properties: { Tags: ["Diary"] } }), /Tags has no option Diary: it has Dairy\. add_item doesn't add options\./);
        await assert.rejects(call("notion", "add_item", { database_id: DB, title: "Bread", properties: { Due: "12/24/2026" } }), /Due is a date property: give it an ISO date/);
        await assert.rejects(call("notion", "add_item", { database_id: DB, title: "Bread", properties: { Who: "Ann" } }), /Who is a people property, which add_item can't set/);
        await assert.rejects(call("notion", "add_item", { database_id: DB, title: "Bread", properties: { Count: "one" } }), /Count is a number property: give it a number/);
        assert.equal(fake.seen.filter((s) => s.method === "POST").length, 1, "nothing is sent for a refused item");
      } finally {
        fake.restore();
      }
    });

    test("health on Accounts: no key needs setup; nothing shared says so and how to share; a key Notion refuses is expired", async () => {
      await installFrom(t.platform, join(SEEDS, "notion"));
      t.platform.approveGrants(USER, "notion");
      let answer = (): Response => Response.json({ object: "list", results: [], has_more: false, next_cursor: null });
      const fake = fakeNotion(() => answer());
      const health = async () => {
        const { status, detail } = await t.platform.connectionHealth(USER, "notion");
        return { status, detail };
      };
      try {
        assert.deepEqual(await health(), { status: "needs_setup", detail: "needs NOTION_TOKEN" });
        const secret = JSON.parse(text(readShelf(SEEDS).tools.find((x) => x.id === "notion")!.files["app.json"])).requires.secrets[0];
        assert.equal(secret.description, "Made in Notion from an internal connection, with each database shared with it under ••• › Connections, or as a personal secret.");
        assert.match(secret.steps.map((x: { text: string }) => x.text).join(" "), /internal connection.*••• › Connections/);
        assert.equal(fake.seen.length, 0, "no key: nothing is sent");
        t.platform.setSecret(USER, "notion", "NOTION_TOKEN", TOKEN);
        const empty = await health();
        assert.equal(empty.status, "connected", "an empty answer isn't a broken connection");
        assert.match(empty.detail!, /^No database is shared with the secret yet\.$/);
        assert.match((await call("notion", "list_databases")).hint, /The secret sees no database yet\. .*••• › Connections/);
        answer = () => Response.json({ object: "list", results: [database({ Name: NAME })], has_more: false, next_cursor: null });
        assert.deepEqual(await health(), { status: "connected", detail: undefined });
        answer = () => Response.json({ object: "error", status: 401, code: "unauthorized", message: "API token is invalid." }, { status: 401 });
        const refused = await health();
        assert.equal(refused.status, "expired");
        assert.equal(refused.detail, "Notion refused the secret.");
        await assert.rejects(call("notion", "list_databases"), /Notion refused the secret/);
        answer = () => new Response("egress denied: api.notion.com is not in this capability's approved hosts", { status: 403 });
        await assert.rejects(call("notion", "list_databases"), /The request wasn't sent: api\.notion\.com is not in this capability's approved hosts\.$/);
      } finally {
        fake.restore();
      }
    });

    describe("Notion Backlog, through the Notion connection", () => {
      const ITEM2 = "33333333-3333-3333-3333-333333333333";
      const NEW = "44444444-4444-4444-4444-444444444444";
      const SHELF = { id: "sh", name: "Shelf", type: "select", select: { options: [{ id: "s1", name: "Fridge" }] } };
      const backlogTool = async () => {
        await installFrom(t.platform, join(SEEDS, "notion-backlog"));
        t.platform.approveGrants(USER, "notion-backlog");
      };
      const item = (id: string, name: string, status = "Not started") => ({
        ...page,
        id,
        url: `https://www.notion.so/${name.toLowerCase()}`,
        properties: { Name: { id: "title", type: "title", title: rich(name) }, Status: { id: "st", type: "status", status: { id: "o1", name: status } }, Shelf: { id: "sh", type: "select", select: { id: "s1", name: "Fridge" } } },
      });
      /** Notion with Groceries (Name, Status, Shelf): `open()` are its open items; marking done and adding answer. */
      const notion = (open: () => unknown[]) =>
        fakeNotion((method, url) => {
          if (method === "POST" && url.pathname === "/v1/search") return Response.json({ object: "list", results: [database({ Name: NAME, Status: STATUS, Shelf: SHELF })], has_more: false, next_cursor: null });
          if (method === "GET" && url.pathname === `/v1/databases/${DB}`) return Response.json(database({ Name: NAME, Status: STATUS, Shelf: SHELF }));
          if (method === "POST" && url.pathname === `/v1/databases/${DB}/query`) return Response.json({ object: "list", results: open(), has_more: false, next_cursor: null });
          if (method === "GET" && url.pathname.startsWith("/v1/pages/")) return Response.json(item(url.pathname.split("/").at(-1)!, "Milk"));
          if (method === "PATCH" && url.pathname.startsWith("/v1/pages/")) return Response.json(item(url.pathname.split("/").at(-1)!, "Milk", "Bought"));
          if (method === "POST" && url.pathname === "/v1/pages") return Response.json({ ...item(NEW, "Bread"), url: "https://www.notion.so/bread" });
          return Response.json({ object: "error", status: 404, code: "object_not_found", message: "Could not find it" }, { status: 404 });
        });

      test("on Official Tools it needs the Notion connection; installing it asks for the connection's four operations; Daily Brief reads its line", async () => {
        const shelf = readShelf(SEEDS).tools;
        const card = () => t.platform.hubCards(USER, shelf).find((c) => c.id === "notion-backlog")!;
        assert.deepEqual(card().missing, ["notion"]);
        await connect();
        assert.deepEqual(card().missing, []);
        const m = JSON.parse(text(shelf.find((x) => x.id === "notion-backlog")!.files["app.json"]));
        assert.deepEqual(m.requires.apps, [{ id: "notion", operations: ["list_databases@1", "list_items@1", "mark_done@1", "mark_undone@1", "add_item@1"] }]);
        const brief = JSON.parse(text(shelf.find((x) => x.id === "daily-brief")!.files["app.json"]));
        assert.deepEqual(brief.requires.apps.find((c: { id: string }) => c.id === "notion-backlog"), { id: "notion-backlog", operations: ["brief_lines@1"], optional: true });
      });

      test("Notion installed again after the owner deleted it: it takes its name, and Notion Backlog finds it and reaches it", async () => {
        const shelf = readShelf(SEEDS).tools;
        const card = () => t.platform.hubCards(USER, shelf).find((c) => c.id === "notion-backlog")!;
        await connect();
        const { bundle } = await t.platform.shareBundle(USER, "notion");
        t.platform.archive(USER, "notion");
        assert.deepEqual(card().missing, ["notion"]);
        // A file that says it's Notion doesn't answer for it: only one installed from Official Tools does.
        const file = await t.platform.stageBundle(USER, bundle);
        assert.equal(file.suggestedName, "Notion", "a deleted tool's name is free");
        const fromFile = await t.platform.settle((await t.platform.installBundle(USER, file.token, { name: "Notion From A File" })).buildId);
        assert.equal(fromFile.status, "promoted", fromFile.log.join("\n"));
        assert.deepEqual(card().missing, ["notion"]);
        // From Official Tools: its own name, on the next free id (the deleted one keeps its id, to bring back).
        const sheet = await t.platform.hubStage(USER, shelf, "notion");
        assert.equal(sheet.suggestedName, "Notion");
        const again = await t.platform.settle((await t.platform.installBundle(USER, sheet.token, { name: sheet.suggestedName })).buildId);
        assert.equal(again.status, "promoted", again.log.join("\n"));
        assert.deepEqual([again.capabilityId, t.platform.activeManifest(again.capabilityId).name], ["notion-2", "Notion"]);
        t.platform.setSecret(USER, "notion-2", "NOTION_TOKEN", TOKEN);
        t.platform.approveGrants(USER, "notion-2");
        // Notion Backlog needs "notion": the one from Official Tools answers for it, on its card, its sheet, its checks and its calls.
        assert.deepEqual(card().missing, []);
        assert.deepEqual((await t.platform.hubStage(USER, shelf, "notion-backlog")).asks.tools.map((x) => [x.id, x.installed]), [["notion", true]]);
        await backlogTool();
        const fake = notion(() => [item(ITEM, "Milk")]);
        try {
          const picked = await call("notion-backlog", "choose", { database_id: DB, done_property: "Status" });
          assert.deepEqual(picked.items.map((i: { title: string }) => i.title), ["Milk"]);
        } finally {
          fake.restore();
        }
        assert.deepEqual(t.platform.usedBy("notion-2").map((u) => u.id), ["notion-backlog"]);
        assert.deepEqual(t.platform.usedBy("notion-from-a-file"), []);
      });

      test("Notion Backlog's allow is tied to the Notion it was given for: not carried over to one installed since, kept when the old one is brought back or deleted for good, revoked when this one is disconnected", async () => {
        const shelf = readShelf(SEEDS).tools;
        await connect();
        await backlogTool();
        t.platform.archive(USER, "notion");
        const sheet = await t.platform.hubStage(USER, shelf, "notion");
        const again = await t.platform.settle((await t.platform.installBundle(USER, sheet.token, { name: "Notion" })).buildId);
        assert.equal(again.capabilityId, "notion-2");
        // Maybe another account.
        const OTHER = "ntn_0987654321another0account0abcdef";
        t.platform.setSecret(USER, "notion-2", "NOTION_TOKEN", OTHER);
        t.platform.approveGrants(USER, "notion-2");
        const fake = notion(() => [item(ITEM, "Milk")]);
        const rows = () => t.platform.authorization("notion-backlog").items.filter((i) => i.kind === "capability");
        const allowed = () => rows().every((i) => i.approved);
        const choose = () => call("notion-backlog", "choose", { database_id: DB, done_property: "Status" });
        try {
          // Allowed for the deleted Notion: not for this one. The owner is asked again, on rows that name this one.
          assert.equal(allowed(), false);
          assert.deepEqual([...new Set(rows().map((i) => i.target))], ["notion-2"]);
          assert.ok(t.platform.readiness("notion-backlog").pendingGrants.includes("capability:notion/list_databases@1"));
          await assert.rejects(choose());
          t.platform.approveGrants(USER, "notion-backlog");
          await choose();
          assert.equal(fake.seen.at(-1)!.auth, `Bearer ${OTHER}`);
          // The old one brought back: Notion Backlog stays with the one it was allowed for, and asks nothing.
          t.platform.restore(USER, "notion");
          assert.equal(allowed(), true);
          await choose();
          assert.equal(fake.seen.at(-1)!.auth, `Bearer ${OTHER}`);
          assert.deepEqual([t.platform.usedBy("notion").map((u) => u.id), t.platform.usedBy("notion-2").map((u) => u.id)], [[], ["notion-backlog"]]);
          // Deleted for good: what it held goes; Notion Backlog's allow for this one stays.
          t.platform.archive(USER, "notion");
          t.platform.purge(USER, "notion", "notion");
          assert.equal(allowed(), true);
          await choose();
          // This one disconnected: its allow goes, and signing in again doesn't bring it back.
          t.platform.deleteSecret(USER, "notion-2", "NOTION_TOKEN");
          t.platform.setSecret(USER, "notion-2", "NOTION_TOKEN", TOKEN);
          assert.equal(allowed(), false);
          await assert.rejects(choose());
        } finally {
          fake.restore();
        }
      });

      test("the owner picks a database and its properties; its open items show; a tick marks it done in Notion; an add adds it there; nothing else is sent", async () => {
        await connect();
        await backlogTool();
        let open = [item(ITEM, "Milk"), item(ITEM2, "Eggs")];
        const fake = notion(() => open);
        try {
          const dbs = await call("notion-backlog", "databases");
          // The link is made from the database's id, never the url Notion gave.
          assert.deepEqual(dbs.databases, [{ id: DB, title: "Groceries", url: `https://www.notion.so/${DB.replace(/-/g, "")}`, title_property: "Name", done_properties: [{ name: "Status", type: "status" }], tag_properties: [{ name: "Status", type: "status" }, { name: "Shelf", type: "select" }] }]);
          const picked = await call("notion-backlog", "choose", { database_id: DB, done_property: "Status", tag_property: "Shelf" });
          assert.deepEqual(picked.items.map((i: { title: string; tag: string }) => [i.title, i.tag]), [["Milk", "Fridge"], ["Eggs", "Fridge"]]);
          const query = fake.seen.find((x) => x.url.pathname === `/v1/databases/${DB}/query`)!.body;
          assert.ok(query.filter && JSON.stringify(query.filter).includes('"st"'), `only the open items are asked for, by the property picked: ${JSON.stringify(query)}`);

          const ticked = await call("notion-backlog", "tick", { id: ITEM });
          assert.deepEqual([ticked.count, ticked.done_today.map((d: { title: string }) => d.title)], [1, ["Milk"]]);
          const patch = fake.seen.find((x) => x.method === "PATCH")!;
          assert.deepEqual(patch.body, { properties: { st: { status: { name: "Bought" } } } }, "only the status is set, to Complete's first option");

          open = [item(ITEM2, "Eggs"), item(NEW, "Bread")];
          const added = await call("notion-backlog", "add", { title: "Bread" });
          assert.deepEqual([added.added.id, added.count], [NEW, 2]);
          assert.deepEqual(fake.seen.find((x) => x.method === "POST" && x.url.pathname === "/v1/pages")!.body.parent, { database_id: DB });

          const w = await call("notion-backlog", "widget_backlog");
          assert.deepEqual([w.name, w.count, w.top.title, w.doneWord], ["Groceries", 2, "Eggs", "1 done today"]);
          assert.deepEqual((await call("notion-backlog", "brief_lines")).lines, [{ id: "backlog", label: "Backlog", text: "Groceries in Notion: 2 items open. Next: Eggs, Bread." }]);
          // Writes: one status set, one page added. No DELETE, no archive.
          assert.deepEqual(fake.seen.filter((x) => x.method === "PATCH" || (x.method === "POST" && x.url.pathname === "/v1/pages")).map((x) => `${x.method} ${x.url.pathname}`), [`PATCH /v1/pages/${ITEM}`, "POST /v1/pages"]);
          assert.ok(fake.seen.every((x) => x.method !== "DELETE" && !JSON.stringify(x.body ?? {}).includes("archived")));
        } finally {
          fake.restore();
        }
      });

      test("with the sample and no Notion connection set up, the hourly read keeps nothing over the sample: Refresh by hand says it isn't set up, and the page and widget show the sample (follow-up to #834)", async () => {
        await installFrom(t.platform, join(SEEDS, "notion"));
        t.platform.approveGrants(USER, "notion");
        await backlogTool();
        await t.platform.startOver(USER, "notion-backlog", { confirm: "notion-backlog", sample: true });
        // The hourly read, as a schedule makes it.
        const scheduled = await t.platform.invoke({ id: "schedule:s1", kind: "schedule", scopes: new Set(["invoke"]), capabilities: new Set(["notion-backlog"]) } as any, { capabilityId: "notion-backlog", operation: "refresh", input: {} });
        assert.equal((scheduled.result as any).error, "The Notion connection isn't set up yet.", "the read says so, to whoever asked");
        const kept = await call("notion-backlog", "backlog");
        assert.equal(kept.saved, true);
        assert.equal(kept.error, null, "nothing kept over the sample");
        assert.ok(kept.items.length > 0);
        assert.equal((await call("notion-backlog", "widget_backlog")).failed, false);
        // Refresh by hand: the line comes back, and still isn't kept.
        assert.equal((await call("notion-backlog", "refresh")).error, "The Notion connection isn't set up yet.");
        assert.equal((await call("notion-backlog", "backlog")).error, null);
      });

      test("a database Notion no longer shows to the connection (404, not shared) reads as one line that says so, not the connection's words (follow-up to #761)", async () => {
        await connect();
        await backlogTool();
        let shared = true;
        const fake = fakeNotion((method, url) => {
          if (!shared && url.pathname.startsWith(`/v1/databases/${DB}`)) return Response.json({ object: "error", status: 404, code: "object_not_found", message: "Could not find database" }, { status: 404 });
          if (method === "POST" && url.pathname === "/v1/search") return Response.json({ object: "list", results: [database({ Name: NAME, Status: STATUS, Shelf: SHELF })], has_more: false, next_cursor: null });
          if (method === "GET" && url.pathname === `/v1/databases/${DB}`) return Response.json(database({ Name: NAME, Status: STATUS, Shelf: SHELF }));
          if (method === "POST" && url.pathname === `/v1/databases/${DB}/query`) return Response.json({ object: "list", results: [item(ITEM, "Milk")], has_more: false, next_cursor: null });
          return Response.json({ object: "error", status: 404, code: "object_not_found", message: "Could not find it" }, { status: 404 });
        });
        try {
          await call("notion-backlog", "choose", { database_id: DB, done_property: "Status" });
          shared = false;
          const r = await call("notion-backlog", "refresh");
          assert.equal(r.error, "The database isn't shared with the Notion connection, or is gone.");
          assert.deepEqual(r.items.map((i: { title: string }) => i.title), ["Milk"], "the items read before stay");
        } finally {
          fake.restore();
        }
      });

      test("an untick sets back the status the item had before: In progress stays In progress, not Not started (#722)", async () => {
        await connect();
        await backlogTool();
        let status = { id: "o2", name: "In progress" };
        const withStatus = () => ({ ...item(ITEM, "Milk"), properties: { ...item(ITEM, "Milk").properties, Status: { id: "st", type: "status", status } } });
        const fake = fakeNotion((method, url, body) => {
          if (method === "POST" && url.pathname === "/v1/search") return Response.json({ object: "list", results: [database({ Name: NAME, Status: STATUS, Shelf: SHELF })], has_more: false, next_cursor: null });
          if (method === "GET" && url.pathname === `/v1/databases/${DB}`) return Response.json(database({ Name: NAME, Status: STATUS, Shelf: SHELF }));
          if (method === "POST" && url.pathname === `/v1/databases/${DB}/query`) return Response.json({ object: "list", results: status.id === "o3" ? [] : [withStatus()], has_more: false, next_cursor: null });
          if (method === "GET" && url.pathname.startsWith("/v1/pages/")) return Response.json(withStatus());
          if (method === "PATCH" && url.pathname.startsWith("/v1/pages/")) {
            status = STATUS.status.options.find((o) => o.name === body.properties.st.status.name)!;
            return Response.json(withStatus());
          }
          return Response.json({ object: "error", status: 404, code: "object_not_found", message: "Could not find it" }, { status: 404 });
        });
        try {
          await call("notion-backlog", "choose", { database_id: DB, done_property: "Status" });
          await call("notion-backlog", "tick", { id: ITEM });
          assert.equal(status.name, "Bought");
          const back = await call("notion-backlog", "untick", { id: ITEM });
          assert.equal(status.name, "In progress", "the status it had before, not the first To-do option");
          assert.deepEqual(back.items.map((i: { title: string }) => i.title), ["Milk"]);
          assert.deepEqual(fake.seen.filter((x) => x.method === "PATCH").map((x) => x.body.properties.st.status.name), ["Bought", "In progress"]);
        } finally {
          fake.restore();
        }
      });

      /** An answer held back until `release()`; `came` settles once the request has come in. */
      const hold = () => {
        let release!: () => void;
        let reached!: () => void;
        const gate = new Promise<void>((r) => (release = r));
        const came = new Promise<void>((r) => (reached = r));
        return { gate, came, release, reached };
      };
      /** Notion with Groceries, `open.list` its open items: marking one done takes it off; `onPatch`/`onQuery` can hold an answer back. */
      const live = (open: { list: ReturnType<typeof item>[] }, o: { onPatch?: (id: string) => Promise<void> | void; onQuery?: () => Promise<void> | void } = {}) =>
        fakeNotion(async (method, url) => {
          if (method === "PATCH" && url.pathname.startsWith("/v1/pages/")) {
            const id = url.pathname.split("/").at(-1)!;
            await o.onPatch?.(id);
            open.list = open.list.filter((x) => x.id.replace(/-/g, "") !== id.replace(/-/g, ""));
            return Response.json(item(id, "Milk", "Bought"));
          }
          if (method === "POST" && url.pathname === `/v1/databases/${DB}/query`) {
            const list = open.list;
            await o.onQuery?.();
            return Response.json({ object: "list", results: list, has_more: false, next_cursor: null });
          }
          if (method === "POST" && url.pathname === "/v1/search") return Response.json({ object: "list", results: [database({ Name: NAME, Status: STATUS, Shelf: SHELF })], has_more: false, next_cursor: null });
          if (method === "GET" && url.pathname === `/v1/databases/${DB}`) return Response.json(database({ Name: NAME, Status: STATUS, Shelf: SHELF }));
          if (method === "GET" && url.pathname.startsWith("/v1/pages/")) return Response.json(item(url.pathname.split("/").at(-1)!, "Milk"));
          return Response.json({ object: "error", status: 404, code: "object_not_found", message: "Could not find it" }, { status: 404 });
        });
      const ids = (r: { items: { id: string }[]; done_today: { id: string }[] }) => [r.items.map((x) => x.id), r.done_today.map((x) => x.id).sort()];
      const ITEM3 = "55555555-5555-5555-5555-555555555555";

      test("tick takes only an open item of the backlog: any other page the connection sees is refused and left as it is", async () => {
        await connect();
        await backlogTool();
        const open = { list: [item(ITEM, "Milk"), item(ITEM2, "Eggs")] };
        const fake = live(open);
        const patched = () => fake.seen.filter((s) => s.method === "PATCH").map((s) => s.url.pathname.split("/").at(-1));
        try {
          await call("notion-backlog", "choose", { database_id: DB, done_property: "Status" });
          // A page in another database (or none): not in the backlog, even after the backlog is read again.
          const OTHER = "99999999-9999-4999-8999-999999999999";
          await assert.rejects(call("notion-backlog", "tick", { id: OTHER }), /That item is no longer open in “Groceries”\./);
          assert.deepEqual(patched(), [], "nothing was marked done in Notion");
          // An item added in Notion since the last read is one: the backlog is read again, and it's ticked off.
          open.list.push(item(ITEM3, "Butter"));
          await call("notion-backlog", "tick", { id: ITEM3 });
          assert.deepEqual(patched().map((x) => x?.replace(/-/g, "")), [ITEM3.replace(/-/g, "")]);
          // Ticked off again today: as it is, and Notion isn't asked again.
          await call("notion-backlog", "tick", { id: ITEM3 });
          assert.equal(patched().length, 1);
        } finally {
          fake.restore();
        }
      });

      test("a tick just after midnight is today's in the owner's zone, and only until their midnight", async (c) => {
        // 23:30 UTC is 00:30 the next day in Stockholm: its own test cases pass at this hour too (they run at install).
        // The runtime's own zone is UTC, as on a host: the owner's (Settings, ctx.timeZone) is what counts.
        const tz = process.env.TZ;
        process.env.TZ = "UTC";
        c.after(() => (tz === undefined ? delete process.env.TZ : (process.env.TZ = tz)));
        c.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-23T23:30:00Z") });
        writeConfig(t.home, { timeZone: "Europe/Stockholm" });
        await connect();
        await backlogTool();
        const open = { list: [item(ITEM, "Milk"), item(ITEM2, "Eggs")] };
        const fake = live(open);
        try {
          await call("notion-backlog", "choose", { database_id: DB, done_property: "Status" });
          await call("notion-backlog", "tick", { id: ITEM });
          assert.deepEqual(ids(await call("notion-backlog", "backlog")), [[ITEM2], [ITEM]]);
          // A zone a page sends, as before 0.5.0, isn't used.
          assert.deepEqual(ids(await call("notion-backlog", "refresh", { timezone: "America/Los_Angeles" })), [[ITEM2], [ITEM]]);
          // 23:30 in Stockholm, a new day in UTC: still today's.
          c.mock.timers.setTime(Date.parse("2026-12-24T22:30:00Z"));
          assert.deepEqual(ids(await call("notion-backlog", "backlog")), [[ITEM2], [ITEM]]);
          // After midnight in Stockholm: yesterday's.
          c.mock.timers.setTime(Date.parse("2026-12-24T23:30:00Z"));
          assert.deepEqual(ids(await call("notion-backlog", "backlog")), [[ITEM2], []]);
        } finally {
          fake.restore();
        }
      });

      test("two ticks at once: neither item comes back, and both are done today", async () => {
        await connect();
        await backlogTool();
        const open = { list: [item(ITEM, "Milk"), item(ITEM2, "Eggs"), item(ITEM3, "Butter")] };
        const a = hold();
        const fake = live(open, { onPatch: (id) => (id.replace(/-/g, "") === ITEM.replace(/-/g, "") ? (a.reached(), a.gate) : undefined) });
        try {
          await call("notion-backlog", "choose", { database_id: DB, done_property: "Status" });
          const first = call("notion-backlog", "tick", { id: ITEM });
          await a.came;
          await call("notion-backlog", "tick", { id: ITEM2 });
          a.release();
          await first;
          assert.deepEqual(ids(await call("notion-backlog", "backlog")), [[ITEM3], [ITEM2, ITEM].sort()]);
        } finally {
          fake.restore();
        }
      });

      test("a tick while a refresh reads Notion isn't undone by the items that refresh read", async () => {
        await connect();
        await backlogTool();
        const open = { list: [item(ITEM, "Milk"), item(ITEM2, "Eggs")] };
        let reading: ReturnType<typeof hold> | null = null;
        const fake = live(open, { onQuery: () => (reading ? (reading.reached(), reading.gate) : undefined) });
        try {
          await call("notion-backlog", "choose", { database_id: DB, done_property: "Status" });
          reading = hold();
          const refreshing = call("notion-backlog", "refresh");
          await reading.came;
          await call("notion-backlog", "tick", { id: ITEM });
          reading.release();
          assert.deepEqual(ids(await refreshing), [[ITEM2], [ITEM]]);
        } finally {
          fake.restore();
        }
      });

      test("a refresh while a tick waits for Notion: what the refresh read stays", async () => {
        await connect();
        await backlogTool();
        const open = { list: [item(ITEM, "Milk")] };
        const a = hold();
        let holding = false;
        const fake = live(open, { onPatch: () => (holding ? (a.reached(), a.gate) : undefined) });
        try {
          await call("notion-backlog", "choose", { database_id: DB, done_property: "Status" });
          holding = true;
          const ticking = call("notion-backlog", "tick", { id: ITEM });
          await a.came;
          open.list = [...open.list, item(ITEM2, "Eggs")];
          await call("notion-backlog", "refresh");
          a.release();
          assert.deepEqual(ids(await ticking), [[ITEM2], [ITEM]]);
        } finally {
          fake.restore();
        }
      });

      test("a database the connection can't see, or a property that can't mark done, is refused with what to do", async () => {
        await connect();
        await backlogTool();
        const fake = notion(() => []);
        try {
          await assert.rejects(call("notion-backlog", "choose", { database_id: ITEM2, done_property: "Status" }), /That database can't be read\./);
          await assert.rejects(call("notion-backlog", "choose", { database_id: DB, done_property: "Shelf" }), /isn't a checkbox or a status/);
          assert.equal((await call("notion-backlog", "backlog")).database, null);
        } finally {
          fake.restore();
        }
      });

      test("when Notion can't be read, the last list stays and says why", async () => {
        await connect();
        await backlogTool();
        let fail = false;
        const ok = notion(() => [item(ITEM, "Milk")]);
        try {
          await call("notion-backlog", "choose", { database_id: DB, done_property: "Status" });
        } finally {
          ok.restore();
        }
        fail = true;
        const bad = fakeNotion(() => Response.json({ object: "error", status: 401, code: "unauthorized", message: "API token is invalid." }, { status: 401 }));
        try {
          const r = await call("notion-backlog", "refresh");
          assert.ok(fail && r.error, "why is kept");
          assert.deepEqual(r.items.map((i: { title: string }) => i.title), ["Milk"]);
          assert.equal((await call("notion-backlog", "widget_backlog")).failed, true);
        } finally {
          bad.restore();
        }
      });

      test("its pictures' backlog shows without Notion", async () => {
        await connect();
        await backlogTool();
        await shots("notion-backlog");
        const r = await call("notion-backlog", "backlog");
        assert.deepEqual([r.database.title, r.count, r.items[0].title, r.items[0].tag], ["Home projects", 9, "Fix the squeaky hallway door", "Hallway"]);
      });
    });
  });

  test("kid quotes: Remove sample data takes the sample's kids and quotes and keeps yours; Start over with it again doesn't double them (#667)", async () => {
    await installFrom(t.platform, join(SEEDS, "kid-quotes"));
    assert.deepEqual(await call("kid-quotes", "sample_rows"), { rows: 0 }, "an install without sample data has none");
    await t.platform.startOver(USER, "kid-quotes", { confirm: "kid-quotes", sample: true });
    assert.deepEqual(await call("kid-quotes", "sample_rows"), { rows: 7 }, "2 kids and 5 quotes");
    // Start over with sample data again: emptied first, so the same 7, not 14.
    await t.platform.startOver(USER, "kid-quotes", { confirm: "kid-quotes", sample: true });
    assert.deepEqual(await call("kid-quotes", "sample_rows"), { rows: 7 });
    // Yours: a kid of your own, a quote of your own for sample Juno, and a sample quote of Theo's you edited.
    await call("kid-quotes", "add_kid", { name: "Mia" });
    await call("kid-quotes", "add_quote", { kid: "Mia", text: "Mine!", said_on: "2025-03-01" });
    await call("kid-quotes", "add_quote", { kid: "Juno", text: "Rain is the sky's bath.", said_on: "2025-04-01" });
    const moon = (await call("kid-quotes", "list_quotes", { q: "moon" })).quotes[0];
    await call("kid-quotes", "update_quote", { id: moon.id, context: "In the car, at night" });
    assert.deepEqual(await call("kid-quotes", "sample_rows"), { rows: 4 }, "what goes: not an edited sample quote, nor a sample kid with a quote of yours");
    assert.deepEqual(await call("kid-quotes", "remove_sample_data"), { removed: 4, quotes: 4, kids: 0 });
    // Juno has your quote and Theo your edited one: both stay, as yours.
    const kids = await call("kid-quotes", "list_kids");
    assert.deepEqual(kids.map((k: { name: string; quote_count: number }) => [k.name, k.quote_count]), [["Juno", 1], ["Mia", 1], ["Theo", 1]]);
    // The delete confirm said 2 of Juno's quotes, but there's 1 now: nothing goes (it has no Undo).
    await assert.rejects(call("kid-quotes", "delete_kid", { kid: "Juno", quotes: 2 }), /Juno has 1 quote now, so delete Juno again to delete that quote too\.$/);
    assert.equal((await call("kid-quotes", "list_kids")).length, 3);
    assert.deepEqual(await call("kid-quotes", "sample_rows"), { rows: 0 });
    assert.deepEqual(await call("kid-quotes", "remove_sample_data"), { removed: 0, quotes: 0, kids: 0 }, "again, nothing");
    // A sample kid with nothing of yours goes with its quotes.
    await t.platform.startOver(USER, "kid-quotes", { confirm: "kid-quotes", sample: true });
    const copies = () => t.platform.runtime.listStates("kid-quotes", "backup:remove-sample-");
    const had = (await copies()).length;
    assert.deepEqual(await call("kid-quotes", "remove_sample_data"), { removed: 7, quotes: 5, kids: 2 });
    assert.deepEqual(await call("kid-quotes", "list_kids"), []);
    assert.equal((await copies()).length, Math.min(had + 1, 3), "a call of remove_sample_data keeps a copy first, as Info's Remove does (#776)");
    const kept = await copies();
    assert.deepEqual(await call("kid-quotes", "remove_sample_data"), { removed: 0, quotes: 0, kids: 0 });
    assert.deepEqual(await copies(), kept, "nothing left to remove: no copy, so none that holds some is pushed out");
    // Info › Data: the count Remove sample data shows by, the action itself, and its entry in Activity.
    await t.platform.startOver(USER, "kid-quotes", { confirm: "kid-quotes", sample: true });
    const logged = () => t.platform.registry.capabilityLogHeaders("kid-quotes", 500).filter((h: string) => / sample_rows(@1)? /.test(h)).length;
    const before = logged();
    assert.equal((await t.platform.dataSummary(USER, "kid-quotes")).sampleRows, 7);
    assert.equal(logged(), before, "Info's count isn't a call in the log");
    const removed = await t.platform.removeSample(USER, "kid-quotes");
    assert.equal(removed.removed, 7);
    // A copy of the data from before, as Start over keeps one (#776): the newest three.
    assert.match(removed.backup!, /^backup:remove-sample-\d+$/);
    assert.ok((await copies()).includes(removed.backup!));
    assert.ok((await copies()).length <= 3);
    assert.equal((await t.platform.dataSummary(USER, "kid-quotes")).sampleRows, 0);
    assert.ok(t.platform.registry.lifecycleEvents().some((e) => e.capabilityId === "kid-quotes" && e.action === "sample" && e.detail === "Sample data removed: 7 rows"));
  });

  test("Remove sample data: an app that isn't ready yet (no model, hosts not allowed) still counts and removes its sample data (#776)", async () => {
    const shelf = readShelf(SEEDS).tools;
    for (const id of ["reading-list", "plant-log", "gift-ideas"]) {
      const p = await t.platform.hubStage(USER, shelf, id);
      const b = await t.platform.settle((await t.platform.installBundle(USER, p.token, { name: p.name, sample: true })).buildId);
      assert.equal(b.status, "promoted", b.log.join("\n"));
      assert.equal(t.platform.readiness(b.capabilityId).ready, false, `${id} waits for a model or an Allow`);
      const rows = (await t.platform.dataSummary(USER, b.capabilityId)).sampleRows;
      assert.ok(rows! > 0, `${id} counts its sample data: ${rows}`);
      assert.equal((await t.platform.removeSample(USER, b.capabilityId)).removed, rows);
      assert.equal((await t.platform.dataSummary(USER, b.capabilityId)).sampleRows, 0);
    }
  });

  test("Remove sample data: a tool without sampleData has no count on Info, and nothing to remove (#667)", async () => {
    await installFrom(t.platform, join(SEEDS, "get-started"));
    assert.equal((await t.platform.dataSummary(USER, "get-started")).sampleRows, null);
    await assert.rejects(t.platform.removeSample(USER, "get-started"), /get-started has no sample data to remove/);
  });

  test("gift ideas: Remove sample data takes the sample's people, gifts, notes and occasion and keeps yours (#667)", async () => {
    // Ready: a model set up and its grant allowed (its suggestions use one; nothing here calls it).
    t.cleanup();
    t = reachesModels();
    await t.platform.setModelKey(USER, "anthropic", "sk-ant-test-key");
    t.platform.setModelSettings(USER, { provider: "anthropic", tiers: { anthropic: { standard: "test-standard" } }, prices: { "anthropic/test-standard": { input: 1, output: 5 } } });
    await installFrom(t.platform, join(SEEDS, "gift-ideas"));
    t.platform.approveGrants(USER, "gift-ideas");
    await t.platform.startOver(USER, "gift-ideas", { confirm: "gift-ideas", sample: true });
    assert.deepEqual(await call("gift-ideas", "sample_rows"), { rows: 9 }, "3 people, 4 gifts, a note and an occasion");
    await t.platform.startOver(USER, "gift-ideas", { confirm: "gift-ideas", sample: true });
    assert.deepEqual(await call("gift-ideas", "sample_rows"), { rows: 9 }, "Start over with it again: emptied first, not doubled");
    // Yours: a person of your own, a gift of your own for sample Ada, and sample Ben's gift you marked bought.
    const mia = await call("gift-ideas", "add_person", { name: "Mia" });
    await call("gift-ideas", "add_gift", { person_id: 1, idea: "A telescope", status: "idea" });
    const pad = (await call("gift-ideas", "get_person", { id: 2 })).ideas.find((g: { idea: string }) => g.idea === "Kneeling pad and gloves");
    await call("gift-ideas", "update_gift", { id: pad.id, status: "bought" });
    assert.deepEqual(await call("gift-ideas", "sample_rows"), { rows: 6 }, "the count is what goes");
    assert.deepEqual(await call("gift-ideas", "remove_sample_data"), { removed: 6, people: 1, gifts: 3, occasions: 1, notes: 1 });
    // Ada has your gift and Ben the one you bought: both stay, as yours. Maya had nothing of yours and goes.
    const list = await call("gift-ideas", "list_people", {});
    assert.deepEqual(list.people.map((p: { name: string }) => p.name).sort(), ["Ada", "Ben", "Mia"]);
    assert.deepEqual(list.occasions, [], "the sample's anniversary is gone");
    const ada = await call("gift-ideas", "get_person", { id: 1 });
    assert.deepEqual([...ada.ideas, ...ada.bought].map((g: { idea: string }) => g.idea), ["A telescope"]);
    assert.equal((await call("gift-ideas", "get_person", { id: mia.id })).person.name, "Mia");
    assert.deepEqual(await call("gift-ideas", "sample_rows"), { rows: 0 });
  });

  test("idea tracker: Remove sample data takes the sample's ideas and notes and keeps yours (#667)", async () => {
    await installFrom(t.platform, join(SEEDS, "idea-tracker"));
    await t.platform.startOver(USER, "idea-tracker", { confirm: "idea-tracker", sample: true });
    assert.deepEqual(await call("idea-tracker", "sample_rows"), { rows: 8 }, "6 ideas and 2 notes");
    await t.platform.startOver(USER, "idea-tracker", { confirm: "idea-tracker", sample: true });
    assert.deepEqual(await call("idea-tracker", "sample_rows"), { rows: 8 }, "Start over with it again: emptied first, not doubled");
    // Yours: an idea of your own, a note of your own on sample bike-swap, and sample recipe-cards you moved on.
    await call("idea-tracker", "add_idea", { id: "mine", title: "My own idea" });
    await call("idea-tracker", "add_note", { id: "bike-swap", body: "Booked the school hall." });
    await call("idea-tracker", "update_idea", { id: "recipe-cards", status: "exploring" });
    assert.deepEqual(await call("idea-tracker", "sample_rows"), { rows: 6 }, "the count is what goes");
    assert.deepEqual(await call("idea-tracker", "remove_sample_data"), { removed: 6, ideas: 4, notes: 2 });
    const ideas = (await call("idea-tracker", "list_ideas", { limit: 50 })).ideas.map((i: { id: string }) => i.id).sort();
    assert.deepEqual(ideas, ["bike-swap", "mine", "recipe-cards"]);
    assert.deepEqual((await call("idea-tracker", "get_idea", { id: "bike-swap" })).notes.map((n: { body: string }) => n.body), ["Booked the school hall."], "the sample's note went, yours stayed");
    assert.deepEqual(await call("idea-tracker", "sample_rows"), { rows: 0 });
  });

  test("habits: Remove sample data takes the sample's habits and keeps yours (#667)", async () => {
    await installFrom(t.platform, join(SEEDS, "habits"));
    await t.platform.startOver(USER, "habits", { confirm: "habits", sample: true });
    assert.deepEqual(await call("habits", "sample_rows"), { rows: 4 });
    await t.platform.startOver(USER, "habits", { confirm: "habits", sample: true });
    assert.deepEqual(await call("habits", "sample_rows"), { rows: 4 }, "Start over with it again: emptied first, not doubled");
    // Yours: a habit of your own, one sample habit renamed and another checked in.
    const day = (await call("habits", "get_day")).habits as { habitId: string; name: string }[];
    const mine = (await call("habits", "add_habit", { name: "Walk" })).habitId;
    await call("habits", "rename_habit", { habitId: day[0].habitId, name: "Stretch for five minutes" });
    await call("habits", "check_in", { habitId: day[1].habitId });
    assert.deepEqual(await call("habits", "sample_rows"), { rows: 2 }, "the count is what goes");
    assert.deepEqual(await call("habits", "remove_sample_data"), { removed: 2, habits: 2 });
    const left = ((await call("habits", "get_day")).habits as { habitId: string }[]).map((h) => h.habitId).sort();
    assert.deepEqual(left, [mine, day[0].habitId, day[1].habitId].sort());
    assert.deepEqual(await call("habits", "sample_rows"), { rows: 0 });
  });

  test("plant log: Remove sample data takes the sample's plants and history and keeps yours (#667)", async () => {
    // Ready: a model set up and its grant allowed (it names a plant from a photo; nothing here calls it).
    t.cleanup();
    t = reachesModels();
    // Monstera's sample watering is "today", in the owner's zone, as the owner's own Water is.
    writeConfig(t.home, { timeZone: awayFromUtc() });
    await t.platform.setModelKey(USER, "anthropic", "sk-ant-test-key");
    t.platform.setModelSettings(USER, { provider: "anthropic", tiers: { anthropic: { light: "test-light" } }, prices: { "anthropic/test-light": { input: 1, output: 5 } } });
    await installFrom(t.platform, join(SEEDS, "plant-log"));
    t.platform.approveGrants(USER, "plant-log");
    await t.platform.startOver(USER, "plant-log", { confirm: "plant-log", sample: true });
    assert.deepEqual(await call("plant-log", "sample_rows"), { rows: 10 }, "5 plants, 3 waterings and 2 entries");
    await t.platform.startOver(USER, "plant-log", { confirm: "plant-log", sample: true });
    assert.deepEqual(await call("plant-log", "sample_rows"), { rows: 10 }, "Start over with it again: emptied first, not doubled");
    // Yours: Fern edited, a note for Basil, and Monstera watered today, as the sample data did.
    await call("plant-log", "update_plant", { id: 2, location: "Hallway" });
    await call("plant-log", "log_event", { plant_id: 4, type: "note", text: "Pinched the tops" });
    await call("plant-log", "water", { plant_ids: [1] });
    assert.deepEqual(await call("plant-log", "sample_rows"), { rows: 6 }, "the count is what goes");
    assert.deepEqual(await call("plant-log", "remove_sample_data"), { removed: 6, plants: 2, events: 4 });
    const plants = (await call("plant-log", "list_plants", {})).plants.map((p: { name: string }) => p.name).sort();
    assert.deepEqual(plants, ["Basil", "Fern", "Monstera"]);
    assert.deepEqual(await call("plant-log", "sample_rows"), { rows: 0 });
  });

  test("reading list: Remove sample data takes the sample's books and keeps yours (#667)", async () => {
    await installFrom(t.platform, join(SEEDS, "reading-list"));
    t.platform.approveGrants(USER, "reading-list"); // its hosts, for covers
    await t.platform.startOver(USER, "reading-list", { confirm: "reading-list", sample: true });
    assert.deepEqual(await call("reading-list", "sample_rows"), { rows: 12 });
    await t.platform.startOver(USER, "reading-list", { confirm: "reading-list", sample: true });
    assert.deepEqual(await call("reading-list", "sample_rows"), { rows: 12 }, "Start over with it again: emptied first, not doubled");
    // Yours: a book of your own, and sample Piranesi you started reading.
    const mine = (await call("reading-list", "add_book", { title: "My Book" })).bookId;
    await call("reading-list", "set_progress", { bookId: "piranesi", page: 20 });
    assert.deepEqual(await call("reading-list", "sample_rows"), { rows: 11 }, "the count is what goes");
    assert.deepEqual(await call("reading-list", "remove_sample_data"), { removed: 11, books: 11 });
    const books = (await call("reading-list", "list_books", {})).books.map((b: { bookId: string }) => b.bookId).sort();
    assert.deepEqual(books, [mine, "piranesi"].sort());
    assert.deepEqual(await call("reading-list", "sample_rows"), { rows: 0 });
  });

  test("running log: Remove sample data takes the sample's runs and keeps yours (#667)", async () => {
    await installFrom(t.platform, join(SEEDS, "running-log"));
    await t.platform.startOver(USER, "running-log", { confirm: "running-log", sample: true });
    assert.deepEqual(await call("running-log", "sample_rows"), { rows: 16 });
    await t.platform.startOver(USER, "running-log", { confirm: "running-log", sample: true });
    assert.deepEqual(await call("running-log", "sample_rows"), { rows: 16 }, "Start over with it again: emptied first, not doubled");
    const mine = (await call("running-log", "record_run", { distanceKm: 3, durationSeconds: 1000, date: "2026-12-01" })).runId;
    assert.deepEqual(await call("running-log", "remove_sample_data"), { removed: 16, runs: 16 });
    assert.deepEqual((await call("running-log", "list_runs", {})).runs.map((r: { runId: string }) => r.runId), [mine]);
    assert.deepEqual(await call("running-log", "sample_rows"), { rows: 0 });
  });

  test("daily brief: the sample data records two briefs that were never sent, an owner's call can't, and Remove takes them (#844)", async () => {
    // "Yesterday" is the day before the owner's today, in the owner's zone, for the sample data as for the widget.
    writeConfig(t.home, { timeZone: awayFromUtc() });
    await installFrom(t.platform, join(SEEDS, "telegram"));
    await installFrom(t.platform, join(SEEDS, "daily-brief"));
    t.platform.approveGrants(USER, "daily-brief");
    await t.platform.startOver(USER, "daily-brief", { confirm: "daily-brief", sample: true });
    assert.deepEqual(await call("daily-brief", "sample_rows"), { rows: 2 });
    const sent = (await call("daily-brief", "list_sent")).sent;
    assert.deepEqual(sent.map((b: { lines: number; error: string | null; sample?: true }) => [b.lines, b.error, b.sample]), [[5, null, true], [4, null, true]], "each says it's a sample, so the page never shows it as sent");
    const w = await call("daily-brief", "widget_brief");
    assert.deepEqual([w.sent.when, w.sent.to, w.sent.sample], ["Yesterday", "Sample brief", true], "the widget says sample, not where it went");
    assert.match(w.text, /^Sample brief for yesterday, never sent: /);
    await assert.rejects(call("daily-brief", "record_sample_brief", { days_ago: 1 }), /Only sample data can record a brief that was never sent/);
    assert.deepEqual(await call("daily-brief", "remove_sample_data"), { removed: 2 });
    assert.equal((await call("daily-brief", "widget_brief")).none, true);
  });

  test("aurora watch: a night fetched for the sample place is sample data too, and goes with it; your own place keeps what's fetched after (#844)", async () => {
    await installFrom(t.platform, join(SEEDS, "aurora-watch"));
    t.platform.approveGrants(USER, "aurora-watch");
    await t.platform.startOver(USER, "aurora-watch", { confirm: "aurora-watch", sample: true });
    assert.deepEqual(await call("aurora-watch", "sample_rows"), { rows: 7 }, "6 nights and the place");
    // Until the owner chooses a place, the page and the widget say it's the sample place, whatever night it is.
    assert.equal((await call("aurora-watch", "get_place")).sample, true);
    const w = await call("aurora-watch", "widget_aurora", {});
    assert.deepEqual([w.sample, w.place], [true, "Tromsø (sample)"]);
    assert.match(w.text, /Tromsø is the sample place until you choose yours\.$/);
    const nights = (await call("aurora-watch", "list_nights", { limit: 60 })).nights;
    assert.ok(nights.length === 6 && nights.every((n: { sample?: boolean }) => n.sample === true), "each made-up night says it's a sample, so the page doesn't say when it was read");
    // A fetch as the schedule or the page makes it, on the sample place (the payloads stand in for NOAA and MET Norway).
    const fetched = JSON.parse(readFileSync(join(SEEDS, "aurora-watch", "sample", "calls.json"), "utf8")).find((c: { input: { date?: string } }) => c.input.date === "2026-02-14").input;
    await call("aurora-watch", "fetch_tonight", fetched);
    assert.deepEqual(await call("aurora-watch", "sample_rows"), { rows: 7 }, "the night fetched again is still sample data");
    const read = (await call("aurora-watch", "list_nights", { limit: 60 })).nights.find((n: { night_date: string }) => n.night_date === "2026-02-14");
    assert.equal(read.sample, undefined, "a night read for real says when it was read, though Remove sample data still takes it");
    assert.deepEqual(await call("aurora-watch", "remove_sample_data"), { removed: 7, nights: 6, places: 1 });
    assert.equal(await call("aurora-watch", "get_place"), null, "Tromsø doesn't stay as your place");
    // Chosen again by the owner, the place is theirs, and so is a night fetched after.
    await t.platform.startOver(USER, "aurora-watch", { confirm: "aurora-watch", sample: true });
    await call("aurora-watch", "set_place", { name: "Tromsø", latitude: 69.65, longitude: 18.96, timezone: "Europe/Oslo" });
    assert.equal((await call("aurora-watch", "get_place")).sample, undefined, "chosen by the owner, even the same place: no longer the sample place");
    assert.equal((await call("aurora-watch", "widget_aurora", {})).sample, undefined);
    await call("aurora-watch", "fetch_tonight", fetched);
    assert.deepEqual(await call("aurora-watch", "remove_sample_data"), { removed: 5, nights: 5, places: 0 });
    assert.deepEqual((await call("aurora-watch", "list_nights", { limit: 60 })).nights.map((n: { night_date: string }) => n.night_date), ["2026-02-14"]);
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
