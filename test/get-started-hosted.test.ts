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
  const leftRows = (p: Page) => p.eval<string[]>(`[...document.querySelectorAll(".left li .col > span:first-child")].map((e) => e.textContent)`);
  const blocks = (p: Page) => p.eval<number>(`document.querySelectorAll(".gsprog .sg").length`);
  const click = (p: Page, sel: string, hasText: string) =>
    p.eval(`[...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => e.textContent.includes(${JSON.stringify(hasText)})).click()`);
  const settle = () => new Promise((r) => setTimeout(r, 400));
  const skip = !binary && "no Chromium-based browser on this machine";

  test("after the agents and how changes go live, Done for now: no address, backups or usage counts step; what's left lists only what applies; no word names a host", { skip }, async () => {
    const p = await open(HOSTED, { path: "connect", screen: "agents", done: [] });
    try {
      assert.equal(await blocks(p), 5, "Start, First app, Agents, Approvals, Done: the address and the usage counts aren't steps here, and Backups isn't a segment");
      assert.doesNotMatch(await text(p), /\bhost/i);
      await click(p, "button", "Next");
      await settle();
      assert.match(await text(p), /When an agent changes an app/);
      await click(p, "button", "Next");
      await settle();
      assert.match(await text(p), /Done for now/);
      await settle();
      assert.deepEqual(await leftRows(p), ["An agent connected", "A passkey"]);
      assert.match(await text(p), /Manage your passkeys and data\./);
      assert.doesNotMatch(await text(p), /\bhost|backups|usage/i);
      // Its Back goes to how changes go live, past the steps it doesn't have.
      await click(p, "button", "‹ Back");
      await settle();
      assert.match(await text(p), /When an agent changes an app/);
    } finally {
      await p.close();
    }
    // Self-hosted, for comparison: every segment, the address next, and every step open on the last screen.
    const own = await open(SELF, { path: "connect", screen: "agents", done: [] });
    try {
      assert.equal(await blocks(own), 6);
      // The address is in Agents (#679): straight after the agents.
      await click(own, "button", "Next");
      await settle();
      assert.match(await text(own), /Reach Hewn from outside/);
    } finally {
      await own.close();
    }
    const last = await open(SELF, { path: "connect", screen: "done", done: [] });
    try {
      await settle();
      assert.equal((await leftRows(last)).length, 6);
    } finally {
      await last.close();
    }
  });

  test("the agents step: a hosted Hewn isn't on this Mac, so only the agents in the cloud are there, and their Connect asks Hewn's sheet", { skip }, async () => {
    const p = await open(HOSTED, { path: "connect", screen: "agents", done: [] });
    try {
      const rows = () => p.eval<string[]>(`[...document.querySelectorAll(".gslist li")].map((e) => e.innerText.replace(/\\s+/g, " ").trim())`);
      assert.deepEqual(await rows(), ["claude.ai Connect…", "ChatGPT Connect…"]);
      assert.doesNotMatch(await text(p), /On this Mac|reachable from outside|\bhost/i);
      await click(p, ".gslist button", "Connect…");
      await settle();
      assert.deepEqual(await p.eval<string[]>("window.__asked"), ["agent"]);
    } finally {
      await p.close();
    }
    // Self-hosted on a Mac: Claude Code and Codex on this Mac, each with its Connect, and the ones in the cloud, which need an address.
    const own = await open({ ...SELF, mac: true }, { path: "connect", screen: "agents", done: [] });
    try {
      const rows = await own.eval<string[]>(`[...document.querySelectorAll(".gslist li")].map((e) => e.innerText.replace(/\\s+/g, " ").trim())`);
      // None connected: the picture on top is Claude Code.
      assert.equal(await own.eval<string>(`document.querySelector(".dia .actor b").textContent`), "Claude Code");
      assert.deepEqual(rows, ["Claude Code On this Mac Connect…", "Codex On this Mac Connect…", "claude.ai In the cloud, with an address of your own.", "ChatGPT In the cloud, with an address of your own."]);
    } finally {
      await own.close();
    }
  });

  test("the agents step shows the agents already connected first: Connected in place of Connect…, and a row of its own for one outside the rows (F4, #837)", { skip }, async () => {
    const lead = (p: Page) => p.eval<string>(`document.querySelector(".dia .actor b").textContent`);
    const rowsOf = (p: Page) => p.eval<string[]>(`[...document.querySelectorAll(".gslist li")].map((e) => e.innerText.replace(/\\s+/g, " ").trim())`);
    const p = await open({ ...SELF, mac: true, agents: true, connected: ["claude-code", "opencode", "claude"] }, { path: "connect", screen: "agents", done: [] });
    try {
      // claude.ai and ChatGPT each have a row of their own (never "claude.ai, ChatGPT"), and OpenCode runs on this Mac.
      assert.deepEqual(await rowsOf(p), ["OpenCode On this Mac Connected", "Claude Code On this Mac Connected", "claude.ai In the cloud, with an address of your own. Connected", "Codex On this Mac Connect…", "ChatGPT In the cloud, with an address of your own."]);
      // The picture on top is the first agent connected.
      assert.equal(await lead(p), "OpenCode");;
      // Codex's Connect isn't the primary one: an agent is connected.
      assert.equal(await p.eval<number>(`document.querySelectorAll(".gslist button.primary").length`), 0);
    } finally {
      await p.close();
    }
    // Both in the cloud: each row says so.
    const both = await open({ ...SELF, mac: true, agents: true, connected: ["chatgpt", "claude", "other"] }, { path: "connect", screen: "agents", done: [] });
    try {
      assert.deepEqual(await rowsOf(both), ["Another agent Connected", "claude.ai In the cloud, with an address of your own. Connected", "ChatGPT In the cloud, with an address of your own. Connected", "Claude Code On this Mac Connect…", "Codex On this Mac Connect…"]);
    } finally {
      await both.close();
    }
    // Codex alone: on top, over Claude Code's Connect….
    const codex = await open({ ...SELF, mac: true, agents: true, connected: ["codex"] }, { path: "connect", screen: "agents", done: [] });
    try {
      assert.deepEqual(await rowsOf(codex), ["Codex On this Mac Connected", "Claude Code On this Mac Connect…", "claude.ai In the cloud, with an address of your own.", "ChatGPT In the cloud, with an address of your own."]);
      assert.equal(await lead(codex), "Codex");
    } finally {
      await codex.close();
    }
  });

  test("Start with something ready shows each app as Hewn says it is, not as the screen last saw it: Installed with Open, Installing, or Install, each on a card with Official at its foot", { skip }, async () => {
    const cards = (p: Page) => p.eval<string[]>(`[...document.querySelectorAll(".gs-cards li")].map((e) => e.dataset.app + ": " + e.innerText.replace(/\\s+/g, " ").trim())`);
    // Kept as done before, but Hewn says Plant Log is still on its way and Reading List isn't there.
    const p = await open({ ...SELF, apps: { habits: "installed", "plant-log": "installing" } }, { path: "ready", screen: "ready", done: ["ready-habits", "ready-reading-list"] });
    try {
      await settle();
      assert.deepEqual(await cards(p), [
        "habits: Habits Installed Check off a few daily habits and keep your streaks going. Official Open",
        "plant-log: Plant Log Water, feed, photos and what's due Official Installing",
        "reading-list: Reading List Books you're reading, and how far in Official Install",
      ]);
    } finally {
      await p.close();
    }
  });

  test("Done for now with nothing left: a plain line, not a box, and no Later; it says how to delete an app", { skip }, async () => {
    const all = { ...SELF, builder: true, agents: true, passkey: true, publicAddress: true, backupFolder: true, usageCounts: true };
    const p = await open(all, { path: "connect", screen: "done", done: [] });
    try {
      await settle();
      assert.equal(await p.eval<string>(`[document.querySelector(".left").className, document.querySelector(".left").innerText.trim()].join(" | ")`), "left | Nothing left to set up.");
      assert.equal(await p.eval<number>(`document.querySelectorAll(".gsfoot .later").length`), 0);
      assert.match(await text(p), /To delete an app, open it and choose ••• › Delete…/);
    } finally {
      await p.close();
    }
  });

  test("Build an app goes straight to describing an app, and Back to the start; Describe asks Hewn's box; no screen names a host", { skip }, async () => {
    const p = await open(HOSTED);
    try {
      await click(p, "button.ch-go", "Build an app");
      await settle();
      assert.match(await text(p), /Describe an app/);
      assert.doesNotMatch(await text(p), /Who builds your apps/);
      assert.doesNotMatch(await text(p), /\bhost/i);
      await click(p, "button", "‹ Back");
      await settle();
      assert.match(await text(p), /What first\?/);
      await click(p, "button.ch-go", "Build an app");
      await settle();
      await click(p, "button", "Describe an app…");
      await settle();
      assert.deepEqual(await p.eval<string[]>("window.__asked"), ["new"]);
      assert.match(await text(p), /It's building/);
      assert.doesNotMatch(await text(p), /\bhost/i);
    } finally {
      await p.close();
    }
  });

  test("left on the builder step (before it was hosted, or a link), it opens on describing an app; self-hosted, Backups' Next asks the usage counts", { skip }, async () => {
    const p = await open(HOSTED, { path: "build", screen: "builder", done: [] });
    try {
      assert.match(await text(p), /Describe an app/);
      assert.doesNotMatch(await text(p), /Who builds your apps/);
    } finally {
      await p.close();
    }
    const own = await open(SELF, { path: "connect", screen: "backups", done: [] });
    try {
      await click(own, "button", "Next");
      await settle();
      assert.match(await text(own), /Send anonymous usage counts\?/);
    } finally {
      await own.close();
    }
  });
});
