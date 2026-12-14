// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

type Ctx = { db: DatabaseSync };
type HabitRow = { id: string; name: string };

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const today = () => iso(new Date());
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

const done = (db: DatabaseSync, habitId: string, date: string) => !!db.prepare("SELECT 1 FROM check_ins WHERE habit_id = ? AND date = ?").get(habitId, date);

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

// ---------- PROTOTYPE (hewn #249), not for merging: this tool draws its own widget ----------

const WIDGET_CSS = ".hb { box-sizing: border-box; height: 100%; padding: 10px 12px; display: flex; gap: 10px; color: var(--text); font: 13px/1.25 system-ui, sans-serif; --v: #6a4bdc; --v-soft: #efeafe; --v-ring: #bfb0f5; --off: #d9cffc; --past: #bcaef0; }\n[data-theme=\"dark\"] .hb { --v: #b4a0ff; --v-soft: #2a2346; --v-ring: #6a5aa8; --off: #4c4180; --past: #5a4b94; }\n.hb * { box-sizing: border-box; margin: 0; padding: 0; }\n.hb .sum { display: flex; flex-direction: column; justify-content: space-between; min-width: 0; }\n.hb .n { font: 600 34px/1 ui-rounded, \"SF Pro Rounded\", system-ui, sans-serif; font-variant-numeric: tabular-nums; color: var(--v); }\n.hb .n small { font-size: 15px; font-weight: 500; color: var(--text-2); }\n.hb .cap { font-size: 12px; color: var(--text-2); white-space: nowrap; }\n.hb .chain { display: flex; gap: 3px; }\n.hb .chain i { width: 16px; height: 9px; border-radius: 5px; border: 2px solid var(--off); }\n.hb .chain i.on { background: var(--v); border-color: var(--v); }\n.hb ul { list-style: none; flex: 1; min-width: 0; display: flex; flex-direction: column; justify-content: center; gap: 2px; }\n.hb li { display: flex; align-items: center; gap: 8px; min-height: 40px; padding: 0 6px; border-radius: 10px; min-width: 0; }\n.hb li[data-tap]:hover, .hb li[data-run]:hover, .hb .next:hover { background: var(--v-soft); }\n.hb .tick { flex: none; width: 22px; height: 22px; border-radius: 50%; border: 2px solid var(--v-ring); }\n.hb .done .tick { border-color: var(--v); background: var(--v) url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 22 22'%3E%3Cpath d='M6 11.5l3.2 3.2L16 8' fill='none' stroke='white' stroke-width='2.4' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E\") center / 22px no-repeat; }\n.hb .name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n.hb .done .name { color: var(--text-2); }\n.hb .run { flex: none; font: 500 12px/1 ui-rounded, system-ui, sans-serif; font-variant-numeric: tabular-nums; color: var(--v); }\n.hb .week { flex: none; display: flex; }\n.hb .week i { width: 9px; height: 9px; margin-left: 2px; border-radius: 5px; background: var(--off); opacity: .55; }\n.hb .week i.on { background: var(--past); opacity: 1; }\n.hb .week i.on + i.on { margin-left: 0; width: 11px; border-top-left-radius: 0; border-bottom-left-radius: 0; }\n.hb .week i.on:has(+ i.on) { border-top-right-radius: 0; border-bottom-right-radius: 0; }\n.hb .week.live i.on { background: var(--v); }\n.hb .more { font-size: 12px; color: var(--text-2); padding: 0 6px; }\n.hb .next { display: flex; align-items: center; gap: 6px; min-height: 36px; margin: 0 -6px; padding: 0 6px; border: 0; border-radius: 10px; background: none; color: inherit; font: inherit; text-align: left; width: calc(100% + 12px); min-width: 0; }\n.hb.s { flex-direction: column; justify-content: space-between; gap: 4px; }\n.hb.s .n { font-size: 28px; }\n.hb.m .sum { width: 66px; flex: none; }\n.hb.l { flex-direction: column; gap: 8px; }\n.hb.l .head { display: flex; align-items: flex-end; justify-content: space-between; gap: 8px; }\n.hb.l .day { font: 600 19px/1.1 ui-rounded, \"SF Pro Rounded\", system-ui, sans-serif; }\n.hb.l ul { justify-content: flex-start; }\n.hb .none { color: var(--text-2); margin: auto; }\n";

/** Today's habits as the widget needs them: those not done first, each with its last seven days. */
function todayData(db: DatabaseSync) {
  const date = today();
  const all = day(db, date).map((h) => {
    const week = Array.from({ length: 7 }, (_, i) => ({ cls: done(db, h.habitId, addDays(date, i - 6)) ? "on" : "" }));
    return { ...h, open: !h.done, state: h.done ? "done" : "", run: h.streak ? `${h.streak} d` : "", live: h.streak ? "live" : "", week };
  });
  const sorted = [...all.filter((h) => !h.done), ...all.filter((h) => h.done)];
  const count = all.filter((h) => h.done).length;
  const left = sorted.filter((h) => !h.done).map((h) => h.name);
  return {
    count,
    total: all.length,
    weekday: new Date().toLocaleDateString("en", { weekday: "long" }),
    links: all.map((h) => ({ cls: h.done ? "on" : "" })),
    next: sorted.find((h) => !h.done) ?? null,
    top2: sorted.slice(0, 2),
    top4: sorted.slice(0, 4),
    more4: Math.max(0, sorted.length - 4),
    text: all.length ? `${count} of ${all.length} habits done today.${left.length ? ` Not done yet: ${left.join(", ")}.` : ""}` : "No habits yet.",
  };
}

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escaped = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ESCAPES[c]);

/**
 * Way A: the operation returns the markup, the CSS and what each tap does, a view per size. `t` turns a value into
 * text; widget_today_raw passes one that doesn't, the mistake a builder can make.
 */
function ownViews(db: DatabaseSync, t: (s: unknown) => string) {
  const d = todayData(db);
  type H = (typeof d.top4)[number];
  const taps: Record<string, { run: string; input: Record<string, unknown> }> = {};
  const tap = (h: H) => {
    if (h.done) return "";
    taps[h.habitId] = { run: "check_in@1", input: { habitId: h.habitId } };
    return ` data-tap="${t(h.habitId)}"`;
  };
  const chain = `<div class="chain">${d.links.map((l) => `<i class="${l.cls}"></i>`).join("")}</div>`;
  const sum = `<div class="cap">Today</div><div class="n">${d.count}<small>/${d.total}</small></div>${chain}`;
  const row = (h: H, week: boolean) =>
    `<li class="${h.state}"${tap(h)}><span class="tick"></span><span class="name">${t(h.name)}</span>${week ? `<span class="week ${h.live}">${h.week.map((w) => `<i class="${w.cls}"></i>`).join("")}</span>` : ""}<span class="run">${h.run}</span></li>`;
  const none = '<div class="none">No habits yet</div>';
  const small = `<div class="hb s">${sum}${d.next ? `<button class="next"${tap(d.next)}><span class="tick"></span><span class="name">${t(d.next.name)}</span></button>` : '<div class="cap">All done</div>'}</div>`;
  const medium = `<div class="hb m"><div class="sum">${sum}</div>${d.total ? `<ul>${d.top2.map((h) => row(h, false)).join("")}</ul>` : none}</div>`;
  const large = `<div class="hb l"><div class="head"><div class="day">${t(d.weekday)}</div><div class="cap">${d.count} of ${d.total} done</div></div>${chain}${d.total ? `<ul>${d.top4.map((h) => row(h, true)).join("")}</ul>` : none}${d.more4 ? `<div class="more">${d.more4} more in Habits</div>` : ""}</div>`;
  const view = (html: string) => ({ template: "own", html, css: WIDGET_CSS, text: d.text, taps });
  return { small: view(small), medium: view(medium), large: view(large) };
}

export const operations = {
  "add_habit@1"(input: { name: string }, { db }: Ctx) {
    const habitId = randomUUID();
    db.prepare("INSERT INTO habits (id, name, created_at) VALUES (?, ?, ?)").run(habitId, input.name, new Date().toISOString());
    return { habitId };
  },

  "check_in@1"(input: { habitId: string; date?: string }, { db }: Ctx) {
    const h = habit(db, input.habitId);
    const date = input.date ?? today();
    db.prepare("INSERT OR IGNORE INTO check_ins (habit_id, date) VALUES (?, ?)").run(h.id, date);
    return { habitId: h.id, date, streak: streak(db, h.id, date) };
  },

  "undo_check_in@1"(input: { habitId: string; date?: string }, { db }: Ctx) {
    const r = db.prepare("DELETE FROM check_ins WHERE habit_id = ? AND date = ?").run(input.habitId, input.date ?? today());
    return { undone: Number(r.changes) > 0 };
  },

  "get_day@1"(input: { date?: string }, { db }: Ctx) {
    const date = input.date ?? today();
    return { date, habits: day(db, date) };
  },

  "get_history@1"(input: { to?: string; days?: number }, { db }: Ctx) {
    const to = input.to ?? today();
    if (!isRealDate(to)) throw new Error(`${to} is not a calendar date`);
    const from = addDays(to, -((input.days ?? 35) - 1));
    const habits = db.prepare("SELECT id, name, created_at FROM habits ORDER BY created_at, rowid").all() as (HabitRow & { created_at: string })[];
    const all = db.prepare("SELECT habit_id, date FROM check_ins ORDER BY habit_id, date").all() as { habit_id: string; date: string }[];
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
        const added = iso(new Date(h.created_at));
        const since = dates.length && dates[0] < added ? dates[0] : added;
        return {
          habitId: h.id,
          name: h.name,
          since,
          days: dates.filter((d) => d >= from && d <= to),
          streak: streak(db, h.id, to),
          best: longestRun(dates),
        };
      }),
    };
  },

  // Widgets get a read-only database. The button runs check_in@1, a normal (writing) call.
  "widget_today@1"(_input: Record<string, never>, { db }: Ctx) {
    const habits = day(db, today());
    const count = habits.filter((h) => h.done).length;
    const next = habits.find((h) => !h.done);
    const buttons = next ? [{ label: `Done: ${next.name}`.slice(0, 24), operation: "check_in@1", input: { habitId: next.habitId } }] : [];
    const list = {
      template: "list",
      items: habits.slice(0, 5).map((h) => ({ title: `${h.done ? "✓" : "○"} ${h.name}`, value: `${h.streak} d` })),
      empty: "No habits yet",
      buttons,
    };
    return {
      small: { template: "progress", value: count, max: Math.max(1, habits.length), label: "Done today", caption: `${count} of ${habits.length}`, buttons },
      medium: list,
      large: list,
    };
  },

  // PROTOTYPE (hewn #249). Way A, way A with the mistake, and way B's data.
  "widget_today_own@1"(_input: Record<string, never>, { db }: Ctx) {
    return ownViews(db, escaped);
  },
  "widget_today_raw@1"(_input: Record<string, never>, { db }: Ctx) {
    return ownViews(db, String);
  },
  "widget_today_data@1"(_input: Record<string, never>, { db }: Ctx) {
    return todayData(db);
  },
};
