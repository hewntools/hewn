// SPDX-License-Identifier: Apache-2.0
// Notion Backlog: one Notion database the owner picks, as a backlog, through the Notion connection. Notion keeps the
// items; this tool keeps which database, which property marks an item done, and the open items it was last given (the
// widget draws from them). It ticks an item off there and adds one there; nothing else on an item changes.
import type { DatabaseSync } from "node:sqlite";

/**
 * What an operation gets: its database, calls to the connection, the owner's time zone and language, and `sample` on a
 * sample replay's calls, whose backlog is marked for Remove sample data (ABI 2.9).
 */
type Ctx = { db: DatabaseSync; sample?: boolean; call: (capability: string, operation: string, input: unknown) => Promise<unknown>; timeZone?: string; locale?: string };

type Property = { name: string; type: string; options?: string[]; groups?: { name: string; options: string[] }[] };
type Database = { id: string; title: string; url: string; properties: Property[] };
type NotionItem = { id: string; title: string; url: string; properties: Record<string, unknown>; created_time: string; last_edited_time: string; done: boolean | null };
/** An open item as this tool keeps it: `tag` is the value of the property shown beside it, in words. */
type Item = { id: string; title: string; url: string | null; tag: string | null; created_time: string | null; last_edited_time: string | null };
/**
 * An item ticked off here: done_at is when. `item` is the item as it was, and `place` where it was in the list (#682): today,
 * it keeps its card and place there, marked done. (A done_on kept by an earlier version is no longer read; a tick kept
 * before 0.5.0 has no item or place, and goes to the end.)
 */
/** An item ticked off today. `was`: the status it had before in Notion, set back by an untick (#722). */
type Done = { id: string; title: string; done_at: string; item?: Item; place?: number; was?: string };
type Row = {
  database_id: string | null;
  database_title: string | null;
  database_url: string | null;
  title_property: string | null;
  done_property: string | null;
  tag_property: string | null;
  tag_type: string | null;
  items: string;
  done: string;
  refreshed_at: string | null;
  error: string | null;
  zone: string | null;
  sample: number;
};

const NOTION = "notion";
/** The sample's database: none in Notion. */
const SAMPLE = "5a5a5a5a-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
/** Kinds of property that can mark an item done (what mark_done sets). */
const DONE_TYPES = ["checkbox", "status"];
/** Kinds of property that can show beside each item. */
const TAG_TYPES = ["select", "multi_select", "status", "date", "people", "rich_text", "number"];
/** At most this many pages of 100 open items are read: a backlog longer than that shows its first 500. */
const PAGES = 5;
/** At most this many pages of 100 databases are listed for the owner to pick from. */
const DB_PAGES = 3;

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
/** The day (YYYY-MM-DD) a moment falls on in a time zone; with none, in the runtime's, UTC on the host. */
function dayIn(zone: string | undefined, at: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(at);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "01";
  return `${part("year")}-${part("month")}-${part("day")}`;
}
/**
 * What of `done` was ticked off today, in the owner's time zone (`zoneOf`). Each tick's day comes from when it was
 * made, counted in the zone as it is now, so a tick made just after midnight by an agent counts as today's.
 */
function doneToday(db: DatabaseSync, done: Done[]): Done[] {
  const zone = zoneOf(db);
  const today = dayIn(zone, new Date());
  return done.filter((d) => {
    const at = new Date(d.done_at);
    return !Number.isNaN(at.getTime()) && dayIn(zone, at) === today;
  });
}
/** A page or database in Notion, made from its id: never a link the tool was given, which could be anything. */
const notionUrl = (id: string) => `https://www.notion.so/${encodeURIComponent(id.replace(/-/g, ""))}`;
const now = () => new Date().toISOString();
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/**
 * Why Notion couldn't be read, as the one plain line kept and shown on the page, maybe hours later. The connection's
 * own words go to the log.
 */
const message = (e: unknown) => {
  if ((e as { code?: unknown })?.code === "not_ready") return "The Notion connection isn't set up yet.";
  const m = String((e as { message?: unknown })?.message ?? e).slice(0, 300);
  console.log(`Notion couldn't be read: ${m}`);
  // The Notion connection's words for a secret it won't take (401): "Notion refused the secret…".
  if (/refused the secret/i.test(m)) return "Notion refused the secret.";
  // Its words for a database it can't see (404): most often one not shared with the connection, the first thing missed.
  if (/isn't shared/i.test(m)) return "The database isn't shared with the Notion connection, or is gone.";
  return "Notion couldn't be read.";
};
const sameId = (a: string, b: string) => a.replace(/-/g, "").toLowerCase() === b.replace(/-/g, "").toLowerCase();

function row(db: DatabaseSync): Row {
  return db.prepare("SELECT * FROM backlog WHERE one = 1").get() as Row;
}

/** A property's plain value (from list_items) in words, for beside an item. */
function tagText(v: unknown): string | null {
  if (v === null || v === undefined || v === "") return null;
  if (Array.isArray(v)) return v.length ? v.map(String).join(", ") : null;
  return String(v).slice(0, 120);
}

/**
 * The list as the screen shows it (#682): the open items in Notion's order, with each item ticked off today back in its
 * place, marked done. Put back in the order they had (by place), so each lands where it was.
 */
function inPlace(items: Item[], done: Done[]) {
  const list: (Item & { done: boolean })[] = items.map((i) => ({ ...i, done: false }));
  for (const d of [...done].sort((a, b) => (a.place ?? Infinity) - (b.place ?? Infinity))) {
    const item = d.item ?? { id: d.id, title: d.title, url: null, tag: null, created_time: null, last_edited_time: null };
    list.splice(Math.min(d.place ?? list.length, list.length), 0, { ...item, done: true });
  }
  return list;
}

/**
 * What the screen, the widget and an agent get: the database picked, its open items in Notion's order, today's done.
 * `saved`: a backlog saved here (save_backlog, the sample data), not read from Notion: refreshed_at stays null, so
 * nothing takes it for Notion's (the brief, the "read" line), its items have no page in Notion, and a tick stays here.
 */
function view(db: DatabaseSync) {
  const r = row(db);
  const saved = r.database_id === SAMPLE;
  const items = (JSON.parse(r.items) as Item[]).map((i) => ({ ...i, url: saved ? null : notionUrl(i.id) }));
  const done = doneToday(db, JSON.parse(r.done) as Done[]);
  return {
    database: r.database_id
      ? { id: r.database_id, title: r.database_title ?? "", url: saved ? null : notionUrl(r.database_id), title_property: r.title_property, done_property: r.done_property!, tag_property: r.tag_property, tag_type: r.tag_type }
      : null,
    saved,
    refreshed_at: r.refreshed_at,
    error: r.error,
    count: items.length,
    items,
    done_today: done.map(({ id, title, done_at }) => ({ id, title, done_at })),
    list: inPlace(items, done).map((i) => ({ ...i, url: saved ? null : notionUrl(i.id) })),
  };
}

async function listDatabases(ctx: Ctx) {
  const all: Database[] = [];
  let cursor: string | null = null;
  let hint: string | null = null;
  for (let page = 0; page < DB_PAGES; page++) {
    const r = (await ctx.call(NOTION, "list_databases@1", { page_size: 100, ...(cursor ? { cursor } : {}) })) as { databases: Database[]; next_cursor: string | null; hint: string | null };
    all.push(...r.databases);
    hint = r.hint;
    cursor = r.next_cursor;
    if (!cursor) break;
  }
  return { databases: all, hint };
}

/**
 * Read the open items again; Notion's order is kept. What's kept stays when Notion can't be read, with why. An item
 * ticked off today stays off (a read that reached Notion before the tick did doesn't bring it back), and a read of a
 * database that's no longer the picked one is dropped.
 */
async function refresh(ctx: Ctx): Promise<string | null> {
  const r = row(ctx.db);
  // None picked: nothing to read.
  if (!r.database_id) return null;
  // The sample's database is in no Notion: a read asks only whether the Notion connection can be read, so Refresh by
  // hand says when it isn't set up. What it says isn't kept: the hourly read would otherwise put it over the sample on
  // the page and the widget at every open, where the sample line already says Notion isn't read yet.
  if (r.database_id === SAMPLE) {
    ctx.db.prepare("UPDATE backlog SET error = NULL WHERE one = 1").run();
    return await ctx.call(NOTION, "list_databases@1", { page_size: 1 }).then(() => null, (e: unknown) => message(e));
  }
  try {
    const items: Item[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < PAGES; page++) {
      const out = (await ctx.call(NOTION, "list_items@1", { database_id: r.database_id, property: r.done_property, done: false, page_size: 100, ...(cursor ? { cursor } : {}) })) as { items: NotionItem[]; next_cursor: string | null };
      for (const i of out.items) items.push({ id: i.id, title: i.title || "Untitled", url: null, tag: r.tag_property ? tagText(i.properties?.[r.tag_property]) : null, created_time: i.created_time ?? null, last_edited_time: i.last_edited_time ?? null });
      cursor = out.next_cursor;
      if (!cursor) break;
    }
    // Read again: a tick, or another database picked, may have come in while Notion answered.
    const k = row(ctx.db);
    if (k.database_id !== r.database_id) return null;
    const off = doneToday(ctx.db, JSON.parse(k.done) as Done[]);
    const open = items.filter((i) => !off.some((d) => sameId(d.id, i.id)));
    ctx.db.prepare("UPDATE backlog SET items = ?, refreshed_at = ?, error = NULL WHERE one = 1").run(JSON.stringify(open), now());
  } catch (e) {
    if (row(ctx.db).database_id !== r.database_id) return null;
    ctx.db.prepare("UPDATE backlog SET error = ? WHERE one = 1").run(message(e));
  }
  return null;
}

/** The items of the sample backlog, open and ticked off: 0 when the backlog isn't the sample data's. */
const sampleItems = (r: Row) => (r.sample ? (JSON.parse(r.items) as Item[]).length + (JSON.parse(r.done) as Done[]).length : 0);

function needsDatabase(db: DatabaseSync): Row & { database_id: string; done_property: string } {
  const r = row(db);
  if (!r.database_id || !r.done_property) throw new Error("No database is picked yet: pick one with choose.");
  return r as Row & { database_id: string; done_property: string };
}

const ops = {
  "databases@1": async (_input: Record<string, never>, ctx: Ctx) => {
    const { databases, hint } = await listDatabases(ctx);
    return {
      hint,
      databases: databases.map((d) => ({
        id: d.id,
        title: d.title || "Untitled",
        url: notionUrl(d.id),
        title_property: d.properties.find((p) => p.type === "title")?.name ?? null,
        done_properties: d.properties.filter((p) => DONE_TYPES.includes(p.type)).map((p) => ({ name: p.name, type: p.type })),
        tag_properties: d.properties.filter((p) => TAG_TYPES.includes(p.type)).map((p) => ({ name: p.name, type: p.type })),
      })),
    };
  },

  "choose@1": async (input: { database_id: string; done_property: string; tag_property?: string | null }, ctx: Ctx) => {
    const { databases } = await listDatabases(ctx);
    const d = databases.find((x) => sameId(x.id, input.database_id));
    if (!d) throw new Error("That database can't be read.");
    const done = d.properties.find((p) => p.name === input.done_property);
    if (!done || !DONE_TYPES.includes(done.type)) throw new Error(`"${input.done_property}" isn't a checkbox or a status in ${d.title || "that database"}: an item is marked done by one of those.`);
    const tag = input.tag_property ? d.properties.find((p) => p.name === input.tag_property) : undefined;
    if (input.tag_property && (!tag || !TAG_TYPES.includes(tag.type))) throw new Error(`"${input.tag_property}" can't be shown beside each item: pick a select, status, date, person, text or number property.`);
    ctx.db
      // A database picked in Notion takes the place of the sample backlog, if there is one.
      .prepare("UPDATE backlog SET database_id = ?, database_title = ?, database_url = ?, title_property = ?, done_property = ?, tag_property = ?, tag_type = ?, items = '[]', done = '[]', refreshed_at = NULL, error = NULL, sample = 0 WHERE one = 1")
      .run(d.id, d.title || "Untitled", null, d.properties.find((p) => p.type === "title")?.name ?? null, done.name, tag?.name ?? null, tag?.type ?? null);
    await refresh(ctx);
    return view(ctx.db);
  },

  // `timezone`, which a page sent before 0.5.0, is taken and not used: the owner's comes with every call (ctx.timeZone).
  "refresh@1": async (_input: { timezone?: string }, ctx: Ctx) => {
    needsDatabase(ctx.db);
    const said = await refresh(ctx);
    const v = view(ctx.db);
    return said ? { ...v, error: said } : v;
  },

  "backlog@1": (_input: { timezone?: string }, { db }: Ctx) => {
    return view(db);
  },

  "tick@1": async (input: { id: string }, ctx: Ctx) => {
    let r = needsDatabase(ctx.db);
    // Only an item of the backlog is ticked off: one of its open items as last read from its database, read once more
    // if it isn't among them (added in Notion since). Any other page the connection sees is refused, untouched.
    const kept = (k: Row) => (JSON.parse(k.items) as Item[]).some((i) => sameId(i.id, input.id));
    const tickedToday = (k: Row) => doneToday(ctx.db, JSON.parse(k.done) as Done[]).some((d) => sameId(d.id, input.id));
    if (!kept(r)) {
      if (tickedToday(r)) return view(ctx.db);
      if (r.database_id !== SAMPLE) await refresh(ctx);
      r = needsDatabase(ctx.db);
      if (!kept(r)) {
        if (tickedToday(r)) return view(ctx.db);
        throw new Error(`That item is no longer open in ${r.database_title ? `“${r.database_title}”` : "the backlog"}.`);
      }
    }
    // An item of the sample's backlog isn't Notion's: ticked off here only.
    const marked = r.database_id !== SAMPLE ? ((await ctx.call(NOTION, "mark_done@1", { item_id: input.id, property: r.done_property })) as { was?: string | null }) : {};
    // Read again: another tick or a refresh may have kept a list while Notion answered.
    const k = row(ctx.db);
    if (k.database_id !== r.database_id) return view(ctx.db);
    const items = JSON.parse(k.items) as Item[];
    const it = items.find((i) => sameId(i.id, input.id)) ?? (JSON.parse(r.items) as Item[]).find((i) => sameId(i.id, input.id));
    const before = doneToday(ctx.db, JSON.parse(k.done) as Done[]).filter((d) => !sameId(d.id, input.id));
    // Its place: where it is in the list as shown now, today's done ones in theirs.
    const place = inPlace(items, before).findIndex((i) => sameId(i.id, input.id));
    const done = [...before, { id: input.id, title: it?.title ?? "An item", done_at: now(), ...(it ? { item: { ...it, url: null } } : {}), ...(place >= 0 ? { place } : {}), ...(typeof marked.was === "string" ? { was: marked.was } : {}) }];
    ctx.db.prepare("UPDATE backlog SET items = ?, done = ? WHERE one = 1").run(JSON.stringify(items.filter((i) => !sameId(i.id, input.id))), JSON.stringify(done));
    return view(ctx.db);
  },

  /** Put an item ticked off today back (#682): not done in Notion, and back among the open items in its place. */
  "untick@1": async (input: { id: string }, ctx: Ctx) => {
    const r = needsDatabase(ctx.db);
    const was = doneToday(ctx.db, JSON.parse(r.done) as Done[]).find((d) => sameId(d.id, input.id));
    if (!was) throw new Error("That item wasn't ticked off today.");
    // An item of the sample's backlog isn't Notion's: put back here only.
    if (r.database_id !== SAMPLE) await ctx.call(NOTION, "mark_undone@1", { item_id: input.id, property: r.done_property, ...(was.was ? { to: was.was } : {}) });
    // Read again: another tick or a refresh may have kept a list while Notion answered.
    const k = row(ctx.db);
    if (k.database_id !== r.database_id) return view(ctx.db);
    const items = (JSON.parse(k.items) as Item[]).filter((i) => !sameId(i.id, input.id));
    const back = was.item ? { ...was.item, url: k.database_id === SAMPLE ? null : notionUrl(was.item.id) } : null;
    // Its place among the open ones: as many open items before it as there were when it was ticked off.
    if (back) items.splice(Math.min(was.place ?? items.length, items.length), 0, back);
    const done = (JSON.parse(k.done) as Done[]).filter((d) => !sameId(d.id, input.id));
    ctx.db.prepare("UPDATE backlog SET items = ?, done = ? WHERE one = 1").run(JSON.stringify(items), JSON.stringify(done));
    return view(ctx.db);
  },

  "add@1": async (input: { title: string }, ctx: Ctx) => {
    const r = needsDatabase(ctx.db);
    const title = input.title.trim();
    if (!title) throw new Error("An item needs a title.");
    if (r.database_id === SAMPLE) throw new Error("These are sample items, so pick a Notion database to add items.");
    const added = (await ctx.call(NOTION, "add_item@1", { database_id: r.database_id, title })) as { id: string };
    await refresh(ctx);
    // Notion may take a moment to list a new item: it's kept at the end until it does.
    const v = view(ctx.db);
    if (!v.items.some((i) => sameId(i.id, added.id))) {
      const items = [...v.items, { id: added.id, title, url: null, tag: null, created_time: now(), last_edited_time: now() }];
      ctx.db.prepare("UPDATE backlog SET items = ? WHERE one = 1").run(JSON.stringify(items));
    }
    return { added: { id: added.id, title, url: notionUrl(added.id) }, ...view(ctx.db) };
  },

  "save_backlog@1": (input: { database: { title: string; done_property: string; tag_property?: string; tag_type?: string; title_property?: string }; items: { title: string; tag?: string; days_ago?: number }[] }, { db, sample }: Ctx) => {
    const t = Date.now();
    const items: Item[] = input.items.map((i, n) => {
      const at = new Date(t - (i.days_ago ?? 0) * 86_400_000).toISOString();
      return { id: `5a5a5a5a-aaaa-4aaa-8aaa-aaaaaaaa${String(n + 1).padStart(4, "0")}`, title: i.title, url: null, tag: i.tag ?? null, created_time: at, last_edited_time: at };
    });
    const d = input.database;
    db.prepare("UPDATE backlog SET database_id = ?, database_title = ?, database_url = NULL, title_property = ?, done_property = ?, tag_property = ?, tag_type = ?, items = ?, done = '[]', refreshed_at = NULL, error = NULL, sample = ? WHERE one = 1").run(
      SAMPLE,
      d.title,
      d.title_property ?? "Name",
      d.done_property,
      d.tag_property ?? null,
      d.tag_property ? (d.tag_type ?? "select") : null,
      JSON.stringify(items),
      sample ? 1 : 0,
    );
    return view(db);
  },

  // The sample backlog is one row, kept whole: its items, open and ticked off, are what Remove sample data counts.
  "sample_rows@1": (_input: Record<string, never>, { db }: Ctx) => {
    return { rows: sampleItems(row(db)) };
  },

  "remove_sample_data@1": (_input: Record<string, never>, { db }: Ctx) => {
    const removed = sampleItems(row(db));
    // Back to no database picked, as before the sample data: the page asks for one again.
    if (removed) db.prepare("UPDATE backlog SET database_id = NULL, database_title = NULL, database_url = NULL, title_property = NULL, done_property = NULL, tag_property = NULL, tag_type = NULL, items = '[]', done = '[]', refreshed_at = NULL, error = NULL, sample = 0 WHERE one = 1 AND sample = 1").run();
    return { removed };
  },

  "brief_lines@1": (_input: Record<string, never>, { db }: Ctx) => {
    const v = view(db);
    if (!v.database || v.refreshed_at === null) return { lines: [] };
    const top = v.items.slice(0, 3).map((i) => i.title.slice(0, 60));
    const text = v.count ? `${v.database.title} in Notion: ${plural(v.count, "item")} open. Next: ${top.join(", ")}${v.count > 3 ? ", …" : ""}.` : `${v.database.title} in Notion: nothing open.`;
    return { lines: [{ id: "backlog", label: "Backlog", text: text.slice(0, 300) }] };
  },

  "widget_backlog@1": (_input: Record<string, never>, { db }: Ctx) => {
    const v = view(db);
    const unpicked = v.database === null;
    const unread = !unpicked && v.refreshed_at === null && !v.saved;
    const rows = v.items.map((i) => ({ id: i.id, title: i.title, tag: i.tag ?? "" }));
    return {
      unpicked,
      unread,
      failed: !!v.error,
      name: v.database?.title ?? "Notion Backlog",
      count: v.count,
      word: v.count === 1 ? "open item" : "open items",
      none: !unpicked && !unread && v.count === 0,
      done: v.done_today.length,
      doneWord: v.done_today.length ? `${v.done_today.length} done today` : "",
      top: rows[0] ?? null,
      m: rows.slice(0, 3),
      l: rows.slice(0, 7),
      lMore: v.count > 7 ? `+${v.count - 7} more` : "",
      text: unpicked
        ? "No Notion database is picked yet."
        : `${v.database!.title}${v.saved ? ", saved here, not read from Notion" : ""}: ${v.count ? `${plural(v.count, "item")} open` : "nothing open"}.`,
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
