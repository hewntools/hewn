// SPDX-License-Identifier: AGPL-3.0-or-later
// The words an agent reads say "app" (hewn #1016): a refusal for an app it can't have, the intake's prompt, what
// apps_submit says happens to a submission, connections in apps_list, apps_invoke and apps_create, and the Skill's
// line on ctx.caller. Names that are stored or matched stay as they are (capabilityId, the "tool" scope, new_tool).
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { intakePrompt, SCHEMA, SUMMARY_SCHEMA } from "@hewntools/cli/intake.ts";
import { PlatformError } from "@hewntools/core/errors.ts";
import type { CapabilityManifest } from "@hewntools/core/manifest.ts";
import { AGENT_TOOLS } from "@hewntools/spec/agents.ts";
import { USER } from "@hewntools/core/auth.ts";
import { bytes } from "@hewntools/core/files.ts";
import { inProcessRuntime } from "@hewntools/test-host/runtime.ts";
import { FIXTURES, installSeed, setup } from "./helpers.ts";

const description = (name: string) => AGENT_TOOLS.find((t) => t.name === name)!.description;

/** The old words left in a prompt, once the names kept as they are (and the reply's schema, which has them) are taken out. */
const oldWords = (prompt: string, schema: object) =>
  prompt
    .replace(JSON.stringify(schema), "")
    .replace(/\bcapabilityId\b|"tool"|\bnew_tool\b|You need no tools/g, "")
    .match(/.{0,40}\b(capabilit(y|ies)|tools?)\b.{0,40}/gi) ?? [];

describe("words an agent reads", () => {
  let t: ReturnType<typeof setup>;
  beforeEach(async () => {
    t = setup();
    await installSeed(t.platform);
  });
  afterEach(() => t.cleanup());

  test("an app Hewn doesn't have, or one the agent may not see: no app '<id>'", async () => {
    const gone = (e: unknown) => e instanceof PlatformError && e.code === "not_found" && e.message === "no app 'nope'";
    await assert.rejects(t.platform.invoke(t.claude, { capabilityId: "nope", operation: "list_runs" }), gone);
    assert.throws(() => t.platform.get(t.claude, "nope"), gone);
  });

  test("owner-only refusals say what they are: no app <id>, and purge only removes deleted apps", async () => {
    const said = (code: string, message: string) => (e: unknown) => e instanceof PlatformError && e.code === code && e.message === message;
    assert.throws(() => t.platform.thread(USER, "nope"), said("not_found", "no app nope"));
    await assert.rejects(t.platform.purge(USER, "running-log", "running-log"), said("conflict", "running-log isn't deleted; delete it first (purge only removes deleted apps)"));
  });

  test("an install, from a file or a folder, and a quick change are told while they run that they are checked, and that no builder works on them", async () => {
    const told = (v: { status: string; instructions?: string }, what: string) => {
      assert.equal(`${v.status}: ${v.instructions}`, `${v.status === "validating" ? "validating" : "building"}: It is checked before it goes live, and no builder works on it. Call builds_wait to follow it live until it finishes (or poll builds_get).`, what);
    };
    const dir = join(FIXTURES, "ui-counter");
    const files: Record<string, Uint8Array> = {};
    const walk = (rel: string) => {
      for (const name of readdirSync(join(dir, rel))) {
        const path = rel ? `${rel}/${name}` : name;
        if (statSync(join(dir, path)).isDirectory()) walk(path);
        else files[path] = bytes(readFileSync(join(dir, path), "utf8"));
      }
    };
    walk("");
    const bundle = await t.platform.submit(USER, { files, builder: "bundle", request: "A counter" });
    told(bundle, "from a file");
    told(t.platform.getBuild(USER, bundle.buildId), "from a file, read again");
    assert.equal((await t.platform.settle(bundle.buildId)).status, "promoted");
    const folder = await t.platform.install(USER, { name: "Widget Counter", purpose: "Count.", builder: `copy:${join(FIXTURES, "widget-counter")}` });
    told(folder, "from a folder");
    await t.platform.settle(folder.buildId);
    // A quick change (Allow on a site it tried, builder "keep"): the third kind no builder runs.
    t.platform.noteBlockedSite("running-log", "api.example.com");
    const keep = await t.platform.allowSite(USER, "running-log", "api.example.com");
    assert.equal(t.platform.registry.getBuild(keep.buildId)!.builder, "keep");
    told(keep, "a quick change");
    told(t.platform.getBuild(USER, keep.buildId), "a quick change, read again");
    assert.equal((await t.platform.settle(keep.buildId)).status, "promoted");
  });
});

test("app code that calls another app where no call can go is told: calls to other apps are not available here", async () => {
  const root = mkdtempSync(join(tmpdir(), "hewn-agent-words-"));
  try {
    const runtime = inProcessRuntime({ root, capabilities: join(root, "capabilities") });
    const code = { hash: "calls-other", js: 'export const operations = { "ask@1": async (_input, ctx) => ctx.call("running-log", "list_runs@1", {}) };' };
    await assert.rejects(runtime.invoke({ capabilityId: "asker", code, state: { capabilityId: "asker" } }, "ask@1", {}), /calls to other apps are not available here/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  // The workerd host says the same.
  assert.match(readFileSync(new URL("../packages/host-workerd/src/worker.ts", import.meta.url), "utf8"), /throw new Error\("calls to other apps are not available here"\)/);
});

test("the intake's prompt says app, in a new app's and a change's, and in a reading of a shared or submitted one", () => {
  const catalog = [{ id: "running-log", name: "Running Log", purpose: "Runs.", kind: "app", operations: ["record_run@1"] }];
  const official = [{ id: "todoist", name: "Todoist", purpose: "Tasks.", kind: "connection", operations: ["list_tasks@1"] }];
  const current = { id: "running-log", name: "Running Log", purpose: "Runs.", abi: "2.9", operations: [], widgets: [{ name: "week", title: "Week", operation: "widget_week", sizes: ["small"] }] } as unknown as CapabilityManifest;
  const instructions = { global: ["Swedish copy"], tool: ["One screen"] };
  const messages = [{ role: "user" as const, content: "Log my runs" }];
  const create = intakePrompt({ mode: "create", messages, catalog, official, instructions: { global: ["Swedish copy"] } } as never);
  const modify = intakePrompt({ mode: "modify", messages, catalog, official, instructions, current, widget: "week" } as never);
  for (const [what, p] of [["create", create], ["modify", modify]]) {
    assert.deepEqual(oldWords(p, SCHEMA), [], what);
    assert.match(p, /You are the intake for Hewn, a personal app platform\./, what);
  }
  assert.match(modify, /\nAPP'S MANIFEST: \{/);
  assert.match(modify, /scope "global" for every app they build, "tool" for this app only/, 'the scope stays "tool": it is stored');
  assert.match(modify, /reply kind "new_tool"/, "the reply's kind stays new_tool: it is matched");
  const bundle = { manifest: { id: "notes", name: "Notes", purpose: "Notes.", requires: { apps: [{ id: "running-log", operations: ["list_runs@1"] }] } }, files: [{ path: "app.json", text: "   1| {" }], cut: [] };
  const shared = intakePrompt({ mode: "summarize", messages: [], bundle } as never);
  const submitted = intakePrompt({ mode: "summarize", messages: [], bundle: { ...bundle, submitted: { by: "Claude Code", says: "Notes.", changed: ["app.json"] } } } as never);
  for (const [what, p] of [["shared", shared], ["submitted", submitted]]) {
    assert.deepEqual(oldWords(p, SUMMARY_SCHEMA), [], what);
    assert.match(p, /How a Hewn app works:/, what);
  }
  assert.match(shared, /other apps' operations: "running-log" \("list_runs@1"\)/);
  assert.match(submitted, /is about to allow an app that an AI agent they connected \("Claude Code"\) wrote itself/);
});

test("apps_submit says what happens to a submission: checked, and its code may be read, usually in under a minute, with no builder", () => {
  assert.match(description("apps_submit"), /It is checked as any build \([^)]*\), and its code may be read, usually in under a minute: the build it returns says whether its code is read\./);
  // Reading can be off, with no reader set up, or past the hourly limit: nothing names a switch the owner can't find.
  assert.doesNotMatch(description("apps_submit"), /code reading is on/);
  assert.doesNotMatch(description("apps_submit"), /2–10 minutes|The platform validates/);
});

test("apps_list, apps_invoke and apps_create: an agent calls a connection's operations as an app's, under the same rules", () => {
  assert.match(description("apps_list"), /You call a connection's operations as you call an app's \(apps_get, apps_invoke\), under the same rules\./);
  assert.doesNotMatch(description("apps_list"), /for apps to use/);
  assert.match(description("apps_invoke"), /A connection's operations are called the same way, under the same rules\./);
  assert.match(description("apps_create"), /You call a connection's operations as you call an app's \(apps_invoke\), under the same rules\./);
  const kind = (AGENT_TOOLS.find((t) => t.name === "apps_create")!.inputSchema as { properties: { kind: { description: string } } }).properties.kind.description;
  assert.match(kind, /apps call them, and you call them as you call an app's operations\.$/);
});

test("the Skill's ctx.caller: code that tests the caller's kind accepts \"capability\" (through 0.5.x) and \"app\" (from 0.6.0)", () => {
  for (const file of ["../spec/builder-brief.md", "../skills/build-a-hewn-app/SKILL.md", "../plugins/hewn/skills/build-a-hewn-app/SKILL.md"]) {
    const text = readFileSync(new URL(file, import.meta.url), "utf8").replace(/\n\s+/g, " ");
    assert.match(text, /`ctx\.caller` says who called: for provenance, not authorization\. Code testing its kind must accept `"capability"` \(another app's call, through 0\.5\.x\) and `"app"` \(from 0\.6\.0\)\./, file);
  }
});
