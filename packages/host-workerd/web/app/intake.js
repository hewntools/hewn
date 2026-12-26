// SPDX-License-Identifier: AGPL-3.0-or-later
// The intake (a page, or in the change drawer), its proposal card, and kept conversations.
import { actorLabel, ago, api, appIcon, builderLabel, capRef, caps, clock, confirmDialog, dayLabel, enc, errorBox, fail, h, invalidateCaps, kindTag, markdown, menuGlyph, postStream, setWallpaper, toast } from "../kit.js";
import { agentTile } from "./agents.js";
import { briefParts, changeLine } from "./brief.js";
import { brandTile, goAfter, goWith, HEWNS_TOOLS, hues, moment, onLeave, put, rewriter, settings, stillHere, takeHanded, topBar, view } from "./frame.js";
import { installFromFileOrLink, toolRef } from "./install.js";
import { jobModelOf, saveBuildModel } from "./home.js";
import { cadenceText } from "./schedules.js";
import { memoryNotice } from "./tool-actions.js";
import { draftText, scheduleText, turnOf } from "./turns.js";
import { sizeList, TEMPLATE_LABEL } from "./widgets.js";

export { askFeedbackOnOpen, conversationThread, inThread, intakePage, intakeView, modelChip, plural };

// ---------- B1 / G: the intake (a page, or a component in the change drawer) and the proposal card ----------

const slug = (s) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

/** #/new: the intake as a moment screen. `?connection=<service>` asks for a connection only. */
async function intakePage(q) {
  // Where a build started here goes: its page, only while the owner is still on this visit of it (hewn #346). Each
  // visit draws its own view, with its own guard; the query changes as it's used (replaceState).
  const goHere = goAfter({ once: false, ignoreQuery: true });
  const here = stillHere();
  const service = q.get("connection");
  setWallpaper(await hues(service ? [260, 200] : [125, 250]));
  if (!here()) return;
  const intake = intakeView({ mode: "create", q, connection: service, onBuilt: (b) => goHere(`#/b/${enc(b.buildId)}`) });
  // The normal top bar, its back button where the brand is.
  const [field, ...rest] = moment({ class: "new-ascii" }, topBar(service ? "accounts" : "", { back: service ? ["Connections", "#/connections"] : ["Home", "#/"] }), h("div", { class: "moment-col" }, intake.el));
  view(field, ...rest);
  markBelowSmallLines(field.querySelector("pre"), intake.el);
  intake.focus();
}

/** New on a phone: the H's dots start just below the page's small lines ("New tool", "Or install"), wherever the screen's
 *  height and the box's growth put them, and the rest of it runs off the foot. Wider, app.css places it. */
function markBelowSmallLines(pre, col) {
  const phone = matchMedia("(max-width: 640px)");
  const place = () => {
    if (!phone.matches) return pre.style.removeProperty("top");
    const field = pre.parentElement.getBoundingClientRect();
    const lines = [...col.querySelectorAll(".eyebrow")].filter((e) => !e.closest(".thread") && e.getClientRects().length);
    const lowest = Math.max(0, ...lines.map((e) => e.getBoundingClientRect().bottom - field.top));
    // At rest the H's dots start about a seventh of the way down its box.
    pre.style.top = `${Math.round(lowest + 16 - pre.offsetHeight / 7)}px`;
  };
  const watch = new ResizeObserver(place);
  watch.observe(col);
  phone.addEventListener("change", place);
  addEventListener("resize", place);
  onLeave(() => (watch.disconnect(), phone.removeEventListener("change", place), removeEventListener("resize", place)));
  place();
}


/** Replies on their way, per kept conversation, so a view of it opened meanwhile picks them up. */
const inflight = new Map();
/** The view showing a kept conversation now, per key: where a reply lands when its own view was left. */
const shownViews = new Map();
const readKept = (key) => {
  try {
    return JSON.parse(sessionStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
};
const newSession = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

/**
 * The intake conversation. `mode` "create" (a new tool, or a connection) or "modify" (a change to
 * `cap`, in the drawer). Every reply that proposes something is one proposalCard; an earlier
 * proposal collapses to a line when a revised one arrives (G3). `onBuilt(build)` after a build starts; `onSeveral(builds)`,
 * when given, after several start at once (instead of going Home).
 */
function intakeView({ mode, cap, q, embedded = false, connection = null, onBuilt, onSeveral = null, thread: threadParts = null }) {
  // The page's address is this view's to rewrite on the visit it's made on: a build that ends after the owner has gone
  // on leaves the next page's address alone.
  const rewrite = rewriter();
  const capId = cap?.id;
  let all = new Map();
  caps().then((m) => (all = m)).catch(() => {});
  const widgetParam = q?.get("widget");
  const widgetsMode = widgetParam === "new";
  // Polish… (the tool's menu): "Polish it." in the box; once sent, the intake proposes a Polish, its note in the owner's terms.
  const polishMode = mode === "modify" && q?.get("polish") === "1";
  let focus = null;
  const messages = [];
  const thread = h("div", { class: "thread", "aria-live": "polite" });
  // Picking up an earlier conversation ("Continue from here" on a version, or the card on a change):
  // its turns show at the top as they were (proposals as cards), and go to the intake as context.
  let from = q?.get("from") || null;
  const earlierEl = h("div", { class: "thread earlier", hidden: true });
  thread.prepend(earlierEl);
  const continueFrom = async (buildId) => {
    from = buildId;
    // A picked-up conversation isn't kept (what was kept here goes).
    stopKeeping();
    // The cards name the tools a draft uses, so the map comes first.
    const [b, ctx, m] = await Promise.all([api(`/builds/${enc(buildId)}`), api(`/builds/${enc(buildId)}/context`), caps().catch(() => all)]);
    all = m;
    put(earlierEl, h("div", { class: "small faint earlier-label" }, `Earlier · the conversation that made v${b.resultVersion ?? "?"}`), conversationNodes(ctx.conversation ?? [], { mode: b.kind === "create" ? "create" : "modify", cap, all, version: b.resultVersion }));
    earlierEl.hidden = false;
    // A long conversation comes back above: the box is where you go on, so that's where it lands.
    requestAnimationFrame(() => (composer.scrollIntoView({ block: "end" }), input.focus()));
  };
  // The open conversation, kept for this tab per place (New, a tool's Change), so leaving and coming back
  // finds it as it was, its last proposal still buildable. Gone once something is built from it, or on + New.
  // Not for a picked-up one (from=, or Continue), widgets or a connection. Opened with text put in (Home's box, or
  // "Ask builder to fix this"), it's a new conversation: the one kept stays until this one is sent, then it's replaced.
  const keepKey = `hewn.intake.${mode === "create" ? "new" : `change.${capId}`}`;
  const keepable = !widgetsMode && !polishMode && !connection;
  // What the page that opened this handed it (Home's box, "Change it", "Ask builder to fix this", a Polish…): the
  // text for the box, and whether it goes. Never from the address: one alone opens an empty box.
  const handed = takeHanded(mode === "create" ? (connection ? `connection:${connection}` : "new") : `change:${capId}`);
  // A build on held work (its card's "Ask builder to fix"): the intake sees what it is, the build carries on from it.
  let held = q?.get("held") || null;
  // A failed build's "Ask builder to fix": why it failed waits in the box, and the build carries on from its files.
  let fixing = q?.get("failed") || null;
  const prefilled = !!handed?.text;
  // The Change drawer on a tool is its thread (#482): one per tool, kept in Hewn, the same in any tab and on any day.
  // `threadParts.build(buildId)` draws a build in it (the drawer's). Not for a Polish, widgets, held work or a failed
  // build, nor a conversation picked up from a version: those are their own, as before.
  const threadMode = !!threadParts && embedded && mode === "modify" && !!capId && inThread(q);
  // What's typed in the thread's box and not sent: this tab's, as the conversation was before.
  const draftKey = `hewn.thread.draft.${capId}`;
  // Whether this view keeps its conversation now: one put in, from its first send; not once it's built from.
  let keeps = keepable && !from && !prefilled && !threadMode;
  const kept = keeps ? readKept(keepKey) : null;
  // One session id for the conversation (what's attached is filed under it); a kept one goes on with its own.
  let session = kept?.session ?? newSession();
  // Why the last message has no reply: kept with the conversation, and shown again on return. Its box goes once a
  // later message lands (a reply, or why that one failed): a sign-in done meanwhile doesn't leave its error above the reply.
  let failed = null;
  let failedBox = null;
  // This view, for a reply that arrives after its own view was left (one of the conversation it shows).
  const me = {
    arrive: null,
    get session() {
      return session;
    },
  };
  if (keepable) (shownViews.set(keepKey, me), onLeave(() => shownViews.get(keepKey) === me && shownViews.delete(keepKey)));
  const finish = () => keeps && sessionStorage.removeItem(keepKey);
  const stopKeeping = () => (finish(), (keeps = false));
  // Built from: the page goes to the build, the drawer shows it. A reply still on its way (Build was pressed
  // while one was) is dropped, not kept again.
  const built = (b) => (threadMode ? builtInThread(b) : (stopKeeping(), shownViews.get(keepKey) === me && shownViews.delete(keepKey), (held || fixing) && doneWithHeld(), onBuilt(b)));
  if (from) continueFrom(from).catch(fail);
  // A change to a tool with a conversation behind it: a card in the chat offers to pick it up.
  const offer = h("div", { class: "card continue-card", hidden: true });
  thread.append(offer);
  if (mode === "modify" && capId && !from && !widgetsMode && !polishMode && !threadMode) {
    api(`/capabilities/${enc(capId)}`)
      .then(async (d) => {
        const last = d.versions?.find((v) => v.buildId);
        const ctx = last ? await api(`/builds/${enc(last.buildId)}/context`).catch(() => ({})) : {};
        if (!ctx.conversation?.length) return;
        put(
          offer,
          h("div", { class: "continue-title" }, "Continue the last conversation?"),
          h("div", { class: "small muted" }, `The chat that made v${last.version} comes along, so you don't explain the tool again.`),
          h("div", { class: "row tight continue-actions" }, h("button", { type: "button", class: "sm primary", onclick: () => (offer.remove(), continueFrom(last.buildId).catch(fail)) }, "Continue"), h("button", { type: "button", class: "sm ghost", onclick: () => offer.remove() }, "Start fresh")),
        );
        offer.hidden = false;
      })
      .catch(() => {});
  }
  // Grows with the text; Enter sends, Shift+Enter for a new line.
  const input = h("textarea", {
    class: "composer-input",
    rows: embedded ? 3 : 1,
    placeholder: connection ? `What should your tools do with ${connection}?` : mode === "create" ? "Track my coffee beans and how I rated each brew" : widgetsMode ? "The next word to practise, with buttons to grade it" : polishMode ? "Anything in particular? e.g. Make the chart the main thing" : "e.g. show pace per km in the table",
    "aria-label": "Message",
  });
  // What Send on an empty box asks in widgets or Polish mode (opened from the address alone, its box is empty).
  const modeText = widgetsMode ? "Suggest some widgets." : polishMode ? "Polish it." : "";
  input.value = handed ? handed.text || modeText || (connection ? `A connection to ${connection}, so my tools can use it.` : "") : "";
  const placeholder = input.placeholder;
  const grow = () => ((input.style.height = "auto"), (input.style.height = `${input.scrollHeight + input.offsetHeight - input.clientHeight}px`));
  input.addEventListener("input", grow);
  // Text put in for you ("Ask builder to fix this"): tall enough to read it whole, once it's on screen.
  let tries = 0;
  const growWhenShown = () => (input.offsetParent ? grow() : ++tries < 120 && requestAnimationFrame(growWhenShown));
  if (input.value) requestAnimationFrame(growWhenShown);
  window.addEventListener("resize", grow);
  onLeave(() => window.removeEventListener("resize", grow));
  input.addEventListener("keydown", (e) => e.key === "Enter" && !e.shiftKey && !e.isComposing && (e.preventDefault(), composer.requestSubmit()));
  const send = h("button", { type: "submit", class: embedded ? "" : "lg" }, "Send");
  // One box: the message, then the model it builds with (Settings › AI, changeable right here) and Send.
  // The conversation, what's typed but not sent, the widget it's about and why its last message failed.
  const keep = () => {
    startOver.hidden = !messages.length;
    if (threadMode) return keepDraft();
    if (!keeps) return;
    const draft = input.value.trim() ? input.value : "";
    if (!messages.length && !draft) return finish();
    try {
      sessionStorage.setItem(keepKey, JSON.stringify({ session, messages, ...(draft ? { draft } : {}), ...(focus ? { widget: focus.name } : {}), ...(failed ? { failed } : {}) }));
    } catch {
      // Full: it goes on unkept, rather than an older state of it coming back.
      finish();
    }
  };
  // After a round of questions: the owner's way to stop them and get a draft on the intake's assumptions.
  const draftNow = h("button", { type: "button", class: "link sm", hidden: true, onclick: () => ((input.value = "Draft it now with your assumptions, and list them."), composer.requestSubmit()) }, "Draft now");
  // Images and files for the request: pasted, dropped or attached; uploaded as they're added, sent as refs.
  const pending = [];
  const chips = h("div", { class: "attachments", hidden: true });
  const picker = h("input", { type: "file", multiple: true, accept: "image/*,text/*,.csv,.json,.md,.txt,.yaml,.yml,.toml,.sql,.js,.ts,.py,.sh,.html,.css", hidden: true, "aria-label": "Files to attach" });
  const attach = h("button", { type: "button", class: "ghost sm", onclick: () => picker.click() }, "Attach");
  const syncChips = () => ((chips.hidden = !pending.length), put(chips, pending.map((a) => attachmentChip(a, () => (pending.splice(pending.indexOf(a), 1), syncChips())))), syncSend());
  // Per message: up to 5 images and 10 files (Hewn checks the same as the message is sent).
  const perMessage = { image: 5, file: 10 };
  const addFiles = async (files) => {
    for (const f of files) {
      const kind = /^image\//.test(f.type) ? "image" : "file";
      if (pending.filter((a) => a.kind === kind).length >= perMessage[kind]) {
        fail(new Error(`Up to ${perMessage[kind]} ${kind}s per message`));
        continue;
      }
      try {
        pending.push(await uploadAttachment(f, session));
        syncChips();
      } catch (e) {
        fail(e);
      }
    }
  };
  picker.addEventListener("change", () => (addFiles([...picker.files]), (picker.value = "")));
  input.addEventListener("paste", (e) => {
    const files = [...(e.clipboardData?.files ?? [])];
    if (files.length) (e.preventDefault(), addFiles(files));
  });
  // A build started from this box goes with the model on its chip.
  const chip = modelChip();
  const composer = h("form", { class: "composer boxed" }, chips, input, h("div", { class: "composer-tools" }, attach, picker, draftNow, chip.el, send));
  composer.addEventListener("dragover", (e) => (e.preventDefault(), composer.classList.add("drop")));
  composer.addEventListener("dragleave", () => composer.classList.remove("drop"));
  composer.addEventListener("drop", (e) => (e.preventDefault(), composer.classList.remove("drop"), addFiles([...(e.dataTransfer?.files ?? [])])));
  // + New: a new conversation (this one goes, with anything typed), once the owner says so. In the page's heading (the drawer puts it in its head).
  const askNew = async () => {
    if (await confirmDialog({ title: "Start a new conversation?", body: "This one goes, with anything you've typed. Nothing has been built from it.", confirm: "Start new", cancel: "Keep it" })) clearConversation();
  };
  // In the tool's thread, Start over: the conversation going on is set aside (it stays in the thread, as a note ends it),
  // and the next message starts a new one. Elsewhere, + New.
  const startOver = threadMode
    ? h("button", { type: "button", class: "ghost sm", hidden: true, onclick: async () => {
          if (await confirmDialog({ title: "Start over?", body: "The conversation stays in the thread. Your next message starts a new one.", confirm: "Start over" })) setAside();
        } }, "Start over")
    : h("button", { type: "button", class: "ghost sm", hidden: true, "aria-label": "New conversation", onclick: () => askNew().catch(fail) }, "+ New");
  const heading = embedded
    ? h("div", { class: "drawer-title" }, widgetsMode ? "What should its widgets show?" : polishMode ? ["Polish ", cap ? capRef(cap, cap.id) : "it"] : mode === "create" ? "What should it do?" : "What should change?")
    : h("div", { class: "stack-sm" }, h("div", { class: "row between" }, h("div", { class: "eyebrow" }, connection ? "New connection" : held || fixing ? "New tool · fix" : "New tool"), startOver), h("div", { class: "display" }, connection ? `Connect ${connection}` : held || fixing ? "What should change?" : "What should it do?"));
  // Built on held work ("Ask builder to fix" on its card): what it continues, above the box, with the way back to its card.
  // Or on a failed build: the same row, saying so.
  const heldRow = (held || fixing) && h("div", { class: "notice info held-context", hidden: true });
  if (heldRow)
    Promise.all([api(`/builds/${enc(held ?? fixing)}`), caps().catch(() => all)])
      .then(([b, m]) => {
        const c = m.get(b.capabilityId);
        const who = actorLabel(b.requestedBy, m);
        const whose = who === "You" ? "your" : `${who}'s`;
        const what = b.kind === "create" ? `${whose} new tool, ` : `${whose} change to `;
        const still = held ? b.status === "review" : b.status === "failed" && !b.retriedAs;
        heldRow.classList.toggle("warn", !still);
        heldRow.classList.toggle("info", still);
        const state = held ? (still ? " · waiting for you" : " · no longer waiting for you") : still ? " · it failed" : " · fixed or retried since";
        put(heldRow, h("span", { class: "grow" }, held ? `Continues ${what}` : `Fixes ${what}`, capRef(c, b.capabilityId), state), h("a", { href: `#/b/${enc(held ?? fixing)}` }, "View ›"));
        heldRow.hidden = false;
      })
      .catch(() => {});
  // Built from the held work: this view and the address forget it, so the next change ("Change more") is an ordinary one.
  const doneWithHeld = () => {
    held = fixing = null;
    for (const k of ["held", "fix", "failed"]) q?.delete?.(k);
    heldRow?.remove();
    const [path, query = ""] = location.hash.split("?");
    const p = new URLSearchParams(query);
    if (!p.has("held") && !p.has("fix") && !p.has("failed")) return;
    for (const k of ["held", "fix", "failed"]) p.delete(k);
    rewrite(`${path}${[...p].length ? `?${p}` : ""}`);
  };
  // Q1 New: or install one: one of the Official Tools, or a file or link someone shared (gone once you're talking).
  const option = (glyph, title, sub, props) => h(props.href ? "a" : "button", { class: "card start-option", ...props }, glyph, h("span", { class: "grow col" }, h("span", { class: "strong" }, title), h("span", { class: "small muted" }, sub)), h("span", { class: "faint" }, "›"));
  const installOptions =
    mode === "create" &&
    !connection &&
    !held &&
    !fixing &&
    h(
      "div",
      { class: "start-from" },
      h("div", { class: "eyebrow" }, "Or install"),
      h(
        "div",
        { class: "start-options" },
        option(brandTile(32), "Official Tools", "Ready to install", { href: HEWNS_TOOLS }),
        option(h("span", { class: "start-file", "aria-hidden": "true" }, ".zip"), "A file or a link someone shared", "A .hewn.zip or its https link, up to 5 MB", { type: "button", onclick: () => installFromFileOrLink().catch(fail) }),
      ),
    );
  // Continue the last conversation? sits above the box, not in it.
  const el = embedded ? h("div", { class: "drawer-intake" }, heading, heldRow, thread, offer, composer) : h("div", { class: "stack-lg" }, heading, h("div", { class: "chat-col" }, heldRow, thread, offer, composer, installOptions));
  const say = (who, text, attachments) => (installOptions && (installOptions.hidden = true), thread.append(who === "them" ? themBubble(text) : h("div", { class: `bubble ${who}` }, text, attachmentsView(attachments))));
  const syncSend = () => send.classList.toggle("primary", !!(input.value.trim() || modeText) || pending.length > 0);
  input.addEventListener("input", syncSend);
  syncSend();

  let latest = null;
  /** A new proposal: the one before it collapses to one line that can be opened again. */
  const showProposal = (card, summary) => {
    if (latest) {
      const old = latest;
      old.card.classList.add("superseded");
      old.card.querySelectorAll("button, input").forEach((b) => (b.disabled = true));
      old.card.hidden = true;
      const line = h("button", { class: "earlier-proposal link small" }, `Earlier proposal · ${old.summary} · replaced ▸`);
      line.addEventListener("click", () => ((old.card.hidden = !old.card.hidden), (line.textContent = `Earlier proposal · ${old.summary} · replaced ${old.card.hidden ? "▸" : "▾"}`)));
      old.card.before(line);
    }
    latest = { card, summary };
    thread.append(card);
    // Drawn while a reply is on its way: its Build starts off.
    card.querySelectorAll("button[data-build]").forEach((b) => b.recount?.());
    card.scrollIntoView({ block: "nearest" });
  };
  const keepTalking = () => input.focus();

  /** The version a change makes, for its card. */
  const nextVersionOf = () => (capId ? api(`/capabilities/${enc(capId)}`).then((d) => Math.max(0, ...d.versions.map((v) => v.version)) + 1).catch(() => null) : null);
  /** A reply in the thread and in the conversation: as it arrives (`live`, and kept), or again from the kept one. */
  const showReply = (reply, live, nextVersion) => {
    // Questions come as one message, with the questions as a list; a proposal's message sits above its card.
    if (reply.message && reply.kind !== "questions") say("them", reply.message);
    if (reply.official?.length && reply.kind !== "questions") thread.append(officialNote(reply.official));
    draftNow.hidden = reply.kind !== "questions";
    // A rule it proposes to remember (or drop) for later builds: saved once the owner presses Keep (or Remove). Only as
    // it arrives: not again on return, nor for a reply that came while no view was looking (nothing is saved then).
    if (live) for (const [what, list] of [["remember", reply.proposed?.remember ?? []], ["forget", reply.proposed?.forget ?? []]]) for (const x of list) thread.append(memoryNotice(what, x, cap, session));
    // Schedules set here (the drawer stays on the conversation) or from the page: done, not kept any more.
    const ctx = { mode, cap, all, connection, keepTalking, onBuilt: built, onSeveral, embedded, nextVersion, messages, held, failedBuild: fixing, modelAsk: chip.choice, done: (text) => (threadMode ? noteInThread(text) : (stopKeeping(), thread.append(h("div", { class: "notice ok" }, h("span", {}, text))))), finished: stopKeeping, inThread: threadMode };
    if (reply.kind === "questions") {
      messages.push(turnOf(reply));
      say("them", chatText(reply.message, reply.questions));
    } else if (reply.kind === "answer") {
      // A question about Hewn, answered above (no card): remembered, so "ok, build that" follows on.
      messages.push(turnOf(reply));
    } else if (reply.kind === "widgets") {
      // Remembered as text, so a follow-up ("make the second one bigger") can refer to them.
      messages.push(turnOf(reply));
      if (!reply.proposals.length) say("them", "No widgets to suggest for this. Say what you'd like to see.");
      else showProposal(...proposalCard("widgets", reply.proposals, ctx));
    } else if (reply.kind === "ideas") {
      // Remembered in full, so "build the first two" or "make #3 simpler" revises them rather than starting over.
      messages.push(turnOf(reply));
      showProposal(...proposalCard("ideas", reply.ideas, ctx));
    } else if (reply.kind === "schedules") {
      messages.push(turnOf(reply));
      showProposal(...proposalCard("schedules", reply.schedules, ctx));
    } else if (reply.kind === "polish") {
      // The note as text too, so "and darker" revises it.
      messages.push(turnOf(reply));
      showProposal(...proposalCard("polish", [reply.polish], ctx));
    } else if (reply.kind === "new_tool") {
      // Only a connection is built first from a change: a new tool starts from New tool, its draft in the box (not sent).
      // It takes a proposal's place: an earlier card (a change that needs this tool) can't be built from here any more,
      // and a later one replaces it.
      messages.push(turnOf(reply));
      showProposal(newToolNote(reply.draft, false, keeps || threadMode), `new tool ${reply.draft.name}`);
    } else {
      // The whole draft, so "Keep talking" changes it instead of starting over.
      messages.push(turnOf(reply));
      showProposal(...proposalCard("draft", [reply.draft], ctx));
    }
    if (live) keep();
  };

  // "Stopped." under a stopped turn: it goes once the next message is sent.
  let stoppedNote = null;
  const ask = async (e) => {
    e?.preventDefault();
    const text = input.value.trim() || modeText;
    // One turn at a time: the box is disabled while the intake answers (Draft now submits through here too), and Send
    // is Stop while a reply another tab asked for is on its way.
    if (!text || input.disabled || pendingStop) return;
    // A message may be attachments alone ("like this", with a screenshot).
    if (!text && !pending.length) return;
    if (focus === null && widgetParam && !widgetsMode && capId) focus = ((await api(`/capabilities/${enc(capId)}`).catch(() => null))?.widgets ?? []).find((w) => w.name === widgetParam) ?? false;
    // A new conversation is kept from its first message (one put in replaces the conversation kept before). Not one on
    // held work or a failed build: brought back later without it, its Build would make an ordinary change.
    if (!messages.length) keeps = keepable && !from && !held && !fixing && !threadMode;
    // What was attached goes with this turn, as refs (the bytes are already up).
    const attachments = pending.splice(0).map(({ ref, kind, name, mediaType, bytes, width, height }) => ({ ref, kind, name, mediaType, bytes, width, height }));
    syncChips();
    messages.push({ role: "user", content: text, ...(attachments.length ? { attachments } : {}) });
    failed = null;
    heading.hidden = embedded;
    offer.remove();
    stoppedNote?.remove();
    say("me", text, attachments);
    input.value = "";
    input.placeholder = ""; // the example is for an empty conversation
    keep();
    grow();
    syncSend();
    // The request outlives this view: leave and come back, and the view then showing this conversation takes the reply.
    const stop = new AbortController();
    // In the thread, the reply goes on in Hewn if this page goes (a reload, a closed tab): Stop tells Hewn first.
    const stopThread = () => api(`/capabilities/${enc(capId)}/thread/reply`, { method: "DELETE" }).catch(() => {});
    const flight = { session, listeners: new Set(), last: null, stop: () => (threadMode ? stopThread().finally(() => stop.abort()) : stop.abort()) };
    sending = true;
    if (keeps) inflight.set(keepKey, flight);
    const settle = awaitReply(flight);
    let result;
    try {
      let reply = null;
      let failure = null;
      const progress = (data) => ((flight.last = { ...flight.last, ...data }), flight.listeners.forEach((f) => f(data)));
      // In the thread only the new turn goes: the conversation is the thread's, in Hewn.
      const body = threadMode
        ? { mode, capabilityId: capId, thread: true, turn: { content: text, ...(attachments.length ? { attachments } : {}) }, messages: [], session, ...(focus ? { widget: focus.name } : {}) }
        : { mode, capabilityId: capId, ...(focus ? { widget: focus.name } : {}), ...(polishMode ? { polish: true } : {}), messages, session, ...(from || held || fixing ? { earlier: { buildId: from ?? held ?? fixing } } : {}) };
      await postStream("/intake", (name, data) => (name === "progress" ? progress(data) : name === "reply" ? (reply = data) : name === "error" && (failure = data.message)), body, stop.signal);
      if (failure || !reply) throw new Error(failure ?? "The intake didn't answer");
      result = { reply };
    } catch (err) {
      result = stop.signal.aborted ? { stopped: true } : { error: err };
    }
    // Only its own: a conversation sent since (opened with text to send) has replaced this one, and waits for its reply.
    if (inflight.get(keepKey) === flight) inflight.delete(keepKey);
    sending = false;
    settle();
    const there = keeps ? shownViews.get(keepKey) : me;
    if (there === me) return land(result, text);
    // This view was left: the one showing this conversation now takes the reply, or it's kept for when it's
    // opened, with why it failed. Once another conversation has replaced this one, it's dropped.
    if (there?.session === flight.session && there.arrive) return there.arrive(result, text);
    const k = readKept(keepKey);
    if (k?.session !== flight.session || result.stopped) return;
    try {
      sessionStorage.setItem(keepKey, JSON.stringify({ ...k, ...(result.reply ? { messages: [...k.messages, turnOf(result.reply)] } : { failed: result.error.message || String(result.error) }) }));
    } catch {
      // Full: on return its message goes back in the box, to send again.
    }
  };

  /** A reply on its way (sent here or in another tab): a proposal's Build is off until it comes. */
  const replying = (on) => {
    thread.toggleAttribute("data-replying", on);
    thread.querySelectorAll("button[data-build]").forEach((b) => b.recount?.());
  };
  /** A reply on its way, shown here: the typing dots, what it's doing, its words as they come. Send is Stop. Returns the clean-up. */
  const awaitReply = (flight) => {
    const typing = h("div", { class: "bubble them typing", role: "status", "aria-label": "Thinking" }, h("i"), h("i"), h("i"));
    const activity = h("div", { class: "small faint intake-activity" });
    const live = h("div", { class: "thread" });
    thread.append(live, typing, activity);
    input.disabled = true;
    draftNow.disabled = true;
    startOver.disabled = true;
    const stopBtn = h("button", { type: "button", class: `stop-btn ${embedded ? "" : "lg"}`, "aria-label": "Stop", title: "Stop", onclick: () => flight.stop() }, h("span", { class: "stop-square", "aria-hidden": "true" }));
    send.replaceWith(stopBtn);
    replying(true);
    const showProgress = (p) => {
      if (p.activity) activity.textContent = `${p.activity}…`;
      if (p.message === undefined && p.questions === undefined) return;
      activity.textContent = "";
      put(live, p.message || p.questions?.length ? themBubble(chatText(p.message, p.questions)) : null);
    };
    if (flight.last) showProgress(flight.last);
    flight.listeners.add(showProgress);
    return () => {
      flight.listeners.delete(showProgress);
      typing.remove();
      live.remove();
      activity.remove();
      stopBtn.replaceWith(send);
      replying(false);
      input.disabled = false;
      draftNow.disabled = false;
      startOver.disabled = false;
      syncSend();
      grow();
      input.focus();
    };
  };

  /** Where a turn ends up in this view: the reply, why it failed, or (stopped) its message back in the box. */
  const land = async (result, text) => {
    failedBox?.remove();
    failedBox = null;
    if (threadMode) announce();
    if (result.reply) return showReply(result.reply, true, await nextVersionOf());
    // In the thread, a turn that got no reply isn't kept there: it goes back in the box, to send again.
    if (result.stopped || threadMode) {
      messages.pop();
      thread.lastElementChild?.classList.contains("me") && thread.lastElementChild.remove();
      input.value = text;
      keep();
      stoppedNote?.remove();
      if (!result.stopped) return void thread.append((failedBox = errorBox(result.error)));
      thread.append((stoppedNote = h("div", { class: "small faint" }, "Stopped.")));
      return;
    }
    failed = result.error.message || String(result.error);
    keep();
    thread.append((failedBox = errorBox(result.error)));
    // Widgets don't need the intake: the builder can still make what was asked (or pick itself).
    if (widgetsMode) thread.append(h("div", { class: "row tight" }, h("button", { onclick: async () => buildWidgets(cap, /^suggest some widgets\.?$/i.test(text) ? "" : text, messages, await chip.choice()).then(onBuilt, fail) }, "Build without suggestions")));
  };

  /** A new conversation, in a new session: this one and anything typed or attached go; the page is as new. */
  const clearConversation = () => {
    finish();
    session = newSession();
    messages.length = 0;
    pending.length = 0;
    syncChips();
    failed = null;
    failedBox = null;
    focus = null;
    latest = null;
    while (earlierEl.nextSibling) earlierEl.nextSibling.remove();
    input.value = "";
    input.placeholder = placeholder;
    draftNow.hidden = true;
    heading.hidden = false;
    if (installOptions) installOptions.hidden = false;
    startOver.hidden = true;
    syncSend();
    grow();
    input.focus();
  };
  input.addEventListener("input", () => keep());

  // ---------- the tool's thread (#482): drawn from Hewn's copy, kept up with other tabs ----------
  // A send of this view's own on its way: what other tabs say isn't drawn over it.
  let sending = false;
  const keepDraft = () => {
    try {
      if (input.value.trim()) sessionStorage.setItem(draftKey, input.value);
      else sessionStorage.removeItem(draftKey);
    } catch {
      // Full: what's typed stays in the box, unkept.
    }
  };
  // Another tab on this browser hears of a change at once; another device's shows when this tab is looked at again.
  const channel = threadMode && "BroadcastChannel" in window ? new BroadcastChannel("hewn.thread") : null;
  // This view's own change: other tabs draw it; this one, which shows it already, notes the thread as it now is.
  const announce = () => (channel?.postMessage({ capabilityId: capId }), void seen());
  // The builds this view drew as they ran: each keeps its panel (and its "vN is ready"), whatever comes after.
  const drawnBuilds = new Map();
  let liveVersion = null;
  let lastDay = null;
  const dayLine = (at) => {
    const d = new Date(at).toDateString();
    if (d === lastDay) return null;
    lastDay = d;
    return h("div", { class: "thr-day" }, dayLabel(at));
  };
  /** A build in the thread: its panel while it runs (or once drawn here), else a line for how it ended. */
  const buildEntry = (buildId, b, at, own = new Set()) => {
    // A retry carries it on: the line says how that one went. A fix in the thread has a line of its own (`own`).
    const r = b?.retriedAs && !own.has(b.retriedAs.id) ? b.retriedAs : null;
    const id = r?.id ?? buildId;
    const status = r?.status ?? b?.status;
    if (drawnBuilds.has(id)) return drawnBuilds.get(id);
    if (!b || ["waiting", "open", "building", "validating"].includes(status)) {
      const el = threadParts.build(id);
      drawnBuilds.set(id, el);
      return el;
    }
    const version = r ? r.version : b.resultVersion;
    const what = b.request?.polish ? "Polish" : changeLine(String(b.request?.request ?? b.request?.purpose ?? ""));
    const time = h("span", { class: "thr-time" }, at ? clock(at) : "");
    if (status === "promoted" && version) {
      const live = version === liveVersion;
      return h("div", { class: "thr-ver" }, h("span", { class: live ? "dot ok" : "dot" }), h("span", { class: "grow clip-1" }, h("b", {}, `v${version}`), live ? " · live" : "", what ? ` · ${what}` : ""), h("a", { class: "btn link sm", href: `#/c/${enc(capId)}/v/${version}` }, "Details"), time);
    }
    const [dot, words] = status === "review" ? ["dot warn", "Waits for your approval"] : status === "failed" ? ["dot danger", "The build failed"] : ["dot", "The build was stopped"];
    return h("div", { class: "thr-ver" }, h("span", { class: dot }), h("span", { class: "grow clip-1" }, words, what ? ` · ${what}` : ""), h("a", { class: "btn link sm", href: `#/b/${enc(id)}` }, "View"), time);
  };
  /** What the server puts before the owner's words in a fix's request (FIX_MARK in builds.ts). */
  const FIX_MARK = "--- Fix request ---";
  /**
   * Who asked for a build that came in by another way than this box (hewn #494), as a turn above it: an agent's
   * request, which names the agent; a Polish; an Ask builder to fix. `said`: the owner's last words for it in its panel,
   * drawn under the head instead of as a bubble above it.
   */
  const askedTurn = (b, at, said) => {
    const head = (icon, who, words) => h("div", { class: "thr-turn-head" }, icon, h("span", { class: "grow" }, h("b", {}, who), words), h("span", { class: "thr-time" }, at ? clock(at) : ""));
    const quote = (text) => text && h("div", { class: "quote pretty" }, text);
    const who = actorLabel(b.requestedBy, all);
    const text = String(b.request?.request ?? "");
    if (who && who !== "You") return h("div", { class: "thr-turn" }, head(agentTile(b.requestedBy, who, 20), who, " asked"), quote(text));
    // A fix (of a Polish too): the owner's words after the mark the server puts before them.
    if (b.request?.retryOf || b.request?.fixOf) return h("div", { class: "thr-turn" }, head(menuGlyph("fix"), "Ask builder to fix", " · you sent"), quote(said ?? String(b.request.polish ? (b.request.note ?? "") : text).split(FIX_MARK)[1]?.trim() ?? ""));
    if (b.request?.polish) return h("div", { class: "thr-turn" }, head(menuGlyph("polish"), "Polish", " · you sent"), quote(b.request.note ?? ""));
    return null;
  };
  /** A build started here: it joins the thread under the conversation it ends. */
  const builtInThread = (b) => {
    onBuilt(b, true);
    // Its proposal, built: what spends the account and Keep talking / Build go, as the thread draws a built one.
    latest?.card.querySelectorAll("[data-until-built]").forEach((e) => e.remove());
    messages.length = 0;
    latest = null;
    startOver.hidden = true;
    thread.append(...[dayLine(new Date().toISOString()), buildEntry(b.buildId, null)].filter(Boolean));
    // The build in view, the box under it; again once its card has drawn.
    const show = () => composer.scrollIntoView({ block: "end" });
    requestAnimationFrame(show);
    setTimeout(show, 800);
    announce();
  };
  /** Schedules set from the thread: done, and the conversation with it. */
  const noteInThread = (text) => {
    messages.length = 0;
    latest = null;
    startOver.hidden = true;
    thread.append(h("div", { class: "notice ok" }, h("span", {}, text)));
    api(`/capabilities/${enc(capId)}/thread`, { method: "POST", body: { note: text } }).then(announce, fail);
  };
  /** Start over: a note ends the conversation going on, with no build; what's above stays in the thread. */
  const setAside = () => {
    const text = "Started over. What's above doesn't go with your next message.";
    // Its last proposal is set aside too: no Build from here (a reload draws it read-only, as it does a built one).
    latest?.card.querySelectorAll("[data-until-built]").forEach((e) => e.remove());
    messages.length = 0;
    latest = null;
    startOver.hidden = true;
    draftNow.hidden = true;
    thread.append(h("div", { class: "thr-note" }, text));
    api(`/capabilities/${enc(capId)}/thread`, { method: "POST", body: { note: text } }).then(announce, fail);
    input.focus();
  };
  // A reply on its way that this view didn't send (another tab, or this one before a reload): its dots and what it's
  // doing, until it lands. Send is Stop meanwhile, as for a reply sent here; stopped, or failed, its message goes back
  // in the box (an empty one).
  let pendingEl = null;
  let pollTimer = null;
  /** The pending reply shown: the owner's turn it answers, its words, and whether Stop was pressed here. */
  let watched = null;
  let pendingStop = null;
  const pendingControls = (on) => {
    if (on && !pendingStop) {
      pendingStop = h("button", { type: "button", class: `stop-btn ${embedded ? "" : "lg"}`, "aria-label": "Stop", title: "Stop" }, h("span", { class: "stop-square", "aria-hidden": "true" }));
      pendingStop.onclick = () => {
        if (watched) watched.stopped = true;
        pendingStop.disabled = true;
        api(`/capabilities/${enc(capId)}/thread/reply`, { method: "DELETE" }).then(() => refresh(), fail);
      };
      send.replaceWith(pendingStop);
      draftNow.disabled = startOver.disabled = true;
      replying(true);
    } else if (!on && pendingStop) {
      pendingStop.replaceWith(send);
      pendingStop = null;
      draftNow.disabled = startOver.disabled = false;
      replying(false);
      syncSend();
    }
  };
  const showPending = (p) => {
    pendingEl?.remove();
    pendingEl = null;
    clearTimeout(pollTimer);
    pendingControls(!!p && !sending);
    if (!p || sending) return;
    pendingEl = h("div", { class: "thread" }, h("div", { class: "bubble them typing", role: "status", "aria-label": "Thinking" }, h("i"), h("i"), h("i")), p.progress?.activity && h("div", { class: "small faint intake-activity" }, `${p.progress.activity}…`));
    thread.append(pendingEl);
    pollTimer = setTimeout(() => void refresh(), 1500);
  };
  let shownAt = "";
  const sigOf = (t) => `${t.entries.at(-1)?.seq ?? 0}:${t.pending?.seq ?? ""}`;
  /** The whole thread: what led to each version (as it was, read-only), the versions, then the conversation going on. */
  const drawThread = async (t) => {
    shownAt = sigOf(t);
    // The pending reply shown here ended without one: its turn left the thread (stopped, or it failed).
    const dropped = watched && !t.pending && !t.entries.some((e) => e.seq === watched.seq) ? watched : null;
    watched = null;
    liveVersion = t.live;
    all = await caps().catch(() => all);
    const nextVersion = await nextVersionOf();
    messages.length = 0;
    latest = null;
    lastDay = null;
    failedBox = null;
    put(thread, earlierEl);
    // The conversation going on starts after the last build or note, past builds asked for another way meanwhile (set aside).
    const open = t.entries.findLastIndex((e) => (e.kind === "build" || e.kind === "note") && !e.aside) + 1;
    // The build a turn led to: the next one (the tool's first, made on New, or a change).
    const ledTo = (i) => {
      const next = t.entries.slice(i).find((e) => e.kind === "build");
      return next ? t.builds[next.buildId] : undefined;
    };
    const own = new Set(t.entries.filter((e) => e.kind === "build").map((e) => e.buildId));
    // A fix's last words from its panel: under its "Ask builder to fix" (drawn there, not as a bubble).
    const isFix = (e) => e?.kind === "build" && (t.builds[e.buildId]?.request?.retryOf || t.builds[e.buildId]?.request?.fixOf);
    const fixWords = (i) => (t.entries[i - 1]?.kind === "user" ? t.entries[i - 1].turn.content : undefined);
    t.entries.forEach((e, i) => {
      if (e.kind === "user" && isFix(t.entries[i + 1])) return;
      const day = dayLine(e.at);
      if (day) thread.append(day);
      if (e.kind === "build") {
        const b = t.builds[e.buildId];
        if (!b) return;
        const turn = askedTurn(b, e.at, fixWords(i));
        return thread.append(...[turn, buildEntry(e.buildId, b, e.at, own)].filter(Boolean));
      }
      if (e.kind === "note") return thread.append(h("div", { class: "thr-note" }, e.text));
      if (i < open || e.aside) {
        const b = ledTo(i);
        return thread.append(...[conversationNodes([e.turn], { mode: b?.kind === "create" ? "create" : "modify", cap, all, version: b?.retriedAs?.version ?? b?.resultVersion })].flat(Infinity).filter(Boolean));
      }
      const reply = e.kind === "intake" ? (e.turn.reply ?? legacyReply(e.turn.content, "modify")) : null;
      if (reply) showReply(reply, false, nextVersion);
      else (messages.push(e.turn), say(e.kind === "user" ? "me" : "them", e.turn.content, e.turn.attachments));
    });
    // A build of the tool running that the thread didn't start (an agent's): followed at its foot, as the drawer did.
    if (threadParts.building && !t.entries.some((e) => e.kind === "build" && (e.buildId === threadParts.building || t.builds[e.buildId]?.retriedAs?.id === threadParts.building))) thread.append(buildEntry(threadParts.building, null));
    stoppedNote = null;
    showPending(t.pending);
    if (t.pending && !sending) {
      const turn = t.entries.find((e) => e.seq === t.pending.seq);
      watched = { seq: t.pending.seq, text: turn?.turn?.content ?? "", stopped: false };
    }
    if (dropped) {
      const back = !!dropped.text && !input.value.trim();
      if (back) ((input.value = dropped.text), keepDraft(), grow(), syncSend());
      thread.append((stoppedNote = h("div", { class: "small faint" }, dropped.stopped ? "Stopped." : back ? "No reply came. Your message is back in the box." : "No reply came.")));
    }
    heading.hidden = t.entries.length > 0;
    startOver.hidden = !messages.length;
    draftNow.hidden = !messages.length || messages.at(-1)?.reply?.kind !== "questions";
    requestAnimationFrame(() => composer.scrollIntoView({ block: "end" }));
  };
  const seen = async () => {
    const t = await api(`/capabilities/${enc(capId)}/thread`).catch(() => null);
    if (t && !sending) shownAt = sigOf(t);
  };
  const refresh = async () => {
    if (sending) return;
    const t = await api(`/capabilities/${enc(capId)}/thread`).catch(() => null);
    if (!t || sending) return;
    if (sigOf(t) !== shownAt) await drawThread(t);
    else showPending(t.pending);
  };
  let threadReady = Promise.resolve();
  if (threadMode) {
    if (channel) channel.onmessage = (e) => e.data?.capabilityId === capId && void refresh();
    const onVisible = () => !document.hidden && void refresh();
    document.addEventListener("visibilitychange", onVisible);
    onLeave(() => (channel?.close(), clearTimeout(pollTimer), document.removeEventListener("visibilitychange", onVisible)));
    // What was typed and not sent comes back, unless the page that opened the drawer put text in.
    if (!handed) {
      try {
        input.value = sessionStorage.getItem(draftKey) ?? "";
      } catch {
        // Not readable: an empty box.
      }
    }
    input.disabled = draftNow.disabled = true;
    threadReady = api(`/capabilities/${enc(capId)}/thread`)
      .then(drawThread)
      .catch(fail)
      .finally(() => ((input.disabled = draftNow.disabled = false), syncSend(), grow(), input.focus()));
  }

  composer.addEventListener("submit", ask);
  // Back where it was left (this tab): the turns as they were, the last proposal buildable again, what was
  // typed in the box, why the last message failed; and a reply still on its way lands here.
  if (kept?.messages?.length || kept?.draft) {
    // A reply on its way for this conversation (not for one it replaced).
    const flight = inflight.get(keepKey)?.session === kept.session ? inflight.get(keepKey) : null;
    const turns = [...(kept.messages ?? [])];
    failed = kept.failed ?? null;
    if (kept.widget) focus = { name: kept.widget };
    // A message the intake never answered (and isn't answering, nor failed at) goes back in the box, to send again.
    const unanswered = !flight && !failed && turns.at(-1)?.role === "user" ? turns.pop() : null;
    if (turns.length) (offer.remove(), (heading.hidden = embedded), (input.placeholder = ""));
    // Nothing to send or start over until it's all back.
    input.disabled = draftNow.disabled = startOver.disabled = true;
    let settle = null;
    const ready = (async () => {
      try {
        // The cards name the tools a draft uses, and the version a change makes: both first, once.
        all = await caps().catch(() => all);
        const nextVersion = await nextVersionOf();
        for (const t of turns) {
          if (t.role === "intake" && t.reply) showReply(t.reply, false, nextVersion);
          else (messages.push(t), say(t.role === "user" ? "me" : "them", t.content, t.attachments));
        }
        if (failed) thread.append((failedBox = errorBox(failed)));
        input.value = kept.draft ?? unanswered?.content ?? "";
        keep();
      } finally {
        if (flight && inflight.get(keepKey) === flight) settle = awaitReply(flight);
        else ((input.disabled = draftNow.disabled = startOver.disabled = false), syncSend(), grow(), input.focus());
      }
    })().catch(fail);
    me.arrive = (result, text) => ready.then(() => (settle?.(), land(result, text)));
  }
  // Opened with what the owner typed and sent elsewhere (Home's box, Info's "Change it"): sent. Text Hewn
  // puts in the box (a new widget, a Polish, a connection, "Ask builder to fix this") waits for the owner's
  // Send, so they can add to it first (the owner, 2026-11-02). Only ever a send the page handed over.
  if (handed?.send && input.value.trim()) threadMode ? threadReady.then(() => ask()) : setTimeout(ask);
  return {
    el,
    // In a drawer, its head holds + New, or Start over in the thread (the page has + New in its heading).
    startOver: embedded ? startOver : null,
    // The drawer is the tool's thread.
    inThread: threadMode,
    focus: () => (input.focus(), grow()),
    setText: (t) => ((input.value = t), syncSend(), input.focus(), grow()),
  };
}

/**
 * Official Tools the intake named as covering the request: each by its name with its glyph, linked to its page among
 * Official Tools, where the owner installs it. Only tools on the shelf are drawn: Hewn kept only those, and an id it
 * doesn't find there (a shelf changed since) isn't shown.
 */
function officialNote(ids) {
  const box = h("div", { class: "notice official-note", hidden: true });
  api("/hub").then(
    (r) => {
      const cards = ids.map((id) => (r.tools ?? []).find((t) => t.id === id)).filter(Boolean);
      if (!cards.length) return;
      const named = (c) => h("a", { href: `#/new/tools/${enc(c.id)}` }, toolRef(c.id, { shelf: r.tools }), c.kind === "connection" ? " connection" : "");
      const list = cards.map(named).flatMap((w, i) => (i === 0 ? [w] : [i === cards.length - 1 ? " and " : ", ", w]));
      put(box, h("span", { class: "grow" }, "In Official Tools: ", list, "."));
      box.hidden = false;
    },
    () => {},
  );
  return box;
}

/**
 * Whether a Change drawer opened with this address is the tool's thread (#482): not when it opens a Polish, new
 * widgets, held work or a failed build ("Ask builder to fix"), nor a version's conversation ("Continue from here").
 */
const inThread = (q) => !(q?.get("polish") === "1" || q?.get("widget") === "new" || q?.has("held") || q?.has("failed") || q?.has("from"));

/** The intake's message and its questions as one chat message: paragraphs, the questions numbered. */
const chatText = (message, questions) => [message, ...(questions ?? []).filter(Boolean).map((q, i) => `${i + 1}. ${q}`)].filter(Boolean).join("\n\n");
/** The intake's side of the chat: its text as light Markdown (bold, lists, code); the owner's stays as typed. */
const themBubble = (text, attachments) => h("div", { class: "bubble them md" }, markdown(text), attachmentsView(attachments));

/** Start a widgets build (only widgets change). `conversation`: the chat that led to it, kept with the build; `ask`: the chip's model. */
const buildWidgets = (cap, request, conversation, ask = {}, thread = false) => api(`/capabilities/${enc(cap.id)}/widgets`, { method: "POST", body: { ...(request ? { request } : {}), ...(conversation?.length ? { conversation } : {}), ...ask, ...(thread ? { thread: true } : {}) } });

/**
 * In the intake's chat box: the model building runs on, and its menu, like a chat app's. It is the
 * Settings › AI choice, changed right here: the current model, an effort slider, then the other
 * models (and a full name). `choice()`: what it shows, which a build started from its box asks for
 * (so another tab's pick in between doesn't change it); looked at again, it shows what's set now.
 */
function modelChip() {
  const name = h("span", { class: "model-name" }, "Model");
  const effortEl = h("span", { class: "faint" });
  const chip = h("button", { type: "button", class: "ghost sm model-chip", "aria-haspopup": "menu", title: "Model for building (Settings › AI)" }, name, effortEl, h("span", { class: "caret", "aria-hidden": "true" }));
  let ctx = null;
  let menu = null;
  const cap = (x) => (x ? x[0].toUpperCase() + x.slice(1) : "");
  const load = async () => {
    const s = await api("/settings");
    ctx = { s, bCat: await api(`/tools/${enc(s.builder)}/models`) };
    return ctx;
  };
  const labelOf = (cat, id) => cat?.models.find((m) => m.id === (id ?? "default"))?.label ?? id ?? "Default";
  // V2: "Claude Code · Fable · high": who builds, on what, how hard.
  const paint = () => {
    const m = jobModelOf(ctx.s, "builder");
    // Hosted builds on one builder: its name goes without saying.
    name.textContent = [ctx.s.builder !== "remote" && builderLabel(ctx.s.builder), labelOf(ctx.bCat, m.model)].filter(Boolean).join(" · ");
    effortEl.textContent = m.effort ? `· ${m.effort}` : "";
  };
  load().then(paint).catch(() => (chip.hidden = true));
  // The setting may have changed in another tab: when this one is looked at again, the chip reads it again.
  const onVisible = () => {
    if (!chip.isConnected) return document.removeEventListener("visibilitychange", onVisible);
    if (!document.hidden && ctx) load().then(() => (paint(), render())).catch(() => {});
  };
  document.addEventListener("visibilitychange", onVisible);
  onLeave(() => document.removeEventListener("visibilitychange", onVisible));
  /**
   * The model and effort on the chip ("default": the builder's own), for a build about to start; none before it's read
   * (Hewn's setting goes then). Its model names one builder's: when another tab switched the builder, the chip reads
   * the setting again and asks for none (the new builder's own setting goes).
   */
  const choice = async () => {
    if (!ctx) return {};
    const now = await api("/settings").catch(() => null);
    if (now && now.builder !== ctx.s.builder) {
      ctx.s = now;
      load().then(() => (paint(), render())).catch(() => {});
      return {};
    }
    const m = jobModelOf(ctx.s, "builder");
    return { model: m.model ?? "default", ...(m.effort ? { effort: m.effort } : {}) };
  };

  /** Save the builder's model and effort. In order: a slider moved right after a model pick must not write over it. */
  let saving = Promise.resolve();
  const save = (change) => (saving = saving.then(() => saveNow(change)));
  const saveNow = async (change) => {
    try {
      ctx.s = await saveBuildModel(ctx.s, ctx.s.builder, { ...jobModelOf(ctx.s, "builder"), ...change });
      paint();
    } catch (e) {
      fail(e);
    }
  };
  const row = (main, sub, { checked = false, onClick } = {}) =>
    h(
      "button",
      { type: "button", role: "menuitemradio", "aria-checked": String(checked), class: "mm-row", onclick: (e) => (e.stopPropagation(), onClick?.()) },
      h("span", { class: "grow col" }, h("span", {}, main), sub && h("span", { class: "sub" }, sub)),
      checked && h("span", { class: "model-tick", "aria-hidden": "true" }, "✓"),
    );
  /** The current model, the effort slider, then the other models. */
  const section = (cat) => {
    const cur = jobModelOf(ctx.s, "builder");
    const curId = cur.model ?? "default";
    const curModel = cat.models.find((m) => m.id === curId) ?? { id: curId, label: curId, description: "A model by its full name" };
    const efforts = curModel.efforts ?? cat.models[0]?.efforts ?? [];
    const others = cat.models.filter((m) => m.id !== curId);
    // The slider: Default (the model's own), then its levels in order.
    const stops = [undefined, ...efforts];
    const value = h("span", { class: "faint" });
    const slider = h("input", { type: "range", min: 0, max: stops.length - 1, step: 1, value: Math.max(0, stops.indexOf(cur.effort)), "aria-label": "Effort", class: "effort-slider" });
    const show = () => (value.textContent = stops[slider.value] ? cap(stops[slider.value]) : curModel.defaultEffort ? `Default (${curModel.defaultEffort})` : "Default");
    show();
    slider.addEventListener("input", show);
    slider.addEventListener("change", () => save({ effort: stops[slider.value] }));
    const pick = (id) => save({ model: id, effort: cur.effort && (cat.models.find((m) => m.id === id)?.efforts ?? []).includes(cur.effort) ? cur.effort : undefined }).then(render);
    const other = !cat.other ? null : h("input", { type: "text", class: "mono sm", placeholder: cat.otherHint ? `Another: ${cat.otherHint}` : "Another model, by name", "aria-label": "Another model, by name" });
    other?.addEventListener("keydown", (e) => e.key === "Enter" && (e.preventDefault(), other.value.trim() && pick(other.value.trim())));
    // A model that failed lately says so (the list can't tell on its own).
    const sub = (m) => [m.description, m.failed && `didn't run ${ago(m.failed.at)}: ${m.failed.reason}`].filter(Boolean).join(" · ");
    return [
      row(curModel.label, sub(curModel), { checked: true }),
      efforts.length > 0 && h("label", { class: "mm-effort" }, h("span", { class: "row between" }, h("span", {}, "Effort"), value), slider),
      others.length > 0 && h("hr"),
      others.map((m) => row(m.label, sub(m), { onClick: () => pick(m.id) })),
      other && h("div", { class: "mm-other" }, other),
    ];
  };
  const render = () => {
    if (!menu) return;
    put(menu, section(ctx.bCat));
    place();
  };
  /** Fixed to the viewport, next to the chip, never off screen (the drawer is narrow and near the edge). */
  const place = () => {
    const r = chip.getBoundingClientRect();
    const w = Math.min(380, innerWidth - 16);
    menu.style.width = `${w}px`;
    menu.style.left = `${Math.max(8, Math.min(r.right - w, innerWidth - w - 8))}px`;
    const below = innerHeight - r.bottom - 14;
    const above = r.top - 14;
    menu.style.maxHeight = "";
    const hgt = menu.getBoundingClientRect().height;
    const up = hgt > below && above > below;
    const room = Math.max(160, up ? above : below);
    menu.style.maxHeight = `${room}px`;
    menu.style.top = up ? `${Math.max(8, r.top - 6 - Math.min(hgt, room))}px` : `${r.bottom + 6}px`;
  };
  const close = () => {
    menu?.remove();
    menu = null;
    chip.setAttribute("aria-expanded", "false");
    document.removeEventListener("click", outside, true);
    document.removeEventListener("keydown", onKey, true);
    removeEventListener("resize", close);
    removeEventListener("blur", close);
  };
  const outside = (e) => menu && !menu.contains(e.target) && !chip.contains(e.target) && close();
  const onKey = (e) => e.key === "Escape" && (e.stopPropagation(), close(), chip.focus());
  chip.addEventListener("click", async (e) => {
    e.stopPropagation();
    if (menu) return close();
    try {
      await load();
    } catch (err) {
      return fail(err);
    }
    menu = h("div", { class: "menu model-menu", role: "menu" });
    document.body.append(menu);
    chip.setAttribute("aria-expanded", "true");
    render();
    menu.querySelector("input[type=range], button")?.focus();
    document.addEventListener("click", outside, true);
    document.addEventListener("keydown", onKey, true);
    addEventListener("resize", close);
    // A click in a tool (its own frame) never reaches this page; the page losing focus to it does.
    addEventListener("blur", close);
  });
  onLeave(close);
  return { el: chip, choice };
}



/** Attachments as a message shows them: thumbnails, file names. */
const attachmentsView = (list) => (list?.length ? h("div", { class: "attachments" }, list.map((a) => attachmentChip(a))) : null);

/**
 * One attachment: a thumbnail or the file's name (opens it). In the box, before sending (V2): a
 * 64px tile with its name on it and × to drop it.
 */
const attachmentChip = (a, onRemove) => {
  const url = `/api/attachments/${enc(a.ref)}`;
  if (onRemove)
    return h(
      "span",
      { class: "attachment tile" },
      h("a", { href: url, target: "_blank", rel: "noopener", class: "attachment-open", title: a.name }, a.kind === "image" ? h("img", { src: url, alt: a.name }) : h("span", { class: "attachment-ext" }, /\.(\w{1,4})$/.exec(a.name)?.[1].toUpperCase() ?? "TXT"), h("span", { class: "attachment-name" }, a.name)),
      h("button", { type: "button", class: "x", "aria-label": `Remove ${a.name}`, onclick: onRemove }, "×"),
    );
  return h("span", { class: "attachment" }, a.kind === "image" ? h("img", { src: url, alt: a.name, title: a.name }) : h("a", { class: "file-chip", href: url, target: "_blank", rel: "noopener", title: a.name }, a.name));
};

/**
 * Upload one pasted, dropped or picked file for the request: an image is resized first (long side
 * at most 1568 px, what the models read well), a text file goes as it is. Resolves the attachment
 * (its ref and what it is) once Hewn has it.
 */
async function uploadAttachment(file, session) {
  const image = /^image\//.test(file.type);
  if (!image && file.size > 256 * 1024) throw new Error(`${file.name}: a file may be at most 256 KB`);
  const blob = image ? await resizeImage(file) : file;
  if (image && blob.size > 2 * 1024 * 1024) throw new Error(`${file.name || "The image"} is too large even after resizing`);
  const data = await new Promise((ok, no) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result).split(",")[1] ?? "");
    r.onerror = () => no(r.error);
    r.readAsDataURL(blob);
  });
  return api("/attachments", { method: "POST", body: { session, kind: image ? "image" : "file", name: file.name || (image ? "pasted.png" : "pasted.txt"), mediaType: image ? blob.type : file.type || "text/plain", data } });
}

/**
 * A pasted or dropped image no bigger than the models read well: long side at most 1568 px. One
 * already within that (and a type Hewn takes) goes as it is, a GIF's animation included; one that
 * needs shrinking, or another type, is redrawn as PNG (JPEG stays JPEG).
 */
async function resizeImage(file) {
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) throw new Error(`${file.name || "The image"} can't be read`);
  const scale = Math.min(1, 1568 / Math.max(bitmap.width, bitmap.height));
  if (scale === 1 && ["image/png", "image/jpeg", "image/webp", "image/gif"].includes(file.type) && file.size <= 2 * 1024 * 1024) return (bitmap.close?.(), file);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  const type = file.type === "image/jpeg" ? "image/jpeg" : "image/png";
  return new Promise((ok, no) => canvas.toBlob((b) => (b ? ok(b) : no(new Error("couldn't read the image"))), type, 0.9));
}

/**
 * V5 "Got what you asked for?", asked once in a quiet strip at the foot of the tool when it's
 * opened after a build went live (its newest version's build, within a week, no answer yet): Yes,
 * Not quite (which opens the change drawer, so what's off becomes the next change), or × to skip.
 * The answer stays in your Hewn; nothing is sent anywhere.
 */
async function askFeedbackOnOpen(c, drawerApi, slot) {
  // Get started as shipped wasn't built for the owner: nothing to ask about it.
  if (c.getStarted) return;
  const d = await api(`/capabilities/${enc(c.id)}`).catch(() => null);
  const last = d?.versions?.find((v) => v.buildId);
  if (!last || Date.now() - Date.parse(last.createdAt) > 7 * 86400_000) return;
  const [ctx, built] = await Promise.all([api(`/builds/${enc(last.buildId)}/context`).catch(() => null), api(`/builds/${enc(last.buildId)}`).catch(() => null)]);
  if (!ctx || ctx.feedback) return;
  // An install, or an update from Official Tools: no one asked a builder for it, so there's nothing to ask (#676).
  if (built?.builder === "bundle") return;
  // Once per version in this browser: ignoring it is an answer too.
  const askedKey = `hewn.asked.${c.id}`;
  if (localStorage.getItem(askedKey) === String(last.version)) return;
  localStorage.setItem(askedKey, String(last.version));
  // An answer that didn't reach Hewn is asked for again next time.
  const send = (score) =>
    api(`/builds/${enc(last.buildId)}/feedback`, { method: "POST", body: { score } }).catch((e) => {
      localStorage.removeItem(askedKey);
      throw e;
    });
  const el = h("div", { class: "feedback-strip", role: "status" });
  const gone = () => el.remove();
  put(
    el,
    h("span", { class: "grow" }, `v${last.version} · got what you asked for?`),
    h("button", { class: "link sm", onclick: () => send("yes").then(() => (gone(), toast("Noted.")), fail) }, "Yes"),
    h("button", { class: "link sm", onclick: () => send("no").then(() => (gone(), drawerApi.open?.()), fail) }, "Not quite"),
    h("button", { class: "ghost sm icon-only", "aria-label": "Skip", title: "Skip", onclick: () => send("skip").then(gone, fail) }, "×"),
  );
  slot.append(el);
  onLeave(gone);
}
/**
 * The reply an intake turn kept as text only was (conversations from before replies were kept):
 * the message, then the draft, ideas, schedules or widgets as `draftText` and friends wrote them.
 * The summary pills (operations, widgets, model) weren't written down, so the card goes without.
 */
function legacyReply(content, mode) {
  const m = /^([^]*?)(?:^|\n\n)(DRAFT|IDEAS|SCHEDULES)\n([^]*)$/.exec(content ?? "");
  if (m) {
    const message = m[1].trim();
    if (m[2] === "SCHEDULES") return { kind: "schedules", message, schedules: parseSchedules(m[3]) };
    if (m[2] === "DRAFT") return { kind: "draft", message, draft: parseDraft(m[3], mode) };
    // Ideas are numbered, a blank line apart, each starting "Name: purpose"; a numbered list inside one stays with it.
    const ideas = [];
    for (const part of m[3].split(/\n\n(?=\d+\. [^\n:]{1,80}: )/)) {
      if (part.startsWith(`${ideas.length + 1}. `) || !ideas.length) ideas.push(part.replace(/^\d+\. /, ""));
      else ideas[ideas.length - 1] += `\n\n${part}`;
    }
    return { kind: "ideas", message, ideas: ideas.map((s) => parseDraft(s, "create")) };
  }
  // Widgets: "1. Title (template; sizes[; replaces name]): shows" lines after the message.
  const lines = (content ?? "").split("\n");
  const numbered = lines.filter((l) => /^\d+\. /.test(l));
  const proposals = numbered.map((l) => /^\d+\. (.+?) \((\w+); ([a-z, ]+?)(?:; replaces (.+?))?\): ([^]*)$/.exec(l)).filter(Boolean);
  if (!proposals.length || proposals.length !== numbered.length) return null;
  return { kind: "widgets", message: lines.filter((l) => !/^\d+\. /.test(l)).join("\n").trim(), proposals: proposals.map(([, title, template, sizes, replaces, shows]) => ({ title, template, sizes: sizes.split(", "), ...(replaces ? { replaces } : {}), shows })) };
}
const parseSchedules = (text) =>
  text
    .split("\n")
    .map((l) => /^- (\S+) (.*?)(?: \((.*)\))?$/.exec(l))
    .filter(Boolean)
    .map(([, operation, cadence, why]) => ({ operation, cadence, ...(why ? { why } : {}) }));
/** `draftText` read back: name + purpose (a create), the spec, the connection step, the schedules. */
function parseDraft(text, mode) {
  const d = {};
  let rest = text;
  const sched = /\nSchedules:\n((?:- .*(?:\n|$))+)$/.exec(rest);
  if (sched) {
    d.schedules = parseSchedules(sched[1]);
    rest = rest.slice(0, sched.index);
  }
  const conn = /\nFirst (builds|changes) the connection ([^:\n]+): ([^]*)$/.exec(rest);
  if (conn) {
    const [head, ...body] = conn[3].split("\n");
    d.connection = conn[1] === "builds" ? { mode: "create", name: conn[2], purpose: head, requirements: body.join("\n") } : { mode: "modify", capabilityId: conn[2], request: conn[3] };
    rest = rest.slice(0, conn.index);
  }
  const named = mode !== "modify" && /^([^\n:]{1,80}): (.*)\n?/.exec(rest);
  if (named) {
    d.name = named[1];
    d.purpose = named[2];
    rest = rest.slice(named[0].length);
  }
  if (mode === "modify") d.request = rest;
  else d.requirements = rest;
  return d;
}

/**
 * A kept conversation (what led to a build), as the chat looked: the owner's turns, the intake's
 * questions, and its proposals as the cards they were (read-only). `ctx`: { mode, cap, all } for the cards.
 */
const conversationThread = (turns, ctx = {}) => h("div", { class: "thread kept" }, conversationNodes(turns, ctx));
const conversationNodes = (turns, ctx = {}) =>
  turns.map((t) => {
    // A turn kept as text only (from before replies were kept) is read back into the reply it was.
    const r = t.role === "intake" ? (t.reply ?? legacyReply(t.content, ctx.mode)) : null;
    if (r?.kind === "questions") return [themBubble(chatText(r.message, r.questions)), r.official?.length && officialNote(r.official)];
    if (r?.kind === "answer" && r.official?.length) return [themBubble(r.message), officialNote(r.official)];
    if (r?.kind === "new_tool") return [r.message && themBubble(r.message), newToolNote(r.draft, true)];
    const list = r?.kind === "draft" ? [r.draft] : r?.kind === "ideas" ? r.ideas : r?.kind === "widgets" ? r.proposals : r?.kind === "schedules" ? r.schedules : r?.kind === "polish" ? [r.polish] : null;
    if (list?.length && "cap" in ctx) {
      const mode = ctx.mode ?? (r.kind === "draft" && r.draft?.name ? "create" : "modify");
      const card = proposalCard(r.kind, list, { mode, cap: ctx.cap ?? null, all: ctx.all ?? new Map(), connection: null, keepTalking: () => {}, onBuilt: () => {}, embedded: true, messages: [], done: () => {}, nextVersion: ctx.version, readOnly: true })[0];
      return [r.message && themBubble(r.message), card];
    }
    return t.role === "user" ? h("div", { class: "bubble me" }, t.content, attachmentsView(t.attachments)) : themBubble(t.content, t.attachments);
  });

/**
 * A separate new tool a change needs: only New tool builds one, so the chat stops here, with the way on. Once a tool
 * by that name is in Hewn (looked up as the note shows, and when its tab is shown again), the note says where it is
 * instead (building, live, or neither yet: held or failed), and offers no second one. `readOnly` (a kept conversation shown elsewhere, a build's or a version's): only
 * the record of what it needed. `kept`: this conversation waits in the tab for the owner to come back to (one that isn't
 * kept, on held work, a failed build or picked up from an earlier one, says to ask for the change again).
 */
function newToolNote(d, readOnly = false, kept = true) {
  if (readOnly) return h("div", { class: "notice info new-tool-note" }, h("span", { class: "grow" }, "It needed ", capRef({ id: slug(d.name), name: d.name }), " built from New tool first."));
  const open = () => goWith("#/new", { target: "new", text: [`${d.name}: ${d.purpose}`, d.requirements].filter(Boolean).join("\n\n") });
  const el = h(
    "div",
    { class: "notice info new-tool-note" },
    h("span", { class: "grow" }, "Build ", capRef({ id: slug(d.name), name: d.name }), kept ? " from New tool first, then come back for this change." : " from New tool first, then ask for this change again."),
    h("button", { type: "button", class: "sm", onclick: open }, "Start it in New tool"),
  );
  const look = () =>
    caps(true)
      .then((all) => {
        const c = [...all.values()].find((x) => x.id === slug(d.name) || x.name.toLowerCase() === d.name.toLowerCase());
        if (c?.version) (el.classList.replace("info", "ok"), put(el, h("span", { class: "grow" }, capRef(c), " is built. Send a message to go on with this change.")));
        else if (c?.building) put(el, h("span", { class: "grow" }, capRef(c), " is being built. Come back once it's ready."));
        else if (c) put(el, h("span", { class: "grow" }, capRef(c), " isn't live yet. Come back once it is."));
      })
      .catch(() => {});
  // Looked up again as its tab shows, while it's the chat's latest: replaced by a later proposal (folded away) or gone
  // with the panel, it stops.
  const stop = () => document.removeEventListener("visibilitychange", shown);
  function shown() {
    if (!el.isConnected || el.classList.contains("superseded")) return stop();
    if (!document.hidden) look();
  }
  look();
  document.addEventListener("visibilitychange", shown);
  onLeave(stop);
  return el;
}


/** Suggested schedules, ticked: leaving one ticked is the owner's approval. */
function scheduleTicks(list = []) {
  const rows = list.map((x) => ({ x, box: h("input", { type: "checkbox", checked: true }) }));
  const el = rows.length > 0 && h("div", { class: "schedule-ticks col" }, rows.map(({ x, box }) => h("label", { class: "check small" }, box, h("span", {}, `${x.operation} · ${cadenceText(x.cadence)}`, x.why && h("span", { class: "faint" }, ` · ${x.why}`)))));
  return { el, chosen: () => rows.filter((r) => r.box.checked).map(({ x }) => ({ operation: x.operation, cadence: x.cadence })), set: (on) => rows.forEach((r) => (r.box.disabled = !on)) };
}

/**
 * Start a draft's build: its connection first, then the draft waiting for it. `connections` spans a
 * batch, so drafts sharing a connection build it once (or change it one after another). `after`: a
 * build the draft (and its connection) waits for too. `schedules`: the ones the owner left ticked,
 * set up once the draft's build promotes. `conversation`: the chat that led here, kept with each build. `thread`:
 * started from the tool's thread, whose conversation Hewn keeps with the build (the tool's own build; a connection's keeps this one).
 */
async function startDraft(mode, d, cap, { connections = new Map(), after, schedules = [], conversation, ask = {}, held, failed, thread = false } = {}) {
  // What every build it starts carries (a connection first, then the tool): the conversation, and the chip's model.
  const carried = { ...(conversation?.length ? { conversation } : {}), ...ask };
  const conn = d.connection;
  let first = null;
  if (conn) {
    const key = conn.mode === "create" ? `new:${slug(conn.name)}` : conn.capabilityId;
    const prev = connections.get(key);
    const wait = after ?? prev?.buildId;
    first =
      conn.mode === "create"
        ? prev ?? (await api("/capabilities", { method: "POST", body: { name: conn.name, purpose: conn.purpose, requirements: conn.requirements, kind: "connection", ...(after ? { after } : {}), ...carried } }))
        : await api(`/capabilities/${enc(conn.capabilityId)}/modify`, { method: "POST", body: { request: conn.request, ...(wait ? { after: wait } : {}), ...carried } });
    connections.set(key, first);
  }
  const wait = first?.buildId ?? after;
  const w = { ...(wait ? { after: wait } : {}), ...(schedules.length ? { schedules } : {}), ...carried };
  return mode === "create" ? api("/capabilities", { method: "POST", body: { name: d.name, purpose: d.purpose, requirements: d.requirements, ...w, ...(held ? { held } : {}), ...(failed ? { failed } : {}) } }) : api(`/capabilities/${enc(cap.id)}/modify`, { method: "POST", body: { request: d.request, ...w, ...(held ? { held } : {}), ...(failed ? { failed } : {}), ...(thread ? { thread: true } : {}) } });
}

/** The id the platform gives a new tool with this name (the intake names ideas it builds on this way). */
const capabilityId = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/**
 * The order to start ideas in, and what each waits for. Ideas that build on another idea (it's in
 * their `uses`) start after it; the rest start side by side. A build waits for one build only, so
 * when an idea needs two that aren't built yet (two ideas, or an idea and its connection) the
 * whole batch runs one after another.
 */
function buildPlan(ideas) {
  const ids = new Set(ideas.map((d) => capabilityId(d.name)));
  const needs = (d) => (d.spec?.uses ?? []).filter((u) => ids.has(u) && u !== capabilityId(d.name));
  const order = [];
  const visit = (d, path = new Set()) => {
    if (order.includes(d) || path.has(d)) return;
    path.add(d);
    for (const u of needs(d)) visit(ideas.find((x) => capabilityId(x.name) === u), path);
    order.push(d);
  };
  ideas.forEach((d) => visit(d));
  return { order, needs, serial: ideas.some((d) => needs(d).length + (d.connection ? 1 : 0) > 1) };
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * G1 One proposal card for every reply that proposes something: a draft (new tool, change or
 * connection), ideas for several tools, widgets, or schedules. A row per item (tick box when there
 * are several, icon, name, purpose, summary pills), ▸ opens its details (G2). Returns [card, summary].
 */
function proposalCard(kind, list, ctx) {
  // `readOnly`: a card from a kept conversation: as it was, nothing to tick or build.
  const { mode, cap, all, connection, keepTalking, onBuilt, onSeveral = null, embedded, messages, held, failedBuild, done, finished, readOnly = false, inThread: fromThread = false } = ctx;
  const ideas = kind === "ideas";
  const plan = ideas ? buildPlan(list) : null;
  const byId = new Map();
  const rows = list.map((d, i) => {
    const box = h("input", { type: "checkbox", checked: kind === "widgets" ? i < 2 : kind === "ideas" ? list.length === 1 || d.connection?.mode !== "create" : true, "aria-label": "Build this" });
    const r = { d, box, ticks: scheduleTicks(kind === "schedules" || kind === "polish" ? [] : d.schedules) };
    // A Polish: the owner's own data, off unless ticked (and only once Hewn knows the tool has some).
    if (kind === "polish") r.real = h("input", { type: "checkbox", disabled: true, "aria-label": "Show the builder my own data" });
    if (ideas) byId.set(capabilityId(d.name), r);
    return r;
  });
  const single = rows.length === 1;
  const build = h("button", { class: `primary ${embedded ? "" : "lg"}` });
  const chosen = () => rows.filter((r) => r.box.checked);
  // "Keep talking" sets this proposal aside: Build greys out, the next reply brings a new one (or Draft now does).
  let talking = false;
  const count = () => {
    const n = chosen().length;
    // Off while a reply in this conversation is on its way (the thread marks it): it would build without what it says.
    build.disabled = n === 0 || talking || !!build.closest("[data-replying]");
    build.textContent =
      kind === "widgets"
        ? single
          ? list[0].replaces ? "Change widget" : "Build widget"
          : `Build ${plural(n, "widget")}`
        : kind === "polish"
          ? "Build polish"
        : kind === "schedules"
          ? n <= 1 ? "Set schedule" : `Set ${n} schedules`
          : connection
            ? "Build connection"
            : mode === "modify"
              ? "Build change"
              : `Build ${plural(n, "tool")}`;
  };
  // An idea comes with the ideas it builds on; leaving one out leaves out what builds on it.
  const tick = (r, on) => {
    r.box.checked = on;
    if (!ideas) return;
    if (on) plan.needs(r.d).forEach((u) => !byId.get(u).box.checked && tick(byId.get(u), true));
    else rows.filter((x) => x.box.checked && plan.needs(x.d).includes(capabilityId(r.d.name))).forEach((x) => tick(x, false));
  };
  rows.forEach((r) => r.box.addEventListener("change", () => (tick(r, r.box.checked), count())));
  if (readOnly) rows.forEach((r) => ((r.box.disabled = true), r.ticks.set(false)));

  const preview = (d) => (kind === "widgets" || kind === "schedules" || mode === "modify" ? cap : { id: slug(d.name ?? connection ?? "new"), name: d.name ?? connection });
  // A brief by its parts: a new tool's operations are the builder's to design, and so are a change's new
  // ones, so the card shows what it keeps (a change: what changes) and what's decided instead. Without one
  // to read (a connection's spec, a draft from before 0.4.10 read back on its build or version page), the
  // card lists the operations.
  const briefOf = (d) => briefParts(mode === "modify" ? d.request : d.requirements);
  const [lead, leadLabel] = mode === "modify" ? ["CHANGES", "Changes "] : ["KEEPS", "Keeps "];
  const listsOperations = (brief) => !brief[lead] && !brief.DECIDED;
  const toolPills = (d) => {
    const spec = d.spec ?? { operations: [], uses: [], hosts: [], secrets: [] };
    const on = plan ? plan.needs(d) : [];
    return [
      listsOperations(briefOf(d)) && spec.operations.length > 0 && kindTag(plural(spec.operations.length, "operation")),
      (spec.widgets ?? []).length > 0 && kindTag(plural(spec.widgets.length, "widget"), "accent"),
      ...on.map((u) => kindTag(`builds on ${byId.get(u).d.name}`, "warn")),
      d.schedules?.length > 0 && kindTag(plural(d.schedules.length, "schedule"), "accent"),
      spec.model && kindTag(`${spec.model} model`),
      d.connection && kindTag(d.connection.mode === "create" ? "needs a new connection" : "changes a connection", "warn"),
    ];
  };
  // A Polish: what it keeps, its note, the owner's own data (off unless ticked, saying what the model would
  // see), and how long it takes; whether the tool has data or sample data is asked once.
  const polishDetails = (r) => {
    const note = r.d.note && h("div", { class: "small brief-part" }, h("span", { class: "faint" }, "Note "), r.d.note);
    // The choice only once Hewn knows the tool has data of its own; with none, a line saying what it sees instead.
    const own = h("label", { class: "check small", hidden: true }, r.real, h("span", {}, " Show the builder my own data", h("span", { class: "faint" }, ` · its screenshots then show ${cap.name} with your own entries instead of made-up sample data, and the builder's AI model sees them`)));
    const none = h("div", { class: "small faint", hidden: true }, `${cap.name} has no data of its own yet, so the builder sees made-up sample data.`);
    const longer = h("div", { class: "small faint" }, "A longer build than a change: two design passes. If one fails, nothing changes.");
    if (!readOnly)
      api(`/capabilities/${enc(cap.id)}/data`)
        .then((data) => {
          r.real.dataset.none = data?.rows ? "" : "1";
          r.real.disabled = !data?.rows || build.disabled;
          own.hidden = !data?.rows;
          none.hidden = !!data?.rows;
          if (!data?.sample) longer.textContent = "A longer build than a change: sample data first (it has none), then two design passes. If one fails, nothing changes.";
        })
        .catch(() => {});
    return [
      h("div", { class: "small muted" }, "The builder reviews screenshots of it and fixes the biggest problems, then the details. It keeps what the tool does and its character."),
      note,
      !readOnly && own,
      !readOnly && none,
      !readOnly && longer,
    ];
  };
  const details = (r) => {
    const d = r.d;
    if (kind === "widgets") return [h("div", { class: "small muted row tight" }, d.template && (TEMPLATE_LABEL[d.template] ?? d.template), sizeList(d.sizes)), d.replaces && h("div", { class: "small muted" }, `Replaces the current “${d.replaces}” widget`), h("div", { class: "small faint" }, "The tool itself stays as it is.")];
    if (kind === "schedules") return [h("div", { class: "small muted" }, d.why), h("div", { class: "small faint" }, "Nothing gets built. Pause or change it under Info › Schedules.")];
    if (kind === "polish") return polishDetails(r);
    const spec = d.spec ?? { operations: [], uses: [], hosts: [], secrets: [] };
    const on = plan ? plan.needs(d) : [];
    const existing = spec.uses.filter((u) => !on.includes(u));
    const details = h("pre", { class: "spec-text", hidden: true }, d.requirements ?? d.request);
    const brief = briefOf(d);
    const what = Object.keys(brief).length > 0 ? "brief" : "spec";
    return [
      on.length > 0 && h("div", { class: "small row tight wrap" }, h("span", { class: "dot warn" }), "Builds on ", on.map((u) => capRef({ id: u, name: byId.get(u).d.name })), ", so it's built after"),
      existing.length > 0 && h("div", { class: "small row tight wrap" }, "Uses ", existing.map((u) => capRef(all.get(u), u))),
      (spec.hosts.length > 0 || spec.secrets.length > 0) && h("div", { class: "small row tight wrap" }, "Needs ", spec.hosts.map((x) => kindTag(x)), spec.secrets.map((x) => kindTag(`secret ${x}`))),
      connectionLine(d.connection, all),
      brief[lead] && h("div", { class: "small brief-part" }, h("span", { class: "faint" }, leadLabel), brief[lead]),
      brief.DECIDED && h("div", { class: "small brief-part" }, h("span", { class: "faint" }, "Decided "), brief.DECIDED),
      listsOperations(brief) && spec.operations.length > 0 && h("div", { class: "row tight wrap" }, spec.operations.map((o) => kindTag(o.name, o.sideEffect === "read" ? "" : "accent"))),
      r.ticks.el,
      (spec.widgets ?? []).map((w) => h("div", { class: "small" }, `Widget: ${w}`)),
      spec.model && h("div", { class: "small" }, `Model: ${spec.model} tier`),
      details,
      h("button", { class: "link self-start", onclick: (e) => ((details.hidden = !details.hidden), (e.target.textContent = `${details.hidden ? "Show" : "Hide"} ${what}`)) }, `Show ${what}`),
    ];
  };
  const row = (r) => {
    const d = r.d;
    const p = preview(d);
    // What it builds on, needs and runs: always in view (the raw spec or brief stays behind "Show spec" or "Show brief").
    const block = h("div", { class: "inset-block stack-sm" }, details(r));
    const name = kind === "widgets" ? d.title : kind === "schedules" ? d.operation : mode === "modify" ? `${cap.name} · v${ctx.nextVersion ?? (cap.version ?? 0) + 1}` : d.name;
    // A change's brief says what it changes in the block below, not raw here.
    const purpose = kind === "widgets" ? d.shows : kind === "schedules" ? cadenceText(d.cadence) : kind === "polish" ? "A second look at its design" : mode === "modify" ? !briefOf(d).CHANGES && d.request : d.purpose;
    // A plain card names its template; a widget the tool draws has its sizes only.
    const pills = kind === "widgets" ? [...(d.template ? [kindTag(TEMPLATE_LABEL[d.template] ?? d.template)] : []), sizeList(d.sizes, "pill")] : kind === "schedules" ? [kindTag("schedule", "accent")] : kind === "polish" ? [kindTag("polish", "accent")] : toolPills(d);
    return h(
      "li",
      { class: "proposal-row" },
      !single && r.box,
      appIcon(p, { size: 40 }),
      h("div", { class: "grow" }, h("span", { class: "strong" }, name), purpose && h("span", { class: "sub clip", "data-bare-name": "" }, purpose), h("div", { class: "row tight wrap proposal-pills" }, pills.filter(Boolean)), block),
    );
  };

  build.addEventListener("click", async () => {
    build.disabled = true;
    // Where it ends, when that's another page: only while the owner is still here (hewn #346).
    const goOn = goAfter({ ignoreQuery: true });
    rows.forEach((r) => ((r.box.disabled = true), r.real && (r.real.disabled = true)));
    const reenable = () => (rows.forEach((r) => ((r.box.disabled = false), r.real && (r.real.disabled = r.real.dataset.none === "1"))), count());
    try {
      // The model on the box's chip, for every build this starts.
      const ask = (await ctx.modelAsk?.()) ?? {};
      if (kind === "widgets") {
        const picked = chosen().map((r) => r.d);
        // A replacement keeps its widget's name, so it stays where it is on Home.
        const b = await buildWidgets(cap, `Build exactly ${picked.length === 1 ? "this widget" : "these widgets"}:\n${picked.map((p, i) => `${i + 1}. ${p.replaces ? `Change the existing widget "${p.replaces}" (keep its name, give it a new operation version) into ` : ""}"${p.title}" (${p.template ? `a plain ${p.template} card` : "drawn in the tool's own look"}; ${p.sizes.join(", ")}): ${p.shows}`).join("\n")}`, messages, ask, fromThread);
        return onBuilt(b);
      }
      if (kind === "polish") {
        const b = await api(`/capabilities/${enc(cap.id)}/polish`, { method: "POST", body: { note: list[0].note ?? "", realData: !!rows[0].real?.checked, ...(messages?.length ? { conversation: messages } : {}), ...ask, ...(fromThread ? { thread: true } : {}) } });
        invalidateCaps();
        return onBuilt(b);
      }
      if (kind === "schedules") {
        let n = 0;
        for (const { d } of chosen()) {
          try {
            await api("/schedules", { method: "POST", body: { capabilityId: cap.id, operation: d.operation, cadence: d.cadence } });
            n++;
          } catch (e) {
            fail(new Error(`${d.operation} ${d.cadence}: ${e.message || e}`));
          }
        }
        if (!n) return reenable();
        toast(n === 1 ? "Schedule set" : `${n} schedules set`);
        return embedded ? done(n === 1 ? "Schedule set. It's under Info › Schedules." : `${n} schedules set. They're under Info › Schedules.`) : (finished?.(), goOn(`#/c/${enc(cap.id)}`));
      }
      if (connection) {
        // Only the connection: the intake may have drafted a tool around it.
        const d = list[0];
        const c = d.connection?.mode === "create" ? d.connection : d;
        const b = await api("/capabilities", { method: "POST", body: { name: c.name, purpose: c.purpose, requirements: c.requirements, kind: "connection", ...(messages?.length ? { conversation: messages } : {}), ...ask } });
        invalidateCaps();
        return onBuilt(b);
      }
      if (mode === "modify") {
        const b = await startDraft("modify", list[0], cap, { schedules: rows[0].ticks.chosen(), conversation: messages, ask, held, failed: failedBuild, thread: fromThread });
        invalidateCaps();
        return onBuilt(b);
      }
      // New tools: side by side, or after the ones they build on.
      const p = buildPlan(chosen().map((r) => r.d));
      // Made on a held new tool: one tool takes its place, never several.
      if ((held || failedBuild) && p.order.length > 1) throw new Error(`This ${held ? "continues one held tool" : "fixes one tool that failed"}: tick just that one here, and ask for the others from New.`);
      const connections = new Map();
      const builds = new Map();
      const started = [];
      const failed = [];
      for (const d of p.order) {
        const dep = p.needs(d).map((u) => builds.get(u));
        if (dep.some((b) => !b)) {
          failed.push(`${d.name}: what it builds on didn't start`);
          continue;
        }
        try {
          const ticks = rows.find((x) => x.d === d).ticks;
          // Made on a held new tool: it takes the held one's place.
          const b = await startDraft("create", d, null, { connections, after: p.serial ? started.at(-1)?.buildId : dep[0]?.buildId, schedules: ticks.chosen(), conversation: messages, ask, held, failed: failedBuild });
          builds.set(capabilityId(d.name), b);
          started.push(b);
        } catch (e) {
          failed.push(`${d.name}: ${e.message || e}`);
        }
      }
      if (started.length) invalidateCaps();
      if (failed.length) toast(`Couldn't start ${failed.join("; ")}`, { dot: "danger", ms: 15000 });
      if (!started.length) return reenable();
      if (started.length === 1 && !failed.length) return onBuilt(started[0]);
      // Several at once: Home, where each new tool is a tile that fills in as it builds (or, asked for, where they went).
      finished?.();
      toast(`Building ${started.length} tools`);
      if (onSeveral) return onSeveral(started);
      goOn("#/");
    } catch (e) {
      fail(e);
      reenable();
    }
  });
  count();
  build.dataset.build = "";
  build.recount = count;
  const n = rows.length;
  const summary = kind === "widgets" ? plural(n, "widget") : kind === "schedules" ? plural(n, "schedule") : kind === "polish" ? "polish" : connection ? "connection" : mode === "modify" ? "change" : plural(n, "tool");
  const card = h(
    "div",
    { class: "card spec-card proposal" },
    h("div", { class: "eyebrow" }, `Proposal · ${summary}`),
    h("ul", { class: "list" }, rows.map(row)),
    // Say what spends the owner's account before it happens (a schedule-only proposal builds nothing).
    kind !== "schedules" && !readOnly && h("div", { class: "small faint", "data-until-built": "" }, settings?.builder === "remote" ? `${builderLabel("remote")} builds it.` : `${settings?.builder ? builderLabel(settings.builder) : "Your builder"} builds it, on its own account: your subscription, API key or cloud provider.`),
    !readOnly && h("div", { class: "row end tight", "data-until-built": "" }, h("button", { onclick: () => ((talking = true), count(), keepTalking()) }, "Keep talking"), build),
  );
  return [card, summary];
}

// Only connections hold credentials: a connection to build (or change) first, then the draft waits for it.
const connectionLine = (conn, all) =>
  conn &&
  h(
    "div",
    { class: "small row tight wrap" },
    h("span", { class: "dot warn" }),
    conn.mode === "create" ? h("span", { class: "grow row tight wrap" }, "First builds the connection", capRef({ id: slug(conn.name), name: conn.name }), "(it holds the sign-in; set up under Connections)") : ["First changes the connection ", capRef(all.get(conn.capabilityId), conn.capabilityId), `: ${conn.request}`],
  );
