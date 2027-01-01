// SPDX-License-Identifier: AGPL-3.0-or-later
// The Inbox (Needs you, Building, Recent), behind the bell in the top bar, and the banner for an
// agent blocked on a destructive call.
import { api, appIcon, BRAND, cadenceWords, callerOf, bundleTile, capRef, caps, dependencyRef, changelogAt, opWords, commandBlock, confirmDialog, enc, fail, h, pixelGlyph, rowCells, scheduleDetail, skeleton, toast, toastRegion } from "../kit.js";
import { activityRow, groupItems } from "./activity.js";
import { agentRequestSheet, agentTile, confirmationSheet, providerTile } from "./agents.js";
import { waitingPill } from "./build.js";
import { brandTile, go, goAfter, put, routeAgain } from "./frame.js";
import { BELL } from "./glyphs.js";
import { grantsSheet, signInDialog } from "./grants.js";
import { lookBody } from "./secret-words.js";
import { usageAsk } from "./settings.js";
import { updatesNotNow, updatesSheet } from "./hub.js";
import { buildingLabel } from "./home.js";
import { keySheet } from "./models.js";
import { proposalSheet, schedulesSheet } from "./schedules.js";
import { toolModelSheet } from "./tool-model.js";
import { runnableOps } from "./tool.js";

export { closeInbox, inboxBtn, inboxPanel, pollInbox, toggleInbox };

// ---------- the Inbox: Needs you + Activity (replaces the builds chip, the Agents dot and Home's notices) ----------

const inboxCount = h("span", { class: "inbox-count", hidden: true });
const inboxBuilding = h("span", { class: "inbox-building", hidden: true, title: "Building" });
const inboxBtn = h("button", { class: "inbox-btn", "aria-label": "Inbox", "aria-haspopup": "dialog", "aria-expanded": "false", title: "Inbox (i)" }, pixelGlyph(rowCells(BELL)), inboxCount, inboxBuilding);
inboxBtn.addEventListener("click", (e) => (e.stopPropagation(), toggleInbox()));
const inboxPanel = h("div", { class: "menu inbox-panel", role: "dialog", "aria-label": "Inbox" });
let inboxData = { needs: [], building: [] };
let inboxTab = "needs";
/** Blocking calls already shown as a banner, so a dismissed one doesn't come back until it changes. */
// First among the toasts at the bottom, above any open sheet, once there's one to show.
const banner = h("div", { class: "toast blocking-banner", role: "alert", hidden: true });

/**
 * The notice after an upgrade, once the open Inbox showed it: seen, so it goes when that Inbox closes (however it
 * closes, also by leaving the page). Until then it counts on the badge. Hewn is told the version it showed, so an
 * upgrade while the Inbox was open still gets its own notice.
 */
let releaseShown = null;
// The usage counts' question went with it (#492): asked once, answered or not. `usageAnswered`: gone from this Inbox.
let usageShown = false;
let usageAnswered = false;
const releaseTold = () => {
  if (!releaseShown) return;
  const version = releaseShown;
  const askedUsage = usageShown;
  releaseShown = null;
  usageShown = false;
  api("/inbox/release", { method: "POST", body: { version, askedUsage } })
    .then(() => pollInbox())
    .catch(() => {});
};
// Leaving the page with the Inbox open: told all the same (a request that outlives the page).
addEventListener("pagehide", () => {
  if (inboxPanel.isConnected && releaseShown)
    fetch("/api/inbox/release", { method: "POST", keepalive: true, headers: { "x-hewn-ui": "1", "content-type": "application/json" }, body: JSON.stringify({ version: releaseShown, askedUsage: usageShown }) }).catch(() => {});
});
const closeInbox = (focus = false) => {
  const wasOpen = inboxPanel.isConnected;
  inboxPanel.remove();
  inboxBtn.setAttribute("aria-expanded", "false");
  if (focus) inboxBtn.focus();
  if (wasOpen) releaseTold();
};
function toggleInbox() {
  if (inboxPanel.isConnected) return closeInbox();
  inboxTab = "needs";
  document.body.append(inboxPanel);
  inboxBtn.setAttribute("aria-expanded", "true");
  renderInbox();
  pollInbox(true);
}
document.addEventListener("click", (e) => inboxPanel.isConnected && !inboxPanel.contains(e.target) && !inboxBtn.contains(e.target) && !e.target.closest?.("dialog, .menu.context") && closeInbox());
window.addEventListener("hashchange", () => closeInbox());

/** The icon for an Inbox row: the tool's, an agent's tile, or Hewn's own for Models. */
function needIcon(n, all, size = 36) {
  // A failed first install comes with its tile (`icon`, #1015): the app isn't installed to draw it.
  if (n.capabilityId) return appIcon(all.get(n.capabilityId) ?? { id: n.capabilityId, name: n.title, ...(n.icon ? { icon: n.icon } : {}) }, { size });
  // Updates: the first two tools' icons, one over the other.
  if (n.kind === "updates") return h("span", { class: "stack-icons" }, (n.capabilityIds ?? []).slice(0, 2).map((id) => appIcon(all.get(id) ?? { id, name: id }, { size })));
  if (n.kind === "agent") return agentTile(n.title, n.title, size);
  if (n.kind === "model-key") return providerTile(n.id, size);
  if (n.kind === "release") return brandTile(size);
  if (n.kind === "builder-sign-in") return agentTile("claude-code", n.title, size);
  // copy-ok: an icon glyph, not text
  return h("span", { class: "app-icon", style: { "--size": `${size}px`, "--s": 0 } }, n.kind === "spend" ? "$" : "·");
}

/** The need whose sheet is open: Review again opens no second one, and the banner stays away until it closes. */
let needOpen = null;

/** A row's line with the other app it names (`about`: "Wants to read Garmin (optional)") named with its glyph, as elsewhere. */
const aboutNamed = (n, all) => {
  // One that isn't installed comes with its name and Official icon (`about.name`, `about.icon`), drawn as Official Apps draw
  // it, "Telegram connection" for a connection, as on Info.
  const mine = n.about && all.get(n.about.capabilityId);
  const c = mine ?? (n.about?.name ? { id: n.about.capabilityId, name: n.about.name, icon: n.about.icon, connection: n.about.connection, deleted: n.about.deleted, answeredBy: n.about.answeredBy } : null);
  const at = c?.name ? n.detail.indexOf(c.name) : -1;
  return at < 0 ? n.detail : [n.detail.slice(0, at), mine ? capRef(c, n.about.capabilityId) : dependencyRef(c, 20), n.detail.slice(at + c.name.length)];
};

/** What a Needs-you row opens: its own sheet (or page). */
async function openNeed(n) {
  if (needOpen) return;
  needOpen = n;
  // The banner stays away while any of its sheets is open: its Review opens no second one, and closing a sheet the owner
  // is in (a model sheet may hold a typed secret) loses what they typed (the steward on round 2). It shows once that closes.
  banner.hidden = true;
  // Home again once the need is dealt with, if that's where it started and still is; a page it opens after a request,
  // only from there too (hewn #346).
  let again = () => {};
  try {
    again = routeAgain({ once: true });
    const goOn = goAfter();
    closeInbox();
    if (n.kind === "grant") await grantsSheet(n.capabilityId);
    else if (n.kind === "connection" && n.action === "Sign in") await signInDialog(n.capabilityId);
    // What a connection's health check says (its key refused, its service not answering): Connections, at its row.
    else if (n.kind === "connection" && n.health) go(`#/connections?c=${enc(n.capabilityId)}`);
    else if (n.kind === "connection") await grantsSheet(n.capabilityId);
    else if (n.kind === "build" || n.kind === "review") go(`#/b/${enc(n.buildId)}`);
    else if (n.kind === "agent") {
      const p = (await api("/agents/pending")).find((x) => x.id === n.id);
      if (p) await agentRequestSheet(p);
    } else if (n.kind === "confirmation") {
      const c = (await api("/confirmations")).find((x) => x.id === n.id);
      if (c) await confirmationSheet(c);
    } else if (n.kind === "schedule") {
      const x = (await api("/schedules")).find((s) => s.id === n.id);
      if (x?.status === "paused") {
        const cap = await api(`/capabilities/${enc(x.capabilityId)}`);
        await schedulesSheet({ ...((await caps()).get(x.capabilityId) ?? {}), ...cap }, runnableOps(cap));
      } else if (x) await proposalSheet({ ...x, by: n.by });
    } else if (n.kind === "model") {
      const c = (await caps(true)).get(n.capabilityId);
      if (n.action === "Replace…" && c) await toolModelSheet(c, { replace: true });
      else await grantsSheet(n.capabilityId);
    } else if (n.kind === "builder-model" || n.kind === "builder-sign-in") go("#/settings/ai");
    else if (n.kind === "key-lock") {
      // Whether the agent may build again. The build it's about is in the Inbox too: its log says where the key was.
      const who = n.agentName ?? n.agentId;
      const ok = await confirmDialog({
        title: `Let ${who} build again?`,
        body: lookBody(n, who),
        confirm: "Let it build again",
        cancel: "Not now",
      });
      if (ok) {
        await api(`/agents/${enc(n.agentId)}/key-lock`, { method: "DELETE" });
        toast(`${who} can build again`);
        pollInbox(true);
      }
    }
    // Suspended: the tool's page says why, with Resume.
    else if (n.kind === "suspended") go(`#/c/${enc(n.capabilityId)}`);
    else if (n.kind === "updates") await updatesSheet();
    else if (n.kind === "model-key") {
      await keySheet(await api("/models"), n.id);
    }
    else if (n.kind === "spend") {
      const c = n.capabilityId && (await caps()).get(n.capabilityId);
      if (c) await toolModelSheet(c);
      else goOn("#/settings/ai/models");
    }
  } catch (e) {
    fail(e);
  } finally {
    needOpen = null;
  }
  pollInbox();
  if (location.hash === "" || location.hash === "#/") again();
}

/** One Activity row, compact (the Inbox's Recent). */
function recentRow(i, all) {
  const g = groupItems([i])[0];
  const li = activityRow(g, all, true);
  li.classList.add("small");
  return li;
}

async function renderInbox() {
  if (!inboxPanel.isConnected) return;
  const all = await caps().catch(() => new Map());
  const { needs, building, recent } = inboxData;
  const tab = (key, label) => h("button", { "aria-pressed": String(inboxTab === key), onclick: (e) => (e.stopPropagation(), (inboxTab = key), renderInbox(), key === "activity" && pollInbox(true)) }, label);
  const head = h("div", { class: "inbox-head" }, h("div", { class: "segmented" }, tab("needs", ["Needs you", h("span", { class: "count" }, String(needs.length))]), tab("activity", "Activity")), h("a", { class: "link sm", href: "#/activity" }, "All activity ›"));
  // The notice after an upgrade asks for nothing: the row opens the changelog in a new tab (as About's "What's new ›").
  // Shown here, it's seen: it goes when this Inbox closes (opening it closes it too), until the next upgrade.
  const releaseRow = (n) => {
    releaseShown = n.id;
    // At its version's heading (the page's top if it hasn't one yet).
    const open = () => (window.open(changelogAt(n.id), "_blank", "noopener"), closeInbox());
    return h(
      "div",
      { class: "inbox-row link release-row", role: "link", tabindex: 0, "aria-label": `${n.title}, what's new, in a new tab`, onclick: open, onkeydown: (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), open()) },
      h("span", { class: "dot" }),
      needIcon(n, all),
      h("div", { class: "grow" }, h("span", { class: "title" }, n.title), h("span", { class: "small muted clip-1" }, n.detail)),
      h("span", { class: "faint", "aria-hidden": "true" }, "↗"),
    );
  };
  // Under the notice after an update, once: the usage counts' question, answered here (#492). Not now leaves it
  // unanswered, and unanswered sends nothing.
  const usageRow = () => {
    usageShown = true;
    const done = () => ((usageAnswered = true), row.remove());
    const yes = h("button", { class: "sm primary" }, "Send them");
    yes.addEventListener("click", async () => {
      yes.disabled = true;
      try {
        await api("/settings", { method: "PUT", body: { usageCounts: true } });
        toast("Anonymous usage counts are on.");
        done();
      } catch (e) {
        yes.disabled = false;
        fail(e);
      }
    });
    const row = h(
      "div",
      { class: "inbox-row usage-ask", role: "group", "aria-label": "Send anonymous usage counts?" },
      h("span", { class: "dot" }),
      h("div", { class: "grow" }, h("span", { class: "title" }, "Send anonymous usage counts?"), h("span", { class: "small muted" }, usageAsk())),
      h("div", { class: "row tight" }, h("button", { class: "sm", onclick: done }, "Not now"), yes),
    );
    return row;
  };
  // After an update across 0.5.0, on a Hewn that doesn't have Get started: a row that opens Get started's page in
  // Official Tools, with Install. Nothing is installed until the owner installs it there. It stays when the notice
  // goes; opened, it goes too.
  const getStartedRow = (n) => {
    const add = () => (api("/inbox/get-started", { method: "POST" }).then(() => pollInbox()).catch(() => {}), closeInbox(), go(`#/new/apps/${enc(n.getStarted.id)}?install=1`));
    return h(
      "div",
      { class: "inbox-row link get-started-row", role: "button", tabindex: 0, "aria-label": `Add ${n.getStarted.name} from Official Apps`, onclick: add, onkeydown: (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), add()) },
      h("span", { class: "dot" }),
      bundleTile(n.getStarted, 36),
      // Named with its glyph, as capRef does; from its card, since it isn't installed.
      h("div", { class: "grow" }, h("span", { class: "title" }, h("span", { class: "cap-ref" }, bundleTile(n.getStarted, 16), h("span", {}, n.getStarted.name)), " is in Official Apps"), h("span", { class: "small muted" }, "Set up Hewn step by step.")),
      h("span", { class: "small get-started-add", "aria-hidden": "true" }, `Add ${n.getStarted.name} ›`),
    );
  };
  // The whole row opens it; what it opens to stays in the row's label.
  const needRow = (n) =>
    n.kind === "release"
      ? [releaseRow(n), n.askUsage && !usageAnswered && usageRow()]
      : n.kind === "get-started"
        ? getStartedRow(n)
        : h(
      "div",
      { class: "inbox-row link", role: "button", tabindex: 0, "aria-label": `${n.title}: ${String(n.detail ?? "").replace(/\n/g, " ").replace(/[.:]$/, "")}. ${n.action}`, onclick: () => openNeed(n), onkeydown: (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), openNeed(n)) },
      h("span", { class: `dot ${n.severity}` }),
      needIcon(n, all),
      h(
        "div",
        { class: "grow" },
        h("span", { class: "title" }, n.title),
        // The sign-in row: the fact, then what to do, a line each (the command block under them).
        n.kind === "builder-sign-in" && n.detail?.includes("\n")
          ? h("span", { class: "small muted stack-sm" }, n.detail.split("\n").map((l) => h("span", {}, l)))
          : // A call that waits names where it came from with the app's glyph (#782's review).
            h("span", { class: `small muted ${n.command ? "" : "clip-1 inbox-detail"}` }, n.kind === "confirmation" && n.operation && !callerOf(n, all, { words: cadenceWords }).agent ? [opWords(n.operation), " ", ...callerOf(n, all, { words: cadenceWords }).from, " waits for you"] : aboutNamed(n, all)),
        // Only a terminal can do it (Claude Code's sign-in): the command, whole, to copy without opening the row.
        n.command && h("div", { class: "inbox-command", onclick: (e) => e.stopPropagation(), onkeydown: (e) => e.stopPropagation() }, commandBlock(n.command)),
      ),
      // Updates: Not now sets the row aside until Official Tools have a newer version (each tool's page still has Update).
      n.kind === "updates" && h("button", { class: "ghost sm upd-not-now", onclick: (e) => (e.stopPropagation(), updatesNotNow(n.capabilityIds ?? [])), onkeydown: (e) => e.stopPropagation() }, "Not now"),
      h("span", { class: "faint", "aria-hidden": "true" }, "›"),
    );
  const buildRow = (b) => {
    const c = all.get(b.capabilityId) ?? { id: b.capabilityId, name: b.name };
    const lit = b.step?.step === "tests" && b.tests?.total ? b.tests.passed / b.tests.total : 0;
    // The whole row opens the build.
    return h(
      "a",
      { class: "inbox-row link", href: `#/b/${enc(b.buildId)}` },
      h("span", { class: "dot live" }),
      appIcon(c, { size: 36, progress: lit, waiting: !lit }),
      h("div", { class: "grow" }, h("span", { class: "title" }, b.name), b.status === "waiting" ? h("span", { class: "row tight" }, waitingPill(b)) : h("span", { class: "small muted" }, buildingLabel({ ...(b.step ?? {}), tests: b.tests }))),
      h("span", { class: "faint", "aria-hidden": "true" }, "›"),
    );
  };
  const recentList = (n) => (recent ? h("ul", { class: "list inbox-recent" }, recent.slice(0, n).map((i) => recentRow(i, all))) : skeleton("70%", "50%"));
  put(
    inboxPanel,
    head,
    inboxTab === "needs"
      ? [
          needs.length ? needs.map(needRow) : h("div", { class: "inbox-row muted small" }, "Nothing needs you."),
          building.length > 0 && [h("hr"), h("div", { class: "eyebrow inbox-eyebrow" }, "Building"), building.map(buildRow)],
          h("hr"),
          h("div", { class: "eyebrow inbox-eyebrow" }, "Recent"),
          recentList(3),
        ]
      : recentList(6),
  );
}

let inboxTimer = null;
/** `refresh`: the Inbox's own timer (see api), not something the owner did. */
async function pollInbox(withRecent = false, { refresh = false } = {}) {
  clearTimeout(inboxTimer);
  if (!document.hidden) {
    const next = await api(`/inbox${inboxPanel.isConnected || withRecent ? "?recent=1" : ""}`, { refresh }).catch(() => null);
    if (next) {
      next.needs = next.needs.map((x) => ({ ...x, detail: scheduleDetail(x) }));
      inboxData = { ...next, recent: next.recent ?? inboxData.recent };
      const n = next.needs.length;
      inboxCount.hidden = !n;
      inboxCount.textContent = String(n);
      inboxCount.classList.toggle("danger", next.needs.some((x) => x.severity === "danger"));
      inboxBuilding.hidden = !next.building.length;
      inboxBtn.setAttribute("aria-label", n ? `Inbox, ${n} need${n === 1 ? "s" : ""} you` : "Inbox");
      const waiting = next.needs.filter((x) => x.kind === "confirmation");
      showBanner(waiting, await caps().catch(() => new Map()));
      // Agents waiting on you, in the tab's title. Kept up to date only while the tab is visible: a hidden tab makes
      // no requests, so its title keeps the count it had.
      document.title = waiting.length ? `(${waiting.length}) ${BRAND}` : BRAND;
      renderInbox();
      // For a page that follows builds (a tool's page: one of its builds ended).
      dispatchEvent(new CustomEvent("hewn:inbox", { detail: next }));
    }
  }
  inboxTimer = setTimeout(() => pollInbox(false, { refresh: true }), inboxData.building?.length ? 4000 : 15000);
}

/** The one exception to "everything goes to the Inbox": an agent blocked on a destructive call. */
function showBanner(blocking, all) {
  if (!blocking.length || needOpen) return (banner.hidden = true);
  const first = blocking[0];
  // An agent waits itself. A call from anywhere else is the subject: where it came from, with the app's glyph.
  const caller = callerOf(first, all, { words: cadenceWords, name: first.detail.replace(/ wants to run .*$/, "") });
  put(banner, h("span", { class: "dot danger" }), h("span", {}, ...(caller.agent ? [caller.agent, " is waiting for you"] : [first.operation ? opWords(first.operation) : "A call", " ", ...caller.from, " waits for you"])), h("button", { class: "sm", onclick: () => openNeed(first) }, "Review"));
  banner.hidden = false;
  toastRegion().prepend(banner);
}
