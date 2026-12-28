// SPDX-License-Identifier: Apache-2.0
// Garmin Trend: how training and recovery are trending, through the Garmin connection. Garmin keeps the data; this
// tool keeps the last four weeks it was given, a row a day, and draws the trend from them: the last 7 days against
// the 21 before. It only reads from Garmin.
import type { DatabaseSync } from "node:sqlite";

/**
 * What an operation gets: its database, calls to the connection, the owner's time zone and language, and `sample` on a
 * sample replay's calls, whose days are marked for Remove sample data (ABI 2.9).
 */
type Ctx = { db: DatabaseSync; sample?: boolean; call: (capability: string, operation: string, input: unknown) => Promise<unknown>; timeZone?: string; locale?: string };

type Night = { date: string | null; sleep_s: number | null; deep_s: number | null; light_s: number | null; rem_s: number | null; awake_s: number | null; score: number | null; avg_stress: number | null };
type StepDay = { date: string | null; steps: number | null; goal: number | null };
type Hrv = { date: string | null; last_night_avg_ms: number | null; weekly_avg_ms: number | null; status: string | null };
type Battery = { date: string | null; charged: number | null; drained: number | null };
type Activity = { type: string | null; start_local: string | null; duration_s: number | null; distance_m: number | null };
type Day = {
  date: string;
  sleep_s: number | null;
  deep_s: number | null;
  light_s: number | null;
  rem_s: number | null;
  awake_s: number | null;
  sleep_score: number | null;
  sleep_stress: number | null;
  steps: number | null;
  step_goal: number | null;
  hrv_ms: number | null;
  hrv_week_ms: number | null;
  hrv_status: string | null;
  bb_charged: number | null;
  bb_drained: number | null;
  active_s: number;
  activities: number;
  distance_m: number;
  kinds: string;
};

const GARMIN = "garmin";
/** The trend's window: four weeks, ending today. */
const DAYS = 28;
/** The last 7 days against the 21 before: within this share of each other, a measure is steady. */
const STEADY = 0.05;
/** At most this many pages of 100 activities are read for the window. */
const PAGES = 3;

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
/** Today (YYYY-MM-DD) in the owner's time zone (`zoneOf`). */
function today(db: DatabaseSync): string {
  const zone = zoneOf(db);
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "01";
  return `${part("year")}-${part("month")}-${part("day")}`;
}
/** `date` (YYYY-MM-DD) moved by `n` calendar days, counted at noon so DST changes don't matter. */
const addDays = (date: string, n: number) => {
  const d = new Date(`${date}T12:00:00`);
  d.setDate(d.getDate() + n);
  return iso(d);
};
const now = () => new Date().toISOString();
/**
 * Why Garmin couldn't be read, as the one plain line kept and shown on the page, maybe hours later. The connection's
 * own words go to the log.
 */
const message = (e: unknown) => {
  if ((e as { code?: unknown })?.code === "not_ready") return "The Garmin connection isn't set up yet.";
  const m = String((e as { message?: unknown })?.message ?? e).slice(0, 300);
  console.log(`Garmin couldn't be read: ${m}`);
  // The Garmin connection's words for a secret it won't take: "Garmin refused the secret…", "Garmin refused the token
  // it gave for the secret…", "No Garmin secret yet…".
  if (/refused the (secret|token)|no garmin secret/i.test(m)) return "Garmin refused the secret.";
  return "Garmin couldn't be read.";
};
/** What each of the four reads brings, as a partial read names it: sleep, steps, recovery, activities. */
const PARTS = ["Sleep", "Steps", "Heart rate variability and Body Battery", "Activities"] as const;
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const isDay = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
const round = (n: number | null, places = 0) => (n === null ? null : Math.round(n * 10 ** places) / 10 ** places);
const avg = (xs: (number | null)[]) => {
  const v = xs.filter((x): x is number => x !== null);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
};
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
/** "7 h 12 min", "45 min". */
const hm = (s: number | null) => {
  if (s === null) return "–";
  const m = Math.round(s / 60);
  return m >= 60 ? `${Math.floor(m / 60)} h ${pad(m % 60)} min` : `${m} min`;
};
/** Garmin's kind of activity ("trail_running") in words ("Trail running"). */
const kindWord = (k: string) => {
  const w = k.replace(/_/g, " ").trim().toLowerCase();
  return w ? w[0]!.toUpperCase() + w.slice(1) : "Other";
};
/** Garmin's HRV status word ("BALANCED", "UNBALANCED", "LOW", "POOR") in words. */
const statusWord = (s: string | null) => (s ? s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, " ") : null);

const COLS = ["sleep_s", "deep_s", "light_s", "rem_s", "awake_s", "sleep_score", "sleep_stress", "steps", "step_goal", "hrv_ms", "hrv_week_ms", "hrv_status", "bb_charged", "bb_drained", "active_s", "activities", "distance_m", "kinds"] as const;
type Col = (typeof COLS)[number];

/**
 * Set some of a day's columns, keeping the others: a source that couldn't be read leaves its columns as they were.
 * `sample`: written by the sample data. A day written any other way is the owner's, a sample day saved again too.
 */
function put(db: DatabaseSync, date: string, values: Partial<Record<Col, number | string | null>>, sample = false) {
  const cols = Object.keys(values) as Col[];
  if (!cols.length) return;
  const sql = `INSERT INTO days (date, ${cols.join(", ")}, sample) VALUES (?${", ?".repeat(cols.length)}, ?) ON CONFLICT(date) DO UPDATE SET ${cols.map((c) => `${c} = excluded.${c}`).join(", ")}, sample = excluded.sample`;
  db.prepare(sql).run(date, ...cols.map((c) => values[c] ?? null), sample ? 1 : 0);
}

function windowDays(end: string) {
  return Array.from({ length: DAYS }, (_, i) => addDays(end, i - DAYS + 1));
}

/**
 * When Garmin was last read, and why it couldn't be. `saved`: the days were saved here (save_days),
 * not read from Garmin: refreshed_at stays null, so nothing takes them for Garmin's (the brief, the "read" line).
 */
function fetchState(db: DatabaseSync) {
  const r = db.prepare("SELECT refreshed_at, error, saved FROM fetches WHERE one = 1").get() as { refreshed_at: string | null; error: string | null; saved: number };
  return { refreshed_at: r.refreshed_at, error: r.error, saved: !!r.saved };
}

type Direction = "up" | "down" | "steady" | null;
type Measure = { id: string; label: string; unit: string; now: number | null; before: number | null; direction: Direction; better: boolean | null; shown: string; words: string };

function direction(now: number | null, before: number | null): Direction {
  if (now === null || before === null || before === 0) return null;
  const r = now / before - 1;
  return Math.abs(r) < STEADY ? "steady" : r > 0 ? "up" : "down";
}

function measure(id: string, label: string, unit: string, now: number | null, before: number | null, upIsBetter: boolean | null, shown: (n: number | null) => string): Measure {
  const d = direction(now, before);
  const better = d === null || d === "steady" || upIsBetter === null ? null : (d === "up") === upIsBetter;
  const vs = d === null ? "" : d === "steady" ? ", about as in the 3 weeks before" : `, ${d} from ${shown(before)} in the 3 weeks before`;
  return { id, label, unit, now, before, direction: d, better, shown: shown(now), words: now === null ? `${label}: no data in the last 7 days.` : `${label}: ${shown(now)}${vs}.` };
}

/** The trend from the kept days: the last 7 days against the 21 before, four weeks of totals, and every day. */
function view(db: DatabaseSync) {
  const date = today(db);
  const dates = windowDays(date);
  const rows = new Map((db.prepare(`SELECT * FROM days WHERE date >= ? AND date <= ?`).all(dates[0], date) as Day[]).map((r) => [r.date, r]));
  const days = dates.map((d) => rows.get(d) ?? null);
  const recent = days.slice(-7);
  const before = days.slice(0, -7);
  // Steps of a day not over yet would pull the average down: today's count isn't in it.
  const stepDays = (ds: (Day | null)[]) => ds.filter((d) => d && d.date !== date).map((d) => d!.steps);
  const training = (ds: (Day | null)[]) => (ds.some((d) => d) ? sum(ds.map((d) => d?.active_s ?? 0)) : null);
  // A week's training in the 3 weeks before, over the weeks there's history for: from the first day with anything in
  // it (a read sets every day's activities, so a day counts once it has one, or anything else), not 3 weeks always.
  const first = before.findIndex((d) => d && (d.activities > 0 || d.sleep_s !== null || d.steps !== null || d.hrv_ms !== null || d.bb_charged !== null));
  const trainingBefore = first < 0 ? null : training(before.slice(first))! / ((before.length - first) / 7);
  const { refreshed_at, error, saved } = fetchState(db);
  const measures = [
    measure("training", "Training", "min/week", round(training(recent) === null ? null : training(recent)! / 60), round(trainingBefore === null ? null : trainingBefore / 60), null, (n) => (n === null ? "–" : `${hm(n * 60)} a week`)),
    measure("sleep", "Sleep", "h/night", round(avg(recent.map((d) => d?.sleep_s ?? null)) === null ? null : avg(recent.map((d) => d?.sleep_s ?? null))! / 3600, 2), round(avg(before.map((d) => d?.sleep_s ?? null)) === null ? null : avg(before.map((d) => d?.sleep_s ?? null))! / 3600, 2), true, (n) => (n === null ? "–" : `${hm(n * 3600)} a night`)),
    measure("hrv", "Overnight HRV", "ms", round(avg(recent.map((d) => d?.hrv_ms ?? null))), round(avg(before.map((d) => d?.hrv_ms ?? null))), true, (n) => (n === null ? "–" : `${n} ms`)),
    measure("body_battery", "Body Battery charged", "a night", round(avg(recent.map((d) => d?.bb_charged ?? null))), round(avg(before.map((d) => d?.bb_charged ?? null))), true, (n) => (n === null ? "–" : `+${n} a night`)),
    measure("steps", "Steps", "a day", round(avg(stepDays(recent))), round(avg(stepDays(before))), true, (n) => (n === null ? "–" : `${n.toLocaleString("en-US")} a day`)),
  ];
  const by = (id: string) => measures.find((m) => m.id === id)!;
  const weeks = [0, 1, 2, 3].map((w) => {
    const ds = days.slice(w * 7, w * 7 + 7);
    const kinds = new Map<string, number>();
    for (const d of ds) for (const [k, s] of Object.entries(JSON.parse(d?.kinds ?? "{}") as Record<string, number>)) kinds.set(k, (kinds.get(k) ?? 0) + s);
    return {
      start: dates[w * 7]!,
      end: dates[w * 7 + 6]!,
      training_min: Math.round(sum(ds.map((d) => d?.active_s ?? 0)) / 60),
      activities: sum(ds.map((d) => d?.activities ?? 0)),
      distance_km: round(sum(ds.map((d) => d?.distance_m ?? 0)) / 1000, 1),
      sleep_h: round(avg(ds.map((d) => d?.sleep_s ?? null)) === null ? null : avg(ds.map((d) => d?.sleep_s ?? null))! / 3600, 2),
      sleep_score: round(avg(ds.map((d) => d?.sleep_score ?? null))),
      deep_h: round(avg(ds.map((d) => d?.deep_s ?? null)) === null ? null : avg(ds.map((d) => d?.deep_s ?? null))! / 3600, 2),
      rem_h: round(avg(ds.map((d) => d?.rem_s ?? null)) === null ? null : avg(ds.map((d) => d?.rem_s ?? null))! / 3600, 2),
      hrv_ms: round(avg(ds.map((d) => d?.hrv_ms ?? null))),
      bb_charged: round(avg(ds.map((d) => d?.bb_charged ?? null))),
      steps: round(avg(stepDays(ds))),
      kinds: [...kinds].sort((a, b) => b[1] - a[1]).map(([kind, s]) => ({ kind, label: kindWord(kind), minutes: Math.round(s / 60) })),
    };
  });
  const latest = [...days].reverse().find((d) => d && (d.hrv_ms !== null || d.sleep_s !== null)) ?? null;
  return {
    today: date,
    refreshed_at,
    saved,
    // Days the sample data wrote: only they are "sample numbers"; days an agent saved here are not.
    sample: saved && !!db.prepare("SELECT 1 FROM days WHERE sample = 1 LIMIT 1").get(),
    error,
    headline: headline(by("training").direction, by("hrv").direction ?? by("body_battery").direction ?? by("sleep").direction, refreshed_at !== null || saved),
    measures,
    weeks,
    last_night: latest && {
      date: latest.date,
      sleep_s: latest.sleep_s,
      sleep_score: latest.sleep_score,
      hrv_ms: latest.hrv_ms,
      hrv_week_ms: latest.hrv_week_ms,
      hrv_status: statusWord(latest.hrv_status),
      bb_charged: latest.bb_charged,
    },
    days: dates.map((d, i) => {
      const r = days[i];
      return { date: d, sleep_h: r?.sleep_s == null ? null : round(r.sleep_s / 3600, 2), sleep_score: r?.sleep_score ?? null, hrv_ms: r?.hrv_ms ?? null, bb_charged: r?.bb_charged ?? null, steps: r?.steps ?? null, training_min: r ? Math.round(r.active_s / 60) : null };
    }),
  };
}

function headline(training: Direction, recovery: Direction, read: boolean) {
  if (!read) return "Garmin hasn't been read yet.";
  const t = training === "up" ? "More training than the 3 weeks before" : training === "down" ? "Less training than the 3 weeks before" : training === "steady" ? "Training as in the 3 weeks before" : "No training to compare yet";
  const r = recovery === "up" ? "Recovery is up" : recovery === "down" ? "Recovery is down" : recovery === "steady" ? "Recovery is holding" : "No recovery data to compare yet";
  // One sentence: the training, and then the recovery.
  return `${t}, and ${r[0]!.toLowerCase()}${r.slice(1)}.`;
}

async function fetchActivities(ctx: Ctx, start: string, end: string): Promise<Activity[]> {
  const all: Activity[] = [];
  let offset: number | null = 0;
  for (let page = 0; page < PAGES && offset !== null; page++) {
    const r = (await ctx.call(GARMIN, "list_activities@1", { start, end, limit: 100, ...(offset ? { offset } : {}) })) as { activities: Activity[]; next_offset: number | null };
    all.push(...r.activities);
    offset = r.next_offset;
  }
  return all;
}

/** Each source read on its own: what one couldn't give stays as it was, and the first reason is kept. */
async function refresh(ctx: Ctx) {
  const end = today(ctx.db);
  const dates = windowDays(end);
  const start = dates[0]!;
  const range = { start, end };
  const [sleep, steps, recovery, activities] = await Promise.allSettled([
    ctx.call(GARMIN, "get_sleep@1", range) as Promise<{ nights: Night[] }>,
    ctx.call(GARMIN, "get_steps@1", range) as Promise<{ days: StepDay[] }>,
    ctx.call(GARMIN, "get_recovery@1", range) as Promise<{ hrv: Hrv[]; body_battery: Battery[] }>,
    fetchActivities(ctx, start, end),
  ]);
  const inWindow = (d: unknown): d is string => isDay(d) && d >= start && d <= end;
  const { db } = ctx;
  const anyRead = [sleep, steps, recovery, activities].some((r) => r.status === "fulfilled");
  // The first read from Garmin: the days saved here go, so none of them is mixed in with Garmin's.
  if (anyRead && fetchState(db).saved) db.prepare("DELETE FROM days").run();
  // Only the window's days are kept, as the install sheet says: a day that has fallen out of it goes.
  if (anyRead) db.prepare("DELETE FROM days WHERE date < ? OR date > ?").run(start, end);
  if (sleep.status === "fulfilled") {
    for (const n of sleep.value.nights)
      if (inWindow(n.date)) put(db, n.date, { sleep_s: num(n.sleep_s), deep_s: num(n.deep_s), light_s: num(n.light_s), rem_s: num(n.rem_s), awake_s: num(n.awake_s), sleep_score: num(n.score), sleep_stress: num(n.avg_stress) });
  }
  if (steps.status === "fulfilled") {
    for (const d of steps.value.days) if (inWindow(d.date)) put(db, d.date, { steps: num(d.steps), step_goal: num(d.goal) });
  }
  if (recovery.status === "fulfilled") {
    for (const h of recovery.value.hrv) if (inWindow(h.date)) put(db, h.date, { hrv_ms: num(h.last_night_avg_ms), hrv_week_ms: num(h.weekly_avg_ms), hrv_status: h.status ?? null });
    for (const b of recovery.value.body_battery) if (inWindow(b.date)) put(db, b.date, { bb_charged: num(b.charged), bb_drained: num(b.drained) });
  }
  if (activities.status === "fulfilled") {
    // Every day of the window is set, so an activity deleted on Garmin leaves its day.
    const byDay = new Map(dates.map((d) => [d, { active_s: 0, activities: 0, distance_m: 0, kinds: {} as Record<string, number> }]));
    for (const a of activities.value) {
      const d = byDay.get(String(a.start_local ?? "").slice(0, 10));
      if (!d) continue;
      const s = num(a.duration_s) ?? 0;
      d.active_s += s;
      d.activities += 1;
      d.distance_m += num(a.distance_m) ?? 0;
      const k = a.type || "other";
      d.kinds[k] = (d.kinds[k] ?? 0) + s;
    }
    for (const [date, d] of byDay) put(db, date, { ...d, kinds: JSON.stringify(d.kinds) });
  }
  const reads = [sleep, steps, recovery, activities];
  const failed = reads.find((r) => r.status === "rejected") as PromiseRejectedResult | undefined;
  // Part of Garmin read: the line names the part that wasn't, or says "Part of" when more than one wasn't.
  const missing = PARTS.filter((_, i) => reads[i]!.status === "rejected");
  const partly = (reason: unknown) => {
    const m = message(reason);
    if (m !== "Garmin couldn't be read.") return m;
    return missing.length === 1 ? `${missing[0]} couldn't be read from Garmin.` : "Part of Garmin couldn't be read.";
  };
  if (anyRead) db.prepare("UPDATE fetches SET refreshed_at = ?, saved = 0, error = ? WHERE one = 1").run(now(), failed ? partly(failed.reason) : null);
  else db.prepare("UPDATE fetches SET error = ? WHERE one = 1").run(message(failed!.reason));
}

/** A day saved here: its date counted from today (in_days), or given (date). */
type SavedDay = Partial<Omit<Day, "date" | "kinds">> & { date?: string; in_days?: number; kinds?: Record<string, number> };

const ops = {
  // `timezone`, which a page sent before 0.5.0, is taken and not used: the owner's comes with every call (ctx.timeZone).
  async "refresh@1"(_input: { timezone?: string }, ctx: Ctx) {
    await refresh(ctx);
    return view(ctx.db);
  },

  "trend@1"(_input: { timezone?: string }, { db }: Ctx) {
    return view(db);
  },

  "save_days@1"(input: { days: SavedDay[] }, { db, sample }: Ctx) {
    const date = today(db);
    for (const d of input.days) {
      const day = d.in_days !== undefined ? addDays(date, d.in_days) : d.date;
      if (!isDay(day)) throw new Error("each day needs date (YYYY-MM-DD) or in_days");
      const { in_days: _i, date: _d, kinds, ...rest } = d;
      put(db, day, { ...rest, ...(kinds ? { kinds: JSON.stringify(kinds) } : {}) }, sample);
    }
    db.prepare("UPDATE fetches SET refreshed_at = NULL, saved = 1, error = NULL WHERE one = 1").run();
    return view(db);
  },

  "sample_rows@1"(_input: Record<string, never>, { db }: Ctx) {
    return { rows: Number((db.prepare("SELECT COUNT(*) AS n FROM days WHERE sample = 1").get() as { n: number }).n) };
  },

  "remove_sample_data@1"(_input: Record<string, never>, { db }: Ctx) {
    const removed = Number(db.prepare("DELETE FROM days WHERE sample = 1").run().changes);
    // No day left: nothing saved here either, so the page says Garmin hasn't been read yet, as before the sample data.
    db.prepare("UPDATE fetches SET saved = 0 WHERE one = 1 AND saved = 1 AND NOT EXISTS (SELECT 1 FROM days)").run();
    return { removed };
  },

  "brief_lines@1"(_input: Record<string, never>, { db, locale }: Ctx) {
    const v = view(db);
    if (v.refreshed_at === null) return { lines: [] };
    const lines: { id: string; label: string; text: string }[] = [];
    const n = v.last_night;
    if (n && n.date >= addDays(v.today, -1)) {
      const parts = [
        n.sleep_s !== null ? `slept ${hm(n.sleep_s)}${n.sleep_score !== null ? ` (score ${Math.round(n.sleep_score)})` : ""}` : null,
        n.hrv_ms !== null ? `HRV ${Math.round(n.hrv_ms)} ms${n.hrv_status ? ` (${n.hrv_status.toLowerCase()})` : ""}` : null,
        n.bb_charged !== null ? `Body Battery +${Math.round(n.bb_charged)}` : null,
      ].filter(Boolean);
      // Last night only when it's today's; an older one (the watch not synced yet, a brief before the morning's read)
      // by its weekday: it is yesterday's at most. The weekday is written in the owner's language (ctx.locale), as the dates are.
      const night = n.date === v.today ? "Last night" : `The night to ${new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" }).format(new Date(`${n.date}T12:00:00Z`))}`;
      if (parts.length) lines.push({ id: "last_night", label: "Last night", text: `${night}: ${parts.join(", ")}.` });
    }
    const w = v.weeks[3]!;
    if (v.measures.some((m) => m.now !== null)) {
      const did = w.activities ? `${w.activities} ${w.activities === 1 ? "activity" : "activities"}, ${hm(w.training_min * 60)}` : "no activities";
      lines.push({ id: "trend", label: "Training and recovery", text: `Last 7 days: ${did}. ${v.headline}` });
    }
    return { lines };
  },

  "widget_trend@1"(_input: Record<string, never>, { db }: Ctx) {
    const v = view(db);
    const unread = v.refreshed_at === null && !v.saved;
    const arrow = (d: Direction) => (d === "up" ? "↑" : d === "down" ? "↓" : d === "steady" ? "→" : "");
    const tone = (m: Measure) => (m.better === true ? "good" : m.better === false ? "low" : "flat");
    const rows = v.measures
      .filter((m) => m.id !== "steps")
      .map((m) => ({ id: m.id, label: m.id === "body_battery" ? "Body Battery" : m.id === "hrv" ? "HRV" : m.label, value: m.shown.replace(/ a (week|night|day)$/, ""), arrow: arrow(m.direction), tone: tone(m) }));
    const most = Math.max(1, ...v.weeks.map((w) => w.training_min));
    const hrv = v.measures.find((m) => m.id === "hrv")!;
    const n = v.last_night;
    return {
      unread,
      failed: !!v.error,
      headline: v.headline,
      hrv: n?.hrv_ms != null ? Math.round(n.hrv_ms) : null,
      hrvStatus: n?.hrv_status ?? null,
      // Garmin's own word: "Balanced" is where it should be; "Unbalanced", "Low" and "Poor" aren't.
      hrvStatusTone: n?.hrv_status == null ? "flat" : n.hrv_status === "Balanced" ? "good" : "low",
      hrvArrow: arrow(hrv.direction),
      hrvTone: tone(hrv),
      sleep: n?.sleep_s != null ? hm(n.sleep_s) : null,
      rows,
      bars: v.weeks.map((w, i) => ({ ht: Math.max(4, Math.round((w.training_min / most) * 100)), label: i === 3 ? "Last 7 days" : `${3 - i} wk`, min: hm(w.training_min * 60), now: i === 3 })),
      text: unread ? "Garmin hasn't been read yet." : v.saved ? `${v.headline} (From days saved here, not read from Garmin.)` : v.headline,
    };
  },
};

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
