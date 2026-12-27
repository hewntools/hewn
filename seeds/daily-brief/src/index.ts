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
};
type Line = { tool: string; tool_name: string; id: string; label: string; text: string; on: boolean };
type SentRow = { id: number; at: string; text: string; lines: number; by: string; to_name: string | null; error: string | null };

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
/** Whether `locale` writes the hour on a 24-hour clock: then it's 2-digit ("07:05"), as a clock reads. */
const h24 = (locale?: string) => /^h2[34]$/.test(new Intl.DateTimeFormat(locale, { hour: "numeric" }).resolvedOptions().hourCycle ?? "");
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
  const day = now.toLocaleDateString(ctx.locale, { weekday: "long", day: "numeric", month: "long", timeZone: ctx.timeZone });
  // Each row twice: as Telegram shows it (`text`, what's kept and counted) and as it's sent (`html`).
  const rows: Row[] = [plain(`Your brief for ${day}.`), plain("")];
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

const byWord = (kind: string | undefined) => (kind === "schedule" ? "schedule" : kind === "agent" ? "agent" : kind === "capability" ? "tool" : "you");
const shape = (r: SentRow) => ({ id: r.id, at: r.at, text: r.text, lines: r.lines, by: r.by, to: r.to_name, error: r.error });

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
      out = (await ctx.call("telegram", "send_message@1", { text: brief.html, html: true, ...(input.silent ? { silent: true } : {}) })) as typeof out;
    } catch (e) {
      // Kept, so the screen and the widget can say why this morning's didn't come; then the call fails, so a schedule's run does too.
      // The connection's own words, without the call's name in front ("send_message@1 failed: …").
      const why = oneLine(e instanceof Error ? e.message : e, 500).replace(/^[\w-]+(?:\/[\w-]+)?@\d+ failed: /, "") || "It didn't reach Telegram.";
      record(ctx.db, { at, text: brief.text, lines: brief.count, by, to_name: null, message_id: null, error: why });
      throw new Error(`The brief wasn't sent: ${why}`);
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

  "list_sent@1"(input: { limit?: number }, { db }: Ctx) {
    const rows = db.prepare("SELECT id, at, text, lines, by, to_name, error FROM sent ORDER BY id DESC LIMIT ?").all(input.limit ?? 30) as SentRow[];
    return { sent: rows.map(shape) };
  },

  // The widget Daily Brief draws itself (ui/widgets/brief.html): the last brief, from what it stored.
  "widget_brief@1"(_input: Record<string, never>, { db, timeZone, locale }: Ctx) {
    const last = db.prepare("SELECT id, at, text, lines, by, to_name, error FROM sent ORDER BY id DESC LIMIT 1").get() as SentRow | undefined;
    const lastSent = db.prepare("SELECT id, at, text, lines, by, to_name, error FROM sent WHERE error IS NULL ORDER BY id DESC LIMIT 1").get() as SentRow | undefined;
    if (!last) return { none: true, failed: false, ok: false, text: "No brief sent yet. Send one from Daily Brief, or schedule Send brief in Info › Schedules." };
    const when = (at: string) => {
      const d = new Date(at);
      // In the owner's zone and language (ctx.timeZone, ctx.locale).
      const time = d.toLocaleTimeString(locale, { hour: h24(locale) ? "2-digit" : "numeric", minute: "2-digit", timeZone });
      const today = dayIn(new Date(), timeZone);
      if (dayIn(d, timeZone) === today) return `Today ${time}`;
      // The calendar day before today's (a day of 23 or 25 hours is still one day back).
      if (dayIn(d, timeZone) === new Date(Date.parse(`${today}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10)) return `Yesterday ${time}`;
      return `${d.toLocaleDateString(locale, { weekday: "short", day: "numeric", month: "short", timeZone })} ${time}`;
    };
    // The brief's own lines: the bullets, without the heading.
    const bullets = (lastSent?.text ?? "").split("\n").filter((l) => l.startsWith("• ")).map((l) => ({ t: l.slice(2) }));
    const failed = last.error !== null;
    const shown = lastSent
      ? { when: when(lastSent.at), to: lastSent.to_name ?? "", empty: bullets.length === 0, s: bullets.slice(0, 1), m: bullets.slice(0, 3), l: bullets.slice(0, 6), more: bullets.length > 3 ? `+${bullets.length - 3} more` : "", lMore: bullets.length > 6 ? `+${bullets.length - 6} more` : "" }
      : null;
    const text = [
      failed ? `The last brief (${when(last.at)}) wasn't sent: ${last.error}` : "",
      lastSent ? `Brief sent ${when(lastSent.at)}${lastSent.to_name ? ` to ${lastSent.to_name}` : ""}: ${bullets.length ? bullets.map((b) => b.t).join(" ") : "nothing from your apps."}` : "",
    ]
      .filter(Boolean)
      .join(" ")
      .slice(0, 2000);
    return { none: false, failed, ok: !failed, why: failed ? last.error : "", failedWhen: failed ? when(last.at) : "", sent: shown, text };
  },
};
