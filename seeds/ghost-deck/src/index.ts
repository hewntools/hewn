// SPDX-License-Identifier: Apache-2.0
// Ghost Deck: the drafts waiting on a Ghost site, how long since the last post went out, and what's scheduled next,
// read through the Ghost connection's list_posts. Ghost keeps the posts; this app keeps what it last read (the widget
// draws from it). Nothing is written to Ghost: a draft opens in the Ghost editor.
import type { DatabaseSync } from "node:sqlite";

/** What an operation gets: its database, calls to the connection, and the owner's time zone and language (ABI 2.9). */
type Ctx = { db: DatabaseSync; call: (capability: string, operation: string, input: unknown) => Promise<unknown>; timeZone?: string; locale?: string; sample?: boolean };

/** A post as the Ghost connection's list_posts gives it. */
type GhostPost = { id: string; title: string; status: string; url: string | null; edit_url: string; excerpt: string | null; tags: string[]; updated_at: string | null; published_at: string | null; words?: number | null };
type Listed = { posts: GhostPost[]; page: number; pages: number; total: number; admin_url?: string };
/** A post as this app keeps it. */
type Post = { id: string; title: string; url: string | null; edit_url: string | null; excerpt: string | null; tags: string[]; updated_at: string | null; published_at: string | null; words: number | null };
type Row = { drafts: string; drafts_total: number; scheduled: string; scheduled_total: number; last_post: string | null; refreshed_at: string | null; error: string | null; saved: number; sample: number; admin_url: string | null };

const GHOST = "ghost";
/** At most this many pages of 50 drafts are read: a site with more shows its 100 most recently changed. */
const DRAFT_PAGES = 2;
/** The scheduled posts kept: the soonest first. */
const SCHEDULED = 10;
const DAY = 86_400_000;

const now = () => new Date().toISOString();
/**
 * Why Ghost couldn't be read, as the one line kept and shown on the page, maybe hours later. The Ghost connection's own
 * reason, written for the owner ("Ghost asks to slow down for a minute."), is kept as its first sentence. Anything else
 * (a call that ran out of time) is "Ghost couldn't be read.", and goes to the log whole.
 */
const NOT_SET_UP = "The Ghost connection isn't set up yet.";
/** Sample posts over a read that found Ghost not set up: the page keeps the sample line and no notice, and so does the widget (DS › Refresh). */
const quietSample = (v: { sample: boolean; error: string | null }) => v.sample && (v.error === NOT_SET_UP || v.error === "Set up Ghost in Connections.");
function message(e: unknown): string {
  if ((e as { code?: unknown })?.code === "not_ready") return NOT_SET_UP;
  const m = String((e as { message?: unknown })?.message ?? e).slice(0, 300);
  console.log(`Ghost couldn't be read: ${m}`);
  return ownReason(m) ?? "Ghost couldn't be read.";
}
/** The connection's reason, its first sentence: one that starts "Ghost …", "No Ghost site …", "That isn't the Ghost
 * secret …" or "The request wasn't sent: …". */
function ownReason(m: string): string | null {
  // A call's error can come with what it went through in front ("ghost: …"): the reason starts at its own first word.
  const at = m.search(/(^|: )(Ghost |No Ghost site |That isn't the Ghost secret|The request wasn't sent)/);
  if (at < 0) return null;
  const from = m.slice(at).replace(/^: /, "");
  const first = from.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? from;
  // Plain words only: what follows a colon is Ghost's own message or an address ("Ghost couldn't take the request:
  // Internal error…"), which goes to the log, not the notice. A request Ghost couldn't take says nothing the owner can
  // act on: it is the fallback (DS › Refresh: refused, a limit, can't reach, else "couldn't be read").
  if (first.startsWith("The request wasn't sent")) return "The request to Ghost wasn't sent.";
  if (first.startsWith("Ghost couldn't take the request")) return null;
  const colon = first.indexOf(": ");
  const plain = colon < 0 ? first : `${first.slice(0, colon)}.`;
  return plain.length > 240 ? `${plain.slice(0, 239).trimEnd()}…` : plain;
}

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
/** The day (YYYY-MM-DD) a moment falls on in a time zone; with none, in the runtime's, UTC on the host. */
function dayIn(zone: string | undefined, at: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(at);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "01";
  return `${part("year")}-${part("month")}-${part("day")}`;
}
/** Whole days from one day (YYYY-MM-DD) to another. */
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);

function row(db: DatabaseSync): Row {
  return db.prepare("SELECT * FROM deck WHERE one = 1").get() as Row;
}
/** A link in Ghost the connection made, kept only when it's a web address (a saved list can carry anything). */
const web = (u: unknown) => (typeof u === "string" && /^https?:\/\//i.test(u) ? u : null);
const keepPost = (p: GhostPost): Post => ({
  id: p.id,
  title: p.title?.trim() || "Untitled",
  url: web(p.url),
  edit_url: web(p.edit_url),
  excerpt: p.excerpt?.trim() || null,
  tags: p.tags ?? [],
  updated_at: p.updated_at ?? null,
  published_at: p.published_at ?? null,
  words: Number.isInteger(p.words) && (p.words as number) >= 0 ? (p.words as number) : null,
});
const time = (s: string | null) => (s ? Date.parse(s) : NaN);

/**
 * What the page, the widget and an agent get. `saved`: posts saved here (save_posts, the listing's pictures), not read
 * from Ghost: refreshed_at stays null, and its drafts have no editor to open.
 */
function view(db: DatabaseSync, zone: string | undefined) {
  const r = row(db);
  const last = r.last_post ? (JSON.parse(r.last_post) as Post) : null;
  const today = dayIn(zone, new Date());
  const lastDay = last?.published_at && !Number.isNaN(time(last.published_at)) ? dayIn(zone, new Date(last.published_at)) : null;
  // A scheduled post whose time has passed went out: it isn't next any more, even before Ghost is read again.
  const kept = JSON.parse(r.scheduled) as Post[];
  const scheduled = kept.filter((p) => !(time(p.published_at) <= Date.now()));
  return {
    today,
    refreshed_at: r.refreshed_at,
    saved: !!r.saved,
    sample: !!r.sample,
    admin_url: web(r.admin_url),
    error: r.error,
    drafts: JSON.parse(r.drafts) as Post[],
    drafts_total: r.drafts_total,
    last_post: last,
    days_since_last_post: lastDay ? Math.max(0, daysBetween(lastDay, today)) : null,
    next_scheduled: scheduled[0] ?? null,
    scheduled,
    scheduled_total: Math.max(scheduled.length, r.scheduled_total - (kept.length - scheduled.length)),
  };
}

/**
 * Keep what was read (or saved), in place of what was kept. `sample`: saved by the sample data, which Remove sample
 * data takes away; anything read or saved after takes its place, and is the owner's.
 */
function keep(db: DatabaseSync, k: { drafts: Post[]; draftsTotal: number; scheduled: Post[]; scheduledTotal: number; last: Post | null; adminUrl?: string | null }, saved = false, sample = false) {
  const drafts = [...k.drafts].sort((a, b) => (time(b.updated_at) || 0) - (time(a.updated_at) || 0));
  const scheduled = [...k.scheduled].sort((a, b) => (time(a.published_at) || Infinity) - (time(b.published_at) || Infinity)).slice(0, SCHEDULED);
  db.prepare("UPDATE deck SET drafts = ?, drafts_total = ?, scheduled = ?, scheduled_total = ?, last_post = ?, refreshed_at = ?, error = NULL, saved = ?, sample = ?, admin_url = COALESCE(?, admin_url) WHERE one = 1").run(
    JSON.stringify(drafts),
    Math.max(k.draftsTotal, drafts.length),
    JSON.stringify(scheduled),
    Math.max(k.scheduledTotal, k.scheduled.length),
    k.last ? JSON.stringify(k.last) : null,
    saved ? null : now(),
    saved ? 1 : 0,
    sample ? 1 : 0,
    k.adminUrl ?? null,
  );
}

/**
 * Read Ghost again: the drafts (newest change first), the scheduled posts and the last published one. When Ghost
 * can't be read, what's kept stays, with why.
 */
async function refresh(ctx: Ctx) {
  try {
    // Each list keeps only posts of the status asked for, whatever else comes back.
    const list = async (input: { status: string; limit: number; page?: number; order?: "changed" | "published" }) => {
      const r = (await ctx.call(GHOST, "list_posts@1", input)) as Listed;
      const posts = (r.posts ?? []).filter((p) => p.status === input.status);
      // Others came back: Ghost's total counts them too, so the posts here are all there is.
      return { ...r, posts, total: posts.length < (r.posts ?? []).length ? posts.length : r.total };
    };
    const drafts: Post[] = [];
    let draftsTotal = 0;
    let adminUrl: string | null = null;
    for (let page = 1; page <= DRAFT_PAGES; page++) {
      const r = await list({ status: "draft", limit: 50, page });
      drafts.push(...r.posts.filter((p) => !drafts.some((d) => d.id === p.id)).map(keepPost));
      draftsTotal = r.total;
      adminUrl ??= web(r.admin_url);
      if (page >= r.pages) break;
    }
    const scheduled = await list({ status: "scheduled", limit: 50 });
    // The newest published first (#848): by the newest change, an older post edited since would hide the last one out.
    const published = await list({ status: "published", limit: 5, order: "published" });
    const last = published.posts.map(keepPost).sort((a, b) => (time(b.published_at) || 0) - (time(a.published_at) || 0))[0] ?? null;
    keep(ctx.db, { drafts, draftsTotal, scheduled: scheduled.posts.map(keepPost), scheduledTotal: scheduled.total, last, adminUrl });
  } catch (e) {
    ctx.db.prepare("UPDATE deck SET error = ? WHERE one = 1").run(message(e));
  }
}

/** The owner's time zone (ctx.timeZone, ABI 2.9), when this runtime knows it: "today" is counted in it. */
const zoneOf = (ctx: Ctx) => knownZone(ctx.timeZone);

type Saved = { id: string; title: string; status: "draft" | "scheduled" | "published"; excerpt?: string; tags?: string[]; days?: number; hours?: number; words?: number };
/** A saved post's time: `days` (and `hours`) from now, negative for the past. */
const at = (p: Saved) => new Date(Date.now() + ((p.days ?? 0) * 24 + (p.hours ?? 0)) * 3_600_000).toISOString();

/** "12 days" / "1 day". */
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** When a post goes out, in the owner's language and zone, for the widget's text (what an agent and a screen reader get). */
function when(iso: string, ctx: Ctx): string {
  try {
    return new Intl.DateTimeFormat(ctx.locale || "en-US", { timeZone: zoneOf(ctx), weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(new Date(iso));
  } catch {
    return iso;
  }
}
/**
 * A title cut to fit the medium widget's Next line beside its time, at a word where it can be, the "…" inside its
 * quotes ("A year of running…"). The layout's own ellipsis is only a fallback: it leaves a gap before the quote.
 */
function short(title: string, max = 26): string {
  if (title.length <= max) return title;
  const cut = title.slice(0, max - 1);
  const word = cut.lastIndexOf(" ");
  return `${(word > max / 2 ? cut.slice(0, word) : cut).replace(/[\s,.;:–—-]+$/, "")}…`;
}

/** How long ago a draft was changed, in words. */
function ago(iso: string | null, zone: string | undefined, today: string): string {
  if (!iso || Number.isNaN(time(iso))) return "";
  const days = daysBetween(dayIn(zone, new Date(iso)), today);
  return days <= 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`;
}

export const operations = {
  "refresh@1": async (_input: Record<string, never>, ctx: Ctx) => {
    // Posts saved here stay until Ghost is read: then Ghost's take their place.
    await refresh(ctx);
    return view(ctx.db, zoneOf(ctx));
  },
  "get_deck@1": async (_input: Record<string, never>, ctx: Ctx) => view(ctx.db, zoneOf(ctx)),
  "save_posts@1": async (input: { posts: Saved[] }, ctx: Ctx) => {
    const kept = (p: Saved): Post => ({ id: p.id, title: p.title.trim() || "Untitled", url: null, edit_url: null, excerpt: p.excerpt?.trim() || null, tags: p.tags ?? [], updated_at: p.status === "draft" ? at(p) : null, published_at: p.status === "draft" ? null : at(p), words: p.words ?? null });
    const drafts = input.posts.filter((p) => p.status === "draft").map(kept);
    const scheduled = input.posts.filter((p) => p.status === "scheduled").map(kept);
    const last = input.posts.filter((p) => p.status === "published").map(kept).sort((a, b) => time(b.published_at) - time(a.published_at))[0] ?? null;
    keep(ctx.db, { drafts, draftsTotal: drafts.length, scheduled, scheduledTotal: scheduled.length, last }, true, !!ctx.sample);
    return view(ctx.db, zoneOf(ctx));
  },
  // The sample data is one save_posts: its posts count as the rows, until Ghost is read or other posts are saved.
  "sample_rows@1": async (_input: Record<string, never>, { db }: Ctx) => {
    const r = row(db);
    if (!r.sample) return { rows: 0 };
    return { rows: (JSON.parse(r.drafts) as Post[]).length + (JSON.parse(r.scheduled) as Post[]).length + (r.last_post ? 1 : 0) };
  },
  "remove_sample_data@1": async (_input: Record<string, never>, { db }: Ctx) => {
    const r = row(db);
    if (!r.sample) return { removed: 0 };
    const removed = (JSON.parse(r.drafts) as Post[]).length + (JSON.parse(r.scheduled) as Post[]).length + (r.last_post ? 1 : 0);
    // Back to before anything was read: the page reads Ghost when it opens.
    db.prepare("UPDATE deck SET drafts = '[]', drafts_total = 0, scheduled = '[]', scheduled_total = 0, last_post = NULL, refreshed_at = NULL, error = NULL, saved = 0, sample = 0 WHERE one = 1").run();
    return { removed };
  },
  "widget_deck@1": async (_input: Record<string, never>, ctx: Ctx) => {
    const zone = zoneOf(ctx);
    const v = view(ctx.db, zone);
    const unread = v.refreshed_at === null && !v.saved;
    const d = v.days_since_last_post;
    const since = d === null ? (unread ? "" : "No post yet") : d === 0 ? "Last post today" : d === 1 ? "Last post yesterday" : `Last post ${d} days ago`;
    // The time it goes out is the widget's <time> (Hewn writes it in the language set under Dates), its words picked by how
    // far off the day is (counted in the owner's zone); `when` is for the text.
    const at = v.next_scheduled?.published_at;
    const next = (() => {
      if (!v.next_scheduled || !at || Number.isNaN(time(at))) return null;
      const days = daysBetween(v.today, dayIn(zone, new Date(at)));
      return { title: v.next_scheduled.title, short: short(v.next_scheduled.title), at: new Date(at).toISOString(), when: when(at, ctx), today: days === 0, tomorrow: days === 1, week: days > 1 && days < 7, later: days >= 7 };
    })();
    const top = v.drafts.slice(0, 3).map((d) => ({ title: d.title, ago: ago(d.updated_at, zone, v.today) }));
    return {
      unread,
      failed: !!v.error && !quietSample(v),
      drafts: v.drafts_total,
      shown: unread ? "–" : String(v.drafts_total),
      word: v.drafts_total === 1 ? "draft waiting" : "drafts waiting",
      since,
      next,
      top,
      text: unread ? "Ghost not read yet" : `${plural(v.drafts_total, "draft")} waiting. ${since}.${next ? ` Next: “${next.title}” on ${next.when}.` : ""}`,
    };
  },
};
