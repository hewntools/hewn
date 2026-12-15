// SPDX-License-Identifier: AGPL-3.0-or-later
// The core of blocked sites: what's kept (per site, per day, at most so many a tool), and Allow, a new version that
// declares the site. The workerd side (a live call's refusal reported, Allow reaching the site):
// blocked-sites.test.ts.
import assert from "node:assert/strict";
import { cpSync } from "node:fs";
import { afterEach, beforeEach, describe, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { SEED, setup } from "./helpers.ts";

const seed = (ws: string) => cpSync(SEED, ws, { recursive: true });

describe("blocked sites, in the core", () => {
  let t: ReturnType<typeof setup>;
  beforeEach(async () => {
    t = setup();
    const b = await t.build(() => t.platform.create(USER, { name: "Running Log", purpose: "runs", requirements: "record runs" }), seed);
    assert.equal(b.status, "promoted");
  });
  afterEach(() => t.cleanup());

  test("counted per day, starting again on a new one; a new site past the limit takes the place of the one tried longest ago, one not ignored first", () => {
    const r = t.platform.registry;
    r.noteBlockedSite("running-log", "a.example", "2026-12-13", 2);
    r.noteBlockedSite("running-log", "a.example", "2026-12-13", 2);
    assert.deepEqual(r.blockedSites("running-log").map((s) => [s.host, s.day, s.count]), [["a.example", "2026-12-13", 2]]);
    r.noteBlockedSite("running-log", "a.example", "2026-12-14", 2);
    assert.deepEqual(r.blockedSites("running-log").map((s) => [s.host, s.day, s.count]), [["a.example", "2026-12-14", 1]], "a new day counts from one");
    // Older than today: shown with no count for today.
    r.noteBlockedSite("running-log", "b.example", "2000-01-01", 2);
    assert.equal(t.platform.blockedSites(USER, "running-log").find((s) => s.host === "b.example")?.today, 0);
    // Two kept. The ignored one, tried longest ago, stays put away: the other gives way.
    r.dropBlockedSite("running-log", "a.example", true);
    const lastAt = (host: string, at: string) => (r as any).db.prepare("UPDATE blocked_sites SET last_at = ? WHERE capability_id = 'running-log' AND host = ?").run(at, host);
    const kept = () => (r as any).db.prepare("SELECT host FROM blocked_sites WHERE capability_id = 'running-log' ORDER BY host").all().map((x: { host: string }) => x.host);
    lastAt("a.example", "2026-01-01T00:00:00.000Z");
    r.noteBlockedSite("running-log", "c.example", "2026-12-14", 2);
    assert.deepEqual(kept(), ["a.example", "c.example"], "b went, not the ignored a");
    assert.deepEqual(r.blockedSites("running-log").map((s) => s.host), ["c.example"]);
    // All ignored: then the one tried longest ago goes.
    r.dropBlockedSite("running-log", "c.example", true);
    r.noteBlockedSite("running-log", "d.example", "2026-12-14", 2);
    assert.deepEqual(kept(), ["c.example", "d.example"]);
  });

  test("Allow saves a version that declares the site, its ask approved; later versions keep it as any declared host; not while a change is on its way", async () => {
    t.platform.noteBlockedSite("running-log", "api.example.com");
    const before = t.platform.registry.getCapability("running-log")!.activeVersion!;
    const started = await t.platform.allowSite(USER, "running-log", "api.example.com");
    const version = (await t.platform.settle(started.buildId)).resultVersion!;
    assert.equal(version, before + 1);
    assert.deepEqual(t.platform.registry.getVersion("running-log", version)!.manifest.requires?.hosts, ["api.example.com"]);
    assert.ok(t.platform.registry.grants("running-log").has("host:api.example.com"), "its ask approved: the owner's own Allow");
    assert.equal(t.platform.readiness("running-log").ready, true);
    assert.deepEqual(t.platform.blockedSites(USER, "running-log"), [], "allowed: not blocked");
    // Its history says what it was.
    const build = t.platform.registry.recentBuilds(5).map((id) => t.platform.registry.getBuild(id)!).find((b) => b.resultVersion === version)!;
    assert.match(String((build.request as { request?: string }).request), /^Allow api\.example\.com \(it tried to reach it and Hewn blocked it\)$/);
    // A change with new code builds on that version: the host stays, declared and approved.
    const m = await t.build(() => t.platform.modify(USER, { capabilityId: "running-log", request: "add notes" }), () => {});
    assert.equal(m.status, "promoted");
    assert.deepEqual(t.platform.registry.getVersion("running-log", m.resultVersion!)!.manifest.requires?.hosts, ["api.example.com"]);
    assert.ok(t.platform.registry.grants("running-log").has("host:api.example.com"));
    // While a change is on its way, Allow waits for it: one built on the version before would go live without the host.
    t.queue(() => new Promise((r) => setTimeout(r, 300)));
    t.platform.noteBlockedSite("running-log", "other.example.com");
    const going = await t.platform.modify(USER, { capabilityId: "running-log", request: "slow" });
    await assert.rejects(t.platform.allowSite(USER, "running-log", "other.example.com"), /a change to running-log is on its way/);
    await t.platform.settle(going.buildId);
  });

  test("two Allows at once: the second is refused as a change on its way, not left to fail as it goes live", async () => {
    t.platform.noteBlockedSite("running-log", "a.example.com");
    t.platform.noteBlockedSite("running-log", "b.example.com");
    const both = await Promise.allSettled([t.platform.allowSite(USER, "running-log", "a.example.com"), t.platform.allowSite(USER, "running-log", "b.example.com")]);
    const refused = both.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
    assert.equal(refused.length, 1, JSON.stringify(both.map((r) => r.status)));
    assert.match(String(refused[0].reason), /is on its way/);
    const started = both.find((r) => r.status === "fulfilled") as PromiseFulfilledResult<{ buildId: string }>;
    assert.equal((await t.platform.settle(started.value.buildId)).status, "promoted");
  });

  test("Ignore on a tool that doesn't exist says so", () => {
    assert.throws(() => t.platform.ignoreSite(USER, "no-such-tool", "a.example.com"), /no tool no-such-tool/);
  });

  test("Allow takes one site on the public internet by name: never a pattern, an address or a name on the owner's own network", async () => {
    for (const host of ["*", "*.example.com", "localhost", "printer.local", "nas", "db.internal", "127.0.0.1", "[::1]", "a…"]) await assert.rejects(t.platform.allowSite(USER, "running-log", host), /isn't/, host);
    // Only a site it tried: Allow isn't a way to add any host.
    await assert.rejects(t.platform.allowSite(USER, "running-log", "api.example.com"), /hasn't tried to reach api\.example\.com/);
    t.platform.noteBlockedSite("running-log", "api.example.com");
    await t.platform.settle((await t.platform.allowSite(USER, "running-log", "API.Example.com")).buildId);
    assert.ok(t.platform.registry.grants("running-log").has("host:api.example.com"), "by name, lower case");
    // Reachable already (allowed, or declared since): nothing to allow, even with its row still kept.
    t.platform.registry.noteBlockedSite("running-log", "api.example.com", "2026-12-14", 20);
    await assert.rejects(t.platform.allowSite(USER, "running-log", "api.example.com"), /can reach api\.example\.com already/);
  });

  test("an Allow's host is approved only as its version goes live, so one that never comes (a failed build, a restart) leaves none; a failed one's retry says to use Allow again", async () => {
    const asked = () => t.platform.registry.grants("running-log").has("host:api.example.com");
    t.platform.noteBlockedSite("running-log", "api.example.com");
    const b = await (t.platform as any).d.builds.siteOnlyModify(USER, "running-log", "api.example.com");
    assert.ok(!asked(), "not approved while its build runs");
    assert.equal((await t.platform.settle(b.buildId)).status, "promoted");
    assert.ok(asked(), "approved as it went live");
    assert.equal(t.platform.readiness("running-log").ready, true);
    // A failed Allow build: its retry says to use Allow again.
    const failed = "b-allow-failed";
    t.platform.registry.insertBuild({ id: failed, capabilityId: "running-log", kind: "modify", request: { capabilityId: "running-log", request: "Allow x.example.com (it tried to reach it and Hewn blocked it)", manifestOnly: true, site: "x.example.com" } as any, requestedBy: USER.id, baseVersion: 1, builder: "keep" });
    t.platform.registry.updateBuild(failed, { status: "failed" });
    await assert.rejects(t.platform.retryBuild(USER, failed), /this was Allow on a site; use Allow on its row again/);
    assert.ok(!t.platform.registry.grants("running-log").has("host:x.example.com"));
    // An archived tool.
    t.platform.noteBlockedSite("running-log", "y.example.com");
    t.platform.archive(USER, "running-log");
    await assert.rejects(t.platform.allowSite(USER, "running-log", "y.example.com"), /not active|no tool/);
    assert.ok(!t.platform.registry.grants("running-log").has("host:y.example.com"));
  });
});
