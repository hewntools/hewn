// SPDX-License-Identifier: AGPL-3.0-or-later
// Every agent tool has a title, the annotations are the reviewed list (a read-only one is a promise an app may skip
// its confirmation on), and the server says which Hewn it is.
import assert from "node:assert/strict";
import type { Server } from "node:http";
import { describe, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { AGENT_TOOLS, SCOPES } from "@hewntools/spec/agents.ts";
import { serverUrl } from "@hewntools/test-host/server.ts";
import { serve, setup } from "./helpers.ts";

/** Reviewed tool by tool: no call of these changes anything (the pull request says why for each). */
const READ_ONLY = ["builds_get", "builds_wait", "capabilities_check", "capabilities_get", "capabilities_list", "capabilities_logs", "hewn_docs", "inbox_list", "schedules_list", "widgets_show"];
/** A call can undo work. */
const DESTRUCTIVE = ["builds_cancel"];

describe("agent tools: titles, annotations, the server's version", () => {
  test("every tool has a title; the annotations are the reviewed list", () => {
    for (const t of AGENT_TOOLS) assert.ok(t.title.trim() && t.title.length <= 40 && !t.title.includes("_"), t.name);
    assert.deepEqual(AGENT_TOOLS.filter((t) => t.annotations?.readOnlyHint).map((t) => t.name).sort(), READ_ONLY);
    assert.deepEqual(AGENT_TOOLS.filter((t) => t.annotations?.destructiveHint).map((t) => t.name).sort(), DESTRUCTIVE);
    assert.ok(!AGENT_TOOLS.some((t) => t.annotations?.readOnlyHint && t.annotations.destructiveHint));
    assert.match(AGENT_TOOLS.find((t) => t.name === "capabilities_invoke")!.description, /depends on the operation: its sideEffect/);
    assert.equal(AGENT_TOOLS.find((t) => t.name === "capabilities_invoke")!.annotations, undefined, "no promise: it depends on the operation");
  });

  test("tools/list carries them, and initialize carries Hewn's version", async () => {
    const t = setup({ version: "0.4.99" });
    const server: Server = await serve(t.platform, t.home);
    const c = new Client({ name: "agent", version: "0" });
    try {
      // Every scope, so every tool is listed.
      const token = t.platform.agentStore.issue(t.platform.agentStore.approveDirect("every-scope", [...SCOPES])).access_token;
      await c.connect(new StreamableHTTPClientTransport(new URL(serverUrl(server)), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
      assert.deepEqual(c.getServerVersion(), { name: "hewn", version: "0.4.99" });
      const tools = (await c.listTools()).tools;
      assert.equal(tools.length, AGENT_TOOLS.length);
      for (const s of AGENT_TOOLS) {
        const x = tools.find((y) => y.name === s.name)!;
        assert.equal(x.title, s.title);
        assert.deepEqual(x.annotations, { title: s.title, ...s.annotations }, s.name);
      }
    } finally {
      await c.close();
      await new Promise((r) => server.close(r));
      t.cleanup();
    }
  });
});
