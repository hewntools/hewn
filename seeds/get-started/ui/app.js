// SPDX-License-Identifier: Apache-2.0
"use strict";

// Get started: one question per screen, each teaching before it asks. What it sets, it sets through Hewn's own sheets
// (hewn.ask): nothing is set or sent from here. Where the owner is stays in the tool (save_progress), so leaving and
// coming back lands on the same screen.

const root = document.getElementById("screen");
const PATHS = { build: ["builder", "describe", "sent"] };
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

const node = (title, sub, hl) => el("div", { class: hl ? "node hl" : "node" }, el("b", {}, title), el("span", {}, sub));
const arrow = (a = "→") => el("span", { class: "arrow", "aria-hidden": "true" }, a);
const lesson = (...parts) => el("div", { class: "lesson" }, parts);

/** The steps of the path taken, with Back and Later (Home). */
function stepsBar(back) {
  const steps = PATHS[progress.path] ?? [];
  const at = steps.indexOf(progress.screen);
  return el(
    "div",
    { class: "top" },
    back ? el("button", { class: "ghost", onclick: () => go(back) }, "‹ Back") : el("span"),
    el("div", { class: "prog", "aria-label": `Step ${at + 1} of ${steps.length}` }, steps.map((s, i) => el("i", { class: i < at ? "done" : i === at ? "here" : "" }))),
    el("a", { class: "ghost", href: "/#/" }, "Later"),
  );
}

/** The setup steps Hewn tells of (hewn.setup): each done or not, with where it's done in Hewn. */
const STEPS = [
  ["background", "Hewn runs in the background", null],
  ["builder", "Who builds your tools", "/#/settings/ai"],
  ["agents", "An agent connected", "/#/agents"],
  ["publicAddress", "Reach Hewn from anywhere", "/#/settings/remote"],
  ["passkey", "A passkey", "/#/settings/remote"],
  ["backupFolder", "A backup folder", "/#/settings/data"],
  ["usageCounts", "Usage counts: your answer", "/#/settings/about"],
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
  const copy = el("button", { class: "copy", type: "button" }, "Copy");
  copy.addEventListener("click", async () => {
    const ok = await navigator.clipboard?.writeText(command).then(() => true, () => false);
    copy.textContent = ok ? "Copied" : "Select it to copy";
    setTimeout(() => (copy.textContent = "Copy"), 2000);
  });
  return el(
    "div",
    { class: "terminal" },
    el("p", {}, docker ? "Run this in a terminal, in the folder with Hewn's compose file:" : "Run this in a terminal on the machine Hewn runs on:"),
    el("div", { class: "command" }, el("code", {}, command), copy),
  );
}

/** Set up: what's done and what's open, read again whenever this screen is shown again. */
function setupList() {
  const list = el("ul", { class: "setup-list", "aria-label": "Set up" });
  let shown = "";
  let timer = 0;
  let watchUntil = 0;
  const fill = async () => {
    clearTimeout(timer);
    const state = await window.hewn.setup();
    if (state === "refused") return list.replaceChildren(el("li", { class: "setup-row note" }, "Hewn's setup can't be read here."));
    const rows = STEPS.filter(([key]) => key in state).map(([key, label, href]) => ({ key, label, href, done: state[key], command: state[key] ? null : terminalCommand(key, state) }));
    // Drawn again only when something changed: a command being selected or copied stays as it is.
    const now = JSON.stringify([rows, state.docker]);
    if (now !== shown) {
      shown = now;
      list.replaceChildren(
        ...rows.map(({ key, label, href, done, command }) =>
          el(
            "li",
            { class: done ? "setup-row done" : command ? "setup-row open terminal-step" : "setup-row open", "data-step": key },
            el("span", { class: "mark", "aria-hidden": "true" }, done ? "✓" : ""),
            el("div", { class: "label" }, el("span", {}, label), command && commandBlock(command, state.docker)),
            done ? el("span", { class: "done-word" }, "Done") : !command && href && el("a", { href }, "Set up ›"),
          ),
        ),
      );
    }
    // A terminal's step is done outside this screen: look again every 3 s while one shows, for up to 10 minutes.
    if (rows.some((r) => r.command) && document.visibilityState === "visible" && Date.now() < watchUntil) timer = setTimeout(fill, 3000);
  };
  list.refresh = () => ((watchUntil = Date.now() + WATCH_MS), fill());
  list.refresh();
  return list;
}

const SCREENS = {
  start: () => [
    el("div", { class: "eyebrow" }, "Get started"),
    el("h1", {}, "Make your own tools."),
    el("p", { class: "lede" }, "Small apps whose data stays in your Hewn. You use them, and so do your AI agents."),
    lesson(node("You", "On any screen, and on your phone"), arrow(), node("Your tools", "Your data, a screen, a widget for Home", true), arrow("←"), node("Your agents", "Claude Code, ChatGPT and others read and record for you")),
    el("h2", {}, "What first?"),
    el(
      "div",
      { class: "doors" },
      el("a", { class: "door", href: "/#/new/tools", onclick: () => save({ path: "ready", screen: "start" }) }, el("span", { class: "art", "aria-hidden": "true" }, "▦"), el("h3", {}, "Start with something ready"), el("p", {}, "One of the Official Tools: habits, a reading list, plants. You have it in a moment.")),
      el("button", { class: "door", onclick: () => go({ path: "build", screen: "builder" }) }, el("span", { class: "art", "aria-hidden": "true" }, "✎"), el("h3", {}, "Build something"), el("p", {}, "Describe a tool in a sentence. A coding agent writes it for you.")),
      el("a", { class: "door", href: "/#/connections", onclick: () => save({ path: "connect", screen: "start" }) }, el("span", { class: "art", "aria-hidden": "true" }, "⇄"), el("h3", {}, "Connect something you already use"), el("p", {}, "Your GitHub, Todoist, Garmin, Notion or Telegram, with your own data in a tool of yours.")),
    ),
    el("h2", {}, "Set up"),
    setupList(),
  ],

  builder: () => {
    const chosen = progress.done.includes("builder");
    const said = el("p", { class: "said", role: "status" }, chosen ? "Your builder is chosen. You can change it here, or later in Settings." : "");
    const next = el("button", { class: "primary", disabled: !chosen, onclick: () => go({ screen: "describe" }) }, "Next: describe a tool");
    const choose = el("button", { class: chosen ? "ghost" : "primary" }, chosen ? "Choose another…" : "Choose who builds…");
    choose.addEventListener("click", async () => {
      const answer = await window.hewn.ask("builder");
      if (answer === "done") return go({ screen: "builder", done: ["builder"] });
      said.textContent = answer === "not-now" ? "Nothing changed. Choose one when you're ready." : "Hewn's list of builders is in Settings › AI.";
    });
    return [
      stepsBar({ path: null, screen: "start" }),
      el("h1", {}, "Who builds your tools?"),
      el("p", { class: "lede" }, "A builder is a coding agent, such as Claude Code or Codex. It writes the tools you describe."),
      lesson(node("You describe it", "“Track my coffee beans and how I rated each brew”"), arrow(), node("The builder writes it", "In a sandbox: it can't touch anything else", true), arrow(), node("It's checked", "Its tests, your data, the code"), arrow(), node("Your tool", "On Home")),
      el("div", { class: "card" }, el("p", { style: "margin:0 0 12px" }, "Pick one in Hewn's list. One that isn't signed in yet shows the command that signs it in."), choose, said),
      el("div", { class: "foot" }, next),
    ];
  },

  describe: () => {
    const said = el("p", { class: "said", role: "status" });
    const open = el("button", { class: "primary" }, "Describe a tool…");
    open.addEventListener("click", async () => {
      const answer = await window.hewn.ask("new");
      if (answer === "done") return go({ screen: "sent", done: ["sent"] });
      said.textContent = answer === "not-now" ? "No build started. Describe one when you're ready." : "Describe a tool from + New on Home.";
    });
    return [
      stepsBar({ screen: "builder" }),
      el("h1", {}, "Describe a tool"),
      el("p", { class: "lede" }, "Say what you want to keep track of. The builder asks if something is unclear, then writes it."),
      el(
        "div",
        { class: "hints" },
        el("div", { class: "hint" }, el("span", { class: "pill" }, "records"), el("span", {}, "what you'll put in: ", el("em", {}, "beans, the roast date, a rating"))),
        el("div", { class: "hint" }, el("span", { class: "pill" }, "shows"), el("span", {}, "what you want to see: ", el("em", {}, "the bag I'm on, the best this month"))),
        el("div", { class: "hint" }, el("span", { class: "pill" }, "asks"), el("span", {}, "what an agent could ask it: ", el("em", {}, "“which beans did I like?”"))),
      ),
      el("p", { class: "examples" }, "Or something like a reading list, a habit tracker or gift ideas."),
      said,
      el("div", { class: "foot" }, el("span", { class: "note" }, "You write it in Hewn's box, beside this screen. Send starts the build."), open),
    ];
  },

  sent: () => [
    stepsBar({ screen: "describe" }),
    el("h1", {}, "It's building"),
    el("p", { class: "lede" }, "A build takes a few minutes. Follow it in the box beside this screen; the tool shows up on Home when it's done."),
    el("div", { class: "foot" }, el("button", { class: "ghost", onclick: () => go({ path: null, screen: "start" }) }, "Back to the start"), el("a", { class: "primary", href: "/#/", style: "text-decoration:none" }, "Go to Home")),
  ],
};

function draw() {
  const make = SCREENS[progress.screen] ?? SCREENS.start;
  root.replaceChildren(...make());
}

// Back on this screen (another tab, Settings, a terminal): what's set up is read again.
document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && document.querySelector(".setup-list")?.refresh?.());
addEventListener("focus", () => document.querySelector(".setup-list")?.refresh?.());

(async () => {
  const r = await call("get_progress");
  if (r.result) progress = r.result;
  draw();
})();
