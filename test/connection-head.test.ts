// SPDX-License-Identifier: AGPL-3.0-or-later
// A connection's page draws its head from what it lacks: one that lacks only its secret (not signed in yet) has no
// Set up button, and no stray "0" where the count of what else it lacks would be (hewn #294).
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { findBrowser, launchBrowser } from "@hewntools/cli/visual.ts";
import { FIXTURES, installFrom, serve, setup } from "./helpers.ts";

const browser = process.platform === "darwin" ? findBrowser() : undefined;
let t: ReturnType<typeof setup>;
let server: Awaited<ReturnType<typeof serve>>;

before(async () => {
  t = setup();
  server = await serve(t.platform, t.home);
  await installFrom(t.platform, join(FIXTURES, "site-connection"));
  t.platform.setConfig(USER, "site-connection", "SITE_URL", "https://example.com");
  t.platform.approveGrants(USER, "site-connection");
});
after(async () => {
  await new Promise((r) => server.close(r));
  t.cleanup();
});

test("a connection that lacks only its secret: what it lacks, as the head reads it", () => {
  const status = t.platform.readiness("site-connection");
  assert.equal(status.ready, false);
  assert.deepEqual(status.pendingGrants, []);
  assert.deepEqual(status.missingConfig ?? [], []);
});

test("in a browser: its head has no stray text, no 0", { skip: !browser && "no Chromium-based browser on this machine" }, async () => {
  const port = (server.address() as AddressInfo).port;
  const b = await launchBrowser(browser!);
  try {
    const page = await b.page({ name: "desktop", width: 1280, height: 800, mobile: false, scale: 1 });
    await page.goto(`http://hewn.localhost:${port}/auth?ticket=${t.platform.createWebTicket(USER)}`, 2000);
    await page.goto(`http://hewn.localhost:${port}/#/c/site-connection`, 2000);
    // The head's own text nodes (not its children's): a 0 there is the count drawn as text.
    const stray = await page.eval<string[]>(`[...document.querySelector(".info-head")?.childNodes ?? []].filter((n) => n.nodeType === 3 && n.textContent.trim()).map((n) => n.textContent)`);
    assert.deepEqual(stray, []);
    assert.ok(await page.eval<boolean>(`!!document.querySelector(".info-head h1")`), "the head was drawn");
    assert.deepEqual(page.errors, []);
  } finally {
    await b.close();
  }
});
