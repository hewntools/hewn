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

/** A text box's size with the touch screens' floor around it, `max(var(--fs-field-min), size)`, read as the size alone. */
const FIELD_FLOOR = /max\(\s*var\(--fs-field-min\)\s*,\s*((?:[^()]|\([^()]*\))+?)\s*\)/g;
const withoutFloor = (value: string) => value.replace(FIELD_FLOOR, "$1");

/** A declaration's own colour, radius or font: what a layout file must take from ui.css's tokens instead. */
function ownValue(declaration: string): "colour" | "radius" | "font" | undefined {
  const i = declaration.indexOf(":");
  if (i < 0) return undefined;
  const property = declaration.slice(0, i).trim().toLowerCase();
  const value = withoutFloor(declaration.slice(i + 1).trim());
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
    "font: 600 var(--fs-sm)/1 var(--mono), monospace", "font-size: max(var(--fs-field-min), 13px)",
    "font: max(var(--fs-field-min), 12.5px)/1.75 var(--mono)",
  ];
  for (const d of own) assert.ok(ownValue(d), d);
  const tokens = [
    "color: var(--text)", "background: color-mix(in oklch, var(--accent) 20%, transparent)", "color: currentColor",
    "border-radius: var(--radius)", "border-radius: 0", "font: 600 var(--fs-sm)/1 var(--mono)",
    "font: 500 var(--fs-2xs)/1.4 var(--mono)", "font-family: inherit", "font-family: var(--mono)",
    "font-size: var(--fs-lg)", "font-size: max(var(--fs-field-min), var(--fs-sm))",
    "font: max(var(--fs-field-min), var(--fs-sm))/1.75 var(--mono)", "--col: 124px", "padding: 10px", "display: inline-block", "grid-template-columns: 1fr auto",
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

test("a build's pictures: framed ones sit at their own size, the held build's renders keep the full width and border", () => {
  // #684 framed the ready and failed pages' pictures; the held build's four renders (.review-shots) use the same
  // class without a frame, and shrank to narrow pictures with no border when the class itself was changed.
  const all = rules(read("packages/host-workerd/web/app.css"));
  const of = (selector: string) => all.find((r) => r.selector === selector)?.declarations.map((d) => d.replace(/\s+/g, " ")) ?? [];
  const shot = of(".build-shot");
  for (const d of ["width: 100%", "border: 1px solid var(--border)", "border-radius: var(--radius)"]) assert.ok(shot.includes(d), `.build-shot keeps ${d}`);
  assert.ok(of(".build-frame").includes("border: 1px solid var(--border)"), "the frame draws the border");
  const framed = of(".build-frame > .build-shot");
  for (const d of ["width: auto", "max-width: 100%", "border: 0"]) assert.ok(framed.includes(d), `a framed picture has ${d}`);
  const review = read("packages/host-workerd/web/app/build.js").match(/h\("div", \{ class: "review-shots" \}[^\n]*/)?.[0] ?? "";
  assert.ok(review.includes('"build-shot"') && !review.includes("build-frame"), "the held build's renders are build-shot pictures, not framed");
});

test("every rule that sets user-select sets -webkit-user-select to the same: Safari reads only the prefixed one", () => {
  // Safari, on an iPhone too, takes `user-select` as valid and does nothing with it: a tile with it alone let a long
  // press select its name (smoke round 2 of 0.4.17).
  const value = (declarations: string[], name: string) => declarations.find((d) => d.startsWith(`${name}:`))?.slice(name.length + 1).trim();
  const unprefixed = [...SYSTEM_FILES, ...LAYOUT_FILES].flatMap((file) =>
    rules(read(file))
      .filter(({ declarations }) => value(declarations, "user-select") !== undefined && value(declarations, "user-select") !== value(declarations, "-webkit-user-select"))
      .map(({ selector }) => `${file}: ${selector}`),
  );
  assert.deepEqual(unprefixed, []);
});

// ---------- A text box's text on a touch screen (smoke round 3 of 0.4.17) ----------

/** The web client's scripts: what they make, and the classes they give it. */
const CLIENT_SCRIPTS = ["packages/host-workerd/web", "packages/host-workerd/web/app"].flatMap((dir) =>
  readdirSync(join(ROOT, dir))
    .filter((f) => f.endsWith(".js"))
    .map((f) => read(join(dir, f))),
);

/**
 * The classes the web client gives text boxes (an `input` other than a checkbox, radio, range, file or colour; a
 * `textarea`; a `select`) and nothing else, from its `h("input", { class: … })` calls: a rule that names one of
 * them alone styles a text box.
 */
function fieldClasses(scripts: string[]): Set<string> {
  const field = new Set<string>();
  const other = new Set<string>();
  const words = (s: string) => [...s.matchAll(/["'`]([^"'`]*)["'`]/g)].flatMap((m) => m[1].split(/\s+/)).filter((w) => /^[a-z][\w-]*$/.test(w));
  for (const js of scripts) {
    for (const [, tag, attrs] of js.matchAll(/\bh\(\s*"([a-z][\w-]*)"\s*,\s*\{((?:[^{}]|\$\{[^{}]*\})*)\}/g)) {
      const given = /\bclass:\s*((?:[^,"'`]|"[^"]*"|'[^']*'|`[^`]*`)*)/.exec(attrs);
      if (!given) continue;
      const isField = /^(?:input|textarea|select)$/.test(tag) && !/\btype:\s*"(?:checkbox|radio|range|file|color|hidden)"/.test(attrs);
      for (const w of words(given[1])) (isField ? field : other).add(w);
    }
    for (const m of js.matchAll(/className\s*=\s*["'`]([^"'`]*)["'`]|class="([^"]*)"|classList\.(?:add|toggle)\(\s*["'`]([^"'`]*)["'`]/g)) {
      for (const w of (m[1] ?? m[2] ?? m[3]).split(/\s+/)) other.add(w);
    }
  }
  return new Set([...field].filter((c) => !other.has(c)));
}

/** The type scale's sizes in px on a touch screen, `--fs-field-min` at its touch value. */
function touchSizes(): Record<string, number> {
  const ui = read(UI_CSS);
  const sizes: Record<string, number> = {};
  for (const { selector, declarations } of rules(ui)) {
    if (selector !== ":root") continue;
    for (const d of declarations) {
      const m = /^(--fs[\w-]*):\s*([\d.]+)px$/.exec(d);
      if (m) sizes[m[1]] = Number(m[2]);
    }
  }
  const touch = /@media \(pointer: coarse\) \{ :root \{ --fs-field-min: ([\d.]+)px; \} \}/.exec(ui);
  assert.ok(touch, "ui.css sets --fs-field-min for touch screens");
  sizes["--fs-field-min"] = Number(touch[1]);
  return sizes;
}

/** A font size in px on a touch screen; undefined when it isn't one this check can read (it fails then). */
function touchPx(size: string, sizes: Record<string, number>): number | undefined {
  const floor = /^max\(\s*var\(--fs-field-min\)\s*,\s*(.+)\)$/.exec(size);
  if (floor) return Math.max(sizes["--fs-field-min"], touchPx(floor[1], sizes) ?? 0);
  const token = /^var\((--[\w-]+)\)$/.exec(size);
  if (token) return sizes[token[1]];
  const px = /^([\d.]+)px$/.exec(size);
  return px ? Number(px[1]) : undefined;
}

/**
 * The rules of a stylesheet that make a text box's text smaller than 16 px on a touch screen, as `selector { declaration }`.
 * A rule styles a text box when one of its selectors ends on `input` (not a checkbox, radio, range, file or colour),
 * `textarea` or `select`, or on one of `classes` with no element named.
 */
function smallFields(css: string, classes: Set<string>, sizes: Record<string, number>): string[] {
  const styles = (part: string) => {
    if (part.includes("::")) return false;
    const subject = part.trim().split(/\s*[>+~]\s*|\s+/).at(-1)!;
    const tag = /^[a-z][\w-]*/.exec(subject)?.[0];
    if (tag) return /^(?:input|textarea|select)$/.test(tag) && !/\[type=["']?(?:checkbox|radio|range|file|color|hidden)\b/.test(subject);
    return [...subject.replace(/\[[^\]]*\]/g, "").matchAll(/\.([\w-]+)/g)].some((m) => classes.has(m[1]));
  };
  const small: string[] = [];
  for (const { selector, declarations } of rules(css)) {
    if (selector.startsWith("@") || !selector.split(",").some(styles)) continue;
    for (const d of declarations) {
      const [property, value] = [d.slice(0, d.indexOf(":")).trim(), d.slice(d.indexOf(":") + 1).trim()];
      let size: string | undefined;
      if (property === "font-size") size = value;
      else if (property === "font" && !/^(?:inherit|initial|unset)$/.test(value)) {
        size = /(max\((?:[^()]|\([^()]*\))*\)|var\(--[\w-]+\)|[\d.]+px)(?=\s*\/|\s+\S)/.exec(value)?.[1];
      }
      if (size === undefined || /^(?:inherit|initial|unset)$/.test(size)) continue;
      const px = touchPx(size, sizes);
      if (px === undefined || px < 16) small.push(`${selector} { ${d} }`);
    }
  }
  return small;
}

test("a text box's styles are read for its size on a touch screen", () => {
  const sizes = { "--fs-sm": 13, "--fs": 15, "--fs-lg": 18, "--fs-field-min": 16 };
  const css = `input[type=text], select { font-size: var(--fs) }
    input.sm { font-size: max(var(--fs-field-min), var(--fs-sm)) }
    .tile input.rename { font: 600 var(--fs-sm)/1 var(--font) }
    .tile > textarea.big { font: max(var(--fs-field-min), 12.5px)/1.75 var(--mono) }
    .palette-input { font-size: var(--fs-lg) } .note-box { font-size: 0.9em }
    input[type=checkbox], .label input::placeholder, button.sm { font-size: 11px }
    .not-a-box { font-size: 11px }`;
  assert.deepEqual(smallFields(css, new Set(["palette-input", "note-box"]), sizes), [
    "input[type=text], select { font-size: var(--fs) }",
    ".tile input.rename { font: 600 var(--fs-sm)/1 var(--font) }",
    ".note-box { font-size: 0.9em }",
  ]);
  const classes = fieldClasses([`h("input", { type: "text", class: "rename", "aria-label": \`Rename \${name}\` }); h("input", { type: "checkbox", class: "switch" }); h("textarea", { class: "mono big" }); h("span", { class: "mono" });`]);
  assert.deepEqual([...classes].sort(), ["big", "rename"]);
});

test("a text box's text is 16 px at least on a touch screen: an iPhone zooms into a smaller one when it takes the focus", () => {
  // Smoke round 3 of 0.4.17: the folder's name box (13 px) zoomed Home in on an iPhone when it took the focus.
  // `maximum-scale` would stop it too, and pinch zoom with it.
  const classes = fieldClasses(CLIENT_SCRIPTS);
  for (const c of ["rename", "code-edit", "composer-input", "palette-input"]) assert.ok(classes.has(c), `the web client's text boxes include .${c}`);
  const sizes = touchSizes();
  assert.equal(sizes["--fs-field-min"], 16);
  const small = [...SYSTEM_FILES, ...LAYOUT_FILES].flatMap((file) => smallFields(read(file), classes, sizes).map((r) => `${file}: ${r}`));
  assert.deepEqual(small, [], "wrap a text box's size in max(var(--fs-field-min), …)");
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
  ".code-edit { font: max(var(--fs-field-min), 12.5px)/1.75 var(--mono) }",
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

/** Each `h("button", …)` call in a source, and each span drawn as a button (`h("span", { class: "btn …" }, …)`, ⌘K's tails), whole: from its name to its closing parenthesis (strings skipped). */
function buttonCalls(src: string): string[] {
  const calls: string[] = [];
  for (const m of src.matchAll(/\bh\("(?:button",|span", \{ class: "btn[ "])/g)) {
    let depth = 0;
    let quote = "";
    for (let i = m.index + 1; i < src.length; i++) {
      const c = src[i];
      if (quote) {
        if (c === "\\") i++;
        else if (c === quote) quote = "";
      } else if (c === '"' || c === "'" || c === "`") quote = c;
      else if (c === "(") depth++;
      else if (c === ")" && --depth === 0) {
        calls.push(src.slice(m.index, i + 1));
        break;
      }
    }
  }
  return calls;
}

test("Hewn's code glyph is one shape, in the web client's table and in its file, and every Source code link carries it (#675)", () => {
  const rows = /^\s*code: \[([^\]]+)\]/m.exec(read(GLYPH_TABLE))?.[1].match(/[.#]{5}/g);
  assert.equal(rows?.length, 5, `${GLYPH_TABLE} has a code glyph of five rows`);
  assert.deepEqual(rowsOf(read("design/hewn/glyphs/hewn/code.svg")), rows, "design/hewn/glyphs/hewn/code.svg");
  const APP = "packages/host-workerd/web/app";
  for (const f of readdirSync(join(ROOT, APP)).filter((n) => n.endsWith(".js"))) {
    for (const line of read(join(APP, f)).split("\n").filter((l) => l.includes('"Source code ›"'))) {
      assert.match(line, /btnGlyph\("code"\), h\("span", \{\}, "Source code ›"\)/, `${f}: Source code › has the code glyph before its words`);
    }
  }
});

test("Hewn's install glyph is one shape, in the web client's table, in its file and on the icons card, and every Install button carries it", () => {
  const rows = /^\s*install: \[([^\]]+)\]/m.exec(read(GLYPH_TABLE))?.[1].match(/[.#]{5}/g);
  assert.equal(rows?.length, 5, `${GLYPH_TABLE} has an install glyph of five rows`);
  assert.deepEqual(rowsOf(read("design/hewn/glyphs/hewn/install.svg")), rows, "design/hewn/glyphs/hewn/install.svg");
  const icons = [...read("design/hewn/cards/guidelines/icons-hewn.card.html").matchAll(/(<svg\b(?:(?!<svg\b).)*?<\/svg>)<\/span><span class="lbl"[^>]*>install</g)];
  assert.ok(icons.length > 0, "the icons card shows the install glyph");
  for (const [, svg] of icons) assert.deepEqual(rowsOf(svg), rows, "the install glyph on the icons card");
  // A button whose words are an Install ("Install", "Install a copy", "Install anyway", "Install from a file or link…")
  // has the glyph before them. Official Tools' own buttons go through installButton, which adds it.
  const APP = "packages/host-workerd/web/app";
  const bare: string[] = [];
  let withGlyph = 0;
  for (const f of readdirSync(join(ROOT, APP)).filter((n) => n.endsWith(".js"))) {
    for (const call of buttonCalls(read(join(APP, f)))) {
      if (!/,\s*(?:h\("span", \{\}, )?"Install\b/.test(call)) continue;
      if (call.includes('btnGlyph("install")')) withGlyph++;
      else bare.push(`${f}: ${call.slice(0, 120)}`);
    }
  }
  assert.deepEqual(bare, [], "Install buttons without the install glyph");
  assert.ok(withGlyph >= 4, `the sheet's Install, Install anyway, Settings' Install… and ⌘K's Install carry it (${withGlyph} found)`);
  const hub = read(join(APP, "hub.js"));
  assert.match(hub, /const installButton = \(attrs, words = "Install"\) => h\("button", attrs, btnGlyph\("install"\)/, "Official Tools' Install buttons come with the glyph");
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

// The colours are --text-3 as it was when the way in was ruled and measured in a browser (#383), not today's token.
test("the contrast sum gives what a browser measures: the faint text of #383 at opacity .7 is 2.57:1 on light and 3.15:1 on dark", () => {
  const at = (fg: string, bg: string, opacity: number) => contrast(srgb(fg).map((c, i) => opacity * c + (1 - opacity) * srgb(bg)[i]), srgb(bg));
  assert.equal(at("oklch(0.56 0.012 260)", "oklch(0.975 0.004 260)", 0.7).toFixed(2), "2.57");
  assert.equal(at("oklch(0.62 0.012 260)", "oklch(0.17 0.012 260)", 0.7).toFixed(2), "3.15");
  assert.equal(contrast([1, 1, 1], [0, 0, 0]).toFixed(2), "21.00");
});

test("the way into Edit Home rests under 3:1 over the wallpaper by ruling, and the page gives the ratios its rule and the tokens make", () => {
  const part = read(PARTS_CSS);
  assert.equal(declared(part, ".home-edit", "color"), "var(--text-3)");
  const opacity = declared(part, ".home-edit", "opacity");
  // Under the pointer and on keyboard focus it is at full strength: that is half of why the exception holds.
  assert.equal(declared(part, ".home-edit:hover, .home-edit:focus-visible", "opacity"), "1");
  assert.equal(declared(part, ".home-edit:hover, .home-edit:focus-visible", "color"), "var(--text)");
  const ui = read(UI_CSS);
  // `rules()` empties strings, so the two themes' selectors read with `""`.
  const ratios = [':root, [data-theme=""]', '[data-theme=""]'].map((selector) => {
    const ground = srgb(declared(ui, selector, "--bg"));
    const icon = srgb(declared(ui, selector, "--text-3")).map((c, i) => Number(opacity) * c + (1 - Number(opacity)) * ground[i]);
    return contrast(icon, ground);
  });
  const [light, dark] = ratios.map((r) => r.toFixed(2));
  // The exception is written down with its figures. A new opacity or new tokens change them, and then the page, and
  // whether the exception still stands, is the maintainer's to say.
  const line = read(DOC).split("\n").find((l) => l.includes("*Its strength at rest*"));
  assert.ok(line, "the page has the way in's rest strength");
  assert.ok(line.includes(`\`opacity: ${opacity}\``), `the page names the rule's opacity, ${opacity}`);
  assert.ok(line.includes(`${light}:1 on the light ground and ${dark}:1 on the dark`), `the page gives ${light}:1 light and ${dark}:1 dark`);
  // On the plain ground it meets 3:1 since the faint colour darkened (0.5.0); over the wallpaper's soft spot it does not,
  // and the page keeps the exception for that.
  assert.ok(ratios[0] >= 3 && line.includes("an exception to the 3:1") && line.includes("Over the soft spot"), "3:1 on the plain ground, and the page keeps the exception over the wallpaper's soft spot");
});

// ---------- The glass (#375) ----------

/** The glass's two blurs: what a rule that blurs what is behind it may use. */
const GLASS_BLURS = ["var(--blur)", "var(--blur-strong)"];
/** Rules that blur with a value of their own. The scrim behind a sheet is the one: it dims the page and is not glass. */
const OWN_BLUR: readonly string[] = ["dialog::backdrop, .dialog::backdrop { backdrop-filter: blur(6px) }"];
/** Glass that draws no sheen: an app icon, whose tile is its tool's colour, and the badge on it. */
const NO_SHEEN: readonly string[] = [".app-icon", ".app-icon .more"];
/** The rules that are glass: they blur what is behind them with one of the two blurs. */
const glassRules = () => SYSTEM_FILES.flatMap((f) => rules(read(f))).filter(({ declarations }) => GLASS_BLURS.some((b) => declarations.includes(`backdrop-filter: ${b}`)));

/** A colour token's value, `oklch(L C h)` or `oklch(L C h / a)`, as gamma-encoded sRGB and its alpha. */
function tint(oklch: string): { rgb: number[]; alpha: number } {
  const m = /^oklch\(([\d.]+ [\d.]+ [\d.]+)(?: \/ ([\d.]+))?\)$/.exec(oklch);
  assert.ok(m, `an oklch colour: ${oklch}`);
  return { rgb: srgb(`oklch(${m[1]})`), alpha: m[2] === undefined ? 1 : Number(m[2]) };
}
/** One colour over another, as a browser composites them: in gamma-encoded sRGB. */
const over = (top: { rgb: number[]; alpha: number }, under: number[]) => top.rgb.map((c, i) => top.alpha * c + (1 - top.alpha) * under[i]);

test("the glass takes its look from the tokens: a blur is one of the two, and what blurs draws the sheen over the glass's tint", () => {
  const sheets = [...SYSTEM_FILES, ...LAYOUT_FILES].flatMap((f) => rules(read(f)));
  const own = sheets.flatMap(({ selector, declarations }) =>
    declarations.filter((d) => d.startsWith("backdrop-filter:") && d !== "backdrop-filter: none" && !GLASS_BLURS.some((b) => d === `backdrop-filter: ${b}`)).map((d) => `${selector} { ${d} }`),
  );
  ratchet("rules that blur with a value of their own", own, OWN_BLUR);
  const glass = glassRules();
  assert.ok(glass.length >= 12, `${glass.length} glass rules read`);
  // Safari before 18 reads only the prefixed property: each rule carries both, with the same blur.
  for (const { selector, declarations } of glass) {
    const blur = declarations.find((d) => d.startsWith("backdrop-filter:"))!;
    assert.ok(declarations.includes(`-webkit-${blur}`), `${selector} has -webkit-${blur}`);
  }
  const plain = glass.filter(({ declarations }) => !declarations.some((d) => /^background: var\(--sheen\), var\(--surface(?:-overlay)?\)$/.test(d))).map((r) => r.selector);
  ratchet("glass that draws no sheen", plain, NO_SHEEN);
  // The sheen and how much of what is behind stays are a theme's: the page's dark tokens and a forced dark subtree's agree.
  const ui = read(UI_CSS);
  for (const token of ["--surface", "--surface-overlay", "--hl", "--sheen", "--glass-dim"]) {
    assert.equal(declared(ui, ':root:not([data-theme=""])', token), declared(ui, '[data-theme=""]', token), `${token} is the same in both dark blocks`);
    assert.ok(declared(ui, ':root, [data-theme=""]', token), `${token} is set in light`);
  }
  // The blurs read --glass-dim, so they are set wherever a theme is: on the page and on a subtree with data-theme.
  for (const blur of ["--blur", "--blur-strong"]) assert.match(declared(ui, ":root, [data-theme]", blur), /^blur\(\d+px\) saturate\([\d.]+\) brightness\(var\(--glass-dim\)\)$/, blur);
});

test("a layout file keeps the glass as ui.css draws it: no glass token set again, no sheet backdrop of its own, and an open folder's backdrop stays unblurred", () => {
  const layout = LAYOUT_FILES.flatMap((f) => rules(read(f)));
  const tokens = ["--blur", "--blur-strong", "--surface-overlay", "--sheen", "--glass-dim", "--scrim"];
  const again = layout.flatMap(({ selector, declarations }) => declarations.filter((d) => tokens.some((t) => d.startsWith(`${t}:`))).map((d) => `${selector} { ${d} }`));
  assert.deepEqual(again, [], "a layout file sets a glass token again: that redraws the glass (DESIGN-SYSTEM, Glass)");
  const backdrops = layout.filter(({ selector, declarations }) => selector.includes("::backdrop") && declarations.some((d) => /^(?:-webkit-)?backdrop-filter:/.test(d))).map((r) => r.selector);
  assert.deepEqual(backdrops, [], "a layout file blurs a sheet's backdrop: ui.css and parts.css draw it");
  const folder = rules(read(PARTS_CSS)).find(({ selector }) => selector.split(",").map((x) => x.trim()).includes("dialog.folder::backdrop"));
  assert.ok(folder?.declarations.includes("backdrop-filter: none"), "an open folder's backdrop dims Home and doesn't blur it");
  // What would blur into a band through the glass fades under an open sheet instead: a primary button on the page.
  assert.equal(declared(read(LAYOUT_FILES[0]), "body:has(dialog[open]) :is(button.primary, .btn.primary):not(dialog *)", "opacity"), ".1", "a primary button under an open sheet fades to 10 %");
});

test("the page says what the glass is: every glass rule's surface by name, and the tokens' figures", () => {
  const lines = read(DOC).split("\n");
  const start = lines.findIndex((l) => l.startsWith("- **Glass.**"));
  assert.ok(start >= 0, "the page has a Glass entry");
  const end = lines.findIndex((l, i) => i > start && l.startsWith("- **"));
  const entry = lines.slice(start, end).join("\n");
  const named = docNames(entry);
  for (const { selector } of glassRules()) {
    for (const part of selector.split(",")) {
      const subject = part.trim().split(/\s+/).at(-1)!;
      const name = /^\.([\w-]+)$/.exec(subject)?.[1];
      assert.ok(name ? named.has(name) : entry.includes(`\`${subject}\``), `the Glass entry names ${part.trim()}`);
    }
  }
  const ui = read(UI_CSS);
  const px = (token: string) => /^blur\((\d+)px\)/.exec(declared(ui, ":root, [data-theme]", token))![1];
  assert.ok(entry.includes(`\`--blur\`, ${px("--blur")} px`) && entry.includes(`\`--blur-strong\`, ${px("--blur-strong")} px`), "the page gives the two blurs' sizes");
  const dim = Number(declared(ui, '[data-theme=""]', "--glass-dim"));
  assert.ok(entry.includes(`to ${Math.round(dim * 100)} %`), `the page says dark mode keeps ${Math.round(dim * 100)} % of what is behind`);
  assert.equal(declared(ui, ':root, [data-theme=""]', "--glass-dim"), "1", "light mode keeps all of it");
  for (const token of ["--surface", "--surface-overlay", "--hl", "--sheen", "--glass-dim"]) assert.ok(entry.includes(`\`${token}\``), `the Glass entry names ${token}`);
});

test("a menu's text reads at 4.5:1 whatever lies behind the glass: a black page in light mode, a white one in dark", () => {
  const ui = read(UI_CSS);
  // What lies over a page (a menu, a sheet, a toast, a tooltip, the drawer) is on --surface-overlay, and the page behind
  // it can be anything: a tool's own screen. The worst page for dark text is black, where the sheen (white) only helps;
  // for light text it is white, dimmed by --glass-dim, under the sheen's brightest stop.
  const light = ':root, [data-theme=""]';
  const lightGlass = over(tint(declared(ui, light, "--surface-overlay")), [0, 0, 0]);
  const lightRatio = contrast(srgb(declared(ui, light, "--text")), lightGlass);
  const dark = '[data-theme=""]';
  const behind = Number(declared(ui, dark, "--glass-dim"));
  const sheenTop = /^linear-gradient\((oklch\([^)]+\)),/.exec(declared(ui, dark, "--sheen"))?.[1];
  assert.ok(sheenTop, "the dark sheen starts with its brightest stop");
  const darkGlass = over(tint(sheenTop), over(tint(declared(ui, dark, "--surface-overlay")), [behind, behind, behind]));
  const darkRatio = contrast(srgb(declared(ui, dark, "--text")), darkGlass);
  assert.ok(lightRatio >= 4.5, `light: ${lightRatio.toFixed(2)}:1`);
  assert.ok(darkRatio >= 4.5, `dark: ${darkRatio.toFixed(2)}:1`);
  // The page gives both figures; new tokens change them, and then the page.
  // The entry is a bullet and the bullets under it: the rule, the Inbox's panel, the exceptions.
  const docLines = read(DOC).split("\n");
  const at = docLines.findIndex((l) => l.includes("*Text on glass.*"));
  const line = at < 0 ? undefined : [docLines[at], ...docLines.slice(at + 1).filter((_, k, rest) => rest.slice(0, k + 1).every((l) => l.startsWith("    ")))].join(" ");
  assert.ok(line, "the page has the glass's text contrast");
  assert.ok(line.includes(`${lightRatio.toFixed(1)}:1 in light mode and ${darkRatio.toFixed(1)}:1 in dark`), `the page gives ${lightRatio.toFixed(1)}:1 light and ${darkRatio.toFixed(1)}:1 dark`);
  // Quiet text has less to spare: over such a page it falls under 4.5:1. That is an exception by the maintainer's
  // ruling, written on the page with its worst figures, the fainter of the two quiet colours.
  const quietLight = Math.min(...["--text-2", "--text-3"].map((t) => contrast(srgb(declared(ui, light, t)), lightGlass)));
  const quietDark = Math.min(...["--text-2", "--text-3"].map((t) => contrast(srgb(declared(ui, dark, t)), darkGlass)));
  const quiet = `to ${quietLight.toFixed(1)}:1 in light mode and ${quietDark.toFixed(1)}:1 in dark`;
  assert.ok(quietLight < 4.5 && line.includes("*Exceptions to 4.5:1*") && line.includes(quiet), `the page records the exception, quiet text falling ${quiet}`);
  // The Inbox's panel opens over any page too (over a tool's own screen), and most of its words are quiet ones: a
  // row's detail, a heading, a tab's label, what happened lately. The panel draws its quiet text in --text, the colour
  // measured above: text only, so a status dot keeps its own colour. The cards check reads what the browser computes.
  const parts = read(PARTS_CSS);
  assert.equal(declared(parts, ".inbox-panel :is(.muted, small, .faint, .eyebrow, .segmented button)", "color"), "var(--text)", "the Inbox's panel draws its quiet text in --text");
  assert.equal(rules(parts).filter((r) => r.selector === ".inbox-panel").length, 0, "the panel sets no token: a status dot inside it keeps --text-3");
  for (const [name, token] of [["small, .muted", "--text-2"], [".faint", "--text-3"], [".eyebrow", "--text-2"], [".segmented button", "--text-2"]]) assert.equal(declared(ui, name, "color"), `var(${token})`, `${name} is quiet text (${token}) outside the panel`);
  assert.ok(line.includes("`.inbox-panel`") && line.includes("Readable over any page"), "the page records the Inbox's panel and the maintainer's ruling");
  // Over a tool's own screen the panel's ground is opaque: the theme's solid surface under the sheen, no blur. Its
  // coloured text (the link, a waiting build's pill) then reads as on Hewn's own ground, whatever the tool paints.
  const opaque = ":has(.app-frame) ~ .inbox-panel";
  assert.equal(declared(parts, opaque, "background"), "var(--sheen), var(--surface-solid)", "over a tool's screen the panel is opaque");
  assert.equal(declared(parts, opaque, "backdrop-filter"), "none", "and blurs nothing behind it");
  const solidGround = (theme: string) => {
    const top = /^linear-gradient\((oklch\([^)]+\)),/.exec(declared(ui, theme, "--sheen"))?.[1];
    assert.ok(top, "the sheen starts with its brightest stop");
    return over(tint(top), srgb(declared(ui, theme, "--surface-solid")));
  };
  const onOpaque = (theme: string, token: string, soft?: string) => {
    const ground = solidGround(theme);
    return contrast(srgb(declared(ui, theme, token)), soft ? over(tint(declared(ui, theme, soft)), ground) : ground);
  };
  const linkFig = `the link at ${onOpaque(light, "--accent-ink").toFixed(1)}:1 in light mode and ${onOpaque(dark, "--accent-ink").toFixed(1)}:1 in dark`;
  const pillFig = `a waiting build's pill at ${onOpaque(light, "--warn", "--warn-soft").toFixed(1)}:1 and ${onOpaque(dark, "--warn", "--warn-soft").toFixed(1)}:1`;
  assert.ok(line.includes(linkFig) && line.includes(pillFig), `the page gives ${linkFig}, ${pillFig}`);
  assert.ok(!line.includes("put to the maintainer"), "nothing in the panel is left open on the page");
  // A widget a tool draws on Home lies under the panel where it is glass: that case is in the exceptions too.
  assert.ok(line.includes("`.jw-own`") && !line.includes("whatever the tool paints never comes into it"), "the page records a tool-drawn widget under the panel on Home");
});

test("a dark panel on the page fades under an open sheet, and a sheet's quiet text reads at 4.5:1 over Hewn's own ground, the faded panel too", () => {
  const ui = read(UI_CSS);
  const app = read(LAYOUT_FILES[0]);
  // A dark panel (--log-bg: a log, code, a command; dark in both themes) is no ground of Hewn's for a sheet's quiet text.
  // Under an open sheet each one fades to 10 %, and the page behind it shows through. One inside the sheet is left as it is.
  const fade = "body:has(dialog[open]) :is(.log, .code-body, .code-edit, .command-block):not(dialog *)";
  assert.equal(declared(app, fade, "opacity"), ".1", "a dark panel under an open sheet fades to 10 %");
  assert.equal(declared(app, fade, "transition"), "opacity var(--dur) var(--ease)", "it eases (ui.css's reduced-motion rule takes the time away)");
  // Every panel the system draws on --log-bg is in the fade: a new one has to be added there, or this fails.
  const faded = new Set(/:is\(([^)]+)\)/.exec(fade)![1].split(",").map((x) => x.trim()));
  const dark = SYSTEM_FILES.flatMap((f) => rules(read(f))).filter(({ declarations }) => declarations.some((d) => /^background(?:-color)?: var\(--log-bg\)$/.test(d)));
  const missing = dark.flatMap(({ selector }) => selector.split(",").map((x) => x.trim().split(/\s+/).at(-1)!.replace(/^[a-z]+(?=\.)/, ""))).filter((x) => !faded.has(x));
  assert.deepEqual(missing, [], "every panel on --log-bg fades under an open sheet");
  // What the sheet's glass has behind it: the page, under the sheet's scrim (dialog::backdrop). A sheet is on
  // --surface-overlay; in dark mode what is behind is dimmed (--glass-dim), under the sheen's brightest stop. In light
  // mode the sheen (white) only helps, so it is left out.
  const light = ':root, [data-theme=""]';
  const darkTheme = '[data-theme=""]';
  assert.equal(declared(ui, "dialog::backdrop, .dialog::backdrop", "background"), "var(--scrim)");
  const glass = (theme: string, ground: number[]) => {
    const under = over(tint(declared(ui, theme, "--scrim")), ground);
    if (theme === light) return over(tint(declared(ui, theme, "--surface-overlay")), under);
    const dim = Number(declared(ui, theme, "--glass-dim"));
    const sheenTop = /^linear-gradient\((oklch\([^)]+\)),/.exec(declared(ui, theme, "--sheen"))![1];
    return over(tint(sheenTop), over(tint(declared(ui, theme, "--surface-overlay")), under.map((c) => c * dim)));
  };
  const quiet = ["--text-2", "--text-3", "--accent-ink"];
  const worst = (theme: string, ground: number[]) => Math.min(...quiet.map((t) => contrast(srgb(declared(ui, theme, t)), glass(theme, ground))));
  const opacity = Number(declared(app, fade, "opacity"));
  // Home's wallpaper is Hewn's ground too: soft spots in the tools' hues, each at its strongest a full-strength stop of
  // oklch(--wp-l, --wp-c × the tile's saturation, hue) at --wp-a. The worst is where two spots of one hue overlap at their
  // strongest, at the highest saturation an owner can set (two hues apart are never worse: checked over every pair).
  assert.ok(declared(ui, ".wallpaper i", "background").startsWith("radial-gradient(closest-side, oklch(var(--k)) 9%,"), "a spot's strongest stop is its full colour");
  assert.equal(declared(ui, ".wallpaper i", "opacity"), "var(--wp-a)");
  const maxSat = Number(/MAX_SATURATION = (\d+);/.exec(read("packages/core/src/platform/presentation.ts"))![1]) / 100;
  const spots = (theme: string, page: number[]) => {
    const [l, c, a] = ["--wp-l", "--wp-c", "--wp-a"].map((t) => Number(declared(ui, theme, t)));
    return Array.from({ length: 360 }, (_, h) => [0, 1, maxSat].map((s) => {
      const spot = { rgb: srgb(`oklch(${l} ${c * s} ${h})`), alpha: a };
      return over(spot, over(spot, page));
    })).flat();
  };
  // The grounds: the page, the faded panel (the page under 10 % of the panel's dark) and two spots overlapping. On every
  // one each quiet colour reads at 4.5:1; the page gives the worst figure for each theme.
  const worstOf = (theme: string) => {
    const page = srgb(declared(ui, theme, "--bg"));
    const grounds = [page, over({ rgb: srgb(declared(ui, theme, "--log-bg")), alpha: opacity }, page), ...spots(theme, page)];
    return Math.min(...grounds.map((g) => worst(theme, g)));
  };
  const [lightWorst, darkWorst] = [worstOf(light), worstOf(darkTheme)];
  assert.ok(lightWorst >= 4.5 && darkWorst >= 4.5, `quiet text on a sheet at ${lightWorst.toFixed(2)}:1 light and ${darkWorst.toFixed(2)}:1 dark`);
  const glassLine = read(DOC).split("\n").find((l) => l.includes("*Text on glass.*"))!;
  const fig = `at worst ${lightWorst.toFixed(1)}:1 in light mode (a sheet, under its scrim, where two of the wallpaper's spots overlap) and ${darkWorst.toFixed(1)}:1 in dark`;
  assert.ok(glassLine.includes(`They read at 4.5:1 on every glass surface over Hewn's own ground (its pages, and Home's wallpaper and cards), light and dark, ${fig}`), `the page gives the quiet text ${fig}`);
  // Unfaded, a dark panel is no ground for a light sheet's quiet text: why it fades.
  assert.ok(worst(light, srgb(declared(ui, light, "--log-bg"))) < 4.5, "unfaded, a dark panel is under 4.5:1 for a light sheet's quiet text");
  // The page says so, under Glass.
  assert.ok(read(DOC).includes("Under an open sheet a dark panel on the page (a log, code) fades to 10 %, so the sheet stays glass over Hewn's own ground."), "the Glass entry says the panels fade");
});

/** Rules for a glass control's state that set its whole background, and so take its sheen off. None today. */
const SHEEN_LOST: readonly string[] = [];

test("a glass control keeps its sheen in its states: under the pointer, pressed or open, a rule sets background-color and never the whole background", () => {
  const sheets = [...SYSTEM_FILES, ...LAYOUT_FILES].flatMap((f) => rules(read(f)));
  const parts = (selector: string) => selector.split(",").map((s) => s.trim());
  const subject = (part: string) => part.split(/\s+/).at(-1)!;
  // What draws the sheen, by the last part of its selector.
  const sheen = new Set(sheets.filter(({ declarations }) => declarations.some((d) => d.startsWith("background: var(--sheen),"))).flatMap(({ selector }) => parts(selector).map(subject)));
  assert.ok(sheen.has(".chip") && sheen.has(".inbox-btn") && sheen.has(".palette-btn"), `the rules that draw the sheen were read: ${[...sheen].join(" ")}`);
  const state = /:(?:hover|active|focus(?:-visible|-within)?)|\[aria-(?:pressed|expanded|selected|current)[^\]]*\]|\.(?:selected|active|open)(?![\w-])/g;
  // A plain button's states reach the top bar's two glass buttons, which are buttons: `button:hover` outranks both.
  const plain = new Set(["button", ".btn"]);
  const lost = sheets.flatMap(({ selector, declarations }) =>
    parts(selector)
      .filter((part) => subject(part).replace(state, "") !== subject(part) && (sheen.has(subject(part).replace(state, "")) || plain.has(part.replace(state, ""))))
      .flatMap((part) => declarations.filter((d) => d.startsWith("background:")).map((d) => `${part} { ${d} }`)),
  );
  ratchet("a glass control's state that sets its whole background", lost, SHEEN_LOST);
  // The check sees a rule that would: the state's selector with the shorthand.
  assert.equal(subject(".glass-bar .chip:hover").replace(state, ""), ".chip");
  assert.equal("button:hover".replace(state, ""), "button");
  assert.equal(subject('.inbox-btn[aria-expanded=""]').replace(state, ""), ".inbox-btn");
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

test("the wallpaper's soft pixels are gradients, not blurred: in Safari the blur held up the frame they were first drawn in", () => {
  const blobs = rules(read(UI_CSS)).filter((r) => r.selector.includes(".wallpaper"));
  const drawn = blobs.filter((r) => r.selector === ".wallpaper i");
  assert.equal(drawn.length, 1, "one rule draws them, in every browser");
  assert.ok(drawn[0].declarations.some((d) => d.startsWith("background: radial-gradient(")), "each is a gradient");
  assert.deepEqual(blobs.flatMap((r) => r.declarations.filter((d) => /^(-webkit-)?(backdrop-)?filter:|^will-change:/.test(d))), [], "no blur, and no layers for one");
});
