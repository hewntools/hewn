// SPDX-License-Identifier: AGPL-3.0-or-later
// A statement takes at most 100 bound parameters on the real workerd host (Durable Object SQL): one past it fails with a
// sentence that says it's the tool's code, not its data; many rows go in one per statement or in chunks.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { startTestHost, type TestHost } from "./workerd-helpers.ts";

/** A tool that inserts `rows` rows of two columns: in one statement, one statement per row, or in chunks. */
const BULK = `
type Db = { exec(sql: string): void; prepare(sql: string): { run(...p: unknown[]): unknown; get(...p: unknown[]): any }; transaction<T>(fn: () => T): T };
const insertAll = (db: Db, rows: number, per: number) => {
  for (let at = 0; at < rows; at += per) {
    const n = Math.min(per, rows - at);
    const values = Array.from({ length: n }, (_, i) => [at + i, "row " + (at + i)]).flat();
    db.prepare("INSERT INTO rows (n, label) VALUES " + Array(n).fill("(?, ?)").join(", ")).run(...values);
  }
};
export const operations = {
  "insert@1"(input: { rows: number; per?: number; then?: number; atomic?: boolean }, { db }: { db: Db }) {
    const run = () => {
      insertAll(db, input.rows, input.per ?? input.rows);
      if (input.then) insertAll(db, input.then, input.then);
    };
    if (input.atomic) db.transaction(run);
    else run();
    return db.prepare("SELECT COUNT(*) AS rows FROM rows").get();
  },
  "count@1"(_: unknown, { db }: { db: Db }) {
    return db.prepare("SELECT COUNT(*) AS rows FROM rows").get();
  },
  "clear@1"(_: unknown, { db }: { db: Db }) {
    db.exec("DELETE FROM rows");
    return {};
  },
};
`;

const op = (name: string, sideEffect: string, properties: Record<string, unknown> = {}) => ({
  name,
  description: name,
  version: 1,
  sideEffect,
  inputSchema: { type: "object", additionalProperties: false, properties },
  outputSchema: { type: "object" },
});

function toolDir(root: string): string {
  const dir = join(root, "bulk");
  for (const d of ["src", "migrations", "tests"]) mkdirSync(join(dir, d), { recursive: true });
  const insert = { rows: { type: "integer", minimum: 1 }, per: { type: "integer", minimum: 1 }, then: { type: "integer", minimum: 1 }, atomic: { type: "boolean" } };
  writeFileSync(
    join(dir, "capability.json"),
    JSON.stringify({ id: "bulk", name: "Bulk", purpose: "Stores rows.", description: "Stores many rows at once.", abi: "2.0", operations: [op("insert", "write", insert), op("count", "read"), op("clear", "write")] }, null, 2),
  );
  writeFileSync(join(dir, "migrations", "001_init.sql"), "CREATE TABLE rows (id INTEGER PRIMARY KEY, n INTEGER NOT NULL, label TEXT NOT NULL);\n");
  writeFileSync(join(dir, "src", "index.ts"), BULK);
  writeFileSync(join(dir, "tests", "cases.json"), JSON.stringify([{ name: "count", operation: "count", input: {}, expect: { rows: 0 } }]));
  return dir;
}

describe("a statement takes at most 100 bound parameters (workerd)", () => {
  let h: TestHost;
  let dirs: string;
  const insert = (input: { rows: number; per?: number; then?: number; atomic?: boolean }) => h.invoke("bulk", "insert", input).then((r) => r.result as { rows: number });
  const count = () => h.invoke("bulk", "count").then((r) => (r.result as { rows: number }).rows);
  const failure = (p: Promise<unknown>) => p.then(() => "", (e: Error) => e.message);

  before(async () => {
    h = await startTestHost();
    dirs = mkdtempSync(join(tmpdir(), "hewn-sqlvars-"));
    const build = await h.sv.admin("install", { name: "Bulk", purpose: "rows", dir: toolDir(dirs), wait: true });
    assert.equal(build.status, "promoted", build.log.join("\n"));
  });
  after(async () => {
    await h?.stop();
    rmSync(dirs, { recursive: true, force: true });
  });

  test("100 values in one statement go in; 102 fail with a sentence, not SQLite's words", async () => {
    assert.equal((await insert({ rows: 50 })).rows, 50);
    const refused = await failure(insert({ rows: 51 }));
    assert.equal(refused, "Bulk tried to use too many values in one step (at most 100 per SQL statement), so it couldn't finish. That's a fault in Bulk's code, not in its data.");
    assert.doesNotMatch(refused, /SQLITE|offset/);
    assert.equal(await count(), 50);
    // The owner's log says it too.
    const lines = (await h.sv.admin("logs", { capabilityId: "bulk", n: 50 })).lines as string[];
    assert.ok(lines.some((l) => /ERROR operation_failed: Bulk tried to use too many values in one step/.test(l)), lines.join("\n"));
    await h.invoke("bulk", "clear");
  });

  test("many rows: one statement each, or in chunks under the limit, inside one transaction", async () => {
    assert.equal((await insert({ rows: 2414, per: 1, atomic: true })).rows, 2414);
    await h.invoke("bulk", "clear");
    assert.equal((await insert({ rows: 2414, per: 50, atomic: true })).rows, 2414);
    await h.invoke("bulk", "clear");
  });

  test("a call that fails after some writes keeps them, unless they were in one transaction", async () => {
    // 50 rows, then 51 in one statement: the first goes in, the second fails.
    assert.match(await failure(insert({ rows: 50, then: 51 })), /too many values in one step/);
    assert.equal(await count(), 50);
    await h.invoke("bulk", "clear");
    assert.match(await failure(insert({ rows: 50, then: 51, atomic: true })), /too many values in one step/);
    assert.equal(await count(), 0);
  });
});
