// SPDX-License-Identifier: AGPL-3.0-or-later
// Hewn's Allow (#497): Get started asks Hewn to change some of its own settings, and Hewn's own confirm, over the tool,
// lists each change in Hewn's words. Only Allow sets them; the tool hears "done" or "not-now", never a value.
import { api, capRef, enc, h, modal, sheetActions, sheetHead, toast } from "../kit.js";
import { agentTile, catalogOf } from "./agents.js";
import { brandTile, setSettings } from "./frame.js";

export { allowSheet, readAllowAsk };

/** The areas a tool may ask about, by Hewn's name for each. */
const AREAS = { agents: "how agents work" };
/** What may be set in each area, and the values each takes, in Hewn's words (as Settings and Agents say them). */
const MODES = { wait: "Checking required", live: "Full auto" };
const READING = { always: "Every time", asked: "When I ask" };
const LOOKS = { both: "Critique and craft", critique: "Critique only", craft: "Craft only", off: "Off" };
const ASKABLE = { agents: { approvalMode: ["wait", "live"], codeReading: ["always", "asked"], secondLook: ["both", "critique", "off"] } };
const passesOf = (look) => ({ both: ["critique", "craft"], critique: ["critique"], off: [] })[look];
const lookOf = (passes = ["critique", "craft"]) => {
  const on = new Set(passes);
  return on.has("critique") ? (on.has("craft") ? "both" : "critique") : on.has("craft") ? "craft" : "off";
};

/**
 * What a tool asked for, if it's exactly something Hewn knows: `{ area, set }` with known keys and values and nothing
 * else, at least one setting. Anything else: null (refused).
 */
function readAllowAsk(change) {
  if (!change || typeof change !== "object" || Array.isArray(change)) return null;
  if (Object.keys(change).some((k) => k !== "area" && k !== "set")) return null;
  const askable = Object.hasOwn(ASKABLE, change.area) ? ASKABLE[change.area] : null;
  const set = change.set;
  if (!askable || !set || typeof set !== "object" || Array.isArray(set)) return null;
  const keys = Object.keys(set);
  if (!keys.length || keys.some((k) => !Object.hasOwn(askable, k) || !askable[k].includes(set[k]))) return null;
  return { area: change.area, set: Object.fromEntries(keys.map((k) => [k, set[k]])) };
}

/** Each change the ask would make, as it stands now: what, from, to, and how it's set. Settings already so aren't listed. */
async function changesOf({ set }) {
  const [s, agents] = await Promise.all([api("/settings"), set.approvalMode ? api("/agents") : []]);
  const rows = [];
  for (const a of agents) {
    const from = a.approvalMode ?? "wait";
    if (from !== set.approvalMode) rows.push({ icon: agentTile(catalogOf(a)?.id ?? a.id, a.name, 28), what: a.name, from: MODES[from], to: MODES[set.approvalMode], agent: a.id, approvalMode: set.approvalMode });
  }
  // The agents that connect later (#506): their approval sheet starts from this answer. Unset, a new agent starts as
  // Checking required, so "wait" changes nothing an agent gets: it's kept without a row of its own (rows.quiet), so the
  // sheet still shows the question.
  if (set.approvalMode) {
    const later = s.agentApprovalMode ?? "wait";
    if (later !== set.approvalMode) rows.push({ what: "Agents that connect later", from: MODES[later], to: MODES[set.approvalMode], key: "agentApprovalMode", setting: { agentApprovalMode: set.approvalMode } });
    else if (!s.agentApprovalMode) rows.quiet = { agentApprovalMode: set.approvalMode };
  }
  const reading = s.codeReading ?? "always";
  if (set.codeReading && reading !== set.codeReading) rows.push({ icon: brandTile(28), what: "Reading code", from: READING[reading], to: READING[set.codeReading], key: "codeReading", setting: { codeReading: set.codeReading } });
  const look = lookOf(s.buildPasses);
  if (set.secondLook && look !== set.secondLook) rows.push({ icon: brandTile(28), what: "Second look for new apps", from: LOOKS[look], to: LOOKS[set.secondLook], key: "secondLook", setting: { buildPasses: passesOf(set.secondLook) } });
  return rows;
}

/**
 * Allow: what was recorded for the ask (`rec`, its id and the frame's load) is set once, and only what the confirm
 * listed: the settings by name in one change, then each agent. What was set and what wasn't, with why; `whole` when
 * the confirm itself failed (nothing was set).
 */
async function setRows(rows, rec) {
  const set = [];
  const failed = [];
  const settingRows = rows.filter((r) => r.setting);
  const agentRows = rows.filter((x) => x.agent);
  let out;
  try {
    out = await api(`/allow/${enc(rec.id)}/confirm`, { method: "POST", body: { load: rec.load, settings: settingRows.map((r) => r.key), agents: agentRows.map((r) => r.agent) } });
  } catch (e) {
    return { set, failed: rows.map((r) => [r, e]), whole: e };
  }
  if (out.settings) setSettings(out.settings);
  if (settingRows.length) (out.settingsError ? failed.push(...settingRows.map((r) => [r, out.settingsError])) : set.push(...settingRows));
  for (const r of agentRows) {
    const a = out.agents?.find((x) => x.id === r.agent);
    if (a?.ok) set.push(r);
    else failed.push([r, a ? { status: a.status, message: a.message } : { message: "It wasn't set" }]);
  }
  return { set, failed };
}

const rowLine = (r) => `${r.what}: ${r.to}`;

/** The button in Get started that asks for these changes, as the owner sees it under the report. */
const RETRY = "Set it up";

/**
 * Why the confirm as a whole set nothing, in one sentence: the request was used, ran out or Get started was changed
 * since (all of them "not found"), no answer, or the API's own words. Ends with the retry.
 */
function whyNone(e, c) {
  const again = [" Press ", h("b", {}, RETRY), " again."];
  if (e?.status === 404) return ["This request has expired, was already answered, or ", capRef(c, c.id, { size: 18 }), " was changed since.", ...again];
  if (e instanceof TypeError || e?.status === 0) return ["No answer came back. Check that Hewn is running, then press ", h("b", {}, RETRY), " again."];
  return e?.message ?? String(e);
}

/** Why a change wasn't set, in the owner's words: the agent gone since the confirm opened, no answer, or the API's own words. */
function whyNot(r, e) {
  if (r.agent && e?.status === 404) return `${r.what} isn't connected any more`;
  if (e instanceof TypeError) return "No answer came back. Check that Hewn is running, then try again";
  return e?.message ?? String(e);
}

/** Where the changes that weren't set can be made: links to Settings › AI and to Agents that close the report and go there. `c`: the tool that asked. */
function whereToChange(rows, close, c) {
  const go = (label, href) => h("a", { href, onclick: () => close() }, label);
  // The later agents' choice has no place of its own outside Get started (the only tool Allow answers): only trying again there sets it.
  const places = [rows.some((r) => r.setting && !r.setting.agentApprovalMode) && go("Settings", "#/settings/ai"), rows.some((r) => r.agent) && go("Agents", "#/agents")].filter(Boolean);
  if (!places.length) return ["Press Set it up in ", go(capRef(c, "get-started", { size: 18 }), "#/app/get-started"), " to try again."];
  return [`Change ${rows.length > 1 ? "them" : "it"} in `, ...places.flatMap((p, i) => (i ? [" or ", p] : [p])), "."];
}
const changeList = (rows) =>
  h(
    "ul",
    { class: "allow-list" },
    rows.map((r) => h("li", r.icon ? {} : { class: "no-icon" }, r.icon, h("span", { class: "what" }, r.what), h("span", { class: "chg", "aria-label": `from ${r.from} to ${r.to}` }, h("s", {}, r.from), "→", h("b", {}, r.to)))),
  );

/** One sheet open at a time: a second ask while one is open is refused. */
let open = false;

/**
 * Hewn's Allow for `c` (Get started), at its ask: the changes listed, Not now and Allow. Allow sets exactly those; if
 * some can't be set, Hewn says which were set and which weren't (nothing is tried again by itself). Resolves "done"
 * once all are set (or nothing needed to change), else "not-now".
 */
async function allowSheet(c, ask, rec) {
  if (open) return "refused";
  open = true;
  try {
    const rows = await changesOf(ask);
    // Nothing to list: done, after keeping what changes nothing (the later agents' unset "wait"). The server sets it,
    // from the ask it recorded, as for any Allow.
    if (!rows.length)
      return rows.quiet
        ? api(`/allow/${enc(rec.id)}/confirm`, { method: "POST", body: { load: rec.load, settings: ["agentApprovalMode"], agents: [] } }).then((out) => (out.settings && setSettings(out.settings), out.settingsError ? "not-now" : "done"), () => "not-now")
        : "done";
    const allowed = await modal(
      (close) => [
        sheetHead(brandTile(44), "Allow these changes?", h("span", { class: "allow-from" }, "From ", capRef(c, c.id, { size: 18 }), `, about ${AREAS[ask.area]}`)),
        changeList(rows),
        h("div", { class: "allow-proof" }, h("span", {}, "Suggested by ", capRef(c, c.id, { size: 18 }))),
        sheetActions(h("button", { onclick: () => close(false) }, "Not now"), h("button", { class: "primary", onclick: () => close(true) }, "Allow")),
      ],
      { width: 460, cls: "allow-sheet" },
    );
    if (allowed !== true) return "not-now";
    const { set, failed, whole } = await setRows(rows, rec);
    if (!failed.length) {
      toast(rows.length === 1 ? `${rowLine(rows[0])} is set` : `${rows.length} changes are set`);
      return "done";
    }
    await modal(
      (close) => [
        h("h2", {}, set.length ? "Some changes weren't set" : "The changes weren't set"),
        set.length > 0 && h("div", { class: "stack-xs" }, h("span", { class: "eyebrow" }, "Set"), changeList(set)),
        h("div", { class: "stack-xs" }, h("span", { class: "eyebrow" }, "Not set"), h("ul", { class: "allow-list" }, failed.map(([r, e]) => h("li", r.icon ? {} : { class: "no-icon" }, r.icon, h("span", { class: "what" }, rowLine(r)), !whole && h("span", { class: "chg" }, whyNot(r, e)))))),
        whole && h("p", {}, ...[whyNone(whole, c)].flat()),
        h("p", { class: "small muted" }, ...whereToChange(failed.map(([r]) => r), close, c)),
        sheetActions(h("button", { class: "primary", onclick: () => close() }, "OK")),
      ],
      { width: 460, cls: "allow-sheet" },
    );
    return "not-now";
  } finally {
    open = false;
  }
}
