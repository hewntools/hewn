// SPDX-License-Identifier: AGPL-3.0-or-later
// Main module of every capability's Dynamic Worker (bundled to text by the supervisor and loaded
// next to the capability's own bundle, "capability.js", and "hewn-guard.js", which limits the size
// of its storage). It turns the capability's `operations` into a Durable Object class that the
// CapabilityHost runs as a facet: the capability's private SQLite lives in that facet's storage.
// Capability ABI v2 (see src/core/abi.ts).
import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import { AsyncLocalStorage } from "node:async_hooks";
// Before the capability's own bundle, so it's evaluated first (capability-guard.ts).
// @ts-expect-error provided at load time: the size limit
import { lockStorage, watchFetches } from "./hewn-guard.js";
// @ts-expect-error provided at load time: the capability's own bundle
import * as capability from "./capability.js";
import { type AbiDb, applyMigrations, capEntries, capError, countTables, dumpTables, exportedOperations, ISOLATE_CHARS, keysSince, type KeysSince, loadTables, markKeys, runOperation, thrownOf } from "@hewntools/core/abi.ts";
import type { Migration } from "@hewntools/core/migrations.ts";

const mod = capability as { operations?: Record<string, any> };

// Route console output of a call to that call's log (concurrent calls stay apart): an entry per console call, newlines
// and all, which the platform splits into lines once it has taken stored secrets out (a key over several lines too).
const logs = new AsyncLocalStorage<string[]>();
for (const [method, prefix] of [["log", "| "], ["info", "| "], ["debug", "| "], ["warn", "! "], ["error", "! "]] as const) {
  const original = console[method].bind(console);
  console[method] = (...args: unknown[]) => {
    const sink = logs.getStore();
    const line = args.map((a) => (typeof a === "string" ? a : (() => { try { return JSON.stringify(a); } catch { return String(a); } })())).join(" ");
    if (sink) sink.push(prefix + line);
    else original(...args);
  };
}

// The calls (each one's console sink stands for it) that reached past their input, the network included: what one
// threw is read with that (abi.ts Thrown).
const reached = new WeakSet<string[]>();
/** Each validation call's mark to the platform (once), so it knows even when the call is stopped before it answers. */
const marks = new WeakMap<string[], () => Promise<unknown>>();
const noteReach = (sink: string[]) => {
  if (reached.has(sink)) return;
  reached.add(sink);
  void marks.get(sink)?.().catch(() => {});
};
watchFetches(() => {
  const sink = logs.getStore();
  if (sink) noteReach(sink);
});

type SqlStorage = DurableObjectState["storage"]["sql"];

/** The ABI v2 db facade over Durable Object SQL (synchronous). */
function abiDb(sql: SqlStorage, storage: DurableObjectState["storage"]): AbiDb {
  const rows = (query: string, params: unknown[]) => [...sql.exec(query, ...params)] as Record<string, any>[];
  return {
    exec: (query) => void sql.exec(query).toArray(),
    prepare: (query) => ({
      run: (...params) => {
        const cursor = sql.exec(query, ...params);
        cursor.toArray();
        const id = sql.exec("SELECT last_insert_rowid() AS id").one().id as number;
        return { changes: cursor.rowsWritten, lastInsertRowid: id };
      },
      all: (...params) => rows(query, params),
      get: (...params) => rows(query, params)[0],
    }),
    // Nested calls join the outer transaction.
    transaction: (fn) => storage.transactionSync(fn),
  };
}

export class Capability extends DurableObject {
  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    // The size limit is set before anything else can reach this state's storage.
    (lockStorage as (ctx: DurableObjectState) => void)(ctx);
    super(ctx, env);
  }

  private db(): AbiDb {
    return abiDb(this.ctx.storage.sql, this.ctx.storage);
  }

  migrate(migrations: Migration[]): string[] {
    return applyMigrations(this.db(), migrations);
  }

  dump() {
    return dumpTables(this.db());
  }

  count() {
    return countTables(this.db());
  }

  /**
   * The no-loss check (abi.ts): snapshot the keys (`since` unset), answering how many bytes the snapshot takes (the
   * platform keeps that much room in the copy beyond the tool's limit), or compare with it (counts only).
   */
  keys(since = false): KeysSince | { bytes: number } {
    if (since) return keysSince(this.db());
    const size = () => Number((this.ctx.storage.sql as unknown as { databaseSize?: number }).databaseSize ?? 0);
    const before = size();
    markKeys(this.db());
    return { bytes: Math.max(0, size() - before) };
  }

  load(tables: Record<string, Record<string, unknown>[]>): number {
    return loadTables(this.db(), tables);
  }

  /**
   * Run one operation. Errors come back as values (not throws) so the capability's log lines
   * survive the trip back to the platform.
   */
  async invoke(key: string, input: unknown, secrets: Record<string, string>, caller: { kind: string; id: string; sample?: boolean } | undefined, call: (capabilityId: string, operation: string, input: unknown) => Promise<unknown>, config: Record<string, string> = {}, model: ((req: unknown) => Promise<any>) | null = null, readOnly = false, watch: { names: { config: string[]; secrets: string[] }; reached: () => Promise<unknown> } | null = null, local: { timeZone: string; locale: string } | null = null) {
    const lines: string[] = [];
    if (watch) marks.set(lines, watch.reached);
    try {
      const { output, secretUpdates, inserted } = await logs.run(lines, () =>
        runOperation(mod, key, input, { db: this.db(), secrets, config, caller, call: (id, op, i) => call(id, op, i), ...(model ? { model: (req) => model(req) } : {}), readOnly, reached: () => noteReach(lines), ...(local ? { local } : {}), ...(watch ? { watch: watch.names } : {}) }),
      );
      return { ok: true as const, output, secretUpdates, logs: capEntries(lines), inserted, ...(reached.has(lines) ? { reached: true as const } : {}) };
    } catch (e) {
      return { ok: false as const, error: capError((e as Error)?.message ?? String(e), ISOLATE_CHARS), logs: capEntries(lines), ...thrownOf(e, reached.has(lines)) };
    }
  }
}

export default class extends WorkerEntrypoint {
  describe(): string[] {
    return exportedOperations(mod);
  }
}
