// SPDX-License-Identifier: Apache-2.0
"use strict";

// Get started: six steps, each explaining one idea where it first matters (#839). What it sets, it sets through Hewn's
// own sheets (hewn.ask, hewn.allow): nothing is set or sent from here. Where the owner is stays in the app
// (save_progress), so leaving and coming back lands on the same step.

const root = document.getElementById("screen");
/** The steps, in order, each with its name in the checklist. */
const STEPS = [
  ["install", "Install an app"],
  ["open", "Open it"],
  ["agent", "Let an agent use it"],
  ["change", "Change it"],
  ["waits", "Choose what waits for you"],
  ["finish", "Finish setup"],
];
/** The screens of Get started before #839, each at the step nearest to it: a Hewn left on one opens there. */
const WAS = { start: "install", ready: "install", builder: "install", describe: "install", sent: "install", services: "install", agents: "agent", reach: "agent", approve: "waits", backups: "finish", usage: "finish", done: "finish" };
const stepOf = (screen) => (STEPS.some(([k]) => k === screen) ? screen : (WAS[screen] ?? "install"));
let progress = { path: null, screen: "install", done: [], style: null };
/** What Hewn says is set up: each step true or false ("refused" when it can't be read). Read again on coming back. */
let setup = {};
// A hosted Hewn (hewn.setup's `hosted`): the agents are the ones in the cloud, and what's managed there (an address,
// backups) isn't shown (#491).
let hosted = false;
/** What hewn.setup answers about, on any Hewn: none of them when it can't be read. */
const SETUP_KEYS = ["background", "builder", "modelKey", "backupFolder", "publicAddress", "passkey", "usageCounts"];
const readSetup = async () => {
  const state = await window.hewn.setup();
  setup = state && typeof state === "object" ? state : {};
};

/**
 * The docs, on the project's docs site: `docsAt("concepts.md#agents")` is the page of docs/concepts.md there, at that
 * heading. The web client's own copies are DOCS_BASE and docsAt in web/app/links.js: this page runs in a frame of its
 * own and can't import them, so they change together.
 */
const DOCS_BASE = "https://docs.hewn.tools/";
const docsAt = (path) => DOCS_BASE + path.replace(/^README\.md/, "").replace(/\.md(?=#|$)/, "/");

const el = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v == null) continue;
    if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat(Infinity)) if (k != null && k !== false) e.append(k);
  return e;
};

const call = (operation, input = {}) => window.hewn.call(operation, input).catch(() => ({ error: "network" }));
const save = async (next) => {
  progress = { ...progress, ...next, done: [...new Set([...progress.done, ...(next.done ?? [])])] };
  await call("save_progress", { path: progress.path, screen: progress.screen, done: next.done ?? [] });
};
const go = async (next) => {
  await save(next);
  draw();
  scrollTo(0, 0);
};
/** To another step: the one left is seen, and ticked in the checklist, when it's left for a later one. */
const to = (screen) => () => {
  const at = stepOf(progress.screen);
  // What a step said under its buttons stays with it.
  said = "";
  const later = STEPS.findIndex(([k]) => k === screen) > STEPS.findIndex(([k]) => k === at);
  return go({ screen, done: later ? [`seen-${at}`] : [] });
};
/**
 * A step done in Hewn's own sheet, opened over this screen (hewn.ask): Get started never sees an address, a key or a
 * folder. Once the sheet closes, what's set up is read again and the screen drawn again.
 */
const askHewn = (sheet) => async (e) => {
  const b = e.currentTarget;
  b.disabled = true;
  await window.hewn.ask(sheet);
  await readSetup();
  draw();
};

// ---------- pictures: 5×5 glyphs on tiles (ui.css .app-icon), agents' marks ----------

const SVG = "http://www.w3.org/2000/svg";
/** A glyph from rows like "..#../.###./…": one square per #. */
function glyph(rows) {
  const svg = document.createElementNS(SVG, "svg");
  // As Home draws a glyph (kit.js pixelGlyph): separate pixels, 0.8 cells with a 0.2 gap, a little margin round them.
  svg.setAttribute("viewBox", "-0.2 -0.2 5.2 5.2");
  svg.setAttribute("class", "glyph");
  rows.split("/").forEach((line, y) =>
    [...line].forEach((c, x) => {
      if (c !== "#") return;
      const r = document.createElementNS(SVG, "rect");
      for (const [k, v] of Object.entries({ x, y, width: 0.8, height: 0.8, rx: 0.08 })) r.setAttribute(k, v);
      svg.append(r);
    }),
  );
  return svg;
}
const tile = (rows, hue, size, s = 1, cls = "") => el("span", { class: `app-icon ${cls}`.trim(), "aria-hidden": "true", style: `--size:${size}px;--hue:${hue};--s:${s}` }, glyph(rows));
const grey = (rows, size) => tile(rows, 0, size, 0);
/** An app named in a sentence, with its glyph, as Hewn's own pages name one (ui.css .cap-ref). */
/** A square: an app with no glyph to show. */
const BLANK = "#####/#...#/#.#.#/#...#/#####";
const appRef = (a, size = 20) => el("span", { class: "cap-ref" }, tile(a.glyph, a.hue, size, a.s ?? 1), el("span", {}, a.name));
/** Get started's own glyph (icon.svg's rows, a sprout) and hue (leaf, #678). */
const OWN = { glyph: "##.../.#.##/..##./..#../#####", hue: 130 };
/** "You": a face (#678). */
const YOU = ".###./#.#.#/#####/#...#/.###.";
/** An agent's mark (its own file here, logos/), black and white on a grey tile. */
const logo = (name, size) =>
  el("span", { class: "app-icon", "aria-hidden": "true", style: `--size:${size}px;--hue:0;--s:0` }, el("span", { class: "icon-mask logo", style: `-webkit-mask-image:url(logos/${name}.svg);mask-image:url(logos/${name}.svg)` }));
const HEWN = "##..#/.#..#/.####/.#..#/.#..#";
/** Install's glyph on a button, as Hewn's own Install buttons have it (web/app/glyphs.js `install`). */
const INSTALL = "#.#.#/.###./..#../#...#/#####";
const installGlyph = () => el("span", { class: "bglyph", "aria-hidden": "true" }, glyph(INSTALL));
/** A picture in the page's theme: `name` and `name-dark` from pics/ (copies of each app's own .hub pictures). */
const pic = (name, alt = "") => [el("img", { class: "pic-lt", src: `pics/${name}.png`, alt }), el("img", { class: "pic-dk", src: `pics/${name}-dark.png`, alt: "" })];
/** A word that has a page in the docs: the word, linked there (in a new tab). */
const kw = (text, path) => el("a", { class: "kw", href: docsAt(path), target: "_blank", rel: "noopener" }, text);

/**
 * The Official Apps the first step offers, each with its own glyph and hue, the line its card has in Official Apps, and
 * what the later steps show of it: five of its operations (`ops`, as its manifest has them), what its page is for, its
 * widget, and what an agent and a change try on it. test/get-started.test.ts holds them to their icon.svg, manifest
 * and listing.
 */
const READY = [
  {
    id: "habits",
    name: "Habits",
    glyph: "....#/...##/#.##./###../.#...",
    hue: 296,
    line: "Keep a streak going on a few daily habits.",
    page: "Open it to check off today.",
    ops: [["add_habit", "write"], ["check_in", "write"], ["undo_check_in", "write"], ["get_day", "read"], ["get_history", "read"]],
    // Get started installs without sample data, so each prompt makes what it then uses.
    // copy-ok: an agent's calls of operations, in mono as a terminal shows them, one a line
    try: { prompt: "Add a habit called Work out in Habits and check it off for today", call: "habits · add_habit@1\nhabits · check_in@1", said: "Work out is checked off for today", shows: (r) => ["The check-in shows on the page of ", r, " at once."] },
  },
  {
    id: "plant-log",
    name: "Plant Log",
    glyph: "#...#/.#.#./..#../#####/.###.",
    hue: 160,
    line: "See which houseplants need water today.",
    page: "Open it to see which plants need water.",
    ops: [["add_plant", "write"], ["water", "write"], ["log_event", "write"], ["list_plants", "read"], ["get_plant", "read"]],
    // copy-ok: an agent's calls of operations, in mono as a terminal shows them, one a line
    try: { prompt: "Add a fern to Plant Log and mark it as watered", call: "plant-log · add_plant@1\nplant-log · water@1", said: "Fern is watered for today", shows: (r) => ["The watering shows on the page of ", r, " at once."] },
  },
  {
    id: "reading-list",
    name: "Reading List",
    glyph: "#####/...../####./...../###..",
    hue: 20,
    line: "Keep track of the books you're reading.",
    page: "Open it to note the page you're on.",
    ops: [["add_book", "write"], ["set_progress", "write"], ["finish_book", "write"], ["list_books", "read"], ["get_covers", "read"]],
    // copy-ok: an agent's calls of operations, in mono as a terminal shows them, one a line
    try: { prompt: "Add Pachinko to Reading List and set it to page 120", call: "reading-list · add_book@1\nreading-list · set_progress@1", said: "Pachinko is at page 120", shows: (r) => ["Page 120 shows in ", r, " at once."] },
  },
];
/** The agents in the cloud, each on a row of its own on the agents step. */
const CLOUD = ["claude", "chatgpt"];
/** The kinds of agent that run on the owner's computer, whose row says so. */
const LOCAL = ["claude-code", "codex", "opencode", "cursor", "vscode", "gemini-cli", "antigravity", "pi-harness"];
/** A kind of agent connected (hewn.setup `connected`, Hewn's catalog ids), by its name, for a row of its own. */
const AGENT_NAMES = {
  "claude-code": "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  claude: "claude.ai",
  chatgpt: "ChatGPT",
  cursor: "Cursor",
  vscode: "VS Code (Copilot)",
  gemini: "Gemini",
  "gemini-cli": "Gemini CLI",
  antigravity: "Antigravity",
  "pi-harness": "Pi Harness",
  other: "Another agent",
};
/** Its mark, for the two Get started carries (logos/), else a plug on a grey tile. */
const agentPic = (kind, size = 32) => (["claude-code", "claude"].includes(kind) ? logo("claude", size) : ["codex", "chatgpt"].includes(kind) ? logo("openai", size) : grey("..#../.#.#./.#.#./#####/#####", size));

/** Where Hewn runs, in the steps' words: "this Mac" on a Mac, "this computer" elsewhere. */
const here = () => (setup.mac ? "this Mac" : "this computer");

// ---------- the apps: which one the steps are about ----------

/** The apps being installed from the first step, while Hewn installs them (hewn.ask "install"). */
const installing = new Set();
/** The apps marked installed whose Open found none (deleted since): they show Install again, on this visit. */
const gone = new Set();
/**
 * How an app of the first step is: "installing" while this screen waits on its install, else as Hewn says (hewn.setup
 * `apps`, read again on coming back), never only as this screen last saw it. Hewn that doesn't say goes by the steps kept.
 */
const appState = (id) => {
  if (installing.has(id)) return "installing";
  if (gone.has(id)) return null;
  if (setup.apps) return setup.apps[id] ?? null;
  return progress.done.includes(`ready-${id}`) ? "installed" : null;
};
const installed = (a) => appState(a.id) === "installed";
/**
 * Another Official App, installed from More in Official Apps: the steps after are about it in general words, since Get
 * started knows only the three above by name (`other`).
 */
const otherApp = (id) => {
  // Named as Official Apps shows it (hewn.setup `names`), else in general words.
  const n = setup.names?.[id];
  const known = n && typeof n.name === "string" && n.name;
  return known
    ? { id, other: true, named: true, name: n.name, glyph: typeof n.glyph === "string" ? n.glyph : BLANK, hue: Number.isInteger(n.hue) ? n.hue : 0, s: typeof n.s === "number" ? n.s : 1 }
    : { id, other: true, name: "Your new app", glyph: BLANK, hue: 0, s: 0 };
};
/**
 * The app the later steps are about: the one installed here last that still is (another Official App too), else any
 * of the three installed, else Habits (the first step skipped).
 */
/** One of the apps installed: one of the three, or another installed here from More in Official Apps. */
const anyInstalled = () => READY.some(installed) || progress.done.some((d) => d.startsWith("ready-") && appState(d.slice("ready-".length)) === "installed");
const chosen = () => {
  const last = progress.done.filter((d) => d.startsWith("ready-")).map((d) => d.slice("ready-".length)).reverse().find((id) => appState(id) === "installed");
  return READY.find((a) => a.id === last) ?? (last ? otherApp(last) : (READY.find(installed) ?? READY[0]));
};

/**
 * While an app installs that this screen isn't waiting on (started before a reload), Hewn is asked again every 3 s
 * (only `apps`, as the page's own look), while the screen shows and for as long as Hewn waits on it (30 minutes).
 */
let lookAgain = 0;
let lookUntil = 0;
/** As long as Hewn waits on an install Get started asked for (connect-service.js INSTALL_WAIT_MS). */
const LOOK_MS = 30 * 60_000;
/** An app this screen isn't waiting on that Hewn says is installing. */
const installingElsewhere = () => READY.some((a) => !installing.has(a.id) && appState(a.id) === "installing");
/** Look again in 3 s: drawn again only when something changed, so a button isn't swapped under a click. */
const poll = () => {
  clearTimeout(lookAgain);
  lookAgain = setTimeout(async () => {
    if (stepOf(progress.screen) !== "install" || document.visibilityState !== "visible" || Date.now() > lookUntil) return;
    const was = JSON.stringify(setup.apps);
    const r = await window.hewn.setup({ poll: true });
    if (r && typeof r === "object" && r.apps) setup = { ...setup, apps: r.apps };
    if (stepOf(progress.screen) !== "install") return;
    if (JSON.stringify(setup.apps) !== was) draw();
    else poll();
  }, 3000);
};
/**
 * What the first, second and fourth steps say under their buttons, kept across draws.
 * @type {string | (string | Node)[]}
 */
let said = "";
/** Install one of the apps in place, with its install sheet's defaults (hewn.ask "install"); done, the next step. */
const install = async (a) => {
  // From the change step's line ("isn't installed"): the line says how the install goes, as the first step's card does.
  const fromChange = stepOf(progress.screen) === "change";
  installing.add(a.id);
  said = "";
  draw();
  const answer = await window.hewn.ask("install", { app: a.id });
  installing.delete(a.id);
  await readSetup();
  const stillThere = fromChange && stepOf(progress.screen) === "change";
  if (answer === "done") {
    gone.delete(a.id);
    // On to the app's step, if the owner is still where it was installed from; else only kept as done.
    if (["install", "open"].includes(stepOf(progress.screen))) return go({ screen: "open", done: [`ready-${a.id}`] });
    said = stillThere ? [appRef(a, 16), " is installed."] : "";
    await save({ done: [`ready-${a.id}`] });
  } else if (stillThere) said = notInstalled(a);
  draw();
};
/** The change step's line for an app that isn't installed: the fact, and Install beside it, which stays on this step. */
const notInstalled = (a) => [appRef(a, 16), " isn't installed.", " ", installButton(a, true, ["Install ", appRef(a, 16)])];
/** Open one of the apps as from Home (hewn.ask "open"), with its way back here. */
const open = async (a) => {
  if ((await window.hewn.ask("open", { app: a.id })) !== "refused") return;
  gone.add(a.id);
  // The app named with its glyph, as everywhere a tool is named.
  said = a.other && !a.named ? "Your new app isn't installed now." : [appRef(a, 16), " isn't installed now."];
  draw();
};
/** An Install button with Install's glyph. */
const installButton = (a, primary, words = "Install") =>
  el("button", { class: primary ? "primary sm" : "sm", disabled: READY.some((x) => appState(x.id) === "installing"), onclick: () => install(a) }, installGlyph(), el("span", {}, words));
/**
 * Step 2 for another Official App (otherApp), always one installed (chosen): the same three parts in general words,
 * with no pictures, and Open for the app itself.
 */
const openOther = (a) => [
  el("div", { class: "title-row" }, tile(a.glyph, a.hue, 44, a.s), el("h1", {}, a.named ? `${a.name} is ready` : "Your new app is ready")),
  el("p", { class: "lede" }, "Every app has three parts."),
  el(
    "div",
    { class: "explain bare" },
    el("div", {}, el("b", {}, "A page"), el("span", {}, "Open the app to see what it holds and does.")),
    el("div", {}, el("b", {}, "A widget on Home"), el("span", {}, kw("Home", "using-hewn.md#home"), " is the first page of Hewn, where your apps live.")),
    el("div", {}, el("b", {}, "Operations"), el("span", {}, "Your agents can run every one of them.")),
  ),
  el("div", { class: "act" }, el("button", { class: "primary", onclick: () => open(a) }, ...(a.named ? ["Open ", appRef(a, 18)] : ["Open the app"]))),
  el("p", { class: "said", role: "status" }, said),
  foot("install", "agent"),
];

/** The glyphs of the lines of the ••• menu, as Hewn draws them (web/kit.js MENU_GLYPHS). */
const MENU = {
  open: "..###/...##/..#.#/.#.../#....",
  change: "...##/..###/.###./##.../#.###",
  info: "..#../...../.##../..#../.###.",
  activity: "#.###/...../#.###/...../#.##.",
  home: "#.#.#/...../#.#.#/...../#.#.#",
  manage: "..#../##.##/.#.#./##.##/..#..",
  delete: "#####/.#.#./.#.#./.#.#./.###.",
};
/**
 * A drawing of the ••• menu of the page of an app, open, with the pointer on Delete…: the lines and classes of the menu
 * in Hewn (ui.css .menu, web/kit.js openMenu, the menu of a capability), so light and dark follow. Only a picture: inert,
 * hidden from a screen reader, and nothing in it can be pressed. On a phone it's the sheet a phone shows instead, with its
 * handle and the app on top (.menu.sheet, .menu-title).
 */
const menuPicture = () => {
  const g = (name) => {
    const s = glyph(MENU[name]);
    s.setAttribute("class", "menu-glyph");
    return s;
  };
  const line = (name, words, cls = "") => el("span", { class: `menu-item ${cls}`.trim() }, g(name), el("span", {}, words));
  // The pointer: black with a white edge in light and dark, as a system's pointer is.
  const pointer = document.createElementNS(SVG, "svg");
  pointer.setAttribute("viewBox", "0 0 16 22");
  pointer.setAttribute("class", "pointer");
  const path = document.createElementNS(SVG, "path");
  for (const [k, v] of Object.entries({ d: "M1 1 L1 17 L5 13 L8 20 L11 19 L8 12 L14 12 Z", fill: "#111", stroke: "#fff", "stroke-width": "1.4", "stroke-linejoin": "round" })) path.setAttribute(k, v);
  pointer.append(path);
  const del = line("delete", "Delete…", "danger hov");
  del.append(pointer);
  const menu = el(
    "div",
    { class: "menu" },
    el("div", { class: "menu-title" }, tile(OWN.glyph, OWN.hue, 36), el("span", {}, "Get started")),
    el("div", { class: "menu-icons" }, [["open", "Open"], ["change", "Change"], ["info", "Info"], ["activity", "Activity"]].map(([n, w]) => el("span", {}, g(n), w))),
    el("hr"),
    el("span", { class: "menu-item" }, g("home"), el("span", {}, "Show on Home"), el("input", { type: "checkbox", class: "switch", checked: true, tabindex: "-1" })),
    el("hr"),
    el("span", { class: "menu-item sub" }, g("manage"), el("span", {}, "Manage")),
    el("hr", { class: "apart" }),
    del,
  );
  return el("div", { class: "dmenu", inert: "", "aria-hidden": "true" }, el("div", { class: "dbar" }, el("span", { class: "dmore" }, "•••")), menu);
};

/** Official Apps, with Get started's card on top and its way back (Hewn draws both). */
const SHELF = "/#/new/tools?guide=get-started";

// ---------- parts of a step ----------

const node = (p, lbl, sub, hl) => el("div", { class: hl ? "node hl" : "node" }, p, el("div", { class: "col" }, el("span", { class: "lbl" }, lbl), sub && el("span", { class: "sub" }, sub)));
const arrow = () => el("span", { class: "arrow", "aria-hidden": "true" }, "→");
const lesson = (...parts) => el("div", { class: "lesson" }, parts);

/**
 * The checklist beside every step (on a phone, a row of dots over "N of 6: <step>"): the steps before this one ticked,
 * each opening its step, and under it the docs for this step. On a phone the docs go to the foot of the step.
 */
function side(at, links) {
  const now = STEPS.findIndex(([k]) => k === at);
  // Ticked: a step the owner went on from, the first one once an app is installed, wherever it was installed, and
  // Finish setup once reached.
  const ticked = (key, i) => (i !== now || key === "finish") && stepDone(key);
  return el(
    "aside",
    { class: "side" },
    el("div", { class: "ttl" }, tile(OWN.glyph, OWN.hue, 28), "Get started"),
    el(
      "ol",
      { "aria-label": "Steps" },
      STEPS.map(([key, name], i) =>
        el(
          "li",
          { class: [ticked(key, i) && "ok", i === now && "here"].filter(Boolean).join(" ") || false },
          el("button", { class: "stepbtn", "aria-current": i === now ? "step" : false, "aria-label": name, onclick: i === now ? null : to(key) }, el("span", { class: "ck", "aria-hidden": "true" }, ticked(key, i) ? "✓" : ""), el("span", { class: "lbl" }, name)),
        ),
      ),
    ),
    el("div", { class: "now" }, `${now + 1} of ${STEPS.length}: ${STEPS[now][1]}`),
    docsList("sdocs", links),
  );
}
/** "In the docs" and a link for each of `links` ([words, path]). */
const docsList = (cls, links) => el("div", { class: cls }, el("span", { class: "eyebrow" }, "In the docs"), links.map(([t, p]) => el("a", { href: docsAt(p), target: "_blank", rel: "noopener" }, `${t} ›`)));

/** Back and Next at the foot of every step; the last step has no Next (its band has Go to Home). Next is the primary once
 * the step is done (`done`). */
function foot(back, next, done = false) {
  return el("div", { class: "gsfoot" }, back && el("button", { class: "ghost", onclick: to(back) }, "‹ Back"), el("span", { class: "grow" }), next && el("button", { class: done ? "primary" : false, onclick: to(next) }, "Next ›"));
}

/** A command to copy, with Copy beside it. */
function commandBlock(command) {
  const copy = el("button", { class: "ghost copy", type: "button" }, "Copy");
  copy.addEventListener("click", async () => {
    const ok = await navigator.clipboard?.writeText(command).then(() => true, () => false);
    copy.textContent = ok ? "Copied" : "Select it to copy";
    setTimeout(() => (copy.textContent = "Copy"), 2000);
  });
  return el("div", { class: "command" }, el("code", {}, command), copy);
}

// ---------- the steps ----------

/** Each step: its docs links, then what it draws. */
const SCREENS = {
  // 1. An app, installed in place with one tap (hewn.ask "install"). Only the Allow sheet opens over this step, when the
  // app asks for something. An app installed shows Open (hewn.ask "open").
  install: {
    docs: [["Apps", "concepts.md#apps"], ["Official Apps", "using-hewn.md#official-apps"]],
    draw: () => {
      const lead = chosen();
      const card = (a) => {
        const now = appState(a.id);
        const act = installed(a)
          ? el("button", { class: "sm", onclick: () => open(a) }, "Open")
          : now === "installing"
            ? el("span", { class: "busy", role: "status" }, el("span", { class: "pbar", "aria-hidden": "true" }, el("i")), "Installing")
            : installButton(a, a === lead);
        return el(
          "li",
          { class: "ocard", "data-app": a.id, "data-lead": a === lead ? "true" : false, style: `--h:${a.hue}` },
          el("div", { class: "shot", "aria-hidden": "true" }, pic(`${a.id}-screen`)),
          el(
            "div",
            { class: "body" },
            el("div", { class: "nm" }, tile(a.glyph, a.hue, 24), el("b", {}, a.name), installed(a) && el("span", { class: "pill ok" }, "Installed")),
            el("p", {}, a.line),
            el("div", { class: "ft" }, el("span", { class: "official" }, tile(HEWN, OWN.hue, 16, 1, "brand"), "Official"), act),
          ),
        );
      };
      if (installingElsewhere()) {
        // A look that ran out before (the owner was away) starts over on coming back to this step.
        if (!lookUntil || Date.now() > lookUntil) lookUntil = Date.now() + LOOK_MS;
        poll();
      } else lookUntil = 0;
      return [
        el("h1", {}, "Pick your first app"),
        el("p", { class: "lede" }, "An ", kw("app", "concepts.md#apps"), " is a program of your own that does a job for you."),
        el("ul", { class: "ocards", "aria-label": "Official Apps" }, READY.map(card)),
        // Where the owner is (this step) is kept already: Hewn opens the link, and the shelf's card leads back here.
        el("p", { class: "small center" }, el("a", { class: "more", href: SHELF }, "More in Official Apps ›")),
        el("p", { class: "said", role: "status" }, said),
        foot(null, "open", anyInstalled()),
      ];
    },
  },

  // 2. What an app is made of: its page, its widget on Home and its operations.
  open: {
    docs: [["Home", "using-hewn.md#home"], ["Widgets", "capabilities.md#widgets"], ["Operations", "capabilities.md#operations"]],
    draw: () => {
      const a = chosen();
      const has = installed(a);
      if (a.other) return openOther(a);
      return [
        el("div", { class: "title-row" }, tile(a.glyph, a.hue, 44), el("h1", {}, has ? `${a.name} is ready` : a.name)),
        el("p", { class: "lede" }, "Every app has three parts."),
        el(
          "div",
          { class: "explain" },
          el("div", {}, el("b", {}, "A page"), el("div", { class: "media" }, pic(`${a.id}-screen`)), el("span", {}, a.page)),
          el("div", {}, el("b", {}, "A widget on Home"), el("div", { class: "media widget" }, pic(`${a.id}-widget`)), el("span", {}, kw("Home", "using-hewn.md#home"), " is the first page of Hewn, where your apps live.")),
          el(
            "div",
            {},
            el("b", {}, "Operations"),
            el("div", { class: "media" }, el("ul", { class: "ops" }, a.ops.map(([n, kind]) => el("li", {}, el("span", { class: kind === "read" ? "pill" : "pill ok" }, kind), el("code", {}, n))))),
            el("span", {}, "Your agents can run every one of them."),
          ),
        ),
        el("div", { class: "act" }, has ? el("button", { class: "primary", onclick: () => open(a) }, "Open ", appRef(a, 18)) : installButton(a, true, ["Install ", appRef(a, 18)])),
        el("p", { class: "said", role: "status" }, said),
        foot("install", "agent"),
      ];
    },
  },

  // 3. What an agent does with an app: a row per agent, then the app's operation called from one.
  agent: {
    docs: [["Agents", "concepts.md#agents"], ["Connecting agents", "agents.md"]],
    draw: () => {
      // One row per agent. Get started hears which kinds of agent are connected (hewn.setup `connected`), never a name:
      // a connected one's row says so, and one outside the rows here gets a row of its own on top. Each Connect opens
      // Hewn's own sheet. A hosted Hewn isn't on this computer: its rows are the agents in the cloud (#491).
      const kinds = new Set(Array.isArray(setup.connected) ? setup.connected : []);
      const connect = (primary) => el("button", { class: primary ? "primary sm" : "sm", onclick: askHewn("agent") }, "Connect…");
      const connected = () => el("span", { class: "pill ok" }, "Connected");
      const row = (p, name, line, button) => el("li", {}, p, el("div", { class: "grow" }, el("div", {}, name), line && el("div", { class: "sub" }, line)), button);
      // The rows are Claude Code, Codex, claude.ai and ChatGPT, and one for any other kind connected: the connected ones
      // come first (#837), each group in this order.
      const shown = [...(hosted ? [] : ["claude-code", "codex"]), ...CLOUD];
      const first = !kinds.size;
      const onHere = (k) => (!hosted && LOCAL.includes(k) ? `On ${here()}` : null);
      const extra = [...kinds].filter((k) => !shown.includes(k)).map((k) => row(agentPic(k), AGENT_NAMES[k] ?? AGENT_NAMES.other, onHere(k), connected()));
      const inCloud = hosted ? null : "In the cloud, with an address of your own.";
      const rows = [
        ...extra.map((x) => [true, x]),
        [kinds.has("claude-code"), !hosted && row(logo("claude", 32), "Claude Code", `On ${here()}`, kinds.has("claude-code") ? connected() : connect(first && setup.agents !== true))],
        [kinds.has("codex"), !hosted && row(logo("openai", 32), "Codex", `On ${here()}`, kinds.has("codex") ? connected() : connect(false))],
        [kinds.has("claude"), row(logo("claude", 32), "claude.ai", inCloud, kinds.has("claude") ? connected() : hosted ? connect(first && setup.agents !== true) : connect(false))],
        [kinds.has("chatgpt"), row(logo("openai", 32), "ChatGPT", inCloud, kinds.has("chatgpt") ? connected() : connect(false))],
      ].filter(([, x]) => x);
      // The agent tried below: the first one connected, in the order of the rows, or the first row's while none is.
      const order = [...[...kinds].filter((k) => !shown.includes(k)), ...shown];
      const lead = order.find((k) => kinds.has(k)) ?? shown[0];
      const leadName = AGENT_NAMES[lead] ?? AGENT_NAMES.other;
      const a = chosen();
      // Another Official App: what to ask in general words, without a call to show.
      const tryIt = a.other
        ? [el("p", {}, `Ask ${leadName} what `, a.named ? appRef(a, 16) : "your new app", " can do."), el("p", { class: "small muted" }, "The agent runs the operations of the app for you.")]
        : null;
      const copy = el("button", { class: "sm", type: "button" }, "Copy");
      copy.addEventListener("click", async () => {
        const ok = await navigator.clipboard?.writeText(a.try.prompt).then(() => true, () => false);
        copy.textContent = ok ? "Copied" : "Select it to copy";
        setTimeout(() => (copy.textContent = "Copy"), 2000);
      });
      return [
        el("h1", {}, "Let an agent use your apps"),
        el("p", { class: "lede" }, "An ", kw("agent", "concepts.md#agents"), " is an AI program that acts for you."),
        el("ul", { class: "list gslist", "aria-label": "Agents" }, rows.filter(([on]) => on).map(([, x]) => x), rows.filter(([on]) => !on).map(([, x]) => x)),
        el("h2", { class: "q" }, `Try it in ${leadName}`),
        tryIt ?? [
          // What the owner types to an agent, word for word: the app named as typed, no glyph.
          el("div", { class: "prompt" }, el("q", { "data-bare-name": "" }, a.try.prompt), copy),
          el(
            "div",
            { class: "tm-term", "aria-hidden": "true" },
            // An agent on this computer runs in a terminal; one in the cloud is only named.
            el("div", { class: "bar" }, agentPic(lead, 16), LOCAL.includes(lead) ? `${leadName} in your terminal` : leadName),
            el("pre", {}, el("span", { class: "pr" }, "> "), `${a.try.prompt}\n`, a.try.call.split("\n").map((c) => [el("span", { class: "call" }, c), "\n"]), el("span", { class: "dim" }, `  ⎿ ${a.try.said}`)),
          ),
          el("p", { class: "small muted" }, a.try.shows(appRef(a, 16))),
        ],
        foot("open", "change", kinds.size > 0),
      ];
    },
  },

  // 4. A change: how it goes live, then four to try on the app. Each only puts its words in the app's own Change box
  // (hewn.ask "change"): nothing is sent, and only the owner's own Send sends them.
  change: {
    docs: [["Changing an app", "building-tools.md#changing-an-app"], ["The build", "building-tools.md#the-build"], ["Versions", "building-tools.md#versions"]],
    draw: () => {
      const a = chosen();
      // While the app installs from this step, the line says so, as the first step's card does.
      const busy = installing.has(a.id) && el("span", { class: "busy line" }, el("span", { class: "pbar", "aria-hidden": "true" }, el("i")), el("span", {}, "Installing ", appRef(a, 16)));
      const status = el("p", { class: "said", role: "status" }, busy || said);
      const ask = async (e, text) => {
        const b = e.currentTarget;
        b.disabled = true;
        said = "";
        status.textContent = "";
        const answer = await window.hewn.ask("change", { app: a.id, text });
        b.disabled = false;
        if (answer !== "refused") return;
        // The app named with its glyph, as everywhere a tool is named.
        said = installed(a) ? [appRef(a, 16), " can't take a change from here."] : notInstalled(a);
        status.replaceChildren(...said);
      };
      const row = ([text, mock], i) =>
        el(
          "div",
          { class: "prev" },
          el("div", { class: "prompt" }, el("q", {}, text), el("button", { class: i === 0 ? "primary sm" : "sm", onclick: (e) => ask(e, text) }, "Ask for this change…")),
          el("span", { class: "arr", "aria-hidden": "true" }, "→"),
          el("div", { class: "mock", "aria-hidden": "true", style: `--mh:${a.hue}` }, mock()),
        );
      return [
        el("h1", {}, "Change any app"),
        // Change… opens the Change box of this page, empty, as Change… on any app does (hewn.change): nothing is sent.
        // Where it couldn't (hewn.canChange: a changed copy, a preview), the word alone.
        el("p", { class: "why" }, "Ask your agent or press ", canChangeHere ? el("button", { class: "kw", type: "button", onclick: () => window.hewn.change() }, "Change…") : "Change…", " on the app at any time."),
        lesson(
          node(tile(YOU, OWN.hue, 32, 0), "You ask", "In plain language"),
          arrow(),
          node(logo("claude", 32), "Build", "Your builder writes the new version", true),
          arrow(),
          node(tile(HEWN, OWN.hue, 32, 1, "brand"), "Check", "The tests run on a copy of your data"),
          arrow(),
          node(logo("claude", 32), "Scan", "Your builder reads the code"),
          arrow(),
          node(tile(a.glyph, a.hue, 32, a.s ?? 1), "Live", "Once the checks pass"),
        ),
        // Another Official App: no changes written for it, so its Change box opens empty, for the owner's own words.
        a.other
          ? [el("h2", { class: "q" }, "Try a change to ", a.named ? appRef(a) : "your new app"), el("div", { class: "act" }, el("button", { class: "primary", onclick: (e) => ask(e, "") }, "Ask for a change…"))]
          : [el("h2", { class: "q" }, "Try a change to ", appRef(a)), CHANGES[a.id].map(row)],
        status,
        foot("agent", "waits"),
      ];
    },
  },

  // 5. What waits for the owner. Nothing is set here: each pick asks Hewn (hewn.allow), whose own confirm lists the
  // change, and only its Allow sets it. The pick moves once it's allowed.
  waits: {
    docs: [["Your approval", "building-tools.md#your-approval"], ["What the code does", "building-tools.md#what-the-code-does"], ["The build", "building-tools.md#the-build"]],
    draw: () => {
      const kept = progress.style;
      // Pressed: only an answer Allow set here (Get started can't read Hewn's settings, which may differ from a new
      // Hewn's): those `answered` names, the rest being defaults. A row from before #839 has no `answered`: Allow set all
      // three there if it set any. An answer kept without Allow (set false) counts for nothing.
      const answers = {};
      const KEYS = ["approvalMode", "codeReading", "secondLook"];
      if (kept?.set) for (const k of kept.answered ?? KEYS) if (KEYS.includes(k) && kept[k]) answers[k] = kept[k];
      const status = el("p", { class: "said", role: "status" });
      const pick = async (key, value, b) => {
        if (answers[key] === value) return;
        b.disabled = true;
        status.textContent = "";
        const answer = await window.hewn.allow({ area: "agents", set: { [key]: value } });
        b.disabled = false;
        // Not now: as it was, with no line. Refused: where it can be changed.
        if (answer !== "done") return void (answer === "refused" && (status.textContent = "Change it in Settings › AI."));
        answers[key] = value;
        // The style's id stays for the record's shape: what counts is the answers, as Allow set them.
        const r = await call("save_style", { style: kept?.style ?? "look-first", ...answers, set: true });
        if (r.result) progress = r.result;
        status.textContent = "";
        draw();
      };
      const seg = (key, options) =>
        el(
          "div",
          { class: "seg", role: "group" },
          options.map(([value, name]) => el("button", { type: "button", "aria-pressed": String(answers[key] === value), onclick: (e) => pick(key, value, e.currentTarget) }, name)),
        );
      const o = (name, sub, control, extra) => el("div", { class: "o" }, el("div", { class: "col" }, el("b", {}, name), el("span", { class: "sub" }, sub), extra), control);
      return [
        el("h1", {}, "Choose what waits for you"),
        el("p", { class: "why" }, "An agent can change your apps on your behalf."),
        el(
          "div",
          { class: "opts" },
          o("New apps and changes from agents", ["With ", kw("Checking required", "building-tools.md#your-approval"), ", a change waits for your approval after the checks."], seg("approvalMode", [["wait", "Checking required"], ["live", "Auto Mode"]])),
          o(kw("Reading code", "building-tools.md#what-the-code-does"), "Your builder reads through the code of new changes and tells you what it does.", seg("codeReading", [["always", "Every time"], ["asked", "When I ask"]])),
          o(
            kw("Second look for new apps", "building-tools.md#the-build"),
            "Your builder looks over the page of a new app.",
            seg("secondLook", [["both", "Critique and craft"], ["critique", "Critique only"], ["off", "Off"]]),
            el(
              "div",
              { class: "defs" },
              el("span", {}, el("b", {}, "Critique: "), "your builder finds the five biggest design problems and fixes them."),
              el("span", {}, el("b", {}, "Craft: "), "your builder fixes the details it measures on fresh screenshots."),
              el("span", {}, el("b", {}, "Off: "), "a new app builds faster and uses fewer tokens."),
            ),
          ),
        ),
        status,
        el("p", { class: "small muted plan" }, "Each run of your builder uses some of your plan."),
        foot("change", "finish"),
      ];
    },
  },

  // 6. Where things are, and what's left in Settings (each with Hewn's own sheet or page for it).
  finish: {
    docs: [["All the docs", "README.md"]],
    draw: () => {
      const place = (rows, name, href, line, docs) => el("div", { class: "place" }, grey(rows, 28), el("a", { class: "pname", href }, name), el("span", {}, line), el("a", { class: "pdocs", href: docsAt(docs), target: "_blank", rel: "noopener" }, "In the docs ›"));
      return [
        el("h1", {}, "Finish setup"),
        el(
          "div",
          { class: "map" },
          place("##.##/##.##/...../##.##/##.##", "Home", "/#/", "Your apps live here.", "using-hewn.md#home"),
          place(".#.#./#####/.#.#./#####/.#.#.", "Agents", "/#/agents", "Choose what each agent may do.", "agents.md"),
          place("..#../.#.#./.#.#./#####/#####", "Connections", "/#/connections", "Add the secrets your apps need for other services.", "connections.md"),
          place("#.#.#/.###./##.##/.###./#.#.#", "Settings", "/#/settings", "Change how Hewn runs.", "using-hewn.md#settings"),
        ),
        el("div", { class: "eyebrow in-settings" }, "In Settings"),
        settingsList(),
        // The owner's ruling (2026-12-28): the band holds Go to Home, and (r6, 2026-12-29) how to delete Get started once
        // done, said and drawn: no Delete button here.
        el(
          "div",
          { class: "band fin" },
          el("p", { class: "how" }, "When you're done with ", el("span", { class: "nowrap" }, appRef({ ...OWN, name: "Get started" }, 16), ","), " choose ", el("span", { class: "nowrap" }, "••• › Delete…"), " at the top of this page."),
          menuPicture(),
          el("a", { class: "btn primary sm go", href: "/#/" }, "Go to Home"),
        ),
        foot("waits", null),
      ];
    },
  },
};

/**
 * Four changes to try on each app, each with a picture of the app after it, in the app's own colour (CSS --mh). The
 * pictures are drawn here: none of them is the app's real page.
 */
const CHANGES = {
  habits: [
    ["Add a weekly chart of my check-ins", () => [el("b", {}, "This week"), el("div", { class: "bars" }, [5, 7, 4, 6, 7, 3, 6].map((v) => el("i", { style: `height:${v * 12}%` })))]],
    ["Let me skip a day without losing the streak", () => [el("b", {}, "Work out"), el("div", { class: "days" }, ["", "", "skip", "", "", "off", ""].map((c) => el("i", { class: c || false }))), el("span", {}, "12-day streak with Wednesday skipped")]],
    ["Show the whole year as a grid", () => [el("b", {}, "2026"), el("div", { class: "year" }, Array.from({ length: 104 }, (_, k) => el("i", { class: (k * 7) % 5 < 3 ? "on" : false })))]],
    ["Add a note to each check-in", () => [el("b", {}, "Today"), el("div", { class: "row" }, el("span", { class: "ck" }), "Work out"), el("div", { class: "note" }, "“Ran 5 km by the river”"), el("div", { class: "row" }, el("span", { class: "ck" }), "Gratitude journal")]],
  ],
  "plant-log": [
    ["Group my plants by room", () => [el("b", {}, "Rooms"), el("div", { class: "rooms" }, [["Kitchen", "Basil and mint"], ["Bedroom", "Fern"], ["Hall", "Monstera"]].map(([r, p]) => el("div", {}, el("b", {}, r), p)))]],
    ["Show the next two weeks of watering as a calendar", () => [el("b", {}, "Next two weeks"), el("div", { class: "cal" }, Array.from({ length: 14 }, (_, k) => el("i", { class: [1, 4, 8, 11].includes(k) ? "w" : false }, String(k + 29 > 31 ? k - 2 : k + 29))))]],
    ["Add a feeding schedule", () => [el("b", {}, "Feeding"), [["Fern", "every 4 weeks"], ["Basil", "every 2 weeks"], ["Monstera", "every 6 weeks"]].map(([p, w]) => el("div", { class: "li" }, el("span", {}, p), el("span", {}, w)))]],
    ["Keep a photo timeline for each plant", () => [el("b", {}, "Monstera"), el("div", { class: "pics" }, Array.from({ length: 5 }, () => el("i"))), el("span", {}, "5 photos since March")]],
  ],
  "reading-list": [
    ["Show how many pages I read each week", () => [el("b", {}, "Pages a week"), el("div", { class: "bars" }, [3, 5, 2, 6, 4, 7, 5].map((v) => el("i", { style: `height:${v * 13}%` })))]],
    ["Add a reading goal for the year", () => [el("b", {}, "2026 goal"), el("div", { class: "goal" }, el("div", { class: "ring" }), el("span", {}, "12 of 24 books"))]],
    ["Let me save quotes from a book", () => [el("b", {}, "Piranesi"), el("div", { class: "quote" }, "“The Beauty of the House is immeasurable.”"), el("span", {}, "Page 5")]],
    ["Sort the want-to-read list by length", () => [el("b", {}, "Want to read"), [["Klara and the Sun", "303 pages"], ["Middlemarch", "880 pages"], ["Infinite Jest", "1079 pages"]].map(([t, n]) => el("div", { class: "li" }, el("span", {}, t), el("span", {}, n)))]],
  ],
};

/** A step only a terminal does: its exact command, or nothing when it isn't one. */
function terminalCommand(key, state) {
  if (key === "background") return "hewn service install";
  if (key === "builder" && state.builderSignIn) return state.docker ? "docker compose exec hewn hewn builder sign-in claude" : "hewn builder sign-in claude";
  return null;
}

/**
 * The rows of Finish setup once drawn open, kept in Get started's own record beside the steps (`open-<row>` in `done`): one
 * done since is drawn ticked, after a reload too. A row never drawn open isn't shown once done.
 */
const OPENED = { background: "open-background", builder: "open-builder", modelKey: "open-model-key", usage: "open-usage" };
const wasOpen = {
  shown: new Set(),
  add(row) {
    this.shown.add(row);
    if (known && !progress.done.includes(OPENED[row])) save({ done: [OPENED[row]] });
  },
  has(row) {
    return this.shown.has(row) || progress.done.includes(OPENED[row]);
  },
};

/** How long the list keeps looking for a terminal's step to be done, while the screen shows it. */
const WATCH_MS = 10 * 60_000;

/**
 * What's left in Settings, each row with Hewn's own sheet or page for it. On top, while they're open, the steps only a
 * terminal does, each with its command. A row once drawn open stays, ticked, when it's done (wasOpen); one never open
 * isn't shown. Read again whenever this screen is shown again.
 */
function settingsList() {
  const list = el("ul", { class: "checks", "aria-label": "In Settings" });
  let shown = "";
  let timer = 0;
  let watchUntil = 0;
  const ck = (on) => el("span", { class: "ck", "aria-hidden": "true" }, on ? "✓" : "");
  const left = (key, label, line, control, on = false) => el("li", { class: on ? "ok" : false, "data-step": key }, ck(on), el("div", { class: "col grow" }, label && el("span", { class: "lbl" }, label), label ? (Array.isArray(line) ? line : [line]).map((l) => l && el("span", { class: "small" }, l)) : line && el("span", {}, line)), control);
  const fill = async () => {
    clearTimeout(timer);
    // Gone from the screen (another one drawn in its place): it looks no more.
    if (timer && !list.isConnected) return;
    await readSetup();
    // A copy changed by the owner, or an older Hewn: Hewn's setup isn't read, and one line says so.
    if (!SETUP_KEYS.some((k) => k in setup)) {
      shown = "";
      list.hidden = false;
      return list.replaceChildren(el("li", { class: "note" }, "The setup can't be read here."));
    }
    const skipped = progress.skipped ?? [];
    const rows = [];
    const watch = [];
    // The terminal's steps, while open: a fact, and the command under it.
    if (setup.background === false && !skipped.includes("background")) {
      watch.push("background");
      wasOpen.add("background");
      rows.push(
        el(
          "li",
          { class: "terminal-step", "data-step": "background" },
          ck(false),
          // Skip beside the fact alone, so the command spans the text column as every command does.
          el(
            "div",
            { class: "col grow" },
            el("div", { class: "fact" }, el("span", { class: "grow" }, "Hewn stops when the terminal it runs in closes."), el("button", { class: "sm ghost", "aria-label": "Skip: Hewn stops when the terminal it runs in closes.", onclick: () => skip("background", true) }, "Skip")),
            el("span", { class: "small" }, "Press Ctrl-C in that terminal, then run:"),
            commandBlock(terminalCommand("background", setup)),
          ),
        ),
      );
    } else if (setup.background === true && wasOpen.has("background")) rows.push(left("background", null, "Hewn runs in the background.", null, true));
    if (setup.builder === false && setup.builderSignIn) {
      watch.push("builder");
      wasOpen.add("builder");
      rows.push(el("li", { class: "terminal-step", "data-step": "builder" }, ck(false), el("div", { class: "col grow" }, el("span", {}, `Claude Code on ${here()} is not signed in.`), commandBlock(terminalCommand("builder", setup)))));
    } else if (setup.builder === true && wasOpen.has("builder")) rows.push(left("builder", null, `Claude Code on ${here()} is signed in.`, null, true));
    if (setup.modelKey === false) (wasOpen.add("modelKey"), rows.push(left("modelKey", null, ["Some apps use an ", kw("AI model", "models.md"), ", and those need a model secret."], el("button", { class: "sm", onclick: askHewn("modelKey") }, "Set up…"))));
    else if (setup.modelKey === true && wasOpen.has("modelKey")) rows.push(left("modelKey", null, "A model secret is set up.", null, true));
    // Backups: where they go, while that's next to the data; how often, once a folder of the owner's is set.
    if ("backupFolder" in setup) rows.push(left("backups", kw("Backups", "data.md#backups"), setup.backupFolder ? "Every night, keeping 7 daily and 4 weekly." : "Backups are on the same disk as the data.", el("a", { class: "btn sm", href: "/#/settings/data" }, "Change…")));
    if ("publicAddress" in setup)
      rows.push(setup.publicAddress ? left("publicAddress", kw("Remote access", "remote-access.md"), "A public address is set up.", null, true) : left("publicAddress", kw("Remote access", "remote-access.md"), "The public address isn't set up yet.", el("button", { class: "sm", onclick: askHewn("publicAddress") }, "Set up…")));
    // A passkey matters once Hewn is reached from outside: a hosted Hewn always is.
    if (setup.publicAddress === true || hosted)
      rows.push(setup.passkey ? left("passkey", kw("Passkey", "remote-access.md#4-sign-in-then-add-a-passkey"), "A passkey is set up.", null, true) : left("passkey", kw("Passkey", "remote-access.md#4-sign-in-then-add-a-passkey"), "Signs you in from your phone and other devices.", el("button", { class: "sm", onclick: askHewn("passkey") }, "Add…")));
    // The usage counts' question, until it's asked (#492): in Hewn's own dialog, never answered here.
    const usage = kw("Send anonymous usage counts", "what-hewn-sends.md#usage-counts-only-after-a-yes");
    if (setup.usageCounts === false && !setup.usageAsked && !progress.done.includes("usage"))
      (wasOpen.add("usage"), rows.push(left("usage", usage, ["The counts help decide what to build and fix.", "They're sent once a day as numbers alone.", el("a", { class: "sends", href: docsAt("what-hewn-sends.md"), target: "_blank", rel: "noopener" }, "What Hewn sends ›")], usageButton())));
    else if (wasOpen.has("usage")) rows.push(left("usage", kw("Usage counts", "what-hewn-sends.md#usage-counts-only-after-a-yes"), ["You answered the question.", el("span", {}, "Go to ", el("a", { class: "kw", href: "/#/settings/about" }, "Settings › About"), " to see or change your answer.")], null, true));
    if (skipped.includes("background") && setup.background === false)
      rows.push(el("li", { class: "skipped", "data-step": "background" }, el("span", { class: "grow small" }, "You skipped “Hewn stops when the terminal it runs in closes.”"), el("button", { class: "sm ghost", "aria-label": "Undo the skip", onclick: () => skip("background", false) }, "Undo")));
    // Drawn again only when something changed: a command being selected or copied stays as it is.
    const now = JSON.stringify([setup, skipped, progress.done.includes("usage")]);
    if (now !== shown) {
      shown = now;
      list.hidden = !rows.length;
      list.replaceChildren(...rows);
    }
    // A terminal's step is done outside this screen: look again every 3 s while one shows, for up to 10 minutes.
    if (watch.length && document.visibilityState === "visible" && Date.now() < watchUntil) timer = setTimeout(fill, 3000);
  };
  const skip = (step, skipped) => call("skip_step", { step, skipped }).then((r) => (r.result && (progress = r.result), (shown = ""), fill()));
  const usageButton = () => {
    const b = el("button", { class: "sm" }, "Answer…");
    b.addEventListener("click", async () => {
      b.disabled = true;
      const result = await window.hewn.ask("usage-counts");
      b.disabled = false;
      // Asked: answered, or not (no answer is a no). It isn't asked again.
      if (result !== "refused") await save({ done: ["usage"] });
      shown = "";
      fill();
    });
    return b;
  };
  list.refresh = () => ((watchUntil = Date.now() + WATCH_MS), fill());
  list.refresh();
  return list;
}

/**
 * A step done, as the checklist ticks it and the widget on Home counts it: left for a later one, Finish setup once
 * reached, and the first step with an app installed (or installed from it once).
 */
const stepDone = (key) => progress.done.includes(`seen-${key}`) || (key === "install" && (anyInstalled() || progress.done.some((d) => d.startsWith("ready-"))));
/** Where the widget on Home opens the screen (#next): the first step not done, or Finish setup when all six are. */
const nextStep = () => STEPS.find(([key]) => !stepDone(key))?.[0] ?? "finish";
/** An app installed some other way (from Official Apps): the first step is kept as done, for the widget on Home too. */
const keepInstalled = () => (known && anyInstalled() && !progress.done.some((d) => d === "seen-install" || d.startsWith("ready-")) ? save({ done: ["seen-install"] }) : null);
/** Opened from the widget: on the next step, and #next taken out of the address. */
const fromWidget = async () => {
  if (location.hash !== "#next") return false;
  try {
    history.replaceState(null, "", location.pathname + location.search);
  } catch {
    // A frame that can't change its address keeps #next: the step is the same.
  }
  await save({ screen: nextStep() });
  return true;
};
addEventListener("hashchange", async () => (await loaded) && (await fromWidget()) && (draw(), scrollTo(0, 0)));

function draw() {
  const at = stepOf(progress.screen);
  // Finish setup is done once reached, however it was (Next, the checklist, the widget, a reload): saved as it's drawn.
  if (at === "finish" && known && !progress.done.includes("seen-finish")) save({ done: ["seen-finish"] });
  const s = SCREENS[at];
  const phoneDocs = docsList("docs docs-phone", s.docs);
  // A part a step leaves out (`cond && el(…)`) is false: never drawn as a word.
  root.replaceChildren(side(at, s.docs), el("div", { class: "main" }, ...s.draw().filter((k) => k != null && k !== false), phoneDocs));
}

// Back on this screen (another tab, Settings, a terminal, or a page the browser kept): what's set up is read again, and
// the apps drawn as things are.
const again = async () => {
  document.querySelector(".checks")?.refresh?.();
  const at = stepOf(progress.screen);
  if (at === "finish") return;
  const was = JSON.stringify([setup.apps, setup.connected]);
  await readSetup();
  await keepInstalled();
  if (stepOf(progress.screen) !== at) return;
  if (JSON.stringify([setup.apps, setup.connected]) !== was) draw();
  else if (at === "install" && installingElsewhere()) ((lookUntil = Date.now() + LOOK_MS), poll());
};
addEventListener("pageshow", (e) => e.persisted && again());
document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && again());
addEventListener("focus", again);

/** Whether where the owner is has been read: until it is, nothing is saved over it. */
let known = false;
/** Whether this page can open its own Change box (hewn.canChange), read once. */
let canChangeHere = false;
const loaded = (async () => {
  const [r, , can] = await Promise.all([call("get_progress"), readSetup(), Promise.resolve(window.hewn.canChange?.()).catch(() => false)]);
  canChangeHere = can === true;
  if (r.result) progress = r.result;
  known = !!r.result;
  if (known) {
    await keepInstalled();
    await fromWidget();
  }
  hosted = setup.hosted === true;
  draw();
  return known;
})();
