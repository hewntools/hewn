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
  "class id style title role hidden lang dir alt width height data-tap " +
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

/**
 * The selectors of the CSS's rules that style the page around the layout (`html`, `body`, `:root`) and not the
 * layout's own elements. Home's frame would take such a rule; the widget page of an agent's chat holds the CSS to
 * the drawing (scopeCss) and wouldn't, so the two would differ. A rule that only starts from there
 * (`html[data-theme="dark"] .row`) styles the layout, and `*` names nothing: neither is one.
 */
const PAGE = /(^|[\s,>+~(])(html|body)(?![\w-])|:root(?![\w-])/i;
/** How drawOwn's list names such a rule: these words, then the rule's selector in quotes. */
export const PAGE_RULE = "the CSS's rule for ";
function stylesPage(sheet, doc) {
  const found = [];
  const walk = (rules) => {
    for (const rule of rules) {
      const selector = rule.selectorText;
      try {
        if (typeof selector === "string" && PAGE.test(selector) && (doc.documentElement.matches(selector) || doc.body.matches(selector))) found.push(selector);
      } catch {
        // A selector this browser can't match styles nothing here.
      }
      if (rule.cssRules) walk(rule.cssRules);
    }
  };
  if (sheet) walk(sheet.cssRules);
  return found;
}

/**
 * Hold the tool's CSS (already in `style`, from drawOwn) to the drawing: for a page that has more in it than the
 * drawing, as the widget page of an agent's chat has (Hewn's box, the tool's icon, its buttons, a line of its
 * words). Each rule the browser read goes inside one `@scope` of `root`, the selector of the drawing's root, so it
 * styles that root and what is in it and nothing else of the page. It is put there rule by rule, as the browser
 * read it, so no brace in the tool's CSS can close the scope. Keyframes stay beside it: a name, with no reach of its
 * own, unless the page's own sheets use that name. Any other rule that isn't about elements (a font, a registered
 * property) is left out.
 *
 * False when the browser has no `@scope`: the CSS is taken out, and the page shows the widget another way.
 */
export function scopeCss(style, root) {
  const view = style.ownerDocument.defaultView;
  const read = style.sheet ? [...style.sheet.cssRules] : [];
  style.textContent = `@scope (${root}) {}`;
  const sheet = style.sheet;
  const scope = sheet?.cssRules[0];
  if (!view.CSSScopeRule || !(scope instanceof view.CSSScopeRule)) return (style.textContent = ""), false;
  // The page's own keyframes' names. A tool's keyframes stand outside every layer, so of two with one name the tool's
  // would be the one in use, Hewn's busy line included: a tool's keyframes by a name the page uses are left out.
  const taken = new Set();
  const names = (rules) => {
    for (const r of rules) {
      if (r instanceof view.CSSKeyframesRule) taken.add(r.name);
      else if (r.cssRules) names(r.cssRules);
    }
  };
  for (const other of style.ownerDocument.styleSheets) if (other !== sheet) names(other.cssRules);
  const inside = [view.CSSStyleRule, view.CSSMediaRule, view.CSSSupportsRule, view.CSSContainerRule, view.CSSLayerBlockRule, view.CSSStartingStyleRule, view.CSSScopeRule].filter(Boolean);
  for (const rule of read) {
    try {
      if (rule instanceof view.CSSKeyframesRule) {
        if (!taken.has(rule.name)) sheet.insertRule(rule.cssText, sheet.cssRules.length);
      } else if (inside.some((kind) => rule instanceof kind)) scope.insertRule(rule.cssText, scope.cssRules.length);
    } catch {
      // A rule the browser read and won't take back is left out.
    }
  }
  fromPage(scope.cssRules, view);
  return true;
}

/**
 * Inside `@scope`, a selector with no `:scope` of its own is read as starting at the scope's root, so one that starts
 * from the page (`html[data-theme="dark"] .row`) would match nothing there, though Home's frame applies it. The page's
 * part of such a selector is kept and the scope's root put after it (`html[data-theme="dark"] :scope .row`): the root
 * stands where the frame's body would. Rules inside a group (`@media`, `@supports`…) get the same; a nested rule's
 * selector is its parent's business.
 */
function fromPage(rules, view) {
  for (const rule of rules) {
    if (rule instanceof view.CSSStyleRule) {
      const list = splitList(rule.selectorText);
      const scoped = list.map((s) => scopedFromPage(s) ?? s);
      if (scoped.some((s, i) => s !== list[i])) rule.selectorText = scoped.join(", ");
    } else if (rule.cssRules) fromPage(rule.cssRules, view);
  }
}

/** A selector list's selectors, split at its own commas (not those in brackets, parentheses or quotes). */
function splitList(list) {
  const out = [];
  let depth = 0, quote = "", from = 0;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (c === "\\") i++;
    else if (quote) quote = c === quote ? "" : quote;
    else if (c === '"' || c === "'") quote = c;
    else if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (c === "," && !depth) out.push(list.slice(from, i).trim()), (from = i + 1);
  }
  out.push(list.slice(from).trim());
  return out;
}

const PAGE_LEAD = /^(?:html|body|:root)(?![\w-])/i;
/**
 * `selector` with the scope's root after its leading compounds for the page's own elements (html, body, :root), or
 * null when it starts with none of them, names one already (`:scope`, `&`), or is nothing but them (a rule for the
 * page itself, which the check fails).
 */
function scopedFromPage(selector) {
  if (/:scope(?![\w-])|&/.test(selector)) return null;
  let i = 0, end = -1, combinator = "";
  for (;;) {
    const start = i;
    let depth = 0, quote = "";
    for (; i < selector.length; i++) {
      const c = selector[i];
      if (c === "\\") i++;
      else if (quote) quote = c === quote ? "" : quote;
      else if (c === '"' || c === "'") quote = c;
      else if (c === "(" || c === "[") depth++;
      else if (c === ")" || c === "]") depth--;
      else if (!depth && /[\s>+~]/.test(c)) break;
    }
    if (!PAGE_LEAD.test(selector.slice(start, i))) {
      i = start;
      break;
    }
    end = i;
    const between = /^\s*([>+~]?)\s*/.exec(selector.slice(i));
    combinator = between[1];
    i += between[0].length;
    if (i >= selector.length) return null;
  }
  if (end < 0) return null;
  return `${selector.slice(0, end)} :scope ${combinator ? `${combinator} ` : ""}${selector.slice(i)}`;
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
  // Not left out here (Home's frame has only the drawing), and named all the same: Hewn's check fails it.
  for (const selector of stylesPage(style.sheet, root.ownerDocument)) dropped.push(`${PAGE_RULE}"${selector.length > 40 ? `${selector.slice(0, 40)}…` : selector}"`);
  const parsed = new DOMParser().parseFromString(typeof view?.html === "string" ? view.html : "", "text/html");
  for (const el of parsed.head.children) dropped.push(`<${el.localName}>`);
  const out = document.createDocumentFragment();
  copy(parsed.body, out, dropped);
  root.replaceChildren(out);
  return [...new Set(dropped)];
}

/**
 * How the drawing sits in its box: `cut` when some of it is outside the box and can't be seen, and `scrolls` (the
 * part, as a tag) when a part of it holds more than it shows and would scroll. A widget doesn't scroll: nothing in
 * it takes a swipe or a wheel, so what such a part holds past its box is never seen.
 */
export function measure(root) {
  const view = root.ownerDocument.defaultView;
  let scrolls;
  for (const el of root.querySelectorAll("*")) {
    if (el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1) continue;
    const cs = view.getComputedStyle(el);
    if (!/auto|scroll/.test(`${cs.overflowX} ${cs.overflowY}`)) continue;
    scrolls = tagOf(el);
    break;
  }
  return { cut: root.scrollHeight > root.clientHeight + 1 || root.scrollWidth > root.clientWidth + 1, ...(scrolls ? { scrolls } : {}) };
}

const px = (cs, name) => parseFloat(cs.getPropertyValue(name)) || 0;
/**
 * What of a rectangle shows: cut by every element from `from` up that clips what overflows it, the widget's own box
 * included. A text cut short with an ellipsis (`text`) ends at its block's content edge, so the padding beside it
 * stays free.
 */
function showing(root, view, rect, from, text = false) {
  let { left, top, right, bottom } = rect;
  for (let el = from; el && el !== root.parentElement; el = el.parentElement) {
    const cs = view.getComputedStyle(el);
    const [x, y] = [cs.overflowX !== "visible", cs.overflowY !== "visible"];
    if (!x && !y) continue;
    const b = el.getBoundingClientRect();
    const pad = text && x && cs.textOverflow !== "clip";
    if (x) {
      left = Math.max(left, b.left + px(cs, "border-left-width") + (pad ? px(cs, "padding-left") : 0));
      right = Math.min(right, b.right - px(cs, "border-right-width") - (pad ? px(cs, "padding-right") : 0));
      text = false;
    }
    if (y) (top = Math.max(top, b.top + px(cs, "border-top-width"))), (bottom = Math.min(bottom, b.bottom - px(cs, "border-bottom-width")));
  }
  return { left, top, right, bottom };
}

/**
 * The widget's tap targets as they show (hewn #266): each one's id (`data-tap`, which Hewn wrote when it filled the
 * layout), its box in the widget, its corners and its words. The page around the frame puts a button of its own over
 * each box: nothing in the frame takes a tap. One that doesn't show (hidden, or with no size) is left out.
 *
 * The box is what shows of the target: a part that clips it, or the widget's own edge, cuts it (`cut`), and one cut
 * out of sight is left out. A button over what can't be seen would take a tap and the keyboard's focus all the same.
 */
export function tapBoxes(root) {
  const box = root.getBoundingClientRect();
  const view = root.ownerDocument.defaultView;
  const out = [];
  for (const el of root.querySelectorAll("[data-tap]")) {
    const whole = el.getBoundingClientRect();
    if (whole.width < 1 || whole.height < 1 || !shown(el, root, view)) continue;
    const r = showing(root, view, whole, el.parentElement);
    const [w, h] = [r.right - r.left, r.bottom - r.top];
    if (w < 1 || h < 1) continue;
    const cut = whole.width - w > 0.5 || whole.height - h > 0.5;
    // A label or a title of spaces is none (the data may have left it so): the next one down names the target.
    const said = (text) => (text ?? "").trim().replace(/\s+/g, " ");
    const words = said(el.getAttribute("aria-label")) || said(el.textContent) || said(el.getAttribute("title"));
    out.push({ id: el.getAttribute("data-tap"), x: r.left - box.left, y: r.top - box.top, w, h, radius: parseFloat(view.getComputedStyle(el).borderTopLeftRadius) || 0, words: words.slice(0, 80), ...(cut ? { cut: true } : {}) });
  }
  return out;
}

/** Show or hide a part of the widget by its id (a `data-show` tap). True when there is such a part. */
export function reveal(root, id) {
  const part = typeof id === "string" && id ? root.querySelector(`#${CSS.escape(id)}`) : null;
  if (part) part.hidden = !part.hidden;
  return !!part;
}

/** The corner a tool keeps free, top right: Hewn puts the tool's icon there. In px, each way. */
export const CORNER = 36;

const SHAPES = "path, circle, ellipse, rect, line, polyline, polygon, text";
/**
 * Whether an element draws anything, up to `root`: not hidden itself (`visibility` comes down from the elements
 * around it by itself), and inside nothing that is see-through (`opacity` doesn't: a box with `opacity: 0` hides all it holds).
 */
const shown = (el, root, view) => {
  if (view.getComputedStyle(el).visibility === "hidden") return false;
  for (let at = el; at && at !== root.parentElement; at = at.parentElement) if (!(Number(view.getComputedStyle(at).opacity) > 0)) return false;
  return true;
};
/** Whether a CSS colour paints anything: not `transparent`, and not with an alpha of 0. */
const paints = (color) => !!color && color !== "transparent" && !/^rgba\([^)]*,\s*0\)$/.test(color) && !/\/\s*0\)$/.test(color);
const tagOf = (el) => `<${el.localName}${el.getAttribute("class") ? ` class="${el.getAttribute("class").slice(0, 40)}"` : ""}>`;

/**
 * What the tool drew in the free corner, in words for its builder; empty when it is free. It sees what has an
 * element or a text of its own: text, a picture, a drawing's shapes, and a box with its own border or background
 * that is smaller than the widget (one that fills it is the widget's background, and the icon sits on it). It can't
 * see what is painted without one: a ::before or ::after, a shadow, a gradient's bright part. A tap target is held to
 * it whatever it paints: Home lays a button of its own over it.
 */
export function inCorner(root) {
  const box = root.getBoundingClientRect();
  const corner = { left: box.right - CORNER, top: box.top, right: box.right, bottom: box.top + CORNER };
  // More than a pixel of it, both ways: an edge that only touches the corner is not in it.
  const inside = (r) => Math.min(r.right, corner.right) - Math.max(r.left, corner.left) > 1 && Math.min(r.bottom, corner.bottom) - Math.max(r.top, corner.top) > 1;
  const fills = (r) => r.left <= box.left + 1 && r.top <= box.top + 1 && r.right >= box.right - 1 && r.bottom >= box.bottom - 1;
  const view = root.ownerDocument.defaultView;
  const found = new Set();
  const texts = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = texts.nextNode(); node; node = texts.nextNode()) {
    const said = node.data.trim();
    if (!said || !node.parentElement || node.parentElement.closest("svg") || !shown(node.parentElement, root, view)) continue;
    const range = root.ownerDocument.createRange();
    range.selectNodeContents(node);
    // A line of text is a box as tall as its font, and the letters start a little below its top (about 0.15 em in
    // the fonts the check measures in): the corner is held to the letters, as a builder sees them.
    const above = 0.15 * px(view.getComputedStyle(node.parentElement), "font-size");
    const letters = (r) => ({ left: r.left, right: r.right, top: r.top + above, bottom: r.bottom });
    if ([...range.getClientRects()].map(letters).some((r) => inside(r) && inside(showing(root, view, r, node.parentElement, true)))) found.add(`the text "${said.length > 24 ? `${said.slice(0, 24)}…` : said}"`);
  }
  for (const el of root.querySelectorAll("*")) {
    if (!shown(el, root, view)) continue;
    const cs = view.getComputedStyle(el);
    const r = el.getBoundingClientRect();
    if (!inside(r) || !inside(showing(root, view, r, el.parentElement))) continue;
    // A tap target, though it paints nothing: Home lays a button of its own over it, which would cover the icon.
    if (el.hasAttribute("data-tap")) found.add(`a tap target (${tagOf(el)})`);
    else if (el.localName === "img") found.add(`a picture (${tagOf(el)})`);
    else if (el.ownerSVGElement) el.matches(SHAPES) && found.add(`a drawing (${tagOf(el.ownerSVGElement)})`);
    else if (el.localName !== "svg" && !fills(r)) {
      const bordered = ["top", "right", "bottom", "left"].some((side) => px(cs, `border-${side}-width`) > 0 && !/^(none|hidden)$/.test(cs.getPropertyValue(`border-${side}-style`)) && paints(cs.getPropertyValue(`border-${side}-color`)));
      if (bordered || paints(cs.backgroundColor) || cs.backgroundImage !== "none") found.add(`a box (${tagOf(el)})`);
    }
  }
  return [...found].slice(0, 4);
}
