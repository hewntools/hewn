// SPDX-License-Identifier: Apache-2.0
// Issue Tracker's page (#681): one page. How many need you, the follow box, then Needs you and Open; Closed and
// Following are chips that open their lists. A row needs you when someone mentioned you, or replied after your last
// comment; its ✓ takes it off until they do again. A tap on a row opens your priority and note under it.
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
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);
  const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  // Priority as bars: low 1, normal 2, high 3, urgent 4.
  const LEVELS = ["low", "normal", "high", "urgent"];
  const WORD = { low: "Low", normal: "Normal", high: "High", urgent: "Urgent" };
  const fmtWhen = new Intl.DateTimeFormat(globalThis.hewn?.locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: globalThis.hewn?.timeZone });
  // Hewn's pixel ⋯: three pixels across the middle of a 5×5 cell.
  const MORE_GLYPH = `<svg class="btn-glyph" viewBox="0 0 5 5" shape-rendering="crispEdges" aria-hidden="true"><rect x="0" y="2" width="1" height="1"/><rect x="2" y="2" width="1" height="1"/><rect x="4" y="2" width="1" height="1"/></svg>`;
  const GH = `<svg class="ghm" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"/></svg><span class="ne" aria-hidden="true"><svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 2H2.5v7.5H10V7M7 2h3v3M10 2 5.5 6.5"/></svg></span>`;

  const state = {
    needs: [],
    issues: [], // every one kept, open and closed
    follows: [],
    opened: null, // the key of the issue opened under its row
    panel: null, // "closed" or "following"
  };

  /** One plain line for each action that failed, named by what was asked. The load lines sit beside a Try again button. */
  const SAID = {
    needs_attention: "Your issues couldn't be loaded.",
    list_issues: "Your issues couldn't be loaded.",
    list_follows: "Your issues couldn't be loaded.",
    set_note: "The change couldn't be saved.",
    mark_seen: "The issue couldn't be marked as seen.",
    refresh: "GitHub couldn't be read.",
    unfollow: (input) => (input?.number ? "The issue couldn't be unfollowed." : "The repository couldn't be unfollowed."),
    follow_issue: "The issue couldn't be followed.",
    follow_repo: "The repository couldn't be followed.",
  };

  async function call(operation, input) {
    try {
      const out = await hewn.call(operation, input);
      if (!out || out.error) {
        // The platform's own words (an operation and a raw error) are for the log; the page says one plain line.
        console.warn(operation, out && out.message);
        const said = SAID[operation];
        return { error: (typeof said === "function" ? said(input) : said) ?? "That didn't work." };
      }
      return { result: out.result };
    } catch {
      return { error: "Couldn't reach Issue Tracker just now." };
    }
  }

  function toast(text, action) {
    const t = document.createElement("div");
    t.className = "toast";
    t.setAttribute("role", "status");
    t.append(Object.assign(document.createElement("span"), { textContent: text }));
    if (action) {
      const b = Object.assign(document.createElement("button"), { type: "button", className: "sm", textContent: action.label });
      b.addEventListener("click", () => { t.remove(); action.run(); });
      t.append(b);
    }
    $("toasts").append(t);
    setTimeout(() => t.remove(), action ? 7000 : 4500);
  }

  // ---------- Loading ----------
  async function load() {
    const [n, a, f] = await Promise.all([call("needs_attention", {}), call("list_issues", { state: "all" }), call("list_follows", {})]);
    const err = n.error || a.error || f.error;
    $("load-error").hidden = !err;
    // A load that failed (#653): the notice and the Follow box, no count and no rows still loading.
    $("hero").hidden = !!err;
    $("lists").hidden = !!err;
    if (err) {
      $("load-error-text").textContent = err;
      return;
    }
    state.needs = n.result.issues;
    state.issues = a.result.issues;
    state.follows = f.result.follows;
    render();
  }

  /** Something is followed, and none of it was fetched or failed yet. */
  const unfetched = () => state.follows.length > 0 && state.follows.every((x) => !x.refreshed_at && !x.error);
  const find = (key) => state.issues.find((i) => i.key === key);
  /** Nothing needs you as far as was read, but mentions and replies weren't checked (the GitHub account couldn't be read). */
  const unchecked = () => state.needs.length === 0 && state.follows.some((x) => x.unread);

  // ---------- Drawing ----------
  function renderTop() {
    const n = state.needs.length;
    // Mentions and replies not checked: no count at all, and Needs you says why.
    const unread = unchecked();
    $("hero").hidden = unread;
    $("count").textContent = unfetched() ? "–" : String(n);
    $("count-word").textContent = n === 1 ? "needs you" : "need you";
    $("hero").classList.toggle("calm", n === 0 && !unread);
    // Unchecked mentions are said once, in Needs you, below: they aren't a read that failed.
    const failed = state.follows.filter((x) => x.error && !x.unread);
    const reasons = [...new Set(failed.map((x) => BEFORE[x.error] ?? x.error))];
    // One reason for the whole connection that all that failed share is said as it is; one about a follow ("It isn't on
    // GitHub…"), or several, by how many follows weren't read, as Following names each.
    const wide = reasons.length === 1 && WIDE.includes(reasons[0]);
    // The sample data's follows, none read from GitHub yet (#884).
    const sampleOnly = state.follows.some((x) => x.sample) && !state.follows.some((x) => x.sample !== "made_up" && x.refreshed_at);
    // Sample follows read quietly before GitHub is set up: the sample line stays, and no notice (by hand, the notice).
    const quiet = sampleOnly && wide && reasons[0] === WIDE[0] && !byHand;
    if (!readFailed) fetchFailed(!failed.length || quiet ? "" : wide ? reasons[0] : `${plural(failed.length, "follow")} couldn't be read from GitHub.`);
    $("foot").hidden = state.follows.length === 0;
    // Only a line that needs you: sample issues, or a read older than twice the schedule, a day (Issue Tracker suggests none).
    const last = lastRead();
    $("fetched").textContent = sampleOnly ? "These are sample issues until GitHub is read." : last && Date.now() - last > 2 * STALE_MS ? `GitHub read ${readAgo(last)}.` : "";
  }

  /** The lines kept before 0.5.0, each with its step: read as the line that replaced it until the next read. */
  const BEFORE = {
    "The GitHub connection isn't set up yet: give it a secret under Connections.": "The GitHub connection isn't set up yet.",
    "GitHub refused the secret, so replace it in Connections.": "GitHub refused the GitHub secret (Token).",
  };
  /** The kept reasons about the GitHub connection itself, not one follow: the notice says them as they are. */
  const WIDE = ["The GitHub connection isn't set up yet.", "GitHub refused the GitHub secret (Token).", "GitHub is asking to wait a while before it's read again.", "GitHub couldn't be reached.", "GitHub couldn't be read."];

  /** How long after a read GitHub is read again on open, and the line says when it was: a day, with no schedule to go by. */
  const STALE_MS = 24 * 3600 * 1000;
  /** When GitHub was last read, by the follow read most recently; null before any. */
  const lastRead = () => Math.max(0, ...state.follows.map((x) => (x.refreshed_at ? new Date(x.refreshed_at).getTime() : 0))) || null;

  /** A read that failed as a whole (the call itself), shown until the next read: it stands over what the follows say. */
  let readFailed = false;
  /** The notice above the lists for a failed read, by hand or on its own (none for ""): what was read last stays under it. */
  function fetchFailed(line) {
    $("fetch-error").hidden = !line;
    $("fetch-error-text").textContent = line;
    sayNamed($("fetch-error-text"), line);
    $("fetch-error").classList.toggle("named", !!window.hewnCapRef && line.includes("GitHub"));
    const go = $("go-connection");
    if (window.hewnCapRef && !go.querySelector(".cap-ref")) go.replaceChildren("Go to ", inName(window.hewnCapRef("GitHub", GITHUB), " connection"));
  }

  const bars = (p) => `<span class="pri" title="${p ? `${WORD[p]} priority` : ""}" aria-label="${p ? `${WORD[p]} priority` : ""}">${LEVELS.map((_, k) => `<i class="${k <= LEVELS.indexOf(p) ? "on" : ""}"></i>`).join("")}</span>`;

  function row(i, { needs = false } = {}) {
    const open = state.opened === i.key;
    const meta = [
      `<span class="ref">${esc(i.repo)}#${i.number}</span>`,
      i.pull_request ? '<span class="kind">pull request</span>' : "",
      ...i.labels.slice(0, 3).map((l) => `<span class="lb">${esc(l)}</span>`),
      needs ? `<span class="why">${esc(i.why)}</span>` : "",
      i.state === "closed" ? closedMark(i.state_reason) : "",
    ].join("");
    return `<li id="i-${i.key}" class="${needs ? "needs" : ""}${i.state === "closed" ? " closed" : ""}" data-key="${i.key}">
      <span class="flag" aria-hidden="true"></span>
      <div class="row">
        <button type="button" class="open-btn" data-open aria-expanded="${open}"><span class="t">${esc(i.title)}</span><span class="m">${meta}</span></button>
        ${i.priority ? bars(i.priority) : ""}
        ${needs ? `<button type="button" class="seen" data-seen aria-label="Mark as seen" title="Mark as seen">✓</button>` : ""}
        <a class="gh" href="${esc(i.url)}" target="_blank" rel="noopener noreferrer" aria-label="Open on GitHub" title="Open on GitHub">${GH}</a>
      </div>
      ${open ? opened(i) : ""}
    </li>`;
  }

  /** A closed one says so: in GitHub's purple, or grey when it wasn't done (not planned, a duplicate). */
  function closedMark(reason) {
    if (reason === "not_planned" || reason === "duplicate") return `<span class="not-done">${reason === "duplicate" ? "Duplicate" : "Not planned"}</span>`;
    return `<span class="shut">${reason === "merged" ? "Merged" : "Closed"}</span>`;
  }

  function opened(i) {
    const at = LEVELS.indexOf(i.priority);
    const facts = [
      i.state === "closed" ? (i.state_reason === "not_planned" ? "Closed as not planned" : i.state_reason === "merged" ? "Merged" : "Closed") : "Open",
      i.author && `By ${esc(i.author)}`,
      i.milestone && `Milestone ${esc(i.milestone)}`,
      plural(i.comments, "comment"),
    ].filter(Boolean).map((f) => `<span>${f}</span>`);
    return `<div class="opened" data-for="${i.key}">
      <p class="facts">${facts.join("")}</p>
      <div class="pri-set"><span class="field-label" id="p-${i.key}">Priority</span>
        <span class="bars" role="group" aria-labelledby="p-${i.key}">${LEVELS.map((p, k) => `<button type="button" data-p="${p}" class="${k <= at ? "on" : ""}" aria-pressed="${i.priority === p}" aria-label="${WORD[p]}" title="${WORD[p]}"></button>`).join("")}</span>
        <span class="word">${i.priority ? WORD[i.priority] : "None"}</span>
      </div>
      <label class="field"><span class="field-label">Note</span><textarea maxlength="2000" data-note>${esc(i.note)}</textarea></label>
    </div>`;
  }

  function render() {
    renderTop();
    const needKeys = new Set(state.needs.map((i) => i.key));
    const open = state.issues.filter((i) => i.state === "open" && !needKeys.has(i.key));
    const closed = state.issues.filter((i) => i.state === "closed");
    let html = "";
    if (state.follows.length === 0) {
      html = '<div class="first-run"><strong>Nothing followed yet</strong>Follow a repository, an issue or a pull request to see what needs you.</div>';
    } else if (unfetched()) {
      html = '<div class="first-run"><strong>Not read from GitHub yet.</strong></div>';
    } else {
      html += '<h2 class="sec">Needs you</h2>';
      html += state.needs.length
        ? `<ul class="list">${state.needs.map((i) => row({ ...find(i.key), ...i }, { needs: true })).join("")}</ul>`
        : unchecked()
          ? `<ul class="list"><li><p class="empty-line needs-why">${LOGIN_UNKNOWN[0]}</p><p class="empty-line needs-why">${LOGIN_UNKNOWN[1]}</p></li></ul>`
          : '<ul class="list"><li><p class="empty-line">Nothing needs you.</p></li></ul>';
      html += `<h2 class="sec">Open <span>${open.length}</span></h2>`;
      html += open.length ? `<ul class="list">${open.map((i) => row(i)).join("")}</ul>` : '<ul class="list"><li><p class="empty-line">No other open issues.</p></li></ul>';
    }
    if (state.follows.length) {
      html += `<div class="chips">
        <button type="button" class="chip plain" data-panel="closed" aria-pressed="${state.panel === "closed"}" aria-controls="panel">Closed ${closed.length}</button>
        <button type="button" class="chip plain" data-panel="following" aria-pressed="${state.panel === "following"}" aria-controls="panel">Following ${state.follows.length}</button>
      </div>`;
      html += `<div class="panel" id="panel">${state.panel === "closed" ? closedList(closed) : state.panel === "following" ? followList() : ""}</div>`;
    }
    $("lists").innerHTML = html;
    // A follow's reason, and why mentions weren't checked: "GitHub" with its glyph, "Connections" a link.
    for (const bad of $("lists").querySelectorAll(".follows .state.bad, .needs-why")) sayNamed(bad, bad.textContent);
    if (state.opened !== null) wireNote(state.opened);
  }

  /** Needs you when the GitHub account isn't known: the fact, then the step, each a line of its own. */
  const LOGIN_UNKNOWN = ["Your GitHub account couldn't be read.", "Check the GitHub secret under Connections."];
  const GITHUB = { glyph: "#...#/#####/#####/.###./##.#.", hue: 215, saturation: 0 };
  /**
   * A follow's kept reason in `el`: "GitHub" drawn with its glyph and "Connections" a link to the GitHub connection's
   * page in Hewn. It takes the app's own plain lines only (the server keeps no other), so no other "GitHub" or
   * "Connections" gets drawn or linked.
   */
  function sayNamed(el, line) {
    if (!window.hewnCapRef) return;
    let drawn = false; // the glyph once, on the first "GitHub"
    el.replaceChildren(
      ...line.split(/(GitHub|Connections)/).map((part) => {
        if (part === "GitHub" && !drawn) return (drawn = true), window.hewnCapRef("GitHub", GITHUB);
        if (part !== "Connections") return part;
        const a = document.createElement("a");
        a.href = "/#/c/github";
        a.textContent = "Connections";
        return a;
      }),
    );
  }

  const closedList = (closed) =>
    closed.length ? `<ul class="list">${closed.map((i) => row(i)).join("")}</ul>` : '<ul class="list"><li><p class="empty-line">Nothing closed yet.</p></li></ul>';

  function followList() {
    return `<ul class="list follows">${state.follows
      .map((f) => {
        const what = f.number ? `${f.repo}#${f.number}` : f.repo;
        const how = f.error
          ? `<span class="state bad">${esc(f.error)}</span>`
          : !f.refreshed_at
            ? '<span class="state">Not fetched yet</span>'
            : `<span class="state"><span>${f.number ? "One issue" : plural(f.issues, "open issue")}</span><span>Fetched ${esc(fmtWhen.format(new Date(f.refreshed_at)))}</span></span>`;
        // Unfollow is in the row's ⋯ menu, and asks first.
        return `<li><div class="row"><span class="what"><b>${esc(what)}</b>${how}</span><span class="more-wrap"><button type="button" class="ghost sm icon-only" data-more aria-haspopup="menu" aria-expanded="false" aria-label="More for ${esc(what)}">${MORE_GLYPH}</button><span class="menu more-menu" role="menu" hidden><button type="button" class="menu-item danger" role="menuitem" data-unfollow="${esc(f.repo)}"${f.number ? ` data-number="${f.number}"` : ""}>Unfollow…</button></span></span></div></li>`;
      })
      .join("")}</ul>`;
  }

  // ---------- The note: saves when it's left (forms B), red with Try again when it couldn't ----------
  function wireNote(key) {
    const box = document.querySelector(`.opened[data-for="${key}"]`);
    const i = find(key);
    if (!box || !i) return;
    const area = box.querySelector("[data-note]");
    const field = area.closest(".field");
    let saved = i.note;
    const save = async () => {
      const note = area.value.trim();
      if (note === saved) return;
      field.classList.remove("failed");
      field.querySelector(".field-error")?.remove();
      const r = await call("set_note", { repo: i.repo, number: i.number, note });
      if (r.error) {
        if (!field.isConnected) return toast("The note didn't save, so open the issue and try again.");
        field.classList.add("failed");
        const line = Object.assign(document.createElement("div"), { className: "field-error" });
        const again = Object.assign(document.createElement("button"), { type: "button", textContent: "Try again" });
        again.addEventListener("click", save);
        line.append(Object.assign(document.createElement("span"), { textContent: "Couldn't save." }), again);
        field.append(line);
        return;
      }
      saved = note;
      i.note = note;
    };
    area.addEventListener("blur", save);
  }
  // A note being written when the page goes away is saved too.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") document.activeElement?.matches?.("[data-note]") && document.activeElement.blur();
  });

  // ---------- Actions ----------
  $("lists").addEventListener("click", async (ev) => {
    const li = ev.target.closest("li[data-key]");
    const panel = ev.target.closest("[data-panel]");
    if (panel) {
      state.panel = state.panel === panel.dataset.panel ? null : panel.dataset.panel;
      return render();
    }
    const more = ev.target.closest("[data-more]");
    if (more) {
      const menu = more.nextElementSibling;
      const open = menu.hidden;
      closeMenus();
      menu.hidden = !open;
      more.setAttribute("aria-expanded", String(open));
      if (open) menu.querySelector("button")?.focus();
      return;
    }
    const unf = ev.target.closest("[data-unfollow]");
    if (unf) {
      closeMenus();
      const repo = unf.dataset.unfollow;
      const number = unf.dataset.number ? Number(unf.dataset.number) : null;
      const what = number ? `${repo}#${number}` : repo;
      const ok = await askConfirm({
        title: `Unfollow ${what}?`,
        text: number ? "It goes from this page." : "The issues go from this page.",
      });
      if (ok) await unfollow(repo, number);
      return;
    }
    if (!li) return;
    const key = Number(li.dataset.key);
    const i = find(key);
    if (!i) return;
    if (ev.target.closest("[data-open]")) {
      state.opened = state.opened === key ? null : key;
      history.replaceState(null, "", state.opened ? `#i-${key}` : location.pathname + location.search);
      return render();
    }
    if (ev.target.closest("[data-seen]")) {
      const r = await call("mark_seen", { repo: i.repo, number: i.number });
      if (r.error) return toast(r.error);
      return load();
    }
    const p = ev.target.closest("[data-p]");
    if (p) {
      const priority = i.priority === p.dataset.p ? null : p.dataset.p;
      const r = await call("set_note", { repo: i.repo, number: i.number, priority });
      if (r.error) return toast(r.error);
      await load();
    }
  });

  document.addEventListener("click", (ev) => {
    if (ev.target.closest("#refresh")) refresh(true);
    if (!ev.target.closest(".more-wrap")) closeMenus();
  });
  document.addEventListener("keydown", (ev) => {
    if (ev.key !== "Escape") return;
    const open = document.querySelector(".more-menu:not([hidden])");
    if (!open) return;
    closeMenus();
    open.previousElementSibling.focus();
  });

  function closeMenus() {
    for (const m of document.querySelectorAll(".more-menu")) {
      m.hidden = true;
      m.previousElementSibling?.setAttribute("aria-expanded", "false");
    }
  }

  /** Asks first, in the app's own sheet (not the browser's confirm()). */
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
  $("retry").addEventListener("click", load);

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
  let fetching = false;
  /** Whether the last read was by hand: a quiet one that finds GitHub not set up leaves the sample follows quiet. */
  let byHand = false;
  /** A read of GitHub: Refresh waits with the loader meanwhile, and nothing else moves; a failure is the notice, never a toast. */
  async function refresh(hand = false) {
    if (fetching) return;
    fetching = true;
    byHand = hand;
    reading(true);
    const r = await call("refresh", {});
    fetching = false;
    reading(false);
    readFailed = !!r.error;
    if (r.error) return fetchFailed(r.error);
    await load();
  }
  $("fetch-retry").addEventListener("click", () => refresh(true));

  async function unfollow(repo, number) {
    const what = number ? `${repo}#${number}` : repo;
    const r = await call("unfollow", { repo, ...(number ? { number } : {}) });
    if (r.error) return toast(r.error);
    toast(`Stopped following ${what}.`, {
      label: "Undo",
      run: async () => {
        const back = number ? await call("follow_issue", { repo, number }) : await call("follow_repo", { repo });
        if (back.error) toast(back.error);
        await load();
      },
    });
    await load();
  }

  /** owner/name, owner/name#12, or a github.com link to either. */
  function parseFollow(text) {
    const s = text.trim().replace(/^https?:\/\/(www\.)?github\.com\//i, "").replace(/\/+$/, "");
    const m = s.match(/^([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100}?)(?:(?:#|\/issues\/|\/pull\/)(\d+))?(?:\.git)?$/);
    return m ? { repo: `${m[1]}/${m[2]}`, number: m[3] ? Number(m[3]) : null } : null;
  }

  $("follow-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const what = parseFollow($("follow-what").value);
    $("follow-error").hidden = !!what;
    if (!what) {
      $("follow-error").textContent = "Write a repository as owner/name, or paste a GitHub link to a repository, an issue or a pull request.";
      return;
    }
    $("follow-btn").disabled = true;
    $("follow-btn").textContent = "Following…";
    const r = what.number ? await call("follow_issue", { repo: what.repo, number: what.number }) : await call("follow_repo", { repo: what.repo });
    $("follow-btn").disabled = false;
    $("follow-btn").textContent = "Follow";
    if (r.error) {
      $("follow-error").hidden = false;
      $("follow-error").textContent = r.error;
      return;
    }
    $("follow-what").value = "";
    const f = r.result.follows[0];
    toast(f.error ? "Followed, but nothing came from GitHub yet: see Following." : f.number ? "Following it." : `Following ${plural(f.issues, "open issue")}.`);
    await load();
  });

  /** #i-<key>: open that issue (the widget's rows link here). */
  async function fromHash() {
    const m = location.hash.match(/^#i-(\d+)$/);
    if (!m) return;
    const key = Number(m[1]);
    const i = find(key);
    if (!i) return;
    if (i.state === "closed") state.panel = "closed";
    state.opened = key;
    render();
    document.getElementById(`i-${key}`)?.scrollIntoView({ block: "nearest" });
  }
  window.addEventListener("hashchange", fromHash);

  // On open: GitHub is read quietly when what's followed was read longer ago than a day, or not yet.
  load().then(async () => {
    fromHash();
    const last = lastRead();
    if (state.follows.length && (last === null || Date.now() - last > STALE_MS)) await refresh();
  });
})();
