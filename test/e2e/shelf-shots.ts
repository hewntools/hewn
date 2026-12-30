// SPDX-License-Identifier: AGPL-3.0-or-later
// The card images of Official Tools: each tool on the shelf (seeds/shelf.json) installed with its
// sample data on a test host, then its screen (its own UI, or its widget, or the Run view) and a
// widget shot into seeds/<id>/.hub/, light (screen.png, widget.png) and dark (screen-dark.png,
// widget-dark.png): the web client shows the one in its page's theme. Run per release, before it's cut:
// PLAYWRIGHT_NODE_MODULES=<playwright-core dir> node test/e2e/shelf-shots.ts [id…]
import { existsSync, readFileSync } from "node:fs";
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
// GitHub, read without anyone's token: Issue Tracker's pictures follow three real public repositories, and its picture
// shows their real open issues. The connection's placeholder token never leaves this process (the request goes without
// it, as an anonymous one: public repositories only, 60 an hour); only "who is this token" is answered here.
// After Issue Tracker's first look, TALK is on: two of hewntools/hewn's open issues get a made-up conversation here, as a
// few days of use would bring, so something needs "you": one mentions you, one answers your comment. Nothing is sent.
const realFetch = globalThis.fetch;
const TALK = { on: false, at: "", picked: [] as number[] };
const talkOf = (n: number) =>
  n === TALK.picked[0]
    ? [
        { user: { login: "you" }, body: "I can take this one.", created_at: new Date(Date.now() - 2 * 86_400_000).toISOString(), html_url: "https://github.com/hewntools/hewn" },
        { user: { login: "maintainer" }, body: "Thanks. A first take is up for a look.", created_at: TALK.at, html_url: "https://github.com/hewntools/hewn" },
      ]
    : [{ user: { login: "maintainer" }, body: "@you could you check this on your Mac?", created_at: TALK.at, html_url: "https://github.com/hewntools/hewn" }];
async function talk(url: URL, headers: Record<string, string>): Promise<Response | null> {
  const bump = (i: any) => (TALK.picked.includes(i.number) ? { ...i, comments: talkOf(i.number).length, updated_at: TALK.at } : i);
  if (url.pathname === "/repos/hewntools/hewn/issues") {
    const list = (await (await realFetch(url, { headers })).json()) as any[];
    if (!TALK.picked.length) TALK.picked = list.filter((i) => !i.pull_request && i.state === "open").slice(0, 2).map((i) => i.number);
    return Response.json(list.map(bump));
  }
  const one = /^\/repos\/hewntools\/hewn\/issues\/(\d+)(\/comments)?$/.exec(url.pathname);
  if (!one || !TALK.picked.includes(Number(one[1]))) return null;
  if (one[2]) return Response.json(url.searchParams.get("page") === "1" || !url.searchParams.get("page") ? talkOf(Number(one[1])) : []);
  return Response.json(bump(await (await realFetch(url, { headers })).json()));
}
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const req = new Request(input, init);
  const url = new URL(req.url);
  if (url.host !== "api.github.com") return realFetch(input, init);
  if (url.pathname === "/user") return Response.json({ login: "you", html_url: "https://github.com/you" });
  if (req.method !== "GET") return new Response("[]", { status: 405 });
  const headers = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "hewn-shelf-shots" };
  if (TALK.on) {
    const made = await talk(url, headers);
    if (made) return made;
  }
  return realFetch(url, { headers });
}) as typeof fetch;
const web = `http://hewn.localhost:${(server.address() as AddressInfo).port}`;
const browser = await pw.chromium.launch({ executablePath: findBrowser() });
// The card's frame is 16:9: screens are taken at that size, at 1.5× for sharpness. A tool's own
// UI is taken at a phone's width (how they're made), and set out on the frame.
const SCREEN = { width: 960, height: 540 };
const PHONE = { width: 420, height: 600 };
// The browser's language is set, so the pictures don't follow the machine's: an English the way a Swedish browser
// writes it (en-SE, which Hewn takes as the owner's Dates until one is picked): a 24-hour clock, day before month.
const page = await browser.newPage({ viewport: { width: 1100, height: 760 }, deviceScaleFactor: 1.5, locale: "en-SE" });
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
/** The 16:9 frame's background, on the tool's colour: light, or dark for the dark pictures. */
const backdrop = (hue: number, dark: boolean, at = "30% 20%") =>
  dark ? `radial-gradient(circle at ${at}, oklch(0.34 0.05 ${hue}), oklch(0.2 0.02 ${hue}) 70%)` : `radial-gradient(circle at ${at}, oklch(0.93 0.05 ${hue}), oklch(0.97 0.012 ${hue}) 70%)`;
/** The 16:9 frame: the UI (as on a phone) and its widget, side by side on the tool's colour. */
const stager = await browser.newPage({ viewport: SCREEN, deviceScaleFactor: 1.5 });
async function stage(path: string, hue: number, ui: Buffer, widget: Buffer | null, dark: boolean) {
  const img = (b: Buffer, style: string) => `<img style="${style}" src="data:image/png;base64,${b.toString("base64")}">`;
  await stager.setContent(
    `<body style="margin:0;width:${SCREEN.width}px;height:${SCREEN.height}px;overflow:hidden;display:flex;align-items:flex-start;justify-content:center;gap:44px;padding-top:40px;box-sizing:border-box;background:${backdrop(hue, dark)}">` +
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
const TAB: Record<string, RegExp> = {};
/** A draft opened into the editor before its page is shot, so the editor shows something written (Hewn Feedback). */
const OPEN_DRAFT: Record<string, string> = { "hewn-feedback": "Let me pin an app to the top of Search" };
const LIVED: Record<string, () => Promise<void>> = {
  habits: async () => {
    const { habits } = await call("habits", "get_day", {});
    const done = [[-9, -8, -7, -6, -5, -4, -3, -2, -1, 0], [-6, -5, -3, -2, -1], [-4, -3, -2, -1, 0], [-8, -2]];
    for (const [i, days] of done.entries()) for (const n of days) if (habits[i]) await call("habits", "check_in", { habitId: habits[i].habitId, date: day(n) });
  },
  // Its follows (.hub/shots.json) are fetched on its first Refresh, once it may call the GitHub connection. Then GitHub
  // has news (TALK, above), read on a second Refresh, and one issue gets a priority, as an owner would, so its bars show.
  // (A priority alone doesn't make an issue need you: #670.)
  "issue-tracker": async () => {
    await call("issue-tracker", "refresh", {});
    TALK.on = true;
    TALK.at = new Date(Date.now() + 1000).toISOString();
    await call("issue-tracker", "refresh", {});
    const [first] = (await call("issue-tracker", "list_issues", { repo: "hewntools/hewn" })).issues;
    if (first) await call("issue-tracker", "set_note", { repo: "hewntools/hewn", number: first.number, priority: "high" });
  },
  // Read from the stand-in Todoist (BEFORE), as a first look at Todoist would, then one task ticked off today, so the
  // day ring has some green and the first task in Today shows done in its place. The close goes to the stand-in too.
  "todoist-today": async () => {
    await call("todoist-today", "refresh", {});
    await call("todoist-today", "complete", { id: "s3" });
  },
  // Read from the stand-in Garmin (BEFORE), as a first look at Garmin would.
  "garmin-trend": async () => {
    await call("garmin-trend", "refresh", {});
  },
  // Read from the stand-in Ghost site (BEFORE), as a first look at Ghost would.
  "ghost-deck": async () => {
    await call("ghost-deck", "refresh", {});
  },
  // Hewn Feedback has no sample data (its issues are the owner's own on GitHub): the picture is a few weeks of use,
  // read from the stand-in GitHub (BEFORE). Two drafts; a first look, then a second after GitHub changed (a new comment
  // on #712, #655 closed), so Changes has something in it. Its page is shot with a draft open in the editor.
  "hewn-feedback": async () => {
    await call("hewn-feedback", "add_draft", { title: "Show when a schedule last ran", body: "Info › Schedules says when it runs next, not when it last ran or how that went." });
    await call("hewn-feedback", "add_draft", { title: "Let me pin an app to the top of Search", body: "I open Habits ten times a day, and Search lists it under apps I rarely use.\n\nA pinned app could sit first in Search, before what I type matches anything." });
    await call("hewn-feedback", "refresh", {});
    FEEDBACK.change();
    await call("hewn-feedback", "refresh", {});
  },
  // One item ticked off today, so a done card shows in its place. The tick goes to the fake api.notion.com (BEFORE).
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
/**
 * A tool without sample data (its data is the owner's own: an account's, or their place's) is drawn from the calls in
 * its .hub/shots.json, made here after it's installed. .hub/ never goes into a version, so an install starts empty.
 */
async function shots(id: string) {
  const file = join(SEEDS, id, ".hub", "shots.json");
  if (!existsSync(file)) return;
  for (const c of JSON.parse(readFileSync(file, "utf8")) as { operation: string; input?: Record<string, unknown> }[]) await call(id, c.operation, c.input ?? {});
}
/**
 * The stand-in GitHub for Hewn Feedback's pictures: issues "you" opened on hewntools/hewn, made up here and never sent
 * anywhere. `change` is what happened on GitHub between the tool's first look and its second.
 */
const FEEDBACK = (() => {
  const at = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
  const issue = (number: number, title: string, days: number, extra: Record<string, unknown> = {}) => ({
    number, title, state: "open", state_reason: null, user: { login: "you" }, body: "", labels: [], milestone: null, comments: 0,
    created_at: at(days), updated_at: at(days), closed_at: null, html_url: `https://github.com/hewntools/hewn/issues/${number}`, ...extra,
  });
  const issues: Record<string, any>[] = [
    issue(733, "A schedule that runs on the last day of the month", 2),
    issue(712, "Widgets jump when Home loads on a phone", 6, { labels: [{ name: "bug" }], comments: 1 }),
    issue(698, "Dark mode: the Install button is hard to read", 11, { labels: [{ name: "bug" }] }),
    issue(655, "Agents page shows a raw error after a restart", 19, { labels: [{ name: "bug" }], comments: 2 }),
    issue(641, "Sort Official Apps by name", 27, { state: "closed", state_reason: "completed", closed_at: at(20), comments: 1 }),
  ];
  const comments = (n: number) => Array.from({ length: n }, (_, i) => ({ user: { login: i === n - 1 ? "maintainer" : "you" }, body: "", created_at: at(1), html_url: "https://github.com/hewntools/hewn" }));
  const find = (n: number) => issues.find((i) => i.number === n)!;
  return {
    issues,
    change() {
      // A new comment on #712, from the maintainer; #655 closed as done.
      Object.assign(find(712), { comments: 2, updated_at: at(0.2) });
      Object.assign(find(655), { state: "closed", state_reason: "completed", closed_at: at(0.5), comments: 3, updated_at: at(0.5) });
    },
    answer(url: URL): Response | null {
      const path = url.pathname;
      if (path === "/user") return Response.json({ login: "you", name: "You", html_url: "https://github.com/you" });
      if (path === "/repos/hewntools/hewn/issues") return Response.json(url.searchParams.get("creator") === "you" ? issues : []);
      const one = /^\/repos\/hewntools\/hewn\/issues\/(\d+)(\/comments)?$/.exec(path);
      if (!one) return null;
      const i = find(Number(one[1]));
      if (!i) return Response.json({ message: "Not Found" }, { status: 404 });
      return Response.json(one[2] ? comments(i.comments) : i);
    },
  };
})();
/** Install a shelf tool with its sample data, its grants allowed, as the loop below does; one already installed is left. */
async function installShelf(id: string) {
  if (t.platform.list(USER).some((c) => c.id === id)) return;
  const preview = await api(`/hub/${id}/stage`, "POST");
  const b = await settle((await api(`/bundles/${preview.token}/install`, "POST", { name: preview.name, sample: true })).buildId);
  if (b.status !== "promoted") throw new Error(`${id}: ${b.log.join("\n")}`);
  await api(`/capabilities/${id}/grants/approve`, "POST");
  if (id === "github") t.platform.setSecret(USER, "github", "GITHUB_TOKEN", "github_pat_placeholder_for_screenshots");
  await shots(id);
  await LIVED[id]?.();
}
/**
 * Before a tool that reads others: those others, in use. Daily Brief reads Habits and Issue Tracker, and sends through
 * the Telegram connection, paired here with a made-up chat on a fake api.telegram.org; one brief is sent, so its widget
 * has one to show.
 */
const BEFORE: Record<string, () => Promise<void>> = {
  // Issue Tracker reads through the GitHub connection: installed first, as an owner would.
  "issue-tracker": async () => {
    await installShelf("github");
  },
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
  // Todoist Today reads through the Todoist connection: a stand-in api.todoist.com answers here, as Todoist does, with
  // the tasks of .hub/shots.json; nothing goes to the real one.
  "todoist-today": async () => {
    // The tasks of .hub/shots.json as Todoist's API gives them (days counted from today), with their projects. A task
    // closed here leaves the filter, as on Todoist.
    const saved = (JSON.parse(readFileSync(join(SEEDS, "todoist-today", ".hub", "shots.json"), "utf8")) as { input: { tasks: any[] } }[])[0]!.input.tasks;
    const names = [...new Set(saved.map((x) => x.project as string))];
    const projects = names.map((name, i) => ({ id: `p${i + 1}`, name, inbox_project: name === "Inbox" }));
    const closed = new Set<string>();
    const tasks = () =>
      saved
        .filter((x) => !closed.has(x.id))
        .map((x) => ({
          id: x.id,
          content: x.content,
          description: "",
          project_id: projects.find((p) => p.name === x.project)!.id,
          labels: x.labels ?? [],
          priority: x.priority,
          due: { date: `${day(x.due.in_days)}${x.due.time ? `T${x.due.time}:00` : ""}`, string: x.due.string, is_recurring: !!x.due.is_recurring, timezone: null },
          checked: false,
        }));
    const real = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const req = new Request(input, init);
      const url = new URL(req.url);
      if (url.host !== "api.todoist.com") return real(input, init);
      if (url.pathname === "/api/v1/user") return Response.json({ id: "u1", full_name: "You" });
      if (url.pathname === "/api/v1/tasks/filter") return Response.json({ results: tasks(), next_cursor: null });
      if (url.pathname === "/api/v1/projects") return Response.json({ results: projects, next_cursor: null });
      const close = /^\/api\/v1\/tasks\/([^/]+)\/close$/.exec(url.pathname);
      if (req.method === "POST" && close) return (closed.add(decodeURIComponent(close[1]!)), new Response(null, { status: 204 }));
      return Response.json({ error: "Not found" }, { status: 404 });
    }) as typeof fetch;
    await installShelf("todoist");
    t.platform.setSecret(USER, "todoist", "TODOIST_TOKEN", "todoist0placeholder0for0screenshots");

  },
  // Hewn Feedback follows the owner's issues through the GitHub connection: the stand-in GitHub (FEEDBACK) answers
  // for hewntools/hewn here; nothing goes to the real one.
  "hewn-feedback": async () => {
    const real = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(new Request(input, init).url);
      return (url.host === "api.github.com" && FEEDBACK.answer(url)) || real(input, init);
    }) as typeof fetch;
    await installShelf("github");
  },
  // Garmin Trend reads through the Garmin connection: a stand-in Personal API answers here, as Garmin does, with the four
  // weeks of .hub/shots.json (days counted from today); nothing goes to the real one.
  "garmin-trend": async () => {
    const days = (JSON.parse(readFileSync(join(SEEDS, "garmin-trend", ".hub", "shots.json"), "utf8")) as { input: { days: any[] } }[])[0]!.input.days.map((x) => ({ ...x, date: day(x.in_days) }));
    const within = (u: URL, from = u.searchParams.get("startDate"), to = u.searchParams.get("endDate")) => days.filter((d) => (!from || d.date >= from) && (!to || d.date <= to));
    const has = (d: any, k: string) => d[k] !== undefined && d[k] !== null;
    // One activity per kind, the day's distance on the first; Garmin's own ids and names are made up.
    const activities = days.flatMap((d) => Object.entries((d.kinds ?? {}) as Record<string, number>).map(([kind, s], i) => ({ activityId: Number(d.date.replaceAll("-", "")) * 10 + i, activityName: kind, activityType: { typeKey: kind }, startTimeLocal: `${d.date} 07:00:00`, duration: s, distance: i === 0 ? (d.distance_m ?? 0) : 0 })));
    const real = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const req = new Request(input, init);
      const url = new URL(req.url);
      if (url.host !== "personal.connectapi.garmin.com") return real(input, init);
      const p = url.pathname;
      if (p.endsWith("/personal-api-key/token")) return new Response("h.eyJleHAiOjk5OTk5OTk5OTl9.sig", { headers: { "content-type": "text/plain" } });
      if (p === "/sleep-service/sleep/dailySleepSummariesByDate")
        return Response.json(within(url).filter((d) => has(d, "sleep_s")).map((d) => ({ calendarDate: d.date, sleepTimeSeconds: d.sleep_s, deepSleepSeconds: d.deep_s, lightSleepSeconds: d.light_s, remSleepSeconds: d.rem_s, awakeSleepSeconds: d.awake_s, sleepScores: { overall: { value: d.sleep_score } }, avgSleepStress: d.sleep_stress })));
      const range = /\/(\d{4}-\d\d-\d\d)\/(\d{4}-\d\d-\d\d)$/.exec(p);
      const between = range ? days.filter((d) => d.date >= range[1]! && d.date <= range[2]!) : [];
      if (p.startsWith("/usersummary-service/stats/steps/daily/")) return Response.json(between.filter((d) => has(d, "steps")).map((d) => ({ calendarDate: d.date, totalSteps: d.steps, stepGoal: d.step_goal, totalDistance: d.distance_m })));
      if (p.startsWith("/hrv-service/hrv/daily/")) return Response.json({ hrvSummaries: between.filter((d) => has(d, "hrv_ms")).map((d) => ({ calendarDate: d.date, lastNightAvg: d.hrv_ms, weeklyAvg: d.hrv_week_ms, status: d.hrv_status ?? "NONE" })) });
      if (p === "/wellness-service/wellness/bodyBattery/reports/daily") return Response.json(within(url).filter((d) => has(d, "bb_charged")).map((d) => ({ date: d.date, charged: d.bb_charged, drained: d.bb_drained })));
      if (p === "/activitylist-service/activities/search/activities") {
        const [from, to] = [url.searchParams.get("startDate") ?? "", url.searchParams.get("endDate") ?? "9999"];
        const start = Number(url.searchParams.get("start") ?? 0);
        return Response.json(activities.filter((a) => a.startTimeLocal.slice(0, 10) >= from && a.startTimeLocal.slice(0, 10) <= to).slice(start, start + Number(url.searchParams.get("limit") ?? 20)));
      }
      return Response.json({ message: "Not found" }, { status: 404 });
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
  // Ghost Deck reads through the Ghost connection: a stand-in Ghost site answers here, as Ghost's Admin API does, with
  // the posts of .hub/shots.json (times counted from now); nothing goes to a real site.
  "ghost-deck": async () => {
    const SITE = "https://blog.example.com";
    const saved = (JSON.parse(readFileSync(join(SEEDS, "ghost-deck", ".hub", "shots.json"), "utf8")) as { input: { posts: any[] } }[])[0]!.input.posts;
    const at = (x: any) => new Date(Date.now() + ((x.days ?? 0) * 24 + (x.hours ?? 0)) * 3_600_000).toISOString();
    const posts = saved.map((x, i) => ({
      id: (i + 1).toString(16).padStart(24, "0"),
      title: x.title,
      slug: x.id,
      status: x.status,
      url: `${SITE}/${x.id}/`,
      custom_excerpt: x.excerpt ?? null,
      tags: (x.tags ?? []).map((name: string) => ({ name })),
      updated_at: x.status === "draft" ? at(x) : at({ days: Math.min(0, x.days ?? 0) }),
      published_at: x.status === "draft" ? null : at(x),
    }));
    const real = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(new Request(input, init).url);
      if (url.host !== "blog.example.com") return real(input, init);
      if (url.pathname === "/ghost/api/admin/site/") return Response.json({ site: { title: "Notes" } });
      if (url.pathname === "/ghost/api/admin/posts/") {
        const status = /status:(\w+)/.exec(url.searchParams.get("filter") ?? "")?.[1];
        const list = posts.filter((p) => !status || p.status === status).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
        return Response.json({ posts: list, meta: { pagination: { page: 1, pages: 1, total: list.length } } });
      }
      return Response.json({ errors: [{ message: "Not found" }] }, { status: 404 });
    }) as typeof fetch;
    await installShelf("ghost");
    t.platform.setConfig(USER, "ghost", "GHOST_API_URL", SITE);
    t.platform.setSecret(USER, "ghost", "GHOST_ADMIN_API_KEY", `${"a".repeat(24)}:${"0f".repeat(32)}`);
    t.platform.approveGrants(USER, "ghost");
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
    // A connection has no screen: its card shows its icon.
    if (manifest.kind === "connection") continue;
    // Light, then dark: the page and the tool's frame drawn as on a system set to it (Appearance follows the system).
    let widget = false;
    for (const dark of [false, true]) {
      await page.emulateMedia({ colorScheme: dark ? "dark" : "light" });
      const out = (name: string) => join(SEEDS, id, ".hub", `${name}${dark ? "-dark" : ""}.png`);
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
        if (OPEN_DRAFT[id]) {
          await page.frameLocator(".app-frame").locator("#drafts").getByRole("button", { name: OPEN_DRAFT[id], exact: true }).click();
          await page.waitForTimeout(800);
        }
        const top = (await frame.boundingBox())!.y + 1;
        await page.setViewportSize({ width: PHONE.width, height: Math.ceil(top + PHONE.height) });
        await page.waitForTimeout(800);
        ui = await page.screenshot({ clip: { x: 0, y: top, width: PHONE.width, height: PHONE.height } });
      }
      // A widget, drawn as Info shows it (with the sample data), at the size it's meant for.
      widget = false;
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
        await stage(out("screen"), hue, ui, widget ? readFileSync(out("widget")) : null, dark);
      } else if (widget) {
        await page.goto(`${web}/#/c/${id}`);
        await page.locator(".info-widget .widget-preview").first().waitFor();
        await page.waitForTimeout(800);
        await page.evaluate((bg: string) => {
          const w = document.querySelector(".info-widget .widget-preview")!.cloneNode(true) as HTMLElement;
          const stage = document.createElement("div");
          stage.id = "shot-stage";
          stage.style.cssText = `position:fixed;inset:0;z-index:9999;display:grid;place-items:center;background:${bg}`;
          w.style.transform = "scale(1.5)";
          stage.append(w);
          document.body.append(stage);
        }, backdrop(hue, dark, "50% 45%"));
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
    }
    await page.emulateMedia({ colorScheme: "light" });
    console.log("✔", id, widget ? "screen, widget" : "screen");
  }
} finally {
  await browser.close();
  server.close();
  t.cleanup();
}
