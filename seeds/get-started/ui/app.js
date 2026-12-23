// SPDX-License-Identifier: Apache-2.0
"use strict";

// Get started: one question per screen, each teaching before it asks. What it sets, it sets through Hewn's own sheets
// (hewn.ask): nothing is set or sent from here. Where the owner is stays in the tool (save_progress), so leaving and
// coming back lands on the same screen.

const root = document.getElementById("screen");
const PATHS = { build: ["builder", "describe", "sent"] };
let progress = { path: null, screen: "start", done: [], skipped: [], style: null };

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

/**
 * Set up, in three areas, each skippable. A step opens Hewn's own sheet over this screen (hewn.ask) and is done when
 * Hewn says so: Get started never sees an address, a key or a folder. A step with nothing to do on this Hewn is left out.
 */
const AREAS = [
  { id: "builds", title: "Who builds and thinks", steps: [["builder", "Who builds your tools", "builder"], ["modelKey", "A model key, for tools that think", "modelKey"], ["agents", "An agent connected", "agent"]] },
  { id: "reach", title: "Reachable from outside", steps: [["publicAddress", "Reach Hewn from anywhere", "publicAddress"], ["passkey", "A passkey", "passkey"]] },
  { id: "data", title: "How data is kept", steps: [["backupFolder", "A backup folder", "backupFolder"]] },
];
/**
 * How agents work: a style is a starting point, each of its answers open to change here, where nothing is set. Set it up
 * asks Hewn (hewn.allow): Hewn's own confirm lists the changes, and only its Allow sets them. The styles' names, lines and
 * how many there are: placeholders, until the owner names them.
 */
const STYLES = [
  { id: "look-first", name: "Look first", line: "You see every change before it's live.", set: { approvalMode: "wait", codeReading: "always", secondLook: "both" } },
  { id: "balanced", name: "Balanced", line: "Changes go live after the checks. New access still waits for you.", set: { approvalMode: "live", codeReading: "always", secondLook: "both" } },
  { id: "hands-off", name: "Hands-off", line: "Changes make the fewest stops. Code is read only when you ask.", set: { approvalMode: "live", codeReading: "asked", secondLook: "off" } },
];
/** Each question, its answers in Hewn's words (the same as Settings and Agents). */
const QUESTIONS = [
  { key: "approvalMode", title: "Before a change goes live", answers: [["wait", "Checking required", "You approve each change after the checks."], ["live", "Full auto", "Each change goes live after the checks."]] },
  { key: "codeReading", title: "Reading code", answers: [["always", "Every time", "Your builder reads each change and says what it does with your data."], ["asked", "When I ask", "The code is read only when you ask."]] },
  { key: "secondLook", title: "Second look for new tools", answers: [["both", "Critique and craft", "The screen gets a critique, then the details."], ["critique", "Critique only", "The screen gets a critique, without the details."], ["off", "Off", "New tools get no second look."]] },
];
const AGENTS_AREA = { id: "agents", title: "How agents work", label: "When an agent changes a tool" };

/** Not a sheet: answered in Settings › About. */
const USAGE = ["usageCounts", "Usage counts: your answer", "/#/settings/about"];

/** Set up: what's done and what's open, read again whenever this screen is shown again. */
function setupList() {
  const list = el("div", { class: "setup-areas", "aria-label": "Set up", role: "list" });
  const fill = async () => {
    const state = await window.hewn.setup();
    if (state === "refused") return list.replaceChildren(el("p", { class: "setup-row note" }, "Hewn's setup can't be read here."));
    const row = ([key, label], action, done = state[key]) =>
      el("li", { class: done ? "setup-row done" : "setup-row" }, el("span", { class: "mark", "aria-hidden": "true" }, done ? "✓" : ""), el("span", { class: "label" }, label), done ? el("span", { class: "done-word" }, "Done") : action);
    const ask = (sheet, label) =>
      el("button", {
        class: "set-up",
        "aria-label": `Set up: ${label}`,
        onclick: async (e) => {
          const b = e.currentTarget;
          b.disabled = true;
          await window.hewn.ask(sheet);
          b.disabled = false;
          fill();
        },
      }, "Set up");
    const skip = async (area, skipped) => {
      const r = await call("skip_area", { area, skipped });
      if (r.result) progress = r.result;
      fill();
    };
    const areas = AREAS.map((a) => ({ ...a, steps: a.steps.filter(([key]) => key in state) })).filter((a) => a.steps.length);
    // How agents work: done once Hewn's Allow set a style's answers; its row opens the screen where they're answered.
    const agentsArea = () => {
      const done = !!progress.style?.set;
      const skipped = !done && (progress.skipped ?? []).includes(AGENTS_AREA.id);
      const open = el("button", { class: "set-up", "aria-label": `Set up: ${AGENTS_AREA.label}`, onclick: () => go({ screen: "agents" }) }, "Set up");
      return el(
        "section",
        { class: skipped ? "setup-area skipped" : "setup-area", role: "listitem", "aria-label": AGENTS_AREA.title },
        el("div", { class: "area-head" }, el("h3", {}, AGENTS_AREA.title), skipped ? el("span", { class: "done-word" }, "Skipped") : null, done ? null : el("button", { class: "ghost sm", onclick: () => skip(AGENTS_AREA.id, !skipped) }, skipped ? "Undo" : "Skip")),
        skipped ? null : el("ul", { class: "setup-list" }, row([AGENTS_AREA.id, AGENTS_AREA.label], open, done)),
      );
    };
    list.replaceChildren(
      ...(areas.some((a) => a.id === "builds") ? areas.flatMap((a) => (a.id === "builds" ? [a, AGENTS_AREA] : [a])) : [AGENTS_AREA, ...areas]).map((a) => {
        if (a === AGENTS_AREA) return agentsArea();
        const allDone = a.steps.every(([key]) => state[key]);
        const skipped = !allDone && (progress.skipped ?? []).includes(a.id);
        return el(
          "section",
          { class: skipped ? "setup-area skipped" : "setup-area", role: "listitem", "aria-label": a.title },
          el("div", { class: "area-head" }, el("h3", {}, a.title), skipped ? el("span", { class: "done-word" }, "Skipped") : null, allDone ? null : el("button", { class: "ghost sm", onclick: () => skip(a.id, !skipped) }, skipped ? "Undo" : "Skip")),
          skipped ? null : el("ul", { class: "setup-list" }, a.steps.map(([key, label, sheet]) => row([key, label], ask(sheet, label)))),
        );
      }),
      USAGE[0] in state ? el("ul", { class: "setup-list single" }, row(USAGE, el("a", { href: USAGE[2] }, "Set up ›"))) : null,
    );
  };
  fill();
  list.refresh = fill;
  return list;
}

/** The stops a change passes on its way live, under these answers. */
function stopsOf(set) {
  const stops = [["Writes", ""], ["Checks", ""], ["Code read", set.codeReading === "always" ? "" : "off"], ["Second look", set.secondLook === "off" ? "off" : ""], ["You approve", set.approvalMode === "wait" ? "you" : "off"], ["Live", "live"]];
  return stops.flatMap(([t, c], i) => [i ? el("span", { class: "ar" }, "→") : null, el("span", { class: `stop ${c}`.trim() }, t)]);
}

/** After Allow: what happens now, and where it changes later. */
function done() {
  return ["These are set. Change them later in ", el("a", { href: "/#/settings/ai" }, "Settings › AI"), ", and each agent in ", el("a", { href: "/#/agents" }, "Agents"), "."];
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

  agents: () => {
    const kept = progress.style;
    let style = STYLES.find((s) => s.id === kept?.style) ?? STYLES[0];
    const answers = kept ? { approvalMode: kept.approvalMode, codeReading: kept.codeReading, secondLook: kept.secondLook } : { ...style.set };
    const keep = (set = false) => call("save_style", { style: style.id, ...answers, set }).then((r) => r.result && (progress = r.result));
    const said = el("p", { class: "said", role: "status" }, kept?.set ? done() : "");
    const cards = el("div", { class: "pipes", role: "group", "aria-label": "Styles" });
    const questions = el("div", { class: "questions" });
    const drawCards = () =>
      cards.replaceChildren(
        ...STYLES.map((s) =>
          el(
            "button",
            { class: "pipe", "aria-pressed": String(s === style), onclick: () => ((style = s), Object.assign(answers, s.set), drawCards(), drawQuestions(), keep()) },
            el("span", { class: "pipe-name" }, el("b", {}, s.name), el("span", {}, s.line)),
            el("span", { class: "stops", "aria-hidden": "true" }, stopsOf(s.set)),
          ),
        ),
      );
    let agents = true;
    const drawQuestions = () =>
      questions.replaceChildren(
        ...QUESTIONS.map((q) =>
          q.key === "approvalMode" && !agents
            ? el("div", { class: "question" }, el("h3", {}, q.title), el("p", { class: "note" }, "No agent is connected yet. When one connects, you choose for it there."))
            : el(
                "fieldset",
                { class: "question" },
                el("legend", {}, q.title),
                q.answers.map(([v, name, sub]) =>
                  el("label", { class: "answer" }, el("input", { type: "radio", name: q.key, value: v, checked: answers[q.key] === v, onchange: () => ((answers[q.key] = v), keep()) }), el("span", {}, el("b", {}, name), el("span", {}, sub))),
                ),
              ),
        ),
      );
    drawCards();
    drawQuestions();
    // Whether an agent is connected (yes or no, as Set up reads it): with none, there's no approval to set yet.
    window.hewn.setup().then((s) => {
      agents = s === "refused" || !!s.agents;
      drawQuestions();
    });
    const setUp = el("button", { class: "primary" }, "Set it up");
    const note = el("span", { class: "note" }, "Nothing changes until you allow it.");
    setUp.addEventListener("click", async () => {
      const set = { ...answers };
      if (!agents) delete set.approvalMode;
      setUp.disabled = true;
      const answer = await window.hewn.allow({ area: "agents", set });
      setUp.disabled = false;
      if (answer === "done") {
        await keep(true);
        // Set: "Nothing changes until you allow it" would contradict the sentence that says they are.
        note.hidden = true;
        return said.replaceChildren(...done());
      }
      said.replaceChildren(answer === "not-now" ? "Nothing changed. Set it up when you're ready." : "These settings can't be changed from here. Change them in Settings › AI, and each agent in Agents.");
    });
    const later = el("button", { class: "ghost", onclick: async () => (kept?.set || (await call("skip_area", { area: "agents", skipped: true }).then((r) => r.result && (progress = r.result))), go({ screen: "start" })) }, "Later");
    return [
      el("div", { class: "top" }, el("button", { class: "ghost", onclick: () => go({ screen: "start" }) }, "‹ Back"), el("span"), later),
      el("h1", {}, "When an agent changes a tool"),
      el("p", { class: "scenario" }, "Say you ask Claude Code: ", el("q", {}, "add a weekly chart to my Issue tracker."), " Claude Code writes the change. Then the change is checked: its tests must pass and none of your data may be lost. What else happens before you see it?"),
      cards,
      el("div", { class: "legend" }, el("span", {}, el("b", {}, "Code read"), " · your builder reads the change and says what it does with your data"), el("span", {}, el("b", {}, "Second look"), " · for a new tool, its screen gets a critique, then the details"), el("span", {}, "Each is another run of your builder: more time, more of your plan.")),
      el("h2", {}, "Your answers"),
      questions,
      said,
      el("div", { class: "foot" }, note, setUp),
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
document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && document.querySelector(".setup-areas")?.refresh?.());
addEventListener("focus", () => document.querySelector(".setup-areas")?.refresh?.());

(async () => {
  const r = await call("get_progress");
  if (r.result) progress = r.result;
  draw();
})();
