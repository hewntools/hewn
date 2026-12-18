// SPDX-License-Identifier: Apache-2.0
// The script of the frame a tool's own widget is shown in on Home (/widget-frame). Home posts the tool's layout,
// filled; this draws it (widget-own.js) and says when it has. The frame has an origin of its own (it is sandboxed), so
// the two sides know each other by window, not by origin: this listens to its parent only, and the page's policy
// lets nothing but Hewn's web client be that parent.
import { drawOwn, inCorner, measure, reveal, tapBoxes } from "./widget-own.js";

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

// What the page around the frame is told after each drawing: what was left out, how it fits, and where its tap
// targets are (the page puts its own buttons over them).
let dropped = [];
let checked = false;
const said = () => post({ type: "drawn", dropped, ...(checked ? inFit(() => ({ ...measure(root), corner: inCorner(root), taps: tapBoxes(root) })) : { ...measure(root), taps: tapBoxes(root) }) });

// The page shows the frame only once its first drawing is there, and a box has no size before that: said again when
// the frame gets its size, or another one.
let drawn = false;
let size = "";
new ResizeObserver(() => {
  const now = `${root.clientWidth}x${root.clientHeight}`;
  if (drawn && now !== size) said();
  size = now;
}).observe(root);

window.addEventListener("message", (e) => {
  if (e.source !== window.parent) return;
  // A tap that shows a hidden part of the widget: no call, and the boxes may have moved.
  if (e.data?.type === "show") return void (reveal(root, e.data.id) && said());
  if (e.data?.type !== "draw") return;
  // The tile's light or dark, for the design system's tokens and the page's own colour scheme: a frame whose scheme
  // differs from the page around it is given an opaque background by the browser.
  document.documentElement.dataset.theme = e.data.theme === "light" ? "light" : "dark";
  dropped = drawOwn(root, style, e.data.view);
  // Hewn's check asks what stands in the corner it keeps for the tool's icon, and measures in its own fonts; Home doesn't.
  checked = e.data.check === true;
  drawn = true;
  size = `${root.clientWidth}x${root.clientHeight}`;
  said();
});
post({ type: "ready" });
