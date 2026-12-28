// SPDX-License-Identifier: AGPL-3.0-or-later
// Remove sample data (#667, ABI 2.9): the manifest's `sampleData`, and the checks a version with sample data passes.

import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { bytes } from "@hewntools/core/files.ts";
import { type CapabilityManifest, validateManifest } from "@hewntools/core/manifest.ts";
import { editJson, FIXTURES, installFrom, setup } from "./helpers.ts";
import { startTestHost } from "./workerd-helpers.ts";

const KID_QUOTES = resolve(import.meta.dirname, "../seeds/kid-quotes");

const op = (name: string, sideEffect: string, extra: Record<string, unknown> = {}) => ({
  name,
  version: 1,
  description: "x",
  sideEffect,
  inputSchema: { type: "object", properties: {} },
  outputSchema: { type: "object" },
  ...extra,
});
const rows = { type: "object", required: ["rows"], properties: { rows: { type: "integer", minimum: 0 } } };
const removed = { type: "object", required: ["removed"], properties: { removed: { type: "integer", minimum: 0 } } };
const manifest = (ops: unknown[], abi = "2.9") =>
  ({ id: "x", name: "X", purpose: "x", abi, sampleData: { count: "count@1", remove: "remove@1" }, operations: ops }) as unknown as CapabilityManifest;

describe("sampleData in the manifest", () => {
  test("a count that reads { rows } and a destructive remove that gives { removed } pass", () => {
    assert.deepEqual(validateManifest(manifest([op("count", "read", { outputSchema: rows }), op("remove", "destructive", { outputSchema: removed })]), "x"), []);
  });

  test("it needs ABI 2.9", () => {
    const errs = validateManifest(manifest([op("count", "read", { outputSchema: rows }), op("remove", "destructive", { outputSchema: removed })], "2.8"), "x");
    assert.deepEqual(errs, ['"sampleData" needs ABI 2.9, but the manifest declares 2.8: set "abi": "2.9"']);
  });

  test("each operation is declared, with the side effect, input and output it needs", () => {
    const errs = (ops: unknown[]) => validateManifest(manifest(ops), "x").join("\n");
    assert.match(errs([op("remove", "destructive", { outputSchema: removed })]), /sampleData\.count: operation count@1 is not declared/);
    assert.match(errs([op("count", "read", { outputSchema: rows })]), /sampleData\.remove: operation remove@1 is not declared/);
    assert.match(errs([op("count", "write", { outputSchema: rows }), op("remove", "destructive", { outputSchema: removed })]), /sampleData\.count: count@1 must be a read operation/);
    assert.match(errs([op("count", "read", { outputSchema: rows }), op("remove", "write", { outputSchema: removed })]), /sampleData\.remove: remove@1 deletes rows, so it must be a destructive operation/);
    const required = { inputSchema: { type: "object", required: ["id"], properties: { id: { type: "integer" } } } };
    assert.match(errs([op("count", "read", { outputSchema: rows, ...required }), op("remove", "destructive", { outputSchema: removed })]), /sampleData\.count: count@1 must not require input/);
    assert.match(errs([op("count", "read", { outputSchema: rows }), op("remove", "destructive", { outputSchema: removed, ...required })]), /sampleData\.remove: remove@1 must not require input/);
    assert.match(errs([op("count", "read"), op("remove", "destructive", { outputSchema: removed })]), /sampleData\.count: count@1 output must match \{ rows: integer \}/);
    assert.match(errs([op("count", "read", { outputSchema: rows }), op("remove", "destructive")]), /sampleData\.remove: remove@1 output must match \{ removed: integer \}/);
  });
});

/** Every file under `dir`, as a submit takes them. */
const filesOf = (dir: string, rel = ""): Record<string, Uint8Array> =>
  Object.assign(
    {},
    ...readdirSync(join(dir, rel)).map((f) => {
      const path = rel ? `${rel}/${f}` : f;
      return statSync(join(dir, path)).isDirectory() ? filesOf(dir, path) : { [path]: bytes(readFileSync(join(dir, path), "utf8")) };
    }),
  );

describe("a version with sample data", () => {
  let t: ReturnType<typeof setup>;
  let dir: string;
  beforeEach(() => {
    t = setup();
    dir = mkdtempSync(join(tmpdir(), "hewn-sample-"));
    cpSync(KID_QUOTES, dir, { recursive: true });
    rmSync(join(dir, ".hub"), { recursive: true }); // the shelf's own files, not the tool's
  });
  afterEach(() => {
    t.cleanup();
    rmSync(dir, { recursive: true, force: true });
  });
  const submit = async () => t.platform.settle((await t.platform.submit(USER, { files: filesOf(dir), builder: "submitted", request: "Kid quotes" })).buildId);

  test("Kid Quotes as it is passes", async () => {
    const b = await submit();
    assert.equal(b.status, "promoted", b.log.join("\n"));
  });

  test("from ABI 2.9, sample data that adds rows needs sampleData", async () => {
    editJson(join(dir, "capability.json"), (m) => {
      delete m.sampleData;
    });
    const b = await submit();
    assert.equal(b.status, "failed");
    assert.match(b.log.join("\n"), /sample\/calls\.json adds rows, without "sampleData": from ABI 2\.9 a tool marks the rows its sample data adds/);
  });

  test("from ABI 2.9, sample data that only changes the rows its migrations wrote needs no sampleData", async () => {
    // UI Counter's migration writes its one row; its sample data adds three to it, and no row.
    const counter = mkdtempSync(join(tmpdir(), "hewn-sample-counter-"));
    cpSync(join(FIXTURES, "ui-counter"), counter, { recursive: true });
    editJson(join(counter, "capability.json"), (m) => {
      m.abi = "2.9";
    });
    const b = await t.platform.settle((await t.platform.submit(USER, { files: filesOf(counter), builder: "submitted", request: "UI Counter" })).buildId);
    rmSync(counter, { recursive: true, force: true });
    assert.equal(b.status, "promoted", b.log.join("\n"));
  });

  test("a count that finds none of the sample's rows fails: the rows weren't marked", async () => {
    // ctx.sample never read: nothing is marked.
    const src = join(dir, "src/index.ts");
    writeFileSync(src, readFileSync(src, "utf8").replaceAll("ctx.sample", "undefined"));
    const b = await submit();
    assert.equal(b.status, "failed");
    assert.match(b.log.join("\n"), /sample_rows@1 counts no rows after the sample data replayed: write ctx\.sample \(true on its calls\) into the rows they add/);
  });

  test("a removal that deletes another number than the count fails: the confirm names the count", async () => {
    const src = join(dir, "src/index.ts");
    const code = readFileSync(src, "utf8");
    const all = 'db.prepare("DELETE FROM quotes WHERE sample = 1").run();';
    assert.ok(code.includes(all));
    writeFileSync(src, code.replace(all, 'db.prepare("DELETE FROM quotes WHERE sample = 1 AND id > 1").run();'));
    const b = await submit();
    assert.equal(b.status, "failed");
    assert.match(b.log.join("\n"), /remove_sample_data@1 removed \d+ rows after the sample data, but sample_rows@1 counted 7: the count is what the removal deletes/);
  });
  test("a removal that deletes the owner's own rows too fails, though it counts right on the sample alone (#776)", async () => {
    const src = join(dir, "src/index.ts");
    const code = readFileSync(src, "utf8");
    const marked = 'db.prepare("DELETE FROM quotes WHERE sample = 1").run();';
    assert.ok(code.includes(marked));
    // The owner's quotes of a sample kid go too: the app's own cases have no sample kid, so only this check sees it.
    writeFileSync(src, code.replace(marked, 'db.prepare("DELETE FROM quotes WHERE sample = 1 OR kid_id IN (SELECT id FROM kids WHERE sample = 1)").run();'));
    const b = await submit();
    assert.equal(b.status, "failed");
    assert.match(b.log.join("\n"), /remove_sample_data@1 deleted rows the owner added: after add_quote ran without ctx\.sample, quotes \(1 added, 0 left\): it may delete only rows written with ctx\.sample/);
  });
});

test("Gift Ideas: a sample occasion changed by hand is the owner's, so Remove sample data keeps it (#843)", async () => {
  const t = setup({ modelFetch: async () => new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } }) });
  try {
    await t.platform.setModelKey(USER, "anthropic", "sk-ant-test-key");
    t.platform.setModelSettings(USER, { provider: "anthropic", tiers: { anthropic: { light: "test-light", standard: "test-std" } }, prices: { "anthropic/test-light": { input: 1, output: 5 }, "anthropic/test-std": { input: 1, output: 5 } } } as never);
    await installFrom(t.platform, resolve(import.meta.dirname, "../seeds/gift-ideas"));
    t.platform.approveGrants(USER, "gift-ideas");
    await (t.platform as any).d.sharing.replaySample("gift-ideas", "user");
    const call = async (operation: string, input: unknown) => (await t.platform.invoke(USER, { capabilityId: "gift-ideas", operation, input }) as any).result;
    const before = (await call("sample_rows", {})).rows;
    const shared = (await call("list_people", {})).occasions.find((o: any) => o.name === "Wedding anniversary");
    assert.ok(shared, "the sample has a shared occasion");
    await call("update_occasion", { id: shared.id, name: "Our anniversary" });
    assert.equal((await call("sample_rows", {})).rows, before - 1, "the changed occasion is no longer counted as sample data");
    await call("remove_sample_data", {});
    assert.deepEqual((await call("list_people", {})).occasions.map((o: any) => o.name), ["Our anniversary"]);
  } finally {
    t.cleanup();
  }
});

test("on the workerd host too: validation counts and removes on a copy, and Start over with sample data marks the rows", async () => {
  const h = await startTestHost();
  const dir = mkdtempSync(join(tmpdir(), "hewn-sample-"));
  try {
    cpSync(KID_QUOTES, dir, { recursive: true });
    rmSync(join(dir, ".hub"), { recursive: true });
    const b = await h.sv.admin("install", { name: "Kid Quotes", purpose: "x", dir, wait: true });
    assert.equal(b.status, "promoted", b.log.join("\n"));
    assert.match(b.log.join("\n"), /sample data replays/);
    await h.sv.admin("start-over", { capabilityId: "kid-quotes", confirm: "kid-quotes", sample: true });
    assert.deepEqual((await h.sv.admin("invoke", { capabilityId: "kid-quotes", operation: "sample_rows", input: {} })).result, { rows: 7 });
    assert.deepEqual((await h.sv.admin("invoke", { capabilityId: "kid-quotes", operation: "remove_sample_data", input: {} })).result, { removed: 7, quotes: 5, kids: 2 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
    await h.stop();
  }
});
