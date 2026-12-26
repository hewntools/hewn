// SPDX-License-Identifier: Apache-2.0
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const fmtWhen = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const fmtDay = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });
  /** The screen looks at GitHub when it opens, at most this often. */
  const LOOK_EVERY_MS = 15 * 60_000;
  /** What's typed is kept as a draft this long after the last key. */
  const KEEP_MS = 700;
  /** Where posting goes, and the same address rule as the tool's post_link: never a link from anywhere else. */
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
  const githubConnection = (size = 20) => ["the ", window.hewnCapRef("GitHub", { ...GITHUB, size }), " connection"];
  const mark = (kind, label) => h("span", { class: `mk ${kind}`, role: label ? "img" : null, "aria-label": label ?? null, "aria-hidden": label ? null : "true" });

  const state = {
    data: null,
    box: 0, // which box this is: a new one each time a draft opens or New is pressed
    ids: {}, // the draft each box became, by box
    keeping: Promise.resolve(), // the saves of what's typed, one after the other
    timer: 0,
    dirty: false, // typed since the last keep
    deleting: null, // the draft asked about before it's deleted
    busy: false,
  };

  async function call(operation, input) {
    try {
      const out = await hewn.call(operation, input);
      if (!out || out.error) return { error: (out && out.message) || "Something went wrong. Try again." };
      return { result: out.result };
    } catch {
      return { error: "Couldn't reach Hewn Feedback just now. Try again in a moment." };
    }
  }

  function toast(text) {
    const t = h("div", { class: "toast", role: "status" }, text);
    $("toasts").append(t);
    setTimeout(() => t.remove(), 4500);
  }

  // ---------- The box: the first line is the title, the rest the text ----------
  function split(text) {
    const lines = text.replace(/^\s*\n/, "").split("\n");
    return { title: (lines[0] ?? "").trim().slice(0, 256), body: lines.slice(1).join("\n").trim() };
  }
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
   * Keep what's typed: a new draft, the box's draft changed, or gone when the box is emptied. What's in the box is read
   * now; the saves run one after the other, each for the box it was typed in, so a late one never lands in the next box.
   */
  function keep() {
    clearTimeout(state.timer);
    state.dirty = false;
    const box = state.box;
    const { title, body } = split($("text").value);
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
      if (box === state.box) $("kept").textContent = title ? "Kept as a draft" : "Kept as a draft as you type";
      await load();
    });
    return state.keeping;
  }

  function drawBox() {
    const parts = split($("text").value);
    const link = postLink(parts);
    $("too-long").hidden = link.fits || !parts.title;
    $("post").href = link.url;
    $("post").setAttribute("aria-disabled", parts.title ? "false" : "true");
    $("new").hidden = boxDraft() === null && !$("text").value;
  }

  function onType() {
    state.dirty = true;
    $("after").hidden = true;
    $("kept").textContent = "Kept as a draft as you type";
    drawBox();
    clearTimeout(state.timer);
    state.timer = setTimeout(keep, KEEP_MS);
  }

  function openDraft(d) {
    if (state.dirty) keep();
    state.box++;
    state.ids[state.box] = d.id;
    $("text").value = d.body ? `${d.title}\n\n${d.body}` : d.title;
    $("after").hidden = true;
    $("kept").textContent = "Kept as a draft";
    drawBox();
    render();
    $("text").focus();
  }

  function newDraft() {
    state.box++;
    $("text").value = "";
    $("kept").textContent = "Kept as a draft as you type";
    drawBox();
    render();
    $("text").focus();
  }

  /** Post on GitHub: the link opens GitHub's page; the clipboard write happens in the press itself, or not at all. */
  function post(e) {
    const parts = split($("text").value);
    if (!parts.title) {
      e.preventDefault();
      $("text").focus();
      return;
    }
    const link = postLink(parts);
    $("post").href = link.url;
    if (!link.fits) navigator.clipboard?.writeText(link.text).catch(() => toast("The text couldn't go on the clipboard: copy it from the box."));
    $("after").textContent = link.fits
      ? `GitHub's page is open in a new tab, with the title and text filled in. Press Submit there.`
      : "The text is on your clipboard: paste it into GitHub's box, in place of the line that asks for it. Then press Submit there.";
    $("after").hidden = false;
    const box = state.box;
    (async () => {
      await keep();
      const id = state.ids[box] ?? null;
      if (id !== null) await call("mark_opened", { id });
      await load();
    })();
  }

  // ---------- Loading ----------
  async function load() {
    const r = await call("list_feedback", {});
    $("load-error").hidden = !r.error;
    if (r.error) return void ($("load-error-text").textContent = r.error);
    state.data = r.result;
    // The draft in the box was posted and matched, or deleted elsewhere: the box starts a new one.
    if (boxDraft() !== null && !r.result.drafts.some((d) => d.id === boxDraft())) state.ids[state.box] = null;
    render();
  }

  async function refresh(quiet) {
    if (state.busy) return;
    state.busy = true;
    $("refresh").disabled = true;
    $("refresh").textContent = "Looking…";
    const r = await call("refresh", {});
    state.busy = false;
    $("refresh").disabled = false;
    $("refresh").textContent = "Refresh";
    if (r.error) return void toast(r.error);
    await load();
    if (!quiet && r.result.github.status === "ok") toast(r.result.matched ? `${plural(r.result.matched, "draft")} matched to ${r.result.matched === 1 ? "its issue" : "their issues"}.` : r.result.changed ? `${plural(r.result.changed, "issue")} changed.` : "Nothing new on GitHub.");
  }

  // ---------- Drawing ----------
  function render() {
    if (!state.data) return;
    const { drafts, issues, counts, github } = state.data;
    renderHero(drafts, issues, counts, github);
    renderGithub(github);
    renderMatch(drafts, issues);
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
    $("hero-sub").textContent = unread
      ? ["Your issues on GitHub show here once they've been read", counts.drafts ? plural(counts.drafts, "draft") : ""].filter(Boolean).join(" · ")
      : ["Your issues on GitHub", counts.closed ? `${counts.closed} closed` : "", counts.drafts ? plural(counts.drafts, "draft") : ""].filter(Boolean).join(" · ");
    // The picture: a mark per issue, open ones first, then closed, then drafts; a dot on one that changed.
    const shown = [...issues.filter((i) => i.state === "open"), ...issues.filter((i) => i.state === "closed")];
    const room = Math.max(0, 24 - drafts.length);
    $("strip").replaceChildren(
      ...shown.slice(0, room).map((i) =>
        h("li", {}, h("a", { class: "big", href: i.url, target: "_blank", rel: "noopener noreferrer", title: i.title, onclick: () => i.changes.length && seen(i.number) }, mark(`${i.state}${i.changes.length ? " news" : ""}`, issueLabel(i)), h("span", { class: "big-num" }, `#${i.number}`))),
      ),
      ...(shown.length > room ? [h("li", { class: "more" }, `+${shown.length - room}`)] : []),
      ...drafts.map((d) => h("li", {}, h("button", { type: "button", class: `big${boxDraft() === d.id ? " here" : ""}`, title: d.title, onclick: () => openDraft(d) }, mark("draft", `Draft: ${d.title}`), h("span", { class: "big-num" }, "draft")))),
    );
    $("strip").hidden = shown.length + drafts.length === 0;
    $("looked").textContent = github.checked_at && github.status === "ok" ? ` Read from GitHub ${fmtWhen.format(new Date(github.checked_at))}.` : "";
    const others = drafts.filter((d) => d.id !== boxDraft()).length;
    $("drafts-link").replaceChildren(others ? " · " : "", others ? h("a", { href: "#drafts-sec", class: "drafts-n" }, plural(others, boxDraft() === null ? "draft" : "other draft")) : "");
  }

  function renderGithub(github) {
    const box = $("github");
    box.className = "notice info";
    if (github.status === "missing") {
      box.replaceChildren(h("p", {}, "Following your issues needs ", githubConnection(), ". Writing and posting work without it."), h("a", { class: "btn sm", href: "/#/new/tools/github" }, h("span", {}, "Add ", githubConnection(16))));
    } else if (github.status === "not_ready") {
      box.replaceChildren(h("p", {}, "The ", window.hewnCapRef("GitHub", GITHUB), " connection needs its token before your issues can be followed."), h("a", { class: "btn sm", href: "/#/connections" }, "Open Connections"));
    } else if (github.status === "failed") {
      box.className = "notice danger";
      box.replaceChildren(h("p", {}, `GitHub couldn't be read: ${github.error ?? "no reason given"}`), h("button", { type: "button", class: "sm", onclick: () => refresh(false) }, "Try again"));
    } else return void (box.hidden = true);
    box.hidden = false;
  }

  /** A draft in the box that was opened on GitHub, with a title changed there: matched to its issue by hand. */
  function renderMatch(drafts, issues) {
    const d = drafts.find((x) => x.id === boxDraft());
    const free = issues.filter((i) => i.draft === null);
    const box = $("match");
    box.hidden = !d?.opened_at || free.length === 0;
    if (box.hidden) return void box.replaceChildren();
    const select = h("select", { "aria-label": "Your issue" }, h("option", { value: "" }, "Choose your issue"), free.map((i) => h("option", { value: String(i.number) }, `#${i.number} ${i.title}`)));
    box.replaceChildren(h("span", {}, "Posted, with another title on GitHub? Match it:"), select, h("button", { type: "button", class: "sm", onclick: () => select.value && linkIssue(d.id, Number(select.value)) }, "Match"));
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
          state.deleting === d.id
            ? h("span", { class: "row-end" }, h("button", { type: "button", class: "sm danger", onclick: () => remove(d.id) }, "Delete"), h("button", { type: "button", class: "sm ghost", onclick: () => ((state.deleting = null), render()) }, "Keep"))
            : h("span", { class: "row-end" }, h("span", { class: "row-what" }, d.opened_at ? `Opened on GitHub ${fmtDay.format(new Date(d.opened_at))}` : fmtDay.format(new Date(d.updated_at))), h("button", { type: "button", class: "x", "aria-label": `Delete the draft ${d.title}`, onclick: () => ((state.deleting = d.id), render()) }, "×")),
        ),
      ),
    );
  }

  const issueRow = (i, end) =>
    h(
      "li",
      { class: "row" },
      mark(i.state, i.state === "closed" ? "closed" : "open"),
      h("span", { class: "num" }, `#${i.number}`),
      h("a", { class: "row-title", href: i.url, target: "_blank", rel: "noopener noreferrer", onclick: () => i.changes.length && seen(i.number) }, i.title),
      h("span", { class: "row-end" }, end),
    );

  function renderChanged(changed) {
    $("changed-sec").hidden = changed.length === 0;
    $("changed").replaceChildren(
      ...changed.map((i) =>
        issueRow(i, [
          h("span", { class: "row-what" }, i.changes.map((c, n) => h("span", { class: `ch ${TONE[c.kind]}` }, n ? ` · ${c.text}` : c.text))),
          h("button", { type: "button", class: "tick", "aria-label": `Looked at #${i.number}`, title: "Looked at", onclick: () => seen(i.number) }, "✓"),
        ]),
      ),
    );
  }

  function renderIssues(rest, all, github) {
    $("issues-sec").hidden = all > 0 && rest.length === 0;
    $("issues").hidden = rest.length === 0;
    $("issues").replaceChildren(...rest.map((i) => issueRow(i, h("span", { class: `row-what${i.state === "closed" ? " ch closed" : ""}` }, i.state === "closed" ? "Closed" : i.comments ? plural(i.comments, "comment") : ""))));
    const empty = $("issues-empty");
    empty.hidden = all > 0;
    // One span, as the words were one text: the box lays out its children, not a sentence's parts.
    empty.replaceChildren(
      h("span", {}, ...(github.status === "ok" ? [`No issues opened by ${github.login ?? "your account"} on hewntools/hewn yet. What you post shows here.`] : github.status === "unknown" ? ["GitHub hasn't been looked at yet."] : ["Your issues show here once ", ...githubConnection(), " can read them."])),
    );
  }

  // ---------- Actions ----------
  async function seen(number) {
    const r = await call("mark_seen", number === undefined ? {} : { number });
    if (r.error) return void toast(r.error);
    await load();
  }

  async function remove(id) {
    const r = await call("delete_draft", { id });
    state.deleting = null;
    if (r.error) return void toast(r.error);
    toast("Draft deleted.");
    await load();
  }

  async function linkIssue(id, number) {
    const r = await call("link_issue", { id, number });
    if (r.error) return void toast(r.error);
    toast(`Matched to #${number}.`);
    newDraft();
    await load();
  }

  $("text").addEventListener("input", onType);
  $("text").addEventListener("blur", () => state.dirty && keep());
  $("box").addEventListener("submit", (e) => e.preventDefault());
  $("post").addEventListener("click", post);
  $("new").addEventListener("click", () => {
    if (state.dirty) keep();
    newDraft();
  });
  $("refresh").addEventListener("click", () => refresh(false));
  $("retry").addEventListener("click", load);
  $("all-seen").addEventListener("click", () => seen());

  (async () => {
    await load();
    const g = state.data?.github;
    // Look at GitHub when the screen opens, at most once every 15 minutes.
    if (g && (!g.checked_at || Date.now() - Date.parse(g.checked_at) > LOOK_EVERY_MS)) await refresh(true);
  })();
})();
