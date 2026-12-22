// SPDX-License-Identifier: Apache-2.0
// A connection to Telegram that sends to its owner and no one else. A bot can only message someone who
// wrote to it first, so the owner writes to their bot once; that message tells this connection the
// owner's chat, which it keeps. Sending takes no destination. Once the chat is kept, nothing here reads
// messages: getUpdates is called only while no chat is kept.
import type { DatabaseSync } from "node:sqlite";

type Ctx = { db: DatabaseSync; secrets: Record<string, string | undefined> };
type Chat = { chat_id: number; name: string; bot: string | null };
type TgChat = { id: number; type: string; first_name?: string; last_name?: string; username?: string };
type Update = { update_id: number; message?: { chat: TgChat } };

const API = "https://api.telegram.org";
const NEW_TOKEN = "In Telegram, write /token to @BotFather for your bot's token, or /newbot for a new bot, and paste it on this connection's page.";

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
  if (!token) throw new TelegramError(0, `No bot token yet. ${NEW_TOKEN}`);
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
  if (r.status === 401 || r.status === 404) throw new TelegramError(401, `Telegram refused the token: it's wrong, or the bot's token was changed. ${NEW_TOKEN}`);
  if (r.status === 403) throw new TelegramError(403, "Telegram won't deliver to your chat: you blocked the bot or deleted its chat. Open the bot in Telegram and press Start (or unblock it).");
  if (r.status === 409) throw new TelegramError(409, "This bot gets its messages somewhere else (a webhook, or another program reading them): make a bot of its own for Hewn with /newbot.");
  if (r.status === 429) throw new TelegramError(429, `Telegram asks to slow down${out.parameters?.retry_after ? `: try again in ${out.parameters.retry_after} s` : ""}.`);
  throw new TelegramError(r.status, `Telegram answered ${r.status} to ${method}${description ? `: ${description}` : ""}.`);
}

const kept = (db: DatabaseSync) => (db.prepare("SELECT chat_id, name, bot FROM chat WHERE id = 1").get() as Chat | undefined) ?? null;
const nameOf = (c: TgChat) => {
  const full = [c.first_name, c.last_name].filter(Boolean).join(" ");
  return c.username ? (full ? `${full} (@${c.username})` : `@${c.username}`) : full || `chat ${c.id}`;
};

/**
 * The owner's chat: the one kept, or, while none is, the first person who wrote to the bot in a private
 * chat (from the messages Telegram still holds, the last 24 hours). Learning it marks those messages read,
 * so a chat forgotten later isn't learned again from an old one. Null when no one has written yet.
 */
async function chat(ctx: Ctx): Promise<{ chat: Chat | null; bot: string }> {
  const have = kept(ctx.db);
  if (have) return { chat: have, bot: have.bot ?? "your bot" };
  const me = await api<{ username?: string }>(ctx, "getMe");
  const bot = me.username ? `@${me.username}` : "your bot";
  const updates = await api<Update[]>(ctx, "getUpdates", { allowed_updates: ["message"], timeout: 0 });
  const first = updates.find((u) => u.message?.chat.type === "private")?.message!.chat;
  if (updates.length) await api(ctx, "getUpdates", { offset: Math.max(...updates.map((u) => u.update_id)) + 1, limit: 1, timeout: 0 });
  if (!first) return { chat: null, bot };
  const c: Chat = { chat_id: first.id, name: nameOf(first), bot };
  ctx.db.prepare("INSERT INTO chat (id, chat_id, name, bot, learned_at) VALUES (1, ?, ?, ?, ?)").run(c.chat_id, c.name, bot, new Date().toISOString());
  return { chat: c, bot };
}

const writeFirst = (bot: string) => `Write any message to ${bot} in Telegram once: a bot can only message someone who wrote to it first, and that message tells this connection your chat.`;

export const operations = {
  async "health@1"(_input: unknown, ctx: Ctx) {
    try {
      const { chat: c, bot } = await chat(ctx);
      if (!c) return { status: "broken", detail: writeFirst(bot) };
      // Kept: one cheap request that the token still works.
      await api(ctx, "getMe");
      return { status: "connected", detail: `Sends to ${c.name}, as ${bot}.` };
    } catch (e) {
      if (e instanceof TelegramError && e.status === 401) return { status: "expired", detail: e.message };
      return { status: "broken", detail: (e as Error).message };
    }
  },

  async "send_message@1"(input: { text: string; silent?: boolean }, ctx: Ctx) {
    const { chat: c, bot } = await chat(ctx);
    if (!c) throw new Error(`No chat to send to yet. ${writeFirst(bot)}`);
    const sent = await api<{ message_id: number }>(ctx, "sendMessage", {
      chat_id: c.chat_id,
      text: input.text,
      link_preview_options: { is_disabled: true },
      ...(input.silent ? { disable_notification: true } : {}),
    });
    return { sent: true, message_id: sent.message_id, to: c.name };
  },

  "forget_chat@1"(_input: unknown, { db }: Ctx) {
    const c = kept(db);
    db.prepare("DELETE FROM chat").run();
    return { forgot: c?.name ?? null };
  },
};
