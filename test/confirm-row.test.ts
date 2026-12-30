// SPDX-License-Identifier: AGPL-3.0-or-later
// The sheet where the owner says yes to an agent's destructive call names the operation and its app as words with a
// space between them ("clear_done on ◎ Widget Taps"): the wrap rule for the Allow sheet's rows (#980) once took away
// the gap that spaces them.

import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { findBrowser, launchBrowser } from "@hewntools/cli/visual.ts";
import { FIXTURES, installFrom, serve, setup } from "./helpers.ts";

const browser = findBrowser();

describe("the confirmation sheet's row", { skip: !browser && "no Chromium-based browser on this machine" }, () => {
  let t: ReturnType<typeof setup>;
  let server: Awaited<ReturnType<typeof serve>>;
  before(async () => {
    t = setup();
    await installFrom(t.platform, join(FIXTURES, "widget-taps"));
    t.platform.approveGrants(USER, "widget-taps");
    server = await serve(t.platform, t.home);
  });
  after(async () => {
    await new Promise((r) => server.close(r));
    t.cleanup();
  });

  test("an agent's destructive call reads as words: the operation, on, then the app", async () => {
    t.platform.confirmWaitMs = 60_000;
    const call = t.platform.invoke(t.claude, { capabilityId: "widget-taps", operation: "clear_done", input: {} }).catch((e) => e);
    while (!t.platform.confirmations(USER).length) await new Promise((r) => setTimeout(r, 10));
    const port = (server.address() as AddressInfo).port;
    const b = await launchBrowser(browser!);
    try {
      const page = await b.page({ name: "desktop", width: 1280, height: 900, mobile: false, scale: 1 });
      await page.goto(`http://hewn.localhost:${port}/auth?ticket=${t.platform.createWebTicket(USER)}`, 2000);
      await page.goto(`http://hewn.localhost:${port}/#/`, 1000);
      await page.eval(`(async () => { const { confirmationSheet } = await import("/app/agents.js"); const { api } = await import("/kit.js"); confirmationSheet((await api("/confirmations"))[0]); })()`);
      // The space between the three is drawn (the row's gap), not written: measured on the page, each a few pixels apart.
      const gaps = await page.eval<number[]>(`new Promise((done) => { const look = () => { const row = document.querySelector(".request-rows .grow > .row.tight.wrap"); if (!row) return setTimeout(look, 50); const on = [...row.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim() === "on"); const r = document.createRange(); r.selectNodeContents(on); const [op, word, app] = [row.querySelector(".mono").getBoundingClientRect(), r.getBoundingClientRect(), row.querySelector(".cap-ref").getBoundingClientRect()]; done([Math.round(word.left - op.right), Math.round(app.left - word.right)]); }; look(); })`);
      assert.ok(gaps.every((g) => g >= 3), `clear_done, on and the app stand apart: ${JSON.stringify(gaps)}`);
      assert.deepEqual(page.errors, []);
    } finally {
      await b.close();
      for (const c of t.platform.confirmations(USER)) t.platform.decideConfirmation(USER, c.id, false);
      await call;
    }
  });
});
