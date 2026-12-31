// SPDX-License-Identifier: AGPL-3.0-or-later
// Updates from Official Tools (#472): a later version of an Official tool the owner installed and hasn't changed is
// offered, and Update makes the tool's next version with its data, keys, settings and grants kept. Nothing updates
// without the owner's press, and a tool the owner changed gets no offer.
import assert from "node:assert/strict";
import { explainFailure } from "@hewntools/core/failure.ts";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { bytes, text } from "@hewntools/core/files.ts";
import { manifestPath } from "@hewntools/core/manifest-names.ts";
import type { ShelfTool } from "@hewntools/core/bundle.ts";
import { readShelf } from "@hewntools/cli/shelf.ts";
import { inboxLink } from "@hewntools/host-workerd/surface/web.ts";
import { startServer } from "@hewntools/test-host/server.ts";
import { nodeSurfaceHost } from "@hewntools/test-host/surface.ts";
import { setup } from "./helpers.ts";

const SEEDS = readShelf(resolve(import.meta.dirname, "../seeds")).tools;

/** Official Tools with a later version of `id`: one more in its listing, with `line`, its files changed by `edit`. */
function later(shelf: ShelfTool[], id: string, line: string, edit: (files: ShelfTool["files"]) => ShelfTool["files"] = (f) => f): ShelfTool[] {
  return shelf.map((x) => {
    if (x.id !== id) return x;
    const version = x.listing.version + 1;
    return { ...x, listing: { ...x.listing, version, versions: [...x.listing.versions, { version, line, date: "2026-12-22" }] }, files: edit(x.files) };
  });
}

/** A file's manifest changed: what a later version on the shelf would bring. */
const withManifest = (edit: (m: any) => void) => (files: ShelfTool["files"]) => {
  const file = manifestPath(files)!;
  const m = JSON.parse(text(files[file]));
  edit(m);
  return { ...files, [file]: bytes(JSON.stringify(m, null, 2)) };
};

/** The shelf as it was before: the connection without op@2, and the app calling op@1. */
const asBefore = (conn: string, app: string, op: string) => {
  const v1 = (f: ShelfTool["files"]) => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, /^(src\/|tests\/cases\.json$)/.test(k) ? bytes(text(v).replaceAll(`${op}@2`, `${op}@1`)) : v]));
  return SEEDS.map((x) =>
    x.id === conn ? { ...x, files: withManifest((m) => (m.operations = m.operations.filter((o: any) => !(o.name === op && o.version === 2))))(x.files) }
    : x.id === app ? { ...x, files: withManifest((m) => (m.requires.apps = m.requires.apps.map((c: any) => (c.id === conn ? { ...c, operations: c.operations.map((o: string) => o.replace(`${op}@2`, `${op}@1`)) } : c))))(v1(x.files)) }
    : x,
  );
};

describe("updates from Official Tools (#472)", () => {
  let t: ReturnType<typeof setup>;
  before(() => (t = setup()));
  after(() => t.cleanup());

  const install = async (shelf: ShelfTool[], id: string, name: string) => {
    const preview = await t.platform.hubStage(USER, shelf, id);
    const b = await t.platform.settle((await t.platform.installBundle(USER, preview.token, { name, sample: true })).buildId);
    assert.equal(b.status, "promoted", b.log.join("\n"));
    return b.capabilityId;
  };
  const quotes = async (id: string) => ((await t.platform.invoke(USER, { capabilityId: id, operation: "list_quotes", input: {} })).result as { quotes: unknown[] }).quotes.length;

  test("an unchanged tool: Official Tools' later version is offered, and Update makes its next version, its data kept", async () => {
    const id = await install(SEEDS, "kid-quotes", "Kid Quotes");
    const before = await quotes(id);
    assert.ok(before > 0, "its sample data");
    assert.deepEqual(t.platform.hubUpdates(USER, SEEDS), [], "the same version: nothing to offer");

    const shelf = later(SEEDS, "kid-quotes", "Says who said it", withManifest((m) => (m.purpose = `${m.purpose} Now with who said it.`)));
    const n = SEEDS.find((x) => x.id === "kid-quotes")!.listing.version;
    assert.deepEqual(t.platform.hubUpdates(USER, shelf), [{ capabilityId: id, name: "Kid Quotes", id: "kid-quotes", from: 1, to: 2, official: { from: n, to: n + 1 }, line: "Says who said it", changes: [{ line: "Says who said it", date: "2026-12-22" }], missing: [], behind: [], behindAs: {}, updating: [], notNow: false, offered: true }]);
    assert.throws(() => t.platform.hubUpdates(t.claude, shelf), /cannot perform owner actions/);
    await assert.rejects(t.platform.hubUpdate(t.claude, shelf, id), /cannot perform owner actions/);
    // Offered, not taken: nothing changed until the owner pressed Update.
    assert.equal(t.platform.registry.getCapability(id)!.activeVersion, 1);

    const b = await t.platform.settle((await t.platform.hubUpdate(USER, shelf, id)).buildId);
    assert.equal(b.status, "promoted", b.log.join("\n"));
    assert.equal(b.kind, "modify");
    assert.equal(t.platform.registry.getCapability(id)!.activeVersion, 2);
    // The version list's line for it: what it brings, not Official Tools' numbers.
    assert.equal(t.platform.registry.versions(id)[0].request.request, "Says who said it");
    assert.match(t.platform.activeManifest(id).purpose, /Now with who said it/);
    assert.equal(t.platform.activeManifest(id).name, "Kid Quotes");
    assert.deepEqual(t.platform.activeManifest(id).source, { id: "kid-quotes", name: "Kid Quotes", version: n + 1, hash: t.platform.activeManifest(id).source!.hash, from: "hub" });
    assert.equal(t.platform.registry.getCapability(id)!.source?.version, n + 1, "later versions are stamped from the new one");
    assert.equal(await quotes(id), before, "its data stays");
    assert.deepEqual(t.platform.hubUpdates(USER, shelf), [], "at Official Tools' version now");
    await assert.rejects(t.platform.hubUpdate(USER, shelf, id), (e: any) => e.code === "conflict");

    // Under a name of the owner's: the name and the id stay theirs.
    const copy = await install(SEEDS, "kid-quotes", "Our Quotes");
    const [u] = t.platform.hubUpdates(USER, shelf);
    assert.deepEqual([u.capabilityId, u.name], [copy, "Our Quotes"]);
    assert.equal((await t.platform.settle((await t.platform.hubUpdate(USER, shelf, copy)).buildId)).status, "promoted");
    assert.deepEqual([t.platform.activeManifest(copy).id, t.platform.activeManifest(copy).name], [copy, "Our Quotes"]);
  });

  test("a tool the owner changed is theirs: no offer, and Update is refused", async () => {
    const id = await install(SEEDS, "gift-ideas", "Gift Ideas");
    // A quick change of the owner's (sample data written by them) is a change too.
    const sample = text(SEEDS.find((x) => x.id === "gift-ideas")!.files["sample/calls.json"]);
    const changed = await t.platform.settle((await t.platform.setSample(USER, id, JSON.stringify(JSON.parse(sample).slice(0, 1)))).buildId);
    assert.equal(changed.status, "promoted", changed.log.join("\n"));
    const shelf = later(SEEDS, "gift-ideas", "Budgets per person");
    assert.deepEqual(t.platform.hubUpdates(USER, shelf).filter((u) => u.capabilityId === id), []);
    await assert.rejects(t.platform.hubUpdate(USER, shelf, id), (e: any) => e.code === "conflict" && /changed since it was installed/.test(e.message));
    // Its numbers, as the owner sees them (#672): Official Apps' for the install, and the change is a fork's first, v1,
    // forked from it (#731: "Forked", the fork's own number). The next change would be the fork's v2.
    const n = SEEDS.find((x) => x.id === "gift-ideas")!.listing.version;
    const base = { own: 1, version: n, from: "hub" };
    assert.deepEqual([...t.platform.versionLabels(id)!], [[1, { number: `${n}`, forked: false, base }], [2, { number: "1", forked: true, base }]]);
    assert.equal(t.platform.nextLabel(id), "2");
    // Rolled back to the version Official Tools made: it's theirs again, and offered.
    await t.platform.rollback(USER, id, 1);
    assert.deepEqual(t.platform.hubUpdates(USER, shelf).map((u) => [u.capabilityId, u.from, u.to]), [[id, 1, 3]]);
  });

  test("two Official versions since yours: one update, to your next version, with what each brings, newest first", async () => {
    const id = await install(SEEDS, "idea-tracker", "Idea Tracker");
    const shelf = later(later(SEEDS, "idea-tracker", "Tags"), "idea-tracker", "Ratings");
    const [u] = t.platform.hubUpdates(USER, shelf).filter((x) => x.capabilityId === id);
    assert.deepEqual([u.from, u.to, u.official.to - u.official.from], [1, 2, 2]);
    assert.deepEqual(u.changes.map((c) => c.line), ["Ratings", "Tags"]);
    assert.equal(u.line, "Ratings");
  });

  test("Official v1 installed and Official Tools now at v3: one update offered, to your v2; a copy installed at the newest Official version, on its own v1, is offered none (#659)", async () => {
    const n = SEEDS.find((x) => x.id === "habits")!.listing.version;
    assert.ok(n >= 3, "Habits has had three Official versions");
    // Official Tools as they were at Habits' v1: what this Hewn installed then.
    const atOne = SEEDS.map((x) => (x.id !== "habits" ? x : { ...x, listing: { ...x.listing, version: 1, versions: x.listing.versions.filter((v) => v.version === 1) } }));
    const id = await install(atOne, "habits", "Morning Habits");
    assert.equal(t.platform.activeManifest(id).source?.version, 1);
    const [u] = t.platform.hubUpdates(USER, SEEDS).filter((x) => x.capabilityId === id);
    assert.deepEqual([u.from, u.to, u.official.from, u.official.to, u.notNow, u.offered], [1, 2, 1, n, false, true]);
    assert.deepEqual(u.changes.map((c) => c.line), SEEDS.find((x) => x.id === "habits")!.listing.versions.filter((v) => v.version > 1).sort((a, b) => b.version - a.version).map((v) => v.line));
    // What #659 saw: a copy under its own id, installed from Official Tools as they are now. Its own version is v1 and
    // its Official version is the newest, so there's nothing to update.
    const copy = await install(SEEDS, "habits", "Evening Habits");
    assert.equal(t.platform.registry.getCapability(copy)!.activeVersion, 1);
    assert.equal(t.platform.activeManifest(copy).source?.version, n);
    assert.deepEqual(t.platform.hubUpdates(USER, SEEDS).filter((x) => x.capabilityId === copy), []);
  });

  test("an update that needs a tool you don't have says which, and Update waits until it's installed", async () => {
    const id = await install(SEEDS, "kid-quotes", "Family Quotes");
    const shelf = later(SEEDS, "kid-quotes", "Runs too", withManifest((m) => (m.requires = { ...(m.requires ?? {}), apps: [...(m.requires?.apps ?? []), { id: "running-log", operations: ["list_runs@1"] }] })));
    const [u] = t.platform.hubUpdates(USER, shelf).filter((x) => x.capabilityId === id);
    assert.deepEqual(u.missing, ["running-log"]);
    await assert.rejects(t.platform.hubUpdate(USER, shelf, id), (e: any) => e.code === "conflict" && e.message === "v2 of Family Quotes needs Running Log: install it first, then press Update.");
    assert.equal(t.platform.registry.getCapability(id)!.activeVersion, 1, "nothing started");
    await install(SEEDS, "running-log", "Running Log");
    assert.deepEqual(t.platform.hubUpdates(USER, shelf).find((x) => x.capabilityId === id)!.missing, []);
  });

  // An app whose update calls a connection's newer operation, with the connection still at the version before it (#821):
  // "Update GitHub first", and Update all starts the app's update after the connection's, once that one is live.
  for (const [conn, connName, app, appName, op] of [
    ["github", "GitHub", "issue-tracker", "Issue Tracker", "get_issue"],
    ["telegram", "Telegram", "daily-brief", "Daily Brief", "send_message"],
  ] as const)
    test(`an update of ${appName} that needs the update of ${connName} waits for it, and starts once it's live`, async () => {
      const before = asBefore(conn, app, op);
      const connId = await install(before, conn, `${connName} Before`);
      const appId = await install(before, app, `${appName} Before`);
      const shelf = later(later(SEEDS, conn, "Newer"), app, "Newer");
      const offered = () => t.platform.hubUpdates(USER, shelf).filter((u) => u.capabilityId === connId || u.capabilityId === appId);
      const u = offered().find((x) => x.capabilityId === appId)!;
      assert.deepEqual([u.missing, u.behind, u.behindAs, u.updating], [[conn], [conn], { [conn]: connId }, []], "it needs the connection, which you have at the version before");
      assert.deepEqual(offered().find((x) => x.capabilityId === connId)!.behind, []);
      await assert.rejects(t.platform.hubUpdate(USER, shelf, appId), (e: any) => e.code === "conflict");
      // Another change to the connection on its way (an agent's) isn't its update: nothing comes of it by itself.
      t.platform.registry.insertBuild({ id: `b-agent-${conn}`, capabilityId: connId, kind: "modify", request: { request: "x" }, requestedBy: t.claude.id, baseVersion: 1, builder: "script" });
      try {
        assert.deepEqual(t.platform.hubUpdates(USER, shelf).find((x) => x.capabilityId === appId)?.updating ?? [], [], "an agent's change: the app's update doesn't say it waits");
      } finally {
        t.platform.registry.updateBuild(`b-agent-${conn}`, { status: "cancelled" });
      }

      const first = await t.platform.hubUpdate(USER, shelf, connId);
      // The connection's update on its way: the app's is offered with Update, and starts after it.
      assert.deepEqual(offered().map((x) => [x.capabilityId, x.updating]), [[appId, [conn]]]);
      // Update all names the build it waits for; Update on its own finds it.
      const second = await t.platform.hubUpdate(USER, shelf, appId, conn === "github" ? first.buildId : undefined);
      assert.equal(second.status, "waiting", "the app's update waits for the connection's");
      assert.deepEqual(offered(), [], "both started: neither is offered any more");
      assert.equal((await t.platform.settle(first.buildId)).status, "promoted");
      const done = await t.platform.settle(second.buildId);
      assert.equal(done.status, "promoted", done.log.join("\n"));
      assert.equal(t.platform.registry.getVersion(appId, t.platform.registry.getCapability(appId)!.activeVersion!)!.manifest.source?.version, shelf.find((x) => x.id === app)!.listing.version);
    });

  test("Update pressed while another change is on its way says so in the owner's words", async () => {
    const id = await install(SEEDS, "reading-list", "Reading List");
    const shelf = later(SEEDS, "reading-list", "Shelves");
    const first = await t.platform.hubUpdate(USER, shelf, id);
    await assert.rejects(t.platform.hubUpdate(USER, shelf, id), (e: any) => e.code === "conflict" && e.message === "Another change to Reading List is on its way. Press Update again once it's done.");
    assert.equal((await t.platform.settle(first.buildId)).status, "promoted");
  });

  test("a change after a rollback is stamped from the version it changes: an update, rolled back, then changed, names the Official version the base came from", async () => {
    const id = await install(SEEDS, "plant-log", "Plant Log");
    const n = SEEDS.find((x) => x.id === "plant-log")!.listing.version;
    const shelf = later(SEEDS, "plant-log", "Photos");
    assert.equal((await t.platform.settle((await t.platform.hubUpdate(USER, shelf, id)).buildId)).status, "promoted");
    assert.equal(t.platform.activeManifest(id).source?.version, n + 1);
    // Back to v1 (Official Tools' version n), then a change of the owner's: made from v1, so stamped with n, not n + 1.
    await t.platform.rollback(USER, id, 1);
    const sample = text(SEEDS.find((x) => x.id === "plant-log")!.files["sample/calls.json"]);
    const changed = await t.platform.settle((await t.platform.setSample(USER, id, JSON.stringify(JSON.parse(sample).slice(0, 1)))).buildId);
    assert.equal(changed.status, "promoted", changed.log.join("\n"));
    assert.equal(t.platform.registry.getCapability(id)!.activeVersion, 3);
    assert.equal(t.platform.activeManifest(id).source?.version, n);
    // Shown as a fork of Official version n, as its stamp says (#672, #731): v1 is n, v2 the update (n + 1), v3 the
    // first of the fork from n.
    const first = { own: 1, version: n, from: "hub" };
    assert.deepEqual([...t.platform.versionLabels(id)!], [[1, { number: `${n}`, forked: false, base: first }], [2, { number: `${n + 1}`, forked: false, base: { own: 2, version: n + 1, from: "hub" } }], [3, { number: "1", forked: true, base: first }]]);
  });

  test("a fork counts once per app, across the versions it was made from: no two of its versions show the same number (#784)", async () => {
    // Two changes (the fork's v1, v2), Restore to the install, the update offered again and taken, then a change: v3.
    const id = await install(SEEDS, "plant-log", "Plant Log Across");
    const n = SEEDS.find((x) => x.id === "plant-log")!.listing.version;
    const sample = JSON.parse(text(SEEDS.find((x) => x.id === "plant-log")!.files["sample/calls.json"]));
    const change = async (calls: number) => {
      const b = await t.platform.settle((await t.platform.setSample(USER, id, JSON.stringify(sample.slice(0, calls)))).buildId);
      assert.equal(b.status, "promoted", b.log.join("\n"));
    };
    await change(1);
    await change(2);
    assert.equal(t.platform.nextLabel(id), "3");
    await t.platform.rollback(USER, id, 1);
    const shelf = later(SEEDS, "plant-log", "Photos");
    assert.equal(t.platform.hubUpdates(USER, shelf).filter((u) => u.capabilityId === id).length, 1, "back on the install, the update is offered again");
    assert.equal((await t.platform.settle((await t.platform.hubUpdate(USER, shelf, id)).buildId)).status, "promoted");
    await change(1);
    const labels = [...t.platform.versionLabels(id)!].map(([own, l]) => [own, l.number, l.forked, l.base.version]);
    assert.deepEqual(labels, [[1, `${n}`, false, n], [2, "1", true, n], [3, "2", true, n], [4, `${n + 1}`, false, n + 1], [5, "3", true, n + 1]]);
    assert.equal(t.platform.nextLabel(id), "4");
  });

  test("an update that would lose rows fails the check as any version would, and the tool stays on its version", async () => {
    const id = await install(SEEDS, "habits", "Habits");
    const shelf = later(SEEDS, "habits", "Starts afresh", (f) => ({ ...f, "migrations/099_drop.sql": bytes("DROP TABLE habits;\n") }));
    const b = await t.platform.settle((await t.platform.hubUpdate(USER, shelf, id)).buildId);
    assert.equal(b.status, "failed", b.log.join("\n"));
    assert.match(b.log.join("\n"), /destructive statements are not allowed/, b.log.join("\n"));
    assert.equal(t.platform.registry.getCapability(id)!.activeVersion, 1);
    assert.equal(t.platform.hubUpdates(USER, shelf).filter((u) => u.capabilityId === id).length, 1, "still offered: nothing of it went live");
  });

  test("a connection updated this way keeps its key, and stays ready", async () => {
    const id = await install(SEEDS, "github", "GitHub");
    await t.platform.setSecret(USER, id, "GITHUB_TOKEN", "github_pat_kept");
    t.platform.approveGrants(USER, id);
    assert.equal(t.platform.readiness(id).ready, true, JSON.stringify(t.platform.readiness(id)));
    const shelf = later(SEEDS, "github", "Reads pull requests too");
    const b = await t.platform.settle((await t.platform.hubUpdate(USER, shelf, id)).buildId);
    assert.equal(b.status, "promoted", b.log.join("\n"));
    assert.deepEqual(t.platform.readiness(id).missingSecrets, []);
    assert.equal(t.platform.readiness(id).ready, true, JSON.stringify(t.platform.readiness(id)));
  });
});

// Each on a Hewn of its own: one that has GitHub at its newest version already needs nothing.
describe("an update that waits for the update of what it needs (#821)", () => {
  let t: ReturnType<typeof setup>;
  before(() => (t = setup()));
  after(() => t.cleanup());
  const install = async (shelf: ShelfTool[], id: string, name: string) => {
    const preview = await t.platform.hubStage(USER, shelf, id);
    const b = await t.platform.settle((await t.platform.installBundle(USER, preview.token, { name, sample: true })).buildId);
    assert.equal(b.status, "promoted", b.log.join("\n"));
    return b.capabilityId;
  };

  test("an update that waited for another, which failed, fails too, and both are offered again", async () => {
    const before = asBefore("github", "issue-tracker", "get_issue");
    const connId = await install(before, "github", "GitHub Stopped");
    const appId = await install(before, "issue-tracker", "Issue Tracker Stopped");
    // GitHub's newer version fails its checks: a case it can't pass.
    const broken = (f: ShelfTool["files"]) => ({ ...f, "tests/cases.json": bytes(JSON.stringify([...JSON.parse(text(f["tests/cases.json"])), { name: "fails", operation: "health", expect: { status: "never" } }])) });
    const shelf = later(later(SEEDS, "github", "Newer", broken), "issue-tracker", "Newer");
    const first = await t.platform.hubUpdate(USER, shelf, connId);
    const second = await t.platform.hubUpdate(USER, shelf, appId, first.buildId);
    assert.equal(second.status, "waiting");
    assert.equal((await t.platform.settle(first.buildId)).status, "failed");
    const failed = await t.platform.settle(second.buildId);
    assert.equal(failed.status, "failed");
    // The app by its name, never a build's id: the fact as the title, what to do under it.
    assert.deepEqual(explainFailure(failed.log), { title: "The update of the GitHub Stopped connection failed", detail: "" });
    assert.deepEqual(t.platform.hubUpdates(USER, shelf).filter((u) => u.capabilityId === connId || u.capabilityId === appId).map((u) => u.capabilityId).sort(), [appId, connId].sort());
  });

  test("Update after a build that isn't the update of what it needs is refused; with nothing missing, it starts as it is", async () => {
    const before = asBefore("github", "issue-tracker", "get_issue");
    await install(before, "github", "GitHub Other");
    const appId = await install(before, "issue-tracker", "Issue Tracker Other");
    const id = await install(SEEDS, "kid-quotes", "Kin Quotes");
    const other = await install(SEEDS, "plant-log", "Plant Log Two");
    const shelf = later(later(later(SEEDS, "kid-quotes", "Newer"), "plant-log", "Newer"), "issue-tracker", "Newer");
    const b = await t.platform.hubUpdate(USER, shelf, other);
    await assert.rejects(t.platform.hubUpdate(USER, shelf, appId, b.buildId), (e: any) => e.code === "invalid_request");
    // What it waited for went live before the press reached Hewn (Update all): nothing is missing, and it starts.
    const own = await t.platform.hubUpdate(USER, shelf, id, b.buildId);
    assert.notEqual(own.status, "waiting");
    await t.platform.settle(b.buildId);
    assert.equal((await t.platform.settle(own.buildId)).status, "promoted");
  });

});

describe("updates from Official Tools in the web client's API and the Inbox (#472)", () => {
  let t: ReturnType<typeof setup>;
  let server: Server;
  let port: number;
  let cookie = "";
  const logged: string[] = [];
  const shelfDir = mkdtempSync(join(tmpdir(), "hewn-shelf-"));
  const http = (path: string, method = "GET", body?: unknown) =>
    new Promise<{ status: number; json: any; headers: Record<string, unknown> }>((res, rej) => {
      const r = request({ host: "127.0.0.1", port, path, method, headers: { host: `hewn.localhost:${port}`, "x-hewn-ui": "1", ...(body === undefined ? {} : { "content-type": "application/json" }), ...(cookie ? { cookie } : {}) } }, (m) => {
        let body = "";
        m.on("data", (d) => (body += d));
        m.on("end", () => res({ status: m.statusCode!, json: body && /json/.test(String(m.headers["content-type"])) ? JSON.parse(body) : body, headers: m.headers }));
      });
      r.on("error", rej);
      r.end(body === undefined ? undefined : JSON.stringify(body));
    });
  const updatesRow = async () => (await http("/api/inbox")).json.needs.find((n: any) => n.kind === "updates");
  /** Official Tools get one more version of Kid Quotes, bringing `line`. */
  const bump = (line: string) => {
    const f = join(shelfDir, "kid-quotes", ".hub", "listing.json");
    const l = JSON.parse(readFileSync(f, "utf8"));
    l.version += 1;
    l.versions.push({ version: l.version, line, date: "2026-12-22" });
    writeFileSync(f, JSON.stringify(l, null, 2));
  };

  before(async () => {
    t = setup();
    // Kid Quotes installed from Official Tools as they ship; this Hewn's Official Tools have one version more.
    const preview = await t.platform.hubStage(USER, SEEDS, "kid-quotes");
    assert.equal((await t.platform.settle((await t.platform.installBundle(USER, preview.token, { name: "Kid Quotes" })).buildId)).status, "promoted");
    cpSync(resolve(import.meta.dirname, "../seeds"), shelfDir, { recursive: true });
    const listing = join(shelfDir, "kid-quotes", ".hub", "listing.json");
    const l = JSON.parse(readFileSync(listing, "utf8"));
    l.version += 1;
    l.versions.push({ version: l.version, line: "Says who said it", date: "2026-12-22" });
    writeFileSync(listing, JSON.stringify(l, null, 2));
    server = await startServer(t.platform, 0, (p) => nodeSurfaceHost(t.home, { port: p, log: (l) => logged.push(l), shelfDir }));
    port = (server.address() as AddressInfo).port;
    const r = await http(`/auth?ticket=${t.platform.createWebTicket(USER)}`);
    assert.equal(r.status, 200);
    cookie = String(r.headers["set-cookie"]).split(";")[0];
  });
  after(() => (server.close(), t.cleanup(), rmSync(shelfDir, { recursive: true, force: true })));

  test("an agent's link for the Updates row: one tool's page when there is one, Home (its Inbox lists them) when there are several", () => {
    const row = (capabilityIds: string[]) => ({ kind: "updates", id: "updates", title: "Updates", detail: "", severity: "info", action: "Review", capabilityIds }) as const;
    assert.equal(inboxLink(row(["kid-quotes"])), "/#/c/kid-quotes");
    assert.equal(inboxLink(row(["kid-quotes", "habits"])), "/#/");
  });

  test("Official Tools that can't be read leave the Inbox without its Updates row, not without the Inbox; the log says why", async () => {
    const index = join(shelfDir, "shelf.json");
    const kept = readFileSync(index, "utf8");
    writeFileSync(index, "{ not json");
    try {
      const r = await http("/api/inbox");
      assert.equal(r.status, 200, JSON.stringify(r.json));
      assert.ok(Array.isArray(r.json.needs));
      assert.equal(r.json.needs.find((n: any) => n.kind === "updates"), undefined);
      assert.ok(logged.some((l) => l.startsWith("web inbox: Official Tools not read (")), logged.join("\n"));
    } finally {
      writeFileSync(index, kept);
    }
    assert.ok(await updatesRow(), "read again: the row is back");
  });

  test("one Inbox row for the tools that have an update; Update makes the next version; the row goes", async () => {
    const list = (await http("/api/hub-updates")).json;
    assert.deepEqual(list.map((u: any) => [u.capabilityId, u.from, u.to, u.line]), [["kid-quotes", 1, 2, "Says who said it"]]);
    assert.deepEqual(await updatesRow(), { kind: "updates", id: "updates", title: "1 update", detail: "Kid Quotes", severity: "info", action: "Review", capabilityIds: ["kid-quotes"] });
    // Told, not taken: nothing updated by itself.
    assert.equal(t.platform.registry.getCapability("kid-quotes")!.activeVersion, 1);

    // Not now: the row goes; the update stays on the tool's page (the list), set aside.
    assert.equal((await http("/api/hub-updates/kid-quotes/not-now", "POST")).status, 200);
    assert.equal(await updatesRow(), undefined);
    assert.deepEqual((await http("/api/hub-updates")).json.map((u: any) => [u.capabilityId, u.notNow, u.offered]), [["kid-quotes", true, true]]);
    // Official Tools have a newer version again: the row is back.
    bump("Keeps who said it, by name");
    assert.deepEqual((await updatesRow())?.capabilityIds, ["kid-quotes"]);
    assert.equal((await http("/api/hub-updates")).json[0].notNow, false);

    // Not offered for this tool: out of the Inbox, whatever comes; its page turns them back on.
    assert.equal((await http("/api/hub-updates/kid-quotes/offered", "PUT", { offered: false })).status, 200);
    assert.equal(await updatesRow(), undefined);
    bump("Sorts by who said it");
    assert.equal(await updatesRow(), undefined);
    assert.deepEqual((await http("/api/hub-updates")).json.map((u: any) => [u.offered, u.line]), [[false, "Sorts by who said it"]]);
    assert.equal((await http("/api/hub-updates/kid-quotes/offered", "PUT", { offered: "no" })).status, 400);
    assert.equal((await http("/api/hub-updates/kid-quotes/offered", "PUT", { offered: true })).status, 200);
    assert.deepEqual((await updatesRow())?.capabilityIds, ["kid-quotes"]);

    const b = await http("/api/hub-updates/kid-quotes", "POST");
    assert.equal(b.status, 200, JSON.stringify(b.json));
    assert.equal((await t.platform.settle(b.json.buildId)).status, "promoted");
    assert.equal(t.platform.registry.getCapability("kid-quotes")!.activeVersion, 2);
    assert.deepEqual((await http("/api/hub-updates")).json, []);
    assert.equal(await updatesRow(), undefined);
    assert.equal((await http("/api/hub-updates/kid-quotes", "POST")).status, 409);
  });
});

/**
 * Official Tools as they were before their manifests moved to the app names (#997): capability.json, with
 * requires.capabilities, one Official version back. For the apps it's used on here the move changed nothing else
 * (Daily Brief's and Get started's pages changed too).
 */
const beforeAppNames = (shelf: ShelfTool[], ids: string[]): ShelfTool[] =>
  shelf.map((x) => {
    if (!ids.includes(x.id)) return x;
    const { "app.json": manifest, ...rest } = x.files;
    const { requires, ...m } = JSON.parse(text(manifest));
    const { apps, ...other } = requires ?? {};
    const old = { ...m, ...(requires ? { requires: { ...other, ...(apps ? { capabilities: apps } : {}) } } : {}) };
    const version = x.listing.version - 1;
    return { ...x, listing: { ...x.listing, version, versions: x.listing.versions.filter((v) => v.version <= version) }, files: { ...rest, "capability.json": bytes(JSON.stringify(old, null, 2)) } };
  });

describe("an Official App installed before its manifest was app.json (#997)", () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => (t = setup()));
  afterEach(() => t.cleanup());
  const old = beforeAppNames(SEEDS, ["running-log", "garmin"]);
  const install = async (shelf: ShelfTool[], id: string, name: string) => {
    const preview = await t.platform.hubStage(USER, shelf, id);
    const b = await t.platform.settle((await t.platform.installBundle(USER, preview.token, { name, sample: true })).buildId);
    assert.equal(b.status, "promoted", b.log.join("\n"));
    return b.capabilityId;
  };
  const runs = async (id: string) => ((await t.platform.invoke(USER, { capabilityId: id, operation: "list_runs", input: {} })).result as { runs: unknown[] }).runs.length;

  test("updates across the rename: offered, its data kept, its grants still given, stored as app.json", async () => {
    assert.ok(old.find((x) => x.id === "running-log")!.files["capability.json"] && !old.find((x) => x.id === "running-log")!.files["app.json"], "the old shelf has the old file");
    const garmin = await install(old, "garmin", "Garmin");
    const id = await install(old, "running-log", "Running Log");
    assert.ok((await t.platform.loadVersion(id, 1)).files["capability.json"], "stored under the old name, as a Hewn before 0.5.0 stored it");
    assert.deepEqual(t.platform.readiness(id).pendingGrants, ["capability:garmin/list_activities@1"], "it asks to call Garmin");
    t.platform.approveGrants(USER, id);
    assert.deepEqual(t.platform.readiness(id).pendingGrants, [], "its call to Garmin allowed");
    const before = await runs(id);
    assert.ok(before > 0, "its sample data");

    const n = SEEDS.find((x) => x.id === "running-log")!.listing.version;
    const [u] = t.platform.hubUpdates(USER, SEEDS).filter((x) => x.capabilityId === id);
    assert.deepEqual([u.from, u.to, u.official.from, u.official.to, u.line], [1, 2, n - 1, n, "The manifest file is now named app.json"]);
    const b = await t.platform.settle((await t.platform.hubUpdate(USER, SEEDS, id)).buildId);
    assert.equal(b.status, "promoted", b.log.join("\n"));
    assert.equal(t.platform.registry.getCapability(id)!.activeVersion, 2);
    const { files } = await t.platform.loadVersion(id, 2);
    assert.ok(files["app.json"] && !files["capability.json"], "the new version is stored as app.json alone");
    assert.equal(await runs(id), before, "its data stays");
    assert.deepEqual(t.platform.readiness(id).pendingGrants, [], "nothing asked again: the grant still counts");
    // Garmin, a connection with no apps it calls, updates the same way.
    assert.equal((await t.platform.settle((await t.platform.hubUpdate(USER, SEEDS, garmin)).buildId)).status, "promoted");
    assert.deepEqual(t.platform.hubUpdates(USER, SEEDS).filter((x) => [id, garmin].includes(x.capabilityId)), [], "both at Official Apps' version now");
  });

  test("one the owner changed stays theirs: not offered, and its manifest reads as it did", async () => {
    await install(old, "garmin", "Garmin");
    const id = await install(old, "running-log", "Our Runs");
    assert.deepEqual(t.platform.readiness(id).pendingGrants, ["capability:garmin/list_activities@1"]);
    t.platform.approveGrants(USER, id);
    const before = t.platform.activeManifest(id);
    assert.deepEqual(before.requires?.apps, [{ id: "garmin", operations: ["list_activities@1"], optional: true }], "read under the new name");
    const sample = text(old.find((x) => x.id === "running-log")!.files["sample/calls.json"]);
    const changed = await t.platform.settle((await t.platform.setSample(USER, id, JSON.stringify(JSON.parse(sample).slice(0, 1)))).buildId);
    assert.equal(changed.status, "promoted", changed.log.join("\n"));
    assert.deepEqual(t.platform.hubUpdates(USER, SEEDS).filter((u) => u.capabilityId === id), []);
    // The owner's change moved it to the new names (a change's workspace does), and its manifest reads as it did.
    assert.ok((await t.platform.loadVersion(id, 1)).files["capability.json"], "the version it came as is kept as it was");
    const { files } = await t.platform.loadVersion(id, 2);
    assert.ok(files["app.json"] && !files["capability.json"]);
    const after = t.platform.activeManifest(id);
    assert.deepEqual([after.requires, after.operations, after.name], [before.requires, before.operations, before.name]);
    assert.deepEqual(t.platform.readiness(id).pendingGrants, [], "its grant still counts");
  });
});
