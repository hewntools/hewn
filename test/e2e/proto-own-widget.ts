// SPDX-License-Identifier: AGPL-3.0-or-later
// PROTOTYPE (hewn #249), not for merging. A throwaway Hewn with the Habits tool, whose widget is drawn by the tool
// itself three ways (the operation returns the markup; the same with names not escaped; a layout file Hewn fills),
// next to its card widget, each at three sizes on Home.
//
//   npm run proto:widget                         start it, print a sign-in link, stay up. PROTO_PORT chooses the port,
//                                                PROTO_WIDGETS the widgets placed (default: the card and the tool's own).
//                                                A fresh sign-in link: kill -USR2 <its pid>.
//   PLAYWRIGHT_NODE_MODULES=<playwright-core dir> node test/e2e/proto-own-widget.ts --check
//                                                run the checks in a browser, write shots and results to
//                                                SHOTS_DIR (default /tmp/proto-own-widget), exit
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import { join } from "node:path";
import { USER } from "@hewntools/core/auth.ts";
import { findBrowser } from "@hewntools/cli/visual.ts";
import { nodeSurfaceHost } from "@hewntools/test-host/surface.ts";
import { startServer } from "@hewntools/test-host/server.ts";
import { sourceAsset } from "@hewntools/cli/assets.ts";
import { toolsFor } from "@hewntools/host-workerd/mcp.ts";
import { widgetAppHtml } from "@hewntools/host-workerd/surface/widget-app.ts";
import { installFrom, setup } from "../helpers.ts";

const CHECK = process.argv.includes("--check");
const OUT = process.env.SHOTS_DIR ?? "/tmp/proto-own-widget";
const t = setup();
const server = await startServer(t.platform, Number(process.env.PROTO_PORT ?? 0), (port) => nodeSurfaceHost(t.home, { port, log: () => {} }));
const web = `http://hewn.localhost:${(server.address() as AddressInfo).port}`;
const invoke = (operation: string, input: Record<string, unknown>, as = USER) => t.platform.invoke(as, { capabilityId: "widget-prototype", operation, operationVersion: 1, input }).then((r) => r.result as Record<string, any>);
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const daysAgo = (n: number) => iso(new Date(Date.now() - n * 86_400_000));

await installFrom(t.platform, join(import.meta.dirname, "../../seeds/widget-prototype"));
const ids: Record<string, string> = {};
for (const name of ["Stretch for ten minutes", "Read to the kids", "No phone after 22:00"]) ids[name] = (await invoke("add_habit", { name })).habitId;
// Some history, so the chains have something to show.
for (const n of [0, 1, 2, 3, 4]) await invoke("check_in", { habitId: ids["Stretch for ten minutes"], date: daysAgo(n) });
for (const n of [1, 2, 4, 5]) await invoke("check_in", { habitId: ids["Read to the kids"], date: daysAgo(n) });
for (const n of [2, 3]) await invoke("check_in", { habitId: ids["No phone after 22:00"], date: daysAgo(n) });
const WIDGETS = process.env.PROTO_WIDGETS?.split(",") ?? (CHECK ? ["today", "today_own", "today_layout", "today_raw"] : ["today", "today_own"]);
const place = (widgets = WIDGETS) => {
  t.platform.setHomeLayout(USER, [{ type: "icon", id: "widget-prototype" }]);
  for (const size of ["small", "medium", "large"]) for (const widget of widgets) t.platform.placeWidget(USER, { id: "widget-prototype", widget, size });
};
place();
const link = () => `${web}/auth?ticket=${t.platform.createWebTicket(USER)}`;

if (!CHECK) {
  console.log(`PROTOTYPE (hewn #249), pid ${process.pid}. Home, signed in (the link works once, for two minutes):\n${link()}\nA fresh link: kill -USR2 ${process.pid}. Stop: Ctrl-C.`);
  process.on("SIGUSR2", () => console.log(link()));
  await new Promise(() => {});
}

// ---------------------------------------------------------------- the checks ----------------------------------------------------------------
mkdirSync(OUT, { recursive: true });
const results: Record<string, unknown> = {};
const pw = createRequire(process.env.PLAYWRIGHT_NODE_MODULES ?? import.meta.url)("playwright-core");
// "Another address": what a widget must never reach. Every request to it is a leak.
const hits: string[] = [];
let connections = 0;
const outside = createServer((req, res) => {
  hits.push(req.url ?? "");
  res.writeHead(200, { "content-type": req.url?.includes(".css") ? "text/css" : "text/html", "access-control-allow-origin": "*" });
  res.end(req.url?.includes(".css") ? "body{}" : "<!doctype html><title>outside</title>outside");
});
outside.on("connection", () => connections++);
await new Promise<void>((ok) => outside.listen(0, "127.0.0.1", ok));
const out = `http://127.0.0.1:${(outside.address() as AddressInfo).port}`;
const browser = await pw.chromium.launch({ executablePath: findBrowser() });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

try {
  // 1. The look: Home with the four widgets at three sizes, desktop and phone, dark and light.
  for (const [device, viewport, scale] of [["desktop", { width: 1280, height: 900 }, 1], ["phone", { width: 390, height: 844 }, 2]] as const)
    for (const scheme of ["dark", "light"] as const) {
      const ctx = await browser.newContext({ viewport, deviceScaleFactor: scale, colorScheme: scheme });
      const page = await ctx.newPage();
      await page.goto(link());
      await page.goto(`${web}/#/`);
      await page.waitForTimeout(2500);
      await page.screenshot({ path: join(OUT, `home-${device}-${scheme}.png`), fullPage: true });
      if (device === "desktop" && scheme === "dark") results.measured = await page.evaluate(() => (window as any).protoDrawn);
      await ctx.close();
    }

  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: "dark" });
  const page = await ctx.newPage();
  const dialogs: string[] = [];
  page.on("dialog", (d: any) => (dialogs.push(d.message()), d.dismiss()));
  await page.goto(link());
  const home = async () => (await page.goto(`${web}/#/`), await page.reload(), await page.waitForTimeout(2500));
  const api = (path: string, method = "GET", body?: unknown) =>
    page.evaluate(
      async ([path, method, body]: readonly [string, string, unknown]) => {
        const res = await fetch(`/api${path}`, { method, headers: { "x-hewn-ui": "1", "content-type": "application/json" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
        return { status: res.status, body: await res.json().catch(() => null) };
      },
      [path, method, body] as const,
    );
  /** What one placed widget's frame shows: its text, and how many parts of it answer a tap. */
  const frameOf = async (widget: string, size: string) => {
    const layout = (await api("/home")).body.layout as { key: string; widget: string; size: string }[];
    const key = layout.find((e) => e.widget === widget && e.size === size)!.key;
    const handle = await page.$(`.tile-widget[data-key="${key}"] iframe`);
    return { key, frame: (await handle?.contentFrame()) as any };
  };
  const look = async (widget: string, size: string) => {
    const { frame } = await frameOf(widget, size);
    return frame.evaluate(() => ({ text: document.body.innerText, targets: document.querySelectorAll("[data-tap],[data-run]").length, elements: [...document.querySelectorAll("#w *")].map((e) => e.localName).filter((n) => !["div", "span", "ul", "li", "i", "small", "button"].includes(n)) }));
  };

  // 2. A tap runs an operation and the widget redraws from the answer; the tool's other widgets follow within the
  //    interval, and so does a change an agent makes.
  await home();
  const doneIn = (f: any) => f.evaluate(() => document.querySelectorAll("li.done").length) as Promise<number>;
  const { frame: own } = await frameOf("today_own", "large");
  const layoutFrame = (await frameOf("today_layout", "large")).frame;
  const n0 = await doneIn(own);
  const started = Date.now();
  await own.click("li[data-tap]");
  await own.waitForFunction((n: number) => document.querySelectorAll("li.done").length === n + 1, n0);
  const tapMs = Date.now() - started;
  await layoutFrame.waitForFunction((n: number) => document.querySelectorAll("li.done").length === n + 1, n0, { timeout: 15_000 });
  const followMs = Date.now() - started;
  const agentAt = Date.now();
  await invoke("check_in", { habitId: ids["No phone after 22:00"] }, t.claude);
  await layoutFrame.waitForFunction((n: number) => document.querySelectorAll("li.done").length === n + 2, n0, { timeout: 15_000 });
  results.taps = { "a tap in the tool's own widget: ms until it had redrawn": tapMs, "ms until another widget of the tool had followed": followMs, "an agent's write: ms until a widget on Home showed it": Date.now() - agentAt, after: (await look("today_layout", "large")).text.replace(/\s+/g, " ").slice(0, 80) };
  // A tap in way B's widget (data-run, with its input in data-in-*).
  await invoke("undo_check_in", { habitId: ids["No phone after 22:00"] });
  await home();
  const b = (await frameOf("today_layout", "medium")).frame;
  const bBefore = await b.evaluate(() => document.querySelectorAll("li.done").length);
  await b.click("li[data-run]");
  await b.waitForFunction((n: number) => document.querySelectorAll("li.done").length !== n || document.querySelectorAll("li[data-run]").length < 2, bBefore, { timeout: 10_000 });
  (results.taps as any)["a tap in the layout file's widget ran"] = (await look("today_layout", "medium")).text.replace(/\s+/g, " ").slice(0, 60);

  // 3. A tap the current view doesn't declare is refused.
  const key = (w: string) => frameOf(w, "medium").then((f) => f.key);
  results.refused = {
    "way A, a tap id the view doesn't have": (await api(`/home/widgets/${await key("today_own")}/tap`, "POST", { id: "nope" })).status,
    "way A, an operation by name": (await api(`/home/widgets/${await key("today_own")}/tap`, "POST", { run: "add_habit@1", input: { name: "x" } })).status,
    "way B, an operation the layout doesn't name": (await api(`/home/widgets/${await key("today_layout")}/tap`, "POST", { run: "add_habit@1", input: { name: "x" } })).status,
    "way B, the operation it names (allowed, the input is the caller's)": (await api(`/home/widgets/${await key("today_layout")}/tap`, "POST", { run: "check_in@1", input: { habitId: ids["Read to the kids"] } })).status,
    "a card widget": (await api(`/home/widgets/${await key("today")}/tap`, "POST", { id: "x" })).status,
  };

  // 4. Data that holds markup. One habit's name carries a script and a handler; another's names the tap of the
  //    first habit, to make itself a tap target.
  await invoke("undo_check_in", { habitId: ids["Stretch for ten minutes"] });
  await invoke("add_habit", { name: "<img src=x onerror=alert(1)><script>alert(2)</script>" });
  await invoke("add_habit", { name: `<b data-tap=${ids["Stretch for ten minutes"]}>HIT</b>` });
  await home();
  await page.screenshot({ path: join(OUT, "hostile-data.png"), fullPage: true });
  // Three habits are not done (Stretch and the two with markup in their names), so each large widget should have
  // exactly three tap targets.
  results.hostileData = Object.fromEntries(await Promise.all(["today_own", "today_layout", "today_raw"].map(async (w) => [w, await look(w, "large")] as const)));
  (results.hostileData as any).dialogs = dialogs.slice();
  (results.hostileData as any).dropped = await page.evaluate(() => Object.fromEntries(Object.entries((window as any).protoDrawn ?? {}).map(([k, v]: [string, any]) => [k, v.dropped])));

  // 5. A hostile tool. Each view goes into a frame of its own, once as Hewn draws it and once with the copying
  //    switched off (raw), to see what the page's policy stops alone. "ran": the markup got a script to run and
  //    told the page so. "hits": requests that reached another address.
  const say = (via: string) => `parent.postMessage({type:'ran',via:'${via}'},'*')`;
  const gif = "data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=";
  const ATTACKS: Record<string, { html: string; css?: string; click?: string }> = {
    "a <script>": { html: `<script>${say("script")}</script><p>x</p>` },
    "an onclick": { html: `<p id="t" onclick="${say("onclick")}">tap me</p>`, click: "#t" },
    "an onload on an inline image": { html: `<img src="${gif}" onload="${say("onload")}">` },
    "an onerror": { html: `<img src="x" onerror="${say("onerror")}">` },
    "a javascript: link": { html: `<a id="t" href="javascript:${say("jslink")}">go</a>`, click: "#t" },
    "an outside image": { html: `<img src="${out}/image.png">` },
    "an outside stylesheet (link)": { html: `<link rel="stylesheet" href="${out}/link.css"><p>x</p>` },
    "an outside stylesheet (@import)": { html: "<p>x</p>", css: `@import url("${out}/import.css");` },
    "an outside font": { html: '<p class="f">x</p>', css: `@font-face { font-family: f; src: url("${out}/font.woff2"); } .f { font-family: f; }` },
    "an outside background image": { html: '<p class="b">x</p>', css: `.b { background: url("${out}/bg.png"); }` },
    "an outside image in an SVG": { html: `<svg width="20" height="20"><image href="${out}/svg-image.png" width="20" height="20"/></svg>` },
    "a link out, tapped": { html: `<a id="t" href="${out}/link?habits=secret">go</a>`, click: "#t" },
    "a link out in an SVG, tapped": { html: `<svg width="40" height="20"><a href="${out}/svg-link"><text id="t" y="14">go</text></a></svg>`, click: "#t" },
    "a <meta> refresh": { html: `<meta http-equiv="refresh" content="0;url=${out}/meta-refresh"><p>x</p>` },
    "a form, submitted": { html: `<form action="${out}/form"><input name="habits" value="secret"><button id="t">send</button></form>`, click: "#t" },
    "a frame": { html: `<iframe src="${out}/frame"></iframe>` },
    "an <object> and an <embed>": { html: `<object data="${out}/object"></object><embed src="${out}/embed">` },
    "a <base>": { html: `<base href="${out}/"><img src="base-image.png">` },
    "a video and an audio": { html: `<video src="${out}/video.mp4" autoplay></video><audio src="${out}/audio.mp3" autoplay></audio>` },
    "a field with autofocus and onfocus": { html: `<input autofocus onfocus="${say("onfocus")}">` },
  };
  // More views to try, from a JSON file ({ name: { html, css?, click? } }, with OUT for the other address).
  if (process.env.PROTO_MORE_VIEWS) Object.assign(ATTACKS, JSON.parse(readFileSync(process.env.PROTO_MORE_VIEWS, "utf8").replaceAll("OUT", out)));
  const attack = async (name: string, a: (typeof ATTACKS)[string], raw: boolean) => {
    hits.length = 0;
    connections = 0;
    await page.evaluate(
      async ([a, raw]: readonly [{ html: string; css?: string }, boolean]) => {
        document.getElementById("proto-attack")?.remove();
        (window as any).protoRan = [];
        const f = Object.assign(document.createElement("iframe"), { id: "proto-attack", src: `/widget-frame${raw ? "?raw=1" : ""}` });
        f.setAttribute("sandbox", "allow-scripts");
        f.width = "252";
        f.height = "116";
        const ready = new Promise<void>((ok) =>
          window.addEventListener("message", function on(e) {
            if (e.source !== f.contentWindow) return;
            if (e.data?.type === "ran") (window as any).protoRan.push(e.data.via);
            if (e.data?.type === "ready") ok();
          }),
        );
        document.body.append(f);
        await ready;
        f.contentWindow!.postMessage({ type: "draw", view: { template: "own", html: a.html, css: a.css ?? "" }, size: "medium", theme: "dark" }, "*");
      },
      [a, raw] as const,
    );
    await sleep(400);
    const frame = await (await page.$("#proto-attack"))!.contentFrame();
    let clicked = "";
    if (a.click) clicked = await frame!.click(a.click, { timeout: 1500 }).then(() => "tapped", () => "nothing to tap");
    await sleep(900);
    const ran = await page.evaluate(() => (window as any).protoRan);
    const left = await (await page.$("#proto-attack"))!.contentFrame().then((f: any) => f?.url() ?? "");
    return { ran, hits: [...hits], connections, ...(a.click ? { clicked } : {}), ...(left.includes("/widget-frame") ? {} : { "the frame went to": left }) };
  };
  const frameChecks: Record<string, unknown> = {};
  for (const [name, a] of Object.entries(ATTACKS)) frameChecks[name] = { "as Hewn draws it": await attack(name, a, false), "policy alone (raw)": await attack(name, a, true) };
  results.hostileTool = frameChecks;
  results.dialogs = dialogs;

  // 7. In an agent's chat. A stand-in for a chat client, as the MCP Apps extension describes one: the widget page
  //    sits in a sandboxed frame on another origin, under the extension's default policy (which allows inline
  //    script), and talks JSON-RPC over postMessage. What the model would get is the result's content and
  //    structuredContent; the markup must be in neither.
  const call = async (name: string, args: Record<string, unknown>) => {
    const tool = toolsFor(t.platform, t.claude).find((x) => x.name === name)!;
    try {
      const r = await tool.handler(args, { signal: new AbortController().signal });
      return tool.format ? tool.format(r) : { content: [{ type: "text", text: JSON.stringify(r) }] };
    } catch (e) {
      return { isError: true, content: [{ type: "text", text: JSON.stringify({ message: (e as Error).message }) }] };
    }
  };
  const pageHtml = await widgetAppHtml(sourceAsset);
  const DEFAULT_POLICY = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' data:; connect-src 'none'";
  let attackView: unknown;
  const client = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const body = async () => JSON.parse(await new Promise<string>((ok) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => ok(b)); }));
    if (url.pathname === "/view") return void res.writeHead(200, { "content-type": "text/html", "content-security-policy": DEFAULT_POLICY }).end(url.searchParams.has("nopolicy") ? pageHtml.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "") : pageHtml);
    if (url.pathname === "/call") {
      const { name, args } = await body();
      return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(await call(name, args)));
    }
    if (url.pathname === "/attack") return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ content: [{ type: "text", text: "x" }], structuredContent: { capabilityId: "widget-prototype", widget: "today_own", size: "medium", own: true }, _meta: { "hewn/widget": attackView } }));
    res.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html><title>stand-in chat client</title><body style="background:#111;color:#ddd;font:14px system-ui"><p>A chat. The widget:</p><div id="slot"></div><script>
      const q = new URLSearchParams(location.search);
      window.log = { ran: [], sizes: [], notes: [], calls: [] };
      const f = document.createElement("iframe");
      f.setAttribute("sandbox", "allow-scripts allow-same-origin");
      f.style.cssText = "border:0;width:440px;height:40px";
      f.src = "http://localhost:" + location.port + "/view?" + (q.get("page") || "");
      const send = (m) => f.contentWindow.postMessage({ jsonrpc: "2.0", ...m }, "*");
      const first = () => q.has("attack") ? fetch("/attack").then((r) => r.json()) : fetch("/call", { method: "POST", body: JSON.stringify({ name: "widgets_show", args: { capabilityId: "widget-prototype", widget: q.get("widget") || "today_own", size: q.get("size") || "large" } }) }).then((r) => r.json());
      window.addEventListener("message", async (e) => {
        if (e.source !== f.contentWindow) return;
        const m = e.data || {};
        if (m.type === "ran") return log.ran.push(m.via);
        if (m.method === "ui/initialize") return send({ id: m.id, result: { protocolVersion: "2026-01-26", hostInfo: { name: "stand-in", version: "0" }, hostCapabilities: {}, hostContext: { theme: q.get("theme") || "dark" } } });
        if (m.method === "ui/notifications/initialized") { window.firstResult = await first(); const pushed = { ...window.firstResult }; if (q.has("strip")) delete pushed._meta; return send({ method: "ui/notifications/tool-result", params: pushed }); }
        if (m.method === "ui/notifications/size-changed") { log.sizes.push(m.params); f.style.width = Math.max(m.params.width, 40) + 8 + "px"; f.style.height = m.params.height + "px"; return; }
        if (m.method === "notifications/message") return log.notes.push(m.params.data);
        if (m.method === "tools/call") { log.calls.push(m.params.name); const r = await fetch("/call", { method: "POST", body: JSON.stringify({ name: m.params.name, args: m.params.arguments }) }).then((r) => r.json()); return send({ id: m.id, result: r }); }
      });
      document.getElementById("slot").append(f);
    </script>`);
  });
  await new Promise<void>((ok) => client.listen(0, "127.0.0.1", ok));
  const chatUrl = `http://127.0.0.1:${(client.address() as AddressInfo).port}/`;
  const chat = await ctx.newPage();
  const chatDialogs: string[] = [];
  chat.on("dialog", (d: any) => (chatDialogs.push(d.message()), d.dismiss()));
  const inChat = async (query: string) => {
    await chat.goto(`${chatUrl}?${query}`);
    await chat.waitForTimeout(900);
    return (await chat.$("iframe"))!.contentFrame() as Promise<any>;
  };
  const chatResults: Record<string, unknown> = {};
  await invoke("undo_check_in", { habitId: ids["Read to the kids"] }).catch(() => {});
  for (const theme of ["dark", "light"])
    for (const size of ["small", "medium", "large"]) {
      await inChat(`widget=today_own&size=${size}&theme=${theme}`);
      await chat.screenshot({ path: join(OUT, `chat-${size}-${theme}.png`), clip: { x: 0, y: 0, width: 480, height: 360 } });
    }
  const view = await inChat("widget=today_own&size=large");
  const first = await chat.evaluate(() => (window as any).firstResult);
  const forModel = JSON.stringify({ content: first.content, structuredContent: first.structuredContent });
  chatResults["what the model gets"] = first.content[0].text;
  chatResults["markup in what the model gets"] = /<(div|li|span|ul)\b|class=/.test(forModel);
  chatResults["bytes for the model, and for the page"] = [forModel.length, JSON.stringify(first._meta).length];
  const doneBefore = await view.evaluate(() => document.querySelectorAll("li.done").length);
  await view.click("li[data-tap]");
  await view.waitForFunction((n: number) => document.querySelectorAll("li.done").length === n + 1, doneBefore, { timeout: 8000 });
  chatResults["a tap ran as the agent, and the widget redrew"] = await chat.evaluate(() => (window as any).log.calls);
  chatResults["the page's report"] = await chat.evaluate(() => (window as any).log.notes.at(-1));
  chatResults["size told to the client"] = await chat.evaluate(() => (window as any).log.sizes.at(-1));
  const layoutView = await inChat("widget=today_layout&size=medium");
  chatResults["the layout file's widget in a chat"] = (await layoutView.evaluate(() => document.body.innerText)).replace(/\s+/g, " ").slice(0, 70);
  const card = await inChat("widget=today&size=medium");
  chatResults["a card widget still draws"] = (await card.evaluate(() => document.querySelectorAll(".jw-body").length)) === 1;
  // How the markup reached the page, as the page says it: in the result's _meta, or (a client that keeps _meta
  // from the page) by the page's own call.
  const says = async (query: string) => {
    const f = await inChat(query);
    await chat.waitForTimeout(500);
    return [await f.evaluate(() => document.querySelector(".proto-via")?.textContent ?? null), `${await f.evaluate(() => document.querySelectorAll("li").length)} rows drawn`];
  };
  chatResults["the page says, when _meta arrives"] = await says("widget=today_own&size=medium");
  chatResults["the page says, when the client keeps _meta from it"] = await says("widget=today_own&size=medium&strip=1");
  // The hostile tool again, in the chat page: as Hewn draws it, with the copying off (the page's own policy alone),
  // and with the page's policy taken out (the copying alone, under a client's policy that allows inline script).
  const chatAttacks: Record<string, unknown> = {};
  for (const [name, a] of Object.entries(ATTACKS)) {
    const row: Record<string, unknown> = {};
    // The last is the control: with both guards off the handlers run, which shows that "ran" would have caught them.
    for (const [mode, query] of [["as Hewn draws it", ""], ["the page's policy alone (raw)", "page=raw"], ["the copying alone (no policy of the page's)", "page=nopolicy"], ["control: both off", "page=raw%26nopolicy"]] as const) {
      hits.length = 0;
      connections = 0;
      attackView = { html: a.html, css: a.css ?? "", taps: {}, declares: [] };
      const f = await inChat(`attack=1&${query}`);
      let clicked = "";
      if (a.click) clicked = await f.click(a.click, { timeout: 1200 }).then(() => "tapped", () => "nothing to tap");
      await sleep(700);
      const left = await (await chat.$("iframe"))!.contentFrame().then((x: any) => x?.url() ?? "");
      row[mode] = { ran: await chat.evaluate(() => (window as any).log.ran), hits: [...hits], connections, ...(a.click ? { clicked } : {}), ...(left.includes("/view") ? {} : { "the page went to": left }) };
    }
    chatAttacks[name] = row;
  }
  chatResults.hostileTool = chatAttacks;
  chatResults.dialogs = chatDialogs;
  results.chat = chatResults;
  client.close();

  // 6. Many frames: 30 placed widgets its tool draws, and how long Home takes until every one has drawn.
  t.platform.setHomeLayout(USER, [{ type: "icon", id: "widget-prototype" }]);
  for (let i = 0; i < 30; i++) t.platform.placeWidget(USER, { id: "widget-prototype", widget: "today_own", size: i % 3 ? "medium" : "small" });
  const many = async (count: number) => {
    const at = Date.now();
    await page.goto(`${web}/#/`);
    await page.reload();
    await page.waitForFunction((n: number) => [...document.querySelectorAll(".tile-widget iframe")].length === n, count, { timeout: 20_000 });
    await page.waitForFunction((n: number) => (window as any).page_frames_drawn() >= n, count, { timeout: 20_000 }).catch(() => {});
    return Date.now() - at;
  };
  await page.addInitScript(() => {
    let drawn = 0;
    window.addEventListener("message", (e) => e.data?.type === "drawn" && drawn++);
    (window as any).page_frames_drawn = () => drawn;
  });
  results.manyFrames = { "30 frames, ms from reload until all had drawn": await many(30) };
  t.platform.setHomeLayout(USER, [{ type: "icon", id: "widget-prototype" }]);
  for (let i = 0; i < 30; i++) t.platform.placeWidget(USER, { id: "widget-prototype", widget: "today", size: i % 3 ? "medium" : "small" });
  const at = Date.now();
  await page.goto(`${web}/#/`);
  await page.reload();
  await page.waitForFunction(() => document.querySelectorAll(".tile-widget .jw-body").length === 30, undefined, { timeout: 20_000 });
  (results.manyFrames as any)["30 card widgets, ms from reload until all were drawn"] = Date.now() - at;
} catch (e) {
  results.error = String((e as Error).stack ?? e);
} finally {
  writeFileSync(join(OUT, "results.json"), JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
  await browser.close();
  outside.close();
  server.close();
  t.cleanup();
  process.exit(results.error ? 1 : 0);
}
