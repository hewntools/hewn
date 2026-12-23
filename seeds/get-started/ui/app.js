// SPDX-License-Identifier: Apache-2.0
"use strict";

// Get started: one question per screen, each teaching before it asks. What it sets, it sets through Hewn's own sheets
// (hewn.ask): nothing is set or sent from here. Where the owner is stays in the tool (save_progress), so leaving and
// coming back lands on the same screen.

const root = document.getElementById("screen");
/** Every path's steps, as the blocks at the top: the first screen, the path's own, then the rest of the setup. */
const STEPS = 7;
const AT = { start: 0, builder: 1, describe: 2, sent: 2 };
let progress = { path: null, screen: "start", done: [] };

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
/** An agent's mark (its own file here, logos/), black and white on a grey tile. */
const logo = (name, size) =>
  el("span", { class: "app-icon", "aria-hidden": "true", style: `--size:${size}px;--hue:0;--s:0` }, el("span", { class: "icon-mask logo", style: `-webkit-mask-image:url(logos/${name}.svg);mask-image:url(logos/${name}.svg)` }));
const HEWN = "##..#/.#..#/.####/.#..#/.#..#";
const SERVICES = [
  [".###./#...#/#.#.#/#...#/.###.", 0, 0],
  ["....#/...##/#.##./###../.#...", 25, 1],
  ["..#../.#.#./#...#/...../.....", 235, 1],
  ["#...#/##..#/#.#.#/#..##/#...#", 0, 0],
  ["....#/..###/####./..##./..#..", 210, 1],
];
/** Pixel art in Get started's colours: a amber, b teal, . faint. */
const px = (rows) => el("div", { class: "px", "aria-hidden": "true" }, [...rows.replaceAll("/", "")].map((c) => el("i", { class: c === "." ? "o" : c === "b" ? "b" : "" })));

// ---------- parts of a screen ----------

const node = (pic, lbl, sub, hl) => el("div", { class: hl ? "node hl" : "node" }, pic, el("div", { class: "col" }, el("span", { class: "lbl" }, lbl), el("span", { class: "sub" }, sub)));
const arrow = (a = "→") => el("span", { class: "arrow", "aria-hidden": "true" }, a);
const lesson = (...parts) => el("div", { class: "lesson" }, parts);
const you = () => el("span", { class: "you", "aria-hidden": "true" }, "you");

/** Back, the steps as blocks, and Later (Home). */
function stepsBar(back) {
  const at = AT[progress.screen] ?? 0;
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
        "a",
        { class: "door", href: "/#/new/tools", onclick: () => save({ path: "ready", screen: "start" }) },
        el("div", { class: "art" }, px("bb.aa/bb.aa/...../aa.bb/aa.bb")),
        el("div", {}, el("h3", {}, "Start with something ready"), el("p", {}, "One of the Official Tools: habits, a reading list, plants. You have it in a moment.")),
        el("div", { class: "meta" }, "You'll have: a tool in use, right away"),
      ),
      el(
        "button",
        { class: "door", onclick: () => go({ path: "build", screen: "builder" }) },
        el("div", { class: "art" }, px("....a/...aa/..aab/.aabb/aabbb")),
        el("div", {}, el("h3", {}, "Build something"), el("p", {}, "Describe a tool in a sentence. A coding agent writes it for you.")),
        el("div", { class: "meta" }, "You'll have: the tool you described"),
      ),
      el(
        "a",
        { class: "door", href: "/#/connections", onclick: () => save({ path: "connect", screen: "start" }) },
        el("div", { class: "art" }, el("div", { class: "logos" }, SERVICES.map(([g, h, s]) => tile(g, h, 30, s)))),
        el("div", {}, el("h3", {}, "Connect something you already use"), el("p", {}, "Your GitHub, Todoist, Garmin, Notion or Telegram, with your own data in a tool of yours.")),
        el("div", { class: "meta" }, "You'll have: your own data on a screen"),
      ),
    ),
  ],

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
      stepsBar({ screen: "builder" }),
      el("h1", {}, "Describe a tool"),
      el("p", { class: "lede" }, "Say what you want to keep track of. The builder asks if something is unclear, then writes it."),
      hints,
      el("div", { class: "tries" }, el("span", { class: "small muted" }, "Or try one:"), chips),
      el("div", { class: "band" }, "A build takes a few minutes. Go on with the rest meanwhile. The tool shows up on Home when it's done."),
      said,
      el("div", { class: "foot" }, el("span", { class: "small faint grow" }, "You write it in Hewn's box, beside this screen. Send starts the build."), open),
    ];
  },

  sent: () => [
    stepsBar({ screen: "describe" }),
    el("h1", {}, "It's building"),
    el("p", { class: "lede" }, "A build takes a few minutes. Follow it in the box beside this screen; the tool shows up on Home when it's done."),
    el("div", { class: "foot" }, el("button", { class: "btn", onclick: () => go({ path: null, screen: "start" }) }, "Back to the start"), el("a", { class: "btn primary", href: "/#/" }, "Go to Home")),
  ],
};

function draw() {
  const screen = SCREENS[progress.screen] ? progress.screen : "start";
  root.classList.toggle("wide", screen === "start");
  root.replaceChildren(...SCREENS[screen]());
}

(async () => {
  const r = await call("get_progress");
  if (r.result) progress = r.result;
  draw();
})();
