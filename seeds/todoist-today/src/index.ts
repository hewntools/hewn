// SPDX-License-Identifier: Apache-2.0
// Todoist Today: today's and overdue tasks, through the Todoist connection. Todoist keeps the tasks; this tool keeps
// the last list it was given (the widget draws from it), ticks a task off there and adds one there. Nothing here
// edits or deletes a task.
import type { DatabaseSync } from "node:sqlite";

/**
 * What an operation gets: its database, calls to the connection, the owner's time zone and language, and `sample` on a
 * sample replay's calls, whose list is marked for Remove sample data (ABI 2.9).
 */
type Ctx = { db: DatabaseSync; sample?: boolean; call: (capability: string, operation: string, input: unknown) => Promise<unknown>; timeZone?: string; locale?: string };

/** A task as the Todoist connection gives it. */
type TodoistTask = {
  id: string;
  content: string;
  description?: string;
  project_id?: string;
  labels?: string[];
  priority?: number;
  due?: { date: string; string?: string; is_recurring?: boolean; timezone?: string | null } | null;
};
/** `due_tz`: the time zone Todoist gives with a task fixed to one (the task's own, not necessarily the owner's). */
type Row = { id: string; content: string; description: string; project: string | null; labels: string; priority: number; due_date: string; due_string: string; recurring: number; due_tz?: string | null };
/** A task as this tool gives it: `overdue` when its day is before today, `time` when it has one ("09:30"). */
type Task = { id: string; content: string; description: string; project: string | null; labels: string[]; priority: number; due_date: string; due_string: string; time: string | null; recurring: boolean; overdue: boolean; url: string | null };

const TODOIST = "todoist";
const FILTER = "today | overdue";
/** At most this many pages of 200 tasks are read: a list longer than that is not a day's list. */
const PAGES = 2;

const pad = (n: number) => String(n).padStart(2, "0");
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
/** A time zone this runtime knows (an IANA name, or an offset such as +01:00), else undefined. */
function knownZone(zone: unknown): string | undefined {
  if (typeof zone !== "string" || !zone || zone.length > 64) return undefined;
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: zone });
    return zone;
  } catch {
    return undefined;
  }
}
/**
 * The owner's time zone (ctx.timeZone, ABI 2.9) for each call, kept with that call's own handle on the database
 * (`operations` below), so whatever is passed the handle counts days in the right zone, and calls running at once each
 * keep their own. (The zone a page sent before 0.5.0, kept in a row, isn't read any more.)
 */
const zones = new WeakMap<object, string | undefined>();
const zoneOf = (db: DatabaseSync): string | undefined => zones.get(db);
/** The day (YYYY-MM-DD) and time (HH:MM) of `at` in `zone` (the runtime's own when there is none). */
function dayAndTime(at: Date, zone?: string): { day: string; time: string } {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  return { day: `${part("year")}-${part("month")}-${part("day")}`, time: `${part("hour")}:${part("minute")}` };
}
/** The instant a day (YYYY-MM-DD) and a time (HH:MM) are in `zone`, as ISO (Z): what a widget's <time> takes. */
function instantIn(day: string, time: string, zone: string | undefined): string {
  const guess = Date.parse(`${day}T${time}:00Z`);
  // The zone's offset at that moment, from how the zone writes it; twice, so a change of offset that day is met.
  const offset = (at: number) => {
    const p = dayAndTime(new Date(at), zone);
    return Date.parse(`${p.day}T${p.time}:00Z`) - Math.floor(at / 60000) * 60000;
  };
  const first = guess - offset(guess);
  return new Date(guess - offset(first)).toISOString();
}
const today = (db: DatabaseSync) => dayAndTime(new Date(), zoneOf(db)).day;
/**
 * A due date's day and time as the owner reads them. Todoist gives an all-day task as YYYY-MM-DD, a task at a time
 * of day as YYYY-MM-DDTHH:MM:SS (that time wherever the owner is), and a task fixed to a time zone in UTC, with a Z:
 * that one is moved into the owner's zone (or the task's own, when the owner's isn't known).
 */
function due(date: string, zone: string | undefined, taskZone?: string | null): { day: string; time: string | null } {
  if (/(Z|[+-]\d{2}:\d{2})$/.test(date)) {
    const at = new Date(date);
    if (!Number.isNaN(at.getTime())) return dayAndTime(at, zone ?? knownZone(taskZone));
  }
  return { day: date.slice(0, 10), time: date.length > 10 ? date.slice(11, 16) : null };
}
/** A task's page in Todoist, made from its id: never a link the tool was given, which could be anything. */
const taskUrl = (id: string) => `https://app.todoist.com/app/task/${encodeURIComponent(id)}`;
/** `date` (YYYY-MM-DD) moved by `n` calendar days, counted at noon so DST changes don't matter. */
const addDays = (date: string, n: number) => {
  const d = new Date(`${date}T12:00:00`);
  d.setDate(d.getDate() + n);
  return iso(d);
};
const now = () => new Date().toISOString();
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/**
 * Why Todoist couldn't be read, as the one plain line kept and shown on the page, maybe hours later. The connection's
 * own words go to the log.
 */
function message(e: unknown): string {
  if ((e as { code?: unknown })?.code === "not_ready") return "The Todoist connection isn't set up yet.";
  const m = String((e as { message?: unknown })?.message ?? e).slice(0, 300);
  console.log(`Todoist couldn't be read: ${m}`);
  // The Todoist connection's words for a secret it won't take (401): "Todoist refused the secret…".
  if (/refused the secret/i.test(m)) return "Todoist refused the secret.";
  return "Todoist couldn't be read.";
}
/** The plain lines `message` keeps. A line kept before 0.5.0 (#653) may be the connection's raw words: it shows as the last. */
const PLAIN = ["The Todoist connection isn't set up yet.", "Todoist refused the secret.", "Todoist couldn't be read."];
/** The lines kept before 0.5.0, each with its step: read as the line that replaced it until the next read. */
const BEFORE: Record<string, string> = { "Set up Todoist in Connections.": PLAIN[0], "Todoist refused the secret, so replace it in Connections.": PLAIN[1] };
const plainLine = (kept: string | null): string | null => (kept === null ? null : PLAIN.includes(kept) ? kept : (BEFORE[kept] ?? PLAIN[2]));
/** A real calendar day, YYYY-MM-DD (2025-13-01 and 2025-02-30 aren't), with a real time after it if there is one. */
function realDate(date: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(date);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const at = new Date(Date.UTC(y, mo - 1, d));
  if (at.getUTCFullYear() !== y || at.getUTCMonth() !== mo - 1 || at.getUTCDate() !== d) return false;
  return m[4] === undefined || (Number(m[4]) < 24 && Number(m[5]) < 60 && Number(m[6] ?? 0) < 60);
}

/** `saved`: a task from a list saved here (save_tasks), not read from Todoist, so it has no page there. */
function toTask(r: Row, date: string, zone: string | undefined, saved: boolean): Task {
  const { day, time } = due(r.due_date, zone, r.due_tz);
  return { id: r.id, content: r.content, description: r.description, project: r.project, labels: JSON.parse(r.labels), priority: r.priority, due_date: day, due_string: r.due_string, time, recurring: !!r.recurring, overdue: day < date, url: saved ? null : taskUrl(r.id) };
}

/**
 * A task ticked off: `due`, the due date it had then (a recurring task back with a later one is a new one to do).
 * `row`: the task as it was, so it keeps its place in Today, done (#682). A tick kept before 0.5.0 has none.
 */
type Done = { id: string; content: string; due?: string | null; done_on: string; done_at: string; row?: Row };
/**
 * The one row the tool keeps: a cache of Todoist's list, written whole (Todoist keeps the tasks). `saved`: the list was
 * saved here (save_tasks), not read from Todoist: refreshed_at stays null, so nothing takes it for
 * Todoist's (the brief, the "read" line), and a tick on one of its tasks stays here.
 */
function kept(db: DatabaseSync) {
  const r = db.prepare("SELECT tasks, done, refreshed_at, error, saved FROM list WHERE one = 1").get() as { tasks: string; done: string; refreshed_at: string | null; error: string | null; saved: number };
  const date = today(db);
  return { rows: JSON.parse(r.tasks) as Row[], done: (JSON.parse(r.done) as Done[]).filter((d) => d.done_on === date), refreshed_at: r.refreshed_at, error: r.error, saved: !!r.saved };
}

/** The tasks of the sample list, open and ticked off: 0 when the list kept isn't the sample data's. */
function sampleTasks(db: DatabaseSync): number {
  const r = db.prepare("SELECT tasks, done, sample FROM list WHERE one = 1").get() as { tasks: string; done: string; sample: number };
  return r.sample ? (JSON.parse(r.tasks) as Row[]).length + (JSON.parse(r.done) as Done[]).length : 0;
}

/** The list's order: overdue first (oldest first), then today's; within a day, by priority (p1 first), then time, then name. */
const order = (a: Task, b: Task) => Number(b.overdue) - Number(a.overdue) || (a.overdue ? a.due_date.localeCompare(b.due_date) : 0) || b.priority - a.priority || (a.time ?? "99").localeCompare(b.time ?? "99") || a.content.localeCompare(b.content);

/** The kept list, in its order. */
function tasks(db: DatabaseSync): Task[] {
  const date = today(db);
  const zone = zoneOf(db);
  const k = kept(db);
  return k.rows.map((r) => toTask(r, date, zone, k.saved)).sort(order);
}

/**
 * Today as the screen shows it (#682): today's tasks with each one ticked off today among them, done: true, in the
 * place the list's order gives it. One ticked off while overdue is in Today now, as it's done today.
 */
function todayInPlace(db: DatabaseSync, open: Task[]) {
  const date = today(db);
  const zone = zoneOf(db);
  const k = kept(db);
  const done = k.done.filter((d) => d.row).map((d) => ({ ...toTask(d.row!, date, zone, k.saved), overdue: false, done: true }));
  return [...open.filter((t) => !t.overdue).map((t) => ({ ...t, done: false })), ...done].sort(order);
}

function fetchState(db: DatabaseSync) {
  const { refreshed_at, error, saved } = kept(db);
  return { refreshed_at, error, saved };
}

/** What the screen, the agents and the add and tick-off answers get. */
function view(db: DatabaseSync) {
  const all = tasks(db);
  const date = today(db);
  const { refreshed_at, error, saved } = fetchState(db);
  const done = kept(db).done.map(({ id, content, done_at }) => ({ id, content, done_at }));
  return { today: date, zone: zoneOf(db) ?? null, refreshed_at, saved, error, overdue: all.filter((t) => t.overdue), due_today: all.filter((t) => !t.overdue), done_today: done, today_list: todayInPlace(db, all) };
}

/**
 * Keep `list` as the day's tasks, with project names from `projects`, in place of what was kept. `saved`: a list
 * saved here, not read from Todoist (see kept). `sample`: saved by the sample data, so Remove sample data takes it; a
 * list kept any other way, read from Todoist or saved, is the owner's. A task ticked off today stays off: a refresh
 * that read Todoist before the tick reached it doesn't bring it back. A recurring task back with a later due date is shown again.
 */
function keep(db: DatabaseSync, list: TodoistTask[], projects: Map<string, string>, saved = false, sample = false) {
  // Ticked off on another day: not today's any more. Ticks on a saved list don't carry over to Todoist's, or back.
  const k = kept(db);
  const done = k.saved === saved ? k.done : [];
  const off = (t: TodoistTask) => done.some((d) => d.id === t.id && (d.due == null || d.due === t.due?.date));
  const rows: Row[] = list
    .filter((t) => t.due?.date && !off(t))
    .map((t) => ({ id: t.id, content: t.content, description: t.description ?? "", project: (t.project_id && projects.get(t.project_id)) ?? null, labels: JSON.stringify(t.labels ?? []), priority: t.priority ?? 1, due_date: t.due!.date, due_string: t.due!.string ?? "", recurring: t.due!.is_recurring ? 1 : 0, due_tz: t.due!.timezone ?? null }));
  db.prepare("UPDATE list SET tasks = ?, done = ?, refreshed_at = ?, saved = ?, sample = ?, error = NULL WHERE one = 1").run(JSON.stringify(rows), JSON.stringify(done), saved ? null : now(), saved ? 1 : 0, sample ? 1 : 0);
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

const ops = {
  // `timezone`, which a page sent before 0.5.0, is taken and not used: the owner's comes with every call (ctx.timeZone).
  async "refresh@1"(_input: { timezone?: string }, ctx: Ctx) {
    await refresh(ctx);
    return view(ctx.db);
  },

  // A read: the owner's zone is kept only by refresh (the screen sends it there when it differs from the kept one).
  "list_today@1"(_input: unknown, { db }: Ctx) {
    return view(db);
  },

  async "complete@1"(input: { id: string }, ctx: Ctx) {
    const before = kept(ctx.db);
    // A task of a list saved here (save_tasks) isn't Todoist's: ticked off here only.
    if (!before.saved) await ctx.call(TODOIST, "complete_task@1", { id: input.id });
    // Read again: another tick or a refresh may have kept a list while Todoist answered.
    const k = kept(ctx.db);
    const row = k.rows.find((r) => r.id === input.id) ?? before.rows.find((r) => r.id === input.id);
    const done = [...k.done.filter((d) => d.id !== input.id), { id: input.id, content: row?.content ?? input.id, due: row?.due_date ?? null, done_on: today(ctx.db), done_at: now(), ...(row ? { row } : {}) }];
    ctx.db.prepare("UPDATE list SET tasks = ?, done = ? WHERE one = 1").run(JSON.stringify(k.rows.filter((r) => r.id !== input.id)), JSON.stringify(done));
    return view(ctx.db);
  },

  /**
   * Put a task ticked off today back (#682): reopened in Todoist, and back in today's list. A recurring one has moved on
   * to its next date in Todoist, and reopening it doesn't move it back, so it stays done here.
   */
  async "untick@1"(input: { id: string }, ctx: Ctx) {
    const before = kept(ctx.db);
    const was = before.done.find((d) => d.id === input.id);
    if (!was) throw new Error("That task wasn't ticked off today.");
    if (was.row?.recurring) throw new Error("A repeating task moves on to the next date when it's ticked off, so change the date in Todoist.");
    if (!before.saved) await ctx.call(TODOIST, "reopen_task@1", { id: input.id });
    const k = kept(ctx.db);
    const rows = k.rows.filter((r) => r.id !== input.id).concat(was.row ? [was.row] : []);
    const all = JSON.parse((ctx.db.prepare("SELECT done FROM list WHERE one = 1").get() as { done: string }).done) as Done[];
    ctx.db.prepare("UPDATE list SET tasks = ?, done = ? WHERE one = 1").run(JSON.stringify(rows), JSON.stringify(all.filter((d) => !(d.id === input.id && d.done_on === was.done_on))));
    return view(ctx.db);
  },

  async "add@1"(input: { content: string; due_string?: string; priority?: number }, ctx: Ctx) {
    const added = (await ctx.call(TODOIST, "add_task@1", { content: input.content.trim(), due_string: input.due_string?.trim() || "today", ...(input.priority ? { priority: input.priority } : {}) })) as TodoistTask;
    // The list as Todoist has it now, the new one in its place (or not, when it's due after today).
    await refresh(ctx);
    const k = kept(ctx.db);
    const date = added.due?.date?.slice(0, 10) ?? null;
    // When Todoist couldn't be read again, its due date says whether it's for today.
    const listed = k.error ? !!date && date <= today(ctx.db) : k.rows.some((r) => r.id === added.id);
    return { added: { id: added.id, content: added.content, due_date: date, today: listed }, ...view(ctx.db) };
  },

  "save_tasks@1"(input: { tasks: (Omit<TodoistTask, "due"> & { project?: string; due: { date?: string; in_days?: number; time?: string; string?: string; is_recurring?: boolean } })[] }, { db, sample }: Ctx) {
    const projects = new Map<string, string>();
    const date = today(db);
    const list = input.tasks.map((t, i): TodoistTask => {
      const pid = t.project ? `saved-${i}` : undefined;
      if (pid && t.project) projects.set(pid, t.project);
      // A day counted from today (so a list saved for pictures is today's whenever it's saved), or a date as given.
      if (t.due.in_days === undefined && t.due.date !== undefined && !realDate(t.due.date)) throw new Error(`"${t.content}": ${t.due.date} isn't a real date (YYYY-MM-DD, with a time as THH:MM if it has one)`);
      if (t.due.time !== undefined && !realDate(`2000-01-01T${t.due.time}`)) throw new Error(`"${t.content}": ${t.due.time} isn't a time of day (HH:MM)`);
      const day = t.due.in_days !== undefined ? addDays(date, t.due.in_days) : t.due.date;
      const due = day ? { date: t.due.in_days !== undefined && t.due.time ? `${day}T${t.due.time}:00` : day, string: t.due.string ?? "", is_recurring: t.due.is_recurring ?? false } : null;
      return { ...t, project_id: pid, due };
    });
    keep(db, list, projects, true, sample);
    return view(db);
  },

  // The sample list is one row, kept whole: its tasks, open and ticked off, are what Remove sample data counts.
  "sample_rows@1"(_input: Record<string, never>, { db }: Ctx) {
    return { rows: sampleTasks(db) };
  },

  "remove_sample_data@1"(_input: Record<string, never>, { db }: Ctx) {
    const removed = sampleTasks(db);
    // Back to a list never read, as before the sample data. What a refresh said went wrong stays.
    if (removed) db.prepare("UPDATE list SET tasks = '[]', done = '[]', refreshed_at = NULL, saved = 0, sample = 0 WHERE one = 1 AND sample = 1").run();
    return { removed };
  },

  // Lines for the daily brief: what's overdue, and what's due today, read from Todoist as the brief is made. When
  // Todoist can't be read: the kept list if it was read today, else a line that says how old it is (an old list
  // re-dated against today would name tasks done since, or say nothing is due).
  async "brief_lines@1"(_input: unknown, ctx: Ctx) {
    const date = today(ctx.db);
    const zone = zoneOf(ctx.db);
    let list: Task[];
    try {
      list = (await fetchTasks(ctx)).filter((t) => t.due?.date).map((t) => toTask({ id: t.id, content: t.content, description: "", project: null, labels: "[]", priority: t.priority ?? 1, due_date: t.due!.date, due_string: "", recurring: 0, due_tz: t.due!.timezone ?? null }, date, zone, false));
      list.sort((a, b) => b.priority - a.priority || a.content.localeCompare(b.content));
    } catch {
      // Never read yet (a list saved here isn't Todoist's): nothing to say rather than "nothing due".
      const read = fetchState(ctx.db).refreshed_at;
      if (read === null) return { lines: [] };
      const readOn = dayAndTime(new Date(read), zone).day;
      if (readOn !== date) {
        const on = new Intl.DateTimeFormat(ctx.locale, { timeZone: zone, day: "numeric", month: "long" }).format(new Date(read));
        return { lines: [{ id: "today", label: "Due today", text: `Todoist couldn't be read for this brief, so today's tasks aren't here, and the last list was read on ${on}.` }] };
      }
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
  "widget_today@1"(_input: unknown, ctx: Ctx) {
    return todayWidget(ctx, undefined, false);
  },

  // The same widget with a task's time as an instant (`at`, ABI 2.9): its layout's <time> writes it out in the reader's
  // language, in the owner's zone. Its plain words are in the owner's (ctx.locale).
  "widget_today@2"(_input: unknown, ctx: Ctx) {
    return todayWidget(ctx, ctx.locale, true);
  },
};

/** The widget's data: its words in `locale` (the runtime's own for version 1), and (`withAt`, version 2) each row's time as an instant too. */
function todayWidget({ db }: Ctx, locale: string | undefined, withAt: boolean) {
  const all = tasks(db);
  const { refreshed_at, error, saved } = fetchState(db);
  const done = kept(db).done.length;
  const overdue = all.filter((t) => t.overdue).length;
  const row = (t: Task) => ({
    id: t.id,
    content: t.content,
    when: t.overdue ? "Overdue" : (t.time ?? ""),
    // A task at a time, not overdue: when it's due, for a layout of version 2's <time datetime="{{at}}" data-format="time">.
    ...(withAt ? { at: !t.overdue && t.time ? instantIn(t.due_date, t.time, zoneOf(db)) : null } : {}),
    late: t.overdue,
    p: t.priority >= 2 ? `p${5 - t.priority}` : "",
  });
  const rows = all.map(row);
  const count = all.length;
  const unread = refreshed_at === null && !saved;
  // Todoist couldn't be read the last time, with a list kept from before: the list is drawn, with a line that says so.
  const failed = !unread && !!error;
  const said = plainLine(error);
  // When the kept list was read, as a person reads a date (#651: never ISO), in the owner's zone and language.
  const at = refreshed_at ? new Intl.DateTimeFormat(locale, { timeZone: zoneOf(db), day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }).format(new Date(refreshed_at)) : null;
  const stale = failed ? ` ${said} This is the list ${at ? `read on ${at}` : "saved here"}.` : "";
  const text = unread
    ? `Todoist hasn't been read yet.${said ? ` ${said}` : ""}`
    : count === 0
      ? `Todoist Today: nothing due today or overdue.${done ? ` ${plural(done, "task")} done today.` : ""}`
      : `Todoist Today${saved ? ", from a list saved here, not read from Todoist" : ""}: ${plural(count, "task")} for today${overdue ? `, ${overdue} of them overdue` : ""}. ${all.slice(0, 8).map((t) => `${t.content}${t.overdue ? " (overdue)" : ""}`).join(", ")}${count > 8 ? ` and ${count - 8} more` : ""}.`;
  // Medium: three tasks, or two under the line that says Todoist couldn't be read.
  const inMedium = failed ? 2 : 3;
  return {
    count,
    shown: unread ? "–" : String(count),
    word: "left today",
    overdue,
    overdueWord: overdue ? `${overdue} overdue` : "",
    none: !unread && count === 0,
    unread,
    failed,
    done,
    doneWord: done ? `${done} done today` : "",
    top: rows[0] ?? null,
    m: rows.slice(0, inMedium),
    mMore: count > inMedium ? `+${count - inMedium} more` : "",
    l: rows.slice(0, 7),
    lMore: count > 7 ? `+${count - 7} more` : "",
    text: `${text}${stale}`.slice(0, 2000),
  };
}

/** Each operation with its own handle on the database, which carries the owner's zone (`zoneOf`). */
export const operations = Object.fromEntries(
  Object.entries(ops).map(([key, op]) => [
    key,
    (input: never, ctx: Ctx) => {
      const db = new Proxy(ctx.db, { get: (t, k) => (typeof Reflect.get(t, k, t) === "function" ? Reflect.get(t, k, t).bind(t) : Reflect.get(t, k, t)) });
      zones.set(db, knownZone(ctx.timeZone));
      // The rest of ctx as it is: read through it, so nothing is read before the operation reads it.
      return (op as (i: never, c: Ctx) => unknown)(input, Object.create(ctx, { db: { value: db } }));
    },
  ]),
) as typeof ops;
