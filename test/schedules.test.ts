// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { rmSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { PlatformError } from "@hewntools/core/errors.ts";
import { TOOL_DELETED, TOOL_DELETED_REASONS } from "@hewntools/core/schedules.ts";
import { MemorySecretStore } from "@hewntools/core/platform.ts";
import { nodePlatform } from "@hewntools/test-host/index.ts";
import { installFrom, installSeed, serve, setup } from "./helpers.ts";

const HOUR = 3600_000;
const code = (c: string) => (e: unknown) => e instanceof PlatformError && e.code === c;

describe("schedules", () => {
  let t: ReturnType<typeof setup>;
  beforeEach(async () => {
    t = setup();
    await installSeed(t.platform);
  });
  afterEach(() => t.cleanup());

  const runs = async () => ((await t.platform.invoke(USER, { capabilityId: "running-log", operation: "list_runs" })).result as any).runs;

  test("the owner's schedule runs when due, as schedule:<id>, and shows in the call log", async () => {
    const s = t.platform.createSchedule(USER, { capabilityId: "running-log", operation: "record_run", input: { distanceKm: 1, durationSeconds: 300 }, cadence: "hourly" });
    assert.equal(s.status, "active");
    assert.ok(s.nextRunAt! > Date.now() && s.nextRunAt! <= Date.now() + HOUR);
    assert.deepEqual(await t.platform.runDueSchedules(Date.now()), [], "not due yet");
    assert.deepEqual(await t.platform.runDueSchedules(s.nextRunAt!), [{ id: s.id, ok: true, what: `${s.capabilityId}/${s.operation}` }]);
    assert.equal((await runs()).length, 1);
    const after = t.platform.listSchedules(USER)[0];
    assert.equal(after.lastOutcome, "ok");
    assert.ok(after.nextRunAt! > s.nextRunAt!, "next run moved on");
    assert.match(t.platform.logLines("running-log", 10).join("\n"), new RegExp(`schedule:${s.id} record_run@1 ok`));
  });

  test("HEWN_SCHEDULES=off: nothing is due and nothing runs, not even Run now (a copy of someone's Hewn)", async () => {
    t.cleanup();
    t = setup({ schedulesOff: true });
    await installSeed(t.platform);
    const again = t.platform.createSchedule(USER, { capabilityId: "running-log", operation: "record_run", input: { distanceKm: 1, durationSeconds: 300 }, cadence: "hourly" });
    assert.equal(again.status, "active");
    assert.equal(t.platform.nextScheduleAt(), null, "no alarm to arm");
    assert.deepEqual(await t.platform.runDueSchedules(again.nextRunAt! + 48 * HOUR), []);
    await assert.rejects(t.platform.runScheduleNow(USER, again.id), (e: PlatformError) => e.code === "invalid_request" && /HEWN_SCHEDULES=off/.test(e.message));
    assert.equal((await runs()).length, 0);
    assert.equal(t.platform.schedules.get(again.id)!.lastRunAt, null, "never ran");
  });

  test("agents can only propose; a proposal never runs until the owner enables it", async () => {
    const p = t.platform.proposeSchedule(t.codex, { capabilityId: "running-log", operation: "get_summary", cadence: "daily 07:00", note: "morning summary" });
    assert.equal(p.status, "proposed");
    assert.equal(p.nextRunAt, null);
    assert.deepEqual(await t.platform.runDueSchedules(Date.now() + 48 * HOUR), []);
    assert.throws(() => t.platform.updateSchedule(t.claude, p.id, { status: "active" }), code("forbidden"));
    assert.throws(() => t.platform.createSchedule(t.claude, { capabilityId: "running-log", operation: "get_summary", cadence: "hourly" }), code("forbidden"));
    const on = t.platform.updateSchedule(USER, p.id, { status: "active" });
    assert.ok(on.nextRunAt);
    assert.ok(t.platform.registry.lifecycleEvents().some((e) => e.action === "schedule" && /enabled/.test(e.detail)));
  });

  test("repeated failures pause the schedule, with the reason", async () => {
    const s = t.platform.createSchedule(USER, { capabilityId: "running-log", operation: "record_run", input: { distanceKm: 1, durationSeconds: 300, date: "2026-10-01" }, cadence: "hourly" });
    // Break it: an input the operation refuses, so every run fails.
    t.platform.schedules.update(s.id, { input: {} });
    for (let i = 0; i < 3; i++) await t.platform.runDueSchedules(Date.now() + (i + 1) * 2 * HOUR);
    const after = t.platform.schedules.get(s.id)!;
    assert.equal(after.status, "paused");
    assert.equal(after.failures, 3);
    assert.match(after.pausedReason!, /3 failures/);
    assert.equal(t.platform.nextScheduleAt(), null);
  });

  test("a tool whose hosts wait for the owner's approval: its due runs are skipped, nothing shows as failed and nothing counts toward pausing; once the owner says no, they count again (follow-up to #531)", async () => {
    await installFrom(t.platform, resolve(import.meta.dirname, "../seeds/aurora-watch"));
    assert.ok(t.platform.readiness("aurora-watch").pendingGrants.length, "just installed, its hosts wait for approval");
    const s = t.platform.createSchedule(USER, { capabilityId: "aurora-watch", operation: "fetch_tonight", cadence: "hourly" });
    for (let i = 0; i < 4; i++) assert.deepEqual(await t.platform.runDueSchedules(Date.now() + (i + 1) * 2 * HOUR), [], "skipped: not a run");
    let after = t.platform.schedules.get(s.id)!;
    assert.equal(after.status, "active", "never paused");
    assert.equal(after.failures, 0, "nothing counts toward pausing");
    assert.equal(after.lastRunAt, null, "no last run, so Info shows nothing failed");
    assert.equal(after.lastOutcome, null);
    assert.ok(after.nextRunAt! > Date.now() + 8 * HOUR - HOUR, "its next time moves on, as a run's would");
    assert.equal(t.platform.scheduleWaitsForApproval("aurora-watch"), true, "Info › Schedules says it waits for the owner's approval");
    // The owner says no to its hosts: that's not waiting any more, and the runs count as before.
    for (const g of t.platform.readiness("aurora-watch").pendingGrants) t.platform.declineGrant(USER, "aurora-watch", g);
    for (let i = 0; i < 3; i++) await t.platform.runDueSchedules(after.nextRunAt! + i * 2 * HOUR);
    after = t.platform.schedules.get(s.id)!;
    assert.match(after.lastOutcome!, /^not_ready: aurora-watch is not ready/);
    assert.equal(after.status, "paused");
    assert.equal(after.failures, 3);
    assert.equal(t.platform.scheduleWaitsForApproval("aurora-watch"), false, "a no isn't waiting");
  });

  test("a schedule whose tool waits for approval, with an earlier failed run: Try again is refused and adds no failure, until it's allowed (follow-up to #571)", async () => {
    await installFrom(t.platform, resolve(import.meta.dirname, "../seeds/aurora-watch"));
    const s = t.platform.createSchedule(USER, { capabilityId: "aurora-watch", operation: "fetch_tonight", cadence: "daily 18:00" });
    // A run that failed before the tool came to wait (an update that asks for more, say).
    const before = { lastRunAt: new Date(Date.now() - 2 * HOUR).toISOString(), lastOutcome: "operation_failed: fetch_tonight@1 failed: NOAA is unreachable", failures: 1 };
    t.platform.schedules.update(s.id, before);
    assert.equal(t.platform.scheduleWaitsForApproval("aurora-watch"), true);
    await assert.rejects(t.platform.runScheduleNow(USER, s.id), (e: PlatformError) => e.code === "invalid_request" && /aurora-watch waits for your approval/.test(e.message));
    const after = t.platform.schedules.get(s.id)!;
    assert.deepEqual({ lastRunAt: after.lastRunAt, lastOutcome: after.lastOutcome, failures: after.failures }, before, "its last run stays as it was: no new failure");
    assert.equal(after.status, "active");
    // Allowed: it no longer waits, so Try again runs it again (not run here: its hosts are on the internet).
    t.platform.approveGrants(USER, "aurora-watch");
    assert.equal(t.platform.scheduleWaitsForApproval("aurora-watch"), false);
  });

  test("a tool missing something besides approval (here, its key) still fails its runs: only waiting for approval is skipped (follow-up to #531)", async () => {
    await installFrom(t.platform, resolve(import.meta.dirname, "../seeds/github"));
    const r = t.platform.readiness("github");
    assert.ok(r.pendingGrants.length && r.missingSecrets.length, "its host waits for approval and its token is missing");
    const s = t.platform.createSchedule(USER, { capabilityId: "github", operation: "get_account", cadence: "hourly" });
    for (let i = 0; i < 3; i++) await t.platform.runDueSchedules(Date.now() + (i + 1) * 2 * HOUR);
    const after = t.platform.schedules.get(s.id)!;
    assert.match(after.lastOutcome!, /^not_ready: github is not ready/);
    assert.equal(after.failures, 3);
    assert.equal(after.status, "paused");
    assert.equal(t.platform.scheduleWaitsForApproval("github"), false, "its runs fail: it isn't only waiting");
  });

  test("Try again: the owner runs a schedule now, as itself; a success clears its failures, a failure doesn't count toward pausing", async () => {
    const s = t.platform.createSchedule(USER, { capabilityId: "running-log", operation: "record_run", input: { distanceKm: 2, durationSeconds: 600 }, cadence: "hourly" });
    t.platform.schedules.update(s.id, { failures: 2, lastOutcome: "operation_failed: boom", lastRunAt: new Date(0).toISOString() });
    await assert.rejects(t.platform.runScheduleNow(t.claude, s.id), code("forbidden"));
    const r = await t.platform.runScheduleNow(USER, s.id);
    assert.deepEqual(r, { ok: true, outcome: "ok" });
    assert.equal((await runs()).length, 1);
    let after = t.platform.schedules.get(s.id)!;
    assert.equal(after.failures, 0);
    assert.equal(after.lastOutcome, "ok");
    assert.equal(after.nextRunAt, s.nextRunAt, "its next time stays");
    assert.match(t.platform.logLines("running-log", 10).join("\n"), new RegExp(`schedule:${s.id} record_run@1 ok`));
    const p = t.platform.proposeSchedule(t.codex, { capabilityId: "running-log", operation: "get_summary", cadence: "daily 07:00", note: "x" });
    await assert.rejects(t.platform.runScheduleNow(USER, p.id), /enable the schedule/);
    await assert.rejects(t.platform.runScheduleNow(USER, "nope"), code("not_found"));
    t.platform.schedules.update(s.id, { failures: 2, input: {} });
    const bad = await t.platform.runScheduleNow(USER, s.id);
    assert.equal(bad.ok, false);
    after = t.platform.schedules.get(s.id)!;
    assert.equal(after.failures, 2, "a run by hand doesn't count toward pausing");
    assert.equal(after.status, "active");
    assert.equal(after.lastOutcome, bad.outcome);
  });

  test("Try again on a schedule paused after failures: it stays paused, and a success clears why", async () => {
    const s = t.platform.createSchedule(USER, { capabilityId: "running-log", operation: "record_run", input: { distanceKm: 2, durationSeconds: 600 }, cadence: "hourly" });
    t.platform.schedules.update(s.id, { input: {} });
    for (let i = 0; i < 3; i++) await t.platform.runDueSchedules(Date.now() + (i + 1) * 2 * HOUR);
    assert.equal((await t.platform.runScheduleNow(USER, s.id)).ok, false);
    let after = t.platform.schedules.get(s.id)!;
    assert.equal(after.status, "paused");
    assert.equal(after.failures, 3, "still paused after 3 failures");
    assert.match(after.pausedReason!, /3 failures/);
    t.platform.schedules.update(s.id, { input: { distanceKm: 2, durationSeconds: 600 } });
    assert.equal((await t.platform.runScheduleNow(USER, s.id)).ok, true);
    after = t.platform.schedules.get(s.id)!;
    assert.equal(after.status, "paused", "the owner resumes it");
    assert.equal(after.pausedReason, null, "a plain paused schedule");
    assert.equal(after.failures, 0);
    assert.equal(after.nextRunAt, null);
  });

  test("only read and write operations; bad cadences and inputs are refused", async () => {
    assert.throws(() => t.platform.createSchedule(USER, { capabilityId: "running-log", operation: "record_run", input: {}, cadence: "hourly" }), code("invalid_input"));
    assert.throws(() => t.platform.createSchedule(USER, { capabilityId: "running-log", operation: "get_summary", cadence: "* * * * *" }), /at most every 5 minutes/);
    assert.throws(() => t.platform.createSchedule(USER, { capabilityId: "running-log", operation: "get_summary", cadence: "sometimes" }), /cadence must be/);
    assert.throws(() => t.platform.createSchedule(USER, { capabilityId: "running-log", operation: "nope", cadence: "hourly" }), code("not_found"));
  });
});

describe("a deleted tool's schedules", () => {
  let t: ReturnType<typeof setup>;
  beforeEach(async () => {
    t = setup();
    await installSeed(t.platform);
  });
  afterEach(() => t.cleanup());
  const ok = { distanceKm: 1, durationSeconds: 300 };

  test("deleting a tool pauses its running schedules, not as failing; restoring it resumes those only", async () => {
    const running = t.platform.createSchedule(USER, { capabilityId: "running-log", operation: "record_run", input: ok, cadence: "hourly" });
    const yours = t.platform.updateSchedule(USER, t.platform.createSchedule(USER, { capabilityId: "running-log", operation: "get_summary", cadence: "daily 07:00" }).id, { status: "paused" });
    const proposed = t.platform.proposeSchedule(t.codex, { capabilityId: "running-log", operation: "get_summary", cadence: "daily 08:00", note: "x" });
    t.platform.archive(USER, "running-log");
    const paused = t.platform.schedules.get(running.id)!;
    assert.deepEqual([paused.status, paused.pausedReason, paused.nextRunAt, paused.failures], ["paused", TOOL_DELETED, null, 0]);
    assert.equal(t.platform.nextScheduleAt(), null, "nothing to wake for");
    assert.deepEqual(t.platform.listSchedules(USER), [], "none listed (Settings, MCP, the Inbox)");
    assert.deepEqual(await t.platform.runDueSchedules(Date.now() + 48 * HOUR), []);
    assert.equal(t.platform.schedules.get(running.id)!.failures, 0, "never run, never failing");
    t.platform.restore(USER, "running-log");
    const back = t.platform.schedules.get(running.id)!;
    assert.deepEqual([back.status, back.pausedReason], ["active", null]);
    assert.ok(back.nextRunAt! > Date.now());
    assert.deepEqual([t.platform.schedules.get(yours.id)!.status, t.platform.schedules.get(yours.id)!.pausedReason], ["paused", null], "yours stays paused");
    assert.equal(t.platform.schedules.get(proposed.id)!.status, "proposed");
    assert.equal(t.platform.listSchedules(USER).length, 3);
  });

  test("one paused in the words before tools were called apps (#649) resumes on a restore too", () => {
    const s = t.platform.createSchedule(USER, { capabilityId: "running-log", operation: "record_run", input: ok, cadence: "hourly" });
    t.platform.archive(USER, "running-log");
    const before = "its tool was deleted; restoring the tool resumes it";
    assert.ok(TOOL_DELETED_REASONS.includes(before));
    t.platform.schedules.update(s.id, { pausedReason: before });
    t.platform.restore(USER, "running-log");
    const back = t.platform.schedules.get(s.id)!;
    assert.deepEqual([back.status, back.pausedReason], ["active", null]);
    assert.ok(back.nextRunAt);
  });

  test("with schedules off (a copy, a drill), a restore resumes none, and the start leaves failing ones as they are", async () => {
    const u = setup({ schedulesOff: true });
    try {
      await installSeed(u.platform);
      const s = u.platform.createSchedule(USER, { capabilityId: "running-log", operation: "record_run", input: ok, cadence: "hourly" });
      u.platform.archive(USER, "running-log");
      u.platform.restore(USER, "running-log");
      assert.deepEqual([u.platform.schedules.get(s.id)!.status, u.platform.schedules.get(s.id)!.pausedReason], ["paused", TOOL_DELETED], "it stays paused");
    } finally {
      u.cleanup();
    }
  });

  test("deleting a tool stops its builds in flight, saying why", () => {
    t.platform.registry.insertBuild({ id: "b-inflight", capabilityId: "running-log", kind: "modify", request: { request: "a change" }, requestedBy: "user", baseVersion: 1, builder: "script" });
    t.platform.archive(USER, "running-log");
    const b = t.platform.registry.getBuild("b-inflight")!;
    assert.equal(b.status, "cancelled");
    assert.equal(b.log.at(-1), "CANCELLED: the app was deleted");
  });

  test("the scheduler never runs a deleted tool's schedule (it pauses it) and deletes one whose tool is gone", async () => {
    const s = t.platform.createSchedule(USER, { capabilityId: "running-log", operation: "record_run", input: ok, cadence: "hourly" });
    // Archived without its schedules being paused (as an earlier Hewn did).
    t.platform.registry.setOwnerPrefs("running-log", { archivedAt: new Date().toISOString() });
    t.platform.schedules.insert({ id: "sch-orphan1", capabilityId: "gone", operation: "fetch", operationVersion: 1, input: {}, cadence: "hourly", timezone: "UTC", status: "active", createdBy: "user", createdAt: new Date().toISOString(), nextRunAt: Date.now() - 1000, note: null });
    assert.deepEqual(await t.platform.runDueSchedules(Date.now() + 2 * HOUR), []);
    const after = t.platform.schedules.get(s.id)!;
    assert.deepEqual([after.status, after.pausedReason, after.failures, after.lastRunAt], ["paused", TOOL_DELETED, 0, null]);
    assert.equal(t.platform.schedules.get("sch-orphan1"), undefined);
    assert.equal((await t.platform.invoke(USER, { capabilityId: "running-log", operation: "list_runs" }).catch(() => null)), null, "it stays deleted");
  });

  test("at start, schedules an earlier Hewn left are set right: a deleted tool's running or failing ones paused as deleted, orphans deleted", async () => {
    const u = setup();
    let again: ReturnType<typeof nodePlatform> | undefined;
    try {
      await installSeed(u.platform);
      const running = u.platform.createSchedule(USER, { capabilityId: "running-log", operation: "record_run", input: ok, cadence: "hourly" });
      const failed = u.platform.createSchedule(USER, { capabilityId: "running-log", operation: "get_summary", cadence: "daily 05:30" });
      const failedNow = u.platform.createSchedule(USER, { capabilityId: "running-log", operation: "get_summary", cadence: "daily 05:45" });
      const yours = u.platform.updateSchedule(USER, u.platform.createSchedule(USER, { capabilityId: "running-log", operation: "get_summary", cadence: "daily 06:00" }).id, { status: "paused" });
      u.platform.registry.setOwnerPrefs("running-log", { archivedAt: new Date().toISOString() });
      // A reason kept from before 0.5.1 says "no capability"; the refusal now says "no app": both are a deleted tool's.
      u.platform.schedules.update(failed.id, { status: "paused", nextRunAt: null, failures: 3, pausedReason: "paused after 3 failures in a row; last: not_found: no capability 'running-log'" });
      u.platform.schedules.update(failedNow.id, { status: "paused", nextRunAt: null, failures: 3, pausedReason: "paused after 3 failures in a row; last: not_found: no app 'running-log'" });
      u.platform.schedules.insert({ id: "sch-orphan2", capabilityId: "power-price", operation: "fetch_prices", operationVersion: 1, input: {}, cadence: "daily 05:30", timezone: "UTC", status: "paused", createdBy: "user", createdAt: new Date().toISOString(), nextRunAt: null, note: null });
      u.platform.close();
      // Hewn starts again on the same data.
      again = nodePlatform(u.home, { secrets: new MemorySecretStore(), builders: {} });
      for (const id of [running.id, failed.id, failedNow.id]) assert.deepEqual([again.schedules.get(id)!.status, again.schedules.get(id)!.pausedReason], ["paused", TOOL_DELETED], id);
      assert.equal(again.schedules.get(yours.id)!.pausedReason, null, "one you paused stays yours");
      assert.equal(again.schedules.get("sch-orphan2"), undefined);
      again.restore(USER, "running-log");
      for (const id of [running.id, failed.id, failedNow.id]) assert.equal(again.schedules.get(id)!.status, "active", id);
      assert.equal(again.schedules.get(yours.id)!.status, "paused");
    } finally {
      again?.close();
      rmSync(u.home.root, { recursive: true, force: true });
    }
  });

  test("the Inbox shows no notice of a deleted tool's, and shows it again once the tool is restored", async () => {
    const s = t.platform.createSchedule(USER, { capabilityId: "running-log", operation: "record_run", input: ok, cadence: "hourly" });
    t.platform.schedules.update(s.id, { input: {} });
    for (let i = 0; i < 3; i++) await t.platform.runDueSchedules(Date.now() + (i + 1) * 2 * HOUR);
    const server = await serve(t.platform, t.home);
    try {
      const port = (server.address() as AddressInfo).port;
      const get = (path: string, cookie = "") =>
        new Promise<{ headers: Record<string, any>; body: string }>((res, rej) => {
          const r = request({ host: "127.0.0.1", port, path, headers: { host: `hewn.localhost:${port}`, "x-hewn-ui": "1", ...(cookie ? { cookie } : {}) } }, (m) => {
            let body = "";
            m.on("data", (d) => (body += d));
            m.on("end", () => res({ headers: m.headers, body }));
          });
          r.on("error", rej);
          r.end();
        });
      const cookie = String((await get(`/auth?ticket=${t.platform.createWebTicket(USER)}`)).headers["set-cookie"]).split(";")[0];
      // Its failed change; an agent locked out over a key found in its work; and a new tool's failed build (no tool yet).
      t.platform.registry.insertCapability({ id: "new-thing", name: "New Thing", purpose: "x", createdBy: "user" });
      for (const [id, capabilityId, kind] of [["b-failed", "running-log", "modify"], ["b-new", "new-thing", "create"]] as const) {
        t.platform.registry.insertBuild({ id, capabilityId, kind, request: { request: "x", name: "New Thing" }, requestedBy: "user", baseVersion: kind === "modify" ? 1 : null, builder: "script" });
        t.platform.registry.updateBuild(id, { status: "failed", log: ["FAILED: 1 of 3 tests didn't pass"] });
      }
      t.platform.registry.setKv("keylocks", { [t.claude.id]: { buildId: "b-failed", capabilityId: "running-log", at: new Date().toISOString(), keys: [] } });
      const needs = async () => JSON.parse((await get("/api/inbox", cookie)).body).needs as { kind: string; capabilityId?: string }[];
      const kinds = async (id: string) => (await needs()).filter((n) => n.capabilityId === id).map((n) => n.kind).sort();
      assert.deepEqual(await kinds("running-log"), ["build", "key-lock", "schedule"], "you're told");
      t.platform.archive(USER, "running-log");
      assert.deepEqual(await kinds("running-log"), ["key-lock"], "deleted: nothing about the tool, but the agent is still locked out");
      assert.deepEqual(await kinds("new-thing"), ["build"], "a new tool's failed build isn't a deleted tool's");
      assert.deepEqual(JSON.parse((await get("/api/schedules", cookie)).body), [], "nor in Settings › Schedules");
      t.platform.restore(USER, "running-log");
      assert.deepEqual(await kinds("running-log"), ["build", "key-lock", "schedule"], "back with the tool (they failed before it was deleted)");
    } finally {
      server.close();
    }
  });
});
