// SPDX-License-Identifier: AGPL-3.0-or-later
// ui://hewn/widget: the MCP Apps UI resource that draws a widget inside an agent chat (Claude,
// ChatGPT and other MCP Apps hosts render it in a sandboxed iframe). It is platform code, versioned
// with Hewn: the design system, chart.js and widgets.js inlined (no network at all) plus a small
// bridge that takes the widgets_show result from the host and draws its view model. Capability
// code never reaches the chat; only the view model does.
import { text } from "@hewntools/core/files.ts";

import { WIDGET_APP_MIME, WIDGET_APP_URI } from "@hewntools/spec/agents.ts";
export { WIDGET_APP_MIME, WIDGET_APP_URI };

/** The host side of MCP Apps (JSON-RPC over postMessage): initialize, then draw each tool result. */
const BRIDGE = `
const root = document.getElementById("w");
let nextId = 1;
const pending = new Map();
const post = (m) => window.parent.postMessage({ jsonrpc: "2.0", ...m }, "*");
const request = (method, params) => new Promise((ok) => { const id = nextId++; pending.set(id, ok); post({ id, method, params }); });
// PROTOTYPE (hewn #249): the root always says which theme it is, so a tool's CSS can tell (as on Home).
const theme = (ctx) => { document.documentElement.dataset.theme = ctx && (ctx.theme === "dark" || ctx.theme === "light") ? ctx.theme : document.documentElement.dataset.theme || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"); };
theme();
// Nothing drawn yet is not a size: a host that shrinks the frame to 0 may stop laying it out.
const size = () => root.scrollHeight > 0 && post({ method: "ui/notifications/size-changed", params: { width: Math.ceil(root.scrollWidth), height: Math.ceil(document.body.scrollHeight) } });
// ---------- PROTOTYPE (hewn #249), not for merging: a view the tool drew ----------
// It arrives in the result's _meta, and is copied into this page by Hewn's own code (widget-own.js, inlined above).
// The page's own policy (the <meta> in its head) lets this script run and nothing a tool wrote.
// The checks' switch (the copying off) works only on a localhost address: never on a Hewn someone uses.
const RAW = /(^|\\.)localhost$/.test(location.hostname) && new URLSearchParams(location.search).has("raw");
let ownNow;
const ownStyle = document.head.appendChild(document.createElement("style"));
wireTaps(root, {
  open: () => {},
  tap: async (tap) => {
    const s = ownNow && ownNow.s;
    const declared = tap.id !== undefined ? ownNow.view.taps[tap.id] : (ownNow.view.declares || []).includes(tap.run) ? { run: tap.run, input: tap.input } : null;
    if (!s || !declared || !declared.run) return;
    const [operation, version] = declared.run.split("@");
    const r = await request("tools/call", { name: "capabilities_invoke", arguments: { capabilityId: s.capabilityId, operation, operationVersion: Number(version), input: declared.input || {} } });
    if (r && r.isError) return root.querySelectorAll("[data-busy]").forEach((t) => t.removeAttribute("data-busy"));
    draw(await request("tools/call", { name: "widgets_show", arguments: { capabilityId: s.capabilityId, widget: s.widget, input: s.input || {}, size: s.size } }));
  },
});
// How the markup first reached this page, in a line under the widget: a try in a real client answers the report's
// second question by reading it.
let via;
const viaLine = (text) => Object.assign(document.createElement("p"), { className: "proto-via", textContent: "prototype: " + text });
const within = (p, ms) => Promise.race([p, new Promise((ok) => setTimeout(ok, ms))]);
function drawOwnView(s, view, how) {
  ownNow = { s, view };
  via = via || how;
  const box = Object.assign(document.createElement("div"), { className: "own own-" + (s.size || "medium") });
  root.replaceChildren(box, viaLine("the markup arrived " + via));
  const dropped = drawOwn(box, ownStyle, view, { raw: RAW });
  post({ method: "notifications/message", params: { level: "debug", logger: "hewn-widget", data: { dropped, ...measure(box) } } });
  setTimeout(size, 0);
}
function draw(result, how) {
  const s = result && result.structuredContent;
  const own = result && result._meta && result._meta["hewn/widget"];
  if (s && own) return drawOwnView(s, own, how || "in the result's _meta");
  ownNow = undefined;
  ownStyle.textContent = "";
  if (!s || !s.view) {
    const t = result && Array.isArray(result.content) ? result.content.find((c) => c.type === "text") : null;
    root.replaceChildren(Object.assign(document.createElement("pre"), { className: "jw-fallback", textContent: t ? t.text : "" }));
    // The widget is one its tool draws, but the client kept the result's _meta from this page: ask for the widget
    // from here (a page's own call gets the whole result). The text stays if that brings no markup either.
    if (s && s.own && !how) {
      within(request("tools/call", { name: "widgets_show", arguments: { capabilityId: s.capabilityId, widget: s.widget, input: s.input || {}, size: s.size } }), 8000).then((again) => {
        const o = again && again._meta && again._meta["hewn/widget"];
        if (o) return drawOwnView(again.structuredContent || s, o, "by this page's own call (not in the result's _meta)");
        root.append(viaLine("no markup reached this page: not in the result's _meta, and this page's own call " + (again ? "brought none" : "got no answer")));
        setTimeout(size, 0);
      });
    }
  } else renderWidget(root, s.view, { size: s.size || "medium", title: s.title || "", icon: s.icon, onButton: (b, btn) => press(s, b, btn) });
  setTimeout(size, 0);
}
new ResizeObserver(size).observe(root);
// A button runs the capability's operation through the host (as the chat's agent, under its
// grants; destructive ones wait for the owner in Hewn), then the widget is shown again, fresh.
async function press(s, b, btn) {
  const [operation, version] = b.operation.split("@");
  btn.disabled = true;
  const r = await request("tools/call", { name: "capabilities_invoke", arguments: { capabilityId: s.capabilityId, operation, operationVersion: Number(version), input: b.input || {} } });
  if (r && r.isError) {
    btn.disabled = false;
    const t = Array.isArray(r.content) ? r.content.find((c) => c.type === "text") : null;
    let message = "That didn't work.";
    try { message = JSON.parse(t.text).message || message; } catch {}
    btn.title = message;
    btn.textContent = "! " + b.label;
    return;
  }
  draw(await request("tools/call", { name: "widgets_show", arguments: { capabilityId: s.capabilityId, widget: s.widget, input: s.input || {}, size: s.size } }));
}
window.addEventListener("message", (e) => {
  if (e.source !== window.parent) return;
  const m = e.data;
  if (!m || m.jsonrpc !== "2.0") return;
  if (m.id !== undefined && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id); return; }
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
.proto-via { margin: 6px 2px 0; font: 11px/1.3 ui-monospace, monospace; color: var(--text-2, #888); }
#w .jw { height: auto; min-height: 120px; }
#w .jw-large { min-height: 300px; }
.jw-fallback { margin: 0; white-space: pre-wrap; font: var(--fs-sm)/1.4 var(--font); }
/* PROTOTYPE (hewn #249): the box a tool's own widget is drawn in, at Home's sizes. */
#w .own { border: 1px solid var(--border); border-radius: var(--radius-lg); background: var(--surface); overflow: hidden; }
#w .own-small { width: 120px; height: 116px; }
#w .own-medium { width: 252px; height: 116px; }
#w .own-large { width: 252px; height: 272px; }
#w [data-tap], #w [data-run], #w [data-show] { cursor: pointer; }
#w [data-busy] { opacity: .45; }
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
  // PROTOTYPE (hewn #249): the page's own policy, on top of whatever the client gives it. Only this one script
  // runs (by its hash): no handler in a tool's markup, no other script, nothing from another address, no form.
  const hash = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(script)))));
  const policy = `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'`;
  if (/<\/(script|style)/i.test(script + css)) throw new Error("widget app sources must not contain closing script/style tags");
  // CSS joins ui.css's cascade layer ("hewn"), so the two cascade as one sheet, by specificity and order.
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Hewn widget</title>
<style>${css}
@layer hewn {${CSS}}</style>
</head>
<body>
<div id="w"></div>
<script type="module">${script}</script>
</body>
</html>`;
}
