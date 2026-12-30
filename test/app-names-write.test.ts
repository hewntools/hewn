// SPDX-License-Identifier: AGPL-3.0-or-later
// Hewn writes the app names (0.5.0, #997): a new app's skeleton is app.json, and an app on the names from before moves
// over by being used, when a change's workspace opens, a client packs it or it's shared (toAppNames). The move-over
// alone changes no access and shows the person nothing of its own.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { bundleFormatOf, unpackBundle } from "@hewntools/core/bundle.ts";
import { codeFiles } from "@hewntools/core/code.ts";
import { isWorkspaceOnly, versionFiles } from "@hewntools/core/files.ts";
import { toAppNames, toOldNames } from "@hewntools/core/manifest-names.ts";
import { candidateFiles } from "@hewntools/core/platform/submissions.ts";
import { localWorkbench } from "@hewntools/cli/workbench.ts";
import { answerProof, editJson, editText, FIXTURES, installFrom, installSeed, onOldNames, setup } from "./helpers.ts";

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
    // And the other way: a change handed over on the old names, to an app already on the new, is compared in one shape too.
    const oldAgain = { "capability.json": bytes('{\n  "kind": "capability",\n  "requires": { "capabilities": [] }\n}\n'), "src/index.ts": bytes("c\n") };
    const moved = toAppNames({ ...oldAgain, "src/index.ts": bytes("b\n") })!;
    assert.deepEqual(codeFiles(oldAgain, moved).filter((f) => f.status !== "same").map((f) => [f.path, f.status]), [["src/index.ts", "changed"]]);
    assert.deepEqual(toOldNames(moved), { ...oldAgain, "src/index.ts": bytes("b\n") }, "toOldNames undoes toAppNames");
    assert.equal(toOldNames(oldAgain), null, "on the old names already");
  });
});

describe("a retry carries on from the failed build's workspace on the app names", () => {
  test("moved over, without the files Hewn writes afresh (no rule under its old file, none since changed); one with both manifests carried as it is", async () => {
    const root = mkdtempSync(join(tmpdir(), "hewn-carry-names-"));
    const wb = localWorkbench({ root, builders: {} });
    const text = (b: string, p: string) => (existsSync(join(root, b, p)) ? readFileSync(join(root, b, p), "utf8") : undefined);
    try {
      const old = { "capability.json": bytes('{ "id": "x", "requires": { "capabilities": [] } }\n'), "src/half.ts": bytes("half"), "OTHER_TOOLS.md": bytes("old looks"), "owner-instructions/every-tool.md": bytes("- a rule since changed"), "owner-instructions/this-tool.md": bytes("- another") };
      await wb.open("b-old", old);
      assert.equal(await wb.carryOver("b-old", "b-new", { "OTHER_APPS.md": bytes("looks"), "owner-instructions/every-app.md": bytes("- the rule now") }), true);
      assert.equal(text("b-new", "capability.json"), undefined);
      assert.equal(text("b-new", "app.json"), '{ "id": "x", "requires": { "apps": [] } }\n');
      assert.equal(text("b-new", "src/half.ts"), "half", "the work is kept");
      for (const gone of ["OTHER_TOOLS.md", "owner-instructions/every-tool.md", "owner-instructions/this-tool.md"]) assert.equal(text("b-new", gone), undefined, gone);
      assert.equal(text("b-new", "owner-instructions/every-app.md"), "- the rule now");
      // "It has two manifests": Retry carries the work as it is, for its builder to keep one, rather than start over.
      await wb.open("b-both", { ...old, "app.json": bytes("{}") });
      assert.equal(await wb.carryOver("b-both", "b-both-2", {}), true);
      assert.deepEqual([text("b-both-2", "app.json"), typeof text("b-both-2", "capability.json"), text("b-both-2", "src/half.ts")], ["{}", "string", "half"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("workspace files under their new names (OTHER_APPS.md, owner-instructions/every-app.md and this-app.md)", () => {
  test("none of them, nor its name before 0.5.0, is ever part of a version", () => {
    const names = ["OTHER_APPS.md", "OTHER_TOOLS.md", "owner-instructions/every-app.md", "owner-instructions/this-app.md", "owner-instructions/every-tool.md", "owner-instructions/this-tool.md"];
    for (const n of names) assert.ok(isWorkspaceOnly(n), n);
    assert.deepEqual(Object.keys(versionFiles(Object.fromEntries([...names, "app.json"].map((n) => [n, bytes("x")])))), ["app.json"]);
  });

  test("a submission that carries the looks file is told about it by the name it sent", () => {
    const refusal = (...sent: string[]) => {
      try {
        candidateFiles(Object.fromEntries(["app.json", ...sent].map((n) => [n, bytes("x")])));
      } catch (e) {
        return (e as Error).message;
      }
      assert.fail("refused");
    };
    assert.match(refusal("OTHER_TOOLS.md"), /OTHER_TOOLS\.md: Hewn writes these for builders and never keeps them in a tool \(BUILDER\.md, BRIEF\.md, CONTRACTS\.md, OTHER_TOOLS\.md, PLATFORM_UI\.css/);
    assert.doesNotMatch(refusal("OTHER_TOOLS.md"), /OTHER_APPS/);
    assert.match(refusal("OTHER_APPS.md"), /\(BUILDER\.md, BRIEF\.md, CONTRACTS\.md, OTHER_APPS\.md, PLATFORM_UI\.css/);
    assert.match(refusal("BUILDER.md"), /CONTRACTS\.md, OTHER_APPS\.md, PLATFORM_UI\.css/, "neither sent: the name a builder finds now");
    assert.match(refusal("OTHER_APPS.md", "OTHER_TOOLS.md"), /CONTRACTS\.md, OTHER_APPS\.md, OTHER_TOOLS\.md, PLATFORM_UI\.css/);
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

  test("a new app's workspace has app.json, no capability.json, and BUILDER.md says which file the manifest is", async () => {
    let seen: string[] = [];
    let builder = "";
    t.queue((ws) => {
      seen = ["app.json", "capability.json"].filter((f) => existsSync(join(ws, f)));
      builder = readFileSync(join(ws, "BUILDER.md"), "utf8");
    });
    await t.platform.settle((await t.platform.create(USER, { name: "Plant log", purpose: "Log plants", requirements: "Log plants" })).buildId);
    assert.deepEqual(seen, ["app.json"]);
    assert.match(builder.replace(/\n(?:  )?/g, " "), /The manifest in this workspace is `app\.json`: change that one, and never write a `capability\.json` beside it/);
  });

  test("Ask builder to fix on a held new app an agent handed over on the old names: the fix opens on app.json alone", async () => {
    // A warning to fix, as full-auto.test.ts gives one.
    const v = (t.platform as any).d.validation;
    const steps = v.validateSteps.bind(v);
    v.validateSteps = (b: unknown, st: unknown, o: unknown, w: { check: string; message: string }[], ...rest: unknown[]) => (w.push({ check: "test", message: "a string that looks like a key" }), steps(b, st, o, w, ...rest));
    t.queue((ws) => void (rmSync(join(ws, "app.json")), cpSync(join(FIXTURES, "ui-counter"), ws, { recursive: true }), onOldNames(ws)));
    const held = await t.platform.settle((await t.platform.create(t.claude, { name: "UI Counter", purpose: "Count taps.", requirements: "A counter." })).buildId);
    assert.equal(held.status, "review", held.log.join("\n"));
    let seen: { manifests: string[]; carriesOn?: string } | undefined;
    t.queue((ws, job) => void (seen = { manifests: ["app.json", "capability.json"].filter((f) => existsSync(join(ws, f))), carriesOn: job.carriesOn }));
    await t.platform.settle((await t.platform.create(USER, { name: "UI Counter", purpose: "Count taps.", requirements: "Fix the warnings", held: held.buildId })).buildId);
    assert.deepEqual(seen, { manifests: ["app.json"], carriesOn: "held" });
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
    const { files, sidecar } = unpackBundle(bundle);
    assert.ok(files["app.json"] && !files["capability.json"], Object.keys(files).join(", "));
    // Format 2: a Hewn before 0.5.0 reads the format first (0.4.17's bundle.ts:352) and says it was shared from a newer Hewn.
    assert.equal(sidecar.format, 2);
    assert.equal(bundleFormatOf({ "capability.json": bytes("{}") }), 1);
    assert.ok((await t.platform.loadVersion("ui-counter", 1)).files["capability.json"]);
  });
});


test("hewn install <dir> of a folder on the old names says so once, in its own words, under the line it was installed", async () => {
  const CLI = fileURLToPath(new URL("../packages/cli/src/cli.ts", import.meta.url));
  const home = mkdtempSync(join(tmpdir(), "hewn-cli-names-"));
  const folder = mkdtempSync(join(tmpdir(), "hewn-names-"));
  cpSync(join(FIXTURES, "run-feeder"), folder, { recursive: true });
  onOldNames(folder);
  const line = "it uses names from before Hewn 0.5.0, which are removed in 0.6.0: capability.json is now app.json and requires.capabilities is now requires.apps";
  const server = createServer((req, res) => {
    if (answerProof(req, res)) return;
    if (req.url === "/health") return void res.end("ok");
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "promoted", capabilityId: "run-feeder", resultVersion: 1, log: ["attempt 1: validating candidate", `attempt 1: old names: ${line}`, "attempt 1: promoted to v1"] }));
    });
  }).listen(0, "127.0.0.1");
  try {
    await new Promise((r) => server.once("listening", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    writeFileSync(join(home, "supervisor.json"), JSON.stringify({ url, adminToken: "t", control: { url, token: "t" }, pid: 1 }));
    const out = await new Promise<string>((resolve) => execFile(process.execPath, ["--disable-warning=ExperimentalWarning", CLI, "install", folder], { env: { ...process.env, HEWN_HOME: home } }, (_e, stdout, stderr) => resolve(stdout + stderr)));
    assert.equal(out, "✔ run-feeder v1\n  This folder uses names from before Hewn 0.5.0, which are removed in 0.6.0: capability.json is now app.json and requires.capabilities is now requires.apps\n");
  } finally {
    server.close();
    rmSync(home, { recursive: true, force: true });
    rmSync(folder, { recursive: true, force: true });
  }
});
