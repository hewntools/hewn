// SPDX-License-Identifier: AGPL-3.0-or-later
// The docs screenshots of Home and of one tool (Reading List), from a test host with Official Tools installed with
// their sample data: Home (README, docs/using-hewn.md, docs/concepts.md), Reading List's operations on Info and its
// screen (docs/concepts.md#tools), its books table as concepts.md shows it (books.txt), Aurora Watch's host to
// authorize (concepts.md#grants), Running Log's schedules (concepts.md#schedules), and
// Settings › Data (data.md). Then, with made-up connections (test/fixtures/shots), an agent asking to connect and a
// failed and a running build: Connections and a connection's page (connections.md), Activity, the Inbox, Edit Home, the
// command palette and Home on a phone (using-hewn.md), an agent's request (agents.md, quickstart.md), Settings › AI ›
// Models (models.md), Activity › Builds (building-tools.md), and the passkey sign-in page (remote-access.md).
// PLAYWRIGHT_NODE_MODULES=<playwright-core dir> node test/e2e/concepts-shots.ts → /tmp/shots/ (or SHOTS_DIR), then copy
// the PNGs into docs/images/ and the table into concepts.md.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { USER } from "@hewntools/core/auth.ts";
import { CATALOG_URL } from "@hewntools/core/models.ts";
import { findBrowser } from "@hewntools/cli/visual.ts";
import { startPublicServer } from "@hewntools/test-host/server.ts";
import { FIXTURES, installFrom, serve, setup } from "../helpers.ts";

const OUT = process.env.SHOTS_DIR ?? "/tmp/shots";
// Made-up connections and a tool that uses one, for Connections and a connection's page.
const SHOTS = join(FIXTURES, "shots");
mkdirSync(OUT, { recursive: true });
const pw = createRequire(process.env.PLAYWRIGHT_NODE_MODULES ?? import.meta.url)("playwright-core");
// Home's tools, in order, and the widgets put under them (each tool's first, medium where it has one). Aurora Watch's
// widget is left off: offline it has nothing fetched to show. Its host isn't authorized: that's the Inbox's grant.
const SEEDS = resolve(import.meta.dirname, "../../seeds");
const TOOLS = ["running-log", "reading-list", "habits", "plant-log", "kid-quotes", "aurora-watch", "gift-ideas"];
const WIDGETS = ["habits", "reading-list", "kid-quotes", "plant-log"];
// Home is cut 32 px below its widgets.
const HOME_WIDTH = 1280;
// A test host whose model provider answers key checks offline: tools that use a model are ready to draw.
// While `answering` holds a usage, a model call is answered with it (Settings › AI › Models' spend); while `catalog` is
// set, the price list is that.
let answering: { input_tokens: number; output_tokens: number } | undefined;
let catalog: unknown[] | undefined;
const t = setup({
  modelFetch: async (url) =>
    answering && url.endsWith("/messages")
      ? Response.json({ content: [{ type: "text", text: JSON.stringify({ explanation: "Shaped by cutting, as timber with an axe." }) }], stop_reason: "end_turn", usage: answering })
      : catalog && url === CATALOG_URL
        ? Response.json({ data: catalog })
        : new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } }),
});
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
    await api(`/capabilities/${id}/grants/approve`, "POST");
    // A tool without sample data (Aurora Watch: its place is the owner's) is drawn from the calls its pictures use.
    const shots = join(SEEDS, id, ".hub", "shots.json");
    if (existsSync(shots)) for (const c of JSON.parse(readFileSync(shots, "utf8")) as { operation: string; input?: Record<string, unknown> }[]) await t.platform.invoke(USER, { capabilityId: id, operation: c.operation, input: c.input ?? {} });
    // Its calls above need its hosts allowed. Aurora Watch's then wait for the owner again: grant.png is the Inbox's ask
    // for them.
    if (id === "aurora-watch") for (const grant of (await api(`/capabilities/${id}`)).grants ?? []) await api(`/capabilities/${id}/grants/revoke`, "POST", { grant });
  }
  const { gallery, layout } = await api("/home");
  const onHome = new Set((layout ?? []).map((e: { id: string; widget?: string }) => `${e.id}/${e.widget}`));
  for (const id of WIDGETS) {
    const w = gallery.find((g: { capabilityId: string }) => g.capabilityId === id)?.widgets?.[0];
    if (!w) throw new Error(`${id} has no widget`);
    if (!onHome.has(`${id}/${w.name}`)) await api("/home/widgets", "POST", { id, widget: w.name, size: w.sizes.includes("medium") ? "medium" : w.sizes[0] });
  }

  // Home at Spacious: at 1280 px its 8 columns take the seven tools and New in one row and the medium widgets two to a row,
  // with no empty band at the right. The other shots keep the default spacing.
  const stored = (e: { type: string; [k: string]: unknown }) =>
    e.type === "folder" ? { type: "folder", key: e.key, name: e.name, ids: e.ids } : e.type === "icon" ? { type: "icon", id: e.id } : { type: "widget", key: e.key, id: e.id, widget: e.widget, size: e.size };
  const spacing = async (density: string) => api("/home/layout", "PUT", { entries: (await api("/home")).layout.map(stored), density });
  await spacing("spacious");
  await page.setViewportSize({ width: HOME_WIDTH, height: 1000 });
  await page.goto(`${web}/#/`);
  await page.waitForTimeout(2500);
  await hideFeedback(page);
  const below = await page.evaluate(() => Math.ceil(Math.max(...[...document.querySelectorAll(".home-grid > *")].map((e) => e.getBoundingClientRect().bottom))));
  await page.screenshot({ path: join(OUT, "home.png"), clip: { x: 0, y: 0, width: HOME_WIDTH, height: below + 32 } });
  console.log(`✔ home.png (${HOME_WIDTH}×${below + 32})`);
  await page.setViewportSize({ width: 1280, height: 720 });
  await spacing("between");

  // Cards shown at the docs column's full width are taken at 2×, so they stay sharp there.
  const sharp = await browser.newContext({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 2, colorScheme: "dark", storageState: await page.context().storageState() });
  const info = await sharp.newPage();
  const card = async (tool: string, title: string | RegExp, file: string) => {
    await info.goto(`${web}/#/c/${tool}`);
    const el = info.locator("section.info-section", { hasText: title }).first();
    await el.waitFor();
    await info.waitForTimeout(800);
    await el.screenshot({ path: join(OUT, file) });
    console.log(`✔ ${file}`);
  };
  await card("reading-list", /^Operations \d/, "tool-operations.png");
  // Aurora Watch's host, waiting: its row in the Inbox opens the sheet where you authorize it.
  await info.goto(`${web}/#/`);
  await info.waitForTimeout(1500);
  await info.locator(".inbox-btn").click();
  await info.locator(".inbox-panel").getByText("Aurora Watch").first().click();
  const sheet = info.locator("dialog[open]").last();
  await sheet.waitFor();
  await info.waitForTimeout(1000);
  // The page behind the sheet is hidden (it shows through the sheet, which is glass), and the sheet's corners (--radius-xl,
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

  // ---- The pages around Home, with made-up connections, agents and builds (after the shots above, which they'd change) ----
  // Claude Code's proposed schedule (Running Log's Schedules shot) is settled: the Inbox shows the four kinds the docs name.
  for (const s of t.platform.listSchedules(USER, "running-log")) if (s.status === "proposed") t.platform.deleteSchedule(USER, s.id);
  // Gift Ideas back on Home (deleted for Settings › Data).
  await api("/capabilities/gift-ideas/restore", "POST").catch(() => {});
  // Two connections and a tool that uses one: Todo Service (connected, used by Tasks Today) and Photo Library (its
  // session over: it asks to be signed in again).
  for (const id of ["todo-service", "photo-library", "tasks-today"]) await installFrom(t.platform, join(SHOTS, id));
  t.platform.setSecret(USER, "todo-service", "API_TOKEN", "made-up-token");
  t.platform.setSecret(USER, "photo-library", "SESSION_TOKEN", "made-up-session");
  for (const id of ["todo-service", "photo-library", "tasks-today"]) t.platform.approveGrants(USER, id);
  // Some calls from Claude Code, for Activity and the Inbox's recent ones.
  await t.platform.invoke(t.claude, { capabilityId: "reading-list", operation: "list_books", input: {} }).catch((e: Error) => console.log("  list_books:", e.message));
  await t.platform.invoke(t.claude, { capabilityId: "running-log", operation: "list_runs", input: {} }).catch((e: Error) => console.log("  list_runs:", e.message));
  await t.platform.invoke(t.claude, { capabilityId: "running-log", operation: "record_run", operationVersion: 1, input: { distanceKm: 6.4, durationSeconds: 2100 } }).catch((e: Error) => console.log("  record_run:", e.message));
  // A change to Plant Log whose new test doesn't pass: a failed build in the Inbox and in Activity › Builds.
  t.queue((ws) => {
    const cases = JSON.parse(readFileSync(join(ws, "tests/cases.json"), "utf8"));
    const first = cases[0];
    cases.push({ ...first, name: "lists the plants never watered", expect: { plants: [{ name: "Fern" }] } });
    writeFileSync(join(ws, "tests/cases.json"), JSON.stringify(cases, null, 2));
  });
  const plantFix = await api("/capabilities/plant-log/modify", "POST", { request: "A widget that lists the plants never watered." });
  console.log("   plant-log change:", (await t.platform.settle(plantFix.buildId)).status);
  // Codex asking to connect, from this machine: a new agent (the test host's own "codex" goes first).
  t.platform.agentStore.update("codex", "revoke");
  const client = t.platform.agentStore.register({ client_name: "Codex", redirect_uris: ["http://127.0.0.1:59997/callback"], token_endpoint_auth_method: "none" });
  t.platform.agentStore.startAuthorization(
    { client_id: String(client.client_id), redirect_uri: "http://127.0.0.1:59997/callback", response_type: "code", code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", code_challenge_method: "S256", scope: "discover invoke create modify", state: "s" },
    { via: "local", issuer: web },
  );

  const shoot = async (p: typeof page, file: string, clip?: { x: number; y: number; width: number; height: number }) => {
    await p.screenshot({ path: join(OUT, file), animations: "disabled", ...(clip ? { clip } : {}) });
    console.log(`✔ ${file}`);
  };
  const around = async (p: typeof page, selector: string, margin: number) => {
    const r = (await p.locator(selector).last().boundingBox())!;
    return { x: r.x - margin, y: r.y - margin, width: r.width + 2 * margin, height: r.height + 2 * margin };
  };

  // Connections, and Todo Service's page.
  await page.setViewportSize({ width: 1280, height: 320 });
  await page.goto(`${web}/#/connections`);
  // The client keeps the tools it read as the page loaded: read them again.
  await page.reload();
  await page.locator(".account-row", { hasText: "Photo Library" }).waitFor();
  // Connected says nothing on its row (#673): the app that uses it, at the right, shows it's drawn.
  await page.locator(".account-row", { hasText: "Todo Service" }).locator(".account-user").first().waitFor();
  await page.locator(".account-row", { hasText: "Photo Library" }).locator(".pill", { hasText: /refused/i }).waitFor();
  await page.waitForTimeout(1200);
  await shoot(page, "connections.png");
  await page.setViewportSize({ width: 1280, height: 430 });
  await page.goto(`${web}/#/c/todo-service`);
  await page.getByText("list_tasks").first().waitFor();
  await page.waitForTimeout(1200);
  await shoot(page, "connection-page.png");

  // Activity: the latest calls, builds and access changes.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${web}/#/activity`);
  // Calls read in words since 0.5.0 ("Reading List: List books"), not by the operation's id.
  await page.getByText(/List books/).first().waitFor();
  await page.waitForTimeout(1200);
  await shoot(page, "activity.png");

  // Home: the Inbox open over it, Edit Home, the command palette, and Home on a phone.
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(`${web}/#/`);
  await page.waitForTimeout(2500);
  await hideFeedback(page);
  await page.locator(".inbox-btn").click();
  await page.locator(".inbox-panel").getByText("Codex").first().waitFor();
  await page.waitForTimeout(800);
  await shoot(page, "inbox.png", { x: 0, y: 0, width: 1280, height: 520 });
  // The agent's request, from its row: what it may do, its name, the code to check.
  await page.locator(".inbox-panel").getByText("Codex").first().click();
  await page.locator("dialog[open]").getByText("wants to connect").waitFor();
  await page.waitForTimeout(800);
  await shoot(page, "agent-approval.png", await around(page, "dialog[open]", 24));
  await page.keyboard.press("Escape");
  await page.goto(`${web}/#/`);
  await page.waitForTimeout(2000);
  await hideFeedback(page);
  // E: Edit Home.
  await page.keyboard.press("e");
  await page.locator(".editing").first().waitFor();
  await page.waitForTimeout(800);
  await shoot(page, "edit-home.png");
  await page.goto(`${web}/#/`);
  await page.waitForTimeout(2000);
  await hideFeedback(page);
  await page.keyboard.press(process.platform === "darwin" ? "Meta+k" : "Control+k");
  await page.locator(".palette-input").fill("run");
  await page.waitForTimeout(800);
  await shoot(page, "command-palette.png", await around(page, "dialog.palette[open]", 40));
  await page.keyboard.press("Escape");
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "dark", storageState: await page.context().storageState() });
  const onPhone = await phone.newPage();
  await onPhone.goto(`${web}/#/`);
  await onPhone.waitForTimeout(2500);
  await hideFeedback(onPhone);
  await shoot(onPhone, "phone-home.png");
  await phone.close();

  // Settings › AI › Models: Anthropic in use, a month's spend against a $5 budget, Word Explainer on the light tier.
  await installFrom(t.platform, join(SHOTS, "word-explainer"));
  t.platform.approveGrants(USER, "word-explainer");
  const models = { light: "claude-haiku-5-5", standard: "claude-sonnet-5-5", strong: "claude-opus-5-5", max: "claude-opus-5-5" };
  const price: Record<string, { input: number; output: number }> = { "claude-haiku-5-5": { input: 1, output: 5 }, "claude-sonnet-5-5": { input: 3, output: 15 }, "claude-opus-5-5": { input: 15, output: 75 } };
  await api("/models", "PUT", { tiers: { anthropic: models }, monthlyCapUsd: 5, prices: Object.fromEntries(Object.values(models).map((id) => [`anthropic/${id}`, price[id]])) });
  // This month's use: $1.21 at the light tier's price (210,000 tokens in, 200,000 out), as the provider reports it.
  answering = { input_tokens: 210_000, output_tokens: 200_000 };
  await t.platform.invoke(USER, { capabilityId: "word-explainer", operation: "explain", input: { word: "hewn" } }).catch((e: Error) => console.log("  explain:", e.message));
  answering = undefined;
  // The price list, read just now, at the same prices.
  catalog = Object.values(models).map((id) => ({ id: `anthropic/${id.replace(/-(\d+)-(\d+)$/, "-$1.$2")}`, context_length: 200000, pricing: { prompt: String(price[id].input / 1e6), completion: String(price[id].output / 1e6) }, architecture: { input_modalities: ["text", "image"] } }));
  await t.platform.refreshModelCatalog();
  await page.setViewportSize({ width: 1280, height: 880 });
  await page.goto(`${web}/#/settings/ai/models`);
  await page.reload();
  await page.getByText("Tiers", { exact: false }).first().waitFor();
  await page.waitForTimeout(1200);
  await shoot(page, "models.png");

  // Activity › Builds: a change to Reading List in progress, the failed one with Retry, earlier builds.
  let written!: () => void;
  const writing = new Promise<void>((r) => (written = r));
  t.queue(async () => writing);
  const inProgress = await api("/capabilities/reading-list/modify", "POST", { request: "Let me add notes to a book." });
  await page.setViewportSize({ width: 1280, height: 490 });
  await page.goto(`${web}/#/activity?view=builds`);
  await page.getByText("In progress", { exact: false }).first().waitFor();
  await page.waitForTimeout(2500);
  await shoot(page, "build-in-progress.png");
  written();
  await t.platform.settle(inProgress.buildId);

  // The sign-in page on the public URL, on a phone, once a passkey has been added there. Its address is a .localhost
  // one: a page there may use passkeys over plain http, as one behind a tunnel's https does.
  const pub = await startPublicServer(server, 0, () => {});
  const at = `phone.localhost:${(pub.address() as AddressInfo).port}`;
  t.platform.setPublicUrl(USER, `https://${at}`);
  t.platform.registry.insertPasskey({ credentialId: "made-up-credential", rpId: "phone.localhost", publicKey: "{}", signCount: 0, name: "Phone" });
  // Its own browser, with the GPU: the mark is drawn by WebGL 2, which headless Chromium otherwise lacks (and the page
  // falls back to the H standing still). Under reduced motion it rests on the logo, square on. A large phone (430 px)
  // holds the whole H.
  const gpu = await pw.chromium.launch({ executablePath: findBrowser(), args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
  try {
    const signIn = await (await gpu.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 2, colorScheme: "dark", reducedMotion: "reduce" })).newPage();
    await signIn.goto(`http://${at}/`);
    await signIn.getByText("Sign in with a passkey").waitFor();
    await signIn.waitForTimeout(2500);
    await shoot(signIn, "passkey-sign-in.png");
  } finally {
    await gpu.close();
    pub.close();
  }
} finally {
  await browser.close();
  server.close();
  t.cleanup();
}
