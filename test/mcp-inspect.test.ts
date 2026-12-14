// SPDX-License-Identifier: AGPL-3.0-or-later
// `hewn mcp --inspect`: Hewn's agent tools over stdio for a directory, from the same definitions a running Hewn
// serves, with nothing of an owner's: no home folder, no tool call.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { INSPECT_REFUSAL } from "@hewntools/host-workerd/mcp.ts";
import { VERSION } from "@hewntools/cli/supervisor/format.ts";
import { serverUrl } from "@hewntools/test-host/server.ts";
import { serve, setup, TOKENS } from "./helpers.ts";

const CLI = resolve(import.meta.dirname, "../packages/cli/src/cli.ts");

describe("hewn mcp --inspect", () => {
  let home: string;
  let inspect: Client;

  before(async () => {
    home = mkdtempSync(join(tmpdir(), "hewn-inspect-home-"));
    const env = Object.fromEntries(Object.entries(process.env).filter(([k, v]) => v !== undefined && !k.startsWith("HEWN_"))) as Record<string, string>;
    inspect = new Client({ name: "directory", version: "0" });
    await inspect.connect(new StdioClientTransport({ command: process.execPath, args: ["--disable-warning=ExperimentalWarning", CLI, "mcp", "--inspect"], env: { ...env, HOME: home }, cwd: home, stderr: "pipe" }));
  });
  after(async () => {
    await inspect.close();
    rmSync(home, { recursive: true, force: true });
  });

  test("answers initialize and tools/list; makes no home folder", async () => {
    assert.deepEqual(inspect.getServerVersion(), { name: "hewn", version: VERSION }, "the CLI's version");
    assert.match(inspect.getInstructions() ?? "", /^Hewn is the user's personal capability platform/);
    assert.ok((await inspect.listTools()).tools.length > 0);
    assert.deepEqual(readdirSync(home), [], "nothing written under HOME (no ~/.hewn)");
  });

  test("a tool call is refused with one sentence", async () => {
    const r = await inspect.callTool({ name: "capabilities_list", arguments: {} });
    assert.equal(r.isError, true);
    assert.deepEqual(r.content, [{ type: "text", text: INSPECT_REFUSAL }]);
  });

  test("the same definitions a real Hewn serves, less what it appends for its owner (the owner's tools, the models)", async () => {
    // An owner with no tools and no model limits, and an agent with every scope: every tool.
    const t = setup();
    const server: Server = await serve(t.platform, t.home);
    const real = new Client({ name: "agent", version: "0" });
    try {
      await real.connect(new StreamableHTTPClientTransport(new URL(serverUrl(server)), { requestInit: { headers: { Authorization: `Bearer ${TOKENS.claude}` } } }));
      const owner = (await real.listTools()).tools;
      const appended = owner.filter((x) => /\n\nThe user has no capabilities yet\.|\n\nModels you may ask for \(model\): /.test(x.description ?? "")).map((x) => x.name);
      assert.ok(appended.includes("capabilities_list") && appended.includes("capabilities_create"), "the real Hewn does append them");
      const stripped = owner.map((x) => ({ ...x, description: x.description!.replace("\n\nThe user has no capabilities yet.", "").replace(/\n\nModels you may ask for \(model\): [^\n]*$/, "") }));
      assert.deepEqual((await inspect.listTools()).tools, stripped);
    } finally {
      await real.close();
      await new Promise((r) => server.close(r));
      t.cleanup();
    }
  });
});
