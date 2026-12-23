// SPDX-License-Identifier: Apache-2.0
// Todoist Today: today's and overdue tasks, through the Todoist connection. Todoist keeps the tasks; this tool keeps
// the last list it was given (the widget draws from it), ticks a task off there and adds one there. Nothing here
// edits or deletes a task.
import type { DatabaseSync } from "node:sqlite";

type Ctx = { db: DatabaseSync; call: (capability: string, operation: string, input: unknown) => Promise<unknown> };

/** A task as the Todoist connection gives it. */
type TodoistTask = {
  id: string;
  content: string;
  description?: string;
  project_id?: string;
  labels?: string[];
  priority?: number;
  due?: { date: string; string?: string; is_recurring?: boolean } | null;
  url?: string;
};
type Row = { id: string; content: string; description: string; project: string | null; labels: string; priority: number; due_date: string; due_string: string; recurring: number; url: string | null };
/** A task as this tool gives it: `overdue` when its day is before today, `time` when it has one ("09:30"). */
type Task = { id: string; content: string; description: string; project: string | null; labels: string[]; priority: number; due_date: string; due_string: string; time: string | null; recurring: boolean; overdue: boolean; url: string | null };

const TODOIST = "todoist";
const FILTER = "today | overdue";
/** At most this many pages of 200 tasks are read: a list longer than that is not a day's list. */
const PAGES = 2;

const pad = (n: number) => String(n).padStart(2, "0");
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => iso(new Date());
/** `date` (YYYY-MM-DD) moved by `n` calendar days, counted at noon so DST changes don't matter. */
const addDays = (date: string, n: number) => {
  const d = new Date(`${date}T12:00:00`);
  d.setDate(d.getDate() + n);
  return iso(d);
};
const now = () => new Date().toISOString();
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** Why Todoist couldn't be read, in words; a connection that isn't set up yet says where to go. */
function message(e: unknown): string {
  if ((e as { code?: unknown })?.code === "not_ready") return "The Todoist connection isn't set up yet: add your Todoist token under Connections.";
  return String((e as { message?: unknown })?.message ?? e).slice(0, 500);
}

function toTask(r: Row, date: string): Task {
  const day = r.due_date.slice(0, 10);
  const time = r.due_date.length > 10 ? r.due_date.slice(11, 16) : null;
  return { id: r.id, content: r.content, description: r.description, project: r.project, labels: JSON.parse(r.labels), priority: r.priority, due_date: day, due_string: r.due_string, time, recurring: !!r.recurring, overdue: day < date, url: r.url };
}

type Done = { id: string; content: string; done_on: string; done_at: string };
/** The one row the tool keeps: a cache of Todoist's list, written whole (Todoist keeps the tasks). */
function kept(db: DatabaseSync) {
  const r = db.prepare("SELECT tasks, done, refreshed_at, error FROM list WHERE one = 1").get() as { tasks: string; done: string; refreshed_at: string | null; error: string | null };
  const date = today();
  return { rows: JSON.parse(r.tasks) as Row[], done: (JSON.parse(r.done) as Done[]).filter((d) => d.done_on === date), refreshed_at: r.refreshed_at, error: r.error };
}

/** The kept list: overdue first (oldest first), then today's; within a day, by priority (p1 first), then time, then name. */
function tasks(db: DatabaseSync): Task[] {
  const date = today();
  const rows = kept(db).rows.map((r) => toTask(r, date));
  return rows.sort((a, b) => Number(b.overdue) - Number(a.overdue) || (a.overdue ? a.due_date.localeCompare(b.due_date) : 0) || b.priority - a.priority || (a.time ?? "99").localeCompare(b.time ?? "99") || a.content.localeCompare(b.content));
}

function fetchState(db: DatabaseSync) {
  const { refreshed_at, error } = kept(db);
  return { refreshed_at, error };
}

/** What the screen, the agents and the add and tick-off answers get. */
function view(db: DatabaseSync) {
  const all = tasks(db);
  const date = today();
  const { refreshed_at, error } = fetchState(db);
  const done = kept(db).done.map(({ id, content, done_at }) => ({ id, content, done_at }));
  return { today: date, refreshed_at, error, overdue: all.filter((t) => t.overdue), due_today: all.filter((t) => !t.overdue), done_today: done };
}

/** Keep `list` as the day's tasks, with project names from `projects`, in place of what was kept. */
function keep(db: DatabaseSync, list: TodoistTask[], projects: Map<string, string>) {
  const rows: Row[] = list
    .filter((t) => t.due?.date)
    .map((t) => ({ id: t.id, content: t.content, description: t.description ?? "", project: (t.project_id && projects.get(t.project_id)) ?? null, labels: JSON.stringify(t.labels ?? []), priority: t.priority ?? 1, due_date: t.due!.date, due_string: t.due!.string ?? "", recurring: t.due!.is_recurring ? 1 : 0, url: t.url ?? null }));
  // Ticked off on another day: not today's any more.
  db.prepare("UPDATE list SET tasks = ?, done = ?, refreshed_at = ?, error = NULL WHERE one = 1").run(JSON.stringify(rows), JSON.stringify(kept(db).done), now());
}

/** Today's and overdue tasks from Todoist, all pages up to PAGES. */
async function fetchTasks(ctx: Ctx): Promise<TodoistTask[]> {
  const out: TodoistTask[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < PAGES; page++) {
    const r = (await ctx.call(TODOIST, "list_tasks@1", { filter: FILTER, limit: 200, ...(cursor ? { cursor } : {}) })) as { tasks: TodoistTask[]; next_cursor: string | null };
    out.push(...r.tasks);
    cursor = r.next_cursor;
    if (!cursor) break;
  }
  return out;
}

async function fetchProjects(ctx: Ctx): Promise<Map<string, string>> {
  const r = (await ctx.call(TODOIST, "list_projects@1", { limit: 200 })) as { projects: { id: string; name: string; is_inbox?: boolean }[] };
  return new Map(r.projects.map((p) => [p.id, p.name]));
}

/** Read Todoist again; on a failure the kept list stays, with what went wrong. */
async function refresh(ctx: Ctx) {
  try {
    const [list, projects] = await Promise.all([fetchTasks(ctx), fetchProjects(ctx)]);
    keep(ctx.db, list, projects);
  } catch (e) {
    ctx.db.prepare("UPDATE list SET error = ? WHERE one = 1").run(message(e));
  }
}

/** A line of task names that fits: the first few, then how many more. */
function names(list: Task[], room: number): string {
  const out: string[] = [];
  let used = 0;
  for (const t of list) {
    if (out.length && used + t.content.length + 2 > room) break;
    out.push(t.content);
    used += t.content.length + 2;
  }
  const more = list.length - out.length;
  return `${out.join(", ")}${more ? ` and ${more} more` : ""}`;
}

export const operations = {
  async "refresh@1"(_input: unknown, ctx: Ctx) {
    await refresh(ctx);
    return view(ctx.db);
  },

  "list_today@1"(_input: unknown, { db }: Ctx) {
    return view(db);
  },

  async "complete@1"(input: { id: string }, ctx: Ctx) {
    await ctx.call(TODOIST, "complete_task@1", { id: input.id });
    const k = kept(ctx.db);
    const row = k.rows.find((r) => r.id === input.id);
    const done = [...k.done.filter((d) => d.id !== input.id), { id: input.id, content: row?.content ?? input.id, done_on: today(), done_at: now() }];
    ctx.db.prepare("UPDATE list SET tasks = ?, done = ? WHERE one = 1").run(JSON.stringify(k.rows.filter((r) => r.id !== input.id)), JSON.stringify(done));
    return view(ctx.db);
  },

  async "add@1"(input: { content: string; due_string?: string; priority?: number }, ctx: Ctx) {
    const added = (await ctx.call(TODOIST, "add_task@1", { content: input.content.trim(), due_string: input.due_string?.trim() || "today", ...(input.priority ? { priority: input.priority } : {}) })) as TodoistTask;
    // The list as Todoist has it now, the new one in its place (or not, when it's due after today).
    await refresh(ctx);
    const listed = kept(ctx.db).rows.some((r) => r.id === added.id);
    return { added: { id: added.id, content: added.content, due_date: added.due?.date?.slice(0, 10) ?? null, today: listed }, ...view(ctx.db) };
  },

  "save_tasks@1"(input: { tasks: (Omit<TodoistTask, "due"> & { project?: string; due: { date?: string; in_days?: number; time?: string; string?: string; is_recurring?: boolean } })[] }, { db }: Ctx) {
    const projects = new Map<string, string>();
    const date = today();
    const list = input.tasks.map((t, i): TodoistTask => {
      const pid = t.project ? `saved-${i}` : undefined;
      if (pid && t.project) projects.set(pid, t.project);
      // A day counted from today (the sample data's, so it's today's whenever it's replayed), or a date as given.
      const day = t.due.in_days !== undefined ? addDays(date, t.due.in_days) : t.due.date;
      const due = day ? { date: t.due.in_days !== undefined && t.due.time ? `${day}T${t.due.time}:00` : day, string: t.due.string ?? "", is_recurring: t.due.is_recurring ?? false } : null;
      return { ...t, project_id: pid, due };
    });
    keep(db, list, projects);
    return view(db);
  },

  // Lines for the daily brief: what's overdue, and what's due today, read from Todoist as the brief is made (the kept
  // list when Todoist can't be read).
  async "brief_lines@1"(_input: unknown, ctx: Ctx) {
    const date = today();
    let list: Task[];
    try {
      list = (await fetchTasks(ctx)).filter((t) => t.due?.date).map((t) => toTask({ id: t.id, content: t.content, description: "", project: null, labels: "[]", priority: t.priority ?? 1, due_date: t.due!.date, due_string: "", recurring: 0, url: null }, date));
      list.sort((a, b) => b.priority - a.priority || a.content.localeCompare(b.content));
    } catch {
      // Never read yet: nothing to say rather than "nothing due".
      if (fetchState(ctx.db).refreshed_at === null) return { lines: [] };
      list = tasks(ctx.db);
    }
    const overdue = list.filter((t) => t.overdue);
    const due = list.filter((t) => !t.overdue);
    const lines: { id: string; label: string; text: string }[] = [];
    if (overdue.length) lines.push({ id: "overdue", label: "Overdue tasks", text: `Overdue in Todoist: ${plural(overdue.length, "task")}. ${names(overdue, 220)}.`.slice(0, 300) });
    lines.push({ id: "today", label: "Due today", text: (due.length ? `Due today in Todoist: ${plural(due.length, "task")}. ${names(due, 220)}.` : "Nothing is due today in Todoist.").slice(0, 300) });
    return { lines };
  },

  // The widget Todoist Today draws itself (ui/widgets/today.html), from the kept list: a tick on it runs complete@1.
  "widget_today@1"(_input: unknown, { db }: Ctx) {
    const all = tasks(db);
    const { refreshed_at, error } = fetchState(db);
    const done = kept(db).done.length;
    const overdue = all.filter((t) => t.overdue).length;
    const row = (t: Task) => ({ id: t.id, content: t.content, when: t.overdue ? "Overdue" : (t.time ?? ""), late: t.overdue, p: t.priority >= 2 ? `p${5 - t.priority}` : "" });
    const rows = all.map(row);
    const count = all.length;
    const text = refreshed_at === null
      ? `Todoist Today hasn't read Todoist yet${error ? `: ${error}` : "."}`
      : count === 0
        ? `Todoist Today: nothing due today or overdue${done ? `; ${plural(done, "task")} done today` : ""}.`
        : `Todoist Today: ${plural(count, "task")} for today${overdue ? `, ${overdue} of them overdue` : ""}. ${all.slice(0, 8).map((t) => `${t.content}${t.overdue ? " (overdue)" : ""}`).join("; ")}${count > 8 ? `; and ${count - 8} more` : ""}.`;
    return {
      count,
      word: "left today",
      overdue,
      overdueWord: overdue ? `${overdue} overdue` : "",
      none: refreshed_at !== null && count === 0,
      unread: refreshed_at === null,
      failed: !!error,
      done,
      doneWord: done ? `${done} done today` : "",
      top: rows[0] ?? null,
      m: rows.slice(0, 3),
      mMore: count > 3 ? `+${count - 3} more` : "",
      l: rows.slice(0, 7),
      lMore: count > 7 ? `+${count - 7} more` : "",
      text: text.slice(0, 2000),
    };
  },
};
