// SPDX-License-Identifier: AGPL-3.0-or-later
// Widgets (ABI 2.3): a capability's data snapshot plus a layout, drawn by the platform on Home
// and in agent chats. A widget names a read operation; the operation returns a view model for one
// of the platform's templates (a card widget), or data that Hewn fills the tool's own layout file with (a widget the
// tool draws itself, ABI 2.8; the second half of this file). No code of a tool's runs where a widget is shown.
// The manifest side (WidgetManifest, sizes, rules) lives in manifest.ts.
import { abiAtLeast, type CapabilityManifest, compileSchema, type JSONSchema, opKey, schemaErrors, WIDGET_SIZES, type WidgetSize } from "./manifest.ts";
import { text as fileText } from "./files.ts";
import type { Files } from "./ports.ts";
import { DEFAULT_LOCAL, isDateFormat, isDateValue, type Local, writeDates } from "./local.ts";

// The templates and view-model types are the spec's (Apache-2.0); the schemas and checks below are the host's.
import { DATE_FORMATS, WIDGET_TEMPLATES } from "@hewntools/spec/widgets.ts";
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
  if (!n.widgets?.length) out.push('declares no widgets (add "widgets" to app.json)');
  const keys = new Set([...Object.keys(b), ...Object.keys(n)]);
  // The default kind under its names, none, "app" and "capability" before 0.5.0, is one kind (REMOVED IN 0.6.0, manifest-names.ts).
  const kindOf = (m: CapabilityManifest) => (m.kind === "connection" ? "connection" : "app");
  if (kindOf(b) !== kindOf(n)) out.push('"kind" changed (a widgets build may only change widgets)');
  for (const k of keys) {
    if (k === "widgets" || k === "abi" || k === "operations" || k === "kind") continue;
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
  /** The taps this view declares (its layout's `data-run`, `data-open` and `data-show`), by the id its markup carries in `data-tap`. */
  taps?: OwnTap[];
  /**
   * The owner's time zone, when the markup has a `<time>` (ABI 2.9): where the view is drawn, an instant is written
   * again in this zone, in `locale`.
   */
  timeZone?: string;
  /** The owner's language (the one set under Dates), with `timeZone`: a chat writes the dates in it, as Home does. */
  locale?: string;
}
/**
 * A tap a view declares (hewn #266): run one of the tool's own operations with the input its layout wrote, open the
 * tool's screen at a place, or show a part of the widget that is hidden. The host acts on a tap only by its id, and
 * only when the widget's current view has it.
 */
export type OwnTap = { id: string } & ({ run: string; input: Record<string, unknown> } | { open: string } | { show: string });
/** How many taps one size's view may declare. A part past that is drawn and takes no tap. */
export const TAPS_MAX = 24;
/** What Hewn keeps for a widget the tool draws: a filled view for each size it offers. */
export type OwnWidgetOutput = Partial<Record<WidgetSize, OwnWidgetView>>;

/** Where a tool keeps its widgets' layout files. */
export const LAYOUT_DIR = "ui/widgets/";

/** How big a layout file may be, what one size's markup or CSS may come to once filled, and the plain words. */
export const LAYOUT_MAX = 64_000;
export const OWN_MAX = 24_000;
export const OWN_TEXT_MAX = 2000;
/**
 * What the images in one size's markup may come to (an `<img src="{{cover}}">` filled with an image in a data URL),
 * besides OWN_MAX (ABI 2.9): a book cover of 180 × 270 px is about 32 000 characters, more than the markup may hold.
 */
export const OWN_IMAGES_MAX = 96_000;
/** An image the widget frame shows (packages/ui/src/widget-own.js IMAGE): a picture in a data URL, base64 or not. */
const DATA_IMAGE = /^data:image\/(png|jpeg|webp|gif|svg\+xml)[;,]/i;
/** The characters of the filled images still in the markup: a `<time>` written out after the fill takes what was inside it. */
const imagesIn = (html: string, images: string[]) => {
  const times = new Map<string, number>();
  for (const image of images) times.set(image, (times.get(image) ?? 0) + 1);
  let n = 0;
  for (const [image, filled] of times) n += image.length * Math.min(filled, html.split(image).length - 1);
  return n;
};

/** A layout file, read: its CSS and a template for each size it has. */
export interface Layout {
  css: string;
  templates: Partial<Record<WidgetSize, string>>;
  /** The operations its taps run (`name@version`), and whether a tap opens the tool's screen: checked against the manifest. */
  runs?: string[];
  opens?: boolean;
}

const TAG = /\{\{([#^/]?)\s*([\w.]+)\s*\}\}/y;
/** What a tap runs is the layout's own words, never the data's (hewn #266): no `{{…}}` stands in these. */
const TAP_ATTRS = new Set(["data-run", "data-tap"]);
/**
 * Elements a template can't hold: a browser reads what is inside them as plain text in one place and as markup in
 * another (inside an <svg>), so no check of the text could say where a value stands. None of them is ever drawn.
 */
const NO_ELEMENT = new Set(["script", "style", "textarea", "xmp", "iframe", "noembed", "noframes", "noscript", "plaintext"]);
const WS = /[\t\n\f\r ]/;
/**
 * In a template made ready to fill, a value that isn't filled in as text. No layout can write these marks (KEPT).
 * - AS_JSON: in a tap's `data-input`, filled in as JSON, so a text is a JSON string and can't end it.
 * - AS_NUMBER: in a `style` attribute, filled in only when it is a number.
 * - AS_IMAGE: in an `<img>`'s `src`, filled in as any value, but counted apart when it is an image in a data URL (DATA_IMAGE).
 */
const AS_JSON = "\uE000";
const AS_NUMBER = "\uE001";
const AS_IMAGE = "\uE002";
/** How deep sections may nest, how many steps one size's fill may take, and what Hewn keeps for itself in a layout. */
export const SECTIONS_DEEP = 8;
export const FILL_STEPS = 20_000;
const KEPT = /[\uE000-\uE00F]/;

/** Where the comment that opens at `i` ("<!--") ends: at "-->" or "--!>", and "<!-->" and "<!--->" are whole comments. */
const commentEnd = (html: string, i: number) => {
  const ends = [html.indexOf("-->", i + 4), html.indexOf("--!>", i + 4)].map((e, n) => (e < 0 ? html.length : e + 3 + n));
  return html.startsWith(">", i + 4) ? i + 5 : html.startsWith("->", i + 4) ? i + 6 : Math.min(...ends);
};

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
 * Gives the template ready to fill too: the same text, with the values in a `style` attribute (AS_NUMBER) and in a
 * tap's `data-input` (AS_JSON) marked. And what it read (`read`): each start tag's name and its attributes' names, in
 * order, for `parseLayout` to hold against what `startTags` reads (the one reader of a tap's attributes).
 */
function placementErrors(html: string, where: string): { errors: string[]; prepared: string; read: string[] } {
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
  const marks: { at: number; as: string }[] = [];
  const read: string[] = [];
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
  /** Inside a tag, from after its name to after its ">". A start tag's attribute names go to `read`. */
  const inTag = (place: string, tag: string, start: boolean) => {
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
      if (start) read.push(attr);
      // A browser takes a quote or a "<" into the name. One there is a quote that isn't closed or a missing space,
      // and what follows it would read as an attribute of its own to anyone who doesn't read as a browser does.
      if (/["'<]/.test(attr)) err(`an attribute's name holds no quote and no "<" (${attr.slice(0, 40)}): close the quote before it, or put a space there`);
      if (html[i] !== "=") continue;
      const quote = html[++i];
      if (quote !== '"' && quote !== "'") {
        // No quotes: the value runs to the next space, and a value from the data could end it early.
        if (quote === undefined || WS.test(quote) || quote === ">" || at(i)) err(`${attr}= takes its value right after it, in quotes: ${attr}="…"`);
        while (i < html.length && !WS.test(html[i]) && html[i] !== ">") {
          const m = at(i);
          if (m) err(m[1] ? `${show(m)} can't stand in a value without quotes: write ${attr}="…"` : `${show(m)} stands inside a tag: put it in a quoted attribute value or in the text`);
          else if (html[i] === '"' || html[i] === "'") err(`${attr}= has a quote inside its value: write ${attr}="…"`);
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
        else if (attr === "data-input" && m[1]) err(`data-input takes values only, no ${show(m)}`);
        else if (m[1]) section(m, value);
        else if (attr === "data-input") marks.push({ at: i, as: AS_JSON });
        else if (attr === "style") marks.push({ at: i, as: AS_NUMBER });
        else if (attr === "src" && tag === "img") marks.push({ at: i, as: AS_IMAGE });
        i += m[0].length;
      }
      if (i >= html.length) err(`${attr}=${quote}… is never closed: a browser would read the rest of the template as its value`);
      i++;
    }
    err(`<${tag.slice(0, 40)}> has no ">" to end it`);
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
      const from = i;
      i = commentEnd(html, i);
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
    if (/["'<]/.test(tag)) err(`a tag's name holds no quote and no "<" (${tag.slice(0, 40)}): put a space after the name`);
    if (!closing) read.push(`<${tag}`);
    inTag(`tag ${++tags}`, tag, !closing);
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
  for (const m of marks) (prepared += `${html.slice(from, m.at + 2)}${m.as}`), (from = m.at + 2);
  return { errors: [...errors], prepared: prepared + html.slice(from), read };
}

interface Attr {
  name: string;
  value: string;
  /** Where the whole attribute stands in the markup (`name="value"`). */
  start: number;
  end: number;
}
/**
 * A tag's name and one attribute, as a browser reads them, which is how `placementErrors` walks a tag too: a space is
 * one of HTML's five (a no-break space is a letter of a name), a tag's name runs to a space, "/" or ">", an attribute's
 * to one of those or "=", and a value is quoted or runs to a space or ">". A quote or a "<" doesn't end a name.
 */
const TAG_NAME = /[A-Za-z][^\t\n\f\r />]*/y;
// An attribute from where its name starts: the spaces and "/" before it are stepped over by `startTags` itself. Were
// they the pattern's, a long run of them that ends in no name would be tried from each of its places, and a tag would
// take time in the square of its length (hewn #391's review). As it is, a failed try costs one look.
const ATTR = /(=[^\t\n\f\r />=]*|[^\t\n\f\r />=]+)(?:[\t\n\f\r ]*=[\t\n\f\r ]*(?:"([^"]*)(?:"|$)|'([^']*)(?:'|$)|([^\t\n\f\r >]*)))?/y;
const BETWEEN = new Set(["\t", "\n", "\f", "\r", " ", "/"]);
/**
 * A markup's start tags with their attributes as written (values not decoded); comments skipped. An end tag is read
 * through too, as a browser reads it, so what stands in one (`</p x="<b data-run=…>">`) is no tag.
 *
 * This is the one reader of a tap's attributes: of a template's, when it is checked (`tapErrors`), and of a filled
 * view's (`tapsOf`). `parseLayout` holds it against what `placementErrors` read of the same template.
 */
function startTags(html: string): { name: string; attrs: Attr[]; open: number }[] {
  const out: { name: string; attrs: Attr[]; open: number }[] = [];
  for (let i = 0; i < html.length; ) {
    if (html.startsWith("<!--", i)) {
      i = commentEnd(html, i);
      continue;
    }
    const closing = html[i] === "<" && html[i + 1] === "/";
    TAG_NAME.lastIndex = i + (closing ? 2 : 1);
    const open = html[i] === "<" ? TAG_NAME.exec(html) : null;
    if (!open) {
      i++;
      continue;
    }
    const tag = { name: open[0].toLowerCase(), attrs: [] as Attr[], open: TAG_NAME.lastIndex };
    i = tag.open;
    while (i < html.length && html[i] !== ">") {
      if (BETWEEN.has(html[i])) {
        i++;
        continue;
      }
      ATTR.lastIndex = i;
      const m = ATTR.exec(html);
      if (!m) {
        i++;
        continue;
      }
      tag.attrs.push({ name: m[1].toLowerCase(), value: m[2] ?? m[3] ?? m[4] ?? "", start: i, end: i + m[0].length });
      i += m[0].length;
    }
    if (!closing) out.push(tag);
  }
  return out;
}

const TAP_KINDS = ["data-run", "data-open", "data-show"] as const;
const OP_KEY = /^[a-z][a-z0-9_]*@[1-9]\d*$/;
/** Where a tap may open the tool: its screen, or a place in it (what the host carries to the screen as its fragment). */
const OPEN_AT = /^ui(#[A-Za-z0-9_-]{1,40})?$/;
const PLACE_IS = "a place is up to 40 letters, digits, - and _";

/**
 * A template's taps as its layout writes them, checked before any data (hewn #266): each tap is one of `data-run`
 * (an operation by `name@version`, its input a JSON object in `data-input`), `data-open` (`ui` or `ui#place`) and
 * `data-show` (the id of a part of the widget). Gives the operations it runs and whether it opens the tool's screen,
 * for the manifest's side of the check.
 */
function tapErrors(template: string, where: string): { errors: string[]; runs: string[]; opens: boolean } {
  const errors: string[] = [];
  const runs = new Set<string>();
  let opens = false;
  // A section keeps or drops the layout's own attributes: the taps are read with every one of them kept, so a tag
  // may hold an attribute twice (one for each way a section goes), and each is checked.
  for (const tag of startTags(sectionsKept(template))) {
    const all = (name: string) => tag.attrs.filter((a) => a.name === name).map((a) => a.value);
    if (all("data-tap").length) errors.push(`${where}: data-tap is the host's own mark: write data-run, data-open or data-show on <${tag.name}>`);
    const kinds = TAP_KINDS.filter((k) => all(k).length);
    if (kinds.length > 1) errors.push(`${where}: <${tag.name}> has ${kinds.join(" and ")}: a tap does one thing`);
    if (all("data-input").length && !kinds.includes("data-run")) errors.push(`${where}: data-input on <${tag.name}> needs data-run, the operation it is the input of`);
    const [named = "its operation"] = all("data-run");
    for (const op of all("data-run")) {
      if (!OP_KEY.test(op)) errors.push(`${where}: data-run="${op}" names an operation as name@version (data-run="check_in@1")`);
      else runs.add(op);
    }
    for (const input of all("data-input")) {
      // Each value is filled in as JSON: the input is a JSON object with any value there, and none inside a string.
      const parses = (stand: string) => {
        try {
          const v = JSON.parse(unescapeHtml(input.replace(/\{\{\s*[\w.]+\s*\}\}/g, stand)));
          return !!v && typeof v === "object" && !Array.isArray(v);
        } catch {
          return false;
        }
      };
      if (!parses("0")) errors.push(`${where}: data-input of ${named} isn't a JSON object ('{"id": {{id}}}')`);
      else if (!parses('"s"')) errors.push(`${where}: data-input of ${named} has a {{value}} inside quotes: write it bare ('{"name": {{name}}}'), the host fills it in as a JSON value`);
    }
    for (const at of all("data-open")) {
      opens = true;
      if (!OPEN_AT.test(at.replace(/\{\{\s*[\w.]+\s*\}\}/g, "x"))) errors.push(`${where}: data-open="${at}" is "ui" or "ui#place", the tool's screen or a place in it (${PLACE_IS})`);
    }
    for (const id of all("data-show")) if (!id.trim()) errors.push(`${where}: data-show names the id of the part it shows`);
    // A date (ABI 2.9): <time datetime="{{when}}" data-format="day-month">, its words the host's.
    const formats = all("data-format");
    if (formats.length && tag.name !== "time") errors.push(`${where}: data-format goes on a <time>, with the date in the datetime attribute (<time datetime="{{when}}" data-format="day-month">)`);
    if (tag.name === "time" && (formats.length || all("datetime").length)) {
      for (const f of formats) if (!isDateFormat(f)) errors.push(`${where}: data-format="${f}" is one of ${Object.keys(DATE_FORMATS).join(", ")}`);
      if (!formats.length) errors.push(`${where}: a <time> with a datetime says how it's written: data-format="day-month" (one of ${Object.keys(DATE_FORMATS).join(", ")})`);
      if (!all("datetime").length) errors.push(`${where}: a <time> with a data-format holds its date in datetime ("2026-12-27", or an instant "2026-12-27T17:00:00Z")`);
      for (const d of all("datetime")) if (!/\{\{/.test(d) && !isDateValue(d)) errors.push(`${where}: datetime="${d}" is a date ("2026-12-27") or an instant ("2026-12-27T17:00:00Z")`);
    }
  }
  return { errors: [...new Set(errors)], runs: [...runs], opens };
}

const UNESC: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
/** An attribute's value as written, read: its character references taken for what they stand for. */
const unescapeHtml = (s: string) =>
  s.replace(/&(amp|lt|gt|quot|apos|#\d{1,7}|#x[0-9a-fA-F]{1,6});/g, (whole, ref: string) => {
    if (ref[0] !== "#") return UNESC[ref];
    const code = ref[1] === "x" ? Number.parseInt(ref.slice(2), 16) : Number(ref.slice(1));
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole;
  });
/** A short, stable mark of a text (FNV-1a): a tap's id says which tap, and that it is still the same one. */
const mark = (s: string) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, "0");
};

/**
 * The taps of a filled view (hewn #266): each element the layout marked with `data-run`, `data-open` or `data-show`
 * becomes a tap in the view's table, and the markup keeps only its id (`data-tap`). So what a tap does is fixed when
 * the host fills the layout, and the page that shows it can send nothing but an id.
 *
 * A view holds TAPS_MAX taps. A part past that keeps its place in the markup and takes no tap (`past` counts them):
 * a list that grew long on its owner's data still draws. So does a row whose data gives a place that isn't one
 * (`data-open="ui#{{id}}"` with a space in the id): that target is drawn and takes no tap (`lost` says which). So does
 * a `data-show` whose id the data left empty (`blank` counts them).
 */
function tapsOf(html: string): { html: string; taps: OwnTap[]; past: number; lost: string[]; blank: number } {
  const taps: OwnTap[] = [];
  const lost: string[] = [];
  let blank = 0;
  let past = 0;
  let out = "";
  let at = 0;
  for (const tag of startTags(html)) {
    const get = (name: string) => tag.attrs.find((a) => a.name === name);
    const kinds = TAP_KINDS.filter((k) => get(k));
    const own = tag.attrs.filter((a) => a.name === "data-input" || a.name === "data-tap" || (TAP_KINDS as readonly string[]).includes(a.name));
    if (!own.length) continue;
    let tap: OwnTap | undefined;
    if (kinds.length === 1) {
      const value = unescapeHtml(get(kinds[0])!.value);
      if (kinds[0] === "data-run" && OP_KEY.test(value)) {
        let input: unknown;
        try {
          input = JSON.parse(unescapeHtml(get("data-input")?.value ?? "{}"));
        } catch {
          throw new Error(`the input of a tap on ${value} isn't JSON once filled`);
        }
        if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error(`the input of a tap on ${value} isn't a JSON object once filled`);
        tap = { id: "", run: value, input: input as Record<string, unknown> };
      } else if (kinds[0] === "data-open") {
        if (OPEN_AT.test(value)) tap = { id: "", open: value };
        else lost.push(value.slice(0, 60));
      }
      else if (kinds[0] === "data-show") {
        // An id the data left empty shows nothing: drawn, no tap, and the check says so.
        if (value.trim()) tap = { id: "", show: value.trim() };
        else blank++;
      }
    }
    if (tap && taps.length === TAPS_MAX) (tap = undefined), past++;
    if (tap) {
      const { id: _, ...what } = tap;
      tap.id = `${taps.length}.${mark(JSON.stringify(what))}`;
      taps.push(tap);
    }
    // Its own attributes go; a tap's id stands where the first of them stood.
    own.forEach((a, n) => {
      out += html.slice(at, a.start) + (n === 0 && tap ? `data-tap="${tap.id}"` : "");
      at = a.end;
    });
  }
  return { html: out + html.slice(at), taps, past, lost, blank };
}

/** A template's sections (`{{#…}}`, `{{^…}}`, `{{/…}}`), each taken for a space: every attribute one could keep is there. */
const sectionsKept = (template: string) => template.replace(/\{\{[#^/]\s*[\w.]+\s*\}\}/g, " ");

/**
 * A template is read once for where its `{{…}}` stand (`placementErrors`) and once for its taps (`startTags`), by the
 * same rules. This holds them to it, for a template the first reader passed: were they to differ on a tag, a value
 * could stand in a tap's input for one reader and in some other attribute for the other, and be filled in as text
 * where it had to be JSON, so data could add keys of its own to an operation's input. Empty when they agree.
 *
 * - The tags and their attributes' names are the same, in order.
 * - Every value in a `data-input` that the taps' reader sees carries the mark that fills it in as JSON.
 */
function readTwoWays(read: { prepared: string; read: string[] }, where: string): string[] {
  const tags = startTags(sectionsKept(read.prepared));
  const again = tags.flatMap((tag) => [`<${tag.name}`, ...tag.attrs.map((a) => a.name)]);
  const at = again.length === read.read.length ? again.findIndex((n, k) => n !== read.read[k]) : Math.min(again.length, read.read.length);
  const unmarked = tags.some((tag) => tag.attrs.some((a) => a.name === "data-input" && new RegExp(`\\{\\{(?!${AS_JSON})`).test(a.value)));
  if (at < 0 && !unmarked) return [];
  const near = at < 0 ? "a data-input" : [...again.slice(Math.max(0, at - 1), at + 1), ...read.read.slice(at, at + 1)].join(" ").slice(0, 80);
  return [`${where}: a tag can be read two ways (near ${near}): write each attribute as name="value", with a space before it`];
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
  const runs = new Set<string>();
  let opens = false;
  for (const t of sized) {
    const size = /\bdata-size\s*=\s*"([^"]*)"/.exec(t.attrs)?.[1];
    if (!size || !(WIDGET_SIZES as readonly string[]).includes(size)) {
      errors.push(`${name}: a <template> needs data-size="${WIDGET_SIZES.join("|")}"`);
      continue;
    }
    if (templates[size as WidgetSize] !== undefined) errors.push(`${name}: two templates for ${size}`);
    const read = placementErrors(t.inside, `${name} (${size})`);
    const taps = tapErrors(t.inside, `${name} (${size})`);
    templates[size as WidgetSize] = read.prepared;
    errors.push(...read.errors, ...taps.errors);
    if (!read.errors.length) errors.push(...readTwoWays(read, `${name} (${size})`));
    taps.runs.forEach((r) => runs.add(r));
    opens ||= taps.opens;
    try {
      fillLayout(read.prepared, {});
    } catch (e) {
      errors.push(`${name} (${size}): ${(e as Error).message}`);
    }
  }
  for (const s of offered) if (templates[s as WidgetSize] === undefined) errors.push(`${name} has no <template data-size="${s}">, a size the widget offers`);
  return errors.length ? { errors } : { layout: { css, templates, ...(runs.size ? { runs: [...runs] } : {}), ...(opens ? { opens } : {}) }, errors };
}

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
/** A value as text, safe in text and in a quoted attribute value. */
export const escapeHtml = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);

/** A number as a `style` attribute may take it from the data: digits, nothing a rule could be made of. */
const asNumber = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? String(v) : typeof v === "string" && /^-?\d{1,12}(\.\d{1,6})?$/.test(v) ? v : "");

/**
 * Fill a template with data, in the cut-down Mustache the spec describes (WidgetData): `{{name}}` is the value as
 * escaped text, `{{#name}}…{{/name}}` repeats for a list or shows for a value that's set, `{{^name}}…{{/name}}` shows
 * for one that's empty, `{{.}}` is the current item. An object or a list where text belongs leaves nothing. Where
 * parseLayout marked a value, it isn't text: in a `style` attribute only a number is filled in, and in a tap's
 * `data-input` the value goes in as JSON.
 *
 * The work is bounded whatever the data: it stops with an error once the result passes `max` characters or the fill
 * has taken FILL_STEPS steps, and sections nest SECTIONS_DEEP deep at most. This runs in Hewn's own process.
 */
export function fillLayout(template: string, data: unknown, max = OWN_MAX, counted?: { images: string[] }): string {
  const tokens = template.split(/(\{\{[#^/\uE000\uE001\uE002]?\s*[\w.]+\s*\}\})/);
  let i = 0;
  let size = 0;
  let images = 0;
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
      const m = /^\{\{([#^/\uE000\uE001\uE002]?)\s*([\w.]+)\s*\}\}$/.exec(t);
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
      if (!kind || kind === AS_NUMBER || kind === AS_JSON || kind === AS_IMAGE) {
        if (!emit) continue;
        // An image in an <img>'s src: escaped as any value, counted against its own allowance, not the markup's (2.9).
        // Anything else there fills in as before, as markup.
        if (counted && kind === AS_IMAGE && typeof v === "string" && DATA_IMAGE.test(v)) {
          const image = escapeHtml(v);
          if ((images += image.length) > OWN_IMAGES_MAX) throw new Error(`its images are over ${OWN_IMAGES_MAX / 1000} KB`);
          counted.images.push(image);
          out += image;
          continue;
        }
        // In a tap's input: the value as JSON (a text is a quoted string, a missing one is null), then escaped as any value.
        if (kind === AS_JSON) out += add(escapeHtml(JSON.stringify(v ?? null) ?? "null"));
        else if (kind === AS_NUMBER) out += add(asNumber(v));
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
export function ownViews(layout: Layout, data: unknown, offered: readonly string[], local: Local = DEFAULT_LOCAL, images = false): OwnWidgetOutput {
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("a widget with a layout returns an object: the data its layout is filled with");
  const t = (data as { text?: unknown }).text;
  if (t !== undefined && (typeof t !== "string" || t.length > OWN_TEXT_MAX)) throw new Error(`"text" is a string of at most ${OWN_TEXT_MAX} characters`);
  if (layout.css.length > OWN_MAX) throw new Error(`its CSS is over ${OWN_MAX / 1000} KB`);
  const out: OwnWidgetOutput = {};
  for (const s of offered as WidgetSize[]) {
    const template = layout.templates[s];
    if (template === undefined) continue;
    let filled: ReturnType<typeof tapsOf>;
    // Images count apart only for a tool on ABI 2.9 or later (`images`): on 2.8 they are markup, as a 2.8 host counts them.
    const counted = images ? { images: [] as string[] } : undefined;
    try {
      filled = tapsOf(fillLayout(template, data, OWN_MAX, counted).trim());
      // What a tap does is the layout's own: an operation its file names, the screen only if its file opens it.
      for (const tap of filled.taps) {
        if ("run" in tap && !layout.runs?.includes(tap.run)) throw new Error(`a tap runs ${tap.run}, which the layout doesn't name`);
        if ("open" in tap && !layout.opens) throw new Error("a tap opens the tool's screen, which the layout doesn't");
      }
    } catch (e) {
      throw new Error(`filled at ${s}, ${(e as Error).message}`);
    }
    // Its dates in words, the owner's (ABI 2.9): what an app that can't run Hewn's script shows, and what's read out.
    let html: string;
    try {
      html = writeDates(filled.html, local);
    } catch (e) {
      throw new Error(`filled at ${s}, ${(e as Error).message}`);
    }
    // The images in it count apart (OWN_IMAGES_MAX, checked as it's filled).
    if (html.length - (counted ? imagesIn(html, counted.images) : 0) > OWN_MAX) throw new Error(`filled at ${s}, its markup is over ${OWN_MAX / 1000} KB`);
    const dated = /<time\b/i.test(html);
    out[s] = { template: "own", html, css: layout.css, ...(typeof t === "string" ? { text: t } : {}), ...(filled.taps.length ? { taps: filled.taps } : {}), ...(dated ? { timeZone: local.timeZone, locale: local.locale } : {}) };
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

/**
 * Tap targets that take no tap when a layout is filled with this data, which the check says while the tool's own
 * data shows it: on Home they are drawn and nothing happens on a tap. Empty when none; else lines a builder can act
 * on per size. A size that can't be filled is `ownViews`' to report.
 *
 * - More taps than a view takes (TAPS_MAX): the ones past it.
 * - A place from the data that isn't one (`data-open="ui#{{id}}"`): that row's tap.
 */
export function tapsPast(layout: Layout, data: unknown, offered: readonly string[]): string[] {
  const out: string[] = [];
  for (const s of offered as WidgetSize[]) {
    const template = layout.templates[s];
    if (template === undefined) continue;
    let read: ReturnType<typeof tapsOf>;
    try {
      read = tapsOf(fillLayout(template, data).trim());
    } catch {
      continue;
    }
    if (read.past) out.push(`at ${s}, it has ${TAPS_MAX + read.past} tap targets: a size takes ${TAPS_MAX}, and the ones past that take no tap. Show fewer rows at this size`);
    for (const place of new Set(read.lost)) out.push(`at ${s}, a tap opens "${place}" once filled, which is no place, so it takes no tap: ${PLACE_IS}`);
    if (read.blank) out.push(`at ${s}, a tap shows a part whose id is empty once filled, so it takes no tap: give that part an id the data always fills`);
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
    errors.push(...read.errors.map((e) => `widget ${w.name}: ${e}`));
    if (!read.layout) continue;
    // A tap runs one of this tool's own operations, and opens the tool's screen only if it has one.
    const missing = (read.layout.runs ?? []).filter((r) => !manifest.operations.some((o) => opKey(o.name, o.version) === r));
    for (const r of missing) errors.push(`widget ${w.name}: ${w.layout} has a tap on ${r}, an operation ${manifest.id} doesn't have`);
    const noScreen = !!read.layout.opens && !manifest.ui?.available;
    if (noScreen) errors.push(`widget ${w.name}: ${w.layout} has a tap that opens the tool's screen (data-open), and ${manifest.id} has none`);
    // A date the host writes out (<time data-format>) came in ABI 2.9.
    const dates = /\sdata-format\s*=/i.test(fileText(file)) && !abiAtLeast(manifest, "2.9");
    if (dates) errors.push(`widget ${w.name}: ${w.layout} has a <time> with data-format, which needs "abi": "2.9" or later in app.json`);
    if (!missing.length && !noScreen && !dates) layouts.set(w.name, read.layout);
  }
  return { layouts, errors };
}
