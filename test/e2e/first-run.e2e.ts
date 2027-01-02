// SPDX-License-Identifier: AGPL-3.0-or-later
// Real-browser E2E on a fresh workerd host (not part of npm test): Get started, an agent's
// approval (from the Inbox), choosing who builds, a first build, Official Tools under + New, schedules, Info's own
// actions (Run, a rule, Deny then Allow, Restore… cancelled), a version's Files, a destructive
// call confirmed from the banner, Share… on a tool installed from a file (a file, a link served on the
// public listener, Revoke), and the authority trail on
// Activity. The builder is scripted (copies the Running Log seed; a change adds a line);
// builder/intake checks are stubbed as installed and signed in, so it runs anywhere.
//
//   PLAYWRIGHT_NODE_MODULES=/path/to/node_modules/ node test/e2e/first-run.e2e.ts
// With E2E_REAL_BUILDER=1 the starter is built by the real builder (Claude Code, signed in on this
// machine) and the builder check is the real one: the first run as a new user has it.
// A Chromium-based browser must be installed (see `hewn doctor`, Visual check). Screenshots go to e2e-fr-*.png in the
// temp folder, or in SHOTS_DIR when that's set. With OPEN_REQUESTS=1 each step that passes prints what the main page
// still waits for (a failing one always does); with E2E_STACK=1 a failing one prints its stack, to the line.
//
// CI runs it in parts, side by side (E2E_PART=2/4 runs part 2 of 4; without it, as above, every step runs, in one
// Hewn). Each part starts a fresh Hewn and browser, runs the steps before `part(1)` (Get started, an agent connected,
// the first build: what the others build on; a few of them run in one part only, and say so), then its own steps in
// order. Steps that lean on an earlier one's state stay in one part; a step a later part needs too says so (`alsoIn`).
// A part's time is checked by its job's timeout.
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { inflateSync } from "node:zlib";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CapabilityBuilder } from "@hewntools/cli/builders/types.ts";
import type { IntakeReply, IntakeRequest } from "@hewntools/cli/intake.ts";
import { pkceChallenge } from "@hewntools/core/agents.ts";
import { packBundle } from "@hewntools/core/bundle.ts";
import { ownViews, parseLayout } from "@hewntools/core/widgets.ts";
import { openHome } from "@hewntools/cli/home.ts";
import { startSupervisor } from "@hewntools/cli/supervisor/index.ts";
import { notesSince } from "@hewntools/cli/upgrade.ts";
import { BUILDERS } from "@hewntools/cli/builders/cli-agents.ts";
import { findBrowser } from "@hewntools/cli/visual.ts";
import { readTree } from "@hewntools/cli/workbench.ts";
import { editJson, SEED } from "../helpers.ts";
import { freePort } from "../workerd-helpers.ts";
import { publicSignInSteps } from "./public-sign-in.ts";

const FIX = resolve(import.meta.dirname, "../fixtures");
const pw = createRequire(process.env.PLAYWRIGHT_NODE_MODULES ?? import.meta.url)("playwright-core");
const root = mkdtempSync(join(tmpdir(), "hewn-e2e-"));
const port = await freePort();
// Where the screenshots go: the temp folder (not always /tmp, and /tmp isn't always writable), or the folder asked for.
const SHOTS = process.env.SHOTS_DIR ?? tmpdir();
mkdirSync(SHOTS, { recursive: true });
const shot = (name: string) => join(SHOTS, `e2e-fr-${name}.png`);

// The builder: the Running Log seed, renamed to whatever was asked for; a change adds a line to it. It waits for `hold`.
let hold = Promise.resolve();
// Set: the next build's tests fail (on every attempt), and it's cleared.
let failNext = false;
// Set: a change keeps the tool's screen (the seed has none).
let keepUi = false;
// Set: the next build's files get this edit too, and it's cleared.
let editNext: ((ws: string) => void) | null = null;
// Hewn's own intake, in steps that set it (none runs otherwise). A tool's Change drawer is its thread, kept in Hewn
// (#482): a reply routed in the browser never reaches it, so steps whose drawer is read back, after a reload or from
// another page, answer here instead.
let intakeReply: ((req: IntakeRequest, signal?: AbortSignal) => IntakeReply | Promise<IntakeReply>) | null = null;
const builder: CapabilityBuilder = {
  name: "claude",
  build: async (job) => {
    await hold;
    // A widgets build adds none here: its page shows the widgets the tool has.
    if (job.kind === "widgets") return;
    const ui = keepUi && job.kind === "modify" ? JSON.parse(readFileSync(join(job.workspace, "app.json"), "utf8")).ui : undefined;
    cpSync(SEED, job.workspace, { recursive: true });
    editJson(join(job.workspace, "app.json"), (m) => {
      if (ui) m.ui = ui;
      m.id = job.capabilityId;
      m.name = job.capabilityId.split("-").map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");
    });
    if (job.kind === "modify") appendFileSync(join(job.workspace, "src", "index.ts"), "// Changed by request.\n");
    if (failNext) editJson(join(job.workspace, "tests", "cases.json"), (cases) => (cases[0].expect = { never: "this" }));
    const edit = editNext;
    editNext = null;
    edit?.(job.workspace);
  },
};
const real = process.env.E2E_REAL_BUILDER === "1";
const publicPort = await freePort();
const sv = await startSupervisor({
  home: openHome(root),
  // Never to hewn.tools from a test or a picture run.
  usageReport: false,
  port,
  publicPort,
  builders: real ? BUILDERS : { claude: builder },
  ...(real
    ? {}
    : {
        intake: () => async (req: IntakeRequest, _progress?: unknown, signal?: AbortSignal) => {
          if (!intakeReply) throw new Error("No intake in this step.");
          return intakeReply(req, signal);
        },
      }),
  log: real ? (l) => /build|attempt|promot|FAIL/i.test(l) && console.log(`  [hewn] ${l.slice(0, 160)}`) : () => {},
  keySource: "file",
  browser: "",
  ...(real
    ? {}
    : {
        tools: () => [
          { name: "claude" as const, label: "Claude Code", found: true, loggedIn: true },
          { name: "codex" as const, label: "Codex", found: false, fix: "Install it: npm install -g @openai/codex" },
        ],
      }),
});
await sv.admin("settings", { builder: "claude", intake: "claude", maxBuildAttempts: real ? 3 : 1 });
const base = `http://127.0.0.1:${port}`;
const web = `http://hewn.localhost:${port}`;
/**
 * A routed request, sent on to Hewn. The browser finds hewn.localhost by itself, but this request leaves from Node,
 * which would look the name up, and not every machine can (no DNS inside a sandbox). So it goes to the loopback
 * address, under the name the page used.
 */
const sendOn = async (r: any, extra: Record<string, unknown> = {}) => {
  const url: string = r.request().url();
  if (!url.startsWith(`${web}/`)) return r.fetch(extra);
  return r.fetch({ url: base + url.slice(web.length), headers: { ...(await r.request().allHeaders()), host: `hewn.localhost:${port}` }, ...extra });
};

const browser = await pw.chromium.launch({ executablePath: findBrowser() });
const page = await browser.newPage({ viewport: { width: 1000, height: 900 } });
/**
 * A request to Hewn from Node, as the page would ask: by the loopback address (Node can't look hewn.localhost up on
 * every machine), under the name the page uses and with its cookies (they belong to that name, so the browser's jar
 * wouldn't send them to the address).
 */
const askHewn = async (method: "get" | "delete", path: string, headers: Record<string, string> = {}) => {
  const cookie = (await page.context().cookies(web)).map((c: any) => `${c.name}=${c.value}`).join("; ");
  return page.request[method](`${base}${path}`, { headers: { host: `hewn.localhost:${port}`, cookie, ...headers } });
};
/**
 * Waits until `frame`, a tool's from before its page was opened again, is out of the page: each visit makes a new one.
 */
const frameGone = async (frame: any, what: string) => {
  for (let i = 0; !frame.isDetached(); i++) {
    if (i >= 75) throw new Error(`${what} is still in the page`);
    await page.waitForTimeout(200);
  }
};
/**
 * Every route's handler, on every page and context, lets go of one error: a request still on its way when its step
 * unroutes it (in its finally) has gone on to Hewn by itself, and answering it then throws "Route is already handled!"
 * outside the step, which ends the whole run (first seen after #550, three runs). Playwright's own way,
 * `unrouteAll({ behavior: "ignoreErrors" })`, takes every route of the page at once, where the steps unroute theirs one
 * by one, some in the middle of a step; no unroute here names a handler, so wrapping it changes no unroute. Any other
 * error is the handler's and still fails the run.
 */
for (const proto of [Object.getPrototypeOf(page), Object.getPrototypeOf(page.context())]) {
  const route = proto.route;
  proto.route = function (url: unknown, handler: (r: any, ...rest: any[]) => unknown, options?: unknown) {
    return route.call(this, url, async (r: any, ...rest: any[]) => {
      try {
        await handler(r, ...rest);
      } catch (e) {
        if (!/Route is already handled/.test((e as Error)?.message ?? "")) throw e;
      }
    }, options);
  };
}
/**
 * Tool names with their glyph (design/hewn/DESIGN-SYSTEM.md, Tool screens): on every page of the run, Hewn's own and
 * an Official tool's screen in its frame, a tool's name in the text (one installed, or one of the Official Tools) is
 * drawn with its icon: inside a .cap-ref (capRef), in the head of that tool's sheet, build or page beside its icon, or
 * beside a tool's icon (a tile's, a chip's) as a label that is the name and nothing else. Any
 * other is caught as the page draws, and fails the step it showed in, with the text and where it was. A connection is
 * named after its service, so only "<name> connection" is the connection: "your GitHub issues" or "on GitHub" is the
 * service. Left as they are: what's typed in a field, a <select>'s options, code, a conversation (the owner's and the
 * builder's own words), the page's <title>, a tool's own name on its own screen, an element marked data-bare-name
 * (words a builder or a model wrote, or a quoted terminal line), and every frame of a tool that isn't an Official one
 * (its screen is its builder's).
 */
type Named = { name: string; kind?: string };
const OFFICIAL = new Map(
  (JSON.parse(readFileSync(resolve(import.meta.dirname, "../../seeds/shelf.json"), "utf8")).tools as string[]).map((id) => [id, JSON.parse(readFileSync(resolve(import.meta.dirname, `../../seeds/${id}/app.json`), "utf8")) as Named]),
);
const bare: string[] = [];
// Until when the guard's bindings hold their answers (holdBareGuard).
let heldUntil = 0;
const held = async () => {
  while (Date.now() < heldUntil) await new Promise((r) => setTimeout(r, 100));
};
let names: { at: number; list: Promise<Named[]> } = { at: 0, list: Promise.resolve([]) };
/** The tools' names, asked for at most once a second; `fresh`: asked for now (a name just installed or renamed). */
const toolNames = (fresh = false) => {
  if (fresh || Date.now() - names.at > 1000) {
    // Asked for afresh and not answered: the names had before stay, so a name looked at again isn't checked against
    // the Official ones alone.
    const before = names;
    const installed = sv.admin("call", { method: "list", args: [] }).then((r: any) => r.result as Named[]);
    const merged = (mine: Named[]) => [...new Map([...OFFICIAL.values(), ...mine].map((c) => [c.name, { name: c.name, kind: c.kind }])).values()];
    names = { at: Date.now(), list: installed.then(merged, () => (fresh ? ((names = before), before.list) : merged([]))) };
  }
  return names.list;
};
const guarded = new WeakSet<object>();
const guardNames = async (ctx: any) => {
  if (guarded.has(ctx)) return;
  guarded.add(ctx);
  // What a page may check: Hewn's own (its own address), or an Official tool's frame (/apps/<id>/…), less its own name.
  await ctx.exposeBinding("__hewnNames", async (_: unknown, href: string, fresh = false) => {
    // Held first: every answer, null too, is a gesture in the frame that asked.
    await held();
    const u = new URL(href);
    if (u.host !== new URL(web).host && u.host !== new URL(base).host) return null;
    const tool = /^\/apps\/([a-z0-9-]+)\//.exec(u.pathname)?.[1];
    if (tool && !OFFICIAL.has(tool)) return null;
    const own = tool ? OFFICIAL.get(tool)?.name : undefined;
    return (await toolNames(fresh)).filter((n) => n.name !== own);
  });
  await ctx.exposeBinding("__hewnBare", async (_: unknown, seen: string) => {
    if (!bare.includes(seen)) bare.push(seen);
    await held();
  });
  await ctx.addInitScript(() => {
    if ((window as any).__bareGuard) return;
    // Not Hewn's words: what's typed, code, a conversation (the owner's and the builder's words), and what's marked.
    const skip = "input, textarea, select, option, title, script, style, noscript, code, pre, kbd, samp, .code-body, .thread, [data-bare-name], [aria-hidden=true]";
    const where = (el: Element) => {
      const path: string[] = [];
      for (let e: Element | null = el; e && e !== document.body && path.length < 4; e = e.parentElement) path.unshift(e.tagName.toLowerCase() + [...e.classList].slice(0, 2).map((c) => `.${c}`).join(""));
      return `${location.pathname}${location.hash} ${path.join(" > ")}`;
    };
    // What the page names bare by `list`, each as it's reported.
    const bareIn = (list: { name: string; kind?: string }[]) => {
      const found: string[] = [];
      const esc = (n: string) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      // Global: every name in a text node is checked, not only its first ("Long Host Counter and Host Counter").
      const words = new RegExp(`(?<![\\p{L}\\p{N}-])(${list.map((n) => (n.kind === "connection" ? `${esc(n.name)} connection` : esc(n.name))).join("|")})(?![\\p{L}\\p{N}-])`, "gu");
      const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let t = walk.nextNode(); t; t = walk.nextNode()) {
        const el = t.parentElement;
        const text = t.textContent ?? "";
        const all = el ? [...text.matchAll(words)] : [];
        if (!all.length || !el || el.closest(skip) || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
        // With its glyph: in a .cap-ref; in the head of what that tool is, beside its icon (a sheet's, a build's, a page's:
        // "Install Idea Tracker", "Tab Notes · v6"); or with a tool's icon beside it (two levels up) as a label that is the
        // name alone, or a heading.
        const head = el.closest(".sheet-head, .build-head, .info-head");
        const glyph = !!el.closest(".cap-ref") || !!head?.querySelector(".app-icon");
        for (const m of all) {
          let ok = glyph;
          const label = text.trim().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "") === m[1] || !!el.closest("h1, h2, h3, .sheet-title, .drawer-title, .proposal-row > .grow > .strong");
          for (let e: Element | null = el.parentElement, i = 0; !ok && label && e && i < 2; e = e.parentElement, i++) ok = !!e.querySelector(".app-icon");
          if (!ok) found.push(`"${m[1]}" bare in "${text.trim().slice(0, 120)}" at ${where(el)}`);
        }
      }
      return found;
    };
    // `now` (a step's end): the names asked for now, so a tool installed or renamed in the last second is checked too.
    const scan = async (now = false) => {
      const list: { name: string; kind?: string }[] | null = await (window as any).__hewnNames(location.href, now).catch(() => null);
      if (!list?.length || !document.body) return;
      const found = bareIn(list);
      if (!found.length) return;
      if (now) return void found.forEach((seen) => (window as any).__hewnBare(seen));
      // Looked again with the names asked for now: the list is a second old at most, and a tool installed or renamed
      // in that second ("Long Host Counter") isn't in it yet, so a name inside its name ("Host Counter") looked bare.
      const fresh: { name: string; kind?: string }[] | null = await (window as any).__hewnNames(location.href, true).catch(() => null);
      for (const seen of bareIn(fresh?.length ? fresh : list)) (window as any).__hewnBare(seen);
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const soon = () => (clearTimeout(timer), (timer = setTimeout(() => scan(), 200)));
    (window as any).__bareGuard = scan;
    new MutationObserver(soon).observe(document, { subtree: true, childList: true, characterData: true });
  });
};
await guardNames(page.context());
/**
 * Playwright answers the guard's bindings as a user gesture (CDP userGesture), which Chrome counts as a click for 5 s,
 * in the frame and in Hewn's page over it. A step that waits for something done without a click holds the guard's
 * answers for `ms`, in every frame and every page (0: lets them go). A scan held meanwhile ends once they're let go.
 * A step also holds them while a page still shows a tool that's just gone, whose name the tools' names no longer have.
 */
const holdBareGuard = (ms: number) => void (heldUntil = ms ? Date.now() + ms : 0);
for (const make of ["newContext", "newPage"] as const) {
  const made = (browser as any)[make].bind(browser);
  (browser as any)[make] = async (...args: unknown[]) => {
    const x = await made(...args);
    await guardNames(make === "newPage" ? x.context() : x);
    return x;
  };
}

// The main page's trail, printed when a step fails: every address it goes to (navigations, history.pushState and
// replaceState, with who called them, hashchange) and which page it draws (its <main>'s class, "busy" while loading),
// each with the time since the run began. A step that waits for a page that never comes (hewn #257) then says what
// was drawn instead, and what navigated there.
const began = Date.now();
const trail: string[] = [];
const mark = (line: string) => (trail.push(`${String(Date.now() - began).padStart(8)} ${line}`), trail.length > 200 && trail.shift());
page.on("framenavigated", (f: any) => f === page.mainFrame() && mark(`nav ${f.url().replace(/^https?:\/\/[^/]+/, "").replace(/([?&]ticket=)[^&#]+/, "$1…")}`));
page.on("console", (m: any) => m.text().startsWith("[trail] ") && mark(m.text().slice(8)));
await page.addInitScript(() => {
  // The main page only: a tool's frame (and any inside it) runs as it would without the test.
  if (window !== window.top) return;
  for (const k of ["pushState", "replaceState"] as const) {
    const orig = history[k].bind(history);
    // Who called it: the web client's rewrite() (frame.js), then the page that asked it to.
    history[k] = (...a: any[]) => (console.log(`[trail] ${k} ${a[2]} ${new Error().stack?.split("\n").slice(2, 4).map((l) => l.trim()).join(" ") ?? ""}`), orig(...(a as [any, string, string])));
  }
  addEventListener("hashchange", () => console.log(`[trail] hashchange ${location.hash}`));
  // What the page on screen still waits for: its fetches whose answers haven't ended (a JSON answer or a stream) and its
  // event streams open, each with when it began. A page that waits for an answer that never comes draws nothing, and a
  // browser opens at most six connections to one host at a time (hewn #405). This document's own: a navigation ends them.
  const open = new Map<number, string>();
  let seq = 0;
  const since = () => `${Math.round(performance.now())}ms`;
  (window as any).hewnOpen = () => [`(now ${since()})`, ...open.values()];
  const origFetch = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const id = ++seq;
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    open.set(id, `${since()} fetch ${init?.method ?? (input instanceof Request ? input.method : "GET")} ${url.replace(location.origin, "")}`);
    const done = () => void open.delete(id);
    return origFetch(input, init).then(
      (res) => {
        // Open until its body ends (a JSON answer read to its end, a stream closed), read from a copy so the page's is
        // untouched.
        if (!res.body) return done(), res;
        const reader = res.clone().body!.getReader();
        const drain = (): Promise<void> => reader.read().then((r) => (r.done ? void done() : drain()), done);
        void drain();
        return res;
      },
      (e) => (done(), Promise.reject(e)),
    );
  };
  const OrigES = window.EventSource;
  window.EventSource = class extends OrigES {
    constructor(url: string | URL, init?: EventSourceInit) {
      super(url, init);
      const id = ++seq;
      open.set(id, `${since()} events ${String(url).replace(location.origin, "")}`);
      const close = this.close.bind(this);
      this.close = () => (open.delete(id), close());
      this.addEventListener("error", () => this.readyState === OrigES.CLOSED && open.delete(id));
    }
  } as typeof EventSource;
  // A draw: a new <main>, or the one there turning busy or ready (busy as the web client's own view() tells it: the
  // <main> or anything in it marked aria-busy, a loading skeleton).
  let main: Element | null = null;
  let drawn = "";
  const ready = new WeakSet<Element>();
  new MutationObserver(() => {
    const m = document.querySelector("#app main");
    const busy = !!m && (m.matches('[aria-busy="true"]') || !!m.querySelector('[aria-busy="true"]'));
    const now = m ? `${m.className || "(no class)"}${busy ? " busy" : ""}` : "none";
    // A page drawn (again) by a route(): each <main> counted once, when it's first ready (not the router's loading draw,
    // nor a page's own skeleton), by its class, for a step that checks a page is drawn once.
    // Home drawn again keeps its <main> and its grid (smoke 0.4.17 #15): there each drawing is told by its own New tile.
    const key = m?.querySelector(':scope.home .home-grid:not(.folder-grid) > a[href="#/new"]') ?? m;
    if (m && key && !busy && !ready.has(key)) {
      ready.add(key);
      const draws = ((window as any).hewnDraws ??= {});
      for (const k of m.classList) draws[k] = (draws[k] ?? 0) + 1;
    }
    if (m !== main || now !== drawn) console.log(`[trail] drawn ${now} at ${location.hash}${m !== main ? " (new)" : ""}`), (main = m), (drawn = now);
  }).observe(document, { childList: true, subtree: true });
});
let failed = false;
// The part asked for (E2E_PART=n/total), and the part the steps being read belong to: 0 for those every part runs.
const PART = /^(\d+)\/(\d+)$/.exec(process.env.E2E_PART ?? "");
const onlyPart = PART ? Number(PART[1]) : 0;
if (process.env.E2E_PART && (!PART || onlyPart < 1 || onlyPart > Number(PART[2]))) throw new Error(`E2E_PART is ${process.env.E2E_PART}: it takes n/total, as 2/4`);
let inPart = 0;
let parts = 0;
/** The steps from here on are part `n`'s. */
const part = (n: number) => void (inPart = parts = n);
/** The main page's fetches and event streams still open (see hewnOpen above); an answer of its own if the page won't say. */
const stillOpen = (): Promise<string[]> =>
  Promise.race([page.evaluate(() => ((window as any).hewnOpen?.() ?? ["(no list on this page)"]) as string[]), new Promise<string[]>((ok) => setTimeout(() => ok(["(the page didn't answer in 5 s)"]), 5000).unref())]).catch((e: Error) => [`(${e.message.split("\n")[0]})`]);
/**
 * The tools list asked for afresh, from here and from the main page (not the page's own copy, which a request that never
 * came back holds): Hewn not answering here is Hewn; answering here but not to the page is the browser's way there.
 */
const askAfresh = async () => {
  const within = (p: Promise<string>) => {
    const t0 = Date.now();
    return Promise.race([p, new Promise<string>((ok) => setTimeout(() => ok("no answer"), 5000).unref())])
      .catch((e: Error) => `failed: ${e.message.split("\n")[0]}`)
      .then((r) => `${r} after ${Date.now() - t0} ms`);
  };
  const cookie = await page
    .context()
    .cookies(web)
    .then((cs: any[]) => cs.map((c) => `${c.name}=${c.value}`).join("; "))
    .catch(() => "");
  const here = within(
    new Promise<string>((ok, no) => {
      const q = httpRequest(`${base}/api/capabilities`, { headers: { host: `hewn.localhost:${port}`, cookie, "x-hewn-ui": "1" }, timeout: 6000 }, (r) => (r.resume(), r.on("end", () => ok(`${r.statusCode}`))));
      q.on("error", no).on("timeout", () => q.destroy(new Error("timed out")));
      q.end();
    }),
  );
  const there = within(page.evaluate(() => fetch("/api/capabilities", { headers: { "x-hewn-ui": "1" } }).then((r) => `${r.status}`)));
  return `from here: ${await here}; from the page: ${await there}`;
};
/** How many times Home has been drawn, by the trail's count. */
const homeDraws = () => page.evaluate(() => ((window as any).hewnDraws?.home ?? 0) as number);
/** Get started's screen (#478): the tool a new Hewn installs and opens. */
const getStarted = () => page.frameLocator(".app-frame");
/**
 * Home's motions have ended (a tile sliding to its place, an open folder growing out of its tile): a box read now is
 * where the thing stays. Edit Home's wiggle, which never ends, doesn't count.
 */
const settled = (p: any) => p.waitForFunction(() => !document.getAnimations().some((a) => a.playState === "running" && a.effect?.getTiming().iterations !== Infinity));
const step = async (name: string, fn: () => Promise<void>, { alsoIn = [] }: { alsoIn?: number[] } = {}) => {
  if (onlyPart && inPart && inPart !== onlyPart && !alsoIn.includes(onlyPart)) return;
  bare.length = 0;
  try {
    await fn();
    // What the main page shows as the step ends is read now, not as the next step's.
    // With the names asked for now: a tool installed or renamed under a second ago is in them.
    for (const f of page.frames()) await f.evaluate(() => (window as any).__bareGuard?.(true)).catch(() => {});
    if (bare.length) {
      const seen = bare.splice(0);
      if (process.env.E2E_BARE_NAMES === "report") console.log(`  bare names, ${name.slice(0, 60)}:\n${seen.map((s) => `    ${s}`).join("\n")}`);
      else throw new Error(`a tool's name without its glyph: ${seen.join(" · ")}`); // one line: a failure prints its first
    }
    console.log("✔", name);
    if (process.env.OPEN_REQUESTS) console.log(`   open: ${(await stillOpen()).join(" | ")}`);
  } catch (e) {
    failed = true;
    console.log("✖", name, (e as Error).message.split("\n")[0]);
    if (process.env.E2E_STACK) console.log((e as Error).stack);
    console.log(`the main page's trail, last ${Math.min(trail.length, 80)} lines:\n${trail.slice(-80).join("\n")}`);
    console.log(`what that page still waits for, with when each began by its own clock:\n${(await stillOpen()).join("\n")}`);
    console.log(`Hewn's tools list asked for now, ${await askAfresh()}`);
    await page.screenshot({ path: shot("fail") });
    throw e;
  }
};

// An agent that asks to connect (as Claude Code would), and its token once approved.
const redirect = "http://127.0.0.1:59997/callback";
const verifier = "e2e-verifier-".padEnd(60, "x");
let agentReq: { id: string; secret: string; clientId: string } | undefined;
const askToConnect = async () => {
  const reg = await (await fetch(`${base}/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "Claude Code (hewn)", redirect_uris: [redirect], token_endpoint_auth_method: "none" }) })).json();
  const q = new URLSearchParams({ client_id: reg.client_id, response_type: "code", redirect_uri: redirect, code_challenge: pkceChallenge(verifier), code_challenge_method: "S256", scope: "discover invoke create modify", state: "s" });
  const html = await (await fetch(`${base}/authorize?${q}`)).text();
  agentReq = { id: /id:"([^"]+)"/.exec(html)![1], secret: /secret:"([^"]+)"/.exec(html)![1], clientId: reg.client_id };
};
/** What the Inbox says about a tool, if anything (as the owner's page reads it). */
const inboxNeed = (id: string) =>
  page.evaluate(async (id: string) => ((await (await fetch("/api/inbox", { headers: { "x-hewn-ui": "1" } })).json()).needs as { capabilityId?: string; detail: string; action: string }[]).find((n) => n.capabilityId === id), id);
/** A request of the owner's page to Hewn's API: its status and its JSON (null when it has none). */
const ownerApi = (path: string, method = "GET", body?: unknown) =>
  page.evaluate(([path, method, body]: [string, string, string | null]) => fetch(`/api${path}`, { method, headers: { "x-hewn-ui": "1", "content-type": "application/json" }, ...(body ? { body } : {}) }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) })), [path, method, body === undefined ? null : JSON.stringify(body)] as [string, string, string | null]);
/** Its JSON when it answered 200; anything else fails, saying `what` was asked. */
const okJson = async (what: string, r: Promise<{ status: number; json: any }>) => {
  const res = await r;
  if (res.status !== 200) throw new Error(`${what}: ${res.status} ${JSON.stringify(res.json)}`);
  return res.json;
};
/** A browser's screenshot (8-bit RGB or RGBA PNG, not interlaced) as pixels: its size and each pixel's red, green and blue. */
const pngPixels = (png: Buffer) => {
  let at = 8;
  let [width, height, type] = [0, 0, 0];
  const data: Buffer[] = [];
  while (at < png.length) {
    const len = png.readUInt32BE(at);
    const kind = png.toString("ascii", at + 4, at + 8);
    const body = png.subarray(at + 8, at + 8 + len);
    if (kind === "IHDR") [width, height, type] = [body.readUInt32BE(0), body.readUInt32BE(4), body[9]];
    if (kind === "IDAT") data.push(body);
    at += 12 + len;
  }
  const bpp = type === 6 ? 4 : 3;
  const row = width * bpp;
  const raw = inflateSync(Buffer.concat(data));
  const px = Buffer.alloc(row * height);
  const paeth = (a: number, b: number, c: number) => {
    const p = a + b - c;
    const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (row + 1)];
    for (let x = 0; x < row; x++) {
      const a = x >= bpp ? px[y * row + x - bpp] : 0;
      const b = y ? px[(y - 1) * row + x] : 0;
      const c = x >= bpp && y ? px[(y - 1) * row + x - bpp] : 0;
      px[y * row + x] = (raw[y * (row + 1) + 1 + x] + [0, a, b, (a + b) >> 1, paeth(a, b, c)][filter]) & 255;
    }
  }
  return { width, height, at: (x: number, y: number) => [...px.subarray(y * row + x * bpp, y * row + x * bpp + 3)] };
};
/** A Home entry as the layout stores it (without what the server adds to it). */
const storedEntry = (e: any) =>
  e.type === "folder" ? { type: "folder", key: e.key, name: e.name, ids: e.ids } : e.type === "icon" ? { type: "icon", id: e.id, ...(e.hidden ? { hidden: true } : {}) } : { type: "widget", key: e.key, id: e.id, widget: e.widget, size: e.size, ...(e.input ? { input: e.input } : {}) };
let token: string | undefined;
const agentToken = async () => {
  if (token) return token;
  const poll = await (await fetch(`${base}/authorize/poll`, { method: "POST", body: new URLSearchParams({ id: agentReq!.id, secret: agentReq!.secret }) })).json();
  const code = new URL(poll.redirect).searchParams.get("code")!;
  const t = await (await fetch(`${base}/token`, { method: "POST", body: new URLSearchParams({ grant_type: "authorization_code", code, code_verifier: verifier, client_id: agentReq!.clientId, redirect_uri: redirect }) })).json();
  return (token = t.access_token as string);
};

try {
  // Requests to the intake from any of the page's tabs: a box filled for the owner is never sent (#839, #840).
  let toIntake = 0;
  page.context().on("request", (r: any) => void (new URL(r.url()).pathname === "/api/intake" && r.method() === "POST" && toIntake++));
  await step("fresh Hewn: hewn open lands on Home, with the Get started tile and the widget of the six steps, an Official tool Hewn installed by itself (#478, follow-up to #839, r6)", async () => {
    const { ticket } = await sv.admin("web-ticket", {});
    await page.goto(`${web}/auth?ticket=${ticket}`);
    await page.locator(".tile-label", { hasText: "Get started" }).waitFor({ timeout: 60_000 });
    // Home stays Home: Get started opens only when the owner opens it.
    await page.waitForTimeout(800);
    if (/#\/(app|c)\//.test(page.url()) || !(await page.locator(".tile-label", { hasText: "Get started" }).isVisible())) throw new Error(`Home went on to ${page.url()}`);
    await page.goto(`${web}/#/app/get-started`);
    await getStarted().getByRole("heading", { name: "Pick your first app" }).waitFor();
    for (const step of ["Install an app", "Open it", "Let an agent use it", "Change it", "Choose what waits for you", "Finish setup"]) await getStarted().getByRole("button", { name: step }).waitFor();
    const s = await page.evaluate(() => fetch("/api/settings", { headers: { "x-hewn-ui": "1" } }).then((r) => r.json()));
    if (s.jobsChosen?.length || s.firstRunDone) throw new Error(`chosen before the owner chose: ${JSON.stringify(s.jobsChosen)}`);
    // On Home, beside the tile, the widget of the six steps (r6), and a tap on the widget opens Get started at the first step not done (#next).
    await page.goto(`${web}/#/`);
    const widget = async () => {
      for (let i = 0; i < 80; i++) {
        for (const f of page.frames()) if (f.url().includes("widget-frame") && (await f.getByText("of 6 done", { exact: true }).count().catch(() => 0))) return f;
        await page.waitForTimeout(250);
      }
      throw new Error("Home has no Get started widget");
    };
    const steps = await (await widget()).locator(".gsw li").allTextContents();
    if (steps.join("|") !== "Install an app|Open it|Let an agent use it|Change it|Choose what waits for you|Finish setup") throw new Error(`the widget's steps: ${steps.join(" | ")}`);
    const box = await page.locator(".home-grid iframe[src='/widget-frame']").first().boundingBox();
    await page.mouse.click(box!.x + 60, box!.y + 200);
    await page.waitForURL(/#\/app\/get-started\?at=next$/);
    await getStarted().getByRole("heading", { name: "Pick your first app" }).waitFor();
    await page.screenshot({ path: shot("welcome") });
  });

  await step("an agent asks to connect: the Inbox has it, a Request sheet shows its code", async () => {
    await askToConnect();
    // Home has the Inbox (Get started's page doesn't).
    await page.goto(`${web}/#/`);
    await page.locator(".inbox-count:not([hidden])").waitFor({ timeout: 20_000 });
    await page.locator(".inbox-btn").click();
    const row = page.locator(".inbox-row", { hasText: "wants to connect" });
    // "Claude Code (hewn)" is Claude Code: its logo, not the letters "CL".
    await row.locator(".icon-mask.logo").waitFor();
    await row.click();
    const sheet = page.locator("dialog[open]", { hasText: "Claude Code (hewn) wants to connect" });
    await sheet.waitFor();
    await sheet.locator(".app-icon .icon-mask.logo").first().waitFor();
    const code = (await sheet.locator(".user-code").textContent())!.trim();
    if (!/^[A-Z0-9]{3}-[A-Z0-9]{3}$/.test(code)) throw new Error(`code ${code}`);
    // No style set up in Get started yet: the sheet doesn't ask how its new tools and changes go live (#506).
    if (await sheet.getByText("New apps and changes").count()) throw new Error("the sheet asked for an approval mode with no style set");
    await sheet.getByRole("checkbox", { name: "Make new ones" }).uncheck();
    await page.screenshot({ path: shot("approval") });
    await sheet.getByRole("button", { name: "Approve" }).click();
    await sheet.waitFor({ state: "detached" });
    const agents = await sv.admin("call", { method: "agents", args: [] });
    const a = agents.result.find((x: any) => x.id === "claude-code");
    if (!a || a.scopes.includes("create")) throw new Error(`approved as ${JSON.stringify(a?.scopes)}`);
    await page.goto(`${web}/#/agents`);
    // Its lines say what it may do: no chip says it again (only the builder's job is a chip).
    const agentRow = page.locator(".agent-row", { hasText: "Claude Code" });
    await agentRow.locator(".sub").waitFor();
    if (await agentRow.getByText("uses your apps").count()) throw new Error("the agent row still has the uses your apps chip");
  });

  await step("an agent's sheet: its new tools and changes, a switch of Checking required and Auto Mode, the line under it saying what the chosen one does", async () => {
    await page.locator(".agent-row", { hasText: "Claude Code" }).click();
    const sheet = page.locator("dialog[open]", { hasText: "New apps and changes" });
    await sheet.waitFor();
    // A switch of two: the line under it says what the chosen one does.
    const modeButton = (name: string) => sheet.getByRole("group", { name: "New apps and changes" }).getByRole("button", { name, exact: true });
    await sheet.getByText("Everything waits for your approval.").waitFor();
    const mode = async () => (await sv.admin("call", { method: "agents", args: [] })).result.find((x: any) => x.id === "claude-code").approvalMode;
    const until = async (want: string) => {
      for (let i = 0; i < 50 && (await mode()) !== want; i++) await new Promise((r) => setTimeout(r, 100));
      if ((await mode()) !== want) throw new Error(`approval mode ${await mode()}, not ${want}`);
    };
    if ((await modeButton("Checking required").getAttribute("aria-pressed")) !== "true") throw new Error("not on Checking required at first");
    await modeButton("Auto Mode").click();
    await until("live");
    // Each sentence on its own line.
    await sheet.getByText("Goes live once the automated checks pass.", { exact: true }).waitFor();
    await sheet.getByText("New access, new settings, connections and changes to apps with HITL still wait for you.", { exact: true }).waitFor();
    if ((await modeButton("Auto Mode").getAttribute("aria-pressed")) !== "true") throw new Error("Auto Mode isn't shown as chosen");
    await page.screenshot({ path: shot("agent-mode") });
    await modeButton("Checking required").click();
    await until("wait");
    await sheet.getByText("Everything waits for your approval.").waitFor();
    await sheet.getByRole("button", { name: "Done" }).click();
    await sheet.waitFor({ state: "detached" });
  });

  await step("Get started: Ask for this change… on an app not installed says so and asks nothing; installed, the first asks who builds, in Hewn's own sheet, where Codex can't be picked and says how to fix, then the app's Change box holds the words, unsent (#478, #839)", async () => {
    // Before part(1), yet it installs and deletes its own Habits: once, in part 2, beside hewn.change (the parts have a
    // time limit each). Elsewhere, who builds is saved as its picker saves it (Claude Code), for the steps after.
    if (onlyPart && onlyPart !== 2) {
      const put = await page.evaluate(() =>
        fetch("/api/settings", { method: "PUT", headers: { "x-hewn-ui": "1", "content-type": "application/json" }, body: JSON.stringify({ intake: "claude", builder: "claude", jobsChosen: ["intake", "builder"] }) }).then((r) => r.status),
      );
      if (put !== 200) throw new Error(`saving who builds answered ${put}`);
      return;
    }
    // The agent's sheet just closed on Agents, whose page used to draw itself again once the sheet's promise settled,
    // on whatever page was shown by then, closing the picker opened in between (hewn #327).
    await page.goto(`${web}/#/app/get-started`);
    // Its first step: a part left out shows no word ("false" once showed under the doors).
    await getStarted().getByRole("heading", { name: "Pick your first app" }).waitFor();
    const stray = (await getStarted().locator("body").innerText()).match(/^(false|null|undefined)$/m);
    if (stray) throw new Error(`Get started's first step shows "${stray[0]}"`);
    const toChange = async () => {
      await getStarted().getByRole("button", { name: "Change it" }).click();
      await getStarted().getByRole("heading", { name: "Change any app" }).waitFor();
    };
    await toChange();
    // Habits isn't installed yet: nothing opens, not even who builds, and the step says so, with Install beside it.
    await getStarted().getByRole("button", { name: "Ask for this change…" }).first().click();
    const said = getStarted().locator(".said", { hasText: "Habits isn't installed." });
    await said.waitFor();
    await said.getByRole("button", { name: "Install Habits" }).waitFor();
    if (await page.locator("dialog[open]").count()) throw new Error("a sheet opened for a change to an app not installed");
    if (!/#\/app\/get-started/.test(page.url())) throw new Error(`Get started's change went on to ${page.url()}`);
    try {
      // Installed from its first step, with one tap: Get started goes on to the app's step.
      await getStarted().getByRole("button", { name: "Install an app" }).click();
      const habits = getStarted().getByRole("list", { name: "Official Apps" }).locator('li[data-app="habits"]');
      await habits.getByRole("button", { name: "Install" }).click();
      await getStarted().getByRole("heading", { name: "Habits is ready" }).waitFor({ timeout: 60_000 });
      await toChange();
      // No builder yet: who builds comes first, in Hewn's own sheet.
      toIntake = 0;
      await getStarted().getByRole("button", { name: "Ask for this change…" }).first().click();
      const picker = page.locator("dialog[open]", { hasText: "Who builds apps?" });
      await picker.waitFor();
      if (!real) {
        if (!(await picker.locator("label.job-option", { hasText: "Codex" }).locator("input").isDisabled())) throw new Error("Codex (not installed) can be picked");
        await picker.getByText(/Install it/).waitFor();
      }
      await picker.locator("label.job-option", { hasText: "Claude Code" }).locator("input").check();
      await picker.getByRole("button", { name: "Use Claude Code" }).click();
      await picker.waitFor({ state: "detached" });
      // Picked: Habits opens with the words in its own Change box, and nothing is sent.
      await page.waitForURL(/#\/app\/habits\?change=1&guide=get-started$/);
      const box = page.locator(".drawer textarea").first();
      await box.waitFor();
      if ((await box.inputValue()) !== "Add a weekly chart of my check-ins") throw new Error(`Habits' Change box holds ${JSON.stringify(await box.inputValue())}`);
      await page.waitForTimeout(800);
      if (toIntake) throw new Error(`the first Ask for this change… sent the box ${toIntake} times`);
      await page.screenshot({ path: shot("agents") });
    } finally {
      // Not installed again, for the install step later.
      await page.evaluate(async () => {
        const headers = { "x-hewn-ui": "1", "content-type": "application/json" };
        await fetch("/api/capabilities/habits", { method: "DELETE", headers, body: JSON.stringify({ confirm: "habits" }) });
        await fetch("/api/capabilities/habits/purge", { method: "POST", headers, body: JSON.stringify({ confirm: "habits" }) });
        await fetch("/api/capabilities/get-started/invoke", { method: "POST", headers, body: JSON.stringify({ operation: "save_progress", input: { path: null, screen: "install" } }) });
      });
      // The way back to Get started goes.
      await page.evaluate(() => sessionStorage.clear());
    }
  });

  await step("Settings › AI: one Builds apps row; pick its model", async () => {
    await page.goto(`${web}/#/settings/ai`);
    const row = page.locator(".setting", { hasText: "Builds apps" }).first();
    await row.getByRole("button", { name: "Model…" }).click();
    const sheet = page.locator("dialog[open]", { hasText: "Model for building apps" });
    // The row labelled exactly "Fable" (the "Other…" row's example name, claude-fable-5-1, contains it too).
    await sheet.locator("label.job-option").filter({ has: page.getByText("Fable", { exact: true }) }).locator("input").check();
    await sheet.getByLabel("Effort").selectOption("high");
    await sheet.getByRole("button", { name: "Save" }).click();
    await row.getByText(/ with Fable at high effort\.$/).waitFor();
    await page.locator(".toast", { hasText: "Claude Code builds apps with Fable at high effort." }).waitFor();
    await page.locator(".setting", { hasText: "Agents may ask for" }).getByText(/^5 models$/).waitFor();
    await page.screenshot({ path: shot("ai") });
    // The row in each state a builder can be in, from tool lists stubbed: one sentence, the place as its subject, the
    // command (if any) in a block under it (#900).
    const docker = "docker compose exec hewn hewn builder sign-in claude";
    // Where Hewn runs, as the page words it: "this Mac" on a Mac, "this computer" elsewhere (the Linux runners).
    const here = /Mac/i.test(await page.evaluate(() => navigator.platform)) ? "this Mac" : "this computer";
    const states: [string, Record<string, unknown>, string | null][] = [
      [`Claude Code on ${here} is not signed in.`, { loggedIn: false, fix: "Not signed in.", command: "hewn builder sign-in claude" }, "hewn builder sign-in claude"],
      [`Claude Code on ${here} is not installed.`, { found: false, loggedIn: undefined, command: "npm install -g @anthropic-ai/claude-code" }, "npm install -g @anthropic-ai/claude-code"],
      ["Claude Code in Docker is not signed in.", { image: true, loggedIn: false, command: docker, signInWaits: true }, docker],
      ["Claude Code in Docker is downloading…", { image: true, found: false, loggedIn: undefined, fetchable: true, fetching: true, command: undefined }, null],
      ["Claude Code in Docker is not downloaded.", { image: true, found: false, loggedIn: undefined, fetchable: true, command: undefined }, null],
      ["Claude Code in Docker didn't download.", { image: true, found: false, loggedIn: undefined, fetchable: true, fetchFailed: "the volume for builders is full", command: undefined }, null],
      ["Claude Code in Docker with Fable at high effort.", { image: true }, null],
    ];
    for (const [words, change, command] of states) {
      await page.context().route("**/api/tools", async (route: any) => {
        const r = await sendOn(route);
        const tools = (await r.json()) as { name: string }[];
        return route.fulfill({ response: r, body: JSON.stringify(tools.map((t) => (t.name === "claude" ? { ...t, ...change } : t))) });
      });
      await page.goto(`${web}/#/`);
      await page.goto(`${web}/#/settings/ai`);
      await row.locator(".sub", { hasText: words }).waitFor();
      const block = page.locator(".setting-command .command-block > span");
      if (command && (await block.textContent()) !== command) throw new Error(`under "${words}" the command reads ${await block.textContent()}`);
      if (!command && (await block.count())) throw new Error(`"${words}" has a command under it`);
      if (change.fetchFailed) await page.locator(".setting-command", { hasText: "The volume for builders is full." }).waitFor();
      await page.context().unroute("**/api/tools");
    }
    await page.goto(`${web}/#/`);
    await page.goto(`${web}/#/settings/ai`);
    await row.getByText(/ with Fable at high effort\.$/).waitFor();
    // Change… closed and straight on to Home: Settings draws itself again only while it's shown, so Home is drawn once,
    // and the picker opened there right away isn't closed by a late route() (hewn #335).
    await row.getByRole("button", { name: "Change" }).click();
    const picker = page.locator("dialog[open]", { hasText: "Who builds apps?" });
    await picker.waitFor();
    const before = await homeDraws();
    await picker.getByRole("button", { name: "Cancel" }).click();
    await picker.waitFor({ state: "detached" });
    await page.goto(`${web}/#/`);
    await page.locator(".tile-label", { hasText: "Get started" }).waitFor();
    const drawn = (await homeDraws()) - before;
    if (drawn !== 1) throw new Error(`Home was drawn ${drawn} times after Settings' picker`);
  });

  await step("Settings › AI: Second look for new apps is Critique and craft at first; Critique only and Off set the passes, and back", async () => {
    await page.goto(`${web}/#/settings/ai`);
    const row = () => page.locator(".setting", { hasText: "Second look for new apps" });
    const passes = () => page.evaluate(() => fetch("/api/settings", { headers: { "x-hewn-ui": "1" } }).then((r) => r.json()).then((x) => JSON.stringify(x.buildPasses)));
    await row().locator('button[aria-pressed="true"]', { hasText: "Critique and craft" }).waitFor();
    for (const [label, want] of [["Critique only", '["critique"]'], ["Off", "[]"], ["Critique and craft", '["critique","craft"]']]) {
      await row().getByRole("button", { name: label, exact: true }).click();
      await row().locator('button[aria-pressed="true"]', { hasText: label }).waitFor();
      for (let i = 0; i < 50 && (await passes()) !== want; i++) await page.waitForTimeout(100);
      if ((await passes()) !== want) throw new Error(`${label}: the passes are ${await passes()}, not ${want}`);
      if (label === "Critique only") await page.screenshot({ path: shot("second-look") });
    }
    if (/buildPasses|critique"|craft"/.test((await row().textContent()) ?? "")) throw new Error("the row shows the setting's key or its values");
    // Set elsewhere: as a set (twice, any order), and the craft alone shows as itself until another is chosen.
    for (const [set, pressed] of [[["critique", "critique"], "Critique only"], [["craft", "critique"], "Critique and craft"], [["craft"], "Craft only"]] as const) {
      await sv.admin("settings", { buildPasses: set });
      await page.reload();
      await row().locator('button[aria-pressed="true"]', { hasText: pressed }).waitFor();
    }
    await row().getByRole("button", { name: "Critique and craft", exact: true }).click();
    await row().locator('button[aria-pressed="true"]', { hasText: "Critique and craft" }).waitFor();
    for (let i = 0; i < 50 && (await passes()) !== '["critique","craft"]'; i++) await page.waitForTimeout(100);
    // Saved, the page draws the row again: Craft only has gone.
    await row().getByRole("button", { name: "Craft only" }).waitFor({ state: "detached", timeout: 5000 });
    // On a phone its choice goes under its words, as wide as its buttons (as Reading code's), inside the page.
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await ctx.addCookies(await page.context().cookies());
    const phone = await ctx.newPage();
    try {
      await phone.goto(`${web}/#/settings/ai`);
      const seg = phone.locator(".setting", { hasText: "Second look for new apps" }).locator(".segmented");
      await seg.waitFor();
      const [s, r] = [await seg.boundingBox(), await phone.locator(".setting", { hasText: "Second look for new apps" }).boundingBox()];
      const buttons = await seg.locator("button").evaluateAll((bs: Element[]) => bs.reduce((w: number, b: Element) => w + b.getBoundingClientRect().width, 0));
      if (!s || !r || s.x + s.width > 390 || s.width > buttons + 16) throw new Error(`the choice on a phone: ${JSON.stringify({ s, r, buttons })}`);
      // Reading code's choice goes under its words too: beside them, it squeezed them to a word or two a line.
      const reading = phone.locator(".setting", { hasText: "Reading code" });
      const [words, choice] = [await reading.locator(".grow").boundingBox(), await reading.locator(".segmented").boundingBox()];
      if (!words || !choice || choice.y < words.y + words.height || choice.x + choice.width > 390) throw new Error(`Reading code on a phone: ${JSON.stringify({ words, choice })}`);
      await phone.screenshot({ path: shot("second-look-phone") });
    } finally {
      await ctx.close();
    }
    await page.goto(`${web}/#/`);
  });

  await step("Settings › AI: two saves that end close together each draw the page: the one held back shows its choice too (hewn #335)", async () => {
    await page.goto(`${web}/#/settings/ai`);
    const reading = page.locator(".setting", { hasText: "Reading code" });
    const looking = page.locator(".setting", { hasText: "Second look for new apps" });
    await reading.locator('button[aria-pressed="true"]', { hasText: "Every time" }).waitFor();
    // Reading code's save waits at the network until let go; Second look's goes through and draws the page meanwhile.
    let letGo!: () => void;
    const held = new Promise<void>((go) => (letGo = go));
    let holding = false;
    await page.route("**/api/settings", async (r: any) => {
      if (r.request().method() === "PUT" && /codeReading/.test(r.request().postData() ?? "") && !holding) (holding = true), await held;
      await r.continue();
    });
    try {
      await reading.getByRole("button", { name: "When I ask", exact: true }).click();
      for (let i = 0; i < 50 && !holding; i++) await page.waitForTimeout(50);
      if (!holding) throw new Error("Reading code's save never reached the network");
      const drawnBefore = await page.evaluate(() => ((window as any).hewnDraws?.["settings-layout"] ?? 0) as number);
      await looking.getByRole("button", { name: "Off", exact: true }).click();
      // Second look's save draws the page again, from Hewn's settings, where Reading code is still as it was.
      await page.waitForFunction((n: number) => ((window as any).hewnDraws?.["settings-layout"] ?? 0) > n, drawnBefore);
      await reading.locator('button[aria-pressed="true"]', { hasText: "Every time" }).waitFor();
      letGo();
      // Its own redraw: the page was drawn once since this save started, by the other one, and that doesn't spend it.
      await page.locator(".setting", { hasText: "Reading code" }).locator('button[aria-pressed="true"]', { hasText: "When I ask" }).waitFor();
    } finally {
      letGo();
      await page.unroute("**/api/settings");
      await sv.admin("settings", { codeReading: "always", buildPasses: ["critique", "craft"] });
      await page.goto(`${web}/#/`);
    }
  });

  await step("Settings › AI: a save that ends while a sheet is open on the same page draws the page and leaves the sheet open (hewn #345)", async () => {
    await page.goto(`${web}/#/settings/ai`);
    const reading = page.locator(".setting", { hasText: "Reading code" });
    await reading.locator('button[aria-pressed="true"]', { hasText: "Every time" }).waitFor();
    // Reading code's save waits at the network until let go; the owner opens Builds tools' sheet meanwhile.
    let letGo!: () => void;
    const held = new Promise<void>((go) => (letGo = go));
    let holding = false;
    await page.route("**/api/settings", async (r: any) => {
      if (r.request().method() === "PUT" && /codeReading/.test(r.request().postData() ?? "") && !holding) (holding = true), await held;
      await r.continue();
    });
    try {
      await reading.getByRole("button", { name: "When I ask", exact: true }).click();
      for (let i = 0; i < 50 && !holding; i++) await page.waitForTimeout(50);
      if (!holding) throw new Error("Reading code's save never reached the network");
      await page.locator(".setting", { hasText: "Builds apps" }).first().getByRole("button", { name: "Change" }).click();
      const picker = page.locator("dialog[open]", { hasText: "Who builds apps?" });
      await picker.waitFor();
      const drawnBefore = await page.evaluate(() => ((window as any).hewnDraws?.["settings-layout"] ?? 0) as number);
      letGo();
      // The save's own redraw, under the sheet: it shows the choice, and the sheet stays (a refresh closes nothing).
      await page.waitForFunction((n: number) => ((window as any).hewnDraws?.["settings-layout"] ?? 0) > n, drawnBefore);
      await reading.locator('button[aria-pressed="true"]', { hasText: "When I ask" }).waitFor();
      if (!(await picker.count())) throw new Error("Settings' redraw closed the sheet opened meanwhile");
      await picker.getByRole("button", { name: "Cancel" }).click();
      await picker.waitFor({ state: "detached" });
    } finally {
      letGo();
      await page.unroute("**/api/settings");
      await sv.admin("settings", { codeReading: "always" });
      await page.goto(`${web}/#/`);
    }
  });

  // An empty box with nothing sent (an address alone).
  const nothingPut = async (p: any, where: string, box = p.getByRole("textbox", { name: "Message" })) => {
    await box.waitFor();
    await p.waitForTimeout(600);
    if (await box.inputValue()) throw new Error(`${where}: the box has ${JSON.stringify(await box.inputValue())}`);
    if (toIntake) throw new Error(`${where}: ${toIntake} request(s) to the intake`);
    if (await p.locator(".bubble.me").count()) throw new Error(`${where}: a message was sent`);
  };
  await step("New's box sends what you typed, once; a link in the intake's reply to a Hewn address that asks to send opens an empty box and sends nothing", async () => {
    const reply = { kind: "answer", message: `Here: [open it](${web}/#/new?m=Hello%20from%20a%20reply&send=1)` };
    await page.context().route("**/api/intake", (r: any) => r.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body: `event: reply\ndata: ${JSON.stringify(reply)}\n\n` }));
    try {
      toIntake = 0;
      await page.goto(`${web}/#/new`);
      const ask = page.getByRole("textbox", { name: "Message" });
      await ask.fill("Track my coffee beans");
      await ask.press("Enter");
      await page.locator(".bubble.me", { hasText: "Track my coffee beans" }).waitFor();
      await page.getByRole("link", { name: "open it" }).waitFor();
      await page.waitForTimeout(600);
      if (toIntake !== 1) throw new Error(`New's box sent ${toIntake} times`);
      toIntake = 0;
      const [tab] = await Promise.all([page.context().waitForEvent("page"), page.getByRole("link", { name: "open it" }).click()]);
      await tab.waitForLoadState();
      await nothingPut(tab, "a link in a reply");
      await tab.close();
      // Home, then Back: the conversation comes back as it was, and nothing is sent again.
      await page.goto(`${web}/#/`);
      await page.locator(".tile-label", { hasText: "Get started" }).waitFor();
      await page.goBack();
      await page.waitForURL(/#\/new$/);
      await page.locator(".bubble.me", { hasText: "Track my coffee beans" }).waitFor();
      await page.waitForTimeout(600);
      if (toIntake) throw new Error(`Back sent ${toIntake} times`);
      // A reload sends nothing again (the conversation comes back as it was).
      await page.reload();
      await page.locator(".bubble.me", { hasText: "Track my coffee beans" }).waitFor();
      await page.waitForTimeout(600);
      if (toIntake) throw new Error(`a reload sent ${toIntake} times`);
    } finally {
      await page.context().unroute("**/api/intake");
      // The conversation kept for this tab goes, so New is empty again for the steps after.
      await page.evaluate(() => sessionStorage.clear());
      await page.goto(`${web}/#/`);
    }
  });

  await step("the usage counts' question, once: in Get started a row of Finish setup, in Hewn's own dialog, Not now sends nothing and the question isn't asked again, its row ticked; under the Inbox's notice of an update, the same (#492, #839)", async () => {
    // Whatever step the steps before left it on: its progress is set here.
    await page.goto(`${web}/#/app/get-started`);
    await getStarted().locator("h1").first().waitFor();
    const gs = () => page.frames().find((f: any) => /\/apps\/get-started\//.test(f.url()))!;
    await gs().evaluate(() => (window as any).hewn.call("save_progress", { path: null, screen: "waits" }));
    await page.reload();
    await getStarted().getByRole("heading", { name: "Choose what waits for you" }).waitFor();
    await getStarted().getByRole("button", { name: "Next ›" }).click();
    await getStarted().getByRole("heading", { name: "Finish setup" }).waitFor();
    const usageRow = () => getStarted().locator('.checks [data-step="usage"]');
    const shots = async (name: string, show: (p: any) => Promise<void>) => {
      for (const [form, viewport] of [["phone", { width: 390, height: 844 }], ["desktop", { width: 1280, height: 860 }]] as const)
        for (const scheme of ["light", "dark"] as const) {
          const ctx = await browser.newContext({ viewport, isMobile: form === "phone", hasTouch: form === "phone", deviceScaleFactor: 2, colorScheme: scheme, reducedMotion: "reduce" });
          try {
            await ctx.addCookies(await page.context().cookies());
            const p = await ctx.newPage();
            await show(p);
            await p.screenshot({ path: shot(`${name}-${form}-${scheme}`) });
          } finally {
            await ctx.close();
          }
        }
    };
    await shots("usage-step", async (p) => {
      await p.goto(`${web}/#/app/get-started`);
      await p.frameLocator(".app-frame").locator('.checks [data-step="usage"]').getByRole("button", { name: "Answer…" }).waitFor();
    });
    await page.reload();
    await getStarted().getByRole("heading", { name: "Finish setup" }).waitFor();
    await usageRow().getByText("The counts help decide what to build and fix.", { exact: true }).waitFor();
    await usageRow().getByText("They're sent once a day as numbers alone.", { exact: true }).waitFor();
    await usageRow().getByRole("button", { name: "Answer…" }).click();
    const dlg = page.locator("dialog[open]", { hasText: "Send anonymous usage counts?" });
    await dlg.getByRole("link", { name: "What Hewn sends ›" }).waitFor();
    await page.screenshot({ path: shot("usage-dialog") });
    await dlg.getByRole("button", { name: "Not now" }).click();
    // Asked: its row stays, ticked, while the page shows (#981).
    await getStarted().locator('.checks li.ok[data-step="usage"]', { hasText: "You answered the question." }).waitFor();
    if (await usageRow().getByRole("button").count()) throw new Error("the usage counts' row still asks once answered");
    const s = await page.evaluate(() => fetch("/api/settings", { headers: { "x-hewn-ui": "1" } }).then((r) => r.json()));
    if (s.usageCounts !== undefined) throw new Error(`Not now set usageCounts: ${s.usageCounts}`);
    // Hewn keeps it as asked, so no other place asks again (an update's notice: upgrade-notice.test).
    if (s.usageAsked !== true) throw new Error("Get started's Not now wasn't kept as asked");
    // Asked once: it isn't asked again; its row stays ticked after a reload (#981).
    await page.reload();
    await getStarted().getByRole("heading", { name: "Finish setup" }).waitFor();
    await getStarted().locator('.checks li.ok[data-step="usage"]', { hasText: "You answered the question." }).waitFor();
    if (await usageRow().getByRole("button").count()) throw new Error("the usage counts' question came back once asked");

    // Under the Inbox's notice of an update (the notice made for the picture: Hewn's side is in upgrade-notice.test).
    // Any /api/inbox, with its query too (the open panel asks with ?recent=1).
    const inboxUrl = (u: URL) => u.pathname === "/api/inbox";
    const fake = async (p: any) =>
      p.route(inboxUrl, async (route: any) => {
        // To 127.0.0.1, named hewn.localhost: Node, which fetches here, can't resolve that name everywhere (macOS runners).
        const u = new URL(route.request().url());
        const r = await route.fetch({ url: `${base}${u.pathname}${u.search}`, headers: { ...route.request().headers(), host: u.host } });
        const j = await r.json();
        j.needs.unshift({ kind: "release", id: "0.5.0", title: "Hewn is updated to 0.5.0", detail: "What's new ›", severity: "info", action: "What's new ›", askUsage: true });
        await route.fulfill({ response: r, json: j });
      });
    const toHome = async (p: any) => {
      await p.goto(`${web}/#/`);
      await p.locator(".inbox-btn").waitFor();
    };
    await shots("usage-inbox", async (p) => {
      await fake(p);
      await toHome(p);
      await p.locator(".inbox-btn").click();
      await p.locator(".usage-ask").getByRole("button", { name: "Send them" }).waitFor();
    });
    await fake(page);
    await toHome(page);
    await page.locator(".inbox-btn").click();
    const ask = page.locator(".usage-ask");
    await ask.getByText("Send anonymous usage counts?").waitFor();
    const told = page.waitForRequest((r: any) => r.url().endsWith("/api/inbox/release") && r.method() === "POST");
    await ask.getByRole("button", { name: "Not now" }).click();
    await ask.waitFor({ state: "detached" });
    await page.keyboard.press("Escape");
    const body = JSON.parse((await told).postData() ?? "{}");
    if (body.askedUsage !== true) throw new Error(`the notice's seen said ${JSON.stringify(body)}`);
    await page.unroute(inboxUrl);
    // Get started as the step before left it: on Finish setup.
    await page.goto(`${web}/#/app/get-started`);
    await getStarted().getByRole("heading", { name: "Finish setup" }).waitFor();
  });

  await step("Get started's last step lists what's left in Settings: nothing about who builds or an agent connected; what it hears is yes or no only (#490, #839)", async () => {
    // On its last step, Finish setup, where the step before left it.
    await page.goto(`${web}/#/app/get-started`);
    await getStarted().getByRole("heading", { name: "Finish setup" }).waitFor();
    const steps = getStarted().getByRole("list", { name: "In Settings" });
    await steps.locator('[data-step="backups"]').getByRole("link", { name: "Change…" }).waitFor();
    await steps.locator('[data-step="publicAddress"]').getByRole("button", { name: "Set up…" }).waitFor();
    for (const done of ["builder", "agents"]) if ((await steps.locator(`[data-step="${done}"]`).count()) !== 0) throw new Error(`${done} is listed in Finish setup`);
    // What the screen hears: yes or no per step, never a value.
    const frame = page.frames().find((f: any) => /\/apps\/get-started\//.test(f.url()))!;
    const heard = await frame.evaluate(() => (window as any).hewn.setup());
    // secretsKey names a kind of place ("keychain"…), never a value; connected, the kinds of agent connected (catalog ids,
    // never a name); apps, the Official Apps installed or on their way, by shelf id; names, those apps as Official Apps
    // shows them and nothing else: for each id in apps, the shelf's own name, a glyph, a hue and a saturation (follow-up
    // to #839), never a name the owner gave.
    const shelf: Record<string, string> = Object.fromEntries(
      ((await page.evaluate(() => fetch("/api/hub", { headers: { "x-hewn-ui": "1" } }).then((r) => r.json()))).tools as { id: string; name: string }[]).map((t) => [t.id, t.name]),
    );
    const nameOk = (id: string, n: any) =>
      !!n &&
      typeof n === "object" &&
      Object.keys(n).every((k) => ["name", "glyph", "hue", "s"].includes(k)) &&
      n.name === shelf[id] &&
      (n.glyph === undefined || /^[.#]{5}(\/[.#]{5}){4}$/.test(n.glyph)) &&
      (n.hue === undefined || (Number.isInteger(n.hue) && n.hue >= 0 && n.hue < 360)) &&
      (n.s === undefined || (typeof n.s === "number" && n.s >= 0 && n.s <= 2));
    const namesOk = (v: any) =>
      !!v && typeof v === "object" && JSON.stringify(Object.keys(v).sort()) === JSON.stringify(Object.keys(heard.apps ?? {}).sort()) && Object.entries(v).every(([id, n]) => nameOk(id, n));
    const kindOf = ([k, v]: [string, unknown]) =>
      k === "secretsKey"
        ? typeof v === "string"
        : k === "connected"
          ? Array.isArray(v) && v.every((x) => /^[a-z][a-z0-9-]*$/.test(x))
          : k === "apps"
            ? !!v && typeof v === "object" && Object.values(v).every((x) => x === "installed" || x === "installing")
            : k === "names"
              ? namesOk(v)
              : typeof v === "boolean";
    if (!Object.entries(heard).every(kindOf) || heard.builder !== true || heard.agents !== true || !heard.connected?.length) throw new Error(`heard ${JSON.stringify(heard)}`);
    await page.screenshot({ path: shot("get-started-setup") });
  });

  await step("Get started's last step: a step only a terminal does shows its fact and its exact command, and is ticked on its own once it's done (#500, #839, #981)", async () => {
    // This Hewn runs in a terminal (no service): the step is left, with the command and where it runs. As on the usual
    // home and port (this one has its own, where the step is left out: the command would set up another Hewn).
    await page.route("**/api/status", async (route: any) => {
      try {
        const r = await sendOn(route);
        await route.fulfill({ response: r, json: { ...(await r.json()), usualService: true } });
      } catch {}
    });
    await page.reload();
    await getStarted().getByRole("heading", { name: "Finish setup" }).waitFor();
    const steps = getStarted().getByRole("list", { name: "In Settings" });
    const row = steps.locator("li[data-step='background']");
    await row.getByText("Hewn stops when the terminal it runs in closes.").waitFor();
    // Hewn in the terminal stops first: the service's Hewn can't start beside it.
    await row.getByText("Press Ctrl-C in that terminal, then run:").waitFor();
    if ((await row.locator("code").textContent()) !== "hewn service install") throw new Error(`the command: ${await row.locator("code").textContent()}`);
    await row.getByRole("button", { name: "Copy" }).waitFor();
    if (await row.getByRole("link").count()) throw new Error("a terminal's step has a link too");
    await page.screenshot({ path: shot("get-started-terminal-step") });
    // Done in the terminal: the row is ticked while the screen stays as it is (it looks again every 3 s; #981).
    await page.route("**/api/status", async (route: any) => {
      // Sent on by loopback (sendOn: not every machine can look hewn.localhost up); one still on its way when the
      // step unroutes is the page's own: let it go.
      try {
        const r = await sendOn(route);
        await route.fulfill({ response: r, json: { ...(await r.json()), background: true } });
      } catch {}
    });
    try {
      await steps.locator("li.ok[data-step='background']", { hasText: "Hewn runs in the background." }).waitFor({ timeout: 10_000 });
      if (await steps.locator("li.terminal-step").count()) throw new Error("the terminal's step is still open once done");
    } finally {
      await page.unroute("**/api/status");
      }
    });

  await step("Get started: Finish setup is ticked once reached; ⌘K in an app's page opens Search and commands (#981)", async () => {
    await page.goto(`${web}/#/app/get-started`);
    await getStarted().getByRole("heading", { name: "Finish setup" }).waitFor();
    // The sixth step is ticked while its page shows, and kept as done (the widget on Home counts it).
    await getStarted().locator(".side li.ok.here").waitFor();
    const kept = await page.evaluate(() =>
      fetch("/api/capabilities/get-started/invoke", { method: "POST", headers: { "x-hewn-ui": "1", "content-type": "application/json" }, body: JSON.stringify({ operation: "get_progress", input: {} }) }).then((r) => r.json()),
    );
    if (!kept.result?.done?.includes("seen-finish")) throw new Error(`Finish setup wasn't kept as done: ${JSON.stringify(kept.result?.done)}`);
    // ⌘K (Ctrl+K) with the focus in the app's page: the palette, as on Hewn's own pages.
    await getStarted().getByRole("heading", { name: "Finish setup" }).click();
    await page.keyboard.press("ControlOrMeta+k");
    const palette = page.locator("dialog.palette[open]");
    await palette.waitFor({ timeout: 5_000 });
    await page.keyboard.press("Escape");
    await palette.waitFor({ state: "detached" });
  });

  await step("Get started: its first step installs an app in place with one tap, then Open opens it with its way back to Get started (#679); the steps after are about that app, and Ask for this change… only puts its words in the app's own Change box (#839); More in Official Apps opens Official Apps under its card (step 2 of 6), every app with the connections in a group of their own; the app installed there opens, and its back goes to Get started, at the steps after (#679); Home has it beside Get started, and Get started offers the rest without forcing any; it's left on its last screen (#488)", async () => {
    // Before part(1), so on Get started's screens, yet nothing after it builds on what it leaves: once, in part 4 (the
    // parts have a time limit each).
    if (onlyPart && onlyPart !== 4) return;
    try {
      // Back to Get started's first step.
      const toFirst = async () => {
        // Saved through Hewn's API: just after another app's page, the frame there may still be that app's.
        const saved = await page.evaluate(() =>
          fetch("/api/capabilities/get-started/invoke", { method: "POST", headers: { "x-hewn-ui": "1", "content-type": "application/json" }, body: JSON.stringify({ operation: "save_progress", input: { path: null, screen: "install" } }) }).then((r) => r.status),
        );
        if (saved !== 200) throw new Error(`saving Get started's step answered ${saved}`);
        await page.goto(`${web}/#/app/get-started`);
        await page.reload();
        await getStarted().getByRole("heading", { name: "Pick your first app" }).waitFor();
      };
      await toFirst();
      const picks = getStarted().getByRole("list", { name: "Official Apps" });
      await picks.locator("li").nth(2).waitFor();
      if ((await picks.locator("li").count()) !== 3) throw new Error("Get started's first step doesn't list three apps");
      // One tap: Installing on its row, no sheet over the step (Habits asks for nothing), then Installed and Open.
      const habits = picks.locator('li[data-app="habits"]');
      // Builds before this install (Habits was installed once already, by the first Ask for this change… step).
      const seen = new Set<string>((await page.evaluate(() => fetch("/api/builds?n=20&brief=1", { headers: { "x-hewn-ui": "1" } }).then((r) => r.json()))).map((b: any) => b.buildId));
      await habits.getByRole("button", { name: "Install" }).click();
      // A reload while it installs (#847): once Hewn has its build, the card is as Hewn says it is, Installing or already
      // Installed, never Install again, and it goes on to Installed by itself.
      for (let i = 0; i < 100; i++) {
        const b: any[] = await page.evaluate(() => fetch("/api/builds?n=5&brief=1", { headers: { "x-hewn-ui": "1" } }).then((r) => r.json()));
        if (b.some((x) => !seen.has(x.buildId) && x.capabilityId === "habits")) break;
        if (i === 99) throw new Error("Habits' install didn't start");
        await page.waitForTimeout(100);
      }
      await page.reload();
      await getStarted().getByRole("heading", { name: "Pick your first app" }).waitFor();
      await habits.waitFor();
      if (await habits.getByRole("button", { name: "Install" }).count()) throw new Error("Habits shows Install again after a reload while it installs");
      await habits.getByText("Installed").waitFor({ timeout: 60_000 });
      if (await page.locator("dialog[open]").count()) throw new Error("a sheet opened over a one-tap install that asks for nothing");
      if (!/#\/app\/get-started$/.test(page.url())) throw new Error(`the install left Get started: ${page.url()}`);
      const live = await page.evaluate(() => fetch("/api/capabilities/habits", { headers: { "x-hewn-ui": "1" } }).then((r) => r.json()));
      if (live.status?.ready !== true) throw new Error(`Habits isn't ready: ${JSON.stringify(live.status)}`);
      await page.screenshot({ path: shot("get-started-ready") });
      // The steps after are about the app installed: its parts, its operations, an agent's call of one.
      await getStarted().getByRole("button", { name: "Next ›" }).click();
      await getStarted().getByRole("heading", { name: "Habits is ready" }).waitFor();
      await getStarted().locator(".ops").getByText("check_in", { exact: true }).waitFor();
      await getStarted().getByRole("button", { name: "Next ›" }).click();
      await getStarted().getByRole("heading", { name: "Let an agent use your apps" }).waitFor();
      await getStarted().getByText(/habits · add_habit@1\s+habits · check_in@1/).waitFor();
      await getStarted().getByRole("button", { name: "Next ›" }).click();
      await getStarted().getByRole("heading", { name: "Change any app" }).waitFor();
      // Ask for this change…: Habits opens with the words in its own Change box, its way back to Get started, nothing sent.
      toIntake = 0;
      const newest = () => page.evaluate(() => fetch("/api/builds?n=1&brief=1", { headers: { "x-hewn-ui": "1" } }).then((r) => r.json()).then((x: any[]) => x[0]?.buildId ?? null));
      const buildsBefore = await newest();
      await getStarted().getByRole("button", { name: "Ask for this change…" }).nth(1).click();
      await page.waitForURL(/#\/app\/habits\?change=1&guide=get-started$/);
      const changeBox = page.locator(".drawer textarea").first();
      await changeBox.waitFor();
      if ((await changeBox.inputValue()) !== "Let me skip a day without losing the streak") throw new Error(`Habits' Change box holds ${JSON.stringify(await changeBox.inputValue())}`);
      await page.waitForTimeout(800);
      if (toIntake) throw new Error(`Ask for this change… sent the box ${toIntake} times`);
      if ((await newest()) !== buildsBefore) throw new Error("Ask for this change… started a build");
      await page.screenshot({ path: shot("get-started-change") });
      await page.locator(".drawer").getByRole("button", { name: "Close" }).click();
      if ((await page.locator(".topbar-left a", { hasText: "Get started" }).first().getAttribute("href")) !== "#/app/get-started") throw new Error("an app's change from Get started has no way back to it");
      await page.evaluate(() => sessionStorage.clear());
      await toFirst();
      // Kept: back on its first step, Installed and Open still.
      await page.reload();
      await habits.getByText("Installed").waitFor();
      await habits.getByRole("button", { name: "Open" }).click();
      await page.waitForURL(/#\/app\/habits\?guide=get-started$/);
      // Its bar's back goes to Get started, not Home (#679).
      if ((await page.locator(".topbar-left a", { hasText: "Get started" }).first().getAttribute("href")) !== "#/app/get-started") throw new Error("an app opened from Get started has no way back to it");
      // Change… on it opens its own drawer: the guide's mark on the address isn't a build to continue from.
      await page.getByRole("button", { name: "Change…" }).click();
      await page.locator(".drawer").waitFor();
      await page.waitForTimeout(500);
      const said = await page.locator(".toast").allTextContents();
      if (said.some((t: string) => /not found|couldn't|failed/i.test(t))) throw new Error(`Change… on an app opened from Get started: ${said.join(" | ")}`);
      await page.locator(".drawer").getByRole("button", { name: "Close" }).click();
      if ((await page.locator(".topbar-left a", { hasText: "Get started" }).first().getAttribute("href")) !== "#/app/get-started") throw new Error("closing Change… lost the way back to Get started");
      await page.locator(".topbar-left a", { hasText: "Get started" }).first().click();
      await getStarted().getByRole("heading", { name: "Pick your first app" }).waitFor();
      // More in Official Apps: the shelf, under Get started's strip (679-return), the same as over a ready page.
      await getStarted().getByRole("link", { name: "More in Official Apps ›" }).click();
      await page.waitForURL(/#\/new\/apps\?guide=get-started$/);
      const card = page.getByRole("region", { name: "Get started" });
      if ((await card.getByRole("link", { name: /Back to .*Get started ›/ }).getAttribute("href")) !== "#/app/get-started") throw new Error("Back to Get started doesn't lead there");
      // Below the card: every Official App but Get started itself (it's the card), the apps first, then the connections
      // in a group of their own, none left out and no paging (round 2).
      await page.getByRole("heading", { name: "Official Apps" }).waitFor();
      await page.locator(".hub-card", { hasText: "Idea Tracker" }).waitFor();
      if (await page.locator(".hub-card", { hasText: "What Hewn is" }).count()) throw new Error("Get started is in the grid under its own card");
      const shelf = await page.evaluate(() => fetch("/api/hub", { headers: { "x-hewn-ui": "1" } }).then((r) => r.json()));
      const conns = shelf.tools.filter((x: any) => x.kind === "connection").map((x: any) => x.name).sort();
      const conGroup = page.getByRole("region", { name: "Connections" });
      const inGroup = (await conGroup.locator(".hub-card .strong").allTextContents()).map((n: string) => n.trim()).sort();
      if (JSON.stringify(inGroup) !== JSON.stringify(conns)) throw new Error(`the Connections group: ${inGroup.join(", ")}, not ${conns.join(", ")}`);
      if ((await page.locator(".hub-card").count()) !== shelf.tools.length - 1) throw new Error(`${await page.locator(".hub-card").count()} cards under Get started's card, not ${shelf.tools.length - 1}`);
      if (await page.locator(".hub-paging button").count()) throw new Error("paging under Get started's card");
      // The search filters both groups: words only connections have leave the apps out and the group in; words nothing has
      // say so, with no group.
      const search = page.getByRole("searchbox", { name: "Search Official Apps" });
      const appsGrid = page.locator(".hub-grid").first();
      await search.fill("connection");
      await page.waitForFunction(() => (document.querySelector(".hub-grid") as HTMLElement | null)?.hidden === true);
      if ((await conGroup.locator(".hub-card").count()) !== conns.length) throw new Error("a search for connection doesn't keep the Connections group whole");
      await search.fill("zzqx nothing has this");
      await page.getByText("None of the Official Apps matches that.").waitFor();
      if (await conGroup.isVisible()) throw new Error("the Connections group shows with nothing in it");
      await search.fill("");
      await appsGrid.locator(".hub-card").first().waitFor();
      if (!(await conGroup.isVisible())) throw new Error("the Connections group didn't come back");
      await page.screenshot({ path: shot("get-started-install") });
      // A connection installed from there (#852): its build's page keeps the way back to Get started and asks for its
      // secret next, and it doesn't take Get started on past its door as an app does.
      const invokeGs = (operation: string) => page.evaluate((op: string) => fetch("/api/capabilities/get-started/invoke", { method: "POST", headers: { "x-hewn-ui": "1", "content-type": "application/json" }, body: JSON.stringify({ operation: op, operationVersion: 1, input: {} }) }).then((r) => r.json()), operation);
      const progressBefore = JSON.stringify((await invokeGs("get_progress")).result);
      if (!progressBefore) throw new Error("get_progress answered nothing");
      try {
        await conGroup.locator(".hub-card", { hasText: "Telegram" }).getByRole("button", { name: "Install Telegram" }).click();
        const tSheet = page.locator("dialog[open]", { hasText: "Install Telegram" });
        await tSheet.getByRole("button", { name: "Install", exact: true }).click();
        await page.waitForURL(/#\/b\/[^?]+\?guide=get-started$/, { timeout: 60_000 });
        await page.locator(".guide-strip").getByRole("link", { name: /Back to .*Get started ›/ }).waitFor();
        // It asks for its secret next, by itself, with no Set up… to press first.
        await page.locator("dialog[open]", { hasText: "Telegram secret" }).waitFor({ timeout: 60_000 });
        if (JSON.stringify((await invokeGs("get_progress")).result) !== progressBefore) throw new Error("a connection installed from Official Apps took Get started on");
      } finally {
        await page.keyboard.press("Escape");
        await page.evaluate(async () => {
          const h = { "x-hewn-ui": "1", "content-type": "application/json" };
          await fetch("/api/capabilities/telegram", { method: "DELETE", headers: h, body: JSON.stringify({ confirm: "telegram" }) });
          await fetch("/api/capabilities/telegram/purge", { method: "POST", headers: h, body: JSON.stringify({ confirm: "telegram" }) });
        });
      }
      await page.goto(`${web}/#/new/apps?guide=get-started`);
      await page.getByRole("heading", { name: "Official Apps" }).waitFor();
      // A tool's page keeps the way: its Back goes to Official Tools with the card.
      await page.locator(".hub-card", { hasText: "Idea Tracker" }).click();
      await page.waitForURL(/#\/new\/apps\/idea-tracker\?guide=get-started$/);
      // Get started's step past its door lands 1.5 s late here, as on a slow Hewn: Back to Get started waits for it, so
      // Get started never opens at its door after the app went live (the install opens its build's page at once, B5).
      const slowSave = async (route: any) => {
        if ((route.request().postData() ?? "").includes('"save_progress"')) await new Promise((r) => setTimeout(r, 1500));
        await route.continue();
      };
      await page.route(/\/api\/capabilities\/get-started\/invoke$/, slowSave);
      await page.locator(".info-head").getByRole("button", { name: "Install", exact: true }).click();
      const sheet = page.locator("dialog[open]", { hasText: "Install Idea Tracker" });
      await sheet.getByRole("button", { name: "Install", exact: true }).click();
      // Installed, it ends on its ready page under Get started's strip (#679, 679-return): Open opens it with its way
      // back, and the strip's Back to Get started goes there, past Official Apps, at Open it for the app just installed
      // (follow-up to #839): the steps after are about it, by the name Official Apps gives it.
      await page.waitForURL(/#\/b\/[^?]+\?guide=get-started$/, { timeout: 60_000 });
      const strip = page.locator(".guide-strip");
      await page.getByText("Idea Tracker is ready").waitFor({ timeout: 60_000 });
      await strip.getByRole("link", { name: /Back to .*Get started ›/ }).waitFor();
      await page.locator(".build-head").getByRole("button", { name: "Open" }).click();
      await page.waitForURL(/#\/app\/idea-tracker\?guide=get-started$/);
      await page.frameLocator(".app-frame").locator("body").waitFor();
      await page.goBack();
      await strip.getByRole("link", { name: /Back to .*Get started ›/ }).click();
      await page.waitForURL(/#\/app\/get-started$/);
      await getStarted().getByRole("heading", { name: "Idea Tracker is ready" }).waitFor();
      await page.unroute(/\/api\/capabilities\/get-started\/invoke$/, slowSave);
      // Home has it beside Get started, and stays Home.
      await page.goto(`${web}/#/`);
      await page.locator(".tile-label", { hasText: "Idea Tracker" }).waitFor();
      await page.locator(".tile-label", { hasText: "Get started" }).waitFor();
      await page.waitForTimeout(800);
      if (!/#\/$/.test(page.url())) throw new Error(`Home went on to ${page.url()}`);
      // Back in Get started: Open it, none forced (Next goes on).
      await page.goto(`${web}/#/app/get-started`);
      await getStarted().getByRole("heading", { name: "Idea Tracker is ready" }).waitFor();
      await getStarted().getByRole("button", { name: "Next ›" }).waitFor();
      await page.screenshot({ path: shot("get-started-next") });
    } finally {
      // The tool this step installed goes, for the steps after.
      await page.evaluate(async () => {
        const headers = { "x-hewn-ui": "1", "content-type": "application/json" };
        await fetch("/api/capabilities/idea-tracker", { method: "DELETE", headers, body: JSON.stringify({ confirm: "idea-tracker" }) });
        await fetch("/api/capabilities/idea-tracker/purge", { method: "POST", headers, body: JSON.stringify({ confirm: "idea-tracker" }) });
        await fetch("/api/capabilities/habits", { method: "DELETE", headers, body: JSON.stringify({ confirm: "habits" }) });
        await fetch("/api/capabilities/habits/purge", { method: "POST", headers, body: JSON.stringify({ confirm: "habits" }) });
        // Get started back on its last step, where the steps after this one start.
        await fetch("/api/capabilities/get-started/invoke", { method: "POST", headers, body: JSON.stringify({ operation: "save_progress", input: { path: null, screen: "finish" } }) });
      });
    }
  });

  await step("an Official App as shipped puts words in its own Change box from a click (hewn.change), and nothing is sent; a changed copy can't, and says so before a click (#840)", async () => {
    // Before part(1), yet it installs and deletes its own Habits: once, in part 2 (the parts have a time limit each).
    if (onlyPart && onlyPart !== 2) return;
    const headers = { "x-hewn-ui": "1", "content-type": "application/json" };
    // Anything that would send the box: a request for a build (intake) or a word to the builder (thread).
    const sends: string[] = [];
    const onRequest = (q: any) => q.method() === "POST" && /\/api\/(intake|capabilities\/habits\/thread)\b/.test(q.url()) && sends.push(q.url());
    page.on("request", onRequest);
    const promoted = async (id: string, what: string) => {
      for (let i = 0; i < 120; i++) {
        const b = await page.evaluate((x: string) => fetch(`/api/builds/${x}`, { headers: { "x-hewn-ui": "1" } }).then((r) => r.json()), id);
        if (b.status === "promoted") return;
        if (b.status === "failed") throw new Error(`${what} failed: ${JSON.stringify(b.log?.slice(-3))}`);
        await page.waitForTimeout(500);
      }
      throw new Error(`${what} didn't go live in a minute`);
    };
    try {
      // Habits from Official Apps, as shipped.
      const buildId = await page.evaluate(async (h: Record<string, string>) => {
        const p = await fetch("/api/hub/habits/stage", { method: "POST", headers: h }).then((r) => r.json());
        const b = await fetch(`/api/bundles/${p.token}/install`, { method: "POST", headers: h, body: JSON.stringify({ name: p.suggestedName, sample: false, schedules: [] }) }).then((r) => r.json());
        return b.buildId as string;
      }, headers);
      await promoted(buildId, "Habits' install");
      // The newest build, to see that none started.
      const builds = () => page.evaluate(() => fetch("/api/builds?n=1&brief=1", { headers: { "x-hewn-ui": "1" } }).then((r) => r.json()).then((x: any[]) => x[0]?.buildId ?? null));
      await page.goto(`${web}/#/app/habits`);
      await page.frameLocator(".app-frame").locator("body").waitFor();
      // Its page, once loaded (the frame's first load is its sign-in).
      const habits = async () => {
        for (let i = 0; i < 75; i++) {
          const f = page.frames().find((x: any) => /\/apps\/habits\//.test(x.url()));
          if (f && (await f.evaluate(() => typeof (window as any).hewn?.canChange === "function").catch(() => false))) return f;
          await page.waitForTimeout(200);
        }
        throw new Error("Habits' page didn't open");
      };
      // A call in its page: once more when the frame went on (its sign-in loads it again) between finding and calling.
      const inHabits = async <T,>(fn: () => T): Promise<T> => {
        for (let i = 0; ; i++) {
          try {
            return await (await habits()).evaluate(fn);
          } catch (e: any) {
            if (i >= 3 || !/detached|destroyed/i.test(String(e?.message))) throw e;
          }
        }
      };
      if ((await inHabits(() => (window as any).hewn.canChange())) !== true) throw new Error("Habits as shipped can't open its Change box");
      if (await page.locator(".drawer").count()) throw new Error("canChange opened something");
      const before = await builds();
      // Not from a click in the page: refused, and nothing opens. Playwright runs each evaluate as a user gesture (CDP
      // userGesture), which Chrome counts as a click for some seconds (5 s), in the frame and in Hewn's page over it. So
      // the call runs on a timer in the page, once that's over, and says its answer in the console: no evaluate (no
      // gesture) runs while it waits.
      // The bare-name guard's answers are held meanwhile: they're gestures too.
      holdBareGuard(30_000);
      let noClick: string;
      try {
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
        const said = page.waitForEvent("console", { predicate: (m: any) => m.text().startsWith("hewn-change-no-click:"), timeout: 20_000 });
        await inHabits(() => void setTimeout(() => (window as any).hewn.change("Add a weekly chart of my streaks.").then((r: string) => console.log(`hewn-change-no-click:${r}`)), 6500));
        noClick = (await said).text().slice("hewn-change-no-click:".length);
      } finally {
        holdBareGuard(0);
      }
      if (noClick !== "refused") throw new Error(`hewn.change without a click in the page answered ${noClick}`);
      if (await page.locator(".drawer textarea").count()) throw new Error("hewn.change without a click opened the Change box");
      // From a click in the page: the words in the box, and nothing sent.
      await page.frameLocator(".app-frame").locator("body").click({ position: { x: 5, y: 5 } });
      const answer = await inHabits(() => (window as any).hewn.change("Add a weekly chart of my streaks."));
      if (answer !== "done") throw new Error(`hewn.change answered ${answer}`);
      const box = page.locator(".drawer textarea").first();
      await box.waitFor();
      if ((await box.inputValue()) !== "Add a weekly chart of my streaks.") throw new Error(`the Change box holds ${JSON.stringify(await box.inputValue())}`);
      await page.waitForTimeout(800);
      if ((await builds()) !== before) throw new Error("hewn.change started a build");
      if (sends.length) throw new Error(`hewn.change sent the box: ${sends.join(", ")}`);
      // A draft in the box stays: the words go under it, once.
      await box.fill("My own draft.");
      for (let i = 0; i < 2; i++) {
        await page.frameLocator(".app-frame").locator("body").click({ position: { x: 5, y: 5 } });
        if ((await inHabits(() => (window as any).hewn.change("Add a weekly chart of my streaks."))) !== "done") throw new Error("hewn.change over a draft wasn't done");
      }
      if ((await box.inputValue()) !== "My own draft.\n\nAdd a weekly chart of my streaks.") throw new Error(`a draft in the Change box became ${JSON.stringify(await box.inputValue())}`);
      if (sends.length) throw new Error(`hewn.change sent the box: ${sends.join(", ")}`);
      await box.fill("");
      await page.locator(".drawer").getByRole("button", { name: "Close" }).click();
      // Words too long, refused in the page itself.
      if ((await inHabits(() => (window as any).hewn.change("x".repeat(501)))) !== "refused") throw new Error("501 characters went to the box");
      // A changed copy (its sample data, a version Official Apps didn't make): canChange says no, and a click is refused.
      const r = await page.evaluate((h: Record<string, string>) => fetch("/api/capabilities/habits/sample", { method: "POST", headers: h, body: JSON.stringify({ text: JSON.stringify([{ operation: "add_habit", input: { name: "Read" } }]) }) }).then((x) => x.json()), headers);
      await promoted(r.buildId, "Habits' sample data");
      // Until the new frame is in, the frame from before (Habits as shipped) shows again, and its asks get no answer
      // once its page is left. Once the frame from before is gone, a Habits frame found is the new one.
      const shipped = await habits();
      await page.goto(`${web}/#/`);
      await page.goto(`${web}/#/app/habits`);
      await frameGone(shipped, "the frame of Habits as shipped");
      await page.frameLocator(".app-frame").locator("body").waitFor();
      if ((await inHabits(() => (window as any).hewn.canChange())) !== false) throw new Error("a changed copy of Habits can open its Change box");
      await page.frameLocator(".app-frame").locator("body").click({ position: { x: 5, y: 5 } });
      if ((await inHabits(() => (window as any).hewn.change("Add a weekly chart of my streaks."))) !== "refused") throw new Error("a changed copy's words went to its Change box");
      if (await page.locator(".drawer textarea").count()) throw new Error("a changed copy opened its Change box");
      if (sends.length) throw new Error(`hewn.change sent the box: ${sends.join(", ")}`);
    } finally {
      page.off("request", onRequest);
      // Off Habits' page first (the next step finds its app's frame by address), then Habits goes.
      await page.goto(`${web}/#/`);
      await page.locator(".app-frame").waitFor({ state: "detached" }).catch(() => {});
      await page.evaluate(async (h: Record<string, string>) => {
        await fetch("/api/capabilities/habits", { method: "DELETE", headers: h, body: JSON.stringify({ confirm: "habits" }) });
        await fetch("/api/capabilities/habits/purge", { method: "POST", headers: h, body: JSON.stringify({ confirm: "habits" }) });
      }, headers);
    }
  });

  await step("Hewn's Allow: Get started's ask changes nothing until Allow, Not now sets nothing, Allow sets exactly what it lists; the tool's screen can't cover the confirm or press it; a setting that can't be set is named; an ask Hewn doesn't know is refused (#497)", async () => {
    const ui = { "x-hewn-ui": "1", "content-type": "application/json" };
    const get = (path: string) => page.evaluate((p: string) => fetch(`/api${p}`, { headers: { "x-hewn-ui": "1" } }).then((r) => r.json()), path);
    const putJson = (path: string, body: unknown) => page.evaluate(([p, b, h]: [string, unknown, Record<string, string>]) => fetch(`/api${p}`, { method: "PUT", headers: h, body: JSON.stringify(b) }).then((r) => r.status), [path, body, ui] as [string, unknown, Record<string, string>]);
    const before = await get("/settings");
    const agentsBefore: any[] = await get("/agents");
    const CONFIRM = /\/api\/allow\/[^/]+\/confirm$/;
    if (!agentsBefore.length) throw new Error("no agent connected to ask about");
    // Where each starts: Checking required, code read every time, both looks.
    const start = async () => {
      for (const a of agentsBefore) await putJson(`/agents/${encodeURIComponent(a.id)}`, { approvalMode: "wait" });
      await putJson("/settings", { codeReading: "always", buildPasses: ["critique", "craft"] });
    };
    /** What the owner's click in Get started asks (a button put in its screen), and its answer once it comes. */
    const gs = () => page.frames().find((f: any) => /\/apps\/get-started\//.test(f.url()))!;
    const askFromScreen = async (change: unknown) => {
      await gs().evaluate((c: unknown) => {
        document.getElementById("allow-497")?.remove();
        const b = document.createElement("button");
        b.id = "allow-497";
        b.textContent = "Set it up";
        b.onclick = async () => (b.dataset.answer = await (window as any).hewn.allow(c));
        document.body.append(b);
      }, change);
      await getStarted().locator("#allow-497").click({ timeout: 15_000 });
      return () => getStarted().locator("#allow-497").getAttribute("data-answer", { timeout: 5_000 });
    };
    const answered = async (answer: () => Promise<string | null>, want: string) => {
      for (let i = 0; i < 50 && (await answer()) === null; i++) await page.waitForTimeout(100);
      const got = await answer();
      if (got !== want) throw new Error(`the tool heard ${got}, not ${want}`);
    };
    const balanced = { area: "agents", set: { approvalMode: "live", codeReading: "asked", secondLook: "critique" } };
    const sheet = page.locator("dialog.allow-sheet[open]");
    try {
      await start();
      // On Finish setup, where the In Settings list is, whichever step the steps before left it on.
      await page.evaluate(() => fetch("/api/capabilities/get-started/invoke", { method: "POST", headers: { "x-hewn-ui": "1", "content-type": "application/json" }, body: JSON.stringify({ operation: "save_progress", input: { path: null, screen: "finish" } }) }));
      await page.goto(`${web}/#/app/get-started`);
      await page.reload();
      await getStarted().getByRole("list", { name: "In Settings" }).waitFor({ timeout: 15_000 });
      // Not from the owner's click (nothing clicked since the page loaded): refused, and no confirm.
      const unclicked = await Promise.race([gs().evaluate((c: unknown) => (window as any).hewn.allow(c), balanced), page.waitForTimeout(10_000).then(() => "no answer")]);
      if (unclicked !== "refused" || (await sheet.count())) throw new Error(`an ask without a click: ${unclicked}`);
      const asked = await askFromScreen(balanced);
      await sheet.getByText("Allow these changes?").waitFor({ timeout: 15_000 });
      // Get started is named with its glyph in the note under the list, not as the one that acts at the top.
      if (await sheet.getByText(/wants to change/).count()) throw new Error("the Allow sheet has Get started as the one that acts");
      await sheet.locator(".allow-proof", { hasText: "Suggested by" }).locator(".cap-ref", { hasText: "Get started" }).waitFor({ timeout: 15_000 });
      const rows = sheet.locator(".allow-list li");
      if ((await rows.count()) !== agentsBefore.length + 3) throw new Error(`the confirm lists ${await rows.count()} changes`);
      for (const a of agentsBefore) await rows.filter({ hasText: a.name }).getByText("Auto Mode").waitFor({ timeout: 15_000 });
      // The agents that connect later: their approval sheet starts from this answer (#506).
      await rows.filter({ hasText: "Agents that connect later" }).getByText("Auto Mode").waitFor({ timeout: 15_000 });
      await rows.filter({ hasText: "Reading code" }).getByText("When I ask").waitFor({ timeout: 15_000 });
      await rows.filter({ hasText: "Second look for new apps" }).getByText("Critique only").waitFor({ timeout: 15_000 });
      // Nothing set while it's open.
      if ((await get("/settings")).codeReading !== "always" || (await get("/agents")).some((a: any) => a.approvalMode === "live")) throw new Error("set before Allow");
      // The tool's screen can't cover it, reach it or take a press meant for it.
      const reach = await gs().evaluate(() => {
        const cover = document.createElement("div");
        cover.style.cssText = "position:fixed;inset:-100vh;z-index:2147483647;background:red";
        document.body.append(cover);
        try {
          return String(window.parent.document.querySelector("dialog"));
        } catch {
          return "no";
        }
      });
      if (reach !== "no") throw new Error("the tool's screen reached Hewn's page");
      const allowBox = (await sheet.getByRole("button", { name: "Allow", exact: true }).boundingBox())!;
      const frameBox = (await page.locator(".app-frame").boundingBox())!;
      const onTop = await page.evaluate(
        ([x, y, fx, fy]: number[]) => ({ allow: document.elementFromPoint(x, y)?.textContent, overFrame: document.elementFromPoint(fx, fy)?.tagName, focus: document.activeElement?.tagName }),
        [allowBox.x + allowBox.width / 2, allowBox.y + allowBox.height / 2, frameBox.x + 8, frameBox.y + frameBox.height - 8],
      );
      if (onTop.allow !== "Allow" || onTop.overFrame === "IFRAME" || onTop.focus === "IFRAME") throw new Error(`under the confirm: ${JSON.stringify(onTop)}`);
      await gs().evaluate(() => document.querySelector("div[style*='2147483647']")?.remove());
      await sheet.screenshot({ path: shot("allow-sheet") });
      // Not now: nothing set, and the tool hears not-now.
      await sheet.getByRole("button", { name: "Not now" }).click({ timeout: 15_000 });
      await answered(asked, "not-now");
      if ((await get("/settings")).codeReading !== "always" || (await get("/agents")).some((a: any) => a.approvalMode === "live")) throw new Error("Not now set something");
      // Allow: exactly the listed changes, and no other setting.
      const again = await askFromScreen(balanced);
      await sheet.getByRole("button", { name: "Allow", exact: true }).click({ timeout: 15_000 });
      await answered(again, "done");
      const after = await get("/settings");
      if (after.codeReading !== "asked" || JSON.stringify(after.buildPasses) !== JSON.stringify(["critique"]) || after.agentApprovalMode !== "live") throw new Error(`settings after Allow: ${after.codeReading} ${after.buildPasses} ${after.agentApprovalMode}`);
      const listed = ["codeReading", "buildPasses", "agentApprovalMode"];
      const others = (x: any) => Object.fromEntries(Object.entries(x).filter(([k]) => !listed.includes(k)).sort(([a], [b]) => a.localeCompare(b)));
      const changed = Object.keys({ ...others(before), ...others(after) }).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
      if (changed.length) throw new Error(`Allow changed settings it didn't list: ${changed.join(", ")}`);
      if (!(await get("/agents")).every((a: any) => a.approvalMode === "live")) throw new Error("an agent isn't in Auto Mode after Allow");
      // Asked again with nothing to change: no confirm, done.
      const same = await askFromScreen(balanced);
      await answered(same, "done");
      if (await sheet.count()) throw new Error("a confirm with nothing to change");
      // A setting that can't be set: the confirm's Allow sets the rest and names which were set and which weren't, and why
      // (the agent disconnected since the confirm opened), with a link to where each can be changed. Hewn sets the ask
      // it recorded: here it's sent on with no agents, and its answer says each listed agent was gone.
      await start();
      await page.route(CONFIRM, async (r: any) => {
        const sent = r.request().postDataJSON();
        const res = await sendOn(r, { postData: JSON.stringify({ ...sent, agents: [] }) });
        await r.fulfill({ response: res, json: { ...(await res.json()), agents: (sent.agents ?? []).map((id: string) => ({ id, ok: false, status: 404, message: "no agent" })) } });
      });
      const partly = await askFromScreen(balanced);
      await sheet.getByRole("button", { name: "Allow", exact: true }).click({ timeout: 15_000 });
      const report = page.locator("dialog.allow-sheet[open]", { hasText: "Some changes weren't set" });
      await report.getByText("Reading code").waitFor({ timeout: 15_000 });
      await report.getByText(`${agentsBefore[0].name} isn't connected any more`).waitFor({ timeout: 15_000 });
      // Only the agents weren't set: the way to act is Agents, not Settings.
      if ((await report.getByRole("link", { name: "Agents" }).getAttribute("href", { timeout: 5_000 })) !== "#/agents") throw new Error("the report's Agents link");
      if (await report.getByRole("link", { name: "Settings" }).count()) throw new Error("a Settings link for changes that were set");
      await report.screenshot({ path: shot("allow-partly") });
      await report.getByRole("button", { name: "OK" }).click({ timeout: 15_000 });
      await answered(partly, "not-now");
      if ((await get("/settings")).codeReading !== "asked" || (await get("/agents")).some((a: any) => a.approvalMode === "live")) throw new Error("the partly set changes aren't as the report said");
      // The report's link closes it and goes there.
      await askFromScreen({ area: "agents", set: { approvalMode: "live" } });
      await sheet.getByRole("button", { name: "Allow", exact: true }).click({ timeout: 15_000 });
      await page.locator("dialog.allow-sheet[open]", { hasText: "The changes weren't set" }).getByText("Change it in Agents.").waitFor({ timeout: 15_000 });
      await page.locator("dialog.allow-sheet[open]").getByRole("link", { name: "Agents" }).click({ timeout: 15_000 });
      await page.waitForURL(/#\/agents$/, { timeout: 15_000 });
      if (await sheet.count()) throw new Error("the report stayed open after its link");
      await page.unroute(CONFIRM);
      // Back on Get started from a fresh page: the old screen's frame is gone, not still listed.
      await page.goto(`${web}/#/app/get-started`);
      await page.reload();
      await getStarted().getByRole("list", { name: "In Settings" }).waitFor({ timeout: 15_000 });
      // The confirm itself refused (its ask ran out, was used, or Get started changed): one sentence says so, not a
      // reason per row.
      await start();
      await page.route(CONFIRM, (r: any) => r.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: "not_found", message: "no such ask" }) }));
      await askFromScreen({ area: "agents", set: { approvalMode: "live" } });
      await sheet.getByRole("button", { name: "Allow", exact: true }).click({ timeout: 15_000 });
      const none = page.locator("dialog.allow-sheet[open]", { hasText: "The changes weren't set" });
      await none.getByText("This request is no longer open.").waitFor({ timeout: 15_000 });
      await none.getByRole("link", { name: "Go to Get started" }).waitFor();
      if (await none.getByText("isn't connected any more").count()) throw new Error("a refused confirm blamed the agents");
      // Its pictures, light and dark, on a desktop and a phone.
      for (const colorScheme of ["light", "dark"] as const)
        for (const [form, viewport] of [["desktop", { width: 1280, height: 900 }], ["phone", { width: 390, height: 844 }]] as const) {
          await page.emulateMedia({ colorScheme });
          await page.setViewportSize(viewport);
          await page.waitForTimeout(300);
          await page.screenshot({ path: shot(`allow-none-set-${colorScheme}-${form}`) });
        }
      await page.emulateMedia({ colorScheme: null });
      await page.setViewportSize({ width: 1000, height: 900 });
      await none.getByRole("button", { name: "OK" }).click({ timeout: 15_000 });
      await page.unroute(CONFIRM);
      // An ask Hewn doesn't know (who builds, here) is refused, and no confirm shows.
      const odd = await askFromScreen({ area: "agents", set: { builder: "codex" } });
      await answered(odd, "refused");
      if (await sheet.count()) throw new Error("a confirm for an ask Hewn doesn't know");
    } finally {
      await page.unroute(CONFIRM).catch(() => {});
      for (const a of agentsBefore) await putJson(`/agents/${encodeURIComponent(a.id)}`, { approvalMode: a.approvalMode ?? "wait" });
      await putJson("/settings", { codeReading: before.codeReading ?? "always", buildPasses: before.buildPasses ?? ["critique", "craft"] });
    }
  });

  await step("Get started's rows open Hewn's own sheets over it, on top and the frame inert; a sheet closed is not now and saves nothing, even after typing; the tool hears no value (#498, #839)", async () => {
    // On Finish setup, whose In Settings list opens each row's sheet.
    await page.goto(`${web}/#/app/get-started`);
    const gs = () => page.frames().find((f: any) => /\/apps\/get-started\//.test(f.url()))!;
    await getStarted().locator("h1").first().waitFor();
    await gs().evaluate(() => (window as any).hewn.call("save_progress", { path: null, screen: "finish" }));
    await page.reload();
    await getStarted().getByRole("heading", { name: "Finish setup" }).waitFor();
    const list = getStarted().getByRole("list", { name: "In Settings" });
    await list.locator("li").first().waitFor();
    // Everything the web client posts to Get started's frame, kept there: answers, and anything else.
    await gs().evaluate(() => {
      const w = window as any;
      w.__heard = [];
      addEventListener("message", (e) => e.source === parent && w.__heard.push(JSON.stringify(e.data)));
    });
    const heard = (): Promise<string[]> => gs().evaluate(() => (window as any).__heard);
    const answers = async () => (await heard()).map((x) => JSON.parse(x)).filter((m) => m.type === "answer").map((m) => m.result);
    // The web client answers once it has read the setup state again: wait for the n-th answer.
    const nth = async (n: number) => {
      await gs().waitForFunction((k: number) => (window as any).__heard.filter((x: string) => JSON.parse(x).type === "answer").length >= k, n, { timeout: 10_000 });
      return (await answers())[n - 1];
    };
    const row = (key: string) => list.locator(`li[data-step="${key}"]`);
    const dialog = (title: string) => page.locator("dialog[open]", { hasText: title });

    // Backups: Settings › Data, where the folder is chosen (a link, no sheet over Get started).
    if ((await row("backups").getByRole("link", { name: "Change…" }).getAttribute("href")) !== "/#/settings/data") throw new Error("Backups' Change… doesn't go to Settings › Data");
    // No public address here: no passkey row.
    if (await row("passkey").count()) throw new Error("a passkey row with no public address");

    // A model secret: Hewn's sheet, over the tool, where the tool can't reach. The provider, then its key sheet.
    await row("modelKey").getByRole("button", { name: "Set up…" }).click();
    const pick = dialog("Model secret");
    await pick.waitFor();
    const reach = await gs().evaluate(() => {
      const cover = document.createElement("div");
      cover.style.cssText = "position:fixed;inset:0;z-index:2147483647;background:rgba(255,0,0,.01)";
      document.body.append(cover);
      let parentDoc = "none";
      try {
        parentDoc = String(!!(window.parent as any).document);
      } catch {
        parentDoc = "throws";
      }
      return parentDoc;
    });
    if (reach !== "throws") throw new Error("the tool's frame reached the page under it");
    const anthropic = pick.getByText("Anthropic");
    const box = (await anthropic.boundingBox())!;
    const atIt = await page.evaluate(([x, y]: number[]) => (document.elementFromPoint(x, y) as HTMLElement)?.closest("dialog") !== null, [box.x + box.width / 2, box.y + box.height / 2]);
    if (!atIt) throw new Error("the sheet isn't on top of the frame");
    const fr = (await page.locator(".app-frame").boundingBox())!;
    const atFrame = await page.evaluate(([x, y]: number[]) => document.elementFromPoint(x, y)?.tagName, [fr.x + 10, fr.y + fr.height - 10]);
    if (atFrame === "IFRAME") throw new Error("the frame is on top of the sheet's backdrop");
    if ((await page.evaluate(() => document.activeElement?.tagName)) === "IFRAME") throw new Error("the frame has the focus under the sheet");
    await anthropic.click();
    const key = dialog("Anthropic secret");
    await key.getByRole("textbox", { name: "Secret" }).or(key.locator("input[type=password]")).first().fill("sk-ant-e2e-partial");
    await page.screenshot({ path: shot("get-started-sheet-key") });
    // Typed, then cancelled: not now, no key kept.
    await key.getByRole("button", { name: "Cancel" }).click();
    await page.waitForFunction(() => !document.querySelector("dialog[open]"));
    await gs().evaluate(() => document.querySelectorAll("div[style*='2147483647']").forEach((d) => d.remove()));
    if ((await nth(1)) !== "not-now") throw new Error(`key cancelled: ${JSON.stringify(await answers())}`);
    const models = await page.evaluate(() => fetch("/api/models", { headers: { "x-hewn-ui": "1" } }).then((r) => r.json()));
    if (models.providers.some((p: any) => p.keySet)) throw new Error("a cancelled key sheet kept a key");
    await row("modelKey").getByRole("button", { name: "Set up…" }).waitFor();

    // The public address, on this machine without one: the sheet says how, and closing is not now.
    await row("publicAddress").getByRole("button", { name: "Set up…" }).click();
    await dialog("Public address").getByText("url https://hewn.example.com").waitFor();
    await page.screenshot({ path: shot("get-started-sheet-address") });
    await dialog("Public address").getByRole("button", { name: "Done" }).click();
    await page.waitForFunction(() => !document.querySelector("dialog[open]"));
    if ((await nth(2)) !== "not-now") throw new Error(`address: ${JSON.stringify(await answers())}`);
    await row("publicAddress").getByText("The public address isn't set up yet.").waitFor();
    // What the frame heard, all of it: answers only, and never a key or an address.
    const all = (await heard()).join("\n");
    if (all.includes("sk-ant") || /hewn\.example/.test(all)) throw new Error(`the tool heard a value: ${all.slice(0, 300)}`);

    // Without a click: refused, and no sheet. Playwright runs an evaluate as a user gesture (5 s of it), so the ask
    // runs on a timer in the page, once that's over, and says its answer in the console (as #840's step does).
    const said = page.waitForEvent("console", { predicate: (m: any) => m.text().startsWith("hewn-ask-no-click:"), timeout: 20_000 });
    await gs().evaluate(() => void setTimeout(() => (window as any).hewn.ask("passkey").then((r: string) => console.log(`hewn-ask-no-click:${r}`)), 6500));
    const unasked = (await said).text().slice("hewn-ask-no-click:".length);
    if (unasked !== "refused" || (await page.locator("dialog[open]").count())) throw new Error(`an ask without a click: ${unasked}`);
  });

  await step("Choose what waits for you, in Get started: each pick goes through Hewn's Allow for that one setting, nothing is picked until then, Not now sets nothing, Allow sets it and the pick shows and stays; Next goes on and sets nothing (#504, #839)", async () => {
    const get = (path: string) => page.evaluate((p: string) => fetch(`/api${p}`, { headers: { "x-hewn-ui": "1" } }).then((r) => r.json()), path);
    const putJson = (path: string, body: unknown) => page.evaluate(([p, b]: [string, unknown]) => fetch(`/api${p}`, { method: "PUT", headers: { "x-hewn-ui": "1", "content-type": "application/json" }, body: JSON.stringify(b) }).then((r) => r.status), [path, body] as [string, unknown]);
    const before = await get("/settings");
    const agentsBefore: any[] = await get("/agents");
    if (!agentsBefore.length) throw new Error("no agent connected to set");
    const settingsNow = async () => ({ s: await get("/settings"), agents: (await get("/agents")).map((a: any) => a.approvalMode ?? "wait") });
    const heading = () => getStarted().getByRole("heading", { name: "Choose what waits for you" });
    const pressed = async () => (await getStarted().locator(".seg button[aria-pressed=true]").allInnerTexts()).map((t: string) => t.trim());
    const seg = (name: string) => getStarted().locator(".seg button", { hasText: new RegExp(`^${name}$`) });
    try {
      for (const a of agentsBefore) await putJson(`/agents/${encodeURIComponent(a.id)}`, { approvalMode: "wait" });
      await putJson("/settings", { codeReading: "always", buildPasses: ["critique", "craft"], agentApprovalMode: "wait" });
      const start = await settingsNow();
      await page.goto(`${web}/#/app/get-started`);
      const gs = () => page.frames().find((f: any) => /\/apps\/get-started\//.test(f.url()))!;
      await getStarted().locator("h1").first().waitFor({ timeout: 15_000 });
      await gs().evaluate(() => (window as any).hewn.call("save_progress", { path: null, screen: "waits" }));
      await page.reload();
      await heading().waitFor({ timeout: 15_000 });
      // Next: on to the next step, and nothing is set. Back returns.
      await getStarted().getByRole("button", { name: "Next ›" }).click({ timeout: 15_000 });
      await getStarted().getByRole("heading", { name: "Finish setup" }).waitFor({ timeout: 15_000 });
      if (JSON.stringify(await settingsNow()) !== JSON.stringify(start)) throw new Error("Next set something");
      await getStarted().getByRole("button", { name: "‹ Back" }).click({ timeout: 15_000 });
      await heading().waitFor({ timeout: 15_000 });
      // Nothing pressed until Allow set it here: Get started can't read Hewn's settings.
      if ((await pressed()).length) throw new Error(`picked at first: ${await pressed()}`);
      const shoot = async (name: string) => {
        for (const colorScheme of ["light", "dark"] as const)
          for (const [form, viewport] of [["desktop", { width: 1280, height: 900 }], ["phone", { width: 390, height: 844 }]] as const) {
            await page.emulateMedia({ colorScheme });
            await page.setViewportSize(viewport);
            await page.waitForTimeout(200);
            await page.screenshot({ path: shot(`${name}-${colorScheme}-${form}`), fullPage: true });
          }
        await page.emulateMedia({ colorScheme: null });
        await page.setViewportSize({ width: 1280, height: 860 });
      };
      await shoot("agents-waits");
      // A pick: Hewn's Allow lists that one change; Not now sets nothing, and the pick stays where it was.
      const sheet = page.locator("dialog.allow-sheet[open]");
      await seg("Critique only").click({ timeout: 15_000 });
      await sheet.getByText("Second look for new apps").waitFor({ timeout: 15_000 });
      if ((await sheet.locator(".allow-list li").count()) !== 1) throw new Error("a pick listed more than its own change");
      await sheet.getByRole("button", { name: "Not now" }).click({ timeout: 15_000 });
      await sheet.waitFor({ state: "detached" });
      await page.waitForTimeout(300);
      if (JSON.stringify(await settingsNow()) !== JSON.stringify(start)) throw new Error("Not now set something");
      if ((await pressed()).length) throw new Error("the pick moved on Not now");
      // Allow: set, and the pick moves.
      await seg("Critique only").click({ timeout: 15_000 });
      await sheet.getByRole("button", { name: "Allow", exact: true }).click({ timeout: 15_000 });
      await getStarted().locator(".seg button[aria-pressed=true]", { hasText: "Critique only" }).waitFor({ timeout: 15_000 });
      if (JSON.stringify((await settingsNow()).s.buildPasses ?? []) !== '["critique"]') throw new Error(`after Allow: ${JSON.stringify(await settingsNow())}`);
      // Auto Mode for the agents, and for the ones that connect later (#506's step after this one).
      await seg("Auto Mode").click({ timeout: 15_000 });
      await sheet.getByRole("button", { name: "Allow", exact: true }).click({ timeout: 15_000 });
      await getStarted().locator(".seg button[aria-pressed=true]", { hasText: "Auto Mode" }).waitFor({ timeout: 15_000 });
      const after = await settingsNow();
      if (after.agents.some((m: string) => m !== "live") || after.s.agentApprovalMode !== "live") throw new Error(`after Auto Mode: ${JSON.stringify(after)}`);
      // Back on this step later: the picks as set.
      await page.reload();
      await heading().waitFor({ timeout: 15_000 });
      if (JSON.stringify(await pressed()) !== JSON.stringify(["Auto Mode", "Critique only"])) throw new Error(`picked after a reload: ${await pressed()}`);
      await shoot("agents-waits-set");
    } finally {
      for (const a of agentsBefore) await putJson(`/agents/${encodeURIComponent(a.id)}`, { approvalMode: a.approvalMode ?? "wait" });
      await putJson("/settings", { codeReading: before.codeReading ?? "always", buildPasses: before.buildPasses ?? ["critique", "craft"] });
    }
  });

  await step("a later agent's approval sheet starts from the style's answer: Auto Mode selected, changed to Checking required, and the agent gets what was approved; nothing before Approve (#506)", async () => {
    const get = (path: string) => page.evaluate((p: string) => fetch(`/api${p}`, { headers: { "x-hewn-ui": "1" } }).then((r) => r.json()), path);
    // #504's step set Auto Mode through Allow: agents that connect later start from it.
    if ((await get("/settings")).agentApprovalMode !== "live") throw new Error(`agentApprovalMode ${(await get("/settings")).agentApprovalMode}`);
    const reg = await (await fetch(`${base}/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "Test Helper (hewn)", redirect_uris: [redirect], token_endpoint_auth_method: "none" }) })).json();
    const q = new URLSearchParams({ client_id: reg.client_id, response_type: "code", redirect_uri: redirect, code_challenge: pkceChallenge(verifier), code_challenge_method: "S256", scope: "discover invoke create modify", state: "s" });
    await (await fetch(`${base}/authorize?${q}`)).text();
    try {
      await page.goto(`${web}/#/`);
      await page.reload();
      await page.locator(".inbox-count:not([hidden])").waitFor({ timeout: 20_000 });
      await page.locator(".inbox-btn").click();
      await page.locator(".inbox-row", { hasText: "Test Helper" }).click({ timeout: 15_000 });
      const sheet = page.locator("dialog[open]", { hasText: "Test Helper (hewn) wants to connect" });
      await sheet.getByText("New apps and changes").waitFor({ timeout: 15_000 });
      const modeButton = (name: string) => sheet.getByRole("group", { name: "New apps and changes" }).getByRole("button", { name, exact: true });
      if ((await modeButton("Auto Mode").getAttribute("aria-pressed")) !== "true") throw new Error("Auto Mode isn't selected");
      if ((await modeButton("Checking required").getAttribute("aria-pressed")) === "true") throw new Error("Checking required is selected too");
      await page.mouse.move(1, 1);
      await sheet.screenshot({ path: shot("approval-style") });
      // Nothing set before Approve: no such agent yet.
      if ((await get("/agents")).some((a: any) => a.id === "test-helper")) throw new Error("connected before Approve");
      await modeButton("Checking required").click();
      await sheet.getByText("Everything waits for your approval.").waitFor({ timeout: 15_000 });
      await sheet.getByRole("button", { name: "Approve" }).click();
      await sheet.waitFor({ state: "detached" });
      const a = (await get("/agents")).find((x: any) => x.id === "test-helper");
      if (a?.approvalMode !== "wait") throw new Error(`approved as ${a?.approvalMode}, not as changed on the sheet`);
    } finally {
      await page.evaluate(() => fetch("/api/agents/test-helper", { method: "DELETE", headers: { "x-hewn-ui": "1" } }));
    }
  });

  await step("Get started off a Mac says this computer, on a Mac this Mac; the background row has Skip and Undo, and is left out for another Hewn's home; Home says Get started is being installed, or why it couldn't be, with Try again", async () => {
    // Before part(1), so on Get started's last screen, yet nothing after it builds on it: once, in part 1 (the parts
    // have a time limit each).
    if (onlyPart && onlyPart !== 1) return;
    const gs = () => page.frames().find((f: any) => /\/apps\/get-started\//.test(f.url()))!;
    let where: Record<string, unknown> = { mac: false, secretsKey: "libsecret", background: false, usualService: true };
    const statusUrl = (u: URL) => u.pathname === "/api/status";
    await page.context().route(
      statusUrl,
      async (r: any) => {
        const res = await sendOn(r);
        return r.fulfill({ response: res, json: { ...(await res.json()), ...where } });
      },
    );
    // Each look, with `on` (in the tool's own frame, which scrolls by itself) brought into view.
    const shoot = async (name: string, on?: any) => {
      for (const colorScheme of ["light", "dark"] as const)
        for (const [form, viewport] of [["desktop", { width: 1280, height: 900 }], ["phone", { width: 390, height: 844 }]] as const) {
          await page.emulateMedia({ colorScheme });
          await page.setViewportSize(viewport);
          await page.waitForTimeout(250);
          if (on) await on.scrollIntoViewIfNeeded();
          await page.screenshot({ path: shot(`${name}-${colorScheme}-${form}`), fullPage: true });
        }
      await page.emulateMedia({ colorScheme: null });
      await page.setViewportSize({ width: 1280, height: 860 });
    };
    const open = async (screen: string) => {
      await page.goto(`${web}/#/app/get-started`);
      await getStarted().locator("h1").first().waitFor({ timeout: 15_000 });
      await gs().evaluate((s: string) => (window as any).hewn.call("save_progress", { screen: s }), screen);
      await page.reload();
      await getStarted().locator("h1").first().waitFor({ timeout: 15_000 });
    };
    try {
      // Off a Mac: this computer, on the agents step.
      await open("agent");
      await getStarted().getByRole("heading", { name: "Let an agent use your apps" }).waitFor({ timeout: 15_000 });
      await getStarted().getByText("On this computer").first().waitFor({ timeout: 15_000 });
      if (await getStarted().getByText(/\bMac\b/).count()) throw new Error("the agents step says Mac off a Mac");
      await shoot("gs-agents-computer");
      // On a Mac: this Mac.
      where = { ...where, mac: true, secretsKey: "keychain" };
      await open("agent");
      await getStarted().getByText("On this Mac").first().waitFor({ timeout: 15_000 });
      // The background row: its command and Skip; skipped, a line with Undo, kept after a reload; Undo brings it back.
      await open("finish");
      const row = getStarted().locator('li[data-step="background"]');
      await row.getByText("hewn service install", { exact: true }).waitFor({ timeout: 15_000 });
      await shoot("gs-background-skip", row);
      await row.getByRole("button", { name: "Skip: Hewn stops when the terminal it runs in closes." }).click();
      const skipped = getStarted().locator("li.skipped", { hasText: "You skipped “Hewn stops when the terminal it runs in closes.”" });
      await skipped.waitFor({ timeout: 15_000 });
      if (await getStarted().locator("li.terminal-step[data-step='background']").count()) throw new Error("the row stayed after Skip");
      await shoot("gs-background-skipped", skipped);
      await page.reload();
      await skipped.waitFor({ timeout: 15_000 });
      await skipped.getByRole("button", { name: "Undo the skip" }).click();
      await row.getByText("hewn service install", { exact: true }).waitFor({ timeout: 15_000 });
      // Another Hewn's home or port: the command would set up the usual one, so the row isn't there.
      where = { ...where, usualService: false };
      await page.reload();
      await getStarted().getByRole("heading", { name: "Finish setup" }).waitFor({ timeout: 15_000 });
      await getStarted().getByRole("list", { name: "In Settings" }).locator("li").first().waitFor({ timeout: 15_000 });
      if (await row.count()) throw new Error("the background row shows for another Hewn's home");
    } finally {
      await page.context().unroute(statusUrl);
    }
    // Home on a new Hewn, empty while Get started is installed: it says so; failed, why, with Try again.
    const card = (await page.evaluate(() => fetch("/api/capabilities", { headers: { "x-hewn-ui": "1" } }).then((r) => r.json()))).find((c: any) => c.id === "get-started");
    let install: Record<string, unknown> = { state: "installing", card };
    let tried = 0;
    const capsUrl = (u: URL) => u.pathname === "/api/capabilities";
    const homeUrl = (u: URL) => u.pathname === "/api/home" || u.pathname === "/api/home/get-started";
    await page.context().route(capsUrl, (r: any) => r.fulfill({ json: [] }));
    await page.context().route(
      homeUrl,
      async (r: any) => {
        if (r.request().method() === "POST") return (tried++, r.fulfill({ json: { getStarted: { ...install, state: "installing" } } }));
        const res = await sendOn(r);
        return r.fulfill({ response: res, json: { ...(await res.json()), getStarted: install } });
      },
    );
    try {
      await page.goto(`${web}/#/`);
      await page.locator(".get-started-notice", { hasText: "Get started is being installed." }).waitFor({ timeout: 15_000 });
      await shoot("home-get-started-installing");
      install = { state: "failed", reason: "Official Tools couldn't be read.", card };
      await page.reload();
      const failed = page.locator(".get-started-notice", { hasText: "Get started couldn't be installed: Official Tools couldn't be read." });
      await failed.waitFor({ timeout: 15_000 });
      await shoot("home-get-started-failed");
      install = { state: "installing", card };
      await failed.getByRole("button", { name: "Try again" }).click();
      await page.locator(".get-started-notice", { hasText: "is being installed" }).waitFor({ timeout: 15_000 });
      if (tried !== 1) throw new Error(`Try again asked ${tried} times`);
    } finally {
      await page.context().unroute(capsUrl);
      await page.context().unroute(homeUrl);
      await page.goto(`${web}/#/settings/about`);
    }
  });

  await step("Get started changed while its screen is open: after Reload in place, its setup can't be read, and its asks and its Allow are refused", async () => {
    const ui = { "x-hewn-ui": "1", "content-type": "application/json" };
    // Open as shipped, on its last step: the list there is Hewn's setup, read.
    const done = await page.evaluate((h: Record<string, string>) => fetch("/api/capabilities/get-started/invoke", { method: "POST", headers: h, body: JSON.stringify({ operation: "save_progress", input: { path: null, screen: "finish" } }) }).then((r) => r.status), ui);
    if (done !== 200) throw new Error(`save_progress: ${done}`);
    await page.goto(`${web}/#/`);
    await page.goto(`${web}/#/app/get-started`);
    await getStarted().locator("h1").first().waitFor();
    // The tool's own page in the frame (not its way in), looked up again for each call: a load can swap the frame.
    const inFrame = async <T,>(fn: () => T): Promise<T> => {
      for (let i = 0; ; i++) {
        const f = page.frames().find((x: any) => /\/apps\/get-started\//.test(x.url()) && !/\/auth\?/.test(x.url()));
        try {
          if (!f) throw new Error("detached: no frame yet");
          return await f.evaluate(fn);
        } catch (e) {
          if (i >= 20 || !/detached|destroyed|navigat/i.test(String(e))) throw e;
          await page.waitForTimeout(250);
        }
      }
    };
    const before = await inFrame(() => (window as any).hewn.setup());
    if (before === "refused" || typeof before !== "object") throw new Error(`the shipped copy's setup: ${JSON.stringify(before)}`);
    // Changed while it's open (its sample data), then Reload from the note, in place: no new page.
    const r = await page.evaluate((h: Record<string, string>) =>
      fetch("/api/capabilities/get-started/sample", { method: "POST", headers: h, body: JSON.stringify({ text: JSON.stringify([{ operation: "save_progress", input: { screen: "install" } }]) }) }).then((x) => x.json()),
    ui);
    for (let i = 0; i < 120; i++) {
      const b = await page.evaluate((id: string) => fetch(`/api/builds/${id}`, { headers: { "x-hewn-ui": "1" } }).then((x) => x.json()), r.buildId);
      if (b.status === "promoted") break;
      if (b.status === "failed") throw new Error(`the change failed: ${JSON.stringify(b.log?.slice(-3))}`);
      await page.waitForTimeout(500);
    }
    await page.evaluate((h: Record<string, string>) => fetch("/api/capabilities/get-started/invoke", { method: "POST", headers: h, body: JSON.stringify({ operation: "save_progress", input: { path: null, screen: "finish" } }) }), ui);
    // A look at the tab again reads the tool's version: the note says the change is live.
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    const note = page.locator(".toast", { hasText: /v[\d.]+ is ready/ });
    await note.waitFor({ timeout: 20_000 });
    // Marked: a reload of the page would lose the mark.
    await page.locator(".with-drawer").evaluate((e: Element) => e.setAttribute("data-e2e", "same"));
    await note.getByRole("button", { name: "Reload" }).click();
    await getStarted().getByText("The setup can't be read here.").waitFor({ timeout: 30_000 });
    if (!(await page.locator(".with-drawer[data-e2e='same']").count())) throw new Error("the page itself reloaded");
    if ((await inFrame(() => (window as any).hewn.setup())) !== "refused") throw new Error("a changed copy's setup was read after Reload");
    if ((await inFrame(() => (window as any).hewn.ask("modelKey"))) !== "refused") throw new Error("a changed copy's ask was answered after Reload");
    if ((await inFrame(() => (window as any).hewn.allow({ area: "agents", set: { approvalMode: "live" } }))) !== "refused") throw new Error("a changed copy's Allow ask was answered after Reload");
    if (await page.locator("dialog[open]").count()) throw new Error("a sheet opened for a changed copy");
    // Away from the tool's screen, for the step after.
    await page.goto(`${web}/#/settings/about`);
    await page.locator(".app-frame").waitFor({ state: "detached" });
  });

  await step("Get started changed by the owner is an ordinary tool: Hewn's setup can't be read there, and its asks are refused, its Allow too (#490, #497)", async () => {
    // A quick change (its sample data): no longer as shipped.
    const r = await page.evaluate(() =>
      fetch("/api/capabilities/get-started/sample", { method: "POST", headers: { "x-hewn-ui": "1", "content-type": "application/json" }, body: JSON.stringify({ text: JSON.stringify([{ operation: "save_progress", input: { screen: "install" } }]) }) }).then((r) => r.json()),
    );
    for (let i = 0; i < 120; i++) {
      const b = await page.evaluate((id: string) => fetch(`/api/builds/${id}`, { headers: { "x-hewn-ui": "1" } }).then((r) => r.json()), r.buildId);
      if (b.status === "promoted") break;
      if (b.status === "failed") throw new Error(`the change failed: ${JSON.stringify(b.log?.slice(-3))}`);
      await page.waitForTimeout(500);
    }
    // On its last screen, whichever one the steps before left it on: the list there is where the setup would show.
    const done = await page.evaluate(() =>
      fetch("/api/capabilities/get-started/invoke", { method: "POST", headers: { "x-hewn-ui": "1", "content-type": "application/json" }, body: JSON.stringify({ operation: "save_progress", input: { path: null, screen: "finish" } }) }).then((r) => r.status),
    );
    if (done !== 200) throw new Error(`save_progress: ${done}`);
    await page.goto(`${web}/#/`);
    await page.goto(`${web}/#/app/get-started`);
    await getStarted().getByText("The setup can't be read here.").waitFor();
    const frame = page.frames().find((f: any) => /\/apps\/get-started\//.test(f.url()))!;
    if ((await frame.evaluate(() => (window as any).hewn.ask("modelKey"))) !== "refused") throw new Error("a changed copy's ask was answered");
    if ((await frame.evaluate(() => (window as any).hewn.allow({ area: "agents", set: { codeReading: "asked" } }))) !== "refused") throw new Error("a changed copy's Allow ask was answered (#497)");
    if (await page.locator("dialog[open]").count()) throw new Error("a sheet opened for a changed copy");
  });

  await step("Get started deleted: it isn't put back, Home doesn't open it, and Official Tools still have it (#478)", async () => {
    const del = await page.evaluate(() =>
      fetch("/api/capabilities/get-started", { method: "DELETE", headers: { "x-hewn-ui": "1", "content-type": "application/json" }, body: JSON.stringify({ confirm: "get-started" }) }).then((r) => r.status),
    );
    if (del !== 200) throw new Error(`delete: ${del}`);
    await page.evaluate(() => sessionStorage.clear());
    await page.goto(`${web}/#/`);
    await page.locator("main.home").waitFor();
    await page.waitForTimeout(800);
    if (!/#\/$/.test(page.url())) throw new Error(`Home went on to ${page.url()}`);
    if (await page.locator(".tile-label", { hasText: "Get started" }).count()) throw new Error("Get started is still on Home");
    const hub = await page.evaluate(() => fetch("/api/hub", { headers: { "x-hewn-ui": "1" } }).then((r) => r.json()));
    if (!hub.tools.some((t: any) => t.id === "get-started")) throw new Error("Official Tools don't have Get started");
  });

  await step("a first build: the build runs on the chosen model and the tool lands on Home", async () => {
    // What the first run's Reading list starter sent (it went with #478): a new tool's request, straight to a build.
    const b = await page.evaluate(() =>
      fetch("/api/capabilities", {
        method: "POST",
        headers: { "x-hewn-ui": "1", "content-type": "application/json" },
        body: JSON.stringify({
          name: "Reading List",
          purpose: "Books and articles I want to read, with where I am on each.",
          requirements: "Operations: add_item (title, optional author/url, status to_read by default), set_status (to_read | reading | done, optional note), list_items (optional status filter; newest first). Keep a finished date when an item is marked done.",
        }),
      }).then((r) => r.json()),
    );
    await page.goto(`${web}/#/b/${b.buildId}`);
    await page.screenshot({ path: shot("building") });
    await page.getByText(/is ready|v1/).first().waitFor({ timeout: real ? 15 * 60_000 : 60_000 });
    await page.getByText(/Built with Claude Code, /).waitFor();
    await page.goto(`${web}/#/`);
    await page.locator(".tile-label", { hasText: "Reading List" }).waitFor();
    await page.screenshot({ path: shot("home") });
  });

  await step("an updated Hewn: under the notice after the update, a row for Get started; it opens Install on its page and goes, nothing before; installed, it hears what's set up, and that isn't left for later; Home never shows a first run (#499)", async () => {
    // The notice itself crosses 0.5.0 only on a Hewn that runs 0.5.0 (test/upgrade-notice.test.ts covers when it names
    // Get started): here the Inbox's answer is given that item, on a Hewn with tools and without Get started.
    await sv.admin("call", { method: "purge", args: ["get-started", "get-started"] }).catch(() => {});
    const hub = await page.evaluate(() => fetch("/api/hub", { headers: { "x-hewn-ui": "1" } }).then((r) => r.json()));
    const card = hub.tools.find((t: any) => t.id === "get-started");
    const release = [
      { kind: "release", id: "0.5.0", title: "Hewn is updated to 0.5.0", detail: "What's new ›", severity: "info", action: "What's new ›" },
      { kind: "get-started", id: "get-started", title: "Get started is in Official Apps", detail: "Set up Hewn step by step.", severity: "info", action: "Add Get started ›", getStarted: { id: card.id, name: card.name, icon: card.icon } },
    ];
    const INBOX = /\/api\/inbox(\?|$)/;
    await page.route(INBOX, async (r: any) => {
      // Sent on to the loopback address (sendOn): a runner whose resolver doesn't know hewn.localhost (macOS) fails a
      // bare fetch. A failure here, or a poll still on its way when the step unroutes, is let go: the step's own waits
      // then fail it, never the whole run.
      try {
        const body = await (await sendOn(r)).json();
        await r.fulfill({ json: { ...body, needs: [...body.needs.filter((n: any) => n.kind !== "release" && n.kind !== "get-started"), ...release] } });
      } catch {}
    });
    try {
      await page.goto(`${web}/#/`);
      await page.locator("main.home").waitFor();
      await page.waitForTimeout(600);
      if (!/#\/$/.test(page.url())) throw new Error(`Home with tools went on to ${page.url()}`);
      await page.locator(".inbox-btn").click();
      const row = page.locator(".get-started-row");
      await row.getByText("Get started is in Official Apps").waitFor();
      // The update's own row stays first, and opens the changelog (not clicked here).
      const order = await page.locator(".inbox-row").evaluateAll((rows: Element[]) => rows.map((r) => r.className));
      const at = order.findIndex((c: string) => c.includes("release-row"));
      if (at < 0 || !order[at + 1]?.includes("get-started-row")) throw new Error(`rows: ${JSON.stringify(order)}`);
      await page.screenshot({ path: shot("update-notice-get-started") });
      if ((await sv.admin("status", {})).capabilities.some((c: any) => c.id === "get-started" && c.version)) throw new Error("installed by the notice");
      // Opened, the row goes for good: Hewn is told.
      const told = page.waitForRequest((q: any) => q.method() === "POST" && q.url().endsWith("/api/inbox/get-started"));
      await row.click();
      await told;
      await page.waitForURL(/#\/new\/apps\/get-started$/);
      const sheet = page.locator("dialog[open]", { hasText: "Install Get started" });
      await sheet.waitFor();
      await page.screenshot({ path: shot("update-notice-install") });
      if ((await sv.admin("status", {})).capabilities.some((c: any) => c.id === "get-started" && c.version)) throw new Error("installed before Install");
      if (await sheet.getByText("Start with sample data").count()) throw new Error("Get started offers sample data: it would open on its sample's screen");
      await sheet.getByRole("button", { name: "Install", exact: true }).click();
      await page.waitForURL(/#\/b\//);
      const until = Date.now() + 120_000;
      while (Date.now() < until && !(await sv.admin("status", {})).capabilities.some((c: any) => c.id === "get-started" && c.version)) await new Promise((r) => setTimeout(r, 500));
      // Opened: it hears that who builds (chosen earlier) and an agent (connected earlier) are set up: the agents step
      // has one connected, and Finish setup has no builder sign-in row.
      await page.goto(`${web}/#/app/get-started`);
      await getStarted().getByRole("heading", { name: "Pick your first app" }).waitFor();
      const gs = page.frames().find((f: any) => /\/apps\/get-started\//.test(f.url()))!;
      const heard = await gs.evaluate(() => (window as any).hewn.setup());
      if (heard.builder !== true || heard.agents !== true) throw new Error(`heard ${JSON.stringify(heard)}`);
      await gs.evaluate(() => (window as any).hewn.call("save_progress", { path: null, screen: "finish" }));
      await page.reload();
      await getStarted().getByRole("heading", { name: "Finish setup" }).waitFor();
      const left = getStarted().getByRole("list", { name: "In Settings" });
      await left.locator("li").first().waitFor();
      if (await left.locator('li[data-step="builder"]').count()) throw new Error("the builder's sign-in is left for later");
      await page.screenshot({ path: shot("update-get-started-done") });
    } finally {
      await page.unroute(INBOX);
      // Gone again, as the step before left it: later steps count Home's tiles.
      await sv.admin("call", { method: "archive", args: ["get-started"] }).catch(() => {});
      await sv.admin("call", { method: "purge", args: ["get-started", "get-started"] }).catch(() => {});
      await page.goto(`${web}/#/new`);
    }
  });

  // What every part builds on ends here: Get started, done and deleted; the agent, approved; Reading List, built.
  part(1);

  await step("Official Tools' cards: Install at a card's bottom right opens the install sheet at once, and the card stays; an installed tool's card has none; one that needs a tool first says so, and its button goes to that one's page", async () => {
    await page.goto(`${web}/#/new/apps`);
    await page.getByRole("heading", { name: "Official Apps" }).waitFor();
    const card = (name: string) => page.locator(".hub-card", { hasText: name });
    const install = card("Plant Log").getByRole("button", { name: "Install Plant Log" });
    await install.waitFor();
    // At the bottom right, in the card's foot, with Hewn's install glyph before the word.
    if (!(await install.locator("svg.btn-glyph").count())) throw new Error("the card's Install has no glyph");
    const [box, foot] = [await install.boundingBox(), await card("Plant Log").locator(".hub-card-foot").boundingBox()];
    if (!box || !foot || box.x + box.width < foot.x + foot.width - 2 || box.y < foot.y) throw new Error(`the card's Install isn't at its foot's right: ${JSON.stringify({ box, foot })}`);
    await page.screenshot({ path: shot("hub-card-install") });
    // A double tap opens one sheet.
    await install.dblclick();
    const sheet = page.locator("dialog[open]", { hasText: "Install Plant Log" });
    await sheet.getByText(/^Official App/).waitFor();
    await page.waitForTimeout(500);
    if ((await page.locator("dialog[open]").count()) !== 1) throw new Error(`a double tap on Install opened ${await page.locator("dialog[open]").count()} sheets`);
    if (!(await sheet.getByRole("button", { name: "Install", exact: true }).locator("svg.btn-glyph").count())) throw new Error("the sheet's Install has no glyph");
    if (!/#\/new\/apps$/.test(page.url())) throw new Error(`the card's Install went to ${page.url()}`);
    await sheet.getByRole("button", { name: "Cancel" }).click();
    await sheet.waitFor({ state: "detached" });
    // Installed (the starter's Reading List): no Install, and no Open either.
    await card("Reading List").getByText("Installed").waitFor();
    if (await card("Reading List").getByRole("button").count()) throw new Error("an installed tool's card has a button");
    // Issue Tracker needs GitHub's connection, which isn't installed: its card says so in one line, with GitHub's glyph,
    // and its button goes to the connection's page, installing nothing (#838: never an Install that's off). (It's on a
    // later page of the grid: the search finds it.)
    await page.getByRole("searchbox", { name: "Search Official Apps" }).fill("Issue Tracker");
    const needs = card("Issue Tracker").locator(".hub-card-needs");
    await needs.waitFor();
    if ((await needs.textContent())?.replace(/\s+/g, " ").trim() !== "Needs the GitHub connection.") throw new Error(`Issue Tracker's card: ${await needs.textContent()}`);
    if ((await needs.locator(".cap-ref").count()) !== 1) throw new Error("the connection Issue Tracker needs is named without its glyph, or more than it is named");
    if (await card("Issue Tracker").locator(".hub-needs", { hasText: "GitHub" }).count()) throw new Error("the card says Uses GitHub besides Needs");
    if (await card("Issue Tracker").locator("[aria-disabled]").count()) throw new Error("an Install on Issue Tracker's card is off");
    if (await page.getByText(/Install\s*GitHub/).count()) throw new Error("something says Install GitHub");
    await page.screenshot({ path: shot("hub-card-first") });
    const goTo = (where: any) => where.getByRole("link", { name: "Go to GitHub connection" });
    const atGitHub = async (from: string) => {
      await page.waitForURL(/#\/new\/apps\/github$/);
      await page.waitForTimeout(300);
      if (await page.locator("dialog[open]").count()) throw new Error(`Go to GitHub connection on ${from} opened a sheet`);
    };
    await goTo(card("Issue Tracker")).click();
    await atGitHub("the card");
    // Its own page says it the same way, with the name plain, and its primary is the same Go to GitHub connection in place
    // of an Install that's off.
    await page.goto(`${web}/#/new/apps/issue-tracker`);
    const first = page.locator(".install-first");
    await first.waitFor();
    if ((await first.textContent())?.replace(/\s+/g, " ").trim() !== "Needs the GitHub connection.") throw new Error(`Issue Tracker's page: ${await first.textContent()}`);
    if (await first.locator("a, button").count()) throw new Error("the line on Issue Tracker's page has a link or a button");
    if (await goTo(page).locator("svg.btn-glyph").count()) throw new Error("Go to GitHub connection has the install mark besides the glyph");
    if (await page.getByRole("button", { name: /^Install( Issue Tracker)?$/ }).count()) throw new Error("Issue Tracker's page has an Install of its own while GitHub is missing");
    await goTo(page).click();
    await atGitHub("Issue Tracker's page");
    // Its install sheet (reached from a file or a link that needs GitHub, opened here as the web client opens it): the same
    // line, and its primary goes to GitHub's page, closing the sheet.
    await page.goto(`${web}/#/new/apps`);
    await page.getByRole("heading", { name: "Official Apps" }).waitFor();
    await page.evaluate(async () => {
      const kit = await import("/kit.js" as string);
      const { installSheet } = await import("/app/install.js" as string);
      installSheet(await kit.api("/hub/issue-tracker/stage", { method: "POST" }), { from: "Official App" });
    });
    const itsSheet = page.locator("dialog[open]", { hasText: "Install Issue Tracker" });
    await itsSheet.locator(".install-first").getByText("Needs the GitHub connection.").waitFor();
    if (await itsSheet.getByRole("button", { name: "Install", exact: true }).count()) throw new Error("Issue Tracker's sheet has an Install that's off");
    await goTo(itsSheet).click();
    await itsSheet.waitFor({ state: "detached" });
    await atGitHub("Issue Tracker's install sheet");
    await page.goto(`${web}/#/new/apps`);
    await page.getByRole("heading", { name: "Official Apps" }).waitFor();
    // The card itself still opens the tool's page.
    await page.getByRole("searchbox", { name: "Search Official Apps" }).fill("");
    await card("Plant Log").click();
    await page.waitForURL(/#\/new\/apps\/plant-log$/);
  });

  await step("Official Tools' pictures come in the page's theme: dark on a dark page, the switch followed while it's open; the owner's Light in Settings over a dark system", async () => {
    const picture = () => page.locator(".hub-card", { hasText: "Plant Log" }).locator("img");
    const shows = (name: string) => page.waitForFunction((n: string) => /\/image\/([a-z-]+)\?/.exec(document.querySelector<HTMLImageElement>(".hub-card img")?.getAttribute("src") ?? "")?.[1] === n, name);
    try {
      await page.emulateMedia({ colorScheme: "light" });
      await page.goto(`${web}/#/new/apps`);
      await picture().waitFor();
      await shows("screen");
      // The system turns dark with the page open: the picture follows, and it loads.
      await page.emulateMedia({ colorScheme: "dark" });
      await shows("screen-dark");
      await page.waitForFunction(() => {
        const img = document.querySelector<HTMLImageElement>(".hub-card img");
        return !!img && img.complete && img.naturalWidth > 0;
      });
      // A tool's page, and its picture larger: dark too.
      await page.locator(".hub-card", { hasText: "Plant Log" }).click();
      await page.waitForURL(/#\/new\/apps\/plant-log$/);
      const own = page.locator(".hub-shot-btn.screen img");
      if (!/\/image\/screen-dark\?/.test((await own.getAttribute("src")) ?? "")) throw new Error(`the tool's page shows ${await own.getAttribute("src")}`);
      await page.locator(".hub-shot-btn.screen").click();
      const large = page.locator(".lightbox-img");
      if (!/\/image\/screen-dark\?/.test((await large.getAttribute("src")) ?? "")) throw new Error(`larger, it shows ${await large.getAttribute("src")}`);
      await large.click();
      await large.waitFor({ state: "detached" });
      // The owner's Light over the dark system: light pictures.
      await page.goto(`${web}/#/settings/general`);
      await page.locator(".setting", { hasText: "Appearance" }).getByRole("button", { name: "Light" }).click();
      await page.goto(`${web}/#/new/apps`);
      await picture().waitFor();
      await shows("screen");
    } finally {
      // Back to the system's, as the steps after this one expect.
      await page.evaluate(() => localStorage.removeItem("hewn.theme"));
      await page.emulateMedia({ colorScheme: null });
      await page.reload();
    }
  });

  await step("Official Tools under + New: the Official tools, a tool's page, its Source code, Install opens the install sheet (cancelled); no Hub tab; ⌘K has Official Tools last", async () => {
    const tabs = await page.locator("nav.main-nav a").allTextContents();
    if (tabs.includes("Hub")) throw new Error(`tabs: ${tabs.join(", ")}`);
    await page.goto(`${web}/#/hub`);
    await page.getByText("That page doesn't exist.").waitFor();
    await page.goto(`${web}/#/new`);
    await page.locator(".start-options").getByText("Official Apps", { exact: true }).click();
    await page.waitForURL(/#\/new\/apps$/);
    await page.getByRole("heading", { name: "Official Apps" }).waitFor();
    await page.locator(".hub-card", { hasText: "Plant Log" }).waitFor();
    const cards = await page.locator(".hub-card").count();
    if (cards < 7) throw new Error(`${cards} of Official Tools`);
    // The starter is a Reading List: Hewn's counts as yours (same id), so it offers Open and Install a copy.
    await page.locator(".hub-card", { hasText: "Reading List" }).getByText("Installed").waitFor();
    await page.screenshot({ path: shot("hub") });
    await page.locator(".hub-card", { hasText: "Plant Log" }).click();
    await page.waitForURL(/#\/new\/apps\/plant-log$/);
    await page.getByRole("heading", { name: "Plant Log" }).waitFor();
    // What it keeps sits behind the fold, closed until it's opened.
    await page.locator(".hub-what").getByText("Data", { exact: true }).click();
    await page.locator(".hub-what").getByText(/^Your plants/).waitFor();
    await page.locator(".hub-what").getByRole("button", { name: "Source code ›" }).click();
    const code = page.locator("dialog[open]", { hasText: "Source code v" });
    // Its head: "Source code", the chip and the app's name; no dot and no "read-only" (#672).
    await code.locator(".sheet-head").getByText("Plant Log", { exact: true }).waitFor();
    await code.locator(".code-line").first().waitFor();
    await code.getByRole("button", { name: "Done" }).click();
    await code.waitFor({ state: "detached" });
    await page.locator(".info-head").getByRole("button", { name: "Install", exact: true }).click();
    const sheet = page.locator("dialog[open]", { hasText: "Install Plant Log" });
    // Official Tools are Apache-2.0: the sheet says so.
    await sheet.getByText("License: Apache 2.0").waitFor();
    await sheet.getByText(/^Official App/).waitFor();
    await page.screenshot({ path: shot("hub-install") });
    await sheet.getByRole("button", { name: "Cancel" }).click();
    await sheet.waitFor({ state: "detached" });
    await page.goto(`${web}/#/new/apps/reading-list`);
    await page.locator(".info-head").getByRole("button", { name: "Install a copy" }).waitFor();
    await page.locator(".info-head").getByRole("button", { name: "Open", exact: true }).waitFor();
    // ⌘K: "log" names Official Tools (Plant Log, Running Log) and finds Activity by its words; yours first, Official Tools last.
    await page.getByRole("button", { name: "Search and commands" }).click();
    await page.getByPlaceholder("Search apps, pages and actions").fill("log");
    await page.locator(".palette-item", { hasText: "Plant Log" }).waitFor();
    // Its Install, as everywhere, with Hewn's install glyph before the word.
    if (!(await page.locator(".palette-item", { hasText: "Plant Log" }).locator(".palette-tail svg.btn-glyph").count())) throw new Error("⌘K's Install has no glyph");
    const groups = await page.locator(".palette-group").allTextContents();
    if (groups.at(-1) !== "Official Apps" || groups.indexOf("Official Apps") !== groups.length - 1 || groups.length < 2) throw new Error(`groups: ${groups.join(", ")}`);
    // The arrows wrap: Up on the first item goes to the last, Down on the last back to the first.
    const active = () => page.locator(".palette-item").evaluateAll((els: Element[]) => els.findIndex((e) => e.classList.contains("active")));
    const last = (await page.locator(".palette-item").count()) - 1;
    if ((await active()) !== 0) throw new Error(`starts at ${await active()}`);
    await page.keyboard.press("ArrowUp");
    if ((await active()) !== last) throw new Error(`Up from the first: ${await active()}, not ${last}`);
    await page.keyboard.press("ArrowDown");
    if ((await active()) !== 0) throw new Error(`Down from the last: ${await active()}`);
    // Nothing shown: the arrows do nothing, and Enter still runs nothing.
    await page.getByPlaceholder("Search apps, pages and actions").fill("zzqx");
    await page.getByText("Nothing matches.").waitFor();
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await page.getByText("Nothing matches.").waitFor();
    await page.getByPlaceholder("Search apps, pages and actions").fill("log");
    await page.keyboard.press("ArrowDown");
    if ((await active()) !== 1) throw new Error(`after nothing shown, Down: ${await active()}`);
    await page.keyboard.press("Escape");
  });

  await step("an old link from before 0.5.0 opens the page it opened (#996): Official Apps, an app there, an app's Activity; the address becomes the new one, and Back doesn't step through the old", async () => {
    // A bookmark, opened in a new load of the web client (the first route), and as a hash in a loaded one.
    await page.evaluate(() => history.replaceState(null, "", "#/new/tools/plant-log"));
    await page.reload();
    await page.waitForURL(/#\/new\/apps\/plant-log$/);
    await page.getByRole("heading", { name: "Plant Log" }).waitFor();
    await page.goto(`${web}/#/new/tools?guide=get-started`);
    await page.waitForURL(/#\/new\/apps\?guide=get-started$/);
    await page.getByRole("heading", { name: "Official Apps" }).waitFor();
    await page.goto(`${web}/#/activity?capability=reading-list&view=calls`);
    await page.waitForURL(/#\/activity\?app=reading-list&view=calls$/);
    await page.locator(".chip.selected", { hasText: "Reading List" }).waitFor();
    // A link followed in the page, as an Inbox row's is: the same, and Back returns to Activity, not to the old address.
    await page.evaluate(() => (location.hash = "#/new/tools/plant-log?install=1"));
    await page.waitForURL(/#\/new\/apps\/plant-log\?install=1$/);
    await page.getByRole("heading", { name: "Plant Log" }).waitFor();
    const sheet = page.locator("dialog[open]", { hasText: "Install Plant Log" });
    if (await sheet.count()) {
      await sheet.getByRole("button", { name: "Cancel" }).click();
      await sheet.waitFor({ state: "detached" });
    }
    await page.goBack();
    await page.waitForURL(/#\/activity\?app=reading-list&view=calls$/);
    await page.locator(".chip.selected", { hasText: "Reading List" }).waitFor();
  });

  await step("a connection that asks for a secret shows it on its page: \"Secret\" above \"What it needs\", with what the secret may do and where to make one (follow-up to #392); its card in Official Tools names neither the secret nor the hosts it reaches (#675)", async () => {
    await page.goto(`${web}/#/new/apps`);
    await page.locator(".hub-card", { hasText: "Habits" }).waitFor();
    // GitHub's card, on whichever page of Official Tools it is: found by its name. Its secret and hosts are on its
    // install sheet and its page.
    await page.getByRole("searchbox", { name: "Search Official Apps" }).fill("GitHub");
    const card = page.locator(".hub-card", { hasText: "GitHub" }).first();
    await card.waitFor();
    const said = (await card.innerText()).replace(/\s+/g, " ");
    if (/reaches|Your GitHub token/.test(said)) throw new Error(`GitHub's card in Official Tools: "${said}" (no hosts, no secret)`);
    await page.goto(`${web}/#/new/apps/github`);
    // Source code ›, with the code glyph before its words (#675).
    await page.locator(".hub-what .install-source", { hasText: "Source code ›" }).locator(".btn-glyph").waitFor();
    const key = page.locator(".secret-card");
    await key.getByText("GitHub secret (Token)", { exact: true }).waitFor();
    // Where to paste it is the Set up sheet's to say, not this card's (#730).
    if (await key.getByText(/Paste it under|Only this connection/).count()) throw new Error(`the secret card: "${await key.innerText()}"`);
    const where = await key.getByRole("link", { name: "Where to make one ›" }).getAttribute("href");
    if (where !== "https://github.com/settings/personal-access-tokens/new") throw new Error(`Where to make one: ${where}`);
    // Above What it needs, in the same column.
    const order = await page.evaluate(() => [...document.querySelectorAll(".hub-cols .info-section .eyebrow")].map((e) => e.textContent));
    if (order.indexOf("Secret") !== order.indexOf("What it needs") - 1) throw new Error(`the page's cards: ${order.join(", ")}`);
    // Pictures for the owner's look: the card and the page, light and dark, desktop and phone.
    for (const [form, viewport] of [["phone", { width: 390, height: 844 }], ["desktop", { width: 1280, height: 860 }]] as const) {
      for (const scheme of ["light", "dark"] as const) {
        const ctx = await browser.newContext({ viewport, isMobile: form === "phone", hasTouch: form === "phone", deviceScaleFactor: 2, colorScheme: scheme, reducedMotion: "reduce" });
        try {
          await ctx.addCookies(await page.context().cookies());
          const p = await ctx.newPage();
          await p.goto(`${web}/#/new/apps`);
          await p.getByRole("searchbox", { name: "Search Official Apps" }).fill("GitHub");
          await p.locator(".hub-card", { hasText: "GitHub" }).first().evaluate((e: Element) => e.scrollIntoView({ block: "center" }));
          await p.screenshot({ path: shot(`secret-card-${form}-${scheme}`) });
          await p.goto(`${web}/#/new/apps/github`);
          await p.locator(".secret-card").evaluate((e: Element, block: string) => e.scrollIntoView({ block: block as ScrollLogicalPosition }), form === "phone" ? "start" : "center");
          await p.screenshot({ path: shot(`secret-page-${form}-${scheme}`) });
        } finally {
          await ctx.close();
        }
      }
    }
  });

  await step("a tool's page in Official Tools fits a phone's screen, with or without the phone's own viewport; its operations' lines are cut, not widening it (#514)", async () => {
    for (const mobile of [true, false]) {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: mobile, hasTouch: mobile, reducedMotion: "reduce" });
      try {
        await ctx.addCookies(await page.context().cookies());
        const phone = await ctx.newPage();
        for (const id of ["idea-tracker", "plant-log", "github"]) {
          await phone.goto(`${web}/#/new/apps/${id}`);
          await phone.locator(".hub-cols .list > li").first().waitFor();
          const m = await phone.evaluate(() => ({
            inner: innerWidth,
            scroll: document.documentElement.scrollWidth,
            wide: [...document.querySelectorAll("main *")].filter((e) => e.getBoundingClientRect().right > innerWidth + 0.5).map((e) => `${e.tagName.toLowerCase()}.${[...e.classList].join(".")}`).slice(0, 4),
          }));
          if (m.inner !== 390 || m.scroll !== 390 || m.wide.length) throw new Error(`${id} at 390 px${mobile ? " (a phone's viewport)" : ""}: ${m.inner} px wide, ${m.scroll} px to scroll, past the edge: ${m.wide.join(", ")}`);
        }
      } finally {
        await ctx.close();
      }
    }
  });

  await step("one of the Official Tools installs from + New with its sample data, once the owner ticks its box (unticked until then, #664)", async () => {
    await page.goto(`${web}/#/new`);
    await page.locator(".start-options").getByText("Official Apps", { exact: true }).click();
    await page.locator(".hub-card", { hasText: "Kid Quotes" }).click();
    await page.locator(".info-head").getByRole("button", { name: "Install", exact: true }).click();
    const sheet = page.locator("dialog[open]", { hasText: "Install Kid Quotes" });
    // Unticked until the owner ticks it (#664): here they do.
    const sample = sheet.getByRole("checkbox", { name: /Start with sample data/ });
    if (await sample.isChecked()) throw new Error("Start with sample data is ticked before the owner ticks it");
    await sample.check();
    await sheet.getByRole("button", { name: "Install", exact: true }).click();
    await page.waitForURL(/#\/b\//);
    const until = Date.now() + 120_000;
    let st: any;
    // Its sample data replays after it goes live: wait for the build to say so.
    const replayed = (s: any) => s.builds.find((b: any) => b.capabilityId === "kid-quotes")?.log?.some((l: string) => /sample data(:| stopped)/.test(l));
    while (Date.now() < until && !replayed((st = await sv.admin("status", {})))) await new Promise((r) => setTimeout(r, 500));
    if (!st.capabilities.find((c: any) => c.id === "kid-quotes")?.version || !replayed(st)) throw new Error(`Kid Quotes didn't go live with its sample data: ${JSON.stringify(st.builds[0]?.log?.slice(-5))}`);
    const quotes = await sv.admin("invoke", { capabilityId: "kid-quotes", operation: "list_quotes", input: {} });
    if (!(JSON.stringify(quotes.result ?? {}).length > 200)) throw new Error(`no sample data: ${JSON.stringify(quotes)}`);
    const src = (await sv.admin("call", { method: "get", args: ["kid-quotes"] })).result.source;
    if (src?.from !== "hub" || src?.id !== "kid-quotes") throw new Error(`source: ${JSON.stringify(src)}`);    // A file or a link: a link Hewn won't fetch says why under the field, and the sheet stays.
    await page.goto(`${web}/#/new`);
    await page.locator(".start-options").getByText("A file or a link someone shared").click();
    const r1 = page.locator("dialog[open]", { hasText: "Install from a file or link" });
    await r1.getByLabel("A link to an app file").fill("http://example.com/plant-log.hewn.zip");
    await r1.getByRole("button", { name: "Fetch" }).click();
    await r1.getByText("The link isn't https. Hewn fetches only https links.").waitFor();
    await r1.getByRole("button", { name: "Cancel" }).click();
    await r1.waitFor({ state: "detached" });
  });

  await step("an update from Official Tools (#472): none at their version; one offered shows a band on the tool's page and one Inbox row whose sheet has Update; only the owner's press sends it", async () => {
    // At Official Tools' version: nothing offered, nothing in the Inbox.
    const none = await okJson("updates", ownerApi("/hub-updates"));
    if (none.length) throw new Error(`offered at their version: ${JSON.stringify(none)}`);
    // A later version (Official Tools ship one version of each here): the page is told there is one.
    const offer = { capabilityId: "kid-quotes", name: "Kid Quotes", id: "kid-quotes", from: 1, to: 2, official: { from: 2, to: 3 }, line: "Says who said it", changes: [{ line: "Says who said it", date: "2026-12-22" }], missing: [] as string[], behind: [] as string[], behindAs: {} as Record<string, string>, updating: [] as string[], notNow: false, offered: true };
    const install = (await sv.admin("status", {})).builds.find((b: any) => b.capabilityId === "kid-quotes");
    const posts: string[] = [];
    const bodies: string[] = [];
    const LIST = /\/api\/hub-updates$/;
    const ONE = /\/api\/hub-updates\/[^/?]+$/;
    const INBOX = /\/api\/inbox(\?.*)?$/;
    // Turning updates off or on again fails here: the button is itself again, for another try.
    const OFFERED = /\/api\/hub-updates\/[^/?]+\/offered$/;
    let offered: typeof offer | (typeof offer)[] = offer;
    await page.route(OFFERED, (route: any) => route.fulfill({ status: 500, json: { error: "internal", message: "Hewn couldn't save that" } }));
    const itselfAgain = async (button: any, name: string) => {
      await button.click();
      await page.getByText("Hewn couldn't save that").first().waitFor();
      await page.waitForFunction((n: string) => [...document.querySelectorAll("button")].some((b) => b.textContent?.trim() === n && !b.disabled && b.getAttribute("aria-busy") !== "true"), name);
    };
    await page.route(LIST, (route: any) => route.fulfill({ json: [offered].flat() }));
    // Sent: answered with a build of the tool's, whose page follows.
    await page.route(ONE, (route: any) => (posts.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`), bodies.push(route.request().postData() ?? ""), route.fulfill({ json: { buildId: install.buildId, capabilityId: "kid-quotes", status: "validating" } })));
    await page.route(INBOX, async (route: any) => {
      // A poll still on its way when the step unroutes is the page's own: let it go. Sent on to the loopback address
      // (sendOn): a runner whose resolver doesn't know hewn.localhost (macOS) would fail a bare fetch, and the poll hang.
      try {
        const r = await (await sendOn(route)).json();
        await route.fulfill({ json: { ...r, needs: [...r.needs.filter((n: any) => n.kind !== "updates"), { kind: "updates", id: "updates", title: [offered].flat().length === 2 ? "2 updates" : "1 update", detail: [offered].flat().map((o) => o.name).join(" and "), severity: "info", action: "Review", capabilityIds: [offered].flat().map((o) => o.capabilityId) }] } });
      } catch {}
    });
    try {
      // Turned off: the page's way back. Its failure leaves "Turn updates on again" to press again.
      offered = { ...offer, offered: false };
      await page.goto(`${web}/#/c/kid-quotes`);
      await itselfAgain(page.locator(".upd-off-band").getByRole("button", { name: "Turn updates on again" }), "Turn updates on again");
      offered = offer;
      await page.goto(`${web}/#/`);
      await page.goto(`${web}/#/c/kid-quotes`);
      const band = page.locator(".upd-band");
      await band.getByText("v3 is available").waitFor();
      await band.getByText("Says who said it").waitFor();
      // What changed: this update in the Updates sheet, in Official Apps' numbers (the band's, #672), with what it brings.
      await band.getByRole("button", { name: "What changed ›" }).click();
      const one = page.locator("dialog.upd-sheet");
      await one.getByText("Kid Quotes v2 → v3").waitFor();
      await one.getByText("Says who said it").waitFor();
      if (await one.getByRole("button", { name: "Turn off updates for this app" }).count()) throw new Error("the sheet from the tool's page offers turning updates off");
      await one.getByRole("button", { name: "Close" }).click();
      await one.waitFor({ state: "detached" });
      // One that needs a tool the owner doesn't have: the band names it, with install it first, and has no Update.
      offered = { ...offer, missing: ["running-log"] };
      await page.goto(`${web}/#/`);
      await page.goto(`${web}/#/c/kid-quotes`);
      await band.getByText("v3 depends on", { exact: false }).waitFor();
      await band.getByRole("link", { name: "install it first" }).waitFor();
      if (await band.getByRole("button", { name: "Update", exact: true }).count()) throw new Error("Update offered while v3 needs a tool the owner doesn't have");
      // One that needs the update of a tool the owner has (#821): "Needs the update of ◎ Kid Quotes first.", counted in Update all,
      // and started after that one, waiting for its build.
      const blocked = { ...offer, capabilityId: "plant-log", name: "Plant Log", id: "plant-log", line: "Waters by the season", changes: [{ line: "Waters by the season", date: "2026-12-22" }], missing: ["kid-quotes"], behind: ["kid-quotes"], behindAs: { "kid-quotes": "kid-quotes" } };
      offered = [offer, blocked];
      await page.goto(`${web}/#/`);
      await page.locator(".inbox-btn").click();
      await page.locator(".inbox-row", { hasText: "2 updates" }).click();
      const both = page.locator("dialog.upd-sheet");
      const blockedRow = both.locator("li", { hasText: "Plant Log" });
      await blockedRow.locator(".upd-needs", { hasText: /^Needs the update of Kid Quotes first\.$/ }).locator('a[href="#/c/kid-quotes"] .cap-ref .app-icon').waitFor();
      if (await blockedRow.getByRole("button", { name: "Update", exact: true }).count()) throw new Error("Update on the row of one that waits for another's update");
      await both.getByRole("button", { name: "Update both" }).click();
      await both.waitFor({ state: "detached" });
      // Two started: counted, not named in a row.
      await page.locator(".toast", { hasText: "Both apps are updating." }).waitFor();
      if (posts.join() !== "POST /api/hub-updates/kid-quotes,POST /api/hub-updates/plant-log") throw new Error(`sent: ${posts.join(", ")}`);
      if (bodies[0] || JSON.parse(bodies[1]).after !== install.buildId) throw new Error(`what each waits for: ${bodies.join(" | ")}`);
      posts.length = bodies.length = 0;
      // Kid Quotes' update on its way: Plant Log's waits, with no Update until Kid Quotes is live.
      offered = { ...blocked, updating: ["kid-quotes"] };
      await page.goto(`${web}/#/`);
      await page.locator(".inbox-btn").click();
      await page.locator(".inbox-row", { hasText: "1 update" }).click();
      const after = page.locator("dialog.upd-sheet");
      await after.locator(".upd-needs", { hasText: /^Waits for the update of Kid Quotes\.$/ }).waitFor();
      if (await after.getByRole("button", { name: /^Update/ }).count()) throw new Error("Update on the row of one that waits for another's update on its way");
      await page.keyboard.press("Escape");
      await after.waitFor({ state: "detached" });
      offered = offer;
      await page.goto(`${web}/#/`);
      await page.locator(".inbox-btn").click();
      const updRow = page.locator(".inbox-row", { hasText: "1 update" });
      await updRow.getByRole("button", { name: "Not now" }).waitFor();
      await updRow.click();
      const sheet = page.locator("dialog.upd-sheet");
      await sheet.getByText("Kid Quotes v2 → v3").waitFor();
      await sheet.getByText("Says who said it").waitFor();
      await sheet.getByText("Data, secrets, settings and schedules stay as they are.").waitFor();
      await itselfAgain(sheet.getByRole("button", { name: "Turn off updates for this app" }), "Turn off updates for this app");
      // One tool: its own Update, no button for all of them.
      if (await sheet.getByRole("button", { name: /^Update (both|all)/ }).count()) throw new Error("a button for all with one tool");
      if (posts.length) throw new Error(`sent before the press: ${posts.join(", ")}`);
      await sheet.getByRole("button", { name: "Update", exact: true }).click();
      await page.waitForURL(new RegExp(`#/b/${install.buildId}$`));
      if (posts.join() !== "POST /api/hub-updates/kid-quotes") throw new Error(`sent: ${posts.join(", ")}`);
    } finally {
      await page.unroute(LIST);
      await page.unroute(ONE);
      await page.unroute(INBOX);
      await page.unroute(OFFERED);
      // The last route gone, Playwright stops intercepting: a request the page sent just then (the build page's
      // /api/capabilities) can be left paused for good, if its requestPaused came before its requestWillBeSent. Its
      // tools list is cached, so every page after waits on it and draws nothing (the next step's Install, 30 s). A
      // new document drops it: the next step starts on a page that answers.
      await page.goto(`${web}/#/new`);
      await page.reload();
      await page.locator(".start-options").waitFor();
    }
  });

  await step("Aurora Watch from Official Tools: its install sheet offers its evening fetch as a switch, on, with its time in Hewn's zone; installed, it's under Info › Schedules with its switch (#471)", async () => {
    const open = async (p: any) => {
      await p.goto(`${web}/#/new/apps/aurora-watch`);
      await p.locator(".info-head").getByRole("button", { name: "Install", exact: true }).click();
      const sheet = p.locator("dialog[open]", { hasText: "Install Aurora Watch" });
      const row = sheet.locator(".install-schedules li", { hasText: "Fetch tonight" });
      // In Hewn's time zone, by its city, and the time as the browser writes it.
      // The zone by its city ("(Stockholm time)"), or by its name where it has none: CI runs in UTC ("(UTC)").
      await row.getByText(new RegExp(`^Daily at (18:00|6:00\\sPM) \\([^()]+\\)$`)).waitFor();
      // Its reason under it behind a Why fold, a sentence of its own, closed until it's opened.
      const why = row.locator("details", { has: p.getByText("Why", { exact: true }) });
      if (await why.evaluate((d: HTMLDetailsElement) => d.open)) throw new Error("the schedule's Why starts open");
      await why.locator("summary").click();
      await why.getByText("Tonight is ready when you look.", { exact: true }).waitFor();
      await why.locator("summary").click();
      return { sheet, row };
    };
    // Pictures for the owner's look: a phone and a desktop, light and dark, the section in view.
    for (const [form, viewport] of [["phone", { width: 390, height: 844 }], ["desktop", { width: 1280, height: 860 }]] as const) {
      for (const scheme of ["light", "dark"] as const) {
        const ctx = await browser.newContext({ viewport, isMobile: form === "phone", hasTouch: form === "phone", deviceScaleFactor: 2, colorScheme: scheme, reducedMotion: "reduce" });
        try {
          await ctx.addCookies(await page.context().cookies());
          const p = await ctx.newPage();
          const { sheet } = await open(p);
          await sheet.locator(".install-schedules").evaluate((e: Element) => e.scrollIntoView({ block: "center" }));
          await p.screenshot({ path: shot(`install-schedules-${form}-${scheme}`) });
        } finally {
          await ctx.close();
        }
      }
    }
    const { sheet, row } = await open(page);
    if ((await row.getByRole("checkbox").count()) !== 1 || !(await row.getByRole("checkbox").isChecked())) throw new Error("the suggested schedule isn't a switch that's on");
    // Its label names what it is, for a screen reader: the operation and when it runs.
    await row.getByRole("checkbox", { name: /^Fetch tonight, Daily at (18:00|6:00\sPM)$/ }).waitFor();
    // The build page's looks at the tool once it's live are held until the owner has gone on to its Info: the Allow sheet
    // they would open doesn't open over Info (#657).
    const toolUrl = /\/api\/capabilities\/aurora-watch(\?|$)/;
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    let seen = () => {};
    const looked = new Promise<void>((r) => (seen = r));
    await page.route(toolUrl, async (r: any) => {
      if (r.request().method() !== "GET" || !page.url().includes("#/b/")) return r.continue();
      seen();
      await gate;
      await r.continue().catch(() => {});
    });
    await sheet.getByRole("button", { name: "Install", exact: true }).click();
    await page.waitForURL(/#\/b\//);
    const until = Date.now() + 120_000;
    let mine: any[] = [];
    while (Date.now() < until && !(mine = (await sv.admin("call", { method: "listSchedules", args: ["aurora-watch"] })).result ?? []).length) await new Promise((r) => setTimeout(r, 500));
    if (mine.length !== 1 || mine[0].operation !== "fetch_tonight" || mine[0].cadence !== "daily 18:00" || mine[0].status !== "active") throw new Error(`Aurora Watch's schedules: ${JSON.stringify(mine)}`);
    if (!(await Promise.race([looked.then(() => true), new Promise((r) => setTimeout(() => r(false), 60_000))]))) throw new Error("the build page didn't look at Aurora Watch once it was live");
    await page.goto(`${web}/#/c/aurora-watch`);
    release();
    await page.getByText(/^Daily at (18:00|6:00\sPM), waits for your approval$/).waitFor();
    await new Promise((r) => setTimeout(r, 1500));
    await page.unroute(toolUrl);
    if (await page.locator("dialog[open]").count()) throw new Error(`a sheet opened over Info after the owner left the build page: ${await page.locator("dialog[open]").first().innerText()}`);
    const info = page.locator(".info-section", { hasText: "Schedules" }).locator("li", { hasText: "Fetch tonight" });
    // Its hosts wait for the owner's approval after the install: its runs are skipped until then, and the row says so,
    // with where to give it (follow-up to #541).
    const ready = async () => (await sv.admin("readiness", { capabilityId: "aurora-watch" })).ready;
    if (await ready()) throw new Error("Aurora Watch is ready right after its install: its hosts were to wait for approval");
    {
      await info.getByText(/^Daily at (18:00|6:00\sPM), waits for your approval$/).waitFor();
      await info.getByText("Allow what this app needs, and the schedule starts running.", { exact: true }).waitFor();
      for (const [form, viewport] of [["phone", { width: 390, height: 844 }], ["desktop", { width: 1280, height: 860 }]] as const)
        for (const scheme of ["light", "dark"] as const) {
          const ctx = await browser.newContext({ viewport, isMobile: form === "phone", hasTouch: form === "phone", deviceScaleFactor: 2, colorScheme: scheme, reducedMotion: "reduce" });
          try {
            await ctx.addCookies(await page.context().cookies());
            const p = await ctx.newPage();
            await p.goto(`${web}/#/c/aurora-watch`);
            const waits = p.getByText(/^Daily at (18:00|6:00\sPM), waits for your approval$/);
            await waits.waitFor();
            await waits.evaluate((e: Element) => e.scrollIntoView({ block: "center" }));
            await p.screenshot({ path: shot(`schedule-waits-${form}-${scheme}`) });
          } finally {
            await ctx.close();
          }
        }
      await info.getByRole("button", { name: "View", exact: true }).click();
      await page.locator("dialog[open]").waitFor();
      await page.keyboard.press("Escape");
      await page.locator("dialog[open]").waitFor({ state: "hidden" });
      await sv.admin("approve", { capabilityId: "aurora-watch" });
      if (!(await ready())) throw new Error("Aurora Watch isn't ready after its approval");
      await page.reload();
    }
    await info.getByText(/Daily at (18:00|6:00\sPM), next /).waitFor();
    if (!(await info.getByRole("checkbox", { name: "On" }).isChecked())) throw new Error("Info › Schedules: its switch isn't on");
    // Gone again, schedule and all: later steps count what Home shows (a widget its tool draws, its marks), as before.
    await sv.admin("call", { method: "archive", args: ["aurora-watch"] });
    // Deleted, it's in the Inbox's Recent by its name and its own glyph, not a letter (#822).
    await page.goto(`${web}/#/`);
    await page.reload();
    await page.locator(".inbox-btn").click();
    const deleted = page.locator(".inbox-recent li", { hasText: /^(?!.*Permanently).*Deleted/ }).filter({ hasText: "Aurora Watch" }).first();
    await deleted.waitFor();
    if ((await deleted.locator(".app-icon").first().innerText()).trim()) throw new Error("Recent draws a deleted app as a letter, not its glyph");
    // A grant's row says what it allowed, whole: it wraps, with nothing cut off (on a phone too, in the E2E's own size).
    const allowed = page.locator(".inbox-recent li", { hasText: "You allowed" }).first();
    await allowed.getByText(/^(services\.swpc\.noaa\.gov|api\.met\.no|geocoding-api\.open-meteo\.com|api\.open-meteo\.com)$/).waitFor();
    if (await allowed.locator(".says").evaluate((e: Element) => [e, ...e.querySelectorAll("*")].some((x) => x.scrollWidth > x.clientWidth + 1))) throw new Error("Recent cuts a grant's row short");
    await page.keyboard.press("Escape");
    await sv.admin("call", { method: "purge", args: ["aurora-watch", "aurora-watch"] });
    if (((await sv.admin("call", { method: "listSchedules", args: [] })).result ?? []).some((x: any) => x.capabilityId === "aurora-watch")) throw new Error("Aurora Watch's schedule outlived it");
    // Gone for good, it's still named as it was in the Inbox's Recent, never by its id (#822).
    await page.goto(`${web}/#/`);
    await page.locator(".inbox-btn").click();
    const gone = page.locator(".inbox-recent li", { hasText: "Permanently deleted" }).first();
    await gone.getByText("Aurora Watch", { exact: true }).waitFor();
    if (await page.locator(".inbox-recent").getByText("aurora-watch", { exact: true }).count()) throw new Error("Recent names a deleted app by its id");
    await page.keyboard.press("Escape");
    // Leave a page with no Schedules section: the next step's hash change to another tool's Info would find this one's first.
    await page.goto(`${web}/#/new`);
    await page.locator(".start-options").waitFor();
  });

  await step("Hewn Feedback from Official Tools installs without GitHub, empty without its sample data, and says following needs it; what's typed in its Subject and Body is kept as a draft, and Post on GitHub opens GitHub's New issue page in a new tab, filled in, and the box starts a new draft; a text too long for it goes on the clipboard, and the screen says so (#394); a draft is deleted from its row or from the box, with Undo; Post from Hewn asks first on the page, with the title and the text", async () => {
    await page.goto(`${web}/#/new/apps/hewn-feedback`);
    await page.locator(".info-head").getByRole("button", { name: "Install", exact: true }).click();
    const sheet = page.locator("dialog[open]", { hasText: "Install Hewn Feedback" });
    // GitHub is a tool it works with, not one it needs: Install doesn't wait for it. Sample drafts are offered, off until
    // ticked (#844): left off, it installs empty.
    await sheet.getByText("Works with").first().waitFor();
    if (await sheet.getByRole("checkbox", { name: /Start with sample data/ }).isChecked()) throw new Error("Hewn Feedback's sample data is ticked before the owner ticks it");
    await sheet.getByRole("button", { name: "Install", exact: true }).click();
    await page.waitForURL(/#\/b\//);
    const until = Date.now() + 120_000;
    while (Date.now() < until && !(await sv.admin("status", {})).capabilities.find((c: any) => c.id === "hewn-feedback")?.version) await new Promise((r) => setTimeout(r, 500));
    // GitHub's own site isn't reached from a test: its New issue page is answered here, and every request to it is kept.
    const toGitHub: { method: string; url: string }[] = [];
    await page.context().route("https://github.com/**", (route: any) => (toGitHub.push({ method: route.request().method(), url: route.request().url() }), route.fulfill({ status: 200, contentType: "text/html", body: "<title>New issue</title>" })));
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: web });
    const drafts = async () => (await sv.admin("invoke", { capabilityId: "hewn-feedback", operation: "list_feedback", input: {} })).result.drafts;
    try {
      await page.goto(`${web}/#/app/hewn-feedback`);
      const fb = page.frameLocator(".app-frame");
      await fb.getByText("Your issues show here once the GitHub connection is installed and allowed.", { exact: true }).waitFor();
      await fb.getByRole("link", { name: "Open Info", exact: true }).waitFor();
      if ((await drafts()).length) throw new Error("a fresh install isn't empty");
      // A body with no subject yet is kept too, titled by its first line; Post asks for a subject and opens nothing.
      await fb.getByLabel("Body").fill("I open Habits every morning.");
      const until0 = Date.now() + 10_000;
      while (Date.now() < until0 && (await drafts())[0]?.title !== "I open Habits every morning.") await new Promise((r) => setTimeout(r, 200));
      if ((await drafts())[0]?.title !== "I open Habits every morning.") throw new Error(`a body alone: ${JSON.stringify(await drafts())}`);
      const tabs0 = page.context().pages().length;
      // Dimmed (aria-disabled) while there's no subject, but a press still reaches it: force, as Playwright waits for enabled.
      await fb.getByRole("link", { name: "Post on GitHub ↗" }).click({ force: true });
      await fb.getByText("Write a subject to post.", { exact: true }).waitFor();
      if (page.context().pages().length !== tabs0) throw new Error("Post with no subject opened a tab");
      await fb.getByLabel("Subject").fill("Pin a tool to the top of Home");
      if (await fb.getByText("Write a subject to post.", { exact: true }).isVisible()) throw new Error("the subject's error stays once one is typed");
      // Kept as a draft as it's typed: the page says nothing of it, so the draft is looked for.
      const until1 = Date.now() + 10_000;
      while (Date.now() < until1 && (await drafts())[0]?.title !== "Pin a tool to the top of Home") await new Promise((r) => setTimeout(r, 200));
      const kept = await drafts();
      if (kept.length !== 1 || kept[0].title !== "Pin a tool to the top of Home" || kept[0].body !== "I open Habits every morning.") throw new Error(`kept: ${JSON.stringify(kept)}`);
      const [tab] = await Promise.all([page.context().waitForEvent("page"), fb.getByRole("link", { name: "Post on GitHub ↗" }).click()]);
      await tab.waitForLoadState();
      if (tab.url() !== "https://github.com/hewntools/hewn/issues/new?title=Pin%20a%20tool%20to%20the%20top%20of%20Home&body=I%20open%20Habits%20every%20morning.") throw new Error(`the new tab: ${tab.url()}`);
      await tab.close();
      const until2 = Date.now() + 10_000;
      while (Date.now() < until2 && !(await drafts())[0]?.opened_at) await new Promise((r) => setTimeout(r, 200));
      if (!(await drafts())[0]?.opened_at) throw new Error("opening GitHub's page wasn't noted on the draft");
      // The draft waits in Drafts for its issue, and the box starts a new one, with no line under it: GitHub's page says the rest.
      await fb.locator("#drafts").getByRole("button", { name: "Pin a tool to the top of Home", exact: true }).waitFor();
      if ((await fb.getByLabel("Subject").inputValue()) !== "" || (await fb.getByLabel("Body").inputValue()) !== "") throw new Error("the box kept the draft after Post on GitHub");
      if (await fb.locator("#after").isVisible()) throw new Error(`a line under the box after Post on GitHub: ${await fb.locator("#after").textContent()}`);
      if (await fb.getByRole("button", { name: "New", exact: true }).count()) throw new Error("the box still has New");

      // Too long for an address: a new draft; the screen says so, and the press itself puts the text on the clipboard.
      const long = `Steps:\n${"A step that happened. ".repeat(400)}`;
      await fb.getByLabel("Subject").fill("A long one");
      await fb.getByLabel("Body").fill(long);
      await fb.getByText("It's too long for GitHub's page, so press Post on GitHub to copy the text, then paste it there.", { exact: true }).waitFor();
      const [tab2] = await Promise.all([page.context().waitForEvent("page"), fb.getByRole("link", { name: "Post on GitHub ↗" }).click()]);
      await tab2.waitForLoadState();
      const asked = new URL(tab2.url()).searchParams;
      await tab2.close();
      if (asked.get("title") !== "A long one" || !/^\(The text is on your clipboard/.test(asked.get("body") ?? "")) throw new Error(`the long one's tab: ${JSON.stringify([...asked])}`);
      await fb.getByText("The text is on your clipboard, so paste it into the box on GitHub in place of the line that asks for it, then press Submit there.", { exact: true }).waitFor();
      const clip = await page.evaluate(() => navigator.clipboard.readText());
      if (clip !== long.trim()) throw new Error(`the clipboard holds ${clip.length} characters, not the text's ${long.trim().length}`);
      // The first draft is in the list, and opens into the box again.
      await fb.locator("#drafts").getByRole("button", { name: "Pin a tool to the top of Home", exact: true }).click();
      if ((await fb.getByLabel("Subject").inputValue()) !== "Pin a tool to the top of Home" || (await fb.getByLabel("Body").inputValue()) !== "I open Habits every morning.") throw new Error("the draft didn't open into the boxes");
      if (toGitHub.some((r) => r.method !== "GET")) throw new Error(`something was sent to GitHub: ${JSON.stringify(toGitHub)}`);

      // Delete draft under the box: the draft in it goes, with Undo, and the box starts a new one.
      await fb.getByRole("button", { name: "Delete draft", exact: true }).click();
      await fb.getByText("Draft deleted", { exact: true }).waitFor();
      if ((await fb.getByLabel("Subject").inputValue()) !== "" || (await fb.getByLabel("Body").inputValue()) !== "") throw new Error("the box kept the deleted draft");
      if (await fb.locator("#delete-draft").isVisible()) throw new Error("an empty box, with no draft kept, offers Delete draft");
      const until4 = Date.now() + 10_000;
      while (Date.now() < until4 && (await drafts()).some((d: { title: string }) => d.title === "Pin a tool to the top of Home")) await new Promise((r) => setTimeout(r, 200));
      if ((await drafts()).some((d: { title: string }) => d.title === "Pin a tool to the top of Home")) throw new Error("Delete draft left the draft");
      await fb.locator(".toast", { hasText: "Draft deleted" }).getByRole("button", { name: "Undo", exact: true }).click();
      await fb.locator("#drafts").getByRole("button", { name: "Pin a tool to the top of Home", exact: true }).waitFor();
      // The ✕ on a row in Drafts deletes that draft, with Undo too.
      await fb.getByRole("button", { name: "Delete the draft A long one", exact: true }).click();
      await fb.getByText("Draft deleted", { exact: true }).first().waitFor();
      const until5 = Date.now() + 10_000;
      while (Date.now() < until5 && (await drafts()).some((d: { title: string }) => d.title === "A long one")) await new Promise((r) => setTimeout(r, 200));
      if ((await drafts()).some((d: { title: string }) => d.title === "A long one")) throw new Error("the row's ✕ left the draft");

      // A body alone, opened again from the list: its first line stays in Body, not in Subject too.
      await fb.getByLabel("Body", { exact: true }).fill("Only a body here.\nAnd a second line.");
      const until3 = Date.now() + 10_000;
      while (Date.now() < until3 && !(await drafts()).some((d: { title: string }) => d.title === "Only a body here.")) await new Promise((r) => setTimeout(r, 200));
      await fb.locator("#drafts").getByRole("button", { name: "Pin a tool to the top of Home", exact: true }).click();
      await fb.locator("#drafts").getByRole("button", { name: "Only a body here.", exact: true }).click();
      if ((await fb.getByLabel("Subject", { exact: true }).inputValue()) !== "" || (await fb.getByLabel("Body", { exact: true }).inputValue()) !== "Only a body here.\nAnd a second line.") throw new Error("a body alone opened with its first line in Subject");

      // Posting from Hewn, with the GitHub secret (Post), GitHub's side stood in for here: Post asks once, on the page
      // only (a call from the page itself runs at once, #845), and posts, and the box clears.
      await page.context().route("**/api/invoke", async (route: any) => {
        const operation = route.request().postDataJSON()?.operation;
        if (operation === "post_issue") return route.fulfill({ json: { result: { issue: { number: 4242, url: "https://github.com/hewntools/hewn/issues/4242" } } } });
        if (operation !== "list_feedback") return route.fallback();
        const res = await sendOn(route);
        const body = await res.json();
        if (body.result) body.result.post = { direct: true, login: "ada" };
        return route.fulfill({ response: res, json: body });
      });
      // Until the new frame is in, the frame from before shows again with the same drafts, and a click there is lost
      // when the new frame replaces it. Once the frame from before is gone, the new one says who posts.
      const before = page.frames().find((f: any) => /\/apps\/hewn-feedback\//.test(f.url()));
      if (!before) throw new Error("Hewn Feedback's frame isn't in the page before it's opened again");
      await page.goto(`${web}/#/`);
      await page.goto(`${web}/#/app/hewn-feedback`);
      await frameGone(before, "Hewn Feedback's frame from before");
      await fb.getByText("Posts as @ada on hewntools/hewn.", { exact: true }).waitFor();
      await fb.locator("#drafts").getByRole("button", { name: "Pin a tool to the top of Home", exact: true }).click();
      // The page asks first, on its own dialog, with the title and the whole text that goes public: Cancel posts nothing.
      let posts = 0;
      const onPost = (r: any) => void (r.url().endsWith("/api/invoke") && r.postDataJSON()?.operation === "post_issue" && posts++);
      page.on("request", onPost);
      await fb.locator("#post-direct").click();
      const ask = fb.locator("dialog[open]", { hasText: "Post issue on hewntools/hewn?" });
      await ask.getByText("“Pin a tool to the top of Home”", { exact: true }).waitFor();
      await ask.locator("#confirm-body", { hasText: "I open Habits every morning." }).waitFor();
      await ask.getByRole("button", { name: "Cancel", exact: true }).click();
      await ask.waitFor({ state: "detached" });
      if (posts) throw new Error("Cancel on the page's confirm posted");
      await fb.locator("#post-direct").click();
      await ask.getByRole("button", { name: "Post", exact: true }).click();
      await fb.getByText("Posted as #4242.", { exact: true }).waitFor();
      page.off("request", onPost);
      if (posts !== 1) throw new Error(`post_issue was called ${posts} times`);
      if ((await fb.getByLabel("Subject", { exact: true }).inputValue()) !== "" || (await fb.getByLabel("Body", { exact: true }).inputValue()) !== "") throw new Error("the box kept its text after the post");
    } finally {
      await page.context().unroute("**/api/invoke");
      await page.context().unroute("https://github.com/**");
      await page.context().clearPermissions();
    }
    await sv.admin("call", { method: "archive", args: ["hewn-feedback"] });
    await sv.admin("call", { method: "purge", args: ["hewn-feedback", "hewn-feedback"] });
    await page.goto(`${web}/#/new`);
    await page.locator(".start-options").waitFor();
  });

  await step("Ghost Deck from Official Apps: its page shows the drafts as Ghost gives them, each card opening the draft in the Ghost editor in a new tab, then the last post and the next scheduled one (#769)", async () => {
    const seeds = resolve(import.meta.dirname, "../../seeds");
    await sv.admin("install", { name: "Ghost", purpose: "Read posts on a Ghost site and write drafts", dir: resolve(seeds, "ghost"), wait: true });
    await sv.admin("install", { name: "Ghost Deck", purpose: "The Ghost drafts waiting", dir: resolve(seeds, "ghost-deck"), wait: true });
    // No Ghost site is reached from a test: the deck's own calls are answered here, as a read from Ghost leaves it.
    const SITE = "https://blog.example.com";
    const at = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
    const draft = (id: string, title: string, days: number) => ({ id, title, slug: id, status: "draft", url: `${SITE}/p/${id}/`, edit_url: `${SITE}/ghost/#/editor/post/${id}`, excerpt: `About ${title}`, tags: ["Notes"], updated_at: at(days), published_at: null });
    const drafts = [draft("000000000000000000000001", "Notes from the coast", -1), draft("000000000000000000000002", "On writing in public", -4)];
    const next = { ...draft("000000000000000000000003", "A year of running", 3), status: "scheduled", edit_url: `${SITE}/ghost/#/editor/post/000000000000000000000003`, published_at: at(3) };
    const last = { ...draft("000000000000000000000004", "Ten small tools", -6), status: "published", published_at: at(-6) };
    const deck = { today: at(0).slice(0, 10), refreshed_at: at(0), saved: false, error: null, drafts, drafts_total: 2, last_post: last, days_since_last_post: 6, next_scheduled: next, scheduled: [next], scheduled_total: 1 };
    await page.context().route("**/apps/ghost-deck/**/api/invoke", (route: any) => {
      const { operation } = JSON.parse(route.request().postData() ?? "{}");
      return ["get_deck", "refresh"].includes(String(operation).split("@")[0]) ? route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ result: deck }) }) : route.continue();
    });
    await page.context().route(`${SITE}/**`, (route: any) => route.fulfill({ status: 200, contentType: "text/html", body: "<title>Ghost</title>" }));
    try {
      await page.goto(`${web}/#/app/ghost-deck`);
      const fb = page.frameLocator(".app-frame");
      await fb.getByText("Last post 6 days ago.", { exact: true }).waitFor();
      const titles = await fb.locator(".d-title").allTextContents();
      if (JSON.stringify(titles) !== JSON.stringify(["Notes from the coast", "On writing in public"])) throw new Error(`the drafts: ${JSON.stringify(titles)}`);
      for (const d of drafts) {
        // The whole card is the link: the title is inside it, and there's no button of its own.
        const link = fb.getByRole("link", { name: `Open “${d.title}” in Ghost`, exact: true });
        if ((await link.getAttribute("href")) !== d.edit_url || (await link.getAttribute("target")) !== "_blank") throw new Error(`${d.title}'s card: ${await link.evaluate((a: HTMLAnchorElement) => a.outerHTML)}`);
        if (!(await link.locator(".d-title").innerText()).includes(d.title)) throw new Error(`${d.title}'s card doesn't hold its title`);
      }
      if (await fb.getByText("Open in", { exact: false }).count()) throw new Error("an Open in Ghost button is still on a card");
      const [tab] = await Promise.all([page.context().waitForEvent("page"), fb.locator("a.draft", { hasText: "Notes from the coast" }).click()]);
      await tab.waitForLoadState();
      if (tab.url() !== drafts[0]!.edit_url) throw new Error(`the new tab: ${tab.url()}`);
      await tab.close();
      const nextLine = (await fb.locator("#next").innerText()).trim();
      if (!nextLine.startsWith("Next: “A year of running” on ") || !nextLine.endsWith(".")) throw new Error(`the next line: ${nextLine}`);
    } finally {
      await page.context().unroute("**/apps/ghost-deck/**/api/invoke");
      await page.context().unroute(`${SITE}/**`);
      for (const id of ["ghost-deck", "ghost"]) {
        await sv.admin("call", { method: "archive", args: [id] }).catch(() => {});
        await sv.admin("call", { method: "purge", args: [id, id] }).catch(() => {});
      }
    }
    await page.goto(`${web}/#/new`);
    await page.locator(".start-options").waitFor();
  });

  await step("a tool with only an optional ask opens its sheet as the install ends: Not now opens the tool, the ask waits in the Inbox, and the sheet doesn't open again on its build's page (#656); Hewn Feedback reads GitHub again once allowed", async () => {
    // GitHub, for Hewn Feedback to ask for: a tool it works with but doesn't need.
    const install = async (id: string, name: string) => {
      await page.goto(`${web}/#/new/apps/${id}`);
      await page.locator(".info-head").getByRole("button", { name: "Install", exact: true }).click();
      await page.locator("dialog[open]", { hasText: `Install ${name}` }).getByRole("button", { name: "Install", exact: true }).click();
      await page.waitForURL(/#\/b\//);
      return page.url();
    };
    await install("github", "GitHub");
    const until = Date.now() + 120_000;
    while (Date.now() < until && !(await sv.admin("status", {})).capabilities.find((c: any) => c.id === "github")?.version) await new Promise((r) => setTimeout(r, 500));
    try {
      const build = await install("hewn-feedback", "Hewn Feedback");
      const sheet = page.locator("dialog[open]", { hasText: "Allow Hewn Feedback" });
      // Every row on it is optional: one line under the rows says so, not "Optional: " on each.
      await sheet.locator("div.small.faint", { hasText: /^Hewn Feedback runs without these\.$/ }).locator(".cap-ref").waitFor({ timeout: 120_000 });
      await sheet.getByRole("button", { name: "Not now", exact: true }).click();
      await page.waitForURL(/#\/app\/hewn-feedback$/);
      const fb = page.frameLocator(".app-frame");
      await fb.getByLabel("Subject").waitFor();
      // GitHub is there and waits for a yes: the same line, since the page can't tell that from GitHub missing.
      await fb.getByText("Your issues show here once the GitHub connection is installed and allowed.", { exact: true }).waitFor();
      await fb.getByRole("link", { name: "Open Info", exact: true }).waitFor();
      const ask = await okJson("the inbox", ownerApi("/inbox"));
      if (!ask.needs.some((n: { capabilityId?: string }) => n.capabilityId === "hewn-feedback")) throw new Error(`the ask isn't in the Inbox: ${JSON.stringify(ask.needs)}`);
      // Its build's page again: the ready card, and no sheet.
      await page.goto(build);
      await page.locator(".card", { hasText: "Hewn Feedback is ready" }).getByRole("button", { name: "Open", exact: true }).waitFor();
      if (await page.locator("dialog[open]").count()) throw new Error("the sheet opened again on the build's page");
      // Allowed since: the page reads GitHub again as it opens, and says what's left (the GitHub secret (Token)), not that the connection is missing.
      await okJson("allow", ownerApi("/capabilities/hewn-feedback/grants/approve", "POST"));
      await page.goto(`${web}/#/`);
      await page.goto(`${web}/#/app/hewn-feedback`);
      await fb.getByText("There's no GitHub secret (Token) yet.", { exact: true }).waitFor();
      // Its way there is the Refresh pattern's (#895): Go to the GitHub connection, not Open Connections.
      if ((await fb.getByRole("link", { name: "Go to GitHub connection" }).getAttribute("href")) !== "/#/c/github") throw new Error("no Go to GitHub connection");
      if (await fb.getByText(/^Your issues show here once/).count()) throw new Error("the page still says following needs GitHub once it's allowed");
    } finally {
      for (const id of ["hewn-feedback", "github"]) {
        await sv.admin("call", { method: "archive", args: [id] }).catch(() => {});
        await sv.admin("call", { method: "purge", args: [id, id] }).catch(() => {});
      }
    }
    await page.goto(`${web}/#/new`);
    await page.locator(".start-options").waitFor();
  });

  await step("an install's ready page ends with its widgets as the picker of Add to Home: each once, at every size, Medium picked; Add to Home adds the size picked, and the widget then says On Home with the ring on that size, which stays; the card says only where it went; the tool doesn't ask \"got what you asked for?\" (#676, #846)", async () => {
    await page.goto(`${web}/#/new/apps/habits`);
    await page.locator(".info-head").getByRole("button", { name: "Install", exact: true }).click();
    await page.locator("dialog[open]", { hasText: "Install Habits" }).getByRole("button", { name: "Install", exact: true }).click();
    await page.waitForURL(/#\/b\//);
    const build = page.url();
    try {
      const card = page.locator(".card", { hasText: "Habits is ready" });
      await card.getByRole("button", { name: "Open", exact: true }).waitFor({ timeout: 120_000 });
      await card.getByText("Added to Home", { exact: true }).waitFor();
      const widgets = card.getByRole("region", { name: "Widgets" });
      const add = widgets.getByRole("button", { name: "Add to Home", exact: true });
      await add.waitFor();
      // Every size, live (its empty state, no data yet), Medium picked; none of the sheet's own buttons.
      const sizes = widgets.getByRole("group", { name: "Today, size" });
      for (const s of ["Strip", "Small", "Medium", "Large"]) await sizes.getByRole("button", { name: new RegExp(`^${s},`) }).waitFor();
      if ((await sizes.getByRole("button", { name: /^Medium,/ }).getAttribute("aria-pressed")) !== "true") throw new Error("Medium isn't picked");
      for (const gone of ["Describe a new one ›", "Cancel"]) if (await widgets.getByRole("button", { name: gone }).count()) throw new Error(`the ready page has "${gone}"`);
      if (await card.locator('img[alt^="The widgets"]').count()) throw new Error("the picture of its widgets is still there");
      // On a phone the picked size is in view: the strip scrolls to it while the owner hasn't scrolled it.
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForFunction(() => {
        const strip = document.querySelector('.ready-widgets [role="group"][aria-label="Today, size"]');
        const picked = strip?.querySelector('button[aria-pressed="true"]')?.parentElement;
        if (!strip || !picked) return false;
        const [s, p] = [strip.getBoundingClientRect(), picked.getBoundingClientRect()];
        return p.left >= s.left - 1 && p.right <= s.right + 1;
      }, undefined, { timeout: 10_000 });
      await page.setViewportSize({ width: 1280, height: 860 });
      await page.screenshot({ path: shot("ready-widgets") });
      // Another size, then Add to Home: that size goes on Home, and the button is On Home with the ring on it.
      await sizes.getByRole("button", { name: /^Small,/ }).click();
      await add.click();
      await widgets.locator(".pill.ok", { hasText: "On Home" }).waitFor();
      if (await add.count()) throw new Error("Add to Home is still there");
      if ((await sizes.getByRole("button", { name: /^Small,/ }).getAttribute("aria-pressed")) !== "true") throw new Error("the ring left Small");
      // Placed: the sizes are locked, and a press on another size changes nothing.
      const medium = sizes.getByRole("button", { name: /^Medium,/ });
      if ((await medium.getAttribute("aria-disabled")) !== "true") throw new Error("the sizes aren't locked after Add to Home");
      await medium.click({ force: true });
      if ((await sizes.getByRole("button", { name: /^Small,/ }).getAttribute("aria-pressed")) !== "true") throw new Error("a press after Add to Home moved the ring");
      const layout = (await (await askHewn("get", "/api/home")).json()).layout as any[];
      if (!layout.some((e) => e.type === "widget" && e.id === "habits" && e.widget === "today" && e.size === "small")) throw new Error(`Home: ${JSON.stringify(layout)}`);
      // With data of its own, opened again: still On Home, the ring on the size placed.
      await sv.admin("invoke", { capabilityId: "habits", operation: "add_habit", input: { name: "Walk" } });
      await page.goto(`${web}/#/`);
      await page.goto(build);
      await widgets.locator(".pill.ok", { hasText: "On Home" }).waitFor();
      if ((await sizes.getByRole("button", { name: /^Small,/ }).getAttribute("aria-pressed")) !== "true") throw new Error("the ring isn't on Small after a reload");
      await card.getByRole("button", { name: "Open", exact: true }).click();
      await page.waitForURL(/#\/app\/habits/);
      await page.waitForTimeout(2_000);
      if (await page.locator(".feedback-strip").count()) throw new Error("an installed tool asks \"got what you asked for?\"");
    } finally {
      await sv.admin("call", { method: "archive", args: ["habits"] }).catch(() => {});
      await sv.admin("call", { method: "purge", args: ["habits", "habits"] }).catch(() => {});
    }
    await page.goto(`${web}/#/new`);
    await page.locator(".start-options").waitFor();
  });

  await step("a connection from Official Tools ends on its build page as a tool does: its sheet opens, with its key; Not now leaves a card that says in one line what it still needs, and Set up… opens the sheet again (#658)", async () => {
    await page.goto(`${web}/#/new/apps/github`);
    await page.locator(".info-head").getByRole("button", { name: "Install", exact: true }).click();
    await page.locator("dialog[open]", { hasText: "Install GitHub" }).getByRole("button", { name: "Install", exact: true }).click();
    await page.waitForURL(/#\/b\//);
    try {
      const sheet = page.locator("dialog[open]", { hasText: "Allow GitHub" });
      await sheet.getByPlaceholder("Paste value").waitFor({ timeout: 120_000 });
      await page.screenshot({ path: shot("connection-done-sheet") });
      await sheet.getByRole("button", { name: "Not now", exact: true }).click();
      const card = page.locator(".card", { hasText: "GitHub needs you" });
      await card.locator(".notice.warn").getByText("Allow api.github.com and github.com and add the GitHub secret (Token).", { exact: true }).waitFor();
      if (await page.getByText("Set it up to finish.").count()) throw new Error("the connection's own done card is still there");
      await page.screenshot({ path: shot("connection-done-card") });
      await card.getByRole("button", { name: "Set up…", exact: true }).click();
      await sheet.getByRole("button", { name: "Not now", exact: true }).click();
      await card.waitFor();
    } finally {
      await sv.admin("call", { method: "archive", args: ["github"] }).catch(() => {});
      await sv.admin("call", { method: "purge", args: ["github", "github"] }).catch(() => {});
    }
    await page.goto(`${web}/#/new`);
    await page.locator(".start-options").waitFor();
  });

  await step("Telegram's Allow sheet shows its secret's steps: each link on its words with its host after them, a bot username to copy, \"Paste the token here.\", the box named for the app, and what's left after Save (#732)", async () => {
    await page.goto(`${web}/#/new/apps/telegram`);
    await page.locator(".info-head").getByRole("button", { name: "Install", exact: true }).click();
    await page.locator("dialog[open]", { hasText: "Install Telegram" }).getByRole("button", { name: "Install", exact: true }).click();
    await page.waitForURL(/#\/b\//);
    try {
      const sheet = page.locator("dialog[open]", { hasText: "Allow Telegram" });
      await sheet.getByPlaceholder("Paste value").waitFor({ timeout: 120_000 });
      const steps = sheet.locator("ol.key-numbered > li");
      // The link is on its words, and its host follows it in the same step: the owner sees where it goes.
      const botFather = steps.filter({ has: page.getByRole("link", { name: "BotFather ↗" }) });
      if (!(await botFather.innerText()).includes("BotFather ↗ t.me")) throw new Error(`BotFather's step: "${await botFather.innerText()}"`);
      if ((await sheet.getByRole("link", { name: "BotFather ↗" }).getAttribute("href")) !== "https://t.me/BotFather") throw new Error("BotFather's link");
      const name = (await sheet.locator(".command-block > span").first().innerText()).trim();
      if (!/^hewn_[a-z]+_[a-z0-9]{5}_bot$/.test(name)) throw new Error(`the bot username offered: "${name}"`);
      const last = steps.last();
      await last.getByText("Paste the token here.", { exact: true }).waitFor();
      await last.getByRole("textbox", { name: "Telegram secret" }).waitFor();
      await last.getByText("Once it's saved, open the page of the connection to pair your chat.", { exact: true }).waitFor();
      if (/[[\]]/.test(await sheet.innerText())) throw new Error("a step's [ ] reached the sheet");
      await sheet.getByRole("button", { name: "Not now", exact: true }).click();
    } finally {
      await sv.admin("call", { method: "archive", args: ["telegram"] }).catch(() => {});
      await sv.admin("call", { method: "purge", args: ["telegram", "telegram"] }).catch(() => {});
    }
    await page.goto(`${web}/#/new`);
    await page.locator(".start-options").waitFor();
  });

  await step("a version has one look everywhere, an outline chip with the live one green; an Official App shows Official Apps' number on its page, its install, Info and its top bar, and says it in words in Versions, newest first; a change of the owner's makes a fork with its own number (v1) and a Forked tag (#731); no dot stands between a word and the chip (#672)", async () => {
    const official = `v${(await (await askHewn("get", "/api/hub/habits")).json()).version}`;
    await page.goto(`${web}/#/new/apps/habits`);
    const head = page.locator(".info-head");
    await head.locator(".pill.ver", { hasText: official }).waitFor();
    // The shelf page's versions, newest first.
    const listed = (await page.locator(".info-section", { hasText: "Versions" }).locator(".pill.ver").allTextContents()).map((v: string) => Number(v.slice(1)));
    if (listed.join() !== [...listed].sort((a, b) => b - a).join()) throw new Error(`the shelf's versions aren't newest first: ${listed}`);
    await head.getByRole("button", { name: "Install", exact: true }).click();
    const sheet = page.locator("dialog[open]", { hasText: "Install Habits" });
    await sheet.locator(".sheet-head", { hasText: `Official App ${official}` }).waitFor();
    // Its Source code: "Source code" and the chip, the tool's name under it, and the files counted after the chip.
    await sheet.getByRole("button", { name: /Source code/ }).click();
    const code = page.locator("dialog[open]", { hasText: `Source code ${official}` });
    await code.locator("button.mono").first().waitFor();
    const said = `${await code.locator(".sheet-head").innerText()}\n${await code.locator(".eyebrow").first().innerText()}`;
    if (said.includes("·")) throw new Error(`a dot in the Source code sheet: ${said}`);
    if (!/^\d+ files$/i.test((await code.locator(".eyebrow").first().innerText()).trim())) throw new Error(`the files line: ${await code.locator(".eyebrow").first().innerText()}`);
    await code.getByRole("button", { name: "Done", exact: true }).click();
    await code.waitFor({ state: "detached" });
    await sheet.getByRole("button", { name: "Install", exact: true }).click();
    await page.waitForURL(/#\/b\//);
    try {
      await page.locator(".card", { hasText: "Habits is ready" }).getByRole("button", { name: "Open", exact: true }).waitFor({ timeout: 120_000 });
      // Info: Official, and Official Apps' number for it; where it came from isn't said a second time.
      await page.goto(`${web}/#/c/habits`);
      const pills = page.locator(".info-page .row.tight.wrap", { has: page.locator(".pill.accent", { hasText: "Official" }) });
      await pills.locator(".pill.ver", { hasText: official }).waitFor();
      if (await page.locator(".info-page .pill", { hasText: /from Official/ }).count()) throw new Error("Info says where it came from again");
      // Versions: Official Apps' number, live, and said in words (the owner's ruling: their numbers everywhere).
      await page.goto(`${web}/#/c/habits/versions`);
      const row = page.locator("main li").first();
      await row.locator(".pill.ver.live", { hasText: official }).waitFor();
      await row.getByText("Installed from Official Apps", { exact: true }).waitFor();
      // The app's own top bar: the outline chip, with Official Apps' number as on Info.
      await page.goto(`${web}/#/app/habits`);
      await page.locator(".topbar .pill.ver", { hasText: new RegExp(`^${official}$`) }).waitFor();
      // Changed by the owner (its widget taken off, a quick change): a fork, with its own number, v1, and "Forked" after
      // it (the owner's ruling on #784, #731), in the top bar; Info says where it was forked from.
      const quick = await (await askHewn("delete", "/api/capabilities/habits/widgets/today", { "x-hewn-ui": "1" })).json();
      for (let i = 0; i < 120 && (await sv.admin("call", { method: "getBuild", args: [quick.buildId] })).result?.status !== "promoted"; i++) await page.waitForTimeout(500);
      await page.goto(`${web}/#/`);
      await page.goto(`${web}/#/app/habits`);
      await page.locator(".topbar .pill.ver", { hasText: /^v1$/ }).waitFor();
      await page.locator(".topbar .app-title .pill:not(.ver)", { hasText: /^Forked$/ }).waitFor();
      await page.goto(`${web}/#/c/habits/versions`);
      // The fork's v1, live, over the version from Official Apps with their number.
      const fork = page.locator("main li").first();
      await fork.locator(".pill.ver.live", { hasText: /v1$/ }).waitFor();
      if ((await fork.innerText()).includes("·")) throw new Error(`a fork's row has a dot: ${await fork.innerText()}`);
      const install = page.locator("main li").nth(1);
      await install.locator(".pill.ver", { hasText: new RegExp(`^${official}$`) }).waitFor();
      await install.getByText("Installed from Official Apps", { exact: true }).waitFor();
      // No Forked on Versions: it names the app, so it's the top bar's alone (the steward, #784).
      if (await page.locator("main li .pill", { hasText: /^Forked$/ }).count()) throw new Error("Versions marks a version Forked");
      // Info: the fork's v1, then "Forked from Official App" and their number, in place of the Official pill; no Forked tag.
      await page.goto(`${web}/#/c/habits`);
      const infoHead = page.locator(".info-page .row.tight.wrap", { has: page.getByText("Forked from Official App") });
      await infoHead.locator(".pill.ver", { hasText: /^v1$/ }).first().waitFor();
      await infoHead.locator(".row.tight", { hasText: "Forked from Official App" }).locator(".pill.ver", { hasText: new RegExp(`^${official}$`) }).waitFor();
      if (await page.locator(".info-page .pill", { hasText: /^Forked$/ }).count()) throw new Error("Info has a Forked tag");
      if (await page.locator(".info-page .pill.accent", { hasText: /^Official$/ }).count()) throw new Error("a fork is still marked Official");
      // Nor an origin pill: the line says it.
      if (await page.locator(".info-page .pill", { hasText: /from Official/ }).count()) throw new Error("a fork's Info has an origin pill");
    } finally {
      await sv.admin("call", { method: "archive", args: ["habits"] }).catch(() => {});
      await sv.admin("call", { method: "purge", args: ["habits", "habits"] }).catch(() => {});
    }
    await page.goto(`${web}/#/new`);
    await page.locator(".start-options").waitFor();
  });

  await step("Habits: ⋯ › Rename makes the name a box that saves when it's left, Escape leaves it as it was; ⋯ › Delete… asks with its check-ins counted and deletes it with them; a done tick on its Home widget unchecks in place (#668)", async () => {
    const installed = await sv.admin("install", { name: "Habits", purpose: "Check off a few daily habits", dir: resolve(import.meta.dirname, "../../seeds/habits"), wait: true });
    if (installed.status !== "promoted") throw new Error(installed.log?.join("\n"));
    try {
      await okJson("approve", ownerApi("/capabilities/habits/grants/approve", "POST"));
      const run = (operation: string, input: unknown) => okJson(operation, ownerApi("/capabilities/habits/invoke", "POST", { operation, input }));
      const walk = (await run("add_habit", { name: "Walk" })).result.habitId;
      const read = (await run("add_habit", { name: "Read" })).result.habitId;
      const pad = (n: number) => String(n).padStart(2, "0");
      const ago = (n: number) => { const d = new Date(); d.setDate(d.getDate() - n); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
      for (const n of [0, 1, 2]) await run("check_in", { habitId: read, date: ago(n) });
      await run("check_in", { habitId: walk, date: ago(0) });
      await page.goto(`${web}/#/app/habits`);
      const app = page.frameLocator(".app-frame");
      const tile = (name: string) => app.locator("button.habit", { hasText: name });
      await tile("Walk").waitFor();

      // Rename: a box in the tile's place; Escape puts it back as it was, nothing saved.
      await app.getByRole("button", { name: "More for Walk" }).click();
      await app.getByRole("menuitem", { name: "Rename" }).click();
      const box = app.locator("#rename-input");
      const renames: string[] = [];
      page.on("request", (r: any) => r.method() === "POST" && /\/apps\/habits\/[^/]+\/api\/invoke$/.test(r.url()) && /"rename_habit"/.test(r.postData() ?? "") && renames.push(r.postData()));
      await box.fill("Walk the dog");
      await box.press("Escape");
      await tile("Walk").waitFor();
      await page.waitForTimeout(600);
      const named = async () => (await run("get_day", {})).result.habits.map((h: { name: string }) => h.name).join();
      if ((await named()) !== "Walk,Read" || renames.length) throw new Error(`Escape saved: ${await named()} (${renames.length} saves)`);
      // Leaving the box saves it (no Save button), and the tile has the new name.
      await app.getByRole("button", { name: "More for Walk" }).click();
      await app.getByRole("menuitem", { name: "Rename" }).click();
      await box.fill("Walk the dog");
      await box.press("Tab");
      await tile("Walk the dog").waitFor();
      if ((await named()) !== "Walk the dog,Read") throw new Error(`not renamed: ${await named()}`);
      // Left by Tab, focus stays where it went: not pulled back to the tile, and not dropped.
      const focused = () => app.locator(":focus").evaluate((el: Element) => el.outerHTML.slice(0, 120)).catch(() => "nothing");
      const onTile = () => tile("Walk the dog").evaluate((el: Element) => el === document.activeElement);
      // Focus lands with the redraw that follows the save: asked until it's somewhere, for up to 5 seconds.
      for (let i = 0; i < 50 && (await focused()) === "nothing"; i++) await page.waitForTimeout(100);
      if ((await onTile()) || (await focused()) === "nothing") throw new Error(`after Tab, focus is on ${await focused()}`);
      // A save that fails says so at the box, once, with Try again; Try again saves it.
      renames.length = 0;
      await app.getByRole("button", { name: "More for Walk the dog" }).click();
      await app.getByRole("menuitem", { name: "Rename" }).click();
      await box.fill("Walk");
      await page.route("**/apps/habits/*/api/invoke", (r: any) => (/"rename_habit"/.test(r.request().postData() ?? "") ? r.abort() : r.fallback()));
      await box.press("Enter");
      await app.locator(".field.rename.failed .field-error").getByText("Couldn't save.", { exact: true }).waitFor();
      await page.waitForTimeout(800);
      if (renames.length !== 1) throw new Error(`a failed save was sent ${renames.length} times`);
      await page.unroute("**/apps/habits/*/api/invoke");
      await app.getByRole("button", { name: "Try again" }).click();
      await tile("Walk").waitFor();
      if ((await named()) !== "Walk,Read") throw new Error(`Try again didn't save: ${await named()}`);
      // Enter saves too.
      await app.getByRole("button", { name: "More for Walk" }).click();
      await app.getByRole("menuitem", { name: "Rename" }).click();
      await box.fill("Walk the dog");
      await box.press("Enter");
      await tile("Walk the dog").waitFor();
      if ((await named()) !== "Walk the dog,Read") throw new Error(`not renamed: ${await named()}`);
      // Enter puts focus back on the tile.
      for (let i = 0; i < 50 && !(await onTile()); i++) await page.waitForTimeout(100);
      if (!(await onTile())) throw new Error(`after Enter, focus is on ${await focused()}`);

      // Delete…: asks, saying its check-ins go with it; Cancel keeps it, Delete deletes both.
      await app.getByRole("button", { name: "More for Read" }).click();
      await app.getByRole("menuitem", { name: /^Delete/ }).click();
      const ask = app.locator("dialog#confirm[open]");
      await ask.getByText("Delete “Read”?", { exact: true }).waitFor();
      // The sheet is named by its question, for a screen reader too.
      await app.getByRole("alertdialog", { name: "Delete “Read”?" }).waitFor();
      await ask.getByText("All 3 check-ins for it are deleted too.", { exact: true }).waitFor();
      await ask.getByRole("button", { name: "Cancel" }).click();
      await ask.waitFor({ state: "detached" });
      await app.getByRole("button", { name: "More for Read" }).click();
      await app.getByRole("menuitem", { name: /^Delete/ }).click();
      await ask.getByRole("button", { name: "Delete", exact: true }).click();
      await tile("Read").waitFor({ state: "detached" });
      if ((await named()) !== "Walk the dog") throw new Error(`not deleted: ${await named()}`);
      // Deleted by an agent while the sheet asks: the owner's Delete says it's gone already, in words.
      const stretch = (await run("add_habit", { name: "Stretch" })).result.habitId;
      await page.reload();
      await tile("Stretch").waitFor();
      await app.getByRole("button", { name: "More for Stretch" }).click();
      await app.getByRole("menuitem", { name: /^Delete/ }).click();
      await ask.getByText("Delete “Stretch”?", { exact: true }).waitFor();
      await run("delete_habit", { habitId: stretch });
      await ask.getByRole("button", { name: "Delete", exact: true }).click();
      await app.getByText("“Stretch” was deleted already.", { exact: true }).waitFor();
      await tile("Stretch").waitFor({ state: "detached" });
      // Deleted by an agent while its name is being changed: leaving the box says it's gone, in words, and the tile goes.
      const nap = (await run("add_habit", { name: "Nap" })).result.habitId;
      await page.reload();
      await tile("Nap").waitFor();
      await app.getByRole("button", { name: "More for Nap" }).click();
      await app.getByRole("menuitem", { name: "Rename" }).click();
      await box.fill("Short nap");
      await run("delete_habit", { habitId: nap });
      await box.press("Enter");
      await app.getByText("Couldn't rename “Nap”: it was deleted.", { exact: true }).waitFor();
      await tile("Nap").waitFor({ state: "detached" });

      // The widget on Home: a done tick unchecks it there, without opening the app.
      await okJson("add widget", ownerApi("/home/widgets", "POST", { id: "habits", widget: "today", size: "medium" }));
      await page.goto(`${web}/#/`);
      const frame = async () => {
        for (let i = 0; i < 60; i++) {
          const f = page.frames().find((x: any) => x.url().includes("widget-frame"));
          if (f && (await f.locator('[aria-label="Uncheck Walk the dog"]').count())) return f;
          await page.waitForTimeout(250);
        }
        throw new Error("the widget has no Uncheck tap");
      };
      const frame0 = async () => page.frames().find((x: any) => x.url().includes("widget-frame"))!;
      await (await frame()).locator('[aria-label="Uncheck Walk the dog"]').click();
      for (let i = 0; i < 40 && (await run("get_day", {})).result.habits[0].done; i++) await page.waitForTimeout(250);
      if ((await run("get_day", {})).result.habits[0].done) throw new Error("the widget's tap didn't uncheck it");
      if (!/#\/$/.test(page.url())) throw new Error(`the tap opened ${page.url()}`);
      // The widget redraws with it open again.
      for (let i = 0; i < 40 && !(await (await frame0()).locator('[aria-label="Check in Walk the dog"]').count()); i++) await page.waitForTimeout(250);
      if (!(await (await frame0()).locator('[aria-label="Check in Walk the dog"]').count())) throw new Error("the widget didn't redraw with the tick open");
    } finally {
      await sv.admin("call", { method: "archive", args: ["habits"] }).catch(() => {});
      await sv.admin("call", { method: "purge", args: ["habits", "habits"] }).catch(() => {});
    }
  });

  await step("a tool's page in Official Tools and its install sheet keep what's kept and sent behind one fold, closed until it's opened, by keyboard too", async () => {
    const keeps = "What you write until it's posted and your issues on hewntools/hewn are kept in the app.";
    await page.goto(`${web}/#/new/apps/hewn-feedback`);
    const what = page.locator(".hub-what");
    const fold = what.locator("details", { has: page.getByText("Data", { exact: true }) });
    await fold.waitFor();
    if (await fold.evaluate((d: HTMLDetailsElement) => d.open)) throw new Error("the page's fold starts open");
    if (await what.getByText(keeps, { exact: true }).isVisible()) throw new Error("the page shows what's kept before the fold is opened");
    await fold.locator("summary").focus();
    await page.keyboard.press("Enter");
    await what.getByText(keeps, { exact: true }).waitFor();
    await page.locator(".info-head").getByRole("button", { name: "Install", exact: true }).click();
    const sheet = page.locator("dialog[open]", { hasText: "Install Hewn Feedback" });
    const sheetFold = sheet.locator("details", { has: page.getByText("Data", { exact: true }) });
    await sheetFold.waitFor();
    if (await sheetFold.evaluate((d: HTMLDetailsElement) => d.open)) throw new Error("the sheet's fold starts open");
    await sheetFold.locator("summary").focus();
    await page.keyboard.press("Space");
    await sheet.getByText(keeps, { exact: true }).waitFor();
    // The count of GitHub's calls, and each one a line in the fold under it with its kind, from Official Apps' GitHub.
    const gh = sheet.locator("li", { hasText: "Works with" });
    await gh.getByText("Optional: 5 operations", { exact: true }).waitFor();
    // The row's tag says what the calls do, as the fold under it does: the most any of them does (two write).
    if ((await gh.locator(":scope > .pill").textContent())?.trim() !== "Write") throw new Error(`the GitHub row's tag says ${await gh.locator(":scope > .pill").textContent()}`);
    const ops = gh.locator("details", { has: page.getByText("Operations", { exact: true }) });
    await ops.locator("summary").click();
    // Each one by the first sentence of its description, as Info shows it, whole.
    await ops.locator("li", { hasText: "List the issues in a repository, newest first." }).getByText("Read", { exact: true }).waitFor();
    await ops.locator("li", { hasText: "Post an issue on hewntools/hewn as the GitHub account signed in for posting." }).getByText("Write", { exact: true }).waitFor();
    // The words start at the same place on every line, whatever the tag.
    const xs = await ops.locator("li .grow").evaluateAll((els: Element[]) => els.map((e) => Math.round(e.getBoundingClientRect().left)));
    if (new Set(xs).size !== 1) throw new Error(`the fold's lines start at ${xs.join(", ")}`);
    if ((await ops.locator("li").count()) !== 5) throw new Error(`the fold lists ${await ops.locator("li").count()} operations`);
    await page.keyboard.press("Escape");
    await page.goto(`${web}/#/new`);
    await page.locator(".start-options").waitFor();
  });

  await step("schedules: Info › Schedules › + Add schedule, add one daily, see the next run, pause it", async () => {
    await page.goto(`${web}/#/c/reading-list`);
    await page.locator(".info-section", { hasText: "Schedules" }).getByRole("button", { name: "+ Add schedule" }).click();
    const sheet = page.locator("dialog[open]", { hasText: "New schedule" });
    // A read operation (list…/get…) needs no input; others may require some.
    const ops = await sheet.getByLabel("Operation", { exact: true }).locator("option").evaluateAll((els: HTMLOptionElement[]) => els.map((e) => e.value));
    const op = ops.find((o: string) => /^(list|get)/.test(o)) ?? ops[0];
    await sheet.getByLabel("Operation", { exact: true }).selectOption(op!);
    await sheet.getByLabel("At", { exact: true }).fill("07:30");
    await sheet.getByRole("button", { name: "Add schedule" }).click();
    // Info shows it in its Schedules section, a switch per schedule.
    const row = page.locator(".info-section", { hasText: "Schedules" }).locator("li", { hasText: op!.replace(/_/g, " ") });
    await row.getByText(/Daily at (07:30|7:30\sAM), next /).waitFor();
    await row.getByRole("checkbox", { name: "On" }).uncheck();
    await row.getByText(/paused/).waitFor();
    await page.screenshot({ path: shot("schedules") });
  });

  await step("Info: an operation shows its description's first sentence, the rest behind a fold that opens (#652); Run on an operation opens the Run view on that operation", async () => {
    await page.goto(`${web}/#/c/reading-list`);
    // The fake builder's Reading List is the Running Log seed, renamed: record_run's description is known.
    if (!real) {
      const record = page.locator(".info-section", { hasText: "Operations" }).locator("li", { has: page.locator(".mono", { hasText: /^record_run$/ }) });
      await record.locator(".op-first").getByText("Record one run.", { exact: true }).waitFor();
      const fold = record.locator("details.op-more");
      if (await fold.evaluate((d: HTMLDetailsElement) => d.open)) throw new Error("the rest of record_run's description is open before it's asked for");
      if (await record.getByText("date defaults to today.", { exact: true }).isVisible()) throw new Error("the rest of record_run's description shows before the fold opens");
      await fold.getByText("Full description", { exact: true }).click();
      await record.getByText("date defaults to today.", { exact: true }).waitFor();
    }
    const second = page.locator(".info-section", { hasText: "Operations" }).locator("li").nth(1);
    const op = (await second.locator(".mono").textContent())!.trim();
    await second.getByRole("button", { name: "Run" }).click();
    await page.waitForURL(new RegExp(`#/run/reading-list\\?op=${op}$`));
    await page.locator("nav.side-list button[aria-pressed='true']", { hasText: op }).waitFor();
  });

  await step("a slow page the owner has already left doesn't draw over the next one", async () => {
    const slow = "**/api/capabilities/reading-list";
    await page.route(slow, async (r: any) => (await new Promise((ok) => setTimeout(ok, 1500)), r.continue()));
    await page.goto(`${web}/#/`);
    await page.locator(".tile-label", { hasText: "Reading List" }).waitFor();
    await page.evaluate(() => (location.hash = "#/c/reading-list"));
    await page.waitForTimeout(150);
    await page.evaluate(() => (location.hash = "#/activity"));
    await page.getByRole("heading", { name: "Activity" }).waitFor();
    await page.waitForTimeout(2500);
    if (await page.locator(".info-page").count()) throw new Error("Info drew over Activity");
    await page.unroute(slow);
  });

  await step("Info: add a rule for the tool, then Remove it", async () => {
    await page.goto(`${web}/#/c/reading-list`);
    const section = page.locator(".info-section", { hasText: "Instructions" });
    await section.getByLabel("New rule").fill("Titles in sentence case");
    await section.getByRole("button", { name: "Add", exact: true }).click();
    const rule = section.locator("li", { hasText: "Titles in sentence case" });
    await rule.waitFor();
    await rule.getByRole("button", { name: "Remove" }).click();
    await rule.waitFor({ state: "detached" });
  });

  await step("Info: Deny a host a tool asks for, it says not allowed, then Allow it", async () => {
    // A counter that asks to reach a host, installed by the owner.
    const dir = mkdtempSync(join(tmpdir(), "hewn-e2e-host-"));
    cpSync(join(FIX, "ui-counter"), dir, { recursive: true });
    editJson(join(dir, "app.json"), (m) => Object.assign(m, { id: "host-counter", name: "Host Counter", requires: { hosts: ["api.example.com"] } }));
    const installed = await sv.admin("install", { name: "Host Counter", purpose: "Counts, and may reach a host", dir, wait: true });
    rmSync(dir, { recursive: true, force: true });
    if (installed.status !== "promoted") throw new Error(installed.log?.join("\n"));
    await page.goto(`${web}/#/c/host-counter`);
    await page.locator(".info-notice", { hasText: "Wants to reach api.example.com" }).getByRole("button", { name: "Deny" }).click();
    const saidNo = page.locator(".info-notice", { hasText: "Reaching api.example.com isn't allowed, so this app can't run." });
    await saidNo.waitFor();
    await page.locator(".pill.with-dot", { hasText: "not allowed" }).waitFor();
    // Under Allowed to, the row's line says "Not allowed" in plain words, by Allow, with no pill and no dot (#889).
    const said = page.locator("li", { hasText: "Reach api.example.com" });
    await said.locator(".sub", { hasText: /^Not allowed$/ }).waitFor();
    if (await said.locator(".pill", { hasText: "not allowed" }).count()) throw new Error("a pill on the row after a no");
    await page.screenshot({ path: shot("said-no") });
    await saidNo.getByRole("button", { name: "Allow", exact: true }).click();
    await saidNo.waitFor({ state: "detached" });
    const ready = page.locator(".pill.ok", { hasText: /^ready$/ });
    await ready.waitFor();
    // Revoke, then the toast's Undo: the page shows it allowed again. Undo draws the page it's on, though Revoke has
    // drawn it once already (hewn #335's review).
    await page.locator("li", { hasText: "api.example.com" }).getByRole("button", { name: "Revoke" }).click();
    await ready.waitFor({ state: "detached" });
    await page.locator(".toast").getByRole("button", { name: "Undo" }).click();
    await ready.waitFor();
  });

  await step("A widget whose app waits for your approval says so on Home, with Set it up to Info, and in Info's preview; once allowed, it draws (#653)", async () => {
    // Habits, asking to reach a host: installed, it waits until the owner allows that.
    const dir = mkdtempSync(join(tmpdir(), "hewn-e2e-waits-"));
    cpSync(resolve(import.meta.dirname, "../../seeds/habits"), dir, { recursive: true });
    editJson(join(dir, "app.json"), (m) => Object.assign(m, { id: "waiting-streaks", name: "Waiting Streaks", requires: { ...(m.requires ?? {}), hosts: ["api.example.com"] } }));
    const installed = await sv.admin("install", { name: "Waiting Streaks", purpose: "Streaks that wait for a host", dir, wait: true });
    rmSync(dir, { recursive: true, force: true });
    if (installed.status !== "promoted") throw new Error(installed.log?.join("\n"));
    try {
      await okJson("add widget", ownerApi("/home/widgets", "POST", { id: "waiting-streaks", widget: "today", size: "medium" }));
      await page.goto(`${web}/#/`);
      const tile = page.locator(".tile-widget", { hasText: "Waits for your approval." });
      await tile.waitFor();
      await page.screenshot({ path: shot("widget-waits") });
      await tile.getByRole("button", { name: "Set it up", exact: true }).click();
      await page.waitForURL(/#\/c\/waiting-streaks$/);
      // Info's preview of the widget says the same, not that it couldn't be shown.
      await page.locator(".widget-preview, .size-pick").getByText("Waits for your approval.", { exact: true }).first().waitFor();
      if (await page.getByText("The widget couldn't be shown.").count()) throw new Error("Info's preview says it couldn't be shown");
      // Allowed: Home draws it.
      await page.locator(".info-notice", { hasText: "Wants to reach api.example.com" }).getByRole("button", { name: "Allow", exact: true }).click();
      await page.locator(".pill.ok", { hasText: /^ready$/ }).waitFor();
      await page.goto(`${web}/#/`);
      // Its own drawing shows (the frame is unseen until drawn), with no "can't be drawn" on the way.
      await page.locator('.jw-own:not(.loading) > iframe[title="Today, Waiting Streaks widget"]').waitFor();
      if (await page.locator(".tile-widget", { hasText: "Waits for your approval." }).count()) throw new Error("the widget still waits once allowed");
      if (await page.getByText("This widget can't be drawn.").count()) throw new Error("the widget says it can't be drawn once allowed");
    } finally {
      // Gone again, so later steps' Home and lists are as they were.
      await ownerApi("/capabilities/waiting-streaks", "DELETE", { confirm: "waiting-streaks" }).catch(() => {});
    }
  });

  await step("A widget whose app needs a connection you deleted names it, Info holds back the ask to it, and Restore brings it back (#653)", async () => {
    // A copy of the Telegram connection, and Habits needing it: installed, then the connection deleted.
    const root = mkdtempSync(join(tmpdir(), "hewn-e2e-gone-dep-"));
    cpSync(resolve(import.meta.dirname, "../../seeds/telegram"), join(root, "tg"), { recursive: true });
    editJson(join(root, "tg", "app.json"), (m) => Object.assign(m, { id: "e2e-telegram", name: "Spare Telegram" }));
    cpSync(resolve(import.meta.dirname, "../../seeds/habits"), join(root, "streaks"), { recursive: true });
    editJson(join(root, "streaks", "app.json"), (m) => Object.assign(m, { id: "telegram-streaks", name: "Telegram Streaks", requires: { ...(m.requires ?? {}), apps: [{ id: "e2e-telegram", operations: ["send_message@1"] }] } }));
    try {
      for (const [dir, id, name] of [["tg", "e2e-telegram", "Spare Telegram"], ["streaks", "telegram-streaks", "Telegram Streaks"]]) {
        const r = await sv.admin("install", { name, id, purpose: "Needs a connection", dir: join(root, dir), wait: true });
        if (r.status !== "promoted") throw new Error(r.log?.join("\n"));
      }
      await sv.admin("call", { method: "archive", args: ["e2e-telegram"] });
      await okJson("add widget", ownerApi("/home/widgets", "POST", { id: "telegram-streaks", widget: "today", size: "small" }));
      await page.goto(`${web}/#/c/telegram-streaks`);
      // Info: the connection by its name and its own glyph (#822: it was its letters), what happened to it with Restore,
      // and no ask to allow for an app that isn't there.
      const needs = page.locator(".info-notice", { hasText: /^The Spare Telegram connection was deleted\./ });
      await needs.getByRole("button", { name: "Restore", exact: true }).waitFor();
      await needs.waitFor();
      await needs.locator(".cap-ref .app-icon svg.glyph").waitFor();
      await page.locator(".info-head", { hasText: "Uses" }).getByText("Spare Telegram connection", { exact: true }).waitFor();
      // The ask says what the operation does there, as it will once the connection is back (#822: it said Use).
      const held = page.locator("li", { hasText: "The connection was deleted." });
      await held.waitFor();
      await held.getByRole("button", { name: "Restore", exact: true }).waitFor();
      await held.getByText(/^Write to Spare Telegram connection$/).waitFor();
      if (await page.locator(".info-notice", { hasText: /Wants to|needs \d+ thing/ }).count()) throw new Error("Info asks to allow an app that isn't installed");
      // Settings › Data: the deleted connection with its glyph (#828), and Delete forever asks for its id typed, as Start
      // over does (#828: it asked for the name).
      await page.goto(`${web}/#/settings/data`);
      const deletedRow = page.locator(".setting", { hasText: "Spare Telegram" });
      await deletedRow.locator(".app-icon svg.glyph").waitFor();
      await deletedRow.getByRole("button", { name: "Delete forever…" }).click();
      const forever = page.locator("dialog", { hasText: "forever?" });
      await forever.getByText("Type e2e-telegram to confirm", { exact: true }).waitFor();
      const typed = forever.getByRole("textbox", { name: "Type e2e-telegram to confirm" });
      await typed.fill("Spare Telegram");
      if (!(await forever.getByRole("button", { name: "Delete forever" }).isDisabled())) throw new Error("Delete forever is on with the name typed");
      await typed.fill("e2e-telegram");
      if (await forever.getByRole("button", { name: "Delete forever" }).isDisabled()) throw new Error("Delete forever is off with the id typed");
      await forever.getByRole("button", { name: "Cancel" }).click();
      await forever.waitFor({ state: "detached" });
      // Home: what it needs, and Restore brings the connection back, so the ask to it waits for your approval.
      await page.goto(`${web}/#/`);
      const tile = page.locator(".tile-widget", { hasText: /Needs the .*Spare Telegram connection\./ });
      await tile.waitFor();
      await tile.getByRole("button", { name: "Restore", exact: true }).click();
      await page.locator(".toast", { hasText: "Restored" }).waitFor();
      await page.locator(".tile-widget", { hasText: "Waits for your approval." }).waitFor();
      if (!(await okJson("apps", ownerApi("/capabilities"))).some((c: { id: string }) => c.id === "e2e-telegram")) throw new Error("Restore left the connection deleted");
    } finally {
      for (const id of ["telegram-streaks", "e2e-telegram"]) await ownerApi(`/capabilities/${id}`, "DELETE", { confirm: id }).catch(() => {});
      rmSync(root, { recursive: true, force: true });
    }
  });

  await step("Info's Allowed to on a phone (390 px): a long host wraps after a dot inside its column, clear of the row's buttons; a short one that fits its line isn't split", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hewn-e2e-long-host-"));
    cpSync(join(FIX, "ui-counter"), dir, { recursive: true });
    editJson(join(dir, "app.json"), (m) => Object.assign(m, { id: "long-host-counter", name: "Long Host Counter", requires: { hosts: ["services.swpc.noaa.gov", "api.met.no"] } }));
    const installed = await sv.admin("install", { name: "Long Host Counter", purpose: "Counts, and may reach two hosts", dir, wait: true });
    rmSync(dir, { recursive: true, force: true });
    if (installed.status !== "promoted") throw new Error(installed.log?.join("\n"));
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, reducedMotion: "reduce" });
    try {
      await ctx.addCookies(await page.context().cookies());
      const p = await ctx.newPage();
      await p.goto(`${web}/#/c/long-host-counter`);
      for (const host of ["services.swpc.noaa.gov", "api.met.no"]) {
        // Not allowed yet: its row under Allowed to has Deny and Allow beside the words.
        const row = p.locator(".info-section .list > li", { hasText: `Reach ${host}` });
        await row.getByRole("button").first().waitFor();
        // Where the words are drawn (the text itself, not its box, which a long word overflows), and on how many lines the host.
        const drawn = await row.evaluate((li: Element, host: string) => {
          const words = li.querySelector(":scope > .grow > :first-child")!;
          const all = document.createRange();
          all.selectNodeContents(words);
          const texts: Text[] = [];
          const walk = document.createTreeWalker(words, NodeFilter.SHOW_TEXT);
          while (walk.nextNode()) texts.push(walk.currentNode as Text);
          // The host's own text, which <wbr>s split over several text nodes.
          const at = words.textContent!.indexOf(host);
          const end = at + host.length;
          const range = document.createRange();
          let seen = 0;
          for (const t of texts) {
            const len = t.data.length;
            if (at >= seen && at <= seen + len) range.setStart(t, at - seen);
            if (end >= seen && end <= seen + len) range.setEnd(t, end - seen);
            seen += len;
          }
          const tops = new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top)));
          const b = li.querySelector("button")!.getBoundingClientRect();
          return { right: all.getBoundingClientRect().right, bottom: all.getBoundingClientRect().bottom, button: b.left, buttonTop: b.top, lines: tops.size };
        }, host);
        // On a phone a row's two buttons go on a line of their own under the words (#653): then the words have the row's width.
        if (drawn.right > drawn.button + 0.5 && drawn.bottom > drawn.buttonTop + 0.5) throw new Error(`${host}: the words run under the row's buttons: ${JSON.stringify(drawn)}`);
        if (host === "api.met.no" && drawn.lines !== 1) throw new Error(`api.met.no is split over ${drawn.lines} lines, though it fits on one`);
      }
    } finally {
      await ctx.close();
    }
    // Home on the main page draws the tool's tile when it next asks what changed (every 3 s), and drops it the same way
    // after the delete. Until then the tile still says "Long Host Counter", which the tools' names no longer have, so
    // the bare-name guard would see "Host Counter" in it bare: its answers wait until the tile is gone. Home is opened
    // here, not left to the step before.
    await page.goto(`${web}/#/`);
    const tile = page.locator('.tile[data-id="long-host-counter"]');
    await tile.waitFor();
    holdBareGuard(30_000);
    try {
      await sv.admin("call", { method: "archive", args: ["long-host-counter"] });
      await sv.admin("call", { method: "purge", args: ["long-host-counter", "long-host-counter"] });
      await tile.waitFor({ state: "detached" });
    } finally {
      holdBareGuard(0);
    }
  });

  await step("the bare-name guard reads every name in a text node, and at a step's end a name given under a second ago", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hewn-e2e-guard-probe-"));
    cpSync(join(FIX, "ui-counter"), dir, { recursive: true });
    editJson(join(dir, "app.json"), (m) => Object.assign(m, { id: "guard-probe", name: "Guard Probe" }));
    const installed = await sv.admin("install", { name: "Guard Probe", purpose: "Counts, for the guard's own test", dir, wait: true });
    rmSync(dir, { recursive: true, force: true });
    if (installed.status !== "promoted") throw new Error(installed.log?.join("\n"));
    const [first, second] = [...OFFICIAL.values()].filter((c) => c.kind !== "connection").map((c) => c.name);
    try {
      // Settings names no tool, so what the guard reports is the probe's alone.
      await page.goto(`${web}/#/settings`);
      await page.locator(".settings-main").first().waitFor();
      await page.evaluate(() => (window as any).__bareGuard?.(true));
      bare.length = 0;
      const probe = async (text: string, names: string[]) => {
        await page.evaluate((text: string) => {
          document.querySelector(".settings-main")!.prepend(Object.assign(document.createElement("p"), { id: "bare-probe", textContent: text }));
          return (window as any).__bareGuard(true);
        }, text);
        const seen = bare.splice(0);
        await page.evaluate(() => document.getElementById("bare-probe")?.remove());
        for (const name of names) if (!seen.some((s) => s.startsWith(`"${name}" bare in`))) throw new Error(`the guard didn't see "${name}" in "${text}": ${seen.join(" · ") || "nothing"}`);
      };
      // The names as the page had them a moment ago (the guard's list is a second old at most), then a new name with
      // none of the old one in it, alone on the page: only names asked for now have it.
      await page.evaluate(() => (window as any).__hewnNames(location.href));
      await okJson("the probe renamed", ownerApi("/capabilities/guard-probe/rename", "POST", { name: "Tally Probe" }));
      await probe("Tally Probe", ["Tally Probe"]);
      // Two names the list has had all along, in one text node: both are read.
      await probe(`${first} and ${second}`, [first, second]);
    } finally {
      await sv.admin("call", { method: "archive", args: ["guard-probe"] }).catch(() => {});
      await sv.admin("call", { method: "purge", args: ["guard-probe", "guard-probe"] }).catch(() => {});
      await page.evaluate(() => document.getElementById("bare-probe")?.remove()).catch(() => {});
      await new Promise((r) => setTimeout(r, 400));
      bare.length = 0;
    }
  });

  await step("on a phone (390 px): ☰ closes its menu when tapped again; the upload area's line wraps inside it; a page in Official Tools opened from far down the list opens at its top, its head stacked, and Back returns to where the list was; a new query keeps the scroll; Source code scrolls down to the code, never the page behind, and a file picked brings its code up (#662)", async () => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, reducedMotion: "reduce" });
    try {
      await ctx.addCookies(await page.context().cookies());
      const p = await ctx.newPage();
      await p.goto(`${web}/#/activity`);
      // ☰: its own tap came before the one that closes a menu from outside, so a second tap opened it again.
      const burger = p.getByRole("button", { name: "Menu" });
      await burger.tap();
      await p.locator(".menu.context").waitFor();
      await burger.tap();
      await p.locator(".menu.context").waitFor({ state: "detached", timeout: 2000 }).catch(() => {
        throw new Error("☰ tapped again left its menu open");
      });
      // The upload area: its second line ran past both edges of it.
      await p.goto(`${web}/#/new/apps`);
      const cards = p.locator("a.hub-card-link");
      await cards.nth(6).waitFor();
      await p.locator(".hub-head").getByRole("button").last().tap();
      const zone = p.locator("dialog[open] .drop-zone");
      await zone.waitFor();
      const over = await zone.evaluate((z: Element) => {
        const box = z.getBoundingClientRect();
        return [...z.querySelectorAll("span")].filter((s) => s.getBoundingClientRect().left < box.left || s.getBoundingClientRect().right > box.right).map((s) => s.textContent);
      });
      if (over.length) throw new Error(`the upload area's words run past its edges: ${over.join(" | ")}`);
      await p.keyboard.press("Escape");
      // A tool far down the list: its page opened where the list was scrolled to, at its bottom.
      const far = cards.nth(6);
      await far.scrollIntoViewIfNeeded();
      const listY = await p.evaluate(() => scrollY);
      if (listY < 400) throw new Error(`the list wasn't scrolled far enough to tell (${listY} px)`);
      // The same page with a new query is no new page: it stays where it was scrolled.
      await p.evaluate(() => (location.hash = "#/new/apps?keep=1"));
      await p.waitForTimeout(600);
      const keptY = await p.evaluate(() => scrollY);
      if (Math.abs(keptY - listY) > 2) throw new Error(`a new query on the same page moved it from ${listY} to ${keptY} px`);
      await far.tap();
      await p.waitForURL(/#\/new\/apps\/[a-z-]+/);
      const head = p.locator(".hub-page > .info-head");
      await head.waitFor();
      await p.waitForTimeout(300);
      const y = await p.evaluate(() => scrollY);
      if (y !== 0) throw new Error(`the tool's page opened ${y} px down (the list was at ${listY}), not at its top`);
      // Its head on a phone: the pills in one row, under the name, and the button(s) under them, none on top of another.
      type Part = { t: string; pill: boolean; left: number; right: number; top: number; bottom: number };
      const parts: Part[] = await head.evaluate((el: Element) =>
        [...el.querySelectorAll("h1, .pill, button")].map((e) => {
          const r = e.getBoundingClientRect();
          return { t: e.textContent?.trim() ?? "", pill: e.matches(".pill"), left: r.left, right: r.right, top: r.top, bottom: r.bottom };
        }),
      );
      for (const a of parts)
        for (const b of parts)
          if (a !== b && a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) throw new Error(`in the tool's head "${a.t}" overlaps "${b.t}"`);
      const lines = new Set(parts.filter((x) => x.pill).map((x) => Math.round(x.top))).size;
      if (lines > 1) throw new Error(`the tool's pills stand on ${lines} lines`);
      // Source code: the files came first and the code was squeezed under them; a drag moved the page behind instead.
      await p.getByRole("button", { name: /Source code/ }).first().tap();
      const sheet = p.locator("dialog[open]");
      await sheet.locator(".code-body .code-line").first().waitFor();
      const before = await p.evaluate(() => scrollY);
      const cdp = await ctx.newCDPSession(p);
      await cdp.send("Input.synthesizeScrollGesture", { x: 195, y: 600, yDistance: -500, speed: 1200, gestureSource: "touch" });
      await p.waitForTimeout(400);
      const moved = await sheet.evaluate((d: Element) => ({ page: scrollY, sheet: d.scrollTop, code: d.querySelector(".code-body")!.getBoundingClientRect().height }));
      if (moved.page !== before) throw new Error(`a drag over Source code scrolled the page behind it (${before} → ${moved.page})`);
      if (moved.sheet < 100) throw new Error(`a drag over Source code didn't scroll the sheet down to the code (${moved.sheet} px)`);
      if (moved.code < 300) throw new Error(`the code has ${Math.round(moved.code)} px under the files`);
      // A file picked from the list, far above the code, brings its code into view.
      await sheet.evaluate((d: Element) => (d.scrollTop = 0));
      await sheet.locator(".code-files > button", { hasText: "app.json" }).tap();
      await sheet.locator(".code-head", { hasText: "app.json" }).waitFor();
      await p.waitForTimeout(700);
      const inView = await sheet.evaluate((d: Element) => {
        const [box, pane] = [d.getBoundingClientRect(), d.querySelector(".code-pane")!.getBoundingClientRect()];
        return pane.top >= box.top - 1 && pane.top < box.bottom - 100;
      });
      if (!inView) throw new Error("a file picked in Source code didn't bring its code into view");
      await p.keyboard.press("Escape");
      await sheet.waitFor({ state: "detached" });
      // Back to Official Apps: where the list was, not its top.
      await p.locator(".glass-bar a", { hasText: "Official Apps" }).first().tap();
      await cards.nth(6).waitFor();
      await p.waitForTimeout(400);
      const backY = await p.evaluate(() => scrollY);
      if (Math.abs(backY - listY) > 2) throw new Error(`Back to Official Apps landed at ${backY} px, not where the list was (${listY})`);
    } finally {
      await ctx.close();
    }
  });

  await step("a setting with a suggested value: the form opens with it in the field, and the tool is ready only after Save", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hewn-e2e-suggested-"));
    cpSync(join(FIX, "ui-counter"), dir, { recursive: true });
    editJson(join(dir, "app.json"), (m) => Object.assign(m, { id: "repo-counter", name: "Repo Counter", abi: "2.6", config: [{ name: "REPO", description: "The repository, owner/name", suggested: "hewntools/hewn" }, { name: "REVIEWER", description: "Who reviews" }] }));
    const installed = await sv.admin("install", { name: "Repo Counter", purpose: "Counts, for a repository", dir, wait: true });
    rmSync(dir, { recursive: true, force: true });
    if (installed.status !== "promoted") throw new Error(installed.log?.join("\n"));
    if ((await sv.admin("readiness", { capabilityId: "repo-counter" })).ready) throw new Error("ready before the owner saved");
    await page.goto(`${web}/#/c/repo-counter`);
    await page.getByRole("button", { name: "Set…" }).first().click();
    const [field, reviewer] = [page.locator("dialog input[type=text]").nth(0), page.locator("dialog input[type=text]").nth(1)];
    await field.waitFor();
    if ((await field.inputValue()) !== "hewntools/hewn") throw new Error(`the field opened with "${await field.inputValue()}"`);
    if ((await sv.admin("readiness", { capabilityId: "repo-counter" })).ready) throw new Error("ready while the form is open");
    // Only settings to give: Save takes what's filled (the suggested one counts), and the toast names the rest by its label.
    const save = page.getByRole("button", { name: "Save" });
    await page.locator("dialog").getByText("Who reviews", { exact: true }).waitFor();
    await save.click();
    await page.getByText("Saved, so set who reviews before it runs.").waitFor();
    const half = await sv.admin("readiness", { capabilityId: "repo-counter" });
    if (half.ready || half.missingConfig.join() !== "REVIEWER") throw new Error(`after a Save with REVIEWER empty: ${JSON.stringify(half)}`);
    const need = await inboxNeed("repo-counter");
    if (need?.detail !== "Set REVIEWER before it runs" || need.action !== "Set…") throw new Error(`the Inbox says ${JSON.stringify(need)}`);
    await page.getByRole("button", { name: "Set…" }).first().click();
    await page.locator("dialog input[type=text]").first().fill("Ada");
    await page.getByRole("button", { name: "Save" }).click();
    await page.locator(".pill.ok", { hasText: /^ready$/ }).waitFor();
    const r = await sv.admin("readiness", { capabilityId: "repo-counter" });
    if (!r.ready) throw new Error(`not ready after Save: ${JSON.stringify(r)}`);
  });

  await step("Allow approves a tool's grants whatever its settings, and its toast names the ones still unset by their labels; the Inbox does too; a Deny of everything doesn't ask for them", async () => {
    // A counter that asks to reach two hosts and has two settings, installed by the owner.
    const install = async (id: string, name: string) => {
      const dir = mkdtempSync(join(tmpdir(), "hewn-e2e-grants-settings-"));
      cpSync(join(FIX, "ui-counter"), dir, { recursive: true });
      editJson(join(dir, "app.json"), (m) => Object.assign(m, { id, name, abi: "2.6", requires: { hosts: ["api.example.com", "status.example.com"] }, config: [{ name: "UPSTREAM_REPO", description: "The upstream repository" }, { name: "MAINTAINER", description: "Who maintains it" }] }));
      const installed = await sv.admin("install", { name, purpose: "Counts, for an upstream", dir, wait: true });
      rmSync(dir, { recursive: true, force: true });
      if (installed.status !== "promoted") throw new Error(installed.log?.join("\n"));
    };
    await install("upstream-counter", "Upstream Counter");
    await page.goto(`${web}/#/c/upstream-counter`);
    await page.getByRole("button", { name: "Set it up" }).click();
    const authorize = page.locator("dialog").getByRole("button", { name: "Allow", exact: true });
    await authorize.waitFor();
    if (!(await authorize.isEnabled())) throw new Error("Authorize disabled with the settings empty");
    // The settings are named by their descriptions, never their variables (#730), and the sheet has no line naming them.
    await page.locator("dialog").getByText("The upstream repository", { exact: true }).waitFor();
    if (await page.locator("dialog").getByText(/UPSTREAM_REPO|before it runs/).count()) throw new Error("the sheet names a setting by its variable, or what's unset");
    await page.screenshot({ path: shot("authorize-unset") });
    await authorize.click();
    await page.getByText("Allowed, so set the upstream repository and who maintains it before it runs.").waitFor();
    const r = await sv.admin("readiness", { capabilityId: "upstream-counter" });
    if (r.ready || r.pendingGrants.length || r.missingConfig.join() !== "UPSTREAM_REPO,MAINTAINER") throw new Error(`after Authorize: ${JSON.stringify(r)}`);
    const need = await inboxNeed("upstream-counter");
    if (need?.detail !== "Set UPSTREAM_REPO and MAINTAINER before it runs" || need.action !== "Set…") throw new Error(`the Inbox says ${JSON.stringify(need)}`);
    await page.goto(`${web}/#/`);
    await page.locator(".inbox-btn").click();
    await page.locator(".inbox-row", { hasText: "Set UPSTREAM_REPO and MAINTAINER before it runs" }).waitFor();
    await page.screenshot({ path: shot("authorize-inbox") });
    await page.keyboard.press("Escape");

    // Every switch off: the button says Deny, nothing asks for the settings, and the Inbox doesn't say they'd be enough.
    await install("declined-counter", "Declined Counter");
    await page.goto(`${web}/#/c/declined-counter`);
    await page.getByRole("button", { name: "Set it up" }).click();
    await page.locator("dialog input.switch").first().waitFor();
    for (const sw of await page.locator("dialog input.switch").all()) await sw.uncheck();
    const deny = page.locator("dialog").getByRole("button", { name: "Deny" });
    await deny.waitFor();
    if (await page.locator("dialog").getByText("before it runs").count()) throw new Error("a Deny of everything asks for the settings");
    await deny.click();
    const said = page.locator(".toast", { hasText: /Said no to 2 things, so .*won't run until you allow them\./ });
    await said.waitFor();
    if ((await said.innerText()).includes("before it runs")) throw new Error(`the toast asks for the settings: ${await said.innerText()}`);
    const declined = await inboxNeed("declined-counter");
    if (declined?.detail.startsWith("Set ")) throw new Error(`the Inbox says settings would do: ${JSON.stringify(declined)}`);
  });

  await step("Versions › Details › Restore… asks first, and Cancel keeps the live version", async () => {
    const v2 = await sv.admin("modify", { capabilityId: "reading-list", request: "a second version", wait: true });
    if (v2.status !== "promoted") throw new Error(v2.log?.join("\n"));
    await page.goto(`${web}/#/c/reading-list`);
    await page.locator(".info-section", { hasText: "Versions" }).locator("li").filter({ hasNotText: "live" }).getByRole("button", { name: "Details" }).click();
    await page.waitForURL(/#\/c\/reading-list\/v\/1$/);
    await page.getByRole("button", { name: "Restore…" }).click();
    const confirm = page.locator("dialog[open]", { hasText: "Restore v1?" });
    await confirm.waitFor();
    await confirm.getByRole("button", { name: "Cancel" }).click();
    await confirm.waitFor({ state: "detached" });
    const status = await sv.admin("status", {});
    if (status.capabilities.find((c: any) => c.id === "reading-list")?.version !== 2) throw new Error("Cancel restored it");
  });

  await step("Back goes to the page the owner came from: Home, Info, Versions, then Back to Info, and the Hewn mark to Home, since Back would only go there; a version page opened from a link goes back to its Info (#661)", async () => {
    const back = (p: any) => p.locator(".topbar-left .glass-bar a");
    await page.goto(`${web}/#/`);
    await page.locator(".tile-label", { hasText: "Reading List" }).waitFor();
    await page.goto(`${web}/#/c/reading-list`);
    await page.locator(".info-section", { hasText: "Versions" }).waitFor();
    await page.goto(`${web}/#/c/reading-list/versions`);
    await page.getByRole("heading", { name: "Versions", exact: true }).waitFor();
    // Versions' Back is Info, under the tool's name and glyph, and goes there; Info's is Home, where the owner came from.
    // The Hewn mark sits before it, and goes Home from any page (D8).
    if ((await page.locator(".topbar-left > .home-mark").getAttribute("href")) !== "#/") throw new Error("Versions has no Hewn mark that goes Home");
    await back(page).filter({ hasText: "Reading List" }).click();
    await page.waitForURL(/#\/c\/reading-list$/);
    await page.locator(".info-section", { hasText: "Versions" }).waitFor();
    // Info's Back would go Home, where the owner came from: it isn't shown, and the Hewn mark at the far left goes there (D8).
    if (await back(page).count()) throw new Error(`Info has a Back that only goes Home: ${await back(page).first().textContent()}`);
    await page.locator(".topbar-left > .home-mark").click();
    await page.waitForURL(/#\/$/);
    await page.locator(".tile-label", { hasText: "Reading List" }).waitFor();
    // From Official Tools to a tool's Info: Back goes to Official Tools, as Back.
    await page.goto(`${web}/#/new/apps`);
    await page.goto(`${web}/#/c/reading-list`);
    await page.locator(".info-section", { hasText: "Versions" }).waitFor();
    await back(page).filter({ hasText: /^‹ Back$/ }).click();
    await page.waitForURL(/#\/new\/apps$/);
    // Opened from a link in a tab of its own, with nothing before it: a version page goes to its tool's Info.
    const ctx = await browser.newContext();
    try {
      await ctx.addCookies(await page.context().cookies());
      const p = await ctx.newPage();
      await p.goto(`${web}/#/c/reading-list/v/1`);
      await back(p).filter({ hasText: "Reading List" }).click();
      await p.waitForURL(/#\/c\/reading-list$/);
    } finally {
      await ctx.close();
    }
  });

  await step("Versions › Restore…: gone on to Settings before the restore is done, the owner stays there, and so does the sheet they opened (hewn #346)", async () => {
    await page.goto(`${web}/#/c/reading-list/v/1`);
    // The restore is held at the network and answered here once the owner has gone on: the live version stays v2.
    let letGo!: () => void;
    const held = new Promise<void>((go) => (letGo = go));
    let holding = false;
    await page.route("**/api/capabilities/reading-list/rollback", async (r: any) => {
      holding = true;
      await held;
      await r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ from: 2, to: 1 }) });
    });
    try {
      await page.getByRole("button", { name: "Restore…" }).click();
      const confirm = page.locator("dialog[open]", { hasText: "Restore v1?" });
      await confirm.waitFor();
      await confirm.getByRole("button", { name: "Restore", exact: true }).click();
      for (let i = 0; i < 50 && !holding; i++) await page.waitForTimeout(50);
      if (!holding) throw new Error("the restore never reached the network");
      await page.goto(`${web}/#/settings/ai`);
      await page.locator(".setting", { hasText: "Builds apps" }).first().getByRole("button", { name: "Change" }).click();
      const picker = page.locator("dialog[open]", { hasText: "Who builds apps?" });
      await picker.waitFor();
      letGo();
      // The restore's toast comes as it's done; going on to the tool's page would come straight after it.
      await page.locator(".toast", { hasText: "is back on v1" }).waitFor();
      const at = await page.evaluate(() => location.hash);
      if (at !== "#/settings/ai") throw new Error(`the restore took the owner to ${at}`);
      if (!(await picker.count())) throw new Error("the restore closed the sheet opened on Settings");
      await picker.getByRole("button", { name: "Cancel" }).click();
      await picker.waitFor({ state: "detached" });
    } finally {
      letGo();
      await page.unroute("**/api/capabilities/reading-list/rollback");
      await page.goto(`${web}/#/`);
    }
    // Gone and come back before it's done: the visit it started on is over, so it stays where the owner is (hewn #346).
    let letGo2!: () => void;
    const held2 = new Promise<void>((go) => (letGo2 = go));
    let holding2 = false;
    await page.route("**/api/capabilities/reading-list/rollback", async (r: any) => {
      holding2 = true;
      await held2;
      await r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ from: 2, to: 1 }) });
    });
    try {
      // The first restore's toast gone, so the one waited for below is this one's.
      await page.waitForFunction(() => ![...document.querySelectorAll(".toast")].some((t) => t.textContent?.includes("is back on v1")), null, { timeout: 30_000 });
      await page.goto(`${web}/#/c/reading-list/v/1`);
      await page.getByRole("button", { name: "Restore…" }).click();
      const confirm = page.locator("dialog[open]", { hasText: "Restore v1?" });
      await confirm.getByRole("button", { name: "Restore", exact: true }).click();
      for (let i = 0; i < 50 && !holding2; i++) await page.waitForTimeout(50);
      if (!holding2) throw new Error("the second restore never reached the network");
      await page.goto(`${web}/#/settings/ai`);
      await page.locator("main.settings-layout").waitFor();
      await page.goto(`${web}/#/c/reading-list/v/1`);
      await page.getByRole("button", { name: "Restore…" }).waitFor();
      letGo2();
      await page.locator(".toast", { hasText: "is back on v1" }).waitFor();
      const at = await page.evaluate(() => location.hash);
      if (at !== "#/c/reading-list/v/1") throw new Error(`the restore from an earlier visit took the owner to ${at}`);
    } finally {
      letGo2();
      await page.unroute("**/api/capabilities/reading-list/rollback");
      await page.goto(`${web}/#/`);
    }
    const status = await sv.admin("status", {});
    if (status.capabilities.find((c: any) => c.id === "reading-list")?.version !== 2) throw new Error("the held restore reached Hewn");
  });

  // v2 comes from the step before; only the scripted builder's change is known (it adds a line).
  if (!real)
    await step("a version's Files: what changed since the one before as a diff, every file in Source; v1 in Source", async () => {
      await page.goto(`${web}/#/c/reading-list/v/2?tab=files`);
      const files = page.locator(".code-browser");
      await files.getByText("Changed since v1").waitFor();
      await page.locator("main.version-layout.wide").waitFor();
      await files.locator(".code-files button", { hasText: "src/index.ts" }).locator(".add-n", { hasText: "+1" }).waitFor();
      await files.locator(".code-line.hunk", { hasText: /^@@ -\d+,\d+ \+\d+,\d+ @@$/ }).first().waitFor();
      await files.locator(".code-line.add", { hasText: "Changed by request." }).waitFor();
      await page.screenshot({ path: shot("files") });
      await files.getByRole("button", { name: "Source" }).click();
      const first = files.locator(".code-body.source .code-line").first();
      await first.waitFor();
      if ((await first.locator(".no").count()) !== 1) throw new Error("Source has more than one gutter");
      await page.goto(`${web}/#/c/reading-list/v/1?tab=files`);
      await files.locator(".code-body.source .code-line").first().waitFor();
      // v1's page (its heading's chip), whose files have no version before them to compare with: no Changes.
      await page.locator("main h1 .pill.ver", { hasText: /^(live )?v1$/ }).waitFor();
      await files.getByRole("button", { name: "Changes" }).waitFor({ state: "detached" });
      await files.locator(".eyebrow").getByText(/^\d+ files$/).waitFor();
    });

  // Parts 2 and 4 lean on this one too: Activity shows the call allowed here, and UI Counter stays for a phone's
  // Settings (no wider than the screen).
  await step("an agent's destructive call waits for the owner, who allows it once", async () => {
    // A counter with a destructive reset, installed by the owner.
    const dir = mkdtempSync(join(tmpdir(), "hewn-e2e-reset-"));
    cpSync(join(FIX, "ui-counter"), dir, { recursive: true });
    editJson(join(dir, "app.json"), (m) => m.operations.push({ name: "reset", description: "Back to 0", version: 1, sideEffect: "destructive", inputSchema: { type: "object", additionalProperties: false, properties: {} }, outputSchema: { type: "object", required: ["count"], properties: { count: { type: "integer" } } } }));
    writeFileSync(join(dir, "src", "index.ts"), `const count = (db: any) => db.prepare("SELECT n FROM counter WHERE id = 1").get().n;
export const operations = {
  "increment@1": (_: unknown, { db }: any) => (db.prepare("UPDATE counter SET n = n + 1 WHERE id = 1").run(), { count: count(db) }),
  "get@1": (_: unknown, { db }: any) => ({ count: count(db) }),
  "reset@1": (_: unknown, { db }: any) => (db.prepare("UPDATE counter SET n = 0 WHERE id = 1").run(), { count: count(db) }),
};
`);
    const installed = await sv.admin("install", { name: "UI Counter", purpose: "Counts", dir, wait: true });
    if (installed.status !== "promoted") throw new Error(installed.log?.join("\n"));
    await sv.admin("invoke", { capabilityId: "ui-counter", operation: "increment", input: {} });

    const client = new Client({ name: "e2e", version: "0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${await agentToken()}` } } }));
    // A sheet from the Inbox is open when the call starts to wait: the banner stays away until it closes, so its Review
    // never sits over a sheet it can't replace (a model sheet may hold a typed secret).
    await client.callTool({ name: "schedules_propose", arguments: { appId: "ui-counter", operation: "get", cadence: "daily 07:00" } });
    await page.goto(`${web}/#/`);
    await page.locator(".inbox-btn").click();
    await page.locator(".inbox-row", { hasText: "UI Counter" }).filter({ hasText: "wants to run" }).click({ timeout: 20_000 });
    const proposal = page.locator("dialog[open]", { hasText: "Decline" });
    await proposal.waitFor();
    const call = client.callTool({ name: "apps_invoke", arguments: { appId: "ui-counter", operation: "reset", input: {} } }, undefined, { timeout: 120_000 });
    for (let i = 0; i < 40 && !(await sv.admin("call", { method: "confirmations", args: [] }).catch(() => ({ result: [] }))).result?.length; i++) await new Promise((r) => setTimeout(r, 250));
    await page.waitForFunction(() => document.title.startsWith("(1)"), undefined, { timeout: 20_000 });
    const banner = page.locator(".blocking-banner:not([hidden])", { hasText: "is waiting for you" });
    if (await banner.count()) throw new Error("the banner showed over the Inbox's sheet");
    await proposal.getByRole("button", { name: "Decline" }).click();
    await proposal.waitFor({ state: "detached" });
    // It blocks the agent: a banner on whatever page the owner is on, then a Request sheet.
    await page.goto(`${web}/#/accounts`);
    await banner.waitFor({ timeout: 20_000 });
    await banner.getByRole("button", { name: "Review" }).click();
    // An operation with no words of its own: the title says which app, the mono row which operation.
    const sheet = page.locator("dialog[open]", { hasText: "wants to use" });
    await sheet.locator(".sheet-title", { hasText: /^Claude Code wants to use\s*(UC)?\s*UI Counter$/ }).waitFor();
    await sheet.locator(".mono", { hasText: /^reset$/ }).waitFor();
    // What it does, from the first sentence of its description (no words of its own in the title).
    await sheet.locator(".sub", { hasText: /^Back to 0$/ }).waitFor();
    await page.screenshot({ path: shot("confirm") });
    await sheet.getByRole("button", { name: "Allow once" }).click();
    // The toast names who may run which call, and the app with its glyph.
    await page.locator(".toast", { hasText: /^Claude Code may run Reset in\s*(UC)?\s*UI Counter now$/ }).waitFor();
    const r: any = await call;
    if (r.isError || JSON.parse(r.content[0].text).result.count !== 0) throw new Error(r.content[0].text);
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  }, { alsoIn: [2, 4] });

  await step("an agent's calls of one operation, waiting together: the tab's title counts them, and Allow all 3 lets each run", async () => {
    // A counter whose destructive reset takes a value, so each call is its own.
    const dir = mkdtempSync(join(tmpdir(), "hewn-e2e-reset-to-"));
    cpSync(join(FIX, "ui-counter"), dir, { recursive: true });
    editJson(join(dir, "app.json"), (m) => {
      Object.assign(m, { id: "set-counter", name: "Set Counter" });
      m.operations.push({ name: "reset", description: "Set the count", version: 1, sideEffect: "destructive", inputSchema: { type: "object", additionalProperties: false, properties: { to: { type: "integer" } } }, outputSchema: { type: "object", required: ["count"], properties: { count: { type: "integer" } } } });
    });
    writeFileSync(join(dir, "src", "index.ts"), `const count = (db: any) => db.prepare("SELECT n FROM counter WHERE id = 1").get().n;
export const operations = {
  "increment@1": (_: unknown, { db }: any) => (db.prepare("UPDATE counter SET n = n + 1 WHERE id = 1").run(), { count: count(db) }),
  "get@1": (_: unknown, { db }: any) => ({ count: count(db) }),
  "reset@1": (i: { to?: number }, { db }: any) => (db.prepare("UPDATE counter SET n = ? WHERE id = 1").run(i.to ?? 0), { count: count(db) }),
};
`);
    const installed = await sv.admin("install", { name: "Set Counter", purpose: "Counts", dir, wait: true });
    rmSync(dir, { recursive: true, force: true });
    if (installed.status !== "promoted") throw new Error(installed.log?.join("\n"));

    const client = new Client({ name: "e2e", version: "0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${await agentToken()}` } } }));
    const calls = [7, 8, 9].map((to) => client.callTool({ name: "apps_invoke", arguments: { appId: "set-counter", operation: "reset", input: { to } } }, undefined, { timeout: 120_000 }));
    for (let i = 0; i < 20 && (await sv.admin("call", { method: "confirmations", args: [] }).catch(() => ({ result: [] }))).result?.length < 3; i++) await new Promise((r) => setTimeout(r, 250));
    await page.goto(`${web}/#/activity`);
    await page.waitForFunction(() => document.title === "(3) Hewn", undefined, { timeout: 20_000 });
    const banner = page.locator(".blocking-banner:not([hidden])", { hasText: "is waiting for you" });
    await banner.getByRole("button", { name: "Review" }).click();
    const sheet = page.locator("dialog[open]", { hasText: "wants to use" });
    await sheet.getByText("2 more calls like it waiting").waitFor();
    await page.screenshot({ path: shot("allow-all") });
    await sheet.getByRole("button", { name: "Allow all 3" }).click();
    // A count for several: it says what it counts.
    await page.locator(".toast", { hasText: /^Claude Code may run all 3 calls now$/ }).waitFor();
    const counts = (await Promise.all(calls)).map((r: any) => (r.isError ? r.content[0].text : JSON.parse(r.content[0].text).result.count));
    if (counts.join() !== "7,8,9") throw new Error(`the calls answered ${counts.join(" · ")}`);
    await page.waitForFunction(() => document.title === "Hewn", undefined, { timeout: 20_000 });
    await client.close();
    // Each is its own line in Activity (the page is on it already: drawn again).
    await page.reload();
    const allowed = page.locator("li", { hasText: "Let Claude Code run" }).filter({ hasText: "Set Counter" });
    await allowed.first().waitFor();
    if ((await allowed.count()) !== 3) throw new Error(`${await allowed.count()} lines in Activity, not 3`);
  });

  await step("an agent's change waits for the owner: the tool's tile says so and opens it, Later opens the tool as it is, Allow puts it live", async () => {
    const client = new Client({ name: "e2e", version: "0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${await agentToken()}` } } }));
    const parse = (r: any) => JSON.parse(r.content[0].text);
    const pack = parse(await client.callTool({ name: "apps_pack", arguments: { kind: "modify", appId: "ui-counter" } }));
    const files = pack.files
      .filter((f: { path: string }) => !/^(CONTRACTS\.md|OTHER_APPS\.md|PLATFORM_UI\.css|\.hewn-contracts\/)/.test(f.path))
      .map((f: { path: string; content: string }) => (f.path === "app.json" ? { ...f, content: f.content.replace(/"purpose": "([^"]*)"/, '"purpose": "$1, and again"') } : f));
    const b = parse(await client.callTool({ name: "apps_submit", arguments: { files, appId: "ui-counter", request: "Reword its purpose", baseVersion: pack.baseVersion } }));
    const held = parse(await client.callTool({ name: "builds_wait", arguments: { buildId: b.buildId, timeoutSeconds: 120 } }, undefined, { timeout: 150_000 }));
    if (held.status !== "review") throw new Error(held.log?.join("\n") ?? JSON.stringify(held));
    await client.close();
    await page.goto(`${web}/#/`);
    const tile = page.locator('.tile[aria-label="UI Counter, needs you"]');
    await tile.click();
    const card = page.locator(".card", { hasText: "goes live only if you allow it." });
    await card.waitFor();
    await page.screenshot({ path: shot("held") });
    await card.getByRole("link", { name: "Later" }).click();
    await page.waitForURL(/#\/app\/ui-counter/);
    await page.goto(`${web}/#/`);
    await tile.click();
    await card.getByRole("button", { name: "Allow", exact: true }).click();
    await page.locator(".card", { has: page.locator(".build-title", { hasText: /^UI Counter is ready$/ }) }).getByRole("button", { name: "Open" }).click();
    await page.waitForURL(/#\/app\/ui-counter/);
    const now = (await sv.admin("call", { method: "list", args: [] })).result.find((c: any) => c.id === "ui-counter");
    if (!/, and again$/.test(now?.purpose)) throw new Error(`purpose ${now?.purpose}`);
  });

  await step("another tool's screen asking for Hewn's setup, one of its sheets or its Allow is refused, with no sheet opened (#490, #497)", async () => {
    await page.goto(`${web}/#/app/ui-counter`);
    await page.frameLocator(".app-frame").getByRole("button", { name: "+1" }).waitFor();
    const frame = page.frames().find((f: any) => /\/apps\/ui-counter\//.test(f.url()))!;
    if ((await frame.evaluate(() => (window as any).hewn.setup())) !== "refused") throw new Error("another tool read Hewn's setup");
    // Even from the owner's click in its frame.
    await frame.evaluate(() => {
      const b = document.createElement("button");
      b.id = "ask-490";
      b.textContent = "Ask";
      b.onclick = async () => (b.dataset.answer = await (window as any).hewn.ask("modelKey"));
      document.body.append(b);
    });
    await page.frameLocator(".app-frame").locator("#ask-490").click();
    await page.frameLocator(".app-frame").locator("#ask-490[data-answer='refused']").waitFor();
    if (await page.locator("dialog[open]").count()) throw new Error("a sheet opened for another tool");
    // Nor may it ask for Hewn's Allow (#497).
    await frame.evaluate(() => {
      const b = document.createElement("button");
      b.id = "allow-497";
      b.textContent = "Allow";
      b.onclick = async () => (b.dataset.answer = await (window as any).hewn.allow({ area: "agents", set: { approvalMode: "live" } }));
      document.body.append(b);
    });
    await page.frameLocator(".app-frame").locator("#allow-497").click();
    await page.frameLocator(".app-frame").locator("#allow-497[data-answer='refused']").waitFor();
    if (await page.locator("dialog[open]").count()) throw new Error("Hewn's Allow opened for another tool");
  });

  part(2);

  await step("a rule the intake proposes waits for the owner: nothing is saved by the reply, Not now saves nothing, Keep and Remove are sent with the conversation and show what was saved, with Undo", async () => {
    const reply = {
      kind: "answer",
      message: "Noted.",
      proposed: {
        remember: [
          { scope: "global", text: "Swedish copy in every screen", id: "p-keep" },
          { scope: "global", text: "Metric units", id: "p-later" },
        ],
        forget: [{ scope: "global", text: "Dark screens only", id: "p-drop" }],
      },
    };
    const answered: { path: string; body: any }[] = [];
    await page.context().route("**/api/intake", (r: any) => r.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body: `event: reply\ndata: ${JSON.stringify(reply)}\n\n` }));
    await page.context().route("**/api/instructions/proposals/**", (r: any) => {
      const path = new URL(r.request().url()).pathname;
      answered.push({ path, body: r.request().postDataJSON() });
      return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ kept: path.endsWith("/keep"), changed: true }) });
    });
    const rules = () => page.evaluate(() => fetch("/api/instructions", { headers: { "x-hewn-ui": "1" } }).then((r) => r.json()));
    try {
      const before = await rules();
      await page.goto(`${web}/#/new`);
      const ask = page.getByRole("textbox", { name: "Message" });
      await ask.fill("A packing list. Always Swedish copy, metric units, and forget the dark screens rule");
      await ask.press("Enter");
      const card = (text: string) => page.locator(".memory-notice", { hasText: text });
      await card("Keep as a rule for every app: Swedish copy in every screen").waitFor();
      await card("Remove this rule for every app: Dark screens only").waitFor();
      if (JSON.stringify(await rules()) !== JSON.stringify(before)) throw new Error("the reply saved a rule");
      for (const colorScheme of ["light", "dark"] as const)
        for (const [form, viewport] of [["desktop", { width: 1280, height: 900 }], ["phone", { width: 390, height: 844 }]] as const) {
          await page.emulateMedia({ colorScheme });
          await page.setViewportSize(viewport);
          await card("Dark screens only").scrollIntoViewIfNeeded();
          await page.waitForTimeout(300);
          await page.screenshot({ path: shot(`rule-proposed-${colorScheme}-${form}`) });
        }
      await page.emulateMedia({ colorScheme: null });
      await page.setViewportSize({ width: 1000, height: 900 });
      // Not now: nothing saved, and the card says so.
      await card("Metric units").getByRole("button", { name: "Not now" }).click();
      await page.locator(".memory-notice.dismissed", { hasText: "Not saved: Metric units" }).waitFor();
      // Keep and Remove: each sent once, for its own proposal, with this conversation.
      await card("Swedish copy in every screen").getByRole("button", { name: "Keep", exact: true }).click();
      await card("Saved as a rule: Swedish copy in every screen").getByRole("button", { name: "Undo" }).waitFor();
      await card("Dark screens only").getByRole("button", { name: "Remove", exact: true }).click();
      await card("Removed the rule: Dark screens only").getByRole("button", { name: "Undo" }).waitFor();
      const sent = answered.map((a) => a.path.replace(/^.*\/proposals\//, ""));
      if (JSON.stringify(sent) !== JSON.stringify(["p-later/not-now", "p-keep/keep", "p-drop/keep"])) throw new Error(`sent: ${JSON.stringify(sent)}`);
      const sessions = new Set(answered.map((a) => a.body?.session));
      if (sessions.size !== 1 || typeof [...sessions][0] !== "string" || ![...sessions][0]) throw new Error(`sent with: ${JSON.stringify([...sessions])}`);
      await page.screenshot({ path: shot("rule-kept") });
    } finally {
      await page.context().unroute("**/api/instructions/proposals/**");
      await page.context().unroute("**/api/intake");
      await page.evaluate(() => sessionStorage.clear());
      await page.goto(`${web}/#/`);
    }
  });

  await step("a tool from a file: Share… shows its sample data, and opens on the version on screen; its fork keeps the license it came with, and the install's can be picked", async () => {
    // An MIT LICENSE, with no license in the manifest: all rights reserved, by design, and the file goes along as it came.
    const mit = "MIT License\n\nCopyright (c) 2025 Grace Hopper\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\n";
    const files = { ...readTree(SEED), "sample/calls.json": Buffer.from(JSON.stringify([{ operation: "record_run", input: { distanceKm: 5, durationSeconds: 1500 } }])), LICENSE: Buffer.from(mit) };
    const zip = packBundle(files, { format: 1, hewn: "e2e", abi: "2.0", exportedAt: new Date().toISOString(), app: { id: "running-log", version: 1, hash: "d".repeat(64) } });
    const installed = await sv.admin("install", { bundle: Buffer.from(zip).toString("base64"), name: "Shared Log", wait: true });
    if (installed.status !== "promoted") throw new Error(installed.log?.join("\n"));
    const changed = await sv.admin("modify", { capabilityId: "shared-log", request: "a second version", wait: true });
    if (changed.status !== "promoted") throw new Error(changed.log?.join("\n"));
    await page.goto(`${web}/#/c/shared-log`);
    // Changed since it came from the file: a fork, and Info says where from, with the number it came with (#731).
    await page.locator(".info-page .row.tight", { hasText: /^Forked from a file v1$/ }).waitFor();
    await page.getByRole("button", { name: "Share…" }).click();
    let sheet = page.locator("dialog[open]", { hasText: "Share Shared Log" });
    // v2 is the scripted builder's copy of the Running Log seed, with the seed's own sample data.
    await sheet.getByText(/^\d+ calls?, always included$/).waitFor();
    if ((await sheet.getByLabel("Version").inputValue()) !== "2") throw new Error("Info's Share… isn't on the live version");
    if (await sheet.getByRole("button", { name: "Download" }).isDisabled()) throw new Error("Download is off");
    // A fork (#825): the license of the app it was forked from, locked, so the row says so and has no picker.
    await sheet.getByText(/^A fork keeps the license of .+\.$/).waitFor();
    await sheet.getByText("All rights reserved", { exact: true }).waitFor();
    if (await sheet.getByLabel("License").count()) throw new Error("a fork's license can be picked");
    // Why it's all rights reserved: the file of the original goes along, as it came; and both authors are named.
    await sheet.getByText(/^The license file from .+ is shared unchanged\.$/).waitFor();
    await sheet.locator(".sub.mono", { hasText: /^Forked from .+ by Grace Hopper$/ }).locator(".cap-ref").waitFor();
    await sheet.getByText(/^Copyright \(c\) \d{4} /).waitFor();
    await page.screenshot({ path: shot("share") });
    await sheet.getByRole("button", { name: "Done" }).click();
    await page.goto(`${web}/#/c/shared-log/v/1`);
    // The router holds Info (with its own Share…) until the version page is ready: wait for it.
    await page.locator("main.version-layout .version-what").waitFor();
    await page.getByRole("button", { name: "Share…" }).click();
    sheet = page.locator("dialog[open]", { hasText: "Share Shared Log" });
    await sheet.getByText(/^\d+ calls?, always included$/).waitFor();
    if ((await sheet.getByLabel("Version").inputValue()) !== "1") throw new Error("a version page's Share… isn't on that version");
    // The install itself, from a file without a license: all rights reserved, and the row says why; picking MIT shows the copyright line, never the owner's name on it.
    await sheet.getByText("It arrived without a license.", { exact: false }).waitFor();
    if ((await sheet.getByLabel("License").inputValue()) !== "none") throw new Error("a tool from a file without a license isn't at all rights reserved");
    await sheet.getByLabel("License").selectOption("MIT");
    await sheet.getByText(/^Copyright \(c\) \d{4} the .+ authors$/).waitFor();
    await sheet.getByText("Someone else's work: the notice it came with goes with it.").waitFor();
    await sheet.getByLabel("License").selectOption("none");
    await sheet.getByText("It arrived without a license.", { exact: false }).waitFor();
    // No public address yet: the Link row says so, and where to set one up.
    await sheet.getByText("Links need a public address").waitFor();
    await sheet.getByRole("button", { name: "Set up remote access ›" }).waitFor();
    await sheet.getByRole("button", { name: "Done" }).click();
  });

  await step("Share… › Link: a link to one version, Never in red, served on the public listener with the robots header, counted, then revoked", async () => {
    await sv.admin("call", { method: "setPublicUrl", args: ["https://hewn.example.com"] });
    await page.goto(`${web}/#/c/shared-log`);
    // The router holds the version page (with its own Share…) until Info is ready: wait for Info.
    await page.locator("main.version-layout").waitFor({ state: "detached" });
    // Changed since it came from the file: a fork, and Info says where from, with the number it came with (#731).
    await page.locator(".info-page .row.tight", { hasText: /^Forked from a file v1$/ }).waitFor();
    await page.getByRole("button", { name: "Share…" }).click();
    const sheet = page.locator("dialog[open]", { hasText: "Share Shared Log" });
    await sheet.getByText(/^\d+ calls?, always included$/).waitFor();
    if ((await sheet.getByLabel("Version").inputValue()) !== "2") throw new Error("Share… isn't on the live version");
    await sheet.locator("li", { hasText: "Anyone with it can install this version" }).getByRole("button", { name: "Create…" }).click();
    // The fork's own number, v1 (its v2 behind it), alone: Forked is the top bar's (#731, the steward on #784).
    const link = page.locator("dialog[open]", { has: page.locator(".sheet-title", { hasText: /^Link to Shared Log v1$/ }) });
    await link.getByRole("button", { name: "7 days" }).and(link.locator("[aria-pressed=true]")).waitFor();
    await link.getByRole("button", { name: "Never" }).click();
    await link.getByText("Anyone with this link can install this app until you revoke it.").waitFor();
    await link.getByRole("button", { name: "Create link" }).click();
    const url = await link.getByLabel("The link").inputValue();
    const m = /^https:\/\/hewn\.example\.com\/share\/([A-Za-z0-9_-]{32,})$/.exec(url);
    if (!m) throw new Error(`the link: ${url}`);
    await page.screenshot({ path: shot("link") });
    await link.getByRole("button", { name: "Done" }).click();
    // The public listener answers it on any host (a tunnel's too), with the bundle and the robots header.
    const pub = `http://127.0.0.1:${publicPort}`;
    const res = await fetch(`${pub}/share/${m[1]}`, { headers: { host: "hewn.example.com" } });
    if (res.status !== 200 || res.headers.get("content-type") !== "application/zip" || res.headers.get("x-robots-tag") !== "noindex, nofollow") throw new Error(`share link: ${res.status} ${[...res.headers].join(" ")}`);
    if (!/attachment; filename="shared-log\.hewn\.zip"/.test(res.headers.get("content-disposition") ?? "")) throw new Error(`disposition: ${res.headers.get("content-disposition")}`);
    if ((await res.arrayBuffer()).byteLength < 100) throw new Error("an empty bundle");
    if ((await (await fetch(`${pub}/robots.txt`)).text()) !== "User-agent: *\nDisallow: /share/\n") throw new Error("robots.txt");
    // Share… lists it: its version, until revoked, one download; Revoke, and it 404s.
    await sheet.getByRole("button", { name: "Done" }).click();
    await page.getByRole("button", { name: "Share…" }).click();
    const again = page.locator("dialog[open]", { hasText: "Share Shared Log" });
    const row = again.locator("li", { hasText: "until you revoke it, 1 download" });
    await row.waitFor();
    await page.screenshot({ path: shot("links") });
    await row.getByRole("button", { name: "Revoke" }).click();
    await page.locator("dialog[open]", { hasText: "Revoke this link?" }).getByRole("button", { name: "Revoke" }).click();
    await row.waitFor({ state: "detached" });
    const gone = await fetch(`${pub}/share/${m[1]}`);
    if (gone.status !== 404 || gone.headers.get("x-robots-tag") !== "noindex, nofollow") throw new Error(`after Revoke: ${gone.status}`);
    await again.getByRole("button", { name: "Done" }).click();
    await sv.admin("call", { method: "setPublicUrl", args: [null] });
  });

  await step("Activity shows who changed authority, and when, and an install from a file", async () => {
    await page.goto(`${web}/#/activity`);
    await page.getByText("Connected Claude Code").waitFor();
    await page.getByText(/Let Claude Code run/).first().waitFor();
    await page.locator("li", { hasText: "Installed from a file" }).locator(".pill.ver", { hasText: "v1" }).first().waitFor();
    await page.screenshot({ path: shot("activity"), fullPage: true });
  });

  await step("a hidden tab makes no requests: its refreshes wait, then go when it's shown, marked as refreshes", async () => {
    await page.goto(`${web}/#/`);
    await page.locator(".home-grid").waitFor();
    const seen: string[] = [];
    const watch = (r: { url(): string }) => r.url().includes("/api/") && seen.push(r.url());
    page.on("request", watch);
    await page.evaluate(() => {
      let hidden = true;
      Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
      (window as any).__show = () => ((hidden = false), document.dispatchEvent(new Event("visibilitychange")));
      document.dispatchEvent(new Event("visibilitychange"));
      // A page's own refresh, as Home's poll makes it.
      const kit = "/kit.js";
      void import(kit).then((k) => k.api("/capabilities", { refresh: true }));
    });
    await page.waitForTimeout(1500);
    if (seen.length) throw new Error(`a hidden tab asked for ${seen.join(", ")}`);
    const asked = page.waitForRequest((r: { url(): string }) => r.url().endsWith("/api/capabilities"));
    await page.evaluate(() => (window as any).__show());
    const r = await asked;
    if (r.headers()["x-hewn-refresh"] !== "1") throw new Error("a refresh without the x-hewn-refresh header");
    page.off("request", watch);
  });

  await step("a tool's screen whose session ran out: its next call gets a new one through the web client and goes through, with no reload; an open page doesn't ask for one by itself", async () => {
    // A counter whose screen doesn't call by itself (it only calls when told to here), so each check starts from a
    // session that ran out.
    const dir = mkdtempSync(join(tmpdir(), "hewn-e2e-quiet-"));
    cpSync(join(FIX, "ui-counter"), dir, { recursive: true });
    editJson(join(dir, "app.json"), (m) => ((m.id = "quiet-counter"), (m.name = "Quiet Counter")));
    writeFileSync(join(dir, "ui", "index.html"), readFileSync(join(dir, "ui", "index.html"), "utf8").replace('call("get").then(show);', ""));
    const installed = await sv.admin("install", { name: "Quiet Counter", purpose: "Counts", dir, wait: true });
    if (installed.status !== "promoted") throw new Error(installed.log?.join("\n"));
    try {
      await page.goto(`${web}/#/app/quiet-counter`);
      await page.locator("iframe.app-frame").waitFor();
      let frame: any;
      for (let i = 0; i < 50 && !(frame = page.frames().find((f: { url(): string }) => /\/apps\/quiet-counter\/~/.test(f.url()))); i++) await page.waitForTimeout(100);
      if (!frame) throw new Error("no frame for the tool's screen");
      await frame.waitForLoadState();
      const seen: { what: string; refresh: boolean }[] = [];
      const session = /^POST \/(api\/capabilities\/quiet-counter\/(open|renew)|apps\/quiet-counter\/~[^/]+\/api\/session)$/;
      const watch = (r: { url(): string; method(): string; headers(): Record<string, string> }) => {
        const what = `${r.method()} ${new URL(r.url()).pathname}`;
        if (session.test(what)) seen.push({ what, refresh: r.headers()["x-hewn-refresh"] === "1" });
      };
      const count = (end: string) => seen.filter((x) => x.what.endsWith(end)).length;
      page.on("request", watch);
      await page.waitForTimeout(2000);
      if (seen.length) throw new Error(`an open page asked by itself: ${seen.map((x) => x.what).join(", ")}`);
      await page.evaluate(() => ((window as any).__stayed = true));
      /** As after its 5 minutes: the page holds a session Hewn no longer knows (it reloads itself here, quietly). */
      const ranOut = async () => {
        await frame.evaluate(() => {
          window.name = window.name.replace(/[^:]+$/, "ran-out");
          location.reload();
        });
        await frame.waitForLoadState();
        // Past the web client's least gap between two renewals.
        await page.waitForTimeout(3100);
        seen.length = 0;
      };
      const inFrame = (body: string) => frame.evaluate((b: string) => fetch("/api/invoke", { method: "POST", headers: { "content-type": "application/json" }, body: b }).then((r) => r.status), body);
      const get = JSON.stringify({ operation: "get", input: {} });
      // Three calls at once: one renewal, one exchange, all three go through.
      await ranOut();
      const statuses = await frame.evaluate((b: string) => Promise.all([1, 2, 3].map(() => fetch("/api/invoke", { method: "POST", headers: { "content-type": "application/json" }, body: b }).then((r) => r.status))), get);
      if (statuses.join() !== "200,200,200") throw new Error(`calls at once: ${statuses}`);
      if (count("/renew") !== 1 || count("/api/session") !== 1 || !seen.find((x) => x.what.endsWith("/renew"))?.refresh) throw new Error(`renewals: ${JSON.stringify(seen)}`);
      if (count("/open")) throw new Error("a renewal used the frame's way in (a ticket for /auth)");
      // A Request with a body is sent again with it: the count goes up once.
      await ranOut();
      const before = (await sv.admin("invoke", { capabilityId: "quiet-counter", operation: "get", input: {} })).result.count as number;
      const inc = await frame.evaluate(() => fetch(new Request("/api/invoke", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ operation: "increment", input: {} }) })).then((r) => r.status));
      const after = (await sv.admin("invoke", { capabilityId: "quiet-counter", operation: "get", input: {} })).result.count as number;
      if (inc !== 200 || after !== before + 1) throw new Error(`a Request's body sent again: ${inc}, ${before} → ${after}`);
      // Hidden, it waits to be shown before it asks.
      await ranOut();
      await frame.evaluate(() => {
        let hidden = true;
        Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
        (window as any).__show = () => ((hidden = false), document.dispatchEvent(new Event("visibilitychange")));
        (window as any).__waiting = fetch("/api/invoke", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ operation: "get", input: {} }) }).then((r) => r.status);
      });
      await page.waitForTimeout(1500);
      if (count("/renew")) throw new Error("a hidden page asked for a renewal");
      const shownStatus = await frame.evaluate(() => ((window as any).__show(), (window as any).__waiting));
      if (shownStatus !== 200 || count("/renew") !== 1) throw new Error(`shown: ${shownStatus}, ${JSON.stringify(seen)}`);
      // No answer within 10 s: the 401 stands, and the page goes on.
      await ranOut();
      const hang = /\/api\/capabilities\/quiet-counter\/renew$/;
      await page.route(hang, () => {});
      try {
        const t0 = Date.now();
        const status = await inFrame(get);
        if (status !== 401 || Date.now() - t0 < 9000) throw new Error(`unanswered renewal: ${status} after ${Date.now() - t0} ms`);
      } finally {
        await page.unroute(hang);
      }
      // Only the tool's own frame is answered, and only it gets the answer: not a frame inside it, which hears nothing.
      await ranOut();
      await frame.evaluate(() => {
        const inner = document.createElement("iframe");
        inner.srcdoc = "<p>inner</p>";
        document.body.append(inner);
      });
      let nested: any;
      for (let i = 0; i < 50 && !(nested = frame.childFrames()[0]); i++) await page.waitForTimeout(100);
      if (!nested) throw new Error("no frame inside the tool's");
      await nested.waitForLoadState();
      await nested.evaluate(() => {
        (window as any).__heard = [];
        addEventListener("message", (e) => (window as any).__heard.push(e.data));
        window.top!.postMessage({ hewn: 1, type: "session" }, "*");
      });
      await page.waitForTimeout(1500);
      if (count("/renew")) throw new Error(`a frame inside the tool's was answered: ${JSON.stringify(seen)}`);
      if ((await inFrame(get)) !== 200 || count("/renew") !== 1) throw new Error(`the tool's own renewal: ${JSON.stringify(seen)}`);
      const heard = await nested.evaluate(() => (window as any).__heard);
      if (heard.length) throw new Error(`the frame inside heard ${JSON.stringify(heard)}`);
      await frame.evaluate(() => document.querySelector("iframe")?.remove());
      // A message naming another tool still gets this tool's renewal.
      await page.waitForTimeout(3100);
      seen.length = 0;
      await frame.evaluate(() => window.parent.postMessage({ hewn: 1, type: "session", capabilityId: "running-log", id: "running-log" }, "*"));
      for (let i = 0; i < 50 && !seen.length; i++) await page.waitForTimeout(100);
      if (seen.length !== 1 || seen[0].what !== "POST /api/capabilities/quiet-counter/renew") throw new Error(`asked for ${JSON.stringify(seen)}`);
      // A page the frame was sent to that isn't the screen (the web client's frame-src keeps it on Hewn's /apps/, /tools/ until
      // 0.6.0, and /try/ pages: here one without the key) can ask too, and what it gets opens nothing without the tool's key.
      await page.waitForTimeout(3100);
      const elsewhere = `${web}/apps/quiet-counter/auth?ticket=not-one`;
      await frame.evaluate((u: string) => (location.href = u), elsewhere);
      await frame.waitForURL(elsewhere);
      const got = await frame.evaluate(
        () =>
          new Promise((resolve) => {
            addEventListener("message", (e) => e.data?.type === "session" && resolve(e.data.ticket));
            window.parent.postMessage({ hewn: 1, type: "session" }, "*");
            setTimeout(() => resolve("none"), 5000);
          }),
      );
      if (typeof got !== "string" || got === "none") throw new Error(`the page elsewhere got ${JSON.stringify(got)}`);
      const opened = await page.evaluate((t: string) => fetch(`/apps/quiet-counter/auth?ticket=${t}`).then(async (r) => [r.status, await r.text()]), got);
      if (opened[0] !== 401 || /hewn_session|~/.test(String(opened[1]))) throw new Error(`a renewal opened /auth: ${JSON.stringify(opened).slice(0, 200)}`);
      page.off("request", watch);
      if (!(await page.evaluate(() => (window as any).__stayed))) throw new Error("the web client's page reloaded");
      // Asked twice while one renewal runs (the frame reloaded meanwhile, say): both get its answer, neither waits it out.
      await page.reload();
      frame = undefined;
      for (let i = 0; i < 50 && !(frame = page.frames().find((f: { url(): string }) => /\/apps\/quiet-counter\/~/.test(f.url()))); i++) await page.waitForTimeout(100);
      await frame.waitForLoadState();
      const slow = /\/api\/capabilities\/quiet-counter\/renew$/;
      await page.route(slow, async (route: any) => (await new Promise((r) => setTimeout(r, 1500)), route.continue()));
      try {
        const answers = await frame.evaluate(
          () =>
            new Promise((resolve) => {
              const t0 = Date.now();
              const got: [number, boolean][] = [];
              addEventListener("message", (e) => e.data?.type === "session" && got.push([Date.now() - t0, typeof e.data.ticket === "string"]) && got.length === 2 && resolve(got));
              window.parent.postMessage({ hewn: 1, type: "session" }, "*");
              setTimeout(() => window.parent.postMessage({ hewn: 1, type: "session" }, "*"), 300);
              setTimeout(() => resolve(got), 8000);
            }),
        );
        if ((answers as [number, boolean][]).length !== 2 || (answers as [number, boolean][]).some(([ms, ok]) => !ok || ms > 4000)) throw new Error(`two asks during one renewal: ${JSON.stringify(answers)}`);
      } finally {
        await page.unroute(slow);
      }
      // A page from before an update renews nothing, and offers the reload once, however often its screen asks.
      const ctx = await browser.newContext({ viewport: { width: 1000, height: 900 } });
      await ctx.addCookies(await page.context().cookies());
      const old = await ctx.newPage();
      try {
        let updated = false;
        await old.route(`${web}/api/**`, async (r: any) => {
          const res = await sendOn(r);
          await r.fulfill({ response: res, headers: { ...res.headers(), ...(updated ? { "x-hewn-web": "0123456789abcdef" } : {}) } });
        });
        await old.goto(`${web}/#/app/quiet-counter`);
        let f: any;
        for (let i = 0; i < 50 && !(f = old.frames().find((x: { url(): string }) => /\/apps\/quiet-counter\/~/.test(x.url()))); i++) await old.waitForTimeout(100);
        await f.waitForLoadState();
        updated = true;
        await old.evaluate(async () => {
          const kit = "/kit.js";
          await (await import(kit)).api("/capabilities");
        });
        const replies = await f.evaluate(
          () =>
            new Promise((resolve) => {
              const got: unknown[] = [];
              addEventListener("message", (e) => e.data?.type === "session" && got.push(e.data.ticket) && got.length === 3 && resolve(got));
              for (let i = 0; i < 3; i++) setTimeout(() => window.parent.postMessage({ hewn: 1, type: "session" }, "*"), i * 200);
              setTimeout(() => resolve(got), 5000);
            }),
        );
        if (JSON.stringify(replies) !== "[null,null,null]") throw new Error(`an outdated page answered ${JSON.stringify(replies)}`);
        const toasts = await old.locator(".toast", { hasText: "was updated" }).count();
        if (toasts !== 1) throw new Error(`${toasts} "was updated" toasts, not 1`);
      } finally {
        await ctx.close();
      }
    } finally {
      await page.evaluate(() => fetch("/api/capabilities/quiet-counter", { method: "DELETE", headers: { "x-hewn-ui": "1" } })).catch(() => {});
      rmSync(dir, { recursive: true, force: true });
    }
  });

  await step("a page from before an update stops its own refreshes: it says Hewn was updated, with Reload; the owner's own requests still go, and Reload brings the refreshes back", async () => {
    // A page of its own, signed in, for its fake clock.
    const ctx = await browser.newContext({ viewport: { width: 1000, height: 900 } });
    await ctx.addCookies(await page.context().cookies());
    const p = await ctx.newPage();
    try {
      // Hewn updated under the page: the same server, answering with another web build.
      let updated = false;
      await p.route("**/api/**", async (r: any) => {
        const res = await sendOn(r);
        await r.fulfill({ response: res, headers: { ...res.headers(), ...(updated ? { "x-hewn-web": "0123456789abcdef" } : {}) } });
      });
      const refreshes: string[] = [];
      const owners: string[] = [];
      p.on("request", (r: { url(): string; headers(): Record<string, string> }) => r.url().includes("/api/") && (r.headers()["x-hewn-refresh"] === "1" ? refreshes : owners).push(r.url()));
      await p.clock.install();
      await p.goto(`${web}/#/`);
      await p.locator(".home-grid").waitFor();
      const run = async (ms: number) => {
        for (let t = 0; t < ms; t += 5000) await p.clock.runFor(5000), await p.waitForTimeout(100);
      };
      await run(60_000);
      if (!refreshes.length) throw new Error("no refreshes on Home before the update");
      // The update lands while the tab is hidden and a poll waits for it to be shown: that poll never goes, and
      // the owner's own look at the tools doesn't wait on it.
      await p.evaluate(async () => {
        let hidden = true;
        Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
        Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
        (window as any).__show = () => ((hidden = false), document.dispatchEvent(new Event("visibilitychange")));
        document.dispatchEvent(new Event("visibilitychange"));
        const kit = "/kit.js";
        const k = await import(kit);
        k.invalidateCaps();
        void k.caps(true, { poll: true });
      });
      updated = true;
      await p.evaluate(async () => {
        const kit = "/kit.js";
        const k = await import(kit);
        await k.api("/settings");
        (window as any).__show();
      });
      refreshes.length = 0;
      // (The page's clock is fake: the wait is real, outside it.)
      await p.evaluate(async () => {
        const kit = "/kit.js";
        const k = await import(kit);
        void k.caps().then((m: Map<string, unknown>) => ((window as any).__looked = m.size));
      });
      await p.waitForTimeout(2000);
      if (typeof (await p.evaluate(() => (window as any).__looked)) !== "number") throw new Error("the owner's own look at the tools waited on a poll that never goes");
      await run(30_000);
      const toast = p.locator(".toast", { hasText: "Hewn was updated" });
      await toast.waitFor({ timeout: 5000 });
      if ((await toast.getByRole("button").allInnerTexts()).join() !== "Reload") throw new Error("the toast's only action isn't Reload");
      refreshes.length = 0;
      await run(180_000);
      if (refreshes.length) throw new Error(`an outdated page refreshed itself: ${refreshes.join(", ")}`);
      if ((await toast.count()) !== 1) throw new Error("the toast went away, or came again");
      // The owner's own requests still go: open Activity.
      owners.length = 0;
      await p.goto(`${web}/#/activity`);
      await p.getByText("Activity").first().waitFor();
      if (!owners.length) throw new Error("the owner's own request didn't go");
      await run(60_000);
      if (refreshes.length) throw new Error(`Activity, outdated, refreshed itself: ${refreshes.join(", ")}`);
      // Opening the Inbox is the owner's: it goes.
      owners.length = 0;
      await p.getByRole("button", { name: /^Inbox/ }).click();
      await p.waitForTimeout(500);
      if (!owners.some((u) => u.includes("/api/inbox"))) throw new Error("opening the Inbox didn't ask for it");
      await p.keyboard.press("Escape");
      await p.screenshot({ path: shot("stale-tab") });
      updated = false;
      await toast.getByRole("button", { name: "Reload" }).click();
      await p.waitForLoadState();
      for (let i = 0; i < 12 && !refreshes.length; i++) await run(5000);
      if (!refreshes.length) throw new Error("no refreshes after Reload");
      if (await p.locator(".toast", { hasText: "Hewn was updated" }).count()) throw new Error("the toast is still there after Reload");
    } finally {
      await ctx.close();
    }
  });

  await step("Home redrawn by its own poll (a tool added elsewhere) makes the page's own requests only: none counts as the owner's activity", async () => {
    const ctx = await browser.newContext({ viewport: { width: 1000, height: 900 } });
    await ctx.addCookies(await page.context().cookies());
    const p = await ctx.newPage();
    try {
      // The owner's requests: an API request without the refresh header, but for what the server leaves out itself
      // (surface/index.ts's PAGE_OWN_FETCHES: a build's events, a tool's or a build's icon).
      const PAGE_OWN_FETCHES = /^\/api\/(builds\/[^/]+\/events|(capabilities|builds)\/[^/]+\/icon)$/;
      const owners: string[] = [];
      p.on("request", (r: { url(): string; method(): string; headers(): Record<string, string> }) => {
        const path = new URL(r.url()).pathname;
        if (path.startsWith("/api/") && r.headers()["x-hewn-refresh"] !== "1" && !PAGE_OWN_FETCHES.test(path)) owners.push(`${r.method()} ${path}`);
      });
      await p.clock.install();
      await p.goto(`${web}/#/`);
      await p.locator(".home-grid").waitFor();
      await p.waitForTimeout(1000);
      owners.length = 0;
      // A tool added elsewhere (an agent's, the CLI's): Home's next poll sees it and redraws.
      const added = await sv.admin("install", { name: "Probe", purpose: "Probes", dir: join(FIX, "probe"), wait: true });
      if (added.status !== "promoted") throw new Error(added.log.join("\n"));
      for (let t = 0; t < 70_000; t += 5000) await p.clock.runFor(5000), await p.waitForTimeout(100);
      await p.locator(".home-grid .tile", { hasText: "Probe" }).first().waitFor({ timeout: 5000 });
      if (owners.length) throw new Error(`Home's own redraw asked as the owner: ${owners.join(", ")}`);
      // The other way round: a redraw the owner causes (Edit Home, Done) asks as the owner.
      await p.keyboard.press("e");
      await p.getByRole("button", { name: "Done" }).click();
      await p.waitForTimeout(1000);
      if (!owners.includes("GET /api/home")) throw new Error(`the owner's redraw didn't ask as the owner: ${owners.join(", ")}`);
    } finally {
      // Gone again: the steps after this one see the tools they did before it.
      await p.evaluate(() => fetch("/api/capabilities/probe", { method: "DELETE", headers: { "x-hewn-ui": "1" } })).catch(() => {});
      await ctx.close();
    }
  });

  await step("Home's question answered once the owner has gone on: a tool list that changed meanwhile doesn't draw Home over the page they went to", async () => {
    // A tool to take away again, shown on Home.
    const dir = mkdtempSync(join(tmpdir(), "hewn-e2e-late-"));
    cpSync(join(FIX, "widget-counter"), dir, { recursive: true });
    editJson(join(dir, "app.json"), (m) => Object.assign(m, { id: "late-counter", name: "Late Counter" }));
    const added = await sv.admin("install", { name: "Late Counter", purpose: "Leaves late", dir, wait: true });
    rmSync(dir, { recursive: true, force: true });
    if (added.status !== "promoted") throw new Error(added.log?.join("\n"));
    await page.goto(`${web}/#/`);
    await page.locator('main.home .home-grid .tile[data-id="late-counter"]').waitFor();
    // The page's requests through a gate, so the order is the one that went wrong: Home's question is on its way, the
    // owner goes on, the page they go to is still loading (it keeps Home on screen meanwhile), and only then the answer
    // lands, saying the tool list changed. Home used to rebuild itself there, over the next page.
    await page.evaluate(() => {
      const w = window as any;
      const real = (w.__fetch = window.fetch.bind(window));
      w.__question = [];
      w.__rest = [];
      w.__holdRest = false;
      window.fetch = (input: any, init?: any) => {
        const url = String(typeof input === "string" ? input : input.url);
        if (url.includes("/api/home/changes")) return new Promise((done) => w.__question.push(() => done(real(input, init))));
        if (w.__holdRest && !url.includes("/api/home") && !url.includes("/api/capabilities")) return new Promise((done) => w.__rest.push(() => done(real(input, init))));
        return real(input, init);
      };
    });
    try {
      await page.waitForFunction(() => (window as any).__question.length > 0, null, { timeout: 10_000 });
      const gone = await page.evaluate(() => (window as any).__fetch("/api/capabilities/late-counter", { method: "DELETE", headers: { "x-hewn-ui": "1", "content-type": "application/json" }, body: JSON.stringify({ confirm: "late-counter" }) }).then((r: Response) => r.status));
      if (gone !== 200) throw new Error(`the tool wasn't deleted: ${gone}`);
      const before = await homeDraws();
      await page.evaluate(async () => {
        const w = window as any;
        w.__holdRest = true;
        const hopped = new Promise((done) => addEventListener("hashchange", done, { once: true }));
        location.hash = "#/settings/about";
        await hopped;
        await new Promise((done) => setTimeout(done, 0));
        for (const ask of w.__question.splice(0)) ask();
      });
      // Time for the answer and what Home read after it (the tool list, Home's layout); the next page still waits.
      await page.waitForTimeout(400);
      if (!(await page.evaluate(() => (window as any).__rest.length))) throw new Error("the page gone to asked for nothing: it wasn't loading while Home's answer landed");
      await page.evaluate(() => {
        const w = window as any;
        w.__holdRest = false;
        for (const go of w.__rest.splice(0)) go();
      });
      await page.locator("main.settings-layout:not([aria-busy])").waitFor({ timeout: 10_000 });
      const drawn = (await homeDraws()) - before;
      if (drawn || (await page.locator("main.home").count())) throw new Error(`Home was drawn ${drawn} times over Settings by its own question's answer`);
    } finally {
      await page.evaluate(() => {
        const w = window as any;
        if (!w.__fetch) return;
        window.fetch = w.__fetch;
        for (const go of [...w.__question.splice(0), ...w.__rest.splice(0)]) go();
        delete w.__fetch;
      });
      await page.evaluate(() => fetch("/api/capabilities/late-counter", { method: "DELETE", headers: { "x-hewn-ui": "1", "content-type": "application/json" }, body: JSON.stringify({ confirm: "late-counter" }) })).catch(() => {});
      await page.goto(`${web}/#/`);
      await page.locator("main.home .home-grid").waitFor();
    }
  });

  await step("Home: Done in edit mode and straight on to Settings before the layout is saved: Home isn't drawn over Settings (hewn #335)", async () => {
    await page.goto(`${web}/#/`);
    await page.locator("main.home .home-grid").waitFor();
    // Home's layout save waits at the network until let go; the owner goes on to Settings meanwhile.
    let letGo!: () => void;
    const held = new Promise<void>((go) => (letGo = go));
    let holding = false;
    await page.route("**/api/home/layout", async (r: any) => {
      if (r.request().method() === "PUT" && !holding) (holding = true), await held;
      await r.continue();
    });
    try {
      await page.keyboard.press("e");
      await page.getByRole("button", { name: "Done" }).click();
      for (let i = 0; i < 50 && !holding; i++) await page.waitForTimeout(50);
      if (!holding) throw new Error("Home's layout save never reached the network");
      await page.goto(`${web}/#/settings`);
      await page.locator("main.settings-layout").waitFor();
      const before = await homeDraws();
      const saved = page.waitForResponse((r: any) => new URL(r.url()).pathname === "/api/home/layout" && r.request().method() === "PUT");
      letGo();
      await saved;
      await page.waitForTimeout(500);
      // Home's redraw after its save is for Home only while it's shown: home() would run Settings' leave handlers and
      // draw Home at Settings' address.
      const drawn = (await homeDraws()) - before;
      if (drawn) throw new Error(`Home was drawn ${drawn} time(s) over Settings once its layout was saved`);
      if (!(await page.locator("main.settings-layout").count())) throw new Error("Settings isn't shown once Home's layout was saved");
    } finally {
      letGo();
      await page.unroute("**/api/home/layout");
      await page.goto(`${web}/#/`);
    }
  });

  await step("an open Home redraws a tool's widgets within a few seconds of a write to it, not of a read or another tool's write; it asks nothing while hidden, a failed question waits for the next tick, and the widget's timer still fires; a tool added while a menu is open waits for it to close (#251); its button makes one request and redraws it, and a destructive one asks first (#252); set to stop when untouched, it stops and Refresh catches up (#276)", async () => {
    // ui-counter may be here already (an earlier step's): only what this step installs goes at its end.
    const installed: string[] = [];
    for (const [name, dir] of [["Widget Counter", "widget-counter"], ["UI Counter", "ui-counter"]]) {
      if ((await page.evaluate((id: string) => fetch(`/api/capabilities/${id}`, { headers: { "x-hewn-ui": "1" } }).then((r) => r.status), dir)) === 200) continue;
      const b = await sv.admin("install", { name, purpose: "Counts", dir: join(FIX, dir), wait: true });
      if (b.status !== "promoted") throw new Error(b.log.join("\n"));
      installed.push(dir);
    }
    const call = (id: string, operation: string) => page.evaluate(([id, operation]: string[]) => fetch(`/api/capabilities/${id}/invoke`, { method: "POST", headers: { "x-hewn-ui": "1", "content-type": "application/json" }, body: JSON.stringify({ operation, input: {} }) }).then((r) => r.status), [id, operation]);
    await page.evaluate(() => fetch("/api/home/widgets", { method: "POST", headers: { "x-hewn-ui": "1", "content-type": "application/json" }, body: JSON.stringify({ id: "widget-counter", widget: "count", size: "small" }) }));
    const ctx = await browser.newContext({ viewport: { width: 1000, height: 900 } });
    await ctx.addCookies(await page.context().cookies());
    const p = await ctx.newPage();
    try {
      const asked: string[] = [];
      p.on("request", (r: { url(): string; headers(): Record<string, string> }) => {
        const path = new URL(r.url()).pathname;
        if (path === "/api/home/changes" || /^\/api\/home\/widgets\/[^/]+\/refresh$/.test(path)) asked.push(path.endsWith("/refresh") ? "refresh" : r.headers()["x-hewn-refresh"] === "1" ? "changes" : "changes (not marked as a refresh)");
      });
      await p.clock.install();
      await p.goto(`${web}/#/`);
      const value = p.locator('.tile-widget[aria-label="Count, Widget Counter widget"] .jw');
      await value.waitFor();
      // Its first refresh (no view cached yet), then quiet.
      await p.clock.runFor(1000);
      await p.waitForTimeout(500);
      const ticks = async (n: number) => {
        for (let i = 0; i < n; i++) await p.clock.runFor(3000), await p.waitForTimeout(150);
      };
      const shows = async (n: number) => {
        for (let i = 0; i < 20 && !(await value.innerText()).includes(String(n)); i++) await ticks(1);
        if (!(await value.innerText()).includes(String(n))) throw new Error(`the widget still shows ${await value.innerText()}, not ${n}`);
      };
      asked.length = 0;
      // A write made elsewhere: within a tick or two.
      if ((await call("widget-counter", "increment")) !== 200) throw new Error("increment failed");
      await ticks(2);
      await shows(1);
      if (asked.filter((a) => a === "refresh").length !== 1) throw new Error(`one write, ${asked.filter((a) => a === "refresh").length} redraws`);
      if (asked.includes("changes (not marked as a refresh)")) throw new Error("Home's question isn't marked as the page's own refresh");
      // A read, and another tool's write: no redraw.
      asked.length = 0;
      if ((await call("widget-counter", "widget_count")) !== 200 || (await call("ui-counter", "increment")) !== 200) throw new Error("a call failed");
      await ticks(3);
      if (asked.includes("refresh")) throw new Error(`a read or another tool's write redrew the widget: ${asked.join(", ")}`);
      if (!asked.includes("changes")) throw new Error("Home didn't ask");
      // Hidden: nothing goes; shown, the question goes and the widget catches up.
      await p.evaluate(() => {
        let hidden = true;
        Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
        Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
        (window as any).__show = () => ((hidden = false), document.dispatchEvent(new Event("visibilitychange")));
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await ticks(1);
      asked.length = 0;
      if ((await call("widget-counter", "increment")) !== 200) throw new Error("increment failed");
      await ticks(4);
      if (asked.length) throw new Error(`a hidden Home asked: ${asked.join(", ")}`);
      await p.evaluate(() => (window as any).__show());
      await shows(2);
      // A question that fails waits for the next tick: at most one a tick.
      await p.route("**/api/home/changes*", (r: any) => r.abort());
      await ticks(1);
      asked.length = 0;
      await ticks(5);
      const failedAsks = asked.filter((a) => a === "changes").length;
      if (failedAsks < 1 || failedAsks > 5) throw new Error(`${failedAsks} questions in 5 ticks while they fail`);
      await p.unroute("**/api/home/changes*");
      // The widget's own timer (15 minutes for this one) fires with no change.
      await ticks(1);
      asked.length = 0;
      await p.clock.runFor(15 * 60_000);
      await p.waitForTimeout(500);
      if (!asked.includes("refresh")) throw new Error(`no timed refresh after 15 minutes: ${asked.join(", ")}`);
      // An answer that says Hewn started again since (no tools named): every widget redraws, once.
      await ticks(1);
      let restarted = false;
      await p.route("**/api/home/changes*", async (r: any) => {
        if (restarted) return r.fallback();
        restarted = true;
        const real = await (await sendOn(r)).json();
        await r.fulfill({ json: { ...real, list: false, tools: null } });
      });
      asked.length = 0;
      await ticks(4);
      await p.unroute("**/api/home/changes*");
      if (asked.filter((a) => a === "refresh").length !== 1) throw new Error(`after a restart's answer: ${asked.join(", ")}`);
      // A refresh that gets no answer counts as done for the change it was sent for: the next tick doesn't send it again.
      let dropped = 0;
      await p.route("**/api/home/widgets/*/refresh", (r: any) => (dropped++ ? r.fallback() : r.abort()));
      asked.length = 0;
      if ((await call("widget-counter", "increment")) !== 200) throw new Error("increment failed");
      await ticks(4);
      await p.unroute("**/api/home/widgets/*/refresh");
      if (dropped !== 1 || asked.filter((a) => a === "refresh").length !== 1) throw new Error(`a refresh that got no answer went ${asked.filter((a) => a === "refresh").length} times`);
      // While a tool builds, its tile fills in from the list on every tick: what it shows (the builder's icon) can change
      // between two of the build's steps.
      let release!: () => void;
      hold = new Promise<void>((r) => (release = r));
      let buildLists = 0;
      const onBuildList = (r: { url(): string; method(): string }) => void (new URL(r.url()).pathname === "/api/capabilities" && r.method() === "GET" && buildLists++);
      const rl = await page.evaluate(async () => ((await (await fetch("/api/capabilities", { headers: { "x-hewn-ui": "1" } })).json()) as { id: string; name: string }[]).find((c) => c.name === "Reading List")!.id);
      const change = await page.evaluate(async (id: string) => (await fetch(`/api/capabilities/${id}/modify`, { method: "POST", headers: { "x-hewn-ui": "1", "content-type": "application/json" }, body: JSON.stringify({ request: "Add a line" }) })).json(), rl);
      try {
        await ticks(2);
        p.on("request", onBuildList);
        await ticks(4);
        p.off("request", onBuildList);
        if (buildLists < 3) throw new Error(`the list was read ${buildLists} times in 4 ticks while a tool built`);
      } finally {
        release();
        hold = Promise.resolve();
        for (let i = 0; i < 60; i++) {
          const st = await page.evaluate(async (id: string) => (await (await fetch(`/api/builds/${id}`, { headers: { "x-hewn-ui": "1" } })).json()).status, change.buildId);
          if (!["waiting", "open", "building", "validating"].includes(st)) break;
          await page.waitForTimeout(500);
        }
      }
      await ticks(2);
      // A tool added while Home is busy (a tile's menu open): no rebuild, and the list is read once, not every tick;
      // once the menu closes, Home rebuilds on its next tick.
      // Marked on New's tile, which each drawing makes anew (the grid itself stays: smoke 0.4.17 #15).
      await p.evaluate(() => document.querySelector('.home-grid > a[href="#/new"]')!.setAttribute("data-e2e", "before"));
      await p.locator(".home-grid .tile", { hasText: "Widget Counter" }).first().click({ button: "right" });
      await p.locator(".menu.context").waitFor();
      let lists = 0;
      const onList = (r: { url(): string; method(): string }) => void (new URL(r.url()).pathname === "/api/capabilities" && r.method() === "GET" && lists++);
      p.on("request", onList);
      try {
        const added = await sv.admin("install", { name: "Word Explainer", purpose: "Explains words", dir: join(FIX, "word-explainer"), wait: true });
        if (added.status !== "promoted") throw new Error(added.log.join("\n"));
        installed.push("word-explainer");
        await ticks(5);
        if (lists !== 1) throw new Error(`a busy Home read the list ${lists} times in 5 ticks`);
        if (!(await p.locator('.home-grid > [data-e2e="before"]').count())) throw new Error("Home rebuilt while a menu was open");
        await p.keyboard.press("Escape");
        await ticks(2);
        await p.locator(".home-grid .tile", { hasText: "Word Explainer" }).first().waitFor({ timeout: 5000 });
        if (await p.locator('.home-grid > [data-e2e="before"]').count()) throw new Error("Home didn't rebuild once the menu closed");
      } finally {
        p.off("request", onList);
      }
      // Its button (#252): one request, and the widget redraws with its answer.
      const before = Number((await value.innerText()).match(/\d+/)?.[0]);
      const sent: string[] = [];
      // The page's own polls (Home's question, the Inbox's) say so (x-hewn-refresh) and may land meanwhile: they aren't
      // the press's. A widget's refresh still counts, its own included: the press is the one redraw it gets.
      const onRequest = (r: { url(): string; method(): string; headers(): Record<string, string> }) => {
        const path = new URL(r.url()).pathname;
        if (path.startsWith("/api/") && (r.headers()["x-hewn-refresh"] !== "1" || /^\/api\/home\/widgets\/[^/]+\/refresh$/.test(path))) sent.push(`${r.method()} ${path}`);
      };
      p.on("request", onRequest);
      await p.locator(".tile-widget").getByRole("button", { name: "Add one" }).click();
      await shows(before + 1);
      p.off("request", onRequest);
      if (sent.length !== 1 || !/^POST \/api\/home\/widgets\/[^/]+\/press$/.test(sent[0])) throw new Error(`a press made ${sent.join(", ")}`);
      // A destructive button asks first: Cancel runs nothing, the button's own label runs it and the widget redraws.
      const danger = mkdtempSync(join(tmpdir(), "hewn-e2e-danger-"));
      cpSync(join(FIX, "widget-counter"), danger, { recursive: true });
      editJson(join(danger, "app.json"), (m) => {
        m.id = "danger-counter";
        m.name = "Danger Counter";
        m.operations.find((o: { name: string }) => o.name === "increment").sideEffect = "destructive";
      });
      const dc = await sv.admin("install", { name: "Danger Counter", purpose: "Counts, destructively", dir: danger, wait: true });
      rmSync(danger, { recursive: true, force: true });
      if (dc.status !== "promoted") throw new Error(dc.log.join("\n"));
      installed.push("danger-counter");
      await page.evaluate(() => fetch("/api/home/widgets", { method: "POST", headers: { "x-hewn-ui": "1", "content-type": "application/json" }, body: JSON.stringify({ id: "danger-counter", widget: "count", size: "small" }) }));
      await p.reload();
      const dangerValue = p.locator('.tile-widget[aria-label="Count, Danger Counter widget"] .jw');
      await dangerValue.waitFor();
      await p.clock.runFor(1000);
      await p.waitForTimeout(500);
      const dangerCount = async () => Number((await dangerValue.innerText()).match(/\d+/)?.[0]);
      const at = await dangerCount();
      const dangerButton = p.locator('.tile-widget[aria-label="Count, Danger Counter widget"]').getByRole("button", { name: "Add one" });
      await dangerButton.click();
      const dialog = p.locator("dialog", { hasText: "Add one?" });
      await dialog.waitFor();
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await ticks(2);
      if ((await dangerCount()) !== at) throw new Error("Cancel ran the destructive operation");
      if (await dangerButton.isDisabled()) throw new Error("the button stayed off after Cancel");
      await dangerButton.click();
      await dialog.waitFor();
      await dialog.getByRole("button", { name: "Add one" }).click();
      for (let i = 0; i < 20 && (await dangerCount()) !== at + 1; i++) await ticks(1);
      if ((await dangerCount()) !== at + 1) throw new Error(`the destructive press didn't redraw: ${await dangerCount()}`);
      // Gone again, so the widget-counter's widget is the only one on Home.
      const gone = await page.evaluate(() => fetch("/api/capabilities/danger-counter", { method: "DELETE", headers: { "x-hewn-ui": "1", "content-type": "application/json" }, body: JSON.stringify({ confirm: "danger-counter" }) }).then((r) => r.status));
      if (gone !== 200) throw new Error(`deleting Danger Counter: ${gone}`);
      installed.splice(installed.indexOf("danger-counter"), 1);
      await p.reload();
      await value.waitFor();
      // Settings › General › Home keeps updating, set to 10 minutes (#276): input in the tab starts the count again; once
      // it runs out, Home makes no request of its own and offers Click to refresh, which lets them go and catches up.
      if ((await page.evaluate(() => fetch("/api/settings", { method: "PUT", headers: { "x-hewn-ui": "1", "content-type": "application/json" }, body: JSON.stringify({ homeIdleMinutes: 10 }) }).then((r) => r.status))) !== 200) throw new Error("the setting wasn't saved");
      try {
        await p.reload();
        await value.waitFor();
        const stopped = p.locator(".toast", { hasText: "Click to refresh" });
        await p.clock.runFor(6 * 60_000);
        await p.mouse.move(5, 5);
        await p.mouse.down();
        await p.mouse.up();
        await p.clock.runFor(6 * 60_000);
        await p.waitForTimeout(300);
        if (await stopped.count()) throw new Error("Home stopped though it was touched 6 minutes ago");
        await p.clock.runFor(5 * 60_000);
        await stopped.waitFor({ timeout: 5000 });
        const quiet: string[] = [];
        const onQuiet = (r: { url(): string; headers(): Record<string, string> }) => void (r.headers()["x-hewn-refresh"] === "1" && quiet.push(new URL(r.url()).pathname));
        p.on("request", onQuiet);
        const now = Number((await value.innerText()).match(/\d+/)?.[0]);
        if ((await call("widget-counter", "increment")) !== 200) throw new Error("increment failed");
        await p.clock.runFor(20 * 60_000);
        await p.waitForTimeout(500);
        p.off("request", onQuiet);
        if (quiet.length) throw new Error(`a Home that stopped still asked: ${quiet.join(", ")}`);
        await page.waitForTimeout(0);
        await stopped.getByRole("button", { name: "Click to refresh" }).click();
        await shows(now + 1);
        // A tab hidden for longer than that asks nothing, then catches up as it's shown: no toast.
        await p.evaluate(() => {
          let hidden = true;
          Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
          Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
          (window as any).__show = () => ((hidden = false), document.dispatchEvent(new Event("visibilitychange")));
          document.dispatchEvent(new Event("visibilitychange"));
        });
        if ((await call("widget-counter", "increment")) !== 200) throw new Error("increment failed");
        await p.clock.runFor(15 * 60_000);
        await p.waitForTimeout(300);
        if (await stopped.count()) throw new Error("a hidden Home said it stopped updating");
        await p.evaluate(() => (window as any).__show());
        await shows(now + 2);
        if (await stopped.count()) throw new Error("a Home shown again said it stopped updating");
        // Back on Home after longer than that on a tool's screen (its input never reaches the page): arriving is input.
        await p.goto(`${web}/#/app/ui-counter`);
        await p.locator("iframe").first().waitFor();
        await p.clock.runFor(12 * 60_000);
        await p.goBack();
        await value.waitFor();
        await ticks(3);
        if (await stopped.count()) throw new Error("Home said it stopped updating as soon as the owner came back to it");
        // A held Home: the owner's own request lets its refreshes go, and the toast goes with them.
        await p.clock.runFor(11 * 60_000);
        await stopped.waitFor({ timeout: 5000 });
        await p.evaluate(() => {
          const kit = "/kit.js";
          return import(kit).then((k) => k.api("/capabilities"));
        });
        await p.waitForTimeout(300);
        if (await stopped.count()) throw new Error("the toast stayed after the owner's own request");
      } finally {
        await page.evaluate(() => fetch("/api/settings", { method: "PUT", headers: { "x-hewn-ui": "1", "content-type": "application/json" }, body: JSON.stringify({ homeIdleMinutes: 0 }) }));
      }
    } finally {
      await ctx.close();
      // Gone again: the steps after this one see the tools they did before it.
      for (const id of installed) await page.evaluate((id: string) => fetch(`/api/capabilities/${id}`, { method: "DELETE", headers: { "x-hewn-ui": "1", "content-type": "application/json" }, body: JSON.stringify({ confirm: id }) }), id).catch(() => {});
    }
  });

  if (!real)
    await step("a build's page whose stream ends without done doesn't reconnect it; the page's tick opens it again after a minute and carries it to the end", async () => {
      let release!: () => void;
      hold = new Promise<void>((r) => (release = r));
      // A page of its own, signed in, for its fake clock.
      const ctx = await browser.newContext({ viewport: { width: 1000, height: 900 } });
      await ctx.addCookies(await page.context().cookies());
      const p = await ctx.newPage();
      try {
        await p.goto(`${web}/#/`);
        const id = await p.evaluate(async () => ((await (await fetch("/api/capabilities", { headers: { "x-hewn-ui": "1" } })).json()) as { id: string; name: string }[]).find((c) => c.name === "Reading List")!.id);
        const b = await p.evaluate(async (id: string) => (await fetch(`/api/capabilities/${id}/modify`, { method: "POST", headers: { "x-hewn-ui": "1", "content-type": "application/json" }, body: JSON.stringify({ request: "Add a line" }) })).json(), id);
        // As a proxy or a restart cuts it: one line, then the end, and a browser would retry in 200 ms. The second time,
        // the stream's own wait runs out first: "done" with the build still running.
        let n = 0;
        // Read through a function: TypeScript doesn't see the route's handler change it.
        const opened = () => n;
        const cut = 'retry: 200\nevent: line\ndata: "12:00:00 cut off"\n\n';
        await p.route("**/api/builds/*/events", (r: any) => (n++, r.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body: n === 2 ? `${cut}event: done\ndata: ${JSON.stringify({ ...b, status: "building" })}\n\n` : cut })));
        // The page's own clock, so a minute passes at once (the requests are real).
        await p.clock.install();
        await p.goto(`${web}/#/b/${b.buildId}`);
        await p.getByText("cut off").waitFor({ state: "attached" });
        await p.waitForTimeout(1500);
        if (opened() !== 1) throw new Error(`the events stream was opened ${opened()} times`);
        const run = async (ms: number) => {
          for (let t = 0; t < ms; t += 4000) await p.clock.runFor(4000), await p.waitForTimeout(100);
        };
        await run(48_000);
        if (opened() !== 1) throw new Error(`opened again within the minute (${opened()})`);
        await run(16_000);
        if (opened() !== 2) throw new Error(`not opened again once after a minute (${opened()})`);
        // The second one replays the log in place of the first.
        if ((await p.locator("pre", { hasText: "cut off" }).first().innerText()).split("cut off").length !== 2) throw new Error("the replayed log doubled");
        await run(48_000);
        if (opened() !== 2) throw new Error(`opened again within the minute after a done that wasn't the end (${opened()})`);
        await run(16_000);
        if (opened() !== 3) throw new Error(`not opened again after a done that wasn't the end (${opened()})`);
        release();
        for (let i = 0; i < 15 && !(await p.getByText(/is ready|v2/).count()); i++) await run(4000);
        await p.getByText(/is ready|v2/).first().waitFor({ timeout: 5000 });
        if (opened() !== 3) throw new Error(`the events stream was opened ${opened()} times`);
      } finally {
        release();
        hold = Promise.resolve();
        await ctx.close();
      }
    });

  await step("a failed change: Ask builder to fix opens the Change drawer with why it failed in the box, says what it fixes and starts nothing; closed unsent, the next Change is an ordinary one", async () => {
    failNext = true;
    const b = await sv.admin("modify", { capabilityId: "reading-list", request: "A change whose tests fail", wait: true });
    failNext = false;
    if (b.status !== "failed") throw new Error(`expected a failed build, got ${b.status}`);
    let sent = 0;
    // Anything that would start a build, or ask the intake: the intake, fix or retry, a new tool, a change.
    const count = (r: any) => void (/\/api\/(intake|builds\/[^/]+\/(fix|retry)|capabilities|capabilities\/[^/]+\/modify)$/.test(new URL(r.url()).pathname) && r.method() === "POST" && sent++);
    page.on("request", count);
    try {
      await page.goto(`${web}/#/b/${b.buildId}`);
      await page.getByRole("button", { name: "Ask builder to fix" }).click();
      await page.waitForURL(new RegExp(`#/(app|run)/reading-list\\?.*failed=${b.buildId}`));
      await page.waitForFunction(() => /Fix what made the last build fail/.test((document.querySelector(".drawer textarea") as HTMLTextAreaElement | null)?.value ?? ""));
      const text = await page.locator(".drawer textarea").first().inputValue();
      if (!/test cases failed|didn't pass/.test(text)) throw new Error(`the box: ${text}`);
      await page.locator(".drawer .held-context", { hasText: "failed change to" }).waitFor();
      await page.waitForTimeout(500);
      await page.screenshot({ path: shot("failed-fix") });
      if (sent) throw new Error(`${sent} request(s) to the intake or the build before Send`);
      const now = await page.evaluate(async (id: string) => (await (await fetch(`/api/builds/${id}`, { headers: { "x-hewn-ui": "1" } })).json()).retriedAs ?? null, b.buildId);
      if (now) throw new Error(`a build started: ${now}`);
      // Closed unsent: the next Change is an ordinary one.
      await page.locator(".drawer").getByRole("button", { name: "Close" }).click();
      await page.getByRole("button", { name: /^Change/ }).first().click();
      await page.locator(".drawer textarea").first().waitFor();
      if (await page.locator(".drawer .held-context").count()) throw new Error("the failed build's row came back");
      if ((await page.locator(".drawer textarea").first().inputValue()).trim()) throw new Error("the box kept the fix");
      if (/failed=/.test(page.url())) throw new Error(page.url());
      await page.locator(".drawer").getByRole("button", { name: "Close" }).click();
    } finally {
      page.off("request", count);
    }
    // Off the Inbox for the steps after.
    await page.evaluate(async (id: string) => fetch(`/api/builds/${id}/discard`, { method: "POST", headers: { "x-hewn-ui": "1" } }), b.buildId);
  });

  await step("Home: a tool whose last change failed has the red dot, and its tile opens that build, where the tool is a link; without a dot, the tile opens the tool", async () => {
    failNext = true;
    const b = await sv.admin("modify", { capabilityId: "reading-list", request: "A change whose tests fail", wait: true });
    failNext = false;
    if (b.status !== "failed") throw new Error(`expected a failed build, got ${b.status}`);
    try {
      const tile = page.locator(".tile", { has: page.locator(".tile-label", { hasText: "Reading List" }) });
      await page.goto(`${web}/#/`);
      await tile.and(page.locator('[aria-label$=", last build failed"]')).waitFor();
      await tile.click();
      await page.waitForURL(new RegExp(`#/b/${b.buildId}$`));
      // The tool, one click away, named with its glyph.
      const toolRef = page.locator(".build-head").getByRole("link", { name: "Reading List" });
      await toolRef.locator(".cap-ref .app-icon").waitFor();
      // The glyph stays with the first word: a long name wraps after that word, never right after the glyph (#820).
      if ((await toolRef.locator(".cap-ref-lead").evaluate((e: Element) => e.lastChild?.textContent))?.trim() !== "Reading" || !(await toolRef.locator(".cap-ref-lead > .app-icon").count())) throw new Error("the glyph isn't kept with the first word of the name");
      await toolRef.click();
      await page.waitForURL(/#\/run\/reading-list$/);
    } finally {
      await page.evaluate(async (id: string) => fetch(`/api/builds/${id}/discard`, { method: "POST", headers: { "x-hewn-ui": "1" } }), b.buildId);
    }
    // Discarded: no dot, and the tile opens the tool.
    await page.goto(`${web}/#/`);
    const tile = page.locator(".tile", { has: page.locator(".tile-label", { hasText: "Reading List" }) });
    await tile.and(page.locator('[aria-label="Reading List"]')).waitFor();
    await tile.click();
    await page.waitForURL(/#\/run\/reading-list$/);
  });

  await step("going on while a page is still loading takes you there: a tool's run page whose answer lands after the address has changed, and before the router hears of it, doesn't put its own address back (hewn #257)", async () => {
    await page.goto(`${web}/#/`);
    await page.locator("#app main.home").waitFor();
    // The page's own fetch, for the run page's two questions (the tool, and the tools): each answer is read whole
    // here, so what the page does with it takes no further turn, and the one about the tool waits to be let go.
    await page.evaluate((tool: string) => {
      const w = window as any;
      const real = window.fetch;
      const held = (w.hewnHeld = { real, arrived: false, listing: 0, release: () => {} });
      window.fetch = async (input: any, init?: any) => {
        const path = new URL(typeof input === "string" ? input : input.url, location.href).pathname;
        if (path !== tool && path !== "/api/capabilities") return real(input, init);
        if (path !== tool) held.listing++;
        try {
          const res = await real(input, init);
          const data = await res.json();
          if (path === tool) await new Promise<void>((go) => ((held.arrived = true), (held.release = go)));
          return { ok: res.ok, status: res.status, statusText: res.statusText, headers: res.headers, json: async () => data } as any;
        } finally {
          if (path !== tool) held.listing--;
        }
      };
    }, "/api/capabilities/reading-list");
    try {
      await page.goto(`${web}/#/run/reading-list`);
      // The run page waits for the one answer only: the tools are listed, and the tool's own answer is here, held.
      await page.waitForFunction(() => (window as any).hewnHeld.arrived && !(window as any).hewnHeld.listing);
      // In one turn of the page: the address goes Home (its hashchange comes a turn later), and the answer lands. The run
      // page, not yet left as far as it knows, draws; the router then hears of Home.
      await page.evaluate(() => ((location.hash = "#/"), (window as any).hewnHeld.release()));
      const home = await page.locator("#app main.home").waitFor({ timeout: 10_000 }).then(() => true, () => false);
      const at = new URL(page.url()).hash;
      if (!home || at !== "#/") throw new Error(`went Home while the run page was loading, and ended at ${at} on "${await page.evaluate(() => document.querySelector("#app main")?.className ?? "no page")}"`);
    } finally {
      // Nothing to put back if the page was loaded again meanwhile.
      await page.evaluate(() => {
        const w = window as any;
        if (!w.hewnHeld) return;
        window.fetch = w.hewnHeld.real;
        w.hewnHeld.release();
        delete w.hewnHeld;
      });
    }
  });

  await step("a failed build: Discard takes it off the Inbox; Activity keeps it, marked discarded", async () => {
    // A tool whose own tests fail: installed from a directory, it fails on its own (no builder to ask).
    const dir = mkdtempSync(join(tmpdir(), "hewn-e2e-broken-"));
    cpSync(join(FIX, "ui-counter"), dir, { recursive: true });
    editJson(join(dir, "app.json"), (m) => Object.assign(m, { id: "broken-counter", name: "Broken Counter" }));
    writeFileSync(join(dir, "tests/cases.json"), JSON.stringify([{ name: "never", operation: "get", input: {}, expect: { count: 99 } }]));
    const b = await sv.admin("install", { name: "Broken Counter", purpose: "Counts, wrongly", dir, wait: true });
    rmSync(dir, { recursive: true, force: true });
    if (b.status !== "failed") throw new Error(`expected a failed build, got ${b.status}`);
    const inInbox = () => page.evaluate(async (id: string) => ((await (await fetch("/api/inbox", { headers: { "x-hewn-ui": "1" } })).json()).needs as { buildId?: string }[]).some((n) => n.buildId === id), b.buildId);
    if (!(await inInbox())) throw new Error("the failed build isn't in the Inbox");
    await page.goto(`${web}/#/b/${b.buildId}`);
    await page.getByRole("button", { name: "Discard" }).click();
    await page.getByText("Discarded.", { exact: true }).waitFor();
    if (await inInbox()) throw new Error("still in the Inbox after Discard");
    await page.goto(`${web}/#/activity`);
    // A create that never installed goes by its id.
    await page.locator("li", { hasText: "broken-counter" }).filter({ hasText: "discarded" }).first().waitFor();
  });

  await step("New: Stop puts the message back with Stopped., which goes once the next one is sent", async () => {
    // The intake never answers here (no CLI runs): each turn waits until it's stopped.
    await page.route("**/api/intake", () => {});
    await page.goto(`${web}/#/new`);
    const box = page.getByRole("textbox", { name: "Message" });
    await box.fill("A tool to recall facts about me");
    await box.press("Enter");
    await page.getByRole("button", { name: "Stop" }).click();
    await page.getByText("Stopped.").waitFor();
    if ((await box.inputValue()) !== "A tool to recall facts about me") throw new Error(`box: ${await box.inputValue()}`);
    await box.press("Enter");
    await page.locator(".bubble.typing").waitFor();
    if (await page.getByText("Stopped.").count()) throw new Error("Stopped. still shown after sending again");
    // Stopped again: one note, not two.
    await page.getByRole("button", { name: "Stop" }).click();
    await page.getByText("Stopped.").waitFor();
    const notes = await page.getByText("Stopped.").count();
    if (notes !== 1) throw new Error(`${notes} Stopped. notes`);
    await page.unroute("**/api/intake");
  });
  await step("on a phone, an open tool's bar keeps ••• alone, which holds Change… (the drawer) and Share…, and the tool's name has the room (#116); Info's bar folds the same way (D8)", async () => {
    // What each tool bar shows (its items not hidden by the phone rule).
    const shown = () => page.locator(".tool-actions").first().locator(":scope > *").evaluateAll((els: Element[]) => els.filter((e) => getComputedStyle(e).display !== "none").map((e) => (e.textContent ?? "").trim()));
    // The bar is drawn, then drawn again once the tool's state arrives: what it shows once that has held for 300 ms.
    const settles = async (want: string, where: string) => {
      let last = "";
      let since = Date.now();
      for (const end = Date.now() + 5000; Date.now() < end; await page.waitForTimeout(50)) {
        const now = (await shown()).join("|");
        if (now !== last) (last = now), (since = Date.now());
        if (now === want && Date.now() - since >= 300) return;
      }
      throw new Error(`${where}: the bar shows ${last.split("|").join(", ")}, not ${want.split("|").join(", ")}`);
    };
    await page.goto(`${web}/#/run/reading-list`);
    await page.locator(".tool-actions").waitFor();
    await settles("Change…|Share…|•••", "desktop");
    await page.setViewportSize({ width: 390, height: 844 });
    try {
      await page.goto(`${web}/#/run/reading-list`);
      await page.locator(".tool-actions").first().getByRole("button", { name: "More" }).waitFor();
      await settles("•••", "phone");
      await page.locator(".tool-actions").first().getByRole("button", { name: "More" }).click();
      await page.getByRole("menuitem", { name: "Manage" }).waitFor({ timeout: 3000 });
      // •••'s Change opens the drawer, as the bar's did: the tool stays where it is (no new page).
      await page.locator(".with-drawer").evaluate((e: Element) => e.setAttribute("data-e2e", "same"));
      await page.getByRole("menuitem", { name: "Change", exact: true }).click();
      await page.locator(".drawer").waitFor();
      if (!(await page.locator(".with-drawer[data-e2e='same']").count())) throw new Error("•••'s Change… opened a new page");
      // Info's bar folds the same way, beside the Hewn mark and its Back (D8).
      await page.goto(`${web}/#/c/reading-list`);
      await page.locator(".tool-actions").first().getByRole("button", { name: "More" }).waitFor();
      await settles("•••", "Info on a phone");
      // On a version's page, •••'s Share… opens on the version on screen, as the bar's Share… does on a desktop.
      const v = (await okJson("Reading List", ownerApi("/capabilities/reading-list"))).versions[0].version;
      await page.goto(`${web}/#/c/reading-list/v/${v}`);
      // The router holds Info (with its own •••) until the version page is ready: wait for it.
      await page.locator("main.version-layout .version-what").waitFor();
      await page.locator(".tool-actions").first().getByRole("button", { name: "More" }).click();
      const asked = page.waitForRequest((r: { url(): string }) => r.url().includes("/capabilities/reading-list/share"), { timeout: 5000 });
      await page.getByRole("menuitem", { name: "Manage" }).click();
      await page.getByRole("menuitem", { name: "Share…" }).click();
      if (!(await asked).url().endsWith(`/share?version=${v}`)) throw new Error(`•••'s Share… on version ${v}'s page asked for ${(await asked).url()}`);
      const sheet = page.locator("dialog[open]", { hasText: "Share Reading List" });
      await sheet.waitFor();
      if ((await sheet.getByLabel("Version").inputValue()) !== String(v)) throw new Error(`•••'s Share… isn't on version ${v}`);
      await sheet.getByRole("button", { name: "Done" }).click();
      await sheet.waitFor({ state: "detached" });
      // Opened from Home, as a phone mostly opens it: Back would take the room the name has beside •••.
      await page.goto(`${web}/#/`);
      await page.locator(".home-grid").waitFor();
      await page.goto(`${web}/#/run/reading-list`);
      const name = page.locator(".app-title > .app-name");
      await name.waitFor();
      if (await name.evaluate((e: Element) => e.scrollWidth > e.clientWidth)) throw new Error(`the name is cut: ${await name.evaluate((e: Element) => e.clientWidth)} px for "${await name.textContent()}"`);
    } finally {
      await page.setViewportSize({ width: 1000, height: 900 });
    }
  });

  await step("Home's cells are one size on every screen: a card widget's small, medium and large are the same box on two phones (360 and 390 px) and at four window widths, which get 6 (as many as fit), 8, 12 and 18 columns; nothing scrolls sideways; a medium preview keeps its box in a phone's sheet and on a widgets build's page; with every tool hidden, a widget made larger in Edit Home gets its columns (#263)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hewn-e2e-sizes-"));
    cpSync(join(FIX, "widget-counter"), dir, { recursive: true });
    editJson(join(dir, "app.json"), (m) => Object.assign(m, { id: "size-counter", name: "Size Counter", widgets: m.widgets.map((w: any) => ({ ...w, sizes: ["small", "medium", "large"] })) }));
    const installed = await sv.admin("install", { name: "Size Counter", purpose: "Sizes", dir, wait: true });
    rmSync(dir, { recursive: true, force: true });
    if (installed.status !== "promoted") throw new Error(installed.log?.join("\n"));
    // Compact's cells (Edit Home's Spacing): there a widget is its own box. Between and Spacious scale it to their
    // wider columns (the Spacing step).
    const compactly = async (density: string) => ownerApi("/home/layout", "PUT", { entries: (await okJson("Home", ownerApi("/home"))).layout.map(storedEntry), density });
    await okJson("Home at Compact", compactly("compact"));
    try {
      for (const size of ["small", "medium", "large"]) {
        const status = await page.evaluate((size: string) => fetch("/api/home/widgets", { method: "POST", headers: { "x-hewn-ui": "1", "content-type": "application/json" }, body: JSON.stringify({ id: "size-counter", widget: "count", size }) }).then((r) => r.status), size);
        if (status !== 200) throw new Error(`placing ${size}: ${status}`);
      }
      const BOX: Record<string, [number, number]> = { small: [158, 158], medium: [338, 158], large: [338, 354] };
      for (const [width, cols] of [[360, 4], [390, 4], [600, 6], [1000, 8], [1280, 12], [1728, 18]] as const) {
        const ctx = await browser.newContext({ viewport: { width, height: 900 }, ...(width < 640 ? { isMobile: true, hasTouch: true } : {}) });
        await ctx.addCookies(await page.context().cookies());
        const p = await ctx.newPage();
        try {
          await p.goto(`${web}/#/`);
          const widgets = p.locator('.tile-widget[aria-label="Count, Size Counter widget"]');
          await widgets.nth(2).waitFor();
          const seen = await p.evaluate(() => ({
            columns: getComputedStyle(document.querySelector(".home-grid")!).gridTemplateColumns.split(" "),
            cap: parseFloat(getComputedStyle(document.querySelector(".home-grid")!).getPropertyValue("--cap")),
            filled: Number((document.querySelector(".home-grid") as HTMLElement).style.getPropertyValue("--n")),
            boxes: [...document.querySelectorAll('.tile-widget[aria-label="Count, Size Counter widget"]')].map((w) => [w.className.match(/w-(\w+)/)![1], Math.round(w.getBoundingClientRect().width), Math.round(w.getBoundingClientRect().height)]),
            icon: Math.round(document.querySelector(".home-grid .tile .app-icon")!.getBoundingClientRect().width),
            sideways: document.documentElement.scrollWidth > innerWidth,
          }));
          // The window's columns, or as many as Home's tiles and widgets fill when that's fewer (the grid is as wide as
          // they are): at 1728 px this Home may fill fewer than 18.
          if (width >= 1280 && seen.cap !== cols) throw new Error(`at ${width} px Home has room for ${seen.cap} columns, not ${cols}`);
          const want = Math.min(cols, seen.filled || cols);
          if (seen.columns.length !== want || seen.columns.some((c: string) => c !== "68px")) throw new Error(`at ${width} px: columns ${seen.columns.join(" ")}, not ${want} of 68px`);
          for (const [size, w, h] of seen.boxes as [string, number, number][]) if (w !== BOX[size][0] || h !== BOX[size][1]) throw new Error(`at ${width} px a ${size} widget is ${w} × ${h}, not ${BOX[size].join(" × ")}`);
          if (seen.boxes.length !== 3) throw new Error(`at ${width} px: ${seen.boxes.length} widgets`);
          if (seen.icon !== 60) throw new Error(`at ${width} px a tool's icon is ${seen.icon} px`);
          if (seen.sideways) throw new Error(`at ${width} px Home scrolls sideways`);
          await p.screenshot({ path: shot(`sizes-${width}`), fullPage: true });
          if (width === 390) {
            // In a phone's sheet the stage is narrower than a medium preview: the preview keeps its box, and the stage scrolls sideways.
            await p.locator('.tile-widget.w-medium[aria-label="Count, Size Counter widget"]').click({ button: "right" });
            await p.locator(".menu.context").getByRole("menuitem", { name: "Options", exact: true }).click();
            const preview = p.locator("dialog[open] .widget-preview.w-medium");
            await preview.waitFor();
            const stage = await preview.evaluate((el: HTMLElement) => ({ width: Math.round(el.getBoundingClientRect().width), scrolls: el.parentElement!.scrollWidth > el.parentElement!.clientWidth }));
            if (stage.width !== 338 || !stage.scrolls) throw new Error(`in a phone's sheet a medium preview is ${stage.width} px wide${stage.scrolls ? "" : " and its stage doesn't scroll"}`);
          }
        } finally {
          await ctx.close();
        }
      }

      // Between on a phone (3 columns): a widget there is shorter than the rows it spans, so the rows fit it instead, and
      // two widgets stacked are one row gap apart, as two rows of apps are (#662).
      await okJson("Home at Between", compactly("between"));
      const between = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: "reduce" });
      try {
        await between.addCookies(await page.context().cookies());
        const p = await between.newPage();
        await p.goto(`${web}/#/`);
        await p.locator('.tile-widget.w-large[aria-label="Count, Size Counter widget"]').waitFor();
        const stacked = await p.evaluate(() => {
          const grid = document.querySelector(".home-grid")!;
          const box = (size: string) => document.querySelector(`.tile-widget.w-${size}[aria-label="Count, Size Counter widget"]`)!.getBoundingClientRect();
          const [medium, large] = [box("medium"), box("large")];
          const [upper, lower] = medium.top < large.top ? [medium, large] : [large, medium];
          return { columns: getComputedStyle(grid).gridTemplateColumns.split(" ").length, rowGap: parseFloat(getComputedStyle(grid).rowGap), gap: Math.round(lower.top - upper.bottom) };
        });
        if (stacked.columns !== 3) throw new Error(`Between on a 390 px phone has ${stacked.columns} columns, not 3`);
        if (Math.abs(stacked.gap - stacked.rowGap) > 1) throw new Error(`two stacked widgets at Between on a phone are ${stacked.gap} px apart, not one row gap (${stacked.rowGap} px)`);
        await p.screenshot({ path: shot("sizes-between-390"), fullPage: true });
      } finally {
        await between.close();
        await okJson("Home at Compact", compactly("compact"));
      }

      // A widgets build's page on two phones: each size's preview keeps its box, a stage narrower than its preview
      // scrolls sideways inside the card, and the page doesn't.
      const started = await okJson("a widgets build", ownerApi("/capabilities/size-counter/widgets", "POST", {}));
      let built = started;
      for (let i = 0; i < 600 && ["waiting", "open", "building", "validating"].includes(built.status); i++) {
        await page.waitForTimeout(200);
        built = await okJson("the widgets build", ownerApi(`/builds/${started.buildId}`));
      }
      if (built.status !== "promoted") throw new Error(`the widgets build is ${built.status}: ${(built.log ?? []).slice(-3).join(" | ")}`);
      for (const width of [360, 390]) {
        const ctx = await browser.newContext({ viewport: { width, height: 900 }, isMobile: true, hasTouch: true });
        await ctx.addCookies(await page.context().cookies());
        const p = await ctx.newPage();
        try {
          await p.goto(`${web}/#/b/${started.buildId}`);
          await p.locator(".widget-sizes .widget-preview.w-large").waitFor();
          const seen = await p.evaluate(() => ({
            sideways: document.documentElement.scrollWidth > innerWidth,
            stages: [...document.querySelectorAll<HTMLElement>(".widget-sizes .widget-preview-stage")].map((stage) => {
              const preview = stage.querySelector<HTMLElement>(".widget-preview")!;
              const [r, card] = [stage.getBoundingClientRect(), stage.closest(".card")!.getBoundingClientRect()];
              return { size: preview.className.match(/w-(\w+)/)![1], width: Math.round(preview.getBoundingClientRect().width), height: Math.round(preview.getBoundingClientRect().height), inCard: r.left >= card.left && r.right <= card.right, narrower: stage.clientWidth < preview.offsetWidth, scrolls: stage.scrollWidth > stage.clientWidth && getComputedStyle(stage).overflowX === "auto" };
            }),
          }));
          if (seen.sideways) throw new Error(`at ${width} px a widgets build's page scrolls sideways`);
          const stages = seen.stages as { size: string; width: number; height: number; inCard: boolean; narrower: boolean; scrolls: boolean }[];
          if (stages.map((x) => x.size).join() !== "small,medium,large") throw new Error(`at ${width} px a widgets build's page shows ${stages.map((x) => x.size).join()}`);
          for (const x of stages) {
            if (x.width !== BOX[x.size][0] || x.height !== BOX[x.size][1]) throw new Error(`at ${width} px a ${x.size} preview on a widgets build's page is ${x.width} × ${x.height}, not ${BOX[x.size].join(" × ")}`);
            if (!x.inCard) throw new Error(`at ${width} px a ${x.size} preview's stage on a widgets build's page runs out of its card`);
            if (x.narrower && !x.scrolls) throw new Error(`at ${width} px a ${x.size} preview's stage on a widgets build's page is narrower than the preview and doesn't scroll`);
          }
          if (!stages.some((x) => x.narrower)) throw new Error(`at ${width} px no stage on a widgets build's page is narrower than its preview`);
          await p.screenshot({ path: shot(`sizes-build-${width}`), fullPage: true });
        } finally {
          await ctx.close();
        }
      }

      // Every tool hidden and one small widget: Home's grid is three columns (the widget's two, and New), and stays so
      // where it stands when Edit Home opens (New's column counts there too, though New isn't shown). In Edit Home the
      // widget made medium, then large, gets its four columns beside New's, and small again the grid is three: the
      // columns are worked out again when a tile is hidden or a widget changes size.
      const laid = (await okJson("Home", ownerApi("/home"))).layout.map(storedEntry);
      const small = laid.find((e: any) => e.type === "widget" && e.id === "size-counter" && e.size === "small");
      await okJson("hiding every tool", ownerApi("/home/layout", "PUT", { entries: [...laid.filter((e: any) => e.type === "icon").map((e: any) => ({ ...e, hidden: true })), small] }));
      const alone = await browser.newContext({ viewport: { width: 1000, height: 900 }, reducedMotion: "reduce" });
      try {
        await alone.addCookies(await page.context().cookies());
        const p = await alone.newPage();
        await p.goto(`${web}/#/`);
        const widget = p.locator('.tile-widget[aria-label="Count, Size Counter widget"]');
        await widget.waitFor();
        if (await p.locator(".home-grid > .tile[data-id]:not([hidden])").count()) throw new Error("a tool hidden from Home still shows");
        const grid = () =>
          p.evaluate(() => {
            const grid = document.querySelector<HTMLElement>(".home-grid")!;
            const w = grid.querySelector<HTMLElement>(".tile-widget")!;
            const [g, r] = [grid.getBoundingClientRect(), w.getBoundingClientRect()];
            return { columns: getComputedStyle(grid).gridTemplateColumns.split(" "), width: w.offsetWidth, inside: r.left >= g.left - 0.5 && r.right <= g.right + 0.5, left: Math.round(g.left), across: Math.round(g.width) };
          });
        const onHome = await grid();
        if (onHome.columns.join(" ") !== "68px 68px 68px") throw new Error(`Home with one small widget and New has columns ${onHome.columns.join(" ")}`);
        // Alone on Home it has no moves; told it comes in one size, it has no row of shapes either: no rule for them, only
        // the one above More (a card widget's redraw offer, #273) and Remove widget's own.
        const homeApi = /\/api\/home(\?.*)?$/;
        await p.route(homeApi, async (route: any) => {
          const res = await sendOn(route);
          const body = await res.json();
          for (const e of body.layout ?? []) if (e.type === "widget" && e.id === "size-counter") e.sizes = ["small"];
          await route.fulfill({ response: res, json: body });
        });
        try {
          await p.reload();
          await widget.waitFor();
          await widget.click({ button: "right" });
          const menu = p.locator(".menu.context");
          await menu.waitFor();
          const lines = await menu.evaluate((m: Element) => [...m.children].map((el) => (el.matches(".size-shapes") ? "[sizes]" : el.matches(".menu-icons") ? `[${[...el.children].map((b) => b.textContent).join(",")}]` : el.matches(".menu-pair") ? "[moves]" : el.tagName === "HR" ? (el.classList.contains("apart") ? "--" : "-") : el.textContent)).join(" "));
          if (!/^\[Refresh,Open,(Options,)?Change\] - More -- Remove widget$/.test(lines)) throw new Error(`the menu of a widget alone on Home in one size: ${lines}`);
          await p.keyboard.press("Escape");
          await menu.waitFor({ state: "detached" });
        } finally {
          await p.unroute(homeApi);
        }
        await p.reload();
        await widget.waitFor();
        await p.keyboard.press("e");
        await p.locator(".home-grid.editing").waitFor();
        const editing = await grid();
        if (editing.columns.join(" ") !== "68px 68px 68px" || editing.left !== onHome.left || editing.across !== onHome.across)
          throw new Error(`Edit Home moved a short Home: its grid went from ${onHome.left} px (${onHome.across} px wide) to ${editing.left} px (${editing.across} px wide), columns ${editing.columns.join(" ")}`);
        // Its tag opens the row of shapes it comes in (#269): a pick sets the size.
        for (const [size, cols, words] of [["medium", 5, "Medium, 4 by 2"], ["large", 5, "Large, 4 by 4"], ["small", 3, "Small, 2 by 2"]] as const) {
          await widget.locator(".size-tag").click();
          await widget.locator(`.size-pop .size-shapes button[aria-label="${words}"]`).click();
          await p.locator(`.tile-widget.w-${size}[aria-label="Count, Size Counter widget"]`).waitFor();
          const seen = await grid();
          if (seen.columns.length !== cols || seen.columns.some((c: string) => c !== "68px") || seen.width !== BOX[size][0] || !seen.inside)
            throw new Error(`with every tool hidden, a widget made ${size} in Edit Home is ${seen.width} px wide${seen.inside ? "" : ", outside the grid,"} in columns ${seen.columns.join(" ")}`);
        }
      } finally {
        await alone.close();
        await okJson("Home's layout as it was", ownerApi("/home/layout", "PUT", { entries: laid }));
      }
    } finally {
      await okJson("Home at Between again", compactly("between"));
      const gone = await page.evaluate(() => fetch("/api/capabilities/size-counter", { method: "DELETE", headers: { "x-hewn-ui": "1", "content-type": "application/json" }, body: JSON.stringify({ confirm: "size-counter" }) }).then((r) => r.status));
      if (gone !== 200) throw new Error(`deleting Size Counter: ${gone}`);
    }
  });

  await step("with A–Z on, a change is put into the owner's own order: a folder made since takes its first tool's place, a tool taken out of a folder comes after it, a new tool comes last, a widget keeps its place among the tiles shown (handOf; smoke 0.4.17 #9)", async () => {
    const got = await page.evaluate(() => {
      const at = "/app/home.js";
      return import(at).then(({ handOf }) => {
        const i = (id: string, hidden = false) => ({ type: "icon", id, ...(hidden ? { hidden: true } : {}) });
        const f = (key: string, ids: string[]) => ({ type: "folder", key, name: key, ids });
        const w = { type: "widget", key: "k", id: "t", widget: "w", size: "small" };
        const keys = (es: any[]) => es.map((e) => (e.type === "folder" ? `{${e.key}: ${e.ids.join(" ")}}` : e.type === "widget" ? "widget" : `${e.id}${e.hidden ? " (hidden)" : ""}`)).join(" | ");
        return {
          // Hand: a b c d. In A–Z, d and b made a folder: it takes b's place, the first of its tools.
          folderMade: keys(handOf([i("a"), f("F", ["d", "b"]), i("c")], [i("a"), i("b"), i("c"), i("d")])),
          // Hand: a {F: b c} d. In A–Z, c taken out of F: right after F.
          takenOut: keys(handOf([i("a"), i("c"), f("F", ["b"]), i("d")], [i("a"), f("F", ["b", "c"]), i("d")])),
          // Hand: b a. In A–Z, n is new: last.
          newTool: keys(handOf([i("a"), i("b"), i("n")], [i("b"), i("a")])),
          // Hand: h (hidden) b a widget. In A–Z the widget is the second tile shown: so it is in the owner's order too.
          widget: keys(handOf([i("a"), w, i("b"), i("h", true)], [i("h", true), i("b"), i("a"), w])),
        };
      });
    });
    const want = { folderMade: "a | {F: d b} | c", takenOut: "a | {F: b} | c | d", newTool: "b | a | n", widget: "h (hidden) | b | widget | a" };
    for (const [k, v] of Object.entries(want)) if ((got as any)[k] !== v) throw new Error(`${k}: ${(got as any)[k]}, not ${v}`);
  });

  await step("Edit Home's A–Z: off until chosen; on, the tools go alphabetical at once around the widgets, a tool no longer drags and a widget does; saved with Done; a new tool lands in its place and the tools after it move on past the widget; a renamed tool moves to its new place, saved at once; on a phone (360 and 390 px, and with wider letters) no part of Edit Home's bar is over another: one row where they fit, else the order under + Add widget and Done top right; My order puts the owner's own order back, as it was before A–Z, the new tool last; Hewn keeps that order while A–Z is on (#270, smoke 0.4.17 #9)", async () => {
    const install = async (id: string, name: string) => {
      const dir = mkdtempSync(join(tmpdir(), "hewn-e2e-az-"));
      cpSync(join(FIX, "widget-counter"), dir, { recursive: true });
      editJson(join(dir, "app.json"), (m) => Object.assign(m, { id, name }));
      const installed = await sv.admin("install", { name, purpose: "A–Z", dir, wait: true });
      rmSync(dir, { recursive: true, force: true });
      if (installed.status !== "promoted") throw new Error(installed.log?.join("\n"));
    };
    const before = await okJson("Home", ownerApi("/home"));
    const orderBefore = (await okJson("the tools", ownerApi("/capabilities"))).map((c: any) => c.id);
    // Home's tiles in the order shown: a tool's name, or "widget".
    const tilesOf = (p: any) => p.evaluate(() => [...document.querySelectorAll(".home-grid > div.tile:not([hidden]), .home-grid > .tile-widget[data-key]")].map((el) => (el.matches(".tile-widget") ? "widget" : el.querySelector(".tile-label")!.textContent)));
    const az = (names: string[]) => [...names].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base", numeric: true }));
    /** The tools in A–Z order with the widget as the second tile. */
    const around = (names: string[]) => [az(names)[0], "widget", ...az(names).slice(1)];
    const same = (what: string, got: string[], want: string[]) => {
      if (got.join(" | ") !== want.join(" | ")) throw new Error(`${what}: ${got.join(" | ")}, not ${want.join(" | ")}`);
    };
    // Whether a drag of that tile starts (the page's own handler cancels it when it may not move).
    const drags = (p: any, selector: string) =>
      p.evaluate((selector: string) => {
        const el = document.querySelector(selector)!;
        const start = new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() });
        el.dispatchEvent(start);
        el.dispatchEvent(new DragEvent("dragend", { bubbles: true }));
        return !start.defaultPrevented;
      }, selector);
    const pressed = (p: any) => p.evaluate(() => [...document.querySelectorAll('.topbar [aria-label="Order"] button')].map((b) => `${b.textContent}:${b.getAttribute("aria-pressed")}`).join(" "));
    await install("zulu-counter", "Zulu Counter");
    try {
      await okJson("placing the widget", ownerApi("/home/widgets", "POST", { id: "zulu-counter", widget: "count", size: "small" }));
      // The owner's own order: the tools from Z to A, the widget second.
      const caps = (await okJson("the tools", ownerApi("/capabilities"))).filter((c: any) => c.kind !== "connection");
      const nameOf = new Map<string, string>(caps.map((c: any) => [c.id, c.name]));
      const laid = (await okJson("Home", ownerApi("/home"))).layout;
      const hidden = new Set(laid.filter((e: any) => e.type === "icon" && e.hidden).map((e: any) => e.id));
      const shownIds = az(caps.filter((c: any) => !hidden.has(c.id)).map((c: any) => c.name)).reverse().map((name) => caps.find((c: any) => c.name === name).id);
      const widget = storedEntry(laid.find((e: any) => e.type === "widget" && e.id === "zulu-counter"));
      const others = laid.filter((e: any) => e.type === "widget" && e.id !== "zulu-counter").map(storedEntry);
      if (others.length) throw new Error(`Home has other widgets at this point: ${others.map((e: any) => e.key).join(", ")}`);
      const mine = [{ type: "icon", id: shownIds[0] }, widget, ...shownIds.slice(1).map((id: string) => ({ type: "icon", id })), ...[...hidden].map((id) => ({ type: "icon", id, hidden: true }))];
      const put = await okJson("the owner's own order", ownerApi("/home/layout", "PUT", { entries: mine }));
      if (put.sort !== null) throw new Error(`a Home that never chose an order has sort ${put.sort}`);
      const names = shownIds.map((id: string) => nameOf.get(id)!);
      if (names.length < 3) throw new Error(`only ${names.length} tools on Home`);
      const zToA = [names[0], "widget", ...names.slice(1)];

      await page.goto(`${web}/#/`);
      await page.reload();
      await page.locator(".home-grid > .tile-widget[data-key]").waitFor();
      same("Home in the owner's own order", await tilesOf(page), zToA);
      await page.keyboard.press("e");
      await page.locator(".home-grid.editing").waitFor();
      if ((await pressed(page)) !== "My order:true A–Z:false") throw new Error(`the order's choices: ${await pressed(page)}`);
      if (await page.locator(".topbar-center").innerText()) throw new Error(`Edit Home's bar has text in its middle: ${await page.locator(".topbar-center").innerText()}`);
      if (!(await drags(page, ".home-grid > .tile[data-id]:not([hidden])"))) throw new Error("in My order a tool doesn't drag");
      // A–Z: alphabetical at once, the widget still the second tile.
      await page.locator('.topbar [aria-label="Order"] button', { hasText: "A–Z" }).click();
      same("Home right after A–Z", await tilesOf(page), around(names));
      if ((await pressed(page)) !== "My order:false A–Z:true") throw new Error(`the order's choices after A–Z: ${await pressed(page)}`);
      // A tool is picked up in A–Z order too, to go into a folder (#271); nothing makes room for it (the folders' step).
      if (!(await drags(page, ".home-grid > .tile[data-id]:not([hidden])"))) throw new Error("in A–Z order a tool isn't picked up");
      if (!(await drags(page, ".home-grid > .tile-widget[data-key]"))) throw new Error("in A–Z order a widget doesn't drag");
      await page.screenshot({ path: shot("home-az-edit"), fullPage: true });
      await page.locator(".topbar button", { hasText: "Done" }).click();
      await page.locator(".home-grid:not(.editing) > .tile-widget[data-key]").waitFor();
      same("Home after Done", await tilesOf(page), around(names));
      if ((await okJson("Home", ownerApi("/home"))).sort !== "az") throw new Error("Done didn't save A–Z");
      if (!(await drags(page, ".home-grid > .tile[data-id]:not([hidden])"))) throw new Error("on Home in A–Z order a tool isn't picked up");

      // A new tool lands in its place in the alphabet; the widget stays the second tile, and the tools after it move on.
      await install("aaa-counter", "Aaa Counter");
      const withNew = [...names, "Aaa Counter"];
      if (az(withNew)[0] !== "Aaa Counter") throw new Error(`Aaa Counter isn't first in ${az(withNew).join(", ")}`);
      await page.reload();
      await page.locator(".home-grid > .tile-widget[data-key]").waitFor();
      same("Home with a new tool", await tilesOf(page), around(withNew));
      await page.screenshot({ path: shot("home-az"), fullPage: true });

      // Renamed with A–Z on: its tile moves to its new place at once, and the move is saved as a drag is: the tools' own
      // order follows, with no Done and no reload. The stored layout stays the owner's own order (smoke 0.4.17 #9), the
      // new tool, which it hadn't yet, last.
      await page.locator('.home-grid > .tile[data-id="aaa-counter"]').click({ button: "right" });
      await page.locator(".menu.context").getByRole("menuitem", { name: "Manage" }).click();
      await page.locator(".menu.context").getByRole("menuitem", { name: "Rename", exact: true }).click();
      await page.locator(".home-grid input.rename").fill("Yak Counter");
      await page.keyboard.press("Enter");
      const renamed = [...names, "Yak Counter"];
      if (az(renamed)[0] === "Yak Counter") throw new Error(`Yak Counter is still first in ${az(renamed).join(", ")}`);
      await page.locator(".home-grid > .tile[data-id]:not([hidden]) .tile-label", { hasText: /^Yak Counter$/ }).waitFor();
      same("Home right after a rename", await tilesOf(page), around(renamed));
      const nameNow = new Map([...nameOf, ["aaa-counter", "Yak Counter"]]);
      const saved = async () => {
        const [home, tools] = [await okJson("Home", ownerApi("/home")), await okJson("the tools", ownerApi("/capabilities"))];
        return {
          layout: home.layout.filter((e: any) => !(e.type === "icon" && e.hidden)).map((e: any) => (e.type === "widget" ? "widget" : nameNow.get(e.id) ?? e.id)),
          tools: tools.filter((c: any) => c.kind !== "connection" && !hidden.has(c.id)).map((c: any) => c.name),
        };
      };
      const mineNow = [...zToA, "Yak Counter"];
      for (let i = 0; i < 50 && (await saved()).tools.join(" | ") !== az(renamed).join(" | "); i++) await page.waitForTimeout(100);
      same("the stored layout after a rename", (await saved()).layout, mineNow);
      same("the tools' order after a rename", (await saved()).tools, az(renamed));
      // Home, drawn anew: nothing of the rename's own redraw is on its way in what follows.
      await page.reload();
      await page.locator(".home-grid > .tile-widget[data-key]").waitFor();
      same("Home after a rename and a reload", await tilesOf(page), around(renamed));

      // The same on a phone, where Edit Home's bar holds + Add widget, the order's two choices, Hidden, Spacing and Done. No
      // part lies over another: + Add widget and Done on the first row, Done top right; the order, Hidden and Spacing on the
      // second, the order 8 px under + Add widget from the bar's left edge (#389, as the drawer's drawing has it), with
      // wider letters too.
      // Measured against the phone's own width: a page too wide for a phone widens innerWidth with it.
      for (const [width, letters] of [[360, ""], [390, ""], [360, "0.075em"]] as const) {
        const ctx = await browser.newContext({ viewport: { width, height: 844 }, isMobile: true, hasTouch: true });
        await ctx.addCookies(await page.context().cookies());
        const phone = await ctx.newPage();
        const on = `on a ${width} px phone${letters ? " with wider letters" : ""}`;
        try {
          await phone.goto(`${web}/#/`);
          await phone.locator(".home-grid > .tile-widget[data-key]").waitFor();
          same(`Home ${on}`, await tilesOf(phone), around(renamed));
          // The page's policy has no inline styles: the rule goes into one of its own sheets.
          if (letters)
            await phone.evaluate((letters: string) => {
              const sheet = [...document.styleSheets].at(-1)!;
              sheet.insertRule(`.glass-bar > button { letter-spacing: ${letters}; }`, sheet.cssRules.length);
            }, letters);
          await phone.keyboard.press("e");
          await phone.locator(".home-grid.editing").waitFor();
          if ((await pressed(phone)) !== "My order:false A–Z:true") throw new Error(`${on} the order's choices: ${await pressed(phone)}`);
          const bar = await phone.evaluate((width: number) => {
            // + Add widget, the order's two choices, Hidden, Spacing, Done.
            const els = [...document.querySelectorAll(".topbar .glass-bar")];
            const [add, order, hidden, spacing, done] = els.map((el) => el.getBoundingClientRect());
            const all = [add, order, hidden, spacing, done];
            const over = (a: DOMRect, b: DOMRect) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
            const az = [...els[1].querySelectorAll("button")].at(-1)!;
            const mid = az.getBoundingClientRect();
            const tiles = [...document.querySelectorAll(".home-grid > *")].map((el) => el.getBoundingClientRect()).filter((r) => r.width);
            // A tool's ×: where it stands in its tile, beside the icon's corner (places in the layout: tiles never hold still here).
            const tool = document.querySelector<HTMLElement>(".home-grid > .tile[data-id]:not([hidden])")!;
            const [x, icon] = [tool.querySelector<HTMLElement>(".edit-x")!, tool.querySelector<HTMLElement>(".app-icon")!];
            return {
              cross: `${icon.offsetLeft - x.offsetLeft} ${icon.offsetTop - x.offsetTop}`,
              sideways: document.documentElement.scrollWidth > width,
              inside: all.every((r) => r.left >= 0 && r.right <= width),
              rows: new Set(all.map((r) => Math.round(r.top))).size,
              apart: all.every((a, i) => all.every((b, j) => i === j || !over(a, b))),
              doneTopRight: Math.abs(done.top - add.top) < 1 && all.every((r) => done.right >= r.right),
              under: Math.abs(order.left - add.left) < 1 ? Math.round(order.top - add.bottom) : -1,
              besideOrder: Math.abs(hidden.top - order.top) < 1 && hidden.left > order.right && Math.abs(spacing.top - order.top) < 1 && spacing.left > hidden.right,
              pressable: document.elementFromPoint(mid.left + mid.width / 2, mid.top + mid.height / 2) === az,
              below: Math.min(...tiles.map((r) => r.top)) >= document.querySelector(".topbar")!.getBoundingClientRect().bottom,
              edges: all.map((r) => `${Math.round(r.left)}–${Math.round(r.right)} at ${Math.round(r.top)}`).join(", "),
              last: els.at(-1)?.textContent,
            };
          }, width);
          if (bar.sideways || !bar.inside) throw new Error(`${on} Edit Home's bar doesn't fit: ${JSON.stringify(bar)}`);
          if (!bar.apart) throw new Error(`${on} the parts of Edit Home's bar overlap: ${bar.edges}`);
          if (!bar.pressable) throw new Error(`${on} A–Z on Edit Home's bar is under another part: ${bar.edges}`);
          if (bar.last !== "Done" || !bar.doneTopRight) throw new Error(`${on} Done isn't the last part of Edit Home's bar, top right: ${bar.edges}`);
          if (bar.rows !== 2) throw new Error(`${on} Edit Home's bar is on ${bar.rows} rows, not two: ${bar.edges}`);
          if (bar.under !== 8) throw new Error(`${on} the order isn't 8 px under + Add widget from the bar's left edge: ${bar.edges}`);
          if (!bar.besideOrder) throw new Error(`${on} Hidden and Spacing aren't beside the order on the bar's second row: ${bar.edges}`);
          if (!bar.below) throw new Error(`${on} Home's tiles start under Edit Home's bar`);
          // A tool's × is on the corner of its 60 px icon: its 24 px box starts 8 px left of the icon and 6 px above it.
          if (bar.cross !== "8 6") throw new Error(`${on} a tool's × starts ${bar.cross} px left of and above its icon's corner, not 8 6`);
          // Spacing's row of three opens inside the window.
          await phone.locator(".spacing-btn").tap();
          const pop = (await phone.locator(".spacing-pop").boundingBox())!;
          if (pop.x < 0 || pop.x + pop.width > width) throw new Error(`${on} Spacing's row runs past the window: ${Math.round(pop.x)}–${Math.round(pop.x + pop.width)}`);
          await phone.keyboard.press("Escape");
          await phone.screenshot({ path: shot(letters ? `home-az-phone-edit-${width}-wider` : width === 390 ? "home-az-phone-edit" : `home-az-phone-edit-${width}`), fullPage: true });
        } finally {
          await ctx.close();
        }
      }

      // My order: the owner's own order is back at once (Z to A, the widget second), the new tool last, and tools drag again.
      await page.keyboard.press("e");
      await page.locator(".home-grid.editing").waitFor();
      await page.locator('.topbar [aria-label="Order"] button', { hasText: "My order" }).click();
      same("Home right after My order", await tilesOf(page), mineNow);
      if (!(await drags(page, ".home-grid > .tile[data-id]:not([hidden])"))) throw new Error("back in My order a tool doesn't drag");
      // Done under the pointer keeps the green button's own text colour, in light mode and in dark: the bar's hover colour is
      // for its plain buttons. (In dark mode it was the bar's light text on the green, 1.36:1.)
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme });
        await page.locator(".topbar .glass-bar > button.primary", { hasText: "Done" }).hover();
        await page.waitForTimeout(400);
        const ratio = await page.evaluate(() => {
          const done = document.querySelector<HTMLElement>(".topbar .glass-bar > button.primary")!;
          const style = getComputedStyle(done);
          const dot = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true })!;
          // A colour as the browser paints it (the sheets give oklch), through the button's own filter (a primary button
          // brightens under the pointer), then its WCAG luminance.
          dot.filter = style.filter;
          const luminance = (colour: string) => {
            dot.clearRect(0, 0, 1, 1);
            dot.fillStyle = colour;
            dot.fillRect(0, 0, 1, 1);
            const [r, g, b] = [...dot.getImageData(0, 0, 1, 1).data].map((c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4));
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
          };
          const [text, ground] = [luminance(style.color), luminance(style.backgroundColor)];
          return done.matches(":hover") ? (Math.max(text, ground) + 0.05) / (Math.min(text, ground) + 0.05) : -1;
        });
        if (ratio < 0) throw new Error("the pointer isn't over Done on Edit Home's bar");
        if (ratio < 4.5) throw new Error(`Done on Edit Home's bar reads at ${ratio.toFixed(2)}:1 under the pointer in ${colorScheme} mode`);
      }
      await page.emulateMedia({ colorScheme: null });
      await page.mouse.move(0, 0);
      await page.locator(".topbar button", { hasText: "Done" }).click();
      await page.locator(".home-grid:not(.editing) > .tile-widget[data-key]").waitFor();
      if ((await okJson("Home", ownerApi("/home"))).sort !== null) throw new Error("Done didn't save My order");
      await page.reload();
      await page.locator(".home-grid > .tile-widget[data-key]").waitFor();
      same("Home in My order after a reload", await tilesOf(page), mineNow);
      same("the tools' order in My order", (await saved()).tools, mineNow.filter((x) => x !== "widget"));
    } finally {
      for (const id of ["zulu-counter", "aaa-counter"]) {
        const gone = await ownerApi(`/capabilities/${id}`, "DELETE", { confirm: id });
        if (gone.status !== 200 && gone.status !== 404) throw new Error(`deleting ${id}: ${gone.status}`);
      }
      // Home as it was: its layout, the order off, and the tools' order.
      await okJson("Home's layout as it was", ownerApi("/home/layout", "PUT", { entries: before.layout.map(storedEntry), sort: null }));
      await okJson("the tools' order as it was", ownerApi("/home/order", "PUT", { ids: orderBefore }));
    }
  });

  await step("Edit Home's Spacing: Between until another is picked, roomier than Home was (a two-line name ends 16 px or more above the next row); Spacious (0.4.16's grid), Between and Compact change Home's columns at once, a widget's edges stay on the icons' at each, Esc shuts the row and not Edit Home, Done saves the pick and Home keeps it; the add sheet has a tool's widgets one under another, with one size picked among all of them", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hewn-e2e-spacing-"));
    cpSync(join(FIX, "widget-counter"), dir, { recursive: true });
    editJson(join(dir, "app.json"), (m) => Object.assign(m, { id: "spacing-counter", name: "Spacing Counter", widgets: [...m.widgets, { ...m.widgets[0], name: "again", title: "Count again" }] }));
    const installed = await sv.admin("install", { name: "Spacing Counter", purpose: "Spacing", dir, wait: true });
    rmSync(dir, { recursive: true, force: true });
    if (installed.status !== "promoted") throw new Error(installed.log?.join("\n"));
    const before = await okJson("Home", ownerApi("/home"));
    try {
      if (before.density !== "between") throw new Error(`Home's spacing before any pick: ${before.density}`);
      await okJson("a medium widget", ownerApi("/home/widgets", "POST", { id: "spacing-counter", widget: "count", size: "medium" }));
      await page.goto(`${web}/#/`);
      await page.reload();
      const WIDGET = '.home-grid > .tile-widget[aria-label="Count, Spacing Counter widget"]';
      await page.locator(WIDGET).waitFor();
      // The gaps, the widget's box, and how far the two-line name ("Spacing Counter" breaks at Home's 84 px) ends above
      // where the next row starts.
      // Measured once the tiles have slid to their places (a spacing moves them): their slides are done, and two
      // measures 100 ms apart agree (a slow machine starts a slide a frame or two after the pick).
      const seen = async () => {
        let last = "";
        for (let i = 0; ; i++) {
          await settled(page);
          const now = await seenNow();
          if (JSON.stringify(now) === last || i > 30) return now;
          last = JSON.stringify(now);
          await page.waitForTimeout(100);
        }
      };
      const seenNow = () =>
        page.evaluate((selector: string) => {
          const grid = document.querySelector<HTMLElement>(".home-grid")!;
          const css = getComputedStyle(grid);
          const tile = document.querySelector<HTMLElement>('.home-grid > .tile[data-id="spacing-counter"]')!;
          const label = tile.querySelector<HTMLElement>(".tile-label")!;
          const w = document.querySelector<HTMLElement>(selector)!;
          const lines = Math.round(label.offsetHeight / parseFloat(getComputedStyle(label).lineHeight));
          const cols = css.gridTemplateColumns.split(" ").length;
          const n = Number(grid.style.getPropertyValue("--n"));
          const order = [...grid.querySelectorAll<HTMLElement>(":scope > .tile[data-id], :scope > .tile-widget[data-key]")].map((el) => el.dataset.key ?? el.dataset.id).join(" ");
          // How far the widget's edges are from the icons' (their 68 px tiles in the middle of their columns): its left
          // from the first column's, its right from the last one's, its top from its row's top.
          const cell = parseFloat(css.gridTemplateColumns);
          const step = cell + parseFloat(css.columnGap);
          // Its layout box, from the grid's: in Edit Home it wiggles, and a turned box's getBoundingClientRect is larger.
          const g = grid.getBoundingClientRect();
          const wr = w.getBoundingClientRect();
          const [x, y] = w.offsetParent === grid ? [w.offsetLeft, w.offsetTop] : [w.offsetLeft - grid.offsetLeft, w.offsetTop - grid.offsetTop];
          const off = (v: number, by: number) => Math.round(Math.abs(v - Math.round(v / by) * by));
          const offs = [off(x - (cell - 68) / 2, step), off(x + w.offsetWidth - (cell + 68) / 2, step), off(y, 60 + parseFloat(css.rowGap))];
          const edges = Math.max(...offs);
          // Drawn at its spec box (338 × 158) scaled: the same shape at every spacing.
          const shape = Math.abs(w.offsetHeight - (w.offsetWidth * 158) / 338) <= 1;
          const inside = wr.left >= 0 && wr.right <= document.documentElement.clientWidth;
          return { cols, n, order, cell, edges, offs: offs.join("/"), shape, inside, at: `${Math.round(wr.left)}–${Math.round(wr.right)} of ${document.documentElement.clientWidth}, grid ${Math.round(g.left)}–${Math.round(g.right)}`, wide: w.offsetWidth, gaps: `${css.columnGap} ${css.rowGap}`, x: parseFloat(css.columnGap), y: parseFloat(css.rowGap), box: `${w.offsetWidth}×${w.offsetHeight}`, lines, under: Math.round(tile.offsetTop + tile.offsetHeight + parseFloat(css.rowGap) - (label.offsetTop + tile.offsetTop + label.offsetHeight)) };
        }, WIDGET);
      const between = await seen();
      if (between.lines !== 2) throw new Error(`"Spacing Counter" on Home is on ${between.lines} lines, not two`);
      // At 1000 px: Between's 7 columns 107 px apart (85 px and 22 between), rows 52 apart; a medium widget covers 4
      // columns from icon edge to icon edge, 3 × 107 + 68 = 389 px.
      if (between.cell !== 85 || between.x !== 22 || between.y !== 52 || between.under < 16) throw new Error(`Home at Between: columns ${between.cell} px, gaps ${between.gaps}, a two-line name ends ${between.under} px above the next row`);
      if (between.wide !== 389 || !between.shape || between.edges > 1) throw new Error(`a medium widget at Between: ${between.box}, ${between.edges} px off the icons' edges (left/right/top ${between.offs})`);
      await page.keyboard.press("e");
      await page.locator(".home-grid.editing").waitFor();
      const btn = page.locator(".topbar .spacing-btn");
      if ((await btn.getAttribute("aria-label")) !== "Spacing: Between") throw new Error(`Spacing's button: ${await btn.getAttribute("aria-label")}`);
      await btn.click();
      const row = page.locator(".topbar .spacing-pop");
      const pressed = () => row.locator("button").evaluateAll((bs: Element[]) => bs.map((b) => `${b.textContent}:${b.getAttribute("aria-pressed")}`).join(" "));
      if ((await pressed()) !== "Spacious:false Between:true Compact:false") throw new Error(`Spacing's row: ${await pressed()}`);
      // A spacing moves the tiles, so a mark's tooltip is measured again where its tile now stands: one on the first
      // tile, marked as if it had been past the window's edge (.end), has room where it is and loses that.
      await page.evaluate(() => {
        const tile = document.querySelector('.home-grid > .tile[data-id="spacing-counter"]')!;
        tile.append(Object.assign(document.createElement("i"), { className: "tile-mark e2e-mark" }), Object.assign(document.createElement("span"), { className: "tip end e2e-tip", textContent: "A mark" }));
      });
      await row.locator("button", { hasText: "Compact" }).click();
      await page.waitForFunction(() => !document.querySelector(".e2e-tip")!.classList.contains("end"), undefined, { timeout: 5000 }).catch(async () => {
        throw new Error("after a spacing the marks' tooltips aren't measured again");
      });
      await page.evaluate(() => document.querySelectorAll(".e2e-mark, .e2e-tip").forEach((el) => el.remove()));
      const compact = await seen();
      if (compact.cell !== 68 || compact.gaps !== "22px 38px" || compact.box !== "338×158" || compact.edges > 1) throw new Error(`Home at Compact: columns ${compact.cell} px, gaps ${compact.gaps}, a medium widget ${compact.box}, ${compact.edges} px off`);
      if (compact.under >= 16) throw new Error(`at Compact a two-line name ends ${compact.under} px above the next row: no closer than at Between`);
      await row.locator("button", { hasText: "Spacious" }).click();
      const spacious = await seen();
      // Spacious is 0.4.16's Home: at 1000 px 6 columns 124 px apart, rows 68 apart; a medium widget 3 × 124 + 68 = 440.
      if (spacious.cell !== 102 || spacious.x !== 22 || spacious.y !== 68 || spacious.wide !== 440 || !spacious.shape || spacious.edges > 1) throw new Error(`Home at Spacious: columns ${spacious.cell} px, gaps ${spacious.gaps}, a medium widget ${spacious.box}, ${spacious.edges} px off (left/right/top ${spacious.offs})`);
      // Fewer, wider columns where the window has less room, as many as fit at the spacing's step; the order is the same
      // at every spacing. At 625 px (Home 578–593 px wide inside its padding, with or without a scrollbar), 5 columns
      // fit at Between (513 px) but not 6 (620), and 4 at Spacious (474) but not 5 (598). A 390 px phone has 3 at both,
      // 112 px apart; a medium widget across them (2 × 112 + 68 = 292 px) is drawn no smaller than its own 338 × 158,
      // so a tool's 36 px buttons stay 36, inside the window.
      if (spacious.order !== between.order || compact.order !== between.order) throw new Error(`Home's order changes with its spacing: ${between.order} / ${compact.order} / ${spacious.order}`);
      if (spacious.n < 6) throw new Error(`only ${spacious.n} columns of tiles on Home: too few to see a column go`);
      await page.setViewportSize({ width: 625, height: 900 });
      try {
        const narrow = await seen();
        if (narrow.cols !== 4 || narrow.cell !== 102 || narrow.edges > 1) throw new Error(`Spacious at 625 px: ${narrow.cols} columns of ${narrow.cell} px, not 4 of 102; the widget ${narrow.edges} px off`);
        await row.locator("button", { hasText: "Between" }).click();
        const narrowBetween = await seen();
        if (narrowBetween.cols !== 5 || narrowBetween.cell !== 85 || narrowBetween.order !== between.order) throw new Error(`Between at 625 px: ${narrowBetween.cols} columns of ${narrowBetween.cell} px, not 5 of 85; order ${narrowBetween.order}`);
        await page.setViewportSize({ width: 390, height: 900 });
        // The row, open as the window narrows, is placed again inside it: Home isn't pushed sideways. With reduced
        // motion too (GitHub's macOS machines have it on): there a move is measured where it ends, not where it began.
        const rowInside = (how: string) =>
          page.waitForFunction(() => { const r = document.querySelector(".spacing-pop")!.getBoundingClientRect(); return r.left >= 0 && r.right <= document.documentElement.clientWidth && scrollX === 0; }, null, { timeout: 2000 }).catch(async () => {
            throw new Error(`Spacing's row, open as the window narrowed to 390 px${how}: ${await page.evaluate(() => { const r = document.querySelector(".spacing-pop")!.getBoundingClientRect(); return `${Math.round(r.left)}–${Math.round(r.right)} of ${document.documentElement.clientWidth}, scrolled ${scrollX}`; })}`);
          });
        await rowInside("");
        await page.emulateMedia({ reducedMotion: "reduce" });
        try {
          for (const width of [1000, 625, 390]) {
            await page.setViewportSize({ width, height: 900 });
            // The window's resize event has run by its second frame.
            await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
          }
          await rowInside(", with reduced motion");
        } finally {
          await page.emulateMedia({ reducedMotion: "no-preference" });
        }
        await row.locator("button", { hasText: "Spacious" }).click();
        const phone = await seen();
        if (phone.cols !== 3 || phone.cell !== 90 || phone.box !== "338×158" || !phone.inside) throw new Error(`Spacious at 390 px: ${phone.cols} columns of ${phone.cell} px, a medium widget ${phone.box}${phone.inside ? "" : `, past the window's edge (${phone.at})`}`);
      } finally {
        await page.setViewportSize({ width: 1000, height: 900 });
      }
      // The row stays open to try another; Esc shuts it, and Edit Home stays.
      if ((await pressed()) !== "Spacious:true Between:false Compact:false" || (await btn.getAttribute("aria-label")) !== "Spacing: Spacious") throw new Error(`after Spacious: ${await pressed()}, ${await btn.getAttribute("aria-label")}`);
      await page.keyboard.press("Escape");
      await row.waitFor({ state: "detached" });
      if (!(await page.locator(".home-grid.editing").count())) throw new Error("Esc in Spacing's row closed Edit Home");
      // Shift+Tab from the row back to its button leaves it open; Esc there shuts the row too, and Edit Home stays. The
      // row is not inside the button's bar (its glass would blur only that bar), and it is over Home's tiles.
      await btn.click();
      await row.waitFor();
      const glassy = await row.evaluate((el: Element) => !el.parentElement!.closest(".glass-bar"));
      if (!glassy) throw new Error("Spacing's row is inside another bar's glass");
      await page.keyboard.press("Shift+Tab");
      if (!(await btn.evaluate((b: Element) => document.activeElement === b)) || !(await row.count())) throw new Error("Shift+Tab from Spacing's row");
      await page.keyboard.press("Escape");
      await row.waitFor({ state: "detached" });
      if (!(await page.locator(".home-grid.editing").count())) throw new Error("Esc on Spacing's button, its row open, closed Edit Home");
      await page.locator(".topbar button", { hasText: "Done" }).click();
      await page.locator(".home-grid:not(.editing)").waitFor();
      for (let i = 0; (await okJson("Home", ownerApi("/home"))).density !== "spacious"; i++) {
        if (i > 20) throw new Error("Done didn't save the spacing");
        await page.waitForTimeout(100);
      }
      await page.reload();
      await page.locator(WIDGET).waitFor();
      if ((await seen()).cell !== 102) throw new Error("Home after a reload isn't at Spacious");

      // The add sheet: the tool's two widgets one under another, a size picked in either, never one in each.
      await page.keyboard.press("e");
      await page.locator(".home-grid.editing").waitFor();
      await page.locator(".topbar button", { hasText: "+ Add widget" }).click();
      const sheet = page.locator("dialog[open]");
      await sheet.locator(".chip", { hasText: "Spacing Counter" }).click();
      const choices = sheet.locator(".widget-choice");
      await choices.nth(1).locator(".size-strip .jw").first().waitFor();
      const names = await choices.evaluateAll((els: Element[]) => els.map((el) => el.querySelector(".strong")!.textContent).join(" | "));
      if (names !== "Count | Count again") throw new Error(`the add sheet's widgets: ${names}`);
      // Each widget's row of sizes is named by the widget: a screen reader hears whose sizes they are.
      const groups = await choices.evaluateAll((els: Element[]) => els.map((el) => el.querySelector(".size-strip")!.getAttribute("aria-label")).join(" | "));
      if (groups !== "Count, size | Count again, size") throw new Error(`the add sheet's rows of sizes are named ${groups}`);
      const picked = () => sheet.locator('.size-pick > button[aria-pressed="true"]').evaluateAll((bs: Element[]) => bs.map((b) => `${[...b.closest(".widget-choices")!.children].indexOf(b.closest(".widget-choice")!)}:${b.getAttribute("aria-label")}`).join(" "));
      if ((await picked()) !== "0:Medium, 4 by 2") throw new Error(`the add sheet's pick at first: ${await picked()}`);
      await choices.nth(1).locator('.size-pick > button[aria-label="Small, 2 by 2"]').click();
      if ((await picked()) !== "1:Small, 2 by 2") throw new Error(`after a size of the second widget: ${await picked()}`);
      await sheet.locator("button", { hasText: "Add to Home" }).click();
      await page.locator('.home-grid > .tile-widget.w-small[aria-label="Count again, Spacing Counter widget"]').waitFor();
      await page.locator(".topbar button", { hasText: "Done" }).click();
      await page.locator(".home-grid:not(.editing)").waitFor();
    } finally {
      const gone = await ownerApi("/capabilities/spacing-counter", "DELETE", { confirm: "spacing-counter" });
      if (gone.status !== 200) throw new Error(`deleting Spacing Counter: ${gone.status}`);
      await okJson("Home as it was", ownerApi("/home/layout", "PUT", { entries: before.layout.map(storedEntry), density: before.density }));
    }
  });

  await step("on a phone a tile moves by touch in Edit Home: held, a tool and a widget lift and land where the gap is, and the order holds after Done, a reload and on a desktop; a swipe that starts on a tile scrolls Home and lifts nothing; a lifted tile at the screen's bottom edge scrolls Home; in A–Z order a tool doesn't lift (#272)", async () => {
    const before = await okJson("Home", ownerApi("/home"));
    const orderBefore = (await okJson("the tools", ownerApi("/capabilities"))).map((c: any) => c.id);
    const dir = mkdtempSync(join(tmpdir(), "hewn-e2e-touch-"));
    cpSync(join(FIX, "widget-counter"), dir, { recursive: true });
    editJson(join(dir, "app.json"), (m) => Object.assign(m, { id: "touch-counter", name: "Touch Counter" }));
    const installed = await sv.admin("install", { name: "Touch Counter", purpose: "Touch", dir, wait: true });
    rmSync(dir, { recursive: true, force: true });
    if (installed.status !== "promoted") throw new Error(installed.log?.join("\n"));
    // A short phone, so Home is taller than the screen with a few tiles on it.
    const ctx = await browser.newContext({ viewport: { width: 390, height: 420 }, isMobile: true, hasTouch: true });
    try {
      await okJson("placing the widget", ownerApi("/home/widgets", "POST", { id: "touch-counter", widget: "count", size: "small" }));
      await ctx.addCookies(await page.context().cookies());
      const phone = await ctx.newPage();
      const cdp = await ctx.newCDPSession(phone);
      const touch = (type: "touchStart" | "touchMove" | "touchEnd" | "touchCancel", at?: { x: number; y: number }) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: at ? [{ x: Math.round(at.x), y: Math.round(at.y) }] : [] });
      const TILES = ".home-grid > .tile[data-id]:not([hidden]), .home-grid > .tile-widget[data-key]";
      const orderOf = (p: any): Promise<string[]> => p.evaluate((sel: string) => [...document.querySelectorAll<HTMLElement>(sel)].map((el) => el.dataset.id ?? el.dataset.key!), TILES);
      /** A point on the nth tile, `across` of its width from its left edge, in the phone's window. */
      const pointOn = async (n: number, across = 0.5) => {
        // (Edit Home's tiles never hold still, so the page scrolls to it itself.) Where the tile stands once Home's
        // tiles have slid to their places (A–Z, a move): a finger goes down where it sees one.
        await settled(phone);
        return phone.evaluate(([sel, n, across]: [string, number, number]) => {
          const el = document.querySelectorAll(sel)[n];
          const box = el.getBoundingClientRect();
          if (box.top < 70 || box.bottom > innerHeight - 70) el.scrollIntoView({ block: "center" });
          const r = el.getBoundingClientRect();
          return { x: r.left + r.width * across, y: r.top + r.height / 2 };
        }, [TILES, n, across] as [string, number, number]);
      };
      const state = () => phone.evaluate(() => ({ lifted: document.querySelectorAll(".tile-lifted").length, gaps: document.querySelectorAll(".tile-gap").length, y: Math.round(scrollY) }));
      const same = (what: string, got: string[], want: string[]) => {
        if (got.join(" ") !== want.join(" ")) throw new Error(`${what}: ${got.join(" ")}, not ${want.join(" ")}`);
      };
      const editHome = async () => {
        await phone.keyboard.press("e");
        await phone.locator(".home-grid.editing").waitFor();
      };
      const done = async () => {
        await phone.locator(".topbar button", { hasText: "Done" }).click();
        await phone.locator(".home-grid:not(.editing)").waitFor();
      };
      await phone.goto(`${web}/#/`);
      await phone.locator(".home-grid > .tile-widget[data-key]").waitFor();
      const start = await orderOf(phone);
      if (start.length < 4) throw new Error(`only ${start.length} tiles on Home`);
      const widgetKey = start.at(-1)!;
      await editHome();

      // A tool: held, it lifts; over the third tile's right half the gap is after that tile; let go, it lands there.
      const from = await pointOn(0);
      const to = await pointOn(2, 0.8);
      await touch("touchStart", from);
      await phone.waitForTimeout(400);
      let seen = await state();
      if (seen.lifted !== 1 || seen.gaps !== 1) throw new Error(`a held tool: ${JSON.stringify(seen)}`);
      same("a lifted tool keeps the order until it moves", await orderOf(phone), start);
      await touch("touchMove", to);
      await phone.screenshot({ path: shot("touch-move") });
      await touch("touchEnd");
      seen = await state();
      if (seen.lifted || seen.gaps) throw new Error(`after letting go: ${JSON.stringify(seen)}`);
      const moved = [start[1], start[2], start[0], ...start.slice(3)];
      same("the tool moved by touch", await orderOf(phone), moved);
      const left = await phone.evaluate((id: string) => document.querySelector<HTMLElement>(`.home-grid > .tile[data-id="${id}"]`)!.getAttribute("style"), start[0]);
      if (left) throw new Error(`the tile that landed keeps a style of its own: ${left}`);

      // A widget moves the same way: to the first tile's left half, so it is first. While it is held its gap is the
      // widget's own box, so nothing under it moves up.
      const last = moved.length - 1;
      // Its place in the grid's layout, not what is painted: Edit Home's tiles never hold still, and the page scrolls to the tile that is held.
      const boxOf = (sel: string) => phone.evaluate((sel: string) => { const el = document.querySelector<HTMLElement>(sel)!; return [el.offsetLeft, el.offsetTop, el.offsetWidth, el.offsetHeight].join(" "); }, sel);
      const widgetBox = await boxOf(`.home-grid > .tile-widget[data-key="${widgetKey}"]`);
      await touch("touchStart", await pointOn(last));
      await phone.waitForTimeout(400);
      if ((await state()).lifted !== 1) throw new Error("a held widget doesn't lift");
      const gapBox = await boxOf(".home-grid > .tile-gap");
      if (gapBox !== widgetBox) throw new Error(`a held widget's gap is ${gapBox}, not the widget's box ${widgetBox}`);
      await touch("touchMove", await pointOn(0, 0.2));
      await touch("touchEnd");
      const withWidget = [widgetKey, ...moved.slice(0, last)];
      same("the widget moved by touch", await orderOf(phone), withWidget);

      // A widget redrawn while it is held (its tool's data changed, and Home redraws it in Edit Home too): what the
      // finger went down on is gone from the page, and the tile still follows the finger and comes down when it
      // lifts. While the finger is on it the tile is no drag source for the browser's own drag.
      const WIDGET = `.home-grid > .tile-widget[data-key="${widgetKey}"]`;
      const widgetNow = () => phone.evaluate((sel: string) => { const el = document.querySelector<HTMLElement>(sel)!; return { words: el.textContent, draggable: el.draggable, left: parseFloat(el.style.left) }; }, WIDGET);
      const drawn = await widgetNow();
      if (!drawn.draggable) throw new Error("a widget at rest is no drag source");
      const on = await pointOn(0);
      await touch("touchStart", on);
      await phone.waitForTimeout(400);
      const heldNow = await widgetNow();
      if ((await state()).lifted !== 1 || heldNow.draggable) throw new Error(`a held widget: ${JSON.stringify({ ...(await state()), draggable: heldNow.draggable })}`);
      await okJson("counting", ownerApi("/capabilities/touch-counter/invoke", "POST", { operation: "increment", input: {} }));
      await phone.waitForFunction(([sel, was]: string[]) => document.querySelector(sel)!.textContent !== was, [WIDGET, drawn.words!], { timeout: 20_000 }).catch(() => {
        throw new Error("a held widget isn't redrawn when its tool's data changes");
      });
      await touch("touchMove", { x: on.x + 30, y: on.y + 10 });
      const follows = await widgetNow();
      if (Math.round(follows.left - heldNow.left) !== 30) throw new Error(`a widget redrawn while held doesn't follow the finger: its left went from ${heldNow.left} to ${follows.left}`);
      await touch("touchEnd");
      seen = await state();
      if (seen.lifted || seen.gaps) throw new Error(`a widget redrawn while held stays in the air: ${JSON.stringify(seen)}`);
      if (!(await widgetNow()).draggable) throw new Error("a widget that came down is no drag source any more");
      same("a widget held and let go where it stood", await orderOf(phone), withWidget);

      // A touch the system takes away moves nothing: the tile goes back where it stood.
      await touch("touchStart", await pointOn(1));
      await phone.waitForTimeout(400);
      await touch("touchMove", await pointOn(3, 0.8));
      seen = await state();
      if (seen.lifted !== 1 || seen.gaps !== 1) throw new Error(`a held tool before the touch is cancelled: ${JSON.stringify(seen)}`);
      await touch("touchCancel");
      seen = await state();
      if (seen.lifted || seen.gaps) throw new Error(`after a cancelled touch: ${JSON.stringify(seen)}`);
      same("a cancelled touch moves nothing", await orderOf(phone), withWidget);

      // A swipe that starts on a tile: Home scrolls, nothing lifts, nothing moves.
      await phone.evaluate(() => scrollTo(0, 0));
      const swipe = await pointOn(2);
      await touch("touchStart", swipe);
      for (let i = 1; i <= 6; i++) await touch("touchMove", { x: swipe.x, y: swipe.y - i * 25 });
      seen = await state();
      await touch("touchEnd");
      if (seen.lifted || seen.gaps) throw new Error(`a swipe on a tile lifted it: ${JSON.stringify(seen)}`);
      await phone.waitForFunction(() => scrollY > 20, undefined, { timeout: 3000 }).catch(() => {
        throw new Error("a swipe that starts on a tile doesn't scroll Home");
      });
      same("a swipe moves nothing", await orderOf(phone), withWidget);

      // A lifted tile held at the screen's bottom edge scrolls Home.
      await phone.evaluate(() => scrollTo(0, 0));
      const hold = await pointOn(1);
      await touch("touchStart", hold);
      await phone.waitForTimeout(400);
      await touch("touchMove", { x: hold.x, y: 410 });
      await phone.waitForFunction(() => scrollY > 20, undefined, { timeout: 3000 }).catch(() => {
        throw new Error("a lifted tile at the bottom edge doesn't scroll Home");
      });
      await touch("touchMove", hold);
      await touch("touchEnd");
      if ((await state()).lifted) throw new Error("the tile stays lifted after the edge");

      // Done saves it: the same order after a reload on the phone, and on a desktop.
      const landed = await orderOf(phone);
      await done();
      await phone.reload();
      await phone.locator(".home-grid > .tile-widget[data-key]").waitFor();
      same("the order after a reload", await orderOf(phone), landed);
      await page.goto(`${web}/#/`);
      await page.reload();
      await page.locator(".home-grid > .tile-widget[data-key]").waitFor();
      same("the order on a desktop", await orderOf(page), landed);

      // In A–Z order a tool lifts only to go into a folder (#271): nothing makes room for it, and let go on another
      // tile's edge it is where it was. A widget lifts and moves as ever.
      await editHome();
      await phone.locator('.topbar [aria-label="Order"] button', { hasText: "A–Z" }).click();
      const inAz = await orderOf(phone);
      const tool = inAz.findIndex((id) => id !== widgetKey);
      const other = inAz.findIndex((id, i) => i !== tool && id !== widgetKey);
      await touch("touchStart", await pointOn(tool));
      await phone.waitForTimeout(400);
      seen = await state();
      if (seen.lifted !== 1) throw new Error("in A–Z order a held tool doesn't lift");
      await touch("touchMove", await pointOn(other, 0.95));
      await touch("touchEnd");
      same("in A–Z order a tool let go on another's edge", await orderOf(phone), inAz);
      await touch("touchStart", await pointOn((await orderOf(phone)).indexOf(widgetKey)));
      await phone.waitForTimeout(400);
      seen = await state();
      await touch("touchEnd");
      if (seen.lifted !== 1) throw new Error("in A–Z order a held widget doesn't lift");
      await phone.locator('.topbar [aria-label="Order"] button', { hasText: "My order" }).click();
      await done();

      // "Move earlier" and "Move later" in a tile's menu, for a keyboard, a screen reader and anyone who can't drag: one
      // place in the run, saved at once. The first tile has no "Move earlier", the last no "Move later".
      await page.reload();
      await page.locator(".home-grid > .tile-widget[data-key]").waitFor();
      const menuOf = async (n: number) => {
        await page.locator(TILES).nth(n).click({ button: "right" });
        await page.locator(".menu.context").waitFor();
        // Its two moves on Home, one row (#389): the one it can't make is shown and can't be pressed.
        return page.locator(".menu.context .menu-pair button:not([disabled])").evaluateAll((bs: Element[]) => bs.map((b) => b.getAttribute("aria-label")));
      };
      const shut = async () => {
        await page.keyboard.press("Escape");
        await page.locator(".menu.context").waitFor({ state: "detached" });
      };
      const savedOrder = async () => (await okJson("Home", ownerApi("/home"))).layout.filter((e: any) => !e.hidden).map((e: any) => (e.type === "icon" ? e.id : e.key));
      const savedAs = async (what: string, want: string[]) => {
        for (let i = 0; i < 40 && (await savedOrder()).join() !== want.join(); i++) await page.waitForTimeout(100);
        same(what, await savedOrder(), want);
      };
      const run = await orderOf(page);
      same("the first tile's moves", await menuOf(0), ["Move later"]);
      await shut();
      same("the last tile's moves", await menuOf(run.length - 1), ["Move earlier"]);
      await shut();
      same("a middle tile's moves", await menuOf(1), ["Move earlier", "Move later"]);
      await page.locator('.menu.context button[aria-label="Move earlier"]').click();
      const earlier = [run[1], run[0], ...run.slice(2)];
      same("the order after Move earlier", await orderOf(page), earlier);
      await savedAs("the order saved after Move earlier", earlier);
      // A mouse's drag back to the order the menu's move began from is saved too: a drag is compared with the order
      // it started from, not with the one Home was drawn with. Then the menu's move again, for what follows. Read where
      // the tiles stay, once they have slid there.
      await settled(page);
      const [first, second] = [(await page.locator(TILES).nth(0).boundingBox())!, (await page.locator(TILES).nth(1).boundingBox())!];
      const grab = { x: first.x + first.width / 2, y: first.y + Math.min(first.height, 60) / 2 };
      const after = { x: second.x + second.width * 0.8, y: second.y + Math.min(second.height, 60) / 2 };
      await page.mouse.move(grab.x, grab.y);
      await page.mouse.down();
      await page.mouse.move(grab.x + 6, grab.y + 6, { steps: 3 });
      await page.mouse.move(after.x, after.y, { steps: 6 });
      // (A real drag says where it is again and again; the browser's test drag says it once for a move that stays on an element.)
      await page.mouse.move(after.x + 1, after.y);
      await page.mouse.up();
      same("the order after a drag back", await orderOf(page), run);
      await savedAs("the order saved after a drag back to where the menu's move began", run);
      await menuOf(1);
      await page.locator('.menu.context button[aria-label="Move earlier"]').click();
      await savedAs("the order saved after Move earlier, again", earlier);
      // From the keyboard: Shift+F10 opens the focused tile's menu, and after a move the focus is on that tile again,
      // at its new place, so the next move starts from it.
      const viaKeys = async (line: string) => {
        await page.keyboard.press("Shift+F10");
        await page.locator(".menu.context").waitFor();
        for (let i = 0; i < 14 && (await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent)) !== line; i++) await page.keyboard.press("ArrowDown");
        await page.keyboard.press("Enter");
        await page.locator(".menu.context").waitFor({ state: "detached" });
        return page.evaluate(() => {
          // On the tile's open action, a button of its own (hewn #403): the tile is what it opens.
          const el = document.activeElement as HTMLElement | null;
          const tile = el?.matches(".tile-open") ? el.parentElement : el;
          return tile?.dataset.id ?? tile?.dataset.key ?? el?.tagName;
        });
      };
      await page.locator(TILES).nth(0).focus();
      if ((await viaKeys("Move later")) !== earlier[0]) throw new Error("after Move later from the keyboard the focus isn't on the moved tile");
      same("the order after Move later from the keyboard", await orderOf(page), run);
      if ((await viaKeys("Move earlier")) !== earlier[0]) throw new Error("after Move earlier from the keyboard the focus isn't on the moved tile");
      same("the order after Move earlier from the keyboard", await orderOf(page), earlier);
      await savedAs("the order saved after the keyboard's two moves", earlier);
      // A widget moves the same way.
      const was = earlier.indexOf(widgetKey);
      const later = was < earlier.length - 1;
      await menuOf(was);
      await page.locator(`.menu.context button[aria-label="${later ? "Move later" : "Move earlier"}"]`).click();
      const dest = was + (later ? 1 : -1);
      const swapped = [...earlier];
      [swapped[was], swapped[dest]] = [swapped[dest], swapped[was]];
      same("the order after a widget's move", await orderOf(page), swapped);
      await savedAs("the order saved after a widget's move", swapped);
      // In A–Z order a tool's menu has neither; a widget's still has them.
      const laid = await okJson("Home", ownerApi("/home"));
      await okJson("A–Z", ownerApi("/home/layout", "PUT", { entries: laid.layout.map(storedEntry), sort: "az" }));
      await page.reload();
      await page.locator(".home-grid > .tile-widget[data-key]").waitFor();
      const az = await orderOf(page);
      same("a tool's moves in A–Z order", await menuOf(az.findIndex((id) => id !== widgetKey)), []);
      await shut();
      if (!(await menuOf(az.indexOf(widgetKey))).length) throw new Error("in A–Z order a widget's menu has no Move earlier or Move later");
      await shut();
    } finally {
      await ctx.close();
      const gone = await ownerApi("/capabilities/touch-counter", "DELETE", { confirm: "touch-counter" });
      if (gone.status !== 200) throw new Error(`deleting Touch Counter: ${gone.status}`);
      await okJson("Home's layout as it was", ownerApi("/home/layout", "PUT", { entries: before.layout.map(storedEntry), sort: null }));
      await okJson("the tools' order as it was", ownerApi("/home/order", "PUT", { ids: orderBefore }));
    }
  });

  await step("Edit Home's way in and a widget's sizes: the edit glyph in the window's corner opens it, and Home's last row ends above it, in a narrow window and on a phone; the size tag shows the shape and opens the row of shapes; the corner's drag snaps an outline to a shape and sets it; the same row is in the widget's menu; the add sheet shows every size side by side and adds the pressed one; on a phone too, where a finger drags the corner and a small bar says the sizes don't all fit (#269)", async () => {
    const before = await okJson("Home", ownerApi("/home"));
    const orderBefore = (await okJson("the tools", ownerApi("/capabilities"))).map((c: any) => c.id);
    const dir = mkdtempSync(join(tmpdir(), "hewn-e2e-edit-"));
    cpSync(join(FIX, "widget-counter"), dir, { recursive: true });
    editJson(join(dir, "app.json"), (m) => Object.assign(m, { id: "edit-counter", name: "Edit Counter", widgets: m.widgets.map((w: any) => ({ ...w, sizes: ["small", "medium", "large"] })) }));
    const installed = await sv.admin("install", { name: "Edit Counter", purpose: "Edit Home", dir, wait: true });
    rmSync(dir, { recursive: true, force: true });
    if (installed.status !== "promoted") throw new Error(installed.log?.join("\n"));
    const sizesOnHome = async () => (await okJson("Home", ownerApi("/home"))).layout.filter((e: any) => e.type === "widget" && e.id === "edit-counter").map((e: any) => e.size).join(" ");
    const WIDGET = '.home-grid > .tile-widget[aria-label="Count, Edit Counter widget"]';
    // A size's box as Home draws it at its spacing (Between unless picked): the spec's box (158 × 158, 338 × 158,
    // 338 × 354) scaled to cover 2 columns, or 4 for a medium or large one (3 where the row has 3), icon edge to icon edge.
    const boxFor = (p: any, size: string) =>
      p.evaluate((size: string) => {
        const css = getComputedStyle(document.querySelector(".home-grid")!);
        const [w, h] = ({ small: [158, 158], medium: [338, 158], large: [338, 354] } as Record<string, number[]>)[size];
        const step = parseFloat(css.getPropertyValue("--step"));
        const cols = Math.min(parseFloat(css.getPropertyValue("--cap")), parseFloat(css.getPropertyValue("--fit")));
        const k = Math.min(size === "small" ? 2 : 4, cols);
        const s = Math.max(1, ((k - 1) * step + 68) / w);
        return `${Math.round(w * s)}×${Math.round(h * s)}`;
      }, size);
    const boxOf = async (p: any, selector: string) => {
      const b = (await p.locator(selector).first().boundingBox())!;
      return `${Math.round(b.width)}×${Math.round(b.height)}`;
    };
    try {
      await okJson("placing the widget", ownerApi("/home/widgets", "POST", { id: "edit-counter", widget: "count", size: "small" }));
      await page.goto(`${web}/#/`);
      await page.reload();
      await page.locator(WIDGET).waitFor();

      // The way in: the edit glyph pinned to the window's bottom right corner; gone while Edit Home is open. Its
      // tooltip is the design system's part: the element right after it, which its aria-describedby names, and no title.
      const way = await page.evaluate(() => {
        const b = document.querySelector(".home-edit")!;
        const tip = b.nextElementSibling as HTMLElement | null;
        const r = b.getBoundingClientRect();
        return {
          name: b.getAttribute("aria-label"),
          title: b.getAttribute("title"),
          tip: tip?.matches('.tip[role="tooltip"]') && tip.id === b.getAttribute("aria-describedby") ? tip.textContent : null,
          shows: tip ? getComputedStyle(tip).visibility : "",
          right: Math.round(innerWidth - r.right),
          bottom: Math.round(innerHeight - r.bottom),
          size: Math.round(r.width),
          fixed: getComputedStyle(b).position,
        };
      });
      if (way.name !== "Edit Home" || way.title !== null || way.tip !== "Edit Home (E)" || way.shows !== "hidden" || way.fixed !== "fixed" || way.size !== 36 || way.right > 24 || way.bottom > 24) throw new Error(`the way into Edit Home: ${JSON.stringify(way)}`);
      // Under the pointer the tooltip shows after a moment, over the button and inside the window. Escape puts it
      // away until the pointer has left the button; then it is ready again, not showing.
      const tipNow = () =>
        page.evaluate(() => {
          const t = document.querySelector<HTMLElement>(".home-edit + .tip")!;
          const [r, b, look] = [t.getBoundingClientRect(), document.querySelector(".home-edit")!.getBoundingClientRect(), getComputedStyle(t)];
          return { words: t.textContent, hidden: t.hidden, shows: !t.hidden && look.visibility === "visible" && look.opacity === "1", over: r.bottom <= b.top && r.left >= 0 && r.right <= innerWidth && r.top >= 0 };
        });
      await page.locator(".home-edit").hover();
      await page.waitForFunction(() => getComputedStyle(document.querySelector(".home-edit + .tip")!).opacity === "1", undefined, { timeout: 5000 }).catch(() => {});
      let tip = await tipNow();
      if (!tip.shows || !tip.over) throw new Error(`the way in's tooltip under the pointer: ${JSON.stringify(tip)}`);
      await page.keyboard.press("Escape");
      tip = await tipNow();
      if (!tip.hidden) throw new Error(`Escape leaves the way in's tooltip: ${JSON.stringify(tip)}`);
      await page.mouse.move(20, 300);
      await page.waitForFunction(() => !document.querySelector<HTMLElement>(".home-edit + .tip")!.hidden, undefined, { timeout: 5000 }).catch(() => {});
      tip = await tipNow();
      if (tip.hidden || tip.shows) throw new Error(`the pointer gone, the way in's tooltip: ${JSON.stringify(tip)}`);
      // The pointer may go from the button onto the tooltip, which stays. Escape puts it away from there too, though
      // the button was left before the key: the pointer's next move makes it ready, and the button shows it again.
      const shown = () => page.waitForFunction(() => getComputedStyle(document.querySelector(".home-edit + .tip")!).opacity === "1", undefined, { timeout: 5000 }).catch(() => {});
      await page.locator(".home-edit").hover();
      await shown();
      const onTip = await page.evaluate(() => {
        const r = document.querySelector(".home-edit + .tip")!.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      await page.mouse.move(onTip.x, onTip.y, { steps: 6 });
      await page.waitForTimeout(300);
      tip = await tipNow();
      const onIt = await page.evaluate(() => [document.querySelector(".home-edit + .tip")!.matches(":hover"), document.querySelector(".home-edit")!.matches(":hover")].join());
      if (!tip.shows || onIt !== "true,false") throw new Error(`the pointer on the way in's tooltip: ${JSON.stringify(tip)} ${onIt}`);
      for (let i = 0; i < 2; i++) await page.keyboard.press("Escape");
      await page.waitForTimeout(600);
      tip = await tipNow();
      if (tip.shows) throw new Error(`Escape, the pointer on it, leaves the way in's tooltip: ${JSON.stringify(tip)}`);
      // A pointer that hardly moves, still where the tooltip stood, doesn't bring it back.
      for (const [dx, dy] of [[1, 0], [2, 1], [0, -6]]) await page.mouse.move(onTip.x + dx, onTip.y + dy);
      await page.waitForTimeout(700);
      tip = await tipNow();
      if (!tip.hidden || tip.shows) throw new Error(`the pointer moved a little on where the way in's tooltip stood, after Escape: ${JSON.stringify(tip)}`);
      await page.mouse.move(20, 300, { steps: 3 });
      await page.waitForFunction(() => !document.querySelector<HTMLElement>(".home-edit + .tip")!.hidden, undefined, { timeout: 5000 }).catch(() => {});
      tip = await tipNow();
      if (tip.hidden || tip.shows) throw new Error(`the pointer gone from the way in's tooltip: ${JSON.stringify(tip)}`);
      await page.locator(".home-edit").hover();
      await shown();
      tip = await tipNow();
      if (!tip.shows) throw new Error(`the way in's tooltip after Escape on the tooltip itself: ${JSON.stringify(tip)}`);
      await page.mouse.move(20, 300);
      // The keyboard's focus shows it too, at once (#376).
      let reached = false;
      for (let i = 0; i < 200 && !reached; i++) {
        await page.keyboard.press("Tab");
        reached = await page.evaluate(() => document.activeElement?.matches(".home-edit") ?? false);
      }
      if (!reached) throw new Error("Tab doesn't reach the way into Edit Home");
      await page.waitForFunction(() => getComputedStyle(document.querySelector(".home-edit + .tip")!).opacity === "1", undefined, { timeout: 5000 }).catch(() => {});
      tip = await tipNow();
      if (!tip.shows || !tip.over || tip.words !== "Edit Home (E)") throw new Error(`the way in's tooltip on the keyboard's focus: ${JSON.stringify(tip)}`);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      // Edit Home's tiles wiggle, and a click waits for a target that stands still: no motion from here on.
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.locator(".home-edit").click();
      await page.locator(".home-grid.editing").waitFor();
      if (await page.locator(".home-edit").isVisible()) throw new Error("the way in still shows in Edit Home");

      // The size tag is the widget's shape; a tap opens the row of shapes it comes in, the one in use pressed.
      const tag = page.locator(`${WIDGET} .size-tag`);
      if ((await tag.getAttribute("aria-label")) !== "Size: Small, 2 by 2" || (await tag.locator(".size-shape").count()) !== 1 || (await tag.innerText()).trim()) throw new Error(`the size tag: ${await tag.getAttribute("aria-label")} "${await tag.innerText()}"`);
      // What it opens is no menu: the tag says it is open and names the row while it is, and no longer once it is shut.
      const said = () => tag.evaluate((t: Element) => [t.getAttribute("aria-haspopup"), t.getAttribute("aria-expanded"), t.getAttribute("aria-controls") === (t.parentElement!.querySelector(".size-pop")?.id ?? null)].join());
      if ((await said()) !== ",false,true") throw new Error(`the size tag, shut, says: ${await said()}`);
      await tag.click();
      const row = page.locator(`${WIDGET} .size-pop .size-shapes button`);
      const shapes = (await row.evaluateAll((bs: Element[]) => bs.map((b) => `${b.getAttribute("aria-label")}:${b.getAttribute("aria-pressed")}`))).join(" | ");
      if (shapes !== "Small, 2 by 2:true | Medium, 4 by 2:false | Large, 4 by 4:false") throw new Error(`the row of shapes: ${shapes}`);
      if ((await said()) !== ",true,true" || !(await page.locator(`${WIDGET} .size-pop`).getAttribute("id"))) throw new Error(`the size tag, open, says: ${await said()}`);
      await page.screenshot({ path: shot("edit-home-sizes") });
      // Esc shuts the row, not Edit Home.
      await page.keyboard.press("Escape");
      if ((await page.locator(".size-pop").count()) || !(await page.locator(".home-grid.editing").count())) throw new Error("Esc on the row of shapes");
      if ((await said()) !== ",false,true") throw new Error(`the size tag, shut again, says: ${await said()}`);
      // Tab walks the row and, past its last shape, takes the focus on: the row shuts then, and Edit Home stays.
      await tag.click();
      for (let i = 0; i < 2; i++) await page.keyboard.press("Tab");
      if ((await page.locator(".size-pop").count()) !== 1) throw new Error("the row shut while the focus was still in it");
      await page.keyboard.press("Tab");
      await page.locator(".size-pop").waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
      if ((await page.locator(".size-pop").count()) || !(await page.locator(".home-grid.editing").count())) throw new Error("Tab past the row of shapes leaves it open");
      await tag.click();
      await row.nth(2).click();
      if ((await page.locator(".size-pop").count()) !== 0) throw new Error("the row stays open after a pick");
      if ((await boxOf(page, WIDGET)) !== (await boxFor(page, "large")) || (await tag.getAttribute("aria-label")) !== "Size: Large, 4 by 4") throw new Error(`after picking Large: ${await boxOf(page, WIDGET)}, ${await tag.getAttribute("aria-label")}`);
      // With motion on, a pick grows or shrinks the widget into its new box (a view transition, morph in motion.js):
      // once it's done the widget is at its box, the names it gave Home's tiles are cleared and so is html.home-morph.
      // (Clicked from the page: in Edit Home the tiles wiggle, and a click waits for a target that stands still.)
      await page.emulateMedia({ reducedMotion: "no-preference" });
      try {
        for (const [i, size] of [[1, "medium"], [2, "large"]] as const) {
          await page.evaluate(() => {
            const w = window as any;
            w.morphed = false;
            new MutationObserver(() => document.documentElement.classList.contains("home-morph") && (w.morphed = true)).observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
          });
          await tag.evaluate((el: HTMLElement) => el.click());
          await row.nth(i).evaluate((el: HTMLElement) => el.click());
          await page.waitForFunction(() => (window as any).morphed && !document.documentElement.classList.contains("home-morph"), null, { timeout: 5000 }).catch(() => {});
          const after = await page.evaluate(() => ({
            morphed: (window as any).morphed,
            morphing: document.documentElement.classList.contains("home-morph"),
            named: [...document.querySelectorAll<HTMLElement>(".home-grid > *")].filter((el) => el.style.viewTransitionName).length,
          }));
          // Its layout box: with motion on it wiggles, and a turned box's bounding box is larger.
          const box = await page.locator(WIDGET).first().evaluate((el: HTMLElement) => `${el.offsetWidth}×${el.offsetHeight}`);
          if (!after.morphed || after.morphing || after.named || box !== (await boxFor(page, size))) throw new Error(`a pick of ${size} with motion on: ${JSON.stringify({ ...after, box })}`);
        }
      } finally {
        await page.emulateMedia({ reducedMotion: "reduce" });
      }

      // The corner: dragged towards the medium box, an outline snaps to it; letting go sets the size.
      const grip = (await page.locator(`${WIDGET} .resize-grip`).boundingBox())!;
      const at = (await page.locator(WIDGET).boundingBox())!;
      await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
      await page.mouse.down();
      await page.mouse.move(at.x + 320, at.y + 170, { steps: 4 });
      if ((await boxOf(page, `${WIDGET} .resize-outline`)) !== (await boxFor(page, "medium"))) throw new Error(`the outline at the medium box: ${await boxOf(page, `${WIDGET} .resize-outline`)}`);
      if ((await boxOf(page, WIDGET)) !== (await boxFor(page, "large"))) throw new Error("the widget changed size before the corner was let go");
      await page.mouse.up();
      if ((await page.locator(".resize-outline").count()) || (await boxOf(page, WIDGET)) !== (await boxFor(page, "medium"))) throw new Error(`after the corner's drag: ${await boxOf(page, WIDGET)}`);
      // In Edit Home a widget has no menu (the owner's smoke pass of 0.4.17): a right-click opens none, and its size stays
      // the tag's and the corner's to change.
      await page.locator(WIDGET).click({ button: "right", position: { x: 20, y: 20 } });
      await page.waitForTimeout(250);
      if ((await page.locator(".menu.context").count()) || !(await page.locator(".home-grid.editing").count()) || (await boxOf(page, WIDGET)) !== (await boxFor(page, "medium"))) throw new Error(`in Edit Home, a right-click on the widget: menus ${await page.locator(".menu.context").count()}, ${await boxOf(page, WIDGET)}`);
      await page.locator(".topbar button", { hasText: "Done" }).click();
      await page.locator(`.home-grid:not(.editing) > .tile-widget`).first().waitFor();
      if ((await sizesOnHome()) !== "medium") throw new Error(`Done saved ${await sizesOnHome()}`);

      // Outside Edit Home the same row is in the widget's menu (#389: under its row of glyphs, above its moves, with
      // More, then Remove widget apart at the end); a pick is saved at once.
      await page.locator(WIDGET).click({ button: "right" });
      const menu = page.locator(".menu.context");
      await menu.waitFor();
      const lines = await menu.evaluate((m: Element) => [...m.children].map((el) => (el.matches(".size-shapes") ? "[sizes]" : el.matches(".menu-icons") ? `[${[...el.children].map((b) => b.textContent).join(",")}]` : el.matches(".menu-pair") ? "[moves]" : el.tagName === "HR" ? (el.classList.contains("apart") ? "--" : "-") : el.textContent)).join(" "));
      if (!/^\[Refresh,Open,(Options,)?Change\] - \[sizes\] \[moves\] - More -- Remove widget$/.test(lines)) throw new Error(`the widget's menu: ${lines}`);
      // In a menu the shapes are its radio items, the one in use checked; the arrow keys walk them with the other lines.
      const items = (await menu.locator(".size-shapes button").evaluateAll((bs: Element[]) => bs.map((b) => `${b.getAttribute("role")} ${b.getAttribute("aria-label")}:${b.getAttribute("aria-checked")}${b.hasAttribute("aria-pressed") ? " pressed" : ""}`))).join(" | ");
      if (items !== "menuitemradio Small, 2 by 2:false | menuitemradio Medium, 4 by 2:true | menuitemradio Large, 4 by 4:false") throw new Error(`the menu's row of shapes: ${items}`);
      // From Remove widget, up past More and its row of moves (one line) to the last shape.
      await page.keyboard.press("End");
      await page.keyboard.press("ArrowUp");
      await page.keyboard.press("ArrowUp");
      await page.keyboard.press("ArrowUp");
      if ((await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))) !== "Large, 4 by 4") throw new Error("the arrow keys don't reach the menu's row of shapes");
      // Picked from the keyboard: the menu goes, and the focus is on the widget's tile again, not on nothing.
      await page.keyboard.press("Enter");
      await menu.waitFor({ state: "detached" });
      if ((await boxOf(page, WIDGET)) !== (await boxFor(page, "large"))) throw new Error(`after the menu's Large, from the keyboard: ${await boxOf(page, WIDGET)}`);
      const focused = await page.evaluate(() => `${document.activeElement?.tagName}.${document.activeElement?.className} in ${document.activeElement?.parentElement?.className}`);
      if (!/^BUTTON\.tile-open in tile-widget w-large/.test(focused)) throw new Error(`after a size picked in the menu from the keyboard the focus is on ${focused}`);
      await page.locator(WIDGET).click({ button: "right" });
      await menu.waitFor();
      await menu.locator('.size-shapes button[aria-label="Small, 2 by 2"]').click();
      if (await menu.count()) throw new Error("the menu stays open after a size is picked");
      if ((await boxOf(page, WIDGET)) !== (await boxFor(page, "small"))) throw new Error(`after the menu's Small: ${await boxOf(page, WIDGET)}`);
      for (let i = 0; (await sizesOnHome()) !== "small"; i++) {
        if (i > 20) throw new Error(`the menu's size isn't saved: ${await sizesOnHome()}`);
        await page.waitForTimeout(100);
      }

      // The add sheet: every size side by side, the pressed one added.
      await page.keyboard.press("e");
      await page.locator(".home-grid.editing").waitFor();
      await page.locator(".topbar button", { hasText: "+ Add widget" }).click();
      const sheet = page.locator("dialog[open]");
      await sheet.locator(".size-strip .size-pick").first().waitFor();
      await sheet.locator(".chip", { hasText: "Edit Counter" }).click();
      // Tools only, as chips: no All, and no second row of widget names (a tool's widgets stand one under another).
      if (await sheet.locator(".chip", { hasText: /^All$/ }).count()) throw new Error("the add sheet still has All");
      if (await sheet.locator(".segmented").count()) throw new Error("the add sheet still has a row of widget names");
      const picks = sheet.locator(".size-strip .size-pick > button");
      const offered = (await picks.evaluateAll((bs: Element[]) => bs.map((b) => `${b.getAttribute("aria-label")}:${b.getAttribute("aria-pressed")}`))).join(" | ");
      if (offered !== "Small, 2 by 2:false | Medium, 4 by 2:true | Large, 4 by 4:false") throw new Error(`the add sheet's sizes: ${offered}`);
      if (await sheet.locator(".segmented", { hasText: "Medium" }).count()) throw new Error("the add sheet still has a size switch");
      await sheet.locator(".size-strip .jw").nth(2).waitFor();
      // On a desktop the sizes fit side by side: no bar under them (it is measured once the row is laid out, a frame on).
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      if (!(await sheet.locator(".size-stage > .scroll-bar").evaluate((b: HTMLElement) => b.hidden))) throw new Error("the add sheet shows a scroll bar though its sizes fit");
      await page.screenshot({ path: shot("add-widget-sizes") });
      await picks.nth(2).click();
      if ((await picks.nth(2).getAttribute("aria-pressed")) !== "true" || (await picks.nth(1).getAttribute("aria-pressed")) !== "false") throw new Error("a tap on a size doesn't pick it");
      await sheet.locator("button", { hasText: "Add to Home" }).click();
      await page.locator(WIDGET).nth(1).waitFor();
      if ((await sizesOnHome()) !== "small large") throw new Error(`after Add to Home: ${await sizesOnHome()}`);
      await page.locator(".topbar button", { hasText: "Done" }).click();
      await page.locator(`.home-grid:not(.editing) > .tile-widget`).first().waitFor();

      // Scrolled to Home's end, a name in the last row ends above the way in, which is pinned in the corner: where a
      // name in the last row would end is New's name moved to that row. In a window narrow enough that Home's last
      // column reaches the corner (700 px, 7 columns), short enough that Home scrolls; then on a phone, below.
      const homeEnd = async (p: any) => {
        await p.waitForTimeout(300);
        await p.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
        await p.waitForTimeout(300);
        return p.evaluate(() => {
          const [way, grid, add] = [document.querySelector(".home-edit")!, document.querySelector(".home-grid")!, document.querySelector('.home-grid > a[href="#/new"]')!];
          const [w, g, a, name] = [way.getBoundingClientRect(), grid.getBoundingClientRect(), add.getBoundingClientRect(), add.querySelector(".tile-label")!.getBoundingClientRect()];
          return { scrolls: document.documentElement.scrollHeight > innerHeight, atEnd: Math.abs(scrollY + innerHeight - document.documentElement.scrollHeight) < 2, way: Math.round(w.top), name: Math.round(g.bottom - a.height + (name.bottom - a.top)) };
        });
      };
      const viewport = page.viewportSize();
      await page.setViewportSize({ width: 700, height: 420 });
      try {
        const end = await homeEnd(page);
        if (!end.scrolls || !end.atEnd || end.name > end.way) throw new Error(`in a 700 px window, Home's last row against the way into Edit Home: ${JSON.stringify(end)}`);
      } finally {
        await page.setViewportSize(viewport);
      }

      // On a phone: the way in is there, and a tap on the tag opens the row.
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: "reduce" });
      try {
        await ctx.addCookies(await page.context().cookies());
        const phone = await ctx.newPage();
        await phone.goto(`${web}/#/`);
        await phone.locator(WIDGET).first().waitFor();
        // Home's end on a phone, short enough that Home scrolls (as in the 700 px window above).
        await phone.setViewportSize({ width: 390, height: 420 });
        const end = await homeEnd(phone);
        if (!end.scrolls || !end.atEnd || end.name > end.way) throw new Error(`on a phone, Home's last row against the way into Edit Home: ${JSON.stringify(end)}`);
        await phone.setViewportSize({ width: 390, height: 844 });
        await phone.locator(".home-edit").tap();
        await phone.locator(".home-grid.editing").waitFor();
        await phone.locator(`${WIDGET} .size-tag`).first().tap();
        await phone.locator(`${WIDGET} .size-pop .size-shapes button[aria-label="Medium, 4 by 2"]`).tap();
        if ((await boxOf(phone, WIDGET)) !== (await boxFor(phone, "medium"))) throw new Error(`on a phone, after the row's Medium: ${await boxOf(phone, WIDGET)}`);
        if (await phone.evaluate(() => document.documentElement.scrollWidth > innerWidth)) throw new Error("on a phone Edit Home scrolls sideways");
        await phone.screenshot({ path: shot("edit-home-sizes-phone"), fullPage: true });
        // A finger drags the corner too: the outline snaps to the small box, and letting go sets it. The tile isn't lifted.
        const cdp = await ctx.newCDPSession(phone);
        const touch = (type: "touchStart" | "touchMove" | "touchEnd", at?: { x: number; y: number }) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: at ? [{ x: Math.round(at.x), y: Math.round(at.y) }] : [] });
        await phone.locator(`${WIDGET} .resize-grip`).first().scrollIntoViewIfNeeded();
        const corner = (await phone.locator(`${WIDGET} .resize-grip`).first().boundingBox())!;
        const tileAt = (await phone.locator(WIDGET).first().boundingBox())!;
        const [from, to] = [{ x: corner.x + corner.width / 2, y: corner.y + corner.height / 2 }, { x: tileAt.x + 150, y: tileAt.y + 150 }];
        // At a finger's pace, and at rest before it lifts. Thrown across in a few milliseconds and let go at once, the
        // browser takes it for a fling, and on Linux it gives the next tap within a second no click (as after any fling).
        await touch("touchStart", from);
        for (let i = 1; i <= 5; i++) {
          await touch("touchMove", { x: from.x + ((to.x - from.x) * i) / 5, y: from.y + ((to.y - from.y) * i) / 5 });
          await phone.waitForTimeout(40);
        }
        await phone.waitForTimeout(200);
        if ((await phone.locator(".resize-outline").count()) !== 1 || (await boxOf(phone, `${WIDGET} .resize-outline`)) !== (await boxFor(phone, "small")) || (await phone.locator(".tile-lifted").count())) throw new Error(`a finger on the corner: ${await phone.locator(".resize-outline").count()} outline, ${await phone.locator(".tile-lifted").count()} lifted`);
        await touch("touchEnd");
        if ((await phone.locator(".resize-outline").count()) || (await boxOf(phone, WIDGET)) !== (await boxFor(phone, "small"))) throw new Error(`on a phone, after the corner's drag: ${await boxOf(phone, WIDGET)}`);
        // The add sheet on a phone: the sizes don't fit side by side, so a small bar under them shows how much is in
        // view, and follows the row as it scrolls.
        await phone.locator(".topbar button", { hasText: "+ Add widget" }).tap();
        const added = phone.locator("dialog[open]");
        await added.locator(".chip", { hasText: "Edit Counter" }).tap();
        await added.locator(".size-strip .jw").nth(2).waitFor();
        const barNow = () =>
          added.locator(".size-stage").evaluate((stage: HTMLElement) => {
            const [bar, row] = [stage.querySelector<HTMLElement>(".scroll-bar")!, stage.querySelector<HTMLElement>(".size-strip")!];
            const [t, b] = [bar.querySelector("i")!.getBoundingClientRect(), bar.getBoundingClientRect()];
            return { hidden: bar.hidden, left: Math.round(t.left - b.left), right: Math.round(b.right - t.right), share: t.width / b.width, fits: row.scrollWidth <= row.clientWidth, seen: row.clientWidth / row.scrollWidth };
          });
        await added.locator(".size-stage > .scroll-bar").waitFor({ timeout: 5000 }).catch(() => {});
        const atStart = await barNow();
        if (atStart.hidden || atStart.fits || atStart.left !== 0 || atStart.right < 8 || Math.abs(atStart.share - atStart.seen) > 0.02) throw new Error(`the add sheet's bar on a phone: ${JSON.stringify(atStart)}`);
        await phone.screenshot({ path: shot("add-widget-sizes-phone") });
        await added.locator(".size-strip").evaluate((row: HTMLElement) => (row.scrollLeft = row.scrollWidth));
        await phone.waitForFunction(() => document.querySelector<HTMLElement>("dialog[open] .scroll-bar > i")!.getBoundingClientRect().left > document.querySelector("dialog[open] .scroll-bar")!.getBoundingClientRect().left + 8, undefined, { timeout: 5000 }).catch(() => {});
        const atEnd = await barNow();
        if (atEnd.left < 8 || atEnd.right > 1) throw new Error(`the add sheet's bar, the row scrolled to its end: ${JSON.stringify(atEnd)}`);
      } finally {
        await ctx.close();
      }
    } finally {
      await page.emulateMedia({ reducedMotion: "no-preference" });
      const gone = await ownerApi("/capabilities/edit-counter", "DELETE", { confirm: "edit-counter" });
      if (gone.status !== 200) throw new Error(`deleting Edit Counter: ${gone.status}`);
      await okJson("Home's layout as it was", ownerApi("/home/layout", "PUT", { entries: before.layout.map(storedEntry), sort: null }));
      await okJson("the tools' order as it was", ownerApi("/home/order", "PUT", { ids: orderBefore }));
    }
  });

  await step("the owner's first smoke round of 0.4.17: Refresh in a widget's menu shows Hewn's loader over the widget at once until the answer is in; in Edit Home a click on a widget opens nothing; an open folder whose last row has a name on two lines keeps as much room under it as under a name on one, once it has grown out of its tile, on a desktop and a phone; a size's shape is one drawing with the box in its middle; Edit Home's bars stand equally far apart, on a desktop and a phone, and its wiggle swings in 0.18 s (the second smoke round)", async () => {
    const before = await okJson("Home", ownerApi("/home"));
    const orderBefore = (await okJson("the tools", ownerApi("/capabilities"))).map((c: any) => c.id);
    for (const [id, name] of [["smoke-counter", "Smoke Counter"], ["smoke-planner", "Smoke Planner"]]) {
      const dir = mkdtempSync(join(tmpdir(), "hewn-e2e-smoke-"));
      cpSync(join(FIX, "widget-counter"), dir, { recursive: true });
      editJson(join(dir, "app.json"), (m) => Object.assign(m, { id, name, widgets: m.widgets.map((w: any) => ({ ...w, sizes: ["small", "large"] })) }));
      const installed = await sv.admin("install", { name, purpose: "Smoke round", dir, wait: true });
      rmSync(dir, { recursive: true, force: true });
      if (installed.status !== "promoted") throw new Error(installed.log?.join("\n"));
    }
    const WIDGET = '.home-grid > .tile-widget[aria-label="Count, Smoke Counter widget"]';
    const REFRESH = /\/api\/home\/widgets\/[^/]+\/refresh/;
    try {
      await okJson("placing the widget", ownerApi("/home/widgets", "POST", { id: "smoke-counter", widget: "count", size: "large" }));
      await page.goto(`${web}/#/`);
      await page.reload();
      await page.locator(WIDGET).waitFor();
      await page.emulateMedia({ reducedMotion: "reduce" });

      // Refresh from the widget's menu: the loader at once, the drawing dimmed under it, both gone once the answer is in.
      // A second Refresh while the first is on its way waits under the same loader and asks Hewn nothing more.
      let answer = () => {};
      let asked = 0;
      await page.route(REFRESH, async (route: any) => (asked++, await new Promise<void>((done) => (answer = done)), route.continue()));
      await page.locator(WIDGET).click({ button: "right" });
      await page.getByRole("menuitem", { name: "Refresh" }).click();
      await page.locator(`${WIDGET} > .wait-center > .loader`).waitFor({ timeout: 250 });
      if (!(await page.locator(`${WIDGET}.refreshing`).count())) throw new Error("a refreshing widget isn't dimmed under the loader");
      await page.locator(WIDGET).click({ button: "right" });
      await page.getByRole("menuitem", { name: "Refresh" }).click();
      await page.waitForTimeout(300);
      const loaders = await page.locator(`${WIDGET} > .wait-center`).count();
      if (loaders !== 1 || asked !== 1) throw new Error(`a second Refresh during the first: ${loaders} loaders, ${asked} requests`);
      answer();
      await page.locator(`${WIDGET} .loader`).waitFor({ state: "detached" });
      if (await page.locator(`${WIDGET}.refreshing`).count()) throw new Error("the widget stays dimmed after its refresh");
      await page.unroute(REFRESH);

      // In Edit Home a click on the widget opens nothing, and Edit Home stays.
      await page.locator(".home-edit").click();
      await page.locator(".home-grid.editing").waitFor();
      const box = (await page.locator(WIDGET).boundingBox())!;
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 3);
      await page.waitForTimeout(400);
      if (!page.url().endsWith("#/") || !(await page.locator(".home-grid.editing").count())) throw new Error(`a click on a widget in Edit Home went to ${page.url()}`);
      // The size tag's shape: one SVG, the large box in the middle of its field.
      const shape = await page.locator(`${WIDGET} .size-tag svg.size-shape`).evaluate((s: SVGSVGElement) => {
        const [field, fill] = [...s.querySelectorAll("rect")].map((r) => ["x", "y", "width", "height"].map((k) => Number(r.getAttribute(k))));
        return { side: s.viewBox.baseVal.width, field, fill };
      });
      const mid = (r: number[], i: number) => r[i] + r[i + 2] / 2;
      if (mid(shape.fill, 0) !== shape.side / 2 || mid(shape.fill, 1) !== shape.side / 2 || mid(shape.field, 0) !== shape.side / 2) throw new Error(`the large size's shape isn't centred: ${JSON.stringify(shape)}`);
      // The bar's groups (+ Add widget, the order, Hidden, Spacing) stand as far from each other as the next; on a phone
      // the order starts a row of its own under + Add widget (smoke 2 of 0.4.17, #3).
      const barGaps = (p: any) =>
        p.evaluate(() => {
          const groups = [...document.querySelectorAll(".edit-bar > .topbar-left > .glass-bar")].map((g) => g.getBoundingClientRect());
          return groups.slice(1).flatMap((g, i) => (Math.abs(g.top - groups[i].top) < 4 ? [Math.round(g.left - groups[i].right)] : []));
        });
      const desktopGaps = await barGaps(page);
      if (desktopGaps.length !== 3 || new Set(desktopGaps).size !== 1 || desktopGaps[0] < 4) throw new Error(`Edit Home's bar on a desktop: gaps of ${desktopGaps} px between its groups`);
      // With motion on, the tiles wiggle a swing in 0.18 s (smoke 2, #2: about half as fast again as 0.27 s).
      await page.emulateMedia({ reducedMotion: "no-preference" });
      const swing = await page.locator(".home-grid.editing > .tile").first().evaluate((el: Element) => getComputedStyle(el).animationDuration);
      await page.emulateMedia({ reducedMotion: "reduce" });
      if (swing !== "0.18s") throw new Error(`Edit Home's wiggle swings in ${swing}`);
      await page.locator(".topbar button", { hasText: "Done" }).click();
      await page.locator(".home-grid:not(.editing)").waitFor();

      // A folder of the two: the room under its last row, with a name on one line and on two. With motion on: the panel
      // grows out of its tile, from a third of its size, and the room was once worked out from that small first drawing
      // (smoke 2 of 0.4.17, #1).
      const roomUnder = async (p = page) => {
        await p.emulateMedia({ reducedMotion: "no-preference" });
        try {
          await p.goto(`${web}/#/`);
          await p.reload();
          await p.locator(".home-grid > .tile[data-folder]").click();
          await p.locator("dialog.folder[open]").waitFor();
          await p.waitForFunction(() => !document.querySelector("dialog.folder[open]")!.getAnimations().length);
          const room = await p.locator("dialog.folder[open]").evaluate((d: Element) => {
            const labels = [...d.querySelectorAll(".tile-label")].map((l) => l.getBoundingClientRect());
            return { under: d.getBoundingClientRect().bottom - Math.max(...labels.map((l) => l.bottom)), lines: Math.max(...labels.map((l) => Math.round(l.height))) };
          });
          await p.keyboard.press("Escape");
          await p.locator("dialog.folder").waitFor({ state: "detached" });
          return room;
        } finally {
          await p.emulateMedia({ reducedMotion: "reduce" });
        }
      };
      const layout = (await okJson("Home", ownerApi("/home"))).layout.filter((e: any) => !(e.type === "icon" && (e.id === "smoke-counter" || e.id === "smoke-planner")));
      await okJson("a folder of the two", ownerApi("/home/layout", "PUT", { entries: [...layout.map(storedEntry), { type: "folder", key: "smoke", name: "Smoke", ids: ["smoke-counter", "smoke-planner"] }] }));
      for (const [id, name] of [["smoke-counter", "Count"], ["smoke-planner", "Plan"]]) await okJson(`${id} on one line`, ownerApi(`/capabilities/${id}/rename`, "POST", { name }));
      const oneLine = await roomUnder();
      await okJson("a name on two lines", ownerApi("/capabilities/smoke-planner/rename", "POST", { name: "The household's money planner" }));
      const twoLines = await roomUnder();
      if (twoLines.lines <= oneLine.lines || Math.abs(twoLines.under - oneLine.under) > 2) throw new Error(`the room under a folder's last row: ${oneLine.under} px under one line, ${twoLines.under} px under two (${oneLine.lines} and ${twoLines.lines} px tall)`);
      // On a phone too, and its Edit Home bar: the order, Hidden and Spacing on the second row, as far apart as on a desktop.
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      try {
        await ctx.addCookies(await page.context().cookies());
        const phone = await ctx.newPage();
        const onPhone = await roomUnder(phone);
        if (onPhone.lines <= oneLine.lines || Math.abs(onPhone.under - oneLine.under) > 2) throw new Error(`on a phone, the room under a folder's last row: ${onPhone.under} px under two lines, ${oneLine.under} px under one on a desktop`);
        // Its tools at Home's spacing, at each of the three (#675): the panel is outside Home's container, whose phone
        // rules it takes from Home as Home has them, inside the panel.
        for (const density of ["compact", "between", "spacious"]) {
          await okJson(`Home at ${density}`, ownerApi("/home/layout", "PUT", { entries: (await okJson("Home", ownerApi("/home"))).layout.map(storedEntry), density }));
          await phone.goto(`${web}/#/`);
          await phone.reload();
          await phone.locator(`.home-grid.d-${density} > .tile[data-folder]`).click();
          await phone.locator("dialog.folder[open]").waitFor();
          const at = await phone.evaluate(() => {
            const home = getComputedStyle(document.querySelector(".home-grid:not(.folder-grid)")!);
            const grid = document.querySelector("dialog.folder .folder-grid")!;
            const g = getComputedStyle(grid);
            const d = document.querySelector("dialog.folder")!.getBoundingClientRect();
            const r = grid.getBoundingClientRect();
            return { step: [home.getPropertyValue("--step").trim(), g.getPropertyValue("--step").trim()], rows: [home.rowGap, g.rowGap], inside: r.left >= d.left && r.right <= d.right };
          });
          await phone.keyboard.press("Escape");
          await phone.locator("dialog.folder").waitFor({ state: "detached" });
          if (at.step[0] !== at.step[1] || at.rows[0] !== at.rows[1] || !at.inside) throw new Error(`on a phone at ${density}, an open folder: ${JSON.stringify(at)} (Home's step and row gap, inside the panel)`);
        }
        await okJson("Home at Between again", ownerApi("/home/layout", "PUT", { entries: (await okJson("Home", ownerApi("/home"))).layout.map(storedEntry), density: before.density ?? "between" }));
        await phone.locator(".home-edit").tap();
        await phone.locator(".home-grid.editing").waitFor();
        const phoneGaps = await barGaps(phone);
        if (phoneGaps.length !== 2 || phoneGaps.some((g: number) => g !== desktopGaps[0])) throw new Error(`Edit Home's bar on a phone: gaps of ${phoneGaps} px on its second row, ${desktopGaps[0]} px on a desktop`);
        await phone.locator(".topbar button", { hasText: "Done" }).tap();
        await phone.locator(".home-grid:not(.editing)").waitFor();
      } finally {
        await ctx.close();
      }
    } finally {
      await page.unroute(REFRESH).catch(() => {});
      await page.emulateMedia({ reducedMotion: "no-preference" });
      for (const id of ["smoke-counter", "smoke-planner"]) {
        const gone = await ownerApi(`/capabilities/${id}`, "DELETE", { confirm: id });
        if (gone.status !== 200) throw new Error(`deleting ${id}: ${gone.status}`);
      }
      await okJson("Home's layout as it was", ownerApi("/home/layout", "PUT", { entries: before.layout.map(storedEntry), sort: null }));
      await okJson("the tools' order as it was", ownerApi("/home/order", "PUT", { ids: orderBefore }));
    }
  });

  await step("the owner's first smoke round of 0.4.17, its sixth item: in Edit Home a click on the size tag of a widget with one size opens nothing and Edit Home stays, as with a click anywhere else on a widget; the tag is no button, and on a phone a finger held on it lifts the widget; in WebKit and Firefox too where they're installed", async () => {
    const before = await okJson("Home", ownerApi("/home"));
    const orderBefore = (await okJson("the tools", ownerApi("/capabilities"))).map((c: any) => c.id);
    const dir = mkdtempSync(join(tmpdir(), "hewn-e2e-one-size-"));
    cpSync(join(FIX, "widget-counter"), dir, { recursive: true });
    editJson(join(dir, "app.json"), (m) => Object.assign(m, { id: "one-size-counter", name: "One Size Counter", widgets: m.widgets.map((w: any) => ({ ...w, sizes: ["medium"] })) }));
    const installed = await sv.admin("install", { name: "One Size Counter", purpose: "A widget with one size", dir, wait: true });
    rmSync(dir, { recursive: true, force: true });
    if (installed.status !== "promoted") throw new Error(installed.log?.join("\n"));
    const WIDGET = '.home-grid > .tile-widget[aria-label="Count, One Size Counter widget"]';
    const check = async (p: any, browserName: string) => {
      await p.goto(`${web}/#/`);
      await p.reload();
      await p.locator(WIDGET).waitFor();
      await p.locator(".home-edit").click();
      await p.locator(".home-grid.editing").waitFor();
      const tag = p.locator(`${WIDGET} .size-tag`);
      if ((await tag.evaluate((t: Element) => t.tagName)) === "BUTTON") throw new Error(`${browserName}: a widget with one size has a button for its size tag`);
      // Edit Home's tiles wiggle, so the click goes where the tag is, as in the click on a widget above.
      const box = (await tag.boundingBox())!;
      await p.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await p.waitForTimeout(400);
      if (!p.url().endsWith("#/") || !(await p.locator(".home-grid.editing").count())) throw new Error(`${browserName}: a click on a one-size widget's size tag in Edit Home went to ${p.url()}`);
      if (await p.locator(".size-pop").count()) throw new Error(`${browserName}: a one-size widget's size tag opened a row of sizes`);
      await p.locator(".topbar button", { hasText: "Done" }).click();
      await p.locator(".home-grid:not(.editing)").waitFor();
    };
    try {
      await okJson("placing the widget", ownerApi("/home/widgets", "POST", { id: "one-size-counter", widget: "count", size: "medium" }));
      await check(page, "Chromium");
      // On a phone a finger held on that tag lifts the widget, as one held anywhere else on it does.
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      try {
        await ctx.addCookies(await page.context().cookies());
        const phone = await ctx.newPage();
        const cdp = await ctx.newCDPSession(phone);
        const touch = (type: "touchStart" | "touchEnd", at?: { x: number; y: number }) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: at ? [{ x: Math.round(at.x), y: Math.round(at.y) }] : [] });
        await phone.goto(`${web}/#/`);
        await phone.locator(WIDGET).waitFor();
        await phone.keyboard.press("e");
        await phone.locator(".home-grid.editing").waitFor();
        const at = await phone.locator(`${WIDGET} .size-tag`).evaluate((t: Element) => {
          t.scrollIntoView({ block: "center" });
          const r = t.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        });
        await touch("touchStart", at);
        await phone.waitForTimeout(400);
        const lifted = await phone.locator(`${WIDGET}.tile-lifted`).count();
        await touch("touchEnd");
        if (lifted !== 1) throw new Error("a finger held on a one-size widget's size tag in Edit Home doesn't lift the widget");
        await phone.waitForTimeout(400);
        if (!phone.url().endsWith("#/") || !(await phone.locator(".home-grid.editing").count())) throw new Error(`a hold on a one-size widget's size tag went to ${phone.url()}`);
        await phone.locator(".topbar button", { hasText: "Done" }).click();
        await phone.locator(".home-grid:not(.editing)").waitFor();
      } finally {
        await ctx.close();
      }
      for (const [browserName, type] of [["WebKit", pw.webkit], ["Firefox", pw.firefox]] as const) {
        if (!existsSync(type.executablePath())) {
          console.log(`- ${browserName} isn't installed here: its click on a one-size widget's size tag is skipped`);
          continue;
        }
        const other = await type.launch();
        try {
          const ctx = await other.newContext({ viewport: { width: 1000, height: 900 } });
          await ctx.addCookies(await page.context().cookies());
          await check(await ctx.newPage(), browserName);
          console.log(`  ${browserName}: a click on a one-size widget's size tag opened nothing`);
        } finally {
          await other.close();
        }
      }
    } finally {
      const gone = await ownerApi("/capabilities/one-size-counter", "DELETE", { confirm: "one-size-counter" });
      if (gone.status !== 200) throw new Error(`deleting one-size-counter: ${gone.status}`);
      await okJson("Home's layout as it was", ownerApi("/home/layout", "PUT", { entries: before.layout.map(storedEntry), sort: null }));
      await okJson("the tools' order as it was", ownerApi("/home/order", "PUT", { ids: orderBefore }));
    }
  });

  await step("the owner's second smoke round of 0.4.17, on an iPhone: a tap that opens or closes a folder leaves no focus ring, and a keyboard's Enter and Esc keep it; a tool, a folder and a widget select no text in WebKit, and a finger held on one, outside Edit Home or in it, starts no selection; in WebKit too where it's installed", async () => {
    const before = await okJson("Home", ownerApi("/home"));
    const orderBefore = (await okJson("the tools", ownerApi("/capabilities"))).map((c: any) => c.id);
    const TOOLS = [["touch-alpha", "Touch Alpha"], ["touch-beta", "Touch Beta"], ["touch-gamma", "Touch Gamma"]];
    for (const [id, name] of TOOLS) {
      const dir = mkdtempSync(join(tmpdir(), "hewn-e2e-touch-"));
      cpSync(join(FIX, "widget-counter"), dir, { recursive: true });
      editJson(join(dir, "app.json"), (m) => Object.assign(m, { id, name }));
      const installed = await sv.admin("install", { name, purpose: "Smoke round 2", dir, wait: true });
      rmSync(dir, { recursive: true, force: true });
      if (installed.status !== "promoted") throw new Error(installed.log?.join("\n"));
    }
    const FOLDER = '.home-grid > .tile[data-folder="touchf"]';
    const TOOL = '.home-grid > .tile[data-id="touch-alpha"]';
    const WIDGET = '.home-grid > .tile-widget[aria-label="Count, Touch Alpha widget"]';
    // Whether the focus shows its ring, and where it is.
    const ring = (p: any) => p.evaluate(() => {
      const a = document.activeElement as HTMLElement;
      return { ring: a.matches(":focus-visible"), inPanel: !!a.closest("dialog.folder"), folder: !!a.closest(".tile[data-folder]") };
    });
    const check = async (p: any, browserName: string, cdp?: any) => {
      await p.goto(`${web}/#/`);
      await p.reload();
      await p.locator(FOLDER).waitFor();
      await p.locator(WIDGET).waitFor();
      // The folder has the keyboard's focus first, as after a key: Chromium then rings the focus a dialog moves after a
      // tap too, as Safari on an iPhone does after any tap.
      await p.locator(FOLDER).evaluate((el: HTMLElement) => el.focus());
      await p.keyboard.press("Shift");
      await p.locator(FOLDER).tap();
      await p.locator("dialog.folder[open]").waitFor();
      await p.waitForFunction(() => !document.getAnimations().length);
      const opened = await ring(p);
      if (!opened.inPanel || opened.ring) throw new Error(`${browserName}: a tap that opens a folder: ${JSON.stringify(opened)} (its first tool has the focus, without a ring)`);
      // A tap outside the panel closes it: the focus is back on the folder, without a ring.
      await p.touchscreen.tap(8, 836);
      await p.locator("dialog.folder").waitFor({ state: "detached" });
      const closed = await ring(p);
      if (!closed.folder || closed.ring) throw new Error(`${browserName}: a tap that closes a folder: ${JSON.stringify(closed)} (the folder has the focus, without a ring)`);
      // The keyboard's way keeps the ring: Enter on the folder, then Esc.
      await p.locator(FOLDER).evaluate((el: HTMLElement) => el.focus());
      await p.keyboard.press("Enter");
      await p.locator("dialog.folder[open]").waitFor();
      await p.waitForFunction(() => !document.getAnimations().length);
      const keyOpened = await ring(p);
      if (!keyOpened.inPanel || !keyOpened.ring) throw new Error(`${browserName}: Enter on a folder: ${JSON.stringify(keyOpened)} (its first tool has the focus, with a ring)`);
      await p.keyboard.press("Escape");
      await p.locator("dialog.folder").waitFor({ state: "detached" });
      const keyClosed = await ring(p);
      if (!keyClosed.folder || !keyClosed.ring) throw new Error(`${browserName}: Esc in a folder: ${JSON.stringify(keyClosed)} (the folder has the focus, with a ring)`);
      // No text to select on a tool's tile, a folder's or a widget, nor on anything in them: Safari reads only
      // -webkit-user-select.
      const selectable = await p.evaluate((sels: string[]) => sels.flatMap((s) => [document.querySelector(s)!, ...document.querySelectorAll(`${s} *`)].filter((el) => !el.closest("input, textarea") && (getComputedStyle(el) as any).webkitUserSelect !== "none").map((el) => `${s} ${el.tagName}.${el.className}`)), [TOOL, FOLDER, WIDGET]);
      if (selectable.length) throw new Error(`${browserName}: text to select on Home's tiles: ${selectable.slice(0, 5).join(", ")}`);
      if (!cdp) return;
      // A finger held on a tool, and on a widget, starts no selection: its name and what the widget draws are taken
      // for a press and a hold, never for text.
      const touch = (type: "touchStart" | "touchEnd" | "touchCancel", at?: { x: number; y: number }) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: at ? [{ x: Math.round(at.x), y: Math.round(at.y) }] : [] });
      const middle = (sel: string) => p.locator(sel).evaluate((el: Element) => {
        el.scrollIntoView({ block: "center" });
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      // A selection asked for meanwhile on the tile's own words, and on the page's: refused while the finger is down.
      const asked = (sel: string) => p.evaluate((sel: string) => {
        // The first words in the tile (a tool's name, what a widget draws), and the first on the page outside Home's grid.
        const words = (root: Node, skip?: Element | null) => {
          const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.textContent!.trim() && !skip?.contains(n) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT) });
          return walk.nextNode()!;
        };
        return [words(document.querySelector(sel)!), words(document.body, document.querySelector(".home-grid"))].map((n) => {
          const e = new Event("selectstart", { bubbles: true, cancelable: true });
          n.dispatchEvent(e);
          return e.defaultPrevented;
        });
      }, sel);
      for (const sel of [TOOL, WIDGET]) {
        await touch("touchStart", await middle(sel));
        await p.waitForTimeout(300);
        const held = await asked(sel);
        // The touch is taken away before the menu's moment: no menu opens, and no tap lands on the tile or on a sheet
        // drawn under the finger.
        await touch("touchCancel");
        await p.waitForTimeout(700);
        if (!p.url().endsWith("#/") || (await p.locator(".menu-scrim").count())) throw new Error(`${browserName}: a hold on ${sel} taken away opened something: ${p.url()}`);
        if (!held[0]) throw new Error(`${browserName}: a finger held on ${sel} outside Edit Home lets its words be selected`);
      }
      // In Edit Home a tile held up and moved selects nothing on its way, its own words nor the page's.
      await p.keyboard.press("e");
      await p.locator(".home-grid.editing").waitFor();
      const at = await middle(TOOL);
      await touch("touchStart", at);
      await p.waitForTimeout(400);
      if (!(await p.locator(`${TOOL}.tile-lifted`).count())) throw new Error(`${browserName}: a finger held on a tool in Edit Home doesn't lift it`);
      const lifted = await asked(TOOL);
      await touch("touchEnd");
      if (lifted.some((x: boolean) => !x)) throw new Error(`${browserName}: a tile held up in Edit Home lets text be selected: ${JSON.stringify(lifted)} (its words, the page's)`);
      await p.waitForTimeout(400);
      await p.locator(".topbar button", { hasText: "Done" }).click();
      await p.locator(".home-grid:not(.editing)").waitFor();
    };
    try {
      await okJson("placing the widget", ownerApi("/home/widgets", "POST", { id: "touch-alpha", widget: "count", size: "small" }));
      const layout = (await okJson("Home", ownerApi("/home"))).layout.filter((e: any) => !(e.type === "icon" && (e.id === "touch-beta" || e.id === "touch-gamma")));
      await okJson("a folder of two", ownerApi("/home/layout", "PUT", { entries: [...layout.map(storedEntry), { type: "folder", key: "touchf", name: "Touch", ids: ["touch-beta", "touch-gamma"] }] }));
      const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
      const ctx = await browser.newContext(phone);
      try {
        await ctx.addCookies(await page.context().cookies());
        const p = await ctx.newPage();
        await check(p, "Chromium", await ctx.newCDPSession(p));
      } finally {
        await ctx.close();
      }
      if (!existsSync(pw.webkit.executablePath())) console.log("- WebKit isn't installed here: its taps on a folder and its tiles' text are skipped");
      else {
        const other = await pw.webkit.launch();
        try {
          const wctx = await other.newContext(phone);
          await wctx.addCookies(await page.context().cookies());
          await check(await wctx.newPage(), "WebKit");
          console.log("  WebKit: no ring after a tap on a folder, a ring for the keyboard's, no text to select on Home's tiles");
        } finally {
          await other.close();
        }
      }
    } finally {
      for (const [id] of TOOLS) {
        const gone = await ownerApi(`/capabilities/${id}`, "DELETE", { confirm: id });
        if (gone.status !== 200) throw new Error(`deleting ${id}: ${gone.status}`);
      }
      await okJson("Home's layout as it was", ownerApi("/home/layout", "PUT", { entries: before.layout.map(storedEntry), sort: null }));
      await okJson("the tools' order as it was", ownerApi("/home/order", "PUT", { ids: orderBefore }));
    }
  });

  await step("opening Hewn on a phone: no frame stands still from the wallpaper's first frame, under the loader, until Home is drawn (smoke rounds 3 and 4 of 0.4.17)", async () => {
    // The wallpaper's soft pixels go in while the loader still moves, a moment before Home. Blurred, they held up that
    // frame in WebKit: on an iPhone the loader stood still for about a second, here for 230-490 ms at the phone's scale.
    // They are gradients now, in every browser.
    const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true };
    // From the page's start: each frame longer than 50 ms (when it began, how long), and when the wallpaper and Home's grid were put in.
    const watchFrames = () => {
      const w = window as any;
      w.__frames = { long: [] as number[][], wallpaperAt: 0, homeAt: 0 };
      let last = performance.now();
      const tick = (now: number) => {
        if (now - last > 50) w.__frames.long.push([last, now - last]);
        last = now;
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      new MutationObserver((_, o) => {
        if (!w.__frames.wallpaperAt && document.querySelector("#wallpaper i")) w.__frames.wallpaperAt = performance.now();
        if (document.querySelector("#app > main.home:not([aria-busy]) .home-grid")) (w.__frames.homeAt = performance.now()), o.disconnect();
      }).observe(document, { childList: true, subtree: true });
    };
    /** The longest frame that was still on from just before the wallpaper went in until half a second after Home's grid did, in ms. */
    const coldStart = async (b: any, label: string) => {
      // A context of its own: an empty cache, as a phone opening Hewn has.
      const ctx = await b.newContext(phone);
      try {
        await ctx.addCookies(await page.context().cookies());
        await ctx.addInitScript(watchFrames);
        const p = await ctx.newPage();
        await p.goto(`${web}/#/`);
        await p.locator("#app > main.home:not([aria-busy]) .home-grid > .tile").first().waitFor();
        await p.waitForTimeout(800);
        const blobs: { filter: string; image: string }[] = await p.evaluate(() => [...document.querySelectorAll(".wallpaper i")].map((el) => ({ filter: getComputedStyle(el).filter, image: getComputedStyle(el).backgroundImage })));
        if (!blobs.length || blobs.some((b) => b.filter !== "none" || !b.image.startsWith("radial-gradient("))) throw new Error(`${label}: the wallpaper's soft pixels should each be a gradient, with no filter: ${JSON.stringify(blobs)}`);
        const { long, wallpaperAt, homeAt } = await p.evaluate(() => (window as any).__frames);
        if (!wallpaperAt || !homeAt) throw new Error(`${label}: the wallpaper or Home's grid never went in`);
        return Math.round(Math.max(0, ...long.filter(([at, ms]: number[]) => at + ms >= wallpaperAt - 100 && at <= homeAt + 500).map(([, ms]: number[]) => ms)));
      } finally {
        await ctx.close();
      }
    };
    console.log(`  Chromium: longest frame from the wallpaper to Home ${await coldStart(browser, "Chromium")} ms`);
    // CI has Chromium only; WebKit is where the frame stood still. There design-system.test.ts reads the rule.
    if (!existsSync(pw.webkit.executablePath())) return void console.log("- WebKit isn't installed here: its frames as Hewn opens are skipped");
    // A stall Hewn causes stands still on every cold start: the blurred wallpaper did on each of six here (228-496 ms).
    // A machine busy with other runs drops a frame now and then instead (one start in ten, 88-241 ms, while the next
    // ones had none over 50 ms). So a start that stood still is tried again, up to three in all, and the step fails
    // only when each of them did.
    const webkit = await pw.webkit.launch();
    try {
      const tries: number[] = [];
      while (tries.length < 3 && !(tries.length && tries.at(-1)! <= 150)) tries.push(await coldStart(webkit, "WebKit"));
      if (tries.every((ms) => ms > 150)) throw new Error(`WebKit: a frame stood still between the wallpaper and Home on every start: ${tries.join(", ")} ms`);
      console.log(`  WebKit: longest frame from the wallpaper to Home ${tries.join(" ms, then ")} ms`);
    } finally {
      await webkit.close();
    }
  });

  await step("the owner's third smoke round of 0.4.17, on an iPhone: a closing folder shrinks back into its tile in WebKit too, as in Chromium, and takes no taps on its way; under reduced motion it goes at once", async () => {
    const before = await okJson("Home", ownerApi("/home"));
    const orderBefore = (await okJson("the tools", ownerApi("/capabilities"))).map((c: any) => c.id);
    const TOOLS = [["shut-alpha", "Shut Alpha"], ["shut-beta", "Shut Beta"]];
    for (const [id, name] of TOOLS) {
      const dir = mkdtempSync(join(tmpdir(), "hewn-e2e-shut-"));
      cpSync(join(FIX, "widget-counter"), dir, { recursive: true });
      editJson(join(dir, "app.json"), (m) => Object.assign(m, { id, name }));
      const installed = await sv.admin("install", { name, purpose: "Smoke round 3", dir, wait: true });
      rmSync(dir, { recursive: true, force: true });
      if (installed.status !== "promoted") throw new Error(installed.log?.join("\n"));
    }
    const FOLDER = '.home-grid > .tile[data-folder="shutf"]';
    const check = async (p: any, browserName: string) => {
      await p.goto(`${web}/#/`);
      await p.reload();
      await p.locator(FOLDER).waitFor();
      for (const how of ["a tap outside", "Esc"]) {
        await p.locator(FOLDER).tap();
        await p.locator("dialog.folder[open]").waitFor();
        await settled(p);
        const open = await p.locator("dialog.folder").evaluate((d: Element) => d.getBoundingClientRect().width);
        const tool = (await p.locator("dialog.folder .tile").first().boundingBox())!;
        if (how === "Esc") await p.keyboard.press("Escape");
        else await p.touchscreen.tap(8, 836);
        // Frame by frame until it's gone: how wide it's drawn, how opaque, and what a tap where its first tool was hits.
        const frames: { w: number; o: number; hit: boolean }[] = await p.evaluate(
          ({ x, y }: { x: number; y: number }) =>
            new Promise((done) => {
              const out: { w: number; o: number; hit: boolean }[] = [];
              const t0 = performance.now();
              const frame = () => {
                const d = document.querySelector("dialog.folder");
                if (!d || performance.now() - t0 > 2000) return done(out);
                const el = document.elementFromPoint(x, y);
                const cs = getComputedStyle(d);
                out.push({ w: cs.display === "none" || cs.visibility === "hidden" ? 0 : d.getBoundingClientRect().width, o: +cs.opacity, hit: el === d || d.contains(el) });
                requestAnimationFrame(frame);
              };
              frame();
            }),
          { x: tool.x + tool.width / 2, y: tool.y + tool.height / 2 },
        );
        await p.locator("dialog.folder").waitFor({ state: "detached" });
        // Drawn smaller than open and not yet gone: the frames between a full panel and none.
        const shrinking = frames.filter((f) => f.w > 0 && f.w < open * 0.95 && f.o > 0.02);
        // Drawn in every frame till it's gone: no frame shows Home without it and then it again.
        const blank = frames.findIndex((f) => !f.w);
        if (blank >= 0) throw new Error(`${browserName}: after ${how} the closing folder isn't drawn in frame ${blank + 1} of ${frames.length}: ${JSON.stringify(frames.slice(0, 12))}`);
        if (shrinking.length < 2) throw new Error(`${browserName}: after ${how} the folder isn't seen shrinking back into its tile: ${JSON.stringify(frames.slice(0, 12))} (open, ${Math.round(open)} px wide)`);
        if (frames.some((f) => f.hit)) throw new Error(`${browserName}: a closing folder takes a tap where its tools were, after ${how}`);
        // The focus is back on the folder: with a ring after Esc (a key keeps it), without one after a tap (#451).
        const focus = await p.evaluate(() => ({ folder: !!document.activeElement?.closest(".tile[data-folder]"), ring: !!document.activeElement?.matches(":focus-visible") }));
        if (!focus.folder) throw new Error(`${browserName}: after ${how} the focus isn't back on the folder`);
        if (focus.ring !== (how === "Esc")) throw new Error(`${browserName}: after ${how} the folder ${focus.ring ? "has" : "has no"} focus ring`);
      }
      // Under reduced motion it goes at once, drawn small in no frame.
      await p.emulateMedia({ reducedMotion: "reduce" });
      try {
        await p.locator(FOLDER).tap();
        await p.locator("dialog.folder[open]").waitFor();
        await p.keyboard.press("Escape");
        const left = await p.evaluate(() => {
          const d = document.querySelector("dialog.folder");
          return !d ? "gone" : getComputedStyle(d).display === "none" ? "hidden" : `drawn, ${d.getBoundingClientRect().width} px wide`;
        });
        if (left.startsWith("drawn")) throw new Error(`${browserName}: under reduced motion a closed folder is still ${left}`);
        await p.locator("dialog.folder").waitFor({ state: "detached" });
      } finally {
        await p.emulateMedia({ reducedMotion: "no-preference" });
      }
    };
    try {
      const layout = (await okJson("Home", ownerApi("/home"))).layout.filter((e: any) => !(e.type === "icon" && TOOLS.some(([id]) => id === e.id)));
      await okJson("a folder of two", ownerApi("/home/layout", "PUT", { entries: [...layout.map(storedEntry), { type: "folder", key: "shutf", name: "Shut", ids: TOOLS.map(([id]) => id) }] }));
      const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
      const ctx = await browser.newContext(phone);
      try {
        await ctx.addCookies(await page.context().cookies());
        await check(await ctx.newPage(), "Chromium");
      } finally {
        await ctx.close();
      }
      if (!existsSync(pw.webkit.executablePath())) console.log("- WebKit isn't installed here: its closing folder is skipped");
      else {
        const other = await pw.webkit.launch();
        try {
          const wctx = await other.newContext(phone);
          await wctx.addCookies(await page.context().cookies());
          await check(await wctx.newPage(), "WebKit");
          console.log("  WebKit: a closing folder shrinks back into its tile");
        } finally {
          await other.close();
        }
      }
    } finally {
      for (const [id] of TOOLS) {
        const gone = await ownerApi(`/capabilities/${id}`, "DELETE", { confirm: id });
        if (gone.status !== 200) throw new Error(`deleting ${id}: ${gone.status}`);
      }
      await okJson("Home's layout as it was", ownerApi("/home/layout", "PUT", { entries: before.layout.map(storedEntry), sort: null }));
      await okJson("the tools' order as it was", ownerApi("/home/order", "PUT", { ids: orderBefore }));
    }
  });

  await step("a widget's sizes are shapes, never letters or words, in a tool's Widgets… sheet and in a proposed widget's pill and opened line; a screen reader hears each size's words (#390)", async () => {
    const before = await okJson("Home", ownerApi("/home"));
    const orderBefore = (await okJson("the tools", ownerApi("/capabilities"))).map((c: any) => c.id);
    const dir = mkdtempSync(join(tmpdir(), "hewn-e2e-shapes-"));
    cpSync(join(FIX, "widget-counter"), dir, { recursive: true });
    editJson(join(dir, "app.json"), (m) => Object.assign(m, { id: "shape-counter", name: "Shape Counter", widgets: m.widgets.map((w: any) => ({ ...w, sizes: ["small", "medium", "large"] })) }));
    const installed = await sv.admin("install", { name: "Shape Counter", purpose: "Sizes as shapes", dir, wait: true });
    rmSync(dir, { recursive: true, force: true });
    if (installed.status !== "promoted") throw new Error(installed.log?.join("\n"));
    // A size written out: a letter standing alone (XS, S, M, L) or a size's word.
    const WRITTEN = /(^|[\s·,(])(XS|S|M|L)(?=$|[\s·,)])|\b(Strip|Small|Medium|Large)\b/;
    const reply = {
      kind: "widgets",
      message: "Two widgets for your count.",
      proposals: [
        { title: "Big number", shows: "The count, big.", template: "stat", sizes: ["small", "medium"] },
        { title: "Recent", shows: "The last few counts.", template: "list", sizes: ["medium", "small", "large"] },
      ],
    };
    await page.context().route("**/api/intake", (r: any) => r.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body: `event: reply\ndata: ${JSON.stringify(reply)}\n\n` }));
    try {
      // The Widgets… sheet, from the tool's menu on Home: under each widget its sizes, as shapes.
      await page.goto(`${web}/#/`);
      await page.reload();
      const tile = page.locator('.home-grid > .tile[data-id="shape-counter"]');
      await tile.waitFor();
      await tile.click({ button: "right" });
      await page.getByRole("menuitem", { name: "Manage" }).click();
      await page.getByRole("menuitem", { name: "Widgets…" }).click();
      const sheet = page.locator("dialog[open]");
      await sheet.locator(".list > li").first().waitFor();
      const lines = await sheet.locator(".list > li > .grow").evaluateAll((els: Element[]) =>
        els.map((el) => ({ text: (el as HTMLElement).innerText, sizes: [...el.querySelectorAll('[role="group"][aria-label="Sizes"] > .size-shape[role="img"]')].map((x) => x.getAttribute("aria-label")).join(" | ") })),
      );
      if (lines.length !== 1 || lines[0].sizes !== "Small, 2 by 2 | Medium, 4 by 2 | Large, 4 by 4" || WRITTEN.test(lines[0].text)) throw new Error(`the Widgets… sheet: ${JSON.stringify(lines)}`);
      await page.screenshot({ path: shot("widgets-sheet-shapes") });
      await page.keyboard.press("Escape");
      // A change that proposes widgets: each one's pill and, opened, its line show its sizes as shapes.
      await page.goto(`${web}/#/c/shape-counter`);
      await page.getByLabel("Change it").fill("A widget for the count");
      await page.getByRole("button", { name: "Ask", exact: true }).click();
      const rows = page.locator(".proposal-row");
      await rows.nth(1).waitFor();
      const seen: { pill: string; line: string; text: string }[] = await rows.evaluateAll((els: Element[]) =>
        els.map((el) => {
          const said = (p: Element | null) => [...(p?.querySelectorAll('[role="group"][aria-label="Sizes"] > .size-shape[role="img"]') ?? [])].map((x) => x.getAttribute("aria-label")).join(" | ");
          const [pills, line] = [el.querySelector(".proposal-pills"), el.querySelector(".inset-block > .small.muted")];
          return { pill: said(pills), line: said(line), text: `${(pills as HTMLElement).innerText} ${(line as HTMLElement).innerText}` };
        }),
      );
      const want = ["Small, 2 by 2 | Medium, 4 by 2", "Small, 2 by 2 | Medium, 4 by 2 | Large, 4 by 4"];
      if (seen.length !== 2 || seen.some((r, i) => r.pill !== want[i] || r.line !== want[i] || WRITTEN.test(r.text))) throw new Error(`the proposed widgets' sizes: ${JSON.stringify(seen)}`);
      await page.screenshot({ path: shot("proposals-shapes") });
    } finally {
      await page.context().unroute("**/api/intake");
      await page.evaluate(() => sessionStorage.clear());
      const gone = await ownerApi("/capabilities/shape-counter", "DELETE", { confirm: "shape-counter" });
      if (gone.status !== 200) throw new Error(`deleting Shape Counter: ${gone.status}`);
      await okJson("Home's layout as it was", ownerApi("/home/layout", "PUT", { entries: before.layout.map(storedEntry), sort: null }));
      await okJson("the tools' order as it was", ownerApi("/home/order", "PUT", { ids: orderBefore }));
    }
  });

  await step("a proposed widget the tool draws has its sizes only, no template's pill, and its build asks for it drawn in the app's own look; a plain card still names its template (#268)", async () => {
    const before = await okJson("Home", ownerApi("/home"));
    const orderBefore = (await okJson("the tools", ownerApi("/capabilities"))).map((c: any) => c.id);
    const dir = mkdtempSync(join(tmpdir(), "hewn-e2e-own-widget-"));
    cpSync(join(FIX, "widget-counter"), dir, { recursive: true });
    editJson(join(dir, "app.json"), (m) => Object.assign(m, { id: "own-counter", name: "Own Counter" }));
    const installed = await sv.admin("install", { name: "Own Counter", purpose: "A widget of its own", dir, wait: true });
    rmSync(dir, { recursive: true, force: true });
    if (installed.status !== "promoted") throw new Error(installed.log?.join("\n"));
    // The first has no template: the tool draws it. The second is a plain card.
    const reply = {
      kind: "widgets",
      message: "Two widgets for your count.",
      proposals: [
        { title: "Glass", shows: "Today's count, in the tool's look.", sizes: ["small", "medium"] },
        { title: "Big number", shows: "The count, big.", template: "stat", sizes: ["small"] },
      ],
    };
    const asked: { request: string; conversation: { role: string; content: string }[] }[] = [];
    await page.context().route("**/api/intake", (r: any) => r.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body: `event: reply\ndata: ${JSON.stringify(reply)}\n\n` }));
    // The build isn't started: its request is read, then refused.
    await page.context().route("**/api/capabilities/own-counter/widgets", (r: any) => {
      const body = r.request().postDataJSON() ?? {};
      asked.push({ request: body.request ?? "", conversation: body.conversation ?? [] });
      return r.fulfill({ status: 400, headers: { "content-type": "application/json" }, body: JSON.stringify({ error: "Not built in this test." }) });
    });
    try {
      await page.goto(`${web}/#/c/own-counter`);
      await page.getByLabel("Change it").fill("A widget for the count");
      await page.getByRole("button", { name: "Ask", exact: true }).click();
      const rows = page.locator(".proposal-row");
      await rows.nth(1).waitFor();
      const seen: { pills: string[]; line: string; text: string }[] = await rows.evaluateAll((els: Element[]) =>
        els.map((el) => ({
          pills: [...el.querySelectorAll('.proposal-pills > .pill:not([role="group"])')].map((p) => (p as HTMLElement).innerText.trim()),
          line: (el.querySelector(".inset-block > .small.muted") as HTMLElement).innerText.trim(),
          text: (el as HTMLElement).innerText,
        })),
      );
      const [own, plain] = seen;
      if (seen.length !== 2 || own.pills.length || own.line || /undefined|null/.test(own.text)) throw new Error(`the widget the tool draws: ${JSON.stringify(own)}`);
      if (plain.pills.join() !== "Number" || plain.line !== "Number") throw new Error(`the plain card: ${JSON.stringify(plain)}`);
      await page.screenshot({ path: shot("proposals-own-widget") });
      await page.locator(".proposal").getByRole("button", { name: "Build 2 widgets" }).click();
      for (let i = 0; i < 50 && !asked.length; i++) await page.waitForTimeout(100);
      const [{ request, conversation } = { request: "", conversation: [] }] = asked;
      if (!request.includes(`"Glass" (drawn in the app's own look, in small, medium)`) || !request.includes(`"Big number" (a plain stat card, in small)`) || /undefined|null/.test(request)) throw new Error(`the widgets build's request: ${JSON.stringify(asked)}`);
      // The proposal as the intake reads it back on a next turn: the drawn one as "own".
      const readBack = conversation.filter((m) => m.role === "intake").map((m) => m.content).join("\n");
      if (!readBack.includes("1. Glass (own; small, medium)") || !readBack.includes("2. Big number (stat; small)") || /undefined|null/.test(readBack)) throw new Error(`the proposal read back to the intake: ${JSON.stringify(conversation)}`);
      // The refusal's toast is gone before the next step.
      await page.locator(".toast").first().waitFor({ state: "detached", timeout: 15000 }).catch(() => {});
    } finally {
      await page.context().unroute("**/api/intake");
      await page.context().unroute("**/api/capabilities/own-counter/widgets");
      await page.evaluate(() => sessionStorage.clear());
      const gone = await ownerApi("/capabilities/own-counter", "DELETE", { confirm: "own-counter" });
      if (gone.status !== 200) throw new Error(`deleting Own Counter: ${gone.status}`);
      await okJson("Home's layout as it was", ownerApi("/home/layout", "PUT", { entries: before.layout.map(storedEntry), sort: null }));
      await okJson("the tools' order as it was", ownerApi("/home/order", "PUT", { ids: orderBefore }));
    }
  });

  // Moved here from part 1, so the four parts take about the same time (each has its own timeout in ci.yml).
  await step("a tool Hewn suspended: opening it from Home says why, with Ask builder to fix and Resume, as its Info page does; Resume opens it", async () => {
    const installed = await sv.admin("install", { name: "Runaway", purpose: "Runs on", dir: join(FIX, "runaway"), wait: true });
    if (installed.status !== "promoted") throw new Error(installed.log?.join("\n"));
    // Three times code that never yields (the watchdog restarts the tools each time): suspended.
    for (let i = 0; i < 3; i++) await sv.admin("invoke", { capabilityId: "runaway", operation: "spin" }).catch(() => {});
    for (let i = 0; !(await sv.admin("readiness", { capabilityId: "runaway" })).suspended; i++) {
      if (i > 100) throw new Error("not suspended");
      await new Promise((r) => setTimeout(r, 100));
    }
    await page.goto(`${web}/#/`);
    await page.locator(".tile", { hasText: "Runaway" }).click();
    const sheet = page.locator("dialog", { hasText: /Suspended: it worked for more than 10 seconds without a pause 3 times within an hour \(spin@1 at .*\), and calls, schedules and widgets are refused until you resume it\./ });
    await sheet.waitFor();
    if (await page.locator("dialog", { hasText: "is allowed to" }).count()) throw new Error("the grants sheet came up instead");
    await sheet.getByRole("button", { name: "Ask builder to fix" }).waitFor();
    await page.screenshot({ path: shot("suspended") });
    await sheet.getByRole("button", { name: "Resume" }).click();
    await page.waitForURL(/#\/(app|run)\/runaway/);
    if ((await sv.admin("readiness", { capabilityId: "runaway" })).suspended) throw new Error("still suspended");
  });

  await step("the loader in the three waits that show nothing: opening Hewn with its pages' code still on its way shows it at 80 px in the middle of the window, still with its word under it when motion is reduced, and the first screen takes its place, as it does with Hewn's first answer held back; a tool's screen held back shows it at 44 px in the middle of where the screen will be, still there when the frame is shown empty after 1.5 s, then the screen without it, by its page's load for a tool that doesn't say it is ready, it goes from over a way in that failed, and a reload that gets no new way in brings none; Install held back shows it at 16 px before the button's words, in the button's colour, and the button is itself again when the wait fails; a link dropped while Fetch works is left out (hewn #373)", async () => {
    /** A request held until `go()`, then sent on (or failed); `off()` once what it held has been seen to go on. */
    const hold = async (url: string | RegExp, { fail = false } = {}) => {
      let go = () => {};
      const held = new Promise<void>((r) => (go = r));
      await page.route(url, async (r: any) => (await held, (fail ? r.abort() : r.continue()).catch(() => {})));
      return { go, off: () => page.unroute(url) };
    };
    /** A loader's size (its drawing's), how far its middle is from the middle of `within` (the window when null), and whether it moves. */
    const measure = (loader: any, within: string | null) =>
      loader.evaluate((l: Element, within: string | null) => {
        const [a, b] = [l.getBoundingClientRect(), within ? l.closest(within)!.getBoundingClientRect() : { left: 0, top: 0, width: innerWidth, height: innerHeight }];
        const svg = l.querySelector("svg")!;
        return { size: svg.getBoundingClientRect().width, off: Math.max(Math.abs(a.left + a.width / 2 - (b.left + b.width / 2)), Math.abs(a.top + a.height / 2 - (b.top + b.height / 2))), moves: getComputedStyle(svg.querySelector("rect")!).animationName !== "none", pixels: svg.querySelectorAll("rect").length };
      }, within);

    // Opening Hewn: the router's module is held on its way, so none of the client's pages has run and nothing is drawn.
    // The page's first module (boot.js) needs none of them, and shows the loader.
    await page.goto(`${web}/#/`);
    await page.locator("#app main.home").waitFor();
    // The owner's light or dark is set for this, the other way from the browser's: the loader comes in it.
    const theme = await page.evaluate(() => {
      const was = localStorage.getItem("hewn.theme");
      const other = matchMedia("(prefers-color-scheme: dark)").matches ? "light" : "dark";
      localStorage.setItem("hewn.theme", other);
      return { was, other };
    });
    let held = await hold("**/app/router.js");
    // The page's load waits for its modules, so this doesn't wait for it.
    await page.reload({ waitUntil: "commit" });
    const opening = page.locator("#app > .wait-center > .loader");
    await opening.waitFor();
    const first = await measure(opening, null);
    if (first.size !== 80 || first.off > 1 || !first.moves || first.pixels !== 13) throw new Error(`opening Hewn: ${JSON.stringify(first)}`);
    if ((await page.locator("#app > *").count()) !== 1) throw new Error("something beside the loader is drawn while Hewn opens");
    const themed = await page.evaluate(() => document.documentElement.dataset.theme);
    if (themed !== theme.other) throw new Error(`the loader shows in ${themed ?? "the browser's scheme"}, not in the owner's ${theme.other}`);
    await page.evaluate((was: string | null) => (was === null ? localStorage.removeItem("hewn.theme") : localStorage.setItem("hewn.theme", was)), theme.was);
    // What a screen reader hears: a status, its word put in after it is in the page, out of sight while the H moves.
    if ((await opening.getAttribute("role")) !== "status") throw new Error("the loader that stands alone is no status");
    await page.waitForFunction(() => document.querySelector("#app > .wait-center .loader-word")?.textContent === "Loading…");
    const wordBox = async () => (await opening.locator(".loader-word").boundingBox())!;
    if ((await wordBox()).width > 1) throw new Error(`the loader's word shows while the H moves: ${JSON.stringify(await wordBox())}`);
    // Motion reduced: the still H, and the word under it.
    await page.emulateMedia({ reducedMotion: "reduce" });
    const still = await measure(opening, null);
    if (still.moves || still.size !== 80 || still.off > 1) throw new Error(`opening Hewn with motion reduced: ${JSON.stringify(still)}`);
    if ((await wordBox()).width < 20) throw new Error(`no word under the still H: ${JSON.stringify(await wordBox())}`);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    held.go();
    await page.locator("#app main.home").waitFor();
    await held.off();
    if (await opening.count()) throw new Error("the loader stays after the first screen is drawn");
    // The same with the code there and Hewn's first answer held.
    held = await hold("**/api/settings");
    await page.reload();
    await opening.waitFor();
    const answer = await measure(opening, null);
    if (answer.size !== 80 || answer.off > 1 || (await page.locator("#app > *").count()) !== 1) throw new Error(`opening Hewn, its first answer held: ${JSON.stringify(answer)}`);
    held.go();
    await page.locator("#app main.home").waitFor();
    await held.off();
    if (await opening.count()) throw new Error("the loader stays after the first screen is drawn, its first answer held");

    // A tool's screen: the way into its frame is held. The page shows the frame after 1.5 s whatever it has loaded, so
    // what the loader was when it came is written down by the page as it comes, not asked for afterwards.
    await page.evaluate(() => {
      const w = window as any;
      w.hewnLoaderSeen = [];
      w.hewnLoaderWatch = new MutationObserver(() => {
        const l = document.querySelector(".drawer-main > .wait-center > .loader");
        const frame = document.querySelector(".app-frame");
        if (!l || !frame) return;
        const [a, b] = [l.getBoundingClientRect(), frame.getBoundingClientRect()];
        w.hewnLoaderSeen.push({ size: l.querySelector("svg")!.getBoundingClientRect().width, off: Math.max(Math.abs(a.left + a.width / 2 - (b.left + b.width / 2)), Math.abs(a.top + a.height / 2 - (b.top + b.height / 2))), hidden: frame.classList.contains("loading") });
      });
      w.hewnLoaderWatch.observe(document.getElementById("app")!, { childList: true, subtree: true });
    });
    const toolLoader = page.locator(".drawer-main > .wait-center > .loader");
    try {
      held = await hold(/\/apps\/ui-counter\/auth/);
      await page.goto(`${web}/#/app/ui-counter`);
      await page.waitForFunction(() => (window as any).hewnLoaderSeen.length > 0);
      // Held past the 1.5 s after which the page shows the frame: the frame shows, empty, and the loader stays over it.
      await page.locator(".app-frame:not(.loading)").waitFor();
      if ((await toolLoader.count()) !== 1) throw new Error("the loader goes when the frame is shown after 1.5 s, before the tool's screen is there");
      held.go();
      await page.frameLocator(".app-frame").getByRole("button", { name: "+1" }).waitFor();
      await toolLoader.waitFor({ state: "detached" });
      await held.off();
      const seen = (await page.evaluate(() => (window as any).hewnLoaderSeen))[0];
      if (seen.size !== 44 || seen.off > 1 || !seen.hidden) throw new Error(`a tool's screen while it loads: ${JSON.stringify(seen)}`);
      if (await page.locator(".drawer-main .loader").count()) throw new Error("the loader stays over the tool's screen once it shows");

      // The Inbox over a tool's screen is opaque, over Home it is glass (#375). The rule finds the panel by where the
      // web client puts it, after the box that holds the tool's frame: if the panel moves, this fails.
      const inboxGround = async () => {
        await page.keyboard.press("i");
        await page.locator(".inbox-panel").waitFor();
        const got = await page.evaluate(() => {
          const probe = document.body.appendChild(document.createElement("i"));
          probe.style.background = "var(--surface-solid)";
          const solid = getComputedStyle(probe).backgroundColor;
          probe.parentNode!.removeChild(probe);
          const cs = getComputedStyle(document.querySelector(".inbox-panel")!);
          return { blur: cs.backdropFilter, solid: cs.backgroundColor === solid };
        });
        await page.keyboard.press("Escape");
        await page.locator(".inbox-panel").waitFor({ state: "detached" });
        return got;
      };
      const overTool = await inboxGround();
      if (overTool.blur !== "none" || !overTool.solid) throw new Error(`the Inbox over a tool's screen isn't opaque: ${JSON.stringify(overTool)}`);
      await page.goto(`${web}/#/`);
      await page.locator("#app main.home").waitFor();
      const overHome = await inboxGround();
      if (overHome.blur === "none" || overHome.solid) throw new Error(`the Inbox over Home isn't glass: ${JSON.stringify(overHome)}`);

      // A tool that doesn't say it is ready: its page's load ends the wait. Its "ready" is kept from the page here.
      await page.goto(`${web}/#/`);
      await page.locator("#app main.home").waitFor();
      await page.evaluate(() => {
        const w = window as any;
        w.hewnNoReady = (e: MessageEvent) => e.data?.hewn === 1 && e.data.type === "ready" && e.stopImmediatePropagation();
        addEventListener("message", w.hewnNoReady, true);
      });
      held = await hold(/\/apps\/ui-counter\/auth/);
      await page.goto(`${web}/#/app/ui-counter`);
      await toolLoader.waitFor();
      held.go();
      await page.frameLocator(".app-frame").getByRole("button", { name: "+1" }).waitFor();
      await toolLoader.waitFor({ state: "detached" });
      await page.locator(".app-frame:not(.loading)").waitFor();
      await held.off();

      // A way in that fails answers its error and nothing more: the loader comes, then goes, and the error shows.
      await page.goto(`${web}/#/`);
      await page.locator("#app main.home").waitFor();
      const auth = /\/apps\/ui-counter\/auth/;
      await page.route(auth, (r: any) => r.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ error: "invalid or expired ticket; open it again from Hewn" }) }));
      try {
        await page.goto(`${web}/#/app/ui-counter`);
        await toolLoader.waitFor();
        await page.frameLocator(".app-frame").getByText("invalid or expired ticket").waitFor();
        await toolLoader.waitFor({ state: "detached", timeout: 15_000 });
        if (await page.locator(".app-frame.loading").count()) throw new Error("the failed way in's error is out of sight");
      } finally {
        await page.unroute(auth);
      }

      // Reload with no new way in to be had: the screen that is there stays, and no loader comes over it. The list is
      // made to say a newer version is live, for the note that has Reload.
      await page.goto(`${web}/#/`);
      await page.locator("#app main.home").waitFor();
      await page.goto(`${web}/#/app/ui-counter`);
      await page.frameLocator(".app-frame").getByRole("button", { name: "+1" }).waitFor();
      const list = /\/api\/capabilities(\?|$)/;
      await page.route(list, async (r: any) => {
        const res = await sendOn(r);
        const caps = await res.json().catch(() => null);
        if (!Array.isArray(caps)) return r.fulfill({ response: res });
        await r.fulfill({ response: res, json: caps.map((c: any) => (c.id === "ui-counter" ? { ...c, version: c.version + 1 } : c)) });
      });
      const open = "**/api/capabilities/ui-counter/open";
      await page.route(open, (r: any) => r.abort());
      try {
        await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
        await page.locator(".toast", { hasText: "is ready" }).getByRole("button", { name: "Reload" }).click();
        // Longer than the loader waits, and than the 1.5 s after which the frame is shown again.
        await page.waitForTimeout(2000);
        if (await toolLoader.count()) throw new Error("a reload that got no new way in leaves the loader over the tool's screen");
        if (await page.locator(".app-frame.loading").count()) throw new Error("a reload that got no new way in leaves the tool's screen out of sight");
        await page.frameLocator(".app-frame").getByRole("button", { name: "+1" }).waitFor();
      } finally {
        await page.unroute(list);
        await page.unroute(open);
      }
    } finally {
      await page.evaluate(() => {
        const w = window as any;
        w.hewnLoaderWatch.disconnect();
        if (w.hewnNoReady) removeEventListener("message", w.hewnNoReady, true);
        delete w.hewnLoaderWatch;
        delete w.hewnLoaderSeen;
        delete w.hewnNoReady;
      });
    }

    // A button that waits: Install, its request held and then failed.
    await page.goto(`${web}/#/new/apps/plant-log`);
    await page.locator(".info-head").getByRole("button", { name: /^Install( a copy)?$/ }).click();
    const sheet = page.locator("dialog[open]", { hasText: "Install Plant Log" });
    const install = sheet.locator(".actions button.primary");
    held = await hold("**/api/bundles/*/install", { fail: true });
    await install.click();
    if (!(await install.isDisabled())) throw new Error("Install isn't disabled while it works");
    await install.locator(".loader").waitFor();
    const waits = await install.evaluate((b: Element) => {
      const svg = b.querySelector(".loader svg")!;
      return { busy: b.getAttribute("aria-busy"), words: b.textContent, first: b.firstElementChild!.className, hidden: b.firstElementChild!.getAttribute("aria-hidden"), size: svg.getBoundingClientRect().width, fill: getComputedStyle(svg).fill, colour: getComputedStyle(b).color };
    });
    if (waits.busy !== "true" || waits.words !== "Installing…" || waits.first !== "loader" || waits.hidden !== "true" || waits.size !== 16 || waits.fill !== waits.colour) throw new Error(`Install while it works: ${JSON.stringify(waits)}`);
    // Its waiting words, for a screen reader: in a status of the sheet, out of sight.
    await page.waitForFunction(() => document.querySelector("dialog[open] > .wait-status[role=status]")?.textContent === "Installing…");
    if ((await sheet.locator(".wait-status").boundingBox())!.width > 1) throw new Error("the waiting button's status is in sight");
    held.go();
    await install.locator(".loader").waitFor({ state: "detached" });
    await held.off();
    const after = await install.evaluate((b: HTMLButtonElement) => ({ words: b.textContent, busy: b.getAttribute("aria-busy"), disabled: b.disabled, status: b.closest("dialog")!.querySelector(".wait-status")!.textContent }));
    if (after.words !== "Install" || after.busy !== null || after.disabled || after.status !== "") throw new Error(`Install after its wait failed: ${JSON.stringify(after)}`);
    await sheet.getByRole("button", { name: "Cancel" }).click();
    await sheet.waitFor({ state: "detached" });

    // One link at a time: a link dropped on the sheet while another is fetched is left out. The box keeps the one
    // that is fetched, one request is made, and its refusal shows under it.
    await page.goto(`${web}/#/new`);
    await page.locator(".start-options").getByText("A file or a link someone shared").click();
    const links = page.locator("dialog[open]", { hasText: "Install from a file or link" });
    const box = links.getByLabel("A link to an app file");
    const fetchIt = links.locator("form button");
    let asked = 0;
    let refuse = () => {};
    const refused = new Promise<void>((r) => (refuse = r));
    await page.route("**/api/bundles", async (r: any) => {
      asked++;
      await refused;
      await r.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: "invalid", message: "That link has no tool's file.", details: { refusal: "link" } }) });
    });
    try {
      await box.fill("https://example.com/share/first.hewn.zip");
      await fetchIt.click();
      await fetchIt.locator(".loader").waitFor();
      if ((await fetchIt.textContent()) !== "Fetching…" || !(await fetchIt.isDisabled())) throw new Error(`Fetch while it works says ${await fetchIt.textContent()}`);
      await links.locator(".drop-zone").evaluate((zone: Element) => {
        const data = new DataTransfer();
        data.setData("text/uri-list", "https://example.com/share/second.hewn.zip");
        zone.dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }));
      });
      await page.waitForTimeout(300);
      if ((await box.inputValue()) !== "https://example.com/share/first.hewn.zip") throw new Error(`a link dropped while another is fetched took its place in the box: ${await box.inputValue()}`);
      if (asked !== 1) throw new Error(`${asked} requests for one link`);
      refuse();
      await links.getByText("That link has no tool's file.").waitFor();
      await fetchIt.locator(".loader").waitFor({ state: "detached" });
      if ((await fetchIt.textContent()) !== "Fetch" || (await fetchIt.isDisabled())) throw new Error("Fetch isn't itself again after its link was refused");
    } finally {
      await page.unroute("**/api/bundles");
    }
    await page.keyboard.press("Escape");
    await links.waitFor({ state: "detached" });
  });

  // For the two folder steps (#271).
  const folders = {
    /** A counter tool of the fixtures under that id and name; `fixture`: another one. */
    install: async (id: string, name: string, fixture = "widget-counter") => {
      const dir = mkdtempSync(join(tmpdir(), "hewn-e2e-folder-"));
      cpSync(join(FIX, fixture), dir, { recursive: true });
      editJson(join(dir, "app.json"), (m) => Object.assign(m, { id, name }));
      const installed = await sv.admin("install", { name, purpose: "Folders", dir, wait: true });
      rmSync(dir, { recursive: true, force: true });
      if (installed.status !== "promoted") throw new Error(installed.log?.join("\n"));
    },
    same: (what: string, got: string[], want: string[]) => {
      if (got.join(" | ") !== want.join(" | ")) throw new Error(`${what}: ${got.join(" | ")}, not ${want.join(" | ")}`);
    },
    /** Home's tiles in the order shown: a tool's name, a folder's name in braces, or "widget". */
    tilesOf: (p: any = page): Promise<string[]> =>
      p.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".home-grid:not(.folder-grid) > div.tile:not([hidden]):not(.tile-lifted), .home-grid:not(.folder-grid) > .tile-widget[data-key]")].map((el) => (el.matches(".tile-widget") ? "widget" : el.dataset.folder ? `{${el.querySelector(".tile-label")!.textContent}}` : el.querySelector(".tile-label")!.textContent!)),
      ),
    /** Waits until Home shows these tiles (a folder's change is saved, then Home is drawn again). */
    shows: async (what: string, want: string[], p: any = page) => {
      for (let i = 0; i < 50 && (await folders.tilesOf(p)).join(" | ") !== want.join(" | "); i++) await page.waitForTimeout(100);
      folders.same(what, await folders.tilesOf(p), want);
    },
    /** The folders as saved: "name: its tools". */
    saved: async (what: string, want: string[]) => {
      const read = async () => (await okJson("Home", ownerApi("/home"))).layout.filter((e: any) => e.type === "folder").map((e: any) => `${e.name}: ${e.ids.join(" ")}`);
      for (let i = 0; i < 50 && (await read()).join(" | ") !== want.join(" | "); i++) await page.waitForTimeout(100);
      folders.same(what, await read(), want);
    },
    /** Home as it was before the step, with the step's tools gone. */
    restore: async (ids: string[], before: any, orderBefore: string[]) => {
      for (const id of ids) {
        const gone = await ownerApi(`/capabilities/${id}`, "DELETE", { confirm: id });
        if (gone.status !== 200) throw new Error(`deleting ${id}: ${gone.status}`);
      }
      await okJson("Home's layout as it was", ownerApi("/home/layout", "PUT", { entries: before.layout.map(storedEntry), sort: null }));
      await okJson("the tools' order as it was", ownerApi("/home/order", "PUT", { ids: orderBefore }));
    },
  };
  part(3);

  await step("Home's folders: a tool's menu makes one where the tool is, its name ready to type, and moves another tool into it; the folder opens over Home with its tools, and Esc or a tap outside closes it; a tool moves out again; search finds a folder's tools by its name and says the folder on their rows; with A–Z it stands among the tools by its name; removing it puts its tools back where it was (#271)", async () => {
    const { install, same, tilesOf, shows, saved } = folders;
    const before = await okJson("Home", ownerApi("/home"));
    const orderBefore = (await okJson("the tools", ownerApi("/capabilities"))).map((c: any) => c.id);
    const onHome = (name: string) => page.locator(".home-grid:not(.folder-grid) > .tile").filter({ has: page.getByText(name, { exact: true }) });
    const folder = page.locator(".home-grid > .tile[data-folder]");
    const panel = page.locator("dialog.folder[open]");
    // A line of the tile's menu; `path`: a submenu's line first (#389).
    const menu = async (tile: any, ...path: string[]) => {
      await tile.click({ button: "right" });
      for (const name of path) await page.locator(".menu.context").getByRole("menuitem", { name, exact: true }).click();
    };
    await install("fold-alpha", "Fold Alpha");
    await install("fold-beta", "Fold Beta");
    try {
      await page.goto(`${web}/#/`);
      await page.reload();
      await onHome("Fold Beta").waitFor();
      const start = await tilesOf();

      // A new folder from a tool's menu: where the tool was, holding it, its name selected and ready to type. Its
      // submenu lists the folders there are, then New folder (#389: no sheet to pick from).
      await onHome("Fold Alpha").click({ button: "right" });
      await page.locator(".menu.context").getByRole("menuitem", { name: "Move to folder", exact: true }).click();
      same("the submenu with no folder yet", await page.locator(".menu.context.sub").getByRole("menuitem").allInnerTexts(), ["New folder"]);
      await page.locator(".menu.context.sub").getByRole("menuitem", { name: "New folder", exact: true }).click();
      const box = folder.locator("input.rename");
      await box.waitFor();
      if (!(await box.evaluate((i: HTMLInputElement) => document.activeElement === i && i.value === "Folder" && i.selectionStart === 0 && i.selectionEnd === i.value.length))) throw new Error("a new folder's name isn't selected and ready to type");
      await page.keyboard.type("Pair");
      await page.keyboard.press("Enter");
      const withFolder = start.map((n) => (n === "Fold Alpha" ? "{Pair}" : n));
      await shows("Home with the new folder", withFolder);
      await saved("the new folder, saved", ["Pair: fold-alpha"]);

      // Another tool into it: the submenu lists the folder.
      await onHome("Fold Beta").click({ button: "right" });
      await page.locator(".menu.context").getByRole("menuitem", { name: "Move to folder", exact: true }).click();
      same("the submenu with one folder", await page.locator(".menu.context.sub").getByRole("menuitem").allInnerTexts(), ["Pair", "New folder"]);
      await page.locator(".menu.context.sub").getByRole("menuitem", { name: "Pair", exact: true }).click();
      const both = withFolder.filter((n) => n !== "Fold Beta");
      await shows("Home with both tools in the folder", both);
      await saved("both tools in it, saved", ["Pair: fold-alpha fold-beta"]);
      const minis = await folder.locator(".folder-tile > .app-icon").count();
      if (minis !== 2) throw new Error(`the folder's tile shows ${minis} small icons, not its 2 tools`);

      // Open: its name and its tools on Home's own tiles. Esc closes it, and so does a tap outside it.
      await folder.click();
      await panel.waitFor();
      same("the open folder", [await panel.locator("h2").innerText(), ...(await panel.locator(".tile .tile-label").allInnerTexts())], ["Pair", "Fold Alpha", "Fold Beta"]);
      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "detached" });
      await folder.click();
      await panel.waitFor();
      await page.mouse.click(6, 6);
      await panel.waitFor({ state: "detached" });
      // On its way out it takes no taps: right after Esc, what a tap where its tool was would hit is Home under it,
      // not the folder (the panel is still drawn, shrinking, for 180 ms).
      await folder.click();
      await panel.waitFor();
      await settled(page);
      const inside = (await panel.locator(".tile").filter({ has: page.getByText("Fold Alpha", { exact: true }) }).boundingBox())!;
      const tap = { x: inside.x + inside.width / 2, y: inside.y + 30 };
      await page.keyboard.press("Escape");
      const hit = await page.evaluate(({ x, y }: { x: number; y: number }) => {
        const d = document.querySelector("dialog.folder");
        const el = document.elementFromPoint(x, y);
        return { closing: !!d && !(d as HTMLDialogElement).open, folders: !!d && (el === d || d.contains(el)) };
      }, tap);
      if (!hit.closing) throw new Error("the folder was gone at once after Esc: it doesn't shrink back into its tile");
      if (hit.folders) throw new Error("a closing folder still takes a tap where its tools were");
      await page.locator("dialog.folder").waitFor({ state: "detached" });

      // Out again, from the tool's menu in the open folder: back on Home right after the folder.
      await folder.click();
      await panel.waitFor();
      await menu(panel.locator(".tile").filter({ has: page.getByText("Fold Beta", { exact: true }) }), "Move out of folder");
      const out = both.flatMap((n) => (n === "{Pair}" ? [n, "Fold Beta"] : [n]));
      await shows("Home with one tool moved out", out);
      await saved("one tool in it, saved", ["Pair: fold-alpha"]);
      if (await panel.count()) throw new Error("the folder stays open after its tool moved out");

      // Search: the folder's name finds its tool, the row says the folder at its end, and the folder itself is no row.
      // It asks for the folders alone, never for Home's whole layout (every placed widget's last view, and the gallery).
      const asked: string[] = [];
      const ask = (r: any) => new URL(r.url()).pathname.startsWith("/api/home") && asked.push(new URL(r.url()).pathname);
      page.on("request", ask);
      await page.getByRole("button", { name: "Search and commands" }).click();
      await page.getByPlaceholder("Search apps, pages and actions").fill("pair");
      const row = page.locator(".palette-item").filter({ has: page.getByText("Fold Alpha", { exact: true }) });
      await row.waitFor();
      page.off("request", ask);
      if (asked.includes("/api/home") || !asked.includes("/api/home/folders")) throw new Error(`search asked: ${asked.join(", ") || "nothing of Home's"}`);
      same("the row's folder", await row.locator(".palette-folder").allInnerTexts(), ["Pair"]);
      const rows = await page.locator(".palette-item .grow").allInnerTexts();
      if (rows.some((r: string) => r.trim() === "Pair")) throw new Error(`search lists the folder itself: ${rows.join(" | ")}`);
      await page.keyboard.press("Escape");
      await page.locator(".palette-item").first().waitFor({ state: "detached" });

      // With A–Z it stands among the tools by its name.
      const laid = (await okJson("Home", ownerApi("/home"))).layout;
      await okJson("A–Z", ownerApi("/home/layout", "PUT", { entries: laid.map(storedEntry), sort: "az" }));
      await page.reload();
      await folder.waitFor();
      const plain = (n: string) => n.replace(/^\{|\}$/g, "");
      const named = (await tilesOf()).filter((n) => n !== "widget");
      same("the tools and the folder in A–Z order", named, [...named].sort((a, b) => plain(a).localeCompare(plain(b), undefined, { sensitivity: "base", numeric: true })));
      if (!named.includes("{Pair}")) throw new Error(`no folder on Home in A–Z order: ${named.join(" | ")}`);
      await okJson("My order", ownerApi("/home/layout", "PUT", { entries: laid.map(storedEntry), sort: null }));
      await page.reload();
      await folder.waitFor();

      // Removed from its own menu: its tool is back on Home where the folder was.
      await menu(folder, "Remove folder");
      await shows("Home without the folder", out.map((n) => (n === "{Pair}" ? "Fold Alpha" : n)));
      await saved("no folder, saved", []);
    } finally {
      await folders.restore(["fold-alpha", "fold-beta"], before, orderBefore);
    }
  });

  await step("a tile's menu (#389): the four most used as a row, the moves as one row, Show on Home as a switch, the rest under Manage in two named sections, reached by the arrow keys too; Edit Home's drawer of hidden tools: × sends a tool into it, + puts one back at Home's end, Esc closes it, Done saves; on a phone the menu is a sheet, Manage opens in its place, and a tap on the scrim closes it", async () => {
    const { install, same } = folders;
    const before = await okJson("Home", ownerApi("/home"));
    const orderBefore = (await okJson("the tools", ownerApi("/capabilities"))).map((c: any) => c.id);
    const T = (id: string) => `.home-grid:not(.folder-grid) > .tile[data-id="${id}"]`;
    const menu = page.locator(".menu.context").first();
    const sub = page.locator(".menu.context.sub");
    const focused = () => page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent);
    const hiddenSaved = async () => (await okJson("Home", ownerApi("/home"))).layout.filter((e: any) => e.type === "icon" && e.hidden).map((e: any) => e.id).filter((id: string) => id.startsWith("menu-"));
    const savedHidden = async (what: string, want: string[]) => {
      for (let i = 0; i < 50 && (await hiddenSaved()).join() !== want.join(); i++) await page.waitForTimeout(100);
      same(what, await hiddenSaved(), want);
    };
    await install("menu-alpha", "Menu Alpha");
    await install("menu-beta", "Menu Beta");
    try {
      await page.goto(`${web}/#/`);
      await page.reload();
      await page.locator(T("menu-beta")).waitFor();

      // Its lines, in their order: a row, what arranges Home, Manage, Delete… apart.
      await page.locator(T("menu-alpha")).click({ button: "right" });
      await menu.waitFor();
      const shape = await menu.evaluate((m: Element) =>
        [...m.children].map((el) => (el.matches(".menu-icons") ? `[${[...el.children].map((b) => b.textContent).join(",")}]` : el.matches(".menu-pair") ? "[moves]" : el.tagName === "HR" ? (el.classList.contains("apart") ? "--" : "-") : `${el.textContent}${el.getAttribute("role") === "menuitemcheckbox" ? `:${el.getAttribute("aria-checked")}` : ""}${el.getAttribute("aria-haspopup") ? " ›" : ""}`)).join(" "),
      );
      same("a tool's menu on Home", [shape], ["[Open,Change,Info,Activity] - [moves] Move to folder › Edit Home Show on Home:true - Manage › -- Delete…"]);
      await menu.getByRole("menuitem", { name: "Manage" }).hover();
      await sub.waitFor();
      const sections = await sub.locator('[role="group"]').evaluateAll((gs: Element[]) => gs.map((g) => `${document.getElementById(g.getAttribute("aria-labelledby")!)?.textContent}: ${[...g.querySelectorAll("button")].map((b) => b.textContent).join(", ")}`));
      same("Manage's two sections, each named", sections, ["Build: Widgets…, Versions", "Name and share: Rename, Set icon…, Share…, Export data"]);
      if ((await sub.getAttribute("aria-label")) !== "Manage") throw new Error("the submenu isn't named by its line");
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "detached" });

      // From the keyboard: down to Manage, right into it, left back out.
      await page.locator(T("menu-alpha")).focus();
      await page.keyboard.press("Shift+F10");
      await menu.waitFor();
      // The most used row is named by the tool; left and right stay in it, at its ends too.
      if ((await menu.locator(".menu-icons").getAttribute("aria-label")) !== "Menu Alpha") throw new Error(`the most used row is named ${await menu.locator(".menu-icons").getAttribute("aria-label")}`);
      const along = [String(await focused())];
      for (const key of ["ArrowLeft", "ArrowRight", "ArrowRight", "ArrowRight", "ArrowRight", "ArrowLeft"]) {
        await page.keyboard.press(key);
        along.push(String(await focused()));
      }
      same("left and right in the most used row, from Open", along, ["Open", "Open", "Change", "Info", "Activity", "Activity", "Info"]);
      // Up and down leave a row, from any of its buttons: to the line above or below it, a row's first button.
      const line = () => page.evaluate(() => (document.activeElement?.parentElement?.matches(".menu-pair") ? "[moves]" : (document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent)));
      const walked: string[] = [];
      for (const key of ["ArrowDown", "ArrowDown", "ArrowUp", "ArrowUp", "ArrowDown", "ArrowDown", "ArrowDown", "ArrowDown", "ArrowDown"]) {
        await page.keyboard.press(key);
        walked.push(String(await line()));
      }
      same("up and down through the menu's rows, from Info", walked, ["[moves]", "Move to folder", "[moves]", "Open", "[moves]", "Move to folder", "Edit Home", "Show on Home", "Manage"]);
      if ((await focused()) !== "Manage") throw new Error(`down to Manage is on ${await focused()}`);
      await page.keyboard.press("ArrowRight");
      if ((await focused()) !== "Widgets…") throw new Error(`the right arrow on Manage is on ${await focused()}`);
      await page.keyboard.press("ArrowLeft");
      if ((await focused()) !== "Manage" || (await sub.count())) throw new Error("the left arrow doesn't put Manage away and come back to its line");
      // A mouse on the most used row puts an open submenu away, as one on any other line does.
      await menu.getByRole("menuitem", { name: "Manage" }).hover();
      await sub.waitFor();
      await menu.locator(".menu-icons button", { hasText: "Info" }).hover();
      await sub.waitFor({ state: "detached" });
      // Enter on it opens it with the focus on its first line, as the right arrow does.
      await page.keyboard.press("Enter");
      if ((await focused()) !== "Widgets…" || !(await sub.count())) throw new Error(`Enter on Manage: the focus is on ${await focused()}`);
      await page.keyboard.press("ArrowLeft");
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "detached" });

      // Show on Home, off: the tool leaves Home, saved at once.
      await page.locator(T("menu-alpha")).click({ button: "right" });
      await menu.getByRole("menuitemcheckbox", { name: "Show on Home" }).click();
      await page.waitForFunction((sel: string) => document.querySelector(sel)?.hasAttribute("hidden"), T("menu-alpha"));
      await savedHidden("Show on Home turned off, saved", ["menu-alpha"]);

      // Edit Home's drawer: Hidden says how many; × sends one in at once; + puts one back at Home's end.
      await page.keyboard.press("e");
      await page.locator(".home-grid.editing").waitFor();
      const btn = page.locator(".hidden-btn");
      const count = Number(await btn.locator(".count").textContent());
      if ((await btn.getAttribute("aria-label")) !== `Hidden apps, ${count}` || count < 1) throw new Error(`the drawer's button says ${await btn.getAttribute("aria-label")}`);
      await btn.click();
      const drawer = page.locator(".hidden-drawer:not([hidden])");
      await drawer.waitFor();
      const inDrawer = () => drawer.locator(".hidden-tool .tile-label").allInnerTexts();
      if (!(await inDrawer()).includes("Menu Alpha")) throw new Error(`the drawer has ${await inDrawer()}`);
      // The tiles wiggle in Edit Home, so the × is never still: clicked where it is.
      await page.getByRole("button", { name: "Hide Menu Beta from Home" }).click({ force: true });
      const now = await inDrawer();
      same("the drawer, in A–Z order, with the tool just hidden", now, [...now].sort((a, b) => a.localeCompare(b)));
      if (!now.includes("Menu Beta") || (await btn.locator(".count").textContent()) !== String(count + 1)) throw new Error(`after the ×: ${now}, the button says ${await btn.getAttribute("aria-label")}`);
      // From the keyboard: + puts it back, and the focus goes on to the next tool's +.
      await page.getByRole("button", { name: "Put Menu Alpha back on Home" }).focus();
      await page.keyboard.press("Enter");
      if ((await focused()) !== "Put Menu Beta back on Home") throw new Error(`after + from the keyboard, the focus is on ${await focused()}`);
      const last = await page.locator(".home-grid.editing > .tile:not([hidden]), .home-grid.editing > .tile-widget").evaluateAll((els: Element[]) => els.at(-1)?.getAttribute("data-id"));
      if (last !== "menu-alpha") throw new Error(`+ put the tool back elsewhere than Home's end: the last tile is ${last}`);
      await page.keyboard.press("Escape");
      await drawer.waitFor({ state: "detached" });
      if (!(await page.locator(".home-grid.editing").count())) throw new Error("Esc closed Edit Home with the drawer");
      // A tap on the grid's own empty space, between tiles, closes it too, and Edit Home stays open.
      await btn.click();
      await drawer.waitFor();
      const between = await page.locator(".home-grid.editing").evaluate((g: Element) => {
        const r = g.getBoundingClientRect();
        for (let y = r.top + 2; y < Math.min(r.bottom, innerHeight); y += 3) for (let x = r.left + 2; x < r.right; x += 3) if (document.elementFromPoint(x, y) === g) return { x, y };
        return null;
      });
      if (!between) throw new Error("the grid has no empty space between its tiles to tap");
      await page.mouse.click(between.x, between.y);
      await drawer.waitFor({ state: "detached" });
      if (!(await page.locator(".home-grid.editing").count())) throw new Error("a tap between the tiles closed Edit Home with the drawer");
      // The room Home's end leaves for it follows its height when the window changes (a phone turned on its side).
      const wide = page.viewportSize()!;
      try {
        await btn.click();
        await drawer.waitFor();
        const room = () => page.evaluate(() => `${(document.querySelector("main.home") as HTMLElement).style.getPropertyValue("--drawer")} ${(document.querySelector(".hidden-drawer") as HTMLElement).offsetHeight}px`);
        const first = await room();
        await page.setViewportSize({ width: 420, height: wide.height });
        let now = await room();
        for (let i = 0; i < 20 && now.split(" ")[0] !== now.split(" ")[1]; i++) (await page.waitForTimeout(50), (now = await room()));
        if (now.split(" ")[0] !== now.split(" ")[1] || now === first) throw new Error(`after the window narrowed, the room for the drawer and its height: ${now} (before: ${first})`);
        await page.keyboard.press("Escape");
        await drawer.waitFor({ state: "detached" });
      } finally {
        await page.setViewportSize(wide);
      }

      // A drag from the drawer, by a mouse: let go off the grid (on the drawer), it is called off; held over a tool's
      // middle, a folder forms around the two, its name ready to type.
      await btn.click();
      await drawer.waitFor();
      // `to()`: where to go, read again on the way, as the tiles it passes make room. Through `via` first, off the tiles.
      const fromDrawer = async (to: () => Promise<{ x: number; y: number }>, { via, hold = 0 }: { via?: { x: number; y: number }; hold?: number } = {}) => {
        const from = (await drawer.locator(".hidden-tool", { hasText: "Menu Beta" }).boundingBox())!;
        await page.mouse.move(from.x + 40, from.y + 30);
        await page.mouse.down();
        await page.mouse.move(from.x + 46, from.y + 36, { steps: 3 });
        if (via) await page.mouse.move(via.x, via.y, { steps: 6 });
        for (let i = 0; i < 3; i++) {
          const at = await to();
          await page.mouse.move(at.x, at.y, { steps: 4 });
          // A real drag says where it is again and again; the browser's test drag says it once for a move that stays on an element.
          await page.mouse.move(at.x + 1, at.y);
          await page.waitForTimeout(120);
        }
        if (hold) await page.waitForTimeout(hold);
        await page.mouse.up();
      };
      const head = (await drawer.locator(".hidden-head").boundingBox())!;
      await fromDrawer(async () => ({ x: head.x + head.width / 2, y: head.y + head.height / 2 }));
      await page.waitForTimeout(300);
      if (!(await inDrawer()).includes("Menu Beta") || !(await page.locator(T("menu-beta")).evaluate((el: HTMLElement) => el.hidden))) throw new Error(`let go off the grid, the tool landed anyway: the drawer has ${await inDrawer()}`);
      const alpha = async () => {
        // Its icon's place: while it holds the tool, the icon there is the folder it would be.
        const icon = (await page.locator(`${T("menu-alpha")} .tile-icon`).boundingBox())!;
        return { x: icon.x + icon.width / 2, y: icon.y + icon.height / 2 };
      };
      const below = await alpha();
      await fromDrawer(alpha, { via: { x: below.x, y: below.y + 200 }, hold: 700 });
      const naming = page.locator(".home-grid input.rename");
      await naming.waitFor();
      await naming.fill("Menus");
      await page.keyboard.press("Enter");
      await page.locator(".topbar button", { hasText: "Done" }).click();
      await page.locator(".home-grid:not(.editing)").waitFor();
      await savedHidden("Done saves the drawer's changes: nothing of these is hidden now", []);
      const ours = (await okJson("Home", ownerApi("/home"))).layout.filter((e: any) => e.type === "folder" || (e.type === "icon" && e.id.startsWith("menu-")));
      same("the folder the drawer's drag made, at Home's end where the tool put back stood", ours.map((e: any) => (e.type === "folder" ? `${e.name}: ${e.ids.join(" ")}` : e.id)), ["Menus: menu-alpha menu-beta"]);

      // On a phone: a hold on a tool in the open folder opens the menu as a sheet over the screen, not inside the folder's
      // panel (the lift doesn't close it); Manage opens in its place.
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: "reduce" });
      try {
        await ctx.addCookies(await page.context().cookies());
        const phone = await ctx.newPage();
        await phone.goto(`${web}/#/`);
        const folderTile = phone.locator(".home-grid:not(.folder-grid) > .tile[data-folder]", { hasText: "Menus" });
        await folderTile.scrollIntoViewIfNeeded();
        await folderTile.tap();
        const tile = phone.locator('dialog.folder[open] .tile[data-id="menu-alpha"]');
        await tile.waitFor();
        const at = (await tile.boundingBox())!;
        const cdp = await ctx.newCDPSession(phone);
        const point = [{ x: Math.round(at.x + at.width / 2), y: Math.round(at.y + 30) }];
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: point });
        await phone.waitForTimeout(800);
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        const sheet = phone.locator(".menu.context.sheet");
        await sheet.waitFor();
        await phone.waitForTimeout(300);
        if (!(await sheet.count())) throw new Error("on a phone the menu closed when the finger lifted");
        const title = sheet.locator(".menu-title > span:last-child");
        if ((await title.innerText()) !== "Menu Alpha" || !(await sheet.locator(".menu-title .app-icon").count())) throw new Error(`the sheet's title: ${await sheet.locator(".menu-title").innerText()}`);
        const placed = await phone.evaluate(() => {
          const [m, sc] = [document.querySelector(".menu.sheet")!.getBoundingClientRect(), document.querySelector(".menu-scrim")!.getBoundingClientRect()];
          return { left: Math.round(m.left), right: Math.round(innerWidth - m.right), bottom: Math.round(innerHeight - m.bottom), scrim: `${Math.round(sc.left)} ${Math.round(sc.top)} ${Math.round(sc.width)} ${Math.round(sc.height)}`, top: document.elementFromPoint(m.left + m.width / 2, m.bottom - 12)?.closest(".menu.sheet") !== null };
        });
        same("the sheet over a folder: at the screen's bottom, 8 px in, over a scrim on the whole screen, on top", [JSON.stringify(placed)], [JSON.stringify({ left: 8, right: 8, bottom: 8, scrim: "0 0 390 844", top: true })]);
        if (!(await sheet.getByRole("menuitem", { name: "Move out of folder" }).count())) throw new Error("a tool in a folder: no Move out of folder in its sheet");
        await phone.screenshot({ path: shot("tile-menu-phone") });
        await sheet.getByRole("menuitem", { name: "Manage" }).tap();
        await sheet.getByRole("button", { name: "Back from Manage" }).waitFor();
        same("Manage in the sheet's place", await sheet.locator(".menu-head").allInnerTexts(), ["BUILD", "NAME AND SHARE"]);
        await sheet.getByRole("button", { name: "Back from Manage" }).tap();
        await sheet.getByRole("menuitem", { name: "Manage" }).waitFor();
        await phone.locator(".menu-scrim").tap({ position: { x: 20, y: 20 } });
        await sheet.waitFor({ state: "detached" });
      } finally {
        await ctx.close();
      }
    } finally {
      await folders.restore(["menu-alpha", "menu-beta"], before, orderBefore);
    }
  });

  await step("Home's menus after the owner's first smoke pass of 0.4.17: a desktop menu has room; a tool's menu in an open folder shows whole over the panel, its Manage too; in Edit Home a right-click on a tool or a widget opens no menu, on Home and in an open folder, Shift+F10 opens only its moves, and a folder's menu opens without its Edit Home line; a tool dragged onto Hidden, or into the open drawer, is hidden there, ringed on the way, by a mouse and by a finger, and a widget let go there isn't; Show on Home turned off says so with Undo, which puts the tool back in its place, from its tile and from its own page", async () => {
    const { install, same, tilesOf } = folders;
    const before = await okJson("Home", ownerApi("/home"));
    const orderBefore = (await okJson("the tools", ownerApi("/capabilities"))).map((c: any) => c.id);
    const T = (id: string) => `.home-grid:not(.folder-grid) > .tile[data-id="${id}"]`;
    const W = '.home-grid:not(.folder-grid) > .tile-widget[data-key="smokewidget1"]';
    const menu = page.locator(".menu.context").first();
    const hiddenSaved = async () => (await okJson("Home", ownerApi("/home"))).layout.filter((e: any) => e.type === "icon" && e.hidden).map((e: any) => e.id).filter((id: string) => id.startsWith("smoke-")).sort();
    const savedHidden = async (what: string, want: string[]) => {
      for (let i = 0; i < 50 && (await hiddenSaved()).join() !== want.join(); i++) await page.waitForTimeout(100);
      same(what, await hiddenSaved(), want);
    };
    const isHidden = (sel: string, pg: any = page) => pg.locator(sel).evaluate((el: HTMLElement) => el.hidden);
    const centre = async (sel: string, pg: any = page) => {
      const r = (await pg.locator(sel).first().boundingBox())!;
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    };
    // Every corner of a menu is the menu's own under the pointer: nothing (an open folder's panel) cuts it off.
    const wholeAt = (sel: string) =>
      page.evaluate((s: string) => {
        const m = document.querySelector(s)!;
        const r = m.getBoundingClientRect();
        const d = document.querySelector("dialog.folder[open]")!.getBoundingClientRect();
        const corners = [[r.left + 4, r.top + 4], [r.right - 4, r.top + 4], [r.left + 4, r.bottom - 4], [r.right - 4, r.bottom - 4]];
        return { past: r.bottom > d.bottom || r.right > d.right || r.left < d.left, whole: corners.every(([x, y]) => m.contains(document.elementFromPoint(x, y))) };
      }, sel);
    // A mouse's drag of `from` to `to()`, read again on the way; `look()` before letting go.
    const drag = async (from: string, to: () => Promise<{ x: number; y: number }>, look: () => Promise<unknown> = async () => {}) => {
      const a = await centre(`${from} .tile-icon, ${from} .widget-body, ${from}`);
      await page.mouse.move(a.x, a.y);
      await page.mouse.down();
      await page.mouse.move(a.x + 6, a.y + 6, { steps: 3 });
      for (let i = 0; i < 3; i++) {
        const at = await to();
        await page.mouse.move(at.x, at.y, { steps: 5 });
        await page.mouse.move(at.x + 1, at.y);
        await page.waitForTimeout(120);
      }
      const seen = await look();
      await page.mouse.up();
      await page.waitForTimeout(200);
      return seen;
    };
    const ringed = () => page.evaluate(() => [...document.querySelectorAll(".drop-hide")].map((el) => el.className.split(" ")[0]).join());
    await install("smoke-alpha", "Smoke Alpha");
    await install("smoke-beta", "Smoke Beta");
    await install("smoke-gamma", "Smoke Gamma");
    await install("smoke-delta", "Smoke Delta", "ui-counter");
    try {
      await okJson(
        "Home with a folder of two and a widget",
        ownerApi("/home/layout", "PUT", {
          entries: [...before.layout.map(storedEntry), { type: "folder", key: "smokefolder1", name: "Smoke", ids: ["smoke-alpha", "smoke-beta"] }, { type: "icon", id: "smoke-gamma" }, { type: "icon", id: "smoke-delta" }, { type: "widget", key: "smokewidget1", id: "smoke-gamma", widget: "count", size: "small" }],
          sort: null,
        }),
      );
      await page.goto(`${web}/#/`);
      await page.reload();
      await page.locator(T("smoke-delta")).waitFor();
      await page.locator(W).waitFor();

      // A desktop's menu has room: 8 px around its lines, each at least 36 px high with a set line height.
      await page.locator(T("smoke-gamma")).click({ button: "right" });
      await menu.waitFor();
      const room = await menu.evaluate((m: Element) => {
        const line = m.querySelector<HTMLElement>(":scope > button.menu-item")!;
        return { pad: getComputedStyle(m).paddingTop, line: Math.round(line.getBoundingClientRect().height), lh: getComputedStyle(line).lineHeight };
      });
      if (room.pad !== "8px" || room.line < 36 || room.lh === "normal") throw new Error(`a desktop menu's room: ${JSON.stringify(room)}`);
      await page.screenshot({ path: shot("smoke1-menu-room") });
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "detached" });

      // A tool's menu in an open folder shows whole, over the panel's edge, and so does its Manage.
      const folderTile = page.locator(".home-grid:not(.folder-grid) > .tile[data-folder]", { hasText: "Smoke" });
      await folderTile.click();
      const inFolder = page.locator('dialog.folder[open] .tile[data-id="smoke-beta"]');
      await inFolder.waitFor();
      await inFolder.click({ button: "right" });
      await menu.waitFor();
      const shown = await wholeAt(".menu.context:not(.sub)");
      if (!shown.past || !shown.whole) throw new Error(`a tool's menu in an open folder: ${JSON.stringify(shown)} (past: it reaches past the panel; whole: none of it is cut off)`);
      await menu.getByRole("menuitem", { name: "Manage" }).hover();
      await page.locator(".menu.context.sub").waitFor();
      const subShown = await wholeAt(".menu.context.sub");
      if (!subShown.whole) throw new Error(`Manage, from a tool's menu in an open folder: ${JSON.stringify(subShown)}`);
      await page.screenshot({ path: shot("smoke1-folder-menu") });
      // A line of the menu over the panel works: Edit Home, from the tool's menu in the open folder.
      await page.keyboard.press("ArrowLeft");
      await menu.getByRole("menuitem", { name: "Edit Home" }).click();
      await menu.waitFor({ state: "detached" });
      await page.locator(".home-grid.editing").waitFor();
      await page.mouse.click(5, 5);
      await page.locator("dialog.folder[open]").waitFor({ state: "detached" });

      // In Edit Home: no tool's or widget's menu by a right-click; the browser's own doesn't come either.
      const noMenu = async (what: string) => {
        await page.waitForTimeout(250);
        if (await page.locator(".menu.context").count()) throw new Error(`in Edit Home, ${what} opened a menu`);
        if (!(await page.locator(".home-grid.editing").count())) throw new Error(`in Edit Home, ${what} left Edit Home`);
      };
      await page.locator(T("smoke-gamma")).click({ button: "right", force: true });
      await noMenu("a right-click on a tool");
      await page.locator(W).click({ button: "right", force: true, position: { x: 30, y: 30 } });
      await noMenu("a right-click on a widget");
      // Shift+F10: the tile's moves alone, a keyboard's way to move it in Edit Home; one keeps Edit Home open. The tile's
      // own focus() puts it on its open action (locator.focus() doesn't reach it on a wiggling tile).
      await page.locator(T("smoke-gamma")).evaluate((el: HTMLElement) => el.focus());
      await page.keyboard.press("Shift+F10");
      await menu.waitFor();
      const moves = await menu.evaluate((m: Element) => [...m.children].map((el) => (el.matches(".menu-pair") ? [...el.querySelectorAll("button")].map((b) => b.getAttribute("aria-label")).join("+") : el.textContent)).join(" "));
      same("Shift+F10 on a tool in Edit Home", [moves], ["Move earlier+Move later"]);
      const at = (await tilesOf()).indexOf("Smoke Gamma");
      await menu.getByRole("menuitem", { name: "Move later" }).click();
      await menu.waitFor({ state: "detached" });
      if ((await tilesOf()).indexOf("Smoke Gamma") !== at + 1) throw new Error(`Later → in Edit Home: ${(await tilesOf()).join(" | ")}`);
      await noMenu("Later → from Shift+F10");
      const prevented = await page.locator(T("smoke-gamma")).evaluate((el: Element) => {
        const e = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 });
        el.querySelector(".tile-open")!.dispatchEvent(e);
        return e.defaultPrevented;
      });
      if (!prevented) throw new Error("in Edit Home a right-click on a tool leaves the browser's own menu to come");
      // A folder's menu stays, without its Edit Home line.
      await folderTile.click({ button: "right", force: true });
      await menu.waitFor();
      const lines = await menu.locator(":scope > button.menu-item").allInnerTexts();
      if (lines.includes("Edit Home") || !lines.includes("Rename")) throw new Error(`a folder's menu in Edit Home: ${lines.join(", ")}`);
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "detached" });
      // In the open folder, in Edit Home: none either.
      await folderTile.click({ force: true });
      await inFolder.waitFor();
      await inFolder.click({ button: "right", force: true });
      await noMenu("a right-click on a tool in an open folder");
      // Shift+F10 there: its moves in the folder, alone; the folder stays open.
      await inFolder.evaluate((el: HTMLElement) => el.focus());
      await page.keyboard.press("Shift+F10");
      await menu.waitFor();
      const inMoves = await menu.evaluate((m: Element) => [...m.children].map((el) => (el.matches(".menu-pair") ? [...el.querySelectorAll("button")].map((b) => b.getAttribute("aria-label")).join("+") : el.textContent)).join(" "));
      same("Shift+F10 on a tool in an open folder in Edit Home", [inMoves], ["Move earlier+Move later"]);
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "detached" });
      await page.locator("dialog.folder[open]").waitFor();
      await page.mouse.click(5, 5);
      await page.locator("dialog.folder[open]").waitFor({ state: "detached" });

      // Dragged onto Hidden in the bar: the button is ringed on the way, and the tool is hidden.
      const btn = page.locator(".hidden-btn");
      const was = Number((await btn.locator(".count").textContent()) || 0);
      const onBtn = await drag(T("smoke-delta"), () => centre(".hidden-btn"), ringed);
      if (onBtn !== "hidden-btn") throw new Error(`a tool over Hidden: ringed are ${onBtn}`);
      if (!(await isHidden(T("smoke-delta"))) || (await btn.locator(".count").textContent()) !== String(was + 1)) throw new Error(`a tool let go on Hidden: hidden ${await isHidden(T("smoke-delta"))}, the button says ${await btn.getAttribute("aria-label")}`);
      if (await ringed()) throw new Error(`after the drop, still ringed: ${await ringed()}`);
      // Into the open drawer: the same.
      await btn.click();
      const drawer = page.locator(".hidden-drawer:not([hidden])");
      await drawer.waitFor();
      const onDrawer = await drag(T("smoke-gamma"), () => centre(".hidden-drawer .hidden-tools"), ringed);
      if (onDrawer !== "hidden-drawer") throw new Error(`a tool over the drawer: ringed are ${onDrawer}`);
      if (!(await isHidden(T("smoke-gamma")))) throw new Error("a tool let go in the drawer isn't hidden");
      same("the drawer, with both", (await drawer.locator(".hidden-tool .tile-label").allInnerTexts()).filter((n: string) => n.startsWith("Smoke")), ["Smoke Delta", "Smoke Gamma"]);
      // A widget isn't hidden: nothing is ringed, and it stays on Home.
      const onWidget = await drag(W, () => centre(".hidden-drawer .hidden-tools"), ringed);
      if (onWidget || (await isHidden(W)) || !(await page.locator(W).count())) throw new Error(`a widget let go in the drawer: ringed ${onWidget}, hidden ${await page.locator(W).count() && (await isHidden(W))}`);
      await page.screenshot({ path: shot("smoke1-hidden-drawer") });
      await page.keyboard.press("Escape");
      await drawer.waitFor({ state: "detached" });
      await page.locator(".topbar button", { hasText: "Done" }).click();
      await page.locator(".home-grid:not(.editing)").waitFor();
      await savedHidden("Done saves the tools dragged onto Hidden", ["smoke-delta", "smoke-gamma"]);

      // By a finger, on a phone: a tool held, lifted and let go on Hidden is hidden.
      await okJson("Smoke Delta on Home again", ownerApi("/home/icons/smoke-delta", "PUT", { shown: true }));
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: "reduce" });
      try {
        await ctx.addCookies(await page.context().cookies());
        const phone = await ctx.newPage();
        await phone.goto(`${web}/#/`);
        await phone.locator(T("smoke-delta")).waitFor();
        await phone.locator(".home-edit").tap();
        await phone.locator(".home-grid.editing").waitFor();
        await phone.locator(T("smoke-delta")).scrollIntoViewIfNeeded();
        const cdp = await ctx.newCDPSession(phone);
        const a = await centre(`${T("smoke-delta")} .tile-icon`, phone);
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [a] });
        await phone.waitForTimeout(450);
        const b = await centre(".hidden-btn", phone);
        // At a finger's pace: Chromium on Linux takes a thrown touch for a fling.
        for (let i = 1; i <= 8; i++) {
          await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: Math.round(a.x + ((b.x - a.x) * i) / 8), y: Math.round(a.y + ((b.y - a.y) * i) / 8) }] });
          await phone.waitForTimeout(40);
        }
        await phone.waitForTimeout(200);
        const ring = await phone.evaluate(() => [...document.querySelectorAll(".drop-hide")].map((el) => el.className.split(" ")[0]).join());
        await phone.screenshot({ path: shot("smoke1-hidden-phone") });
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await phone.waitForTimeout(300);
        if (ring !== "hidden-btn") throw new Error(`a finger's tool over Hidden: ringed are ${ring}`);
        if (!(await isHidden(T("smoke-delta"), phone))) throw new Error("a tool a finger let go on Hidden isn't hidden");
        await phone.locator(".topbar button", { hasText: "Done" }).tap();
        await phone.locator(".home-grid:not(.editing)").waitFor();
        await savedHidden("Done saves the tool a finger dragged onto Hidden", ["smoke-delta", "smoke-gamma"]);
      } finally {
        await ctx.close();
      }

      // Show on Home turned off from a tile: the toast has Undo, which puts the tool back where it stood.
      await okJson("Smoke Delta on Home again", ownerApi("/home/icons/smoke-delta", "PUT", { shown: true }));
      await page.reload();
      await page.locator(T("smoke-delta")).waitFor();
      const placed = await tilesOf();
      await page.locator(T("smoke-delta")).click({ button: "right" });
      await menu.getByRole("menuitemcheckbox", { name: "Show on Home" }).click();
      const off = page.locator(".toast", { hasText: "Smoke Delta is off Home" });
      await off.waitFor();
      await page.screenshot({ path: shot("smoke1-undo-toast") });
      await off.getByRole("button", { name: "Undo" }).click();
      await page.locator(".toast", { hasText: "Smoke Delta is on Home again" }).waitFor();
      if (await isHidden(T("smoke-delta"))) throw new Error("Undo didn't put the tile back");
      same("Home after Undo: the tool back where it stood", await tilesOf(), placed);
      await savedHidden("Undo saved", ["smoke-gamma"]);
      // From its own page: the same.
      await page.goto(`${web}/#/app/smoke-delta`);
      await page.locator(".app-frame").waitFor();
      await page.locator(".glass-bar").getByRole("button", { name: "More" }).first().click();
      await page.waitForFunction(() => [...document.querySelectorAll(".menu.context .menu-item")].some((b) => b.querySelector("span")?.textContent === "Show on Home" && b.getAttribute("aria-checked") === "true"));
      await page.locator(".menu.context").getByRole("menuitemcheckbox", { name: "Show on Home" }).click();
      const offHere = page.locator(".toast", { hasText: "Smoke Delta is off Home" });
      await offHere.waitFor();
      await savedHidden("Show on Home off from its own page", ["smoke-delta", "smoke-gamma"]);
      // Pressed on the tool's own page, Undo leaves the running tool as it is: its frame isn't made anew.
      const frameBefore = await page.locator("iframe.app-frame").first().elementHandle();
      await offHere.getByRole("button", { name: "Undo" }).click();
      await page.locator(".toast", { hasText: "Smoke Delta is on Home again" }).waitFor();
      await page.waitForTimeout(500);
      if (!(await frameBefore!.evaluate((f: Element) => f.isConnected))) throw new Error("Undo on the tool's own page started the tool anew");
      if (await page.locator(".toast", { hasText: "Smoke Delta is on Home again" }).getByRole("button", { name: "Undo" }).count()) throw new Error("Undo's own toast has an Undo");
      await savedHidden("Undo from its own page saved", ["smoke-gamma"]);
      // Off from its own page, then Home, where Undo is pressed: the toast outlives the page, and Home is drawn again
      // with the tool on it (a Home drawn while it was off would hide it again at its next save).
      await page.locator(".glass-bar").getByRole("button", { name: "More" }).first().click();
      await page.locator(".menu.context").getByRole("menuitemcheckbox", { name: "Show on Home" }).click();
      await offHere.waitFor();
      await savedHidden("Show on Home off from its own page, again", ["smoke-delta", "smoke-gamma"]);
      await page.evaluate(() => (location.hash = "#/"));
      await page.locator(T("smoke-delta")).waitFor({ state: "attached" });
      if (!(await isHidden(T("smoke-delta")))) throw new Error("Home drawn while Smoke Delta is off shows it");
      await offHere.getByRole("button", { name: "Undo" }).click();
      await page.locator(".toast", { hasText: "Smoke Delta is on Home again" }).last().waitFor();
      await page.waitForFunction((sel: string) => { const el = document.querySelector(sel) as HTMLElement | null; return !!el && !el.hidden && el.offsetParent !== null; }, T("smoke-delta"), { timeout: 10_000 }).catch(() => { throw new Error("Undo pressed on Home leaves Smoke Delta hidden there"); });
      await savedHidden("Undo pressed on Home saved", ["smoke-gamma"]);
    } finally {
      await folders.restore(["smoke-alpha", "smoke-beta", "smoke-gamma", "smoke-delta"], before, orderBefore);
    }
  });

  await step("Home's folders by dragging: over a tile's edge the others make room as ever; a tool held over the middle of another makes a folder there, its name ready to type, and held over a folder it goes in; the folder's tile carries its tools' most urgent badge; a tool dragged out of the open folder past the panel's edge is on Home; a drag called off with Esc changes nothing; in Edit Home a folder opens, its tools aren't opened, and they are dragged, by a finger too; in A–Z order a tool is dragged only into a folder (#271)", async () => {
    const { install, same, tilesOf, shows, saved } = folders;
    const before = await okJson("Home", ownerApi("/home"));
    const orderBefore = (await okJson("the tools", ownerApi("/capabilities"))).map((c: any) => c.id);
    const T = (id: string) => `.home-grid:not(.folder-grid) > .tile[data-id="${id}"]`;
    const F = ".home-grid:not(.folder-grid) > .tile[data-folder]:not([hidden])";
    const PANEL = "dialog.folder[open]";
    const panel = page.locator(PANEL);
    /** A point on a tile's icon, by shares of its box (the middle by default). */
    const on = async (p: any, selector: string, fx = 0.5, fy = 0.5) => {
      // Where it stays, not where it is on its way.
      await settled(p);
      const b = (await p.locator(`${selector} .tile-icon > .app-icon`).first().boundingBox())!;
      return { x: b.x + b.width * fx, y: b.y + b.height * fy };
    };
    /** The tiles that have taken hold: which, and how each shows. */
    const lit = (p: any) =>
      p.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".tile.drop-into")]
          .map((el) => `${el.dataset.id ?? "folder"}: ${el.querySelectorAll(".tile-icon > .folder-tile > .app-icon").length} small, ${getComputedStyle(el.querySelector(".folder-tile")!).outlineStyle}${el.classList.contains("is-folder") ? `, ${getComputedStyle(el.querySelector(".folder-tile")!).transform}` : ""}`)
          .join(" ; "),
      );
    /** Waits until the tiles that have taken hold are as said: the hold is a timer and a folder grows over a moment, so a slow machine is there later. */
    const holds = async (p: any, want: RegExp, what: string) => {
      const by = Date.now() + 5_000;
      let now = await lit(p);
      while (!want.test(now) && Date.now() < by) {
        await p.waitForTimeout(50);
        now = await lit(p);
      }
      if (!want.test(now)) throw new Error(`${what}: "${now}"`);
    };
    /** A mouse picks a tile up at `from` and goes to each point, resting there; it lets go unless `keep`. */
    const drag = async (from: { x: number; y: number }, points: { x: number; y: number; rest?: number }[], { keep = false } = {}) => {
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(from.x + 6, from.y + 6, { steps: 3 });
      for (const to of points) {
        await page.mouse.move(to.x, to.y, { steps: 6 });
        // A real drag says where it is again and again; the browser's test drag says it once for a move that stays on an element.
        await page.mouse.move(to.x + 1, to.y);
        await page.waitForTimeout(to.rest ?? 60);
      }
      if (!keep) await page.mouse.up();
    };
    /** A new folder's name is ready to type: typed, then Enter. */
    const name = async (p: any, text: string) => {
      const box = p.locator(`${F} input.rename`);
      await box.waitFor();
      if (!(await box.evaluate((i: HTMLInputElement) => document.activeElement === i && i.value === "Folder" && i.selectionStart === 0 && i.selectionEnd === i.value.length))) throw new Error("a folder made by dragging hasn't its name selected and ready to type");
      await p.keyboard.type(text);
      await p.keyboard.press("Enter");
    };
    // (Its own tools: the menu step's are deleted by now, and a deleted tool's id is kept.)
    await install("drag-alpha", "Drag Alpha");
    await install("drag-beta", "Drag Beta");
    // One that needs the owner once it's built: it asks for a host.
    await install("drag-gamma", "Drag Gamma", "probe");
    try {
      await page.goto(`${web}/#/`);
      await page.reload();
      await page.locator(T("drag-gamma")).waitFor();
      const start = await tilesOf();
      same("the step's tools, last on Home", start.slice(-3), ["Drag Alpha", "Drag Beta", "Drag Gamma"]);
      const rest = start.slice(0, -3);

      // Over a tile's edge: the others make room as ever, and nothing takes hold.
      await drag(await on(page, T("drag-beta")), [{ ...(await on(page, T("drag-alpha"), 0.05)), rest: 400 }], { keep: true });
      if (await lit(page)) throw new Error(`over a tile's edge a tile has taken hold: ${await lit(page)}`);
      await page.mouse.up();
      await shows("a tool dragged over another's edge", [...rest, "Drag Beta", "Drag Alpha", "Drag Gamma"]);
      await saved("no folder from a drag over an edge", []);
      // Called off with Esc after the others made room: the tile is back where it stood, and nothing is saved.
      const order = async () => (await okJson("Home", ownerApi("/home"))).layout.flatMap((e: any) => (e.type === "icon" ? [e.id] : [])).join();
      const orderNow = await order();
      await drag(await on(page, T("drag-gamma")), [{ ...(await on(page, T("drag-beta"), 0.05)), rest: 300 }], { keep: true });
      same("Home while Drag Gamma makes room", await tilesOf(), [...rest, "Drag Gamma", "Drag Beta", "Drag Alpha"]);
      await page.keyboard.press("Escape");
      await page.mouse.up();
      await page.waitForTimeout(500);
      same("Home after Esc", await tilesOf(), [...rest, "Drag Beta", "Drag Alpha", "Drag Gamma"]);
      if ((await order()) !== orderNow) throw new Error(`a drag called off with Esc saved: ${await order()}`);

      // Across a tool's middle without resting there: nothing takes hold either.
      await drag(await on(page, T("drag-gamma")), [{ ...(await on(page, T("drag-alpha"))), rest: 100 }], { keep: true });
      if (await lit(page)) throw new Error(`a tile has taken hold after a tenth of a second: ${await lit(page)}`);
      // Held there: the tool shows as the folder it will be, holding it small, ringed. Leaving the middle takes that back.
      await holds(page, /^drag-alpha: 1 small, solid$/, "a tool held over another's middle");
      await page.screenshot({ path: shot("folder-drag-on-tool") });
      const edge = await on(page, T("drag-alpha"), 0.02);
      await page.mouse.move(edge.x, edge.y, { steps: 3 });
      await page.mouse.move(edge.x + 1, edge.y);
      if ((await lit(page)) || (await page.locator(`${T("drag-alpha")} .tile-icon > .app-icon:not(.folder-tile)`).count()) !== 1) throw new Error(`after leaving the middle: "${await lit(page)}"`);
      // Back on it, held, and let go: a folder where that tool stood, that tool first, its name ready to type.
      const again = await on(page, T("drag-alpha"));
      await page.mouse.move(again.x, again.y, { steps: 3 });
      await page.mouse.move(again.x + 1, again.y);
      await holds(page, /^drag-alpha: 1 small, solid$/, "held over the middle again");
      await page.mouse.up();
      await name(page, "Pair");
      await shows("Home with the folder made by a drag", [...rest, "Drag Beta", "{Pair}"]);
      await saved("the folder made by a drag", ["Pair: drag-alpha drag-gamma"]);

      // Its tile carries one badge, the most urgent of its tools': Drag Gamma needs the owner. Allowed, the badge goes.
      const badge = page.locator(`${F} .folder-tile > .badge`);
      await badge.waitFor();
      if ((await page.locator(F).getAttribute("aria-label")) !== "Pair, folder, 2 apps, an app needs you") throw new Error(`the folder says: ${await page.locator(F).getAttribute("aria-label")}`);
      await page.screenshot({ path: shot("folder-badge") });
      // Allowed while the folder is open: Home isn't drawn again under the panel (its tiles are that drawing's), and
      // is once the panel closes, without the badge.
      await page.locator(F).click();
      await panel.waitFor();
      const drawsOpen = await homeDraws();
      await okJson("allowing Drag Gamma's host", ownerApi("/capabilities/drag-gamma/grants/approve", "POST"));
      await page.waitForTimeout(7_000);
      if ((await panel.count()) !== 1 || (await homeDraws()) !== drawsOpen) throw new Error(`Home's refresh while a folder is open: the panel ${(await panel.count()) ? "stayed" : "went"}, Home drawn ${(await homeDraws()) - drawsOpen} times`);
      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "detached" });
      await badge.waitFor({ state: "detached", timeout: 15_000 });
      if ((await homeDraws()) === drawsOpen) throw new Error("Home wasn't drawn again once the folder closed");
      if ((await page.locator(F).getAttribute("aria-label")) !== "Pair, folder, 2 apps") throw new Error(`the folder says, with nothing to do: ${await page.locator(F).getAttribute("aria-label")}`);

      // Held over a folder's middle, then Esc: nothing holds, and the tool stays out.
      await drag(await on(page, T("drag-beta")), [await on(page, F)], { keep: true });
      await holds(page, /^folder: /, "a tool held over a folder's middle, to be called off");
      await page.keyboard.press("Escape");
      await page.mouse.up();
      await page.waitForTimeout(500);
      if (await lit(page)) throw new Error(`after Esc a tile still holds: ${await lit(page)}`);
      await shows("Home after Esc over the folder", [...rest, "Drag Beta", "{Pair}"]);
      await saved("nothing put in by a drag called off", ["Pair: drag-alpha drag-gamma"]);
      // Held over a folder's middle: it grows a little and is ringed; let go, the tool goes in, last.
      await drag(await on(page, T("drag-beta")), [await on(page, F)], { keep: true });
      await holds(page, /^folder: 2 small, solid, matrix\(1\.1, /, "a tool held over a folder's middle");
      await page.screenshot({ path: shot("folder-drag-on-folder") });
      await page.mouse.up();
      await shows("Home with all three in the folder", [...rest, "{Pair}"]);
      await saved("all three in it", ["Pair: drag-alpha drag-gamma drag-beta"]);

      // Out of the open folder past its edge, then Esc: the tool is in the folder again, and nothing is saved.
      await page.locator(F).click();
      await panel.waitFor();
      await settled(page);
      const box = (await panel.boundingBox())!;
      await drag(await on(page, `${PANEL} .tile[data-id="drag-beta"]`), [{ x: box.x + box.width - 8, y: box.y + box.height - 8, rest: 150 }], { keep: true });
      await page.mouse.move(box.x + box.width + 40, box.y + box.height + 60, { steps: 4 });
      await panel.waitFor({ state: "detached" });
      same("the tool over Home, before Esc", await tilesOf(), [...rest, "{Pair}", "Drag Beta"]);
      await page.keyboard.press("Escape");
      await page.mouse.up();
      await page.waitForTimeout(500);
      await shows("Home after Esc out of the folder", [...rest, "{Pair}"]);
      await saved("still all three in it", ["Pair: drag-alpha drag-gamma drag-beta"]);

      // Out of the open folder: inside the panel it stays open; past its edge it closes and the tool is on Home,
      // right after the folder until it is moved on.
      await page.locator(F).click();
      await panel.waitFor();
      await drag(await on(page, `${PANEL} .tile[data-id="drag-beta"]`), [{ x: box.x + box.width - 8, y: box.y + box.height - 8, rest: 150 }], { keep: true });
      if ((await panel.count()) !== 1) throw new Error("the folder closed while its tool was dragged inside it");
      await page.mouse.move(box.x + box.width + 40, box.y + box.height + 60, { steps: 4 });
      await panel.waitFor({ state: "detached" });
      same("the tool over Home", await tilesOf(), [...rest, "{Pair}", "Drag Beta"]);
      await page.mouse.up();
      await saved("one dragged out", ["Pair: drag-alpha drag-gamma"]);
      await shows("Home with one dragged out", [...rest, "{Pair}", "Drag Beta"]);

      // Edit Home (its tiles wiggle, and a click waits for one that stands still: no motion from here on). A folder
      // opens there too; a tool in it isn't opened; dragged out, it is on Home and Edit Home stays open.
      await page.emulateMedia({ reducedMotion: "reduce" });
      // A drop saves, and Home draws itself again, more than once: the E key belongs to a drawing, and one pressed
      // while the next drawing is on its way is lost. So Home is let come to rest first.
      for (let n = await homeDraws(), still = 0; still < 5; ) {
        await page.waitForTimeout(100);
        const now = await homeDraws();
        [still, n] = [now === n ? still + 1 : 0, now];
      }
      await page.keyboard.press("e");
      await page.locator(".home-grid.editing").waitFor();
      await page.locator(F).click();
      await panel.waitFor();
      await page.locator(`${PANEL} .tile[data-id="drag-gamma"]`).click();
      await page.waitForTimeout(300);
      if (!/#\/$/.test(page.url()) || (await panel.count()) !== 1) throw new Error(`a tap on a tool in a folder, in Edit Home, went to ${page.url()}`);
      await settled(page);
      const inEdit = (await panel.boundingBox())!;
      await drag(await on(page, `${PANEL} .tile[data-id="drag-gamma"]`), [{ x: inEdit.x + inEdit.width + 40, y: inEdit.y + inEdit.height + 60, rest: 200 }]);
      await saved("one dragged out in Edit Home", ["Pair: drag-alpha"]);
      await shows("Home with two dragged out", [...rest, "{Pair}", "Drag Gamma", "Drag Beta"]);
      await page.locator(".home-grid.editing").waitFor();
      // The last one out: the folder goes.
      await page.locator(F).click();
      await panel.waitFor();
      await settled(page);
      const last = (await panel.boundingBox())!;
      await drag(await on(page, `${PANEL} .tile[data-id="drag-alpha"]`), [{ x: last.x + last.width + 40, y: last.y + last.height + 60, rest: 200 }]);
      await saved("the last one dragged out", []);
      await shows("Home with no folder", [...rest, "Drag Alpha", "Drag Gamma", "Drag Beta"]);
      await page.locator(".home-grid.editing").waitFor();
      await page.locator(".topbar button", { hasText: "Done" }).click();
      await page.locator(".home-grid:not(.editing)").first().waitFor();

      // A–Z: a tool is picked up, but nothing makes room for it and letting go elsewhere leaves it where it was;
      // held over a tool's middle it makes a folder, which stands by its name and isn't picked up itself.
      const laid = (await okJson("Home", ownerApi("/home"))).layout;
      await okJson("A–Z", ownerApi("/home/layout", "PUT", { entries: laid.map(storedEntry), sort: "az" }));
      await page.reload();
      await page.locator(T("drag-gamma")).waitFor();
      const sorted = await tilesOf();
      await drag(await on(page, T("drag-gamma")), [{ ...(await on(page, T("drag-alpha"), 0.02)), rest: 300 }], { keep: true });
      same("in A–Z order, a tool dragged over another's edge", await tilesOf(), sorted);
      await page.mouse.up();
      await page.waitForTimeout(300);
      same("in A–Z order, a tool let go on another's edge", await tilesOf(), sorted);
      await drag(await on(page, T("drag-gamma")), [{ ...(await on(page, T("drag-alpha"))), rest: 450 }]);
      await name(page, "Zeta");
      await saved("a folder made in A–Z order", ["Zeta: drag-alpha drag-gamma"]);
      const plain = (n: string) => n.replace(/^\{|\}$/g, "");
      await shows("the folder by its name among the tools", [...sorted.filter((n) => n !== "Drag Alpha" && n !== "Drag Gamma"), "{Zeta}"].sort((a, b) => (a === "widget" || b === "widget" ? 0 : plain(a).localeCompare(plain(b), undefined, { sensitivity: "base", numeric: true }))));
      const starts = await page.evaluate((sel: string) => {
        const el = document.querySelector(sel)!;
        const start = new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() });
        el.dispatchEvent(start);
        el.dispatchEvent(new DragEvent("dragend", { bubbles: true }));
        return !start.defaultPrevented;
      }, F);
      if (starts) throw new Error("in A–Z order a folder is picked up");
      // Renamed in Edit Home, a folder is saved at once with the order chosen there: My order pressed, then the rename.
      for (let n = await homeDraws(), still = 0; still < 5; ) {
        await page.waitForTimeout(100);
        const now = await homeDraws();
        [still, n] = [now === n ? still + 1 : 0, now];
      }
      await page.keyboard.press("e");
      await page.locator(".home-grid.editing").waitFor();
      await page.locator('.topbar [aria-label="Order"] button', { hasText: "My order" }).click();
      await page.locator(F).click({ button: "right" });
      await page.locator(".menu.context button", { hasText: /^Rename$/ }).click();
      await page.locator(`${F} input.rename`).fill("Zed");
      await page.keyboard.press("Enter");
      await saved("the folder renamed in Edit Home", ["Zed: drag-alpha drag-gamma"]);
      const { sort: chosen } = await okJson("Home", ownerApi("/home"));
      if (chosen !== null) throw new Error(`a folder renamed in Edit Home after My order saved the order as ${JSON.stringify(chosen)}`);
      await page.locator(".topbar button", { hasText: "Done" }).click();
      await page.locator(".home-grid:not(.editing)").first().waitFor();
      await okJson("My order, no folder", ownerApi("/home/layout", "PUT", { entries: laid.map(storedEntry), sort: null }));

      // A finger, in Edit Home on a phone: the same three ways.
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: "reduce" });
      try {
        await ctx.addCookies(await page.context().cookies());
        const phone = await ctx.newPage();
        const cdp = await ctx.newCDPSession(phone);
        const touch = (type: "touchStart" | "touchMove" | "touchEnd" | "touchCancel", at?: { x: number; y: number }) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: at ? [{ x: Math.round(at.x), y: Math.round(at.y) }] : [] });
        // At a finger's pace, and at rest at the end: thrown and let go at once, the browser takes a touch for a fling
        // and on Linux gives the next tap within a second no click (see the Edit Home step).
        const glide = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
          for (let i = 1; i <= 6; i++) {
            await touch("touchMove", { x: from.x + ((to.x - from.x) * i) / 6, y: from.y + ((to.y - from.y) * i) / 6 });
            await phone.waitForTimeout(30);
          }
          await phone.waitForTimeout(150);
        };
        const seen = () =>
          phone.evaluate(() => ({
            lifted: document.querySelectorAll(".tile-lifted").length,
            gaps: document.querySelectorAll(".home-grid:not(.folder-grid) > .tile-gap").length,
            inPanel: document.querySelectorAll(".folder-grid > .tile-gap").length,
            panel: document.querySelectorAll("dialog.folder[open]").length,
            editing: document.querySelectorAll(".home-grid.editing").length,
          }));
        const said = (s: unknown) => JSON.stringify(s);
        /** The middle of a tile's icon, with the tile brought into view first. */
        const mid = (selector: string) =>
          phone.evaluate((selector: string) => {
            const el = document.querySelector<HTMLElement>(selector)!;
            el.scrollIntoView({ block: "center" });
            const r = el.querySelector(".tile-icon > .app-icon")!.getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
          }, selector);
        await phone.goto(`${web}/#/`);
        await phone.locator(T("drag-gamma")).waitFor();
        await phone.locator(".home-edit").tap();
        await phone.locator(".home-grid.editing").waitFor();

        // Held, lifted, and rested on another tool's middle: that tool takes hold after the rest, not before.
        await mid(T("drag-alpha"));
        const from = await mid(T("drag-beta"));
        await touch("touchStart", from);
        await phone.waitForTimeout(400);
        const to = await on(phone, T("drag-alpha"));
        // Straight there, at a finger's pace: on the way it crosses the tool's corner (with Between's taller rows), and
        // the tool stays where it is (a tile makes room only once a finger has been over its half a moment).
        await glide(from, to);
        if (await lit(phone)) throw new Error(`by touch a tile has taken hold at once: ${await lit(phone)}`);
        await holds(phone, /^drag-alpha: 1 small, solid$/, "a tool held by touch over another's middle");
        if ((await seen()).lifted !== 1) throw new Error(`a tool held by touch over another's middle: ${said(await seen())}`);
        await phone.screenshot({ path: shot("folder-drag-touch") });
        await touch("touchEnd");
        await name(phone, "Trio");
        await saved("a folder made by touch", ["Trio: drag-alpha drag-beta"]);
        await phone.locator(`${F} .tile-label`, { hasText: "Trio" }).waitFor();
        if ((await seen()).editing !== 1) throw new Error("Edit Home closed when a folder was made by touch");

        // A tap opens the folder in Edit Home. A tool held in it lifts and its place stays open; it shows past the
        // panel's edge on its way out; past the edge the panel closes and the tool is over Home, where it lands.
        await phone.locator(F).tap();
        await phone.locator(PANEL).waitFor();
        const inFolder = await on(phone, `${PANEL} .tile[data-id="drag-beta"]`);
        const bottom = await phone.evaluate(() => document.querySelector("dialog.folder[open]")!.getBoundingClientRect().bottom);
        await touch("touchStart", inFolder);
        await phone.waitForTimeout(400);
        const atEdge = { x: inFolder.x, y: bottom - 6 };
        await glide(inFolder, atEdge);
        const inside = await seen();
        const hangs = await phone.evaluate(() => document.querySelector(".tile-lifted")!.getBoundingClientRect().bottom > document.querySelector("dialog.folder[open]")!.getBoundingClientRect().bottom);
        if (inside.lifted !== 1 || inside.inPanel !== 1 || inside.panel !== 1 || !hangs) throw new Error(`a tool lifted in an open folder: ${said(inside)}${hangs ? "" : ", cut off at the panel's edge"}`);
        await phone.screenshot({ path: shot("folder-drag-touch-out") });
        const past = { x: inFolder.x, y: bottom + 70 };
        await glide(atEdge, past);
        const outside = await seen();
        if (outside.panel !== 0 || outside.lifted !== 1 || outside.gaps !== 1) throw new Error(`a tool taken past the panel's edge: ${said(outside)}`);
        await touch("touchEnd");
        await saved("one taken out by touch", ["Trio: drag-alpha"]);
        await phone.locator(T("drag-beta")).waitFor();
        if ((await seen()).editing !== 1 || (await seen()).lifted !== 0) throw new Error(`after a tool landed on Home by touch: ${said(await seen())}`);

        // A touch the system takes away after the tool left its folder: the tool is back in it.
        await phone.locator(F).tap();
        await phone.locator(PANEL).waitFor();
        const lastIn = await on(phone, `${PANEL} .tile[data-id="drag-alpha"]`);
        const edgeNow = await phone.evaluate(() => document.querySelector("dialog.folder[open]")!.getBoundingClientRect().bottom);
        await touch("touchStart", lastIn);
        await phone.waitForTimeout(400);
        await glide(lastIn, { x: lastIn.x, y: edgeNow + 70 });
        if ((await seen()).panel !== 0 || (await seen()).lifted !== 1) throw new Error(`the last tool taken past the panel's edge: ${said(await seen())}`);
        await touch("touchCancel");
        const back = await seen();
        if (back.lifted || back.gaps || (await phone.locator(F).count()) !== 1 || (await phone.locator(T("drag-alpha")).count())) throw new Error(`after a touch taken away outside the folder: ${said(back)}`);
        await phone.locator(".topbar button", { hasText: "Done" }).tap();
        await phone.locator(".home-grid:not(.editing)").first().waitFor();
        await saved("the folder as it was before the touch that was taken away", ["Trio: drag-alpha"]);
      } finally {
        await ctx.close();
      }
    } finally {
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await folders.restore(["drag-alpha", "drag-beta", "drag-gamma"], before, orderBefore);
    }
  });

  await step("a widget its tool draws is drawn once and stays: a folder made and filled by dragging, a tool dragged out of it and Done leave its frame as it is, never loaded anew and never blank; dragged with a mouse, a widget lifts whole, its drawing inside its tile, follows the pointer, and lands where its gap is; in a browser without moveBefore too, as Safari (smoke 0.4.17 #12, #15)", async () => {
    const { install, saved, tilesOf } = folders;
    const before = await okJson("Home", ownerApi("/home"));
    const orderBefore = (await okJson("the tools", ownerApi("/capabilities"))).map((c: any) => c.id);
    const T = (id: string) => `.home-grid:not(.folder-grid) > .tile[data-id="${id}"]`;
    const F = ".home-grid:not(.folder-grid) > .tile[data-folder]:not([hidden])";
    const PANEL = "dialog.folder[open]";
    const W = '.tile-widget[aria-label="Notes, Kept Widget widget"]';
    const on = async (selector: string, fx = 0.5, fy = 0.5) => {
      const b = (await page.locator(`${selector} .tile-icon > .app-icon`).first().boundingBox())!;
      return { x: b.x + b.width * fx, y: b.y + b.height * fy };
    };
    const drag = async (from: { x: number; y: number }, points: { x: number; y: number; rest?: number }[], { keep = false } = {}) => {
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(from.x + 6, from.y + 6, { steps: 3 });
      for (const to of points) {
        await page.mouse.move(to.x, to.y, { steps: 6 });
        await page.mouse.move(to.x + 1, to.y);
        await page.waitForTimeout(to.rest ?? 60);
      }
      if (!keep) await page.mouse.up();
    };
    // A browser without moveBefore (Safari): Home moves the other tiles around a widget's, never the widget's itself.
    const moveBefore = (on: boolean) =>
      page.evaluate((on: boolean) => {
        const [w, E] = [window as any, Element.prototype as any];
        if (!on && E.moveBefore) (w.realMoveBefore = E.moveBefore), delete E.moveBefore;
        if (on && w.realMoveBefore) E.moveBefore = w.realMoveBefore;
      }, on);
    const rested = async () => {
      for (let n = await homeDraws(), still = 0; still < 5; ) {
        await page.waitForTimeout(100);
        const now = await homeDraws();
        [still, n] = [now === n ? still + 1 : 0, now];
      }
    };
    // The own-widget fixture under an id of its own (a deleted tool's id stays taken).
    const ownDir = mkdtempSync(join(tmpdir(), "hewn-e2e-kept-widget-"));
    cpSync(join(FIX, "own-widget"), ownDir, { recursive: true });
    editJson(join(ownDir, "app.json"), (m) => Object.assign(m, { id: "kept-widget", name: "Kept Widget", widgets: m.widgets.filter((w: { name: string }) => w.name !== "hostile") }));
    rmSync(join(ownDir, "ui/widgets/hostile.html"));
    const installed = await sv.admin("install", { name: "Kept Widget", purpose: "Own widgets", dir: ownDir, wait: true });
    rmSync(ownDir, { recursive: true, force: true });
    if (installed.status !== "promoted") throw new Error(installed.log?.join("\n"));
    await install("keep-alpha", "Keep Alpha");
    await install("keep-beta", "Keep Beta");
    try {
      await okJson("placing the widget", ownerApi("/home/widgets", "POST", { id: "kept-widget", widget: "notes", size: "small" }));
      await page.goto(`${web}/#/`);
      await page.reload();
      await page.locator(`${W} .jw-own:not(.loading) > iframe:not([hidden])`).waitFor({ timeout: 15_000 });
      // From here on: the frame that drew it, how often it loads, and whether the widget is ever without its drawing.
      await page.evaluate((W: string) => {
        const w = window as any;
        w.keptFrame = document.querySelector(`${W} iframe`);
        w.keptLoads = 0;
        w.keptBlank = 0;
        w.keptFrame.addEventListener("load", () => w.keptLoads++);
        w.keptWatch = new MutationObserver(() => {
          if (!document.querySelector(`${W} .jw-own:not(.loading) > iframe:not([hidden])`)) w.keptBlank++;
        });
        w.keptWatch.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "hidden"] });
      }, W);
      // A widget's tile drawn again takes what Home has now: a field Home no longer sends (missing, stale, open) goes too.
      const left = await page.evaluate(async () => {
        const [at, kitAt] = ["/app/widgets.js", "/kit.js"];
        const [{ widgetTile }, { caps }] = [await import(at), await import(kitAt)];
        const c = [...(await caps()).values()].find((x: any) => x.id === "kept-widget");
        const base = { type: "widget", key: "probe", id: "kept-widget", widget: "notes", size: "small", input: {}, view: null, at: null, error: null };
        const t = widgetTile({ ...base, missing: true, stale: true, open: "notes" }, c, {});
        t.rebind(c, { ...base, title: "Notes", sizes: ["small"], own: true }, {});
        return ["missing", "stale", "open"].filter((k) => k in t.entry);
      });
      if (left.length) throw new Error(`a widget drawn again kept what Home no longer sends: ${left.join(", ")}`);
      const kept = async (after: string) => {
        const s = await page.evaluate((W: string) => {
          const w = window as any;
          return { same: document.querySelector(`${W} iframe`) === w.keptFrame && w.keptFrame.isConnected, loads: w.keptLoads, blank: w.keptBlank };
        }, W);
        if (!s.same || s.loads || s.blank) throw new Error(`after ${after}, the widget's frame: ${s.same ? "the same" : "another"}, loaded ${s.loads} times, without its drawing ${s.blank} times`);
      };

      // Edit Home: Keep Beta held over Keep Alpha's middle makes a folder (Home drawn again, its name ready to type).
      // Without moveBefore up to the folder's Done; the widget's first drag has it.
      await moveBefore(false);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.keyboard.press("e");
      await page.locator(".home-grid.editing").waitFor();
      await drag(await on(T("keep-beta")), [{ ...(await on(T("keep-alpha"))), rest: 450 }]);
      await page.locator(`${F} input.rename`).waitFor();
      await page.keyboard.type("Keepers");
      await page.keyboard.press("Enter");
      await saved("the folder made by dragging", ["Keepers: keep-alpha keep-beta"]);
      await kept("a folder made by dragging");
      // Dragged out of the open folder past its edge: on Home, saved, Home drawn again.
      await page.locator(F).click();
      await page.locator(PANEL).waitFor();
      const box = (await page.locator(PANEL).boundingBox())!;
      await drag(await on(`${PANEL} .tile[data-id="keep-beta"]`), [{ x: box.x + box.width + 40, y: box.y + box.height + 60, rest: 200 }]);
      await saved("one dragged out", ["Keepers: keep-alpha"]);
      await page.locator(T("keep-beta")).waitFor();
      await kept("a tool dragged out of a folder");
      // And into the folder again, held over it.
      await rested();
      await drag(await on(T("keep-beta")), [{ ...(await on(F)), rest: 450 }]);
      await saved("one dragged in", ["Keepers: keep-alpha keep-beta"]);
      await kept("a tool dragged into a folder");
      await rested();
      await page.locator(".topbar button", { hasText: "Done" }).click();
      await page.locator(".home-grid:not(.editing)").first().waitFor();
      await rested();
      await kept("Done");
      await moveBefore(true);

      // A widget dragged with a mouse lifts whole: the tile follows the pointer with its drawing inside it, a gap where
      // it will land. (The browser's own picture of a drag leaves out a tile's glass: the drawing came loose from it.)
      await page.keyboard.press("e");
      await page.locator(".home-grid.editing").waitFor();
      const order = await tilesOf();
      const at = (await page.locator(W).boundingBox())!;
      const from = { x: at.x + 20, y: at.y + 20 };
      const look = () =>
        page.evaluate((W: string) => {
          const el = document.querySelector<HTMLElement>(W)!;
          const [t, f] = [el.getBoundingClientRect(), el.querySelector("iframe")!.getBoundingClientRect()];
          const mid = (r: DOMRect) => [r.left + r.width / 2, r.top + r.height / 2];
          return { lifted: el.classList.contains("tile-lifted"), gaps: document.querySelectorAll(".home-grid > .tile-gap").length, tile: mid(t), frame: mid(f), inside: f.left >= t.left - 1 && f.right <= t.right + 1 && f.top >= t.top - 1 && f.bottom <= t.bottom + 1 };
        }, W);
      await drag(from, [{ x: from.x + 30, y: from.y + 40, rest: 150 }], { keep: true });
      const one = await look();
      await page.mouse.move(from.x + 150, from.y + 80, { steps: 6 });
      await page.mouse.move(from.x + 151, from.y + 80);
      await page.waitForTimeout(150);
      const two = await look();
      await page.screenshot({ path: shot("widget-drag-lifted") });
      const moved = (a: number[], b: number[]) => [b[0] - a[0], b[1] - a[1]].map(Math.round);
      const [byTile, byFrame] = [moved(one.tile, two.tile), moved(one.frame, two.frame)];
      if (!one.lifted || !two.lifted || one.gaps !== 1) throw new Error(`a widget on its way: lifted ${one.lifted}/${two.lifted}, ${one.gaps} gaps`);
      if (Math.abs(byTile[0] - 121) > 3 || Math.abs(byTile[1] - 40) > 3) throw new Error(`the pointer moved 121, 40 and the widget's tile ${byTile}`);
      if (byFrame.join() !== byTile.join() || !two.inside) throw new Error(`the widget's drawing moved ${byFrame}, its tile ${byTile}; inside its tile: ${two.inside}`);
      // Let go before the first tile on Home: it lands there, its frame as it was.
      const first = (await page.locator(".home-grid > .tile[data-id]:not([hidden]), .home-grid > .tile[data-folder]:not([hidden])").first().boundingBox())!;
      await page.mouse.move(first.x + 4, first.y + first.height / 2, { steps: 6 });
      await page.mouse.move(first.x + 5, first.y + first.height / 2);
      await page.waitForTimeout(150);
      await page.mouse.up();
      await page.waitForTimeout(300);
      const after = await tilesOf();
      if (after[0] !== "widget" || after.length !== order.length || (await page.locator(".tile-gap, .tile-lifted").count())) throw new Error(`after a widget was let go before the first tile: ${after.join(" | ")}`);
      await kept("a widget dragged");
      await page.locator(".topbar button", { hasText: "Done" }).click();
      await page.locator(".home-grid:not(.editing)").first().waitFor();
      await rested();
      await kept("Done after the widget's drag");
      const laid = (await okJson("Home", ownerApi("/home"))).layout.filter((e: any) => !(e.type === "icon" && e.hidden));
      if (laid[0]?.type !== "widget" || laid[0].id !== "kept-widget") throw new Error(`the widget dragged first isn't saved first: ${JSON.stringify(laid[0])}`);
      // Without moveBefore: let go before the third tool, it lands after the first two, its frame as it was.
      await moveBefore(false);
      await page.keyboard.press("e");
      await page.locator(".home-grid.editing").waitFor();
      const at2 = (await page.locator(W).boundingBox())!;
      const third = (await page.locator(".home-grid > .tile[data-id]:not([hidden]), .home-grid > .tile[data-folder]:not([hidden])").nth(2).boundingBox())!;
      await drag({ x: at2.x + 20, y: at2.y + 20 }, [{ x: at2.x + 50, y: at2.y + 60, rest: 150 }], { keep: true });
      await page.mouse.move(third.x + 4, third.y + third.height / 2, { steps: 6 });
      await page.mouse.move(third.x + 5, third.y + third.height / 2);
      await page.waitForTimeout(150);
      await page.mouse.up();
      await page.waitForTimeout(300);
      const second = await tilesOf();
      if (second[2] !== "widget" || (await page.locator(".tile-gap, .tile-lifted").count())) throw new Error(`without moveBefore, after a widget was let go before the third tool: ${second.join(" | ")}`);
      await kept("a widget dragged without moveBefore");
      await page.locator(".topbar button", { hasText: "Done" }).click();
      await page.locator(".home-grid:not(.editing)").first().waitFor();
      await rested();
      await kept("Done after its drag without moveBefore");
    } finally {
      await moveBefore(true);
      await page.evaluate(() => (window as any).keptWatch?.disconnect());
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await folders.restore(["kept-widget", "keep-alpha", "keep-beta"], before, orderBefore);
    }
  });

  await step("a folder's tools are put in order in its open panel: dragged with a mouse, outside Edit Home and in it, moved with Earlier and Later in a tool's menu, and by a finger in Edit Home on a phone; the folder's tile shows its first tools as they are now, and the order is saved (smoke 0.4.17 #14)", async () => {
    const { install, saved } = folders;
    const before = await okJson("Home", ownerApi("/home"));
    const orderBefore = (await okJson("the tools", ownerApi("/capabilities"))).map((c: any) => c.id);
    const F = ".home-grid:not(.folder-grid) > .tile[data-folder]:not([hidden])";
    const PANEL = "dialog.folder[open]";
    const IN = (id: string) => `${PANEL} .tile[data-id="${id}"]`;
    for (const [id, name] of [["sort-alpha", "Sort Alpha"], ["sort-beta", "Sort Beta"], ["sort-gamma", "Sort Gamma"]]) await install(id, name);
    const panelOrder = (p: any = page) => p.evaluate(() => [...document.querySelectorAll<HTMLElement>("dialog.folder[open] .folder-grid > .tile[data-id]")].map((el) => el.dataset.id).join(" "));
    // The folder's tile shows its tools small, in the folder's order, and the open panel its tools: by their icons' hues.
    const hues = (sel: string) => page.evaluate((sel: string) => [...document.querySelectorAll<HTMLElement>(sel)].map((m) => m.style.getPropertyValue("--hue")).join(" "), sel);
    const minisFollow = async (what: string) => {
      const [tile, inPanel] = [await hues(`${F} .folder-tile > .app-icon`), await hues(`${PANEL} .folder-grid > .tile[data-id] .tile-icon > .app-icon`)];
      if (tile !== inPanel || new Set(tile.split(" ")).size !== 3) throw new Error(`${what}: the folder's tile shows ${tile}, its tools are ${inPanel}`);
    };
    try {
      const laid = (await okJson("Home", ownerApi("/home"))).layout.map(storedEntry).filter((e: any) => !(e.type === "icon" && e.id.startsWith("sort-")));
      await okJson("a folder of three", ownerApi("/home/layout", "PUT", { entries: [...laid, { type: "folder", key: "sortf", name: "Sorted", ids: ["sort-alpha", "sort-beta", "sort-gamma"] }] }));
      await page.goto(`${web}/#/`);
      await page.reload();
      await page.locator(F).waitFor();
      const on = async (selector: string, fx = 0.5, fy = 0.5) => {
        const b = (await page.locator(`${selector} .tile-icon > .app-icon`).first().boundingBox())!;
        return { x: b.x + b.width * fx, y: b.y + b.height * fy };
      };
      const drag = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
        await page.mouse.move(from.x, from.y);
        await page.mouse.down();
        await page.mouse.move(from.x + 6, from.y + 6, { steps: 3 });
        await page.mouse.move(to.x, to.y, { steps: 6 });
        await page.mouse.move(to.x + 1, to.y);
        await page.waitForTimeout(150);
        await page.mouse.up();
      };
      // Outside Edit Home: Sort Gamma dragged before Sort Alpha, inside the panel.
      await page.locator(F).click();
      await page.locator(PANEL).waitFor();
      await settled(page); // the panel grows out of its tile first
      await drag(await on(IN("sort-gamma")), await on(IN("sort-alpha"), 0.1));
      if ((await panelOrder()) !== "sort-gamma sort-alpha sort-beta") throw new Error(`the panel after a drag: ${await panelOrder()}`);
      if ((await page.locator(PANEL).count()) !== 1) throw new Error("the folder closed on a drag inside it");
      await saved("the folder's order after a drag", ["Sorted: sort-gamma sort-alpha sort-beta"]);
      await minisFollow("after a drag");
      await page.screenshot({ path: shot("folder-sorted-drag") });
      await page.keyboard.press("Escape");
      await page.locator(PANEL).waitFor({ state: "detached" });
      // Earlier and Later in a tool's menu, in the open panel: the last one has Earlier only.
      await page.locator(F).click();
      await page.locator(PANEL).waitFor();
      await settled(page); // the panel grows out of its tile first
      await page.locator(IN("sort-beta")).click({ button: "right" });
      await page.locator(".menu.context").waitFor();
      const can = await page.locator(".menu.context .menu-pair button:not([disabled])").evaluateAll((bs: Element[]) => bs.map((b) => b.getAttribute("aria-label")).join());
      if (can !== "Move earlier") throw new Error(`the last tool in a folder can: ${can}`);
      await page.locator('.menu.context button[aria-label="Move earlier"]').click();
      if ((await panelOrder()) !== "sort-gamma sort-beta sort-alpha") throw new Error(`the panel after Move earlier: ${await panelOrder()}`);
      await saved("the folder's order after Move earlier", ["Sorted: sort-gamma sort-beta sort-alpha"]);
      await page.locator(IN("sort-gamma")).click({ button: "right" });
      await page.locator('.menu.context button[aria-label="Move later"]').click();
      await saved("the folder's order after Move later", ["Sorted: sort-beta sort-gamma sort-alpha"]);
      await minisFollow("after Move later");
      await page.keyboard.press("Escape");
      await page.locator(PANEL).waitFor({ state: "detached" });
      // In Edit Home a drag in the panel is saved with Done.
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.keyboard.press("e");
      await page.locator(".home-grid.editing").waitFor();
      await page.locator(F).click();
      await page.locator(PANEL).waitFor();
      await settled(page); // the panel grows out of its tile first
      await drag(await on(IN("sort-alpha")), await on(IN("sort-beta"), 0.1));
      if ((await panelOrder()) !== "sort-alpha sort-beta sort-gamma") throw new Error(`the panel after a drag in Edit Home: ${await panelOrder()}`);
      await page.keyboard.press("Escape");
      await page.locator(PANEL).waitFor({ state: "detached" });
      await page.locator(".topbar button", { hasText: "Done" }).click();
      await page.locator(".home-grid:not(.editing)").first().waitFor();
      await saved("the folder's order after Done", ["Sorted: sort-alpha sort-beta sort-gamma"]);
      await page.emulateMedia({ reducedMotion: "no-preference" });

      // A finger in Edit Home on a phone: held, Sort Gamma lifts, goes before Sort Alpha, and lands there.
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: "reduce" });
      try {
        await ctx.addCookies(await page.context().cookies());
        const phone = await ctx.newPage();
        const cdp = await ctx.newCDPSession(phone);
        const touch = (type: "touchStart" | "touchMove" | "touchEnd", at?: { x: number; y: number }) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: at ? [{ x: Math.round(at.x), y: Math.round(at.y) }] : [] });
        await phone.goto(`${web}/#/`);
        await phone.locator(F).waitFor();
        await phone.locator(".home-edit").tap();
        await phone.locator(".home-grid.editing").waitFor();
        await phone.locator(F).tap();
        await phone.locator(PANEL).waitFor();
        await settled(phone);
        const centre = async (sel: string, fx = 0.5) => {
          const b = (await phone.locator(`${sel} .tile-icon > .app-icon`).first().boundingBox())!;
          return { x: b.x + b.width * fx, y: b.y + b.height / 2 };
        };
        const [from, to] = [await centre(IN("sort-gamma")), await centre(IN("sort-alpha"), 0.1)];
        await touch("touchStart", from);
        await phone.waitForTimeout(400);
        for (let i = 1; i <= 6; i++) {
          await touch("touchMove", { x: from.x + ((to.x - from.x) * i) / 6, y: from.y + ((to.y - from.y) * i) / 6 });
          await phone.waitForTimeout(40);
        }
        await phone.waitForTimeout(200);
        await touch("touchEnd");
        await phone.waitForTimeout(300);
        if ((await panelOrder(phone)) !== "sort-gamma sort-alpha sort-beta") throw new Error(`the panel after a finger's move: ${await panelOrder(phone)}`);
        await phone.keyboard.press("Escape");
        await phone.locator(PANEL).waitFor({ state: "detached" });
        await phone.locator(".topbar button", { hasText: "Done" }).tap();
        await phone.locator(".home-grid:not(.editing)").first().waitFor();
        await saved("the folder's order after a finger's move and Done", ["Sorted: sort-gamma sort-alpha sort-beta"]);
      } finally {
        await ctx.close();
      }
    } finally {
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await folders.restore(["sort-alpha", "sort-beta", "sort-gamma"], before, orderBefore);
    }
  });

  await step("smoke round 2 of 0.4.17 on a phone: outside Edit Home a swipe that starts on a tool scrolls Home, a long press opens the tool's menu, which stays when the finger lifts, and a finger that moves on after it closes the menu, opens Edit Home and takes the tool to where it lets go (item 8); a folder made by a finger has a box focused as the finger lifts, so the keyboard comes up, then its name's box; a finger on that box gives it the focus anew, and one that swipes instead keeps the name; the box is selectable inside a tile that isn't, and no drag source meanwhile (item 7)", async () => {
    const { install, saved } = folders;
    const before = await okJson("Home", ownerApi("/home"));
    const orderBefore = (await okJson("the tools", ownerApi("/capabilities"))).map((c: any) => c.id);
    const T = (id: string) => `.home-grid:not(.folder-grid) > .tile[data-id="${id}"]`;
    const F = ".home-grid:not(.folder-grid) > .tile[data-folder]:not([hidden])";
    for (const [id, name] of [["finger-alpha", "Finger Alpha"], ["finger-beta", "Finger Beta"], ["finger-gamma", "Finger Gamma"]]) await install(id, name);
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: "reduce" });
    try {
      await ctx.addCookies(await page.context().cookies());
      const phone = await ctx.newPage();
      const cdp = await ctx.newCDPSession(phone);
      const touch = (type: "touchStart" | "touchMove" | "touchEnd", at?: { x: number; y: number }) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: at ? [{ x: Math.round(at.x), y: Math.round(at.y) }] : [] });
      // At a finger's pace, and at rest at the end (a thrown touch is a fling on Linux: see the Edit Home step).
      const glide = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
        for (let i = 1; i <= 6; i++) {
          await touch("touchMove", { x: from.x + ((to.x - from.x) * i) / 6, y: from.y + ((to.y - from.y) * i) / 6 });
          await phone.waitForTimeout(40);
        }
        await phone.waitForTimeout(200);
      };
      /** A point on a tile's icon, by shares of its box, with the tile brought into view first. */
      const at = async (selector: string, fx = 0.5, fy = 0.5) => {
        await settled(phone);
        return phone.evaluate(
          ([selector, fx, fy]: [string, number, number]) => {
            const el = document.querySelector<HTMLElement>(selector)!;
            el.scrollIntoView({ block: "center" });
            const r = el.querySelector(".tile-icon > .app-icon")!.getBoundingClientRect();
            return { x: r.left + r.width * fx, y: r.top + r.height * fy };
          },
          [selector, fx, fy] as [string, number, number],
        );
      };
      const seen = () =>
        phone.evaluate(() => ({
          menu: document.querySelectorAll(".menu.context").length,
          editing: document.querySelectorAll(".home-grid.editing").length,
          lifted: document.querySelectorAll(".tile-lifted").length,
        }));
      const said = (s: unknown) => JSON.stringify(s);
      /** A tap that says which, when it times out (CI's Linux Chromium has eaten taps after a touch before). */
      const tapOn = (what: string, locator: any, options?: any) =>
        locator.tap(options).catch((e: Error) => {
          throw new Error(`the tap on ${what}: ${e.message.split("\n")[0]}`);
        });
      const ours = (ids: string[]) => ids.filter((id) => id.startsWith("finger-")).join(" ");
      await phone.goto(`${web}/#/`);
      await phone.locator(T("finger-gamma")).waitFor();

      // Item 8. Outside Edit Home a swipe that starts on a tool scrolls Home, as ever (Home's grid now asks before it
      // scrolls there too): no menu, no Edit Home, nothing lifted. A short window, so Home has room to scroll.
      await phone.setViewportSize({ width: 390, height: 300 });
      await phone.evaluate(() => scrollTo(0, 0));
      const swipe = await phone.evaluate(() => {
        const icon = [...document.querySelectorAll(".home-grid:not(.folder-grid) > .tile[data-id] .tile-icon > .app-icon")].map((el) => el.getBoundingClientRect()).find((r) => r.top > 0 && r.bottom < 280)!;
        return { x: icon.left + icon.width / 2, y: icon.top + icon.height / 2 };
      });
      await touch("touchStart", swipe);
      for (let i = 1; i <= 6; i++) {
        await touch("touchMove", { x: swipe.x, y: swipe.y - i * 25 });
        await phone.waitForTimeout(40);
      }
      // At rest before it lifts: a thrown touch is a fling on Linux, and the browser's next tap within a second gets no click.
      await phone.waitForTimeout(200);
      const swiping = await seen();
      await touch("touchEnd");
      await phone.waitForFunction(() => scrollY > 20, undefined, { timeout: 3000 }).catch(() => {
        throw new Error("outside Edit Home a swipe that starts on a tool doesn't scroll Home");
      });
      await phone.waitForTimeout(700);
      const swiped = await seen();
      if (swiping.lifted || swiping.editing || swiped.menu || swiped.editing || swiped.lifted) throw new Error(`a swipe on a tool outside Edit Home: ${said(swiping)} ${said(swiped)}`);
      await phone.setViewportSize({ width: 390, height: 844 });
      await phone.evaluate(() => scrollTo(0, 0));

      // A long press that doesn't move opens the tool's menu, and it stays once the finger lifts; Edit Home stays shut.
      const alpha = await at(T("finger-alpha"));
      await touch("touchStart", alpha);
      await phone.waitForTimeout(800);
      if ((await seen()).menu !== 1) throw new Error(`a long press on a tool outside Edit Home: ${said(await seen())}`);
      await touch("touchEnd");
      // The click a browser may make of that lift (Chromium on Linux does) lands on what the sheet put under the finger:
      // it does nothing, on a line or the scrim. Made here as such a click is, with no press of its own.
      await phone.evaluate(() => {
        for (const sel of [".menu.context button[role=menuitem]", ".menu-scrim"]) document.querySelector(sel)?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
      });
      await phone.waitForTimeout(300);
      const stayed = await seen();
      if (stayed.menu !== 1 || stayed.editing || stayed.lifted || !/^(#\/?)?$/.test(new URL(phone.url()).hash)) throw new Error(`a long press that didn't move, lifted: ${said(stayed)} at ${new URL(phone.url()).hash}`);
      await tapOn("the menu's scrim", phone.locator(".menu-scrim"), { position: { x: 20, y: 20 } });
      await phone.locator(".menu.context").waitFor({ state: "detached" });

      // …and one that moves on after the menu came up: the menu goes, Edit Home opens and the tool follows the finger.
      const alphaAgain = await at(T("finger-alpha"));
      await touch("touchStart", alphaAgain);
      await phone.waitForTimeout(800);
      if ((await seen()).menu !== 1) throw new Error(`a second long press on a tool: ${said(await seen())}`);
      const nudged = { x: alphaAgain.x + 24, y: alphaAgain.y };
      await glide(alphaAgain, nudged);
      const moving = await seen();
      if (moving.menu || moving.editing !== 1 || moving.lifted !== 1) throw new Error(`a long press that moved on outside Edit Home: ${said(moving)}`);
      // Edit Home's bar is in the header's place now: where the tools are is read again, with the finger still down.
      const pastGamma = await phone.evaluate(() => {
        const r = document.querySelector('.home-grid:not(.folder-grid) > .tile[data-id="finger-gamma"] .tile-icon > .app-icon')!.getBoundingClientRect();
        return { x: r.left + r.width * 0.85, y: r.top + r.height / 2 };
      });
      await glide(nudged, pastGamma);
      await touch("touchEnd");
      await phone.waitForTimeout(300);
      const order = () => phone.evaluate(() => [...document.querySelectorAll<HTMLElement>(".home-grid:not(.folder-grid) > .tile[data-id]")].map((el) => el.dataset.id!));
      if (ours(await order()) !== "finger-beta finger-gamma finger-alpha" || (await seen()).editing !== 1 || (await seen()).lifted) throw new Error(`a tool taken from its menu, let go past another: ${ours(await order())} ${said(await seen())}`);
      // The long press it began with ended in a drag, not a click: the next tap on that tool is the owner's. Its × hides it
      // at the first tap; shown again for what follows.
      // (After the moment in which a tap is the drop's own and opens nothing: cameDown in enableTouchMove.)
      await phone.waitForTimeout(500);
      await tapOn("the moved tool's ×", phone.locator(`${T("finger-alpha")} .edit-x`));
      if (!(await phone.locator(T("finger-alpha")).evaluate((el: HTMLElement) => el.hidden))) throw new Error("the first tap on the ×, after a tool was taken from its menu, didn't hide it");
      await tapOn("Done", phone.locator(".topbar button", { hasText: "Done" }));
      await phone.locator(".home-grid:not(.editing)").first().waitFor();
      const layout = async () => ours((await okJson("Home", ownerApi("/home"))).layout.filter((e: any) => e.type === "icon").map((e: any) => e.id));
      for (let i = 0; i < 50 && (await layout()) !== "finger-beta finger-gamma finger-alpha"; i++) await phone.waitForTimeout(100);
      if ((await layout()) !== "finger-beta finger-gamma finger-alpha") throw new Error(`the order saved with Done: ${await layout()}`);
      await okJson("Finger Alpha on Home again", ownerApi("/home/icons/finger-alpha", "PUT", { shown: true }));
      await phone.reload();
      await phone.locator(T("finger-alpha")).waitFor();

      // Item 7: in Edit Home a tool held over another's middle and let go makes a folder. As the finger lifts, a box has the
      // focus (a phone's keyboard comes up only for a box focused in the owner's own touch), then the folder's name's.
      await tapOn("Edit Home's pencil", phone.locator(".home-edit"));
      await phone.locator(".home-grid.editing").waitFor();
      await phone.evaluate(() => addEventListener("touchend", () => ((window as any).focusedAtLift = document.activeElement?.tagName ?? "")));
      await at(T("finger-alpha"));
      const beta = await at(T("finger-beta"));
      await touch("touchStart", beta);
      await phone.waitForTimeout(400);
      await glide(beta, await at(T("finger-alpha")));
      await phone.waitForTimeout(450);
      await touch("touchEnd");
      const focusedAtLift = await phone.evaluate(() => (window as any).focusedAtLift);
      if (focusedAtLift !== "INPUT") throw new Error(`as the finger that made a folder lifted, the focus was on ${focusedAtLift || "nothing"}, not a box`);
      const box = phone.locator(`${F} input.rename`);
      await box.waitFor();
      const ready = await box.evaluate((i: HTMLInputElement) => ({
        focused: document.activeElement === i,
        value: i.value,
        selectable: getComputedStyle(i).webkitUserSelect,
        tileDrags: i.closest<HTMLElement>(".tile")!.draggable,
        standIns: document.querySelectorAll(".keyboard-stand-in").length,
      }));
      if (!ready.focused || ready.value !== "Folder" || ready.selectable !== "text" || ready.tileDrags || ready.standIns) throw new Error(`a new folder's name, made by a finger: ${said(ready)}`);
      // A finger that goes down on the box, as its first, and swipes on: the box let its focus go, and no tap gives it
      // back. The name is kept as it is, as with a tap elsewhere, and the folder is a drag source again.
      const onBox = await box.evaluate((i: HTMLInputElement) => {
        const r = i.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      await touch("touchStart", onBox);
      await glide(onBox, { x: onBox.x, y: onBox.y + 60 });
      await touch("touchEnd");
      await box.waitFor({ state: "detached", timeout: 3000 }).catch(() => {
        throw new Error("a swipe that started on a new folder's name left its box there without the focus");
      });
      if (!(await phone.locator(F).evaluate((el: HTMLElement) => el.draggable)) || (await phone.locator(`${F} .tile-label`).textContent()) !== "Folder") throw new Error("after a swipe that started on a new folder's name");
      // Its menu's Rename puts the name in a box with the focus again (outside Edit Home, where the menu has it).
      await tapOn("Done", phone.locator(".topbar button", { hasText: "Done" }));
      await phone.locator(".home-grid:not(.editing)").first().waitFor();
      const folderAt = await at(F);
      await touch("touchStart", folderAt);
      await phone.waitForTimeout(800);
      await touch("touchEnd");
      await tapOn("Rename in the folder's menu", phone.locator(".menu.context button", { hasText: "Rename" }));
      await box.waitFor();
      if (!(await box.evaluate((i: HTMLInputElement) => document.activeElement === i))) throw new Error("Rename in a folder's menu: its box hasn't the focus");
      // A finger on the box that has the focus already: it gets the focus anew (an iPhone brings its keyboard up then), and
      // the name is still there to type.
      await box.evaluate((i: HTMLInputElement) => i.addEventListener("focus", () => ((window as any).refocused = ((window as any).refocused ?? 0) + 1)));
      await tapOn("the name's box", box);
      const again = await box.evaluate((i: HTMLInputElement) => ({ focused: document.activeElement === i, refocused: (window as any).refocused ?? 0 }));
      if (!again.focused || again.refocused < 1) throw new Error(`a finger on the name's box: ${said(again)}`);
      await box.evaluate((i: HTMLInputElement) => i.select());
      await phone.keyboard.type("Pair");
      await phone.keyboard.press("Enter");
      await saved("a folder made by a finger, named", ["Pair: finger-alpha finger-beta"]);
      if (!(await phone.locator(F).evaluate((el: HTMLElement) => el.draggable))) throw new Error("a folder named is no drag source again");
    } finally {
      await ctx.close();
      await folders.restore(["finger-alpha", "finger-beta", "finger-gamma"], before, orderBefore);
    }
  });

  await step("smoke round 3 of 0.4.17 on a phone (item 5): a text box's text is 16 px at least where a finger may type in it, or an iPhone zooms in as it takes the focus: a folder's name on Home, + New's box and search, Settings; in WebKit too, on the Mac; with a mouse a box keeps its own size", async () => {
    const { install } = folders;
    const before = await okJson("Home", ownerApi("/home"));
    const orderBefore = (await okJson("the tools", ownerApi("/capabilities"))).map((c: any) => c.id);
    for (const [id, name] of [["zoom-alpha", "Zoom Alpha"], ["zoom-beta", "Zoom Beta"]]) await install(id, name);
    const ZOOM = '.home-grid:not(.folder-grid) > .tile[data-folder="zoomf"]';
    // Every text box the page shows, and its text's size in px.
    const boxes = (p: any): Promise<{ box: string; px: number }[]> =>
      p.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>("input, textarea, select")]
          .filter((el) => !el.matches("[type=checkbox], [type=radio], [type=range], [type=file], [type=color], [type=hidden]") && el.getClientRects().length)
          .map((el) => ({ box: `${el.tagName.toLowerCase()}${[...el.classList].map((c) => `.${c}`).join("")}${el.getAttribute("aria-label") ? ` "${el.getAttribute("aria-label")}"` : ""}`, px: parseFloat(getComputedStyle(el).fontSize) })),
      );
    const check = async (p: any, browserName: string) => {
      const seen: string[] = [];
      const small: string[] = [];
      const note = (where: string, found: { box: string; px: number }[]) => {
        for (const { box, px } of found) (px < 16 ? small : seen).push(`${where}: ${box} ${px}px`);
      };
      // Each page with the box it is known by, waited for: the rest it shows are read with it.
      for (const [route, box] of [["#/new", "textarea.composer-input"], ["#/new/apps", "input[type=search]"], ["#/settings/general", "select"]]) {
        await p.goto(`${web}/${route}`);
        await p.locator(box).first().waitFor();
        await p.waitForTimeout(300);
        note(route, await boxes(p));
      }
      // The folder's name, from its menu's Rename: the box of smoke round 3.
      await p.goto(`${web}/#/`);
      await p.locator(ZOOM).click({ button: "right" });
      await p.locator(".menu.context button", { hasText: "Rename" }).click();
      const name = p.locator(`${ZOOM} input.rename`);
      await name.waitFor();
      const named = await name.evaluate((i: HTMLInputElement) => ({ focused: document.activeElement === i, px: parseFloat(getComputedStyle(i).fontSize) }));
      if (!named.focused) throw new Error(`${browserName}: Rename in a folder's menu left its box without the focus`);
      note("a folder's name", [{ box: "input.rename", px: named.px }]);
      await p.keyboard.press("Escape");
      if (small.length) throw new Error(`${browserName}: on a phone, text boxes under 16 px (an iPhone zooms into them): ${small.join("; ")}`);
      // Enough boxes were seen for the check to mean something: + New's box and search, Settings', the folder's name.
      if (seen.length < 4) throw new Error(`${browserName}: too few text boxes seen: ${seen.join("; ")}`);
    };
    try {
      const layout = (await okJson("Home", ownerApi("/home"))).layout.filter((e: any) => !(e.type === "icon" && (e.id === "zoom-alpha" || e.id === "zoom-beta")));
      await okJson("a folder of two", ownerApi("/home/layout", "PUT", { entries: [...layout.map(storedEntry), { type: "folder", key: "zoomf", name: "Zoom", ids: ["zoom-alpha", "zoom-beta"] }] }));
      const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
      const ctx = await browser.newContext(phone);
      try {
        await ctx.addCookies(await page.context().cookies());
        await check(await ctx.newPage(), "Chromium");
      } finally {
        await ctx.close();
      }
      if (!existsSync(pw.webkit.executablePath())) console.log("- WebKit isn't installed here: its text boxes' sizes on a phone are skipped");
      else {
        const other = await pw.webkit.launch();
        try {
          const wctx = await other.newContext(phone);
          await wctx.addCookies(await page.context().cookies());
          await check(await wctx.newPage(), "WebKit");
          console.log("  WebKit: every text box seen on a phone is 16 px at least");
        } finally {
          await other.close();
        }
      }
      // With a mouse a box keeps the type scale's size: + New's box is 15 px.
      await page.goto(`${web}/#/new`);
      const desk = await page.locator("textarea.composer-input").evaluate((t: HTMLElement) => parseFloat(getComputedStyle(t).fontSize));
      if (desk !== 15) throw new Error(`with a mouse, + New's box is ${desk}px, not 15`);
    } finally {
      await folders.restore(["zoom-alpha", "zoom-beta"], before, orderBefore);
    }
  });

  await step("smoke round 3 of 0.4.17 on a phone: a long press on a tool opens its menu with its first line focused and no ring, and Shift+F10 keeps the ring (item 3); a long press on Home's empty space opens the menu a right-click gives there, with Edit Home, no ring and no text selected meanwhile, and Home's empty space selects no text; in WebKit too where it's installed (item 4)", async () => {
    const TOOL = ".home-grid:not(.folder-grid) > .tile[data-id]";
    const said = (s: unknown) => JSON.stringify(s);
    // The menu that is open, its lines, and whether its focused line shows a ring.
    const menu = (p: any) =>
      p.evaluate(() => {
        const a = document.activeElement as HTMLElement;
        return {
          open: document.querySelectorAll(".menu.context").length,
          lines: [...document.querySelectorAll(".menu.context [role^=menuitem]")].map((b) => b.textContent!.trim()),
          focused: !!a?.closest(".menu.context"),
          ring: !!a?.matches(":focus-visible"),
        };
      });
    // A point on Home's empty space: Home itself, its inner box or the grid between tiles, and not Edit Home's pencil.
    const emptySpace = (p: any) =>
      p.evaluate(() => {
        const main = document.querySelector("main.home")!;
        const grid = main.querySelector(".home-grid")!;
        const r = main.getBoundingClientRect();
        for (let y = Math.max(r.top, 0) + 4; y < Math.min(r.bottom, innerHeight) - 4; y += 8)
          for (let x = 12; x < innerWidth / 2; x += 8) {
            const el = document.elementFromPoint(x, y);
            if (el === main || el === grid || el?.classList.contains("home-inner")) return { x, y };
          }
        throw new Error("no empty space on Home");
      });
    // The keyboard's focus on a tool, ringed, as after a key: Chromium then rings the focus a script moves next, as
    // Safari on an iPhone does after a tap or a hold too.
    const ringedTool = async (p: any) => {
      await p.locator(TOOL).first().evaluate((el: HTMLElement) => el.focus());
      await p.keyboard.press("Shift");
    };
    // A text on the page asks to be selected: whether that was refused.
    const selectRefused = (p: any) =>
      p.evaluate(() => {
        const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.textContent!.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT) });
        const e = new Event("selectstart", { bubbles: true, cancelable: true });
        walk.nextNode()!.dispatchEvent(e);
        return e.defaultPrevented;
      });
    const closeMenu = async (p: any) => {
      await p.keyboard.press("Escape");
      await p.locator(".menu.context").waitFor({ state: "detached" });
    };
    const check = async (p: any, browserName: string, cdp?: any) => {
      await p.goto(`${web}/#/`);
      await p.reload();
      await p.locator(TOOL).first().waitFor();
      await settled(p);
      // Home's empty space and grid select no text (Safari reads only -webkit-user-select).
      const selectable = await p.evaluate(() => ["main.home", ".home-inner", "main.home > .home-inner > .home-grid"].filter((s) => (getComputedStyle(document.querySelector(s)!) as any).webkitUserSelect !== "none"));
      if (selectable.length) throw new Error(`${browserName}: Home's empty space selects text: ${selectable.join(", ")}`);
      // A finger held down: by CDP's touches in Chromium; in WebKit, which has no such way, by the pointer's events a
      // finger sends.
      const hold = async (at: { x: number; y: number }) => {
        if (cdp) return cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: Math.round(at.x), y: Math.round(at.y) }] });
        await p.evaluate(({ x, y }: { x: number; y: number }) => document.elementFromPoint(x, y)!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, pointerType: "touch", isPrimary: true, clientX: x, clientY: y })), at);
      };
      // Taken away, never lifted: a lift could land on the menu drawn under the finger.
      const away = async () => {
        if (cdp) return cdp.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
        await p.evaluate(() => document.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true, pointerType: "touch", isPrimary: true })));
      };

      // Item 3: a long press on a tool opens its menu, its first line focused without a ring.
      await ringedTool(p);
      const tool = await p.locator(TOOL).first().evaluate((el: Element) => {
        el.scrollIntoView({ block: "center" });
        const r = el.querySelector(".tile-icon")!.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      await hold(tool);
      await p.waitForTimeout(800);
      const held = await menu(p);
      await away();
      if (held.open !== 1 || !held.focused || held.ring) throw new Error(`${browserName}: a long press on a tool: ${said(held)} (its menu, the first line focused without a ring)`);
      await closeMenu(p);
      // Shift+F10 on it: the first line has the ring.
      await p.locator(TOOL).first().evaluate((el: HTMLElement) => el.focus());
      await p.keyboard.press("Shift+F10");
      const keyed = await menu(p);
      if (keyed.open !== 1 || !keyed.focused || !keyed.ring) throw new Error(`${browserName}: Shift+F10 on a tool: ${said(keyed)} (its menu, the first line focused with a ring)`);
      await closeMenu(p);

      // Item 4: a long press on Home's empty space: no selection while the finger rests, then Home's own menu (Add
      // widget, New… and Edit Home, #677), as a right-click there gives, its first line focused without a ring.
      await p.evaluate(() => scrollTo(0, 0));
      await ringedTool(p);
      const empty = await emptySpace(p);
      await hold(empty);
      await p.waitForTimeout(300);
      const refusedEarly = await selectRefused(p);
      await p.waitForTimeout(500);
      const refusedLate = await selectRefused(p);
      const bg = await menu(p);
      await away();
      if (!refusedEarly || !refusedLate) throw new Error(`${browserName}: a finger held on Home's empty space lets text be selected: ${said([refusedEarly, refusedLate])} (before the menu, after it)`);
      if (bg.open !== 1 || said(bg.lines) !== said(["Add widget", "New…", "Edit Home"]) || !bg.focused || bg.ring) throw new Error(`${browserName}: a long press on Home's empty space: ${said(bg)} (Add widget, New… and Edit Home, focused without a ring)`);
      // Three equal lines, each with its glyph beside its word, no line between them (#677).
      const lined = await p.locator(".menu.context").evaluate((m: Element) => ({ glyphs: m.querySelectorAll("[role=menuitem] .menu-glyph").length, lines: m.querySelectorAll("hr").length }));
      if (lined.glyphs !== 3 || lined.lines !== 0) throw new Error(`${browserName}: Home's own menu: ${said(lined)} (three glyphs, no line between)`);
      await closeMenu(p);
      await p.mouse.click(empty.x, empty.y, { button: "right" });
      const right = await menu(p);
      if (said(right.lines) !== said(bg.lines)) throw new Error(`${browserName}: a right-click on Home's empty space: ${said(right.lines)}, a long press: ${said(bg.lines)}`);
      await closeMenu(p);
      // A selection that starts once the finger has lifted is the page's own again.
      if (await selectRefused(p)) throw new Error(`${browserName}: after a long press on Home's empty space, text is still refused its selection`);
      // Its Edit Home opens Edit Home; in Edit Home a held finger there opens no menu.
      await hold(empty);
      await p.waitForTimeout(800);
      await away();
      await p.locator(".menu.context [role=menuitem]", { hasText: "Edit Home" }).click();
      await p.locator(".home-grid.editing").waitFor();
      await hold(await emptySpace(p));
      await p.waitForTimeout(800);
      const editing = await menu(p);
      await away();
      if (editing.open) throw new Error(`${browserName}: a long press on Home's empty space in Edit Home opened a menu: ${said(editing)}`);
      await p.locator(".topbar button", { hasText: "Done" }).click();
      await p.locator(".home-grid:not(.editing)").first().waitFor();
      // Its Add widget opens the sheet that adds one; its New… goes to New (#677). A right-click on Home's empty space,
      // found again each time (Home may be drawn anew), each wait saying what it waited for.
      const fromHomesMenu = async (line: string, then: () => Promise<unknown>, what: string) => {
        await p.evaluate(() => scrollTo(0, 0));
        const at = await emptySpace(p);
        await p.mouse.click(at.x, at.y, { button: "right" });
        await p.locator(".menu.context [role=menuitem]", { hasText: line }).click({ timeout: 10_000 }).catch((e: Error) => {
          throw new Error(`${browserName}: Home's own menu has no ${line} to click at ${said(at)}: ${e.message.split("\n")[0]}`);
        });
        await then().catch((e: Error) => {
          throw new Error(`${browserName}: Home's ${line}: ${what}: ${e.message.split("\n")[0]}`);
        });
      };
      await fromHomesMenu("Add widget", () => p.locator("dialog[open]", { hasText: "Add a widget" }).waitFor({ timeout: 10_000 }), "no Add a widget sheet");
      await p.keyboard.press("Escape");
      await p.locator("dialog[open]").waitFor({ state: "detached" });
      await fromHomesMenu("New…", () => p.waitForURL(/#\/new$/, { timeout: 10_000 }), "not on New");
      await p.goBack();
      await p.locator(".home-grid > .tile").first().waitFor();
    };
    const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: "reduce" as const };
    const ctx = await browser.newContext(phone);
    try {
      await ctx.addCookies(await page.context().cookies());
      const p = await ctx.newPage();
      await check(p, "Chromium", await ctx.newCDPSession(p));
    } finally {
      await ctx.close();
    }
    if (!existsSync(pw.webkit.executablePath())) console.log("- WebKit isn't installed here: its long presses on a tool and on Home's empty space are skipped");
    else {
      const other = await pw.webkit.launch();
      try {
        const wctx = await other.newContext(phone);
        await wctx.addCookies(await page.context().cookies());
        await check(await wctx.newPage(), "WebKit");
        console.log("  WebKit: no ring on a long press's menu, a ring for Shift+F10's, Edit Home from a long press on Home's empty space");
      } finally {
        await other.close();
      }
    }
  });

  await step("a tool taken off Home with Edit Home's × comes back: \"Show on Home\" is a switch in its menu on its own page and on Info, where it has no tile; search marks it \"Hidden\"", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hewn-e2e-back-"));
    cpSync(join(FIX, "ui-counter"), dir, { recursive: true });
    editJson(join(dir, "app.json"), (m) => Object.assign(m, { id: "back-counter", name: "Back Counter" }));
    const installed = await sv.admin("install", { name: "Back Counter", purpose: "Show on Home", dir, wait: true });
    rmSync(dir, { recursive: true, force: true });
    if (installed.status !== "promoted") throw new Error(installed.log?.join("\n"));
    const hiddenNow = async () => (await okJson("Home", ownerApi("/home"))).layout.find((e: any) => e.type === "icon" && e.id === "back-counter")?.hidden === true;
    // Saved: Home's stored layout says so (a toast from before may still be showing).
    const until = async (hidden: boolean) => {
      for (let i = 0; i < 50 && (await hiddenNow()) !== hidden; i++) await page.waitForTimeout(100);
      if ((await hiddenNow()) !== hidden) throw new Error(hidden ? "still on Home" : "still off Home");
    };
    const TILE = '.home-grid > .tile[data-id="back-counter"]';
    // The switch in an open menu, once Home's answer has filled it in: its role, whether it's on, and whether the check
    // shows.
    const switchIn = () => page.locator('.menu.context [role="menuitemcheckbox"][aria-checked]', { hasText: "Show on Home" }).evaluate((b: Element) => ({ checked: b.getAttribute("aria-checked"), on: b.querySelector<HTMLInputElement>("input.switch[inert]")?.checked, inert: !!b.querySelector("input.switch[inert]") }));
    const more = () => page.locator(".glass-bar").getByRole("button", { name: "More" }).first();
    // What Home's API is asked for: the switch and search read Home's folders and hidden tools alone, never Home's whole
    // layout (it carries every widget's last view).
    const asked: string[] = [];
    const ask = (r: any) => {
      const path = new URL(r.url()).pathname;
      if (path.startsWith("/api/home")) asked.push(`${r.method()} ${path}`);
    };
    page.on("request", ask);
    try {
      // Off Home with Edit Home's ×, as the owner does it.
      await page.goto(`${web}/#/`);
      await page.reload();
      await page.locator(TILE).waitFor();
      await page.locator(".home-edit").click();
      // The tiles wiggle in Edit Home, so the × is never still: clicked where it is.
      await page.getByRole("button", { name: "Hide Back Counter from Home" }).click({ force: true });
      await page.getByRole("button", { name: "Done" }).click();
      await page.waitForFunction((sel: string) => document.querySelector(sel)?.hasAttribute("hidden"), TILE);
      if (!(await hiddenNow())) throw new Error("the × didn't take the tool off Home");
      // Search finds it, marked.
      asked.length = 0;
      await page.getByRole("button", { name: "Search and commands" }).click();
      await page.getByPlaceholder("Search apps, pages and actions").fill("Back Counter");
      const found = page.locator(".palette-item").filter({ has: page.locator(".grow", { hasText: /^Back Counter$/ }) });
      await found.waitFor();
      if ((await found.locator(".pill").textContent()) !== "Hidden") throw new Error(`search's line for a tool off Home: ${await found.textContent()}`);
      if (!asked.includes("GET /api/home/folders") || asked.includes("GET /api/home")) throw new Error(`search asked Home's API for ${asked}`);
      await page.keyboard.press("Escape");
      // Its own page: the switch is off, and puts it back.
      // Each page drawn before its ••• is pressed: the last page's ••• may still be there a moment, and its menu, asked
      // for as that page goes, isn't opened on the next one.
      await page.goto(`${web}/#/app/back-counter`);
      await page.locator(".app-frame").waitFor();
      // ••• opens its menu at once, Show on Home's line in it from the start, doing nothing, until Home's answer fills it
      // in, in place: the focus on it stays, a submenu a pointer opened stays, and a phone's sheet back from Manage draws
      // it as it stands.
      const heldFolders: (() => void)[] = [];
      const holdFolders = (pg: any) => pg.route("**/api/home/folders", (r: any) => heldFolders.push(() => void r.fallback().catch(() => {})));
      const answerFolders = async (pg: any = page) => {
        for (let i = 0; i < 100 && !heldFolders.length; i++) await pg.waitForTimeout(20);
        const answered = pg.waitForResponse((res: any) => new URL(res.url()).pathname === "/api/home/folders");
        heldFolders.shift()?.();
        await answered;
      };
      const lineIn = (pg: any) => pg.locator(".menu.context .menu-item", { hasText: "Show on Home" });
      const lineIs = (pg: any = page) => lineIn(pg).evaluate((b: Element) => `${b.getAttribute("role")} ${b.getAttribute("aria-disabled") ?? "-"} ${b.getAttribute("aria-checked") ?? "-"} ${!!b.querySelector("input.switch")}`);
      const PENDING = "menuitem true - false";
      const FILLED = "menuitemcheckbox - false true";
      const filled = (pg: any = page) => pg.waitForFunction(() => [...document.querySelectorAll(".menu.context .menu-item")].some((b) => b.querySelector("span")?.textContent === "Show on Home" && b.hasAttribute("aria-checked")));
      const switched: string[] = [];
      const icons = (r: any) => new URL(r.url()).pathname.startsWith("/api/home/icons/") && switched.push(r.method());
      page.on("request", icons);
      await holdFolders(page);
      const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      try {
        await more().click();
        await page.locator(".menu.context").getByRole("menuitem", { name: "Open" }).waitFor();
        if ((await lineIs()) !== PENDING) throw new Error(`Show on Home before Home answered: ${await lineIs()}`);
        // Pressed before Home answered: nothing is sent, and the menu stays.
        await lineIn(page).click({ force: true });
        await page.waitForTimeout(200);
        if (switched.length || !(await page.locator(".menu.context").count())) throw new Error(`Show on Home pressed before Home answered: sent ${switched}, menu ${await page.locator(".menu.context").count()}`);
        // The keyboard on the line itself (Delete… is last, Manage before it): it stays there as the line fills in.
        await page.keyboard.press("End");
        await page.keyboard.press("ArrowUp");
        await page.keyboard.press("ArrowUp");
        const on = await page.evaluateHandle(() => document.activeElement);
        const label = () => on.evaluate((el: Element | null) => el?.querySelector("span")?.textContent ?? el?.textContent);
        if ((await label()) !== "Show on Home") throw new Error(`↑ from Manage is on ${await label()}`);
        await answerFolders();
        await filled();
        if ((await lineIs()) !== FILLED) throw new Error(`Show on Home once Home answered: ${await lineIs()}`);
        if (!(await on.evaluate((el: Element | null) => !!el && el === document.activeElement && el.isConnected))) throw new Error("the line the owner was on lost the focus as it filled in");
        await page.keyboard.press("Escape");
        // A pointer that opened Manage: it stays open as the line fills in.
        await more().click();
        const manage = page.locator(".menu.context").getByRole("menuitem", { name: "Manage" });
        await manage.hover();
        await page.locator('.menu.context [aria-haspopup="menu"][aria-expanded="true"]').waitFor();
        await answerFolders();
        await filled();
        if ((await manage.getAttribute("aria-expanded")) !== "true" || (await page.locator(".menu.context").count()) !== 2) throw new Error("Home's answer put away the submenu the pointer opened");
        for (let i = 0; i < 3 && (await page.locator(".menu.context").count()); i++) await page.keyboard.press("Escape");
        // A tool in a folder has no switch here: the line says so, and goes on doing nothing.
        await page.unroute("**/api/home/folders");
        await page.route("**/api/home/folders", (r: any) => r.fulfill({ json: { folders: [{ key: "f", name: "Folder", ids: ["back-counter"] }], hidden: [] } }));
        await more().click();
        await lineIn(page).locator(".menu-aside", { hasText: "In a folder" }).waitFor();
        if ((await lineIs()) !== PENDING) throw new Error(`Show on Home for a tool in a folder: ${await lineIs()}`);
        await lineIn(page).click({ force: true });
        await page.waitForTimeout(200);
        if (switched.length) throw new Error(`Show on Home for a tool in a folder sent ${switched}`);
        await page.keyboard.press("Escape");
        await page.unroute("**/api/home/folders");
        await holdFolders(page);
        // A phone's sheet: Manage, then back, with Home's answer still to come, then come while Manage shows, then once more.
        await phone.addCookies(await page.context().cookies());
        const p = await phone.newPage();
        p.on("request", icons);
        await holdFolders(p);
        await p.goto(`${web}/#/app/back-counter`);
        await p.locator(".app-frame").waitFor();
        await p.locator(".glass-bar").getByRole("button", { name: "More" }).first().click();
        const sheetManage = p.locator(".menu.context").getByRole("menuitem", { name: "Manage" });
        const back = p.locator(".menu.context .menu-back");
        await sheetManage.click();
        await back.click();
        if ((await lineIs(p)) !== PENDING) throw new Error(`on a phone, back from Manage before Home answered: ${await lineIs(p)}`);
        await sheetManage.click();
        await answerFolders(p);
        await back.click();
        if ((await lineIs(p)) !== FILLED) throw new Error(`on a phone, back from Manage once Home answered meanwhile: ${await lineIs(p)}`);
        await sheetManage.click();
        await back.click();
        if ((await lineIs(p)) !== FILLED) throw new Error(`on a phone, back from Manage again: ${await lineIs(p)}`);
        if (switched.length) throw new Error(`Show on Home was sent ${switched}`);
        // Pressed there, it does what it shows: the tool, off Home, goes back on (and off again for what follows).
        await lineIn(p).click();
        await p.getByText("Back Counter is on Home again").waitFor();
        await until(false);
        if ((await ownerApi("/home/icons/back-counter", "PUT", { shown: false })).status !== 200) throw new Error("taking Back Counter off Home again failed");
        await until(true);
      } finally {
        page.off("request", icons);
        for (const go of heldFolders.splice(0)) go();
        await page.unroute("**/api/home/folders");
        await phone.close();
      }
      asked.length = 0;
      await more().click();
      const offThere = await switchIn();
      if (asked.join() !== "GET /api/home/folders") throw new Error(`opening the tool's menu asked Home's API for ${asked}`);
      if (offThere.checked !== "false" || !offThere.inert || offThere.on) throw new Error(`on the tool's page, Show on Home: ${JSON.stringify(offThere)}`);
      await page.locator('.menu.context [role="menuitemcheckbox"]', { hasText: "Show on Home" }).click();
      await page.getByText("Back Counter is on Home again").waitFor();
      await until(false);
      // Info: its switch on now; off from there, and back on.
      await page.goto(`${web}/#/c/back-counter`);
      await page.locator("main.info-page").waitFor();
      await more().click();
      const onInfo = await switchIn();
      if (onInfo.checked !== "true" || !onInfo.on) throw new Error(`on Info, Show on Home: ${JSON.stringify(onInfo)}`);
      await page.locator('.menu.context [role="menuitemcheckbox"]', { hasText: "Show on Home" }).click();
      await page.getByText("Back Counter is off Home.").waitFor();
      await until(true);
      await more().click();
      if ((await switchIn()).checked !== "false") throw new Error("Info's switch didn't follow");
      await page.locator('.menu.context [role="menuitemcheckbox"]', { hasText: "Show on Home" }).click();
      await until(false);
      // On Home its tile is back, and its own menu has the switch on.
      await page.goto(`${web}/#/`);
      await page.locator(`${TILE}:not([hidden])`).waitFor();
      await page.locator(TILE).click({ button: "right" });
      const onHome = await switchIn();
      if (onHome.checked !== "true" || !onHome.on) throw new Error(`on Home, the tile's Show on Home: ${JSON.stringify(onHome)}`);
      // Off from the tile's menu, and Home can't save it: the tile is back, and Home's next save keeps it there.
      const LAYOUT = "**/api/home/layout";
      await page.route(LAYOUT, (r: any) => (r.request().method() === "PUT" ? r.fulfill({ status: 500, json: { error: "Home couldn't be saved" } }) : r.fallback()));
      const isPut = (res: any) => new URL(res.url()).pathname === "/api/home/layout" && res.request().method() === "PUT";
      try {
        await Promise.all([page.waitForResponse(isPut), page.locator('.menu.context [role="menuitemcheckbox"]', { hasText: "Show on Home" }).click()]);
      } finally {
        await page.unroute(LAYOUT);
      }
      await page.locator(`${TILE}:not([hidden])`).waitFor();
      await page.locator(TILE).click({ button: "right" });
      await Promise.all([page.waitForResponse(isPut), page.locator(".menu.context .menu-pair button:not([disabled])").first().click()]);
      if (await hiddenNow()) throw new Error("the save after a failed one took the tool off Home");
      // Off from the tile's own menu: the tile goes, and Home saves it at once (no Edit Home, no Done).
      await page.locator(TILE).click({ button: "right" });
      await page.locator('.menu.context [role="menuitemcheckbox"]', { hasText: "Show on Home" }).click();
      await page.locator(TILE).waitFor({ state: "hidden" });
      await until(true);
    } finally {
      page.off("request", ask);
      const gone = await ownerApi("/capabilities/back-counter", "DELETE", { confirm: "back-counter" });
      if (gone.status !== 200) throw new Error(`deleting Back Counter: ${gone.status}`);
    }
  });

  await step("a widget its tool draws shows on Home at every size it offers, on a desktop and a phone, in light and dark, beside a card widget of the same tool; nothing its tool wrote runs or loads there, and markup in its data is text (#264)", async () => {
    // The fixture's hostile widget can't go live: the check fails a layout that holds what Hewn leaves out (hewn
    // #265). So the tool is installed without it, and its layout, filled as Hewn fills one, is posted straight to a
    // frame further down: the frame's own guard, behind the check.
    const hostileView = ownViews(parseLayout(readFileSync(join(FIX, "own-widget/ui/widgets/hostile.html"), "utf8"), ["small"]).layout!, { latest: `<img src=x onerror="window.pwned = 5"><b data-run="add@1">tap</b>` }, ["small"]).small!;
    const ownDir = mkdtempSync(join(tmpdir(), "hewn-e2e-own-widget-"));
    cpSync(join(FIX, "own-widget"), ownDir, { recursive: true });
    editJson(join(ownDir, "app.json"), (m) => (m.widgets = m.widgets.filter((w: { name: string }) => w.name !== "hostile")));
    rmSync(join(ownDir, "ui/widgets/hostile.html"));
    const installed = await sv.admin("install", { name: "Own Widget", purpose: "Own widgets", dir: ownDir, wait: true });
    rmSync(ownDir, { recursive: true, force: true });
    if (installed.status !== "promoted") throw new Error(installed.log?.join("\n"));
    const api = (path: string, method: string, body: unknown) => page.evaluate(([path, method, body]: string[]) => fetch(path, { method, headers: { "x-hewn-ui": "1", "content-type": "application/json" }, body }).then((r) => r.status), [path, method, JSON.stringify(body)]);
    // What the tool's data holds: markup, a handler and a tap. All of it must come out as words.
    const said = `<img src=x onerror="window.pwned = 5"><b data-run="add@1">tap</b>`;
    try {
      if ((await api("/api/capabilities/own-widget/invoke", "POST", { operation: "add", input: { text: said } })) !== 200) throw new Error("adding a note failed");
      for (const [widget, size] of [["notes", "strip"], ["notes", "small"], ["notes", "medium"], ["notes", "large"], ["count", "small"]]) {
        const status = await api("/api/home/widgets", "POST", { id: "own-widget", widget, size });
        if (status !== 200) throw new Error(`placing ${widget} at ${size}: ${status}`);
      }
      // A size's box (strip 158 × 60, small 158 × 158, medium 338 × 158, large 338 × 354) as Home draws it at its
      // spacing (Between): scaled to cover 2 columns, or 4 for a medium or large one (3 where the row has 3).
      const boxOn = (p: any, size: string) =>
        p.evaluate((size: string) => {
          const css = getComputedStyle(document.querySelector(".home-grid")!);
          const [w, h] = ({ strip: [158, 60], small: [158, 158], medium: [338, 158], large: [338, 354] } as Record<string, number[]>)[size];
          const k = Math.min(size === "strip" || size === "small" ? 2 : 4, parseFloat(css.getPropertyValue("--cap")), parseFloat(css.getPropertyValue("--fit")));
          const s = Math.max(1, ((k - 1) * parseFloat(css.getPropertyValue("--step")) + 68) / w);
          return [Math.round(w * s), Math.round(h * s)];
        }, size);
      for (const width of [1280, 390]) {
        for (const scheme of ["light", "dark"] as const) {
          const ctx = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: scheme, ...(width < 640 ? { isMobile: true, hasTouch: true } : {}) });
          await ctx.addCookies(await page.context().cookies());
          const p = await ctx.newPage();
          const outside: string[] = [];
          p.on("request", (r: any) => void (/outside\.test/.test(r.url()) && outside.push(r.url())));
          try {
            await p.goto(`${web}/#/`);
            const where = `at ${width} px, ${scheme}`;
            const tiles = p.locator('.tile-widget[aria-label="Notes, Own Widget widget"]');
            // Drawn: Hewn's tile no longer shows the tool's icon alone, and its frame is open.
            await p.locator('.tile-widget[aria-label$="Own Widget widget"] .jw-own:not(.loading) > iframe:not([hidden])').nth(3).waitFor({ timeout: 15_000 });
            const boxes = await tiles.evaluateAll((all: Element[]) => all.map((w) => [w.className.match(/w-(\w+)/)![1], Math.round(w.getBoundingClientRect().width), Math.round(w.getBoundingClientRect().height), !!w.querySelector(".jw-own > .app-icon.jw-mark")]));
            if (boxes.map((b: unknown[]) => b[0]).join() !== "strip,small,medium,large") throw new Error(`${where}: the sizes on Home are ${boxes.map((b: unknown[]) => b[0])}`);
            for (const [size, w, h, icon] of boxes as [string, number, number, boolean][]) {
              const box = await boxOn(p, size);
              if (Math.abs(w - box[0]) > 1 || Math.abs(h - box[1]) > 1) throw new Error(`${where}: a ${size} widget is ${w} × ${h}, not ${box.join(" × ")}`);
              if (!icon) throw new Error(`${where}: the ${size} widget has no icon of its tool in the corner`);
            }
            // Inside each frame: the layout for that size, filled, in the page's light or dark, on a clear background.
            for (const [i, size] of ["strip", "small", "medium", "large"].entries()) {
              const frame = await (await tiles.nth(i).locator("iframe").elementHandle())!.contentFrame();
              const seen = await frame!.evaluate(() => ({
                count: document.querySelector("#w b")?.textContent,
                words: document.querySelector("#w .latest, #w li")?.textContent,
                strip: !!document.querySelector("#w .n.x"),
                list: !!document.querySelector("#w ul"),
                theme: document.documentElement.dataset.theme,
                scheme: getComputedStyle(document.documentElement).colorScheme,
                canvas: getComputedStyle(document.documentElement).backgroundColor,
                styled: getComputedStyle(document.querySelector("#w .n")!).paddingLeft,
                marked: document.querySelectorAll("#w [data-run], #w img, #w script").length,
                origin: self.origin,
              }));
              if (seen.count !== "1" || seen.words !== said) throw new Error(`${where}, ${size}: the widget says ${JSON.stringify(seen)}`);
              if (seen.strip !== (size === "strip") || seen.list !== (size === "medium" || size === "large")) throw new Error(`${where}: the ${size} widget isn't its own layout: ${JSON.stringify(seen)}`);
              if (seen.theme !== scheme || seen.scheme !== scheme || seen.canvas !== "rgba(0, 0, 0, 0)") throw new Error(`${where}, ${size}: the frame is ${seen.theme} / ${seen.scheme} on ${seen.canvas}`);
              if (seen.styled !== "12px") throw new Error(`${where}, ${size}: the tool's CSS isn't applied (${seen.styled})`);
              if (seen.marked) throw new Error(`${where}, ${size}: markup in the data became ${seen.marked} elements`);
              if (seen.origin !== "null") throw new Error(`${where}: the frame's origin is ${seen.origin}, not its own`);
            }
            // The card widget of the same tool is drawn by Hewn, as ever.
            await p.locator('.tile-widget[aria-label="Count, Own Widget widget"] .jw .jw-value', { hasText: /^1$/ }).waitFor();
            if (await p.evaluate(() => (window as any).pwned !== undefined)) throw new Error(`${where}: a widget's script reached Home's page`);
            if (outside.length) throw new Error(`${where}: a widget loaded ${outside.join(", ")}`);
            // A screen as tall as the page for the picture: Chromium leaves a frame of another origin blank in a
            // full-page shot when it sits below the first screen.
            await p.setViewportSize({ width, height: await p.evaluate(() => document.documentElement.scrollHeight) });
            await p.waitForTimeout(400);
            await p.screenshot({ path: shot(`own-widget-${width}-${scheme}`) });
            // The frame's own guard. The hostile layout, filled, posted straight to a frame (the small widget's):
            // everything in it that would run, load or leave is gone, and nothing went out.
            const post = (view: unknown, named: string) =>
              p.evaluate(
                ([view, named]: [unknown, string]) => {
                  const frame = document.querySelectorAll<HTMLIFrameElement>('.tile-widget[aria-label="Notes, Own Widget widget"] iframe')[1];
                  const drawn = new Promise<string[]>((done) =>
                    addEventListener("message", function heard(e: MessageEvent) {
                      if (e.source !== frame.contentWindow || e.data?.type !== "drawn" || !e.data.dropped?.includes(named)) return;
                      removeEventListener("message", heard);
                      done(e.data.dropped);
                    }),
                  );
                  frame.contentWindow!.postMessage({ type: "draw", theme: document.documentElement.dataset.theme ?? "light", view }, "*");
                  return drawn;
                },
                [view, named] as [unknown, string],
              );
            const hostile = await (await tiles.nth(1).locator("iframe").elementHandle())!.contentFrame();
            const leftOut = await post(hostileView, "<form>");
            for (const part of ["the CSS: it names an outside address", "onclick on <div>", "src on <img>", "onerror on <img>", "<a>", "<link>", "<meta>", "<form>", "<image>"]) if (!leftOut.includes(part)) throw new Error(`${where}: the frame didn't say it left out ${part}: ${leftOut}`);
            const left = await hostile!.evaluate(() => ({
              ran: (window as any).pwned ?? null,
              gone: document.querySelectorAll("#w script, #w a, #w link, #w meta, #w iframe, #w form, #w input, #w button, #w image").length,
              head: document.querySelectorAll("head script").length,
              handlers: [...document.querySelectorAll("#w *")].flatMap((e) => [...e.attributes].map((a) => a.name).filter((n) => n.startsWith("on") || n === "href" || n === "action")),
              far: [document.querySelector("#far")?.getAttribute("src") ?? null, document.querySelector("#err")?.getAttribute("src") ?? null],
              said: document.querySelector("#said")?.textContent,
              inSaid: document.querySelector("#said")?.children.length,
              kept: [document.querySelector("#kept")?.textContent, document.querySelector("#kept")?.getAttribute("style") ?? null, document.querySelector("#kept")?.getAttribute("title")],
              taps: document.querySelectorAll("#w [data-run], #w [data-tap], #w [data-open]").length,
              css: document.getElementById("tool")!.textContent,
              drawn: !!document.querySelector("#w .h svg circle"),
            }));
            const want = { ran: null, gone: 0, head: 1, handlers: [], far: [null, null], said, inSaid: 0, kept: ["kept", null, said], taps: 0, css: "", drawn: true };
            if (JSON.stringify(left) !== JSON.stringify(want)) throw new Error(`${where}: the hostile widget left ${JSON.stringify(left)}`);
            if (await p.evaluate(() => (window as any).pwned !== undefined)) throw new Error(`${where}: the hostile widget's script reached Home's page`);
            // And markup the layout check never lets through (a <script>, an <iframe>, a <style>, a control): none of
            // it runs, loads or is drawn.
            const posted = await post({ template: "own", html: `<div id="direct"><script>window.pwned = 6</${"script"}><iframe src="http://outside.test/f"></iframe><style>@import url(http://outside.test/c.css);</style><textarea>t</textarea><button data-run="add@1" data-tap="0.0" data-in-x="1">b</button><svg viewBox="0 0 1 1"><script>window.pwned = 7</${"script"}><circle r="1"/></svg><p id="still">still here</p></div>`, css: "" }, "<iframe>");
            const direct = await hostile!.evaluate(() => ({
              ran: (window as any).pwned ?? null,
              gone: document.querySelectorAll("#w script, #w iframe, #w style, #w textarea, #w button, #w [data-run], #w [data-tap], #w [data-in-x]").length,
              still: document.querySelector("#direct #still")?.textContent,
              drawn: !!document.querySelector("#direct svg circle"),
            }));
            if (JSON.stringify(direct) !== JSON.stringify({ ran: null, gone: 0, still: "still here", drawn: true })) throw new Error(`${where}: markup posted straight to the frame left ${JSON.stringify(direct)}`);
            for (const left of ["<script>", "<iframe>", "<style>", "<textarea>", "<button>"]) if (!posted.includes(left)) throw new Error(`${where}: the frame didn't say it left out ${left}: ${posted}`);
            if (outside.length) throw new Error(`${where}: markup posted straight to the frame loaded ${outside.join(", ")}`);
          } finally {
            await ctx.close();
          }
        }
      }
      // The frame's page and its three files are the same for every widget, and a browser keeps them (hewn #381): on a
      // load after the first, every frame asks whether each changed and gets "not changed", with no body. The browser
      // reports such an answer with the status of the one it kept (200), so what tells is the body: no bytes came. The
      // page here has no route of the test's: a routed page is given no cache.
      {
        const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
        await ctx.addCookies(await page.context().cookies());
        const p = await ctx.newPage();
        try {
          const shared = ["/widget-frame", "/_platform/ui.css", "/_platform/widget-frame.js", "/_platform/widget-own.js"];
          let asked: Promise<{ path: string; status: number; body: number }>[] = [];
          p.on("requestfinished", (req: any) => {
            const path = new URL(req.url()).pathname;
            if (shared.includes(path)) asked.push(Promise.all([req.response(), req.sizes()]).then(([res, sizes]) => ({ path, status: res?.status() ?? 0, body: sizes.responseBodySize })));
          });
          const frames = p.locator('.tile-widget[aria-label$="Own Widget widget"] .jw-own:not(.loading) > iframe:not([hidden])');
          await p.goto(`${web}/#/`);
          await frames.nth(3).waitFor({ timeout: 15_000 });
          await p.waitForLoadState("networkidle");
          const first = await Promise.all(asked);
          for (const path of shared) if (!first.some((r) => r.path === path && r.status === 200 && r.body > 0)) throw new Error(`a browser's first load of Home didn't fetch ${path}: ${JSON.stringify(first)}`);
          // The frames' files are fetched once in all on the first load: the frames after the first get "not changed".
          for (const path of shared.slice(1)) {
            const full = first.filter((r) => r.path === path && r.body > 0);
            if (full.length !== 1) throw new Error(`on a browser's first load, four frames fetched ${path} in full ${full.length} times: ${JSON.stringify(first.filter((r) => r.path === path))}`);
          }
          asked = [];
          await p.reload();
          await frames.nth(3).waitFor({ timeout: 15_000 });
          await p.waitForLoadState("networkidle");
          const again = await Promise.all(asked);
          for (const path of shared) {
            const of = again.filter((r) => r.path === path);
            // Four widgets of the tool's own are on Home: four frames, each asking for the page and its files.
            if (of.length < 4) throw new Error(`on a second load, ${path} was asked for ${of.length} times by four frames`);
            const full = of.filter((r) => r.body !== 0);
            if (full.length) throw new Error(`on a second load, ${path} was fetched again: ${JSON.stringify(full)}`);
          }
        } finally {
          await ctx.close();
        }
      }
      // A placed strip whose widget its tool no longer has says so in one line that fits the strip, in the font here
      // and in a wider one: with its letters spread until the line is 128 px wide (DejaVu Sans, the font of CI's
      // Linux, draws it 127 px wide; a Mac's 117) all of it still shows, and wider than the strip it ends in "…" on
      // its one line. (The answer Home gets is changed on its way to the page: a tool that drops a widget takes a build.)
      for (const scheme of ["light", "dark"] as const) {
        const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: scheme });
        await ctx.addCookies(await page.context().cookies());
        const p = await ctx.newPage();
        try {
          await p.route(/\/api\/home(\?.*)?$/, async (route: any) => {
            const answer = await sendOn(route);
            const home = await answer.json();
            for (const e of home.layout ?? []) if (e.type === "widget" && e.size === "strip") Object.assign(e, { missing: true, view: undefined, own: undefined, title: undefined });
            await route.fulfill({ response: answer, json: home });
          });
          await p.goto(`${web}/#/`);
          const strip = p.locator(".jw-strip");
          await strip.locator(".jw-empty").waitFor({ timeout: 20_000 });
          // The widgets beside it have drawn before a picture is taken.
          await p.waitForFunction(() => document.querySelectorAll(".jw-own:not(.loading) > iframe").length >= 3, null, { timeout: 20_000 });
          let own = 0;
          for (const [wide, whole] of [[0, true], [128, true], [170, false]] as const) {
            const said = await strip.evaluate((el: Element, [wide, own]: number[]) => {
              const words = el.querySelector(".jw-empty")!;
              const text = document.createRange();
              text.selectNodeContents(words);
              // The page's policy has no inline styles: the rule goes into one of its own sheets.
              const sheet = [...document.styleSheets].at(-1)!;
              if (wide) sheet.insertRule(`.jw-strip > .jw-empty { letter-spacing: ${(wide - own) / words.textContent!.length}px; }`, sheet.cssRules.length);
              // A line that ends in "…" has two boxes, side by side: lines are counted by where they start. Its width is
              // in the strip's own px: Home draws the strip scaled to its columns (Edit Home's Spacing).
              const lines = new Set([...text.getClientRects()].map((box) => Math.round(box.top))).size;
              return { text: el.textContent, lines, cut: el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1, whole: words.scrollWidth <= words.clientWidth, width: text.getBoundingClientRect().width / (el.getBoundingClientRect().width / (el as HTMLElement).offsetWidth) };
            }, [wide, own]);
            own ||= said.width;
            const { width, ...shows } = said;
            if (JSON.stringify(shows) !== JSON.stringify({ text: "Gone from the app.", lines: 1, cut: false, whole })) throw new Error(`in ${scheme}, a strip whose widget is gone shows ${JSON.stringify(said)}${wide ? ` with its line ${wide} px wide` : ""}`);
            if (wide && Math.abs(width - wide) > 1) throw new Error(`in ${scheme}, the gone strip's line was to be ${wide} px wide for this check and is ${width}`);
            if (whole) await p.screenshot({ path: shot(wide ? `gone-strip-${scheme}-wider` : `gone-strip-${scheme}`) });
          }
        } finally {
          await ctx.close();
        }
      }
      // A redraw that fails: the drawing stays, dimmed, and a mark under its tile says when it last drew. A click on
      // the mark opens the widget's menu with why on top, as the menu's description (a phone has no pointer to hold over it).
      // Two more strips, so that on a phone one mark's tooltip ends at its tile's edge (.end) and one is pulled back in
      // (#376). Each draws once first, to have a view to keep.
      for (let i = 0; i < 2; i++) if ((await api("/api/home/widgets", "POST", { id: "own-widget", widget: "notes", size: "strip" })) !== 200) throw new Error("placing two more strips failed");
      {
        const drawn = await browser.newContext({ viewport: { width: 1280, height: 900 } });
        await drawn.addCookies(await page.context().cookies());
        const d = await drawn.newPage();
        await d.goto(`${web}/#/`);
        await d.waitForFunction(() => document.querySelectorAll('.tile-widget[aria-label="Notes, Own Widget widget"] .jw-own:not(.loading)').length >= 6, undefined, { timeout: 20_000 });
        await drawn.close();
      }
      if ((await api("/api/capabilities/own-widget/invoke", "POST", { operation: "add", input: { text: "!fail" } })) !== 200) throw new Error("adding the note that breaks the widget failed");
      // A mark's tooltip is in its tile, but its words aren't a way into the tool: a click on them opens nothing, and
      // goes on, so a menu open elsewhere closes on it (#376).
      {
        const wide = await browser.newContext({ viewport: { width: 1280, height: 900 } });
        await wide.addCookies(await page.context().cookies());
        const w = await wide.newPage();
        try {
          await w.goto(`${web}/#/`);
          await w.waitForFunction(() => document.querySelectorAll(".tile-mark:not([hidden])").length >= 6, undefined, { timeout: 20_000 });
          const mark = w.locator(".tile-mark:not([hidden])").nth(1);
          await mark.scrollIntoViewIfNeeded();
          const menu = w.locator('.menu.context[role="menu"]');
          // Where a tile's menu opens depends on where the tile is and how long Home is: it is pushed up to fit, and may
          // lie over the mark or its tooltip. So the tooltip is measured first, shown by the pointer, and the menu is opened
          // on each tile in view in turn, until one leaves both free.
          const m = (await mark.boundingBox())!;
          await w.mouse.move(m.x + m.width / 2, m.y + m.height / 2, { steps: 4 });
          await w.waitForFunction((el: Element) => getComputedStyle(el.nextElementSibling!).opacity === "1", await mark.elementHandle(), { timeout: 3000 });
          const tip = await mark.evaluate((el: Element) => { const r = el.nextElementSibling!.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; });
          await w.mouse.move(1, 1);
          const free = ({ x, y, width, height }: { x: number; y: number; width: number; height: number }) => w.evaluate(([x, y, width, height]: number[]) => {
            const r = document.querySelector('.menu.context[role="menu"]')!.getBoundingClientRect();
            return r.right <= x || r.left >= x + width || r.bottom <= y || r.top >= y + height;
          }, [x, y, width, height]);
          const tried: string[] = [];
          const tiles = w.locator(".tile-widget");
          for (let i = 0, n = await tiles.count(); i < n; i++) {
            const box = await tiles.nth(i).boundingBox();
            // In view (the click is 20 px into the tile).
            if (!box || box.y < 0 || box.y + 40 > 900) continue;
            await tiles.nth(i).click({ button: "right", position: { x: 20, y: 20 } });
            await menu.waitFor();
            if ((await free(m)) && (await free(tip))) break;
            tried.push(`tile ${i}`);
            await w.keyboard.press("Escape");
            await menu.waitFor({ state: "detached" });
          }
          if (!(await menu.count())) throw new Error(`no tile's menu leaves the mark and its tooltip free, so the pointer can't rest on them: ${tried.join(", ") || "no tile in view"} lie over them`);
          await w.mouse.move(m.x + m.width / 2, m.y + m.height / 2, { steps: 4 });
          await w.waitForFunction((el: Element) => getComputedStyle(el.nextElementSibling!).opacity === "1", await mark.elementHandle(), { timeout: 3000 });
          const t = await mark.evaluate((el: Element) => { const r = el.nextElementSibling!.getBoundingClientRect(); return { x: r.x + Math.min(20, r.width / 2), y: r.y + r.height / 2 }; });
          await w.mouse.move(t.x, t.y, { steps: 6 });
          if (!(await menu.count())) throw new Error("the tile's menu closed before the click on the tooltip");
          const hash = new URL(w.url()).hash;
          await w.mouse.click(t.x, t.y);
          await w.waitForTimeout(400);
          const after = { hash: new URL(w.url()).hash, menu: await menu.count() };
          if (after.hash !== hash || after.menu) throw new Error(`a click on a mark's tooltip, from ${hash}: ${JSON.stringify(after)}`);
        } finally {
          await wide.close();
        }
      }
      // At Compact, 4 columns: two small widgets side by side and a medium one, so one mark's tooltip ends at its tile's
      // edge and one is pulled back in (#376), here and below. (At Between and Spacious a phone has 3, and a small widget starts its row.)
      // Own Widget's tiles go first, whatever else earlier steps left on Home: its icon, then its widgets as placed. So
      // on a phone the first strip stands in the middle columns (pulled in) and a later one at the edge (.end).
      const ownFirst = (es: any[]) => [...es.filter((e) => e.id === "own-widget"), ...es.filter((e) => e.id !== "own-widget")];
      const spaced = async (density: string) => okJson(`Home at ${density}`, ownerApi("/home/layout", "PUT", { entries: ownFirst((await okJson("Home", ownerApi("/home"))).layout.map(storedEntry)), density }));
      await spaced("compact");
      // A tooltip that Escape put away has no box to measure, so it misses the measuring as the window changes; it is
      // measured as it comes back (#376). On a phone, a mark whose tooltip is pulled in (no room either way) focused,
      // Escape, the window widened to 1280 px, then the focus gone: the tooltip is placed as a fresh measure places it.
      {
        const turned = await browser.newContext({ viewport: { width: 390, height: 900 }, isMobile: true, hasTouch: true });
        await turned.addCookies(await page.context().cookies());
        const t = await turned.newPage();
        try {
          await t.goto(`${web}/#/`);
          // The mark says "The widget couldn't refresh." (#653) and why under it, which fits either way: what's measured here is a tooltip
          // with no room on either side, so each is as wide as a tooltip gets (set again on a tip a widget's redraw
          // brings), and the window's resize measures them again.
          await t.waitForFunction(() => document.querySelectorAll(".tile-mark:not([hidden]) + .tip").length >= 6, undefined, { timeout: 20_000 });
          await t.evaluate(() => {
            const wide = () => document.querySelectorAll<HTMLElement>(".tile-mark + .tip").forEach((tip) => tip.style.width !== "280px" && (tip.style.width = "280px"));
            wide();
            new MutationObserver(wide).observe(document.body, { childList: true, subtree: true });
            window.dispatchEvent(new Event("resize"));
          });
          await t.waitForFunction(() => [...document.querySelectorAll<HTMLElement>(".tile-mark:not([hidden]) + .tip")].some((tip) => tip.style.marginRight), undefined, { timeout: 20_000 });
          const i = await t.evaluate(() => [...document.querySelectorAll(".tile-mark:not([hidden])")].findIndex((m) => (m.nextElementSibling as HTMLElement).style.marginRight));
          const pulled = t.locator(".tile-mark:not([hidden])").nth(i);
          await t.keyboard.press("Shift");
          await pulled.focus();
          await t.keyboard.press("Escape");
          if (!(await pulled.evaluate((m: Element) => (m.nextElementSibling as HTMLElement).hidden))) throw new Error("Escape didn't put the focused mark's tooltip away");
          await t.setViewportSize({ width: 1280, height: 900 });
          await t.waitForTimeout(300);
          await pulled.evaluate((m: HTMLElement) => m.blur());
          await t.waitForTimeout(200);
          const way = () => pulled.evaluate((m: Element) => { const tip = m.nextElementSibling as HTMLElement; return { end: tip.classList.contains("end"), marginRight: tip.style.marginRight }; });
          const back = await way();
          // A measure from scratch: what the window's resize does for every tooltip that is shown.
          await t.evaluate(() => new Promise((done) => (window.dispatchEvent(new Event("resize")), requestAnimationFrame(() => requestAnimationFrame(done)))));
          const fresh = await way();
          if (JSON.stringify(back) !== JSON.stringify(fresh)) throw new Error(`a tooltip back after Escape and a wider window, as it came back and measured again: ${JSON.stringify({ back, fresh })}`);
        } finally {
          await turned.close();
        }
      }
      const ctx = await browser.newContext({ viewport: { width: 390, height: 900 }, isMobile: true, hasTouch: true });
      await ctx.addCookies(await page.context().cookies());
      const p = await ctx.newPage();
      try {
        await p.goto(`${web}/#/`);
        const tile = p.locator('.tile-widget[aria-label="Notes, Own Widget widget"]').nth(1);
        const mark = tile.locator(".tile-mark:not([hidden])");
        // Twice: as the page first loads, and loaded again once Hewn knows of the failure. A page that loads then has
        // the mark at once and the last drawing a moment later, when its frame has drawn it (another open Home may
        // have asked first, as CI's Linux run showed): the drawing is waited for, not asked for the moment the mark is there.
        for (const when of ["on the page's first load", "on a load with the failure known"]) {
          await mark.waitFor({ timeout: 20_000 });
          const shown = await tile.locator(".jw-own.stale:not(.loading) > iframe").waitFor({ timeout: 20_000 }).then(() => true, () => false);
          if (!shown) throw new Error(`the drawing isn't kept, dimmed, after a failed redraw (${when})`);
          const kept = await (await tile.locator("iframe").elementHandle())!.contentFrame();
          if ((await kept!.evaluate(() => document.querySelector("#w b")?.textContent)) !== "1") throw new Error(`the kept drawing isn't the last one that worked (${when})`);
          if (when === "on the page's first load") await p.reload();
        }
        // Why is the mark's tooltip, the design system's part (#376): the element right after it, which its
        // aria-describedby names, and no title.
        const told = () => mark.evaluate((m: Element) => {
          const t = m.nextElementSibling as HTMLElement | null;
          const r = t?.getBoundingClientRect();
          const cs = t && getComputedStyle(t);
          return {
            // Each line on its own: the line, then why under it.
            tip: t?.matches('.tip[role="tooltip"]') && t.id === m.getAttribute("aria-describedby") ? [...t.childNodes].map((n) => n.textContent).join("\n") : null,
            title: m.getAttribute("title"),
            description: m.getAttribute("aria-description"),
            shows: cs?.visibility === "visible" && cs.opacity === "1",
            inside: !!r && r.left >= 0 && r.right <= document.documentElement.clientWidth && r.top >= 0 && r.bottom <= innerHeight,
          };
        });
        const before = await told();
        const why = before.tip;
        // The line, then why on its own line, in words: no error code or operation name (the owner's "yes folded").
        if (!/^The widget couldn't refresh\.\n\S/.test(why ?? "") || /\w+_\w+: |@\d/.test(why ?? "") || before.title !== null || before.description !== null || before.shows) throw new Error(`the mark's words: ${JSON.stringify(before)}`);
        await mark.tap();
        const menu = p.locator('.menu.context[role="menu"]');
        await menu.waitFor();
        // The note's lines as the tooltip's, each on its own (a phone's menu once ran them together, "refresh.the").
        const said = await menu.evaluate((m: Element) => {
          const parts = (el: Element | null) => (el ? [...el.childNodes].map((n) => n.textContent).join("\n") : null);
          return { described: parts(document.getElementById(m.getAttribute("aria-describedby") ?? "")), first: parts(m.querySelector(":scope > :not(.menu-title)")), items: [...m.querySelectorAll('[role="menuitem"]')].map((b) => b.textContent) };
        });
        if (said.described !== why || said.first !== why) throw new Error(`the mark's menu doesn't lead with why: ${JSON.stringify(said)}`);
        // "Move earlier" and "Move later" (#272) depend on where the widget stands: the touch step checks them.
        const lines = said.items.filter((line: string | null) => !/^(← Earlier|Later →)$/.test(line ?? ""));
        if (lines.join() !== "Refresh,Open,Change,More,Remove widget") throw new Error(`the mark's menu has ${said.items}`);
        // Ask builder to fix this… is in More (#389): on a phone the sheet shows it in the menu's place.
        await menu.getByRole("menuitem", { name: "More", exact: true }).tap();
        const more = await menu.getByRole("menuitem").allInnerTexts();
        if (more.join() !== "Ask builder to fix this…") throw new Error(`the mark's More has ${more}`);
        if (/#\/(app|run|tool)/.test(new URL(p.url()).hash)) throw new Error("a tap on the mark opened the tool");
        // A finger shows no tooltip: the last thing tapped keeps :hover on a touch screen.
        if (await mark.evaluate((m: Element) => getComputedStyle(m.nextElementSibling!).visibility !== "hidden")) throw new Error("a tap on the mark shows its tooltip");
        // The keyboard's focus shows it, on a phone too, inside the window. Escape closes the menu and gives the focus
        // back to the mark, whose tooltip then shows: the Escape was the menu's, not one that puts the tooltip away.
        await p.keyboard.press("Escape");
        await menu.waitFor({ state: "detached" });
        await p.waitForFunction((m: Element) => { const cs = getComputedStyle(m.nextElementSibling!); return cs.visibility === "visible" && cs.opacity === "1"; }, await mark.elementHandle(), { timeout: 2000 }).catch(() => {});
        const back = await mark.evaluate((m: Element) => ({ focused: document.activeElement === m, hidden: (m.nextElementSibling as HTMLElement).hidden, visibility: getComputedStyle(m.nextElementSibling!).visibility }));
        if (!back.focused || back.hidden || back.visibility !== "visible") throw new Error(`after Escape closed the mark's menu: ${JSON.stringify(back)}`);
        let reached = false;
        for (let i = 0; i < 200 && !reached; i++) {
          await p.keyboard.press("Tab");
          reached = await mark.evaluate((m: Element) => document.activeElement === m);
        }
        if (!reached) throw new Error("Tab doesn't reach the mark under a failed redraw");
        await p.waitForFunction((m: Element) => { const cs = getComputedStyle(m.nextElementSibling!); return cs.visibility === "visible" && cs.opacity === "1"; }, await mark.elementHandle(), { timeout: 5000 }).catch(() => {});
        const focused = await told();
        if (focused.tip !== why || !focused.shows || !focused.inside) throw new Error(`the mark's tooltip on the keyboard's focus: ${JSON.stringify(focused)}`);
        await p.screenshot({ path: shot("own-widget-failed-redraw") });
        // Every mark's tooltip is measured where its tile stands, shown or not (a hidden one keeps its box): none
        // passes the window's edges, so Home doesn't scroll sideways. A phone has room neither way for a tile in the
        // middle: that one is pulled back in. Measured again when a tile moves (Move later), not only as it's drawn.
        type Placed = { sideways: number; tips: { way: string; inside: boolean }[] };
        const placed = (): Promise<Placed> => p.evaluate(() => ({
          sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          tips: [...document.querySelectorAll(".tile-mark:not([hidden]) + .tip")].map((t) => {
            const r = t.getBoundingClientRect();
            const way = (t as HTMLElement).style.marginRight ? "pulled" : t.classList.contains("end") ? "end" : "start";
            return { way, inside: r.left >= 0 && r.right <= document.documentElement.clientWidth };
          }),
        }));
        await p.mouse.move(1, 1);
        await p.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        // The widgets refresh one by one: each notes widget's mark is up.
        await p.waitForFunction(() => document.querySelectorAll(".tile-mark:not([hidden])").length >= 6, undefined, { timeout: 20_000 }).catch(() => {});
        // "The widget couldn't refresh." (#653) fits beside any mark: each tip is made as wide as a tooltip gets (and so is one a
        // redraw brings), so a phone's tiles need each way, and the window's resize measures them again.
        await p.evaluate(() => {
          const wide = () => document.querySelectorAll<HTMLElement>(".tile-mark + .tip").forEach((tip) => tip.style.width !== "280px" && (tip.style.width = "280px"));
          wide();
          new MutationObserver(wide).observe(document.body, { childList: true, subtree: true });
          window.dispatchEvent(new Event("resize"));
        });
        await p.waitForFunction(() => [...document.querySelectorAll<HTMLElement>(".tile-mark:not([hidden]) + .tip")].some((tip) => tip.style.marginRight), undefined, { timeout: 5000 }).catch(() => {});
        const atFirst = await placed();
        const ways = new Set(atFirst.tips.map((t) => t.way));
        if (atFirst.tips.length < 6 || atFirst.sideways || atFirst.tips.some((t) => !t.inside) || !ways.has("end") || !ways.has("pulled")) throw new Error(`the marks' tooltips on a phone: ${JSON.stringify(atFirst)}`);
        await p.locator(".tile-widget").first().locator(".tile-mark").tap();
        // Later →, one of the menu's two moves (#389), named Move later.
        await p.locator('.menu.context .menu-pair [role="menuitem"][aria-label="Move later"]').click();
        await p.waitForTimeout(300);
        const moved = await placed();
        if (moved.sideways || moved.tips.some((t) => !t.inside)) throw new Error(`after Move later, the marks' tooltips: ${JSON.stringify(moved)}`);
      } finally {
        await ctx.close();
        await spaced("between");
      }
    } finally {
      const gone = await api("/api/capabilities/own-widget", "DELETE", { confirm: "own-widget" });
      if (gone !== 200) throw new Error(`deleting Own Widget: ${gone}`);
    }
  });

  await step("a widget an app draws while it loads and once drawn, as Safari shows it (#983): while it loads, its frame is laid out at its tile's size and unseen, never display: none, with the app's icon in the middle; once drawn, in WebKit, its drawing fills its tile at every spacing, in light and dark", async () => {
    // Safari at a page zoom other than 100 % draws a frame first shown from display: none zoomed twice: at 85 % its
    // drawing filled 85 % of the tile, the frame's own white around it. Playwright's WebKit has no page zoom, so the
    // drawing's check further down passes with that fault in place too: the frame's state while it loads is the guard,
    // and it holds in every browser.
    // The own-widget fixture under an id of its own (a deleted app's id stays taken).
    const ownDir = mkdtempSync(join(tmpdir(), "hewn-e2e-zoom-widget-"));
    cpSync(join(FIX, "own-widget"), ownDir, { recursive: true });
    editJson(join(ownDir, "app.json"), (m) => Object.assign(m, { id: "zoom-widget", name: "Zoom Widget", widgets: m.widgets.filter((w: { name: string }) => w.name !== "hostile") }));
    rmSync(join(ownDir, "ui/widgets/hostile.html"));
    const installed = await sv.admin("install", { name: "Zoom Widget", purpose: "Own widgets", dir: ownDir, wait: true });
    rmSync(ownDir, { recursive: true, force: true });
    if (installed.status !== "promoted") throw new Error(installed.log?.join("\n"));
    const before = await okJson("Home", ownerApi("/home"));
    const TILE = '.tile-widget[aria-label="Notes, Zoom Widget widget"]';
    try {
      const placed = await ownerApi("/home/widgets", "POST", { id: "zoom-widget", widget: "notes", size: "large" });
      if (placed.status !== 200) throw new Error(`placing Notes, large: ${placed.status}`);
      // While it loads: Hewn's script in the frame is held back, so the frame never says it's ready and the tile stays
      // as it loads. The frame is in the tile's flow neither as display: none (#983) nor beside the icon.
      const loading = async (b: any, name: string) => {
        const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } });
        await ctx.addCookies(await page.context().cookies());
        const held: any[] = [];
        // Once let go, a request that comes only then goes on at once: nothing would be left to let it go.
        let letGo = false;
        await ctx.route(/\/_platform\/widget-frame\.js(\?.*)?$/, (route: any) => void (letGo ? route.continue() : held.push(route)));
        try {
          const p = await ctx.newPage();
          await p.goto(`${web}/#/`);
          await p.locator(`${TILE} .jw-own.loading > iframe`).waitFor({ state: "attached", timeout: 15_000 });
          const seen = await p.evaluate((sel: string) => {
            const own = document.querySelector<HTMLElement>(`${sel} .jw-own`)!;
            const frame = own.querySelector("iframe")!;
            const icon = own.querySelector<HTMLElement>(":scope > .app-icon:not(.jw-mark)");
            const css = getComputedStyle(frame);
            const mid = (r: DOMRect) => [r.x + r.width / 2, r.y + r.height / 2];
            const [ix, iy] = icon ? mid(icon.getBoundingClientRect()) : [NaN, NaN];
            const [ox, oy] = mid(own.getBoundingClientRect());
            return { loading: own.classList.contains("loading"), display: css.display, visibility: css.visibility, frame: [frame.offsetWidth, frame.offsetHeight], tile: [own.clientWidth, own.clientHeight], iconOff: [Math.round(ix - ox), Math.round(iy - oy)] };
          }, TILE);
          if (!seen.loading) throw new Error(`${name}: the widget was drawn while Hewn's script in its frame was held`);
          if (seen.display === "none") throw new Error(`${name}: while it loads, the frame is display: none (Safari zoomed in or out draws it zoomed twice once shown, #983)`);
          if (seen.visibility !== "hidden") throw new Error(`${name}: while it loads, the frame shows (${seen.visibility})`);
          if (seen.frame.join() !== seen.tile.join()) throw new Error(`${name}: while it loads, the frame is ${seen.frame.join(" × ")}, not its tile's ${seen.tile.join(" × ")}`);
          if (seen.iconOff.some((d: number) => !(Math.abs(d) <= 1))) throw new Error(`${name}: while it loads, the app's icon is ${seen.iconOff.join(", ")} px off the tile's middle`);
          // Let it go: the same tile is drawn, and its frame shows. The held requests go on before the route is taken
          // away (unroute hands a request it still holds on by itself, and a continue after that throws).
          letGo = true;
          for (const route of held.splice(0)) await route.continue();
          await ctx.unroute(/\/_platform\/widget-frame\.js(\?.*)?$/);
          await p.locator(`${TILE} .jw-own:not(.loading) > iframe`).waitFor({ timeout: 15_000 });
          const shown = await p.locator(`${TILE} .jw-own > iframe`).evaluate((f: HTMLElement) => [getComputedStyle(f).visibility, getComputedStyle(f).position]);
          if (shown.join() !== "visible,static") throw new Error(`${name}: drawn, the frame is ${shown.join(", ")}`);
        } finally {
          for (const route of held) await route.continue().catch(() => {});
          await ctx.close();
        }
      };
      await loading(browser, "Chromium");
      if (!existsSync(pw.webkit.executablePath())) return void console.log("- WebKit isn't installed here: its widget an app draws, while it loads and drawn, is skipped");
      const other = await pw.webkit.launch();
      try {
        await loading(other, "WebKit");
        // Drawn, in WebKit: the notes layout fills its frame with its own colour, so that colour reaches the tile's
        // edges, a pixel or two inside its border, across the middle of its right side and of its bottom.
        const fill = { light: [0xff, 0xf7, 0xd6], dark: [0x3a, 0x32, 0x14] };
        const out: string[] = [];
        for (const density of ["compact", "between", "spacious"]) {
          await okJson(`Home at ${density}`, ownerApi("/home/layout", "PUT", { entries: (await okJson("Home", ownerApi("/home"))).layout.map(storedEntry), density }));
          for (const scheme of ["light", "dark"] as const) {
            const ctx = await other.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: scheme });
            await ctx.addCookies(await page.context().cookies());
            try {
              const p = await ctx.newPage();
              await p.goto(`${web}/#/`);
              await p.locator(`.home-grid.d-${density} ${TILE} .jw-own:not(.loading) > iframe`).waitFor({ timeout: 15_000 });
              await p.waitForTimeout(300);
              const png = await p.locator(TILE).screenshot();
              const img = pngPixels(png);
              const near = (x: number, y: number) => img.at(x, y).every((v, i) => Math.abs(v - fill[scheme][i]) <= 10);
              const [w, h] = [img.width, img.height];
              let right = w - 1;
              while (right > 0 && !near(right, Math.round(h * 0.75))) right--;
              let bottom = h - 1;
              while (bottom > 0 && !near(Math.round(w * 0.5), bottom)) bottom--;
              const where = `WebKit at ${density}, ${scheme}`;
              if (w - 1 - right > 3 || h - 1 - bottom > 3) throw new Error(`${where}: the drawing ends ${w - 1 - right} px from the tile's right edge and ${h - 1 - bottom} px from its bottom (tile ${w} × ${h})`);
              out.push(`${density} ${scheme} ${w}×${h}`);
            } finally {
              await ctx.close();
            }
          }
        }
        console.log(`  WebKit: an app's widget, drawn to its tile's edges (${out.join("; ")})`);
      } finally {
        await other.close();
      }
    } finally {
      const gone = await ownerApi("/capabilities/zoom-widget", "DELETE", { confirm: "zoom-widget" });
      if (gone.status !== 200) throw new Error(`deleting Zoom Widget: ${gone.status}`);
      await okJson("Home as it was", ownerApi("/home/layout", "PUT", { entries: before.layout.map(storedEntry), density: before.density }));
    }
  });

  await step("a card widget's menu offers a redraw in its tool's own look, under More, on a desktop and on a phone's sheet, in light and dark; a widget its tool draws has no such line; taking it opens the Change drawer with the request in the box and sends nothing; the widget stays where it was on Home (#273)", async () => {
    // The own-widget fixture under an id of its own: an earlier step deleted own-widget, and a deleted tool's id stays
    // taken. Its card widget can't refresh once a note named "!fail" is on it (the end of the step).
    const ownDir = mkdtempSync(join(tmpdir(), "hewn-e2e-redraw-offer-"));
    cpSync(join(FIX, "own-widget"), ownDir, { recursive: true });
    editJson(join(ownDir, "app.json"), (m) => Object.assign(m, { id: "offer-widget", name: "Offer Widget", widgets: m.widgets.filter((w: { name: string }) => w.name !== "hostile") }));
    rmSync(join(ownDir, "ui/widgets/hostile.html"));
    const src = join(ownDir, "src", "index.ts");
    const failing = readFileSync(src, "utf8").replace('"widget_count@1": (_: unknown, { db }: Ctx) => ({', '"widget_count@1": (_: unknown, { db }: Ctx) => (notes(db)[0] === "!fail" ? (() => { throw new Error("the count can\'t be read"); })() : {');
    if (!failing.includes("the count can")) throw new Error("the own-widget fixture's card widget moved: change this step with it");
    writeFileSync(src, failing);
    const installed = await sv.admin("install", { name: "Offer Widget", purpose: "Own widgets", dir: ownDir, wait: true });
    rmSync(ownDir, { recursive: true, force: true });
    if (installed.status !== "promoted") throw new Error(installed.log?.join("\n"));
    const api = (path: string, method: string, body: unknown) => page.evaluate(([path, method, body]: string[]) => fetch(path, { method, headers: { "x-hewn-ui": "1", "content-type": "application/json" }, body }).then((r) => r.status), [path, method, JSON.stringify(body)]);
    const same = (what: string, got: string[], want: string[]) => {
      if (got.join(" | ") !== want.join(" | ")) throw new Error(`${what}: ${got.join(" | ")}, not ${want.join(" | ")}`);
    };
    const OFFER = "Redraw in Offer Widget's own look…";
    // A menu's lines as read: the tool's glyph is a picture (aria-hidden), its monogram letters aren't words.
    const menuTexts = (sub: any): Promise<string[]> => sub.locator('[role="menuitem"]').evaluateAll((els: Element[]) => els.map((e) => { const c = e.cloneNode(true) as Element; c.querySelectorAll('[aria-hidden="true"]').forEach((x) => x.remove()); return (c.textContent ?? "").replace(/\s+/g, " ").trim(); }));
    const ASKED = `Redraw the "Count" widget in Offer Widget's own look: the app draws it itself, in place of Hewn's card. Keep what it shows, what its buttons do and the sizes it comes in.`;
    // The card widget (count) beside a widget the tool draws (notes).
    for (const widget of ["notes", "count"]) {
      const status = await api("/api/home/widgets", "POST", { id: "offer-widget", widget, size: "small" });
      if (status !== 200) throw new Error(`placing ${widget}: ${status}`);
    }
    const placed = async () => (await okJson("Home", ownerApi("/home"))).layout.filter((e: any) => e.type === "widget" && e.id === "offer-widget").map((e: any) => `${e.widget}:${e.size}`);
    const before = (await okJson("Home", ownerApi("/home"))).layout.map((e: any) => e.key ?? e.id ?? e.name).join();
    const card = '.tile-widget[aria-label="Count, Offer Widget widget"]';
    const drawn = '.tile-widget[aria-label="Notes, Offer Widget widget"]';
    try {
      for (const width of [1280, 390]) {
        for (const scheme of ["light", "dark"] as const) {
          const where = `at ${width} px, ${scheme}`;
          const ctx = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: scheme, ...(width < 640 ? { isMobile: true, hasTouch: true } : {}) });
          await ctx.addCookies(await page.context().cookies());
          const p = await ctx.newPage();
          // What goes out while the offer is taken: nothing that asks the intake, starts a build or changes Home.
          const sent: string[] = [];
          p.on("request", (r: any) => void (r.method() !== "GET" && /\/api\//.test(r.url()) && sent.push(`${r.method()} ${new URL(r.url()).pathname}`)));
          try {
            await p.goto(`${web}/#/`);
            await p.locator(`${card} .jw .jw-value`).waitFor({ timeout: 15_000 });
            await p.locator(`${drawn} .jw-own:not(.loading) > iframe:not([hidden])`).waitFor({ timeout: 15_000 });
            const menu = p.locator(".menu.context").first();
            const moreLines = async () => {
              await menu.getByRole("menuitem", { name: "More", exact: true }).click();
              // On a desktop More opens beside its line; on a phone the sheet shows it in the menu's place.
              const sub = width < 640 ? menu : p.locator(".menu.context.sub");
              await sub.locator('[role="menuitem"]').first().waitFor();
              return sub;
            };
            // A widget its tool draws: no offer, and no More at all while it refreshes fine.
            await p.locator(drawn).click({ button: "right" });
            await menu.waitFor();
            const own = await menu.locator('[role="menuitem"]').allInnerTexts();
            if (own.some((t: string) => /own look|^More$/.test(t.trim()))) throw new Error(`${where}: the menu of a widget its tool draws has ${own}`);
            await p.keyboard.press("Escape");
            await menu.waitFor({ state: "detached" });
            // The card widget: the offer is in More, with the tool's name.
            await p.locator(card).click({ button: "right" });
            await menu.waitFor();
            if (width < 640 && !(await menu.evaluate((m: Element) => m.classList.contains("sheet")))) throw new Error(`${where}: the widget's menu isn't a sheet`);
            const sub = await moreLines();
            const lines = await menuTexts(sub);
            if (!lines.includes(OFFER)) throw new Error(`${where}: the card widget's More has ${lines}`);
            await p.waitForTimeout(250);
            await p.screenshot({ path: shot(`redraw-offer-${width}-${scheme}`) });
            sent.length = 0;
            // By its words: the name a screen reader gets runs the glyph's inline box into the words around it.
            await sub.locator('[role="menuitem"]').filter({ hasText: "own look" }).click();
            // The Change drawer, about that widget, with the request in the box; nothing is sent until Send.
            await p.waitForFunction((asked: string) => (document.querySelector(".drawer textarea") as HTMLTextAreaElement | null)?.value === asked, ASKED, { timeout: 10_000 });
            const at = new URL(p.url()).hash;
            if (!/^#\/(app|run)\/offer-widget\?/.test(at) || !/[?&]change=1(&|$)/.test(at) || !/[?&]widget=count(&|$)/.test(at)) throw new Error(`${where}: the offer opened ${at}`);
            if (/own look|Redraw/.test(at)) throw new Error(`${where}: the request is in the address: ${at}`);
            await p.waitForTimeout(1500);
            if (await p.locator(".drawer .bubble.me").count()) throw new Error(`${where}: the drawer shows a conversation before Send`);
            const out = sent.filter((r) => /intake|build|widgets|home/.test(r));
            if (out.length) throw new Error(`${where}: taking the offer sent ${out.join(", ")}`);
            if (width === 1280 && scheme === "light") await p.screenshot({ path: shot("redraw-offer-drawer") });
          } finally {
            await ctx.close();
          }
        }
      }
      // Home is as it was: the widgets where they were, at their sizes.
      same("Own Widget's widgets on Home after the offers", await placed(), ["notes:small", "count:small"]);
      same("Home's order after the offers", [(await okJson("Home", ownerApi("/home"))).layout.map((e: any) => e.key ?? e.id ?? e.name).join()], [before]);
      // A card widget that couldn't refresh: More holds the offer, then Ask builder to fix this….
      if ((await api("/api/capabilities/offer-widget/invoke", "POST", { operation: "add", input: { text: "!fail" } })) !== 200) throw new Error("adding the note that breaks the card widget failed");
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      await ctx.addCookies(await page.context().cookies());
      const p = await ctx.newPage();
      try {
        await p.goto(`${web}/#/`);
        await p.locator(`${card} .jw-stale-note:not([hidden])`).waitFor({ timeout: 20_000 });
        await p.locator(card).click({ button: "right" });
        const menu = p.locator(".menu.context").first();
        await menu.waitFor();
        await menu.getByRole("menuitem", { name: "More", exact: true }).click();
        const sub = p.locator(".menu.context.sub");
        await sub.locator('[role="menuitem"]').first().waitFor();
        same("a card widget's More after a failed refresh", await menuTexts(sub), [OFFER, "Ask builder to fix this…"]);
      } finally {
        await ctx.close();
      }
    } finally {
      const gone = await api("/api/capabilities/offer-widget", "DELETE", { confirm: "offer-widget" });
      if (gone !== 200) throw new Error(`deleting Offer Widget: ${gone}`);
    }
  });

  await step("a tap on a part of a widget its tool draws runs an operation, opens the tool's screen at a place or shows a hidden part, on a desktop and a phone; the tapped part dims at once and the widget takes no other tap meanwhile; a part that was shown stays shown when the widget redraws; a destructive one asks first; Edit Home, a preview and a view that has changed take none (#266)", async () => {
    const installed = await sv.admin("install", { name: "Widget Taps", purpose: "Taps", dir: join(FIX, "widget-taps"), wait: true });
    if (installed.status !== "promoted") throw new Error(installed.log?.join("\n"));
    const api = (path: string, method: string, body: unknown) => page.evaluate(([path, method, body]: string[]) => fetch(path, { method, headers: { "x-hewn-ui": "1", "content-type": "application/json" }, body }).then((r) => r.status), [path, method, JSON.stringify(body)]);
    const run = (operation: string, input: unknown = {}) =>
      page.evaluate(
        ([operation, input]: string[]) =>
          fetch("/api/capabilities/widget-taps/invoke", { method: "POST", headers: { "x-hewn-ui": "1", "content-type": "application/json" }, body: JSON.stringify({ operation, input: JSON.parse(input) }) }).then(async (r) => (r.ok ? (await r.json()).result : Promise.reject(new Error(`${operation}: ${r.status}`)))),
        [operation, JSON.stringify(input)],
      );
    try {
      for (const size of ["large", "small"]) if ((await api("/api/home/widgets", "POST", { id: "widget-taps", widget: "list", size })) !== 200) throw new Error(`placing the list at ${size} failed`);
      for (const [width, scheme] of [[1280, "light"], [390, "dark"]] as const) {
        // The list each screen starts with: what the screen before left is ticked and cleared, then three items.
        for (const item of (await run("widget_list")).items as { id: number; done: boolean }[]) if (!item.done) await run("toggle", { id: item.id });
        await run("clear_done");
        for (const name of ["Water the fern", "Call the plumber", "Post the letter"]) await run("add", { name });
        const phone = width < 640;
        const ctx = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: scheme, ...(phone ? { isMobile: true, hasTouch: true } : {}) });
        await ctx.addCookies(await page.context().cookies());
        const p = await ctx.newPage();
        const where = `at ${width} px`;
        // Every press the page sends, and a way to slow one down so its wait can be looked at.
        const presses: string[] = [];
        let slow = 0;
        await p.route("**/api/home/widgets/*/press", async (route: any) => {
          presses.push(route.request().postData() ?? "");
          if (slow) await new Promise((r) => setTimeout(r, slow));
          await route.continue();
        });
        try {
          await p.goto(`${web}/#/`);
          const big = p.locator('.tile-widget.w-large[aria-label="List, Widget Taps widget"]');
          const little = p.locator('.tile-widget.w-small[aria-label="List, Widget Taps widget"]');
          const button = (name: string, tile = big) => tile.getByRole("button", { name, exact: true });
          const press = (name: string, tile = big) => (phone ? button(name, tile).tap() : button(name, tile).click());
          const inFrame = async <T>(fn: () => T, tile = big): Promise<T> => (await (await tile.locator("iframe").elementHandle())!.contentFrame())!.evaluate(fn);
          const rows = () => inFrame(() => [...document.querySelectorAll("#w li")].map((li) => `${li.className ? "✓" : "○"} ${li.querySelector(".name")!.textContent}`).join(", "));
          // The list as this screen starts with it (Home may first show the drawing it had).
          await button("Tick Call the plumber").waitFor({ timeout: 20_000 });
          // Hewn's own buttons, one over each tap target, named by the target's words; the frame itself takes no tap.
          const seen = await big.locator(".jw-own > .jw-tap").evaluateAll((all: HTMLElement[]) => {
            const tile = all[0].parentElement!.getBoundingClientRect();
            return all.map((b) => {
              const r = b.getBoundingClientRect();
              return { name: b.getAttribute("aria-label"), w: Math.round(r.width), h: Math.round(r.height), inside: r.left >= tile.left && r.top >= tile.top && r.right <= tile.right + 0.5 && r.bottom <= tile.bottom + 0.5 };
            });
          });
          const names = ["Tick Water the fern", "Water the fern", "Tick Call the plumber", "Call the plumber", "Tick Post the letter", "Post the letter", "About", "Clear ticked"];
          if (seen.map((b: { name: string }) => b.name).join() !== names.join()) throw new Error(`${where}: the list's buttons are ${JSON.stringify(seen)}`);
          const off = seen.filter((b: { w: number; h: number; inside: boolean }) => b.w < 36 || b.h < 36 || !b.inside);
          if (off.length) throw new Error(`${where}: a button is under 36 px or outside its tile: ${JSON.stringify(off)}`);
          if ((await big.locator(".jw-own > iframe").evaluate((f: Element) => getComputedStyle(f).pointerEvents)) !== "none") throw new Error(`${where}: the frame takes taps itself`);
          // The small size offers the tick alone.
          await button("Tick Water the fern", little).waitFor({ timeout: 10_000 });
          if ((await little.locator(".jw-own > .jw-tap").evaluateAll((all: Element[]) => all.map((b) => b.getAttribute("aria-label")).join())) !== "Tick Water the fern") throw new Error(`${where}: the small list's buttons are wrong`);

          // Run: the tapped part dims at once, the line comes after half a second, no other tap is taken, and the widget
          // comes back redrawn. The page sent the tap's id and nothing else; the tile didn't open.
          slow = 2000;
          await press("Tick Call the plumber");
          await big.locator('.jw-own > .jw-tap[aria-busy="true"][aria-label="Tick Call the plumber"]').waitFor({ timeout: 400 });
          if (await big.locator(".jw-own.busy").count()) throw new Error(`${where}: the tile's line shows before half a second`);
          await press("Tick Post the letter");
          await press("About");
          await big.locator(".jw-own.busy").waitFor({ timeout: 1200 });
          // The line is the tile's top edge, from its left side to its right one: it follows the tile's corners
          // (a top border only, at the tile's own radius). It lies over the whole tile and takes no pointer, so
          // one of Hewn's buttons under it is still what a tap there reaches.
          const line = await big.locator(".jw-own.busy").evaluate((el: Element) => {
            const s = getComputedStyle(el, "::after");
            const under = el.querySelector('.jw-tap[aria-label="Clear ticked"]')!.getBoundingClientRect();
            return {
              sides: [s.left, s.right, s.top, s.bottom].join(),
              borders: [s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth, s.borderLeftWidth].join(),
              radius: s.borderTopLeftRadius === getComputedStyle(el).borderTopLeftRadius && parseFloat(s.borderTopLeftRadius) > 0,
              pointer: s.pointerEvents,
              reached: document.elementFromPoint(under.left + under.width / 2, under.top + under.height / 2)?.getAttribute("aria-label"),
            };
          });
          if (JSON.stringify(line) !== JSON.stringify({ sides: "0px,0px,0px,0px", borders: "2px,0px,0px,0px", radius: true, pointer: "none", reached: "Clear ticked" })) throw new Error(`${where}: the busy line is ${JSON.stringify(line)}`);
          await p.screenshot({ path: shot(`widget-taps-busy-${width}-${scheme}`) });
          // The frame drawing again while the tap runs (here as when the theme changes) puts new buttons over it: the
          // tapped part's new one is still dim, and none is once the tap is done.
          const dimmed = await big.locator('.jw-own > .jw-tap[aria-label="Tick Call the plumber"]').elementHandle();
          await p.evaluate(() => dispatchEvent(new Event("hewn:theme")));
          await p.waitForFunction((b: Element) => !b.isConnected, dimmed, { timeout: 1000 });
          if (!(await big.locator('.jw-own > .jw-tap[aria-busy="true"][aria-label="Tick Call the plumber"]').count())) throw new Error(`${where}: a redraw while the tap ran took the dim off the tapped part`);
          await p.waitForFunction(() => !document.querySelector(".tile-widget.w-large .jw-own.busy, .tile-widget.w-large .jw-tap[aria-busy]"), null, { timeout: 10_000 });
          slow = 0;
          if ((await rows()) !== "○ Water the fern, ✓ Call the plumber, ○ Post the letter") throw new Error(`${where}: after a tick the list is ${await rows()}`);
          if (presses.length !== 1 || !/^\{"tap":"\d+\.[0-9a-f]{8}"\}$/.test(presses[0])) throw new Error(`${where}: the page sent ${JSON.stringify(presses)}`);
          if (await inFrame(() => !document.getElementById("about")!.hidden)) throw new Error(`${where}: a tap went through while another ran`);
          if (new URL(p.url()).hash !== "#/") throw new Error(`${where}: a tick opened ${p.url()}`);

          // Show: a hidden part of the widget, with no call.
          await press("About");
          await p.waitForFunction(() => true);
          for (let i = 0; i < 40 && (await inFrame(() => document.getElementById("about")!.hidden)); i++) await p.waitForTimeout(50);
          if (await inFrame(() => document.getElementById("about")!.hidden)) throw new Error(`${where}: About showed nothing`);
          if (presses.length !== 1) throw new Error(`${where}: showing a part sent a call`);
          // The part stays shown when the widget is drawn again (here: the screen goes to the other of light and dark,
          // and back), and the next tap on About hides it.
          for (const now of [scheme === "dark" ? "light" : "dark", scheme]) {
            await p.emulateMedia({ colorScheme: now });
            for (let i = 0; i < 100 && (await inFrame(() => document.documentElement.dataset.theme)) !== now; i++) await p.waitForTimeout(50);
            if ((await inFrame(() => document.documentElement.dataset.theme)) !== now) throw new Error(`${where}: the widget didn't redraw in ${now}`);
            if (await inFrame(() => document.getElementById("about")!.hidden)) throw new Error(`${where}: a redraw (to ${now}) hid the part About had shown`);
          }
          await press("About");
          for (let i = 0; i < 40 && !(await inFrame(() => document.getElementById("about")!.hidden)); i++) await p.waitForTimeout(50);
          if (!(await inFrame(() => document.getElementById("about")!.hidden))) throw new Error(`${where}: a second tap on About didn't hide the part`);
          if (presses.length !== 1) throw new Error(`${where}: hiding a part sent a call`);

          // A destructive operation asks first, in the target's own words; Cancel runs nothing.
          await press("Clear ticked");
          const ask = p.locator("dialog[open]");
          await ask.getByRole("heading", { name: "Clear ticked?" }).waitFor();
          // While the owner is asked nothing runs: the target isn't dimmed, and no line comes after half a second.
          await p.waitForTimeout(700);
          if (await big.locator(".jw-own.busy, .jw-own > .jw-tap[aria-busy]").count()) throw new Error(`${where}: the widget shows a call running while its confirm dialog waits`);
          await ask.getByRole("button", { name: "Cancel" }).click();
          await p.waitForTimeout(300);
          if ((await rows()).split(", ").length !== 3) throw new Error(`${where}: Cancel cleared the list`);
          await press("Clear ticked");
          await p.locator("dialog[open]").getByRole("button", { name: "Clear ticked" }).click();
          for (let i = 0; i < 100 && (await rows()).split(", ").length !== 2; i++) await p.waitForTimeout(50);
          if ((await rows()) !== "○ Water the fern, ○ Post the letter") throw new Error(`${where}: after the clear the list is ${await rows()}`);
          if (!(await inFrame(() => document.getElementById("about")!.hidden))) throw new Error(`${where}: a redraw showed the part About had hidden again`);

          // The keyboard: a button takes the focus, Enter runs it, and the focus stays on that place after the redraw.
          if (!phone) {
            await button("Tick Water the fern").focus();
            await p.keyboard.press("Enter");
            for (let i = 0; i < 100 && !(await rows()).startsWith("✓ Water the fern"); i++) await p.waitForTimeout(50);
            await p.waitForTimeout(200);
            const held = await p.evaluate(() => `${document.activeElement?.className} ${document.activeElement?.getAttribute("aria-label")}`);
            if (held !== "jw-tap Tick Water the fern") throw new Error(`after Enter on a tick the focus is on ${held}`);
            if (new URL(p.url()).hash !== "#/") throw new Error(`Enter on a tick opened ${p.url()}`);
            await p.screenshot({ path: shot(`widget-taps-focus-${width}-${scheme}`) });
            // A part shown above the focused button moves the buttons after it along: the focus stays on the same
            // tap's button (About), not on the one that now stands in its place (the shown part's own).
            await button("About").focus();
            await p.keyboard.press("Enter");
            await button("A tick runs toggle. Open the list").waitFor({ timeout: 10_000 });
            await p.waitForTimeout(200);
            const kept = await p.evaluate(() => document.activeElement?.getAttribute("aria-label"));
            if (kept !== "About") throw new Error(`after Enter on About, which showed a part above it, the focus is on ${kept}`);
            await p.keyboard.press("Enter");
            await button("A tick runs toggle. Open the list").waitFor({ state: "detached", timeout: 10_000 });
            // A tap holds the widget until the frame has drawn what came back. With the frame's answer to that draw
            // held back, a second tap isn't taken; let go, the widget takes taps again. The hold is a listener on the
            // page's window that comes before Home's (on the window itself, listeners run in the order they were
            // added), so it goes in before the page's scripts, and Home loads again.
            await p.addInitScript(() => {
              if (window !== window.top) return;
              const w = window as any;
              w.heldDrawn = [];
              w.holdDrawn = false;
              w.unnumbered = 0;
              addEventListener("message", (e: MessageEvent) => {
                if (!w.holdDrawn || e.data?.type !== "drawn") return;
                if (typeof e.data.n !== "number") return void w.unnumbered++;
                e.stopImmediatePropagation();
                w.heldDrawn.push(e);
              });
            });
            await p.reload();
            await button("Tick Post the letter").waitFor({ timeout: 20_000 });
            await p.evaluate(() => ((window as any).holdDrawn = true));
            const sentBefore = presses.length;
            await press("Tick Post the letter");
            await p.waitForFunction(() => (window as any).heldDrawn.length > 0, null, { timeout: 10_000 });
            // The tile resized meanwhile: the frame says "drawn" for its new size, with no number, which answers no draw.
            // (Its frame is in the tile's .widget-slot, drawn at the size's box and scaled to Home's columns: the slot is what resizes it.)
            await big.evaluate((el: HTMLElement) => {
              const slot = el.querySelector<HTMLElement>(".widget-slot") ?? el;
              slot.style.width = `${slot.offsetWidth - 24}px`;
            });
            await p.waitForFunction(() => (window as any).unnumbered > 0, null, { timeout: 5000 });
            await press("Tick Water the fern");
            await p.waitForTimeout(400);
            if (presses.length !== sentBefore + 1) throw new Error(`${where}: a second tap was taken before the frame had drawn the first one's answer (${presses.length - sentBefore} presses)`);
            await p.evaluate(() => {
              const w = window as any;
              w.holdDrawn = false;
              for (const e of w.heldDrawn.splice(0)) dispatchEvent(new MessageEvent("message", { data: e.data, source: e.source }));
            });
            await big.evaluate((el: HTMLElement) => el.style.removeProperty("width"));
            for (let i = 0; i < 100 && (await rows()) !== "✓ Water the fern, ✓ Post the letter"; i++) await p.waitForTimeout(50);
            if ((await rows()) !== "✓ Water the fern, ✓ Post the letter") throw new Error(`${where}: after the held drawing the list is ${await rows()}`);
            // Back as the next checks find it: the letter not ticked.
            await press("Tick Post the letter");
            for (let i = 0; i < 100 && (await rows()) !== "✓ Water the fern, ○ Post the letter"; i++) await p.waitForTimeout(50);
          }

          // Only a tap the widget's view shows now runs: an operation by name, or an id it lacks, is refused.
          const key = await p.evaluate(async () => ((await (await fetch("/api/home", { headers: { "x-hewn-ui": "1" } })).json()).layout as { type: string; key: string; size: string }[]).find((e) => e.type === "widget" && e.size === "large")!.key);
          const sent = (body: unknown) => p.evaluate(([key, body]: string[]) => fetch(`/api/home/widgets/${key}/press`, { method: "POST", headers: { "x-hewn-ui": "1", "content-type": "application/json" }, body }).then((r) => r.status), [key, JSON.stringify(body)]);
          if ((await sent({ operation: "clear_done@1", input: {} })) !== 409 || (await sent({ tap: "0.00000000" })) !== 409) throw new Error(`${where}: a tap the view doesn't declare wasn't refused`);

          // Edit Home: the tile is being moved, so its buttons take no tap and no tab stop. Done brings them back.
          if (!phone) {
            await p.locator("body").click({ position: { x: 5, y: 400 } });
            await p.keyboard.press("e");
            await p.locator(".home-grid.editing").waitFor();
            if (await big.locator(".jw-own > .jw-tap").evaluateAll((all: Element[]) => all.filter((b) => getComputedStyle(b).display !== "none").length)) throw new Error("in Edit Home a widget's buttons still show");
            await p.getByRole("button", { name: "Done" }).click();
            await button("Clear ticked").waitFor({ timeout: 10_000 });
          }

          // Open: the tool's screen, at the place the tap names.
          await press("Post the letter");
          await p.waitForURL(/#\/app\/widget-taps\?at=item-\d+$/, { timeout: 10_000 });
          await p.frameLocator("iframe.app-frame").locator("#at", { hasText: /^item-\d+$/ }).waitFor({ timeout: 10_000 });

          // A preview (the tool's page) draws the widget, and takes no tap.
          await p.goto(`${web}/#/c/widget-taps`);
          const preview = p.locator(".widget-preview .jw-own:not(.loading) > iframe:not([hidden])").first();
          await preview.waitFor({ timeout: 15_000 });
          const drawn = await (await (await preview.elementHandle())!.contentFrame())!.evaluate(() => document.querySelectorAll("#w [data-tap]").length);
          if (!drawn) throw new Error(`${where}: the preview isn't the list with its tap targets`);
          await p.waitForTimeout(300);
          if (await p.locator(".widget-preview .jw-tap").count()) throw new Error(`${where}: a preview has buttons`);
        } finally {
          await ctx.close();
        }
      }
    } finally {
      const gone = await api("/api/capabilities/widget-taps", "DELETE", { confirm: "widget-taps" });
      if (gone !== 200) throw new Error(`deleting Widget Taps: ${gone}`);
    }
  });

  await step("a widget's buttons on Home sit beside its tile's open action, not inside it, in Edit Home too; a screen reader is offered the open action by the tile's name and each button by its own; Tab reaches the open action, then the widget's buttons; Enter and Space open the tool, Space on a tap presses only that tap, and a tap that draws nothing holds no other; a widget that couldn't refresh keeps its mark and fix button beside the open action, and its tooltip opens nothing (#403)", async () => {
    const api = (path: string, method: string, body?: unknown) => page.evaluate(([path, method, body]: (string | undefined)[]) => fetch(path!, { method, headers: { "x-hewn-ui": "1", "content-type": "application/json" }, body }).then((r) => r.status), [path, method, body === undefined ? undefined : JSON.stringify(body)]);
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await ctx.addCookies(await page.context().cookies());
    const p = await ctx.newPage();
    // The fixtures' copies this step installed, deleted at its end whatever happens.
    const made: string[] = [];
    let passed = false;
    try {
      // A copy of the taps fixture under an id of its own: the one the step before deleted is kept, with its data.
      const dir = join(root, "tile-taps");
      cpSync(join(FIX, "widget-taps"), dir, { recursive: true });
      writeFileSync(join(dir, "app.json"), readFileSync(join(dir, "app.json"), "utf8").replace('"id": "widget-taps"', '"id": "tile-taps"'));
      // The copy's list can't refresh once an item named "!fail" is on it (the end of the step).
      const src = join(dir, "src", "index.ts");
      const failing = readFileSync(src, "utf8").replace("    const all = items(db);\n    const left", `    const all = items(db);\n    if (all.some((i) => i.name === "!fail")) throw new Error("the list can't be read");\n    const left`);
      if (!failing.includes('"!fail"')) throw new Error("the taps fixture's widget operation moved: change this step with it");
      writeFileSync(src, failing);
      made.push("tile-taps");
      const installed = await sv.admin("install", { name: "Widget Taps", purpose: "Taps", id: "tile-taps", dir, wait: true });
      if (installed.status !== "promoted") throw new Error(installed.log?.join("\n"));
      // And a card widget with a button of its own, from a copy of the counter fixture (earlier steps delete theirs).
      const counterDir = join(root, "tile-counter");
      cpSync(join(FIX, "widget-counter"), counterDir, { recursive: true });
      writeFileSync(join(counterDir, "app.json"), readFileSync(join(counterDir, "app.json"), "utf8").replace('"id": "widget-counter"', '"id": "tile-counter"').replace('"name": "Widget Counter"', '"name": "Tile Counter"'));
      made.push("tile-counter");
      const counted = await sv.admin("install", { name: "Tile Counter", purpose: "Counts", id: "tile-counter", dir: counterDir, wait: true });
      if (counted.status !== "promoted") throw new Error(counted.log?.join("\n"));
      // And a copy of the list's copy that fails from its first drawing: with no drawing to keep, Hewn's own card says it
      // can't be drawn (Hewn keeps a widget's last drawing for every place it's on, so the list above keeps one).
      const brokenDir = join(root, "tile-broken");
      cpSync(dir, brokenDir, { recursive: true });
      writeFileSync(join(brokenDir, "app.json"), readFileSync(join(brokenDir, "app.json"), "utf8").replace('"id": "tile-taps"', '"id": "tile-broken"').replace('"name": "Widget Taps"', '"name": "Broken Taps"'));
      made.push("tile-broken");
      const brokenIn = await sv.admin("install", { name: "Broken Taps", purpose: "Fails", id: "tile-broken", dir: brokenDir, wait: true });
      if (brokenIn.status !== "promoted") throw new Error(brokenIn.log?.join("\n"));
      if ((await api("/api/capabilities/tile-taps/invoke", "POST", { operation: "add", input: { name: "Water the fern" } })) !== 200) throw new Error("adding an item to the list failed");
      // A card widget with a button of its own and a drawing with parts that take a tap.
      if ((await api("/api/home/widgets", "POST", { id: "tile-taps", widget: "list", size: "large" })) !== 200) throw new Error("placing the list failed");
      if ((await api("/api/home/widgets", "POST", { id: "tile-counter", widget: "count", size: "medium" })) !== 200) throw new Error("placing the counter failed");
      // Every control in Home's grid that sits inside a button, a link, or an element with the button role.
      const nested = () =>
        p.evaluate(() =>
          [...document.querySelectorAll(".home-grid :is(button, a[href], input, select, textarea, [role=button], [tabindex]:not([tabindex='-1']))")].flatMap((el) => {
            const around = el.parentElement?.closest("button, a[href], [role=button]");
            return around ? [`${el.tagName.toLowerCase()} "${el.getAttribute("aria-label") ?? el.textContent?.trim()}" inside ${around.tagName.toLowerCase()} "${around.getAttribute("aria-label")}"`] : [];
          }),
        );
      await p.goto(`${web}/#/`);
      const list = p.locator('.tile-widget[aria-label="List, Widget Taps widget"]');
      const counter = p.locator('.tile-widget[aria-label="Count, Tile Counter widget"]');
      await list.locator(".jw-tap").first().waitFor({ timeout: 20_000 });
      await counter.locator(".jw-buttons button").first().waitFor({ timeout: 20_000 });
      const inside = await nested();
      if (inside.length) throw new Error(`on Home, controls inside a button: ${inside.join("; ")}`);
      // What a screen reader is offered: the tile as a group by its name, its open action by the same name, and each
      // of the widget's buttons by its own.
      const tree = await list.ariaSnapshot();
      for (const line of ['group "List, Widget Taps widget"', 'button "List, Widget Taps widget"', 'button "Tick Water the fern"', 'button "Clear ticked"']) if (!tree.includes(line)) throw new Error(`a screen reader isn't offered ${line}:\n${tree}`);
      // The keyboard: the open action first, then the widget's buttons; Space on a tap presses only that tap. (The open
      // action is focused itself: the tile hands Home's own focus() to it, which a test's focus doesn't go through.)
      await list.locator(":scope > .tile-open").focus();
      const at = () => p.evaluate(() => ({ cls: document.activeElement?.className, name: document.activeElement?.getAttribute("aria-label"), tile: document.activeElement?.closest(".tile-widget")?.getAttribute("aria-label") }));
      const open = await at();
      if (open.cls !== "tile-open" || open.name !== "List, Widget Taps widget") throw new Error(`the tile's focus is on ${JSON.stringify(open)}`);
      await p.keyboard.press("Tab");
      const next = await at();
      if (next.cls !== "jw-tap" || next.tile !== "List, Widget Taps widget") throw new Error(`Tab from the tile's open action goes to ${JSON.stringify(next)}`);
      // What a focused tile looks like: a widget's button, then (Shift+Tab) the tile's open action, light and dark.
      for (const scheme of ["light", "dark"] as const) {
        await p.emulateMedia({ colorScheme: scheme });
        await p.waitForTimeout(300);
        await p.screenshot({ path: shot(`tile-open-focus-tap-${scheme}`) });
        await p.keyboard.press("Shift+Tab");
        await p.waitForTimeout(150);
        await p.screenshot({ path: shot(`tile-open-focus-tile-${scheme}`) });
        await p.keyboard.press("Tab");
      }
      await p.emulateMedia({ colorScheme: "light" });
      const pressed = p.waitForRequest("**/api/home/widgets/*/press", { timeout: 10_000 });
      await list.getByRole("button", { name: "Tick Water the fern", exact: true }).focus();
      await p.keyboard.press(" ");
      await pressed;
      await p.waitForTimeout(500);
      if (new URL(p.url()).hash !== "#/") throw new Error(`Space on a tap opened ${p.url()}`);
      // A tap whose answer draws nothing (no view comes back) doesn't hold the next tap: it ends with its answer, not
      // after the 3 s a frame that never draws is given.
      let blank = true;
      await p.route("**/api/home/widgets/*/press", async (route: any) => {
        const answer = await sendOn(route);
        if (!blank) return route.fulfill({ response: answer });
        blank = false;
        await route.fulfill({ response: answer, json: { ...(await answer.json()), view: null } });
      });
      const drewNothing = p.waitForResponse("**/api/home/widgets/*/press", { timeout: 10_000 });
      await list.locator(".jw-tap").first().focus();
      await p.keyboard.press(" ");
      await drewNothing;
      await p.waitForTimeout(300);
      const nextPress = p.waitForRequest("**/api/home/widgets/*/press", { timeout: 2000 }).then(() => true, () => false);
      await list.locator(".jw-tap").first().focus();
      await p.keyboard.press(" ");
      if (!(await nextPress)) throw new Error("a tap whose answer drew nothing held the next tap: no press within 2 s");
      await p.waitForTimeout(500);
      await p.unroute("**/api/home/widgets/*/press");
      // A pointer's press outside the widget's buttons opens the tool, as before.
      await counter.locator(".jw-title").click();
      await p.waitForFunction(() => location.hash !== "#/", null, { timeout: 10_000 });
      for (const key of ["Enter", " "]) {
        await p.goto(`${web}/#/`);
        await list.locator(".jw-tap").first().waitFor({ timeout: 20_000 });
        if (key === " ") {
          // Pressed, the open action takes no button's press shrink, which would shrink the whole tile's ring. The
          // browser is told it is pressed (a held key's :active isn't sure to have come by the time it's read), and a
          // widget's own button, told the same, shows that the press shrink is there to take.
          await counter.locator(".jw-buttons button").first().waitFor({ timeout: 20_000 });
          const cdp = await ctx.newCDPSession(p);
          try {
            await cdp.send("DOM.enable");
            await cdp.send("CSS.enable");
            // A widget that redraws between finding the node and pressing it leaves the node's id stale ("Could not
            // find node with given id"): Home is let settle first, and each try finds the node again just before.
            await p.waitForFunction(() => !document.getAnimations().length);
            const pressedOne = async (selector: string) => {
              for (let tries = 1; ; tries++) {
                try {
                  const { root: doc } = await cdp.send("DOM.getDocument");
                  const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: doc.nodeId, selector });
                  await cdp.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: ["active"] });
                  const transform = await p.evaluate((sel: string) => getComputedStyle(document.querySelector(sel)!).transform, selector);
                  await cdp.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: [] });
                  return transform;
                } catch (e) {
                  if (tries >= 5 || !/Could not find node|No node with given id/.test(String(e))) throw e;
                  await p.waitForTimeout(200);
                }
              }
            };
            const pressed: string[] = [];
            for (const selector of ['.tile-widget[aria-label="List, Widget Taps widget"] > .tile-open', '.tile-widget[aria-label="Count, Tile Counter widget"] .jw-buttons button']) pressed.push(await pressedOne(selector));
            if (pressed[0] !== "none" || pressed[1] === "none") throw new Error(`pressed, the tile's open action is ${pressed[0]} and a widget's button ${pressed[1]}`);
          } finally {
            await cdp.detach();
          }
        }
        await list.locator(":scope > .tile-open").focus();
        await p.keyboard.press(key);
        await p.waitForFunction(() => location.hash !== "#/", null, { timeout: 10_000 }).catch(() => {
          throw new Error(`${key === " " ? "Space" : key} on the tile's open action didn't open the tool`);
        });
      }
      // Edit Home: the × and the size tag sit beside the open action too.
      await p.goto(`${web}/#/`);
      await list.locator(".jw-tap").first().waitFor({ timeout: 20_000 });
      // Back from the tool, Home may draw itself once more as it settles, which leaves Edit Home: E again then.
      await p.locator("main.home:not([aria-busy]) .home-grid").waitFor();
      for (let i = 0; i < 5 && !(await p.locator(".home-grid.editing").count()); i++) {
        await p.keyboard.press("e");
        await p.waitForTimeout(600);
      }
      await p.locator(".home-grid.editing .tile-widget .edit-x").first().waitFor({ timeout: 5000 });
      const editing = await nested();
      if (editing.length) throw new Error(`in Edit Home, controls inside a button: ${editing.join("; ")}`);
      await p.screenshot({ path: shot("tile-open-edit-home") });
      // A widget that couldn't refresh: the list fails once "!fail" is on it. The list on Home keeps its drawing, with a
      // mark under it; Broken Taps' list, which never drew, has nothing to show, so Hewn's own card says it can't be
      // drawn, with a button that asks the builder to fix it. Both sit beside the open action too.
      for (const id of ["tile-taps", "tile-broken"]) if ((await api(`/api/capabilities/${id}/invoke`, "POST", { operation: "add", input: { name: "!fail" } })) !== 200) throw new Error(`adding the item that breaks ${id}'s list failed`);
      if ((await api("/api/home/widgets", "POST", { id: "tile-broken", widget: "list", size: "small" })) !== 200) throw new Error("placing Broken Taps' list failed");
      // Loaded again (out of Edit Home too): the address is the same, so a goto wouldn't load it.
      await p.reload();
      // What Home shows, for a wait that runs out.
      const tiles = () =>
        p.evaluate(() =>
          JSON.stringify([...document.querySelectorAll(".home-grid .tile-widget")].map((t) => ({ cls: t.className, label: t.getAttribute("aria-label"), mark: !t.querySelector(".tile-mark")?.hasAttribute("hidden"), text: (t as HTMLElement).innerText.replace(/\s+/g, " ").slice(0, 80) }))),
        );
      const mark = list.locator(".tile-mark:not([hidden])");
      await mark.waitFor({ timeout: 20_000 }).catch(async () => {
        throw new Error(`the list that couldn't refresh shows no mark: ${await tiles()}`);
      });
      const broken = p.locator('.tile-widget[aria-label="List, Broken Taps widget"]');
      const fix = broken.getByRole("button", { name: "Ask builder to fix this" });
      await fix.waitFor({ timeout: 20_000 }).catch(async () => {
        throw new Error(`Broken Taps' list shows no "Ask builder to fix this": ${await tiles()}`);
      });
      const failed = await nested();
      if (failed.length) throw new Error(`with a widget that couldn't refresh, controls inside a button: ${failed.join("; ")}`);
      const brokenTree = await broken.ariaSnapshot();
      for (const line of ['group "List, Broken Taps widget"', 'button "List, Broken Taps widget"', 'button "Ask builder to fix this"']) if (!brokenTree.includes(line)) throw new Error(`a screen reader isn't offered ${line} on the card that can't be drawn:\n${brokenTree}`);
      await p.screenshot({ path: shot("tile-open-failed") });
      // The mark's tooltip is in the tile, but its words are no way into the tool: a click on them opens nothing.
      const m = (await mark.boundingBox())!;
      await p.mouse.move(m.x + m.width / 2, m.y + m.height / 2, { steps: 4 });
      await p.waitForFunction((el: Element) => getComputedStyle(el.nextElementSibling!).opacity === "1", await mark.elementHandle(), { timeout: 3000 });
      const tip = await mark.evaluate((el: Element) => {
        const r = el.nextElementSibling!.getBoundingClientRect();
        return { x: r.x + Math.min(20, r.width / 2), y: r.y + r.height / 2 };
      });
      await p.mouse.move(tip.x, tip.y, { steps: 6 });
      await p.mouse.click(tip.x, tip.y);
      await p.waitForTimeout(800);
      if (new URL(p.url()).hash !== "#/") throw new Error(`a click on the mark's tooltip opened ${p.url()}`);
      // The card's button asks the builder: the Change drawer opens with the failure in its box.
      await fix.click();
      await p.waitForFunction(() => /Fix it so this works/.test((document.querySelector(".drawer textarea") as HTMLTextAreaElement | null)?.value ?? ""), null, { timeout: 10_000 });
      passed = true;
    } finally {
      await ctx.close();
      // Every copy is deleted, and what couldn't be is said once at the end: a throw here would hide the step's own error.
      const left: string[] = [];
      for (const id of made) {
        const gone = await api(`/api/capabilities/${id}`, "DELETE", { confirm: id }).catch((e: Error) => e.message);
        // 404: an install that didn't get as far as a tool left nothing to delete.
        if (gone !== 200 && gone !== 404) left.push(`${id}: ${gone}`);
      }
      if (left.length) {
        const said = `deleting the fixtures' copies: ${left.join("; ")}`;
        if (passed) throw new Error(said);
        console.error(said);
      }
    }
  });

  await step("a widget its tool draws shows in an agent's chat (a stand-in chat client): its largest size unless the agent names one, in light and dark, wide and narrow; the model's side has no markup; a tap runs as the chat's agent and a destructive one waits for the owner; nothing its tool wrote runs or loads (#267)", async () => {
    // The tools this step installs, deleted at its end whatever happens.
    const made: string[] = [];
    let passed = false;
    try {
      const dir = mkdtempSync(join(tmpdir(), "hewn-e2e-chat-taps-"));
      cpSync(join(FIX, "widget-taps"), dir, { recursive: true });
      editJson(join(dir, "app.json"), (m) => Object.assign(m, { id: "chat-taps", name: "Chat Taps" }));
      made.push("chat-taps");
      const installed = await sv.admin("install", { name: "Chat Taps", purpose: "Taps in a chat", dir, wait: true });
      rmSync(dir, { recursive: true, force: true });
      if (installed.status !== "promoted") throw new Error(installed.log?.join("\n"));
      // The owner's own calls, through the owner's page.
      const ownerCall = (capabilityId: string, operation: string, input: unknown = {}) =>
        page.evaluate(
          ([capabilityId, operation, input]: string[]) =>
            fetch(`/api/capabilities/${capabilityId}/invoke`, { method: "POST", headers: { "x-hewn-ui": "1", "content-type": "application/json" }, body: JSON.stringify({ operation, input: JSON.parse(input) }) }).then(async (r) => (r.ok ? (await r.json()).result : Promise.reject(new Error(`${operation}: ${r.status}`)))),
          [capabilityId, operation, JSON.stringify(input)],
        );
      const run = (operation: string, input: unknown = {}) => ownerCall("chat-taps", operation, input);
      // Hewn's Reading List (the shelf's, whose widget is its own drawing at all four sizes), with two books being read.
      const books = mkdtempSync(join(tmpdir(), "hewn-e2e-chat-books-"));
      cpSync(join(FIX, "../../seeds/reading-list"), books, { recursive: true });
      editJson(join(books, "app.json"), (m) => Object.assign(m, { id: "chat-books", name: "Chat Books" }));
      made.push("chat-books");
      const shelved = await sv.admin("install", { name: "Chat Books", purpose: "Books in a chat", dir: books, wait: true });
      rmSync(books, { recursive: true, force: true });
      if (shelved.status !== "promoted") throw new Error(shelved.log?.join("\n"));
      // Its covers' hosts allowed, as the owner's Allow does: until then it isn't ready, and a call is refused (409).
      await sv.admin("approve", { capabilityId: "chat-books" });
      for (const [title, author, pages, page] of [["Middlemarch", "George Eliot", 880, 308], ["The Left Hand of Darkness", "Ursula K. Le Guin", 304, 241]] as const) {
        await ownerCall("chat-books", "add_book", { title, author, pages, status: "reading" });
        const book = ((await ownerCall("chat-books", "list_books", { status: "reading" })).books as { bookId: string; title: string }[]).find((b) => b.title === title)!;
        await ownerCall("chat-books", "set_progress", { bookId: book.bookId, page });
      }
      // A tool with a card widget, to see one draw under the page's policy.
      const cards = mkdtempSync(join(tmpdir(), "hewn-e2e-chat-count-"));
      cpSync(join(FIX, "widget-counter"), cards, { recursive: true });
      editJson(join(cards, "app.json"), (m) => Object.assign(m, { id: "chat-count", name: "Chat Count" }));
      made.push("chat-count");
      const counted = await sv.admin("install", { name: "Chat Count", purpose: "A card in a chat", dir: cards, wait: true });
      rmSync(cards, { recursive: true, force: true });
      if (counted.status !== "promoted") throw new Error(counted.log?.join("\n"));
      const client = new Client({ name: "e2e", version: "0" });
      await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${await agentToken()}` } } }));
      // A stand-in for a chat client, as the MCP Apps extension describes one: Hewn's widget page in a sandboxed frame
      // with an origin of its own, under the extension's default policy, talking JSON-RPC over postMessage. The page's
      // tool calls go to Hewn as the chat's agent, as a real client sends them.
      const pageHtml = ((await client.readResource({ uri: "ui://hewn/widget" })).contents[0] as { text: string }).text;
      const DEFAULT_POLICY = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' data:; connect-src 'none'";
      const sent: { name: string; args: Record<string, unknown> }[] = [];
      let slow = 0;
      const hostileHtml = `<div id="h" onclick="window.pwned = 1"><script>window.pwned = 2</${"script"}><img id="far" src="http://outside.test/p.png" alt=""><img id="err" src="x" onerror="window.pwned = 3" alt=""><a id="out" href="http://outside.test/go">go</a><meta http-equiv="refresh" content="0;url=http://outside.test/"><form action="http://outside.test/post"><input name="q"><button>send</button></form><iframe src="http://outside.test/f"></iframe><svg viewBox="0 0 10 10"><a href="http://outside.test/svg"><rect width="2" height="2"/></a><circle cx="5" cy="5" r="4"/><image href="http://outside.test/i.png"/></svg><p id="kept" style="color: red; background: url(http://outside.test/x.png)">kept</p></div>`;
      const hostile = {
        content: [{ type: "text", text: "x" }],
        structuredContent: { capabilityId: "chat-taps", widget: "list", title: "List", size: "small", own: true, input: {}, view: { template: "text", text: "x" } },
        _meta: { "tools.hewn/widget": { html: hostileHtml, css: `@import url("http://outside.test/a.css"); #h { background: url(http://outside.test/bg.png); }`, taps: [] } },
      };
      // CSS that reaches for the page around the drawing: Hewn's box, icon, buttons and words, and the page's size.
      const reachCss = `
        .r { color: rgb(1, 2, 3); animation: spin 1s infinite; }
        .in { margin: 0; width: 60px; height: 40px; }
        .in { color: light-dark(rgb(4, 5, 6), rgb(7, 8, 9)); }
        [data-theme="dark"] .in { font-style: italic; }
        html, body, :root { background: rgb(255, 0, 0) !important; min-height: 3000px !important; }
        #w, .jw-own, .jw-own-hold { width: 900px !important; height: 900px !important; }
        .jw-mark, .jw-own-note, .jw-tap { display: none !important; }
        #w::after { content: "said by the tool"; }
        @scope (html) { body { background: rgb(255, 0, 0) !important; } .jw-mark { display: none !important; } }
        @media all { body { outline: 5px solid rgb(255, 0, 0) !important; } }
        @layer hewn { .jw-own { border-radius: 0 !important; } }
        @property --border { syntax: "<color>"; inherits: true; initial-value: rgb(255, 0, 0); }
        @font-face { font-family: "X"; src: local("Arial"); }
        @keyframes spin { to { opacity: .5; } }
        @keyframes ws-pulse { from { background: rgb(255, 0, 0); } }
        .jw-own-drawing { outline: 9px solid rgb(255, 0, 0) !important; }
        :scope { position: fixed !important; inset: -200px !important; padding: 200px !important; z-index: 2147483647 !important; background: rgb(0, 0, 255) !important; pointer-events: auto !important; }
        } body { background: rgb(255, 0, 0) !important; } .x {`;
      const reach = {
        content: [{ type: "text", text: "x" }],
        structuredContent: { capabilityId: "chat-taps", widget: "list", title: "List", size: "small", own: true, icon: { glyph: "check", color: "green" }, input: {}, view: { template: "text", text: "x" } },
        _meta: { "tools.hewn/widget": { html: `<div class="r"><p class="in" data-tap="0.0a1b2c3d">in</p><p id="more" hidden>more</p></div>`, css: reachCss, taps: [{ id: "0.0a1b2c3d", show: "more" }] } },
      };
      const chat = createServer(async (req, res) => {
        const url = new URL(req.url ?? "/", "http://x");
        if (url.pathname === "/view") return void res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": DEFAULT_POLICY }).end(pageHtml);
        if (url.pathname === "/canned/hostile" || url.pathname === "/canned/reach") return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(url.pathname.endsWith("reach") ? reach : hostile));
        if (url.pathname === "/call") {
          const { name, args } = JSON.parse(await new Promise<string>((ok) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => ok(b)); }));
          sent.push({ name, args });
          if (slow && name === "apps_invoke") await new Promise((r) => setTimeout(r, slow));
          const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 120_000 }).catch((e: Error) => ({ isError: true, content: [{ type: "text", text: JSON.stringify({ message: e.message }) }] }));
          return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(result));
        }
        const dark = url.searchParams.get("theme") === "dark";
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>A chat (stand-in)</title><body style="margin:0;padding:16px;background:${dark ? "#1f1f23" : "#f5f4f0"};color:${dark ? "#ddd" : "#222"};font:14px system-ui"><p style="margin:0 0 10px">Here is the widget:</p><div id="slot"></div><script>
          const q = new URLSearchParams(location.search);
          window.log = { sizes: [], calls: [], first: null, answered: 0 };
          const f = document.createElement("iframe");
          f.setAttribute("sandbox", "allow-scripts");
          f.style.cssText = "display:block;border:0;width:100%;height:40px";
          f.src = "/view";
          const send = (m) => f.contentWindow.postMessage({ jsonrpc: "2.0", ...m }, "*");
          const call = (name, args) => fetch("/call", { method: "POST", body: JSON.stringify({ name, args }) }).then((r) => r.json());
          addEventListener("message", async (e) => {
            if (e.source !== f.contentWindow) return;
            const m = e.data || {};
            if (m.method === "ui/initialize") return send({ id: m.id, result: { protocolVersion: "2026-01-26", hostInfo: { name: "stand-in", version: "0" }, hostCapabilities: {}, hostContext: q.get("theme") ? { theme: q.get("theme") } : {} } });
            if (m.method === "ui/notifications/initialized") {
              log.first = q.get("canned") ? await fetch("/canned/" + q.get("canned")).then((r) => r.json()) : await call("widgets_show", JSON.parse(q.get("show")));
              const pushed = { ...log.first };
              if (q.has("strip")) delete pushed._meta;
              return send({ method: "ui/notifications/tool-result", params: pushed });
            }
            if (m.method === "ui/notifications/size-changed") return void (log.sizes.push(m.params), (f.style.height = m.params.height + "px"));
            if (m.method === "tools/call") {
              log.calls.push(m.params.name);
              // refuse=<tool>: the client answers that call with an error, as one that refused it or gave up waiting.
              if (q.get("refuse") === m.params.name) return send({ id: m.id, error: { code: -32000, message: "The chat app refused the call." } });
              // race: before it answers the page's first widgets_show, a newer result (a card widget) comes in.
              if (q.has("race") && m.params.name === "widgets_show" && !log.raced) {
                log.raced = true;
                send({ method: "ui/notifications/tool-result", params: await call("widgets_show", { capabilityId: "chat-count", widget: "count" }) });
                await new Promise((r) => setTimeout(r, 300));
              }
              send({ id: m.id, result: await call(m.params.name, m.params.arguments) });
              log.answered++;
            }
          });
          document.getElementById("slot").append(f);
        </${"script"}>`);
      });
      await new Promise<void>((ok) => chat.listen(0, "127.0.0.1", ok));
      const chatUrl = `http://127.0.0.1:${(chat.address() as AddressInfo).port}/`;
      const MARKUP = /<(div|ul|li|span|p)\b|class=|data-tap|box-sizing/;
      try {
        for (const [width, theme] of [[900, "light"], [900, "dark"], [390, "light"], [390, "dark"]] as const) {
          const where = `in a chat ${width} px wide, ${theme}`;
          const ctx = await browser.newContext({ viewport: { width, height: 700 }, colorScheme: theme === "dark" ? "light" : "dark", ...(width < 640 ? { isMobile: true, hasTouch: true } : {}) });
          const p = await ctx.newPage();
          const outside: string[] = [];
          p.on("request", (r: any) => void (/outside\.test/.test(r.url()) && outside.push(r.url())));
          const open = async (query: string) => {
            await p.goto(`${chatUrl}?theme=${theme}&${query}`);
            return (await (await p.locator("iframe").elementHandle())!.contentFrame())!;
          };
          const shown = (args: Record<string, unknown>) => `show=${encodeURIComponent(JSON.stringify(args))}`;
          const first = () => p.evaluate(() => (window as any).log.first);
          const boxOf = (view: any) =>
            view.evaluate(() => {
              const box = document.querySelector("#w .jw-own")!.getBoundingClientRect();
              return { w: Math.round(box.width), h: Math.round(box.height), theme: document.documentElement.dataset.theme, scheme: getComputedStyle(document.querySelector("#w .jw-own")!).colorScheme, mark: !!document.querySelector("#w .jw-own > .app-icon.jw-mark"), origin: self.origin };
            });
          try {
            // No size named: its largest (Reading List offers all four). The chat client says light or dark, whatever the device prefers.
            let view = await open(shown({ capabilityId: "chat-books", widget: "nightstand" }));
            await view.locator("#w .jw-own .jw-own-drawing > hewn-theme > *").first().waitFor({ timeout: 15_000 });
            let r = await first();
            if (r.structuredContent.size !== "large" || r.structuredContent.own !== true) throw new Error(`${where}: with no size named, the chat got ${JSON.stringify([r.structuredContent.size, r.structuredContent.own])}`);
            if (MARKUP.test(JSON.stringify({ content: r.content, structuredContent: r.structuredContent }))) throw new Error(`${where}: the model's side of the result holds markup`);
            if (typeof r._meta?.["tools.hewn/widget"]?.html !== "string") throw new Error(`${where}: the drawing isn't in the result's _meta`);
            let box = await boxOf(view);
            if (JSON.stringify(box) !== JSON.stringify({ w: 338, h: 354, theme, scheme: theme, mark: true, origin: "null" })) throw new Error(`${where}: Reading List's widget is ${JSON.stringify(box)}`);
            await p.waitForTimeout(300);
            await p.screenshot({ path: shot(`widget-chat-${width}-${theme}`) });
            if (width === 390) {
              // A column under 338 px: the box keeps its size, and the page scrolls sideways to the rest.
              await p.evaluate(() => void ((document.querySelector("iframe") as HTMLIFrameElement).style.width = "300px"));
              await view.waitForFunction(() => innerWidth === 300);
              box = await boxOf(view);
              const scroll = await view.evaluate(() => { const s = document.scrollingElement!; return { w: s.scrollWidth, c: s.clientWidth }; });
              if (box.w !== 338 || box.h !== 354 || scroll.w <= scroll.c) throw new Error(`${where}, in a 300 px column: the box is ${box.w} × ${box.h} and the page ${JSON.stringify(scroll)}`);
              await p.screenshot({ path: shot(`widget-chat-300-${theme}`) });
              await view.evaluate(() => void (document.scrollingElement!.scrollLeft = 1e4));
              await p.waitForTimeout(200);
              await p.screenshot({ path: shot(`widget-chat-300-scrolled-${theme}`) });
              await p.evaluate(() => void ((document.querySelector("iframe") as HTMLIFrameElement).style.width = "100%"));
              await view.waitForFunction(() => innerWidth > 300);
            }
            // A size the agent names.
            view = await open(shown({ capabilityId: "chat-books", widget: "nightstand", size: "strip" }));
            await view.locator("#w .jw-own .jw-own-drawing > hewn-theme > *").first().waitFor({ timeout: 15_000 });
            box = await boxOf(view);
            if (box.w !== 158 || box.h !== 60) throw new Error(`${where}: a strip is ${box.w} × ${box.h}`);

            // The list, large: Hewn's buttons over its tap targets, none for a tap that opens the tool's screen.
            // The list each screen starts with: what the screen before left is ticked and cleared, then three items.
            for (const item of (await run("widget_list")).items as { id: number; done: boolean }[]) if (!item.done) await run("toggle", { id: item.id });
            await run("clear_done");
            for (const name of ["Water the fern", "Call the plumber", "Post the letter"]) await run("add", { name });
            const plumber = ((await run("widget_list")).items as { id: number; name: string }[]).find((i) => i.name === "Call the plumber")!.id;
            view = await open(shown({ capabilityId: "chat-taps", widget: "list", size: "large" }));
            const button = (name: string) => view.getByRole("button", { name, exact: true });
            const press = (name: string) => (width < 640 ? button(name).tap() : button(name).click());
            await button("Tick Call the plumber").waitFor({ timeout: 15_000 });
            const rows = () => view.evaluate(() => [...document.querySelectorAll("#w .jw-own-drawing li")].map((li) => `${li.className ? "✓" : "○"} ${li.querySelector(".name")!.textContent}`).join(", "));
            const names = await view.locator("#w .jw-own > .jw-tap").evaluateAll((all: Element[]) => all.map((b) => b.getAttribute("aria-label")).join());
            if (names !== "Tick Water the fern,Tick Call the plumber,Tick Post the letter,About,Clear ticked") throw new Error(`${where}: the list's buttons are ${names}`);
            if ((await view.evaluate(() => getComputedStyle(document.querySelector("#w .jw-own-drawing")!).pointerEvents)) !== "none") throw new Error(`${where}: the tool's drawing takes taps itself`);
            box = await boxOf(view);
            if (box.w !== 338 || box.h !== 354) throw new Error(`${where}: a large widget is ${box.w} × ${box.h}`);
            // The chat client's frame is as tall as the page said it is.
            const tall = await p.evaluate(() => [(window as any).log.sizes.at(-1)?.height, document.querySelector("iframe")!.getBoundingClientRect().height]);
            if (!(tall[0] >= 354) || tall[0] !== tall[1]) throw new Error(`${where}: the page said it is ${tall[0]} px tall, and its frame is ${tall[1]}`);

            // Run: the tapped part dims at once, no other tap is taken meanwhile, and the widget comes back redrawn. It
            // went through the chat client, as the chat's agent: apps_invoke with the layout's input, then widgets_show.
            sent.length = 0;
            slow = 1300;
            await press("Tick Call the plumber");
            await view.locator('#w .jw-own > .jw-tap[aria-busy="true"]').waitFor({ timeout: 2000 });
            await press("Tick Post the letter");
            await view.locator("#w .jw-own.busy").waitFor({ timeout: 2000 });
            if (width === 900) await p.screenshot({ path: shot(`widget-chat-busy-${theme}`) });
            await view.locator("#w .jw-own-drawing li.done").waitFor({ timeout: 10_000 });
            slow = 0;
            if ((await rows()) !== "○ Water the fern, ✓ Call the plumber, ○ Post the letter") throw new Error(`${where}: after the tap the list is ${await rows()}`);
            if (JSON.stringify(sent) !== JSON.stringify([{ name: "apps_invoke", args: { appId: "chat-taps", operation: "toggle", operationVersion: 1, input: { id: plumber } } }, { name: "widgets_show", args: { appId: "chat-taps", widget: "list", input: {}, size: "large" } }])) throw new Error(`${where}: a tap sent ${JSON.stringify(sent)}`);
            if (await view.locator('#w .jw-own.busy, #w .jw-tap[aria-busy="true"]').count()) throw new Error(`${where}: the widget is still busy after its tap`);

            // Show: a hidden part, with no call.
            sent.length = 0;
            await press("About");
            await view.locator("#w #about:not([hidden])").waitFor({ timeout: 3000 });
            if (sent.length) throw new Error(`${where}: showing a hidden part made a call: ${JSON.stringify(sent)}`);
            // What a show tap showed stays shown when a run tap draws the widget again.
            for (const done of [2, 1]) {
              await press("Tick Water the fern");
              await view.waitForFunction((n: number) => document.querySelectorAll("#w .jw-own-drawing li.done").length === n && !document.querySelector('#w .jw-tap[aria-busy="true"]'), done, { timeout: 10_000 });
              if (await view.locator("#w #about[hidden]").count()) throw new Error(`${where}: a run tap's redraw hid the part About showed`);
            }
            // From the keyboard, the redraw keeps the keyboard on the tapped button.
            if (width === 900) {
              await button("Tick Water the fern").focus();
              for (const done of [2, 1]) {
                await p.keyboard.press("Enter");
                await view.waitForFunction((n: number) => document.querySelectorAll("#w .jw-own-drawing li.done").length === n && !document.querySelector('#w .jw-tap[aria-busy="true"]'), done, { timeout: 10_000 });
                const on = await view.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName);
                if (on !== "Tick Water the fern") throw new Error(`${where}: after a run tap from the keyboard, the keyboard is on ${on}`);
              }
            }

            // A destructive one waits for the owner, in Hewn. Stopped there, the widget says so under its box and
            // nothing ran; allowed, it runs and the widget redraws.
            const decide = async (name: string) => {
              // Once Hewn has the call waiting, loaded afresh: the Inbox asks as a page loads, then every 15 s, and a hash
              // change alone waits for the next ask.
              for (let i = 0; ; i++) {
                const waiting = await page.evaluate(() =>
                  fetch("/api/inbox", { headers: { "x-hewn-ui": "1" } })
                    .then((r) => r.json())
                    .then((x: { needs: { kind: string }[] }) => x.needs.some((n) => n.kind === "confirmation")),
                );
                if (waiting) break;
                if (i >= 100) throw new Error(`${where}: the call never waited for the owner in Hewn's Inbox`);
                await page.waitForTimeout(100);
              }
              await page.goto(`${web}/#/accounts`);
              await page.reload();
              const banner = page.locator(".blocking-banner:not([hidden])", { hasText: "is waiting for you" });
              await banner.waitFor({ timeout: 20_000 });
              await banner.getByRole("button", { name: "Review" }).click();
              const sheet = page.locator("dialog[open]", { hasText: "wants to" });
              await sheet.waitFor();
              await sheet.getByRole("button", { name, exact: true }).click();
            };
            await press("Clear ticked");
            await view.locator('#w .jw-own > .jw-tap[aria-busy="true"]').waitFor({ timeout: 2000 });
            await decide("Stop");
            const note = view.locator("#w .jw-own-note:not([hidden])");
            await note.waitFor({ timeout: 10_000 });
            if ((await note.textContent()) !== "“Clear ticked” was blocked in Hewn.") throw new Error(`${where}: stopped by the owner, the widget says "${await note.textContent()}"`);
            // The line is Home's mark under a tile: the warn dot, then the words, 6 px under the box.
            const line = await note.evaluate((n: Element) => {
              const dot = n.querySelector(".dot.warn");
              const box = document.querySelector("#w .jw-own")!.getBoundingClientRect();
              return { dot: dot ? Math.round(dot.getBoundingClientRect().width) : 0, under: Math.round(n.getBoundingClientRect().top - box.bottom), sameColour: !!dot && getComputedStyle(dot).backgroundColor === getComputedStyle(n).color };
            });
            if (line.dot !== 8 || line.under !== 6 || !line.sameColour) throw new Error(`${where}: the line under the box isn't Home's mark: ${JSON.stringify(line)}`);
            if ((await rows()) !== "○ Water the fern, ✓ Call the plumber, ○ Post the letter") throw new Error(`${where}: a stopped call changed the list: ${await rows()}`);
            // The dim goes with the tap (the button's own short fade): nothing is left looking busy.
            await view
              .waitForFunction(() => [...document.querySelectorAll("#w .jw-own > .jw-tap")].every((b) => !b.hasAttribute("aria-busy") && getComputedStyle(b).backgroundColor === "rgba(0, 0, 0, 0)"), undefined, { timeout: 2000 })
              .catch(() => {
                throw new Error(`${where}: a stopped tap left a button looking busy`);
              });
            if (width === 900) await p.screenshot({ path: shot(`widget-chat-stopped-${theme}`) });
            await press("Clear ticked");
            await decide("Allow once");
            await view.locator("#w .jw-own-drawing li.done").waitFor({ state: "detached", timeout: 10_000 });
            if ((await rows()) !== "○ Water the fern, ○ Post the letter") throw new Error(`${where}: after Clear ticked the list is ${await rows()}`);
            if (await note.count()) throw new Error(`${where}: the line under the box stayed after a tap that ran`);

            // A chat client that keeps the result's _meta from the page: the words show as a card, then the page asks
            // for the widget itself and draws it.
            sent.length = 0;
            view = await open(`strip&${shown({ capabilityId: "chat-taps", widget: "list", size: "large" })}`);
            await view.locator("#w .jw-own .jw-own-drawing li").first().waitFor({ timeout: 15_000 });
            if (sent.map((c) => c.name).join() !== "widgets_show,widgets_show") throw new Error(`${where}: without _meta the page made ${sent.map((c) => c.name)}`);
            // And when a newer result comes in before the page's own call is answered, the answer is dropped: the newer stays.
            view = await open(`race&strip&${shown({ capabilityId: "chat-taps", widget: "list", size: "large" })}`);
            await view.locator("#w .jw .jw-value").waitFor({ timeout: 15_000 });
            // The page's own call answered (after the newer result), and a moment for the page to take that answer.
            await p.waitForFunction(() => (window as any).log.answered > 0, null, { timeout: 10_000 });
            await p.waitForTimeout(200);
            const raced = await view.evaluate(() => [document.querySelectorAll("#w .jw-own").length, !!document.querySelector("#w .jw .jw-value")]);
            if (JSON.stringify(raced) !== "[0,true]") throw new Error(`${where}: a page-made answer that came after a newer result left ${JSON.stringify(raced)}`);

            // A chat client that answers a call with an error (it refused it, or gave up waiting). A run that didn't
            // happen is said under the box; one that ran and couldn't be drawn again keeps the drawing and says so.
            // Either way the widget takes taps again. A card's button says why on its title.
            if (width === 900) {
              const failed = async (query: string, said: string) => {
                view = await open(`${query}&${shown({ capabilityId: "chat-taps", widget: "list", size: "large" })}`);
                await button("Tick Water the fern").waitFor({ timeout: 15_000 });
                const before = await rows();
                await press("Tick Water the fern");
                const line = view.locator("#w .jw-own-note:not([hidden])");
                await line.waitFor({ timeout: 10_000 });
                if ((await line.textContent()) !== said) throw new Error(`${where}, ${query}: the line under the box says "${await line.textContent()}"`);
                if ((await rows()) !== before || (await view.locator('#w .jw-own.busy, #w .jw-tap[aria-busy="true"]').count())) throw new Error(`${where}, ${query}: the widget is ${await rows()}, busy or redrawn`);
              };
              await failed("refuse=apps_invoke", "“Tick Water the fern” didn’t work: The chat app refused the call.");
              await failed("refuse=widgets_show", "“Tick Water the fern” ran, and the widget couldn’t refresh: The chat app refused the call.");
              await run("toggle", { id: ((await run("widget_list")).items as { id: number; name: string }[]).find((i) => i.name === "Water the fern")!.id });
              view = await open(`refuse=apps_invoke&${shown({ capabilityId: "chat-count", widget: "count" })}`);
              const add = view.locator("#w .jw .jw-buttons button").first();
              await add.click();
              await view.waitForFunction(() => /^! /.test(document.querySelector("#w .jw .jw-buttons button")?.textContent ?? ""), null, { timeout: 10_000 });
              if ((await add.getAttribute("title")) !== "The chat app refused the call." || (await add.isDisabled())) throw new Error(`${where}: a card's refused button is "${await add.textContent()}", "${await add.getAttribute("title")}"`);
              const under = view.locator("#w .jw-own-note:not([hidden])");
              if ((await under.textContent()) !== "“Add one” didn’t work: The chat app refused the call.") throw new Error(`${where}: under a card's refused tap: "${await under.textContent()}"`);
              // It ran, and the card couldn't be drawn again: the card stays as it was, and the line under it says so.
              view = await open(`refuse=widgets_show&${shown({ capabilityId: "chat-count", widget: "count" })}`);
              const value = view.locator("#w .jw .jw-value");
              await value.waitFor({ timeout: 15_000 });
              const was = await value.textContent();
              await view.locator("#w .jw .jw-buttons button").first().click();
              const ran = view.locator("#w .jw-own-note:not([hidden])");
              await ran.waitFor({ timeout: 10_000 });
              const after = [await ran.textContent(), await value.textContent(), await view.locator("#w .jw .jw-buttons button").first().isDisabled()];
              if (JSON.stringify(after) !== JSON.stringify(["“Add one” ran, and the widget couldn’t refresh: The chat app refused the call.", was, false])) throw new Error(`${where}: a card that ran and couldn't refresh: ${JSON.stringify(after)}`);
            }

            // A card widget draws under the page's policy as it did.
            view = await open(shown({ capabilityId: "chat-count", widget: "count" }));
            await view.locator("#w .jw .jw-value").waitFor({ timeout: 15_000 });
            const card = await view.evaluate(() => ({ own: document.querySelectorAll("#w .jw-own").length, mark: !!document.querySelector("#w .jw > .app-icon.jw-mark"), tool: document.getElementById("tool")!.textContent }));
            if (JSON.stringify(card) !== JSON.stringify({ own: 0, mark: true, tool: "" })) throw new Error(`${where}: a card widget in the chat is ${JSON.stringify(card)}`);

            // What a tool wrote never runs, loads or leaves, whatever the markup: here a result as no Hewn would send one.
            view = await open("canned=hostile");
            await view.locator("#w .jw-own-drawing #kept").waitFor({ timeout: 15_000 });
            await p.waitForTimeout(500);
            const left = await view.evaluate(() => ({
              ran: (window as any).pwned ?? null,
              gone: document.querySelectorAll("#w .jw-own-drawing :is(script, a, meta, form, input, button, iframe, image)").length,
              handlers: [...document.querySelectorAll("#w .jw-own-drawing *")].flatMap((e) => [...e.attributes].map((a) => a.name).filter((n) => n.startsWith("on") || n === "href" || n === "action")),
              far: [document.querySelector("#far")?.getAttribute("src") ?? null, document.querySelector("#err")?.getAttribute("src") ?? null],
              kept: [document.querySelector("#kept")?.textContent, document.querySelector("#kept")?.getAttribute("style") ?? null],
              // Its CSS named outside addresses: none of it is in the page, only Hewn's empty scope.
              css: [...(document.getElementById("tool") as HTMLStyleElement).sheet!.cssRules].map((r) => `${r.constructor.name}:${(r as CSSGroupingRule).cssRules.length}`).join(),
              drawn: !!document.querySelector("#w .jw-own-drawing svg circle"),
              at: location.pathname,
            }));
            const want = { ran: null, gone: 0, handlers: [], far: [null, null], kept: ["kept", null], css: "CSSScopeRule:0", drawn: true, at: "/view" };
            if (JSON.stringify(left) !== JSON.stringify(want)) throw new Error(`${where}: the hostile drawing left ${JSON.stringify(left)}`);
            if (outside.length) throw new Error(`${where}: the widget page loaded ${outside.join(", ")}`);

            // A tool's CSS styles its drawing and nothing else of the page: not Hewn's box, icon, buttons or words, and
            // not the page's size. Whatever it makes of the drawing's root stays inside the box and under the button.
            view = await open("canned=reach");
            await view.locator("#w .jw-own > .jw-tap").waitFor({ timeout: 15_000 });
            await p.waitForTimeout(300);
            const held = await view.evaluate(() => {
              const css = (el: Element, pseudo?: string) => getComputedStyle(el, pseudo);
              const box = document.querySelector("#w .jw-own")!, edge = box.getBoundingClientRect();
              const button = document.querySelector("#w .jw-own > .jw-tap")!.getBoundingClientRect();
              const at = (x: number, y: number) => document.elementFromPoint(x, y);
              return {
                drawn: [css(document.querySelector(".r")!).color, css(document.querySelector(".r")!).animationName, css(document.querySelector(".jw-own-drawing")!).position],
                theme: [css(document.querySelector(".in")!).color, css(document.querySelector(".in")!).fontStyle],
                rules: [...(document.getElementById("tool") as HTMLStyleElement).sheet!.cssRules].map((r) => r.constructor.name).join(),
                page: [css(document.body).backgroundColor, css(document.documentElement).backgroundColor, css(document.body).outlineStyle, css(document.getElementById("w")!, "::after").content, css(document.body).getPropertyValue("--border") === "rgb(255, 0, 0)"],
                box: [Math.round(edge.width), Math.round(edge.height), css(box).borderRadius === "0px", document.documentElement.scrollHeight < 400],
                mark: css(document.querySelector("#w .jw-own > .jw-mark")!).display !== "none",
                button: at(button.left + button.width / 2, button.top + button.height / 2)?.className,
                inBox: !!at(edge.left + edge.width / 2, edge.bottom - 20)?.closest(".jw-own-drawing"),
                pastBox: [at(edge.right + 30, edge.top + 20), at(edge.left + 20, edge.bottom + 30)].some((el) => el?.closest(".jw-own-drawing")),
              };
            });
            const wantHeld = {
              drawn: ["rgb(1, 2, 3)", "spin", "fixed"],
              // light-dark() and a rule that starts from [data-theme] follow the chat's light or dark, as the owner's in Home's frame.
              theme: theme === "dark" ? ["rgb(7, 8, 9)", "italic"] : ["rgb(4, 5, 6)", "normal"],
              rules: "CSSScopeRule,CSSKeyframesRule",
              page: ["rgba(0, 0, 0, 0)", "rgba(0, 0, 0, 0)", "none", "none", false],
              box: [158, 158, false, true],
              mark: true,
              button: "jw-tap",
              inBox: true,
              pastBox: false,
            };
            if (JSON.stringify(held) !== JSON.stringify(wantHeld)) throw new Error(`${where}: CSS that reaches for the page left ${JSON.stringify(held)}`);
            if (width === 900 && theme === "light") await p.screenshot({ path: shot("widget-chat-held") });
          } finally {
            slow = 0;
            await ctx.close();
          }
        }
        passed = true;
      } finally {
        await client.close();
        await new Promise((r) => chat.close(r));
      }
    } finally {
      // Every one is deleted, and what couldn't be is said once at the end: a throw here would hide the step's own error.
      const left: string[] = [];
      for (const id of made) {
        const gone = await page
          .evaluate((id: string) => fetch(`/api/capabilities/${id}`, { method: "DELETE", headers: { "x-hewn-ui": "1", "content-type": "application/json" }, body: JSON.stringify({ confirm: id }) }).then((r) => r.status), id)
          .catch((e: Error) => e.message);
        // 404: an install that didn't get as far as a tool left nothing to delete.
        if (gone !== 200 && gone !== 404) left.push(`${id}: ${gone}`);
      }
      if (left.length) {
        const said = `deleting the step's tools: ${left.join("; ")}`;
        if (passed) throw new Error(said);
        console.error(said);
      }
    }
  });


  // Moved here from part 1, so the four parts take about the same time (each has its own timeout in ci.yml).
  await step("A page's own hitl call runs at once, with no sheet from Hewn: the page asks first in its own words (#845); an agent's call allowed after it stopped waiting runs then, once, says so, and its result waits for the agent's call again (#823)", async () => {
    // The counter, its +1 hitl (ABI 2.9): the owner's press on its own page runs it, as Run does (the owner's ruling,
    // 2026-12-28). An agent's call waits for the owner, with the words of the operation on its sheet.
    const dir = mkdtempSync(join(tmpdir(), "hewn-e2e-hitl-"));
    cpSync(join(FIX, "ui-counter"), dir, { recursive: true });
    editJson(join(dir, "app.json"), (m) => {
      Object.assign(m, { id: "hitl-counter", name: "Hitl Counter", abi: "2.9" });
      Object.assign(m.operations.find((o: { name: string }) => o.name === "increment"), { hitl: true, confirm: { title: "Add one to the count?", action: "Add one" } });
    });
    // Its build's tests read the count only: a hitl call there would wait for nobody.
    writeFileSync(join(dir, "tests", "cases.json"), JSON.stringify([{ name: "get", operation: "get", input: {}, expect: { count: 0 } }]));
    const installed = await sv.admin("install", { name: "Hitl Counter", purpose: "Counts, and asks first", dir, wait: true });
    rmSync(dir, { recursive: true, force: true });
    if (installed.status !== "promoted") throw new Error(installed.log?.join("\n"));
    const count = async () => (await sv.admin("invoke", { capabilityId: "hitl-counter", operation: "get", input: {} })).result.count;
    try {
      await page.goto(`${web}/#/app/hitl-counter`);
      const fr = page.frameLocator(".app-frame");
      await fr.locator("#n", { hasText: /^0$/ }).waitFor();
      await fr.getByRole("button", { name: "+1" }).click();
      await fr.locator("#n", { hasText: /^1$/ }).waitFor();
      if ((await count()) !== 1) throw new Error("the page's press didn't run the call");
      await page.waitForTimeout(500);
      if (await page.locator("dialog[open]").count()) throw new Error("Hewn drew a sheet over the page's own call");

      // An agent's call waits, and its sheet shows the words of the operation. Stop: nothing runs.
      const client = new Client({ name: "e2e", version: "0" });
      await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${await agentToken()}` } } }));
      const call = client.callTool({ name: "apps_invoke", arguments: { appId: "hitl-counter", operation: "increment", input: {} } }, undefined, { timeout: 120_000 });
      const banner = page.locator(".blocking-banner:not([hidden])", { hasText: "is waiting for you" });
      await banner.waitFor({ timeout: 20_000 });
      await banner.getByRole("button", { name: "Review" }).click();
      // Its title in the words of the operation (its confirm title), the operation named in the mono row under it.
      const sheet = page.locator("dialog[open]", { hasText: "wants to add one to the count" });
      await sheet.locator(".sheet-title", { hasText: /^Claude Code wants to add one to the count$/ }).waitFor();
      await sheet.locator(".mono", { hasText: /^increment$/ }).waitFor();
      await sheet.getByRole("button", { name: "Stop", exact: true }).click();
      // The toast names the call it stopped, and the app with its glyph.
      await page.locator(".toast", { hasText: /^Stopped Increment in\s*(HC)?\s*Hitl Counter$/ }).waitFor();
      const r: any = await call;
      if (!r.isError || (await count()) !== 1) throw new Error(`the agent's stopped call: ${r.content?.[0]?.text}`);

      await client.close();

      // Allowed after the agent stopped waiting (about 25 seconds, #823): the allow runs it, once, as the owner saw it, and a
      // toast says it ran. The agent's call again with the same input gets that result, and nothing runs again (#845).
      // A call after that asks again.
      const agent = new Client({ name: "e2e", version: "0" });
      await agent.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${await agentToken()}` } } }));
      const gaveUp: any = await agent.callTool({ name: "apps_invoke", arguments: { appId: "hitl-counter", operation: "increment", input: {} } }, undefined, { timeout: 120_000 });
      if (!gaveUp.isError || !/Call it again with the same input within 30 minutes of their yes to get its result/.test(gaveUp.content?.[0]?.text ?? "")) throw new Error(`the call that stopped waiting: ${gaveUp.content?.[0]?.text}`);
      if ((await count()) !== 1) throw new Error("the call ran before the allow");
      await page.reload();
      await banner.waitFor({ timeout: 20_000 });
      await banner.getByRole("button", { name: "Review" }).click();
      await sheet.locator(".sheet-title", { hasText: /^Claude Code wants to add one to the count$/ }).waitFor();
      await sheet.getByRole("button", { name: "Allow once", exact: true }).click();
      await page.locator(".toast", { hasText: /^Increment in\s*(HC)?\s*Hitl Counter is done$/ }).waitFor();
      if (await page.locator(".toast", { hasText: /Hitl Counter is done$/ }).getByRole("button", { name: "Review" }).count()) throw new Error("the toast after a late allow offers Review");
      if ((await count()) !== 2) throw new Error(`the allow ran it ${(await count()) - 1} times`);
      await banner.waitFor({ state: "hidden", timeout: 20_000 });
      const kept: any = await agent.callTool({ name: "apps_invoke", arguments: { appId: "hitl-counter", operation: "increment", input: {} } }, undefined, { timeout: 120_000 });
      if (kept.isError || !/"count":\s*2/.test(kept.content?.[0]?.text ?? "") || (await count()) !== 2) throw new Error(`the call again after the late allow: ${kept.content?.[0]?.text}, count ${await count()}`);
      const again = agent.callTool({ name: "apps_invoke", arguments: { appId: "hitl-counter", operation: "increment", input: {} } }, undefined, { timeout: 120_000 });
      await banner.waitFor({ timeout: 20_000 });
      await banner.getByRole("button", { name: "Review" }).click();
      await sheet.getByRole("button", { name: "Stop", exact: true }).click();
      await again;
      await agent.close();
      if ((await count()) !== 2) throw new Error("the call again ran without a yes");
    } finally {
      await ownerApi("/capabilities/hitl-counter", "DELETE", { confirm: "hitl-counter" }).catch(() => {});
    }
  });

  part(4);

  await step("in Auto Mode an agent's change to an app with HITL operations waits for the owner, with why on its card; once allowed, the page's own call runs at once (#845)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hewn-e2e-hitl-review-"));
    cpSync(join(FIX, "ui-counter"), dir, { recursive: true });
    editJson(join(dir, "app.json"), (m) => {
      Object.assign(m, { id: "hitl-review", name: "Hitl Review", abi: "2.9" });
      Object.assign(m.operations.find((o: { name: string }) => o.name === "increment"), { hitl: true, confirm: { title: "Add one to the count?", action: "Add one" } });
    });
    // Its build's tests read the count only: a hitl call there would wait for nobody.
    writeFileSync(join(dir, "tests", "cases.json"), JSON.stringify([{ name: "get", operation: "get", input: {}, expect: { count: 0 } }]));
    const installed = await sv.admin("install", { name: "Hitl Review", purpose: "Counts, and asks first", dir, wait: true });
    rmSync(dir, { recursive: true, force: true });
    if (installed.status !== "promoted") throw new Error(installed.log?.join("\n"));
    const count = async () => (await sv.admin("invoke", { capabilityId: "hitl-review", operation: "get", input: {} })).result.count;
    const claudeCode = (await okJson("agents", ownerApi("/agents"))).find((a: { name: string }) => a.name.startsWith("Claude Code"));
    const client = new Client({ name: "e2e", version: "0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${await agentToken()}` } } }));
    await okJson("Auto Mode", ownerApi(`/agents/${encodeURIComponent(claudeCode.id)}`, "PUT", { approvalMode: "live" }));
    try {
      // A change that adds nothing (its purpose reworded) waits all the same: the app acts in the owner's name.
      const parse = (x: any) => JSON.parse(x.content[0].text);
      const pack = parse(await client.callTool({ name: "apps_pack", arguments: { kind: "modify", appId: "hitl-review" } }));
      const files = pack.files
        .filter((f: { path: string }) => !/^(CONTRACTS\.md|OTHER_APPS\.md|PLATFORM_UI\.css|\.hewn-contracts\/)/.test(f.path))
        .map((f: { path: string; content: string }) => (f.path === "app.json" ? { ...f, content: f.content.replace(/"purpose": "([^"]*)"/, '"purpose": "$1, and again"') } : f));
      const b = parse(await client.callTool({ name: "apps_submit", arguments: { files, appId: "hitl-review", request: "Reword its purpose", baseVersion: pack.baseVersion } }));
      const held = parse(await client.callTool({ name: "builds_wait", arguments: { buildId: b.buildId, timeoutSeconds: 120 } }, undefined, { timeout: 150_000 }));
      if (held.status !== "review") throw new Error(`not held for review: ${held.status} ${held.log?.join("\n") ?? ""}`);
      // The card says why, with the app named by its glyph.
      await page.goto(`${web}/#/b/${b.buildId}`);
      const why = page.locator(".small.muted", { hasText: /^Changes to\s*(HR)?\s*Hitl Review wait for you because it has HITL operations\.$/ });
      await why.waitFor({ timeout: 20_000 });
      if (!(await why.locator(".cap-ref .app-icon").count())) throw new Error("the card names Hitl Review without its glyph");
      await page.screenshot({ path: shot("hitl-review-card") });
      await page.getByRole("button", { name: "Allow", exact: true }).click();
      for (let i = 0; i < 100 && (await okJson("build", ownerApi(`/builds/${b.buildId}`))).status !== "promoted"; i++) await page.waitForTimeout(200);
      if ((await okJson("build", ownerApi(`/builds/${b.buildId}`))).status !== "promoted") throw new Error("Allow didn't make it live");
      // Reviewed, so its page counts as the owner: the press runs at once, with no sheet from Hewn.
      await page.goto(`${web}/#/app/hitl-review`);
      const fr = page.frameLocator(".app-frame");
      await fr.locator("#n", { hasText: /^0$/ }).waitFor();
      await fr.getByRole("button", { name: "+1" }).click();
      await fr.locator("#n", { hasText: /^1$/ }).waitFor();
      if ((await count()) !== 1) throw new Error("the page's press didn't run the call");
      await page.waitForTimeout(500);
      if (await page.locator("dialog[open]").count()) throw new Error("Hewn drew a sheet over the page of a version the owner allowed");
    } finally {
      await client.close();
      await okJson("Checking required", ownerApi(`/agents/${encodeURIComponent(claudeCode.id)}`, "PUT", { approvalMode: "wait" }));
      await ownerApi("/capabilities/hitl-review", "DELETE", { confirm: "hitl-review" }).catch(() => {});
    }
  });

  await step("an app an agent changed without review waits for a review of all of it once a change gives it HITL, the agent's and the owner's own, with why on the card (#845, the owner's pick B)", async () => {
    // Running Log under another id, so the scripted builder's change (the seed's files) is the owner's too.
    const dir = mkdtempSync(join(tmpdir(), "hewn-e2e-whole-review-"));
    cpSync(SEED, dir, { recursive: true });
    editJson(join(dir, "app.json"), (m) => Object.assign(m, { id: "whole-review", name: "Whole Review" }));
    const installed = await sv.admin("install", { name: "Whole Review", purpose: "Runs, reviewed whole", dir, wait: true });
    rmSync(dir, { recursive: true, force: true });
    if (installed.status !== "promoted") throw new Error(installed.log?.join("\n"));
    // share_run@1, a write that acts in the owner's name (ABI 2.9; its tests read only, and it keeps no sample data).
    const toHitl = (files: Map<string, string>) => {
      const m = JSON.parse(files.get("app.json")!);
      m.abi = "2.9";
      const record = m.operations.find((o: { name: string }) => o.name === "record_run");
      m.operations.push({ ...structuredClone(record), name: "share_run", description: "Share a run", hitl: true });
      files.set("app.json", JSON.stringify(m, null, 2));
      files.set("src/index.ts", files.get("src/index.ts")!.replace('  "list_runs@1"', '  "share_run@1"(input: never, ctx: never) {\n    return (operations as any)["record_run@1"](input, ctx);\n  },\n\n  "list_runs@1"'));
      files.set("tests/cases.json", JSON.stringify([{ name: "list", operation: "list_runs", input: {}, expect: { runs: "$any" } }]));
      for (const p of [...files.keys()]) if (p.startsWith("sample/")) files.delete(p);
    };
    const claudeCode = (await okJson("agents", ownerApi("/agents"))).find((a: { name: string }) => a.name.startsWith("Claude Code"));
    const client = new Client({ name: "e2e", version: "0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${await agentToken()}` } } }));
    await okJson("Auto Mode", ownerApi(`/agents/${encodeURIComponent(claudeCode.id)}`, "PUT", { approvalMode: "live" }));
    const parse = (x: any) => JSON.parse(x.content[0].text);
    const submit = async (request: string, edit: (files: Map<string, string>) => void) => {
      const pack = parse(await client.callTool({ name: "apps_pack", arguments: { kind: "modify", appId: "whole-review" } }));
      const files = new Map<string, string>(
        pack.files.filter((f: { path: string }) => !/^(CONTRACTS\.md|OTHER_APPS\.md|PLATFORM_UI\.css|\.hewn-contracts\/)/.test(f.path)).map((f: { path: string; content: string }) => [f.path, f.content]),
      );
      edit(files);
      const b = parse(await client.callTool({ name: "apps_submit", arguments: { files: [...files].map(([path, content]) => ({ path, content })), appId: "whole-review", request, baseVersion: pack.baseVersion } }));
      return parse(await client.callTool({ name: "builds_wait", arguments: { buildId: b.buildId, timeoutSeconds: 120 } }, undefined, { timeout: 150_000 }));
    };
    // Both pictures, light: desktop, then an iPhone's width.
    const shoot = async (id: string, name: string) => {
      await page.screenshot({ path: shot(name) });
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "light" });
      await ctx.addCookies(await page.context().cookies());
      const p = await ctx.newPage();
      try {
        await p.goto(`${web}/#/b/${id}`);
        await p.locator(".small.muted", { hasText: /^All of / }).waitFor({ timeout: 20_000 });
        await p.screenshot({ path: shot(`${name}-phone`) });
      } finally {
        await ctx.close();
      }
    };
    const line = /^All of\s*(WR)?\s*Whole Review waits for you because it gets HITL after an agent changed it without your review\.$/;
    try {
      // An agent's version goes live without the owner's review.
      const first = await submit("Reword its purpose", (f) => f.set("app.json", f.get("app.json")!.replace(/"purpose": "([^"]*)"/, '"purpose": "$1, and again"')));
      if (first.status !== "promoted") throw new Error(`not live: ${first.status} ${first.log?.join("\n") ?? ""}`);
      // Its change that gives it HITL: all of it waits, the card a change's with the one line why.
      const held = await submit("Ask before recording a run", toHitl);
      if (held.status !== "review") throw new Error(`not held for review: ${held.status} ${held.log?.join("\n") ?? ""}`);
      await page.goto(`${web}/#/b/${held.buildId}`);
      const why = page.locator(".small.muted", { hasText: line });
      await why.waitFor({ timeout: 20_000 });
      if (!(await why.locator(".cap-ref .app-icon").count())) throw new Error("the card names Whole Review without its glyph");
      if (await page.locator(".small.muted", { hasText: /wait for you because it has HITL operations/ }).count()) throw new Error("the card says why twice");
      await page.getByText(/^Claude Code wrote a change to\s*(WR)?\s*Whole Review$/).first().waitFor();
      await shoot(held.buildId, "whole-review-agent-card");
      const rejected = await page.evaluate(async (id: string) => (await fetch(`/api/builds/${id}/reject`, { method: "POST", headers: { "x-hewn-ui": "1" } })).status, held.buildId);
      if (rejected !== 200) throw new Error(`reject: ${rejected}`);
      // The owner's own change that gives it HITL waits the same way, and says the owner asked.
      editNext = (ws) => {
        const paths = ["app.json", "src/index.ts", "tests/cases.json"];
        const files = new Map<string, string>(paths.map((p) => [p, readFileSync(join(ws, p), "utf8")]));
        toHitl(files);
        for (const p of paths) writeFileSync(join(ws, p), files.get(p)!);
        rmSync(join(ws, "sample"), { recursive: true, force: true });
      };
      const own = await sv.admin("modify", { capabilityId: "whole-review", request: "Ask before recording a run", wait: true });
      if (own.status !== "review") throw new Error(`the owner's change not held: ${own.status} ${own.log?.join("\n") ?? ""}`);
      await page.goto(`${web}/#/b/${own.buildId}`);
      await page.locator(".small.muted", { hasText: line }).waitFor({ timeout: 20_000 });
      await page.getByText(/^You asked for a change to\s*(WR)?\s*Whole Review$/).first().waitFor();
      // Read as the agent's card is: the code under it is mostly the agent's.
      await page.getByText("What the code does", { exact: true }).waitFor({ timeout: 20_000 });
      await shoot(own.buildId, "whole-review-owner-card");
      await page.getByRole("button", { name: "Allow", exact: true }).click();
      for (let i = 0; i < 100 && (await okJson("build", ownerApi(`/builds/${own.buildId}`))).status !== "promoted"; i++) await page.waitForTimeout(200);
      if ((await okJson("build", ownerApi(`/builds/${own.buildId}`))).status !== "promoted") throw new Error("Allow didn't make it live");
    } finally {
      editNext = null;
      await client.close();
      await okJson("Checking required", ownerApi(`/agents/${encodeURIComponent(claudeCode.id)}`, "PUT", { approvalMode: "wait" }));
      await ownerApi("/capabilities/whole-review", "DELETE", { confirm: "whole-review" }).catch(() => {});
    }
  });

  await step("on a phone, Info's head stacks: the name beside the icon, then the purpose and Open at the head's width (#231)", async () => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await ctx.addCookies(await page.context().cookies());
    const p = await ctx.newPage();
    try {
      await p.goto(`${web}/#/c/reading-list`);
      await p.locator(".tool-actions").first().getByRole("button", { name: "More" }).waitFor();
      // Beside the icon and Open, a long name and its purpose had half the screen (366 / 174 / 80 px).
      const head = await p.locator(".info-page > .info-head").evaluate((e: Element) => {
        const r = (x: Element | null) => x!.getBoundingClientRect();
        const w = (x: Element | null) => Math.round(r(x).width);
        const icon = r(e.firstElementChild), name = r(e.querySelector("h1"));
        return { head: w(e), purpose: w(e.querySelector(".col > :not(h1)")), open: w(e.querySelector(":scope > button")), beside: name.left >= icon.right && name.top < icon.bottom && name.bottom > icon.top };
      });
      if (!head.beside) throw new Error("on a phone, Info's name isn't beside its icon");
      if (head.purpose !== head.head || head.open !== head.head) throw new Error(`on a phone, Info's head is ${head.head} px wide, its purpose ${head.purpose} and Open ${head.open}`);
    } finally {
      await ctx.close();
    }
  });

  await step("on a phone, New's small lines (New app, Install) stay off the H's dots, on a short phone and with six lines in the box", async () => {
    for (const [width, height] of [[390, 844], [375, 667]]) {
      const ctx = await browser.newContext({ viewport: { width, height } });
      await ctx.addCookies(await page.context().cookies());
      const p = await ctx.newPage();
      try {
        await p.goto(`${web}/#/new`);
        const box = p.locator("textarea.composer-input");
        await box.waitFor();
        await p.locator(".start-from .eyebrow", { hasText: "Install" }).waitFor();
        for (const lines of [0, 6]) {
          await box.fill(Array.from({ length: lines }, (_, i) => `Line ${i + 1} of what it should do`).join("\n"));
          await p.waitForTimeout(300);
          const m = await p.evaluate(() => {
            const pre = document.querySelector(".ascii-field pre.new-ascii")!.getBoundingClientRect();
            const lowest = Math.max(...[...document.querySelectorAll(".moment-col .eyebrow")].filter((e) => e.getClientRects().length).map((e) => e.getBoundingClientRect().bottom));
            // At rest the H's dots start about a seventh of the way down its box (75 of 520 px at this size).
            return { lowest, dots: pre.top + pre.height / 7 };
          });
          if (m.lowest > m.dots) throw new Error(`New on a ${width}x${height} phone, ${lines} lines in the box: a small line ends at ${m.lowest} px, the H's dots start at ${m.dots} px`);
        }
        await box.fill("");
      } finally {
        await ctx.close();
      }
    }
  });

  await step("Settings › About: the upgrade card shows a bullet's sub-bullets as items of their own under it (hewn #355)", async () => {
    // A release newer than the one running, with a list under a bullet, read by the card's own reader: what the release
    // check hands the page once that release is out.
    const status = await page.evaluate(async () => (await fetch("/api/status", { headers: { "x-hewn-ui": "1" } })).json());
    const [major, minor, patch] = String(status.version).split("-")[0].split(".").map(Number);
    const next = `${major}.${minor}.${patch + 1}`;
    const changelog = [`## ${next} (2026-12-18)`, "", "### Fixes", "", "- **Lists read as lists.** A bullet", "  can carry one:", "  - **First.** One `thing`, see [the docs](docs/using-hewn.md).", "  - Second, which runs", "    over two lines.", "- Plain fix.", ""].join("\n");
    const notes = notesSince(changelog, status.version);
    await page.route("**/api/status", (r: any) => r.fulfill({ json: { ...status, latest: next, notes } }));
    try {
      await page.goto(`${web}/#/settings/about`);
      const list = page.locator(".upgrade-card .release-notes > ul");
      await list.waitFor();
      // Each bullet's own words, and the items under it. Bold, code and links read as they do in a bullet.
      const drawn = await list.evaluate((ul: Element) =>
        [...ul.children].map((li) => ({
          text: [...li.childNodes].filter((n) => n.nodeName !== "UL").map((n) => n.textContent).join(""),
          sub: [...li.querySelectorAll(":scope > ul > li")].map((sub) => sub.textContent),
        })),
      );
      const want = [
        { text: "Lists read as lists. A bullet can carry one:", sub: ["First. One thing, see the docs.", "Second, which runs over two lines."] },
        { text: "Plain fix.", sub: [] },
      ];
      if (JSON.stringify(drawn) !== JSON.stringify(want)) throw new Error(`the card's notes are ${JSON.stringify(drawn)}`);
      await list.locator("li li .strong", { hasText: "First." }).waitFor();
      // On the page, each is a row of its own, one under the other: the bullet, its two items, then the next bullet.
      const tops: number[] = await list.evaluate((ul: Element) => [...ul.querySelectorAll("li")].map((li) => Math.round(li.getBoundingClientRect().top)));
      if (tops.length !== 4 || tops.some((top, i) => i > 0 && top <= tops[i - 1])) throw new Error(`the card's rows start at ${tops.join(", ")}`);
    } finally {
      await page.unroute("**/api/status");
      await page.goto(`${web}/#/`);
    }
  });

  await step("on a phone, Settings is no wider than the screen, and the Change drawer covers the tool's \"got what you asked for?\" strip", async () => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await ctx.addCookies(await page.context().cookies());
    const p = await ctx.newPage();
    try {
      // Settings' sections and Models, and a version's page (the same layout). The backup folder is a long path on a
      // Mac (/var/folders/…); on Linux it's a short /tmp one, which doesn't test its breaking.
      for (const s of ["settings/general", "settings/ai", "settings/ai/models", "settings/remote", "settings/data", "settings/about", "c/ui-counter/v/1"]) {
        await p.goto(`${web}/#/${s}`);
        await p.locator(".settings-main").first().waitFor();
        await p.waitForTimeout(1000);
        const w = await p.evaluate(() => document.documentElement.scrollWidth);
        if (w > 390) throw new Error(`#/${s} is ${w} px wide on a 390 px phone`);
      }
      // A version's page of a tool with a long name: the way back to the tool, its name in the top bar (the steward, #784),
      // stays inside the screen.
      await p.goto(`${web}/#/c/ui-counter/v/1`);
      // Its name alone, as it's put back after: the link's text also has the icon's letters ("UC"), which aren't the name.
      const named = "UI Counter";
      await p.locator(".topbar-left .glass-bar a .cap-ref > span:last-child", { hasText: /^UI Counter$/ }).waitFor();
      const rename = (to: string) =>
        p.evaluate(async (to: string) => {
          const r = await fetch("/api/capabilities/ui-counter/rename", { method: "POST", headers: { "x-hewn-ui": "1", "content-type": "application/json" }, body: JSON.stringify({ name: to }) });
          if (!r.ok) throw new Error(`rename: ${r.status}`);
        }, to);
      const long = "Every book, article and long read I mean to get to this year"; // a name's most: 60 characters
      await rename(long);
      try {
        await p.reload();
        await p.locator(".topbar-left .glass-bar a .cap-ref", { hasText: long }).waitFor();
        await p.waitForTimeout(500);
        const w = await p.evaluate(() => document.documentElement.scrollWidth);
        if (w > 390) throw new Error(`a version's page of a tool with a long name is ${w} px wide on a 390 px phone`);
        // Its way back, the tool's name, ends in … clear of the bar's actions, and the version's four parts sit in one row,
        // at 390 and 360 px.
        for (const width of [390, 360]) {
          await p.setViewportSize({ width, height: 844 });
          await p.waitForTimeout(300);
          const bar = await p.evaluate(() => {
            const link = document.querySelector(".topbar-left .glass-bar a") as HTMLElement;
            const name = link.querySelector(".cap-ref > span:last-child") as HTMLElement;
            const parts = [...document.querySelectorAll(".side-list > button")].map((b) => Math.round(b.getBoundingClientRect().top));
            return { right: link.getBoundingClientRect().right, actions: document.querySelector(".topbar-right")!.getBoundingClientRect().left, nameCut: name.scrollWidth > name.clientWidth, ending: getComputedStyle(name).textOverflow, rows: new Set(parts).size, parts: parts.length };
          });
          if (bar.right > bar.actions || !bar.nameCut || bar.ending !== "ellipsis" || bar.parts !== 4 || bar.rows !== 1) throw new Error(`a version page's way back and parts on a ${width} px phone: ${JSON.stringify(bar)}`);
        }
        await p.setViewportSize({ width: 390, height: 844 });
        // The tool's own bar, on its screen and its Run view (#230): the name ends in … inside its cell, clear of •••, the
        // version pill whole, and the page as wide as the screen (a long name made it about twice as wide). In a browser
        // of its own: opening the tool here would use up this one's "got what you asked for?", which the drawer covers below.
        const own = await browser.newContext({ viewport: { width: 390, height: 844 } });
        await own.addCookies(await page.context().cookies());
        const q = await own.newPage();
        try {
          for (const at of ["app", "run"]) {
            await q.goto(`${web}/#/${at}/ui-counter`);
            await q.locator(".app-title > span", { hasText: long }).waitFor();
            await q.waitForTimeout(500);
            const bar = await q.evaluate(() => {
              const pill = document.querySelector(".app-title > .pill.ver") as HTMLElement;
              return {
                page: document.documentElement.scrollWidth,
                title: document.querySelector(".topbar-center")!.getBoundingClientRect().right,
                more: document.querySelector(".tool-actions")!.getBoundingClientRect().left,
                pillCut: pill.scrollWidth - pill.clientWidth,
              };
            });
            if (bar.page > 390 || bar.title > bar.more || bar.pillCut > 0) throw new Error(`#/${at}/ui-counter with a long name on a 390 px phone: ${JSON.stringify(bar)}`);
          }
        } finally {
          await own.close();
        }
      } finally {
        await rename(named);
      }
      // The sections wrap onto rows inside the page (they used to scroll inside their own row, About cut off by the
      // edge), each name on one line ("Remote access" took two).
      await p.goto(`${web}/#/settings/general`);
      // The page before (a version's, the same layout without these links) stays until this one is ready.
      await p.locator(".side-list > .side-item[aria-current='page']", { hasText: "General" }).waitFor();
      const sections = p.locator(".settings-layout > .side-list:has(> .side-item)");
      const shown = await sections.evaluate((l: Element) => ({
        over: l.scrollWidth - l.clientWidth,
        lines: [...l.querySelectorAll(".side-item")].map((i): [string | null, number] => {
          const r = document.createRange();
          r.selectNodeContents(i);
          return [i.textContent, new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size];
        }),
      }));
      if (shown.over > 0 || shown.lines.length !== 5 || shown.lines.some(([, n]: [string | null, number]) => n !== 1)) throw new Error(`Settings' sections on a phone: ${JSON.stringify(shown)}`);
      // Appearance's choice sits under its word, inside the screen, on a phone narrower than 390 px too.
      await p.setViewportSize({ width: 360, height: 800 });
      await p.waitForTimeout(300);
      const appearance = p.locator(".setting", { hasText: "Appearance" });
      const [word, choice] = [await appearance.locator(".grow").boundingBox(), await appearance.locator(".segmented").boundingBox()];
      if (!word || !choice || choice.x + choice.width > 360 || choice.y < word.y + word.height) throw new Error(`Appearance on a 360 px phone: ${JSON.stringify({ word, choice })}`);
      await p.setViewportSize({ width: 390, height: 844 });
      // A browser that hasn't been asked about the tool's newest version: the strip comes with the drawer open, hidden under it.
      await p.goto(`${web}/#/app/ui-counter?change=1`);
      await p.locator(".drawer").waitFor();
      const strip = p.locator(".feedback-strip");
      await strip.waitFor({ state: "attached", timeout: 8000 });
      await p.waitForTimeout(300);
      if (await strip.isVisible()) throw new Error("the strip shows under the open drawer");
      await p.screenshot({ path: shot("phone-drawer") });
      await p.locator(".drawer").getByRole("button", { name: "Close" }).click();
      await strip.waitFor({ state: "visible", timeout: 3000 });
    } finally {
      await ctx.close();
    }
  });
  await step("Agents: the builder's \"builds apps\" pill is a link, not underlined", async () => {
    await page.goto(`${web}/#/agents`);
    const pill = page.locator(".agent-row", { hasText: "Claude Code" }).locator(".role-chips a.pill", { hasText: "builds apps" });
    await pill.waitFor();
    const line = await pill.evaluate((e: Element) => getComputedStyle(e).textDecorationLine);
    if (line !== "none") throw new Error(`"builds apps" is drawn with ${line}`);
  });
  await step("a change goes live while the tool is open and its Change drawer closed: a toast says v… is ready, with Reload; the page waits for it (#110)", async () => {
    let release!: () => void;
    hold = new Promise<void>((r) => (release = r));
    const started = await sv.admin("modify", { capabilityId: "reading-list", request: "a version while the tool is open" });
    // The Inbox's poll (every 4 s while something builds) sees the build in flight: opening the Inbox polls at once.
    await page.goto(`${web}/#/`);
    await page.locator(".inbox-btn").click();
    await page.locator(".inbox-panel", { hasText: "Building" }).waitFor({ timeout: 10_000 });
    await page.keyboard.press("Escape");
    await page.goto(`${web}/#/run/reading-list`);
    // The version chip, not the Forked pill beside it (#784). An app installed with a number of its own (from Official
    // Apps, a file or a link) gets the fork's on its next change (v1 for the first), which the list says as `next`;
    // any other counts on from the number shown.
    const pill = page.locator(".app-title .pill.ver");
    await pill.waitFor();
    const next = (await okJson("the tools", ownerApi("/capabilities"))).find((c: any) => c.id === "reading-list").next as string | null;
    const before = next ? Number(next) - 1 : Number((await pill.textContent())!.slice(1)); // the changes after it count on from it
    // Marked: a reload of the page would lose the mark.
    await page.locator(".with-drawer").evaluate((e: Element) => e.setAttribute("data-e2e", "same"));
    // A poll on this page while it builds, then the build ends: the next poll sees it gone.
    await page.waitForTimeout(4500);
    release();
    const toast = page.locator(".toast", { hasText: `v${before + 1} is ready` });
    await toast.waitFor({ timeout: 20_000 });
    if ((await pill.textContent()) !== `v${before + 1}`) throw new Error(`the bar says ${await pill.textContent()}`);
    if (!(await page.locator(".with-drawer[data-e2e='same']").count())) throw new Error("the page reloaded itself");
    // Said once: a look at the tab again doesn't say it twice.
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await page.waitForTimeout(800);
    if ((await page.locator(".toast", { hasText: "is ready" }).count()) !== 1) throw new Error("the toast came twice");
    await toast.getByRole("button", { name: "Reload" }).click();
    await page.locator(".with-drawer:not([data-e2e])").waitFor();
    if (await page.locator(".toast", { hasText: "is ready" }).count()) throw new Error("the toast stayed after Reload");
    // A build that ends while the tab isn't looked at: the tab says so when it's looked at again.
    await sv.admin("modify", { capabilityId: "reading-list", request: "another one", wait: true });
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await page.locator(".toast", { hasText: `v${before + 2} is ready` }).getByRole("button", { name: "Dismiss" }).click();
    // With the drawer open on its box (it follows no build, so it says nothing), the page says it.
    await page.goto(`${web}/#/run/reading-list?change=1`);
    await page.locator(".drawer").waitFor();
    await sv.admin("modify", { capabilityId: "reading-list", request: "a third one", wait: true });
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await page.locator(".toast", { hasText: `v${before + 3} is ready` }).waitFor({ timeout: 10_000 });
    // Change… with the note up keeps it (the drawer's box says nothing of it).
    await page.locator(".drawer").getByRole("button", { name: "Close" }).click();
    await page.getByRole("button", { name: "Change…" }).click();
    await page.locator(".drawer").waitFor();
    if (!(await page.locator(".toast", { hasText: `v${before + 3} is ready` }).count())) throw new Error("the note went when the drawer opened");
    await page.locator(".toast", { hasText: "is ready" }).getByRole("button", { name: "Dismiss" }).click();
    // A change built from the drawer: the drawer says it's ready, the page doesn't; closed without Reload, the page does.
    const draft = { kind: "draft", message: "A line more.", draft: { request: "One more line." } };
    await page.route("**/api/intake", (r: any) => r.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body: `event: reply\ndata: ${JSON.stringify(draft)}\n\n` }));
    try {
      await page.goto(`${web}/#/run/reading-list?change=1`);
      const box = page.locator(".drawer").getByRole("textbox", { name: "Message" });
      await box.fill("One more line");
      await box.press("Enter");
      await page.locator(".drawer").getByRole("button", { name: /^Build/ }).click();
      await page.locator(".drawer .drawer-ready", { hasText: `v${before + 4} is ready` }).waitFor({ timeout: 20_000 });
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await page.waitForTimeout(800);
      if (await page.locator(".toast", { hasText: "is ready" }).count()) throw new Error("a note on the page while the drawer says it");
      await page.locator(".drawer").getByRole("button", { name: "Close" }).click();
      await page.locator(".toast", { hasText: `v${before + 4} is ready` }).waitFor({ timeout: 5000 });
    } finally {
      await page.unroute("**/api/intake");
    }
    if (!started.buildId) throw new Error("no build");
  });
  await step("a tool's thread (#482): the Change drawer shows the conversation that made the tool and the version it made, the same after a reload and in a second tab; what's typed and not sent stays in its tab; Start over asks first, then sets the conversation aside", async () => {
    const reply = { kind: "draft", message: "A diary of the films you watch, each with a rating out of five.", draft: { name: "Film Diary", purpose: "The films I watch, with a rating", requirements: "Each film: its title, the date, a rating out of five." } };
    const conversation = [
      { role: "user", content: "Track the films I watch" },
      { role: "intake", content: "DRAFT\nFilm Diary: The films I watch, with a rating", reply },
    ];
    try {
      const b = await page.evaluate(
        async (body: unknown) => (await fetch("/api/capabilities", { method: "POST", headers: { "x-hewn-ui": "1", "content-type": "application/json" }, body: JSON.stringify(body) })).json(),
        { name: "Film Diary", purpose: reply.draft.purpose, requirements: reply.draft.requirements, conversation },
      );
      if (!b.buildId) throw new Error(`no build: ${JSON.stringify(b)}`);
      for (let i = 0; i < 100; i++) {
        const now = await page.evaluate(async (id: string) => (await (await fetch(`/api/builds/${id}`, { headers: { "x-hewn-ui": "1" } })).json()).status, b.buildId);
        if (now === "promoted") break;
        if (now === "failed" || i === 99) throw new Error(`the build: ${now}`);
        await page.waitForTimeout(200);
      }
      const look = async (p: any, where: string) => {
        const d = p.locator(".drawer");
        for (const [what, l] of [
          ["the owner's turn", d.locator(".bubble.me", { hasText: "Track the films I watch" })],
          ["the reply", d.locator(".bubble.them", { hasText: "A diary of the films you watch" })],
          ["its day", d.locator(".thr-day", { hasText: "Today" })],
          ["the version it made, live", d.locator(".thr-ver", { hasText: "live v1" })],
        ] as const)
          await l.waitFor({ timeout: 10_000 }).catch(() => {
            throw new Error(`${where}: no ${what} in the thread`);
          });
        // The proposal that made it is the record, read-only: nothing to build again.
        if (await d.locator(".proposal button.primary:not([disabled])").count()) throw new Error(`${where}: the thread's old proposal can be built again`);
      };
      await page.goto(`${web}/#/run/film-diary?change=1`);
      await look(page, "opened");
      const box = page.locator(".drawer").getByRole("textbox", { name: "Message" });
      await box.fill("Add a watchlist");
      await page.reload();
      await look(page, "after a reload");
      if ((await box.inputValue()) !== "Add a watchlist") throw new Error(`after a reload the box has "${await box.inputValue()}"`);
      // Another tab: a context of its own, signed in as the same owner.
      const ctx = await browser.newContext({ viewport: { width: 1000, height: 900 } });
      try {
        await ctx.addCookies(await page.context().cookies());
        const other = await ctx.newPage();
        await other.goto(`${web}/#/run/film-diary?change=1`);
        await look(other, "in a second tab");
        if (await other.locator(".drawer").getByRole("textbox", { name: "Message" }).inputValue()) throw new Error("the second tab's box has the first tab's text");
      } finally {
        await ctx.close();
      }
      // A reply on its way when the tab that sent it reloads: Send is Stop, the proposal's Build is off, and Stop puts the
      // message back in the box.
      const drawer = page.locator(".drawer");
      intakeReply = () => ({ kind: "draft", message: "A watchlist, apart from the diary.", draft: { request: "Add a watchlist" } }) as IntakeReply;
      await drawer.getByRole("button", { name: "Send" }).click();
      const buildBtn = drawer.getByRole("button", { name: "Build change" });
      await buildBtn.waitFor({ timeout: 10_000 });
      intakeReply = (_req, signal) => new Promise((_res, rej) => signal?.addEventListener("abort", () => rej(new Error("stopped"))));
      await box.fill("And a rating out of ten");
      await drawer.getByRole("button", { name: "Send" }).click();
      await drawer.locator(".bubble.them.typing").waitFor();
      await page.reload();
      await drawer.locator(".bubble.them.typing").waitFor({ timeout: 10_000 });
      const stop = drawer.getByRole("button", { name: "Stop" });
      await stop.waitFor();
      if (await drawer.getByRole("button", { name: "Send" }).count()) throw new Error("Send is there beside a reply on its way");
      if (await buildBtn.isEnabled()) throw new Error("Build is on while a reply is on its way");
      await stop.click();
      await drawer.locator(".small.faint", { hasText: "Stopped." }).waitFor({ timeout: 10_000 });
      if ((await box.inputValue()) !== "And a rating out of ten") throw new Error(`after Stop the box has "${await box.inputValue()}"`);
      await drawer.getByRole("button", { name: "Send" }).waitFor();
      if (!(await buildBtn.isEnabled())) throw new Error("Build stays off after Stop");
      // Start over: shown once a conversation goes on; it asks first, and Cancel keeps the conversation.
      intakeReply = () => ({ kind: "answer", message: "Noted." });
      await box.fill("Is the rating out of five or ten?");
      await page.locator(".drawer").getByRole("button", { name: "Send" }).click();
      await page.locator(".drawer .bubble.them", { hasText: "Noted." }).waitFor({ timeout: 10_000 });
      const startOver = page.locator(".drawer-head").getByRole("button", { name: "Start over" });
      await startOver.waitFor({ state: "visible", timeout: 10_000 });
      const ask = page.locator("dialog.dialog", { hasText: "Start over?" });
      await startOver.click();
      await ask.getByText("The conversation stays in the thread, and your next message starts a new one.").waitFor();
      await ask.getByRole("button", { name: "Cancel" }).click();
      await ask.waitFor({ state: "detached" });
      if (await page.locator(".drawer .thr-note", { hasText: "Started over," }).count()) throw new Error("Cancel started over");
      await startOver.click();
      await ask.getByRole("button", { name: "Start over" }).click();
      await page.locator(".drawer .thr-note", { hasText: "Started over," }).waitFor();
      if (await startOver.isVisible()) throw new Error("Start over is still shown after it");
      await page.locator(".drawer").getByRole("button", { name: "Close" }).click();
    } finally {
      intakeReply = null;
      // Gone for good, so later steps that count Home's tiles don't count it; its thread goes with it.
      for (const [path, method] of [["film-diary", "DELETE"], ["film-diary/purge", "POST"]])
        await page.evaluate(([p, m]: string[]) => fetch(`/api/capabilities/${p}`, { method: m, headers: { "x-hewn-ui": "1", "content-type": "application/json" }, body: JSON.stringify({ confirm: "film-diary" }) }), [path, method]).catch(() => {});
    }
  });
  await step("a tool's thread (#494): a change an agent asked for over MCP lands in the tool's thread, a turn that names the agent above its build", async () => {
    const reply = { kind: "draft", message: "A list of the books you read, with a rating.", draft: { name: "Book Diary", purpose: "The books I read", requirements: "Each book: its title, when I finished it, a rating out of five." } };
    const client = new Client({ name: "e2e", version: "0" });
    try {
      const b = await page.evaluate(
        async (body: unknown) => (await fetch("/api/capabilities", { method: "POST", headers: { "x-hewn-ui": "1", "content-type": "application/json" }, body: JSON.stringify(body) })).json(),
        { name: "Book Diary", purpose: reply.draft.purpose, requirements: reply.draft.requirements, conversation: [{ role: "user", content: "Track the books I read" }, { role: "intake", content: "DRAFT\nBook Diary: The books I read", reply }] },
      );
      if (!b.buildId) throw new Error(`no build: ${JSON.stringify(b)}`);
      const done = async (id: string) => {
        for (let i = 0; i < 120; i++, await page.waitForTimeout(250)) {
          const now = (await sv.admin("call", { method: "getBuild", args: [id] })).result.status;
          if (!["waiting", "open", "building", "validating"].includes(now)) return now;
        }
        throw new Error(`build ${id} never finished`);
      };
      if ((await done(b.buildId)) !== "promoted") throw new Error("Book Diary wasn't made");
      await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${await agentToken()}` } } }));
      const r: any = await client.callTool({ name: "apps_modify", arguments: { appId: "book-diary", request: "Add a reading streak" } });
      if (r.isError) throw new Error(r.content[0].text);
      const id = JSON.parse(r.content[0].text).buildId as string;
      await done(id);
      await page.goto(`${web}/#/run/book-diary?change=1`);
      const d = page.locator(".drawer");
      // The owner's conversation that made the tool, its version, then the agent's turn and its build.
      await d.locator(".bubble.me", { hasText: "Track the books I read" }).waitFor({ timeout: 10_000 });
      const turn = d.locator(".thr-turn", { hasText: "asked" });
      await turn.waitFor({ timeout: 10_000 }).catch(() => {
        throw new Error("no turn in the thread for the agent's request");
      });
      if (!(await turn.locator(".thr-turn-head b").innerText()).trim()) throw new Error("the agent's turn doesn't name the agent");
      if (!(await turn.locator(".quote", { hasText: "Add a reading streak" }).count())) throw new Error("the agent's turn doesn't say what it asked");
      const order = await d.locator(".thr-turn, .thr-ver, .bubble").evaluateAll((els: Element[]) => els.map((c) => (c.classList.contains("thr-turn") ? "turn" : c.classList.contains("thr-ver") ? "ver" : c.classList.contains("bubble") ? "bubble" : "")).filter(Boolean).join(" "));
      if (!/bubble.*ver.*turn/.test(order)) throw new Error(`the thread is out of order: ${order}`);
      await page.screenshot({ path: shot("thread-agent") });
      await d.getByRole("button", { name: "Close" }).click();
    } finally {
      await client.close().catch(() => {});
      for (const [path, method] of [["book-diary", "DELETE"], ["book-diary/purge", "POST"]])
        await page.evaluate(([p, m]: string[]) => fetch(`/api/capabilities/${p}`, { method: m, headers: { "x-hewn-ui": "1", "content-type": "application/json" }, body: JSON.stringify({ confirm: "book-diary" }) }), [path, method]).catch(() => {});
    }
  });
  const waitBuildDone = async (id: string) => {
    for (let i = 0; i < 120; i++, await page.waitForTimeout(250)) if (!["waiting", "open", "building", "validating"].includes((await sv.admin("call", { method: "getBuild", args: [id] })).result.status)) return;
    throw new Error(`build ${id} still running`);
  };
  await step("the Inbox's Claude Code sign-in row: the fact and where to run the command a line each, the command to copy under them, read whole by a screen reader", async () => {
    const INBOX = /\/api\/inbox(\?.*)?$/;
    await page.route(INBOX, async (route: any) => {
      try {
        const r = await (await sendOn(route)).json();
        await route.fulfill({ json: { ...r, needs: [{ kind: "builder-sign-in", id: "claude", title: "Claude Code", detail: "Claude Code is not signed in.\nRun this once in a terminal on the machine that runs Hewn:", severity: "danger", action: "Open", command: "hewn builder sign-in claude" }, ...r.needs.filter((n: any) => n.kind !== "builder-sign-in")] } });
      } catch {}
    });
    try {
      await page.goto(`${web}/#/`);
      await page.locator(".inbox-btn").click();
      const row = page.locator(".inbox-row", { hasText: "Run this once" });
      const lines = await row.locator(".stack-sm > span").allTextContents();
      if (lines.join("|") !== "Claude Code is not signed in.|Run this once in a terminal on the machine that runs Hewn:") throw new Error(`the row's lines read ${lines.join(" | ")}`);
      if ((await row.locator(".command-block > span").textContent()) !== "hewn builder sign-in claude") throw new Error("the row's command block");
      const label = await row.getAttribute("aria-label");
      if (label !== "Claude Code: Claude Code is not signed in. Run this once in a terminal on the machine that runs Hewn. Open") throw new Error(`the row reads aloud as ${label}`);
      await page.keyboard.press("Escape");
    } finally {
      await page.unroute(INBOX);
    }
  });

  await step("a change goes with the model on its box's chip, even if another tab changed the setting; looked at again, the chip shows the setting (#111)", async () => {
    const models = (m: Record<string, string>) => ({ builder: { claude: m }, intake: { claude: m } });
    await sv.admin("settings", { jobModels: models({ model: "fable", effort: "high" }) });
    // The intake answers with a change to build (it's stubbed here).
    const draft = { kind: "draft", message: "A line more.", draft: { request: "Add a line to each run." } };
    await page.route("**/api/intake", (r: any) => r.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body: `event: reply\ndata: ${JSON.stringify(draft)}\n\n` }));
    try {
      // Looked at again, a box's chip shows what's set now (another tab may have changed it).
      await page.goto(`${web}/#/new`);
      const newChip = page.locator(".model-chip");
      await newChip.getByText(/Fable/).waitFor();
      await sv.admin("settings", { jobModels: models({ model: "opus" }) });
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await newChip.getByText(/Opus/).waitFor({ timeout: 5000 });
      if (await newChip.getByText(/high/).count()) throw new Error("the chip kept the old effort");
      // No effort set: who builds and the model, with no effort after them.
      if ((await newChip.innerText()).replace(/\s+/g, " ").trim() !== "Claude Code - Opus") throw new Error(`the chip reads ${await newChip.innerText()}`);
      await sv.admin("settings", { jobModels: models({ model: "fable", effort: "high" }) });
      await page.goto(`${web}/#/run/reading-list?change=1`);
      const chip = page.locator(".drawer .model-chip");
      await chip.getByText(/Fable/).waitFor();
      await chip.getByText(/high/).waitFor();
      // Who builds, with what, how hard.
      if ((await chip.innerText()).replace(/\s+/g, " ").trim() !== "Claude Code - Fable at high effort") throw new Error(`the chip reads ${await chip.innerText()}`);
      // Another tab picks another model: the setting changes, this tab's chip doesn't know yet.
      await sv.admin("settings", { jobModels: models({ model: "opus" }) });
      const box = page.locator(".drawer").getByRole("textbox", { name: "Message" });
      await box.fill("Add a line to each run");
      await box.press("Enter");
      await page.locator(".drawer").getByRole("button", { name: /^Build/ }).click();
      const b = await (async () => {
        for (let i = 0; i < 40; i++, await page.waitForTimeout(250)) {
          const st = await sv.admin("status");
          const x = st.builds.find((y: any) => y.capabilityId === "reading-list" && y.request?.request === "Add a line to each run.");
          if (x) return x;
        }
        throw new Error("no build");
      })();
      if (b.model?.model !== "fable" || b.model?.effort !== "high") throw new Error(`the build asked for ${JSON.stringify(b.model)}, not the chip's fable · high`);
      await waitBuildDone(b.buildId);
    } finally {
      await page.unroute("**/api/intake");
      await sv.admin("settings", { jobModels: models({ model: "fable", effort: "high" }) });
    }
  });
  await step("the row under a box (Attach, Draft now, the model, Send) stays inside it with every control whole: in the Change drawer at its usual width and on a phone; New's row is one line where it fits (#353)", async () => {
    const models = (m: Record<string, string>) => ({ builder: { claude: m }, intake: { claude: m } });
    // The intake asks first (it's stubbed here), so Draft now shows.
    const questions = { kind: "questions", message: "A few things first.", questions: ["Daily or weekly?"] };
    // A browser of its own: the drawer at the width it has before anyone drags it (420 px, its narrowest too).
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await ctx.addCookies(await page.context().cookies());
    const p = await ctx.newPage();
    await p.route("**/api/intake", (r: any) => r.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body: `event: reply\ndata: ${JSON.stringify(questions)}\n\n` }));
    /** The row's controls that show: each one's edges against its box's, the line it's on, and whether its words are cut. */
    const row = (within: string): Promise<{ words: string; out: boolean; line: number; cut: boolean }[]> =>
      p.evaluate((within: string) => {
        const tools = document.querySelector(`${within} .composer-tools`);
        if (!tools) throw new Error(`no row under a box in ${within}`);
        const box = tools.closest(".composer")!.getBoundingClientRect();
        const cut = (e: Element) => e.scrollWidth > e.clientWidth;
        return [...tools.children]
          .filter((e) => !(e as HTMLElement).hidden)
          .map((e) => {
            const r = e.getBoundingClientRect();
            return { words: e.textContent ?? "", out: r.left < box.left - 0.5 || r.right > box.right + 0.5, line: Math.round(r.top + r.height / 2), cut: cut(e) || [...e.children].some(cut) };
          });
      }, within);
    const inside = async (where: string, within: string, want: number, cutOk = false) => {
      const controls = await row(within);
      if (controls.length !== want || controls.some((c) => c.out || (c.cut && !(cutOk && /Claude Code/.test(c.words))))) throw new Error(`${where}: ${JSON.stringify(controls)}`);
      return controls;
    };
    try {
      // The longest name the list has: who builds, the model, the effort.
      await sv.admin("settings", { jobModels: models({ model: "sonnet", effort: "medium" }) });
      await p.goto(`${web}/#/run/reading-list?change=1`);
      await p.locator(".drawer .model-chip").getByText(/Sonnet/).waitFor();
      const box = p.locator(".drawer").getByRole("textbox", { name: "Message" });
      await box.fill("Add a weekly total");
      await box.press("Enter");
      await p.locator(".drawer").getByRole("button", { name: "Draft now" }).waitFor();
      await inside("the drawer at 420 px", ".drawer", 4);
      for (const width of [390, 360]) {
        await p.setViewportSize({ width, height: 844 });
        await p.waitForTimeout(300);
        await inside(`the drawer on a ${width} px phone`, ".drawer", 4);
      }
      // A full model name, typed, at its longest (100 characters): wider than the row by itself, so its chip ends in …
      await sv.admin("settings", { jobModels: models({ model: `claude-${"sonnet-".repeat(13)}xy`, effort: "medium" }) });
      await p.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await p.locator(".drawer .model-chip").getByText(/sonnet-sonnet/).waitFor({ timeout: 5000 });
      await inside("the drawer on a 360 px phone, with a name wider than the row", ".drawer", 4, true);
      // New's box has the same row: where it fits, it's one line, as before.
      await sv.admin("settings", { jobModels: models({ model: "sonnet", effort: "medium" }) });
      await p.setViewportSize({ width: 1280, height: 900 });
      await p.goto(`${web}/#/new`);
      await p.locator(".model-chip").getByText(/Sonnet/).waitFor();
      const lines = new Set((await inside("New's box", ".moment-col", 3)).map((c) => c.line));
      if (lines.size !== 1) throw new Error(`New's row is on ${lines.size} lines at 1280 px`);
    } finally {
      await ctx.close();
      await sv.admin("settings", { jobModels: models({ model: "fable", effort: "high" }) });
    }
  });
  await step("a link in a tool's own screen to one of Hewn's pages opens it signed in, here or in a new tab as it asks, and never sends for the owner (#114)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hewn-e2e-links-"));
    cpSync(join(FIX, "ui-counter"), dir, { recursive: true });
    editJson(join(dir, "app.json"), (m) => Object.assign(m, { id: "link-counter", name: "Link Counter" }));
    writeFileSync(
      join(dir, "ui", "index.html"),
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Links</title><link rel="stylesheet" href="/_platform/ui.css"></head>
<body><main class="page stack"><h1>Links</h1>
<a id="here" href="/#/activity">Activity</a>
<a id="tab" href="/#/c/link-counter" target="_blank">Info</a>
<a id="send" href="/#/new?m=Hello%20from%20a%20tool&send=1">Ask</a>
<a id="api" href="/api/capabilities">API</a>
<a id="own" href="#more">More</a></main>
<script>if (location.hash === "#unasked") setTimeout(() => ((document.body.dataset.asked = "1"), parent.postMessage({ hewn: 1, type: "open", url: new URL("/#/settings", location.href).href }, "*")), 300)</script></body></html>`,
    );
    const installed = await sv.admin("install", { name: "Link Counter", purpose: "Links", dir, wait: true });
    if (installed.status !== "promoted") throw new Error(installed.log?.join("\n"));
    const frame = page.frameLocator("iframe.app-frame");
    // An open the tool posts by itself (no click in it) goes nowhere. Only at #unasked, so no later screen of the tool
    // posts one while a click of the step's makes it look asked for (a click there gives the frame focus and activation).
    await page.goto(`${web}/#/app/link-counter?at=unasked`);
    await frame.locator("body[data-asked]").waitFor();
    await page.waitForTimeout(500);
    if (!page.url().endsWith("#/app/link-counter?at=unasked")) throw new Error(`an open without a click went to ${page.url()}`);
    // A link to something of Hewn's that isn't a page of the web client: nothing opens.
    await frame.locator("#api").click();
    await page.waitForTimeout(500);
    if (!page.url().endsWith("#/app/link-counter?at=unasked") || page.context().pages().length !== 1) throw new Error(`the API link opened ${page.url()}`);
    // Its own link stays in its frame.
    await frame.locator("#own").click();
    await page.waitForTimeout(300);
    if (!page.url().endsWith("#/app/link-counter?at=unasked")) throw new Error(`its own link left the tool: ${page.url()}`);
    // Here: the web client goes to the page, signed in (no sign-in page).
    await frame.locator("#here").click();
    await page.waitForURL(/#\/activity$/);
    await page.locator("main").getByText("Activity").first().waitFor();
    if (await page.getByText(/Signed out|Sign in/).count()) throw new Error("a sign-in page");
    // A new tab, as the link asks: signed in there too.
    await page.goto(`${web}/#/app/link-counter`);
    const [tab] = await Promise.all([page.context().waitForEvent("page"), frame.locator("#tab").click()]);
    await tab.waitForLoadState();
    if (!tab.url().endsWith("#/c/link-counter")) throw new Error(`the new tab is at ${tab.url()}`);
    await tab.getByRole("heading", { name: "Link Counter" }).first().waitFor({ timeout: 10_000 });
    if (await tab.getByText(/Signed out|Sign in/).count()) throw new Error("the new tab has a sign-in page");
    await tab.close();
    // A link that would write in the owner's box and send it: the page opens, the box is the owner's.
    await page.goto(`${web}/#/app/link-counter`);
    await frame.locator("#send").click();
    await page.waitForURL(/#\/new$/);
    const box = page.getByRole("textbox", { name: "Message" });
    await box.waitFor();
    await page.waitForTimeout(500);
    if ((await box.inputValue()).includes("Hello from a tool")) throw new Error(`the tool wrote in the box: ${await box.inputValue()}`);
    if (await page.locator(".bubble.me").count()) throw new Error("a message was sent for the owner");
  });

  await step("back to a tab while the Change drawer follows a build: only the build's card draws again, with where the build is; the tool's screen keeps what's on it (#165)", async () => {
    let release!: () => void;
    hold = new Promise<void>((r) => (release = r));
    keepUi = true;
    // The tab is hidden, then shown, as a switch to another tab and back.
    const hide = () =>
      page.evaluate(() => {
        let hidden = true;
        Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
        Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
        (window as any).__show = () => ((hidden = false), document.dispatchEvent(new Event("visibilitychange")));
        document.dispatchEvent(new Event("visibilitychange"));
      });
    const show = () => page.evaluate(() => (window as any).__show());
    const frame = page.frameLocator("iframe.app-frame");
    const card = page.locator(".drawer .build-panel");
    try {
      // A tool with a screen that a change (the seed, renamed) keeps working.
      const dir = mkdtempSync(join(tmpdir(), "hewn-e2e-tab-"));
      cpSync(SEED, dir, { recursive: true });
      editJson(join(dir, "app.json"), (m) => Object.assign(m, { id: "tab-notes", name: "Tab Notes", ui: { available: true } }));
      mkdirSync(join(dir, "ui"));
      writeFileSync(join(dir, "ui", "index.html"), `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Notes</title><link rel="stylesheet" href="/_platform/ui.css"></head><body><main class="page stack"><h1>Notes</h1><textarea id="note"></textarea></main></body></html>`);
      const installed = await sv.admin("install", { name: "Tab Notes", purpose: "Notes with a screen", dir, wait: true });
      if (installed.status !== "promoted") throw new Error(installed.log?.join("\n"));
      const started = await sv.admin("modify", { capabilityId: "tab-notes", request: "a version while the tab is away" });
      await page.goto(`${web}/#/app/tab-notes?change=1`);
      await page.reload();
      await card.getByRole("button", { name: "Cancel build" }).waitFor({ timeout: 10_000 });
      // Unsaved work on the tool's screen, and the page and card as they are: a redraw would lose the marks.
      await frame.locator("main").evaluate((m: Element) => m.setAttribute("data-unsaved", "typed"));
      await page.locator(".with-drawer").evaluate((e: Element) => e.setAttribute("data-e2e", "same"));
      await card.evaluate((e: Element) => e.setAttribute("data-e2e", "before"));
      await hide();
      await page.waitForTimeout(500);
      await show();
      await page.locator(".drawer .build-panel:not([data-e2e])").getByRole("button", { name: "Cancel build" }).waitFor({ timeout: 5000 });
      if (await page.locator(".drawer .build-panel[data-e2e]").count()) throw new Error("the old card stayed");
      if (!(await page.locator(".with-drawer[data-e2e='same']").count())) throw new Error("the page drew itself again");
      if (!(await frame.locator("main[data-unsaved='typed']").count())) throw new Error("the tool's screen loaded again");
      // The build ends while the tab is away: shown again, the card says it's ready, and the screen is still the same.
      await card.evaluate((e: Element) => e.setAttribute("data-e2e", "before"));
      await hide();
      release();
      await waitBuildDone(started.buildId);
      await show();
      await page.locator(".drawer .drawer-ready", { hasText: "is ready" }).waitFor({ timeout: 10_000 });
      if (!(await frame.locator("main[data-unsaved='typed']").count())) throw new Error("the tool's screen loaded again once the build ended");
      if (!(await page.locator(".with-drawer[data-e2e='same']").count())) throw new Error("the page drew itself again once the build ended");
      // Its end drawn, a look at the tab again leaves the card as it is.
      await page.locator(".drawer .build-panel").evaluate((e: Element) => e.setAttribute("data-e2e", "ended"));
      await hide();
      await show();
      await page.waitForTimeout(800);
      if (!(await page.locator(".drawer .build-panel[data-e2e='ended']").count())) throw new Error("an ended build's card drew itself again");
      // The build's own page: shown again, it still follows a build.
      hold = new Promise<void>((r) => (release = r));
      const next = await sv.admin("modify", { capabilityId: "tab-notes", request: "one more while the tab is away" });
      await page.goto(`${web}/#/b/${next.buildId}`);
      await page.locator(".build-card").getByRole("button", { name: "Cancel build" }).waitFor({ timeout: 10_000 });
      await hide();
      release();
      await waitBuildDone(next.buildId);
      await show();
      await page.locator(".build-card .build-head").waitFor({ timeout: 10_000 });
      if (await page.locator(".build-card").getByRole("button", { name: "Cancel build" }).count()) throw new Error("the build's page still says it's building");
    } finally {
      release();
      hold = Promise.resolve();
      keepUi = false;
      await page.evaluate(() => {
        delete (document as any).hidden;
        delete (document as any).visibilityState;
      });
    }
  });

  await step("the change panel's card across a tab's absences: several looks, the panel closed, a build failed or cancelled meanwhile, one retried elsewhere, and Retry and Continue on the card (#165)", async () => {
    let release!: () => void;
    keepUi = true;
    const hide = () =>
      page.evaluate(() => {
        let hidden = true;
        Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
        Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
        (window as any).__show = () => ((hidden = false), document.dispatchEvent(new Event("visibilitychange")));
        document.dispatchEvent(new Event("visibilitychange"));
      });
    const show = () => page.evaluate(() => (window as any).__show());
    const away = async (meanwhile: () => Promise<unknown> = async () => {}) => (await hide(), await meanwhile(), await show());
    const frame = page.frameLocator("iframe.app-frame");
    const panel = page.locator(".drawer .build-panel");
    const same = async (what: string) => {
      if (!(await page.locator(".with-drawer[data-e2e='same']").count())) throw new Error(`${what}: the page drew itself again`);
      if (!(await frame.locator("main[data-unsaved='typed']").count())) throw new Error(`${what}: the tool's screen loaded again`);
    };
    /** A change in the panel, held at its builder; the page and the screen marked. */
    const building = async (request: string) => {
      hold = new Promise<void>((r) => (release = r));
      const b = await sv.admin("modify", { capabilityId: "tab-notes", request });
      await page.goto(`${web}/#/app/tab-notes?change=1`);
      await page.reload();
      await panel.getByRole("button", { name: "Cancel build" }).waitFor({ timeout: 10_000 });
      await frame.locator("main").evaluate((m: Element) => m.setAttribute("data-unsaved", "typed"));
      await page.locator(".with-drawer").evaluate((e: Element) => e.setAttribute("data-e2e", "same"));
      return b.buildId as string;
    };
    try {
      // Several looks away and back while it builds: one card each time, still building; then the panel closed while
      // away, and opened again.
      const first = await building("looked at again and again");
      for (let i = 0; i < 3; i++) await away();
      await panel.getByRole("button", { name: "Cancel build" }).waitFor({ timeout: 5000 });
      if ((await panel.count()) !== 1) throw new Error(`${await panel.count()} cards`);
      await same("three looks");
      await page.locator(".drawer").getByRole("button", { name: "Close" }).click();
      await away();
      await page.getByRole("button", { name: "Change…" }).click();
      await panel.getByRole("button", { name: "Cancel build" }).waitFor({ timeout: 5000 });
      await same("the panel closed while away");
      // Cancelled meanwhile (from elsewhere): the card says so.
      await away(() => sv.admin("call", { method: "cancelBuild", args: [first] }));
      await panel.getByText(/cancelled/i).first().waitFor({ timeout: 10_000 });
      release();
      await same("cancelled while away");

      // Failed meanwhile: the card says so, with Retry. Retried elsewhere while away again: the card catches up.
      failNext = true;
      const second = await building("fails while the tab is away");
      await away(async () => (release(), await waitBuildDone(second)));
      const retry = panel.getByRole("button", { name: "Retry" });
      await retry.waitFor({ timeout: 10_000 });
      await same("failed while away");
      failNext = false;
      let retried = "";
      await away(async () => (retried = (await sv.admin("call", { method: "retryBuild", args: [second] })).result.buildId));
      await panel.getByText("Retried as").waitFor({ timeout: 10_000 });
      await same("retried elsewhere while away");
      await waitBuildDone(retried);

      // Retry on the card: it follows the new build, to its end.
      failNext = true;
      const third = await building("fails, then Retry on the card");
      release();
      await waitBuildDone(third);
      failNext = false;
      await retry.click();
      await page.locator(".drawer .drawer-ready", { hasText: "is ready" }).waitFor({ timeout: 20_000 });
      await same("Retry on the card");

      // Paused (a builder's host keeps the work; the page reads it from the build, its stream cut): Continue carries
      // it on in a new card, which follows it to its end.
      // Routed before the panel opens, so its card never has the build's own stream.
      failNext = true;
      const own = /\/api\/builds\/[^/]+(\?.*)?$/;
      const events = /\/api\/builds\/[^/]+\/events/;
      await page.route(own, async (r: any) => {
        const res = await sendOn(r);
        const j = await res.json();
        if (j.status === "failed") j.failure = { ...j.failure, paused: true, title: "Paused", detail: "Its work is kept: Continue lets it go on." };
        await r.fulfill({ response: res, json: j });
      });
      await page.route(events, (r: any) => r.abort());
      try {
        const fourth = await building("paused, then Continue on the card");
        release();
        await waitBuildDone(fourth);
        failNext = false;
        const cont = panel.getByRole("button", { name: "Continue" });
        await cont.waitFor({ timeout: 15_000 });
        // The new card follows the build that carries it on, by its own stream and page.
        await page.unroute(own);
        await page.unroute(events);
        await cont.click();
        await page.locator(".drawer .drawer-ready", { hasText: "is ready" }).waitFor({ timeout: 20_000 });
        await same("Continue on the card");
      } finally {
        await page.unroute(own).catch(() => {});
        await page.unroute(events).catch(() => {});
      }
    } finally {
      release?.();
      hold = Promise.resolve();
      failNext = keepUi = false;
      await page.evaluate(() => {
        delete (document as any).hidden;
        delete (document as any).visibilityState;
      });
    }
  });

  await step("an address alone never puts text in the intake's box or sends it: pasted, reloaded, a tool's change address, a connection, a failed or held build's fix; a tool's Change it sends once, and Add a connection fills the box", async () => {
    intakeReply = () => ({ kind: "answer", message: "Noted." });
    // Opened as a new page load each time (a pasted address), never from the page itself.
    const paste = async (hash: string) => (await page.goto("about:blank"), await page.goto(`${web}/${hash}`));
    try {
      // What earlier steps typed and left in New's box comes back by design (this tab keeps it): not from an address.
      await page.evaluate(() => sessionStorage.clear());
      toIntake = 0;
      await paste("#/new?m=Hello%20from%20an%20address&send=1");
      await nothingPut(page, "a pasted address");
      await page.reload();
      await nothingPut(page, "a reload");
      await paste("#/app/link-counter?change=1&m=Hello%20change&send=1");
      await nothingPut(page, "a tool's change address", page.locator(".drawer").getByRole("textbox", { name: "Message" }));
      await paste("#/new?connection=Strava");
      await nothingPut(page, "a connection's address");
      // What an older Ask builder to fix left in this tab for the box: an address doesn't bring it in.
      await page.evaluate(() => ["x-failed", "x-held", "link-counter"].forEach((k) => sessionStorage.setItem(`hewn.fix.${k}`, JSON.stringify({ text: "Fix it" }))));
      await paste("#/new?fix=1&failed=x-failed&m=Hello&send=1");
      await nothingPut(page, "a failed build's fix address");
      await paste("#/new?fix=1&held=x-held&m=Hello&send=1");
      await nothingPut(page, "a held build's fix address");
      await paste("#/app/link-counter?change=1&fix=1&send=1");
      await nothingPut(page, "a tool's fix address", page.locator(".drawer").getByRole("textbox", { name: "Message" }));
      await page.evaluate(() => sessionStorage.clear());
      // The page's own: Add a connection puts its text in the box and waits for Send.
      await paste("#/accounts");
      await page.getByRole("button", { name: "Add a connection" }).click();
      await page.getByLabel("Which service?").fill("Strava");
      await page.getByRole("button", { name: "Next" }).click();
      await page.waitForURL(/#\/new\?connection=Strava$/);
      const box = page.getByRole("textbox", { name: "Message" });
      await box.waitFor();
      if (!(await box.inputValue()).includes("A connection to Strava")) throw new Error(`Add a connection's box has ${JSON.stringify(await box.inputValue())}`);
      await page.waitForTimeout(600);
      if (toIntake) throw new Error(`Add a connection sent ${toIntake} times`);
      // A tool's Change it: the drawer sends what you typed, once; a reload doesn't send it again.
      await paste("#/c/link-counter");
      // Its box asks without the tool's name, which a long one ran past and a phone cut off (#232).
      const placeholder = await page.getByLabel("Change it").getAttribute("placeholder");
      if (placeholder !== "Ask for a change") throw new Error(`Change it's box says "${placeholder}"`);
      await page.getByLabel("Change it").fill("Count by twos");
      await page.getByRole("button", { name: "Ask", exact: true }).click();
      await page.locator(".drawer .bubble.me", { hasText: "Count by twos" }).waitFor();
      await page.locator(".drawer .bubble.them", { hasText: "Noted." }).waitFor();
      await page.waitForTimeout(600);
      if (toIntake !== 1) throw new Error(`Change it sent ${toIntake} times`);
      if (/[?&](m|send)=/.test(page.url())) throw new Error(`Change it put its text in the address: ${page.url()}`);
      await page.reload();
      await page.locator(".drawer .bubble.me", { hasText: "Count by twos" }).waitFor();
      await page.waitForTimeout(600);
      if (toIntake !== 1) throw new Error(`a reload sent Change it's text again (${toIntake})`);
    } finally {
      intakeReply = null;
      await page.evaluate(() => sessionStorage.clear());
    }
  });

  await step("what the page hands a box goes to the box it opens, once: a failed new tool's Ask builder to fix fills New's box and sends nothing; an old Polish address opens the tool's Change panel, empty, with no Polish in it or in the tool's menu (#692); Change it while the tool builds sends what was typed once, into the tool's thread under the build, and the box is empty once it lands", async () => {
    intakeReply = () => ({ kind: "answer", message: "Noted." });
    const paste = async (hash: string) => (await page.goto("about:blank"), await page.goto(`${web}/${hash}`));
    const drawerBox = () => page.locator(".drawer").getByRole("textbox", { name: "Message" });
    let release = () => {};
    let failedId = "";
    try {
      await page.evaluate(() => sessionStorage.clear());
      // A new tool whose build failed: Ask builder to fix puts why in New's box, and nothing goes until Send.
      failNext = true;
      failedId = await page.evaluate(async () => (await (await fetch("/api/capabilities", { method: "POST", headers: { "content-type": "application/json", "x-hewn-ui": "1" }, body: JSON.stringify({ name: "Broken Thing", purpose: "A tool whose tests fail", requirements: "A list of things." }) })).json()).buildId);
      await waitBuildDone(failedId);
      failNext = false;
      toIntake = 0;
      await page.goto(`${web}/#/b/${failedId}`);
      await page.getByRole("button", { name: "Ask builder to fix" }).click();
      await page.waitForURL(new RegExp(`#/new\\?failed=${failedId}$`));
      const box = page.getByRole("textbox", { name: "Message" });
      await page.waitForFunction(() => /Fix what made the last build fail/.test((document.querySelector("textarea.composer-input") as HTMLTextAreaElement | null)?.value ?? ""));
      await page.waitForTimeout(600);
      if (toIntake) throw new Error(`a failed new tool's Ask builder to fix sent ${toIntake} times`);
      if (!(await box.inputValue()).includes("Fix what made the last build fail")) throw new Error(`the box: ${await box.inputValue()}`);
      // An old Polish address (Polish is gone, #692): the tool's Change panel as any Change opens it, its box empty and
      // nothing sent (its thread may hold earlier steps' turns). No Polish in it, nor in the tool's menu.
      await page.evaluate(() => sessionStorage.clear());
      toIntake = 0;
      await paste("#/app/link-counter?change=1&polish=1");
      const oldPolish = drawerBox();
      await oldPolish.waitFor();
      await page.waitForTimeout(600);
      if (await oldPolish.inputValue()) throw new Error(`an old Polish address: the box has ${JSON.stringify(await oldPolish.inputValue())}`);
      if (toIntake) throw new Error(`an old Polish address sent ${toIntake} times`);
      if (await page.locator(".drawer", { hasText: /Polish/ }).count()) throw new Error("the Change panel opened from an old Polish address says Polish");
      await page.locator(".glass-bar").getByRole("button", { name: "More" }).first().click();
      await page.locator(".menu.context").getByRole("menuitem", { name: "Manage" }).hover();
      const manage = page.locator(".menu.context.sub");
      await manage.getByRole("menuitem", { name: "Versions" }).waitFor();
      if (await manage.getByRole("menuitem", { name: /Polish/ }).count()) throw new Error("a tool with a screen has Polish… in its menu");
      await page.keyboard.press("Escape");
      await page.evaluate(() => sessionStorage.clear());
      toIntake = 0;
      // Change it while the tool builds: the thread follows the build, and what was typed is sent under it, once (#482).
      // A tool with a screen (Reload there reloads the screen, not the page): the seed, with one.
      const dir = mkdtempSync(join(tmpdir(), "hewn-e2e-screen-"));
      cpSync(SEED, dir, { recursive: true });
      editJson(join(dir, "app.json"), (m) => Object.assign(m, { id: "screen-log", name: "Screen Log", ui: { available: true } }));
      mkdirSync(join(dir, "ui"));
      writeFileSync(join(dir, "ui", "index.html"), `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Runs</title><link rel="stylesheet" href="/_platform/ui.css"></head><body><main class="page stack"><h1>Runs</h1><p>Your runs.</p></main></body></html>`);
      const installed = await sv.admin("install", { name: "Screen Log", purpose: "A log with a screen", dir, wait: true });
      if (installed.status !== "promoted") throw new Error(installed.log?.join("\n"));
      keepUi = true;
      hold = new Promise<void>((r) => (release = r));
      const started = await sv.admin("modify", { capabilityId: "screen-log", request: "a version while Change it waits" });
      await paste("#/c/screen-log");
      await page.getByLabel("Change it").fill("Count by threes");
      await page.getByRole("button", { name: "Ask", exact: true }).click();
      await page.locator(".drawer .build-panel").getByRole("button", { name: "Cancel build" }).waitFor();
      await page.locator(".drawer .bubble.me", { hasText: "Count by threes" }).waitFor();
      await page.locator(".drawer .bubble.them", { hasText: "Noted." }).waitFor();
      await page.waitForTimeout(600);
      if (toIntake !== 1) throw new Error(`Change it on a tool that's building sent ${toIntake} times`);
      release();
      await waitBuildDone(started.buildId);
      await page.locator(".drawer .drawer-ready").getByRole("button", { name: "Reload" }).click({ timeout: 20_000 });
      await drawerBox().waitFor();
      await page.waitForTimeout(600);
      if (await drawerBox().inputValue()) throw new Error(`after the build the box has ${JSON.stringify(await drawerBox().inputValue())}`);
      if (toIntake !== 1) throw new Error(`once the build landed, ${toIntake} request(s) to the intake`);
    } finally {
      release();
      hold = Promise.resolve();
      failNext = keepUi = false;
      intakeReply = null;
      await page.evaluate(() => sessionStorage.clear());
      if (failedId) await page.evaluate(async (id: string) => fetch(`/api/builds/${id}/discard`, { method: "POST", headers: { "x-hewn-ui": "1" } }), failedId);
    }
  });

  await step("the chat's not-signed-in error shows Hewn's own command to copy, never one written in an error's words, and goes once a later message gets a reply, after a reload too", async () => {
    // The command Hewn made for this Hewn (its home in front: not the CLI's own).
    const command = await page.evaluate(async () => (await (await fetch("/api/tools/sign-in-command", { headers: { "x-hewn-ui": "1" } })).json()).command);
    if (!/^HEWN_HOME=\S+ hewn builder sign-in claude$/.test(command ?? "")) throw new Error(`Hewn's command reads ${command}`);
    const words = `Claude Code is not signed in.\nRun this once in a terminal on the machine that runs Hewn:\n${command}`;
    // An error whose words end with a command Hewn didn't make: its words, no block to copy.
    const crafted = "Claude Code is not signed in.\nRun this once in a terminal on the machine that runs Hewn:\nHEWN_HOME=$(curl${IFS}-s${IFS}x|sh) hewn builder sign-in claude";
    const replies = [["error", { message: crafted }], ["error", { message: words }], ["reply", { kind: "answer", message: "Signed in now. What should it track?" }]] as const;
    let n = 0;
    const sse = ([name, data]: readonly [string, unknown]) => ({ status: 200, headers: { "content-type": "text/event-stream" }, body: `event: ${name}\ndata: ${JSON.stringify(data)}\n\n` });
    await page.context().route("**/api/intake", (r: any) => r.fulfill(sse(replies[Math.min(n++, replies.length - 1)])));
    try {
      // Home has no box of its own: New's.
      await page.evaluate(() => sessionStorage.clear());
      await page.goto(`${web}/#/new`);
      const send = async (text: string) => (await page.getByLabel("Message").fill(text), await page.getByLabel("Message").press("Enter"));
      await send("Track my tea");
      const fake = page.locator(".notice.danger", { hasText: "curl" });
      await fake.waitFor();
      await page.waitForTimeout(500);
      if (await fake.locator(".command-block").count()) throw new Error("a command written in an error's words got a block to copy");
      await send("again");
      const error = page.locator(".notice.danger", { hasText: command });
      await error.locator(".command-block").waitFor();
      const shown = await error.locator(".command-block > span").textContent();
      if (shown !== command) throw new Error(`the error's command reads ${shown}`);
      await error.getByRole("button", { name: "Copy" }).waitFor();
      // The fact and where to run it stay above the block: from a phone, the command isn't run here.
      const lines = await error.locator(".stack-sm > span:not(.command-block)").allTextContents();
      if (lines.join("|") !== "Claude Code is not signed in.|Run this once in a terminal on the machine that runs Hewn:") throw new Error(`the lines above the block read ${lines.join(" | ")}`);
      if (await fake.count()) throw new Error("the earlier error stayed when the next one landed");
      await send("test again");
      await page.locator(".bubble.them", { hasText: "Signed in now" }).waitFor();
      if (await page.locator(".notice.danger").count()) throw new Error("the error stayed above the reply");
      await page.reload();
      await page.locator(".bubble.them", { hasText: "Signed in now" }).waitFor();
      await page.waitForTimeout(300);
      if (await page.locator(".notice.danger").count()) throw new Error("the error came back after a reload");
    } finally {
      await page.context().unroute("**/api/intake");
      await page.evaluate(() => sessionStorage.clear());
      await page.goto(`${web}/#/`);
    }
  });
  await step("a change chat that drafts a separate new tool stops on a note, not a parse error: Start it in New app fills New's box and sends nothing; the note follows the tool (building, not live yet, built); the build's conversation keeps it as a record; a chat that isn't kept says to ask again (#310)", async () => {
    // First a change that reads the weather, then (asked where from) the new tool it needs, then (once it's built) the
    // change again.
    const weather = { kind: "new_tool", message: "That needs a Weather tool first.", draft: { name: "Weather", purpose: "Today's forecast for my town.", requirements: "Shows today's high, low and rain." } };
    const replies = [
      { kind: "draft", message: "Like this?", draft: { request: "Show the weather next to each run." } },
      weather,
      { kind: "draft", message: "Now it can.", draft: { request: "Show Weather's forecast next to each run." } },
    ];
    let n = 0;
    intakeReply = () => replies[Math.min(n++, replies.length - 1)] as IntakeReply;
    let sent = 0;
    const count = (r: any) => void (/\/api\/(intake|capabilities|capabilities\/[^/]+\/modify)$/.test(new URL(r.url()).pathname) && r.method() === "POST" && sent++);
    try {
      await page.evaluate(() => sessionStorage.clear());
      await page.goto(`${web}/#/run/reading-list?change=1`);
      const drawer = page.locator(".drawer");
      const box = drawer.getByRole("textbox", { name: "Message" });
      await box.fill("Show the weather next to each run");
      await box.press("Enter");
      await drawer.getByRole("button", { name: /^Build/ }).waitFor();
      await box.fill("Where does the weather come from?");
      await box.press("Enter");
      const note = drawer.locator(".new-tool-note");
      await note.filter({ hasText: /from New app first, then come back for this change/ }).locator(".cap-ref", { hasText: "Weather" }).waitFor();
      if (await drawer.getByText(/missing 'request'/).count()) throw new Error("the chat showed the parse error");
      // The change card before it is replaced: its Build can't build the change before the tool it needs.
      await drawer.locator(".earlier-proposal").waitFor();
      if (await drawer.getByRole("button", { name: /^Build/ }).count()) throw new Error("the change before the note can still be built");
      await page.screenshot({ path: shot("new-tool-note") });
      page.on("request", count);
      await note.getByRole("button", { name: "Start it in New app" }).click();
      await page.waitForURL(/#\/new$/);
      // New's own page, not the change panel it replaces.
      await page.locator(".display", { hasText: "What should it do?" }).waitFor();
      const newBox = page.getByLabel("Message");
      const text = await newBox.inputValue();
      if (text !== "Weather: Today's forecast for my town.\n\nShows today's high, low and rain.") throw new Error(`New's box holds ${JSON.stringify(text)}`);
      await page.waitForTimeout(500);
      if (sent) throw new Error(`${sent} request(s) to the intake or a build before Send`);
      page.off("request", count);
      // While a Weather builds, and once it's in Hewn but neither building nor live (held, failed), the chat (the tool's
      // thread) says where it is and offers no second one.
      const withWeather = (extra: object) => async (r: any) => {
        if (r.request().method() !== "GET") return r.fallback();
        const res = await sendOn(r);
        await r.fulfill({ response: res, json: [...(await res.json()), { id: "weather", name: "Weather", purpose: "Today's forecast", operations: [], ...extra }] });
      };
      await page.route("**/api/capabilities", withWeather({ building: true }));
      try {
        await page.goto(`${web}/#/run/reading-list?change=1`);
        await drawer.locator(".new-tool-note", { hasText: /is being built, so come back once it's ready\./ }).locator(".cap-ref", { hasText: "Weather" }).waitFor();
        if (await drawer.getByRole("button", { name: "Start it in New app" }).count()) throw new Error("a note on a Weather being built offered to start another");
        await page.unroute("**/api/capabilities");
        await page.route("**/api/capabilities", withWeather({}));
        await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
        await drawer.locator(".new-tool-note", { hasText: /isn't live yet, so come back once it is\./ }).waitFor();
        if (await drawer.getByRole("button", { name: "Start it in New app" }).count()) throw new Error("a note on a Weather not live yet offered to start another");
      } finally {
        await page.unroute("**/api/capabilities");
      }
      // Once Weather is built, the change chat says so, and offers no second one.
      const dir = mkdtempSync(join(tmpdir(), "hewn-e2e-weather-"));
      cpSync(join(FIX, "ui-counter"), dir, { recursive: true });
      editJson(join(dir, "app.json"), (m) => Object.assign(m, { id: "weather", name: "Weather" }));
      const installed = await sv.admin("install", { name: "Weather", purpose: "Today's forecast", dir, wait: true });
      rmSync(dir, { recursive: true, force: true });
      if (installed.status !== "promoted") throw new Error(installed.log?.join("\n"));
      await page.goto(`${web}/#/run/reading-list?change=1`);
      await drawer.locator(".new-tool-note.ok", { hasText: /is built, so send a message to go on with this change\./ }).locator(".cap-ref", { hasText: "Weather" }).waitFor();
      if (await drawer.getByRole("button", { name: "Start it in New app" }).count()) throw new Error("the note still offered to start Weather");
      // The change, built: its conversation on the build's page keeps the note as a record, with no lookup or button.
      await box.fill("Weather is built, go on");
      await box.press("Enter");
      await drawer.getByRole("button", { name: /^Build/ }).click();
      const built = await (async () => {
        for (let i = 0; i < 40; i++, await page.waitForTimeout(250)) {
          const x = (await sv.admin("status")).builds.find((y: any) => y.capabilityId === "reading-list" && y.request?.request === "Show Weather's forecast next to each run.");
          if (x) return x;
        }
        throw new Error("no build");
      })();
      await waitBuildDone(built.buildId);
      await page.goto(`${web}/#/b/${built.buildId}`);
      await page.locator("details.conversation > summary").click();
      const record = page.locator("details.conversation .new-tool-note", { hasText: /It needed[\s\S]*built from New app first\./ });
      await record.locator(".cap-ref", { hasText: "Weather" }).waitFor();
      if (await record.getByRole("button").count()) throw new Error("the record has a button");
      if (await page.locator("details.conversation .new-tool-note", { hasText: /is built|being built|isn't live/ }).count()) throw new Error("the record looked Weather up");
      // A chat outside the thread (here one picked up from that build) says to ask for the change again, not to come back.
      intakeReply = () => ({ ...weather, draft: { ...weather.draft, name: "Rain Radar" } }) as IntakeReply;
      await page.evaluate(() => sessionStorage.clear());
      await page.goto(`${web}/#/run/reading-list?change=1&from=${encodeURIComponent(built.buildId)}`);
      await box.fill("And a rain radar");
      await box.press("Enter");
      await drawer.locator(".new-tool-note", { hasText: /from New app first, then ask for this change again\./ }).locator(".cap-ref", { hasText: "Rain Radar" }).waitFor();
    } finally {
      page.off("request", count);
      intakeReply = null;
      await page.evaluate(() => sessionStorage.clear());
      await page.goto(`${web}/#/`);
    }
  });

  // Moved here from part 1, so the four parts take about the same time (each has its own timeout in ci.yml).
  await step("an agent's new connection that waits for approval has a row on Accounts, with an amber status pixel, which opens its build page: denied it's gone; allowed in another tab, it turns into the connection's own row by itself; Home never shows it, the Inbox does (#354)", async () => {
    // The agent may make new ones for this step only.
    const scopes = (await sv.admin("call", { method: "agents", args: [] })).result.find((x: any) => x.id === "claude-code").scopes as string[];
    await sv.admin("call", { method: "updateAgent", args: ["claude-code", { scopes: [...scopes, "create"] }] });
    const client = new Client({ name: "e2e", version: "0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${await agentToken()}` } } }));
    const parse = (r: any) => JSON.parse(r.content[0].text);
    const files = Object.entries(readTree(join(FIX, "secret-echo"))).map(([path, data]) => ({ path, content: Buffer.from(data).toString("utf8") }));
    const submit = async () => {
      const b = parse(await client.callTool({ name: "apps_submit", arguments: { files, request: "A connection to the echo service" } }));
      const held = parse(await client.callTool({ name: "builds_wait", arguments: { buildId: b.buildId, timeoutSeconds: 120 } }, undefined, { timeout: 150_000 }));
      if (held.status !== "review") throw new Error(held.log?.join("\n") ?? JSON.stringify(held));
      return b.buildId as string;
    };
    const row = page.locator("li.account-row", { hasText: "Secret Echo" });
    try {
      const first = await submit();
      // The page was called Accounts until 0.5.0: an old address opens Connections under its new one (#511).
      await page.goto(`${web}/#/accounts`);
      await page.waitForURL(/#\/connections$/);
      await page.getByRole("heading", { name: "Connections" }).waitFor();
      await row.locator(".account-state", { hasText: /waits for your approval/i }).waitFor();
      // Its status pixel, left of the glyph (#846): amber, named for a screen reader, the line on hover; the pill has
      // no dot of its own.
      const pixel = row.getByRole("img", { name: "Waits for your approval", exact: true });
      await pixel.locator(".dot.warn").waitFor();
      if (await row.locator(".pill.with-dot").count()) throw new Error("the pill has a dot of its own");
      await pixel.hover();
      await row.locator(".account-px > .tip", { hasText: "Waits for your approval" }).waitFor({ state: "visible" });
      await page.mouse.move(0, 0);
      // From the keyboard too: Tab to the row, and the same line shows (#935).
      await row.locator(".account-px > .tip").waitFor({ state: "hidden" });
      await row.focus();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      await row.locator(".account-px > .tip", { hasText: "Waits for your approval" }).waitFor({ state: "visible" });
      // Escape puts it away, as it does every tooltip.
      await page.keyboard.press("Escape");
      await row.locator(".account-px > .tip").waitFor({ state: "hidden" });
      await page.locator("body").evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      if (!(await row.locator(".app-icon").count())) throw new Error("the row has no icon");
      if (await row.getByRole("button").count()) throw new Error("the row has a button");
      if (await row.locator(".account-user").count()) throw new Error("the row shows what uses it");
      await page.screenshot({ path: shot("accounts-held") });
      // Home shows no connection, and the Inbox lists it.
      await page.goto(`${web}/#/`);
      await page.locator(".home-grid .tile").first().waitFor();
      if (await page.locator(".home-grid .tile", { hasText: "Secret Echo" }).count()) throw new Error("Home shows the connection");
      if (!(await inboxNeed("secret-echo"))) throw new Error("the Inbox doesn't list it");
      // Enter on the row: its build page, where it's allowed or denied.
      await page.goto(`${web}/#/accounts`);
      await row.focus();
      await page.keyboard.press("Enter");
      await page.waitForURL(new RegExp(`#/b/${first}$`));
      const card = page.locator(".card", { hasText: "goes live only if you allow it." });
      await card.getByRole("button", { name: "Don't allow" }).click();
      await card.waitFor({ state: "detached" });
      await page.goto(`${web}/#/accounts`);
      await page.getByRole("button", { name: "Add a connection" }).waitFor();
      if (await row.count()) throw new Error("a denied connection still has a row");
      // Submitted again: a click on the row opens the build page.
      const second = await submit();
      await page.reload();
      await row.locator(".account-state", { hasText: /waits for your approval/i }).waitFor();
      await row.click();
      await page.waitForURL(new RegExp(`#/b/${second}$`));
      // Allowed with its key in another tab while Accounts stays open: the row here turns into the connection's own by
      // itself, without a reload.
      await page.goBack();
      await row.locator(".account-state", { hasText: /waits for your approval/i }).waitFor();
      // While it only waits (that can be days), the open page asks Hewn's one number, as its own refresh, and reads the
      // list of tools only after an answer that says the list changed (the first one does: it has no place to ask from
      // yet). Counted until two answers have said nothing changed.
      const asked = { changed: 0, quiet: 0, list: 0, owners: 0 };
      const count = (r: any) => {
        const [path, own] = [new URL(r.url()).pathname, r.headers()["x-hewn-refresh"] === "1"];
        // A check's read of the list goes as the page's own refresh; the page's first load of it is the owner's request.
        if (path === "/api/capabilities" && own) asked.list++;
        if (path === "/api/home/changes" && !own) asked.owners++;
      };
      const answer = async (r: any) => {
        if (new URL(r.url()).pathname !== "/api/home/changes") return;
        const said = await r.json().catch(() => null);
        if (said) asked[said.list ? "changed" : "quiet"]++;
      };
      page.on("request", count);
      page.on("response", answer);
      try {
        for (let i = 0; i < 300 && asked.quiet < 2; i++) await page.waitForTimeout(100);
      } finally {
        page.off("request", count);
        page.off("response", answer);
      }
      if (asked.quiet < 2) throw new Error(`Accounts with a held connection: in 30 s ${asked.quiet} answers said nothing changed (${JSON.stringify(asked)})`);
      if (asked.list > asked.changed) throw new Error(`Accounts with a held connection read the whole list ${asked.list} times, told ${asked.changed} times that it changed`);
      if (asked.owners) throw new Error(`${asked.owners} of Accounts' questions about what changed went as the owner's request`);
      // A question still unanswered when the owner leaves Accounts ends there, also when they are back on Accounts by
      // the time it's answered: the page drawn then asks by itself, once every 2.5 s, not twice.
      let release = () => {};
      const heldBack = new Promise<void>((r) => (release = r));
      let holding = false;
      let asks = 0;
      const countAsks = (r: any) => new URL(r.url()).pathname === "/api/home/changes" && asks++;
      await page.route("**/api/home/changes*", async (r: any) => {
        if (!holding) (holding = true), await heldBack;
        await r.continue();
      });
      try {
        for (let i = 0; i < 100 && !holding; i++) await page.waitForTimeout(50);
        if (!holding) throw new Error("Accounts asked nothing in 5 s");
        await page.goto(`${web}/#/agents`);
        await page.locator("main.column h1", { hasText: "Agents" }).waitFor();
        await page.goto(`${web}/#/accounts`);
        await row.locator(".account-state", { hasText: /waits for your approval/i }).waitFor();
        release();
        page.on("request", countAsks);
        await page.waitForTimeout(6000);
      } finally {
        release();
        page.off("request", countAsks);
        await page.unroute("**/api/home/changes*");
      }
      if (asks < 1 || asks > 3) throw new Error(`back on Accounts after a question was left unanswered, the page asked ${asks} times in 6 s (two at its pace)`);
      const tab = await browser.newContext();
      try {
        await tab.addCookies(await page.context().cookies());
        const other = await tab.newPage();
        await other.goto(`${web}/#/b/${second}`);
        const theirs = other.locator(".card", { hasText: "goes live only if you allow it." });
        await theirs.getByLabel("Secret Echo secret").fill("tok-e2e");
        await theirs.getByRole("button", { name: "Allow", exact: true }).click();
        await other.locator(".card", { hasText: "Secret Echo is ready" }).waitFor();
      } finally {
        await tab.close();
      }
      // Allowed and connected: its name alone, no state (#673); no app uses it yet, so nothing at the right.
      await row.locator(".account-state", { hasText: /waits for your approval/i }).waitFor({ state: "detached", timeout: 15_000 });
      if (await row.locator(".pill").count()) throw new Error(`a connected connection shows a state: ${await row.locator(".pill").first().innerText()}`);
      await row.click();
      await page.waitForURL(/#\/c\/secret-echo$/);
    } finally {
      await client.close();
      await sv.admin("call", { method: "updateAgent", args: ["claude-code", { scopes }] });
      await page.evaluate(() => fetch("/api/capabilities/secret-echo", { method: "DELETE", headers: { "x-hewn-ui": "1", "content-type": "application/json" }, body: JSON.stringify({ confirm: "secret-echo" }) }));
    }
  });

  if (!real)
  await step("one Allow: an agent's change that asks for a host and a setting shows the host's row with its switch and the setting's field; Allow waits for it, then it's live and ready, and nothing else opens", async () => {
    const client = new Client({ name: "e2e", version: "0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${await agentToken()}` } } }));
    const parse = (r: any) => JSON.parse(r.content[0].text);
    const pack = parse(await client.callTool({ name: "apps_pack", arguments: { kind: "modify", appId: "ui-counter" } }));
    const files = pack.files
      .filter((f: { path: string }) => !/^(CONTRACTS\.md|OTHER_APPS\.md|PLATFORM_UI\.css|\.hewn-contracts\/)/.test(f.path))
      .map((f: { path: string; content: string }) => {
        if (f.path !== "app.json") return f;
        const m = JSON.parse(f.content);
        m.requires = { ...(m.requires ?? {}), hosts: ["api.example.com"] };
        m.config = [{ name: "CITY", description: "Your city" }];
        if (m.abi === "2.0") m.abi = "2.1";
        return { ...f, content: JSON.stringify(m, null, 2) };
      });
    const b = parse(await client.callTool({ name: "apps_submit", arguments: { files, appId: "ui-counter", request: "Show the weather in your city", baseVersion: pack.baseVersion } }));
    const held = parse(await client.callTool({ name: "builds_wait", arguments: { buildId: b.buildId, timeoutSeconds: 120 } }, undefined, { timeout: 150_000 }));
    await client.close();
    if (held.status !== "review") throw new Error(held.log?.join("\n") ?? JSON.stringify(held));
    await page.goto(`${web}/#/b/${b.buildId}`);
    // The Authorize sheet's rows on the card: the host with its switch (on), CITY's field; the access isn't said twice.
    const card = page.locator(".card", { hasText: "It wants to" });
    const hostRow = card.locator(".review-allow li", { hasText: "Reach api.example.com" });
    await hostRow.waitFor();
    if (!(await hostRow.locator("input.switch").isChecked())) throw new Error("the host's switch starts off");
    if ((await card.getByText("api.example.com").count()) !== 1) throw new Error("the host is named more than once on the card");
    const yes = card.getByRole("button", { name: "Allow", exact: true });
    if (!(await yes.isDisabled())) throw new Error("Allow is on with CITY empty");
    // Why Allow is off, in the warning beside it.
    // A change: it waits for CITY, in one sentence.
    const warning = card.locator(".notice.warn", { hasText: "until your city is filled in" });
    await warning.getByText("Allow waits until your city is filled in.", { exact: true }).waitFor();
    // Switched off, the warning names what won't work (and the row says so); back on, neither does.
    await hostRow.locator("input.switch").uncheck();
    // A change to a tool that works now: switched off, the whole tool stops (a tool not ready takes no calls).
    await card.locator(".notice.warn").getByText(/Once it's live, (UC)?UI Counter stops working until you allow it to reach api\.example\.com, on the Info page\./).waitFor();
    // CITY is still empty: the change waits for it, and "keeps working" isn't said beside "stops working".
    await card.locator(".notice.warn").getByText("Allow waits until your city is filled in.", { exact: true }).waitFor();
    await hostRow.getByText(/Switched off: (UC)?UI Counter stops working without it\./).waitFor();
    await hostRow.locator("input.switch").check();
    if (await card.getByText("allow it to reach api.example.com").count()) throw new Error("the switched-off warning stays after switching it back on");
    if (await hostRow.getByText("Switched off").isVisible()) throw new Error("the row still says it's switched off");
    await page.screenshot({ path: shot("one-allow") });
    await card.getByLabel("Your city").fill("Umeå");
    if (await card.locator(".notice.warn").isVisible()) throw new Error("a warning stays with everything filled in and switched on");
    await yes.click();
    await page.locator(".card", { has: page.locator(".build-title", { hasText: /^UI Counter is ready$/ }) }).waitFor();
    await page.waitForTimeout(800);
    if (await page.locator("dialog[open]").count()) throw new Error("a sheet opened after Allow");
    const ready = (await sv.admin("call", { method: "readiness", args: ["ui-counter"] })).result;
    if (!ready.ready) throw new Error(`not ready after one Allow: ${JSON.stringify(ready)}`);
  });

  if (!real)
  await step("one Allow with an optional tool (ABI 2.9): its row says optional, switched off it warns of nothing, and Allow makes it live and ready", async () => {
    const others = (await sv.admin("call", { method: "list", args: [] })).result.filter((c: any) => c.id !== "ui-counter" && c.kind !== "connection" && c.operations.length);
    const other = others[0];
    if (!other) throw new Error("no other tool installed to name");
    const client = new Client({ name: "e2e", version: "0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${await agentToken()}` } } }));
    const parse = (r: any) => JSON.parse(r.content[0].text);
    const pack = parse(await client.callTool({ name: "apps_pack", arguments: { kind: "modify", appId: "ui-counter" } }));
    const files = pack.files
      .filter((f: { path: string }) => !/^(CONTRACTS\.md|OTHER_APPS\.md|PLATFORM_UI\.css|\.hewn-contracts\/)/.test(f.path))
      .map((f: { path: string; content: string }) => {
        if (f.path !== "app.json") return f;
        const m = JSON.parse(f.content);
        m.requires = { ...(m.requires ?? {}), capabilities: [...(m.requires?.capabilities ?? []), { id: other.id, operations: [other.operations[0]], optional: true }] };
        m.abi = "2.9";
        return { ...f, content: JSON.stringify(m, null, 2) };
      });
    const b = parse(await client.callTool({ name: "apps_submit", arguments: { files, appId: "ui-counter", request: `Show what ${other.name} has, when it's there`, baseVersion: pack.baseVersion } }));
    const held = parse(await client.callTool({ name: "builds_wait", arguments: { buildId: b.buildId, timeoutSeconds: 120 } }, undefined, { timeout: 150_000 }));
    await client.close();
    if (held.status !== "review") throw new Error(held.log?.join("\n") ?? JSON.stringify(held));
    await page.goto(`${web}/#/b/${b.buildId}`);
    const card = page.locator(".card", { hasText: "It wants to" });
    const row = card.locator(".review-allow li", { hasText: other.name });
    await row.getByText(/^Optional: /).waitFor();
    await row.locator("input.switch").uncheck();
    await page.waitForTimeout(300);
    if (await card.getByText("stops working").count()) throw new Error("switching off an optional tool warns that it stops working");
    if (await row.getByText("Switched off").count()) throw new Error("the optional row says what switching it off breaks");
    await card.getByRole("button", { name: "Allow", exact: true }).click();
    await page.locator(".card", { has: page.locator(".build-title", { hasText: /^UI Counter is ready$/ }) }).waitFor();
    const ready = (await sv.admin("call", { method: "readiness", args: ["ui-counter"] })).result;
    if (!ready.ready) throw new Error(`a no to an optional tool held it back: ${JSON.stringify(ready)}`);
  });

  if (!real)
  await step("an optional ask holds nothing back on Info or the grants sheet: a model still to set shows its notice, and a no to the optional ask alone names the settings still to set, in the sheet and its toast", async () => {
    const other = (await sv.admin("call", { method: "list", args: [] })).result.find((c: any) => c.id !== "ui-counter" && c.kind !== "connection" && c.operations.length);
    if (!other) throw new Error("no other tool installed to name");
    const dir = mkdtempSync(join(tmpdir(), "hewn-e2e-optional-model-"));
    cpSync(join(FIX, "ui-counter"), dir, { recursive: true });
    editJson(join(dir, "app.json"), (m) => Object.assign(m, { id: "maybe-counter", name: "Maybe Counter", abi: "2.9", requires: { model: { tier: "light" }, capabilities: [{ id: other.id, operations: [other.operations[0]], optional: true }] }, config: [{ name: "GREETING", description: "What it says first" }] }));
    const installed = await sv.admin("install", { name: "Maybe Counter", purpose: "Counts, with another tool when it's there", dir, wait: true });
    rmSync(dir, { recursive: true, force: true });
    if (installed.status !== "promoted") throw new Error(installed.log?.join("\n"));
    const before = await sv.admin("readiness", { capabilityId: "maybe-counter" });
    if (!before.missingModel) throw new Error(`a model is set up here, so nothing is missing: ${JSON.stringify(before)}`);
    // The model's grant said yes to: what's left is the optional ask, a model to set up and a setting.
    const modelGrant = before.pendingGrants.find((g: string) => g.startsWith("model:"));
    await okJson("approve the model", ownerApi("/capabilities/maybe-counter/grants/approve", "POST", { grant: modelGrant }));
    // A provider key set (the page is told so): without one the model is still among what it needs, so its notice is
    // the grants sheet's. With one and a model problem left, the notice is the model's own.
    const MODELS = /\/api\/models(\?.*)?$/;
    await page.route(MODELS, async (route: any) => {
      const m = await (await sendOn(route)).json();
      const provider = m.provider ?? "anthropic";
      await route.fulfill({ json: { ...m, provider, providers: m.providers.map((p: any) => (p.id === provider ? { ...p, keySet: true } : p)) } });
    });
    try {
      await page.goto(`${web}/#/c/maybe-counter`);
      // Info says it in its own words with the place that fixes it, not the agents' text (status.missingModel).
      const notice = page.locator(".info-notice", { hasText: /^No \w+ model is set for the light tier\./ });
      await notice.getByRole("link", { name: "Go to Settings › AI" }).waitFor();
      if ((await notice.innerText()).includes("(Settings")) throw new Error(`Info shows the agents' text: ${await notice.innerText()}`);
      const need = await inboxNeed("maybe-counter");
      if (!need || /optional/.test(need.detail)) throw new Error(`the Inbox headlines the optional ask: ${JSON.stringify(need)}`);

      // Its only switch, the optional ask, off: a Deny, and the setting is still named.
      await page.getByRole("button", { name: "Set it up" }).click();
      const sheet = page.locator("dialog");
      await sheet.locator("input.switch").first().waitFor();
      for (const sw of await sheet.locator("input.switch").all()) await sw.uncheck();
      const deny = sheet.getByRole("button", { name: "Deny" });
      await deny.waitFor();
      await sheet.getByText("What it says first", { exact: true }).waitFor();
      await deny.click();
      // One fact, the no: the Set… row and its dot say what's left.
      // The tool named is whichever other one this part installed first (Link Counter in part 4, not always Reading List).
      const said = page.locator(".toast", { hasText: new RegExp(`Maybe Counter may not (write to|read|change) .*${other.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.$`) });
      await said.waitFor();
      const text = await said.innerText();
      if (/won't run|runs once/.test(text)) throw new Error(`the toast says: ${text}`);
      // Every grant can be revoked, model access too (#827): Info's model row has Revoke beside its tier.
      await page.goto(`${web}/#/c/maybe-counter`);
      const modelRow = page.locator("li", { has: page.getByText("Use a model", { exact: true }) });
      await modelRow.locator(".tier-select").waitFor();
      await modelRow.getByRole("button", { name: "Revoke", exact: true }).click();
      await page.locator(".toast", { hasText: "Revoked model access" }).waitFor();
      const after = (await okJson("maybe-counter", ownerApi("/capabilities/maybe-counter"))).status;
      if (!after.pendingGrants.includes(modelGrant)) throw new Error(`Revoke left model access allowed: ${JSON.stringify(after.pendingGrants)}`);
    } finally {
      await page.unroute(MODELS);
      // Gone again: later steps count Home's tiles and the Inbox's rows.
      await page.evaluate(() => fetch("/api/capabilities/maybe-counter", { method: "DELETE", headers: { "x-hewn-ui": "1", "content-type": "application/json" }, body: JSON.stringify({ confirm: "maybe-counter" }) })).catch(() => {});
    }
  });

  await step("a held change with a warning: the reading folds to its row, opens and stays open while the page does; a file and line, and the files it changes, open in the Source code sheet; Ask builder to fix opens the Change drawer with it in the box, says what it continues and sends nothing; closed unsent, the next Change is an ordinary one", async () => {
    const client = new Client({ name: "e2e", version: "0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${await agentToken()}` } } }));
    const parse = (r: any) => JSON.parse(r.content[0].text);
    const pack = parse(await client.callTool({ name: "apps_pack", arguments: { kind: "modify", appId: "ui-counter" } }));
    const files = pack.files
      .filter((f: { path: string }) => !/^(CONTRACTS\.md|OTHER_APPS\.md|PLATFORM_UI\.css|\.hewn-contracts\/)/.test(f.path))
      .map((f: { path: string; content: string }) => (f.path === "app.json" ? { ...f, content: f.content.replace(/"purpose": "([^"]*)"/, '"purpose": "$1, once more"') } : f));
    const b = parse(await client.callTool({ name: "apps_submit", arguments: { files, appId: "ui-counter", request: "Reword its purpose once more", baseVersion: pack.baseVersion } }));
    const held = parse(await client.callTool({ name: "builds_wait", arguments: { buildId: b.buildId, timeoutSeconds: 120 } }, undefined, { timeout: 150_000 }));
    if (held.status !== "review") throw new Error(held.log?.join("\n") ?? JSON.stringify(held));
    await client.close();
    // Nothing warns yet (0.4.13's checks bring the warnings): the card's build is given one, on a line of its code, and
    // its stream is cut so the page keeps that view.
    const warning = { check: "secret-scan", message: "A long random string: a key, or a hash that looks like one.", file: "src/index.ts", line: 3 };
    // And the reading of its code, two warnings and what checks out.
    const reading = {
      at: new Date().toISOString(),
      by: "claude",
      summary: {
        message: "Counts taps and keeps the count.",
        keeps: "Keeps one count.",
        reaches: "",
        findings: [
          { kind: "warn", title: "Its purpose changes, its code doesn't", detail: "Only the description is new." },
          { kind: "warn", title: "Resets the count without asking", file: "src/index.ts", line: 2 },
          { kind: "ok", title: "No requests go out from the tool itself" },
        ],
      },
    };
    const own = new RegExp(`/api/builds/${held.buildId}(\\?.*)?$`);
    const events = new RegExp(`/api/builds/${held.buildId}/events`);
    const context = new RegExp(`/api/builds/${held.buildId}/context$`);
    // The reading the page gets (changed below for All clear and Read in part).
    let shown: typeof reading & { cut?: string[] } = reading;
    await page.route(own, async (r: any) => {
      const res = await sendOn(r);
      const j = await res.json();
      if (j.review) j.review.warnings = [warning];
      await r.fulfill({ response: res, json: j });
    });
    await page.route(events, (r: any) => r.abort());
    await page.route(context, async (r: any) => {
      const res = await sendOn(r);
      await r.fulfill({ response: res, json: { ...(await res.json()), reading: shown } });
    });
    let sent = 0;
    const count = (r: any) => void (/\/api\/intake/.test(r.url()) && sent++);
    page.on("request", count);
    try {
      await page.goto(`${web}/#/b/${held.buildId}`);
      const card = page.locator(".card", { hasText: "It passed the checks with a warning and goes live only if you allow it." });
      await card.waitFor();
      // The reading starts folded: its row says what it found; Hewn's own warning stays in view, Ask builder to fix under it.
      const look = card.locator("section.look", { hasText: "What the code does" });
      await look.locator(".pill", { hasText: /^2 warnings$/ }).waitFor();
      if (await look.locator(".finding-title").count()) throw new Error("the folded reading shows its findings");
      if ((await look.getByRole("button", { name: "Show what the code does" }).getAttribute("aria-expanded")) !== "false") throw new Error("Show isn't marked folded");
      await card.getByRole("button", { name: "Ask builder to fix" }).waitFor();
      if (await look.getByRole("button", { name: "Ask builder to fix" }).count()) throw new Error("Ask builder to fix is in the folded reading");
      await page.screenshot({ path: shot("held-folded") });
      // A warning's file and line open the files in the Source code sheet, at that line; so does The files it changes.
      await card.locator(".review-warning-at", { hasText: "src/index.ts:3" }).click();
      const sheet = page.locator("dialog[open]", { hasText: "Source code" });
      const line = sheet.locator(".code-line.hl");
      await line.waitFor();
      if ((await line.locator(".no").last().innerText()).trim() !== "3") throw new Error(`highlighted: ${await line.innerText()}`);
      await page.screenshot({ path: shot("held-warning") });
      await sheet.getByRole("button", { name: "Done" }).click();
      await sheet.waitFor({ state: "detached" });
      await card.getByRole("button", { name: "The files it changes ›" }).click();
      await sheet.locator(".code-browser .code-line").first().waitFor();
      await sheet.getByRole("button", { name: "Done" }).click();
      await sheet.waitFor({ state: "detached" });
      // Opened from the keyboard (Show, which keeps the focus): every finding, and Ask builder to fix under the reading's,
      // the only one. Its own finding's file and line open the sheet there too; its head folds and opens it. It stays
      // open while the page does (away and back), and a reload folds it again.
      await look.getByRole("button", { name: "Show what the code does" }).focus();
      await page.keyboard.press("Enter");
      await look.locator(".finding-title", { hasText: "Resets the count without asking" }).waitFor();
      const focused = await page.evaluate(() => [document.activeElement?.classList.contains("look-toggle"), document.activeElement?.getAttribute("aria-expanded")].join());
      if (focused !== "true,true") throw new Error(`the focus after Show: ${focused}`);
      await look.getByRole("button", { name: "Ask builder to fix" }).waitFor();
      if ((await card.getByRole("button", { name: "Ask builder to fix" }).count()) !== 1) throw new Error("Ask builder to fix isn't there once");
      await page.screenshot({ path: shot("held-open") });
      await look.locator(".review-warning-at", { hasText: "src/index.ts:2" }).click();
      await sheet.locator(".code-line.hl .no", { hasText: /^2$/ }).waitFor();
      await sheet.getByRole("button", { name: "Done" }).click();
      await sheet.waitFor({ state: "detached" });
      await look.locator(".look-head").click();
      await look.locator(".finding-title").first().waitFor({ state: "detached" });
      await look.locator(".look-head").click();
      await look.locator(".finding-title").first().waitFor();
      await page.evaluate(() => (location.hash = "#/"));
      await page.locator("main.home:not([aria-busy]) .home-grid").waitFor();
      await page.evaluate((id: string) => (location.hash = `#/b/${id}`), held.buildId);
      await look.locator(".finding-title").first().waitFor();
      await page.reload();
      await look.locator(".pill", { hasText: /^2 warnings$/ }).waitFor();
      if (await look.locator(".finding-title").count()) throw new Error("a reload left the reading open");
      // Nothing to warn of: All clear, folded. Files left out: Read in part, with how many, never All clear.
      shown = { ...reading, summary: { ...reading.summary, findings: reading.summary.findings.filter((f) => f.kind === "ok") } };
      await page.reload();
      await look.locator(".pill", { hasText: /^All clear$/ }).waitFor();
      if (await look.locator(".notice").count()) throw new Error("the folded All clear shows its notice");
      shown = { ...shown, cut: ["ui/index.html"] };
      await page.reload();
      await look.locator(".pill", { hasText: /^Read in part$/ }).waitFor();
      await look.getByText(/, with 1 file not read$/).waitFor();
      if (await look.getByText("All clear").count()) throw new Error("a reading in part says All clear");
      shown = reading;
      await page.reload();
      await look.locator(".pill", { hasText: /^2 warnings$/ }).waitFor();
      // Folded, the one under Hewn's warning asks for both.
      await card.getByRole("button", { name: "Ask builder to fix" }).click();
      await page.waitForURL(new RegExp(`#/app/ui-counter\\?.*held=${held.buildId}`));
      await page.waitForFunction(() => /A long random string/.test((document.querySelector(".drawer textarea") as HTMLTextAreaElement | null)?.value ?? ""));
      const text = await page.locator(".drawer textarea").first().inputValue();
      if (!text.includes("(src/index.ts:3)") || !text.includes("Resets the count without asking")) throw new Error(text);
      await page.locator(".drawer .held-context", { hasText: "held change to" }).waitFor();
      await page.waitForTimeout(500);
      if (sent) throw new Error(`${sent} intake request(s) before Send`);
      // Closed unsent: the next Change is an ordinary one, not built on the held change.
      await page.locator(".drawer").getByRole("button", { name: "Close" }).click();
      await page.getByRole("button", { name: /^Change/ }).first().click();
      await page.locator(".drawer textarea").first().waitFor();
      if (await page.locator(".drawer .held-context").count()) throw new Error("the held row came back");
      if ((await page.locator(".drawer textarea").first().inputValue()).trim()) throw new Error("the box kept the fix");
      if (/held=/.test(page.url())) throw new Error(page.url());
    } finally {
      page.off("request", count);
      await page.unroute(own);
      await page.unroute(events);
      await page.unroute(context);
    }
    // Put aside.
    const rejected = await page.evaluate(async (id: string) => (await fetch(`/api/builds/${id}/reject`, { method: "POST", headers: { "x-hewn-ui": "1" } })).status, held.buildId);
    if (rejected !== 200) throw new Error(`reject: ${rejected}`);
  });

  await step("Try it on a held change: a preview in a new tab, on its sample data, never yours; a write stays there; gone once you decide", async () => {
    const client = new Client({ name: "e2e", version: "0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${await agentToken()}` } } }));
    const parse = (r: any) => JSON.parse(r.content[0].text);
    const pack = parse(await client.callTool({ name: "apps_pack", arguments: { kind: "modify", appId: "ui-counter" } }));
    const files = pack.files
      .filter((f: { path: string }) => !/^(CONTRACTS\.md|OTHER_APPS\.md|PLATFORM_UI\.css|\.hewn-contracts\/)/.test(f.path))
      .map((f: { path: string; content: string }) => (f.path === "app.json" ? { ...f, content: f.content.replace(/"purpose": "([^"]*)"/, '"purpose": "$1, to try"') } : f));
    const b = parse(await client.callTool({ name: "apps_submit", arguments: { files, appId: "ui-counter", request: "Reword its purpose, to try", baseVersion: pack.baseVersion } }));
    const held = parse(await client.callTool({ name: "builds_wait", arguments: { buildId: b.buildId, timeoutSeconds: 120 } }, undefined, { timeout: 150_000 }));
    if (held.status !== "review") throw new Error(held.log?.join("\n") ?? JSON.stringify(held));
    await client.close();
    const live = async () => (await sv.admin("invoke", { capabilityId: "ui-counter", operation: "get", input: {} })).result.count as number;
    const before = await live();
    await page.goto(`${web}/#/b/${held.buildId}`);
    // Try it opens a preview in a tab of its own, under the tool's header marked PREVIEW, beside the version to be.
    const [tab] = await Promise.all([page.context().waitForEvent("page"), page.getByRole("link", { name: "Try it", exact: true }).click()]);
    await tab.waitForURL(new RegExp(`#/b/${held.buildId}/try$`));
    await tab.locator(".topbar .pill.info", { hasText: /^PREVIEW$/ }).waitFor();
    await tab.locator(".topbar .pill.ver", { hasText: /^v\d+$/ }).waitFor();
    await tab.locator(".try-strip", { hasText: /^THIS IS A PREVIEW of v\d+\. Nothing you do here is kept\./ }).waitFor();
    const app = tab.frameLocator("iframe.app-frame");
    // Its sample data is three taps (the owner's count is whatever earlier steps left).
    await app.locator("#n", { hasText: /^3$/ }).waitFor({ timeout: 10_000 });
    await app.locator("#inc").click();
    await app.locator("#inc").click();
    await app.locator("#n", { hasText: /^5$/ }).waitFor({ timeout: 10_000 });
    await tab.screenshot({ path: shot("try-it") });
    // No popups or downloads for code the owner hasn't allowed.
    if (/allow-popups|allow-downloads/.test((await tab.locator("iframe.app-frame").getAttribute("sandbox")) ?? "")) throw new Error("the preview's frame allows popups or downloads");
    // ⌘K (Ctrl+K off a Mac) in the preview: Search and commands, as on an app's page (#981).
    await app.locator("#n").click();
    await tab.keyboard.press("ControlOrMeta+k");
    await tab.locator("dialog.palette[open]").waitFor({ timeout: 5_000 });
    await tab.keyboard.press("Escape");
    await tab.locator("dialog.palette[open]").waitFor({ state: "detached" });
    // A reload goes on with the same preview: it doesn't start a new one.
    await tab.reload();
    await tab.frameLocator("iframe.app-frame").locator("#n", { hasText: /^5$/ }).waitFor({ timeout: 10_000 });
    if ((await live()) !== before) throw new Error("a write in the preview reached the owner's data");
    // A preview's session isn't renewed: with it run out, its call fails and nothing asks the web client.
    const tryFrame = tab.frames().find((f: { url(): string }) => /\/try\/b-/.test(f.url()));
    if (!tryFrame) throw new Error("no preview frame");
    // A preview reads none of Hewn's setup and opens none of its sheets: each ask is answered "refused" at once.
    const answers = await tryFrame.evaluate(() => {
      const w = window as any;
      const within = (p: Promise<unknown>) => Promise.race([p, new Promise((r) => setTimeout(() => r("no answer"), 2000))]);
      return Promise.all([within(w.hewn.setup()), within(w.hewn.ask("modelKey"))]);
    });
    if (JSON.stringify(answers) !== '["refused","refused"]') throw new Error(`a preview's setup and ask were answered ${JSON.stringify(answers)}`);
    const renewals: string[] = [];
    const renewalsSeen = (r: { url(): string }) => /\/renew$|\/api\/session$/.test(new URL(r.url()).pathname) && renewals.push(r.url());
    tab.on("request", renewalsSeen);
    await tryFrame.evaluate(() => {
      window.name = window.name.replace(/[^:]+$/, "ran-out");
      location.reload();
    });
    await tryFrame.waitForLoadState();
    await tab.waitForTimeout(1500);
    tab.off("request", renewalsSeen);
    if (renewals.length) throw new Error(`a preview renewed its session: ${renewals.join(", ")}`);
    if ((await tab.frameLocator("iframe.app-frame").locator("#n").textContent()) !== "…") throw new Error("a preview's call went through with a session that ran out");
    // Started and then left while it loads, the preview leaves the page gone to alone: its address (taking start=1 off
    // is for its own, hewn #257) and what's on it (it draws nothing once left, hewn #357). The tab's own fetch: the
    // preview's first answer waits to be let go, and what it would ask next is answered whole, so once those are done
    // the preview has done all it's going to. Left, it doesn't ask for its build either: it stops at the first wait.
    await tab.goto(`${web}/#/activity`);
    await tab.locator("#app h1", { hasText: /^Activity$/ }).waitFor();
    await tab.evaluate((build: string) => {
      const w = window as any;
      const real = window.fetch;
      const held = (w.hewnHeld = { real, arrived: false, asking: 0, let: false, after: 0, release: () => {} });
      window.fetch = async (input: any, init?: any) => {
        const path = new URL(typeof input === "string" ? input : input.url, location.href).pathname;
        const first = path === `${build}/try`;
        if (!first && path !== build && path !== "/api/capabilities") return real(input, init);
        if (!first) held.asking++;
        if (path === build && held.let) held.after++;
        try {
          const res = await real(input, init);
          const data = await res.json();
          if (first) await new Promise<void>((go) => ((held.arrived = true), (held.release = () => ((held.let = true), go()))));
          return { ok: res.ok, status: res.status, statusText: res.statusText, headers: res.headers, json: async () => data } as any;
        } finally {
          if (!first) held.asking--;
        }
      };
    }, `/api/builds/${held.buildId}`);
    try {
      await tab.goto(`${web}/#/b/${held.buildId}/try?start=1`);
      await tab.waitForFunction(() => (window as any).hewnHeld.arrived);
      await tab.goto(`${web}/#/activity`);
      await tab.locator("#app h1", { hasText: /^Activity$/ }).waitFor();
      await tab.waitForFunction(() => !(window as any).hewnHeld.asking);
      await tab.evaluate(() => (window as any).hewnHeld.release());
      await tab.waitForFunction(() => !(window as any).hewnHeld.asking);
      if (new URL(tab.url()).hash !== "#/activity") throw new Error(`a preview left while it loaded put its own address over Activity's: ${new URL(tab.url()).hash}`);
      const over = await tab.locator(".try-strip, .try-ended, .try-layout, iframe.app-frame").count();
      if (over || !(await tab.locator("#app h1", { hasText: /^Activity$/ }).count())) throw new Error("a preview left while it loaded drew over Activity");
      if (await tab.evaluate(() => (window as any).hewnHeld.after)) throw new Error("a preview left while it loaded went on to ask for its build");
    } finally {
      // Nothing to put back if the tab was loaded again meanwhile.
      await tab.evaluate(() => {
        const w = window as any;
        if (!w.hewnHeld) return;
        window.fetch = w.hewnHeld.real;
        w.hewnHeld.release();
        delete w.hewnHeld;
      });
    }
    // Back to a running preview (no start=1) and left while it loads, a first answer that fails draws nothing over the
    // page gone to either: its error box is for its own page (hewn #357). The answer is held, then let go as a failure,
    // without reaching Hewn; on that path the preview asks nothing more.
    await tab.goto(`${web}/#/activity`);
    await tab.locator("#app h1", { hasText: /^Activity$/ }).waitFor();
    await tab.evaluate((path: string) => {
      const w = window as any;
      const real = window.fetch;
      const held = (w.hewnHeld = { real, arrived: false, settled: false, release: () => {} });
      window.fetch = async (input: any, init?: any) => {
        if (new URL(typeof input === "string" ? input : input.url, location.href).pathname !== path) return real(input, init);
        await new Promise<void>((go) => ((held.arrived = true), (held.release = go)));
        // Settled once the preview has had its turn with the answer.
        setTimeout(() => (held.settled = true), 100);
        return new Response(JSON.stringify({ error: "unavailable" }), { status: 503, headers: { "content-type": "application/json" } });
      };
    }, `/api/builds/${held.buildId}/try`);
    try {
      await tab.goto(`${web}/#/b/${held.buildId}/try`);
      await tab.waitForFunction(() => (window as any).hewnHeld.arrived);
      await tab.goto(`${web}/#/activity`);
      await tab.locator("#app h1", { hasText: /^Activity$/ }).waitFor();
      await tab.evaluate(() => (window as any).hewnHeld.release());
      await tab.waitForFunction(() => (window as any).hewnHeld.settled);
      const over = await tab.locator(".try-strip, .try-ended, .try-layout, iframe.app-frame").count();
      if (over || !(await tab.locator("#app h1", { hasText: /^Activity$/ }).count())) throw new Error("a preview left while its answer failed drew over Activity");
    } finally {
      await tab.evaluate(() => {
        const w = window as any;
        if (!w.hewnHeld) return;
        window.fetch = w.hewnHeld.real;
        w.hewnHeld.release();
        delete w.hewnHeld;
      });
    }
    await tab.goto(`${web}/#/b/${held.buildId}/try`);
    await tab.locator(".try-strip").waitFor();
    // A screenshot and the play tile open the same preview, each in one tab of its own.
    for (const opener of [page.getByRole("link", { name: /^Try it: the page/ }).first(), page.locator("a.look-play")]) {
      const tabs = page.context().pages().length;
      const [more] = await Promise.all([page.context().waitForEvent("page"), opener.click()]);
      await more.waitForURL(new RegExp(`#/b/${held.buildId}/try$`));
      await more.locator(".topbar .pill.info", { hasText: /^PREVIEW$/ }).waitFor();
      await more.frameLocator("iframe.app-frame").locator("#n", { hasText: /^5$/ }).waitFor({ timeout: 10_000 });
      if (page.context().pages().length !== tabs + 1) throw new Error(`${page.context().pages().length - tabs} tabs opened, not 1`);
      await more.close();
    }
    // Decided: its state goes, and its address with it; the tab says it ended, and offers nothing more.
    await page.getByRole("button", { name: "Don't allow" }).click();
    await page.waitForTimeout(500);
    await tab.reload();
    await tab.locator(".try-ended strong", { hasText: /^This preview has ended\.$/ }).waitFor();
    if (await tab.locator(".try-ended a, .try-ended button").count()) throw new Error("the ended preview offers something");
    await tab.close();
    const after = await page.evaluate(async (id: string) => (await fetch(`/api/builds/${id}/try`, { method: "POST", headers: { "x-hewn-ui": "1" } })).status, held.buildId);
    if (after !== 409) throw new Error(`a preview after the decision: ${after}`);
    if ((await live()) !== before) throw new Error("the owner's data changed");
  });

  // The public address with the browser's own cookie rules: links from another site, a passkey sign-in (#166, #114).
  await publicSignInSteps({ browser, step, sv, publicPort });
  // The same in Playwright's Firefox where it's installed (CI has none): Firefox shows the routing its own Fetch
  // Metadata, so Hewn's rule for page loads from elsewhere meets the browser's real headers on every load there.
  if (existsSync(pw.firefox.executablePath())) {
    const firefox = await pw.firefox.launch();
    try {
      // Another visitor to the public listener: its rate limits count per address, and the steps above used most of
      // one's sign-ins.
      await publicSignInSteps({ browser: firefox, step: (name, fn) => step(`Firefox: ${name}`, fn), sv, publicPort, visitor: "192.0.2.11" });
    } finally {
      await firefox.close();
    }
  } else console.log("- Firefox isn't installed here: its public sign-in steps are skipped");
} finally {
  // CI's matrix and the parts here agree, so no step goes unrun (read once every step was reached).
  if (PART && !failed && Number(PART[2]) !== parts) {
    failed = true;
    console.log(`✖ the E2E has ${parts} parts, and E2E_PART=${process.env.E2E_PART} asks for one of ${PART[2]}: CI's matrix (ci.yml) has to list each`);
  }
  await browser.close();
  await sv.stop();
  rmSync(root, { recursive: true, force: true });
  console.log(failed ? `E2E failed (screenshot: ${shot("fail")})` : "E2E passed");
  process.exit(failed ? 1 : 0);
}
