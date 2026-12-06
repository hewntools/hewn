// SPDX-License-Identifier: AGPL-3.0-or-later
// The docs screenshots of Home and of one tool (Reading List), from a test host with Hewn's own tools installed with
// their sample data: Home (README, docs/using-hewn.md, docs/concepts.md), Reading List's operations on Info and its
// screen (docs/concepts.md#tools), its books table as concepts.md shows it (books.txt), Aurora Watch's host to
// authorize (concepts.md#grants), Running Log's schedules (concepts.md#schedules), and
// Settings › Data (data.md).
// PLAYWRIGHT_NODE_MODULES=<playwright-core dir> node test/e2e/concepts-shots.ts → /tmp/shots/ (or SHOTS_DIR), then copy
// the PNGs into docs/images/ and the table into concepts.md.
import { mkdirSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { USER } from "@hewntools/core/auth.ts";
import { findBrowser } from "@hewntools/cli/visual.ts";
import { serve, setup } from "../helpers.ts";

const OUT = process.env.SHOTS_DIR ?? "/tmp/shots";
mkdirSync(OUT, { recursive: true });
const pw = createRequire(process.env.PLAYWRIGHT_NODE_MODULES ?? import.meta.url)("playwright-core");
// Home's tools, in order, and the widgets put under them (each tool's first, medium where it has one). Aurora Watch's
// widget is left off: offline it has nothing fetched to show. Its host isn't authorized: that's the Inbox's grant.
const TOOLS = ["running-log", "reading-list", "habits", "plant-log", "kid-quotes", "aurora-watch", "gift-ideas"];
const WIDGETS = ["habits", "reading-list", "kid-quotes", "plant-log"];
// Home is cut below its widgets.
const HOME = { width: 1280, height: 410 };
// A test host whose model provider answers key checks offline: tools that use a model are ready to draw.
const t = setup({ modelFetch: async () => new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } }) });
const server = await serve(t.platform, t.home);
const web = `http://hewn.localhost:${(server.address() as AddressInfo).port}`;
const browser = await pw.chromium.launch({ executablePath: findBrowser() });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, colorScheme: "dark" });
const api = (path: string, method = "GET", body?: unknown) =>
  page.evaluate(
    async ([path, method, body]: readonly [string, string, unknown]) => {
      const res = await fetch(`/api${path}`, { method, headers: { "x-hewn-ui": "1", "content-type": "application/json" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message ?? res.status);
      return json;
    },
    [path, method, body] as const,
  );
// Not "Got what you asked for?": that's for the owner after a build.
const hideFeedback = (p: typeof page) => p.evaluate(() => document.querySelectorAll<HTMLElement>(".feedback-slot").forEach((e) => (e.style.display = "none")));
try {
  await page.goto(`${web}/auth?ticket=${t.platform.createWebTicket(USER)}`);
  await page.waitForTimeout(500);
  await api("/models/keys/anthropic", "PUT", { key: "sk-ant-placeholder-for-screenshots" });
  await api("/models", "PUT", { provider: "anthropic" });
  const tiers = { light: "placeholder-light", standard: "placeholder-standard", strong: "placeholder-strong", max: "placeholder-max" };
  await api("/models", "PUT", { tiers: { anthropic: tiers }, prices: Object.fromEntries(Object.values(tiers).map((id) => [`anthropic/${id}`, { input: 1, output: 5 }])) });
  for (const id of TOOLS) {
    const preview = await api(`/hub/${id}/stage`, "POST");
    const b = await t.platform.settle((await api(`/bundles/${preview.token}/install`, "POST", { name: preview.name, sample: true })).buildId);
    if (b.status !== "promoted") throw new Error(`${id}: ${b.log.join("\n")}`);
    if (id !== "aurora-watch") await api(`/capabilities/${id}/grants/approve`, "POST");
  }
  const { gallery, layout } = await api("/home");
  const onHome = new Set((layout ?? []).map((e: { id: string; widget?: string }) => `${e.id}/${e.widget}`));
  for (const id of WIDGETS) {
    const w = gallery.find((g: { capabilityId: string }) => g.capabilityId === id)?.widgets?.[0];
    if (!w) throw new Error(`${id} has no widget`);
    if (!onHome.has(`${id}/${w.name}`)) await api("/home/widgets", "POST", { id, widget: w.name, size: w.sizes.includes("medium") ? "medium" : w.sizes[0] });
  }

  await page.goto(`${web}/#/`);
  await page.waitForTimeout(2500);
  await hideFeedback(page);
  await page.screenshot({ path: join(OUT, "home.png"), clip: { x: 0, y: 0, ...HOME } });
  console.log("✔ home.png");

  // Cards shown at the docs column's full width are taken at 2×, so they stay sharp there.
  const sharp = await browser.newContext({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 2, colorScheme: "dark", storageState: await page.context().storageState() });
  const info = await sharp.newPage();
  const card = async (tool: string, title: string, file: string) => {
    await info.goto(`${web}/#/c/${tool}`);
    const el = info.locator("section.info-section", { hasText: title }).first();
    await el.waitFor();
    await info.waitForTimeout(800);
    await el.screenshot({ path: join(OUT, file) });
    console.log(`✔ ${file}`);
  };
  await card("reading-list", "Operations ·", "tool-operations.png");
  // Aurora Watch's host, waiting: its row in the Inbox opens the sheet where you authorize it.
  await info.goto(`${web}/#/`);
  await info.waitForTimeout(1500);
  await info.locator(".inbox-btn").click();
  await info.locator(".inbox-panel").getByText("Aurora Watch").first().click();
  const sheet = info.locator("dialog[open]").last();
  await sheet.waitFor();
  await info.waitForTimeout(1000);
  // The page behind the sheet is hidden (it shows through its frosted glass), and the sheet's corners (--radius-xl,
  // 24px at 2×) are cut clear.
  const hidden = (on: boolean) =>
    info.evaluate((on: boolean) => {
      const sheet = [...document.querySelectorAll("dialog[open]")].pop()!;
      for (const e of document.querySelectorAll<HTMLElement>("body *")) if (!sheet.contains(e) && !e.contains(sheet)) e.style.visibility = on ? "hidden" : "";
    }, on);
  await hidden(true);
  await info.waitForTimeout(300);
  const shot = (await sheet.screenshot()).toString("base64");
  const clear = await info.evaluate(async (b64: string) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = Object.assign(document.createElement("canvas"), { width: img.width, height: img.height });
    const g = c.getContext("2d")!;
    g.beginPath();
    g.roundRect(0, 0, img.width, img.height, 48);
    g.clip();
    g.drawImage(img, 0, 0);
    return c.toDataURL("image/png").split(",")[1];
  }, shot);
  writeFileSync(join(OUT, "grant.png"), Buffer.from(clear, "base64"));
  console.log("✔ grant.png");
  await hidden(false);
  await info.keyboard.press("Escape");
  // Running Log's schedules: one of yours, and one Claude Code proposed.
  await api("/schedules", "POST", { capabilityId: "running-log", operation: "get_summary", cadence: "weekly sun 18:00" });
  t.platform.proposeSchedule(t.claude, { capabilityId: "running-log", operation: "list_runs", cadence: "daily 07:00", note: "A morning look at this week's runs" });
  await card("running-log", "Schedules", "schedules.png");
  // Settings › Data (docs/data.md): after a backup, with one tool deleted (Gift Ideas), so every row has something.
  await api("/backups", "POST").catch((e: Error) => console.log("  no backup on this host:", e.message));
  await api("/capabilities/gift-ideas", "DELETE", { confirm: "gift-ideas" });
  await info.goto(`${web}/#/settings/data`);
  const data = info.locator(".settings-main");
  await data.waitFor();
  await info.waitForTimeout(1200);
  // The test host's folder is a temp dir: show the default one instead.
  await info.evaluate(() => {
    for (const el of document.querySelectorAll<HTMLElement>(".settings-main *")) if (el.children.length === 0 && el.textContent?.includes("hewn-test-")) el.textContent = "~/.hewn-backups";
  });
  const d = (await data.boundingBox())!;
  await info.screenshot({ path: join(OUT, "settings-data.png"), clip: { x: d.x - 16, y: d.y - 12, width: d.width + 32, height: d.height + 24 } });
  console.log("✔ settings-data.png");
  await sharp.close();

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${web}/#/app/reading-list`);
  await page.locator(".app-frame").waitFor();
  await page.waitForTimeout(2500);
  await hideFeedback(page);
  await page.screenshot({ path: join(OUT, "tool-screen.png") });
  console.log("✔ tool-screen.png");

  // Reading List's books, as concepts.md draws them: two being read, two finished, one wanted.
  const db = new DatabaseSync(join(t.home.capabilities, "reading-list", "state.db"), { readOnly: true });
  const pick = ["The Left Hand of Darkness", "Middlemarch", "Kindred", "Pachinko", "Piranesi"];
  const rows = pick.map((title) => db.prepare("SELECT title, author, status, page, pages FROM books WHERE title = ?").get(title) as Record<string, string | number>);
  db.close();
  const cols = ["title", "author", "status", "page", "pages"];
  const numeric = new Set(["page", "pages"]);
  const width = cols.map((c) => Math.max(c.length, ...rows.map((r) => String(r[c]).length)));
  const line = (cells: (string | number)[]) => `| ${cells.map((v, i) => (numeric.has(cols[i]) ? String(v).padStart(width[i]) : String(v).padEnd(width[i]))).join(" | ")} |`;
  const rule = `+-${width.map((w) => "-".repeat(w)).join("-+-")}-+`;
  writeFileSync(join(OUT, "books.txt"), ["books", rule, line(cols), rule, ...rows.map((r) => line(cols.map((c) => r[c]))), rule].join("\n") + "\n");
  console.log("✔ books.txt");
} finally {
  await browser.close();
  server.close();
  t.cleanup();
}
