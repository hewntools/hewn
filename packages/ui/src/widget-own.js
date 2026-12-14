// SPDX-License-Identifier: Apache-2.0
// PROTOTYPE (hewn #249), not for merging. A tool's own widget markup, made safe to show: this is Hewn's code, and the
// only script that runs where a tool's widget is drawn (the frame on Home, the widget page in an agent's chat).
//
// Two guards, one behind the other. The page's policy stops what would run or load: a script, a handler, an
// outside image, font or stylesheet. This file stops what the policy can't: a link or a form that would take the
// frame to another address, a <meta> that would do it without a tap, and anything else not on the short list below.
// The tool's markup is parsed into a document that is never shown (DOMParser: nothing in it runs or loads), and
// only listed elements and attributes are copied out of it.

const HTML_NS = "http://www.w3.org/1999/xhtml";
const SVG_NS = "http://www.w3.org/2000/svg";
const words = (s) => new Set(s.split(" "));
const HTML_OK = words("div span p b i em strong small s u br hr ul ol li dl dt dd h1 h2 h3 h4 time sup sub img button table thead tbody tr th td figure figcaption");
const SVG_OK = words("svg g path circle ellipse rect line polyline polygon text tspan defs linearGradient radialGradient stop clipPath mask title desc");
const ATTR_OK = words(
  "class id style title role hidden lang dir alt width height data-tap data-run data-open data-show " +
    "viewBox d cx cy r rx ry x y x1 y1 x2 y2 points fill stroke stroke-width stroke-linecap stroke-linejoin stroke-dasharray stroke-dashoffset opacity fill-opacity stroke-opacity " +
    "transform offset stop-color stop-opacity gradientUnits gradientTransform clip-path mask text-anchor dominant-baseline font-size font-weight preserveAspectRatio pathLength dx dy",
);
const IMAGE = /^data:image\/(png|jpeg|webp|gif|svg\+xml)[;,]/i;
// A value may point at something inside the widget (url(#id)) or carry an image in itself (data:), and nothing else.
const pointsOut = (value) => /url\s*\(\s*(?!["']?(#|data:image\/))/i.test(value) || /@import|expression\s*\(/i.test(value);

function attrOk(el, name, value) {
  if (el === "img" && name === "src") return IMAGE.test(value);
  if (name.startsWith("aria-") || name.startsWith("data-in-")) return true;
  return ATTR_OK.has(name) && !pointsOut(value);
}

/** Copy what is allowed from `from` (a parsed, inert tree) into `to`. `dropped` gets a line for each thing left out. */
function copy(from, to, dropped) {
  for (const child of from.childNodes) {
    if (child.nodeType === 3) to.append(child.textContent);
    if (child.nodeType !== 1) continue;
    const name = child.localName;
    const svg = child.namespaceURI === SVG_NS;
    if (!(svg ? SVG_OK.has(name) : child.namespaceURI === HTML_NS && HTML_OK.has(name))) {
      dropped.push(`<${name}>`);
      continue;
    }
    const el = svg ? document.createElementNS(SVG_NS, name) : document.createElement(name);
    for (const a of child.attributes) {
      if (attrOk(name, a.name, a.value)) el.setAttribute(a.name, a.value);
      else dropped.push(`${a.name} on <${name}>`);
    }
    if (name === "button") el.type = "button";
    copy(child, el, dropped);
    to.append(el);
  }
}

/**
 * Draw a tool's own view into `root`, its CSS into `style` (a <style> element). `raw` skips the copying, for the
 * prototype's check of what the page's policy stops alone. Returns what was left out.
 */
export function drawOwn(root, style, view, { raw = false } = {}) {
  const dropped = [];
  style.textContent = pointsOut(view.css || "") && !raw ? (dropped.push("the CSS: it points at an outside address"), "") : view.css || "";
  if (raw) root.innerHTML = view.html;
  else {
    const parsed = new DOMParser().parseFromString(view.html, "text/html");
    for (const el of parsed.head.children) dropped.push(`<${el.localName}>`);
    const out = document.createDocumentFragment();
    copy(parsed.body, out, dropped);
    root.replaceChildren(out);
  }
  return dropped;
}

/** What the draw looks like from outside: whether content is cut off, and tap targets under 36 px. */
export function measure(root) {
  const small = [...root.querySelectorAll("[data-tap],[data-run],[data-open],[data-show]")].map((t) => t.getBoundingClientRect()).filter((r) => r.width < 36 || r.height < 36).map((r) => `${Math.round(r.width)}x${Math.round(r.height)}`);
  return { cut: root.scrollHeight > root.clientHeight + 1 || root.scrollWidth > root.clientWidth + 1, small };
}

/**
 * Taps. `on.tap({ id } | { run, input })` runs something, `on.open(place)` opens the tool, and a show tap is done
 * here, with no call. A tapped part is marked busy until the next draw.
 */
export function wireTaps(root, on) {
  root.addEventListener("click", (e) => {
    const t = e.target instanceof Element ? e.target.closest("[data-tap],[data-run],[data-open],[data-show]") : null;
    if (!t || !root.contains(t)) return on.open();
    const d = t.dataset;
    if (d.show !== undefined) {
      const hidden = root.querySelector(`#${CSS.escape(d.show)}`);
      if (hidden) hidden.hidden = !hidden.hidden;
      return;
    }
    if (d.open !== undefined) return on.open(d.open);
    if (t.hasAttribute("data-busy")) return;
    t.setAttribute("data-busy", "");
    if (d.tap !== undefined) return on.tap({ id: d.tap });
    const input = {};
    for (const [k, v] of Object.entries(d)) if (/^in[A-Z]/.test(k)) input[k[2].toLowerCase() + k.slice(3)] = v;
    on.tap({ run: d.run, input });
  });
}
