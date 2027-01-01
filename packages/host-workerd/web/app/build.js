// SPDX-License-Identifier: AGPL-3.0-or-later
// A build: its page, or the panel in the change drawer.
import { actorLabel, api, appIcon, builderLabel, buttonWaits, capRef, caps, confirmDialog, enc, errorBox, fail, h, invalidateCaps, isOutdated, keepWith, kindTag, pixelGlyph, requiredGrants, rowCells, setWallpaper, shown, skeleton, stepRow, tintOf, toast, updateFailTitle, verChip, withCommand, sessionStore, localStore, notReadyLine } from "../kit.js";
import { AGENT_CATALOG, agentTile, catalogOf } from "./agents.js";
import { isDark, shotUrl, withTheme } from "./appearance.js";
import { glyphTile, PALETTE_GLYPHS } from "./glyphs.js";
import { goAfter, goWith, hues, moment, onLeave, put, rewriter, sandboxNotice, settings, stillHere, topBar, view } from "./frame.js";
import { grantsSheet, setUpText } from "./grants.js";
import { guideStrip, sourceSheet, wentLive } from "./install.js";
import { modelWords } from "./home.js";
import { pollInbox } from "./inbox.js";
import { commandPalette } from "./palette.js";
import { route } from "./router.js";
import { conversationThread } from "./intake.js";
import { titleCase } from "./models.js";
import { changeList, reviewAllow, reviewAsks, reviewChanges, reviewOp, reviewReading, reviewRequest, reviewTitle, reviewWarnings, warnedWords, warningsAsk } from "./review.js";
import { appBar } from "./tool.js";
import { openCapability, openChange } from "./tool-actions.js";
import { addWidgetSheet, readyWidgets, widgetPreview } from "./widgets.js";

/** What a failed build's "Ask builder to fix" puts in the box: why it failed, as its log said it (else in words). */
const failedAsk = (b, f) => {
  const lines = b.log.map((l) => l.replace(/^attempt \d+: /, ""));
  const at = lines.findLastIndex((l) => /^FAILED: /.test(l) && !/^FAILED: no valid candidate after/.test(l));
  const why = at < 0 ? [] : lines.slice(at).filter((l) => !/^FAILED: no valid candidate after/.test(l));
  return `Fix what made the last build fail (${f.title}):\n${why.length ? why.join("\n").replace(/^FAILED: /, "") : f.detail}`;
};

export { askedBy, buildModelWords, buildPage, buildPanel, tryPage, chargeWords, installedFrom, kindWord, updated, LIVE_BUILD, milestones, mmss, retryable, unresolvedFailures, waitingPill };

// ---------- B3 / B4 / H2–H6: a build (its page, or in the change drawer) ----------

const STEPS = [
  ["spec", "Spec agreed"],
  ["code", "Writing code"],
  ["tests", "Running tests"],
  ["auth", "Your approval"],
];
/** A new tool's passes after its tests (when it runs them): the step, and its pill in Activity. */
const PASS_STEPS = { critique: ["Reviewing the design", "reviewing design"], craft: ["Fixing details", "fixing details"] };
/** Where an install came from, as its build request says, in the words Hewn uses everywhere (`sourceWords` in the core): "from Official Tools", "from <host>" or "from a file". */
/** An update from Official Tools: their next version of a tool the owner has, no builder (`hubUpdate`). */
const updated = (b) => b.builder === "bundle" && b.kind === "modify";
const installedFrom = (b) => {
  const s = b.request?.source;
  return s?.from === "hub" ? "from Official Apps" : s?.from === "link" ? `from ${s.host ?? "a link"}` : "from a file";
};
/** A tool installed from a file, a link or Official Tools has no builder: its milestones are the file's (R4). */
const installSteps = (b) => [
  ["spec", b.request?.source?.from === "hub" ? "From Official Apps" : b.request?.source?.from === "link" ? "From the link" : "From the file"],
  ["code", "Unpacked"],
  ["tests", "Running tests"],
  ["auth", "Your approval"],
];
/** A client wrote it and handed it over: its milestones are the submission's. */
const submittedSteps = (b) => [
  ["spec", `From ${actorLabel(b.submittedBy ?? b.requestedBy)}`],
  ["code", "Received"],
  ["tests", "Running tests"],
  ["auth", "Your approval"],
];
/** No builder runs: an install from a file, a link, Official Tools or a directory, a client's submission, or a change that needs none. */
const noBuilder = (b) => b.builder === "keep" || b.builder === "bundle" || b.builder === "submitted" || String(b.builder ?? "").startsWith("copy:");
/**
 * Retry runs the same builder again; an install from a file, a submission or your own edit had none (Hewn refuses), so it's done again instead.
 * A Polish from before Polish was removed (#692) isn't run again either.
 */
const retryable = (b) => b.builder !== "bundle" && b.builder !== "keep" && b.builder !== "submitted" && !b.request?.polish;

/** How the build that took a retried one over stands, in words, by its status. */
const RETRY_STATE = { waiting: "waiting for a turn", open: "building", building: "building", validating: "building", review: "waiting for your approval", failed: "failed too", cancelled: "stopped" };
const retryState = (r, c) => (r.status === "promoted" ? (r.version ? ["live as ", verChip(r.version, { of: c })] : "live") : r.paused ? "paused" : (RETRY_STATE[r.status] ?? r.status));
/** "Continued as b-…", "Retried as b-…, live as v3": the build that took this one over, one link away. */
const takenOverLine = (label, id, tail = "") => h("div", { class: "small muted row tight wrap" }, `${label} `, h("a", { href: `#/b/${enc(id)}` }, id), tail);
/** A Polish's steps (one from before Polish was removed, #692): its builder wrote no code, only sample data when the tool has none (else that step is done at once). */
const POLISH_STEPS = STEPS.map(([k, label]) => [k, k === "code" ? "Sample data" : label]);
/** The steps, with the passes the build runs (`passes`, from its step) right after its tests. */
const stepsOf = (b, passes) => {
  const steps = b.builder === "bundle" ? installSteps(b) : b.builder === "submitted" ? submittedSteps(b) : b.request?.polish ? POLISH_STEPS : STEPS;
  const after = steps.findIndex(([k]) => k === "tests") + 1;
  const extra = (passes ?? []).filter((p) => PASS_STEPS[p]).map((p) => [p, PASS_STEPS[p][0]]);
  return [...steps.slice(0, after), ...extra, ...steps.slice(after)];
};
/** What a card that drew a build's end shows of it: when it changes, the card is out of date. */
const buildState = (b) => JSON.stringify([b.status, b.resultVersion, b.retriedAs, b.continuedAs, b.discardedAt, b.review?.decision, b.failure?.title]);
const mmss = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, "0")}`;
const BUILD_KIND = { create: "new", modify: "change", widgets: "widgets" };
const LIVE_BUILD = new Set(["waiting", "open", "building", "validating"]);
/** A build's kind in words: a change that only touched the manifest is a quick change. */
const kindWord = (b) => (b.builder === "keep" || b.request?.manifestOnly ? "quick change" : b.request?.polish ? "polish" : BUILD_KIND[b.kind] ?? b.kind);

/**
 * Failed builds nobody has dealt with yet: not retried or discarded, and nothing of that tool promoted
 * since (a later change replaced it). These are what "needs you" means for builds.
 */
const unresolvedFailures = (builds) =>
  builds.filter((b) => b.status === "failed" && !b.discardedAt && !builds.some((x) => x.request?.retryOf === b.buildId || x.request?.autoRetryOf === b.buildId) && !builds.some((x) => x.capabilityId === b.capabilityId && (x.kind === b.kind || b.kind === "create") && x.status === "promoted" && x.createdAt > b.createdAt));

/** V6 A build that waits its turn says for what, the same in the drawer, the Inbox and Activity. */
const waitingPill = (b) => kindTag(b.queued ? "waiting for the change before it" : "waiting", "warn");

/** Get started, the guide an install can come from (#679). */
const GET_STARTED = "get-started";

/** Real milestones only (no progress bars): spec ✓ code ✓ tests 4/6 (reviewing design) you, or waiting. */
function milestones(b) {
  if (b.status === "waiting") return h("span", { class: "milestones" }, waitingPill(b));
  const pass = PASS_STEPS[b.step?.step];
  // A pass comes after the tests (and before you): between their places.
  const at = STEPS.findIndex(([k]) => k === (pass ? "tests" : (b.step?.step ?? "code"))) + (pass ? 0.5 : 0);
  const tests = b.tests ?? b.step?.tests;
  return h(
    "span",
    { class: "milestones" },
    kindTag("spec ✓", "ok"),
    at > 1 ? kindTag("code ✓", "ok") : h("span", { class: "pill accent with-dot" }, "code"),
    at === 2 ? h("span", { class: "pill accent with-dot" }, tests ? `tests ${tests.passed}/${tests.total}` : "tests") : at > 2 ? kindTag("tests ✓", "ok") : kindTag("tests"),
    pass && h("span", { class: "pill accent with-dot" }, pass[1]),
    at === 3 ? h("span", { class: "pill warn with-dot" }, "you") : kindTag("you"),
  );
}

async function buildPage(id, q) {
  // An install from Official Apps while Get started is in progress (`?guide=get-started`, #679, 679-return): a strip
  // over the card leads back to it, and Open keeps the way back in the app's bar.
  const gs = q?.get("guide") === GET_STARTED ? await caps().then((all) => all.get(GET_STARTED), () => null) : null;
  const guide = gs?.version ? gs : null;
  const panel = buildPanel(id, guide ? { guide: GET_STARTED } : {});
  const strip = guide && guideStrip(guide, id);
  view(...moment({ left: "-60px", bottom: "-20px" }, topBar(""), sandboxNotice(), h("div", { class: "build-center" }, strip ? h("div", { class: "guide-return" }, strip, panel.el) : panel.el)));
}

/**
 * A held build's preview (the card's Try it; core platform/trying.ts): its screen on its own sample data, for an hour, in a tab
 * of its own, under the tool's own header marked "v<N> PREVIEW". Framed as a tool's own screen is (sandboxed, an
 * opaque origin, no popups); what's done in it stays in its own state, which goes when the owner decides or the hour is
 * up. `?start=1` (the card's Try it link) starts it, then leaves the address without it, so a reload or a restored
 * tab goes on with the open one and never starts another. Ended, it says so and nothing else: the tab can be closed.
 */
async function tryPage(id, q) {
  const here = stillHere();
  const rewrite = rewriter();
  document.body.classList.add("app-mode");
  const start = q?.get("start") === "1";
  let t;
  try {
    t = await api(`/builds/${enc(id)}/try`, { method: "POST", ...(start ? {} : { body: { reopen: true } }) });
  } catch (e) {
    if (!here()) return;
    if (!start) return view(topBar(""), h("main", { class: "try-layout" }, errorBox(e)));
    t = { open: false };
  }
  if (!here()) return;
  if (start) rewrite(`#/b/${enc(id)}/try`);
  const [b, all] = await Promise.all([api(`/builds/${enc(id)}`).catch(() => null), caps().catch(() => new Map())]);
  if (!here()) return;
  const capId = b?.capabilityId ?? id;
  const c = all.get(capId) ?? { id: capId, name: b?.request?.name ?? capId };
  // The version it previews, kept in this tab: once decided, a held build has none to be (allowed: the one it made).
  const kept = `hewn.preview.${id}`;
  const version = b?.previewVersion ?? b?.resultVersion ?? (Number(sessionStore.get(kept)) || undefined);
  if (version) sessionStore.set(kept, String(version));
  const header = appBar(c, { preview: version ?? 0, back: `#/b/${enc(id)}` }).el;
  if (!t.ticket) return view(header, h("main", { class: "try-ended" }, h("div", { class: "empty" }, appIcon(c, { size: 64 }), h("strong", {}, "This preview has ended."))));
  const left = h("span", { class: "small muted try-left" });
  const tick = () => {
    const min = Math.ceil((t.endsAt - Date.now()) / 60_000);
    put(left, min > 0 ? `Ends in ${min} min` : "Ended");
  };
  const frame = h("iframe", { class: "app-frame", src: withTheme(`/try/${enc(id)}/auth?ticket=${enc(t.ticket)}`), title: `${c.name}, a preview`, sandbox: "allow-scripts allow-forms allow-modals" });
  const strip = h("div", { class: "notice info try-strip" }, h("span", { class: "grow" }, h("strong", {}, "THIS IS A PREVIEW", version ? [" of ", verChip(version, { of: c })] : "", "."), ` Nothing you do here is kept.${t.sample ? "" : " It has no sample data, so it starts empty."}`), left);
  view(header, strip, frame);
  // A preview reads none of Hewn's setup and opens none of its sheets (session.js hewn.setup, hewn.ask, hewn.allow):
  // each is answered "refused" at once, so the screen in it doesn't wait.
  const ANSWERS = { setup: "setup", ask: "answer", allow: "allowed", change: "answer" };
  const onMessage = (e) => {
    const m = e.data;
    // ⌘K pressed in the preview (session.js): the command palette, as on an app's own page.
    if (e.source === frame.contentWindow && m?.hewn === 1 && m.type === "palette" && document.activeElement === frame && navigator.userActivation?.isActive !== false && !document.querySelector("dialog.palette[open]")) return void commandPalette();
    if (e.source !== frame.contentWindow || m?.hewn !== 1 || !Object.hasOwn(ANSWERS, m.type)) return;
    frame.contentWindow.postMessage({ hewn: 1, type: ANSWERS[m.type], id: m.id, result: "refused" }, "*");
  };
  window.addEventListener("message", onMessage);
  onLeave(() => window.removeEventListener("message", onMessage));
  tick();
  const timer = setInterval(tick, 30_000);
  onLeave(() => clearInterval(timer));
}

/**
 * One build, live: the steps, then how it ended. The log is always there: following the builder
 * while it works, collapsed under "Show log" once it succeeds, open by default when it fails (H6).
 * `compact`: in the change drawer (P3); `onPromoted(b)`: what to show there when it's live (P4).
 */
/** What a build runs on, in words ("Fable, high effort", the model it ran on, once the builder says). */
const buildModelWords = (b) => (b.model && (b.model.ran || b.model.model || b.model.effort) ? modelWords({ model: b.model.ran ?? b.model.model, effort: b.model.effort }) : "");
/** What the builder's host charged, as it says it: "12 points" (1 decimal at most). */
const chargeWords = (c) => (c ? `${Math.round(c.amount * 10) / 10} ${c.unit}` : "");

/**
 * Who builds it on what, as a labelled strip across the card: who asked (if not you), the builder,
 * the model, the effort (a meter) and whose account it runs on.
 */
function buildMeta(b) {
  const who = actorLabel(b.requestedBy);
  const asked = who && who !== "You" && !String(b.requestedBy).startsWith("ui:");
  const model = b.model?.ran ?? b.model?.model;
  const efforts = ["low", "medium", "high", "xhigh", "max"];
  const level = b.model?.effort ? Math.max(0, efforts.indexOf(b.model.effort)) + 1 : 0;
  const cell = (label, value, sub, title) => h("div", { class: "meta-cell", title: title ?? "" }, h("span", { class: "meta-label" }, label), h("span", { class: "meta-value" }, value), sub && h("span", { class: "meta-sub" }, sub));
  // "claude-fable-5-5" reads as "Fable 5.5" (the full name on hover); other names as they are.
  const pretty = (m) => /^claude-([a-z]+)-(\d+)-(\d+)/.exec(m)?.slice(1).reduce((name, n, i) => (i ? `${name}${i === 1 ? " " : "."}${n}` : n[0].toUpperCase() + n.slice(1)), "") ?? modelWords({ model: m });
  return h(
    "div",
    { class: "build-meta" },
    asked && cell("Asked by", [agentTile(catalogOf({ id: b.requestedBy })?.id ?? b.requestedBy, who, 18), who]),
    cell("Builder", [agentTile(AGENT_CATALOG.find((c) => c.tool === b.builder)?.id ?? b.builder, builderLabel(b.builder), 18), builderLabel(b.builder)], b.builder !== "remote" && (b.model?.ranOn === "key" ? "on your Anthropic secret" : "on your account")),
    cell("Model", model ? pretty(model) : "Default", null, model),
    cell("Effort", [h("span", { class: "meter", "aria-hidden": "true" }, efforts.map((_, i) => h("i", { class: i < level ? "on" : "" }))), b.model?.effort ? b.model.effort[0].toUpperCase() + b.model.effort.slice(1) : "Default"]),
  );
}

/** "Codex asked" when an agent asked for the build (it runs on the owner's builder account all the same). */
const askedBy = (b) => {
  const who = actorLabel(b.requestedBy);
  return who && who !== "You" ? `${who} asked` : "";
};

/** "Built with Claude Code, claude-fable-5-5, high effort", and why it wasn't the model asked for. */
const builtWith = (b) =>
  b.builder &&
  b.builder !== "agent" &&
  !noBuilder(b) &&
  h("div", { class: "small faint" }, `Built with ${builderLabel(b.builder)}${buildModelWords(b) ? `, ${buildModelWords(b)}` : ""}${b.charge ? `, ${chargeWords(b.charge)}` : ""}`);

/** The builds whose reading the owner opened: kept while the page is (a reload folds them again). */
const readingsOpen = new Set();

/** Who reads code now: the agent that builds your tools (hosted: implied, so unnamed), as the install sheet says it. */
const reader = () => (settings?.builder && settings.builder !== "remote" ? builderLabel(settings.builder) : null);

/**
 * The read panel of an agent's submission (its build's context): what your builder read in it, or why it wasn't read
 * and Read the code, which reads it now: a held build's code, or the version it made once it went live. `fix`: Ask
 * builder to fix, given the reading's warnings, under them; `onRead(read, open)`: told each reading drawn, and whether
 * it's open. `openAt`, `tried`: reviewReading's. A reading starts folded; opened, it stays open while the page does.
 */
const readingBlock = (id, { fix, onRead, ...opts } = {}) => {
  const block = h("div", {});
  let read;
  // The wait a reading's button shows (kit.js buttonWaits), ended when the panel is drawn again.
  let waited = null;
  const draw = (busy = false) => {
    waited?.(false);
    waited = null;
    const warns = (read?.summary?.findings ?? []).filter((f) => f.kind === "warn");
    const open = readingsOpen.has(id);
    // Drawn again: Show or Hide keeps the keyboard's focus.
    const onToggle = (o) => {
      const focused = document.activeElement?.classList.contains("look-toggle") && block.contains(document.activeElement);
      o ? readingsOpen.add(id) : readingsOpen.delete(id);
      draw();
      if (focused) block.querySelector(".look-toggle")?.focus();
    };
    put(block, reviewReading(read, { ...opts, busy, onBusy: (b) => (waited = buttonWaits(b)), who: reader(), read: () => readNow(), open, onToggle, ...(fix && warns.length ? { fix: fix(warns) } : {}) }));
    if (!busy) onRead?.(read, open);
  };
  // Asked for, the reading comes in open.
  const readNow = async () => {
    readingsOpen.add(id);
    draw(true);
    try {
      read = await api(`/builds/${enc(id)}/read`, { method: "POST" });
    } catch (e) {
      // Cut off on the way (a proxy, a closed laptop): the read goes on, and is kept; what's kept now is shown.
      read = (await api(`/builds/${enc(id)}/context`).catch(() => null))?.reading ?? read;
      if (!read?.summary) fail(e);
    }
    draw();
  };
  api(`/builds/${enc(id)}/context`)
    .then((c) => ((read = c.reading), draw()))
    .catch(() => draw());
  return block;
};

/**
 * A build's card. `carry`: what the card it replaces had open (Spec agreed, Conversation) and where its log was
 * scrolled, kept when a card draws itself again on a tab's return. `inThread`: in a tool's thread, under the
 * conversation that led to it, so it doesn't show that again.
 */
function buildPanel(id, { compact = false, onPromoted, carry, inThread = false, guide } = {}) {
  const card = h("div", { class: compact ? "build-panel stack-md" : "card build-card" }, skeleton("50%", "80%"));
  // What this card runs (its stream, clock and polls) stops when the page goes, or when a new card takes its place;
  // then the page's list lets go of it too.
  let gone = false;
  const stops = [];
  const leave = (fn) => {
    const off = onLeave(fn);
    stops.push(() => (fn(), off()));
  };
  const retire = () => ((gone = true), stops.splice(0).forEach((fn) => fn()));
  // Left, the card is gone too: what it was waiting for, once it comes, draws nothing and opens nothing (hewn #657).
  leave(() => (gone = true));
  /** A new card in this one's place, with what this one had open. */
  const redraw = (nextId = id, keep = false) => {
    const next = keep ? { specOpen: !!card.querySelector(".spec-step.spec-agreed[open]"), convoOpen: !!card.querySelector(".spec-step.conversation[open]"), follow, logScroll } : undefined;
    retire();
    put(card);
    card.replaceWith(buildPanel(nextId, { compact, onPromoted, inThread, guide, ...(next ? { carry: next } : {}) }).el);
  };
  const cancelBtn = h("button", { class: "sm" }, "Cancel build");
  const logPre = h("pre", { class: `log ${compact ? "short" : "tail"}` });
  let follow = carry?.follow ?? true;
  let logScroll = carry?.logScroll ?? 0;
  // Where the card before was scrolled, until the replayed log is long enough to show it.
  let restore = follow ? null : logScroll;
  logPre.addEventListener("scroll", () => {
    follow = logPre.scrollTop + logPre.clientHeight >= logPre.scrollHeight - 4;
    logScroll = logPre.scrollTop;
  });
  const keepScroll = () => (logPre.scrollTop = follow ? logPre.scrollHeight : logScroll);
  const logLine = (text) => {
    const m = /^(\d\d:\d\d:\d\d) (.*)$/.exec(text);
    logPre.append(m ? h("span", { class: "t" }, m[1]) : "", m ? ` ${m[2]}` : text, "\n");
  };
  /** The log, folded: "Show log" / "Hide log". */
  const logBlock = (open) => {
    const toggle = h("button", { class: "link sm" }, open ? "Hide log" : "Show log");
    const wrap = h("div", { class: "stack-sm" }, h("div", { class: "row between" }, h("span", { class: "eyebrow" }, "Log"), toggle), logPre);
    logPre.hidden = !open;
    toggle.addEventListener("click", () => ((logPre.hidden = !logPre.hidden), (toggle.textContent = logPre.hidden ? "Show log" : "Hide log"), keepScroll()));
    return wrap;
  };

  (async () => {
    const [b0, all, context] = await Promise.all([api(`/builds/${enc(id)}`), caps(true).catch(() => new Map()), api(`/builds/${enc(id)}/context`).catch(() => ({}))]);
    let b = b0;
    // A failed first install: the name it asked for, and its tile (`icon`, #1015), as the app isn't installed. The first
    // answer has it: the build's stream doesn't.
    const cap = () => all.get(b.capabilityId) ?? { id: b.capabilityId, name: b.request?.name ?? b.capabilityId, ...((b.icon ?? b0.icon) ? { icon: b.icon ?? b0.icon } : {}) };
    // A change's tool as glyph and name, and a link to it: Home's tile opens this page while its dot says the build
    // failed. Not a link in the change drawer: the tool is beside it there. The comma after it stays on its line.
    const toolLink = (after) => {
      const ref = capRef(cap(), b.capabilityId, { size: 16 });
      // The glyph stays with the first word of the name: a long name wraps after that word, never right after the glyph.
      const [icon, name] = ref.children;
      const [first, ...rest] = name.textContent.split(" ");
      if (rest.length) ref.replaceChildren(h("span", { class: "cap-ref-lead" }, icon, first), h("span", {}, ` ${rest.join(" ")}`));
      return keepWith(!compact && b.kind !== "create" && all.has(b.capabilityId) ? h("a", { href: `#/${cap().ui ? "app" : "run"}/${enc(b.capabilityId)}` }, ref) : ref, after);
    };
    if (!compact) setWallpaper(await hues([tintOf(cap()), 125]));
    // Elapsed time of the current attempt (the honest number while code is being written).
    let startedAt = Date.now() - (b0.progress?.elapsedSeconds ?? 0) * 1000;
    const clockEl = h("div", { class: "mono muted small" });
    let step = b.step;
    // "Spec agreed" opens to the spec the builder works from (kept open across redraws). No builder (a file, a link,
    // Official Tools): the step keeps its own name, and opens to what it brings (an update's lines).
    const specText = String(b.request?.requirements ?? b.request?.request ?? "").trim();
    // An Official App says so, with its number there (#672): "Official App" and the chip.
    const official = b.request?.source?.from === "hub" && b.request.source.version;
    const specLabel = official ? ["Official App ", verChip(official)] : b.builder === "bundle" ? installSteps(b)[0][1] : "Spec agreed";
    const specView = specText ? h("details", { class: "spec-step spec-agreed", ...(carry?.specOpen ? { open: true } : {}) }, h("summary", {}, specLabel), h("pre", { class: "spec-text" }, specText)) : null;
    // The conversation that led to it (kept with the build); an agent's build has none. In a tool's thread, it's above.
    const convoView = !inThread && context.conversation?.length ? h("details", { class: "spec-step conversation", ...(carry?.convoOpen ? { open: true } : {}) }, h("summary", {}, "Conversation"), conversationThread(context.conversation, { mode: b.kind === "create" ? "create" : "modify", cap: cap(), all, version: b.resultVersion })) : null;
    const head = (icon, title, sub, right) => h("div", { class: "row build-head" }, icon, h("div", { class: "grow col" }, h("div", { class: "build-title" }, title), sub && h("div", { class: "small muted" }, sub)), right);

    // The running step's time, counting up between the step states Hewn sends (its seconds as of `received`).
    let running = null;
    const live = () => {
      const steps = stepsOf(b, step?.passes);
      const at = steps.findIndex(([k]) => k === (step?.step ?? "code"));
      running = null;
      const meta = (k, i) => {
        // A pass's own tests show on its step while they run.
        if (step?.tests && (k === step.step ? PASS_STEPS[k] : k === "tests" && !PASS_STEPS[step.step])) return `${step.tests.passed} / ${step.tests.total}`;
        // How long a step took, by Hewn's clock (all its turns, a retry's too): the same whenever the page was opened.
        const s = step?.seconds?.[k];
        if (s === undefined || i > at) return "";
        if (i === at) running = { seconds: s, received: Date.now() };
        return mmss(s * 1000);
      };
      const waitingAgent = b.builder === "agent";
      const base = cap().version;
      if (b.status === "waiting") {
        // H2: what it waits for, linking to that build.
        const dep = b.dependsOn;
        put(
          card,
          head(appIcon(cap(), { size: compact ? 36 : 56 }), cap().name, null, waitingPill(b)),
          h("div", { class: "small muted row tight wrap" }, "Starts once ", dep ? h("a", { href: `#/b/${enc(dep)}` }, b.queued ? "the change before it" : "the build it needs") : "the build it needs", " is done."),
          logBlock(false),
        );
        return;
      }
      put(
        card,
        head(
          appIcon(cap(), { size: compact ? 36 : 56, progress: step?.step === "tests" && step.tests?.total ? step.tests.passed / step.tests.total : 0, waiting: !(step?.step === "tests") }),
          compact && b.kind !== "create" ? ["Building ", verChip((base ?? 0) + 1, { of: cap() })] : cap().name,
          waitingAgent ? `Waiting for ${actorLabel(b.requestedBy, all)} to build it.` : null,
          clockEl,
        ),
        // copy-ok-sentences: two sentences in the owner's own words for this line (#982)
        !waitingAgent && (noBuilder(b) ? h("div", { class: "small faint" }, b.builder === "bundle" ? `${updated(b) ? "Updated from Official Apps" : `Installed ${installedFrom(b)}`}. No builder runs.` : b.builder === "submitted" ? `Submitted by ${actorLabel(b.submittedBy ?? b.requestedBy, all)}. No builder runs.` : "No builder runs.") : buildMeta(b)),
        convoView,
        h("ol", { class: "steps" }, steps.map(([k, label], i) => {
          const row = stepRow(k === "spec" && specView ? specView : label, i < at ? "done" : i === at ? "live" : "todo", meta(k, i));
          if (i === at && running) running.el = row.querySelector(".meta");
          return row;
        })),
        logPre,
        h("div", { class: "row between" }, h("span", { class: "small faint" }, compact && base ? [verChip(base, { of: cap() }), " keeps working meanwhile"] : "It keeps building if you leave."), cancelBtn),
      );
      logPre.hidden = false;
      keepScroll();
      tickClock();
    };
    const tickClock = () => {
      clockEl.textContent = mmss(Date.now() - startedAt);
      if (running?.el) running.el.textContent = mmss(running.seconds * 1000 + Date.now() - running.received);
    };
    const clockTimer = setInterval(tickClock, 1000);
    leave(() => clearInterval(clockTimer));

    // Allowed on its card in this page (one Allow did it all): the Authorize sheet doesn't open after.
    let allowedHere = false;
    // Each step goes on only while the card is still there: an owner who has gone on gets no sheet over the next page.
    const ready = async () => {
      // An install from Get started's ready way in: Get started goes past its door the moment it shows ready here.
      wentLive(id);
      const detail = await api(`/capabilities/${enc(b.capabilityId)}`).catch(() => null);
      if (gone) return;
      invalidateCaps();
      const fresh = await caps(true).catch(() => all);
      if (gone) return;
      for (const [k, v] of fresh) all.set(k, v);
      const c = all.get(b.capabilityId) ?? cap();
      const tests = b.tests ? `${b.tests.passed} of ${b.tests.total} tests passed` : "";
      const connection = detail?.kind === "connection";
      // A tool or a connection that doesn't run yet: its sheet, the same for both (a connection's key or sign-in is in it).
      if (detail && !detail.status.ready) {
        // Its steps as Hewn last sent them (the passes it ran, each one's time), now at yours.
        step = { ...step, step: "auth" };
        live();
        // Allowed on its card: that was the one step, and nothing else opens (the card below says what's left, if anything).
        const stillWaits = allowedHere || !(await grantsSheet(b.capabilityId, { here: () => !gone }));
        if (gone) return;
        if (stillWaits) {
          // Live but not ready: what it still needs, as one instruction in the warning style, and Allow… (a connection's
          // Set up…) to give it.
          const st = detail.status;
          const items = detail.authorization?.items ?? [];
          const wants = requiredGrants(st).map((g) => items.find((i) => i.grant === g) ?? { grant: g, kind: g.split(":")[0] });
          // Nothing else to give here, only another app it needs that isn't installed: that app named, as Home's line says it.
          const needs = setUpText(c.name, { wants, secrets: st.missingSecrets ?? [], allSecrets: items.filter((i) => i.kind === "secret").map((i) => i.grant.slice(7)), settings: st.missingConfig ?? [], model: !!st.missingModel }, all) || (st.notInstalled?.length ? notReadyLine(st, detail).words : null);
          return put(
            card,
            head(appIcon(c, { size: compact ? 36 : 64, badge: "warn" }), `${c.name} needs you`, connection ? null : "Live, but it won't run yet.", h("button", { class: "primary", onclick: () => grantsSheet(b.capabilityId).then((ok) => ok && ready()) }, connection ? "Set up…" : "Allow…")),
            needs && h("div", { class: "notice warn review-warning" }, h("span", {}, needs)),
            logBlock(false),
          );
        }
      }
      // A new tool that runs, with asks it can do without (optional: a tool it works with) not answered yet: the sheet
      // opens for them too, once, as the install ends. Not now opens the tool, and they wait in the Inbox. Opened from a
      // guide (Get started), the tool's back button goes there, as Open's does.
      const declined = detail?.status.declinedGrants ?? [];
      const optional = (detail?.authorization?.items ?? []).filter((i) => i.optional && !i.approved && !declined.includes(i.grant));
      const asked = `hewn:optional-asked:${id}`;
      const justEnded = Date.now() - Date.parse(b.updatedAt) < 10 * 60_000;
      if (detail?.status.ready && !connection && b.kind === "create" && !compact && !allowedHere && optional.length && justEnded && !localStore.get(asked)) {
        localStore.set(asked, "1");
        step = { ...step, step: "auth" };
        live();
        if (!(await grantsSheet(b.capabilityId))) return void openCapability({ ...c, ready: true }, guide ? { guide } : {}).catch(fail);
      }
      if (compact && onPromoted) {
        const built = head(appIcon(c, { size: 36 }), [`${c.name} `, b.resultVersion && verChip(b.resultVersion, { of: c })], [kindWord(b), tests].filter(Boolean).join(", "));
        // In a tool's thread: one card, the version and its tests over the line that it's ready (Reload, Undo).
        if (inThread) return put(card, h("div", { class: "card thread-built" }, built, onPromoted(b)), logBlock(false));
        return put(card, built, onPromoted(b), logBlock(false));
      }
      // H4: a quick change (manifest only): no builder, no steps.
      if (b.builder === "keep" || b.request?.manifestOnly)
        return put(card, head(appIcon(c, { size: 56 }), [`${c.name} `, b.resultVersion && verChip(b.resultVersion, { of: c })], `${titleCase(String(b.request?.request ?? "changed").replace(/^use /, "uses "))}, with no builder needed.`, kindTag("quick change", "ok")), h("div", { class: "row tight" }, h("a", { class: "btn primary", href: `#/c/${enc(c.id)}` }, "Done")));
      // H3: widgets only: each in every size it offers, and Add to Home.
      if (b.kind === "widgets") {
        const w = (detail?.widgets ?? []).filter((x) => !b.request?.request || String(b.request.request).includes(x.title));
        return put(
          card,
          head(appIcon(c, { size: 56 }), "New widgets", capRef(c, c.id), kindTag("done", "ok")),
          h(
            "div",
            { class: "stack-md" },
            (w.length ? w : detail?.widgets ?? []).map((x) =>
              h(
                "div",
                { class: "stack-sm" },
                h("div", { class: "row between" }, h("span", { class: "strong" }, x.title), h("button", { class: "sm primary", onclick: () => addWidgetSheet({ capabilityId: c.id, widget: x.name }) }, "Add to Home")),
                h("div", { class: "widget-sizes" }, x.sizes.map((s) => widgetPreview(c, c.id, { ...x, name: x.name }, { size: s }).el)),
              ),
            ),
          ),
          logBlock(false),
        );
      }
      // An agent's own tool that went live, or a review of all of one (#845): what your builder read in it, or why it
      // wasn't read and Check it yourself.
      const reading = b.read && readingBlock(id);
      // An install's widgets at the foot of the page (#676), in place of the picture of them.
      const installed = b.kind === "create" && b.builder === "bundle" && !connection;
      const widgets = installed ? h("div", {}) : null;
      if (widgets) readyWidgets(c, widgets).catch(() => widgets.remove());
      put(
        card,
        // Where it went, alone; its tests only when some failed, on a line of their own.
        head(appIcon(c, { size: 64 }), `${c.name} is ready`, b.kind === "create" ? `Added to ${connection ? "Connections" : "Home"}` : (updated(b) && b.request?.source?.version) || b.resultVersion ? ["Updated to ", verChip(updated(b) && b.request?.source?.version ? b.request.source.version : b.resultVersion, { of: updated(b) ? null : c })] : "Updated", h("button", { class: "primary lg", onclick: () => openCapability({ ...c, ready: true }, guide ? { guide } : {}).catch(fail) }, "Open")),
        b.tests && b.tests.passed < b.tests.total && h("div", { class: "small", style: { color: "var(--warn)" } }, `${b.tests.total - b.tests.passed} of ${b.tests.total} tests failed`),
        // Its sample data stopped, so it starts empty: the builder's to fix, as on Start over.
        b.sampleFailed && h("div", { class: "row tight" }, h("span", { class: "small grow", style: { color: "var(--warn)" } }, "The sample data didn't go in."), h("button", { class: "sm", onclick: () => openChange(c, { m: `The sample data stopped${b.sampleFailed.operation ? ` at ${b.sampleFailed.operation}` : ""}:\n${b.sampleFailed.error}\n\nFix it so the sample data goes in.` }) }, "Ask builder to fix")),
        reading,
        builtWith(b),
        b.screenshot && h("div", { class: "build-frame" }, h("img", { class: "build-shot", src: shotUrl(id), alt: `${c.name}, as rendered during validation` })),
        !installed && b.widgetSheet && h("div", { class: "build-frame" }, h("img", { class: "build-shot", src: shotUrl(id, "widgets"), alt: "The widgets in every size, as drawn during the checks" })),
        convoView,
        specView,
        widgets,
        logBlock(false),
      );
    };

    // Paused by the builder's host with its work kept: not a failure. Continue picks it up (a retry), Stop ends it.
    const paused = (f) => {
      const cont = h("button", { class: "primary" }, "Continue");
      const stopBtn = h("button", {}, "Stop");
      const busy = (on) => (cont.disabled = stopBtn.disabled = on);
      cont.addEventListener("click", async () => {
        busy(true);
        const goOn = goAfter();
        try {
          const next = await api(`/builds/${enc(id)}/retry`, { method: "POST" });
          compact ? redraw(next.buildId) : goOn(`#/b/${next.buildId}`);
        } catch (e) {
          busy(false);
          fail(e);
        }
      });
      stopBtn.addEventListener("click", async () => {
        busy(true);
        try {
          settle(await api(`/builds/${enc(id)}/cancel`, { method: "POST" }));
        } catch (e) {
          busy(false);
          fail(e);
        }
      });
      put(
        card,
        head(appIcon(cap(), { size: compact ? 36 : 56, badge: "warn" }), "Paused", [toolLink(","), ` ${kindWord(b)}`]),
        h("div", { class: "notice warn" }, h("span", {}, f.detail)),
        builtWith(b),
        convoView,
        specView,
        // Continued already: the choice is made; the build that carries it on is one link away.
        b.continuedAs ? takenOverLine("Continued as", b.continuedAs) : retryable(b) && h("div", { class: "row tight" }, cont, stopBtn),
        logBlock(false),
      );
      requestAnimationFrame(keepScroll);
    };

    // An update that couldn't go on names the app by glyph and name: this one, or the one it waited for.
    const updateTitle = (title) => (b.builder === "bundle" ? updateFailTitle(title, all, cap()) : title);
    const failed = () => {
      const f = b.failure ?? { title: "The build didn't pass", detail: b.log.at(-1) ?? "" };
      if (f.paused) return paused(f);
      const attempt = f.attempt && f.maxAttempts ? `, attempt ${f.attempt} of ${f.maxAttempts}` : "";
      // Refused by the builder's host (e.g. over the month's builds), or the builder isn't signed in: asking it to fix can't help.
      const refused = /^(refused|not signed in|sign-in unused|key refused): /.test([...b.log].reverse().find((l) => /FAILED: /.test(l))?.split("FAILED: ")[1] ?? "");
      // Not on one put aside: its files went with it. Nor on a Polish from before Polish was removed (#692).
      const fix = !refused && !noBuilder(b) && !b.discardedAt && !b.request?.polish && h("button", { class: "primary" }, "Ask builder to fix");
      const retry = retryable(b) && h("button", { class: refused || !fix ? "primary" : "" }, "Retry");
      const again = (path, btn) => async () => {
        btn.disabled = true;
        const goOn = goAfter();
        try {
          const next = await api(`/builds/${enc(id)}/${path}`, { method: "POST" });
          compact ? redraw(next.buildId) : goOn(`#/b/${next.buildId}`);
        } catch (e) {
          btn.disabled = false;
          fail(e);
          // Retried meanwhile (elsewhere, or by Hewn): the card says by which build instead.
          const now = await api(`/builds/${enc(id)}`).catch(() => null);
          if (now?.retriedAs) (b = now), failed();
        }
      };
      // "Ask builder to fix": why it failed goes in the box (the Change drawer; a new tool's, the New page), as a held
      // build's does; nothing starts until you send it. What that builds carries on from this one's files.
      if (fix)
        fix.addEventListener("click", () => {
          const create = b.kind === "create";
          const m = failedAsk(b, f);
          create ? goWith(`#/new?${new URLSearchParams({ failed: id })}`, { target: "new", text: m }) : openChange(cap(), { m, failed: id });
        });
      if (retry) retry.addEventListener("click", again("retry", retry));
      // Discard: off the Inbox, kept in Activity. Nothing about the tool changes.
      const discard = !b.discardedAt && h("button", {}, "Discard");
      if (discard)
        discard.addEventListener("click", async () => {
          discard.disabled = true;
          try {
            b = await api(`/builds/${enc(id)}/discard`, { method: "POST" });
            pollInbox();
            toast("Discarded");
            failed();
          } catch (e) {
            discard.disabled = false;
            fail(e);
          }
        });
      // What's left to do with it: nothing once it was retried (the build that took it over is one link away;
      // Discard is refused then), else fix, retry or put aside, or (no builder ran) how to try once more.
      const controls = () => {
        if (b.retriedAs) return takenOverLine("Retried as", b.retriedAs.id, [", ", retryState(b.retriedAs, cap())]);
        if (retry) return h("div", { class: "row tight" }, fix, retry, discard);
        const how = updated(b) ? "No builder ran: press Update on the app page to try once more." : b.builder === "bundle" ? "No builder ran: install the file again to try once more." : b.builder === "submitted" ? `No builder ran: ${actorLabel(b.submittedBy ?? b.requestedBy, all)} submits it again to try once more.` : "No builder ran: make the change again to try once more.";
        return [h("div", { class: "small muted" }, how), discard && h("div", { class: "row tight" }, discard)];
      };
      if (!compact) setWallpaper([25, 250]);
      put(
        card,
        head(appIcon(cap(), { size: compact ? 36 : 56, badge: "danger" }), updateTitle(f.title), [toolLink(","), ` ${kindWord(b)}${attempt}`]),
        f.detail && h("div", { class: "notice danger" }, withCommand(f.detail)),
        builtWith(b),
        b.screenshot && h("div", { class: "build-frame" }, h("img", { class: "build-shot", src: shotUrl(id), alt: "The page as rendered during validation" })),
        b.widgetSheet && h("div", { class: "build-frame" }, h("img", { class: "build-shot", src: shotUrl(id, "widgets"), alt: "The widgets in every size, as drawn during the checks" })),
        convoView,
        specView,
        controls(),
        b.discardedAt && h("div", { class: "small muted" }, "Discarded."),
        logBlock(true),
      );
      requestAnimationFrame(keepScroll);
    };

    const cancelled = () => {
      const retry = retryable(b) && h("button", { class: "primary" }, "Start again");
      if (retry) retry.addEventListener("click", async () => {
        retry.disabled = true;
        const goOn = goAfter();
        try {
          goOn(`#/b/${(await api(`/builds/${enc(id)}/retry`, { method: "POST" })).buildId}`);
        } catch (e) {
          retry.disabled = false;
          fail(e);
          // Started again meanwhile (elsewhere, or by Hewn): the card says by which build instead.
          const now = await api(`/builds/${enc(id)}`).catch(() => null);
          if (now?.retriedAs) (b = now), cancelled();
        }
      });
      // What it was asked to do stays, as on a failed build: the conversation and the spec, to start again from.
      put(card, head(appIcon(cap(), { size: compact ? 36 : 56 }), "Build cancelled", `${cap().name}, unchanged`), convoView, specView, b.retriedAs && takenOverLine("Started again as", b.retriedAs.id, [", ", retryState(b.retriedAs, cap())]), h("div", { class: "row tight" }, !b.retriedAs && retry, !compact && h("a", { class: "btn", href: "#/" }, "Home")), logBlock(false));
    };

    const inReview = () => {
      // One Allow: what it also lets the tool do, and the values it goes live with, filled in here.
      const allow = reviewAllow(b, all, () => checkAllow(), cap().name);
      const decide = (approve, btn) => async () => {
        btn.disabled = true;
        try {
          if (approve) await allow.before();
          const r = await api(`/builds/${enc(id)}/${approve ? "approve" : "reject"}`, { method: "POST", ...(approve ? { body: allow.values() } : {}) });
          if (approve) allowedHere = true;
          invalidateCaps();
          pollInbox();
          settle(r);
        } catch (e) {
          btn.disabled = false;
          fail(e);
          // What it asks for changed since the card was drawn ("What it asks for changed."): drawn again from now.
          if (approve && e?.status === 409 && e.message === "What it asks for changed.") api(`/builds/${enc(id)}`, { refresh: true }).then((v) => v.status === "review" && settle(v)).catch(() => {});
        }
      };
      const yes = h("button", { class: "primary" }, "Allow");
      const no = h("button", {}, "Don't allow");
      // Allow waits for every value it can't run without; the warning beside it (allow.warning) says which.
      const checkAllow = () => {
        yes.disabled = allow.missing().length > 0;
      };
      checkAllow();
      yes.addEventListener("click", decide(true, yes));
      no.addEventListener("click", decide(false, no));
      const changes = reviewChanges(b.review);
      // The four renders (1280 and 390 px, light and dark), as the checks drew it; older reviews: one screenshot, when the screen changed.
      const shots = b.review.shots ?? [];
      const shot = !shots.length && b.screenshot && (!changes || b.review.changes.ui);
      // See it run: its screen as its checks drew it (a desktop and a phone, in this page's light or dark), and Try it,
      // its real screen in a preview of its own, in a new tab, on its sample data. A tool without a screen says so.
      const dark = isDark() ? "dark" : "light";
      const drawn = ["desktop", "mobile"].map((d) => `${d}-${dark}`).filter((n) => shots.includes(n));
      const hasScreen = shots.length > 0 || !!b.screenshot;
      const tryHref = `#/b/${enc(id)}/try?start=1`;
      // The screenshots open the preview too (a tool with a screenshot has a screen, so Try it).
      const shotLink = (src, alt, cls) => h("a", { href: tryHref, target: "_blank", rel: "noopener", "aria-label": `Try it: ${alt[0].toLowerCase()}${alt.slice(1)} (opens in a new tab)`, title: "Try it" }, h("img", { ...(cls ? { class: cls } : {}), src, alt, loading: "lazy" }));
      const playGlyph = pixelGlyph(rowCells(PALETTE_GLYPHS.play));
      playGlyph.classList.add("btn-glyph");
      const previewOf = ["A preview", b.previewVersion ? [" of ", verChip(b.previewVersion, { of: cap() })] : ""];
      const tryIt =
        hasScreen &&
        h("a", { class: "btn", href: tryHref, target: "_blank", rel: "noopener" }, playGlyph, h("span", {}, "Try it"), h("span", { "aria-hidden": "true" }, "↗"));
      // The head's play tile opens it as well: a larger target for the pointer, Try it's twin (so out of the tab order).
      const playTile = hasScreen ? h("a", { class: "look-play", href: tryHref, target: "_blank", rel: "noopener", tabindex: "-1", "aria-hidden": "true", title: "Try it" }, glyphTile(PALETTE_GLYPHS.play, 32)) : glyphTile(PALETTE_GLYPHS.play, 32);
      const screen = h(
        "section",
        { class: "look" },
        h(
          "div",
          { class: "look-head" },
          playTile,
          h(
            "div",
            { class: "col" },
            h("span", { class: "strong" }, hasScreen ? "See it run" : "No page"),
            h("span", { class: "small muted" }, !hasScreen ? "You and your agents use this app through operations." : b.review.sample === false ? [previewOf, ", with no sample data, so it starts empty"] : [previewOf, " on sample data"]),
          ),
          tryIt,
        ),
        drawn.length > 0 && h("div", { class: "look-shots" }, drawn.map((n) => shotLink(`/api/builds/${enc(id)}/shots/${enc(n)}`, `The page, ${n.startsWith("desktop") ? "desktop" : "phone"}`))),
        !drawn.length && (shots.length > 0 || shot) && h("div", { class: "review-shots" }, (shots.length ? shots.map((n) => `/api/builds/${enc(id)}/shots/${enc(n)}`) : [shotUrl(id)]).map((src) => shotLink(src, "The page", "build-shot"))),
      );
      // The files against the version it's built on, in the install sheet's Source code (the code browser, wide).
      const create = b.kind === "create";
      const code = { label: "the change", list: () => api(`/builds/${enc(id)}/code`), file: (p) => api(`/builds/${enc(id)}/code?path=${enc(p)}`) };
      const showCode = (at) => sourceSheet(null, { src: code, at, tile: appIcon(cap(), { size: 44 }), title: ["Source code", b.previewVersion ? [" ", verChip(b.previewVersion, { of: cap() })] : ""], sub: `${cap().name}, waiting for you` }).catch(fail);
      const files = h("button", { type: "button", class: "link small self-start review-files", onclick: () => showCode() }, `${create ? "Files" : "The files it changes"} ›`);
      const shownFiles = !!(b.review.changes || create);
      // A warning's file and line: the files, open at that line.
      const openAt = (w) => showCode({ path: w.file, ...(w.line ? { line: w.line } : {}) });
      // With warnings, Hewn's checks' and the reading's (`findings`): the Change drawer (a new tool: the New page, it has
      // no page yet) with them in its box; nothing goes until Send. What it builds carries on from this one's own
      // files, and comes back here for you to allow.
      const askFix = (findings = []) =>
        h("button", {
          onclick: () => {
            const m = warningsAsk(b, all, findings);
            create ? goWith(`#/new?${new URLSearchParams({ held: id })}`, { target: "new", text: m }) : openChange(cap(), { m, held: id });
          },
        }, "Ask builder to fix");
      // Under Hewn's warnings, unless the reading warns too and is open: then it's under the reading's. Either way it
      // asks for both.
      const checksFix = h("div", { class: "row tight", hidden: true });
      const underChecks = (read, open) => {
        const warns = (read?.summary?.findings ?? []).filter((f) => f.kind === "warn");
        const here = b.review.warnings?.length > 0 && !(warns.length && open);
        put(checksFix, here && askFix(warns));
        checksFix.hidden = !here;
      };
      // A client's own code: what your builder read in it, or why it wasn't read and Read the code, which reads it now.
      const tried = (b.review.warnings ?? []).filter((w) => w.check === "hosts" && w.host).map((w) => w.host);
      // A review of all of it (#845, `whole`) is read too: the code under it is mostly an agent's, never seen.
      const reading = b.read && readingBlock(id, { ...(shownFiles ? { openAt } : {}), tried, fix: askFix, onRead: underChecks });
      if (!reading) underChecks();
      put(
        card,
        head(appIcon(cap(), { size: compact ? 36 : 56, badge: "warn" }), reviewTitle(b, all), warnedWords(b.review.warnings)),
        reviewAsks(b.review, b, all),
        reviewWarnings(b.review.warnings, shownFiles ? { openAt } : {}),
        checksFix,
        reading,
        screen,
        b.widgetSheet && [h("div", { class: "eyebrow" }, "Widgets"), h("div", { class: "build-frame" }, h("img", { class: "build-shot", src: shotUrl(id, "widgets"), alt: "The widgets in every size, as drawn during the checks" }))],
        b.review.newOperations.length > 0 && h("div", { class: "eyebrow" }, create ? "What agents can do with it" : "New"),
        ...b.review.newOperations.map((o) => reviewOp(o, { full: true })),
        // New access is in its rows below (One Allow): then it isn't "nothing else".
        changes && [h("div", { class: "eyebrow" }, "Changes"), changeList(changes)],
        shownFiles && files,
        reviewRequest(b, all),
        allow.block,
        // What won't work, right where Allow is: seen before the click.
        allow.warning,
        h("div", { class: "row tight wrap" }, yes, no, cap().version && h("a", { class: "btn", href: `#/${cap().ui ? "app" : "run"}/${enc(b.capabilityId)}` }, "Later")),
        logBlock(false),
      );
    };

    const settle = (v) => {
      b = v;
      if (b.status === "review") return inReview();
      if (b.status === "promoted") return ready();
      if (b.status === "failed") return failed();
      if (b.status === "cancelled") return cancelled();
      // Agent-built and still open: the agent submits when it's done.
      step = b.step ?? step;
      live();
      if (gone) return;
      const t = setTimeout(() => api(`/builds/${enc(id)}`, { refresh: true }).then((v) => !gone && settle(v)).catch(() => {}), 5000);
      leave(() => clearTimeout(t));
    };

    let tick = 0;
    // The stream. When it ends without the build's end (Hewn restarted, a proxy cut it, its 30 minutes ran out), the
    // browser doesn't reconnect it: each reconnect would count as the owner and keep Hewn awake. The 4 s tick carries
    // the page, and opens it again after a minute while the build runs.
    let es = null;
    let closedAt = 0;
    // The build's end, drawn once: whichever of the stream, the tick or Cancel sees it first.
    let ended = false;
    const end = (v) => {
      if (ended) return;
      ended = true;
      clearInterval(tick);
      es?.close();
      if (!logPre.childNodes.length) for (const l of v.log ?? b.log) logLine(l);
      settle(v);
    };

    // Cancel while the builder works.
    cancelBtn.addEventListener("click", async () => {
      if (!(await confirmDialog({ title: "Cancel this build?", body: "The builder stops, and you can start it again later.", confirm: "Cancel build", cancel: "Keep building", danger: true }))) return;
      try {
        const v = await api(`/builds/${enc(id)}/cancel`, { method: "POST" });
        // The stream's own end ends the card: closed as the cancel answers, it could race the stream's last events, and
        // workerd logs a write to a closed stream as an error ("Broken pipe"). The answer ends it when no stream is open,
        // or when the stream says nothing within 3 s.
        // A card put in its place meanwhile (the tab's return, Retry) has the build: this one ends nothing.
        if (gone) return;
        if (!es) return end(v);
        const t = setTimeout(() => !gone && end(v), 3000);
        leave(() => clearTimeout(t));
      } catch (e) {
        fail(e);
      }
    });
    // The transcript replays (live or finished, kept for 30 days), then "done".
    const finished = !LIVE_BUILD.has(b.status) && b.status !== "open";
    if (!finished) live();
    const open = () => {
      if (gone) return;
      const s = (es = new EventSource(`/api/builds/${enc(id)}/events`));
      // A stream opened again replays the log: the first line starts it afresh.
      let replay = logPre.childNodes.length > 0;
      s.addEventListener("line", (e) => {
        if (replay) ((replay = false), logPre.replaceChildren());
        logLine(JSON.parse(e.data));
        if (follow) logPre.scrollTop = logPre.scrollHeight;
        else if (restore !== null && logPre.scrollHeight - logPre.clientHeight >= restore) ((logPre.scrollTop = restore), (restore = null));
      });
      s.addEventListener("step", (e) => {
        if (finished) return;
        step = JSON.parse(e.data);
        live();
      });
      const dropped = () => {
        s.close();
        es = null;
        closedAt = Date.now();
      };
      s.addEventListener("done", (e) => {
        const v = JSON.parse(e.data);
        // The stream's wait ran out before the build did.
        if (LIVE_BUILD.has(v.status)) return dropped();
        end(v);
      });
      s.addEventListener("error", () => {
        dropped();
        if (finished && !card.querySelector(".build-head")) end(b);
      });
    };
    open();
    leave(() => es?.close());
    // A hidden tab makes no requests: the stream closes (else the browser reconnects it, hidden or not), and once the tab
    // is shown the build draws itself again (unless Hewn was updated under it: then the owner reloads). In the change
    // drawer only this card does, as a new one in its place: the tool's screen beside it keeps what's on it (#165).
    const hidden = () => {
      if (!document.hidden) return;
      es?.close();
      document.removeEventListener("visibilitychange", hidden);
      shown().then(async () => {
        if (gone || !document.body.contains(card) || isOutdated()) return;
        if (!compact) return route();
        // Its end drawn already: drawn again only if the build changed while the tab was away (a held one allowed or
        // refused elsewhere, a failed one retried), else it stays as it is (with what the owner did on it, a Reload).
        if (ended) {
          const v = await api(`/builds/${enc(id)}`, { refresh: true }).catch(() => null);
          if (gone) return;
          if (!v || buildState(v) === buildState(b)) return document.addEventListener("visibilitychange", hidden);
        }
        redraw(id, true);
      });
    };
    document.addEventListener("visibilitychange", hidden);
    leave(() => document.removeEventListener("visibilitychange", hidden));
    if (finished) return;
    // Pick up the icon as soon as the builder has written it (it does that first), and the attempt clock.
    let ticking = false;
    tick = setInterval(async () => {
      if (ticking) return;
      ticking = true;
      const [v, fresh] = await Promise.all([api(`/builds/${enc(id)}`, { refresh: true }).catch(() => null), caps(true, { poll: true }).catch(() => null)]).finally(() => (ticking = false));
      if (fresh) for (const [k, x] of fresh) all.set(k, x);
      if (ended || gone) return;
      // With the stream gone, the build's end comes from here.
      if (!es && v && !LIVE_BUILD.has(v.status)) return end(v);
      if (!es && v && Date.now() - closedAt >= 60_000) open();
      if (v?.progress) startedAt = Date.now() - v.progress.elapsedSeconds * 1000;
      if (v && b.status === "waiting" && v.status !== "waiting") b = v;
      if (v?.step && LIVE_BUILD.has(v.status)) ((step = v.step), live());
    }, 4000);
    leave(() => clearInterval(tick));
  })().catch((e) => put(card, errorBox(e)));
  return { el: card };
}
