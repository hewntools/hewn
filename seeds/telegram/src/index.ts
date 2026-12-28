// SPDX-License-Identifier: Apache-2.0
// A connection to Telegram that sends to its owner and no one else. A bot can only message someone who
// wrote to it first, and a bot's username is public: so the connection makes a one-time pairing code, and
// only a private message that carries it ("/start <code>", which the bot's t.me link sends) binds the chat.
// Any other message is ignored and never kept. Sending takes no destination. Once a chat is bound, nothing
// here reads messages: getUpdates is called only while none is.
import { randomInt } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

type Ctx = { db: DatabaseSync; secrets: Record<string, string | undefined>; caller?: { kind: string; id: string } };
type Chat = { chat_id: number; name: string; bot: string | null };
type TgChat = { id: number; type: string; first_name?: string; last_name?: string; username?: string };
type Update = { update_id: number; message?: { chat: TgChat; text?: string } };

const API = "https://api.telegram.org";

/** What went wrong with a request, with what to do about it. */
class TelegramError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** One Bot API call: its result when Telegram says ok, else a TelegramError that says what to do. */
async function api<T>(ctx: Ctx, method: string, body: Record<string, unknown> = {}): Promise<T> {
  const token = ctx.secrets.TELEGRAM_BOT_TOKEN;
  if (!token) throw new TelegramError(0, "No Telegram secret yet.");
  const r = await fetch(`${API}/bot${token}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const said = await r.text().catch(() => "");
  // Hewn's own refusal (a host not approved, the network off) isn't Telegram's answer.
  if (r.status === 403 && said.startsWith("egress denied")) throw new TelegramError(403, `Hewn didn't send the request: ${said.slice("egress denied: ".length)}.`);
  let out: { ok?: boolean; result?: T; description?: string; parameters?: { retry_after?: number } } = {};
  try {
    out = JSON.parse(said);
  } catch {
    // not JSON: said below
  }
  if (r.ok && out.ok) return out.result as T;
  const description = String(out.description ?? said.slice(0, 200));
  // A token Telegram doesn't know is 401; one that isn't a token at all is 404.
  if (r.status === 401 || r.status === 404) throw new TelegramError(401, "Telegram refused the secret, so replace it in Connections.");
  if (r.status === 403) throw new TelegramError(403, "Telegram won't deliver to your chat, so open the bot in Telegram and press Start or unblock it.");
  // A webhook holds the bot's messages; or another reader was at them at the same moment.
  if (r.status === 409 && /webhook/i.test(description)) throw new TelegramError(409, "This bot gets messages somewhere else (a webhook), so make a bot just for Hewn with /newbot.");
  if (r.status === 409) throw new TelegramError(409, "Another reader was reading the messages of the bot at the same moment, so try again, or make a bot just for Hewn with /newbot if it keeps happening.");
  if (r.status === 429) throw new TelegramError(429, `Telegram asks to slow down${out.parameters?.retry_after ? `: try again in ${out.parameters.retry_after} s` : ""}.`);
  throw new TelegramError(r.status, `Telegram answered ${r.status} to ${method}${description ? `: ${description}` : ""}.`);
}

const kept = (db: DatabaseSync) => (db.prepare("SELECT chat_id, name, bot FROM chat WHERE id = 1").get() as Chat | undefined) ?? null;
const nameOf = (c: TgChat) => {
  const full = [c.first_name, c.last_name].filter(Boolean).join(" ");
  return c.username ? (full ? `${full} (@${c.username})` : `@${c.username}`) : full || `chat ${c.id}`;
};

/** No 0/O or 1/I: read off a screen and typed. 8 of 32 letters: 40 bits. */
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
/** The pairing code, made the first time it's asked for and kept until a chat is bound. */
function pairingCode(db: DatabaseSync): string {
  const have = db.prepare("SELECT code FROM pairing WHERE id = 1").get() as { code: string } | undefined;
  if (have) return have.code;
  const code = Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
  // Two calls at once (the page's health check and a tool's send) may both make one: the first is kept.
  db.prepare("INSERT OR IGNORE INTO pairing (id, code, made_at) VALUES (1, ?, ?)").run(code, new Date().toISOString());
  return (db.prepare("SELECT code FROM pairing WHERE id = 1").get() as { code: string }).code;
}
/** "/start CODE" (what the t.me link sends), or the code on its own; any case, spaces around it. */
const carries = (text: string | undefined, code: string) => new RegExp(`^(?:/start(?:@\\w+)?\\s+)?${code}$`, "i").test((text ?? "").trim());

/**
 * At most this many batches of 100 waiting messages are read to find the code. While no chat is bound, health
 * makes more than the one request spec/tools.md asks of it (getMe, then two per batch, and the confirmation):
 * finding the code is that check's job until then. Once a chat is bound it makes one.
 */
const BATCHES = 2;

/**
 * The owner's chat: the one bound, or, while none is, the first private chat whose message carries the
 * pairing code (among the messages Telegram still holds, the last 24 hours). Every message read is marked
 * read and nothing of the others is kept. Null when no message has carried the code yet.
 */
async function chat(ctx: Ctx): Promise<{ chat: Chat | null; bot: string; code: string | null }> {
  const have = kept(ctx.db);
  if (have) return { chat: have, bot: have.bot ?? "your bot", code: null };
  const code = pairingCode(ctx.db);
  const me = await api<{ username?: string }>(ctx, "getMe");
  const bot = me.username ? `@${me.username}` : "your bot";
  for (let batch = 0; batch < BATCHES; batch++) {
    const updates = await api<Update[]>(ctx, "getUpdates", { allowed_updates: ["message"], timeout: 0, limit: 100 });
    if (!updates.length) break;
    const sender = updates.find((u) => u.message?.chat.type === "private" && carries(u.message.text, code))?.message!.chat;
    // The chat is kept before the messages are marked read: a call cut off in between leaves the code's message to the next.
    let bound: Chat | null = null;
    let fresh = false;
    if (sender) {
      // Only the call that stores it tells the chat: two at once don't send the confirmation twice.
      fresh = Number(ctx.db.prepare("INSERT OR IGNORE INTO chat (id, chat_id, name, bot, learned_at) VALUES (1, ?, ?, ?, ?)").run(sender.id, nameOf(sender), bot, new Date().toISOString()).changes) === 1;
      ctx.db.prepare("DELETE FROM pairing").run();
      bound = kept(ctx.db);
    }
    // Mark them read: the next look starts after them.
    await api(ctx, "getUpdates", { offset: Math.max(...updates.map((u) => u.update_id)) + 1, limit: 1, timeout: 0 });
    if (bound) {
      // Feedback where the owner pressed Start. It goes to the chat just bound, so it's still only to that chat.
      if (fresh) await api(ctx, "sendMessage", { chat_id: bound.chat_id, text: `Hewn sends your messages here now, as ${bot}. If that isn't you, forget the chat in Info on the Telegram connection in Hewn.` }).catch(() => {});
      return { chat: bound, bot, code: null };
    }
    if (updates.length < 100) break;
  }
  return { chat: null, bot, code };
}

/**
 * Only the owner sees the pairing code (their own calls: the connection's page, its operations run there). An
 * agent or another tool that knew it could bind its own Telegram account before the owner does.
 */
const owner = (ctx: Ctx) => ctx.caller?.kind === "user";
const notYet = (bot: string) => `No chat is set yet: the owner sends ${bot} the pairing code, shown on the page of the Telegram connection in Hewn.`;

const link = (bot: string, code: string) => (bot.startsWith("@") ? `t.me/${bot.slice(1)}?start=${code}` : null);
const sendCode = (bot: string, code: string) => {
  const l = link(bot, code);
  return `${l ? `Open ${l} in Telegram and press Start, or write` : "Write"} /start ${code} to ${bot}. Only a message with this code sets the chat it sends to.`;
};

/**
 * Telegram holds 4096 characters in a message, counted as it shows them: with `html`, after its HTML is read, so a
 * tag counts for nothing and an entity (&amp;) for one. The input may be longer than that (the schema's cap is the
 * raw text's); Telegram still has the last word on what it reads.
 */
const MAX_MESSAGE = 4096;
const shown = (text: string, html: boolean) => (html ? text.replace(/<[^>]*>/g, "").replace(/&(?:lt|gt|amp|quot|#(\d+)|#x([\da-f]+));/gi, (_, dec, hex) => char(dec ? Number(dec) : hex ? parseInt(hex, 16) : 0)) : text).length;
/** What an entity stands for: a numeric one past U+FFFF is two UTF-16 units, as Telegram counts. */
const char = (n: number) => (n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "&");

/** Words as Telegram's HTML reads them: &lt; &gt; &amp; &quot; and numeric entities. Anything else stays as written. */
const decoded = (s: string) =>
  s.replace(/&(lt|gt|amp|quot|#(\d{1,7})|#[xX]([\da-fA-F]{1,6}));/g, (whole, name, dec, hex) => {
    if (!dec && !hex) return { lt: "<", gt: ">", amp: "&", quot: '"' }[name as string]!;
    const n = dec ? Number(dec) : parseInt(hex, 16);
    return n > 0 && n <= 0x10ffff && (n < 0xd800 || n > 0xdfff) ? String.fromCodePoint(n) : whole;
  });
const escaped = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const LINK_SHOWS_ADDRESS = "A link in the message has to show its own address.";
const LINK_TO_WEB = "A link in the message has to go to a web address (http:// or https://).";

/**
 * The message as it goes with `html`: an app or agent that may call send_message writes from the owner's own bot, so
 * its formatting is held to what can't mislead. <b>, <i> and <blockquote> go as tags, and an <a href="…"> only to a
 * web address and with that address as its words (as Daily Brief writes one), so a link never hides where it goes.
 * Any other < shows as written, as does a tag that isn't closed, or is closed out of turn. Every word is written
 * again from what it reads as, so nothing is read twice. A link any other way is refused.
 */
function safeHtml(text: string): string {
  const out: string[] = [];
  const open: { tag: string; at: number }[] = [];
  let i = 0;
  while (i < text.length) {
    const lt = text.indexOf("<", i);
    out.push(escaped(decoded(text.slice(i, lt < 0 ? text.length : lt))));
    if (lt < 0) break;
    const rest = text.slice(lt);
    const link = /^<a href="([^"<>]*)">([^<]*)<\/a>/.exec(rest);
    if (link) {
      const href = decoded(link[1]);
      if (!/^https?:\/\//i.test(href)) throw new Error(LINK_TO_WEB);
      // Its words are its address, read as written: no space, and no mark that turns text around or hides in it.
      if (decoded(link[2]) !== href || /[\s\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(href)) throw new Error(LINK_SHOWS_ADDRESS);
      out.push(`<a href="${escaped(href)}">${escaped(href)}</a>`);
      i = lt + link[0].length;
      continue;
    }
    // Any other way to write a link (more to its tag, a tag inside it, no end) could hide where it goes.
    if (/^<\s*a[\s/>]/i.test(rest)) throw new Error(LINK_SHOWS_ADDRESS);
    const tag = /^<(\/?)(b|i|blockquote)>/.exec(rest);
    if (tag && !tag[1]) {
      open.push({ tag: tag[2], at: out.length });
      out.push(tag[0]);
    } else if (tag && open.at(-1)?.tag === tag[2]) {
      open.pop();
      out.push(tag[0]);
    } else out.push(tag ? escaped(tag[0]) : "&lt;");
    i = lt + (tag ? tag[0].length : 1);
  }
  for (const o of open) out[o.at] = escaped(out[o.at]);
  return out.join("");
}

/** forget_chat@2: the same as @1, hitl (ABI 2.9), so it waits for the owner whenever they didn't start it. */
function forgetChatHitl(input: unknown, ctx: Ctx): unknown {
  return operations["forget_chat@1"](input, ctx);
}

export const operations = {
  async "health@1"(_input: unknown, ctx: Ctx) {
    try {
      const { chat: c, bot, code } = await chat(ctx);
      if (!c) return { status: "broken", detail: owner(ctx) ? sendCode(bot, code!) : notYet(bot) };
      // Kept: one cheap request that the token still works, and is still the bot the chat was set with. A token for
      // another bot can't write to the chat (Telegram refuses every send): it needs the right token, or a new pairing.
      // The detail holds the fact alone: Set up, under it on Info, is where the owner acts.
      const me = await api<{ username?: string }>(ctx, "getMe");
      const now = me.username ? `@${me.username}` : null;
      if (c.bot && now && now !== c.bot)
        return { status: "expired", detail: `The secret is for ${now}, not for ${c.bot} of your chat.` };
      return { status: "connected", detail: `Sends to ${c.name}, as ${bot}.` };
    } catch (e) {
      if (e instanceof TelegramError && e.status === 401) return { status: "expired", detail: e.message };
      return { status: "broken", detail: (e as Error).message };
    }
  },

  // @2 is @1 with `html` known to be there: an app that sends HTML requires @2, so a Hewn with a Telegram from before
  // `html` (whose @1 refuses it) offers this update first, rather than the app failing to send.
  "send_message@2"(input: { text: string; silent?: boolean; html?: boolean }, ctx: Ctx) {
    return operations["send_message@1"](input, ctx);
  },

  async "send_message@1"(input: { text: string; silent?: boolean; html?: boolean }, ctx: Ctx) {
    const text = input.html ? safeHtml(input.text) : input.text;
    const length = shown(text, !!input.html);
    if (length > MAX_MESSAGE) throw new Error(`A Telegram message holds ${MAX_MESSAGE} characters, and this one has ${length}.`);
    const { chat: c, bot } = await chat(ctx);
    // Never the code in an error: errors go to the tool's call log, which agents may read.
    if (!c) throw new Error(notYet(bot));
    const sent = await api<{ message_id: number }>(ctx, "sendMessage", {
      chat_id: c.chat_id,
      text,
      ...(input.html ? { parse_mode: "HTML" } : {}),
      link_preview_options: { is_disabled: true },
      ...(input.silent ? { disable_notification: true } : {}),
    });
    return { sent: true, message_id: sent.message_id, to: c.name };
  },

  async "pairing_code@1"(_input: unknown, ctx: Ctx) {
    const { chat: c, bot, code } = await chat(ctx);
    if (c) return { bound: c.name, code: null, link: null, how: `Sends to ${c.name}, as ${bot}. forget_chat makes a new code.` };
    if (!owner(ctx)) return { bound: null, code: null, link: null, how: notYet(bot) };
    return { bound: null, code, link: link(bot, code!) && `https://${link(bot, code!)}`, how: sendCode(bot, code!) };
  },

  "forget_chat@2": forgetChatHitl,
  "forget_chat@1"(_input: unknown, ctx: Ctx) {
    const { db } = ctx;
    const c = kept(db);
    db.prepare("DELETE FROM chat").run();
    db.prepare("DELETE FROM pairing").run();
    const code = pairingCode(db);
    return { forgot: c?.name ?? null, code: owner(ctx) ? code : null };
  },
};
