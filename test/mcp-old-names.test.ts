// SPDX-License-Identifier: AGPL-3.0-or-later
// The agent tools' old names (capabilities_*), renamed apps_* in 0.5.0 and answered through 0.5.x: each old name
// answered in the old words (capabilityId, the list's capabilities, capability:<id>/<op> grants) with the note that it
// goes in 0.6.0, the list showing only the new names unless its switch says both, and the new names in the new words.
// REMOVED IN 0.6.0, with spec/src/agents-old.ts.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { Validator } from "@cfworker/json-schema";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createMcpServer, inspectServer, manifestWords } from "@hewntools/host-workerd/mcp.ts";
import { AGENT_TOOLS, SCOPES } from "@hewntools/spec/agents.ts";
import { OLD_AGENT_TOOL_NAMES, OLD_AGENT_TOOLS, OLD_TOOL_NOTE_FIELD, oldToolNote } from "@hewntools/spec/agents-old.ts";
import { serverUrl } from "@hewntools/test-host/server.ts";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { editJson, FIXTURES, installFrom, installSeed, serve, setup } from "./helpers.ts";

/**
 * widget-counter as "Own Words": an app whose own input field is named capabilityId and whose output and thrown error
 * carry a grant's words. What it says is its own, and no tool's words are put on it.
 */
function ownWords(): string {
  const dir = mkdtempSync(join(tmpdir(), "hewn-own-words-"));
  cpSync(join(FIXTURES, "widget-counter"), dir, { recursive: true });
  const obj = { type: "object", required: ["capabilityId"], additionalProperties: false, properties: { capabilityId: { type: "string" } } };
  editJson(join(dir, "app.json"), (m) => {
    m.id = "own-words";
    m.name = "Own Words";
    m.operations.push({ name: "lookup", description: "Look one up", version: 1, sideEffect: "read", inputSchema: obj, outputSchema: { type: "object" } });
  });
  editJson(join(dir, "tests", "cases.json"), (cases) => {
    cases.push({ name: "lookup", operation: "lookup", input: { capabilityId: "a" }, expect: { capabilityId: "a", grant: "capability:running-log/record_run@1" } });
  });
  const index = join(dir, "src", "index.ts");
  const lookup = `  "lookup@1": (input: { capabilityId: string }) => {
    if (input.capabilityId === "fail") throw new Error("no capabilityId fail: it needs capability:running-log/record_run@1");
    return { capabilityId: input.capabilityId, grant: "capability:running-log/record_run@1" };
  },
`;
  writeFileSync(index, readFileSync(index, "utf8").replace("export const operations = {\n", `export const operations = {\n${lookup}`));
  return dir;
}

const OLD = Object.keys(OLD_AGENT_TOOL_NAMES);

test("the spec: eleven old names, each to its apps_* tool, none of them in AGENT_TOOLS", () => {
  assert.equal(OLD.length, 11);
  for (const [old, name] of Object.entries(OLD_AGENT_TOOL_NAMES)) {
    assert.equal(name, old.replace(/^capabilities_/, "apps_"));
    assert.ok(AGENT_TOOLS.some((t) => t.name === name), name);
  }
  assert.ok(!AGENT_TOOLS.some((t) => t.name.startsWith("capabilities_")));
  // Every word an agent reads in AGENT_TOOLS says app: no capability, no capabilityId, but the kept tools' old id and
  // apps_list's word on what apps were called before 0.5.0 (skill.test pins it).
  for (const t of AGENT_TOOLS) assert.doesNotMatch(JSON.stringify({ ...t, outputSchema: undefined }).replace("called tools or capabilities before Hewn 0.5.0", ""), /capabilit(y|ies)(?!\.json)/i, t.name);
  // The old definitions are in the old words.
  const get = OLD_AGENT_TOOLS.find((t) => t.name === "capabilities_get")!;
  assert.deepEqual(get.inputSchema.required, ["capabilityId"]);
  assert.ok("capabilityId" in get.inputSchema.properties! && !("appId" in get.inputSchema.properties!));
  assert.deepEqual(OLD_AGENT_TOOLS.find((t) => t.name === "capabilities_list")!.outputSchema!.required, ["capabilities", "connections"]);
  assert.deepEqual((OLD_AGENT_TOOLS.find((t) => t.name === "capabilities_create")!.inputSchema.properties!.kind as { enum: string[] }).enum, ["capability", "connection"]);
});

test("a manifest in each set of words: requires.apps and kind app, or requires.capabilities and kind capability, never both", () => {
  const dep = [{ id: "running-log", operations: ["record_run@1"] }];
  for (const given of [{ capabilities: dep }, { apps: dep }, { capabilities: dep, apps: dep }]) {
    assert.deepEqual(manifestWords({ id: "x", requires: { hosts: ["a.example"], ...given } }, "apps").requires, { hosts: ["a.example"], apps: dep });
    assert.deepEqual(manifestWords({ id: "x", requires: { hosts: ["a.example"], ...given } }, "old").requires, { hosts: ["a.example"], capabilities: dep });
  }
  assert.equal(manifestWords({ kind: "capability" }, "apps").kind, "app");
  assert.equal(manifestWords({ kind: "app" }, "old").kind, "capability");
  assert.equal(manifestWords({ kind: "connection" }, "apps").kind, "connection");
  assert.equal(manifestWords({ kind: "connection" }, "old").kind, "connection");
  assert.deepEqual(manifestWords({ id: "x" }, "apps"), { id: "x" }, "no requires, no kind: as it was");
});

describe("old names over MCP", () => {
  const t = setup();
  let server: Server;
  let c: Client;
  const connect = async (scopes: string[] = [...SCOPES]) => {
    const token = t.platform.agentStore.issue(t.platform.agentStore.approveDirect(`agent-${Math.random().toString(36).slice(2, 8)}`, scopes as any)).access_token;
    const client = new Client({ name: "agent", version: "0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(serverUrl(server)), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    return client;
  };

  const own = ownWords();
  before(async () => {
    await installSeed(t.platform);
    await installFrom(t.platform, join(FIXTURES, "run-feeder"));
    await installFrom(t.platform, join(FIXTURES, "widget-counter"));
    await installFrom(t.platform, own);
    server = await serve(t.platform, t.home);
    c = await connect();
  });
  after(async () => {
    await c.close();
    await new Promise((r) => server.close(r));
    t.cleanup();
    rmSync(own, { recursive: true, force: true });
  });

  test("tools/list shows the apps_* names and no old one", async () => {
    const names = (await c.listTools()).tools.map((x) => x.name);
    for (const old of OLD) assert.ok(!names.includes(old), old);
    for (const name of Object.values(OLD_AGENT_TOOL_NAMES)) assert.ok(names.includes(name), name);
  });

  test("each old name is answered as before: the old inputs, the old result, and the note that it goes", async () => {
    const called = new Set<string>();
    const call = async (name: string, args: Record<string, unknown>): Promise<any> => {
      const r = await c.callTool({ name, arguments: args });
      const content = r.content as { type: string; text: string }[];
      assert.ok(!r.isError, `${name}: ${content[0]?.text}`);
      const note = oldToolNote(name);
      assert.match(note, new RegExp(`^${name} is removed in Hewn 0\\.6\\.0: call ${OLD_AGENT_TOOL_NAMES[name]} instead`));
      const sc = r.structuredContent as Record<string, unknown>;
      assert.equal(sc[OLD_TOOL_NOTE_FIELD], note, `${name}: the note, as a field of its own`);
      assert.ok(!("appId" in sc), `${name}: no new word in an old answer`);
      if (name === "capabilities_check") assert.equal(content.at(-1)!.text, note, "a tool that shapes its own text gets the note as its last text");
      else assert.deepEqual(sc, JSON.parse(content[0].text), `${name}: the text is the same result`);
      // The old tool's schema, in the old words: what a client that listed it before the update checks.
      const schema = OLD_AGENT_TOOLS.find((x) => x.name === name)!.outputSchema!;
      const checked = new Validator(schema as any, "2020-12", false).validate(sc);
      assert.ok(checked.valid, `${name}: ${JSON.stringify(checked.errors.slice(0, 3))}`);
      called.add(name);
      return sc;
    };

    const list = await call("capabilities_list", {});
    assert.deepEqual(list.capabilities.map((x: { id: string }) => x.id).sort(), ["own-words", "run-feeder", "running-log", "widget-counter"]);
    assert.ok(!("apps" in list));
    const got = await call("capabilities_get", { capabilityId: "run-feeder" });
    assert.deepEqual(got.requires.capabilities, [{ id: "running-log", operations: ["record_run@1", "list_runs@1"] }]);
    assert.ok(!("apps" in got.requires));
    assert.ok(got.status.pendingGrants.includes("capability:running-log/record_run@1"), JSON.stringify(got.status));
    const ran = await call("capabilities_invoke", { capabilityId: "running-log", operation: "record_run", input: { distanceKm: 5, durationSeconds: 1500 } });
    assert.equal(ran.capabilityId, "running-log");
    assert.equal((await call("capabilities_logs", { capabilityId: "running-log", n: 1 })).capabilityId, "running-log");
    const asked = await call("capabilities_request_access", { capabilityId: "run-feeder", note: "to test" });
    assert.ok(asked.pendingGrants.includes("capability:running-log/record_run@1"), "the old grant words");

    const pack = await call("capabilities_pack", { kind: "modify", capabilityId: "running-log" });
    assert.equal(pack.capabilityId, "running-log");
    assert.match(pack.next, /capabilities_check with capabilityId .* capabilities_submit with capabilityId/, pack.next);
    assert.doesNotMatch(pack.next, /apps_|appId/, "the next step in the old words");
    const files = pack.files.filter((f: { path: string }) => !/^(CONTRACTS\.md|OTHER_APPS\.md|PLATFORM_UI\.css|owner-instructions\/)/.test(f.path));
    await call("capabilities_check", { files, capabilityId: "running-log", screenshots: false });
    const submitted = await call("capabilities_submit", { files, capabilityId: "running-log", request: "the same again", baseVersion: pack.baseVersion });
    assert.equal(submitted.capabilityId, "running-log");
    await t.platform.settle(submitted.buildId);
    assert.ok(!(await c.callTool({ name: "builds_cancel", arguments: { buildId: submitted.buildId } })).isError, "out of the way of the change below");

    const fail = () => {
      throw new Error("no build here");
    };
    t.queue(fail, fail, fail);
    const created = await call("capabilities_create", { name: "Reading List", purpose: "Books to read.", requirements: "Add a book; list them.", kind: "app" });
    assert.equal(created.capabilityId, "reading-list", "the old name takes the new kind too");
    assert.equal(created.request.kind, "capability");
    await t.platform.settle(created.buildId);
    const changed = await call("capabilities_modify", { capabilityId: "running-log", request: "add a note field" });
    assert.equal(changed.request.capabilityId, "running-log");
    await t.platform.settle(changed.buildId);
    const widgets = await call("capabilities_add_widgets", { capabilityId: "running-log" });
    await t.platform.settle(widgets.buildId);

    assert.deepEqual([...called].sort(), [...OLD].sort(), "each old name called");
  });

  test("an old name's refusal carries the note too, and the scopes are its new tool's", async () => {
    const r: any = await c.callTool({ name: "capabilities_get", arguments: { capabilityId: "nope" } });
    assert.equal(r.isError, true);
    const err = JSON.parse(r.content[0].text);
    assert.equal(err.error, "not_found");
    assert.equal(err[OLD_TOOL_NOTE_FIELD], oldToolNote("capabilities_get"));
    // appId is the new tool's word: refused, never ignored (a pack given it would treat the files as a new app).
    for (const name of ["capabilities_get", "capabilities_pack"]) {
      const given: any = await c.callTool({ name, arguments: { appId: "running-log", ...(name === "capabilities_pack" ? { kind: "modify" } : {}) } });
      assert.equal(given.isError, true, name);
      const e = JSON.parse(given.content[0].text);
      assert.equal(e.message, `${name} takes capabilityId: appId belongs to ${OLD_AGENT_TOOL_NAMES[name]}`);
      assert.equal(e[OLD_TOOL_NOTE_FIELD], oldToolNote(name));
    }
    const reader = await connect(["discover"]);
    try {
      const refused: any = await reader.callTool({ name: "capabilities_invoke", arguments: { capabilityId: "running-log", operation: "get_summary" } });
      assert.equal(refused.isError, true);
      assert.match(refused.content[0].text, /unknown tool capabilities_invoke/, "no invoke scope: not offered under either name");
    } finally {
      await reader.close();
    }
  });

  test("the apps_* tools say app: appId in and out, apps, app:<id>/<op>, kind app; capabilityId is refused", async () => {
    const parse = (r: any) => JSON.parse(r.content[0].text);
    const list = parse(await c.callTool({ name: "apps_list", arguments: {} }));
    assert.ok(Array.isArray(list.apps) && !("capabilities" in list));
    const got = parse(await c.callTool({ name: "apps_get", arguments: { appId: "run-feeder" } }));
    assert.deepEqual(got.requires.apps, [{ id: "running-log", operations: ["record_run@1", "list_runs@1"] }]);
    assert.ok(!("capabilities" in got.requires));
    assert.ok(got.status.pendingGrants.includes("app:running-log/record_run@1"), JSON.stringify(got.status));
    assert.ok(!got.status.pendingGrants.some((g: string) => g.startsWith("capability:")));
    const asked = parse(await c.callTool({ name: "apps_request_access", arguments: { appId: "run-feeder", note: "to test" } }));
    assert.ok(asked.pendingGrants.includes("app:running-log/record_run@1"));
    // A refusal's details are in the same words: run-feeder waits for its grant.
    const notReady = parse(await c.callTool({ name: "apps_invoke", arguments: { appId: "run-feeder", operation: "feed", input: { runs: [] } } }));
    assert.equal(notReady.error, "not_ready");
    assert.ok(notReady.details.pendingGrants.includes("app:running-log/record_run@1"), JSON.stringify(notReady.details));
    const oldNotReady = parse(await c.callTool({ name: "capabilities_invoke", arguments: { capabilityId: "run-feeder", operation: "feed", input: { runs: [] } } }));
    assert.ok(oldNotReady.details.pendingGrants.includes("capability:running-log/record_run@1"), "the old name: the old words");
    const ran = parse(await c.callTool({ name: "apps_invoke", arguments: { appId: "running-log", operation: "get_summary" } }));
    assert.equal(ran.appId, "running-log");
    assert.ok(!("capabilityId" in ran) && !(OLD_TOOL_NOTE_FIELD in ran));

    const refused: any = await c.callTool({ name: "apps_get", arguments: { capabilityId: "running-log" } });
    assert.equal(refused.isError, true);
    assert.match(parse(refused).message, /^apps_get takes appId, the app's id: capabilityId is its old name$/);
    // A refusal from the platform names the id as the new tool does.
    const noId: any = await c.callTool({ name: "apps_pack", arguments: { kind: "modify" } });
    assert.match(parse(noId).message, /^appId: /);

    const fail = () => {
      throw new Error("no build here");
    };
    t.queue(fail, fail);
    const created = parse(await c.callTool({ name: "apps_create", arguments: { name: "Bike Log", purpose: "Rides.", requirements: "Log a ride.", kind: "app" } }));
    assert.equal(created.appId, "bike-log");
    assert.ok(!JSON.stringify(created).includes("capabilit"), JSON.stringify(created));
    assert.equal(created.request.kind, "app");
    await t.platform.settle(created.buildId);
    const odd: any = await c.callTool({ name: "apps_create", arguments: { name: "X", purpose: "x", requirements: "x", kind: "thing" } });
    assert.match(parse(odd).message, /^kind must be "app" or "connection"$/);

    // A build tool that kept its name: appId, and capabilityId beside it until 0.6.0.
    const b = parse(await c.callTool({ name: "builds_get", arguments: { buildId: created.buildId } }));
    assert.equal(b.appId, "bike-log");
    assert.equal(b.capabilityId, "bike-log");
    const modified = parse(await c.callTool({ name: "apps_modify", arguments: { appId: "running-log", request: "a pace column" } }));
    assert.deepEqual([modified.appId, modified.request.appId, "capabilityId" in modified.request], ["running-log", "running-log", false], JSON.stringify(modified.request));
    await t.platform.settle(modified.buildId);
  });

  test("widgets_show and schedules_* take appId or capabilityId (both naming different apps: refused), and return both", async () => {
    const parse = (r: any) => JSON.parse(r.content[0].text);
    const proposed = parse(await c.callTool({ name: "schedules_propose", arguments: { appId: "running-log", operation: "get_summary", cadence: "daily 07:00" } }));
    assert.equal(proposed.appId, "running-log");
    assert.equal(proposed.capabilityId, "running-log");
    const old = parse(await c.callTool({ name: "schedules_list", arguments: { capabilityId: "running-log" } }));
    assert.ok(old.length >= 1 && old.every((s: { appId: string; capabilityId: string }) => s.appId === "running-log" && s.capabilityId === "running-log"));
    assert.deepEqual(parse(await c.callTool({ name: "schedules_list", arguments: { appId: "running-log" } })), old);
    const both: any = await c.callTool({ name: "schedules_list", arguments: { appId: "running-log", capabilityId: "run-feeder" } });
    assert.equal(both.isError, true);
    assert.match(parse(both).message, /appId and capabilityId name different apps/);
    const same = await c.callTool({ name: "schedules_list", arguments: { appId: "running-log", capabilityId: "running-log" } });
    assert.ok(!same.isError);
    for (const [name, args] of [
      ["widgets_show", { widget: "count" }],
      ["schedules_propose", { operation: "get_summary", cadence: "daily 08:00" }],
    ] as const) {
      const two: any = await c.callTool({ name, arguments: { appId: "widget-counter", capabilityId: "running-log", ...args } });
      assert.equal(two.isError, true, name);
      assert.match(parse(two).message, /appId and capabilityId name different apps: send appId alone/, name);
    }
    for (const id of [{ appId: "widget-counter" }, { capabilityId: "widget-counter" }]) {
      const shown: any = await c.callTool({ name: "widgets_show", arguments: { ...id, widget: "count" } });
      assert.ok(!shown.isError, shown.content[0].text);
      assert.equal(shown.structuredContent.appId, "widget-counter");
      assert.equal(shown.structuredContent.capabilityId, "widget-counter");
    }
  });

  test("an app's own words are never put in a tool's: its input, its output, its errors, a schedule's input", async () => {
    const parse = (r: any) => JSON.parse(r.content[0].text);
    const grant = "capability:running-log/record_run@1";
    const invoke = (input: Record<string, unknown>) => c.callTool({ name: "apps_invoke", arguments: { appId: "own-words", operation: "lookup", input } });
    const ran = parse(await invoke({ capabilityId: grant }));
    assert.deepEqual(ran.result, { capabilityId: grant, grant }, "the output as the app gave it");
    const missing: any = await invoke({});
    assert.equal(missing.isError, true);
    const m = parse(missing);
    assert.equal(m.error, "invalid_input");
    assert.match(m.message, /\(missing capabilityId\)$/, "the app's own field, by its own name");
    assert.ok(JSON.stringify(m.details).includes('"capabilityId\\"'), JSON.stringify(m.details));
    const failed = parse(await invoke({ capabilityId: "fail" }));
    assert.equal(failed.error, "operation_failed");
    assert.match(failed.message, /no capabilityId fail: it needs capability:running-log\/record_run@1/, failed.message);
    const proposed = parse(await c.callTool({ name: "schedules_propose", arguments: { appId: "own-words", operation: "lookup", input: { capabilityId: grant }, cadence: "daily 09:00" } }));
    assert.deepEqual(proposed.input, { capabilityId: grant }, JSON.stringify(proposed));
    const listed = parse(await c.callTool({ name: "schedules_list", arguments: { appId: "own-words" } }));
    assert.ok(listed.some((x: { input?: unknown }) => JSON.stringify(x.input) === JSON.stringify({ capabilityId: grant })), JSON.stringify(listed));
  });

  test("the switch lists both: each old name after its new one, in the old words", async () => {
    const id = t.platform.agentStore.approveDirect("both", [...SCOPES] as any);
    const both = createMcpServer(t.platform, () => t.platform.agentStore.get(id)!, () => {}, { listOldNames: true });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "agent", version: "0" });
    await both.connect(b);
    await client.connect(a);
    try {
      const tools = (await client.listTools()).tools;
      const names = tools.map((x) => x.name);
      for (const [old, name] of Object.entries(OLD_AGENT_TOOL_NAMES)) assert.equal(names.indexOf(old), names.indexOf(name) + 1, old);
      const get = tools.find((x) => x.name === "capabilities_get")!;
      assert.deepEqual(get.inputSchema.required, ["capabilityId"]);
      assert.match(get.description!, /^The old name of apps_get, removed in Hewn 0\.6\.0/);
    } finally {
      await client.close();
    }
  });

  test("hewn mcp --inspect lists the new names only", async () => {
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "dir", version: "0" });
    await inspectServer("0.0.0").connect(b);
    await client.connect(a);
    try {
      const names = (await client.listTools()).tools.map((x) => x.name);
      assert.deepEqual(names, AGENT_TOOLS.map((x) => x.name));
    } finally {
      await client.close();
    }
  });
});
