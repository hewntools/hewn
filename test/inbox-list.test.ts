// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { AgentStore } from "@hewntools/core/agents.ts";
import { USER } from "@hewntools/core/auth.ts";
import { nodeSql } from "@hewntools/test-host/sql.ts";
import { serverUrl } from "@hewntools/test-host/server.ts";
import { FIXTURES, installFrom, installSeed, serve, setup, TOKENS } from "./helpers.ts";

async function connect(url: string, token: string) {
  const client = new Client({ name: "test", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  return client;
}

describe("inbox_list: what waits for the owner, over MCP", () => {
  let t: ReturnType<typeof setup>;
  let server: Server;
  let url: string;
  let reader: string;
  let cookie: string;
  const get = (path: string, headers: Record<string, string> = {}) =>
    new Promise<{ headers: Record<string, any>; body: string }>((res, rej) => {
      const port = (server.address() as AddressInfo).port;
      const r = request({ host: "127.0.0.1", port, path, headers: { host: `hewn.localhost:${port}`, "x-hewn-ui": "1", ...headers } }, (m) => {
        let body = "";
        m.on("data", (d) => (body += d));
        m.on("end", () => res({ headers: m.headers, body }));
      });
      r.on("error", rej);
      r.end();
    });
  const webNeeds = async () => JSON.parse((await get("/api/inbox", { cookie })).body).needs as Record<string, any>[];

  before(async () => {
    t = setup();
    await installSeed(t.platform);
    server = await serve(t.platform, t.home);
    url = serverUrl(server);
    const store = t.platform.agentStore;
    // An agent that may use every tool: the whole Inbox (one limited to some: below, hewn #496).
    reader = store.issue(store.approveDirect("reader", ["inbox"])).access_token;
    cookie = String((await get(`/auth?ticket=${t.platform.createWebTicket(USER)}`)).headers["set-cookie"]).split(";")[0];
    // Something of several kinds waits: an agent's schedule, a failed build, an agent asking to connect.
    t.platform.proposeSchedule(t.codex, { capabilityId: "running-log", operation: "get_summary", cadence: "daily 07:00", note: "morning" });
    t.platform.registry.insertBuild({ id: "b-failed", capabilityId: "running-log", kind: "modify", request: { request: "x" }, requestedBy: "user", baseVersion: 1, builder: "script" });
    t.platform.registry.updateBuild("b-failed", { status: "failed", log: ["FAILED: 1 of 3 tests didn't pass"] });
    const client = store.register({ client_name: "Asking Agent", redirect_uris: ["http://127.0.0.1:5000/callback"], token_endpoint_auth_method: "none" }) as { client_id: string };
    store.startAuthorization({ client_id: client.client_id, response_type: "code", code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", code_challenge_method: "S256", redirect_uri: "http://127.0.0.1:5000/callback", state: "s" }, { via: "local", issuer: "http://127.0.0.1:1" });
    // An agent locked out over two of the owner's stored keys in its work.
    // Its build is no row of the Inbox (gone from the recent ones, say): which tool and when, nothing else here says.
    t.platform.registry.setKv("keylocks", { [t.claude.id]: { buildId: "b-gone", capabilityId: "running-log", at: new Date().toISOString(), keys: ["your Strava secret", "your OpenAI secret"] } });
  });
  after(async () => {
    await new Promise((r) => server.close(r));
    t.cleanup();
  });

  test("for the same state, the rows are the web Inbox's, in its order, with a link each and counts by kind", async () => {
    const agent = await connect(url, reader);
    const listed = (await agent.listTools()).tools;
    const tool = listed.find((x) => x.name === "inbox_list")!;
    assert.ok(tool, "offered with the inbox scope");
    assert.equal(tool.annotations?.readOnlyHint, true);
    assert.deepEqual(listed.map((x) => x.name).sort(), ["hewn_docs", "inbox_list"], "the scope gives nothing else");

    const before = await webNeeds();
    // The machine's own notices (Claude Code's sign-in here) come along, whatever they are.
    for (const kind of ["schedule", "build", "agent", "key-lock"]) assert.equal(before.filter((n) => n.kind === kind).length, 1, kind);
    const r = await agent.callTool({ name: "inbox_list", arguments: {} });
    assert.equal(r.isError, undefined);
    const got = r.structuredContent as { items: Record<string, any>[]; counts: Record<string, number>; total: number };
    assert.deepEqual(JSON.parse((r.content as { text: string }[])[0].text), got, "the same as text");
    // Every row, for an agent that may use every tool. A key lock's, only who and that it waits: never which keys,
    // which tool or when (an agent, the locked one too, reads this).
    const plain = ({ kind, title, detail, severity, at }: Record<string, any>) => ({ kind, title, detail, severity, ...(at ? { at } : {}) });
    assert.deepEqual(got.items.map((n) => n.kind).sort(), before.map((n) => n.kind).sort(), "the same rows");
    assert.deepEqual(got.items.filter((n) => n.kind !== "key-lock").map(plain), before.filter((n) => n.kind !== "key-lock").map(plain), "in the same order");
    // A key lock sits last among the "danger" rows, wherever its time put it in the owner's Inbox: its place says no when.
    const lockAt = got.items.findIndex((n) => n.kind === "key-lock");
    assert.ok(got.items.slice(0, lockAt).every((n) => n.severity === "danger") && got.items.slice(lockAt + 1).every((n) => n.severity !== "danger"));
    assert.ok(before.findIndex((n) => n.kind === "key-lock") < before.findIndex((n) => n.kind === "build"), "the owner's Inbox puts it by its time, before the older failed build");
    assert.ok(lockAt > got.items.findIndex((n) => n.kind === "build"), "the agent's list doesn't");
    const lock = got.items.find((n) => n.kind === "key-lock")!;
    assert.match(before.find((n) => n.kind === "key-lock")!.detail, /^Your Strava and OpenAI secrets turned up/, "the owner's Inbox names them");
    assert.deepEqual(lock, { kind: "key-lock", title: "claude-code", detail: "can't build until you look at the Inbox", severity: "danger", link: `${url.replace(/\/mcp$/, "")}/#/` });
    assert.doesNotMatch(JSON.stringify({ ...lock, kind: "" }), /STRAVA|OPENAI|\bkeys?\b|running-log|Running Log/i);
    const origin = url.replace(/\/mcp$/, "");
    assert.equal(got.items.find((n) => n.kind === "build")!.link, `${origin}/#/b/b-failed`);
    assert.equal(got.items.find((n) => n.kind === "schedule")!.link, `${origin}/#/c/running-log`);
    assert.equal(got.items.find((n) => n.kind === "agent")!.link, `${origin}/#/agents`);
    const counts: Record<string, number> = {};
    for (const n of before) counts[n.kind] = (counts[n.kind] ?? 0) + 1;
    assert.deepEqual(got.counts, counts);
    assert.equal(got.total, before.length);

    // Nothing in it acts: the same rows wait afterwards, a call later too.
    assert.deepEqual(await webNeeds(), before);
    assert.deepEqual((await agent.callTool({ name: "inbox_list", arguments: {} })).structuredContent, got);
    await agent.close();
  });

  test("a key lock whose build is a row of its own says what that row says already: its tool and that build's time, where the owner's Inbox has it, linked to Home where the lock is released; never which keys (follow-up to #483)", async () => {
    const locks = t.platform.registry.getKv("keylocks");
    // A second agent, locked over the failed build that is a row of the Inbox.
    t.platform.registry.setKv("keylocks", { ...(locks as object), [t.codex.id]: { buildId: "b-failed", capabilityId: "running-log", at: new Date(Date.now() + 1000).toISOString(), keys: ["your Strava secret"] } });
    try {
      const agent = await connect(url, reader);
      const got = (await agent.callTool({ name: "inbox_list", arguments: {} })).structuredContent as { items: Record<string, any>[] };
      await agent.close();
      const before = await webNeeds();
      const owners = before.find((n) => n.kind === "key-lock" && n.buildId === "b-failed")!;
      const build = got.items.find((n) => n.kind === "build")!;
      const whole = got.items.find((n) => n.kind === "key-lock" && n.title !== "claude-code")!;
      assert.deepEqual(whole, { kind: "key-lock", title: "Running Log", detail: `${owners.agentName} can't build until you look at the Inbox`, severity: "danger", at: build.at, link: `${url.replace(/\/mcp$/, "")}/#/` }, "linked to Home, where the lock is released, not to the build");
      assert.match(owners.detail, /^Your Strava secret turned up/, "the owner's Inbox names the key");
      assert.doesNotMatch(JSON.stringify(whole), /STRAVA|OPENAI|stored (?:keys?|secrets?)|your secrets?/i, "the agent's never does, nor that it was a key");
      // In the owner's Inbox's order: the whole lock is where the owner's is, among the other rows.
      const order = (rows: Record<string, any>[]) => rows.filter((n) => !(n.kind === "key-lock" && (n.title === "claude-code" || n.agentName === "claude-code"))).map((n) => n.kind);
      assert.deepEqual(order(got.items), order(before));
      // The other lock, whose build is no row, is cut as before.
      assert.deepEqual(got.items.find((n) => n.title === "claude-code"), { kind: "key-lock", title: "claude-code", detail: "can't build until you look at the Inbox", severity: "danger", link: `${url.replace(/\/mcp$/, "")}/#/` });
    } finally {
      t.platform.registry.setKv("keylocks", locks);
    }
  });

  test("an agent without the scope is refused", async () => {
    const agent = await connect(url, TOKENS.claude);
    assert.ok(!(await agent.listTools()).tools.some((x) => x.name === "inbox_list"), "not offered");
    const r = await agent.callTool({ name: "inbox_list", arguments: {} });
    assert.equal(r.isError, true);
    assert.match((r.content as { text: string }[])[0].text, /"error": "not_found"/);
    await agent.close();

    // Taken away from an agent that had it: refused at its next call.
    const store = t.platform.agentStore;
    const id = store.approveDirect("narrowed", ["discover", "inbox"]);
    const narrowed = await connect(url, store.issue(id).access_token);
    assert.equal((await narrowed.callTool({ name: "inbox_list", arguments: {} })).isError, undefined);
    t.platform.updateAgent(USER, id, { scopes: ["discover"] });
    assert.equal((await narrowed.callTool({ name: "inbox_list", arguments: {} })).isError, true);
    await narrowed.close();
  });

  test("every agent is offered it, and the owner switches it on: it starts off", () => {
    const store = t.platform.agentStore;
    const ask = (scope?: string) => {
      const c = store.register({ client_name: `Asks ${scope ?? "nothing"}`, redirect_uris: ["http://127.0.0.1:5000/callback"], token_endpoint_auth_method: "none" }) as { client_id: string };
      store.startAuthorization({ client_id: c.client_id, response_type: "code", code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", code_challenge_method: "S256", redirect_uri: "http://127.0.0.1:5000/callback", state: "s", ...(scope ? { scope } : {}) }, { via: "local", issuer: "http://127.0.0.1:1" });
      return t.platform.pendingAgents(USER).find((p) => p.clientName === `Asks ${scope ?? "nothing"}`)!;
    };
    // An agent that names no scope (as the WWW-Authenticate challenge's, which names every one) asks for it too.
    const unnamed = ask();
    assert.deepEqual(unnamed.requested, ["discover", "invoke", "create", "modify", "inbox"]);
    assert.deepEqual(unnamed.suggested, ["discover", "invoke", "create", "modify"], "off until the owner switches it on");
    const named = ask("discover inbox");
    assert.deepEqual(named.requested, ["discover", "inbox"]);
    assert.deepEqual(named.suggested, ["discover"], "off until the owner switches it on");
    // Approved as suggested (the setup wizard's --yes, `hewn agents approve` without --scopes): without it.
    const { agentId } = t.platform.decideAgent(USER, named.id, { approve: true, name: "Named It" });
    assert.deepEqual([...store.get(agentId!)!.scopes], ["discover"]);
    // The owner may still give it: it asked.
    t.platform.updateAgent(USER, agentId!, { scopes: ["discover", "inbox"] });
    assert.deepEqual([...store.get(agentId!)!.scopes], ["discover", "inbox"]);
  });
});

// hewn #496: an agent limited to some tools, and polling with an etag.
describe("inbox_list for an agent limited to some tools, and its etag", () => {
  let t: ReturnType<typeof setup>;
  let server: Server;
  let url: string;
  type Answer = { items: Record<string, any>[]; counts: Record<string, number>; total: number; shown: number; more?: string; etag: string; unchanged: boolean };
  const call = async (token: string, args: Record<string, unknown> = {}) => {
    const agent = await connect(url, token);
    try {
      const r = await agent.callTool({ name: "inbox_list", arguments: args });
      assert.equal(r.isError, undefined, JSON.stringify(r.content));
      return { answer: r.structuredContent as Answer, text: (r.content as { text: string }[])[0].text };
    } finally {
      await agent.close();
    }
  };
  let everything: string;
  let runsOnly: string;
  let runsId: string;

  before(async () => {
    t = setup();
    await installSeed(t.platform);
    await installFrom(t.platform, join(FIXTURES, "ui-counter"), "UI Counter");
    server = await serve(t.platform, t.home);
    url = serverUrl(server);
    const store = t.platform.agentStore;
    everything = store.issue(store.approveDirect("everything", ["inbox"])).access_token;
    runsId = store.approveDirect("runs-only", ["inbox"], ["running-log"]);
    runsOnly = store.issue(runsId).access_token;
    // Rows about Running Log, about UI Counter, and about no tool (an agent asking to connect).
    t.platform.proposeSchedule(t.codex, { capabilityId: "running-log", operation: "get_summary", cadence: "daily 07:00", note: "morning" });
    for (const [id, cap] of [["b-runs", "running-log"], ["b-counter", "ui-counter"]]) {
      t.platform.registry.insertBuild({ id, capabilityId: cap, kind: "modify", request: { request: "x" }, requestedBy: "user", baseVersion: 1, builder: "script" });
      t.platform.registry.updateBuild(id, { status: "failed", log: ["FAILED: 1 of 3 tests didn't pass"] });
    }
    const client = store.register({ client_name: "Asking Agent", redirect_uris: ["http://127.0.0.1:5000/callback"], token_endpoint_auth_method: "none" }) as { client_id: string };
    store.startAuthorization({ client_id: client.client_id, response_type: "code", code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", code_challenge_method: "S256", redirect_uri: "http://127.0.0.1:5000/callback", state: "s" }, { via: "local", issuer: "http://127.0.0.1:1" });
  });
  after(async () => {
    await new Promise((r) => server.close(r));
    t.cleanup();
  });

  test("a tool-limited agent gets full rows for its tools and counts for the rest: its answer names no other tool, and no agent", async () => {
    const all = (await call(everything)).answer;
    const kinds = all.items.map((n) => n.kind);
    for (const k of ["schedule", "build", "agent"]) assert.ok(kinds.includes(k), k);
    assert.equal(all.shown, all.total, "every row, for an agent that may use every tool");
    assert.ok(all.items.some((n) => n.title === "UI Counter"));

    const { answer, text } = await call(runsOnly);
    // Its tool's rows, as the whole list has them, in its order.
    const ours = all.items.filter((n) => n.title === "Running Log");
    assert.deepEqual(answer.items, ours);
    assert.deepEqual(answer.items.map((n) => n.kind).sort(), ["build", "schedule"]);
    assert.equal(answer.shown, 2);
    // The rest only as counts: the whole Inbox's.
    assert.deepEqual(answer.counts, all.counts);
    assert.equal(answer.total, all.total);
    // Serialised, it holds no other tool's id or name, and nothing of the rows about no tool.
    for (const words of [text, JSON.stringify(answer)]) {
      assert.doesNotMatch(words, /ui-counter|UI Counter|b-counter/i, "no other tool's id or name");
      assert.doesNotMatch(words, /Asking Agent|#\/agents/, "nothing of a row about no tool");
    }
    // An agent switched off for one tool is limited too: that tool's rows are counts only.
    const store = t.platform.agentStore;
    const id = store.approveDirect("all-but-counter", ["inbox"]);
    store.setTool(id, "ui-counter", false);
    const but = (await call(store.issue(id).access_token)).answer;
    assert.doesNotMatch(JSON.stringify(but), /ui-counter|UI Counter|Asking Agent/);
    assert.deepEqual(but.items.map((n) => n.kind).sort(), ["build", "schedule"]);
  });

  test("a call with the last etag gets unchanged and no rows; after a change, the rows and a new etag", async () => {
    const first = (await call(runsOnly)).answer;
    // Bare hex: no quotes inside, nothing to escape.
    assert.match(first.etag, /^[0-9a-f]{24}$/);
    assert.equal(first.unchanged, false);
    const again = (await call(runsOnly, { etag: first.etag })).answer;
    assert.deepEqual(again, { unchanged: true, etag: first.etag }, "no rows");
    // An old etag, or one that was never given: the whole answer.
    assert.deepEqual((await call(runsOnly, { etag: "0" })).answer, first);
    // A change to its own tool's rows: the rows, and a new etag.
    t.platform.registry.insertBuild({ id: "b-runs-2", capabilityId: "running-log", kind: "modify", request: { request: "y" }, requestedBy: "user", baseVersion: 1, builder: "script" });
    t.platform.registry.updateBuild("b-runs-2", { status: "failed", log: ["FAILED: it broke"] });
    const changed = (await call(runsOnly, { etag: first.etag })).answer;
    assert.equal(changed.unchanged, false);
    assert.notEqual(changed.etag, first.etag);
    assert.equal(changed.shown, 3);
  });

  test("for a limited agent, a change to a row it doesn't get changes its etag only where a count moves", async () => {
    const first = (await call(runsOnly)).answer;
    const everyFirst = (await call(everything)).answer;
    // UI Counter's failed build fails again, newer: its row changes (its time), not how many rows there are.
    t.platform.registry.updateBuild("b-counter", { log: ["FAILED: something else"] });
    t.platform.registry.db.prepare("UPDATE builds SET updated_at = ? WHERE id = 'b-counter'").run(new Date(Date.now() + 60_000).toISOString());
    assert.deepEqual((await call(runsOnly, { etag: first.etag })).answer, { unchanged: true, etag: first.etag });
    assert.equal((await call(everything, { etag: everyFirst.etag })).answer.unchanged, false, "the whole list did change");
    // Another of UI Counter's rows: a count moves, so the answer does.
    t.platform.registry.insertBuild({ id: "b-counter-2", capabilityId: "ui-counter", kind: "modify", request: { request: "z" }, requestedBy: "user", baseVersion: 1, builder: "script" });
    t.platform.registry.updateBuild("b-counter-2", { status: "failed", log: ["FAILED: again"] });
    const moved = (await call(runsOnly, { etag: first.etag })).answer;
    assert.equal(moved.unchanged, false);
    assert.equal(moved.counts.build, first.counts.build + 1);
    assert.doesNotMatch(JSON.stringify(moved), /ui-counter|UI Counter/);
  });

  test("for a limited agent, two rows it doesn't get swapping places leave its etag alone", async () => {
    // Two hidden "warn" rows of different kinds, in time order: the agent asking to connect, and a schedule UI Counter
    // was asked to run. Moving the schedule's time from long before the other to long after swaps their places.
    const s = t.platform.proposeSchedule(t.codex, { capabilityId: "ui-counter", operation: "get", cadence: "daily 08:00", note: "swap" });
    const at = (when: string) => t.platform.registry.db.prepare("UPDATE schedules SET created_at = ? WHERE id = ?").run(when, s.id);
    try {
      at("2000-01-01T00:00:00.000Z");
      const before = (await call(runsOnly)).answer;
      const order = async () => (await call(everything)).answer.items.filter((n) => n.kind === "agent" || (n.kind === "schedule" && n.title === "UI Counter")).map((n) => n.kind);
      const was = await order();
      at("2999-01-01T00:00:00.000Z");
      assert.notDeepEqual(await order(), was, "the two rows did swap in the owner's Inbox");
      const after = (await call(runsOnly, { etag: before.etag })).answer;
      assert.deepEqual(after, { unchanged: true, etag: before.etag });
    } finally {
      t.platform.deleteSchedule(USER, s.id);
    }
  });

  test("an etag that isn't one is refused: too long, or not a string", async () => {
    for (const etag of ["x".repeat(101), 5]) {
      const agent = await connect(url, runsOnly);
      const r = await agent.callTool({ name: "inbox_list", arguments: { etag } });
      await agent.close();
      assert.equal(r.isError, true, JSON.stringify(etag));
      assert.match((r.content as { text: string }[])[0].text, /invalid_request/, JSON.stringify(etag));
    }
  });

  test("a row about its tool that names a tool it may not see says another tool instead; one with fewer rows than the Inbox links to Home", async () => {
    // Run Feeder asks to write to Running Log: its grant row names Running Log.
    await installFrom(t.platform, join(FIXTURES, "run-feeder"), "Run Feeder");
    const store = t.platform.agentStore;
    const feederOnly = store.issue(store.approveDirect("feeder-only", ["inbox"], ["run-feeder"])).access_token;
    const both = store.issue(store.approveDirect("feeder-and-runs", ["inbox"], ["run-feeder", "running-log"])).access_token;
    try {
      const feederRow = (a: Answer) => a.items.find((n) => n.title === "Run Feeder")!;
      const whole = (await call(everything)).answer;
      assert.match(feederRow(whole).detail, /Running Log/, "the owner's Inbox names it");
      // An agent that may see Running Log too reads the same row.
      assert.deepEqual(feederRow((await call(both)).answer), feederRow(whole));
      // One that may not: the row, with another tool in its words, and nothing of Running Log anywhere.
      const { answer, text } = await call(feederOnly);
      assert.equal(feederRow(answer).detail, feederRow(whole).detail.replace("Running Log", "another app"));
      for (const words of [text, JSON.stringify(answer)]) assert.doesNotMatch(words, /Running Log|running-log/);
      // Fewer rows than the Inbox has: Home, where they all are. Every row: no such link.
      assert.ok(answer.shown < answer.total);
      assert.equal(answer.more, `${url.replace(/\/mcp$/, "")}/#/`);
      assert.equal(whole.more, undefined);
    } finally {
      t.platform.archive(USER, "run-feeder");
    }
  });

  test("a limited agent with none of its tools' rows in the Inbox still gets the counts and Home's link", async () => {
    const store = t.platform.agentStore;
    const none = store.issue(store.approveDirect("nothing-waits", ["inbox"], ["no-such-tool"])).access_token;
    const { answer } = await call(none);
    assert.equal(answer.shown, 0);
    assert.ok(answer.total > 0);
    assert.equal(answer.more, `${url.replace(/\/mcp$/, "")}/#/`);
  });

  test("a cut key-lock row is decided without its tool: the locked agent gets its own wherever the lock is, another limited agent only the count", async () => {
    const store = t.platform.agentStore;
    const counterId = store.approveDirect("counter-only", ["inbox"], ["ui-counter"]);
    const counterOnly = store.issue(counterId).access_token;
    // A lock on runs-only whose build isn't a row (cut), on a tool it may see, then on one it may not.
    const lockOn = (capabilityId: string) => t.platform.registry.setKv("keylocks", { [runsId]: { buildId: "b-not-a-row", capabilityId, at: new Date().toISOString(), keys: ["STRAVA_TOKEN"] } });
    const locks = (a: Answer) => a.items.filter((n) => n.kind === "key-lock");
    try {
      lockOn("running-log");
      const ownVisible = (await call(runsOnly)).answer;
      const otherVisible = (await call(counterOnly)).answer;
      lockOn("ui-counter");
      const ownHidden = (await call(runsOnly)).answer;
      const otherHidden = (await call(counterOnly)).answer;
      // Its own lock: the same cut row either way, and nothing of the tool.
      assert.equal(locks(ownVisible).length, 1);
      assert.deepEqual(locks(ownHidden), locks(ownVisible));
      assert.equal(locks(ownVisible)[0].title, "runs-only");
      assert.doesNotMatch(JSON.stringify(locks(ownHidden)), /ui-counter|UI Counter|running-log|Running Log|STRAVA/);
      // Another agent's lock: counted, never a row, whichever tool it's on (one this agent may see or not).
      for (const a of [otherVisible, otherHidden]) {
        assert.deepEqual(locks(a), []);
        assert.equal(a.counts["key-lock"], 1);
      }
      // So each agent's answer is the same whichever tool the lock is on: nothing to learn from it.
      assert.equal(ownHidden.etag, ownVisible.etag);
      assert.equal(otherHidden.etag, otherVisible.etag);
    } finally {
      t.platform.registry.setKv("keylocks", {});
    }
  });
});

describe("inbox: agents approved before it was a scope", () => {
  test("one that asked for the four scopes there were is offered it, off; one that asked for fewer isn't; nothing is granted", () => {
    const dir = mkdtempSync(join(tmpdir(), "hewn-inbox-offer-"));
    try {
      const sql = nodeSql(join(dir, "hewn.db"));
      new AgentStore(sql);
      // As a Hewn from before left them: the step not run yet, two agents approved then.
      sql.exec("DELETE FROM agent_steps");
      const add = (id: string, scopes: string[], max: string[]) =>
        sql.prepare("INSERT INTO agents (id, name, client_id, scopes, max_scopes, capabilities, via, created_at) VALUES (?, ?, NULL, ?, ?, '\"*\"', 'local', ?)").run(id, id, JSON.stringify(scopes), JSON.stringify(max), new Date().toISOString());
      add("default-four", ["discover", "invoke"], ["discover", "invoke", "create", "modify"]);
      add("asked-fewer", ["discover"], ["discover", "invoke"]);
      const store = new AgentStore(sql);
      const byId = (id: string) => store.list().find((a) => a.id === id)!;
      assert.deepEqual(byId("default-four").maxScopes, ["discover", "invoke", "create", "modify", "inbox"], "its switch shows");
      assert.deepEqual([...store.get("default-four")!.scopes], ["discover", "invoke"], "and is off");
      assert.deepEqual(byId("asked-fewer").maxScopes, ["discover", "invoke"]);
      assert.deepEqual([...store.get("asked-fewer")!.scopes], ["discover"]);
      // Once: an agent that asks for just those four later, by name, isn't widened at the next start.
      add("named-four", ["discover"], ["discover", "invoke", "create", "modify"]);
      const again = new AgentStore(sql);
      assert.deepEqual(again.list().find((a) => a.id === "named-four")!.maxScopes, ["discover", "invoke", "create", "modify"]);
      assert.deepEqual(again.list().find((a) => a.id === "default-four")!.maxScopes, ["discover", "invoke", "create", "modify", "inbox"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
