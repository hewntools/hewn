// SPDX-License-Identifier: AGPL-3.0-or-later
// In-process ABI v2 runtime for the Node host (tests and development). No isolation:
// capability code runs in this process. The workerd host is the runtime that isolates.
import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { type AbiDb, applyMigrations, CALL_TIMEOUT_MS, capEntries, countTables, dumpTables, exportedOperations, keysSince, loadTables, markKeys, runOperation, thrownOf } from "@hewntools/core/abi.ts";
import { deadlineOf, deadlineTimer, timedOut } from "@hewntools/core/deadline.ts";
import { PlatformError } from "@hewntools/core/errors.ts";
import type { CapabilityRuntime, CodeRef, StateRef } from "@hewntools/core/ports.ts";

/**
 * How many parameters a statement may have on the workerd host (Durable Object SQL); node:sqlite's own limit is 32,766
 * and Node 24 can't lower it. Held here too, so a tool's code past it fails on this host as it would there, with
 * SQLite's own words.
 */
const MAX_PARAMS = 100;

/** SQLite's IdChar: a letter, digit, `_`, `$`, or any byte past ASCII (tokenize.c). */
const idChar = (c: string | undefined) => !!c && /[A-Za-z0-9_$\u0080-\uffff]/.test(c);

/**
 * A statement's parameters as SQLite's tokenizer (tokenize.c) finds and numbers them: the highest number (`count`; a
 * `?` takes the next, `?NNN` that one, a `$`, `@`, `:` or `#` name the next the first time it's seen, Tcl's `::` and
 * `(…)` suffixes part of the name) and the highest `?NNN` (`numbered`). Strings, quoted names, comments and words
 * (`price$usd`) are skipped. The first statement only: node:sqlite prepares no more, so the rest never runs here, and
 * counting less than workerd might never refuses what it takes.
 */
export function sqlParams(sql: string): { count: number; numbered: number } {
  let count = 0;
  let numbered = 0;
  const names = new Set<string>();
  for (let i = 0; i < sql.length; ) {
    const c = sql[i];
    const close = c === "'" || c === '"' || c === "`" ? c : c === "[" ? "]" : null;
    if (close) {
      // To the closing quote; a doubled one is part of it.
      for (i++; i < sql.length; i++) if (sql[i] === close && !(close !== "]" && sql[i + 1] === close && ++i)) break;
      i++;
    } else if (c === ";") break;
    else if (c === "-" && sql[i + 1] === "-") i = sql.includes("\n", i) ? sql.indexOf("\n", i) + 1 : sql.length;
    else if (c === "/" && sql[i + 1] === "*") i = sql.includes("*/", i + 2) ? sql.indexOf("*/", i + 2) + 2 : sql.length;
    else if (c === "?") {
      let j = i + 1;
      while (/[0-9]/.test(sql[j] ?? "")) j++;
      if (j > i + 1) {
        const n = Number(sql.slice(i + 1, j));
        numbered = Math.max(numbered, n);
        count = Math.max(count, n);
      } else count++;
      i = j;
    } else if (c === "$" || c === "@" || c === ":" || c === "#") {
      // As tokenize.c's CC_VARALPHA: IdChars, `::` inside, and a `(…)` suffix after at least one.
      let j = i + 1;
      let n = 0;
      for (; j < sql.length; j++) {
        if (idChar(sql[j])) n++;
        else if (sql[j] === "(" && n > 0) {
          while (++j < sql.length && !/\s/.test(sql[j]) && sql[j] !== ")");
          if (sql[j] === ")") j++;
          break;
        } else if (sql[j] === ":" && sql[j + 1] === ":") j++;
        else break;
      }
      const name = sql.slice(i, j);
      if (n > 0 && !names.has(name)) (names.add(name), count++);
      i = Math.max(j, i + 1);
    } else if (idChar(c)) {
      // A word or a number, `$` and all.
      while (idChar(sql[i])) i++;
    } else i++;
  }
  return { count, numbered };
}

/** SQLite's error for a statement past MAX_PARAMS, as workerd words it; undefined within it. */
const tooManyParams = (sql: string): string | undefined => {
  const { count, numbered } = sqlParams(sql);
  if (numbered > MAX_PARAMS) return `variable number must be between ?1 and ?${MAX_PARAMS}: SQLITE_ERROR`;
  if (count > MAX_PARAMS) return "too many SQL variables: SQLITE_ERROR";
  return undefined;
};

/** node:sqlite through the ABI v2 db facade. */
export function abiDb(db: DatabaseSync): AbiDb {
  let depth = 0;
  return {
    exec: (sql) => db.exec(sql),
    prepare: (sql) => {
      // As on workerd, the statement fails when it runs.
      const refused = tooManyParams(sql);
      const st = refused ? undefined : db.prepare(sql);
      const ready = () => {
        if (!st) throw new Error(refused);
        return st;
      };
      return {
        run: (...p) => {
          const r = ready().run(...(p as any[]));
          return { changes: Number(r.changes), lastInsertRowid: r.lastInsertRowid };
        },
        all: (...p) => ready().all(...(p as any[])) as Record<string, any>[],
        get: (...p) => ready().get(...(p as any[])) as Record<string, any> | undefined,
      };
    },
    transaction<T>(fn: () => T): T {
      if (depth > 0) return fn();
      db.exec("BEGIN");
      depth++;
      try {
        const out = fn();
        db.exec("COMMIT");
        return out;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      } finally {
        depth--;
      }
    },
  };
}

// Route console output of a call to that call's log (concurrent calls stay apart).
const logs = new AsyncLocalStorage<string[]>();
/** The calls (their log sinks) that reached past their input, the network included: what one threw is read with that (abi.ts Thrown). */
const reached = new WeakSet<string[]>();
// Patched as this module loads, before any tool's code does, so a fetch a tool keeps from load time is seen too.
{
  const fetchOf = globalThis.fetch;
  const watched = (...args: Parameters<typeof fetch>) => {
    const sink = logs.getStore();
    if (sink) reached.add(sink);
    return Reflect.apply(fetchOf, globalThis, args);
  };
  Object.defineProperty(watched, "name", { value: fetchOf.name });
  Object.defineProperty(watched, "length", { value: fetchOf.length });
  globalThis.fetch = watched as typeof fetch;
}
let consolePatched = false;
function patchConsole() {
  if (consolePatched) return;
  consolePatched = true;
  for (const [method, prefix] of [["log", "| "], ["info", "| "], ["debug", "| "], ["warn", "! "], ["error", "! "]] as const) {
    const original = console[method].bind(console);
    console[method] = (...args: unknown[]) => {
      const sink = logs.getStore();
      // An entry per console call, newlines and all, written as the workerd host's isolate writes it (capability-main.ts):
      // a string as it is, anything else as JSON.
      if (sink) sink.push(prefix + args.map((a) => (typeof a === "string" ? a : (() => { try { return JSON.stringify(a); } catch { return String(a); } })())).join(" "));
      else original(...args);
    };
  }
}

/** State files: live state.db, backups/<name>.db, scratch/<name>.db (per capability). */
export function statePathOf(capabilitiesDir: string, s: StateRef): string {
  const dir = join(capabilitiesDir, s.capabilityId);
  if (!s.scratch) return join(dir, "state.db");
  const safe = s.scratch.replace(/[^a-zA-Z0-9._-]+/g, "_");
  if (s.scratch.startsWith("backup:")) return join(dir, "backups", `${s.scratch.slice("backup:".length).replace(/[^a-zA-Z0-9._-]+/g, "_")}.db`);
  return join(dir, "scratch", `${safe}.db`);
}

export function inProcessRuntime(home: { root: string; capabilities: string }): CapabilityRuntime {
  const codeDir = join(home.root, "code");
  const modules = new Map<string, Promise<{ operations?: Record<string, any> }>>();
  const load = (code: CodeRef) => {
    let m = modules.get(code.hash);
    if (!m) {
      mkdirSync(codeDir, { recursive: true });
      const file = join(codeDir, `${code.hash}.mjs`);
      writeFileSync(file, code.js);
      m = import(pathToFileURL(file).href);
      modules.set(code.hash, m);
    }
    return m;
  };
  const open = (s: StateRef) => {
    const path = statePathOf(home.capabilities, s);
    mkdirSync(join(path, ".."), { recursive: true });
    const db = new DatabaseSync(path);
    db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
    return db;
  };
  const withDb = <T>(s: StateRef, fn: (db: AbiDb) => T): T => {
    const db = open(s);
    try {
      return fn(abiDb(db));
    } finally {
      db.close();
    }
  };

  return {
    async invoke(target, key, input, onCall, onModel) {
      patchConsole();
      const mod = await load(target.code);
      const lines: string[] = [];
      const db = open(target.state);
      // The timer's own error is the one a call times out with (as on workerd): whatever the tool's code throws, carrying
      // what it may, is its failure.
      let late: ReturnType<typeof timedOut> | undefined;
      const timer = deadlineTimer(deadlineOf(target.deadline, CALL_TIMEOUT_MS), () => (late = timedOut(key)));
      try {
        const run = logs.run(lines, () =>
          runOperation(mod, key, input, {
            db: abiDb(db),
            secrets: target.secrets,
            config: target.config,
            caller: target.caller,
            ...(target.local ? { local: target.local } : {}),
            call: async (capabilityId, operation, callInput) => {
              if (!onCall) throw new Error("calls to other apps are not available here");
              return onCall({ capabilityId, operation, input: callInput });
            },
            ...(onModel ? { model: onModel } : {}),
            readOnly: target.readOnly,
            reached: () => reached.add(lines),
            ...(target.watch ? { watch: target.watch } : {}),
          }),
        );
        const { output, secretUpdates, inserted } = await Promise.race([run, timer.expired]);
        return { output, secretUpdates, logs: capEntries(lines), inserted, ...(reached.has(lines) ? { reached: true } : {}) };
      } catch (e) {
        if (late && e === late) {
          late.details = { logs: capEntries(lines), ...(reached.has(lines) ? { reached: true } : {}) };
          throw late;
        }
        // Anything the capability throws (including a refused nested call) is its failure, as it
        // would be across an isolate boundary.
        throw new PlatformError("operation_failed", `${key} failed: ${(e as Error).message}`, { logs: capEntries(lines), ...thrownOf(e, reached.has(lines)) });
      } finally {
        timer.clear();
        db.close();
      }
    },
    async describe(code) {
      return exportedOperations(await load(code));
    },
    async migrate(state, migrations) {
      return withDb(state, (db) => applyMigrations(db, migrations));
    },
    async hasState(state) {
      return existsSync(statePathOf(home.capabilities, state));
    },
    async copyState(from, to) {
      const target = statePathOf(home.capabilities, to);
      mkdirSync(join(target, ".."), { recursive: true });
      rmSync(target, { force: true });
      const db = open(from);
      try {
        db.prepare("VACUUM INTO ?").run(target);
      } finally {
        db.close();
      }
    },
    async dropState(state) {
      const p = statePathOf(home.capabilities, state);
      for (const f of [p, `${p}-wal`, `${p}-shm`, `${p}-journal`]) rmSync(f, { force: true });
    },
    async listStates(capabilityId, prefix) {
      const out: string[] = [];
      const dir = join(home.capabilities, capabilityId);
      for (const [sub, kind] of [["backups", "backup:"], ["scratch", ""]] as const) {
        if (!existsSync(join(dir, sub))) continue;
        // A scratch state's file has its ":" as "_" (statePathOf): a validation run's kind (or a Try it's) gets it back.
        for (const f of readdirSync(join(dir, sub))) if (f.endsWith(".db")) out.push(kind + f.slice(0, -3).replace(/^(test|visual|dryrun|sample|real|try)_/, "$1:"));
      }
      return out.filter((n) => n.startsWith(prefix));
    },
    async loadState(state, tables) {
      return withDb(state, (db) => loadTables(db, tables));
    },
    async dumpState(state) {
      if (!existsSync(statePathOf(home.capabilities, state))) return {};
      return withDb(state, (db) => dumpTables(db));
    },
    async countState(state) {
      if (!existsSync(statePathOf(home.capabilities, state))) return {};
      return withDb(state, (db) => countTables(db));
    },
    async markKeys(state) {
      if (!existsSync(statePathOf(home.capabilities, state))) return { bytes: 0 };
      return withDb(state, (db) => {
        const size = () => Number(db.prepare("PRAGMA page_count").get()?.page_count ?? 0) * Number(db.prepare("PRAGMA page_size").get()?.page_size ?? 0);
        const before = size();
        markKeys(db);
        return { bytes: Math.max(0, size() - before) };
      });
    },
    async keysSince(state) {
      if (!existsSync(statePathOf(home.capabilities, state))) return { tables: {}, added: {}, rows: { before: 0, now: 0 } };
      return withDb(state, (db) => keysSince(db));
    },
  };
}
