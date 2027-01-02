// SPDX-License-Identifier: AGPL-3.0-or-later
// An agent's approval mode: on Checking required ("wait") everything it builds waits for the owner; in Auto Mode
// ("live") it goes live once the checks pass, and only new access, new settings, changes to connections and changes to apps with hitl operations wait. The owner's retry of an
// agent's build is that agent's build, and follows its mode.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { type Agent, USER, WEB_USER } from "@hewntools/core/auth.ts";
import type { ApprovalMode } from "@hewntools/core/agents.ts";
import type { BuildJob, CapabilityBuilder } from "@hewntools/cli/builders/types.ts";
import { PlatformError } from "@hewntools/core/errors.ts";
import type { CheckWarning } from "@hewntools/core/ports.ts";
import { readTree } from "@hewntools/cli/workbench.ts";
import { hitlTakenOff } from "@hewntools/core/platform/validation.ts";
import { editJson, editText, FIXTURES, installFrom, installSeed, platformWith, setup } from "./helpers.ts";

const code = (c: string, message?: RegExp) => (e: unknown) => e instanceof PlatformError && e.code === c && (!message || message.test(e.message));

/** A change that adds `dump_runs@1` (every row). */
function addDump(ws: string) {
  editJson(join(ws, "app.json"), (m) => {
    const list = m.operations.find((o: any) => o.name === "list_runs");
    m.operations.push({ ...structuredClone(list), name: "dump_runs", description: "Every run" });
  });
  editText(join(ws, "src", "index.ts"), (s) => s.replace('  "list_runs@1"', '  "dump_runs@1"(input: Range, ctx: Ctx) {\n    return operations["list_runs@1"](input, ctx);\n  },\n\n  "list_runs@1"'));
  editJson(join(ws, "tests", "cases.json"), (c) => c.push({ name: "dump", operation: "dump_runs", input: {}, expect: { runs: "$any" } }));
}
/** A widgets build's change: one more widget, `n` its name's number. */
const addWidget = (n: number) => (ws: string) => {
  editJson(join(ws, "app.json"), (m) => {
    if (!/^2\.([3-9]|\d\d)/.test(m.abi)) m.abi = "2.3";
    m.operations.push({ name: `widget_runs_${n}`, description: "Runs widget", version: 1, sideEffect: "read", inputSchema: { type: "object", properties: {} }, outputSchema: { type: "object", required: ["template"] } });
    m.widgets = [...(m.widgets ?? []), { name: `runs_${n}`, version: 1, title: "Runs", operation: `widget_runs_${n}@1`, sizes: ["small"] }];
  });
  editText(join(ws, "src", "index.ts"), (s) => s.replace('  "list_runs@1"', `  "widget_runs_${n}@1"() {\n    return { template: "stat", value: 0, caption: "runs" };\n  },\n\n  "list_runs@1"`));
  editJson(join(ws, "tests", "cases.json"), (c) => c.push({ name: `widget ${n}`, operation: `widget_runs_${n}`, input: {}, expect: { template: "stat", value: 0 } }));
};
/** ui-counter's change that adds `post@1`, a write that acts in the owner's name (hitl, ABI 2.9). */
function addHitl(ws: string) {
  rmSync(join(ws, "sample"), { recursive: true, force: true });
  editJson(join(ws, "app.json"), (m) => {
    m.abi = "2.9";
    const inc = m.operations.find((o: any) => o.name === "increment");
    m.operations.push({ ...structuredClone(inc), name: "post", description: "Post the count somewhere public", hitl: true });
  });
  editText(join(ws, "src", "index.ts"), (s) => s.replace('  "get@1"', '  "post@1": (_: unknown, { db }: Ctx) => (db.prepare("UPDATE counter SET n = n + 1 WHERE id = 1").run(), { count: count(db) }),\n  "get@1"'));
  editJson(join(ws, "tests", "cases.json"), (c) => c.push({ name: "post", operation: "post", input: {}, expect: { count: "$any" } }));
}
/** ui-counter as "Poster", installed with `post@1` (hitl) from the start. */
function posterDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "hewn-poster-"));
  cpSync(join(FIXTURES, "ui-counter"), dir, { recursive: true });
  addHitl(dir);
  editJson(join(dir, "app.json"), (m) => ((m.id = "poster"), (m.name = "Poster")));
  return dir;
}
/** secret-echo's change that adds `whoami_again@1`, a read like `whoami@1`. */
function addOperation(ws: string) {
  editJson(join(ws, "app.json"), (m) => {
    const who = m.operations.find((o: any) => o.name === "whoami");
    m.operations.push({ ...structuredClone(who), name: "whoami_again", description: "Report on the token again", sideEffect: "read" });
  });
  editText(join(ws, "src", "index.ts"), (s) => s.replace('  "whoami@1"(', '  "whoami_again@1"(_input: unknown, ctx: Ctx) {\n    return operations["whoami@1"]({}, ctx);\n  },\n  "whoami@1"('));
  editJson(join(ws, "tests", "cases.json"), (c) => c.push({ ...structuredClone(c[0]), name: "again", operation: "whoami_again" }));
}
/** running-log's change that makes it a connection: the kind and its `health@1`. */
function makeConnection(ws: string) {
  editJson(join(ws, "app.json"), (m) => {
    m.kind = "connection";
    if (m.abi === "2.0") m.abi = "2.1";
    m.operations.push({ name: "health", description: "Whether it works", version: 1, sideEffect: "read", inputSchema: { type: "object", additionalProperties: false, properties: {} }, outputSchema: { type: "object", required: ["status"], properties: { status: { type: "string", enum: ["connected", "expired", "broken"] } } } });
  });
  editText(join(ws, "src", "index.ts"), (s) => s.replace('  "list_runs@1"', '  "health@1"() {\n    return { status: "connected" };\n  },\n\n  "list_runs@1"'));
  editJson(join(ws, "tests", "cases.json"), (c) => c.push({ name: "health", operation: "health", input: {}, expect: { status: "connected" } }));
}
/** A change that adds nothing: a clearer description. */
const reword = (ws: string) => editJson(join(ws, "app.json"), (m) => (m.purpose = `${m.purpose} (reworded)`));
/** What a change asks for in its manifest: a host, a key (only a connection holds one), a setting. */
const asking = (add: { hosts?: string[]; secrets?: string[]; config?: string[] }) => (ws: string) =>
  editJson(join(ws, "app.json"), (m) => {
    m.requires ??= {};
    if (add.hosts) m.requires.hosts = [...(m.requires.hosts ?? []), ...add.hosts];
    if (add.secrets) m.requires.secrets = [...(m.requires.secrets ?? []), ...add.secrets.map((name) => ({ name, description: `The ${name}` }))];
    // Settings need ABI 2.1.
    if (add.config) (m.config = [...(m.config ?? []), ...add.config.map((name) => ({ name, description: `The ${name}` }))]), m.abi === "2.0" && (m.abi = "2.1");
  });
/** Half the work, then a test that fails: the build fails with that work in its workspace. */
const halfDone = (ws: string) => {
  writeFileSync(join(ws, "src", "half.ts"), "export const half = 1;\n");
  editJson(join(ws, "tests", "cases.json"), (cases) => (cases[0].expect = { runCount: 99 }));
};
/** The rest: the test fixed. */
const finish = (ws: string) => editJson(join(ws, "tests", "cases.json"), (cases) => (cases[0].expect = { runCount: 0 }));
/** The builder's host pauses it part-way, its work kept for the owner's Continue. */
const paused = () => {
  throw Object.assign(new Error("used its allowance; its work is kept"), { paused: true });
};

/** Each test's platform, with the owner's say on an agent's mode. */
function harness() {
  const t = setup();
  const mode = (agent: Agent, m: ApprovalMode) => t.platform.updateAgent(USER, agent.id, { approvalMode: m });
  /** One more agent that may change tools (for a retry chain of two agents). */
  const second = (): Agent => {
    const store = t.platform.agentStore;
    return store.authenticate(store.issue(store.approveDirect("second-agent", ["discover", "invoke", "create", "modify"], "*")).access_token)!;
  };
  const active = (id = "running-log") => t.platform.registry.getCapability(id)?.activeVersion ?? null;
  const modify = async (agent: Agent, edit: (ws: string) => void, capabilityId = "running-log") => {
    t.queue(edit);
    return t.platform.settle((await t.platform.modify(agent, { capabilityId, request: "change" })).buildId);
  };
  /** Validation finds these warnings in every build, however it ends. */
  const warnWith = (...ws: CheckWarning[]) => {
    const v = (t.platform as any).d.validation;
    const steps = v.validateSteps.bind(v);
    v.validateSteps = (b: unknown, s: unknown, o: unknown, w: CheckWarning[], ...rest: unknown[]) => (w.push(...ws), steps(b, s, o, w, ...rest));
  };
  return { t, mode, second, active, modify, warnWith };
}

describe("approval mode: Checking required and Auto Mode", () => {
  let h: ReturnType<typeof harness>;
  beforeEach(async () => {
    h = harness();
    await installSeed(h.t.platform);
  });
  afterEach(() => h.t.cleanup());

  test("every agent starts on Checking required; the owner can choose Auto Mode and back, nothing else; Activity has it", () => {
    const { t } = h;
    assert.deepEqual(t.platform.agents(USER).map((a) => a.approvalMode), ["wait", "wait", "wait"]);
    t.platform.updateAgent(USER, "claude-code", { approvalMode: "live" });
    assert.equal(t.platform.agentStore.approvalMode("claude-code"), "live");
    assert.equal(t.platform.agents(USER).find((a) => a.id === "claude-code")!.approvalMode, "live");
    assert.throws(() => t.platform.updateAgent(USER, "claude-code", { approvalMode: "soon" as never }), code("invalid_request", /Checking required.*Auto Mode/));
    assert.throws(() => t.platform.updateAgent(t.claude, "claude-code", { approvalMode: "live" }), code("forbidden"));
    t.platform.updateAgent(USER, "claude-code", { approvalMode: "wait" });
    assert.equal(t.platform.agentStore.approvalMode("claude-code"), "wait");
    assert.equal(t.platform.agentStore.approvalMode("gone"), "wait", "an agent Hewn doesn't know: wait");
    assert.deepEqual(
      t.platform.registry.authorityEvents().filter((e) => e.action === "agent_approval_mode").map((e) => [e.subject, e.detail]),
      [["claude-code", "wait"], ["claude-code", "live"]],
      "newest first",
    );
  });

  test("in Auto Mode a change goes live once the checks pass: with a warning (its log keeps it), an added operation, a changed screen", async () => {
    const { t, mode, active, modify, warnWith } = h;
    mode(t.claude, "live");
    const KEYISH: CheckWarning = { check: "test", message: "a string that looks like a key", file: "src/index.ts", line: 3 };
    warnWith(KEYISH);
    const warned = await modify(t.claude, reword);
    assert.equal(warned.status, "promoted", warned.log.join("\n"));
    assert.ok(warned.log.some((l) => l.endsWith("warning: test: a string that looks like a key (src/index.ts:3)")), warned.log.join("\n"));
    const added = await modify(t.claude, addDump);
    assert.equal(added.status, "promoted", added.log.join("\n"));
    assert.equal(active(), 3);
    await t.platform.invoke(t.claude, { capabilityId: "running-log", operation: "dump_runs" });
    // A screen: new or changed, it goes live with the rest.
    await installFrom(t.platform, join(FIXTURES, "ui-counter"));
    const screen = await modify(t.claude, (ws) => editText(join(ws, "ui", "index.html"), (s) => s.replace("</body>", "<p>new</p></body>")), "ui-counter");
    assert.equal(screen.status, "promoted", screen.log.join("\n"));
    assert.equal(active("ui-counter"), 2);
  });

  test("in Auto Mode an agent's change to a connection waits for the owner, its secret stored or not; anything new it reaches is named too", async () => {
    const { t, mode, active, modify } = h;
    await installFrom(t.platform, join(FIXTURES, "secret-echo"));
    mode(t.claude, "live");
    const WHY = "the app is a connection, so changes to it wait for the owner";
    // No secret stored yet: a change that adds nothing waits, on the card with why.
    const unset = await modify(t.claude, reword, "secret-echo");
    assert.equal(unset.status, "review", unset.log.join("\n"));
    assert.equal(unset.review!.connectionHeld, true);
    assert.equal(unset.review!.asks, undefined, "it asks for nothing new: being a connection alone holds it");
    assert.equal(unset.review!.approval, undefined, "not the mode: the connection");
    assert.ok(unset.log.some((l) => l.includes(`waiting for the owner's review before it goes live (${WHY})`)), unset.log.join("\n"));
    assert.match(unset.instructions!, new RegExp(WHY));
    assert.equal((await t.platform.rejectBuild(USER, unset.buildId)).status, "cancelled");
    // Its secret stored: the same.
    t.platform.setSecret(USER, "secret-echo", "API_TOKEN", "echo-token-test-only");
    const stored = await modify(t.claude, addOperation, "secret-echo");
    assert.equal(stored.status, "review", stored.log.join("\n"));
    assert.equal(stored.review!.connectionHeld, true);
    assert.deepEqual(stored.review!.newOperations.map((o) => o.key), ["whoami_again@1"]);
    assert.equal(active("secret-echo"), 1, "not live");
    // Allowed: it goes live as any held change does.
    assert.equal((await t.platform.approveBuild(WEB_USER, stored.buildId)).status, "promoted");
    assert.equal(active("secret-echo"), 2);
    // New access too: both reasons, on the card and in its log.
    const reaches = await modify(t.claude, asking({ hosts: ["api.example.com"] }), "secret-echo");
    assert.equal(reaches.status, "review", reaches.log.join("\n"));
    assert.deepEqual(reaches.review!.asks, { grants: ["host:api.example.com"], settings: [] });
    assert.deepEqual([reaches.review!.connection, reaches.review!.connectionHeld], [true, true]);
    assert.match(reaches.log.join("\n"), new RegExp(`it asks for new access \\(host:api\\.example\\.com\\), which waits for the owner; ${WHY}`));
    assert.equal(active("secret-echo"), 2, "not live");
  });

  test("in Auto Mode a change to an Official connection waits as any connection's", async () => {
    const { t, mode, active, modify } = h;
    await installFrom(t.platform, join(FIXTURES, "secret-echo"));
    t.platform.registry.setSource("secret-echo", { from: "hub", id: "secret-echo", name: "Secret Echo", version: 1, hash: "x" } as never);
    t.platform.setSecret(USER, "secret-echo", "API_TOKEN", "echo-token-test-only");
    mode(t.claude, "live");
    const held = await modify(t.claude, reword, "secret-echo");
    assert.equal(held.status, "review", held.log.join("\n"));
    assert.equal(held.review!.connectionHeld, true);
    assert.equal(active("secret-echo"), 1);
  });

  test("in Auto Mode a change that makes an app a connection waits; one that makes a connection a plain app fails its checks", async () => {
    const { t, mode, active, modify } = h;
    mode(t.claude, "live");
    const made = await modify(t.claude, makeConnection);
    assert.equal(made.status, "review", made.log.join("\n"));
    assert.deepEqual([made.review!.connection, made.review!.connectionHeld], [true, true]);
    assert.equal(active(), 1, "not live");
    await installFrom(t.platform, join(FIXTURES, "secret-echo"));
    const plain = await modify(t.claude, (ws) => editJson(join(ws, "app.json"), (m) => (delete m.kind, delete m.requires)), "secret-echo");
    assert.equal(plain.status, "failed", plain.log.join("\n"));
    assert.match(plain.log.join("\n"), /a connection stays a connection/);
    assert.equal(active("secret-echo"), 1);
  });

  test("in Auto Mode a new connection from an agent waits, even one that asks for nothing", async () => {
    const { t, mode, active } = h;
    mode(t.claude, "live");
    t.queue((ws) => {
      cpSync(join(FIXTURES, "secret-echo"), ws, { recursive: true });
      editJson(join(ws, "app.json"), (m) => delete m.requires);
      writeFileSync(join(ws, "tests", "cases.json"), JSON.stringify([{ name: "health", operation: "health", input: {}, expect: { status: "broken" } }, { name: "whoami", operation: "whoami", input: {}, expect: { tokenLength: 0 } }]));
    });
    const created = await t.platform.settle((await t.platform.create(t.claude, { name: "Secret Echo", purpose: "Echo.", requirements: "A connection." })).buildId);
    assert.equal(created.status, "review", created.log.join("\n"));
    assert.deepEqual([created.review!.asks, created.review!.connectionHeld], [undefined, true]);
    assert.ok(created.log.some((l) => l.includes("waiting for the owner's review before it goes live (the app is a new connection, so it waits for the owner)")), created.log.join("\n"));
    assert.match(t.platform.getBuild(t.claude, created.buildId).instructions!, /the app is a new connection, so it waits for the owner/);
    assert.equal(active("secret-echo"), null);
  });

  test("in Auto Mode the owner's Retry of an agent's failed change to a connection waits as the agent's would; Ask builder to fix on a held one waits as a fix", async () => {
    const { t, mode, active, warnWith } = h;
    await installFrom(t.platform, join(FIXTURES, "secret-echo"));
    mode(t.claude, "live");
    // Ask builder to fix is on a held build's warnings.
    warnWith({ check: "test", message: "a string that looks like a key", file: "src/index.ts", line: 3 });
    const breakTest = (ws: string) => editJson(join(ws, "tests", "cases.json"), (c) => (c[0].expect.prefix = "nope"));
    t.queue(breakTest);
    const failed = await t.platform.settle((await t.platform.modify(t.claude, { capabilityId: "secret-echo", request: "reword" })).buildId);
    assert.equal(failed.status, "failed", failed.log.join("\n"));
    t.queue((ws) => editJson(join(ws, "tests", "cases.json"), (c) => (c[0].expect.prefix = "fake")));
    const retried = await t.platform.settle((await t.platform.retryBuild(USER, failed.buildId)).buildId);
    assert.equal(retried.status, "review", retried.log.join("\n"));
    assert.deepEqual([retried.review!.connectionHeld, retried.review!.approval], [true, undefined]);
    assert.equal(active("secret-echo"), 1, "not live");
    // The held card's Ask builder to fix: held again, as the owner's fix, not on the connection's reason.
    t.queue(reword);
    const fix = await t.platform.settle((await t.platform.modify(WEB_USER, { capabilityId: "secret-echo", request: "Fix it", held: retried.buildId })).buildId);
    assert.equal(fix.status, "review", fix.log.join("\n"));
    assert.deepEqual([fix.review!.approval, fix.review!.connectionHeld], ["wait", undefined]);
    assert.match(fix.log.join("\n"), /the owner asked for this fix and allows it before it goes live/);
    assert.equal(active("secret-echo"), 1, "not live");
  });

  test("a connection's change: the owner's own goes live; on Checking required it waits on that reason; the agent sees why only for its own", async () => {
    const { t, mode, active, modify, second } = h;
    await installFrom(t.platform, join(FIXTURES, "secret-echo"));
    mode(t.claude, "live");
    const own = await modify(WEB_USER, reword, "secret-echo");
    assert.equal(own.status, "promoted", own.log.join("\n"));
    assert.equal(active("secret-echo"), 2);
    const held = await modify(t.claude, reword, "secret-echo");
    assert.equal(held.status, "review");
    // Its own: why in words, not the card's flag.
    const mine = t.platform.getBuild(t.claude, held.buildId);
    assert.equal(mine.review!.connectionHeld, undefined);
    assert.match(mine.instructions!, /the app is a connection, so changes to it wait for the owner/);
    // Another agent's view: only that it waits.
    const seen = t.platform.getBuild(second(), held.buildId);
    assert.equal(seen.review!.connectionHeld, undefined);
    assert.doesNotMatch(JSON.stringify(seen), /is a connection, so/);
    assert.ok(!seen.log.some((l) => /goes live \(/.test(l)), seen.log.join("\n"));
    await t.platform.rejectBuild(USER, held.buildId);
    mode(t.claude, "wait");
    const waits = await modify(t.claude, reword, "secret-echo");
    assert.deepEqual([waits.status, waits.review!.approval, waits.review!.connectionHeld], ["review", "wait", undefined]);
  });

  test("in Auto Mode new access and new settings wait, saying what they ask for: a host, a key, a setting", async () => {
    const { t, mode, active, modify } = h;
    mode(t.claude, "live");
    const host = await modify(t.claude, asking({ hosts: ["api.example.com"] }));
    assert.equal(host.status, "review", host.log.join("\n"));
    assert.deepEqual(host.review!.asks, { grants: ["host:api.example.com"], settings: [] });
    assert.equal(host.review!.approval, undefined, "not the mode: what it asks for");
    assert.match(host.log.join("\n"), /waiting for the owner's review before it goes live \(it asks for new access \(host:api\.example\.com\), which waits for the owner\)/);
    assert.match(host.instructions!, /it asks for new access \(host:api\.example\.com\), which waits for the owner/);
    assert.equal((await t.platform.rejectBuild(USER, host.buildId)).status, "cancelled");
    const setting = await modify(t.claude, asking({ hosts: ["api.example.com"], config: ["CITY"] }));
    assert.equal(setting.status, "review", setting.log.join("\n"));
    assert.deepEqual(setting.review!.asks, { grants: ["host:api.example.com"], settings: ["CITY"] });
    assert.match(setting.log.join("\n"), /it asks for new access \(host:api\.example\.com\) and a new or changed setting \(CITY\)/);
    assert.equal(active(), 1, "nothing went live");
    // Allowed, with CITY filled in on its card: live and ready in one step (one-allow.test.ts has the rest).
    assert.equal((await t.platform.approveBuild(WEB_USER, setting.buildId, { settings: { CITY: "Umeå" } })).status, "promoted");
    const ready = t.platform.readiness("running-log");
    assert.equal(ready.ready, true, JSON.stringify(ready));
    // What it asked for is no longer new: the next change that keeps it goes live.
    const after = await modify(t.claude, reword);
    assert.equal(after.status, "promoted", after.log.join("\n"));
    // A key (a connection's).
    await installFrom(t.platform, join(FIXTURES, "secret-echo"));
    // (Its test lists the secrets it was given: now two.)
    const key = await modify(t.claude, (ws) => (asking({ secrets: ["REFRESH_TOKEN"] })(ws), editJson(join(ws, "tests", "cases.json"), (c) => (c[0].expect.secretNames = "$any"))), "secret-echo");
    assert.equal(key.status, "review", key.log.join("\n"));
    assert.deepEqual(key.review!.asks, { grants: ["secret:REFRESH_TOKEN"], settings: [] });
    assert.equal(active("secret-echo"), 1);
  });

  test("in Auto Mode a new tool goes live once it passes, unless it asks for access or a setting (a new connection waits, below)", async () => {
    const { t, mode, active } = h;
    mode(t.claude, "live");
    t.queue((ws) => cpSync(join(FIXTURES, "ui-counter"), ws, { recursive: true }));
    const plain = await t.platform.settle((await t.platform.create(t.claude, { name: "UI Counter", purpose: "Count taps.", requirements: "A counter." })).buildId);
    assert.equal(plain.status, "promoted", plain.log.join("\n"));
    assert.equal(active("ui-counter"), 1);
    t.queue((ws) => (cpSync(join(FIXTURES, "secret-echo"), ws, { recursive: true }), asking({ config: ["REGION"] })(ws)));
    const asks = await t.platform.settle((await t.platform.create(t.claude, { name: "Secret Echo", purpose: "Echo.", requirements: "A connection.", kind: "connection" })).buildId);
    assert.equal(asks.status, "review", asks.log.join("\n"));
    assert.deepEqual(asks.review!.asks, { grants: ["secret:API_TOKEN"], settings: ["REGION"] });
    assert.equal(active("secret-echo"), null);
  });

  test("on Checking required everything waits: a change that adds nothing, a new tool; a failing check fails in both modes", async () => {
    const { t, mode, active, modify } = h;
    const held = await modify(t.claude, reword);
    assert.equal(held.status, "review", held.log.join("\n"));
    assert.deepEqual([held.review!.approval, held.review!.asks], ["wait", undefined]);
    assert.match(held.log.join("\n"), /\(an agent's new apps and changes wait for the owner's approval\)/);
    assert.equal((await t.platform.rejectBuild(USER, held.buildId)).status, "cancelled");
    t.queue((ws) => cpSync(join(FIXTURES, "ui-counter"), ws, { recursive: true }));
    const created = await t.platform.settle((await t.platform.create(t.claude, { name: "UI Counter", purpose: "Count taps.", requirements: "A counter." })).buildId);
    assert.equal(created.status, "review", created.log.join("\n"));
    assert.equal(created.review!.approval, "wait");
    for (const m of ["wait", "live"] as const) {
      mode(t.claude, m);
      const broken = await modify(t.claude, (ws) => writeFileSync(join(ws, "tests", "cases.json"), "["));
      assert.equal(broken.status, "failed", `${m}: ${broken.log.join("\n")}`);
    }
    assert.equal(active(), 1);
  });

  test("in Auto Mode a change to an app with a HITL operation waits for the owner, and so does one adding it (#845)", async () => {
    const { t, mode, active, modify } = h;
    await installFrom(t.platform, join(FIXTURES, "ui-counter"));
    mode(t.claude, "live");
    // Adding a hitl operation: it waits, on the card with why, and goes live on the owner's Allow.
    const added = await modify(t.claude, addHitl, "ui-counter");
    assert.equal(added.status, "review", added.log.join("\n"));
    assert.equal(added.review!.hitl, "has");
    assert.equal(added.review!.asks, undefined, "it asks for nothing new: the hitl operation alone holds it");
    assert.ok(added.log.some((l) => l.includes("the app has operations that act in the owner's name (HITL), so changes to it wait for the owner")), added.log.join("\n"));
    assert.equal(active("ui-counter"), 1, "not live");
    assert.equal((await t.platform.approveBuild(WEB_USER, added.buildId)).status, "promoted");
    assert.equal(active("ui-counter"), 2);
    // With one live, any change waits, even one that adds nothing.
    const reworded = await modify(t.claude, reword, "ui-counter");
    assert.equal(reworded.status, "review", reworded.log.join("\n"));
    assert.equal(reworded.review!.hitl, "has");
    await t.platform.rejectBuild(USER, reworded.buildId);
    // The agent's own view: held, with why in words, but not the card's flag (it's only ever set in Auto Mode).
    assert.equal(t.platform.getBuild(t.claude, reworded.buildId).review?.hitl, undefined);
    // A new app from an agent with one: it waits too, as a new app's review.
    // (No screen: a new app with one needs sample data, which this one isn't about.)
    t.queue((ws) => (cpSync(posterDir(), ws, { recursive: true }), rmSync(join(ws, "ui"), { recursive: true, force: true }), editJson(join(ws, "app.json"), (m) => delete m.ui)));
    const created = await t.platform.settle((await t.platform.create(t.claude, { name: "Poster", purpose: "Post the count.", requirements: "A poster." })).buildId);
    assert.deepEqual([created.status, created.review?.hitl], ["review", "has"], created.log.join("\n"));
    assert.equal(active("poster"), null);
    // The owner's own change goes live: it's the owner's act.
    const own = await modify(WEB_USER, reword, "ui-counter");
    assert.equal(own.status, "promoted", own.log.join("\n"));
    // On Checking required it waits as everything does, on that reason, not this one.
    mode(t.claude, "wait");
    const waits = await modify(t.claude, reword, "ui-counter");
    assert.deepEqual([waits.status, waits.review!.approval, waits.review!.hitl], ["review", "wait", undefined]);
  });

  test("a change that takes HITL off an operation waits, names the operation on the owner's card, and Approve works as before", async () => {
    const { t, mode, active, modify } = h;
    await installFrom(t.platform, posterDir());
    mode(t.claude, "live");
    const before = active("poster")!;
    // A published operation keeps its mark, so a change takes it off in a new version: post@2 without it. Held, and
    // the card names it.
    const unmarked = (ws: string) => {
      editJson(join(ws, "app.json"), (m) => {
        const post = m.operations.find((o: any) => o.name === "post");
        const next = { ...structuredClone(post), version: 2 };
        delete next.hitl;
        m.operations.push(next);
      });
      editText(join(ws, "src", "index.ts"), (s) => s.replace('  "get@1"', '  "post@2": (_: unknown, { db }: Ctx) => (db.prepare("UPDATE counter SET n = n + 1 WHERE id = 1").run(), { count: count(db) }),\n  "get@1"'));
    };
    const off = await modify(t.claude, unmarked, "poster");
    assert.equal(off.status, "review", off.log.join("\n"));
    assert.deepEqual([off.review!.hitl, off.review!.hitlRemoved], ["has", ["post"]]);
    // The agent's own view has the reason in words, not the card's list.
    assert.equal(t.platform.getBuild(t.claude, off.buildId).review?.hitlRemoved, undefined);
    assert.equal((await t.platform.approveBuild(WEB_USER, off.buildId)).status, "promoted");
    assert.equal(active("poster"), before + 1);
    // A change that keeps the mark names none.
    await installFrom(t.platform, join(FIXTURES, "ui-counter"));
    mode(t.claude, "live");
    const added = await modify(t.claude, addHitl, "ui-counter");
    assert.deepEqual([added.status, added.review?.hitlRemoved], ["review", undefined], added.log.join("\n"));
  });

  test("in Auto Mode a change to an app allowed to use another app's HITL operation waits, asked for or granted (#845)", async () => {
    const { t, mode, active, modify } = h;
    await installFrom(t.platform, posterDir());
    mode(t.claude, "live");
    const uses = (ws: string) => editJson(join(ws, "app.json"), (m) => ((m.requires ??= {}), (m.requires.apps = [{ id: "poster", operations: ["post@1"] }])));
    // Asking to use it: new access, and the hitl reason too.
    const asked = await modify(t.claude, uses);
    assert.equal(asked.status, "review", asked.log.join("\n"));
    assert.deepEqual([asked.review!.hitl, asked.review!.asks?.grants], ["uses", ["capability:poster/post@1"]]);
    const before = active()!;
    assert.equal((await t.platform.approveBuild(WEB_USER, asked.buildId)).status, "promoted");
    assert.equal(active(), before + 1);
    // Granted: a change that adds nothing waits too.
    const reworded = await modify(t.claude, reword);
    assert.equal(reworded.status, "review", reworded.log.join("\n"));
    assert.equal(reworded.review!.hitl, "uses");
    assert.equal(reworded.review!.asks, undefined);
    assert.ok(reworded.log.some((l) => l.includes("the app can call operations that act in the owner's name (HITL)")), reworded.log.join("\n"));
    await t.platform.rejectBuild(USER, reworded.buildId);
    // Asking for get@1 too: still allowed to use post@1, so it still waits.
    const plain = await modify(t.claude, (ws) => editJson(join(ws, "app.json"), (m) => (m.requires.apps = [{ id: "poster", operations: ["post@1", "get@1"] }])));
    assert.equal(plain.review?.hitl, "uses", "still allowed to use post@1");
    await t.platform.rejectBuild(USER, plain.buildId);
    const away = await modify(WEB_USER, (ws) => editJson(join(ws, "app.json"), (m) => (m.requires.apps = [{ id: "poster", operations: ["get@1"] }])));
    assert.equal(away.status, "promoted", away.log.join("\n"));
    const after = await modify(t.claude, reword);
    assert.equal(after.status, "promoted", `only get@1 now: ${after.log.join("\n")}`);
  });

  test("an app named by the Official id it was installed as answers for it: its HITL operation holds the change too (#845)", async () => {
    const { t, mode, modify } = h;
    await installFrom(t.platform, posterDir());
    // Poster stands in for the Official "hub-poster", as an Official app installed under another id does.
    t.platform.registry.setSource("poster", { from: "hub", id: "hub-poster", name: "Poster", version: 1, hash: "x" } as never);
    mode(t.claude, "live");
    const asked = await modify(t.claude, (ws) => editJson(join(ws, "app.json"), (m) => ((m.requires ??= {}), (m.requires.apps = [{ id: "hub-poster", operations: ["post@1"] }]))));
    assert.equal(asked.status, "review", asked.log.join("\n"));
    assert.equal(asked.review!.hitl, "uses");
  });

  test("an approved grant to a HITL operation holds the change whoever can see that app; one only asked for, in an app the agent can't see, doesn't, and the owner's card says it (#845)", async () => {
    const { t, mode, modify } = h;
    await installFrom(t.platform, posterDir());
    const store = t.platform.agentStore;
    // An agent that sees Running Log alone, not Poster.
    const narrow = store.authenticate(store.issue(store.approveDirect("narrow-agent", ["discover", "invoke", "create", "modify"], ["running-log"])).access_token)!;
    mode(narrow, "live");
    const uses = (ws: string) => editJson(join(ws, "app.json"), (m) => ((m.requires ??= {}), (m.requires.apps = [{ id: "poster", operations: ["post@1"] }])));
    // Asked for and said no to: Running Log asks for post@1 and holds no grant to it.
    const asked = await modify(t.claude, uses);
    assert.equal((await t.platform.approveBuild(WEB_USER, asked.buildId, { declined: ["capability:poster/post@1"] })).status, "promoted");
    assert.ok(!t.platform.registry.grants("running-log").has("capability:poster/post@1"));
    const unseen = await modify(narrow, reword);
    assert.equal(unseen.status, "promoted", `asked for only, in an app it can't see: ${unseen.log.join("\n")}`);
    // Held for something else, the owner's card has the whole answer, the agent's log not (#845's shape 1).
    const host = await modify(narrow, asking({ hosts: ["api.example.com"] }));
    assert.equal(host.status, "review", host.log.join("\n"));
    assert.deepEqual([host.review!.asks?.grants, host.review!.hitl, host.review!.unseen], [["host:api.example.com"], "uses", ["hitl"]]);
    assert.ok(!host.log.some((l) => l.includes("owner's name")), host.log.join("\n"));
    const asSeen = t.platform.getBuild(narrow, host.buildId);
    assert.deepEqual([asSeen.review?.hitl, (asSeen.review as any)?.unseen], [undefined, undefined]);
    assert.ok(!String(asSeen.instructions ?? "").includes("owner's name"), String(asSeen.instructions));
    await t.platform.rejectBuild(USER, host.buildId);
    // Granted: the owner allows it, and the narrow agent's change waits, though it can't see Poster.
    t.platform.registry.approveGrant("running-log", "capability", "poster/post@1", USER.id);
    const granted = await modify(narrow, (ws) => editJson(join(ws, "app.json"), (m) => (m.purpose = `${m.purpose} (granted)`)));
    assert.equal(granted.status, "review", granted.log.join("\n"));
    assert.equal(granted.review!.hitl, "uses");
  });

  test("an app an agent changed without review waits for a review of all of it once a change gives it HITL, the owner's own too (#845, the owner's pick B)", async () => {
    const { t, mode, active, modify } = h;
    await installFrom(t.platform, join(FIXTURES, "ui-counter"));
    mode(t.claude, "live");
    // An agent's version goes live unreviewed.
    assert.equal((await modify(t.claude, reword, "ui-counter")).status, "promoted");
    // The agent's change that adds a hitl operation: all of it waits, every operation listed as new.
    const added = await modify(t.claude, addHitl, "ui-counter");
    assert.equal(added.status, "review", added.log.join("\n"));
    assert.deepEqual([added.review!.hitl, added.review!.whole], ["has", "has"]);
    const ops = t.platform.activeManifest("ui-counter").operations.length;
    assert.equal(added.review!.newOperations.length, ops + 1, "every operation, as a new app's");
    assert.ok(added.log.some((l) => l.includes("gives the app its first operation that acts in the owner's name (HITL): the owner reviews all of it")), added.log.join("\n"));
    assert.ok(!added.log.some((l) => l.includes("without the owner's review")), "no word of an approval mode");
    await t.platform.rejectBuild(USER, added.buildId);
    // The owner's own Change… that adds it waits the same way.
    const own = await modify(WEB_USER, addHitl, "ui-counter");
    assert.equal(own.status, "review", own.log.join("\n"));
    assert.deepEqual([own.review!.hitl, own.review!.whole], [undefined, "has"]);
    assert.ok(t.platform.registry.buildContext(own.buildId)?.reading, "read as a submission is: the code under it is mostly the agent's");
    assert.equal(own.review!.newOperations.length, ops + 1);
    assert.equal((await t.platform.approveBuild(WEB_USER, own.buildId)).status, "promoted");
    // Live, its reading stays with it, and the owner can have it read again.
    assert.equal(t.platform.getBuild(USER, own.buildId).read, true);
    const read = await t.platform.readBuildCode(USER, own.buildId);
    assert.ok("summary" in read || "unread" in read, JSON.stringify(read));
    assert.equal((t.platform.getBuild(t.claude, own.buildId) as { read?: boolean }).read, undefined, "the agent isn't told");
    // Its first: once live, a change waits by rule 2 alone, on a normal review.
    const after = await modify(t.claude, reword, "ui-counter");
    assert.deepEqual([after.status, after.review!.hitl, after.review!.whole], ["review", "has", undefined]);
    assert.equal(t.platform.getBuild(USER, after.buildId).read, undefined, "held, a normal review isn't read");
    // A normal review isn't read: live, it has no reading to show, and none to read again.
    assert.equal((await t.platform.approveBuild(WEB_USER, after.buildId)).status, "promoted");
    assert.equal(t.platform.getBuild(USER, after.buildId).read, undefined);
    await assert.rejects(t.platform.readBuildCode(USER, after.buildId), code("not_found"));
    assert.equal(active("ui-counter"), 4);
  });

  test("the first allowed use of a HITL operation, on an app an agent changed without review, waits for a review of all of it (#845, the owner's pick B)", async () => {
    const { t, mode, modify } = h;
    await installFrom(t.platform, posterDir());
    mode(t.claude, "live");
    assert.equal((await modify(t.claude, reword)).status, "promoted");
    const own = await modify(WEB_USER, (ws) => editJson(join(ws, "app.json"), (m) => ((m.requires ??= {}), (m.requires.apps = [{ id: "poster", operations: ["post@1"] }]))));
    assert.equal(own.status, "review", own.log.join("\n"));
    assert.equal(own.review!.whole, "uses");
  });

  test("a review of all of it never comes from an app the agent can't see: held for another reason, its build is as without it (#845, the owner's pick B)", async () => {
    const { t, modify, mode } = h;
    await installFrom(t.platform, posterDir());
    const dir = mkdtempSync(join(tmpdir(), "hewn-counter-"));
    cpSync(join(FIXTURES, "ui-counter"), dir, { recursive: true });
    rmSync(join(dir, "sample"), { recursive: true, force: true });
    editJson(join(dir, "app.json"), (m) => Object.assign(m, { id: "counter-n", name: "Counter N", abi: "2.9" }));
    await installFrom(t.platform, dir);
    const store = t.platform.agentStore;
    // An agent that sees Counter N alone, not Poster; its version goes live unreviewed.
    const narrow = store.authenticate(store.issue(store.approveDirect("narrow-agent", ["discover", "invoke", "create", "modify"], ["counter-n"])).access_token)!;
    mode(narrow, "live");
    assert.equal((await modify(narrow, reword, "counter-n")).status, "promoted");
    // It names Poster's post@1 as optional, and asks for a host: held for the host, a diff with nothing read.
    const held = await modify(narrow, (ws) => (asking({ hosts: ["api.example.com"] })(ws), editJson(join(ws, "app.json"), (m) => (m.requires.apps = [{ id: "poster", operations: ["post@1"], optional: true }]))), "counter-n");
    assert.equal(held.status, "review", held.log.join("\n"));
    assert.deepEqual([held.review!.whole, held.review!.asks?.grants], [undefined, ["host:api.example.com"]]);
    assert.deepEqual(held.review!.newOperations, [], "a diff: no operation is new");
    assert.ok(!held.log.some((l) => /reading the code|code wasn't read|code read by/.test(l)), held.log.join("\n"));
    const asSeen = t.platform.getBuild(narrow, held.buildId);
    assert.deepEqual(asSeen.review?.newOperations, []);
  });

  test("an install or an Official Apps update onto an app an agent changed without review isn't reviewed whole; the owner's own files are (#845, the owner's pick B)", async () => {
    const { t, mode, modify } = h;
    await installFrom(t.platform, join(FIXTURES, "ui-counter"));
    mode(t.claude, "live");
    assert.equal((await modify(t.claude, reword, "ui-counter")).status, "promoted");
    const withHitl = () => {
      const dir = mkdtempSync(join(tmpdir(), "hewn-counter-"));
      cpSync(join(FIXTURES, "ui-counter"), dir, { recursive: true });
      addHitl(dir);
      return readTree(dir);
    };
    const base = () => t.platform.registry.getCapability("ui-counter")!.activeVersion!;
    // Owner's files, handed in: all of it waits.
    const own = await t.platform.settle((await t.platform.submit(USER, { files: withHitl(), capabilityId: "ui-counter", baseVersion: base(), builder: "submitted", request: "post" })).buildId);
    assert.deepEqual([own.status, own.review?.whole], ["review", "has"], own.log.join("\n"));
    await t.platform.rejectBuild(USER, own.buildId);
    // An update ("bundle"): all of its code is new and none of it an agent's, so it goes live.
    const update = await t.platform.settle((await t.platform.submit(USER, { files: withHitl(), capabilityId: "ui-counter", baseVersion: base(), builder: "bundle", request: "Updated" })).buildId);
    assert.equal(update.status, "promoted", update.log.join("\n"));
  });

  test("the read mark takes the reader's whole line, never one that ends with its words (#845)", async () => {
    const { t } = h;
    const row = (id: string, log: string[]) => {
      t.platform.registry.insertBuild({ id, capabilityId: "running-log", kind: "modify", request: { capabilityId: "running-log", request: "x" }, requestedBy: "web", baseVersion: 1, builder: "claude" } as never);
      t.platform.registry.updateBuild(id, { status: "promoted", log });
    };
    row("b-read-1", ["attempt 1: reading the code (usually under a minute)", "attempt 1: code read by the owner's reader"]);
    row("b-read-2", ["attempt 1: schema fuzz: get crashed on {}: code read by the owner's reader"]);
    assert.equal(t.platform.getBuild(USER, "b-read-1").read, true);
    assert.equal(t.platform.getBuild(USER, "b-read-2").read, undefined, "an error's words at the end of a line");
  });

  test("with no agent version live unreviewed, a change that gives an app HITL is reviewed as a change (#845, the owner's pick B)", async () => {
    const { t, mode, modify } = h;
    await installFrom(t.platform, join(FIXTURES, "ui-counter"));
    // The owner's own: goes live, nothing an agent wrote under it.
    const own = await modify(WEB_USER, addHitl, "ui-counter");
    assert.equal(own.status, "promoted", own.log.join("\n"));
    // An agent's version the owner approved on review, then its change in Auto Mode that adds one: a normal review.
    const dir = mkdtempSync(join(tmpdir(), "hewn-counter-"));
    cpSync(join(FIXTURES, "ui-counter"), dir, { recursive: true });
    editJson(join(dir, "app.json"), (m) => ((m.id = "counter-b"), (m.name = "Counter B")));
    await installFrom(t.platform, dir);
    const fresh = "counter-b";
    const reviewed = await modify(t.claude, reword, fresh);
    assert.equal(reviewed.status, "review");
    assert.equal((await t.platform.approveBuild(WEB_USER, reviewed.buildId)).status, "promoted");
    mode(t.claude, "live");
    const added = await modify(t.claude, addHitl, fresh);
    assert.equal(added.status, "review", added.log.join("\n"));
    assert.deepEqual([added.review!.hitl, added.review!.whole], ["has", undefined]);
    assert.deepEqual(added.review!.newOperations.map((o) => o.key), ["post@1"], "only what's new");
  });

  test("the owner's own change goes live whatever the agents' modes, built on an agent's version too", async () => {
    const { t, mode, modify } = h;
    mode(t.claude, "live");
    assert.equal((await modify(t.claude, reword)).status, "promoted");
    mode(t.claude, "wait");
    const own = await modify(WEB_USER, asking({ hosts: ["api.example.com"] }));
    assert.equal(own.status, "promoted", own.log.join("\n"));
  });

  test("each version keeps whether it went live with the owner's OK, set as it goes live (#869)", async () => {
    const { t, mode, active, modify } = h;
    const ok = (v = active()!) => t.platform.registry.getVersion("running-log", v)!.ownerOk;
    assert.equal(ok(), true, "the owner's install");
    mode(t.claude, "live");
    assert.equal((await modify(t.claude, reword)).status, "promoted");
    assert.equal(ok(), false, "an agent's change in Auto Mode");
    // A quick change keeps the code of the version it changes, and so its fact: the owner OKed the sample, not the code.
    const sample = JSON.stringify([{ operation: "record_run", input: { distanceKm: 6, durationSeconds: 2000, date: "2026-10-02" } }]);
    assert.equal((await t.platform.settle((await t.platform.setSample(USER, "running-log", sample)).buildId)).status, "promoted");
    assert.equal(ok(), false, "a quick change on an agent's version");
    // The owner's own change on code without the OK keeps that: it doesn't OK the code it's built on (the owner's ruling,
    // 2026-12-28). So does a widgets build.
    const own = await modify(WEB_USER, reword);
    assert.equal(own.status, "promoted", own.log.join("\n"));
    assert.equal(ok(), false, "the owner's own change on an agent's version");
    t.queue(addWidget(1));
    const widgets = await t.platform.settle((await t.platform.addWidgets(WEB_USER, { capabilityId: "running-log", request: "a widget" })).buildId);
    assert.equal(widgets.status, "promoted", widgets.log.join("\n"));
    assert.equal(ok(), false, "the owner's widgets build on an agent's version");
    mode(t.claude, "wait");
    const held = await modify(t.claude, reword);
    assert.equal(held.status, "review");
    assert.equal((await t.platform.approveBuild(WEB_USER, held.buildId)).status, "promoted");
    assert.equal(ok(), true, "approved by the owner on review");
    const after = await modify(WEB_USER, reword);
    assert.equal(after.status, "promoted", after.log.join("\n"));
    assert.equal(ok(), true, "the owner's own change on a version with the OK");
    t.queue(addWidget(2));
    assert.equal((await t.platform.settle((await t.platform.addWidgets(WEB_USER, { capabilityId: "running-log", request: "a widget" })).buildId)).status, "promoted");
    assert.equal(ok(), true, "the owner's widgets build on a version with the OK");
    await t.platform.rollback(USER, "running-log", 2);
    assert.equal(ok(), false, "gone back to the agent's version: that version keeps its own fact");
  });
});

describe("a retry follows the mode of the agent whose build it carries on", () => {
  let h: ReturnType<typeof harness>;
  beforeEach(async () => {
    h = harness();
    await installSeed(h.t.platform);
  });
  afterEach(() => h.t.cleanup());

  /** What each mode makes of an agent's build, carried on by the owner. */
  const expected = { wait: "review", live: "promoted" } as const;

  for (const m of ["wait", "live"] as const) {
    test(`${m === "wait" ? "Checking required" : "Auto Mode"}: the owner's Retry, Continue and Ask builder to fix (retryOf) of an agent's failed change: ${expected[m]}`, async () => {
      const { t, mode } = h;
      mode(t.claude, m);
      // Retry.
      t.queue(halfDone);
      const failed = await t.platform.settle((await t.platform.modify(t.claude, { capabilityId: "running-log", request: "add a half" })).buildId);
      assert.equal(failed.status, "failed");
      t.queue(finish);
      const retried = await t.platform.settle((await t.platform.retryBuild(USER, failed.buildId)).buildId);
      assert.equal(retried.status, expected[m], retried.log.join("\n"));
      assert.equal(retried.requestedBy, "user");
      if (m === "wait") assert.equal(retried.review!.approval, "wait");
      if (retried.status === "review") await t.platform.rejectBuild(USER, retried.buildId);
      // The failed card's Ask builder to fix: the owner's words, on a retry of it.
      t.queue(halfDone);
      const failed2 = await t.platform.settle((await t.platform.modify(t.claude, { capabilityId: "running-log", request: "add a half" })).buildId);
      t.queue(finish);
      const fixed = await t.platform.settle((await t.platform.modify(USER, { capabilityId: "running-log", request: "Expect 0 runs.", failed: failed2.buildId })).buildId);
      assert.equal((fixed.request as { retryOf?: string }).retryOf, failed2.buildId);
      assert.equal(fixed.status, expected[m], fixed.log.join("\n"));
      if (fixed.status === "review") await t.platform.rejectBuild(USER, fixed.buildId);
      // Continue: a paused change carried on by the owner.
      t.queue(paused);
      const stopped = await t.platform.settle((await t.platform.modify(t.claude, { capabilityId: "running-log", request: "reword" })).buildId);
      assert.equal(stopped.failure?.paused, true, stopped.log.join("\n"));
      t.queue(reword);
      const continued = await t.platform.settle((await t.platform.retryBuild(USER, stopped.buildId)).buildId);
      assert.equal(continued.status, expected[m], continued.log.join("\n"));
    });

    test(`${m === "wait" ? "Checking required" : "Auto Mode"}: Hewn's own retry after a restart (autoRetryOf) of the owner's retry of an agent's change: ${expected[m]}`, async () => {
      const { t, mode } = h;
      mode(t.claude, m);
      t.queue(halfDone);
      const failed = await t.platform.settle((await t.platform.modify(t.claude, { capabilityId: "running-log", request: "add a half" })).buildId);
      // The owner's Retry hangs until Hewn restarts.
      t.queue(() => new Promise(() => {}));
      const hung = await t.platform.retryBuild(USER, failed.buildId);
      const copying: CapabilityBuilder = { name: "script", build: async (job: BuildJob) => (halfDone(job.workspace), finish(job.workspace)) };
      const restarted = platformWith(t.home, () => copying);
      try {
        const [again] = await restarted.recoverInterruptedBuilds();
        assert.ok(again, "retried");
        const b = await restarted.settle(again);
        assert.deepEqual([b.requestedBy, (b.request as { autoRetryOf?: string }).autoRetryOf], ["user", hung.buildId]);
        assert.equal(b.status, expected[m], b.log.join("\n"));
      } finally {
        restarted.close();
      }
    });
  }

  test("the owner's retry of their own failed change goes live", async () => {
    const { t } = h;
    t.queue(halfDone);
    const failed = await t.platform.settle((await t.platform.modify(USER, { capabilityId: "running-log", request: "add a half" })).buildId);
    t.queue(finish);
    assert.equal((await t.platform.settle((await t.platform.retryBuild(USER, failed.buildId)).buildId)).status, "promoted");
  });

  test("two agents in a retry chain: the strictest mode holds it", async () => {
    const { t, mode, second } = h;
    const other = second();
    /** `first`'s change fails; `by` retries it (finishing it): what comes of it. */
    const chain = async (first: Agent, by: Agent) => {
      t.queue(halfDone);
      const failed = await t.platform.settle((await t.platform.modify(first, { capabilityId: "running-log", request: "add a half" })).buildId);
      t.queue(finish);
      const b = await t.platform.settle((await t.platform.retryBuild(by, failed.buildId)).buildId);
      if (b.status === "review") await t.platform.rejectBuild(USER, b.buildId);
      return b.status;
    };
    mode(t.claude, "wait");
    mode(other, "live");
    assert.equal(await chain(t.claude, other), "review", "a live agent's retry of a waiting agent's build waits");
    mode(t.claude, "live");
    mode(other, "wait");
    assert.equal(await chain(t.claude, other), "review", "its own mode holds it too");
    mode(other, "live");
    assert.equal(await chain(t.claude, other), "promoted");
  });

  test("Ask builder to fix on a held build (fixOf) waits in both modes: a change, and a new tool (carriesOn held)", async () => {
    const { t, mode, modify, warnWith } = h;
    mode(t.claude, "live");
    // Ask builder to fix is on a held build's warnings.
    warnWith({ check: "test", message: "a string that looks like a key", file: "src/index.ts", line: 3 });
    // Held in Auto Mode for what it asks for; the owner's fix of it is held again.
    const held = await modify(t.claude, asking({ hosts: ["api.example.com"] }));
    assert.equal(held.status, "review");
    t.queue(reword);
    const fix = await t.platform.settle((await t.platform.modify(WEB_USER, { capabilityId: "running-log", request: "Fix the warnings", held: held.buildId })).buildId);
    assert.equal(fix.status, "review", fix.log.join("\n"));
    assert.equal(fix.review!.approval, "wait");
    assert.match(fix.log.join("\n"), /the owner asked for this fix and allows it before it goes live/);
    // A held new tool's fix (it carries on from the held tool's files).
    t.queue((ws) => (cpSync(join(FIXTURES, "ui-counter"), ws, { recursive: true }), asking({ config: ["START"] })(ws)));
    const tool = await t.platform.settle((await t.platform.create(t.claude, { name: "UI Counter", purpose: "Count taps.", requirements: "A counter." })).buildId);
    assert.equal(tool.status, "review", tool.log.join("\n"));
    let carried: string | undefined;
    t.queue((_ws, job) => void (carried = job.carriesOn));
    const toolFix = await t.platform.settle((await t.platform.create(WEB_USER, { name: "UI Counter", purpose: "Count taps.", requirements: "Fix the warnings", held: tool.buildId })).buildId);
    assert.equal(carried, "held");
    assert.equal(toolFix.status, "review", toolFix.log.join("\n"));
    assert.equal(toolFix.review!.approval, "wait");
  });
});

describe("Auto Mode decides on the live version as it is when the checks pass", () => {
  let h: ReturnType<typeof harness>;
  beforeEach(async () => {
    h = harness();
    await installSeed(h.t.platform);
  });
  afterEach(() => h.t.cleanup());
  /** A change that asks for host X, allowed by the owner and granted: live as the next version. */
  const withHost = async (host = "api.example.com") => {
    const { t, modify } = h;
    const held = await modify(t.claude, asking({ hosts: [host] }));
    assert.equal(held.status, "review", held.log.join("\n"));
    assert.equal((await t.platform.approveBuild(WEB_USER, held.buildId)).status, "promoted");
    t.platform.approveGrants(USER, "running-log");
  };

  test("a rollback while it's checked: it waits (the tool moved under it), and what it asks for is new against the version now live", async () => {
    const { t, mode, active } = h;
    mode(t.claude, "live");
    await withHost();
    assert.equal(active(), 2);
    // The owner rolls back while the build's checks run (after its builder, before it would go live).
    const v = (t.platform as any).d.validation;
    const steps = v.validateSteps.bind(v);
    let rolled = false;
    v.validateSteps = async (...a: unknown[]) => {
      if (!rolled) (rolled = true), await t.platform.rollback(USER, "running-log", 1);
      return steps(...a);
    };
    t.queue(reword);
    const b = await t.platform.modify(t.claude, { capabilityId: "running-log", request: "reword" });
    const done = await t.platform.settle(b.buildId);
    assert.equal(done.status, "review", done.log.join("\n"));
    assert.equal(done.review!.moved, true);
    assert.deepEqual(done.review!.asks?.grants, ["host:api.example.com"], "v1 doesn't ask for it");
    assert.match(done.log.join("\n"), /the app was rolled back, changed or deleted while this was built and checked/);
    assert.equal(active(), 1, "the rollback stands");
    assert.equal((await t.platform.approveBuild(WEB_USER, b.buildId)).status, "failed", "Allow refuses it as for any build the tool moved under");
  });

  test("deleted while it's checked: it waits (Auto Mode), and Allow refuses it", async () => {
    const { t, mode, active } = h;
    mode(t.claude, "live");
    const v = (t.platform as any).d.validation;
    const steps = v.validateSteps.bind(v);
    let deleted = false;
    v.validateSteps = async (...a: unknown[]) => {
      if (!deleted) (deleted = true), await t.platform.archive(USER, "running-log");
      return steps(...a);
    };
    t.queue(reword);
    const b = await t.platform.modify(t.claude, { capabilityId: "running-log", request: "reword" });
    const done = await t.platform.settle(b.buildId);
    assert.equal(done.status, "review", done.log.join("\n"));
    assert.equal(done.review!.moved, true);
    assert.equal(active(), 1);
    assert.equal((await t.platform.approveBuild(WEB_USER, b.buildId)).status, "failed");
  });

  /** Hold the next migration of the live data until `release()`; `migrating` resolves once it has started. */
  const holdMigration = () => {
    const rt = (h.t.platform as any).runtime;
    const migrate = rt.migrate.bind(rt);
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const migrating = new Promise<void>((r) => (started = r));
    let once = false;
    rt.migrate = async (state: { scratch?: string }, ...rest: unknown[]) => {
      if (!state.scratch && !once) (once = true), started(), await gate;
      return migrate(state, ...rest);
    };
    return { release, migrating, undo: () => (rt.migrate = migrate) };
  };
  /** A change with a migration of its own (a new column). */
  const column = (name: string) => (ws: string) => writeFileSync(join(ws, "migrations", `002_${name}.sql`), `ALTER TABLE runs ADD COLUMN ${name} TEXT;\n`);
  const backups = () => (h.t.platform as any).runtime.listStates("running-log", "backup:before-v").then((x: string[]) => x.length);

  test("one version goes live at a time: a rollback or an import asked while one migrates waits, then goes; a delete or a restore then is refused", async () => {
    const { t, mode, active } = h;
    mode(t.claude, "live");
    assert.equal((await h.modify(t.claude, reword)).status, "promoted");
    assert.equal(active(), 2);
    const hold = holdMigration();
    try {
      t.queue(column("note"));
      const b = await t.platform.modify(t.claude, { capabilityId: "running-log", request: "a note" });
      await hold.migrating;
      // An import waits: into the version live after it (v3, whose migration adds the column it fills in).
      let imported = false;
      const run = { id: "r1", date: "2026-12-01", distance_km: 5, duration_seconds: 1500, notes: null, recorded_at: "2026-12-01T00:00:00Z", note: "imported" };
      const importing = t.platform.importData(USER, "running-log", { runs: [run] }).finally(() => (imported = true));
      const rollback = t.platform.rollback(USER, "running-log", 1);
      assert.throws(() => t.platform.archive(USER, "running-log"), code("conflict", /going live right now/));
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(imported, false, "the import waits for the version going live");
      hold.release();
      const done = await t.platform.settle(b.buildId);
      assert.equal(done.status, "promoted", done.log.join("\n"));
      assert.deepEqual(await importing, { rows: 1 }, "it landed after v3 went live: the column it fills in is there");
      assert.deepEqual(await rollback, { from: 3, to: 1, words: "v3 → v1" }, "after it, from the version it made live");
      const state = await (t.platform as any).runtime.dumpState({ capabilityId: "running-log" });
      assert.equal(state.runs[0].note, "imported");
      assert.equal(active(), 1);
      await t.platform.invoke(USER, { capabilityId: "running-log", operation: "list_runs" });
    } finally {
      hold.undo();
    }
  });

  test("a start over asked while a version migrates waits, then empties the data of the version that went live", async () => {
    const { t, mode, active } = h;
    mode(t.claude, "live");
    const hold = holdMigration();
    try {
      t.queue(column("note"));
      const b = await t.platform.modify(t.claude, { capabilityId: "running-log", request: "a note" });
      await hold.migrating;
      let emptied = false;
      const over = t.platform.startOver(USER, "running-log", { confirm: "running-log" }).finally(() => (emptied = true));
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(emptied, false, "it waits for the version going live");
      hold.release();
      const done = await t.platform.settle(b.buildId);
      assert.equal(done.status, "promoted", done.log.join("\n"));
      await over;
      assert.equal(active(), 2);
      // Migrated again from scratch with v2's migrations: its column is there.
      const run = { id: "r1", date: "2026-12-01", distance_km: 5, duration_seconds: 1500, notes: null, recorded_at: "2026-12-01T00:00:00Z", note: "after" };
      assert.deepEqual(await t.platform.importData(USER, "running-log", { runs: [run] }), { rows: 1 });
    } finally {
      hold.undo();
    }
  });

  test("a start over's sample data replays under the lock: a version queued meanwhile migrates the data after it", async () => {
    const { t } = h;
    const p = t.platform as any;
    const sharing = p.d.sharing;
    const replay = sharing.replaySample.bind(sharing);
    const rt = p.runtime;
    const migrate = rt.migrate.bind(rt);
    const lock = p.promotionLock.bind(p);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let replaying!: () => void;
    const started = new Promise<void>((r) => (replaying = r));
    const order: string[] = [];
    let asked = 0;
    sharing.replaySample = async (...a: unknown[]) => {
      replaying();
      await gate;
      const r = await replay(...a);
      order.push("replayed");
      return r;
    };
    rt.migrate = async (state: { scratch?: string }, ...rest: unknown[]) => {
      if (!state.scratch) order.push("migrate live");
      return migrate(state, ...rest);
    };
    p.promotionLock = (id: string, fn: () => Promise<unknown>, what?: string) => (asked++, lock(id, fn, what));
    try {
      const over = t.platform.startOver(USER, "running-log", { confirm: "running-log", sample: true });
      await started;
      order.length = 0;
      // A delete meanwhile is refused, saying what's going on.
      assert.throws(() => t.platform.archive(USER, "running-log"), code("conflict", /^running-log is being started over right now; try again in a moment$/));
      t.queue(column("c"));
      const b = await t.platform.modify(WEB_USER, { capabilityId: "running-log", request: "a column" });
      while (asked < 2) await new Promise((r) => setTimeout(r, 20));
      await new Promise((r) => setTimeout(r, 50));
      assert.deepEqual(order, [], "the version waits for the replay");
      release();
      assert.ok((await over).sample, "the sample data replayed");
      const done = await t.platform.settle(b.buildId);
      assert.equal(done.status, "promoted", done.log.join("\n"));
      assert.deepEqual(order, ["replayed", "migrate live"]);
    } finally {
      sharing.replaySample = replay;
      rt.migrate = migrate;
      p.promotionLock = lock;
    }
  });

  test("an Allow and an Auto Mode change at once: they take turns; the one built on a version no longer live fails before it migrates", async () => {
    const { t, mode, active } = h;
    // Held (Checking required) on v1.
    t.queue(column("a"));
    const held = await t.platform.settle((await t.platform.modify(t.claude, { capabilityId: "running-log", request: "a" })).buildId);
    assert.equal(held.status, "review");
    // An Auto Mode change on v1 too, made to migrate slowly; the Allow comes while it migrates.
    mode(t.claude, "live");
    const hold = holdMigration();
    try {
      t.queue(column("b"));
      const b = await t.platform.modify(t.claude, { capabilityId: "running-log", request: "b" });
      await hold.migrating;
      const before = await backups();
      const allow = t.platform.approveBuild(WEB_USER, held.buildId);
      hold.release();
      assert.equal((await t.platform.settle(b.buildId)).status, "promoted");
      const allowed = await allow;
      assert.equal(allowed.status, "failed", allowed.log.join("\n"));
      assert.match(allowed.log.join("\n"), /the app changed while this went live/);
      assert.ok(!allowed.log.some((l) => /migrations applied|state backed up/.test(l)), "it backed up and migrated nothing");
      assert.equal(await backups(), before, "no backup of its own");
      assert.equal(active(), 2, "the Auto Mode change stays live");
      assert.deepEqual((await t.platform.invoke(USER, { capabilityId: "running-log", operation: "list_runs" })).result !== undefined, true);
    } finally {
      hold.undo();
    }
  });

  test("a version that moved before the lock: the build fails (or waits, in Auto Mode) before any backup or migration, a new tool's too", async () => {
    const { t, active } = h;
    // The owner's own change, built on v1; rolled back to... v1 is the only one: make v2 first, then roll back while it's checked.
    assert.equal((await h.modify(WEB_USER, reword)).status, "promoted");
    const v = (t.platform as any).d.validation;
    const steps = v.validateSteps.bind(v);
    let rolled = false;
    v.validateSteps = async (...a: unknown[]) => {
      if (!rolled) (rolled = true), await t.platform.rollback(USER, "running-log", 1);
      return steps(...a);
    };
    const before = await backups();
    const own = await h.modify(WEB_USER, column("c"));
    assert.equal(own.status, "failed", own.log.join("\n"));
    assert.match(own.log.join("\n"), /the app changed while this went live/);
    assert.equal(await backups(), before);
    assert.equal(active(), 1);
    v.validateSteps = steps;
    // A new tool (no state before it): nothing to back up, and a check that fails changes nothing either.
    t.queue((ws) => cpSync(join(FIXTURES, "ui-counter"), ws, { recursive: true }));
    const created = await t.platform.settle((await t.platform.create(WEB_USER, { name: "UI Counter", purpose: "Count taps.", requirements: "A counter." })).buildId);
    assert.equal(created.status, "promoted", created.log.join("\n"));
    assert.ok(!created.log.some((l) => /state backed up/.test(l)));
    // A new tool whose id moved while it was checked. Nothing Hewn offers does that today (its id is reserved from the
    // start, and an install or another create of it is refused meanwhile), so the registry is changed by hand: deleted
    // meanwhile. It fails before any backup or migration, and nothing of it goes live.
    let moved = false;
    v.validateSteps = async (...a: unknown[]) => {
      if (!moved) (moved = true), t.platform.registry.setOwnerPrefs("widget-counter", { archivedAt: new Date().toISOString() });
      return steps(...a);
    };
    try {
      t.queue((ws) => cpSync(join(FIXTURES, "widget-counter"), ws, { recursive: true }));
      const late = await t.platform.settle((await t.platform.create(WEB_USER, { name: "Widget Counter", purpose: "Count.", requirements: "A counter." })).buildId);
      assert.equal(late.status, "failed", late.log.join("\n"));
      assert.match(late.log.join("\n"), /the app changed while this went live/);
      assert.ok(!late.log.some((l) => /state backed up|migrations applied/.test(l)), late.log.join("\n"));
      assert.equal(t.platform.registry.getCapability("widget-counter")?.activeVersion ?? null, null, "nothing of it went live");
    } finally {
      v.validateSteps = steps;
    }
  });

  test("an optional tool (ABI 2.9): one that isn't installed doesn't hold a change; an installed one is new access, marked optional on Allow", async () => {
    const { t, mode, active, modify } = h;
    mode(t.claude, "live");
    // At 2.9 sample data that adds rows needs sampleData (#667): this change has none, as it isn't about sample data.
    const optional = (...tools: [string, string][]) => (ws: string) => {
      rmSync(join(ws, "sample"), { recursive: true, force: true });
      editJson(join(ws, "app.json"), (m) => ((m.abi = "2.9"), (m.requires ??= {}), (m.requires.apps = tools.map(([id, op]) => ({ id, operations: [op], optional: true })))));
    };
    // Not installed: nothing to ask for yet, so it goes live without the owner (it's asked for once that tool is there).
    const before = active()!;
    const missing = await modify(t.claude, optional(["reading-list", "list_books@1"]));
    assert.equal(missing.status, "promoted", missing.log.join("\n"));
    assert.equal(active(), before + 1);
    assert.equal(t.platform.readiness("running-log").optionalGrants, undefined, "nothing asked for while it isn't installed");
    // Installed, and new to the tool: new access, so the change waits, with the grant in asks and on Allow, marked optional.
    await installFrom(t.platform, join(FIXTURES, "ui-counter"));
    const installed = await modify(t.claude, optional(["reading-list", "list_books@1"], ["ui-counter", "get@1"]));
    assert.equal(installed.status, "review", installed.log.join("\n"));
    assert.deepEqual(installed.review!.asks, { grants: ["capability:ui-counter/get@1"], settings: [] });
    assert.deepEqual(installed.review!.allow?.optional, ["capability:ui-counter/get@1"], "Allow marks it optional");
    assert.equal(active(), before + 1, "nothing more went live");
  });

  test("new access of every kind waits: another tool's operation, a model, a host made wider, a host removed then asked for again", async () => {
    const { t, mode, active, modify } = h;
    await installFrom(t.platform, join(FIXTURES, "ui-counter"));
    mode(t.claude, "live");
    const another = await modify(t.claude, (ws) => editJson(join(ws, "app.json"), (m) => ((m.requires ??= {}), (m.requires.apps = [{ id: "ui-counter", operations: ["get@1"] }]))));
    assert.equal(another.status, "review", another.log.join("\n"));
    assert.deepEqual(another.review!.asks, { grants: ["capability:ui-counter/get@1"], settings: [] });
    await t.platform.rejectBuild(USER, another.buildId);
    const model = await modify(t.claude, (ws) => editJson(join(ws, "app.json"), (m) => ((m.abi = "2.2"), (m.requires ??= {}), (m.requires.model = { tier: "light" }))));
    assert.equal(model.status, "review", model.log.join("\n"));
    assert.deepEqual(model.review!.asks, { grants: ["model:light"], settings: [] });
    await t.platform.rejectBuild(USER, model.buildId);
    await withHost("api.example.com");
    const wider = await modify(t.claude, (ws) => editJson(join(ws, "app.json"), (m) => (m.requires.hosts = ["*.example.com"])));
    assert.equal(wider.status, "review", wider.log.join("\n"));
    assert.deepEqual(wider.review!.asks, { grants: ["host:*.example.com"], settings: [] });
    await t.platform.rejectBuild(USER, wider.buildId);
    // Dropped (live: it asks for less), then asked for again: new against the version now live.
    const before = active()!;
    const dropped = await modify(t.claude, (ws) => editJson(join(ws, "app.json"), (m) => delete m.requires.hosts));
    assert.equal(dropped.status, "promoted", dropped.log.join("\n"));
    assert.equal(active(), before + 1);
    const again = await modify(t.claude, asking({ hosts: ["api.example.com"] }));
    assert.equal(again.status, "review", again.log.join("\n"));
    assert.deepEqual(again.review!.asks, { grants: ["host:api.example.com"], settings: [] });
  });

  test("a setting or key whose words changed waits as a new one", async () => {
    const { t, mode, modify } = h;
    await installFrom(t.platform, join(FIXTURES, "site-connection"));
    mode(t.claude, "live");
    const setting = await modify(t.claude, (ws) => editJson(join(ws, "app.json"), (m) => (m.config[0].description = "Paste your API key here")), "site-connection");
    assert.equal(setting.status, "review", setting.log.join("\n"));
    assert.deepEqual(setting.review!.asks, { grants: [], settings: ["SITE_URL"] });
    await installFrom(t.platform, join(FIXTURES, "secret-echo"));
    const key = await modify(t.claude, (ws) => editJson(join(ws, "app.json"), (m) => (m.requires.secrets[0].description = "Your bank password")), "secret-echo");
    assert.equal(key.status, "review", key.log.join("\n"));
    assert.deepEqual(key.review!.asks, { grants: [], settings: ["API_TOKEN"] });
  });

  test("the agent's own code (apps_submit) and a widgets build go live in Auto Mode", async () => {
    const { t, mode, active } = h;
    mode(t.claude, "live");
    const pack = await t.platform.pack(t.claude, { kind: "modify", capabilityId: "running-log" });
    const files = pack.files
      .filter((f) => !/^(CONTRACTS\.md|OTHER_APPS\.md|PLATFORM_UI\.css|\.hewn-contracts\/|owner-instructions\/)/.test(f.path))
      .map((f) => (f.path === "app.json" ? { ...f, content: JSON.stringify({ ...JSON.parse(f.content), purpose: "Runs, reworded by the agent." }, null, 2) } : f));
    const sent = await t.platform.settle((await t.platform.submitFiles(t.claude, { files, capabilityId: "running-log", request: "reword", baseVersion: 1 })).buildId);
    assert.equal(sent.status, "promoted", sent.log.join("\n"));
    assert.equal(active(), 2);
    await installFrom(t.platform, join(FIXTURES, "ui-counter"));
    t.queue((ws) => {
      editJson(join(ws, "app.json"), (m) => {
        m.abi = "2.3";
        m.operations.push({ name: "widget_count", description: "Count widget", version: 1, sideEffect: "read", inputSchema: { type: "object", properties: {} }, outputSchema: { type: "object", required: ["template"] } });
        m.widgets = [{ name: "count", version: 1, title: "Count", operation: "widget_count@1", sizes: ["small"], open: "ui" }];
      });
      editText(join(ws, "src/index.ts"), (x) => x.replace(/};\s*$/, `  "widget_count@1": (_: unknown, { db }: Ctx) => ({ template: "stat", value: count(db), caption: "taps" }),\n};\n`));
      editJson(join(ws, "tests/cases.json"), (c) => c.push({ name: "widget", operation: "widget_count", input: {}, expect: { template: "stat", value: 1 } }));
    });
    const w = await t.platform.settle((await t.platform.addWidgets(t.claude, { capabilityId: "ui-counter", request: "a count" })).buildId);
    assert.equal(w.status, "promoted", w.log.join("\n"));
    assert.deepEqual(t.platform.activeManifest("ui-counter").widgets?.map((x) => x.name), ["count"]);
  });

  test("the mode is read when the checks pass: switched mid-build, it follows the new one; what waits already stays waiting", async () => {
    const { t, mode, modify } = h;
    const midway = async (from: "wait" | "live", to: "wait" | "live") => {
      mode(t.claude, from);
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      t.queue(async (ws) => (await gate, reword(ws)));
      const b = await t.platform.modify(t.claude, { capabilityId: "running-log", request: "reword" });
      await new Promise((r) => setTimeout(r, 100));
      mode(t.claude, to);
      release();
      return t.platform.settle(b.buildId);
    };
    assert.equal((await midway("wait", "live")).status, "promoted");
    const held = await midway("live", "wait");
    assert.equal(held.status, "review");
    mode(t.claude, "live");
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(t.platform.getBuild(USER, held.buildId).status, "review", "switching to Auto Mode lets nothing go");
    assert.equal((await modify(t.claude, reword)).status, "promoted");
    assert.equal(t.platform.getBuild(USER, held.buildId).status, "review");
  });
});

describe("whose mode: a create's retry, an agent gone, another agent's view", () => {
  let h: ReturnType<typeof harness>;
  beforeEach(async () => {
    h = harness();
    await installSeed(h.t.platform);
  });
  afterEach(() => h.t.cleanup());

  test("the owner's Retry of an agent's failed new tool waits on Checking required", async () => {
    const { t } = h;
    t.queue((ws) => (cpSync(join(FIXTURES, "ui-counter"), ws, { recursive: true }), writeFileSync(join(ws, "tests", "cases.json"), "[")));
    const failed = await t.platform.settle((await t.platform.create(t.claude, { name: "UI Counter", purpose: "Count taps.", requirements: "A counter." })).buildId);
    assert.equal(failed.status, "failed");
    t.queue((ws) => cpSync(join(FIXTURES, "ui-counter"), ws, { recursive: true }));
    const retried = await t.platform.settle((await t.platform.retryBuild(USER, failed.buildId)).buildId);
    assert.equal(retried.status, "review", retried.log.join("\n"));
    assert.equal(retried.review!.approval, "wait");
  });

  test("the owner's Retry of a build by an agent since disconnected waits (Hewn no longer knows its mode)", async () => {
    const { t, mode } = h;
    mode(t.claude, "live");
    t.queue(halfDone);
    const failed = await t.platform.settle((await t.platform.modify(t.claude, { capabilityId: "running-log", request: "add a half" })).buildId);
    t.platform.updateAgent(USER, "claude-code", "revoke");
    t.queue(finish);
    const retried = await t.platform.settle((await t.platform.retryBuild(USER, failed.buildId)).buildId);
    assert.equal(retried.status, "review", retried.log.join("\n"));
  });

  test("an agent sees why a build is held only for its own: another's says only that it waits for the owner", async () => {
    const { t, second } = h;
    const other = second();
    t.queue(reword);
    const held = await t.platform.settle((await t.platform.modify(t.claude, { capabilityId: "running-log", request: "reword" })).buildId);
    assert.equal(held.status, "review");
    const own = t.platform.getBuild(t.claude, held.buildId);
    assert.equal(own.review!.approval, undefined, "its own: held, by no named mode either");
    assert.match(own.instructions!, /an agent's new apps and changes wait for the owner's approval/);
    const seen = t.platform.getBuild(other, held.buildId);
    assert.equal(seen.review!.approval, undefined);
    assert.equal(seen.review!.asks, undefined);
    assert.doesNotMatch(JSON.stringify(seen), /Checking required|Auto Mode/);
    assert.match(seen.instructions!, /waits for the owner's review/);
    assert.equal((await t.platform.waitForBuild(other, held.buildId, { timeoutMs: 100 })).review!.approval, undefined);
    assert.ok(!seen.log.some((l) => /goes live \(/.test(l)), seen.log.join("\n"));
    // Decided: another agent's view of its log still says no why.
    await t.platform.rejectBuild(USER, held.buildId);
    const decided = t.platform.getBuild(other, held.buildId);
    assert.equal(decided.status, "cancelled");
    assert.ok(!decided.log.some((l) => /goes live \(|an agent's new tools/.test(l)), decided.log.join("\n"));
    assert.ok(t.platform.getBuild(t.claude, held.buildId).log.some((l) => /an agent's new apps and changes wait/.test(l)), "its own keeps why");
  });
});

test("which operations a change takes HITL off: a newer version without the mark; one removed altogether or kept marked isn't one", () => {
  const op = (name: string, version: number, more: Record<string, unknown> = {}) => ({ name, version, description: name, sideEffect: "write", input: {}, output: {}, ...more });
  const m = (...operations: ReturnType<typeof op>[]) => ({ operations }) as any;
  const live = m(op("post", 1, { hitl: true }), op("wipe", 1, { hitl: true }), op("get", 1));
  assert.deepEqual(hitlTakenOff(live, m(op("post", 1, { hitl: true }), op("post", 2), op("wipe", 1, { hitl: true }))), ["post"]);
  assert.deepEqual(hitlTakenOff(live, m(op("post", 1, { hitl: true }))), [], "wipe removed altogether");
  assert.deepEqual(hitlTakenOff(live, m(op("post", 1, { hitl: true }), op("post", 2, { hitl: true }), op("get", 2))), [], "kept marked; get was never marked");
  assert.deepEqual(hitlTakenOff(undefined, m(op("post", 1))), [], "a new app takes nothing off");
  // Once a change without the mark is live, a later change takes nothing more off.
  const since = m(op("post", 1, { hitl: true }), op("post", 2), op("wipe", 1, { hitl: true }));
  assert.deepEqual(hitlTakenOff(since, since), []);
});

