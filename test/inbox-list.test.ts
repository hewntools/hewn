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
import { installSeed, serve, setup, TOKENS } from "./helpers.ts";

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
    reader = store.issue(store.approveDirect("reader", ["inbox"], ["something-else"])).access_token;
    cookie = String((await get(`/auth?ticket=${t.platform.createWebTicket(USER)}`)).headers["set-cookie"]).split(";")[0];
    // Something of several kinds waits: an agent's schedule, a failed build, an agent asking to connect.
    t.platform.proposeSchedule(t.codex, { capabilityId: "running-log", operation: "get_summary", cadence: "daily 07:00", note: "morning" });
    t.platform.registry.insertBuild({ id: "b-failed", capabilityId: "running-log", kind: "modify", request: { request: "x" }, requestedBy: "user", baseVersion: 1, builder: "script" });
    t.platform.registry.updateBuild("b-failed", { status: "failed", log: ["FAILED: 1 of 3 tests didn't pass"] });
    const client = store.register({ client_name: "Asking Agent", redirect_uris: ["http://127.0.0.1:5000/callback"], token_endpoint_auth_method: "none" }) as { client_id: string };
    store.startAuthorization({ client_id: client.client_id, response_type: "code", code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", code_challenge_method: "S256", redirect_uri: "http://127.0.0.1:5000/callback", state: "s" }, { via: "local", issuer: "http://127.0.0.1:1" });
    // An agent locked out over two of the owner's stored keys in its work.
    // Its build is no row of the Inbox (gone from the recent ones, say): which tool and when, nothing else here says.
    t.platform.registry.setKv("keylocks", { [t.claude.id]: { buildId: "b-gone", capabilityId: "running-log", at: new Date().toISOString(), keys: ["STRAVA_TOKEN", "OPENAI_KEY"] } });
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
    // Rows for tools the agent can't see too: the Inbox is the owner's whole one. A key lock's, only who and that it
    // waits: never which keys, which tool or when (an agent, the locked one too, reads this).
    const plain = ({ kind, title, detail, severity, at }: Record<string, any>) => ({ kind, title, detail, severity, ...(at ? { at } : {}) });
    assert.deepEqual(got.items.map((n) => n.kind).sort(), before.map((n) => n.kind).sort(), "the same rows");
    assert.deepEqual(got.items.filter((n) => n.kind !== "key-lock").map(plain), before.filter((n) => n.kind !== "key-lock").map(plain), "in the same order");
    // A key lock sits last among the "danger" rows, wherever its time put it in the owner's Inbox: its place says no when.
    const lockAt = got.items.findIndex((n) => n.kind === "key-lock");
    assert.ok(got.items.slice(0, lockAt).every((n) => n.severity === "danger") && got.items.slice(lockAt + 1).every((n) => n.severity !== "danger"));
    assert.ok(before.findIndex((n) => n.kind === "key-lock") < before.findIndex((n) => n.kind === "build"), "the owner's Inbox puts it by its time, before the older failed build");
    assert.ok(lockAt > got.items.findIndex((n) => n.kind === "build"), "the agent's list doesn't");
    const lock = got.items.find((n) => n.kind === "key-lock")!;
    assert.match(before.find((n) => n.kind === "key-lock")!.detail, /STRAVA_TOKEN/, "the owner's Inbox names them");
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
    t.platform.registry.setKv("keylocks", { ...(locks as object), [t.codex.id]: { buildId: "b-failed", capabilityId: "running-log", at: new Date(Date.now() + 1000).toISOString(), keys: ["STRAVA_TOKEN"] } });
    try {
      const agent = await connect(url, reader);
      const got = (await agent.callTool({ name: "inbox_list", arguments: {} })).structuredContent as { items: Record<string, any>[] };
      await agent.close();
      const before = await webNeeds();
      const owners = before.find((n) => n.kind === "key-lock" && n.buildId === "b-failed")!;
      const build = got.items.find((n) => n.kind === "build")!;
      const whole = got.items.find((n) => n.kind === "key-lock" && n.title !== "claude-code")!;
      assert.deepEqual(whole, { kind: "key-lock", title: "Running Log", detail: `${owners.agentName} can't build until you look at the Inbox`, severity: "danger", at: build.at, link: `${url.replace(/\/mcp$/, "")}/#/` }, "linked to Home, where the lock is released, not to the build");
      assert.match(owners.detail, /STRAVA_TOKEN/, "the owner's Inbox names the key");
      assert.doesNotMatch(JSON.stringify(whole), /STRAVA|OPENAI|stored keys?/i, "the agent's never does, nor that it was a key");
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
