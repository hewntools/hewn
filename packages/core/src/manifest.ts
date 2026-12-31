// SPDX-License-Identifier: AGPL-3.0-or-later
import { Validator } from "@cfworker/json-schema";

// The contract's types and constants live in the spec (Apache-2.0); the checks below are the host's.
import { RUNTIME_PROFILES, WIDGET_SIZES, MODEL_TIERS, MODEL_PROVIDERS, HEALTH_STATUSES, CONNECT_OUTPUT, HEALTH_OUTPUT, SAMPLE_COUNT_OUTPUT, SAMPLE_REMOVE_OUTPUT, SIDE_EFFECTS, SECRET_SUGGESTIONS } from "@hewntools/spec/manifest.ts";
import type { RuntimeProfile, JSONSchema, SideEffect, OperationManifest, AppManifest, AppSource, AppRequirement, WidgetSize, WidgetManifest, ModelTier, ModelProvider, ModelRequirement, SecretStep, SecretSuggestion, SecretRequirement } from "@hewntools/spec/manifest.ts";
export { RUNTIME_PROFILES, WIDGET_SIZES, MODEL_TIERS, MODEL_PROVIDERS, HEALTH_STATUSES, CONNECT_OUTPUT, HEALTH_OUTPUT, SIDE_EFFECTS, SECRET_SUGGESTIONS };
export type { RuntimeProfile, JSONSchema, SideEffect, OperationManifest, AppManifest, AppSource, AppRequirement, WidgetSize, WidgetManifest, ModelTier, ModelProvider, ModelRequirement, SecretStep, SecretSuggestion, SecretRequirement };
import { BOTH_FIELDS, requiredApps } from "./manifest-names.ts";
/** Hewn's own names for the manifest's types (the spec's old names are deprecated; these aren't public). */
export type CapabilityManifest = AppManifest;
export type ToolSource = AppSource;

/** The grant a model requirement becomes: "model:standard" or "model:anthropic/claude-sonnet-5-5". */
export const modelGrant = (r: ModelRequirement) => `model:${r.model ?? r.tier}`;

import { ABI, DEFAULT_ABI } from "@hewntools/spec/abi.ts";
import { MANIFEST_SCHEMA } from "@hewntools/spec/schemas.ts";
export { ABI, DEFAULT_ABI };

/** Manifest features added after 2.0, each with the minor that introduced it. */
export interface AbiFeature {
  name: string;
  since: string;
  used: (m: CapabilityManifest) => boolean;
}
export const ABI_FEATURES: AbiFeature[] = [
  // "app", the default's name (2.9), is a name, not the 2.1 feature (see abiErrors).
  // "app" exempt as the default's new name (manifest-names.ts). REMOVED IN 0.6.0: the `m.kind !== "app"` part; the line stays.
  { name: '"kind"', since: "2.1", used: (m) => m.kind !== undefined && m.kind !== "app" },
  { name: "deprecated operations", since: "2.1", used: (m) => m.operations.some((o) => o.deprecated !== undefined) },
  { name: '"config"', since: "2.1", used: (m) => m.config !== undefined || (m.requires?.hosts ?? []).some((h) => h.startsWith("config:")) },
  { name: '"requires.model"', since: "2.2", used: (m) => m.requires?.model !== undefined },
  { name: '"widgets"', since: "2.3", used: (m) => m.widgets !== undefined },
  { name: '"saturation"', since: "2.4", used: (m) => m.saturation !== undefined },
  { name: '"source"', since: "2.5", used: (m) => m.source !== undefined },
  // REMOVED IN 0.6.0: requiredApps(m) becomes m.requires?.apps ?? [] (manifest-names.ts); the line stays.
  { name: '"hub" and "minVersion" in requires.apps', since: "2.5", used: (m) => requiredApps(m).some((c) => c.hub !== undefined || c.minVersion !== undefined) },
  { name: '"suggested" in config', since: "2.6", used: (m) => (m.config ?? []).some((c) => c.suggested !== undefined) },
  { name: '"license"', since: "2.7", used: (m) => m.license !== undefined },
  { name: 'a widget\'s "layout"', since: "2.8", used: (m) => (m.widgets ?? []).some((w) => w.layout !== undefined) },
  { name: 'the widget size "strip"', since: "2.8", used: (m) => (m.widgets ?? []).some((w) => w.sizes.includes("strip")) },
  // REMOVED IN 0.6.0: requiredApps(m) becomes m.requires?.apps ?? [] (manifest-names.ts); the line stays.
  { name: '"optional" in requires.apps', since: "2.9", used: (m) => requiredApps(m).some((c) => c.optional !== undefined) },
  { name: '"steps" in requires.secrets', since: "2.9", used: (m) => (m.requires?.secrets ?? []).some((s) => s.steps !== undefined) },
  { name: '"afterSave" in requires.secrets', since: "2.9", used: (m) => (m.requires?.secrets ?? []).some((s) => s.afterSave !== undefined) },
  { name: '"link"', since: "2.9", used: (m) => m.link !== undefined },
  { name: '"label", "optional", "operations" or "signIn" in requires.secrets', since: "2.9", used: (m) => (m.requires?.secrets ?? []).some((s) => s.label !== undefined || s.optional !== undefined || s.operations !== undefined || s.signIn !== undefined) },
  { name: 'the step suggestion "sign_in_code"', since: "2.9", used: (m) => (m.requires?.secrets ?? []).some((s) => (s.steps ?? []).some((x) => x.suggest === "sign_in_code")) },
  { name: 'an operation\'s "hitl"', since: "2.9", used: (m) => m.operations.some((o) => o.hitl !== undefined) },
  { name: 'an operation\'s "confirm"', since: "2.9", used: (m) => m.operations.some((o) => o.confirm !== undefined) },
  { name: '"sampleData"', since: "2.9", used: (m) => m.sampleData !== undefined },
];

/** ctx members added after 2.0, each exposed only to code whose manifest declares at least `since`. */
export const ABI_CTX: { name: string; since: string }[] = [{ name: "model", since: "2.2" }, { name: "sample", since: "2.9" }];
/** Whether a manifest's declared ABI reaches `since` (its code may use what arrived then). */
export const abiAtLeast = (m: CapabilityManifest, since: string) => !abiBelow(abiOf(m), since);

export const connectOperation = (m: CapabilityManifest) => (isConnection(m) ? m.operations.filter((o) => o.name === "connect").sort((a, b) => b.version - a.version)[0] : undefined);

/**
 * The secrets a connection's sign-in step fills, by name: those marked `signIn` (ABI 2.9), or, when none is marked, every
 * secret of a connection with a sign-in step (as before 2.9). The rest are pasted.
 */
export function signInSecrets(m: CapabilityManifest): Set<string> {
  if (!connectOperation(m)) return new Set();
  const secrets = m.requires?.secrets ?? [];
  const marked = secrets.filter((s) => s.signIn);
  return new Set((marked.length ? marked : secrets).map((s) => s.name));
}

/**
 * Whether an operation of a connection is given a secret, and may update it (ABI 2.9 `operations`): one the secret
 * names, or the sign-in step; every operation when it names none.
 */
export const secretFor = (m: CapabilityManifest, s: SecretRequirement, op: { name: string; version: number }) => !s.operations || s.operations.includes(opKey(op.name, op.version)) || (isConnection(m) && op.name === "connect");

const parseAbi = (v: string) => {
  const m = /^(\d+)\.(\d+)$/.exec(v);
  return m ? { major: Number(m[1]), minor: Number(m[2]) } : undefined;
};
export const abiBelow = (a: string, b: string) => {
  const x = parseAbi(a)!, y = parseAbi(b)!;
  return x.major < y.major || (x.major === y.major && x.minor < y.minor);
};
export const abiOf = (m: CapabilityManifest): string => m.abi ?? DEFAULT_ABI;

/** Why this Hewn can't run a capability that needs `needs`, or undefined if it can. */
export function abiUnsupported(needs: string, has: string = ABI): string | undefined {
  const n = parseAbi(needs), h = parseAbi(has)!;
  if (!n) return `abi '${needs}' is not a version (expected major.minor, e.g. "${has}")`;
  if (n.major !== h.major || n.minor > h.minor) return `needs Hewn ABI ${needs}; this Hewn has ${has}`;
  return undefined;
}

/**
 * ABI errors for a manifest: a version this Hewn lacks, or a feature newer than the declared version. The app names of
 * 2.9 (app.json, requires.apps, the kind "app") are names, not features: a host before 2.9 reads neither, whatever the
 * manifest declares, so they need no "abi" of their own, and an app moved to them keeps the ABI it runs with.
 */
export function abiErrors(m: CapabilityManifest, has: string = ABI, features: AbiFeature[] = ABI_FEATURES): string[] {
  const declared = abiOf(m);
  const unsupported = abiUnsupported(declared, has);
  if (unsupported) return [unsupported];
  return features
    .filter((f) => f.used(m) && abiBelow(declared, f.since))
    .map((f) => `${f.name} needs ABI ${f.since}, but the manifest declares ${declared}${m.abi === undefined ? " (no \"abi\")" : ""}: set "abi": "${f.since}"`);
}

export const opKey = (name: string, version: number) => `${name}@${version}`;

/** Characters that would change how a line reads without showing: bidi controls, zero-width marks, C0 and DEL. */
const HIDDEN_CHARS = /[\u202a-\u202e\u2066-\u2069\u200b-\u200f\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/**
 * One line of a call's input for the confirm words in Hewn: its words on one line, without characters that hide or reorder
 * text, cut to `max` characters (whole characters: never half of a surrogate pair).
 */
const oneLine = (v: unknown, max: number) => {
  const s = (typeof v === "string" ? v : v === undefined ? "" : (JSON.stringify(v) ?? "")).replace(HIDDEN_CHARS, "").replace(/\s+/g, " ").trim();
  const chars = Array.from(s);
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : s;
};

/**
 * The confirm words in Hewn for a waiting call (ABI 2.9 `confirm`): its title, summary and action word, each `{name}` filled with the
 * input's own value of that name on one line. `{name|words}` takes the words instead when the value is missing or an id (a
 * number, or a UUID): "Delete {kid|a kid}?" is "Delete Ada?" or "Delete a kid?", never "Delete 3?". Without `confirm`: the
 * operation's name as a question ("Post issue?"), and Run as the action word (which Hewn doesn't show).
 */
const ID_LIKE = /^(\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
export function confirmWords(op: OperationManifest, input: unknown): { title: string; summary: string | null; action: string } {
  const values = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  // The input's own properties only: {constructor} or {toString} isn't one inherited from Object.
  const fill = (text: string, max: number) =>
    oneLine(
      text.replace(/\{([^{}|]*)(?:\|([^{}]*))?\}/g, (_, name: string, instead?: string) => {
        const value = oneLine(Object.hasOwn(values, name) && values[name] !== null ? values[name] : undefined, 80);
        return instead !== undefined && (!value || ID_LIKE.test(value)) ? instead : value;
      }),
      max,
    );
  const words = op.name.replace(/_/g, " ");
  return {
    title: fill(op.confirm?.title ?? `${words[0].toUpperCase()}${words.slice(1)}?`, 120),
    summary: op.confirm?.summary ? fill(op.confirm.summary, 160) : null,
    action: fill(op.confirm?.action ?? "Run", 30),
  };
}

/**
 * The platform's own fields, set from its record whatever a builder wrote: `source` (where an
 * installed tool came from; ABI 2.5, so the declared `abi` is raised to it) and, until the hub
 * resolves them, no `hub` or `minVersion` in `requires.apps` (or `requires.capabilities`, its old name). Returns a copy,
 * under the names it was written with.
 */
export function stampSource(m: CapabilityManifest, source: ToolSource | null): CapabilityManifest {
  const out: CapabilityManifest = structuredClone(m);
  if (source) {
    out.source = source;
    if (abiBelow(abiOf(out), "2.5")) out.abi = "2.5";
  } else delete out.source;
  // REMOVED IN 0.6.0: requiredApps(m) becomes m.requires?.apps ?? [] (manifest-names.ts); the line stays.
  for (const c of requiredApps(out)) {
    delete c.hub;
    delete c.minVersion;
  }
  return out;
}

/**
 * Where an installed tool came from, in words, the same everywhere (a build's log, Activity, Info):
 * "from Official Tools", "from example.com" (a link), "from a file". `long` (Info's pill) adds what
 * it was: "from a file · Plant Log v7", "from a link · example.com", "from Official Tools".
 * (`from: "hub"` is the ABI's value for Official Tools; the word isn't shown.)
 */
export function sourceWords(s: ToolSource, long = false): string {
  if (long && s.from === "link") return `from a link · ${s.host ?? "unknown"}`;
  const where = s.from === "hub" ? "from Official Apps" : s.from === "link" ? `from ${s.host ?? "a link"}` : "from a file";
  // "Official" is in the name already: nothing to add.
  return long && s.from !== "hub" ? `${where} · ${s.name ?? s.id} v${s.version}` : where;
}

/** A compiled JSON Schema check. `errors` holds the last failure's messages. */
export interface SchemaCheck {
  (value: unknown): boolean;
  errors: string[];
}

// Keywords that only wrap other results; their own message adds nothing.
const WRAPPERS = new Set(["properties", "items", "prefixItems", "allOf", "anyOf", "oneOf", "$ref", "dependentSchemas", "if", "then", "else", "unevaluatedProperties", "contains", "false"]);
const cache = new Map<string, Validator>();
/** Where in the value, as a path of its keys as they are (the validator writes a JSON pointer: "/" as "~1", "~" as "~0", others %-encoded). */
const where = (loc: string) =>
  loc
    .replace(/^#/, "")
    .split("/")
    .map((k) => {
      try {
        return decodeURIComponent(k).replaceAll("~1", "/").replaceAll("~0", "~");
      } catch {
        return k;
      }
    })
    .join("/") || "$";

/** Readable leaf errors. cfworker reports a declared property that failed its own schema as
 *  "additional" too; those are dropped (the property's own error says what's wrong). */
function messages(errors: { keyword: string; instanceLocation: string; error: string }[]): string[] {
  const failedAt = new Set(errors.filter((e) => !WRAPPERS.has(e.keyword) && e.keyword !== "additionalProperties").map((e) => e.instanceLocation));
  const out: string[] = [];
  for (const e of errors) {
    if (e.keyword === "additionalProperties") {
      const name = /Property "(.*)" does not match/.exec(e.error)?.[1];
      if (name !== undefined && !failedAt.has(`${e.instanceLocation}/${name}`)) out.push(`${where(e.instanceLocation)} unexpected property "${name}"`);
    } else if (!WRAPPERS.has(e.keyword)) out.push(`${where(e.instanceLocation)} ${e.error}`);
  }
  return out.length ? out : errors.map((e) => `${where(e.instanceLocation)} ${e.error}`);
}

/** Compile a schema (Workers-safe: no eval). Cached by schema text. */
export function compileSchema(schema: JSONSchema): SchemaCheck {
  const key = JSON.stringify(schema);
  let v = cache.get(key);
  if (!v) cache.set(key, (v = new Validator(schema as any, "2020-12", false)));
  const validator = v;
  const check = ((value: unknown) => {
    const r = validator.validate(value);
    check.errors = r.valid ? [] : messages(r.errors);
    return r.valid;
  }) as SchemaCheck;
  check.errors = [];
  return check;
}

export function schemaErrors(check: SchemaCheck): string[] {
  return check.errors;
}

const validateManifestShape = compileSchema(MANIFEST_SCHEMA);

/** What's wrong with a manifest as written (either name: see manifest-names.ts), or nothing. */
export function validateManifest(m: unknown, expectedId: string): string[] {
  // Both names of one field: the schema takes each, so say it first, in words (REMOVED IN 0.6.0, manifest-names.ts).
  const req = (m as { requires?: unknown } | null)?.requires;
  if (req && typeof req === "object" && "apps" in req && "capabilities" in req) return [BOTH_FIELDS];
  // A config entry has no default (Hewn never fills a setting in): say what it has instead.
  if (!validateManifestShape(m)) return schemaErrors(validateManifestShape).map((e) => `manifest ${/^\/config\/\d+ unexpected property "default"$/.test(e) ? `${e}: use "suggested" (prefilled in the setup form; the owner confirms it)` : e}`);
  const manifest = m as CapabilityManifest;
  const errors: string[] = [];
  // Secrets are never suggested: the owner pastes each one.
  // (From 2.6: an older manifest's secrets could carry extra properties, and still may.)
  if (abiAtLeast(manifest, "2.6")) for (const s of manifest.requires?.secrets ?? []) if ("suggested" in s) errors.push(`requires.secrets ${s.name}: a secret can't carry "suggested" (only a config entry can)`);
  // Nor a setting a host comes from (`config:NAME`): the owner types the host.
  const hostSettings = new Set((manifest.requires?.hosts ?? []).filter((h) => h.startsWith("config:")).map((h) => h.slice(7)));
  for (const c of manifest.config ?? []) if (c.suggested !== undefined && hostSettings.has(c.name)) errors.push(`config ${c.name}: a setting a host comes from can't carry "suggested": the owner types the host`);
  if (manifest.id !== expectedId) errors.push(`manifest id '${manifest.id}' must be '${expectedId}'`);
  errors.push(...abiErrors(manifest));
  errors.push(...kindErrors(manifest));
  errors.push(...widgetErrors(manifest));
  errors.push(...sampleDataErrors(manifest));
  const model = manifest.requires?.model;
  if (model && (model.tier === undefined) === (model.model === undefined)) errors.push('requires.model takes either "tier" (light | standard | strong | max) or "model" ("<provider>/<model-id>"), not both');
  const seen = new Set<string>();
  for (const op of manifest.operations) {
    const key = opKey(op.name, op.version);
    // hitl acts in the owner's name: a read changes nothing, so it can't be hitl.
    if (op.hitl && op.sideEffect === "read") errors.push(`${key}: "hitl" is only for a write or destructive operation, one that acts in the owner's name; this one reads: make it "write", or remove "hitl"`);
    if (op.confirm) {
      // Only a hitl call shows confirm words when it waits: an agent's destructive call is confirmed by its name.
      if (!op.hitl) errors.push(`${key}: "confirm" is only for an operation with "hitl": true, whose waiting calls the owner confirms in Hewn: add "hitl": true, or remove "confirm"`);
      const props = new Set(Object.keys((op.inputSchema as { properties?: object })?.properties ?? {}));
      for (const text of [op.confirm.title, op.confirm.summary, op.confirm.action]) for (const [, name] of (text ?? "").matchAll(/\{([^{}|]*)(?:\|[^{}]*)?\}/g)) if (!props.has(name)) errors.push(`${key}: "confirm" names {${name}}, which isn't one of its input properties`);
    }
    if (seen.has(key)) errors.push(`duplicate operation ${key}`);
    seen.add(key);
    if (op.inputSchema.type !== "object") errors.push(`${key}: inputSchema must be type object`);
    for (const [which, schema] of [["inputSchema", op.inputSchema], ["outputSchema", op.outputSchema]] as const) {
      if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
        errors.push(`${key}: ${which} invalid: must be a JSON Schema object`);
        continue;
      }
      try {
        compileSchema(schema)(null);
      } catch (e) {
        errors.push(`${key}: ${which} invalid: ${(e as Error).message}`);
      }
    }
  }
  return errors;
}

export const isConnection = (m: CapabilityManifest) => m.kind === "connection";

/** Interval refreshes: at least 5 minutes, at most a day; 30 minutes when not given. */
export const REFRESH_MIN_MS = 5 * 60_000;
export const REFRESH_MAX_MS = 24 * 3600_000;
export const DEFAULT_REFRESH_MS = 30 * 60_000;
export function refreshMs(w: WidgetManifest): number {
  const m = /^(\d+)(m|h)$/.exec(w.refresh?.every ?? "");
  return m ? Number(m[1]) * (m[2] === "h" ? 3600_000 : 60_000) : DEFAULT_REFRESH_MS;
}

export const widgetOf = (m: CapabilityManifest, name: string) => (m.widgets ?? []).find((w) => w.name === name);

/** The newest version of each operation in `ops`, by name, in the order the names first appear. */
export function newestByName(ops: OperationManifest[]): Map<string, OperationManifest> {
  const newest = new Map<string, OperationManifest>();
  for (const o of ops) if ((newest.get(o.name)?.version ?? 0) < o.version) newest.set(o.name, o);
  return newest;
}

/**
 * Whether a call to `op` acts in the owner's name (hitl, ABI 2.9): it's hitl itself, or it's deprecated for a hitl
 * operation. A delete made hitl in a new version keeps its old version for callers that haven't moved yet, and that one
 * waits for the owner as the new one does, one call at a time: an agent can't skip the ask by calling the old one.
 */
export function actsInOwnersName(m: Pick<CapabilityManifest, "operations">, op: Pick<OperationManifest, "hitl" | "deprecated">): boolean {
  if (op.hitl) return true;
  const [name, v] = (op.deprecated?.replacement ?? "").split("@");
  return !!name && m.operations.some((o) => o.name === name && o.version === Number(v) && o.hitl === true);
}

/**
 * What another capability is offered to call: every version that isn't deprecated, a widget's
 * operation (it returns what Home draws) or a connection's sign-in step (the owner's alone).
 */
export function offeredOperations(m: CapabilityManifest): OperationManifest[] {
  const widgets = new Set((m.widgets ?? []).map((w) => w.operation));
  return m.operations.filter((o) => !o.deprecated && !widgets.has(opKey(o.name, o.version)) && !(isConnection(m) && o.name === "connect"));
}

/**
 * What another capability may call, in the manifest's order: the newest version of each offered
 * operation (`offeredOperations`), and any the tool being changed calls today (`calls`, "name@N"),
 * whatever it is.
 */
export function callableOperations(m: CapabilityManifest, calls: string[] = []): OperationManifest[] {
  const newest = newestByName(offeredOperations(m));
  return m.operations.filter((o) => newest.get(o.name) === o || calls.includes(opKey(o.name, o.version)));
}

/** The rules for a manifest's widgets beyond their shape. */
function widgetErrors(m: CapabilityManifest): string[] {
  const errors: string[] = [];
  const widgets = m.widgets ?? [];
  if (widgets.length && isConnection(m)) errors.push("a connection has no widgets (it is listed under Connections, not on Home)");
  const seen = new Set<string>();
  for (const w of widgets) {
    if (seen.has(w.name)) errors.push(`duplicate widget ${w.name}`);
    seen.add(w.name);
    const op = m.operations.find((o) => opKey(o.name, o.version) === w.operation);
    if (!op) errors.push(`widget ${w.name}: operation ${w.operation} is not declared`);
    else if (op.sideEffect !== "read") errors.push(`widget ${w.name}: ${w.operation} must be a read operation (widgets are read-only)`);
    const ms = refreshMs(w);
    if (w.refresh?.every && (ms < REFRESH_MIN_MS || ms > REFRESH_MAX_MS)) errors.push(`widget ${w.name}: refresh.every must be between 5m and 24h`);
    if (w.open && !m.ui?.available) errors.push(`widget ${w.name}: "open": "${w.open}" needs a UI ("ui": { "available": true })`);
    // A card has no one-line box: the strip is for a widget the tool draws.
    if (!w.layout && w.sizes.includes("strip")) errors.push(`widget ${w.name}: the size "strip" is for a widget with a "layout"; a card widget comes in small, medium and large`);
  }
  return errors;
}

/** The rules for `sampleData` (ABI 2.9): both operations declared, count a read returning { rows }, remove a write returning { removed }. */
function sampleDataErrors(m: CapabilityManifest): string[] {
  if (!m.sampleData) return [];
  const errors: string[] = [];
  const find = (key: string) => m.operations.find((o) => opKey(o.name, o.version) === key);
  const count = find(m.sampleData.count);
  const remove = find(m.sampleData.remove);
  if (!count) errors.push(`sampleData.count: operation ${m.sampleData.count} is not declared`);
  else {
    if (count.sideEffect !== "read") errors.push(`sampleData.count: ${m.sampleData.count} must be a read operation`);
    if (count.inputSchema.required?.length) errors.push(`sampleData.count: ${m.sampleData.count} must not require input`);
    for (const b of breakingChanges(SAMPLE_COUNT_OUTPUT, count.outputSchema, "output")) errors.push(`sampleData.count: ${m.sampleData.count} output must match { rows: integer }: ${b}`);
  }
  if (!remove) errors.push(`sampleData.remove: operation ${m.sampleData.remove} is not declared`);
  else {
    if (remove.sideEffect !== "destructive") errors.push(`sampleData.remove: ${m.sampleData.remove} deletes rows, so it must be a destructive operation`);
    if (remove.inputSchema.required?.length) errors.push(`sampleData.remove: ${m.sampleData.remove} must not require input`);
    for (const b of breakingChanges(SAMPLE_REMOVE_OUTPUT, remove.outputSchema, "output")) errors.push(`sampleData.remove: ${m.sampleData.remove} output must match { removed: integer }: ${b}`);
  }
  if (count && remove && count === remove) errors.push("sampleData: count and remove must be two operations");
  return errors;
}

/** The rules of the connection kind (spec/apps.md, "Connections"). */
function kindErrors(m: CapabilityManifest): string[] {
  const errors: string[] = [];
  const config = new Set((m.config ?? []).map((c) => c.name));
  if (config.size !== (m.config ?? []).length) errors.push("config names must be unique");
  for (const h of m.requires?.hosts ?? []) if (h.startsWith("config:") && !config.has(h.slice(7))) errors.push(`requires.hosts '${h}': no config named ${h.slice(7)}`);
  for (const h of m.requires?.hosts ?? []) if (/^\*\.[^.]+$/.test(h)) errors.push(`requires.hosts '${h}': a wildcard covers one site's subdomains (*.example.com), not every site ending in ${h.slice(1)}`);
  const secrets = m.requires?.secrets ?? [];
  if (!isConnection(m)) {
    if (secrets.length) errors.push(`only connections hold credentials: ${secrets.map((s) => s.name).join(", ")} must live in a connection (a capability with "kind": "connection") that wraps the service; call its operations instead`);
    return errors;
  }
  if (m.ui?.available) errors.push("a connection has no UI (it is listed under Connections, not on Home)");
  const health = m.operations.find((o) => o.name === "health" && o.version === 1);
  if (!health) errors.push('a connection must have a "health@1" operation (read, no required input) returning { "status": "connected" | "expired" | "broken" }');
  else {
    if (health.sideEffect !== "read") errors.push("health@1 must be a read operation");
    if (health.inputSchema.required?.length) errors.push("health@1 must not require input");
    for (const b of breakingChanges(HEALTH_OUTPUT, health.outputSchema, "output")) errors.push(`health@1 output must match { status: connected | expired | broken }: ${b}`);
  }
  const own = new Set(m.operations.map((o) => opKey(o.name, o.version)));
  for (const s of secrets) {
    for (const op of s.operations ?? []) if (!own.has(op)) errors.push(`requires.secrets ${s.name}: "operations" names ${op}, which isn't one of the connection's operations`);
    if (s.signIn && !connectOperation(m)) errors.push(`requires.secrets ${s.name}: "signIn" needs the connection's sign-in step (a "connect" operation)`);
  }
  if (secrets.length && secrets.every((s) => s.optional)) errors.push("a connection needs at least one secret that isn't optional");
  for (const c of m.operations.filter((o) => o.name === "connect")) {
    const key = opKey(c.name, c.version);
    if (c.sideEffect !== "write") errors.push(`${key} (the owner's sign-in step) must be a write operation`);
    for (const b of breakingChanges(CONNECT_OUTPUT, c.outputSchema, "output")) errors.push(`${key} output must match { status: connected | needs_input }: ${b}`);
  }
  return errors;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Keywords whose value is a bound: a higher minimum (or lower maximum) accepts less. */
const LOWER_BOUNDS = ["minimum", "exclusiveMinimum", "minLength", "minItems", "minProperties"];
const UPPER_BOUNDS = ["maximum", "exclusiveMaximum", "maxLength", "maxItems", "maxProperties"];
/** Keywords that only restrict: adding or changing one accepts less, removing one accepts more. */
const RESTRICTIONS = ["pattern", "format", "const", "multipleOf", "uniqueItems"];
/** Keywords not compared structurally: any change to one is treated as breaking. */
const OPAQUE = ["oneOf", "anyOf", "allOf", "not", "if", "then", "else", "$ref", "patternProperties", "propertyNames", "contains", "prefixItems", "dependentRequired", "dependentSchemas"];

/**
 * Compatibility check between two schemas of the same operation contract (spec/apps.md,
 * "Operations"): input must accept everything it accepted before; output must keep every
 * guarantee. Constraints are compared (a tighter input or a looser output breaks); composite
 * keywords (oneOf, $ref, …) aren't compared, so any change to one counts as breaking.
 */
export function breakingChanges(oldS: JSONSchema, newS: JSONSchema, dir: "input" | "output", path = "$"): string[] {
  const out: string[] = [];
  if (!same(oldS.type, newS.type)) return [`${path}: type changed`];

  if (oldS.enum || newS.enum) {
    const o: unknown[] | undefined = oldS.enum;
    const n: unknown[] | undefined = newS.enum;
    const narrowed = (from?: unknown[], to?: unknown[]) => !!to && (!from || from.some((v) => !to.includes(v)));
    if (dir === "input" ? narrowed(o, n) : narrowed(n, o)) out.push(`${path}: enum changed incompatibly`);
  }

  // Tighter: the new schema accepts less than the old one. Breaking for input; for output, the
  // reverse (looser) breaks, because callers relied on the old guarantee.
  const breaks = (tighter: boolean) => (dir === "input" ? tighter : !tighter);
  for (const k of LOWER_BOUNDS) {
    const o = oldS[k], n = newS[k];
    if (o === n) continue;
    const tighter = n !== undefined && (o === undefined || n > o);
    if (breaks(tighter)) out.push(`${path}: ${k} ${o ?? "none"} -> ${n ?? "none"}`);
  }
  for (const k of UPPER_BOUNDS) {
    const o = oldS[k], n = newS[k];
    if (o === n) continue;
    const tighter = n !== undefined && (o === undefined || n < o);
    if (breaks(tighter)) out.push(`${path}: ${k} ${o ?? "none"} -> ${n ?? "none"}`);
  }
  for (const k of RESTRICTIONS) {
    if (same(oldS[k], newS[k])) continue;
    // Added or changed restricts input; removed or changed loosens output.
    const restricts = newS[k] !== undefined;
    const loosens = oldS[k] !== undefined;
    if ((dir === "input" && restricts) || (dir === "output" && loosens)) out.push(`${path}: ${k} changed`);
  }
  for (const k of OPAQUE) if (!same(oldS[k], newS[k])) out.push(`${path}: ${k} changed (not compared; any change is breaking)`);
  if (typeof oldS.additionalProperties === "object" || typeof newS.additionalProperties === "object") {
    if (!same(oldS.additionalProperties, newS.additionalProperties)) out.push(`${path}: additionalProperties schema changed (not compared; any change is breaking)`);
  }

  if (oldS.properties || newS.properties) {
    const oP: Record<string, JSONSchema> = oldS.properties ?? {};
    const nP: Record<string, JSONSchema> = newS.properties ?? {};
    const oR = new Set<string>(oldS.required ?? []);
    const nR = new Set<string>(newS.required ?? []);
    for (const k of Object.keys(oP)) {
      if (!(k in nP)) out.push(`${path}.${k}: removed`);
      else out.push(...breakingChanges(oP[k], nP[k], dir, `${path}.${k}`));
    }
    if (dir === "input") {
      for (const k of nR) if (!oR.has(k)) out.push(`${path}.${k}: newly required`);
      if (oldS.additionalProperties !== false && newS.additionalProperties === false) {
        out.push(`${path}: now rejects additional properties`);
      }
    } else {
      for (const k of oR) if (!nR.has(k)) out.push(`${path}.${k}: no longer guaranteed`);
    }
  }

  if (oldS.items && newS.items) out.push(...breakingChanges(oldS.items, newS.items, dir, `${path}[]`));
  else if (newS.items && dir === "input") out.push(`${path}: items now restricted`);
  else if (oldS.items && dir === "output") out.push(`${path}: items no longer guaranteed`);
  return out;
}

/**
 * Every operation contract in `base` must still exist, compatibly, in `next`. An operation may
 * only be removed if `base` already marks it deprecated and nothing uses it (`usedBy(key)` names
 * what still does).
 */
export function contractBreaks(base: CapabilityManifest, next: CapabilityManifest, usedBy: (key: string) => string[] = () => []): string[] {
  const out: string[] = [];
  // A connection's authority model (its sign-in step, its sole hold on credentials) can't be dropped by a change.
  if (isConnection(base) && !isConnection(next)) out.push('kind: a connection stays a connection ("kind": "connection")');
  for (const old of base.operations) {
    const key = opKey(old.name, old.version);
    const cur = next.operations.find((o) => o.name === old.name && o.version === old.version);
    if (!cur) {
      const users = usedBy(key);
      if (!old.deprecated) out.push(`${key}: removed (mark it "deprecated" with its replacement first; remove it in a later version, once nothing uses it)`);
      else if (users.length) out.push(`${key}: removed, but ${users.join(", ")} still use${users.length === 1 ? "s" : ""} it`);
      continue;
    }
    if (cur.sideEffect !== old.sideEffect) out.push(`${key}: sideEffect changed ${old.sideEffect} -> ${cur.sideEffect}`);
    // Whether a call waits for the owner is part of the contract (ABI 2.9): hitl is never turned on or off.
    if (!!cur.hitl !== !!old.hitl) out.push(`${key}: hitl turned ${cur.hitl ? "on" : "off"} (a published operation keeps it as it was: add a new version of the operation instead)`);
    out.push(...breakingChanges(old.inputSchema, cur.inputSchema, "input").map((m) => `${key} input ${m}`));
    out.push(...breakingChanges(old.outputSchema, cur.outputSchema, "output").map((m) => `${key} output ${m}`));
  }
  return out;
}

export const profileOf = (_m: CapabilityManifest): RuntimeProfile => "isolate";
