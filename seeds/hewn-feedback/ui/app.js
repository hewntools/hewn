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
  const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const fmtDay = new Intl.DateTimeFormat(globalThis.hewn?.locale, { day: "numeric", month: "short", timeZone: globalThis.hewn?.timeZone });
  /** The screen looks at GitHub when it opens, at most this often: the listing's suggested schedule, hourly (a page can't read the owner's own). */
  const LOOK_EVERY_MS = 60 * 60_000;
  /** How long after a draft's GitHub page was opened from here the page looks for its issue each time it's looked at again. */
  const POSTED_MS = 30 * 60_000;
  /** While Post can't post from here, the page asks at most this often (check_posting, nothing else) whether it can now. */
  const LOOK_FOR_POSTING_MS = 5_000;
  /** What's typed is kept as a draft this long after the last key. */
  const KEEP_MS = 700;
  /** Where posting goes, and the same address rule as the app's post_link: never a link from anywhere else. */
  const NEW_ISSUE = "https://github.com/hewntools/hewn/issues/new";
  const MAX_URL = 7000;
  const PASTE = "(The text is on your clipboard, from Hewn Feedback: paste it here, in place of this line.)";
  const TONE = { opened: "open", reopened: "open", closed: "closed", comments: "new", labels: "label", milestone: "label", title: "label" };

  /** An element. Strings become text nodes, never markup: titles, labels and names come from GitHub, written by anyone. */
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs ?? {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else if (k === "class") el.className = v;
      else el.setAttribute(k, v === true ? "" : String(v));
    }
    for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    return el;
  }
  /** The GitHub connection, named with its glyph (its icon.svg and hue: test/seeds.test.ts holds them to it). */
  const GITHUB = { glyph: "#...#/#####/#####/.###./##.#.", hue: 215, saturation: 0 };
  /** One of the app's own lines, with "GitHub" drawn with its glyph and "Connections" a link to the GitHub connection. */
  /** A line with "GitHub" drawn with its glyph once, on the first (the second is part of "GitHub secret"), and "Connections" a link. */
  const named = (line) => {
    let drawn = false;
    return line.split(/(GitHub|Connections)/).map((part) =>
      part === "GitHub" && window.hewnCapRef && !drawn ? ((drawn = true), window.hewnCapRef("GitHub", GITHUB)) : part === "Connections" ? h("a", { href: "/#/c/github" }, "Connections") : part,
    );
  };
  const githubConnection = (size = 20) => ["the ", window.hewnCapRef("GitHub", { ...GITHUB, size }), " connection"];
  /** An issue's mark: open, closed (done) or closed as not planned, as GitHub tells them apart. */
  const issueMark = (i) => (i.state === "closed" && i.state_reason === "not_planned" ? "closed np" : i.state);
  const mark = (kind, label) => h("span", { class: `mk ${kind}`, role: label ? "img" : null, "aria-label": label ?? null, "aria-hidden": label ? null : "true" });

  const state = {
    data: null,
    box: 0, // which box this is: a new one each time a draft opens, posts or is deleted
    ids: {}, // the draft each box became, by box
    keeping: Promise.resolve(), // the saves of what's typed, one after the other
    timer: 0,
    dirty: false, // typed since the last keep
    busy: false,
    posting: false,
    postingChecked: false, // this page asked whether Post can post from here (refresh or check_posting)
    confirmWords: null, // post_issue's confirm words, from the manifest
  };

  /** One plain line for each action that failed. */
  const SAID = {
    add_draft: "The draft couldn't be kept.",
    update_draft: "The draft couldn't be kept.",
    delete_draft: "The draft couldn't be deleted.",
    mark_opened: "That didn't work.",
    refresh: "GitHub couldn't be read.",
    mark_seen: "That didn't work.",
    list_feedback: "Your feedback couldn't be loaded.",
    post_issue: "The issue couldn't be posted.",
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
      return { error: "Hewn couldn't be reached." };
    }
  }

  /** A short line; with an action (Undo), a button beside it, and longer to reach. */
  function toast(text, action) {
    const t = h("div", { class: "toast", role: "status" }, h("span", {}, text));
    if (action) t.append(h("button", { type: "button", class: "sm", onclick: () => (t.remove(), action.run()) }, action.label));
    $("toasts").append(t);
    setTimeout(() => t.remove(), action ? 7000 : 4500);
  }

  // ---------- The box: a subject and a body, as on GitHub ----------
  const typed = () => ({ title: $("subject").value.trim().slice(0, 256), body: $("body").value.trim() });
  /** What's kept: a body with no subject yet is kept too, titled by its first line until a subject is typed. */
  const toKeep = () => {
    const t = typed();
    return { title: t.title || (t.body.split("\n")[0] ?? "").trim().slice(0, 256), body: t.body };
  };
  const empty = () => !$("subject").value && !$("body").value;
  /** GitHub's New issue address for what's in the box, as post_link makes it for a draft. */
  function postLink({ title, body }) {
    const base = `${NEW_ISSUE}?title=${encodeURIComponent(title)}`;
    const full = `${base}&body=${encodeURIComponent(body)}`;
    const fits = full.length <= MAX_URL;
    return { url: fits ? full : `${base}&body=${encodeURIComponent(PASTE)}`, fits, text: body };
  }

  /** The draft in the box now: its id, or null while it's new. */
  const boxDraft = () => state.ids[state.box] ?? null;

  /**
   * The box holds a draft the sample data wrote, as it was written: made up, so it isn't posted. Once changed it is the
   * owner's (update_draft), and posts as any other.
   */
  function sampleInBox() {
    const d = state.data?.drafts.find((x) => x.id === boxDraft());
    if (!d?.sample) return false;
    const { title, body } = toKeep();
    return title === d.title && body === d.body;
  }
  function refuseSample() {
    $("after").textContent = "Change this sample draft before posting it, or remove the sample data.";
    $("after").hidden = false;
  }

  /**
   * Keep what's typed: a new draft, the box's draft changed, or gone when the box is emptied. What's in the box is read
   * now; the saves run one after the other, each for the box it was typed in, so a late one never lands in the next box.
   */
  function keep() {
    clearTimeout(state.timer);
    state.dirty = false;
    const box = state.box;
    const { title, body } = toKeep();
    state.keeping = state.keeping.then(async () => {
      const id = state.ids[box] ?? null;
      if (!title) {
        if (id === null) return;
        await call("delete_draft", { id });
        state.ids[box] = null;
      } else {
        const r = id === null ? await call("add_draft", { title, body }) : await call("update_draft", { id, title, body });
        if (r.error) return void toast(r.error);
        state.ids[box] = r.result.id;
      }
      await load();
    });
    return state.keeping;
  }

  /**
   * What's missing for Post to post from here, as one sentence: the sign-in on the GitHub connection, and Hewn Feedback
   * being allowed to post (its optional post_access and create_issue, turned down at install), each a link to where it's
   * done. Without that allowance the page can't tell whether the sign-in is done, so it names both.
   */
  function drawSetup() {
    const allowed = state.postingAllowed !== false;
    if ($("post-setup").dataset.allowed === String(allowed)) return;
    $("post-setup").dataset.allowed = String(allowed);
    const signIn = [h("a", { href: "/#/c/github" }, "Sign in"), " on ", ...githubConnection(14)];
    $("post-setup").replaceChildren(...signIn, ...(allowed ? [] : [" and ", h("a", { href: "/#/c/hewn-feedback" }, "allow posting"), " in Info"]), " to post from Hewn.");
  }

  /** Whether Hewn Feedback may post through the GitHub connection: neither post_access nor create_issue waits to be allowed. */
  async function lookForAllowance() {
    const m = await hewn.manifest().catch(() => null);
    const waiting = [...(m?.status?.pendingGrants ?? []), ...(m?.status?.declinedGrants ?? [])];
    state.confirmWords = m?.operations?.find((o) => o.name === "post_issue" && o.version === 1)?.confirm ?? state.confirmWords;
    state.postingAllowed = !waiting.some((g) => /^capability:github\/(post_access|create_issue)@/.test(g));
  }

  function drawBox() {
    const parts = typed();
    const link = postLink(parts);
    // With the GitHub secret (Post), Post makes the issue from here; else GitHub's page opens.
    const direct = state.data?.post?.direct === true;
    $("too-long").hidden = direct || link.fits || !parts.title;
    $("post").hidden = direct;
    $("post").href = link.url;
    $("post").setAttribute("aria-disabled", parts.title ? "false" : "true");
    $("post-direct").hidden = !direct;
    $("post-direct").setAttribute("aria-disabled", parts.title && !state.posting ? "false" : "true");
    $("posts-as").hidden = !direct;
    $("posts-as").textContent = direct && state.data.post.login ? `Posts as @${state.data.post.login} on hewntools/hewn.` : "Posts on hewntools/hewn.";
    // Not yet: the one step that turns on Post from here, on the GitHub connection page (with the GitHub connection
    // there; without it, the page's other line says following needs it). Only once this page asked whether Post can
    // post from here: a sign-in done since the page last looked never shows as not done while it asks.
    const setup = !direct && state.data?.github?.status === "ok" && state.postingChecked;
    $("post-setup").hidden = !setup;
    if (setup) drawSetup();
    // Only a kept draft: typed text not kept yet has nothing to undo to.
    $("delete-draft").hidden = boxDraft() === null;
  }

  function onType() {
    state.dirty = true;
    if ($("subject").value.trim()) {
      $("subject-field").classList.remove("failed");
      $("subject-error").hidden = true;
    }
    $("after").hidden = true;
    drawBox();
    clearTimeout(state.timer);
    state.timer = setTimeout(keep, KEEP_MS);
  }

  function openDraft(d) {
    if (state.dirty) keep();
    state.box++;
    state.ids[state.box] = d.id;
    // A draft kept with no subject is titled by its body's first line: that line stays in the body alone, not in both.
    $("subject").value = d.title === (d.body.split("\n")[0] ?? "").trim().slice(0, 256) ? "" : d.title;
    $("body").value = d.body;
    $("after").hidden = true;
    drawBox();
    render();
    $("subject").focus();
  }

  function newDraft() {
    state.box++;
    $("subject").value = "";
    $("body").value = "";
    drawBox();
    render();
    $("subject").focus();
  }

  /**
   * Post on GitHub: the link opens GitHub's page; the clipboard write happens in the press itself, or not at all. The
   * draft goes to Drafts until its issue is matched, and the box starts a new one.
   */
  function post(e) {
    const parts = typed();
    if (!parts.title) {
      e.preventDefault();
      $("subject-field").classList.add("failed");
      $("subject-error").hidden = false;
      $("subject").focus();
      return;
    }
    if (sampleInBox()) {
      e.preventDefault();
      return refuseSample();
    }
    const link = postLink(parts);
    $("post").href = link.url;
    // The box keeps the text until the clipboard has it: a failed write leaves it there to copy.
    const copied = link.fits ? Promise.resolve(true) : (navigator.clipboard?.writeText(link.text) ?? Promise.reject()).then(() => true, () => (toast("The text couldn't go on the clipboard: copy it from the box."), false));
    // Too long for GitHub's address: what to do with the text on the clipboard. Otherwise GitHub's page says it all.
    $("after").textContent = "The text is on your clipboard, so paste it into the box on GitHub in place of the line that asks for it, then press Submit there.";
    $("after").hidden = link.fits;
    const box = state.box;
    (async () => {
      await keep();
      const id = state.ids[box] ?? null;
      if (id !== null) await call("mark_opened", { id });
      // A new draft only once this one is kept, so the text is never lost.
      if (id !== null && (await copied) && state.box === box && !state.dirty) newDraft();
      await load();
    })();
  }

  /** The manifest's confirm words for post_issue, as written there, with "{title}" filled in. */
  const CONFIRM = { title: "Post issue on hewntools/hewn?", summary: "“{title}”", action: "Post" };
  /**
   * Ask before a post: the app's own dialog, with Cancel and Post. The words are the manifest's, with the title filled
   * in, and the whole text under them (it goes public on GitHub too), in a block that scrolls when long. Resolves true
   * for Post.
   */
  function confirmPost({ title, body }) {
    const words = { ...CONFIRM, ...(state.confirmWords ?? {}) };
    const dialog = $("confirm");
    // A function puts the title in as it is: a string would read $& or $1 in it as a pattern.
    $("confirm-title").textContent = words.title.replace(/\{title\}/g, () => title);
    const lead = String(words.summary ?? "").replace(/\{title\}/g, () => title);
    $("confirm-text").textContent = lead;
    $("confirm-text").hidden = !lead;
    $("confirm-body").textContent = body;
    $("confirm-body").hidden = !body;
    $("confirm-yes").textContent = words.action;
    return new Promise((resolve) => {
      const done = (answer) => {
        dialog.removeEventListener("close", onClose);
        dialog.removeEventListener("click", onClick);
        if (dialog.open) dialog.close();
        resolve(answer);
      };
      const onClose = () => done(false);
      const onClick = (e) => {
        const b = e.target.closest("[data-answer]");
        if (b) done(b.dataset.answer === "yes");
      };
      dialog.addEventListener("close", onClose);
      dialog.addEventListener("click", onClick);
      dialog.showModal();
    });
  }

  /**
   * Post from here (post_issue), with the GitHub secret (Post). post_issue is hitl (ABI 2.9): a call
   * from this page is the owner's own and runs at once (#845), so the page asks first, on its own dialog, and Post there
   * posts. Posted: the box clears, and the issue heads the list.
   */
  async function postDirect() {
    const { title } = typed();
    if (!title) {
      $("subject-field").classList.add("failed");
      $("subject-error").hidden = false;
      $("subject").focus();
      return;
    }
    if (state.posting) return;
    if (sampleInBox()) return refuseSample();
    // The owner's own yes, on this page, before anything is sent: what's in the box now is what posts.
    const shown = typed();
    if (!(await confirmPost(shown))) return;
    if (state.posting) return;
    state.posting = true;
    $("post-direct").textContent = "Posting…";
    drawBox();
    const box = state.box;
    let out = null;
    try {
      await keep();
      const id = state.ids[box] ?? null;
      const kept = state.data?.drafts.find((d) => d.id === id);
      // What posts is what the confirm showed: a draft that couldn't be kept as that posts nothing.
      if (id === null || !kept || kept.title !== shown.title || kept.body !== shown.body) return void toast("The draft couldn't be kept.");
      out = await hewn.call("post_issue", { id, title: shown.title, body: shown.body }).catch(() => null);
    } finally {
      state.posting = false;
      $("post-direct").textContent = "Post";
      drawBox();
    }
    if (!out) return void toast("Hewn couldn't be reached.");
    if (out.error) {
      console.warn("post_issue", out.message);
      // After an agent's change in Auto Mode the call waits on a sheet in Hewn too (#869): a no there, or no answer in time.
      if (out.error === "forbidden" && /rejected/.test(out.message ?? "")) return void toast("Not posted.");
      if (out.error === "awaiting_confirmation") return void toast("Not posted yet, so press Post again to answer.");
      // This app's own line, after the platform's words.
      const said = /\bfailed: (.+)$/s.exec(out.message ?? "")?.[1];
      return void toast(out.error === "operation_failed" && said ? said.slice(0, 300) : SAID.post_issue);
    }
    const issue = out.result.issue;
    if (state.box === box && !state.dirty) newDraft();
    toast(`Posted as #${issue.number}.`, { label: "Open", run: () => window.open(issue.url, "_blank", "noopener,noreferrer") });
    await load();
  }

  // ---------- Loading ----------
  async function load() {
    const r = await call("list_feedback", {});
    $("load-error").hidden = !r.error;
    if (r.error) return void ($("load-error-text").textContent = r.error);
    state.data = r.result;
    // The draft in the box was posted and matched, or deleted elsewhere: the box starts a new one, empty unless
    // something was typed since (that stays, and becomes the new draft).
    if (boxDraft() !== null && !r.result.drafts.some((d) => d.id === boxDraft())) {
      state.ids[state.box] = null;
      if (!state.dirty) {
        state.box++;
        $("subject").value = "";
        $("body").value = "";
        drawBox();
      }
    }
    render();
  }

  /**
   * Whether GitHub should be read now: a draft whose GitHub page was opened from here in the last POSTED_MS isn't matched
   * yet, so its issue may be there to pick up (#669), each time the page is looked at again (at most every few seconds);
   * or the last read is older than LOOK_EVERY_MS.
   */
  function due() {
    const g = state.data?.github;
    if (!g) return false;
    const last = g.checked_at ? Date.parse(g.checked_at) : 0;
    // Missing or not set up: added, allowed or given its secret since, each time the page is looked at (one call that
    // fails at once while it's still so).
    if (g.status === "missing" || g.status === "not_ready") return true;
    const posted = (state.data.drafts ?? []).some((d) => d.opened_at && Date.now() - Date.parse(d.opened_at) < POSTED_MS);
    return (posted && Date.now() - last > 5_000) || Date.now() - last > LOOK_EVERY_MS;
  }

  /**
   * Signed in for posting on the GitHub connection page since? Only that is asked (check_posting), as the page opens
   * and when it's looked at again, at most every LOOK_FOR_POSTING_MS: Post then posts from here.
   */
  let postingLookedAt = 0;
  async function lookForPosting() {
    const g = state.data?.github;
    if (!g || g.status !== "ok" || state.data.post?.direct || Date.now() - postingLookedAt < LOOK_FOR_POSTING_MS) return;
    postingLookedAt = Date.now();
    await lookForAllowance();
    const r = await call("check_posting", {});
    state.postingChecked = true;
    if (r.result?.direct) await load();
    else drawBox();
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
  async function refresh() {
    if (state.busy) return;
    state.busy = true;
    reading(true);
    const r = await call("refresh", {});
    state.busy = false;
    reading(false);
    // GitHub not read: whether Post can post from here is still asked on its own.
    // A failure is the notice above the issues, never a toast; what was read last stays under it.
    if (r.error) return void (renderGithub({ status: "failed", error: r.error }), lookForPosting());
    // refresh asks whether Post can post from here too.
    if (r.result.github.status === "ok") state.postingChecked = true;
    await load();
  }

  // ---------- Drawing ----------
  function render() {
    if (!state.data) return;
    const { drafts, issues, counts, github } = state.data;
    renderHero(drafts, issues, counts, github);
    renderGithub(github);
    drawFetched(github);
    renderDrafts(drafts);
    const changed = issues.filter((i) => i.changes.length > 0);
    renderChanged(changed);
    renderIssues(issues.filter((i) => i.changes.length === 0), issues.length, github);
    drawBox();
  }

  const issueLabel = (i) => `#${i.number}, ${i.state === "closed" ? (i.state_reason === "not_planned" ? "closed as not planned" : "closed") : "open"}${i.changes.length ? ", changed" : ""}`;

  function renderHero(drafts, issues, counts, github) {
    // Nothing read from GitHub yet: no number to show, a plain line in its place (and the drafts' marks, if any).
    const unread = !issues.length && github.status !== "ok";
    $("count").textContent = String(counts.open);
    $("hero-top").hidden = unread;
    // The picture: a mark per issue, open ones first, then closed, then drafts; a dot on one that changed.
    const shown = [...issues.filter((i) => i.state === "open"), ...issues.filter((i) => i.state === "closed")];
    const room = Math.max(0, 24 - drafts.length);
    $("strip").replaceChildren(
      ...shown.slice(0, room).map((i) =>
        h("li", {}, h("a", { class: "big", href: i.url, target: "_blank", rel: "noopener noreferrer", title: i.title, onclick: () => i.changes.length && seen(i.number) }, mark(`${issueMark(i)}${i.changes.length ? " news" : ""}`, issueLabel(i)), h("span", { class: "big-num" }, `#${i.number}`))),
      ),
      ...(shown.length > room ? [h("li", { class: "more" }, `+${shown.length - room}`)] : []),
      ...drafts.map((d) => h("li", {}, h("button", { type: "button", class: `big${boxDraft() === d.id ? " here" : ""}`, title: d.title, onclick: () => openDraft(d) }, mark("draft", `Draft: ${d.title}`), h("span", { class: "big-num" }, "draft")))),
    );
    $("strip").hidden = shown.length + drafts.length === 0;
    const others = drafts.filter((d) => d.id !== boxDraft()).length;
    $("drafts-n").textContent = others ? String(others) : "";
  }

  /** Go to the GitHub connection's page in Hewn, named with its glyph. */
  const goToGithub = () => h("a", { class: "btn sm go-connection", href: "/#/c/github" }, "Go to ", inName(window.hewnCapRef("GitHub", { ...GITHUB, size: 16 }), " connection"));
  /** When GitHub was read, once that's longer ago than twice the hourly schedule: else nothing. */
  function drawFetched(github) {
    // When GitHub was last read through (read_at), past twice the schedule: under a failed read's notice too.
    const at = github.read_at ? Date.parse(github.read_at) : 0;
    $("fetched").textContent = at && Date.now() - at > 2 * LOOK_EVERY_MS ? `GitHub read ${readAgo(at)}.` : "";
  }
  function renderGithub(github) {
    const box = $("github");
    box.className = "notice info";
    if (github.status === "missing") {
      // Not installed, or not allowed yet: the page can't tell them apart (Hewn tells a tool nothing of another until it's
      // allowed to call it), so one line names both, and Info has the way to each (Works with, and the grants).
      box.replaceChildren(h("p", {}, "Your issues show here once ", githubConnection(), " is installed and allowed."), h("a", { class: "btn sm", href: "/#/c/hewn-feedback" }, "Open Info"));
    } else if (github.status === "not_ready") {
      box.replaceChildren(h("p", {}, "There's no ", window.hewnCapRef("GitHub", GITHUB), " secret (Token) yet."), goToGithub());
    } else if (github.status === "failed") {
      // The glyph by "GitHub" takes the place of the notice's own square (.named).
      box.className = window.hewnCapRef ? "notice danger named" : "notice danger";
      box.replaceChildren(h("p", {}, ...named(github.error ?? "GitHub couldn't be read.")), h("button", { type: "button", class: "sm", onclick: () => refresh() }, "Try again"), goToGithub());
    } else return void (box.hidden = true);
    box.hidden = false;
  }

  function renderDrafts(drafts) {
    const others = drafts.filter((d) => d.id !== boxDraft());
    $("drafts-sec").hidden = others.length === 0;
    $("drafts").replaceChildren(
      ...others.map((d) =>
        h(
          "li",
          { class: "row" },
          mark("draft"),
          h("button", { type: "button", class: "row-title linkish", onclick: () => openDraft(d) }, d.title),
          h("span", { class: "row-end" }, h("span", { class: "row-what" }, fmtDay.format(new Date(d.updated_at))), h("button", { type: "button", class: "del-x", "aria-label": `Delete the draft ${d.title}`, onclick: () => remove(d) })),
        ),
      ),
    );
  }

  const issueRow = (i, end, cls = "") =>
    h(
      "li",
      { class: `row${cls}` },
      mark(issueMark(i), i.state === "closed" ? "closed" : "open"),
      h("span", { class: "num" }, `#${i.number}`),
      h("a", { class: "row-title", href: i.url, target: "_blank", rel: "noopener noreferrer", onclick: () => i.changes.length && seen(i.number) }, i.title),
      h("span", { class: "row-end" }, end),
    );

  function renderChanged(changed) {
    $("changed-sec").hidden = changed.length === 0;
    $("changed").replaceChildren(
      ...changed.map((i) =>
        issueRow(i, [
          h("span", { class: "row-what" }, i.changes.map((c) => h("span", { class: `ch ${TONE[c.kind]}` }, c.text))),
          h("button", { type: "button", class: "tick", "aria-label": `Mark #${i.number} as seen`, title: "Mark as seen", onclick: () => seen(i.number) }, "✓"),
        ], " news"),
      ),
    );
  }

  /**
   * The issues with nothing new: the open ones listed, the closed ones folded under one line (#669), opened by a click
   * and kept open while the page is.
   */
  function renderIssues(rest, all, github) {
    const open = rest.filter((i) => i.state !== "closed");
    const closed = rest.filter((i) => i.state === "closed");
    $("issues-sec").hidden = rest.length === 0 && !(all === 0 && github.status === "ok");
    $("issues").hidden = open.length === 0;
    $("issues").replaceChildren(...open.map((i) => issueRow(i, h("span", { class: "row-what" }, i.comments ? plural(i.comments, "comment") : ""))));
    $("closed-fold").hidden = closed.length === 0;
    $("closed-n").textContent = `${closed.length} closed`;
    $("closed").replaceChildren(...closed.map((i) => issueRow(i, h("span", { class: "row-what" }, i.state_reason === "not_planned" ? "Not planned" : i.comments ? plural(i.comments, "comment") : ""))));
    const empty = $("issues-empty");
    empty.hidden = !(all === 0 && github.status === "ok");
    empty.textContent = "No issues yet.";
  }

  // ---------- Actions ----------
  async function seen(number) {
    const r = await call("mark_seen", number === undefined ? {} : { number });
    if (r.error) return void toast(r.error);
    await load();
  }

  /**
   * A draft's ✕: gone at once, with Undo in the toast, which writes it again (#718's delete). A sample draft has no Undo:
   * written again it would be the owner's, made-up text that could be posted and that Remove sample data would leave.
   */
  async function remove(d) {
    const r = await call("delete_draft", { id: d.id });
    if (r.error) return void toast(r.error);
    if (d.sample) {
      toast("Draft deleted");
      return void (await load());
    }
    toast("Draft deleted", {
      label: "Undo",
      run: async () => {
        const back = await call("add_draft", { title: d.title, body: d.body, created_at: d.created_at });
        if (back.error) return void toast(back.error);
        for (const [box, id] of Object.entries(state.ids)) if (id === d.id) state.ids[box] = back.result.id;
        await load();
      },
    });
    await load();
  }

  /**
   * Delete draft, under the box: the draft in it goes, with Undo in the toast as a row's ✕ has, and the box starts a new
   * one, empty. What's typed and not kept yet goes with it.
   */
  async function deleteBoxDraft() {
    clearTimeout(state.timer);
    state.dirty = false;
    await state.keeping;
    const id = boxDraft();
    const d = state.data?.drafts.find((x) => x.id === id);
    newDraft();
    if (d) await remove(d);
  }

  for (const box of ["subject", "body"]) {
    $(box).addEventListener("input", onType);
    $(box).addEventListener("blur", () => state.dirty && keep());
  }
  // Enter in the subject goes on to the body, as Tab does: the form posts nothing by itself.
  $("subject").addEventListener("keydown", (e) => e.key === "Enter" && !e.isComposing && (e.preventDefault(), $("body").focus()));
  $("box").addEventListener("submit", (e) => e.preventDefault());
  // Its words name GitHub with its glyph, as the rest of the page does. It stays a link to GitHub's page.
  $("post").replaceChildren(h("span", {}, "Post on ", window.hewnCapRef("GitHub", { ...GITHUB, size: 16 }), " ↗"));
  $("post").addEventListener("click", post);
  $("post-direct").addEventListener("click", postDirect);
  $("delete-draft").addEventListener("click", deleteBoxDraft);
  $("refresh").addEventListener("click", () => refresh());
  $("retry").addEventListener("click", load);
  $("all-seen").addEventListener("click", () => seen());

  (async () => {
    // The confirm words and what Hewn Feedback waits to be allowed, before anything is drawn.
    await lookForAllowance();
    await load();
    // GitHub is read as the page opens when it's due, and again when the page is looked at after a draft was posted.
    if (due()) await refresh();
    else await lookForPosting();
  })();
  document.addEventListener("visibilitychange", async () => {
    if (document.visibilityState !== "visible") return;
    await lookForAllowance();
    await (due() ? refresh() : lookForPosting());
  });
})();
