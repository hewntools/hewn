// SPDX-License-Identifier: Apache-2.0
// A widget its tool draws (ABI 2.8), made safe to show. This is Hewn's code, and the only script that runs where such
// a widget is drawn (widget-frame.js, the frame on Home).
//
// Two guards, one behind the other. The page's policy stops what would run or load: a script, a handler, an outside
// image, font or stylesheet. This file stops what the policy can't: a link or a form that would take the frame to
// another address, a <meta> that would do it without a tap, and anything else not on the short lists below. The
// tool's markup is parsed into a document that is never shown (DOMParser: nothing in it runs or loads), and only
// listed elements and attributes are copied out of it.
//
//   import { drawOwn } from "/_platform/widget-own.js";
//   const dropped = drawOwn(root, styleElement, { html, css });

const HTML_NS = "http://www.w3.org/1999/xhtml";
const SVG_NS = "http://www.w3.org/2000/svg";
const words = (s) => new Set(s.split(" "));
const HTML_OK = words("div span p b i em strong small s u br hr ul ol li dl dt dd h1 h2 h3 h4 time sup sub img table thead tbody tr th td figure figcaption");
const SVG_OK = words("svg g path circle ellipse rect line polyline polygon text tspan defs linearGradient radialGradient stop clipPath mask title desc");
const ATTR_OK = words(
  "class id style title role hidden lang dir alt width height " +
    "viewBox d cx cy r rx ry x y x1 y1 x2 y2 points fill stroke stroke-width stroke-linecap stroke-linejoin stroke-dasharray stroke-dashoffset opacity fill-opacity stroke-opacity " +
    "transform offset stop-color stop-opacity gradientUnits gradientTransform clip-path mask text-anchor dominant-baseline font-size font-weight preserveAspectRatio pathLength dx dy",
);
/** An image a widget may show: one it carries in itself. */
const IMAGE = /^data:image\/(png|jpeg|webp|gif|svg\+xml)[;,]/i;
/**
 * Whether CSS (a stylesheet or one value) names an outside address. A value may point at something inside the widget
 * (`url(#id)`) or carry an image in itself (`data:`), and nothing else. The page's policy would refuse the load
 * anyway, without a word; left out here, it is on the list of what was dropped.
 */
export const pointsOut = (css) => {
  // CSS reads "\75 rl(" as "url(": an escape is taken for what it stands for before the look.
  const read = css.replace(/\\([0-9a-f]{1,6})[ \t\n\f\r]?|\\([^\n\r\f0-9a-f])/gi, (_, hex, char) => (hex ? String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff) || 0xfffd) : char));
  return /url\s*\(\s*(?!["']?(#|data:image\/))/i.test(read) || /@import|expression\s*\(/i.test(read) || /image-set\s*\(|src\s*\(/i.test(read);
};

function attrOk(element, name, value) {
  if (element === "img" && name === "src") return IMAGE.test(value);
  if (name.startsWith("aria-")) return true;
  return ATTR_OK.has(name) && !pointsOut(value);
}

/** Copy what is allowed from `from` (a parsed tree that is never shown) into `to`. `dropped` gets a line for each thing left out. */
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
    copy(child, el, dropped);
    to.append(el);
  }
}

/**
 * Draw a tool's own view (`{ html, css }`, its layout filled by Hewn) into `root`, replacing what's there, and its
 * CSS into `style` (a <style> element). Returns what was left out, each thing once: an element or an attribute that
 * isn't on the lists, or the CSS when it names an outside address.
 */
export function drawOwn(root, style, view) {
  const dropped = [];
  const css = typeof view?.css === "string" ? view.css : "";
  style.textContent = pointsOut(css) ? (dropped.push("the CSS: it names an outside address"), "") : css;
  const parsed = new DOMParser().parseFromString(typeof view?.html === "string" ? view.html : "", "text/html");
  for (const el of parsed.head.children) dropped.push(`<${el.localName}>`);
  const out = document.createDocumentFragment();
  copy(parsed.body, out, dropped);
  root.replaceChildren(out);
  return [...new Set(dropped)];
}

/** How the drawing sits in its box: `cut` when some of it is outside the box and can't be seen. */
export function measure(root) {
  return { cut: root.scrollHeight > root.clientHeight + 1 || root.scrollWidth > root.clientWidth + 1 };
}
