// SPDX-License-Identifier: AGPL-3.0-or-later
// One Allow: the owner's Allow on a held build gives exactly the grants its card named and takes the values it goes live
// with (its settings and keys), in one step. Without one of them nothing goes live; a grant it doesn't name stays as it was.
import assert from "node:assert/strict";
import { cpSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { type Agent, USER, WEB_USER } from "@hewntools/core/auth.ts";
import type { ApprovalMode } from "@hewntools/core/agents.ts";
import { PlatformError } from "@hewntools/core/errors.ts";
import { editJson, FIXTURES, installFrom, installSeed, setup } from "./helpers.ts";

const code = (c: string, message?: RegExp) => (e: unknown) => e instanceof PlatformError && e.code === c && (!message || message.test(e.message));
/** What a change asks for in its manifest: hosts, keys, settings (settings need ABI 2.1). */
const asking = (add: { hosts?: string[]; secrets?: string[]; config?: { name: string; suggested?: string }[]; dropHosts?: boolean }) => (ws: string) =>
  editJson(join(ws, "capability.json"), (m) => {
    m.requires ??= {};
    if (add.dropHosts) delete m.requires.hosts;
    if (add.hosts) m.requires.hosts = [...(m.requires.hosts ?? []), ...add.hosts];
    if (add.secrets) m.requires.secrets = [...(m.requires.secrets ?? []), ...add.secrets.map((name) => ({ name, description: `The ${name}` }))];
    // Settings need ABI 2.1, a suggested value 2.6.
    if (add.config) (m.config = [...(m.config ?? []), ...add.config.map((c) => ({ name: c.name, description: `The ${c.name}`, ...(c.suggested ? { suggested: c.suggested } : {}) }))]), (m.abi = add.config.some((c) => c.suggested) ? "2.6" : m.abi === "2.0" ? "2.1" : m.abi);
  });
const reword = (ws: string) => editJson(join(ws, "capability.json"), (m) => (m.purpose = `${m.purpose} (reworded)`));

describe("one Allow", () => {
  let t: ReturnType<typeof setup>;
  beforeEach(async () => {
    t = setup();
    await installSeed(t.platform);
  });
  afterEach(() => t.cleanup());
  const mode = (m: ApprovalMode) => t.platform.updateAgent(USER, "claude-code", { approvalMode: m });
  const modify = async (agent: Agent, edit: (ws: string) => void, capabilityId = "running-log") => {
    t.queue(edit);
    return t.platform.settle((await t.platform.modify(agent, { capabilityId, request: "change" })).buildId);
  };
  const active = (id = "running-log") => t.platform.registry.getCapability(id)?.activeVersion ?? null;
  const ready = (id = "running-log") => t.platform.readiness(id);

  test("Full auto, a host and a setting: the card names both; Allow without the setting changes nothing; with it, live and ready in one step", async () => {
    mode("live");
    const held = await modify(t.claude, asking({ hosts: ["api.example.com"], config: [{ name: "CITY", suggested: "Umeå" }] }));
    assert.equal(held.status, "review", held.log.join("\n"));
    assert.deepEqual(held.review!.allow?.grants, ["host:api.example.com"]);
    assert.deepEqual(held.review!.allow?.settings, [{ name: "CITY", description: "The CITY", suggested: "Umeå" }]);
    await assert.rejects(t.platform.approveBuild(WEB_USER, held.buildId), code("invalid_request", /fill in CITY to allow it/));
    await assert.rejects(t.platform.approveBuild(WEB_USER, held.buildId, { settings: { CITY: "   " } }), code("invalid_request", /CITY/));
    assert.equal(t.platform.getBuild(USER, held.buildId).status, "review", "still waiting");
    assert.equal(active(), 1);
    const done = await t.platform.approveBuild(WEB_USER, held.buildId, { settings: { CITY: " Umeå " } });
    assert.equal(done.status, "promoted", done.log.join("\n"));
    assert.ok(done.log.some((l) => l === "allowed with it: host:api.example.com"), done.log.join("\n"));
    assert.ok(done.log.some((l) => l === "set with it: CITY"));
    assert.equal(ready().ready, true, JSON.stringify(ready()));
    assert.equal(t.platform.registry.config("running-log").CITY, "Umeå");
    assert.ok(t.platform.registry.grants("running-log").has("host:api.example.com"));
  });

  test("Checking required, a change that adds a host: Allow gives it too, nothing else to do", async () => {
    const held = await modify(t.claude, asking({ hosts: ["api.example.com"] }));
    assert.equal(held.status, "review");
    assert.deepEqual(held.review!.allow, { grants: ["host:api.example.com"], settings: [], keys: [] });
    assert.equal((await t.platform.approveBuild(WEB_USER, held.buildId)).status, "promoted");
    assert.equal(ready().ready, true);
  });

  test("a new tool with a key: Allow without it changes nothing; with it, live with its key (and its grant) set", async () => {
    t.queue((ws) => cpSync(join(FIXTURES, "secret-echo"), ws, { recursive: true }));
    const held = await t.platform.settle((await t.platform.create(t.claude, { name: "Secret Echo", purpose: "Echo.", requirements: "A connection.", kind: "connection" })).buildId);
    assert.equal(held.status, "review", held.log.join("\n"));
    assert.deepEqual(held.review!.allow?.grants, ["secret:API_TOKEN"]);
    assert.deepEqual(held.review!.allow?.keys, [{ name: "API_TOKEN", description: "Token for the fake API" }]);
    await assert.rejects(t.platform.approveBuild(WEB_USER, held.buildId), code("invalid_request", /fill in API_TOKEN/));
    assert.equal(active("secret-echo"), null);
    const done = await t.platform.approveBuild(WEB_USER, held.buildId, { keys: { API_TOKEN: "tok-123" } });
    assert.equal(done.status, "promoted", done.log.join("\n"));
    assert.equal(ready("secret-echo").ready, true, JSON.stringify(ready("secret-echo")));
    assert.equal(t.platform.secrets.get("secret-echo", "API_TOKEN"), "tok-123");
    assert.ok(!done.log.join("\n").includes("tok-123"), "the key never in the log");
  });

  test("never more than the card named: what the live version asked for and nobody granted stays pending", async () => {
    // v2 asks for a host the owner hasn't answered (the owner's own change).
    assert.equal((await modify(WEB_USER, asking({ hosts: ["a.example.com"] }))).status, "promoted");
    const held = await modify(t.claude, asking({ hosts: ["b.example.com"] }));
    assert.deepEqual(held.review!.allow?.grants, ["host:b.example.com"]);
    assert.equal((await t.platform.approveBuild(WEB_USER, held.buildId)).status, "promoted");
    const r = ready();
    assert.deepEqual(r.pendingGrants, ["host:a.example.com"]);
    assert.ok(t.platform.registry.grants("running-log").has("host:b.example.com"));
  });

  test("said no before: one it doesn't name stays said no to; one it names (asked again after a version without it) is allowed", async () => {
    assert.equal((await modify(WEB_USER, asking({ hosts: ["a.example.com"] }))).status, "promoted");
    t.platform.declineGrant(USER, "running-log", "host:a.example.com");
    // Still asks for a.example.com (not new, not named), and adds b.example.com.
    const held = await modify(t.claude, asking({ hosts: ["b.example.com"] }));
    assert.deepEqual(held.review!.allow?.grants, ["host:b.example.com"]);
    assert.equal((await t.platform.approveBuild(WEB_USER, held.buildId)).status, "promoted");
    assert.deepEqual([ready().pendingGrants, ready().declinedGrants], [["host:a.example.com"], ["host:a.example.com"]], "still said no to");
    // A version without it, then the agent asks for it again: named on the card, so Allow allows it.
    assert.equal((await modify(WEB_USER, (ws) => editJson(join(ws, "capability.json"), (m) => (m.requires.hosts = ["b.example.com"])))).status, "promoted");
    const again = await modify(t.claude, asking({ hosts: ["a.example.com"] }));
    assert.deepEqual(again.review!.allow?.grants, ["host:a.example.com"]);
    assert.equal((await t.platform.approveBuild(WEB_USER, again.buildId)).status, "promoted");
    assert.equal(ready().ready, true, JSON.stringify(ready()));
  });

  test("a setting a host comes from must name a host, before anything goes live; a model that can't run yet is said, and doesn't hold Allow", async () => {
    mode("live");
    const host = await modify(t.claude, (ws) => (asking({ config: [{ name: "FEED" }] })(ws), editJson(join(ws, "capability.json"), (m) => (m.requires.hosts = ["config:FEED"]))));
    assert.equal(host.status, "review", host.log.join("\n"));
    await assert.rejects(t.platform.approveBuild(WEB_USER, host.buildId, { settings: { FEED: "not a host!" } }), code("invalid_request", /FEED must be a URL or host name/));
    assert.equal(active(), 1);
    await t.platform.rejectBuild(USER, host.buildId);
    const model = await modify(t.claude, (ws) => editJson(join(ws, "capability.json"), (m) => ((m.abi = "2.2"), (m.requires ??= {}), (m.requires.model = { tier: "light" }))));
    assert.equal(model.status, "review", model.log.join("\n"));
    assert.deepEqual(model.review!.allow?.grants, ["model:light"]);
    assert.equal((await t.platform.approveBuild(WEB_USER, model.buildId)).status, "promoted", "Hewn's model setup isn't one of its values");
    assert.ok(t.platform.registry.grants("running-log").has("model:light"));
  });

  test("a value it already has isn't asked again; an agent sees no allow on another's build", async () => {
    mode("live");
    const first = await modify(t.claude, asking({ config: [{ name: "CITY" }] }));
    assert.equal((await t.platform.approveBuild(WEB_USER, first.buildId, { settings: { CITY: "Umeå" } })).status, "promoted");
    // Its wording changes: held again (a changed setting), with CITY already set.
    const second = await modify(t.claude, (ws) => editJson(join(ws, "capability.json"), (m) => (m.config[0].description = "Your city, for the weather")));
    assert.equal(second.status, "review");
    assert.deepEqual(t.platform.getBuild(USER, second.buildId).review!.allow?.settings, [], "already set");
    assert.equal((await t.platform.approveBuild(WEB_USER, second.buildId)).status, "promoted");
    assert.equal(t.platform.registry.config("running-log").CITY, "Umeå");
    const store = t.platform.agentStore;
    const other = store.authenticate(store.issue(store.approveDirect("second-agent", ["discover", "invoke", "create", "modify"], "*")).access_token)!;
    const held = await modify(t.claude, asking({ hosts: ["c.example.com"] }));
    assert.equal(t.platform.getBuild(other, held.buildId).review!.allow, undefined);
    assert.ok(t.platform.getBuild(t.claude, held.buildId).review!.allow);
    await assert.rejects(t.platform.approveBuild(t.claude, held.buildId), code("forbidden"));
  });

  test("the owner's own change that adds access isn't held, and gives nothing by itself: the Authorize sheet does that", async () => {
    const own = await modify(WEB_USER, asking({ hosts: ["api.example.com"] }));
    assert.equal(own.status, "promoted");
    assert.deepEqual(ready().pendingGrants, ["host:api.example.com"]);
    await installFrom(t.platform, join(FIXTURES, "ui-counter"));
    const reworded = await modify(WEB_USER, reword, "ui-counter");
    assert.equal(reworded.status, "promoted");
  });
});
