// SPDX-License-Identifier: AGPL-3.0-or-later
// A connection's health detail, one sentence a line (#1017): a "\n" in it starts a new line on its Info and in the tip of
// its status on Connections. A detail without one shows as it always has.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { findBrowser, launchBrowser } from "@hewntools/cli/visual.ts";
import { FIXTURES, installFrom, serve, setup } from "./helpers.ts";

const browser = findBrowser();
const TWO = "Open t.me/fixture_bot?start=K3X9 in Telegram and press Start.\nOnly a message with this code sets the chat that the Telegram connection sends to.";
const ONE = "Open t.me/fixture_bot?start=K3X9 in Telegram and press Start. Only a message with this code sets the chat that the Telegram connection sends to.";

/** Waits in the page until `expr` is truthy, and returns it. */
const until = (expr: string, ms = 10_000) => `new Promise((done, no) => {
  const end = Date.now() + ${ms};
  const look = () => { let v; try { v = ${expr}; } catch {} if (v) return done(v); if (Date.now() > end) return no(new Error("never: " + ${JSON.stringify(expr)})); setTimeout(look, 50); };
  look();
})`;

describe("a health detail, one sentence a line (#1017)", { skip: !browser && "no Chromium-based browser on this machine" }, () => {
  let t: ReturnType<typeof setup>;
  let server: Awaited<ReturnType<typeof serve>>;
  let root: string;
  let b: Awaited<ReturnType<typeof launchBrowser>>;
  let page: Awaited<ReturnType<Awaited<ReturnType<typeof launchBrowser>>["page"]>>;
  let port: number;

  /** A connection whose check fails with `detail`. */
  const connection = async (id: string, name: string, detail: string) => {
    const dir = join(root, id);
    cpSync(join(FIXTURES, "site-connection"), dir, { recursive: true });
    const m = JSON.parse(readFileSync(join(dir, "app.json"), "utf8"));
    writeFileSync(join(dir, "app.json"), JSON.stringify({ ...m, id, name }));
    const src = readFileSync(join(dir, "src", "index.ts"), "utf8");
    const from = `if (!ctx.secrets.API_KEY) return { status: "broken", detail: "no key" };`;
    assert.ok(src.includes(from), "the fixture's check");
    writeFileSync(join(dir, "src", "index.ts"), src.replace(from, `${from}\n    if (ctx.secrets.API_KEY === "pair") return { status: "broken", detail: ${JSON.stringify(detail)} };`));
    await installFrom(t.platform, dir);
    t.platform.setConfig(USER, id, "SITE_URL", "https://example.com");
    t.platform.approveGrants(USER, id);
    t.platform.setSecret(USER, id, "API_KEY", "pair");
  };

  before(async () => {
    t = setup();
    server = await serve(t.platform, t.home);
    port = (server.address() as AddressInfo).port;
    root = mkdtempSync(join(tmpdir(), "hewn-1017-"));
    await connection("two-lines", "Two Lines", TWO);
    await connection("one-line", "One Line", ONE);
    b = await launchBrowser(browser!);
    page = await b.page({ name: "desktop", width: 1280, height: 900, mobile: false, scale: 1 });
    await page.goto(`http://hewn.localhost:${port}/auth?ticket=${t.platform.createWebTicket(USER)}`, 2000);
  });
  after(async () => {
    await b?.close();
    await new Promise((r) => server.close(r));
    t.cleanup();
    rmSync(root, { recursive: true, force: true });
  });

  /** The health line's detail on Info: its lines as drawn, and its link. */
  const onInfo = async (id: string) => {
    await page.goto(`http://hewn.localhost:${port}/#/c/${id}`, 1500);
    return JSON.parse(
      await page.eval<string>(
        until(`(() => { const a = document.querySelector(".info-head a[href*='t.me']"); if (!a) return ""; const d = a.closest(".faint"); return JSON.stringify({ blocks: [...d.children].filter((c) => c.style.display === "block").map((c) => c.textContent), text: d.textContent, href: a.href }); })()`),
      ),
    );
  };

  test("on Info: each line of a detail with a \\n is a line of its own, the address in it still a link", async () => {
    assert.deepEqual(await onInfo("two-lines"), { blocks: TWO.split("\n"), text: TWO.replace("\n", ""), href: "https://t.me/fixture_bot?start=K3X9" });
  });

  test("on Info: a detail without one shows as before", async () => {
    assert.deepEqual(await onInfo("one-line"), { blocks: [], text: ONE, href: "https://t.me/fixture_bot?start=K3X9" });
  });

  test("on Connections: the tip of its status has the same lines, and a detail without a \\n as before", async () => {
    await page.goto(`http://hewn.localhost:${port}/#/connections`, 2000);
    const tip = (name: string) =>
      page.eval<string>(
        until(`(() => { const row = [...document.querySelectorAll(".account-px")].find((p) => p.closest("li, .card, a")?.textContent.includes(${JSON.stringify(name)})); const d = row?.querySelector(".account-px-tip .faint"); return d ? JSON.stringify({ blocks: [...d.children].filter((c) => c.style.display === "block").map((c) => c.textContent), text: d.textContent }) : ""; })()`),
      );
    assert.deepEqual(JSON.parse(await tip("Two Lines")), { blocks: TWO.split("\n"), text: TWO.replace("\n", "") });
    assert.deepEqual(JSON.parse(await tip("One Line")), { blocks: [], text: ONE });
    assert.deepEqual(page.errors, []);
  });
});
