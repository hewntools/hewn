// SPDX-License-Identifier: AGPL-3.0-or-later
// Activity: All · Builds · Calls · Access.
import { actorLabel, ago, api, callerOf, appIcon, builderLabel, capRef, caps, clock, dayLabel, empty, enc, fail, h, kindTag, menuFrom, setWallpaper, skeleton, tintOf, verChip, rememberSchedules, cadenceWords, opWords, runsWhen, updateFailTitle, deletedApp } from "../kit.js";
import { scopeSentence } from "./agents.js";
import { changeLine } from "./brief.js";
import { askedBy, buildModelWords, chargeWords, kindWord, LIVE_BUILD, milestones, mmss, retryable, unresolvedFailures, waitingPill } from "./build.js";
import { go, goAfter, hues, onLeave, page, put, stillHere } from "./frame.js";
import { PROVIDERS, usd } from "./models.js";

export { activityPage, activityRow, byDay, groupItems };

// ---------- C3 / H1: Activity (All · Builds · Calls · Access) ----------

/** Consecutive calls by the same agent to the same tool collapse into one row. */
function groupItems(items) {
  const out = [];
  for (const i of items) {
    const prev = out.at(-1);
    // A model call belongs to the tool call logged just above it (same tool and caller).
    if (i.kind === "model" && prev?.kind === "calls" && prev.actor === i.actor && prev.capabilityId === i.capabilityId) {
      (prev.models ??= []).push(i);
      continue;
    }
    if (i.kind === "call" && prev?.kind === "calls" && prev.actor === i.actor && prev.capabilityId === i.capabilityId && dayLabel(prev.items[0].at) === dayLabel(i.at)) prev.items.push(i);
    else if (i.kind === "call") out.push({ kind: "calls", actor: i.actor, capabilityId: i.capabilityId, ...(i.name ? { name: i.name } : {}), ...(i.icon ? { icon: i.icon } : {}), at: i.at, items: [i] });
    else if (i.kind === "model" && prev?.kind === "models" && prev.capabilityId === i.capabilityId && dayLabel(prev.items[0].at) === dayLabel(i.at)) prev.items.push(i);
    else if (i.kind === "model") out.push({ kind: "models", actor: i.actor, capabilityId: i.capabilityId, ...(i.name ? { name: i.name } : {}), ...(i.icon ? { icon: i.icon } : {}), at: i.at, items: [i] });
    else out.push(i);
  }
  return out;
}

/** Items as Activity lists them: grouped, under each day's label. */
function byDay(items, all, showCap) {
  const days = new Map();
  for (const g of groupItems(items)) {
    const d = dayLabel(g.at);
    if (!days.has(d)) days.set(d, []);
    days.get(d).push(g);
  }
  return [...days].flatMap(([d, gs]) => [h("div", { class: "eyebrow" }, d), h("ul", { class: "list activity" }, gs.map((g) => activityRow(g, all, showCap)))]);
}

/** What an opened row shows, under it. */
const TIER_NAMES = ["light", "standard", "strong", "max"];
/** A pinned model in a grant ("anthropic/claude-sonnet-5-5") by its name: "Claude Sonnet 5.5"; another as its id without the provider. */
const modelName = (id) => {
  const m = id.split("/").pop();
  const c = /^claude-([a-z]+)-(\d+)-(\d+)/.exec(m);
  return c ? `Claude ${c[1][0].toUpperCase()}${c[1].slice(1)} ${c[2]}.${c[3]}` : m;
};
/** An install or an update from Official Apps, a file or a link, as Versions says it, with its chip: "Installed from Official Apps" v3 (#731). */
const installedWords = (g, c) => [`${g.buildKind === "modify" ? "Updated" : "Installed"} ${g.installed}`, verChip(g.version, { of: c })];
const rowDetail = (items) => h("div", { class: "row-detail", hidden: true }, items);

/** A time inside an opened row, only where it isn't the row's own (another minute or day). */
const otherTime = (at, rowAt) => (clock(at) === clock(rowAt) && dayLabel(at) === dayLabel(rowAt) ? null : h("span", { class: "mono faint small" }, clock(at)));

/**
 * What model calls cost, as the app's model card says it (#1015): in dollars, or on a hosted Hewn in the host's unit
 * ("0.4 Credits", `charge` on each call, rounded as the card rounds). A hosted call with no charge kept (`hosted`, made
 * before Hewn kept them) says nothing, never "$0".
 */
const costWords = (calls) => {
  const units = new Map();
  for (const x of calls) if (x.charge) units.set(x.charge.unit, (units.get(x.charge.unit) ?? 0) + x.charge.amount);
  // A sum under 0.01 isn't rounded to "0": it says so.
  if (units.size) return [...units].map(([unit, n]) => (n > 0 && n < 0.005 ? `under 0.01 ${unit}` : `${Math.round(n * 100) / 100} ${unit}`)).join(", ");
  return calls.some((x) => x.hosted) ? "" : usd(calls.reduce((n, x) => n + x.costUsd, 0));
};

/** A failed build in words, saying it once: "Build failed: a test didn't pass", or "The build didn't pass" as it is. */
/** A failed build in words: an update's failure names its app by glyph and name (updateFailTitle). */
const buildFailed = (why, all, own) => (!why ? "Build failed: see log" : /^The build /.test(why) ? why : ["Build failed: ", updateFailTitle(why, all, own)]);

/** An app and one of its operations, as the rest of Activity names them: "◇ Set Counter: Reset". */
// The app and its operation side by side, so a long app name gives way (its icon stays) and the operation stays whole.
const appOp = (ref, op = "") => (ref ? [ref, op && h("span", { class: "app-op" }, `: ${opWords(op)}`)] : opWords(op));

/** A line in an opened row: a name and whether it failed, more after them, then its time (where it isn't the row's) and its figure, under the row's time. */
const detailLine = ({ name, mono = false, failed, more, at, rowAt, figure }) =>
  h("div", { class: "row-detail-head" }, name && h("span", { class: mono ? "mono small" : "small" }, name), failed && h("span", { class: "small detail-failed" }, "failed"), more, h("span", { class: "grow" }), otherTime(at, rowAt), h("span", { class: "mono faint small" }, figure));

/** Why a call failed, without what the row already says ("operation_failed: whoami@1 failed: "). */
const failure = (c) => c.outcome.replace(/^ERROR [a-z_]+: /, "").replace(new RegExp(`^${c.operation.split("@")[0]}(@\\d+)? (failed: )?`), "");

/** Whether opening a call shows more than its row: an error, lines, the tools it went through. */
const hasDetail = (c) => c.outcome !== "ok" || c.lineCount > 0 || c.via?.length > 0;

/** One call in an opened row; `load` reads what its code printed ("! " lines in the log's warning colour). */
function callDetail(c, rowAt, alone) {
  const failed = c.outcome !== "ok";
  const pre = c.lineCount ? h("pre", { class: "log short", hidden: true }) : null;
  const why = failed && h("span", { class: "sub row-detail-error" }, failure(c));
  const via = c.via?.length > 0 && h("span", { class: "faint small" }, `via ${c.via.join(" → ")}`);
  // The row's only call: its name and status are the row's, so its line starts with why it failed.
  const line = alone ? detailLine({ more: [why, via], at: c.at, rowAt, figure: `${c.ms}ms` }) : [detailLine({ name: opWords(c.operation), failed, more: via, at: c.at, rowAt, figure: `${c.ms}ms` }), why];
  const el = h("div", { class: "row-detail-item" }, line, pre);
  const show = (...lines) => (put(pre, ...lines), (pre.hidden = false));
  const load = pre && (() => api(`/capabilities/${enc(c.capabilityId)}/calls/${c.logId}`).then((e) => show(...e.lines.map((l) => h("span", { class: l.startsWith("! ") ? "warn" : "" }, `${l}\n`))), () => show("This call is no longer in the log.")));
  return { el, load };
}

function activityRow(g, all, showCap) {
  const who = actorLabel(g.actor, all);
  // An app deleted since, or the one a delete line was about: named as it was then, from the row (#822).
  // A deleted app by the name it had (`g.name`), with its own glyph from the deleted list when that list still has it.
  const gone = g.name && deletedApp(g.capabilityId);
  // One no version here draws (a failed first install, an Official App deleted for good) comes with its tile, `icon` (#1015).
  const ref = showCap && g.capabilityId ? capRef(g.name ? { ...(gone?.id === g.capabilityId ? gone : {}), id: g.capabilityId, name: g.name, ...(g.icon ? { icon: g.icon } : {}) } : all.get(g.capabilityId), g.capabilityId) : null;
  // Another app the row names by its id: installed, else deleted (capRef finds it), else deleted for good, by the name and
  // tile the row came with (`apps`, #1015).
  const other = (id) => all.get(id) ?? (g.apps?.[id] ? { id, name: g.apps[id].name ?? id, ...(g.apps[id].icon ? { icon: g.apps[id].icon } : {}) } : undefined);
  const on = (...parts) => h("span", { class: "row tight wrap" }, parts.flat(Infinity).filter(Boolean).map((p) => (typeof p === "string" ? h("span", {}, p) : p)));
  // One flowing sentence on Activity, an app's glyph and name kept together in it, which wraps as text does on a phone
  // (#653). The parts are spaced as words, and are still a row's parts for the Inbox's Recent, which keeps it on one line.
  const say = (...parts) =>
    h("span", { class: "row tight wrap says" }, parts.flat(Infinity).filter(Boolean).flatMap((p, n) => [n ? " " : null, typeof p === "string" ? h("span", {}, p) : p].filter(Boolean)));
  let dot = "";
  let text;
  let expand = null;
  /** Runs the first time the row opens. */
  let onOpen = null;
  if (g.kind === "calls") {
    const errors = g.items.filter((c) => c.outcome !== "ok");
    const spent = costWords(g.models ?? []);
    const modelNote = g.models?.length && spent ? h("span", { class: "faint" }, `model ${spent}`) : "";
    if (g.items.length === 1) {
      const c = g.items[0];
      dot = c.outcome === "ok" ? "ok" : "danger";
      text = on(appOp(ref, c.operation), c.outcome === "ok" ? "" : /timed? ?out/i.test(c.outcome) ? "timed out" : "failed", c.lineCount ? h("span", { class: "faint" }, `${c.lineCount} ${c.lineCount === 1 ? "line" : "lines"}`) : "", modelNote);
    } else {
      dot = errors.length === g.items.length ? "danger" : errors.length ? "warn" : "ok";
      text = on(`${who} made ${g.items.length} calls${ref ? " to" : ""}`, ref, errors.length ? h("span", { class: "faint" }, `${errors.length} failed`) : "", modelNote);
    }
    // The row opens to each call: why it failed, how long it took and what its code printed (read when the row first
    // opens). A lone call that went fine and printed nothing has nothing more to show.
    if (g.items.length > 1 || hasDetail(g.items[0])) {
      const calls = g.items.map((c) => callDetail(c, g.at, g.items.length === 1));
      expand = rowDetail(calls.map((c) => c.el));
      onOpen = () => calls.forEach((c) => c.load?.());
    }
  } else if (g.kind === "models") {
    const failed = g.items.filter((x) => x.outcome === "failed");
    const cost = costWords(g.items);
    const model = (x) => x.model.replace(/^[a-z]+\//, "");
    const tokens = (x) => `${x.inputTokens.toLocaleString()} in, ${x.outputTokens.toLocaleString()} out`;
    dot = failed.length === g.items.length ? "danger" : failed.length ? "warn" : "";
    if (g.items.length === 1) {
      const x = g.items[0];
      text = on("Model", h("span", { class: "mono" }, model(x)), x.outcome === "failed" ? h("span", { class: "faint" }, `failed: ${x.error ?? ""}`) : h("span", { class: "faint" }, tokens(x)), cost && h("span", { class: "faint" }, cost), ref);
    } else {
      text = on(`${g.items.length} model calls`, cost && h("span", { class: "faint" }, cost), failed.length ? h("span", { class: "faint" }, `${failed.length} failed`) : "", ref);
      expand = rowDetail(g.items.map((x) => h("div", { class: "row-detail-item" }, detailLine({ name: model(x), mono: true, failed: x.outcome === "failed", at: x.at, rowAt: g.at, figure: costWords([x]) }), h("span", { class: "sub" }, x.outcome === "failed" ? (x.error ?? "") : tokens(x)))));
    }
  } else if (g.kind === "build") {
    const what = g.buildKind === "create" ? "Built" : "Changed to";
    // What it ran on: "Fable, high effort" (the model the builder reported, once it did).
    // With Runs on set to the key (Settings › AI): what it ran on, the owner's Anthropic key, else the builder's sign-in.
    const account = g.buildModel?.ranOn === "key" ? "on your Anthropic secret" : g.buildModel?.ranOn === "sign-in" ? "on your sign-in" : "";
    const ran = [buildModelWords({ model: g.buildModel }), account, chargeWords(g.charge)].filter(Boolean).join(", ");
    if (g.outcome === "promoted") text = on(g.installed ? installedWords(g, all.get(g.capabilityId)) : [what, verChip(g.version, { of: all.get(g.capabilityId) })], ref, g.submittedBy ? h("span", { class: "faint" }, `submitted by ${actorLabel(g.submittedBy)}`) : ran && h("span", { class: "faint" }, ran));
    else if (g.outcome === "review") (dot = "warn"), (text = on(g.submittedBy ? `Submitted by ${actorLabel(g.submittedBy)}: waits for you` : "Waits for your approval", ref));
    else if (g.outcome === "failed" && g.failure?.paused) (dot = "warn"), (text = on("Build paused", ref, g.charge && h("span", { class: "faint" }, chargeWords(g.charge))));
    else if (g.outcome === "failed") (dot = g.discarded ? "" : "danger"), (text = on(h("span", { class: "gives" }, buildFailed(g.reason || g.failure?.title, all, all.get(g.capabilityId))), ref, g.discarded && h("span", { class: "faint" }, "discarded"), g.charge && h("span", { class: "faint" }, chargeWords(g.charge))));
    else if (g.outcome === "cancelled") text = on("Build cancelled", ref);
    else (dot = "live"), (text = on("Building…", ref));
  } else if (g.kind === "lifecycle") {
    // Schedule details read "created <id>: op@1 daily 07:00" / "paused <id> after 3 failures": drop the id.
    const sm = /^(\w+) [\w-]+:? ?(.*)$/.exec(g.detail ?? "");
    // The operation and the cadence in words, as the browser writes a time: "for Fetch tonight daily at 6:00 PM" (#653).
    const said = (rest) => {
      const m = /^([\w-]+)(?:@\d+)? ?(.*)$/.exec(rest);
      return m ? [opWords(m[1]), m[2] && runsWhen(m[2])].filter(Boolean).join(" ") : rest;
    };
    // One that paused itself says why in words of its own ("after 3 failures"), not an operation and a cadence.
    const schedule = !sm ? "Schedule" : /^after /.test(sm[2]) ? `Schedule ${sm[1]} ${sm[2]}` : `Schedule ${sm[1]}${sm[2] ? ` for ${said(sm[2])}` : ""}`;
    // A stall's details read "spin@1", or "list_runs@1 — waiting on a fetch": what of the tool was there, and what it was doing.
    const [stallOp, stallState] = (g.detail ?? "").split(" — ");
    const op = opWords(stallOp);
    // Sample data that stopped part way: "Sample data stopped after 2 of 5 calls", why behind the fold.
    const [sampleWords, ...sampleWhy] = (g.detail ?? "").split("\n");
    if (g.outcome === "sample" && sampleWhy.length) expand = rowDetail(sampleWhy.map((t) => h("div", { class: "row-detail-item" }, t)));
    const words = { delete: "Deleted", restore: "Restored", purge: "Permanently deleted", rollback: `Rolled back ${g.detail}`, schedule, "start-over": "Started over: data emptied", sample: sampleWords, share: typeof g.shared === "number" ? h("span", {}, "Shared ", verChip(g.shared), (g.detail ?? "").replace(/^v\d+/, "")) : `Shared ${g.detail}`, suspend: `Suspended: ${g.detail}`, resume: "Resumed", stalled: [op, stallState ? `was ${stallState} when the apps stopped responding and were restarted, and the app holding them wasn't found.` : "worked for more than 10 seconds without a pause, so the apps were restarted"], "held-up": [op, `was ${stallState ?? "waiting"} when another app held up the apps, which were restarted, and this app didn't cause it.`], logs: [`${who} read the call log`, Number(g.detail) > 1 && h("span", { class: "faint" }, `${g.detail} times`)], "key-lock": g.detail, "update-undone": g.detail.replace(/^the update failed/, "An update failed") };
    // An update that went back to its backup may have undone calls' writes: worth a look.
    dot = g.outcome === "purge" || g.outcome === "delete" || g.outcome === "start-over" || g.outcome === "update-undone" || (g.outcome === "sample" && sampleWhy.length) ? "warn" : g.outcome === "stalled" || g.outcome === "suspend" ? "danger" : "";
    text = on(words[g.outcome] ?? g.outcome, ref);
  } else if (g.kind === "authority") {
    const subject = actorLabel(g.subject, all);
    // A call that waited: an agent asked for it, else it came from a schedule (callerOf).
    const waited = callerOf({ agentId: g.subject }, all, { words: cadenceWords });
    const words = {
      agent_connected: () => ((dot = "ok"), on(`Connected ${subject}`, g.detail && h("span", { class: "faint" }, g.detail))),
      agent_declined: () => on(`Declined ${g.subject}`),
      agent_revoked: () => ((dot = "warn"), on(`Disconnected ${subject}`)),
      agent_tool: () => on(g.detail === "on" ? `${subject} can use` : `${subject} can no longer use`, ref ?? "this app"),
      agent_scopes: () => on(g.detail ? `${subject} can now ${scopeSentence(g.detail.split(" "))}` : `${subject} has no access now`),
      agent_capabilities: () => {
        if (g.detail === "*") return on(`${subject} sees every app`);
        // One app by name; more as how many, with each named under the row (no run-on list of names).
        const ids = (g.detail ?? "").split(" ").filter(Boolean);
        if (ids.length > 1) expand = rowDetail(ids.map((id) => h("div", { class: "row-detail-item" }, capRef(other(id), id))));
        return on(ids.length > 1 ? `${subject} sees only ${ids.length} apps` : ids.length ? [`${subject} sees only`, capRef(other(ids[0]), ids[0])] : `${subject} sees no apps`);
      },
      agent_approval_mode: () => on(g.detail === "live" ? `Put ${subject} in Auto Mode` : `Put ${subject} on Checking required`),
      secret_set: () => on("Set a secret", ref && ["for", ref]),
      secret_removed: () => ((dot = "warn"), on("Removed a secret", ref && ["for", ref])),
      config_set: () => on("Set", h("span", { class: "mono" }, g.subject), ref),
      build_approved: () => ((dot = "ok"), on(`Approved ${subject}'s change`, ref && ["to", ref])),
      build_rejected: () => on(`Declined ${subject}'s change`, ref && ["to", ref]),
      signed_in: () => ((dot = "ok"), on("Signed in", ref && ["to", ref])),
      // A call that waited (an agent's, or a hitl one from a schedule): named for where it came from, as its sheet named
      // it, not "You".
      destructive_confirmed: () => ((dot = "warn"), waited.agent ? on(`Let ${subject} run`, appOp(ref, g.detail)) : on("Allowed", appOp(ref, g.detail), waited.from)),
      destructive_rejected: () => (waited.agent ? on(`Stopped ${subject} running`, appOp(ref, g.detail)) : on("Stopped", appOp(ref, g.detail), waited.from)),
      models_set: () => {
        const [first, ...tiers] = (g.detail ?? "").split("\n");
        if (tiers.length) expand = rowDetail(tiers.map((t) => h("div", { class: "row-detail-item" }, t)));
        return on("Changed model settings", h("span", { class: "faint" }, first));
      },
      model_key_set: () => on(`Set the ${PROVIDERS[g.subject]?.label ?? g.subject} secret`),
      model_key_removed: () => ((dot = "warn"), on(`Removed the ${PROVIDERS[g.subject]?.label ?? g.subject} secret`)),
      model_budget_80: () => ((dot = "warn"), on(`Model spend passed 80% of ${g.subject === "all" ? "the monthly cap" : "the cap for this app"}`, h("span", { class: "faint" }, g.detail), g.subject !== "all" && ref)),
      passkey_added: () => ((dot = "ok"), on(`Added passkey “${g.subject}”`, h("span", { class: "faint" }, g.detail))),
      passkey_removed: () => ((dot = "warn"), on(`Removed passkey “${g.subject}”`, h("span", { class: "faint" }, g.detail))),
      // The address without its https://, so more of the host shows; the whole address is its title.
      public_url_set: () => on(g.subject === "none" ? "Removed the public address" : "Set the public address", g.subject !== "none" && h("span", { class: "mono", title: g.subject }, g.subject.replace(/^https?:\/\//, ""))),
      model_retired: () => ((dot = "warn"), on(h("span", { class: "mono" }, g.subject), "is no longer available", g.detail && h("span", { class: "faint" }, g.detail), ref)),
    };
    text = (words[g.outcome] ?? (() => on(g.outcome)))();
  } else {
    // What the app may use, in words: "the standard model", "api.example.com", "◇ Other app", "the secret API_TOKEN".
    const [gKind, ...gRest] = g.grant.split(":");
    const gWhat = gRest.join(":");
    const grant =
      gKind === "capability"
        ? // The other app, then which of its operations: "◇ GitHub: List repo issues" (#653).
          [gWhat.split("/")[1]
            ? // In one span, so the row's gap doesn't come before the colon.
              h("span", {}, capRef(other(gWhat.split("/")[0]), gWhat.split("/")[0]), `: ${opWords(gWhat.split("/")[1])}`)
            : capRef(other(gWhat.split("/")[0]), gWhat.split("/")[0])]
        : gKind === "model"
          ? [TIER_NAMES.includes(gWhat) ? `the ${gWhat} model` : modelName(gWhat)]
          : gKind === "secret"
            ? // The secret, not its id: "allowed ◇ GitHub to use the secret" (#653).
              [ref ? "the secret" : "a secret"]
            : gKind === "host"
              ? [h("span", { class: "mono" }, gWhat)]
              : [g.grant];
    const verb = gKind === "host" ? "reach" : "use";
    // Words and the grant's own words in one span, so the row's gap doesn't double a space: "to use the standard model".
    const lead = (words) => (typeof grant[0] === "string" ? [`${words} ${grant[0]}`, ...grant.slice(1)] : [words, ...grant]);
    if (g.outcome === "approve") (dot = "ok"), (text = ref ? say(`${who} allowed`, ref, lead(`to ${verb}`)) : say(lead(`${who} allowed`)));
    else if (g.outcome === "revoke" && g.actor === "platform") text = ref ? say(ref, lead(`no longer ${verb === "reach" ? "reaches" : "uses"}`)) : say(lead("No longer used:"));
    else if (g.outcome === "revoke") text = ref ? say(lead("Took back"), "from", ref) : say(lead("Took back"));
    else if (g.outcome === "decline") text = ref ? say(`${who} said no to`, ref, lead(verb === "reach" ? "reaching" : "using")) : say(lead(`${who} said no to`));
    else (dot = "warn"), (text = say(`${who} asked for access`, ref && ["for", ref]));
  }
  const href = g.kind === "build" ? `#/b/${g.buildId}` : null;
  // What it opens to goes under the row, across it from the text's edge: the dot, who and when stay on the row's line.
  const li = h(
    "li",
    { class: href || expand ? "link" : "", tabindex: href || expand ? 0 : undefined, ...(expand ? { "aria-expanded": "false" } : {}) },
    h("span", { class: `dot ${dot}` }),
    h("div", { class: "grow" }, text),
    h("span", { class: "pill who", title: who }, who),
    h("span", { class: "mono faint small time" }, clock(g.at)),
    expand,
  );
  const act = (e) => {
    // Selecting the row's text isn't a click on it.
    if (e.type === "click" && getSelection()?.toString()) return;
    if (expand && !expand.contains(e.target)) {
      expand.hidden = !expand.hidden;
      li.setAttribute("aria-expanded", String(!expand.hidden));
      if (!expand.hidden && onOpen) onOpen(), (onOpen = null);
    } else if (href) go(href);
  };
  if (href || expand) li.addEventListener("click", act), li.addEventListener("keydown", (e) => e.target === li && (e.key === "Enter" || e.key === " ") && (e.preventDefault(), act(e)));
  return li;
}

const ACTIVITY_VIEWS = [
  ["all", "All", ""],
  ["builds", "Builds", "build"],
  ["calls", "Calls", "call,model"],
  ["access", "Access", "grant,authority"],
];

async function activityPage(q) {
  const here = stillHere();
  page("", 760, skeleton());
  const capability = q.get("app") ?? "";
  const agent = q.get("agent") ?? "";
  const viewKey = ACTIVITY_VIEWS.some(([k]) => k === q.get("view")) ? q.get("view") : "all";
  const [all, agents, schedules] = await Promise.all([caps(true), api("/agents").catch(() => []), api("/schedules").catch(() => [])]);
  rememberSchedules(schedules, cadenceWords);
  if (!here()) return;
  setWallpaper(await hues(capability && all.get(capability) ? [tintOf(all.get(capability))] : []));
  if (!here()) return;
  const setQ = (k, v) => {
    const p = new URLSearchParams({ view: viewKey, app: capability, agent });
    v ? p.set(k, v) : p.delete(k);
    for (const [key, val] of [...p]) if (!val || (key === "view" && val === "all")) p.delete(key);
    go(`#/activity${[...p].length ? `?${p}` : ""}`);
  };
  const capChip = capability
    ? h("button", { class: "chip selected", onclick: () => setQ("app", "") }, appIcon(all.get(capability) ?? { id: capability, name: capability }, { size: 24 }), all.get(capability)?.name ?? capability, h("span", { class: "x", "aria-label": "Clear" }, "×"))
    : h("button", { class: "chip plain" }, "All apps", h("span", { class: "caret" }));
  if (!capability) capChip.addEventListener("click", () => menuFrom(capChip, [...all.values()].filter((c) => c.version).map((c) => [capRef(c), () => setQ("app", c.id)])));
  const agentChip = agent
    ? h("button", { class: "chip plain selected" }, agent === "you" ? "You" : actorLabel(agent, all), h("span", { class: "x", "aria-label": "Clear" }, "×"))
    : h("button", { class: "chip plain" }, "All agents", h("span", { class: "caret" }));
  agentChip.addEventListener("click", () => (agent ? setQ("agent", "") : menuFrom(agentChip, [["You", () => setQ("agent", "you")], ...agents.map((a) => [actorLabel(a.id, all), () => setQ("agent", a.id)])])));
  const seg = h("div", { class: "segmented" }, ACTIVITY_VIEWS.map(([k, label]) => h("button", { "aria-pressed": String(k === viewKey), onclick: () => setQ("view", k === "all" ? "" : k) }, label)));
  const head = [h("div", { class: "row between wrap" }, h("h1", { class: "flush" }, "Activity"), seg), h("div", { class: "row tight" }, capChip, viewKey !== "builds" && agentChip)];

  if (viewKey === "builds") return buildsView(head, capability, all);

  const cardEl = h("div", { class: "card timeline" });
  const more = h("button", { class: "ghost self-center" }, "Show more");
  let items = [];
  const kinds = ACTIVITY_VIEWS.find(([k]) => k === viewKey)[2];
  const load = async (before) => {
    const p = new URLSearchParams({ ...(capability ? { capability } : {}), ...(agent ? { agent } : {}), ...(before ? { before } : {}), ...(kinds ? { kinds } : {}), limit: "120" });
    const r = await api(`/activity?${p}`);
    items = [...items, ...r.items];
    render();
    more.hidden = !r.next;
    more.onclick = () => load(r.next).catch(fail);
  };
  const render = () => {
    if (!items.length) return cardEl.replaceWith(empty("Nothing yet", capability || agent || kinds ? "Nothing matches these filters." : null));
    put(cardEl, ...byDay(items, all, !capability));
  };
  page("", 760, head, cardEl, more);
  more.hidden = true;
  await load();
}

/**
 * H1 Activity › Builds: in progress, failed (and not dealt with), earlier. Real milestones only, no
 * progress bars. Live while something builds.
 */
async function buildsView(head, only, all0) {
  const here = stillHere();
  const load = (poll = false) => Promise.all([api("/builds?n=200&brief=1", { refresh: poll }), caps(true, { poll }).catch(() => all0)]);
  const root = h("div", { class: "card timeline builds" });
  const render = (builds, all) => {
    const list = only ? builds.filter((b) => b.capabilityId === only) : builds;
    const failed = new Set(unresolvedFailures(builds).map((b) => b.buildId));
    const live = list.filter((b) => LIVE_BUILD.has(b.status) || b.status === "review");
    const open = list.filter((b) => failed.has(b.buildId));
    const rest = list.filter((b) => !LIVE_BUILD.has(b.status) && b.status !== "review" && !failed.has(b.buildId));
    const nameOf = (b) => all.get(b.capabilityId)?.name ?? b.request?.name ?? b.capabilityId;
    const sub = (b) => {
      if (b.status === "waiting") return h("span", { class: "sub row tight" }, "Starts once ", b.dependsOn ? h("a", { href: `#/b/${enc(b.dependsOn)}` }, b.queued ? "the change before it" : "the build it needs") : "the build it needs", " is done");
      if (b.status === "review") return h("span", { class: "sub" }, `${actorLabel(b.requestedBy, all)} changed it: it waits for you`);
      if (LIVE_BUILD.has(b.status)) return h("span", { class: "sub row tight" }, askedBy(b) && h("span", { class: "faint" }, `${askedBy(b)} for it, on your ${builderLabel(b.builder)}`), milestones(b));
      const first = changeLine(String(b.request?.request || b.request?.purpose || ""));
      return h("span", { class: "sub clip-1" }, (b.status === "failed" && b.failure?.title && updateFailTitle(b.failure.title, all, all.get(b.capabilityId))) || (first.length > 140 ? `${first.slice(0, 140)}…` : first) || (b.kind === "widgets" ? "Suggested by the builder" : " "));
    };
    // A paused build's Continue spends more of the host's allowance: it's chosen on the build page, next to the host's note (as from the Inbox and Info).
    const right = (b) =>
      b.status === "promoted"
        ? b.resultVersion ? verChip(b.resultVersion, { of: all.get(b.capabilityId) }) : kindTag("done", "ok")
        : b.status === "failed"
          ? b.discardedAt
            ? kindTag("discarded")
            : failed.has(b.buildId) && retryable(b)
            ? b.failure?.paused
              ? h("a", { class: "btn sm", href: `#/b/${enc(b.buildId)}`, onclick: (e) => e.stopPropagation() }, "Continue…")
              : h("button", { class: "sm", onclick: (e) => { e.stopPropagation(); const goOn = goAfter(); api(`/builds/${enc(b.buildId)}/retry`, { method: "POST" }).then((n) => goOn(`#/b/${n.buildId}`), fail); } }, "Retry")
            : b.failure?.paused
              ? kindTag("paused", "warn")
              : kindTag("failed", "danger")
          : b.status === "review"
            ? h("span", { class: "pill warn with-dot" }, "needs you")
            : b.status === "waiting"
              ? waitingPill(b)
              : LIVE_BUILD.has(b.status)
                ? h("span", { class: "mono faint small" }, b.progress ? mmss(b.progress.elapsedSeconds * 1000) : "")
                : kindTag(b.status);
    const row = (b) => {
      const c = all.get(b.capabilityId) ?? { id: b.capabilityId, name: nameOf(b), ...(b.icon ? { icon: b.icon } : {}) };
      const lit = b.step?.step === "tests" && b.tests?.total ? b.tests.passed / b.tests.total : 0;
      return h(
        "li",
        { class: "link build-row", tabindex: 0, onclick: () => go(`#/b/${enc(b.buildId)}`), onkeydown: (e) => e.key === "Enter" && go(`#/b/${enc(b.buildId)}`) },
        appIcon(c, { size: 36, ...(LIVE_BUILD.has(b.status) ? { progress: lit, waiting: !lit } : {}), badge: failed.has(b.buildId) ? (b.failure?.paused ? "warn" : "danger") : null }),
        h("div", { class: "grow" }, h("span", {}, nameOf(b), " ", h("span", { class: "faint" }, kindWord(b))), sub(b)),
        h("span", { class: "small faint" }, LIVE_BUILD.has(b.status) ? "" : ago(b.updatedAt ?? b.createdAt)),
        right(b),
      );
    };
    const section = (title, items) => items.length > 0 && [h("div", { class: "eyebrow" }, title), h("ul", { class: "list" }, items.map(row))];
    put(root, !list.length && h("div", { class: "muted small builds-empty" }, "No builds yet."), section("In progress", live), section("Failed", open), section(open.length || live.length ? "Earlier" : "Recent", rest));
    return live.length > 0;
  };
  const [b0, a0] = await load();
  if (!here()) return;
  page("", 760, head, root);
  let timer;
  const poll = async () => {
    if (!document.body.contains(root)) return;
    const next = await load(true).catch(() => null);
    if (!document.body.contains(root)) return;
    timer = setTimeout(poll, !next || render(...next) ? 2500 : 15000);
  };
  timer = setTimeout(poll, render(b0, a0) ? 2500 : 15000);
  onLeave(() => clearTimeout(timer));
}
