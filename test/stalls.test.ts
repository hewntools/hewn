// SPDX-License-Identifier: AGPL-3.0-or-later
// Stalls: what was running when Hewn's tools stopped responding, told so before their restart, and a tool that
// does it 3 times within an hour suspended until the owner resumes it. (On workerd, with a real
// stall and the watchdog: workerd-runaway.test.ts.)
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import type { Platform } from "@hewntools/core/platform.ts";
import { nodePlatform } from "@hewntools/test-host/index.ts";
import { FUZZ_OLD_VIA, NO_LOSS_BASE_VIA, NO_LOSS_VIA } from "@hewntools/core/platform/stalls.ts";
import { FIXTURES, installFrom, installSeed, setup } from "./helpers.ts";

const code = (p: Platform, capabilityId: string, what: string, state = "", caller = "codex", hash = "live-code") => p.registry.codeStarted({ capabilityId, state, what, caller, hash });
/** The operations kept as stalled in the code with `hash` (codeKey). */
const stalledOps = (p: Platform, capabilityId: string, hash = "live-code") => [...(p as any).d.stalls.stalledOps(capabilityId, hash)];
const running = (p: Platform) => p.registry.db.prepare("SELECT capability_id, state, what, caller FROM running_code").all().map((r) => ({ ...r }));
const stalled = (p: Platform, id: string) => p.logLines(id, 100).filter((l) => / ERROR stalled: /.test(l));
/** A suspension's reason: its count, and which stalls (what was running, when). */
const suspendedFor = (what: string) => new RegExp(`it worked for more than 10 seconds without a pause 3 times within an hour \\((${what} at \\d\\d:\\d\\d(, )?){3}\\)`);
/** A tool's files, as a client hands them over. */
const entriesOf = (dir: string, rel = ""): { path: string; content: string }[] =>
  readdirSync(join(dir, rel)).flatMap((n) => {
    const path = rel ? `${rel}/${n}` : n;
    return statSync(join(dir, path)).isDirectory() ? entriesOf(dir, path) : [{ path, content: readFileSync(join(dir, path), "utf8") }];
  });
const min = (n: number) => new Date(Date.parse("2026-11-11T10:00:00.000Z") + n * 60_000).toISOString();

describe("stalls", () => {
  let t: ReturnType<typeof setup>;
  const restarted: Platform[] = [];
  /** A new platform on the same home: Hewn after a restart (`stalledAt`: the watchdog's, if it was one). */
  const restart = (stalledAt?: string) => {
    const p = nodePlatform(t.home);
    restarted.push(p);
    return { p, out: p.recoverStall(stalledAt) };
  };
  beforeEach(async () => {
    t = setup();
    await installFrom(t.platform, join(FIXTURES, "runaway"));
    await installSeed(t.platform);
  });
  afterEach(() => {
    for (const p of restarted.splice(0)) p.close();
    t.cleanup();
  });

  test("a call is written down while it runs, and only then", async () => {
    const call = t.platform.invoke(t.codex, { capabilityId: "runaway", operation: "slow", input: { ms: 200 } });
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(running(t.platform), [{ capability_id: "runaway", state: "", what: "slow@1", caller: "codex" }]);
    await call;
    assert.deepEqual(running(t.platform), []);
    await assert.rejects(t.platform.invoke(t.codex, { capabilityId: "runaway", operation: "tick", input: { tag: 1 } }), /invalid_input|inputSchema/);
    assert.deepEqual(running(t.platform), [], "a call refused before it runs isn't written down");
  });

  test("after a restart for a stall, each tool that was running is told so in its log and Activity, once; after another restart, nothing is", () => {
    code(t.platform, "runaway", "spin@1");
    code(t.platform, "runaway", "count@1", "", "schedule:sch-1");
    code(t.platform, "running-log", "list_runs@1", "", "claude-code → run-feeder");
    // Not a build's, not the tool's own data: only cleared.
    code(t.platform, "running-log", "list_runs@1", "backup:before-v2");
    const other = restart();
    assert.deepEqual(other.out, { tools: [], suspended: [], builds: [] }, "a restart that wasn't for a stall blames nothing");
    assert.deepEqual(running(other.p), [], "and clears what was written down");
    assert.deepEqual(stalled(other.p, "runaway"), []);

    code(other.p, "runaway", "spin@1");
    code(other.p, "runaway", "count@1", "", "schedule:sch-1");
    code(other.p, "running-log", "list_runs@1", "", "claude-code → run-feeder");
    const { p, out } = restart(min(0));
    assert.deepEqual(out, { tools: ["runaway", "running-log"], suspended: [], builds: [] });
    assert.equal(stalled(p, "runaway").length, 2);
    assert.match(stalled(p, "runaway").join("\n"), /^\S+ codex spin@1 ERROR stalled: Hewn's tools stopped responding while this ran and were restarted \d+ms$/m);
    assert.match(stalled(p, "running-log")[0], / claude-code → run-feeder list_runs@1 ERROR stalled: /);
    assert.deepEqual(p.registry.lifecycleEvents().filter((e) => e.action === "stalled").map((e) => [e.capabilityId, e.detail, e.actor]).sort(), [["runaway", "count@1", "hewn"], ["runaway", "spin@1", "hewn"], ["running-log", "list_runs@1", "hewn"]]);
    assert.equal(p.readiness("runaway").ready, true, "once isn't enough to suspend it");
    // The same stall, said again (a restart of the restart): nothing more.
    code(p, "runaway", "spin@1");
    assert.deepEqual(restart(min(0)).out.tools, []);
  });

  test("a stall in the no-loss check's read of the version a build replaces blames neither the build nor the live tool, and that read is never called there again", () => {
    code(t.platform, "runaway", "spin@1", "dryrun:b-1", NO_LOSS_BASE_VIA);
    const { p, out } = restart(min(0));
    assert.deepEqual(out, { tools: [], suspended: [], builds: [] }, "the build goes on");
    assert.equal((p as any).d.stalls.stalledRun("b-1"), undefined);
    assert.deepEqual(stalled(p, "runaway"), [], "nothing in the live tool's log");
    assert.equal(p.registry.getKv("stalls:runaway"), undefined, "no strike toward suspending it");
    assert.deepEqual(stalledOps(p, "runaway"), ["spin@1"]);
  });

  test("a stall in the candidate's own read in the no-loss check is the build's, as any of its code's", () => {
    code(t.platform, "runaway", "spin@1", "dryrun:b-1", NO_LOSS_VIA);
    const { p, out } = restart(min(0));
    assert.deepEqual(out, { tools: [], suspended: [], builds: ["b-1"] });
    assert.equal((p as any).d.stalls.stalledRun("b-1"), "spin@1 worked for more than 10 seconds without a pause, in the no-loss check");
    assert.equal(p.registry.getKv("stalls:runaway"), undefined, "no strike toward suspending it");
    assert.deepEqual(stalledOps(p, "runaway"), [], "the live version's read isn't marked for it");
  });

  test("a stall in an agent's build's own read in the no-loss check doesn't name the read: the owner's build log does", async () => {
    t.platform.registry.insertBuild({ id: "b-2", capabilityId: "runaway", kind: "modify", request: { request: "x" } as any, requestedBy: t.claude.id, baseVersion: 1, builder: "script" });
    code(t.platform, "runaway", "spin@1", "dryrun:b-2", NO_LOSS_VIA);
    const { p } = restart(min(0));
    assert.equal((p as any).d.stalls.stalledRun("b-2"), "a read of it worked for more than 10 seconds without a pause, in the no-loss check");
    await new Promise((r) => setTimeout(r, 50));
    assert.match((await p.workbench.transcript("b-2")) ?? "", /spin@1 worked for more than 10 seconds without a pause, in the no-loss check/);
  });

  test("a live call that stalls is remembered past the stall window, for the no-loss check to leave out", () => {
    code(t.platform, "runaway", "spin@1");
    const { p } = restart(min(0));
    assert.deepEqual(stalledOps(p, "runaway"), ["spin@1"]);
  });

  test("what stalled is kept with its code: other code is called again; the live version's is kept, and candidates' newest 20", () => {
    code(t.platform, "runaway", "spin@1");
    const { p } = restart(min(0));
    assert.deepEqual(stalledOps(p, "runaway"), ["spin@1"]);
    assert.deepEqual(stalledOps(p, "runaway", "changed-code"), [], "a change to the code (which may have fixed it) is called again");
    // A widgets build's fuzz stalls in an operation from before, in its candidate's code: kept for that code.
    code(p, "runaway", "count@1", "sample:b-1", `${FUZZ_OLD_VIA}, the empty input`, "candidate-code");
    const second = restart(min(1)).p;
    assert.deepEqual(stalledOps(second, "runaway", "candidate-code"), ["count@1"]);
    assert.deepEqual(stalledOps(second, "runaway"), ["spin@1"]);
    // 25 candidates' entries (a widgets build's attempts, each stalling the fuzz): the newest 20 of them are kept, and
    // the live version's is never pushed out, so the next build's no-loss check still leaves its read out.
    for (let i = 0; i < 25; i++) (second as any).d.stalls.noteStalledOp("runaway", "count@1", `code-${i}`, false);
    assert.equal((second.registry.getKv("stalled-ops:runaway") as unknown[]).length, 21);
    assert.deepEqual(stalledOps(second, "runaway", "code-24"), ["count@1"]);
    assert.deepEqual(stalledOps(second, "runaway", "code-4"), [], "the oldest candidates' expired");
    assert.deepEqual(stalledOps(second, "runaway"), ["spin@1"], "the live version's stays");
    // A new live version's entry replaces the old live version's.
    (second as any).d.stalls.noteStalledOp("runaway", "tick@1", "next-live", true);
    assert.deepEqual(stalledOps(second, "runaway"), []);
    assert.deepEqual(stalledOps(second, "runaway", "next-live"), ["tick@1"]);
    assert.equal((second.registry.getKv("stalled-ops:runaway") as unknown[]).length, 21);
  });

  test("an entry from before 0.4.14 (the operation alone, no code) is let go", () => {
    t.platform.registry.setKv("stalled-ops:runaway", ["spin@1"]);
    assert.deepEqual(stalledOps(t.platform, "runaway"), []);
  });

  test("when the host can tell which code held the tools, only that tool is told and struck; the rest was waiting", () => {
    code(t.platform, "runaway", "spin@1");
    code(t.platform, "running-log", "list_runs@1", "", "claude-code → run-feeder");
    code(t.platform, "runaway", "tick@1", "test:b-1");
    const out = t.platform.recoverStall(min(0), (r) => ({ caused: r.capabilityId === "runaway" && r.state === "", doing: r.capabilityId === "runaway" ? "running" : "waiting on a fetch" }));
    assert.deepEqual(out, { tools: ["runaway"], suspended: [], builds: [] });
    assert.equal(stalled(t.platform, "runaway").length, 1);
    assert.deepEqual(stalled(t.platform, "running-log"), [], "the one waiting isn't told it was its doing");
    // Activity names every tool there, and what it was doing.
    assert.deepEqual(t.platform.registry.lifecycleEvents().filter((e) => e.action === "stalled" || e.action === "held-up").map((e) => [e.capabilityId, e.action, e.detail]).sort(), [["runaway", "stalled", "spin@1"], ["running-log", "held-up", "list_runs@1 — waiting on a fetch"]]);
    assert.deepEqual(running(t.platform), [], "what was written down goes, all of it");
  });

  test("a tool's stalls recorded before 0.4.12 (times only) still count, and its suspension lists them", () => {
    t.platform.registry.setKv("stalls:runaway", { at: [min(0), min(10)] });
    code(t.platform, "runaway", "spin@1");
    assert.deepEqual(t.platform.recoverStall(min(20)).suspended, ["runaway"]);
    assert.match(t.platform.suspension("runaway")!.reason, /3 times within an hour \(\d\d:\d\d, \d\d:\d\d, spin@1 at \d\d:\d\d\)$/);
  });

  test("3 stalls within an hour suspend a tool; spread wider, they don't", () => {
    let p = t.platform;
    const stall = (at: number) => {
      code(p, "runaway", "spin@1");
      const r = restart(min(at));
      p = r.p;
      return r.out;
    };
    assert.deepEqual(stall(0).suspended, []);
    assert.deepEqual(stall(40).suspended, []);
    assert.deepEqual(stall(70).suspended, [], "the first was more than an hour before the third");
    assert.equal(p.suspension("runaway"), undefined);
    assert.deepEqual(stall(80).suspended, ["runaway"]);
    assert.equal(p.suspension("runaway")?.at, min(80));
    assert.match(p.suspension("runaway")!.reason, suspendedFor("spin@1"), "it says which stalls");
    assert.deepEqual(stall(81).suspended, [], "suspended once");
    assert.equal(p.suspension("running-log"), undefined, "only the tool that was running");
  });

  test("a suspended tool's calls, widgets and schedules are refused, saying why, until the owner resumes it", async () => {
    let p = t.platform;
    const s = p.createSchedule(USER, { capabilityId: "runaway", operation: "tick", input: { tag: "scheduled" }, cadence: "hourly" });
    for (const at of [0, 1, 2]) {
      code(p, "runaway", "spin@1");
      p = restart(min(at)).p;
    }
    const st = p.readiness("runaway");
    assert.equal(st.ready, false);
    assert.equal(st.suspended?.at, min(2));
    assert.match(st.suspended!.reason, suspendedFor("spin@1"));
    assert.match(st.userAction!, /^Hewn suspended it: it worked for more than 10 seconds without a pause 3 times within an hour \(.+\)\. It runs again once the owner resumes it .*hewn resume runaway/);
    assert.equal(p.list(t.codex).find((c) => c.id === "runaway")?.ready, false);
    await assert.rejects(p.invoke(t.codex, { capabilityId: "runaway", operation: "tick", input: { tag: "x" } }), (e: any) => e.code === "not_ready" && /^runaway is suspended: it worked for more than 10 seconds without a pause 3 times within an hour \(.+\)\. It runs again once the owner resumes it$/.test(e.message) && !!e.details.suspended);
    await assert.rejects(p.widget(USER, "runaway", "rows"), /runaway is suspended/);
    p.schedules.update(s.id, { nextRunAt: Date.now() - 1000 });
    await p.runDueSchedules();
    const refused = p.listSchedules(USER, "runaway")[0];
    assert.match(refused.lastOutcome!, /^not_ready: runaway is suspended: /);
    assert.equal(refused.failures, 0, "not the schedule's failure: it doesn't pause");
    assert.equal(refused.status, "active");
    assert.ok(refused.nextRunAt! > Date.now(), "it stays on its timetable");
    assert.equal((await p.invoke(t.codex, { capabilityId: "running-log", operation: "list_runs" })).result !== undefined, true, "other tools run on");

    assert.throws(() => p.resume(t.claude, "runaway"), /owner/);
    p.resume(USER, "runaway");
    assert.throws(() => p.resume(USER, "runaway"), /isn't suspended/);
    assert.equal(p.readiness("runaway").ready, true);
    await p.invoke(t.codex, { capabilityId: "runaway", operation: "tick", input: { tag: "after" } });
    assert.deepEqual(p.registry.lifecycleEvents().filter((e) => ["suspend", "resume"].includes(e.action)).map((e) => [e.action, e.actor]), [["resume", "user"], ["suspend", "hewn"]]);
    // Its count starts over.
    for (const at of [3, 4]) {
      code(p, "runaway", "spin@1");
      p = restart(min(at)).p;
    }
    assert.equal(p.suspension("runaway"), undefined);
  });

  test("a suspended connection says so under Connections", async () => {
    await installFrom(t.platform, join(FIXTURES, "site-connection"));
    t.platform.setConfig(USER, "site-connection", "SITE_URL", "https://example.com");
    t.platform.setSecret(USER, "site-connection", "API_KEY", "k");
    t.platform.approveGrants(USER, "site-connection");
    let p = t.platform;
    for (const at of [0, 1, 2]) {
      code(p, "site-connection", "site@1");
      p = restart(min(at)).p;
    }
    const health = await p.connectionHealth(USER, "site-connection");
    assert.equal(health.status, "needs_setup");
    assert.match(health.detail!, new RegExp(`^suspended: ${suspendedFor("site@1").source}$`));
  });

  test("a build whose own code was running fails for that reason and isn't retried; the live tool isn't blamed", async () => {
    let release!: () => void;
    t.queue(() => new Promise<void>((r) => (release = r)));
    const opened = await t.platform.modify(t.claude, { capabilityId: "runaway", request: "change" });
    while (!release) await new Promise((r) => setTimeout(r, 10));
    code(t.platform, "runaway", "tick@1", `test:${opened.buildId}`, "on test 'tick'");
    const { p, out } = restart(min(0));
    assert.deepEqual(out, { tools: [], suspended: [], builds: [opened.buildId] });
    assert.deepEqual(await p.recoverInterruptedBuilds(), [], "not retried");
    const b = p.getBuild(t.claude, opened.buildId);
    assert.equal(b.status, "failed");
    assert.ok(b.log.includes("FAILED: tick@1 worked for more than 10 seconds without a pause, on test 'tick', so Hewn's tools were restarted; not retried"), b.log.join("\n"));
    assert.deepEqual([b.failure?.title, b.failure?.detail], ["It worked too long without a pause", "tick@1 worked for more than 10 seconds without a pause, on test 'tick', so Hewn's tools were restarted. Split the work across calls. It wasn't tried again: it would do the same."]);
    assert.deepEqual(stalled(p, "runaway"), []);
    release();
    await t.platform.settle(opened.buildId);
  });

  test("each validation step's stall names what it ran on: a sample call, the visual check, the widget sheet, loading the code", async () => {
    const at = ["on sample call 2", "in the visual check", "in the widget sheet"];
    for (const [i, via] of at.entries()) {
      let release!: () => void;
      t.queue(() => new Promise<void>((r) => (release = r)));
      const opened = await t.platform.modify(t.claude, { capabilityId: "runaway", request: `change ${i}` });
      while (!release) await new Promise((r) => setTimeout(r, 10));
      code(t.platform, "runaway", "tick@1", `${["sample", "visual", "sample"][i]}:${opened.buildId}`, via);
      t.platform.recoverStall(min(i));
      const b = t.platform.getBuild(t.claude, opened.buildId);
      assert.equal(b.log.at(-1), `FAILED: tick@1 worked for more than 10 seconds without a pause, ${via}, so Hewn's tools were restarted; not retried`);
      release();
      await t.platform.settle(opened.buildId);
    }
    let release!: () => void;
    t.queue(() => new Promise<void>((r) => (release = r)));
    const opened = await t.platform.modify(t.claude, { capabilityId: "runaway", request: "load" });
    while (!release) await new Promise((r) => setTimeout(r, 10));
    code(t.platform, "runaway", "load", `test:${opened.buildId}`, "validation");
    t.platform.recoverStall(min(5));
    const b = t.platform.getBuild(t.claude, opened.buildId);
    assert.equal(b.failure?.title, "It worked too long without a pause");
    assert.match(b.failure!.detail, /^Its code worked for more than 10 seconds without a pause while loading, so Hewn's tools were restarted\. Split the work across calls\. It wasn't tried again/);
    release();
    await t.platform.settle(opened.buildId);
  });

  test("a check whose code stalls says so by the rule and stops there: Hewn's tools restart once at most", async () => {
    const files = entriesOf(join(FIXTURES, "runaway")).map((f) => (f.path === "capability.json" ? { ...f, content: f.content.replace('"id": "runaway"', '"id": "runaway-two"') } : f.path === "tests/cases.json" ? { ...f, content: JSON.stringify([{ name: "slow", operation: "slow", input: { ms: 400 } }, { name: "tick", operation: "tick", input: { tag: "after" } }]) } : f));
    const checking = t.platform.checkFiles(t.claude, { files });
    // The watchdog's word while the first case runs (on workerd the call then fails with the tools' restart).
    let row: { state: string; what: string; caller: string } | undefined;
    while (!(row = running(t.platform).find((r: any) => r.what === "slow@1") as any)) await new Promise((r) => setTimeout(r, 10));
    assert.match(row.state, /^test:chk-.+-check$/);
    t.platform.recoverStall(new Date().toISOString());
    const r = await checking;
    assert.equal(r.passed, false);
    assert.deepEqual(r.failures, ["slow@1 worked for more than 10 seconds without a pause, on test 'slow', so Hewn's tools were restarted; the rest wasn't run"]);
    assert.ok(!running(t.platform).length);
    assert.doesNotMatch(r.text, /sample data|test cases? passed/, "nothing after the stall ran");
  });
});
