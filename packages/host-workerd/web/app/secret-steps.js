// SPDX-License-Identifier: AGPL-3.0-or-later
// A connection's secret steps (ABI 2.9) as words, without the page: a step's parts around its link and the link's
// host, the last step's sentence, and a bot username to copy. grants.js draws them; test/secret-steps.test.ts checks them.

export { botUsername, linkHost, pasteStep, stepParts };

const BOT_WORDS = ["family", "home", "notes", "garden", "kitchen", "desk", "porch", "attic", "harbor", "meadow", "lantern", "orchard"];
const BOT_CHARS = "abcdefghjkmnpqrstuvwxyz23456789";
const BOT_RANDOM = 5;

/**
 * A fresh Telegram bot username, likely free (they're unique across Telegram): "hewn_family_k7q2m_bot". `bytes(n)`: n
 * random bytes, crypto's by default.
 */
const botUsername = (bytes = (n) => crypto.getRandomValues(new Uint8Array(n))) => {
  const r = bytes(1 + BOT_RANDOM);
  const chars = Array.from(r.slice(1), (b) => BOT_CHARS[b % BOT_CHARS.length]).join("");
  return `hewn_${BOT_WORDS[r[0] % BOT_WORDS.length]}_${chars}_bot`;
};

/**
 * Where a link goes, as the owner checks it: its host, without "www.". Shown after the link's words on every step, an
 * Official app's too, so a link from any manifest can't hide its address. "" for one that isn't an address.
 */
const linkHost = (href) => {
  try {
    return new URL(href).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
};

/**
 * A step's sentence in parts: the words in [ ] carry the link ("Open [BotFather], and press Start."), a linked step
 * with none marked is a link as a whole, and brackets never reach the page. `host` only with a link.
 */
const stepParts = (s) => {
  // Brackets never show; nor do bidi controls, which could make the host read in another order.
  const plain = (t) => t.replace(/[[\]\u202a-\u202e\u2066-\u2069]/g, "");
  if (!s.link) return { before: plain(s.text), words: "", after: "", host: "" };
  const m = /^(.*?)\[([^[\]]+)\](.*)$/s.exec(s.text);
  return m
    ? { before: plain(m[1]), words: plain(m[2]), after: plain(m[3]), host: linkHost(s.link) }
    : { before: "", words: plain(s.text), after: "", host: linkHost(s.link) };
};

/** The last step, where the secret goes: "Paste the token here." for a token, else "Paste the key here." */
const pasteStep = (name) => `Paste the ${/token/i.test(name) ? "token" : "key"} here.`;
