// SPDX-License-Identifier: Apache-2.0
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const BY = { you: "you", schedule: "a schedule", agent: "an agent", tool: "another app" };
  const fmtWhen = new Intl.DateTimeFormat(globalThis.hewn?.locale, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: globalThis.hewn?.timeZone });
  const fmtDay = new Intl.DateTimeFormat(globalThis.hewn?.locale, { weekday: "long", day: "numeric", month: "long" });

  const state = { preview: null, sent: [], busy: false };

  async function call(operation, input) {
    try {
      const out = await hewn.call(operation, input);
      if (!out || out.error) return { error: (out && out.message) || "Something went wrong. Try again." };
      return { result: out.result };
    } catch {
      return { error: "Couldn't connect. Try again in a moment." };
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
    if (tried && tried.error) $("last-failed-text").textContent = `The brief of ${fmtWhen.format(new Date(tried.at))} wasn't sent: ${tried.error}`;
    const last = state.sent.find((s) => !s.error);
    $("where").textContent = last && last.to ? `To ${last.to} on Telegram` : "To your own chat on Telegram";
    $("send").disabled = state.busy;
  }

  // ---------- What goes in ----------
  // Tools that were in Hewn before 0.5, when brief_lines@1 came: one of those may be too old to give lines.
  const BEFORE_05 = new Set(["habits"]);
  /**
   * A tool that gave no lines: not installed, not allowed yet, too old (from before Hewn 0.5), or its brief_lines@1
   * failed. Daily Brief can't tell which; the line names what the owner can do about the likely ones.
   */
  function noLines(tool) {
    const p = el("p", "group-none");
    const old = BEFORE_05.has(tool.id);
    // Allowed to is in this app's Info (••• › Info), not on this page: "here" says whose, under another app's name.
    // One way on, in order: have a version that gives lines (install it, or update one from before 0.5), then allow it.
    p.append(old ? "No lines yet. Install or update it from Official Apps, then allow it here in " : "No lines yet. Install it from Official Apps, then allow it here in ", el("b", "", "Info › Allowed to"), ".");
    return p;
  }
  // The apps that give lines, each named with its own glyph and hue (its icon.svg and manifest), as Hewn names one.
  const HABITS = { glyph: "....#/...##/#.##./###../.#...", hue: 296 };
  const ISSUE_TRACKER = { glyph: "####./###../####./#..../#....", hue: 205 };
  const TODOIST_TODAY = { glyph: ".#.#./#####/#...#/#.#.#/#####", hue: 0 };
  const GARMIN_TREND = { glyph: "....#/...#./.#.#./#.#../#####", hue: 274 };
  const NOTION_BACKLOG = { glyph: "##.##/##.#./...../#.###/..##.", hue: 64 };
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
    for (const tool of state.preview.tools) {
      const lines = state.preview.lines.filter((l) => l.tool === tool.id);
      const box = el("div", "group");
      const head = el("h3", "group-name");
      head.append(nameOf(tool));
      box.append(head);
      if (!lines.length) {
        if (tool.answered) box.append(el("p", "group-none", "Nothing today."));
        else box.append(noLines(tool));
      }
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
      sum.append(el("span", "sent-meta", s.error ? `Not sent, by ${BY[s.by] || s.by}` : `${plural(s.lines, "line")}, by ${BY[s.by] || s.by}`));
      d.append(sum);
      if (s.error) d.append(el("p", "sent-why", s.error));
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
  $("retry").addEventListener("click", load);
  load();
})();
