// SPDX-License-Identifier: AGPL-3.0-or-later
// A tool as a file (`<id>.hewn.zip`): the version's files as they are, plus one sidecar,
// hewn-bundle.json. Our own store-only zip (no compression, CRC32): bundles are small, and the
// core runs where node:zlib doesn't. Also the scan run before a tool is shared: personal data,
// key-shaped strings and the owner's own settings warn, the owner's own stored keys block.
import { MANIFEST_FILE, MANIFEST_FILES, OLD_MANIFEST_FILE } from "./manifest-names.ts";
import { SAMPLE_SCHEMA } from "@hewntools/spec/schemas.ts";
import type { SampleCall } from "@hewntools/spec/cases.ts";
import { type CapabilityManifest, compileSchema, schemaErrors } from "./manifest.ts";
import type { Files } from "./ports.ts";
import { checkCadence } from "./schedules.ts";
import { sidecarApp } from "./old-names.ts";

export type { SampleCall };

/**
 * The newest bundle format this Hewn reads. 2: the app's manifest is app.json (Hewn 0.5.0). A Hewn before 0.5.0 reads
 * the format before it looks for capability.json, so a file of 2 gets "shared from a newer Hewn" there, and the way to
 * upgrade, not "This zip has no capability.json.".
 */
export const BUNDLE_FORMAT = 2;
/** The format a bundle of `files` is written with: 2 with app.json, 1 with capability.json (REMOVED IN 0.6.0, with manifest-names.ts: 2 always). */
export const bundleFormatOf = (files: Files) => (Object.hasOwn(files, MANIFEST_FILE) ? 2 : 1);
/** A bundle (zipped) may be at most this big. */
export const MAX_BUNDLE_BYTES = 5 * 1024 * 1024;
export const SIDECAR = "hewn-bundle.json";
export const SAMPLE_FILE = "sample/calls.json";

/** What the intake model wrote about a tool's code, shipped with a bundle Hewn publishes. */
export interface BundleSummary {
  message: string;
  keeps?: string;
  reaches?: string;
  findings?: { kind: "warn" | "ok"; title: string; detail?: string; file?: string; line?: number }[];
}

/** A tool on the Official shelf (seeds/<id>/.hub/listing.json): what Official Tools show about it. */
export interface HubListing {
  /** One line for its card. */
  line: string;
  tags: string[];
  /** Its version on the shelf. */
  version: number;
  versions: { version: number; line: string; date: string }[];
  /** Hewn's reading of it, written when Hewn publishes it: installs show it at once. */
  summary: BundleSummary;
  /** The schedules it suggests: the install sheet shows each as a switch, and sets up those left on once it's live. */
  schedules?: SuggestedSchedule[];
  /** A connection that asks for a secret: the secret, in Hewn's words, on its card and its page. */
  secret?: ListingSecret;
}

/** A schedule a shelf listing suggests. Only the listing (Hewn's) names one: a tool's own files never do. */
export interface SuggestedSchedule {
  /** One of its read or write operations, by name: its newest version runs, as with any schedule set by name. */
  operation: string;
  /** As any schedule's: "hourly", "daily 18:00", "weekly mon 07:00" or a 5-field cron, in the owner's time zone. */
  cadence: string;
  /** Why, in plain words: "so tonight is ready when you look". The sheet shows it as a sentence of its own, in a Why fold under the cadence. */
  why: string;
}

/** At most this many suggested schedules in a listing (as many as a build can carry). */
export const MAX_SUGGESTED_SCHEDULES = 5;

/**
 * What is wrong with one suggested schedule of a tool (`m`), or null: an operation it doesn't have, a destructive
 * one or a connection's sign-in (only read and write operations run on a schedule), one whose newest version needs
 * input (a suggested schedule runs with `{}`), a cadence that isn't one or runs too often, no reason.
 */
export function suggestionProblem(s: unknown, m: Pick<CapabilityManifest, "kind" | "operations">): string | null {
  const x = s && typeof s === "object" ? (s as Record<string, unknown>) : {};
  if (typeof x.operation !== "string" || !x.operation) return "a suggested schedule needs an operation";
  const ops = (m.operations ?? []).filter((o) => o.name === x.operation);
  if (!ops.length) return `${x.operation}: the app has no such operation`;
  if (ops.some((o) => o.sideEffect === "destructive")) return `${x.operation} is destructive: only read and write operations can be scheduled`;
  if (ops.some((o) => o.hitl)) return `${x.operation} acts in the owner's name (HITL): only read and write operations can be scheduled`;
  if (x.operation === "connect" && m.kind === "connection") return "connect is the owner's sign-in step: it can't be scheduled";
  // It runs with no input, as its newest version (what a schedule set by name runs): one that needs some would be skipped once installed.
  const newest = ops.reduce((a, b) => (b.version > a.version ? b : a));
  const takesNothing = compileSchema(newest.inputSchema ?? {});
  if (!takesNothing({})) return `${x.operation} needs input (${schemaErrors(takesNothing).join("; ")}): a suggested schedule runs with none`;
  if (typeof x.why !== "string" || !x.why.trim()) return `${x.operation}: say why, in plain words`;
  if (typeof x.cadence !== "string") return `${x.operation}: a cadence`;
  try {
    checkCadence(x.cadence, "UTC");
  } catch (e) {
    return `${x.operation}: ${(e as Error).message}`;
  }
  return null;
}

/** Every problem with a listing's suggested schedules (the shelf's own check): each one's, too many, an operation named twice. */
export function suggestedScheduleProblems(schedules: unknown, m: Pick<CapabilityManifest, "kind" | "operations">): string[] {
  if (schedules === undefined) return [];
  if (!Array.isArray(schedules)) return ["schedules: a list"];
  const problems = schedules.map((s) => suggestionProblem(s, m)).filter((p): p is string => p !== null);
  if (schedules.length > MAX_SUGGESTED_SCHEDULES) problems.push(`schedules: at most ${MAX_SUGGESTED_SCHEDULES}`);
  const names = schedules.map((s) => (s as SuggestedSchedule)?.operation);
  for (const n of new Set(names.filter((n, i) => names.indexOf(n) !== i))) problems.push(`${n} is suggested twice: one schedule per operation`);
  return problems;
}

/** The suggested schedules that hold up for this tool (`suggestionProblem`), each as the sheet shows it; none for anything else. */
export function suggestedSchedules(schedules: unknown, m: Pick<CapabilityManifest, "kind" | "operations">): SuggestedSchedule[] {
  if (!Array.isArray(schedules)) return [];
  const seen = new Set<string>();
  const out: SuggestedSchedule[] = [];
  for (const s of schedules.slice(0, MAX_SUGGESTED_SCHEDULES) as SuggestedSchedule[]) {
    if (suggestionProblem(s, m) || seen.has(s.operation)) continue;
    seen.add(s.operation);
    out.push({ operation: s.operation, cadence: s.cadence.trim(), why: s.why.trim() });
  }
  return out;
}

/**
 * The secret an Official connection asks for, as its page and its install sheet show it (not its card, #675): what it is, what it lets the
 * connection do (and not), and where the owner makes one. The owner pastes the secret in Hewn, not in a tool.
 */
export interface ListingSecret {
  /** The page's card: "A GitHub token", then a line on what kind it is and who makes it. */
  title: string;
  kind: string;
  /** What it may do, row by row: "Issues" read (`yes`), "Write anything" none (`no`), or `warn` for more than the connection uses. */
  can: { what: string; word: string; tone: "yes" | "no" | "warn" }[];
  /** A line more, when the rows need it ("The token can do anything in your Todoist…"). */
  note?: string;
  /** Where to make one (https). */
  where: string;
}

/** What is wrong with a listing's secret for this tool (Official Tools' own check): none for a connection that asks for a secret, one for anything else, or a field missing. */
export function listingSecretProblems(secret: unknown, m: Pick<CapabilityManifest, "kind" | "requires">): string[] {
  const asks = m.kind === "connection" && (m.requires?.secrets?.length ?? 0) > 0;
  if (secret === undefined) return asks ? ["a connection that asks for a secret has no secret in its listing"] : [];
  if (!asks) return ["secret: only a connection that asks for a secret has one"];
  const k = (secret && typeof secret === "object" ? secret : {}) as Record<string, unknown>;
  const problems = (["title", "kind", "where"] as const).filter((f) => typeof k[f] !== "string" || !(k[f] as string).trim()).map((f) => `secret.${f}: words`);
  if (typeof k.where === "string" && !/^https:\/\//.test(k.where)) problems.push("secret.where: an https link");
  if (k.note !== undefined && (typeof k.note !== "string" || !k.note.trim())) problems.push("secret.note: words, or none");
  if (!Array.isArray(k.can) || !k.can.length) problems.push("secret.can: what it may do, a row each");
  else for (const r of k.can as Record<string, unknown>[]) if (!r || typeof r.what !== "string" || typeof r.word !== "string" || !["yes", "no", "warn"].includes(r.tone as string)) problems.push(`secret.can: ${JSON.stringify(r)} needs what, word and a tone (yes, no or warn)`);
  return problems;
}

/** An Official tool as a host hands it over: its listing, its files (what a version holds), and the names of its images. */
export interface ShelfTool {
  id: string;
  listing: HubListing;
  files: Files;
  images: string[];
}

/** Which app and version a shared app file (hewn-bundle.json) holds. */
export type SidecarApp = { id: string; version: number; hash: string };

/** hewn-bundle.json: what the bundle is, never whose Hewn it came from. */
export interface Sidecar {
  format: number;
  /** The Hewn that made it. */
  hewn: string;
  /** The manifest's ABI. */
  abi: string;
  exportedAt: string;
  /** The app and version it was exported from: becomes the installed app's `source`. */
  app: SidecarApp;
  /** Its old name, in a file from a Hewn before 0.5.0: read, never written (REMOVED IN 0.6.0, old-names.ts). */
  tool?: SidecarApp;
  summary?: BundleSummary;
  /** One of the Official Tools: the schedules its listing suggests. Read only when Hewn staged it from its own shelf. */
  schedules?: SuggestedSchedule[];
}

/** One thing a reading found: a warning the owner should know before installing, or something that checks out. */
export type SummaryFinding = NonNullable<BundleSummary["findings"]>[number];

/** The most of a reading that's kept (longer text is cut, not refused): what the install sheet has room for. */
const SUMMARY_MAX = { message: 600, keeps: 300, reaches: 500, title: 160, detail: 400, file: 200, findings: 6 };

/**
 * A reading, checked and cut to size: its message (none: null), what it keeps and where data goes,
 * and its well-formed findings, warnings first, at most six. For the intake's reply, and for the one
 * one of the Official Tools ships with (a file's own is never read: it could say anything).
 */
export function readSummary(v: unknown): Required<BundleSummary> | null {
  const j = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  const str = (x: unknown, max: number) => (typeof x === "string" ? x.trim().slice(0, max) : "");
  const message = str(j.message, SUMMARY_MAX.message);
  if (!message) return null;
  const findings = (Array.isArray(j.findings) ? j.findings : [])
    .filter((f) => f && (f.kind === "warn" || f.kind === "ok") && str(f.title, SUMMARY_MAX.title))
    .map((f): SummaryFinding => {
      const detail = str(f.detail, SUMMARY_MAX.detail);
      const file = str(f.file, SUMMARY_MAX.file);
      return { kind: f.kind, title: str(f.title, SUMMARY_MAX.title), ...(detail ? { detail } : {}), ...(file ? { file } : {}), ...(Number.isInteger(f.line) && f.line > 0 ? { line: f.line } : {}) };
    })
    .sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "warn" ? -1 : 1))
    .slice(0, SUMMARY_MAX.findings);
  return { message, keeps: str(j.keeps, SUMMARY_MAX.keeps), reaches: str(j.reaches, SUMMARY_MAX.reaches), findings };
}

const checkSample = compileSchema(SAMPLE_SCHEMA);

/** sample/calls.json, checked: null when there's none; throws with the reason when it's malformed. */
export function readSample(files: Files): SampleCall[] | null {
  const raw = files[SAMPLE_FILE];
  if (!raw) return null;
  let calls: unknown;
  try {
    calls = JSON.parse(new TextDecoder().decode(raw));
  } catch (e) {
    throw new Error(`${SAMPLE_FILE} is not valid JSON: ${(e as Error).message}`);
  }
  if (!checkSample(calls)) throw new Error(`${SAMPLE_FILE} ${schemaErrors(checkSample).join("; ")}`);
  return calls as SampleCall[];
}

/** sample/calls.json's calls, or null when there's none or it doesn't read (where the reason isn't needed). */
export function sampleOrNull(files: Files): SampleCall[] | null {
  try {
    return readSample(files);
  } catch {
    return null;
  }
}

// ---------- what npm may install for a tool ----------

/**
 * A version, range or tag npm resolves on the registry ("^1.2.0", "1.x", "latest"), or an alias
 * to one ("npm:other@^1"). Never a path or a link (npm would take the machine's own files), git
 * (cloned with the owner's keys), a URL, or GitHub shorthand.
 */
export function registrySpec(spec: unknown): boolean {
  if (typeof spec !== "string") return false;
  const alias = /^npm:(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*(?:@(.*))?$/i.exec(spec);
  const range = alias ? (alias[1] ?? "") : spec;
  return /^[\w.^~<>=*|+ -]*$/.test(range) && !range.startsWith(".") && !/\.(tgz|tar|tar\.gz)$/i.test(range);
}

const ONLY_REGISTRY = 'only versions from the npm registry are allowed (like "^1.2.0")';
/** npm's lockfiles: what it installs, written by npm. */
export const LOCKFILES = ["package-lock.json", "npm-shrinkwrap.json"];

/**
 * Why npm, which runs on the machine itself and not in the builder's sandbox, mustn't install a
 * tool's dependencies as they are: npm settings in the tool (`.npmrc`: npm reads the one at the
 * project's root, and its `git`, `cache` or `registry` would be the tool's to choose), a spec that
 * isn't the registry's (package.json's dependencies of any kind, and overrides), workspaces, or a
 * lockfile entry that is a link or isn't fetched over https. Every build is refused with these,
 * and so is a tool's file before it's staged; each says what to change.
 */
export function dependencyProblems(files: Files): string[] {
  const out: string[] = [];
  const json = (path: string): any => {
    try {
      return JSON.parse(dec.decode(files[path]));
    } catch {
      out.push(`${path} isn't valid JSON`);
      return null;
    }
  };
  for (const path of Object.keys(files)) if (path === ".npmrc" || path.endsWith("/.npmrc")) out.push(`${path}: apps can't carry npm settings (.npmrc); remove it`);
  const pkg = files["package.json"] ? json("package.json") : null;
  if (pkg) {
    if (pkg.workspaces !== undefined) out.push('package.json: apps can\'t use npm workspaces; remove "workspaces"');
    for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
      for (const [name, spec] of Object.entries(pkg[field] ?? {})) if (!registrySpec(spec)) out.push(`package.json ${field}: ${name} is ${JSON.stringify(spec)}; ${ONLY_REGISTRY}`);
    }
    // Overrides nest ({ "a": { "b": "1.0.0" } }); "$a" points at a dependency's own spec.
    const overrides = (o: unknown, at: string) => {
      for (const [name, spec] of Object.entries(o ?? {})) {
        if (spec && typeof spec === "object") overrides(spec, `${at}${name} › `);
        else if (!(typeof spec === "string" && spec.startsWith("$")) && !registrySpec(spec)) out.push(`package.json overrides: ${at}${name} is ${JSON.stringify(spec)}; ${ONLY_REGISTRY}`);
      }
    };
    overrides(pkg.overrides, "");
  }
  for (const path of LOCKFILES) {
    const lock = files[path] ? json(path) : null;
    if (!lock) continue;
    // lockfileVersion 2 and 3 list `packages` by path; 1 nests `dependencies`.
    const entry = (name: string, e: any) => {
      if (!e || typeof e !== "object") return;
      if (e.link) out.push(`${path}: ${name} is a link; ${ONLY_REGISTRY} (or remove ${path})`);
      else if (e.resolved !== undefined && !/^https:\/\//.test(String(e.resolved))) out.push(`${path}: ${name} comes from ${JSON.stringify(e.resolved)}; ${ONLY_REGISTRY} (or remove ${path})`);
      else if (e.version !== undefined && !registrySpec(e.version)) out.push(`${path}: ${name} is ${JSON.stringify(e.version)}; ${ONLY_REGISTRY} (or remove ${path})`);
      for (const [n, d] of Object.entries(e.dependencies ?? {})) if (d && typeof d === "object") entry(n, d);
    };
    for (const [p, e] of Object.entries(lock.packages ?? {})) if (p) entry(p, e);
    for (const [n, e] of Object.entries(lock.dependencies ?? {})) entry(n, e);
  }
  return out;
}

// ---------- the zip (store only) ----------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of data) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const enc = new TextEncoder();
const dec = new TextDecoder();
const latin1 = new TextDecoder("latin1");

/** A zip of `files` (path → bytes), stored, sorted by path. */
export function writeZip(files: Files, now = new Date()): Uint8Array {
  const time = (now.getUTCHours() << 11) | (now.getUTCMinutes() << 5) | Math.floor(now.getUTCSeconds() / 2);
  const date = ((now.getUTCFullYear() - 1980) << 9) | ((now.getUTCMonth() + 1) << 5) | now.getUTCDate();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const paths = Object.keys(files).sort();
  for (const path of paths) {
    const name = enc.encode(path);
    const data = files[path];
    const crc = crc32(data);
    const local = new Uint8Array(30 + name.length);
    const l = new DataView(local.buffer);
    l.setUint32(0, 0x04034b50, true);
    l.setUint16(4, 20, true);
    l.setUint16(6, 0x0800, true); // UTF-8 names
    l.setUint16(8, 0, true); // stored
    l.setUint16(10, time, true);
    l.setUint16(12, date, true);
    l.setUint32(14, crc, true);
    l.setUint32(18, data.length, true);
    l.setUint32(22, data.length, true);
    l.setUint16(26, name.length, true);
    local.set(name, 30);
    const head = new Uint8Array(46 + name.length);
    const c = new DataView(head.buffer);
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(4, 20, true);
    c.setUint16(6, 20, true);
    c.setUint16(8, 0x0800, true);
    c.setUint16(10, 0, true);
    c.setUint16(12, time, true);
    c.setUint16(14, date, true);
    c.setUint32(16, crc, true);
    c.setUint32(20, data.length, true);
    c.setUint32(24, data.length, true);
    c.setUint16(28, name.length, true);
    c.setUint32(38, (0o100644 << 16) >>> 0, true);
    c.setUint32(42, offset, true);
    head.set(name, 46);
    chunks.push(local, data);
    central.push(head);
    offset += local.length + data.length;
  }
  const cdSize = central.reduce((n, x) => n + x.length, 0);
  const end = new Uint8Array(22);
  const e = new DataView(end.buffer);
  e.setUint32(0, 0x06054b50, true);
  e.setUint16(8, paths.length, true);
  e.setUint16(10, paths.length, true);
  e.setUint32(12, cdSize, true);
  e.setUint32(16, offset, true);
  return concat([...chunks, ...central, end]);
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) (out.set(p, at), (at += p.length));
  return out;
}

/** Why a file isn't a bundle Hewn can read: thrown with a message for the owner. `newer`: a newer Hewn reads it. */
export class BundleError extends Error {
  newer: boolean;
  constructor(message: string, newer = false) {
    super(message);
    this.newer = newer;
  }
}

/** A bundle holds at most this many files. */
export const MAX_BUNDLE_FILES = 1000;

/**
 * The files in a zip. Stored entries only: a compressed one (a zip made by another tool) is
 * refused with the reason. Entries must follow one another without overlapping, so the files
 * together are never bigger than the zip (no entry read twice), and no two may name the same file
 * on a disk that ignores case or Unicode normalisation.
 */
export function readZip(zip: Uint8Array): Files {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let end = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65_557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new BundleError("This isn't a zip file.");
  const count = view.getUint16(end + 10, true);
  if (count > MAX_BUNDLE_FILES) throw new BundleError(`The zip holds ${count} files; an app's file may hold at most ${MAX_BUNDLE_FILES.toLocaleString("en")}.`);
  let p = view.getUint32(end + 16, true);
  const out: Files = {};
  const seen = new Map<string, string>();
  let next = 0;
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (p + 46 > zip.length || view.getUint32(p, true) !== 0x02014b50) throw new BundleError("The zip is damaged (its file list doesn't read).");
    const method = view.getUint16(p + 10, true);
    const crc = view.getUint32(p + 16, true);
    const size = view.getUint32(p + 20, true);
    const unpacked = view.getUint32(p + 24, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const at = view.getUint32(p + 42, true);
    const path = dec.decode(zip.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    // Each entry starts where the one before it ended, or later: none is read twice.
    if (at < next || at + 30 > zip.length || view.getUint32(at, true) !== 0x04034b50) throw new BundleError("The zip is damaged (its entries overlap or are out of order).");
    const start = at + 30 + view.getUint16(at + 26, true) + view.getUint16(at + 28, true);
    next = start + size;
    if (path.endsWith("/")) continue;
    if (method !== 0) throw new BundleError(`${path} is compressed. Hewn reads bundles that Hewn made: share the app again from Hewn and use that file.`);
    if (path.startsWith("/") || path.split("/").some((s) => s === ".." || s === "." || s === "") || path.includes("\\") || /[\u0000-\u001f\u007f-\u009f]/.test(path)) throw new BundleError(`${JSON.stringify(path)} isn't a path Hewn accepts.`);
    // On a disk that ignores case (or Unicode normalisation), SRC/index.ts would overwrite src/index.ts.
    const key = path.normalize("NFC").toLowerCase();
    const twin = seen.get(key);
    if (twin !== undefined) throw new BundleError(twin === path ? `${path} is in the zip twice.` : `${twin} and ${path} are in the zip: on many disks they're the same file.`);
    seen.set(key, path);
    total += unpacked;
    if (total > MAX_BUNDLE_BYTES) throw new BundleError("Its files come to more than 5 MB; an app's file may be at most 5 MB.");
    if (unpacked !== size || next > zip.length) throw new BundleError(`${path} is damaged (its size doesn't match).`);
    const data = zip.subarray(start, next);
    if (crc32(data) !== crc) throw new BundleError(`${path} is damaged (its checksum doesn't match).`);
    out[path] = data;
  }
  return out;
}

/** A bundle's bytes: the files and the sidecar. */
export const packBundle = (files: Files, sidecar: Sidecar): Uint8Array => writeZip({ ...files, [SIDECAR]: enc.encode(JSON.stringify(sidecar, null, 2) + "\n") });

/** A bundle's files and sidecar. Refuses what isn't one, a newer format, or one over the size limit. */
export function unpackBundle(zip: Uint8Array): { files: Files; sidecar: Sidecar } {
  if (zip.length > MAX_BUNDLE_BYTES) throw new BundleError(`The file is ${Math.round(zip.length / 104857.6) / 10} MB; an app's file may be at most 5 MB.`);
  const files = readZip(zip);
  const raw = files[SIDECAR];
  if (!raw) throw new BundleError(`This zip isn't a Hewn app (it has no ${SIDECAR}).`);
  let sidecar: Sidecar;
  try {
    sidecar = JSON.parse(dec.decode(raw));
  } catch {
    throw new BundleError(`${SIDECAR} isn't valid JSON.`);
  }
  if (typeof sidecar?.format !== "number") throw new BundleError(`${SIDECAR} has no format.`);
  if (sidecar.format > BUNDLE_FORMAT) throw new BundleError(`This app was shared from a newer Hewn (bundle format ${sidecar.format}; this Hewn reads ${BUNDLE_FORMAT}).`, true);
  // app.json, or capability.json (its name before 0.5.0; see manifest-names.ts): one of them, never both (that check
  // REMOVED IN 0.6.0). Said to whoever installs it, who can't change the file: whoever shared it can.
  const named = MANIFEST_FILES.filter((f) => files[f]);
  if (!named.length) throw new BundleError(`This zip has no ${MANIFEST_FILE}.`);
  if (named.length > 1) throw new BundleError(`This app has two manifests, ${MANIFEST_FILE} and ${OLD_MANIFEST_FILE}, so Hewn won't install it. Whoever shared it can share it again with ${MANIFEST_FILE} only.`);
  delete files[SIDECAR];
  // A file from a Hewn before 0.5.0 says `tool` only (old-names.ts; REMOVED IN 0.6.0: sidecarApp; the line stays, with the sidecar as read).
  return { files, sidecar: { ...sidecar, app: sidecarApp(sidecar) as SidecarApp } };
}

// ---------- the scan before sharing ----------

export interface Finding {
  file: string;
  line: number;
  /**
   * "pii": personal data; "key": a key shape or a long random string; "setting": one of the
   * owner's own settings (all three warn); "secret": one of the owner's own stored keys (blocks).
   */
  kind: "pii" | "key" | "setting" | "secret";
  label: string;
  /** The match with most of it hidden. */
  masked: string;
  /** The match itself, for Show. */
  text: string;
  /** In a share check: this one stops the share (one of the owner's keys, or something shaped like a key). */
  blocks?: true;
}

/** One of the owner's own stored values: a key ("secret", blocks a share) or a setting (warns). A plain string is a key. */
export type OwnValue = string | { value: string; label: string; kind?: "secret" | "setting" };

/** A phone number: 9–15 digits, written with a leading + or with spaces, dashes or brackets; never a date. */
const phoneLike = (m: string) => {
  const digits = m.replace(/\D/g, "").length;
  return digits >= 9 && digits <= 15 && !/^\d{4}-\d\d-\d\d/.test(m) && (m.startsWith("+") || /[ ()-]/.test(m));
};
// Bounded, and anchored where a run starts, so no line makes them backtrack for long.
const PII: [string, RegExp, ((m: string) => boolean)?][] = [
  ["Looks like an email", /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}\b/g],
  // Never from inside a run of numbers ("C12 68 12 80 17 90"); drawings are blanked first (DRAWING).
  ["Looks like a phone number", /(?<![\w.:]|\d )\+?\d[\d ()-]{7,24}\d(?![\w.:])/g, phoneLike],
  ["Looks like a place (coordinates)", /\b-?\d{1,2}\.\d{3,},\s*-?\d{1,3}\.\d{3,}\b/g],
];
/**
 * Numbers that draw rather than say anything, blanked before PII is looked for: SVG geometry
 * (d, points, viewBox, transform, or a quoted path "M20 62C12 68…") and a CSS function's numeric
 * arguments ("rgb(255 143 112 / 0.5)", "RGB( 255 143 112 )"). Separators are required between
 * numbers, so nothing here backtracks for long.
 */
const DRAWING =
  /\b(?:d|points|viewBox|transform)\s*=\s*(["'])[^"'\n]{0,2000}\1|(["'`])\s*[Mm][\d\s.,+-]*(?:[LlHhVvCcSsQqTtAaZz][\d\s.,+-]*)*\2|\b[a-z][a-z-]{0,30}\(\s*[-+]?[\d.]+[a-z%]*(?:[\s,/]+[-+]?[\d.]+[a-z%]*){1,30}\s*\)/gi;
const blankDrawings = (s: string) => s.replace(DRAWING, (m) => " ".repeat(m.length));
const KEYS: [string, RegExp][] = [
  ["Looks like a secret", /\bsk-[A-Za-z0-9_-]{16,}/g],
  ["Looks like a GitHub token", /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}/g],
  ["Looks like an AWS key", /\bAKIA[0-9A-Z]{16}\b/g],
  ["Looks like a Slack token", /\bxox[abposr]-[A-Za-z0-9-]{10,}/g],
  ["Looks like a JWT", /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g],
  ["A private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/g],
];
/** Long runs of base64/hex-ish characters: hashes in fixtures make false positives, so they only warn. */
const LONG = /[A-Za-z0-9+/_-]{32,}={0,2}/g;
/** A long run's label: a key or a hash, nobody can tell, so it only ever warns. */
export const LONG_RANDOM = "Long random string";
/** A file written as base64 (PNG, JPEG, GIF, WebP, PDF, SVG, XML, WOFF, WOFF2): an image in a test isn't a key. */
const BASE64_FILE = /^(?:iVBORw0KGgo|\/9j\/|R0lGOD|UklGR|JVBERi0|PHN2Zy|PD94bW|d09GR|d09GM)/;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
/** The patterns look at a line this much at a time (overlapping by OVERLAP), however long it is (minified code). */
const SCAN_PIECE = 4096;
const OVERLAP = 256;

function entropy(s: string): number {
  const counts = new Map<string, number>();
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  for (const n of counts.values()) h -= (n / s.length) * Math.log2(n / s.length);
  return h;
}

/**
 * Whether a long run (`before`: what comes just before it on its line) looks like a key: varied
 * enough, with digits all through. Not a word, a name or a path (a version number at most), an
 * alphabet or a count ("abcdef…", "23456789"), a UUID, or a file written as base64.
 */
function randomLooking(s: string, before: string): boolean {
  if (entropy(s) <= 3.5 || (s.match(/\d/g)?.length ?? 0) < 2 || before.endsWith("base64,") || BASE64_FILE.test(s) || UUID.test(s)) return false;
  for (let i = 1, run = 1; i < s.length; i++) if ((run = s.charCodeAt(i) === s.charCodeAt(i - 1) + 1 ? run + 1 : 1) >= 6) return false;
  return true;
}

/** "a••••@g••••.com", "sk-a••••", "Tod••••": enough to recognise, not enough to use. */
export function mask(s: string): string {
  const email = /^([^@])[^@]*@([^.])[^.]*(\..+)$/.exec(s);
  if (email) return `${email[1]}••••@${email[2]}••••${email[3]}`;
  const keep = s.length > 12 ? 4 : 1;
  return `${s.slice(0, keep)}••••`;
}

/** Where `needle` is in `data`, byte for byte. */
function indexOfBytes(data: Uint8Array, needle: Uint8Array, from = 0): number {
  for (let i = data.indexOf(needle[0], from); i >= 0 && i + needle.length <= data.length; i = data.indexOf(needle[0], i + 1)) {
    let j = 1;
    while (j < needle.length && data[i + j] === needle[j]) j++;
    if (j === needle.length) return i;
  }
  return -1;
}

/**
 * What's in the files to share: personal data and key shapes, and exact matches of the owner's
 * own stored values (`own`: keys block, settings warn). Values shorter than 6 characters are left
 * out of the exact match: too common to mean anything. A binary file (one with a NUL byte) is
 * searched for the owner's own values only, byte for byte.
 */
export function scanFiles(files: Files, own: OwnValue[] = []): Finding[] {
  const out: Finding[] = [];
  const named = ownNamed(own);
  const mine = [...named.keys()].sort((a, b) => b.length - a.length);
  for (const [file, data] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b))) {
    if (data.includes(0)) {
      out.push(...ownInBinary(file, data, named), ...shapesInBinary(file, data));
      continue;
    }
    const lines = dec.decode(data).split("\n");
    lines.forEach((text, i) => {
      const line = i + 1;
      const seen = new Set<string>();
      const add = (kind: Finding["kind"], label: string, match: string) => {
        if (seen.has(match)) return;
        seen.add(match);
        out.push({ file, line, kind, label, masked: mask(match), text: match });
      };
      for (const v of mine) if (text.includes(v)) add(named.get(v)!.kind, named.get(v)!.label, v);
      for (let at = 0; at === 0 || at + OVERLAP < text.length; at += SCAN_PIECE - OVERLAP) {
        const piece = text.slice(at, at + SCAN_PIECE);
        for (const [label, re] of KEYS) for (const m of piece.matchAll(re)) add("key", label, m[0]);
        for (const m of piece.matchAll(LONG)) if (!seen.has(m[0]) && randomLooking(m[0], piece.slice(Math.max(0, m.index - 7), m.index))) add("key", LONG_RANDOM, m[0]);
        const words = blankDrawings(piece);
        for (const [label, re, keep] of PII) for (const m of words.matchAll(re)) if (!keep || keep(m[0].trim())) add("pii", label, m[0].trim());
      }
    });
  }
  return out;
}

/**
 * Where the owner's own values are in `files`, exactly, and nothing else: validation's pass for them,
 * apart from the patterns, so that what's said of a key shape is the same whether or not it's one of them.
 */
export function ownValuesIn(files: Files, own: OwnValue[]): Finding[] {
  const out: Finding[] = [];
  const named = ownNamed(own);
  const mine = [...named.keys()].sort((a, b) => b.length - a.length);
  for (const [file, data] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b))) {
    if (data.includes(0)) {
      out.push(...ownInBinary(file, data, named));
      continue;
    }
    dec
      .decode(data)
      .split("\n")
      .forEach((text, i) => {
        for (const v of mine) if (text.includes(v)) out.push({ file, line: i + 1, kind: named.get(v)!.kind, label: named.get(v)!.label, masked: mask(v), text: v });
      });
  }
  return out;
}

/** The owner's values to look for, each named, from 6 characters (shorter ones are too common to mean anything). The same value as a key and a setting: a key. */
function ownNamed(own: OwnValue[]): Map<string, { label: string; kind: "secret" | "setting" }> {
  const named = new Map<string, { label: string; kind: "secret" | "setting" }>();
  for (const o of own) {
    const v = typeof o === "string" ? { value: o, label: "One of your own stored values", kind: "secret" as const } : { value: o.value, label: o.label, kind: o.kind ?? "secret" };
    if (v.value.length >= 6 && (!named.has(v.value) || (v.kind === "secret" && named.get(v.value)!.kind !== "secret"))) named.set(v.value, { label: v.label, kind: v.kind });
  }
  return named;
}

/** The line `at` (a byte offset) is on. */
const lineAt = (data: Uint8Array, at: number) => {
  let line = 1;
  for (let i = data.indexOf(10); i >= 0 && i < at; i = data.indexOf(10, i + 1)) line++;
  return line;
};

/** The owner's values in a binary file (one with a NUL byte), byte for byte. */
function ownInBinary(file: string, data: Uint8Array, named: Map<string, { label: string; kind: "secret" | "setting" }>): Finding[] {
  return [...named.keys()].flatMap((v) => {
    const at = indexOfBytes(data, enc.encode(v));
    return at < 0 ? [] : [{ file, line: lineAt(data, at), ...named.get(v)!, masked: mask(v), text: v }];
  });
}

/** Key shapes in a binary file, read byte for byte (a key is ASCII wherever it's kept): not the long random strings or personal data, which binary data is full of. */
function shapesInBinary(file: string, data: Uint8Array): Finding[] {
  const text = latin1.decode(data);
  return KEYS.flatMap(([label, re]) => [...text.matchAll(re)].map((m): Finding => ({ file, line: lineAt(data, m.index), kind: "key", label, masked: mask(m[0]), text: m[0] })));
}
