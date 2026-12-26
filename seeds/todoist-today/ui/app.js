// SPDX-License-Identifier: Apache-2.0
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);
  const fmtWeekday = new Intl.DateTimeFormat(undefined, { weekday: "long" });
  const fmtDate = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "long" });
  const fmtShort = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });
  const CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  /** Read Todoist again when the screen opens on a list older than this. */
  const STALE_MS = 2 * 60 * 1000;
  const RING = 2 * Math.PI * 50;

  /** The owner's time zone, from this browser: today and overdue are counted in it. */
  const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
  let data = null;
  const ticking = new Set();

  async function call(operation, input) {
    try {
      const out = await hewn.call(operation, input ?? {});
      if (!out || out.error) return { error: (out && out.message) || "Something went wrong. Try again." };
      return { result: out.result };
    } catch {
      return { error: "Todoist Today couldn't be reached just now. Try again in a moment." };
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
  /** How long ago Todoist was read, in words. */
  function ago(at) {
    const min = Math.round((Date.now() - new Date(at).getTime()) / 60000);
    if (min < 1) return "just now";
    if (min < 60) return `${min} min ago`;
    const h = Math.round(min / 60);
    return h < 24 ? `${h} h ago` : `on ${fmtShort.format(new Date(at))}`;
  }

  function row(t) {
    const p = t.priority >= 2 ? ` p${5 - t.priority}` : "";
    const when = t.overdue
      ? `<span class="late">${esc(short(t.due_date))}</span>`
      : t.time
        ? `<span class="time">${esc(t.time)}</span>`
        : "";
    const meta = [when, t.project ? `<span>${esc(t.project)}</span>` : "", t.recurring ? `<span>↻ ${esc(t.due_string)}</span>` : ""].filter(Boolean).join("");
    // Ticked off today: it stays in Today, in its place, in leaf (#682).
    const tick = t.done ? `<span class="tick" role="img" aria-label="Done">${CHECK}</span>` : `<button type="button" class="tick" data-tick="${esc(t.id)}" aria-label="Tick off ${esc(t.content)}">${CHECK}</button>`;
    return `<li class="task${p}${t.done ? " done" : ticking.has(t.id) ? " ticking" : ""}" data-id="${esc(t.id)}">
      ${tick}
      <div class="t-body"><p class="t-content">${esc(t.content)}</p>${meta ? `<p class="t-meta">${meta}</p>` : ""}</div>
      ${t.url && t.url.startsWith("https://app.todoist.com/") ? `<a class="t-open" href="${esc(t.url)}" target="_blank" rel="noopener" aria-label="Open ${esc(t.content)} in Todoist">Todoist ↗</a>` : ""}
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
    $("unread").hidden = !unread;
    $("calm").hidden = unread || today.length + overdue.length > 0;
    drawRing(overdue.length + today.length, data.done_today.length);
    $("fetched").textContent = data.saved ? "These tasks were saved here, not read from Todoist." : unread ? "Todoist hasn't been read yet." : `Todoist read ${ago(data.refreshed_at)}.`;
    $("fetch-error").hidden = !data.error;
    $("fetch-error-text").textContent = data.error ? `Todoist couldn't be read: ${data.error}` : "";
  }

  async function refresh(quiet) {
    $("refresh").disabled = true;
    const r = await call("refresh", { timezone: ZONE });
    $("refresh").disabled = false;
    if (r.error) return quiet || toast(r.error);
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
    toast(saved ? `“${t.content}” is ticked off here. These tasks aren't from Todoist.` : `“${t.content}” is ticked off in Todoist.`);
  }

  async function add(ev) {
    ev.preventDefault();
    const content = $("add-content").value.trim();
    if (!content) return;
    const when = $("add-when").value.trim();
    $("add-go").disabled = true;
    const r = await call("add", { content, ...(when ? { due_string: when } : {}) });
    $("add-go").disabled = false;
    if (r.error) return toast(r.error);
    const { added, ...rest } = r.result;
    data = rest;
    draw();
    $("add-content").value = "";
    $("add-when").value = "";
    toast(added.today ? `“${added.content}” is in Todoist, for today.` : `“${added.content}” is in Todoist${added.due_date ? `, due ${short(added.due_date)}` : ""}.`);
  }

  document.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-tick]");
    if (b) tick(b.getAttribute("data-tick"));
  });
  $("add").addEventListener("submit", add);
  $("refresh").addEventListener("click", () => refresh(false));
  $("retry").addEventListener("click", () => refresh(false));

  (async () => {
    const r = await call("list_today", {});
    if (r.error) return toast(r.error);
    data = r.result;
    draw();
    // An old list (or none), or a day counted in another zone than this browser's: read Todoist again, quietly, which
    // keeps this zone; what's kept stays if Todoist can't be read.
    if (data.refreshed_at === null || data.zone !== ZONE || Date.now() - new Date(data.refreshed_at).getTime() > STALE_MS) await refresh(true);
  })();
})();
