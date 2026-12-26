// SPDX-License-Identifier: AGPL-3.0-or-later
// The changelog's screenshots for a release (CONTRIBUTING.md, "The changelog"; docs/internal/releasing.md), from a test
// host with Official Tools installed and their sample data, in light mode at desktop width unless a scene is about a
// phone. Each release replaces the scenes with its own entries'.
//   PLAYWRIGHT_NODE_MODULES=<playwright-core dir> node test/e2e/changelog-shots.ts [out dir]
// The pictures go to the out dir (default: changelog-shots in the temp folder), named as the changelog's blocks name
// them: give docs/images/changelog/<version> to write them there.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  // Never to hewn.tools from a test or a picture run.
  usageReport: false,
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

const TOOLS = ["reading-list", "habits", "running-log", "plant-log", "gift-ideas", "idea-tracker", "kid-quotes"];

try {
  await sv.admin("settings", { builder: "claude", intake: "claude", firstRunDone: true });
  const { ticket } = await sv.admin("web-ticket", {});
  await page.goto(`${web}/auth?ticket=${ticket}`);
  // Signing in sends the page on to Home; a call made before that is lost.
  await page.waitForTimeout(1500);
  const invoke = (capabilityId: string, operation: string, input: unknown) => sv.admin("invoke", { capabilityId, operation, input });
  const install = async (id: string) => {
    // Plant Log and Gift Ideas ask for a model and wait for the owner until Hewn has one. No scene calls it, so a copy
    // installs them without, and with its test cases up to the first that answers for one. Later cases
    // build on that answer: of them only a widget's stay, which every widget needs, with nothing expected of it.
    const dir = join(root, "seeds", id);
    cpSync(join(SEEDS, id), dir, { recursive: true });
    const m = JSON.parse(readFileSync(join(dir, "capability.json"), "utf8"));
    delete m.requires?.model;
    writeFileSync(join(dir, "capability.json"), JSON.stringify(m, null, 2));
    const cases = join(dir, "tests/cases.json");
    if (existsSync(cases)) {
      const all = JSON.parse(readFileSync(cases, "utf8")) as { operation: string; model?: unknown; expect?: unknown }[];
      const first = all.findIndex((c) => c.model);
      const later = all.slice(first).filter((c) => c.operation.startsWith("widget_"));
      if (first >= 0) writeFileSync(cases, JSON.stringify([...all.slice(0, first), ...later.map((c) => ({ ...c, expect: undefined }))]));
    }
    const r = await sv.admin("install", { name: m.name, purpose: m.purpose, dir, wait: true });
    if (r.error || r.status === "failed") throw new Error(`installing ${id}: ${JSON.stringify(r.error ?? r)}`);
    await sv.admin("approve", { capabilityId: id }); // hosts a tool reaches (Reading List's covers, #689)
    // The sample data, as Official Tools under + New replay it.
    const calls = JSON.parse(readFileSync(join(SEEDS, id, "sample/calls.json"), "utf8")) as { operation: string; input: unknown }[];
    for (const c of calls) await invoke(id, c.operation, c.input);
    console.log("  installed", id, `(${calls.length} sample calls)`);
  };
  // At once, and each one ended before a failure is told: the cleanup would remove the folder under those still going.
  const failed = (await Promise.allSettled(TOOLS.map(install))).find((r) => r.status === "rejected");
  if (failed) throw (failed as PromiseRejectedResult).reason;
  // Habits in use: two done today, and the days before for a streak.
  const day = await invoke("habits", "get_day", {});
  const habits = (day.output ?? day.result ?? day).habits;
  for (const [i, h] of (habits as { habitId: string }[]).entries()) {
    for (let back = i < 2 ? 0 : 1; back < 6 - i; back++) {
      const d = new Date(Date.now() - back * 86_400_000);
      const date = [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
      await invoke("habits", "check_in", { habitId: h.habitId, date });
    }
  }

  // Widgets their tools draw, in sizes from a strip to large, a folder of three tools, and the rest as icons.
  const widget = (id: string, name: string, size: string) => ({ type: "widget", key: `${id}-${size}`, id, widget: name, size });
  const icon = (id: string) => ({ type: "icon", id });
  const folder = { type: "folder", key: "family", name: "Family", ids: ["gift-ideas", "kid-quotes", "plant-log"] };
  const layout = (entries: unknown[]) => api("/home/layout", "PUT", { entries, density: "between" });
  const EVERYDAY = [
    widget("reading-list", "nightstand", "medium"),
    widget("habits", "today", "medium"),
    icon("reading-list"),
    icon("running-log"),
    folder,
    icon("habits"),
    icon("idea-tracker"),
  ];
  /** Home's top part, down to the last tile and a little under it. */
  const top = async () => {
    const bottom = await page.evaluate(() => Math.max(...[...document.querySelectorAll(".home-grid .tile, .home-grid .tile-widget")].map((el) => el.getBoundingClientRect().bottom)));
    return { x: 0, y: 0, width: 1280, height: Math.min(800, Math.ceil(bottom + 36)) };
  };
  await page.goto(`${web}/#/`);

  // Tools draw their own widgets (New): Home as it opens.
  await layout(EVERYDAY);
  await page.reload();
  await home();
  await shot("own-widget", await top());

  // Official Tools draw theirs (New): four of them.
  await layout([
    widget("plant-log", "due", "medium"),
    widget("gift-ideas", "upcoming", "medium"),
    widget("kid-quotes", "kid_quote", "medium"),
    widget("habits", "today", "medium"),
    widget("reading-list", "nightstand", "strip"),
    widget("plant-log", "due", "strip"),
  ]);
  await page.reload();
  await home();
  await shot("hewns-widgets", await top());

  // Folders on Home (New): the folder opened.
  await layout(EVERYDAY);
  await page.reload();
  await home();
  const under = await top();
  await page.locator(".home-grid .tile", { hasText: "Family" }).first().click();
  await page.locator("dialog.folder[open]").waitFor();
  // Grown out of its tile first.
  await page.waitForTimeout(600);
  const f = (await page.locator("dialog.folder[open]").boundingBox())!;
  await shot("folder", { ...under, height: Math.max(under.height, Math.ceil(f.y + f.height + 40)) });
  await page.keyboard.press("Escape");

  // A tool's menu (Changes): the four used most on top.
  await home();
  await page.locator(".home-grid .tile", { hasText: "Running Log" }).first().click({ button: "right" });
  await page.locator(".menu").first().waitFor();
  const m = (await page.locator(".menu").first().boundingBox())!;
  await shot("menu", { x: Math.max(0, Math.floor(m.x - 260)), y: 90, width: 720, height: Math.ceil(m.y + m.height + 24 - 90) });
  await page.keyboard.press("Escape");

  // Keep Home's tools in A–Z order (New): Edit Home, with its bar.
  await page.reload();
  await home();
  await page.keyboard.press("e");
  await page.locator(".edit-bar").waitFor();
  await shot("edit-home", await top());

  // Spacing on Home (New): the roomiest and the tightest, picked in Edit Home.
  await page.locator(".spacing-btn").click();
  for (const word of ["Spacious", "Compact"]) {
    await page.locator(".spacing-pop button", { hasText: word }).click();
    await page.waitForTimeout(600);
    await shot(`spacing-${word.toLowerCase()}`, await top());
  }
  await page.keyboard.press("Escape");

  // Hide a tool and get it back (New): Edit Home's drawer of hidden tools.
  await layout(EVERYDAY.map((e) => (e.type === "icon" && ["idea-tracker", "running-log"].includes((e as { id: string }).id) ? { ...e, hidden: true } : e)));
  await page.reload();
  await home();
  await page.keyboard.press("e");
  await page.locator(".hidden-btn").click();
  await page.locator(".hidden-drawer:not([hidden])").waitFor();
  await page.waitForTimeout(600);
  await shot("hidden");

  // + Add widget shows every size side by side (Changes): the add sheet with Habits' widget.
  await page.locator(".topbar button", { hasText: "+ Add widget" }).click();
  const sheet = page.locator("dialog[open]");
  await sheet.locator(".chip", { hasText: "Habits" }).click();
  await sheet.locator(".size-strip .jw-own").first().waitFor();
  await page.waitForTimeout(800);
  const r = (await sheet.boundingBox())!;
  await shot("add-widget", { x: r.x - 16, y: r.y - 16, width: r.width + 32, height: r.height + 32 });
  await page.keyboard.press("Escape");

  // A clearer glass style (Changes): search open over a row of tools. glass-before.png is this scene in a checkout of
  // v0.4.16, whose Home and tools this script doesn't fit.
  await layout(["reading-list", "habits", "running-log", "idea-tracker", "kid-quotes", "plant-log", "gift-ideas"].map(icon));
  await page.reload();
  await home();
  await page.keyboard.press("Meta+k");
  await page.locator("dialog[open]").waitFor();
  await shot("glass-after", { x: 300, y: 70, width: 680, height: 340 });
  await page.keyboard.press("Escape");

  // On a phone: Home (Changes), and a tool on its way to a new place (New).
  await layout([widget("reading-list", "nightstand", "medium"), icon("reading-list"), icon("running-log"), folder, widget("habits", "today", "medium"), icon("habits"), icon("idea-tracker")]);
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, colorScheme: "light", hasTouch: true, isMobile: true });
  try {
    const p = await phone.newPage();
    const { ticket: t2 } = await sv.admin("web-ticket", {});
    await p.goto(`${web}/auth?ticket=${t2}`);
    await p.locator(".home-grid .tile").first().waitFor();
    await p.waitForTimeout(1200);
    const phoneShot = async (name: string) => {
      const bottom = await p.evaluate(() => Math.max(...[...document.querySelectorAll(".home-grid .tile, .home-grid .tile-widget")].map((el) => el.getBoundingClientRect().bottom)));
      await p.screenshot({ path: join(OUT, `${name}.png`), clip: { x: 0, y: 0, width: 390, height: Math.min(844, Math.ceil(bottom + 32)) } });
      console.log("✔", name);
    };
    await phoneShot("phone-home");
    // Two rows of tools under a widget: the first row's middle tool goes to the second row's end.
    await layout([widget("reading-list", "nightstand", "medium"), icon("reading-list"), icon("running-log"), folder, icon("habits"), icon("idea-tracker")]);
    await p.reload();
    await p.locator(".home-grid .tile").first().waitFor();
    await p.waitForTimeout(1200);
    // A finger that holds a tool past its menu's moment, then moves on: Edit Home opens with the tool lifted.
    const cdp = await phone.newCDPSession(p);
    const touch = (type: "touchStart" | "touchMove" | "touchCancel", at?: { x: number; y: number }) =>
      cdp.send("Input.dispatchTouchEvent", { type, touchPoints: at ? [{ x: Math.round(at.x), y: Math.round(at.y) }] : [] });
    const t = (await p.locator(".home-grid .tile", { hasText: "Running Log" }).first().boundingBox())!;
    const from = { x: t.x + t.width / 2, y: t.y + 30 };
    await touch("touchStart", from);
    await p.waitForTimeout(900);
    // At a finger's pace.
    let at = from;
    const moveTo = async (to: { x: number; y: number }) => {
      for (let i = 1; i <= 6; i++) {
        await touch("touchMove", { x: at.x + ((to.x - at.x) * i) / 6, y: at.y + ((to.y - at.y) * i) / 6 });
        await p.waitForTimeout(50);
      }
      at = to;
    };
    await moveTo({ x: from.x + 20, y: from.y + 20 });
    await p.locator(".edit-bar").waitFor();
    // Over the last tool's right edge the others make room after it; then a little aside, so the gap shows.
    const last = (await p.locator(".home-grid .tile", { hasText: "Idea Tracker" }).first().boundingBox())!;
    await moveTo({ x: last.x + last.width - 5, y: last.y + 30 });
    await p.waitForTimeout(700);
    await moveTo({ x: last.x + last.width + 55, y: last.y + 45 });
    await p.waitForTimeout(500);
    await phoneShot("phone-move");
    await touch("touchCancel");
  } finally {
    await phone.close();
  }
} finally {
  await browser.close();
  await sv.stop();
  // Its backups stand beside it.
  for (const dir of [root, `${root}-backups`]) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
