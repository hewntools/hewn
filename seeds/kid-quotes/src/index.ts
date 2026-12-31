// SPDX-License-Identifier: Apache-2.0
type Db = {
  exec(sql: string): void;
  prepare(sql: string): { run(...p: unknown[]): { changes: number; lastInsertRowid: number }; all(...p: unknown[]): any[]; get(...p: unknown[]): any };
  transaction<T>(fn: () => T): T;
};
/** What an operation gets: its database, the owner's time zone and language, and `sample` on a sample replay's calls, whose rows are marked for Remove sample data (ABI 2.9). */
type Ctx = { db: Db; sample?: boolean; timeZone?: string; locale?: string };

type KidRow = { id: number; name: string; birthdate: string | null };
type QuoteRow = {
  id: number;
  kid_id: number;
  kid_name: string;
  birthdate: string | null;
  text: string;
  context: string | null;
  said_on: string;
  created_at: string;
};

const WIDGET_MAX = 280;

// ---------- dates ----------

/** Today in `timeZone` (the owner's, ctx.timeZone; without one, the runtime's), else in UTC. */
function today(timeZone?: string): string {
  const now = new Date();
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
    const s = `${get("year")}-${get("month")}-${get("day")}`;
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  } catch {
    // no time zone data: fall back to UTC
  }
  return now.toISOString().slice(0, 10);
}

function parts(s: string): [number, number, number] {
  return [Number(s.slice(0, 4)), Number(s.slice(5, 7)), Number(s.slice(8, 10))];
}

function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

function dayNumber(y: number, m: number, d: number): number {
  return Math.round(Date.UTC(y, m - 1, d) / 86400000);
}

export function isDate(s: unknown): s is string {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = parts(s);
  return m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m);
}

function checkDate(s: string, field: string): string {
  if (!isDate(s)) throw new Error(`${field} must be a real date (YYYY-MM-DD), got '${s}'`);
  return s;
}

/** Whole years and months from birth to `on`. A birthday on a day the month doesn't have
 *  (Feb 29, the 31st) falls on that month's last day. null when `on` is before birth. */
export function ageAt(birth: string, on: string): { years: number; months: number } | null {
  const [by, bm, bd] = parts(birth);
  const [oy, om, od] = parts(on);
  let months = (oy - by) * 12 + (om - bm);
  if (od < Math.min(bd, daysInMonth(oy, om))) months--;
  if (months < 0) return null;
  return { years: Math.floor(months / 12), months: months % 12 };
}

export function formatAge(birth: string | null, on: string): string | null {
  if (!birth) return null;
  const a = ageAt(birth, on);
  if (!a) return null;
  if (a.years > 0 && a.months > 0) return `${a.years} y ${a.months} m`;
  if (a.years > 0) return `${a.years} y`;
  return `${a.months} m`;
}

/** Years between `said` and `date` when `said` is within ±3 days of the same month-day in an earlier year. */
export function yearsAgoOnThisDay(said: string, date: string): number | null {
  const [sy, sm, sd] = parts(said);
  const [y, m, d] = parts(date);
  const s = dayNumber(sy, sm, sd);
  let best: { k: number; diff: number } | null = null;
  for (const k of [y - sy - 1, y - sy, y - sy + 1]) {
    if (k < 1) continue;
    const ay = y - k;
    const diff = Math.abs(s - dayNumber(ay, m, Math.min(d, daysInMonth(ay, m))));
    if (diff <= 3 && (!best || diff < best.diff)) best = { k, diff };
  }
  return best ? best.k : null;
}

// ---------- rows ----------

const QUOTE_SELECT = `SELECT q.id, q.kid_id, k.name AS kid_name, k.birthdate, q.text, q.context, q.said_on, q.created_at
  FROM quotes q JOIN kids k ON k.id = q.kid_id`;

function toQuote(r: QuoteRow) {
  return {
    id: r.id,
    kid_id: r.kid_id,
    kid: r.kid_name,
    text: r.text,
    context: r.context,
    said_on: r.said_on,
    created_at: r.created_at,
    age_at_time: formatAge(r.birthdate, r.said_on),
  };
}

function getQuoteRow(db: Db, id: number): QuoteRow | undefined {
  return db.prepare(`${QUOTE_SELECT} WHERE q.id = ?`).get(id);
}

function findKid(db: Db, kid: string | number): KidRow {
  if (typeof kid === "number") {
    const row = db.prepare("SELECT id, name, birthdate FROM kids WHERE id = ?").get(kid);
    if (!row) throw new Error(`No kid with id ${kid}`);
    return row;
  }
  const name = kid.trim();
  const row =
    db.prepare("SELECT id, name, birthdate FROM kids WHERE name = ? COLLATE NOCASE").get(name) ??
    (/^\d+$/.test(name) ? db.prepare("SELECT id, name, birthdate FROM kids WHERE id = ?").get(Number(name)) : undefined);
  if (!row) {
    const names = db.prepare("SELECT name FROM kids ORDER BY name").all().map((k: any) => k.name);
    const known = names.length ? `the kids are ${names.join(", ")}` : "no kids are added yet";
    throw new Error(`No kid named '${name}' (${known}), so add them with add_kid first.`);
  }
  return row;
}

function cleanText(text: string): string {
  const t = text.trim();
  if (!t) throw new Error("text can't be empty");
  if (t.length > 500) throw new Error("text can be at most 500 characters");
  return t;
}

function cleanContext(context: string | null | undefined): string | null {
  const c = (context ?? "").trim();
  return c ? c : null;
}

function checkAge(kid: KidRow, saidOn: string) {
  if (kid.birthdate && saidOn < kid.birthdate) {
    throw new Error(`${saidOn} is before ${kid.name}'s birthdate (${kid.birthdate})`);
  }
}

// ---------- widget ----------

/** The month a quote was said in `locale`: "March 2025" (en-US, version 1's), "mars 2025" (sv-SE). */
const monthYear = (date: string, locale = "en-US") => new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${date.slice(0, 7)}-15T00:00:00Z`));

function attribution(r: QuoteRow, locale?: string): string {
  const age = formatAge(r.birthdate, r.said_on);
  return [r.kid_name, age, monthYear(r.said_on, locale)].filter(Boolean).join(", ");
}

/** The widget line: '"…" — Name, 4 y 7 m, March 2025', its month in `locale` (the owner's; en-US for version 1). */
export function widgetText(r: QuoteRow, locale?: string): string {
  return `"${r.text}" — ${attribution(r, locale)}`;
}

export function fitsWidget(r: QuoteRow): boolean {
  return widgetText(r).length <= WIDGET_MAX;
}

function fittingQuotes(db: Db): QuoteRow[] {
  return (db.prepare(`${QUOTE_SELECT} ORDER BY q.said_on DESC, q.id DESC`).all() as QuoteRow[]).filter(fitsWidget);
}

function currentQuoteId(db: Db): number | null {
  const s = db.prepare("SELECT current_quote_id FROM widget_state WHERE id = 1").get();
  return s?.current_quote_id ?? null;
}

function pickRandom<T>(items: T[]): T {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return items[buf[0] % items.length];
}

// ---------- operations ----------

/** delete_kid@2: the same as @1, hitl (ABI 2.9), so it waits for the owner whenever they didn't start it. */
function deleteKidHitl(input: { kid: string | number; quotes?: number }, ctx: Ctx): unknown {
  return operations["delete_kid@1"](input, ctx);
}

export const operations = {
  "add_kid@1": (input: { name: string; birthdate?: string | null }, ctx: Ctx) => {
    const { db } = ctx;
    const name = input.name.trim().replace(/\s+/g, " ");
    if (!name) throw new Error("name can't be empty");
    const birthdate = input.birthdate ? checkDate(input.birthdate, "birthdate") : null;
    if (birthdate && birthdate > today(ctx.timeZone)) throw new Error("The birthdate can't be in the future.");
    if (db.prepare("SELECT 1 FROM kids WHERE name = ? COLLATE NOCASE").get(name)) {
      throw new Error(`A kid named '${name}' already exists`);
    }
    const r = db.prepare("INSERT INTO kids (name, birthdate, created_at, sample) VALUES (?, ?, ?, ?)").run(name, birthdate, new Date().toISOString(), ctx.sample ? 1 : 0);
    return { id: Number(r.lastInsertRowid), name, birthdate };
  },

  "list_kids@1": (_input: {}, ctx: Ctx) => {
    const kids = ctx.db
      .prepare(
        `SELECT k.id, k.name, k.birthdate, COUNT(q.id) AS quote_count, MAX(q.created_at) AS last_quote_at
         FROM kids k LEFT JOIN quotes q ON q.kid_id = k.id
         GROUP BY k.id ORDER BY k.name COLLATE NOCASE`,
      )
      .all();
    return kids.map((k: any) => ({
      id: k.id,
      name: k.name,
      birthdate: k.birthdate,
      quote_count: k.quote_count,
      last_quote_at: k.last_quote_at ?? null,
      age: formatAge(k.birthdate, today(ctx.timeZone)),
    }));
  },

  "add_quote@1": (input: { text: string; kid: string | number; said_on?: string; context?: string | null }, ctx: Ctx) => {
    const { db } = ctx;
    const text = cleanText(input.text);
    const kid = findKid(db, input.kid);
    const saidOn = input.said_on ? checkDate(input.said_on, "said_on") : today(ctx.timeZone);
    checkAge(kid, saidOn);
    const r = db
      .prepare("INSERT INTO quotes (kid_id, text, context, said_on, created_at, sample) VALUES (?, ?, ?, ?, ?, ?)")
      .run(kid.id, text, cleanContext(input.context), saidOn, new Date().toISOString(), ctx.sample ? 1 : 0);
    return toQuote(getQuoteRow(db, Number(r.lastInsertRowid))!);
  },

  "update_quote@1": (
    input: { id: number; text?: string; kid?: string | number; said_on?: string; context?: string | null },
    ctx: Ctx,
  ) => {
    const { db } = ctx;
    const row = getQuoteRow(db, input.id);
    if (!row) throw new Error(`No quote with id ${input.id}`);
    const text = input.text !== undefined ? cleanText(input.text) : row.text;
    const kid = input.kid !== undefined ? findKid(db, input.kid) : { id: row.kid_id, name: row.kid_name, birthdate: row.birthdate };
    const saidOn = input.said_on !== undefined ? checkDate(input.said_on, "said_on") : row.said_on;
    const context = input.context !== undefined ? cleanContext(input.context) : row.context;
    checkAge(kid, saidOn);
    // A sample quote the owner edits is theirs from then on: Remove sample data leaves it.
    db.prepare("UPDATE quotes SET text = ?, kid_id = ?, said_on = ?, context = ?, sample = 0 WHERE id = ?").run(text, kid.id, saidOn, context, row.id);
    return toQuote(getQuoteRow(db, row.id)!);
  },

  "delete_quote@1": (input: { id: number }, ctx: Ctx) => {
    const { db } = ctx;
    return db.transaction(() => {
      const r = db.prepare("DELETE FROM quotes WHERE id = ?").run(input.id);
      if (!r.changes) throw new Error(`No quote with id ${input.id}`);
      db.prepare("DELETE FROM widget_shown WHERE quote_id = ?").run(input.id);
      db.prepare("UPDATE widget_state SET current_quote_id = NULL, shown_at = NULL WHERE current_quote_id = ?").run(input.id);
      return { deleted: true as const, id: input.id };
    });
  },

  "delete_kid@2": deleteKidHitl,
  "delete_kid@1": (input: { kid: string | number; quotes?: number }, ctx: Ctx) => {
    const { db } = ctx;
    const kid = findKid(db, input.kid);
    return db.transaction(() => {
      // Their quotes go with them, and the widget forgets any of them it showed.
      const ids = db.prepare("SELECT id FROM quotes WHERE kid_id = ?").all(kid.id).map((r: any) => r.id as number);
      // There's no Undo, so the owner deletes no more than they were told: a quote added meanwhile stops it.
      if (input.quotes !== undefined && input.quotes !== ids.length) throw new Error(`${kid.name} has ${ids.length === 1 ? `1 quote now, so delete ${kid.name} again to delete that quote too.` : `${ids.length} quotes now, so delete ${kid.name} again to delete those quotes too.`}`);
      for (const id of ids) {
        db.prepare("DELETE FROM widget_shown WHERE quote_id = ?").run(id);
        db.prepare("UPDATE widget_state SET current_quote_id = NULL, shown_at = NULL WHERE current_quote_id = ?").run(id);
      }
      db.prepare("DELETE FROM quotes WHERE kid_id = ?").run(kid.id);
      db.prepare("DELETE FROM kids WHERE id = ?").run(kid.id);
      return { deleted: true as const, id: kid.id, name: kid.name, quotes: ids.length };
    });
  },

  "sample_rows@1": (_input: {}, ctx: Ctx) => {
    // What remove_sample_data deletes, so the count the owner is asked about is the one that goes: not a sample kid
    // with a quote of the owner's (they stay).
    const n = (sql: string) => Number((ctx.db.prepare(`SELECT COUNT(*) AS n FROM ${sql}`).get() as { n: number }).n);
    return { rows: n("quotes WHERE sample = 1") + n("kids WHERE sample = 1 AND id NOT IN (SELECT kid_id FROM quotes WHERE sample = 0)") };
  },

  "remove_sample_data@1": (_input: {}, ctx: Ctx) => {
    const { db } = ctx;
    return db.transaction(() => {
      // The sample quotes go, and the widget forgets any of them it showed.
      const ids = db.prepare("SELECT id FROM quotes WHERE sample = 1").all().map((r: any) => r.id as number);
      for (const id of ids) {
        db.prepare("DELETE FROM widget_shown WHERE quote_id = ?").run(id);
        db.prepare("UPDATE widget_state SET current_quote_id = NULL, shown_at = NULL WHERE current_quote_id = ?").run(id);
      }
      db.prepare("DELETE FROM quotes WHERE sample = 1").run();
      // A sample kid goes too, unless the owner has added quotes of their own: then the kid is theirs and stays.
      db.prepare("UPDATE kids SET sample = 0 WHERE sample = 1 AND id IN (SELECT kid_id FROM quotes)").run();
      const kids = db.prepare("DELETE FROM kids WHERE sample = 1").run().changes;
      return { removed: ids.length + kids, quotes: ids.length, kids };
    });
  },

  "list_quotes@1": (input: { kid?: string | number; q?: string; year?: number; limit?: number; offset?: number }, ctx: Ctx) => {
    const { db } = ctx;
    const where: string[] = [];
    const params: unknown[] = [];
    if (input.kid !== undefined) {
      where.push("q.kid_id = ?");
      params.push(findKid(db, input.kid).id);
    }
    const search = input.q?.trim();
    if (search) {
      const like = `%${search.replace(/[\\%_]/g, (c) => "\\" + c)}%`;
      where.push("(q.text LIKE ? ESCAPE '\\' OR IFNULL(q.context, '') LIKE ? ESCAPE '\\')");
      params.push(like, like);
    }
    if (input.year !== undefined) {
      where.push("substr(q.said_on, 1, 4) = ?");
      params.push(String(input.year).padStart(4, "0"));
    }
    const clause = where.length ? ` WHERE ${where.join(" AND ")}` : "";
    const total = db.prepare(`SELECT COUNT(*) AS n FROM quotes q${clause}`).get(...params).n;
    const rows = db
      .prepare(`${QUOTE_SELECT}${clause} ORDER BY q.said_on DESC, q.id DESC LIMIT ? OFFSET ?`)
      .all(...params, input.limit ?? 50, input.offset ?? 0) as QuoteRow[];
    return { quotes: rows.map(toQuote), total };
  },

  "on_this_day@1": (input: { date?: string }, ctx: Ctx) => {
    const date = input.date ? checkDate(input.date, "date") : today(ctx.timeZone);
    const rows = ctx.db.prepare(`${QUOTE_SELECT} WHERE q.said_on < ? ORDER BY q.said_on DESC, q.id DESC`).all(date) as QuoteRow[];
    const quotes = rows
      .map((r) => ({ r, years_ago: yearsAgoOnThisDay(r.said_on, date) }))
      .filter((x) => x.years_ago !== null)
      .map((x) => ({ ...toQuote(x.r), years_ago: x.years_ago as number }));
    return { date, count: quotes.length, quotes };
  },

  "next_widget_quote@1": (input: { date?: string }, ctx: Ctx) => {
    const { db } = ctx;
    const date = input.date ? checkDate(input.date, "date") : today(ctx.timeZone);
    return db.transaction(() => {
      const current = currentQuoteId(db);
      const fitting = fittingQuotes(db);
      const shownToday = new Set(
        db.prepare("SELECT quote_id FROM widget_shown WHERE shown_on = ?").all(date).map((r: any) => r.quote_id),
      );
      const onThisDay = fitting.filter((r) => r.id !== current && !shownToday.has(r.id) && yearsAgoOnThisDay(r.said_on, date) !== null);
      const others = fitting.filter((r) => r.id !== current);
      let pick: QuoteRow | undefined;
      let pool: number;
      if (onThisDay.length) {
        pool = onThisDay.length;
        pick = pickRandom(onThisDay);
      } else if (others.length) {
        pool = others.length;
        pick = pickRandom(others);
      } else {
        // Nothing else to show: keep the current quote (if there is one).
        pool = 0;
        pick = fitting.find((r) => r.id === current);
      }
      if (!pick) {
        db.prepare("UPDATE widget_state SET current_quote_id = NULL, shown_at = NULL WHERE id = 1").run();
        return { quote: null, on_this_day: false, repeated: false, pool: 0 };
      }
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO widget_state (id, current_quote_id, shown_at) VALUES (1, ?, ?)
         ON CONFLICT(id) DO UPDATE SET current_quote_id = excluded.current_quote_id, shown_at = excluded.shown_at`,
      ).run(pick.id, now);
      db.prepare("INSERT OR IGNORE INTO widget_shown (quote_id, shown_on) VALUES (?, ?)").run(pick.id, date);
      return {
        quote: toQuote(pick),
        on_this_day: yearsAgoOnThisDay(pick.said_on, date) !== null,
        repeated: pick.id === current,
        pool,
      };
    });
  },

  // The widget Kid Quotes draws itself (ui/widgets/kid_quote.html): this returns what fills it, and its plain words.
  "widget_kid_quote@1": (input: { date?: string }, ctx: Ctx) => kidQuoteWidget(input, ctx, "en-US", false),

  // The same widget with the quote's date as a date (`said_on`, ABI 2.9): its layout's <time> writes the month out in
  // the language set under Dates. Its plain words are in the owner's (ctx.locale).
  "widget_kid_quote@2": (input: { date?: string }, ctx: Ctx) => kidQuoteWidget(input, ctx, ctx.locale, true),
};

/** The quote widget's data, its words in `locale`, and the quote's date as a date too, for a layout's <time>. */
function kidQuoteWidget(input: { date?: string }, ctx: Ctx, locale: string | undefined, withDate: boolean) {
  const { db } = ctx;
  const date = input.date && isDate(input.date) ? input.date : today(ctx.timeZone);
  const current = currentQuoteId(db);
  let row = current !== null ? getQuoteRow(db, current) : undefined;
  if (row && !fitsWidget(row)) row = undefined;
  if (!row) row = fittingQuotes(db)[0];
  if (!row) return { text: "Add the first quote", quote: null };
  const years = yearsAgoOnThisDay(row.said_on, date);
  const total = db.prepare("SELECT COUNT(*) AS n FROM quotes").get().n;
  const caption =
    years !== null
      ? `On this day, ${years} ${years === 1 ? "year" : "years"} ago`
      : `${total} ${total === 1 ? "quote" : "quotes"} saved`;
  // A kid's colour is its slot on the page: the same five, in the order the kids were added.
  const slot = (id: number) => (((id - 1) % 5) + 5) % 5;
  // Growing up, in their words: each kid's line runs from their birth (or first quote) to today, a dot per quote.
  const kids = db.prepare("SELECT id, name, birthdate FROM kids ORDER BY id").all() as KidRow[];
  const quotes = db.prepare("SELECT id, kid_id, said_on FROM quotes ORDER BY said_on").all() as { id: number; kid_id: number; said_on: string }[];
  const day = (s: string) => dayNumber(...parts(s));
  const lives = kids
    .map((k) => {
      const own = quotes.filter((q) => q.kid_id === k.id && q.said_on <= date);
      const from = k.birthdate ?? own[0]?.said_on;
      if (!from) return null;
      const span = Math.max(1, day(date) - day(from));
      return { slot: slot(k.id), name: k.name, dots: own.map((q) => ({ at: Math.round(Math.min(100, Math.max(0, ((day(q.said_on) - day(from)) / span) * 100)) * 10) / 10, cur: q.id === row.id })) };
    })
    .filter((l) => l !== null && l.dots.length)
    .slice(0, 4);
  return {
    text: widgetText(row, locale),
    quote: {
      text: row.text,
      kid: row.kid_name,
      // The first grapheme, so a name that starts with an emoji or an accent shows whole.
      initial: (new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(row.kid_name.trim())[Symbol.iterator]().next().value?.segment ?? "").toUpperCase(),
      age: formatAge(row.birthdate, row.said_on),
      when: monthYear(row.said_on, locale),
      ...(withDate ? { said_on: row.said_on } : {}),
      context: row.context,
      slot: slot(row.kid_id),
      size: row.text.length <= 48 ? "short" : row.text.length > 120 ? "long" : "",
    },
    caption,
    // Another quote only when there's another that fits the widget.
    more: fittingQuotes(db).length > 1,
    lives,
  };
}
