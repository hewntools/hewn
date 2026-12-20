// SPDX-License-Identifier: AGPL-3.0-or-later
// The changelog's screenshots for a release (CONTRIBUTING.md, "The changelog"; docs/internal/releasing.md), from a test
// host with Hewn's own tools installed and their sample data, in light mode at desktop width unless a scene is about a
// phone. Each release replaces the scenes with its own entries'.
//   PLAYWRIGHT_NODE_MODULES=<playwright-core dir> node test/e2e/changelog-shots.ts [out dir]
// The pictures go to the out dir (default: changelog-shots in the temp folder), named as the changelog's blocks name
// them: give docs/images/changelog/<version> to write them there.
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { CapabilityBuilder } from "@hewntools/cli/builders/types.ts";
import { openHome } from "@hewntools/cli/home.ts";
import { startSupervisor } from "@hewntools/cli/supervisor/index.ts";
import { findBrowser } from "@hewntools/cli/visual.ts";
import { freePort } from "../workerd-helpers.ts";

const OUT = resolve(process.argv[2] ?? join(tmpdir(), "changelog-shots"));
mkdirSync(OUT, { recursive: true });
const SEEDS = resolve(import.meta.dirname, "../../seeds");
const pw = createRequire(process.env.PLAYWRIGHT_NODE_MODULES ?? import.meta.url)("playwright-core");
const root = mkdtempSync(join(tmpdir(), "hewn-changelog-shots-"));
const port = await freePort();
// Nothing is built here: the tools are installed as they are.
const builder: CapabilityBuilder = { name: "claude", build: async () => {} };
const sv = await startSupervisor({
  home: openHome(root),
  setup: { harnesses: () => [], userHome: root, appInstalled: () => false },
  port,
  publicPort: await freePort(),
  builders: { claude: builder },
  log: () => {},
  keySource: "file",
  // A tool's own widget is drawn and checked in a browser before it goes live.
  browser: findBrowser() ?? "",
  tools: () => [{ name: "claude" as const, label: "Claude Code", found: true, loggedIn: true }],
});
const web = `http://hewn.localhost:${port}`;
const browser = await pw.chromium.launch({ executablePath: findBrowser() });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: "light" });
const page = await ctx.newPage();
const api = (path: string, method: string, body?: unknown) =>
  page.evaluate(
    async ([path, method, body]: readonly [string, string, unknown]) => {
      const res = await fetch(`/api${path}`, { method, headers: { "x-hewn-ui": "1", "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(out)}`);
      return out;
    },
    [path, method, body] as const,
  );
const shot = async (name: string, clip?: { x: number; y: number; width: number; height: number }) => {
  // Past the page's own moves (a tile settling, a sheet opening), with the pointer out of the way and no focus ring
  // left from the scene before.
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(OUT, `${name}.png`), ...(clip ? { clip } : {}) });
  console.log("✔", name);
};
const home = async () => {
  await page.goto(`${web}/#/`);
  await page.locator(".home-grid .tile").first().waitFor();
  await page.waitForTimeout(800);
};

// Installed in this order; Home shows them in it until the layout below.
const TOOLS = ["reading-list", "habits", "running-log", "plant-log", "gift-ideas", "idea-tracker", "kid-quotes"];
// Home's tiles take the window's top part: the pictures stop under them.
const TOP = { x: 0, y: 0, width: 1280, height: 330 };

try {
  await sv.admin("settings", { builder: "claude", intake: "claude", firstRunDone: true });
  for (const id of TOOLS) {
    const m = JSON.parse(readFileSync(join(SEEDS, id, "capability.json"), "utf8"));
    const r = await sv.admin("install", { name: m.name, purpose: m.purpose, dir: join(SEEDS, id), wait: true });
    if (r.error) throw new Error(`installing ${id}: ${JSON.stringify(r.error)}`);
    // The sample data, as Hewn's tools under + New replay it. A tool that waits for the owner (a model, a grant) gets
    // none, and shows on Home as waiting.
    let calls = 0;
    try {
      for (const c of JSON.parse(readFileSync(join(SEEDS, id, "sample/calls.json"), "utf8"))) {
        await sv.admin("invoke", { capabilityId: id, operation: c.operation, input: c.input });
        calls++;
      }
    } catch (e) {
      if ((e as { error?: string }).error !== "not_ready") throw e;
    }
    console.log("  installed", id, `(${calls} sample calls)`);
  }
  const { ticket } = await sv.admin("web-ticket", {});
  await page.goto(`${web}/auth?ticket=${ticket}`);
  await page.waitForLoadState();

  // Home: Reading List's own widget, a strip of it, Kid Quotes' card, a folder of four tools, the rest as icons.
  const layout = [
    { type: "widget", key: "nightstand", id: "reading-list", widget: "nightstand", size: "medium" },
    { type: "widget", key: "quote", id: "kid-quotes", widget: "kid_quote", size: "medium" },
    { type: "icon", id: "reading-list" },
    { type: "icon", id: "habits" },
    { type: "icon", id: "running-log" },
    { type: "folder", key: "notes", name: "Notes", ids: ["gift-ideas", "idea-tracker", "kid-quotes", "plant-log"] },
    { type: "widget", key: "strip", id: "reading-list", widget: "nightstand", size: "strip" },
  ];
  await page.goto(`${web}/#/`);
  await api("/home/layout", "PUT", { entries: layout });

  // A tool can draw its own widget (New): Home as it opens.
  await home();
  await shot("own-widget", TOP);

  // Folders on Home (New): the folder opened.
  await page.locator(".home-grid .tile", { hasText: "Notes" }).first().click();
  await page.locator("dialog.folder[open]").waitFor();
  // Grown out of its tile first.
  await page.waitForTimeout(400);
  const f = (await page.locator("dialog.folder[open]").boundingBox())!;
  await shot("folder", { ...TOP, height: Math.ceil(f.y + f.height + 40) });
  await page.keyboard.press("Escape");

  // Keep Home's tools in A–Z order (New): Edit Home, with its bar.
  await home();
  await page.keyboard.press("e");
  await page.locator(".edit-bar").waitFor();
  await shot("a-z", TOP);

  // Adding a widget shows every size side by side (Changes): the add sheet with Reading List's widget.
  await page.locator(".topbar button", { hasText: "+ Add widget" }).click();
  const sheet = page.locator("dialog[open]");
  await sheet.locator(".chip", { hasText: "Reading List" }).click();
  await sheet.locator(".size-strip .jw-own").first().waitFor();
  const r = (await sheet.boundingBox())!;
  await shot("add-widget", { x: r.x - 16, y: r.y - 16, width: r.width + 32, height: r.height + 32 });
  await page.keyboard.press("Escape");

  // Home's grid has the same cells on every screen (Changes): Home on a phone.
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, colorScheme: "light", hasTouch: true, isMobile: true });
  try {
    const p = await phone.newPage();
    const { ticket: t2 } = await sv.admin("web-ticket", {});
    await p.goto(`${web}/auth?ticket=${t2}`);
    await p.locator(".home-grid .tile").first().waitFor();
    await p.waitForTimeout(800);
    // Down to the last row, and a little under it.
    const bottom = await p.evaluate(() => Math.max(...[...document.querySelectorAll(".home-grid .tile")].map((el) => el.getBoundingClientRect().bottom)));
    await p.screenshot({ path: join(OUT, "phone-home.png"), clip: { x: 0, y: 0, width: 390, height: Math.min(844, Math.ceil(bottom + 32)) } });
    console.log("✔ phone-home");
  } finally {
    await phone.close();
  }
} finally {
  await browser.close();
  await sv.stop();
  rmSync(root, { recursive: true, force: true });
}
