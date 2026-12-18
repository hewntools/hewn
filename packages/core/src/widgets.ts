// SPDX-License-Identifier: AGPL-3.0-or-later
// Widgets (ABI 2.3): a capability's data snapshot plus a layout, drawn by the platform on Home
// and in agent chats. A widget names a read operation; the operation returns a view model for one
// of the platform's templates (a card widget), or data that Hewn fills the tool's own layout file with (a widget the
// tool draws itself, ABI 2.8; the second half of this file). No code of a tool's runs where a widget is shown.
// The manifest side (WidgetManifest, sizes, rules) lives in manifest.ts.
import { type CapabilityManifest, compileSchema, type JSONSchema, opKey, schemaErrors, WIDGET_SIZES, type WidgetSize } from "./manifest.ts";
import { text as fileText } from "./files.ts";
import type { Files } from "./ports.ts";

// The templates and view-model types are the spec's (Apache-2.0); the schemas and checks below are the host's.
import { WIDGET_TEMPLATES } from "@hewntools/spec/widgets.ts";
import type { WidgetButton, WidgetOutput, WidgetTemplate, WidgetView } from "@hewntools/spec/widgets.ts";
export { WIDGET_TEMPLATES };
export type { WidgetButton, WidgetOutput, WidgetTemplate, WidgetView };


const text = (max: number): JSONSchema => ({ type: "string", maxLength: max });
const BUTTONS: JSONSchema = {
  type: "array",
  maxItems: 3,
  items: {
    type: "object",
    required: ["label", "operation"],
    additionalProperties: false,
    properties: { label: text(24), operation: { type: "string", pattern: "^[a-z][a-z0-9_]*@[0-9]+$" }, input: { type: "object" } },
  },
};
const view = (template: WidgetTemplate, required: string[], properties: Record<string, JSONSchema>): JSONSchema => ({
  type: "object",
  required: ["template", ...required],
  additionalProperties: false,
  properties: { template: { const: template }, buttons: BUTTONS, ...properties },
});
/** Hidden until tapped ("Show"): the answer on a practice card. Drawn by the platform; nothing is written. */
const reveal = text(280);

/** The view model each template draws. A widget operation's output must match one. */
export const TEMPLATE_SCHEMAS: Record<WidgetTemplate, JSONSchema> = {
  stat: view("stat", ["value"], { value: { type: ["string", "number"] }, unit: text(12), caption: text(80), reveal }),
  list: view("list", ["items"], {
    reveal,
    items: {
      type: "array",
      maxItems: 5,
      items: { type: "object", required: ["title"], additionalProperties: false, properties: { title: text(80), detail: text(80), value: { type: ["string", "number"] } } },
    },
    empty: text(80),
  }),
  chart: view("chart", ["labels", "series"], {
    kind: { enum: ["bar", "line"] },
    labels: { type: "array", maxItems: 31, items: text(16) },
    series: {
      type: "array",
      minItems: 1,
      maxItems: 3,
      items: { type: "object", required: ["name", "values"], additionalProperties: false, properties: { name: text(24), values: { type: "array", maxItems: 31, items: { type: "number" } } } },
    },
    unit: text(12),
    caption: text(80),
  }),
  progress: view("progress", ["value", "max"], { value: { type: "number" }, max: { type: "number", exclusiveMinimum: 0 }, label: text(40), caption: text(80) }),
  text: view("text", ["text"], { text: text(280), caption: text(80), reveal }),
};

/** The sizes a card widget's operation may return a view for (a card has no strip). */
const SIZES = ["small", "medium", "large"] as const;

/**
 * Sizes to look for a view in, for `size`: that one, then each larger one, then each smaller one, nearest first. A
 * size that isn't one starts at medium, as the UI's own viewFor does.
 */
const nearest = (size: string): WidgetSize[] => {
  const at = (WIDGET_SIZES as readonly string[]).indexOf((WIDGET_SIZES as readonly string[]).includes(size) ? size : "medium");
  return [...WIDGET_SIZES.slice(at), ...WIDGET_SIZES.slice(0, at).reverse()];
};

/** The view to draw at a size: the output itself, or its view for that size (else the nearest one). */
export function viewFor(output: WidgetOutput | OwnWidgetOutput, size: string): WidgetView | OwnWidgetView {
  if ("template" in output) return output as WidgetView;
  const per = output as Partial<Record<WidgetSize, WidgetView | OwnWidgetView>>;
  return per[nearest(size).find((s) => per[s])!]!;
}

/** Why a value is not something the platform can draw (empty: it is): a card's view, or its views per size. */
export function viewErrors(value: unknown): string[] {
  if (value && typeof value === "object" && !Array.isArray(value) && !("template" in value)) {
    const keys = Object.keys(value);
    if (!keys.length || keys.some((k) => !(SIZES as readonly string[]).includes(k))) return ['a widget operation returns a view (with "template"), or views per size: { "medium": {…}, "large": {…} }'];
    return keys.flatMap((k) => oneViewErrors((value as Record<string, unknown>)[k]).map((e) => `${k}: ${e}`));
  }
  return oneViewErrors(value);
}

function oneViewErrors(value: unknown): string[] {
  const t = (value as { template?: unknown } | null)?.template;
  if (!value || typeof value !== "object" || Array.isArray(value)) return ["a widget operation must return an object with a \"template\""];
  if (typeof t !== "string" || !(WIDGET_TEMPLATES as readonly string[]).includes(t)) return [`"template" must be one of ${WIDGET_TEMPLATES.join(", ")}`];
  const check = compileSchema(TEMPLATE_SCHEMAS[t as WidgetTemplate]);
  if (check(value)) {
    const v = value as WidgetView;
    if (v.template === "chart" && v.series.some((s) => s.values.length !== v.labels.length)) return ["chart: every series needs one value per label"];
    return [];
  }
  return schemaErrors(check).map((e) => `${t}: ${e}`);
}

/** JSON with object keys sorted, so a reformatted manifest compares equal. */
const canonical = (v: unknown): string =>
  Array.isArray(v) ? `[${v.map(canonical).join(",")}]` : v && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(",")}}` : JSON.stringify(v);

const sameBytes = (a?: Uint8Array, b?: Uint8Array) => !!a && !!b && a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * What a widgets build changed beyond widgets. It may change `widgets`, raise `abi`, add read
 * operations that a widget uses, and change code and tests; everything else (existing
 * operations, `requires`, config, migrations, the UI) must be exactly as in the base version.
 */
export function widgetsBuildProblems(base: { manifest: CapabilityManifest; files: Files }, next: { manifest: CapabilityManifest; files: Files }): string[] {
  const out: string[] = [];
  const b = base.manifest, n = next.manifest;
  if (!n.widgets?.length) out.push('declares no widgets (add "widgets" to capability.json)');
  const keys = new Set([...Object.keys(b), ...Object.keys(n)]);
  for (const k of keys) {
    if (k === "widgets" || k === "abi" || k === "operations") continue;
    if (canonical((b as unknown as Record<string, unknown>)[k]) !== canonical((n as unknown as Record<string, unknown>)[k])) out.push(`"${k}" changed (a widgets build may only change widgets)`);
  }
  const used = new Set((n.widgets ?? []).map((w) => w.operation));
  for (const op of n.operations) {
    const key = opKey(op.name, op.version);
    const old = b.operations.find((o) => opKey(o.name, o.version) === key);
    if (old && canonical(old) !== canonical(op)) out.push(`${key} changed (a widgets build adds operations, it doesn't change them)`);
    if (!old && op.sideEffect !== "read") out.push(`${key} is new and ${op.sideEffect}: a widgets build adds read operations only`);
    if (!old && !used.has(key)) out.push(`${key} is new but no widget uses it`);
  }
  // A layout file is the build's to change when a widget names it, before or after. Nothing else under ui/ is,
  // the layouts' folder included: the tool's screen is served every file there.
  const layouts = new Set([...(b.widgets ?? []), ...(n.widgets ?? [])].flatMap((w) => (typeof w.layout === "string" && w.layout.startsWith(LAYOUT_DIR) ? [w.layout] : [])));
  const protectedFiles = (f: Files) => Object.keys(f).filter((p) => p.startsWith("migrations/") || (p.startsWith("ui/") && !layouts.has(p))).sort();
  const before = protectedFiles(base.files), after = protectedFiles(next.files);
  for (const p of new Set([...before, ...after])) if (!sameBytes(base.files[p], next.files[p])) out.push(`${p} ${!base.files[p] ? "added" : !next.files[p] ? "removed" : "changed"} (a widgets build leaves data and UI alone)`);
  return out;
}

/** A plain-text rendering of a view: what clients without MCP Apps (and logs) show. */
export function viewText(title: string, output: WidgetOutput | OwnWidgetOutput, size = "medium"): string {
  const v = viewFor(output, size);
  const cap = (s?: string) => (s ? `\n${s}` : "");
  switch (v.template) {
    case "own":
      // The tool's own words; else what its markup says, with the tags taken out.
      return `${title}\n${v.text ?? v.html.replace(/<style[\s\S]*?<\/style>/g, " ").replace(/<[^>]*>/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim()}`;
    case "stat":
      return `${title}: ${v.value}${v.unit ? ` ${v.unit}` : ""}${cap(v.caption)}`;
    case "list":
      return `${title}\n${v.items.length ? v.items.map((i) => `- ${i.title}${i.detail ? ` (${i.detail})` : ""}${i.value !== undefined ? `: ${i.value}` : ""}`).join("\n") : (v.empty ?? "Nothing here.")}`;
    case "chart":
      return `${title}\n${v.labels.map((l, i) => `${l}: ${v.series.map((s) => `${v.series.length > 1 ? `${s.name} ` : ""}${s.values[i]}`).join(", ")}${v.unit ? ` ${v.unit}` : ""}`).join("\n")}${cap(v.caption)}`;
    case "progress":
      return `${title}: ${v.label ?? `${v.value} / ${v.max}`} (${Math.round((v.value / v.max) * 100)}%)${cap(v.caption)}`;
    case "text":
      return `${title}\n${v.text}${cap(v.caption)}`;
  }
}

// ---------- a widget the tool draws itself (ABI 2.8) ----------

/** A widget the tool draws, filled for one size: its markup and CSS (shown where only Hewn's script runs) and its plain words. */
export interface OwnWidgetView {
  template: "own";
  html: string;
  css: string;
  text?: string;
}
/** What Hewn keeps for a widget the tool draws: a filled view for each size it offers. */
export type OwnWidgetOutput = Partial<Record<WidgetSize, OwnWidgetView>>;

/** Where a tool keeps its widgets' layout files. */
export const LAYOUT_DIR = "ui/widgets/";

/** How big a layout file may be, what one size's markup or CSS may come to once filled, and the plain words. */
export const LAYOUT_MAX = 64_000;
export const OWN_MAX = 24_000;
export const OWN_TEXT_MAX = 2000;

/** A layout file, read: its CSS and a template for each size it has. */
export interface Layout {
  css: string;
  templates: Partial<Record<WidgetSize, string>>;
}

const TAG = /\{\{([#^/]?)\s*([\w.]+)\s*\}\}/y;
/** Attributes a tap is written in: the layout's own words, never the data's (hewn #266). */
const TAP_ATTRS = new Set(["data-run", "data-open", "data-tap"]);
/**
 * Elements a template can't hold: a browser reads what is inside them as plain text in one place and as markup in
 * another (inside an <svg>), so no check of the text could say where a value stands. None of them is ever drawn.
 */
const NO_ELEMENT = new Set(["script", "style", "textarea", "xmp", "iframe", "noembed", "noframes", "noscript", "plaintext"]);
const WS = /[\t\n\f\r ]/;
/** In a template made ready to fill: a value that stands in a `style` attribute, filled only when it is a number. */
const AS_NUMBER = "\uE001";
/** How deep sections may nest, how many steps one size's fill may take, and what Hewn keeps for itself in a layout. */
export const SECTIONS_DEEP = 8;
export const FILL_STEPS = 20_000;
const KEPT = /[\uE000-\uE00F]/;

/**
 * Where a template's `{{…}}` stand, checked before any data, read the way a browser reads the markup:
 *
 * - A value (`{{name}}`) stands in the text or inside a quoted attribute value, nowhere else: not as a tag's name,
 *   not as an attribute or its name, not in a value without quotes, not in a tap's attribute, not in a comment.
 * - A section (`{{#…}}`, `{{^…}}`, `{{/…}}`) keeps or drops the layout's own text, and closes where it opened: in the
 *   text (around whole tags), inside one tag (around whole attributes, set off by spaces) or inside one quoted value.
 *   So whatever the data, each `{{…}}` stands where it is read to stand here.
 * - Nothing in a template is read differently by a browser from place to place: no `<!…>` but a comment, no raw-text
 *   element (NO_ELEMENT), and a `<title>` (an SVG's) holds text only.
 *
 * Gives the template ready to fill too: the same text, with the values in a `style` attribute marked (AS_NUMBER).
 */
function placementErrors(html: string, where: string): { errors: string[]; prepared: string } {
  const errors = new Set<string>();
  const err = (m: string) => void errors.add(`${where}: ${m}`);
  const at = (i: number) => ((TAG.lastIndex = i), TAG.exec(html));
  const show = (m: RegExpExecArray) => `{{${m[1]}${m[2]}}}`;
  // The sections that are open, each with where it opened: a stretch of text, a tag, or a quoted value.
  const open: { name: string; place: string }[] = [];
  const section = (m: RegExpExecArray, place: string) => {
    if (m[1] !== "/") return void open.push({ name: m[2], place });
    const o = open.pop();
    if (o && o.name === m[2] && o.place !== place) err(`{{/${m[2]}}} closes {{#${m[2]}}} in another place than it opened: a section holds whole tags in the text, whole attributes inside one tag, or text inside one quoted value`);
  };
  const numbers: number[] = [];
  let stretch = 0;
  let tags = 0;
  let values = 0;
  let i = 0;
  /** Read on to one of `stop`'s characters or to a `{{…}}`. */
  const word = (stop: RegExp) => {
    const from = i;
    while (i < html.length && !stop.test(html[i]) && !at(i)) i++;
    return html.slice(from, i);
  };
  /** Inside a tag, from after its name to after its ">". */
  const inTag = (place: string) => {
    while (i < html.length) {
      const m = at(i);
      if (m) {
        const end = i + m[0].length;
        if (!m[1]) err(`${show(m)} stands inside a tag: put it in a quoted attribute value or in the text`);
        else {
          // Whole attributes, kept or dropped: nothing may join what stands before a section to what stands after it.
          const opensBefore = /\{\{[#^]\s*[\w.]+\s*\}\}$/.test(html.slice(Math.max(0, i - 120), i));
          const after = html[end] ?? "";
          if (m[1] === "/" ? !(WS.test(after) || after === ">" || after === "/" || at(end)?.[1] === "/") : !(WS.test(html[i - 1] ?? "") || opensBefore))
            err(`inside a tag, ${show(m)} needs a space ${m[1] === "/" ? "after it (or the tag's end)" : "before it"}: a section there keeps or drops whole attributes`);
          section(m, place);
        }
        i = end;
        continue;
      }
      const c = html[i];
      if (c === ">") return void i++;
      if (WS.test(c) || c === "/") {
        i++;
        continue;
      }
      if (c === "=") {
        err('"=" follows its attribute\'s name directly: name="value"');
        i++;
        continue;
      }
      const attr = word(/[\t\n\f\r />=]/).toLowerCase();
      if (html[i] !== "=") continue;
      const quote = html[++i];
      if (quote !== '"' && quote !== "'") {
        // No quotes: the value runs to the next space, and a value from the data could end it early.
        if (quote === undefined || WS.test(quote) || quote === ">" || at(i)) err(`${attr}= takes its value right after it, in quotes: ${attr}="…"`);
        while (i < html.length && !WS.test(html[i]) && html[i] !== ">") {
          const m = at(i);
          if (m) err(m[1] ? `${show(m)} can't stand in a value without quotes: write ${attr}="…"` : `${show(m)} stands inside a tag: put it in a quoted attribute value or in the text`);
          i += m ? m[0].length : 1;
        }
        continue;
      }
      i++;
      const value = `value ${++values}`;
      while (i < html.length && html[i] !== quote) {
        const m = at(i);
        if (!m) {
          i++;
          continue;
        }
        if (TAP_ATTRS.has(attr)) err(`${attr} is written in the layout, not filled from data (${show(m)})`);
        else if (m[1]) section(m, value);
        else if (attr === "style") numbers.push(i);
        i += m[0].length;
      }
      i++;
    }
  };
  while (i < html.length) {
    const m = at(i);
    if (m) {
      if (m[1]) section(m, `text ${stretch}`);
      i += m[0].length;
      continue;
    }
    if (html[i] !== "<") {
      i++;
      continue;
    }
    if (html.startsWith("<!--", i)) {
      // A comment ends at "-->" or "--!>", and "<!-->" and "<!--->" are whole comments.
      const from = i;
      const ends = [html.indexOf("-->", i + 4), html.indexOf("--!>", i + 4)].map((e, n) => (e < 0 ? html.length : e + 3 + n));
      i = html.startsWith(">", i + 4) ? i + 5 : html.startsWith("->", i + 4) ? i + 6 : Math.min(...ends);
      if (/\{\{[#^/]?\s*[\w.]+\s*\}\}/.test(html.slice(from, i))) err("a comment takes no {{…}}");
      continue;
    }
    const closing = html[i + 1] === "/";
    const name = i + (closing ? 2 : 1);
    if (at(name)) {
      err(`${show(at(name)!)} can't follow "${closing ? "</" : "<"}": a tag's name is the layout's own`);
      i = name;
      continue;
    }
    if (html[i + 1] === "!" || html[i + 1] === "?" || (closing && !/[A-Za-z]/.test(html[name] ?? ""))) {
      err(`a template has no "${html.slice(i, i + 2)}" but in a comment (<!-- … -->) or before a tag's name`);
      i = name;
      continue;
    }
    // "<" before anything but a letter is text.
    if (!/[A-Za-z]/.test(html[name] ?? "")) {
      i++;
      continue;
    }
    i = name;
    const tag = word(/[\t\n\f\r />]/).toLowerCase();
    if (NO_ELEMENT.has(tag)) err(tag === "style" ? "a template has no <style>: the CSS is the file's <style>, outside the templates, and takes no data" : `a template has no <${tag}>`);
    inTag(`tag ${++tags}`);
    if (closing || tag !== "title") continue;
    // A <title> (an SVG's) holds text only: outside an <svg> a browser reads up to "</title" as plain text.
    stretch++;
    while (i < html.length && html[i] !== "<") {
      const m = at(i);
      if (m?.[1]) section(m, `text ${stretch}`);
      i += m ? m[0].length : 1;
    }
    if (!/^<\/title[\t\n\f\r />]/i.test(html.slice(i, i + 8))) err("a <title> holds text only");
    stretch++;
  }
  let prepared = "";
  let from = 0;
  for (const n of numbers) (prepared += `${html.slice(from, n + 2)}${AS_NUMBER}`), (from = n + 2);
  return { errors: [...errors], prepared: prepared + html.slice(from) };
}

/**
 * Each `<tag …>…</tag>` of a file, in one pass over it: a start is the first after the last one's end, and one with
 * no `>` or no end after it is the last looked at (no later start has one either). The file's length bounds the work,
 * whatever it holds: thousands of starts that never end cost one look each.
 */
function blocksOf(file: string, tag: "template" | "style"): { attrs: string; inside: string; start: number; end: number }[] {
  const open = new RegExp(`<${tag}\\b`, "gi");
  const close = new RegExp(`</${tag}>`, "gi");
  const found = [];
  for (let at = 0; ; at = close.lastIndex) {
    open.lastIndex = at;
    const from = open.exec(file);
    if (!from) break;
    const gt = file.indexOf(">", open.lastIndex);
    if (gt < 0) break;
    close.lastIndex = gt + 1;
    const to = close.exec(file);
    if (!to) break;
    found.push({ attrs: file.slice(open.lastIndex, gt), inside: file.slice(gt + 1, to.index), start: from.index, end: close.lastIndex });
  }
  return found;
}

/**
 * A layout file read for the sizes a widget offers, or why it can't be used. The file holds `<style>` (any number, all
 * of it the widget's CSS) and a `<template data-size="…">` for each size; everything the data can reach is checked here.
 */
export function parseLayout(file: string, offered: readonly string[], name = "the layout"): { layout?: Layout; errors: string[] } {
  const errors: string[] = [];
  if (file.length > LAYOUT_MAX) return { errors: [`${name} is over ${LAYOUT_MAX / 1000} KB`] };
  if (KEPT.test(file)) return { errors: [`${name} has a character Hewn keeps for itself (U+E000 to U+E00F)`] };
  // The CSS: every <style> outside the templates.
  const sized = blocksOf(file, "template");
  let outside = "";
  let after = 0;
  for (const t of sized) (outside += file.slice(after, t.start)), (after = t.end);
  outside += file.slice(after);
  const css = blocksOf(outside, "style").map((b) => b.inside).join("\n");
  if (/\{\{/.test(css)) errors.push(`${name}: the CSS takes no data (a {{…}} in a <style>)`);
  const templates: Partial<Record<WidgetSize, string>> = {};
  for (const t of sized) {
    const size = /\bdata-size\s*=\s*"([^"]*)"/.exec(t.attrs)?.[1];
    if (!size || !(WIDGET_SIZES as readonly string[]).includes(size)) {
      errors.push(`${name}: a <template> needs data-size="${WIDGET_SIZES.join("|")}"`);
      continue;
    }
    if (templates[size as WidgetSize] !== undefined) errors.push(`${name}: two templates for ${size}`);
    const read = placementErrors(t.inside, `${name} (${size})`);
    templates[size as WidgetSize] = read.prepared;
    errors.push(...read.errors);
    try {
      fillLayout(read.prepared, {});
    } catch (e) {
      errors.push(`${name} (${size}): ${(e as Error).message}`);
    }
  }
  for (const s of offered) if (templates[s as WidgetSize] === undefined) errors.push(`${name} has no <template data-size="${s}">, a size the widget offers`);
  return errors.length ? { errors } : { layout: { css, templates }, errors };
}

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
/** A value as text, safe in text and in a quoted attribute value. */
export const escapeHtml = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);

/** A number as a `style` attribute may take it from the data: digits, nothing a rule could be made of. */
const asNumber = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? String(v) : typeof v === "string" && /^-?\d{1,12}(\.\d{1,6})?$/.test(v) ? v : "");

/**
 * Fill a template with data, in the cut-down Mustache the spec describes (WidgetData): `{{name}}` is the value as
 * escaped text, `{{#name}}…{{/name}}` repeats for a list or shows for a value that's set, `{{^name}}…{{/name}}` shows
 * for one that's empty, `{{.}}` is the current item. An object or a list where text belongs leaves nothing, and in a
 * `style` attribute only a number is filled in (parseLayout marks those).
 *
 * The work is bounded whatever the data: it stops with an error once the result passes `max` characters or the fill
 * has taken FILL_STEPS steps, and sections nest SECTIONS_DEEP deep at most. This runs in Hewn's own process.
 */
export function fillLayout(template: string, data: unknown, max = OWN_MAX): string {
  const tokens = template.split(/(\{\{[#^/\uE001]?\s*[\w.]+\s*\}\})/);
  let i = 0;
  let size = 0;
  let steps = 0;
  const lookup = (stack: unknown[], name: string): unknown => {
    if (name === ".") return stack[stack.length - 1];
    const [first, ...rest] = name.split(".");
    let v: unknown;
    for (let d = stack.length - 1; d >= 0; d--) {
      const c = stack[d];
      if (c && typeof c === "object" && !Array.isArray(c) && Object.hasOwn(c, first)) {
        v = (c as Record<string, unknown>)[first];
        break;
      }
    }
    for (const k of rest) v = v && typeof v === "object" && !Array.isArray(v) && Object.hasOwn(v, k) ? (v as Record<string, unknown>)[k] : undefined;
    return v;
  };
  const empty = (v: unknown) => !v || (Array.isArray(v) && !v.length);
  const add = (text: string) => {
    if ((size += text.length) > max) throw new Error(`its markup is over ${max / 1000} KB`);
    return text;
  };
  const run = (stack: unknown[], emit: boolean, until?: string, depth = 0): string => {
    if (depth > SECTIONS_DEEP) throw new Error(`sections nest at most ${SECTIONS_DEEP} deep ({{#${until}}})`);
    let out = "";
    while (i < tokens.length) {
      if (++steps > FILL_STEPS) throw new Error(`its sections repeat too much: over ${FILL_STEPS} steps to fill it`);
      const t = tokens[i++];
      const m = /^\{\{([#^/\uE001]?)\s*([\w.]+)\s*\}\}$/.exec(t);
      if (!m) {
        if (emit) out += add(t);
        continue;
      }
      const [, kind, name] = m;
      if (kind === "/") {
        if (name !== until) throw new Error(`{{/${name}}} closes ${until ? `{{#${until}}}` : "nothing"}`);
        return out;
      }
      const v = emit ? lookup(stack, name) : undefined;
      if (!kind || kind === AS_NUMBER) {
        if (!emit) continue;
        if (kind) out += add(asNumber(v));
        else if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") out += add(escapeHtml(v));
        continue;
      }
      const start = i;
      // A section that isn't shown is still read to its end, so its depth is counted whatever the data.
      if (kind === "^") out += run(stack, emit && empty(v), name, depth + 1);
      else {
        const items = !emit || empty(v) ? [] : Array.isArray(v) ? v : [v];
        if (!items.length) run(stack, false, name, depth + 1);
        for (const item of items) {
          i = start;
          out += run([...stack, item], true, name, depth + 1);
        }
      }
    }
    if (until) throw new Error(`{{#${until}}} is never closed`);
    return out;
  };
  return run([data], true);
}

/**
 * What a widget the tool draws becomes, for the sizes it offers: its layout filled with the operation's data. Throws
 * with words a builder can act on when the data isn't an object or a size comes out too big.
 */
export function ownViews(layout: Layout, data: unknown, offered: readonly string[]): OwnWidgetOutput {
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("a widget with a layout returns an object: the data its layout is filled with");
  const t = (data as { text?: unknown }).text;
  if (t !== undefined && (typeof t !== "string" || t.length > OWN_TEXT_MAX)) throw new Error(`"text" is a string of at most ${OWN_TEXT_MAX} characters`);
  if (layout.css.length > OWN_MAX) throw new Error(`its CSS is over ${OWN_MAX / 1000} KB`);
  const out: OwnWidgetOutput = {};
  for (const s of offered as WidgetSize[]) {
    const template = layout.templates[s];
    if (template === undefined) continue;
    let html: string;
    try {
      html = fillLayout(template, data).trim();
    } catch (e) {
      throw new Error(`filled at ${s}, ${(e as Error).message}`);
    }
    out[s] = { template: "own", html, css: layout.css, ...(typeof t === "string" ? { text: t } : {}) };
  }
  return out;
}

/** Markup a value in the data could hold: a way out of a quoted value, a tag, a tap, a handler, a script, an outside address. */
const MARKUP = `"'><b data-run="x@1" data-tap="x" onclick="x()">x</b><script>x()</script><img src="https://outside.invalid/x.png">`;
/** The same data with markup in every text it holds: what a title an agent recorded could be. An empty text stays empty, so the same sections show. */
const withMarkup = (v: unknown): unknown =>
  typeof v === "string" ? (v ? MARKUP : v) : Array.isArray(v) ? v.map(withMarkup) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, withMarkup(x)])) : v;
/** A filled view's tags with their attributes' names, in order: its text and its attributes' values taken out. */
const shapeOf = (html: string) => (html.match(/<[^>]*>/g) ?? []).map((tag) => tag.replace(/"[^"]*"|'[^']*'/g, '""').replace(/\s+/g, " ")).join("");

/**
 * Whether a value in the data can become markup in a widget the tool draws. Each offered size is filled twice, with
 * the data and with the same data holding markup in every text, and the two must come out with the same tags and
 * attributes: no element more, no tap target more. Empty when they do; else a line a builder can act on per size.
 */
export function markupFromData(layout: Layout, data: unknown, offered: readonly string[]): string[] {
  const out: string[] = [];
  for (const s of offered as WidgetSize[]) {
    const template = layout.templates[s];
    if (template === undefined) continue;
    // The marked copy is far longer than the tool's data (each text becomes some 200 characters) and is never shown:
    // only its tags are read. So a widget's size cap is not held against it; the steps to fill it are the same as
    // the first fill's, which bounds it.
    const [plain, marked] = [shapeOf(fillLayout(template, data)), shapeOf(fillLayout(template, withMarkup(data), Infinity))];
    if (plain !== marked) out.push(`at ${s}, text in the data became markup: a value may stand only in the layout's text or inside a quoted attribute value`);
  }
  return out;
}

/** Whether a stored output is a widget the tool drew (its views are "own"), not a card's. */
export const isOwnOutput = (v: unknown): v is OwnWidgetOutput =>
  !!v && typeof v === "object" && !("template" in v) && Object.values(v as object).some((x) => (x as { template?: unknown } | null)?.template === "own");

/**
 * The layouts of a manifest's widgets, read from its files: each parsed one by its widget's name, and why the others
 * can't be used (a file that's missing, or one `parseLayout` refuses), in words for whoever wrote it.
 */
export function readLayouts(manifest: CapabilityManifest, files: Files): { layouts: Map<string, Layout>; errors: string[] } {
  const layouts = new Map<string, Layout>();
  const errors: string[] = [];
  for (const w of manifest.widgets ?? []) {
    if (!w.layout) continue;
    const file = files[w.layout];
    if (!file) {
      errors.push(`widget ${w.name}: its layout ${w.layout} is missing`);
      continue;
    }
    const read = parseLayout(fileText(file), w.sizes, w.layout);
    if (read.layout) layouts.set(w.name, read.layout);
    errors.push(...read.errors.map((e) => `widget ${w.name}: ${e}`));
  }
  return { layouts, errors };
}
