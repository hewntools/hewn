// SPDX-License-Identifier: Apache-2.0
// The script of the frame a tool's own widget is shown in on Home (/widget-frame). Home posts the tool's layout,
// filled; this draws it (widget-own.js) and says when it has. The frame has an origin of its own (it is sandboxed), so
// the two sides know each other by window, not by origin: this listens to its parent only, and the page's policy
// lets nothing but Hewn's web client be that parent.
import { drawOwn, measure } from "./widget-own.js";

const root = document.getElementById("w");
const style = document.getElementById("tool");
const post = (message) => window.parent.postMessage(message, "*");

window.addEventListener("message", (e) => {
  if (e.source !== window.parent || e.data?.type !== "draw") return;
  // The tile's light or dark, for the design system's tokens and the page's own colour scheme: a frame whose scheme
  // differs from the page around it is given an opaque background by the browser.
  document.documentElement.dataset.theme = e.data.theme === "light" ? "light" : "dark";
  const dropped = drawOwn(root, style, e.data.view);
  post({ type: "drawn", dropped, ...measure(root) });
});
post({ type: "ready" });
