// SPDX-License-Identifier: AGPL-3.0-or-later
// A statement takes at most 100 bound parameters on the real workerd host (Durable Object SQL): one past it fails with a
// sentence that says it's the tool's code, not its data; many rows go in one per statement or in chunks. Hewn's own
// statements stay under it: a call log read 100 at a time, a tool with 150 builds deleted for good.
import assert from "node:assert/strict";
import { request } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { parse, startTestHost, type TestHost } from "./workerd-helpers.ts";

/** A tool that inserts `rows` rows of two columns: in one statement, one statement per row, or in chunks. */
const BULK = `
type Db = { exec(sql: string): void; prepare(sql: string): { run(...p: unknown[]): unknown; get(...p: unknown[]): any; all(...p: unknown[]): any[] }; transaction<T>(fn: () => T): T };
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
  "q@1"(input: { sql: string; values?: unknown[] }, { db }: { db: Db }) {
    return { rows: db.prepare(input.sql).all(...(input.values ?? [])) };
  },
  "fail@1"(input: { text: string }) {
    throw new Error(input.text);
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
    JSON.stringify({ id: "bulk", name: "Bulk", purpose: "Stores rows.", description: "Stores many rows at once.", abi: "2.0", operations: [op("insert", "write", insert), op("count", "read"), op("clear", "write"), op("q", "write", { sql: { type: "string" }, values: { type: "array" } }), op("fail", "write", { text: { type: "string" } })] }, null, 2),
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
  const q = (sql: string, values: unknown[] = []) => h.invoke("bulk", "q", { sql, values }).then((r) => r.result as { rows: Record<string, unknown>[] });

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

  test("100 values in one statement go in; 101 fail with a sentence, not SQLite's words", async () => {
    assert.equal((await insert({ rows: 50 })).rows, 50);
    const refused = await failure(insert({ rows: 51 }));
    assert.equal(refused, "Bulk tried to use too many values in one step (at most 100 per SQL statement), so it couldn't finish. That's a fault in Bulk's code, not in its data.");
    assert.equal(await count(), 50);
    // The owner's log says it too.
    const lines = (await h.sv.admin("logs", { capabilityId: "bulk", n: 50 })).lines as string[];
    assert.ok(lines.some((l) => /ERROR operation_failed: Bulk tried to use too many values in one step/.test(l)), lines.join("\n"));
    await h.invoke("bulk", "clear");
    const select = (n: number) => q(`SELECT ${Array(n).fill("?").join(", ")}`, Array(n).fill(1));
    assert.equal((await select(100)).rows.length, 1);
    assert.match(await failure(select(101)), /^Bulk tried to use too many values in one step/);
  });

  test("a ?NNN past 100 is the same limit in SQLite's other words; another SQLite error, or a tool's own text, stays as it is", async () => {
    assert.deepEqual((await q("SELECT ?100 AS v", Array(100).fill(7))).rows, [{ v: 7 }]);
    assert.match(await failure(q("SELECT ?101 AS v", [7])), /^Bulk tried to use too many values in one step/);
    assert.match(await failure(q("SELECT * FROM nope")), /^q@1 failed: no such table: nope/);
    assert.equal(await failure(h.invoke("bulk", "fail", { text: "the import hit too many SQL variables at offset 1: SQLITE_ERROR" })), "fail@1 failed: the import hit too many SQL variables at offset 1: SQLITE_ERROR");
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

  test("Hewn's own statements stay under it: a call log read 100 at a time", async () => {
    for (let i = 0; i < 101; i++) await h.invoke("bulk", "count");
    const agent = await h.agent("claude-code", ["discover", "invoke"]);
    const r: any = await agent.callTool({ name: "capabilities_logs", arguments: { capabilityId: "bulk", n: 100 } });
    assert.equal(r.isError, undefined, JSON.stringify(r).slice(0, 500));
    const entries = parse(r).entries as { at: string }[];
    assert.equal(entries.length, 100);
    assert.deepEqual(entries.map((e) => e.at), [...entries.map((e) => e.at)].sort().reverse(), "newest first");
  });

  test("Hewn's own statements stay under it: a tool with 150 builds and an attachment, deleted for good", { timeout: 300_000 }, async () => {
    const web = await webPost(h);
    const att = await web("/api/attachments", { session: "s-1", kind: "file", name: "rows.csv", mediaType: "text/csv", data: Buffer.from("n,label\n1,a\n").toString("base64") });
    const first = await web("/api/capabilities/bulk/modify", { request: "one more column", conversation: [{ role: "user", content: "like this file", attachments: [{ ref: att.ref }] }] });
    for (let i = 0; i < 300 && !["promoted", "failed", "cancelled"].includes((await h.sv.admin("call", { method: "getBuild", args: [first.buildId] })).result.status); i++) await new Promise((r) => setTimeout(r, 200));
    // Each fails at once (no builder script): a build all the same.
    for (let i = 0; i < 149; i++) await h.sv.admin("modify", { capabilityId: "bulk", request: `change ${i}`, wait: true });
    await h.sv.admin("call", { method: "archive", args: ["bulk"] });
    await h.sv.admin("purge", { capabilityId: "bulk", confirm: "bulk" });
    assert.equal((await h.sv.admin("call", { method: "archived", args: [] })).result.some((c: { id: string }) => c.id === "bulk"), false);
    await assert.rejects(web(`/api/attachments/${att.ref}`, undefined), /HTTP 404/, "its attachment went with it");
  });
});

/** POST as the signed-in owner on the web API, with a JSON body. */
async function webPost(h: TestHost): Promise<(path: string, body: unknown) => Promise<any>> {
  const send = (path: string, cookie: string, body?: unknown) =>
    new Promise<{ status: number; headers: Record<string, any>; body: string }>((ok, fail) => {
      const data = body === undefined ? undefined : JSON.stringify(body);
      const r = request({ host: "127.0.0.1", port: h.port, method: data ? "POST" : "GET", path, headers: { host: `hewn.localhost:${h.port}`, "x-hewn-ui": "1", ...(cookie ? { cookie } : {}), ...(data ? { "content-type": "application/json" } : {}) } }, (m) => {
        let text = "";
        m.on("data", (d) => (text += d));
        m.on("end", () => ok({ status: m.statusCode!, headers: m.headers, body: text }));
      });
      r.on("error", fail);
      r.end(data);
    });
  const { ticket } = await h.sv.admin("web-ticket");
  const cookie = String((await send(`/auth?ticket=${ticket}`, "")).headers["set-cookie"]).split(";")[0];
  return async (path, body) => {
    const r = await send(path, cookie, body);
    if (r.status !== 200) throw new Error(`${path}: HTTP ${r.status} ${r.body}`);
    return JSON.parse(r.body);
  };
}
