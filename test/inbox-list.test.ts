// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { USER } from "@hewntools/core/auth.ts";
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
    for (const kind of ["schedule", "build", "agent"]) assert.equal(before.filter((n) => n.kind === kind).length, 1, kind);
    const r = await agent.callTool({ name: "inbox_list", arguments: {} });
    assert.equal(r.isError, undefined);
    const got = r.structuredContent as { items: Record<string, any>[]; counts: Record<string, number>; total: number };
    assert.deepEqual(JSON.parse((r.content as { text: string }[])[0].text), got, "the same as text");
    // Rows for tools the agent can't see too: the Inbox is the owner's whole one.
    assert.deepEqual(
      got.items.map(({ kind, title, detail, severity, at }) => ({ kind, title, detail, severity, ...(at ? { at } : {}) })),
      before.map(({ kind, title, detail, severity, at }) => ({ kind, title, detail, severity, ...(at ? { at } : {}) })),
    );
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
});
