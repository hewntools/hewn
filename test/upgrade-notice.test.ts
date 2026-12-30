// SPDX-License-Identifier: AGPL-3.0-or-later
// After an upgrade the Inbox has one quiet notice that names the version and links to the changelog, until the owner
// opens it or puts it away; a new Hewn has none.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { writeConfig } from "@hewntools/cli/config.ts";
import { VERSION } from "@hewntools/cli/supervisor/format.ts";
import { findBrowser, launchBrowser, PHONE } from "@hewntools/cli/visual.ts";
import { Registry, STORE_CREATED, STORE_MADE_BY } from "@hewntools/core/registry.ts";
import { nodeSql } from "@hewntools/test-host/sql.ts";
import { cmpVersion, GET_STARTED_ROW, releaseNotice, USAGE_ASKED } from "@hewntools/host-workerd/surface/web.ts";
import { readShelf } from "@hewntools/cli/shelf.ts";
import { FIXTURES, installFrom, installSeed, serve, setup } from "./helpers.ts";

const TOLD = "inbox:release-told";
type Need = { kind: string; id: string; title: string; detail: string; severity: string; action: string; askUsage?: boolean };

describe("the Inbox's notice after an upgrade", () => {
  let t: ReturnType<typeof setup>;
  let server: Awaited<ReturnType<typeof serve>>;
  let port: number;
  let cookie = "";
  const http = (path: string, method = "GET", send?: unknown) =>
    new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((res, rej) => {
      const r = request({ host: "127.0.0.1", port, path, method, headers: { host: `hewn.localhost:${port}`, "x-hewn-ui": "1", ...(send === undefined ? {} : { "content-type": "application/json" }), ...(cookie ? { cookie } : {}) } }, (m) => {
        let body = "";
        m.on("data", (d) => (body += d));
        m.on("end", () => res({ status: m.statusCode!, headers: m.headers, body }));
      });
      r.on("error", rej);
      r.end(send === undefined ? undefined : JSON.stringify(send));
    });
  const seen = (version?: string) => http("/api/inbox/release", "POST", version === undefined ? undefined : { version });
  const needs = async () => JSON.parse((await http("/api/inbox")).body).needs as Need[];
  const notice = async () => (await needs()).filter((n) => n.kind === "release");
  const told = () => t.platform.registry.getKv<string>(TOLD);

  beforeEach(async () => {
    t = setup();
    server = await serve(t.platform, t.home);
    port = (server.address() as AddressInfo).port;
    cookie = String((await http(`/auth?ticket=${t.platform.createWebTicket(USER)}`)).headers["set-cookie"]).split(";")[0];
  });
  afterEach(async () => {
    await new Promise((r) => server.close(r));
    t.cleanup();
  });

  test("a new Hewn has none: it starts told about the version it runs", async () => {
    assert.deepEqual(await notice(), []);
    assert.equal(told(), VERSION);
    // A tool later changes nothing: it was told already.
    await installSeed(t.platform);
    assert.deepEqual(await notice(), []);
  });

  test("a Hewn updated from before the mark (a store with no birth on it) gets one, for the version it runs, quiet and last; once told, none", async () => {
    await installSeed(t.platform);
    await installFrom(t.platform, join(FIXTURES, "secret-echo"));
    // Its store was made before stores were marked: as a Hewn updated to 0.4.14 from 0.4.13.
    (t.platform.registry as any).db.prepare("DELETE FROM platform_kv WHERE key = ?").run(STORE_CREATED);
    let asked = 0;
    const host = { version: async () => (asked++, "0.4.14") };
    assert.deepEqual(await releaseNotice(t.platform, host), [{ kind: "release", id: "0.4.14", title: "Hewn is updated to 0.4.14", detail: "What's new ›", severity: "info", action: "What's new ›" }]);
    assert.equal(told(), undefined, "not told until seen");
    assert.equal(asked, 1, "the version alone, asked of the host: no update check");
    t.platform.registry.setKv(TOLD, "0.4.14");
    assert.deepEqual(await releaseNotice(t.platform, host), []);
  });

  test("a store made fresh starts told, tools or not; a checkout ahead of the first version that says so (0.4.13) records quietly; a version that isn't one says nothing", async () => {
    await installSeed(t.platform);
    assert.deepEqual(await releaseNotice(t.platform, { version: async () => "0.4.14" }), [], "made on a version that marks its store");
    assert.equal(told(), "0.4.14");
    (t.platform.registry as any).db.prepare("DELETE FROM platform_kv WHERE key IN (?, ?)").run(STORE_CREATED, TOLD);
    assert.deepEqual(await releaseNotice(t.platform, { version: async () => "0.4.13" }), [], "a checkout of 0.4.13 with this code");
    assert.equal(told(), "0.4.13");
    assert.deepEqual(await releaseNotice(t.platform, { version: async () => "0.4.14" }), [{ kind: "release", id: "0.4.14", title: "Hewn is updated to 0.4.14", detail: "What's new ›", severity: "info", action: "What's new ›" }], "then the release: once");
    for (const v of ["unknown", "0.4", ""]) assert.deepEqual(await releaseNotice(t.platform, { version: async () => v }), [], v);
    assert.deepEqual(await releaseNotice(t.platform, { version: async () => Promise.reject(new Error("down")) }), []);
  });

  test("versions compare as releases do: a pre-release before its release, rc.1 before rc.2, a build suffix ignored, anything else not at all", () => {
    assert.ok(cmpVersion("0.4.14", "0.4.13")! > 0);
    assert.ok(cmpVersion("0.4.14-rc.1", "0.4.14")! < 0);
    assert.ok(cmpVersion("0.4.14-rc.2", "0.4.14-rc.1")! > 0);
    assert.ok(cmpVersion("0.4.14-rc.10", "0.4.14-rc.9")! > 0, "numbers as numbers");
    assert.ok(cmpVersion("0.4.14-beta", "0.4.14-alpha")! > 0);
    assert.ok(cmpVersion("0.4.14-rc.1.1", "0.4.14-rc.1")! > 0);
    assert.equal(cmpVersion("0.4.14+abc", "0.4.14"), 0);
    assert.equal(cmpVersion("v0.4.14", "0.4.14"), 0);
    assert.equal(cmpVersion("unknown", "0.4.14"), null);
    assert.equal(cmpVersion("0.4.14", "0.4"), null);
  });

  test("one notice, for the version it runs now, whenever that's newer than the one told; none for the same or an older", async () => {
    await installSeed(t.platform);
    t.platform.registry.setKv(TOLD, "0.4.12");
    assert.deepEqual((await notice()).map((n) => n.id), [VERSION], "two versions on, one notice, for the newest");
    t.platform.registry.setKv(TOLD, VERSION);
    assert.deepEqual(await notice(), []);
    t.platform.registry.setKv(TOLD, "99.0.0");
    assert.deepEqual(await notice(), [], "after a downgrade, nothing");
    // Seen from a page of the older version: the newer told version stays.
    assert.equal((await seen(VERSION)).status, 200);
    assert.equal(told(), "99.0.0", "never lowered");
  });

  test("the usage counts' question goes with the notice once, while it's unanswered: seen with it, a later upgrade doesn't ask; answered, or hosted, it isn't asked (#492)", async () => {
    await installSeed(t.platform);
    t.platform.registry.setKv(TOLD, "0.4.12");
    assert.equal((await notice())[0].askUsage, true, "unanswered: asked");
    // Seen without the question shown (an older page): still to be asked.
    await seen(VERSION);
    assert.equal(t.platform.registry.getKv(USAGE_ASKED), undefined);
    // The next upgrade's notice asks, and is seen with it: asked, answered or not.
    t.platform.registry.setKv(TOLD, "0.4.12");
    assert.equal((await notice())[0].askUsage, true);
    assert.equal((await http("/api/inbox/release", "POST", { version: VERSION, askedUsage: true })).status, 200);
    assert.equal(t.platform.registry.getKv(USAGE_ASKED), VERSION);
    assert.equal(told(), VERSION);
    // A later upgrade: its notice, without the question.
    t.platform.registry.setKv(TOLD, "0.4.12");
    assert.deepEqual((await notice()).map((n) => [n.id, n.askUsage]), [[VERSION, undefined]]);

    // One record for both places that ask (#492): the Inbox's ask is what Get started reads...
    (t.platform.registry as any).db.prepare("DELETE FROM platform_kv WHERE key = ?").run(USAGE_ASKED);
    assert.equal(JSON.parse((await http("/api/settings")).body).usageAsked, false);
    t.platform.registry.setKv(TOLD, "0.4.12");
    assert.equal((await http("/api/inbox/release", "POST", { version: VERSION, askedUsage: true })).status, 200);
    assert.equal(JSON.parse((await http("/api/settings")).body).usageAsked, true, "asked in the Inbox: Get started's step doesn't ask");
    // ...and Get started's ask (Hewn's own dialog, answered Not now) is what an update's notice reads.
    (t.platform.registry as any).db.prepare("DELETE FROM platform_kv WHERE key = ?").run(USAGE_ASKED);
    t.platform.registry.setKv(TOLD, "0.4.12");
    assert.equal((await notice())[0].askUsage, true);
    assert.equal((await http("/api/settings/usage-asked", "POST")).status, 200);
    assert.equal(t.platform.registry.getKv(USAGE_ASKED), "get-started");
    assert.equal((await notice())[0].askUsage, undefined, "asked in Get started: the next update's notice doesn't ask");
    assert.equal((await http("/api/inbox/release", "POST", { version: VERSION, askedUsage: true })).status, 200);
    assert.equal(t.platform.registry.getKv(USAGE_ASKED), "get-started", "the first ask is kept");

    // Answered (in Settings, say) before it was asked: not asked.
    (t.platform.registry as any).db.prepare("DELETE FROM platform_kv WHERE key = ?").run(USAGE_ASKED);
    t.platform.registry.setKv(TOLD, "0.4.12");
    assert.equal((await http("/api/settings", "PUT", { usageCounts: false })).status, 200);
    assert.equal((await notice())[0].askUsage, undefined, "a no is an answer");

    // A hosted Hewn sends none, so it isn't asked.
    const hosted = { version: async () => VERSION, settings: { read: async () => ({}) }, hosted: { signInUrl: "" } } as unknown as Parameters<typeof releaseNotice>[1];
    assert.deepEqual((await releaseNotice(t.platform, hosted)).map((n) => n.askUsage), [undefined]);
  });

  test("only the owner marks it seen", async () => {
    cookie = "";
    assert.equal((await seen(VERSION)).status, 401);
  });

  test("seen marks the version the Inbox showed: an upgrade while it was open still gets its notice; one newer than Hewn runs, or none named, marks nothing", async () => {
    await installSeed(t.platform);
    t.platform.registry.setKv(TOLD, "0.4.12");
    // The Inbox showed 0.4.13's notice; Hewn was upgraded (to VERSION) before it closed.
    assert.equal((await seen("0.4.13")).status, 200);
    assert.equal(told(), "0.4.13");
    assert.deepEqual((await notice()).map((n) => n.id), [VERSION], "the upgrade's own notice, not yet shown");
    for (const v of [undefined, "99.0.0", "unknown"]) {
      assert.equal((await seen(v)).status, 200);
      assert.equal(told(), "0.4.13", String(v));
    }
    await seen(VERSION);
    assert.deepEqual(await notice(), []);
  });

  test("a mark that can't be read shows the notice, and seeing it writes a good one", async () => {
    await installSeed(t.platform);
    for (const bad of ["not a version", 5, null, { v: 1 }]) {
      t.platform.registry.setKv(TOLD, bad);
      assert.deepEqual((await notice()).map((n) => n.id), [VERSION], JSON.stringify(bad));
      await seen(VERSION);
      assert.equal(told(), VERSION, JSON.stringify(bad));
      assert.deepEqual(await notice(), []);
    }
  });

  test("a Hewn whose Inbox never loaded before an upgrade still gets that upgrade's notice: its store says which version made it", async () => {
    await installSeed(t.platform);
    const del = (...keys: string[]) => (t.platform.registry as any).db.prepare(`DELETE FROM platform_kv WHERE key IN (${keys.map(() => "?").join(", ")})`).run(...keys);
    // Made on 0.4.16, never opened there: on 0.4.17, a notice.
    del(TOLD);
    t.platform.registry.setKv(STORE_MADE_BY, "0.4.16");
    assert.deepEqual((await releaseNotice(t.platform, { version: async () => "0.4.17" })).map((n) => n.id), ["0.4.17"]);
    assert.equal(told(), undefined, "not told until seen");
    // Still on the version that made it: none, and told quietly.
    assert.deepEqual(await releaseNotice(t.platform, { version: async () => "0.4.16" }), []);
    assert.equal(told(), "0.4.16");
    // A store marked with its date alone (made on 0.4.14 or 0.4.15), or with a version that isn't one: a new Hewn, as before.
    del(TOLD, STORE_MADE_BY);
    assert.deepEqual(await releaseNotice(t.platform, { version: async () => "0.4.17" }), []);
    assert.equal(told(), "0.4.17");
    del(TOLD);
    t.platform.registry.setKv(STORE_MADE_BY, "unknown");
    assert.deepEqual(await releaseNotice(t.platform, { version: async () => "0.4.17" }), []);
  });

  test("a store made here is marked with the version that made it; one made before the marks gets neither", () => {
    const dir = mkdtempSync(join(tmpdir(), "hewn-made-by-"));
    try {
      const fresh = new Registry(nodeSql(join(dir, "fresh.db")), "0.4.16");
      assert.equal(fresh.getKv(STORE_MADE_BY), "0.4.16");
      assert.ok(fresh.getKv(STORE_CREATED));
      assert.equal(new Registry(nodeSql(join(dir, "unknown.db"))).getKv(STORE_MADE_BY), undefined, "no version, no mark");
      // A store from before the marks (its capabilities table there already), opened by this version: no mark.
      const old = nodeSql(join(dir, "old.db"));
      old.exec(`CREATE TABLE capabilities (id TEXT PRIMARY KEY, name TEXT NOT NULL, purpose TEXT NOT NULL, active_version INTEGER, created_by TEXT NOT NULL, created_at TEXT NOT NULL)`);
      const opened = new Registry(old, "0.4.16");
      assert.equal(opened.getKv(STORE_MADE_BY), undefined);
      assert.equal(opened.getKv(STORE_CREATED), undefined);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the quiet rows come last among the items, after what needs the owner: the notice, then Get started's row on a Hewn updated from before 0.5.0", async () => {
    await installSeed(t.platform);
    t.platform.registry.setKv(TOLD, "0.4.12");
    const store = t.platform.agentStore;
    const reg = store.register({ client_name: "Probe Agent", redirect_uris: ["http://127.0.0.1:1/cb"], token_endpoint_auth_method: "none" }) as { client_id: string };
    store.startAuthorization({ client_id: reg.client_id, response_type: "code", code_challenge: "x".repeat(43), code_challenge_method: "S256", scope: "discover invoke" }, { via: "local", issuer: "https://j" });
    const kinds = (await needs()).map((n) => n.kind);
    const quiet = kinds.findIndex((k) => k === "release" || k === "get-started");
    assert.ok(kinds.includes("agent"), JSON.stringify(kinds));
    // Updated from 0.4.12, across 0.5.0: the notice and Get started's row, in that order, and nothing after them.
    assert.deepEqual(kinds.slice(quiet), ["release", "get-started"], JSON.stringify(kinds));
  });
  // In the web client: the badge counts it until the open Inbox has shown it; closing that Inbox is the owner told.
  const browser = process.platform === "darwin" ? findBrowser() : undefined;
  for (const screen of [{ name: "desktop", width: 1280, height: 800, mobile: false, scale: 1 }, PHONE]) {
    test(`in a browser (${screen.name}): the badge alone keeps it; the Inbox that showed it, once closed, doesn't bring it back`, { skip: !browser && "no Chromium-based browser on this machine" }, async () => {
      await installSeed(t.platform);
      t.platform.registry.setKv(TOLD, "0.4.12");
      // The badge counts this notice alone: no builder whose sign-in this machine's Claude Code could make a notice too.
      writeConfig(t.home, { builder: "codex", intake: "codex" });
      // Nor Get started's row, which an update from 0.4.12 across 0.5.0 brings: it counts on the badge too.
      t.platform.registry.setKv(GET_STARTED_ROW, false);
      const b = await launchBrowser(browser!);
      try {
        const page = await b.page(screen);
        const home = `http://hewn.localhost:${port}/`;
        await page.goto(`http://hewn.localhost:${port}/auth?ticket=${t.platform.createWebTicket(USER)}`, 2000);
        const badge = () => page.eval<string>(`(() => { const b = document.querySelector(".inbox-count"); return b && !b.hidden ? b.textContent : ""; })()`);
        const rows = () => page.eval<number>(`document.querySelectorAll(".release-row").length`);
        const click = (sel: string) => page.eval(`document.querySelector(${JSON.stringify(sel)}).click()`);
        const settle = (ms = 600) => new Promise((r) => setTimeout(r, ms));
        assert.equal(await badge(), "1", "it counts on the badge");
        // Never opened: a reload keeps it.
        await page.goto(home, 2000);
        assert.equal(await badge(), "1");
        assert.equal(told(), "0.4.12");
        // The Inbox shows it; nothing is told while it's open.
        await click(".inbox-btn");
        await settle();
        assert.equal(await rows(), 1);
        assert.equal(await page.eval<number>(`document.querySelectorAll(".release-row button").length`), 0, "no Put away");
        assert.equal(told(), "0.4.12");
        // Closed (the bell again; Escape and a click outside close it the same way): told, the badge drops.
        await click(".inbox-btn");
        await settle();
        assert.equal(told(), VERSION);
        assert.equal(await badge(), "");
        await page.goto(home, 2000);
        assert.equal(await badge(), "");
        await click(".inbox-btn");
        await settle();
        assert.equal(await rows(), 0, "gone after a reload");
        // Opening the row (the changelog, in a new tab) closes the Inbox, and that tells it too.
        t.platform.registry.setKv(TOLD, "0.4.12");
        await page.goto(home, 2000);
        await page.eval(`(window.open = (...a) => ((window.__opened = a), null), 0)`);
        await click(".inbox-btn");
        await settle();
        await click(".release-row");
        await settle();
        assert.match(await page.eval<string>(`String(window.__opened?.[0])`), /changelog#v/);
        assert.equal(told(), VERSION, "told by opening the row");
        assert.equal(await page.eval<boolean>(`!!document.querySelector(".inbox-panel")?.isConnected`), false, "the Inbox closed");
        // Leaving the page with the Inbox open tells it all the same.
        t.platform.registry.setKv(TOLD, "0.4.12");
        await page.goto(home, 2000);
        await click(".inbox-btn");
        await settle();
        assert.equal(await rows(), 1);
        // A new page load (not a hash change, which closes the Inbox first): only pagehide's request can tell it.
        await page.goto(`${home}?left=1`, 2000);
        for (let i = 0; i < 20 && told() !== VERSION; i++) await settle(100);
        assert.equal(told(), VERSION, "told by leaving the page");
        assert.deepEqual(page.errors, []);
      } finally {
        await b.close();
      }
    });
  }
  describe("Get started, after an update across 0.5.0", () => {
    const SEEDS = join(import.meta.dirname, "../seeds");
    const shelf = { tools: async () => ({ tools: readShelf(SEEDS).tools }), image: async () => undefined };
    const at = (version: string, withShelf = true) => ({ version: async () => version, ...(withShelf ? { shelf } : {}) });
    const items = (version: string, withShelf = true) => releaseNotice(t.platform, at(version, withShelf));
    const named = async (version: string, withShelf = true) => (await items(version, withShelf)).find((n) => n.kind === "get-started")?.getStarted;

    test("an updated Hewn with tools: under the notice, a row for Get started, with its tile, and nothing is installed", async () => {
      await installSeed(t.platform);
      t.platform.registry.setKv(TOLD, "0.4.17");
      const [release, n] = await releaseNotice(t.platform, at("0.5.0"));
      assert.deepEqual([release.kind, release.id, release.getStarted], ["release", "0.5.0", undefined]);
      assert.deepEqual([n.kind, n.title, n.action], ["get-started", "Get started is in Official Apps", "Add Get started ›"]);
      assert.deepEqual([n.getStarted?.id, n.getStarted?.name, typeof n.getStarted?.icon.hue], ["get-started", "Get started", "number"]);
      assert.ok(n.getStarted?.icon.glyph?.length, "its glyph, as Official Tools show it");
      assert.equal(t.platform.registry.getCapability("get-started"), undefined, "not installed by the notice");
      // Shown again (the Inbox opened twice before it closed): still named, still nothing installed.
      assert.ok(await named("0.5.0"));
      assert.equal(t.platform.registry.getCapability("get-started"), undefined);
    });

    test("a pre-release of 0.5.0 counts as 0.5.0; from before 0.4.14 (no version told) counts as before", async () => {
      await installSeed(t.platform);
      t.platform.registry.setKv(TOLD, "0.4.16");
      assert.ok(await named("0.5.0-rc.1"));
      (t.platform.registry as any).db.prepare("DELETE FROM platform_kv WHERE key IN (?, ?, ?)").run(TOLD, STORE_CREATED, STORE_MADE_BY);
      assert.ok(await named("0.5.0"));
    });

    test("not named: within 0.5.x, before 0.5.0, without Official Tools, or with Get started installed", async () => {
      await installSeed(t.platform);
      t.platform.registry.setKv(TOLD, "0.5.0");
      assert.equal(await named("0.5.1"), undefined, "told of 0.5.0 already");
      t.platform.registry.setKv(TOLD, "0.4.16");
      assert.equal(await named("0.4.17"), undefined, "an update that doesn't reach 0.5.0");
      assert.equal(await named("0.5.0", false), undefined, "no shelf here");
      await installFrom(t.platform, join(SEEDS, "get-started"));
      assert.equal(await named("0.5.0"), undefined, "it's installed");
      // Deleted: named again (Official Tools have it).
      await t.platform.archive(USER, "get-started");
      assert.ok(await named("0.5.0"));
    });

    test("the row stays once the notice is seen, until it's opened (only by the owner) or Get started is installed; deleted, it's back", async () => {
      await installSeed(t.platform);
      t.platform.registry.setKv(TOLD, "0.4.17");
      assert.deepEqual((await items("0.5.0")).map((n) => n.kind), ["release", "get-started"]);
      // What's new read first: the Inbox that showed the notice closed.
      t.platform.registry.setKv(TOLD, "0.5.0");
      assert.deepEqual((await items("0.5.0")).map((n) => n.kind), ["get-started"], "the row outlives the notice");
      assert.deepEqual((await items("0.5.1")).map((n) => n.kind), ["release", "get-started"], "and the next update's notice");
      t.platform.registry.setKv(TOLD, "0.5.1");
      await installFrom(t.platform, join(SEEDS, "get-started"));
      assert.equal(await named("0.5.1"), undefined, "installed");
      await t.platform.archive(USER, "get-started");
      assert.ok(await named("0.5.1"), "deleted: back, as Official Tools have it");
      const owner = cookie;
      cookie = "";
      assert.equal((await http("/api/inbox/get-started", "POST")).status, 401);
      assert.ok(await named("0.5.1"), "an agent's or a stranger's call doesn't take it away");
      cookie = owner;
      assert.equal((await http("/api/inbox/get-started", "POST")).status, 200);
      assert.equal(await named("0.5.1"), undefined, "opened: gone");
      assert.equal(await named("0.6.0"), undefined, "for good");
    });

    test("the notice's link: Get started's page in Official Tools installs it, and it opens with the steps", async () => {
      await installSeed(t.platform);
      const stage = JSON.parse((await http("/api/hub/get-started/stage", "POST")).body);
      assert.equal(stage.name, "Get started");
      const built = JSON.parse((await http(`/api/bundles/${stage.token}/install`, "POST", { name: stage.name, sample: false })).body);
      const b = await t.platform.settle(built.buildId);
      assert.equal(b.status, "promoted", b.log.join("\n"));
      assert.ok(t.platform.registry.getCapability("get-started")?.activeVersion);
      const caps = JSON.parse((await http("/api/capabilities")).body) as { id: string; getStarted?: boolean }[];
      assert.equal(caps.find((c) => c.id === "get-started")?.getStarted, true, "the release's own copy: it may ask Hewn");
    });
  });
});
