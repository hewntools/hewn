// SPDX-License-Identifier: Apache-2.0
// Get started: where the owner is in it (the path chosen, the screen, the steps done). Its screen does the rest.
type Db = {
  prepare(sql: string): { run(...p: unknown[]): { changes: number }; get(...p: unknown[]): any };
};
type Ctx = { db: Db };
type Path = "ready" | "build" | "connect" | null;
type Progress = { path: Path; screen: string; done: string[]; skipped: string[]; updated_at: string | null };
/** The areas of Set up that can be skipped. */
const AREAS = ["builds", "reach", "data"];

const FIRST = "start";

function read(db: Db): Progress {
  const row = db.prepare("SELECT path, screen, done, skipped, updated_at FROM progress WHERE id = 1").get();
  if (!row) return { path: null, screen: FIRST, done: [], skipped: [], updated_at: null };
  return { path: row.path ?? null, screen: row.screen, done: JSON.parse(row.done), skipped: JSON.parse(row.skipped), updated_at: row.updated_at };
}

export const operations = {
  "get_progress@1": (_input: {}, ctx: Ctx): Progress => read(ctx.db),

  "save_progress@1": (input: { path?: Path; screen: string; done?: string[] }, ctx: Ctx): Progress => {
    const now = read(ctx.db);
    // A step done stays done; the path is the one chosen last (unchanged when not given).
    const done = [...new Set([...now.done, ...(input.done ?? [])])];
    const path = input.path === undefined ? now.path : input.path;
    const at = new Date().toISOString();
    ctx.db
      .prepare("INSERT INTO progress (id, path, screen, done, updated_at) VALUES (1, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET path = excluded.path, screen = excluded.screen, done = excluded.done, updated_at = excluded.updated_at")
      .run(path, input.screen, JSON.stringify(done), at);
    return { path, screen: input.screen, done, skipped: now.skipped, updated_at: at };
  },

  /** An area of Set up skipped, or brought back (Undo). Nothing in Hewn changes: it's where the owner is, kept. */
  "skip_area@1": (input: { area: string; skipped: boolean }, ctx: Ctx): Progress => {
    if (!AREAS.includes(input.area)) throw new Error(`No area ${input.area}: it's one of ${AREAS.join(", ")}.`);
    const now = read(ctx.db);
    const skipped = input.skipped ? [...new Set([...now.skipped, input.area])] : now.skipped.filter((a) => a !== input.area);
    const at = new Date().toISOString();
    ctx.db
      .prepare("INSERT INTO progress (id, path, screen, done, skipped, updated_at) VALUES (1, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET skipped = excluded.skipped, updated_at = excluded.updated_at")
      .run(now.path, now.screen, JSON.stringify(now.done), JSON.stringify(skipped), at);
    return { ...now, skipped, updated_at: at };
  },
};
