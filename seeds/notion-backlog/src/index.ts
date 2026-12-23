// SPDX-License-Identifier: Apache-2.0
// Notion Backlog: one Notion database the owner picks, as a backlog, through the Notion connection. Notion keeps the
// items; this tool keeps which database, which property marks an item done, and the open items it was last given (the
// widget draws from them). It ticks an item off there and adds one there; nothing else on an item changes.
import type { DatabaseSync } from "node:sqlite";

type Ctx = { db: DatabaseSync; call: (capability: string, operation: string, input: unknown) => Promise<unknown> };

type Property = { name: string; type: string; options?: string[]; groups?: { name: string; options: string[] }[] };
type Database = { id: string; title: string; url: string; properties: Property[] };
type NotionItem = { id: string; title: string; url: string; properties: Record<string, unknown>; created_time: string; last_edited_time: string; done: boolean | null };
/** An open item as this tool keeps it: `tag` is the value of the property shown beside it, in words. */
type Item = { id: string; title: string; url: string | null; tag: string | null; created_time: string | null; last_edited_time: string | null };
type Done = { id: string; title: string; done_on: string; done_at: string };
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

const pad = (n: number) => String(n).padStart(2, "0");
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => iso(new Date());
const now = () => new Date().toISOString();
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const message = (e: unknown) => {
  if ((e as { code?: unknown })?.code === "not_ready") return "The Notion connection isn't set up yet: add your Notion token under Connections.";
  return String((e as { message?: unknown })?.message ?? e).slice(0, 500);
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

/** What the screen, the widget and an agent get: the database picked, its open items in Notion's order, today's done. */
function view(db: DatabaseSync) {
  const r = row(db);
  const date = today();
  const items = JSON.parse(r.items) as Item[];
  const done = (JSON.parse(r.done) as Done[]).filter((d) => d.done_on === date);
  return {
    database: r.database_id
      ? { id: r.database_id, title: r.database_title ?? "", url: r.database_url, title_property: r.title_property, done_property: r.done_property!, tag_property: r.tag_property, tag_type: r.tag_type }
      : null,
    refreshed_at: r.refreshed_at,
    error: r.error,
    count: items.length,
    items,
    done_today: done.map(({ id, title, done_at }) => ({ id, title, done_at })),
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

/** Read the open items again; Notion's order is kept. What's kept stays when Notion can't be read, with why. */
async function refresh(ctx: Ctx) {
  const r = row(ctx.db);
  if (!r.database_id) return;
  try {
    const items: Item[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < PAGES; page++) {
      const out = (await ctx.call(NOTION, "list_items@1", { database_id: r.database_id, property: r.done_property, done: false, page_size: 100, ...(cursor ? { cursor } : {}) })) as { items: NotionItem[]; next_cursor: string | null };
      for (const i of out.items) items.push({ id: i.id, title: i.title || "Untitled", url: i.url ?? null, tag: r.tag_property ? tagText(i.properties?.[r.tag_property]) : null, created_time: i.created_time ?? null, last_edited_time: i.last_edited_time ?? null });
      cursor = out.next_cursor;
      if (!cursor) break;
    }
    ctx.db.prepare("UPDATE backlog SET items = ?, refreshed_at = ?, error = NULL WHERE one = 1").run(JSON.stringify(items), now());
  } catch (e) {
    ctx.db.prepare("UPDATE backlog SET error = ? WHERE one = 1").run(message(e));
  }
}

function needsDatabase(db: DatabaseSync): Row & { database_id: string; done_property: string } {
  const r = row(db);
  if (!r.database_id || !r.done_property) throw new Error("No database is picked yet: pick one with choose.");
  return r as Row & { database_id: string; done_property: string };
}

export const operations = {
  "databases@1": async (_input: Record<string, never>, ctx: Ctx) => {
    const { databases, hint } = await listDatabases(ctx);
    return {
      hint,
      databases: databases.map((d) => ({
        id: d.id,
        title: d.title || "Untitled",
        url: d.url,
        title_property: d.properties.find((p) => p.type === "title")?.name ?? null,
        done_properties: d.properties.filter((p) => DONE_TYPES.includes(p.type)).map((p) => ({ name: p.name, type: p.type })),
        tag_properties: d.properties.filter((p) => TAG_TYPES.includes(p.type)).map((p) => ({ name: p.name, type: p.type })),
      })),
    };
  },

  "choose@1": async (input: { database_id: string; done_property: string; tag_property?: string | null }, ctx: Ctx) => {
    const { databases } = await listDatabases(ctx);
    const d = databases.find((x) => sameId(x.id, input.database_id));
    if (!d) throw new Error("That database isn't one the Notion connection can see. In Notion, share it with the connection (••• › Connections), then pick it again.");
    const done = d.properties.find((p) => p.name === input.done_property);
    if (!done || !DONE_TYPES.includes(done.type)) throw new Error(`"${input.done_property}" isn't a checkbox or a status in ${d.title || "that database"}: an item is marked done by one of those.`);
    const tag = input.tag_property ? d.properties.find((p) => p.name === input.tag_property) : undefined;
    if (input.tag_property && (!tag || !TAG_TYPES.includes(tag.type))) throw new Error(`"${input.tag_property}" can't be shown beside each item: pick a select, status, date, person, text or number property.`);
    ctx.db
      .prepare("UPDATE backlog SET database_id = ?, database_title = ?, database_url = ?, title_property = ?, done_property = ?, tag_property = ?, tag_type = ?, items = '[]', done = '[]', refreshed_at = NULL, error = NULL WHERE one = 1")
      .run(d.id, d.title || "Untitled", d.url, d.properties.find((p) => p.type === "title")?.name ?? null, done.name, tag?.name ?? null, tag?.type ?? null);
    await refresh(ctx);
    return view(ctx.db);
  },

  "refresh@1": async (_input: Record<string, never>, ctx: Ctx) => {
    needsDatabase(ctx.db);
    await refresh(ctx);
    return view(ctx.db);
  },

  "backlog@1": (_input: Record<string, never>, { db }: Ctx) => view(db),

  "tick@1": async (input: { id: string }, ctx: Ctx) => {
    const r = needsDatabase(ctx.db);
    await ctx.call(NOTION, "mark_done@1", { item_id: input.id, property: r.done_property });
    const items = JSON.parse(r.items) as Item[];
    const it = items.find((i) => sameId(i.id, input.id));
    const date = today();
    const done = [...(JSON.parse(r.done) as Done[]).filter((d) => d.done_on === date && !sameId(d.id, input.id)), { id: input.id, title: it?.title ?? "An item", done_on: date, done_at: now() }];
    ctx.db.prepare("UPDATE backlog SET items = ?, done = ? WHERE one = 1").run(JSON.stringify(items.filter((i) => !sameId(i.id, input.id))), JSON.stringify(done));
    return view(ctx.db);
  },

  "add@1": async (input: { title: string }, ctx: Ctx) => {
    const r = needsDatabase(ctx.db);
    const title = input.title.trim();
    if (!title) throw new Error("An item needs a title.");
    const added = (await ctx.call(NOTION, "add_item@1", { database_id: r.database_id, title })) as { id: string; url: string };
    await refresh(ctx);
    // Notion may take a moment to list a new item: it's kept at the end until it does.
    const v = view(ctx.db);
    if (!v.items.some((i) => sameId(i.id, added.id))) {
      const items = [...v.items, { id: added.id, title, url: added.url ?? null, tag: null, created_time: now(), last_edited_time: now() }];
      ctx.db.prepare("UPDATE backlog SET items = ? WHERE one = 1").run(JSON.stringify(items));
    }
    return { added: { id: added.id, title, url: added.url ?? null }, ...view(ctx.db) };
  },

  "save_backlog@1": (input: { database: { title: string; done_property: string; tag_property?: string; tag_type?: string; title_property?: string }; items: { title: string; tag?: string; days_ago?: number }[] }, { db }: Ctx) => {
    const t = Date.now();
    const items: Item[] = input.items.map((i, n) => {
      const at = new Date(t - (i.days_ago ?? 0) * 86_400_000).toISOString();
      return { id: `5a5a5a5a-aaaa-4aaa-8aaa-aaaaaaaa${String(n + 1).padStart(4, "0")}`, title: i.title, url: null, tag: i.tag ?? null, created_time: at, last_edited_time: at };
    });
    const d = input.database;
    db.prepare("UPDATE backlog SET database_id = ?, database_title = ?, database_url = NULL, title_property = ?, done_property = ?, tag_property = ?, tag_type = ?, items = ?, done = '[]', refreshed_at = ?, error = NULL WHERE one = 1").run(
      SAMPLE,
      d.title,
      d.title_property ?? "Name",
      d.done_property,
      d.tag_property ?? null,
      d.tag_property ? (d.tag_type ?? "select") : null,
      JSON.stringify(items),
      now(),
    );
    return view(db);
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
    const rows = v.items.map((i) => ({ id: i.id, title: i.title, tag: i.tag ?? "" }));
    return {
      unpicked,
      unread: !unpicked && v.refreshed_at === null,
      failed: !!v.error,
      name: v.database?.title ?? "Notion Backlog",
      count: v.count,
      word: v.count === 1 ? "open item" : "open items",
      none: !unpicked && v.refreshed_at !== null && v.count === 0,
      done: v.done_today.length,
      doneWord: v.done_today.length ? `${v.done_today.length} done today` : "",
      top: rows[0] ?? null,
      m: rows.slice(0, 3),
      l: rows.slice(0, 7),
      lMore: v.count > 7 ? `+${v.count - 7} more` : "",
      text: unpicked ? "Notion Backlog has no database picked yet." : v.count ? `${v.database!.title}: ${plural(v.count, "item")} open.` : `${v.database!.title}: nothing open.`,
    };
  },
};
