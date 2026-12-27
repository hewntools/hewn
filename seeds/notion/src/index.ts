// SPDX-License-Identifier: Apache-2.0
// A connection to Notion: it reads databases and their items (each done or not, by the rule mark_done sets it by),
// ticks an item off and adds an item.
// It changes no other property on an item, and never deletes or archives: no request here sets
// `archived` or `in_trash`, and the only PATCH is mark_done's, with the one property it sets.

type Ctx = { secrets: Record<string, string | undefined> };

const API = "https://api.notion.com/v1";
const VERSION = "2022-06-28";
const NEW_KEY = "Make an internal connection at notion.so/profile/integrations and paste its token under Connections, or paste a personal access token from Notion's settings.";
const SHARE =
  "To share a database with an internal connection token, open the database in Notion, then ••• › Connections, and add the connection. A personal access token needs no sharing.";

/** What went wrong with a request, with what to do about it. */
class NotionError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** A request to Notion's API with the key; the JSON answer when it's 2xx, else a NotionError that says what to do. */
async function request<T>(ctx: Ctx, method: "GET" | "POST" | "PATCH", path: string, what: string, body?: unknown): Promise<T> {
  const token = ctx.secrets.NOTION_TOKEN;
  if (!token) throw new NotionError(0, `No Notion secret yet. ${NEW_KEY}`);
  const r = await fetch(`${API}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, "notion-version": VERSION, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (r.ok) return (await r.json()) as T;
  const said = await r.text().catch(() => "");
  const message = (() => {
    try {
      return String((JSON.parse(said) as { message?: unknown }).message ?? "");
    } catch {
      return said.slice(0, 200);
    }
  })();
  // Hewn's own refusal (a host not approved, the network off) isn't Notion's answer.
  if (r.status === 403 && said.startsWith("egress denied")) throw new NotionError(403, `The request wasn't sent: ${said.slice("egress denied: ".length)}.`);
  if (r.status === 401) throw new NotionError(401, `Notion refused the secret. It's wrong, revoked or has run out (a personal access token lasts at most a year). ${NEW_KEY}`);
  if (r.status === 429) {
    const after = Number(r.headers.get("retry-after"));
    throw new NotionError(429, `Notion asks to slow down${Number.isFinite(after) && after > 0 ? `: try again in ${after} seconds` : ""}.`);
  }
  if (r.status === 404) throw new NotionError(404, `${what} isn't there, or isn't shared with the secret. ${SHARE}`);
  throw new NotionError(r.status, `Notion answered ${r.status} for ${what}${message ? `: ${message}` : ""}.`);
}

type RichText = { plain_text?: string }[];
type Option = { id: string; name: string };
type Schema = Record<string, { id: string; name: string; type: string; select?: { options: Option[] }; multi_select?: { options: Option[] }; status?: { options: Option[]; groups: { name: string; option_ids: string[] }[] } }>;
type Database = { id: string; title: RichText; url: string; properties: Schema };
type Value = { id?: string; type: string; [k: string]: unknown };
type Page = { id: string; url: string; created_time: string; last_edited_time: string; parent: { type: string; database_id?: string }; properties: Record<string, Value> };
type List<T> = { results: T[]; next_cursor: string | null; has_more: boolean };

const plain = (t: unknown) => (Array.isArray(t) ? (t as RichText).map((x) => x.plain_text ?? "").join("") : "");

/** A property's value as plain JSON: what a tool or an agent can read without Notion's shapes. */
function value(v: Value): unknown {
  const x = v[v.type] as any;
  switch (v.type) {
    case "title":
    case "rich_text":
      return plain(x);
    case "number":
    case "checkbox":
    case "url":
    case "email":
    case "phone_number":
    case "created_time":
    case "last_edited_time":
      return x ?? null;
    case "select":
    case "status":
      return x?.name ?? null;
    case "multi_select":
      return (x ?? []).map((o: Option) => o.name);
    case "date":
      return x?.start ?? null;
    case "people":
      return (x ?? []).map((p: { name?: string; id: string }) => p.name ?? p.id);
    case "created_by":
    case "last_edited_by":
      return x?.name ?? x?.id ?? null;
    case "relation":
      return (x ?? []).map((r: { id: string }) => r.id);
    case "files":
      return (x ?? []).map((f: { name: string }) => f.name);
    case "unique_id":
      return x ? `${x.prefix ? `${x.prefix}-` : ""}${x.number}` : null;
    case "formula":
    case "rollup":
      if (!x || x.type === "array") return null;
      return x.type === "date" ? (x.date?.start ?? null) : (x[x.type] ?? null);
    default:
      return null;
  }
}

function item(p: Page) {
  // Keyed by the owner's property names, so no prototype: a property called __proto__ is kept as one.
  const properties: Record<string, unknown> = Object.create(null);
  let title = "";
  for (const [name, v] of Object.entries(p.properties)) {
    if (v.type === "title") title = plain(v.title);
    properties[name] = value(v);
    if (v.type === "date" && (v.date as { end?: string } | null)?.end && !Object.hasOwn(p.properties, `${name} end`)) properties[`${name} end`] = (v.date as { end: string }).end;
  }
  return { id: p.id, title, url: p.url, properties, created_time: p.created_time, last_edited_time: p.last_edited_time };
}

const database = (d: Database) => ({
  id: d.id,
  title: plain(d.title),
  url: d.url,
  properties: Object.values(d.properties).map((s) => {
    const options = (s.select ?? s.multi_select ?? s.status)?.options;
    if (!options) return { name: s.name, type: s.type };
    const named = { name: s.name, type: s.type, options: options.map((o) => o.name) };
    // A status's groups (To-do, In progress, Complete), each with its options' names: Complete is what counts as done.
    if (!s.status) return named;
    const nameOf = new Map(options.map((o) => [o.id, o.name]));
    return { ...named, groups: s.status.groups.map((g) => ({ name: g.name, options: g.option_ids.flatMap((id) => nameOf.get(id) ?? []) })) };
  }),
});

/** The property that says whether an item is done, as mark_done sets it: the one named, else the database's one
 * status, else (with no status) its one checkbox. A name that isn't a status or checkbox throws; with none named and
 * no single one, `undefined`, and `doneable` lists the ones it could be. */
function doneProperty(schema: Schema, named: string | undefined): { chosen?: Schema[string]; doneable: string[] } {
  const of = (type: string) => Object.values(schema).filter((s) => s.type === type);
  const doneable = [...of("status"), ...of("checkbox")].map((s) => s.name);
  if (named !== undefined) {
    const chosen = Object.hasOwn(schema, named) ? schema[named] : undefined;
    if (!chosen || (chosen.type !== "status" && chosen.type !== "checkbox")) throw new Error(`${named} isn't a status or checkbox property of its database${doneable.length ? `: it has ${doneable.join(", ")}` : ""}.`);
    return { chosen, doneable };
  }
  return { chosen: of("status").length === 1 ? of("status")[0] : of("status").length === 0 && of("checkbox").length === 1 ? of("checkbox")[0] : undefined, doneable };
}

/** Why no property says whether an item is done, with what to do. */
const noDoneProperty = (doneable: string[]) =>
  doneable.length ? `Its database has more than one way to mark done (${doneable.join(", ")}): name one as property.` : "Its database has no status or checkbox property to mark done.";

/** A status's options in its Complete group: any of them is done. */
const completeIds = (s: Schema[string]) => s.status?.groups.find((g) => g.name === "Complete")?.option_ids ?? [];

/** Whether an item is done by this property: its checkbox ticked, or its status any option in the Complete group. */
function isDone(p: Page, s: Schema[string]): boolean {
  const now = Object.values(p.properties).find((v) => v.id === s.id);
  if (s.type === "checkbox") return now?.checkbox === true;
  const current = now?.status as Option | null | undefined;
  return !!current && completeIds(s).includes(current.id);
}

/** Notion's filter for the items done (or not done) by this property. */
function doneFilter(s: Schema[string], done: boolean): unknown {
  if (s.type === "checkbox") return { property: s.id, checkbox: { equals: done } };
  const complete = s.status?.options.filter((o) => completeIds(s).includes(o.id)).map((o) => o.name) ?? [];
  if (done) return complete.length ? { or: complete.map((name) => ({ property: s.id, status: { equals: name } })) } : null;
  return complete.length ? { and: complete.map((name) => ({ property: s.id, status: { does_not_equal: name } })) } : undefined;
}

const searchDatabases = (ctx: Ctx, page_size: number, cursor?: string) =>
  request<List<Database>>(ctx, "POST", "/search", "Notion's search", { filter: { property: "object", value: "database" }, page_size, ...(cursor ? { start_cursor: cursor } : {}) });

/** A plain value as Notion's property value for this property; throws for a type it doesn't set, and for a select
 * or multi-select name that isn't one of its options (Notion would add it to the database). */
function toNotion(name: string, s: Pick<Schema[string], "type" | "select" | "multi_select">, v: unknown): unknown {
  const type = s.type;
  const want = (ok: boolean, what: string) => {
    if (!ok) throw new Error(`${name} is a ${type} property: give it ${what}.`);
  };
  const options = (s.select ?? s.multi_select)?.options.map((o) => o.name) ?? [];
  const known = (n: string) => {
    if (!options.includes(n)) throw new Error(`${name} has no option ${n}${options.length ? `: it has ${options.join(", ")}` : ""}. add_item doesn't add options.`);
  };
  switch (type) {
    case "title":
    case "rich_text":
      want(typeof v === "string", "text");
      return { [type]: [{ type: "text", text: { content: v } }] };
    case "number":
      want(typeof v === "number", "a number");
      return { number: v };
    case "checkbox":
      want(typeof v === "boolean", "true or false");
      return { checkbox: v };
    case "select":
    case "status":
      want(typeof v === "string", "an option's name");
      if (type === "select") known(v as string);
      return { [type]: { name: v } };
    case "multi_select":
      want(Array.isArray(v), "a list of names");
      (v as string[]).forEach(known);
      return { multi_select: (v as string[]).map((n) => ({ name: n })) };
    case "date":
      want(typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) && !Number.isNaN(Date.parse(v)), "an ISO date, such as 2026-12-24");
      return { date: { start: v } };
    case "url":
    case "email":
    case "phone_number":
      want(typeof v === "string", "text");
      return { [type]: v };
    default:
      throw new Error(`${name} is a ${type} property, which add_item can't set.`);
  }
}

export const operations = {
  async "health@1"(_input: unknown, ctx: Ctx) {
    if (!ctx.secrets.NOTION_TOKEN) return { status: "broken", detail: `No secret yet. ${NEW_KEY}` };
    try {
      const seen = await searchDatabases(ctx, 1);
      // A status line only when it needs you: a token that sees no database yet.
      if (!seen.results.length) return { status: "connected", detail: `No database is shared with the secret yet. ${SHARE}` };
      return { status: "connected" };
    } catch (e) {
      if (e instanceof NotionError && e.status === 401) return { status: "expired", detail: e.message };
      return { status: "broken", detail: (e as Error).message };
    }
  },

  async "list_databases@1"(input: { cursor?: string; page_size?: number }, ctx: Ctx) {
    const r = await searchDatabases(ctx, input.page_size ?? 30, input.cursor);
    const databases = r.results.map(database);
    return { databases, next_cursor: r.has_more ? r.next_cursor : null, hint: databases.length || input.cursor ? null : `The secret sees no database yet. ${SHARE}` };
  },

  async "list_items@1"(input: { database_id: string; cursor?: string; page_size?: number; property?: string; done?: boolean }, ctx: Ctx) {
    const what = `The database ${input.database_id}`;
    const schema = (await request<Database>(ctx, "GET", `/databases/${encodeURIComponent(input.database_id)}`, what)).properties;
    const { chosen, doneable } = doneProperty(schema, input.property);
    if (!chosen && input.done !== undefined) throw new Error(noDoneProperty(doneable));
    const filter = chosen && input.done !== undefined ? doneFilter(chosen, input.done) : undefined;
    // Done asked for, and its status has no Complete option: no item can be done.
    if (filter === null) return { database_id: input.database_id, done_property: chosen!.name, items: [], next_cursor: null };
    const r = await request<List<Page>>(ctx, "POST", `/databases/${encodeURIComponent(input.database_id)}/query`, what, {
      page_size: input.page_size ?? 30,
      ...(input.cursor ? { start_cursor: input.cursor } : {}),
      ...(filter ? { filter } : {}),
    });
    return {
      database_id: input.database_id,
      done_property: chosen?.name ?? null,
      items: r.results.map((p) => ({ ...item(p), done: chosen ? isDone(p, chosen) : null })),
      next_cursor: r.has_more ? r.next_cursor : null,
    };
  },

  async "mark_done@1"(input: { item_id: string; property?: string }, ctx: Ctx) {
    const what = `The item ${input.item_id}`;
    const page = await request<Page>(ctx, "GET", `/pages/${encodeURIComponent(input.item_id)}`, what);
    if (page.parent.type !== "database_id" || !page.parent.database_id) throw new Error(`${what} isn't in a database: there's nothing to mark done.`);
    const schema = (await request<Database>(ctx, "GET", `/databases/${encodeURIComponent(page.parent.database_id)}`, "Its database")).properties;
    const { chosen, doneable } = doneProperty(schema, input.property);
    if (!chosen) throw new Error(noDoneProperty(doneable));
    let set: unknown = true;
    const now = Object.values(page.properties).find((v) => v.id === chosen.id);
    // Done already (its checkbox ticked, or its status any option in the Complete group): left as the owner set it.
    if (isDone(page, chosen)) return { id: page.id, property: chosen.name, value: chosen.type === "status" ? (now?.status as Option).name : true };
    if (chosen.type === "status") {
      const option = chosen.status?.options.find((o) => o.id === completeIds(chosen)[0]);
      if (!option) throw new Error(`${chosen.name} has no option in its Complete group.`);
      set = option.name;
    }
    // Only this one property is sent: Notion leaves every other one as it is.
    await request<Page>(ctx, "PATCH", `/pages/${encodeURIComponent(page.id)}`, what, { properties: { [chosen.id]: chosen.type === "status" ? { status: { name: set } } : { checkbox: true } } });
    // A status's option before, so mark_undone can set it back (#722).
    if (chosen.type === "status") return { id: page.id, property: chosen.name, value: set as string, was: (now?.status as Option | null)?.name ?? null };
    return { id: page.id, property: chosen.name, value: set as boolean | string };
  },

  /**
   * The undo of mark_done (#682): the checkbox cleared, or the status set back to `to` (the option mark_done said it
   * had before, #722), else to the first option of its To-do group.
   */
  async "mark_undone@1"(input: { item_id: string; property?: string; to?: string }, ctx: Ctx) {
    const what = `The item ${input.item_id}`;
    const page = await request<Page>(ctx, "GET", `/pages/${encodeURIComponent(input.item_id)}`, what);
    if (page.parent.type !== "database_id" || !page.parent.database_id) throw new Error(`${what} isn't in a database: there's nothing to mark not done.`);
    const schema = (await request<Database>(ctx, "GET", `/databases/${encodeURIComponent(page.parent.database_id)}`, "Its database")).properties;
    const { chosen, doneable } = doneProperty(schema, input.property);
    if (!chosen) throw new Error(noDoneProperty(doneable));
    const now = Object.values(page.properties).find((v) => v.id === chosen.id);
    // Not done (its checkbox clear, or its status outside the Complete group): left as the owner set it.
    if (!isDone(page, chosen)) return { id: page.id, property: chosen.name, value: chosen.type === "status" ? ((now?.status as Option | null)?.name ?? null) : false };
    let set: string | false = false;
    if (chosen.type === "status") {
      // The option it had before, if the status still has it and it isn't one that means done.
      const back = input.to === undefined ? undefined : chosen.status?.options.find((o) => o.name === input.to && !completeIds(chosen).includes(o.id));
      const todo = chosen.status?.groups.find((g) => g.name === "To-do")?.option_ids[0];
      const option = back ?? chosen.status?.options.find((o) => o.id === todo);
      if (!option) throw new Error(`${chosen.name} has no option in its To-do group.`);
      set = option.name;
    }
    // Only this one property is sent: Notion leaves every other one as it is.
    await request<Page>(ctx, "PATCH", `/pages/${encodeURIComponent(page.id)}`, what, { properties: { [chosen.id]: chosen.type === "status" ? { status: { name: set } } : { checkbox: false } } });
    return { id: page.id, property: chosen.name, value: set };
  },

  async "add_item@1"(input: { database_id: string; title: string; properties?: Record<string, unknown> }, ctx: Ctx) {
    const db = await request<Database>(ctx, "GET", `/databases/${encodeURIComponent(input.database_id)}`, `The database ${input.database_id}`);
    const titled = Object.values(db.properties).find((s) => s.type === "title");
    if (!titled) throw new Error(`The database ${input.database_id} has no title property.`);
    const properties: Record<string, unknown> = { [titled.id]: toNotion(titled.name, { type: "title" }, input.title) };
    for (const [name, v] of Object.entries(input.properties ?? {})) {
      const s = Object.hasOwn(db.properties, name) ? db.properties[name] : undefined;
      if (!s) throw new Error(`The database has no property ${name}: it has ${Object.keys(db.properties).join(", ")}.`);
      if (s.type === "title") throw new Error(`${name} is the title: give it as title.`);
      properties[s.id] = toNotion(name, s, v);
    }
    const page = await request<Page>(ctx, "POST", "/pages", `The database ${input.database_id}`, { parent: { database_id: db.id }, properties });
    return { id: page.id, url: page.url };
  },
};
