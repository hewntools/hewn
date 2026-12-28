// SPDX-License-Identifier: Apache-2.0
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const BY = { you: "you", schedule: "a schedule", agent: "an agent", tool: "another app" };
  /** What started a brief that wasn't sent, as a quiet word before "Not sent". One you sent needs none. */
  const TRIGGER = { schedule: "Scheduled", agent: "From an agent", tool: "From another app" };
  // A time as the owner's Dates language writes one (Settings, else the browser's): "00:31" on a 24-hour clock, "12:31 AM" on a 12-hour one.
  const H24 = /^h2[34]$/.test(new Intl.DateTimeFormat(globalThis.hewn?.locale, { hour: "numeric" }).resolvedOptions().hourCycle ?? "");
  const fmtWhen = new Intl.DateTimeFormat(globalThis.hewn?.locale, { weekday: "short", day: "numeric", month: "short", hour: H24 ? "2-digit" : "numeric", minute: "2-digit", timeZone: globalThis.hewn?.timeZone });
  // "Mon 28 Dec" and "08:12", for when the last brief went.
  const fmtDate = new Intl.DateTimeFormat(globalThis.hewn?.locale, { weekday: "short", day: "numeric", month: "short", timeZone: globalThis.hewn?.timeZone });
  const fmtTime = new Intl.DateTimeFormat(globalThis.hewn?.locale, { hour: H24 ? "2-digit" : "numeric", minute: "2-digit", timeZone: globalThis.hewn?.timeZone });
  const fmtDay = new Intl.DateTimeFormat(globalThis.hewn?.locale, { weekday: "long", day: "numeric", month: "long" });

  const state = { preview: null, sent: [], busy: false };

  /** One plain line for each action that failed. The load lines sit beside a Try again button, and a send that failed shows why beside the brief. */
  const SAID = {
    preview: "Today's brief couldn't be loaded.",
    list_sent: "The sent briefs couldn't be loaded.",
    set_line: "The line couldn't be changed.",
    send_brief: "The brief wasn't sent.",
  };

  async function call(operation, input) {
    try {
      const out = await hewn.call(operation, input);
      if (!out || out.error) {
        // The platform's own words (an operation and a raw error) are for the log; the page says one plain line.
        console.warn(operation, out && out.message);
        return { error: SAID[operation] ?? "That didn't work." };
      }
      return { result: out.result };
    } catch {
      return { error: "Couldn't connect." };
    }
  }

  function toast(text) {
    const t = document.createElement("div");
    t.className = "toast";
    t.setAttribute("role", "status");
    t.textContent = text;
    $("toasts").append(t);
    setTimeout(() => t.remove(), 4500);
  }

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  async function load() {
    const [p, s] = await Promise.all([call("preview", {}), call("list_sent", {})]);
    const err = p.error || s.error;
    $("load-error").hidden = !err;
    if (err) {
      $("load-error-text").textContent = err;
      return;
    }
    state.preview = p.result;
    state.sent = s.result.sent;
    render();
  }

  /**
   * A row of the message's Telegram HTML, as Telegram shows it. DOMParser reads it in a document of its own, where
   * nothing runs, and only its words, bold, italics and web links are made again here, with textContent. Nothing
   * goes into the page as HTML.
   */
  function formatted(html) {
    const out = [];
    const walk = (node, into) => {
      for (const n of node.childNodes) {
        if (n.nodeType === Node.TEXT_NODE) {
          into.push(document.createTextNode(n.textContent));
          continue;
        }
        if (n.nodeType !== Node.ELEMENT_NODE) continue;
        const tag = n.tagName.toLowerCase();
        const href = tag === "a" ? n.getAttribute("href") || "" : "";
        const e = tag === "b" || tag === "i" ? el(tag) : /^https?:\/\//i.test(href) ? el("a") : null;
        if (e && tag === "a") {
          e.href = href;
          e.target = "_blank";
          e.rel = "noopener noreferrer";
        }
        const kids = [];
        walk(n, kids);
        if (e) {
          e.append(...kids);
          into.push(e);
        } else into.push(...kids);
      }
    };
    walk(new DOMParser().parseFromString(html, "text/html").body, out);
    return out;
  }

  // ---------- The brief, as a message on the dawn band ----------
  function renderBubble() {
    const p = state.preview;
    $("dawn-sub").textContent = fmtDay.format(new Date(`${p.date}T12:00:00`));
    const b = $("bubble");
    b.replaceChildren();
    // The message's first line ("Your brief for …") is Telegram's: here the day is on the band above. Its rows are
    // an app's name (bold), a line ("• "), a note (italics) or the blank row between two apps.
    const [, , ...rest] = p.html.split("\n");
    const list = el("ul", "bubble-lines");
    for (const r of rest) {
      if (!r) continue;
      const li = el("li", r.startsWith("• ") ? "" : r.startsWith("<b>") ? "title" : "quiet");
      li.append(...formatted(r.replace(/^• /, "")));
      list.append(li);
    }
    b.append(list);
    const tried = state.sent[0];
    $("last-failed").hidden = !(tried && tried.error);
    // The kept reason is one plain line that says what to do (#653).
    if (tried && tried.error) sayNamed($("last-failed-text"), `The brief of ${fmtWhen.format(new Date(tried.at))} wasn't sent${tried.because || "."}`);
    // Beside Send now: when the last brief went, and to whom, so a send that's done shows it went.
    const last = state.sent.find((s) => !s.error);
    $("where").textContent = last ? `Last sent to ${last.to || "your own chat"} on Telegram on ${fmtDate.format(new Date(last.at))} at ${fmtTime.format(new Date(last.at))}.` : "Goes to your own chat on Telegram.";
    $("send").disabled = state.busy;
  }

  // ---------- What goes in ----------
  // Tools that were in Hewn before 0.5, when brief_lines@1 came: one of those may be too old to give lines.
  const BEFORE_05 = new Set(["habits"]);
  /**
   * The tools that gave no lines, as one group with one line: each is not installed, not allowed yet, too old (from
   * before Hewn 0.5), or its brief_lines@1 failed. Daily Brief can't tell which; the line names what the owner can do
   * about the likely ones, once for all of them.
   */
  function noLinesGroup(tools) {
    const box = el("div", "group");
    const head = el("h3", "group-name");
    // Each name with the comma after it, so a line breaks between names and never before a comma.
    tools.forEach((tool, i) => {
      const name = el("span", "group-name-one");
      name.append(nameOf(tool), i < tools.length - 2 ? "," : "");
      head.append(...(i === 0 ? [] : [i === tools.length - 1 ? " and " : " "]), name);
    });
    const one = tools.length === 1;
    const old = tools.some((t) => BEFORE_05.has(t.id));
    const p = el("p", "group-none");
    // One way on, in order: have a version that gives lines (install it, or update one from before 0.5), then allow it in
    // this app's Info (••• › Info). The heading above names the apps, so "these apps" is right under them.
    const shelf = el("a", "", "Official Apps");
    shelf.href = "/#/new/tools";
    p.append(`${old ? "Install or update" : "Install"} ${one ? "this app" : "these apps"} from `, shelf, `, then allow ${one ? "it" : "each"} in `, el("b", "", "Info › Allowed to"), ".");
    box.append(head, p);
    return box;
  }
  // The apps that give lines, each named with its own glyph and hue (its icon.svg and manifest), as Hewn names one.
  const HABITS = { glyph: "....#/...##/#.##./###../.#...", hue: 296 };
  const ISSUE_TRACKER = { glyph: "####./###../####./#..../#....", hue: 205 };
  const TODOIST_TODAY = { glyph: ".#.#./#####/#...#/#.#.#/#####", hue: 0 };
  const GARMIN_TREND = { glyph: "....#/...#./.#.#./#.#../#####", hue: 274 };
  const NOTION_BACKLOG = { glyph: "##.##/##.#./...../#.###/..##.", hue: 64 };
  const TELEGRAM = { glyph: "....#/..##./###../.#.#./..#..", hue: 237 };
  /**
   * A kept reason's line in `el`: "Telegram" drawn with its glyph, which takes the place of a notice's own square, and
   * "Connections" a link to the Telegram connection's page in Hewn. It takes the app's own plain lines only (the
   * server keeps no other), so no other "Telegram" or "Connections" gets drawn or linked.
   */
  function sayNamed(el, line) {
    const named = line.includes("Telegram") && !!window.hewnCapRef;
    el.closest(".notice")?.classList.toggle("named", named);
    el.replaceChildren(
      ...line.split(/(Telegram|Connections)/).map((part) => {
        if (part === "Telegram" && named) return window.hewnCapRef("Telegram", TELEGRAM);
        if (part !== "Connections") return part;
        const a = document.createElement("a");
        a.href = "/#/c/telegram";
        a.textContent = "Connections";
        return a;
      }),
    );
  }
  const REF = {
    habits: () => window.hewnCapRef("Habits", HABITS),
    "issue-tracker": () => window.hewnCapRef("Issue Tracker", ISSUE_TRACKER),
    "todoist-today": () => window.hewnCapRef("Todoist Today", TODOIST_TODAY),
    "garmin-trend": () => window.hewnCapRef("Garmin Trend", GARMIN_TREND),
    "notion-backlog": () => window.hewnCapRef("Notion Backlog", NOTION_BACKLOG),
  };
  const nameOf = (tool) => (REF[tool.id] && window.hewnCapRef ? REF[tool.id]() : tool.name);
  function renderGroups() {
    const g = $("groups");
    g.replaceChildren();
    const none = [];
    for (const tool of state.preview.tools) {
      const lines = state.preview.lines.filter((l) => l.tool === tool.id);
      if (!lines.length && !tool.answered) {
        none.push(tool);
        continue;
      }
      const box = el("div", "group");
      const head = el("h3", "group-name");
      head.append(nameOf(tool));
      box.append(head);
      if (!lines.length) box.append(el("p", "group-none", "Nothing today."));
      for (const l of lines) {
        const row = el("label", `line${l.on ? "" : " off"}`);
        const txt = el("span", "line-txt");
        txt.append(el("span", "line-label", l.label), el("span", "line-text", l.text));
        const sw = el("input", "switch");
        sw.type = "checkbox";
        sw.checked = l.on;
        sw.setAttribute("role", "switch");
        sw.setAttribute("aria-label", `${l.label}, from ${tool.name}`);
        sw.addEventListener("change", () => setLine(l, sw.checked, sw));
        row.append(txt, sw);
        box.append(row);
      }
      g.append(box);
    }
    if (none.length) g.append(noLinesGroup(none));
  }

  async function setLine(line, on, sw) {
    sw.disabled = true;
    const r = await call("set_line", { tool: line.tool, line: line.id, on });
    sw.disabled = false;
    if (r.error) {
      sw.checked = !on;
      toast(r.error);
      return;
    }
    const p = await call("preview", {});
    if (p.result) state.preview = p.result;
    render();
  }

  // ---------- Sent ----------
  /** Whether a schedule has sent a brief (or tried to): then the Schedule section has nothing left to say. */
  function scheduledOnce(sent) {
    return sent.some((s) => s.by === "schedule");
  }

  function renderSent() {
    $("morning").hidden = scheduledOnce(state.sent);
    const list = $("sent");
    list.replaceChildren();
    $("sent-none").hidden = state.sent.length > 0;
    for (const s of state.sent) {
      const li = el("li", s.error ? "failed" : "");
      const d = el("details");
      const sum = el("summary");
      sum.append(el("span", "sent-when", fmtWhen.format(new Date(s.at))));
      // Not sent: what started it as a quiet word, then "Not sent" in red (#653).
      const meta = el("span", "sent-meta", s.error ? (TRIGGER[s.by] ? `${TRIGGER[s.by]} ` : "") : `${plural(s.lines, "line")}, by ${BY[s.by] || s.by}`);
      if (s.error) meta.append(el("span", "sent-not", "Not sent"));
      sum.append(meta);
      d.append(sum);
      if (s.error) {
        const why = el("p", "sent-why");
        sayNamed(why, s.error);
        d.append(why);
      }
      else if (s.to) d.append(el("p", "sent-to", `To ${s.to}`));
      d.append(el("pre", "sent-text", s.text.replace(/^Your brief for [^\n]*\n\n?/, "")));
      li.append(d);
      list.append(li);
    }
  }

  function render() {
    if (!state.preview) return;
    renderBubble();
    renderGroups();
    renderSent();
  }

  $("send").addEventListener("click", async () => {
    if (state.busy) return;
    state.busy = true;
    $("send").disabled = true;
    $("send").textContent = "Sending…";
    const r = await call("send_brief", {});
    state.busy = false;
    $("send").textContent = "Send now";
    if (r.error) toast(r.error);
    else toast(`Sent to ${r.result.to}.`);
    await load();
    $("send").disabled = false;
  });
  // Lines from your other apps: Change on Daily Brief, with the ask in its box. Hewn only puts it there (hewn.change):
  // the owner's own Send sends it.
  const SUGGEST = "Suggest lines to include in the brief based on my other apps.";
  // Only where Change can open with it (Daily Brief as shipped): a changed copy has no band, rather than a button that can't.
  hewn.canChange?.().then((ok) => ($("suggest-band").hidden = !ok));
  // Refused (the app changed since, or the click didn't reach Hewn): the band goes, rather than a button that can't.
  $("suggest").addEventListener("click", () => hewn.change(SUGGEST).then((r) => r === "refused" && ($("suggest-band").hidden = true)));
  $("retry").addEventListener("click", load);
  load();
})();
