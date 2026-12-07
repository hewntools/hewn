// SPDX-License-Identifier: AGPL-3.0-or-later
// An agent's approval mode: on Checking required ("wait") everything it builds waits for the owner; on Full auto
// ("live") it goes live once the checks pass, and only new access and new settings wait. The owner's retry of an
// agent's build is that agent's build, and follows its mode.
import assert from "node:assert/strict";
import { cpSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { type Agent, USER, WEB_USER } from "@hewntools/core/auth.ts";
import type { ApprovalMode } from "@hewntools/core/agents.ts";
import type { BuildJob, CapabilityBuilder } from "@hewntools/cli/builders/types.ts";
import { PlatformError } from "@hewntools/core/errors.ts";
import type { CheckWarning } from "@hewntools/core/ports.ts";
import { editJson, editText, FIXTURES, installFrom, installSeed, platformWith, setup } from "./helpers.ts";

const code = (c: string, message?: RegExp) => (e: unknown) => e instanceof PlatformError && e.code === c && (!message || message.test(e.message));

/** A change that adds `dump_runs@1` (every row). */
function addDump(ws: string) {
  editJson(join(ws, "capability.json"), (m) => {
    const list = m.operations.find((o: any) => o.name === "list_runs");
    m.operations.push({ ...structuredClone(list), name: "dump_runs", description: "Every run" });
  });
  editText(join(ws, "src", "index.ts"), (s) => s.replace('  "list_runs@1"', '  "dump_runs@1"(input: Range, ctx: Ctx) {\n    return operations["list_runs@1"](input, ctx);\n  },\n\n  "list_runs@1"'));
  editJson(join(ws, "tests", "cases.json"), (c) => c.push({ name: "dump", operation: "dump_runs", input: {}, expect: { runs: "$any" } }));
}
/** A change that adds nothing: a clearer description. */
const reword = (ws: string) => editJson(join(ws, "capability.json"), (m) => (m.purpose = `${m.purpose} (reworded)`));
/** What a change asks for in its manifest: a host, a key (only a connection holds one), a setting. */
const asking = (add: { hosts?: string[]; secrets?: string[]; config?: string[] }) => (ws: string) =>
  editJson(join(ws, "capability.json"), (m) => {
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

describe("approval mode: Checking required and Full auto", () => {
  let h: ReturnType<typeof harness>;
  beforeEach(async () => {
    h = harness();
    await installSeed(h.t.platform);
  });
  afterEach(() => h.t.cleanup());

  test("every agent starts on Checking required; the owner can choose Full auto and back, nothing else; Activity has it", () => {
    const { t } = h;
    assert.deepEqual(t.platform.agents(USER).map((a) => a.approvalMode), ["wait", "wait", "wait"]);
    t.platform.updateAgent(USER, "claude-code", { approvalMode: "live" });
    assert.equal(t.platform.agentStore.approvalMode("claude-code"), "live");
    assert.equal(t.platform.agents(USER).find((a) => a.id === "claude-code")!.approvalMode, "live");
    assert.throws(() => t.platform.updateAgent(USER, "claude-code", { approvalMode: "soon" as never }), code("invalid_request", /Checking required.*Full auto/));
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

  test("on Full auto a change goes live once the checks pass: with a warning (its log keeps it), an added operation, a changed screen", async () => {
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

  test("on Full auto a change to a connection goes live; anything new it reaches waits", async () => {
    const { t, mode, active, modify } = h;
    await installFrom(t.platform, join(FIXTURES, "secret-echo"));
    mode(t.claude, "live");
    const reworded = await modify(t.claude, reword, "secret-echo");
    assert.equal(reworded.status, "promoted", reworded.log.join("\n"));
    const reaches = await modify(t.claude, asking({ hosts: ["api.example.com"] }), "secret-echo");
    assert.equal(reaches.status, "review", reaches.log.join("\n"));
    assert.deepEqual(reaches.review!.asks, { grants: ["host:api.example.com"], settings: [] });
    assert.equal(reaches.review!.connection, true);
    assert.equal(active("secret-echo"), 2, "not live");
  });

  test("on Full auto new access and new settings wait, saying what they ask for: a host, a key, a setting", async () => {
    const { t, mode, active, modify } = h;
    mode(t.claude, "live");
    const host = await modify(t.claude, asking({ hosts: ["api.example.com"] }));
    assert.equal(host.status, "review", host.log.join("\n"));
    assert.deepEqual(host.review!.asks, { grants: ["host:api.example.com"], settings: [] });
    assert.equal(host.review!.approval, undefined, "not the mode: what it asks for");
    assert.match(host.log.join("\n"), /waiting for the owner's review before it goes live \(on Full auto, new access and new settings wait for the owner, and it asks for new access \(host:api\.example\.com\)\)/);
    assert.match(host.instructions!, /on Full auto, new access and new settings wait for the owner/);
    assert.equal((await t.platform.rejectBuild(USER, host.buildId)).status, "cancelled");
    const setting = await modify(t.claude, asking({ hosts: ["api.example.com"], config: ["CITY"] }));
    assert.equal(setting.status, "review", setting.log.join("\n"));
    assert.deepEqual(setting.review!.asks, { grants: ["host:api.example.com"], settings: ["CITY"] });
    assert.match(setting.log.join("\n"), /it asks for new access \(host:api\.example\.com\) and a new setting \(CITY\)/);
    assert.equal(active(), 1, "nothing went live");
    // Allowed: live, and what it asks for still waits for the owner's grant and value (grants block in both modes).
    assert.equal((await t.platform.approveBuild(WEB_USER, setting.buildId)).status, "promoted");
    const ready = t.platform.readiness("running-log");
    assert.equal(ready.ready, false);
    assert.deepEqual([ready.pendingGrants, ready.missingConfig], [["host:api.example.com"], ["CITY"]]);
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

  test("on Full auto a new tool goes live once it passes, unless it asks for access or a setting", async () => {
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
    assert.match(held.log.join("\n"), /\(the agent is on Checking required: its new tools and changes wait for the owner's approval\)/);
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

  test("the owner's own change goes live whatever the agents' modes, built on an agent's version too", async () => {
    const { t, mode, modify } = h;
    mode(t.claude, "live");
    assert.equal((await modify(t.claude, reword)).status, "promoted");
    mode(t.claude, "wait");
    const own = await modify(WEB_USER, asking({ hosts: ["api.example.com"] }));
    assert.equal(own.status, "promoted", own.log.join("\n"));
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
    test(`${m === "wait" ? "Checking required" : "Full auto"}: the owner's Retry, Continue and Ask builder to fix (retryOf) of an agent's failed change: ${expected[m]}`, async () => {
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

    test(`${m === "wait" ? "Checking required" : "Full auto"}: Hewn's own retry after a restart (autoRetryOf) of the owner's retry of an agent's change: ${expected[m]}`, async () => {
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
    // Held on Full auto for what it asks for; the owner's fix of it is held again.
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
