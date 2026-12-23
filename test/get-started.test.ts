// SPDX-License-Identifier: AGPL-3.0-or-later
// Get started (#478): an Official tool a new Hewn installs by itself, for the owner and its own screen only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { after, describe, test } from "node:test";
import { type Agent, GET_STARTED, USER } from "@hewntools/core/auth.ts";
import { readShelf } from "@hewntools/cli/shelf.ts";
import { installGetStarted } from "@hewntools/host-workerd/surface/get-started.ts";
import { setup } from "./helpers.ts";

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

  test("the services its Connect path lists each have their connection and the tool made for it among the Official Tools (#489)", () => {
    const app = readFileSync(resolve(import.meta.dirname, "../seeds/get-started/ui/app.js"), "utf8");
    const list = /^const SERVICES = (\[[\s\S]*?\n\]);$/m.exec(app)?.[1];
    assert.ok(list, "app.js has its SERVICES list");
    const services = new Function(`return ${list}`)() as { id: string; toolId: string; reaches: string }[];
    assert.ok(services.length > 0);
    const manifest = (id: string) => {
      const t = shelf.tools.find((x) => x.id === id);
      assert.ok(t, `${id} is one of the Official Tools`);
      return JSON.parse(new TextDecoder().decode(t.files["capability.json"]));
    };
    for (const s of services) {
      const conn = manifest(s.id);
      assert.equal(conn.kind, "connection", `${s.id} is a connection`);
      assert.deepEqual(conn.requires.hosts, [s.reaches], `${s.id} reaches what Get started says`);
      const tool = manifest(s.toolId);
      assert.ok(tool.requires.capabilities.some((c: { id: string; optional?: boolean }) => c.id === s.id && !c.optional), `${s.toolId} is made for ${s.id}`);
    }
  });
});
