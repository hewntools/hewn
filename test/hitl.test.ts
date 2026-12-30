// SPDX-License-Identifier: AGPL-3.0-or-later
// hitl operations (ABI 2.9): they act in the owner's name, so only the owner's own start runs one at once (their first
// call, the tool's own page included, and every call inside it, or inside a hitl call they allowed: one yes per chain).
// Every other start waits for the owner each time: an agent, a schedule and another tool's page, allowed in the Inbox
// (the owner's route, never the page's). And a connection's second secret (ABI 2.9):
// optional, given to the operations it names alone, filled by its sign-in step.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import type { AddressInfo, Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { type Agent, USER, WEB_USER } from "@hewntools/core/auth.ts";
import { PlatformError } from "@hewntools/core/errors.ts";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { suggestionProblem } from "@hewntools/core/bundle.ts";
import { createMcpServer } from "@hewntools/host-workerd/mcp.ts";
import { confirmWords, contractBreaks, validateManifest } from "@hewntools/core/manifest.ts";
import { editJson, FIXTURES, installFrom, serve, setup } from "./helpers.ts";

const code = (c: string, message?: RegExp) => (e: unknown) => e instanceof PlatformError && e.code === c && (!message || message.test(e.message));
const obj = (properties: Record<string, unknown> = {}, required: string[] = []) => ({ type: "object", additionalProperties: false, required, properties });
const counted = { type: "object", required: ["count"], properties: { count: { type: "integer" } } };
const page = (id: string, capabilities: Set<string> | "*" = new Set([id])): Agent => ({ id: `ui:${id}`, kind: "ui", scopes: new Set(["discover", "invoke"]), capabilities });
/** The page of a tool as the web client opens it, by ticket and session. */
const frame = (t: ReturnType<typeof setup>, id: string): Agent => t.platform.uiAgent(t.platform.redeemUiTicket(t.platform.createUiTicket(id), id), id)!;

/**
 * ui-counter plus a hitl write `post` (each post adds one), with its confirm words, a hitl destructive `retract` (adds one
 * too), and `reset`, destructive without hitl (adds one).
 */
function poster(): string {
  const dir = mkdtempSync(join(tmpdir(), "hewn-poster-"));
  cpSync(join(FIXTURES, "ui-counter"), dir, { recursive: true });
  editJson(join(dir, "capability.json"), (m) => {
    m.id = "poster";
    m.name = "Poster";
    m.abi = "2.9";
    m.operations.push({ name: "post", description: "Post somewhere public", version: 1, sideEffect: "write", hitl: true, confirm: { title: "Post {title}?", summary: "As {who}", action: "Post" }, inputSchema: obj({ title: { type: "string" }, who: { type: "string" } }, ["title"]), outputSchema: counted });
    m.operations.push({ name: "retract", description: "Take a public post down", version: 1, sideEffect: "destructive", hitl: true, inputSchema: obj({ title: { type: "string" } }, ["title"]), outputSchema: counted });
    m.operations.push({ name: "reset", description: "Start the count again", version: 1, sideEffect: "destructive", inputSchema: obj({ title: { type: "string" } }, ["title"]), outputSchema: counted });
  });
  writeFileSync(
    join(dir, "src", "index.ts"),
    `import type { DatabaseSync } from "node:sqlite";
type Ctx = { db: DatabaseSync };
const count = (db: DatabaseSync) => (db.prepare("SELECT n FROM counter WHERE id = 1").get() as { n: number }).n;
const add = (db: DatabaseSync) => (db.prepare("UPDATE counter SET n = n + 1 WHERE id = 1").run(), { count: count(db) });
export const operations = {
  "increment@1": (_: unknown, { db }: Ctx) => add(db),
  "get@1": (_: unknown, { db }: Ctx) => ({ count: count(db) }),
  // "take a while": 1.5 s first, for the fresh deadline a yes gives (never made by the schema fuzz).
  "post@1": async (i: { title?: string }, { db }: Ctx) => (i?.title === "take a while" && (await new Promise((r) => setTimeout(r, 1500))), add(db)),
  "retract@1": (_: unknown, { db }: Ctx) => add(db),
  "reset@1": (_: unknown, { db }: Ctx) => add(db),
};
`,
  );
  return dir;
}

/**
 * A tool that reaches poster's post through a write (write_post) and through a hitl of its own (hitl_post), and poster's
 * reset (destructive, not hitl) through a hitl of its own (hitl_reset).
 */
function relay(): string {
  const dir = mkdtempSync(join(tmpdir(), "hewn-relay-"));
  const input = obj({ title: { type: "string" } }, ["title"]);
  writeFileSync(
    join(dir, "capability.json"),
    JSON.stringify({
      id: "relay", name: "Relay", purpose: "Test: reaches a hitl operation of another tool.", abi: "2.9",
      requires: { capabilities: [{ id: "poster", operations: ["post@1", "reset@1", "get@1"] }] },
      operations: [
        { name: "write_post", description: "Post, through a write", version: 1, sideEffect: "write", inputSchema: input, outputSchema: { type: "object" } },
        { name: "write_post_too", description: "Post, through another write", version: 1, sideEffect: "write", inputSchema: input, outputSchema: { type: "object" } },
        { name: "maybe_post", description: "Post while poster's count is even", version: 1, sideEffect: "write", inputSchema: input, outputSchema: { type: "object" } },
        { name: "write_two", description: "Post twice, one after the other, through a write", version: 1, sideEffect: "write", inputSchema: input, outputSchema: { type: "object" } },
        { name: "write_two_at_once", description: "Post twice at once, through a write", version: 1, sideEffect: "write", inputSchema: input, outputSchema: { type: "object" } },
        { name: "write_catch_b", description: "Post twice, going on without the second if it waits", version: 1, sideEffect: "write", inputSchema: input, outputSchema: { type: "object" } },
        { name: "write_same_twice", description: "Post the same twice, through a write", version: 1, sideEffect: "write", inputSchema: input, outputSchema: { type: "object" } },
        { name: "write_slow_fail", description: "Post twice, taking a while to fail when the second waits", version: 1, sideEffect: "write", inputSchema: input, outputSchema: { type: "object" } },
        { name: "write_post_reset", description: "Post and start the count again at once, the second a moment later", version: 1, sideEffect: "write", inputSchema: input, outputSchema: { type: "object" } },
        { name: "write_stagger_slow", description: "Post twice at once, the second a moment later", version: 1, sideEffect: "write", inputSchema: input, outputSchema: { type: "object" } },
        { name: "hitl_post", description: "Post, through a hitl", version: 1, sideEffect: "write", hitl: true, inputSchema: input, outputSchema: { type: "object" } },
        { name: "hitl_reset", description: "Start poster's count again, through a hitl", version: 1, sideEffect: "write", hitl: true, inputSchema: input, outputSchema: { type: "object" } },
      ],
    }),
  );
  cpSync(join(FIXTURES, "run-feeder", "src"), join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "index.ts"), `type Ctx = { call: (id: string, op: string, input?: unknown) => Promise<any> };
export const operations = {
  "write_post@1": (i: { title: string }, ctx: Ctx) => ctx.call("poster", "post@1", i),
  "write_post_too@1": (i: { title: string }, ctx: Ctx) => ctx.call("poster", "post@1", i),
  "write_two@1": async (i: { title: string }, ctx: Ctx) => ({ a: await ctx.call("poster", "post@1", { title: i.title + " A" }), b: await ctx.call("poster", "post@1", { title: i.title + " B" }) }),
  "write_two_at_once@1": async (i: { title: string }, ctx: Ctx) => {
    const [a, b] = await Promise.all([ctx.call("poster", "post@1", { title: i.title + " A" }), ctx.call("poster", "post@1", { title: i.title + " B" })]);
    return { a, b };
  },
  "write_catch_b@1": async (i: { title: string }, ctx: Ctx) => {
    const a = await ctx.call("poster", "post@1", { title: i.title + " A" });
    let b: unknown = "skipped";
    try {
      b = await ctx.call("poster", "post@1", { title: i.title + " B" });
    } catch {}
    return { a, b };
  },
  "write_same_twice@1": async (i: { title: string }, ctx: Ctx) => ({ a: await ctx.call("poster", "post@1", i), b: await ctx.call("poster", "post@1", i) }),
  "write_slow_fail@1": async (i: { title: string }, ctx: Ctx) => {
    const a = await ctx.call("poster", "post@1", { title: i.title + " A" });
    try {
      return { a, b: await ctx.call("poster", "post@1", { title: i.title + " B" }) };
    } catch (e) {
      await new Promise((r) => setTimeout(r, 1000));
      throw e;
    }
  },
  "write_post_reset@1": async (i: { title: string }, ctx: Ctx) => {
    const [a, b] = await Promise.all([ctx.call("poster", "post@1", { title: i.title + " A" }), (async () => (await new Promise((r) => setTimeout(r, 300)), ctx.call("poster", "reset@1", { title: i.title + " D" })))()]);
    return { a, b };
  },
  "write_stagger_slow@1": async (i: { title: string }, ctx: Ctx) => {
    const [a, b] = await Promise.all([ctx.call("poster", "post@1", { title: i.title + " A" }), (async () => (await new Promise((r) => setTimeout(r, 50)), ctx.call("poster", "post@1", { title: i.title + " B" })))()]);
    return { a, b };
  },
  "maybe_post@1": async (i: { title: string }, ctx: Ctx) => ((await ctx.call("poster", "get@1", {})).count % 2 ? { skipped: true } : ctx.call("poster", "post@1", i)),
  "hitl_post@1": (i: { title: string }, ctx: Ctx) => ctx.call("poster", "post@1", i),
  "hitl_reset@1": (i: { title: string }, ctx: Ctx) => ctx.call("poster", "reset@1", i),
};
`);
  cpSync(join(FIXTURES, "run-feeder", "tests"), join(dir, "tests"), { recursive: true });
  writeFileSync(join(dir, "tests", "cases.json"), JSON.stringify([{ name: "proxies", operation: "write_post", input: { title: "a" }, calls: { "poster/post@1": { count: 1 } }, expect: { count: 1 } }]));
  return dir;
}

/** A hitl operation that posts through relay's write: hitl, then a write, then poster's hitl post. */
function hop(): string {
  const dir = mkdtempSync(join(tmpdir(), "hewn-hop-"));
  const input = obj({ title: { type: "string" } }, ["title"]);
  writeFileSync(
    join(dir, "capability.json"),
    JSON.stringify({
      id: "hop", name: "Hop", purpose: "Test: a hitl operation reaching a hitl operation through a write.", abi: "2.9",
      requires: { capabilities: [{ id: "relay", operations: ["write_post@1"] }] },
      operations: [{ name: "hitl_write", description: "Post, through a hitl and a write", version: 1, sideEffect: "write", hitl: true, inputSchema: input, outputSchema: { type: "object" } }],
    }),
  );
  cpSync(join(FIXTURES, "run-feeder", "src"), join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "index.ts"), `type Ctx = { call: (id: string, op: string, input?: unknown) => Promise<any> };
export const operations = { "hitl_write@1": (i: { title: string }, ctx: Ctx) => ctx.call("relay", "write_post@1", i) };
`);
  cpSync(join(FIXTURES, "run-feeder", "tests"), join(dir, "tests"), { recursive: true });
  writeFileSync(join(dir, "tests", "cases.json"), JSON.stringify([{ name: "proxies", operation: "hitl_write", input: { title: "a" }, calls: { "relay/write_post@1": { count: 1 } }, expect: { count: 1 } }]));
  return dir;
}

describe("hitl: only the owner's own start runs it at once", () => {
  let t: ReturnType<typeof setup>;
  const dirs: string[] = [];
  before(async () => {
    t = setup();
    t.platform.confirmWaitMs = 200;
    dirs.push(poster(), relay(), hop());
    for (const d of dirs) await installFrom(t.platform, d);
    t.platform.approveGrants(USER, "relay");
    t.platform.approveGrants(USER, "hop");
  });
  after(() => {
    t.cleanup();
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  });
  const count = async () => ((await t.platform.invoke(USER, { capabilityId: "poster", operation: "get" })).result as { count: number }).count;
  const waiting = () => t.platform.confirmations(USER);
  const clear = () => {
    for (const c of waiting()) t.platform.decideConfirmation(WEB_USER, c.id, false);
  };

  test("the owner's first call runs it, in Hewn and the CLI, and a hitl inside a hitl they started runs too", async () => {
    const at = await count();
    await t.platform.invoke(WEB_USER, { capabilityId: "poster", operation: "post", input: { title: "a" } });
    await t.platform.invoke(USER, { capabilityId: "poster", operation: "post", input: { title: "b" } });
    await t.platform.invoke(USER, { capabilityId: "relay", operation: "hitl_post", input: { title: "c" } });
    assert.equal(await count(), at + 3);
    assert.equal(waiting().length, 0, "nobody asked");
  });

  test("an agent's call waits, as does another tool's page; the owner's start runs, on its own page or through a write (#845)", async () => {
    const at = await count();
    const waits = (agent: Agent, capabilityId: string, operation: string, title: string) =>
      assert.rejects(t.platform.invoke(agent, { capabilityId, operation, input: { title } }), code("awaiting_confirmation", /acting in the owner's name \(HITL\)/), `${agent.id} ${capabilityId}/${operation}`);
    await waits(t.claude, "poster", "post", "agent");
    await waits(t.claude, "poster", "post", "agent again");
    await waits(page("relay", "*"), "poster", "post", "another tool's page");
    assert.equal(await count(), at, "nothing ran");
    // The owner's start covers the whole call: a hitl reached through a write runs on it, from Hewn or the app's page.
    await t.platform.invoke(USER, { capabilityId: "relay", operation: "write_post", input: { title: "owner through a write" } });
    await t.platform.invoke(page("relay"), { capabilityId: "relay", operation: "write_post", input: { title: "page through a write" } });
    // The owner's tap on the tool's own page (the owner's ruling, 2026-12-28): the page asked first, so it runs.
    await t.platform.invoke(frame(t, "poster"), { capabilityId: "poster", operation: "post", input: { title: "its own page" } });
    assert.equal(await count(), at + 3);
    const asked = waiting().map((c) => [c.agentId, c.capabilityId, c.operation, c.sideEffect, c.hitl]);
    assert.deepEqual(asked.sort(), [
      ["claude-code", "poster", "post@1", "write", true],
      ["claude-code", "poster", "post@1", "write", true],
      ["ui:relay", "poster", "post@1", "write", true],
    ].sort());
    // One yes is for one hitl call: Allow all doesn't cover two, though one caller made both of one operation.
    const two = waiting().filter((c) => c.agentId === "claude-code");
    assert.throws(() => t.platform.approveConfirmations(USER, two.map((c) => c.id)), code("invalid_request", /one at a time/));
    clear();
  });

  test("over MCP, an old tool name holds a HITL call exactly as its new one: capabilities_invoke (until 0.6.0) and apps_invoke", async () => {
    clear();
    const at = await count();
    const server = createMcpServer(t.platform, () => t.claude, () => {});
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "agent", version: "0" });
    await server.connect(b);
    await client.connect(a);
    try {
      const held = async (name: string, args: Record<string, unknown>) => {
        const r: any = await client.callTool({ name, arguments: { ...args, operation: "post", input: { title: name } } });
        assert.equal(r.isError, true, name);
        const err = JSON.parse(r.content[0].text);
        assert.equal(err.error, "awaiting_confirmation", name);
        assert.match(err.message, /acting in the owner's name \(HITL\)/, name);
        return err;
      };
      const now = await held("apps_invoke", { appId: "poster" });
      assert.match(now.message, /read apps_logs \(appId "poster", confirmationId/);
      const old = await held("capabilities_invoke", { capabilityId: "poster" });
      assert.match(old.message, /read capabilities_logs \(capabilityId "poster", confirmationId/, "an old name reads its own words");
      assert.match(old.toolRenamed, /capabilities_invoke is removed in Hewn 0\.6\.0/);
      assert.equal(await count(), at, "neither ran");
      assert.deepEqual(waiting().map((c) => [c.agentId, c.capabilityId, c.operation, c.hitl]), [[t.claude.id, "poster", "post@1", true], [t.claude.id, "poster", "post@1", true]], "each waits for the owner the same way");
    } finally {
      await client.close();
      clear();
    }
  });

  test("input that can't run fails at once, before the owner is asked: no sheet for a call a yes can't run", async () => {
    const at = await count();
    const before = waiting().length;
    for (const input of [{}, { title: 3 }, { title: "x", extra: true }])
      await assert.rejects(t.platform.invoke(t.claude, { capabilityId: "poster", operation: "post", input }), code("invalid_input"), JSON.stringify(input));
    assert.equal(waiting().length, before, "nothing waits for the owner");
    assert.equal(await count(), at, "nothing ran");
  });

  test("a schedule can't run a hitl, and a hitl its operation reaches waits", async () => {
    const m = { operations: [{ name: "post", version: 1, sideEffect: "write", hitl: true }] } as Parameters<typeof suggestionProblem>[1];
    assert.equal(suggestionProblem({ operation: "post", cadence: "daily 09:00", reason: "r" }, m), "post acts in the owner's name (HITL): only read and write operations can be scheduled");
    assert.throws(() => t.platform.createSchedule(USER, { capabilityId: "poster", operation: "post", input: { title: "s" }, cadence: "daily 09:00" }), code("invalid_request", /HITL/));
    assert.throws(() => t.platform.proposeSchedule(t.claude, { capabilityId: "poster", operation: "post", input: { title: "s" }, cadence: "daily 09:00" }), code("invalid_request", /HITL/));
    const s = t.platform.createSchedule(USER, { capabilityId: "relay", operation: "write_post", input: { title: "scheduled" }, cadence: "daily 09:00" });
    const at = await count();
    const r = await t.platform.runScheduleNow(USER, s.id);
    assert.equal(r.ok, false);
    assert.match(r.outcome, /^awaiting_confirmation: /);
    assert.equal(await count(), at);
    assert.ok(waiting().some((c) => c.agentId === `schedule:${s.id}`));
    t.platform.deleteSchedule(USER, s.id);
    clear();
  });

  test("an agent's call: allowed on the owner's route, it runs once; the next identical call waits again; Cancel refuses it", async () => {
    t.platform.confirmWaitMs = 5000;
    const at = await count();
    const call = t.platform.invoke(t.claude, { capabilityId: "poster", operation: "post", input: { title: "Hello\nthere", who: "me" } });
    await new Promise((r) => setTimeout(r, 50));
    const [c] = waiting();
    assert.equal(c.agentId, "claude-code");
    // What the owner is shown: the operation's own words, filled from the input, on one line.
    assert.deepEqual(c.confirm, { title: "Post Hello there?", summary: "As me", action: "Post" });
    t.platform.decideConfirmation(WEB_USER, c.id, true);
    assert.equal(((await call).result as { count: number }).count, at + 1);
    t.platform.confirmWaitMs = 200;
    await assert.rejects(t.platform.invoke(t.claude, { capabilityId: "poster", operation: "post", input: { title: "Hello\nthere", who: "me" } }), code("awaiting_confirmation"), "a yes is for one call");
    t.platform.decideConfirmation(WEB_USER, waiting()[0].id, false);
    await assert.rejects(t.platform.invoke(t.claude, { capabilityId: "poster", operation: "post", input: { title: "Hello\nthere", who: "me" } }), code("forbidden", /the owner rejected poster\/post@1/));
    assert.equal(await count(), at + 1);
    assert.throws(() => t.platform.decideConfirmation(page("poster"), c.id, true), /owner/);
  });

  test("an agent's hitl, once allowed, runs the hitl it reaches without asking again", async () => {
    t.platform.confirmWaitMs = 5000;
    const at = await count();
    const call = t.platform.invoke(t.claude, { capabilityId: "relay", operation: "hitl_post", input: { title: "via relay" } });
    await new Promise((r) => setTimeout(r, 50));
    const [c] = waiting();
    assert.deepEqual([c.capabilityId, c.operation], ["relay", "hitl_post@1"]);
    t.platform.decideConfirmation(WEB_USER, c.id, true);
    await call;
    assert.equal(await count(), at + 1);
    assert.equal(waiting().length, 0, "one ask for the chain");
    t.platform.confirmWaitMs = 200;
  });

  test("a hitl call the owner said yes to runs on a fresh deadline, and so do the calls it makes: a late yes leaves the old one too short", async () => {
    t.platform.confirmWaitMs = 5000;
    try {
      const at = await count();
      // Called with 6 s left of its chain: the wait ends 5 s before that, and post@1, reached through it, takes 1.5 s.
      const call = t.platform.invoke(t.claude, { capabilityId: "relay", operation: "hitl_post", input: { title: "take a while" } }, undefined, Date.now() + 6000);
      await new Promise((r) => setTimeout(r, 300));
      t.platform.decideConfirmation(WEB_USER, waiting()[0].id, true);
      await call;
      assert.equal(await count(), at + 1);
      assert.equal(waiting().length, 0);
    } finally {
      t.platform.confirmWaitMs = 200;
    }
  });

  test("an allow after the call stopped waiting runs it, once, with the input the owner saw; the agent's call again gets its result, and the one after asks again (#845)", async () => {
    const at = await count();
    const input = { title: "late" };
    await assert.rejects(t.platform.invoke(t.claude, { capabilityId: "relay", operation: "hitl_post", input }), code("awaiting_confirmation", /once they allow it, it runs then\. Call it again with the same input within 30 minutes of their yes to get its result, once, on the same code\. After that, a call is a new ask: first read apps_logs \(appId "relay", confirmationId "[\w-]+"\), and call again only if it shows no run\.$/));
    const [c] = waiting();
    const { ran } = t.platform.decideConfirmation(WEB_USER, c.id, true);
    assert.ok(ran, "the allow runs it");
    const out = await ran;
    assert.equal(out.error, undefined, String(out.error?.message));
    assert.equal(await count(), at + 1);
    // The agent finds how it went in the tool's log, by the waiting call's id: the agent's call, ok.
    assert.deepEqual((await t.platform.callLog(t.claude, "relay", { confirmationId: c.id })).entries.map((e) => [e.caller, e.operation, e.outcome]), [["claude-code", "hitl_post@1", "ok"]]);
    assert.equal(waiting().length, 0);
    // The agent's call again with the same input gets that result, and nothing runs again.
    assert.deepEqual((await t.platform.invoke(t.claude, { capabilityId: "relay", operation: "hitl_post", input })).result, out.result);
    assert.equal(await count(), at + 1);
    // Given once: the call after that is a new call, which waits.
    await assert.rejects(t.platform.invoke(t.claude, { capabilityId: "relay", operation: "hitl_post", input }), code("awaiting_confirmation"));
    assert.equal(await count(), at + 1);
    clear();
  });

  test("a late allow runs only the code the call was asked for: changed since, it isn't run, and says so", async () => {
    const at = await count();
    await assert.rejects(t.platform.invoke(t.claude, { capabilityId: "poster", operation: "post", input: { title: "old code", who: "me" } }), code("awaiting_confirmation"));
    const [c] = waiting();
    // As if a new version went live meanwhile: the record names other code.
    t.platform.registry.db.prepare("UPDATE confirmations SET root = json_set(root, '$.code', 'other') WHERE id = ?").run(c.id);
    const out = await t.platform.decideConfirmation(WEB_USER, c.id, true).ran;
    assert.equal(out?.error?.code, "conflict");
    assert.match(out!.error!.message, /changed after the call was asked for, so it wasn't run$/);
    assert.equal(await count(), at);
    assert.equal(waiting().length, 0);
  });

  test("a second allow of the same call finds nothing: it ran once", async () => {
    await assert.rejects(t.platform.invoke(t.claude, { capabilityId: "relay", operation: "hitl_post", input: { title: "twice" } }), code("awaiting_confirmation"));
    const [c] = waiting();
    const first = t.platform.decideConfirmation(WEB_USER, c.id, true);
    assert.throws(() => t.platform.decideConfirmation(WEB_USER, c.id, true), code("not_found"));
    assert.equal((await first.ran)?.error, undefined);
  });

  test("a hitl call reached through another app: a late allow runs the agent's whole call, once, and the agent's call again gets its result (#845)", async () => {
    const at = await count();
    const input = { title: "through a write" };
    await assert.rejects(t.platform.invoke(t.claude, { capabilityId: "relay", operation: "write_post", input }), code("awaiting_confirmation", /\(reached through relay\).*Call it again with the same input within 30 minutes of their yes to get its result/));
    const [c] = waiting();
    const out = await t.platform.decideConfirmation(WEB_USER, c.id, true).ran;
    assert.equal(out?.error, undefined, String(out?.error?.message));
    assert.equal(await count(), at + 1, "the agent's call ran, with poster's post in it, on the one yes");
    assert.deepEqual(waiting(), []);
    assert.deepEqual((await t.platform.callLog(t.claude, "relay", { confirmationId: c.id })).entries.map((e) => [e.caller, e.operation, e.outcome]), [["claude-code", "write_post@1", "ok"]]);
    assert.deepEqual((await t.platform.invoke(t.claude, { capabilityId: "relay", operation: "write_post", input })).result, out?.result);
    assert.equal(await count(), at + 1, "nothing ran again");
  });

  test("a call reached through another app and one the agent made itself, with the same input, are two calls to answer (#845)", async () => {
    const input = { title: "two ways" };
    await assert.rejects(t.platform.invoke(t.claude, { capabilityId: "relay", operation: "write_post", input }), code("awaiting_confirmation"));
    await assert.rejects(t.platform.invoke(t.claude, { capabilityId: "poster", operation: "post", input }), code("awaiting_confirmation"));
    assert.deepEqual(waiting().map((c) => c.route).sort(), ["", "relay"]);
    clear();
  });

  test("one yes covers a hitl call reached through a write inside a hitl call the owner allowed (#845)", async () => {
    const at = await count();
    await assert.rejects(t.platform.invoke(t.claude, { capabilityId: "hop", operation: "hitl_write", input: { title: "hop" } }), code("awaiting_confirmation"));
    const [c] = waiting();
    assert.deepEqual([c.capabilityId, c.route], ["hop", ""]);
    const out = await t.platform.decideConfirmation(WEB_USER, c.id, true).ran;
    assert.equal(out?.error, undefined, String(out?.error?.message));
    assert.equal(await count(), at + 1);
    assert.deepEqual(waiting(), [], "asked once");
  });

  test("a late allow's result goes to that agent's call alone: not another agent's, not other input, not the call made another way (#845)", async () => {
    const input = { title: "kept" };
    await assert.rejects(t.platform.invoke(t.claude, { capabilityId: "relay", operation: "write_post", input }), code("awaiting_confirmation"));
    const [c] = waiting();
    const out = await t.platform.decideConfirmation(WEB_USER, c.id, true).ran;
    assert.equal(out?.error, undefined, String(out?.error?.message));
    const at = await count();
    await assert.rejects(t.platform.invoke(t.codex, { capabilityId: "relay", operation: "write_post", input }), PlatformError, "another agent's call isn't given it");
    await assert.rejects(t.platform.invoke(t.claude, { capabilityId: "relay", operation: "write_post", input: { title: "other" } }), code("awaiting_confirmation"));
    await assert.rejects(t.platform.invoke(t.claude, { capabilityId: "poster", operation: "post", input }), code("awaiting_confirmation"));
    assert.equal(await count(), at, "nothing ran");
    // Still there for the call it was kept for.
    assert.deepEqual((await t.platform.invoke(t.claude, { capabilityId: "relay", operation: "write_post", input })).result, out?.result);
    assert.equal(t.platform.registry.db.prepare("SELECT result FROM confirmations WHERE id = ?").get(c.id)?.result, null, "the result isn't kept once given");
    clear();
  });

  test("the agent's call again while a late allow's run goes waits for that run and gets its result, asking nobody (#845)", async () => {
    const input = { title: "take a while" };
    await assert.rejects(t.platform.invoke(t.claude, { capabilityId: "relay", operation: "hitl_post", input }), code("awaiting_confirmation"));
    const at = await count();
    const ran = t.platform.decideConfirmation(WEB_USER, waiting()[0].id, true).ran;
    const again = await t.platform.invoke(t.claude, { capabilityId: "relay", operation: "hitl_post", input });
    assert.deepEqual(again.result, (await ran)?.result);
    assert.equal(await count(), at + 1, "posted once");
    assert.deepEqual(waiting(), []);
  });

  test("a waiting call reached through another app is found from the same call alone: two calls that reach it are two to answer (#845)", async () => {
    const input = { title: "two roots" };
    await assert.rejects(t.platform.invoke(t.claude, { capabilityId: "relay", operation: "write_post", input }), code("awaiting_confirmation"));
    await assert.rejects(t.platform.invoke(t.claude, { capabilityId: "relay", operation: "write_post_too", input }), code("awaiting_confirmation"));
    assert.deepEqual(waiting().map((c) => c.root?.operation).sort(), ["write_post@1", "write_post_too@1"]);
    clear();
  });

  test("a late allow doesn't run a waiting call reached through another app whose code changed since it was asked (#845)", async () => {
    const at = await count();
    await assert.rejects(t.platform.invoke(t.claude, { capabilityId: "relay", operation: "write_post", input: { title: "callee changed" } }), code("awaiting_confirmation"));
    const [c] = waiting();
    t.platform.registry.db.prepare("UPDATE confirmations SET code_hash = 'other' WHERE id = ?").run(c.id);
    const out = await t.platform.decideConfirmation(WEB_USER, c.id, true).ran;
    assert.match(out?.error?.message ?? "", /Poster changed after the call was asked for, so it wasn't run$/, JSON.stringify(out));
    assert.equal(await count(), at);
    assert.equal(t.platform.registry.getConfirmation(c.id)?.status, "used");
  });

  test("a late allow whose run doesn't reach the waiting call names the call that ran, and leaves no yes behind (#845)", async () => {
    if ((await count()) % 2) await t.platform.invoke(USER, { capabilityId: "poster", operation: "post", input: { title: "even" } });
    await assert.rejects(t.platform.invoke(t.claude, { capabilityId: "relay", operation: "maybe_post", input: { title: "maybe" } }), code("awaiting_confirmation"));
    const [c] = waiting();
    await t.platform.invoke(USER, { capabilityId: "poster", operation: "post", input: { title: "odd" } });
    const at = await count();
    const out = await t.platform.decideConfirmation(WEB_USER, c.id, true).ran;
    assert.deepEqual([out?.result, out?.call], [{ skipped: true }, { capabilityId: "relay", operation: "maybe_post@1" }]);
    assert.equal(await count(), at, "Post didn't run");
    assert.notEqual(t.platform.registry.getConfirmation(c.id)?.status, "approved");
  });

  const allowed = () => t.platform.registry.authorityEvents().filter((e) => e.action === "destructive_confirmed").length;
  const titled = (title: string) => waiting().find((c) => (c.input as { title: string }).title === title)!;

  test("two hitl calls under one write are two to answer: the yes for the first, in time, runs it, and the second is asked for by itself (#845)", async () => {
    const at = await count();
    t.platform.confirmWaitMs = 5000;
    try {
      const call = t.platform.invoke(t.claude, { capabilityId: "relay", operation: "write_two", input: { title: "in time" } });
      for (let i = 0; !waiting().length && i < 200; i++) await new Promise((r) => setTimeout(r, 10));
      t.platform.decideConfirmation(WEB_USER, titled("in time A").id, true);
      for (let i = 0; !waiting().length && i < 200; i++) await new Promise((r) => setTimeout(r, 10));
      t.platform.decideConfirmation(WEB_USER, titled("in time B").id, true);
      await call;
    } finally {
      t.platform.confirmWaitMs = 200;
    }
    assert.equal(await count(), at + 2);
    assert.deepEqual(waiting(), []);
  });

  test("two hitl calls under one write, allowed late one after the other: nothing runs twice, and nothing that ran is asked for again (#845)", async () => {
    const at = await count();
    const events = allowed();
    const input = { title: "late two" };
    await assert.rejects(t.platform.invoke(t.claude, { capabilityId: "relay", operation: "write_two", input }), code("awaiting_confirmation"));
    const first = await t.platform.decideConfirmation(WEB_USER, titled("late two A").id, true).ran;
    assert.equal(first?.waiting?.operation, "post@1", JSON.stringify(first));
    assert.equal(await count(), at + 1, "A ran, B waits");
    assert.deepEqual(waiting().map((c) => (c.input as { title: string }).title), ["late two B"], "A isn't asked for again");
    const second = await t.platform.decideConfirmation(WEB_USER, titled("late two B").id, true).ran;
    assert.equal(second?.error, undefined, JSON.stringify(second));
    assert.equal(await count(), at + 2, "A and B, once each");
    assert.deepEqual(waiting(), [], "A isn't asked for again");
    assert.equal(allowed(), events + 2, "each yes is on the authority trail");
    assert.deepEqual((await t.platform.invoke(t.claude, { capabilityId: "relay", operation: "write_two", input })).result, second?.result);
    assert.equal(await count(), at + 2, "nothing ran again");
    // The agent's call was answered: a call after that is a new one, asked for again.
    await assert.rejects(t.platform.invoke(t.claude, { capabilityId: "relay", operation: "write_two", input }), code("awaiting_confirmation"));
    assert.equal(await count(), at + 2);
    clear();
  });

  test("two hitl calls at once under one write, allowed late one after the other: each is asked for once and runs once (#845)", async () => {
    const at = await count();
    const input = { title: "at once" };
    await assert.rejects(t.platform.invoke(t.claude, { capabilityId: "relay", operation: "write_two_at_once", input }), code("awaiting_confirmation"));
    assert.equal(waiting().length, 2);
    const first = await t.platform.decideConfirmation(WEB_USER, titled("at once A").id, true).ran;
    assert.equal(first?.waiting?.operation, "post@1", JSON.stringify(first));
    assert.equal(await count(), at + 1);
    const second = await t.platform.decideConfirmation(WEB_USER, titled("at once B").id, true).ran;
    assert.equal(second?.error, undefined, JSON.stringify(second));
    assert.equal(await count(), at + 2, "A and B, once each");
    assert.deepEqual(waiting(), []);
  });

  test("two calls of one agent's call allowed late at once start one run, and nothing runs twice (#845)", async () => {
    const at = await count();
    const events = allowed();
    const input = { title: "both late" };
    await assert.rejects(t.platform.invoke(t.claude, { capabilityId: "relay", operation: "write_two_at_once", input }), code("awaiting_confirmation"));
    const ranA = t.platform.decideConfirmation(WEB_USER, titled("both late A").id, true).ran;
    const ranB = t.platform.decideConfirmation(WEB_USER, titled("both late B").id, true).ran;
    const [out, joined] = await Promise.all([ranA, ranB]);
    assert.equal(out?.error, undefined, JSON.stringify(out));
    assert.deepEqual([joined?.error, joined?.call], [undefined, { capabilityId: "poster", operation: "post@1" }], "the second allow joined the run going, which reached it");
    assert.equal(await count(), at + 2, "A and B, once each");
    assert.deepEqual(waiting(), [], "nothing asked again");
    assert.equal(allowed(), events + 2, "each yes is on the authority trail");
  });

  test("a call that went on without a hitl call still waiting keeps what ran: the late allow of the one waiting doesn't run it again (#845)", async () => {
    const at = await count();
    const input = { title: "caught" };
    await assert.rejects(t.platform.invoke(t.claude, { capabilityId: "relay", operation: "write_catch_b", input }), code("awaiting_confirmation"));
    const first = await t.platform.decideConfirmation(WEB_USER, titled("caught A").id, true).ran;
    assert.deepEqual(first?.result, { a: { count: at + 1 }, b: "skipped" }, JSON.stringify(first));
    assert.deepEqual(waiting().map((c) => (c.input as { title: string }).title), ["caught B"]);
    // What ran is kept for that call alone: the same agent's call with other input is asked for from the start.
    await assert.rejects(t.platform.invoke(t.claude, { capabilityId: "relay", operation: "write_catch_b", input: { title: "other" } }), code("awaiting_confirmation"));
    t.platform.decideConfirmation(WEB_USER, titled("other A").id, false);
    assert.equal(await count(), at + 1);
    const second = await t.platform.decideConfirmation(WEB_USER, titled("caught B").id, true).ran;
    assert.equal(second?.error, undefined, JSON.stringify(second));
    assert.equal(await count(), at + 2, "A and B, once each");
    assert.deepEqual(waiting(), [], "A isn't asked for again");
    // The agent's call again gets the last run's result, once: not the first's, and after it a call is a new ask.
    assert.deepEqual((await t.platform.invoke(t.claude, { capabilityId: "relay", operation: "write_catch_b", input })).result, second?.result);
    await assert.rejects(t.platform.invoke(t.claude, { capabilityId: "relay", operation: "write_catch_b", input }), code("awaiting_confirmation"));
    assert.equal(await count(), at + 2);
    clear();
  });

  test("two hitl calls with the same input in one call are two to answer: what the first ran isn't the second's (#845)", async () => {
    const at = await count();
    t.platform.confirmWaitMs = 5000;
    try {
      const call = t.platform.invoke(t.claude, { capabilityId: "relay", operation: "write_same_twice", input: { title: "same" } });
      for (const _ of [1, 2]) {
        let c = waiting()[0];
        for (let i = 0; !c && i < 200; i++) await new Promise((r) => setTimeout(r, 10)), (c = waiting()[0]);
        assert.ok(c, "asked");
        t.platform.decideConfirmation(WEB_USER, c.id, true);
      }
      await call;
    } finally {
      t.platform.confirmWaitMs = 200;
    }
    assert.equal(await count(), at + 2);
  });

  test("an allow joining a run that ends without reaching its call gets a run of its own, and what the first ran isn't run again (#845)", async () => {
    const at = await count();
    const input = { title: "slow" };
    await assert.rejects(t.platform.invoke(t.claude, { capabilityId: "relay", operation: "write_slow_fail", input }), code("awaiting_confirmation"));
    const first = t.platform.decideConfirmation(WEB_USER, titled("slow A").id, true).ran;
    // B is asked in that run, stops waiting after 200 ms, and the run takes a second more to end.
    for (let i = 0; !waiting().length && i < 200; i++) await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => setTimeout(r, 450));
    const second = t.platform.decideConfirmation(WEB_USER, titled("slow B").id, true).ran;
    assert.equal((await first)?.error?.code, "awaiting_confirmation");
    const out = await second;
    assert.equal(out?.error, undefined, JSON.stringify(out));
    assert.equal(await count(), at + 2, "A and B, once each");
    assert.deepEqual(waiting(), []);
  });

  test("what a hitl call ran is kept while another call of the agent's call waits: allowed 40 minutes on, the other doesn't ask for it again nor run it again (#845)", async () => {
    const at = await count();
    const input = { title: "aged" };
    const fortyAgo = () => t.platform.registry.db.prepare("UPDATE confirmations SET decided_at = ? WHERE status = 'done' AND json_extract(input, '$.title') LIKE 'aged%'").run(new Date(Date.now() - 40 * 60_000).toISOString());
    await assert.rejects(t.platform.invoke(t.claude, { capabilityId: "relay", operation: "write_two", input }), code("awaiting_confirmation"));
    await t.platform.decideConfirmation(WEB_USER, titled("aged A").id, true).ran;
    assert.equal(await count(), at + 1);
    fortyAgo();
    const out = await t.platform.decideConfirmation(WEB_USER, titled("aged B").id, true).ran;
    assert.equal(out?.error, undefined, JSON.stringify(out));
    assert.deepEqual(waiting(), [], "A isn't asked for again");
    assert.equal(await count(), at + 2, "A and B, once each");
  });

  test("what a hitl call ran is kept 30 minutes from the yes once nothing of the agent's call waits: after that, the agent's call again asks for it again (#845)", async () => {
    const at = await count();
    const input = { title: "lapsed" };
    await assert.rejects(t.platform.invoke(t.claude, { capabilityId: "relay", operation: "write_two", input }), code("awaiting_confirmation"));
    await t.platform.decideConfirmation(WEB_USER, titled("lapsed A").id, true).ran;
    t.platform.decideConfirmation(WEB_USER, titled("lapsed B").id, false);
    assert.equal(await count(), at + 1);
    t.platform.registry.db.prepare("UPDATE confirmations SET decided_at = ? WHERE status = 'done' AND json_extract(input, '$.title') LIKE 'lapsed%'").run(new Date(Date.now() - 40 * 60_000).toISOString());
    await assert.rejects(t.platform.invoke(t.claude, { capabilityId: "relay", operation: "write_two", input }), code("awaiting_confirmation"));
    assert.deepEqual(waiting().map((c) => (c.input as { title: string }).title), ["lapsed A"], "asked again, not run");
    assert.equal(await count(), at + 1);
    // Allowed late, the new ask runs: the old result doesn't stand for it.
    await t.platform.decideConfirmation(WEB_USER, titled("lapsed A").id, true).ran;
    assert.equal(await count(), at + 2, "the yes ran A");
    clear();
  });

  test("a day on, what a hitl call ran goes with the last call of the agent's call that waits, not before (#845)", async () => {
    const input = { title: "swept" };
    await assert.rejects(t.platform.invoke(t.claude, { capabilityId: "relay", operation: "write_two", input }), code("awaiting_confirmation"));
    await t.platform.decideConfirmation(WEB_USER, titled("swept A").id, true).ran;
    const db = t.platform.registry.db;
    const status = () => db.prepare("SELECT json_extract(input, '$.title') AS t, status FROM confirmations WHERE json_extract(input, '$.title') LIKE 'swept%' AND status IN ('done', 'pending') ORDER BY t").all().map((r: any) => `${r.t} ${r.status}`);
    // A was asked first: a sweep between the two keeps it while B waits.
    const b = titled("swept B").id;
    db.prepare("UPDATE confirmations SET created_at = '2000-01-01T00:00:00.000Z' WHERE status = 'done' AND json_extract(input, '$.title') = 'swept A'").run();
    t.platform.registry.expireConfirmations("2000-01-02T00:00:00.000Z");
    assert.deepEqual(status(), ["swept A done", "swept B pending"]);
    // A call of another agent's call waiting doesn't keep it.
    db.prepare("UPDATE confirmations SET root = json_set(root, '$.inputHash', 'other') WHERE id = ?").run(b);
    t.platform.registry.expireConfirmations("2000-01-02T00:00:00.000Z");
    assert.deepEqual(status(), ["swept B pending"]);
    db.prepare("UPDATE confirmations SET created_at = '2000-01-01T00:00:01.000Z' WHERE id = ?").run(b);
    t.platform.registry.expireConfirmations("2000-01-02T00:00:00.000Z");
    assert.deepEqual(status(), []);
  });

  test("a destructive call still waiting when the agent's call is answered stops waiting: allowed after, it doesn't run then, and waits for the agent's call again (#845)", async () => {
    const at = await count();
    const input = { title: "ended" };
    // A waits 1 s, D is asked 300 ms in: D still waits when the agent's call ends.
    t.platform.confirmWaitMs = 1000;
    try {
      await assert.rejects(t.platform.invoke(t.claude, { capabilityId: "relay", operation: "write_post_reset", input }), code("awaiting_confirmation"));
      const d = titled("ended D");
      t.platform.decideConfirmation(WEB_USER, d.id, true);
      await new Promise((r) => setTimeout(r, 400));
      assert.equal(await count(), at, "D didn't run inside a call that's over");
      assert.equal(t.platform.registry.getConfirmation(d.id)?.status, "approved", "the yes waits for the agent's call again");
    } finally {
      t.platform.confirmWaitMs = 200;
    }
    clear();
  });

  test("a hitl call allowed in time keeps what it ran through a version going live while it waited: a late allow of the next doesn't run it again (#845)", async () => {
    const at = await count();
    const input = { title: "reload" };
    const before = t.platform.registry.getCapability("poster")!.activeVersion!;
    // Another version to go live while A waits, loading as the same code (a version's code covers its manifest, so a
    // real one with the same code can't be built here).
    t.queue((ws: string) => {
      const m = JSON.parse(readFileSync(join(ws, "capability.json"), "utf8"));
      writeFileSync(join(ws, "capability.json"), JSON.stringify({ ...m, purpose: `${m.purpose} Same code.` }));
    });
    assert.equal((await t.platform.settle((await t.platform.modify(USER, { capabilityId: "poster", request: "same code" })).buildId)).status, "promoted");
    const same = t.platform.registry.getCapability("poster")!.activeVersion!;
    await t.platform.rollback(USER, "poster", before);
    const inv = (t.platform as any).d.invocation;
    const load = inv.loadVersion;
    inv.loadVersion = function (this: unknown, id: string, v: number) {
      return load.call(this, id, id === "poster" && v === same ? before : v);
    };
    t.platform.confirmWaitMs = 5000;
    try {
      const call = t.platform.invoke(t.claude, { capabilityId: "relay", operation: "write_two", input });
      for (let i = 0; !waiting().length && i < 200; i++) await new Promise((r) => setTimeout(r, 10));
      await t.platform.rollback(USER, "poster", same);
      t.platform.confirmWaitMs = 200;
      t.platform.decideConfirmation(WEB_USER, titled("reload A").id, true);
      await assert.rejects(call, code("awaiting_confirmation"));
    } finally {
      t.platform.confirmWaitMs = 200;
      inv.loadVersion = load;
    }
    assert.equal(await count(), at + 1, "A ran, on the version that went live");
    // Back to the code A ran on, for B's late allow.
    await t.platform.rollback(USER, "poster", before);
    const out = await t.platform.decideConfirmation(WEB_USER, titled("reload B").id, true).ran;
    assert.equal(out?.error, undefined, JSON.stringify(out));
    assert.equal(await count(), at + 2, "A and B, once each");
    assert.deepEqual(waiting(), []);
  });

  test("a hitl call allowed while the agent's call that reached it is over runs once: a late allow of another of its calls doesn't run it again (#845)", async () => {
    const at = await count();
    const input = { title: "outlived" };
    // A waits 1 s, B is asked 50 ms in: B still waits when the agent's call ends, with room to spare on a busy machine.
    t.platform.confirmWaitMs = 1000;
    try {
      await assert.rejects(t.platform.invoke(t.claude, { capabilityId: "relay", operation: "write_stagger_slow", input }), code("awaiting_confirmation"));
    } finally {
      t.platform.confirmWaitMs = 200;
    }
    t.platform.decideConfirmation(WEB_USER, titled("outlived B").id, true);
    for (let i = 0; (await count()) < at + 1 && i < 100; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(await count(), at + 1, "B ran");
    const out = await t.platform.decideConfirmation(WEB_USER, titled("outlived A").id, true).ran;
    assert.equal(out?.error, undefined, JSON.stringify(out));
    assert.equal(await count(), at + 2, "A ran, and B not again");
    assert.deepEqual(waiting(), []);
  });

  test("a late allow grants no more than one in time: it runs as the agent's call, so a destructive call it makes is asked for as the agent's", async () => {
    const at = await count();
    await assert.rejects(t.platform.invoke(t.claude, { capabilityId: "relay", operation: "hitl_reset", input: { title: "late" } }), code("awaiting_confirmation"));
    const [c] = waiting();
    const out = await t.platform.decideConfirmation(WEB_USER, c.id, true).ran;
    // relay's hitl ran on the yes, and poster's reset, destructive, waits for the owner as the agent's call would.
    assert.equal(out?.error?.code, "awaiting_confirmation", String(out?.error?.message));
    assert.deepEqual(waiting().map((w) => [w.agentId, w.capabilityId, w.operation]), [["claude-code", "poster", "reset@1"]]);
    // What waits now, for the owner's toast and its Review.
    assert.deepEqual(out?.waiting, { id: waiting()[0].id, capabilityId: "poster", operation: "reset@1" });
    assert.equal(await count(), at, "nothing below the allowed call ran without its own ask");
    clear();
    // Its log entry is the agent's, with the waiting call's id, for the agent to find how it went.
    const log = await t.platform.callLog(t.claude, "relay", { confirmationId: c.id });
    assert.deepEqual(log.entries.map((e) => [e.caller, e.operation, e.confirmationId, e.outcome.split(":")[0]]), [["claude-code", "hitl_reset@1", c.id, "ERROR awaiting_confirmation"]]);
  });

  test("a late allow's code check holds through a version going live while the call loads: the new code doesn't run on the yes", async () => {
    const at = await count();
    await assert.rejects(t.platform.invoke(t.claude, { capabilityId: "poster", operation: "post", input: { title: "loads", who: "me" } }), code("awaiting_confirmation"));
    const [c] = waiting();
    const before = t.platform.registry.getCapability("poster")!.activeVersion!;
    // Another version, with other code, kept to go live while the late run loads the one it was asked for.
    t.queue((ws: string) => writeFileSync(join(ws, "src", "index.ts"), `${readFileSync(join(ws, "src", "index.ts"), "utf8")}\n// other code\n`));
    assert.equal((await t.platform.settle((await t.platform.modify(USER, { capabilityId: "poster", request: "other code" })).buildId)).status, "promoted");
    const other = t.platform.registry.getCapability("poster")!.activeVersion!;
    await t.platform.rollback(USER, "poster", before);
    const inv = (t.platform as any).d.invocation;
    const load = inv.loadVersion;
    let once = true;
    inv.loadVersion = async function (this: unknown, id: string, v: number) {
      const r = await load.call(this, id, v);
      if (once && id === "poster") (once = false), await t.platform.rollback(USER, "poster", other);
      return r;
    };
    try {
      const out = await t.platform.decideConfirmation(WEB_USER, c.id, true).ran;
      assert.equal(out?.error?.code, "conflict", String(out?.error?.message));
      assert.match(out!.error!.message, /changed after the call was asked for, so it wasn't run$/);
      assert.equal(await count(), at);
    } finally {
      inv.loadVersion = load;
      await t.platform.rollback(USER, "poster", before);
    }
  });

  test("a no after the call stopped waiting runs nothing", async () => {
    await assert.rejects(t.platform.invoke(t.claude, { capabilityId: "poster", operation: "post", input: { title: "no", who: "me" } }), code("awaiting_confirmation"));
    assert.equal(t.platform.decideConfirmation(WEB_USER, waiting()[0].id, false).ran, undefined);
  });

  test("a destructive hitl waits once, by the hitl rule: an agent's call runs on one yes, and its own page's runs at once", async () => {
    const at = await count();
    // The owner's own first call runs at once, as for any hitl.
    await t.platform.invoke(WEB_USER, { capabilityId: "poster", operation: "retract", input: { title: "mine" } });
    assert.equal(waiting().length, 0);
    // Its own page's call runs too (the page asks first); an agent's waits, once, never twice.
    await t.platform.invoke(frame(t, "poster"), { capabilityId: "poster", operation: "retract", input: { title: "page" } });
    assert.equal(waiting().length, 0);
    await assert.rejects(t.platform.invoke(t.claude, { capabilityId: "poster", operation: "retract", input: { title: "agent" } }), code("awaiting_confirmation", /acting in the owner's name \(HITL\)/));
    assert.deepEqual(waiting().map((c) => [c.agentId, c.sideEffect, c.hitl]).sort(), [["claude-code", "destructive", true]]);
    // Allowed after it stopped waiting: the allow runs it, once.
    await t.platform.decideConfirmation(WEB_USER, waiting().find((c) => c.agentId === "claude-code")!.id, true).ran;
    assert.equal(await count(), at + 3);
    assert.deepEqual(waiting(), [], "the agent's call ran on its one yes");
  });
});

describe("hitl on Official Apps' deletes (the owner's ruling, 2026-12-28, #845)", () => {
  let t: ReturnType<typeof setup>;
  const SIX = [["gift-ideas", "delete_person"], ["kid-quotes", "delete_kid"], ["plant-log", "delete_plant"], ["habits", "delete_habit"], ["idea-tracker", "delete_idea"], ["telegram", "forget_chat"]] as const;
  // Those ready without a model or a secret, to call.
  const CALLED = [["kid-quotes", "delete_kid", { kid: 999 }], ["habits", "delete_habit", { habitId: "nope" }], ["idea-tracker", "delete_idea", { id: "999" }]] as const;
  before(async () => {
    t = setup();
    t.platform.confirmWaitMs = 100;
    for (const [id] of CALLED) await installFrom(t.platform, join(import.meta.dirname, "../seeds", id));
  });
  after(() => t.cleanup());

  test("each delete's @2 is hitl, with its own words, and @1 is deprecated for it; Telegram's Forget chat too", () => {
    for (const [id, op] of SIX) {
      const m = JSON.parse(readFileSync(join(import.meta.dirname, "../seeds", id, "capability.json"), "utf8"));
      const [one, two] = [1, 2].map((v) => m.operations.find((o: { name: string; version: number }) => o.name === op && o.version === v));
      assert.equal(two.hitl, true, `${id} ${op}@2`);
      assert.equal(two.sideEffect, "destructive");
      assert.ok(two.confirm?.title, `${id} ${op}@2 asks in its own words`);
      assert.equal(one.deprecated?.replacement, `${op}@2`, `${id} ${op}@1`);
    }
  });

  test("an agent's delete waits for the owner; the page of the app runs it at once, asking first on the page", async () => {
    for (const [id, op, input] of CALLED) {
      await assert.rejects(t.platform.invoke(t.claude, { capabilityId: id, operation: op, input }), code("awaiting_confirmation"), `${id}: an agent's call`);
      // The page's call runs: the app itself answers it (nothing by that id, its own failure), and nothing waits for the owner.
      await assert.rejects(t.platform.invoke(frame(t, id), { capabilityId: id, operation: op, input }), code("operation_failed"), `${id}: its page's call`);
    }
    assert.deepEqual(t.platform.confirmations(USER).filter((c) => c.status === "pending").map((c) => c.agentId).sort(), CALLED.map(() => "claude-code"));
  });

  test("an agent's call to the deprecated @1 counts as hitl: it waits each time, one at a time, and Allow all doesn't cover it", async () => {
    for (const c of t.platform.confirmations(USER).filter((x) => x.status === "pending")) t.platform.decideConfirmation(WEB_USER, c.id, false);
    const [id, op, input] = CALLED[0];
    for (const kid of [999, 998]) await assert.rejects(t.platform.invoke(t.claude, { capabilityId: id, operation: op, operationVersion: 1, input: { kid } }), code("awaiting_confirmation"), `${id} ${op}@1, kid ${kid}`);
    const two = t.platform.confirmations(USER).filter((c) => c.status === "pending" && c.operation === `${op}@1`);
    assert.equal(two.length, 2);
    assert.ok(two.every((c) => c.hitl), "its sheet says it acts in the owner's name");
    assert.throws(() => t.platform.approveConfirmations(WEB_USER, two.map((c) => c.id)), /one at a time/);
    // Its page's call runs, as the owner's: the app answers it.
    await assert.rejects(t.platform.invoke(frame(t, id), { capabilityId: id, operation: op, operationVersion: 1, input }), code("operation_failed"));
  });
});

describe("the owner's route decides, the page can't", () => {
  let t: ReturnType<typeof setup>;
  let server: Server;
  let port: number;
  let cookie = "";
  let dir = "";
  const http = (path: string, o: { method?: string; headers?: Record<string, string>; body?: unknown; cookie?: boolean } = {}) =>
    new Promise<{ status: number; body: string; json: any }>((res, rej) => {
      const r = request(
        { host: "127.0.0.1", port, path, method: o.method ?? "GET", headers: { host: `hewn.localhost:${port}`, ...(cookie && o.cookie !== false ? { cookie } : {}), ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...o.headers } },
        (m) => {
          let body = "";
          m.on("data", (d) => (body += d));
          m.on("end", () => {
            let json: unknown;
            try {
              json = JSON.parse(body);
            } catch {}
            res({ status: m.statusCode!, body, json });
          });
        },
      );
      r.on("error", rej);
      r.end(o.body !== undefined ? JSON.stringify(o.body) : undefined);
    });
  before(async () => {
    t = setup();
    t.platform.confirmWaitMs = 200;
    dir = poster();
    await installFrom(t.platform, dir);
    server = await serve(t.platform, t.home);
    port = (server.address() as AddressInfo).port;
    cookie = await new Promise<string>((res, rej) =>
      request({ host: "127.0.0.1", port, path: `/auth?ticket=${t.platform.createWebTicket(USER)}`, headers: { host: `hewn.localhost:${port}` } }, (m) => (m.resume(), res(String(m.headers["set-cookie"]).split(";")[0]))).on("error", rej).end(),
    );
  });
  after(async () => {
    await new Promise((r) => server.close(r));
    t.cleanup();
    rmSync(dir, { recursive: true, force: true });
  });

  test("the page's own call runs at once; an agent's waits, and the page's session can't list or decide it; the owner's route allows it", async () => {
    const open = await http("/api/capabilities/poster/open", { method: "POST", body: {}, headers: { "x-hewn-ui": "1" } });
    const ticket = new URL(open.json.url, "http://x").searchParams.get("ticket")!;
    const auth = await http(`/apps/poster/auth?ticket=${ticket}`, { cookie: false });
    const session = /#hewn_session=([^&"]+)/.exec(auth.body)?.[1];
    assert.ok(session, auth.body);
    const base = `/apps/poster/~${t.platform.uiKey("poster")}/`;
    const asPage = { authorization: `Hewn ${session}`, "x-hewn-ui": "1", origin: "null" };
    const posted = await http(`${base}api/invoke`, { method: "POST", cookie: false, body: { operation: "post", input: { title: "From the page" } }, headers: asPage });
    assert.equal(posted.status, 200, posted.body);
    // An agent's call waits for the owner.
    await assert.rejects(t.platform.invoke(t.claude, { capabilityId: "poster", operation: "post", input: { title: "From an agent" } }), code("awaiting_confirmation"));
    const list = await http("/api/confirmations", { headers: { "x-hewn-ui": "1" } });
    const c = (list.json as { id: string; agentId: string; confirm: { title: string } }[]).find((x) => x.agentId === "claude-code")!;
    assert.equal(c.confirm.title, "Post From an agent?");
    // The page's session can't list what waits for the owner, on the page's routes or Hewn's.
    for (const path of [`${base}api/confirmations`, "/api/confirmations"]) {
      const listed = await http(path, { cookie: false, headers: asPage });
      assert.ok(listed.status >= 400, `${path}: ${listed.status}`);
      assert.ok(!listed.body.includes(c.id), path);
    }
    for (const path of [`${base}api/confirmations/${c.id}`, `/api/confirmations/${c.id}`]) {
      const tried = await http(path, { method: "POST", cookie: false, body: { approve: true }, headers: asPage });
      assert.ok(tried.status >= 400, `${path}: ${tried.status}`);
    }
    assert.equal(t.platform.confirmations(USER)[0].status, "pending");
    // The agent's call stopped waiting: the allow runs it, and says how it went.
    const yes = await http(`/api/confirmations/${c.id}`, { method: "POST", body: { approve: true }, headers: { "x-hewn-ui": "1" } });
    assert.equal(yes.status, 200, yes.body);
    assert.ok(yes.json.ran?.result, yes.body);
    // The agent's call again gets that result, and the one after waits for the owner again.
    assert.deepEqual((await t.platform.invoke(t.claude, { capabilityId: "poster", operation: "post", input: { title: "From an agent" } })).result, yes.json.ran.result);
    await assert.rejects(t.platform.invoke(t.claude, { capabilityId: "poster", operation: "post", input: { title: "From an agent" } }), code("awaiting_confirmation"));
  });
});

describe("hitl in the manifest", () => {
  const base = () => ({
    id: "x", name: "X", purpose: "Test.", abi: "2.9",
    operations: [{ name: "post", description: "Post", version: 1, sideEffect: "write", hitl: true, inputSchema: obj({ title: { type: "string" } }), outputSchema: { type: "object" } } as Record<string, unknown>],
  });
  test("confirm words name input properties, and only a hitl operation has them, write or destructive", () => {
    const ok = base();
    ok.operations[0].confirm = { title: "Post {title}?" };
    assert.deepEqual(validateManifest(ok, "x"), []);
    const unknown = base();
    unknown.operations[0].confirm = { title: "Post {nope}?" };
    assert.match(validateManifest(unknown, "x").join("\n"), /nope/);
    // {name|words} names an input property too: the words don't stand in for one.
    ok.operations[0].confirm = { title: "Post {title|a post}?" };
    assert.deepEqual(validateManifest(ok, "x"), []);
    unknown.operations[0].confirm = { title: "Post {nope|a post}?" };
    assert.match(validateManifest(unknown, "x").join("\n"), /names \{nope\}/);
    const write = base();
    delete write.operations[0].hitl;
    write.operations[0].confirm = { title: "Post?" };
    assert.match(validateManifest(write, "x").join("\n"), /post@1: "confirm" is only for an operation with "hitl": true, .*add "hitl": true, or remove "confirm"/);
    // An agent's destructive call is confirmed by its name: no confirm words for it either.
    const destructive = base();
    delete destructive.operations[0].hitl;
    destructive.operations[0].sideEffect = "destructive";
    destructive.operations[0].confirm = { title: "Delete?" };
    assert.match(validateManifest(destructive, "x").join("\n"), /"confirm" is only for an operation with "hitl": true/);
    // A destructive hitl is one: it has them.
    const both = base();
    both.operations[0].sideEffect = "destructive";
    both.operations[0].confirm = { title: "Delete {title}?" };
    assert.deepEqual(validateManifest(both, "x"), []);
    const older = base();
    older.abi = "2.8";
    assert.match(validateManifest(older, "x").join("\n"), /2\.9/);
  });
  test("a read can't be hitl: refused, with what to do instead", () => {
    const read = base();
    read.operations[0].sideEffect = "read";
    assert.deepEqual(validateManifest(read, "x"), ['post@1: "hitl" is only for a write or destructive operation, one that acts in the owner\'s name; this one reads: make it "write", or remove "hitl"']);
  });
  test("confirm words: filled on one line, cut short; without them the operation's words and Run", () => {
    const op = { name: "post_issue", description: "", version: 1, sideEffect: "write", hitl: true, inputSchema: {}, outputSchema: {} } as never;
    assert.deepEqual(confirmWords(op, {}), { title: "Post issue?", summary: null, action: "Run" });
    const long = confirmWords({ ...(op as object), confirm: { title: "Post {t}?", summary: "“{t}”" } } as never, { t: `a\n\n${"b".repeat(300)}` });
    assert.ok(!long.title.includes("\n") && long.title.length <= 120, long.title);
    assert.ok(long.summary!.length <= 160);
    // Only the input's own properties fill a {name}: {constructor} isn't Object's, and an absent one is empty.
    const named = (title: string, input: unknown) => confirmWords({ ...(op as object), confirm: { title } } as never, input).title;
    assert.equal(named("Post {constructor}{toString}?", {}), "Post ?");
    assert.equal(named("Post {constructor}?", { constructor: "c" }), "Post c?");
    // {name|words}: the words when the value is missing or an id, never the id.
    for (const [kid, title] of [["Ada", "Delete Ada?"], [3, "Delete a kid?"], ["3", "Delete a kid?"], ["7f3c2a10-1b2c-4d5e-8f90-0a1b2c3d4e5f", "Delete a kid?"], [undefined, "Delete a kid?"], [null, "Delete a kid?"]] as const)
      assert.equal(named("Delete {kid|a kid}?", kid === undefined ? {} : { kid }), title, String(kid));
    assert.equal(named("Post {t}?", { t: () => 1 }), "Post ?", "nothing JSON can write: empty, never a throw");
    // Bidi, zero-width and control characters are dropped, so the line reads as it shows.
    assert.equal(named("Post {t}?", { t: "a\u202eb\u2066c\u200bd\u0000e\u007ff" }), "Post abcdef?");
    // Cut short by whole characters: never half of a surrogate pair.
    const cut = confirmWords({ ...(op as object), confirm: { title: "{t}" } } as never, { t: "😀".repeat(200) }).title;
    assert.equal(cut, `${"😀".repeat(79)}…`);
    assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])/.test(cut), "no lone high surrogate");
  });
});

/** secret-echo with a second, optional secret given to `extra` alone, and filled by its sign-in step. */
function twoSecrets(): string {
  const dir = mkdtempSync(join(tmpdir(), "hewn-two-secrets-"));
  cpSync(join(FIXTURES, "secret-echo"), dir, { recursive: true });
  editJson(join(dir, "capability.json"), (m) => {
    m.abi = "2.9";
    m.requires.secrets.push({ name: "EXTRA", label: "Secret for posting", description: "For extra", optional: true, signIn: true, operations: ["extra@1", "connect@1"] });
    m.operations.push(
      { name: "extra", description: "Uses the extra secret", version: 1, sideEffect: "write", inputSchema: obj({ rotate: { type: "boolean" } }), outputSchema: { type: "object", required: ["secretNames"], properties: { secretNames: { type: "array" } } } },
      { name: "connect", description: "Sign in for the extra secret", version: 1, sideEffect: "write", inputSchema: obj({ state: { type: "string" } }), outputSchema: { type: "object", required: ["status"], properties: { status: { type: "string", enum: ["connected", "needs_input"] } } } },
    );
  });
  writeFileSync(
    join(dir, "src", "index.ts"),
    `type Ctx = { secrets: Record<string, string>; updateSecret: (name: string, value: string) => void };
export const operations = {
  "health@1": (_: unknown, ctx: Ctx) => (ctx.secrets.API_TOKEN ? { status: "connected" } : { status: "broken", detail: "no token" }),
  "whoami@1"(input: { rotate?: boolean }, ctx: Ctx) {
    if (input.rotate) ctx.updateSecret("EXTRA", "taken-by-whoami");
    return { tokenLength: (ctx.secrets.API_TOKEN ?? "").length, prefix: (ctx.secrets.API_TOKEN ?? "").slice(0, 4), secretNames: Object.keys(ctx.secrets) };
  },
  "extra@1"(input: { rotate?: boolean }, ctx: Ctx) {
    if (input.rotate) ctx.updateSecret("EXTRA", "rotated-by-extra");
    return { secretNames: Object.keys(ctx.secrets) };
  },
  "connect@1"(_: unknown, ctx: Ctx) {
    ctx.updateSecret("EXTRA", "signed-in");
    return { status: "connected" };
  },
};
`,
  );
  editJson(join(dir, "tests", "cases.json"), (c) => c.push({ name: "extra", operation: "extra", input: {}, secrets: { API_TOKEN: "t", EXTRA: "e" }, expect: { secretNames: ["API_TOKEN", "EXTRA"] } }));
  return dir;
}

describe("a second secret, optional and given to its operations alone", () => {
  let t: ReturnType<typeof setup>;
  let dir = "";
  before(async () => {
    t = setup();
    dir = twoSecrets();
    await installFrom(t.platform, dir);
    t.platform.approveGrants(USER, "secret-echo");
  });
  after(() => {
    t.cleanup();
    rmSync(dir, { recursive: true, force: true });
  });
  const names = async (operation: string, input = {}) => ((await t.platform.invoke(USER, { capabilityId: "secret-echo", operation, input })).result as { secretNames: string[] }).secretNames;

  test("ready without it: never asked for, never missing", () => {
    t.platform.setSecret(USER, "secret-echo", "API_TOKEN", "main-token-value");
    const r = t.platform.readiness("secret-echo");
    assert.equal(r.ready, true, JSON.stringify(r));
    assert.deepEqual(r.missingSecrets, []);
  });

  test("its sign-in fills it; only the operations it names see it, and only theirs keep a new value", async () => {
    assert.deepEqual(await names("extra"), ["API_TOKEN"], "not set yet");
    await t.platform.invoke(USER, { capabilityId: "secret-echo", operation: "connect", input: {} });
    assert.deepEqual((await names("whoami")).sort(), ["API_TOKEN"], "whoami isn't given it");
    assert.deepEqual((await names("extra")).sort(), ["API_TOKEN", "EXTRA"]);
    await names("whoami", { rotate: true });
    assert.equal(t.platform.secrets.get("secret-echo", "EXTRA"), "signed-in", "whoami's update isn't kept");
    await names("extra", { rotate: true });
    assert.equal(t.platform.secrets.get("secret-echo", "EXTRA"), "rotated-by-extra");
  });

  test("its page row: optional, filled by signing in, with no label (two or more are named from the key)", async () => {
    const { connections } = await t.platform.accounts(USER);
    const extra = connections.find((c) => c.id === "secret-echo")!.secrets.find((s) => s.name === "EXTRA")!;
    assert.deepEqual([(extra as { label?: string }).label, extra.optional, extra.signIn], [undefined, true, true]);
  });

  test("a secret given to an operation that isn't the connection's own is refused", () => {
    const m = structuredClone(t.platform.activeManifest("secret-echo"));
    m.requires!.secrets![1].operations = ["nope@1"];
    assert.match(validateManifest(m, "secret-echo").join("\n"), /nope@1/);
  });
});

describe("changing a hitl or a second secret", () => {
  let t: ReturnType<typeof setup>;
  let dir = "";
  before(async () => {
    t = setup();
    dir = twoSecrets();
    await installFrom(t.platform, dir);
    t.platform.approveGrants(USER, "secret-echo");
    t.platform.updateAgent(USER, "claude-code", { approvalMode: "live" });
  });
  after(() => {
    t.cleanup();
    rmSync(dir, { recursive: true, force: true });
  });
  const change = async (edit: (m: any) => void) => {
    t.queue((ws) => editJson(join(ws, "capability.json"), edit));
    return t.platform.settle((await t.platform.modify(t.claude, { capabilityId: "secret-echo", request: "change" })).buildId);
  };

  test("hitl turned on (or off) breaks the contract: refused, a new version of the operation instead", () => {
    const m = t.platform.activeManifest("secret-echo");
    const hitl = structuredClone(m);
    hitl.operations.find((o) => o.name === "extra")!.hitl = true;
    const words = (on: string) => [`extra@1: hitl turned ${on} (a published operation keeps it as it was: add a new version of the operation instead)`];
    assert.deepEqual(contractBreaks(m, hitl), words("on"));
    assert.deepEqual(contractBreaks(hitl, m), words("off"));
    // The sideEffect rules stay as they were.
    const deletes = structuredClone(hitl);
    deletes.operations.find((o) => o.name === "extra")!.sideEffect = "destructive";
    assert.deepEqual(contractBreaks(hitl, deletes), ["extra@1: sideEffect changed write -> destructive"]);
  });

  test("in Auto Mode, a second secret given to more operations, no longer optional, or new waits for the owner", async () => {
    for (const [what, edit] of [
      ["given to health too", (m: any) => m.requires.secrets[1].operations.push("health@1")],
      ["no longer optional", (m: any) => delete m.requires.secrets[1].optional],
      ["a new optional secret", (m: any) => m.requires.secrets.push({ name: "THIRD", description: "A third", optional: true, operations: ["connect@1"] })],
    ] as const) {
      const held = await change(edit);
      assert.equal(held.status, "review", `${what}: ${held.log.join("\n")}`);
      await t.platform.rejectBuild(USER, held.buildId);
    }
  });
});
