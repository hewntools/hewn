// SPDX-License-Identifier: AGPL-3.0-or-later
// After an upgrade the Inbox has one quiet notice that names the version and links to the changelog, until the owner
// opens it or puts it away; a new Hewn has none.
import assert from "node:assert/strict";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { writeConfig } from "@hewntools/cli/config.ts";
import { VERSION } from "@hewntools/cli/supervisor/format.ts";
import { findBrowser, launchBrowser, PHONE } from "@hewntools/cli/visual.ts";
import { STORE_CREATED } from "@hewntools/core/registry.ts";
import { cmpVersion, releaseNotice } from "@hewntools/host-workerd/surface/web.ts";
import { FIXTURES, installFrom, installSeed, serve, setup } from "./helpers.ts";

const TOLD = "inbox:release-told";
type Need = { kind: string; id: string; title: string; detail: string; severity: string; action: string };

describe("the Inbox's notice after an upgrade", () => {
  let t: ReturnType<typeof setup>;
  let server: Awaited<ReturnType<typeof serve>>;
  let port: number;
  let cookie = "";
  const http = (path: string, method = "GET") =>
    new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((res, rej) => {
      const r = request({ host: "127.0.0.1", port, path, method, headers: { host: `hewn.localhost:${port}`, "x-hewn-ui": "1", ...(cookie ? { cookie } : {}) } }, (m) => {
        let body = "";
        m.on("data", (d) => (body += d));
        m.on("end", () => res({ status: m.statusCode!, headers: m.headers, body }));
      });
      r.on("error", rej);
      r.end();
    });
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
    assert.equal((await http("/api/inbox/release", "POST")).status, 200);
    assert.equal(told(), "99.0.0", "never lowered");
  });

  test("only the owner marks it seen", async () => {
    cookie = "";
    assert.equal((await http("/api/inbox/release", "POST")).status, 401);
  });
  // In the web client: the badge counts it until the open Inbox has shown it; closing that Inbox is the owner told.
  const browser = process.platform === "darwin" ? findBrowser() : undefined;
  for (const screen of [{ name: "desktop", width: 1280, height: 800, mobile: false, scale: 1 }, PHONE]) {
    test(`in a browser (${screen.name}): the badge alone keeps it; the Inbox that showed it, once closed, doesn't bring it back`, { skip: !browser && "no Chromium-based browser on this machine" }, async () => {
      await installSeed(t.platform);
      t.platform.registry.setKv(TOLD, "0.4.12");
      // The badge counts this notice alone: no builder whose sign-in this machine's Claude Code could make a notice too.
      writeConfig(t.home, { builder: "codex", intake: "codex" });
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
        assert.deepEqual(page.errors, []);
      } finally {
        await b.close();
      }
    });
  }
});
