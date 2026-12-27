// SPDX-License-Identifier: Apache-2.0
// Running Log: runs typed in by hand, and runs brought in from Garmin through the Garmin connection, which the app can
// do without. A run from Garmin keeps its activity's id (garmin_id): an import skips the ones already here, and the
// ones whose run was deleted (garmin_skipped).
import { randomUUID } from "node:crypto";

type Db = {
  prepare(sql: string): {
    run(...p: unknown[]): { changes: number | bigint };
    all(...p: unknown[]): unknown[];
    get(...p: unknown[]): unknown;
  };
  transaction<T>(fn: () => T): T;
};
/** What an operation gets: its database, calls to the connection, the owner's time zone and language, and `sample` on a sample replay's calls, whose runs are marked for Remove sample data (ABI 2.9). */
type Ctx = { db: Db; sample?: boolean; call?: (capability: string, operation: string, input: unknown) => Promise<unknown>; timeZone?: string; locale?: string };
type Range = { from?: string; to?: string };
type RunRow = { id: string; date: string; distance_km: number; duration_seconds: number; notes: string | null; garmin_id: number | null; recorded_at: string };
/** A run as delete_run gives it back and restore_run takes it. */
type Run = { runId: string; date: string; distanceKm: number; durationSeconds: number; notes?: string; garminId?: number; recordedAt: string };
type Activity = { id: number | null; name: string | null; type: string | null; start_local: string | null; duration_s: number | null; distance_m: number | null };

const pad = (n: number) => String(n).padStart(2, "0");
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
/** Today in the owner's zone (ctx.timeZone): the runtime's own needn't be theirs. */
const today = (timeZone?: string) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
/** `date` (YYYY-MM-DD) moved by `n` calendar days, counted at noon so DST changes don't matter. */
const addDays = (date: string, n: number) => {
  const d = new Date(`${date}T12:00:00`);
  d.setDate(d.getDate() + n);
  return iso(d);
};

function where({ from, to }: Range): { sql: string; params: string[] } {
  const clauses: string[] = [];
  const params: string[] = [];
  if (from) (clauses.push("date >= ?"), params.push(from));
  if (to) (clauses.push("date <= ?"), params.push(to));
  return { sql: clauses.length ? `WHERE ${clauses.join(" AND ")}` : "", params };
}

const round = (n: number, digits: number) => Math.round(n * 10 ** digits) / 10 ** digits;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** "12.3" (one decimal), "123" from 100 km, as the page writes them. */
const kmText = (km: number) => (km >= 100 ? String(Math.round(km)) : round(km, 1).toFixed(1));
/** Seconds per km as "5:24". */
const paceText = (s: number) => `${Math.floor(Math.round(s) / 60)}:${pad(Math.round(s) % 60)}`;

const GARMIN = "garmin";
/** Garmin's kinds of activity that are runs. */
const RUN_TYPES = new Set(["running", "trail_running", "treadmill_running", "track_running"]);
/** The first import reads this many days, up to today. */
const FIRST_DAYS = 30;
/** Later imports start this many days before the last one's end, so a run uploaded late still comes in. */
const OVERLAP_DAYS = 2;
/** Garmin gives at most 366 days at a time. */
const MAX_DAYS = 366;
/** At most this many pages of 100 activities are read in one import. */
const PAGES = 20;
/** A run typed by hand matches a Garmin run on its day when their distances are within this share of Garmin's. */
const MATCH = 0.1;

const CONNECT = "Connect Garmin to bring in your runs.";
const REFUSED = "Garmin refused the secret, so replace it in Connections.";
const UNREAD = "Garmin couldn't be read.";

/** What the Garmin connection said, without the "list_activities@1 failed: " Hewn puts before it. */
const said = (e: unknown) => String((e as { message?: unknown })?.message ?? e).replace(/^[\w-]+(?:\/[\w-]+)?@\d+ failed: /, "").slice(0, 300);

/** The Garmin connection isn't there, isn't allowed yet, or has no secret: the codes Hewn gives, and its own words. */
const notConnected = (e: unknown) => {
  const code = (e as { code?: unknown })?.code;
  if (code === "not_allowed" || code === "not_installed" || code === "not_ready") return true;
  return /^garmin is not ready|^No Garmin secret yet/.test(said(e));
};

/**
 * Why a call to the Garmin connection failed, as one plain line for the owner, who is the one to fix it: Garmin not
 * connected, its secret refused, or Garmin out of reach. The connection's own words go to the log. Only these are
 * the owner's: "Garmin refused the secret…" and "Garmin refused the token it gave for the secret…" (400, 401 or 403
 * on the trade, 401 on a read), "Garmin answered 401 for …" or 403, "Garmin answered 429 for …" or a 5xx, "Garmin's
 * limit on requests is used up…", "Garmin gave no token for the secret.", "Garmin's answer for … wasn't a list…",
 * "The request wasn't sent: …", and the network or the call's deadline failing it ("fetch failed", "timed out",
 * "deadline exceeded"). Anything else ("Garmin gives at most 366 days…", "Garmin answered 400…") is this app's own
 * mistake: null, and the call fails, to be fixed in the app.
 */
function garminTrouble(e: unknown): string | null {
  if (notConnected(e)) return CONNECT;
  const m = said(e);
  const problem = /^Garmin refused the (secret|token)\b|^Garmin answered 40[13]\b/.test(m)
    ? REFUSED
    : /^Garmin answered (429|5\d\d)\b|^Garmin's limit on requests is used up|^Garmin gave no token|^Garmin's answer for .* wasn't a list|^The request wasn't sent|fetch failed|timed? ?out|deadline exceeded/i.test(m)
      ? UNREAD
      : null;
  if (problem) console.log(`Garmin couldn't be read: ${m}`);
  return problem;
}

/**
 * Garmin's name for a run, kept as its note only when someone wrote it: Garmin's default names are the place and the
 * kind ("Stockholm Running", "Treadmill Running", "Trail Running", "Running"), so a name that ends in "Running", or is
 * the activity's type in words, is left out. "Easy run" or "Long run" is someone's own. Compared without case.
 */
function ownName(name: string | null, type: string): string | null {
  const n = name?.trim().replace(/\s+/g, " ") ?? "";
  const lower = n.toLowerCase();
  if (!n || lower === type.replace(/_/g, " ").toLowerCase() || /(^|\s)running$/.test(lower)) return null;
  return n;
}

function runOf(r: RunRow): Run {
  return {
    runId: r.id,
    date: r.date,
    distanceKm: r.distance_km,
    durationSeconds: r.duration_seconds,
    ...(r.notes !== null ? { notes: r.notes } : {}),
    ...(r.garmin_id !== null ? { garminId: r.garmin_id } : {}),
    recordedAt: r.recorded_at,
  };
}

export const operations = {
  "record_run@1"(input: { distanceKm: number; durationSeconds: number; date?: string; notes?: string }, { db, sample, timeZone }: Ctx) {
    const runId = randomUUID();
    db.prepare(
      "INSERT INTO runs (id, date, distance_km, duration_seconds, notes, recorded_at, sample) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).run(runId, input.date ?? today(timeZone), input.distanceKm, input.durationSeconds, input.notes ?? null, new Date().toISOString(), sample ? 1 : 0);
    return { runId };
  },

  "list_runs@1"(input: Range, { db }: Ctx) {
    const w = where(input);
    const rows = db
      .prepare(`SELECT id, date, distance_km, duration_seconds, notes, garmin_id FROM runs ${w.sql} ORDER BY date, recorded_at`)
      .all(...w.params) as RunRow[];
    return {
      runs: rows.map((r) => ({
        runId: r.id,
        date: r.date,
        distanceKm: r.distance_km,
        durationSeconds: r.duration_seconds,
        ...(r.notes !== null ? { notes: r.notes } : {}),
        ...(r.garmin_id !== null ? { fromGarmin: true } : {}),
      })),
    };
  },

  "get_summary@1"(input: Range, { db }: Ctx) {
    const w = where(input);
    const r = db
      .prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(distance_km), 0) AS km, COALESCE(SUM(duration_seconds), 0) AS s FROM runs ${w.sql}`)
      .get(...w.params) as { n: number; km: number; s: number };
    return {
      runCount: r.n,
      totalDistanceKm: round(r.km, 2),
      totalDurationSeconds: r.s,
      averageDistanceKm: r.n ? round(r.km / r.n, 2) : null,
      averagePaceSecondsPerKm: r.km > 0 ? Math.round(r.s / r.km) : null,
    };
  },

  "delete_run@1"(input: { runId: string }, { db }: Ctx) {
    return db.transaction(() => {
      const row = db.prepare("SELECT id, date, distance_km, duration_seconds, notes, garmin_id, recorded_at FROM runs WHERE id = ?").get(input.runId) as RunRow | undefined;
      if (!row) throw new Error("No run with that id.");
      db.prepare("DELETE FROM runs WHERE id = ?").run(input.runId);
      // A run from Garmin stays deleted: the next import skips its activity.
      if (row.garmin_id !== null) db.prepare("INSERT OR IGNORE INTO garmin_skipped (garmin_id) VALUES (?)").run(row.garmin_id);
      return { deleted: true, runId: input.runId, run: runOf(row) };
    });
  },

  "sample_rows@1"(_input: Record<string, never>, { db }: Ctx) {
    return { rows: (db.prepare("SELECT COUNT(*) AS n FROM runs WHERE sample = 1").get() as { n: number }).n };
  },

  "remove_sample_data@1"(_input: Record<string, never>, { db }: Ctx) {
    const runs = Number(db.prepare("DELETE FROM runs WHERE sample = 1").run().changes);
    return { removed: runs, runs };
  },

  // A restored run is the owner's, even one the sample data first added: Undo is their own act.
  "restore_run@1"(input: { run: Run }, { db }: Ctx) {
    const r = input.run;
    return db.transaction(() => {
      if (db.prepare("SELECT 1 FROM runs WHERE id = ?").get(r.runId)) throw new Error("That run is already in the log.");
      // Its Garmin activity comes back with it, unless another run has taken it since.
      const garminId = r.garminId !== undefined && !db.prepare("SELECT 1 FROM runs WHERE garmin_id = ?").get(r.garminId) ? r.garminId : null;
      db.prepare(
        "INSERT INTO runs (id, date, distance_km, duration_seconds, notes, recorded_at, garmin_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
      ).run(r.runId, r.date, r.distanceKm, r.durationSeconds, r.notes ?? null, r.recordedAt, garminId);
      if (garminId !== null) db.prepare("DELETE FROM garmin_skipped WHERE garmin_id = ?").run(garminId);
      return { runId: r.runId };
    });
  },

  /**
   * Whether runs can come in from Garmin, for the page's Get runs from Garmin. Once an import has worked, Garmin isn't
   * asked; before that, one day of activities is asked for, to learn whether the connection is there and allowed.
   */
  async "garmin_status@1"(_input: Record<string, never>, ctx: Ctx) {
    const s = ctx.db.prepare("SELECT last_import_at FROM garmin_state WHERE id = 1").get() as { last_import_at: string | null } | undefined;
    const lastImportAt = s?.last_import_at ?? null;
    if (lastImportAt) return { connected: true, lastImportAt };
    try {
      if (!ctx.call) throw Object.assign(new Error("no calls"), { code: "not_allowed" });
      await ctx.call(GARMIN, "list_activities@1", { start: today(ctx.timeZone), end: today(ctx.timeZone), limit: 1 });
      return { connected: true, lastImportAt };
    } catch (e) {
      // There but failing (a refused secret, Garmin down): Get runs from Garmin says why when it's pressed.
      return { connected: !notConnected(e), lastImportAt };
    }
  },

  async "import_runs@1"(_input: Record<string, never>, ctx: Ctx) {
    const { db } = ctx;
    const end = today(ctx.timeZone);
    // Up to tomorrow, so a run already started tomorrow somewhere east of this clock is in it, as Garmin's own default.
    const to = addDays(end, 1);
    const state = db.prepare("SELECT last_end FROM garmin_state WHERE id = 1").get() as { last_end: string | null } | undefined;
    let from = state?.last_end ? addDays(state.last_end, -OVERLAP_DAYS) : addDays(end, -(FIRST_DAYS - 1));
    if (from > end) from = addDays(end, -OVERLAP_DAYS);
    if (from < addDays(to, -(MAX_DAYS - 1))) from = addDays(to, -(MAX_DAYS - 1));

    const activities: Activity[] = [];
    try {
      if (!ctx.call) throw Object.assign(new Error("no calls"), { code: "not_allowed" });
      let offset: number | null = 0;
      for (let page = 0; page < PAGES && offset !== null; page++) {
        const r = (await ctx.call(GARMIN, "list_activities@1", { start: from, end: to, limit: 100, ...(offset ? { offset } : {}) })) as { activities: Activity[]; next_offset: number | null };
        activities.push(...(Array.isArray(r?.activities) ? r.activities : []));
        offset = typeof r?.next_offset === "number" && r.next_offset > (offset ?? 0) ? r.next_offset : null;
      }
    } catch (e) {
      const problem = garminTrouble(e);
      if (problem === null) throw e;
      // Not there any more: the page shows Connect Garmin again. Where the next import starts stays.
      if (problem === CONNECT) db.prepare("UPDATE garmin_state SET last_import_at = NULL WHERE id = 1").run();
      // The owner's to fix, not the app's: said, not thrown, so no failure is kept and no fix is offered.
      return { added: 0, matched: 0, from, to, problem };
    }

    let added = 0;
    let matched = 0;
    db.transaction(() => {
      const seen = db.prepare("SELECT 1 FROM runs WHERE garmin_id = ? UNION ALL SELECT 1 FROM garmin_skipped WHERE garmin_id = ?");
      const hands = db.prepare("SELECT id, distance_km, recorded_at FROM runs WHERE garmin_id IS NULL AND date = ?");
      const now = new Date().toISOString();
      // The Garmin runs not in the log yet, once each.
      const fresh = new Map<number, { id: number; date: string; km: number; seconds: number; name: string | null }>();
      for (const a of activities) {
        if (typeof a?.id !== "number" || !RUN_TYPES.has(a.type ?? "") || fresh.has(a.id)) continue;
        const date = /^\d{4}-\d{2}-\d{2}/.exec(a.start_local ?? "")?.[0];
        if (!date || typeof a.distance_m !== "number" || typeof a.duration_s !== "number") continue;
        const km = round(a.distance_m / 1000, 2);
        const seconds = Math.round(a.duration_s);
        if (!(km > 0) || !(seconds > 0) || seen.get(a.id, a.id)) continue;
        fresh.set(a.id, { id: a.id, date, km, seconds, name: ownName(a.name, a.type ?? "") });
      }
      // A run typed by hand is the same run as Garmin's on its day within 10% of Garmin's distance. Per day, the
      // closest pairs are matched first, so each hand-typed run goes to the Garmin run nearest to it.
      const twinOf = new Map<number, string>();
      for (const date of new Set([...fresh.values()].map((g) => g.date))) {
        const own = (hands.all(date) as { id: string; distance_km: number; recorded_at: string }[]);
        const pairs = [...fresh.values()].filter((g) => g.date === date).flatMap((g) =>
          own.filter((h) => Math.abs(h.distance_km - g.km) <= g.km * MATCH).map((h) => ({ g: g.id, h: h.id, off: Math.abs(h.distance_km - g.km), at: h.recorded_at })),
        );
        pairs.sort((x, y) => x.off - y.off || x.at.localeCompare(y.at) || x.g - y.g);
        const taken = new Set<string>();
        for (const p of pairs) if (!twinOf.has(p.g) && !taken.has(p.h)) (twinOf.set(p.g, p.h), taken.add(p.h));
      }
      for (const g of fresh.values()) {
        const hand = twinOf.get(g.id);
        if (hand) {
          // The same run, typed by hand: it becomes Garmin's, and the week's km doesn't count it twice.
          // A sample run Garmin has too is a real one: Remove sample data leaves it.
          db.prepare("UPDATE runs SET garmin_id = ?, sample = 0 WHERE id = ?").run(g.id, hand);
          matched++;
        } else {
          db.prepare("INSERT INTO runs (id, date, distance_km, duration_seconds, notes, recorded_at, garmin_id) VALUES (?, ?, ?, ?, ?, ?, ?)").run(randomUUID(), g.date, g.km, g.seconds, g.name, now, g.id);
          added++;
        }
      }
      db.prepare("UPDATE garmin_state SET last_import_at = ?, last_end = ? WHERE id = 1").run(now, end);
    });
    return { added, matched, from, to };
  },

  "widget_week@1"(_input: Record<string, never>, { db, timeZone, locale }: Ctx) {
    const date = today(timeZone);
    const monday = addDays(date, -((new Date(`${date}T12:00:00`).getDay() + 6) % 7));
    const week = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
    const rows = db.prepare("SELECT date, distance_km FROM runs WHERE date >= ? AND date <= ?").all(week[0], week[6]) as { date: string; distance_km: number }[];
    const perDay = week.map((d) => rows.filter((r) => r.date === d).reduce((s, r) => s + r.distance_km, 0));
    const top = Math.max(0, ...perDay);
    const total = perDay.reduce((a, b) => a + b, 0);
    const count = rows.length;
    const last = db.prepare("SELECT date, distance_km, duration_seconds FROM runs ORDER BY date DESC, recorded_at DESC LIMIT 1").get() as { date: string; distance_km: number; duration_seconds: number } | undefined;

    // The plain words say when the last run was; the drawing shows no date (it can't follow the reader's locale).
    const ago = last ? Math.round((Date.parse(`${date}T12:00:00`) - Date.parse(`${last.date}T12:00:00`)) / 864e5) : 0;
    const on = (o: Intl.DateTimeFormatOptions) => `on ${new Date(`${last!.date}T12:00:00`).toLocaleDateString(locale, o)}`;
    const when = !last ? "" : ago === 0 ? "today" : ago === 1 ? "yesterday" : ago > 1 && ago < 7 ? on({ weekday: "long" }) : on({ day: "numeric", month: "long", year: "numeric" });
    const lastLine = last ? ` Last run ${kmText(last.distance_km)} km ${when}.` : "";
    const text = (count ? `This week: ${kmText(total)} km in ${plural(count, "run")}.` : "No runs this week.") + lastLine;

    return {
      text,
      count,
      km: kmText(total),
      runs: plural(count, "run"),
      // Monday to Sunday: a bar's height is its day's km against the week's longest day; a day with no run is an empty slot.
      days: week.map((d, i) => ({
        letter: "MTWTFSS"[i],
        run: perDay[i] > 0,
        h: perDay[i] > 0 ? Math.max(6, Math.round((perDay[i] / top) * 100)) : 0,
        today: d === date,
      })),
      last: last ? { km: kmText(last.distance_km), pace: paceText(last.duration_seconds / last.distance_km) } : null,
    };
  },
};
