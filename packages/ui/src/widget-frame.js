// SPDX-License-Identifier: Apache-2.0
// PROTOTYPE (hewn #249), not for merging. The script of the frame a tool's own widget is shown in on Home. Home
// posts the view; this draws it and posts back taps. The frame has an origin of its own, so the two sides check
// who is speaking by window, not by origin.
import { drawOwn, measure, wireTaps } from "./widget-own.js";

const root = document.getElementById("w");
const style = document.getElementById("tool");
// The checks' switch (the copying off) works only on a localhost address: never on a Hewn someone uses.
const raw = /(^|\.)localhost$/.test(location.hostname) && new URLSearchParams(location.search).has("raw");
const post = (m) => window.parent.postMessage(m, "*");

wireTaps(root, { tap: (tap) => post({ type: "tap", ...tap }), open: (at) => post({ type: "open", at }) });
window.addEventListener("contextmenu", (e) => (e.preventDefault(), post({ type: "menu", x: e.clientX, y: e.clientY })));
window.addEventListener("message", (e) => {
  if (e.source !== window.parent || !e.data) return;
  const m = e.data;
  if (m.type === "failed") for (const t of root.querySelectorAll("[data-busy]")) t.removeAttribute("data-busy");
  if (m.type !== "draw") return;
  document.documentElement.dataset.theme = m.theme === "light" ? "light" : "dark";
  document.body.className = `size-${m.size}`;
  const dropped = drawOwn(root, style, m.view, { raw });
  requestAnimationFrame(() => post({ type: "drawn", dropped, ...measure(root) }));
});
post({ type: "ready" });
