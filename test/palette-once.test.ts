// SPDX-License-Identifier: AGPL-3.0-or-later
// Search and commands opens once: a second ⌘K, or a second press of its button, while the first is still reading its
// items opens no second palette over it (#981).
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { findBrowser, launchBrowser } from "@hewntools/cli/visual.ts";
import { serve, setup } from "./helpers.ts";

const browser = findBrowser();

test("in a browser: two asks for the palette before its items are read open one palette", { skip: !browser && "no Chromium-based browser on this machine" }, async () => {
  const t = setup();
  const server = await serve(t.platform, t.home);
  const port = (server.address() as AddressInfo).port;
  const b = await launchBrowser(browser!);
  try {
    const page = await b.page({ name: "desktop", width: 1280, height: 800, mobile: false, scale: 1 });
    await page.goto(`http://hewn.localhost:${port}/auth?ticket=${t.platform.createWebTicket(USER)}`, 2000);
    await page.goto(`http://hewn.localhost:${port}/#/`, 2000);
    const settle = (ms = 800) => new Promise((r) => setTimeout(r, ms));
    const open = () => page.eval<number>(`document.querySelectorAll("dialog.palette").length`);
    // Its button pressed twice at once: both asks start before the first has read its items.
    await page.eval(`(() => { const b = document.querySelector(".palette-btn"); b.click(); b.click(); })()`);
    await settle();
    assert.equal(await open(), 1);
    // Closed, it opens again.
    await page.eval(`document.querySelector("dialog.palette").close()`);
    await settle(300);
    await page.eval(`document.querySelector(".palette-btn").click()`);
    await settle();
    assert.equal(await page.eval<number>(`document.querySelectorAll("dialog.palette[open]").length`), 1);
  } finally {
    await b.close();
    server.close();
  }
});
