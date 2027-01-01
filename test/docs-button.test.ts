// SPDX-License-Identifier: AGPL-3.0-or-later
// The Docs button: a ? by the Inbox. Its first press opens a menu (Go to Docs, Hide this button); after Go to Docs a
// press opens the docs at once. Settings › General shows or hides it, and the palette finds Documentation.
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { findBrowser, launchBrowser, PHONE } from "@hewntools/cli/visual.ts";
import { serve, setup } from "./helpers.ts";

const browser = findBrowser();

/** The docs, on the project's docs site (links.js, DOCS_URL). */
const DOCS_URL = "https://docs.hewn.tools/";

for (const screen of [{ name: "desktop", width: 1280, height: 800, mobile: false, scale: 1 }, PHONE]) {
  test(`in a browser (${screen.name}): the ? by the Inbox, its menu once, Settings › General, the palette`, { skip: !browser && "no Chromium-based browser on this machine" }, async () => {
    const t = setup();
    const server = await serve(t.platform, t.home);
    const port = (server.address() as AddressInfo).port;
    const b = await launchBrowser(browser!);
    try {
      const page = await b.page(screen);
      const home = `http://hewn.localhost:${port}/#/`;
      await page.goto(`http://hewn.localhost:${port}/auth?ticket=${t.platform.createWebTicket(USER)}`, 2000);
      await page.goto(home, 2000);
      const settle = (ms = 500) => new Promise((r) => setTimeout(r, ms));
      const click = (sel: string) => page.eval(`document.querySelector(${JSON.stringify(sel)}).click()`);
      const lines = () => page.eval<string[]>(`[...document.querySelectorAll(".menu.context > *")].map((e) => e.textContent.trim())`);
      const opened = () => page.eval<string>(`JSON.stringify(window.__opened ?? null)`);
      const shown = () => page.eval<boolean>(`(() => { const b = document.querySelector(".docs-btn"); return !!b && !b.hidden && b.getBoundingClientRect().width > 0; })()`);
      const stub = () => page.eval(`(window.open = (...a) => ((window.__opened = a), null), 0)`);
      await stub();

      // By the Inbox, just before it, on a phone too.
      assert.equal(await shown(), true, "the ? shows");
      assert.equal(await page.eval<string>(`document.querySelector(".docs-btn").nextElementSibling.className`), "inbox-btn");
      assert.equal(await page.eval<string>(`document.querySelector(".docs-btn").getAttribute("aria-label")`), "Docs");

      // The first press: the menu, and nothing opened.
      await click(".docs-btn");
      await settle();
      assert.deepEqual(await lines(), ["Go to Docs ↗", "Hide this button", "Go to Settings › General to show it again."]);
      assert.equal(await opened(), "null");
      // Hide this button hides it; Settings › General has it off, and on again shows it.
      await page.eval(`[...document.querySelectorAll(".menu.context button")].find((b) => b.textContent === "Hide this button").click()`);
      await settle();
      assert.equal(await shown(), false, "hidden");
      await page.goto(home, 2000);
      assert.equal(await shown(), false, "hidden after a reload");
      await page.goto(`http://hewn.localhost:${port}/#/settings/about`, 2000);
      const row = (title: string) =>
        page.eval<string>(`(() => { const r = [...document.querySelectorAll(".setting")].find((s) => s.querySelector(".grow > span")?.textContent === ${JSON.stringify(title)}); return r ? JSON.stringify({ sub: r.querySelector(".sub")?.textContent, on: r.querySelector("input.switch")?.checked, open: r.querySelector("a")?.textContent, href: r.querySelector("a")?.href }) : "" })()`);
      // The docs stay in About; their button's switch is in General (#1012).
      assert.deepEqual(JSON.parse(await row("Docs")), { sub: "How every part of Hewn works.", open: "Open ↗", href: DOCS_URL });
      assert.equal(await row("Docs button"), "", "not in About");
      await page.goto(`http://hewn.localhost:${port}/#/settings/general`, 2000);
      assert.deepEqual(JSON.parse(await row("Docs button")), { sub: "The ? by the Inbox opens the docs.", on: false });
      await page.eval(`document.querySelector('input.switch[aria-label="Docs button"]').click()`);
      await settle();
      assert.equal(await shown(), true, "the switch shows it again");
      assert.equal(JSON.parse(await row("Docs button")).on, true);
      // Hidden from its menu while General is open (the page the note sends the owner to): the switch follows, so its
      // first press shows the button again.
      await click(".docs-btn");
      await settle();
      await page.eval(`[...document.querySelectorAll(".menu.context button")].find((b) => b.textContent === "Hide this button").click()`);
      await settle();
      assert.equal(await shown(), false);
      assert.equal(JSON.parse(await row("Docs button")).on, false, "the switch is off once the menu hid the button");
      await page.eval(`document.querySelector('input.switch[aria-label="Docs button"]').click()`);
      await settle();
      assert.equal(await shown(), true, "one press of the switch shows it");

      // Go to Docs opens the docs in a new tab; from then on a press goes there, with no menu.
      await page.goto(home, 2000);
      await stub();
      await click(".docs-btn");
      await settle();
      await page.eval(`[...document.querySelectorAll(".menu.context button")].find((b) => b.textContent === "Go to Docs ↗").click()`);
      await settle();
      assert.deepEqual(JSON.parse(await opened()), [DOCS_URL, "_blank", "noopener"]);
      await page.goto(home, 2000);
      await stub();
      await click(".docs-btn");
      await settle();
      assert.deepEqual(await lines(), [], "no menu once Go to Docs was chosen");
      assert.deepEqual(JSON.parse(await opened()), [DOCS_URL, "_blank", "noopener"]);

      // The palette: "doc" finds Documentation ↗, which opens the docs.
      await stub();
      await click(".palette-btn");
      await settle();
      await page.eval(`(() => { const i = document.querySelector(".palette-input"); i.value = "doc"; i.dispatchEvent(new Event("input")); })()`);
      await settle(300);
      const items = await page.eval<string[]>(`[...document.querySelectorAll(".palette-item")].map((e) => e.textContent.trim())`);
      assert.ok(items.includes("Documentation ↗"), items.join(" | "));
      await page.eval(`[...document.querySelectorAll(".palette-item")].find((e) => e.textContent.trim() === "Documentation ↗").click()`);
      await settle();
      assert.deepEqual(JSON.parse(await opened()), [DOCS_URL, "_blank", "noopener"]);
      assert.deepEqual(page.errors, []);
    } finally {
      await b.close();
      server.close();
    }
  });
}
