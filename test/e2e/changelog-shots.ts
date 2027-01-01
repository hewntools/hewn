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
// 0.5.1's scenes: Settings › About with its links, Settings › General with the two switches moved there, the page of a
// connection that isn't working with Check again, and Add a connection with the Official connections.

try {
  await sv.admin("settings", { builder: "claude", intake: "claude", firstRunDone: true });
  const { ticket } = await sv.admin("web-ticket", {});
  await page.goto(`${web}/auth?ticket=${ticket}`);
  // Signing in sends the page on to Home; a call made before that is lost.
  await page.waitForTimeout(1500);
  /** A copy of a seed, changed by `edit` before it installs. */
  const install = async (id: string, edit?: (dir: string) => void) => {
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
    edit?.(dir);
    const r = await sv.admin("install", { name: m.name, purpose: m.purpose, dir, wait: true });
    if (r.error || r.status === "failed") throw new Error(`installing ${id}: ${JSON.stringify(r.error ?? r)}`);
    // What it asks for: hosts, and the operations of another app.
    await sv.admin("approve", { capabilityId: id });
    console.log("  installed", id);
  };
  /** The box around an element, with room around it. */
  const boxOf = async (locator: { boundingBox(): Promise<{ x: number; y: number; width: number; height: number } | null> }, pad = 16) => {
    const r = (await locator.boundingBox())!;
    const scrollY = await page.evaluate(() => window.scrollY);
    return { x: Math.floor(r.x - pad), y: Math.floor(r.y + scrollY - pad), width: Math.ceil(r.width + 2 * pad), height: Math.ceil(r.height + 2 * pad) };
  };

  // Telegram, with a secret, before any chat is paired: its health check fails and says how to pair. The copy answers
  // Telegram's two calls itself (the bot's name, the one test/seeds.test.ts uses, and no messages waiting), so no call
  // leaves the machine, and its test cases, which stand in for Telegram's answers, are left out but for one that makes
  // no call.
  await install("telegram", (dir) => {
    const src = join(dir, "src/index.ts");
    const at = "Promise<T> {\n";
    const code = readFileSync(src, "utf8");
    if (!code.includes(at)) throw new Error("telegram's api() has moved: change the scene");
    writeFileSync(src, code.replace(at, `${at}  if (method === "getMe") return { username: "hewn_test_bot" } as T;\n  if (method === "getUpdates") return [] as T;\n`));
    const cases = JSON.parse(readFileSync(join(dir, "tests/cases.json"), "utf8")) as { operation: string }[];
    writeFileSync(join(dir, "tests/cases.json"), JSON.stringify(cases.filter((c) => c.operation === "forget_chat")));
  });
  await sv.admin("secret", { capabilityId: "telegram", name: "TELEGRAM_BOT_TOKEN", value: "123456:picture" });

  // Settings › About links to Hewn on GitHub and to the Hewn Feedback app (New), before Hewn Feedback is installed.
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${web}/#/settings/about`);
  await page.getByText("Hewn Feedback").first().waitFor();
  // The card of links.
  await shot("settings-about", await boxOf(page.locator(".settings-card", { hasText: "GitHub" }), 20));

  // Docs button and usage counts moved to Settings › General (Changes).
  await page.goto(`${web}/#/settings/general`);
  await page.getByText("Docs button", { exact: true }).waitFor();
  // The page down to the end of its card.
  const general = (await page.locator(".settings-card").first().boundingBox())!;
  await shot("settings-general", { x: 0, y: 0, width: 1280, height: Math.ceil(general.y + general.height + 32) });

  // Check again on a connection that isn't working (Changes): the head of the page of Telegram, its pairing steps on
  // lines of their own.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${web}/#/c/telegram`);
  await page.getByRole("button", { name: "Check again" }).waitFor();
  await shot("check-again", await boxOf(page.locator(".info-head").first(), 16));

  // Add a connection offers the Official connections (Changes): the sheet on Connections.
  await page.goto(`${web}/#/connections`);
  await page.getByRole("button", { name: "Add a connection" }).click();
  const sheet = page.locator("dialog[open]").last();
  await sheet.getByText("Ghost").waitFor();
  await page.waitForTimeout(800);
  await shot("add-connection", await boxOf(sheet));
} finally {
  await browser.close();
  await sv.stop();
  // Its backups stand beside it.
  for (const dir of [root, `${root}-backups`]) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
