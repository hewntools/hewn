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
//
// A `style` attribute's own "!important" wins over every rule of a stylesheet, so an element that has the attribute
// gets the fit's font set on itself while this measures, and its attribute back as it was after.
const fit = document.getElementById("fit");
const inFit = (read) => {
  if (!fit) return read();
  fit.media = "all";
  const styled = [...root.querySelectorAll("[style]")].map((el) => [el, el.getAttribute("style")]);
  for (const [el] of styled) el.style.setProperty("font-family", fit.dataset.font, "important");
  try {
    return read();
  } finally {
    for (const [el, was] of styled) el.setAttribute("style", was);
    fit.media = "not all";
  }
};

// What the page around the frame is told after each drawing: what was left out, how it fits, and where its tap
// targets are (the page puts its own buttons over them).
let dropped = [];
let checked = false;
const said = (more) => post({ type: "drawn", dropped, ...(checked ? inFit(() => ({ ...measure(root), corner: inCorner(root), taps: tapBoxes(root) })) : { ...measure(root), taps: tapBoxes(root) }), ...more });

// The parts a tap has shown (or hidden): they stay so when the widget is drawn again, by a refresh or a change of
// light and dark, until the next tap on the same target. A part the new drawing lacks is forgotten.
const toggled = new Set();
const toggle = (id) => {
  if (!reveal(root, id)) return false;
  if (!toggled.delete(id)) toggled.add(id);
  return true;
};

// The frame has its tile's size from the start, unseen while it loads (hewn #983), so its first drawing's boxes are
// real: said again when the frame gets another size.
let drawn = false;
let size = "";
new ResizeObserver(() => {
  const now = `${root.clientWidth}x${root.clientHeight}`;
  if (drawn && now !== size) said();
  size = now;
}).observe(root);

window.addEventListener("message", (e) => {
  if (e.source !== window.parent) return;
  // A tap that shows a hidden part of the widget: no call, and the boxes may have moved. Hewn's check asks with a
  // number and is always answered with it, so it never waits for a part that isn't there (`missing`).
  if (e.data?.type === "show") {
    const found = toggle(e.data.id);
    if (typeof e.data.n === "number") said({ n: e.data.n, ...(found ? {} : { missing: true }) });
    else if (found) said();
    return;
  }
  if (e.data?.type !== "draw") return;
  // The tile's light or dark, for the design system's tokens and the page's own colour scheme: a frame whose scheme
  // differs from the page around it is given an opaque background by the browser.
  document.documentElement.dataset.theme = e.data.theme === "light" ? "light" : "dark";
  dropped = drawOwn(root, style, e.data.view);
  // Hewn's check shows each part itself, one at a time: its drawings start from none shown, so a part a walk cut
  // short left shown isn't in the next one.
  if (e.data.check === true) toggled.clear();
  for (const id of toggled) if (!reveal(root, id)) toggled.delete(id);
  // Hewn's check asks what stands in the corner it keeps for the tool's icon, and measures in its own fonts; Home doesn't.
  checked = e.data.check === true;
  drawn = true;
  size = `${root.clientWidth}x${root.clientHeight}`;
  // Asked with a number (Home, after a tap), the answer carries it: a "drawn" said for a new size is no answer to it.
  said(typeof e.data.n === "number" ? { n: e.data.n } : {});
});
post({ type: "ready" });
