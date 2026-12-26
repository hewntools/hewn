// SPDX-License-Identifier: Apache-2.0
"use strict";

// Get started: one question per screen, each teaching before it asks. What it sets, it sets through Hewn's own sheets
// (hewn.ask): nothing is set or sent from here. Where the owner is stays in the tool (save_progress), so leaving and
// coming back lands on the same screen.

const root = document.getElementById("screen");
/** Every path's steps, as the blocks at the top: the first screen, the path's own, then the rest of the setup. */
const ALL_STEPS = 8;
const AT = { start: 0, builder: 1, describe: 1, sent: 1, services: 1, connect: 1, agents: 2, approve: 3, reach: 4, backups: 5, usage: 6, done: 7 };
/** After the path, the same screens for everyone: each one Hewn has a step for (hewn.setup), in this order. */
const AFTER = ["agents", "approve", "reach", "backups", "usage", "done"];
const NEEDS = { reach: "publicAddress", backups: "backupFolder", usage: "usageCounts" };
let progress = { path: null, screen: "start", done: [], style: null };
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
/** The screen before this one, for its Back: the last of AFTER before it that applies here. */
const before = (screen) => AFTER.slice(0, AFTER.indexOf(screen)).reverse().find(applies);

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
/**
 * A step done in Hewn's own sheet, opened over this screen (hewn.ask): Get started never sees an address, a key or a
 * folder. Once the sheet closes, what's set up is read again and the screen drawn again.
 */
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

/** Official Tools, with Get started's card on top and its way back (Hewn draws both). */
const SHELF = "/#/new/tools?guide=get-started";

// ---------- pictures: 5×5 glyphs on tiles (ui.css .app-icon), agents' marks, pixel art ----------

const SVG = "http://www.w3.org/2000/svg";
/** A glyph from rows like "..#../.###./…": one square per #. */
function glyph(rows) {
  const svg = document.createElementNS(SVG, "svg");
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
/** A tool named in a sentence, with its glyph, as Hewn's own screens name one (ui.css .cap-ref). */
const ref = (rows, hue, name, s = 1) => el("span", { class: "cap-ref" }, tile(rows, hue, 20, s), el("span", {}, name));
/** Get started named as a tool is everywhere in Hewn: its glyph (icon.svg's rows, on its hue) and its name. */
const ownRef = () => el("span", { class: "cap-ref" }, tile("....#/...##/..###/.####/#####", 75, 20), el("span", {}, "Get started"));
/** An agent's mark (its own file here, logos/), black and white on a grey tile. */
const logo = (name, size) =>
  el("span", { class: "app-icon", "aria-hidden": "true", style: `--size:${size}px;--hue:0;--s:0` }, el("span", { class: "icon-mask logo", style: `-webkit-mask-image:url(logos/${name}.svg);mask-image:url(logos/${name}.svg)` }));
const HEWN = "##..#/.#..#/.####/.#..#/.#..#";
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
    shows: "Issues across the repositories you follow, with your own notes and priorities.",
    lede: "Your GitHub issues show up in a tool on Home.",
    key: "a read-only token",
    reaches: "api.github.com",
    access: "Issues in the repositories you follow are read, and nothing is changed.",
    data: "Your repositories",
    keeps: "Your notes and priorities",
  },
  {
    id: "todoist",
    connGlyph: "#.###/...../#.###/...../#.##.",
    connHue: 30,
    name: "Todoist",
    glyph: "....#/...##/#.##./###../.#...",
    hue: 30,
    s: 1,
    tool: "Todoist Today",
    toolId: "todoist-today",
    toolGlyph: ".#.#./#####/#...#/#.#.#/#####",
    toolHue: 0,
    shows: "Today's and overdue tasks, to tick off or add to on its screen or on Home.",
    lede: "Your Todoist tasks for today show up in a tool on Home.",
    key: "a personal token",
    reaches: "api.todoist.com",
    access: "Your tasks are read, and one is ticked off or added only when you do it.",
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
    shows: "How your training, sleep and recovery are trending over four weeks.",
    lede: "Your Garmin data shows up as a four-week trend in a tool on Home.",
    key: "a Personal API key",
    reaches: "personal.connectapi.garmin.com",
    access: "Your activities, sleep and recovery are read, and nothing is changed.",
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
    shows: "One Notion database as a backlog, to tick items off or add one on its screen or on Home.",
    lede: "One of your Notion databases shows up as a backlog in a tool on Home.",
    key: "an integration token",
    reaches: "api.notion.com",
    access: "The databases you share are read, and an item is ticked off or added only when you do it.",
    data: "Your databases",
    keeps: "The last list read, and what you ticked off today",
    widget: "A widget of the open items",
  },
  { id: "telegram", name: "Telegram", glyph: "....#/..###/####./..##./..#..", hue: 237, s: 1, key: "a bot token", reaches: "api.telegram.org" },
];
/** A service's screen carries its id ("connect-github"): the service, if it's one Get started connects. */
const serviceAt = (screen) => SERVICES.find((x) => x.toolId && screen === `connect-${x.id}`);
/** Pixel art in Get started's colours: a amber, b teal, . faint. */
const px = (rows) => el("div", { class: "px", "aria-hidden": "true" }, [...rows.replaceAll("/", "")].map((c) => el("i", { class: c === "." ? "o" : c === "b" ? "b" : "" })));

// ---------- parts of a screen ----------

const node = (pic, lbl, sub, hl) => el("div", { class: hl ? "node hl" : "node" }, pic, el("div", { class: "col" }, el("span", { class: "lbl" }, lbl), el("span", { class: "sub" }, sub)));
const arrow = (a = "→") => el("span", { class: "arrow", "aria-hidden": "true" }, a);
const lesson = (...parts) => el("div", { class: "lesson" }, parts);
const you = () => el("span", { class: "you", "aria-hidden": "true" }, "you");

/**
 * Back, the steps as blocks, and Later (Home). The blocks count the screens that apply: a step skipped here (one a
 * hosted Hewn doesn't have, the usage counts once asked or answered) isn't a block, on any screen.
 */
function stepsBar(back) {
  const skipped = AFTER.filter((x) => !applies(x)).map((x) => AT[x]);
  const here = AT[progress.screen] ?? AT[progress.screen.split("-")[0]] ?? 0;
  const at = here - skipped.filter((n) => n < here).length;
  const STEPS = ALL_STEPS - skipped.length;
  return el(
    "div",
    { class: "top" },
    back ? el("button", { class: "ghost", onclick: () => go(back) }, "‹ Back") : el("span"),
    el("div", { class: "prog", role: "img", "aria-label": `Step ${at + 1} of ${STEPS}` }, Array.from({ length: STEPS }, (_, i) => el("i", { class: i < at ? "done" : i === at ? "here" : "" }))),
    el("a", { class: "ghost", href: "/#/" }, "Later"),
  );
}

/** What a good request says, for the example picked under it. */
const EXAMPLES = {
  coffee: { records: "beans, the roast date, a rating", shows: "the bag I'm on, the best this month", asks: "“which beans did I like?”" },
  reading: { records: "books, the page I'm on, a rating", shows: "what I'm reading, what's next", asks: "“what did I finish this year?”" },
  habits: { records: "a few habits, a tick a day", shows: "today's ticks and my streaks", asks: "“which habit do I skip most?”" },
  gifts: { records: "people, occasions, ideas", shows: "the next occasion and its ideas", asks: "“what could I give Ada?”" },
};

/**
 * How agents work: a style is a starting point. The styles' names, lines and how many there are: placeholders, until the
 * owner names them.
 */
const STYLES = [
  { id: "look-first", name: "Look first", line: "You see every change before it's live.", set: { approvalMode: "wait", codeReading: "always", secondLook: "both" } },
  { id: "balanced", name: "Balanced", line: "Changes go live after the checks. New access still waits for you.", set: { approvalMode: "live", codeReading: "always", secondLook: "both" } },
  { id: "hands-off", name: "Hands-off", line: "Changes make the fewest stops. Code is read only when you ask.", set: { approvalMode: "live", codeReading: "asked", secondLook: "off" } },
];

/** Each question under Change the answers, its answers in Hewn's words (the same as Settings and Agents). */
const QUESTIONS = [
  { key: "approvalMode", title: "Before a change goes live", answers: [["wait", "Checking required", "You approve each change after the checks."], ["live", "Full auto", "Each change goes live after the checks."]] },
  { key: "codeReading", title: "Reading code", answers: [["always", "Every time", "Your builder reads each change and says what it does with your data."], ["asked", "When I ask", "The code is read only when you ask."]] },
  { key: "secondLook", title: "Second look for new tools", answers: [["both", "Critique and craft", "The screen gets a critique, then the details."], ["critique", "Critique only", "The screen gets a critique, without the details."], ["off", "Off", "New tools get no second look."]] },
];

/** The stops a change passes on its way live, under these answers. */
function stopsOf(set) {
  const stops = [["Writes", ""], ["Checks", ""], ["Code read", set.codeReading === "always" ? "" : "off"], ["Second look", set.secondLook === "off" ? "off" : ""], ["You approve", set.approvalMode === "wait" ? "you" : "off"], ["Live", "live"]];
  return stops.flatMap(([t, c], i) => [i ? el("span", { class: "ar" }, "→") : null, el("span", { class: `stop ${c}`.trim() }, t)]);
}

/** Where Hewn runs, in the screens' words: "this Mac" on a Mac (the sketches' words), "this computer" elsewhere. */
const here = () => (setup.mac ? "this Mac" : "this computer");

/** Where the secrets key is kept, as the rest of a sentence that starts "Tokens and keys are locked with the secrets key". */
const KEY_KEPT = {
  keychain: ", kept in this Mac's Keychain.",
  libsecret: ", kept in this computer's keyring.",
  file: ", kept in a file in the Hewn home folder (master.key).",
  given: ", which you hand to Hewn each time it starts.",
};

/** After Allow: what happens now, and where it changes later. */
function setSentence() {
  return ["These are set. Change them later in ", el("a", { href: "/#/settings/ai" }, "Settings › AI"), ", and each agent in ", el("a", { href: "/#/agents" }, "Agents"), "."];
}

const SCREENS = {
  start: () => [
    el("div", { class: "eyebrow" }, "Get started"),
    el("h1", {}, "Make your own tools."),
    el("p", { class: "lede" }, "Small apps whose data stays in your Hewn. You use them, and so do your AI agents."),
    lesson(
      node(you(), "You", "On any screen, and on your phone"),
      arrow(),
      node(el("div", { class: "pics" }, tile("#.#.#/...../#.#.#/...../#.###", 260, 32), tile(".#.#./#####/#####/.###./..#..", 15, 32)), "Your tools", "Your data, a screen, a widget for Home", true),
      arrow("←"),
      node(el("div", { class: "pics" }, logo("claude", 32), logo("openai", 32)), "Your agents", "Claude Code, ChatGPT and others read and record for you"),
    ),
    el("h2", {}, "What first?"),
    el(
      "div",
      { class: "doors" },
      el(
        "button",
        { class: "door", onclick: leave(SHELF, { path: "ready", screen: "start" }) },
        el("div", { class: "art" }, px("bb.aa/bb.aa/...../aa.bb/aa.bb")),
        el("div", {}, el("h3", {}, "Start with something ready"), el("p", {}, "One of the Official Tools: habits, a reading list, plants. You have it in a moment.")),
        el("div", { class: "meta" }, "You'll have: a tool in use, right away"),
      ),
      el(
        "button",
        { class: "door", onclick: () => go({ path: "build", screen: hosted ? "describe" : "builder" }) },
        el("div", { class: "art" }, px("....a/...aa/..aab/.aabb/aabbb")),
        el("div", {}, el("h3", {}, "Build something"), el("p", {}, "Describe a tool in a sentence. A coding agent writes it for you.")),
        el("div", { class: "meta" }, "You'll have: the tool you described"),
      ),
      el(
        "button",
        { class: "door", onclick: () => go({ path: "connect", screen: "services" }) },
        el("div", { class: "art" }, el("div", { class: "logos" }, SERVICES.map((x) => tile(x.glyph, x.hue, 30, x.s)))),
        el("div", {}, el("h3", {}, "Connect something you already use"), el("p", {}, "Your GitHub, Todoist, Garmin, Notion or Telegram, with your own data in a tool of yours.")),
        el("div", { class: "meta" }, "You'll have: your own data on a screen"),
      ),
    ),
  ],

  // The Connect path (g7): the services, each with its Official connection. One with a tool made for it is picked here and
  // connected on the next screen; the others are connected in Connections, and back here the path goes on at its next
  // step (your agents), as it does once a service is connected.
  services: () => {
    let pick = SERVICES.find((x) => x.toolId);
    const cards = el("div", { class: "svc-grid", role: "group", "aria-label": "Services" });
    const foot = el("div", { class: "foot" });
    const drawCards = () => {
      cards.replaceChildren(
        ...SERVICES.map((x) =>
          el(
            "button",
            { class: "svc", "aria-pressed": String(x === pick), onclick: () => ((pick = x), drawCards()) },
            el("div", { class: "svc-head" }, tile(x.glyph, x.hue, 36, x.s), el("div", { class: "col" }, el("b", {}, x.name), el("span", { class: "small muted" }, x.toolId ? ["You get: ", ref(x.toolGlyph, x.toolHue, x.tool)] : "In Connections"))),
            el("p", {}, x.toolId ? x.shows : "No ready-made tool for it yet. Connect it, then build one on it."),
            el("span", { class: "asks" }, el("span", {}, `asks for ${x.key}`), el("span", {}, "reaches ", el("span", { class: "host", title: x.reaches }, x.reaches))),
          ),
        ),
      );
      foot.replaceChildren(pick.toolId ? el("button", { class: "btn primary", onclick: () => go({ screen: `connect-${pick.id}` }) }, `Connect ${pick.name}`) : el("button", { class: "btn primary", onclick: leave("/#/connections", { screen: "agents" }) }, "Open Connections"));
    };
    drawCards();
    return [
      stepsBar({ path: null, screen: "start" }),
      el("h1", {}, "What do you already use?"),
      el("p", { class: "lede" }, "Connect it, and your own data shows up in a tool on Home."),
      lesson(
        node(el("div", { class: "pics" }, ...SERVICES.filter((x) => x.toolId).map((x) => tile(x.glyph, x.hue, 32, x.s))), "The service", "Where your data lives today"),
        arrow(),
        node(grey("..#../.#.#./.#.#./#####/#####", 32), "A connection", "Your key stays in Hewn. Tools never see it.", true),
        arrow(),
        node(el("div", { class: "pics" }, ...SERVICES.filter((x) => x.toolId).map((x) => tile(x.toolGlyph, x.toolHue, 32))), "A ready-made tool", "An Official Tool: a screen and a widget"),
        arrow(),
        node(el("div", { class: "pics" }, logo("claude", 32)), "Your agents", "Can ask the tool too"),
      ),
      cards,
      el("p", { class: "small muted" }, "Something else? Build a tool for it: go back and pick Build something."),
      foot,
    ];
  },

  // Connect a service (g2a): what's set up, in Hewn's own sheets over this screen (hewn.ask "connect"). Its key goes into
  // Hewn's sheet, never here: this screen hears done or not-now.
  connect: () => {
    const x = serviceAt(progress.screen);
    const said = el("p", { class: "said", role: "status" });
    const start = el("button", { class: "btn primary" }, `Connect ${x.name}…`);
    start.addEventListener("click", async () => {
      start.disabled = true;
      const answer = await window.hewn.ask("connect", { service: x.id });
      start.disabled = false;
      if (answer === "done") return go({ screen: "agents", done: [`connect-${x.id}`] });
      said.textContent = answer === "not-now" ? "Stopped there. What's done stays done: pick up here when you're ready." : `Connect ${x.name} in Connections.`;
    });
    const step = (n, title, sub) => el("li", {}, el("span", { class: "num" }, String(n)), el("div", { class: "col" }, el("span", {}, title), el("span", { class: "small muted" }, sub)));
    return [
      stepsBar({ screen: "services" }),
      el("div", { class: "title-row" }, tile(x.glyph, x.hue, 44, x.s), el("h1", {}, `Connect ${x.name}`)),
      el("p", { class: "lede" }, x.lede),
      lesson(
        node(tile(x.glyph, x.hue, 32, x.s), x.name, x.data),
        arrow(),
        node(grey("..#../.#.#./.#.#./#####/#####", 32), "The connection", "Your key stays in Hewn. Tools never see it.", true),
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
          step(1, ["Install the ", ref(x.connGlyph, x.connHue, x.name, x.connS ?? 1), " connection"], `${x.access} Only ${x.reaches} is reached, nothing else.`),
          step(2, `Give it ${x.key}`, "You paste it in the sheet that opens next, not here."),
          step(3, ["Install ", ref(x.toolGlyph, x.toolHue, x.tool)], "An Official Tool, with a screen and a widget for Home."),
        ),
        said,
      ),
      el("div", { class: "foot" }, start),
    ];
  },

  builder: () => {
    const chosen = progress.done.includes("builder");
    const said = el("p", { class: "said", role: "status" }, chosen ? "Your builder is chosen. You can change it here, or later in Settings." : "");
    const next = el("button", { class: "btn primary", disabled: !chosen, onclick: () => go({ screen: "describe" }) }, "Next: describe a tool");
    const choose = el("button", { class: chosen ? "btn" : "btn primary" }, chosen ? "Choose another…" : "Choose who builds…");
    choose.addEventListener("click", async () => {
      const answer = await window.hewn.ask("builder");
      if (answer === "done") return go({ screen: "builder", done: ["builder"] });
      said.textContent = answer === "not-now" ? "Nothing changed. Choose one when you're ready." : "Hewn's list of builders is in Settings › AI.";
    });
    return [
      stepsBar({ path: null, screen: "start" }),
      el("h1", {}, "Who builds your tools?"),
      el("p", { class: "lede" }, "A builder is a coding agent, such as Claude Code or Codex. It writes the tools you describe."),
      lesson(
        node(you(), "You describe it", "“Track my coffee beans and how I rated each brew”"),
        arrow(),
        node(logo("claude", 32), "The builder writes it", "In a sandbox: it can't touch anything else", true),
        arrow(),
        node(tile(HEWN, 130, 32, 1, "brand"), "It's checked", "Its tests, your data, the code"),
        arrow(),
        node(tile(".###./#...#/#####/#...#/.###.", 45, 32), "Your tool", "On Home"),
      ),
      el("div", { class: "card" }, el("p", {}, "Pick one in Hewn's list. One that isn't signed in yet shows the command that signs it in."), choose, said),
      el("p", { class: "small muted" }, "Your builder also does the code read and the second look you pick later."),
      el("div", { class: "foot" }, next),
    ];
  },

  describe: () => {
    let picked = "coffee";
    const said = el("p", { class: "said", role: "status" });
    const hints = el("div", { class: "hints" });
    const drawHints = () => {
      const x = EXAMPLES[picked];
      hints.replaceChildren(
        el("div", { class: "hint" }, el("span", { class: "tag" }, "records"), el("span", {}, "what you'll put in: ", el("em", {}, x.records))),
        el("div", { class: "hint" }, el("span", { class: "tag" }, "shows"), el("span", {}, "what you want to see: ", el("em", {}, x.shows))),
        el("div", { class: "hint" }, el("span", { class: "tag" }, "asks"), el("span", {}, "what an agent could ask it: ", el("em", {}, x.asks))),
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
    const open = el("button", { class: "btn primary" }, "Describe a tool…");
    open.addEventListener("click", async () => {
      const answer = await window.hewn.ask("new");
      if (answer === "done") return go({ screen: "sent", done: ["sent"] });
      said.textContent = answer === "not-now" ? "No build started. Describe one when you're ready." : "Describe a tool from + New on Home.";
    });
    return [
      stepsBar(hosted ? { path: null, screen: "start" } : { screen: "builder" }),
      el("h1", {}, "Describe a tool"),
      el("p", { class: "lede" }, "Say what you want to keep track of. The builder asks if something is unclear, then writes it."),
      hints,
      el("div", { class: "tries" }, el("span", { class: "small muted" }, "Or try one:"), chips),
      el("div", { class: "band" }, "A build takes a few minutes. Go on with the rest meanwhile. The tool shows up on Home when it's done."),
      said,
      el("div", { class: "foot" }, el("span", { class: "small faint grow" }, "You write it in the box beside this screen. Send starts the build."), open),
    ];
  },

  sent: () => [
    stepsBar({ screen: "describe" }),
    el("h1", {}, "It's building"),
    el("p", { class: "lede" }, "A build takes a few minutes. Follow it in the box beside this screen; the tool shows up on Home when it's done."),
    el("div", { class: "foot" }, el("button", { class: "btn primary", onclick: () => go({ screen: "agents" }) }, "Next: your agents")),
  ],

  // What an agent does with Hewn, on a tool like the one just made.
  agents: () => {
    const connected = setup.agents === true;
    return [
      stepsBar(progress.path === "build" ? { screen: "sent" } : { path: null, screen: "start" }),
      el("h1", {}, "Let your agents use it"),
      el("p", { class: "lede" }, "An agent is an AI assistant you already use. Connected to Hewn, it uses your tools for you, in plain words."),
      el(
        "div",
        // A terminal's lines, quoted: no glyph there. The terminal as the docs' diagrams draw it (docs/images/diagrams: .sb-log).
        { class: "term", "aria-label": "An example", "data-bare-name": "" },
        el("div", { class: "term-bar" }, el("span", { class: "term-logo", "aria-hidden": "true" }), "Claude Code · ~/projects"),
        el("span", {}, el("span", { class: "pr" }, "> "), "what did I read this month?"),
        el("span", { class: "tool" }, "hewn · Reading List · list_books"),
        el("span", { class: "out" }, "2 finished, 1 in progress"),
        el("span", { class: "ans" }, "You finished two books this month, and you're halfway through a third."),
      ),
      el(
        "div",
        { class: "powers" },
        el("div", { class: "power" }, el("span", { class: "tag" }, "use"), el("b", {}, "Use your tools"), el("span", { class: "small muted" }, "Read, record, answer. It goes through at once, as if you did it.")),
        el("div", { class: "power" }, el("span", { class: "tag warn" }, "make"), el("b", {}, "Make and change tools"), el("span", { class: "small muted" }, "Build new ones and change yours. Each waits for your approval until you choose otherwise.")),
      ),
      // One row per agent. Get started hears only whether any agent is connected, never which: each row's Connect opens
      // Hewn's own sheet, which shows the agents on this Mac and which are connected. A hosted Hewn isn't on this Mac:
      // its one row is the agents in the cloud, which reach it as it is, with no line under their names (#491).
      el(
        "div",
        { class: "card agent-rows" },
        el("p", { class: connected ? "small ok-ink" : "small muted" }, connected ? "An agent is connected. Connect another, or go on." : "No agent is connected yet. Each one asks you to approve what it may do."),
        !hosted && el("div", { class: "agent-row" }, logo("claude", 36), el("div", { class: "col grow" }, el("span", {}, "Claude Code"), el("span", { class: "small muted" }, `On ${here()}`)), el("button", { class: "btn sm", onclick: askHewn("agent") }, "Connect…")),
        !hosted && el("div", { class: "agent-row" }, logo("openai", 36), el("div", { class: "col grow" }, el("span", {}, "Codex"), el("span", { class: "small muted" }, `On ${here()}`)), el("button", { class: "btn sm", onclick: askHewn("agent") }, "Connect…")),
        el(
          "div",
          { class: "agent-row" },
          el("div", { class: "pics" }, logo("claude", 36), logo("openai", 36)),
          el("div", { class: "col grow" }, el("span", {}, "claude.ai, ChatGPT"), !hosted && el("span", { class: "small muted" }, "In the cloud. They need Hewn reachable from outside, two screens on.")),
          hosted && el("button", { class: "btn sm", onclick: askHewn("agent") }, "Connect…"),
        ),
      ),
      el("div", { class: "foot" }, el("button", { class: "btn primary", onclick: () => go({ screen: "approve" }) }, "Next")),
    ];
  },

  // When an agent changes a tool: a style, drawn as the stops a change passes on its way live. Nothing is set here:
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
    const setUp = el("button", { class: "btn primary" }, "Set it up");
    setUp.addEventListener("click", async () => {
      // With no agent connected the approval is still set: the sheet where the owner approves the first one starts from it.
      const set = { ...answers };
      setUp.disabled = true;
      const answer = await window.hewn.allow({ area: "agents", set });
      setUp.disabled = false;
      if (answer === "done") {
        await keep(true);
        return said.replaceChildren(...setSentence());
      }
      said.replaceChildren(answer === "not-now" ? "Nothing changed. Set it up when you're ready." : "These settings can't be changed from here. Change them in Settings › AI, and each agent in Agents.");
    });
    return [
      stepsBar({ screen: "agents" }),
      el("h1", {}, "When an agent changes a tool"),
      el("p", { class: "lede" }, "What happens to a change before you see it?"),
      cards,
      // Each answer, folded: the picked style's, open to change.
      el("details", { class: "fine answers" }, el("summary", {}, "Change the answers"), questions),
      // The details, folded: the example, each style in a line, what the two builder stops are and what they cost.
      el(
        "details",
        { class: "fine" },
        el("summary", {}, "What the stops mean"),
        el("p", { class: "small muted" }, "Say you ask Claude Code: ", el("q", {}, "add a weekly chart to my Issue tracker."), " Claude Code writes the change. Then it's checked: its tests must pass and none of your data may be lost."),
        el("ul", { class: "small muted" }, ...STYLES.map((s) => el("li", {}, el("b", {}, s.name), " · ", s.line))),
        el("ul", { class: "small muted" }, el("li", {}, el("b", {}, "Code read"), " · your builder reads the change and says what it does with your data."), el("li", {}, el("b", {}, "Second look"), " · for a new tool, its screen gets a critique, then the details.")),
        el("p", { class: "small muted" }, "Each is another run of your builder: more time, more of your plan."),
      ),
      el("details", { class: "fine" }, el("summary", {}, "Set each agent on its own"), el("p", { class: "small muted" }, "Each agent follows the style you set here, unless you give it its own. Give an agent its own in ", el("a", { href: "/#/agents" }, "Agents"), ", under that agent."), !setup.agents && el("p", { class: "small muted" }, "No agent is connected yet. When one connects, its approval sheet starts from this style.")),
      said,
      el("div", { class: "foot" }, setUp, el("button", { class: "btn", onclick: () => go({ screen: nextAfter("approve") }) }, "Next")),
    ];
  },

  // Where Hewn runs and who can reach it.
  reach: () => {
    // The owner's pick stays while the screen is drawn again (after a sheet closes, the address is usually still unset).
    const pick = (v) => ((reachOwn = v), drawCards());
    const own = () => reachOwn ?? setup.publicAddress === true;
    const cards = el("div", { class: "pipes" });
    const foot = el("div", { class: "foot" });
    const drawCards = () => {
      cards.replaceChildren(
        el("button", { class: "pipe", "aria-pressed": String(!own()), onclick: () => pick(false) }, el("div", { class: "col" }, el("h4", {}, `Only ${here()}`), el("p", {}, "For now. Claude Code and Codex here work as they are.")), el("span", { class: "small muted" }, "Nothing to set up. You can add an address later in Settings.")),
        el(
          "button",
          { class: "pipe", "aria-pressed": String(own()), onclick: () => pick(true) },
          el("div", { class: "col" }, el("h4", {}, "An address of my own"), el("p", {}, setup.publicAddress ? "Hewn has one already." : "Once, with a few steps.")),
        ),
      );
      foot.replaceChildren(
        ...(own() && !(setup.publicAddress && setup.passkey) ? [el("button", { class: "btn", onclick: askHewn(setup.publicAddress ? "passkey" : "publicAddress") }, setup.publicAddress ? "Add a passkey…" : "Set it up…")] : []),
        el("button", { class: "btn primary", onclick: () => go({ screen: nextAfter("reach") }) }, "Next"),
      );
    };
    drawCards();
    return [
      stepsBar({ screen: "approve" }),
      el("h1", {}, "Reach Hewn from outside"),
      el("p", { class: "lede" }, `Hewn is on ${here()}. With an address of your own, your phone and agents in the cloud reach it too.`),
      lesson(
        node(you(), "Your phone", "Signs in with a passkey"),
        arrow(),
        node(grey("#####/#...#/#####/..#../.###.", 32), "Your address", "hewn.example.com, a domain you own", true),
        arrow(),
        node(tile(HEWN, 130, 32, 1, "brand"), `Hewn on ${here()}`, "It must be awake and online"),
        arrow("←"),
        node(el("div", { class: "pics" }, logo("claude", 32), logo("openai", 32)), "claude.ai, ChatGPT", "Use your tools, as you allow"),
      ),
      cards,
      el(
        "details",
        { class: "fine" },
        el("summary", {}, "What an address takes"),
        el("ol", { class: "steps-ol small muted" }, el("li", {}, "A domain you own"), el("li", {}, `One command in a terminal on ${here()}`), el("li", {}, "A DNS record and a proxy, written out for you to copy"), el("li", {}, "A passkey on your phone")),
        el("p", { class: "small muted" }, setup.mac ? "A Mac that sleeps can't answer. A machine that stays on can: a Mac mini, a home server." : "A computer that sleeps can't answer. One that stays on can, like a home server."),
      ),
      foot,
    ];
  },

  // A copy of the data: what's in it, what isn't, and the same-disk risk.
  backups: () => [
    stepsBar({ screen: before("backups") }),
    el("h1", {}, "Keep a copy of your data"),
    el("p", { class: "lede" }, "Your tools and their data are copied to a folder every night."),
    lesson(
      node(tile(HEWN, 130, 32, 1, "brand"), "Your tools' data", `On ${here()}`),
      arrow(),
      node(grey(".###./#...#/#.#.#/#..##/.###.", 32), "Every night", "A copy: 7 daily and 4 weekly kept", true),
      arrow(),
      node(grey("###../#.###/#...#/#...#/#####", 32), "A folder you pick", "Best on another disk, or a synced folder"),
    ),
    el(
      "div",
      { class: "card" },
      setup.backupFolder
        ? el("div", { class: "col" }, el("span", {}, "Your own folder"), el("span", { class: "small ok-ink" }, "A folder of your own is chosen."))
        : el("div", { class: "col" }, el("span", {}, "The default folder, next to your data"), el("span", { class: "small warn-ink" }, "It's on the same disk as your data: if the disk dies, both are lost.")),
    ),
    el("details", { class: "fine" }, el("summary", {}, "Your keys aren't in the copy"), el("p", { class: "small muted" }, `Tokens and keys are locked with the secrets key${KEY_KEPT[setup.secretsKey] ?? `, kept on ${here()}.`} A copy restored on another machine needs that key, or you paste your tokens again.`)),
    el("div", { class: "foot" }, el("button", { class: "btn", onclick: askHewn("backupFolder") }, setup.backupFolder ? "Change the folder…" : "Pick a folder…"), el("button", { class: "btn primary", onclick: () => go({ screen: nextAfter("backups") }) }, "Next")),
  ],

  // The usage counts' question, once (#492): asked in Hewn's own dialog, which this screen only opens.
  usage: () => {
    const said = el("p", { class: "said", role: "status" });
    const answer = el("button", { class: "btn primary" }, "Answer…");
    answer.addEventListener("click", async () => {
      const result = await window.hewn.ask("usage-counts");
      if (result === "refused") return (said.textContent = "Answer it in Settings › About.");
      // Asked: answered, or not (no answer is a no). It isn't asked again.
      await go({ screen: nextAfter("usage"), done: ["usage"] });
    });
    return [
      stepsBar({ screen: before("usage") }),
      el("h1", {}, "Send anonymous usage counts?"),
      el("p", { class: "lede" }, "With your yes, anonymous usage counts go to hewn.tools once a day: how many tools, builds, agents and calls. They help guide Hewn's development."),
      el(
        "section",
        { class: "card usage-card", "aria-label": "Usage counts" },
        el("div", { class: "usage-head" }, el("span", { class: "eyebrow" }, "Usage counts"), el("span", { class: "small faint" }, "asked once")),
        el("p", {}, "Only counts are sent, not what's in your tools. They stay off until you say yes."),
        answer,
        said,
      ),
      el("div", { class: "foot" }, el("button", { class: "btn", onclick: () => go({ screen: nextAfter("usage") }) }, "Next")),
    ];
  },

  // Done: where things are now, and what's left (each step Hewn tells of), with where it's done in Hewn.
  done: () => [
    stepsBar({ screen: before("done") }),
    el("h1", {}, "Done for now"),
    el("p", { class: "lede" }, "Here's where things are. ", ownRef(), " stays on Home until you delete it."),
    el(
      "div",
      { class: "map" },
      el("div", { class: "place" }, grey("##.##/##.##/...../##.##/##.##", 28), el("b", {}, "Home"), el("span", {}, "Your tools and their widgets.")),
      el("div", { class: "place" }, grey(".#.#./#####/.#.#./#####/.#.#.", 28), el("b", {}, "Agents"), el("span", {}, "Who uses and changes your tools.")),
      el("div", { class: "place" }, grey("..#../.#.#./.#.#./#####/#####", 28), el("b", {}, "Connections"), el("span", {}, "Services your tools reach, and their secrets.")),
      el("div", { class: "place" }, grey("#.#.#/.###./##.##/.###./#.#.#", 28), el("b", {}, "Settings"), el("span", {}, hosted ? "Your passkeys and your data." : "Your builder, reach from outside, backups.")),
    ),
    el("div", { class: "eyebrow", style: "margin-bottom:6px" }, "Left for later"),
    setupList(),
    el("div", { class: "band" }, el("span", { class: "grow" }, "Try it: open one of your tools on Home, or ask your agent about it."), el("a", { class: "btn primary sm", href: "/#/" }, "Go to Home")),
  ],
};

/** The setup steps Hewn tells of (hewn.setup): each with Hewn's own sheet for it, or the page where it's answered. */
const SETUP = [
  // Not a sheet: only a terminal does it (the row shows its command).
  ["background", "Hewn runs in the background", "Keeps running when the terminal closes, and starts with your computer.", null, null],
  ["builder", "Who builds your tools", "Pick a coding agent that writes the tools you describe.", "builder"],
  ["modelKey", "A model key, for tools that think", "A model provider's key, for tools that summarise or answer.", "modelKey"],
  ["agents", "An agent connected", "Claude Code, Codex, ChatGPT or another, using your tools for you.", "agent"],
  ["publicAddress", "Reach Hewn from anywhere", "For your phone, claude.ai and ChatGPT: an address of your own.", "publicAddress"],
  ["passkey", "A passkey", "Signs you in from your phone and other devices.", "passkey"],
  ["backupFolder", "A backup folder", "A copy of your data every night, best on another disk.", "backupFolder"],
  // Not a sheet: answered in Settings › About.
  ["usageCounts", "Usage counts: your answer", "Whether anonymous usage counts are sent. Your data stays here.", null, "/#/settings/about"],
];

/** A step only a terminal does: its exact command, or nothing when it isn't one (it's done in Hewn, at its link). */
function terminalCommand(key, state) {
  if (key === "background") return "hewn service install";
  if (key === "builder" && state.builderSignIn) return state.docker ? "docker compose exec hewn hewn builder sign-in claude" : "hewn builder sign-in claude";
  return null;
}

/** How long the list keeps looking for a terminal's step to be done, while the screen shows it. */
const WATCH_MS = 10 * 60_000;

/** A command to copy, and where it runs. */
function commandBlock(command, docker) {
  const copy = el("button", { class: "ghost copy", type: "button" }, "Copy");
  copy.addEventListener("click", async () => {
    const ok = await navigator.clipboard?.writeText(command).then(() => true, () => false);
    copy.textContent = ok ? "Copied" : "Select it to copy";
    setTimeout(() => (copy.textContent = "Copy"), 2000);
  });
  return el(
    "div",
    { class: "terminal" },
    el("span", { class: "small muted" }, docker ? "Run this in a terminal, in the folder with Hewn's compose file:" : "Run this in a terminal on the machine Hewn runs on:"),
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
    if (!steps.length) return list.replaceChildren(el("li", { class: "note" }, "Hewn's setup can't be read here."));
    const skipped = progress.skipped ?? [];
    const notDone = steps.filter(([key]) => !setup[key]);
    const open = notDone.filter(([key]) => !skipped.includes(key)).map(([key, label, why, sheet, href]) => ({ key, label, why, sheet, href, command: terminalCommand(key, setup) }));
    const left = notDone.filter(([key]) => skipped.includes(key));
    // Drawn again only when something changed: a command being selected or copied stays as it is.
    const now = JSON.stringify([open, left.map(([key]) => key), setup.docker]);
    if (now !== shown) {
      shown = now;
      list.replaceChildren(
        ...open.map(({ key, label, why, sheet, href, command }) =>
          command
            ? el(
                "li",
                { class: "terminal-step", "data-step": key },
                el("span", { class: "dot", "aria-hidden": "true" }),
                el("div", { class: "col" }, el("span", {}, label), commandBlock(command, setup.docker)),
                // Hewn kept in the foreground on purpose: the owner leaves the step out of what's left.
                key === "background" && el("button", { class: "btn sm ghost", "aria-label": `Skip: ${label}`, onclick: () => skip(key, true) }, "Skip"),
              )
            : el(
                "li",
                { "data-step": key },
                el("span", { class: "dot", "aria-hidden": "true" }),
                el("div", { class: "col" }, el("span", {}, label), el("span", { class: "small muted" }, why)),
                sheet ? el("button", { class: "btn sm", "aria-label": `Set up: ${label}`, onclick: askHewn(sheet) }, "Set it up") : el("a", { class: "btn sm", href }, "Set it up"),
              ),
        ),
        ...(open.length ? [] : [el("li", { class: "note" }, left.length ? "Nothing left but what you skipped." : "Nothing left: everything Hewn asks about is set up.")]),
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
  // A service's screen carries its id ("connect-github"); one Get started doesn't connect any more goes back to the list.
  const at = progress.screen.startsWith("connect-") ? (serviceAt(progress.screen) ? "connect" : "services") : progress.screen;
  const screen = SCREENS[at] ? at : "start";
  // The first screen's three cards, the services and the styles' stops need the room.
  root.classList.toggle("wide", screen === "start" || screen === "services" || screen === "approve");
  root.replaceChildren(...SCREENS[screen]());
}

// Back on this screen (another tab, Settings, a terminal): what's set up is read again.
const again = () => document.querySelector(".left")?.refresh?.();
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
