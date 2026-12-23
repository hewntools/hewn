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
  const fmtWhen = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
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
          : "<span>Nothing changed since you last looked.</span>"
      : "<span>Follow a repository or an issue to begin.</span>";
    $("all-seen").hidden = !state.attention.some((i) => i.changes.length);
    $("refresh").hidden = state.follows.length === 0;
    const times = state.follows.map((f) => f.refreshed_at).filter(Boolean).sort();
    const failed = state.follows.filter((f) => f.error).length;
    const pending = state.follows.filter((f) => !f.refreshed_at && !f.error).length;
    $("fetched").hidden = !state.follows.length || unfetched(); // the line above already says to refresh
    $("fetched").textContent = [
      times.length ? `Fetched from GitHub ${fmtWhen.format(new Date(times[0]))}` : "Not fetched from GitHub yet",
      failed ? `${plural(failed, "follow")} couldn't be fetched: see Following` : "",
      pending ? `${plural(pending, "follow")} not fetched yet` : "",
    ]
      .filter(Boolean)
      .join(" · ");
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
          <span class="meta"><span class="at">${esc(i.repo)}#${i.number}</span>${why.length ? `<span class="why">${esc(why.join(" · "))}</span>` : ""}${prio ? `<span class="prio-inline">${prio}</span>` : ""}${labels}</span>
        </span>
        <span class="side">${prio}${i.note ? '<span class="has-note">Note</span>' : ""}</span>
      </button>
      ${open ? detail(i) : ""}
    </li>`;
  }

  function detail(i) {
    const facts = [
      i.state === "closed" ? (i.state_reason === "not_planned" ? "Closed as not planned" : "Closed") : "Open",
      i.author && `by ${esc(i.author)}`,
      i.milestone && `milestone ${esc(i.milestone)}`,
      plural(i.comments, "comment"),
      i.updated_at && `changed ${fmtDay.format(new Date(i.updated_at))}`,
    ].filter(Boolean);
    return `<div class="detail" data-for="${i.key}">
      ${i.changes.length ? `<ul class="changes" aria-label="Since you last looked">${i.changes.map((c) => `<li class="t-${TONE[c.kind]}"><i></i>${esc(c.text)}</li>`).join("")}</ul>` : ""}
      <p class="facts">${facts.join(" · ")}</p>
      <div class="field"><span id="p-${i.key}">Your priority</span>
        <div class="segmented prio-set" role="group" aria-labelledby="p-${i.key}">
          ${PRIORITIES.map((p) => `<button type="button" data-p="${p}" aria-pressed="${i.priority === p}">${PRIO_WORD[p]}</button>`).join("")}
        </div>
      </div>
      <label class="field"><span>Your note (stays here, GitHub never sees it)</span>
        <textarea maxlength="2000" data-note>${esc(state.drafts[i.key] ?? i.note)}</textarea>
      </label>
      <div class="acts">
        <button type="button" class="primary" data-save>Save note</button>
        ${i.changes.length ? '<button type="button" data-seen>Looked at</button>' : ""}
        ${i.url ? `<a class="btn" href="${esc(i.url)}" target="_blank" rel="noopener">Open on GitHub</a>` : ""}
        <span class="saved" data-saved hidden>Saved</span>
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
      ? "<strong>Nothing followed yet</strong><p>Under Following, add a repository (owner/name) or one issue. Its open issues come through the GitHub connection, and from then on what changes in them shows here.</p>"
      : unfetched()
        ? "<strong>Not fetched yet</strong><p>What you follow hasn't been fetched from GitHub yet. Press Refresh to fetch it, and its open issues show here.</p>"
        : state.tab === "attention"
          ? "<strong>All caught up</strong><p>Nothing changed since you last looked, and nothing open is marked urgent or high.</p>"
          : "<strong>No open issues</strong><p>None of what you follow has an open issue just now.</p>";
  }

  function renderFollows() {
    $("follows").innerHTML = state.follows
      .map((f) => {
        const what = f.number ? `${f.repo}#${f.number}` : f.repo;
        const how = f.error
          ? `<span class="state bad">Couldn't fetch: ${esc(f.error)}</span>`
          : !f.refreshed_at
            ? `<span class="state">Not fetched yet · <button type="button" class="link" data-refresh-now aria-label="Refresh everything you follow">Refresh</button></span>`
            : `<span class="state">${f.number ? "One issue" : plural(f.issues, "open issue")}${f.refreshed_at ? ` · fetched ${fmtWhen.format(new Date(f.refreshed_at))}` : ""}</span>`;
        return `<li><span class="what">${esc(what)}</span>${how}<button type="button" class="sm" data-unfollow="${esc(f.repo)}"${f.number ? ` data-number="${f.number}"` : ""}>Unfollow</button></li>`;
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
      busy(async () => {
        const r = await call("set_note", { repo: i.repo, number: i.number, priority });
        if (r.error) return toast(r.error);
        await load();
      });
    } else if (ev.target.closest("[data-save]")) {
      const note = box.querySelector("[data-note]").value;
      busy(async () => {
        const r = await call("set_note", { repo: i.repo, number: i.number, note });
        if (r.error) return toast(r.error);
        delete state.drafts[i.key];
        await load();
        const saved = document.querySelector(`.detail[data-for="${i.key}"] [data-saved]`);
        if (saved) saved.hidden = false;
      });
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
      toast(`${plural(r.result.marked, "issue")} looked at.`);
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

  $("follows").addEventListener("click", (ev) => {
    if (ev.target.closest("[data-refresh-now]")) return $("refresh").click();
    const b = ev.target.closest("[data-unfollow]");
    if (!b) return;
    const what = b.dataset.number ? `${b.dataset.unfollow}#${b.dataset.number}` : b.dataset.unfollow;
    if (!confirm(`Stop following ${what}? Its issues go from this list; your notes and priorities stay.`)) return;
    busy(async () => {
      const r = await call("unfollow", { repo: b.dataset.unfollow, ...(b.dataset.number ? { number: Number(b.dataset.number) } : {}) });
      if (r.error) return toast(r.error);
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
