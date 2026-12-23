// SPDX-License-Identifier: Apache-2.0
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);
  const fmtShort = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });
  const CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  /** Read Notion again when the screen opens on a list older than this. */
  const STALE_MS = 2 * 60 * 1000;
  /** The owner's time zone, from this browser: what was done today is counted in it. */
  const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
  /** Only Notion's own pages are linked. */
  const notion = (url) => typeof url === "string" && url.startsWith("https://www.notion.so/");

  let data = null;
  const ticking = new Set();

  async function call(operation, input) {
    try {
      const out = await hewn.call(operation, input ?? {});
      if (!out || out.error) return { error: (out && out.message) || "Something went wrong. Try again." };
      return { result: out.result };
    } catch {
      return { error: "Notion Backlog couldn't be reached just now. Try again in a moment." };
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

  function ago(at) {
    const min = Math.round((Date.now() - new Date(at).getTime()) / 60000);
    if (min < 1) return "just now";
    if (min < 60) return `${min} min ago`;
    const h = Math.round(min / 60);
    if (h < 24) return `${h} h ago`;
    const d = Math.round(h / 24);
    return d < 30 ? `${d} d ago` : `on ${fmtShort.format(new Date(at))}`;
  }
  /** A date property's value ("2026-12-30") in words; anything else as it is. */
  const tagWords = (tag, type) => (type === "date" && /^\d{4}-\d{2}-\d{2}/.test(tag) ? fmtShort.format(new Date(`${tag.slice(0, 10)}T12:00:00`)) : tag);

  // --- Picking a database ---

  async function showPick() {
    $("list").hidden = true;
    $("pick").hidden = false;
    $("pick-cancel").hidden = !data?.database;
    $("dbs").innerHTML = "";
    $("pick-loading").hidden = false;
    $("pick-hint").hidden = true;
    const r = await call("databases");
    $("pick-loading").hidden = true;
    if (r.error) {
      $("pick-hint").hidden = false;
      $("pick-hint").textContent = `Notion couldn't be read: ${r.error}`;
      return;
    }
    const { databases, hint } = r.result;
    if (!databases.length) {
      $("pick-hint").hidden = false;
      $("pick-hint").textContent = hint || "The Notion connection sees no database yet. In Notion, open a database, then ••• › Connections, and add the connection.";
      return;
    }
    $("dbs").innerHTML = databases
      .map((d, n) => {
        const current = data?.database && data.database.id.replace(/-/g, "") === d.id.replace(/-/g, "");
        if (!d.done_properties.length)
          return `<li class="db"><h2>${esc(d.title)}</h2><p class="none">It has no checkbox or status to mark an item done. Add one in Notion to use it here.</p></li>`;
        const kind = (t) => ({ multi_select: "multi-select", rich_text: "text", people: "person" })[t] ?? t;
        const opt = (p, sel) => `<option value="${esc(p.name)}"${sel ? " selected" : ""}>${esc(p.name)}${p.name.toLowerCase() === kind(p.type) ? "" : ` (${esc(kind(p.type))})`}</option>`;
        return `<li class="db" data-id="${esc(d.id)}">
          <h2>${esc(d.title)}</h2>
          <p class="db-title-prop">${d.title_property ? `Each item's title is its ${esc(d.title_property)}.` : ""}</p>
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

  function card(i) {
    const meta = [i.tag ? `<span class="tag">${esc(tagWords(i.tag, data.database.tag_type))}</span>` : "", i.created_time ? `<span>Added ${esc(ago(i.created_time))}</span>` : ""].filter(Boolean).join("");
    return `<li class="item${ticking.has(i.id) ? " ticking" : ""}">
      <button type="button" class="box" data-tick="${esc(i.id)}" aria-label="Tick off ${esc(i.title)}">${CHECK}</button>
      <div class="i-body"><p class="i-title">${esc(i.title)}</p>${meta ? `<p class="i-meta">${meta}</p>` : ""}</div>
      ${notion(i.url) ? `<a class="i-open" href="${esc(i.url)}" target="_blank" rel="noopener" aria-label="Open ${esc(i.title)} in Notion">Notion ↗</a>` : ""}
    </li>`;
  }

  function showList() {
    $("pick").hidden = true;
    $("list").hidden = false;
    const d = data.database;
    $("db-title").textContent = d.title;
    $("db-open").innerHTML = notion(d.url) ? ` · <a href="${esc(d.url)}" target="_blank" rel="noopener">open it ↗</a>` : "";
    $("count").textContent = String(data.count);
    $("count-word").textContent = data.count === 1 ? "open item" : "open items";
    $("done-sum").textContent = data.done_today.length ? ` · ${data.done_today.length} done today` : "";
    $("items").innerHTML = data.items.map(card).join("");
    $("calm").hidden = (data.refreshed_at === null && !data.saved) || data.count > 0;
    $("done").hidden = data.done_today.length === 0;
    $("done-word").textContent = `Done today · ${data.done_today.length}`;
    $("done-list").innerHTML = data.done_today.map((t) => `<li>${esc(t.title)}</li>`).join("");
    $("fetched").textContent = data.saved ? "These items were saved here, not read from Notion." : data.refreshed_at === null ? "Notion hasn't been read yet." : `Notion read ${ago(data.refreshed_at)}. Marks done: ${d.done_property}.`;
    $("fetch-error").hidden = !data.error;
    $("fetch-error-text").textContent = data.error ? `Notion couldn't be read: ${data.error}` : "";
  }

  async function refresh(quiet) {
    $("refresh").disabled = true;
    const r = await call("refresh", { timezone: ZONE });
    $("refresh").disabled = false;
    if (r.error) return quiet || toast(r.error);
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
    toast(saved ? `“${it.title}” is ticked off here. These items aren't from Notion.` : `“${it.title}” is done in Notion.`);
  }

  async function add(ev) {
    ev.preventDefault();
    const title = $("add-title").value.trim();
    if (!title) return;
    $("add-go").disabled = true;
    const r = await call("add", { title });
    $("add-go").disabled = false;
    if (r.error) return toast(r.error);
    const { added, ...rest } = r.result;
    data = rest;
    showList();
    $("add-title").value = "";
    toast(`“${added.title}” is in ${data.database.title} in Notion.`);
  }

  document.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-tick]");
    if (b) return tick(b.getAttribute("data-tick"));
    const p = ev.target.closest("[data-pick]");
    if (p) pick(p.getAttribute("data-pick"), p.getAttribute("data-db"));
  });
  $("add").addEventListener("submit", add);
  $("refresh").addEventListener("click", () => refresh(false));
  $("retry").addEventListener("click", () => refresh(false));
  $("change").addEventListener("click", showPick);
  $("pick-cancel").addEventListener("click", showList);

  (async () => {
    const r = await call("backlog", { timezone: ZONE });
    if (r.error) return toast(r.error);
    data = r.result;
    if (!data.database) return showPick();
    showList();
    // An old list: read Notion again, quietly; what's kept stays if it can't be. The sample's database isn't in Notion.
    if (!data.saved && (data.refreshed_at === null || Date.now() - new Date(data.refreshed_at).getTime() > STALE_MS)) await refresh(true);
  })();
})();
