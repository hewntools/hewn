// SPDX-License-Identifier: AGPL-3.0-or-later
// Hewn writes the app names (0.5.0, #997): a new app's skeleton is app.json, and an app on the names from before moves
// over by being used, when a change's workspace opens, a client packs it or it's shared (toAppNames). The move-over
// alone changes no access and shows the person nothing of its own.
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { unpackBundle } from "@hewntools/core/bundle.ts";
import { codeFiles } from "@hewntools/core/code.ts";
import { isWorkspaceOnly, versionFiles } from "@hewntools/core/files.ts";
import { toAppNames } from "@hewntools/core/manifest-names.ts";
import { editJson, editText, FIXTURES, installFrom, installSeed, onOldNames, setup } from "./helpers.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();
const bytes = (s: string) => enc.encode(s);

describe("toAppNames: the files moved to the app names, each name where it stands", () => {
  test("capability.json becomes app.json; requires.capabilities and the kind are renamed in place, nothing else moves", () => {
    const src = `{\n  "id": "x",\n  "kind": "capability",\n  "note": {"requires": {"capabilities": 1}},\n  "requires": { "hosts": ["a"], "capabilities": [{ "id": "y", "operations": ["a@1"] }] },\n  "said": "requires \\"capabilities\\""\n}\n`;
    const out = toAppNames({ "capability.json": bytes(src), "src/index.ts": bytes("x") })!;
    assert.deepEqual(Object.keys(out).sort(), ["app.json", "src/index.ts"]);
    const moved = dec.decode(out["app.json"]);
    assert.equal(moved, src.replace('"kind": "capability"', '"kind": "app"').replace('"hosts": ["a"], "capabilities"', '"hosts": ["a"], "apps"'));
    assert.equal(moved.split("\n").length, src.split("\n").length, "its lines stay where they were (a listing's findings name them)");
  });

  test("nothing to move: the app names already, or no manifest; both files are refused; a file that isn't JSON is renamed as it is", () => {
    assert.equal(toAppNames({ "app.json": bytes("{}") }), null);
    assert.equal(toAppNames({ "app.json": bytes('{ "requires": { "apps": [] } }') }), null);
    assert.deepEqual(toAppNames({ "app.json": bytes('{ "requires": { "capabilities": [] } }') }), { "app.json": bytes('{ "requires": { "apps": [] } }') }, "app.json with an old field moves too");
    assert.equal(toAppNames({ "src/index.ts": bytes("x") }), null);
    assert.throws(() => toAppNames({ "app.json": bytes("{}"), "capability.json": bytes("{}") }), /has both app\.json and capability\.json/);
    assert.deepEqual(toAppNames({ "capability.json": bytes("{ not json") }), { "app.json": bytes("{ not json") });
  });

  test("the code view of a moved change: the base is moved the same way, so app.json is the same file, not one added beside one removed", () => {
    const base = { "capability.json": bytes('{\n  "requires": { "capabilities": [] }\n}\n'), "src/index.ts": bytes("a\n") };
    const now = { ...toAppNames(base)!, "src/index.ts": bytes("b\n") };
    assert.deepEqual(codeFiles(now, base).filter((f) => f.status !== "same").map((f) => [f.path, f.status]), [["src/index.ts", "changed"]]);
  });
});

describe("workspace files under their new names (OTHER_APPS.md, owner-instructions/every-app.md and this-app.md)", () => {
  test("none of them, nor its name before 0.5.0, is ever part of a version", () => {
    const names = ["OTHER_APPS.md", "OTHER_TOOLS.md", "owner-instructions/every-app.md", "owner-instructions/this-app.md", "owner-instructions/every-tool.md", "owner-instructions/this-tool.md"];
    for (const n of names) assert.ok(isWorkspaceOnly(n), n);
    assert.deepEqual(Object.keys(versionFiles(Object.fromEntries([...names, "app.json"].map((n) => [n, bytes("x")])))), ["app.json"]);
  });
});

describe("Hewn writes the app names", () => {
  let t: ReturnType<typeof setup>;
  let dir: string;
  beforeEach(async () => {
    t = setup();
    await installSeed(t.platform);
    // An app on the names from before 0.5.0 that calls another, its grants given.
    dir = mkdtempSync(join(tmpdir(), "hewn-names-"));
    cpSync(join(FIXTURES, "run-feeder"), dir, { recursive: true });
    await installFrom(t.platform, onOldNames(dir));
    for (const g of t.platform.readiness("run-feeder").pendingGrants) t.platform.approveGrant(USER, "run-feeder", g);
  });
  afterEach(() => {
    t.cleanup();
    rmSync(dir, { recursive: true, force: true });
  });

  const stored = async (version: number) => (await t.platform.loadVersion("run-feeder", version)).files;
  const active = () => t.platform.registry.getCapability("run-feeder")!.activeVersion!;
  /** A change to its code only, by `agent`, as its builder makes it. */
  const change = async (agent = t.claude, line = "// a change\n") => {
    t.queue((ws) => editText(join(ws, "src", "index.ts"), (s) => s + line));
    return t.platform.settle((await t.platform.modify(agent, { capabilityId: "run-feeder", request: "change" })).buildId);
  };

  test("a new app's workspace has app.json, no capability.json", async () => {
    let seen: string[] = [];
    t.queue((ws) => {
      seen = ["app.json", "capability.json"].filter((f) => existsSync(join(ws, f)));
    });
    await t.platform.settle((await t.platform.create(USER, { name: "Plant log", purpose: "Log plants", requirements: "Log plants" })).buildId);
    assert.deepEqual(seen, ["app.json"]);
  });

  test("a change opens on the app names and is stored under them; the move-over alone asks for nothing, and an agent's change in Auto Mode goes live", async () => {
    assert.ok((await stored(1))["capability.json"], "installed as it was written");
    let opened: string[] = [];
    t.platform.updateAgent(USER, "claude-code", { approvalMode: "live" });
    t.queue((ws) => {
      opened = ["app.json", "capability.json"].filter((f) => existsSync(join(ws, f)));
      editText(join(ws, "src", "index.ts"), (s) => s + "// a change\n");
    });
    const done = await t.platform.settle((await t.platform.modify(t.claude, { capabilityId: "run-feeder", request: "change" })).buildId);
    assert.equal(done.status, "promoted", done.log.join("\n"));
    assert.deepEqual(opened, ["app.json"]);
    const files = await stored(2);
    assert.equal(files["capability.json"], undefined);
    const m = JSON.parse(dec.decode(files["app.json"]));
    assert.deepEqual(m.requires, { apps: [{ id: "running-log", operations: ["record_run@1", "list_runs@1"] }] });
    const r = t.platform.readiness("run-feeder");
    assert.equal(r.ready, true, "the grants given under the old names still count");
    assert.deepEqual(r.pendingGrants, []);
  });

  test("a change that waits for the owner shows the change, not app.json added beside capability.json removed", async () => {
    const held = await change();
    assert.equal(held.status, "review", held.log.join("\n"));
    const { files } = await t.platform.reviewCode(USER, held.buildId);
    assert.deepEqual(files.filter((f) => f.status !== "same").map((f) => [f.path, f.status]), [["src/index.ts", "changed"]]);
    assert.equal((await t.platform.reviewFile(USER, held.buildId, "app.json")).status, "same");
  });

  test("a quick change (a manifest edit, no builder) moves it over too, and keeps what it doesn't change", async () => {
    // Allow's change (the builds' own: no blocked site is needed for it here).
    const done = await (t.platform as any).d.builds.siteOnlyModify(USER, "run-feeder", "example.com");
    const settled = await t.platform.settle(done.buildId);
    assert.equal(settled.status, "promoted", settled.log.join("\n"));
    const m = JSON.parse(dec.decode((await stored(active()))["app.json"]));
    assert.deepEqual(m.requires.apps, [{ id: "running-log", operations: ["record_run@1", "list_runs@1"] }]);
    assert.deepEqual(m.requires.hosts, ["example.com"]);
  });

  test("rolled back to a version from before the move-over, it runs; the next change moves it over again", async () => {
    assert.equal((await change(USER)).status, "promoted");
    assert.equal(active(), 2);
    await t.platform.rollback(USER, "run-feeder", 1);
    assert.equal(active(), 1);
    assert.ok((await stored(1))["capability.json"]);
    const out = await t.platform.invoke(t.codex, { capabilityId: "run-feeder", operation: "feed", input: { runs: [{ date: "2026-12-30", distanceKm: 5, durationSeconds: 1500 }] } });
    assert.ok(!("error" in (out as object)), JSON.stringify(out));
    assert.equal((await change(USER, "// again\n")).status, "promoted");
    const files = await stored(active());
    assert.ok(files["app.json"] && !files["capability.json"]);
    assert.match(dec.decode(files["src/index.ts"]), /\/\/ again\n$/);
    assert.doesNotMatch(dec.decode(files["src/index.ts"]), /\/\/ a change/, "built on v1, as rolled back to");
  });

  test("a client's pack of an app on the old names gives app.json, requires.apps in it", async () => {
    const pack = await t.platform.pack(t.claude, { kind: "modify", capabilityId: "run-feeder" });
    const paths = pack.files.map((f) => f.path);
    assert.ok(paths.includes("app.json") && !paths.includes("capability.json"), paths.join(", "));
    assert.match(pack.files.find((f) => f.path === "app.json")!.content, /"apps"/);
  });
});

describe("a widgets build of an app on the old names", () => {
  let t: ReturnType<typeof setup>;
  let dir: string;
  beforeEach(async () => {
    t = setup();
    dir = mkdtempSync(join(tmpdir(), "hewn-names-"));
    cpSync(join(FIXTURES, "ui-counter"), dir, { recursive: true });
    await installFrom(t.platform, onOldNames(dir));
  });
  afterEach(() => {
    t.cleanup();
    rmSync(dir, { recursive: true, force: true });
  });

  test("works, and the app moves over", async () => {
    assert.ok((await t.platform.loadVersion("ui-counter", 1)).files["capability.json"], "on the old names");
    t.queue((ws) => {
      editJson(join(ws, "app.json"), (m) => {
        m.abi = "2.3";
        m.operations.push({ name: "widget_count", description: "Count widget", version: 1, sideEffect: "read", inputSchema: { type: "object", properties: {} }, outputSchema: { type: "object", required: ["template"] } });
        m.widgets = [{ name: "count", version: 1, title: "Count", operation: "widget_count@1", sizes: ["small"], open: "ui" }];
      });
      editText(join(ws, "src/index.ts"), (s) => s.replace(/};\s*$/, `  "widget_count@1": (_: unknown, { db }: Ctx) => ({ template: "stat", value: count(db), caption: "taps" }),\n};\n`));
      editJson(join(ws, "tests/cases.json"), (c) => c.push({ name: "widget", operation: "widget_count", input: {}, expect: { template: "stat", value: 1 } }));
    });
    const done = await t.platform.settle((await t.platform.addWidgets(USER, { capabilityId: "ui-counter", request: "count" })).buildId);
    assert.equal(done.status, "promoted", done.log.join("\n"));
    const files = (await t.platform.loadVersion("ui-counter", 2)).files;
    assert.ok(files["app.json"] && !files["capability.json"]);
  });

  test("a shared file of it holds app.json; the version stored stays as it was", async () => {
    const { bundle } = await t.platform.shareBundle(USER, "ui-counter");
    const { files } = unpackBundle(bundle);
    assert.ok(files["app.json"] && !files["capability.json"], Object.keys(files).join(", "));
    assert.ok((await t.platform.loadVersion("ui-counter", 1)).files["capability.json"]);
  });
});

