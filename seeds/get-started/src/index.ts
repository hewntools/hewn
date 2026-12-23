// SPDX-License-Identifier: Apache-2.0
// Get started: where the owner is in it (the path chosen, the screen, the steps done). Its screen does the rest.
type Db = {
  prepare(sql: string): { run(...p: unknown[]): { changes: number }; get(...p: unknown[]): any };
};
type Ctx = { db: Db };
type Path = "ready" | "build" | "connect" | null;
type Progress = { path: Path; screen: string; done: string[]; updated_at: string | null };

const FIRST = "start";

function read(db: Db): Progress {
  const row = db.prepare("SELECT path, screen, done, updated_at FROM progress WHERE id = 1").get();
  if (!row) return { path: null, screen: FIRST, done: [], updated_at: null };
  return { path: row.path ?? null, screen: row.screen, done: JSON.parse(row.done), updated_at: row.updated_at };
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
    return { path, screen: input.screen, done, updated_at: at };
  },
};
