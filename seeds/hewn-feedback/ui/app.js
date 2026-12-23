// SPDX-License-Identifier: Apache-2.0
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const fmtWhen = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const fmtDay = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });
  /** The screen looks at GitHub when it opens, at most this often. */
  const LOOK_EVERY_MS = 15 * 60_000;
  const TONE = { opened: "open", reopened: "open", closed: "closed", comments: "talk", labels: "label", milestone: "label", title: "label" };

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
  const mark = (kind, label) => h("span", { class: `mk ${kind}`, role: label ? "img" : null, "aria-label": label ?? null, "aria-hidden": label ? null : "true" });

  const state = {
    data: null,
    links: {}, // post_link by draft id
    after: {}, // what happened after Open on GitHub was pressed, by draft id: { paste }
    editing: null, // the draft being edited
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

  // ---------- Loading ----------
  async function load() {
    const r = await call("list_feedback", {});
    $("load-error").hidden = !r.error;
    if (r.error) return void ($("load-error-text").textContent = r.error);
    state.data = r.result;
    const links = await Promise.all(r.result.drafts.map((d) => call("post_link", { id: d.id })));
    state.links = Object.fromEntries(r.result.drafts.map((d, i) => [d.id, links[i].result ?? null]));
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
    const { drafts, issues, counts, github } = state.data;
    renderHero(drafts, issues, counts, github);
    renderGithub(github);
    renderChanged(issues.filter((i) => i.changes.length > 0));
    renderDrafts(drafts, issues);
    renderIssues(issues, github);
  }

  function renderHero(drafts, issues, counts, github) {
    $("count").textContent = !issues.length && github.status !== "ok" ? "–" : String(counts.open);
    $("hero-sub").replaceChildren(
      h("span", {}, mark("open"), `${counts.open} open`),
      h("span", {}, mark("closed"), `${counts.closed} closed`),
      h("span", {}, mark("draft"), plural(counts.drafts, "draft")),
    );
    $("marks").replaceChildren(
      ...[...issues.filter((i) => i.state === "open"), ...issues.filter((i) => i.state === "closed")].map((i) => h("li", {}, mark(i.state, `#${i.number}, ${i.state}`))),
      ...drafts.map((d) => h("li", {}, mark("draft", `Draft: ${d.title}`))),
    );
    $("marks").hidden = issues.length + drafts.length === 0;
    $("looked").textContent = github.checked_at && github.status === "ok" ? `GitHub looked at ${fmtWhen.format(new Date(github.checked_at))}` : "";
  }

  function renderGithub(github) {
    const box = $("github");
    box.className = "notice info";
    if (github.status === "missing") {
      box.replaceChildren(h("p", {}, "Following your issues needs the GitHub connection. Writing and posting work without it."), h("a", { class: "btn sm", href: "/#/new/tools/github" }, "Add the GitHub connection"));
    } else if (github.status === "not_ready") {
      box.replaceChildren(h("p", {}, "The GitHub connection needs its token before your issues can be followed."), h("a", { class: "btn sm", href: "/#/connections" }, "Open Connections"));
    } else if (github.status === "failed") {
      box.className = "notice danger";
      box.replaceChildren(h("p", {}, `GitHub couldn't be read: ${github.error ?? "no reason given"}`), h("button", { type: "button", class: "sm", onclick: () => refresh(false) }, "Try again"));
    } else return void (box.hidden = true);
    box.hidden = false;
  }

  function changeChips(i) {
    return h("div", { class: "chips" }, i.changes.map((c) => h("span", { class: `ch ${TONE[c.kind]}` }, c.text)));
  }
  const issueNum = (i) => h("span", { class: "num" }, `#${i.number}`);
  const ghLink = (i, text) => (i.url ? h("a", { class: "gh", href: i.url, target: "_blank", rel: "noopener noreferrer" }, text) : null);
  const issueMeta = (i) =>
    h("div", { class: "meta" }, i.labels.map((l) => h("span", { class: "lbl" }, l)), i.milestone ? h("span", {}, `Milestone ${i.milestone}`) : null, i.comments ? h("span", {}, plural(i.comments, "comment")) : null, i.draft !== null ? h("span", {}, "Posted from here") : null);

  function renderChanged(changed) {
    $("changed-sec").hidden = changed.length === 0;
    $("changed").replaceChildren(
      ...changed.map((i) =>
        h(
          "li",
          { class: "card-fb" },
          h("div", { class: "card-top" }, mark(i.state, i.state), h("div", { class: "card-title" }, issueNum(i), h("b", {}, i.title))),
          changeChips(i),
          h("div", { class: "card-actions" }, h("button", { type: "button", class: "sm", onclick: () => seen(i.number) }, "Looked at"), h("span", { class: "grow" }), ghLink(i, "Open on GitHub ↗")),
        ),
      ),
    );
  }

  function renderDrafts(drafts, issues) {
    $("drafts-sec").hidden = drafts.length === 0;
    const free = issues.filter((i) => i.draft === null);
    $("drafts").replaceChildren(...drafts.map((d) => (state.editing === d.id ? editCard(d) : draftCard(d, free))));
  }

  function draftCard(d, free) {
    const link = state.links[d.id];
    const after = state.after[d.id];
    const fits = !link || link.fits;
    const actions =
      state.deleting === d.id
        ? h("div", { class: "card-actions" }, h("span", {}, "Delete this draft for good?"), h("button", { type: "button", class: "sm danger", onclick: () => remove(d.id) }, "Delete"), h("button", { type: "button", class: "sm ghost", onclick: () => ((state.deleting = null), render()) }, "Keep it"))
        : h("div", { class: "card-actions" }, h("button", { type: "button", class: "sm", onclick: () => ((state.editing = d.id), render()) }, "Edit"), h("button", { type: "button", class: "sm ghost", onclick: () => ((state.deleting = d.id), render()) }, "Delete"));
    return h(
      "li",
      { class: "card-fb draft-card" },
      h("div", { class: "card-top" }, mark("draft"), h("div", { class: "card-title" }, h("b", {}, d.title), h("span", { class: "meta" }, d.opened_at ? `Opened on GitHub ${fmtWhen.format(new Date(d.opened_at))}` : `Saved ${fmtDay.format(new Date(d.updated_at))}`))),
      d.body ? h("p", { class: "excerpt" }, d.body) : null,
      actions,
      h(
        "div",
        { class: "post" },
        h("p", { class: "public" }, "Issues on GitHub are public: anyone can read what you post."),
        !fits && !after ? h("p", { class: "public" }, "The text is too long to fill in on GitHub's page. Pressing the button puts it on your clipboard, to paste there.") : null,
        h("div", { class: "post-row" }, link ? h("a", { class: "btn post-btn", href: link.url, target: "_blank", rel: "noopener noreferrer", onclick: () => opened(d, link) }, "Open on GitHub to post ↗") : null),
        after ? h("p", { class: `after${after.paste ? " paste" : ""}` }, after.paste ? "The text is on your clipboard: paste it into GitHub's box, in place of the line that asks for it. Then press Submit there." : "GitHub's page is open in a new tab, with the title and text filled in. Press Submit there.") : null,
        d.opened_at && !after ? h("p", { class: "public" }, "Once you've pressed Submit on GitHub, the issue shows here at the next look.") : null,
        d.opened_at && free.length ? linkRow(d, free) : null,
      ),
    );
  }

  function linkRow(d, free) {
    const select = h("select", { "aria-label": "Your issue" }, h("option", { value: "" }, "Choose your issue"), free.map((i) => h("option", { value: String(i.number) }, `#${i.number} ${i.title}`)));
    return h("div", { class: "link-row" }, h("span", {}, "Changed the title on GitHub? Match it by hand:"), select, h("button", { type: "button", class: "sm", onclick: () => select.value && linkIssue(d.id, Number(select.value)) }, "Match"));
  }

  function editCard(d) {
    const title = h("input", { type: "text", maxlength: "256", value: d.title, "aria-label": "Title" });
    const body = h("textarea", { rows: "6", maxlength: "60000", "aria-label": "What happened, or what you wish for" });
    body.value = d.body;
    const save = async (e) => {
      e.preventDefault();
      const r = await call("update_draft", { id: d.id, title: title.value, body: body.value });
      if (r.error) return void toast(r.error);
      state.editing = null;
      delete state.after[d.id];
      await load();
    };
    return h(
      "li",
      { class: "card-fb draft-card" },
      h("form", { class: "edit", onsubmit: save }, title, body, h("div", { class: "card-actions" }, h("button", { type: "submit", class: "primary sm" }, "Save"), h("button", { type: "button", class: "sm ghost", onclick: () => ((state.editing = null), render()) }, "Cancel"))),
    );
  }

  function renderIssues(issues, github) {
    $("issues").hidden = issues.length === 0;
    $("issues").replaceChildren(
      ...issues.map((i) =>
        h(
          "li",
          {},
          mark(i.state, i.state === "closed" ? (i.state_reason === "not_planned" ? "closed as not planned" : "closed") : "open"),
          h("div", { class: "issue-main" }, h("div", { class: "title-line" }, issueNum(i), i.url ? h("a", { href: i.url, target: "_blank", rel: "noopener noreferrer" }, i.title) : h("span", { class: "t" }, i.title)), issueMeta(i)),
        ),
      ),
    );
    const empty = $("issues-empty");
    empty.hidden = issues.length > 0;
    empty.textContent =
      github.status === "ok" ? `No issues opened by ${github.login ?? "your account"} on Hewn's GitHub yet. A draft you post shows here.` : github.status === "unknown" ? "Not looked at GitHub yet." : "Your issues show here once the GitHub connection can read them.";
  }

  // ---------- Actions ----------
  function opened(d, link) {
    // In the click itself: the clipboard takes text only while the press is happening.
    if (!link.fits) navigator.clipboard?.writeText(link.text).catch(() => toast("The text couldn't go on the clipboard: copy it from Edit."));
    state.after[d.id] = { paste: !link.fits };
    call("mark_opened", { id: d.id }).then(load);
  }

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
    await load();
  }

  $("composer").addEventListener("submit", async (e) => {
    e.preventDefault();
    const title = $("title").value.trim();
    if (!title) return void $("title").focus();
    $("save").disabled = true;
    const r = await call("add_draft", { title, body: $("body").value });
    $("save").disabled = false;
    if (r.error) return void toast(r.error);
    $("composer").reset();
    toast("Draft saved. Post it from Drafts when it's ready.");
    await load();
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
