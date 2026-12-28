// SPDX-License-Identifier: AGPL-3.0-or-later
// Official Tools (Q1–Q3, Q5), under + New: one grid of Official Tools, shipped with the
// release, so it works offline. A tool's page: its screens, Hewn's reading, its operations, what it
// needs, Source code, Install (or Open and Install a copy). Installing opens the one install sheet.
// (The file keeps the name of the Hub tab it was until 0.4.11.)
import { api, appIcon, buttonWaits, capRef, caps, enc, fail, h, hitlTag, invalidateCaps, kindTag, modal, opDescription, refList, setWallpaper, sheetActions, skeleton, toast, verChip } from "../kit.js";
import { settingLabel } from "./grants.js";
import { btnGlyph } from "./glyphs.js";
import { brandTile, goAfter, HEWNS_TOOLS, hues, page, put, rewriter, stillHere, topBar, view } from "./frame.js";
import { bundleTile, firstNotice, guideStrip, installFromFileOrLink, installSheet, keptAndSent, sourceSheet, toolRef } from "./install.js";
import { isDark } from "./appearance.js";
import { pollInbox } from "./inbox.js";
import { titleCase } from "./models.js";
import { openCapability } from "./tool-actions.js";

export { hubCard, hubPage, hubToolPage, offerUpdatesAgain, updateTool, updatesNotNow, updatesSheet };

const PER_PAGE = 9;

/** A card image's URL: it carries the release, so an upgrade's new screens aren't hidden by a cached old one. */
const imageUrl = (c, name) => `/api/hub/${enc(c.id)}/image/${name}?v=${enc(c.release)}`;

/**
 * One of a tool's card images (`screen`, `widget`) in the theme the page is drawn in: its dark one (`screen-dark`) on a
 * dark page, when it has one. It follows a change live: the owner's choice in Settings, or the system's while
 * Appearance follows it (themedImages).
 */
function shotImg(c, name, attrs = {}) {
  const light = imageUrl(c, name);
  const dark = c.images.includes(`${name}-dark`) ? imageUrl(c, `${name}-dark`) : light;
  return h("img", { ...attrs, src: isDark() ? dark : light, "data-light": light, "data-dark": dark });
}
/** Every card image on the page, in the theme it's drawn in now. */
const themedImages = () => {
  for (const img of document.querySelectorAll("img[data-dark]")) {
    const src = isDark() ? img.dataset.dark : img.dataset.light;
    if (img.getAttribute("src") !== src) img.setAttribute("src", src);
  }
};
addEventListener("hewn:theme", themedImages);
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", themedImages);

/**
 * What a tool needs, in words, for its card, a sentence a line: nothing shown when it needs nothing; "Uses a model" and the
 * tools it uses, then those it works with but doesn't need (optional), one by name with its glyph (`names`: see
 * toolRef), more as how many. The model is set up on its install sheet, not named on the card (the owner, #872). The hosts
 * it reaches and a connection's secret are on its install sheet and its page, not on the card (#675).
 */
function needsLine(c, names) {
  const uses = (c.needs.tools ?? []).map((id) => toolRef(id, names));
  const works = (c.worksWith ?? []).map((id) => toolRef(id, names));
  // One line for what it uses and one for what it works with: one app by name with its glyph, more as how many (the names
  // are on the install sheet and the app page, a row each).
  const apps = (refs) => (refs.length > 1 ? `${refs.length} apps` : refs[0]);
  const line = (...parts) => h("div", { class: "small hub-needs" }, ...parts, ".");
  return [c.needs.model && line("Uses a model"), uses.length > 0 && line("Uses ", apps(uses)), works.length > 0 && line("Works with ", apps(works))];
}

/** A secret's tile: amber, with a key's 5×5 glyph (the page's card's, at 40 px). */
const KEY_GLYPH = [[2, 0], [3, 0], [4, 0], [2, 1], [4, 1], [2, 2], [3, 2], [4, 2], [1, 3], [0, 4]];
const secretTile = (size) => bundleTile({ id: "secret", name: "secret", icon: { hue: 75, saturation: 100, glyph: KEY_GLYPH } }, size);


/**
 * Secret, on a connection's page: what it is, what it lets the connection do and not, a line more when it needs one,
 * and where to make one.
 */
function secretCard(k) {
  return h(
    "div",
    { class: "card info-section secret-card" },
    h("div", { class: "info-section-head" }, h("span", { class: "eyebrow" }, "Secret")),
    h("div", { class: "row tight" }, secretTile(40), h("div", { class: "grow col" }, h("span", { class: "strong" }, k.title), h("span", { class: "small muted" }, k.kind))),
    h("div", { class: "secret-grid" }, k.can.flatMap((r) => [h("span", {}, r.what), h("span", { class: `secret-word ${r.tone}` }, r.word)])),
    k.note && h("div", { class: "small muted" }, k.note),
    h("a", { class: "link sm self-start", href: k.where, target: "_blank", rel: "noopener noreferrer" }, "Where to make one ›"),
  );
}

/** The Official mark: Hewn's 16px tile and the word, in the accent's ink. */
const official = () => h("span", { class: "row tight hub-official" }, brandTile(16), h("span", { class: "small" }, "Official"));

/**
 * Why a card's Install waits for a tool that needs others first, in words (its title, and a screen reader's): "Depends on
 * GitHub connection, install it first." Without the card's own name: the card shows it two rows up (the owner, #642).
 */
function firstWords(c, shelf = []) {
  const ns = c.missing.map((id) => firstName(id, shelf));
  return `Depends on ${andList(ns)}, ${installFirst(ns)}`;
}

/** The words after the tools: "install it first." for one, "install them first." for more. */
const installFirst = (ns) => `install ${ns.length === 1 ? "it" : "them"} first.`;

/** A tool a card's tool needs, as the card names it: "GitHub connection", "Plant Log", or its id when Official Tools don't have it. */
function firstName(id, shelf = []) {
  const x = shelf.find((t) => t.id === id);
  return !x ? id : x.kind === "connection" ? `${x.name} connection` : x.name;
}

/**
 * The same words as firstWords, shown on the card, each tool with its glyph as everywhere in the web client: the
 * each tool it needs as a link to its page in Official Tools ("Depends on ◎ GitHub connection, install it first.").
 */
function firstLine(c, names = {}) {
  const shelf = names.shelf ?? [];
  const link = (id) => {
    const x = shelf.find((t) => t.id === id);
    return x ? h("a", { class: "hub-card-first", href: `${HEWNS_TOOLS}/${enc(id)}${names.guide ? `?${GUIDE}` : ""}` }, toolRef(id, names), x.kind === "connection" ? " connection" : "") : toolRef(id, names);
  };
  // As andList joins them: "A, B and C", each comma kept with the name before it.
  const ns = c.missing.map(link);
  return ["Depends on ", ...refList(ns, ","), ` ${installFirst(ns)}`];
}

/** A click handler that runs once at a time: a second tap while the first is still opening does nothing. */
function oneAtATime(run) {
  let busy = false;
  return () => {
    if (busy) return;
    busy = true;
    Promise.resolve()
      .then(run)
      .finally(() => (busy = false));
  };
}

/** The Install button of a card, or of a tool's page: Hewn's install glyph and the word. */
const installButton = (attrs, words = "Install") => h("button", attrs, btnGlyph("install"), h("span", {}, words));

/**
 * One card (Q2) in Official Tools. `names`: where it looks up the tools it names (toolRef). `guide`: opened from Get
 * started. The card opens the tool's page; its Install, at the bottom right, opens the install sheet at once. An
 * installed tool's card has none. One that needs another tool first has it off, saying why.
 */
function hubCard(c, { names, guide = false } = {}) {
  // The screen fills its 16:9 frame (the shots are taken at 16:9), cut at the bottom if anything.
  const shot = c.images.includes("screen") ? shotImg(c, "screen", { alt: "", loading: "lazy" }) : h("span", { class: "hub-shot-empty" }, bundleTile(c, 48));
  let install = null;
  if (!c.installed) {
    const waits = c.missing.length > 0;
    // Off, it says why: on hover (its title), to a screen reader (described by the line), and on a tap or click, which
    // shows the line above the card's foot (a phone has no hover).
    const why = waits ? h("p", { class: "small warn-text hub-card-why", id: `hub-first-${c.id}`, role: "status", hidden: true }, ...firstLine(c, names)) : null;
    const button = installButton({ class: "sm hub-card-install", "aria-label": `Install ${c.name}`, ...(waits ? { "aria-disabled": "true", title: firstWords(c, names?.shelf), "aria-describedby": why.id } : {}) });
    // One sheet for a double tap: the second waits for the first to open.
    button.addEventListener("click", waits ? () => (why.hidden = false) : oneAtATime(() => installFromHub(c.id, guidedInstall(c, guide)).catch(fail)));
    install = { why, button };
  }
  // The card is a box, its name the link (stretched over the whole card), so Install can sit in it as a button of its own.
  return h(
    "div",
    { class: "card hub-card" },
    h("div", { class: "hub-shot" }, shot),
    h(
      "div",
      { class: "hub-card-body" },
      h("div", { class: "row tight" }, bundleTile(c, 28), h("a", { class: "strong grow clip-1 hub-card-link", href: `${HEWNS_TOOLS}/${enc(c.id)}${guide ? `?${GUIDE}` : ""}` }, c.name), c.installed && h("span", { class: "pill ok hub-installed" }, "Installed")),
      h("div", { class: "small muted" }, c.line),
      needsLine(c, names),
      h("div", { class: "grow" }),
      install?.why,
      h("div", { class: "hub-card-foot" }, official(), install?.button),
    ),
  );
}

/** Stage an Official tool and open the install sheet (Hewn's reading ships with it; a name you have already is offered as "<name> 2"). `open`: the tool opens once it's installed (Get started's way in). */
async function installFromHub(id, { open = false, guide = false } = {}) {
  const preview = await api(`/hub/${enc(id)}/stage`, { method: "POST" });
  return installSheet(preview, { from: "Official App", open, guide });
}
/**
 * How Install goes from Get started: an app opens once it's live (and takes Get started on past its door); a connection,
 * which waits for its secret, only keeps the way back to Get started.
 */
const guidedInstall = (t, guide) => (!guide ? {} : t.kind === "connection" ? { guide: true } : { open: true });

/** Get started's way into Official Tools (#488): its address asks for it, and Get started is there to go back to. */
const GET_STARTED = "get-started";
const GUIDE = "guide=get-started";
/** Get started, when the address asks for it and it's installed: its card, or null. */
const guided = (q, all) => (q?.get("guide") === GET_STARTED && all?.get(GET_STARTED)?.version ? all.get(GET_STARTED) : null);

/** Official Tools are a step into + New: their back button goes to New. */
const TO_NEW = { back: ["New", "#/new"] };

/** Q2 Official Tools: search, Install from a file or link, All · Official · popular tags, one grid, paging. */
async function hubPage(q) {
  const here = stillHere();
  page(TO_NEW, 960, skeleton("30%", "90%", "90%"));
  const [{ tools }, all] = await Promise.all([api("/hub"), caps().catch(() => new Map())]);
  if (!here()) return;
  const guide = guided(q, all);
  // `guide`: the links on a card keep the way back to Get started.
  const names = { all, shelf: tools, guide: !!guide };
  // Under Get started's card, every Official App but Get started itself (it's the card above it): the apps, then the
  // connections in a group of their own (round 2). One that needs another first says so on its card, as anywhere.
  const listed = guide ? tools.filter((t) => t.id !== GET_STARTED) : tools;
  let filter = q?.get("tag") ?? "all";
  let text = "";
  let at = 0;
  const grid = h("div", { class: "hub-grid" });
  // From Get started: the connections' own group, under the apps, with no paging (all of them show).
  const connGrid = h("div", { class: "hub-grid" });
  const connGroup = h("section", { class: "hub-group", "aria-labelledby": "hub-conn-h", hidden: true }, h("h2", { id: "hub-conn-h" }, "Connections"), connGrid);
  const paging = h("div", { class: "row between hub-paging" });
  const chips = h("div", { class: "row tight wrap grow" });
  // Popular tags: the ones on the most tools.
  const counts = new Map();
  // From Get started, the apps' tags: the connections' would push them out of the six.
  for (const t of listed) if (!guide || t.kind !== "connection") for (const tag of t.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  const popular = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 6).map(([t]) => t);
  const search = h("input", { type: "search", class: "grow", placeholder: `Search ${listed.length} apps`, "aria-label": "Search Official Apps" });
  search.addEventListener("input", () => ((text = search.value.trim().toLowerCase()), (at = 0), draw()));
  const chip = (key, label) => h("button", { class: `chip plain ${filter === key ? "selected" : ""}`, onclick: () => ((filter = key), (at = 0), draw()) }, label);
  const draw = () => {
    put(chips, chip("all", "All"), h("button", { class: `chip plain ${filter === "official" ? "selected" : ""}`, onclick: () => ((filter = "official"), (at = 0), draw()) }, brandTile(16), "Official"), popular.length > 0 && h("span", { class: "chip-divider" }), popular.map((t) => chip(t, t)));
    const shown = listed.filter((t) => (filter === "all" || filter === "official" ? true : t.tags.includes(filter)) && (!text || `${t.name} ${t.line} ${t.tags.join(" ")}`.toLowerCase().includes(text)));
    const card = (c) => hubCard(c, { names, guide: !!guide });
    const none = h("div", { class: "muted hub-none" }, "None of the Official Apps matches that.");
    if (guide) {
      const apps = shown.filter((t) => t.kind !== "connection");
      const conns = shown.filter((t) => t.kind === "connection");
      put(grid, apps.length ? apps.map(card) : conns.length ? null : none);
      grid.hidden = !apps.length && !!conns.length;
      put(connGrid, conns.map(card));
      connGroup.hidden = !conns.length;
      return put(paging);
    }
    put(grid, shown.length ? shown.slice(at, at + PER_PAGE).map(card) : none);
    const pages = shown.length > PER_PAGE;
    put(
      paging,
      pages && h("span", { class: "small faint" }, `${at + 1}–${Math.min(at + PER_PAGE, shown.length)} of ${shown.length}`),
      pages && h("span", { class: "row tight" }, h("button", { class: "sm", disabled: at === 0, onclick: () => ((at -= PER_PAGE), draw()) }, "‹ Previous"), h("button", { class: "sm", disabled: at + PER_PAGE >= shown.length, onclick: () => ((at += PER_PAGE), draw()) }, "Next ›")),
    );
  };
  draw();
  page(
    TO_NEW,
    960,
    guide && guideStrip(guide),
    h("div", { class: "row hub-head" }, h("h1", { class: "flush" }, "Official Apps"), search, installButton({ onclick: () => installFromFileOrLink().catch(fail) }, "Install from a file or link…")),
    h("div", { class: "row" }, chips),
    grid,
    guide && connGroup,
    paging,
  );
}

/** A screenshot, larger: the whole image, over the page; a click or Esc closes it. */
const enlarge = (c, name, alt) =>
  modal((close) => [shotImg(c, name, { class: "lightbox-img", alt, onclick: () => close() }), sheetActions(h("button", { onclick: () => close() }, "Close"))], { width: 1200, cls: "lightbox" });

/**
 * Q3 one of the Official Tools: its page. From Get started (`?guide=get-started`), the tool opens once it's installed.
 * `?install=1` (the Inbox's link to Get started after an update) opens its install sheet over it once drawn, when it
 * isn't installed and needs nothing first; the owner installs it there.
 */
async function hubToolPage(id, q) {
  const here = stillHere();
  const rewrite = rewriter();
  let guide = q?.get("guide") === GET_STARTED;
  const back = () => ["Official Apps", guide ? `${HEWNS_TOOLS}?${GUIDE}` : HEWNS_TOOLS];
  view(topBar("", { back: back() }), h("main", { class: "column", style: { "--w": "880px" } }, skeleton("40%", "90%", "70%")));
  const [t, all, { tools: shelf }] = await Promise.all([api(`/hub/${enc(id)}`), api("/capabilities").catch(() => []), api("/hub").catch(() => ({ tools: [] }))]);
  if (!here()) return;
  guide = !!guided(q, new Map(all.map((c) => [c.id, c])));
  setWallpaper(await hues([t.icon?.hue ?? 250]));
  if (!here()) return;
  // Yours, under whatever name you installed it (Hewn says which).
  const mine = t.installedAs && all.find((c) => c.id === t.installedAs);
  // The screen sets out the tool with its widget; the widget alone only when there's no screen.
  const shots = t.images.includes("screen") ? ["screen"] : t.images.filter((n) => n === "widget");
  const install = oneAtATime(() => installFromHub(t.id, guidedInstall(t, guide)).catch(fail));
  // Q5 its source: the install sheet's code browser, on the tool as it ships.
  const source = () => sourceSheet(t, { code: `/hub/${enc(t.id)}/code` }).catch(fail);
  // The tools it names, by name with their glyphs.
  const names = { all: new Map(all.map((c) => [c.id, c])), shelf };
  const needs = [
    // Tagged in sentence case, as the Allow sheet tags them (#709).
    ...t.needs.hosts.map((x) => h("li", {}, kindTag("Site"), h("div", { class: "grow" }, h("span", {}, x)))),
    // A host the owner sets (a Ghost site's address): named in a sentence by its setting's description, without its example.
    ...(t.needs.settingHosts ?? []).map((x) => h("li", {}, kindTag("Site"), h("div", { class: "grow" }, h("span", {}, `${settingLabel(x.description, x.name)}, which you set after install.`)))),
    t.needs.model && h("li", {}, kindTag("Model", "accent"), h("div", { class: "grow" }, h("span", {}, "Use a model"), h("span", { class: "sub" }, `${titleCase(t.needs.model)} tier, asked on first use`))),
    ...t.needs.tools.map((x) => h("li", {}, kindTag("App", "accent"), h("div", { class: "grow" }, h("span", {}, "Uses ", toolRef(x, names))))),
    ...(t.worksWith ?? []).map((x) => h("li", {}, kindTag("App"), h("div", { class: "grow" }, h("span", {}, "Works with ", toolRef(x, names)), h("span", { class: "sub" }, "Optional")))),
  ].filter(Boolean);
  const shot = (n) => {
    const alt = `${t.name}: ${n === "screen" ? "the page" : "the widget"}`;
    return h("button", { class: `hub-shot-btn ${n}`, "aria-label": `${alt}, larger`, onclick: () => enlarge(t, n, alt) }, shotImg(t, n, { alt }));
  };
  view(
    topBar("", { back: back() }),
    h(
      "main",
      { class: "column hub-page", style: { "--w": "880px" } },
      shots.length > 0 && h("div", { class: `hub-shots n${shots.length}` }, shots.map(shot)),
      h(
        "div",
        { class: "info-head" },
        bundleTile(t, 64),
        h("div", { class: "grow col" }, h("h1", { class: "title-xl" }, t.name), h("div", { class: "row tight wrap hub-pills" }, h("span", { class: "pill accent" }, "Official"), verChip(t.version), mine && h("span", { class: "pill ok hub-installed" }, "Installed"))),
        mine ? h("span", { class: "row tight" }, installButton({ onclick: install }, "Install a copy"), h("button", { class: "primary lg", onclick: () => openCapability(mine).catch(fail) }, "Open")) : installButton({ class: "primary lg", onclick: install, disabled: t.missing.length > 0 }),
      ),
      // A tool it calls that you don't have: installed first, so Install waits.
      !mine && t.missing.length > 0 && firstNotice(t.missing, undefined, { guide }),
      h(
        "div",
        { class: "hub-cols" },
        h(
          "div",
          { class: "stack-md" },
          h("div", { class: "card info-section hub-what" }, h("div", { class: "info-section-head" }, h("span", { class: "eyebrow" }, "Summary")), h("div", { class: "pretty" }, t.summary.message), keptAndSent(t.summary), h("button", { class: "link self-start install-source", onclick: source }, btnGlyph("code"), h("span", {}, "Source code ›"))),
          h("div", { class: "card info-section" }, h("div", { class: "info-section-head" }, h("span", { class: "eyebrow" }, "Operations ", h("span", { class: "faint" }, String(t.operations.length)))), h("ul", { class: "list" }, t.operations.map((o) => h("li", { class: "op-row" }, h("div", { class: "grow" }, h("span", { class: "mono" }, o.name), opDescription(o.description, o.name, { "data-bare-name": "" })), h("span", { class: `pill ${o.sideEffect === "read" ? "" : o.sideEffect === "destructive" ? "danger" : "accent"}` }, o.sideEffect), o.hitl && hitlTag())))),
        ),
        h(
          "div",
          { class: "stack-md" },
          t.secretCard && secretCard(t.secretCard),
          h("div", { class: "card info-section" }, h("div", { class: "info-section-head" }, h("span", { class: "eyebrow" }, "What it needs")), h("ul", { class: "list" }, needs.length ? needs : h("li", {}, h("span", { class: "dot ok" }), h("span", { class: "grow muted" }, "Nothing outside the app is needed.")))),
          // A version opens its code, as a version does in Info.
          h(
            "div",
            { class: "card info-section" },
            h("div", { class: "info-section-head" }, h("span", { class: "eyebrow" }, "Versions")),
            h("ul", { class: "list" }, [...t.versions].sort((a, b) => b.version - a.version).map((v) => h("li", { class: "hub-version", tabindex: 0, onclick: source, onkeydown: (e) => e.key === "Enter" && source() }, verChip(v.version), h("span", { class: "grow" }, v.line), h("span", { class: "col hub-version-side" }, h("span", { class: "small faint" }, new Date(v.date).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" })), h("span", { class: "faint install-source" }, btnGlyph("code"), h("span", {}, "Source code ›")))))),
          ),
        ),
      ),
    ),
  );
  if (q?.get("install") === "1") {
    // Once: back on this page, or a reload, shows the page alone.
    rewrite(`#/new/tools/${enc(id)}`);
    if (!mine && !t.missing.length) install();
  }
}

// ---------- updates (#472): a later version of an Official tool you installed and haven't changed ----------

/** An update whose needed tools are all being updated already: Update is there, and it starts after them (`hubUpdate`). */
export const waitsOnUpdates = (u) => u.missing?.length > 0 && u.missing.every((id) => u.updating?.includes(id));

/** "A and B", "A, B and C". */
const andList = (xs) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

/**
 * Starts one tool's update (`u` from /api/hub-updates): its next version, through the usual checks. `after`: the build
 * of the update it waits for (it starts once that one is live). Resolves with the build.
 */
async function startUpdate(u, after) {
  const b = await api(`/hub-updates/${enc(u.capabilityId)}`, { method: "POST", ...(after ? { body: { after } } : {}) });
  invalidateCaps();
  return b;
}

/** Update, from a tool's page or the sheet's row: the build's page follows, as an install's does. */
async function updateTool(u, button) {
  const waited = button && buttonWaits(button, "Updating…");
  const goOn = goAfter();
  try {
    const b = await startUpdate(u);
    pollInbox();
    waited?.(false);
    goOn(`#/b/${enc(b.buildId)}`);
    return true;
  } catch (e) {
    waited?.();
    fail(e);
    return false;
  }
}

/**
 * The Inbox's "N updates" row opens this: each tool with v1 → v2 and what it brings, an Update for each, and one
 * button for all of them. Each keeps its data; the owner's press starts it.
 */
async function updatesSheet(only) {
  // The Inbox row's: those not set aside (Not now) and still offered. From a tool's page (What changed): that one.
  let updates = (await api("/hub-updates")).filter((u) => (only ? u.capabilityId === only : u.offered && !u.notNow));
  const all = await caps().catch(() => new Map());
  if (!updates.length) return toast("Your Official Apps are up to date", { dot: "" });
  return modal(
    (close) => {
      const list = h("ul", { class: "list upd-list" });
      const every = h("button", { class: "primary" });
      // In Update all: one that needs nothing first, or one that needs a single tool whose update is in the list.
      const inAll = (u) => !u.missing?.length || waitsOnUpdates(u) || (u.missing.length === 1 && u.behind?.includes(u.missing[0]) && updates.some((x) => x.id === u.missing[0] && !x.missing?.length));
      const draw = () => {
        if (!updates.length) return close(true);
        put(list, updates.map(row));
        // Those that need a tool first wait out of "all", unless that tool's update is in the list: it goes first.
        const ready = updates.filter(inAll).length;
        every.textContent = ready === 2 ? "Update both" : `Update all ${ready}`;
        every.hidden = ready < 2;
      };
      // Updates for this tool stop being offered: out of this list and the Inbox; its page turns them back on.
      const stopOffering = async (u, button) => {
        const waited = buttonWaits(button);
        try {
          await api(`/hub-updates/${enc(u.capabilityId)}/offered`, { method: "PUT", body: { offered: false } });
        } catch (e) {
          return waited(), fail(e);
        }
        updates = updates.filter((x) => x !== u);
        pollInbox();
        toast(`Updates for ${u.name} are off until you turn them on again in Info.`);
        draw();
      };
      const row = (u) => {
        const needs = u.missing?.length > 0 && !waitsOnUpdates(u);
        const update = !needs && h("button", { class: "sm" }, "Update");
        if (update) update.addEventListener("click", async () => (await updateTool(u, update)) && close(true));
        const off = h("button", { class: "link sm upd-off" }, "Turn off updates for this app");
        off.addEventListener("click", () => stopOffering(u, off));
        return h(
          "li",
          {},
          appIcon(all.get(u.capabilityId) ?? { id: u.capabilityId, name: u.name }, { size: 36 }),
          h(
            "div",
            { class: "grow col" },
            // In Official Apps' numbers, as Info and the band have them (#672).
            h("span", {}, `${u.name} `, verChip(u.official.from), " → ", verChip(u.official.to)),
            // What it brings: one line, or one for each Official version since, newest first.
            (u.changes?.length ?? 0) > 1 ? h("ul", { class: "upd-changes sub" }, u.changes.map((c) => h("li", {}, c.line))) : u.line && h("span", { class: "sub" }, u.line),
            u.missing?.length > 0 && firstNotice(u.missing, close, { subject: verChip(u.official.to), cls: "sub upd-needs", behind: u.behind, behindAs: u.behindAs, updating: u.updating }),
            !only && off,
          ),
          update,
        );
      };
      every.addEventListener("click", async () => {
        const waited = buttonWaits(every, "Updating…");
        const started = [];
        // Those that need nothing first, then those that wait for one of them: GitHub's, then the app that calls it.
        const builds = new Map();
        for (const u of [...updates.filter((x) => !x.missing?.length || waitsOnUpdates(x)), ...updates.filter((x) => x.missing?.length && !waitsOnUpdates(x) && inAll(x))]) {
          const after = u.missing?.length && !waitsOnUpdates(u) ? builds.get(u.missing[0]) : undefined;
          // Its needed tool's update didn't start: it's left as it is, and that one's error says why.
          if (u.missing?.length && !waitsOnUpdates(u) && !after) continue;
          try {
            builds.set(u.id, (await startUpdate(u, after)).buildId);
            started.push(capRef(all.get(u.capabilityId) ?? { id: u.capabilityId, name: u.name }, u.capabilityId, { size: 16 }));
          } catch (e) {
            fail(e);
          }
        }
        waited(false);
        close(true);
        // Started: out of the Inbox's Updates row at once.
        pollInbox();
        // Each named as everywhere else, glyph and name.
        if (started.length) toast([...refList(started), ` ${started.length === 1 ? "is" : "are"} updating`]);
      });
      draw();
      return [
        h("div", { class: "row sheet-head" }, brandTile(48), h("div", { class: "grow col" }, h("div", { class: "sheet-title" }, "Updates"), h("div", { class: "small faint" }, "Official Apps you haven't changed"))),
        list,
        h("div", { class: "small muted" }, "Data, secrets, settings and schedules stay as they are."),
        sheetActions(h("button", { onclick: () => close() }, "Close"), every),
      ];
    },
    { width: 520, cls: "upd-sheet" },
  );
}

/** Not now: the Inbox's Updates row goes until Official Tools have a newer version of one of them. */
async function updatesNotNow(capabilityIds) {
  for (const id of capabilityIds) await api(`/hub-updates/${enc(id)}/not-now`, { method: "POST" }).catch(() => {});
  pollInbox();
}

/** The way back, on the tool's page: its updates offered again. */
async function offerUpdatesAgain(u) {
  await api(`/hub-updates/${enc(u.capabilityId)}/offered`, { method: "PUT", body: { offered: true } });
  pollInbox();
}
