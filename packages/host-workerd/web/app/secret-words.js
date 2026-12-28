// SPDX-License-Identifier: AGPL-3.0-or-later
// A secret in words, as the owner reads it: its label, its name without the variable's shape, and what Look… says when
// one turns up in an agent's work. No DOM here, so a test reads them as they are.

const ACRONYMS = new Set(["API", "ID", "URL", "SSH", "AWS", "IMAP", "SMTP", "HTTP", "HTTPS", "PAT", "OAUTH"]);
/**
 * A key by the person's words, not its variable's: GITHUB_TOKEN of GitHub is "GitHub token", API_TOKEN "API token".
 * A word that is the tool's name (`tool`) is written as the tool writes it; an acronym stays upper case.
 */
export function keyName(name, tool = "") {
  const own = new Map(tool.split(/\s+/).filter(Boolean).map((w) => [w.toUpperCase(), w]));
  const whole = tool.replace(/\s+/g, "").toUpperCase();
  const words = name.split(/[_\s]+/).filter(Boolean);
  const said = [];
  for (let k = 0; k < words.length; k++) {
    const w = words[k].toUpperCase();
    if (whole && k === 0 && w === whole) said.push(tool);
    else if (own.has(w)) said.push(own.get(w));
    else if (ACRONYMS.has(w)) said.push(w === "OAUTH" ? "OAuth" : w);
    else said.push(k === 0 ? w[0] + w.slice(1).toLowerCase() : w.toLowerCase());
  }
  return said.join(" ") || name;
}

/**
 * One of an app's secrets by its own part, in words: the app's name in front of it goes (the owner's ruling, 2026-12-27),
 * so TALLY_WEBHOOK_TOKEN of Tally is "Webhook token". A name that is only the app's stays whole.
 */
export function ownPart(name, tool = "") {
  const app = tool.split(/\s+/).filter(Boolean).map((w) => w.toUpperCase());
  const words = name.split(/[_\s]+/).filter(Boolean);
  const up = words.map((w) => w.toUpperCase());
  const cut = app.length && up[0] === app.join("") ? 1 : app.length && app.every((w, i) => up[i] === w) ? app.length : 0;
  return keyName(words.length > cut ? words.slice(cut).join("_") : name, tool);
}

/**
 * A connection's secret as Hewn names it: "Ghost secret", whatever the service calls it (the owner's ruling: secrets
 * everywhere). The service's own words ("Admin API key") are for the steps. Without the app's name, its name in words.
 * Among two or more of one app (`names`), each says which by its name in words, as Share and the Inbox do:
 * "Tally secret (Webhook token)".
 */
export const secretLabel = (name, tool = "", names = [name]) => (tool ? `${tool} secret${names.length > 1 ? ` (${ownPart(name, tool)})` : ""}` : keyName(name));

/**
 * A secret with a name of its own (ABI 2.9 `label`), named as every other secret is (the owner's ruling, "Tally secret
 * (Webhook token)"): the app's secret, then the label. One that starts "Secret" reads on ("Secret for posting" of
 * GitHub: "GitHub secret for posting"), any other goes in brackets ("Tally secret (Webhook token)"). Without an app, the
 * label as it is.
 */
export const labelledSecret = (app, label) => (!app ? label : /^secret\s/i.test(label) ? `${app} secret ${label.slice(7)}` : `${app} secret (${label})`);

/**
 * Look… on a secret that turned up in an agent's work, in one sentence: change it, then let the agent build again, or
 * disconnect it (the safety fact, where the owner decides). `n`: the Inbox item; `who`: the agent as it's named.
 */
export const lookBody = (n, who) =>
  `Change ${n.secrets ? `the ${n.secrets}` : "that secret"} where you got ${n.secretCount > 1 ? "them" : "it"}, then let ${who} build again${n.disconnected ? "" : ` or disconnect ${who} on Agents`}.`;
