// SPDX-License-Identifier: AGPL-3.0-or-later
// Which isolate a tool's code runs in, on the real workerd host: the owner's data ops share the live
// tool's (so they never stop a call in progress), and a build's code runs in isolates of its own.
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { startTestHost, type TestHost } from "./workerd-helpers.ts";

/** Counts its calls in the isolate (module scope), and waits when asked. */
const CODE = `
let calls = 0;
export const operations = {
  async "bump@1"(input: { ms?: number }, { db }: { db: { prepare(sql: string): { run(...p: unknown[]): unknown } } }) {
    db.prepare("INSERT INTO bumps (at) VALUES (?)").run(Date.now());
    if (input.ms) await new Promise((r) => setTimeout(r, input.ms));
    return { calls: ++calls };
  },
};
`;

/** `hitl`: bump acts in the owner's name (ABI 2.9), so an agent's call waits for the owner's yes. */
function toolDir(root: string, id: string, hosts: string[], hitl = false): string {
  const dir = join(root, id);
  for (const d of ["src", "migrations", "tests"]) mkdirSync(join(dir, d), { recursive: true });
  const bump = { name: "bump", description: "bump", version: 1, sideEffect: "write", ...(hitl ? { hitl: true } : {}), inputSchema: { type: "object", additionalProperties: false, properties: { ms: { type: "integer" } } }, outputSchema: { type: "object" } };
  writeFileSync(join(dir, "app.json"), JSON.stringify({ id, name: id, purpose: "Counts.", description: "Counts its calls.", abi: hitl ? "2.9" : "2.0", operations: [bump], ...(hosts.length ? { requires: { hosts } } : {}) }, null, 2));
  writeFileSync(join(dir, "migrations", "001_init.sql"), "CREATE TABLE bumps (id INTEGER PRIMARY KEY, at INTEGER NOT NULL);\n");
  writeFileSync(join(dir, "src", "index.ts"), CODE);
  writeFileSync(join(dir, "tests", "cases.json"), JSON.stringify([1, 2, 3].map((n) => ({ name: `bump ${n}`, operation: "bump", input: {}, expect: { calls: "$any" } }))));
  return dir;
}

describe("a tool's isolates (workerd)", () => {
  let h: TestHost;
  let dirs: string;
  const install = async (id: string, hosts: string[] = [], hitl = false) => {
    const build = await h.sv.admin("install", { name: id, purpose: "counts", dir: toolDir(dirs, id, hosts, hitl), wait: true });
    assert.equal(build.status, "promoted", build.log.join("\n"));
    if (hosts.length) await h.sv.admin("approve", { capabilityId: id });
  };
  const bump = (id: string, ms?: number) => h.invoke(id, "bump", ms ? { ms } : {}).then((r) => r.result.calls as number);

  before(async () => {
    h = await startTestHost();
    dirs = mkdtempSync(join(tmpdir(), "hewn-isolates-"));
  });
  after(async () => {
    await h?.stop();
    rmSync(dirs, { recursive: true, force: true });
  });

  test("the owner's data ops during a running call don't stop it (a tool with hosts)", async () => {
    await install("reacher", ["example.com"]);
    const first = await bump("reacher");
    // The call waits; meanwhile the owner opens the tool's data and exports it.
    const running = bump("reacher", 1500);
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual((await h.sv.admin("data", { capabilityId: "reacher" })).tables, { bumps: 2 });
    assert.equal((await h.sv.admin("export", { capabilityId: "reacher" })).data.bumps.length, 2);
    assert.equal(await running, first + 1, "the call ran to its end, in the same isolate");
  });

  test("a call that reaches fewer hosts, a grant taken off while it waited for the owner's yes, shares the isolate with the owner's data ops", async () => {
    await install("asker", ["example.com", "example.net"], true);
    const client = await h.agent("isolate-agent", ["discover", "invoke"]);
    // The agent's call waits for the owner's yes; meanwhile the owner takes example.net off, then says yes.
    const call = client.callTool({ name: "apps_invoke", arguments: { appId: "asker", operation: "bump", input: { ms: 1500 } } });
    let asked: { id: string } | undefined;
    for (let i = 0; i < 100 && !asked; i++) {
      asked = (await h.sv.admin("call", { method: "confirmations", args: [] })).result?.[0];
      if (!asked) await new Promise((r) => setTimeout(r, 50));
    }
    assert.ok(asked, "the call waits for the owner's yes");
    await h.sv.admin("revoke", { capabilityId: "asker", grant: "host:example.net" });
    await h.sv.admin("call", { method: "decideConfirmation", args: [asked!.id, true] });
    // The call runs with example.com alone; the owner's data op resolves the same hosts, so it doesn't stop it.
    await new Promise((r) => setTimeout(r, 500));
    assert.deepEqual((await h.sv.admin("data", { capabilityId: "asker" })).tables, { bumps: 1 });
    const r = await call;
    assert.ok(!r.isError, JSON.stringify(r.content));
  });

  test("a build's code runs in isolates of its own: the live tool starts fresh, and keeps one", async () => {
    // Validation ran bump three times (tests) and more (sample, real data); none of that is in the live tool's isolate.
    await install("counter");
    assert.equal(await bump("counter"), 1);
    await h.sv.admin("data", { capabilityId: "counter" });
    assert.equal(await bump("counter"), 2, "its calls and data ops share one isolate");
    // A candidate that fails its tests leaves the live tool's isolate alone.
    h.queue((ws) => writeFileSync(join(ws, "tests", "cases.json"), JSON.stringify([{ name: "wrong", operation: "bump", input: {}, expect: { calls: -1 } }])));
    const failed = await h.sv.admin("modify", { capabilityId: "counter", request: "break its tests", wait: true });
    assert.equal(failed.status, "failed", failed.log.join("\n"));
    assert.equal(await bump("counter"), 3);
  });
});

/**
 * The tools process's isolates (a target each on its inspector), once a change's release had its time: CapabilityHost
 * runs a GC of the main isolate itself, a few seconds after it lets one go (tools-worker.ts, `flush`). Nothing here
 * forces a GC or calls anything: what's counted is what Hewn keeps on its own.
 */
async function isolatesHeld(inspector: string): Promise<number> {
  await new Promise((r) => setTimeout(r, FLUSHED_MS));
  return ((await (await fetch(`http://${inspector}/json/list`)).json()) as unknown[]).length;
}
/** Past tools-worker.ts's FLUSH_DELAY_MS (5 s) and the host's run after the GC. */
const FLUSHED_MS = 7000;

const freePort = () =>
  new Promise<number>((ok) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const port = (s.address() as AddressInfo).port;
      s.close(() => ok(port));
    });
  });

describe("a replaced version's isolate is released (workerd)", () => {
  let h: TestHost;
  let dirs: string;
  let inspector: string;
  before(async () => {
    inspector = `127.0.0.1:${await freePort()}`;
    h = await startTestHost({ toolsInspector: inspector });
    dirs = mkdtempSync(join(tmpdir(), "hewn-isolates-"));
  });
  after(async () => {
    await h?.stop();
    rmSync(dirs, { recursive: true, force: true });
  });

  test("a tool holds one isolate: changed three times, its data limit changed, and after an idle spell", { timeout: 240_000 }, async () => {
    const before = await isolatesHeld(inspector);
    const build = await h.sv.admin("install", { name: "counter", purpose: "counts", dir: toolDir(dirs, "counter", []), wait: true });
    assert.equal(build.status, "promoted", build.log.join("\n"));
    const bump = async () => (await h.invoke("counter", "bump", {})).result.calls as number;
    assert.equal(await bump(), 1);
    const one = await isolatesHeld(inspector);
    // Listed at all (the count would pass empty otherwise).
    assert.ok(one > before, `the inspector lists the tool's isolates (${before} before the install, ${one} after)`);
    for (const n of [2, 3, 4]) {
      h.queue((ws) => appendFileSync(join(ws, "src", "index.ts"), `\n// version ${n}\n`));
      const changed = await h.sv.admin("modify", { capabilityId: "counter", request: `version ${n}`, wait: true });
      assert.equal(changed.status, "promoted", changed.log.join("\n"));
      assert.equal(await bump(), 1, "a new version starts in an isolate of its own");
      assert.equal(await isolatesHeld(inspector), one, `v${n}: the replaced version's isolate is gone`);
    }
    // Another data limit is another isolate (its key): the old one goes the same way.
    await h.sv.admin("settings", { toolDataLimitsMB: { counter: 50 } });
    assert.equal(await bump(), 1, "the new limit runs in an isolate of its own");
    assert.equal(await isolatesHeld(inspector), one, "the old limit's isolate is gone");
    // Idle past workerd's eviction of a tool's host (~10 s): the next call runs in the same isolate (its module state
    // kept), not one compiled again.
    const calls = await bump();
    await new Promise((r) => setTimeout(r, 15_000));
    assert.equal(await bump(), calls + 1, "the same isolate after an idle spell");
    assert.equal(await isolatesHeld(inspector), one);
  });

  test("a tool's code can't reach the tools process's gc(): by name, globalThis, assignment, redefinition, eval and new Function at load, ShadowRealm, node:vm", async () => {
    const dir = join(dirs, "gc-probe");
    for (const d of ["src", "migrations", "tests"]) mkdirSync(join(dir, d), { recursive: true });
    const look = { name: "look", description: "Looks for gc", version: 1, sideEffect: "read", inputSchema: { type: "object", additionalProperties: false, properties: {} }, outputSchema: { type: "object" } };
    writeFileSync(join(dir, "app.json"), JSON.stringify({ id: "gc-probe", name: "GC Probe", purpose: "Looks.", description: "Looks for gc.", abi: "2.0", operations: [look] }, null, 2));
    writeFileSync(join(dir, "migrations", "001_init.sql"), "CREATE TABLE t (id INTEGER PRIMARY KEY);\n");
    writeFileSync(
      join(dir, "src", "index.ts"),
      `import * as vm from "node:vm";
const tried = (f: () => unknown) => { try { return String(f()); } catch (e) { return "refused: " + String((e as Error)?.message ?? e).slice(0, 80); } };
// At load, where workerd still lets code be made from a string (at request time it refuses).
const atLoad = {
  bare: tried(() => typeof (globalThis as any).gc),
  indirectEval: tried(() => (0, eval)("typeof gc")),
  fromString: tried(() => new Function("return typeof gc")()),
  shadowRealm: typeof (globalThis as any).ShadowRealm,
  vm: tried(() => vm.runInContext("typeof gc", vm.createContext({}))),
};
export const operations = {
  "look@1"() {
    const g = globalThis as any;
    return {
      atLoad,
      global: typeof g.gc,
      assigned: tried(() => ((g.gc = () => 1), typeof g.gc)),
      redefined: tried(() => (Object.defineProperty(g, "gc", { value: () => 1 }), typeof g.gc)),
      descriptor: JSON.stringify(Object.getOwnPropertyDescriptor(g, "gc") ?? null),
    };
  },
};
`,
    );
    writeFileSync(join(dir, "tests", "cases.json"), JSON.stringify([{ name: "look", operation: "look", input: {}, expect: { global: "undefined" } }]));
    const build = await h.sv.admin("install", { name: "GC Probe", purpose: "looks", dir, wait: true });
    assert.equal(build.status, "promoted", build.log.join("\n"));
    const r = (await h.invoke("gc-probe", "look", {})).result;
    assert.equal(r.atLoad.bare, "undefined", JSON.stringify(r));
    assert.equal(r.atLoad.indirectEval, "undefined", JSON.stringify(r));
    assert.equal(r.atLoad.fromString, "undefined", JSON.stringify(r));
    assert.equal(r.atLoad.shadowRealm, "undefined", JSON.stringify(r));
    assert.ok(r.atLoad.vm === "undefined" || r.atLoad.vm.startsWith("refused"), JSON.stringify(r));
    assert.equal(r.global, "undefined", JSON.stringify(r));
    for (const k of ["assigned", "redefined"]) assert.ok(r[k] === "undefined" || r[k].startsWith("refused"), `${k}: ${JSON.stringify(r)}`);
    // Still there (V8 makes it non-configurable), with no value and read-only.
    const d = JSON.parse(r.descriptor);
    assert.deepEqual([d.writable, d.configurable, "value" in d ? d.value : undefined], [false, false, undefined], r.descriptor);
  });
});
