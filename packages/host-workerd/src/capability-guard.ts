// SPDX-License-Identifier: AGPL-3.0-or-later
// The first module evaluated in every capability's Dynamic Worker, before the capability's own
// bundle: it sets the size limit of each state's SQLite and keeps the capability's code from
// changing it. It also takes `gc` away (the tools process's --expose-gc), and wraps fetch so the call that fetches is
// known (the schema fuzz reads it, abi.ts Thrown).
//
// The limit is SQLite's max_page_count, which SQLite checks on every write that needs a new page,
// whatever the code that writes. Capability code can't run that pragma (workerd's SQL authorizer
// refuses it); workerd offers it only as `sql.setMaxPageCountForTest`, to code run with the
// "experimental" flag, which these isolates have for this. `lockStorage` takes that method off
// SqlStorage's prototype the first time a facet starts here, before any capability code holds a
// storage object, and keeps it to itself; with it go the other members the flag adds to storage,
// and `facets` (each facet would be a database of its own). The flag adds a few things outside
// storage too (workerd's test hooks, and a class for UDP ingress): those go as well, so capability
// code sees what it would see without the flag, except a socket's `protocol` and `proxyTo`, which only a socket
// reaches (test/workerd-experimental.test.ts holds the list, and why they stay). Capability code can import this module
// and patch any global: everything used here once that code has run was captured when this module
// was evaluated, a state that workerd didn't make is refused (DurableObject's constructor checks),
// and calling `lockStorage` again only applies the same limit.
import { DurableObject } from "cloudflare:workers";
// @ts-expect-error provided at load time: this isolate's limit in bytes (`export default <n>`)
import LIMIT from "./hewn-limit.js";

/** SQLite's page size in workerd. */
const PAGE = 4096;

const apply = Reflect.apply;
const construct = Reflect.construct;
const State = DurableObject;
const protoOf = Object.getPrototypeOf;
const own = Object.getOwnPropertyDescriptor;

const defineProperty = Object.defineProperty;
const floor = Math.floor;
const has = WeakSet.prototype.has;
const add = WeakSet.prototype.add;
const Failure = Error;
const ObjectProto = Object.prototype;
const pages = Math.max(1, floor(Number(LIMIT) / PAGE));
const limited = new WeakSet<object>();

/**
 * The tool's fetch, wrapped here, before its code loads (this module is evaluated first), so a fetch it keeps from load
 * time is seen too: capability-main tells the call that's running that it reached for the network (abi.ts Thrown).
 */
let onFetch: (() => void) | undefined;
/** Who to tell when tool code fetches: set once, by capability-main, before any capability code runs. */
export function watchFetches(fn: () => void): void {
  if (!onFetch) onFetch = fn;
}
{
  // Where workerd put it (on globalThis's prototype), with its name and length, so the globals look as they did.
  let owner: object | null = globalThis;
  while (owner && !own(owner, "fetch")) owner = protoOf(owner);
  const found = owner ? own(owner, "fetch") : undefined;
  if (owner && found && typeof found.value === "function") {
    const fetchOf = found.value as typeof fetch;
    const watched = (...args: Parameters<typeof fetch>) => {
      if (onFetch) apply(onFetch, undefined, []);
      return apply(fetchOf, globalThis, args);
    };
    defineProperty(watched, "name", { value: fetchOf.name });
    defineProperty(watched, "length", { value: fetchOf.length });
    defineProperty(owner, "fetch", { ...found, value: watched });
  }
}

/** Members taken off each new state's objects: the experimental flag's, and nested facets. */
const INSTANCE: [string, string[]][] = [
  ["ctx", ["facets", "primaryStub"]],
  ["storage", ["primary"]],
];
/** Methods taken off the prototypes, wherever along the chain workerd put them, once per isolate. */
const PROTOTYPE: [string, string[]][] = [
  ["sql", ["setMaxPageCountForTest", "ingest", "prepare"]],
  ["storage", ["snapshot", "waitForBookmark", "onNextSessionRestore", "deleteAll"]],
  ["cursor", ["reusedCachedQueryForTest"]],
  ["fetcher", ["getRpcMethodForTestOnly"]],
];

let setMax: ((pages: number) => void) | undefined;

/** Delete `names` from `on` and check they're gone (a member that stays means no limit can hold). */
function strip(on: Record<string, unknown>, names: string[]) {
  for (let i = 0; i < names.length; i++) {
    const name = names[i];
    if (own(on, name)) delete on[name];
    if (own(on, name)) throw new Failure(`can't limit this tool's data: ${name} stays`);
  }
}

/** `strip` on each of `on`'s prototypes. */
function stripProtos(on: object, names: string[]) {
  for (let p = protoOf(on); p !== null && p !== ObjectProto; p = protoOf(p)) strip(p, names);
}

// The flag's additions any code here can reach: before the capability's own bundle runs.
strip(protoOf(globalThis), ["Datagram"]);
// The tools process runs with V8's --expose-gc, for its own release of replaced isolates (tools-worker.ts): every
// isolate in it gets a `gc` global, this one too. A tool's code never sees it (with it, it could spend CPU, and
// an exact-timing GC is a known aid to exploiting V8 memory bugs). V8 makes it non-configurable, so it can't be
// deleted: it's made `undefined` and read-only instead (allowed for a writable one). Whatever put it there (own,
// inherited), a tool that can still see a `gc` doesn't start.
if (own(globalThis, "gc")) defineProperty(globalThis, "gc", { value: undefined, writable: false });
if (typeof (globalThis as { gc?: unknown }).gc !== "undefined") throw new Failure("can't take gc away from this tool");
strip(AbortSignal.prototype as unknown as Record<string, unknown>, ["skipReleaseForTest", "getNativeRegistrationCountForTest", "dropRpcTriggersForTest"]);

/** Limit the database of the facet being constructed (call before `super`). */
export function lockStorage(ctx: DurableObjectState): void {
  // Throws unless workerd made `ctx` (a look-alike would hand over a look-alike setMaxPageCountForTest).
  construct(State, [ctx, {}]);
  // Own data properties of objects made for this facet: nothing else has seen them yet.
  const storage = ctx.storage as unknown as Record<string, unknown>;
  const sql = storage.sql as Record<string, unknown>;
  const objects: Record<string, Record<string, unknown>> = { ctx: ctx as unknown as Record<string, unknown>, storage, sql };
  for (let i = 0; i < INSTANCE.length; i++) strip(objects[INSTANCE[i][0]], INSTANCE[i][1]);
  if (!setMax) {
    // The first facet in this isolate: the prototypes are as workerd made them.
    const found = own(protoOf(sql), "setMaxPageCountForTest")?.value;
    if (typeof found !== "function") throw new Failure("can't limit this tool's data: this workerd has no setMaxPageCountForTest");
    // A cursor and a Fetcher (the isolate's own entrypoint) for their prototypes.
    objects.cursor = apply(own(protoOf(sql), "exec")!.value, sql, ["SELECT 0"]);
    objects.fetcher = (ctx as unknown as { exports: Record<string, Record<string, unknown>> }).exports.default;
    for (let i = 0; i < PROTOTYPE.length; i++) stripProtos(objects[PROTOTYPE[i][0]], PROTOTYPE[i][1]);
    setMax = found as (pages: number) => void;
  }
  if (apply(has, limited, [sql])) return;
  apply(setMax, sql, [pages]);
  apply(add, limited, [sql]);
}
