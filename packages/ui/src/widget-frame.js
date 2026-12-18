// SPDX-License-Identifier: Apache-2.0
// The script of the frame a tool's own widget is shown in on Home (/widget-frame). Home posts the tool's layout,
// filled; this draws it (widget-own.js) and says when it has. The frame has an origin of its own (it is sandboxed), so
// the two sides know each other by window, not by origin: this listens to its parent only, and the page's policy
// lets nothing but Hewn's web client be that parent.
import { drawOwn, inCorner, measure } from "./widget-own.js";

const root = document.getElementById("w");
const style = document.getElementById("tool");
const post = (message) => window.parent.postMessage(message, "*");
// Hewn's check brings a style of its own (#fit, off until asked): fonts that are the same on every machine, to
// measure in. The drawing stays in the tool's fonts. On Home there is none, and nothing asks.
const fit = document.getElementById("fit");
const inFit = (read) => {
  if (!fit) return read();
  fit.media = "all";
  try {
    return read();
  } finally {
    fit.media = "not all";
  }
};

window.addEventListener("message", (e) => {
  if (e.source !== window.parent || e.data?.type !== "draw") return;
  // The tile's light or dark, for the design system's tokens and the page's own colour scheme: a frame whose scheme
  // differs from the page around it is given an opaque background by the browser.
  document.documentElement.dataset.theme = e.data.theme === "light" ? "light" : "dark";
  const dropped = drawOwn(root, style, e.data.view);
  // Hewn's check asks what stands in the corner it keeps for the tool's icon; Home doesn't.
  post({ type: "drawn", dropped, ...(e.data.check === true ? inFit(() => ({ ...measure(root), corner: inCorner(root) })) : measure(root)) });
});
post({ type: "ready" });
