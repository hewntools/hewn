// SPDX-License-Identifier: AGPL-3.0-or-later
// The grants sheet (what a tool may do, to authorize or revoke), and signing in to a connection.
import { hitlTag, keepWith, actorLabel, andList, api, appIcon, buttonWaits, capRef, caps, commandBlock, deletedApp, dependencyButton, dependencyRef, enc, fail, h, invalidateCaps, kindTag, modal, notReadyLine, opWords, requestRows, sheetActions, sheetHead, sheetSteps, summaryOf, toast } from "../kit.js";
import { HEALTH } from "./accounts.js";
import { keyName, secretLabel } from "./secret-words.js";
import { put, settings } from "./frame.js";
import { hostOf, privateHost } from "./hosts.js";
import { botUsername, pasteStep, stepParts } from "./secret-steps.js";
import { PROVIDERS, titleCase, usd } from "./models.js";
import { changeHref } from "./tool-actions.js";
import { quickModelChange } from "./tool-model.js";

export { signInNames, botUsername, keychainLine, keyLink, pasteStep, secretStepItems, grantRow, grantsSheet, grantText, hostOf, inSentence, keyName, kindPill, secretLabel, setUpText, perCall, providerKeyBlock, reachText, settingExample, siteWords, settingLabel, settingRow, signInDialog, tierModel, TIERS, wontRun };

// ---------- D1 / D2 / O4: the grants sheet (a Request; approved, the same rows with Revoke) ----------

/** What an operation an app asks for does, in its own words (its first sentence), not its name (#653). */
export const opSummary = (i) => (i.description && i.description !== "(not available)" ? summaryOf(i.description).replaceAll("`", "") : "");

/** Capability-ref text for an authorization item: "Write to <Running Log>", "Reach host", "SECRET". */
function grantText(i, all, { inSentence = false, tool = "", secrets = [], refOf } = {}) {
  // Inside a sentence ("Wants to read …") the verb starts lower case; on its own row it starts the line.
  const w = (s) => (inSentence ? s[0].toLowerCase() + s.slice(1) : s);
  if (i.kind === "capability") {
    // A deleted app's operation (`missing`) keeps its own verb, as it asks once that app is back; "Use" is for one Hewn can't tell.
    const verb = i.sideEffect === "read" ? "Read" : i.sideEffect === "destructive" ? "Change" : i.sideEffect === "missing" ? "Use" : "Write to";
    // `refOf`: how the app is named when it isn't installed ("Telegram connection", #653).
    return h("span", { class: "row tight wrap grant-ref" }, `${w(verb)} `, refOf ? refOf(i.target) : capRef(all.get(i.target), i.target));
  }
  // A host from a setting is named by the setting's description ("Reach your Ghost site"), with the host once it's set.
  // The brackets are in the host's own piece, so the line breaks at the space and never right after "(".
  if (i.kind === "host" && i.grant.startsWith("host:config:")) return h("span", {}, `${w("Reach")} ${siteWords(i.description, i.grant.slice(12), tool)}`, i.host && [" ", hostName(`(${hostWords(i.host)})`)]);
  if (i.kind === "host") return h("span", {}, `${w("Reach")} `, hostName(reachText(i.grant.slice(5), i.host)));
  if (i.kind === "model") return h("span", {}, w("Use a model"));
  return h("span", {}, secretLabel(i.grant.slice(7), tool, secrets));
}

/** Where a key is made, as a link button: "Open t.me/BotFather ↗". */
const keyLink = (href) => h("a", { class: "link self-start", href, target: "_blank", rel: "noopener noreferrer" }, `Open ${href.replace(/^https:\/\//, "").replace(/\/$/, "")} ↗`);

/**
 * A step's sentence, its link on its own words and the link's host after them, muted: "Open BotFather ↗ t.me, and press
 * Start." Every link shows where it goes, an Official app's too.
 */
const stepText = (s) => {
  const p = stepParts(s);
  // No link, or one whose host can't be read: the words alone, never a link that hides where it goes.
  if (!s.link || !p.host) return h("span", {}, bold(p.before), bold(p.words), bold(p.after));
  const a = h("a", { class: "link", href: s.link, target: "_blank", rel: "noopener noreferrer" }, `${p.words} ↗`);
  return h("span", {}, bold(p.before), a, " ", h("bdi", { class: "faint" }, p.host), bold(p.after));
};
/** A button on the service's own page, named as it shows there ("Choose **Authorize hewntools** on GitHub."): bold. */
const bold = (t) => t.split(/\*\*([^*]+)\*\*/).map((x, k) => (k % 2 ? h("strong", {}, x) : x));

/**
 * A secret's own setup steps (ABI 2.9), as `.numbered-steps` items: each sentence with its link on its own words, and
 * the value it offers to copy there (`suggest`). Both sheets that ask for a key put them above the paste box.
 */
/** A sign-in's code to type on the service's page, with Copy: one short line, set level with the button (app.css). */
const signInCode = (code) => {
  const block = commandBlock(code, "Code");
  block.classList.add("sign-in-code");
  return block;
};

const secretStepItems = (steps, { code, link } = {}) => {
  // A sign-in's own page (ABI 2.9, needs_input `link`) in place of the first step's link, and its code at the step that
  // shows it (`sign_in_code`).
  const first = link ? steps.findIndex((s) => s.link) : -1;
  return steps.map((s, k) =>
    h("li", {}, h("div", {}, stepText(k === first ? { ...s, link } : s), s.suggest === "bot_username" && commandBlock(botUsername(), "Bot username"), s.suggest === "sign_in_code" && code && signInCode(code))),
  );
};

/**
 * What a tool or connection that doesn't run yet needs, as one instruction: "Allow api.github.com and add the GitHub
 * token." `wants`: what it needs allowed (hosts, other tools, a model); `secrets` and `settings`: what's unset;
 * `model`: no model is set up.
 */
function setUpText(name, { wants = [], secrets = [], allSecrets = [], settings = [], model = false }, all) {
  const hosts = wants.filter((i) => i.kind === "host").map((i) => i.host ?? (i.grant.startsWith("host:config:") ? siteWords(i.description, i.grant.slice(12), name) : reachText(i.grant.slice(5))));
  const others = wants.filter((i) => i.kind !== "host").map((i) => (i.kind === "capability" ? `${i.sideEffect === "read" ? "reading" : "writing to"} ${(all.get(i.target) ?? deletedApp(i.target))?.name ?? i.target}` : i.kind === "model" ? "using a model" : null)).filter(Boolean);
  const parts = [
    (hosts.length || others.length) && `allow ${andList([...hosts, ...others])}`,
    // A missing one of two or more says which, among all of them (`allSecrets`), as its row on the page does.
    secrets.length && `add the ${andList(secrets.map((s) => secretLabel(s, name, allSecrets.length ? allSecrets : secrets)))}`,
    settings.length && `fill in ${andList(settings)}`,
    model && "set up a model in Settings › AI › Models",
  ].filter(Boolean);
  if (!parts.length) return "";
  const text = andList(parts);
  return `${text[0].toUpperCase()}${text.slice(1)}.`;
}
/**
 * A host as one piece (.host-name): it moves to the next line whole if it fits there ("api.met.no" isn't split),
 * and only one longer than its line (services.swpc.noaa.gov on a phone) wraps, after a dot (<wbr>), not inside a word.
 * Copied, it's the same text.
 */
const hostName = (text) => h("span", { class: "host-name" }, text.split(/(?<=\.)/).flatMap((part, n) => (n ? [h("wbr"), part] : [part])));
/** A host as the owner reads it: on this machine or their own network (as Hewn refuses a link there), it says so. */
const hostWords = (host) => (privateHost(host) ? `${host}, an address on your own network` : host);
// setting words: from here to siteWords' end, test/ghost.test.ts reads these as they are.
/**
 * A setting's description in two: its words and its example. The example starts at "e.g." or "for example" (or "such as"
 * after a comma or "("), and ends at its ")" when it opened with one, else at the sentence's end: "Your city (e.g. Umeå)
 * to look it up" is "Your city to look it up" and "Umeå".
 */
const EXAMPLE = /(?:\s*\(\s*|\s*[,;]\s*|\s+|^)(?:e\.g\.|for example\b)|\s*[,(]\s*such as\b/i;
const splitExample = (description) => {
  const d = description ?? "";
  const m = EXAMPLE.exec(d);
  if (!m) return [d, ""];
  const after = d.slice(m.index + m[0].length).replace(/^[\s:,]+/, "");
  const end = m[0].includes("(") ? after.indexOf(")") : after.search(/\.(?:\s|$)/);
  const example = (end < 0 ? after : after.slice(0, end)).trim();
  const rest = end < 0 ? "" : after.slice(end + 1);
  return [`${d.slice(0, m.index)}${m[0].includes("(") ? rest : ""}`.replace(/\s+/g, " ").trim(), example];
};
/**
 * A setting by the owner's words: its description without its example ("Ghost site address, e.g. https://…" is
 * "Ghost site address"), or its name in words when it has none. Never the variable's own name.
 */
const settingLabel = (description, name = "") => splitExample(description)[0].replace(/[.\s]+$/, "") || keyName(name) || "A setting";
/** A setting's example, for its box's placeholder: "Ghost site address, e.g. https://example.ghost.io" is "https://example.ghost.io"; none without one. */
const settingExample = (description) => splitExample(description)[1];
/**
 * A label inside a sentence: its first word lower case when it's a plain word ("Who reviews" is "who reviews", "Feed
 * URL" "feed URL"), not a name ("GitHub", an acronym, or a word of the app's own name).
 */
const inSentence = (label, tool = "") => {
  const first = label.split(/\s/)[0];
  return /^\p{Lu}[\p{Ll}']*$/u.test(first) && !tool.split(/\s+/).includes(first) ? label[0].toLowerCase() + label.slice(1) : label;
};
/**
 * The site a host setting points at, in a sentence: "Ghost site address" (or "Your Ghost site's address") is "your Ghost
 * site", and "Mail host" "your mail host". A word of the tool's own name keeps its capital, and so does a name of more
 * words ("Acme Corp site"): it's a name. Without the tool's name, a label of more words is kept as it is.
 */
const siteWords = (description, name, tool = "") => {
  const label = settingLabel(description, name);
  // Case counts: an acronym before the last word ("Site API URL") goes, a plain word ("Ghost site address") stays.
  const m = /^(.+?)(?:'s)? (?:[A-Z]{2,} )?(URL|[Aa]ddress|[Hh]ost)$/.exec(label);
  const lower = (s) => s[0].toLowerCase() + s.slice(1);
  if (!m) return `the site in ${lower(label)}`;
  // "URL" and "address" say how it's written, and go; "host" is what it is, and stays.
  const site = /^host$/i.test(m[2]) ? `${m[1]} host` : m[1];
  if (/^(your|the|a|an)\s/i.test(site)) return lower(site);
  const named = site.split(/\s+/).slice(1).some((w) => /^\p{Lu}/u.test(w));
  return `your ${named ? site : tool ? inSentence(site, tool) : /\s/.test(site) ? site : inSentence(site)}`;
};
// end of setting words
/** A declared host as the owner reads it: "api.example.com", "any site ending in .example.com", "the host in FEED (example.com)". */
const reachText = (x, host) => (x.startsWith("config:") ? `the host in ${x.slice(7)} (${host ? hostWords(host) : "not set yet"})` : x.startsWith("*.") ? `any site ending in ${x.slice(1)}` : hostWords(x));
/**
 * Why a tool won't run, in the words a held build's card, its build page after Allow and `hewn review` use: what it
 * still lacks. `wants`: grant items it waits for (switched off, or said no to); `unset`: settings and keys with no
 * value; `model`: no model set up for it. One line each; none when it lacks nothing.
 */
function wontRun(name, { wants = [], unset = [], model = false, change = false }, all) {
  // A change to a tool that works now: once it's live, what it waits for stops the whole tool (a tool not ready takes
  // no calls).
  const until = change ? `Once it's live, ${name} stops working until` : `${name} won't run until`;
  const does = (i) =>
    i.kind === "host"
      ? `reach ${i.host ?? (i.grant.startsWith("host:config:") ? `the host in ${i.grant.slice(12)}` : reachText(i.grant.slice(5)))}`
      : i.kind === "capability"
        ? `${i.sideEffect === "read" ? "read" : "write to"} ${(all.get(i.target) ?? deletedApp(i.target))?.name ?? i.target}`
        : i.kind === "model"
          ? "use a model"
          : null;
  const words = wants.map(does).filter(Boolean);
  return [
    words.length && `${until} you allow it to ${andList(words)}, on the Info page.`,
    unset.length && `${name} won't run until ${andList(unset)} ${unset.length === 1 ? "is" : "are"} filled in.`,
    model && `${until} a model is set up (Settings › AI › Models).`,
  ].filter(Boolean);
}
// A row's kind tag, in sentence case: Site, Secret, Read, Write, Model, Setting.
// A hitl operation (ABI 2.9, it acts in the owner's name outside Hewn) gets the hitl tag right after its kind's,
// wherever it's asked for.
const kindPill = (i) =>
  i.kind === "capability"
    ? [
        // One on an operation the app there lacks says so. One on an app that's deleted keeps its kind: the row's line
        // says the app was deleted, and Restore brings it back (#822).
        i.sideEffect === "missing" ? kindTag("Missing", "danger") : kindTag(i.sideEffect === "read" ? "Read" : "Write", i.sideEffect === "read" ? "" : "accent"),
        i.hitl && hitlTag({ start: true }),
      ].filter(Boolean)
    : kindTag(i.kind === "host" ? "Site" : i.kind === "secret" ? "Secret" : i.kind[0].toUpperCase() + i.kind.slice(1), i.kind === "model" ? "accent" : "");

const TIERS = ["light", "standard", "strong", "max"];
/**
 * Under a model's row: the tier asked for and about what a call costs ("Asked for Light, about $0.002 a call"). With the
 * tier picker beside it and no cost to add, nothing: the picker already says the tier.
 */
const modelSub = (m, req, { picker = false } = {}) => {
  const cost = perCall(tierModel(m, req.tier)?.price);
  if (!cost && picker) return null;
  return `Asked for ${titleCase(req.tier)}${cost ? `, about ${usd(cost)} a call` : ""}`;
};
/** About what one call costs on a model: a typical 1,500 tokens in and 500 out. */
const perCall = (price) => price && price.input * 1500 + price.output * 500;
const tierModel = (m, tier) => {
  const prov = m?.providers.find((p) => p.id === m.provider);
  const id = prov?.tiers[tier];
  const x = id && prov.models.find((y) => y.id === id);
  return id ? { prov, id, name: x?.name ?? id, price: x?.price ?? m.prices[`${prov.id}/${id}`] } : null;
};

/**
 * The model a tool needs, set up inline (O4): no provider yet means a key, right here. Tools call a
 * model with an API key, not through an agent, so an agent's login doesn't cover it. `onReady(ok)`
 * after each check.
 */
function providerKeyBlock(m, onReady) {
  let chosen = m.providers.find((p) => !p.keySet)?.id ?? "anthropic";
  const select = h("select", { class: "provider-select", "aria-label": "Provider" }, m.providers.map((p) => h("option", { value: p.id, selected: p.id === chosen }, PROVIDERS[p.id].label)));
  // Its box is named for the provider picked ("Anthropic secret"), as every secret is.
  const key = h("input", { type: "password", autocomplete: "off", placeholder: "Paste value", "aria-label": `${PROVIDERS[chosen].label} secret` });
  const status = h("div", { class: "small faint" });
  let timer;
  const check = async () => {
    if (!key.value.trim()) return onReady(false);
    status.textContent = "Checking the secret…";
    try {
      let next = await api(`/models/keys/${chosen}`, { method: "PUT", body: { key: key.value.trim() } });
      if (next.provider !== chosen) next = await api("/models", { method: "PUT", body: { provider: chosen } });
      put(status, h("span", { class: "dot ok" }), ` ${PROVIDERS[chosen].label} secret works`);
      onReady(true, next);
    } catch (e) {
      status.textContent = e.message;
      onReady(false);
    }
  };
  select.addEventListener("change", () => ((chosen = select.value), key.setAttribute("aria-label", `${PROVIDERS[chosen].label} secret`), key.value && check()));
  key.addEventListener("input", () => (clearTimeout(timer), onReady(false), (timer = setTimeout(check, 700))));
  // The first provider: also the monthly budget every tool's model calls are checked against.
  const budget = h("input", { type: "number", min: 0, step: 1, value: m.monthlyCapUsd, class: "model-cap", "aria-label": "Monthly budget in USD" });
  const el = h(
    "div",
    { class: "inset-block stack-sm" },
    h("div", { class: "row tight nowrap" }, select, key),
    status,
    !m.provider && h("div", { class: "row tight nowrap budget-row" }, h("div", { class: "grow col" }, h("span", { class: "small" }, "Monthly budget"), h("span", { class: "small faint" }, "It covers every app, and calls stop once it's spent.")), h("span", { class: "small faint" }, "$"), budget),
  );
  el.saveBudget = async () => {
    if (m.provider || Number(budget.value) === m.monthlyCapUsd || budget.value === "") return;
    await api("/models", { method: "PUT", body: { monthlyCapUsd: Number(budget.value) } });
  };
  return el;
}

/**
 * One setting a tool needs, as a Request row: its name, what it's for, and its field (a suggested value is in the field,
 * not a placeholder: what's there is what's saved). `onInput` on each change. Returns the row and its field.
 */
function settingRow(x, onInput) {
  // Named by its description without its example; the example is the field's placeholder, so nothing is said twice.
  const label = settingLabel(x.description, x.name);
  const input = h("input", { type: "text", autocomplete: "off", value: x.suggested ?? "", placeholder: settingExample(x.description), "aria-label": label, oninput: onInput });
  return { row: { pill: kindTag("Setting"), main: h("span", {}, label), extra: input }, input };
}

/**
 * One thing a tool wants, as a Request row (the Authorize sheet's, and a held build's card, which reuses it): a host,
 * another tool's operation, a model or a key. A host, an operation (and, with `modelSwitch`, a model) not allowed yet
 * gets a switch, on unless `declined` has it (said no before): `picks` collects them, and a switch left off is a no.
 * `keyField(name)`: a key's field, or null (a connection that signs in, a key already stored); `model`: what it asks
 * for, with `m` (/models) its tier's cost; `tierSelect`: the model row's control instead of a switch. `allOptional`:
 * every other app's operation on the sheet is optional, which one line under the rows says instead of each row.
 */
function grantRow(i, { all, picks, declined = new Set(), onChange = () => {}, keyField = () => null, keyMissing = () => true, model = null, m = null, tierSelect = null, modelSwitch = false, tool = "", secrets = [], allOptional = false, signIn = false, refOf }) {
  const secretName = i.kind === "secret" ? i.grant.slice(7) : null;
  const field = secretName ? keyField(secretName) : null;
  const withSteps = !!(field && i.steps?.length && keyMissing(secretName));
  const switchable = !secretName && !i.approved && (i.kind !== "model" || modelSwitch);
  let sw = null;
  if (switchable) {
    sw = h("input", { type: "checkbox", class: "switch", checked: !declined.has(i.grant), "aria-label": "Allow" });
    sw.addEventListener("change", () => onChange());
    picks.set(i.grant, sw);
  }
  if (i.kind === "model") {
    if (!model?.tier) return { pill: kindPill(i), main: h("span", {}, `Use ${model?.model ?? "a model"}`), sub: "A specific model", control: sw };
    return { pill: kindPill(i), main: h("span", {}, "Use a model"), sub: modelSub(m, model, { picker: !!tierSelect }), control: tierSelect ?? sw };
  }
  return {
    pill: kindPill(i),
    main: grantText(i, all, { tool, secrets, refOf }),
    // An optional tool's operation (one it works with but doesn't need) says so, as the install sheet does, unless
    // every one on the sheet is (one line under the rows says it then).
    // A secret with its own steps says nothing more above them: the steps are how to make it. They show while it's
    // missing and has a field (one stored has its description instead; a sign-in's says where it comes from).
    sub: i.kind === "capability" ? `${i.optional && !allOptional ? "Optional: " : ""}${opWords(i.grant.split("/").at(-1))}` : i.kind === "secret" && !withSteps ? (signIn ? "Filled in when you sign in" : i.description) : null,
    extra: secretName ? (withSteps ? keyStepsAnd(i.steps, field, secretName, i.afterSave) : field && i.afterSave && keyMissing(secretName) ? h("div", { class: "col" }, field, h("span", { class: "small faint" }, i.afterSave)) : field) : null,
    control: sw,
  };
}

/**
 * A secret's field with its steps (ABI 2.9) numbered above it, "Paste the token here." as the last, and what's left
 * once it's saved (`afterSave`) quietly under the field.
 */
const keyStepsAnd = (steps, field, name, afterSave) =>
  h("ol", { class: "numbered-steps key-numbered" }, secretStepItems(steps), h("li", {}, h("div", {}, h("span", {}, pasteStep(name)), field, afterSave && h("span", { class: "small faint" }, afterSave))));

/**
 * "Secrets go to your Keychain.", only where they do: a Hewn on a Mac that keeps its secrets' key in the Keychain
 * (/status). Empty until it knows, and on a hosted Hewn or any other store.
 */
let storeStatus = null;
function keychainLine() {
  const line = h("div", { class: "small faint", hidden: true });
  if (settings?.hosted) return line;
  // One that fails isn't kept: the next sheet asks again (Hewn restarting, say).
  storeStatus ??= api("/status").catch(() => ((storeStatus = null), {}));
  storeStatus.then((s) => {
    if (s?.secretsKey !== "keychain") return;
    line.textContent = "Secrets go to your Keychain.";
    line.hidden = false;
  });
  return line;
}

/**
 * What a tool may do: pending (a Request, "wants to", one Authorize) or approved ("is allowed to",
 * revoke with Undo). A model is a grant row with a tier select; with no provider yet, the key goes
 * in right here. Resolves true if the tool ended up ready.
 * `here`: for a sheet opened on its own, not by a click (a build that went live): asked once what the sheet shows has
 * been read, it says whether the owner is still on the page it was opened from. Once they've gone on, nothing opens over
 * the page they went to, and it resolves false (hewn #657).
 * The exception: a setting's save that took a site's Allow off (info.js) opens this sheet over whatever page the owner is
 * on by then, with `here` left as it is. The owner asked for it at once (2027-01-01) and passed it on the pictures: the
 * site must not wait unseen, and the sheet names the connection, so it reads without the page behind it.
 */
async function grantsSheet(capId, { here = () => true } = {}) {
  const id = enc(capId);
  const [cap, all] = await Promise.all([api(`/capabilities/${id}`), caps()]);
  const c = all.get(capId) ?? { id: capId, name: cap.name };
  // An app it asks to use that isn't installed: by its glyph and name from Official Apps or the deleted apps (#653), never
  // its id, in its row and in the toast that says what was allowed.
  const notThere = (x) => !all.has(x) && (cap.status.notInstalled ?? []).find((n) => (n.id === x || n.answeredBy === x) && n.name);
  const refOf = (x) => (notThere(x) ? dependencyRef(notThere(x), 20) : capRef(all.get(x), x));
  const items = cap.authorization?.items ?? [];
  // A secret its sign-in step fills comes by signing in (after authorizing), not by pasting; the rest are pasted here.
  // An optional one (ABI 2.9) is nothing to set up: it's added on the connection's page.
  const fills = signInNames(cap);
  const signIn = cap.status.missingSecrets.some((n) => fills.has(n));
  const missingSecrets = new Set(cap.status.missingSecrets.filter((n) => !fills.has(n)));
  // What readiness counts as missing: unset, or a host setting whose value isn't a host.
  const missingConfig = (cap.authorization?.config ?? []).filter((x) => cap.status.missingConfig.includes(x.name));
  const modelReq = cap.requires?.model;
  const m = modelReq ? await api("/models").catch(() => null) : null;
  if (!here()) return false;
  // No usable provider: the key block, even when the grant itself is approved.
  // Hosted: the host runs tools' model calls; no key to give.
  const needsKey = !!modelReq && !!m && !m.host && (!m.provider || !m.providers.find((p) => p.id === m.provider)?.keySet);
  // An ask to an app that isn't installed has nothing to allow yet (status.waitingGrants): its row says so, with no
  // switch, as on Info, and Allow allows the rest.
  const waiting = items.filter((i) => (cap.status.waitingGrants ?? []).includes(i.grant));
  const pending = items.filter((i) => !waiting.includes(i) && !(i.kind === "secret" && (i.optional || fills.has(i.grant.slice(7)))) && (!i.approved || (i.kind === "secret" && missingSecrets.has(i.grant.slice(7))) || (i.kind === "model" && needsKey)));
  // Its sign-in runs its connect operation, which needs its settings: until they're set, the toast names them instead.
  const thenSignIn = async (ready) => {
    if (!signIn || ready) return ready;
    const { status } = await api(`/capabilities/${id}`);
    const left = status.missingSecrets.filter((n) => fills.has(n));
    return left.length && !status.missingConfig.length ? signInDialog(capId, left[0]) : ready;
  };

  if (!pending.length && !missingConfig.length && signIn) return signInDialog(capId, cap.status.missingSecrets.find((n) => fills.has(n)));
  const requests = cap.authorization?.requests ?? [];
  const requestedBy = requests[0]?.requestedBy ?? cap.versions?.[0]?.requestedBy;

  if (!pending.length && !missingConfig.length) {
    await modal((close) => approvedSheet(capId, c, cap, items, all, close), { width: 480 });
    invalidateCaps();
    return (await api(`/capabilities/${id}`).catch(() => cap)).status.ready;
  }

  const secrets = new Map();
  const config = new Map();
  /** Grant → its switch, for pending host and capability grants (the owner may leave some out: that's saying no). */
  const picks = new Map();
  // A no to a site from a setting that names no site isn't a no to the site typed here: its switch starts on, as saving
  // a site clears that no (Grants.writeConfig).
  const declined = new Set((cap.status.declinedGrants ?? []).filter((g) => !items.some((i) => i.grant === g && i.kind === "host" && g.startsWith("host:config:") && !i.host)));
  let tier = modelReq?.tier ?? null;
  let keyOk = !needsKey;
  let check = () => {};
  const keyBlock = needsKey ? providerKeyBlock(m, (ok) => ((keyOk = ok), check())) : null;
  // An app installed while the sheet was open: what it asks now, in the sheet again, once this one closes.
  let more = false;
  return modal(
    (close) => {
      const authorize = h("button", { class: "primary", disabled: true }, "Allow");
      // Settings don't hold the grants back: Authorize approves them whatever is set (but a site from an empty setting,
      // below), and the toast after names what's still unset (the tool isn't ready until it is), by its label.
      const labels = new Map(missingConfig.map((x) => [x.name, inSentence(settingLabel(x.description, x.name), c.name)]));
      const unset = () => [...config].filter(([, input]) => !input.value.trim()).map(([name]) => labels.get(name) ?? name);
      // A site from a setting whose box is empty names no site: nothing is allowed for it, and it waits on its row until
      // the address is set (Grants.notThereYet). With nothing else to allow, the button saves.
      const unnamed = (i) => i.kind === "host" && i.grant.startsWith("host:config:") && !i.host && !config.get(i.grant.slice(12))?.value.trim();
      check = () => {
        const settingsOnly = pending.every(unnamed);
        const left = unset();
        authorize.disabled = !keyOk || [...secrets.entries()].some(([name, input]) => missingSecrets.has(name) && !input.value) || (settingsOnly && left.length === config.size);
        // Every switch off and nothing else to give: the button says what it does (a setting typed in is still saved).
        const saysNo = picks.size > 0 && ![...picks.values()].some((sw) => sw.checked) && !pending.some((i) => !picks.has(i.grant));
        authorize.textContent = saysNo ? "Deny" : settingsOnly ? "Save" : "Allow";
        authorize.classList.toggle("primary", !saysNo);
      };
      authorize.addEventListener("click", async () => {
        authorize.disabled = true;
        try {
          await keyBlock?.saveBudget();
          const stillUnset = unset();
          for (const [name, input] of config) if (input.value.trim()) await api(`/capabilities/${id}/config/${enc(name)}`, { method: "PUT", body: { value: input.value.trim() } });
          for (const [name, input] of secrets) if (input.value) await api(`/capabilities/${id}/secrets/${enc(name)}`, { method: "PUT", body: { value: input.value } });
          const left = [...picks].filter(([, sw]) => !sw.checked).map(([grant]) => grant);
          // A different tier than asked for: a quick change (manifest only) that carries its own grant.
          const otherTier = modelReq?.tier && tier && tier !== modelReq.tier;
          const modelGrant = items.find((i) => i.kind === "model")?.grant;
          // All of it: what this Allow allows goes with it, drawn as a row or not (the secrets its sign-in fills included), and
          // only that is allowed. `left`: what it asks now that the sheet didn't have (an app installed meanwhile, a new
          // version's site), for the sheet opened again.
          const allows = items.filter((i) => !waiting.includes(i)).map((i) => i.grant);
          const whole = !left.length && !otherTier ? await api(`/capabilities/${id}/grants/approve`, { method: "POST", body: { grants: allows } }) : null;
          if (!whole) for (const i of pending) if (!i.approved && !left.includes(i.grant) && !unnamed(i) && !(otherTier && i.grant === modelGrant)) await api(`/capabilities/${id}/grants/approve`, { method: "POST", body: { grant: i.grant } });
          if (otherTier && (await quickModelChange(c, { tier }))) toast([capRef(c, c.id), ` will use the ${tier} tier${stillUnset.length ? `, and it runs once you set ${andList(stillUnset)}.` : ""}`]);
          // After the quick change, so each no is said to the version that's live by then.
          for (const g of left) if (!declined.has(g)) await api(`/capabilities/${id}/grants/decline`, { method: "POST", body: { grant: g } });
          invalidateCaps();
          const now = await api(`/capabilities/${id}`);
          // What was said: a switch left off is a no, so "Allowed" only when something was.
          const yes = pending.filter((i) => !i.approved && !left.includes(i.grant) && !unnamed(i)).length;
          const saidNo = !yes && left.length > 0;
          // A no to an optional ask holds nothing back: only the ones it needs are "won't run until you allow".
          const needed = left.filter((g) => !pending.find((i) => i.grant === g)?.optional);
          const wontRun = !needed.length ? [] : [", so ", capRef(c, c.id), ` won't run until you allow ${needed.length < left.length ? (needed.length === 1 ? "the one it needs" : "the ones it needs") : left.length === 1 ? "it" : "them"}`];
          // A no to one app or site says what the owner just made happen: "◎ Maybe Counter may not write to ◎ Reading List".
          const one = left.length === 1 ? pending.find((i) => i.grant === left[0]) : null;
          // Inline, the app with its glyph keeping the full stop beside it when the sentence ends there.
          const verb = one?.sideEffect === "read" ? "read" : one?.sideEffect === "destructive" ? "change" : "write to";
          const ends = saidNo && !wontRun.length;
          const target = one?.kind === "capability" && refOf(one.target);
          const noTo = target ? [capRef(c, c.id), ` may not ${verb} `, ends ? keepWith(target, ".") : target] : [`Said no to ${left.length === 1 ? "it" : `${left.length} things`}`];
          const said = saidNo ? [...noTo, ...wontRun] : left.length ? `Allowed, and said no to ${left.length === 1 ? "one thing" : `${left.length} things`}` : yes ? "Allowed" : "Saved";
          // The settings still to set, unless it was a no (one fact: the Set… row and its dot say what's left).
          const rest = !stillUnset.length || saidNo ? "" : left.length ? [", and ", capRef(c, c.id), ` runs once you set ${andList(stillUnset)}`] : `, so set ${andList(stillUnset)} before it runs`;
          if (whole?.left?.length) (more = true), toast([capRef(c, c.id), " asks for more now."], { dot: "" });
          else if (!otherTier) toast(now.status.ready ? [capRef(c, c.id), " is ready"] : [said, rest, (saidNo || left.length || rest) && !(saidNo && target && ends) ? "." : ""].flat(), { dot: yes ? "ok" : "" });
          close(now.status.ready);
        } catch (e) {
          fail(e);
          check();
        }
      });
      const configRow = (x) => {
        // A suggested value is in the field, not a placeholder: Save takes it as it is (nothing is stored until then).
        const { row, input } = settingRow(x, check);
        config.set(x.name, input);
        return row;
      };
      // Its box is named for its app ("Telegram secret"), with which one in words when it has two or more.
      const secretNames = items.filter((i) => i.kind === "secret").map((i) => i.grant.slice(7));
      const keyField = (name) => {
        if (fills.has(name)) return null;
        const input = h("input", { type: "password", autocomplete: "off", placeholder: missingSecrets.has(name) ? "Paste value" : "Paste a new value", "aria-label": secretLabel(name, c.name, secretNames), oninput: check });
        secrets.set(name, input);
        return input;
      };
      const tierSelect =
        modelReq?.tier && h("select", { class: "tier-select", "aria-label": "Tier", onchange: (e) => (tier = e.target.value) }, TIERS.map((t) => h("option", { value: t, selected: t === tier }, `${titleCase(t)} tier`)));
      // Every other app's operation asked for here is optional: one line under the rows says so, not "Optional: " on each.
      const toolRows = pending.filter((i) => i.kind === "capability");
      const allOptional = toolRows.length > 0 && toolRows.every((i) => i.optional);
      const row = (i) => grantRow(i, { all, picks, declined, onChange: check, keyField, keyMissing: (n) => missingSecrets.has(n), model: modelReq, m, tierSelect, tool: c.name, secrets: secretNames, allOptional, signIn, refOf });
      // Its operation in words as any ask has it, then why it waits, with no switch.
      const waitRow = (i) => ({ ...grantRow({ ...i, approved: true }, { all, picks: new Map(), tool: c.name, secrets: secretNames, allOptional, refOf }), extra: h("span", { class: "small muted" }, notInstalledWords(cap, i.target)) });
      // The rows first: their fields (a suggested value already in one) decide whether Authorize starts enabled.
      // The asks in the order Info shows them: one that waits stays where it is.
      const rows = requestRows([...missingConfig.map(configRow), ...items.filter((i) => pending.includes(i) || waiting.includes(i)).map((i) => (waiting.includes(i) ? waitRow(i) : row(i)))]);
      check();
      return [
        // Who asked, when it wasn't the owner: an agent, or another tool.
        sheetHead(appIcon(c, { size: 48 }), `Allow ${c.name}`, requestedBy && actorLabel(requestedBy, all) !== "You" && `Requested by ${actorLabel(requestedBy, all)}`),
        requests[0]?.note && h("div", { class: "small quote" }, `“${requests[0].note}”`),
        dependencyNotice(cap, c, close),
        cap.status.unsupportedAbi && h("div", { class: "notice danger" }, h("span", {}, `This version ${cap.status.unsupportedAbi}, so upgrade Hewn or roll it back.`)),
        rows,
        allOptional && h("div", { class: "small faint" }, capRef(c, c.id, { size: 14 }), ` runs without ${toolRows.length === 1 ? "this" : "these"}.`),
        keyBlock,
        signIn
          ? h("div", { class: "small faint" }, "Next, you sign in to the service here, and agents never see the password.")
          : pending.some((i) => i.kind === "secret") && keychainLine(),
        sheetActions(h("button", { onclick: () => close(false) }, "Not now"), authorize),
      ];
    },
    { width: 480 },
  )
    .then(Boolean)
    .then((done) => (more && here() ? grantsSheet(capId, { here }) : thenSignIn(done)));
}

function approvedSheet(capId, c, cap, items, all, close) {
  const id = enc(capId);
  // Another app it needs that isn't installed (#653): the one that answers its asks, deleted ("telegram-2") or not.
  const gone = (target) => (cap.status.notInstalled ?? []).find((n) => n.id === target || n.answeredBy === target);
  const list = h("ul", { class: "list request-rows allowed-sheet" });
  const waiting = cap.status.waitingGrants ?? [];
  // One that waits for an app that isn't installed: its operation in words, why under it, nothing to press (the notice
  // above installs or restores that app).
  const waitLi = (i) => {
    const t = gone(i.target);
    const text = grantText(i, all, { tool: c.name, ...(t?.name ? { refOf: () => dependencyRef(t, 20) } : {}) });
    return h("li", {}, kindPill(i), h("div", { class: "grow" }, text, h("span", { class: "sub" }, opWords(i.grant.split("/").at(-1))), h("span", { class: "small muted" }, notInstalledWords(cap, i.target))));
  };
  // In the order Info shows them.
  const inOrder = (current) => [...current, ...items.filter((x) => waiting.includes(x.grant))].sort((a, b) => items.indexOf(a) - items.indexOf(b));
  const render = (current) => {
    put(
      list,
      ...inOrder(current).map((i) => {
        if (waiting.includes(i.grant)) return waitLi(i);
        const isSecret = i.kind === "secret";
        // Every grant has Revoke, model access and a secret too (the owner's ruling, 2026-12-28); a secret has Replace first.
        // null, not false, for any other grant: `replace?.` below skips only null.
        const replace = isSecret ? h("button", { class: "link sm" }, "Replace") : null;
        const action = h("button", { class: "link sm" }, "Revoke");
        // One on an app that isn't installed now: by its glyph and name (#822). The notice over the list says what happened
        // to it, with Restore, once for the sheet.
        const t = i.kind === "capability" && gone(i.target);
        const text = grantText(i, all, { tool: c.name, secrets: items.filter((x) => x.kind === "secret").map((x) => x.grant.slice(7)), ...(t?.name ? { refOf: () => dependencyRef(t, 20) } : {}) });
        const sub = isSecret ? i.description : i.kind === "model" ? i.label : null;
        const li = h("li", {}, kindPill(i), h("div", { class: "grow" }, text, sub && h("span", { class: "sub" }, sub)), replace ? h("span", { class: "row-buttons" }, replace, action) : action);
        replace?.addEventListener("click", () => {
          const input = h("input", { type: "password", autocomplete: "off", placeholder: "Paste a new value" });
          const save = h("button", { class: "sm primary" }, "Save");
          save.addEventListener("click", async () => {
            if (!input.value) return input.focus();
            try {
              await api(`/capabilities/${id}/secrets/${enc(i.grant.slice(7))}`, { method: "PUT", body: { value: input.value } });
              toast(`${secretLabel(i.grant.slice(7), c.name, current.filter((x) => x.kind === "secret").map((x) => x.grant.slice(7)))} replaced`);
              render(current);
            } catch (e) {
              fail(e);
            }
          });
          li.querySelector(".grow").append(h("span", { class: "row tight" }, input, save));
          replace.remove();
          return input.focus();
        });
        action.addEventListener("click", async () => {
          try {
            await api(`/capabilities/${id}/grants/revoke`, { method: "POST", body: { grant: i.grant } });
            const rest = current.filter((x) => x !== i);
            render(rest);
            toast(`Revoked ${i.kind === "host" ? "host access" : i.kind === "model" ? "model access" : i.kind === "secret" ? "secret access" : "access"}`, {
              dot: "",
              undo: async () => {
                await api(`/capabilities/${id}/grants/approve`, { method: "POST", body: { grant: i.grant } });
                render(current);
                toast("Restored");
              },
            });
          } catch (e) {
            fail(e);
          }
        });
        return li;
      }),
    );
    if (!current.length && !waiting.length) put(list, h("li", {}, h("span", { class: "dot ok" }), h("span", { class: "grow muted" }, "Needs nothing outside itself")));
  };
  render(items.filter((i) => i.approved));
  return [sheetHead(appIcon(c, { size: 48 }), waiting.length ? `Allow ${c.name}` : `${c.name} is allowed to`), dependencyNotice(cap, c, close), list, sheetActions(h("button", { class: "primary", onclick: () => close(true) }, "Done"))];
}

/** Under an ask to an app that isn't installed, as on Info: "The app isn't installed." or "The connection isn't installed." */
function notInstalledWords(cap, target) {
  const t = (cap.status.notInstalled ?? []).find((n) => n.id === target || n.answeredBy === target);
  return `The ${t?.connection ? "connection" : "app"} isn't installed.`;
}

/** The secrets a connection's sign-in step fills: those marked `signIn` (ABI 2.9), or with none marked, all of them. */
function signInNames(cap) {
  if (cap.kind !== "connection" || !cap.operations.some((o) => o.name === "connect")) return new Set();
  const secrets = cap.requires?.secrets ?? [];
  const marked = secrets.filter((s) => s.signIn);
  return new Set((marked.length ? marked : secrets).map((s) => s.name));
}

/**
 * I4 Sign in to a connection's service: a stepped Form (the connection's own steps: account, then
 * a code…), one step per screen, ending on a check mark and its health. Nothing typed here is
 * stored by the browser.
 */
async function signInDialog(capId, secretName) {
  const [cap, all] = await Promise.all([api(`/capabilities/${enc(capId)}`), caps()]);
  const c = all.get(capId) ?? { id: capId, name: cap.name };
  const op = cap.operations.filter((o) => o.name === "connect").sort((a, b) => b.version - a.version)[0];
  if (!op) return false;
  // One secret its sign-in fills, marked (ABI 2.9): its own dialog, in its own words. Unnamed (the Inbox row of a sign-in
  // that ran out), a needed one before an optional one.
  const signs = (cap.requires?.secrets ?? []).filter((s) => s.signIn && (!secretName || s.name === secretName));
  const secret = signs.find((s) => !s.optional) ?? signs[0];
  if (secret) return secretSignIn(capId, c, op, secret);
  return modal(
    (close) => {
      const sub = h("div", { class: "small faint" });
      const body = h("div", { class: "stack-md" });
      const labels = ["Account"];
      const step = (schema, state, message, at) => {
        sub.textContent = at > 0 ? `Step ${at + 1} of ${labels.length}` : "";
        const props = Object.entries(schema.properties ?? {}).filter(([name]) => name !== "state");
        const fields = props.map(([name, sch]) => {
          const secret = sch.format === "password" || sch.writeOnly || /pass|token|secret|key/i.test(name);
          const code = /code|otp|mfa/i.test(name);
          const input = h("input", { type: secret ? "password" : "text", class: code ? "code-input" : "", autocomplete: secret ? "current-password" : code ? "one-time-code" : "off", spellcheck: "false" });
          return { name, sch, input, el: h("label", { class: "field" }, h("span", { class: "label" }, sch.title ?? name), input, sch.description && h("span", { class: "hint" }, sch.description)) };
        });
        const submit = h("button", { class: "primary", type: "submit" }, "Sign in");
        const form = h(
          "form",
          {
            class: "stack-md",
            onsubmit: async (e) => {
              e.preventDefault();
              const waited = buttonWaits(submit, "Signing in…");
              const input = state ? { state } : {};
              for (const f of fields) if (f.input.value !== "") input[f.name] = f.sch.type === "integer" || f.sch.type === "number" ? Number(f.input.value) : f.input.value;
              try {
                const r = await api(`/capabilities/${enc(capId)}/connect`, { method: "POST", body: { input } });
                if (r.status === "needs_input") {
                  waited(false);
                  if (labels.length < at + 2) labels.push(/code/i.test(JSON.stringify(r.inputSchema ?? {})) ? "Code" : "Next");
                  return step(r.inputSchema ?? { properties: {} }, r.state, r.message, at + 1);
                }
                invalidateCaps();
                const health = await api(`/capabilities/${enc(capId)}/health`).catch(() => null);
                const [dot, word] = HEALTH[health?.status] ?? ["ok", "Connected"];
                sub.textContent = "";
                waited(false);
                put(
                  body,
                  sheetSteps(labels, labels.length),
                  h("div", { class: "signed-in" }, h("span", { class: "check-mark", "aria-hidden": "true" }, "✓"), h("div", { class: "col" }, h("span", { class: "strong" }, `Signed in to ${c.name}`), h("span", { class: "small muted row tight" }, h("span", { class: `dot ${dot}` }), word, health?.detail ? `, ${health.detail}` : ""))),
                  sheetActions(h("button", { class: "primary", onclick: () => close(true) }, "Done")),
                );
              } catch (err) {
                waited();
                fail(err);
              }
            },
          },
          sheetSteps(labels, at),
          message && h("div", { class: "notice" }, h("span", {}, message)),
          fields.map((f) => f.el),
          h("div", { class: "small faint" }, `Your password goes to ${c.name}, and the secret it sends back is kept.`),
          sheetActions(at > 0 ? h("button", { type: "button", onclick: () => ((labels.length = 1), step(op.inputSchema, undefined, undefined, 0)) }, "Back") : h("button", { type: "button", onclick: () => close(false) }, "Cancel"), submit),
        );
        put(body, form);
        fields[0]?.input.focus();
      };
      step(op.inputSchema, undefined, undefined, 0);
      return [h("div", { class: "row sheet-head" }, appIcon(c, { size: 44 }), h("div", { class: "grow col" }, h("div", { class: "sheet-title" }, `Sign in to ${c.name}`), sub)), body];
    },
    { width: 440 },
  ).then(Boolean);
}

/**
 * Another app it needs that isn't installed is restored or installed (#653), one that lost what it calls is changed.
 * Restored, the sheet closes, so what it asks of that app is asked anew.
 */
function dependencyNotice(cap, c, close) {
  if (!(cap.status.missingDependencies?.length > 0)) return null;
  const line = notReadyLine({ missingDependencies: cap.status.missingDependencies, notInstalled: cap.status.notInstalled }, cap);
  return line.act === "fix"
    ? h("div", { class: "notice danger" }, h("span", {}, "Depends on operations that no longer exist. ", h("a", { href: changeHref(c) }, "Change it")))
    : h("div", { class: "notice warn" }, h("span", { class: "grow" }, line.gone ?? line.words), dependencyButton(line, "sm", () => () => close(false)));
}

/**
 * Sign in for one secret (ABI 2.9 `signIn`), in three steps. First what it's for (its description), and Continue
 * starts the connection's sign-in step. Then, for a device sign-in, the secret's own steps numbered, with the service's
 * page (`link`) and the code to type there (`code`, with Copy), and Continue asks again, with the step's line when it
 * asks once more (the code not used yet, or run out: Back gets a new one). Last, a check mark and what it brings
 * (`afterSave`). Nothing typed here is stored by the browser.
 */
function secretSignIn(capId, c, op, secret) {
  return modal(
    (close) => {
      const body = h("div", { class: "stack-md" });
      const head = h("div", { class: "row sheet-head" }, appIcon(c, { size: 44 }), h("div", { class: "grow col" }, h("div", { class: "sheet-title" }, `Sign in to ${c.name}`)));
      const fieldsOf = (schema) =>
        Object.entries(schema?.properties ?? {})
          .filter(([name]) => name !== "state")
          .map(([name, sch]) => {
            const hidden = sch.format === "password" || sch.writeOnly || /pass|token|secret|key/i.test(name);
            const input = h("input", { type: hidden ? "password" : "text", autocomplete: hidden ? "current-password" : "off", spellcheck: "false" });
            return { name, sch, input, el: h("label", { class: "field" }, h("span", { class: "label" }, sch.title ?? name), input) };
          });
      const send = async (button, input) => {
        const waited = buttonWaits(button);
        try {
          const r = await api(`/capabilities/${enc(capId)}/connect`, { method: "POST", body: { input } });
          waited(false);
          if (r.status === "needs_input") return code(r);
          invalidateCaps();
          done();
        } catch (err) {
          waited();
          fail(err);
        }
      };
      const read = (fields, input) => {
        for (const f of fields) if (f.input.value !== "") input[f.name] = f.sch.type === "integer" || f.sch.type === "number" ? Number(f.input.value) : f.input.value;
        return input;
      };
      const start = () => {
        const fields = fieldsOf(op.inputSchema);
        const go = h("button", { class: "primary", type: "submit" }, "Continue");
        put(body, h("form", { class: "stack-md", onsubmit: (e) => (e.preventDefault(), send(go, read(fields, {}))) }, h("p", {}, secret.description), fields.map((f) => f.el), sheetActions(h("button", { type: "button", onclick: () => close(false) }, "Not now"), go)));
        (fields[0]?.input ?? go).focus();
      };
      const code = (r) => {
        const fields = fieldsOf(r.inputSchema);
        const go = h("button", { class: "primary", type: "submit" }, "Continue");
        const steps = secret.steps?.length ? secret.steps : [];
        put(
          body,
          h(
            "form",
            { class: "stack-md", onsubmit: (e) => (e.preventDefault(), send(go, read(fields, r.state ? { state: r.state } : {}))) },
            steps.length > 0 && h("ol", { class: "numbered-steps" }, secretStepItems(steps, { code: r.code, link: r.link })),
            !steps.length && r.code && signInCode(r.code),
            r.message && h("div", { class: "notice", role: "status" }, h("span", {}, r.message)),
            fields.map((f) => f.el),
            sheetActions(h("button", { type: "button", onclick: start }, "Back"), go),
          ),
        );
        go.focus();
      };
      const done = () =>
        put(
          body,
          h("div", { class: "signed-in" }, h("span", { class: "check-mark", "aria-hidden": "true" }, "✓"), h("div", { class: "col" }, h("span", { class: "strong" }, `Signed in to ${c.name}`), secret.afterSave && h("span", { class: "small muted" }, secret.afterSave))),
          sheetActions(h("button", { class: "primary", onclick: () => close(true) }, "Done")),
        );
      start();
      return [head, body];
    },
    { width: 440 },
  ).then(Boolean);
}
