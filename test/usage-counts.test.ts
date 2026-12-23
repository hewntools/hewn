// SPDX-License-Identifier: AGPL-3.0-or-later
// The usage counts' numbers (docs/what-hewn-sends.md), as the platform takes them: what counts as use, the install's
// age in whole weeks from its first run, and an install ID made once.
import assert from "node:assert/strict";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { type Agent, USER } from "@hewntools/core/auth.ts";
import { PlatformError } from "@hewntools/core/errors.ts";
import { USAGE_FIRST_RUN, USAGE_ID } from "@hewntools/core/platform/housekeeping.ts";
import { STORE_CREATED } from "@hewntools/core/registry.ts";
import { installFrom, installSeed, setup } from "./helpers.ts";

const FIXTURES = join(import.meta.dirname, "fixtures");
const WEEK = 7 * 86_400_000;
const calls = (t: ReturnType<typeof setup>) => {
  const c = t.platform.usageCounts(USER);
  return { personCalls24h: c.personCalls24h, personCalls7d: c.personCalls7d, agentCalls24h: c.agentCalls24h, agentCalls7d: c.agentCalls7d };
};

describe("usage counts", () => {
  let t: ReturnType<typeof setup>;
  beforeEach(async () => {
    t = setup();
    await installSeed(t.platform);
  });
  afterEach(() => t.cleanup());

  test("a schedule's run, a widget's read and a tool calling a tool change no use count", async () => {
    await installFrom(t.platform, join(FIXTURES, "run-feeder"));
    await installFrom(t.platform, join(FIXTURES, "widget-counter"));
    t.platform.approveGrants(USER, "run-feeder");
    const none = { personCalls24h: 0, personCalls7d: 0, agentCalls24h: 0, agentCalls7d: 0 };
    assert.deepEqual(calls(t), none, "installs are no use");

    // A schedule's run.
    const s = t.platform.createSchedule(USER, { capabilityId: "running-log", operation: "get_summary", cadence: "hourly" });
    const ran = await t.platform.runDueSchedules(s.nextRunAt!);
    assert.equal(ran.length, 1);
    assert.ok(ran[0].ok);
    // A widget's own read, as Home asks for it.
    t.platform.setHomeLayout(USER, [{ type: "widget", key: "k1", id: "widget-counter", widget: "count", size: "small" }]);
    assert.equal((await t.platform.refreshHomeWidget(USER, "k1")).error, null);
    assert.deepEqual(calls(t), none, "neither counts");

    // One tool calling another: Run Feeder's own call to Running Log counts for no one; the owner's call to Run Feeder does.
    await t.platform.invoke(USER, { capabilityId: "run-feeder", operation: "feed", input: { runs: [{ distanceKm: 3, durationSeconds: 900 }] } });
    assert.deepEqual(calls(t), { ...none, personCalls24h: 1, personCalls7d: 1 }, "only the owner's own call");
    assert.ok(t.platform.metrics(USER).calls24h.capability.ok >= 1, "the call Run Feeder made is in the logs, as a tool's");
  });

  test("the owner's call, a call from a tool's screen and an agent's call each count; a failed call too; older than a day counts for the week", async () => {
    await installFrom(t.platform, join(FIXTURES, "ui-counter"));
    await t.platform.invoke(USER, { capabilityId: "running-log", operation: "list_runs" });
    const page: Agent = { id: "ui:ui-counter", kind: "ui", scopes: new Set(["discover", "invoke"]), capabilities: new Set(["ui-counter"]) };
    await t.platform.invoke(page, { capabilityId: "ui-counter", operation: "get" });
    await t.platform.invoke(t.claude, { capabilityId: "running-log", operation: "list_runs" });
    await t.platform.invoke(t.claude, { capabilityId: "running-log", operation: "record_run", input: { distanceKm: -1, durationSeconds: 1 } }).catch(() => {});
    // From the web client the owner is logged as "web".
    const at = new Date().toISOString();
    t.platform.registry.addCapabilityLog("running-log", at, `${at} web list_runs@1 ok 1ms`, []);
    // Three days ago: in the week, not in the day.
    const old = new Date(Date.now() - 3 * 86_400_000).toISOString();
    t.platform.registry.addCapabilityLog("running-log", old, `${old} codex list_runs@1 ok 1ms`, []);
    t.platform.registry.addCapabilityLog("running-log", old, `${old} user list_runs@1 ok 1ms`, []);
    // Eight days ago: in neither.
    const older = new Date(Date.now() - 8 * 86_400_000).toISOString();
    t.platform.registry.addCapabilityLog("running-log", older, `${older} codex list_runs@1 ok 1ms`, []);

    assert.deepEqual(calls(t), { personCalls24h: 3, personCalls7d: 4, agentCalls24h: 2, agentCalls7d: 3 });
  });

  test("tools, builds and agents: active tools, builds run, connected agents and those active in the week", async () => {
    const c = t.platform.usageCounts(USER);
    assert.equal(c.tools, 1);
    assert.ok(c.builderBuilds + c.agentBuilds + c.installs + c.quickChanges >= 1, "the seed's install is a build");
    assert.equal(c.agents, t.platform.metrics(USER).agents.connected);
    assert.equal(c.agentsActive7d, t.platform.metrics(USER).agents.active7d);
    t.platform.archive(USER, "running-log");
    assert.equal(t.platform.usageCounts(USER).tools, 0, "a deleted tool isn't counted");
  });

  test("builds by who built: a builder (by name), an agent's files (or no builder named), an install or update (a file, a folder, given files), a quick change; waiting ones and Get started's left out", () => {
    const before = t.platform.usageCounts(USER);
    const who = (c: typeof before) => [c.builderBuilds - before.builderBuilds, c.agentBuilds - before.agentBuilds, c.installs - before.installs, c.quickChanges - before.quickChanges];
    let n = 0;
    const build = (builder: string | null, status: string, capabilityId = "running-log", kind: "create" | "modify" = "modify") => {
      const id = `b-who-${++n}`;
      t.platform.registry.insertBuild({ id, capabilityId, kind, request: {}, requestedBy: USER.id, baseVersion: null, builder: builder as string });
      t.platform.registry.db.prepare("UPDATE builds SET status = ? WHERE id = ?").run(status, id);
    };
    build("claude", "promoted");
    build("codex", "failed");
    // No builder named: an agent's own, as the rest of Hewn reads such a row (builder ?? "agent").
    build(null, "promoted");
    build("keep", "promoted");
    build("keep", "failed");
    build("submitted", "promoted");
    build("submitted", "failed");
    build("bundle", "promoted");
    build("bundle", "failed", "running-log", "create");
    build("copy:/some/folder", "promoted", "running-log", "create");
    build("keep", "promoted", "running-log", "create");
    build("claude", "failed", "running-log", "create");
    assert.deepEqual(who(t.platform.usageCounts(USER)), [3, 3, 4, 2], "failed ones count, by who built");
    build("claude", "waiting");
    build("bundle", "waiting");
    build("keep", "waiting");
    build("copy:/some/folder", "waiting", "running-log", "create");
    assert.deepEqual(who(t.platform.usageCounts(USER)), [3, 3, 4, 2], "one still waiting isn't counted");
    // Get started's rows without the tool itself here: the store's link to it is set aside for them.
    t.platform.registry.db.exec("PRAGMA foreign_keys = OFF");
    build("bundle", "promoted", "get-started");
    build("claude", "promoted", "get-started");
    build("keep", "promoted", "get-started");
    build("keep", "promoted", "get-started", "create");
    t.platform.registry.db.exec("PRAGMA foreign_keys = ON");
    assert.deepEqual(who(t.platform.usageCounts(USER)), [3, 3, 4, 2], "Get started's builds never count (#492)");
    assert.equal("builds" in t.platform.usageCounts(USER), false, "builds isn't sent any more");
  });

  test("the install ID: a lower-case UUID v4, made once and kept in the store", () => {
    assert.equal(t.platform.registry.getKv(USAGE_ID), undefined, "none until the counts are first taken");
    const { id } = t.platform.usageCounts(USER);
    assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.equal(t.platform.usageCounts(USER).id, id);
    assert.equal(t.platform.registry.getKv(USAGE_ID), id);
  });

  test("the age is whole weeks from the first run, also when the counts are first taken weeks later (a later yes)", () => {
    const now = Date.now();
    // This store was made 20 days ago; nobody said yes until now.
    t.platform.registry.setKv(STORE_CREATED, new Date(now - 20 * 86_400_000).toISOString());
    assert.equal(t.platform.usageCounts(USER, now).ageWeeks, 2, "20 days is 2 whole weeks");
    assert.equal(t.platform.usageCounts(USER, now + 0.5 * WEEK).ageWeeks, 3);
    assert.equal(t.platform.registry.getKv(USAGE_FIRST_RUN), new Date(now - 20 * 86_400_000).toISOString(), "the first run's date is kept");
  });

  test("a store older than its creation mark is dated by the first tool or build it recorded", () => {
    const now = Date.now();
    t.platform.registry.db.prepare("DELETE FROM platform_kv WHERE key = ?").run(STORE_CREATED);
    const first = new Date(now - 30 * 86_400_000).toISOString();
    t.platform.registry.db.prepare("UPDATE builds SET created_at = ?").run(first);
    assert.equal(t.platform.usageCounts(USER, now).ageWeeks, 4);
    assert.equal(t.platform.registry.getKv(USAGE_FIRST_RUN), first);
  });

  test("a new Hewn is 0 weeks old", () => {
    assert.equal(t.platform.usageCounts(USER).ageWeeks, 0);
  });

  test("owner only; numbers and the ID only", () => {
    assert.throws(() => t.platform.usageCounts(t.claude), (e) => e instanceof PlatformError);
    const c = t.platform.usageCounts(USER);
    for (const [k, v] of Object.entries(c)) if (k !== "id") assert.ok(Number.isSafeInteger(v) && v >= 0, `${k} is a whole number from 0`);
    assert.doesNotMatch(JSON.stringify(c), /running|Running Log|claude/i, "no tool or agent named");
  });
});
