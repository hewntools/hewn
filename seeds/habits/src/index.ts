// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

/** What an operation gets: its database, the owner's time zone and language, and `sample` on a sample replay's calls, whose habits are marked for Remove sample data (ABI 2.9). */
type Ctx = { db: DatabaseSync; sample?: boolean; timeZone?: string; locale?: string };
type HabitRow = { id: string; name: string };

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
/** Today in the owner's zone (ctx.timeZone): the runtime's own needn't be theirs. */
const dayOf = (at: Date, timeZone?: string) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
const today = (timeZone?: string) => dayOf(new Date(), timeZone);
/** `date` (YYYY-MM-DD) moved by `n` calendar days, counted at noon so DST changes don't matter. */
const addDays = (date: string, n: number) => {
  const d = new Date(`${date}T12:00:00`);
  d.setDate(d.getDate() + n);
  return iso(d);
};
/** A real calendar date in YYYY-MM-DD (not 2026-02-31). */
const isRealDate = (date: string) => {
  const d = new Date(`${date}T12:00:00`);
  return !Number.isNaN(d.getTime()) && iso(d) === date;
};

/** Longest run of consecutive days in an ascending list of dates. */
function longestRun(dates: string[]): number {
  let best = 0;
  let run = 0;
  let prev: string | null = null;
  for (const d of dates) {
    run = prev !== null && addDays(prev, 1) === d ? run + 1 : 1;
    if (run > best) best = run;
    prev = d;
  }
  return best;
}

function habit(db: DatabaseSync, habitId: string): HabitRow {
  const row = db.prepare("SELECT id, name FROM habits WHERE id = ?").get(habitId) as HabitRow | undefined;
  if (!row) throw new Error(`no habit with id ${habitId}`);
  return row;
}

const done = (db: DatabaseSync, habitId: string, date: string) => !!db.prepare("SELECT 1 FROM check_ins WHERE habit_id = ? AND date = ? AND undone = 0").get(habitId, date);

/** Days in a row up to `date`. A day not checked in yet doesn't break the streak until it's over. */
function streak(db: DatabaseSync, habitId: string, date: string): number {
  let day = done(db, habitId, date) ? date : addDays(date, -1);
  let n = 0;
  while (done(db, habitId, day)) (n++, (day = addDays(day, -1)));
  return n;
}

function day(db: DatabaseSync, date: string) {
  const habits = db.prepare("SELECT id, name FROM habits ORDER BY created_at, rowid").all() as HabitRow[];
  return habits.map((h) => ({ habitId: h.id, name: h.name, done: done(db, h.id, date), streak: streak(db, h.id, date) }));
}

/** delete_habit@2: the same as @1, hitl (ABI 2.9), so it waits for the owner whenever they didn't start it. */
function deleteHabitHitl(input: { habitId: string }, ctx: Ctx): unknown {
  return operations["delete_habit@1"](input, ctx);
}

export const operations = {
  "add_habit@1"(input: { name: string }, { db, sample }: Ctx) {
    const habitId = randomUUID();
    db.prepare("INSERT INTO habits (id, name, created_at, sample) VALUES (?, ?, ?, ?)").run(habitId, input.name, new Date().toISOString(), sample ? 1 : 0);
    return { habitId };
  },

  "check_in@1"(input: { habitId: string; date?: string }, { db, timeZone }: Ctx) {
    const h = habit(db, input.habitId);
    const date = input.date ?? today(timeZone);
    db.prepare("INSERT INTO check_ins (habit_id, date) VALUES (?, ?) ON CONFLICT (habit_id, date) DO UPDATE SET undone = 0").run(h.id, date);
    return { habitId: h.id, date, streak: streak(db, h.id, date) };
  },

  "undo_check_in@1"(input: { habitId: string; date?: string }, { db, timeZone }: Ctx) {
    const date = input.date ?? today(timeZone);
    const was = done(db, input.habitId, date);
    db.prepare("DELETE FROM check_ins WHERE habit_id = ? AND date = ?").run(input.habitId, date);
    return { undone: was };
  },

  // As @1, but the check-in stays, marked undone, and checking in again puts it back: a write, so the widget's tick
  // unchecks at once.
  "undo_check_in@2"(input: { habitId: string; date?: string }, { db, timeZone }: Ctx) {
    const r = db.prepare("UPDATE check_ins SET undone = 1 WHERE habit_id = ? AND date = ? AND undone = 0").run(input.habitId, input.date ?? today(timeZone));
    return { undone: Number(r.changes) > 0 };
  },

  "rename_habit@1"(input: { habitId: string; name: string }, { db }: Ctx) {
    const h = habit(db, input.habitId);
    const name = input.name.trim();
    if (!name) throw new Error("A habit needs a name.");
    // A sample habit the owner renames is theirs from then on: Remove sample data leaves it.
    db.prepare("UPDATE habits SET name = ?, sample = 0 WHERE id = ?").run(name, h.id);
    return { habitId: h.id, name };
  },

  "sample_rows@1"(_input: Record<string, never>, { db }: Ctx) {
    // What remove_sample_data deletes: not a sample habit the owner checked in (it stays).
    return { rows: Number((db.prepare("SELECT COUNT(*) AS n FROM habits WHERE sample = 1 AND id NOT IN (SELECT habit_id FROM check_ins)").get() as { n: number }).n) };
  },

  // The sample habits, unless the owner checked one in: a habit with their days is theirs, and stays.
  "remove_sample_data@1"(_input: Record<string, never>, { db }: Ctx) {
    db.prepare("UPDATE habits SET sample = 0 WHERE sample = 1 AND id IN (SELECT habit_id FROM check_ins)").run();
    const habits = Number(db.prepare("DELETE FROM habits WHERE sample = 1").run().changes);
    return { removed: habits, habits };
  },

  // A habit and every check-in it has: they go together.
  "delete_habit@2": deleteHabitHitl,
  "delete_habit@1"(input: { habitId: string }, { db }: Ctx) {
    const h = habit(db, input.habitId);
    const { n } = db.prepare("SELECT COUNT(*) AS n FROM check_ins WHERE habit_id = ? AND undone = 0").get(h.id) as { n: number };
    db.prepare("DELETE FROM check_ins WHERE habit_id = ?").run(h.id);
    db.prepare("DELETE FROM habits WHERE id = ?").run(h.id);
    return { deleted: true, habitId: h.id, name: h.name, checkIns: Number(n) };
  },

  "get_day@1"(input: { date?: string }, { db, timeZone }: Ctx) {
    const date = input.date ?? today(timeZone);
    return { date, habits: day(db, date) };
  },

  "get_history@1"(input: { to?: string; days?: number }, { db, timeZone }: Ctx) {
    const to = input.to ?? today(timeZone);
    if (!isRealDate(to)) throw new Error(`${to} is not a calendar date`);
    const from = addDays(to, -((input.days ?? 35) - 1));
    const habits = db.prepare("SELECT id, name, created_at FROM habits ORDER BY created_at, rowid").all() as (HabitRow & { created_at: string })[];
    const all = db.prepare("SELECT habit_id, date FROM check_ins WHERE undone = 0 ORDER BY habit_id, date").all() as { habit_id: string; date: string }[];
    const byHabit = new Map<string, string[]>();
    for (const c of all) {
      const list = byHabit.get(c.habit_id);
      if (list) list.push(c.date);
      else byHabit.set(c.habit_id, [c.date]);
    }
    return {
      from,
      to,
      habits: habits.map((h) => {
        const dates = byHabit.get(h.id) ?? [];
        const added = dayOf(new Date(h.created_at), timeZone);
        const since = dates.length && dates[0] < added ? dates[0] : added;
        return {
          habitId: h.id,
          name: h.name,
          since,
          days: dates.filter((d) => d >= from && d <= to),
          streak: streak(db, h.id, to),
          best: longestRun(dates),
          checkIns: dates.length,
        };
      }),
    };
  },

  // Lines for the daily brief (seeds/daily-brief), which reads them each morning: how yesterday went, and the streaks.
  "brief_lines@1"(_input: Record<string, never>, { db, timeZone }: Ctx) {
    const date = today(timeZone);
    const yesterday = addDays(date, -1);
    // Only habits kept yesterday: added before today, or checked in on a day before it.
    const since = new Map((db.prepare("SELECT h.id, h.created_at, MIN(c.date) AS first FROM habits h LEFT JOIN check_ins c ON c.habit_id = h.id AND c.undone = 0 GROUP BY h.id").all() as { id: string; created_at: string; first: string | null }[]).map((r) => [r.id, r.first && r.first < dayOf(new Date(r.created_at), timeZone) ? r.first : dayOf(new Date(r.created_at), timeZone)]));
    const habits = day(db, yesterday).filter((h) => (since.get(h.habitId) ?? date) <= yesterday);
    const missed = habits.filter((h) => !h.done);
    const count = habits.length - missed.length;
    const lines: { id: string; label: string; text: string }[] = [];
    if (habits.length)
      lines.push({
        id: "yesterday",
        label: "How yesterday went",
        text: (count === habits.length
          ? `Habits yesterday: all ${habits.length} done.`
          : count === 0
            ? `Habits yesterday: none of ${habits.length} done.`
            : `Habits yesterday: ${count} of ${habits.length} done. Missed: ${missed.map((h) => h.name).join(", ")}.`
        ).slice(0, 300),
      });
    // Streaks as of today: a habit not checked in yet today still has yesterday's run.
    const runs = day(db, date).filter((h) => h.streak >= 2).sort((a, b) => b.streak - a.streak).slice(0, 3);
    if (runs.length) lines.push({ id: "streaks", label: "Streaks", text: `Streaks: ${runs.map((h) => `${h.name}, ${h.streak} days`).join(". ")}.`.slice(0, 300) });
    return { lines };
  },

  // The widget Habits draws itself (ui/widgets/today.html): this returns what fills it, and its plain words. Widgets
  // get a read-only database; an open tick on it runs check_in@1 and a done one undo_check_in@2, both writes.
  "widget_today@1"(_input: Record<string, never>, { db, timeZone }: Ctx) {
    const date = today(timeZone);
    const { week, ...view } = todayView(db, date, timeZone);
    const weekday = new Date(`${date}T12:00:00`).toLocaleDateString("en-GB", { weekday: "long" });
    return {
      ...view,
      text: view.total ? `${weekday}: ${view.text}`.slice(0, 2000) : view.text,
      weekday,
      // The small size's: "Wednesday 23 Dec" is wider than it has room for beside the tool's icon.
      wd: new Date(`${date}T12:00:00`).toLocaleDateString("en-GB", { weekday: "short" }),
      date: new Date(`${date}T12:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short" }),
      axis: week.map((d) => ({ letter: new Date(`${d}T12:00:00`).toLocaleDateString("en-GB", { weekday: "narrow" }), today: d === date })),
    };
  },

  // The same widget with its dates as dates (ABI 2.9): its layout's <time>s write them out, in the language set under Dates.
  // Its plain words are in the owner's (ctx.locale).
  "widget_today@2"(_input: Record<string, never>, { db, timeZone, locale }: Ctx) {
    const date = today(timeZone);
    const { week, ...view } = todayView(db, date, timeZone);
    const weekday = new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
    return { ...view, text: view.total ? `${weekday}: ${view.text}`.slice(0, 2000) : view.text, date, axis: week.map((d) => ({ day: d, today: d === date })) };
  },
};

/** What today's widget shows on `date`, in either version: the habits, their week, the chain. Its dates are the versions' own. */
function todayView(db: DatabaseSync, date: string, timeZone: string | undefined) {
  const habits = day(db, date);
  const count = habits.filter((h) => h.done).length;
  const total = habits.length;
  const week = Array.from({ length: 7 }, (_, i) => addDays(date, i - 6));
  const added = new Map((db.prepare("SELECT id, created_at FROM habits").all() as { id: string; created_at: string }[]).map((r) => [r.id, dayOf(new Date(r.created_at), timeZone)]));
  const rows = habits.map((h) => {
    const on = week.map((d) => done(db, h.habitId, d));
    const first = db.prepare("SELECT MIN(date) AS d FROM check_ins WHERE habit_id = ? AND undone = 0").get(h.habitId) as { d: string | null };
    const since = first.d && first.d < (added.get(h.habitId) ?? date) ? first.d : (added.get(h.habitId) ?? date);
    // The live run is the streak's days: up to today when it's done, else up to yesterday.
    const liveFrom = addDays(h.done ? date : addDays(date, -1), -(h.streak - 1));
    const days = week.map((d, i) => {
      if (on[i]) return { c: ["on", h.streak && d >= liveFrom ? "live" : "", on[i - 1] ? "jl" : "", on[i + 1] ? "jr" : ""].filter(Boolean).join(" ") };
      if (d === date) return { c: "now" };
      return { c: d < since ? "pre" : "miss" };
    });
    return { id: h.habitId, name: h.name, done: h.done, streak: h.streak, days };
  });
  // Open ones first when they don't all fit, each list in the habits' own order.
  const openFirst = [...rows.filter((r) => !r.done), ...rows.filter((r) => r.done)];
  const shown = (n: number) => (rows.length <= n ? rows : openFirst.slice(0, n).sort((a, b) => rows.indexOf(a) - rows.indexOf(b)));
  const next = rows.find((r) => !r.done);
  // The day's chain, one link per habit; with more habits than a size has room for, that many links, lit in proportion:
  // all of them only when every habit is done, and at least one when any is.
  const lit = (n: number) => (count === total ? n : count === 0 ? 0 : Math.min(n - 1, Math.max(1, Math.round((count / total) * n))));
  const chain = (n: number) => (total <= n ? rows.map((r) => ({ on: r.done })) : Array.from({ length: n }, (_, i) => ({ on: i < lit(n) })));
  // The day's name goes before it, in each version's words, and each version cuts it at 2,000 characters.
  const text = total ? `${count} of ${total} habits done today. ${rows.map((r) => `${r.name}: ${r.done ? "done" : "not yet"}${r.streak ? `, ${r.streak}-day streak` : ""}.`).join(" ")}` : "No habits yet.";
  return {
    text,
    week,
    count,
    total,
    all: total > 0 && count === total,
    // A chain of one link reads as an empty pill: the chain shows from two habits on.
    chain: total > 1,
    links4: chain(4),
    links6: chain(6),
    links10: chain(10),
    links16: chain(16),
    next: next ? { id: next.id, name: next.name } : null,
    four: shown(4),
    five: shown(5),
    more: Math.max(0, total - 5),
  };
}
