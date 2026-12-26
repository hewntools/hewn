// SPDX-License-Identifier: Apache-2.0
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);
  const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const PRIORITIES = ["urgent", "high", "normal", "low"];
  const PRIO_WORD = { urgent: "Urgent", high: "High", normal: "Normal", low: "Low" };
  const TONE = { new: "new", reopened: "new", closed: "closed", comments: "talk", labels: "label", title: "label" };
  const LEGEND = [
    ["urgent", "urgent"],
    ["high", "high"],
    ["new", "new"],
    ["talk", "new comments"],
    ["closed", "closed"],
    ["label", "labels or title"],
  ];
  // Hewn's pixel ⋯: three pixels across the middle of a 5×5 cell.
  const MORE_GLYPH = `<svg class="btn-glyph" viewBox="0 0 5 5" shape-rendering="crispEdges" aria-hidden="true"><rect x="0" y="2" width="1" height="1"/><rect x="2" y="2" width="1" height="1"/><rect x="4" y="2" width="1" height="1"/></svg>`;
  const fmtDay = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });

  const state = {
    tab: "attention",
    repo: "",
    attention: [],
    open: [],
    follows: [],
    opened: null, // the key of the issue opened under its row
    busy: false,
    drafts: {}, // a note typed but not saved, by issue key: kept when the list is drawn again
  };

  async function call(operation, input) {
    try {
      const out = await hewn.call(operation, input);
      if (!out || out.error) return { error: (out && out.message) || "Something went wrong. Try again." };
      return { result: out.result };
    } catch {
      return { error: "Couldn't reach Issue Tracker just now. Try again in a moment." };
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

  /** The colour of why an issue is there: its priority when it's open and urgent or high, else its first change. */
  function tone(i) {
    if (i.state === "open" && (i.priority === "urgent" || i.priority === "high")) return i.priority;
    return i.changes.length ? TONE[i.changes[0].kind] : "none";
  }

  // ---------- Loading ----------
  async function load() {
    const [a, o, f] = await Promise.all([call("needs_attention", {}), call("list_issues", { state: "open" }), call("list_follows", {})]);
    const err = a.error || o.error || f.error;
    $("load-error").hidden = !err;
    if (err) {
      $("load-error-text").textContent = err;
      return;
    }
    state.attention = a.result.issues;
    state.open = o.result.issues;
    state.follows = f.result.follows;
    render();
  }

  // ---------- Hero ----------
  /** Something is followed, and none of it was fetched or failed yet (its sample data, before the first Refresh). */
  const unfetched = () => state.follows.length > 0 && state.follows.every((f) => !f.refreshed_at && !f.error);

  function renderHero() {
    const n = state.attention.length;
    // Nothing fetched yet: no count to give.
    $("count").textContent = unfetched() ? "–" : String(n);
    $("count-word").textContent = n === 1 ? "needs you" : "need you";
    document.querySelector(".hero").classList.toggle("calm", n === 0);
    const tally = {};
    for (const i of state.attention) tally[tone(i)] = (tally[tone(i)] ?? 0) + 1;
    $("hero-sub").innerHTML = state.follows.length
      ? n
        ? LEGEND.filter(([t]) => tally[t]).map(([t, word]) => `<span class="t-${t}"><i></i>${tally[t]} ${esc(word)}</span>`).join("")
        : unfetched()
          ? "<span>Refresh to fetch what you follow from GitHub.</span>"
          : ""
      : "<span>Follow a repository or an issue under Following.</span>";
    $("all-seen").hidden = !state.attention.some((i) => i.changes.length);
    $("refresh").hidden = state.follows.length === 0;
    // A status line only when it needs you: what couldn't be fetched, or isn't yet.
    const failed = state.follows.filter((f) => f.error).length;
    const pending = state.follows.filter((f) => !f.refreshed_at && !f.error).length;
    $("fetched").textContent = [
      failed ? `${plural(failed, "follow")} couldn't be fetched. See Following.` : "",
      pending ? `${plural(pending, "follow")} not fetched yet.` : "",
    ]
      .filter(Boolean)
      .join(" ");
    $("fetched").hidden = !$("fetched").textContent || unfetched(); // the line above already says to refresh
    for (const b of document.querySelectorAll(".tabs button")) {
      const t = b.dataset.tab;
      const count = t === "attention" ? n : t === "open" ? state.open.length : state.follows.length;
      b.innerHTML = `${esc(b.dataset.word ?? (b.dataset.word = b.textContent))}${count ? `<span class="n">${count}</span>` : ""}`;
      b.setAttribute("aria-selected", String(t === state.tab));
    }
  }

  // ---------- Issues ----------
  function row(i) {
    const t = tone(i);
    const why = i.changes.map((c) => c.text); // a priority shows as its pill
    const open = state.opened === i.key;
    const labels = i.labels.length ? `<span class="chips">${i.labels.map((l) => `<span class="chip-l">${esc(l)}</span>`).join("")}</span>` : "";
    const prio = i.priority ? `<span class="prio ${i.priority}">${PRIO_WORD[i.priority]}</span>` : "";
    return `<li id="i-${i.key}">
      <button type="button" class="issue t-${t}${i.state === "closed" ? " closed" : ""}" data-key="${i.key}" aria-expanded="${open}">
        <span class="flag" aria-hidden="true"></span>
        <span class="main">
          <span class="title">${esc(i.title)}</span>
          <span class="meta"><span class="at">${esc(i.repo)}#${i.number}</span>${why.length ? `<span class="why">${esc(why.join(", "))}</span>` : ""}${prio ? `<span class="prio-inline">${prio}</span>` : ""}${labels}</span>
        </span>
        <span class="side">${prio}${i.note ? '<span class="has-note">Note</span>' : ""}</span>
      </button>
      ${open ? detail(i) : ""}
    </li>`;
  }

  function detail(i) {
    const facts = [
      i.state === "closed" ? (i.state_reason === "not_planned" ? "Closed as not planned" : i.state_reason === "merged" ? "Merged" : "Closed") : "Open",
      i.author && `by ${esc(i.author)}`,
      i.milestone && `milestone ${esc(i.milestone)}`,
      plural(i.comments, "comment"),
      i.updated_at && `changed ${fmtDay.format(new Date(i.updated_at))}`,
    ].filter(Boolean);
    return `<div class="detail" data-for="${i.key}">
      ${i.changes.length ? `<ul class="changes" aria-label="Since you last looked">${i.changes.map((c) => `<li class="t-${TONE[c.kind]}"><i></i>${esc(c.text)}</li>`).join("")}</ul>` : ""}
      <p class="facts">${facts.map((f) => `<span>${f}</span>`).join("")}</p>
      <div class="field" data-prio-field><span id="p-${i.key}">Priority</span>
        <div class="segmented prio-set" role="group" aria-labelledby="p-${i.key}">
          ${PRIORITIES.map((p) => `<button type="button" data-p="${p}" aria-pressed="${i.priority === p}">${PRIO_WORD[p]}</button>`).join("")}
        </div>
      </div>
      <label class="field"><span>Note</span>
        <textarea maxlength="2000" data-note>${esc(state.drafts[i.key] ?? i.note)}</textarea>
      </label>
      <div class="acts">
        ${i.changes.length ? '<button type="button" data-seen>Mark as seen</button>' : ""}
        ${i.url ? `<a class="btn" href="${esc(i.url)}" target="_blank" rel="noopener">Open on GitHub</a>` : ""}
      </div>
    </div>`;
  }

  function renderIssues() {
    const list = state.tab === "attention" ? state.attention : state.open.filter((i) => !state.repo || i.repo === state.repo);
    const repos = [...new Set(state.open.map((i) => i.repo))].sort();
    $("filter").hidden = state.tab !== "open" || repos.length < 2;
    if (!$("filter").hidden) {
      $("repo-filter").innerHTML = `<option value="">Every repository</option>${repos.map((r) => `<option value="${esc(r)}"${r === state.repo ? " selected" : ""}>${esc(r)}</option>`).join("")}`;
    }
    $("issues").innerHTML = list.map(row).join("");
    $("issues").hidden = list.length === 0;
    $("empty").hidden = list.length > 0;
    $("empty").innerHTML = !state.follows.length
      ? "<strong>Nothing followed yet</strong>"
      : unfetched()
        ? "<strong>Not fetched yet</strong>"
        : state.tab === "attention"
          ? "<strong>All caught up</strong>"
          : "<strong>No open issues</strong>";
  }

  function renderFollows() {
    $("follows").innerHTML = state.follows
      .map((f) => {
        const what = f.number ? `${f.repo}#${f.number}` : f.repo;
        const how = f.error
          ? `<span class="state bad">Couldn't fetch: ${esc(f.error)}</span>`
          : !f.refreshed_at
            ? `<span class="state"><span>Not fetched yet</span><button type="button" class="link" data-refresh-now aria-label="Refresh everything you follow">Refresh</button></span>`
            : `<span class="state">${f.number ? "One issue" : plural(f.issues, "open issue")}</span>`;
        // A follow is a record: it goes from its ⋯ menu, and asks first.
        const more = `<div class="more-wrap"><button type="button" class="ghost sm icon-only" data-more aria-haspopup="menu" aria-expanded="false" aria-label="More for ${esc(what)}">${MORE_GLYPH}</button><div class="menu more-menu" role="menu" hidden><button type="button" class="menu-item danger named" role="menuitem" data-unfollow="${esc(f.repo)}"${f.number ? ` data-number="${f.number}"` : ""} data-issues="${f.number ? 1 : f.issues}"><span>Unfollow&nbsp;</span><span class="cut">${esc(what)}</span><span>…</span></button></div></div>`;
        return `<li><span class="what">${esc(what)}</span>${how}${more}</li>`;
      })
      .join("");
  }

  function render() {
    renderHero();
    $("issues-view").hidden = state.tab === "follows";
    $("follows-view").hidden = state.tab !== "follows";
    if (state.tab === "follows") renderFollows();
    else renderIssues();
  }

  const find = (key) => state.attention.find((i) => i.key === key) ?? state.open.find((i) => i.key === key);

  async function openKey(key) {
    if (!find(key)) {
      // Not among the open ones or what needs you: a closed issue. Fetch it to show it.
      const all = await call("list_issues", { state: "all" });
      const i = all.result?.issues.find((x) => x.key === key);
      if (!i) return;
      state.open.push(i);
      state.tab = "open";
    }
    state.opened = key;
    render();
    document.getElementById(`i-${key}`)?.scrollIntoView({ block: "nearest" });
  }

  // ---------- Actions ----------
  async function busy(fn) {
    if (state.busy) return;
    state.busy = true;
    document.body.setAttribute("aria-busy", "true");
    try {
      await fn();
    } finally {
      state.busy = false;
      document.body.removeAttribute("aria-busy");
    }
  }

  $("issues").addEventListener("click", (ev) => {
    const head = ev.target.closest(".issue");
    if (head) {
      const key = Number(head.dataset.key);
      state.opened = state.opened === key ? null : key;
      history.replaceState(null, "", state.opened ? `#i-${key}` : location.pathname + location.search);
      renderIssues();
      return;
    }
    const box = ev.target.closest(".detail");
    if (!box) return;
    const i = find(Number(box.dataset.for));
    if (!i) return;
    const p = ev.target.closest("[data-p]");
    if (p) {
      const priority = i.priority === p.dataset.p ? null : p.dataset.p;
      const save = () =>
        busy(async () => {
          const r = await call("set_note", { repo: i.repo, number: i.number, priority });
          if (r.error) return failed(box.querySelector("[data-prio-field]"), save);
          await load();
        });
      save();
    } else if (ev.target.closest("[data-seen]")) {
      busy(async () => {
        const r = await call("mark_seen", { repo: i.repo, number: i.number });
        if (r.error) return toast(r.error);
        await load();
      });
    }
  });

  $("issues").addEventListener("input", (ev) => {
    const box = ev.target.closest("[data-note]") && ev.target.closest(".detail");
    if (box) state.drafts[Number(box.dataset.for)] = ev.target.value;
  });

  /** A field that couldn't save: a red border, and Couldn't save with Try again under it (#666). */
  function failed(field, retry) {
    if (!field?.isConnected) return toast("A change couldn't be saved. Try again.");
    field.classList.add("failed");
    field.querySelector(".field-error")?.remove();
    const line = document.createElement("div");
    line.className = "field-error";
    line.setAttribute("aria-live", "polite");
    const again = Object.assign(document.createElement("button"), { type: "button", textContent: "Try again" });
    again.addEventListener("click", (e) => {
      e.stopPropagation();
      field.classList.remove("failed");
      line.remove();
      retry();
    });
    line.append(Object.assign(document.createElement("span"), { textContent: "Couldn't save" }), again);
    field.append(line);
  }

  // The note saves when you leave it, with no Save button and no Saved line.
  function saveNote(area) {
    const box = area.closest(".detail");
    const i = box && find(Number(box.dataset.for));
    if (!i || area.value === (i.note ?? "")) return;
    const note = area.value;
    const field = area.closest(".field");
    field.classList.remove("failed");
    field.querySelector(".field-error")?.remove();
    call("set_note", { repo: i.repo, number: i.number, note }).then((r) => {
      if (r.error) return failed(field, () => saveNote(area));
      for (const x of [...state.attention, ...state.open]) if (x.key === i.key) x.note = note;
      if (state.drafts[i.key] === note) delete state.drafts[i.key];
      const side = document.querySelector(`#i-${i.key} .side`);
      side?.querySelector(".has-note")?.remove();
      if (side && note) side.insertAdjacentHTML("beforeend", '<span class="has-note">Note</span>');
    });
  }
  $("issues").addEventListener("focusout", (ev) => {
    const area = ev.target.closest("[data-note]");
    if (area) saveNote(area);
  });

  document.querySelector(".tabs").addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-tab]");
    if (!b) return;
    state.tab = b.dataset.tab;
    render();
  });
  $("repo-filter").addEventListener("change", (ev) => {
    state.repo = ev.target.value;
    renderIssues();
  });

  $("refresh").addEventListener("click", () =>
    busy(async () => {
      $("refresh").textContent = "Fetching…";
      const r = await call("refresh", {});
      $("refresh").textContent = "Refresh";
      if (r.error) return toast(r.error);
      const failed = r.result.follows.filter((f) => f.error);
      toast(failed.length ? `${plural(failed.length, "follow")} couldn't be fetched: see Following.` : "Fetched from GitHub.");
      await load();
    }),
  );
  $("all-seen").addEventListener("click", () =>
    busy(async () => {
      const r = await call("mark_seen", {});
      if (r.error) return toast(r.error);
      toast(`${plural(r.result.marked, "issue")} marked as seen.`);
      await load();
    }),
  );
  $("retry").addEventListener("click", load);

  /** owner/name, owner/name#12, or a github.com link to either. */
  function parseFollow(text) {
    const s = text.trim().replace(/^https?:\/\/(www\.)?github\.com\//i, "").replace(/\/+$/, "");
    const m = s.match(/^([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100}?)(?:(?:#|\/issues\/|\/pull\/)(\d+))?(?:\.git)?$/);
    return m ? { repo: `${m[1]}/${m[2]}`, number: m[3] ? Number(m[3]) : null } : null;
  }

  $("follow-form").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const what = parseFollow($("follow-what").value);
    $("follow-error").hidden = !!what;
    if (!what) {
      $("follow-error").textContent = "Write a repository as owner/name, an issue as owner/name#12, or paste its GitHub link.";
      return;
    }
    busy(async () => {
      $("follow-btn").textContent = "Following…";
      const r = what.number ? await call("follow_issue", { repo: what.repo, number: what.number }) : await call("follow_repo", { repo: what.repo });
      $("follow-btn").textContent = "Follow";
      if (r.error) {
        $("follow-error").hidden = false;
        $("follow-error").textContent = r.error;
        return;
      }
      $("follow-what").value = "";
      const f = r.result.follows[0];
      toast(f.error ? "Followed, but nothing came from GitHub yet: see below." : f.number ? "Following the issue." : `Following ${plural(f.issues, "open issue")}.`);
      await load();
    });
  });

  // A follow's ⋯ menu: one open at a time, closed by a click elsewhere or Escape.
  const menus = () => document.querySelectorAll("#follows .more-menu");
  const closeMenus = () => {
    for (const m of menus()) m.hidden = true;
    for (const b of document.querySelectorAll("#follows [data-more]")) b.setAttribute("aria-expanded", "false");
  };
  document.addEventListener("click", (ev) => {
    if (!ev.target.closest("#follows .more-wrap")) closeMenus();
  });
  $("follows").addEventListener("keydown", (ev) => {
    if (ev.key !== "Escape" || !ev.target.closest(".more-menu")) return;
    const btn = ev.target.closest(".more-wrap").querySelector("[data-more]");
    closeMenus();
    btn.focus();
  });

  /** A record's delete asks first, in a sheet of the page's own (not the browser's confirm()). */
  function askConfirm({ title, text }) {
    const d = $("confirm-dialog");
    $("cd-title").textContent = title;
    $("cd-text").textContent = text;
    $("cd-text").hidden = !text;
    d.returnValue = "";
    d.showModal();
    $("cd-cancel").focus();
    return new Promise((resolve) => d.addEventListener("close", () => resolve(d.returnValue === "ok"), { once: true }));
  }

  $("follows").addEventListener("click", async (ev) => {
    if (ev.target.closest("[data-refresh-now]")) return $("refresh").click();
    const more = ev.target.closest("[data-more]");
    if (more) {
      const menu = more.parentElement.querySelector(".more-menu");
      const open = menu.hidden;
      closeMenus();
      menu.hidden = !open;
      more.setAttribute("aria-expanded", String(open));
      if (open) menu.querySelector("button").focus();
      return;
    }
    const b = ev.target.closest("[data-unfollow]");
    if (!b) return;
    closeMenus();
    const what = b.dataset.number ? `${b.dataset.unfollow}#${b.dataset.number}` : b.dataset.unfollow;
    const n = Number(b.dataset.issues) || 0;
    const ok = await askConfirm({
      title: `Unfollow ${what}?`,
      text: b.dataset.number ? "The issue goes from the list. Your note and priority on it stay." : n ? `Its ${plural(n, "issue")} ${n === 1 ? "goes" : "go"} from the list. Your notes and priorities on them stay.` : "",
    });
    if (!ok) return;
    busy(async () => {
      const r = await call("unfollow", { repo: b.dataset.unfollow, ...(b.dataset.number ? { number: Number(b.dataset.number) } : {}) });
      if (r.error) return toast(r.error);
      toast(`Unfollowed ${what}`);
      await load();
    });
  });

  /** #i-<key>: open that issue (the widget's rows link here). */
  async function fromHash() {
    const m = location.hash.match(/^#i-(\d+)$/);
    if (m) await openKey(Number(m[1]));
  }
  window.addEventListener("hashchange", fromHash);

  load().then(fromHash);
})();
