// SPDX-License-Identifier: Apache-2.0
// Get started: where the owner is in it (the path chosen, the screen, the steps done). Its screen does the rest.
type Db = {
  prepare(sql: string): { run(...p: unknown[]): { changes: number }; get(...p: unknown[]): any };
};
type Ctx = { db: Db };
type Path = "ready" | "build" | "connect" | null;
/** How agents work, as the owner answered it here: the style picked, its answers as changed, and whether Allow set them. */
type Style = { style: string; approvalMode: "wait" | "live"; codeReading: "always" | "asked"; secondLook: "both" | "critique" | "off"; set: boolean };
type Progress = { path: Path; screen: string; done: string[]; style: Style | null; updated_at: string | null };
/** The styles a change can follow (their names are placeholders until the owner names them). */
const STYLES = ["look-first", "balanced", "hands-off"];

const FIRST = "start";

function read(db: Db): Progress {
  const row = db.prepare("SELECT path, screen, done, style, updated_at FROM progress WHERE id = 1").get();
  if (!row) return { path: null, screen: FIRST, done: [], style: null, updated_at: null };
  return { path: row.path ?? null, screen: row.screen, done: JSON.parse(row.done), style: row.style ? JSON.parse(row.style) : null, updated_at: row.updated_at };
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
    return { ...now, path, screen: input.screen, done, updated_at: at };
  },

  /** How agents work: the style picked and its answers, kept as the owner leaves them; set once Hewn's Allow set them. */
  "save_style@1": (input: Style, ctx: Ctx): Progress => {
    if (!STYLES.includes(input.style)) throw new Error(`No style ${input.style}: it's one of ${STYLES.join(", ")}.`);
    const now = read(ctx.db);
    const style: Style = { style: input.style, approvalMode: input.approvalMode, codeReading: input.codeReading, secondLook: input.secondLook, set: input.set };
    const at = new Date().toISOString();
    ctx.db
      .prepare("INSERT INTO progress (id, path, screen, done, style, updated_at) VALUES (1, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET style = excluded.style, updated_at = excluded.updated_at")
      .run(now.path, now.screen, JSON.stringify(now.done), JSON.stringify(style), at);
    return { ...now, style, updated_at: at };
  },
};
