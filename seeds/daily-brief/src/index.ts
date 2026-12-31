// SPDX-License-Identifier: Apache-2.0
// Daily Brief: one short message a day to the owner's own Telegram chat, with lines from the Official Tools.
// Each tool it reads is optional (ABI 2.9) and answers one small contract, brief_lines@1: no input, a few
// short lines back, each with an id the owner can turn off. A tool that isn't there, isn't allowed yet or
// fails is left out with no error (the brief can't tell which, by design). Sending goes through the
// Telegram connection's send_message, which takes no destination: it reaches only the owner's chat. It goes as
// Telegram's HTML: each tool's name in bold above its lines, and every line's words escaped.
import type { DatabaseSync } from "node:sqlite";

type Ctx = {
  db: DatabaseSync;
  call: (capability: string, operation: string, input: unknown) => Promise<unknown>;
  caller?: { kind: string; id: string };
  /** The owner's time zone and language (ABI 2.9): the brief's day and times are written in them. */
  timeZone?: string;
  locale?: string;
  /** True on a sample replay's calls (ABI 2.9): the briefs they record are marked, for Remove sample data. */
  sample?: boolean;
};
type Line = { tool: string; tool_name: string; id: string; label: string; text: string; on: boolean };
type SentRow = { id: number; at: string; text: string; lines: number; by: string; to_name: string | null; error: string | null; sample?: number };

/** The tools whose lines go in the brief, in this order. Each answers brief_lines@1. */
const TOOLS = [
  { id: "habits", name: "Habits" },
  { id: "issue-tracker", name: "Issue Tracker" },
  { id: "todoist-today", name: "Todoist Today" },
  { id: "garmin-trend", name: "Garmin Trend" },
  { id: "notion-backlog", name: "Notion Backlog" },
];
/** At most this many lines from one tool, and this long each: a brief is short. */
const MAX_LINES = 5;
const MAX_TEXT = 300;
const MAX_MESSAGE = 4096;
const LINE_ID = /^[a-z][a-z0-9_]{0,39}$/;

/** The day (YYYY-MM-DD) an instant falls on in `timeZone` (the owner's; without one, the runtime's). */
const dayIn = (d: Date, timeZone?: string) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
/** One line of at most `max` characters, cut between characters, never inside one (an emoji is two UTF-16 units). */
const oneLine = (s: unknown, max: number) => [...String(s ?? "").replace(/\s+/g, " ").trim()].slice(0, max).join("");

/** A row of the message: as Telegram shows it, and as Telegram's HTML (parse_mode HTML) that it's sent as. */
type Row = { text: string; html: string };
/** Words in Telegram's HTML: & < > always, and " so they can go in an href too. */
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const plain = (text: string): Row => ({ text, html: esc(text) });
const quiet = (text: string): Row => ({ text, html: `<i>${esc(text)}</i>` });
const more = (n: number) => quiet(`… and ${n} more`);
const shownLength = (rows: Row[]) => rows.reduce((n, r) => n + r.text.length, 0) + rows.length - 1;
/**
 * A web address without what ends the sentence around it: a full stop, a comma, an ellipsis and the like, or a ")"
 * it didn't open (a Wikipedia address keeps the one of its own "Foo_(bar)").
 */
function trimmed(url: string): string {
  const count = (c: string) => url.split(c).length - 1;
  for (;;) {
    const last = url.at(-1)!;
    if (/[.,;:!?\]'…）。]/.test(last) || (last === ")" && count(")") > count("("))) url = url.slice(0, -1);
    else return url;
  }
}

/**
 * A line's words, escaped, with each web address in it a link. brief_lines@1 gives words alone, so an address is a
 * link only when it's written in the line. A full stop or a bracket after it stays outside.
 */
function linked(text: string): string {
  let html = "";
  let at = 0;
  for (const m of text.matchAll(/https?:\/\/[^\s<>"\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]+/g)) {
    const url = trimmed(m[0]);
    if (!URL.canParse(url)) continue;
    html += `${esc(text.slice(at, m.index))}<a href="${esc(url)}">${esc(url)}</a>`;
    at = m.index + url.length;
  }
  return html + esc(text.slice(at));
}

/** One tool's lines, or none when it isn't there, isn't allowed yet, fails or answers something else. */
async function linesOf(ctx: Ctx, tool: { id: string; name: string }): Promise<{ id: string; label: string; text: string }[] | null> {
  let out: unknown;
  try {
    out = await ctx.call(tool.id, "brief_lines@1", {});
  } catch {
    return null; // Not there, or not allowed yet: the brief goes on without it.
  }
  const lines = (out as { lines?: unknown } | null)?.lines;
  if (!Array.isArray(lines)) return null;
  const seen = new Set<string>();
  const kept: { id: string; label: string; text: string }[] = [];
  for (const l of lines as { id?: unknown; label?: unknown; text?: unknown }[]) {
    const id = String(l?.id ?? "");
    const text = oneLine(l?.text, MAX_TEXT);
    if (!LINE_ID.test(id) || seen.has(id) || !text) continue;
    seen.add(id);
    kept.push({ id, label: oneLine(l?.label, 60) || id, text });
    if (kept.length === MAX_LINES) break;
  }
  return kept;
}

/** The first line of a brief: its day, in the owner's language and time zone. */
const heading = (d: Date, ctx: Ctx) => `Your brief for ${d.toLocaleDateString(ctx.locale, { weekday: "long", day: "numeric", month: "long", timeZone: ctx.timeZone })}.`;

/** The instant `hh:00` falls at on `day` (YYYY-MM-DD) in `timeZone`. */
function atLocal(day: string, hh: number, timeZone?: string): Date {
  const guess = Date.parse(`${day}T${String(hh).padStart(2, "0")}:00:00Z`);
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(new Date(guess));
  const part = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return new Date(guess - (Date.UTC(part("year"), part("month") - 1, part("day"), part("hour"), part("minute")) - guess));
}

/** The brief as it would go now: every line the tools give, on or off, and the message made of the ones on. */
async function build(ctx: Ctx) {
  const now = new Date();
  const off = new Set((ctx.db.prepare("SELECT tool, line FROM line_settings WHERE is_on = 0").all() as { tool: string; line: string }[]).map((r) => `${r.tool}/${r.line}`));
  const answers = await Promise.all(TOOLS.map((t) => linesOf(ctx, t)));
  const lines: Line[] = [];
  const tools = TOOLS.map((t, i) => {
    for (const l of answers[i] ?? []) lines.push({ tool: t.id, tool_name: t.name, ...l, on: !off.has(`${t.id}/${l.id}`) });
    return { id: t.id, name: t.name, answered: answers[i] !== null };
  });
  const on = lines.filter((l) => l.on);
  // Each row twice: as Telegram shows it (`text`, what's kept and counted) and as it's sent (`html`).
  const rows: Row[] = [plain(heading(now, ctx)), plain("")];
  // A Telegram message holds 4096 characters, counted as it shows them (tags don't count, an entity is one): whole
  // lines go in while they fit, each app's name above its own, and the rest are counted.
  let used = shownLength(rows);
  let tool = "";
  for (const [i, l] of on.entries()) {
    const add = [...(l.tool === tool ? [] : [...(tool ? [plain("")] : []), { text: l.tool_name, html: `<b>${esc(l.tool_name)}</b>` }]), { text: `• ${l.text}`, html: `• ${linked(l.text)}` }];
    const cost = add.reduce((n, r) => n + 1 + r.text.length, 0);
    const rest = on.length - i - 1;
    if (used + cost + (rest ? 1 + more(rest).text.length : 0) > MAX_MESSAGE) {
      rows.push(more(on.length - i));
      break;
    }
    rows.push(...add);
    used += cost;
    tool = l.tool;
  }
  if (!on.length) rows.push(quiet("Nothing from your apps today."));
  return { date: dayIn(now, ctx.timeZone), text: rows.map((r) => r.text).join("\n"), html: rows.map((r) => r.html).join("\n"), lines, tools, count: on.length };
}

/**
 * Why a brief wasn't sent, as the plain lines kept with it: each says what happened, in one sentence, and the page's
 * Go to Telegram connection is the way to act. Anything else is SENT_GENERIC.
 */
const WHY = {
  notReady: "The Telegram connection isn't set up yet.",
  refused: "Telegram refused the secret.",
  blocked: "The bot is blocked.",
  unpaired: "Your chat isn't paired yet.",
} as const;
const SENT_GENERIC = "Telegram didn't take the brief.";
const PLAIN = new Set<string>([...Object.values(WHY), SENT_GENERIC]);
/** The lines kept before 0.5.0, each with its step: read as the line that replaced it. */
const BEFORE: Record<string, string> = {
  "Set up Telegram in Connections.": WHY.notReady,
  "Telegram refused the secret, so replace it in Connections.": WHY.refused,
  "The bot is blocked, so open it in Telegram and press Start.": WHY.blocked,
  "Your chat isn't paired yet, so pair it in Connections.": WHY.unpaired,
};

/** The plain line for a send that failed. The Telegram connection's own words go to the log. */
export function whyNotSent(e: unknown): string {
  if ((e as { code?: unknown })?.code === "not_ready") return WHY.notReady;
  const m = oneLine(e instanceof Error ? e.message : e, 300);
  console.log(`The brief wasn't sent: ${m}`);
  // The connection's words: "No Telegram secret yet." (or "No bot token yet…" before 0.5.0), "Telegram refused the secret." (401), "Telegram won't deliver to your
  // chat." (403), "No chat is set yet…".
  if (/no (bot token|telegram secret)/i.test(m)) return WHY.notReady;
  if (/refused the (token|secret)/i.test(m)) return WHY.refused;
  if (/won.t deliver|blocked the bot/i.test(m)) return WHY.blocked;
  if (/no chat is set/i.test(m)) return WHY.unpaired;
  return SENT_GENERIC;
}
/** A kept reason as a plain line: one kept before these lines were (a connection's own words) reads as the generic one. */
const plainWhy = (stored: string | null) => (stored === null ? null : PLAIN.has(stored) ? stored : (BEFORE[stored] ?? SENT_GENERIC));
/** A kept reason joined to "… wasn't sent", so the two read as one sentence: " because the bot is blocked.". */
export const becauseOf = (why: string | null) => (why === null ? "" : ` because ${/^(The|Your) /.test(why) ? why[0]!.toLowerCase() + why.slice(1) : why}`);

/**
 * When a brief went, for the widget, in words with no clock time (#772), counted in the owner's zone (ctx.timeZone):
 * Today, Yesterday, a weekday within the week, else days ago. The words are part of the sentence, so they stay English.
 */
function dayWord(at: string, timeZone?: string): string {
  const d = new Date(at);
  const days = Math.round((Date.parse(`${dayIn(new Date(), timeZone)}T12:00:00Z`) - Date.parse(`${dayIn(d, timeZone)}T12:00:00Z`)) / 86_400_000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return new Intl.DateTimeFormat("en", { weekday: "long", timeZone }).format(d);
  return `${days} days ago`;
}

/** "today" and "yesterday" inside a sentence. */
const inText = (w: string) => (w === "Today" || w === "Yesterday" ? w.toLowerCase() : w);
/** "Today's brief wasn't sent.", "Monday's brief wasn't sent." or "A brief 9 days ago wasn't sent." */
const notSentLine = (w: string, why: string | null) => `${/ ago$/.test(w) ? `A brief ${w}` : `${w}'s brief`} wasn't sent${becauseOf(why) || "."}`;

const byWord = (kind: string | undefined) => (kind === "schedule" ? "schedule" : kind === "agent" ? "agent" : kind === "capability" ? "tool" : "you");
// `sample`: one the sample data recorded, never sent: the page and the widget show it as a sample, never as the last send.
const shape = (r: SentRow) => ({ id: r.id, at: r.at, text: r.text, lines: r.lines, by: r.by, to: r.to_name, error: plainWhy(r.error), because: becauseOf(plainWhy(r.error)), ...(r.sample ? { sample: true } : {}) });

function record(db: DatabaseSync, row: Omit<SentRow, "id"> & { message_id: number | null }) {
  db.prepare("INSERT INTO sent (at, text, lines, by, to_name, message_id, error) VALUES (?, ?, ?, ?, ?, ?, ?)").run(row.at, row.text, row.lines, row.by, row.to_name, row.message_id, row.error);
}

export const operations = {
  async "preview@1"(_input: Record<string, never>, ctx: Ctx) {
    const { date, text, html, lines, tools } = await build(ctx);
    return { date, text, html, lines, tools };
  },

  async "send_brief@1"(input: { silent?: boolean }, ctx: Ctx) {
    const brief = await build(ctx);
    const at = new Date().toISOString();
    const by = byWord(ctx.caller?.kind);
    let out: { message_id?: number; to?: string };
    try {
      out = (await ctx.call("telegram", "send_message@2", { text: brief.html, html: true, ...(input.silent ? { silent: true } : {}) })) as typeof out;
    } catch (e) {
      // Kept as one plain line, so the page and the widget can say why this morning's didn't come and what to do; then
      // the call fails, so a schedule's run does too.
      const why = whyNotSent(e);
      record(ctx.db, { at, text: brief.text, lines: brief.count, by, to_name: null, message_id: null, error: why });
      throw new Error(`The brief wasn't sent${becauseOf(why)}`);
    }
    const to = oneLine(out?.to, 200) || "your chat";
    record(ctx.db, { at, text: brief.text, lines: brief.count, by, to_name: to, message_id: Number.isInteger(out?.message_id) ? out.message_id! : null, error: null });
    return { sent: true, at, text: brief.text, lines: brief.count, to };
  },

  "set_line@1"(input: { tool: string; line: string; on: boolean }, { db }: Ctx) {
    if (!TOOLS.some((t) => t.id === input.tool)) throw new Error(`The brief has no lines from ${input.tool}.`);
    db.prepare("INSERT INTO line_settings (tool, line, is_on, changed_at) VALUES (?, ?, ?, ?) ON CONFLICT (tool, line) DO UPDATE SET is_on = excluded.is_on, changed_at = excluded.changed_at").run(input.tool, input.line, input.on ? 1 : 0, new Date().toISOString());
    return { tool: input.tool, line: input.line, on: input.on };
  },

  // Sample data only (ctx.sample): a brief as the morning schedule would have sent it `days_ago` days ago, kept as
  // sent and marked, so the page and the widget show one. Nothing goes to Telegram. Any other call is refused, so
  // what list_sent shows stays a true record of what went.
  "record_sample_brief@1"(input: { days_ago?: number; lines?: { tool: string; text: string }[] }, ctx: Ctx) {
    if (ctx.sample !== true) throw Object.assign(new Error("Only sample data can record a brief that was never sent."), { code: "invalid_request" });
    const today = dayIn(new Date(), ctx.timeZone);
    const day = new Date(Date.parse(`${today}T12:00:00Z`) - (input.days_ago ?? 1) * 86_400_000).toISOString().slice(0, 10);
    const at = atLocal(day, 7, ctx.timeZone);
    const lines = (input.lines ?? []).map((l) => ({ tool: TOOLS.find((t) => t.id === l.tool), text: oneLine(l.text, MAX_TEXT) })).filter((l) => l.tool && l.text);
    const rows = [heading(at, ctx), ""];
    let tool = "";
    for (const l of lines) {
      if (l.tool!.id !== tool) rows.push(...(tool ? [""] : []), l.tool!.name);
      rows.push(`• ${l.text}`);
      tool = l.tool!.id;
    }
    if (!lines.length) rows.push("Nothing from your apps today.");
    const text = rows.join("\n");
    ctx.db
      .prepare("INSERT INTO sent (at, text, lines, by, to_name, message_id, error, sample) VALUES (?, ?, ?, 'schedule', 'your chat', NULL, NULL, 1)")
      .run(at.toISOString(), text, lines.length);
    return { at: at.toISOString(), text, lines: lines.length };
  },

  "sample_rows@1"(_input: Record<string, never>, { db }: Ctx) {
    return { rows: (db.prepare("SELECT COUNT(*) AS n FROM sent WHERE sample = 1").get() as { n: number }).n };
  },

  "remove_sample_data@1"(_input: Record<string, never>, { db }: Ctx) {
    return { removed: Number(db.prepare("DELETE FROM sent WHERE sample = 1").run().changes) };
  },

  "list_sent@1"(input: { limit?: number }, { db }: Ctx) {
    const rows = db.prepare("SELECT id, at, text, lines, by, to_name, error, sample FROM sent ORDER BY id DESC LIMIT ?").all(input.limit ?? 30) as SentRow[];
    return { sent: rows.map(shape) };
  },

  // The widget Daily Brief draws itself (ui/widgets/brief.html): the last brief, from what it stored.
  "widget_brief@1"(_input: Record<string, never>, { db, timeZone }: Ctx) {
    const last = db.prepare("SELECT id, at, text, lines, by, to_name, error, sample FROM sent ORDER BY id DESC LIMIT 1").get() as SentRow | undefined;
    const lastSent = db.prepare("SELECT id, at, text, lines, by, to_name, error, sample FROM sent WHERE error IS NULL ORDER BY id DESC LIMIT 1").get() as SentRow | undefined;
    if (!last) return { none: true, failed: false, ok: false, text: "No brief has been sent yet, so send one from Daily Brief or schedule Send brief in Info › Schedules." };
    const when = (at: string) => dayWord(at, timeZone);
    // The brief's own lines: the bullets, without the heading.
    const bullets = (lastSent?.text ?? "").split("\n").filter((l) => l.startsWith("• ")).map((l) => ({ t: l.slice(2) }));
    const failed = last.error !== null;
    const why = plainWhy(last.error) ?? "";
    const shown = lastSent
      ? { when: when(lastSent.at), to: lastSent.sample ? "Sample brief" : (lastSent.to_name ?? ""), sample: !!lastSent.sample, empty: bullets.length === 0, s: bullets.slice(0, 1), m: bullets.slice(0, 3), l: bullets.slice(0, 6), more: bullets.length > 3 ? `+${bullets.length - 3} more` : "", lMore: bullets.length > 6 ? `+${bullets.length - 6} more` : "" }
      : null;
    const text = [
      failed ? `The last brief (${inText(when(last.at))}) wasn't sent${becauseOf(why)}` : "",
      lastSent && lastSent.sample ? `Sample brief for ${inText(when(lastSent.at))}, never sent: ${bullets.map((b) => b.t).join(" ")}` : "",
      lastSent && !lastSent.sample ? `Brief sent ${inText(when(lastSent.at))}${lastSent.to_name ? ` to ${lastSent.to_name}` : ""}: ${bullets.length ? bullets.map((b) => b.t).join(" ") : "nothing from your apps."}` : "",
    ]
      .filter(Boolean)
      .join(" ")
      .slice(0, 2000);
    return { none: false, failed, ok: !failed, why, failedWhen: failed ? when(last.at) : "", notSent: failed ? notSentLine(when(last.at), why) : "", sent: shown, text };
  },
};
