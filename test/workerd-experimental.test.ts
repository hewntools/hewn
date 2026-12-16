// SPDX-License-Identifier: AGPL-3.0-or-later
// What workerd's "experimental" flag gives a tool's code, on the pinned workerd. Tool isolates have the flag for
// the size limit of their data (capability-guard.ts), and the guard takes away what the flag adds. A tool's isolate
// as Hewn starts it (its flags, the guard) is compared with one started as before the limit (nodejs_compat only):
// every global, the state's own objects (ctx, storage, sql, a cursor, its entrypoint's Fetcher and context) and
// what each builtin module exports. A workerd whose flag adds something else fails here, with what it adds.
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { workerdBinary } from "@hewntools/cli/app-dir.ts";
import { buildHostFiles } from "@hewntools/cli/supervisor/bundle.ts";
import { freePort } from "./workerd-helpers.ts";

/**
 * What tool code sees with the flag, --expose-gc and the guard that it doesn't see without them: on a socket (one
 * connect() hands back, before it knows whether the connection opens), `protocol` ("tcp" or "udp", read only) and
 * `proxyTo` (two pipes between that socket and another the tool holds: no new way out, connect() still goes through the
 * tool's own outbound), which only a socket reaches, so the guard would have to open one to take them; and a `gc`
 * global that is undefined and read-only (V8 makes the one --expose-gc adds non-configurable; the guard takes its value
 * away). On workerd 1.20261201.1, `mapVirtualHost` on a context is there without the flag too (it routes a host name
 * to a Fetcher, and the only Fetchers a tool holds are its own), so it's no longer the flag's.
 */
const ADDED = [
  "globalThis.gc",
  "socket^.constructor.prototype.protocol",
  "socket^.constructor.prototype.proxyTo",
  "socket^.protocol",
  "socket^.proxyTo",
  "socket^.proxyTo.length",
  "socket^.proxyTo.name",
];
/** And what it no longer sees: nested facets, and deleteAll (the guard's own, flag or not). */
const REMOVED = [
  "ctx.facets",
  "ctx.facets^.Symbol(Symbol.toStringTag)",
  "ctx.facets^.Symbol(cloudflare:internal-class)",
  "ctx.facets^.Symbol(kResourceTypeInspect)",
  "ctx.facets^.abort",
  "ctx.facets^.clone",
  "ctx.facets^.constructor",
  "ctx.facets^.delete",
  "ctx.facets^.get",
  "ctx.storage^.deleteAll",
  "storage^.constructor.prototype.deleteAll",
  "storage^.deleteAll",
  "storage^.deleteAll.length",
  "storage^.deleteAll.name",
];

// The tool's side: the guard runs as in capability-main.ts, then everything reachable is listed.
const PROBE = `
import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import { lockStorage } from "./hewn-guard.js";
import MODULES from "./modules.js";
const objectish = (v) => v !== null && (typeof v === "object" || typeof v === "function");
function* levels(o) {
  for (let p = o, i = 0; p && p !== Object.prototype && p !== Function.prototype; p = Object.getPrototypeOf(p), i++) yield [p, "^".repeat(i)];
}
// Every key on a root and its prototypes, and on the objects and classes those hold (one level down).
function surface(roots) {
  const out = new Set();
  const add = (o, label) => { for (const [p, up] of levels(o)) for (const k of Reflect.ownKeys(p)) out.add(label + up + "." + String(k)); };
  for (const [label, root] of roots) {
    add(root, label);
    for (const [p, up] of levels(root)) for (const k of Reflect.ownKeys(p)) {
      let v;
      try { v = Reflect.get(p, k, root); } catch { continue; }
      if (!objectish(v) || v === root) continue;
      add(v, label + up + "." + String(k));
      if (typeof v === "function" && objectish(v.prototype)) add(v.prototype, label + up + "." + String(k) + ".prototype");
    }
  }
  return [...out];
}
export class Probe extends DurableObject {
  constructor(ctx, env) {
    lockStorage(ctx);
    super(ctx, env);
  }
  async surface() {
    const { storage } = this.ctx;
    // A socket, as a tool's connect() hands one back before it knows whether the connection opens (it doesn't here).
    let socket;
    try {
      socket = (await import("cloudflare:sockets")).connect("192.0.2.1:9");
      socket.opened.catch(() => {});
    } catch {}
    const roots = [["globalThis", globalThis], ["ctx", this.ctx], ["storage", storage], ["sql", storage.sql], ["cursor", storage.sql.exec("SELECT 0")], ["fetcher", this.ctx.exports.default], ["signal", new AbortController().signal], ...(socket ? [["socket", socket]] : [])];
    const modules = [];
    for (const m of MODULES) {
      let ns;
      try { ns = await import(m); } catch { continue; }
      for (const k of Object.keys(ns)) modules.push(m + ":" + k);
    }
    return [...surface(roots), ...(await this.ctx.exports.default.surface()), ...modules].sort();
  }
}
export default class extends WorkerEntrypoint {
  surface() {
    return surface([["entrypointCtx", this.ctx]]);
  }
}
`;

const MODULES = [
  ...builtinModules.filter((m) => !m.startsWith("_")).map((m) => (m.startsWith("node:") ? m : `node:${m}`)),
  ...["sockets", "workers", "durable-objects", "email", "workflows", "pipelines", "node"].map((m) => `cloudflare:${m}`),
  ...["fuzzilli", "stdin", "unsafe", "unsafe-eval"].map((m) => `workerd:${m}`),
];

let dir: string;
const children: ChildProcess[] = [];
const surfaces: { before?: string[]; now?: string[] } = {};

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "hewn-experimental-"));
  mkdirSync(join(dir, "do"));
  // The tool isolates' compatibility date and flags, as the tools process (tools-worker.ts) starts them.
  const worker = readFileSync(join(import.meta.dirname, "..", "packages", "host-workerd", "src", "tools-worker.ts"), "utf8");
  const date = /const COMPAT_DATE = "([^"]+)"/.exec(worker)![1];
  const flags = JSON.parse(/compatibilityFlags: (\["nodejs_compat"[^\]]*\]),\s*allowExperimental: true/.exec(worker)![1]) as string[];
  assert.ok(flags.includes("experimental"), flags.join(", "));
  const guard = (await buildHostFiles())["capability-guard.js"];
  writeFileSync(
    join(dir, "main.js"),
    `import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
const NOW = ${JSON.stringify({ date, flags, guard, probe: PROBE, modules: MODULES })};
export class Host extends DurableObject {
  async fetch(req) {
    const now = new URL(req.url).pathname === "/now";
    const key = now ? "now" : "before";
    const worker = this.env.LOADER.get(key, () => ({
      compatibilityDate: NOW.date,
      compatibilityFlags: now ? NOW.flags : ["nodejs_compat"],
      allowExperimental: now,
      mainModule: "probe.js",
      modules: { "probe.js": NOW.probe, "hewn-guard.js": now ? NOW.guard : "export function lockStorage() {}", "hewn-limit.js": "export default 1048576;", "modules.js": "export default " + JSON.stringify(NOW.modules) + ";" },
      env: {},
      // As a tool's: a Fetcher with a fetch handler only (Hewn's Egress), through which connect() fails once tried.
      globalOutbound: this.ctx.exports.Outbound({}),
    }));
    const probe = this.ctx.facets.get(key, () => ({ class: worker.getDurableObjectClass("Probe") }));
    return Response.json(await probe.surface());
  }
}
export class Outbound extends WorkerEntrypoint {
  fetch() {
    return new Response("no", { status: 403 });
  }
}
export default { fetch: (req, env) => env.HOST.get(env.HOST.idFromName("host")).fetch(req) };
`,
  );
  // Two workerds: the baseline as a tool ran before the limit (no flag, no guard, no --expose-gc), and one as the tools'
  // process runs now (the flag, the guard, and --expose-gc for its release of replaced isolates).
  const serve = async (which: "before" | "now") => {
    const port = await freePort();
    mkdirSync(join(dir, `do-${which}`), { recursive: true });
    writeFileSync(
      join(dir, `${which}.capnp`),
      `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [ (name = "main", worker = .host), (name = "do", disk = (path = ${JSON.stringify(join(dir, `do-${which}`))}, writable = true)) ],
  sockets = [ (name = "http", address = "127.0.0.1:${port}", http = (), service = "main") ],${which === "now" ? `\n  v8Flags = ["--expose-gc"],` : ""}
);
const host :Workerd.Worker = (
  modules = [ (name = "main.js", esModule = embed "main.js") ],
  compatibilityDate = ${JSON.stringify(date)},
  compatibilityFlags = ["experimental"],
  durableObjectNamespaces = [ (className = "Host", uniqueKey = "host", enableSql = true) ],
  durableObjectStorage = (localDisk = "do"),
  bindings = [ (name = "HOST", durableObjectNamespace = "Host"), (name = "LOADER", workerLoader = (id = "tools")) ],
);
`,
    );
    const child = spawn(workerdBinary(), ["serve", "--experimental", join(dir, `${which}.capnp`)], { stdio: ["ignore", "ignore", "pipe"] });
    children.push(child);
    let stderr = "";
    child.stderr!.on("data", (b: Buffer) => void (stderr += b));
    for (let i = 0; ; i++) {
      const res = await fetch(`http://127.0.0.1:${port}/${which}`).catch(() => undefined);
      if (res?.ok) return void (surfaces[which] = (await res.json()) as string[]);
      if (res || i > 100) throw new Error(`${which}: ${res ? `${res.status} ${await res.text()}` : "workerd didn't start"}\n${stderr}`);
      await new Promise((r) => setTimeout(r, 100));
    }
  };
  await serve("before");
  await serve("now");
});

after(() => {
  for (const c of children) c.kill();
  rmSync(dir, { recursive: true, force: true });
});

test("the experimental flag gives a tool's code nothing the guard doesn't take away, but a gc that's undefined and a socket's protocol and proxyTo", () => {
  const before = new Set(surfaces.before), now = new Set(surfaces.now);
  // The probe really looked: globals, storage, builtin modules.
  for (const k of ["globalThis^.fetch", "sql^.exec", "cursor^.toArray", "socket^.close", "node:buffer:Buffer", "cloudflare:sockets:connect"]) assert.ok(before.has(k) && now.has(k), k);
  const added = [...now].filter((k) => !before.has(k)).sort();
  const removed = [...before].filter((k) => !now.has(k)).sort();
  assert.deepEqual({ added, removed }, { added: ADDED, removed: REMOVED });
});
