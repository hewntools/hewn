// SPDX-License-Identifier: AGPL-3.0-or-later
// The changelog's screenshots for a release (CONTRIBUTING.md, "The changelog"; docs/internal/releasing.md), from a test
// host with what each scene installs, in light mode at desktop width unless a scene is about a phone. Each release
// replaces the scenes with its own entries'.
//   PLAYWRIGHT_NODE_MODULES=<playwright-core dir> node test/e2e/changelog-shots.ts [out dir]
// The pictures go to the out dir (default: changelog-shots in the temp folder), named as the changelog's blocks name
// them: give docs/images/changelog/<version> to write them there.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
// 0.5.1's scenes: Add a connection with the Official connections, the deprecated tag that names what replaces an
// operation, and the Allow sheet of an app whose asks to use another app wait until that app is installed.

try {
  await sv.admin("settings", { builder: "claude", intake: "claude", firstRunDone: true });
  const { ticket } = await sv.admin("web-ticket", {});
  await page.goto(`${web}/auth?ticket=${ticket}`);
  // Signing in sends the page on to Home; a call made before that is lost.
  await page.waitForTimeout(1500);
  /** The box around an element, with room around it. */
  const boxOf = async (locator: { boundingBox(): Promise<{ x: number; y: number; width: number; height: number } | null> }, pad = 16) => {
    const r = (await locator.boundingBox())!;
    const scrollY = await page.evaluate(() => window.scrollY);
    return { x: Math.floor(r.x - pad), y: Math.floor(r.y + scrollY - pad), width: Math.ceil(r.width + 2 * pad), height: Math.ceil(r.height + 2 * pad) };
  };

  // Add a connection offers the Official connections (Changes): the sheet on Connections.
  await page.goto(`${web}/#/connections`);
  await page.getByRole("button", { name: "Add a connection" }).click();
  const sheet = page.locator("dialog[open]").last();
  await sheet.getByText("Ghost").waitFor();
  await page.waitForTimeout(800);
  await shot("add-connection", await boxOf(sheet));
  await page.keyboard.press("Escape");

  // The deprecated tag names what replaces an operation (Changes). No Official App has one whose replacement has
  // another name, so an app of notes is made here: search is deprecated, and find replaces it.
  const notes = join(root, "notes");
  const op = (name: string, description: string, sideEffect: string, more = {}) => ({
    name,
    description,
    version: 1,
    sideEffect,
    inputSchema: { type: "object", additionalProperties: false, properties: name === "list_notes" ? {} : { text: { type: "string" } } },
    outputSchema: { type: "object" },
    ...more,
  });
  mkdirSync(join(notes, "src"), { recursive: true });
  mkdirSync(join(notes, "migrations"));
  mkdirSync(join(notes, "tests"));
  writeFileSync(
    join(notes, "app.json"),
    JSON.stringify({
      id: "notes",
      name: "Notes",
      purpose: "Keep short notes and find them again.",
      abi: "2.1",
      operations: [
        op("add_note", "Add a note.", "write"),
        op("list_notes", "List every note, newest first.", "read"),
        op("find", "Find the notes that hold a word or a phrase.", "read"),
        op("search", "Search the notes for a word.", "read", { deprecated: { replacement: "find@1" } }),
      ],
    }),
  );
  writeFileSync(join(notes, "migrations/001_init.sql"), "CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL);");
  writeFileSync(
    join(notes, "src/index.ts"),
    [
      'import type { DatabaseSync } from "node:sqlite";',
      "type Ctx = { db: DatabaseSync };",
      'const like = (db: DatabaseSync, text: string) => ({ notes: db.prepare("SELECT text FROM notes WHERE text LIKE ? ORDER BY id DESC").all(`%${text}%`) });',
      "export const operations = {",
      '  "add_note@1": ({ text }: { text: string }, { db }: Ctx) => (db.prepare("INSERT INTO notes (text) VALUES (?)").run(text), { added: true }),',
      '  "list_notes@1": (_: unknown, { db }: Ctx) => ({ notes: db.prepare("SELECT text FROM notes ORDER BY id DESC").all() }),',
      '  "find@1": ({ text }: { text: string }, { db }: Ctx) => like(db, text),',
      '  "search@1": ({ text }: { text: string }, { db }: Ctx) => like(db, text),',
      "};",
      "",
    ].join("\n"),
  );
  writeFileSync(join(notes, "tests/cases.json"), JSON.stringify([{ name: "add", operation: "add_note", input: { text: "Milk" }, expect: { added: true } }]));
  const r = await sv.admin("install", { name: "Notes", purpose: "Keep short notes and find them again.", dir: notes, wait: true });
  if (r.error || r.status === "failed") throw new Error(`installing notes: ${JSON.stringify(r.error ?? r)}`);
  // The operations on its Info, at twice the pixels so the tags read in the changelog.
  const sharp = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: "light", deviceScaleFactor: 2 });
  await sharp.addCookies(await ctx.cookies());
  const p2 = await sharp.newPage();
  await p2.goto(`${web}/#/c/notes`);
  const ops = p2.locator(".card", { hasText: "list_notes" }).first();
  await ops.getByText("deprecated, use find").waitFor();
  await p2.mouse.move(0, 0);
  await p2.waitForTimeout(800);
  const o = (await ops.boundingBox())!;
  await p2.screenshot({ path: join(OUT, "deprecated-tag.png"), clip: { x: Math.floor(o.x - 10), y: Math.floor(o.y - 10), width: Math.ceil(o.width + 20), height: Math.ceil(o.height + 20) } });
  console.log("✔", "deprecated-tag");
  await sharp.close();

  // An Allow counts only for the app that was there when you gave it (Safety and limits): Run Feeder, which calls
  // Running Log and asks for a site too, then Running Log removed for good. Nothing is allowed here: the sheet shows
  // the asks as they wait.
  const repo = resolve(import.meta.dirname, "../..");
  const manifestOf = (dir: string) => JSON.parse(readFileSync(join(dir, "app.json"), "utf8"));
  const log = manifestOf(join(repo, "seeds/running-log"));
  const running = await sv.admin("install", { name: log.name, purpose: log.purpose, dir: join(repo, "seeds/running-log"), wait: true });
  if (running.error || running.status !== "promoted") throw new Error(`installing running-log: ${JSON.stringify(running.error ?? running.status)}`);
  const feeder = join(root, "run-feeder");
  cpSync(join(repo, "test/fixtures/run-feeder"), feeder, { recursive: true });
  const m = manifestOf(feeder);
  m.requires.hosts = ["api.example.com"];
  writeFileSync(join(feeder, "app.json"), JSON.stringify(m));
  const fed = await sv.admin("install", { name: m.name, purpose: m.purpose, dir: feeder, wait: true });
  if (fed.error || fed.status !== "promoted") throw new Error(`installing run-feeder: ${JSON.stringify(fed.error ?? fed.status)}`);
  await sv.admin("archive", { capabilityId: "running-log" });
  await sv.admin("purge", { capabilityId: "running-log", confirm: "running-log" });
  await page.goto(`${web}/#/`);
  await page.reload();
  await page.getByRole("button", { name: /^Inbox/ }).click();
  await page.locator(".inbox-panel").getByText("Run Feeder").first().click();
  const allow = page.locator("dialog[open]").last();
  await allow.getByText("Needs Running Log.").waitFor();
  await allow.locator("li", { hasText: "api.example.com" }).waitFor();
  await page.waitForTimeout(800);
  await shot("allow-waits", await boxOf(allow));
} finally {
  await browser.close();
  await sv.stop();
  // Its backups stand beside it.
  for (const dir of [root, `${root}-backups`]) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
