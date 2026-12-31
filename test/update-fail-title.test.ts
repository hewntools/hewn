// SPDX-License-Identifier: AGPL-3.0-or-later
// An update's failure title in the web client: the app it names by glyph and name (capRef), on the build page and in Activity.

import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { findBrowser, launchBrowser } from "@hewntools/cli/visual.ts";
import { serve, setup } from "./helpers.ts";

const browser = process.platform === "darwin" ? findBrowser() : undefined;

describe("an update's failure title", { skip: !browser && "no Chromium-based browser on this machine" }, () => {
  let t: ReturnType<typeof setup>;
  let server: Awaited<ReturnType<typeof serve>>;
  before(async () => {
    t = setup();
    server = await serve(t.platform, t.home);
  });
  after(async () => {
    await new Promise((r) => server.close(r));
    t.cleanup();
  });

  test("names the app it waited for, or this one, by glyph and name; a connection as one; anything else as written", async () => {
    const port = (server.address() as AddressInfo).port;
    const b = await launchBrowser(browser!);
    try {
      const page = await b.page({ name: "desktop", width: 1280, height: 900, mobile: false, scale: 1 });
      await page.goto(`http://hewn.localhost:${port}/auth?ticket=${t.platform.createWebTicket(USER)}`, 2000);
      const seen = await page.eval<[string, number][]>(`(async () => {
        const { updateFailTitle } = await import("/kit.js");
        const github = { id: "github", name: "GitHub", kind: "connection" };
        const quotes = { id: "kid-quotes", name: "Kid Quotes" };
        const all = new Map([[github.id, github], [quotes.id, quotes]]);
        const read = (x) => { const s = document.createElement("span"); s.append(...[x].flat(Infinity).filter(Boolean)); const n = s.querySelectorAll(".cap-ref").length; s.querySelectorAll(".app-icon").forEach((i) => i.remove()); return [s.textContent, n]; };
        return [
          read(updateFailTitle("The update of the GitHub connection failed", all)),
          read(updateFailTitle("The update of Kid Quotes was stopped", all)),
          read(updateFailTitle("Kid Quotes changed while this update waited", all, quotes)),
          read(updateFailTitle("The GitHub connection changed while this update waited", all, github)),
          read(updateFailTitle("The update of Gone failed", all)),
          read(updateFailTitle("The update of the Kid Quotes connection failed", all)),
          read(updateFailTitle("Tests failed", all, quotes)),
        ];
      })()`);
      assert.deepEqual(seen, [
        ["The update of the GitHub connection failed", 1],
        ["The update of Kid Quotes was stopped", 1],
        ["Kid Quotes changed while this update waited", 1],
        ["The GitHub connection changed while this update waited", 1],
        ["The update of Gone failed", 0],
        ["The update of the Kid Quotes connection failed", 0],
        ["Tests failed", 0],
      ]);
      assert.deepEqual(page.errors, []);
    } finally {
      await b.close();
    }
  });
});
