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
  const fmtShort = new Intl.DateTimeFormat(globalThis.hewn?.locale, { day: "numeric", month: "short" });
  const CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  /** How often Notion is read on its own: the listing's suggested schedule, hourly (a page can't read the owner's own). */
  const SCHEDULE_MS = 3600 * 1000;
  /** Read Notion again when the screen opens on a list read longer ago than the schedule. */
  const STALE_MS = SCHEDULE_MS;
  // The link out (#681's pattern): Notion's own mark with the open-in-new icon; its label says where it goes.
  const OUT = `<svg class="mark" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M4.459 4.208c.746.606 1.026.56 2.428.466l13.215-.793c.28 0 .047-.28-.046-.326L17.86 1.968c-.42-.326-.981-.7-2.055-.607L3.01 2.295c-.466.046-.56.28-.374.466zm.793 3.08v13.904c0 .747.373 1.027 1.214.98l14.523-.84c.841-.046.935-.56.935-1.167V6.354c0-.606-.233-.933-.748-.887l-15.177.887c-.56.047-.747.327-.747.933zm14.337.745c.093.42 0 .84-.42.888l-.7.14v10.264c-.608.327-1.168.514-1.635.514-.748 0-.935-.234-1.495-.933l-4.577-7.186v6.952L12.21 19s0 .84-1.168.84l-3.222.186c-.093-.186 0-.653.327-.746l.84-.233V9.854L7.822 9.76c-.094-.42.14-1.026.793-1.073l3.456-.233 4.764 7.279v-6.44l-1.215-.139c-.093-.514.28-.887.747-.933zM1.936 1.035l13.31-.98c1.634-.14 2.055-.047 3.082.7l4.249 2.986c.7.513.934.653.934 1.213v16.378c0 1.026-.373 1.634-1.68 1.726l-15.458.934c-.98.047-1.448-.093-1.962-.747l-3.129-4.06c-.56-.747-.793-1.306-.793-1.96V2.667c0-.839.374-1.54 1.447-1.632z"/></svg><svg class="ne" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 2H2.5v7.5H10V7M7 2h3v3M10 2 5.5 6.5"/></svg>`;
  /** Only Notion's own pages are linked. */
  const notion = (url) => typeof url === "string" && url.startsWith("https://www.notion.so/");

  let data = null;
  const ticking = new Set();

  // The plain lines the app keeps for a read that failed (#653): each says what happened, and the notice has the way to act.
  const ACT = ["The Notion connection isn't set up yet.", "Notion refused the secret.", "The database isn't shared with the Notion connection, or is gone."];
  /** The lines kept before 0.5.0, each with its step: read as the line that replaced it until the next read. */
  const BEFORE = { "Set up Notion in Connections.": ACT[0], "Notion refused the secret, so replace it in Connections.": ACT[1] };

  /** One plain line for each action that failed. */
  const SAID = {
    databases: "Notion couldn't be read.",
    choose: "The database couldn't be chosen.",
    refresh: "Notion couldn't be read.",
    tick: "The item couldn't be ticked off.",
    untick: "The item couldn't be unticked.",
    add: "The item couldn't be added.",
    backlog: "The backlog couldn't be loaded.",
  };

  async function call(operation, input) {
    try {
      const out = await hewn.call(operation, input ?? {});
      if (!out || out.error) {
        // The platform's own words (an operation and a raw error) are for the log; the page says one plain line.
        console.warn(operation, out && out.message);
        return { error: SAID[operation] ?? "That didn't work.", raw: String(out?.message ?? "") };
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

  /** When an item was added: today, or its day in the locale's short date ("24 Dec"). */
  const added = (at) => (new Date(at).toDateString() === new Date().toDateString() ? "Added today" : `Added ${fmtShort.format(new Date(at))}`);
  /** A date property's value ("2026-12-30") in words; anything else as it is. */
  const tagWords = (tag, type) => (type === "date" && /^\d{4}-\d{2}-\d{2}/.test(tag) ? fmtShort.format(new Date(`${tag.slice(0, 10)}T12:00:00`)) : tag);

  /** Of a failed read's raw words, the line that says what to do, if there is one: no secret yet, one Notion refused, or a database not shared with the connection. */
  const actOn = (raw = "") => (/not_ready|no secret/i.test(raw) ? ACT[0] : /\b401\b|refused|unauthori[sz]ed|paste it under Connections/i.test(raw) ? ACT[1] : /isn't shared/i.test(raw) ? ACT[2] : null);
  /** The connection, named with its glyph as Hewn names it (#653). */
  const NOTION = { glyph: "#...#/##..#/#.#.#/#..##/#...#", hue: 30, saturation: 0 };
  /**
   * A notice's line in `el`: "Notion" drawn with its glyph, which takes the place of the notice's own square, and
   * "Connections" a link to the Notion connection's page in Hewn. It takes the page's own plain lines only (ACT and
   * SAID's), so no other "Notion" or "Connections" (Notion's own Connections menu) gets drawn or linked.
   */
  function sayWithLink(el, line) {
    const named = line.includes("Notion") && !!window.hewnCapRef;
    el.closest(".notice")?.classList.toggle("named", named);
    el.replaceChildren(
      ...line.split(/(Notion|Connections)/).map((part) => {
        if (part === "Notion" && named) return window.hewnCapRef("Notion", NOTION);
        if (part !== "Connections") return part;
        const a = document.createElement("a");
        a.href = "/#/c/notion";
        a.textContent = "Connections";
        return a;
      }),
    );
  }

  // --- Picking a database ---

  async function showPick() {
    $("list").hidden = true;
    $("pick").hidden = false;
    $("pick-cancel").hidden = !data?.database;
    $("dbs").innerHTML = "";
    $("pick-loading").hidden = false;
    $("pick-hint").hidden = true;
    $("pick-error").hidden = true;
    $("pick-title").hidden = false;
    const r = await call("databases");
    $("pick-loading").hidden = true;
    if (r.error) {
      // A notice and its Try again, as on the other apps' pages, with no picker headline above it (#653).
      $("pick-title").hidden = true;
      $("pick-error").hidden = false;
      sayWithLink($("pick-error-text"), actOn(r.raw) ?? r.error);
      $("pick-share").hidden = actOn(r.raw) !== ACT[2];
      return;
    }
    const { databases, hint } = r.result;
    if (!databases.length) {
      $("pick-hint").hidden = false;
      $("pick-hint").textContent = hint || "No database is shared yet, so open one in Notion and add the connection under ••• › Connections.";
      return;
    }
    $("dbs").innerHTML = databases
      .map((d, n) => {
        const current = data?.database && data.database.id.replace(/-/g, "") === d.id.replace(/-/g, "");
        if (!d.done_properties.length)
          return `<li class="db"><h2>${esc(d.title)}</h2><p class="none">It has no checkbox or status to mark an item done, so add one in Notion to use it here.</p></li>`;
        const kind = (t) => ({ multi_select: "multi-select", rich_text: "text", people: "person" })[t] ?? t;
        const opt = (p, sel) => `<option value="${esc(p.name)}"${sel ? " selected" : ""}>${esc(p.name)}${p.name.toLowerCase() === kind(p.type) ? "" : ` (${esc(kind(p.type))})`}</option>`;
        return `<li class="db" data-id="${esc(d.id)}">
          <h2>${esc(d.title)}</h2>
          <div class="fields">
            <label>Marks an item done<select class="sm" id="done-${n}">${d.done_properties.map((p) => opt(p, current ? p.name === data.database.done_property : false)).join("")}</select></label>
            <label>Shown beside each item<select class="sm" id="tag-${n}"><option value="">Nothing</option>${d.tag_properties.map((p) => opt(p, current && p.name === data.database.tag_property)).join("")}</select></label>
          </div>
          <div class="go"><button type="button" class="sm primary" data-pick="${n}" data-db="${esc(d.id)}">${current ? "Keep this one" : "Use this database"}</button></div>
        </li>`;
      })
      .join("");
  }

  async function pick(n, id) {
    const btn = document.querySelector(`[data-pick="${n}"]`);
    btn.disabled = true;
    const tag = $(`tag-${n}`).value;
    const r = await call("choose", { database_id: id, done_property: $(`done-${n}`).value, tag_property: tag || null });
    btn.disabled = false;
    if (r.error) return toast(r.error);
    data = r.result;
    showList();
  }

  // --- The backlog ---

  /** An item's card: one ticked off today keeps its card and place, in leaf (#682). */
  function card(i) {
    const meta = [i.tag ? `<span class="tag">${esc(tagWords(i.tag, data.database.tag_type))}</span>` : "", i.created_time ? `<span>${esc(added(i.created_time))}</span>` : ""].filter(Boolean).join("");
    const box = i.done
      ? `<button type="button" class="box" data-untick="${esc(i.id)}" aria-label="Untick ${esc(i.title)}">${CHECK}</button>`
      : `<button type="button" class="box" data-tick="${esc(i.id)}" aria-label="Tick off ${esc(i.title)}">${CHECK}</button>`;
    return `<li class="item${i.done ? " done" : ticking.has(i.id) ? " ticking" : ""}">
      ${box}
      <div class="i-body"><p class="i-title">${esc(i.title)}</p>${meta ? `<p class="i-meta">${meta}</p>` : ""}</div>
      ${notion(i.url) ? `<a class="out" href="${esc(i.url)}" target="_blank" rel="noopener" title="Open in Notion" aria-label="Open ${esc(i.title)} in Notion">${OUT}</a>` : ""}
    </li>`;
  }

  function showList() {
    $("pick").hidden = true;
    $("list").hidden = false;
    const d = data.database;
    $("db-title").textContent = d.title;
    // The head's link opens the database in Notion.
    const head = $("db-out");
    head.hidden = !notion(d.url);
    if (notion(d.url)) head.href = d.url;
    $("count").textContent = String(data.count);
    // One list (#682): the open items, each ticked off today in its place.
    $("items").innerHTML = (data.list ?? data.items).map(card).join("");
    // Nothing ever read and the read fails (as on Garmin Trend): the notice only, no "0 open" or "Nothing open." A list
    // read empty before keeps both.
    const blank = !!data.error && data.refreshed_at === null && !data.saved;
    $("count").parentElement.hidden = blank;
    $("calm").hidden = blank || (data.refreshed_at === null && !data.saved) || data.count > 0;
    // Only a line that needs you: a sample list, or a read older than twice the schedule.
    $("fetched").textContent = data.saved ? "These are sample items until Notion is read." : data.refreshed_at && Date.now() - new Date(data.refreshed_at).getTime() > 2 * SCHEDULE_MS ? `Notion read ${readAgo(data.refreshed_at)}.` : "";
    // The stored line is a plain one (#653): one that says what to do shows as it is, any other as the line below.
    // The sample isn't read on open (below), so a notice over it comes from Refresh by hand.
    failed(!data.error ? "" : ACT.includes(BEFORE[data.error] ?? data.error) ? (BEFORE[data.error] ?? data.error) : "Notion couldn't be read.");
    // Not shared: the step in Notion, folded under the line.
    $("fetch-share").hidden = data.error !== ACT[2];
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

  /** The notice above the items for a failed read, by hand or on its own (none for ""): what was read last stays under it. */
  function failed(line) {
    $("fetch-error").hidden = !line;
    sayWithLink($("fetch-error-text"), line);
    if (!line) $("fetch-share").hidden = true;
    const go = $("go-connection");
    if (window.hewnCapRef && !go.querySelector(".cap-ref")) go.replaceChildren("Go to ", inName(window.hewnCapRef("Notion", NOTION), " connection"));
  }

  /** A read of Notion: Refresh reads Reading… meanwhile, and nothing else moves; a failure is the notice, never a toast. */
  async function refresh() {
    if (isReading()) return;
    reading(true);
    const r = await call("refresh", {});
    reading(false);
    if (r.error) {
      $("fetch-share").hidden = true;
      return failed(r.error);
    }
    data = r.result;
    showList();
  }

  async function tick(id) {
    const it = data.items.find((x) => x.id === id);
    if (!it || ticking.has(id)) return;
    ticking.add(id);
    showList();
    const r = await call("tick", { id });
    ticking.delete(id);
    if (r.error) {
      showList();
      return toast(r.error);
    }
    const saved = data.saved;
    data = r.result;
    showList();
    toast(saved ? `“${it.title}” is ticked off.` : `“${it.title}” is done in Notion.`);
  }

  async function untick(id) {
    if (ticking.has(id)) return;
    ticking.add(id);
    const r = await call("untick", { id });
    ticking.delete(id);
    if (r.error) return toast(r.error);
    data = r.result;
    showList();
  }

  async function add(ev) {
    ev.preventDefault();
    // One box, Enter adds (#666).
    const box = $("add-title");
    const title = box.value.trim();
    if (!title || box.readOnly) return;
    box.readOnly = true;
    const r = await call("add", { title });
    box.readOnly = false;
    if (r.error) return toast(r.error);
    const { added, ...rest } = r.result;
    data = rest;
    showList();
    box.value = "";
    toast(`“${added.title}” is in ${data.database.title} in Notion.`);
  }

  document.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-tick]");
    if (b) return tick(b.getAttribute("data-tick"));
    const u = ev.target.closest("[data-untick]");
    if (u) return untick(u.getAttribute("data-untick"));
    const p = ev.target.closest("[data-pick]");
    if (p) pick(p.getAttribute("data-pick"), p.getAttribute("data-db"));
  });
  $("add").addEventListener("submit", add);
  $("refresh").addEventListener("click", () => refresh());
  $("retry").addEventListener("click", () => refresh());
  $("pick-retry").addEventListener("click", () => showPick());
  $("change").addEventListener("click", showPick);
  $("pick-cancel").addEventListener("click", showList);

  // The eyebrow names the service, so it carries Notion's own mark (the one on the head's link), not the connection glyph.
  $("from").replaceChildren("From ", $("db-out").querySelector(".mark").cloneNode(true), "Notion");

  (async () => {
    const r = await call("backlog", {});
    if (r.error) return toast(r.error);
    data = r.result;
    if (!data.database) return showPick();
    showList();
    // An old list: read Notion again, quietly; what's kept stays if it can't be. The sample's database isn't in Notion.
    if (!data.saved && (data.refreshed_at === null || Date.now() - new Date(data.refreshed_at).getTime() > STALE_MS)) await refresh();
  })();
})();
