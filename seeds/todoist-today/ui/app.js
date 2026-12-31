// SPDX-License-Identifier: Apache-2.0
(() => {
  "use strict";

  /** Words that go on after a tool's name in a button go in the name's own span, so they follow it after a space (ui.css). */
  const inName = (ref, words) => (ref.lastElementChild.append(words), ref);

  /**
   * How long ago a read went through, for the line at the foot, as Hewn says "Checked 2 min ago": minutes, hours, then
   * days up to 6, then the day with no clock time, in the owner's way of writing dates.
   */
  function readAgo(at) {
    const ms = typeof at === "number" ? at : new Date(at).getTime();
    const min = Math.round((Date.now() - ms) / 60000);
    if (min < 60) return `${Math.max(1, min)} min ago`;
    const hours = Math.round(min / 60);
    if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
    const days = Math.round(hours / 24);
    if (days <= 6) return `${days} ${days === 1 ? "day" : "days"} ago`;
    return `on ${new Intl.DateTimeFormat(globalThis.hewn?.locale, { day: "numeric", month: "short", timeZone: globalThis.hewn?.timeZone }).format(new Date(ms))}`;
  }

  const $ = (id) => document.getElementById(id);
  const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);
  const fmtWeekday = new Intl.DateTimeFormat(globalThis.hewn?.locale, { weekday: "long" });
  const fmtDate = new Intl.DateTimeFormat(globalThis.hewn?.locale, { day: "numeric", month: "long" });
  const fmtShort = new Intl.DateTimeFormat(globalThis.hewn?.locale, { day: "numeric", month: "short" });
  const CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  /** How often Todoist is read on its own: the listing's suggested schedule, hourly (a page can't read the owner's own). */
  const SCHEDULE_MS = 3600 * 1000;
  /** Read Todoist again when the screen opens on tasks read longer ago than the schedule. */
  const STALE_MS = SCHEDULE_MS;
  const RING = 2 * Math.PI * 50;

  let data = null;
  const ticking = new Set();

  // The plain lines the app keeps for a read that failed (#653): each says what happened, and the notice has the way to act.
  const ACT = ["The Todoist connection isn't set up yet.", "Todoist refused the secret."];
  /** The lines kept before 0.5.0, each with its step: read as the line that replaced it until the next read. */
  const BEFORE = { "Set up Todoist in Connections.": ACT[0], "Todoist refused the secret, so replace it in Connections.": ACT[1] };

  /** One plain line for each action that failed. */
  const SAID = {
    list_today: "Today's tasks couldn't be loaded.",
    refresh: "Todoist couldn't be read.",
    complete: "The task couldn't be ticked off.",
    untick: "The task couldn't be unticked.",
    add: "The task couldn't be added.",
  };

  async function call(operation, input) {
    try {
      const out = await hewn.call(operation, input ?? {});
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

  const day = (s) => new Date(`${s}T12:00:00`);
  /** A day as "23 Dec"; a date that isn't one (a list saved here can carry anything) as it is, not a stopped screen. */
  const short = (s) => {
    try {
      return fmtShort.format(day(s));
    } catch {
      return s;
    }
  };
  // The link out (#681's pattern): Todoist's own mark with the open-in-new icon; its label says where it goes.
  const OUT = `<svg class="mark" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M21 0H3C1.35 0 0 1.35 0 3v3.858s3.854 2.24 4.098 2.38c.31.18.694.177 1.004 0 .26-.147 8.02-4.608 8.136-4.675.279-.161.58-.107.748-.01.164.097.606.348.84.48.232.134.221.39.014.512-.18.105-8.026 4.618-8.333 4.795-.311.18-.69.181-1 .002C5.196 11.175 0 8.15 0 8.15v2.83l4.098 2.38c.31.18.694.177 1.004 0 .26-.148 8.02-4.609 8.136-4.676.279-.16.58-.106.748-.008.164.096.606.347.84.48.232.133.221.39.014.511-.18.106-8.026 4.619-8.333 4.795-.311.18-.69.182-1 .002C5.196 14.31 0 11.284 0 11.284v2.83l4.098 2.38c.31.18.694.177 1.004 0 .26-.148 8.02-4.609 8.136-4.676.279-.16.58-.106.748-.008.164.096.606.347.84.48.232.133.221.39.014.511-.18.106-8.026 4.619-8.333 4.795-.311.18-.69.182-1 .002C5.196 17.443 0 14.418 0 14.418V21c0 1.65 1.35 3 3 3h18c1.65 0 3-1.35 3-3V3c0-1.65-1.35-3-3-3z"/></svg><svg class="ne" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 2H2.5v7.5H10V7M7 2h3v3M10 2 5.5 6.5"/></svg>`;

  function row(t) {
    const p = t.priority >= 2 ? ` p${5 - t.priority}` : "";
    const when = t.overdue
      ? `<span class="late">${esc(short(t.due_date))}</span>`
      : t.time
        ? `<span class="time">${esc(t.time)}</span>`
        : "";
    const meta = [when, t.project ? `<span>${esc(t.project)}</span>` : "", t.recurring ? `<span>↻ ${esc(t.due_string)}</span>` : ""].filter(Boolean).join("");
    // Ticked off today: it stays in Today, in its place, in leaf (#682).
    // A done one is put back with its tick, unless it repeats: Todoist has moved it on to its next date.
    const tick = t.done && t.recurring ? `<span class="tick" role="img" aria-label="Done">${CHECK}</span>` : t.done ? `<button type="button" class="tick" data-untick="${esc(t.id)}" aria-label="Untick ${esc(t.content)}">${CHECK}</button>` : `<button type="button" class="tick" data-tick="${esc(t.id)}" aria-label="Tick off ${esc(t.content)}">${CHECK}</button>`;
    return `<li class="task${p}${t.done ? " done" : ticking.has(t.id) ? " ticking" : ""}" data-id="${esc(t.id)}">
      ${tick}
      <div class="t-body"><p class="t-content">${esc(t.content)}</p>${meta ? `<p class="t-meta">${meta}</p>` : ""}</div>
      ${t.url && t.url.startsWith("https://app.todoist.com/") ? `<a class="out" href="${esc(t.url)}" target="_blank" rel="noopener" title="Open in Todoist" aria-label="Open ${esc(t.content)} in Todoist">${OUT}</a>` : ""}
    </li>`;
  }

  function drawRing(left, done) {
    const total = left + done;
    const doneLen = total ? (RING * done) / total : 0;
    const gap = total && done && left ? 6 : 0;
    $("ring-done").style.strokeDasharray = `${Math.max(0, doneLen - gap)} ${RING}`;
    $("ring-left").style.strokeDasharray = `${Math.max(0, RING - doneLen - gap)} ${RING}`;
    $("ring-left").style.strokeDashoffset = `${-doneLen}`;
    $("ring-n").textContent = String(left);
    $("ring-word").textContent = left === 0 && done ? "all done" : "left";
    $("ring").setAttribute("aria-label", `${left} left for today, ${done} done`);
  }

  function draw() {
    if (!data) return;
    const d = day(data.today);
    $("weekday").textContent = fmtWeekday.format(d);
    $("date").textContent = fmtDate.format(d);
    const overdue = data.overdue;
    const today = data.due_today;
    $("overdue-group").hidden = overdue.length === 0;
    $("overdue").innerHTML = overdue.map(row).join("");
    $("overdue-n").textContent = String(overdue.length);
    // Today as one list: today's tasks with the ones ticked off today among them (#682).
    const shown = data.today_list ?? today;
    const doneN = shown.filter((t) => t.done).length;
    $("today").innerHTML = shown.map(row).join("");
    $("today-n").textContent = doneN ? `${doneN} of ${shown.length} done` : today.length ? String(today.length) : "";
    const unread = data.refreshed_at === null && !data.saved;
    // Nothing ever read and the read fails (as on Garmin Trend): the notice only, no ring of 0 left, empty Today or
    // "Nothing left for today." A list read empty before keeps them.
    const blank = !!data.error && unread;
    $("ring").hidden = blank;
    $("today-group").hidden = blank;
    $("calm").hidden = blank || unread || today.length + overdue.length > 0;
    drawRing(overdue.length + today.length, data.done_today.length);
    // Only a line that needs you: a sample list, or a read older than twice the schedule.
    $("fetched").textContent = data.saved ? "These are sample tasks until Todoist is read." : !unread && Date.now() - new Date(data.refreshed_at).getTime() > 2 * SCHEDULE_MS ? `Todoist read ${readAgo(data.refreshed_at)}.` : "";
    // The stored line is a plain one (#653): one that says what to do shows as it is, any other as the line below.
    // Sample data, read quietly before the connection is set up: the sample line stays, and no notice (by hand, the notice).
    const said = BEFORE[data.error] ?? data.error;
    const quiet = data.saved && said === ACT[0] && !byHand;
    failed(!data.error || quiet ? "" : ACT.includes(said) ? said : "Todoist couldn't be read.");
  }

  /** The H of the loader, its thirteen pixels in the order a pen draws it (DESIGN-SYSTEM › The loader). */
  const LOADER = `<span class="loader" aria-hidden="true"><svg viewBox="-0.2 -0.2 5.2 5.2" aria-hidden="true">${[[0, 0], [1, 0], [1, 1], [1, 2], [1, 3], [1, 4], [2, 2], [3, 2], [4, 0], [4, 1], [4, 2], [4, 3], [4, 4]].map(([x, y]) => `<rect x="${x}" y="${y}" width="0.8" height="0.8" rx="0.08"/>`).join("")}</svg></span>`;
  /**
   * Refresh while it reads (DESIGN-SYSTEM › Refresh): it keeps focus, takes aria-disabled and aria-busy, shows the loader
   * and Reading…, and the status says Reading… for a screen reader.
   */
  function reading(on) {
    const button = $("refresh");
    button.setAttribute("aria-disabled", String(on));
    if (on) button.setAttribute("aria-busy", "true");
    else button.removeAttribute("aria-busy");
    button.innerHTML = on ? `${LOADER}Reading…` : "Refresh";
    $("wait-status").textContent = on ? "Reading…" : "";
  }
  const isReading = () => $("refresh").getAttribute("aria-disabled") === "true";
  /** Whether the last read was by hand: a quiet one that finds the connection not set up leaves sample data quiet. */
  let byHand = false;

  /** The notice above the tasks for a failed read, by hand or on its own (none for ""): what was read last stays under it. */
  function failed(line) {
    $("fetch-error").hidden = !line;
    sayNamed($("fetch-error-text"), line);
    const go = $("go-connection");
    if (window.hewnCapRef && !go.querySelector(".cap-ref")) go.replaceChildren("Go to ", inName(window.hewnCapRef("Todoist", TODOIST), " connection"));
  }

  /** The connection, named with its glyph as Hewn names it (#653). */
  const TODOIST = { glyph: "#.###/...../#.###/...../#.##.", hue: 30 };
  /**
   * A notice's line in `el`: "Todoist" drawn with its glyph, which takes the place of the notice's own square, and
   * "Connections" a link to the Todoist connection's page in Hewn. It takes the page's own plain lines only (ACT and
   * the one below), so no other "Todoist" or "Connections" gets drawn or linked.
   */
  function sayNamed(el, line) {
    const named = line.includes("Todoist") && !!window.hewnCapRef;
    el.closest(".notice")?.classList.toggle("named", named);
    el.replaceChildren(
      ...line.split(/(Todoist|Connections)/).map((part) => {
        if (part === "Todoist" && named) return window.hewnCapRef("Todoist", TODOIST);
        if (part !== "Connections") return part;
        const a = document.createElement("a");
        a.href = "/#/c/todoist";
        a.textContent = "Connections";
        return a;
      }),
    );
  }

  /** A read of Todoist: Refresh reads Reading… meanwhile, and nothing else moves; a failure is the notice, never a toast. */
  async function refresh(hand = false) {
    if (isReading()) return;
    byHand = hand;
    reading(true);
    const r = await call("refresh", {});
    reading(false);
    if (r.error) return failed(r.error);
    data = r.result;
    draw();
  }

  async function tick(id) {
    const t = [...data.overdue, ...data.due_today].find((x) => x.id === id);
    if (!t || ticking.has(id)) return;
    ticking.add(id);
    draw();
    const r = await call("complete", { id });
    ticking.delete(id);
    if (r.error) {
      draw();
      return toast(r.error);
    }
    const saved = data.saved;
    data = r.result;
    draw();
    toast(saved ? `“${t.content}” is ticked off.` : `“${t.content}” is ticked off in Todoist.`);
  }

  async function untick(id) {
    if (ticking.has(id)) return;
    ticking.add(id);
    const r = await call("untick", { id });
    ticking.delete(id);
    if (r.error) return toast(r.error);
    data = r.result;
    draw();
  }

  async function add(ev) {
    ev.preventDefault();
    // The task, and when in Todoist's words ("tomorrow", "every friday"), today when left empty. Enter in either adds
    // (#666: no Add button).
    const box = $("add-content");
    const whenBox = $("add-when");
    const content = box.value.trim();
    const when = whenBox.value.trim();
    if (!content || box.readOnly) return;
    box.readOnly = whenBox.readOnly = true;
    const r = await call("add", { content, ...(when ? { due_string: when } : {}) });
    box.readOnly = whenBox.readOnly = false;
    if (r.error) return toast(r.error);
    const { added, ...rest } = r.result;
    data = rest;
    draw();
    box.value = whenBox.value = "";
    toast(added.today ? `“${added.content}” is in Todoist, for today.` : `“${added.content}” is in Todoist${added.due_date ? `, due ${short(added.due_date)}` : ""}.`);
  }

  document.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-tick]");
    if (b) tick(b.getAttribute("data-tick"));
    const u = ev.target.closest("[data-untick]");
    if (u) untick(u.getAttribute("data-untick"));
  });
  $("add").addEventListener("submit", add);
  // Two boxes and no button: a form submits on Enter only with one box, so Enter is taken here.
  $("add").addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && !ev.isComposing) add(ev);
  });
  $("refresh").addEventListener("click", () => refresh(true));
  $("retry").addEventListener("click", () => refresh(true));

  (async () => {
    const r = await call("list_today", {});
    if (r.error) return toast(r.error);
    data = r.result;
    draw();
    // An old list (or none): read Todoist again, quietly. What's kept stays if Todoist can't be read.
    if (data.refreshed_at === null || Date.now() - new Date(data.refreshed_at).getTime() > STALE_MS) await refresh();
  })();
})();
