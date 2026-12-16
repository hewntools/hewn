// SPDX-License-Identifier: AGPL-3.0-or-later
// Quick changes (a new version with only the manifest changed: a model, a widget deleted, an Allow on a blocked site)
// claim their tool before they wait for anything: two started at once can't both build on one version, the second is
// refused as a change on its way, and one refused leaves no grant approved (hewn #306).
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import type { BuildView } from "@hewntools/core/platform.ts";
import { FIXTURES, installFrom, setup } from "./helpers.ts";

describe("two quick changes to one tool at once", () => {
  let t: ReturnType<typeof setup>;
  let dir: string;
  beforeEach(async () => {
    t = setup();
    // A tool with a widget that also declares a model tier (which its code doesn't call): every kind of quick change applies.
    dir = mkdtempSync(join(tmpdir(), "hewn-quick-"));
    cpSync(join(FIXTURES, "widget-counter"), dir, { recursive: true });
    const m = JSON.parse(readFileSync(join(dir, "capability.json"), "utf8"));
    m.requires = { model: { tier: "light" } };
    writeFileSync(join(dir, "capability.json"), JSON.stringify(m));
    await installFrom(t.platform, dir);
    t.platform.approveGrants(USER, "widget-counter");
    t.platform.noteBlockedSite("widget-counter", "a.example.com");
    t.platform.noteBlockedSite("widget-counter", "b.example.com");
  });
  afterEach(() => {
    t.cleanup();
    rmSync(dir, { recursive: true, force: true });
  });

  const id = "widget-counter";
  const changes = {
    model: () => t.platform.setCapabilityModel(USER, id, { tier: "strong" }),
    model2: () => t.platform.setCapabilityModel(USER, id, { tier: "standard" }),
    widget: () => t.platform.removeWidget(USER, id, "count"),
    allow: () => t.platform.allowSite(USER, id, "a.example.com"),
    allow2: () => t.platform.allowSite(USER, id, "b.example.com"),
    // The owner's own sample data: no builder either.
    sample: () => t.platform.setSample(USER, id, JSON.stringify([{ operation: "increment", input: {} }])),
  };
  /** Both started in the same tick: the first is on its way, the second refused. The first runs to its end (a version
   * without the widget fails this fixture's own widget test: it ends all the same). */
  const race = async (a: keyof typeof changes, b: keyof typeof changes) => {
    const [first, second] = await Promise.allSettled([changes[a](), changes[b]()]);
    assert.equal(first.status, "fulfilled", `${a}: ${String((first as PromiseRejectedResult).reason)}`);
    assert.equal(second.status, "rejected", `${b} wasn't refused`);
    assert.match(String((second as PromiseRejectedResult).reason), /is on its way/);
    return t.platform.settle((first as PromiseFulfilledResult<BuildView>).value.buildId);
  };
  const grants = () => t.platform.registry.grants(id);

  for (const [a, b] of [["model", "model2"], ["model", "allow"], ["allow", "model"], ["model", "widget"], ["widget", "model"], ["allow", "widget"], ["widget", "allow"], ["allow", "allow2"], ["sample", "model"], ["model", "sample"]] as const) {
    test(`${a} then ${b}: the second is refused as a change on its way`, async () => {
      await race(a, b);
    });
  }

  test("a model change refused, or one that never goes live, leaves its grant unapproved", async () => {
    assert.equal((await race("allow", "model")).status, "promoted");
    assert.ok(!grants().has("model:strong"), "refused: not approved");
    assert.ok(grants().has("host:a.example.com"), "the Allow that went live: approved");
    // One that went live: its grant came with it.
    const b = await changes.model();
    assert.ok(!grants().has("model:strong"), "not approved while its build runs");
    assert.equal((await t.platform.settle(b.buildId)).status, "promoted");
    assert.ok(grants().has("model:strong"));
    // A widget deletion that fails (this fixture's widget test) approves nothing either.
    const w = await changes.widget();
    assert.equal((await t.platform.settle(w.buildId)).status, "failed");
    assert.ok(t.platform.activeManifest(id).widgets?.length, "still live: the version before");
  });

  test("a quick change whose version can't be loaded ends failed, and doesn't hold up the next", async () => {
    const builds = (t.platform as any).d.builds;
    const load = builds.loadVersion;
    builds.loadVersion = async () => {
      throw new Error("version 1 of widget-counter failed its integrity check");
    };
    await assert.rejects(changes.model(), /failed its integrity check/);
    builds.loadVersion = load;
    const [recorded] = t.platform.registry.recentBuilds(1).map((b) => t.platform.registry.getBuild(b)!);
    assert.equal(recorded.status, "failed");
    assert.ok(!grants().has("model:strong"));
    // Nothing is on its way: the next quick change starts.
    const next = await changes.model();
    assert.equal((await t.platform.settle(next.buildId)).status, "promoted");
  });

  /** Starts a change with loading its version held, Stops its build meanwhile, then lets it go on. */
  const stopWhileOpening = async (change: keyof typeof changes) => {
    const builds = (t.platform as any).d.builds;
    const load = builds.loadVersion;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    builds.loadVersion = async (...a: unknown[]) => (await gate, load.apply(builds, a));
    try {
      const started = changes[change]();
      const [buildId] = t.platform.registry.recentBuilds(1);
      t.platform.cancelBuild(USER, buildId);
      release();
      const view = await started;
      assert.equal(view.status, "cancelled");
      assert.equal(t.platform.registry.getBuild(buildId)!.status, "cancelled");
    } finally {
      builds.loadVersion = load;
    }
  };

  test("stopped while it opens: it stays stopped, and nothing more starts", async () => {
    await stopWhileOpening("model");
    assert.ok(!grants().has("model:strong"));
  });

  const onHome = () => t.platform.homeLayout(USER).some((e: any) => e.type === "widget" && e.id === id && e.widget === "count");

  test("a widget leaves Home as its deletion goes live; one that fails leaves it there", async () => {
    t.platform.placeWidget(USER, { id, widget: "count", size: "small" });
    // This fixture's own widget test fails without the widget.
    const failed = await changes.widget();
    assert.ok(onHome(), "still on Home while its deletion is checked");
    assert.equal((await t.platform.settle(failed.buildId)).status, "failed");
    assert.ok(onHome(), "a failed deletion leaves it on Home");
    // One stopped after it started (while it's checked): still on Home.
    const stopped = await changes.widget();
    t.platform.cancelBuild(USER, stopped.buildId);
    assert.equal((await t.platform.settle(stopped.buildId)).status, "cancelled");
    assert.ok(onHome(), "a stopped deletion leaves it on Home");
    // A tool that keeps another widget: the deletion goes live, and the widget leaves Home with it.
    const plain = mkdtempSync(join(tmpdir(), "hewn-quick-"));
    try {
      cpSync(dir, plain, { recursive: true });
      // A second widget on the same operation: its test still runs once "count" is gone.
      const pm = JSON.parse(readFileSync(join(plain, "capability.json"), "utf8"));
      writeFileSync(join(plain, "capability.json"), JSON.stringify({ ...pm, id: "plain-counter", name: "Plain Counter", widgets: [...pm.widgets, { ...pm.widgets[0], name: "total", title: "Total" }] }));
      const other = (await installFrom(t.platform, plain, "Plain Counter")).capabilityId;
      t.platform.approveGrants(USER, other);
      t.platform.placeWidget(USER, { id: other, widget: "count", size: "small" });
      const placed = () => t.platform.homeLayout(USER).some((e: any) => e.type === "widget" && e.id === other);
      const live = await t.platform.removeWidget(USER, other, "count");
      assert.ok(placed(), "still on Home while its deletion is checked");
      assert.equal((await t.platform.settle(live.buildId)).status, "promoted");
      assert.ok(!placed(), "gone from Home with the version without it");
      assert.ok(onHome(), "the other tool's widget stays");
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });

  test("a widget deletion stopped while it opens leaves the widget on Home", async () => {
    t.platform.placeWidget(USER, { id, widget: "count", size: "small" });
    await stopWhileOpening("widget");
    assert.ok(t.platform.homeLayout(USER).some((e: any) => e.type === "widget" && e.id === id && e.widget === "count"));
  });

  test("sample data you write: stopped while it opens stays stopped; a version that can't be loaded ends failed", async () => {
    await stopWhileOpening("sample");
    const builds = (t.platform as any).d.builds;
    const load = builds.loadVersion;
    builds.loadVersion = async () => {
      throw new Error("version 1 of widget-counter failed its integrity check");
    };
    try {
      await assert.rejects(changes.sample(), /failed its integrity check/);
    } finally {
      builds.loadVersion = load;
    }
    const [buildId] = t.platform.registry.recentBuilds(1);
    assert.equal(t.platform.registry.getBuild(buildId)!.status, "failed");
    const next = await changes.sample();
    assert.equal((await t.platform.settle(next.buildId)).status, "promoted");
  });

  test("going live approves only what the new manifest asks for", async () => {
    // A quick change whose build carries a grant its manifest doesn't ask for: that one stays unapproved.
    const view = await (t.platform as any).d.builds.manifestOnlyModify(USER, id, (m: any) => (m.requires.model = { tier: "strong" }), "use strong", {
      approve: ["model:strong", "host:elsewhere.example"],
    });
    assert.equal((await t.platform.settle(view.buildId)).status, "promoted");
    assert.ok(grants().has("model:strong"));
    assert.ok(!grants().has("host:elsewhere.example"));
  });

  test("a failed quick change isn't retried: it says which change to make again", async () => {
    // A widget deletion that fails its checks (this fixture's widget test).
    const w = await changes.widget();
    assert.equal((await t.platform.settle(w.buildId)).status, "failed");
    await assert.rejects(t.platform.retryBuild(USER, w.buildId), /this deleted a widget; delete it again instead of retrying/);
    // A model change and an Allow whose version can't be loaded.
    const builds = (t.platform as any).d.builds;
    const load = builds.loadVersion;
    builds.loadVersion = async () => {
      throw new Error("version 1 of widget-counter failed its integrity check");
    };
    const failed: string[] = [];
    try {
      for (const change of ["model", "allow"] as const) {
        const before = new Set(t.platform.registry.recentBuilds(100));
        await assert.rejects(changes[change](), /integrity check/);
        failed.push(t.platform.registry.recentBuilds(100).find((b) => !before.has(b))!);
      }
    } finally {
      builds.loadVersion = load;
    }
    await assert.rejects(t.platform.retryBuild(USER, failed[0]), /this was a model replacement; replace the model again instead of retrying/);
    await assert.rejects(t.platform.retryBuild(USER, failed[1]), /this was Allow on a site; use Allow on its row again instead of retrying/);
  });

  test("a quick change that can't start leaves no workspace behind, failed or stopped meanwhile", async () => {
    const builds = (t.platform as any).d.builds;
    const load = builds.loadVersion;
    const remove = builds.workbench.remove;
    const removed: string[] = [];
    builds.workbench.remove = async (id: string) => (removed.push(id), remove.call(builds.workbench, id));
    let release!: () => void;
    // The build a change just recorded: the one not seen before (two can share a timestamp).
    const seen = new Set<string>(t.platform.registry.recentBuilds(100));
    const newest = () => {
      const fresh = t.platform.registry.recentBuilds(100).filter((b) => !seen.has(b));
      assert.equal(fresh.length, 1);
      seen.add(fresh[0]);
      return fresh[0];
    };
    try {
      for (const change of ["model", "sample"] as const) {
        // Fails: its version can't be loaded.
        builds.loadVersion = async () => {
          throw new Error("version 1 of widget-counter failed its integrity check");
        };
        await assert.rejects(changes[change](), /integrity check/);
        let buildId = newest();
        assert.equal(t.platform.registry.getBuild(buildId)!.status, "failed");
        assert.ok(removed.includes(buildId), `${change}: failed, its workspace removed`);
        // Stopped while it loads, then the load fails: it stays stopped, and its workspace goes too.
        const gate = new Promise<void>((r) => (release = r));
        builds.loadVersion = async () => {
          await gate;
          throw new Error("version 1 of widget-counter is missing from storage");
        };
        const started = changes[change]();
        buildId = newest();
        t.platform.cancelBuild(USER, buildId);
        release();
        await assert.rejects(started, /missing from storage/);
        assert.equal(t.platform.registry.getBuild(buildId)!.status, "cancelled");
        assert.ok(removed.includes(buildId), `${change}: stopped, its workspace removed`);
      }
    } finally {
      builds.loadVersion = load;
      builds.workbench.remove = remove;
    }
  });
});
