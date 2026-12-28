// SPDX-License-Identifier: AGPL-3.0-or-later
// R1–R4, R7 Install: one sheet for a file, a link and Official Tools; only the "From …" line
// changes. R1 choose the file or paste its link; R2 your builder reads the code first (the sheet
// fills in with what it found); R3 the sheet: what it does, its flags, Source code, what it will
// ask for (a preview: grants still happen after install), the schedules one of the Official Tools suggests (a switch
// each), Name, Start with sample data; R4 the
// build page; R7 one reason and one way forward when it can't be installed.
import { api, appIcon, builderLabel, buttonWaits, capRef, caps, commandBlock, enc, fail, firstSentence, h, hueOf, kindTag, modal, opWords, pixelGlyph, postStream, refList, satOf, sheetActions, sheetHead, verChip, withCode } from "../kit.js";
import { btnGlyph } from "./glyphs.js";
import { browserZone, go, goAfter, put, routeAgain, settings, zoneWords } from "./frame.js";
import { codeBrowser } from "./files.js";
import { reachText } from "./grants.js";
import { afterWait, OPEN_WAIT_MS, settled } from "./install-wait.js";
import { titleCase } from "./models.js";
import { cadenceText } from "./schedules.js";
import { licenseWords } from "./share.js";
import { openCapability } from "./tool-actions.js";

/** How long an install from Get started is looked at for going live, to take Get started on past its door. */
const READY_WAIT_MS = 15 * 60_000;

export { bundleTile, firstNeeded, firstNotice, goToNeeded, guideStrip, installFromFileOrLink, installSheet, keptAndSent, needsWords, sourceSheet, toolNames, toolRef, wentLive };

/** A file may be at most this big (Hewn says so too). */
const MAX_BYTES = 5 * 1024 * 1024;

/** The tile of a tool that isn't installed yet: its hue, saturation and glyph from the file (or its card in Official Tools). */

function bundleTile(p, size = 48) {
  const cap = { id: p.id, name: p.name, hue: p.icon?.hue ?? undefined, saturation: p.icon?.saturation ?? undefined };
  if (!p.icon?.glyph?.length) return appIcon(cap, { size });
  return h("span", { class: "app-icon", style: { "--size": `${size}px`, "--hue": hueOf(cap), "--s": satOf(cap) }, "aria-hidden": "true" }, pixelGlyph(p.icon.glyph.map(([x, y]) => ({ x, y }))));
}

/** Where toolRef looks up a tool another one names: your tools, then Hewn's. Nothing is fetched when none is named. */
async function toolNames(ids) {
  if (!ids.length) return {};
  const [all, hub] = await Promise.all([caps().catch(() => new Map()), api("/hub").catch(() => ({ tools: [] }))]);
  return { all, shelf: hub.tools };
}

/** A tool another one names, by its name with its glyph: yours, else the one in Official Tools, else its id. */
function toolRef(id, { all, shelf } = {}, { size = 20 } = {}) {
  const mine = all?.get(id);
  if (mine) return capRef(mine, id, { size });
  const card = shelf?.find((t) => t.id === id);
  return card ? h("span", { class: "cap-ref" }, bundleTile(card, size), h("span", {}, card.name)) : capRef(null, id, { size });
}

/**
 * R1: choose a file (or drop it), or paste a link to one (Hewn fetches it: https only, up to
 * 5 MB), then the sheet. A link that can't be fetched says why under the field.
 */
async function installFromFileOrLink() {
  const picked = await modal(
    (close) => {
      const input = h("input", { type: "file", accept: ".zip,application/zip", hidden: true, "aria-label": "An app file" });
      input.addEventListener("change", () => input.files[0] && close(input.files[0]));
      const zone = h("button", { type: "button", class: "drop-zone", onclick: () => input.click() }, h("span", { class: "strong" }, "Drop an app file here"), h("span", { class: "small muted" }, "Or choose a .hewn.zip someone shared, up to 5 MB."));
      const link = h("input", { type: "url", class: "mono grow", placeholder: "https://…/share/…", "aria-label": "A link to an app file", spellcheck: false, autocomplete: "off" });
      const fetchIt = h("button", { type: "submit" }, "Fetch");
      const status = h("div", { class: "small error" });
      const tryLink = async (url) => {
        const waited = buttonWaits(fetchIt, "Fetching…");
        status.textContent = "";
        try {
          const preview = await api("/bundles", { method: "POST", body: { url } });
          waited(false);
          close({ preview });
        } catch (e) {
          // A link Hewn can't fetch: fix it here. A file it fetched that can't be installed: the refusal sheet.
          if (e.data?.details?.refusal !== "link") return (waited(false), close({ error: e }));
          status.textContent = e.message;
          waited();
        }
      };
      const form = h("form", { class: "row tight" }, link, fetchIt);
      form.addEventListener("submit", (e) => (e.preventDefault(), link.value.trim() ? tryLink(link.value.trim()) : link.focus()));
      zone.addEventListener("dragover", (e) => (e.preventDefault(), zone.classList.add("over")));
      zone.addEventListener("dragleave", () => zone.classList.remove("over"));
      zone.addEventListener("drop", (e) => {
        e.preventDefault();
        zone.classList.remove("over");
        const file = e.dataTransfer?.files?.[0];
        const dropped = e.dataTransfer?.getData("text/uri-list")?.split("\n").find((l) => l && !l.startsWith("#"));
        if (file) close(file);
        // One link at a time: a link dropped while another is fetched is left out, and the box keeps the one that is.
        else if (dropped && !fetchIt.disabled) ((link.value = dropped.trim()), tryLink(link.value));
      });
      return [sheetHead(null, "Install from a file or link"), zone, input, h("div", { class: "stack-sm" }, h("div", { class: "eyebrow" }, "Link"), form, status), sheetActions(h("button", { onclick: () => close(null) }, "Cancel"))];
    },
    { width: 520 },
  );
  if (!picked) return;
  if (picked.error) return refusal(picked.error);
  // Where the file came from; a link that redirected elsewhere says where the link was too.
  const p = picked.preview;
  if (p) return readThenInstall(p, { from: `From ${p.host ?? "a link"}${p.linkHost ? `, linked from ${p.linkHost}` : ""}` });
  const file = picked;
  if (file.size > MAX_BYTES) return refusal({ message: `${file.name} is over 5 MB.` });
  const data = await new Promise((ok, no) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result).split(",")[1] ?? "");
    r.onerror = () => no(r.error);
    r.readAsDataURL(file);
  });
  let preview;
  try {
    preview = await api("/bundles", { method: "POST", body: { data } });
  } catch (e) {
    return refusal(e);
  }
  return readThenInstall(preview, { from: `From ${file.name}` });
}

/**
 * Files and links get read by your builder before the sheet (R2); a tool that ships with Hewn's own
 * reading (one of the Official Tools) goes straight to the sheet, where Run a scan reads it again.
 */
async function readThenInstall(p, { from }) {
  // Hewn's own reading, or code read only when you ask (Settings › AI): the sheet, where Run a scan reads it.
  if (p.summaryBy === "hewn" || settings?.codeReading === "asked") return installSheet(p, { from });
  const read = await readingSheet(p, { from });
  // Cancelled (Cancel, Escape, a click outside): the staged file goes (it would anyway, after a day).
  if (!read) return void api(`/bundles/${enc(p.token)}`, { method: "DELETE" }).catch(() => {});
  return installSheet(read === "anyway" ? p : read, { from });
}

/** Who reads it: the agent that builds your tools (hosted: implied, so unnamed). */
const reader = () => (settings?.builder && settings.builder !== "remote" ? builderLabel(settings.builder) : null);
const mmss = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

/** The head every install sheet shares: the tile, "Install X", and where it's from. */
const installHead = (p, from) => h("div", { class: "row sheet-head" }, bundleTile(p), h("div", { class: "grow col" }, h("div", { class: "sheet-title" }, `Install ${p.name}`), h("div", { class: "small faint" }, `${from} `, verChip(p.version))));

/** Source code ›: every file, before it's installed. */
const sourceLink = (p) => h("button", { class: "link self-start install-source", onclick: () => sourceSheet(p).catch(fail) }, btnGlyph("code"), h("span", {}, "Source code ›"));

/** Where a finding is in the code ("src/index.ts:14"). */
const findingAt = (f) => `${f.file}${f.line ? `:${f.line}` : ""}`;
/** What your builder's reading left out or cut short (too long, or not text): it read the rest. */
const unreadNote = (unread) =>
  unread?.length > 0 &&
  h("div", { class: "notice info-notice" }, h("span", { class: "grow" }, `Open Source code for the files that weren't read: ${unread.slice(0, 5).join(", ")}${unread.length > 5 ? ` and ${unread.length - 5} more` : ""}.`));

/**
 * What a tool keeps and where its data goes, under its one sentence: folded, closed until the owner opens it (the owner,
 * 2026-12-23: "fold them"). Nothing when the reading says neither.
 */
const keptAndSent = (summary) =>
  (summary.keeps || summary.reaches) &&
  h("details", { class: "spec-step small" }, h("summary", {}, "Data"), summary.keeps && h("div", { class: "muted" }, summary.keeps), summary.reaches && h("div", { class: "muted" }, summary.reaches));

/** What it does: the reading's message, then what it keeps and where data goes (or the tool's own description, unread). */
const whatItDoes = (p, summary) =>
  summary ? [h("div", { class: "pretty" }, summary.message), keptAndSent(summary)] : h("div", { class: "pretty" }, p.description ?? p.purpose);

/**
 * R2: reading the code (typing dots, and what it's doing), then the result in the same sheet: what
 * it does, and what it found (warnings first, each with Show: the code at that line). Resolves the
 * preview with the summary (Continue), "anyway" (Install anyway: no summary) or nothing (Cancel,
 * Escape). Closing the sheet while it reads, any way, stops it: the request closes, and Hewn is told
 * to stop the agent (and keep nothing it says after).
 */
function readingSheet(p, { from }) {
  const stop = new AbortController();
  let ended = false;
  return modal(
    (close) => {
      const body = h("div", { class: "stack-md" });
      const actions = h("div", { class: "actions flush between" });
      const who = reader();
      const activity = h("div", { class: "small faint" });
      put(body, h("div", { class: "thread" }, h("div", { class: "bubble them typing" }, h("i"), h("i"), h("i"))), h("div", { class: "small muted" }, `${who ? `${who} is reading` : "Reading"} the code to say what it does with your data.`), activity);
      put(actions, h("button", { class: "ghost", onclick: () => close("anyway") }, btnGlyph("install"), h("span", {}, "Install anyway")), h("button", { onclick: () => close(null) }, "Cancel"));
      const row = (f) =>
        h(
          "li",
          {},
          h("span", { class: `dot ${f.kind === "warn" ? "warn" : "ok"}` }),
          h("div", { class: "grow" }, h("span", {}, f.title), (f.detail || f.file) && h("span", { class: "sub" }, f.detail, f.detail && f.file && " at ", f.file && h("span", { class: "mono" }, findingAt(f)))),
          f.file && h("button", { class: "ghost sm", onclick: () => sourceSheet(p, { at: { path: f.file, line: f.line } }).catch(fail) }, "Show"),
        );
      const show = (r) => {
        put(
          body,
          h("div", { class: "stack-sm" }, h("div", { class: "row between" }, h("div", { class: "eyebrow" }, "Summary"), h("span", { class: "small faint" }, `${r.by && r.by !== "remote" ? `Read by ${builderLabel(r.by)}` : "Read"} in ${mmss(r.seconds)}`)), whatItDoes(p, r.summary)),
          r.summary.findings.length > 0 && h("div", {}, h("div", { class: "eyebrow share-eyebrow" }, "Findings"), h("ul", { class: "list" }, r.summary.findings.map(row))),
          unreadNote(r.unread),
          sourceLink(p),
        );
        put(actions, h("span", {}), h("span", { class: "row tight" }, h("button", { onclick: () => close(null) }, "Cancel"), h("button", { class: "primary", onclick: () => close({ ...p, summary: r.summary, summaryBy: "yours", unread: r.unread ?? [] }) }, "Continue")));
      };
      let read = null;
      let failure = null;
      postStream(`/bundles/${enc(p.token)}/summary`, (name, data) => (name === "progress" ? data?.activity && (activity.textContent = `${data.activity}…`) : name === "reply" ? (read = data) : name === "error" && (failure = data.message)), undefined, stop.signal)
        .then(() => {
          ended = true;
          if (failure || !read) throw new Error(failure ?? "the reading didn't come back");
          show(read);
        })
        .catch((e) => {
          ended = true;
          if (stop.signal.aborted) return;
          put(body, h("div", { class: "notice info-notice" }, h("span", { class: "grow" }, /no builder/i.test(e.message) ? "No summary: no builder set up." : "There's no summary.")), sourceLink(p));
        });
      return [installHead(p, from), body, actions];
    },
    { width: 520 },
  ).finally(() => {
    if (ended) return;
    stop.abort();
    api(`/bundles/${enc(p.token)}/summary`, { method: "DELETE" }).catch(() => {});
  });
}

/** R7: why it can't be installed, and the one way forward. */
function refusal(e) {
  const newer = e.data?.details?.refusal === "newer";
  return modal(
    (close) => [
      sheetHead(null, newer ? "This app needs a newer Hewn" : "This file can't be installed"),
      h("p", { class: "muted" }, e.message),
      newer && (settings?.hosted ? h("p", { class: "small muted" }, "Upgrades come by themselves, so try again after the next one.") : [h("div", { class: "small muted" }, "Upgrade, then install it again:"), commandBlock("hewn upgrade")]),
      sheetActions(h("button", { class: "primary", onclick: () => close() }, "OK")),
    ],
    { width: 440 },
  );
}

/** "5 operations", "1 operation". */
const opCount = (ops) => `${ops.length} ${ops.length === 1 ? "operation" : "operations"}`;

/** A reason, as a fold says it: a sentence of its own (a listing writes it as a "so …" clause), its capital and its period. */
const asSentence = (why) => {
  const s = why.trim().replace(/^so\s+/i, "");
  return `${s[0].toUpperCase()}${s.slice(1)}${/[.!?]$/.test(s) ? "" : "."}`;
};

/**
 * The calls to another app, under their count behind a quiet fold: one a line, each with what it does (read, write,
 * destructive) in a column of its own, and the first sentence of its description, as Info shows it (whole, wrapped).
 * As Hewn read them from that app (yours, or Official Apps' copy): Use where neither says, as the row's tag, and the
 * operation's name in words where it has no description.
 */
function opsFold(x) {
  const word = (k) => (k ?? "use")[0].toUpperCase() + (k ?? "use").slice(1);
  const ops = x.operations.map((op, i) => {
    const o = x.ops?.[i] ?? { kind: null, description: null };
    return h("li", {}, h("span", { class: "tag-col" }, kindTag(word(o.kind), o.kind === "destructive" ? "danger" : "")), h("div", { class: "grow" }, h("span", { "data-bare-name": "" }, o.description ? withCode(firstSentence(o.description)) : opWords(op.split("@")[0]))));
  });
  return h("details", { class: "small op-more" }, h("summary", {}, "Operations"), h("ul", { class: "list ops-fold" }, ops));
}

/** What it will ask for, as the grants sheet will show it after install. */
function asksRows(a, names) {
  // Tagged as Info and the Allow sheet tag them, in sentence case: a host is a Site.
  const tagWord = (tag) => (tag === "host" ? "Site" : tag[0].toUpperCase() + tag.slice(1));
  // A destructive call is tagged as on its banner. Whether a call is hitl shows on the operation's own row, not here.
  const tone = (tag) => (tag === "model" ? "accent" : tag === "destructive" ? "danger" : "");
  const row = (tag, main, sub, more) => h("li", {}, kindTag(tagWord(tag), tone(tag)), h("div", { class: "grow" }, h("span", {}, main), sub && h("span", { class: "sub" }, sub), more));
  const rows = [
    ...a.hosts.map((x) => row("host", `Reach ${reachText(x)}`)),
    a.model && row("model", "Use a model", [a.model.tier ? `${titleCase(a.model.tier)} tier` : a.model.model, a.model.images && "with images", "asked on first use"].filter(Boolean).join(", ")),
    // Its pill says what the calls do, from the tool you have: the strongest of read, write and destructive; use until you have it.
    // How many of its calls, not their names in a row; each one a line in the fold under the count, with its kind.
    ...a.tools.map((x) => (x.optional ? row(x.effect ?? "use", ["Works with ", toolRef(x.id, names)], `Optional: ${opCount(x.operations)}`, opsFold(x)) : row(x.effect ?? "use", ["Use ", toolRef(x.id, names)], opCount(x.operations), opsFold(x)))),
    ...a.secrets.map((x) => row("secret", x)),
    ...a.config.map((x) => row("setting", x)),
  ].filter(Boolean);
  return rows.length ? rows : [h("li", {}, h("span", { class: "dot ok" }), h("span", { class: "grow muted" }, "Nothing outside the app is needed."))];
}

/**
 * Its code, before it's installed: the code browser, read-only. `code`: where its files are (the
 * staged file's, or one of the Official Tools'); `at`: a file and line to show. Its head is
 * "Source code", its version's chip and the tool's name: no "read-only" (#672), as the sheet has no way to edit.
 * A held change's files open in it too: then `p` is null, and `src` (the code browser's source), `tile`,
 * `title` and `sub` say what it shows.
 */
async function sourceSheet(p, { code = p && `/bundles/${enc(p.token)}/code`, at, src, tile, title, sub } = {}) {
  // The sheet opens with its first file in (a moment at most), not a skeleton that then grows.
  const browser = codeBrowser(src ?? { list: () => api(code), file: (path) => api(`${code}?path=${enc(path)}`) }, { at });
  await Promise.race([browser.ready, new Promise((r) => setTimeout(r, 800))]);
  const shown = modal(
    (close) => [
      h("div", { class: "row sheet-head" }, tile ?? bundleTile(p, 44), h("div", { class: "grow col" }, h("div", { class: "sheet-title" }, title ?? ["Source code ", verChip(p.version)]), h("div", { class: "small faint" }, sub ?? p.name))),
      browser,
      sheetActions(h("button", { onclick: () => close() }, "Done")),
    ],
    { width: 1100, cls: "wide-sheet" },
  );
  // Show at a line: the line is highlighted already; now that the sheet is open, bring it into view.
  if (at?.line) requestAnimationFrame(() => browser.querySelector(".code-line.hl")?.scrollIntoView({ block: "center" }));
  return shown;
}

/**
 * What an app needs first, named as connections are: "the ◎ GitHub connection", "the ◎ GitHub and ◎ Todoist
 * connections", an app by its name. `ref`: how one is drawn (a glyph and name, or a link around them).
 */
function needsWords(ids, cards, ref) {
  const conn = (id) => cards.find((t) => t.id === id)?.kind === "connection";
  const conns = ids.filter(conn);
  const parts = ids.filter((id) => !conn(id)).map((id) => h("span", {}, ref(id)));
  if (conns.length === 1) parts.push(h("span", {}, "the ", ref(conns[0]), " connection"));
  if (conns.length > 1) parts.push(h("span", {}, "the ", ...refList(conns.map(ref), ""), " connections"));
  return parts;
}

/** Which of what an app needs its button installs: the first the words name (apps, then connections) on the shelf. */
const firstNeeded = (ids, cards) => {
  const on = ids.filter((id) => cards.some((t) => t.id === id));
  const conn = (id) => cards.find((t) => t.id === id)?.kind === "connection";
  return on.find((id) => !conn(id)) ?? on[0] ?? null;
};

/**
 * "Go to ◎ GitHub connection": the page in Official Apps of the first one an app needs, where the owner reads it and
 * installs it (the owner: it takes you there and installs nothing). From Get started (`guide`), that page keeps the way
 * back. `close`: the sheet it's in, closed as it goes.
 */
function goToNeeded(id, cards, { guide = false, cls = "sm", describedBy = null, close = null } = {}) {
  const card = cards.find((t) => t.id === id);
  const conn = card?.kind === "connection";
  return h(
    "a",
    {
      class: `btn ${cls} install-first-btn`,
      href: `#/new/tools/${enc(id)}${guide ? `?guide=${GET_STARTED}` : ""}`,
      "aria-label": `Go to ${card?.name ?? id}${conn ? " connection" : ""}`,
      ...(describedBy ? { "aria-describedby": describedBy } : {}),
      ...(close ? { onclick: () => close() } : {}),
    },
    "Go to ",
    named(toolRef(id, { shelf: cards }, { size: 16 }), conn),
  );
}

/** "◎ GitHub connection": the word after the name in the name's own run, so it sits a word space on (no gap of the button's). */
function named(ref, conn) {
  if (conn) ref.lastElementChild?.append(" connection");
  return ref;
}

/**
 * The tools something needs that the owner doesn't have, each linked to its page in Official Tools, and that they go
 * first. `subject`: what needs them when it isn't named above (an update's "v2"). Without one, as on the sheet or the
 * page that already names the app (the owner, #642): "Needs the ◎ GitHub connection.", as its card says it, with a button that
 * installs it, as the card's does. `cls`: its box (a notice of its own by default, or a line inside another, as an
 * update's band has it). `behind`: those of them the owner has at an older version (an update's): when that's all of
 * them, they update first ("Needs the update of ◎ GitHub first.", each linked to its page by `behindAs`), or, when their
 * updates are on their way (`updating`), it waits for them: no Update until they're live.
 */
function firstNotice(ids, close, { subject = null, cls = "notice warn install-first", guide = false, cards: known = null, behind = [], behindAs = {}, updating = [] } = {}) {
  // Drawn at once with the Official Apps known (`cards`, else the last list this page read), so it takes its place in the
  // first paint. With none known yet, its place is kept but nothing shows until they answer, so a connection reads as one
  // ("the ◎ GitHub connection"), not as its id; only when they don't answer at all does it show with the ids.
  const box = h("div", { class: cls });
  const said = (cards) => {
    const on = (id) => cards.find((x) => x.id === id);
    // From Get started (`guide`), the page it links to keeps the way back there.
    const href = (id) => (on(id) ? `#/new/tools/${enc(id)}${guide ? `?guide=${GET_STARTED}` : ""}` : null);
    const link = (id, words) => (href(id) ? h("a", { href: href(id), onclick: () => close?.() }, words) : words);
    // The tool named inline as everywhere else (glyph + name), from its card: "the [GitHub] connection".
    const named = (id, linked) => {
      const c = on(id);
      if (!c) return h("span", { class: "mono" }, id);
      const ref = toolRef(id, { shelf: cards });
      const words = c.kind === "connection" ? ["the ", linked ? link(id, ref) : ref, " connection"] : [linked ? link(id, ref) : ref];
      return h("span", {}, ...words);
    };
    const one = ids.length === 1;
    const ref = (id) => (on(id) ? toolRef(id, { shelf: cards }) : h("span", { class: "mono" }, id));
    // An update's dependency by glyph and name, a connection as one: "the ◎ Telegram connection".
    const upd = (id, inner = ref(id)) => (on(id)?.kind === "connection" ? h("span", {}, "the ", inner, " connection") : inner);
    if (ids.every((id) => updating.includes(id))) return put(box, h("span", { class: "grow" }, "Waits for the update of ", refList(ids.map((id) => upd(id))), "."));
    if (ids.every((id) => behind.includes(id))) return put(box, h("span", { class: "grow" }, "Needs the update of ", refList(ids.map((id) => upd(id, h("a", { href: `#/c/${enc(behindAs[id] ?? id)}`, onclick: () => close?.() }, ref(id))))), " first."));
    if (!subject) {
      // "Needs the ◎ GitHub connection.", each with its glyph, as the card says it: the page's or the sheet's primary
      // installs it (goToNeeded), so the name isn't a link besides.
      const named = (id) => (on(id) ? toolRef(id, { shelf: cards }) : h("span", { class: "mono" }, id));
      return put(box, h("span", { class: "grow" }, "Needs ", ...refList(needsWords(ids, cards, named), ".")));
    }
    put(box, h("span", { class: "grow" }, subject, " depends on ", refList(ids.map((id) => named(id, !one)), ","), " so ", one ? link(ids[0], "install it first") : "install them first", "."));
  };
  const first = known ?? shelfSeen;
  said(first ?? []);
  if (!first) box.style.visibility = "hidden";
  if (!known)
    api("/hub").then(
      (r) => ((shelfSeen = r.tools ?? []), said(shelfSeen), (box.style.visibility = "")),
      () => (box.style.visibility = ""),
    );
  return box;
}
/** The last Official Apps list a needs-first line read, for the next one's first paint. */
let shelfSeen = null;

/** Get started, the tool whose way in waits for an install (its progress moves on once the tool is live). */
const GET_STARTED = "get-started";

/**
 * The way back to Get started (#679, 679-return): its icon and name, and Back to Get started. Over Official Apps when
 * Get started led there, and over an install's ready page that came from it.
 */
/**
 * Installs from Get started's ready way in that this page looks at for going live, by build: `save` takes Get started past
 * its door (once), `saved` is that call once made. The build's page saves as soon as it shows the app ready, and Back to
 * Get started waits for the call, so Get started never opens at its door after the app went live.
 */
const pastDoor = new Map();
/** The build's page saw the install go live: take Get started past its door now (null when it isn't such an install). */
const wentLive = (buildId) => pastDoor.get(buildId)?.save() ?? null;

/** `buildId`: the build page's install, whose going live Back waits to have saved (up to 3 s). */
const guideStrip = (gs, buildId) =>
  h(
    "div",
    { class: "guide-strip", role: "region", "aria-label": "Get started" },
    appIcon(gs, { size: 28 }),
    // bare-name: the strip's label beside Get started's own icon.
    h("b", {}, "Get started"),
    h("span", { class: "grow" }),
    h(
      "a",
      {
        class: "btn primary sm",
        href: `#/app/${GET_STARTED}`,
        onclick: (e) => {
          const saving = buildId && pastDoor.get(buildId)?.saved();
          if (!saving) return;
          e.preventDefault();
          Promise.race([saving, new Promise((r) => setTimeout(r, 3000))]).then(() => go(`#/app/${GET_STARTED}`));
        },
      },
      "Back to ",
      capRef(gs, GET_STARTED, { size: 16 }),
      " ›",
    ),
  );

/**
 * R3 the install sheet. `from`: the line under the title ("From a file · plant-log.hewn.zip"). `open`: Get started's
 * way in, with Install waiting meanwhile: its build's page then shows it ready (or still going) under a strip back to
 * Get started (#679, 679-return), and Open there opens it as from Home; else its build's page. `stay`: Install waits the same, and the sheet resolves with the live build in place of
 * going anywhere (Get started's install in place stays on Get started); one that doesn't go live goes to its build's
 * page, and resolves null.
 * `guide`: opened from Get started (`stay`'s callers there): a build's page it goes to leads back to Get started, as
 * `open`'s does.
 */
async function installSheet(p, opts = {}) {
  const { from, open = false, stay = false, guide = false } = opts;
  const names = await toolNames(p.asks.tools.map((x) => x.id));
  let installed = false;
  let checking = false;
  return modal(
    (close, dlg) => {
      const name = h("input", { type: "text", value: p.suggestedName, "aria-label": "Name", maxLength: 60 });
      // Unticked until the owner ticks it: a tool starts with their own data (hewn #664).
      const sample = h("input", { type: "checkbox", checked: false });
      // The schedules one of the Official Tools suggests: a switch each, on until the owner turns it off.
      // Each runs in Hewn's time zone, named on its row by its city ("Daily at 6:00 PM (Stockholm time)"); an hourly
      // one runs in every zone alike.
      const zone = settings?.timeZone ?? browserZone();
      const city = zone && zone.includes("/") && !zone.startsWith("Etc/") ? zone.split("/").at(-1).replaceAll("_", " ") : "";
      // A zone with no city (UTC) by its name in words, never its id.
      const inZone = (cadence) => (!zone || /^hourly/.test(cadence) ? "" : city ? ` (${city} time)` : ` (${zoneWords(zone)})`);
      const suggested = (p.schedules ?? []).map((x) => ({ ...x, on: h("input", { type: "checkbox", class: "switch", checked: true, "aria-label": `${opWords(x.operation)}, ${cadenceText(x.cadence)}` }) }));
      const status = h("div", { class: "small error" });
      // A tool it calls that you don't have: installed first, so Install waits.
      // Only a tool it needs holds Install; one it works with (optional) doesn't.
      const missing = p.asks.tools.filter((x) => !x.installed && !x.optional).map((x) => x.id);
      // While one it needs is missing, the primary goes to that one's page (the first named): nothing greyed, one action.
      const first = missing.length > 0 ? firstNeeded(missing, names.shelf ?? []) : null;
      const install = first
        ? goToNeeded(first, names.shelf, { guide, cls: "primary", close: () => close() })
        : h("button", { class: "primary", disabled: missing.length > 0 }, btnGlyph("install"), h("span", {}, "Install"));
      if (!first) install.addEventListener("click", async () => {
        if (!name.value.trim()) return name.focus();
        const waited = buttonWaits(install, "Installing…");
        const goOn = goAfter({ ignoreQuery: true });
        status.textContent = "";
        try {
          const b = await api(`/bundles/${enc(p.token)}/install`, { method: "POST", body: { name: name.value.trim(), sample: sample.checked, schedules: suggested.filter((x) => x.on.checked).map((x) => x.operation) } });
          installed = true;
          // Every install but one in place opens its build's page at once (B5), Get started's too: a tool that
          // goes live by its ready way in still takes Get started on past its door, looked for while the page shows.
          // One of the three apps Get started offers becomes the app its steps are about (ready-<id>).
          if (!stay) {
            if (open) {
              // Get started goes past its door only while the owner is still on the path this install started on: one who
              // went back and picked another since stays there (save_progress sets the path and the screen).
              const gs = (operation, input = {}) => api(`/capabilities/${GET_STARTED}/invoke`, { method: "POST", body: { operation, operationVersion: 1, input } });
              const startedOn = gs("get_progress").then((r) => r.result?.path ?? null, () => undefined);
              let saved = null;
              const save = () =>
                (saved ??= (async () => {
                  const at = await startedOn;
                  const now = at === undefined ? undefined : await gs("get_progress").then((r) => r.result?.path ?? null, () => undefined);
                  if (now !== undefined && now !== at) return;
                  await gs("save_progress", { path: "ready", screen: "agent", done: [`ready-${p.id}`] });
                })().catch(() => {}));
              pastDoor.set(b.buildId, { save, saved: () => saved });
              settled(() => api(`/builds/${enc(b.buildId)}`), READY_WAIT_MS, { every: 1000 }).then((done) => (done?.status === "promoted" ? save() : pastDoor.delete(b.buildId)));
            }
            waited(false);
            close(null);
            return goOn(`#/b/${enc(b.buildId)}${open || guide ? `?guide=${GET_STARTED}` : ""}`);
          }
          // An install in place: Install waits, and what comes next happens only if the sheet is still open and the
          // owner is still on the page where they pressed Install.
          let here = false;
          const stayed = routeAgain({ once: true, ignoreQuery: true, draw: () => (here = true) });
          const done = await settled(() => api(`/builds/${enc(b.buildId)}`), OPEN_WAIT_MS);
          const sheetOpen = dlg.open;
          stayed();
          waited(false);
          const next = afterWait(done, { sheetOpen, stillHere: here });
          // The live build, for its next sheet.
          if (next === "tool") return close(done);
          if (sheetOpen) close(null);
          if (next) go(`#/b/${enc(b.buildId)}${guide ? `?guide=${GET_STARTED}` : ""}`);
        } catch (e) {
          put(status, e.message);
          waited();
          // A live tool has this name: a new name here.
          if (e.status === 409) name.focus();
        }
      });
      const flags = (p.summary?.findings ?? []).filter((f) => f.kind === "warn");
      // Hewn's own reading ships with one of the Official Tools; Run a scan has your builder read it too, as it does
      // a file or a link nobody read (code is read only when you ask).
      const check = (p.summaryBy === "hewn" || !p.summary) && h("button", { class: "link sm", onclick: () => ((checking = true), close()) }, "Run a scan");
      return [
        installHead(p, from),
        h("div", { class: "stack-sm" }, h("div", { class: "row between" }, h("div", { class: "eyebrow" }, "Summary"), check), whatItDoes(p, p.summary), !p.summary && p.summaryBy !== "hewn" && settings?.codeReading === "asked" && h("div", { class: "small muted" }, "The code wasn't read, since code is read only when you ask (Settings › AI), so the text above came with the app.")),
        flags.map((f) => h("div", { class: "notice warn" }, h("span", { class: "grow" }, f.title, f.file && [" at ", h("span", { class: "mono faint" }, findingAt(f))]))),
        p.summaryBy === "yours" && unreadNote(p.unread),
        sourceLink(p),
        h("div", {}, h("div", { class: "eyebrow share-eyebrow" }, "Access"), h("ul", { class: "list asks-rows" }, asksRows(p.asks, names))),
        missing.length > 0 && firstNotice(missing, close),
        suggested.length > 0 &&
          h(
            "div",
            { class: "install-schedules" },
            h("div", { class: "eyebrow share-eyebrow" }, "Schedules"),
            // When each runs; the app's own reason under it, behind a Why fold, never joined to the line.
            h("ul", { class: "list" }, suggested.map((x) => h("li", {}, h("div", { class: "grow" }, h("span", {}, opWords(x.operation)), h("span", { class: "sub" }, `${cadenceText(x.cadence)}${inZone(x.cadence)}`), x.why && h("details", { class: "small op-more" }, h("summary", {}, "Why"), h("p", { class: "muted" }, asSentence(x.why)))), x.on))),
          ),
        // The license it comes with (its LICENSE file says the rest).
        // With no license named, a LICENSE file is shown as the authors wrote it, never read for a license.
        h("div", { class: "small faint" }, p.license ? `License: ${licenseWords(p.license)}` : p.licenseFile ? ["License: in the ", h("button", { class: "link", onclick: () => sourceSheet(p, { at: { path: "LICENSE" } }).catch(fail) }, "LICENSE file")] : "No license: all rights reserved by the authors"),
        h("label", { class: "field flush" }, h("span", { class: "label" }, "Name"), name),
        p.sample && h("label", { class: "check" }, sample, " Start with sample data ", h("span", { class: "faint" }, `(${p.sample} example ${p.sample === 1 ? "entry" : "entries"})`)),
        status,
        sheetActions(h("button", { onclick: () => close() }, "Cancel"), install),
      ];
    },
    { width: 520, cls: "install-sheet" },
  ).then(async (live) => {
    if (checking) {
      const read = await readingSheet(p, { from });
      // The same options again, so the sheet after a scan keeps all of them (Get started's way back too).
      if (read && read !== "anyway") return installSheet(read, opts);
      if (read === "anyway") return installSheet(p, opts);
    } else if (installed) return live ?? null;
    // Cancelled: the staged file goes (it would anyway, after a day).
    api(`/bundles/${enc(p.token)}`, { method: "DELETE" }).catch(() => {});
    return null;
  });
}

