// SPDX-License-Identifier: AGPL-3.0-or-later
// Hosted (HEWN_HOSTED), Hewn may be suspended when idle, so it offers agents no standing stream: a session's GET gets
// 405, which MCP's client takes without retrying. Requests and calls work as before, and a changed tool list shows at
// the next tools/list. Self-hosted, the standing stream is still there.
import assert from "node:assert/strict";
import type { Server } from "node:http";
import { after, before, describe, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { USER } from "@hewntools/core/auth.ts";
import { nodeSurfaceHost } from "@hewntools/test-host/surface.ts";
import { serverUrl, startServer } from "@hewntools/test-host/server.ts";
import { installSeed, setup, TOKENS } from "./helpers.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

for (const hosted of [true, false]) {
  describe(hosted ? "hosted: no standing stream" : "self-hosted: the standing stream as before", () => {
    let t: ReturnType<typeof setup>;
    let server: Server;
    let url: string;

    before(async () => {
      t = setup();
      await installSeed(t.platform);
      server = await startServer(t.platform, 0, (port) => {
        const host = nodeSurfaceHost(t.home, { port });
        if (hosted) Object.defineProperty(host, "hosted", { get: () => ({}) });
        return host;
      });
      url = serverUrl(server);
    });
    after(async () => {
      await new Promise((r) => server.close(r));
      t.cleanup();
    });

    /** An agent's client, with every request it sends to Hewn written down, and each answer's status once it comes
     *  (a stream's may come only with its first chunk). */
    const agent = async () => {
      const sent: string[] = [];
      const answered: string[] = [];
      const c = new Client({ name: "agent", version: "0" });
      await c.connect(
        new StreamableHTTPClientTransport(new URL(url), {
          requestInit: { headers: { Authorization: `Bearer ${TOKENS.codex}` } },
          fetch: async (input, init) => {
            const method = init?.method ?? "GET";
            sent.push(method);
            const res = await fetch(input, init);
            answered.push(`${method} ${res.status}`);
            return res;
          },
        }),
      );
      return { c, sent, answered };
    };

    test(hosted ? "the client's GET gets 405 once; it doesn't ask again, and sends nothing while nothing is asked" : "the client's GET is held open as its stream", async () => {
      const { c, sent, answered } = await agent();
      // It says it pushes tool list changes only where it can.
      assert.equal(!!c.getServerCapabilities()?.tools?.listChanged, !hosted);
      await sleep(1500);
      assert.deepEqual(sent, ["POST", "POST", "GET"], "initialize, initialized, and one GET: nothing after");
      // Hosted, the GET is answered at once; self-hosted it's a stream that stays open (no answer to note yet).
      assert.deepEqual(answered, hosted ? ["POST 200", "POST 202", "GET 405"] : ["POST 200", "POST 202"]);
      await c.close();
    });

    test("requests and calls work; a changed tool list shows at the next tools/list", async () => {
      const { c } = await agent();
      const described = async () => (await c.listTools()).tools.find((x) => x.name === "capabilities_invoke")!.description!;
      assert.match(await described(), /running-log/);
      const r = await c.callTool({ name: "capabilities_invoke", arguments: { capabilityId: "running-log", operation: "get_summary" } });
      assert.notEqual(r.isError, true, JSON.stringify(r));
      t.platform.setCapabilityAgent(USER, "running-log", "codex", false);
      await sleep(300);
      assert.doesNotMatch(await described(), /running-log/);
      t.platform.setCapabilityAgent(USER, "running-log", "codex", true);
      await c.close();
    });

    if (hosted)
      test("a raw GET: 405 with Allow, in JSON-RPC's shape", async () => {
        const init = await fetch(url, {
          method: "POST",
          headers: { authorization: `Bearer ${TOKENS.codex}`, accept: "application/json, text/event-stream", "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } }),
        });
        const sid = init.headers.get("mcp-session-id")!;
        await init.text();
        const r = await fetch(url, { headers: { authorization: `Bearer ${TOKENS.codex}`, accept: "text/event-stream", "mcp-session-id": sid } });
        assert.equal(r.status, 405);
        assert.equal(r.headers.get("allow"), "POST, DELETE");
        assert.equal(((await r.json()) as { error: { code: number } }).error.code, -32000);
        // Unsigned, it's still the sign-in challenge.
        assert.equal((await fetch(url, { headers: { accept: "text/event-stream" } })).status, 401);
      });
  });
}
