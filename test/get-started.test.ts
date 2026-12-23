// SPDX-License-Identifier: AGPL-3.0-or-later
// Get started (#478): an Official tool a new Hewn installs by itself, for the owner and its own screen only.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { after, describe, test } from "node:test";
import { type Agent, GET_STARTED, USER } from "@hewntools/core/auth.ts";
import { readShelf } from "@hewntools/cli/shelf.ts";
import { readFileSync, readdirSync } from "node:fs";
import { installGetStarted } from "@hewntools/host-workerd/surface/get-started.ts";
import { toolsFor } from "@hewntools/host-workerd/mcp.ts";
import { installSeed, setup } from "./helpers.ts";

const shelf = readShelf(resolve(import.meta.dirname, "../seeds"));
const host = { shelf: { tools: async () => shelf, image: async () => undefined } };

describe("Get started (#478)", () => {
  const made: ReturnType<typeof setup>[] = [];
  const fresh = () => {
    const t = setup();
    made.push(t);
    return t;
  };
  after(() => made.forEach((t) => t.cleanup()));

  test("a new Hewn installs it from Official Tools, once: deleted, it isn't put back by itself, and Official Tools bring it back", async () => {
    const t = fresh();
    assert.equal(t.platform.registry.fresh, true);
    await installGetStarted(t.platform, host);
    const cap = t.platform.registry.getCapability(GET_STARTED);
    assert.equal(cap?.activeVersion, 1);
    assert.equal(t.platform.madeByOfficialTools(GET_STARTED), GET_STARTED);
    // Its own data, empty: nothing chosen yet.
    assert.deepEqual((await t.platform.invoke(USER, { capabilityId: GET_STARTED, operation: "get_progress", operationVersion: 1, input: {} })).result, { path: null, screen: "start", done: [], updated_at: null });

    t.platform.archive(USER, GET_STARTED);
    await t.platform.purge(USER, GET_STARTED, GET_STARTED);
    assert.equal(t.platform.registry.getCapability(GET_STARTED)?.activeVersion ?? null, null);
    await installGetStarted(t.platform, host);
    assert.equal(t.platform.registry.getCapability(GET_STARTED)?.activeVersion ?? null, null, "put back after a delete");

    const preview = await t.platform.hubStage(USER, shelf.tools, GET_STARTED);
    assert.equal((await t.platform.settle((await t.platform.installBundle(USER, preview.token, { name: preview.name })).buildId)).status, "promoted");
    assert.equal(t.platform.madeByOfficialTools(GET_STARTED), GET_STARTED);
  });

  test("it never counts in the usage counts: not as a tool, its install not as a build, its use not as a call; an ordinary tool's use counts (#492)", async () => {
    const t = fresh();
    await installGetStarted(t.platform, host);
    // The owner, and its own screen, use it: on the first day and again.
    const page: Agent = { id: `ui:${GET_STARTED}`, kind: "ui", scopes: new Set(["discover", "invoke"]), capabilities: new Set([GET_STARTED]) };
    for (const who of [USER, page]) {
      await t.platform.invoke(who, { capabilityId: GET_STARTED, operation: "get_progress", operationVersion: 1, input: {} });
      await t.platform.invoke(who, { capabilityId: GET_STARTED, operation: "save_progress", operationVersion: 1, input: { path: "build", screen: "sent", done: ["sent", "usage"] } });
    }
    const only = t.platform.usageCounts(USER);
    assert.deepEqual(
      { tools: only.tools, builds: only.builds, personCalls24h: only.personCalls24h, personCalls7d: only.personCalls7d, agentCalls24h: only.agentCalls24h, agentCalls7d: only.agentCalls7d },
      { tools: 0, builds: 0, personCalls24h: 0, personCalls7d: 0, agentCalls24h: 0, agentCalls7d: 0 },
    );
    // Used again: still nothing.
    await t.platform.invoke(USER, { capabilityId: GET_STARTED, operation: "get_progress", operationVersion: 1, input: {} });
    const again = t.platform.usageCounts(USER);
    assert.deepEqual([again.tools, again.personCalls24h, again.personCalls7d], [0, 0, 0]);
    // The owner's own metrics still have it, as before.
    assert.equal(t.platform.metrics(USER).tools.active, 1);

    // An ordinary tool after it: it, its build and its use count.
    await installSeed(t.platform);
    await t.platform.invoke(USER, { capabilityId: "running-log", operation: "list_runs" });
    const after = t.platform.usageCounts(USER);
    assert.deepEqual([after.tools, after.builds, after.personCalls24h], [1, 1, 1]);
  });

  test("a Hewn updated from an earlier version doesn't get it by itself", async () => {
    const t = fresh();
    // As a store made before this version: not made at this start.
    (t.platform.registry as { fresh: boolean }).fresh = false;
    await installGetStarted(t.platform, host);
    assert.equal(t.platform.registry.getCapability(GET_STARTED), undefined);
  });

  test("no agent and no other tool sees it or can call it; the owner and its own screen can", async () => {
    const t = fresh();
    await installGetStarted(t.platform, host);
    const agent: Agent = { id: "claude-code", kind: "agent", scopes: new Set(["discover", "invoke"]), capabilities: "*" };
    const other: Agent = { id: "capability:habits", kind: "capability", scopes: new Set(["discover", "invoke"]), capabilities: "*" };
    const screen: Agent = { id: `ui:${GET_STARTED}`, kind: "ui", scopes: new Set(["discover", "invoke"]), capabilities: new Set([GET_STARTED]) };
    const call = (who: Agent) => t.platform.invoke(who, { capabilityId: GET_STARTED, operation: "get_progress", operationVersion: 1, input: {} });
    for (const who of [agent, other]) {
      assert.ok(!t.platform.list(who).some((c) => c.id === GET_STARTED), `${who.kind} lists it`);
      assert.throws(() => t.platform.get(who, GET_STARTED), /no capability 'get-started'/);
      await assert.rejects(call(who), /no capability 'get-started'/);
    }
    assert.ok(t.platform.list(USER).some((c) => c.id === GET_STARTED));
    assert.equal(((await call(screen)).result as { screen: string }).screen, "start");
  });

  test("a copy someone changed is no longer Get started as shipped", async () => {
    const t = fresh();
    await installGetStarted(t.platform, host);
    // A quick change (its sample data, written by the owner) makes a version of the owner's: not one Official Tools made.
    const b = await t.platform.settle((await t.platform.setSample(USER, GET_STARTED, JSON.stringify([{ operation: "save_progress", input: { screen: "start" } }]))).buildId);
    assert.equal(b.status, "promoted", b.log.join("\n"));
    assert.equal(t.platform.madeByOfficialTools(GET_STARTED), null);
  });

  test("Hewn's setup (#490) and its Allow (#497): no agent's call, schedule or widget can read or ask; only the web client answers, and only Get started as shipped", async () => {
    const t = fresh();
    await installGetStarted(t.platform, host);
    // An agent: no MCP tool tells of setup, and Get started itself is out of its reach.
    const agent: Agent = { id: "claude-code", kind: "agent", scopes: new Set(["discover", "invoke", "create", "modify"]), capabilities: "*" };
    const names = toolsFor(t.platform, agent).map((x) => `${x.name} ${x.description}`).join("\n");
    assert.doesNotMatch(names, /setup state|hewn\.setup|hewn\.allow|passkey|backup folder|usage counts/i);
    // A schedule: an agent can't propose one on Get started, and its own operations hold only where the owner is in it.
    assert.throws(() => t.platform.proposeSchedule(agent, { capabilityId: GET_STARTED, operation: "get_progress", cadence: "daily 07:00" }), /no capability 'get-started'/);
    const progress = (await t.platform.invoke(USER, { capabilityId: GET_STARTED, operation: "get_progress", operationVersion: 1, input: {} })).result as Record<string, unknown>;
    assert.deepEqual(Object.keys(progress).sort(), ["done", "path", "screen", "updated_at"]);
    // A widget: Get started has none, and widgets' frames carry no answer for it: only the tool screen's page (tool.js)
    // answers a "setup" message, and it answers Get started as shipped alone.
    assert.equal(t.platform.get(USER, GET_STARTED).widgets, undefined);
    const app = resolve(import.meta.dirname, "../packages/host-workerd/web/app");
    for (const type of ["setup", "ask", "allow"]) {
      const answering = readdirSync(app).filter((f) => f.endsWith(".js") && new RegExp(`m\\.type === "${type}"`).test(readFileSync(resolve(app, f), "utf8")));
      assert.deepEqual(answering, ["tool.js"], type);
    }
    const toolJs = readFileSync(resolve(app, "tool.js"), "utf8");
    assert.match(toolJs, /async function answerSetup\(m, frame, c\) \{[\s\S]{0,300}?if \(!c\.getStarted\) return answer\("refused"\);/);
    assert.match(toolJs, /async function answerAllow\(m, frame, c\) \{[\s\S]{0,400}?if \(!c\.getStarted \|\| !ask \|\| document\.activeElement !== frame[^)]*\) return answer\("refused"\);/);
    for (const f of ["widget-frame.js", "widget-own.js"]) {
      const p = resolve(import.meta.dirname, "../packages/ui/src", f);
      try {
        assert.doesNotMatch(readFileSync(p, "utf8"), /"setup"|"allow"/, f);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      }
    }
  });
});
