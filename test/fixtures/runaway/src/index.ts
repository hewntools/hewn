// SPDX-License-Identifier: AGPL-3.0-or-later
// Code that doesn't stop on its own: a timer left behind, a call that runs past its deadline, a loop
// that never yields. A version with SPIN_IN_TESTS set never gets through its tests. Called with validation's sample-data
// caller (Hewn's schema fuzz calls so too), the ones that don't stop return at once: the fuzz has fixtures of its own,
// and these are here for the tests that call them.
type Db = { prepare(sql: string): { run(...p: unknown[]): unknown; all(...p: unknown[]): any[] } };
type Ctx = { db: Db; caller?: { kind: string; id: string } };
const fuzzed = (ctx: Ctx) => ctx.caller?.kind === "test" && ctx.caller.id === "sample";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tick = (db: Db, tag: string) => db.prepare("INSERT INTO ticks (tag) VALUES (?)").run(tag);
const rows = (db: Db): Record<string, number> => Object.fromEntries(db.prepare("SELECT tag, count(*) AS n FROM ticks GROUP BY tag").all().map((r) => [r.tag, r.n]));
const SPIN_IN_TESTS = false;

export const operations = {
  "tick@1": (input: { tag?: string }, { db }: Ctx) => {
    if (SPIN_IN_TESTS) for (;;) {}
    tick(db, input.tag ?? "tick");
    return {};
  },
  "count@1": (_: unknown, { db }: Ctx) => ({ rows: rows(db) }),
  "linger@1": (_: unknown, ctx: Ctx) => {
    if (fuzzed(ctx)) return { started: false };
    const { db } = ctx;
    setInterval(() => tick(db, "linger"), 100);
    return { started: true };
  },
  async "overrun@1"(_: unknown, ctx: Ctx) {
    if (fuzzed(ctx)) return {};
    const { db } = ctx;
    for (;;) {
      tick(db, "overrun");
      await sleep(200);
    }
  },
  async "slow@1"(input: { ms?: number }, { db }: Ctx) {
    await sleep(input.ms ?? 1000);
    tick(db, "slow");
    return {};
  },
  // One SQL statement that never ends (a recursive count with no stop): the time goes in SQLite, not in the tool's code.
  // It takes an input, so checks that call every read without one (the no-loss check's) leave it alone.
  "grind@1": (_: unknown, ctx: Ctx) => {
    if (fuzzed(ctx)) return {};
    return ctx.db.prepare("WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT max(x) AS m FROM c").all()[0];
  },
  "spin@1": (_: unknown, ctx: Ctx) => {
    if (fuzzed(ctx)) return {};
    for (;;) {}
  },
  "widget_rows@1": (_: unknown, { db }: Ctx) => ({ template: "stat", value: Object.values(rows(db)).reduce((a, b) => a + b, 0), caption: "rows" }),
};
