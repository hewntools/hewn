// SPDX-License-Identifier: AGPL-3.0-or-later
// Get started on a hosted Hewn (#491): only what applies there. Its screen, in a browser, with Hewn's answers as a
// hosted Hewn gives them (setup: `hosted`, the builder given, no address, backups or usage counts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { type Browser, findBrowser, launchBrowser, type Page, PHONE } from "@hewntools/cli/visual.ts";

const UI = join(import.meta.dirname, "..", "seeds", "get-started", "ui");
const HOSTED = { builder: true, agents: false, passkey: false, hosted: true };
const SELF = { builder: false, agents: false, passkey: false, publicAddress: false, backupFolder: false, usageCounts: false, hosted: false };

/** Hewn's side of the screen, as the web client answers it: its own data kept here, setup as given, asks recorded. */
const stub = (setup: object, progress: object) => `<script>
  window.__asked = [];
  // Not "progress": the screen's own script has one, and classic scripts share their top-level names.
  let kept = ${JSON.stringify(progress)};
  window.hewn = {
    call: async (op, input) => {
      if (op === "save_progress") kept = { ...kept, ...input, done: [...new Set([...(kept.done ?? []), ...(input.done ?? [])])] };
      return { result: kept };
    },
    setup: async () => (${JSON.stringify(setup)}),
    ask: async (sheet) => (window.__asked.push(sheet), "done"),
  };
</script>`;

describe("Get started on a hosted Hewn (#491)", () => {
  const binary = findBrowser();
  let server: Server;
  let base = "";
  let page: { setup: object; progress: object } = { setup: HOSTED, progress: {} };
  let browser: Browser | undefined;
  before(async () => {
    server = createServer((req, res) => {
      if (req.url === "/app.js") return res.writeHead(200, { "content-type": "text/javascript" }).end(readFileSync(join(UI, "app.js")));
      if (req.url !== "/") return res.writeHead(404).end();
      const html = readFileSync(join(UI, "index.html"), "utf8").replace('<script src="app.js"></script>', `${stub(page.setup, page.progress)}<script src="app.js"></script>`);
      res.writeHead(200, { "content-type": "text/html" }).end(html);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    if (binary) browser = await launchBrowser(binary);
  });
  after(async () => {
    await browser?.close();
    await new Promise((r) => server.close(r));
  });

  const open = async (setup: object, progress: object = { path: null, screen: "start", done: [] }): Promise<Page> => {
    page = { setup, progress };
    const p = await browser!.page(PHONE);
    await p.goto(base, 800);
    return p;
  };
  const text = (p: Page) => p.eval<string>("document.body.innerText");
  const setupRows = (p: Page) => p.eval<string[]>(`[...document.querySelectorAll(".setup-row .label")].map((e) => e.textContent)`);
  const click = (p: Page, sel: string, hasText: string) =>
    p.eval(`[...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => e.textContent.includes(${JSON.stringify(hasText)})).click()`);
  const settle = () => new Promise((r) => setTimeout(r, 400));

  test("Set up lists only what applies: no builder's sign-in, address, backup folder or usage counts; no word names a host", { skip: !binary && "no Chromium-based browser on this machine" }, async () => {
    const p = await open(HOSTED);
    try {
      assert.deepEqual(await setupRows(p), ["An agent connected", "A passkey"]);
      assert.doesNotMatch(await text(p), /\bhost/i);
    } finally {
      await p.close();
    }
    // Self-hosted, for comparison: every step.
    const own = await open(SELF);
    try {
      assert.equal((await setupRows(own)).length, 6);
    } finally {
      await own.close();
    }
  });

  test("Build something goes straight to describing a tool, and Back to the start; Describe asks Hewn's box; no screen names a host", { skip: !binary && "no Chromium-based browser on this machine" }, async () => {
    const p = await open(HOSTED);
    try {
      await click(p, "button.door", "Build something");
      await settle();
      assert.match(await text(p), /Describe a tool/);
      assert.doesNotMatch(await text(p), /Who builds your tools/);
      assert.equal(await p.eval<number>(`document.querySelectorAll(".prog i").length`), 2, "two steps: describe, then it's building");
      assert.doesNotMatch(await text(p), /\bhost/i);
      await click(p, "button", "Describe a tool…");
      await settle();
      assert.deepEqual(await p.eval<string[]>("window.__asked"), ["new"]);
      assert.match(await text(p), /It's building/);
      assert.doesNotMatch(await text(p), /\bhost/i);
      assert.equal(await p.eval<number>(`document.querySelectorAll(".usage-card:not([hidden])").length`), 0, "no usage question while it builds");
      // Back from describing: the start, not the builder.
      await click(p, "button", "Back to the start");
      await settle();
      await click(p, "button.door", "Build something");
      await settle();
      await click(p, "button", "‹ Back");
      await settle();
      assert.match(await text(p), /What first\?/);
    } finally {
      await p.close();
    }
  });

  test("left on the builder step (before it was hosted, or a link), it opens on describing a tool; back from Connections, no usage question", { skip: !binary && "no Chromium-based browser on this machine" }, async () => {
    const p = await open(HOSTED, { path: "build", screen: "builder", done: [] });
    try {
      assert.match(await text(p), /Describe a tool/);
      assert.doesNotMatch(await text(p), /Who builds your tools/);
    } finally {
      await p.close();
    }
    const back = await open(HOSTED, { path: "connect", screen: "start", done: [] });
    try {
      assert.equal(await back.eval<number>(`document.querySelectorAll(".usage-card:not([hidden])").length`), 0);
      assert.doesNotMatch(await text(back), /usage/i);
    } finally {
      await back.close();
    }
    // Self-hosted, back from Connections: the question shows.
    const own = await open(SELF, { path: "connect", screen: "start", done: [] });
    try {
      assert.equal(await own.eval<number>(`document.querySelectorAll(".usage-card:not([hidden])").length`), 1);
    } finally {
      await own.close();
    }
  });
});
