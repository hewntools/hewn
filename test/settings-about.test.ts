// SPDX-License-Identifier: AGPL-3.0-or-later
// Settings › General and About (#1012): the Docs button and the usage counts' switches are in General; About links to
// the repository on GitHub and to Hewn Feedback, which opens the app once it's installed, or its page in Official Apps.
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { findBrowser, launchBrowser, PHONE } from "@hewntools/cli/visual.ts";
import { nodeSurfaceHost } from "@hewntools/test-host/surface.ts";
import { startServer } from "@hewntools/test-host/server.ts";
import { serve, setup } from "./helpers.ts";

const browser = findBrowser();

/** The project's repository (links.js, REPO_URL). */
const REPO_URL = "https://github.com/hewntools/hewn";

for (const screen of [{ name: "desktop", width: 1280, height: 800, mobile: false, scale: 1 }, PHONE]) {
  test(`in a browser (${screen.name}): General has the Docs button and the usage counts, About links to GitHub and to Hewn Feedback`, { skip: !browser && "no Chromium-based browser on this machine" }, async () => {
    const t = setup();
    const server = await serve(t.platform, t.home);
    const port = (server.address() as AddressInfo).port;
    const origin = `http://hewn.localhost:${port}`;
    const api = async (path: string, init: { method?: string; body?: unknown } = {}) => {
      const res = await page.eval<string>(
        `fetch(${JSON.stringify(`/api${path}`)}, { method: ${JSON.stringify(init.method ?? "GET")}, headers: { "x-hewn-ui": "1", "content-type": "application/json" }, body: ${init.body === undefined ? "undefined" : JSON.stringify(JSON.stringify(init.body))} }).then(async (r) => JSON.stringify({ status: r.status, json: await r.json().catch(() => null) }))`,
      );
      return JSON.parse(res) as { status: number; json: any };
    };
    const b = await launchBrowser(browser!);
    const page = await b.page(screen);
    try {
      await page.goto(`${origin}/auth?ticket=${t.platform.createWebTicket(USER)}`, 2000);
      const settle = (ms = 500) => new Promise((r) => setTimeout(r, ms));
      const titles = () => page.eval<string[]>(`[...document.querySelectorAll(".settings-main .setting")].map((s) => s.querySelector(".grow > span")?.textContent ?? "")`);
      const row = (title: string) =>
        page.eval<string>(
          `(() => { const r = [...document.querySelectorAll(".settings-main .setting")].find((s) => s.querySelector(".grow > span")?.textContent === ${JSON.stringify(title)}); if (!r) return ""; const a = r.querySelector("a.btn, button"); return JSON.stringify({ sub: r.querySelector(".sub")?.textContent, on: r.querySelector("input.switch")?.checked, glyph: !!r.querySelector(".grow > span .cap-ref .app-icon"), action: a?.textContent, href: a?.getAttribute("href") ?? undefined, target: a?.getAttribute("target") ?? undefined }); })()`,
        );

      // General: the two switches, under the rest; the usage counts off until the owner turns them on.
      await page.goto(`${origin}/#/settings/general`, 2000);
      await settle();
      assert.deepEqual((await titles()).slice(-2), ["Docs button", "Send anonymous usage counts"]);
      assert.deepEqual(JSON.parse(await row("Docs button")), { sub: "The ? by the Inbox opens the docs.", on: true, glyph: false });
      const usage = JSON.parse(await row("Send anonymous usage counts"));
      assert.equal(usage.on, false);
      assert.equal(usage.sub, "The counts help decide what to build and fix.They're sent once a day as numbers alone.What Hewn sends ›");
      // The switch keeps its behaviour: on is saved.
      await page.eval(`document.querySelector('input.switch[aria-label="Send anonymous usage counts"]').click()`);
      await settle();
      assert.equal((await api("/settings")).json.usageCounts, true);
      assert.equal(JSON.parse(await row("Send anonymous usage counts")).on, true, "drawn again, on");

      // About: neither switch; the docs, GitHub and Hewn Feedback, before the shortcuts.
      await page.goto(`${origin}/#/settings/about`, 2000);
      await settle();
      const about = await titles();
      assert.ok(!about.includes("Docs button") && !about.includes("Send anonymous usage counts"), about.join(" | "));
      assert.deepEqual(about.slice(0, 5), ["Docs", "GitHub", "Hewn Feedback", "Keyboard shortcuts", "Check for new versions"]);
      assert.deepEqual(JSON.parse(await row("GitHub")), { sub: "The code, issues and releases.", glyph: true, action: "Open ↗", href: REPO_URL, target: "_blank" });
      // The GitHub mark on a grey tile, as the agents' tiles draw a brand, the size of the Hewn Feedback glyph (the owner, #1012);
      // its title line as tall as the Hewn Feedback one, its tile in line with it, its name at the weight of Docs.
      const mark = JSON.parse(
        await page.eval<string>(
          `(() => { const rows = [...document.querySelectorAll(".settings-main .setting")]; const at = (t) => rows.find((s) => s.querySelector(".grow > span")?.textContent === t); const gh = at("GitHub"), fb = at("Hewn Feedback"), docs = at("Docs"); const tile = gh.querySelector(".grow > span .app-icon"); const m = tile?.querySelector(".icon-mask.logo"); const cs = m && getComputedStyle(m); const fbTile = fb.querySelector(".grow > span .app-icon"); return JSON.stringify({ first: tile === tile?.parentElement.firstElementChild, w: tile?.getBoundingClientRect().width, image: cs && (cs.maskImage || cs.webkitMaskImage), weight: getComputedStyle(gh.querySelector(".grow > span")).fontWeight === getComputedStyle(docs.querySelector(".grow > span")).fontWeight, tall: Math.round(gh.querySelector(".grow > span").getBoundingClientRect().height) === Math.round(fb.querySelector(".grow > span").getBoundingClientRect().height), left: tile?.getBoundingClientRect().left === fbTile.getBoundingClientRect().left }); })()`,
        ),
      );
      assert.deepEqual({ ...mark, image: /\/logos\/github\.svg/.test(mark.image) }, { first: true, w: 20, image: true, weight: true, tall: true, left: true });
      assert.equal((await page.eval<string>(`fetch("/logos/github.svg").then((r) => r.status + " " + r.headers.get("content-type"))`)).split(";")[0], "200 image/svg+xml");
      // Not installed: its page in Official Apps, named with its glyph.
      assert.deepEqual(JSON.parse(await row("Hewn Feedback")), { sub: "Post feedback on Hewn as GitHub issues.", glyph: true, action: "Install it", href: "#/new/apps/hewn-feedback" });
      await page.eval(`[...document.querySelectorAll(".settings-main .setting a.btn")].find((a) => a.textContent === "Install it").click()`);
      await settle(1000);
      assert.equal(await page.eval<string>("location.hash"), "#/new/apps/hewn-feedback");

      // Installed (from Official Apps, under another name): Open opens the app.
      const preview = (await api("/hub/hewn-feedback/stage", { method: "POST" })).json;
      const installed = await api(`/bundles/${preview.token}/install`, { method: "POST", body: { name: "Feedback" } });
      const done = await t.platform.settle(installed.json.buildId);
      assert.equal(done.status, "promoted", done.log.join("\n"));
      const id = (await api("/hub/hewn-feedback")).json.installedAs;
      assert.ok(id, "installed");
      await api(`/capabilities/${id}/grants/approve`, { method: "POST" });
      await page.goto(`${origin}/#/settings/about`, 2000);
      await settle();
      const mine = (await api("/capabilities")).json.find((c: any) => c.id === id);
      assert.deepEqual(JSON.parse(await row(mine.name)), { sub: "Post feedback on Hewn as GitHub issues.", glyph: true, action: "Open" });
      await page.eval(`[...document.querySelectorAll(".settings-main .setting button")].find((b) => b.textContent === "Open").click()`);
      await settle(1000);
      assert.equal(await page.eval<string>("location.hash"), `#/app/${id}`);
      assert.deepEqual(page.errors, []);

      // Installed, and the list of apps doesn't load: still Open, never Install it; Open goes to its page.
      const activeBuilds = t.platform.activeBuilds;
      t.platform.activeBuilds = () => {
        throw new Error("the list fails");
      };
      try {
        await page.goto(`${origin}/#/settings/about`, 2000);
        await settle();
        assert.equal((await api("/capabilities")).status, 500, "the list fails");
        assert.deepEqual(JSON.parse(await row("Hewn Feedback")), { sub: "Post feedback on Hewn as GitHub issues.", glyph: true, action: "Open" });
        await page.eval(`[...document.querySelectorAll(".settings-main .setting button")].find((b) => b.textContent === "Open").click()`);
        await settle(1000);
        assert.equal(await page.eval<string>("location.hash"), `#/app/${id}`);
      } finally {
        t.platform.activeBuilds = activeBuilds;
      }
    } finally {
      await b.close();
      server.close();
    }
  });
}

test("in a browser: a hosted Hewn has the Docs button in General, and no usage counts in General or About, as before", { skip: !browser && "no Chromium-based browser on this machine" }, async () => {
  const t = setup();
  const server = await startServer(t.platform, 0, (port) => ({ ...nodeSurfaceHost(t.home, { port, log: () => {} }), hosted: {} }));
  const origin = `http://hewn.localhost:${(server.address() as AddressInfo).port}`;
  const b = await launchBrowser(browser!);
  try {
    const page = await b.page({ name: "desktop", width: 1280, height: 800, mobile: false, scale: 1 });
    await page.goto(`${origin}/auth?ticket=${t.platform.createWebTicket(USER)}`, 2000);
    const titles = () => page.eval<string[]>(`[...document.querySelectorAll(".settings-main .setting")].map((s) => s.querySelector(".grow > span")?.textContent ?? "")`);
    await page.goto(`${origin}/#/settings/general`, 2000);
    const general = await titles();
    assert.ok(general.includes("Docs button"), general.join(" | "));
    assert.ok(!general.includes("Send anonymous usage counts"), "hosted: never asked, never sent");
    await page.goto(`${origin}/#/settings/about`, 2000);
    const about = await titles();
    assert.ok(about.includes("GitHub") && about.includes("Hewn Feedback"), about.join(" | "));
    assert.ok(!about.includes("Send anonymous usage counts") && !about.includes("Check for new versions"), about.join(" | "));
    assert.deepEqual(page.errors, []);
  } finally {
    await b.close();
    server.close();
  }
});
