// SPDX-License-Identifier: AGPL-3.0-or-later
// The page frame: navigation, shortcuts, the current screen's cleanups, the platform settings and
// the top bars every screen uses.
import { api, BRAND, caps, h, menuFrom, modal, pixelGlyph, rememberAgents, rowCells, tintOf, zoneWords } from "../kit.js";
import { closeInbox, inboxBtn, inboxPanel, toggleInbox } from "./inbox.js";
import { docsBtn } from "./docs-button.js";
import { commandPalette } from "./palette.js";
import { route } from "./router.js";
import { backTo, pageOf, tabTrail } from "./trail.js";
import { newAddress } from "./old-links.js";

export {
  backLink,
  pageTrail,
  arrange,
  backBar,
  bar,
  brand,
  brandTile,
  browserLocale,
  browserZone,
  zoneWords,
  forgetHanded,
  glassBack,
  homeMark,
  go,
  goAfter,
  goWith,
  HEWNS_TOOLS,
  hewnMachine,
  holdDraws,
  opensAt,
  hues,
  keyHandlers,
  leaving,
  loadSettings,
  moment,
  moved,
  moveTo,
  newAddressInPlace,
  onKey,
  onLeave,
  page,
  put,
  releaseHeld,
  rewriter,
  routeAgain,
  sandboxNotice,
  setSettings,
  settings,
  shortcutsDialog,
  stillHere,
  takeHanded,
  topBar,
  view,
  viewKeeping,
};

const app = document.getElementById("app");
const go = (hash) => (location.hash === hash ? route() : (location.hash = hash));

/**
 * What the page itself hands the intake box it opens: `target` ("new", "connection:<service>", "change:<tool id>"),
 * the `text` for the box and whether to `send` it (Home's box, a tool's "Change it": the owner's own Send). Kept in
 * memory for that one navigation, taken once; an address alone (a link, a paste, a reload, a new tab) carries none,
 * so it opens an empty box and sends nothing.
 */
let handed = null;
const goWith = (hash, give) => ((handed = { ...give, hash: new URL(hash, location.href).hash, routed: false }), go(hash));
/** For the box `target` opens: what was handed to it, once. */
const takeHanded = (target) => {
  const x = handed;
  handed = null;
  return x?.target === target ? x : null;
};
/**
 * What was handed lasts the navigation to its own address, until its page has drawn: not a route after, nor a box
 * opened later on that page (a drawer that opened on a build in progress, then Change more). `drawn`: the page has.
 */
const forgetHanded = (drawn = false) => {
  if (handed && !drawn && !handed.routed && handed.hash === location.hash) handed.routed = true;
  else handed = null;
};

// ---------- page frame ----------

/**
 * Keyboard shortcuts (desktop): single keys when you're not typing. Screens add their own with
 * onKey(); global ones: n new, h home, i inbox, a activity, b builds, g agents, u connections,
 * , settings, ? this list.
 */
const keyHandlers = new Map();
const onMac = () => /Mac|iPhone|iPad/.test(navigator.platform);
/** The key that opens search here, as the Shortcuts list and the Search button name it. */
const searchKey = () => (onMac() ? "⌘K" : "Ctrl K");
const onKey = (key, fn) => (keyHandlers.set(key, fn), onLeave(() => keyHandlers.get(key) === fn && keyHandlers.delete(key)));
const SHORTCUTS = [
  ["n", "New app", () => go("#/new")],
  ["h", "Home", () => go("#/")],
  ["e", "Edit Home", null],
  ["i", "Inbox", () => toggleInbox()],
  ["a", "Activity", () => go("#/activity")],
  ["b", "Builds", () => go("#/activity?view=builds")],
  ["g", "Agents", () => go("#/agents")],
  ["u", "Connections", () => go("#/connections")],
  [",", "Settings", () => go("#/settings")],
  ["/", `Search and commands (${searchKey()})`, () => commandPalette()],
  ["?", "Shortcuts", () => shortcutsDialog()],
];
// Search opens with ⌘K on a Mac, inside text boxes too, and Ctrl+K elsewhere, as on an app's page (session.js). On a Mac
// Ctrl+K stays the text box's own edit key (#1013).
document.addEventListener("keydown", (e) => {
  if ((onMac() ? e.metaKey : e.ctrlKey) && e.key.toLowerCase() === "k" && !e.altKey) return (e.preventDefault(), document.querySelector("dialog.palette[open]") ? null : commandPalette());
  if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
  const t = e.target;
  if (e.key === "Escape" && inboxPanel.isConnected) return (e.preventDefault(), closeInbox(true));
  if (t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
  if (document.querySelector("dialog[open]")) return;
  const fn = keyHandlers.get(e.key) ?? SHORTCUTS.find(([k, , f]) => k === e.key && f)?.[2];
  if (fn) (e.preventDefault(), fn());
});
function shortcutsDialog() {
  return modal((close) => [
    h("h2", {}, "Shortcuts"),
    h("dl", { class: "kv" }, SHORTCUTS.map(([k, label]) => [h("dt", {}, h("code", {}, k)), h("dd", {}, label)]), h("dt", {}, h("code", {}, "Esc")), h("dd", {}, "Close a dialog, menu or the Inbox")),
    h("div", { class: "actions flush" }, h("button", { onclick: () => close() }, "Done")),
  ], { width: 360 });
}

/** Cleanups for the current screen (streams, timers, animations), run on navigation. Returns a way to take one back. */
let leaving = [];
const onLeave = (fn) => {
  leaving.push(fn);
  return () => {
    const i = leaving.indexOf(fn);
    if (i >= 0) leaving.splice(i, 1);
  };
};
/**
 * For a page that waits before it draws: call it as the page starts, then after each wait ask the
 * function it returns whether to go on. It says no once the page has been left (the router went on
 * to another page, or this one is drawn again), so a slow page can't draw over the one after it.
 */
const stillHere = () => {
  let here = true;
  onLeave(() => (here = false));
  return () => here;
};
/**
 * How many times the owner has gone somewhere (or come back): the router counts each hashchange with moved() before it
 * draws, so a guard the new page takes as it's drawn counts from the new visit.
 */
let visits = 0;
/** The address of the page on screen: where the router last went, as that page has rewritten it since (rewriter()). */
let shown = location.hash;
const moved = () => (visits++, (shown = location.hash));
/**
 * An old address (old-links.js, REMOVED IN 0.6.0) put right in place, before anything reads it: the router, the trail and
 * Back see only the new one, and the browser's history keeps no step through the old.
 */
const newAddressInPlace = () => {
  const to = newAddress(location.hash);
  if (!to) return;
  history.replaceState(history.state, "", to);
  shown = location.hash;
};
/**
 * For a page that rewrites its own address as it's used (a query, a tab), with replaceState and so no hashchange: call
 * it as the page starts (or as a part of it is made, on that visit), and rewrite the address through what it returns.
 * That rewrites it only while the address is still this page's:
 * - not once the owner has gone on (a hashchange since): a page still waiting for an answer then would put its own
 *   address over the next page's;
 * - nor in the moment before that, when the address has changed and its hashchange is on its way. A page whose answer
 *   lands then hasn't been left as far as it knows (stillHere()): by putting its own address back, it had the router
 *   draw it again when the hashchange came, in place of the page they went to (hewn #257).
 */
const rewriter = () => {
  const visit = visits;
  return (hash) => {
    if (visits !== visit || location.hash !== shown) return;
    history.replaceState(null, "", hash);
    shown = location.hash;
    // The trail keeps the address as the page left it, so Back returns to it with its query (?tab=, ?op=).
    pageTrail.moved(location.hash);
  };
};
/**
 * For an action that ends by drawing its page again (a sheet saved, a call made): call it as the action starts, and call
 * what it returns where it ends. That draws the page again only if the owner is still where the action started: no
 * hashchange since, and the same address now (it changes a moment before its hashchange). Once they've gone on, a
 * route() would draw the next page a second time and close any dialog just opened there (hewn #327, #335). A redraw of
 * the same address (another action's) doesn't move them, so two actions on one page each draw it when they end. It's a
 * closure and nothing more: nothing is registered, and it goes with the page.
 * - `once`: one action's own guard; it draws the page at most once.
 * - `draw`: what drawing the page again is, when it isn't route() (Home redraws itself).
 * - `ignoreQuery`: the page rewrites its own query as it's used (the run view's `?op=`, by replaceState, no hashchange).
 */
const routeAgain = ({ once = false, draw = route, ignoreQuery = false } = {}) => {
  const where = () => (ignoreQuery ? location.hash.split("?")[0] : location.hash);
  const at = where();
  const visit = visits;
  let done = false;
  return () => {
    if (done || visits !== visit || where() !== at) return;
    if (once) done = true;
    draw();
  };
};
/**
 * For an action that ends by going to another address (the build it started, the tool it restored): call it as the
 * action starts, and go through what it returns. It goes only if the owner is still where the action started, as
 * routeAgain() draws (hewn #346): once they've gone on, it would take them off the page they went to and close any dialog
 * just opened there. `ignoreQuery` as routeAgain's; `once: false` for a guard a page takes for every action on it.
 */
const goAfter = (opts = {}) => {
  let to = "";
  const again = routeAgain({ once: true, ...opts, draw: () => go(to) });
  return (hash) => ((to = hash), again());
};

/** replaceChildren, skipping the false/null/"" that conditional children produce. */
const put = (el, ...nodes) => el.replaceChildren(...nodes.flat(Infinity).filter((n) => n !== null && n !== undefined && n !== false && n !== ""));
/**
 * The page on screen stays until the next one is ready. While the router holds it for a route
 * (`holdDraws(n)`), a loading draw (aria-busy) is held back, and the latest one is drawn only if
 * the router stops waiting first (`releaseHeld(n)`: it gave up, or the route is done); a real draw
 * goes on screen at once and the hold stays the route's, so no other draw can end it early.
 * Otherwise every page change flashed a skeleton and built the page again downwards.
 */
let holding = null;
let held = null;
const isBusy = (n) => n instanceof Element && (n.matches('[aria-busy="true"]') || !!n.querySelector('[aria-busy="true"]'));
const view = (...nodes) => {
  if (holding !== null && nodes.flat(Infinity).some(isBusy)) return void (held = nodes);
  held = null;
  put(app, ...nodes);
  fromTop();
};
/**
 * A different page opens at its top, or where it was left when going back to it (hewn #662). The window keeps its
 * scroll across pages, so a page opened from far down a long one (Official Tools on a phone) opened at its bottom. The
 * router asks for it when the page changes (not for a refresh, nor for this page with a new query), with the trail's
 * kept scroll for a page gone back to, and the scroll moves as the new page goes on screen, so the page before it
 * doesn't jump while it stays.
 */
let toY = null;
const opensAt = (y) => (toY = y);
const fromTop = () => toY !== null && (scrollTo(0, toY), (toY = null));
/**
 * As view(), for a page drawn again in place: what it draws stands in the page as given, and a box it draws again that
 * is on screen already stays where it is (arrange): a frame in it would load anew if it left the page.
 */
const viewKeeping = (...nodes) => {
  held = null;
  arrange(app, nodes.flat(Infinity).filter((n) => n !== null && n !== undefined && n !== false && n !== ""));
};
/**
 * `parent`'s children become `wanted`, in that order, moving as little as it can: a child that holds a frame (an
 * iframe) and is staying stays where it is, as long as those keep their order among themselves, and the others are
 * put around it. A frame that leaves the page, even for a moment, loads anew (a widget its tool draws would go blank);
 * where the browser can move an element and keep its state (moveBefore), what moves keeps it too. Returns `parent`.
 */
const arrange = (parent, wanted) => {
  const want = new Set(wanted);
  for (const n of [...parent.childNodes]) if (!want.has(n)) n.remove();
  const at = new Map([...parent.childNodes].map((n, i) => [n, i]));
  const stays = new Set();
  let last = -1;
  for (const n of wanted) {
    const i = at.get(n);
    if (i !== undefined && i > last && n.querySelector?.("iframe")) stays.add(n), (last = i);
  }
  let before = null;
  for (const n of wanted) {
    const ref = before ? before.nextSibling : parent.firstChild;
    if (!stays.has(n) && ref !== n) moveTo(parent, n, ref);
    before = n;
  }
  return parent;
};
/** `el` into `parent` before `ref` (null: at the end), keeping its state where the browser can (an iframe stays loaded). */
const moveTo = (parent, el, ref) => (parent.moveBefore && el.isConnected && parent.isConnected ? parent.moveBefore(el, ref) : parent.insertBefore(el, ref));
const holdDraws = (route) => ((holding = route), (held = null));
const releaseHeld = (route) => {
  if (holding !== route) return;
  holding = null;
  if (held) (put(app, ...held), fromTop());
  held = null;
};

/** Platform settings: the persistent "sandbox off" notice, the owner's time zone and jobs. */
let settings = null;
/** Only this module can assign `settings` (an import is read-only): the others go through this. */
const setSettings = (s) => (settings = s);
/** The browser's time zone: the default for the owner's, until they set one. */
const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
/**
 * The default for the owner's language, until they set one: English as the browser's region writes it ("en-SE" for a
 * Swedish browser: day before month, 24 hours). Hewn's words are English, so a date in them stays English. A region
 * Intl has no English for is en-GB, and the US is en-US. A native language is a pick under Dates.
 */
export const englishFor = (tag) => {
  try {
    const region = new Intl.Locale(tag).maximize().region;
    if (!region || region === "US") return "en-US";
    const en = `en-${region}`;
    return new Intl.DateTimeFormat(en).resolvedOptions().locale === en ? en : "en-GB";
  } catch {
    return undefined;
  }
};
const browserLocale = () => englishFor(navigator.language);
const loadSettings = async () => {
  settings = await api("/settings").catch(() => null);
  // Taken from the browser the first time, editable under Settings › General.
  if (settings && !settings.timeZone && browserZone()) settings = await api("/settings", { method: "PUT", body: { timeZone: browserZone() } }).catch(() => settings);
  // So is the language apps write dates in (ctx.locale), editable there as Dates.
  if (settings && !settings.locale && browserLocale()) settings = await api("/settings", { method: "PUT", body: { locale: browserLocale() } }).catch(() => settings);
  // The host's builder goes by the name the host gives it, which only /tools knows: once per load.
  if (settings?.builder === "remote" || settings?.intake === "remote") for (const t of await api("/tools").catch(() => [])) if (t.remote) rememberAgents([{ id: t.name, name: t.label }]);
  return settings;
};
const sandboxNotice = () =>
  settings?.sandbox === false &&
  !settings.hosted &&
  h("div", { class: "notice danger sandbox-off" }, h("span", {}, "Sandbox is off and app code runs with your full access, so turn it on in ", h("a", { href: "#/settings/general" }, "Settings"), "."));

const GLYPH = ["##..#", ".#..#", ".####", ".#..#", ".#..#"];
const brandGlyph = () => pixelGlyph(rowCells(GLYPH));
const brandTile = (size = 28) => h("span", { class: `app-icon brand${size < 24 ? " mini" : ""}`, style: { "--size": `${size}px` } }, brandGlyph());
const brand = () => h("a", { class: "brand-link", href: "#/" }, brandTile(), h("span", { class: "brand-name" }, BRAND));
/** The Hewn mark alone, at the far left of every page's top bar but Home's own pages (D8): one press goes Home. */
const homeMark = () => h("a", { class: "home-mark", href: "#/", "aria-label": "Home", title: "Home" }, brandTile());

/** Where Official Tools are: one step into + New. */
const HEWNS_TOOLS = "#/new/apps";

const NAV = [
  ["Home", "#/", "home"],
  ["Agents", "#/agents", "agents"],
  ["Connections", "#/connections", "accounts"],
  ["Settings", "#/settings", "settings"],
];
/**
 * The one top bar every screen uses: left / centre / right slots on a fixed-height grid, so the
 * brand, back buttons and glass bars sit in the same place everywhere.
 */
const bar = ({ left, center, right } = {}) =>
  h("header", { class: "topbar" }, h("div", { class: "topbar-left" }, left), h("div", { class: "topbar-center" }, center), h("div", { class: "topbar-right" }, right));
/** The pages this tab has gone through (trail.js): the router writes it, Back reads it. */
const pageTrail = tabTrail(() => sessionStorage);
/**
 * Back: to the page the owner came from, or, on a page with nothing before it (opened from a link), to its parent
 * (`label`, `href`). Under the parent's name when that's where it goes, else "Back" (hewn #661). `label` is words, or a
 * tool named with its glyph (capRef).
 */
/**
 * `named`: the link keeps its label wherever it goes back to (a version's page names its tool, as Versions does, and
 * goes back where the owner came from, the steward on #784); otherwise one going elsewhere than `href` says Back.
 */
const backLink = (label, href, attrs = {}, { named = false } = {}) => {
  const to = backTo(pageTrail.read(), label, href);
  return h("a", { ...attrs, href: to.href }, "‹ ", named ? label : to.label);
};
/** Back beside the Hewn mark (D8). Back that would only go Home isn't shown: the mark does that. */
const glassBack = (label, href, opts) => [homeMark(), pageOf(backTo(pageTrail.read(), label, href).href) !== "#/" && h("div", { class: "glass-bar" }, backLink(label, href, {}, opts))];

/**
 * Main pages: brand left; the tabs, the Docs button and the Inbox right. On a phone the tabs fold into a ☰ menu
 * while the Docs button and the Inbox stay visible. `back` ([label, href]): a page one step in (New, Official Tools) has
 * its back button where the brand is.
 */
const topBar = (active, { back } = {}) => {
  const menuBtn = h("button", { "aria-label": "Menu" }, "☰");
  menuBtn.addEventListener("click", () => menuFrom(menuBtn, NAV.map(([label, href]) => [label, () => go(href)])));
  return bar({
    left: back ? glassBack(...back) : brand(),
    right: [
      h("button", { class: "palette-btn", "aria-label": "Search and commands", title: `Search and commands (${searchKey()})`, onclick: () => commandPalette() }, h("span", {}, "Search"), h("kbd", {}, searchKey())),
      h("nav", { class: "glass-bar main-nav", "aria-label": "Main" }, NAV.map(([label, href, key]) => h("a", { href, "aria-current": key === active ? "page" : undefined }, label))),
      h("div", { class: "glass-bar nav-menu" }, menuBtn),
      docsBtn,
      inboxBtn,
    ],
  });
};

/** Moment screens and Info: a back button, optional actions on the right. */
const backBar = (label, href, right, opts) => bar({ left: glassBack(label, href, opts), right });

/** A standard page: top bar (its tab active, or `{ back: [label, href] }` for a page a step in), notices, a centred column of the given width. */
const page = (active, width, ...content) => view(typeof active === "string" ? topBar(active) : topBar("", active), sandboxNotice(), h("main", { class: "column", style: { "--w": `${width}px` } }, content));

/** The ASCII H, only on moment screens. Returns [field, ...rest] wrapper so the rest sits above it. `asciiPos` places it
 *  (a style), or names its class (`{ class }`) where app.css places it, as it does where a phone needs it elsewhere. */
function moment(asciiPos, ...content) {
  const { class: cls, ...style } = asciiPos;
  const pre = h("pre", { class: cls, style });
  if (window.hewnAscii) {
    const stop = window.hewnAscii(pre, { cols: 64, rows: 40 });
    onLeave(stop);
  }
  return [h("div", { class: "ascii-field", "aria-hidden": "true" }, pre), h("div", { class: "moment" }, content)];
}

async function hues(first = []) {
  const list = [...(await caps().catch(() => new Map())).values()];
  return [...first, ...list.map(tintOf)].slice(0, 4);
}

/** "this Mac" / "this computer" / "this server": where Hewn (and the agents it runs) live. */
let machineWords = null;
async function hewnMachine() {
  if (machineWords) return machineWords;
  const [status, remote] = await Promise.all([api("/status").catch(() => ({})), api("/remote").catch(() => ({}))]);
  const local = remote.here !== "public";
  const word = !local ? "this server" : /Mac/i.test(navigator.platform) ? "this Mac" : "this computer";
  return (machineWords = { word, name: status.machine ?? null, here: remote.here ?? "local", text: `${word}${status.machine && !local ? ` (${status.machine})` : ""}` });
}
