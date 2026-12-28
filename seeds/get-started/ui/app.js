// SPDX-License-Identifier: Apache-2.0
"use strict";

// Get started: one question per step, each showing before it asks. What it sets, it sets through Hewn's own sheets
// (hewn.ask): nothing is set or sent from here. Where the owner is stays in the app (save_progress), so leaving and
// coming back lands on the same step.

const root = document.getElementById("screen");
/**
 * The progress bar's segments, each with its name and the steps it holds (#679): the first view, the way in picked
 * there, then the rest of the setup. Reach joins Agents (agents in the cloud need the address) and the usage counts'
 * question joins Done. A segment none of whose steps applies here (Backups on a hosted Hewn) isn't drawn.
 */
const SEGMENTS = [
  ["start", "Start", ["start"]],
  ["first", "First app", ["ready", "builder", "describe", "sent", "services", "connect"]],
  ["agents", "Agents", ["agents", "reach"]],
  ["approve", "Approvals", ["approve"]],
  ["backups", "Backups", ["backups"]],
  ["done", "Done", ["usage", "done"]],
];
/** After the way in, the same steps for everyone: each one Hewn has a step for (hewn.setup), in this order. */
const AFTER = ["agents", "reach", "approve", "backups", "usage", "done"];
const NEEDS = { reach: "publicAddress", backups: "backupFolder", usage: "usageCounts" };
let progress = { path: null, screen: "start", done: [], style: null };
/** The step a screen name stands for: a service's ("connect-github") is "connect". */
const stepOf = (screen) => (screen.startsWith("connect-") ? "connect" : screen);
/** What Hewn says is set up: each step true or false ("refused" when it can't be read). Read again on coming back. */
let setup = {};
// A hosted Hewn (hewn.setup's `hosted`): its builder is given, so Build goes straight to describing a tool, and the
// steps for what's managed there (an address, backups, usage counts) aren't shown (#491).
let hosted = false;
const readSetup = async () => {
  const state = await window.hewn.setup();
  setup = state && typeof state === "object" ? state : {};
};
/**
 * Whether a screen of AFTER applies here: a hosted Hewn has no address, backup or usage counts steps. The usage counts'
 * question is asked once (#492): not again once asked here, or once answered (in Settings, or under an update's notice).
 */
const applies = (x) => (!NEEDS[x] || NEEDS[x] in setup) && (x !== "usage" || (!setup.usageCounts && !setup.usageAsked && !progress.done.includes("usage")));
/** The screen after this one: the next of AFTER that applies here. */
const nextAfter = (screen) => AFTER.slice(AFTER.indexOf(screen) + 1).find(applies) ?? "done";
/** The step before this one, for its Back: the last of AFTER before it that applies here, else the way in's last step. */
const before = (screen) => AFTER.slice(0, AFTER.indexOf(screen)).reverse().find(applies) ?? wayIn(true);
/**
 * The way in's step: where First app opens, or (`last`) where Back from Agents goes. Build starts at who builds (a
 * hosted Hewn has its builder, so at describing an app), Connect at the services. Before a way in is picked, the start.
 */
const wayIn = (last = false) => {
  if (progress.path === "build") return last && progress.done.includes("sent") ? "sent" : last || hosted ? "describe" : "builder";
  if (progress.path === "connect") return "services";
  if (progress.path === "ready") return "ready";
  return "start";
};

const el = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v == null) continue;
    if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k);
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
/** To another step: the way in kept as it is. */
const to = (screen) => () => go({ screen });
/**
 * A step done in Hewn's own sheet, opened over this screen (hewn.ask): Get started never sees an address, a key or a
 * folder. Once the sheet closes, what's set up is read again and the screen drawn again.
 */
/** The apps being installed from Start with something ready, while Hewn installs them (hewn.ask "install"). */
const installing = new Set();
/**
 * How an app of Start with something ready is: "installing" while this screen waits on its install, else as Hewn says
 * (hewn.setup `apps`, read again on coming back), never only as this screen last saw it: a reload, or a page the
 * browser kept, shows it as it is. Hewn that doesn't say goes by the steps kept.
 */
const appState = (id) => {
  if (installing.has(id)) return "installing";
  if (gone.has(id)) return null;
  if (setup.apps) return setup.apps[id] ?? null;
  return progress.done.includes(`ready-${id}`) ? "installed" : null;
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
    if (stepOf(progress.screen) !== "ready" || document.visibilityState !== "visible" || Date.now() > lookUntil) return;
    const was = JSON.stringify(setup.apps);
    const r = await window.hewn.setup({ poll: true });
    if (r && typeof r === "object" && r.apps) setup = { ...setup, apps: r.apps };
    if (stepOf(progress.screen) !== "ready") return;
    if (JSON.stringify(setup.apps) !== was) draw();
    else poll();
  }, 3000);
};
/** The apps marked installed whose Open found none (deleted since): they show Install again, on this visit. */
const gone = new Set();
/** What Start with something ready says under its list, kept across draws. */
let readySaid = "";
/** Reach's pick (an address of my own or not), once the owner made one on this visit. */
let reachOwn = null;
const askHewn = (sheet) => async (e) => {
  const b = e.currentTarget;
  b.disabled = true;
  await window.hewn.ask(sheet);
  await readSetup();
  draw();
};

/**
 * Go to one of Hewn's own pages once where the owner is has been kept: Hewn opens a link from this screen (session.js),
 * and this screen is gone the moment it does.
 */
const leave = (href, next) => async () => {
  await save(next);
  const a = el("a", { href, hidden: true });
  document.body.append(a);
  a.click();
  a.remove();
};

/** Official Apps, with Get started's card on top and its way back (Hewn draws both). */
const SHELF = "/#/new/tools?guide=get-started";

// ---------- pictures: 5×5 glyphs on tiles (ui.css .app-icon), agents' marks, pixel art ----------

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
const ref = (rows, hue, name, s = 1) => el("span", { class: "cap-ref" }, tile(rows, hue, 20, s), el("span", {}, name));
/** Get started's own glyph (icon.svg's rows, a sprout) and hue (leaf, #678). */
const OWN = { glyph: "##.../.#.##/..##./..#../#####", hue: 130 };
/** Get started named as an app is everywhere in Hewn: its glyph and its name. */
const ownRef = () => el("span", { class: "cap-ref" }, tile(OWN.glyph, OWN.hue, 20), el("span", {}, "Get started"));
/** "You": a face (#678). */
const YOU = ".###./#.#.#/#####/#...#/.###.";
/** An agent's mark (its own file here, logos/), black and white on a grey tile. */
const logo = (name, size) =>
  el("span", { class: "app-icon", "aria-hidden": "true", style: `--size:${size}px;--hue:0;--s:0` }, el("span", { class: "icon-mask logo", style: `-webkit-mask-image:url(logos/${name}.svg);mask-image:url(logos/${name}.svg)` }));
const HEWN = "##..#/.#..#/.####/.#..#/.#..#";
/**
 * The Official Apps the first view draws inside Hewn, each with its own glyph and hue, and the line its card has in
 * Official Apps (test/get-started.test.ts holds them to their icon.svg, manifest and listing: one description
 * everywhere).
 */
const READY = [
  { id: "habits", name: "Habits", glyph: "....#/...##/#.##./###../.#...", hue: 296, line: "Keep a streak going on a few daily habits." },
  { id: "plant-log", name: "Plant Log", glyph: "#...#/.#.#./..#../#####/.###.", hue: 160, line: "See which houseplants need water today." },
  { id: "reading-list", name: "Reading List", glyph: "#####/...../####./...../###..", hue: 20, line: "Keep track of the books you're reading." },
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
  claude: "Claude",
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
/** Build an app's picture: a builder's spark, in leaf. */
const BUILD = "....#/...#./#.#../.#.../#.#..";
/**
 * The services the Connect path lists, each with its Official connection. One with a tool made for it among the
 * Official Tools (test/get-started.test.ts holds it to that, both ways) is connected from here, through Hewn's own
 * sheets; the others open Connections. `access`: what the connection does, "Read-only." unless it says; `widget`: what
 * the tool's widget on Home shows. `glyph` and `hue` draw the service; `connGlyph`/`connHue` and `toolGlyph`/`toolHue`
 * are the connection's and the tool's own icons (the test holds them to their icon.svg and hue).
 */
const SERVICES = [
  {
    id: "github",
    connGlyph: "#...#/#####/#####/.###./##.#.",
    connHue: 215,
    connS: 0,
    name: "GitHub",
    glyph: "#...#/#####/#####/.###./##.#.",
    hue: 0,
    s: 0,
    tool: "Issue Tracker",
    toolId: "issue-tracker",
    toolGlyph: "####./###../####./#..../#....",
    toolHue: 205,
    shows: "Follow issues across your repositories, with your own notes and priorities.",
    lede: "Your GitHub issues show up in an app on Home.",
    key: "the GitHub secret (Token)",
    reaches: ["api.github.com", "github.com"],
    access: "Issues in the repositories you follow are read.",
    data: "Your repositories",
    keeps: "Your notes and priorities",
  },
  {
    id: "todoist",
    connGlyph: "#.###/...../#.###/...../#.##.",
    connHue: 30,
    name: "Todoist",
    glyph: "#.###/...../#.###/...../#.##.",
    hue: 30,
    s: 1,
    tool: "Todoist Today",
    toolId: "todoist-today",
    toolGlyph: ".#.#./#####/#...#/#.#.#/#####",
    toolHue: 0,
    shows: "Tick off or add today's and overdue tasks, in the app or on Home.",
    lede: "Your Todoist tasks for today show up in an app on Home.",
    key: "the Todoist secret",
    reaches: "api.todoist.com",
    access: "Your tasks are read, and one is ticked off or added when you do it.",
    data: "Your tasks",
    keeps: "The last list read, and what you ticked off today",
    widget: "A widget of today's tasks",
  },
  {
    id: "garmin",
    connGlyph: ".###./#####/#.#.#/#####/.###.",
    connHue: 245,
    name: "Garmin",
    glyph: "..#../.#.#./#...#/...../.....",
    hue: 245,
    s: 1,
    tool: "Garmin Trend",
    toolId: "garmin-trend",
    toolGlyph: "....#/...#./.#.#./#.#../#####",
    toolHue: 274,
    shows: "See how your training, sleep and recovery trend over four weeks.",
    lede: "Your Garmin data shows up as a four-week trend in an app on Home.",
    key: "the Garmin secret",
    reaches: "personal.connectapi.garmin.com",
    access: "Your activities, sleep and recovery are read.",
    data: "Your activities, sleep and recovery",
    keeps: "The last 28 days read, a row a day",
    widget: "A widget of the last 7 days",
  },
  {
    id: "notion",
    name: "Notion",
    glyph: "#...#/##..#/#.#.#/#..##/#...#",
    hue: 0,
    s: 0,
    connGlyph: "#...#/##..#/#.#.#/#..##/#...#",
    connHue: 30,
    connS: 0,
    tool: "Notion Backlog",
    toolId: "notion-backlog",
    toolGlyph: "##.##/##.#./...../#.###/..##.",
    toolHue: 64,
    shows: "Work through one Notion database as a backlog, in the app or on Home.",
    lede: "One of your Notion databases shows up as a backlog in an app on Home.",
    key: "the Notion secret",
    reaches: "api.notion.com",
    access: "The databases you share are read, and an item is ticked off or added when you do it.",
    data: "Your databases",
    keeps: "The last list read, and what you ticked off today",
    widget: "A widget of the open items",
  },
  { id: "telegram", name: "Telegram", glyph: "....#/..###/####./..##./..#..", hue: 237, s: 1, key: "the Telegram secret", reaches: "api.telegram.org" },
];
/** A service's screen carries its id ("connect-github"): the service, if it's one Get started connects. */
const serviceAt = (screen) => SERVICES.find((x) => x.toolId && screen === `connect-${x.id}`);

// ---------- parts of a step ----------

const node = (pic, lbl, sub, hl) => el("div", { class: hl ? "node hl" : "node" }, pic, el("div", { class: "col" }, el("span", { class: "lbl" }, lbl), sub && el("span", { class: "sub" }, sub)));
const arrow = (a = "→") => el("span", { class: "arrow", "aria-hidden": "true" }, a);
const lesson = (...parts) => el("div", { class: "lesson" }, parts);
const you = (size = 32) => tile(YOU, OWN.hue, size, 0);
const wire = () => el("div", { class: "wire", "aria-hidden": "true" });
/** Who's on the first view's either side: a picture, a name and a line. */
const actor = (pic, name, line) => el("div", { class: "actor" }, pic, el("b", {}, name), line && el("span", {}, line));
/** The box for Hewn, with apps in it. */
const hewnBox = (apps, { named = true, size = 48 } = {}) =>
  el(
    "div",
    { class: "hewnbox" },
    named && el("div", { class: "hb-h" }, tile(HEWN, OWN.hue, 22, 1, "brand"), el("b", {}, "Hewn")),
    el("div", { class: "aps" }, apps.map((a) => (named ? el("div", { class: "ap" }, tile(a.glyph, a.hue, size), el("span", {}, a.name)) : tile(a.glyph, a.hue, size)))),
  );

/** First app is done once an app from Start with something ready is installed: its segment fills (679-install-done). */
const firstDone = () => (setup.apps ? READY.some((a) => appState(a.id) === "installed") : progress.done.some((d) => d.startsWith("ready-")));
/** The segment a step is in, and the step a segment opens at. */
const segmentOf = (screen) => SEGMENTS.find(([, , steps]) => steps.includes(stepOf(screen))) ?? SEGMENTS[0];
const opens = (key) => (key === "start" ? "start" : key === "first" ? wayIn() : key === "done" ? (applies("usage") ? "usage" : "done") : key);

/**
 * The steps as one bar in segments, each with its name under it (#679): the ones before this one are done (leaf), this
 * one is half filled with its name in bold, the rest grey. Each opens its step. A segment none of whose steps applies
 * here (Backups on a hosted Hewn) isn't drawn.
 */
function progressBar() {
  const shown = SEGMENTS.filter(([, , steps]) => steps.some((x) => !AFTER.includes(x) || applies(x)));
  const here = shown.indexOf(segmentOf(progress.screen));
  return el(
    "nav",
    { class: "gsprog", "aria-label": "Steps", style: `grid-template-columns:repeat(${shown.length},1fr)` },
    shown.map(([key, name], i) =>
      el("button", { class: `sg ${i < here || (key === "first" && firstDone()) ? "done" : i === here ? "here" : ""}`.trim(), "aria-current": i === here ? "step" : false, onclick: i === here && progress.screen === opens(key) ? null : to(opens(key)) }, el("i", { "aria-hidden": "true" }), el("span", {}, name)),
    ),
  );
}

/**
 * Back, Later (Home) and Next, at the foot of every step. `next`: the step Next goes to, or a button of the step's own.
 * The last step has no Later: there's nothing after it to leave for later, and its band has Go to Home.
 */
function foot(back, next, { later = true } = {}) {
  return el(
    "div",
    { class: "gsfoot" },
    back && el("button", { class: "ghost", onclick: to(back) }, "‹ Back"),
    later && el("a", { class: "later", href: "/#/" }, "Later"),
    typeof next === "string" ? el("button", { class: "primary", onclick: to(next) }, "Next ›") : next,
  );
}

/** What a good request says, for the example picked under it. */
const EXAMPLES = {
  coffee: { records: "beans, the roast date, a rating", shows: "the bag I'm on, the best this month", asks: "“which beans did I like?”" },
  reading: { records: "books, the page I'm on, a rating", shows: "what I'm reading, what's next", asks: "“what did I finish this year?”" },
  habits: { records: "a few habits, a tick a day", shows: "today's ticks and my streaks", asks: "“which habit do I skip most?”" },
  gifts: { records: "people, occasions, ideas", shows: "the next occasion and ideas for it", asks: "“what could I give Ada?”" },
};

/**
 * How agents work: a style is a starting point. The styles' names, lines and how many there are: placeholders, until the
 * owner names them.
 */
const STYLES = [
  { id: "look-first", name: "Look first", line: "You see every change before it's live.", set: { approvalMode: "wait", codeReading: "always", secondLook: "both" } },
  { id: "balanced", name: "Balanced", line: "Changes go live after the checks, and new access waits for you.", set: { approvalMode: "live", codeReading: "always", secondLook: "both" } },
  { id: "hands-off", name: "Hands-off", line: "Changes make the fewest stops, and code is read when you ask.", set: { approvalMode: "live", codeReading: "asked", secondLook: "off" } },
];

/** Each question under Change the answers, its answers in Hewn's words (the same as Settings and Agents). */
const QUESTIONS = [
  { key: "approvalMode", title: "Before a change goes live", answers: [["wait", "Checking required", "You approve each change after the checks."], ["live", "Auto Mode", "Each change goes live after the checks."]] },
  { key: "codeReading", title: "Reading code", answers: [["always", "Every time", "Your builder reads each change and says what it does with your data."], ["asked", "When I ask", "The code is read when you ask."]] },
  { key: "secondLook", title: "Second look for new apps", answers: [["both", "Critique and craft", "The page gets a critique, then the details."], ["critique", "Critique only", "The page gets a critique, without the details."], ["off", "Off", "New apps get no second look."]] },
];

/** The stops a change passes on its way live, under these answers. */
function stopsOf(set) {
  const stops = [["Writes", ""], ["Checks", ""], ["Code read", set.codeReading === "always" ? "" : "off"], ["Second look", set.secondLook === "off" ? "off" : ""], ["You approve", set.approvalMode === "wait" ? "you" : "off"], ["Live", "live"]];
  return stops.flatMap(([t, c], i) => [i ? el("span", { class: "ar" }, "→") : null, el("span", { class: `stop ${c}`.trim() }, t)]);
}

/** Where Hewn runs, in the steps' words: "this Mac" on a Mac, "this computer" elsewhere. */
const here = () => (setup.mac ? "this Mac" : "this computer");

/** Where the secrets key is kept, as the rest of a sentence that starts "Secrets are locked with the secrets key". */
const KEY_KEPT = {
  keychain: " kept in the Keychain on this Mac.",
  libsecret: " kept in the keyring of this computer.",
  file: " kept in a file in the Hewn home folder (master.key).",
  given: " that you give Hewn each time it starts.",
};

/** After Allow: what happens now, and where it changes later. */
function setSentence() {
  return ["Change these later in ", el("a", { href: "/#/settings/ai" }, "Settings › AI"), ", or for one agent in ", el("a", { href: "/#/agents" }, "Agents"), "."];
}

const SCREENS = {
  // The first view (#679, 679-first2-a): you and your agents on either side of Hewn, both wired to the same apps in it.
  start: () => {
    // A way in as a card: the whole card is its button (stretched over it).
    const door = (pics, title, line, onclick) => el("div", { class: "ch" }, el("div", { class: "ch-pic" }, pics), el("h3", {}, el("button", { class: "ch-go", onclick }, title)), el("p", {}, line));
    return [
      progressBar(),
      el("h1", {}, "Apps for you and your agents"),
      el(
        "div",
        { class: "dia a" },
        actor(you(56), "You"),
        wire(),
        hewnBox(READY),
        wire(),
        actor(el("div", { class: "lgs" }, logo("claude", 40), logo("openai", 40)), "Your agents", "Claude, ChatGPT and more"),
      ),
      el("h2", { class: "q" }, "What first?"),
      el(
        "div",
        { class: "cards3" },
        door(
          READY.map((a) => tile(a.glyph, a.hue, 36)),
          "Start with something ready",
          "An app from Official Apps, in use in a minute.",
          () => go({ path: "ready", screen: "ready" }),
        ),
        door([tile(BUILD, OWN.hue, 36)], "Build an app", "Describe it in a sentence, and a coding agent builds it.", () => go({ path: "build", screen: hosted ? "describe" : "builder" })),
        door(
          ["github", "telegram", "todoist"].map((id) => SERVICES.find((x) => x.id === id)).map((x) => tile(x.glyph, x.hue, 36, x.s)),
          "Connect something you use",
          "GitHub, Todoist, Garmin, Notion or Telegram.",
          () => go({ path: "connect", screen: "services" }),
        ),
      ),
    ];
  },

  // Start with something ready (#679, 679-install-*): each app installs here with one tap, with the install sheet's
  // defaults (hewn.ask "install"). Only the Allow sheet opens over this step, when the app asks for something. An app
  // installed shows Open (hewn.ask "open"), on the same row.
  ready: () => {
    const said = el("p", { class: "said", role: "status" }, readySaid);
    const row = (a) => {
      const now = appState(a.id);
      const done = now === "installed";
      const act = done
        ? el("button", { class: "sm", onclick: () => open(a) }, "Open")
        : now === "installing"
          ? el("span", { class: "busy", role: "status" }, el("span", { class: "pbar", "aria-hidden": "true" }, el("i")), "Installing")
          : // One at a time: Hewn installs one app from here at once (#679).
            el("button", { class: "sm", disabled: READY.some((x) => appState(x.id) === "installing"), onclick: () => install(a) }, "Install");
      // As its card in Official Apps draws it (hub.js hubCard): the glyph and name, Installed beside them once it is, its
      // line, then Official and its button at the foot.
      return el(
        "li",
        { class: "card gs-card", "data-app": a.id },
        el("div", { class: "gs-card-head" }, tile(a.glyph, a.hue, 28), el("b", {}, a.name), done && el("span", { class: "pill ok" }, "Installed")),
        el("span", { class: "small muted" }, a.line),
        el("div", { class: "gs-card-foot" }, el("span", { class: "official" }, tile(HEWN, OWN.hue, 16, 1, "brand"), "Official"), act),
      );
    };
    const install = async (a) => {
      installing.add(a.id);
      readySaid = "";
      draw();
      const answer = await window.hewn.ask("install", { app: a.id });
      installing.delete(a.id);
      await readSetup();
      if (answer === "done") {
        gone.delete(a.id);
        // Done either way; the step stays where the owner is, if they moved on while it installed.
        return progress.screen === "ready" ? go({ screen: "ready", done: [`ready-${a.id}`] }) : save({ done: [`ready-${a.id}`] });
      }
      draw();
    };
    const open = async (a) => {
      if ((await window.hewn.ask("open", { app: a.id })) !== "refused") return;
      gone.add(a.id);
      readySaid = `${a.name} isn't installed now.`;
      draw();
    };
    if (installingElsewhere()) {
      // A look that ran out before (the owner was away) starts over on coming back to this step.
      if (!lookUntil || Date.now() > lookUntil) lookUntil = Date.now() + LOOK_MS;
      poll();
    } else lookUntil = 0;
    return [
      progressBar(),
      el("h1", {}, "Start with something ready"),
      el("ul", { class: "gs-cards", "aria-label": "Official Apps" }, READY.map(row)),
      // Where the owner is (this step) is kept already: Hewn opens the link, and the shelf's card leads back here.
      el("a", { class: "more", href: SHELF }, "More in Official Apps ›"),
      said,
      foot("start", "agents"),
    ];
  },

  // The Connect path (g7): the services, each with its Official connection. One with an app made for it is picked here
  // and connected on the next step; the others are connected in Connections, and back here the path goes on at its next
  // step (your agents), as it does once a service is connected.
  services: () => {
    let pick = SERVICES.find((x) => x.toolId);
    const cards = el("div", { class: "svc-grid", role: "group", "aria-label": "Services" });
    const go1 = el("div", { class: "act" });
    const drawCards = () => {
      cards.replaceChildren(
        ...SERVICES.map((x) =>
          el(
            "button",
            { class: "svc", "aria-pressed": String(x === pick), onclick: () => ((pick = x), drawCards()) },
            el("div", { class: "svc-head" }, tile(x.glyph, x.hue, 36, x.s), el("div", { class: "col" }, el("b", {}, x.name), el("span", { class: "small muted" }, x.toolId ? ref(x.toolGlyph, x.toolHue, x.tool) : "In Connections"))),
            el("p", {}, x.toolId ? x.shows : "Connect it, then build an app on it."),
            el("span", { class: "asks" }, el("span", {}, `asks for ${x.key}`), el("span", {}, "reaches ", ...[].concat(x.reaches).flatMap((r, i) => [...(i ? [" and "] : []), el("span", { class: "host", title: r }, r)]))),
          ),
        ),
      );
      go1.replaceChildren(pick.toolId ? el("button", { class: "primary", onclick: to(`connect-${pick.id}`) }, `Connect ${pick.name}`) : el("button", { class: "primary", onclick: leave("/#/connections", { screen: "agents" }) }, "Open Connections"));
    };
    drawCards();
    return [
      progressBar(),
      el("h1", {}, "What do you already use?"),
      el("p", { class: "lede" }, "Connect it to see your own data in an app on Home."),
      lesson(
        node(el("div", { class: "pics" }, ...SERVICES.filter((x) => x.toolId).map((x) => tile(x.glyph, x.hue, 32, x.s))), "The service", "Where your data is today"),
        arrow(),
        node(grey("..#../.#.#./.#.#./#####/#####", 32), "A connection", "It holds your secret", true),
        arrow(),
        node(el("div", { class: "pics" }, ...SERVICES.filter((x) => x.toolId).map((x) => tile(x.toolGlyph, x.toolHue, 32))), "An Official App", "With a page and a widget"),
        arrow(),
        node(el("div", { class: "pics" }, logo("claude", 32)), "Your agents", "Ask the app too"),
      ),
      cards,
      el("p", { class: "small muted" }, "Something else? ", el("button", { class: "link", onclick: () => go({ path: "build", screen: hosted ? "describe" : "builder" }) }, "Build an app for it")),
      go1,
      foot("start", "agents"),
    ];
  },

  // Connect a service (g2a): what's set up, in Hewn's own sheets over this step (hewn.ask "connect"). Its secret goes
  // into Hewn's sheet, never here: this step hears done or not-now.
  connect: () => {
    const x = serviceAt(progress.screen);
    const said = el("p", { class: "said", role: "status" });
    const start = el("button", { class: "primary" }, `Connect ${x.name}…`);
    start.addEventListener("click", async () => {
      start.disabled = true;
      const answer = await window.hewn.ask("connect", { service: x.id });
      start.disabled = false;
      if (answer === "done") return go({ screen: "agents", done: [`connect-${x.id}`] });
      said.textContent = answer === "not-now" ? "Stopped here." : `Connect ${x.name} in Connections.`;
    });
    const step = (n, title, sub) => el("li", {}, el("span", { class: "num" }, String(n)), el("div", { class: "col" }, el("span", {}, title), sub && el("span", { class: "small muted" }, sub)));
    return [
      progressBar(),
      el("div", { class: "title-row" }, tile(x.glyph, x.hue, 44, x.s), el("h1", {}, `Connect ${x.name}`)),
      el("p", { class: "lede" }, x.lede),
      lesson(
        node(tile(x.glyph, x.hue, 32, x.s), x.name, x.data),
        arrow(),
        node(grey("..#../.#.#./.#.#./#####/#####", 32), "The connection", `It holds ${x.key}`, true),
        arrow(),
        node(tile(x.toolGlyph, x.toolHue, 32), x.tool, x.keeps),
        arrow(),
        node(grey("##.##/##.##/...../##.##/##.##", 32), "Home", x.widget ?? "A widget of what changed"),
      ),
      el(
        "div",
        { class: "card" },
        el(
          "ol",
          { class: "num-steps" },
          step(1, ["Install the ", ref(x.connGlyph, x.connHue, x.name, x.connS ?? 1), " connection"], x.access),
          step(2, `Give it ${x.key}`, "You paste it in the next sheet."),
          step(3, ["Install ", ref(x.toolGlyph, x.toolHue, x.tool)], "An Official App with a page and a widget for Home."),
        ),
        el("div", { class: "act" }, start),
        said,
      ),
      foot("services", "agents"),
    ];
  },

  builder: () => {
    const chosen = progress.done.includes("builder");
    const said = el("p", { class: "said", role: "status" }, chosen ? "Your builder is chosen, and you can change it here or later in Settings." : "");
    const choose = el("button", { class: chosen ? "" : "primary" }, chosen ? "Choose another…" : "Choose who builds…");
    choose.addEventListener("click", async () => {
      const answer = await window.hewn.ask("builder");
      if (answer === "done") return go({ screen: "builder", done: ["builder"] });
      said.textContent = answer === "not-now" ? "Nothing changed." : "Choose one in Settings › AI.";
    });
    return [
      progressBar(),
      el("h1", {}, "Who builds your apps?"),
      el("p", { class: "lede" }, "A coding agent such as Claude Code or Codex writes the apps you describe."),
      lesson(
        node(you(), "You describe it", "“Track my coffee beans and how I rated each brew”"),
        arrow(),
        node(logo("claude", 32), "The builder writes it", "In a sandbox", true),
        arrow(),
        node(tile(HEWN, OWN.hue, 32, 1, "brand"), "It's checked", "The tests, your data, the code"),
        arrow(),
        node(tile(".###./#...#/#####/#...#/.###.", 45, 32), "Your app", "On Home"),
      ),
      el("div", { class: "card" }, choose, said),
      foot("start", "describe"),
    ];
  },

  describe: () => {
    let picked = "coffee";
    const said = el("p", { class: "said", role: "status" });
    const hints = el("div", { class: "hints" });
    const drawHints = () => {
      const x = EXAMPLES[picked];
      hints.replaceChildren(
        // The tag says what it is, and the example follows it.
        el("div", { class: "hint" }, el("span", { class: "tag" }, "You put in"), el("em", {}, x.records)),
        el("div", { class: "hint" }, el("span", { class: "tag" }, "You see"), el("em", {}, x.shows)),
        el("div", { class: "hint" }, el("span", { class: "tag" }, "An agent asks"), el("em", {}, x.asks)),
      );
    };
    drawHints();
    const chips = [
      ["reading", "Reading list"],
      ["habits", "Habit tracker"],
      ["gifts", "Gift ideas"],
    ].map(([k, text]) => {
      const b = el("button", { class: "try-chip", "aria-pressed": "false" }, text);
      b.addEventListener("click", () => {
        picked = picked === k ? "coffee" : k;
        for (const c of chips) c.setAttribute("aria-pressed", String(c === b && picked === k));
        drawHints();
      });
      return b;
    });
    const open = el("button", { class: "primary" }, "Describe an app…");
    open.addEventListener("click", async () => {
      const answer = await window.hewn.ask("new");
      if (answer === "done") return go({ screen: "sent", done: ["sent"] });
      said.textContent = answer === "not-now" ? "No build started." : "Describe an app from + New on Home.";
    });
    return [
      progressBar(),
      el("h1", {}, "Describe an app"),
      el("p", { class: "lede" }, "Say what you want to keep track of."),
      hints,
      el("div", { class: "tries" }, el("span", { class: "small muted" }, "Or try one:"), chips),
      el("div", { class: "band" }, "The app is on Home in a few minutes."),
      el("div", { class: "act" }, open),
      said,
      foot(hosted ? "start" : "builder", "agents"),
    ];
  },

  sent: () => [progressBar(), el("h1", {}, "It's building"), el("p", { class: "lede" }, "The app is on Home in a few minutes."), foot("describe", "agents")],

  // What an agent does with Hewn (679-steps2): an agent wired to an app in Hewn, then a row per agent.
  agents: () => {
    // One row per agent. Get started hears which kinds of agent are connected (hewn.setup `connected`), never a name:
    // a connected one's row says so, and one outside the rows here gets a row of its own on top. Each Connect opens
    // Hewn's own sheet, which shows the agents on this Mac and which are connected. A hosted Hewn isn't on this Mac:
    // its rows are the agents in the cloud, which reach it as it is (#491). Names are never joined on one row.
    const kinds = new Set(Array.isArray(setup.connected) ? setup.connected : []);
    const connect = (primary) => el("button", { class: primary ? "primary sm" : "sm", onclick: askHewn("agent") }, "Connect…");
    const connected = () => el("span", { class: "pill ok" }, "Connected");
    const row = (pic, name, line, button) => el("li", {}, pic, el("div", { class: "grow" }, el("div", {}, name), line && el("div", { class: "sub" }, line)), button);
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
      [kinds.has("claude"), row(logo("claude", 32), "claude.ai", inCloud, kinds.has("claude") ? connected() : hosted && connect(first && setup.agents !== true))],
      [kinds.has("chatgpt"), row(logo("openai", 32), "ChatGPT", inCloud, kinds.has("chatgpt") ? connected() : hosted && connect(false))],
    ].filter(([, x]) => x);
    // The picture on top: the first agent connected, in the order of the rows, or Claude Code while none is.
    const order = [...[...kinds].filter((k) => !shown.includes(k)), ...shown];
    const lead = order.find((k) => kinds.has(k)) ?? "claude-code";
    const leadName = lead === "claude" ? "claude.ai" : (AGENT_NAMES[lead] ?? AGENT_NAMES.other);
    return [
      progressBar(),
      el("h1", {}, "Let an agent use your apps"),
      el("div", { class: "dia small" }, actor(agentPic(lead, 40), leadName), wire(), hewnBox([READY[0]], { named: false, size: 40 })),
      el(
        "ul",
        { class: "list gslist", "aria-label": "Agents" },
        rows.filter(([on]) => on).map(([, x]) => x),
        rows.filter(([on]) => !on).map(([, x]) => x),
      ),
      foot(wayIn(true), nextAfter("agents")),
    ];
  },

  // When an agent changes an app: a style, drawn as the stops a change passes on its way live. Nothing is set here:
  // Set it up asks Hewn (hewn.allow), whose own confirm lists the changes, and only its Allow sets them.
  approve: () => {
    const kept = progress.style;
    let style = STYLES.find((s) => s.id === kept?.style) ?? STYLES[0];
    // The answers shown, as the owner left them: a style picked sets all three, an answer changed under the fold stays.
    const answers = kept ? { approvalMode: kept.approvalMode, codeReading: kept.codeReading, secondLook: kept.secondLook } : { ...style.set };
    const keep = (set = false) => call("save_style", { style: style.id, ...answers, set }).then((r) => r.result && (progress = r.result));
    const said = el("p", { class: "said", role: "status" }, kept?.set ? setSentence() : "");
    const cards = el("div", { class: "pipes", role: "group", "aria-label": "Styles" });
    const drawCards = () =>
      cards.replaceChildren(
        ...STYLES.map((s) =>
          el(
            "button",
            { class: "pipe", "aria-pressed": String(s === style), title: s.line, onclick: () => ((style = s), Object.assign(answers, s.set), drawCards(), drawQuestions(), keep()) },
            el("div", { class: "col" }, el("h4", {}, s.name)),
            // The picked style's stops follow the answers as changed.
            el("span", { class: "stops", "aria-hidden": "true" }, stopsOf(s === style ? answers : s.set)),
          ),
        ),
      );
    const questions = el("div", { class: "questions" });
    const drawQuestions = () =>
      questions.replaceChildren(
        ...QUESTIONS.map((q) =>
          // With no agent connected the approval is asked all the same: the first agent's approval sheet starts from it.
          el(
            "fieldset",
            { class: "question" },
            el("legend", {}, q.title),
            ...q.answers.map(([v, name, sub]) =>
              el("label", { class: "answer" }, el("input", { type: "radio", name: q.key, value: v, checked: answers[q.key] === v, onchange: () => ((answers[q.key] = v), drawCards(), keep()) }), el("span", {}, el("b", {}, name), el("span", {}, sub))),
            ),
          ),
        ),
      );
    drawCards();
    drawQuestions();
    // One primary at a time (the design steward, #679): Set it up until it's set, then Next.
    const setUp = el("button", { class: kept?.set ? "" : "primary" }, "Set it up");
    const next = el("button", { class: kept?.set ? "primary" : "", onclick: to(nextAfter("approve")) }, "Next ›");
    setUp.addEventListener("click", async () => {
      // With no agent connected the approval is still set: the sheet where the owner approves the first one starts from it.
      const set = { ...answers };
      setUp.disabled = true;
      const answer = await window.hewn.allow({ area: "agents", set });
      setUp.disabled = false;
      if (answer === "done") {
        await keep(true);
        setUp.className = "";
        next.className = "primary";
        return said.replaceChildren(...setSentence());
      }
      said.replaceChildren(...(answer === "not-now" ? ["Nothing changed."] : setSentence()));
    });
    // The stops' names, each with what it is: a line apiece, the name in bold.
    const meaning = (name, line) => el("li", {}, el("b", {}, name), el("br"), line);
    return [
      progressBar(),
      el("h1", {}, "When an agent changes an app"),
      el("p", { class: "lede" }, "What happens to a change before you see it?"),
      cards,
      // Each answer, folded: the picked style's, open to change.
      el("details", { class: "fine answers" }, el("summary", {}, "Change the answers"), questions),
      // The details, folded: the example, each style in a line, what the two builder stops are and what they cost.
      el(
        "details",
        { class: "fine" },
        el("summary", {}, "What the stops mean"),
        // copy-ok-sentences: a fold body, where details go
        el("p", { class: "small muted" }, "Say you ask Claude Code to ", el("q", {}, "add a weekly chart to my issue tracker"), ". Claude Code writes the change, then it's checked: the tests must pass and none of your data may be lost."),
        el("ul", { class: "small muted" }, ...STYLES.map((s) => meaning(s.name, s.line))),
        el("ul", { class: "small muted" }, meaning("Code read", "Your builder reads the change and says what it does with your data."), meaning("Second look", "For a new app, the page gets a critique, then the details.")),
        el("p", { class: "small muted" }, "Each is another run of your builder, which takes more time and more of your plan."),
      ),
      el("details", { class: "fine" }, el("summary", {}, "A style for each agent"), el("p", { class: "small muted" }, "Each agent follows the style you set here, unless you give it another in ", el("a", { href: "/#/agents" }, "Agents"), "."), !setup.agents && el("p", { class: "small muted" }, "When the first agent connects, the approval sheet for it starts from this style.")),
      el("div", { class: "act" }, setUp),
      said,
      foot(before("approve"), next),
    ];
  },

  // Where Hewn runs and who can reach it.
  reach: () => {
    // The owner's pick stays while the step is drawn again (after a sheet closes, the address is usually still unset).
    const pick = (v) => ((reachOwn = v), drawCards());
    const own = () => reachOwn ?? setup.publicAddress === true;
    const cards = el("div", { class: "pipes" });
    const act = el("div", { class: "act" });
    const drawCards = () => {
      cards.replaceChildren(
        el("button", { class: "pipe", "aria-pressed": String(!own()), onclick: () => pick(false) }, el("div", { class: "col" }, el("h4", {}, `Only ${here()}`), el("p", {}, `Claude Code and Codex on ${here()} work as they are.`))),
        el(
          "button",
          { class: "pipe", "aria-pressed": String(own()), onclick: () => pick(true) },
          el("div", { class: "col" }, el("h4", {}, "An address of my own"), el("p", {}, setup.publicAddress ? "Set." : "A few steps, once.")),
        ),
      );
      act.replaceChildren(...(own() && !(setup.publicAddress && setup.passkey) ? [el("button", { class: "primary", onclick: askHewn(setup.publicAddress ? "passkey" : "publicAddress") }, setup.publicAddress ? "Add a passkey…" : "Set it up…")] : []));
    };
    drawCards();
    return [
      progressBar(),
      el("h1", {}, "Reach Hewn from outside"),
      el("p", { class: "lede" }, `With an address of your own, your phone and agents in the cloud reach Hewn on ${here()}.`),
      lesson(
        node(you(), "Your phone", "Signs in with a passkey"),
        arrow(),
        node(grey("#####/#...#/#####/..#../.###.", 32), "Your address", "A domain you own", true),
        arrow(),
        node(tile(HEWN, OWN.hue, 32, 1, "brand"), `Hewn on ${here()}`, "Awake and online"),
        arrow("←"),
        node(el("div", { class: "pics" }, logo("claude", 32), logo("openai", 32)), "Agents in the cloud", "Use your apps, as you allow"),
      ),
      cards,
      act,
      el(
        "details",
        { class: "fine" },
        el("summary", {}, "What an address takes"),
        el("ol", { class: "steps-ol small muted" }, el("li", {}, "A domain you own"), el("li", {}, `One command in a terminal on ${here()}`), el("li", {}, "A DNS record and a proxy, written out for you to copy"), el("li", {}, "A passkey on your phone")),
        el("p", { class: "small muted" }, setup.mac ? "It needs a Mac that stays awake, such as a Mac mini." : "It needs a computer that stays on, such as a home server."),
      ),
      foot("agents", nextAfter("reach")),
    ];
  },

  // A copy of the data: what's in it, what isn't, and the same-disk risk.
  backups: () => [
    progressBar(),
    el("h1", {}, "Keep a copy of your data"),
    el("p", { class: "lede" }, "Your apps and their data are copied to a folder every night."),
    lesson(
      node(tile(HEWN, OWN.hue, 32, 1, "brand"), "App data", `On ${here()}`),
      arrow(),
      node(grey(".###./#...#/#.#.#/#..##/.###.", 32), "Every night", "7 daily and 4 weekly copies kept", true),
      arrow(),
      node(grey("###../#.###/#...#/#...#/#####", 32), "A folder you pick", "Best on another disk, or a synced folder"),
    ),
    el(
      "div",
      { class: "card" },
      setup.backupFolder
        ? el("div", { class: "col" }, el("span", {}, "A folder of your own"))
        : el("div", { class: "col" }, el("span", {}, "The default folder, next to your data"), el("span", { class: "small warn-ink" }, "It's on the same disk as your data, so if the disk dies, both are lost.")),
      el("div", { class: "act" }, el("button", { class: setup.backupFolder ? "" : "primary", onclick: askHewn("backupFolder") }, setup.backupFolder ? "Change the folder…" : "Pick a folder…")),
    ),
    el("details", { class: "fine" }, el("summary", {}, "Your secrets aren't in the copy"), el("p", { class: "small muted" }, `Secrets are locked with the secrets key${KEY_KEPT[setup.secretsKey] ?? ` kept on ${here()}.`} A copy restored on another machine needs that key, or you paste your secrets again.`)),
    foot(before("backups"), nextAfter("backups")),
  ],

  // The usage counts' question, once (#492): asked in Hewn's own dialog, which this step only opens.
  usage: () => {
    const said = el("p", { class: "said", role: "status" });
    const answer = el("button", { class: "primary" }, "Answer…");
    answer.addEventListener("click", async () => {
      const result = await window.hewn.ask("usage-counts");
      if (result === "refused") return (said.textContent = "Answer it in Settings › About.");
      // Asked: answered, or not (no answer is a no). It isn't asked again.
      await go({ screen: nextAfter("usage"), done: ["usage"] });
    });
    return [
      progressBar(),
      el("h1", {}, "Send anonymous usage counts?"),
      el("p", { class: "lede" }, "With your yes, anonymous usage counts go to hewn.tools once a day to help guide development."),
      el("section", { class: "card usage-card", "aria-label": "Usage counts" }, el("p", {}, "They stay off until you say yes. ", el("a", { href: "https://github.com/hewntools/hewn/blob/main/docs/what-hewn-sends.md", target: "_blank", rel: "noopener noreferrer" }, "What Hewn sends ↗")), answer, said),
      foot(before("usage"), nextAfter("usage")),
    ];
  },

  // Done: where things are now, and what's left (each step Hewn tells of), with where it's done in Hewn.
  done: () => [
    progressBar(),
    el("h1", {}, "Done for now"),
    el("p", { class: "lede" }, ownRef(), " stays on Home until you delete it."),
    el("p", {}, "To delete an app, open it and choose ••• › Delete…"),
    el(
      "div",
      { class: "map" },
      el("div", { class: "place" }, grey("##.##/##.##/...../##.##/##.##", 28), el("b", {}, "Home"), el("span", {}, "Open your apps.")),
      el("div", { class: "place" }, grey(".#.#./#####/.#.#./#####/.#.#.", 28), el("b", {}, "Agents"), el("span", {}, "Choose what each agent may do.")),
      el("div", { class: "place" }, grey("..#../.#.#./.#.#./#####/#####", 28), el("b", {}, "Connections"), el("span", {}, "Add the secrets your apps need for other services.")),
      el("div", { class: "place" }, grey("#.#.#/.###./##.##/.###./#.#.#", 28), el("b", {}, "Settings"), el("span", {}, hosted ? "Manage your passkeys and data." : "Choose your builder, backups and reach from outside.")),
    ),
    el("div", { class: "eyebrow", style: "margin-bottom:6px" }, "Left for later"),
    setupList(),
    el("div", { class: "band" }, el("span", { class: "grow" }, "Your apps are on Home."), el("a", { class: "btn primary sm", href: "/#/" }, "Go to Home")),
    foot(before("done"), null, { later: false }),
  ],
};

/** The setup steps Hewn tells of (hewn.setup): each with Hewn's own sheet for it, or the page where it's answered. */
const SETUP = [
  // Not a sheet: only a terminal does it (the row shows its command).
  ["background", "Hewn runs in the background", "Keeps running after the terminal closes and starts with your computer.", null, null],
  ["builder", "Who builds your apps", "Pick a coding agent that writes the apps you describe.", "builder"],
  ["modelKey", "A model secret, for apps that think", null, "modelKey"],
  ["agents", "An agent connected", "Claude Code, Codex, ChatGPT or another agent uses your apps for you.", "agent"],
  ["publicAddress", "Reach Hewn from anywhere", "Your phone, claude.ai and ChatGPT reach Hewn at an address of your own.", "publicAddress"],
  ["passkey", "A passkey", "Signs you in from your phone and other devices.", "passkey"],
  ["backupFolder", "A backup folder", "Pick a folder on another disk for a nightly copy of your data.", "backupFolder"],
  // Not a sheet: answered in Settings › About.
  ["usageCounts", "Anonymous usage counts", "Help guide development.", null, "/#/settings/about"],
];

/** A step only a terminal does: its exact command, or nothing when it isn't one (it's done in Hewn, at its link). */
function terminalCommand(key, state) {
  if (key === "background") return "hewn service install";
  if (key === "builder" && state.builderSignIn) return state.docker ? "docker compose exec hewn hewn builder sign-in claude" : "hewn builder sign-in claude";
  return null;
}

/** How long the list keeps looking for a terminal's step to be done, while the screen shows it. */
const WATCH_MS = 10 * 60_000;

/**
 * A command to copy, and where it runs. `stopFirst`: Hewn in the terminal stops before it (the service's Hewn can't
 * start beside it on its port, and `hewn service install` refuses while it runs).
 */
function commandBlock(command, docker, stopFirst = false) {
  const copy = el("button", { class: "ghost copy", type: "button" }, "Copy");
  copy.addEventListener("click", async () => {
    const ok = await navigator.clipboard?.writeText(command).then(() => true, () => false);
    copy.textContent = ok ? "Copied" : "Select it to copy";
    setTimeout(() => (copy.textContent = "Copy"), 2000);
  });
  return el(
    "div",
    { class: "terminal" },
    el("span", { class: "small muted" }, docker ? "Run this in a terminal, in the folder with the compose file:" : stopFirst ? "In the terminal where Hewn runs, press Ctrl-C, then run:" : "Run this in a terminal on the machine Hewn runs on:"),
    el("div", { class: "command" }, el("code", {}, command), copy),
  );
}

/**
 * What's left: only the steps still open. Read again whenever this screen is shown again. A step only a terminal does
 * shows its command, and leaves the list on its own once it's done.
 */
function setupList() {
  const list = el("ul", { class: "left card", "aria-label": "Set up" });
  let shown = "";
  let timer = 0;
  let watchUntil = 0;
  const fill = async () => {
    clearTimeout(timer);
    // Gone from the screen (another one drawn in its place): it looks no more.
    if (timer && !list.isConnected) return;
    await readSetup();
    const steps = SETUP.filter(([key]) => key in setup);
    if (!steps.length) return list.replaceChildren(el("li", { class: "note" }, "The setup can't be read here."));
    const skipped = progress.skipped ?? [];
    const notDone = steps.filter(([key]) => !setup[key]);
    const open = notDone.filter(([key]) => !skipped.includes(key)).map(([key, label, why, sheet, href]) => ({ key, label, why, sheet, href, command: terminalCommand(key, setup) }));
    const left = notDone.filter(([key]) => skipped.includes(key));
    // Drawn again only when something changed: a command being selected or copied stays as it is.
    const now = JSON.stringify([open, left.map(([key]) => key), setup.docker]);
    if (now !== shown) {
      shown = now;
      // A box only round steps: "Nothing left to set up." alone is a plain line.
      list.classList.toggle("card", open.length + left.length > 0);
      list.replaceChildren(
        ...open.map(({ key, label, why, sheet, href, command }) =>
          command
            ? el(
                "li",
                { class: "terminal-step", "data-step": key },
                el("span", { class: "dot", "aria-hidden": "true" }),
                el("div", { class: "col" }, el("span", {}, label), commandBlock(command, setup.docker, key === "background")),
                // Hewn kept in the foreground on purpose: the owner leaves the step out of what's left.
                key === "background" && el("button", { class: "btn sm ghost", "aria-label": `Skip: ${label}`, onclick: () => skip(key, true) }, "Skip"),
              )
            : el(
                "li",
                { "data-step": key },
                el("span", { class: "dot", "aria-hidden": "true" }),
                el("div", { class: "col" }, el("span", {}, label), why && el("span", { class: "small muted" }, why)),
                sheet ? el("button", { class: "btn sm", "aria-label": `Set up: ${label}`, onclick: askHewn(sheet) }, "Set it up") : el("a", { class: "btn sm", href }, "Set it up"),
              ),
        ),
        ...(open.length ? [] : [el("li", { class: "note" }, left.length ? "Nothing left but what you skipped." : "Nothing left to set up.")]),
        ...left.map(([key, label]) => el("li", { class: "note skipped", "data-step": key }, el("span", { class: "grow" }, `You skipped “${label}”.`), el("button", { class: "btn sm ghost", "aria-label": `Undo: skip ${label}`, onclick: () => skip(key, false) }, "Undo"))),
      );
    }
    // A terminal's step is done outside this screen: look again every 3 s while one shows, for up to 10 minutes.
    if (open.some((x) => x.command) && document.visibilityState === "visible" && Date.now() < watchUntil) timer = setTimeout(fill, 3000);
  };
  const skip = (step, skipped) => call("skip_step", { step, skipped }).then((r) => (r.result && (progress = r.result), fill()));
  list.refresh = () => ((watchUntil = Date.now() + WATCH_MS), fill());
  list.refresh();
  return list;
}

function draw() {
  // A service's step carries its id ("connect-github"): one Get started doesn't connect any more goes back to the list.
  const at = progress.screen.startsWith("connect-") ? (serviceAt(progress.screen) ? "connect" : "services") : progress.screen;
  const screen = SCREENS[at] ? at : "start";
  // The first view's diagram and three cards, the ready apps' cards, the services and the styles' stops need the room.
  root.classList.toggle("wide", ["start", "ready", "services", "approve"].includes(screen));
  // A part a step leaves out (`cond && el(…)`) is false: never drawn as a word.
  root.replaceChildren(...SCREENS[screen]().filter((k) => k != null && k !== false));
}

// Back on this screen (another tab, Settings, a terminal, or a page the browser kept): what's set up is read again, and
// Start with something ready drawn as things are.
const again = async () => {
  document.querySelector(".left")?.refresh?.();
  if (stepOf(progress.screen) !== "ready") return;
  const was = JSON.stringify(setup.apps);
  await readSetup();
  if (stepOf(progress.screen) !== "ready") return;
  if (JSON.stringify(setup.apps) !== was) draw();
  else if (installingElsewhere()) ((lookUntil = Date.now() + LOOK_MS), poll());
};
addEventListener("pageshow", (e) => e.persisted && again());
document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && again());
addEventListener("focus", again);

(async () => {
  const [r] = await Promise.all([call("get_progress"), readSetup()]);
  if (r.result) progress = r.result;
  hosted = setup.hosted === true;
  // Left on the builder step before (or a link): a hosted Hewn has none.
  if (hosted && progress.screen === "builder") progress = { ...progress, screen: "describe" };
  draw();
})();
