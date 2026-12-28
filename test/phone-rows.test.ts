// SPDX-License-Identifier: AGPL-3.0-or-later
// Rows on a phone that once ran past their edge or out of line: a long app name in the Inbox's Recent (#939), and a
// call with two tags in a Request's tag column (#930).

import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { findBrowser, launchBrowser } from "@hewntools/cli/visual.ts";
import { installFrom, serve, setup } from "./helpers.ts";

const browser = process.platform === "darwin" ? findBrowser() : undefined;
const PHONE = { name: "phone", width: 390, height: 844, mobile: true, scale: 2 } as const;

describe("rows on a phone", { skip: !browser && "no Chromium-based browser on this machine" }, () => {
  let t: ReturnType<typeof setup>;
  let server: Awaited<ReturnType<typeof serve>>;
  before(async () => {
    t = setup();
    await installFrom(t.platform, resolve(import.meta.dirname, "../seeds/aurora-watch"));
    t.platform.rename(USER, "aurora-watch", "Aurora Watch for the Whole Family Cabin Trip");
    t.platform.approveGrants(USER, "aurora-watch");
    server = await serve(t.platform, t.home);
  });
  after(async () => {
    await new Promise((r) => server.close(r));
    t.cleanup();
  });

  test("a long app name in a Recent grant row wraps inside the row; two tags stack, and every name starts in one place", async () => {
    const port = (server.address() as AddressInfo).port;
    const b = await launchBrowser(browser!);
    try {
      const page = await b.page(PHONE);
      await page.goto(`http://hewn.localhost:${port}/auth?ticket=${t.platform.createWebTicket(USER)}`, 2000);
      await page.goto(`http://hewn.localhost:${port}/#/`, 1000);
      await page.eval(`document.querySelector(".inbox-btn").click()`);
      const past = await page.eval<string[]>(`new Promise((done) => { const look = () => { const li = [...document.querySelectorAll(".inbox-recent li")].find((x) => x.textContent.includes("You allowed")); if (!li) return setTimeout(look, 50); const r = li.getBoundingClientRect(); done([...li.querySelectorAll("*")].filter((x) => x.getBoundingClientRect().right > r.right + 1 || x.scrollWidth > x.clientWidth + 1).map((x) => x.className || x.tagName)); }; look(); })`);
      assert.deepEqual(past, [], "nothing in the row runs past it");
      const cols = await page.eval<number[][]>(`(async () => {
        const k = await import("/kit.js");
        const card = k.h("div", { class: "card pending-card", id: "probe" }, k.requestRows([
          { pill: [k.kindTag("destructive", "danger"), k.hitlTag({ start: true })], main: "Delete every entry in the list" },
          { pill: k.kindTag("write"), main: "Add an entry to the list" },
          { pill: k.kindTag("read"), main: "List the entries" },
        ]));
        document.body.append(card);
        await new Promise((r) => requestAnimationFrame(r));
        return [...card.querySelectorAll(".pill-col")].map((c) => [Math.round(c.getBoundingClientRect().width), Math.round(c.nextElementSibling.getBoundingClientRect().left)]);
      })()`);
      assert.equal(new Set(cols.map((c) => c[0])).size, 1, `one column width: ${JSON.stringify(cols)}`);
      assert.equal(new Set(cols.map((c) => c[1])).size, 1, `every name starts in one place: ${JSON.stringify(cols)}`);
      assert.deepEqual(page.errors, []);
    } finally {
      await b.close();
    }
  });
});
