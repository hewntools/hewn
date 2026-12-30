// SPDX-License-Identifier: AGPL-3.0-or-later
// App names (0.5.0, ABI 2.9): app.json and requires.apps, read beside capability.json and requires.capabilities through
// 0.5.x (packages/core/src/manifest-names.ts). The old names' own tests are every other test's fixtures, unchanged.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { PlatformError } from "@hewntools/core/errors.ts";
import { type CapabilityManifest, validateManifest } from "@hewntools/core/manifest.ts";
import { grantAsKept, manifestPath, normaliseManifest, oldNamesNote } from "@hewntools/core/manifest-names.ts";
import { packBundle, unpackBundle } from "@hewntools/core/bundle.ts";
import { widgetsBuildProblems } from "@hewntools/core/widgets.ts";
import { explainFailure } from "@hewntools/core/failure.ts";
import { readable } from "@hewntools/core/platform/sharing.ts";
import { MANIFEST_SCHEMA, OLD_MANIFEST_SCHEMA, SCHEMA_FILES } from "@hewntools/spec/schemas.ts";
import { FIXTURES, installSeed, onOldNames, setup } from "./helpers.ts";

const code = (c: string, msg?: RegExp) => (e: unknown) => e instanceof PlatformError && e.code === c && (!msg || msg.test(e.message));
const bytes = (s: string) => new TextEncoder().encode(s);
const manifest = (extra: Record<string, unknown> = {}): CapabilityManifest => ({
  id: "x",
  name: "X",
  purpose: "p",
  operations: [{ name: "op", description: "d", version: 1, inputSchema: { type: "object" }, outputSchema: {}, sideEffect: "read" }],
  ...extra,
});
const calls = [{ id: "running-log", operations: ["list_runs@1"] }];

describe("the manifest's names", () => {
  test("the new names are names, not features: taken whatever abi the manifest declares, as the old ones are", () => {
    assert.deepEqual(validateManifest(manifest({ abi: "2.9", kind: "app", requires: { apps: calls } }), "x"), []);
    assert.deepEqual(validateManifest(manifest({ kind: "app", requires: { apps: calls } }), "x"), [], "at 2.0 too: the default kind's name isn't 2.1's kind");
    assert.deepEqual(validateManifest(manifest({ abi: "2.1", kind: "capability", requires: { capabilities: calls } }), "x"), []);
    // A feature in either list is a feature: "optional" needs 2.9 under both names.
    assert.match(validateManifest(manifest({ abi: "2.8", requires: { apps: [{ ...calls[0], optional: true }] } }), "x").join(), /"optional" in requires\.apps needs ABI 2\.9/);
  });

  test("a manifest with both fields is refused, naming both; one with neither is as before", () => {
    const both = validateManifest(manifest({ abi: "2.9", requires: { apps: calls, capabilities: calls } }), "x");
    assert.deepEqual(both, ['requires has both "apps" and "capabilities": keep "apps" ("capabilities" is its name before Hewn 0.5.0) and move what "capabilities" lists into it']);
    assert.match(validateManifest(manifest({ abi: "2.9", requires: { apps: [{ id: "y" }] } }), "x").join(), /requires\/apps\/0 .*operations/);
  });

  test("read once as the rest of Hewn reads it: requires.capabilities moves to requires.apps, a copy; anything else is the same object", () => {
    const old = manifest({ requires: { hosts: ["a.example"], capabilities: calls } });
    const read = normaliseManifest(old);
    assert.deepEqual(read.requires, { hosts: ["a.example"], apps: calls });
    assert.equal(normaliseManifest(manifest({ kind: "capability" })).kind, "capability", "kind as written: what's handed out has it as the app has it");
    assert.equal(normaliseManifest(manifest({ kind: "app" })).kind, "app");
    assert.equal(normaliseManifest(manifest({ kind: "connection" })).kind, "connection");
    assert.ok("capabilities" in old.requires!, "the manifest as written is left as it was");
    const now = manifest({ requires: { apps: calls } });
    assert.equal(normaliseManifest(now), now);
    assert.equal(normaliseManifest(manifest()).requires, undefined);
  });

  test("which file is the manifest: app.json or capability.json; both is refused, naming both", () => {
    assert.equal(manifestPath({ "app.json": bytes("{}") }), "app.json");
    assert.equal(manifestPath({ "capability.json": bytes("{}") }), "capability.json");
    assert.equal(manifestPath({ "src/index.ts": bytes("") }), undefined);
    assert.throws(() => manifestPath({ "app.json": bytes("{}"), "capability.json": bytes("{}") }, "The folder"), code("invalid_request", /^The folder has both app\.json and capability\.json, two manifests: keep app\.json/));
  });

  test("switching over: the old names in use, in one sentence, each with its new name and when it goes", () => {
    assert.equal(oldNamesNote(manifest({ abi: "2.9", requires: { apps: calls } }), "app.json"), null);
    assert.equal(oldNamesNote(manifest({ requires: { capabilities: calls } }), "app.json"), "it uses names from before Hewn 0.5.0, which are removed in 0.6.0: requires.capabilities is now requires.apps");
    assert.equal(
      oldNamesNote(manifest({ kind: "capability", requires: { capabilities: calls } }), "capability.json"),
      'it uses names from before Hewn 0.5.0, which are removed in 0.6.0: capability.json is now app.json, requires.capabilities is now requires.apps and the kind "capability" is now "app"',
    );
  });

  test("a grant of another app's operation is taken as app: or capability:, and kept as capability: through 0.5.x", () => {
    assert.equal(grantAsKept("app:running-log/list_runs@1"), "capability:running-log/list_runs@1");
    assert.equal(grantAsKept("capability:running-log/list_runs@1"), "capability:running-log/list_runs@1");
    assert.equal(grantAsKept("host:app.example"), "host:app.example");
  });

  test("the code reading: the manifest first under either name, then migrations and code, and a file in no folder of its own last", () => {
    const files = { "README.md": bytes("r"), "src/index.ts": bytes("s"), "app.json": bytes("{}"), "migrations/001.sql": bytes("m"), "zz/x.txt": bytes("z") };
    assert.deepEqual(readable(files).files.map((f) => f.path), ["app.json", "migrations/001.sql", "src/index.ts", "README.md", "zz/x.txt"]);
    const { "app.json": _, ...rest } = files;
    assert.equal(readable({ ...rest, "capability.json": bytes("{}") }).files[0].path, "capability.json");
  });

  test("a failed build's title: no manifest is nothing usable under either name; two manifests say so", () => {
    assert.equal(explainFailure(["FAILED: app.json missing (or capability.json, its name before 0.5.0)"]).title, "The build produced nothing usable");
    assert.equal(explainFailure(["FAILED: capability.json is not valid JSON: x"]).title, "The build produced nothing usable");
    assert.notEqual(explainFailure(["FAILED: src/webapp.json is not valid JSON: x"]).title, "The build produced nothing usable", "a whole file name only");
    assert.equal(explainFailure(["FAILED: The workspace has both app.json and capability.json, two manifests: keep app.json"]).title, "It has two manifests");
  });

  test("the spec publishes app.schema.json, with capability.schema.json beside it marked deprecated", () => {
    assert.equal(SCHEMA_FILES["app.schema.json"], MANIFEST_SCHEMA);
    assert.equal(SCHEMA_FILES["capability.schema.json"], OLD_MANIFEST_SCHEMA);
    assert.equal(OLD_MANIFEST_SCHEMA.deprecated, true);
    assert.equal(MANIFEST_SCHEMA.properties.requires.properties.capabilities.deprecated, true);
    assert.ok(MANIFEST_SCHEMA.properties.requires.properties.apps);
    assert.deepEqual(MANIFEST_SCHEMA.properties.kind.enum, ["app", "capability", "connection"]);
  });

  test("a shared file has its manifest under one name or the other, never both", () => {
    // About the manifest in the zip, app.json or capability.json; the sidecar is the one Hewn writes since 0.5.0 (#996).
    const sidecar = { format: 1, hewn: "test", abi: "2.9", exportedAt: "2026-12-30T00:00:00Z", app: { id: "x", version: 1, hash: "f".repeat(64) } };
    assert.ok(unpackBundle(packBundle({ "app.json": bytes("{}") }, sidecar)).files["app.json"]);
    assert.throws(() => unpackBundle(packBundle({ "src/index.ts": bytes("") }, sidecar)), /This zip has no app\.json\./);
    assert.throws(() => unpackBundle(packBundle({ "app.json": bytes("{}"), "capability.json": bytes("{}") }, sidecar)), /This app has two manifests, app\.json and capability\.json, so Hewn won't install it\. Whoever shared it can share it again with app\.json only\./);
  });
});

/** Run Feeder (it calls Running Log) as a folder, under the new names or the old. */
function feeder(names: "new" | "old" | "both"): string {
  const dir = mkdtempSync(join(tmpdir(), "hewn-app-names-"));
  cpSync(join(FIXTURES, "run-feeder"), dir, { recursive: true });
  if (names === "old") return onOldNames(dir);
  const m = JSON.parse(readFileSync(join(dir, "app.json"), "utf8"));
  m.kind = "app";
  writeFileSync(join(dir, "app.json"), JSON.stringify(m, null, 2));
  if (names === "both") writeFileSync(join(dir, "capability.json"), JSON.stringify({ ...m, kind: undefined, requires: { capabilities: m.requires.apps } }, null, 2));
  return dir;
}

const filesOf = (dir: string, rel = ""): Record<string, Uint8Array> =>
  Object.assign({}, ...readdirSync(join(dir, rel)).map((e) => (statSync(join(dir, rel, e)).isDirectory() ? filesOf(dir, join(rel, e)) : { [join(rel, e)]: new Uint8Array(readFileSync(join(dir, rel, e))) })));

describe("an app under the new names", () => {
  let t: ReturnType<typeof setup>;
  const dirs: string[] = [];
  const folder = (names: "new" | "old" | "both") => (dirs.push(feeder(names)), dirs.at(-1)!);
  const install = async (dir: string) => t.platform.settle((await t.platform.install(USER, { name: "Run Feeder", purpose: "feeds", builder: `copy:${dir}` })).buildId);

  beforeEach(async () => {
    t = setup();
    await installSeed(t.platform);
  });
  afterEach(() => {
    t.cleanup();
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  test("installed from a folder: it asks for what requires.apps lists, a grant given as app: is kept, and it runs", async () => {
    const b = await install(folder("new"));
    assert.equal(b.status, "promoted", b.log.join("\n"));
    assert.deepEqual(t.platform.readiness("run-feeder").pendingGrants, ["capability:running-log/record_run@1", "capability:running-log/list_runs@1"]);
    t.platform.approveGrant(USER, "run-feeder", "app:running-log/record_run@1");
    t.platform.approveGrant(USER, "run-feeder", "capability:running-log/list_runs@1");
    assert.equal(t.platform.readiness("run-feeder").ready, true);
    const out = await t.platform.invoke(t.codex, { capabilityId: "run-feeder", operation: "feed", input: { runs: [{ date: "2026-12-30", distanceKm: 5, durationSeconds: 1500 }] } });
    assert.deepEqual(out.result, { added: 1 });
    // What an agent or a page is handed: the new name, and the old one beside it through 0.5.x.
    const got = t.platform.get(USER, "run-feeder");
    assert.deepEqual(got.requires?.apps, got.requires?.capabilities);
    assert.equal(got.requires?.apps?.[0].id, "running-log");
    // Stored as it was written, under its own file name.
    const { files } = await t.platform.loadVersion("run-feeder", 1);
    assert.deepEqual(Object.keys(files).filter((p) => p.endsWith(".json") && !p.includes("/")), ["app.json"]);
  });

  test("installed from a shared file: staged, installed and allowed as any other", async () => {
    // app.json in the zip; the sidecar as Hewn writes it since 0.5.0 (#996).
    const zip = packBundle(filesOf(folder("new")), { format: 1, hewn: "test", abi: "2.9", exportedAt: "2026-12-30T00:00:00Z", app: { id: "run-feeder", version: 1, hash: "f".repeat(64) } });
    const staged = await t.platform.stageBundle(USER, zip);
    const b = await t.platform.settle((await t.platform.installBundle(USER, staged.token, { name: "Run Feeder", sample: false })).buildId);
    assert.equal(b.status, "promoted", b.log.join("\n"));
    assert.equal(b.log.filter((l) => l.includes("old names")).length, 0, "nothing to switch over");
    assert.deepEqual(t.platform.readiness("run-feeder").pendingGrants, ["capability:running-log/record_run@1", "capability:running-log/list_runs@1"]);
  });

  test("a widgets build compares what it requires in one shape: the same list under the other name is no change", () => {
    const base = normaliseManifest(manifest({ abi: "2.1", requires: { capabilities: calls } }));
    const next = normaliseManifest(manifest({ abi: "2.9", requires: { apps: calls }, widgets: [{ name: "w", version: 1, title: "W", operation: "op@1", sizes: ["small"] }] }));
    assert.deepEqual(widgetsBuildProblems({ manifest: base, files: {} }, { manifest: next, files: {} }), []);
    const other = normaliseManifest({ ...next, requires: { apps: [{ id: "running-log", operations: ["record_run@1"] }] } });
    assert.deepEqual(widgetsBuildProblems({ manifest: base, files: {} }, { manifest: other, files: {} }), ['"requires" changed (a widgets build may only change widgets)']);
    // The default kind under its three names is one kind; a connection is another.
    for (const [from, to] of [["capability", "app"], [undefined, "app"], ["capability", undefined]] as const) assert.deepEqual(widgetsBuildProblems({ manifest: { ...base, kind: from }, files: {} }, { manifest: { ...next, kind: to }, files: {} }), [], `${from} → ${to}`);
    assert.deepEqual(widgetsBuildProblems({ manifest: { ...base, kind: "capability" }, files: {} }, { manifest: { ...next, kind: "connection" }, files: {} }), ['"kind" changed (a widgets build may only change widgets)']);
  });

  test("a folder with both manifests is refused, naming both", async () => {
    const b = await install(folder("both"));
    assert.equal(b.status, "failed");
    assert.match(b.log.join("\n"), /has both app\.json and capability\.json/);
  });

  test("under the old names it installs as before, and is told once which names to switch to", async () => {
    const b = await install(folder("old"));
    assert.equal(b.status, "promoted", b.log.join("\n"));
    assert.deepEqual(t.platform.readiness("run-feeder").pendingGrants, ["capability:running-log/record_run@1", "capability:running-log/list_runs@1"]);
    // Once, in its log: nothing for the owner to fix, so no warning on its card.
    assert.deepEqual(b.log.filter((l) => l.includes("old names")), ["attempt 1: old names: it uses names from before Hewn 0.5.0, which are removed in 0.6.0: capability.json is now app.json and requires.capabilities is now requires.apps"]);
  });

  test("a version's row is stored as the app was written, so a Hewn from before finds its callees; read in one shape", async () => {
    await install(folder("old"));
    const raw = (v: number) => JSON.parse((t.platform.registry.db.prepare("SELECT manifest FROM capability_versions WHERE capability_id = ? AND version = ?").get("run-feeder", v) as { manifest: string }).manifest);
    assert.deepEqual(raw(1).requires, { capabilities: [{ id: "running-log", operations: ["record_run@1", "list_runs@1"] }] }, "as written");
    assert.deepEqual(t.platform.registry.getVersion("run-feeder", 1)!.manifest.requires, { apps: [{ id: "running-log", operations: ["record_run@1", "list_runs@1"] }] }, "as read");
  });

  test("a version stored before 0.5.0 is read under the new name", async () => {
    await install(folder("old"));
    // As a 0.4 Hewn stored it: requires.capabilities in the version's row.
    const row = t.platform.registry.getVersion("run-feeder", 1)!;
    const { apps, ...rest } = row.manifest.requires!;
    t.platform.registry.db.prepare("UPDATE capability_versions SET manifest = ? WHERE capability_id = ? AND version = 1").run(JSON.stringify({ ...row.manifest, requires: { ...rest, capabilities: apps } }), "run-feeder");
    assert.deepEqual(t.platform.registry.getVersion("run-feeder", 1)!.manifest.requires, { apps });
    assert.deepEqual(t.platform.readiness("run-feeder").pendingGrants, ["capability:running-log/record_run@1", "capability:running-log/list_runs@1"]);
  });

  test("checked and submitted by a client under either name; both is refused before anything runs", async () => {
    const asNew = filesOf(folder("new"));
    const checked = await t.platform.checkFiles(t.claude, { files: Object.entries(asNew).map(([path, b]) => ({ path, content: new TextDecoder().decode(b) })) });
    assert.equal(checked.passed, true, checked.text);
    assert.doesNotMatch(checked.text, /Names to change/);
    const old = await t.platform.checkFiles(t.claude, { files: Object.entries(filesOf(folder("old"))).map(([path, b]) => ({ path, content: new TextDecoder().decode(b) })) });
    assert.equal(old.passed, true, old.text);
    assert.match(old.text, /\n\nNames to change before Hewn 0\.6\.0 \(they work until then\):\n- it uses names from before Hewn 0\.5\.0, which are removed in 0\.6\.0: capability\.json is now app\.json and requires\.capabilities is now requires\.apps\n\n/);
    assert.doesNotMatch(old.text, /What passed:[^]*old names/, "a part of its own, once");
    assert.deepEqual(old.warnings, [], "not a warning: nothing for the owner to fix");
    const both = filesOf(folder("both"));
    await assert.rejects(t.platform.submit(t.claude, { files: both, builder: "submitted", request: "feeds runs" }), code("invalid_request", /has both app\.json and capability\.json/));
    const b = await t.platform.settle((await t.platform.submit(USER, { files: asNew, builder: "submitted", request: "feeds runs" })).buildId);
    assert.equal(b.status, "promoted", b.log.join("\n"));
  });
});
