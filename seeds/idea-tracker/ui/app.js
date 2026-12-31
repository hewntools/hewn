// SPDX-License-Identifier: Apache-2.0
import { STATUSES, LABEL } from "./statuses.js";
import { LIMITS, checkTitle, checkPitch, checkUrl, checkNote, checkTags } from "./validate.js";
import { createFakeBackend } from "./fake.js";
import { leaveSaver, tagList } from "./sheet.js";

// ---- talking to the capability ----
// Latest contract versions, pinned so a later version can't change what the screen sees.
const VERSIONS = { add_idea: 3, update_idea: 3, add_note: 3, delete_note: 1, get_idea: 3, list_ideas: 3, list_tags: 1, delete_idea: 2 };

// ?preview=demo shows sample ideas, ?preview=empty an empty tracker, ?preview=error a tracker
// that can't be reached; none of them touches real data.
const preview = new URLSearchParams(location.search).get("preview");
const PREVIEW_NOTICE = {
  demo: "Preview with sample ideas, where nothing is saved.",
  empty: "Preview of an empty tracker, where nothing is saved.",
  error: "Preview of a tracker that can't be reached, where nothing is saved.",
};
const fake = preview in PREVIEW_NOTICE ? createFakeBackend(preview) : null;

/** One plain line for each action that failed. A load's line sits beside a Try again button. */
const SAID = {
  add_idea: "The idea couldn't be added.",
  list_ideas: "Your ideas couldn't be loaded.",
  list_tags: "Your ideas couldn't be loaded.",
  get_idea: "The idea couldn't be opened.",
  update_idea: "The idea couldn't be saved.",
  add_note: "The note couldn't be added.",
  delete_note: "The note couldn't be deleted.",
  delete_idea: "The idea couldn't be deleted.",
};

async function call(operation, input = {}) {
  if (fake) return fake(operation, input);
  try {
    const r = await fetch("/api/invoke", {
      method: "POST",
      headers: { "content-type": "application/json", "x-hewn-ui": "1" },
      body: JSON.stringify({ operation, input, operationVersion: VERSIONS[operation] }),
    });
    const out = await r.json().catch(() => null);
    if (out && !out.error) return out;
    // The platform's own words (an operation and a raw error) are for the log; the page says one plain line.
    console.warn(operation, out && out.message);
    return { error: (out && out.error) || "BAD_RESPONSE", message: SAID[operation] ?? "That didn't work." };
  } catch {
    return { error: "NETWORK", message: "Couldn't reach Hewn." };
  }
}

// ---- small DOM helpers ----
const $ = (sel) => document.querySelector(sel);

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "value") el.value = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

let uid = 0;
const nextId = (p) => `${p}${++uid}`;

// ---- formatting ----
const rtf = new Intl.RelativeTimeFormat(globalThis.hewn?.locale, { numeric: "auto" });
const dateTime = new Intl.DateTimeFormat(globalThis.hewn?.locale, { dateStyle: "medium", timeStyle: "short", timeZone: globalThis.hewn?.timeZone });
const dateOnly = new Intl.DateTimeFormat(globalThis.hewn?.locale, { dateStyle: "medium", timeZone: globalThis.hewn?.timeZone });

function ago(iso) {
  const t = Date.parse(iso);
  const s = (Date.now() - t) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return rtf.format(-Math.floor(s / 60), "minute");
  if (s < 86400) return rtf.format(-Math.floor(s / 3600), "hour");
  const d = Math.floor(s / 86400);
  if (d < 30) return rtf.format(-d, "day");
  return dateOnly.format(new Date(t));
}

const fullDate = (iso) => dateTime.format(new Date(iso));
const cap = (text) => text.charAt(0).toUpperCase() + text.slice(1);
const dayMonth = new Intl.DateTimeFormat(globalThis.hewn?.locale, { day: "numeric", month: "short", timeZone: globalThis.hewn?.timeZone });
const dayMonthYear = new Intl.DateTimeFormat(globalThis.hewn?.locale, { day: "numeric", month: "short", year: "numeric", timeZone: globalThis.hewn?.timeZone });
/** The year of an instant in the owner's zone, else the browser's. */
const yearOf = (d) => new Intl.DateTimeFormat("en", { year: "numeric", timeZone: globalThis.hewn?.timeZone }).format(d);

// A note's date, the same in every Official App: relative while recent (this week), else a short date ("26 Dec"),
// with the year only when it isn't this year's.
function noteDate(iso) {
  const t = new Date(iso);
  const s = (Date.now() - t.getTime()) / 1000;
  if (s < 60) return "Just now";
  if (s < 3600) return cap(rtf.format(-Math.floor(s / 60), "minute"));
  if (s < 86400) return cap(rtf.format(-Math.floor(s / 3600), "hour"));
  const days = Math.floor(s / 86400);
  if (days < 7) return cap(rtf.format(-days, "day"));
  return (yearOf(t) === yearOf(new Date()) ? dayMonth : dayMonthYear).format(t);
}
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const short = (text, n = 60) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);

function linkLabel(url) {
  try {
    const u = new URL(url);
    return (u.host + u.pathname + u.search).replace(/\/$/, "");
  } catch {
    return url;
  }
}

// ---- feedback ----
// An open sheet is in the top layer, and the page outside it takes no clicks. The toasts' region
// moves into the open sheet and is a popover, shown again with each toast so it comes above
// the sheet: Undo stays in reach.
function raiseToasts(region) {
  const host = document.querySelector("dialog[open]:modal") ?? document.body;
  if (region.parentElement !== host) {
    host.append(region);
    // Back to the page when the sheet closes, so a toast still showing (an Undo) stays in view.
    if (host !== document.body) host.addEventListener("close", () => { document.body.append(region); if (region.children.length) raiseToasts(region); }, { once: true });
  }
  if (!region.showPopover) return;
  if (region.matches(":popover-open")) region.hidePopover();
  region.showPopover();
}

function toast(text, action) {
  const t = h("div", { class: "toast" }, h("span", {}, text));
  if (action) t.append(h("button", { type: "button", class: "sm", onclick: () => { t.remove(); action.run(); } }, action.label));
  $("#toasts").append(t);
  raiseToasts($("#toasts"));
  setTimeout(() => t.remove(), action ? 7000 : 3000);
}

const errorNotice = (res) => h("div", { class: "notice danger" }, res.message || "Something went wrong.");

// ---- building blocks ----

// Wires inline validation to a control and its .hint. Too-long input is flagged while typing;
// a missing required value only after a save attempt. Returns validate(force) -> error | null.
function validated(control, msg, check, hint = "") {
  let showing = false;
  const show = (err) => {
    showing = !!err;
    msg.textContent = err || hint;
    msg.classList.toggle("error", !!err);
    if (err) control.setAttribute("aria-invalid", "true");
    else control.removeAttribute("aria-invalid");
  };
  const validate = (force = false) => {
    const err = check(control.value);
    if (force || showing || (err && control.value.trim())) show(err);
    return err;
  };
  control.addEventListener("input", () => validate());
  show(null);
  return { validate, reset: () => show(null) };
}

function statusPill(status) {
  return h("span", { class: `stage-pill st-${status}` }, LABEL[status] || status);
}

// Small line icons for row facts (notes, link).
const ICONS = {
  note: "M3 2.5h10v8l-3 3H3z M10 13.5v-3h3",
  link: "M6.5 9.5l3-3 M7 4.5l1.2-1.2a2.6 2.6 0 0 1 3.6 3.6L10.6 8 M9 11.5l-1.2 1.2a2.6 2.6 0 0 1-3.6-3.6L5.4 8",
};
function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
  p.setAttribute("d", ICONS[name]);
  svg.append(p);
  return svg;
}

// 1–5 star rating as a radio group: arrows/Home/End move, 1–5 pick, Delete or 0 clears,
// picking the current star again clears it.
function starInput(label, initial, onChange) {
  let value = initial ?? null;
  const labelId = nextId("stars");
  const onKey = (ev) => {
    const k = ev.key;
    let next;
    if (k === "ArrowRight" || k === "ArrowUp") next = Math.min(5, (value || 0) + 1);
    else if (k === "ArrowLeft" || k === "ArrowDown") next = Math.max(1, (value || 2) - 1);
    else if (k === "Home") next = 1;
    else if (k === "End") next = 5;
    else if (/^[1-5]$/.test(k)) next = Number(k);
    else if (k === "0" || k === "Delete" || k === "Backspace") next = null;
    else return;
    ev.preventDefault();
    set(next, true);
  };
  const stars = [1, 2, 3, 4, 5].map((i) => h("button", {
    type: "button", class: "ghost icon-only", role: "radio", "aria-label": plural(i, "star"),
    onclick: () => set(value === i ? null : i, true), onkeydown: onKey,
  }));
  const clear = h("button", { type: "button", class: "ghost sm", onclick: () => set(null, true) }, "Clear");
  function render() {
    stars.forEach((b, ix) => {
      const i = ix + 1;
      const on = value !== null && i <= value;
      b.classList.toggle("on", on);
      b.textContent = on ? "★" : "☆";
      b.setAttribute("aria-checked", String(value === i));
      b.tabIndex = (value ? i === value : i === 1) ? 0 : -1;
    });
    clear.hidden = value === null;
  }
  function set(v, focus) {
    value = v;
    render();
    if (focus) stars[(v || 1) - 1].focus();
    onChange?.(v);
  }
  render();
  const el = h("div", { class: "rating" },
    h("span", { class: "field-label", id: labelId }, label),
    h("div", { class: "row" }, h("div", { class: "stars", role: "radiogroup", "aria-labelledby": labelId }, ...stars), clear),
  );
  return { el, get value() { return value; }, reset: (v = null) => { value = v; render(); } };
}

// Promise-based confirm built on the shared alert dialog.
function askConfirm({ title, text, ok }) {
  const dlg = $("#confirm");
  $("#c-heading").textContent = title;
  $("#c-text").textContent = text;
  $("#c-ok").textContent = ok;
  dlg.returnValue = "";
  dlg.showModal();
  return new Promise((resolve) => dlg.addEventListener("close", () => resolve(dlg.returnValue === "ok"), { once: true }));
}

// ---- state ----
const state = {
  tag: null,
  query: "",
  ideas: [],
  totalIdeas: 0,
  tags: [],
  off: null,
  loaded: false,
};

// ---- quick capture ----
// A title is enough: Add puts the idea in Raw, and its sheet is where the rest is written.
const quick = $("#quick");
const qTitle = $("#q-title");
const qTitleV = validated(qTitle, $("#q-title-msg"), checkTitle);

quick.addEventListener("submit", async (ev) => {
  ev.preventDefault();
  if (qTitleV.validate(true)) { qTitle.focus(); return; }
  const btn = $("#q-submit");
  btn.disabled = true;
  const res = await call("add_idea", { title: qTitle.value.trim(), status: "raw" });
  btn.disabled = false;
  if (res.error) { $("#q-error").replaceChildren(errorNotice(res)); return; }
  $("#q-error").replaceChildren();
  quick.reset();
  qTitleV.reset();
  qTitle.focus();
  toast(`Added “${short(res.result.title)}” to Raw`);
  await refresh();
});

// ---- search and tag: they narrow the cards ----
function renderTagOptions() {
  const sel = $("#f-tag");
  const tags = [...state.tags];
  if (state.tag && !tags.some((t) => t.tag === state.tag)) tags.unshift({ tag: state.tag, count: 0 });
  sel.replaceChildren(h("option", { value: "" }, "Any tag"), ...tags.map((t) => h("option", { value: t.tag }, `${t.tag} (${t.count})`)));
  sel.value = state.tag || "";
  $("#tag-options").replaceChildren(...state.tags.map((t) => h("option", { value: t.tag })));
}

function clearFilters() {
  state.tag = null;
  state.query = "";
  $("#search").value = "";
  $("#f-tag").value = "";
  refresh();
}

$("#f-tag").addEventListener("change", (ev) => { state.tag = ev.target.value || null; refresh(); });
let searchTimer = null;
$("#search").addEventListener("input", (ev) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { state.query = ev.target.value.trim(); refresh(); }, 200);
});

// ---- the board ----
// One column per stage on the way; Parked and Killed sit below as chips that open their lists. Every column, and
// an open list, takes a dropped card.
const BOARD = ["raw", "exploring", "validating", "active", "shipped"];
const OFF = ["parked", "killed"];
const boardWrap = $("#board-wrap");
let refreshSeq = 0;

async function refresh() {
  const seq = ++refreshSeq;
  boardWrap.setAttribute("aria-busy", "true");
  const f = {};
  if (state.tag) f.tag = state.tag;
  if (state.query) f.query = state.query;
  const results = await Promise.all([
    call("list_ideas", { ...f, status: STATUSES, sort: "rating", limit: 500 }),
    call("list_ideas", { status: STATUSES, limit: 1 }),
    call("list_tags", {}),
  ]);
  if (seq !== refreshSeq) return;
  boardWrap.setAttribute("aria-busy", "false");
  const failed = results.find((r) => r.error);
  if (failed) { renderBoardError(failed); return; }
  const [list, all, tags] = results.map((r) => r.result);
  Object.assign(state, { ideas: list.ideas, totalIdeas: all.total, tags: tags.tags, loaded: true });
  renderTagOptions();
  renderBoard();
}

function renderBoardError(res) {
  $("#off").replaceChildren();
  $("#off-list").replaceChildren();
  // One line and its Try again beside it, as the other apps' load notices.
  boardWrap.replaceChildren(h("div", { class: "notice danger" },
    h("span", { class: "grow" }, res.message),
    h("button", { type: "button", class: "sm", onclick: refresh }, "Try again"),
  ));
}

// Best first, as list_ideas sorts them: rated before unrated, higher before lower, the last changed first.
const rank = (i) => i.rating ?? 0;
const best = (a, b) => rank(b) - rank(a) || (b.updated_at > a.updated_at ? 1 : b.updated_at < a.updated_at ? -1 : 0);
const inStage = (s) => state.ideas.filter((i) => i.status === s).sort(best);

function renderBoard() {
  const filtered = !!state.tag || !!state.query;
  $("#filters").hidden = !state.totalIdeas;
  $("#sbar").hidden = !state.ideas.length;
  if (!state.totalIdeas) {
    $("#off").replaceChildren();
    $("#off-list").replaceChildren();
    boardWrap.replaceChildren(h("div", { class: "first-run" },
      bulbGlyph(),
      h("strong", {}, "No ideas yet"),
      h("p", {}, "A title is enough, and new ideas start in Raw."),
      h("button", { type: "button", class: "primary", onclick: () => qTitle.focus() }, "Add an idea"),
    ));
    return;
  }
  if (!state.ideas.length && filtered) {
    $("#off").replaceChildren();
    $("#off-list").replaceChildren();
    boardWrap.replaceChildren(h("div", { class: "empty" },
      h("strong", {}, "No ideas match"),
      h("button", { type: "button", onclick: clearFilters }, "Clear the search"),
    ));
    return;
  }
  boardWrap.replaceChildren(h("div", { class: "cols", id: "cols" }, ...BOARD.map((s) => lane(s))));
  if (state.off && !OFF.includes(state.off)) state.off = null;
  $("#off").replaceChildren(...OFF.map((s) => {
    const n = inStage(s).length;
    return h("button", {
      type: "button", class: `chip plain st-${s}`, "data-drop": s, "aria-pressed": String(state.off === s),
      "aria-controls": "off-list", onclick: () => { state.off = state.off === s ? null : s; renderBoard(); },
    }, h("i", { class: "sq", "aria-hidden": "true" }), `${LABEL[s]} ${n}`);
  }));
  $("#off-list").replaceChildren(state.off ? lane(state.off, true) : "");
  syncScrollBar();
}

function lane(s, off = false) {
  const ideas = inStage(s);
  return h("section", { class: `lane st-${s}${off ? " off-lane" : ""}`, "data-drop": s, "aria-label": LABEL[s] },
    h("h2", {}, h("i", { "aria-hidden": "true" }), LABEL[s], h("span", { class: "n" }, String(ideas.length))),
    h("div", { class: "cards" }, ...ideas.map(card)),
    // An empty column says it's empty: the line says what it's for (on a phone, ⋯ on an idea has Move to Parked too).
    off && !ideas.length ? h("p", { class: "lane-empty" }, `Drop a card here to ${s === "killed" ? "kill" : "park"} it.`) : "",
  );
}

const MAX_CARD_TAGS = 3;

function card(idea) {
  const r = idea.rating;
  const meta = [
    r ? h("span", { class: "st", "aria-label": `${r} of 5 stars` }, "★".repeat(r), h("i", { "aria-hidden": "true" }, "★".repeat(5 - r))) : null,
    ...idea.tags.slice(0, MAX_CARD_TAGS).map((t) => h("span", { class: "tg" }, t)),
    idea.tags.length > MAX_CARD_TAGS ? h("span", { class: "tg" }, `+${idea.tags.length - MAX_CARD_TAGS}`) : null,
  ].filter(Boolean);
  const el = h("button", { type: "button", class: "icard", "data-id": idea.id, "aria-label": `Open ${idea.title}, ${LABEL[idea.status]}` },
    h("span", { class: "it" }, idea.title),
    meta.length ? h("span", { class: "im" }, ...meta) : null,
  );
  el.addEventListener("click", () => {
    if (drag.justDropped) return;
    location.hash = `idea=${encodeURIComponent(idea.id)}`;
  });
  el.addEventListener("pointerdown", (ev) => press(ev, idea, el));
  el.addEventListener("contextmenu", (ev) => { if (drag.press || drag.active) ev.preventDefault(); });
  return el;
}

// On a phone the columns scroll sideways, one at a time, with a small bar under them that shows where you are.
function syncScrollBar() {
  const bar = $("#sbar > i");
  const w = boardWrap.scrollWidth;
  const show = w > boardWrap.clientWidth + 1;
  $("#sbar").classList.toggle("on", show);
  if (!show) return;
  bar.style.width = `${(boardWrap.clientWidth / w) * 100}%`;
  bar.style.marginLeft = `${(boardWrap.scrollLeft / w) * 100}%`;
}
boardWrap.addEventListener("scroll", syncScrollBar, { passive: true });
window.addEventListener("resize", syncScrollBar);

// ---- dragging a card ----
// A mouse drags once it has moved a few pixels; a finger after a short press, so a swipe still scrolls the
// columns. The card fades in place, a copy follows the pointer, and the column under it shows a dashed slot where
// the card will sit: best first, so not always where the pointer is. A chip (Parked, Killed) lights up instead.
const drag = { press: null, active: null, justDropped: false, frame: 0 };

function press(ev, idea, el) {
  if (ev.button !== 0 || drag.active) return;
  const touch = ev.pointerType !== "mouse";
  const p = { idea, el, id: ev.pointerId, x: ev.clientX, y: ev.clientY, touch, ready: !touch, timer: 0 };
  if (touch) p.timer = setTimeout(() => { if (drag.press === p) { p.ready = true; begin(p.x, p.y); } }, 350);
  drag.press = p;
}

function begin(x, y) {
  const p = drag.press;
  const r = p.el.getBoundingClientRect();
  const ghost = p.el.cloneNode(true);
  ghost.classList.add("ghost");
  ghost.removeAttribute("data-id");
  ghost.setAttribute("aria-hidden", "true");
  ghost.style.width = `${r.width}px`;
  document.body.append(ghost);
  p.el.classList.add("origin");
  document.body.classList.add("dragging");
  drag.active = { ...p, ghost, dx: x - r.left, dy: y - r.top, h: r.height, x, y, target: null, slot: null };
  try { p.el.setPointerCapture(p.id); } catch {}
  if (navigator.vibrate && p.touch) navigator.vibrate(10);
  place(x, y);
  drag.frame = requestAnimationFrame(tick);
}

function place(x, y) {
  const a = drag.active;
  a.x = x; a.y = y;
  a.ghost.style.left = `${x - a.dx}px`;
  a.ghost.style.top = `${y - a.dy}px`;
  const hit = document.elementFromPoint(x, y)?.closest("[data-drop]") ?? null;
  target(hit);
}

// Near an edge, the columns (or the page) scroll on, so a card reaches a column out of sight.
function tick() {
  const a = drag.active;
  if (!a) return;
  const wr = boardWrap.getBoundingClientRect();
  let moved = false;
  if (boardWrap.scrollWidth > boardWrap.clientWidth && a.y > wr.top && a.y < wr.bottom) {
    if (a.x < wr.left + 36) { boardWrap.scrollLeft -= 12; moved = true; }
    else if (a.x > wr.right - 36) { boardWrap.scrollLeft += 12; moved = true; }
  }
  if (a.y < 40) { window.scrollBy(0, -12); moved = true; }
  else if (a.y > window.innerHeight - 40) { window.scrollBy(0, 12); moved = true; }
  if (moved) place(a.x, a.y);
  drag.frame = requestAnimationFrame(tick);
}

function target(hit) {
  const a = drag.active;
  const s = hit?.dataset.drop ?? null;
  const into = s && s !== a.idea.status ? hit : null;
  if (into === a.target && (!into || !into.classList.contains("lane") || a.slot)) return;
  a.target?.classList.remove("over");
  a.slot?.remove();
  a.slot = null;
  a.target = into;
  if (!into) return;
  into.classList.add("over");
  if (!into.classList.contains("lane")) return;
  // The slot goes where the card will sit once it's there: among this stage's ideas, best first.
  const others = inStage(s);
  const at = others.findIndex((o) => best(a.idea, o) <= 0);
  const cards = into.querySelector(".cards");
  a.slot = h("div", { class: "slot", "aria-hidden": "true" });
  a.slot.style.height = `${a.h}px`;
  cards.insertBefore(a.slot, at < 0 ? null : cards.children[at] ?? null);
}

function finish(drop) {
  const a = drag.active;
  clearTimeout(drag.press?.timer);
  drag.press = null;
  if (!a) return;
  cancelAnimationFrame(drag.frame);
  drag.active = null;
  a.ghost.remove();
  a.slot?.remove();
  a.target?.classList.remove("over");
  a.el.classList.remove("origin");
  document.body.classList.remove("dragging");
  // The click that follows a drop isn't a tap on the card.
  drag.justDropped = true;
  setTimeout(() => { drag.justDropped = false; }, 0);
  const to = drop ? a.target?.dataset.drop : null;
  if (to && to !== a.idea.status) moveTo(a.idea, to);
}

document.addEventListener("pointermove", (ev) => {
  const p = drag.press;
  if (!p || ev.pointerId !== p.id) return;
  if (drag.active) { place(ev.clientX, ev.clientY); return; }
  if (Math.hypot(ev.clientX - p.x, ev.clientY - p.y) < 6) return;
  // A finger that moves before the press is long enough is scrolling.
  if (!p.ready) { clearTimeout(p.timer); drag.press = null; return; }
  begin(ev.clientX, ev.clientY);
});
document.addEventListener("pointerup", (ev) => { if (drag.press && ev.pointerId === drag.press.id) finish(true); });
document.addEventListener("pointercancel", (ev) => { if (drag.press && ev.pointerId === drag.press.id) finish(false); });
document.addEventListener("keydown", (ev) => { if (ev.key === "Escape" && drag.active) { ev.preventDefault(); finish(false); } });
// While a card is held, a finger moves it and doesn't scroll the page.
document.addEventListener("touchmove", (ev) => { if (drag.active) ev.preventDefault(); }, { passive: false });

async function moveTo(idea, status) {
  const was = { status: idea.status, updated_at: idea.updated_at };
  Object.assign(idea, { status, updated_at: new Date().toISOString() });
  renderBoard();
  const res = await call("update_idea", { id: idea.id, status });
  if (res.error) {
    Object.assign(idea, was);
    renderBoard();
    toast(`Couldn't move “${short(idea.title)}”.`);
    return;
  }
  refresh();
}

// Idea Tracker's bulb (its icon.svg), drawn as Hewn draws a glyph: separate pixels, 0.8 of a cell.
function bulbGlyph() {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "-0.2 -0.2 5.2 5.2");
  svg.setAttribute("class", "glyph");
  svg.setAttribute("fill", "currentColor");
  svg.setAttribute("aria-hidden", "true");
  ".###./#####/.###./...../.###.".split("/").forEach((line, y) => [...line].forEach((c, x) => {
    if (c !== "#") return;
    const r = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    for (const [k, v] of Object.entries({ x, y, width: 0.8, height: 0.8, rx: 0.08 })) r.setAttribute(k, String(v));
    svg.append(r);
  }));
  return svg;
}

// ---- idea detail (dialog) ----
const dlg = $("#detail");
const body = $("#detail-body");
const detail = { id: null, data: null, form: null, openedByNav: false, closing: false };

// #idea=<id> opens an idea; so does a bare #<id>, the place the widget's best bet opens.
function routeId() {
  const m = location.hash.match(/^#idea=(.+)$/) ?? location.hash.match(/^#([a-z0-9][a-z0-9-]{0,39})$/);
  return m ? decodeURIComponent(m[1]) : null;
}

window.addEventListener("hashchange", () => {
  const id = routeId();
  if (id) { detail.openedByNav = true; openIdea(id); }
  else if (dlg.open) closeDetail(true);
});

function closeButton() {
  return h("button", { type: "button", class: "ghost sm", onclick: () => requestClose() }, "Close");
}

async function openIdea(id) {
  detail.id = id;
  detail.data = null;
  detail.form = null;
  body.replaceChildren(
    h("div", { class: "row between" }, h("h2", { id: "d-heading" }, "Idea"), closeButton()),
    h("div", { class: "skeleton sk-row" }),
    h("div", { class: "skeleton sk-block" }),
    h("div", { class: "skeleton sk-row" }),
  );
  if (!dlg.open) dlg.showModal();
  const res = await call("get_idea", { id });
  if (detail.id !== id) return;
  if (res.error) {
    body.replaceChildren(
      h("div", { class: "row between" }, h("h2", { id: "d-heading" }, "Idea"), closeButton()),
      errorNotice(res),
      h("div", { class: "row" }, h("button", { type: "button", onclick: () => openIdea(id) }, "Try again")),
    );
    return;
  }
  renderDetail(res.result);
}

// Esc and Close: a field being edited is left first, so it saves (#666: every field saves when it's left).
async function requestClose() {
  if (dlg.contains(document.activeElement)) document.activeElement.blur();
  closeDetail();
}

dlg.addEventListener("cancel", () => {
  if (dlg.contains(document.activeElement)) document.activeElement.blur();
});

function closeDetail(fromNav = false) {
  detail.closing = true;
  if (dlg.open) dlg.close();
  detail.closing = false;
  if (!fromNav && routeId()) {
    if (detail.openedByNav) history.back();
    else history.replaceState(null, "", location.pathname + location.search);
  }
  const id = detail.id;
  detail.id = null;
  detail.form = null;
  detail.openedByNav = false;
  if (id) document.querySelector(`a.idea-title[href="#idea=${CSS.escape(encodeURIComponent(id))}"]`)?.focus();
}

dlg.addEventListener("close", () => { if (!detail.closing && detail.id) closeDetail(); });

// Hewn's pixel ⋯: three pixels across the middle of a 5×5 cell.
function moreGlyph() {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 5 5");
  svg.setAttribute("class", "btn-glyph");
  svg.setAttribute("shape-rendering", "crispEdges");
  svg.setAttribute("aria-hidden", "true");
  for (const x of [0, 2, 4]) {
    const r = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    for (const [k, v] of Object.entries({ x, y: 2, width: 1, height: 1 })) r.setAttribute(k, String(v));
    svg.append(r);
  }
  return svg;
}

// A field that saves when it's left (#666): no Save button, nothing says it saved. One that couldn't save turns red,
// with why, and Try again when trying again could help. Saves go one after another.
const saving = { tail: Promise.resolve() };
function saveOnLeave(field, { read, save, now = false }) {
  const line = h("div", { class: "field-error", "aria-live": "polite" });
  const run = leaveSaver({
    read, save, queue: saving,
    show: {
      clear: () => { field.classList.remove("failed"); line.remove(); },
      fail: (message, retry) => {
        field.classList.add("failed");
        line.replaceChildren(h("span", {}, message), retry ? h("button", { type: "button", onclick: () => retry() }, "Try again") : "");
        field.append(line);
      },
      // The sheet closed (Esc, Close) or moved on before the save came back.
      gone: () => !field.isConnected || !field.closest("dialog[open]"),
      lost: () => toast("A change didn't save, so open the idea and try again."),
    },
  });
  if (!now) field.addEventListener("focusout", (e) => { if (!field.contains(e.relatedTarget)) run(); });
  return run;
}

// Tags in one box: a chip each (its × takes it off), then the input that adds one. Enter or a comma adds;
// Backspace in the empty input takes off the last.
function boxedTags(initial, onError) {
  const list = tagList(initial);
  const input = h("input", { type: "text", list: "tag-options", placeholder: "Add a tag", "aria-label": "Add a tag", enterkeyhint: "enter", autocomplete: "off" });
  const box = h("div", { class: "tag-box" });
  const render = () => box.replaceChildren(...list.tags.map((t) => h("button", {
    type: "button", class: "chip plain", "aria-label": `Remove tag ${t}`,
    onclick: () => { list.remove(t); render(); input.focus(); },
  }, t, h("span", { class: "x", "aria-hidden": "true" }, "×"))), input);
  // What's typed is added, and the input empties, only when every tag in it is good. Returns the error.
  const add = () => {
    const err = list.add(input.value);
    if (!err) { input.value = ""; render(); input.focus(); }
    return err;
  };
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && !ev.isComposing && input.value.trim()) { ev.preventDefault(); onError(add()); }
    else if (ev.key === "Backspace" && !input.value && list.tags.length) { list.pop(); render(); input.focus(); }
  });
  input.addEventListener("input", (ev) => { if (input.value.includes(",") || ev.inputType === "insertReplacementText") onError(add()); });
  render();
  return { box, input, value: () => { const err = input.value.trim() ? add() : null; if (err) throw new Error(err); return list.tags; }, reset: (l) => { list.reset(l); render(); } };
}

function renderDetail(d) {
  detail.data = d;
  const head = h("div", { class: "stack" });
  const heading = h("h2", { id: "d-heading", class: "long" }, d.title);
  // Where the idea is on its way from raw to shipped: a tap on a stage moves it there. Parked and killed sit off the
  // path (the ⋯ menu moves it there), and show as a pill.
  const FLOW = ["raw", "exploring", "validating", "active", "shipped"];
  const setStatus = async (status) => {
    const res = await call("update_idea", { id: d.id, status });
    if (res.error) { toast("Couldn't move it."); return; }
    refresh();
    if (detail.id !== d.id) return;
    detail.data = res.result;
    renderHead();
    renderMenu();
  };
  const renderHead = () => {
    const cur = detail.data.status;
    const at = FLOW.indexOf(cur);
    head.replaceChildren(
      h("div", { class: `track st-${cur}`, role: "group", "aria-label": "Stage" },
        ...FLOW.map((s, i) => h("button", { type: "button", class: at >= 0 && i < at ? "done" : i === at ? "now" : "", "aria-pressed": String(i === at), onclick: () => { if (s !== detail.data.status) setStatus(s); } }, h("span", {}, LABEL[s])))),
      h("div", { class: "d-sub" },
        at < 0 ? statusPill(cur) : "",
        h("span", {
          // copy-ok-sentences: a tooltip, where details go
          title: `Since ${fullDate(detail.data.status_changed_at)}. Added ${fullDate(detail.data.created_at)}.`,
        },
          `${LABEL[cur]} since ${ago(detail.data.status_changed_at)}, added ${ago(detail.data.created_at)}.`),
      ),
    );
  };
  renderHead();

  // The fields: each saves when it's left.
  const save = async (patch) => {
    const res = await call("update_idea", { id: d.id, ...patch });
    if (res.error) return res;
    // The list refreshes even when the sheet closed meanwhile: Esc or Close starts the save, then closes.
    refresh();
    if (detail.id === d.id) {
      detail.data = res.result;
      heading.textContent = res.result.title;
      renderHead();
      renderMenu();
      renderLink();
    }
    return res;
  };
  const checked = (check, raw) => { const err = check(raw); if (err) throw new Error(err); return raw.trim(); };
  const field = (label, control, cls = "") => h("label", { class: `field ${cls}`.trim() }, h("span", { class: "label" }, label), control);
  const title = h("input", { type: "text", value: d.title, required: true, maxlength: String(LIMITS.title), autocomplete: "off" });
  const pitch = h("textarea", { rows: 2, maxlength: String(LIMITS.pitch) });
  pitch.value = d.pitch || "";
  const url = h("input", { type: "url", inputmode: "url", value: d.url || "", placeholder: "https://", autocomplete: "off" });
  const openLink = h("span", { class: "open-link" });
  const renderLink = () => openLink.replaceChildren(detail.data.url
    ? h("a", { href: detail.data.url, target: "_blank", rel: "noopener noreferrer" }, `Open ${linkLabel(detail.data.url)}`)
    : "");
  renderLink();
  const fTitle = field("Title", title, "full");
  const fPitch = field("Pitch", pitch, "full");
  const fUrl = h("div", { class: "field" }, h("label", { class: "label-row" }, h("span", { class: "field-label" }, "Link"), openLink), url);
  url.setAttribute("aria-label", "Link");
  // One error line at a time; a good add takes it away.
  const tagErr = (err) => {
    fTags.querySelector(".field-error")?.remove();
    fTags.classList.toggle("failed", !!err);
    if (err) fTags.append(h("div", { class: "field-error" }, err));
  };
  const tags = boxedTags(d.tags, tagErr);
  const fTags = h("div", { class: "field full" }, h("span", { class: "field-label" }, "Tags"), tags.box);
  const fRating = h("div", { class: "field" });
  let saveRating = () => {};
  const rating = starInput("Rating", d.rating, () => saveRating());
  saveRating = saveOnLeave(fRating, { read: () => rating.value ?? null, save: (r) => save({ rating: r }), now: true });
  rating.el.querySelector(".row > button.ghost.sm")?.remove(); // tapping the same star again clears it
  fRating.append(...rating.el.childNodes);

  saveOnLeave(fTitle, { read: () => checked(checkTitle, title.value.replace(/[\r\n]+/g, " ")), save: (v) => save({ title: v }) });
  saveOnLeave(fPitch, { read: () => checked(checkPitch, pitch.value), save: (v) => save({ pitch: v }) });
  saveOnLeave(fUrl, { read: () => checked(checkUrl, url.value), save: (v) => save({ url: v }) });
  saveOnLeave(fTags, {
    read: () => { tagErr(null); const v = tags.value(); const err = checkTags(v); if (err) throw new Error(err); return v; },
    save: (v) => save({ tags: v }),
  });

  const form = h("form", { class: "form-grid", novalidate: true, autocomplete: "off", "aria-label": "Idea", onsubmit: (ev) => ev.preventDefault() },
    fTitle, fPitch, fUrl, fRating, fTags);

  // Notes: a row each, newest first, its ✕ deletes it at once (Undo in the toast). The box above them adds one with Enter.
  const notesWrap = h("div", { class: "stack d-section" });
  const noteBox = h("textarea", { rows: 1, class: "add-line", placeholder: "Add a note", "aria-label": "Add a note", maxlength: String(LIMITS.note), enterkeyhint: "done" });
  const fNote = h("div", { class: "field" }, noteBox);
  const addNote = async (body) => {
    const res = await call("add_note", { id: d.id, body });
    if (!res.error) refresh();
    if (detail.id !== d.id) return res;
    if (!res.error) {
      detail.data = { ...detail.data, notes: res.result.notes, note_count: res.result.note_count, updated_at: res.result.updated_at };
      renderNotes();
    }
    return res;
  };
  noteBox.addEventListener("keydown", async (ev) => {
    if (ev.key !== "Enter" || ev.shiftKey || ev.isComposing) return;
    ev.preventDefault();
    const body = noteBox.value.trim();
    if (!body || noteBox.disabled) return;
    fNote.classList.remove("failed");
    fNote.querySelector(".field-error")?.remove();
    const err = checkNote(body);
    if (err) { fNote.classList.add("failed"); fNote.append(h("div", { class: "field-error" }, err)); return; }
    noteBox.disabled = true;
    const res = await addNote(body);
    noteBox.disabled = false;
    if (res.error) {
      fNote.classList.add("failed");
      fNote.append(h("div", { class: "field-error" }, h("span", {}, "Couldn't add it."), h("button", { type: "button", onclick: () => noteBox.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" })) }, "Try again")));
    } else noteBox.value = "";
    noteBox.focus();
  });

  function renderNotes() {
    const notes = detail.data.notes;
    notesWrap.replaceChildren(
      h("h3", {}, "Notes", notes.length ? h("span", { class: "n" }, String(notes.length)) : null),
      // Newest first, so the box that adds one is on top (sketch B).
      fNote,
      notes.length
        ? h("ul", { class: "list notes" }, ...notes.map((n, ix) => h("li", {},
            h("div", { class: "grow long" },
              h("div", { class: "pre" }, n.body),
              h("div", { class: "note-when" }, h("span", { title: fullDate(n.created_at) }, noteDate(n.created_at))),
            ),
            h("button", { type: "button", class: "del-x", "aria-label": `Delete the note from ${fullDate(n.created_at)}`, onclick: () => deleteNote(n, ix) }),
          )))
        : "",
    );
  }

  async function deleteNote(n, ix) {
    const res = await call("delete_note", { id: d.id, note_id: n.id });
    if (detail.id !== d.id) return;
    if (res.error) { toast("Couldn't delete the note."); return; }
    const notes = detail.data.notes.filter((x) => x.id !== n.id);
    detail.data = { ...detail.data, notes, note_count: notes.length };
    renderNotes();
    const buttons = notesWrap.querySelectorAll("ul.list .del-x");
    (buttons[Math.min(ix, buttons.length - 1)] || noteBox).focus();
    // Undo puts its words back, as a note of now.
    toast("Note deleted", { label: "Undo", run: async () => { if (detail.id === d.id) await addNote(n.body); else await call("add_note", { id: d.id, body: n.body }); } });
    refresh();
  }

  // The ⋯ menu: back to its stage when it's parked or killed, off the path (Parked, Killed), and the idea's delete,
  // named and asking first.
  const menu = h("div", { class: "menu more-menu", role: "menu", hidden: true });
  const moreBtn = h("button", { type: "button", class: "ghost sm icon-only", id: "d-more", "aria-haspopup": "menu", "aria-expanded": "false", "aria-label": "More" }, moreGlyph());
  const showMenu = (on) => { menu.hidden = !on; moreBtn.setAttribute("aria-expanded", String(on)); };
  const moveItem = (s, words) => h("button", { type: "button", class: "menu-item", role: "menuitem", onclick: () => { showMenu(false); setStatus(s); } }, words);
  const renderMenu = () => {
    const back = detail.data.stage_before;
    menu.replaceChildren(
      back && (detail.data.status === "parked" || detail.data.status === "killed") ? moveItem(back, `Move back to ${LABEL[back]}`) : "",
      ...["parked", "killed"].filter((s) => s !== detail.data.status).map((s) => moveItem(s, `Move to ${LABEL[s]}`)),
      h("hr"),
      h("button", { type: "button", class: "menu-item danger named", role: "menuitem", onclick: () => { showMenu(false); deleteIdea(); } },
        h("span", {}, "Delete\u00a0"), h("span", { class: "cut" }, detail.data.title), h("span", {}, "…")),
    );
  };
  renderMenu();
  moreBtn.addEventListener("click", (ev) => { ev.stopPropagation(); showMenu(menu.hidden); if (!menu.hidden) menu.querySelector("button")?.focus(); });
  menu.addEventListener("keydown", (ev) => { if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); showMenu(false); moreBtn.focus(); } });
  // One listener for the sheet, whichever idea it shows.
  if (detail.closeMenu) body.removeEventListener("click", detail.closeMenu);
  detail.closeMenu = (ev) => { if (!menu.contains(ev.target) && ev.target !== moreBtn) showMenu(false); };
  body.addEventListener("click", detail.closeMenu);

  async function deleteIdea() {
    const n = detail.data.notes.length;
    const ok = await askConfirm({
      title: `Delete “${short(detail.data.title, 80)}”?`,
      text: n ? (n === 1 ? "The one note on it is deleted too." : `All ${n} notes on it are deleted too.`) : "",
      ok: "Delete",
    });
    if (!ok) return;
    const res = await call("delete_idea", { id: d.id });
    if (detail.id !== d.id) return;
    if (res.error) { toast("Couldn't delete the idea."); return; }
    const t = detail.data.title;
    closeDetail();
    toast(`“${short(t)}” deleted`);
    refresh();
  }

  detail.form = { dirty: () => false };

  renderNotes();
  body.replaceChildren(
    h("div", { class: "row between start" },
      h("div", { class: "long grow" }, heading),
      h("span", { class: "more-wrap" }, moreBtn, menu),
      closeButton()),
    head,
    form,
    notesWrap,
  );
  title.focus();
}

// ---- start ----
if (fake) {
  $("main").prepend(h("div", { class: "notice info" }, PREVIEW_NOTICE[preview]));
}
refresh();
if (routeId()) openIdea(routeId());
