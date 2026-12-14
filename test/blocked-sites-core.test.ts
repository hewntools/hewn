// SPDX-License-Identifier: AGPL-3.0-or-later
// The core of blocked sites: what's kept (per site, per day, at most so many a tool), and a site the owner allowed is
// kept across the tool's new versions. The workerd side (a live call's refusal reported, Allow reaching the site):
// blocked-sites.test.ts.
import assert from "node:assert/strict";
import { cpSync } from "node:fs";
import { afterEach, beforeEach, describe, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { join } from "node:path";
import { editJson, SEED, setup } from "./helpers.ts";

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

  test("a site the owner allowed stays through a change to the manifest alone, and goes with new code; nothing asks for it, so readiness doesn't change", async () => {
    t.platform.noteBlockedSite("running-log", "api.example.com");
    t.platform.allowSite(USER, "running-log", "api.example.com");
    assert.ok(t.platform.registry.grants("running-log").has("site:api.example.com"));
    assert.equal(t.platform.readiness("running-log").ready, true);
    assert.deepEqual(t.platform.blockedSites(USER, "running-log"), [], "allowed: not blocked");
    // The manifest alone (as a model replacement does): the same code, so the site stays.
    const quick = await (t.platform as any).d.builds.manifestOnlyModify(USER, "running-log", () => {}, "the same code");
    assert.equal((await t.platform.settle(quick.buildId)).status, "promoted");
    assert.ok(t.platform.registry.grants("running-log").has("site:api.example.com"), "kept: same code");
    // New code: the owner allowed the site for the code that tried it, not for this.
    const m = await t.build(() => t.platform.modify(USER, { capabilityId: "running-log", request: "add notes" }), () => {});
    assert.equal(m.status, "promoted");
    assert.ok(!t.platform.registry.grants("running-log").has("site:api.example.com"), "gone with new code");
    assert.ok(m.log.some((l) => /site api\.example\.com no longer allowed: v\d+ is new code/.test(l)), m.log.join("\n"));
    assert.equal(t.platform.readiness("running-log").ready, true, "nothing it asks for changed");
  });

  test("Allow takes one site on the public internet by name: never a pattern, an address or a name on the owner's own network", () => {
    for (const host of ["*", "*.example.com", "localhost", "printer.local", "nas", "db.internal", "127.0.0.1", "[::1]", "a…"]) assert.throws(() => t.platform.allowSite(USER, "running-log", host), /isn't/, host);
    t.platform.allowSite(USER, "running-log", "API.Example.com");
    assert.ok(t.platform.registry.grants("running-log").has("site:api.example.com"), "by name, lower case");
  });

  test("a site the owner allowed that a new version declares becomes that version's host grant: no new ask, one row", async () => {
    t.platform.allowSite(USER, "running-log", "api.example.com");
    const m = await t.build(
      () => t.platform.modify(USER, { capabilityId: "running-log", request: "fetch from api.example.com" }),
      (ws) => editJson(join(ws, "capability.json"), (c) => Object.assign(c, { requires: { ...(c.requires ?? {}), hosts: [...(c.requires?.hosts ?? []), "api.example.com"] } })),
    );
    assert.equal(m.status, "promoted", m.log.join("\n"));
    const grants = t.platform.registry.grants("running-log");
    assert.ok(grants.has("host:api.example.com"));
    assert.ok(!grants.has("site:api.example.com"));
    assert.equal(t.platform.readiness("running-log").ready, true, "not asked again");
    assert.deepEqual(t.platform.authorization("running-log").items.filter((i) => i.grant.endsWith("api.example.com")).map((i) => i.grant), ["host:api.example.com"]);
  });
});
