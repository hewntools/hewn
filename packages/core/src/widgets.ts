// SPDX-License-Identifier: AGPL-3.0-or-later
// Widgets (ABI 2.3): a capability's data snapshot plus a layout, drawn by the platform on Home
// and in agent chats. A widget names a read operation; the operation returns a view model for one
// of the platform's templates. Capability code never ships widget HTML.
// The manifest side (WidgetManifest, sizes, rules) lives in manifest.ts.
import { type CapabilityManifest, compileSchema, type JSONSchema, opKey, schemaErrors } from "./manifest.ts";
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

const SIZES = ["small", "medium", "large"] as const;

/** The view to draw at a size: the output itself, or its view for that size (else the nearest one). */
export function viewFor(output: WidgetOutput, size: string): WidgetView {
  if ("template" in output) return output as WidgetView;
  const per = output as Partial<Record<(typeof SIZES)[number], WidgetView>>;
  const order = size === "large" ? ["large", "medium", "small"] : size === "small" ? ["small", "medium", "large"] : ["medium", "large", "small"];
  return per[order.find((s) => per[s as (typeof SIZES)[number]]) as (typeof SIZES)[number]]!;
}

/** Why a value is not something the platform can draw (empty: it is): a view, or views per size. */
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
  if (t === "own") return ownViewErrors(value as Record<string, unknown>); // PROTOTYPE (hewn #249)
  if (typeof t !== "string" || !(WIDGET_TEMPLATES as readonly string[]).includes(t)) return [`"template" must be one of ${WIDGET_TEMPLATES.join(", ")}`];
  const check = compileSchema(TEMPLATE_SCHEMAS[t as WidgetTemplate]);
  if (check(value)) {
    const v = value as WidgetView;
    if (v.template === "chart" && v.series.some((s) => s.values.length !== v.labels.length)) return ["chart: every series needs one value per label"];
    return [];
  }
  return schemaErrors(check).map((e) => `${t}: ${e}`);
}

// ---------- PROTOTYPE (hewn #249), not for merging: a view the tool draws itself ----------

const OP = /^[a-z][a-z0-9_]*@[0-9]+$/;
/** The prototype's limits: 24 KB of markup and of CSS a size, 24 taps. */
const OWN_MAX = 24_000;

function ownViewErrors(v: Record<string, unknown>): string[] {
  const out: string[] = [];
  if (typeof v.html !== "string" || !v.html.length || v.html.length > OWN_MAX) out.push(`own: "html" is a string of at most ${OWN_MAX} characters`);
  if (v.css !== undefined && (typeof v.css !== "string" || v.css.length > OWN_MAX)) out.push(`own: "css" is a string of at most ${OWN_MAX} characters`);
  if (v.text !== undefined && (typeof v.text !== "string" || v.text.length > 2000)) out.push('own: "text" is a string of at most 2000 characters');
  const taps = (v.taps ?? {}) as Record<string, Record<string, unknown>>;
  if (typeof taps !== "object" || Array.isArray(taps) || Object.keys(taps).length > 24) out.push('own: "taps" is an object of at most 24 taps');
  else
    for (const [id, t] of Object.entries(taps)) {
      const run = typeof t?.run === "string" && OP.test(t.run) && (t.input === undefined || (typeof t.input === "object" && t.input !== null && !Array.isArray(t.input)));
      const open = typeof t?.open === "string" && /^ui(#[A-Za-z0-9_-]+)?$/.test(t.open);
      if (!/^[A-Za-z0-9_-]{1,40}$/.test(id) || run === open) out.push(`own: tap ${id} is { run: "op@N", input? } or { open: "ui#place" }`);
    }
  if (v.declares !== undefined && !(Array.isArray(v.declares) && v.declares.every((d) => typeof d === "string" && OP.test(d)))) out.push('own: "declares" lists operations as "op@N"');
  return out;
}

/** The operations a view's taps may run: what `taps` names (way A) and what the layout file names (way B). */
export const ownOperations = (v: { taps?: Record<string, { run?: string; open?: string }>; declares?: string[] }) => new Set([...Object.values(v.taps ?? {}).flatMap((t) => (t.run ? [t.run] : [])), ...(v.declares ?? [])]);

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escapeHtml = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);

/**
 * Way B's filler: the Mustache every builder knows, cut down to what can't turn data into markup. `{{name}}` is
 * the value as text (escaped for text and for a quoted attribute), `{{#name}}…{{/name}}` repeats for a list or
 * shows for a truthy value, `{{^name}}…{{/name}}` shows for an empty one, `{{.}}` is the item itself. There is
 * no unescaped form, no partial and no code.
 */
export function fillLayout(layout: string, data: unknown): string {
  const tokens = layout.split(/(\{\{[#^/]?\s*[\w.]+\s*\}\})/);
  let i = 0;
  const lookup = (stack: unknown[], name: string): unknown => {
    if (name === ".") return stack[stack.length - 1];
    const [first, ...rest] = name.split(".");
    let v: unknown;
    for (let d = stack.length - 1; d >= 0; d--) {
      const c = stack[d] as Record<string, unknown> | null;
      if (c && typeof c === "object" && first in c) {
        v = c[first];
        break;
      }
    }
    for (const k of rest) v = (v as Record<string, unknown> | undefined)?.[k];
    return v;
  };
  const run = (stack: unknown[], emit: boolean, until?: string): string => {
    let out = "";
    while (i < tokens.length) {
      const t = tokens[i++];
      const m = /^\{\{([#^/]?)\s*([\w.]+)\s*\}\}$/.exec(t);
      if (!m) {
        if (emit) out += t;
        continue;
      }
      const [, kind, name] = m;
      if (kind === "/") {
        if (name !== until) throw new Error(`layout: {{/${name}}} closes nothing`);
        return out;
      }
      if (!kind) {
        const v = emit ? lookup(stack, name) : undefined;
        if (emit && (typeof v === "string" || typeof v === "number" || typeof v === "boolean")) out += escapeHtml(v);
        continue;
      }
      const v = emit ? lookup(stack, name) : undefined;
      const start = i;
      if (kind === "#") {
        const items = Array.isArray(v) ? v : v ? [v] : [];
        if (!items.length) run(stack, false, name);
        for (const item of items) {
          i = start;
          out += run([...stack, item], emit, name);
        }
      } else out += run(stack, emit && (!v || (Array.isArray(v) && !v.length)), name);
    }
    if (until) throw new Error(`layout: {{#${until}}} is never closed`);
    return out;
  };
  return run([data], true);
}

/**
 * Way B: a layout file (`<style>` once, then `<template data-size="small|medium|large">` each) and the operation's
 * data become a view per size. The operations a tap may run are read from the file, never from the data, and a
 * `{{…}}` inside `data-run` or `data-open` is refused.
 */
export function layoutViews(file: string, data: unknown): Record<string, unknown> {
  const css = [...file.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join("\n");
  if (/\{\{/.test(css)) throw new Error("layout: the CSS takes no data");
  const fixed = [...file.matchAll(/data-(run|open)="([^"]*)"/g)];
  if (fixed.some((m) => /\{\{/.test(m[2]))) throw new Error("layout: data-run and data-open are written in the layout, not filled from data");
  const declares = [...new Set(fixed.filter((m) => m[1] === "run").map((m) => m[2]))];
  const text = typeof (data as { text?: unknown } | null)?.text === "string" ? (data as { text: string }).text : undefined;
  const out: Record<string, unknown> = {};
  for (const m of file.matchAll(/<template data-size="(small|medium|large)">([\s\S]*?)<\/template>/g)) out[m[1]] = { template: "own", html: fillLayout(m[2], data), css, declares, ...(text ? { text } : {}) };
  if (!Object.keys(out).length) throw new Error('layout: no <template data-size="…"> in the file');
  return out;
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
  const protectedFiles = (f: Files) => Object.keys(f).filter((p) => p.startsWith("migrations/") || p.startsWith("ui/")).sort();
  const before = protectedFiles(base.files), after = protectedFiles(next.files);
  for (const p of new Set([...before, ...after])) if (!sameBytes(base.files[p], next.files[p])) out.push(`${p} ${!base.files[p] ? "added" : !next.files[p] ? "removed" : "changed"} (a widgets build leaves data and UI alone)`);
  return out;
}

/** A plain-text rendering of a view model: what clients without MCP Apps (and logs) show. */
export function viewText(title: string, output: WidgetOutput, size = "medium"): string {
  const v = viewFor(output, size);
  const cap = (s?: string) => (s ? `\n${s}` : "");
  switch (v.template) {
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
    case "own": // PROTOTYPE (hewn #249): the tool's own words, else its markup with the tags taken out
      return `${title}\n${v.text ?? v.html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim()}`;
  }
}
