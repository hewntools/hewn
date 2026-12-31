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
  // A clip may reach below the window: the page is shot whole, then cut.
  await page.screenshot({ path: join(OUT, `${name}.png`), ...(clip ? { clip, fullPage: true } : {}) });
  console.log("✔", name);
};
// 0.5.0's scenes: Official Apps where the seven new apps sit, Connections with the six Official connections, and the
// the numbered steps for the GitHub connection's secret, and Get started at its first step.
const CONNECTIONS = ["github", "telegram", "garmin", "todoist", "notion", "ghost"];
const APPS = ["issue-tracker", "hewn-feedback", "todoist-today", "garmin-trend", "notion-backlog", "ghost-deck", "daily-brief"];

try {
  await sv.admin("settings", { builder: "claude", intake: "claude", firstRunDone: true });
  const { ticket } = await sv.admin("web-ticket", {});
  await page.goto(`${web}/auth?ticket=${ticket}`);
  // Signing in sends the page on to Home; a call made before that is lost.
  await page.waitForTimeout(1500);
  const install = async (id: string) => {
    // An app that asks for a model waits for the owner until Hewn has one. No scene calls it, so a copy installs
    // without, and with its test cases up to the first that answers for one (of the later ones only a widget's stay).
    const dir = join(root, "seeds", id);
    cpSync(join(SEEDS, id), dir, { recursive: true });
    const m = JSON.parse(readFileSync(join(dir, "app.json"), "utf8"));
    delete m.requires?.model;
    writeFileSync(join(dir, "app.json"), JSON.stringify(m, null, 2));
    const cases = join(dir, "tests/cases.json");
    if (existsSync(cases)) {
      const all = JSON.parse(readFileSync(cases, "utf8")) as { operation: string; model?: unknown; expect?: unknown }[];
      const first = all.findIndex((c) => c.model);
      const later = all.slice(first).filter((c) => c.operation.startsWith("widget_"));
      if (first >= 0) writeFileSync(cases, JSON.stringify([...all.slice(0, first), ...later.map((c) => ({ ...c, expect: undefined }))]));
    }
    const r = await sv.admin("install", { name: m.name, purpose: m.purpose, dir, wait: true });
    if (r.error || r.status === "failed") throw new Error(`installing ${id}: ${JSON.stringify(r.error ?? r)}`);
    // What it asks for: hosts, and the operations of another app (Issue Tracker's of the GitHub connection).
    await sv.admin("approve", { capabilityId: id });
    // No sample data: the scenes show the apps' cards and the connections' rows, nothing an app holds. Nothing here is
    // given a secret, so no call leaves the machine.
    console.log("  installed", id);
  };
  /** Each at once, and each one ended before a failure is told. */
  const installAll = async (ids: string[]) => {
    const failed = (await Promise.allSettled(ids.map(install))).find((r) => r.status === "rejected");
    if (failed) throw (failed as PromiseRejectedResult).reason;
  };
  /** The box around some elements of the page, with room around it, the full width of their grid. */
  const around = async (selector: string, texts: string[], pad = 20) =>
    page.evaluate(
      ([selector, texts, pad]: readonly [string, string[], number]) => {
        const els = [...document.querySelectorAll(selector)].filter((el) => texts.some((t) => el.textContent?.includes(t)));
        const grid = els[0]?.parentElement?.getBoundingClientRect();
        const rs = els.map((el) => el.getBoundingClientRect());
        const top = Math.min(...rs.map((r) => r.top)) + window.scrollY;
        const bottom = Math.max(...rs.map((r) => r.bottom)) + window.scrollY;
        return { x: Math.floor(grid!.left - pad), y: Math.floor(top - pad), width: Math.ceil(grid!.width + 2 * pad), height: Math.ceil(bottom - top + 2 * pad) };
      },
      [selector, texts, pad] as const,
    );

  // Connect the services you already use (New): the six in Official Apps, under the Connection tag, before any is
  // installed.
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.goto(`${web}/#/new/apps?tag=Connection`);
  await page.reload();
  await page.locator(".hub-card", { hasText: "Ghost" }).first().waitFor();
  await page.waitForTimeout(800);
  await shot("official-connections", await around(".hub-grid .hub-card", ["GitHub", "Ghost"], 12));

  // The six connections, so the new apps' cards offer Install. The apps come after this scene, so their cards aren't
  // marked Installed.
  await installAll(CONNECTIONS);
  // Get started, which a new Hewn installs by itself, live: Official Apps opened from it list every app on one page.
  for (let i = 0; ; i++) {
    const gs = ((await api("/capabilities", "GET")) as { id: string; version?: number }[]).find((c) => c.id === "get-started");
    if (gs?.version) break;
    if (i > 120) throw new Error(`Get started didn't go live: ${JSON.stringify(gs)}`);
    await page.waitForTimeout(500);
  }

  // Learn Hewn in six short steps (New): Get started at its first step, as a new Hewn opens it.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${web}/#/app/get-started`);
  await page.frameLocator(".app-frame").getByRole("heading", { name: "Pick your first app" }).waitFor();
  await shot("get-started");

  // Seven new Official Apps (New): the rows of Official Apps where they sit, as Get started opens it (one page, the
  // connections in a group of their own under the apps).
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.goto(`${web}/#/new/apps?guide=get-started`);
  // The client keeps the apps it read as the page loaded: read them again.
  await page.reload();
  await page.locator(".hub-card", { hasText: "Daily Brief" }).waitFor();
  await page.waitForTimeout(800);
  await shot("new-official-apps", await around(".hub-grid .hub-card", ["Issue Tracker", "Daily Brief"]));

  await installAll(APPS);

  // Connect the services you already use (New): Connections with the six, each with the app that uses it.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${web}/#/connections`);
  await page.reload();
  for (const name of ["GitHub", "Telegram", "Garmin", "Todoist", "Notion", "Ghost"]) await page.locator(".account-row", { hasText: name }).first().waitFor();
  await page.waitForTimeout(1200);
  const rowsBottom = await page.evaluate(() => Math.max(...[...document.querySelectorAll(".account-row")].map((el) => el.getBoundingClientRect().bottom)) + window.scrollY);
  await shot("connections", { x: 0, y: 0, width: 1280, height: Math.ceil(rowsBottom + 40) });

  // The page of the GitHub connection.
  await page.goto(`${web}/#/c/github`);
  await page.getByText("Secret", { exact: true }).first().waitFor();
  await page.waitForTimeout(1200);
  // Its secret's numbered steps: the sheet Set… opens.
  await page.getByRole("button", { name: "Set…" }).first().click();
  const sheet = page.locator("dialog[open]").last();
  await sheet.waitFor();
  await page.waitForTimeout(800);
  const r = (await sheet.boundingBox())!;
  await shot("github-secret-steps", { x: Math.floor(r.x - 16), y: Math.floor(r.y - 16), width: Math.ceil(r.width + 32), height: Math.ceil(r.height + 32) });
} finally {
  await browser.close();
  await sv.stop();
  // Its backups stand beside it.
  for (const dir of [root, `${root}-backups`]) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
