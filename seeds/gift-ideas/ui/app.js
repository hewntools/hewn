// SPDX-License-Identifier: Apache-2.0
// Gift ideas UI: the gift year ring, what's coming up, quick "Save idea", people and a person sheet.
import { linkHtml } from "./link.js";
import { birthdayValue, dayFirst, priceText } from "./birthday.js";

const WINDOW_DAYS = 90;
const YEAR_DAYS = 366;
const DAY = 86400000;

const $ = (sel, root = document) => root.querySelector(sel);

/** One plain line for each action that failed. */
const SAID = {
  list_people: "Your people couldn't be loaded.",
  upcoming: "Your people couldn't be loaded.",
  get_prepared: "Your people couldn't be loaded.",
  get_person: "This person couldn't be loaded.",
  add_person: "The person couldn't be added.",
  update_person: "The change couldn't be saved.",
  delete_person: "The person couldn't be deleted.",
  add_gift: "The idea couldn't be saved.",
  update_gift: "The idea couldn't be changed.",
  delete_gift: "The idea couldn't be deleted.",
  add_note: "The note couldn't be saved.",
  delete_note: "The note couldn't be deleted.",
  save_suggestion: "The idea couldn't be saved.",
  suggest_gifts: "Suggestions couldn't be made.",
};
/**
 * modelTrouble's lines in src/index.ts that say where to fix it, or that a preview has no model: they show as they
 * are. Any other failed call, "Suggestions need a model, and none is available here." included, says SAID's line.
 */
const MODEL_LINE = /^(Suggestions need a model(\. Add| that's set up)|This month's model budget is spent|Suggestions aren't available in a preview)/;

async function call(operation, input = {}, operationVersion = 1) {
  let res;
  try {
    const r = await fetch("/api/invoke", {
      method: "POST",
      headers: { "content-type": "application/json", "x-hewn-ui": "1" },
      body: JSON.stringify({ operation, input, operationVersion }),
    });
    res = await r.json();
  } catch {
    throw new Error("Couldn't connect.");
  }
  if (res && res.error) {
    // The platform's own words (an operation and a raw error) are for the log; the page says one plain line.
    console.warn(operation, res.message);
    const said = String(res.message ?? "").replace(/^[\w-]+(?:\/[\w-]+)?@\d+ failed: /, "");
    throw new Error(operation === "suggest_gifts" && MODEL_LINE.test(said) ? said : SAID[operation] ?? "That didn't work.");
  }
  return res.result;
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

/** Today in the owner's zone (Settings › General), else the browser's. */
function localToday() {
  const parts = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: globalThis.hewn?.timeZone }).formatToParts(new Date());
  return ["year", "month", "day"].map((t) => parts.find((p) => p.type === t).value).join("-");
}

const dateFmt = new Intl.DateTimeFormat(globalThis.hewn?.locale, { weekday: "short", day: "numeric", month: "short" });
const longTodayFmt = new Intl.DateTimeFormat(globalThis.hewn?.locale, { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
const monthDayFmt = new Intl.DateTimeFormat(globalThis.hewn?.locale, { day: "numeric", month: "long", timeZone: "UTC" });
const shortMonthDayFmt = new Intl.DateTimeFormat(globalThis.hewn?.locale, { day: "numeric", month: "short", timeZone: "UTC" });
const monthShortFmt = new Intl.DateTimeFormat(globalThis.hewn?.locale, { month: "short", timeZone: "UTC" });
const weekdayFmt = new Intl.DateTimeFormat(globalThis.hewn?.locale, { weekday: "long", timeZone: "UTC" });
const noteRtf = new Intl.RelativeTimeFormat(globalThis.hewn?.locale, { numeric: "auto" });
const noteDayMonth = new Intl.DateTimeFormat(globalThis.hewn?.locale, { day: "numeric", month: "short", timeZone: "UTC" });
const noteDayMonthYear = new Intl.DateTimeFormat(globalThis.hewn?.locale, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

// A note's date, the same in every Official App: relative while recent (this week), else a short date ("26 Dec"),
// with the year only when it isn't this year's.
function noteDate(iso) {
  const days = Math.round((utcOf(localToday()) - utcOf(iso)) / 86400000);
  if (days >= 0 && days < 7) { const w = noteRtf.format(-days, "day"); return w.charAt(0).toUpperCase() + w.slice(1); }
  return (iso.slice(0, 4) === localToday().slice(0, 4) ? noteDayMonth : noteDayMonthYear).format(new Date(utcOf(iso)));
}

const MONTHS = Array.from({ length: 12 }, (_, i) =>
  new Intl.DateTimeFormat(globalThis.hewn?.locale, { month: "long", timeZone: "UTC" }).format(new Date(Date.UTC(2000, i, 1))));

function utcOf(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

function formatDate(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return dateFmt.format(new Date(y, m - 1, d));
}

function formatBirthday(b) {
  if (!b) return "";
  const parts = b.split("-").map(Number);
  const [m, d] = parts.length === 3 ? [parts[1], parts[2]] : parts;
  const md = monthDayFmt.format(new Date(Date.UTC(2000, m - 1, d)));
  return parts.length === 3 ? `${md} ${parts[0]}` : md;
}

function daysText(n) {
  if (n === 0) return "today";
  if (n === 1) return "tomorrow";
  return `in ${n} days`;
}

function farText(n) {
  if (n < 60) return daysText(n);
  const months = Math.round(n / 30.44);
  return `in ${months} months`;
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// ---------------------------------------------------------------- gift box glyph

const GLYPH = `<rect x="1.5" y="5" width="13" height="9.5" rx="2"/><path class="rib" d="M8 5v9.5M1.5 9h13"/><path class="bow" d="M8 5C6.2 1.6 3 2.4 4.6 5M8 5c1.8-3.4 5-2.6 3.4 0"/>`;

/** State classes for one occasion: bought, ideas, or nothing yet (amber when it's close). */
function stateOf(u) {
  if (u.ready === "bought") return "g-bought";
  if (u.ready === "ideas") return "g-ideas";
  return u.days_until <= 21 ? "g-none g-soon" : "g-none";
}

function box(state) {
  return `<svg class="box ${state}" viewBox="0 0 16 16" aria-hidden="true">${GLYPH}</svg>`;
}

function statusText(u) {
  if (u.ready === "bought") return u.bought_count > 1 ? `${u.bought_count} bought` : "Bought";
  if (u.ready === "ideas") return plural(u.idea_count, "idea", "ideas");
  return u.suggestion_count ? `Nothing yet, ${plural(u.suggestion_count, "suggestion", "suggestions")} ready` : "Nothing yet";
}

// ---------------------------------------------------------------- small helpers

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

function toast(message, action) {
  const region = $("#toasts");
  const el = document.createElement("div");
  el.className = "toast";
  el.innerHTML = `<span>${esc(message)}</span>`;
  if (action) {
    const b = document.createElement("button");
    b.className = "sm";
    b.textContent = action.label;
    b.addEventListener("click", () => { el.remove(); action.run(); });
    el.append(b);
  }
  region.append(el);
  raiseToasts(region);
  setTimeout(() => el.remove(), action ? 7000 : 3500);
}

function showError(form, message, fields = []) {
  const box = $("[data-error]", form);
  box.textContent = message;
  box.classList.remove("hidden");
  markBirthday(form, fields);
}

function clearError(form) {
  const box = $("[data-error]", form);
  box.textContent = "";
  box.classList.add("hidden");
  markBirthday(form, []);
}

/** Turns red only the birthday boxes an error names ("month", "day", "year"). */
function markBirthday(root, fields) {
  for (const f of ["month", "day", "year"]) {
    const box = $(`[name=b_${f}]`, root);
    if (!box) continue;
    if (fields.includes(f)) box.setAttribute("aria-invalid", "true");
    else box.removeAttribute("aria-invalid");
  }
}

// ---------------------------------------------------------------- birthday fields

/** A date's month, day and optional year: a birthday's, or an occasion's (`what`, "Occasion", once only with a year). */
function birthdayFields(container, value, what = "Birthday") {
  const parts = value ? value.split("-") : [];
  const [y, m, d] = parts.length === 3 ? parts : ["", parts[0] ?? "", parts[1] ?? ""];
  const yearLabel = what === "Birthday" ? "Birth year (optional)" : "Year (optional, for one that happens once)";
  const month = `
    <select name="b_month" aria-label="${what} month">
      <option value="">Month</option>
      ${MONTHS.map((name, i) => `<option value="${i + 1}" ${Number(m) === i + 1 ? "selected" : ""}>${esc(name)}</option>`).join("")}
    </select>`;
  const day = `
    <input type="number" name="b_day" min="1" max="31" placeholder="Day" aria-label="${what} day" inputmode="numeric" value="${d ? Number(d) : ""}">`;
  // Day and month in the order the owner's locale writes a date: "8 June" puts the day first.
  const first = dayFirst(globalThis.hewn?.locale);
  container.classList.toggle("day-first", first);
  container.innerHTML = `${first ? day + month : month + day}
    <input type="number" name="b_year" min="1900" max="2100" placeholder="Year" aria-label="${yearLabel}" inputmode="numeric" value="${y ? Number(y) : ""}">`;
}

/** "" when left empty, "MM-DD" or "YYYY-MM-DD"; throws when half filled in. */
function readBirthday(form) {
  return birthdayValue(form.elements.b_month.value, form.elements.b_day.value, form.elements.b_year.value);
}

// ---------------------------------------------------------------- state and rendering

let people = [];
let lastPersonId = null;
let showAllAgenda = false;
let lastYear = [];
let lastToday = localToday();

async function refresh() {
  const today = localToday();
  const [list, up, stored] = await Promise.all([
    call("list_people", { today }),
    call("upcoming", { today, days: YEAR_DAYS }),
    call("get_prepared"),
  ]);
  people = list.people;
  shared = list.occasions ?? [];
  $("#loading").classList.add("hidden");
  $("#load-error").classList.add("hidden");
  $("#today-note").textContent = longTodayFmt.format(new Date(utcOf(today)));
  if (people.length === 0) {
    $("#main").classList.add("hidden");
    $("#first-run").classList.remove("hidden");
    birthdayFieldsOnce($("#first-form"));
    $("#first-form").elements.name.focus();
    return;
  }
  $("#first-run").classList.add("hidden");
  $("#main").classList.remove("hidden");
  lastToday = today;
  lastYear = up.occasions.map((u) => ({
    ...u,
    suggestion_count: stored.prepared.find((r) => r.person_id === u.person_id && r.date === u.date)?.suggestions.length ?? 0,
  }));
  renderYear();
  renderPeople();
  renderShared();
  renderPersonPicker();
}

// Occasions that aren't anyone's (an anniversary), under People, each with its ✕, whenever it falls (list_people gives
// them all). A person's own are in their sheet.
let shared = [];
function renderShared() {
  $("#shared-occasions").innerHTML = shared.length ? `
    <h3 class="later-head">Shared occasions</h3>
    <ul class="gifts">${shared.map((o) => `<li class="link" tabindex="0" role="button" data-occasion="${o.id}"><div class="grow"><span>${esc(o.name)}</span><span class="sub">${esc(occasionDate(o.date))}</span></div><button type="button" class="del-x" data-delete-occasion="${o.id}" aria-label="Delete ${esc(o.name)}"></button></li>`).join("")}</ul>` : "";
}

function birthdayFieldsOnce(form) {
  const box = $("[data-birthday]", form);
  if (!box.firstElementChild) birthdayFields(box, "");
}

/** Occasions that share a date and name (Christmas Eve for everyone) become one group. */
function groupOccasions(list) {
  const groups = [];
  const byKey = new Map();
  for (const u of list) {
    const key = u.kind === "birthday" ? `b|${u.person_id}|${u.date}` : `${u.kind}|${u.name}|${u.date}`;
    let g = byKey.get(key);
    if (!g) {
      g = { kind: u.kind, name: u.name, date: u.date, days_until: u.days_until, turning: u.turning, items: [] };
      byKey.set(key, g);
      groups.push(g);
    }
    g.items.push(u);
  }
  return groups;
}

function groupTitle(g) {
  if (g.kind === "birthday" && g.items[0].person_name) return `${g.items[0].person_name}'s birthday`;
  return g.name;
}

/** The id of the one shared occasion (no one's, an anniversary) a group is, which opens its sheet like a person's row. */
function sharedOccasion(g) {
  const u = g.items.length === 1 ? g.items[0] : null;
  return u && !u.person_id && u.occasion_id ? u.occasion_id : null;
}

/** The one person a group is about, when there is exactly one. */
function soloPerson(g) {
  return g.items.length === 1 && g.items[0].person_id ? g.items[0] : null;
}

function renderYear() {
  const year = lastYear;
  const groups = groupOccasions(year);
  renderRing(year, groups);
  renderAgenda(groups);
}

// ---------------------------------------------------------------- the gift year ring

const RC = 170;
const RR = 116;
const f1 = (n) => n.toFixed(1);

function polar(d, r) {
  const a = (d / YEAR_DAYS) * 2 * Math.PI - Math.PI / 2;
  return [RC + r * Math.cos(a), RC + r * Math.sin(a)];
}

function arc(d0, d1, r) {
  const [x0, y0] = polar(d0, r);
  const [x1, y1] = polar(d1, r);
  const large = d1 - d0 > YEAR_DAYS / 2 ? 1 : 0;
  return `M${f1(x0)} ${f1(y0)}A${r} ${r} 0 ${large} 1 ${f1(x1)} ${f1(y1)}`;
}

function renderRing(year, groups) {
  const t = utcOf(lastToday);
  const [y, m] = lastToday.split("-").map(Number);
  const covered = year.filter((u) => u.person_id && u.ready === "bought").length;
  const label = `The year ahead: ${plural(year.length, "occasion", "occasions")}, ${covered} with a gift bought.`;
  let s = `<title id="ring-label">${esc(label)}</title>`;
  s += `<circle class="ring-track" cx="${RC}" cy="${RC}" r="${RR}"/>`;
  s += `<path class="ring-window" d="${arc(0.5, WINDOW_DAYS, RR)}"/>`;

  for (let k = 0; k <= 12; k++) {
    const dFirst = (Date.UTC(y, m - 1 + k, 1) - t) / DAY;
    if (k > 0 && dFirst > 0 && dFirst < YEAR_DAYS - 1) {
      const [x0, y0] = polar(dFirst, RR - 11);
      const [x1, y1] = polar(dFirst, RR + 11);
      s += `<line class="ring-tick" x1="${f1(x0)}" y1="${f1(y0)}" x2="${f1(x1)}" y2="${f1(y1)}"/>`;
    }
    const mid = (Date.UTC(y, m - 1 + k, 15) - t) / DAY;
    if (mid >= 5 && mid <= YEAR_DAYS - 5) {
      const [lx, ly] = polar(mid, RR + 30);
      s += `<text class="ring-month${k === 0 ? " now" : ""}" x="${f1(lx)}" y="${f1(ly)}" text-anchor="middle" dominant-baseline="central">${esc(monthShortFmt.format(new Date(Date.UTC(y, m - 1 + k, 15))))}</text>`;
    }
  }
  // Today: a small pointer just outside the track, so a marker on the same days stays clear.
  const [tx, ty] = polar(0, RR + 16);
  s += `<path class="ring-today" d="M${f1(tx - 6.5)} ${f1(ty - 6)}h13l-6.5 8z"><title>Today</title></path>`;

  // Occasions close together stack inwards so they don't cover each other.
  const clusters = [];
  for (const u of year) {
    const last = clusters[clusters.length - 1];
    if (last && u.days_until - last.d <= 7) last.items.push(u);
    else clusters.push({ d: u.days_until, items: [u] });
  }
  let i = 0;
  for (const c of clusters) {
    c.items.slice(0, 3).forEach((u, k) => {
      const [x, yy] = polar(c.d, RR - k * 20);
      const tip = `${u.person_name ? `${u.kind === "birthday" ? `${u.person_name}'s birthday` : `${u.name}, ${u.person_name}`}` : u.name}, ${formatDate(u.date)}${u.person_id ? `: ${statusText(u)}` : ""}`;
      if (!u.person_id) {
        s += `<g transform="translate(${f1(x)} ${f1(yy)})"><circle class="ring-general" r="4.5"><title>${esc(tip)}</title></circle></g>`;
        return;
      }
      s += `<g transform="translate(${f1(x)} ${f1(yy)})"><g class="gift ${stateOf(u)}" data-person="${u.person_id}" style="animation-delay:${i++ * 45}ms">
        <title>${esc(tip)}</title><rect class="hit" x="-11" y="-11" width="22" height="22"/>
        <g transform="translate(-9 -9.5) scale(1.125)">${GLYPH}</g></g></g>`;
    });
    if (c.items.length > 3) {
      const [x, yy] = polar(c.d, RR - 3 * 20 + 2);
      s += `<text class="ring-more" x="${f1(x)}" y="${f1(yy)}" text-anchor="middle" dominant-baseline="central">+${c.items.length - 3}</text>`;
    }
  }
  $("#ring").innerHTML = s;
  $("#legend").innerHTML = `
    <span>${box("g-bought")}Bought</span>
    <span>${box("g-ideas")}Ideas saved</span>
    <span>${box("g-none")}Nothing yet</span>
    <span><i class="swatch"></i>Next ${WINDOW_DAYS} days</span>`;
  renderCenter(groups);
}

function renderCenter(groups) {
  const el = $("#ring-center");
  if (!groups.length) {
    el.innerHTML = `<div class="rc"><span class="rc-what">A quiet year</span></div>`;
    return;
  }
  const g = groups[0];
  const solo = soloPerson(g);
  const n = g.days_until;
  const num = n === 0 ? `<span class="rc-num word">Today</span>`
    : n === 1 ? `<span class="rc-num word">Tomorrow</span>`
    : `<span class="rc-num">${n}<small>days</small></span>`;
  let status = "";
  const withPerson = g.items.filter((u) => u.person_id);
  if (solo) status = `<span class="rc-status">${box(stateOf(solo))}${esc(statusText(solo))}</span>`;
  else if (withPerson.length) {
    const bought = withPerson.filter((u) => u.ready === "bought").length;
    const state = bought === withPerson.length ? "g-bought" : withPerson.some((u) => u.ready === "none") ? stateOf({ ready: "none", days_until: n }) : "g-ideas";
    status = `<span class="rc-status">${box(state)}${bought} of ${withPerson.length} bought</span>`;
  }
  const inner = `<span class="rc-label">Next up</span>${num}<span class="rc-what">${esc(groupTitle(g))}</span>${status}`;
  const occ = sharedOccasion(g);
  el.innerHTML = solo
    ? `<button type="button" class="rc" data-person="${solo.person_id}">${inner}</button>`
    : occ ? `<button type="button" class="rc" data-occasion="${occ}">${inner}</button>`
    : `<div class="rc">${inner}</div>`;
}

// ---------------------------------------------------------------- coming up

function renderAgenda(allGroups) {
  $("#window-note").textContent = `Next ${WINDOW_DAYS} days`;
  const groups = allGroups.filter((g) => g.days_until <= WINDOW_DAYS);
  const inWindow = lastYear.filter((u) => u.person_id && u.days_until <= WINDOW_DAYS);

  // How ready the next 90 days are, as one bar.
  const counts = { bought: 0, ideas: 0, none: 0 };
  for (const u of inWindow) counts[u.ready]++;
  $("#readiness").innerHTML = inWindow.length ? `
    <div class="meter" role="img" aria-label="${counts.bought} bought, ${counts.ideas} with ideas, ${counts.none} with nothing yet">
      ${counts.bought ? `<span class="m-bought" style="flex:${counts.bought}"></span>` : ""}
      ${counts.ideas ? `<span class="m-ideas" style="flex:${counts.ideas}"></span>` : ""}
      ${counts.none ? `<span class="m-none" style="flex:${counts.none}"></span>` : ""}
    </div>
    <p class="meter-note"><span><b>${counts.bought}</b>bought</span><span><b>${counts.ideas}</b>with ideas</span><span><b>${counts.none}</b>nothing yet</span></p>` : "";

  const ul = $("#upcoming");
  if (groups.length === 0) {
    ul.innerHTML = `<li class="agenda-empty">Nothing in the next ${WINDOW_DAYS} days.</li>`;
  } else {
    const shown = showAllAgenda ? groups : groups.slice(0, 8);
    ul.innerHTML = shown.map(agendaRow).join("");
  }

  const laterBox = $("#later");
  const extra = groups.length > 8
    ? `<button type="button" class="ghost sm more-btn" id="agenda-more">${showAllAgenda ? "Show fewer" : `Show all ${groups.length}`}</button>`
    : "";
  const room = Math.min(4, Math.max(0, 6 - groups.length));
  const later = allGroups.filter((g) => g.days_until > WINDOW_DAYS).slice(0, room);
  laterBox.innerHTML = extra + (later.length ? `
    <h3 class="later-head">Later</h3>
    <ul class="later">${later.map((g) => {
      const solo = soloPerson(g);
      // One occasion for several people: the title is the occasion alone ("Christmas Eve"), and the line under it says how
      // many ("3 people"), not a list of names in a heading.
      const names = g.items.map((u) => u.person_name).filter(Boolean);
      // One person: "For Ada" under the occasion, unless the title already names them ("Ada's birthday").
      const named = g.kind === "birthday" && solo;
      const who = names.length && !named ? `<span class="who">${names.length === 1 ? `For ${esc(names[0])}` : `${names.length} people`}</span>` : "";
      const occ = sharedOccasion(g);
      const attrs = solo ? `class="link" tabindex="0" role="button" data-person="${solo.person_id}"` : occ ? `class="link" tabindex="0" role="button" data-occasion="${occ}"` : "";
      return `<li ${attrs}><span class="d">${esc(shortMonthDayFmt.format(new Date(utcOf(g.date))))}</span>
        <span class="t">${esc(groupTitle(g))}${who}</span><span class="w">${farText(g.days_until)}</span></li>`;
    }).join("")}</ul>` : "");
  const more = $("#agenda-more");
  if (more) more.addEventListener("click", () => { showAllAgenda = !showAllAgenda; renderAgenda(allGroups); });
}

function agendaRow(g) {
  const solo = soloPerson(g);
  const d = new Date(utcOf(g.date));
  const near = g.days_until <= 7;
  const x = g.items.length === 1 && g.items[0].occasion_id ? " has-x" : "";
  const occ = sharedOccasion(g);
  const attrs = solo ? `class="occ link${near ? " near" : ""}${x}" tabindex="0" role="button" data-person="${solo.person_id}"`
    : occ ? `class="occ link${near ? " near" : ""}${x}" tabindex="0" role="button" data-occasion="${occ}"`
    : `class="occ${near ? " near" : ""}${x}"`;
  const turning = g.turning ? ` <span class="turning">turns ${g.turning}</span>` : "";
  const withPerson = g.items.filter((u) => u.person_id);
  // One occasion of your own (not a birthday or Christmas Eve) has its ✕. A row that groups several, one per person,
  // has none: each is deleted in its person's sheet or under Shared occasions.
  const ownId = g.items.length === 1 ? g.items[0].occasion_id : null;
  let chips;
  if (!withPerson.length) chips = `<span class="shared">Shared occasion</span>`;
  else chips = `<div class="chips">${withPerson.map((u) => {
    const showName = !(g.kind === "birthday" && solo);
    const st = statusText(u);
    const label = showName
      ? `<b>${esc(u.person_name)}</b> <span class="s">${esc(st.charAt(0).toLowerCase() + st.slice(1))}</span>`
      : `<span class="s">${esc(st)}</span>`;
    const state = u.ready === "none" && u.days_until <= 21 ? "none soon" : u.ready;
    return solo
      ? `<span class="st ${state}">${box(stateOf(u))}<span>${label}</span></span>`
      : `<button type="button" class="st ${state}" data-person="${u.person_id}">${box(stateOf(u))}<span>${label}</span></button>`;
  }).join("")}</div>`;
  return `<li ${attrs}>
    <div class="tag" aria-hidden="true"><span class="tag-m">${esc(monthShortFmt.format(d))}</span><span class="tag-d">${d.getUTCDate()}</span></div>
    <div class="occ-main"><span class="occ-title">${esc(groupTitle(g))}${turning}</span>${chips}</div>
    <div class="occ-when"><span class="n">${daysText(g.days_until)}</span><span class="wd">${esc(weekdayFmt.format(d))}</span></div>
    ${ownId ? `<button type="button" class="del-x" data-delete-occasion="${ownId}" aria-label="Delete ${esc(groupTitle(g))}"></button>` : ""}
  </li>`;
}

// ---------------------------------------------------------------- people

function renderPeople() {
  $("#people").innerHTML = people.map((p) => {
    const next = p.next_occasion;
    const shelfMax = 10;
    const boxes = [];
    for (let i = 0; i < p.bought_count; i++) boxes.push(box("g-bought"));
    for (let i = 0; i < p.idea_count; i++) boxes.push(box("g-ideas"));
    const extra = boxes.length > shelfMax ? `<span class="count">+${boxes.length - shelfMax}</span>` : "";
    const counts = [];
    if (p.idea_count) counts.push(plural(p.idea_count, "idea", "ideas"));
    if (p.bought_count) counts.push(`${p.bought_count} bought`);
    const shelf = boxes.length
      ? `${boxes.slice(0, shelfMax).join("")}${extra}<span class="count">${counts.join(" and ")}</span>`
      : `${box("g-none")}<span class="count">No ideas yet</span>`;
    const initial = esc([...p.name.trim()][0]?.toUpperCase() ?? "?");
    return `<li class="person" tabindex="0" role="button" data-person="${p.id}">
      <span class="avatar" aria-hidden="true">${initial}</span>
      <span class="p-name">${esc(p.name)}</span>
      <span class="p-rel">${esc(p.relation || " ")}</span>
      ${next ? `<div class="p-next"><span>${esc(next.name)}</span><span class="w${next.days_until <= 7 ? " near" : ""}">${daysText(next.days_until)}</span></div>` : ""}
      <div class="shelf">${shelf}</div>
    </li>`;
  }).join("");
}

function renderPersonPicker() {
  const select = $("#idea-form").elements.person_id;
  const current = select.value || (lastPersonId ? String(lastPersonId) : "");
  // People are already ordered by whose occasion is next: the likely choice comes first.
  select.innerHTML = people.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join("");
  if (current && people.some((p) => String(p.id) === current)) select.value = current;
}

// ---------------------------------------------------------------- forms

function bindFirstForm() {
  const form = $("#first-form");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    clearError(form);
    const button = $("button[type=submit]", form);
    const name = form.elements.name.value.trim();
    if (!name) { showError(form, "Write a name."); form.elements.name.focus(); return; }
    let birthday;
    try { birthday = readBirthday(form); } catch (err) { showError(form, err.message, err.fields); return; }
    button.disabled = true;
    try {
      await call("add_person", { name, ...(birthday ? { birthday } : {}) });
      form.reset();
      toast(`Added ${name}`);
      await refresh();
    } catch (err) {
      showError(form, err.message);
    } finally {
      button.disabled = false;
    }
  });
}

function bindPersonForm() {
  const form = $("#person-form");
  const open = () => {
    birthdayFieldsOnce(form);
    form.classList.remove("hidden");
    $("#show-add-person").classList.add("hidden");
    form.elements.name.focus();
  };
  const close = () => {
    form.reset();
    clearError(form);
    form.classList.add("hidden");
    $("#show-add-person").classList.remove("hidden");
  };
  $("#show-add-person").addEventListener("click", open);
  $("[data-cancel]", form).addEventListener("click", close);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    clearError(form);
    const button = $("button[type=submit]", form);
    const name = form.elements.name.value.trim();
    if (!name) { showError(form, "Write a name."); form.elements.name.focus(); return; }
    let birthday;
    try { birthday = readBirthday(form); } catch (err) { showError(form, err.message, err.fields); return; }
    const relation = form.elements.relation.value.trim();
    button.disabled = true;
    try {
      await call("add_person", { name, ...(relation ? { relation } : {}), ...(birthday ? { birthday } : {}) });
      close();
      toast(`Added ${name}`);
      await refresh();
    } catch (err) {
      showError(form, err.message);
    } finally {
      button.disabled = false;
    }
  });
}

function bindIdeaForm() {
  const form = $("#idea-form");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    clearError(form);
    const button = $("button[type=submit]", form);
    const person_id = Number(form.elements.person_id.value);
    const idea = form.elements.idea.value.trim();
    const link = form.elements.link.value.trim();
    const priceRaw = form.elements.price.value.trim();
    if (!person_id) { showError(form, "Pick who it's for."); return; }
    if (!idea) { showError(form, "Write the idea."); form.elements.idea.focus(); return; }
    const price = priceRaw === "" ? null : Number(priceRaw);
    if (price !== null && (!Number.isFinite(price) || price < 0)) { showError(form, "The price should be a number."); return; }
    button.disabled = true;
    try {
      await call("add_gift", {
        person_id, idea, today: localToday(),
        ...(link ? { link } : {}),
        ...(price !== null ? { price } : {}),
      });
      lastPersonId = person_id;
      form.elements.idea.value = "";
      form.elements.link.value = "";
      form.elements.price.value = "";
      const who = people.find((p) => p.id === person_id)?.name ?? "them";
      toast(`Saved for ${who}`);
      await refresh();
      form.elements.idea.focus();
    } catch (err) {
      showError(form, err.message);
    } finally {
      button.disabled = false;
    }
  });
}

/** An occasion's own date: MM-DD every year ("10 Nov"), YYYY-MM-DD once ("10 November 2027"). */
function occasionDate(date) {
  if (/^\d{2}-\d{2}$/.test(date)) return shortMonthDayFmt.format(new Date(utcOf(`2000-${date}`)));
  return onceFmt.format(new Date(utcOf(date)));
}
const onceFmt = new Intl.DateTimeFormat(globalThis.hewn?.locale, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

// An occasion of your own goes at once, with Undo in a toast: Undo adds it back as it was, for the same person.
async function deleteOccasions(btn, ids) {
  btn.disabled = true;
  try {
    const gone = [];
    for (const id of ids) gone.push((await call("delete_occasion", { id })).occasion);
    if (openId !== null) await renderPerson(openId);
    await refresh();
    const was = gone.filter(Boolean);
    toast(was.length ? `${was[0].name} deleted` : "Occasion deleted", was.length ? {
      label: "Undo",
      run: async () => {
        try {
          for (const o of was) await call("add_occasion", { name: o.name, date: o.date, ...(o.person_id !== null ? { person_id: o.person_id } : {}) });
          if (openId !== null) await renderPerson(openId);
          await refresh();
        } catch (err) {
          toast(err.message);
        }
      },
    } : undefined);
  } catch (err) {
    btn.disabled = false;
    toast(err.message);
  }
}

// ---------------------------------------------------------------- person sheet

const dialog = $("#person-dialog");
let openId = null;

function bindLists() {
  const openFrom = (e) => {
    if (e.target.closest("[data-delete-occasion]")) return;
    const occ = e.target.closest("[data-occasion]");
    if (occ) return openOccasion(Number(occ.dataset.occasion));
    const el = e.target.closest("[data-person]");
    if (el) openPerson(Number(el.dataset.person));
  };
  for (const id of ["#upcoming", "#people", "#ring-wrap", "#later", "#shared-occasions"]) {
    const root = $(id);
    root.addEventListener("click", openFrom);
    root.addEventListener("keydown", (e) => {
      if (e.target.closest("[data-delete-occasion]")) return;
      if ((e.key === "Enter" || e.key === " ") && e.target.closest("[data-person], [data-occasion]")) { e.preventDefault(); openFrom(e); }
    });
  }
  for (const id of ["#upcoming", "#shared-occasions"]) {
    $(id).addEventListener("click", (e) => {
      const b = e.target.closest("[data-delete-occasion]");
      if (b) deleteOccasions(b, b.dataset.deleteOccasion.split(",").map(Number));
    });
  }
  dialog.addEventListener("close", () => {
    openId = null;
    currentPerson = null;
    if (location.hash.startsWith("#person-")) history.replaceState(null, "", location.pathname + location.search);
  });
}

async function openPerson(id) {
  openId = id;
  if (location.hash !== `#person-${id}`) history.replaceState(null, "", `#person-${id}`);
  $("#pd-body").innerHTML = `<span class="skeleton" style="height: 28px; width: 50%"></span>
    <span class="skeleton" style="height: 120px; margin-top: 16px"></span>`;
  if (!dialog.open) dialog.showModal();
  await renderPerson(id);
}

/** A shared occasion's sheet (an anniversary, no one's): its name and date, each saved as you leave it. */
function openOccasion(id) {
  const o = shared.find((x) => x.id === id);
  if (!o) return;
  openId = null;
  currentPerson = null;
  $("#pd-body").innerHTML = `
    <div class="dialog-head plain">
      <h2 id="pd-name">${esc(o.name)}</h2>
      <span class="head-actions">
        <span class="more-wrap">
          <button type="button" class="ghost sm icon-only" id="pd-more" aria-haspopup="menu" aria-expanded="false" aria-label="More">${MORE_GLYPH}</button>
          <div class="menu more-menu hidden" role="menu" id="pd-menu"><button type="button" class="menu-item danger named" role="menuitem" id="delete-occasion"><span>Delete&nbsp;</span><span class="cut">${esc(o.name)}</span><span>…</span></button></div>
        </span>
        <button type="button" class="ghost sm" data-close>Close</button>
      </span>
    </div>
    <form id="occasion-form" class="form-grid" novalidate autocomplete="off">
      <label class="field" data-save="name"><span class="label">Name</span><input type="text" name="name" required maxlength="100" value="${esc(o.name)}"></label>
      <div class="field" data-save="date"><span class="field-label" id="od-date">Date</span><div class="birthday" data-birthday role="group" aria-labelledby="od-date"></div></div>
    </form>`;
  const form = $("#occasion-form");
  birthdayFields($("[data-birthday]", form), o.date, "Occasion");
  form.addEventListener("submit", (e) => e.preventDefault());
  $("[data-close]", dialog).addEventListener("click", () => dialog.close());
  // The ⋯ menu: Delete… asks first, as a person's does, then goes with Undo in a toast.
  bindMenu($("#delete-occasion"), async (b) => {
    if (!(await askConfirm({ title: `Delete ${o.name}?`, text: "", ok: "Delete" }))) return;
    dialog.close();
    await deleteOccasions(b, [o.id]);
  });
  saveOnLeave($('[data-save="name"]', form), {
    read: () => { const v = form.elements.name.value.trim(); if (!v) throw new Error("Write a name."); return v; },
    save: async (name) => {
      await call("update_occasion", { id: o.id, name });
      // The new name everywhere in the sheet: its heading, the ⋯ item and the confirm (which reads o.name).
      o.name = name;
      $("#pd-name").textContent = name;
      $("#delete-occasion .cut").textContent = name;
      refresh().catch(() => {});
    },
  });
  saveOnLeave($('[data-save="date"]', form), {
    read: () => {
      // An occasion always has a date: its month and day, and a year only when it happens once.
      const missing = [!form.elements.b_month.value && "month", !form.elements.b_day.value.trim() && "day"].filter(Boolean);
      if (missing.length) throw Object.assign(new Error("Pick both a month and a day."), { fields: missing });
      return readBirthday(form);
    },
    save: async (date) => { await call("update_occasion", { id: o.id, date }); refresh().catch(() => {}); },
  });
  if (!dialog.open) dialog.showModal();
  form.elements.name.focus();
}

const occasionLabel = (o) => (o === "birthday" ? "Birthday" : o === "christmas" ? "Christmas Eve" : "Other");

async function renderPerson(id) {
  let data;
  try {
    // A field still saving is waited for, so the sheet shows what it saved.
    await saving;
    data = await call("get_person", { id, today: localToday() }, 2);
    data.prepared = (await call("get_prepared", { person_id: id })).prepared;
  } catch (err) {
    $("#pd-body").innerHTML = `<div class="notice danger">${esc(err.message)}</div>
      <div class="actions"><button type="button" data-close>Close</button></div>`;
    $("[data-close]", dialog).addEventListener("click", () => dialog.close());
    return;
  }
  if (openId !== id) return;
  const p = data.person;

  const giftRow = (g, buttons) => {
    const sub = [];
    if (g.status !== "idea" || g.occasion !== "other") sub.push(occasionLabel(g.occasion));
    if (g.year && g.status !== "given") sub.push(String(g.year));
    const link = linkHtml(g.link);
    const state = g.status === "idea" ? "g-ideas" : g.status === "bought" ? "g-bought" : "g-given";
    return `<li>
      ${box(state)}
      <div class="grow"><span>${esc(g.idea)}${link}</span>${sub.length ? `<span class="sub">${esc(sub.join(" "))}</span>` : ""}</div>
      ${g.price !== null && g.price !== undefined ? `<span class="price">${priceText(g.price)}</span>` : ""}
      <div class="actions-inline">${buttons}</div>
    </li>`;
  };
  const delBtn = (g) => `<button type="button" class="del-x" data-del="${g.id}" aria-label="Delete ${esc(g.idea)}"></button>`;
  const count = (n) => (n ? `<span class="n">${n}</span>` : "");

  const ideas = data.ideas.length
    ? `<ul class="gifts">${data.ideas.map((g) => giftRow(g, `<button type="button" class="sm" data-status="bought" data-gift="${g.id}">Bought</button>${delBtn(g)}`)).join("")}</ul>`
    : "";
  const bought = data.bought.length
    ? `<section><h3>Bought ${count(data.bought.length)}</h3><ul class="gifts">${data.bought.map((g) => giftRow(g, `<button type="button" class="sm" data-status="given" data-gift="${g.id}">Given</button>${delBtn(g)}`)).join("")}</ul></section>`
    : "";
  const given = data.given_by_year.length
    ? `<section><h3>Given before</h3>${data.given_by_year.map((y) => `
        <div class="year-head">${y.year ?? "Earlier"}</div>
        <ul class="gifts">${y.gifts.map((g) => giftRow(g, delBtn(g))).join("")}</ul>`).join("")}</section>`
    : "";
  const prepared = data.prepared.flatMap((r) => r.suggestions);
  const notes = data.notes_log;
  const own = data.occasions ?? [];

  $("#pd-body").innerHTML = `
    <div class="dialog-head">
      <span class="avatar" aria-hidden="true" id="pd-avatar">${esc(initial(p.name))}</span>
      <h2 id="pd-name">${esc(p.name)}</h2>
      <span class="more-wrap">
        <button type="button" class="ghost sm icon-only" id="pd-more" aria-haspopup="menu" aria-expanded="false" aria-label="More">${MORE_GLYPH}</button>
        <div class="menu more-menu hidden" role="menu" id="pd-menu"><button type="button" class="menu-item danger named" role="menuitem" id="delete-person"><span>Delete&nbsp;</span><span class="cut">${esc(p.name)}</span><span>…</span></button></div>
      </span>
      <button type="button" class="ghost sm" data-close>Close</button>
    </div>
    <form id="details-form" class="form-grid" novalidate autocomplete="off">
      <label class="field" data-save="name"><span class="label">Name</span><input type="text" name="name" required maxlength="100" value="${esc(p.name)}"></label>
      <label class="field" data-save="relation"><span class="label">Relation</span><input type="text" name="relation" maxlength="100" value="${esc(p.relation ?? "")}"></label>
      <div class="field" data-save="birthday"><span class="field-label" id="pd-bday">Birthday</span><div class="birthday" data-birthday role="group" aria-labelledby="pd-bday"></div></div>
      <label class="field full" data-save="notes"><span class="label">About</span><textarea name="notes" rows="2" maxlength="5000">${esc(p.notes)}</textarea></label>
    </form>

    <section class="ruled">
      <div class="sec-head"><h3>Ideas ${count(data.ideas.length)}</h3>
        <button type="button" class="sm primary" id="suggest">Suggest ideas</button></div>
      ${ideas}
      <div class="field" id="add-idea-field"><input type="text" class="add-line" id="add-idea" maxlength="200" placeholder="Add an idea" aria-label="Add an idea" enterkeyhint="done"></div>
      <div id="prepared">${prepared.length ? `<ul class="gifts suggest">${prepared.map((s, i) => `<li class="suggestion">${box("g-none")}<div class="grow"><span>${esc(s.idea)}</span><span class="sub">${esc(s.why)}</span></div><div class="actions-inline"><button type="button" class="sm" data-save-prepared="${i}">Save idea</button></div></li>`).join("")}</ul>` : ""}</div>
      <div id="suggestions"></div>
    </section>
    ${bought}
    ${given}

    ${own.length ? `<section class="ruled">
      <h3>Occasions ${count(own.length)}</h3>
      <ul class="gifts">${own.map((o) => `<li><div class="grow"><span>${esc(o.name)}</span><span class="sub">${esc(occasionDate(o.date))}</span></div><button type="button" class="del-x" data-delete-occasion="${o.id}" aria-label="Delete ${esc(o.name)}"></button></li>`).join("")}</ul>
    </section>` : ""}

    <section class="ruled">
      <h3>Notes ${count(notes.length)}</h3>
      ${notes.length ? `<ul class="gifts">${notes.map((n) => `<li><div class="grow"><span>${esc(n.text)}</span><span class="sub">${esc(noteDate(n.date))}</span></div><button type="button" class="del-x" data-delete-note="${n.id}" aria-label="Delete the note ${esc(short(n.text))}"></button></li>`).join("")}</ul>` : ""}
      <div class="field" id="add-note-field"><input type="text" class="add-line" id="add-note" maxlength="1000" placeholder="Add a note" aria-label="Add a note" enterkeyhint="done"></div>
    </section>`;

  $("[data-close]", dialog).addEventListener("click", () => dialog.close());
  birthdayFields($("[data-birthday]", dialog), p.birthday ?? "");
  bindDetails(p);
  bindAddLine($("#add-idea"), async (idea) => {
    await call("add_gift", { person_id: p.id, idea, today: localToday() });
    await Promise.all([renderPerson(p.id), refresh()]);
    $("#add-idea")?.focus();
  });
  bindAddLine($("#add-note"), async (text) => {
    await call("add_note", { person_id: p.id, text, date: localToday() });
    await renderPerson(p.id);
    $("#add-note")?.focus();
  });
  dialog.querySelectorAll("[data-delete-note]").forEach((b) => b.addEventListener("click", async () => {
    const note = notes.find((n) => n.id === Number(b.dataset.deleteNote));
    b.disabled = true;
    try {
      await call("delete_note", { id: note.id });
      await renderPerson(p.id);
      // Undo puts it back as it was: its words and its date.
      toast("Note deleted", { label: "Undo", run: async () => {
        try { await call("add_note", { person_id: p.id, text: note.text, date: note.date }); if (openId === p.id) await renderPerson(p.id); }
        catch (err) { toast(err.message); }
      } });
    } catch (err) { b.disabled = false; toast(err.message); }
  }));
  dialog.querySelectorAll("[data-delete-occasion]").forEach((b) => b.addEventListener("click", () => deleteOccasions(b, [Number(b.dataset.deleteOccasion)])));
  dialog.querySelectorAll("[data-save-prepared]").forEach((b) => b.addEventListener("click", async () => {
    b.disabled = true;
    try {
      await call("save_suggestion", { person_id: p.id, ...prepared[Number(b.dataset.savePrepared)] });
      await Promise.all([renderPerson(p.id), refresh()]);
      toast("Idea saved");
    } catch (err) { b.disabled = false; toast(err.message); }
  }));
  currentPerson = p;
  bindSuggest(p);
  bindMore(p, data);
}

const initial = (name) => [...name.trim()][0]?.toUpperCase() ?? "?";
const short = (s, n = 40) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
// Hewn's pixel ⋯: three pixels across the middle of a 5×5 cell.
const MORE_GLYPH = `<svg class="btn-glyph" viewBox="0 0 5 5" shape-rendering="crispEdges" aria-hidden="true"><rect x="0" y="2" width="1" height="1"/><rect x="2" y="2" width="1" height="1"/><rect x="4" y="2" width="1" height="1"/></svg>`;

// Each field saves when it's left (#666): no Save button, and nothing says it saved. One that couldn't save turns red,
// with why, and Try again when trying again could help. Saves go one after another; renderPerson waits for them.
let saving = Promise.resolve();
function saveOnLeave(field, { read, save }) {
  let saved = read();
  const line = document.createElement("div");
  line.className = "field-error";
  line.setAttribute("aria-live", "polite");
  const clear = () => { field.classList.remove("failed"); markBirthday(field, []); line.remove(); };
  const fail = (message, retry, fields) => {
    if ((!field.isConnected || !field.closest("dialog[open]"))) { toast("A change didn't save, so open it and try again."); return; }
    // A birthday error names its boxes: only those turn red, not the whole field.
    if (fields?.length) markBirthday(field, fields);
    else field.classList.add("failed");
    line.replaceChildren(Object.assign(document.createElement("span"), { textContent: message }));
    if (retry) {
      const b = Object.assign(document.createElement("button"), { type: "button", textContent: "Try again" });
      b.addEventListener("click", run);
      line.append(b);
    }
    field.append(line);
  };
  async function run() {
    let value;
    try { value = read(); } catch (err) { fail(err.message, false, err.fields); return; }
    if (value === saved) { clear(); return; }
    clear();
    const done = saving.then(() => save(value));
    saving = done.catch(() => {});
    try { await done; saved = value; } catch { fail("Couldn't save.", true); }
  }
  field.addEventListener("focusout", (e) => { if (!field.contains(e.relatedTarget)) run(); });
}

function bindDetails(p) {
  const form = $("#details-form");
  const el = form.elements;
  const at = (name) => $(`[data-save="${name}"]`, form);
  form.addEventListener("submit", (e) => e.preventDefault());
  saveOnLeave(at("name"), {
    read: () => { const v = el.name.value.trim(); if (!v) throw new Error("Write a name."); return v; },
    save: async (name) => {
      await call("update_person", { id: p.id, name });
      $("#pd-name").textContent = name;
      $("#pd-avatar").textContent = initial(name);
      $("#delete-person .cut").textContent = name;
      p.name = name;
      refresh().catch(() => {});
    },
  });
  saveOnLeave(at("relation"), {
    read: () => el.relation.value.trim(),
    save: async (relation) => { await call("update_person", { id: p.id, relation: relation || null }); refresh().catch(() => {}); },
  });
  saveOnLeave(at("birthday"), {
    read: () => readBirthday(form),
    save: async (birthday) => { await call("update_person", { id: p.id, birthday: birthday || null }); refresh().catch(() => {}); },
  });
  saveOnLeave(at("notes"), {
    read: () => el.notes.value,
    save: (notes) => call("update_person", { id: p.id, notes }),
  });
}

// The line at the end of a list: Enter adds what's typed. One that couldn't be added stays, red, with Try again.
function bindAddLine(input, add) {
  const field = input.closest(".field");
  const line = document.createElement("div");
  line.className = "field-error";
  input.addEventListener("keydown", async (e) => {
    if (e.key !== "Enter" || e.isComposing) return;
    e.preventDefault();
    const text = input.value.trim();
    if (!text || input.disabled) return;
    input.disabled = true;
    field.classList.remove("failed"); line.remove();
    try { await add(text); }
    catch {
      input.disabled = false;
      field.classList.add("failed");
      const b = Object.assign(document.createElement("button"), { type: "button", textContent: "Try again" });
      b.addEventListener("click", () => { input.focus(); input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" })); });
      line.replaceChildren(Object.assign(document.createElement("span"), { textContent: "Couldn't add it." }), b);
      field.append(line);
    }
  });
}

// The sheet's ⋯ menu (#pd-more, #pd-menu) with its one item: opens and closes, Escape goes back to ⋯. Returns show.
let closeMenu = null;
function bindMenu(item, onPick) {
  const btn = $("#pd-more");
  const menu = $("#pd-menu");
  const show = (on) => { menu.classList.toggle("hidden", !on); btn.setAttribute("aria-expanded", String(on)); };
  btn.addEventListener("click", (e) => { e.stopPropagation(); show(menu.classList.contains("hidden")); if (!menu.classList.contains("hidden")) item.focus(); });
  // One listener for the sheet, whichever person or occasion it shows.
  if (closeMenu) dialog.removeEventListener("click", closeMenu);
  closeMenu = (e) => { if (!menu.contains(e.target)) show(false); };
  dialog.addEventListener("click", closeMenu);
  menu.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); show(false); btn.focus(); } });
  item.addEventListener("click", () => { show(false); onPick(item); });
}

// The ⋯ menu: the person's delete, which asks first and says what goes with them.
function bindMore(p, data) {
  bindMenu($("#delete-person"), async () => {
    const gifts = data.ideas.length + data.bought.length + data.given_by_year.reduce((s, y) => s + y.gifts.length, 0);
    const notes = data.notes_log.length;
    const what = [gifts && plural(gifts, "gift", "gifts"), notes && plural(notes, "note", "notes")].filter(Boolean);
    const ok = await askConfirm({
      title: `Delete ${p.name}?`,
      text: what.length ? `${p.name}'s ${what.join(" and ")} ${gifts + notes === 1 ? "is" : "are"} deleted too.` : "",
      ok: "Delete",
    });
    if (!ok) return;
    try {
      await call("delete_person", { id: p.id }, 2);
      dialog.close();
      toast(`${p.name} deleted`);
      await refresh();
    } catch (err) {
      toast(err.message);
    }
  });
}

// A record's delete asks first, in Hewn's own sheet (not the browser's confirm()).
function askConfirm({ title, text, ok }) {
  const d = $("#confirm-dialog");
  $("#cd-title").textContent = title;
  $("#cd-text").textContent = text;
  $("#cd-text").hidden = !text;
  $("#cd-ok").textContent = ok;
  d.returnValue = "";
  d.showModal();
  $("#cd-cancel").focus();
  return new Promise((resolve) => d.addEventListener("close", () => resolve(d.returnValue === "ok"), { once: true }));
}

let currentPerson = null;

// Bound once: the sheet body is re-rendered, the listener stays.
function bindGiftButtons() {
  $("#pd-body").addEventListener("click", async (e) => {
    const p = currentPerson;
    if (!p) return;
    const statusBtn = e.target.closest("[data-status]");
    const delBtn = e.target.closest("[data-del]");
    if (statusBtn) {
      statusBtn.disabled = true;
      const status = statusBtn.dataset.status;
      try {
        await call("update_gift", { id: Number(statusBtn.dataset.gift), status });
        toast(status === "bought" ? "Marked as bought" : "Marked as given");
        await Promise.all([renderPerson(p.id), refresh()]);
      } catch (err) {
        statusBtn.disabled = false;
        toast(err.message);
      }
    } else if (delBtn) {
      delBtn.disabled = true;
      const id = Number(delBtn.dataset.del);
      try {
        const before = await findGift(p.id, id);
        await call("delete_gift", { id });
        await Promise.all([renderPerson(p.id), refresh()]);
        toast(`Deleted "${before?.idea ?? "gift"}"`, before ? {
          label: "Undo",
          run: async () => {
            try {
              await call("add_gift", {
                person_id: before.person_id, idea: before.idea, occasion: before.occasion, status: before.status,
                ...(before.link ? { link: before.link } : {}),
                ...(before.price !== null ? { price: before.price } : {}),
                ...(before.year !== null ? { year: before.year } : {}),
              });
              if (openId === p.id) await renderPerson(p.id);
              await refresh();
            } catch (err) {
              toast(err.message);
            }
          },
        } : undefined);
      } catch (err) {
        delBtn.disabled = false;
        toast(err.message);
      }
    }
  });
}

async function findGift(personId, giftId) {
  const d = await call("get_person", { id: personId, today: localToday() });
  const all = [...d.ideas, ...d.bought, ...d.given_by_year.flatMap((y) => y.gifts)];
  return all.find((g) => g.id === giftId) ?? null;
}

function bindSuggest(p) {
  const btn = $("#suggest");
  btn.addEventListener("click", async () => {
    const box = $("#suggestions");
    btn.disabled = true;
    box.innerHTML = `<span class="skeleton" style="height: 18px; margin-top: 12px"></span>
      <span class="skeleton" style="height: 18px; margin-top: 8px; width: 80%"></span>
      <span class="skeleton" style="height: 18px; margin-top: 8px; width: 60%"></span>`;
    try {
      const r = await call("suggest_gifts", { person_id: p.id, today: localToday() });
      if (!r.suggestions.length) {
        box.innerHTML = `<p class="empty-line">No new ideas this time.</p>`;
        return;
      }
      box.innerHTML = `<div class="year-head">Suggestions</div>
        <ul class="gifts suggest">${r.suggestions.map((s, i) => `<li class="suggestion">
          ${boxSvg("g-none")}
          <div class="grow"><span>${esc(s.idea)}</span>${s.why ? `<span class="sub">${esc(s.why)}</span>` : ""}</div>
          <div class="actions-inline"><button type="button" class="sm" data-add-suggestion="${i}">Save idea</button></div>
        </li>`).join("")}</ul>`;
      box.querySelectorAll("[data-add-suggestion]").forEach((b) => {
        b.addEventListener("click", async (e) => {
          e.stopPropagation();
          const s = r.suggestions[Number(b.dataset.addSuggestion)];
          b.disabled = true;
          try {
            await call("add_gift", { person_id: p.id, idea: s.idea, today: localToday() });
            b.textContent = "Added";
            toast(`Saved "${s.idea}"`);
            refresh().catch(() => {});
          } catch (err) {
            b.disabled = false;
            toast(err.message);
          }
        });
      });
    } catch (err) {
      box.innerHTML = `<div class="notice danger" style="margin-top: 12px">${esc(err.message)}</div>`;
    } finally {
      btn.disabled = false;
    }
  });
}

// `box` is shadowed by local variables in some handlers; this alias keeps the glyph reachable.
const boxSvg = box;

// ---------------------------------------------------------------- start

bindFirstForm();
bindPersonForm();
bindIdeaForm();
bindLists();
bindGiftButtons();

refresh()
  .then(() => {
    const m = /^#person-(\d+)$/.exec(location.hash);
    if (m && people.some((p) => p.id === Number(m[1]))) openPerson(Number(m[1]));
    else if (people.length) $("#idea-form").elements.idea.focus({ preventScroll: true });
  })
  .catch((err) => {
    $("#loading").classList.add("hidden");
    const box = $("#load-error");
    box.textContent = err.message;
    box.classList.remove("hidden");
  });
