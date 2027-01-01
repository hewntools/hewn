// SPDX-License-Identifier: AGPL-3.0-or-later
// A tool's Info page (W1–W3: everything on the page), and a connection's page.
import { ago, api, appIcon, buttonWaits, cadenceWords, capRef, caps, chip, confirmDialog, enc, fail, failFold, h, invalidateCaps, dependencyButton, dependencyRef, goneWords, kindTag, modal, notReadyLine, opDescription, opWords, rememberSchedules, requiredGrants, runFailure, setWallpaper, sheetActions, sheetHead, skeleton, summaryOf, tintOf, toast, verChip } from "../kit.js";
import { healthWords } from "./accounts.js";
import { byDay } from "./activity.js";
import { agentTile, catalogOf } from "./agents.js";
import { retryable } from "./build.js";
import { backBar, go, goAfter, hues, onLeave, put, routeAgain, sandboxNotice, stillHere, view } from "./frame.js";
import { keySheet } from "./connect-service.js";
import { grantsSheet, grantText, kindPill, opSummary, reachText, secretLabel, settingExample, siteWords, settingLabel, signInDialog, signInNames, TIERS } from "./grants.js";
import { offerUpdatesAgain, updatesSheet, updateTool } from "./hub.js";
import { firstNotice, toolNames, toolRef } from "./install.js";
import { buildingLabel } from "./home.js";
import { plural } from "./intake.js";
import { modelPicker, titleCase } from "./models.js";
import { addScheduleSheet, scheduleRow } from "./schedules.js";
import { changeHref, download, fixSuspended, inlineRename, openCapability, openChange, resumeSuspended, suspendedText, toolActions } from "./tool-actions.js";
import { modelSpend, ownCap, quickBuild, quickModelChange, saveOwnCap, toolModelSheet } from "./tool-model.js";
import { runnableOps, sidePill } from "./tool.js";
import { pollInbox } from "./inbox.js";
import { route } from "./router.js";
import { shareButton } from "./share.js";
import { madeBy, versionRow } from "./versions.js";
import { addWidgetSheet, sizeShape, sizeShapes, sizesOf, widgetPreview } from "./widgets.js";

export { infoPage };

/**
 * Why an app's model can't run, as Info says it, from the model settings (`GET /api/models`): no model for its tier, or
 * no secret for the provider it uses. Null for any other reason.
 */
function modelMissingLine(m, req) {
  if (!m || m.host || !req) return null;
  // The provider the app uses: the one its pinned model names, else the one Settings picked for the tiers. One pinned to a
  // provider Hewn doesn't know keeps the longer text.
  const id = req.model ? req.model.split("/")[0] : m.provider;
  const prov = m.providers?.find((p) => p.id === id);
  if (!prov) return req.model ? null : "No model provider is set up yet.";
  if (!req.model && req.tier && !prov.tiers?.[req.tier]) return `No ${prov.label} model is set for the ${req.tier} tier.`;
  if (!prov.keySet) return `No ${prov.label} secret is set yet.`;
  return null;
}

/** The calls the Info page shows; the rest are in Activity. */
const CALLS_SHOWN = 10;

// ---------- W1–W3 Info / I2 connection page ----------

/** Text with the owner's tool names rendered as cap-refs. */
function richText(text, all, self) {
  const others = [...all.values()].filter((c) => c.id !== self && c.name.length > 2).sort((a, b) => b.name.length - a.name.length);
  if (!others.length || !text) return [text];
  const re = new RegExp(`(${others.map((c) => c.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "g");
  // A name and the punctuation mark right after it stay on one line: no line starts with a comma.
  const parts = text.split(re);
  return parts.map((part, i) => {
    const c = others.find((x) => x.name === part);
    if (!c) return i > 0 && others.some((x) => x.name === parts[i - 1]) ? part.replace(/^[.,;:!?)”’…]+/, "") : part;
    return capRef(c, c.id, { after: /^[.,;:!?)”’…]+/.exec(parts[i + 1] ?? "")?.[0] ?? "" });
  });
}

/** Operations shown before Show all. */
const OPS_SHOWN = 5;
// A site from a setting that names none yet ("host:config:NAME", its host null: unset, or a value that names no site):
// an Allow would cover no site, so the row has no Deny or Allow until the address is set (Grants.unnamedSite). It says
// so, with Set…, which opens the setup sheet, where the address and its Allow are one step. The dot is on the setting's
// box or row, and on the site's row only when neither shows one (a connection's box holding a value that names no site).
const unnamedSite = (i) => i.kind === "host" && i.grant.startsWith("host:config:") && !i.approved && !i.host;
const UNNAMED_SITE = "No site address is set yet.";

/**
 * #1014 What the owner typed into a box on Info (a setting of a connection, an app's Monthly cap) and hasn't saved, and
 * a save of it that failed, kept across the page's draws: every action that ends by drawing the page again (Allow, a
 * sheet closed, another box saved) puts them back in the box drawn anew, with its "Couldn't save" until the next try.
 * Kept by app and box, as `{ value, failed }` (`failed`: the error line shown, or null). A box takes its entry out once
 * what's in it is saved, or typed back to what's stored; the owner going to another address takes them all out (a
 * draw of the same page has no hashchange). `live` is the box on screen now: a save that ends after the page was drawn
 * again says "Couldn't save" on that one.
 */
const typed = new Map();
/**
 * The kept box the owner is in, with its caret: `{ key, start, end }`. A draw takes the box off the page before the
 * new one is made, with no blur, so this is how the new one knows to take the focus back. A blur while the box is still
 * on the page (the owner went elsewhere) clears it.
 */
let typedFocus = null;
/** Each move to another address counts: a box saved on leaving knows the owner left, even once they are back (keepTyped). */
let visits = 0;
/**
 * The toast of a box whose save failed after the page had gone, by the box's key: one per box. A later failure of the
 * same box takes its place, and a save of the box that goes through takes it away, or its Try again would put back an
 * older value.
 */
const lostSaves = new Map();
addEventListener("hashchange", () => (typed.clear(), (typedFocus = null), visits++));
const typedKey = (id, box) => `${id}\n${box}`;
/**
 * A box on Info that keeps what's typed in it across the page's draws (above). `stored` is the value it was drawn with,
 * `fail(line, retry)` and `clear()` draw and take away its "Couldn't save". Returns the entry's handlers for the box's
 * own save: `saved()` once what's in it is stored (or was already), `failed(line)` when the save didn't go through.
 * `gone` is for a box saved on leaving it (`left`): `{ thing, retry }`, the box's name as a toast says it ("Monthly cap
 * for ◎ Notes") and the save to try again. A save that fails after the page has gone says so in a toast (#1021).
 */
function keepTyped(key, input, stored, fail, gone) {
  const kept = typed.get(key);
  // Put back only what differs from what's stored now (it may have been saved meanwhile) or couldn't save.
  const restored = !!kept && (kept.value !== stored || !!kept.failed);
  if (restored) {
    input.value = kept.value;
    kept.fail = fail;
    if (kept.failed) fail(kept.failed);
    // The box the owner was typing in keeps the focus and the caret, once the page is on screen, unless the focus went
    // somewhere else meanwhile.
    const was = typedFocus?.key === key ? typedFocus : null;
    // The page may be held back a moment before it's shown (a part still loading, frame.js view()): a few frames.
    // A click or a key meanwhile is the owner somewhere else: the box doesn't take the focus then.
    if (was) {
      let frames = 30;
      let moved = false;
      const away = () => (moved = true);
      const done = () => (removeEventListener("pointerdown", away, true), removeEventListener("keydown", away, true));
      addEventListener("pointerdown", away, true);
      addEventListener("keydown", away, true);
      const take = () => {
        if (moved) return done();
        if (!input.isConnected) return --frames > 0 ? requestAnimationFrame(take) : done();
        done();
        const now = document.activeElement;
        if (now && now !== document.body && now.isConnected) return;
        input.focus();
        if (was.start !== null) input.setSelectionRange(was.start, was.end);
      };
      requestAnimationFrame(take);
    }
  } else typed.delete(key);
  input.dataset.typed = key;
  const at = location.hash;
  const visit = visits;
  // Saved on leaving, and the owner has gone to another address since (Back with the box still focused, or Back right
  // after Enter, while the page is still on screen): the box isn't there to say how the save went, also once the owner
  // is back on the page (a box drawn anew there isn't this one).
  const away = () => !!gone && visits !== visit;
  // A save sent again from the toast's Try again: one that goes through says so.
  let retried = false;
  const caret = () => (typedFocus = { key, start: input.selectionStart, end: input.selectionEnd });
  for (const e of ["focus", "input", "keyup", "mouseup", "select"]) input.addEventListener(e, caret);
  // A box taken off the page fires its blur as it goes: whether it's still on the page is known once it's gone.
  input.addEventListener("blur", () => queueMicrotask(() => input.isConnected && typedFocus?.key === key && (typedFocus = null)));
  input.addEventListener("input", () => typed.set(key, { value: input.value, failed: typed.get(key)?.failed ?? null, fail }));
  return {
    // Put back from an earlier draw: leaving the box saves it, as a change to it would.
    restored,
    // `save` as a handler for the box's change and blur. A draw takes the box off the page with both, and with what's
    // half typed: that isn't the owner leaving it, so nothing is saved, and the box drawn anew has the text. Going to
    // another page (Back, with the box still focused) is leaving it, and saves it. Which one it was is known once the box
    // has gone.
    left: (save) => () => queueMicrotask(() => (input.isConnected || location.hash !== at) && save()),
    // A try starts: the "Couldn't save" from before isn't kept any longer.
    // One from the toast, after the owner left, doesn't touch the entry of a box drawn since under the same key.
    trying: () => !away() && typed.has(key) && typed.set(key, { ...typed.get(key), failed: null }),
    // What's in the box now; `v` is stored. One typed since (in this box, or in the box drawn since) stays kept.
    // A try from the toast that goes through says so, and the page is drawn again if the owner is back on it: its box
    // was drawn with what was stored before.
    saved: (v) => {
      lostSaves.get(key)?.remove();
      lostSaves.delete(key);
      if (away()) return void (retried && ((retried = false), toast([...gone.thing(), " is saved."]), location.hash === at && go(at)));
      if (typed.get(key)?.value === v) typed.delete(key);
    },
    // Nothing of it to keep: the box shows what's stored again.
    drop: () => !away() && typed.delete(key),
    // The box on screen says it: this one, or the one drawn since, with what's in that one. Once the owner has left the
    // page, no box is on screen: a toast says it, with Try again, which sends what was typed again. It stays until it's
    // closed, since what was typed isn't kept anywhere else. `why` is the server's reason, folded under Why.
    failed: (line, why) => {
      if (away()) {
        retried = false;
        lostSaves.get(key)?.remove();
        return void lostSaves.set(key, toast(failFold([...gone.thing(), " wasn't saved."], why), { dot: "danger", ms: Infinity, dismiss: true, action: ["Try again", () => ((retried = true), gone.retry())] }));
      }
      const k = typed.get(key) ?? { value: input.value, fail };
      typed.set(key, { ...k, failed: line });
      k.fail(line);
    },
  };
}

/** Whose box a toast names, once the page has gone: an app as itself, a connection as "the ◎ Telegram connection". */
const ownerOf = (cap, id) => (cap.kind === "connection" ? ["the ", capRef(cap, id), " connection"] : [capRef(cap, id)]);

/** #731 Where a fork started, in the words Hewn uses for a source: "from Official App", "from a file", "from example.com". */
const forkedFromWords = (f) => (f.from === "hub" ? "from Official App" : f.from === "link" ? `from ${f.host ?? "a link"}` : "from a file");

/** A tool's status as pills: needs you, building or a failed build, the version, what built it, when. */
function statusPills(c, cap, all) {
  const latest = cap.versions[0];
  return h(
    "div",
    { class: "row tight wrap" },
    c.building
      ? h("a", { class: "pill accent with-dot", href: `#/b/${enc(c.building.buildId)}` }, buildingLabel(c.building).toLowerCase())
      : c.lastBuild?.paused
        ? h("a", { class: "pill warn with-dot", href: `#/b/${enc(c.lastBuild.buildId)}` }, "build paused")
        : c.lastBuild?.status === "failed"
        ? h("a", { class: "pill danger with-dot", href: `#/b/${enc(c.lastBuild.buildId)}` }, "build failed")
        : cap.status.ready
          ? h("span", { class: "pill ok with-dot" }, "ready")
          : c.saidNo
            ? h("span", { class: "pill with-dot" }, "not allowed")
            : h("span", { class: "pill warn with-dot" }, "needs you"),
    // An Official App unchanged since: Official and its Official number, the one Official Apps give it (#672). A fork
    // (the owner changed an installed app, #731): its own number, then where it was forked from and the number it came
    // with ("Forked from Official App [v4]", "Forked from a file [v3]", "Forked from example.com [v3]"), in place of
    // Official or the origin pill. Forked names the app, so its tag is the top bar's alone (the steward, #784). Any
    // other: its number, and its origin pill below.
    cap.forkedFrom
      ? [verChip(cap.shown ?? c.version), h("span", { class: "row tight" }, `Forked ${forkedFromWords(cap.forkedFrom)} `, verChip(cap.forkedFrom.version))]
      : cap.official
        ? [h("span", { class: "pill accent" }, "Official"), verChip(cap.official)]
        : latest && verChip(cap.shown ?? c.version ?? latest.version),
    // An install from a file says so once, in the origin pill.
    latest && !(latest.builder === "bundle" && cap.source) && h("span", { class: "pill" }, madeBy(latest, all).replace(/ You$/, " you")),
    latest && h("span", { class: "pill" }, ago(latest.createdAt)),
    // T4 Where it came from, when it was installed from outside (Hewn's words): Info only, Home stays clean.
    // The name the file gave, as a record: no glyph (data-bare-name).
    !cap.official && !cap.forkedFrom && cap.origin && h("span", { class: "pill accent", "data-bare-name": "" }, cap.origin),
  );
}

/** U2 Start over: the Confirm pattern with the id typed, as purge, and no line under the title (option A, the owner on round 2); replays the sample data when asked. */
function startOverDialog(c, hasSample) {
  return modal(
    (close) => {
      const typed = h("input", { type: "text", autocomplete: "off", placeholder: c.id, "aria-label": `Type ${c.id} to confirm` });
      const replay = h("input", { type: "checkbox" });
      const go = h("button", { class: "danger", disabled: true }, "Delete the data");
      typed.addEventListener("input", () => (go.disabled = typed.value.trim() !== c.id));
      go.addEventListener("click", async () => {
        go.disabled = true;
        try {
          const r = await api(`/capabilities/${enc(c.id)}/start-over`, { method: "POST", body: { confirm: typed.value.trim(), sample: hasSample && replay.checked } });
          // The sample data that stopped is the builder's to fix: the toast says what happened, and the operation and its error
          // go into the Change box when the owner asks (the steward on round 2). No backup named: nothing shows or restores it.
          const failed = r.sample?.failed;
          if (failed) toast(`You started ${c.name} over without the sample data.`, { dot: "warn", action: ["Ask builder to fix", () => openChange(c, { m: `The sample data stopped at ${failed.operation}:\n${failed.error}\n\nFix it so the sample data goes in.` })], ms: 10_000 });
          else toast(r.sample ? `You started ${c.name} over with the sample data.` : `You started ${c.name} over.`);
          close(true);
        } catch (e) {
          go.disabled = false;
          fail(e);
        }
      });
      return [
        sheetHead(appIcon(c, { size: 44 }), `Start ${c.name} over?`),
        h("label", { class: "field flush" }, h("span", { class: "label" }, `Type ${c.id} to confirm`), typed),
        hasSample && h("label", { class: "check" }, replay, " Install sample data"),
        sheetActions(h("button", { onclick: () => close(false) }, "Cancel"), go),
      ];
    },
    { width: 440 },
  );
}

/**
 * An operation's row on Info and a connection's page: its name and description, its tags (its kind, HITL, deprecated)
 * and Run. On a phone the tags go on a line of their own under the name, and Run stays at the right of the name (app.css,
 * #1014): three tags left the name a few letters wide.
 */
const operationRow = (id, op, all) =>
  h(
    "li",
    { class: "op-row" },
    // A name that doesn't fit breaks after an underscore ("record_run_by_" / "splits"), never inside a word.
    h("div", { class: "grow" }, h("span", { class: "mono" }, op.name.split("_").flatMap((part, k, all) => (k < all.length - 1 ? [`${part}_`, h("wbr")] : [part]))), opDescription(op.description, op.name)),
    h("span", { class: "op-tags" }, sidePill(op.sideEffect, op.hitl, { deprecated: op.deprecated, refOf: (x) => (all.has(x) ? capRef(all.get(x), x, { size: 14 }) : null) })),
    h("button", { class: "sm", onclick: () => go(`#/run/${enc(id)}?op=${enc(op.name)}`) }, "Run"),
  );

/** One section of Info: a card with its title (and an action on the right), then the thing itself. */
const section = (title, body, { action, order } = {}) => h("section", { class: "card info-section", style: { order } }, h("div", { class: "info-section-head" }, h("span", { class: "eyebrow" }, title), action), body);

/** A tool's last calls, each opening to what its code printed, as in Activity. */
const recentCalls = (id, calls, all, order) =>
  section("Recent calls", calls.length ? byDay(calls, all, false) : h("ul", { class: "list" }, h("li", {}, h("span", { class: "grow muted" }, "No calls yet."))), {
    order,
    action: calls.length > 0 && h("a", { class: "btn link sm", href: `#/activity?app=${enc(id)}&view=calls` }, "All in Activity ›"),
  });

/**
 * Agents: each connected agent, switched on or off for this tool. That overrides its default (every
 * tool, or only some) for this one tool; switching it back undoes that. Each saves at once, with Undo.
 */
function agentsSection(c, agents, order) {
  const row = (a) => {
    const sw = h("input", { type: "checkbox", class: "switch", checked: a.canUse, "aria-label": `${a.name} can use ${c.name}` });
    const sub = h("span", { class: "sub" });
    const words = () => (sub.textContent = a.default === "some" ? "Only some apps" : a.canUse ? "Every app" : "Every app but this one");
    const set = async (canUse, undo) => {
      await api(`/capabilities/${enc(c.id)}/agents/${enc(a.id)}`, { method: "PUT", body: { canUse } });
      a.canUse = sw.checked = canUse;
      words();
      toast(canUse ? `${a.name} can use ${c.name}` : `${a.name} can no longer use ${c.name}`, undo ? { undo: () => set(!canUse, false).catch(fail) } : {});
    };
    sw.addEventListener("change", () => set(sw.checked, true).catch((e) => ((sw.checked = !sw.checked), fail(e))));
    words();
    return h("li", {}, agentTile(catalogOf(a)?.id ?? a.id, a.name, 28), h("div", { class: "grow" }, h("span", {}, a.name), sub), sw);
  };
  return section("Agents", h("ul", { class: "list" }, agents.length ? agents.map(row) : h("li", {}, h("span", { class: "grow muted" }, "No agents connected yet."))), {
    order,
    action: h("a", { class: "btn link sm", href: "#/agents" }, "All agents ›"),
  });
}


/** `at: "allowed"`: the page opens at Allowed to (a link from an app's page that asks to be allowed something). */
async function infoPage(id, { at = null } = {}) {
  const here = stillHere();
  const again = routeAgain();
  view(backBar("Home", "#/"), h("main", { class: "column", style: { "--w": "760px" } }, skeleton("50%", "30%", "90%", "70%")));
  const [cap, all, agents, calls] = await Promise.all([api(`/capabilities/${enc(id)}`), caps(true), api(`/capabilities/${enc(id)}/agents`).catch(() => []), api(`/activity?capability=${enc(id)}&kinds=call&limit=${CALLS_SHOWN}`).catch(() => ({ items: [] }))]);
  if (!here()) return;
  const c = all.get(id) ?? { id, name: cap.name, ui: !!cap.ui?.available, ready: cap.status.ready, kind: cap.kind };
  setWallpaper(await hues([tintOf(c)]));
  if (!here()) return;
  // Schedules by their cadence in words, so Recent calls name one that ran (#653).
  if (cap.kind === "connection") {
    rememberSchedules(await api("/schedules").catch(() => []), cadenceWords);
    return here() && connectionPage(c, cap, all, agents, calls.items, here);
  }
  const req = cap.requires?.model;
  const [scheds, home, m, instr, data, update] = await Promise.all([
    api("/schedules").catch(() => []),
    api("/home").catch(() => ({ layout: [], gallery: [] })),
    req ? api("/models").catch(() => null) : null,
    api(`/capabilities/${enc(id)}/instructions`).catch(() => ({ lines: [] })),
    api(`/capabilities/${enc(id)}/data`).catch(() => null),
    cap.origin ? updateOf(id) : null,
  ]);
  rememberSchedules(scheds, cadenceWords);
  if (!here()) return;
  const ops = runnableOps(cap);
  const items = cap.authorization?.items ?? [];
  const config = cap.authorization?.config ?? [];
  // The tools it needs, and those it works with but doesn't need (optional): "works with", as Official Tools say.
  const uses = [...new Set((cap.requires?.apps ?? []).filter((u) => !u.optional).map((u) => u.id))];
  const worksWith = [...new Set((cap.requires?.apps ?? []).filter((u) => u.optional).map((u) => u.id))].filter((x) => !uses.includes(x));
  // One it works with that you don't have: by the name and glyph Official Tools give it (toolRef), not its id.
  const shelfNames = { all, ...(await toolNames(worksWith.filter((x) => !all.has(x)))) };
  // An app it uses that isn't installed, named as Hewn or Official Apps have it ("Telegram connection"), never by its id (#653).
  const depRef = (x) => {
    // Its ask names the deleted one that answers ("telegram-2", `answeredBy`), the line the id it names.
    // One it works with but doesn't need, deleted, is named the same way (optionalGone).
    const t = !all.has(x) && [...(cap.status.notInstalled ?? []), ...(cap.status.optionalGone ?? [])].find((n) => (n.id === x || n.answeredBy === x) && n.name);
    return t ? dependencyRef(t, 20) : capRef(all.get(x), x);
  };
  if (!here()) return;
  const usedBy = (cap.usedBy ?? []).map((u) => u.id);
  const version = c.version ?? cap.versions[0]?.version;
  const mine = scheds.filter((x) => x.capabilityId === id);
  const widgets = home.gallery.find((g) => g.capabilityId === id)?.widgets ?? [];
  let rules = instr.lines;

  // What still needs the owner. A model with no provider key, a secret without its value or a
  // setting without one goes through the grants sheet (it has the fields); a host or another tool is one tap.
  const needsKey = !!req && !!m && !m.host && (!m.provider || !m.providers.find((p) => p.id === m.provider)?.keySet);
  const missingSecrets = new Set(cap.status.missingSecrets ?? []);
  const pending = items.filter((i) => !i.approved || (i.kind === "secret" && missingSecrets.has(i.grant.slice(7))) || (i.kind === "model" && needsKey));
  const oneTap = (i) => !i.approved && !unnamedSite(i) && (i.kind === "host" || i.kind === "capability" || (i.kind === "model" && !needsKey));
  // What the owner said no to (Deny) for this version: it stays unapproved, and nothing asks for it again.
  const declined = new Set(cap.status.declinedGrants ?? []);
  const denied = (i) => declined.has(i.grant);
  // What readiness counts as missing: unset, or a site setting whose value names no site (it has its Set… row too).
  const missingConfig = config.filter((x) => cap.status.missingConfig.includes(x.name));

  // The Inbox counts what still waits: told at once, not on its next poll.
  const refresh = () => (invalidateCaps(), pollInbox(), again());
  const authorize = async (i) => {
    try {
      await api(`/capabilities/${enc(id)}/grants/approve`, { method: "POST", body: { grant: i.grant } });
      invalidateCaps();
      pollInbox();
      const now = await api(`/capabilities/${enc(id)}`);
      toast(now.status.ready ? [capRef(cap, cap.id), " is ready"] : "Allowed");
      again();
    } catch (e) {
      fail(e);
    }
  };
  const deny = (i) =>
    api(`/capabilities/${enc(id)}/grants/decline`, { method: "POST", body: { grant: i.grant } }).then(() => (toast("Said no, so it won't ask again for this version."), refresh()), fail);
  // copy-ok: a message to the builder, put in the Change box
  const withoutIt = (list) => openChange(c, { m: `Make it work without ${list.map((i) => `being allowed to ${i.label}`).join(", or ")}. I said no to ${list.length > 1 ? "those" : "that"}.` });
  const giveWhatItNeeds = () => grantsSheet(id).then(refresh);

  const name = h("span", {}, cap.name);

  // W2: whatever needs the owner, above the composer, each with its one action. It stays in its section too.
  const notices = [];
  // Suspended by Hewn: first, as nothing runs it until the owner resumes it.
  if (cap.status.suspended) {
    const resume = () => resumeSuspended({ id, name: cap.name }).then((done) => done && again());
    const fix = () => fixSuspended(c);
    notices.push(h("div", { class: "notice danger info-notice" }, h("span", { class: "grow" }, suspendedText(cap.status.suspended.reason)), h("button", { class: "sm", onclick: fix }, "Ask builder to fix"), h("button", { class: "sm primary", onclick: resume }, "Resume")));
  }
  if (update) notices.push(updateBand(update));
  // An ask to another app that isn't installed waits until it is: the Needs line says what to do first (#653). One it
  // works with but doesn't need, deleted, is said and restored the same way (#822), though nothing waits on it.
  // As the server picks them: the deleted copy the grants were for, and only one it was allowed to call.
  const optGone = cap.status.optionalGone ?? [];
  const notThere = [...(cap.status.notInstalled ?? []), ...optGone];
  const gone = new Set(notThere.flatMap((t) => [t.id, t.answeredBy].filter(Boolean)));
  const toGone = (i) => i.kind === "capability" && gone.has(i.target);
  const shownPending = pending.filter((i) => !denied(i) && !toGone(i));
  // An optional tool's operation (it runs without it) is asked for, but isn't among what it needs before it can run.
  const shownNeeded = shownPending.filter((i) => !i.optional);
  if (shownPending.length === 1 && oneTap(shownPending[0]) && !missingConfig.length) {
    const i = shownPending[0];
    // One sentence that wraps as a whole ("Wants to read ◎ Habits (optional)."): what it does is on its row under Allowed.
    // On a phone, Deny and Allow go below.
    notices.push(h("div", { class: `notice ${i.optional ? "info" : "warn"} info-notice info-ask-notice` }, h("span", { class: "info-ask" }, "Wants to ", grantText(i, all, { inSentence: true, refOf: depRef }), i.optional && h("span", { class: "faint" }, " (optional)"), "."), h("span", { class: "row tight info-ask-actions" }, h("button", { class: "sm", onclick: () => deny(i) }, "Deny"), h("button", { class: "sm primary", onclick: () => authorize(i) }, "Allow"))));
  } else if (shownNeeded.length || missingConfig.length) {
    // A site whose setting is among them is set up with it, in the one box: one thing, not two.
    const n = shownNeeded.filter((i) => !(unnamedSite(i) && missingConfig.some((x) => x.name === i.grant.slice(12)))).length + missingConfig.length;
    notices.push(h("div", { class: "notice warn info-notice" }, h("span", { class: "grow" }, `This app needs ${plural(n, "thing")} from you before it can run.`), h("button", { class: "sm primary", onclick: giveWhatItNeeds }, "Set it up")));
  } else if (shownPending.length) {
    notices.push(h("div", { class: "notice info info-notice" }, h("span", { class: "grow" }, `Asks for ${plural(shownPending.length, "optional thing")}`), h("button", { class: "sm primary", onclick: giveWhatItNeeds }, "Review")));
  }
  // What the owner said no to: the tool can't run without it, so the way on is allowing it or a change that works without it.
  // A no to an optional tool's operation isn't: it runs without it. Quiet, with no dot: nothing waits on the owner once
  // they've decided (as on the widget, Home and the run form).
  const saidNo = pending.filter((i) => denied(i) && !i.optional);
  // What isn't allowed, named as Allowed to names it, never by id, to start the line: "Reaching api.example.com",
  // "Reading ◎ Running Log", "The Telegram secret", "Using a model".
  const notAllowed = (i) => {
    if (i.kind === "capability") {
      const verb = i.sideEffect === "read" ? "Reading" : i.sideEffect === "destructive" ? "Changing" : i.sideEffect === "missing" ? "Using" : "Writing to";
      // One that isn't installed is named as its Needs line names it ("◎ Telegram connection"), from notInstalled.
      const t = !all.has(i.target) && (cap.status.notInstalled ?? []).find((x) => x.id === i.target && x.name);
      return [`${verb} `, t ? dependencyRef(t, 16) : capRef(all.get(i.target), i.target, { size: 16 })];
    }
    // Named by the setting's site words, as its row names it ("Reaching your Blog"), with an address or without.
    if (i.kind === "host" && i.grant.startsWith("host:config:")) return [`Reaching ${siteWords(i.description, i.grant.slice(12), cap.name)}`];
    if (i.kind === "host") return [`Reaching ${reachText(i.grant.slice(5), i.host)}`];
    if (i.kind === "model") return ["Using a model"];
    const secrets = (cap.requires?.secrets ?? []).map((s) => s.name);
    return [`The ${secretLabel(i.grant.slice(7), cap.name, secrets)}`];
  };
  if (saidNo.length === 1)
    notices.push(h("div", { class: "notice quiet info-notice" }, h("span", { class: "grow" }, ...notAllowed(saidNo[0]), " isn't allowed, so this app can't run."), h("span", { class: "row-buttons" }, h("button", { class: "sm", onclick: () => withoutIt(saidNo) }, "Ask builder to work without it"), unnamedSite(saidNo[0]) ? h("button", { class: "sm primary", onclick: giveWhatItNeeds }, "Set…") : h("button", { class: "sm primary", onclick: () => authorize(saidNo[0]) }, "Allow"))));
  else if (saidNo.length > 1)
    notices.push(h("div", { class: "notice quiet info-notice" }, h("span", { class: "grow" }, `${plural(saidNo.length, "thing")} this app asks for aren't allowed, so it can't run.`), h("span", { class: "row-buttons" }, h("button", { class: "sm", onclick: () => withoutIt(saidNo) }, "Ask builder to work without them"), h("button", { class: "sm primary", onclick: giveWhatItNeeds }, "Review"))));
  if (c.lastBuild?.paused && !c.building)
    notices.push(h("div", { class: "notice warn info-notice" }, h("span", { class: "grow" }, "The last change is paused with the work on it kept, and the live version is unchanged."), h("a", { class: "btn sm primary", href: `#/b/${enc(c.lastBuild.buildId)}` }, "Continue…")));
  else if (c.lastBuild?.status === "failed" && !c.building)
    notices.push(h("div", { class: "notice danger info-notice" }, h("span", { class: "grow" }, "The last change didn't build, and the live version is unchanged."), h("a", { class: "btn sm", href: `#/b/${enc(c.lastBuild.buildId)}` }, "Details"), retryable(c.lastBuild) && h("button", { class: "sm primary", onclick: () => { const goOn = goAfter(); api(`/builds/${enc(c.lastBuild.buildId)}/retry`, { method: "POST" }).then((b) => goOn(`#/b/${enc(b.buildId ?? c.lastBuild.buildId)}`), fail); } }, "Retry"), h("button", { class: "sm", onclick: () => api(`/builds/${enc(c.lastBuild.buildId)}/discard`, { method: "POST" }).then(() => (toast("Discarded: it stays in Activity"), again()), fail) }, "Discard")));
  if (cap.status.retiredModel) notices.push(h("div", { class: "notice danger info-notice" }, h("span", { class: "grow" }, `${cap.status.retiredModel.model} is no longer available.`), h("button", { class: "sm primary", onclick: () => toolModelSheet(c, { replace: true }).then((ok) => ok || again()) }, "Replace…")));
  else if (cap.status.missingModel && !pending.some((i) => !i.optional)) {
    // Info says it in its own words, from the model settings: a fact, then the place that fixes it. Agents keep the
    // longer text (status.missingModel). One the settings don't explain keeps that text, on a line of its own.
    const settled = modelMissingLine(m, req);
    notices.push(
      h(
        "div",
        { class: "notice warn info-notice" },
        settled ? h("span", { class: "grow" }, settled) : h("span", { class: "grow col" }, h("span", {}, "The model can't run yet."), h("span", { class: "faint" }, cap.status.missingModel)),
        settled ? h("a", { class: "btn sm primary", href: "#/settings/ai/models" }, "Go to Settings › AI") : h("button", { class: "sm primary", onclick: giveWhatItNeeds }, "Set a model"),
      ),
    );
  }
  // Another app it needs that isn't installed: restored, or installed from Official Apps, not changed (#653). Else an
  // installed app no longer has what it calls, and a change fixes it.
  if (cap.status.missingDependencies?.length > 0) {
    const line = notReadyLine({ missingDependencies: cap.status.missingDependencies, notInstalled: cap.status.notInstalled }, cap);
    if (line.act === "fix") notices.push(h("div", { class: "notice danger info-notice" }, h("span", { class: "grow" }, "Depends on operations that no longer exist."), h("a", { class: "btn sm", href: changeHref(c) }, "Change it")));
    // It waits on the owner: the amber dot leads, as on the widget and Home (one dot per waiting reason), glyph or not.
    else notices.push(h("div", { class: "notice warn info-notice" }, h("span", { class: "grow" }, line.gone ?? line.words), dependencyButton(line, "sm primary", () => routeAgain({ once: true }))));
  }
  // One it works with but doesn't need, deleted: the same line and Restore, quiet, as it runs without it.
  for (const t of optGone.filter((x) => x.name))
    notices.push(h("div", { class: "notice quiet info-notice" }, h("span", { class: "grow" }, goneWords(t)), dependencyButton({ act: "restore", id: t.answeredBy ?? t.id, ref: () => dependencyRef(t) }, "sm", () => routeAgain({ once: true }))));
  if (cap.status.unsupportedAbi) notices.push(h("div", { class: "notice danger info-notice" }, h("span", { class: "grow" }, `This version ${cap.status.unsupportedAbi}, so upgrade Hewn or roll it back.`)));
  for (const x of mine.filter((s) => s.status === "paused" && s.pausedReason))
    notices.push(h("div", { class: "notice danger info-notice" }, h("div", { class: "grow" }, failFold(`The schedule for ${opWords(x.operation)} paused after ${x.failures} failures in a row.`, x.lastOutcome && runFailure(x.lastOutcome, x.operation))), h("button", { class: "sm primary", onclick: () => api(`/schedules/${enc(x.id)}`, { method: "PUT", body: { status: "active" } }).then(() => (toast("Resumed"), again()), fail) }, "Resume")));

  // "Change it" opens the tool with the drawer (P1) and sends the text.
  const ask = h("input", { type: "text", class: "bare", placeholder: "Ask for a change", "aria-label": "Change it" });
  // What's typed stays when the page is drawn again (#1014), until it's sent.
  const askKept = keepTyped(typedKey(id, "ask"), ask, "", () => {});
  const composer = h(
    "form",
    { class: "card composer-card", onsubmit: (e) => (e.preventDefault(), ask.value.trim() && (askKept.drop(), openChange(c, { m: ask.value.trim(), send: true }))) },
    h("span", { class: "eyebrow accent" }, "Change it"),
    ask,
    h("button", { type: "submit", class: "primary lg" }, "Ask"),
  );

  // ---- the sections, each the thing itself with its actions inline ----

  // The first few operations; the rest behind Show all, so a big tool still fits on one page.
  // Each with its kind and its HITL tag, as on the Operations page and a connection's Info (C10).
  const opRow = (op) => operationRow(id, op, all);
  let allOps = false;
  const opList = h("ul", { class: "list" });
  const drawOps = () =>
    put(
      opList,
      ops.length ? (allOps ? ops : ops.slice(0, OPS_SHOWN)).map(opRow) : h("li", {}, h("span", { class: "grow muted" }, "Nothing to run by hand.")),
      ops.length > OPS_SHOWN && h("li", { class: "list-more" }, h("button", { class: "link sm", onclick: () => ((allOps = !allOps), drawOps()) }, allOps ? "Show fewer" : `Show all ${ops.length}`)),
    );
  drawOps();
  const operations = section(["Operations ", h("span", { class: "faint" }, String(ops.length))], opList, { order: 1 });

  const grantRow = (i) => {
    const isPending = pending.includes(i);
    if (i.kind === "model") return modelRow(i, isPending);
    // An ask to an app that isn't installed waits for it: nothing to allow yet (#653).
    // What happened to it, and what brings it back: Restore (deleted) or Install it (#865).
    // Allowed already, it keeps Revoke beside Restore: what was allowed counts once the app is back.
    if (toGone(i)) {
      const t = notThere.find((n) => n.id === i.target || n.answeredBy === i.target);
      const what = t?.connection ? "connection" : "app";
      // One that's in neither the deleted apps nor Official Apps has nowhere to come from: the fact alone, no button.
      const line = t?.deleted ? { act: "restore", id: t.answeredBy ?? t.id, ref: () => dependencyRef(t) } : t?.official === false ? null : { act: "install", id: t?.id ?? i.target };
      return h("li", {}, kindPill(i), h("div", { class: "grow" }, grantText(i, all, { refOf: depRef }), h("span", { class: "sub" }, t?.deleted ? `The ${what} was deleted.` : `The ${what} isn't installed.`)), h("span", { class: "row-buttons" }, !isPending && h("button", { class: "sm ghost", onclick: () => revoke(i) }, "Revoke"), line && dependencyButton(line, "sm", () => routeAgain({ once: true }))));
    }
    // A site from a setting that names none yet has nothing to allow: the ask, and what it waits for (unnamedSite), with
    // Set…, unless the setting's own row with Set… is shown: then the fact alone, with an empty dot's room, so its tag
    // lines up with the setting's.
    if (unnamedSite(i)) {
      const under = missingConfig.some((x) => x.name === i.grant.slice(12));
      return h("li", {}, under && h("span", { class: "dot slot" }), kindPill(i), h("div", { class: "grow" }, grantText(i, all, { tool: cap.name }), h("span", { class: "sub" }, UNNAMED_SITE)), !under && h("button", { class: "sm", onclick: giveWhatItNeeds }, "Set…"));
    }
    let actions;
    let reopen = null;
    // Deny and Allow in one group (after a no: Allow alone, the row's line saying "Not allowed"): on a phone they go on a
    // line of their own under the text, which keeps the row's width.
    if (isPending && oneTap(i)) actions = h("span", { class: "row-buttons" }, !denied(i) && h("button", { class: "sm ghost", onclick: () => deny(i) }, "Deny"), h("button", { class: "sm primary", onclick: () => authorize(i) }, "Allow"));
    // A secret revoked is still stored: Allow… gives it back, Set… only for one with no value yet.
    else if (isPending) actions = h("button", { class: "sm primary", onclick: giveWhatItNeeds }, i.kind === "secret" && !i.set ? "Set…" : "Allow…");
    // An allowed secret: Revoke beside Replace, in one group that goes under the text on a phone.
    else if (i.kind === "secret") {
      const replaceBtn = h("button", { class: "sm ghost", onclick: () => replaceSecret(i, replaceBtn) }, "Replace");
      actions = h("span", { class: "row-buttons" }, h("button", { class: "sm ghost", onclick: () => revoke(i) }, "Revoke"), replaceBtn);
      // A value pasted under Replace and not saved yet: its box is open again on a page drawn again (#1014).
      if (typed.get(typedKey(id, `replace:${i.grant.slice(7)}`))?.value) reopen = () => replaceSecret(i, replaceBtn, { reopened: true });
    }
    else actions = h("button", { class: "sm ghost", onclick: () => revoke(i) }, "Revoke");
    // What it does, then where it stands: a pending row's dot and its Deny and Allow say it waits (#653).
    // One sentence: an optional ask as "Optional: <what it does>" (as the Allow sheet says it, #771). After a no, the line
    // says "Not allowed" in plain words, by Allow with no dot, as a site's row does (#889).
    const what = (i.kind === "capability" ? opSummary(i) : i.kind === "secret" && i.description ? summaryOf(i.description) : "")?.replace(/\.$/, "") ?? "";
    const base = isPending && i.optional ? (what ? `Optional: ${what}` : "Optional") : what;
    const sub = isPending && oneTap(i) && denied(i) ? "Not allowed" : base || null;
    // An optional ask holds nothing back: its dot tells (as the notice above does), it doesn't warn.
    const row = h("li", {}, isPending && !denied(i) && h("span", { class: i.optional ? "dot" : "dot warn" }), kindPill(i), h("div", { class: "grow" }, grantText(i, all, { tool: cap.name, secrets: items.filter((x) => x.kind === "secret").map((x) => x.grant.slice(7)) }), sub && h("span", { class: "sub" }, sub)), actions);
    reopen?.();
    return row;
  };
  const revoke = async (i) => {
    try {
      await api(`/capabilities/${enc(id)}/grants/revoke`, { method: "POST", body: { grant: i.grant } });
      toast(`Revoked ${i.kind === "host" ? "host access" : i.kind === "model" ? "model access" : i.kind === "secret" ? "secret access" : "access"}`, { dot: "", undo: () => {
          // The page shown when Undo is pressed, drawn again once it's done, if the owner is still there.
          const again = routeAgain({ once: true });
          return api(`/capabilities/${enc(id)}/grants/approve`, { method: "POST", body: { grant: i.grant } }).then(() => (toast("Restored"), invalidateCaps(), pollInbox(), again()), fail);
        },
      });
      refresh();
    } catch (e) {
      fail(e);
    }
  };
  const replaceSecret = (i, btn, { reopened = false } = {}) => {
    const input = h("input", { type: "password", autocomplete: "off", placeholder: "Paste new value" });
    const save = h("button", { class: "sm primary" }, "Save");
    // What's pasted stays when the page is drawn again (#1014), in this page only, until it's saved.
    const kept = keepTyped(typedKey(id, `replace:${i.grant.slice(7)}`), input, "", () => {});
    save.addEventListener("click", async () => {
      if (!input.value) return input.focus();
      try {
        await api(`/capabilities/${enc(id)}/secrets/${enc(i.grant.slice(7))}`, { method: "PUT", body: { value: input.value } });
        kept.drop();
        toast(`${secretLabel(i.grant.slice(7), cap.name, (cap.requires?.secrets ?? []).map((s) => s.name))} replaced`);
        refresh();
      } catch (e) {
        fail(e);
      }
    });
    btn.closest("li").querySelector(".grow").append(h("span", { class: "row tight" }, input, save));
    // Revoke goes too while a new value is pasted: Save is the row's one action then.
    (btn.closest(".row-buttons") ?? btn).remove();
    // Opened again by a draw, the focus goes back only where it was (keepTyped).
    if (!reopened) input.focus();
  };
  // The model, right here: a tier or one specific model from the menu (a quick change, waited for
  // until it's live), this month's spend, and its own monthly cap. A missing key goes through the sheet.
  const modelRow = (i, isPending) => {
    const spend = m && modelSpend(m, id);
    const sub = isPending && !needsKey && denied(i) ? "Not allowed" : [req.tier ? null : req.model, spend && `${spend.text} this month`].filter(Boolean).join(", ");
    const subEl = h("span", { class: "sub" }, sub);
    let control;
    if (isPending && needsKey) control = h("button", { class: "sm primary", onclick: giveWhatItNeeds }, "Set up…");
    // A model said no to shows it as the other rows do: "Not allowed" as its line, Allow alone, with no dot.
    else if (isPending) control = h("span", { class: "row-buttons" }, !denied(i) && h("button", { class: "sm ghost", onclick: () => deny(i) }, "Deny"), h("button", { class: "sm primary", onclick: () => authorize(i) }, "Allow"));
    else {
      const PIN = "pin";
      const prov = m?.providers?.find((p) => p.id === m.provider);
      const current = req.tier ?? req.model;
      const select = h(
        "select",
        { class: "tier-select", "aria-label": "Model" },
        (m?.tierNames ?? TIERS).map((t) => h("option", { value: t, selected: t === req.tier }, `${titleCase(t)} tier`)),
        req.model && h("option", { value: req.model, selected: true }, req.model.split("/").at(-1)),
        // Hosted: tiers only (the host runs what each tier names).
        !m?.host && prov && h("option", { value: PIN }, "A specific model…"),
      );
      select.addEventListener("change", async () => {
        let body;
        if (select.value === PIN) {
          const picked = await modelPicker({ title: "Pin a model", sub: `${cap.name} always uses this model, whatever the tiers say.`, prov, current: req.model?.slice(prov.id.length + 1), suggested: null });
          if (!picked) return void (select.value = current);
          body = { model: `${prov.id}/${picked}` };
        } else body = { tier: select.value };
        const what = body.tier ? `the ${body.tier} tier` : body.model;
        select.disabled = true;
        subEl.textContent = `Changing to ${what}…`;
        try {
          // Left for another page meanwhile: that page stays as it is.
          if (!(await quickModelChange(c, body))) return;
          toast([capRef(cap, cap.id), ` uses ${what}`]);
          refresh();
        } catch (e) {
          select.disabled = false;
          select.value = current;
          subEl.textContent = sub;
          fail(e);
        }
      });
      // Every grant can be revoked, model access too (the owner's ruling, 2026-12-28): its tier choice, then Revoke.
      control = h("span", { class: "row-buttons" }, select, h("button", { class: "sm ghost", onclick: () => revoke(i) }, "Revoke"));
    }
    const row = h("li", {}, isPending && !denied(i) && h("span", { class: "dot warn" }), kindPill(i), h("div", { class: "grow" }, h("span", {}, "Use a model"), subEl), control);
    return [row, !isPending && m && capRow()];
  };
  // Its own monthly cap, besides the one for all tools: blank is none.
  const capRow = () => {
    const own = ownCap(m, id);
    const unit = modelSpend(m, id).unit;
    const input = h("input", { type: "number", min: 0, step: 0.01, value: own ?? "", placeholder: "None", class: "model-cap", "aria-label": m.host ? `Monthly cap in ${unit}` : "Monthly cap in USD" });
    const text = h("div", { class: "grow" }, h("span", {}, "Monthly cap"), h("span", { class: "sub" }, "For this app, besides the cap for all apps"));
    const row = h("li", { class: "model-cap-row field" }, text, h("span", { class: "row tight nowrap" }, !m.host && h("span", { class: "small faint" }, "$"), input, m.host && h("span", { class: "small faint" }, unit)));
    // Saved on leaving the box or Enter, as a form that saves as you edit does (DESIGN-SYSTEM.md): no Save button, and
    // nothing shows while it saves. A value the box can't hold as a cap (below 0, part of a cent, "3e") isn't saved, and
    // the box shows the cap there is again. One that couldn't save keeps what was typed, with a red border and "Couldn't
    // save" with Try again under it. The spin arrows save nothing until the box is left.
    // One typed while a save is on its way is saved after it.
    let saving = null;
    let later = false;
    let kept = String(own ?? "");
    const clear = () => (row.classList.remove("failed"), text.querySelector(".field-error")?.remove());
    // What was typed and a save that failed stay when the page is drawn again (#1014): Allow, a model changed, a sheet closed.
    const typedCap = keepTyped(typedKey(id, "cap"), input, kept, (line) => (clear(), row.classList.add("failed"), text.append(h("span", { class: "field-error", role: "alert" }, h("span", {}, line), h("button", { type: "button", onclick: () => store() }, "Try again")))), {
      thing: () => ["Monthly cap for ", ...ownerOf(cap, id)],
      // saveOwnCap reads the caps again before it saves, so a try from the toast (it stays as long as the owner leaves
      // it) doesn't put back a cap set for another app since.
      retry: () => store(),
    });
    const store = () => {
      if (saving) return void (later = true);
      if (!input.validity.valid) return void ((input.value = kept), typedCap.drop());
      const v = input.value.trim();
      // The cap there is, typed back after a failed save: nothing to save, and nothing failed.
      if (v === kept) return void (clear(), typedCap.drop());
      clear();
      typedCap.trying();
      const typedNow = input.value;
      saving = saveOwnCap(c, m, v, { quiet: true })
        .then(
          () => {
            saving = null;
            kept = v;
            typedCap.saved(typedNow);
            const again = later;
            later = false;
            // The one typed meanwhile goes through the same rules: saved next, or (one the box can't hold as a cap) the cap
            // there is shown again. The page isn't drawn again: the box keeps focus and what's in it.
            if (again) return store();
          },
          // The server's own line (an app id in it) isn't for the owner: "Couldn't save" and Try again, as DESIGN-SYSTEM says.
          () => ((saving = null), (later = false), typedCap.failed("Couldn't save")),
        );
    };
    input.addEventListener("blur", typedCap.left(store));
    input.addEventListener("keydown", (e) => e.key === "Enter" && (e.preventDefault(), store()));
    return row;
  };
  // A site it tried and Hewn blocked: what it tried and how often, with Allow (a new version that declares it) and Ignore.
  const blocked = cap.blockedSites ?? [];
  const tries = (b) => `Tried to reach it ${b.today ? `${b.today === 1 ? "once" : `${b.today} times`} today` : ago(b.lastAt)}`;
  const allowSite = async (b, btn) => {
    const ok = await confirmDialog({
      title: `Let ${cap.name} reach ${b.host}?`,
      body: h(
        "ul",
        { class: "site-ask" },
        h("li", {}, `${cap.name} wasn't built to reach this site, so it was blocked.`),
        h("li", {}, `Allow saves a new version of ${cap.name} that can reach it, and going back to the version before undoes it.`),
        h("li", {}, "Allow it only if you know why the app needs it."),
      ),
      confirm: "Allow",
    });
    if (!ok) return;
    const waited = buttonWaits(btn, "Saving…");
    // The new version is waited for as a model change's is: a dropped connection doesn't lose it.
    await quickBuild(() => api(`/capabilities/${enc(id)}/sites/allow`, { method: "POST", body: { host: b.host } }))
      .then((v) => (waited(false), v && (toast([verChip(v.resultVersion, { of: c }), ` can reach ${b.host}`]), refresh())))
      .catch((e) => (waited(), fail(e)));
  };
  const ignoreSite = (b) => api(`/capabilities/${enc(id)}/sites/ignore`, { method: "POST", body: { host: b.host } }).then(() => (toast("Put away"), refresh()), fail);
  const blockedRow = (b) =>
    h(
      "li",
      {},
      kindTag("blocked", "warn"),
      h("div", { class: "grow" }, h("span", { class: "mono blocked-host" }, b.host), h("span", { class: "sub" }, tries(b))),
      h("button", { class: "sm ghost", onclick: () => ignoreSite(b) }, "Ignore"),
      // An address or a name cut short can't be allowed (Allow takes one site by name): Ignore only.
      b.allowable && h("button", { class: "sm", onclick: (e) => allowSite(b, e.currentTarget) }, "Allow…"),
    );
  const allowed = section(
    "Allowed to",
    h(
      "ul",
      { class: "list" },
      missingConfig.map((x) => h("li", {}, h("span", { class: "dot warn" }), h("span", { class: "pill" }, "Setting"), h("div", { class: "grow" }, settingLabel(x.description, x.name)), h("button", { class: "sm primary", onclick: giveWhatItNeeds }, "Set…"))),
      items.map(grantRow),
      blocked.map(blockedRow),
      !items.length && !missingConfig.length && !blocked.length && h("li", {}, h("span", { class: "dot ok" }), h("span", { class: "grow muted" }, "Needs nothing outside itself")),
    ),
    { order: 2 },
  );

  const tableCount = data ? Object.keys(data.tables).length : 0;
  // The last write comes from the latest calls in the log (up to 500): when none of them wrote, it says how many it looked at.
  const lastWrite = (d) =>
    !d ? "Couldn't count it right now" : d.lastWriteAt ? `Last write ${ago(d.lastWriteAt)}` : !d.rows ? null : d.callsChecked ? `No writes in the last ${d.callsChecked === 1 ? "call" : `${d.callsChecked} calls`}` : "No recent writes";
  const hasSample = !!data?.sample;
  // Remove sample data (#667, ABI 2.9): while rows the sample data wrote are left, one action takes them, and only them.
  const sampleRows = data?.sampleRows ?? 0;
  const removeSample = async (btn) => {
    const ok = await confirmDialog({
      title: "Remove sample data?",
      // A copy is kept first (removeSample), but nothing shows or restores it, so the line doesn't promise one (round 2).
      body: `The ${plural(sampleRows, "sample row")} ${sampleRows === 1 ? "is" : "are"} deleted.`,
      confirm: "Remove",
      danger: true,
    });
    if (!ok) return;
    const waited = buttonWaits(btn, "Removing…");
    try {
      await api(`/capabilities/${enc(id)}/remove-sample`, { method: "POST" });
      waited(false);
      toast("Sample data removed");
      again();
    } catch (e) {
      waited();
      fail(e);
    }
  };
  const dataSection = section(
    "Data",
    h(
      "ul",
      { class: "list" },
      h(
        "li",
        {},
        h("div", { class: "grow" }, h("span", {}, data ? `${plural(data.rows, "row")} in ${plural(tableCount, "table")}` : "The data"), lastWrite(data) && h("span", { class: "sub" }, lastWrite(data))),
        h("button", { class: "sm", onclick: () => download(`/api/capabilities/${enc(id)}/export`) }, "Export"),
      ),
      sampleRows > 0 &&
        h(
          "li",
          {},
          h("div", { class: "grow" }, h("span", {}, "Remove sample data"), h("span", { class: "sub" }, plural(sampleRows, "sample row"))),
          h("button", { class: "sm danger", onclick: (e) => removeSample(e.currentTarget) }, "Remove…"),
        ),
      h(
        "li",
        {},
        h("div", { class: "grow" }, h("span", {}, "Start over"), h("span", { class: "sub" }, "Delete the data and keep the app.")),
        h("button", { class: "sm danger", onclick: () => startOverDialog(c, hasSample).then((ok) => ok && again()) }, "Start over…"),
      ),
    ),
    { order: 7 },
  );

  const runnable = ops.filter((o) => o.sideEffect !== "destructive" && !o.hitl);
  const addSchedule = () => addScheduleSheet(c, ops).then((added) => added && again());
  const schedules = section(
    "Schedules",
    h("ul", { class: "list" }, mine.length ? mine.map((x) => scheduleRow(c, x, again, undefined, { allow: giveWhatItNeeds })) : h("li", {}, h("span", { class: "grow muted" }, runnable.length ? "Nothing runs on a timetable yet." : "No operation of this app can run on a timetable."))),
    { order: 3, action: runnable.length > 0 && h("button", { class: "link sm", onclick: addSchedule }, "+ Add schedule") },
  );

  // The widgets themselves, drawn by the platform at the size they're meant for: the one on Home,
  // else the largest it offers; the row of shapes shows the others. Each on Home, or Add to Home.
  const widgetCard = (w) => {
    const onHome = home.layout.find((e) => e.type === "widget" && e.id === id && e.widget === w.name);
    let size = onHome?.size && w.sizes.includes(onHome.size) ? onHome.size : sizesOf(w.sizes).at(-1);
    const preview = widgetPreview(c, id, w, { size });
    const sizes = w.sizes.length > 1 && sizeShapes(w.sizes, size, (x) => ((size = x), preview.draw(x)), { label: `${w.title} size` });
    return h(
      "div",
      { class: "info-widget" },
      preview.el,
      h("div", { class: "row tight info-widget-foot" }, onHome ? h("span", { class: "small faint grow row tight" }, sizeShape(onHome.size, { named: true }), "on Home") : h("button", { class: "link sm grow", onclick: () => addWidgetSheet({ capabilityId: id, widget: w.name, onAdded: again }) }, "Add to Home"), sizes),
    );
  };
  const widgetSection = section(
    widgets.length ? ["Widgets ", h("span", { class: "faint" }, String(widgets.length))] : "Widgets",
    widgets.length ? h("div", { class: "info-widgets" }, widgets.map(widgetCard)) : h("ul", { class: "list" }, h("li", {}, h("span", { class: "grow muted" }, "None yet: a widget shows it on Home."))),
    { order: 4, action: h("button", { class: "link sm", onclick: () => openChange(c, { widget: "new" }) }, widgets.length ? "+ Another" : "+ Ask for one") },
  );

  // The owner's rules for building this tool: one per line, removed or added right here.
  const saveRules = async (next, message, undo) => {
    await api(`/capabilities/${enc(id)}/instructions`, { method: "PUT", body: { text: next.join("\n") } });
    const before = rules;
    rules = next;
    drawRules();
    toast(message, undo ? { undo: () => saveRules(before, "Restored").catch(fail) } : {});
  };
  const ruleInput = h("input", { type: "text", placeholder: "Add a rule for this app…", "aria-label": "New rule" });
  // What's typed stays when the page is drawn again (#1014), until the rule is added.
  const ruleKept = keepTyped(typedKey(id, "rule"), ruleInput, "", () => {});
  const ruleForm = h(
    "form",
    { class: "row tight info-rule", onsubmit: (e) => (e.preventDefault(), ruleInput.value.trim() && saveRules([...rules, ruleInput.value.trim()], "Rule added").then(() => ((ruleInput.value = ""), ruleKept.drop()), fail)) },
    ruleInput,
    h("button", { type: "submit", class: "sm" }, "Add"),
  );
  const ruleList = h("ul", { class: "list" });
  const drawRules = () => put(ruleList, rules.map((line, n) => h("li", {}, h("span", { class: "grow" }, line), h("button", { class: "sm ghost", onclick: () => saveRules(rules.filter((_, k) => k !== n), "Rule removed", true).catch(fail) }, "Remove"))));
  drawRules();
  const instructions = section("Instructions", [ruleList, ruleForm, h("div", { class: "small faint stack-xs info-rule-hint" }, h("div", {}, "The builder reads these on every change."), h("div", {}, "Rules for every app are in ", h("a", { href: "#/settings/ai" }, "Settings › AI"), "."))], { order: 5 });

  const versions = section("Versions", h("ul", { class: "list" }, cap.versions.slice(0, 2).map((v) => versionRow(c, v, version, all))), {
    order: 6,
    action: cap.versions.length > 2 && h("a", { class: "btn link sm", href: `#/c/${enc(id)}/versions` }, `All ${cap.versions.length} versions ›`),
  });

  // Every section, empty or not, each with its way to add one.
  const columns = h("div", { class: "info-sections" }, h("div", { class: "info-col" }, operations, allowed, agentsSection(c, agents, 2), dataSection), h("div", { class: "info-col" }, widgetSection, schedules, instructions, versions, recentCalls(id, calls.items, all, 7)));

  view(
    backBar("Home", "#/", toolActions(c, { rename: () => inlineRename(c, name), extra: shareButton(c) })),
    sandboxNotice(),
    h(
      "main",
      { class: "column info info-page" },
      h(
        "div",
        { class: "info-head" },
        appIcon(c, { size: 72 }),
        h(
          "div",
          { class: "grow col" },
          h("h1", { class: "title-xl" }, name),
          h("div", { class: "muted row tight wrap" }, richText(cap.purpose, all, id)),
          // The apps it's joined to under the purpose, each kind on a line of its own (no dot between, #653): what it uses,
          // then what uses it.
          uses.length > 0 && h("div", { class: "muted row tight wrap" }, "Uses", uses.map((x) => depRef(x))),
          usedBy.length > 0 && h("div", { class: "muted row tight wrap" }, "Used by", usedBy.map((x) => depRef(x))),
          worksWith.length > 0 && h("div", { class: "muted row tight wrap" }, "Works with", worksWith.map((x) => toolRef(x, shelfNames))),
        ),
        h("button", { class: "lg", onclick: () => openCapability(c).catch(fail) }, "Open"),
      ),
      statusPills(c, cap, all),
      notices,
      composer,
      columns,
    ),
  );
  if (at === "allowed") requestAnimationFrame(() => allowed.scrollIntoView({ block: "start" }));
}

/**
 * I2 A connection's page: its health; Operations and the agents that can use it on the left (each
 * operation opens the Run view, health shows its last result); Used by and Settings (sign-in, its
 * config as one form, one Save) on the right.
 */
/** Official Tools' later version of this tool, if it has one (installed from them, unchanged since). */
const updateOf = (id) => api("/hub-updates").then((us) => us.find((u) => u.capabilityId === id) ?? null, () => null);

/** #472, the owner's pick A: a band on the tool's page that says a later version is available, with Update. */
function updateBand(u) {
  // Updates for this tool were turned off (the Updates sheet): the way back, after which the band shows.
  if (!u.offered) {
    const again = h("button", { class: "sm" }, "Turn updates on again");
    const line = h("div", { class: "notice info info-notice upd-band upd-off-band" }, h("span", { class: "grow" }, "Updates from Official Apps are off for this app."), again);
    again.addEventListener("click", async () => {
      const waited = buttonWaits(again);
      try {
        await offerUpdatesAgain(u);
      } catch (e) {
        return waited(), fail(e);
      }
      line.replaceWith(updateBand({ ...u, offered: true }));
    });
    return line;
  }
  // It needs a tool the owner doesn't have: which, linked, in place of Update (its checks would fail until it's there).
  const needs = u.missing?.length > 0;
  const update = !needs && h("button", { class: "sm primary" }, "Update");
  if (update) update.addEventListener("click", () => updateTool(u, update));
  return h(
    "div",
    { class: "notice info info-notice upd-band" },
    h(
      "span",
      { class: "grow" },
      h("span", { class: "upd-line" }, h("b", {}, verChip(u.official.to), " is available")),
      u.line && h("span", { class: "upd-sub" }, u.line),
      u.missing?.length > 0 ? firstNotice(u.missing, undefined, { subject: verChip(u.official.to), cls: "upd-sub upd-needs", behind: u.behind, behindAs: u.behindAs, updating: u.updating }) : h("span", { class: "upd-sub" }, "Data, secrets, settings and schedules stay as they are."),
    ),
    // What changed: this update in the Updates sheet, in Official Apps' numbers, with what each Official version since brings.
    h("span", { class: "row tight" }, h("button", { class: "link sm", onclick: () => updatesSheet(u.capabilityId) }, "What changed ›"), update),
  );
}

/** A day as the owner's locale writes it short: "12 Dec" (the year too when it isn't this one). */
const dayWords = (iso) => {
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short", ...(d.getFullYear() !== new Date().getFullYear() ? { year: "numeric" } : {}) });
};
/**
 * The service's site from its manifest's `link` (#674), as its host and nothing else ("telegram.org"): where the link
 * goes is what it says, never words a manifest chose. Null for one that isn't an https address.
 */
const linkHost = (link) => {
  try {
    const u = new URL(link);
    return u.protocol === "https:" && u.hostname ? u.hostname.replace(/^www\./, "") : null;
  } catch {
    return null;
  }
};

/**
 * A connection's own page (#674): on the left Operations, Allowed to, Settings right below it (the owner, 2027-01-01:
 * the site's address is set there, not on its row), then Agents; on the right Used by, then Recent calls. A phone
 * stacks them in that order.
 * Under its name, the service's site (the manifest's `link`) and its health: "Connected" with what it reaches, or,
 * when the service refused its key, a red Failed, with Replace… the main button on the key's row.
 */
async function connectionPage(c, cap, all, agents, calls, here) {
  const again = routeAgain();
  const update = cap.origin ? await updateOf(c.id) : null;
  // Left, or drawn again, while Official Apps answered: the draw after it is the one on screen (#1014).
  if (!here()) return;
  const id = c.id;
  const name = h("span", {}, cap.name);
  const ops = runnableOps(cap);
  // The secrets its sign-in step fills (ABI 2.9 `signIn`, one by one), and whether it signs in for all of them, as a
  // connection did before (none marked): then its sign-in is one row under Settings.
  const fills = signInNames(cap);
  const signIn = fills.size > 0 && !(cap.requires?.secrets ?? []).some((s) => s.signIn);
  // The Inbox counts what still waits: told at once, not on its next poll.
  const refresh = () => (invalidateCaps(), pollInbox(), again());
  const healthLine = h("div", { class: "muted row tight" }, skeleton("40%"));
  const items = cap.authorization?.items ?? [];
  const missingSecrets = new Set(cap.status.missingSecrets ?? []);
  const declined = new Set(cap.status.declinedGrants ?? []);
  // A boolean: a count of 0 would be drawn as the text "0" (h() skips only false, null, undefined and "").
  // A key it needs and hasn't got (removed, or a version rolled back to) is set up here too, unless a sign-in brings it.
  const needsSetup = !cap.status.ready && (requiredGrants(cap.status).length > 0 || cap.status.missingConfig.length > 0 || cap.status.missingSecrets.some((n) => !fills.has(n)));

  // Allowed to, as an app's: its key, when it was set and never its value, with Replace… (Hewn's own key sheet); then
  // each site it reaches. A site still to allow has Allow, as on an app's page.
  // Closed either way, the page is drawn again: a key the service refused is still stored, with its new date.
  const replace = (s) => keySheet(cap, { secret: s, tile: c }).then(refresh);
  const keyRows = new Map();
  // Its name, as every secret is named (the owner's ruling, "Secrets everywhere"): "Telegram secret". The service's own
  // word for it ("bot token") is only in the sheet's steps. One of two or more says which ("Tally secret (Webhook token)").
  const secretNames = items.filter((i) => i.kind === "secret").map((i) => i.grant.slice(7));
  const secretName = (i) => secretLabel(i.grant.slice(7), cap.name, secretNames);
  // The tags in one column, as a held change's rows have them: a row that waits has its dot before the tag, and when
  // one does, every row keeps that dot's room, so the tags and the names line up. A secret still missing waits too:
  // something setup needs and doesn't have has the warn dot and its words in warn text, as a missing setting has. The
  // mark is where the owner acts: secrets a connection's sign-in fills, with nothing to press here, are left plain, and
  // Settings › Sign-in has it.
  const marks = (s) => missingSecrets.has(s) && !signIn;
  // A site from a setting that names none yet waits on its setting's box, which has the dot, unless the box holds a value
  // that names no site (it's not marked): then the site's row, where Set… is, has it.
  const boxMarks = (i) => (cap.authorization?.config ?? []).find((x) => x.name === i.grant.slice(12))?.value == null;
  const siteWaits = (i) => unnamedSite(i) && !boxMarks(i);
  const anyWaits = items.some((i) => (i.kind === "secret" ? marks(i.grant.slice(7)) : !i.approved && (!unnamedSite(i) || siteWaits(i))));
  const dotSlot = (waiting) => anyWaits && h("span", { class: `dot ${waiting ? "warn" : "slot"}` });
  const tagCol = (i) => h("span", { class: "tag-col" }, kindPill(i));
  const secretRow = (i) => {
    const s = i.grant.slice(7);
    // An optional one isn't missing: it's not added yet.
    const missing = missingSecrets.has(s) || (i.optional && !i.set);
    // One its own sign-in fills (ABI 2.9) has Sign in… on its row.
    const own = fills.has(s) && !signIn;
    // Missing and needed (an optional one not added yet isn't), with something to press here: marked as a missing
    // setting is.
    const blocks = marks(s);
    // Stored but not allowed (revoked, or set without an allow): "Not allowed", with Allow, as a site said no to is, with
    // no dot. An optional one has no allow to give (it's never asked for): set, it's in use.
    const revoked = !i.approved && i.set && !i.optional;
    const sub = h("span", { class: blocks ? "sub warn-text" : "sub" }, revoked ? "Not allowed" : own ? (missing ? "Not signed in" : "Signed in") : missing ? "Not set yet" : signIn ? "From the sign-in" : i.setAt ? `Set ${dayWords(i.setAt)}` : "Set");
    const btn = revoked
      ? h("button", { class: "sm primary", onclick: () => allow(i) }, "Allow")
      : own
      ? h("button", { class: missing ? "sm primary" : "sm ghost", onclick: () => signInDialog(id, s).then((ok) => ok && refresh()) }, missing ? "Sign in…" : "Sign in again…")
      : signIn
        ? null
        : h("button", { class: missing ? "sm primary" : "sm ghost", onclick: () => replace(s) }, missing ? "Set…" : "Replace…");
    // The service refusing a secret (health) is about a pasted one: a secret signed in for has its own Sign in again.
    if (!own) keyRows.set(s, { sub, btn });
    // One allowed and set has Revoke beside its button, in one group that goes under the text on a phone: the value is
    // kept, and the row says "Not allowed" with Allow until it's allowed again.
    const revocable = i.approved && i.set && btn;
    const actions = revocable ? h("span", { class: "row-buttons" }, h("button", { class: "sm ghost", onclick: () => revokeSecret(i) }, "Revoke"), btn) : btn;
    return h("li", {}, dotSlot(blocks), tagCol(i), h("div", { class: "grow" }, h("span", {}, secretName(i)), sub), actions);
  };
  const allow = (i) => api(`/capabilities/${enc(id)}/grants/approve`, { method: "POST", body: { grant: i.grant } }).then(() => (toast("Allowed"), refresh()), fail);
  const revokeSecret = (i) => api(`/capabilities/${enc(id)}/grants/revoke`, { method: "POST", body: { grant: i.grant } }).then(() => (toast("Revoked secret access", { dot: "" }), refresh()), fail);
  const deny = (i) => api(`/capabilities/${enc(id)}/grants/decline`, { method: "POST", body: { grant: i.grant } }).then(() => (toast("Said no, so it won't ask again for this version."), refresh()), fail);
  const grantRow = (i) => {
    if (i.kind === "secret") return secretRow(i);
    // An ask to an app that isn't installed waits for it: nothing to allow yet (#653), so no Deny or Allow.
    if (cap.status?.waitingGrants?.includes(i.grant)) {
      const t = (cap.status.notInstalled ?? []).find((n) => n.id === i.target || n.answeredBy === i.target);
      // Named as Official Apps name it ("Running Log"), never by its id, as on Info (#653).
      const refOf = (x) => (t?.name ? dependencyRef(t, 20) : capRef(all.get(x), x));
      return h("li", {}, dotSlot(false), tagCol(i), h("div", { class: "grow" }, grantText(i, all, { refOf }), h("span", { class: "sub" }, `The ${t?.connection ? "connection" : "app"} isn't installed.`)));
    }
    const waiting = !i.approved;
    // A site wraps on a phone, never cut: the whole address is what the owner allows. It breaks after a dot
    // ("login." / "example.com"), never inside a name, unless one name alone is wider than the line.
    const site = (host) => host.split(".").flatMap((part, n, all) => (n < all.length - 1 ? [`${part}.`, h("wbr")] : [part]));
    const text = i.kind === "host" ? (i.host ? h("span", { class: "mono site-wrap" }, ...site(i.host)) : grantText(i, all)) : grantText(i, all);
    // A site from a setting that names none yet has nothing to allow: the ask, what it waits for, and Set…, as on an app's
    // page. The dot is on the setting's box, or here when the box holds a value that names no site (siteWaits).
    if (unnamedSite(i)) return h("li", {}, dotSlot(siteWaits(i)), tagCol(i), h("div", { class: "grow" }, text, h("span", { class: "sub" }, UNNAMED_SITE)), h("button", { class: "sm", onclick: () => grantsSheet(id).then(refresh) }, "Set…"));
    const actions = waiting && (i.kind === "host" || i.kind === "capability") ? [!declined.has(i.grant) && h("button", { class: "sm ghost", onclick: () => deny(i) }, "Deny"), h("button", { class: "sm primary", onclick: () => allow(i) }, "Allow")] : waiting && h("button", { class: "sm primary", onclick: () => grantsSheet(id).then(refresh) }, "Allow…");
    return h("li", {}, dotSlot(waiting && !declined.has(i.grant)), tagCol(i), h("div", { class: "grow" }, text, waiting && h("span", { class: "sub" }, declined.has(i.grant) ? "Not allowed" : "Asked for, not allowed yet")), actions);
  };
  const ordered = [...items.filter((i) => i.kind === "secret"), ...items.filter((i) => i.kind !== "secret")];
  const allowed = section("Allowed to", h("ul", { class: "list allowed-rows" }, ordered.length ? ordered.map(grantRow) : h("li", {}, h("span", { class: "dot ok" }), h("span", { class: "grow muted" }, "Needs nothing outside itself"))), { order: 2 });

  // Settings: #666's boxes, each saved when the owner leaves it; one that couldn't save turns red, with Try again.
  const config = cap.authorization?.config ?? [];
  // Each box says whether it holds something not saved, for a return to the page (below).
  const unsaved = [];
  const box = (x) => {
    // A suggested value opens in the box, for the owner to confirm by leaving it (ABI 2.6), as in the setup sheet.
    // A setting with nothing stored is marked: a warn dot by its name and "Not set yet" under its box, a status (Needs
    // setup in the head names nothing). A suggested value in the box isn't stored, so it's marked too, as "Not saved
    // yet" (the box isn't empty), until the box is left: then it's saved, the page is drawn again, and the mark goes.
    // A marked box has no placeholder: the example in its description read as a value. (A site setting whose stored value isn't a host is missing as well, but it has a
    // value, so it isn't marked "Not set yet".) Named as the Allow sheet names it (its description without its
    // example), never by the variable.
    const missing = cap.status.missingConfig.includes(x.name);
    const unset = missing && x.value === null;
    const input = h("input", { type: "text", value: x.value ?? x.suggested ?? "", placeholder: unset ? "" : settingExample(x.description), autocomplete: "off", spellcheck: false });
    const field = h(
      "label",
      { class: "field" },
      h("span", { class: "label" }, unset && h("span", { class: "dot warn", "aria-hidden": "true" }), settingLabel(x.description, x.name)),
      input,
      unset && h("span", { class: "small warn-text setting-missing" }, x.suggested ? "Not saved yet" : "Not set yet"),
    );
    let saved = x.value ?? "";
    // A suggested value isn't stored until the owner leaves its box: then it is, changed or not.
    let stored = x.value !== null;
    // One still missing, or one a site is read from: the head, its health and Allowed to are drawn again once it's saved.
    const redraw = missing || (cap.requires?.hosts ?? []).includes(`config:${x.name}`);
    // A suggested value still in its box, untouched, isn't something the owner typed.
    const shown = input.value;
    // Leaving a changed box fires both change and blur: the one save in flight answers both.
    let saving = null;
    const store = () => (saving ??= save().finally(() => (saving = null)));
    const unfail = () => (field.classList.remove("failed"), field.querySelector(".field-error")?.remove());
    // What was typed and a save that failed stay when the page is drawn again (#1014).
    const kept = keepTyped(typedKey(id, `config:${x.name}`), input, saved, (line) => {
      unfail();
      field.classList.add("failed");
      field.append(h("span", { class: "field-error", role: "alert" }, h("span", {}, line), h("button", { type: "button", onclick: () => store() }, "Try again")));
    }, { thing: () => [`${settingLabel(x.description, x.name)} for `, ...ownerOf(cap, id)], retry: () => store() });
    const save = async () => {
      // What's stored, typed back after a failed save: nothing to save, and nothing failed.
      unfail();
      kept.trying();
      const value = input.value;
      if (value === saved && stored) return void kept.drop();
      try {
        const r = await api(`/capabilities/${enc(id)}/config/${enc(x.name)}`, { method: "PUT", body: { value } });
        saved = value;
        stored = true;
        kept.saved(value);
        // Another site than the one allowed: the save took its Allow off (the owner, 2027-01-01), or the site still waits
        // from an earlier save. The Allow sheet opens with the new site at once, over whatever page the owner is on by then
        // (this one, or the one they went to: the exception grantsSheet's comment names). A page that shows connection state
        // (this one, another app's Info, Connections, Home) is drawn again under it and once it closes, so it says what
        // changed (Connections: needs setup). Any other page isn't: an app's page would load its screen again and lose
        // what the owner had typed there (hewn #327, #335).
        if (r?.waits?.length) {
          const shows = () => /^#?\/?(connections|c\/[^/?]+)?\/?(\?|$)/.test(location.hash);
          const drawn = () => (invalidateCaps(), pollInbox(), shows() && route());
          drawn();
          return void grantsSheet(id).then(drawn, fail);
        }
        if (redraw) return refresh();
        invalidateCaps();
      } catch (e) {
        kept.failed(`Couldn't save${e.message ? `: ${e.message}` : ""}`, e.message);
      }
    };
    // Not on a draw, only when the owner leaves the box (keepTyped).
    const left = kept.left(store);
    input.addEventListener("change", left);
    // Put back from a draw before: leaving the box saves it, as a change to it would (focus moved to the new box
    // fires no change).
    if ((!stored && input.value) || kept.restored) input.addEventListener("blur", left);
    unsaved.push(() => field.classList.contains("failed") || input.value !== (stored ? saved : shown));
    return field;
  };
  const settings =
    (signIn || config.length > 0) &&
    section(
      "Settings",
      [
        // Where the owner signs in, so where a missing sign-in is marked (the secrets it fills, under Allowed to, aren't).
        signIn && h("ul", { class: "list" }, h("li", {}, missingSecrets.size > 0 && h("span", { class: "dot warn", "aria-hidden": "true" }), h("div", { class: "grow" }, h("span", {}, "Sign-in"), h("span", { class: missingSecrets.size ? "sub warn-text" : "sub" }, missingSecrets.size ? "Not signed in" : "Signed in")), h("button", { class: missingSecrets.size ? "sm primary" : "sm", onclick: () => signInDialog(id).then((ok) => ok && again()) }, missingSecrets.size ? "Sign in" : "Sign in again"))),
        config.length > 0 && h("div", { class: "form-grid" }, config.map(box)),
      ],
      { order: 3 },
    );

  view(
    backBar("Connections", "#/connections", toolActions(c, { rename: () => inlineRename(c, name), extra: shareButton(c) })),
    sandboxNotice(),
    h(
      "main",
      { class: "column info info-page" },
      h(
        "div",
        { class: "info-head" },
        appIcon(c, { size: 64 }),
        h(
          "div",
          { class: "grow col" },
          h("h1", { class: "title-xl" }, name),
          linkHost(cap.link ?? "") && h("a", { class: "connection-link small", href: cap.link, target: "_blank", rel: "noopener noreferrer" }, linkHost(cap.link), " ↗"),
          healthLine,
        ),
        needsSetup && h("button", { class: "primary", onclick: () => grantsSheet(id).then(again) }, "Set up"),
      ),
      update && updateBand(update),
      h(
        "div",
        { class: "info-sections" },
        h(
          "div",
          { class: "info-col" },
          section(
            "Operations",
            h(
              "ul",
              { class: "list" },
              // The health check is the line under its name, said once there (#673), so it isn't listed here too.
              ops.filter((o) => o.name !== "health").map((op) => operationRow(id, op, all)),
            ),
            { order: 1 },
          ),
          allowed,
          settings,
          agentsSection(c, agents, 4),
        ),
        h(
          "div",
          { class: "info-col" },
          section("Used by", cap.usedBy?.length ? h("div", { class: "row tight wrap info-used-by" }, cap.usedBy.map((u) => chip(all.get(u.id) ?? { id: u.id, name: u.name }, undefined, { href: `#/c/${enc(u.id)}` }))) : h("div", { class: "muted small info-used-by" }, "Nothing yet"), { order: 5 }),
          recentCalls(id, calls, all, 6),
        ),
      ),
    ),
  );
  // Not working (broken, refused or expired): checked again when the owner comes back to the page (from Telegram, after
  // Start), not on a timer. The page is drawn again whole, so a secret row the check marked Refused is drawn anew too.
  // Coming back is the tab shown again, or the window taking the focus again (paired from a phone while the tab stayed
  // in view).
  // What the owner typed into a setting's box and hasn't saved stays: while a box differs from what's stored or
  // couldn't save, a return draws nothing, and the next return checks again. An open sheet holds the check too:
  // Replace… and Allow… draw the page themselves as they close, so the page is drawn once, and after another (Sign in,
  // Share…) the next return checks. The focus alone doesn't hold it: saved with Enter, the focus stays in the box, and
  // a draw takes only the caret. A skipped return isn't made up for when the box is left: a draw then could take away
  // the button the owner is clicking.
  const stop = () => (document.removeEventListener("visibilitychange", back), removeEventListener("focus", back));
  const waits = () => unsaved.some((u) => u()) || !!document.querySelector("dialog[open]");
  const back = () => {
    if (document.hidden || waits()) return;
    stop();
    if (here()) again();
  };
  onLeave(stop);
  api(`/capabilities/${enc(id)}/health`)
    .then((hl) => {
      if ((hl.status === "broken" || hl.status === "expired") && here()) (document.addEventListener("visibilitychange", back), addEventListener("focus", back));
      // A secret the service refused: Refused, as on Connections; a sign-in that ran out: Expired (#674).
      const refused = hl.status === "expired" && !signIn;
      const [dot, word] = healthWords(hl.status, { signIn }) ?? ["warn", hl.status];
      // Connected: the word and what it reaches (its detail), nothing more (#673). One that fails says when it was
      // checked too, for the owner to tell an old failure from a new one.
      const ok = hl.status === "connected";
      // Set up and not working: the check again, by the status, whenever the owner asks (#1014). It also stands in for
      // the check a return to the page skips while a box holds what was typed: the page is drawn again, and what was
      // typed stays (keepTyped).
      // A second press while the page is being made again would start a second draw and a second check: the button
      // takes one press.
      const checkAgain = () => h("button", { class: "sm", onclick: (e) => ((e.currentTarget.disabled = true), again()) }, "Check again");
      // Refused: a red Refused under the name, then what the check said (it can say what to do: "Paste the secret of
      // @old…") and when it ran, each a line of its own. With one secret, it's that one the service refused: its row says
      // who refused it, and Replace… is its main button (#674).
      if (refused) {
        put(healthLine, h("div", { class: "col" }, h("span", { class: "row tight" }, h("span", { class: "pill danger with-dot" }, "Refused"), checkAgain()), hl.detail && h("span", { class: "faint" }, withLinks(hl.detail)), h("span", { class: "faint" }, `Checked ${ago(hl.checkedAt)}`)));
        if (keyRows.size === 1) {
          const [, row] = [...keyRows][0];
          row.sub.className = "sub danger-text";
          row.sub.textContent = `Refused by ${cap.name}`;
          row.btn.className = "sm primary";
        }
      } else if (hl.status === "needs_setup") {
        // Needs setup is worked out now, not checked: one state, the one Set up acts on. What it waits on is in the
        // rows below (the secret, the setting, the ask). A stop no row shows (suspended, a version this Hewn can't run,
        // operations it depends on gone) keeps its reason here, as nothing else on the page says it.
        const noRow = cap.status.suspended || cap.status.unsupportedAbi || cap.status.missingDependencies?.length > 0;
        put(healthLine, noRow && hl.detail ? h("div", { class: "col" }, h("span", { class: "row tight" }, h("span", { class: `dot ${dot}` }), word), h("span", { class: "faint" }, hl.detail)) : [h("span", { class: `dot ${dot}` }), word]);
      } else
        // The word, then what it says and when it was checked, each a line of its own (one sentence a line), said only here.
        // What it says shows whole, as it can carry something to act on (Telegram's pairing link). Connected: the word and
        // what it reaches.
        put(
          healthLine,
          ok
            ? [h("span", { class: `dot ${dot}` }), word, hl.detail && h("span", { class: "faint clip-1" }, hl.detail)]
            : h("div", { class: "col" }, h("span", { class: "row tight" }, h("span", { class: `dot ${dot}` }), word, checkAgain()), hl.detail && h("span", { class: "faint" }, withLinks(hl.detail)), h("span", { class: "faint" }, `Checked ${ago(hl.checkedAt)}`)),
        );
    })
    .catch((e) => put(healthLine, h("span", { class: "dot danger" }), e.message));
}

/**
 * A health line's words with each web address in them a link, as written ("t.me/hewn_bot?start=K3X9" opens Telegram), so
 * the owner can act on it there. Only an address with a "/" after its name (a path, or a bare "/"). One written with
 * its scheme goes to that address, http:// too (#1014); one without goes to https. A full stop or comma after it stays text.
 * A "\n" in them starts a new line (one sentence a line, #1017).
 */
const withLinks = (text) => (text.includes("\n") ? text.split("\n").map((line) => h("span", { style: { display: "block" } }, linked(line))) : linked(text));
const linked = (text) =>
  text.split(/((?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}\/(?:[^\s]*[^\s.,;:!?)])?)/i).map((part, k) => (k % 2 ? h("a", { class: "link", href: /^https?:\/\//i.test(part) ? part : `https://${part}`, target: "_blank", rel: "noopener noreferrer" }, part) : part));
