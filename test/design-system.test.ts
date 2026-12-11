// SPDX-License-Identifier: AGPL-3.0-or-later
// The design system's drift checks (design/hewn/DESIGN-SYSTEM.md): every class in ui.css is named in the doc and
// shown in the gallery, the gallery lists every specimen card, and the web client's layout file uses the system's
// tokens with no colours, radii or fonts of its own. Each check has a list of what is known not to fit yet: a name
// may leave a list (the test says when it can) but never join one, so the drift only shrinks.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";

const ROOT = join(import.meta.dirname, "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const UI_CSS = "packages/ui/src/ui.css";
const DOC = "design/hewn/DESIGN-SYSTEM.md";
const CARDS = "design/hewn/cards";
const GALLERY = "design/hewn/gallery.html";
/** The layout files: they place things on top of ui.css and draw nothing of their own. */
const LAYOUT_FILES = ["packages/host-workerd/web/app.css"];

/** Every rule of a stylesheet: its selector (or at-rule prelude) and its declarations, nested blocks flattened. */
function rules(css: string): { selector: string; declarations: string[] }[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""');
  const out: { selector: string; declarations: string[] }[] = [];
  const open: { selector: string; declarations: string[] }[] = [];
  let buf = "";
  for (const ch of text) {
    if (ch === "{") {
      const rule = { selector: buf.trim(), declarations: [] };
      open.push(rule);
      out.push(rule);
      buf = "";
    } else if (ch === "}" || ch === ";") {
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
      else if (e.name.endsWith(".card.html")) found.push(relative("design/hewn", path));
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

/** Where a known-gap list is out of date: names that now fit (to take off) and names that never were gaps. */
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
    @supports (display: grid) { @media (min-width: 1px) { .e.f-g { gap: 0.5rem; } } }`;
  assert.deepEqual(classes(css), ["a", "b", "c", "d", "e", "f-g"]);
});

/** Named in the doc: the class written as a selector, `.name`, anywhere in it. */
const NAMED = (doc: string, name: string) => new RegExp(`\\.${name.replace(/[-]/g, "\\-")}(?![\\w-])`).test(doc);

test("every class in ui.css is named in DESIGN-SYSTEM.md", () => {
  const doc = read(DOC);
  const unnamed = classes(read(UI_CSS)).filter((c) => !NAMED(doc, c));
  ratchet("classes not named in the doc", unnamed, NOT_YET_NAMED);
});

test("the gallery lists every specimen card, once, and only cards that exist", () => {
  const listed = galleryCards();
  assert.equal(new Set(listed).size, listed.length, "no card twice");
  assert.deepEqual([...listed].sort(), cards());
});

test("every class in ui.css is shown in the gallery, in one of its cards", () => {
  const shown = cards().map((c) => read(join("design/hewn", c))).join("\n");
  const used = new Set([...shown.matchAll(/class="([^"]*)"/g)].flatMap((m) => m[1].split(/\s+/)));
  const hidden = classes(read(UI_CSS)).filter((c) => !used.has(c));
  ratchet("classes no card shows", hidden, NOT_YET_SHOWN);
});

/** A declaration's own colour, radius or font: what a layout file must take from ui.css's tokens instead. */
function ownValue(declaration: string): "colour" | "radius" | "font" | undefined {
  const i = declaration.indexOf(":");
  if (i < 0) return undefined;
  const property = declaration.slice(0, i).trim().toLowerCase();
  const value = declaration.slice(i + 1).trim();
  if (property.startsWith("--")) return undefined;
  const bare = value.replace(/var\((?:[^()]|\([^()]*\))*\)/g, "");
  if (/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb|color)\(|\b(?:white|black|red|green|blue|gr[ae]y|orange|yellow|purple|pink)\b/i.test(bare)) return "colour";
  if (property.includes("radius") && /\d/.test(bare.replace(/(?<![\w.])0(?![\w.%])/g, ""))) return "radius";
  if (property === "font-family" && !/^(?:var\(|inherit$|initial$)/.test(value)) return "font";
  if (property === "font" && !/var\(--(?:font|mono)\)/.test(value) && !/^(?:inherit|initial)$/.test(value)) return "font";
  return undefined;
}

test("a declaration is caught when it brings its own colour, radius or font", () => {
  for (const d of ["color: #fff", "background: oklch(0.5 0.1 120)", "border: 1px solid black", "border-radius: 10px", "border-top-left-radius: 50%", "font-family: Inter", "font: 600 15px/1 ui-monospace, monospace"]) {
    assert.ok(ownValue(d), d);
  }
  for (const d of ["color: var(--text)", "background: color-mix(in oklch, var(--accent) 20%, transparent)", "border-radius: var(--radius)", "border-radius: 0", "font: 600 15px/1 var(--mono)", "font-family: inherit", "--col: 124px", "padding: 10px"]) {
    assert.equal(ownValue(d), undefined, d);
  }
});

test("the layout files use the system's tokens only: no colours, radii or fonts of their own", () => {
  for (const file of LAYOUT_FILES) {
    const own = rules(read(file)).flatMap(({ selector, declarations }) =>
      declarations.filter((d) => ownValue(d)).map((d) => `${selector} { ${d} }`),
    );
    ratchet(`${file}: declarations with their own colour, radius or font`, own, LAYOUT_DRIFT[file] ?? []);
  }
});

// The known gaps. The design system steward's first round empties these lists.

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
  "tk-str", "tk-tag", "tk-type", "toast-region", "tried", "value", "waiting", "with-icon", "x",
];

/** Classes in ui.css that no specimen card shows yet. */
const NOT_YET_SHOWN: readonly string[] = [
  "add-n", "axis", "bad", "bare", "blocking-banner", "blocks", "brand", "btn", "building", "cap-ref", "caret",
  "chart", "chip", "code", "code-body", "code-browser", "code-empty", "code-files", "code-head", "code-line",
  "code-pane", "command-block", "composer-card", "del", "del-n", "detail", "dim", "drawer", "drawer-body",
  "drawer-grip", "drawer-head", "drawer-main", "edit-x", "editing", "error", "faded", "fail", "field-hint",
  "field-label", "flat", "glass", "glass-bar", "glyph-editor", "grid", "hl", "home-grid", "hue-range", "hunk", "ico",
  "icon-img", "icon-only", "inbox-btn", "inbox-count", "inbox-head", "inbox-panel", "inbox-row", "jw", "jw-bar",
  "jw-body", "jw-button", "jw-buttons", "jw-caption", "jw-chart", "jw-empty", "jw-fill", "jw-has-buttons", "jw-item",
  "jw-item-detail", "jw-item-text", "jw-item-title", "jw-item-value", "jw-large", "jw-list", "jw-mark", "jw-marked",
  "jw-medium", "jw-reveal", "jw-small", "jw-stale-note", "jw-t-progress", "jw-t-stat", "jw-text", "jw-title",
  "jw-unit", "jw-value", "jw-value-sm", "legend", "line", "list", "mark", "menu-item", "mini", "more", "no",
  "no-mark", "on", "page", "plain", "quote", "range-mark", "resizing", "role-chips", "selected", "setting",
  "settings-layout", "settings-main", "sheet-steps", "side-foot", "side-list", "size-tag", "source", "spacer",
  "spec-card", "stack", "stepper", "sub", "switch", "tile", "tile-widget", "title", "tk-attr", "tk-com", "tk-fn",
  "tk-kw", "tk-lit", "tk-num", "tk-prop", "tk-str", "tk-tag", "tk-type", "toast-region", "tried", "unlit", "waiting",
  "wallpaper", "with-drawer", "with-icon", "x",
];

/** Declarations in a layout file that bring their own colour, radius or font. */
const LAYOUT_DRIFT: Readonly<Record<string, readonly string[]>> = {
  "packages/host-workerd/web/app.css": [
    ".look { border-radius: 14px }",
    ".look-shots img { border-radius: 10px }",
    ".look-play { border-radius: 10px }",
    ".tile-skeleton { border-radius: 22px }",
    ".version-tile { border-radius: 16px }",
    ".user-code { font: 600 15px/1 ui-monospace, monospace }",
    ".pointer { font-family: ui-monospace, monospace }",
    ".start-file { border-radius: 9px }",
    ".hub-shot-btn { border-radius: 16px }",
    ".inset-block { border-radius: 14px }",
    ".check-mark { border-radius: 12px }",
    ".signin-art { mask-image: linear-gradient(transparent, #000 10%, #000 80%, transparent) }",
    ".inbox-building { border-radius: 1px }",
    ".bubble.typing > i { border-radius: 1px }",
    ".palette-btn kbd { border-radius: 6px }",
    ".palette-item { border-radius: 10px }",
    ".palette-dot { border-radius: 7px }",
    ".stop-square { border-radius: 2px }",
    ".composer.boxed { border-radius: 22px }",
    ".model-menu .mm-row { border-radius: 8px }",
    "a.inbox-row, .inbox-row.link { border-radius: 10px }",
    ".build-meta { border-radius: 12px }",
    ".meta-value .meter i { border-radius: 1px }",
    ".attachment img { border-radius: 6px }",
    ".attachment .file-chip { border-radius: 999px }",
    ".attachment > button.x { border-radius: 50% }",
    ".attachment.tile { border-radius: 12px }",
    ".attachment.tile .attachment-name { border-radius: 4px }",
    ".attachment.tile > button.x { border-radius: 6px }",
    ".spec-step > .spec-text { border-radius: 10px }",
  ],
};
