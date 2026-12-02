// SPDX-License-Identifier: AGPL-3.0-or-later
// The schema fuzz's inputs: from an operation's input schema, inputs its schema accepts (the host refuses the rest with
// invalid_input before the tool's code runs), the edges a tool's code most often forgets. No randomness: the same
// schema gives the same inputs, so a failure can be named and tried again.
import { CALL_TIMEOUT_MS, ENGINE_ERRORS, type KeysSince } from "./abi.ts";
import { PlatformError } from "./errors.ts";
import { compileSchema, type JSONSchema, type OperationManifest, opKey } from "./manifest.ts";

/** At most this many inputs per operation. */
export const FUZZ_INPUTS_PER_OPERATION = 12;
/** The long string's length (10 KB of ASCII). */
export const FUZZ_LONG_STRING = 10 * 1024;
/**
 * What the generator takes on, so a schema an agent wrote can't hold the platform up (it runs in Hewn, not the tool):
 * the properties whose edges are tried, the items a list may need, the candidates checked against the schema.
 */
const MAX_PROPERTIES = 64;
const MAX_MIN_ITEMS = 100;
const MAX_CHECKED = 200;
/** The most one value may weigh as JSON, nested lists and objects counted whole (a bigger one isn't made). */
const MAX_VALUE_BYTES = 1_000_000;
/** The edges go on a base at most this big (the input with every field set, else the minimal one, else none). */
const MAX_BASE_BYTES = 64 * 1024;
/** What one operation's candidates may weigh in all as they're checked against its schema (past it, the rest aren't made). */
const MAX_CHECKED_BYTES = 4_000_000;
const weight = (v: unknown) => (v === undefined ? 0 : (JSON.stringify(v)?.length ?? 0));

/** One input, and how a person reads it ("the 10 KB input in `title`"): validation names it when the call fails. */
export interface FuzzInput {
  label: string;
  input: Record<string, unknown>;
}

type Schema = Record<string, unknown>;
const isSchema = (s: unknown): s is Schema => !!s && typeof s === "object" && !Array.isArray(s);
const typesOf = (s: Schema): string[] => (Array.isArray(s.type) ? (s.type as string[]) : typeof s.type === "string" ? [s.type] : []);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

const LONG = "fuzz input 0123456789 ".repeat(Math.ceil(FUZZ_LONG_STRING / 22)).slice(0, FUZZ_LONG_STRING);
const UNICODE = "Ünïcödé ✓ 漢字 Ελληνικά עברית 🎉👩‍💻";
/** The first `n` characters (code points, as JSON Schema counts them) of a string. */
const head = (text: string, n: number) => [...text].slice(0, n).join("");
/** A value each string format accepts. */
const FORMATS: Record<string, string> = {
  date: "2026-01-31",
  "date-time": "2026-01-31T12:00:00Z",
  time: "12:00:00Z",
  duration: "P1D",
  email: "someone@example.com",
  "idn-email": "someone@example.com",
  hostname: "example.com",
  "idn-hostname": "example.com",
  ipv4: "192.0.2.1",
  ipv6: "2001:db8::1",
  uri: "https://example.com/",
  "uri-reference": "https://example.com/",
  iri: "https://example.com/",
  "iri-reference": "https://example.com/",
  url: "https://example.com/",
  uuid: "00000000-0000-4000-8000-000000000000",
  "json-pointer": "/a",
  regex: "a",
};

/** The branches of oneOf/anyOf (none: the schema itself). */
const branches = (s: Schema): Schema[] => {
  for (const k of ["oneOf", "anyOf"]) if (Array.isArray(s[k])) return (s[k] as unknown[]).filter(isSchema).map((b) => ({ ...b, ...Object.fromEntries(Object.entries(s).filter(([key]) => key !== k)) }));
  return [s];
};
const nullable = (s: Schema) => typesOf(s).includes("null") || s.const === null || (Array.isArray(s.enum) && s.enum.includes(null));
/** The branch a value is made from: the first of oneOf/anyOf that isn't only null, else the schema itself. */
function branch(s: Schema): Schema {
  const all = branches(s);
  return all.find((b) => !(typesOf(b).length === 1 && typesOf(b)[0] === "null")) ?? all[0] ?? s;
}

/** An ordinary value the schema accepts (undefined when none can be made): its example, default, const or first enum value, else one by its type. */
function typical(raw: unknown, depth = 0, every = false, room = MAX_VALUE_BYTES): unknown {
  if (!isSchema(raw) || depth > 6 || room <= 0) return undefined;
  const s = branch(raw);
  if (Array.isArray(s.examples) && s.examples.length) return s.examples[0];
  if ("default" in s) return s.default;
  if ("const" in s) return s.const;
  if (Array.isArray(s.enum) && s.enum.length) return s.enum[0];
  const type = typesOf(s).find((t) => t !== "null") ?? (s.properties ? "object" : s.items ? "array" : typesOf(s)[0]);
  switch (type) {
    case "string": {
      if (typeof s.format === "string" && FORMATS[s.format]) return FORMATS[s.format];
      const min = num(s.minLength) ?? 0;
      const max = num(s.maxLength);
      if (min > FUZZ_LONG_STRING || min + 2 > room) return undefined;
      const base = "sample".padEnd(min, "x");
      return max !== undefined ? base.slice(0, max) : base;
    }
    case "integer":
    case "number": {
      let v = type === "integer" ? 1 : 1.5;
      const lo = num(s.minimum) ?? (num(s.exclusiveMinimum) !== undefined ? num(s.exclusiveMinimum)! + 1 : undefined);
      const hi = num(s.maximum) ?? (num(s.exclusiveMaximum) !== undefined ? num(s.exclusiveMaximum)! - 1 : undefined);
      if (lo !== undefined && v < lo) v = type === "integer" ? Math.ceil(lo) : lo;
      if (hi !== undefined && v > hi) v = type === "integer" ? Math.floor(hi) : hi;
      return v;
    }
    case "boolean":
      return true;
    case "null":
      return null;
    case "array": {
      // With every field set, a list has one item at least (an empty one is an edge of its own).
      const n = Math.max(num(s.minItems) ?? 0, every ? 1 : 0);
      if (n > MAX_MIN_ITEMS) return undefined;
      // Each item gets its share of the room left, so nothing bigger than the room is ever made, however deep.
      const item = typical(s.items, depth + 1, every, n ? Math.floor(room / n) - 1 : room);
      if (item === undefined) return n ? undefined : [];
      if (n * (weight(item) + 1) > room) return undefined;
      return Array.from({ length: n }, () => item);
    }
    case "object":
      return objectOf(s, depth, every, room);
    default:
      return undefined;
  }
}

/**
 * An object the schema accepts: its required properties, or (`every`) all of them, each a typical value, within the
 * weight budget (an optional one past it is left out; a required one past it: none can be made).
 */
function objectOf(s: Schema, depth: number, every: boolean, room = MAX_VALUE_BYTES): Record<string, unknown> | undefined {
  const props = isSchema(s.properties) ? s.properties : {};
  const required = new Set(Array.isArray(s.required) ? (s.required as string[]) : []);
  const out: Record<string, unknown> = {};
  let optional = 0;
  let total = 2;
  for (const [name, p] of Object.entries(props)) {
    if (!required.has(name) && (!every || ++optional > MAX_PROPERTIES)) continue;
    // Made within the room left, so an optional property too big for it is never built in full.
    const v = typical(p, depth + 1, every, room - total - name.length - 4);
    if (v === undefined) continue;
    const w = weight(v) + name.length + 4;
    if (total + w > room) {
      if (required.has(name)) return undefined;
      continue;
    }
    total += w;
    out[name] = v;
  }
  return out;
}

/** The edges of one property's schema, most telling first: what a tool's code most often forgets. */
function edges(name: string, raw: unknown): { label: string; value: unknown }[] {
  if (!isSchema(raw)) return [];
  const s = branch(raw);
  const at = `in \`${name}\``;
  const types = typesOf(s);
  const out: { label: string; value: unknown }[] = [];
  // null through any branch that allows it (a nullable anyOf/oneOf included).
  if (branches(raw).some(nullable)) out.push({ label: `null ${at}`, value: null });
  if (Array.isArray(s.enum)) for (const v of s.enum.slice(1, MAX_PROPERTIES)) out.push({ label: `${JSON.stringify(v)} ${at}`, value: v });
  // A pattern is the schema's own word on its strings (and a regex given long input can take its time): none made here.
  if (typeof s.pattern !== "string" && (types.includes("string") || (!types.length && (s.minLength !== undefined || s.maxLength !== undefined)))) {
    const min = num(s.minLength) ?? 0;
    const max = num(s.maxLength);
    out.push({ label: `the empty string ${at}`, value: "" });
    if (min > 0 && min <= FUZZ_LONG_STRING) out.push({ label: `the shortest string ${at} (${min} characters)`, value: "x".repeat(min) });
    if (max === undefined || max >= FUZZ_LONG_STRING) out.push({ label: `the 10 KB input ${at}`, value: LONG });
    else out.push({ label: `the longest string ${at} (${max} characters)`, value: LONG.slice(0, max) });
    out.push({ label: `unicode and emoji ${at}`, value: max !== undefined ? head(UNICODE, max) : UNICODE });
  }
  if (types.includes("integer") || types.includes("number")) {
    const lo = num(s.minimum);
    const hi = num(s.maximum);
    out.push({ label: `0 ${at}`, value: 0 }, { label: `-1 ${at}`, value: -1 });
    if (lo !== undefined && lo !== 0 && lo !== -1) out.push({ label: `the minimum ${at} (${lo})`, value: lo });
    if (hi !== undefined && hi !== 0 && hi !== -1) out.push({ label: `the maximum ${at} (${hi})`, value: hi });
  }
  if (types.includes("boolean")) out.push({ label: `false ${at}`, value: false });
  if (types.includes("array") || (!types.length && s.items)) out.push({ label: `an empty list ${at}`, value: [] });
  if (types.includes("object") || (!types.length && s.properties)) out.push({ label: `an empty object ${at}`, value: {} });
  return out;
}

/**
 * The fuzz's inputs for one operation, at most FUZZ_INPUTS_PER_OPERATION, each one its schema accepts: the schema's
 * own examples, the minimal input (its required properties only), the input with every property set, then each
 * property's edges in turn (null where it's allowed, the empty string, a 10 KB string, unicode and emoji, 0, -1, the
 * minimum and maximum, an empty list or object), set in the input with every property, taking one edge of each
 * property before the next of any, so every property gets some.
 */
export function fuzzInputs(inputSchema: JSONSchema): FuzzInput[] {
  return fuzzPlan(inputSchema).inputs;
}

/**
 * fuzzInputs, with how many of the schema's properties had no edge tried: past the first 64, too big to make (a list
 * needing over 100 items, a string over 10 KB, a value over 1 MB), or with a pattern (not the 12 inputs' cap).
 */
export function fuzzPlan(inputSchema: JSONSchema): { inputs: FuzzInput[]; untried: number; cut?: true } {
  const schema = isSchema(inputSchema) ? inputSchema : {};
  const accepts = compileSchema(inputSchema);
  const out: FuzzInput[] = [];
  const seen = new Set<string>();
  let checked = 0;
  let bytes = 0;
  /** True when it was taken (one the schema accepts, not seen yet). */
  const add = (label: string, input: unknown): boolean => {
    if (out.length >= FUZZ_INPUTS_PER_OPERATION || checked >= MAX_CHECKED || !input || typeof input !== "object" || Array.isArray(input)) return false;
    const key = JSON.stringify(input);
    if (seen.has(key)) return false;
    seen.add(key);
    checked++;
    bytes += key.length;
    if (!accepts(input)) return false;
    out.push({ label, input: input as Record<string, unknown> });
    return true;
  };
  const examples = Array.isArray(schema.examples) ? schema.examples.slice(0, FUZZ_INPUTS_PER_OPERATION) : [];
  examples.forEach((e, i) => add(examples.length === 1 ? "the schema's example" : `the schema's example ${i + 1}`, e));
  const minimal = objectOf(schema, 0, false);
  const tookMinimal = add("the minimal input", minimal);
  const full = objectOf(schema, 0, true);
  const tookFull = add("the input with every field set", full);
  // The edges go on a small base, so each candidate is cheap to check: the input with every field set, or the minimal
  // one when the schema refuses that or it's big, or none.
  const small = (v: Record<string, unknown> | undefined) => v !== undefined && weight(v) <= MAX_BASE_BYTES;
  const base = (tookFull && small(full) ? full : small(minimal) ? minimal : small(full) ? full : undefined) ?? {};
  const all = isSchema(schema.properties) ? Object.entries(schema.properties) : [];
  const props = all.slice(0, MAX_PROPERTIES);
  // One edge of each property per round, made as it's reached; one the schema refuses doesn't take the property's turn.
  const pending = props.map(([name, p]) => ({ name, list: edges(name, p), next: 0, took: false }));
  while (out.length < FUZZ_INPUTS_PER_OPERATION && checked < MAX_CHECKED && bytes < MAX_CHECKED_BYTES && pending.some((x) => x.next < x.list.length)) {
    for (const x of pending) {
      while (x.next < x.list.length && out.length < FUZZ_INPUTS_PER_OPERATION && checked < MAX_CHECKED && bytes < MAX_CHECKED_BYTES) {
        const e = x.list[x.next++];
        if (add(e.label, { ...base, [x.name]: e.value })) {
          x.took = true;
          break;
        }
      }
    }
  }
  // Left out by the bounds or the schema's own patterns: past the first 64, or every edge made for it gone through
  // with none taken (none made, or the schema refused them all); not the ones the 12 inputs' cap stopped short of.
  const untried = all.length - props.length + pending.filter((x) => !x.took && x.next >= x.list.length).length;
  return { inputs: out, untried, ...(bytes >= MAX_CHECKED_BYTES || checked >= MAX_CHECKED ? { cut: true as const } : {}) };
}

/** The fuzz's own bounds: a bound reached stops it there (what wasn't tried is named), and fails nothing. */
export const FUZZ_OPERATION_MS = 5_000;
export const FUZZ_TOOL_MS = 60_000;
/** A call started near the tool's bound may run this much past it before it's stopped (a stop there fails nothing). */
const FUZZ_GRACE_MS = 5_000;
/**
 * Whether a call's errors, a refused output and its deadline are judged after it reached past its input (the network,
 * a secret, a setting, another tool, the model): it gets none of those here, so they aren't the input's then. A read
 * that adds or removes rows when called again is judged either way. The owner's ruling (0.4.13): off.
 */
export const FUZZ_JUDGES_AFTER_REACH = false;

/**
 * What the fuzz needs from validation: one call by its deadline (`until`; failing as the host fails it), the tool's
 * keys (`mark` snapshots them in the copy, `since` compares, abi.ts), a pause between calls (which throws to stop it),
 * and the operations not to call (`skip`: they stalled before).
 */
export interface FuzzDeps {
  /** Only these operations' problems fail (the rest are noted); unset: every operation's. */
  judge?: Set<string>;
  /** `judged`: whether this operation's problems fail (validation excuses a stall in one that doesn't, stalls.ts). */
  call(op: OperationManifest, input: FuzzInput, until: number, judged: boolean): Promise<unknown>;
  mark(): Promise<unknown>;
  since(): Promise<KeysSince>;
  between(): Promise<void>;
  skip?: Set<string>;
  now?: () => number;
}

/** What the fuzz found (`problems`, each failing the candidate), what it noted, and how much it did. */
export interface FuzzReport {
  problems: string[];
  notes: string[];
  operations: number;
  calls: number;
  /** A call stalled (the stall rule, told by stalls.ts): the fuzz stopped there. */
  stalled?: true;
}

const RANK: Record<string, number> = { read: 0, write: 1, destructive: 2 };

/** How the tool's data changed since its keys were marked, in words ("`runs` went from 3 to 4 rows"): rows added or removed, or keys changed. */
export function keysChanged(k: KeysSince): string[] {
  const out: string[] = [];
  for (const [t, x] of Object.entries(k.tables)) {
    const after = x.gone ? 0 : (x.after ?? 0);
    if (after !== x.before) out.push(`\`${t}\` went from ${x.before} to ${after} rows`);
    else if (x.kept !== null && x.kept !== x.before) out.push(`\`${t}\`'s keys changed`);
  }
  for (const [t, n] of Object.entries(k.added)) if (n) out.push(`\`${t}\` went from 0 to ${n} rows`);
  if (!out.length && k.rows.now !== k.rows.before) out.push(`its rows went from ${k.rows.before} to ${k.rows.now}`);
  return out;
}

/** What a call's error says the fuzz should make of it (the host's marks on it, `thrown` only as an engine error's name). */
function readError(e: PlatformError) {
  const d = (e.details && typeof e.details === "object" && !Array.isArray(e.details) ? e.details : {}) as Record<string, unknown>;
  const thrown = typeof d.thrown === "string" && d.thrown.length <= 40 && ENGINE_ERRORS.includes(d.thrown) ? d.thrown : undefined;
  return { stalled: d.stalled === true, heldUp: d.heldUp === true, crashed: d.crashed === true, neverAnswers: d.neverAnswers === true, reached: d.reached === true || (e as { reached?: unknown }).reached === true, thrown };
}

/**
 * Hewn's schema fuzz: each operation called with the inputs its schema accepts (fuzzInputs), reads first, then writes,
 * destructive ones last, on a copy that is thrown away after. A read is called twice with each input, and its second
 * call must leave the rows as the first left them. Fails, naming the operation and the input: an output its
 * outputSchema refuses, a crash (an error the JS engine raised, ENGINE_ERRORS, or the isolate stopping), a call past
 * its deadline, a read that adds or removes rows when called again. Not a failure: an error the tool threw itself
 * (its refusal), or anything after the call reached for the network, a secret, a setting, another tool or the model
 * (FUZZ_JUDGES_AFTER_REACH; a read is still held to its rows). One problem per operation is enough. A stall stops it
 * (stalls.ts fails the run).
 */
export async function fuzz(operations: OperationManifest[], d: FuzzDeps): Promise<FuzzReport> {
  const now = d.now ?? Date.now;
  const report: FuzzReport = { problems: [], notes: [], operations: 0, calls: 0 };
  const judged = (op: OperationManifest) => !d.judge || d.judge.has(opKey(op.name, op.version));
  // The operations this build answers for first (a widgets build's new ones), so the others can't use up the time.
  const ops = operations.map((op, i) => ({ op, i })).sort((a, b) => Number(judged(b.op)) - Number(judged(a.op)) || (RANK[a.op.sideEffect] ?? 1) - (RANK[b.op.sideEffect] ?? 1) || a.i - b.i);
  const toolEnd = now() + FUZZ_TOOL_MS;
  const notReached: string[] = [];
  let measuring = true;
  /** One call: fine (`ok`, or a refusal), a problem in words, out of the tool's time (`over`), or the stall that stops it. */
  const attempt = async (op: OperationManifest, f: FuzzInput, net: Set<string>): Promise<{ ok: boolean; problem?: string; stop?: true; over?: true }> => {
    const key = opKey(op.name, op.version);
    const started = now();
    const until = Math.min(started + CALL_TIMEOUT_MS, toolEnd + FUZZ_GRACE_MS);
    report.calls++;
    try {
      await d.call(op, f, until, judged(op));
      return { ok: true };
    } catch (e) {
      if (!(e instanceof PlatformError)) return { ok: false };
      const x = readError(e);
      if (x.stalled) return { ok: false, stop: true };
      if (x.heldUp) return { ok: false };
      if (x.crashed) return { ok: false, problem: `${key} crashed on ${f.label}: its isolate stopped (${e.message})` };
      const excused = x.reached && !FUZZ_JUDGES_AFTER_REACH;
      const timedOut = /timed out \(call chain deadline\)$/.test(e.message);
      // Stopped by the fuzz's own bound, not the call's deadline: out of time, nothing failed.
      if (timedOut && until < started + CALL_TIMEOUT_MS) return { ok: false, over: true };
      if (excused && (timedOut || x.neverAnswers || e.code === "invalid_output" || x.thrown)) {
        net.add(key);
        return { ok: false };
      }
      if (e.code === "invalid_output") {
        const why = Array.isArray(e.details) ? (e.details as string[]).slice(0, 3).join("; ") : "";
        return { ok: false, problem: `${key} returned output its outputSchema refuses, on ${f.label}${why ? `: ${why}` : ""}` };
      }
      if (timedOut) return { ok: false, problem: `${key} ran past its deadline (${CALL_TIMEOUT_MS / 1000} s), on ${f.label}` };
      if (x.neverAnswers) return { ok: false, problem: `${key} never answers, on ${f.label}: its code waits on a promise nothing settles` };
      if (x.thrown) {
        const what = e.message.replace(new RegExp(`^${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} failed: `), "");
        return { ok: false, problem: `${key} crashed on ${f.label}: ${x.thrown}: ${what}` };
      }
      return { ok: false };
    }
  };
  /** A stall ends the fuzz: the build's (stalls.ts failed it), or, in an operation it doesn't answer for, a note. */
  const stopped = (op: OperationManifest, f: FuzzInput): FuzzReport => {
    if (judged(op)) return { ...report, stalled: true };
    report.notes.push(`${opKey(op.name, op.version)} worked too long without a pause on ${f.label}; it went live before, so it doesn't fail this build, and the fuzz stopped there`);
    return report;
  };
  let over = false;
  for (const { op } of ops) {
    const key = opKey(op.name, op.version);
    // A problem of an operation this build doesn't answer for (a widgets build's old ones) is noted, not failed.
    const problem = (p: string) => (d.judge && !d.judge.has(key) ? report.notes.push(`not failed (it went live before): ${p}`) : report.problems.push(p));
    if (over || now() >= toolEnd) {
      notReached.push(key);
      continue;
    }
    if (d.skip?.has(key)) {
      report.notes.push(`${key} left out (it stalled before)`);
      continue;
    }
    // Making the inputs runs here, in Hewn, on a schema anyone may have written: whatever it does, a note.
    let plan: { inputs: FuzzInput[]; untried: number; cut?: true };
    try {
      plan = fuzzPlan(op.inputSchema);
    } catch (e) {
      report.notes.push(`no input could be made for ${key} from its inputSchema (${(e as Error).message})`);
      continue;
    }
    const inputs = plan.inputs;
    if (plan.cut) report.notes.push(`${key}: its inputs stopped at what the fuzz checks against a schema (${MAX_CHECKED} candidates, ${MAX_CHECKED_BYTES / 1_000_000} MB)`);
    if (plan.untried) report.notes.push(`${key}: ${plan.untried} of its properties got no input of their own (past the first ${MAX_PROPERTIES}, too big to make, with a pattern, or every one refused)`);
    if (!inputs.length) {
      report.notes.push(`no input could be made for ${key} from its inputSchema`);
      continue;
    }
    report.operations++;
    const opEnd = Math.min(now() + FUZZ_OPERATION_MS, toolEnd);
    const net = new Set<string>();
    for (const [i, f] of inputs.entries()) {
      if (now() >= opEnd) {
        report.notes.push(`${key}: ${inputs.length - i} of its ${inputs.length} inputs not tried (the fuzz's ${opEnd === toolEnd ? `${FUZZ_TOOL_MS / 1000} s for the tool` : `${FUZZ_OPERATION_MS / 1000} s for an operation`})`);
        break;
      }
      await d.between();
      const first = await attempt(op, f, net);
      if (first.stop) return stopped(op, f);
      if (first.over) {
        over = true;
        report.notes.push(`${key}: stopped on ${f.label}, at the fuzz's ${FUZZ_TOOL_MS / 1000} s for the tool`);
        break;
      }
      if (first.problem) {
        problem(first.problem);
        break;
      }
      if (op.sideEffect !== "read" || !first.ok || !measuring) continue;
      // The data after the first call, then after the second: a read leaves its rows as they were.
      try {
        await d.mark();
      } catch (e) {
        measuring = false;
        report.notes.push(`whether its reads leave the data as it was wasn't measured (${(e as Error).message})`);
        continue;
      }
      await d.between();
      const second = await attempt(op, f, net);
      if (second.stop) return stopped(op, f);
      let changed: string[] = [];
      try {
        changed = keysChanged(await d.since());
      } catch (e) {
        measuring = false;
        report.notes.push(`whether its reads leave the data as it was wasn't measured (${(e as Error).message})`);
      }
      if (second.over) {
        over = true;
        report.notes.push(`${key}: stopped on ${f.label}, at the fuzz's ${FUZZ_TOOL_MS / 1000} s for the tool`);
        break;
      }
      if (second.problem) {
        problem(second.problem);
        break;
      }
      if (changed.length) {
        problem(`${key} isn't idempotent: called again with ${f.label}, it changed the tool's rows (${changed.join("; ")})`);
        break;
      }
    }
    if (net.size) report.notes.push(`${key} reached for the network, a secret, a setting, another tool or the model, which the fuzz doesn't give it: its errors, output and deadline after that aren't judged`);
  }
  if (notReached.length) report.notes.push(`not reached within the fuzz's ${FUZZ_TOOL_MS / 1000} s for the tool: ${notReached.join(", ")}`);
  return report;
}
