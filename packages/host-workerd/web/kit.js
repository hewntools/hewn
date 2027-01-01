// SPDX-License-Identifier: AGPL-3.0-or-later
// Hewn web client toolkit: DOM helpers and the shared pieces every screen uses (icons, dialogs,
// toasts, menus, wallpaper, the loader). Plain DOM, no innerHTML anywhere: capability output is untrusted
// and is only ever inserted as text.

/** Every user-visible product name and command goes through these (the name isn't final). */
export const BRAND = "Hewn";
/** The changelog, on the project's site (About's "What's new ›", and the Inbox's notice after an upgrade, at its version). */
export { CHANGELOG_URL, changelogAt, DOCS_URL, docsAt, REPO_URL } from "./app/links.js";
export const CLI = "hewn";
export { cadenceWords, clockWords, zoneWords } from "./app/zones.js";
export { opWords, runsWhen, scheduleDetail, whenWords } from "./app/schedule-words.js";

/**
 * The server's web-client fingerprint (x-hewn-web). If it changes while this page is open, Hewn was
 * upgraded and this page runs old code against the new server: offer a reload (never forced, hidden tab or not, so
 * nothing typed is lost), and from then on the page's own refreshes stop until the owner reloads: old code polling
 * the new server would keep it awake for a page nobody looks at.
 */
let webBuild;
let outdated = false;
export const isOutdated = () => outdated;
/** What a page's own refresh gets once the page is outdated: an answer that never comes, so its poll stops there. */
const unanswered = new Promise(() => {});
function checkBuild(res) {
  const v = res.headers.get("x-hewn-web");
  if (!v || v === webBuild) return;
  const changed = webBuild !== undefined;
  webBuild = v;
  if (!changed || outdated) return;
  outdated = true;
  // What the title counted (the Inbox's) won't be kept up to date either.
  document.title = BRAND;
  offerReload();
}
/** "Hewn was updated", with Reload: once per page, when it's found outdated or something it can't do then is asked of it. */
let reloadOffered = false;
export const offerReload = () => reloadOffered || ((reloadOffered = true), toast(`${BRAND} was updated`, { dot: "warn", ms: Infinity, action: ["Reload", () => location.reload()] }));

/**
 * Held: the page's own refreshes wait, as in a hidden tab, until resumed (an untouched Home that stopped asking,
 * home.js), or until the owner asks Hewn for something themself (api): the page is in use then. They go then, so
 * nothing has to start them again. `onResume`: told once, when they go.
 */
let held = null;
export const holdRefreshes = (onResume) => {
  if (held) return;
  let resolve;
  held = { promise: new Promise((r) => (resolve = r)), resolve, onResume };
};
export const resumeRefreshes = () => {
  const was = held;
  held = null;
  was?.resolve();
  was?.onResume?.();
};
export const refreshesHeld = () => !!held;

/**
 * The tab's or the browser's storage (sessionStorage, localStorage) that never throws. With site storage turned off,
 * or full, a value is kept in the page instead, for this page load only.
 */
const guardedStore = (name) => {
  const kept = new Map();
  const area = () => window[name];
  return {
    get: (key) => {
      if (kept.has(key)) return kept.get(key);
      try {
        return area().getItem(key);
      } catch {
        return null;
      }
    },
    set: (key, value) => {
      try {
        area().setItem(key, String(value));
        kept.delete(key);
      } catch {
        kept.set(key, String(value));
        // A full store keeps no older value either, so a reload doesn't bring that back.
        try {
          area().removeItem(key);
        } catch {
          // Storage turned off: nothing stored there.
        }
      }
    },
    remove: (key) => {
      kept.delete(key);
      try {
        area().removeItem(key);
      } catch {
        // Nothing stored there to remove.
      }
    },
  };
};
/** sessionStorage that never throws (see guardedStore). */
export const sessionStore = guardedStore("sessionStorage");
/** localStorage that never throws (see guardedStore). */
export const localStore = guardedStore("localStorage");

/** Resolves when the tab is shown (at once if it is). */
export const shown = () =>
  !document.hidden
    ? Promise.resolve()
    : new Promise((resolve) => {
        const on = () => !document.hidden && (document.removeEventListener("visibilitychange", on), resolve());
        document.addEventListener("visibilitychange", on);
      });

/**
 * `refresh`: the page's own refresh (a poll, Home's widgets), not something the owner did. It waits while the tab is
 * hidden, so a forgotten tab makes no requests (and catches up when shown), and Hewn's idle clock ignores it, so an
 * open page doesn't keep Hewn awake; it waits while refreshes are held too (holdRefreshes). Once Hewn was updated under
 * the page, a refresh never goes (see checkBuild).
 */
export async function api(path, { method = "GET", body, refresh = false, timeout = 0 } = {}) {
  if (refresh) await shown();
  while (refresh && held) await held.promise;
  if (!refresh && held) resumeRefreshes();
  if (refresh && outdated) return unanswered;
  // `timeout` (ms): an answer that doesn't come by then is given up on, its body too (see caps).
  const stop = timeout ? new AbortController() : null;
  const timer = stop && setTimeout(() => stop.abort(), timeout);
  try {
    const res = await fetch(`/api${path}`, {
      method,
      signal: stop?.signal,
      headers: { "x-hewn-ui": "1", ...(refresh ? { "x-hewn-refresh": "1" } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    checkBuild(res);
    const data = await res.json().catch((e) => {
      if (stop?.signal.aborted) throw e;
      return {};
    });
    if (!res.ok) throw Object.assign(new Error(data.message || data.error || res.statusText), { data, status: res.status });
    return data;
  } catch (e) {
    if (stop?.signal.aborted) throw Object.assign(new Error("No answer came in time: try again."), { status: 0, timedOut: true });
    throw e;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Server-sent events over a POST (EventSource is GET-only). Calls onEvent(name, data) per event; `signal` stops it. */
export async function postStream(path, onEvent, body, signal) {
  const res = await fetch(`/api${path}`, {
    method: "POST",
    signal,
    headers: { "x-hewn-ui": "1", accept: "text/event-stream", ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  checkBuild(res);
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.message || data.error || res.statusText);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n\n")) !== -1) {
      const chunk = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const name = /^event: (.*)$/m.exec(chunk)?.[1];
      const data = /^data: (.*)$/m.exec(chunk)?.[1];
      if (name) onEvent(name, data ? JSON.parse(data) : null);
    }
  }
}

/**
 * h("div", { class: "x", onclick, style: { "--hue": 30 } }, "text", child): children are text or
 * nodes, never HTML. Styles go through CSSOM (the CSP allows no inline style attributes).
 */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  return fill(el, props, children);
}

/** A version still to come of app `c`: past every one it has (`labels` lists them all). */
const yetToCome = (c, n) => Number(n) > Math.max(...Object.keys(c.labels).map(Number));

/**
 * #672, #731 The number version `n` of app `c` shows: for an installed app, the list's (`labels`): the number it came
 * with ("4"), or a fork's own once the owner changed it ("1", "2"; the owner's ruling, "Forked", no minor numbers). A
 * version still to come is the next change of the live one (`next`). Any other app's, or one before it was installed:
 * its own number.
 */
export function verOf(c, n) {
  const labels = c?.labels;
  if (!labels || !Number.isFinite(Number(n))) return n;
  if (labels[n]) return labels[n];
  return yetToCome(c, n) && c.next ? String(Number(c.next) + Number(n) - Math.max(...Object.keys(labels).map(Number)) - 1) : n;
}

/** #731 Whether version `n` of app `c` is a fork's: one the list marks (`forks`), or one still to come of an installed app. */
export function forkOf(c, n) {
  if (!c?.labels || !Number.isFinite(Number(n))) return false;
  if (c.labels[n]) return (c.forks ?? []).includes(Number(n));
  return yetToCome(c, n) && !!c.next;
}

/** #731 The "Forked" tag of an installed app the owner changed: a plain pill, not a version, right after its chip. */
export const forkedPill = () => h("span", { class: "pill" }, "Forked");

/**
 * #672 A version, one look everywhere: "v3" in an outline chip, inline after a word with no dot between. `live`: the
 * version in use, green with a square dot (and "live" for a screen reader, as the dot says it to the eye). `of`: the
 * tool, for the number it shows (verOf).
 */
export const verChip = (n, { live = false, of = null } = {}) => h("span", { class: live ? "pill ver live with-dot" : "pill ver" }, live && h("span", { class: "ver-said" }, "live "), `v${of ? verOf(of, n) : n}`);

const SVG = "http://www.w3.org/2000/svg";
export function svg(tag, attrs = {}, ...children) {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) el.setAttribute(k, String(v));
  for (const c of children.flat(Infinity)) if (c) el.append(c);
  return el;
}

function fill(el, props, children) {
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k === "style") for (const [p, x] of Object.entries(v)) x !== undefined && x !== null && el.style.setProperty(p, String(x));
    else if (k in el && k !== "list" && k !== "form") el[k] = v;
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children.flat(Infinity)) {
    if (c === undefined || c === null || c === false || c === "") continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

/** The command that signs Claude Code in for this Hewn, as Hewn made it (none hosted): asked of Hewn once per page. */
let signInCommand;
const madeCommand = () => (signInCommand ??= api("/tools/sign-in-command").then((r) => r.command ?? null, () => ((signInCommand = undefined), null)));
/**
 * Words that end with the command Hewn made to sign Claude Code in (after ": ", or on a line of its own under a line that
 * ends with ":"): the words, then that command to copy. Only Hewn's own command, matched whole, gets the block: a command
 * is never taken out of the words themselves (they may come from a build's log). Words on several lines show a line each.
 */
export const withCommand = (text) => {
  // Hewn's own words put the fact and what to do on lines of their own ("The Claude Code keychain is damaged.\nRun this…:\n<command>"): a line each.
  const lines = String(text).split("\n");
  const el = lines.length > 1 ? h("span", { class: "stack-sm grow" }, ...lines.map((l) => h("span", {}, l))) : h("span", {}, text);
  madeCommand().then((command) => {
    if (!command) return;
    if (lines.length > 1 && lines.at(-1) === command && lines.at(-2)?.endsWith(":")) {
      // The block holds the command: the line above it keeps where to run it (from a phone, it isn't here).
      el.replaceChildren(...lines.slice(0, -1).map((l) => h("span", {}, l)), commandBlock(command));
      return;
    }
    if (!text.endsWith(`: ${command}`)) return;
    el.className = "stack-sm grow";
    el.replaceChildren(h("span", {}, text.slice(0, -command.length - 1)), commandBlock(command));
  });
  return el;
};
/** Text that ends a sentence, with one full stop: an error that brings its own isn't given a second ("No intake in this step."). */
export const oneStop = (text) => (/[.!?…]$/.test(String(text).trim()) ? String(text).trim() : `${String(text).trim()}.`);

/** "operation_failed: fetch_tonight@1 failed: NOAA is unreachable" → "NOAA is unreachable": the tool's own words, without the call's prefixes. */
export const runFailure = (outcome, operation = "") => {
  const said = String(outcome ?? "").replace(/^\w+: /, "");
  // Any call's prefix too: a widget's error names its operation (widget_notes@1), not the widget.
  return (operation ? said.replace(new RegExp(`^${operation.split("@")[0]}(@\\d+)? failed: `), "") : said).replace(/^[\w-]+@\d+ failed: /, "");
};

/**
 * A failure line as it is, with why under it behind a quiet fold, as an operation's description folds (the owner's
 * "yes folded", 2026-12-27). No why, the line alone.
 */
export const failFold = (line, why, cls = "") =>
  h("div", { class: "fail-fold" }, h("span", { class: cls }, line), why && h("details", { class: "small op-more" }, h("summary", {}, "Why"), h("p", { class: "muted" }, why)));

export const errorBox = (e) => h("div", { class: "notice danger" }, withCommand(e.message || String(e)));
export const ago = (iso) => {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  const d = Math.round(s / 86400);
  return d === 1 ? "yesterday" : `${d} days ago`;
};
export const clock = (iso) => {
  // Two-digit hours on a 24-hour clock ("07:05"), as they come on a 12-hour one ("7:05 AM"), as zones.js's clockStyle.
  const cycle = new Intl.DateTimeFormat([], { hour: "numeric" }).resolvedOptions().hourCycle;
  return new Date(iso).toLocaleTimeString([], { hour: cycle === "h23" || cycle === "h24" ? "2-digit" : "numeric", minute: "2-digit" });
};
/** A day's heading: Today, Yesterday, or its weekday and date. */
export const dayLabel = (iso) => {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date(Date.now() - 86400000);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
};
export const enc = encodeURIComponent;
/** A sentence's end: . ! or ? before a space or the end, but not the dot of e.g., i.e., etc., vs., cf. or incl. */
const FIRST_SENTENCE = /^[\s\S]+?(?<!\b(?:e\.g|i\.e|etc|vs|cf|incl))[.!?](?=\s|$)/i;
/** A description's first sentence (cut at 200 characters), and the rest. */
/** A description's first sentence, whole: never cut short (the install sheet's Operations fold wraps it). */
export const firstSentence = (d) => {
  const t = (d ?? "").trim();
  return FIRST_SENTENCE.exec(t)?.[0] ?? t;
};
export const summaryOf = (d) => {
  const t = (d ?? "").trim();
  const first = FIRST_SENTENCE.exec(t)?.[0] ?? t;
  return first.length > 200 ? `${first.slice(0, 199).replace(/\s+\S*$/, "")}…` : first;
};
export const restOf = (d) => {
  const t = (d ?? "").trim();
  const first = FIRST_SENTENCE.exec(t)?.[0] ?? t;
  return first.length > 200 ? t : t.slice(first.length).trim();
};
/**
 * An operation's description where the owner reads it (Info, a connection's page, Official Apps): written for
 * agents too, so it can run long (defaults, units, paging). Its first sentence, and the rest behind a fold. `attrs`
 * go on both texts (Official Apps marks them data-bare-name: a maker's words may name an app). `name`, the operation's,
 * tells a screen reader whose description each fold opens.
 */
export const opDescription = (d, name, attrs = {}) =>
  (d ?? "").trim() && [
    h("span", { class: "sub op-first", ...attrs }, withCode(summaryOf(d))),
    restOf(d) && h("details", { class: "small op-more" }, h("summary", { "aria-label": `Full description of ${name}` }, "Full description"), h("p", { class: "muted pre-line", ...attrs }, withCode(restOf(d)))),
  ];
/** A description's `name` in backticks drawn as code, as agents read it: the text in between as written. */
export const withCode = (text) => text.split(/`([^`\n]+)`/).map((part, i) => (i % 2 ? h("code", {}, part) : part));
/** ["A", "B", "C"] → "A, B and C". */
export const andList = (xs) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
/** A field's value in words: a list's items, an object as JSON. */
const valueWords = (v) => (Array.isArray(v) ? v.map((x) => (x && typeof x === "object" ? JSON.stringify(x) : x)).join(", ") : v && typeof v === "object" ? JSON.stringify(v) : v);
/** An operation's input in words: "place: Kiruna, days: 3". Empty fields are left out ("" for none). */
export const inputWords = (input) =>
  input && typeof input === "object"
    ? Object.entries(input)
        .filter(([, v]) => v !== null && v !== undefined && v !== "")
        .map(([k, v]) => `${k}: ${valueWords(v)}`)
        .join(", ")
    : "";
/**
 * What a call sends, every field of it, for the owner to allow or stop: "id: 42, note: empty" (a field sent empty, or
 * with no value, says "empty"). "" when it sends none.
 */
export const sentWords = (input) =>
  input && typeof input === "object"
    ? Object.entries(input)
        .map(([k, v]) => `${k}: ${v === null || v === undefined || v === "" || (Array.isArray(v) && !v.length) ? "empty" : valueWords(v)}`)
        .join(", ")
    : "";

export const skeleton = (...widths) =>
  h("div", { class: "stack", "aria-busy": "true", "aria-label": "Loading" }, (widths.length ? widths : ["40%", "70%", "55%"]).map((w) => h("span", { class: "skeleton", style: { width: w, height: "18px" } })));
export const empty = (title, text) => h("div", { class: "empty" }, h("strong", {}, title), text && h("span", {}, text));

// ---------- a model's text as light Markdown ----------

/**
 * A model's text (the intake's replies) as light Markdown, built as nodes (never parsed as HTML):
 * paragraphs (a single newline stays a line break), "- " and "1." lists, ``` code blocks, `code`,
 * **bold**, *italic*, # headings (a bold line) and http(s) links. Anything else stays as written.
 */
export function markdown(text) {
  const out = [];
  let para = [];
  let list = null;
  const endPara = () => para.length && (out.push(h("p", {}, inline(para.join("\n")))), (para = []));
  const endList = () => list && (out.push(list.el), (list = null));
  const lines = String(text ?? "").replace(/\r\n?/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      endPara();
      endList();
      const code = [];
      while (++i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i]);
      out.push(h("pre", {}, h("code", {}, code.join("\n"))));
      continue;
    }
    const item = /^(\s*)(?:[-*•]|(\d{1,3})[.)])\s+(.*)$/.exec(line);
    if (item) {
      endPara();
      const [, indent, num, body] = item;
      const tag = num ? "ol" : "ul";
      // Indented under an item: a list inside that item (one level deep).
      if (indent && list) {
        const li = list.el.lastChild;
        let sub = li.lastChild;
        if (sub?.tagName !== tag.toUpperCase()) li.append((sub = h(tag)));
        sub.append(h("li", {}, inline(body)));
        continue;
      }
      if (list?.tag !== tag) (endList(), (list = { tag, el: h(tag, num && num !== "1" ? { start: num } : {}) }));
      list.el.append(h("li", {}, inline(body)));
      continue;
    }
    // A blank line ends a paragraph; between items it keeps one list.
    if (!line.trim()) {
      endPara();
      continue;
    }
    // An indented line goes on with the item above it.
    if (list && /^\s+\S/.test(line)) {
      list.el.lastChild.append("\n", ...inline(line.trim()));
      continue;
    }
    endList();
    const head = /^#{1,6}\s+(.*)$/.exec(line);
    if (head) (endPara(), out.push(h("p", {}, h("strong", {}, inline(head[1])))));
    else para.push(line);
  }
  endPara();
  endList();
  return out;
}
// `code`, **bold** (code inside it whole), *italic* (not _italic_: ids have underscores) and
// [label](url) (a url may hold one level of brackets: Wikipedia's "Foo_(bar)").
const INLINE = /`([^`\n]+)`|\*\*((?:`[^`\n]+`|[^`\n])+?)\*\*|\*(\S(?:[^*\n]*\S)?)\*|\[([^\]\n]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/g;
function inline(text) {
  const out = [];
  let at = 0;
  for (const m of text.matchAll(INLINE)) {
    const [all, code, bold, em, label, href] = m;
    out.push(text.slice(at, m.index));
    if (code !== undefined) out.push(h("code", {}, code));
    else if (bold !== undefined) out.push(h("strong", {}, inline(bold)));
    else if (em !== undefined) out.push(h("em", {}, inline(em)));
    // Only web links: anything else (a relative path, javascript:) stays its label.
    else out.push(/^https?:\/\//i.test(href) ? h("a", { href, target: "_blank", rel: "noopener noreferrer" }, label) : label);
    at = m.index + all.length;
  }
  out.push(text.slice(at));
  return out;
}

// ---------- agents and actors ----------

const AGENT_LABELS = { "claude-code": "Claude Code", codex: "Codex", opencode: "OpenCode", claude: "Claude", agent: "the asking agent", "mcp-client": "MCP client", hewn: "Hewn" };
/** Agents' own names (from the Agents API), for activity and cards. */
export const rememberAgents = (list) => list.forEach((a) => a.name && (AGENT_LABELS[a.id] = a.name));
/**
 * Schedules' cadences in words by id, so what one ran reads "A schedule (daily at 9:30 AM)", not its id (#653). The
 * caller gives the words (cadenceWords): kit.js imports nothing.
 */
const SCHEDULES = {};
export const rememberSchedules = (list, words) => list.forEach((s) => s.id && (SCHEDULES[s.id] = words(s.cadence)));
/** Human name for an actor id: agents by label; the owner (web, CLI, an opened app) is "You". */
export function actorLabel(id, caps) {
  if (!id) return "";
  if (id === "web" || id === "user" || id.startsWith("ui:")) return "You";
  if (id.startsWith("capability:")) return caps?.get(id.slice(11))?.name ?? id.slice(11);
  if (id.startsWith("schedule:")) return SCHEDULES[id.slice(9)] ? `A schedule (${SCHEDULES[id.slice(9)]})` : "A schedule";
  if (id.startsWith("widget:")) return "A widget";
  return AGENT_LABELS[id] ?? id;
}
/**
 * Where a call waiting for the owner came from (ABI 2.9 hitl), as its sheet, Inbox row, banner and Activity say it. An
 * agent asks itself: `agent` is its name (`name`, when the caller has it: the Inbox's own words). Anything else is no
 * actor, so the call is the subject and `from` says where it came from: a page by its app, with the app's glyph, the
 * owner's own Run as an app they ran, a schedule by its app and when it runs. `text` says the same in plain words.
 * `c`: the call's agentId, and its schedule when one ran it. `words`: a cadence in words (cadenceWords), given by the caller
 * as for rememberSchedules, so the page's first modules don't load zones.js.
 */
export function callerOf(c, caps, { size = 14, name: agentName, words = String } = {}) {
  const id = c.agentId ?? "";
  const app = (cid) => caps?.get(cid) ?? { id: cid, name: cid };
  if (id.startsWith("ui:")) {
    const a = app(id.slice(3));
    return { from: ["from the ", capRef(a, a.id, { size }), " page"], text: `from the ${a.name} page` };
  }
  if (id === "web" || id === "user") return { from: ["from an app you ran"], text: "from an app you ran" };
  if (id.startsWith("schedule:")) {
    if (!c.schedule) return { from: ["from a schedule"], text: "from a schedule" };
    const a = app(c.schedule.capabilityId);
    const when = words(c.schedule.cadence);
    return { from: ["from a schedule of ", capRef(a, a.id, { size }), ` (${when})`], text: `from a schedule of ${a.name} (${when})` };
  }
  const name = agentName ?? actorLabel(id, caps);
  return { agent: name, text: name };
}
/**
 * Whether a connection signs in for every secret it has (Accounts' rows): then "expired" is a sign-in that ran out,
 * Expired. One that signs in for some only (the GitHub secret (Post), ABI 2.9 `signIn`) has a pasted secret, and
 * the service refusing that is Refused. `secrets`: Accounts' list, each with `signIn` when its sign-in fills it.
 */
export const signsIn = (secrets = []) => secrets.length > 0 && secrets.every((s) => s.signIn);
/** A builder by name: the CLIs Hewn runs ("claude" is Claude Code, not the claude.ai agent). */
const BUILDERS = { claude: "Claude Code", codex: "Codex", opencode: "OpenCode" };
export const builderLabel = (b) => (b === "agent" ? "your agent" : BUILDERS[b] ?? AGENT_LABELS[b] ?? b);

// ---------- capabilities and their icons ----------

let capCache = null;
/**
 * How long the tools list may take. Every page draw waits on the cached list, so one request that never answers
 * (lost on the way) would hold up every page until a reload: given up on, the cache is dropped, and the next draw
 * asks again.
 */
export const CAPS_TIMEOUT_MS = 20_000;
/** id → capability summary (Home data), shared by cap-refs across screens. `poll`: a page's own refresh (see api). */
export async function caps(refresh = false, { poll = false } = {}) {
  // A poll fills the cache only once it's answered: an outdated page's never is (see api), and the owner's own
  // requests mustn't wait on it.
  if (poll) {
    const fresh = await api("/capabilities", { refresh: true, timeout: CAPS_TIMEOUT_MS }).then((list) => new Map(list.map((c) => [c.id, c])));
    capCache = Promise.resolve(fresh);
    return fresh;
  }
  if (!capCache || refresh) {
    // The deleted apps come with it (a page can't tell one from another app it never had otherwise), never holding it
    // up: slow or failed, the list goes without them for up to a second, and they're filled in as they come. They're
    // read once, and again only after a delete, a restore or a removal for good (invalidateDeleted), not on every refresh.
    const shortly = (p) => Promise.race([p, new Promise((r) => setTimeout(r, 1000))]);
    capCache = Promise.all([api("/capabilities", { timeout: CAPS_TIMEOUT_MS }), shortly(readDeleted(false))]).then(async ([list]) => {
      // Deleted or restored somewhere else (another tab, an agent, the CLI): one live that the deleted list still holds,
      // or one an app needs that is said to be deleted and the list doesn't have. Read them again, briefly waited for.
      const live = list.some((c) => deleted.get(c.id)?.id === c.id);
      const unknown = list.some((c) => (c.notReady?.notInstalled ?? []).some((t) => t.deleted && !deleted.has(t.answeredBy ?? t.id)));
      if (live || unknown) await shortly(readDeleted(true));
      return new Map(list.map((c) => [c.id, c]));
    });
  }
  const mine = capCache;
  try {
    return await mine;
  } catch (e) {
    // Only this request's own: a newer one asked meanwhile stays.
    if (capCache === mine) capCache = null;
    throw e;
  }
}
export const invalidateCaps = () => (capCache = null);
/** The deleted apps as last read: a promise, kept until an app is deleted, restored or removed for good. */
let deletedCache = null;
let deletedGen = 0;
/**
 * The deleted apps, read once and kept (`again`: read anew). An answer to a read made before a newer one, or before an
 * invalidateDeleted, is dropped: it may predate the delete or restore.
 */
const readDeleted = (again) => {
  if (again) (deletedGen += 1), (deletedCache = null);
  const gen = deletedGen;
  return (deletedCache ??= api("/capabilities?archived=1", { timeout: CAPS_TIMEOUT_MS }).then(
    (list) => gen === deletedGen && rememberDeleted(list),
    () => gen === deletedGen && (deletedCache = null),
  ));
};
/** After a delete, a restore or a removal for good: the deleted apps are read again with the next list. */
export const invalidateDeleted = () => ((deletedGen += 1), (deletedCache = null), invalidateCaps());
/** The deleted apps by id, and by the Official tool one installed under another id answers for (`standsFor`), as caps() last read them. */
let deleted = new Map();
const rememberDeleted = (list) => {
  deleted = new Map();
  for (const c of list) {
    if (c.standsFor && !deleted.has(c.standsFor)) deleted.set(c.standsFor, c);
    deleted.set(c.id, c);
  }
};
/** A deleted app, to name and draw one another app needs (#653): its name and glyph, and its own id to restore it. */
export const deletedApp = (id) => deleted.get(id);
export function hueOf(cap) {
  if (Number.isInteger(cap?.hue)) return cap.hue;
  let hash = 0;
  for (const ch of cap?.id ?? "") hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return hash % 360;
}
/** Tile saturation as a multiple of the tile's chroma: the capability's percent / 100, else 1. */
export const satOf = (cap) => (Number.isInteger(cap?.saturation) ? cap.saturation / 100 : 1);
/** A capability's colour for the wallpaper: [hue, saturation]. */
export const tintOf = (cap) => [hueOf(cap), satOf(cap)];
const monogram = (name) =>
  (name ?? "?")
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

let iconVersion = Date.now();
export const bumpIcons = () => (iconVersion = Date.now());
/** Where a capability's icon file is: its own, or (while its first build runs) the build's. */
export const iconUrl = (cap) => cap.iconUrl ?? `/api/capabilities/${enc(cap.id)}/icon?v=${iconVersion}`;

/**
 * A 5×5 glyph drawn as separate pixels with a gap between them (cell 0.8, gap 0.2 of the pitch).
 * cells: [{ x, y }] unit cells; `lit` (optional) dims the rest, for building progress.
 */
export function pixelGlyph(cells, lit = cells.length) {
  return svg(
    "svg",
    // A little margin around the cells: pixels on the edge would otherwise be clipped by the svg's own box.
    { viewBox: "-0.2 -0.2 5.2 5.2", class: "glyph" },
    cells.map((c, i) => svg("rect", { x: c.x, y: c.y, width: 0.8, height: 0.8, rx: 0.08, class: i < lit ? "" : "unlit" })),
  );
}
/** Unit cells from rows like ".##..". */
export const rowCells = (rows) => rows.flatMap((r, y) => [...r].flatMap((c, x) => (c === "#" ? [{ x, y }] : [])));

/** Lit unit cells of a glyph icon, parsed as data: the SVG itself is never inserted. */
const glyphs = new Map();
const glyphsDone = new Map();
export function glyphCells(cap) {
  const key = iconUrl(cap);
  if (!glyphs.has(key)) {
    glyphs.set(
      key,
      fetch(key)
        .then((r) => (r.ok ? r.text() : ""))
        .then((text) => {
          const doc = new DOMParser().parseFromString(text, "image/svg+xml");
          const lit = new Map();
          for (const r of doc.querySelectorAll("rect")) {
            const [x, y, w, hh] = ["x", "y", "width", "height"].map((a, i) => Number(r.getAttribute(a) ?? (i < 2 ? 0 : 1)));
            if (![x, y, w, hh].every(Number.isInteger)) continue;
            for (let i = x; i < x + w; i++) for (let j = y; j < y + hh; j++) if (i >= 0 && i < 5 && j >= 0 && j < 5) lit.set(`${i},${j}`, { x: i, y: j });
          }
          const cells = [...lit.values()].sort((a, b) => a.y - b.y || a.x - b.x);
          glyphsDone.set(key, cells);
          return cells;
        })
        .catch(() => []),
    );
    // A build's icon can still change: don't keep it.
    if (cap.iconUrl) setTimeout(() => (glyphs.delete(key), glyphsDone.delete(key)), 10_000);
  }
  return glyphs.get(key);
}

/**
 * The app icon: <span class="app-icon" style="--hue:N">. Inside, in order: the owner's image,
 * the capability's glyph (a CSS mask, so it takes the tile's glyph colour), or a monogram. The
 * glyph sits centred at about 56% of the tile, with square pixels (no emoji icons: design pass 2).
 * `progress` (0–1) marks a building capability: the glyph lights up pixel by pixel. An app no version here can draw
 * (a failed first install, an Official App deleted for good, #1015) comes with `icon`, a tile as Official Apps' card has
 * it (its hue, saturation and cells), and is drawn from it, as bundleTile draws a card.
 */
export function appIcon(cap, { size = 64, badge, more, progress, waiting = false, cls = "" } = {}) {
  // `waiting`: building with no measurable progress yet (code being written): the glyph pulses dimly.
  const building = typeof progress === "number";
  const card = !cap?.iconKind && cap?.icon?.glyph?.length ? cap.icon : null;
  const tint = card ? { id: cap.id, hue: card.hue ?? undefined, saturation: card.saturation ?? undefined } : cap;
  const el = h("span", { class: `app-icon ${building ? "building" : ""} ${building && waiting ? "waiting" : ""} ${cls}`.replace(/\s+/g, " ").trim(), style: { "--size": `${size}px`, "--hue": hueOf(tint), "--s": satOf(tint) }, "aria-hidden": "true" });
  if (card) {
    const cells = card.glyph.map(([x, y]) => ({ x, y }));
    el.append(pixelGlyph(cells, building ? Math.round(cells.length * progress) : cells.length));
  } else if (cap?.iconKind === "image") {
    el.append(h("img", { src: iconUrl(cap), alt: "", class: "icon-img" }));
  } else if (cap?.iconKind === "glyph") {
    // Drawn from its cells (so pixels get their gap and can light up one by one while building).
    // Until the cells are known, the file is shown as a CSS mask in the glyph colour.
    const draw = (cells) => pixelGlyph(cells, building ? Math.round(cells.length * progress) : cells.length);
    const known = glyphsDone.get(iconUrl(cap));
    if (known?.length) el.append(draw(known));
    else {
      const mask = h("span", { class: "icon-mask", style: { "mask-image": `url(${iconUrl(cap)})`, "-webkit-mask-image": `url(${iconUrl(cap)})` } });
      el.append(mask);
      glyphCells(cap).then((cells) => (cells.length ? mask.replaceWith(draw(cells)) : building && mask.classList.add("faded")));
    }
  } else {
    el.append(h("span", { class: building ? "faded" : "" }, monogram(cap?.name)));
  }
  if (badge) el.append(h("span", { class: `badge ${badge === "danger" ? "danger" : ""}` }));
  if (more) el.append(more);
  return el;
}

/** What a tool waits for that it can't run without: its pending asks, less another tool's operations it only works with (optional, ABI 2.9). */
export const requiredGrants = (status) => (status?.pendingGrants ?? []).filter((g) => !(status.optionalGrants ?? []).includes(g));
/**
 * What brings another app it needs back (#653, notReadyLine's `restore` and `install`): Restore, in one call, for a
 * deleted one (its data comes back with it); Install it, from Official Apps, for the rest. `again()`, taken as it's
 * pressed, gives what draws the page again once it's restored.
 */
export const dependencyButton = (line, cls, again = () => () => {}) =>
  line.act === "restore"
    ? h("button", {
        type: "button",
        class: cls,
        onclick: (ev) => {
          ev.stopPropagation();
          // One press, one restore: a second press while it runs does nothing.
          if (ev.currentTarget.getAttribute("aria-busy") === "true") return;
          const settle = buttonWaits(ev.currentTarget);
          const after = again();
          api(`/capabilities/${enc(line.id)}/restore`, { method: "POST" })
            .then(() => (invalidateDeleted(), toast(["Restored ", line.ref()]), after()), fail)
            .finally(settle);
        },
      }, "Restore")
    : h("button", { type: "button", class: cls, onclick: (ev) => (ev.stopPropagation(), (location.hash = `#/new/apps/${enc(line.id)}`)) }, "Install it");
/** An Official App's icon from its card (`p.icon`: its hue, saturation and glyph cells), as Official Apps draw it. */
export function bundleTile(p, size = 48) {
  const cap = { id: p.id, name: p.name, hue: p.icon?.hue ?? undefined, saturation: p.icon?.saturation ?? undefined };
  if (!p.icon?.glyph?.length) return appIcon(cap, { size });
  return h("span", { class: "app-icon", style: { "--size": `${size}px`, "--hue": hueOf(cap), "--s": satOf(cap) }, "aria-hidden": "true" }, pixelGlyph(p.icon.glyph.map(([x, y]) => ({ x, y }))));
}
/** Another app it needs, as people read it: its icon and name, "Telegram connection" for a connection (#653). */
export const dependencyRef = (t, size = 16, after = "") => {
  // The icon is the app's own: a deleted one's glyph, an Official one's from Official Apps (`icon`), else its initial
  // ("T"). The words say what it is.
  const deleted = t.deleted && deletedApp(t.answeredBy ?? t.id);
  const tile = deleted ? appIcon(deleted, { size }) : t.icon ? bundleTile(t, size) : appIcon({ id: t.id, name: t.name }, { size });
  const ref = h("span", { class: "cap-ref" }, tile, h("span", {}, `${t.name}${t.connection ? " connection" : ""}`));
  return after ? keepWith(ref, after) : ref;
};
/**
 * What happened to another app it needs or works with, deleted: "The ◎ Telegram connection was deleted.", "◎ Habits was
 * deleted." The name runs on with the words after it, wrapping like them: only the full stop is kept with the word before it.
 */
export const goneWords = (t) => [t.connection ? "The " : "", dependencyRef(t, 16), " was ", keepWith("deleted", ".")];
/**
 * Why an app that isn't ready can't run, as one line (#653): `words` (a string, or parts with an app's icon and name),
 * `waits` when it waits on the owner (the amber dot, as a Needs you row), and what helps: `setup` (Info), `restore`
 * (another app it needs, `id`, deleted: restored with its data, `ref()` drawing it), `install` (another app, from
 * Official Apps), `update` (a newer Hewn, Settings › About) or `fix` (it calls an operation an installed app no longer
 * has, or an app that's nowhere to install from, `broken`: a change fixes it, and a widget can't be drawn). The line says
 * what's missing, and the button what to do. `cap`: the app, for a connection that signs in. Suspended is said elsewhere.
 */
export const notReadyLine = (status = {}, cap = {}) => {
  const st = status ?? {};
  // Not installed, and not among the deleted apps or in Official Apps (the web client says which, `official`): nowhere to get it from.
  const missing = (st.notInstalled ?? []).filter((t) => t.deleted || t.official !== false);
  const broken = (st.missingDependencies ?? []).filter((d) => !missing.some((t) => t.id === d.split("/")[0]));
  const asks = requiredGrants(st).filter((g) => !(st.declinedGrants ?? []).includes(g));
  const signIn = cap.kind === "connection" && (cap.operations ?? []).some((o) => (typeof o === "string" ? o.split("@")[0] : o?.name) === "connect");
  if (st.unsupportedAbi) return { words: "Needs a newer Hewn.", act: "update" };
  if (broken.length) return { words: "Depends on operations that no longer exist.", act: "fix", broken };
  if (missing.length) {
    const t = missing.find((x) => x.deleted) ?? missing[0];
    const ref = () => (t.name ? dependencyRef(t) : "the app");
    // A deleted one is restored by its own id: an Official tool installed again under another one has it (`answeredBy`).
    // `gone`: the fact to act on where the line has room for a button of its own (Info), "The ◎ Telegram connection was deleted."
    // "the" only before a connection ("the ◎ Telegram connection"): an app is named as itself ("Needs ◎ Habits."), as
    // hub.js needsWords says it.
    const the = t.connection ? "the " : "";
    const gone = t.deleted && t.name ? goneWords(t) : null;
    return { words: t.name ? [`Needs ${the}`, dependencyRef(t, 16, ".")] : "Needs an app that isn't installed.", gone, waits: true, act: t.deleted ? "restore" : "install", id: t.deleted ? (t.answeredBy ?? t.id) : t.id, ref };
  }
  if (st.onlySaidNo) return { words: "This app can't run until you allow what it asks for.", act: "setup" };
  if (asks.length) return { words: "Waits for your approval.", waits: true, act: "setup" };
  if (st.missingSecrets?.length) return { words: signIn ? "Not signed in." : "Needs a secret.", waits: true, act: "setup" };
  if (st.missingConfig?.length) return { words: st.missingConfig.length > 1 ? "Needs settings." : "Needs a setting.", waits: true, act: "setup" };
  if (st.missingModel) return { words: "Needs a model.", waits: true, act: "setup" };
  return { words: "Needs setting up.", waits: true, act: "setup" };
};
/**
 * The notice a not-ready line goes in (the run form's): the amber dot only when it waits on the owner, as on the widget and
 * Home; a danger notice when it can't run until a change or a newer Hewn, as on Info; quiet (neutral, no dot) when the
 * owner said no, as Info's said-no notice.
 */
export const notReadyTone = (line) => (line.waits ? "notice" : line.act === "fix" || line.act === "update" ? "notice danger" : "notice quiet");
/** Capability references always render as icon + name (inline in text, rows, titles and Activity). */
export function capRef(cap, fallbackId, { size = 20, after = "" } = {}) {
  // One that isn't installed may be among the deleted apps: drawn as itself, not as its id.
  const c = cap ?? deletedApp(fallbackId) ?? { id: fallbackId, name: fallbackId };
  const ref = h("span", { class: "cap-ref" }, appIcon(c, { size }), h("span", {}, c.name));
  // The punctuation right after a name stays on its line: no line starts with a comma. A list goes through refList.
  return after ? keepWith(ref, after) : ref;
}
/**
 * An update's failure title (failure.ts) with the app named by glyph and name: this one (`own`) in "◎ Kid Quotes changed
 * while this update waited", the one it waited for in "The update of the ◎ GitHub connection failed", found among
 * `all` by the name the title holds. Any other title, or a name no app has now, stays as written.
 */
export function updateFailTitle(title, all, own) {
  if (!title) return title;
  const changed = / changed while this update waited$/.exec(title);
  // A connection as one: "The ◎ GitHub connection changed while this update waited".
  if (changed && own) return own.kind === "connection" ? ["The ", capRef(own), " connection", changed[0]] : [capRef(own), changed[0]];
  const of = /^The update of (?:the (.+) connection|(.+)) (failed|was stopped)$/.exec(title);
  if (!of) return title;
  const name = of[1] ?? of[2];
  const c = [...(all?.values?.() ?? [])].find((x) => x.name === name && (of[1] ? x.kind === "connection" : x.kind !== "connection"));
  if (!c) return title;
  return ["The update of ", of[1] ? ["the ", capRef(c), " connection"] : capRef(c), ` ${of[3]}`];
}
/** A name and the punctuation right after it, on one line. */
export const keepWith = (el, after) => h("span", { class: "cap-ref-with" }, el, after);
/** Names in a sentence ("◎ A, ◎ B and ◎ C" and `end`), each comma and the end kept on the line of the name before it. */
export const refList = (refs, end = "") =>
  refs.flatMap((r, i) => {
    const after = i < refs.length - 2 ? "," : i === refs.length - 1 ? end : "";
    return [i === 0 ? null : i === refs.length - 1 ? " and " : " ", after ? keepWith(r, after) : r];
  }).filter((x) => x !== null);
/**
 * What an agent may do, a sentence a line (the owner's rule): "Sees and uses every app except ◎ Gift Ideas.", "Makes new
 * apps.", "Reads your inbox." One app by name (`named` draws it), more as how many: "Sees and uses only 3 apps." The names
 * are in the agent sheet's Only some apps list. Deleted apps aren't counted. Making new apps isn't held to the apps it
 * sees, so it's its own line.
 */
export const scopeLines = (a, all, named = (c) => capRef(c, c.id)) => {
  const s = new Set(a.scopes);
  const verbs = [s.has("discover") && "sees", s.has("invoke") && "uses", s.has("modify") && "changes"].filter(Boolean);
  const apps = (a.capabilities === "*" ? a.except ?? [] : a.capabilities).map((id) => all.get(id)).filter((c) => c?.version);
  const said = apps.length > 1 ? [`${apps.length} apps`] : apps.length ? [named(apps[0])] : [];
  const which = a.capabilities === "*" ? (said.length ? ["every app except ", ...said] : ["apps"]) : said.length ? ["only ", ...said] : ["no apps"];
  const verbed = andList(verbs);
  const lines = [verbs.length && [`${verbed.charAt(0).toUpperCase()}${verbed.slice(1)} `, ...which, "."], s.has("create") && "Makes new apps.", s.has("inbox") && "Reads your inbox."].filter(Boolean);
  return lines.length ? lines : ["No access."];
};
/** The Change drawer's note of the apps a reply found in Official Apps: a line each, "◎ Habits is in Official Apps." (`named` draws one), never a list. */
export const officialLines = (cards, named) => cards.map((c) => [named(c), " is in Official Apps."]);
/** A tool as a chip (filters, "used by"): icon + name, a link or a button. */
export const chip = (cap, label, props = {}) => h(props.href ? "a" : "button", { class: "chip", ...props }, appIcon(cap, { size: 24 }), label ?? cap.name);

// ---------- wallpaper ----------

const SPOTS = [
  { x: "-6%", y: "-18%", w: "520px" },
  { x: "62%", y: "-10%", w: "420px" },
  { x: "70%", y: "60%", w: "480px" },
  { x: "8%", y: "68%", w: "380px" },
];
/** Soft pixels behind the glass, tinted with the owner's capability colours: hues, or [hue, saturation] (tintOf). */
export function setWallpaper(hues, { dim = true } = {}) {
  const wp = document.getElementById("wallpaper");
  const list = (hues.length ? hues : [250, 125]).slice(0, 4);
  wp.className = `wallpaper ${dim ? "dim" : ""}`;
  wp.replaceChildren(
    ...list.map((tint, i) => {
      const [hue, s = 1] = Array.isArray(tint) ? tint : [tint];
      return h("i", { style: { "--h": hue, "--s": s, "--x": SPOTS[i].x, "--y": SPOTS[i].y, "--w": SPOTS[i].w } });
    }),
  );
}

// ---------- toasts ----------

/**
 * Where toasts go, at the bottom of the screen and above any open sheet: a popover, so in the top layer, raised again
 * each time it's asked for. While a sheet is open it sits inside the sheet, since a modal sheet makes the rest of the
 * page inert and a toast there couldn't be pressed; when that sheet closes it moves out before the sheet goes.
 */
export function toastRegion() {
  const region = document.querySelector(".toast-region") ?? h("div", { class: "toast-region", role: "status", "aria-live": "polite", popover: "manual" });
  raise(region);
  return region;
}
/** A sheet that opens over toasts already shown takes them in, so they stay above it and can still be pressed. */
export function raiseToasts() {
  const region = document.querySelector(".toast-region");
  if (region) raise(region);
}
// A sheet closing with the toasts in it: they move out first.
document.addEventListener("close", (e) => {
  const region = document.querySelector(".toast-region");
  if (region && e.target === region.parentElement) raise(region, e.target);
}, true);
/** Into the newest open sheet (not `leaving`, one closing), else the page, and shown on top. */
function raise(region, leaving) {
  const host = [...document.querySelectorAll("dialog")].filter((d) => d !== leaving && d.matches(":modal")).at(-1) ?? document.body;
  if (region.parentElement !== host) host.append(region);
  if (region.matches(":popover-open")) region.hidePopover();
  region.showPopover();
}

/**
 * A toast at the bottom; with `undo`, an Undo button for `ms` (6 s by default); `action`: [label, fn]; `dismiss`: a ×
 * to close it (for one that stays: `ms: Infinity`). Without either, 4 s at most, unless it folds a Why (failFold).
 */
export function toast(text, { undo, action, dot = "ok", ms = 6000, dismiss = false } = {}) {
  const region = toastRegion();
  const el = h(
    "div",
    { class: "toast" },
    dot && h("span", { class: `dot ${dot}` }),
    h("span", {}, text),
    undo &&
      h("button", {
        class: "link sm",
        onclick: async () => {
          el.remove();
          try {
            await undo();
          } catch (e) {
            toast(e.message, { dot: "danger" });
          }
        },
      }, "Undo"),
    action && h("button", { class: "link sm", onclick: () => (el.remove(), action[1]()) }, action[0]),
    dismiss && h("button", { class: "ghost sm icon-only", "aria-label": "Dismiss", onclick: () => el.remove() }, "×"),
  );
  region.append(el);
  // A plain line goes after 4 s at most; one with something to press, or a Why to open, stays as long as its caller asks.
  const opens = typeof text === "object" && !!text?.querySelector?.("details");
  if (Number.isFinite(ms)) setTimeout(() => el.remove(), undo || action || opens ? ms : Math.min(ms, 4000));
  return el;
}
/** An error as a toast: its words when the page put them (`words`, a sentence with a tool's glyph in it), else its message. */
export const fail = (e) => toast(e?.words ?? (e?.message || String(e)), { dot: "danger" });

// ---------- dialogs ----------

/**
 * A modal <dialog>. The browser keeps focus inside it and Esc closes it. `build(close)` returns
 * the content; resolves with whatever is passed to close().
 */
export function modal(build, { width = 440, cls = "" } = {}) {
  return new Promise((resolve) => {
    const dlg = h("dialog", { class: `dialog ${cls}`.trim(), style: { width: `min(${width}px, 92vw)` } });
    let result;
    const close = (value) => {
      result = value;
      dlg.close();
    };
    dlg.addEventListener("close", () => (dlg.remove(), resolve(result)));
    // A click on the backdrop closes. A click on a disabled control inside also lands on the dialog
    // element (the control can't take it), so the pointer has to be outside the box too. And it has
    // to have gone down there: a slider dragged past the edge and let go outside isn't a click out.
    const outside = (e) => {
      const r = dlg.getBoundingClientRect();
      return e.target === dlg && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom);
    };
    let downOutside = false;
    dlg.addEventListener("pointerdown", (e) => (downOutside = outside(e)));
    dlg.addEventListener("click", (e) => downOutside && outside(e) && close());
    dlg.append(...[build(close, dlg)].flat(Infinity).filter(Boolean));
    document.body.append(dlg);
    dlg.showModal();
    raiseToasts();
    // No field starts focused (and ringed) unless the sheet asks for it: the dialog itself takes focus.
    if (!dlg.querySelector("[autofocus]")) {
      dlg.tabIndex = -1;
      dlg.focus();
    }
  });
}

// ---------- the four dialog patterns (design pass 2) ----------
// Request (something wants something), Picker (choose one), Form (edit values, optionally in
// steps) and Confirm (title, one line, two buttons). Same <dialog>, widths of 440 or 520, the
// primary button always bottom-right.

/** A sheet's header: a 44–48px icon (or none), the title, and a faint line under it. */
export const sheetHead = (icon, title, sub) =>
  h("div", { class: "row sheet-head" }, icon, h("div", { class: "grow col" }, h("div", { class: "sheet-title" }, title), sub && h("div", { class: "small faint" }, sub)));

/**
 * A Request's rows: a kind pill, what it is (and a sub-line), and an optional control. The pills sit in a column of
 * one width (app.css), so every row's words start at the same place; a second pill (hitl) goes beside the first, or
 * under it where the two don't fit across (on a phone, always under it).
 */
export const requestRows = (rows) =>
  h("ul", { class: "list request-rows" }, rows.filter(Boolean).map((r) => h("li", {}, h("span", { class: "pill-col" }, r.pill), h("div", { class: "grow" }, r.main, r.sub && h("span", { class: `sub ${r.mono ? "mono" : ""}` }, r.sub), r.extra), r.control)));

/** Pill for a Request row: `kind` ("model" and writes are accent, destructive is danger). */
export const kindTag = (text, tone = "") => h("span", { class: `pill ${tone}` }, text);
let hitlTips = 0;
/**
 * The HITL tag of an operation whose calls from agents wait for the owner (ABI 2.9), saying so on hover and on focus.
 * `focus: false` for one inside a button, where it can't take the focus itself; `start: true` for one at the start of
 * its row (a request's pill column), whose tooltip then runs from the tag's start rather than ending at its end.
 */
export const hitlTag = ({ focus = true, start = false } = {}) => {
  const pill = h("span", { class: "pill warn", tabindex: focus ? 0 : undefined }, "HITL");
  return h("span", { class: `tip-anchor${start ? " start" : ""}` }, pill, tipFor(pill, `hitl-tip-${++hitlTips}`, "A call from an agent waits for your approval."));
};

/**
 * #1014 An operation's "deprecated" tag, in the warning colour: where the app names what replaces it, the tag says which
 * ("deprecated, use find"), on a phone too. One in another app is named by that app's glyph and name ("deprecated, use
 * find in ◎ Notes"; `refOf`, from its id: a capRef), never by its id. One in an app this Hewn doesn't have (`refOf` gives
 * null) says "deprecated" alone: "in another app" names nothing.
 */
export const deprecatedTag = (dep, { refOf = () => null } = {}) => {
  const to = typeof dep?.replacement === "string" ? dep.replacement.split("@")[0] : "";
  const at = to.indexOf("/");
  const op = at < 0 ? to : to.slice(at + 1);
  const app = at < 0 ? null : refOf(to.slice(0, at));
  const named = op && (at < 0 || app);
  // `.replaced`: one that names its replacement, longer than a tag: the Run page's list puts it under the name (app.css).
  return h("span", { class: named ? "pill warn replaced" : "pill warn" }, "deprecated", named && [", use ", op, app && h("span", { class: "replaced-in" }, " in ", app)]);
};

/** Bottom-right actions: secondary first, then the primary. */
export const sheetActions = (...buttons) => h("div", { class: "actions flush" }, buttons);

/**
 * Request: "X wants to…", who asked, their note as a quote, the rows, then the decline and accept
 * buttons. `onAccept(close)` runs with the primary disabled; `ready()` (optional) gates it.
 * `alsoAccept` / `onAlsoAccept(close)`: a second way to accept, between the two.
 * Resolves with what the handlers pass to close (decline: false).
 */
export function requestSheet({ icon, title, sub, quote, rows = [], extra, decline = "Not now", accept = "Allow", alsoAccept, danger = false, onAccept, onAlsoAccept, onDecline, width = 480 }) {
  return modal(
    (close) => {
      const yes = h("button", { class: danger ? "danger solid" : "primary" }, accept);
      const no = h("button", {}, decline);
      const other = alsoAccept ? h("button", { class: danger ? "danger" : "" }, alsoAccept) : null;
      const busy = (on) => [yes, no, other].forEach((b) => b && (b.disabled = on));
      const accepting = (fn) => async () => {
        busy(true);
        try {
          await fn();
        } catch (e) {
          fail(e);
        } finally {
          busy(false);
        }
      };
      yes.addEventListener("click", accepting(() => (onAccept ? onAccept(close) : close(true))));
      other?.addEventListener("click", accepting(() => onAlsoAccept(close)));
      no.addEventListener("click", async () => {
        try {
          await (onDecline ? onDecline(close) : close(false));
        } catch (e) {
          fail(e);
        }
      });
      return [sheetHead(icon, title, sub), quote && h("div", { class: "quote small" }, `“${quote}”`), rows.length > 0 && requestRows(rows), extra, sheetActions(no, other, yes)];
    },
    { width },
  );
}

/**
 * Picker: choose one of a list of radio rows. options: { value, label, sub, tile, disabled }.
 * Resolves the chosen value, or null.
 */
export function pickerSheet({ icon, title, sub, options, value = null, note, confirm: label = "Use it", width = 480, unchanged = true }) {
  return modal(
    (close) => {
      let chosen = value;
      const ok = h("button", { class: "primary" });
      const sync = () => {
        ok.disabled = chosen === null || chosen === undefined || (unchanged && chosen === value);
        ok.textContent = typeof label === "function" ? label(chosen) : label;
      };
      const name = `pick-${Math.random().toString(36).slice(2)}`;
      const rows = options.map((o) => {
        const radio = h("input", { type: "radio", name, checked: o.value === value, disabled: !!o.disabled });
        radio.addEventListener("change", () => ((chosen = o.value), sync()));
        return h("label", { class: `job-option ${o.disabled ? "unavailable" : ""}` }, radio, o.tile, h("span", { class: "grow col" }, h("span", {}, o.label), o.sub && h("span", { class: "sub" }, o.sub)), o.aside);
      });
      ok.addEventListener("click", () => close(chosen));
      sync();
      return [sheetHead(icon, title, sub), h("fieldset", { class: "job" }, rows), note && h("div", { class: "small faint" }, note), sheetActions(h("button", { onclick: () => close(null) }, "Cancel"), ok)];
    },
    { width },
  );
}

/** A sheet's steps as pills. A label is words, or a function that draws it (a tool with its glyph: drawn anew each time). */
// In the UI's font, sentence case, the number and the step apart by the pill's gap: no dot between (the design steward, #679).
export const sheetSteps = (labels, at) =>
  h("div", { class: "sheet-steps" }, labels.map((l, i) => h("span", { class: `pill ${i < at ? "ok" : i === at ? "accent" : ""}` }, h("span", {}, String(i + 1)), h("span", {}, typeof l === "function" ? l() : l), i < at ? "✓" : "")));

/**
 * Form: edit values. `build(close, api)` returns the body; it calls api.actions(...) for the
 * footer. A thin wrapper so every form has the same head, widths and footer.
 */
export function formSheet({ icon, title, sub, build, width = 440 }) {
  return modal((close) => [sheetHead(icon, title, sub), build(close)].flat(Infinity), { width });
}

/**
 * A command or a value to copy: mono text on the log surface, with Copy. A command breaks at its spaces, a value with
 * none after "_" (a bot name such as hewn_orchard_a9pyt_bot), each piece kept whole. Only a piece wider than the block
 * on its own (a long address) wraps anywhere in it. Nothing when there's no text (an address not there yet).
 */
export const commandBlock = (text, what = "Command") =>
  text &&
  h(
    "div",
    { class: "command-block" },
    // A command breaks only at its spaces, each word kept whole (a hyphen or a slash doesn't break it). A value with no
    // space, such as a bot name, may break after "_" too (a <wbr>).
    h("span", {}, text.split(/(\s+)/).flatMap((t) => (/^\s*$/.test(t) ? [t] : /\s/.test(text) ? [h("span", {}, t)] : t.split(/(?<=_)/).flatMap((part, n) => (n ? [h("wbr"), h("span", {}, part)] : [h("span", {}, part)]))))),
    h("button", { class: "sm", onclick: () => navigator.clipboard.writeText(text).then(() => toast(`${what} copied`), fail) }, "Copy"),
  );

/** Confirmation dialog. Resolves true when confirmed. */
export function confirmDialog({ title, body, confirm = "OK", danger = false, cancel = "Cancel" }) {
  return modal(
    (close) => [
      h("h2", {}, title),
      body && h("div", { class: "muted dialog-body" }, body),
      h("div", { class: "actions" }, h("button", { onclick: () => close(false) }, cancel), h("button", { class: danger ? "danger solid" : "primary", onclick: () => close(true) }, confirm)),
    ],
    { width: 420 },
  ).then(Boolean);
}

// ---------- menus ----------

// A menu is one panel, or two while a submenu is open beside it; on a phone it is a sheet over a scrim.
let openMenuEl = null;
let menuParts = [];
/** The button the open menu came from (menuFrom): pressed again, it closes the menu. */
let menuOwner = null;
export function closeMenu() {
  for (const el of menuParts) el.remove();
  menuParts = [];
  openMenuEl = null;
  menuOwner = null;
}
// Outside clicks close the menu, but not the click that opened it (it bubbles here right after), nor the one a finger
// makes when it lifts after holding a tile (the menu came up under it): only a click whose press came after the menu.
let menuArmed = false;
document.addEventListener("click", (e) => openMenuEl && menuArmed && !menuParts.some((el) => el.contains(e.target)) && closeMenu());
// That same click, made by a finger that lifts where a phone's sheet came up under it, lands on the sheet: on a line
// (Open, say) or the scrim. It does nothing there either: a long press leaves the menu open (smoke round 2 of 0.4.17).
// A click from the keyboard (no detail) has no press, and goes.
document.addEventListener("click", (e) => openMenuEl && !menuArmed && e.detail > 0 && e.target.closest?.(".menu.context, .menu-scrim") && (e.preventDefault(), e.stopImmediatePropagation()), true);

/**
 * A control's tooltip, the design system's `.tip`: the element that goes right after the control. The control's
 * aria-describedby names it, so a screen reader hears the words as the control's description, and the control gets
 * no `title`. The part's styles show it under the pointer and on the keyboard's focus.
 */
export function tipFor(control, id, words) {
  control.setAttribute("aria-describedby", id);
  return h("span", { class: "tip", role: "tooltip", id }, words);
}
// Escape puts away a tooltip that shows: hidden until the pointer and the keyboard's focus have left its control.
// Not an Escape something else took first (a menu that closed and gave the focus back to the tooltip's control).
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || e.defaultPrevented) return;
  // A Connections row with the focus shows the line of its status square (app.css): the row is that tip's control.
  for (const tip of document.querySelectorAll(":hover + .tip, :focus-visible + .tip, .tip:hover, .account-row:focus-visible .account-px > .tip")) {
    // Put away already, and waiting: one set of listeners for each tooltip, however often the key is pressed.
    if (tip.hidden) continue;
    const control = tip.closest(".account-row:focus-visible") ?? tip.previousElementSibling;
    // Where the tooltip stood, with the strip above and below it that keeps it under the pointer (the part's ::before).
    const stood = tip.getBoundingClientRect();
    tip.hidden = true;
    const left = () =>
      setTimeout(() => {
        if (control.matches(":hover, :focus-visible")) return;
        tip.hidden = false;
        control.removeEventListener("pointerleave", left);
        control.removeEventListener("blur", left);
        document.removeEventListener("pointermove", away);
      });
    // The pointer on the tooltip itself has left the control already, so the control has nothing more to say: the
    // pointer does, once it is off both the control and where the tooltip stood. Back sooner, the tooltip would show
    // again under a pointer that has hardly moved.
    const off = (e, r, pad = 0) => e.clientX < r.left || e.clientX > r.right || e.clientY < r.top - pad || e.clientY > r.bottom + pad;
    const away = (e) => off(e, stood, 7) && off(e, control.getBoundingClientRect()) && left();
    control.addEventListener("pointerleave", left);
    control.addEventListener("blur", left);
    if (!control.matches(":hover, :focus-visible")) document.addEventListener("pointermove", away);
  }
});
window.addEventListener("hashchange", closeMenu);
window.addEventListener("resize", closeMenu);

/**
 * Hewn's 5×5 glyphs for a menu's lines (#389), one for each action, drawn as Hewn's other glyphs are. "change" is the
 * edit glyph (#383); "activity" is the log, three lines each with its dot, like the Activity page's rows.
 */
const MENU_GLYPHS = {
  open: ["..###", "...##", "..#.#", ".#...", "#...."],
  change: ["...##", "..###", ".###.", "##...", "#.###"],
  info: ["..#..", ".....", ".##..", "..#..", ".###."],
  activity: ["#.###", ".....", "#.###", ".....", "#.##."],
  widgets: ["##.##", "##.##", ".....", "##.##", "##.##"],
  versions: ["#####", ".....", "####.", ".....", "###.."],
  rename: ["#####", "..#..", "..#..", "..#..", "..#.."],
  seticon: ["#####", "#...#", "#.#.#", "#...#", "#####"],
  share: ["..#..", ".###.", "..#..", "#...#", "#####"],
  export: ["..#..", "..#..", ".###.", "..#..", "#####"],
  folder: ["##...", "#####", "#...#", "#...#", "#####"],
  home: ["#.#.#", ".....", "#.#.#", ".....", "#.#.#"],
  polish: ["..#..", "..#..", "##.##", "..#..", "..#.."],
  delete: ["#####", ".#.#.", ".#.#.", ".#.#.", ".###."],
  remove: ["#...#", ".#.#.", "..#..", ".#.#.", "#...#"],
  refresh: [".####", "#...#", "#....", "#...#", "####."],
  options: ["...#.", "#####", ".#...", "#####", "...#."],
  more: [".....", ".....", "#.#.#", ".....", "....."],
  manage: ["..#..", "##.##", ".#.#.", "##.##", "..#.."],
  fix: ["##...", "###..", ".###.", "..###", "...##"],
  hidden: [".....", "#####", "#...#", "#.#.#", "#####"],
  // The docs, as the palette's book.
  docs: ["##.##", "#.#.#", "#.#.#", "#.#.#", "#####"],
  // No picture, in a glyph's room: a line under one with a glyph starts its words where that line's start.
  blank: [".....", ".....", ".....", ".....", "....."],
  // New… (Home's own menu, #677): a plus, as the palette's.
  new: ["..#..", "..#..", "#####", "..#..", "..#.."],
  // Home's three spacings (Edit Home's Spacing): squares a cell apart, blocks of four a cell apart, every cell.
  spacious: ["#.#.#", ".....", "#.#.#", ".....", "#.#.#"],
  between: ["##.##", "##.##", ".....", "##.##", "##.##"],
  compact: ["#####", "#####", "#####", "#####", "#####"],
};
/** A menu line's glyph, `name` from MENU_GLYPHS: a picture beside the line's words, never read out. */
export const menuGlyph = (name) => {
  const g = pixelGlyph(rowCells(MENU_GLYPHS[name]));
  g.setAttribute("class", "menu-glyph");
  g.setAttribute("aria-hidden", "true");
  return g;
};
/** A phone's menu: a sheet from the bottom of the screen, over a scrim. */
const sheetMenus = () => matchMedia("(max-width: 640px)").matches;
let menuIds = 0;

/**
 * A context menu at (x, y) (#389: most used first, least used in a submenu). items, each a line:
 * - `[label, fn, { danger, icon, checked }]`: a choice. `icon` names its glyph (MENU_GLYPHS). `checked` (true or false)
 *   makes it a switch, on or off, at the line's end.
 * - `"-"`: a divider. `"--"`: the divider before the one line that can't be undone, which stands apart at the end.
 * - `{ icons: [[icon, label, fn], …], label }`: the most used, a row of glyphs each with its word, at the top; `label`
 *   names the row for a screen reader (the tool's name), "Most used" without one.
 * - `{ pair: [[text, label, fn] or false, …], label }`: two choices as one row (Earlier, Later); `false` is one that
 *   can't be had now, shown and not pressable.
 * - `{ sub: label, icon, items }`: a submenu, `items` its lines. Beside its line on a desktop; on a phone the sheet
 *   shows it in its place, with the way back on top.
 * - `{ group: label, items }`: lines under a small heading, read out as one group by its name.
 * - `{ note }`: a line of words among the choices (above them, or under them, as the Docs button has it), not one of them. A Node: a part of its own (a row of choices).
 * Arrow keys move (left and right too, in a row, and into and out of a submenu), Esc closes. `title`: what the menu is
 * for (an icon, a name): a tile's menu, a sheet on a phone with this on top, its lines 44 px high on a touch screen.
 */
/* Where the mouse last was. A browser sends the pointer's events again when the page moves under a still mouse (a menu
   drawn where it rests), and a menu line under it would take them for the mouse coming in: a submenu the keyboard just
   opened would close. A line acts on the mouse only when it has moved since. */
let pointerAt = "";
document.addEventListener("pointermove", (e) => (pointerAt = `${e.clientX},${e.clientY}`), { capture: true, passive: true });
const pointerMoved = (e) => `${e.clientX},${e.clientY}` !== pointerAt;

/* Whether the last thing the owner pressed was a pointer (a finger, a mouse, a pen) rather than a key. */
let pressedByPointer = false;
document.addEventListener("pointerdown", () => (pressedByPointer = true), { capture: true, passive: true });
document.addEventListener("keydown", () => (pressedByPointer = false), { capture: true, passive: true });
/**
 * The focus Hewn moved (into an open folder, back to its tile as it closes) shows its ring to a keyboard, and to a
 * pointer it doesn't. Safari draws the ring a dialog puts on its first control, and on what has the focus again when
 * it closes, after a tap too (smoke round 2 of 0.4.17, on an iPhone). After a pointer's press the focus stays where it
 * is, without its ring: taken off and put back, with `focusVisible: false`. The next key the owner presses shows it.
 */
export function quietFocus(el = document.activeElement) {
  // A box to type in keeps its focus as it is: taken off, it would save a rename or close a phone's keyboard.
  if (!pressedByPointer || !el || el === document.body || !el.matches(":focus-visible") || el.matches("input, textarea, select, [contenteditable]")) return;
  el.blur();
  el.focus({ focusVisible: false, preventScroll: true });
}
/**
 * Focus put on `el` as the last press would show it: with its ring after a key, without it after a pointer's press. A
 * menu a finger's long press opened has its first line focused, and Safari ringed it (smoke round 3 of 0.4.17).
 */
const focusAsPressed = (el) => el?.focus(pressedByPointer ? { focusVisible: false } : undefined);

export function openMenu(items, x, y, { returnFocus, title } = {}) {
  closeMenu();
  // A tile's menu, which says what it is for: a sheet on a phone. The others (the tabs' ☰, a filter) stay small.
  const sheet = !!title && sheetMenus();
  // The lines of a panel, and the buttons the arrow keys go through, in order.
  const build = (list, panel) => {
    const buttons = [];
    const choose = (fn) => (e) => (e.stopPropagation(), closeMenu(), fn());
    const glyph = (name) => name && menuGlyph(name);
    const line = (it) => {
      if (it === "-") return h("hr");
      if (it === "--") return h("hr", { class: "apart" });
      // A part of its own among the lines (a row of choices): its buttons take the arrow keys with the rest.
      if (it instanceof Node) {
        const row = [...it.querySelectorAll("button")];
        row.forEach(closesSub);
        buttons.push(...row);
        return it;
      }
      // A line of words above the choices (why a widget couldn't refresh), not one of them. One menu is open at a time.
      if (it.note) return h("div", { class: "menu-note", id: "menu-note" }, it.note);
      if (it.icons) {
        const row = it.icons.map(([icon, label, fn]) => h("button", { type: "button", role: "menuitem", onclick: choose(fn) }, glyph(icon), label));
        row.forEach(closesSub);
        buttons.push(...row);
        return h("div", { class: "menu-icons", role: "group", "aria-label": it.label ?? "Most used" }, row);
      }
      if (it.pair) {
        const row = it.pair.map((p) => (p ? h("button", { type: "button", role: "menuitem", "aria-label": p[1], onclick: choose(p[2]) }, p[0]) : null));
        row.filter(Boolean).forEach(closesSub);
        buttons.push(...row.filter(Boolean));
        // One that can't be had now keeps its place, so the other stays on its side.
        const both = row.map((b, i) => b ?? h("button", { type: "button", role: "menuitem", disabled: true, "aria-label": i ? "Move later" : "Move earlier" }, i ? "Later →" : "← Earlier"));
        return h("div", { class: "menu-pair", role: "group", ...(it.label ? { "aria-label": it.label } : {}) }, both);
      }
      if (it.group) {
        const id = `menu-head-${++menuIds}`;
        const inner = build(it.items.filter(Boolean), panel);
        buttons.push(...inner.buttons);
        return h("div", { class: "menu-group", role: "group", "aria-labelledby": id }, h("div", { class: "eyebrow menu-head", id }, it.group), inner.nodes);
      }
      if (it.sub) {
        const b = h("button", { type: "button", role: "menuitem", class: "menu-item has-sub", "aria-haspopup": "menu", "aria-expanded": "false" }, glyph(it.icon), h("span", {}, it.sub));
        b.subItems = it.items.filter(Boolean);
        b.subLabel = it.sub;
        // A click opens it and never closes it: a mouse opened it on the way in, and the click that follows keeps it.
        // From the keyboard (Enter, Space: a click with no detail), the focus goes into it, to its first line.
        b.onclick = (e) => (e.stopPropagation(), (b.getAttribute("aria-expanded") !== "true" || sheet || e.detail === 0) && openSub(b, panel, e.detail === 0));
        // A pointer that rests on it opens it, as a desktop's menus do.
        b.addEventListener("pointerenter", (e) => e.pointerType === "mouse" && !sheet && pointerMoved(e) && openSub(b, panel, false));
        buttons.push(b);
        return b;
      }
      const [label, fn, o = {}] = it;
      const b = h(
        "button",
        // `disabled`: a line that can't be had yet (what it is waits on an answer): it keeps its place and does nothing.
        { type: "button", role: "menuitem", class: `menu-item${o.danger ? " danger" : ""}`, ...(o.disabled ? { "aria-disabled": "true" } : {}), onclick: (e) => (o.disabled ? e.stopPropagation() : choose(fn)(e)) },
        glyph(o.icon),
        h("span", {}, label),
      );
      if (o.checked !== undefined) switchLine(b, o.checked);
      if (o.aside) lineAside(b, o.aside);
      closesSub(b);
      buttons.push(b);
      return b;
    };
    // A desktop's pointer on another line, or on a row's button, puts an open submenu away.
    function closesSub(b) {
      if (!sheet) b.addEventListener("pointerenter", (e) => e.pointerType === "mouse" && panel === menu && pointerMoved(e) && closeSub());
    }
    return { nodes: list.map(line), buttons };
  };

  items = items.filter(Boolean);
  const menu = h(
    "div",
    // The note is the menu's description: a screen reader that walks the choices would never read it otherwise.
    { class: `menu context${title ? " tile-menu" : ""}${sheet ? " sheet" : ""}`, role: "menu", ...(items.some((it) => it.note) ? { "aria-describedby": "menu-note" } : {}) },
  );
  const head = sheet && title ? h("div", { class: "menu-title" }, title) : null;
  let root = build(items, menu);
  menu.append(...[head, ...root.nodes].filter(Boolean));
  let buttons = root.buttons;

  // The submenu: beside its line on a desktop, in the sheet's place on a phone.
  let sub = null;
  let subFrom = null;
  const closeSub = (focus = false) => {
    if (!sub) return;
    sub.remove();
    menuParts = menuParts.filter((el) => el !== sub);
    sub = null;
    subFrom?.setAttribute("aria-expanded", "false");
    if (focus) subFrom?.focus();
    subFrom = null;
  };
  function openSub(b, panel, focus) {
    if (sheet) {
      // The sheet shows the submenu's lines, with the way back to the menu on top.
      const back = h("button", { type: "button", class: "menu-back", "aria-label": `Back from ${b.subLabel}` }, `‹ ${b.subLabel}`);
      const inner = build(b.subItems, menu);
      back.onclick = (e) => {
        e.stopPropagation();
        root = build(items, menu);
        menu.replaceChildren(...[head, ...root.nodes].filter(Boolean));
        menu.removeAttribute("aria-label");
        buttons = root.buttons;
        focusAsPressed(buttons.find((x) => x.subLabel === b.subLabel));
      };
      menu.replaceChildren(...[head, back, ...inner.nodes].filter(Boolean));
      buttons = [back, ...inner.buttons];
      menu.setAttribute("aria-label", b.subLabel);
      focusAsPressed(inner.buttons[0] ?? back);
      return;
    }
    if (subFrom === b) return focus && sub.subButtons[0]?.focus();
    closeSub();
    const inner = build(b.subItems, null);
    sub = h("div", { class: `menu context sub${title ? " tile-menu" : ""}`, role: "menu", "aria-label": b.subLabel }, inner.nodes);
    sub.subButtons = inner.buttons;
    sub.addEventListener("keydown", (e) => keys(e, inner.buttons, true));
    subFrom = b;
    b.setAttribute("aria-expanded", "true");
    menu.after(sub);
    menuParts.push(sub);
    if (lifted) (sub.setAttribute("popover", "manual"), sub.showPopover());
    // Beside the menu, its first line level with the line it opened from; on the left when the right has no room.
    const line = b.getBoundingClientRect();
    const box = menu.getBoundingClientRect();
    const r = sub.getBoundingClientRect();
    const left = box.right + 4 + r.width <= innerWidth - 8 ? box.right + 4 : Math.max(8, box.left - 4 - r.width);
    place(sub, left, Math.max(8, Math.min(line.top - 6, innerHeight - r.height - 8)));
    if (focus) inner.buttons[0]?.focus();
  }

  // The line a button is on: a row of buttons (.menu-icons, .menu-pair) is one line.
  const lineOf = (b) => (b?.parentElement?.matches(".menu-icons, .menu-pair") ? b.parentElement : b);
  // Up and down go from line to line, onto the first button of a row.
  const step = (list, i, by) => {
    const from = lineOf(list[i]);
    let j = i;
    do j = (j + by + list.length) % list.length;
    while (j !== i && lineOf(list[j]) === from);
    const to = lineOf(list[j]);
    return list.find((b) => lineOf(b) === to);
  };
  const keys = (e, list, inSub) => {
    const i = list.indexOf(document.activeElement);
    const inRow = document.activeElement?.parentElement?.matches(".menu-icons, .menu-pair");
    if (e.key === "ArrowDown") step(list, i, 1).focus();
    else if (e.key === "ArrowUp") step(list, i, -1).focus();
    else if (e.key === "Home") list[0].focus();
    else if (e.key === "End") list.at(-1).focus();
    else if (e.key === "ArrowRight" && document.activeElement?.subItems) openSub(document.activeElement, menu, true);
    // Left and right stay in the row: up and down leave it.
    else if (e.key === "ArrowRight" && inRow && list[i + 1]?.parentElement === document.activeElement.parentElement) list[i + 1].focus();
    else if (e.key === "ArrowLeft" && inRow && i > 0 && list[i - 1].parentElement === document.activeElement.parentElement) list[i - 1].focus();
    else if ((e.key === "ArrowLeft" || e.key === "Escape") && inSub) closeSub(true);
    else if (e.key === "ArrowLeft" && sheet && buttons[0]?.classList.contains("menu-back")) buttons[0].click();
    else if (e.key === "Escape" || e.key === "Tab") (closeMenu(), returnFocus?.focus());
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  menu.addEventListener("keydown", (e) => keys(e, buttons, false));

  // At (left, top) in the window. A dialog can be the menu's containing block (it has a backdrop filter): corrected to
  // the window's coordinates.
  const place = (el, left, top) => {
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    const at = el.getBoundingClientRect();
    if (Math.round(at.left) !== Math.round(left) || Math.round(at.top) !== Math.round(top)) {
      el.style.left = `${2 * left - at.left}px`;
      el.style.top = `${2 * top - at.top}px`;
    }
  };
  // Inside a modal dialog the menu must live in the dialog (the top layer covers the body). There it is lifted into the
  // top layer too, as a popover, its submenu with it: the dialog's box (an open folder's panel) would clip it otherwise.
  const home = returnFocus?.closest("dialog[open]") ?? document.body;
  const lifted = !sheet && home !== document.body;
  menuParts = [menu];
  if (sheet) {
    let down = false;
    const scrim = h("div", { class: "menu-scrim", popover: "manual" });
    scrim.addEventListener("pointerdown", () => (down = true));
    scrim.addEventListener("click", (e) => (e.stopPropagation(), down && closeMenu()));
    home.append(scrim);
    menuParts.unshift(scrim);
    // In the top layer, as a popover: over an open folder too, whose panel would hold it inside its own box.
    scrim.showPopover();
  }
  home.append(menu);
  if (sheet || lifted) (menu.setAttribute("popover", "manual"), menu.showPopover());
  if (!sheet) {
    const r = menu.getBoundingClientRect();
    const left = Math.max(8, Math.min(x, innerWidth - r.width - 8));
    place(menu, left, Math.max(8, Math.min(y, innerHeight - r.height - 8)));
  }
  openMenuEl = menu;
  menuArmed = false;
  document.addEventListener("pointerdown", () => (menuArmed = true), { once: true, capture: true });
  focusAsPressed(buttons[0]);
  return menu;
}
/**
 * A menu's line made one that turns something on or off, in place (`openMenu` draws a line given `checked` so): it ends
 * in the system's switch, showing which way it is. Inert: the line is what's pressed and what a screen reader reads
 * (menuitemcheckbox, aria-checked).
 */
export function switchLine(b, on) {
  b.setAttribute("role", "menuitemcheckbox");
  b.setAttribute("aria-checked", String(on));
  b.removeAttribute("aria-disabled");
  const toggle = b.querySelector("input.switch") ?? b.appendChild(h("input", { type: "checkbox", class: "switch", tabIndex: -1, "aria-hidden": "true" }));
  Object.assign(toggle, { checked: on, inert: true });
}
/** A few words at a menu line's end, where its switch would be: why it does nothing (`openMenu` draws `aside` so). */
export function lineAside(b, text) {
  const words = b.querySelector(".menu-aside") ?? b.appendChild(h("span", { class: "menu-aside faint small", style: { "margin-left": "auto" } }));
  words.textContent = text;
}
/**
 * Open a menu under a button. The button pressed again while its menu is open closes it (hewn #662: on a phone ☰
 * opened its menu again, as its own click comes before the one that closes a menu from outside).
 */
export const menuFrom = (btn, items, { title } = {}) => {
  if (openMenuEl && menuOwner === btn) return (closeMenu(), null);
  const r = btn.getBoundingClientRect();
  const menu = openMenu(items, r.left, r.bottom + 6, { returnFocus: btn, title });
  menuOwner = btn;
  return menu;
};

/**
 * A tile's open action as an element of its own (hewn #403). A tile holds buttons of its own (a widget's, the mark of
 * a failed refresh, Edit Home's × and size tag), and an element with the button role around them would make them
 * presentational: a screen reader could read the tile as one button and never offer them. So the tile is a group
 * that carries its name, and a button that opens it covers the tile as its first child: Tab reaches it before the
 * tile's other buttons, which sit beside it, and its focus ring is the tile's. A pointer's press goes through it to
 * what is under it, and the tile opens from there, unless the press was on another control of the tile.
 * `focus()` on the tile focuses its open action. Returns `named(label)`, which names the tile and its open action.
 */
export function tileOpener(el, open) {
  const btn = h("button", { type: "button", class: "tile-open" });
  el.prepend(btn);
  el.setAttribute("role", "group");
  el.removeAttribute("tabindex");
  el.focus = (options) => btn.focus(options);
  el.addEventListener("click", (ev) => {
    const at = ev.target.closest?.("button, a[href], input, select, textarea, [role=button]");
    if (at && at !== btn && el.contains(at)) return;
    // Nor from a tooltip in the tile (a mark's): its words aren't a way into the tool. The click goes on, so an open
    // menu still closes on it.
    if (ev.target.closest?.(".tip")) return;
    open();
  });
  return (label) => (el.setAttribute("aria-label", label), btn.setAttribute("aria-label", label));
}

/** Long-press for touch; right-click for mouse. Suppresses the click that follows a long-press. `title()`: what the menu is for, on top of a phone's sheet. */
export function withContextMenu(el, items, { title } = {}) {
  let timer;
  let longPressed = false;
  // While a finger rests on it, it selects no text: a phone's browser starts a selection of its own under a long press
  // (Safari on iPhone, smoke round 2 of 0.4.17), on top of Hewn's menu. A box to type in (a rename) keeps its own.
  let holding = false;
  el.addEventListener("selectstart", (e) => holding && !(e.target.nodeType === 1 ? e.target : e.target.parentElement)?.closest("input, textarea") && e.preventDefault());
  const at = (x, y) => openMenu(items(), x, y, { returnFocus: el, title: title?.() });
  el.addEventListener("contextmenu", (e) => (e.preventDefault(), at(e.clientX, e.clientY)));
  el.addEventListener("keydown", (e) => (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) && (e.preventDefault(), menuFrom(el, items(), { title: title?.() })));
  el.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse") return;
    longPressed = false;
    holding = true;
    timer = setTimeout(() => ((longPressed = true), at(e.clientX, e.clientY)), 550);
  });
  for (const ev of ["pointerup", "pointerleave", "pointercancel", "pointermove"]) el.addEventListener(ev, () => (clearTimeout(timer), ev !== "pointermove" && (holding = false)));
  el.addEventListener("click", (e) => longPressed && (e.preventDefault(), e.stopImmediatePropagation(), (longPressed = false)), true);
  // The long press went on as a drag (Home's tile taken from its menu): no click of its own follows, so the next tap
  // (Edit Home's ×, a folder opened) is the owner's, not that one.
  el.forgetLongPress = () => (longPressed = false);
  return el;
}

// ---------- the loader ----------
// Hewn's glyph, moving (parts.css `.loader`; design/hewn/DESIGN-SYSTEM.md, "The loader"): for a wait that shows nothing
// else. Four places draw it: opening Hewn (boot.js), a tool's screen while its frame loads, a button that waits, and a
// widget on Home its owner refreshed (widgets.js).

/** How long a wait lasts before the loader shows: a quick one doesn't flash it. */
export const LOADER_AFTER_MS = 300;
/** The H's thirteen pixels in the order a pen draws it: the part reads a pixel's place from its position among the rects. */
const LOADER_PIXELS = [[0, 0], [1, 0], [1, 1], [1, 2], [1, 3], [1, 4], [2, 2], [3, 2], [4, 0], [4, 1], [4, 2], [4, 3], [4, 4]];
const loaderGlyph = () => svg("svg", { viewBox: "-0.2 -0.2 5.2 5.2", "aria-hidden": "true" }, LOADER_PIXELS.map(([x, y]) => svg("rect", { x, y, width: 0.8, height: 0.8, rx: 0.08 })));
/** Words for a screen reader go into a status a frame after it's in the page: one that arrives with its text is often not read out. */
const sayLater = (el, words, still) => requestAnimationFrame(() => still() && (el.textContent = words));

/**
 * A wait that shows nothing: once it has lasted LOADER_AFTER_MS (from `since`, a performance.now() time; from now when
 * not given), the loader stands where `place(loader)` puts it, `size` px (the part's own 44 when not given). `place`
 * returns what to take away when the wait ends (a wrapper it made; nothing: the loader itself), or false for a wait
 * that is over. Reduced motion is the part's own: the still H, with its word under it. Returns what ends the wait.
 */
export function loaderAfter(place, { size, since = performance.now() } = {}) {
  let shown = null;
  let over = false;
  const timer = setTimeout(() => {
    const word = h("span", { class: "loader-word" });
    const el = h("span", { class: "loader", role: "status", "aria-label": "Loading", style: { "--size": size ? `${size}px` : null } }, loaderGlyph(), word);
    const placed = place(el);
    if (placed === false) return;
    shown = placed ?? el;
    sayLater(word, "Loading…", () => !over);
  }, Math.max(0, LOADER_AFTER_MS - (performance.now() - since)));
  return () => {
    over = true;
    clearTimeout(timer);
    shown?.remove();
    shown = null;
  };
}

/**
 * A button that waits: disabled and `aria-busy` at once. Once the wait has lasted LOADER_AFTER_MS the loader stands
 * before its words (16 px, the button's own colour: parts.css), in place of a glyph it had there, and the button says
 * `words` ("Installing…"; its own when not given). Neither is read out when it changes, so the words also go into a
 * status of the sheet or page the button is in (`.wait-status`, out of sight; a page's goes when the next is drawn),
 * there before they do and emptied when the wait ends. Returns what ends the wait:
 * - called plainly, the button is itself again (a wait that failed);
 * - with `false` it stays as it waits, for what takes its place (the sheet closes, the page is drawn again).
 * A button that already waits keeps that wait: a second one on it changes nothing, and neither does what ends it.
 */
export function buttonWaits(btn, words) {
  if (btn.getAttribute("aria-busy") === "true") return () => {};
  const was = { disabled: btn.disabled, children: null };
  let status = null;
  let said = "";
  let over = false;
  btn.disabled = true;
  btn.setAttribute("aria-busy", "true");
  const timer = setTimeout(() => {
    if (!btn.isConnected) return;
    was.children = [...btn.childNodes];
    said = words ?? btn.textContent.trim();
    btn.replaceChildren(h("span", { class: "loader", "aria-hidden": "true" }, loaderGlyph()), ...(words ? [words] : was.children.filter((n) => !(n instanceof Element && n.matches(".btn-glyph")))));
    const root = btn.closest("dialog, #app") ?? document.body;
    status = root.querySelector(":scope > .wait-status") ?? root.appendChild(h("div", { class: "wait-status", role: "status" }));
    sayLater(status, said, () => !over);
  }, LOADER_AFTER_MS);
  return (itself = true) => {
    over = true;
    clearTimeout(timer);
    if (status?.textContent === said) status.textContent = "";
    if (!itself) return;
    if (was.children) btn.replaceChildren(...was.children);
    btn.removeAttribute("aria-busy");
    btn.disabled = was.disabled;
  };
}

// ---------- progress blocks and steps ----------

/** Building-blocks progress bar: n cells, the first done ones on, then `live` live ones. */
export function blocks(n, done, { live = 0, failed = false } = {}) {
  return h(
    "div",
    { class: `blocks ${failed ? "fail" : ""}`, style: { "--cols": n === 48 ? 24 : n }, role: "progressbar", "aria-valuemin": 0, "aria-valuemax": n, "aria-valuenow": done },
    Array.from({ length: n }, (_, i) => h("i", { class: i < done ? "on" : i < done + live ? "live" : "" })),
  );
}
export const stepRow = (label, state, meta, detail) => h("li", { class: `step ${state}` }, h("span", {}, label), h("span", { class: "meta" }, meta ?? ""), detail && h("span", { class: "detail" }, detail));
