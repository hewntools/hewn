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
/** The web client's parts another screen can use, on top of ui.css (not in the builders' copy of ui.css: it would pass 48 KB). */
const PARTS_CSS = "packages/ui/src/parts.css";
/** The design system's stylesheets: every class in them is named in the doc and shown on a card. */
const SYSTEM_FILES = [UI_CSS, PARTS_CSS];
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

test("every class in ui.css and parts.css is named in DESIGN-SYSTEM.md", () => {
  const named = docNames(read(DOC));
  const unnamed = [...new Set(SYSTEM_FILES.flatMap((f) => classes(read(f))))].sort().filter((c) => !named.has(c));
  ratchet("classes not named in the doc", unnamed, NOT_YET_NAMED);
});

test("the gallery lists every specimen card, once, and only cards that exist", () => {
  const listed = galleryCards();
  assert.equal(new Set(listed).size, listed.length, "no card twice");
  assert.deepEqual([...listed].sort(), cards());
});

test("every class in ui.css and parts.css is shown in the gallery, in one of its cards", () => {
  const used = new Set(cards().flatMap(cardClasses));
  const hidden = [...new Set(SYSTEM_FILES.flatMap((f) => classes(read(f))))].sort().filter((c) => !used.has(c));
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

test("Home's cell and gap are the same numbers in app.css and in the web client's widgets.js", () => {
  // A size's box is worked out from them in both: Home's grid from the stylesheet, the add sheet's boxes (which stand
  // in no grid) from the script. One changed without the other, the sheet's boxes stop matching Home's.
  const css = read("packages/host-workerd/web/app.css").match(/\.home-grid \{[^}]*--cell-w: (\d+)px; --cell-h: (\d+)px; --gap-x: (\d+)px; --gap-y: (\d+)px;/);
  const js = read("packages/host-workerd/web/app/widgets.js").match(/const CELL = \{ w: (\d+), h: (\d+), gapX: (\d+), gapY: (\d+) \};/);
  assert.ok(css && js, "the two places are written as they were");
  assert.deepEqual(js.slice(1), css.slice(1));
});

test("parts.css uses the system's tokens only, as the layout files do", () => {
  const own = rules(read(PARTS_CSS)).flatMap(({ selector, declarations }) => declarations.filter((d) => ownValue(d)).map((d) => `${selector} { ${d} }`));
  ratchet(`${PARTS_CSS}: declarations with their own colour, radius or font`, own, PARTS_DRIFT);
});

// The gaps known today. These lists only shrink.

/** Classes in ui.css that DESIGN-SYSTEM.md does not name yet. */
const NOT_YET_NAMED: readonly string[] = [];

/** Classes in ui.css that no specimen card shows yet. */
const NOT_YET_SHOWN: readonly string[] = [];

/** Declarations in a layout file that bring their own colour, radius or font. */
const LAYOUT_DRIFT: Readonly<Record<string, readonly string[]>> = {
  "packages/host-workerd/web/app.css": [
    ".app-title { font-size: 16px }",
    ".brand-name { font-size: 17px }",
    ".look-shots img { border-radius: 10px }",
    ".look-play { border-radius: 10px }",
    ".spec-name { font-size: 22px }",
    ".version-tile { border-radius: 16px }",
    ".version-tile { font: 650 18px var(--mono) }",
    ".sample-example { font-size: 11.5px }",
    ".list.activity > li::after { font-size: 18px }",
    ".start-file { border-radius: 9px }",
    ".start-file { font: 600 10px var(--mono) }",
    ".hub-shot-btn { border-radius: 16px }",
    ".build-panel .build-title { font-size: 20px }",
    ".about-name { font-size: 20px }",
    ".code-input { font-size: 22px }",
    ".signin-brand .brand-name { font-size: 22px }",
    ".signin .signin-title { font-size: 28px }",
    ".ascii-field pre.signin-ascii { font-size: 11px }",
    ".signin-art { mask-image: linear-gradient(transparent, #000 10%, #000 80%, transparent) }",
    ".signin-art pre { font: 13px/13px var(--mono) }",
    ".signin-art pre { font-size: 11px }",
    ".bubble.typing > i { border-radius: 1px }",
    ".spec-step > .spec-text { border-radius: 10px }",
  ],
};

/** Declarations in parts.css that bring their own colour, radius or font (no token matches the value). */
const PARTS_DRIFT: readonly string[] = [
  ".look { border-radius: 14px }",
  ".code-edit { font: 12.5px/1.75 var(--mono) }",
  ".user-code { font: 600 var(--fs)/1 ui-monospace, monospace }",
  ".pointer { font-family: ui-monospace, monospace }",
  ".inset-block { border-radius: 14px }",
  ".check-mark { font-size: 20px }",
  ".inbox-building { border-radius: 1px }",
  ".palette-btn kbd { border-radius: 6px }",
  ".palette-item { border-radius: 10px }",
  ".palette-dot { border-radius: 7px }",
  ".palette-btn::before { font-size: 16px }",
  ".composer.boxed { border-radius: 22px }",
  ".attachment img { border-radius: 6px }",
  ".attachment > button.x { border-radius: 50% }",
  ".attachment > button.x { font: 700 13px/1 var(--font) }",
  ".attachment.tile .attachment-ext { font: 600 13px/1 var(--mono) }",
  ".attachment.tile .attachment-name { border-radius: 4px }",
  ".attachment.tile .attachment-name { font: 9px/1.3 var(--mono) }",
  ".attachment.tile > button.x { border-radius: 6px }",
  ".meta-label { font: 500 10px/1 var(--mono) }",
  ".meta-value .meter i { border-radius: 1px }",
];

// ---------- Hewn's edit glyph and the way into Edit Home (#364) ----------

/** The web client's table of Hewn's own glyphs: the palette draws from it. */
const GLYPH_TABLE = "packages/host-workerd/web/app/glyphs.js";
const EDIT_HOME_CARD = "design/hewn/cards/components/home/edit-home.card.html";

/** A glyph's rows from the cells of an `<svg>`'s `<rect>`s, whatever size the pixels are drawn at. */
function rowsOf(svg: string): string[] {
  const lit = new Set([...svg.matchAll(/<rect\b[^>]*\bx="(\d)"[^>]*\by="(\d)"/g)].map(([, x, y]) => `${x},${y}`));
  return [0, 1, 2, 3, 4].map((y) => [0, 1, 2, 3, 4].map((x) => (lit.has(`${x},${y}`) ? "#" : ".")).join(""));
}

/** The one value a stylesheet declares for a property under a selector, written as the sheet writes the selector. */
function declared(css: string, selector: string, property: string): string {
  const found = rules(css).filter((r) => r.selector === selector).flatMap((r) => r.declarations).filter((d) => d.startsWith(`${property}:`));
  assert.equal(found.length, 1, `${selector} sets ${property} once`);
  return found[0].slice(property.length + 1).trim();
}

test("Hewn's edit glyph is one shape: in the web client's table, in its file, and on the cards that draw it", () => {
  const rows = /^\s*edit: \[([^\]]+)\]/m.exec(read(GLYPH_TABLE))?.[1].match(/[.#]{5}/g);
  assert.equal(rows?.length, 5, `${GLYPH_TABLE} has an edit glyph of five rows`);
  assert.deepEqual(rowsOf(read("design/hewn/glyphs/hewn/edit.svg")), rows, "design/hewn/glyphs/hewn/edit.svg");
  // Every card that draws the way in, not one named here: a card that comes later is held to the shape too.
  const wayIn = cards().flatMap((card) =>
    [...read(join(HOME, card)).matchAll(/<button\b[^>]*\bclass="(?:[^"]*\s)?home-edit(?:\s[^"]*)?"[^>]*>(<svg\b.*?<\/svg>)/g)].map(([, svg]) => ({ card, svg })),
  );
  assert.ok(wayIn.some(({ card }) => join(HOME, card) === EDIT_HOME_CARD), "the Edit Home card shows the way in");
  for (const { card, svg } of wayIn) {
    assert.deepEqual(rowsOf(svg), rows, `the way in on ${card}`);
    // Its pixels stand apart: 3 px each with 1 px between when the glyph is 19 px.
    assert.match(svg, /^<svg viewBox="0 0 4\.75 4\.75"/, `the way in's glyph on ${card} is 4.75 units wide and high`);
    assert.ok([...svg.matchAll(/<rect\b[^>]*>/g)].every(([rect]) => /width="0\.75" height="0\.75"/.test(rect)), `each of its pixels on ${card} is 0.75 of a cell`);
  }
  // 4.75 units at 19 px is 4 px a unit: a pixel of 0.75 is 3 px, and 1 px is left between two.
  for (const side of ["width", "height"]) assert.equal(declared(read(PARTS_CSS), ".home-edit svg", side), "19px", `.home-edit svg is 19px in ${side}`);
  const icons = [...read("design/hewn/cards/guidelines/icons-hewn.card.html").matchAll(/(<svg\b(?:(?!<svg\b).)*?<\/svg>)<\/span><span class="lbl"[^>]*>edit</g)];
  assert.ok(icons.length > 0, "the icons card shows the edit glyph");
  for (const [, svg] of icons) assert.deepEqual(rowsOf(svg), rows, "the edit glyph on the icons card");
});

/** An `oklch(L C h)` colour (no alpha) as gamma-encoded sRGB, 0 to 1 per channel. */
function srgb(oklch: string): number[] {
  const [L, C, h] = /^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/.exec(oklch)!.slice(1).map(Number);
  const a = C * Math.cos((h * Math.PI) / 180);
  const b = C * Math.sin((h * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const linear = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  return linear.map((c) => Math.min(1, Math.max(0, c))).map((c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055));
}

/** WCAG's contrast ratio of two sRGB colours. */
function contrast(x: number[], y: number[]): number {
  const luminance = (rgb: number[]) => {
    const [r, g, b] = rgb.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [hi, lo] = [luminance(x), luminance(y)].sort((p, q) => q - p);
  return (hi + 0.05) / (lo + 0.05);
}

test("the contrast sum gives what a browser measures: --text-3 at opacity .7 is 2.57:1 on light and 3.15:1 on dark", () => {
  const at = (fg: string, bg: string, opacity: number) => contrast(srgb(fg).map((c, i) => opacity * c + (1 - opacity) * srgb(bg)[i]), srgb(bg));
  assert.equal(at("oklch(0.56 0.012 260)", "oklch(0.975 0.004 260)", 0.7).toFixed(2), "2.57");
  assert.equal(at("oklch(0.62 0.012 260)", "oklch(0.17 0.012 260)", 0.7).toFixed(2), "3.15");
  assert.equal(contrast([1, 1, 1], [0, 0, 0]).toFixed(2), "21.00");
});

test("the way into Edit Home rests under 3:1 by ruling, and the page gives the ratios its rule and the tokens make", () => {
  const part = read(PARTS_CSS);
  assert.equal(declared(part, ".home-edit", "color"), "var(--text-3)");
  const opacity = declared(part, ".home-edit", "opacity");
  // Under the pointer and on keyboard focus it is at full strength: that is half of why the exception holds.
  assert.equal(declared(part, ".home-edit:hover, .home-edit:focus-visible", "opacity"), "1");
  assert.equal(declared(part, ".home-edit:hover, .home-edit:focus-visible", "color"), "var(--text)");
  const ui = read(UI_CSS);
  // `rules()` empties strings, so the two themes' selectors read with `""`.
  const [light, dark] = [':root, [data-theme=""]', '[data-theme=""]'].map((selector) => {
    const ground = srgb(declared(ui, selector, "--bg"));
    const icon = srgb(declared(ui, selector, "--text-3")).map((c, i) => Number(opacity) * c + (1 - Number(opacity)) * ground[i]);
    return contrast(icon, ground).toFixed(2);
  });
  // The exception is written down with its figures. A new opacity or new tokens change them, and then the page, and
  // whether the exception still stands, is the maintainer's to say.
  const line = read(DOC).split("\n").find((l) => l.includes("*Its strength at rest*"));
  assert.ok(line, "the page has the way in's rest strength");
  assert.ok(line.includes(`\`opacity: ${opacity}\``), `the page names the rule's opacity, ${opacity}`);
  assert.ok(line.includes(`${light}:1 on the light ground and ${dark}:1 on the dark`), `the page gives ${light}:1 light and ${dark}:1 dark`);
  assert.ok(Number(light) < 3 && line.includes("an exception to the 3:1"), "under 3:1, the page calls it the exception it is");
});

test("the small scroll bar and the resize outline are parts: parts.css draws them, a layout file only places them", () => {
  const parts = read(PARTS_CSS);
  assert.equal(declared(parts, ".scroll-bar", "height"), "14px", "tall enough for a finger");
  assert.equal(declared(parts, ".scroll-bar::before", "background"), "var(--surface-3)", "the track");
  assert.equal(declared(parts, ".scroll-bar > i", "background"), "var(--text-3)", "the thumb");
  assert.equal(declared(parts, ".scroll-bar > i", "height"), "4px");
  // One bar: the row a .scroll-bar follows puts the browser's own away, by the part's own rule.
  assert.equal(declared(parts, ":has(+ .scroll-bar)", "scrollbar-width"), "none");
  assert.equal(declared(parts, ":has(+ .scroll-bar)::-webkit-scrollbar", "display"), "none");
  assert.equal(declared(parts, ".resize-outline", "border"), "2px dashed var(--accent-ink)");
  assert.equal(declared(parts, ".resize-outline", "pointer-events"), "none", "the drag goes on under it");
  for (const file of LAYOUT_FILES) {
    const layout = rules(read(file));
    const drawn = layout
      .filter((r) => /\.scroll-bar|\.resize-outline/.test(r.selector))
      .flatMap((r) => r.declarations.filter((d) => !/^(margin|position|inset|top|right|bottom|left|z-index)\b/.test(d)).map((d) => `${r.selector} { ${d} }`));
    assert.deepEqual(drawn, [], `${file} places the two parts and draws nothing of them`);
    const bars = layout.filter((r) => r.declarations.some((d) => d.startsWith("scrollbar-width:")) || r.selector.includes("::-webkit-scrollbar")).map((r) => r.selector).filter((s) => s.includes(".size-strip"));
    assert.deepEqual(bars, [], `${file} leaves a part's own scroll bar to the part`);
  }
  const doc = read(DOC);
  const line = (start: string) => doc.split("\n").find((l) => l.startsWith(start)) ?? "";
  assert.ok(line("- **Adding:**").includes("`.scroll-bar`"), "the page's Adding line names the bar");
  assert.ok(line("- **Resizing:**").includes("`.resize-outline`"), "the page's Resizing line names the outline");
  const pattern = line("- **Edit Home** (F4)");
  for (const name of [".home-edit", ".tip", ".size-tag", ".size-pop", ".size-shapes", ".resize-grip", ".resize-outline", "menuitemradio"]) assert.ok(pattern.includes(name), `the Edit Home pattern names ${name}`);
  assert.ok(!/cycles a widget's sizes|have no size items/.test(pattern), "the pattern no longer describes the tag that cycled sizes");
});
