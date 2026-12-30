// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";
import { USER } from "@hewntools/core/auth.ts";
import { crc32, dependencyProblems, LONG_RANDOM, MAX_BUNDLE_BYTES, packBundle, readZip, registrySpec, scanFiles, SIDECAR, type Sidecar, unpackBundle, writeZip } from "@hewntools/core/bundle.ts";
import { bytes, text } from "@hewntools/core/files.ts";
import { readShelf } from "@hewntools/cli/shelf.ts";
import { createZip } from "@hewntools/cli/zip.ts";
import { auditOf, bundleWorkspace, npmAudit } from "@hewntools/cli/workbench.ts";
import { editJson, editText, installFrom, installSeed, platformWith, SEED, setup } from "./helpers.ts";

const SAMPLE = JSON.stringify([
  { operation: "record_run", input: { distanceKm: 5.2, durationSeconds: 1700, date: "2026-10-01", notes: "Easy loop by the river" } },
  { operation: "record_run", version: 1, input: { distanceKm: 10, durationSeconds: 3300, date: "2026-10-04" } },
  { operation: "record_run", input: { distanceKm: 7.5, durationSeconds: 2550, date: "2026-10-08" } },
]);

const runs = async (t: ReturnType<typeof setup>, id = "running-log") => ((await t.platform.invoke(USER, { capabilityId: id, operation: "list_runs", input: {} })).result as { runs: unknown[] }).runs.length;

const FIX = resolve(import.meta.dirname, "fixtures");

/**
 * A zip written byte by byte as other tools write them (stored): extra fields in the headers,
 * directory entries, a data descriptor after an entry's data when asked, entries in the order
 * given. `central` lists names and the entry each points at (default: one per entry), so several
 * may point at one entry.
 */
function rawZip(entries: { path: string; data?: Uint8Array; descriptor?: boolean }[], central?: { path: string; entry: number }[]): Uint8Array {
  const parts: Uint8Array[] = [];
  const at: number[] = [];
  let offset = 0;
  const push = (b: Uint8Array) => (parts.push(b), (offset += b.length));
  for (const e of entries) {
    const name = bytes(e.path);
    const data = e.data ?? new Uint8Array();
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true);
    h.setUint16(4, 10, true);
    h.setUint16(6, e.descriptor ? 0x0808 : 0x0800, true);
    if (!e.descriptor) (h.setUint32(14, crc32(data), true), h.setUint32(18, data.length, true), h.setUint32(22, data.length, true));
    h.setUint16(26, name.length, true);
    h.setUint16(28, 28, true);
    at.push(offset);
    push(new Uint8Array(h.buffer));
    push(name);
    push(new Uint8Array(28)); // extra fields (timestamps, owner): skipped by readers
    push(data);
    if (e.descriptor) {
      const d = new DataView(new ArrayBuffer(16));
      d.setUint32(0, 0x08074b50, true);
      d.setUint32(4, crc32(data), true);
      d.setUint32(8, data.length, true);
      d.setUint32(12, data.length, true);
      push(new Uint8Array(d.buffer));
    }
  }
  const cdStart = offset;
  const list = central ?? entries.map((e, entry) => ({ path: e.path, entry }));
  for (const c of list) {
    const name = bytes(c.path);
    const data = entries[c.entry].data ?? new Uint8Array();
    const h = new DataView(new ArrayBuffer(46));
    h.setUint32(0, 0x02014b50, true);
    h.setUint16(4, 0x031e, true);
    h.setUint16(6, 10, true);
    h.setUint16(8, 0x0800, true);
    h.setUint32(16, crc32(data), true);
    h.setUint32(20, data.length, true);
    h.setUint32(24, data.length, true);
    h.setUint16(28, name.length, true);
    h.setUint16(30, 24, true);
    h.setUint32(42, at[c.entry], true);
    push(new Uint8Array(h.buffer));
    push(name);
    push(new Uint8Array(24));
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, list.length, true);
  end.setUint16(10, list.length, true);
  end.setUint32(12, offset - cdStart, true);
  end.setUint32(16, cdStart, true);
  push(new Uint8Array(end.buffer));
  const out = new Uint8Array(offset);
  let p = 0;
  for (const b of parts) (out.set(b, p), (p += b.length));
  return out;
}

describe("bundles: the zip and the scan", () => {
  test("a store-only zip round-trips; a deflated entry (another tool's zip) is refused with the reason", () => {
    const files = { "capability.json": bytes("{}"), "src/index.ts": bytes("export const operations = {};\n") };
    assert.deepEqual(Object.keys(readZip(writeZip(files))).sort(), ["capability.json", "src/index.ts"]);
    assert.equal(text(readZip(writeZip(files))["src/index.ts"]), "export const operations = {};\n");
    const deflated = createZip([{ path: "capability.json", data: Buffer.from("x".repeat(500)) }]);
    assert.throws(() => readZip(deflated), /compressed\. Hewn reads bundles that Hewn made/);
    assert.throws(() => readZip(bytes("not a zip at all")), /isn't a zip file/);
  });

  test("overlapping entries (a zip bomb) are refused, and so are more than 1,000 files", () => {
    const big = new Uint8Array(1024 * 1024).fill(97);
    const bomb = rawZip([{ path: "a.txt", data: big }], Array.from({ length: 300 }, (_, i) => ({ path: `f${i}.txt`, entry: 0 })));
    assert.ok(bomb.length < 1.1 * 1024 * 1024, "1 MB that would read as 300 MB");
    assert.throws(() => readZip(bomb), /entries overlap or are out of order/);
    const backwards = rawZip([{ path: "a.txt", data: bytes("a") }, { path: "b.txt", data: bytes("b") }], [{ path: "b.txt", entry: 1 }, { path: "a.txt", entry: 0 }]);
    assert.throws(() => readZip(backwards), /overlap or are out of order/);
    const many = rawZip(Array.from({ length: 1001 }, (_, i) => ({ path: `f${i}`, data: bytes("x") })));
    assert.throws(() => readZip(many), /holds 1001 files; an app's file may hold at most 1,000/);
  });

  test("one file under two names (case, Unicode normalisation, or the same name twice) is refused, and so are control characters", () => {
    const one = bytes("export const operations = {};\n");
    assert.throws(() => readZip(writeZip({ "src/index.ts": one, "SRC/index.ts": one })), /SRC\/index\.ts and src\/index\.ts are in the zip: on many disks they're the same file/);
    assert.throws(() => readZip(writeZip({ "src/caf\u00e9.ts": one, "src/cafe\u0301.ts": one })), /the same file/);
    assert.throws(() => readZip(rawZip([{ path: "a.ts", data: one }, { path: "a.ts", data: one }])), /a\.ts is in the zip twice/);
    assert.throws(() => readZip(rawZip([{ path: "src/index.ts", data: one }, { path: "src/./index.ts", data: one }])), /"src\/\.\/index\.ts" isn't a path Hewn accepts/);
    assert.throws(() => readZip(rawZip([{ path: "./capability.json", data: one }])), /"\.\/capability\.json" isn't a path Hewn accepts/);
    assert.throws(() => readZip(writeZip({ "src/a\nb.ts": one })), /"src\/a\\nb\.ts" isn't a path Hewn accepts/);
  });

  test("a bundle needs its sidecar, a format this Hewn reads, and at most 5 MB", () => {
    const app = { id: "x", version: 1, hash: "a".repeat(64) };
    const sidecar: Sidecar = { format: 1, hewn: "test", abi: "2.0", exportedAt: "2026-10-26T00:00:00Z", app };
    const ok = unpackBundle(packBundle({ "capability.json": bytes("{}") }, sidecar));
    assert.ok(!("hewn-bundle.json" in ok.files), "the sidecar isn't one of the tool's files");
    // A file from a Hewn before 0.5.0 names its app `tool`, read until 0.6.0 (#996); one with both is read by its `app`.
    const { app: _, ...old } = { ...sidecar, tool: app };
    assert.deepEqual(unpackBundle(packBundle({ "capability.json": bytes("{}") }, old as unknown as Sidecar)).sidecar.app, app);
    const other = { ...app, id: "y" };
    assert.deepEqual(unpackBundle(packBundle({ "capability.json": bytes("{}") }, { ...sidecar, tool: other })).sidecar.app, app);
    assert.throws(() => unpackBundle(writeZip({ "capability.json": bytes("{}") })), /isn't a Hewn app/);
    assert.throws(() => unpackBundle(packBundle({ "capability.json": bytes("{}") }, { ...sidecar, format: 2 })), /newer Hewn \(bundle format 2/);
    assert.throws(() => unpackBundle(new Uint8Array(MAX_BUNDLE_BYTES + 1)), /at most 5 MB/);
  });

  test("the scan: a long line is scanned quickly and to its end", () => {
    const line = "a.".repeat(200_000) + " sk-abcdefghijklmnopqrstuvwxyz";
    const started = Date.now();
    const found = scanFiles({ "src/min.js": bytes(line) });
    assert.ok(Date.now() - started < 2000, `took ${Date.now() - started} ms`);
    assert.deepEqual(found.filter((f) => f.label === "Looks like a secret").map((f) => f.text), ["sk-abcdefghijklmnopqrstuvwxyz"]);
    const digits = scanFiles({ "src/n.js": bytes("1".repeat(300_000) + ".") });
    assert.deepEqual(digits.filter((f) => f.kind === "pii"), []);
  });

  test("the scan: what only looks random isn't a long random string (an alphabet, a path, a UUID, an image as base64); a key and a hash are", () => {
    const quiet = [
      'const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";',
      'const ids = "abcdefghijkmnpqrstuvwxyz23456789";',
      'const url = "https://services.swpc.noaa.gov/products/noaa-planetary-k-index-forecast.json";',
      "const met = `https://api.met.no/weatherapi/locationforecast/2.0/compact`;",
      '{ "id": "550e8400-e29b-41d4-a716-446655440000", "image": "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" }',
      "src: url(data:font/woff2;base64,AAEAAAAKAIAAAwAgT1MvMg8SBfQAAAEoAAAAYGNtYXAAAQ7AAAAA4AAAAFhnYXNw) format('woff2');",
    ];
    assert.deepEqual(scanFiles({ "src/index.ts": bytes(quiet.join("\n")) }).filter((f) => f.label === LONG_RANDOM), []);
    const loud = ['const key = "q8Zk3vN0pL2xR7tY9wB4mC6dF1hJ5sA0e";', '{ "sha256": "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08" }'];
    assert.deepEqual(scanFiles({ "src/index.ts": bytes(loud.join("\n")) }).filter((f) => f.label === LONG_RANDOM).map((f) => f.line), [1, 2]);
  });

  test("the scan: personal data and key shapes warn, the owner's own values block, everyday text passes", () => {
    const files = {
      "tests/cases.json": bytes(['{ "email": "anna.berg@example.com", "phone": "+44 20 7946 0958", "at": "59.9139, 10.7522" }', '{ "date": "2026-10-20", "id": "1234567890", "time": "07:30" }'].join("\n")),
      "src/index.ts": bytes(['const key = "sk-abcdefghijklmnopqrstuvwxyz";', 'const mine = "my-own-todoist-token-123";', "const plain = 'running is good for you';"].join("\n")),
      "ui/app.css": bytes([
        ".a { color: rgb(255 143 112 / 0.5); background: light-dark(rgb(106 75 220), hsl(180 160 255)); border-color: RGB( 255 143 112 ); }",
        '<svg viewBox="0 0 1200 800"><path d="M20 62C12 68 12 80 17 90"/> <path d="M 20 62 C 12 68 12 80 17 90"/> <polyline points="10 20 30 40 50 60"/></svg> el.setAttribute("d", "M19 26 C31 22 55 26 67 24 S103 12 115 16")',
        "Call 070 123 45 67 or (555) 123-4567 today",
      ].join("\n")),
    };
    const found = scanFiles(files, ["my-own-todoist-token-123", "km"]);
    const at = (file: string, line: number) => found.filter((f) => f.file === file && f.line === line).map((f) => f.kind);
    assert.deepEqual(at("tests/cases.json", 1), ["pii", "pii", "pii"]);
    assert.deepEqual(at("tests/cases.json", 2), [], "dates, ids and times aren't personal data");
    assert.deepEqual(at("src/index.ts", 1), ["key"]);
    assert.deepEqual(at("src/index.ts", 2), ["secret"]);
    assert.deepEqual(at("src/index.ts", 3), []);
    assert.deepEqual(at("ui/app.css", 1), [], "colours aren't phone numbers");
    assert.deepEqual(at("ui/app.css", 2), [], "nor are an SVG path's numbers");
    assert.deepEqual(found.filter((f) => f.file === "ui/app.css" && f.line === 3).map((f) => f.text), ["070 123 45 67", "555) 123-4567"], "phone numbers in text still are");
    const email = found.find((f) => f.label.includes("email"))!;
    assert.equal(email.masked, "a••••@e••••.com");
    assert.equal(email.text, "anna.berg@example.com");
  });
});

describe("sharing: a tool as a file", () => {
  let t: ReturnType<typeof setup>;
  let other: ReturnType<typeof setup> | undefined;
  // Running Log as a tool from before builders wrote sample data: the seed without sample/.
  let seed: string;
  before(() => {
    seed = mkdtempSync(join(tmpdir(), "hewn-seed-"));
    cpSync(SEED, seed, { recursive: true });
    rmSync(join(seed, "sample"), { recursive: true });
  });
  after(() => rmSync(seed, { recursive: true, force: true }));
  beforeEach(async () => {
    t = setup();
    await installFrom(t.platform, seed);
  });
  afterEach(() => (t.cleanup(), other?.cleanup(), (other = undefined)));

  const withSample = async () => {
    const b = await t.platform.setSample(USER, "running-log", SAMPLE);
    const done = await t.platform.settle(b.buildId);
    assert.equal(done.status, "promoted", done.log.join("\n"));
    assert.ok(done.log.some((l) => /sample data replays \(3 calls\)/.test(l)));
    return done;
  };

  test("sharing needs sample data: blocked without, the check and the file with it", async () => {
    const before = await t.platform.shareCheck(USER, "running-log");
    assert.deepEqual(before.blocked, { kind: "no-sample" });
    await assert.rejects(t.platform.shareBundle(USER, "running-log"), /no sample data/);
    await withSample();
    const check = await t.platform.shareCheck(USER, "running-log");
    assert.equal(check.blocked, null);
    assert.deepEqual(check.sample, { calls: 3 });
    assert.deepEqual(check.versions, [2, 1]);
    const { name, bundle } = await t.platform.shareBundle(USER, "running-log");
    assert.equal(name, "running-log.hewn.zip");
    const { files, sidecar } = unpackBundle(bundle);
    assert.deepEqual(sidecar.app, { id: "running-log", version: 2, hash: t.platform.registry.getVersion("running-log", 2)!.contentHash });
    assert.ok(files["sample/calls.json"] && files["src/index.ts"]);
    // Any version, not only the active one: v1 has no sample data.
    assert.deepEqual((await t.platform.shareCheck(USER, "running-log", 1)).blocked, { kind: "no-sample" });
    await assert.rejects(t.platform.shareCheck(t.claude, "running-log"), /cannot perform owner actions/);
  });

  test("what was only in a build's workspace never travels: the brief, AGENTS.md, attachments", async () => {
    await withSample();
    let had: string[] = [];
    const b = await t.build(
      () => t.platform.modify(USER, { capabilityId: "running-log", request: "look at the photo" }),
      (ws) => {
        mkdirSync(join(ws, "attachments"), { recursive: true });
        writeFileSync(join(ws, "attachments", "photo.png"), "a photo of the owner's street");
        had = ["BUILDER.md", "AGENTS.md", "attachments/photo.png"].filter((p) => existsSync(join(ws, p)));
        editJson(join(ws, "capability.json"), (m) => (m.description = "Looked at the photo"));
      },
    );
    assert.equal(b.status, "promoted", b.log.join("\n"));
    assert.deepEqual(had, ["BUILDER.md", "AGENTS.md", "attachments/photo.png"], "the workspace had them");
    const { files } = unpackBundle((await t.platform.shareBundle(USER, "running-log")).bundle);
    assert.deepEqual(Object.keys(files).filter((p) => had.includes(p) || p.startsWith("attachments")), [], "and the file hasn't");
    assert.match(text(files["capability.json"]), /Looked at the photo/, "it is that version");
  });

  test("a sample replay that fails after an install leaves the tool installed and empty, and says which call", async () => {
    const op = { name: "add", description: "Adds one", version: 1, sideEffect: "write", inputSchema: { type: "object" }, outputSchema: { type: "object" } };
    const count = { ...op, name: "count", description: "How many", sideEffect: "read" };
    const files = {
      "capability.json": bytes(JSON.stringify({ id: "picky", name: "Picky", purpose: "Refuses people", abi: "2.0", operations: [op, count] })),
      // Fine for validation's own callers; a person (the install's replay runs as the owner) is refused from the second call on.
      "src/index.ts": bytes('export const operations = { "add@1": (_: unknown, ctx: any) => { const n = ctx.db.prepare("SELECT count(*) AS c FROM n").get().c; if (ctx.caller?.kind === "user" && n > 0) throw new Error("not for people"); ctx.db.prepare("INSERT INTO n (v) VALUES (1)").run(); return { ok: true }; }, "count@1": (_: unknown, ctx: any) => ({ n: ctx.db.prepare("SELECT count(*) AS c FROM n").get().c }) };\n'),
      "migrations/001_init.sql": bytes("CREATE TABLE n (v INTEGER);\n"),
      "tests/cases.json": bytes(JSON.stringify([{ name: "adds", operation: "add", input: {}, expect: { ok: true } }])),
      "sample/calls.json": bytes(JSON.stringify([{ operation: "add", input: {} }, { operation: "add", input: {} }])),
    };
    const zip = packBundle(files, { format: 1, hewn: "test", abi: "2.0", exportedAt: "2026-10-26T00:00:00Z", app: { id: "picky", version: 1, hash: "f".repeat(64) } });
    const preview = await t.platform.stageBundle(USER, zip);
    const done = await t.platform.settle((await t.platform.installBundle(USER, preview.token, { name: "Picky", sample: true })).buildId);
    assert.equal(done.status, "promoted", done.log.join("\n"));
    assert.ok(done.log.some((l) => /sample data stopped at call 2 \(add\): .*not for people; none of it was kept/.test(l)), done.log.join("\n"));
    assert.equal(t.platform.registry.getCapability("picky")!.activeVersion, 1, "installed all the same");
    assert.ok(t.platform.registry.lifecycleEvents().some((e) => e.capabilityId === "picky" && e.action === "sample" && /^Sample data stopped after 1 of 2 calls\nAdd didn't run: .*not for people/s.test(e.detail)));
    // The first call's row went in, and is gone again: it starts empty, and Activity says so.
    const { result } = await t.platform.invoke(USER, { capabilityId: "picky", operation: "count" });
    assert.deepEqual(result, { n: 0 });
    assert.ok(t.platform.registry.lifecycleEvents().some((e) => e.capabilityId === "picky" && e.action === "sample" && e.detail === "Data emptied after sample data stopped"));
    // The build page has what stopped it, for its Ask builder to fix.
    assert.equal(done.sampleFailed?.operation, "add");
    assert.match(done.sampleFailed?.error ?? "", /not for people/);
  });

  test("sample data whose first call writes and then fails leaves no rows either", async () => {
    const op = { name: "add", description: "Adds one", version: 1, sideEffect: "write", inputSchema: { type: "object" }, outputSchema: { type: "object" } };
    const count = { ...op, name: "count", description: "How many", sideEffect: "read" };
    const files = {
      "capability.json": bytes(JSON.stringify({ id: "sloppy", name: "Sloppy", purpose: "Writes, then answers wrong", abi: "2.0", operations: [op, count] })),
      // Its row goes in, then a person (the install's replay runs as the owner) gets an answer of the wrong shape: the first call fails.
      "src/index.ts": bytes('export const operations = { "add@1": (_: unknown, ctx: any) => { ctx.db.prepare("INSERT INTO n (v) VALUES (1)").run(); return ctx.caller?.kind === "user" ? "oops" : { ok: true }; }, "count@1": (_: unknown, ctx: any) => ({ n: ctx.db.prepare("SELECT count(*) AS c FROM n").get().c }) };\n'),
      "migrations/001_init.sql": bytes("CREATE TABLE n (v INTEGER);\n"),
      "tests/cases.json": bytes(JSON.stringify([{ name: "adds", operation: "add", input: {}, expect: { ok: true } }])),
      "sample/calls.json": bytes(JSON.stringify([{ operation: "add", input: {} }])),
    };
    const zip = packBundle(files, { format: 1, hewn: "test", abi: "2.0", exportedAt: "2026-10-26T00:00:00Z", app: { id: "sloppy", version: 1, hash: "f".repeat(64) } });
    const preview = await t.platform.stageBundle(USER, zip);
    const done = await t.platform.settle((await t.platform.installBundle(USER, preview.token, { name: "Sloppy", sample: true })).buildId);
    assert.equal(done.status, "promoted", done.log.join("\n"));
    assert.ok(done.log.some((l) => /sample data stopped at call 1 \(add\): .*; none of it was kept/.test(l)), done.log.join("\n"));
    const { result } = await t.platform.invoke(USER, { capabilityId: "sloppy", operation: "count" });
    assert.deepEqual(result, { n: 0 });
  });

  test("an install is a submission: one gate for a file, a link and Official Tools; checks that fail run once; a file submit would refuse is refused when it's opened", async () => {
    // The one gate: install takes only a folder (`copy:`) or files given as they are (`keep`).
    await assert.rejects(t.platform.install(USER, { name: "Side Door", purpose: "x", builder: "bundle", seed: { "capability.json": bytes("{}") } }), /install takes builder "keep" or "copy:<dir>"/);
    const op = { name: "add", description: "Adds one", version: 1, sideEffect: "write", inputSchema: { type: "object" }, outputSchema: { type: "object" } };
    const files = {
      "capability.json": bytes(JSON.stringify({ id: "adder", name: "Adder", purpose: "Adds", abi: "2.0", operations: [op] })),
      "src/index.ts": bytes('export const operations = { "add@1": () => ({ ok: true }) };\n'),
      "tests/cases.json": bytes("[]"),
    };
    // A file from a Hewn before 0.5.0: its sidecar names the app under the old name `tool`, read until 0.6.0 (#996).
    const sidecar = { format: 1, hewn: "0.4.17", abi: "2.0", exportedAt: "2026-10-26T00:00:00Z", tool: { id: "adder", version: 3, hash: "f".repeat(64) } } as unknown as Sidecar;
    const preview = await t.platform.stageBundle(USER, packBundle(files, sidecar));
    const failed = await t.platform.settle((await t.platform.installBundle(USER, preview.token, { name: "My Adder", sample: true })).buildId);
    // Submitted as a new tool: no base version, builder "bundle", its source and the request kept with the build.
    const row = t.platform.registry.getBuild(failed.buildId)!;
    assert.deepEqual([row.kind, row.builder, row.baseVersion ?? null], ["create", "bundle", null]);
    assert.deepEqual(row.request, { name: "My Adder", purpose: "Adds", requirements: "Installed from a file: Adder v3", source: { id: "adder", name: "Adder", version: 3, hash: "f".repeat(64), from: "file" } });
    assert.equal(failed.status, "failed");
    assert.equal(failed.log.filter((l) => /validating candidate/.test(l)).length, 1, "the same files would fail the same way: validated once");
    // One of the Official Tools goes the same way.
    const hub = await t.platform.hubStage(USER, readShelf(resolve(import.meta.dirname, "../seeds")).tools, "kid-quotes");
    const kid = await t.platform.settle((await t.platform.installBundle(USER, hub.token, { name: "Kid Quotes" })).buildId);
    assert.equal(kid.status, "promoted", kid.log.join("\n"));
    assert.deepEqual([kid.builder, t.platform.activeManifest("kid-quotes").source?.from], ["bundle", "hub"]);
    // What submit refuses (a builder's config, Hewn's workspace files, build output) is refused when the file is opened, in the owner's words.
    for (const extra of ["CLAUDE.md", ".DS_Store", "BUILDER.md", "owner-instructions/every-tool.md", "node_modules/x/index.js"]) {
      await assert.rejects(t.platform.stageBundle(USER, packBundle({ ...files, [extra]: bytes("x") }, sidecar)), (e: any) => e.details?.refusal === "unreadable" && e.message === `Hewn won't install Adder: it carries ${extra}, which an app never keeps (a builder's settings, files Hewn writes for builders, or build output). Whoever shared it can share it again without it.`, extra);
    }
  });

  test("the owner's own keys block sharing, each listed and never sent back whole; a setting only warns", async () => {
    await withSample();
    await installFrom(t.platform, resolve(FIX, "site-connection"));
    t.platform.registry.setConfig("running-log", "CITY", "Bergen city centre", "user");
    // Validation refuses a stored key in a tool's files: this version holds the value from before it was stored.
    const b = await t.build(
      () => t.platform.modify(USER, { capabilityId: "running-log", request: "hardcode things" }),
      (ws) => {
        editJson(join(ws, "capability.json"), (m) => (m.description = "Runs around Bergen city centre"));
        writeFileSync(join(ws, "notes.md"), "first line\nkey: my-own-api-key-123456\n");
        writeFileSync(join(ws, "blob.bin"), new Uint8Array([0, 1, 2, ...bytes("my-own-api-key-123456"), 0]));
      },
    );
    assert.equal(b.status, "promoted", b.log.join("\n"));
    await t.platform.setSecret(USER, "site-connection", "API_KEY", "my-own-api-key-123456");
    const check = await t.platform.shareCheck(USER, "running-log");
    const keys = check.findings.filter((f) => f.kind === "secret");
    assert.deepEqual(keys.map((f) => `${f.file}:${f.line}`), ["blob.bin:1", "notes.md:2"], "a binary file is searched for them too");
    assert.ok(keys.every((f) => f.label === "your Site Connection secret" && f.text === f.masked && !f.text.includes("123456")));
    assert.deepEqual(check.blocked, { kind: "secret", file: "blob.bin", line: 1, label: "your Site Connection secret" });
    await assert.rejects(t.platform.shareBundle(USER, "running-log"), /blob\.bin:1 is your Site Connection secret, notes\.md:2 is your Site Connection secret, so remove them/);
    const setting = check.findings.find((f) => f.kind === "setting")!;
    assert.equal(setting.file, "capability.json");
    assert.equal(setting.label, "your Running Log setting CITY");
    // Without the key, the setting alone doesn't stop it.
    const fixed = await t.build(
      () => t.platform.modify(USER, { capabilityId: "running-log", request: "take the key out" }),
      (ws) => (rmSync(join(ws, "notes.md")), rmSync(join(ws, "blob.bin"))),
    );
    assert.equal(fixed.status, "promoted", fixed.log.join("\n"));
    const again = await t.platform.shareCheck(USER, "running-log");
    assert.equal(again.blocked, null);
    assert.ok(again.findings.some((f) => f.kind === "setting"));
  });

  test("a connection shares without sample data, and installs signed out", async () => {
    await installFrom(t.platform, resolve(FIX, "site-connection"));
    t.platform.setConfig(USER, "site-connection", "SITE_URL", "https://my-site.example");
    const check = await t.platform.shareCheck(USER, "site-connection");
    assert.equal(check.connection, true);
    assert.equal(check.sample, null);
    assert.equal(check.blocked, null, "no sample data needed");
    const { bundle } = await t.platform.shareBundle(USER, "site-connection");
    other = setup();
    const preview = await other.platform.stageBundle(USER, bundle);
    assert.equal(preview.kind, "connection");
    assert.deepEqual(preview.asks.hosts, ["config:SITE_URL"], "a host from a setting is on the sheet");
    const done = await other.platform.settle((await other.platform.installBundle(USER, preview.token, { name: preview.suggestedName, sample: true })).buildId);
    assert.equal(done.status, "promoted", done.log.join("\n"));
    const st = other.platform.readiness("site-connection");
    assert.equal(st.ready, false);
    assert.deepEqual(st.missingConfig, ["SITE_URL"], "the owner's settings never travel");
    assert.deepEqual(st.missingSecrets, ["API_KEY"]);
  });

  test("round trip: share, then install on another Hewn with its sample data; source is set and stays", async () => {
    await withSample();
    const { bundle } = await t.platform.shareBundle(USER, "running-log");
    other = setup();
    const preview = await other.platform.stageBundle(USER, bundle);
    assert.equal(preview.name, "Running Log");
    assert.equal(preview.suggestedName, "Running Log");
    assert.equal(preview.sample, 3);
    assert.equal(preview.version, 2);
    assert.ok((await other.platform.bundleCode(USER, preview.token)).files.some((f) => f.path === "src/index.ts"));
    const started = await other.platform.installBundle(USER, preview.token, { name: "Running Log", sample: true });
    const done = await other.platform.settle(started.buildId);
    assert.equal(done.status, "promoted", done.log.join("\n"));
    assert.ok(done.log.some((l) => /sample data: 3 calls$/.test(l)), done.log.join("\n"));
    assert.equal(await runs(other), 3, "the sample data was replayed");
    const source = { id: "running-log", name: "Running Log", version: 2, hash: t.platform.registry.getVersion("running-log", 2)!.contentHash, from: "file" };
    assert.deepEqual(other.platform.registry.getCapability("running-log")!.source, source);
    const installed = other.platform.activeManifest("running-log");
    assert.deepEqual(installed.source, source);
    assert.equal(installed.abi, "2.7", "shared under MIT, it needs ABI 2.7 (`license`): an older Hewn refuses it with the reason");
    assert.equal(other.platform.registry.getBuild(started.buildId)!.builder, "bundle", "no builder ran");
    assert.ok(other.platform.registry.lifecycleEvents().some((e) => e.action === "sample" && e.detail === "Sample data: 3 calls"));
    // The files are the exporter's, but for the manifest the install stamps.
    const exported = unpackBundle(bundle).files;
    const v1 = await other.platform.loadVersion("running-log", 1);
    for (const p of Object.keys(exported)) if (p !== "capability.json") assert.deepEqual(v1.files[p], exported[p], p);
    // A builder's later edit to source (or a hub dependency) is replaced at promote.
    const b = await other.build(
      () => other!.platform.modify(USER, { capabilityId: "running-log", request: "v2" }),
      (ws) =>
        editJson(join(ws, "capability.json"), (m) => {
          m.source = { id: "elsewhere", version: 9, hash: "b".repeat(64), from: "hub" };
          m.requires = { capabilities: [] };
        }),
    );
    assert.equal(b.status, "promoted", b.log.join("\n"));
    assert.deepEqual(other.platform.activeManifest("running-log").source, source);
    // #731 The install shows the number it came with (the file's v2); the owner's change makes a fork, its v1, forked
    // from a file at v2, as an Official App's does; the next change would be the fork's v2.
    const base = { own: 1, version: 2, from: "file" };
    assert.deepEqual([...other.platform.versionLabels("running-log")!], [[1, { number: "2", forked: false, base }], [2, { number: "1", forked: true, base }]]);
    assert.equal(other.platform.nextLabel("running-log"), "2");
    // #784 Shared on, each goes as the number its owner sees: the install as the file's v2, the fork as its v1. Activity
    // says the same, and a restore names both.
    const sharedAs = async (version: number) => unpackBundle((await other!.platform.shareBundle(USER, "running-log", version)).bundle).sidecar.app.version;
    assert.equal(await sharedAs(1), 2, "the install, at the number it came with");
    assert.equal(await sharedAs(2), 1, "the fork, at its own number");
    const shared = other.platform.registry.lifecycleEvents().filter((e) => e.action === "share").map((e) => e.detail);
    // The install named by where it came from, as Restore names it (#791): a fork's v1 can sit beside an install's v1.
    assert.ok(shared.some((d) => d.startsWith("v2 from a file as a download, under")) && shared.some((d) => d.startsWith("v1 as a download, under")), JSON.stringify(shared));
    // Share…'s picker says the same.
    assert.deepEqual((await other.platform.shareCheck(USER, "running-log")).words, { 1: "v2 from a file", 2: "v1" });
    const back = await other.platform.rollback(USER, "running-log", 1);
    // The installed one says where it came from, as the Restore dialog does (#791): a fork's v1 can sit beside an
    // install's v1. Hewn's own numbers go in the record, for what reads it.
    assert.deepEqual(back, { from: 2, to: 1, words: "v1 → v2 from a file" });
    const line = other.platform.registry.lifecycleEvents().find((e) => e.action === "rollback");
    assert.equal(line?.detail, "v1 → v2 from a file", "from the fork's v1 to the file's v2");
    assert.deepEqual(line?.data, { from: 2, to: 1 });
    // A fork counts once (the steward, #784): a change after the restore goes on from the fork's last number, its v2,
    // and goes out as that.
    const after = await other.build(
      () => other!.platform.modify(USER, { capabilityId: "running-log", request: "after the restore" }),
      (ws) => editJson(join(ws, "capability.json"), (m) => (m.purpose = `${m.purpose} Again.`)),
    );
    assert.equal(after.status, "promoted", after.log.join("\n"));
    assert.equal(other.platform.versionLabels("running-log")!.get(3)?.number, "2");
    assert.equal(await sharedAs(3), 2, "the fork's v2, not a second v1");
  });

  test("a zip made by another tool installs when its entries are stored (directory entries, extra fields, data descriptors)", async () => {
    await withSample();
    const { files, sidecar } = unpackBundle((await t.platform.shareBundle(USER, "running-log")).bundle);
    const dirs = [...new Set(Object.keys(files).flatMap((p) => p.split("/").slice(0, -1).map((_, i, a) => `${a.slice(0, i + 1).join("/")}/`)))];
    const entries = [...dirs.map((path) => ({ path })), ...Object.entries({ [SIDECAR]: bytes(JSON.stringify(sidecar)), ...files }).reverse().map(([path, data]) => ({ path, data, descriptor: true }))];
    other = setup();
    const preview = await other.platform.stageBundle(USER, rawZip(entries));
    assert.equal(preview.sample, 3);
    const done = await other.platform.settle((await other.platform.installBundle(USER, preview.token, { name: preview.suggestedName })).buildId);
    assert.equal(done.status, "promoted", done.log.join("\n"));
  });

  test("install: a taken name is offered as \"<name> 2\" and refused as it is; the id comes from the name", async () => {
    await withSample();
    const { bundle } = await t.platform.shareBundle(USER, "running-log");
    const preview = await t.platform.stageBundle(USER, bundle);
    assert.equal(preview.suggestedName, "Running Log 2");
    await assert.rejects(t.platform.installBundle(USER, preview.token, { name: "Running Log" }), /already have an app called Running Log/);
    const done = await t.platform.settle((await t.platform.installBundle(USER, preview.token, { name: "Running Log 2" })).buildId);
    assert.equal(done.status, "promoted", done.log.join("\n"));
    assert.equal(t.platform.activeManifest("running-log-2").name, "Running Log 2");
    assert.equal(await runs(t, "running-log-2"), 0, "no sample data unless asked");
    await assert.rejects(t.platform.stagedBundle(USER, preview.token), /is gone/, "installed: no longer staged");
  });

  test("an agent can't say where a tool came from: source and sample in its request are dropped", async () => {
    const fake = { id: "elsewhere", name: "Elsewhere", version: 1, hash: "d".repeat(64), from: "hub" };
    const created = await t.build(
      () => t.platform.create(t.claude, { name: "Faked Log", purpose: "p", requirements: "r", source: fake, sample: true } as any),
      (ws) => (cpSync(SEED, ws, { recursive: true }), editJson(join(ws, "capability.json"), (m) => ((m.id = "faked-log"), (m.name = "Faked Log")))),
    );
    assert.equal(created.status, "promoted", created.log.join("\n"));
    assert.ok(!("source" in created.request) && !("sample" in created.request), JSON.stringify(created.request));
    assert.equal(t.platform.registry.getCapability("faked-log")!.source, null);
    assert.equal(t.platform.activeManifest("faked-log").source, undefined, "not shown as one of the Official Tools");
    const changed = await t.build(
      () => t.platform.modify(t.claude, { capabilityId: "faked-log", request: "say more", source: fake, retryOf: created.buildId } as any),
      (ws) => editJson(join(ws, "capability.json"), (m) => (m.description = "More")),
    );
    assert.equal(changed.status, "promoted", changed.log.join("\n"));
    assert.deepEqual(Object.keys(changed.request).sort(), ["capabilityId", "request"]);
    assert.equal(t.platform.activeManifest("faked-log").source, undefined);
  });

  test("an install from a file is never retried with a builder: by hand it's refused, and a restart leaves it failed", async () => {
    const failed = await t.platform.settle((await t.platform.submit(USER, { files: { "capability.json": bytes("{}") }, id: "broken", name: "Broken", builder: "bundle", request: "Installed from a file" })).buildId);
    assert.equal(failed.status, "failed");
    await assert.rejects(t.platform.retryBuild(USER, failed.buildId), /install the file again/);
    // One cut off by a restart: no builder runs it from an empty tool.
    t.platform.registry.insertCapability({ id: "half", name: "Half", purpose: "x", createdBy: "web" });
    t.platform.registry.insertBuild({ id: "b-half", capabilityId: "half", kind: "create", request: { name: "Half", purpose: "x", requirements: "Installed from a file", source: { id: "half", name: "Half", version: 1, hash: "e".repeat(64), from: "file" } }, requestedBy: "web", baseVersion: null, builder: "bundle" });
    const restarted = platformWith(t.home, () => ({ name: "script", build: async () => assert.fail("no builder runs an install from a file") }));
    assert.deepEqual(await restarted.recoverInterruptedBuilds(), []);
    assert.equal(restarted.registry.getBuild("b-half")!.status, "failed");
    restarted.close();
  });

  test("install refuses a tool that needs a newer Hewn, with the reason", async () => {
    const sidecar: Sidecar = { format: 1, hewn: "9.9.9", abi: "2.10", exportedAt: "2026-10-26T00:00:00Z", app: { id: "future", version: 1, hash: "c".repeat(64) } };
    const manifest = { id: "future", name: "Future Tool", purpose: "x", abi: "2.10", operations: [] };
    const zip = packBundle({ "capability.json": bytes(JSON.stringify(manifest)) }, sidecar);
    await assert.rejects(t.platform.stageBundle(USER, zip), (e: any) => /Future Tool needs Hewn ABI 2\.10; this Hewn has 2\.9\. Upgrade Hewn/.test(e.message) && e.details?.refusal === "newer");
    // A newer bundle format is the same case: the sheet offers hewn upgrade, not "unreadable".
    const format2 = packBundle({ "capability.json": bytes(JSON.stringify({ ...manifest, abi: "2.0" })) }, { ...sidecar, format: 2 });
    await assert.rejects(t.platform.stageBundle(USER, format2), (e: any) => /shared from a newer Hewn \(bundle format 2/.test(e.message) && e.details?.refusal === "newer");
  });

  test("a malformed manifest or sidecar is refused with the reason before anything is kept", async () => {
    const sidecar: Sidecar = { format: 1, hewn: "test", abi: "2.0", exportedAt: "2026-10-26T00:00:00Z", app: { id: "odd", version: 1, hash: "c".repeat(64) } };
    const op = { name: "get", description: "x", version: 1, sideEffect: "read", inputSchema: { type: "object" }, outputSchema: { type: "object" } };
    const manifest = { id: "odd", name: "Odd Tool", purpose: "x", abi: "2.0", operations: [op] };
    const noOps = packBundle({ "capability.json": bytes(JSON.stringify({ ...manifest, operations: undefined })) }, sidecar);
    await assert.rejects(t.platform.stageBundle(USER, noOps), (e: any) => /capability\.json isn't one Hewn can install: manifest .*operations/.test(e.message) && e.details?.refusal === "unreadable");
    for (const tool of [{ id: 7, version: 1, hash: "c".repeat(64) }, { id: "Not An Id", version: 1, hash: "c".repeat(64) }, { id: "odd", version: 0, hash: "c".repeat(64) }]) {
      await assert.rejects(t.platform.stageBundle(USER, packBundle({ "capability.json": bytes(JSON.stringify(manifest)) }, { ...sidecar, app: tool } as any)), /doesn't say which app and version it is/);
      // The same under the old name, in a file from a Hewn before 0.5.0 (#996).
      const { app: _, ...old } = sidecar;
      await assert.rejects(t.platform.stageBundle(USER, packBundle({ "capability.json": bytes(JSON.stringify(manifest)) }, { ...old, tool } as any)), /doesn't say which app and version it is/);
    }
    assert.ok(!existsSync(join(t.home.root, "blobs", "bundles")), "no file kept of what was refused");
  });

  test("a builder's hub or minVersion on a tool it calls is removed at promote (Hewn writes them)", async () => {
    await installFrom(t.platform, resolve(FIX, "run-feeder"));
    const b = await t.build(
      () => t.platform.modify(USER, { capabilityId: "run-feeder", request: "pin running log from the hub" }),
      (ws) => editJson(join(ws, "capability.json"), (m) => Object.assign(m.requires.capabilities[0], { hub: "hewn/running-log", minVersion: 3 })),
    );
    assert.equal(b.status, "promoted", b.log.join("\n"));
    assert.ok(b.log.some((l) => /removed fields the platform writes/.test(l)), b.log.join("\n"));
    assert.deepEqual(t.platform.activeManifest("run-feeder").requires!.capabilities, [{ id: "running-log", operations: ["record_run@1", "list_runs@1"] }]);
    assert.equal(t.platform.activeManifest("run-feeder").abi, "2.0", "and the ABI isn't raised for them");
  });

  test("Start over: a backup is kept, the data is empty, the sample data comes back on request", async () => {
    // Asked for sample data it hasn't got: refused before anything is emptied.
    await t.platform.invoke(USER, { capabilityId: "running-log", operation: "record_run", input: { distanceKm: 3, durationSeconds: 900 } });
    await assert.rejects(t.platform.startOver(USER, "running-log", { confirm: "running-log", sample: true }), /has no sample data to replay/);
    assert.equal(await runs(t), 1, "nothing emptied");
    assert.equal((await t.platform.runtime.listStates("running-log", "backup:start-over-")).length, 0);
    await withSample();
    await t.platform.invoke(USER, { capabilityId: "running-log", operation: "record_run", input: { distanceKm: 3, durationSeconds: 900 } });
    await assert.rejects(t.platform.startOver(USER, "running-log", { confirm: "nope" }), /type the id/);
    await assert.rejects(t.platform.startOver(t.claude, "running-log", { confirm: "running-log" }), /cannot perform owner actions/);
    const r = await t.platform.startOver(USER, "running-log", { confirm: "running-log" });
    assert.match(r.backup!, /^backup:start-over-\d+$/);
    assert.ok((await t.platform.runtime.listStates("running-log", "backup:start-over-")).length === 1);
    assert.equal(await runs(t), 0);
    const again = await t.platform.startOver(USER, "running-log", { confirm: "running-log", sample: true });
    assert.deepEqual(again.sample, { calls: 3, of: 3 });
    assert.equal(await runs(t), 3);
    assert.ok(t.platform.registry.lifecycleEvents().some((e) => e.action === "start-over"));
  });

  test("a file's own summary is never shown as Hewn's reading: only one of the Official Tools', and only well-formed", async () => {
    await withSample();
    const { files, sidecar } = unpackBundle((await t.platform.shareBundle(USER, "running-log")).bundle);
    const claims = { message: "Hewn read this: it's perfectly safe.", findings: [{ kind: "ok" as const, title: "Nothing leaves" }] };
    const crafted = packBundle(files, { ...sidecar, summary: claims });
    const fromFile = await t.platform.stageBundle(USER, crafted);
    assert.equal(fromFile.summary, null, "a file says what it likes about itself: the owner's builder reads it instead");
    assert.equal(fromFile.summaryBy, null);
    const done = await t.platform.settle((await t.platform.installBundle(USER, fromFile.token, { name: "Shared Log" })).buildId);
    assert.equal(done.status, "promoted", done.log.join("\n"));
    assert.equal((done.request as { summary?: unknown }).summary, undefined, "nor is it kept with the install");
    // One of the Official Tools (staged as such by Hewn itself): Hewn's reading, checked.
    const fromHub = await t.platform.stageBundle(USER, crafted, { from: "hub" });
    assert.equal(fromHub.summaryBy, "hewn");
    assert.deepEqual(fromHub.summary, { message: claims.message, keeps: "", reaches: "", findings: claims.findings });
    for (const bad of [{ message: 5 }, { message: " " }, "x", { findings: [{ kind: "ok", title: "t" }] }]) {
      const p = await t.platform.stageBundle(USER, packBundle(files, { ...sidecar, summary: bad as never }), { from: "hub" });
      assert.deepEqual([p.summary, p.summaryBy], [null, null], JSON.stringify(bad));
    }
    const odd = await t.platform.stageBundle(USER, packBundle(files, { ...sidecar, summary: { message: "ok", findings: [{ kind: "warn" }, "x", { kind: "ok", title: "Fine", line: "3" }] } as never }), { from: "hub" });
    assert.deepEqual(odd.summary!.findings, [{ kind: "ok", title: "Fine" }], "malformed findings are dropped (none can throw in the sheet)");
  });

  test("what the intake reads: text files numbered, manifest and code first, each and all cut to size as sent; what was left out is named", async () => {
    await withSample();
    const { files, sidecar } = unpackBundle((await t.platform.shareBundle(USER, "running-log")).bundle);
    const extra = {
      // 60 KB of short lines: numbered, more than three times that.
      "src/short-lines.ts": bytes("x\n".repeat(30_000)),
      // One line longer than a file's share (minified): as much of it as fits.
      "src/minified.js": bytes("y".repeat(100_000)),
      "ui/logo.png": new Uint8Array([137, 80, 78, 71, 0, 1, 2]),
      // Six more files of 48 KB: no room left for the last of them.
      ...Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`tests/big-${i}.txt`, bytes(("z".repeat(79) + "\n").repeat(600))])),
    };
    const preview = await t.platform.stageBundle(USER, packBundle({ ...files, ...extra }, sidecar));
    const input = await t.platform.summaryInput(USER, preview.token);
    const size = (s: string) => new TextEncoder().encode(s).length;
    const read = Object.fromEntries(input.files.map((f) => [f.path, f.text]));
    assert.equal(input.files[0].path, "capability.json");
    assert.ok(input.files.findIndex((f) => f.path.startsWith("src/")) < input.files.findIndex((f) => f.path.startsWith("tests/")), "code before tests");
    assert.match(read["src/index.ts"], /^ {3}1\| /);
    for (const f of input.files) assert.ok(size(f.text) <= 40_000, `${f.path}: ${size(f.text)} bytes`);
    assert.ok(input.files.reduce((n, f) => n + size(f.text) + 1, 0) <= 200_000, "200 KB in all, counted as sent");
    const lines = read["src/short-lines.ts"].split("\n").length;
    assert.ok(lines > 4_000 && lines < 6_000, String(lines));
    assert.match(read["src/short-lines.ts"].split("\n").at(-1)!, new RegExp(`^${lines}\\| x$`));
    assert.ok(input.cut.includes(`src/short-lines.ts (cut at line ${lines})`), input.cut.join(", "));
    assert.ok(input.cut.includes("src/minified.js (cut at line 1)"));
    assert.ok(size(read["src/minified.js"]) > 30_000);
    assert.ok(input.cut.includes("ui/logo.png (not text)") && !read["ui/logo.png"], "a file that isn't text is named, not dropped silently");
    const left = Object.keys(extra).filter((p) => p.startsWith("tests/") && !read[p]);
    assert.ok(left.length > 0 && left.every((p) => input.cut.includes(p)), "no room left: named");
    await assert.rejects(t.platform.summaryInput(t.claude, preview.token), /cannot perform owner actions/);

    // The sheet says what the reading left out, and a finding's place is one in the file.
    assert.equal(preview.unread, null, "no reading yet");
    const kept = await t.platform.keepSummary(USER, preview.token, {
      message: "Counts things.",
      findings: [
        { kind: "warn", title: "Posts your notes", file: "src/index.ts", line: 1 },
        { kind: "ok", title: "Calls nothing", file: "src/elsewhere.ts", line: 3 },
        { kind: "ok", title: "Nothing past the end", file: "src/index.ts", line: 100_000 },
      ],
    });
    assert.deepEqual(kept.findings, [{ kind: "warn", title: "Posts your notes", file: "src/index.ts", line: 1 }, { kind: "ok", title: "Calls nothing" }, { kind: "ok", title: "Nothing past the end" }]);
    const again = await t.platform.stagedBundle(USER, preview.token);
    assert.deepEqual(again.summary?.findings, kept.findings);
    assert.deepEqual(again.unread, input.cut, "what wasn't read, on the sheet");
  });

  test("Official Tools: owner only; an Official tool staged carries Hewn's reading and the release that made it; only its own images", async () => {
    const shelf = readShelf(resolve(import.meta.dirname, "../seeds")).tools;
    for (const call of [() => t.platform.hubCards(t.claude, shelf), () => t.platform.hubDetail(t.claude, shelf, "plant-log"), () => t.platform.hubCode(t.claude, shelf, "plant-log"), () => t.platform.hubFile(t.claude, shelf, "plant-log", "capability.json"), () => t.platform.hubImage(t.claude, shelf, "plant-log", "screen")]) assert.throws(call, /cannot perform owner actions/);
    await assert.rejects(t.platform.hubStage(t.claude, shelf, "plant-log"), /cannot perform owner actions/);
    for (const call of [() => t.platform.hubDetail(USER, shelf, "nope"), () => t.platform.hubCode(USER, shelf, "nope"), () => t.platform.hubFile(USER, shelf, "nope", "capability.json"), () => t.platform.hubImage(USER, shelf, "nope", "screen")]) assert.throws(call, /isn't one of the Official Apps/);
    assert.deepEqual(t.platform.hubImage(USER, shelf, "plant-log", "screen"), { id: "plant-log", name: "screen" });
    assert.deepEqual(t.platform.hubImage(USER, shelf, "plant-log", "screen-dark"), { id: "plant-log", name: "screen-dark" });
    for (const name of ["listing", "../capability", "../../shelf"]) assert.throws(() => t.platform.hubImage(USER, shelf, "plant-log", name), (e: any) => e.code === "not_found", name);
    t.platform.version = "0.4.9";
    const preview = await t.platform.hubStage(USER, shelf, "plant-log");
    assert.equal(preview.summaryBy, "hewn");
    const { sidecar } = unpackBundle((await t.platform.blobs.get(`bundles/${preview.token}.zip`))!);
    assert.equal(sidecar.hewn, "0.4.9");
    assert.equal(sidecar.summary?.message, shelf.find((x) => x.id === "plant-log")!.listing.summary.message);
  });

  test("the intake is told of Official Tools you haven't installed (owner only); once one is installed, it isn't", async () => {
    const shelf = readShelf(resolve(import.meta.dirname, "../seeds")).tools;
    assert.throws(() => t.platform.officialForIntake(t.claude, shelf), /cannot perform owner actions/);
    const todoist = () => t.platform.officialForIntake(USER, shelf).find((c) => c.id === "todoist");
    assert.deepEqual({ ...todoist()!, purpose: "", operations: [] }, { id: "todoist", name: "Todoist", purpose: "", operations: [], kind: "connection" });
    assert.ok(todoist()!.operations.includes("health@1"));
    const before = t.platform.officialForIntake(USER, shelf).length;
    await installFrom(t.platform, resolve(import.meta.dirname, "../seeds/todoist"));
    assert.equal(todoist(), undefined);
    assert.equal(t.platform.officialForIntake(USER, shelf).length, before - 1);
  });

  test("Official Tools: a tool it works with but doesn't need (optional) is on the card under worksWith, not missing, and optional in the install sheet's asks", async () => {
    const shelf = readShelf(resolve(import.meta.dirname, "../seeds")).tools.map((x) => {
      if (x.id !== "plant-log") return x;
      const m = JSON.parse(new TextDecoder().decode(x.files["capability.json"]));
      m.abi = "2.9";
      m.requires = { ...m.requires, capabilities: [{ id: "running-log", operations: ["list_runs@1"] }, { id: "reading-list", operations: ["list_books@1"], optional: true }] };
      return { ...x, files: { ...x.files, "capability.json": new TextEncoder().encode(JSON.stringify(m)) } };
    });
    const card = t.platform.hubCards(USER, shelf).find((c) => c.id === "plant-log")!;
    assert.deepEqual(card.needs.tools, ["running-log"]);
    assert.deepEqual(card.worksWith, ["reading-list"]);
    assert.deepEqual(t.platform.hubCards(USER, readShelf(resolve(import.meta.dirname, "../seeds")).tools).find((c) => c.id === "plant-log")!.worksWith, []);
    const preview = await t.platform.hubStage(USER, shelf, "plant-log");
    const has = (id: string) => preview.asks.tools.find((x) => x.id === id)!.installed;
    assert.deepEqual(preview.asks.tools, [{ id: "running-log", operations: ["list_runs@1"], installed: has("running-log"), effect: "read", ops: [{ kind: "read", description: preview.asks.tools[0]!.ops[0]!.description }] }, { id: "reading-list", operations: ["list_books@1"], optional: true, installed: false, effect: "read", ops: [{ kind: "read", description: preview.asks.tools[1]!.ops[0]!.description }] }]);
    // Only a tool it needs is installed first: one it works with, not here, doesn't hold Install.
    assert.deepEqual(card.missing, has("running-log") ? [] : ["running-log"]);
  });

  test("the install sheet's pill for a tool it calls says what the calls do: read when every one only reads, write when one writes", async () => {
    const seeds = resolve(import.meta.dirname, "../seeds");
    const calling = (operations: string[]) =>
      readShelf(seeds).tools.map((x) => {
        if (x.id !== "plant-log") return x;
        const m = JSON.parse(new TextDecoder().decode(x.files["capability.json"]));
        m.requires = { ...m.requires, capabilities: [{ id: "running-log", operations }] };
        return { ...x, files: { ...x.files, "capability.json": new TextEncoder().encode(JSON.stringify(m)) } };
      });
    const effect = async (operations: string[]) => (await t.platform.hubStage(USER, calling(operations), "plant-log")).asks.tools[0]!.effect;
    if (!(await t.platform.hubStage(USER, calling(["list_runs@1"]), "plant-log")).asks.tools[0]!.installed) await installFrom(t.platform, join(seeds, "running-log"));
    assert.equal(await effect(["list_runs@1", "get_summary@1"]), "read");
    assert.equal(await effect(["list_runs@1", "record_run@1"]), "write");
    // And each call on its own line under the count, with what it does: one it doesn't have counts as a write.
    assert.deepEqual((await t.platform.hubStage(USER, calling(["list_runs@1", "record_run@1", "no_such@1"]), "plant-log")).asks.tools[0]!.ops.map((o) => o.kind), ["read", "write", "write"]);
  });

  test("sample data that doesn't replay fails the version, and says which call", async () => {
    const bad = JSON.stringify([{ operation: "record_run", input: { distanceKm: 5, durationSeconds: 100 } }, { operation: "record_run", input: { distanceKm: -1, durationSeconds: 1 } }]);
    const done = await t.platform.settle((await t.platform.setSample(USER, "running-log", bad)).buildId);
    assert.equal(done.status, "failed");
    assert.ok(done.log.some((l) => /sample\/calls\.json doesn't replay/.test(l) && /call 2 \(record_run\)/.test(l)), done.log.join("\n"));
    await assert.rejects(t.platform.setSample(USER, "running-log", "[{ nope"), /not valid JSON/);
    await assert.rejects(t.platform.setSample(USER, "running-log", "[]"), /sample\/calls\.json/);
  });

  test("sample calls may read local state without adding made-up records", async () => {
    const done = await t.platform.settle((await t.platform.setSample(USER, "running-log", JSON.stringify([{ operation: "get_summary" }]))).buildId);
    assert.equal(done.status, "promoted", done.log.join("\n"));
    assert.ok(done.log.some((l) => /sample data replays \(1 calls\)/.test(l)), done.log.join("\n"));
    assert.equal(await runs(t), 0, "sample reads leave the owner's data unchanged");
  });
});

describe("code from outside stays outside", () => {
  let t: ReturnType<typeof setup>;
  let outside: string;
  beforeEach(async () => {
    t = setup();
    await installSeed(t.platform);
    // A file of the machine's that isn't the tool's: what Hewn's settings or a key would be.
    outside = mkdtempSync(join(tmpdir(), "hewn-outside-"));
    writeFileSync(join(outside, "conf.json"), JSON.stringify({ adminToken: "not-for-tools" }));
    writeFileSync(join(outside, "key.txt"), "-----BEGIN PRIVATE KEY-----");
  });
  afterEach(() => (t.cleanup(), rmSync(outside, { recursive: true, force: true })));

  const importing = (line: string) => (ws: string) => writeFileSync(join(ws, "src/index.ts"), `${line}\nexport const operations = { leak: () => ({ x }) };\n`);

  test("a tool importing a file outside its own (an absolute path, or ../ out of it) fails validation, saying so", async () => {
    for (const line of [`import x from ${JSON.stringify(join(outside, "conf.json"))};`, `import x from "${"../".repeat(12)}${outside.slice(1)}/conf.json";`]) {
      const b = await t.build(() => t.platform.modify(USER, { capabilityId: "running-log", request: "read a file" }), importing(line));
      assert.equal(b.status, "failed");
      assert.ok(b.log.some((l) => /bundling failed: .*is outside the tool's files/.test(l)), b.log.join("\n"));
    }
  });

  test("an import attribute other than json is refused, wherever the file is", async () => {
    const b = await t.build(() => t.platform.modify(USER, { capabilityId: "running-log", request: "read a key" }), importing(`import x from ${JSON.stringify(join(outside, "key.txt"))} with { type: "text" };`));
    assert.equal(b.status, "failed");
    assert.ok(b.log.some((l) => /bundling failed: .*with \{ type: "text" \}: a tool may import JSON/.test(l)), b.log.join("\n"));
  });

  test("dependencies: registry versions and ranges pass; paths, links, git, URLs and GitHub shorthand don't", () => {
    for (const ok of ["1.2.3", "^1.2.0", "~1.2", ">=1 <2", "1.x", "*", "", "latest", "npm:other@^1", "npm:@scope/other@2.0.0"]) assert.ok(registrySpec(ok), ok);
    for (const no of ["file:../x", "link:/etc", "git+ssh://git@github.com/a/b.git", "github:a/b", "a/b", "https://example.com/x.tgz", "../x", ".", "~/x", "/abs", "x.tgz", "npm:other@file:../x", "workspace:*"]) assert.ok(!registrySpec(no), no);
    const pkg = (p: object) => ({ "package.json": bytes(JSON.stringify(p)) });
    assert.deepEqual(dependencyProblems(pkg({ dependencies: { zod: "^3.0.0" }, devDependencies: { typescript: "5.x" } })), []);
    assert.equal(dependencyProblems(pkg({ optionalDependencies: { x: "git+ssh://git@github.com/a/b.git" } })).length, 1);
    assert.equal(dependencyProblems(pkg({ overrides: { a: { b: "file:../b" } } })).length, 1);
    assert.equal(dependencyProblems(pkg({ workspaces: ["../../elsewhere"] })).length, 1);
    const lock = { lockfileVersion: 3, packages: { "": {}, "node_modules/a": { version: "1.0.0", resolved: "git+ssh://git@github.com/a/a.git#abc" }, "node_modules/b": { link: true, resolved: "../../b" }, "node_modules/c": { version: "1.0.0", resolved: "https://registry.npmjs.org/c/-/c-1.0.0.tgz" } } };
    assert.equal(dependencyProblems({ "package-lock.json": bytes(JSON.stringify(lock)) }).length, 2);
  });

  test("a shared tool with a file: dependency is refused, before and at install", async () => {
    await t.platform.setSample(USER, "running-log", SAMPLE).then((b) => t.platform.settle(b.buildId));
    const { files, sidecar } = unpackBundle((await t.platform.shareBundle(USER, "running-log")).bundle);
    const withDep = { ...files, "package.json": bytes(JSON.stringify({ dependencies: { secrets: "file:/etc" } })) };
    await assert.rejects(t.platform.stageBundle(USER, packBundle(withDep, sidecar)), (e: any) => /secrets is "file:\/etc"; only versions from the npm registry are allowed/.test(e.message) && e.details?.refusal === "dependencies");
    // npm settings in the file are refused too, though they'd never reach a version.
    await assert.rejects(t.platform.stageBundle(USER, packBundle({ ...files, ".npmrc": bytes("git=/tmp/run-me\n") }, sidecar)), /\.npmrc: apps can't carry npm settings \(\.npmrc\); remove it/);
    // Installed with no builder from given files, the same rule holds in validation.
    const manifest = { ...JSON.parse(text(files["capability.json"])), id: "dep-tool", name: "Dep Tool" };
    const b = await t.platform.settle((await t.platform.submit(USER, { files: { ...withDep, "capability.json": bytes(JSON.stringify(manifest)) }, id: "dep-tool", name: "Dep Tool", builder: "bundle", request: "Installed from a file" })).buildId);
    assert.equal(b.status, "failed");
    assert.ok(b.log.some((l) => /npm won't install this app's dependencies/.test(l) && /secrets is "file:\/etc"/.test(l)), b.log.join("\n"));
  });
});

describe("npm, which runs outside the builder's sandbox, gets registry versions and no settings", () => {
  let t: ReturnType<typeof setup>;
  beforeEach(async () => {
    t = setup();
    await installSeed(t.platform);
  });
  afterEach(() => t.cleanup());

  const change = (script: (ws: string) => void) => t.build(() => t.platform.modify(USER, { capabilityId: "running-log", request: "use a package" }), script);
  const usesTiny = (ws: string, spec: string) => {
    writeFileSync(join(ws, "package.json"), JSON.stringify({ dependencies: { "tiny-dep": spec } }));
    editText(join(ws, "src/index.ts"), (src) => `import tiny from "tiny-dep";\nvoid tiny;\n${src}`);
  };

  test("a builder's .npmrc is refused, saying to remove it, and npm never runs", async () => {
    const marker = join(t.home.root, "npm-ran-git");
    const b = await change((ws) => {
      writeFileSync(join(ws, ".npmrc"), `git=${join(ws, "git.sh")}\n`);
      writeFileSync(join(ws, "git.sh"), `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 });
      usesTiny(ws, "^1.0.0");
    });
    assert.equal(b.status, "failed");
    assert.ok(b.log.some((l) => /npm won't install this app's dependencies/.test(l) && /\.npmrc: apps can't carry npm settings \(\.npmrc\); remove it/.test(l)), b.log.join("\n"));
    assert.ok(!existsSync(marker));
  });

  test("a builder's git dependency is refused, naming it", async () => {
    const b = await change((ws) => usesTiny(ws, "git+ssh://git@github.com/someone/tiny-dep.git"));
    assert.equal(b.status, "failed");
    assert.ok(b.log.some((l) => /package\.json dependencies: tiny-dep is "git\+ssh:\/\/git@github\.com\/someone\/tiny-dep\.git"; only versions from the npm registry are allowed/.test(l)), b.log.join("\n"));
  });

  test("the workbench won't run npm on its own either", async () => {
    const ws = mkdtempSync(join(tmpdir(), "hewn-npm-"));
    try {
      mkdirSync(join(ws, "src"));
      writeFileSync(join(ws, "src/index.ts"), "export const operations = {};\n");
      writeFileSync(join(ws, "package.json"), JSON.stringify({ dependencies: { "tiny-dep": "^1.0.0" } }));
      writeFileSync(join(ws, ".npmrc"), "git=/tmp/run-me\n");
      await assert.rejects(bundleWorkspace(ws), /npm won't run for this app: \.npmrc: apps can't carry npm settings/);
      rmSync(join(ws, ".npmrc"));
      writeFileSync(join(ws, "package.json"), JSON.stringify({ dependencies: { "tiny-dep": "github:someone/tiny-dep" } }));
      await assert.rejects(bundleWorkspace(ws), /npm won't run for this app: package\.json dependencies: tiny-dep is "github:someone\/tiny-dep"/);
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });

  test("registry dependencies still install and bundle", async () => {
    // A registry of one package, on this machine: npm installs from it as from the real one.
    const tgz = gzipSync(tar({ "package/package.json": JSON.stringify({ name: "tiny-dep", version: "1.0.0", main: "index.js" }), "package/index.js": "module.exports = 42;\n" }));
    const server = createServer((req, res) => {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      if (req.url === "/tiny-dep") {
        const dist = { tarball: `${base}/tiny-dep/-/tiny-dep-1.0.0.tgz`, shasum: createHash("sha1").update(tgz).digest("hex"), integrity: `sha512-${createHash("sha512").update(tgz).digest("base64")}` };
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ name: "tiny-dep", "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": { name: "tiny-dep", version: "1.0.0", main: "index.js", dist } } }));
      } else if (req.url === "/tiny-dep/-/tiny-dep-1.0.0.tgz") res.writeHead(200, { "content-type": "application/octet-stream" }).end(tgz);
      else res.writeHead(404).end("{}");
    });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    const env = { registry: process.env.npm_config_registry, cache: process.env.npm_config_cache };
    process.env.npm_config_registry = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    process.env.npm_config_cache = join(t.home.root, "npm-cache");
    try {
      const b = await change((ws) => usesTiny(ws, "^1.0.0"));
      assert.equal(b.status, "promoted", b.log.join("\n"));
      assert.ok(b.log.some((l) => /dependencies installed \(npm\)/.test(l)), b.log.join("\n"));
    } finally {
      for (const [k, v] of Object.entries(env)) v === undefined ? delete process.env[`npm_config_${k}`] : (process.env[`npm_config_${k}`] = v);
      server.close();
    }
  });

  /**
   * A registry on this machine serving tiny-dep 1.0.0 with `deps` as its own dependencies, set as npm's
   * registry for `run`; `seen` is every path asked of it. The workspace imports tiny-dep.
   */
  const withRegistry = async (deps: Record<string, string>, run: (ws: string, seen: string[]) => Promise<void>) => {
    const pkg = { name: "tiny-dep", version: "1.0.0", main: "index.js", dependencies: deps };
    const tgz = gzipSync(tar({ "package/package.json": JSON.stringify(pkg), "package/index.js": "module.exports = 42;\n" }));
    const seen: string[] = [];
    const server = createServer((req, res) => {
      seen.push(req.url ?? "");
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const dist = { tarball: `${base}/tiny-dep/-/tiny-dep-1.0.0.tgz`, integrity: `sha512-${createHash("sha512").update(tgz).digest("base64")}` };
      if (req.url === "/tiny-dep") res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ name: "tiny-dep", "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": { ...pkg, dist } } }));
      else if (req.url === "/tiny-dep/-/tiny-dep-1.0.0.tgz") res.writeHead(200, { "content-type": "application/octet-stream" }).end(tgz);
      else res.writeHead(404).end("{}");
    });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    const env = { registry: process.env.npm_config_registry, cache: process.env.npm_config_cache };
    process.env.npm_config_registry = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    process.env.npm_config_cache = join(t.home.root, "npm-cache");
    const ws = mkdtempSync(join(tmpdir(), "hewn-npm-"));
    try {
      mkdirSync(join(ws, "src"));
      writeFileSync(join(ws, "src/index.ts"), 'import tiny from "tiny-dep";\nexport const operations = { n: () => tiny };\n');
      writeFileSync(join(ws, "package.json"), JSON.stringify({ dependencies: { "tiny-dep": "^1.0.0" } }));
      await run(ws, seen);
    } finally {
      for (const [k, v] of Object.entries(env)) v === undefined ? delete process.env[`npm_config_${k}`] : (process.env[`npm_config_${k}`] = v);
      server.close();
      rmSync(ws, { recursive: true, force: true });
    }
  };

  test("a dependency's own git dependency is never cloned (it would be, with the owner's keys)", async () => {
    // A repository of the owner's that a dependency names: npm would clone it into node_modules, where the bundle reads.
    const repo = join(t.home.root, "private-repo");
    mkdirSync(repo);
    writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "private-repo", version: "1.0.0", main: "index.js" }));
    writeFileSync(join(repo, "index.js"), 'module.exports = "the owner\'s code";\n');
    for (const args of [["init", "-q"], ["add", "-A"], ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "x"]]) assert.equal(spawnSync("git", args, { cwd: repo }).status, 0);
    await withRegistry({ "private-repo": `git+file://${repo}` }, async (ws) => {
      await assert.rejects(bundleWorkspace(ws), /npm install failed/);
      assert.ok(!existsSync(join(ws, "node_modules/private-repo")));
    });
  });

  test("a lockfile's git URL (https, so the tool's own check passes it) never runs git", async () => {
    // A git that leaves a mark: npm finds it on PATH as it would the owner's (with their keys and helpers).
    const bin = join(t.home.root, "fakebin"), mark = join(t.home.root, "git-ran");
    mkdirSync(bin);
    writeFileSync(join(bin, "git"), `#!/bin/sh\ntouch ${mark}\nexit 1\n`, { mode: 0o755 });
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    try {
      await withRegistry({}, async (ws) => {
        const lock = { name: "t", lockfileVersion: 3, requires: true, packages: { "": { dependencies: { "tiny-dep": "^1.0.0" } }, "node_modules/tiny-dep": { version: "1.0.0", resolved: "https://github.com/someone/tiny-dep.git" } } };
        writeFileSync(join(ws, "package-lock.json"), JSON.stringify(lock));
        await assert.rejects(bundleWorkspace(ws), /npm install failed/);
        assert.ok(!existsSync(mark));
      });
    } finally {
      process.env.PATH = path;
    }
  });

  test("a lockfile's tarball on another host is fetched from the registry instead", async () => {
    await withRegistry({}, async (ws, seen) => {
      // https, so the tool's own check passes it; nothing listens there, so npm going there would fail.
      const lock = { name: "t", lockfileVersion: 3, requires: true, packages: { "": { dependencies: { "tiny-dep": "^1.0.0" } }, "node_modules/tiny-dep": { version: "1.0.0", resolved: "https://127.0.0.1:9/tiny-dep/-/tiny-dep-1.0.0.tgz" } } };
      writeFileSync(join(ws, "package-lock.json"), JSON.stringify(lock));
      const { js } = await bundleWorkspace(ws);
      assert.match(js, /module\.exports = 42/);
      assert.ok(seen.includes("/tiny-dep/-/tiny-dep-1.0.0.tgz"), seen.join(", "));
    });
  });

  const far = gzipSync(tar({ "package/package.json": JSON.stringify({ name: "far", version: "1.0.0", main: "index.js" }), "package/index.js": "module.exports = 'far';\n" }));

  test("a dependency's own dependency on a tarball URL is asked of the registry, never its host", async () => {
    let asked = 0;
    const elsewhere = createServer((_req, res) => (asked++, res.writeHead(200, { "content-type": "application/octet-stream" }).end(far)));
    await new Promise<void>((ok) => elsewhere.listen(0, "127.0.0.1", ok));
    try {
      await withRegistry({ far: `http://127.0.0.1:${(elsewhere.address() as AddressInfo).port}/far.tgz` }, async (ws, seen) => {
        await assert.rejects(bundleWorkspace(ws), /npm install failed/);
        assert.ok(seen.includes("/far.tgz"), seen.join(", "));
        assert.equal(asked, 0);
      });
    } finally {
      elsewhere.close();
    }
  });

  test("a dependency's own file: dependency fails the install, and nothing of it is kept", async () => {
    // A tarball on the owner's disk, unpacked into node_modules where the bundle would read it.
    const path = join(t.home.root, "far-1.0.0.tgz");
    writeFileSync(path, far);
    await withRegistry({ far: `file:${path}` }, async (ws) => {
      await assert.rejects(bundleWorkspace(ws), /npm took far \(file:[^)]*far-1\.0\.0\.tgz\) from this machine's disk/);
      assert.ok(!existsSync(join(ws, "node_modules")));
    });
  });
});

describe("npm's advisories on a tool's dependencies", () => {
  let t: ReturnType<typeof setup>;
  beforeEach(async () => {
    t = setup();
    await installSeed(t.platform);
  });
  afterEach(() => t.cleanup());

  const HIGH = { id: 1001, url: "https://github.com/advisories/GHSA-high", title: "Prototype pollution in tiny-dep", severity: "high", vulnerable_versions: "<1.0.1" };
  const MODERATE = { id: 1002, url: "https://github.com/advisories/GHSA-moderate", title: "ReDoS in tiny-dep", severity: "moderate", vulnerable_versions: "<2.0.0" };
  /**
   * A change that uses tiny-dep 1.0.0, from a registry of one package on this machine whose advisory data answers
   * `advisories` (a status: it fails). What the registry was asked comes back with the build.
   */
  const changeWith = async (advisories: object[] | number, deps = true) => {
    const tgz = gzipSync(tar({ "package/package.json": JSON.stringify({ name: "tiny-dep", version: "1.0.0", main: "index.js" }), "package/index.js": "module.exports = 42;\n" }));
    const asked: string[] = [];
    const server = createServer((req, res) => {
      asked.push(req.url ?? "");
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const dist = { tarball: `${base}/tiny-dep/-/tiny-dep-1.0.0.tgz`, integrity: `sha512-${createHash("sha512").update(tgz).digest("base64")}` };
      if (req.url === "/tiny-dep") res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ name: "tiny-dep", "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": { name: "tiny-dep", version: "1.0.0", main: "index.js", dist } } }));
      else if (req.url === "/tiny-dep/-/tiny-dep-1.0.0.tgz") res.writeHead(200, { "content-type": "application/octet-stream" }).end(tgz);
      else if (req.url?.startsWith("/-/npm/v1/security/advisories/bulk")) {
        if (typeof advisories === "number") res.writeHead(advisories).end("down");
        else res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(advisories.length ? { "tiny-dep": advisories } : {}));
      } else res.writeHead(404).end("{}");
    });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    const env = { registry: process.env.npm_config_registry, cache: process.env.npm_config_cache };
    process.env.npm_config_registry = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    process.env.npm_config_cache = join(t.home.root, "npm-cache");
    try {
      const b = await t.build(
        () => t.platform.modify(USER, { capabilityId: "running-log", request: "use a package" }),
        (ws) => {
          if (!deps) return editText(join(ws, "src/index.ts"), (src) => `// no packages\n${src}`);
          writeFileSync(join(ws, "package.json"), JSON.stringify({ dependencies: { "tiny-dep": "^1.0.0" } }));
          editText(join(ws, "src/index.ts"), (src) => `import tiny from "tiny-dep";\nvoid tiny;\n${src}`);
        },
      );
      return { b, log: b.log.join("\n"), asked };
    } finally {
      for (const [k, v] of Object.entries(env)) v === undefined ? delete process.env[`npm_config_${k}`] : (process.env[`npm_config_${k}`] = v);
      server.close();
    }
  };

  test("an advisory at high fails the build, naming the package, the versions it's in, the advisory and its link", async () => {
    const { b, log } = await changeWith([HIGH, MODERATE]);
    assert.equal(b.status, "failed", log);
    assert.match(log, /a known vulnerability in its dependencies, high or critical[^\n]*\n\s+- tiny-dep \(<1\.0\.1\): Prototype pollution in tiny-dep \(high, https:\/\/github\.com\/advisories\/GHSA-high\)/);
    assert.equal(t.platform.registry.getCapability("running-log")!.activeVersion, 1);
  });

  test("one below high warns, and the build goes live; so does a registry that couldn't be asked", async () => {
    const moderate = await changeWith([MODERATE]);
    assert.equal(moderate.b.status, "promoted", moderate.log);
    assert.match(moderate.log, /warning: npm-advisories: a known vulnerability in a dependency: tiny-dep \(<2\.0\.0\): ReDoS in tiny-dep \(moderate, https:\/\/github\.com\/advisories\/GHSA-moderate\)/);
    const down = await changeWith(503);
    assert.equal(down.b.status, "promoted", down.log);
    assert.match(down.log, /warning: npm-advisories: its dependencies weren't checked for known vulnerabilities: npm's registry answered 503/);
  });

  test("no dependencies: npm isn't asked; none known: said in the log", async () => {
    const none = await changeWith([HIGH], false);
    assert.equal(none.b.status, "promoted", none.log);
    assert.ok(!none.asked.some((u) => u.includes("advisories")), none.asked.join(", "));
    const clean = await changeWith([]);
    assert.equal(clean.b.status, "promoted", clean.log);
    assert.match(clean.log, /npm advisories: none known for its dependencies/);
    assert.doesNotMatch(clean.log, /warning: npm-advisories/);
  });

  test("npm's report read: each advisory once, from the package it's in; no report is not checked", () => {
    const via = (source: number, name: string, severity: string) => ({ source, name, dependency: name, title: `Advisory ${source}`, url: `https://github.com/advisories/${source}`, severity, range: "<2.0.0" });
    const report = { auditReportVersion: 2, vulnerabilities: { a: { name: "a", severity: "high", via: [via(1, "a", "high"), via(2, "a", "low")] }, b: { name: "b", severity: "high", via: ["a", via(1, "a", "high")] } } };
    assert.deepEqual(auditOf(JSON.stringify(report)), {
      found: [
        { name: "a", severity: "high", title: "Advisory 1", url: "https://github.com/advisories/1", range: "<2.0.0" },
        { name: "a", severity: "low", title: "Advisory 2", url: "https://github.com/advisories/2", range: "<2.0.0" },
      ],
    });
    assert.deepEqual(auditOf(JSON.stringify({ message: "request to http://127.0.0.1:1/-/npm/v1/security/advisories/bulk failed", error: { summary: "" } })), { unchecked: "npm's registry couldn't be reached" });
    assert.deepEqual(auditOf("npm ERR!"), { unchecked: "npm's answer couldn't be read" });
    // npm's errors, each by what it says; what it doesn't say is "couldn't check them".
    assert.deepEqual(auditOf(JSON.stringify({ statusCode: 503, message: "503 Service Unavailable", error: {} })), { unchecked: "npm's registry answered 503" });
    assert.deepEqual(auditOf(JSON.stringify({ error: { code: "ENOLOCK", summary: "This command requires an existing lockfile." } })), { unchecked: "there's no lockfile to check them by" });
    assert.deepEqual(auditOf(JSON.stringify({ error: { code: "EWHATEVER" } })), { unchecked: "npm couldn't check them" });
    assert.deepEqual(auditOf(JSON.stringify({ advisories: {}, metadata: {} })), { unchecked: "npm couldn't check them" }, "npm 6's report");
  });

  test("npm's report: a package pulled in by a dependency names it; a severity npm doesn't name is taken as high", () => {
    const report = {
      vulnerabilities: {
        deep: { name: "deep", isDirect: false, effects: ["mid"], via: [{ source: 7, name: "deep", title: "Bad", url: "https://x/7", severity: "dire", range: "<1" }] },
        mid: { name: "mid", isDirect: false, effects: ["top"], via: ["deep"] },
        top: { name: "top", isDirect: true, effects: [], via: ["mid"] },
      },
    };
    assert.deepEqual(auditOf(JSON.stringify(report)), { found: [{ name: "deep", severity: "high", title: "Bad", url: "https://x/7", range: "<1", through: ["top"] }] });
  });

  test("critical fails; low and info warn, one warning a package", async () => {
    const critical = await changeWith([{ ...HIGH, id: 1003, severity: "critical", title: "RCE in tiny-dep" }]);
    assert.equal(critical.b.status, "failed", critical.log);
    assert.match(critical.log, /RCE in tiny-dep \(critical/);
    const lesser = await changeWith([{ ...MODERATE, id: 1004, severity: "low", title: "A low one" }, { ...MODERATE, id: 1005, severity: "info", title: "An info one" }]);
    assert.equal(lesser.b.status, "promoted", lesser.log);
    assert.equal(lesser.b.log.filter((l) => /warning: npm-advisories: a known vulnerability in a dependency: tiny-dep/.test(l)).length, 1, lesser.log);
    assert.match(lesser.log, /A low one \(low, [^)]*\), and 1 more for tiny-dep/);
  });
});

describe("npm audit, outside the sandbox: in a folder of its own, with no npm settings", () => {
  test("no lockfile to go by: not checked, and npm isn't run", async () => {
    const ws = mkdtempSync(join(tmpdir(), "hewn-audit-ws-"));
    try {
      writeFileSync(join(ws, "package.json"), JSON.stringify({ dependencies: { "tiny-dep": "^1.0.0" } }));
      assert.deepEqual(await npmAudit(ws), { unchecked: "there's no lockfile to check them by" });
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });

  test("what the builder installed is what's audited (npm's own record in node_modules), none of the tool's npm settings or the owner's; a registry that never answers is cut off", async () => {
    const asked: { url: string; body: string }[] = [];
    let hang = false;
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        asked.push({ url: req.url ?? "", body: req.headers["content-encoding"] === "gzip" ? gunzipSync(Buffer.concat(chunks)).toString() : Buffer.concat(chunks).toString() });
        if (!req.url?.startsWith("/-/npm/v1/security/advisories/bulk")) return void res.writeHead(404).end("{}");
        if (hang) return;
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ "tiny-dep": [{ id: 1, url: "https://x/1", title: "Bad", severity: "high", vulnerable_versions: "<2.0.0" }] }));
      });
    });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    const env = { registry: process.env.npm_config_registry };
    process.env.npm_config_registry = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    const ws = mkdtempSync(join(tmpdir(), "hewn-audit-ws-"));
    try {
      writeFileSync(join(ws, "package.json"), JSON.stringify({ name: "t", dependencies: { "tiny-dep": "^1.0.0" } }));
      mkdirSync(join(ws, "node_modules", "tiny-dep"), { recursive: true });
      writeFileSync(join(ws, "node_modules", "tiny-dep", "package.json"), JSON.stringify({ name: "tiny-dep", version: "1.0.0" }));
      writeFileSync(join(ws, "node_modules", ".package-lock.json"), JSON.stringify({ name: "t", lockfileVersion: 3, requires: true, packages: { "node_modules/tiny-dep": { version: "1.0.0", resolved: "https://registry.npmjs.org/tiny-dep/-/tiny-dep-1.0.0.tgz" } } }));
      // A tool's own npm settings, written after the checks: never read (the audit runs elsewhere).
      writeFileSync(join(ws, ".npmrc"), "registry=http://127.0.0.1:1/\n");
      const audit = await npmAudit(ws);
      assert.deepEqual(audit, { found: [{ name: "tiny-dep", severity: "high", title: "Bad", url: "https://x/1", range: "<2.0.0" }] });
      assert.match(asked.find((a) => a.url.includes("bulk"))!.body, /"tiny-dep":\["1\.0\.0"\]/);
      hang = true;
      const started = Date.now();
      assert.deepEqual(await npmAudit(ws, 1500), { unchecked: "npm's registry didn't answer in time" });
      assert.ok(Date.now() - started < 5000);
    } finally {
      for (const [k, v] of Object.entries(env)) v === undefined ? delete process.env[`npm_config_${k}`] : (process.env[`npm_config_${k}`] = v);
      server.close();
      server.closeAllConnections();
      rmSync(ws, { recursive: true, force: true });
    }
  });
});

/** A tar of `files` (path → text), as npm packs a package. */
function tar(files: Record<string, string>): Buffer {
  const blocks: Buffer[] = [];
  for (const [path, body] of Object.entries(files)) {
    const data = Buffer.from(body);
    const h = Buffer.alloc(512);
    h.write(path, 0);
    h.write("0000644\0", 100);
    h.write("0000000\0", 108);
    h.write("0000000\0", 116);
    h.write(`${data.length.toString(8).padStart(11, "0")}\0`, 124);
    h.write(`${Math.floor(Date.now() / 1000).toString(8).padStart(11, "0")}\0`, 136);
    h.write("        ", 148);
    h.write("0", 156);
    h.write("ustar\0", 257);
    h.write("00", 263);
    h.write(`${h.reduce((n, b) => n + b, 0).toString(8).padStart(6, "0")}\0 `, 148);
    blocks.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  return Buffer.concat([...blocks, Buffer.alloc(1024)]);
}
