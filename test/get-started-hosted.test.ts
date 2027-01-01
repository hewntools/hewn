// SPDX-License-Identifier: AGPL-3.0-or-later
// Get started's six steps (#839), in a browser, with Hewn's answers as the web client gives them: self-hosted, and on a
// hosted Hewn only what applies there (#491; setup: `hosted`, the builder given, no address, backups or usage counts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { type Browser, findBrowser, launchBrowser, type Page, PHONE, type Screen } from "@hewntools/cli/visual.ts";
import { USER } from "@hewntools/core/auth.ts";
import { serve, setup as hostSetup } from "./helpers.ts";

const UI = join(import.meta.dirname, "..", "seeds", "get-started", "ui");
const HOSTED = { builder: true, agents: false, passkey: false, hosted: true };
const DESKTOP: Screen = { name: "desktop", width: 1280, height: 900, mobile: false, scale: 1 };
const SELF = { builder: false, agents: false, passkey: false, publicAddress: false, backupFolder: false, usageCounts: false, hosted: false };

/** Hewn's side of the screen, as the web client answers it: its own data kept here, setup as given, asks recorded. */
const stub = (setup: object, progress: object, answers: Record<string, string>) => `<script>
  window.__asked = [];
  window.__askedWith = [];
  window.__allowed = [];
  window.__calls = [];
  // Not "progress": the screen's own script has one, and classic scripts share their top-level names.
  let kept = ${JSON.stringify({ skipped: [], style: null, ...progress })};
  const answers = ${JSON.stringify(answers)};
  window.hewn = {
    call: async (op, input) => {
      window.__calls.push(op);
      // answers.progressFails: the read of where the owner is fails, as a dropped network would have it.
      if (op === "get_progress" && answers.progressFails) throw new Error("network");
      if (op === "save_progress") (window.__saved ??= []).push(input);
      // answers.slowSave: the save of Finish setup as reached lands that many ms late, as a slow network would have it.
      if (op === "save_progress" && answers.slowSave && input.done?.includes("seen-finish")) await new Promise((r) => setTimeout(r, Number(answers.slowSave)));
      if (op === "save_progress") kept = { ...kept, ...input, done: [...new Set([...(kept.done ?? []), ...(input.done ?? [])])] };
      if (op === "skip_step") kept = { ...kept, skipped: input.skipped ? [...kept.skipped, input.step] : kept.skipped.filter((x) => x !== input.step) };
      if (op === "save_style") kept = { ...kept, style: (window.__style = input) };
      return { result: kept };
    },
    // A test changes what Hewn says by setting window.__setup (a step done while the page shows).
    setup: async () => (window.__setup ?? ${JSON.stringify(setup)}),
    ask: async (sheet, opts) => (window.__asked.push(sheet), window.__askedWith.push([sheet, opts ?? null]), answers[sheet] ?? "done"),
    allow: async (ask) => (window.__allowed.push(ask), answers.allow ?? "done"),
  };
</script>`;

describe("Get started's steps, self-hosted and hosted (#839, #491)", () => {
  const binary = findBrowser();
  let server: Server;
  let base = "";
  let page: { setup: object; progress: object; answers: Record<string, string> } = { setup: HOSTED, progress: {}, answers: {} };
  let browser: Browser | undefined;
  /** What the screen sent to /api/invoke itself, outside hewn.call: nothing should be. */
  const posted: unknown[] = [];
  before(async () => {
    server = createServer((req, res) => {
      const u = (req.url ?? "/").split("?")[0];
      if (u === "/api/invoke" && req.method === "POST") {
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => (posted.push(JSON.parse(body)), res.writeHead(200, { "content-type": "application/json" }).end("{}")));
        return;
      }
      if (u === "/app.js") return res.writeHead(200, { "content-type": "text/javascript" }).end(readFileSync(join(UI, "app.js")));
      if (u !== "/") return res.writeHead(404).end();
      const html = readFileSync(join(UI, "index.html"), "utf8").replace('<script src="app.js"></script>', `${stub(page.setup, page.progress, page.answers)}<script src="app.js"></script>`);
      res.writeHead(200, { "content-type": "text/html" }).end(html);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    if (binary) browser = await launchBrowser(binary);
  });
  after(async () => {
    await browser?.close();
    await new Promise((r) => server.close(r));
  });

  const open = async (setup: object, progress: object = { path: null, screen: "start", done: [] }, answers: Record<string, string> = {}, device = PHONE, hash = ""): Promise<Page> => {
    page = { setup, progress, answers };
    const p = await browser!.page(device);
    await p.goto(base + hash, 800);
    return p;
  };
  const at = (screen: string, done: string[] = ["ready-habits"]) => ({ path: null, screen, done });
  const text = (p: Page) => p.eval<string>("document.querySelector('.main').innerText");
  const h1 = (p: Page) => p.eval<string>("document.querySelector('h1').textContent");
  const rowsIn = (p: Page, sel: string) => p.eval<string[]>(`[...document.querySelectorAll(${JSON.stringify(sel)})].map((e) => e.innerText.replace(/\\s+/g, " ").trim())`);
  const settings = (p: Page) => rowsIn(p, ".checks li");
  const click = (p: Page, sel: string, hasText: string) =>
    p.eval(`[...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => e.textContent.includes(${JSON.stringify(hasText)})).click()`);
  const settle = (ms = 400) => new Promise((r) => setTimeout(r, ms));
  const skip = !binary && "no Chromium-based browser on this machine";

  test("six steps in a checklist, ticked once gone on from (the first once an app is installed); a step left before #839 opens at the step nearest it; Back and Next walk them", { skip }, async () => {
    for (const [was, now] of [["start", "Pick your first app"], ["builder", "Pick your first app"], ["connect-github", "Pick your first app"], ["agents", "Let an agent use your apps"], ["approve", "Choose what waits for you"], ["done", "Finish setup"]]) {
      const p = await open(SELF, at(was));
      try {
        assert.equal(await h1(p), now, was);
      } finally {
        await p.close();
      }
    }
    const p = await open({ ...SELF, apps: { habits: "installed" } }, at("agent"));
    try {
      // On a phone: dots, and where the owner is in words.
      assert.equal(await p.eval<string>("document.querySelector('.side .now').textContent"), "3 of 6: Let an agent use it");
      const classes = () => p.eval<string[]>(`[...document.querySelectorAll(".side li")].map((e) => e.className)`);
      // An app installed ticks the first step; Open it, never shown, isn't ticked.
      assert.deepEqual(await classes(), ["ok", "", "here", "", "", ""]);
      await click(p, ".gsfoot button", "Next");
      await settle();
      assert.equal(await h1(p), "Change any app");
      assert.deepEqual(await classes(), ["ok", "", "ok", "here", "", ""]);
      await click(p, ".gsfoot button", "Back");
      await settle();
      assert.equal(await h1(p), "Let an agent use your apps");
      // A step in the checklist opens it.
      await p.eval(`document.querySelectorAll(".side .stepbtn")[5].click()`);
      await settle();
      assert.equal(await h1(p), "Finish setup");
      // The last step has no Next: its band has Go to Home.
      assert.deepEqual(await rowsIn(p, ".gsfoot button"), ["‹ Back"]);
    } finally {
      await p.close();
    }
  });

  test("each step's docs: under the checklist on a desktop, at the step's foot on a phone, each opening in a tab of its own", { skip }, async () => {
    const shown = (p: Page, sel: string) => p.eval<string[]>(`[...document.querySelectorAll(${JSON.stringify(sel)})].filter((e) => e.offsetParent).map((e) => e.textContent + " " + e.target + " " + e.getAttribute("href"))`);
    const desk = await open(SELF, at("waits"), {}, DESKTOP);
    try {
      assert.deepEqual(await shown(desk, ".sdocs a"), [
        "Your approval › _blank https://docs.hewn.tools/building-apps/#your-approval",
        "What the code does › _blank https://docs.hewn.tools/building-apps/#what-the-code-does",
        "The build › _blank https://docs.hewn.tools/building-apps/#the-build",
      ]);
      assert.deepEqual(await shown(desk, ".docs-phone a"), []);
      // "In the docs" in the text's colour, its links green, as a ticked step is (#981).
      const color = (sel: string, prop = "color") => desk.eval<string>(`getComputedStyle(document.querySelector(${JSON.stringify(sel)}))[${JSON.stringify(prop)}]`);
      assert.equal(await color(".sdocs .eyebrow"), await color("body"));
      assert.equal(await color(".sdocs a"), await color(".side li.ok .ck", "backgroundColor"));
      assert.notEqual(await color(".sdocs a"), await color("body"));
      // The words of this step (#981).
      assert.match(await text(desk), /With Checking required, a change waits for your approval after the checks\./);
      assert.match(await text(desk), /Your builder reads through the code of new changes and tells you what it does\./);
    } finally {
      await desk.close();
    }
    const phone = await open(SELF, at("waits"));
    try {
      assert.deepEqual(await shown(phone, ".sdocs a"), []);
      assert.equal((await shown(phone, ".docs-phone a")).length, 3);
    } finally {
      await phone.close();
    }
  });

  test("the first step shows each app as Hewn says it is, not as the screen last saw it: Installed with Open, Installing, or Install; one installed goes on to it", { skip }, async () => {
    const cards = (p: Page) => p.eval<string[]>(`[...document.querySelectorAll(".ocards li")].map((e) => e.dataset.app + ": " + e.innerText.replace(/\\s+/g, " ").trim())`);
    // Kept as done before, but Hewn says Plant Log is still on its way and Reading List isn't there.
    const p = await open({ ...SELF, apps: { habits: "installed", "plant-log": "installing" } }, at("install", ["ready-habits", "ready-reading-list"]));
    try {
      await settle();
      assert.deepEqual(await cards(p), [
        "habits: Habits Installed Keep a streak going on a few daily habits. Official Open",
        "plant-log: Plant Log See which houseplants need water today. Official Installing",
        "reading-list: Reading List Keep track of the books you're reading. Official Install",
      ]);
    } finally {
      await p.close();
    }
    // Nothing installed: Install on each, Habits' the primary one; Plant Log's installs it, and the next step is about it.
    const none = await open(SELF, at("install", []));
    try {
      assert.deepEqual(await rowsIn(none, ".ocards button.primary"), ["Install"]);
      assert.equal(await none.eval<string>(`document.querySelector(".ocards button.primary").closest("li").dataset.app`), "habits");
      await none.eval(`document.querySelector('[data-app="plant-log"] button').click()`);
      await settle();
      assert.deepEqual(await none.eval<unknown[]>("window.__askedWith"), [["install", { app: "plant-log" }]]);
      assert.equal(await h1(none), "Plant Log is ready");
    } finally {
      await none.close();
    }
  });

  test("the second step is about the app installed: its parts, its operations and Open; with none installed, Habits, with Install", { skip }, async () => {
    const p = await open({ ...SELF, apps: { "reading-list": "installed" } }, at("open", ["ready-reading-list"]));
    try {
      assert.equal(await h1(p), "Reading List is ready");
      assert.deepEqual(await rowsIn(p, ".ops li"), ["write add_book", "write set_progress", "write finish_book", "read list_books", "read get_covers"]);
      assert.match(await text(p), /Open it to note the page you're on\./);
      await click(p, ".act button", "Open");
      await settle();
      assert.deepEqual(await p.eval<unknown[]>("window.__askedWith"), [["open", { app: "reading-list" }]]);
    } finally {
      await p.close();
    }
    const none = await open(SELF, at("open", []));
    try {
      assert.equal(await h1(none), "Habits");
      assert.deepEqual(await rowsIn(none, ".act button"), ["Install Habits"]);
    } finally {
      await none.close();
    }
  });

  test("the agents step: a hosted Hewn isn't on this Mac, so only the agents in the cloud are there; the try is in the first one connected", { skip }, async () => {
    const p = await open(HOSTED, at("agent"));
    try {
      assert.deepEqual(await rowsIn(p, ".gslist li"), ["claude.ai Connect…", "ChatGPT Connect…"]);
      assert.doesNotMatch(await text(p), /On this Mac|reachable from outside|\bhost|terminal/i);
      assert.equal(await p.eval<string>("document.querySelector('h2').textContent"), "Try it in claude.ai");
      await click(p, ".gslist button", "Connect…");
      await settle();
      assert.deepEqual(await p.eval<string[]>("window.__asked"), ["agent"]);
    } finally {
      await p.close();
    }
    // Self-hosted on a Mac: Claude Code and Codex on this Mac, and the ones in the cloud, each with its Connect.
    const own = await open({ ...SELF, mac: true, apps: { "plant-log": "installed" } }, at("agent", ["ready-plant-log"]));
    try {
      assert.deepEqual(await rowsIn(own, ".gslist li"), ["Claude Code On this Mac Connect…", "Codex On this Mac Connect…", "claude.ai In the cloud, with an address of your own. Connect…", "ChatGPT In the cloud, with an address of your own. Connect…"]);
      assert.equal(await own.eval<string>("document.querySelector('h2').textContent"), "Try it in Claude Code");
      // The try is the app installed.
      assert.equal(await own.eval<string>("document.querySelector('.prompt q').textContent"), "Add a fern to Plant Log and mark it as watered");
      // It makes what it uses (Get started installs without sample data): both calls, one a line, then the end state.
      assert.match(await own.eval<string>("document.querySelector('.tm-term').innerText"), /Claude Code in your terminal[\s\S]*plant-log · add_plant@1\nplant-log · water@1[\s\S]*⎿ Fern is watered for today/);
    } finally {
      await own.close();
    }
  });

  test("the agents step on a phone: a prompt too long for one line wraps under its own first letter, not under the > (#1017)", { skip }, async () => {
    const own = await open({ ...SELF, mac: true, apps: { habits: "installed" } }, at("agent"));
    try {
      // Where each line of the drawn prompt starts, and where the > is.
      const drawn = await own.eval<{ pr: number; gt: number; lines: number[] }>(`(() => {
        const pr = document.querySelector(".tm-term .ask .pr");
        const text = pr.nextElementSibling.firstChild;
        const r = document.createRange();
        const lines = [];
        let top = null;
        for (let i = 0; i < text.length; i++) {
          r.setStart(text, i); r.setEnd(text, i + 1);
          const rect = r.getBoundingClientRect();
          if (rect.width === 0 || text.data[i] === " ") continue;
          if (top === null || rect.top > top + 2) { lines.push(Math.round(rect.left)); top = rect.top; }
        }
        // The right edge of the > itself, not of the space after it.
        r.setStart(pr.firstChild, 0); r.setEnd(pr.firstChild, 1);
        return { pr: Math.round(pr.getBoundingClientRect().left), gt: Math.round(r.getBoundingClientRect().right), lines };
      })()`);
      assert.ok(drawn.lines.length >= 2, `the prompt wraps on a phone: ${JSON.stringify(drawn)}`);
      assert.ok(drawn.lines[0] >= drawn.gt + 3, `a gap between the > and its first letter: ${JSON.stringify(drawn)}`);
      assert.deepEqual(new Set(drawn.lines).size, 1, `every line starts under its first letter: ${JSON.stringify(drawn)}`);
    } finally {
      await own.close();
    }
  });

  test("the agents step shows the agents already connected first: Connected in place of Connect…, and a row of its own for one outside the rows (F4, #837)", { skip }, async () => {
    const lead = (p: Page) => p.eval<string>("document.querySelector('h2').textContent");
    const p = await open({ ...SELF, mac: true, agents: true, connected: ["claude-code", "opencode", "claude"] }, at("agent"));
    try {
      // claude.ai and ChatGPT each have a row of their own (never "claude.ai, ChatGPT"), and OpenCode runs on this Mac.
      assert.deepEqual(await rowsIn(p, ".gslist li"), ["OpenCode On this Mac Connected", "Claude Code On this Mac Connected", "claude.ai In the cloud, with an address of your own. Connected", "Codex On this Mac Connect…", "ChatGPT In the cloud, with an address of your own. Connect…"]);
      assert.equal(await lead(p), "Try it in OpenCode");
      // No Connect is the primary one: an agent is connected.
      assert.equal(await p.eval<number>(`document.querySelectorAll(".gslist button.primary").length`), 0);
    } finally {
      await p.close();
    }
    const codex = await open({ ...SELF, mac: true, agents: true, connected: ["codex"] }, at("agent"));
    try {
      assert.deepEqual((await rowsIn(codex, ".gslist li"))[0], "Codex On this Mac Connected");
      assert.equal(await lead(codex), "Try it in Codex");
    } finally {
      await codex.close();
    }
  });

  test("a change to try only asks for the app's Change box with its words, and a refusal says so; four for each app", { skip }, async () => {
    const p = await open({ ...SELF, apps: { habits: "installed" } }, at("change"));
    try {
      assert.deepEqual(await rowsIn(p, ".prev q"), ["Add a weekly chart of my check-ins", "Let me skip a day without losing the streak", "Show the whole year as a grid", "Add a note to each check-in"]);
      await p.eval(`document.querySelectorAll(".prev button")[1].click()`);
      await settle();
      assert.deepEqual(await p.eval<unknown[]>("window.__askedWith"), [["change", { app: "habits", text: "Let me skip a day without losing the streak" }]]);
      // Nothing of its own is called: no build, no send.
      assert.deepEqual((await p.eval<string[]>("window.__calls")).filter((c) => c !== "get_progress"), []);
      // Change… in the line over the steps is the word alone: no button, no docs page (#981).
      assert.equal(await p.eval<string>("document.querySelector('.why').textContent"), "Ask your agent or press Change… on the app at any time.");
      assert.equal(await p.eval<number>("document.querySelectorAll('.why a, .why button').length"), 0);
      assert.equal(await h1(p), "Change any app");
      assert.equal(await p.eval<string>(`[...document.querySelectorAll(".node")].find((n) => n.querySelector(".lbl")?.textContent === "You ask").querySelector(".sub").textContent`), "In plain language");
    } finally {
      await p.close();
    }
    // Installed but refused: the fact alone, the app named with its glyph.
    const cant = await open({ ...SELF, apps: { habits: "installed" } }, at("change"), { change: "refused" });
    try {
      await cant.eval(`document.querySelector(".prev button").click()`);
      await settle();
      assert.equal(await cant.eval<string>("document.querySelector('.main .said').textContent"), "Habits can't take a change from here.");
      assert.ok(await cant.eval<boolean>("!!document.querySelector('.main .said > .cap-ref > .app-icon')"));
    } finally {
      await cant.close();
    }
    const refused = await open({ ...SELF, apps: {} }, at("change", []), { change: "refused" });
    try {
      await refused.eval(`document.querySelector(".prev button").click()`);
      await settle();
      // The fact, with Install beside it: Hewn's install, and the step stays.
      // The app named with its glyph (the bare-name rule), then the fact.
      assert.equal(await refused.eval<string>("[...document.querySelector('.main .said').childNodes].slice(0, 2).map((n) => n.textContent).join('')"), "Habits isn't installed.");
      assert.ok(await refused.eval<boolean>("!!document.querySelector('.main .said > .cap-ref > .app-icon')"));
      await refused.eval(`document.querySelector(".main .said button").click()`);
      await settle();
      assert.deepEqual(await refused.eval<unknown[]>("window.__askedWith.map(([s, o]) => [s, o?.app ?? null])"), [["change", "habits"], ["install", "habits"]]);
      assert.equal(await h1(refused), "Change any app");
    } finally {
      await refused.close();
    }
  });

  test("what waits for the owner: each pick asks Hewn for that one setting, and moves only once it's allowed", { skip }, async () => {
    const pressed = (p: Page) => rowsIn(p, ".seg button[aria-pressed=true]");
    const p = await open(SELF, at("waits"));
    try {
      // Get started can't read Hewn's settings: nothing is pressed until Allow set it here.
      assert.deepEqual(await pressed(p), []);
      await click(p, ".seg button", "When I ask");
      await settle();
      assert.deepEqual(await p.eval<unknown[]>("window.__allowed"), [{ area: "agents", set: { codeReading: "asked" } }]);
      assert.deepEqual(await pressed(p), ["When I ask"]);
      assert.deepEqual(await p.eval<unknown>("window.__style"), { style: "look-first", codeReading: "asked", set: true });
    } finally {
      await p.close();
    }
    const no = await open(SELF, at("waits"), { allow: "not-now" });
    try {
      await click(no, ".seg button", "Auto Mode");
      await settle();
      // Not now: as it was, with no line.
      assert.deepEqual(await pressed(no), []);
      assert.equal(await no.eval<string>("document.querySelector('.main .said').textContent"), "");
    } finally {
      await no.close();
    }
  });

  test("the widget on Home opens it at the first step not done (#next), or at Finish setup once all six are (r6)", { skip }, async () => {
    for (const [done, want] of [
      [[], "Pick your first app"],
      [["ready-habits", "seen-open"], "Let an agent use your apps"],
      [["ready-habits", "seen-open", "seen-agent", "seen-change", "seen-waits", "seen-finish"], "Finish setup"],
    ] as const) {
      const p = await open(SELF, { path: null, screen: "install", done }, {}, DESKTOP, "#next");
      try {
        await settle();
        assert.equal(await h1(p), want);
        // The step is kept, and #next is out of the address.
        assert.equal(await p.eval<string>("location.hash"), "");
        assert.ok(await p.eval<boolean>(`window.__calls.includes("save_progress")`));
      } finally {
        await p.close();
      }
    }
  });

  test("Finish setup is done once reached, by Next, the checklist or on opening there, and ticked while it shows; Go to Home is a plain link (#981)", { skip }, async () => {
    posted.length = 0;
    const done = ["ready-habits", "seen-open", "seen-agent", "seen-change"];
    const classes = (p: Page) => p.eval<string[]>(`[...document.querySelectorAll(".side li")].map((e) => e.className)`);
    const kept = (p: Page) => p.eval<string[]>("kept.done");
    for (const how of ["next", "checklist", "opened"]) {
      const p = await open(SELF, at(how === "opened" ? "finish" : "waits", done), {}, DESKTOP);
      try {
        await settle();
        if (how === "next") await click(p, ".gsfoot button", "Next");
        if (how === "checklist") await p.eval(`document.querySelectorAll(".side .stepbtn")[5].click()`);
        await settle();
        assert.equal(await h1(p), "Finish setup", how);
        assert.ok((await kept(p)).includes("seen-finish"), `${how}: saved as done`);
        assert.equal((await classes(p))[5], "ok here", `${how}: the sixth step ticked while it shows`);
        // Left with Back, it stays ticked.
        await click(p, ".gsfoot button", "Back");
        await settle();
        assert.equal((await classes(p))[5], "ok", how);
      } finally {
        await p.close();
      }
    }
    // A save that lands late (Finish setup's, made on arriving) doesn't put back the screen Back has left: the saves go one
    // after another, each with the screen shown when it goes. Without that, Finish setup's save lands last.
    const late = await open(SELF, at("finish", done), { slowSave: "3000" }, DESKTOP);
    try {
      await settle();
      await click(late, ".gsfoot button", "Back");
      await settle(3600);
      assert.equal(await h1(late), "Choose what waits for you");
      assert.equal(await late.eval<string>("kept.screen"), "waits");
      assert.ok((await kept(late)).includes("seen-finish"));
    } finally {
      await late.close();
    }
    // Go to Home only goes there: the save was made on arriving, through hewn.call (its session renewed), not with a fetch
    // of its own as the page went.
    const p = await open(SELF, at("finish", done), {}, DESKTOP);
    try {
      await settle();
      assert.equal(await p.eval<string | null>("document.querySelector('.band.fin a').getAttribute('onclick')"), null);
      await p.eval(`(() => { const a = document.querySelector(".band.fin a"); a.addEventListener("click", (e) => e.preventDefault()); a.click(); })()`);
      await settle();
      assert.deepEqual(posted, []);
    } finally {
      await p.close();
    }
  });

  test("Finish setup ends on how to delete Get started, in words and a drawing of the ••• menu, with no Delete button; Go to Home stays (r6, follow-up to #839)", { skip }, async () => {
    for (const device of [PHONE, DESKTOP]) {
      const p = await open(SELF, at("finish"), {}, device);
      try {
        await settle();
        const band = (q: string) => p.eval<string>(`(() => { const e = document.querySelector(".band.fin ${q}"); return e ? e.textContent : null; })()`);
        assert.equal(await band(".how"), "When you're done with Get started, choose ••• › Delete… at the top of this page.");
        assert.ok(await p.eval<boolean>("!!document.querySelector('.band.fin .how .cap-ref .app-icon')"), "Get started named with its glyph");
        // The drawing: the lines of the menu, Delete… last and lit, only a picture.
        assert.deepEqual(await rowsIn(p, ".dmenu .menu-icons > span, .dmenu .menu-item"), ["Open", "Change", "Info", "Activity", "Show on Home", "Manage", "Delete…"]);
        assert.ok(await p.eval<boolean>("document.querySelector('.dmenu .menu-item.danger.hov')?.textContent === 'Delete…'"));
        assert.ok(await p.eval<boolean>("(() => { const d = document.querySelector('.dmenu'); return d.inert && d.getAttribute('aria-hidden') === 'true' && !d.querySelector('button, a') && [...d.querySelectorAll('*')].every((e) => e.tabIndex < 0); })()"));
        // A phone: the sheet, with the app on top.
        assert.equal(await p.eval<string>("getComputedStyle(document.querySelector('.dmenu .menu-title')).display"), device === DESKTOP ? "none" : "flex");
        // The pointer on a desktop only.
        assert.equal(await p.eval<boolean>("getComputedStyle(document.querySelector('.dmenu .pointer')).display !== 'none'"), device === DESKTOP);
        // Go to Home, and nothing that deletes; the Home card has its one line again.
        assert.deepEqual(await rowsIn(p, ".band.fin a, .band.fin button"), ["Go to Home"]);
        assert.doesNotMatch(await p.eval<string>("document.querySelector('.map').innerText"), /delete/i);
      } finally {
        await p.close();
      }
    }
  });

  test("an app installed outside Get started ticks its first step as it loads, by a save, for the widget on Home too; a failed read of where the owner is saves nothing (follow-up to #971)", { skip }, async () => {
    // Installed from Official Apps, say: Hewn says so, and the progress has nothing yet.
    const p = await open({ ...SELF, apps: { habits: "installed" } }, at("agent", []));
    try {
      await settle();
      assert.deepEqual(await p.eval<unknown[]>("window.__saved"), [{ path: null, screen: "agent", done: ["seen-install"] }]);
      assert.equal(await p.eval<string>("document.querySelector('.side li').className"), "ok");
    } finally {
      await p.close();
    }
    // Ticked already: no second save.
    const again = await open({ ...SELF, apps: { habits: "installed" } }, at("start", ["seen-install"]));
    try {
      await settle();
      assert.equal(await again.eval<unknown>("window.__saved ?? null"), null);
    } finally {
      await again.close();
    }
    // Where the owner is couldn't be read: nothing is saved over it, though an app is installed.
    const failed = await open({ ...SELF, apps: { habits: "installed" } }, at("start", []), { progressFails: "1" });
    try {
      await settle();
      assert.equal(await failed.eval<unknown>("window.__saved ?? null"), null);
      assert.deepEqual((await failed.eval<string[]>("window.__calls")).filter((c) => c !== "get_progress"), []);
    } finally {
      await failed.close();
    }
  });

  test("the drawing of the ••• menu is the menu of an app's page in Hewn: the same lines in the same order, the same dividers, the switch, the submenu and the one that can't be undone", { skip }, async () => {
    // The real one: the web client's menu of an app's page (tool.js's •••, moreMenu), as data, from a Hewn.
    const t = hostSetup();
    const host = await serve(t.platform, t.home);
    let real: string[];
    try {
      const w = await browser!.page(DESKTOP);
      try {
        await w.goto(`http://hewn.localhost:${(host.address() as AddressInfo).port}/auth?ticket=${t.platform.createWebTicket(USER)}`, 2000);
        real = await w.eval<string[]>(`import("/app/tool-actions.js").then(({ capabilityMenu }) =>
          capabilityMenu({ id: "get-started", name: "Get started", kind: "app" }, { rename() {}, change() {}, onHome: false, setOnHome() {} }).map((it) =>
            it === "-" || it === "--" ? it
            : it.icons ? "icons: " + it.icons.map((i) => i[1]).join(", ")
            : it.sub ? it.sub + " (submenu)"
            : it[0] + ("checked" in (it[2] ?? {}) ? " (switch)" : "") + (it[2]?.danger ? " (can't be undone)" : "")))`);
      } finally {
        await w.close();
      }
    } finally {
      await new Promise((r) => host.close(r));
      t.cleanup();
    }
    // The drawing on Finish setup, read the same way from what it draws.
    const p = await open(SELF, at("finish"), {}, DESKTOP);
    try {
      await settle();
      const drawn = await p.eval<string[]>(`[...document.querySelector(".dmenu .menu").children].filter((e) => !e.matches(".menu-title")).map((e) =>
        e.matches("hr") ? (e.matches(".apart") ? "--" : "-")
        : e.matches(".menu-icons") ? "icons: " + [...e.children].map((i) => i.textContent.trim()).join(", ")
        : e.matches(".sub") ? e.textContent.trim() + " (submenu)"
        : e.textContent.trim() + (e.querySelector("input.switch") ? " (switch)" : "") + (e.matches(".danger") ? " (can't be undone)" : ""))`);
      assert.deepEqual(drawn, real);
      // What it is as data, so a change to either shows here.
      assert.deepEqual(real, ["icons: Open, Change, Info, Activity", "-", "Show on Home (switch)", "-", "Manage (submenu)", "--", "Delete… (can't be undone)"]);
    } finally {
      await p.close();
    }
  });

  test("Finish setup, hosted: no address, backups or usage counts, only the passkey; no word names a host", { skip }, async () => {
    const p = await open(HOSTED, at("finish"));
    try {
      await settle();
      assert.deepEqual(await settings(p), ["Passkey Signs you in from your phone and other devices. Add…"]);
      assert.doesNotMatch(await text(p), /\bhost|backups|usage/i);
      await click(p, ".checks button", "Add…");
      await settle();
      assert.deepEqual(await p.eval<string[]>("window.__asked"), ["passkey"]);
    } finally {
      await p.close();
    }
  });

  test("Finish setup, self-hosted: what's left in Settings, each with its sheet or page, ticked once done; the passkey only once there's an address", { skip }, async () => {
    const own = await open(SELF, at("finish"));
    try {
      await settle();
      assert.deepEqual(await settings(own), [
        "Backups Backups are on the same disk as the data. Change…",
        "Remote access The public address isn't set up yet. Set up…",
        "Send anonymous usage counts The counts help decide what to build and fix. They're sent once a day as numbers alone. What Hewn sends › Answer…",
      ]);
      // The usage counts' question is Hewn's own, and asked once: its row stays, ticked (#981).
      await click(own, ".checks button", "Answer…");
      await settle();
      assert.deepEqual(await own.eval<string[]>("window.__asked"), ["usage-counts"]);
      // Ticked, it says what was done, not the question's name: the answer itself is Hewn's, in Settings › General.
      assert.deepEqual((await settings(own)).slice(2), ["✓ Usage counts You answered the question. Go to Settings › General to see or change your answer."]);
    } finally {
      await own.close();
    }
    // Done before this visit: a step that leaves the list once done isn't shown (#981).
    const all = await open({ ...SELF, mac: true, background: true, builder: true, modelKey: true, agents: true, passkey: true, publicAddress: true, backupFolder: true, usageCounts: true }, at("finish"));
    try {
      await settle();
      assert.deepEqual(await settings(all), ["Backups Every night, keeping 7 daily and 4 weekly. Change…", "✓ Remote access A public address is set up.", "✓ Passkey A passkey is set up."]);
      assert.equal(await all.eval<string>(`document.querySelector('.place a[href="/#/connections"]').textContent`), "Connections");
    } finally {
      await all.close();
    }
  });

  test("Finish setup: a row once drawn open stays, ticked, when it's done: after Back and Next, and after a reload (#981)", { skip }, async () => {
    const open_ = { ...SELF, mac: true, background: false, builder: false, builderSignIn: true, modelKey: false, usageCounts: false, usageAsked: false };
    const done_ = { ...open_, background: true, builder: true, builderSignIn: false, modelKey: true, usageAsked: true };
    const answered = "✓ Usage counts You answered the question. Go to Settings › General to see or change your answer.";
    const p = await open(open_, at("finish"), {}, DESKTOP);
    try {
      await settle();
      assert.equal((await settings(p)).length, 6);
      // The terminal's steps and the model secret done elsewhere: Hewn says so when the page is looked at again.
      await p.eval(`window.__setup = ${JSON.stringify(done_)}; dispatchEvent(new Event("focus"))`);
      await settle();
      const ticked = ["✓ Hewn runs in the background.", "✓ Claude Code on this Mac is signed in.", "✓ A model secret is set up."];
      assert.deepEqual((await settings(p)).slice(0, 3), ticked);
      await click(p, ".gsfoot button", "Back");
      await settle();
      await click(p, ".gsfoot button", "Next");
      await settle();
      assert.deepEqual((await settings(p)).slice(0, 3), ticked);
      // Kept in Get started's own record, beside the steps.
      const kept = await p.eval<string[]>("kept.done");
      for (const k of ["open-background", "open-builder", "open-model-key", "open-usage"]) assert.ok(kept.includes(k), k);
      assert.equal((await settings(p)).at(-1), answered);
      // A reload (Hewn restarted after `hewn service install`): the same rows, ticked.
      const again = await open(done_, at("finish", kept), {}, DESKTOP);
      try {
        await settle();
        assert.deepEqual((await settings(again)).slice(0, 3), ticked);
        assert.equal((await settings(again)).at(-1), answered);
        assert.equal(await again.eval<string>(`document.querySelector('[data-step="usage"] a.kw[href="/#/settings/general"]').textContent`), "Settings › General");
      } finally {
        await again.close();
      }
    } finally {
      await p.close();
    }
  });

  test("Finish setup, where Hewn's setup can't be read (a changed copy): one line says so, and no row", { skip }, async () => {
    const changed = await open({}, at("finish"));
    try {
      await settle();
      assert.deepEqual(await settings(changed), ["The setup can't be read here."]);
    } finally {
      await changed.close();
    }
  });

  test("Finish setup: a step only a terminal does shows its fact and its exact command on top, and Skip leaves Hewn in a terminal", { skip }, async () => {
    const p = await open({ ...SELF, mac: true, background: false, builder: false, builderSignIn: true, modelKey: false }, at("finish"));
    try {
      await settle();
      const rows = await settings(p);
      assert.deepEqual(rows.slice(0, 3), [
        "Hewn stops when the terminal it runs in closes. Skip Press Ctrl-C in that terminal, then run: hewn service install Copy",
        "Claude Code on this Mac is not signed in. hewn builder sign-in claude Copy",
        "Some apps use an AI model, and those need a model secret. Set up…",
      ]);
      assert.equal(await p.eval<string>(`document.querySelector('[data-step="modelKey"] a').href`), "https://docs.hewn.tools/models/");
      await click(p, ".checks button", "Skip");
      await settle();
      assert.ok(!(await settings(p)).some((r) => r.includes("hewn service install")));
      assert.ok((await settings(p)).some((r) => r.startsWith("You skipped")));
    } finally {
      await p.close();
    }
  });

  test("an app installed from More in Official Apps: Open it, and the steps after about it, by the name Hewn gives (follow-up to #839)", { skip }, async () => {
    const apps = { habits: "installed", "idea-tracker": "installed" };
    const names = { "idea-tracker": { name: "Idea Tracker", glyph: "..#../.###./#####/.###./..#..", hue: 40, s: 1 } };
    // Hewn gives no name for it: the same steps in general words.
    const unnamed = await open({ ...SELF, apps }, at("open", ["ready-habits", "ready-idea-tracker"]));
    try {
      assert.equal(await h1(unnamed), "Your new app is ready");
      assert.ok(await unnamed.eval<boolean>(`!!document.querySelector('.act button') && document.querySelector('.act button').innerText === "Open the app"`));
    } finally {
      await unnamed.close();
    }
    const p = await open({ ...SELF, apps, names }, at("open", ["ready-habits", "ready-idea-tracker"]));
    try {
      assert.equal(await h1(p), "Idea Tracker is ready");
      // Its first step counts as done: an app is installed.
      assert.ok(await p.eval<boolean>(`!!document.querySelector('.side li.ok [aria-label="Install an app"]')`));
      // No pictures of another app, and Open is for this one.
      assert.equal(await p.eval<number>("document.querySelectorAll('.explain img').length"), 0);
      // The parts, with no pictures, as tall as their words.
      assert.ok(await p.eval<boolean>("[...document.querySelectorAll('.explain > div')].every((d) => d.getBoundingClientRect().height < 140)"));
      await click(p, ".act button", "Open Idea Tracker");
      await settle();
      assert.deepEqual(await p.eval<unknown[]>("window.__askedWith"), [["open", { app: "idea-tracker" }]]);
    } finally {
      await p.close();
    }
    const agent = await open({ ...SELF, apps, names }, at("agent", ["ready-idea-tracker"]));
    try {
      assert.match(await text(agent), /what Idea Tracker can do\./);
      assert.equal(await agent.eval<number>("document.querySelectorAll('.tm-term, .prompt').length"), 0);
    } finally {
      await agent.close();
    }
    const change = await open({ ...SELF, apps, names }, at("change", ["ready-idea-tracker"]));
    try {
      assert.match(await text(change), /Try a change to Idea Tracker/);
      assert.equal(await change.eval<number>("document.querySelectorAll('.prev').length"), 0);
      // Its Change box, opened empty: nothing typed, nothing sent.
      await click(change, ".act button", "Ask for a change…");
      await settle();
      assert.deepEqual(await change.eval<unknown[]>("window.__askedWith"), [["change", { app: "idea-tracker", text: "" }]]);
    } finally {
      await change.close();
    }
    // Deleted meanwhile: Open says so about the new app, not about the one the step is about now.
    const deleted = await open({ ...SELF, apps }, at("open", ["ready-habits", "ready-idea-tracker"]), { open: "refused" });
    try {
      await click(deleted, ".act button", "Open the app");
      await settle();
      assert.equal(await deleted.eval<string>("document.querySelector('.main .said').innerText"), "Your new app isn't installed now.");
    } finally {
      await deleted.close();
    }
    // Gone since: the steps are about one of the three again.
    const gone = await open({ ...SELF, apps: { habits: "installed" } }, at("open", ["ready-habits", "ready-idea-tracker"]));
    try {
      assert.equal(await h1(gone), "Habits is ready");
    } finally {
      await gone.close();
    }
  });

  test("the change step: its last stage is Live, once the checks pass, and every prompt on the agent step makes what it uses (follow-up to #839)", { skip }, async () => {
    const p = await open({ ...SELF, apps: { habits: "installed" } }, at("change"));
    try {
      const live = await p.eval<string>(`[...document.querySelectorAll(".node")].find((n) => n.querySelector(".lbl")?.textContent === "Live").querySelector(".sub").textContent`);
      assert.equal(live, "Once the checks pass");
      assert.doesNotMatch(await text(p), /promote/i);
    } finally {
      await p.close();
    }
    for (const [app, prompt, calls, said] of [
      ["habits", "Add a habit called Work out in Habits and check it off for today", "habits · add_habit@1\nhabits · check_in@1", "Work out is checked off for today"],
      ["reading-list", "Add Pachinko to Reading List and set it to page 120", "reading-list · add_book@1\nreading-list · set_progress@1", "Pachinko is at page 120"],
    ]) {
      const a = await open({ ...SELF, mac: true, apps: { [app]: "installed" } }, at("agent", [`ready-${app}`]));
      try {
        assert.equal(await a.eval<string>("document.querySelector('.prompt q').textContent"), prompt);
        assert.ok((await a.eval<string>("document.querySelector('.tm-term').innerText")).includes(`${calls}\n  ⎿ ${said}`));
      } finally {
        await a.close();
      }
    }
  });

  test("Install on the change step's line: Installing while it installs, then that it's installed, or the line again (follow-up to #839)", { skip }, async () => {
    for (const end of ["done", "not-now"]) {
      const p = await open({ ...SELF, apps: {} }, at("change", []), { change: "refused" });
      try {
        await p.eval(`document.querySelector(".prev button").click()`);
        await settle();
        const line = () => p.eval<string>("document.querySelector('.main .said').innerText.replace(/\\s+/g, ' ').trim()");
        assert.equal(await line(), "Habits isn't installed. Install Habits");
        // The install sheet's answer waits until let go.
        await p.eval(`(() => { const ask = window.hewn.ask; window.hewn.ask = (s, o) => (s === "install" ? new Promise((r) => (window.__end = r)) : ask(s, o)); })()`);
        await p.eval(`document.querySelector(".main .said button").click()`);
        await settle();
        assert.equal(await line(), "Installing Habits");
        assert.ok(await p.eval<boolean>("!!document.querySelector('.main .said .busy .pbar')"));
        await p.eval(`window.__end(${JSON.stringify(end)})`);
        await settle();
        assert.equal(await line(), end === "done" ? "Habits is installed." : "Habits isn't installed. Install Habits");
        // Still on the change step.
        assert.equal(await h1(p), "Change any app");
      } finally {
        await p.close();
      }
    }
  });
});
