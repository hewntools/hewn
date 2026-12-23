// SPDX-License-Identifier: AGPL-3.0-or-later
// The card images of Official Tools: each tool on the shelf (seeds/shelf.json) installed with its
// sample data on a test host, then its screen (its own UI, or its widget, or the Run view) and a
// widget shot into seeds/<id>/.hub/. Run per release, before it's cut:
// PLAYWRIGHT_NODE_MODULES=<playwright-core dir> node test/e2e/shelf-shots.ts [id…]
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { USER } from "@hewntools/core/auth.ts";
import { findBrowser } from "@hewntools/cli/visual.ts";
import { serve, setup } from "../helpers.ts";

const SEEDS = resolve(import.meta.dirname, "../../seeds");
const pw = createRequire(process.env.PLAYWRIGHT_NODE_MODULES ?? import.meta.url)("playwright-core");
// A test host whose model provider answers key checks offline: tools that use a model are ready to draw (nothing here calls the model).
const t = setup({ modelFetch: async () => new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } }) });
const server = await serve(t.platform, t.home);
// GitHub, read without anyone's token: Issue Tracker's sample follows three real public repositories, and its picture
// shows their real open issues. The connection's placeholder token never leaves this process (the request goes without
// it, as an anonymous one: public repositories only, 60 an hour); only "who is this token" is answered here.
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const req = new Request(input, init);
  const url = new URL(req.url);
  if (url.host !== "api.github.com") return realFetch(input, init);
  if (url.pathname === "/user") return Response.json({ login: "you" });
  if (req.method !== "GET") return new Response("[]", { status: 405 });
  const headers = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "hewn-shelf-shots" };
  return realFetch(url, { headers });
}) as typeof fetch;
const web = `http://hewn.localhost:${(server.address() as AddressInfo).port}`;
const browser = await pw.chromium.launch({ executablePath: findBrowser() });
// The card's frame is 16:9: screens are taken at that size, at 1.5× for sharpness. A tool's own
// UI is taken at a phone's width (how they're made), and set out on the frame.
const SCREEN = { width: 960, height: 540 };
const PHONE = { width: 420, height: 600 };
const page = await browser.newPage({ viewport: { width: 1100, height: 760 }, deviceScaleFactor: 1.5 });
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
const settle = (buildId: string) => t.platform.settle(buildId);
/** The 16:9 frame: the UI (as on a phone) and its widget, side by side on the tool's colour. */
const stager = await browser.newPage({ viewport: SCREEN, deviceScaleFactor: 1.5 });
async function stage(path: string, hue: number, ui: Buffer, widget: Buffer | null) {
  const img = (b: Buffer, style: string) => `<img style="${style}" src="data:image/png;base64,${b.toString("base64")}">`;
  await stager.setContent(
    `<body style="margin:0;width:${SCREEN.width}px;height:${SCREEN.height}px;overflow:hidden;display:flex;align-items:flex-start;justify-content:center;gap:44px;padding-top:40px;box-sizing:border-box;background:radial-gradient(circle at 30% 20%, oklch(0.93 0.05 ${hue}), oklch(0.97 0.012 ${hue}) 70%)">` +
      img(ui, `width:${PHONE.width * 0.9}px;border-radius:22px;box-shadow:0 18px 48px oklch(0.3 0.04 ${hue} / 0.22);border:1px solid oklch(0.3 0.02 ${hue} / 0.12)`) +
      (widget ? img(widget, `width:${Math.round(PHONE.width * 0.72)}px;margin-top:56px;border-radius:20px;box-shadow:0 14px 36px oklch(0.3 0.04 ${hue} / 0.18)`) : "") +
      "</body>",
  );
  await stager.waitForTimeout(200);
  await stager.screenshot({ path });
}
const only = process.argv.slice(2);
const call = async (id: string, operation: string, input: Record<string, unknown> = {}) => (await t.platform.invoke(USER, { capabilityId: id, operation, input })).result as any;
const day = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
/**
 * A few days of use on top of the sample, for a tool whose sample can't hold them: Habits' check-ins name a habit by
 * the id it gets when it's added, and Plant Log's waterings are days before today, whichever day the shots are taken.
 */
/** The tab its screen is shown on, when not the first. */
const TAB: Record<string, RegExp> = { "issue-tracker": /^Open/ };
const LIVED: Record<string, () => Promise<void>> = {
  habits: async () => {
    const { habits } = await call("habits", "get_day", {});
    const done = [[-9, -8, -7, -6, -5, -4, -3, -2, -1, 0], [-6, -5, -3, -2, -1], [-4, -3, -2, -1, 0], [-8, -2]];
    for (const [i, days] of done.entries()) for (const n of days) if (habits[i]) await call("habits", "check_in", { habitId: habits[i].habitId, date: day(n) });
  },
  // Its sample follows are fetched on its first Refresh, once it may call the GitHub connection; then one issue gets a
  // priority, as an owner would, so something needs you.
  "issue-tracker": async () => {
    await call("issue-tracker", "refresh", {});
    const [first] = (await call("issue-tracker", "list_issues", { repo: "hewntools/hewn" })).issues;
    if (first) await call("issue-tracker", "set_note", { repo: "hewntools/hewn", number: first.number, priority: "high" });
  },
  // One task ticked off today, so the day ring has some green. The close goes to the fake api.todoist.com (BEFORE).
  "todoist-today": async () => {
    await call("todoist-today", "complete", { id: "s5" });
  },
  // One item ticked off today, so Done today has one. The tick goes to the fake api.notion.com (BEFORE).
  "notion-backlog": async () => {
    const { items } = await call("notion-backlog", "backlog");
    await call("notion-backlog", "tick", { id: items[2].id });
  },
  "plant-log": async () => {
    const { plants } = await call("plant-log", "list_plants", {});
    const ago = [9, 3, 2, 1, 5, 4];
    for (const [i, p] of plants.entries()) await call("plant-log", "water", { plant_ids: [p.id], date: day(-(ago[i % ago.length])) });
  },
};
/** Install a shelf tool with its sample data, its grants allowed, as the loop below does; one already installed is left. */
async function installShelf(id: string) {
  if (t.platform.list(USER).some((c) => c.id === id)) return;
  const preview = await api(`/hub/${id}/stage`, "POST");
  const b = await settle((await api(`/bundles/${preview.token}/install`, "POST", { name: preview.name, sample: true })).buildId);
  if (b.status !== "promoted") throw new Error(`${id}: ${b.log.join("\n")}`);
  await api(`/capabilities/${id}/grants/approve`, "POST");
  if (id === "github") t.platform.setSecret(USER, "github", "GITHUB_TOKEN", "github_pat_placeholder_for_screenshots");
  await LIVED[id]?.();
}
/**
 * Before a tool that reads others: those others, in use. Daily Brief reads Habits and Issue Tracker, and sends through
 * the Telegram connection, paired here with a made-up chat on a fake api.telegram.org; one brief is sent, so its widget
 * has one to show.
 */
const BEFORE: Record<string, () => Promise<void>> = {
  "daily-brief": async () => {
    const real = globalThis.fetch;
    let code = "";
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const req = new Request(input, init);
      const url = new URL(req.url);
      if (url.host !== "api.telegram.org") return real(input, init);
      const method = url.pathname.split("/").at(-1);
      const body = JSON.parse((await req.text()) || "{}");
      const chat = { id: 4242, type: "private", first_name: "Ada", last_name: "Lovelace", username: "ada" };
      const result = method === "getMe" ? { username: "morning_bot" } : method === "getUpdates" ? (body.offset || !code ? [] : [{ update_id: 1, message: { chat, text: `/start ${code}` } }]) : { message_id: 1, chat };
      return Response.json({ ok: true, result });
    }) as typeof fetch;
    for (const id of ["telegram", "habits", "github", "issue-tracker"]) await installShelf(id);
    t.platform.setSecret(USER, "telegram", "TELEGRAM_BOT_TOKEN", "123456789:AAshots0only");
    code = (await call("telegram", "pairing_code")).code;
    await t.platform.connectionHealth(USER, "telegram");
  },
  // Todoist Today reads through the Todoist connection: a fake api.todoist.com answers here, closing a task and
  // otherwise saying it's unavailable, so the sample's list (days counted from today) is what's drawn.
  "todoist-today": async () => {
    const real = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const req = new Request(input, init);
      const url = new URL(req.url);
      if (url.host !== "api.todoist.com") return real(input, init);
      if (url.pathname === "/api/v1/user") return Response.json({ id: "u1", full_name: "You" });
      if (req.method === "POST" && url.pathname.endsWith("/close")) return new Response(null, { status: 204 });
      return Response.json({ error: "Service unavailable" }, { status: 503 });
    }) as typeof fetch;
    await installShelf("todoist");
    t.platform.setSecret(USER, "todoist", "TODOIST_TOKEN", "todoist0placeholder0for0screenshots");

  },
  // Garmin Trend reads through the Garmin connection: a fake Personal API answers here, giving a token and otherwise
  // saying it's unavailable, so the sample's four weeks (days counted from today) are what's drawn.
  "garmin-trend": async () => {
    const real = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const req = new Request(input, init);
      const url = new URL(req.url);
      if (url.host !== "personal.connectapi.garmin.com") return real(input, init);
      if (url.pathname.endsWith("/personal-api-key/token")) return new Response("h.eyJleHAiOjk5OTk5OTk5OTl9.sig", { headers: { "content-type": "text/plain" } });
      return Response.json({ message: "Service unavailable" }, { status: 503 });
    }) as typeof fetch;
    await installShelf("garmin");
    t.platform.setSecret(USER, "garmin", "GARMIN_API_KEY", "garmin-placeholder-for-screenshots");
  },
  // Notion Backlog reads through the Notion connection: a fake api.notion.com answers here, marking an item done and
  // otherwise saying it's unavailable, so the sample's backlog is what's drawn.
  "notion-backlog": async () => {
    const real = globalThis.fetch;
    const DB = "5a5a5a5a-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const status = { id: "st", name: "Status", type: "status", status: { options: [{ id: "o1", name: "Not started" }, { id: "o3", name: "Done" }], groups: [{ name: "To-do", option_ids: ["o1"] }, { name: "Complete", option_ids: ["o3"] }] } };
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const req = new Request(input, init);
      const url = new URL(req.url);
      if (url.host !== "api.notion.com") return real(input, init);
      const page = (id: string) => ({ object: "page", id, url: "https://www.notion.so/x", parent: { type: "database_id", database_id: DB }, properties: { Status: { id: "st", type: "status", status: { id: "o1", name: "Not started" } } } });
      if (url.pathname === `/v1/databases/${DB}`) return Response.json({ object: "database", id: DB, title: [], url: "https://www.notion.so/x", properties: { Name: { id: "title", name: "Name", type: "title", title: {} }, Status: status } });
      if (url.pathname.startsWith("/v1/pages/")) return Response.json(page(url.pathname.split("/").at(-1)!));
      return Response.json({ object: "error", status: 503, code: "service_unavailable", message: "Service unavailable" }, { status: 503 });
    }) as typeof fetch;
    await installShelf("notion");
    t.platform.setSecret(USER, "notion", "NOTION_TOKEN", "ntn_placeholder0for0screenshots0only");
  },
};
const AFTER: Record<string, () => Promise<void>> = {
  "daily-brief": async () => {
    await call("daily-brief", "send_brief", {});
  },
};
try {
  await page.goto(`${web}/auth?ticket=${t.platform.createWebTicket(USER)}`);
  await page.waitForTimeout(500);
  await api("/models/keys/anthropic", "PUT", { key: "sk-ant-placeholder-for-screenshots" });
  await api("/models", "PUT", { provider: "anthropic" });
  // Offline there's no model catalog: a price for each tier's model, so a tool that uses one counts as set up.
  const tiers = { light: "placeholder-light", standard: "placeholder-standard", strong: "placeholder-strong", max: "placeholder-max" };
  await api("/models", "PUT", { tiers: { anthropic: tiers }, prices: Object.fromEntries(Object.values(tiers).map((id) => [`anthropic/${id}`, { input: 1, output: 5 }])) });
  const { tools } = JSON.parse(readFileSync(join(SEEDS, "shelf.json"), "utf8")) as { tools: string[] };
  for (const id of tools.filter((x) => !only.length || only.includes(x))) {
    await BEFORE[id]?.();
    await installShelf(id);
    await AFTER[id]?.();
    const status = (await api(`/capabilities/${id}`)).status;
    if (!status.ready) console.log(`  ${id} isn't ready:`, JSON.stringify(status));
    const manifest = JSON.parse(readFileSync(join(SEEDS, id, "capability.json"), "utf8"));
    const out = (name: string) => join(SEEDS, id, ".hub", `${name}.png`);
    // Its own UI first, as on a phone (how tools' screens are made): a screen that fetches when it opens (Aurora
    // Watch's tonight) leaves that in the tool's data, so the widget shows it too.
    let ui: Buffer | null = null;
    if (manifest.ui?.available) {
      await page.setViewportSize({ width: PHONE.width, height: 900 });
      await page.goto(`${web}/#/app/${id}`);
      const frame = page.locator(".app-frame");
      await frame.waitFor();
      await page.waitForTimeout(2000);
      // Not "Got what you asked for?": that's for the owner after a build, not the tool.
      await page.evaluate(() => document.querySelectorAll<HTMLElement>(".feedback-slot").forEach((e) => (e.style.display = "none")));
      // A tab that shows more than the first one does, after a first fetch (Issue Tracker: its open issues).
      if (TAB[id]) {
        await page.frameLocator(".app-frame").getByRole("tab", { name: TAB[id] }).click();
        await page.waitForTimeout(800);
      }
      const top = (await frame.boundingBox())!.y + 1;
      await page.setViewportSize({ width: PHONE.width, height: Math.ceil(top + PHONE.height) });
      await page.waitForTimeout(800);
      ui = await page.screenshot({ clip: { x: 0, y: top, width: PHONE.width, height: PHONE.height } });
    }
    // A widget, drawn as Info shows it (with the sample data), at the size it's meant for.
    let widget = false;
    if (manifest.widgets?.length) {
      await page.setViewportSize({ width: 1100, height: 760 });
      await page.goto(`${web}/#/c/${id}`);
      const w = page.locator(".info-widget .widget-preview").first();
      await w.waitFor();
      await page.waitForTimeout(800);
      await w.screenshot({ path: out("widget") });
      widget = true;
    }
    // Its screen, at 16:9 (the card's frame), set out on its colour: its own UI with its widget beside it; else its
    // widget, large; else the Run view.
    await page.setViewportSize(SCREEN);
    const hue = manifest.hue ?? 250;
    if (ui) {
      await stage(out("screen"), hue, ui, widget ? readFileSync(out("widget")) : null);
    } else if (widget) {
      await page.goto(`${web}/#/c/${id}`);
      await page.locator(".info-widget .widget-preview").first().waitFor();
      await page.waitForTimeout(800);
      await page.evaluate((hue: number) => {
        const w = document.querySelector(".info-widget .widget-preview")!.cloneNode(true) as HTMLElement;
        const stage = document.createElement("div");
        stage.id = "shot-stage";
        stage.style.cssText = `position:fixed;inset:0;z-index:9999;display:grid;place-items:center;background:radial-gradient(circle at 50% 45%, oklch(0.93 0.05 ${hue}), oklch(0.97 0.01 ${hue}) 70%)`;
        w.style.transform = "scale(1.5)";
        stage.append(w);
        document.body.append(stage);
      }, hue);
      await page.waitForTimeout(300);
      await page.screenshot({ path: out("screen") });
      await page.evaluate(() => document.getElementById("shot-stage")?.remove());
    } else {
      const op = manifest.operations.find((o: any) => o.sideEffect === "read");
      await page.goto(`${web}/#/run/${id}?op=${op.name}`);
      await page.locator("main.run").waitFor();
      await page.locator("main.run button[type=submit]").first().click({ force: true });
      await page.waitForTimeout(1200);
      // The Run view under the top bar, 16:9.
      const top = Math.max(0, (await page.locator("main.run").boundingBox())!.y - 12);
      await page.setViewportSize({ width: SCREEN.width, height: Math.ceil(top + SCREEN.height) });
      await page.waitForTimeout(300);
      await page.screenshot({ path: out("screen"), clip: { x: 0, y: top, width: SCREEN.width, height: SCREEN.height } });
    }
    console.log("✔", id, widget ? "screen, widget" : "screen");
  }
} finally {
  await browser.close();
  server.close();
  t.cleanup();
}
