// SPDX-License-Identifier: Apache-2.0
// Get started: where the owner is in it (the step, the steps seen and done, the answers set). Its screen does the rest.
type Db = {
  prepare(sql: string): { run(...p: unknown[]): { changes: number }; get(...p: unknown[]): any };
};
type Ctx = { db: Db };
type Path = "ready" | "build" | "connect" | null;
type Answers = { approvalMode: "wait" | "live"; codeReading: "always" | "asked"; secondLook: "both" | "critique" | "off" };
/**
 * How agents work, as set here: every answer (one not set yet is Hewn's default), the answers Allow set (`answered`, since
 * #839; a row from before it has none, and with set: true all three were set), and whether Allow set any.
 */
type Style = { style: string; set: boolean; answered?: (keyof Answers)[] } & Answers;
/** Hewn's own defaults, for an answer not set here yet. */
const DEFAULTS: Answers = { approvalMode: "wait", codeReading: "always", secondLook: "both" };
type Progress = { path: Path; screen: string; done: string[]; skipped: string[]; style: Style | null; updated_at: string | null };
/** The steps of Set up the owner may leave out (Skip): only the terminal's "Hewn runs in the background". */
const SKIPPABLE = ["background"];
/** The styles a change can follow (their names are placeholders until the owner names them). */
const STYLES = ["look-first", "balanced", "hands-off"];

const FIRST = "start";
/** The six steps, in order, with their names in the checklist (the same as STEPS in ui/app.js). */
const STEPS: [string, string][] = [
  ["install", "Install an app"],
  ["open", "Open it"],
  ["agent", "Let an agent use it"],
  ["change", "Change it"],
  ["waits", "Choose what waits for you"],
  ["finish", "Finish setup"],
];
/**
 * A step done: left for a later one (`seen-<step>`), Finish setup once its page is reached, and the first step with an app
 * installed from it (`ready-<app>`). `done` also keeps the rows of Finish setup once shown open (`open-<row>`).
 */
const stepDone = (done: string[], key: string) => done.includes(`seen-${key}`) || (key === "install" && done.some((d) => d.startsWith("ready-")));

function read(db: Db): Progress {
  const row = db.prepare("SELECT path, screen, done, left_out, style, updated_at FROM progress WHERE id = 1").get();
  if (!row) return { path: null, screen: FIRST, done: [], skipped: [], style: null, updated_at: null };
  return { path: row.path ?? null, screen: row.screen, done: JSON.parse(row.done), skipped: JSON.parse(row.left_out), style: row.style ? JSON.parse(row.style) : null, updated_at: row.updated_at };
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

  /**
   * The widget on Home: how many of the six steps are done, each step with a tick, the next one marked. A tap opens the
   * screen on the first step not done (#next), or on Finish setup when all are.
   */
  "widget_progress@1": (_input: {}, ctx: Ctx) => {
    const { done } = read(ctx.db);
    const ok = STEPS.map(([key]) => stepDone(done, key));
    const next = ok.indexOf(false);
    const count = ok.filter(Boolean).length;
    const left = STEPS.filter((_, i) => !ok[i]).map(([, name]) => name);
    return {
      text: `Get started: ${count} of ${STEPS.length} steps done${left.length ? `, next ${left[0]}` : ""}.`,
      count,
      all: next < 0,
      bar: ok.map((on) => ({ on })),
      steps: STEPS.map(([key, name], i) => ({ key, name, ok: ok[i], next: i === next, todo: !ok[i] && i !== next })),
    };
  },

  /** A step of Set up skipped (left out of what's left), or back in with skipped: false. */
  "skip_step@1": (input: { step: string; skipped: boolean }, ctx: Ctx): Progress => {
    if (!SKIPPABLE.includes(input.step)) throw new Error(`The step ${input.step} can't be skipped: only ${SKIPPABLE.join(", ")} can.`);
    const now = read(ctx.db);
    const skipped = input.skipped ? [...new Set([...now.skipped, input.step])] : now.skipped.filter((x) => x !== input.step);
    const at = new Date().toISOString();
    ctx.db
      .prepare("INSERT INTO progress (id, path, screen, done, left_out, updated_at) VALUES (1, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET left_out = excluded.left_out, updated_at = excluded.updated_at")
      .run(now.path, now.screen, JSON.stringify(now.done), JSON.stringify(skipped), at);
    return { ...now, skipped, updated_at: at };
  },

  /** How agents work: the answers Allow set here (the style is a placeholder name), kept for coming back; set once Hewn's Allow set them. */
  "save_style@1": (input: { style: string; set: boolean } & Partial<Answers>, ctx: Ctx): Progress => {
    if (!STYLES.includes(input.style)) throw new Error(`No style ${input.style}: it's one of ${STYLES.join(", ")}.`);
    const now = read(ctx.db);
    const answered = (["approvalMode", "codeReading", "secondLook"] as const).filter((k) => input[k] !== undefined);
    const style: Style = { style: input.style, ...DEFAULTS, ...Object.fromEntries(answered.map((k) => [k, input[k]])), set: input.set, answered };
    const at = new Date().toISOString();
    ctx.db
      .prepare("INSERT INTO progress (id, path, screen, done, style, updated_at) VALUES (1, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET style = excluded.style, updated_at = excluded.updated_at")
      .run(now.path, now.screen, JSON.stringify(now.done), JSON.stringify(style), at);
    return { ...now, style, updated_at: at };
  },
};
