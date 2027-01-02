// SPDX-License-Identifier: AGPL-3.0-or-later
// An Allow counts only for what was there when it was given: an ask to call an app that isn't installed has nothing
// to allow yet. It isn't stored, and once an app is installed under that id, the owner is asked for it then.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { PlatformError } from "@hewntools/core/errors.ts";
import { bytes } from "@hewntools/core/files.ts";
import { readShelf } from "@hewntools/cli/shelf.ts";
import { editJson, FIXTURES, installFrom, SEED, setup } from "./helpers.ts";

const RECORD = "capability:running-log/record_run@1";
const LIST = "capability:running-log/list_runs@1";
const SEEDS = readShelf(resolve(import.meta.dirname, "../seeds")).tools;
const SEND = "capability:telegram/send_message@2";

/** A folder's files as a client sends them. */
function entriesOf(dir: string, rel = ""): [string, string][] {
  return readdirSync(join(dir, rel)).flatMap((name) => {
    const path = rel ? `${rel}/${name}` : name;
    return statSync(join(dir, path)).isDirectory() ? entriesOf(dir, path) : [[path, readFileSync(join(dir, path), "utf8")] as [string, string]];
  });
}
const filesOf = (dir: string) => Object.fromEntries(entriesOf(dir).map(([path, content]) => [path, bytes(content)]));

/** Run Feeder, which calls Running Log, with one site it also asks for when `site` is set. */
function feederDir(site?: string): string {
  const dir = mkdtempSync(join(tmpdir(), "hewn-feeder-"));
  cpSync(join(FIXTURES, "run-feeder"), dir, { recursive: true });
  if (site) editJson(join(dir, "app.json"), (m) => (m.requires.hosts = [site]));
  return dir;
}

describe("an Allow counts only for what was there when it was given", () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => (t = setup()));
  afterEach(() => t.cleanup());

  const feed = () => t.platform.invoke(USER, { capabilityId: "run-feeder", operation: "feed", input: { runs: [{ date: "2027-01-01", distanceKm: 5, durationSeconds: 1800 }] } });
  const runs = async () => ((await t.platform.invoke(USER, { capabilityId: "running-log", operation: "list_runs" })).result as { runs: unknown[] }).runs;

  /** Running Log removed for good: it asks again, and nothing answers for the id. */
  const removeLog = async () => {
    t.platform.archive(USER, "running-log");
    await t.platform.purge(USER, "running-log", "running-log");
    assert.equal(t.platform.registry.getCapability("running-log"), undefined);
  };
  /** Run Feeder installed (`site`: one more site it asks for), then Running Log removed for good. */
  const feederAlone = async (site?: string) => {
    await installFrom(t.platform, SEED);
    await installFrom(t.platform, feederDir(site));
    await removeLog();
  };
  /** Run Feeder without Running Log, and the owner presses Allow on it. */
  const allowWhileMissing = async () => {
    await feederAlone();
    return t.platform.approveGrants(USER, "run-feeder");
  };

  /** Then: the app under the id is asked for, not called. */
  const askedNotCalled = async () => {
    const granted = t.platform.granted("run-feeder");
    assert.ok(!granted.has(RECORD) && !granted.has(LIST), "nothing allowed to call the app installed since");
    const st = t.platform.readiness("run-feeder");
    assert.equal(st.ready, false);
    assert.deepEqual([...st.pendingGrants].sort(), [LIST, RECORD], "asked now that the app is there");
    await assert.rejects(feed(), (e: unknown) => e instanceof PlatformError && e.code === "not_ready");
    assert.deepEqual(await runs(), [], "nothing reached the app installed since");
  };

  test("Allow while the app is missing stores nothing for it, and says it waits", async () => {
    const approved = await allowWhileMissing();
    assert.deepEqual(approved, []);
    assert.deepEqual(t.platform.registry.capabilityGrants("run-feeder"), []);
    const st = t.platform.readiness("run-feeder");
    assert.deepEqual(st.pendingGrants, [], "nothing to allow yet");
    assert.deepEqual([...(st.waitingGrants ?? [])].sort(), [LIST, RECORD]);
    assert.deepEqual(st.notInstalled, [{ id: "running-log", name: null }]);
    assert.equal(st.ready, false);
  });

  test("a new app under the id, from an agent in Auto Mode, is asked for, not called", async () => {
    await allowWhileMissing();
    t.platform.updateAgent(USER, t.claude.id, { approvalMode: "live" });
    t.queue((ws) => cpSync(SEED, ws, { recursive: true }));
    const b = await t.platform.settle((await t.platform.create(t.claude, { name: "Running Log", purpose: "Runs.", requirements: "A running log." })).buildId);
    assert.equal(b.status, "promoted", b.log.join("\n"));
    assert.equal(b.capabilityId, "running-log");
    await askedNotCalled();
  });

  test("a new app under the id, from an agent's submit in Auto Mode, is asked for, not called", async () => {
    await allowWhileMissing();
    t.platform.updateAgent(USER, t.claude.id, { approvalMode: "live" });
    const b = await t.platform.settle((await t.platform.submit(t.claude, { files: filesOf(SEED), builder: "submitted", request: "A running log" })).buildId);
    assert.equal(b.status, "promoted", b.log.join("\n"));
    assert.equal(b.capabilityId, "running-log");
    await askedNotCalled();
  });

  test("a new app under the id, from a file, is asked for, not called", async () => {
    await allowWhileMissing();
    const b = await t.platform.settle((await t.platform.submit(USER, { files: filesOf(SEED), builder: "bundle", request: "A running log" })).buildId);
    assert.equal(b.status, "promoted", b.log.join("\n"));
    assert.equal(b.capabilityId, "running-log");
    await askedNotCalled();
    // Allowed now, with the app there and its asks shown: the call goes through.
    assert.deepEqual([...t.platform.approveGrants(USER, "run-feeder", [LIST, RECORD])].sort(), [LIST, RECORD]);
    assert.equal(t.platform.readiness("run-feeder").ready, true);
    await feed();
    assert.equal((await runs()).length, 1);
  });

  test("an Allow stored before this rule, for an app not there then, doesn't count once an app is installed under the id", async () => {
    await feederAlone();
    // As a Hewn before 0.5.1 kept it: bound to the bare id, with nothing there.
    const db = (t.platform.registry as unknown as { db: { prepare(sql: string): { run(...a: unknown[]): unknown } } }).db;
    const at = new Date(Date.now() - 60_000).toISOString();
    for (const g of [RECORD, LIST]) db.prepare("INSERT INTO grants (capability_id, kind, name, approved_by, approved_at, answered_by) VALUES (?, 'capability', ?, 'user', ?, NULL)").run("run-feeder", g.slice("capability:".length), at);
    await installFrom(t.platform, SEED);
    await askedNotCalled();
    assert.deepEqual(t.platform.registry.storedGrants("run-feeder"), new Set(), "taken off as the app first went live");
    // Allowed now, shown with the app there, they count.
    t.platform.approveGrants(USER, "run-feeder", [LIST, RECORD]);
    assert.equal(t.platform.readiness("run-feeder").ready, true);
  });

  /**
   * What a Hewn before 0.5.1 left after this order: the app it needs removed for good, the owner's Allow pressed
   * while it was missing, then that app installed again. The rows are written as 0.5.0 stored them (bound to the bare
   * id), dated `before` the app's first version, which is already there when 0.5.1 opens the registry.
   */
  const as050 = (caller: string, grants: string[], at: string) => {
    const db = (t.platform.registry as unknown as { db: { prepare(sql: string): { run(...a: unknown[]): unknown } } }).db;
    for (const g of grants) db.prepare("INSERT INTO grants (capability_id, kind, name, approved_by, approved_at, answered_by) VALUES (?, 'capability', ?, 'user', ?, NULL)").run(caller, g.slice("capability:".length), at);
  };
  const before = (id: string) => new Date(Date.parse(t.platform.registry.firstLive(id)!) - 1000).toISOString();
  /** What the owner meets: not ready, the ask on its rows (Home, the Inbox and Info read these), and one Allow puts it back. */
  const asksAgain = (caller: string, grants: string[]) => {
    const st = t.platform.readiness(caller);
    assert.equal(st.ready, false);
    assert.deepEqual([...st.pendingGrants].sort(), [...grants].sort(), "asked, with an Allow");
    assert.deepEqual(st.waitingGrants ?? [], [], "not waiting: the app is there");
    const rows = t.platform.authorization(caller).items.filter((i) => grants.includes(i.grant));
    assert.deepEqual(rows.map((i) => i.approved), grants.map(() => false), "its rows say not allowed yet");
    assert.deepEqual(t.platform.approveGrants(USER, caller, st.pendingGrants).sort(), [...grants].sort());
    assert.equal(t.platform.readiness(caller).ready, true, "one Allow puts it back");
  };

  test("after the update: an app allowed to use Running Log while it was removed, Running Log installed again since, asks again", async () => {
    await feederAlone();
    await installFrom(t.platform, SEED);
    as050("run-feeder", [RECORD, LIST], before("running-log"));
    await assert.rejects(feed(), (e: unknown) => e instanceof PlatformError && e.code === "not_ready");
    asksAgain("run-feeder", [RECORD, LIST]);
    await feed();
    assert.equal((await runs()).length, 1);
  });

  test("after the update: Daily Brief allowed to use Telegram while it was removed, Telegram installed again since, asks again", async () => {
    const install = async (id: string) => {
      const preview = await t.platform.hubStage(USER, SEEDS, id);
      const b = await t.platform.settle((await t.platform.installBundle(USER, preview.token, { name: id, sample: true })).buildId);
      assert.equal(b.status, "promoted", b.log.join("\n"));
    };
    await install("telegram");
    await install("daily-brief");
    t.platform.archive(USER, "telegram");
    await t.platform.purge(USER, "telegram", "telegram");
    await install("telegram");
    as050("daily-brief", [SEND], before("telegram"));
    asksAgain("daily-brief", [SEND]);
  });

  test("after the update: an Allow given while the app was there still counts, one in the same millisecond too", async () => {
    await installFrom(t.platform, SEED);
    await installFrom(t.platform, feederDir());
    as050("run-feeder", [RECORD, LIST], t.platform.registry.firstLive("running-log")!);
    assert.equal(t.platform.readiness("run-feeder").ready, true);
    await feed();
  });

  test("a Deny given before this rule, for an app not there then, doesn't hold for an app installed under the id later", async () => {
    await feederAlone();
    // As a Hewn before 0.5.1 kept it: a no to an ask whose app wasn't there.
    const db = (t.platform.registry as unknown as { db: { prepare(sql: string): { run(...a: unknown[]): unknown } } }).db;
    const version = t.platform.registry.getCapability("run-feeder")!.activeVersion!;
    db.prepare("INSERT INTO grant_declines (capability_id, grant_ref, version, declined_by, declined_at) VALUES (?, ?, ?, 'user', ?)").run("run-feeder", RECORD, version, new Date(Date.now() - 60_000).toISOString());
    await installFrom(t.platform, SEED);
    const st = t.platform.readiness("run-feeder");
    assert.ok(!(st.declinedGrants ?? []).includes(RECORD), "the old no is taken off as the app first goes live");
    assert.deepEqual([...st.pendingGrants].sort(), [LIST, RECORD], "both asked, with an Allow");
  });

  test("an Allow stored before this rule with a clock that ran ahead doesn't count for an app that arrives later either", async () => {
    await feederAlone();
    const db = (t.platform.registry as unknown as { db: { prepare(sql: string): { run(...a: unknown[]): unknown } } }).db;
    const ahead = new Date(Date.now() + 86_400_000).toISOString();
    for (const g of [RECORD, LIST]) db.prepare("INSERT INTO grants (capability_id, kind, name, approved_by, approved_at, answered_by) VALUES (?, 'capability', ?, 'user', ?, NULL)").run("run-feeder", g.slice("capability:".length), ahead);
    await installFrom(t.platform, SEED);
    await askedNotCalled();
  });

  test("the registry refuses a grant to an app that was never live, and never dates one before that app went live", async () => {
    await feederAlone();
    assert.throws(() => t.platform.registry.approveGrant("run-feeder", "capability", "running-log/record_run@1", "user"), /running-log has never been live here/);
    await installFrom(t.platform, SEED);
    // A clock behind the one that put the app live: the Allow is dated when the app went live, so it counts.
    const live = t.platform.registry.firstLive("running-log")!;
    const behind = new Date(Date.parse(live) - 3_600_000).toISOString();
    const realNow = Date.prototype.toISOString;
    Date.prototype.toISOString = () => behind;
    try {
      t.platform.approveGrants(USER, "run-feeder", [LIST, RECORD]);
    } finally {
      Date.prototype.toISOString = realNow;
    }
    assert.ok(t.platform.granted("run-feeder").has(RECORD));
    assert.equal(t.platform.readiness("run-feeder").ready, true);
  });

  test("Deny on an ask to an app that isn't installed says why, and stores nothing", async () => {
    await feederAlone();
    assert.throws(
      () => t.platform.declineGrant(USER, "run-feeder", RECORD),
      (e: unknown) => e instanceof PlatformError && e.code === "invalid_request" && /running-log isn't installed/.test(e.message),
    );
  });

  test("approve-one refuses an ask to an app that isn't installed, and says which", async () => {
    await feederAlone();
    assert.throws(
      () => t.platform.approveGrant(USER, "run-feeder", RECORD),
      (e: unknown) => e instanceof PlatformError && e.code === "invalid_request" && /running-log isn't installed/.test(e.message),
    );
    assert.deepEqual(t.platform.registry.capabilityGrants("run-feeder"), []);
  });

  test("approve-all allows the rest and leaves the ask to the missing app waiting", async () => {
    await feederAlone("api.example.com");
    assert.deepEqual(t.platform.approveGrants(USER, "run-feeder"), ["host:api.example.com"]);
    assert.deepEqual([...t.platform.granted("run-feeder")], ["host:api.example.com"]);
    assert.deepEqual([...(t.platform.readiness("run-feeder").waitingGrants ?? [])].sort(), [LIST, RECORD]);
  });

  test("an update's Allow card draws an ask to an app removed since as waiting, and its Allow leaves it so", async () => {
    await installFrom(t.platform, SEED);
    await installFrom(t.platform, join(FIXTURES, "ui-counter"));
    // An agent's change that asks to call Running Log and reach a site, held for the owner while Running Log is there.
    t.queue((ws) => editJson(join(ws, "app.json"), (m) => (m.requires = { ...m.requires, apps: [{ id: "running-log", operations: ["record_run@1", "list_runs@1"] }], hosts: ["api.example.com"] })));
    const held = await t.platform.settle((await t.platform.modify(t.claude, { capabilityId: "ui-counter", request: "feed runs" })).buildId);
    assert.equal(held.status, "review", held.log.join("\n"));
    assert.deepEqual([...held.review!.allow!.grants].sort(), [LIST, RECORD, "host:api.example.com"]);
    assert.equal(held.review!.allow!.waiting, undefined);
    await removeLog();
    const card = t.platform.getBuild(USER, held.buildId).review!.allow!;
    assert.deepEqual([...(card.waiting ?? [])].sort(), [LIST, RECORD], "drawn as waiting");
    assert.deepEqual(card.notInstalled?.map((x) => x.id), ["running-log"]);
    // The asking agent's view of its own build: what it asked for, not which apps aren't installed here.
    const theirs = t.platform.getBuild(t.claude, held.buildId).review!.allow!;
    assert.deepEqual([...theirs.grants].sort(), [LIST, RECORD, "host:api.example.com"]);
    assert.deepEqual([theirs.waiting, theirs.notInstalled], [undefined, undefined]);
    const done = await t.platform.approveBuild(USER, held.buildId);
    assert.equal(done.status, "promoted", done.log.join("\n"));
    assert.deepEqual([...t.platform.granted("ui-counter")], ["host:api.example.com"]);
    assert.deepEqual(t.platform.registry.capabilityGrants("ui-counter"), []);
    assert.deepEqual([...(t.platform.readiness("ui-counter").waitingGrants ?? [])].sort(), [LIST, RECORD]);
  });

  /** An agent's change to UI Counter that asks to call Running Log and reach a site, held; then Running Log removed for good. */
  const heldWhileMissing = async () => {
    await installFrom(t.platform, SEED);
    await installFrom(t.platform, join(FIXTURES, "ui-counter"));
    t.queue((ws) => editJson(join(ws, "app.json"), (m) => (m.requires = { ...m.requires, apps: [{ id: "running-log", operations: ["record_run@1", "list_runs@1"] }], hosts: ["api.example.com"] })));
    const held = await t.platform.settle((await t.platform.modify(t.claude, { capabilityId: "ui-counter", request: "feed runs" })).buildId);
    assert.equal(held.status, "review", held.log.join("\n"));
    await removeLog();
    return held.buildId;
  };

  test("the owner allows what they saw: an app installed after the Allow sheet was drawn is left asked, not allowed", async () => {
    await feederAlone("api.example.com");
    // What the sheet draws with a switch: the site. Running Log's asks are drawn as waiting.
    const shown = t.platform.readiness("run-feeder").pendingGrants;
    assert.deepEqual(shown, ["host:api.example.com"]);
    await installFrom(t.platform, SEED);
    assert.deepEqual(t.platform.approveGrants(USER, "run-feeder", shown), ["host:api.example.com"]);
    assert.ok(!t.platform.granted("run-feeder").has(RECORD), "not allowed: it was drawn as isn't installed");
    assert.deepEqual([...t.platform.leftAsked("run-feeder")].sort(), [LIST, RECORD], "asked, for the owner to look at");
    assert.deepEqual(t.platform.approveGrants(USER, "run-feeder", [LIST, RECORD]).sort(), [LIST, RECORD], "allowed once shown");
  });

  test("an Allow of everything with no list (an older client) leaves an ask to an app that went live after the ask was made", async () => {
    await feederAlone("api.example.com");
    await installFrom(t.platform, SEED);
    assert.deepEqual(t.platform.approveGrants(USER, "run-feeder"), ["host:api.example.com"]);
    assert.ok(!t.platform.granted("run-feeder").has(RECORD));
    assert.deepEqual([...t.platform.readiness("run-feeder").pendingGrants].sort(), [LIST, RECORD], "still asked");
  });

  test("an Allow of everything with no list still allows an ask to an app that was live when the ask was made", async () => {
    await installFrom(t.platform, SEED);
    await installFrom(t.platform, feederDir("api.example.com"));
    assert.deepEqual(t.platform.approveGrants(USER, "run-feeder").sort(), [LIST, RECORD, "host:api.example.com"]);
  });

  test("an update's Allow card: an app installed after the card was drawn refuses the Allow with words, and nothing changes", async () => {
    const id = await heldWhileMissing();
    const drawn = t.platform.getBuild(USER, id).review!.allow!.waiting;
    assert.deepEqual([...(drawn ?? [])].sort(), [LIST, RECORD]);
    await installFrom(t.platform, SEED);
    await assert.rejects(
      t.platform.approveBuild(USER, id, { waiting: drawn }),
      (e: unknown) => e instanceof PlatformError && e.code === "conflict" && /^What it asks for changed\.$/.test(e.message),
    );
    assert.equal(t.platform.getBuild(USER, id).status, "review", "still waiting for the owner");
    assert.deepEqual(t.platform.registry.capabilityGrants("ui-counter"), []);
    // Drawn again, nothing waits: its Allow gives what the card shows.
    assert.equal(t.platform.getBuild(USER, id).review!.allow!.waiting, undefined);
    const done = await t.platform.approveBuild(USER, id, { waiting: [] });
    assert.equal(done.status, "promoted", done.log.join("\n"));
    assert.ok(t.platform.granted("ui-counter").has(RECORD));
  });

  test("an update's Allow with no list (an older client, the terminal): an app that went live after the build was asked for is left asked", async () => {
    const id = await heldWhileMissing();
    await installFrom(t.platform, SEED);
    const done = await t.platform.approveBuild(USER, id);
    assert.equal(done.status, "promoted", done.log.join("\n"));
    assert.deepEqual([...t.platform.granted("ui-counter")], ["host:api.example.com"]);
    assert.deepEqual([...t.platform.readiness("ui-counter").pendingGrants].sort(), [LIST, RECORD], "asked, for the owner to look at");
  });

  test("a quick change's Allow leaves an ask to an app that isn't installed waiting, and allows the rest it lists", async () => {
    // Running Log as an app it works with (optional): one it needs, missing, fails every build.
    await installFrom(t.platform, SEED);
    const dir = feederDir("api.example.com");
    editJson(join(dir, "app.json"), (m) => ((m.abi = "2.9"), (m.requires.apps[0].optional = true)));
    await installFrom(t.platform, dir);
    await removeLog();
    const builds = (t.platform as unknown as { d: { builds: { manifestOnlyModify(...a: unknown[]): Promise<{ buildId: string }> } } }).d.builds;
    const view = await builds.manifestOnlyModify(USER, "run-feeder", (m: { purpose: string }) => (m.purpose = `${m.purpose} Reworded.`), "reword", { approve: [RECORD, "host:api.example.com"] });
    const done = await t.platform.settle(view.buildId);
    assert.equal(done.status, "promoted", done.log.join("\n"));
    assert.deepEqual([...t.platform.registry.storedGrants("run-feeder")], ["host:api.example.com"], "nothing stored for the app that isn't installed");
    assert.equal(t.platform.readiness("run-feeder").ready, true, "it runs without an app it only works with");
  });

  test("the Official App installed afterwards is asked for once, and after that Allow it counts", async () => {
    const install = async (id: string, name: string) => {
      const preview = await t.platform.hubStage(USER, SEEDS, id);
      const b = await t.platform.settle((await t.platform.installBundle(USER, preview.token, { name, sample: true })).buildId);
      assert.equal(b.status, "promoted", b.log.join("\n"));
      return b.capabilityId;
    };
    await install("telegram", "Telegram");
    const brief = await install("daily-brief", "Daily Brief");
    t.platform.archive(USER, "telegram");
    await t.platform.purge(USER, "telegram", "telegram");
    assert.deepEqual(t.platform.approveGrants(USER, brief), []);
    assert.deepEqual(t.platform.readiness(brief).waitingGrants, [SEND]);
    await install("telegram", "Telegram");
    const st = t.platform.readiness(brief);
    assert.deepEqual(st.pendingGrants, [SEND], "asked once Telegram is there");
    assert.equal(st.waitingGrants, undefined);
    assert.deepEqual(t.platform.approveGrants(USER, brief, st.pendingGrants), [SEND]);
    assert.ok(t.platform.granted(brief).has(SEND));
    assert.equal(t.platform.readiness(brief).ready, true);
  });

  test("an app removed for good, then another under its id: what was allowed for the first doesn't carry over", async () => {
    await installFrom(t.platform, SEED);
    await installFrom(t.platform, feederDir());
    assert.deepEqual([...t.platform.approveGrants(USER, "run-feeder")].sort(), [LIST, RECORD]);
    await removeLog();
    await installFrom(t.platform, SEED);
    await askedNotCalled();
  });
});
