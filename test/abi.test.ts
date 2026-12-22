// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, test } from "node:test";
import { capEntries, capLines, consoleLines, ISOLATE_CHARS } from "@hewntools/core/abi.ts";
import { USER } from "@hewntools/core/auth.ts";
import { ABI, type AbiFeature, abiErrors, abiUnsupported, type CapabilityManifest, validateManifest } from "@hewntools/core/manifest.ts";
import { askedGrants, optionalGrants } from "@hewntools/core/platform/grants.ts";
import { nodePlatform } from "@hewntools/test-host/index.ts";
import { abiDb, sqlParams } from "@hewntools/test-host/runtime.ts";
import { editJson, installFrom, SEED, setup } from "./helpers.ts";

const manifest = (extra: Partial<CapabilityManifest> & Record<string, unknown> = {}): CapabilityManifest => ({
  id: "x",
  name: "X",
  purpose: "p",
  operations: [{ name: "op", description: "d", version: 1, inputSchema: { type: "object" }, outputSchema: {}, sideEffect: "read" }],
  ...extra,
});

test("a call's console output: whole entries up to 24,576 characters, 256 KB together, then how many more; lines keep their entry's mark", () => {
  const out = capEntries(Array.from({ length: 100 }, () => "| " + "x".repeat(7998)));
  assert.equal(out.length, 33);
  assert.equal(out.at(-1), "… 68 more console calls");
  assert.ok(out.slice(0, -1).every((e) => e.length === 8000));
  assert.equal(capEntries(["x".repeat(ISOLATE_CHARS + 5)])[0].length, ISOLATE_CHARS);
  assert.deepEqual(consoleLines(["| a\nb", "! c\nd", "e\nf"]), ["| a", "| b", "! c", "! d", "e", "f"]);
  // Capped again as lines, the count of console calls left out is carried through.
  const lines = capLines(consoleLines(capEntries(Array.from({ length: 250 }, (_, i) => `| ${i}\n${i}`))));
  assert.equal(lines.length, 200);
  assert.deepEqual(lines.slice(-2), ["… 200 more lines", "… 51 more console calls"]);
  assert.deepEqual(capLines(lines), lines, "capping again changes nothing");
});

describe("ABI versions", () => {
  test("this Hewn implements 2.9", () => assert.equal(ABI, "2.9"));

  test("a capability may need the same or an older minor, never a newer one or another major", () => {
    assert.equal(abiUnsupported("2.0", "2.0"), undefined);
    assert.equal(abiUnsupported("2.0", "2.3"), undefined);
    assert.equal(abiUnsupported("2.1", "2.0"), "needs Hewn ABI 2.1; this Hewn has 2.0");
    assert.equal(abiUnsupported("3.0", "2.0"), "needs Hewn ABI 3.0; this Hewn has 2.0");
    assert.equal(abiUnsupported("1.0", "2.0"), "needs Hewn ABI 1.0; this Hewn has 2.0");
    assert.match(abiUnsupported("2", "2.0")!, /not a version/);
  });

  test("a tile's saturation needs 2.4, and is 0–150", () => {
    assert.match(validateManifest(manifest({ saturation: 0 }), "x").join(), /"saturation" needs ABI 2\.4/);
    assert.deepEqual(validateManifest(manifest({ abi: "2.4", saturation: 0 }), "x"), []);
    assert.deepEqual(validateManifest(manifest({ abi: "2.4", saturation: 150 }), "x"), []);
    assert.notDeepEqual(validateManifest(manifest({ abi: "2.4", saturation: 151 }), "x"), []);
    assert.notDeepEqual(validateManifest(manifest({ abi: "2.4", saturation: 50.5 }), "x"), []);
  });

  test("source and the hub fields need 2.5", () => {
    const source = { id: "plant-log", name: "Plant Log", version: 7, hash: "a".repeat(64), from: "file" as const };
    assert.match(validateManifest(manifest({ abi: "2.4", source }), "x").join(), /"source" needs ABI 2\.5/);
    assert.deepEqual(validateManifest(manifest({ abi: "2.5", source }), "x"), []);
    assert.notDeepEqual(validateManifest(manifest({ abi: "2.5", source: { ...source, from: "somewhere" as "file" } }), "x"), []);
    const requires = { capabilities: [{ id: "sky-log", operations: ["get_night@1"], hub: "hewn/sky-log", minVersion: 2 }] };
    assert.match(validateManifest(manifest({ abi: "2.4", requires }), "x").join(), /"hub" and "minVersion" in requires\.capabilities needs ABI 2\.5/);
    assert.deepEqual(validateManifest(manifest({ abi: "2.5", requires }), "x"), []);
  });

  test("an entry named both optional and required counts as required; an optional one is asked for only once its tool offers it", () => {
    const m = manifest({ abi: "2.9", requires: { capabilities: [{ id: "a", operations: ["x@1", "y@1"], optional: true }, { id: "a", operations: ["x@1"] }, { id: "b", operations: ["z@1"] }] } });
    assert.deepEqual([...optionalGrants(m)], ["capability:a/y@1"]);
    assert.deepEqual(askedGrants(m, () => false), ["capability:a/x@1", "capability:b/z@1"]);
    assert.deepEqual(askedGrants(m, () => true), ["capability:a/x@1", "capability:a/y@1", "capability:b/z@1"]);
  });

  test("an optional tool needs 2.9", () => {
    const requires = { capabilities: [{ id: "reading-list", operations: ["list_books@1"], optional: true }] };
    assert.match(validateManifest(manifest({ abi: "2.8", requires }), "x").join(), /"optional" in requires\.capabilities needs ABI 2\.9/);
    assert.deepEqual(validateManifest(manifest({ abi: "2.9", requires }), "x"), []);
    assert.notDeepEqual(validateManifest(manifest({ abi: "2.9", requires: { capabilities: [{ ...requires.capabilities[0], optional: "yes" as unknown as boolean }] } }), "x"), []);
  });

  test("a manifest without abi needs 2.0", () => {
    assert.deepEqual(abiErrors(manifest(), "2.0"), []);
    assert.deepEqual(abiErrors(manifest({ abi: "2.1" }), "2.0"), ["needs Hewn ABI 2.1; this Hewn has 2.0"]);
  });

  test("using a feature from a newer minor than declared fails", () => {
    const features: AbiFeature[] = [{ name: '"kind"', since: "2.1", used: (m) => "kind" in m }];
    const withKind = { kind: "connection" as const };
    assert.deepEqual(abiErrors(manifest(withKind), "2.1", features), ['"kind" needs ABI 2.1, but the manifest declares 2.0 (no "abi"): set "abi": "2.1"']);
    assert.deepEqual(abiErrors(manifest({ ...withKind, abi: "2.0" }), "2.1", features), ['"kind" needs ABI 2.1, but the manifest declares 2.0: set "abi": "2.1"']);
    assert.deepEqual(abiErrors(manifest({ ...withKind, abi: "2.1" }), "2.1", features), []);
    assert.deepEqual(abiErrors(manifest({ abi: "2.0" }), "2.1", features), []);
  });
});

describe("ABI on install and run", () => {
  let t: ReturnType<typeof setup>;
  let dir: string;
  beforeEach(() => {
    t = setup();
    dir = mkdtempSync(join(tmpdir(), "hewn-abi-"));
    cpSync(SEED, dir, { recursive: true });
  });
  afterEach(() => {
    t.cleanup();
    rmSync(dir, { recursive: true, force: true });
  });

  const editManifest = (edit: (m: Record<string, unknown>) => void) => {
    const m = JSON.parse(readFileSync(join(dir, "capability.json"), "utf8"));
    edit(m);
    writeFileSync(join(dir, "capability.json"), JSON.stringify(m));
  };

  test("install refuses a capability that needs a newer ABI", async () => {
    editManifest((m) => (m.abi = "2.10"));
    const started = await t.platform.install(USER, { name: "Running Log", purpose: "p", builder: `copy:${dir}` });
    const result = await t.platform.settle(started.buildId);
    assert.equal(result.status, "failed");
    assert.match(result.log.join("\n"), /needs Hewn ABI 2\.10; this Hewn has 2\.9/);
  });

  test("an installed version that needs a newer ABI (Hewn downgraded) is not ready", async () => {
    await installFrom(t.platform, dir);
    const db = new DatabaseSync(t.home.db);
    const row = db.prepare("SELECT manifest FROM capability_versions WHERE capability_id = 'running-log'").get() as { manifest: string };
    db.prepare("UPDATE capability_versions SET manifest = ? WHERE capability_id = 'running-log'").run(JSON.stringify({ ...JSON.parse(row.manifest), abi: "2.10" }));
    db.close();
    // As the older Hewn starts on that data (a running one keeps the versions it has read).
    t.platform.close();
    t.platform = nodePlatform(t.home);
    const st = t.platform.readiness("running-log");
    assert.equal(st.ready, false);
    assert.equal(st.unsupportedAbi, "needs Hewn ABI 2.10; this Hewn has 2.9");
    assert.match(st.userAction!, /upgrade Hewn/);
    await assert.rejects(t.platform.invoke(t.claude, { capabilityId: "running-log", operation: "list_runs" }), /not ready/);
  });
});

describe("the db facade on the Node host", () => {
  test("a statement has at most 100 parameters, as on workerd, in SQLite's words (#161)", () => {
    const raw = new DatabaseSync(":memory:");
    const db = abiDb(raw);
    const select = (n: number, values = Array(n).fill(1)) => db.prepare(`SELECT ${Array(n).fill("?").join(", ")}`).all(...values);
    assert.equal(select(100).length, 1);
    assert.throws(() => select(101), /^Error: too many SQL variables: SQLITE_ERROR$/);
    // SQLite counts the statement's parameters, not the values passed.
    assert.throws(() => select(150, []), /too many SQL variables/);
    assert.deepEqual({ ...db.prepare("SELECT ?100 AS v").get(...Array(100).fill(7)) }, { v: 7 });
    assert.throws(() => db.prepare("SELECT ?101 AS v").get(7), /^Error: variable number must be between \?1 and \?100: SQLITE_ERROR$/);
    // A Date or an ArrayBuffer as the first value changes nothing.
    assert.throws(() => select(101, [new Date(), ...Array(100).fill(1)]), /too many SQL variables/);
    assert.equal(db.prepare("SELECT length(?) AS n").get(new Uint8Array(200))?.n, 200);
    // Named parameters count once each, however often they're used. (Binding them by an object is the Node host's
    // alone: workerd's facade passes values to sql.exec as they are.)
    const names = Array.from({ length: 101 }, (_, i) => `:v${i}`);
    assert.throws(() => db.prepare(`SELECT ${names.join(", ")}`).get(), /too many SQL variables/);
    assert.equal(db.prepare(`SELECT ${names.slice(0, 100).join(", ")}, :v0, :v99`).all().length, 1);
    assert.throws(() => db.prepare(`SELECT ${names.slice(0, 100).join(", ")}, @v0`).get(), /too many SQL variables/, "@v0 isn't :v0");
    raw.close();
  });

  test("parameters counted as SQLite counts them: its tokenizer's names, suffixes and words; strings, comments and later statements left out", () => {
    // SQLite 3.51.0's own counts (sqlite3_bind_parameter_count, read through Python's sqlite3), the version workerd has.
    const sqlite: [string, number][] = [
      ["SELECT price$usd, ? FROM t", 1],
      ["SELECT 1 AS a$b", 0],
      ["SELECT :a$b", 1],
      ["SELECT :$a, $a", 2],
      ["SELECT $a::b", 1],
      ["SELECT :a::b", 1],
      ["SELECT $a(?)", 1],
      ["SELECT $a(1), $a(2)", 2],
      ["SELECT #a", 1],
      ["SELECT ?3, ?", 4],
      ["SELECT ?, :c, :c, ?", 3],
      ["SELECT '?', X'00', \"price$usd\" -- ?\n, ? FROM t", 1],
      ["SELECT [a] /* ?9 */, ? FROM t", 1],
      ["SELECT ?0001", 1],
      ["SELECT :é, :é", 1],
      ["SELECT @a, :a, $a, #a", 4],
      ["SELECT '?', \"?x\", `:y`, [@z], 'it''s ?' -- ?\n/* ?999 */ FROM t WHERE a = ? AND b = ?3 AND c = :c AND d = :c AND e = ?", 5],
    ];
    for (const [sql, n] of sqlite) assert.equal(sqlParams(sql).count, n, sql);
    // node:sqlite prepares the first statement only: the rest isn't counted (never more than workerd).
    assert.equal(sqlParams("SELECT ?; SELECT ?, ?").count, 1);
    assert.deepEqual(sqlParams("SELECT $a, @b, :c, ?10, ?"), { count: 11, numbered: 10 });
    // A column named with a $ is a word, not a parameter: 100 ? after it still go.
    const raw = new DatabaseSync(":memory:");
    raw.exec("CREATE TABLE t (price$usd)");
    assert.deepEqual(abiDb(raw).prepare(`SELECT price$usd, ${Array(100).fill("?").join(", ")} FROM t`).all(...Array(100).fill(1)), []);
    raw.close();
  });

  test("a tool's call past it fails on the Node host as on workerd", async () => {
    const t = setup();
    try {
      const dir = mkdtempSync(join(tmpdir(), "hewn-params-"));
      cpSync(SEED, dir, { recursive: true });
      editJson(join(dir, "capability.json"), (m) => {
        m.id = "params";
        m.name = "Params";
        m.operations.push({ name: "many", description: "many", version: 1, sideEffect: "read", inputSchema: { type: "object", additionalProperties: false, properties: { n: { type: "integer", minimum: 1, maximum: 200 } } }, outputSchema: { type: "object" } });
      });
      writeFileSync(join(dir, "src", "index.ts"), readFileSync(join(dir, "src", "index.ts"), "utf8").replace("export const operations = {", 'export const operations = {\n  "many@1"(input: { n: number }, { db }: any) {\n    return db.prepare(`SELECT ${Array(input.n).fill("?").join(", ")}`).get(...Array(input.n).fill(1));\n  },'));
      await installFrom(t.platform, dir);
      assert.ok(await t.platform.invoke(USER, { capabilityId: "params", operation: "many", input: { n: 100 } }));
      await assert.rejects(t.platform.invoke(USER, { capabilityId: "params", operation: "many", input: { n: 101 } }), /many@1 failed: too many SQL variables: SQLITE_ERROR/);
      rmSync(dir, { recursive: true, force: true });
    } finally {
      t.cleanup();
    }
  });
});
