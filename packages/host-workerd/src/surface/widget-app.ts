// SPDX-License-Identifier: AGPL-3.0-or-later
// ui://hewn/widget: the MCP Apps UI resource that draws a widget inside an agent chat (Claude,
// ChatGPT and other MCP Apps hosts render it in a sandboxed iframe). It is platform code, versioned
// with Hewn: the design system, chart.js and widgets.js inlined (no network at all) plus a small
// bridge that takes the widgets_show result from the host and draws its view model. Capability
// code never reaches the chat; only the view model does.
//
// A widget its tool draws (ABI 2.8, hewn #267) is shown under the rules Home's frame holds it to. Its filled layout
// arrives in the result's _meta, never in what the model reads, and widget-own.js (inlined) copies only listed
// elements and attributes of it into this page. The page's own policy (a <meta> in its head, on top of whatever the
// chat client gives it) runs this one script, by its hash, and loads nothing: no handler in a tool's markup runs,
// and no image, font or style sheet comes from an outside address. On Home the frame holds the drawing and nothing
// else; this page also holds Hewn's box, the tool's icon, the buttons and a line of words, so the tool's CSS is held
// to the drawing (scopeCss) and the drawing to its box (.jw-own-hold).
import { text } from "@hewntools/core/files.ts";

import { WIDGET_APP_MIME, WIDGET_APP_URI, WIDGET_META } from "@hewntools/spec/agents.ts";
export { WIDGET_APP_MIME, WIDGET_APP_URI };

/** The host side of MCP Apps (JSON-RPC over postMessage): initialize, then draw each tool result. */
const BRIDGE = `
const root = document.getElementById("w");
let nextId = 1;
const pending = new Map();
const post = (m) => window.parent.postMessage({ jsonrpc: "2.0", ...m }, "*");
const request = (method, params) => new Promise((ok) => { const id = nextId++; pending.set(id, ok); post({ id, method, params }); });
// The chat client's answer to a request: its result, or, when it answers with an error (it refused the call, or gave
// up waiting), a tool result that says so, so every caller treats it as a call that didn't work.
const answer = (m) => m.error || m.result == null ? { isError: true, content: [{ type: "text", text: JSON.stringify({ message: (m.error && typeof m.error.message === "string" && m.error.message) || "no reason given." }) }] } : m.result;
// The root always says light or dark, as Home's frame does: a tool's CSS may tell by it. The chat client's word
// first; until it gives one, the device's.
const prefersDark = matchMedia("(prefers-color-scheme: dark)");
let themeSaid = false;
const theme = (ctx) => {
  if (ctx && (ctx.theme === "dark" || ctx.theme === "light")) themeSaid = true, document.documentElement.dataset.theme = ctx.theme;
  else if (!themeSaid) document.documentElement.dataset.theme = prefersDark.matches ? "dark" : "light";
  for (const t of document.querySelectorAll("hewn-theme")) t.dataset.theme = document.documentElement.dataset.theme;
};
theme();
prefersDark.addEventListener("change", () => theme());
// Nothing drawn yet is not a size: a host that shrinks the frame to 0 may stop laying it out.
const size = () => root.scrollHeight > 0 && post({ method: "ui/notifications/size-changed", params: { width: Math.ceil(root.scrollWidth), height: Math.ceil(document.body.scrollHeight) } });
// ---------- a widget its tool draws (ABI 2.8) ----------
// Hewn's box at Home's size, the tool's drawing copied into it (drawOwn: listed elements and attributes only), the
// tool's icon in its corner, and a button of Hewn's own over each tap target. The drawing itself takes no tap.
// The tool's CSS styles the drawing's root and what is in it, as it styles the frame's on Home, and nothing else
// here (scopeCss). The hold around the root is Hewn's: whatever that CSS makes of the root stays inside the box and
// under the icon and the buttons. A browser without @scope shows the widget's words as a card instead.
const canScope = typeof CSSScopeRule === "function";
const BOX = { strip: [158, 60], small: [158, 158], medium: [338, 158], large: [338, 354] };
const toolStyle = document.getElementById("tool");
const errorText = (r) => {
  const t = r && Array.isArray(r.content) ? r.content.find((c) => c.type === "text") : null;
  try { return JSON.parse(t.text).message || "no reason given."; } catch { return "no reason given."; }
};
// What a tap that didn't run says under the widget, in the owner's words: Hewn's answer is written for the agent.
const tapSaid = (r, words) => {
  let e = {};
  try { e = JSON.parse(r.content.find((c) => c.type === "text").text) || {}; } catch {}
  if (e.error === "forbidden" && /^the owner rejected /.test(e.message || "")) return "\u201c" + words + "\u201d was blocked in Hewn.";
  // A hitl call kept for a late allow runs once it's allowed.
  if (e.error === "awaiting_confirmation") return "\u201c" + words + (/to get its result/.test(e.message || "") ? "\u201d waits for your OK in Hewn and runs once you allow it there." : "\u201d waits for your OK in Hewn, so allow it there and tap again.");
  return "\u201c" + words + "\u201d didn\u2019t work: " + (e.message || "no reason given.");
};
// A result shown before 0.5.0 (a chat's history) has only capabilityId: appId's old name (REMOVED IN 0.6.0).
const appOf = (s) => s.appId || s.capabilityId;
const showAgain = (s) => request("tools/call", { name: "widgets_show", arguments: { appId: appOf(s), widget: s.widget, input: s.input || {}, size: s.size } });
const ownOf = (result) => {
  const o = result && result._meta && result._meta[${JSON.stringify(WIDGET_META)}];
  return o && typeof o.html === "string" && typeof o.css === "string" ? o : null;
};
let own;
// The parts a show tap has shown, for the widget on the page: they stay shown when it draws again, as in Home's frame.
let opened = { of: "", ids: new Set() };
function drawOwnView(s, view) {
  const [w, h] = BOX[s.size] || BOX.medium;
  const drawing = node("div", "jw-own-drawing");
  const box = node("div", "jw-own", node("div", "jw-own-hold", drawing));
  box.style.width = w + "px";
  box.style.height = h + "px";
  if (s.icon) box.append(mark(s.icon));
  const said = node("span");
  const note = node("p", "jw-own-note", node("span", "dot warn"), said);
  note.hidden = true;
  note.setAttribute("role", "status");
  root.replaceChildren(box, note);
  // The drawing stands in an element that says light or dark, inside the scope, as the frame's root says it on Home:
  // a tool's rule that starts from [data-theme] reaches the drawing here too. It draws no box of its own.
  const themed = document.createElement("hewn-theme");
  themed.dataset.theme = document.documentElement.dataset.theme;
  drawing.append(themed);
  drawOwn(themed, toolStyle, view);
  scopeCss(toolStyle, ".jw-own-drawing");
  const of = appOf(s) + "/" + s.widget;
  if (opened.of !== of) opened = { of, ids: new Set() };
  for (const id of [...opened.ids]) if (!reveal(drawing, id)) opened.ids.delete(id);
  own = { s, taps: Array.isArray(view.taps) ? view.taps : [], box, drawing, note, said, busy: false };
  placeTaps(own);
  setTimeout(size, 0);
}
// One button over each tap target, for a tap the view declares, named by the target's words (one with no words gets
// none). A tap that opens the tool's screen gets none either: a chat has no screen of the tool's to open.
function placeTaps(o) {
  const old = [...o.box.querySelectorAll(":scope > .jw-tap")];
  const held = old.indexOf(document.activeElement);
  for (const b of old) b.remove();
  // Where the drawing stands in the box, whatever a tool's CSS did to the box.
  const at = o.drawing.getBoundingClientRect(), edge = o.box.getBoundingClientRect();
  const dx = at.left - edge.left - o.box.clientLeft, dy = at.top - edge.top - o.box.clientTop;
  const px = (n) => (Number.isFinite(n) ? Math.round(n * 10) / 10 : 0) + "px";
  const made = [];
  for (const b of tapBoxes(o.drawing).slice(0, 24)) {
    const tap = o.taps.find((t) => t.id === b.id);
    if (!tap || typeof tap.open === "string" || !b.words.trim()) continue;
    const btn = node("button", "jw-tap");
    btn.type = "button";
    btn.setAttribute("aria-label", b.words.trim());
    for (const [side, v] of [["left", b.x + dx], ["top", b.y + dy], ["width", b.w], ["height", b.h]]) btn.style.setProperty(side, px(v));
    if (b.radius > 0) btn.style.setProperty("--r", px(Math.min(b.radius, b.w / 2, b.h / 2)));
    btn.addEventListener("click", () => tapOwn(o, tap, btn));
    o.box.append(btn);
    made.push(btn);
  }
  if (held >= 0 && made.length) made[Math.min(held, made.length - 1)].focus({ preventScroll: true });
}
// A tap, as the view declares it: show a hidden part (no call), or run one of the tool's operations through the
// chat client (as the chat's agent, under its grants; a destructive one waits for the owner in Hewn), then the
// widget is shown again, fresh. The tapped part dims at once and no other tap is taken until this one is done; the
// line along the box's top edge comes when it has run for over half a second. What didn't work is said in a line under the box.
async function tapOwn(o, tap, btn) {
  if (o !== own || o.busy) return;
  o.note.hidden = true;
  if (typeof tap.show === "string") {
    if (reveal(o.drawing, tap.show) && !opened.ids.delete(tap.show)) opened.ids.add(tap.show);
    placeTaps(o);
    return void setTimeout(size, 0);
  }
  if (typeof tap.run !== "string") return;
  const [operation, version] = tap.run.split("@");
  // Where the keyboard was: on the tapped button, it is put back on that button (by its words) once the widget is drawn again.
  const label = btn.getAttribute("aria-label") || "That";
  const focused = document.activeElement === btn;
  const at = [...o.box.querySelectorAll(":scope > .jw-tap")].indexOf(btn);
  o.busy = true;
  btn.setAttribute("aria-busy", "true");
  const line = setTimeout(() => o.box.classList.add("busy"), 500);
  const done = () => {
    clearTimeout(line);
    o.box.classList.remove("busy");
    btn.removeAttribute("aria-busy");
    o.busy = false;
  };
  const r = await request("tools/call", { name: "apps_invoke", arguments: { appId: appOf(o.s), operation, operationVersion: Number(version), input: tap.input || {} } });
  if (r && r.isError) {
    done();
    o.said.textContent = tapSaid(r, label);
    o.note.hidden = false;
    return void setTimeout(size, 0);
  }
  const again = await showAgain(o.s);
  done();
  if (o !== own) return;
  // It ran, and the widget couldn't be drawn again: the drawing stays as it was, and the line under it says so. An
  // answer with no drawing in it (the widget is a card now, or the client kept the drawing from this call) is drawn.
  if (!again || again.isError) {
    o.said.textContent = "\u201c" + label + "\u201d ran, and the widget couldn\u2019t refresh: " + errorText(again);
    o.note.hidden = false;
    return void setTimeout(size, 0);
  }
  draw(again, true);
  if (!focused || !own) return;
  const now = [...own.box.querySelectorAll(":scope > .jw-tap")];
  const back = now.find((b) => b.getAttribute("aria-label") === label) || now[Math.min(at, now.length - 1)];
  if (back) back.focus({ preventScroll: true });
}
// \`asked\`: this page asked for the result itself (after a tap, or for a drawing the chat client kept from it).
let draws = 0;
function draw(result, asked) {
  const n = ++draws;
  const s = result && result.structuredContent;
  const drawn = s && s.own && canScope ? ownOf(result) : null;
  if (drawn) return drawOwnView(s, drawn);
  own = undefined;
  toolStyle.textContent = "";
  // A widget its tool draws, and no drawing with it: the chat client kept the result's _meta from this page. The
  // words show as a card meanwhile, and the page asks for the widget itself (its own call gets the whole result).
  // An answer that comes after a newer result was drawn is dropped.
  if (s && s.own && !asked && canScope) showAgain(s).then((again) => n === draws && ownOf(again) && draw(again, true));
  if (!s || !s.view) {
    const t = result && Array.isArray(result.content) ? result.content.find((c) => c.type === "text") : null;
    root.replaceChildren(Object.assign(document.createElement("pre"), { className: "jw-fallback", textContent: t ? t.text : "" }));
  } else renderWidget(root, s.view, { size: s.size || "medium", title: s.title || "", icon: s.icon, onButton: (b, btn) => press(s, b, btn) });
  setTimeout(size, 0);
}
new ResizeObserver(size).observe(root);
// A button runs the app's operation through the host (as the chat's agent, under its
// grants; destructive ones wait for the owner in Hewn), then the widget is shown again, fresh.
// What didn't work is said in a line under the card, as under a widget its tool draws: a phone has no hover for a title.
function sayUnder(text) {
  let note = root.querySelector(":scope > .jw-own-note");
  if (!note) {
    note = node("p", "jw-own-note", node("span", "dot warn"), node("span"));
    note.setAttribute("role", "status");
    root.append(note);
  }
  note.lastChild.textContent = text;
  note.hidden = false;
  setTimeout(size, 0);
}
async function press(s, b, btn) {
  const [operation, version] = b.operation.split("@");
  btn.disabled = true;
  const said = root.querySelector(":scope > .jw-own-note");
  if (said) said.hidden = true;
  const r = await request("tools/call", { name: "apps_invoke", arguments: { appId: appOf(s), operation, operationVersion: Number(version), input: b.input || {} } });
  if (r && r.isError) {
    btn.disabled = false;
    btn.title = errorText(r);
    btn.textContent = "! " + b.label;
    return sayUnder(tapSaid(r, b.label));
  }
  const again = await showAgain(s);
  // It ran, and the card couldn't be drawn again: the card stays as it was, and the line under it says so.
  if (!again || again.isError || !(again.structuredContent && again.structuredContent.view)) {
    btn.disabled = false;
    return sayUnder("\u201c" + b.label + "\u201d ran, and the widget couldn\u2019t refresh: " + errorText(again));
  }
  draw(again, true);
}
window.addEventListener("message", (e) => {
  if (e.source !== window.parent) return;
  const m = e.data;
  if (!m || m.jsonrpc !== "2.0") return;
  if (m.id !== undefined && pending.has(m.id)) { pending.get(m.id)(answer(m)); pending.delete(m.id); return; }
  if (m.method === "ui/notifications/tool-result") draw(m.params);
  if (m.method === "ui/notifications/host-context-changed") theme(m.params);
});
request("ui/initialize", { protocolVersion: "2026-01-26", appInfo: { name: "hewn-widget", version: "1" }, appCapabilities: {} }).then((r) => {
  theme(r && r.hostContext);
  post({ method: "ui/notifications/initialized", params: {} });
});
`;

const CSS = `
/* Transparent on the host's chat; "normal" so a dark frame in a light page isn't painted opaque. */
html, html[data-theme], body { background: transparent; color-scheme: normal; }
body { margin: 0; padding: 4px; }
#w { width: 100%; max-width: 420px; }
#w .jw { height: auto; min-height: 120px; }
#w .jw-large { min-height: 300px; }
.jw-fallback { margin: 0; white-space: pre-wrap; font: var(--fs-sm)/1.4 var(--font); }
/* A widget its tool draws: Hewn's box at Home's size, the same box as a card widget's in this page (.jw). This page
   loads ui.css and neither parts.css nor app.css, so these rules are copies. Change them with their parts:
   - the box and its busy line: parts.css .jw-own, .jw-own.busy::after (no blur here: nothing of the chat's is behind it);
   - the tool's icon in its corner: ui.css .jw-mark;
   - the buttons over the tap targets: app.css .jw-own > .jw-tap;
   - the line under the box: parts.css .tile-mark (here it may wrap: a chat's column can be narrow). */
#w .jw-own { position: relative; display: flex; overflow: hidden; border: 1px solid var(--border); border-radius: var(--radius-lg); background: var(--surface); box-shadow: var(--hl), var(--shadow); }
html[data-theme="light"] #w .jw-own { color-scheme: light; }
html[data-theme="dark"] #w .jw-own { color-scheme: dark; }
#w .jw-own > .jw-own-hold { position: absolute; inset: 0; contain: strict; pointer-events: none; }
#w .jw-own-hold > .jw-own-drawing { height: 100%; overflow: hidden; }
#w .jw-own-drawing > hewn-theme { display: contents !important; }
#w .jw-own > .jw-mark { top: 10px; right: 10px; line-height: 0; --size: 20px; }
#w .jw-own > .jw-tap { position: absolute; min-height: 0; padding: 0; border: 0; border-radius: var(--r, var(--radius-sm)); background: none; }
#w .jw-own > .jw-tap:hover { background: none; }
#w .jw-own > .jw-tap:focus-visible { outline-offset: -2px; }
#w .jw-own > .jw-tap[aria-busy="true"] { background: color-mix(in oklch, var(--bg) 45%, transparent); }
#w .jw-own.busy::after { content: ""; position: absolute; inset: 0; border-top: 2px solid var(--accent); border-radius: inherit; pointer-events: none; animation: ws-pulse 1.6s var(--ease) infinite; }
#w .jw-own-note { margin: 6px 0 0 var(--s1); max-width: 338px; font-size: var(--fs-xs); line-height: 1.4; color: var(--warn); }
#w .jw-own-note:not([hidden]) { display: flex; align-items: flex-start; gap: 6px; }
#w .jw-own-note > .dot { margin-top: calc((1.4em - 8px) / 2); }
`;

/** ES module source as a plain script body: imports dropped (everything is inlined), exports made local. */
const inline = (src: string) => src.replace(/^import .*$/gm, "").replace(/^export /gm, "");

/** The resource's HTML, built from the same files Home serves at /_platform/*. */
export async function widgetAppHtml(asset: (path: string) => Promise<Uint8Array | undefined>): Promise<string> {
  const [css, chart, widgets, own] = await Promise.all(["platform-ui/ui.css", "platform-ui/chart.js", "platform-ui/widgets.js", "platform-ui/widget-own.js"].map(async (p) => {
    const data = await asset(p);
    if (!data) throw new Error(`missing platform asset ${p}`);
    return text(data);
  }));
  const script = [inline(chart), inline(widgets), inline(own), BRIDGE].join("\n");
  if (/<\/(script|style)/i.test(script + css)) throw new Error("widget app sources must not contain closing script/style tags");
  // The page's own policy, on top of whatever the chat client gives it: this one script runs (by its hash) and no
  // other, so no handler in a tool's markup; nothing loads from another address (an image is a data: one); no form
  // posts anywhere and no <base> moves an address.
  const hash = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(script)))));
  const policy = `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'`;
  // CSS joins ui.css's cascade layer ("hewn"), so the two cascade as one sheet, by specificity and order. The tool's
  // style stands before Hewn's: its rules are outside every layer and win over ui.css's wherever they stand, as in
  // Home's frame. A tool's keyframes by a name Hewn's sheet uses are left out (scopeCss): outside every layer, the
  // tool's would be the one in use.
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Hewn widget</title>
<style id="tool"></style>
<style>${css}
@layer hewn {${CSS}}</style>
</head>
<body>
<div id="w"></div>
<script type="module">${script}</script>
</body>
</html>`;
}
