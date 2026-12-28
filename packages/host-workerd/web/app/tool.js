// SPDX-License-Identifier: AGPL-3.0-or-later
// An opened tool (its own UI, or the Run view) and the change drawer beside it.
import { hitlTag, api, appIcon, capRef, caps, confirmDialog, enc, errorBox, fail, failFold, forkedPill, h, oneStop, runFailure, invalidateCaps, isOutdated, loaderAfter, offerReload, dependencyButton, notReadyLine, notReadyTone, opWords, setWallpaper, skeleton, tintOf, toast, verChip } from "../kit.js";
import { themeNow, withTheme } from "./appearance.js";
import { buildJobs, catalogOf, jobPicker } from "./agents.js";
import { allowSheet, readAllowAsk } from "./allow.js";
import { buildPanel } from "./build.js";
import { changeReady, connectService, installReady, openReady } from "./connect-service.js";
import { installOnItsWay } from "./install-wait.js";
import { bar, glassBack, homeMark, hues, loadSettings, onLeave, put, rewriter, routeAgain, sandboxNotice, setSettings, stillHere, view } from "./frame.js";
import { connectDialog } from "./connect.js";
import { addressSheet, backupFolderSheet, modelKeySheet, passkeySheet } from "./setup-sheets.js";
import { grantsSheet } from "./grants.js";
import { askFeedbackOnOpen, inThread, intakeView } from "./intake.js";
import { screenGate } from "./screen-gate.js";
import { usageQuestion } from "./settings.js";
import { shareButton } from "./share.js";
import { askFix, changeHref, fixButton, inlineRename, moreMenu, rollbackTo, wideOnly } from "./tool-actions.js";

export { appBar, appPage, field, runnableOps, runPage, sidePill };

// ---------- A4 opened tool, A5 Run view, and the change drawer (P1–P5) ----------

/**
 * Bar for an opened tool (its own UI, or the Run view): back, icon + name + version, Change… (pressed
 * while the drawer is open), Share… and •••, as Info has. On a phone, ••• alone (it holds the other two).
 * `preview`: a held build's preview (its version to be, if known): the same header, marked "v<N> PREVIEW", with
 * nothing that acts on the live tool; `back`: its review.
 */
function appBar(c, { onChange, preview, back, guide } = {}) {
  if (preview !== undefined) {
    const mark = h("span", { class: "row tight" }, preview && verChip(preview, { of: c }), h("span", { class: "pill info" }, "PREVIEW"));
    return { el: bar({ left: back ? glassBack("Review", back) : homeMark(), center: h("div", { class: "app-title" }, appIcon(c, { size: 28 }), h("span", {}, c.name), mark) }) };
  }
  const name = h("span", {}, c.name);
  // Its Change… (the bar's, or •••'s on a phone) opens the drawer: the tool stays as it is.
  const more = h("button", { "aria-label": "More", onclick: () => moreMenu(more, c, { rename: () => inlineRename(c, name), change: () => onChange?.() }) }, "•••");
  const change = h("button", { class: "wide-only", "aria-pressed": "false", onclick: () => onChange?.() }, "Change…");
  // The version in use (#672's chip), set again when a new one goes live on screen.
  // An installed app shows the number Info and Versions show: the one it came with, or its fork's, with "Forked" after
  // it once the owner changed it (#731: "Habits [v1] Forked").
  const version = h("span", { class: "pill ver", hidden: !c.version }, c.version ? `v${c.shown ?? c.version}` : "");
  const forked = forkedPill();
  forked.hidden = !c.forked;
  const el = bar({
    // Opened from Get started (#679): back goes to it, where it left off, whatever page came before (Official Apps,
    // a tool's page there), so an install from the guide returns to it.
    left:
      c.kind === "connection"
        ? glassBack(capRef(c, c.id), `#/c/${enc(c.id)}`)
        : guide
          ? [homeMark(), h("div", { class: "glass-bar" }, h("a", { href: `#/app/${GET_STARTED}` }, "‹ ", capRef(guide, GET_STARTED)))]
          : glassBack("Home", "#/"),
    center: h("div", { class: "app-title" }, appIcon(c, { size: 28 }), name, version, forked),
    right: h("div", { class: "glass-bar tool-actions" }, change, wideOnly(shareButton(c)), more),
  });
  const setVersion = (v, isFork = false) => ((version.textContent = `v${v}`), (version.hidden = false), (forked.hidden = !isFork));
  return { el, change, setVersion };
}

const DRAWER_WIDTH = "hewn.drawer.width";
// The drawer's usual width is its narrowest. The box's tools (Attach, Draft now, the model, Send) take two lines there.
const DRAWER_MIN = 420;
const drawerWidth = (w) => Math.round(Math.max(DRAWER_MIN, Math.min(w, window.innerWidth * 0.7, 960)));
/**
 * Drag `grip` (or press ← →) to set `el`'s width; it's kept for next time. A narrower window
 * narrows it, and the width comes back when there's room again.
 */
function resizable(el, grip) {
  let chosen = Number(localStorage.getItem(DRAWER_WIDTH)) || null;
  const fit = () => chosen && (el.style.width = `${drawerWidth(chosen)}px`);
  const set = (w) => ((chosen = drawerWidth(w)), fit());
  const keep = () => chosen && localStorage.setItem(DRAWER_WIDTH, String(chosen));
  fit();
  grip.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    document.body.classList.add("resizing");
    const move = (m) => set(window.innerWidth - m.clientX);
    // However the drag ends (let go, cancelled, the capture lost), the page is usable again
    // (while dragging, the tool's frame doesn't take the pointer), and the width is kept once.
    const end = () => {
      for (const [type, fn] of listeners) grip.removeEventListener(type, fn);
      document.body.classList.remove("resizing");
      keep();
    };
    const listeners = [["pointermove", move], ["pointerup", end], ["pointercancel", end], ["lostpointercapture", end]];
    for (const [type, fn] of listeners) grip.addEventListener(type, fn);
  });
  grip.addEventListener("keydown", (e) => (e.key === "ArrowLeft" || e.key === "ArrowRight") && (e.preventDefault(), set(el.offsetWidth + (e.key === "ArrowLeft" ? 40 : -40)), keep()));
  window.addEventListener("resize", fit);
  onLeave(() => (window.removeEventListener("resize", fit), document.body.classList.remove("resizing")));
}

/**
 * The change drawer beside an opened tool (P1). Opened on the tool, it is the tool's thread (#482): every turn, each
 * build in it as it runs (P3), "vN is ready" with Reload and Undo (P4) in its place, the box at its foot. Opened on a
 * new widgets, held work or a failed build: the intake as a component, then the build. The tool stays live on
 * the left. Closing it while a build runs is fine: the tile and the Inbox take over.
 */
function changeDrawer(c, q, { onReload, onClose, onPromoted, noUi = false, create = false, onSent }) {
  const body = h("div", { class: "drawer-body" });
  const close = h("button", { class: "ghost sm icon-only", "aria-label": "Close", onclick: () => onClose() }, "×");
  // Its left edge drags to make it wider or narrower; the width is kept (in this browser).
  const grip = h("div", { class: "drawer-grip", role: "separator", "aria-orientation": "vertical", "aria-label": "Drawer width", tabindex: 0 });
  const headTools = h("span", { class: "row tight" });
  // `create`: a new tool (Get started's Build path asks for it): the box where the owner describes one and sends it.
  const label = create ? h("span", { class: "eyebrow" }, "New app") : [h("span", { class: "eyebrow" }, "Change"), capRef(c)];
  const el = h("aside", { class: "drawer", "aria-label": create ? "New app" : `Change ${c.name}` }, grip, h("div", { class: "drawer-head" }, h("span", { class: "row tight" }, label), h("span", { class: "row tight" }, headTools, close)), body);
  resizable(el, grip);
  let intake = null;
  /** The versions a build's panel here said were ready ("vN is ready", with Reload): the page's note leaves them to it. */
  const said = new Set();
  /** A build's panel; in the thread, the box is under it already, so it offers no Change more. */
  const panelOf = (buildId, { inThread = false } = {}) =>
    buildPanel(buildId, {
      compact: true,
      onPromoted: (b) => {
        // A new tool: it's on Home now, and opens from here.
        if (create) return h("div", { class: "notice ok drawer-ready" }, h("span", { class: "grow" }, h("b", {}, "It's ready."), " It's on Home too."), h("a", { class: "btn sm primary", href: `#/app/${enc(b.capabilityId)}` }, "Open it"));
        if (b.resultVersion) said.add(b.resultVersion);
        onPromoted?.(b.resultVersion);
        const v = () => verChip(b.resultVersion ?? "?", { of: c });
        // In the thread, a line of the build's card (a row under its head); elsewhere, a notice of its own.
        const notice = h("div", { class: inThread ? "row drawer-ready" : "notice ok drawer-ready" });
        const more = () => !inThread && h("button", { class: "sm", onclick: showIntake }, "Change more");
        // Undone: say so (the notice no longer names the version that's gone).
        const undo = h("button", { class: "sm ghost", onclick: () => undoChange(c, b).then(() => (onReload(), put(notice, h("span", { class: "grow" }, h("b", {}, "Back to ", verChip((b.resultVersion ?? 2) - 1, { of: c }), ".")), more())), fail) }, "Undo");
        // Once reloaded, it says so (no Reload to press again), and offers the next change.
        const shown = () => put(notice, h("span", { class: "grow" }, h("b", {}, v(), " is open.")), more(), undo);
        put(notice, h("span", { class: "grow" }, h("b", {}, v(), " is ready."), " Reload to see it."), h("button", { class: "sm primary", onclick: () => (onReload(), shown()) }, "Reload"), undo);
        return notice;
      },
      inThread,
    });
  const showBuild = (buildId) => {
    intake = null;
    put(headTools);
    put(body, panelOf(buildId).el);
  };
  const showIntake = () => {
    intake = create
      ? intakeView({
          mode: "create",
          q: new URLSearchParams(),
          embedded: true,
          onBuilt: (b) => (invalidateCaps(), onSent?.(b), showBuild(b.buildId)),
          // Several at once: each is a tile on Home that fills in as it builds; the drawer goes, the tool stays open.
          onSeveral: onSent && ((bs) => (invalidateCaps(), onSent(bs[0]), onClose?.())),
        })
      : intakeView({
          mode: "modify",
          cap: c,
          q,
          embedded: true,
          // In the thread, a build stays in it; otherwise the drawer follows the build.
          onBuilt: (b, inThread) => (invalidateCaps(), inThread || showBuild(b.buildId)),
          // A panel draws itself again in its place now and then: the thread keeps the box it's in.
          thread: { build: (buildId) => h("div", {}, panelOf(buildId, { inThread: true }).el), building: c.building?.buildId },
        });
    put(body, intake.el);
    put(headTools, intake.startOver);
    setTimeout(() => intake?.focus());
  };
  // A change already building: the thread shows it; elsewhere (not a new tool), the drawer follows it.
  if (!create && c.building?.buildId && !inThread(q)) showBuild(c.building.buildId);
  else showIntake();
  // `says(v)`: one of its build panels said vN is ready (not a version made elsewhere: an agent's change, another device).
  return { el, focus: () => intake?.focus(), setText: (t) => intake?.setText(t), addText: (t) => intake?.addText(t), says: (v) => said.has(v) };
}

/** Undo a change from the drawer: back to the version before it (as Versions does). */
async function undoChange(c, b) {
  const from = (b.resultVersion ?? 1) - 1;
  if (from < 1) throw new Error("Nothing to go back to");
  await rollbackTo(c, from);
}

/**
 * The note that a newer version of the open tool is live (#110): "v3 is ready", with Reload, on the page. The bar's
 * version follows at once; the tool's own screen waits for Reload; the page never reloads itself. Said once per
 * version, unless the drawer showed the build that made it (its own notice says it then; closing the drawer without
 * Reload brings the note). `drawerSays(v)`: the drawer is open, and one of its build panels said vN is ready.
 */
function readyNote(c, { setVersion, reload, drawerSays }) {
  // The version the tool's screen shows (until Reload), the newest live one, and the newest the note was shown for.
  let onScreen = c.version ?? 0;
  let live = onScreen;
  let noted = onScreen;
  // The number the owner sees for it: the one an installed app came with, or its fork's (#672, #731), else its own.
  let shownAs = c.shown ?? live;
  let el = null;
  const drop = () => (el?.remove(), (el = null));
  const show = () => {
    if (live <= onScreen || live <= noted || drawerSays(live)) return;
    noted = live;
    drop();
    el = toast([verChip(shownAs), " is ready"], { action: ["Reload", () => ((el = null), reload())], ms: Infinity, dismiss: true });
  };
  /** Read the tool's live version; `reloaded`: the screen shows it now. */
  // `auto`: the Inbox's poll saw a build end (the page's own look, not the owner's).
  const refresh = async ({ reloaded = false, auto = false } = {}) => {
    invalidateCaps();
    const now = (await caps(true, { poll: auto }).catch(() => new Map())).get(c.id);
    if (!now?.version) return;
    live = now.version;
    shownAs = now.shown ?? live;
    setVersion(shownAs, !!now.forked);
    if (reloaded) (onScreen = noted = live), drop();
    else show();
  };
  // A build of this tool that was in flight ended (the Inbox's poll sees it go, `hewn:inbox`), or this tab is looked
  // at again (a build in another tab, or by an agent): see whether a newer version went live.
  let inFlight = new Set();
  const onInbox = (e) => {
    const now = new Set((e.detail?.building ?? []).filter((b) => b.capabilityId === c.id).map((b) => b.buildId));
    const ended = [...inFlight].some((id) => !now.has(id));
    inFlight = now;
    if (ended) void refresh({ auto: true });
  };
  const onVisible = () => !document.hidden && void refresh();
  window.addEventListener("hewn:inbox", onInbox);
  document.addEventListener("visibilitychange", onVisible);
  onLeave(() => (window.removeEventListener("hewn:inbox", onInbox), document.removeEventListener("visibilitychange", onVisible), drop()));
  /** The drawer's panel says vN is ready now: a note for it already up goes (closing the drawer brings it back). */
  const quiet = (v) => {
    if (noted !== v) return;
    drop();
    noted = v - 1;
  };
  return { refresh, show, quiet };
}

const GET_STARTED = "get-started";
/** Get started, when the tool was opened from it (`?guide=get-started`, #679) and it's installed: its back button goes there. */
const fromGuide = (q, all, id) => (q?.get("guide") === GET_STARTED && id !== GET_STARTED && all.get(GET_STARTED)?.version ? all.get(GET_STARTED) : null);

/** Opened tool or Run view with the drawer when ?change=1. Toggling it keeps the tool where it is. */
function withDrawer(c, q, main, { reload, rewrite, noUi = false, api: drawerApi = {}, guide = null }) {
  const { el: barEl, change, setVersion } = appBar(c, { onChange: () => toggle(), guide });
  const note = readyNote(c, { setVersion, reload, drawerSays: (v) => shown() && !!drawer?.says(v) });
  const layout = h("div", { class: "with-drawer" }, h("div", { class: "drawer-main" }, main));
  let drawer = null;
  const setUrl = (open) => {
    const p = new URLSearchParams(q);
    if (open) (p.set("change", "1"), ["m", "send", "fix"].forEach((k) => p.delete(k)));
    else for (const k of ["change", "m", "send", "widget", "from", "fix", "held", "failed"]) p.delete(k);
    rewrite(`#/${noUi ? "run" : "app"}/${enc(c.id)}${[...p].length ? `?${p}` : ""}`);
  };
  // Closing the drawer hides it: the conversation (and a build in progress) is there again on Change.
  const shown = () => !!drawer && drawer.el.style.display !== "none";
  const open = () => {
    if (!drawer) {
      drawer = changeDrawer(c, q, { onReload: reload, onClose: () => toggle(false), onPromoted: (v) => (v && note.quiet(v), void note.refresh()), noUi });
      layout.append(drawer.el);
    } else drawer.el.style.display = "";
    layout.classList.add("drawer-open");
    change.setAttribute("aria-pressed", "true");
    setUrl(true);
  };
  const toggle = (want = !shown()) => {
    if (want && !shown()) open();
    else if (!want && shown()) {
      drawer.el.style.display = "none";
      layout.classList.remove("drawer-open");
      change.setAttribute("aria-pressed", "false");
      // Opened on held work, or a failed build, and closed unsent: the next Change is an ordinary one, not built on it.
      const onHeld = q.has("held") || q.has("failed");
      for (const k of ["m", "send", "widget", "from", "fix", "held", "failed"]) q.delete(k);
      if (onHeld) (drawer.el.remove(), (drawer = null));
      setUrl(false);
      // Closed without Reload on a version it said was ready: the page says it now.
      note.show();
    } else drawer?.focus();
  };
  if (q.get("change") === "1") open();
  /** Open the drawer (if it isn't), with `text` in the composer when given; without, what's typed stays. */
  drawerApi.open = (text) => (toggle(true), text === undefined ? drawer?.focus() : drawer?.addText(text));
  // The box for a new tool, in a drawer of its own (Get started's Build path): "done" once a build starts from it,
  // "not-now" when it's closed before one did. The tool's own Change drawer steps aside meanwhile; asked again, the one
  // open goes (as closed).
  let newOne = null;
  drawerApi.openNew = () =>
    new Promise((resolve) => {
      if (shown()) toggle(false);
      newOne?.close();
      let built = false;
      const close = () => (drawer.el.remove(), newOne?.drawer === drawer && ((newOne = null), layout.classList.remove("drawer-open")), resolve(built ? "done" : "not-now"));
      const drawer = changeDrawer(c, q, { create: true, onReload: reload, onClose: close, onSent: () => ((built = true), resolve("done")) });
      newOne = { drawer, close };
      layout.append(drawer.el);
      layout.classList.add("drawer-open");
      setTimeout(() => drawer.focus());
    });
  return [barEl, layout, note.refresh];
}

/**
 * Open one of Hewn's own pages a tool's UI linked to (session.js posts it on the owner's click): in this tab, or a new
 * one as the link asked. Only the web client's pages (this host's `/`, a `#/…` address), only while the owner is in
 * the tool's frame and has just clicked (where the browser can tell), and never with words of the tool's in the box
 * (`m`) or a send (`send`): what the owner sends is theirs to write and to send.
 */
function openFromTool(m, frame) {
  let url;
  try {
    url = new URL(String(m.url), location.href);
  } catch {
    return;
  }
  if (url.origin !== location.origin || url.pathname !== "/" || url.search) return;
  if (document.activeElement !== frame || navigator.userActivation?.isActive === false) return;
  const [path, query] = url.hash.split("?");
  if (query !== undefined) {
    const p = new URLSearchParams(query);
    for (const k of ["send", "m"]) p.delete(k);
    url.hash = [...p].length ? `${path}?${p}` : path;
  }
  if (m.newTab === true) window.open(url.href, "_blank", "noopener");
  else location.assign(url.href);
}

/**
 * How far this Hewn is set up, for Get started's list (session.js `hewn.setup`, since Hewn 0.5.0): each step done or
 * not, never a value (no key, address or name). `connected`: the kinds of agent connected (the catalog's ids, a
 * desktop app as the agent it shares: "claude-code", "claude"…, "other" for one the catalog doesn't know), never a name.
 * `apps`: each Official App installed ("installed") or on its way ("installing"), by its id on the shelf, read from
 * Hewn each time, so a reload or a page kept by the browser shows how things are, not what the screen last saw. Only Get started as shipped with Hewn may ask; anything else is refused.
 * A step that has nothing to do here (a hosted Hewn's address, backups and usage counts) is left out.
 */
async function answerSetup(m, frame, shipped) {
  const answer = (result) => frame.contentWindow?.postMessage({ hewn: 1, type: "setup", id: m.id, result }, "*");
  if (!(await shipped())) return answer("refused");
  // `poll`: Get started looking again while an app installs: only `apps`, read as the page's own refresh (it doesn't
  // count as the owner's doing, and waits in a hidden tab).
  if (m.poll === true) return answer(await appsState({ refresh: true }).then((apps) => (apps ? { apps } : "refused"), () => "refused"));
  answer(await setupState().catch(() => "refused"));
}

/** The Official Apps installed ("installed") or on their way ("installing"), by shelf id; null when the shelf can't be read. */
function appsOf(hub, builds) {
  if (!Array.isArray(hub?.tools)) return null;
  const going = Array.isArray(builds) ? builds : [];
  return Object.fromEntries(hub.tools.filter((t) => t.kind !== "connection").flatMap((t) => (t.installed ? [[t.id, "installed"]] : installOnItsWay(going, t.id) ? [[t.id, "installing"]] : [])));
}
const appsState = async (o) => {
  const [hub, builds] = await Promise.all([api("/hub", o).catch(() => null), api("/builds?n=50&brief=1", o).catch(() => null)]);
  return appsOf(hub, builds);
};

/** Each setup step, done or not: read from what Hewn's own pages read (Settings, Agents, Remote access). */
async function setupState() {
  const [s, status, remote, jobs, models, agents, hub, builds] = await Promise.all([
    api("/settings"),
    api("/status").catch(() => ({})),
    api("/remote").catch(() => ({})),
    buildJobs().catch(() => null),
    api("/models").catch(() => null),
    api("/agents").catch(() => null),
    api("/hub").catch(() => null),
    api("/builds?n=50&brief=1").catch(() => null),
  ]);
  const hosted = !!s.hosted;
  const chosen = hosted || (["builder", "intake"].every((k) => s.jobsChosen?.includes(k)) || s.firstRunDone === true);
  const builder = jobs?.tools.find((t) => t.name === s.builder);
  // `hosted`: a hosted Hewn, where Get started leaves out what's managed there (#491).
  const state = { builder: hosted || (chosen && !!jobs?.ready(builder)), agents: (status.agents ?? 0) > 0, passkey: (remote.passkeys?.length ?? 0) > 0, hosted };
  // The Official Apps installed or on their way: Start with something ready shows each as it is.
  const apps = appsOf(hub, builds);
  if (apps) state.apps = apps;
  // Which kinds of agent are connected (F4): Get started marks their rows Connected.
  if (Array.isArray(agents)) state.connected = [...new Set(agents.map((a) => (a && typeof a.id === "string" ? catalogOf(a) : null)).map((c) => (c ? c.shares ?? c.id : "other")))];
  // Hosted: models, the address and backups are the host's.
  if (!hosted) {
    const docker = status.docker === true;
    // What's left of the builder is Claude Code's sign-in, which only a terminal does: Get started prints the command.
    // Not when Hewn's home isn't the usual one (its command then names it): Settings shows that one in full.
    const signIn = chosen && !state.builder && builder?.name === "claude" && builder.found && builder.loggedIn === false && (docker || builder.command === "hewn builder sign-in claude");
    // Hewn in the background: left out when `hewn service install` in a new terminal would set up another Hewn (this
    // one has a home or port of its own), as the sign-in above is.
    if (status.background === true || status.usualService !== false) state.background = status.background === true;
    // Where Hewn runs and where the secrets key is kept, for the screen's words: a kind of place, never a path.
    const KEYS = ["keychain", "libsecret", "file", "given"];
    Object.assign(state, { mac: status.mac === true, ...(KEYS.includes(status.secretsKey) ? { secretsKey: status.secretsKey } : {}) });
    Object.assign(state, { builderSignIn: !!signIn, docker, modelKey: !!models?.providers?.some((p) => p.keySet), publicAddress: !!remote.url, backupFolder: !!s.backupDir, usageCounts: typeof s.usageCounts === "boolean", usageAsked: s.usageAsked === true });
  }
  return state;
}

/**
 * The steps whose sheet Get started may ask for (hewn.ask), each with the setup step it finishes and how it opens:
 * the sheets Settings, Agents and Models open. What the owner sets there never reaches the tool.
 */
const STEP_SHEETS = {
  agent: ["agents", () => connectDialog()],
  modelKey: ["modelKey", () => modelKeySheet()],
  publicAddress: ["publicAddress", async () => addressSheet(await api("/remote").catch(() => null))],
  passkey: ["passkey", () => passkeySheet()],
  backupFolder: [
    "backupFolder",
    async () => {
      const [s, backups] = await Promise.all([api("/settings"), api("/backups").catch(() => null)]);
      const change = await backupFolderSheet(s, backups);
      if (change) setSettings(await api("/settings", { method: "PUT", body: change }));
    },
  ],
};
/** One of Hewn's sheets open at Get started's ask (its ask's name): a second ask meanwhile is refused. */
let sheetOpen = null;

/**
 * One of Hewn's sheets an install from Get started opens (its install sheet, or the Allow sheet once it's live): open
 * only when no other is, and held meanwhile. What `open` resolves with, or undefined when another sheet is open.
 */
const installSheetOpen = async (open) => {
  if (sheetOpen) return undefined;
  sheetOpen = "install";
  try {
    return await open();
  } finally {
    sheetOpen = null;
  }
};

/** The most an app's page may put in its Change box (hewn.change). */
const CHANGE_TEXT_MAX = 500;

/**
 * An Official App's page asks for its own Change box with words in it (session.js hewn.change, round 2 C14): from a
 * click in the page, and only an Official App as shipped (unchanged since Official Apps made it). The words are only
 * put in the box: nothing is sent, and the owner's own Send is the only way they go. Anything else is refused.
 * `probe` (hewn.canChange): only whether it would open, so a page can leave out what it couldn't do; it opens nothing.
 */
async function answerChange(m, frame, asShipped, drawerApi) {
  const answer = (result) => frame.contentWindow?.postMessage({ hewn: 1, type: "answer", id: m.id, result }, "*");
  if (m.probe === true) return answer(drawerApi.open && (await asShipped({ settled: true })) ? "done" : "refused");
  const text = typeof m.text === "string" ? m.text.trim() : "";
  if (!text || text.length > CHANGE_TEXT_MAX || document.activeElement !== frame || navigator.userActivation?.isActive === false || !drawerApi.open) return answer("refused");
  if (!(await asShipped())) return answer("refused");
  drawerApi.open(text);
  answer("done");
}

/**
 * One of Hewn's own sheets over a tool's screen, at its ask (session.js `hewn.ask`, since Hewn 0.5.0): "builder" (who builds
 * tools), "new" (the box for a new tool, in a drawer), "usage-counts" (the usage counts' question), "connect", or "install",
 * "open" and "change" (one of the Official Apps, installed in place, opened, or opened with words in its Change box). Only Get started as shipped with Hewn may ask, only from the
 * owner's click in its frame; anything else is refused. The tool hears "done" or "not-now", never a value: what's set
 * is set in Hewn's sheet, by the owner.
 */
async function answerAsk(m, frame, shipped, drawerApi, here) {
  const answer = (result) => frame.contentWindow?.postMessage({ hewn: 1, type: "answer", id: m.id, result }, "*");
  if (document.activeElement !== frame || navigator.userActivation?.isActive === false || !(await shipped())) return answer("refused");
  // A hosted Hewn's builder is its own: nothing to choose.
  if (m.sheet === "builder") return answer((await loadSettings().catch(() => null))?.hosted ? "done" : (await jobPicker().catch(() => null)) ? "done" : "not-now");
  if (m.sheet === "new") return answer(await drawerApi.openNew());
  // The usage counts' question (#492). A hosted Hewn sends none: nothing to ask, nothing shown.
  // "done" once it's asked, whatever the answer (the screen learns nothing of it); "refused" when a yes couldn't be saved,
  // so the question is still to ask.
  if (m.sheet === "usage-counts") return answer((await loadSettings().catch(() => null))?.hosted ? "done" : await usageQuestion().then(() => "done", (e) => (fail(e), "refused")));
  // A service's connection, its key and the tool made for it (#489): `service` names one of the Official connections.
  if (m.sheet === "connect" && typeof m.service === "string") {
    if (sheetOpen) return answer("refused");
    sheetOpen = "connect";
    try {
      return answer(await connectService(m.service).catch((e) => (fail(e), "not-now")));
    } finally {
      sheetOpen = null;
    }
  }
  // One of the Official Apps opened (#679): `app` names it on the shelf. It opens no sheet. An app installing meanwhile
  // holds no sheet while it's waited for, so it doesn't stop this, nor Set it up or Connect.
  if (m.sheet === "open" && typeof m.app === "string") {
    if (sheetOpen) return answer("refused");
    return answer(await openReady(m.app).catch((e) => (fail(e), "not-now")));
  }
  // One of the Official Apps opened with words in its Change box (#839): `app` names it on the shelf, `text` is what goes in
  // the box, as hewn.change's. Nothing is sent: only the owner's own Send sends it. With no builder yet, who builds comes
  // first (the owner's pick in Hewn's own sheet), and the box opens once one is picked.
  if (m.sheet === "change" && typeof m.app === "string") {
    const text = typeof m.text === "string" ? m.text.trim() : "";
    if (sheetOpen || !text || text.length > CHANGE_TEXT_MAX) return answer("refused");
    sheetOpen = "change";
    try {
      if (!(await setupState()).builder && !(await jobPicker())) return answer("not-now");
      return answer(await changeReady(m.app, text));
    } catch (e) {
      fail(e);
      return answer("not-now");
    } finally {
      sheetOpen = null;
    }
  }
  // One of the Official Apps, installed in place (#679). Its sheets, when it opens one, are held as the others are; the
  // wait for it is only while the owner is on this page.
  if (m.sheet === "install" && typeof m.app === "string") {
    if (sheetOpen) return answer("refused");
    return answer(await installReady(m.app, { sheet: installSheetOpen, here }).catch((e) => (fail(e), "not-now")));
  }
  const sheet = Object.hasOwn(STEP_SHEETS, m.sheet) ? STEP_SHEETS[m.sheet] : null;
  if (!sheet || sheetOpen) return answer("refused");
  const [step, open] = sheet;
  sheetOpen = m.sheet;
  try {
    const before = await setupState();
    // A step with nothing to do on this Hewn (hosted: the address, backups, models) has no sheet here.
    if (!(step in before)) return answer("refused");
    await open();
    // Done only when the step is done now and wasn't before: closed, or a key that didn't pass, is not now.
    const after = await setupState().catch(() => before);
    answer(after[step] === true && before[step] !== true ? "done" : "not-now");
  } catch (e) {
    fail(e);
    answer("not-now");
  } finally {
    sheetOpen = null;
  }
}

/**
 * Get started asks Hewn to change some of its settings (session.js `hewn.allow`, since Hewn 0.5.0): Hewn's own confirm
 * over the tool lists the changes, and only its Allow sets them. Only Get started as shipped with Hewn may ask, only
 * from the owner's click in its frame, and only for what Hewn knows; anything else is refused. The tool hears "done"
 * or "not-now", never a value.
 */
async function answerAllow(m, frame, c, shipped, loadNow, clicked) {
  const answer = (result) => frame.contentWindow?.postMessage({ hewn: 1, type: "allowed", id: m.id, result }, "*");
  if (typeof m.ask !== "string" || !clicked || !(await shipped())) return answer("refused");
  // What was asked is what was recorded on the server for the screen's load (Get started as shipped only), never what
  // the message says: an ask another screen or an earlier load had recorded isn't found.
  const load = loadNow();
  const recorded = load ? await api(`/allow/${enc(m.ask)}?load=${enc(load)}`).catch(() => null) : null;
  const ask = recorded?.capabilityId === c.id ? readAllowAsk(recorded.change) : null;
  if (!ask) return answer("refused");
  answer(await allowSheet(c, ask, { id: m.ask, load }).catch((e) => (fail(e), "not-now")));
}

/** The least time between two renewals of a tool screen's session (one page, one frame). */
const RENEW_GAP_MS = 3000;
/** How long the Post (or other) button of a page's hitl sheet stays off once the sheet shows (as browsers do for permission prompts). */
const HITL_HOLD_MS = 500;
/** How long after its click Get started's Allow may come: the ask is recorded first, a round trip. */
const ALLOW_ROUND_TRIP_MS = 30_000;
/**
 * How long a tool's page has to come once its way in has answered, before the loader over its screen goes. The way
 * in's own page sends the frame on at once, so nothing more for this long is a way in that failed.
 */
const TOOL_PAGE_MS = 10000;

async function appPage(id, q) {
  const here = stillHere();
  const rewrite = rewriter();
  document.body.classList.add("app-mode");
  // ?at=<section>: a widget's tap opens the UI there ("open": "ui#today").
  const at = q?.get("at");
  // Each way in says the version the frame opens at and whether it's Get started as shipped (screen-gate.js). What the
  // screen in the frame is changes only when that load's own page is there (the frame's second load, below). Its `load`
  // is what an ask from it is read back with (allow-asks.ts).
  const gate = screenGate(TOOL_PAGE_MS);
  const openUrl = async () => {
    const o = await api(`/capabilities/${enc(id)}/open`, { method: "POST", ...(at ? { body: { section: at } } : {}) });
    return { url: o.url, next: { version: o.version ?? null, getStarted: o.getStarted === true, asShipped: o.asShipped === true, load: typeof o.load === "string" ? o.load : null } };
  };
  // Get started as shipped, for its asks: the screen's load said so, and the tool, read again now, still is at that
  // version (a change gone live since, or a screen that reloaded itself on to one, is refused). A sheet or Allow is
  // answered as the screen that is there; the setup read as the one a Reload in place is bringing (an Undo back to
  // the shipped version reads it on its first ask).
  const shipped = async ({ settled = false } = {}) => {
    const was = settled ? await gate.settled() : await gate.now();
    if (!was?.getStarted) return false;
    invalidateCaps();
    const now = (await caps(true).catch(() => new Map())).get(id);
    return now?.getStarted === true && now.version === was.version;
  };
  // An Official App as shipped, for its page's hewn.change: the same gate, for any Official App unchanged since.
  // `settled`: the page that asks once its load is counted (a probe right after a Reload in place), as Get started's setup.
  const asShipped = async ({ settled = false } = {}) => {
    const was = settled ? await gate.settled() : await gate.now();
    if (!was?.asShipped) return false;
    invalidateCaps();
    const now = (await caps(true).catch(() => new Map())).get(id);
    return now?.asShipped === true && now.version === was.version;
  };
  const [all, way] = await Promise.all([caps(true), openUrl()]);
  const url = way.url;
  gate.way(way.next);
  if (!here()) return;
  const c = all.get(id) ?? { id, name: id };
  // Sandboxed without allow-same-origin (the server's CSP says the same): the app runs on an
  // opaque origin and cannot touch or navigate the web client.
  const frame = h("iframe", { class: "app-frame loading", src: withTheme(url), title: c.name, sandbox: "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals", allow: "clipboard-write" });
  const scrollKey = `hewn.scroll.${id}`;
  const subtitle = h("span", { class: "app-subtitle muted" });
  // The frame shows nothing while it loads: when that takes longer than the loader waits, the loader stands in the
  // middle of where the screen will be. It goes when the tool's screen is there: the tool says so ("ready"), or its
  // page has loaded, for a tool that doesn't say. The way in answers a page of its own that sends the frame on to the
  // tool's, so the tool's page is the frame's second load. A way in that failed has no second (its error, or the
  // browser's own, is all that comes): the loader doesn't keep moving over it. Once the way in's page is there, the
  // tool's has TOOL_PAGE_MS to come.
  let waited = null;
  let loads = 0;
  let givenUp = 0;
  const loading = (on) => {
    frame.classList.toggle("loading", on);
    waited?.();
    clearTimeout(givenUp);
    waited = on ? loaderAfter((el) => frame.parentNode?.appendChild(h("div", { class: "wait-center" }, el)) ?? false, { size: 44 }) : null;
    if (on) loads = 0;
  };
  // The way in's page, then the tool's: on the second load of a way in, the screen is that load's.
  frame.addEventListener("load", () => gate.load());
  frame.addEventListener("load", () => {
    if (!waited) return;
    if (++loads === 2) return loading(false);
    givenUp = setTimeout(() => loading(false), TOOL_PAGE_MS);
  });
  loading(true);
  onLeave(() => (waited?.(), clearTimeout(givenUp)));
  const reload = async () => {
    invalidateCaps();
    loading(true);
    try {
      const next = await openUrl();
      gate.way(next.next);
      frame.src = withTheme(next.url);
    } catch (e) {
      // No new way in (Hewn can't be reached, the tool is gone): the screen that is there stays, without the loader.
      loading(false);
      throw e;
    }
    // The bar's version follows (v1 → v2), and the screen now shows it.
    await refreshVersion({ reloaded: true });
  };
  const drawerApi = {};
  const [barEl, layout, refreshVersion] = withDrawer(c, q, frame, { reload, rewrite, api: drawerApi, guide: fromGuide(q, all, id) });
  barEl.querySelector(".app-title")?.append(subtitle);
  const feedbackSlot = h("div", { class: "feedback-slot" });
  askFeedbackOnOpen(c, drawerApi, feedbackSlot);
  const fixSlot = h("div", { class: "fix-slot" });
  const showFix = async () => {
    // This screen's own failure (its calls run as ui:<id>), not an agent's or a schedule's.
    const f = (await api(`/capabilities/${enc(c.id)}/failures`).catch(() => [])).find((x) => x.caller === `ui:${c.id}`);
    if (!f || Date.now() - Date.parse(f.at) > 60_000) return;
    put(fixSlot, h("div", { class: "notice danger fix-bar" }, h("div", { class: "grow" }, failFold("A call from this page failed.", runFailure(f.error, f.operation))), fixButton(() => askFix(c, f)), h("button", { class: "ghost sm icon-only", "aria-label": "Dismiss", onclick: () => put(fixSlot) }, "×")));
  };
  // A tool's screen's session lasts minutes. The page asks for a renewal when it runs out (session.js waits until the tab
  // is shown): at most one every few seconds, with the owner's session, marked as the page's own so Hewn's idle clock
  // ignores it. Every ask gets an answer: one asked while a renewal runs gets that one's; else a renewal, or none
  // (failed, too soon, or this page is from before an update, which offers the reload, once).
  let renewal = null;
  let renewedAt = 0;
  const renewSession = async () => {
    let ticket = null;
    if (renewal) ticket = await renewal;
    else if (isOutdated()) offerReload();
    else if (Date.now() - renewedAt >= RENEW_GAP_MS) {
      renewedAt = Date.now();
      renewal = fetch(`/api/capabilities/${enc(id)}/renew`, { method: "POST", headers: { "x-hewn-ui": "1", "x-hewn-refresh": "1", "content-type": "application/json" }, body: JSON.stringify({ load: gate.opened?.load ?? null }), signal: AbortSignal.timeout(10_000) })
        .then(async (r) => (r.ok ? (await r.json()).ticket ?? null : null))
        .catch(() => null);
      try {
        ticket = await renewal;
      } finally {
        renewal = null;
      }
    }
    frame.contentWindow?.postMessage({ hewn: 1, type: "session", ticket }, "*");
  };
  // A hitl call from the page (ABI 2.9) waits for the owner. The page nudges (session.js, "waiting"), and Hewn draws its
  // own small sheet from its record of the call (/confirmations, the owner's session), never from the page's words: the
  // page can't draw or press it. Its button allows that one call, Cancel says no. A nudge with nothing waiting does
  // nothing. The record may be a moment behind the nudge: a few looks, half a second apart. The page picks when the
  // sheet opens, so its button waits half a second, and takes only a press that went down on it after that (`hold`).
  const confirmed = new Set();
  let looking = null;
  const confirmWaiting = () =>
    (looking ??= (async () => {
      for (let look = 0; look < 4; look++) {
        const waiting = ((await api("/confirmations").catch(() => [])) ?? []).filter((x) => x.agentId === `ui:${id}` && x.capabilityId === id && x.hitl && x.confirm && !confirmed.has(x.id));
        for (const x of waiting) {
          confirmed.add(x.id);
          const yes = await confirmDialog({ title: x.confirm.title, body: x.confirm.summary, confirm: x.confirm.action, hold: HITL_HOLD_MS });
          await api(`/confirmations/${enc(x.id)}`, { method: "POST", body: { approve: yes } }).catch(fail);
        }
        if (waiting.length) return;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    })().finally(() => (looking = null)));
  // Get started's Allow, started by the owner's click in the frame (the ask follows once recorded).
  let allowStart = null;
  const onMessage = (e) => {
    if (e.origin !== "null" || e.source !== frame.contentWindow || e.data?.hewn !== 1) return;
    const m = e.data;
    if (m.type === "meta") {
      const title = typeof m.title === "string" ? m.title.trim() : "";
      // The page's own title, unless it only repeats the app's name ("Gift ideas" on Gift Ideas).
      subtitle.textContent = title && title.toLowerCase() !== c.name.toLowerCase() ? title : "";
      // Only a plain colour value: it's someone else's string.
      const color = typeof m.themeColor === "string" && /^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\)|oklch\([\d\s.%/]+\))$/i.test(m.themeColor.trim()) ? m.themeColor.trim() : "";
      if (color) barEl.style.setProperty("--app-theme", color);
      else barEl.style.removeProperty("--app-theme");
      barEl.classList.toggle("themed", !!color);
    }
    if (m.type === "scroll") sessionStorage.setItem(scrollKey, String(Number(m.y) || 0));
    // An operation failed in the tool's own screen: what failed comes from Hewn's record, not the page.
    if (m.type === "failed") showFix();
    // A link in the tool to one of Hewn's own pages (session.js): opened here, where the session cookie goes with it.
    if (m.type === "open") openFromTool(m, frame);
    // Get started asks Hewn to open one of its own sheets over it (session.js hewn.ask).
    if (m.type === "ask") answerAsk(m, frame, shipped, drawerApi, here);
    // An Official App's page asks Hewn to open its Change box with words in it (session.js hewn.change).
    if (m.type === "change") answerChange(m, frame, asShipped, drawerApi);
    // Get started reads how far Hewn is set up (session.js hewn.setup).
    if (m.type === "setup") answerSetup(m, frame, () => shipped({ settled: true }));
    // Get started asks Hewn to change some of its settings: Hewn's own confirm, and only its Allow sets them (session.js hewn.allow).
    // Its click is checked as it starts (the frame has the focus, from the owner's click); the ask comes a round trip
    // later, once recorded, and is answered only for the start just before it.
    if (m.type === "allow-start") allowStart = document.activeElement === frame && navigator.userActivation?.isActive !== false ? { id: m.id, at: Date.now() } : null;
    if (m.type === "allow") {
      const clicked = allowStart?.id === m.id && Date.now() - allowStart.at < ALLOW_ROUND_TRIP_MS;
      allowStart = null;
      answerAllow(m, frame, c, shipped, () => gate.opened?.load ?? null, clicked);
    }
    // Its session ran out (session.js asks, on a call): a new ticket for the page that's open.
    if (m.type === "session") renewSession();
    // A call that may wait for the owner (session.js): Hewn's own confirm sheet, from Hewn's record.
    if (m.type === "waiting") confirmWaiting();
    if (m.type === "ready") {
      loading(false);
      // A page the tool loaded itself had no fragment: tell it again.
      postTheme();
      const y = Number(sessionStorage.getItem(scrollKey) ?? 0);
      if (y > 0) frame.contentWindow.postMessage({ hewn: 1, type: "restore-scroll", y }, "*");
    }
  };
  window.addEventListener("message", onMessage);
  onLeave(() => window.removeEventListener("message", onMessage));
  // Light or dark changed (⌘K) while the tool is open.
  const postTheme = () => frame.contentWindow?.postMessage({ hewn: 1, type: "theme", theme: themeNow() }, "*");
  window.addEventListener("hewn:theme", postTheme);
  onLeave(() => window.removeEventListener("hewn:theme", postTheme));
  // Older apps (or a slow first paint): don't stay invisible. The loader stays over it until the screen is there.
  const reveal = setInterval(() => frame.classList.remove("loading"), 1500);
  onLeave(() => clearInterval(reveal));
  view(barEl, fixSlot, layout, feedbackSlot);
}

const isFlat = (o) => o && typeof o === "object" && !Array.isArray(o) && Object.values(o).every((v) => v === null || typeof v !== "object");

function table(rows) {
  const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const num = new Set(cols.filter((k) => rows.every((r) => r[k] === undefined || r[k] === null || typeof r[k] === "number")));
  return h(
    "div",
    { class: "table-wrap" },
    h(
      "table",
      {},
      h("thead", {}, h("tr", {}, cols.map((c) => h("th", { class: num.has(c) ? "num" : "" }, c)))),
      h("tbody", {}, rows.map((r) => h("tr", {}, cols.map((c) => h("td", { class: num.has(c) ? "num" : "" }, r[c] === undefined || r[c] === null ? "" : String(r[c])))))),
    ),
  );
}

/**
 * A chart above a table of rows when they're a series: a label column (date, week, name…) and
 * numeric columns. Up to 3 series; bars for short series, a line for long ones.
 */
function seriesChart(rows) {
  if (rows.length < 3) return null;
  const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const numeric = cols.filter((c) => rows.every((r) => typeof r[c] === "number") && !/(^id$|Id$|_id$|version)/i.test(c));
  const label = cols.find((c) => /^(date|day|week|month|year|label|name|period)$/i.test(c)) ?? cols.find((c) => rows.every((r) => typeof r[c] === "string"));
  if (!numeric.length || !label) return null;
  const el = h("div", { class: "chart result-chart" });
  const series = numeric.slice(0, 3).map((c) => ({ name: c, values: rows.map((r) => r[c]) }));
  import("/_platform/chart.js").then(({ barChart, lineChart }) => (rows.length > 24 ? lineChart : barChart)(el, { labels: rows.map((r) => String(r[label])), series, unit: series.length === 1 ? unitOf(numeric[0]) ?? "" : "" })).catch(() => el.remove());
  return el;
}

function renderResult(value) {
  if (Array.isArray(value) && value.length && value.every(isFlat)) return h("div", { class: "stack" }, seriesChart(value), table(value));
  if (Array.isArray(value) && !value.length) return h("p", { class: "muted" }, "Nothing yet.");
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const entries = Object.entries(value);
    const arrays = entries.filter(([, v]) => Array.isArray(v) && v.length && v.every(isFlat));
    const scalars = entries.filter(([, v]) => v === null || typeof v !== "object");
    if (arrays.length === 1 && scalars.length + 1 === entries.length) {
      return h("div", { class: "stack" }, scalars.length > 0 && h("dl", { class: "kv" }, scalars.map(([k, v]) => [h("dt", {}, k), h("dd", {}, String(v))])), seriesChart(arrays[0][1]), table(arrays[0][1]));
    }
    if (entries.every(([, v]) => v === null || typeof v !== "object")) return h("dl", { class: "kv" }, entries.map(([k, v]) => [h("dt", {}, k), h("dd", {}, String(v))]));
  }
  return h("pre", { class: "code" }, JSON.stringify(value, null, 2));
}

/** Units read from field names: distanceKm → km, durationSeconds → s (shown, and seconds accept mm:ss). */
const UNITS = [[/Km$/, "km"], [/Meters$/, "m"], [/Seconds$|Secs?$/, "s"], [/Minutes$|Mins$/, "min"], [/Hours$/, "h"], [/Kg$/, "kg"], [/Percent$|Pct$/, "%"], [/Bpm$/, "bpm"], [/Pages$/, "pages"], [/Kcal$|Calories$/, "kcal"]];
const unitOf = (name) => UNITS.find(([re]) => re.test(name))?.[1];
/** "1:02:03", "55:12" or "300" → seconds. */
const parseDuration = (v) => {
  if (!/^\d+(:\d{1,2}){0,2}$/.test(v)) return Number.NaN;
  return v.split(":").map(Number).reduce((acc, n) => acc * 60 + n, 0);
};

function field(name, schema, required) {
  const unit = unitOf(name);
  const label = h("span", { class: "label" }, name, required ? " *" : "", unit && h("span", { class: "unit" }, ` (${unit})`));
  const hint = schema.description ? h("span", { class: "hint" }, schema.description) : null;
  let input;
  let read;
  const t = Array.isArray(schema.type) ? schema.type.find((x) => x !== "null") : schema.type;
  if (schema.enum) {
    input = h("select", {}, !required && h("option", { value: "" }, "—"), schema.enum.map((v) => h("option", { value: JSON.stringify(v) }, String(v))));
    read = () => (input.value === "" ? undefined : JSON.parse(input.value));
  } else if (t === "boolean") {
    input = h("input", { type: "checkbox", class: "switch" });
    read = () => (input.checked ? true : required ? false : undefined);
    return { el: h("label", { class: "field check-field" }, h("span", { class: "row between" }, label, input), hint), read, write: (v) => (input.checked = !!v) };
  } else if ((t === "number" || t === "integer") && unit === "s") {
    // Durations: type 55:12 or 1:02:03, or plain seconds.
    input = h("input", { type: "text", inputmode: "numeric", placeholder: "mm:ss", value: schema.default ?? "" });
    read = () => {
      if (input.value.trim() === "") return undefined;
      const n = parseDuration(input.value.trim());
      if (Number.isNaN(n)) throw new Error(`${name}: use mm:ss, h:mm:ss or seconds`);
      return n;
    };
  } else if (t === "number" || t === "integer") {
    input = h("input", { type: "number", step: t === "integer" ? "1" : "any", value: schema.default ?? "" });
    read = () => (input.value === "" ? undefined : Number(input.value));
  } else if (t === "string") {
    const isDate = /\\d\{4\}-\\d\{2\}-\\d\{2\}|^\^\\d\{4\}/.test(schema.pattern ?? "") || schema.format === "date";
    // Some browsers draw an empty date field with today's date in grey: it looks filled but sends
    // nothing. A required date without a default starts as today for real.
    const value = schema.default ?? (isDate && required ? new Date().toLocaleDateString("en-CA") : "");
    input = (schema.maxLength ?? 0) > 500 ? h("textarea", { rows: 3 }) : h("input", { type: isDate ? "date" : schema.format === "date-time" ? "datetime-local" : "text", value });
    read = () => (input.value === "" ? undefined : input.value);
  } else if (t === "array" && schema.items && ["string", "number", "integer"].includes(schema.items.type)) {
    input = h("input", { type: "text", placeholder: "comma, separated" });
    read = () => {
      if (input.value.trim() === "") return undefined;
      const parts = input.value.split(",").map((s) => s.trim()).filter(Boolean);
      return schema.items.type === "string" ? parts : parts.map(Number);
    };
  } else {
    input = h("textarea", { rows: 3, class: "code", placeholder: "JSON" });
    read = () => (input.value.trim() === "" ? undefined : JSON.parse(input.value));
  }
  // Required: the browser won't submit it empty, and says which field.
  if (required) input.required = true;
  // Prefill from the last run (stored per operation, in this browser).
  const write = (v) => {
    if (v === undefined || v === null) return;
    if (input.type === "checkbox") input.checked = !!v;
    else if (input.tagName === "SELECT") input.value = JSON.stringify(v);
    else input.value = Array.isArray(v) ? v.join(", ") : typeof v === "object" ? JSON.stringify(v, null, 2) : String(v);
  };
  return { el: h("label", { class: "field" }, label, input, hint), read, write };
}

const latestOps = (operations) => {
  const latest = new Map();
  for (const op of operations) if ((latest.get(op.name)?.version ?? 0) < op.version) latest.set(op.name, op);
  return [...latest.values()];
};
/** Operations the owner can run from a form. A connection's sign-in step isn't one: it takes a password, so it has its own sheet (Sign in) and never goes into the form's saved inputs. */
const runnableOps = (cap) => latestOps(cap.operations).filter((o) => !(cap.kind === "connection" && o.name === "connect"));
// An operation's kind, and right after it on the same line its hitl tag (ABI 2.9) when it acts in the owner's name outside Hewn.
// The tag takes focus for its tooltip, but not inside a button (focus: false), where the button's own focus is the one.
const sidePill = (sideEffect, hitl = false, { focus = true } = {}) => [h("span", { class: `pill ${sideEffect === "read" ? "" : sideEffect === "destructive" ? "danger" : "accent"}` }, sideEffect), hitl && hitlTag({ focus })];

async function runPage(id, q) {
  const here = stillHere();
  const rewrite = rewriter();
  document.body.classList.add("app-mode");
  const [cap, all] = await Promise.all([api(`/capabilities/${enc(id)}`), caps(true)]);
  if (!here()) return;
  const c = all.get(id) ?? { id, name: cap.name, kind: cap.kind };
  setWallpaper(await hues([tintOf(c)]));
  if (!here()) return;
  const ops = runnableOps(cap);
  let selected = ops.find((o) => o.name === q.get("op")) ?? ops[0];
  const right = h("div", { class: "run-main" });
  const rows = new Map();

  const select = (op) => {
    selected = op;
    for (const [name, b] of rows) b.setAttribute("aria-pressed", String(name === op.name));
    const p = new URLSearchParams(location.hash.split("?")[1] ?? "");
    p.set("op", op.name);
    rewrite(`#/run/${enc(id)}?${p}`);
    put(right, ...runForm(id, cap, op).filter(Boolean));
  };
  const list = h(
    "nav",
    { class: "side-list", "aria-label": "Operations" },
    h("div", { class: "eyebrow" }, "Operations"),
    ops.map((op) => {
      const b = h("button", { onclick: () => select(op) }, h("span", { class: "mono grow" }, op.name), sidePill(op.sideEffect, op.hitl, { focus: false }));
      rows.set(op.name, b);
      return b;
    }),
    h("span", { class: "spacer" }),
    // No screen yet: a quiet way to ask for one, in the change drawer.
    !cap.ui?.available && cap.kind !== "connection" && h("div", { class: "small faint side-foot" }, h("button", { class: "link", onclick: () => drawerApi.open("Give it a proper page") }, "Give it a proper page ›")),
  );
  const main = h("main", { class: "run" }, list, right);
  const drawerApi = {};
  // Reload (and the drawer's Undo, after its call) draws this page again only while it's shown: its path, as picking an
  // operation rewrites the query (replaceState).
  const reload = routeAgain({ ignoreQuery: true });
  const [barEl, layout] = withDrawer(c, q, main, { reload, rewrite, noUi: true, api: drawerApi, guide: fromGuide(q, all, id) });
  const feedbackSlot = h("div", { class: "feedback-slot" });
  view(barEl, sandboxNotice(), layout, feedbackSlot);
  if (selected) select(selected);
  askFeedbackOnOpen(c, drawerApi, feedbackSlot);
}

function runForm(id, cap, op) {
  const props = op.inputSchema.properties ?? {};
  const required = new Set(op.inputSchema.required ?? []);
  const fields = Object.entries(props).map(([name, schema]) => [name, field(name, schema, required.has(name))]);
  const memoryKey = `hewn.inputs.${id}.${op.name}`;
  try {
    const remembered = JSON.parse(localStorage.getItem(memoryKey) ?? "{}");
    for (const [name, f] of fields) if (name in remembered) f.write(remembered[name]);
  } catch {
    // nothing remembered
  }
  const result = h("div", { class: "card result", hidden: true });
  const runBtn = h("button", { type: "submit", class: "primary", onclick: (e) => e.currentTarget.form?.classList.add("tried") }, "Run");
  const run = async (ev) => {
    ev.preventDefault();
    if (op.sideEffect === "destructive" && !(await confirmDialog({ title: `Run ${opWords(op.name).toLowerCase()}?`, body: "It changes or removes data, and can't be undone.", confirm: "Run", danger: true }))) return;
    const input = {};
    try {
      for (const [name, f] of fields) {
        const v = f.read();
        if (v !== undefined) input[name] = v;
      }
    } catch (e) {
      result.hidden = false;
      return put(result, errorBox(new Error(`Invalid input: ${e.message}`)));
    }
    result.hidden = false;
    put(result, skeleton("30%", "80%"));
    runBtn.disabled = true;
    const started = performance.now();
    const head = (pill) => h("div", { class: "row between result-head" }, h("div", { class: "eyebrow" }, "Result"), pill);
    try {
      const r = await api(`/capabilities/${enc(id)}/invoke`, { method: "POST", body: { operation: op.name, operationVersion: op.version, input } });
      localStorage.setItem(memoryKey, JSON.stringify(input));
      put(result, head(h("span", { class: "pill ok with-dot" }, `ok, ${Math.round(performance.now() - started)}ms`)), renderResult(r.result));
    } catch (e) {
      put(result, head(h("span", { class: "pill danger with-dot" }, `failed, ${Math.round(performance.now() - started)}ms`)), errorBox(e), fixButton(() => askFix(cap, { caller: "user", operation: `${op.name}@${op.version}`, error: e.message, input: JSON.stringify(input).slice(0, 2000) })), e.data?.details ? h("pre", { class: "code" }, JSON.stringify(e.data.details, null, 2)) : "");
    } finally {
      runBtn.disabled = false;
    }
  };
  // Review's sheet, then this page again, while it's shown: taken as it's clicked, as the address changes with the operation.
  const review = () => {
    const again = routeAgain({ once: true });
    grantsSheet(id).then((ok) => ok && again());
  };
  // Why it can't run yet, one line for each reason (#653), and what helps: Review where the owner gives what it needs.
  const line = notReadyLine(cap.status, cap);
  const tone = notReadyTone(line);
  return [
    cap.status.suspended
      ? h("div", { class: "notice danger" }, h("span", { class: "grow" }, oneStop(`Suspended: ${cap.status.suspended.reason}`)), h("a", { class: "btn sm", href: `#/c/${enc(id)}` }, "Show"))
      : !cap.status.ready && h("div", { class: tone }, h("span", { class: "grow" }, line.words), line.act === "setup" ? h("button", { class: "sm", onclick: review }, "Review") : line.act === "install" || line.act === "restore" ? dependencyButton(line, "sm", () => routeAgain({ once: true })) : line.act === "update" ? h("a", { class: "btn sm", href: "#/settings/about" }, "Update Hewn…") : h("a", { class: "btn sm", href: changeHref({ id, ui: false }) }, "Change it")),
    h("form", { class: "card run-form", onsubmit: run }, h("div", { class: "muted small" }, op.description), fields.length ? h("div", { class: "fields" }, fields.map(([, f]) => f.el)) : null, h("div", { class: "actions flush" }, runBtn)),
    result,
  ];
}
