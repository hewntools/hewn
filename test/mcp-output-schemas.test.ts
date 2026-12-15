// SPDX-License-Identifier: AGPL-3.0-or-later
// What the agent tools return: each one whose result has a fixed shape declares it (outputSchema), and a call's
// result is structured content that matches it, with the same result as text for apps that read only text.
import assert from "node:assert/strict";
import type { Server } from "node:http";
import { test } from "node:test";
import { Validator } from "@cfworker/json-schema";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { AGENT_TOOLS } from "@hewntools/spec/agents.ts";
import { serverUrl } from "@hewntools/test-host/server.ts";
import { installSeed, serve, setup, TOKENS } from "./helpers.ts";

test("every tool declares what it returns, but hewn_docs (plain text) and widgets_show (its widgets')", () => {
  assert.deepEqual(AGENT_TOOLS.filter((t) => !t.outputSchema).map((t) => t.name).sort(), ["hewn_docs", "widgets_show"]);
  for (const t of AGENT_TOOLS) if (t.outputSchema) assert.equal(t.outputSchema.type, "object", `${t.name}: structured content is an object`);
});

test("each one's results match it, as structured content and the same as text", async () => {
  const t = setup();
  await installSeed(t.platform);
  const server: Server = await serve(t.platform, t.home);
  // The SDK's client checks each result against its tool's outputSchema once it has listed the tools, as apps do.
  const c = new Client({ name: "agent", version: "0" });
  try {
    await c.connect(new StreamableHTTPClientTransport(new URL(serverUrl(server)), { requestInit: { headers: { Authorization: `Bearer ${TOKENS.claude}` } } }));
    const tools = (await c.listTools()).tools;
    for (const s of AGENT_TOOLS) assert.deepEqual(tools.find((x) => x.name === s.name)!.outputSchema, s.outputSchema, `${s.name}: listed as the spec has it`);

    const called = new Set<string>();
    const call = async (name: string, args: Record<string, unknown>): Promise<any> => {
      const r = await c.callTool({ name, arguments: args });
      const content = r.content as { type: string; text: string }[];
      assert.ok(!r.isError, `${name}: ${content[0]?.text}`);
      const schema = AGENT_TOOLS.find((x) => x.name === name)!.outputSchema!;
      const checked = new Validator(schema as any, "2020-12", false).validate(r.structuredContent);
      assert.ok(checked.valid, `${name}: ${JSON.stringify(checked.errors.slice(0, 3))}`);
      // The text stays as it was: the result's JSON (a list of schedules is wrapped only in structured content, which is an object); the check's is its report.
      if (name === "capabilities_check") {
        assert.match(content[0].text, /^(PASS|FAIL)/);
        assert.equal((r.structuredContent as { report: string }).report, content[0].text, "the report in structured content too");
      }
      else if (name === "schedules_list") assert.deepEqual(r.structuredContent, { schedules: JSON.parse(content[0].text) });
      else assert.deepEqual(r.structuredContent, JSON.parse(content[0].text), name);
      called.add(name);
      return r.structuredContent;
    };

    await call("capabilities_list", {});
    await call("capabilities_get", { capabilityId: "running-log" });
    await call("capabilities_invoke", { capabilityId: "running-log", operation: "record_run", input: { distanceKm: 5, durationSeconds: 1500 } });
    await call("capabilities_logs", { capabilityId: "running-log" });
    await call("schedules_propose", { capabilityId: "running-log", operation: "get_summary", cadence: "daily 07:00" });
    await call("schedules_list", {});
    await call("capabilities_request_access", { capabilityId: "running-log", note: "to test" });

    const pack = await call("capabilities_pack", { kind: "modify", capabilityId: "running-log" });
    const files = pack.files.filter((f: { path: string }) => !/^(CONTRACTS\.md|OTHER_TOOLS\.md|PLATFORM_UI\.css|owner-instructions\/)/.test(f.path));
    await call("capabilities_check", { files, capabilityId: "running-log" });
    const submitted = await call("capabilities_submit", { files, capabilityId: "running-log", request: "the same again", baseVersion: pack.baseVersion });
    assert.equal((await call("builds_wait", { buildId: submitted.buildId, timeoutSeconds: 60 })).status, "review");
    await call("builds_get", { buildId: submitted.buildId });
    assert.equal((await call("builds_cancel", { buildId: submitted.buildId })).status, "cancelled");

    // The builder fails each of these at once: what matters here is what the tools return.
    const fail = () => {
      throw new Error("no build here");
    };
    // The change waits at a gate, so the widgets queue behind it and both are on their way.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    t.queue(fail, fail, async () => (await gate, fail()), fail);
    const created = await call("capabilities_create", { name: "Reading List", purpose: "Books to read.", requirements: "Add a book; list them." });
    assert.equal((await t.platform.settle(created.buildId)).status, "failed");
    const retried = await call("builds_retry", { buildId: created.buildId });
    await t.platform.settle(retried.buildId);
    assert.ok((await call("builds_get", { buildId: created.buildId })).failure, "a failed build's failure");
    const changed = await call("capabilities_modify", { capabilityId: "running-log", request: "add a note field" });
    const widgets = await call("capabilities_add_widgets", { capabilityId: "running-log" });
    assert.deepEqual((await call("capabilities_get", { capabilityId: "running-log" })).changesComing.map((c: { buildId: string }) => c.buildId), [changed.buildId, widgets.buildId]);
    assert.equal((await call("builds_get", { buildId: widgets.buildId })).queued, true);
    assert.equal((await call("builds_wait", { buildId: changed.buildId, timeoutSeconds: 1 })).waitTimedOut, true);
    release();
    for (const b of [changed, widgets]) await t.platform.settle(b.buildId);

    assert.deepEqual([...called].sort(), AGENT_TOOLS.filter((x) => x.outputSchema).map((x) => x.name).sort(), "each one called");
  } finally {
    await c.close();
    await new Promise((r) => server.close(r));
    t.cleanup();
  }
});
