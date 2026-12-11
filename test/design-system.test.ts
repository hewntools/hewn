// SPDX-License-Identifier: AGPL-3.0-or-later
// The design system's drift checks (design/hewn/DESIGN-SYSTEM.md): the gallery lists every specimen card, every
// class in ui.css is named in the doc and shown on a card, and the web client's layout file uses the system's tokens
// with no colours, radii or fonts of its own. Each check has a list of the gaps known today. A new gap fails the
// test, and a gap that is fixed has to be taken off its list, so the lists only shrink; adding to one is a review
// question.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";

const ROOT = join(import.meta.dirname, "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const UI_CSS = "packages/ui/src/ui.css";
const DOC = "design/hewn/DESIGN-SYSTEM.md";
const GALLERY = "design/hewn/gallery.html";
const HOME = dirname(GALLERY);
const CARDS = join(HOME, "cards");
/** The layout files: they place things on top of ui.css and draw nothing of their own. */
const LAYOUT_FILES = ["packages/host-workerd/web/app.css"];

type Rule = { selector: string; declarations: string[] };

/**
 * Every rule of a stylesheet: its selector (or at-rule prelude) and its declarations, nested blocks flattened.
 * Strings are emptied and comments dropped in one pass, so neither hides the other; a `;` inside parentheses
 * (`url(data:…;base64,…)`) doesn't end a declaration.
 */
function rules(css: string): Rule[] {
  const text = css.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\/\*[\s\S]*?\*\//g, (m) => (m.startsWith("/*") ? "" : '""'));
  const out: Rule[] = [];
  const open: Rule[] = [];
  let buf = "";
  let depth = 0;
  for (const ch of text) {
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    if (ch === "{" && depth === 0) {
      const rule: Rule = { selector: buf.trim(), declarations: [] };
      open.push(rule);
      out.push(rule);
      buf = "";
    } else if ((ch === "}" || ch === ";") && depth === 0) {
      if (buf.trim() && open.length) open.at(-1)!.declarations.push(buf.trim());
      if (ch === "}") open.pop();
      buf = "";
    } else buf += ch;
  }
  return out;
}

/** The class names a stylesheet's selectors use (attribute selectors and at-rule preludes left out). */
function classes(css: string): string[] {
  const names = new Set<string>();
  for (const { selector } of rules(css)) {
    if (selector.startsWith("@")) continue;
    for (const m of selector.replace(/\[[^\]]*\]/g, "").matchAll(/\.(-?[a-zA-Z_][\w-]*)/g)) names.add(m[1]);
  }
  return [...names].sort();
}

/** The specimen cards, as paths relative to the gallery. */
function cards(): string[] {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
      const path = join(dir, e.name);
      if (e.isDirectory()) walk(path);
      else if (e.name.endsWith(".card.html")) found.push(relative(HOME, path));
    }
  };
  walk(CARDS);
  return found.sort();
}

/** The cards the gallery lists, in its order. */
function galleryCards(): string[] {
  const m = /const CARDS = \[([\s\S]*?)\];/.exec(read(GALLERY));
  assert.ok(m, "the gallery has a `const CARDS = [...]` list");
  return [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
}

/** The classes a script gives elements: `className = "…"`, `classList.add("…", …)` and `{ class: "…" }`. */
function scriptClasses(js: string): string[] {
  const found: string[] = [];
  const words = (s: string) => found.push(...s.split(/\s+/).filter(Boolean));
  for (const m of js.matchAll(/className\s*=\s*["'`]([^"'`]*)["'`]/g)) words(m[1]);
  for (const m of js.matchAll(/classList\.(?:add|toggle)\(([^)]*)\)/g)) for (const s of m[1].matchAll(/["'`]([^"'`]*)["'`]/g)) words(s[1]);
  for (const m of js.matchAll(/\bclass\s*:\s*["'`]([^"'`]*)["'`]/g)) words(m[1]);
  return found;
}

/** The classes a card shows: in its markup, and given by its scripts and the scripts they load from the repo. */
function cardClasses(card: string): string[] {
  const path = join(HOME, card);
  const html = read(path);
  const found = [...html.matchAll(/class="([^"]*)"/g)].flatMap((m) => m[1].split(/\s+/));
  const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  const loaded = [
    ...[...html.matchAll(/<script[^>]*\bsrc="([^"]+)"/g)].map((m) => m[1]),
    ...scripts.flatMap((s) => [...s.matchAll(/from\s*["']([^"']+\.js)["']/g)].map((m) => m[1])),
  ];
  for (const src of loaded) scripts.push(read(join(dirname(path), src)));
  return [...found, ...scripts.flatMap(scriptClasses)];
}

/**
 * The class names the doc names: every `.name` in it, with its shorthand spelled out. `.toast(-region)` names
 * `toast` and `toast-region`; `.drawer(-main|-head|-body)` names `drawer` and the three; `.dot(.live|.ok)` names
 * `dot`, `live` and `ok`.
 */
function docNames(doc: string): Set<string> {
  const names = new Set<string>();
  for (const m of doc.matchAll(/\.([a-zA-Z_][\w-]*)(?:\(([^)]*)\))?/g)) {
    names.add(m[1]);
    for (const alt of (m[2] ?? "").split("|").map((a) => a.trim())) {
      if (/^-[\w-]+$/.test(alt)) names.add(m[1] + alt);
      else if (/^\.[\w-]+$/.test(alt)) names.add(alt.slice(1));
    }
  }
  return names;
}

/** Where a known-gap list is out of date: gaps that are new, and listed gaps that are fixed. */
function ratchet(label: string, misfits: string[], known: readonly string[]) {
  const extra = misfits.filter((c) => !known.includes(c));
  assert.deepEqual(extra, [], `${label}: ${extra.length} new; fix them rather than adding them to the list`);
  const fixed = known.filter((c) => !misfits.includes(c));
  assert.deepEqual(fixed, [], `${label}: these fit now; take them off the list`);
}

test("a stylesheet's classes are read from its selectors only", () => {
  const css = `/* .in-comment { } */
    @media (max-width: 600px) { .a > .b:hover, .c::before { content: ".in-string"; } }
    a[href$=".svg"] .d { color: var(--text); }
    @supports (display: grid) { @media (min-width: 1px) { .e.f-g { gap: 0.5rem; } } }
    .x::after { content: "/*"; } .y { color: var(--text); }`;
  assert.deepEqual(classes(css), ["a", "b", "c", "d", "e", "f-g", "x", "y"], "a comment opener inside a string hides nothing");
});

test("a `;` inside parentheses doesn't end a declaration", () => {
  const [rule] = rules(`.a { background: url(data:image/svg+xml;base64,AAA=) no-repeat; color: var(--text) }`);
  assert.deepEqual(rule.declarations, ["background: url(data:image/svg+xml;base64,AAA=) no-repeat", "color: var(--text)"]);
});

test("a card's classes include those its scripts give", () => {
  assert.deepEqual(scriptClasses(`a.className = "legend wide"; b.classList.add("chart", 'x'); el("g", { class: "axis" });`), ["legend", "wide", "chart", "x", "axis"]);
});

test("the doc's shorthand names each class it spells", () => {
  const names = docNames("`.toast(-region)`, `.drawer(-main|-head|-body)`, `.dot(.live|.ok)` and `.card.flat`");
  for (const n of ["toast", "toast-region", "drawer", "drawer-main", "drawer-head", "drawer-body", "dot", "live", "ok", "card", "flat"]) {
    assert.ok(names.has(n), n);
  }
  assert.ok(!names.has("region"));
});

test("every class in ui.css is named in DESIGN-SYSTEM.md", () => {
  const named = docNames(read(DOC));
  const unnamed = classes(read(UI_CSS)).filter((c) => !named.has(c));
  ratchet("classes not named in the doc", unnamed, NOT_YET_NAMED);
});

test("the gallery lists every specimen card, once, and only cards that exist", () => {
  const listed = galleryCards();
  assert.equal(new Set(listed).size, listed.length, "no card twice");
  assert.deepEqual([...listed].sort(), cards());
});

test("every class in ui.css is shown in the gallery, in one of its cards", () => {
  const used = new Set(cards().flatMap(cardClasses));
  const hidden = classes(read(UI_CSS)).filter((c) => !used.has(c));
  ratchet("classes no card shows", hidden, NOT_YET_SHOWN);
});

/** CSS's named colours (transparent and currentColor aside, which bring no colour of their own). */
const NAMED_COLOURS = new Set(
  `aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood
  cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray
  darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen
  darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue
  firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew
  hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan
  lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray
  lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue
  mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred
  midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid
  palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple
  rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue
  slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white
  whitesmoke yellow yellowgreen`.split(/\s+/),
);

/** A value with each `var(--name, fallback)` reduced to its fallback, so only what the value brings itself is left. */
const ownPart = (value: string) => value.replace(/var\(\s*--[\w-]+\s*,?/g, "(");

/** A declaration's own colour, radius or font: what a layout file must take from ui.css's tokens instead. */
function ownValue(declaration: string): "colour" | "radius" | "font" | undefined {
  const i = declaration.indexOf(":");
  if (i < 0) return undefined;
  const property = declaration.slice(0, i).trim().toLowerCase();
  const value = declaration.slice(i + 1).trim();
  if (property.startsWith("--")) return undefined;
  const own = ownPart(value);
  const words = own.toLowerCase().match(/(?<![\w-])[a-z]+(?![\w-])/g) ?? [];
  if (/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb|color)\(/i.test(own) || words.some((w) => NAMED_COLOURS.has(w))) return "colour";
  if (property.includes("radius") && /\d/.test(own.replace(/(?<![\w.])0(?![\w.%])/g, ""))) return "radius";
  if (property === "font-family") {
    const families = value.split(",").map((f) => f.trim());
    return families.every((f) => /^var\(--[\w-]+\)$/.test(f) || /^(?:inherit|initial|unset)$/.test(f)) ? undefined : "font";
  }
  if (property === "font-size") return /^(?:var\(--[\w-]+\)|inherit|initial|unset)$/.test(value) ? undefined : "font";
  if (property === "font") {
    if (/^(?:inherit|initial|unset)$/.test(value)) return undefined;
    // [style weight] size[/line-height] family: the size and the family are the system's tokens.
    const m = /(var\(--[\w-]+\)|[\d.]+(?:px|r?em|%|pt|vh|vw))(?:\s*\/\s*\S+)?\s+(.+)$/.exec(value);
    if (!m || !m[1].startsWith("var(")) return "font";
    return m[2].split(",").every((f) => /^var\(--[\w-]+\)$/.test(f.trim())) ? undefined : "font";
  }
  return undefined;
}

test("a declaration is caught when it brings its own colour, radius or font", () => {
  const own = [
    "color: #fff", "background: oklch(0.5 0.1 120)", "border: 1px solid black", "color: navy", "outline-color: teal",
    "background: rebeccapurple", "background: linear-gradient(silver, gold)", "color: var(--nope, #ff0000)",
    "background: var(--x, rgb(1 2 3))", "border-radius: 10px", "border-top-left-radius: 50%",
    "border-radius: var(--r, 6px)", "font-family: Inter", "font-family: var(--mono), Menlo", "font-size: 13px",
    "font-size: 0.9em", "font: 600 15px/1 ui-monospace, monospace", "font: 600 15px/1 var(--mono)",
    "font: 600 var(--fs-sm)/1 var(--mono), monospace",
  ];
  for (const d of own) assert.ok(ownValue(d), d);
  const tokens = [
    "color: var(--text)", "background: color-mix(in oklch, var(--accent) 20%, transparent)", "color: currentColor",
    "border-radius: var(--radius)", "border-radius: 0", "font: 600 var(--fs-sm)/1 var(--mono)",
    "font: 500 var(--fs-2xs)/1.4 var(--mono)", "font-family: inherit", "font-family: var(--mono)",
    "font-size: var(--fs-lg)", "--col: 124px", "padding: 10px", "display: inline-block", "grid-template-columns: 1fr auto",
  ];
  for (const d of tokens) assert.equal(ownValue(d), undefined, d);
});

test("the layout files use the system's tokens only: no colours, radii or fonts of their own", () => {
  for (const file of LAYOUT_FILES) {
    const own = rules(read(file)).flatMap(({ selector, declarations }) =>
      declarations.filter((d) => ownValue(d)).map((d) => `${selector} { ${d} }`),
    );
    ratchet(`${file}: declarations with their own colour, radius or font`, own, LAYOUT_DRIFT[file] ?? []);
  }
});

// The gaps known today. These lists only shrink.

/** Classes in ui.css that DESIGN-SYSTEM.md does not name yet. */
const NOT_YET_NAMED: readonly string[] = [
  "add-n", "axis", "bad", "between", "btn", "caret", "code", "code-body", "code-browser", "code-empty", "code-files",
  "code-head", "code-line", "code-pane", "del", "del-n", "detail", "dim", "drawer-grip", "err", "error", "field-hint",
  "field-label", "grid", "grow", "hl", "hunk", "ico", "inbox-head", "jw", "jw-bar", "jw-body", "jw-button",
  "jw-buttons", "jw-caption", "jw-chart", "jw-empty", "jw-fill", "jw-has-buttons", "jw-item", "jw-item-detail",
  "jw-item-text", "jw-item-title", "jw-item-value", "jw-large", "jw-list", "jw-marked", "jw-medium", "jw-reveal",
  "jw-small", "jw-t-progress", "jw-t-stat", "jw-text", "jw-title", "jw-unit", "jw-value", "jw-value-sm", "kv",
  "label", "legend", "mark", "meta", "mini", "mono", "muted", "no", "no-mark", "num", "page", "primary", "resizing",
  "row", "selected", "settings-main", "source", "spacer", "spec-card", "stack", "stat", "stats", "sub", "t",
  "table-wrap", "tile", "tile-widget", "title", "tk-attr", "tk-com", "tk-fn", "tk-kw", "tk-lit", "tk-num", "tk-prop",
  "tk-str", "tk-tag", "tk-type", "tried", "value", "waiting", "with-icon", "x",
];

/** Classes in ui.css that no specimen card shows yet. */
const NOT_YET_SHOWN: readonly string[] = [
  "add-n", "bad", "bare", "blocking-banner", "blocks", "brand", "btn", "building", "cap-ref", "caret", "chip", "code",
  "code-body", "code-browser", "code-empty", "code-files", "code-head", "code-line", "code-pane", "command-block",
  "composer-card", "del", "del-n", "detail", "dim", "drawer", "drawer-body", "drawer-grip", "drawer-head",
  "drawer-main", "edit-x", "editing", "error", "faded", "fail", "field-hint", "field-label", "flat", "glass",
  "glass-bar", "glyph-editor", "hl", "home-grid", "hue-range", "hunk", "ico", "icon-img", "icon-only", "inbox-btn",
  "inbox-count", "inbox-head", "inbox-panel", "inbox-row", "jw", "jw-bar", "jw-body", "jw-button", "jw-buttons",
  "jw-caption", "jw-chart", "jw-empty", "jw-fill", "jw-has-buttons", "jw-item", "jw-item-detail", "jw-item-text",
  "jw-item-title", "jw-item-value", "jw-large", "jw-list", "jw-mark", "jw-marked", "jw-medium", "jw-reveal",
  "jw-small", "jw-stale-note", "jw-t-progress", "jw-t-stat", "jw-text", "jw-title", "jw-unit", "jw-value",
  "jw-value-sm", "list", "mark", "menu-item", "mini", "more", "no", "no-mark", "on", "page", "plain", "quote",
  "range-mark", "resizing", "role-chips", "selected", "setting", "settings-layout", "settings-main", "sheet-steps",
  "side-foot", "side-list", "size-tag", "source", "spacer", "spec-card", "stack", "stepper", "sub", "switch", "tile",
  "tile-widget", "title", "tk-attr", "tk-com", "tk-fn", "tk-kw", "tk-lit", "tk-num", "tk-prop", "tk-str", "tk-tag",
  "tk-type", "toast-region", "tried", "unlit", "waiting", "wallpaper", "with-drawer", "with-icon", "x",
];

/** Declarations in a layout file that bring their own colour, radius or font. */
const LAYOUT_DRIFT: Readonly<Record<string, readonly string[]>> = {
  "packages/host-workerd/web/app.css": [
    ".app-title { font-size: 16px }",
    ".brand-name { font-size: 17px }",
    ".look { border-radius: 14px }",
    ".look-shots img { border-radius: 10px }",
    ".look-play { border-radius: 10px }",
    ".first-run .first-display { font-size: 44px }",
    ".tile-skeleton { border-radius: 22px }",
    ".spec-name { font-size: 22px }",
    ".version-tile { border-radius: 16px }",
    ".version-tile { font: 650 18px var(--mono) }",
    ".code-edit { font: 12.5px/1.75 var(--mono) }",
    ".sample-example { font-size: 11.5px }",
    ".list.activity > li::after { font-size: 18px }",
    ".user-code { font: 600 15px/1 ui-monospace, monospace }",
    ".pointer { font-family: ui-monospace, monospace }",
    ".start-file { border-radius: 9px }",
    ".start-file { font: 600 10px var(--mono) }",
    ".hub-shot-btn { border-radius: 16px }",
    ".inset-block { border-radius: 14px }",
    ".drawer-title { font-size: 24px }",
    ".build-panel .build-title { font-size: 20px }",
    ".about-name { font-size: 20px }",
    ".big-figure { font-size: 24px }",
    ".code-input { font-size: 22px }",
    ".check-mark { border-radius: 12px }",
    ".check-mark { font-size: 20px }",
    ".signin-brand .brand-name { font-size: 22px }",
    ".signin .signin-title { font-size: 28px }",
    ".ascii-field pre.signin-ascii { font-size: 11px }",
    ".signin-art { mask-image: linear-gradient(transparent, #000 10%, #000 80%, transparent) }",
    ".signin-art pre { font: 13px/13px var(--mono) }",
    ".signin-art pre { font-size: 11px }",
    ".home-grid .tile-label { font-size: 11px }",
    ".inbox-building { border-radius: 1px }",
    ".bubble.typing > i { border-radius: 1px }",
    ".palette-btn kbd { border-radius: 6px }",
    ".palette-item { border-radius: 10px }",
    ".palette-dot { border-radius: 7px }",
    ".palette-btn::before { font-size: 16px }",
    ".stop-square { border-radius: 2px }",
    ".composer.boxed { border-radius: 22px }",
    ".model-menu .mm-row { border-radius: 8px }",
    "a.inbox-row, .inbox-row.link { border-radius: 10px }",
    ".build-meta { border-radius: 12px }",
    ".meta-label { font: 500 10px/1 var(--mono) }",
    ".meta-sub { font-size: var(--fs-xs, 11px) }",
    ".meta-value .meter i { border-radius: 1px }",
    ".attachment img { border-radius: 6px }",
    ".attachment .file-chip { border-radius: 999px }",
    ".attachment > button.x { border-radius: 50% }",
    ".attachment > button.x { font: 700 13px/1 var(--font) }",
    ".attachment.tile { border-radius: 12px }",
    ".attachment.tile .attachment-ext { font: 600 13px/1 var(--mono) }",
    ".attachment.tile .attachment-name { border-radius: 4px }",
    ".attachment.tile .attachment-name { font: 9px/1.3 var(--mono) }",
    ".attachment.tile > button.x { border-radius: 6px }",
    ".attachment.tile > button.x { font-size: 11px }",
    ".spec-step > .spec-text { border-radius: 10px }",
  ],
};
