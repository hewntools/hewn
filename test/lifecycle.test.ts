// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { type Agent, USER } from "@hewntools/core/auth.ts";
import { migrationProblems } from "@hewntools/core/migrations.ts";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { editJson, editText, installSeed, SEED, settled, setup } from "./helpers.ts";

const write = (path: string, content: string) => (mkdirSync(dirname(path), { recursive: true }), writeFileSync(path, content));
const backups = (t: ReturnType<typeof setup>, id: string) => (existsSync(join(t.home.capabilities, id, "backups")) ? readdirSync(join(t.home.capabilities, id, "backups")) : []);

const recordRun = (manifest: any) => manifest.operations.find((o: any) => o.name === "record_run" && o.version === 1);

describe("modification lifecycle", () => {
  let t: ReturnType<typeof setup>;
  beforeEach(async () => {
    t = setup();
    await installSeed(t.platform);
    await t.platform.invoke(t.claude, {
      capabilityId: "running-log",
      operation: "record_run",
      input: { distanceKm: 5, durationSeconds: 1680, date: "2026-10-03" },
    });
  });
  afterEach(() => t.cleanup());

  /** A compatible change: optional `location` on record_run@1, surfaced by list_runs@1. */
  function addLocation(ws: string) {
    editJson(join(ws, "capability.json"), (m) => {
      recordRun(m).inputSchema.properties.location = { type: "string" };
      m.operations.find((o: any) => o.name === "list_runs").outputSchema.properties.runs.items.properties.location = { type: "string" };
    });
    writeFileSync(join(ws, "migrations", "002_add_location.sql"), "ALTER TABLE runs ADD COLUMN location TEXT;\n");
    editText(join(ws, "src", "index.ts"), (s) =>
      s
        .replace("notes?: string }, { db }", "notes?: string; location?: string }, { db }")
        .replace("notes, recorded_at) VALUES (?, ?, ?, ?, ?, ?)", "notes, recorded_at, location) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .replace("new Date().toISOString());", "new Date().toISOString(), input.location ?? null);")
        .replace("SELECT id, date, distance_km, duration_seconds, notes FROM", "SELECT id, date, distance_km, duration_seconds, notes, location FROM")
        .replace("notes: string | null }", "notes: string | null; location?: string | null }")
        .replace("...(r.notes !== null ? { notes: r.notes } : {}),", "...(r.notes !== null ? { notes: r.notes } : {}),\n        ...(r.location ? { location: r.location } : {}),"),
    );
    editJson(join(ws, "tests", "cases.json"), (cases) =>
      cases.push(
        { name: "location", operation: "record_run", input: { distanceKm: 1, durationSeconds: 300, date: "2027-01-01", location: "park" } },
        { name: "lists location", operation: "list_runs", input: { from: "2027-01-01" }, expect: { runs: [{ location: "park" }] } },
      ),
    );
  }

  test("compatible change becomes a new version; state and contract survive", async () => {
    let workspace = "";
    const done = await t.build(
      () => t.platform.modify(t.claude, { capabilityId: "running-log", request: "add location" }),
      (ws) => ((workspace = ws), addLocation(ws)),
    );
    assert.equal(done.status, "promoted", done.log.join("\n"));
    assert.ok(!existsSync(workspace), "workspace cleaned up");
    assert.equal(backups(t, "running-log").length, 1, "state backed up before migration");

    const manifest = t.platform.get(t.codex, "running-log");
    assert.ok(recordRun(manifest).inputSchema.properties.location, "still record_run@1, now with location");

    await t.platform.invoke(t.codex, { capabilityId: "running-log", operation: "list_runs" }).then(({ result }) => {
      assert.equal((result as any).runs.length, 1, "run recorded under v1 survived");
    });
    await t.platform.invoke(t.claude, {
      capabilityId: "running-log",
      operation: "record_run",
      operationVersion: 1,
      input: { distanceKm: 2, durationSeconds: 600, location: "forest" },
    });
    const { result } = await t.platform.invoke(t.codex, { capabilityId: "running-log", operation: "list_runs" });
    assert.equal((result as any).runs[1].location, "forest");
  });

  test("breaking change to a published contract is rejected; active version keeps serving", async () => {
    const done = await t.build(
      () => t.platform.modify(t.claude, { capabilityId: "running-log", request: "make notes required" }),
      (ws) => editJson(join(ws, "capability.json"), (m) => recordRun(m).inputSchema.required.push("notes")),
    );
    assert.equal(done.status, "failed");
    assert.match(done.log.join("\n"), /record_run@1 input \$\.notes: newly required/);

    await t.platform.invoke(t.codex, {
      capabilityId: "running-log",
      operation: "record_run",
      input: { distanceKm: 1, durationSeconds: 300 },
    });
  });

  test("breaking change as a new operation version is accepted; latest is default", async () => {
    const done = await t.build(
      () => t.platform.modify(t.claude, { capabilityId: "running-log", request: "record_run@2 in meters" }),
      (ws) => {
        editJson(join(ws, "capability.json"), (m) => {
          const v2 = structuredClone(recordRun(m));
          v2.version = 2;
          v2.inputSchema.required = ["distanceMeters", "durationSeconds"];
          delete v2.inputSchema.properties.distanceKm;
          v2.inputSchema.properties.distanceMeters = { type: "integer", exclusiveMinimum: 0 };
          m.operations.push(v2);
        });
        editText(join(ws, "src", "index.ts"), (s) =>
          s.replace(
            '  "list_runs@1"',
            `  "record_run@2"(input: { distanceMeters: number; durationSeconds: number; date?: string; notes?: string }, ctx: Ctx) {
    const { distanceMeters, ...rest } = input;
    return operations["record_run@1"]({ ...rest, distanceKm: distanceMeters / 1000 }, ctx);
  },

  "list_runs@1"`,
          ),
        );
        editJson(join(ws, "tests", "cases.json"), (c) => {
          // Unpinned cases resolve to the latest contract; existing cases target @1.
          for (const x of c) x.version ??= 1;
          c.push({ name: "v2", operation: "record_run", version: 2, input: { distanceMeters: 1000, durationSeconds: 300 }, expect: { runId: "$any" } });
        });
      },
    );
    assert.equal(done.status, "promoted", done.log.join("\n"));

    const latest = await t.platform.invoke(t.codex, { capabilityId: "running-log", operation: "record_run", input: { distanceMeters: 3000, durationSeconds: 900 } });
    assert.equal(latest.operation, "record_run@2");
    const v1 = await t.platform.invoke(t.codex, { capabilityId: "running-log", operation: "record_run", operationVersion: 1, input: { distanceKm: 1, durationSeconds: 300 } });
    assert.equal(v1.operation, "record_run@1");
  });

  test("failing test case blocks promotion; the builder is re-run with the failure and fixes it", async () => {
    t.platform.maxBuildAttempts = () => 2;
    let feedback: string | undefined;
    const done = await t.build(
      () => t.platform.modify(t.claude, { capabilityId: "running-log", request: "break summary" }),
      (ws) => editText(join(ws, "src", "index.ts"), (s) => s.replace("runCount: r.n,", "runCount: r.n + 1,")),
      (ws, job) => ((feedback = job.feedback), editText(join(ws, "src", "index.ts"), (s) => s.replace("runCount: r.n + 1,", "runCount: r.n,"))),
    );
    assert.match(feedback ?? "", /test 'empty summary'/, "second attempt sees the failure");
    assert.equal(done.status, "promoted", done.log.join("\n"));
    assert.match(done.log.join("\n"), /attempt 1: FAILED: 2 of 8 test cases failed[\s\S]*test 'empty summary'/);
  });

  test("destructive or rewritten migrations are rejected", async () => {
    const r1 = await t.build(
      () => t.platform.modify(t.claude, { capabilityId: "running-log", request: "drop" }),
      (ws) => write(join(ws, "migrations", "002_reset.sql"), "DROP TABLE runs;"),
    );
    assert.equal(r1.status, "failed");
    assert.match(r1.log.join("\n"), /destructive/);

    const r2 = await t.build(
      () => t.platform.modify(t.claude, { capabilityId: "running-log", request: "rewrite" }),
      (ws) => editText(join(ws, "migrations", "001_init.sql"), (s) => s + "\n-- edited"),
    );
    assert.equal(r2.status, "failed");
    assert.match(r2.log.join("\n"), /append-only/);
  });

  test("a migration with anything after its last statement is refused by name; node:sqlite would run it, workerd wouldn't", async () => {
    for (const sql of ["ALTER TABLE runs ADD COLUMN shoe TEXT;\n-- shoes", "ALTER TABLE runs ADD COLUMN shoe TEXT;;"]) {
      const r = await t.build(
        () => t.platform.modify(t.claude, { capabilityId: "running-log", request: "shoe" }),
        (ws) => write(join(ws, "migrations", "002_shoe.sql"), sql),
      );
      assert.equal(r.status, "failed", sql);
      assert.match(r.log.join("\n"), /migration 002_shoe\.sql: nothing may follow the last statement; end it with `;`/);
    }
    // Comments before, between and inside statements are fine.
    const ok = await t.build(
      () => t.platform.modify(t.claude, { capabilityId: "running-log", request: "shoe" }),
      (ws) => write(join(ws, "migrations", "002_shoe.sql"), "-- shoes; and more\nALTER TABLE runs ADD COLUMN shoe TEXT /* the model */;\n/* size */ ALTER TABLE runs ADD COLUMN size TEXT DEFAULT ';';\n"),
    );
    assert.equal(ok.status, "promoted", ok.log.join("\n"));
  });

  test("how a migration ends: the rule's cases, without a build", () => {
    const end = (sql: string) => migrationProblems([{ name: "003_notes.sql", sql }], []).map((p) => p.replace("migration 003_notes.sql: ", ""));
    const follows = "nothing may follow the last statement; end it with `;`";
    const cases: [string, string[]][] = [
      ["CREATE TABLE notes (id INTEGER);", []],
      ["CREATE TABLE notes (id INTEGER);\r\nCREATE INDEX n ON notes (id);\r\n", []],
      ["INSERT INTO notes VALUES ('it''s; done');", []],
      ["INSERT INTO notes VALUES ('-- not a comment', '/* nor this');", []],
      ["CREATE TABLE notes (id INTEGER); /* done */", [follows]],
      ["CREATE TABLE notes (id INTEGER);\r\n-- done\r\n", [follows]],
      ["CREATE TABLE notes (id INTEGER);;", [follows]],
      ["CREATE TABLE notes (id INTEGER);\u00a0", [follows]],
      ["CREATE TABLE notes (id INTEGER); /* never closed", [follows]],
      ["INSERT INTO notes VALUES ('never closed);", ["end it with `;`"]],
      ["-- only a comment\n/* and another; */", ["end it with `;`"]],
      ["CREATE TABLE notes (id INTEGER)", ["end it with `;`"]],
      ["CREATE TABLE notes (id INTEGER); CREATE INDEX n ON notes (id)", ["end it with `;`"]],
    ];
    for (const [sql, want] of cases) assert.deepEqual(end(sql), want, JSON.stringify(sql));
    // One a version shipped before the rule ran already and can't be edited: it isn't refused.
    const shipped = { name: "002_old.sql", sql: "CREATE TABLE old (id INTEGER);\n-- end" };
    assert.deepEqual(migrationProblems([shipped], [shipped]), []);
  });

  test("implementation must export every declared operation", async () => {
    const r = await t.build(
      () => t.platform.modify(t.claude, { capabilityId: "running-log", request: "x" }),
      (ws) => editText(join(ws, "src", "index.ts"), (s) => s.replace('"get_summary@1"', '"get_summary_typo@1"')),
    );
    assert.equal(r.status, "failed");
    assert.match(r.log.join("\n"), /get_summary@1/);
  });

  test("a build is rejected if the capability changed while it ran (a rollback)", async () => {
    await t.build(() => t.platform.modify(t.claude, { capabilityId: "running-log", request: "a" }), () => {});
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    t.queue(() => gate);
    const stale = await t.platform.modify(t.claude, { capabilityId: "running-log", request: "b" });
    await t.platform.rollback(USER, "running-log");
    release();
    const done = await t.platform.settle(stale.buildId);
    assert.equal(done.status, "failed");
    assert.match(done.log.join("\n"), /changed since this build started/);
  });

  test("changes to one capability take turns: each starts from what the one before it left", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const seen: string[] = [];
    const mark = (n: string) => (ws: string) => (seen.push(readFileSync(join(ws, "src", "index.ts"), "utf8")), editText(join(ws, "src", "index.ts"), (s) => `${s}\n// ${n}`));
    t.queue(async (ws) => (await gate, mark("first")(ws)), mark("second"), mark("third"));
    // The owner's changes: an agent's would wait for the owner, and one held for review holds nothing up.
    const first = await t.platform.modify(USER, { capabilityId: "running-log", request: "a" });
    const second = await t.platform.modify(USER, { capabilityId: "running-log", request: "b" });
    const third = await t.platform.modify(USER, { capabilityId: "running-log", request: "c" });
    assert.equal(second.status, "waiting");
    assert.equal(second.dependsOn, first.buildId);
    assert.equal(second.queued, true);
    assert.match(second.instructions!, /the change to the same capability before it/);
    assert.equal(third.dependsOn, second.buildId, "in the order asked");
    // What a new change would land after, for the intake and agents.
    assert.deepEqual(t.platform.changesComing(t.claude, "running-log").map((c) => [c.buildId, c.request]), [[first.buildId, "a"], [second.buildId, "b"], [third.buildId, "c"]]);
    release();
    for (const b of [first, second, third]) assert.equal((await t.platform.settle(b.buildId)).status, "promoted");
    assert.deepEqual(t.platform.changesComing(t.claude, "running-log"), []);
    assert.equal(t.platform.registry.getBuild(third.buildId)!.resultVersion, 4);
    assert.match(seen[2], /\/\/ first\n\/\/ second$/, "the third built on the first two");
  });

  test("a change queued behind one that fails starts anyway, from the active version", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    t.queue(async (ws) => (await gate, writeFileSync(join(ws, "capability.json"), "{ not json")), () => {});
    const first = await t.platform.modify(t.claude, { capabilityId: "running-log", request: "a" });
    const second = await t.platform.modify(t.claude, { capabilityId: "running-log", request: "b" });
    assert.equal(second.status, "waiting");
    release();
    assert.equal((await t.platform.settle(first.buildId)).status, "failed");
    const done = await settled(t.platform, second.buildId);
    assert.equal(done.status, "promoted", done.log.join("\n"));
    assert.equal(done.resultVersion, 2);
  });
});

describe("creation lifecycle", () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => (t = setup()));
  afterEach(() => t.cleanup());

  test("create reserves identity; capability is invisible until promoted", async () => {
    let brief = false;
    const empty = await t.build(
      () => t.platform.create(t.claude, { name: "Reading List", purpose: "Track books", requirements: "add and list books" }),
      (ws) => void (brief = existsSync(join(ws, "BUILDER.md"))),
    );
    assert.equal(empty.capabilityId, "reading-list");
    assert.ok(brief, "the builder gets BUILDER.md");
    assert.equal(empty.status, "failed", "skeleton has no operations");
    assert.deepEqual(t.platform.list(t.codex), []);

    const ok = await t.build(
      () => t.platform.retryBuild(t.claude, empty.buildId),
      (ws) => {
        editJson(join(ws, "capability.json"), (m) => {
          m.operations = [
            {
              name: "add_book",
              description: "Add a book",
              version: 1,
              sideEffect: "write",
              inputSchema: { type: "object", required: ["title"], properties: { title: { type: "string" } } },
              outputSchema: { type: "object", required: ["count"], properties: { count: { type: "integer" } } },
            },
          ];
        });
        write(join(ws, "migrations", "001_init.sql"), "CREATE TABLE books (title TEXT NOT NULL);");
        write(
          join(ws, "src", "index.ts"),
          `export const operations = {
  "add_book@1"(input: { title: string }, { db }: { db: any }) {
    db.prepare("INSERT INTO books (title) VALUES (?)").run(input.title);
    return { count: (db.prepare("SELECT COUNT(*) AS n FROM books").get() as any).n };
  },
};
`,
        );
        write(join(ws, "tests", "cases.json"), JSON.stringify([{ name: "adds", operation: "add_book", input: { title: "Dune" }, expect: { count: 1 } }]));
      },
    );
    assert.equal(ok.status, "promoted", ok.log.join("\n"));
    const { result } = await t.platform.invoke(t.codex, { capabilityId: "reading-list", operation: "add_book", input: { title: "Emma" } });
    assert.deepEqual(result, { count: 1 }, "live state is separate from test state");
  });

  test("duplicate id is a conflict while the first is being built or waits; the build is named only to who may see it", async () => {
    t.queue(() => new Promise(() => {}));
    const first = await t.platform.create(t.claude, { name: "Reading List", purpose: "x", requirements: "x" });
    await assert.rejects(t.platform.create(t.claude, { name: "reading list!", purpose: "x", requirements: "x" }), new RegExp(`'reading-list' is already being built \\(build ${first.buildId}\\)`));
    const waiting = await t.platform.create(t.claude, { name: "Reading Notes", purpose: "x", requirements: "x", after: first.buildId });
    assert.equal(waiting.status, "waiting");
    await assert.rejects(t.platform.create(t.claude, { name: "Reading Notes", purpose: "x", requirements: "x" }), new RegExp(`'reading-notes' is already being built \\(build ${waiting.buildId}\\)`));
    const narrow: Agent = { id: "narrow", kind: "agent", scopes: new Set(["create"]), capabilities: new Set(["something-else"]) };
    await assert.rejects(t.platform.create(narrow, { name: "Reading List", purpose: "x", requirements: "x" }), { message: "'reading-list' is already being built; wait for it, or cancel it" });
  });

  test("a create that never promoted gives its name to the next one; one being built doesn't; the old one can't be retried over it", async () => {
    const ask = { name: "Running Log", purpose: "runs", requirements: "record runs" };
    const overloaded = () => {
      throw new Error("model overloaded");
    };
    t.queue(() => new Promise(() => {}));
    const first = await t.platform.create(USER, ask);
    await assert.rejects(t.platform.create(USER, ask), new RegExp(`'running-log' is already being built \\(build ${first.buildId}\\)`));
    await assert.rejects(t.platform.install(USER, { name: ask.name, purpose: ask.purpose, builder: `copy:${SEED}` }), /'running-log' is already being built/);
    t.platform.cancelBuild(USER, first.buildId);

    // Cancelled: the same name builds again, under the same id, which goes by the new request now.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    t.queue(async () => (await gate, overloaded()));
    const second = await t.platform.create(USER, { ...ask, name: "Running log!", purpose: "runs, again" });
    assert.equal(second.capabilityId, "running-log");
    const { name, purpose } = t.platform.registry.getCapability("running-log")!;
    assert.deepEqual({ name, purpose }, { name: "Running log!", purpose: "runs, again" });
    // The old build's Retry: refused while the new one is being built, fine again once that one failed.
    await assert.rejects(t.platform.retryBuild(USER, first.buildId), new RegExp(`'running-log' is being built again \\(build ${second.buildId}\\)`));
    release();
    assert.equal((await t.platform.settle(second.buildId)).status, "failed");
    const retried = await t.build(() => t.platform.retryBuild(USER, first.buildId), overloaded);
    assert.equal(retried.status, "failed");

    // Failed: the same name builds again too; once it's live, the old build says so.
    const third = await t.build(() => t.platform.create(USER, ask), (ws) => cpSync(SEED, ws, { recursive: true }));
    assert.equal(third.status, "promoted", third.log.join("\n"));
    await assert.rejects(t.platform.retryBuild(USER, retried.buildId), /has been created since/);
    // Live under its name: the name is taken (the message names a tool, or an app since #713).
    await assert.rejects(t.platform.create(USER, ask), /already have an? (tool|app) called Running Log/);
  });

  test("a paused create keeps its name until the owner continues or stops it: a new create, an install and an older build's Retry are refused", async () => {
    const ask = { name: "Running Log", purpose: "runs", requirements: "record runs" };
    const overloaded = () => {
      throw new Error("model overloaded");
    };
    const paused = () => {
      throw Object.assign(new Error("used its allowance; its work is kept"), { paused: true });
    };
    const first = await t.build(() => t.platform.create(USER, ask), overloaded);
    assert.equal(first.status, "failed");
    // A new create of the name takes the id over, and the builder's host pauses it.
    const second = await t.build(() => t.platform.create(t.claude, { ...ask, purpose: "runs, again" }), paused);
    assert.equal(second.failure?.paused, true);
    // Taking the id over again would strand its kept work (its Continue would then be refused).
    const owners = { message: `'running-log' is paused (build ${second.buildId}): Continue or Stop it in Hewn first` };
    await assert.rejects(t.platform.create(USER, ask), owners);
    await assert.rejects(t.platform.install(USER, { name: ask.name, purpose: ask.purpose, builder: `copy:${SEED}` }), owners);
    await assert.rejects(t.platform.retryBuild(USER, first.buildId), owners);
    await assert.rejects(t.platform.create(t.claude, ask), { message: `'running-log' is paused (build ${second.buildId}): the owner continues or stops it in Hewn first` });
    const narrow: Agent = { id: "narrow", kind: "agent", scopes: new Set(["create"]), capabilities: new Set(["something-else"]) };
    await assert.rejects(t.platform.create(narrow, ask), { message: "'running-log' is paused: the owner continues or stops it in Hewn first" });
    assert.equal(t.platform.registry.getCapability("running-log")!.purpose, "runs, again", "the id is still the paused build's");

    // Stopped: the name builds again. A create that pauses holds off the stopped one's Retry too, and its own Continue goes on.
    t.platform.cancelBuild(USER, second.buildId);
    const third = await t.build(() => t.platform.create(USER, ask), paused);
    assert.equal(third.failure?.paused, true);
    await assert.rejects(t.platform.retryBuild(USER, second.buildId), { message: `'running-log' is paused (build ${third.buildId}): Continue or Stop it in Hewn first` });
    const continued = await t.build(() => t.platform.retryBuild(USER, third.buildId), (ws) => cpSync(SEED, ws, { recursive: true }));
    assert.equal(continued.status, "promoted", continued.log.join("\n"));
    await assert.rejects(t.platform.retryBuild(USER, first.buildId), /has been created since/);
  });
});
