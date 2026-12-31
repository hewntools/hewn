// SPDX-License-Identifier: Apache-2.0
(() => {
  "use strict";

  const WEEKS = 5;
  const $ = (id) => document.getElementById(id);
  const pad = (n) => String(n).padStart(2, "0");
  const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parse = (s) => new Date(`${s}T12:00:00`);
  // Today in the owner's zone (Settings › General), else the browser's, as the operations count it.
  const zoneToday = () => {
    const parts = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: globalThis.hewn?.timeZone }).formatToParts(new Date());
    return ["year", "month", "day"].map((t) => parts.find((p) => p.type === t).value).join("-");
  };
  const addDays = (s, n) => {
    const d = parse(s);
    d.setDate(d.getDate() + n);
    return iso(d);
  };
  const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);
  const plural = (n, one, many) => (n === 1 ? one : many);
  const fmtWeekday = new Intl.DateTimeFormat(globalThis.hewn?.locale, { weekday: "long" });
  const fmtDate = new Intl.DateTimeFormat(globalThis.hewn?.locale, { day: "numeric", month: "long", year: "numeric" });
  const fmtShort = new Intl.DateTimeFormat(globalThis.hewn?.locale, { day: "numeric", month: "short" });
  const fmtWd = new Intl.DateTimeFormat(globalThis.hewn?.locale, { weekday: "narrow" });
  const CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';

  /** The five Monday-aligned weeks ending with the week that holds `today`. */
  function range(today) {
    const weekday = (parse(today).getDay() + 6) % 7; // Monday = 0
    const start = addDays(today, -weekday - 7 * (WEEKS - 1));
    const span = weekday + 1 + 7 * (WEEKS - 1);
    return { start, span };
  }

  const state = {
    today: zoneToday(),
    start: "",
    span: 0,
    day: null,
    hist: null,
    pending: new Set(),
    // The habit whose name is a box right now (⋯ › Rename), and the name typed when its save failed.
    renaming: null,
    renameFailed: null,
  };

  /** One plain line for each action that failed. The load line sits beside a Try again button. */
  const SAID = {
    get_day: "Today's habits couldn't be loaded.",
    get_history: "The weeks couldn't be loaded.",
    add_habit: "The habit couldn't be added.",
  };

  async function call(operation, input) {
    try {
      const out = await hewn.call(operation, input);
      if (!out || out.error) {
        // The platform's own words (an operation and a raw error) are for the log; the page says one plain line.
        // `gone`: the habit was deleted meanwhile (the server's "no habit with id"), which the page answers in its own words.
        console.warn(operation, out && out.message);
        return { error: SAID[operation] ?? "That didn't work.", gone: /no habit with id/.test((out && out.message) || "") };
      }
      return { result: out.result };
    } catch {
      return { error: "Couldn't connect." };
    }
  }

  function toast(text) {
    const t = document.createElement("div");
    t.className = "toast";
    t.setAttribute("role", "status");
    t.textContent = text;
    $("toasts").append(t);
    setTimeout(() => t.remove(), 4500);
  }

  // ---------- Loading ----------

  let loadSeq = 0;
  async function load() {
    const seq = ++loadSeq;
    const today = state.today;
    const { start, span } = range(today);
    const [day, hist] = await Promise.all([
      call("get_day", { date: today }),
      call("get_history", { to: today, days: span }),
    ]);
    if (seq !== loadSeq || state.pending.size) return; // a newer load or a tap in flight wins
    if (day.error) {
      if (state.day) toast(day.error);
      else showLoadError(day.error);
      return;
    }
    $("load-error").hidden = true;
    state.day = day.result;
    state.hist = hist.error ? null : hist.result;
    state.start = start;
    state.span = span;
    render();
  }

  function showLoadError(message) {
    $("load-error-text").textContent = message;
    $("load-error").hidden = false;
    $("habits").hidden = true;
  }

  // ---------- Today ----------

  function render() {
    renderToday();
    renderWeeks();
  }

  // Hewn's pixel ⋯: three pixels across the middle of a 5×5 cell.
  const MORE = '<svg class="btn-glyph" viewBox="0 0 5 5" shape-rendering="crispEdges" aria-hidden="true"><rect x="0" y="2" width="1" height="1"/><rect x="2" y="2" width="1" height="1"/><rect x="4" y="2" width="1" height="1"/></svg>';
  const LINK = '<svg viewBox="0 0 20 12" aria-hidden="true"><rect x="1.5" y="2" width="10" height="8" rx="4"/><rect x="8.5" y="2" width="10" height="8" rx="4"/></svg>';

  function tile(h) {
    const atRisk = !h.done && h.streak > 0;
    const status = h.done
      ? "Done today"
      : atRisk
        ? `Keep the ${h.streak}-day streak going`
        : "";
    const label = `${h.name}: ${h.done ? "done today" : "not done yet"}, ${h.streak}-day streak`;
    const cls = ["habit", atRisk ? "at-risk" : "", h.streak > 0 ? "" : "no-run"].join(" ").replace(/\s+/g, " ").trim();
    const streak = h.streak > 0
      ? `<span class="streak">${LINK}<b>${h.streak}</b><small>${plural(h.streak, "day", "days")}</small></span>`
      : '<span class="streak" aria-hidden="true"></span>';
    if (state.renaming === h.habitId) return renameBox(h);
    const id = esc(h.habitId);
    return `<li><button type="button" class="${cls}" data-id="${id}" aria-pressed="${h.done}" aria-label="${esc(label)}"${state.pending.has(h.habitId) ? ' aria-busy="true"' : ""}>
      <span class="tick">${CHECK}</span>
      <span class="name">${esc(h.name)}${status ? `<span class="state">${esc(status)}</span>` : ""}</span>
      ${streak}
    </button>
    <div class="habit-more">
      <button type="button" class="ghost sm icon-only" data-more="${id}" aria-haspopup="menu" aria-expanded="false" aria-label="More for ${esc(h.name)}">${MORE}</button>
      <div class="menu more-menu" role="menu" hidden>
        <button type="button" class="menu-item" role="menuitem" data-rename="${id}">Rename</button>
        <button type="button" class="menu-item danger named" role="menuitem" data-delete="${id}"><span>Delete&nbsp;</span><span class="cut">${esc(h.name)}</span><span>…</span></button>
      </div>
    </div></li>`;
  }

  /** ⋯ › Rename: the name as a box in the tile's place (#666), saved when it's left; Escape leaves it as it was. */
  function renameBox(h) {
    const failed = state.renameFailed;
    const value = state.renameDraft ?? (failed ? failed.value : h.name);
    // copy-ok-sentences: a line and its button
    const retry = failed ? `<div class="field-error" id="rename-error" aria-live="polite"><span>Couldn't save.</span><button type="button" data-retry-rename>Try again</button></div>` : "";
    return `<li><div class="field rename${failed ? " failed" : ""}">
      <label class="visually-hidden" for="rename-input">Name of ${esc(h.name)}</label>
      <input type="text" id="rename-input" data-id="${esc(h.habitId)}" maxlength="60" value="${esc(value)}" enterkeyhint="done"${failed ? ' aria-invalid="true" aria-describedby="rename-error"' : ""}>
      ${retry}
    </div></li>`;
  }

  function renderToday() {
    const d = parse(state.today);
    $("today-wd").textContent = fmtWeekday.format(d);
    $("today-date").textContent = fmtDate.format(d);
    const habits = state.day.habits;
    const list = $("habits");
    const focused = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.id : null;
    list.hidden = habits.length === 0;
    $("first").hidden = habits.length > 0;
    // What's typed in an open box outlives a redraw (a toggle's answer, the day rolling over).
    const open = $("rename-input");
    state.renameDraft = open && open.dataset.id === state.renaming ? open.value : null;
    const hadBox = !!open && document.activeElement === open;
    // Taking the box out of the page moves focus off it: that's no leave, and no save.
    drawing = true;
    try {
      list.innerHTML = habits.map(tile).join("");
    } finally {
      drawing = false;
    }
    const box = $("rename-input");
    if (box && (state.renameFocus || hadBox)) {
      // Focused when it's first shown, or again when it had focus; never taken from elsewhere.
      box.focus();
      if (state.renameFocus && !state.renameFailed) box.select();
      state.renameFocus = false;
    } else if (focused) {
      const again = list.querySelector(`[data-id="${CSS.escape(focused)}"]`);
      if (again) again.focus();
    }
    renderMeter(habits);
    renderInsight(habits);
  }

  /** Today as a chain seen from the side: one link per habit, lit when it's done. */
  function renderMeter(habits) {
    const meter = $("meter");
    const total = habits.length;
    meter.hidden = total === 0;
    if (!total) return;
    const done = habits.filter((h) => h.done).length;
    const all = done === total;
    meter.classList.toggle("all", all);
    meter.setAttribute("role", "img");
    meter.setAttribute("aria-label", all ? `All ${total} done today` : `${done} of ${total} done today`);
    $("meter-count").innerHTML = all
      ? `<b>${total}</b><span>All done</span>`
      : `<b>${done}</b><span>of ${total} done</span>`;

    const lw = total > 10 ? 26 : total > 6 ? 34 : 44; // link length
    const lh = Math.round(lw * 0.6);
    const sw = lw > 30 ? 5 : 4;
    const step = Math.round(lw * 0.66);
    const pad = sw;
    const W = lw + step * (total - 1) + pad * 2;
    const H = lh + pad * 2 + 4;
    const box = $("meter-chain");
    // Rebuild only when the number of links changes, so lit links can transition.
    if (box.dataset.n !== String(total)) {
      let s = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" aria-hidden="true">`;
      for (let i = 0; i < total; i++) {
        // Links sit a little up and down in turn, like a chain hanging loose.
        const y = pad + (i % 2 ? 4 : 0);
        s += `<rect class="link" x="${pad + i * step}" y="${y}" width="${lw}" height="${lh}" rx="${lh / 2}" style="stroke-width:${sw}"/>`;
      }
      box.innerHTML = s + "</svg>";
      box.dataset.n = String(total);
    }
    const links = box.querySelectorAll(".link");
    habits.forEach((h, i) => links[i] && links[i].classList.toggle("on", h.done));
  }

  /** One line computed from today and the history: the thing worth knowing right now. */
  function renderInsight(habits) {
    const el = $("insight");
    const total = habits.length;
    if (!total) {
      el.hidden = true;
      return;
    }
    const lanes = new Map(state.hist ? state.hist.habits.map((l) => [l.habitId, l]) : []);
    const q = (s) => `<q>${esc(s)}</q>`;
    let text;
    const risk = habits.filter((h) => !h.done && h.streak > 0).sort((a, b) => b.streak - a.streak)[0];
    const record = habits
      .filter((h) => h.done && h.streak >= 3 && lanes.get(h.habitId) && lanes.get(h.habitId).best <= h.streak)
      .sort((a, b) => b.streak - a.streak)[0];
    // Only what the meter doesn't say already: a streak at risk, or a new best.
    if (risk) {
      text = `Check off ${q(risk.name)} today to keep the ${risk.streak}-day streak.`;
    } else if (record) {
      text = `New best for ${q(record.name)}: ${record.streak} days in a row.`;
    } else {
      el.hidden = true;
      return;
    }
    el.innerHTML = text;
    el.classList.toggle("risk", !!risk);
    el.hidden = false;
  }

  async function toggle(id) {
    if (state.pending.has(id) || !state.day) return;
    const h = state.day.habits.find((x) => x.habitId === id);
    if (!h) return;
    const was = h.done;
    const before = { done: h.done, streak: h.streak };
    const lane = state.hist ? state.hist.habits.find((x) => x.habitId === id) : null;
    const laneBefore = lane ? { days: lane.days.slice(), streak: lane.streak, best: lane.best, checkIns: lane.checkIns } : null;

    // Show it at once; the server's answer follows.
    h.done = !was;
    h.streak = Math.max(0, h.streak + (was ? -1 : 1));
    if (lane) {
      lane.days = was ? lane.days.filter((d) => d !== state.today) : [...lane.days, state.today].sort();
      if (typeof lane.checkIns === "number") lane.checkIns += was ? -1 : 1;
      lane.streak = h.streak;
      lane.best = Math.max(lane.best, h.streak);
    }
    state.pending.add(id);
    render();

    const res = await call(was ? "undo_check_in" : "check_in", { habitId: id, date: state.today });
    state.pending.delete(id);
    if (res.error) {
      Object.assign(h, before);
      if (lane) Object.assign(lane, laneBefore);
      render();
      toast(`"${h.name}" couldn't be saved.`);
      return;
    }
    if (!was && typeof res.result.streak === "number") h.streak = res.result.streak;
    if (!state.pending.size) load();
    else render();
  }

  $("habits").addEventListener("click", (e) => {
    const more = e.target.closest("[data-more]");
    if (more) return openMenu(more);
    const rename = e.target.closest("[data-rename]");
    if (rename) return startRename(rename.dataset.rename);
    const del = e.target.closest("[data-delete]");
    if (del) return deleteHabit(del.dataset.delete);
    if (e.target.closest("[data-retry-rename]")) return saveRename($("rename-input"), true);
    const btn = e.target.closest("button.habit");
    if (btn) toggle(btn.dataset.id);
  });

  // ---------- A habit's ⋯ menu: Rename, Delete… ----------

  function closeMenus(except) {
    for (const m of document.querySelectorAll(".habit-more .more-menu")) {
      if (m === except) continue;
      m.hidden = true;
      m.previousElementSibling.setAttribute("aria-expanded", "false");
    }
  }
  function openMenu(btn) {
    const menu = btn.nextElementSibling;
    closeMenus(menu);
    menu.hidden = !menu.hidden;
    btn.setAttribute("aria-expanded", String(!menu.hidden));
    if (!menu.hidden) menu.querySelector("button").focus();
  }
  document.addEventListener("click", (e) => {
    if (!e.target.closest(".habit-more")) closeMenus();
  });
  document.addEventListener("keydown", (e) => {
    const menu = e.target.closest && e.target.closest(".habit-more .more-menu");
    if (!menu) return;
    if (e.key === "Escape") {
      e.preventDefault();
      closeMenus();
      menu.previousElementSibling.focus();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const items = [...menu.querySelectorAll(".menu-item")];
      const i = items.indexOf(e.target);
      items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length].focus();
    }
  });
  // Tab out of a menu closes it. (A click elsewhere closes it above; a click that leaves no focus, as in Safari, isn't
  // a way out of it here, or a tap on one of its items would close it first.)
  $("habits").addEventListener("focusout", (e) => {
    const more = e.target.closest && e.target.closest(".habit-more");
    if (more && e.relatedTarget && !more.contains(e.relatedTarget)) closeMenus();
  });

  let drawing = false;
  function startRename(id) {
    closeMenus();
    state.renaming = id;
    state.renameFailed = null;
    state.renameDraft = null;
    state.renameFocus = true;
    renderToday();
  }
  function endRename(id) {
    state.renaming = null;
    state.renameFailed = null;
    state.renameDraft = null;
    renderToday();
    const tile = $("habits").querySelector(`button.habit[data-id="${CSS.escape(id)}"]`);
    if (tile) tile.focus();
  }
  // A save in flight answers a second leave (Enter, then the blur it causes).
  let renaming = null;
  function saveRename(input, toTile = false) {
    if (!input || renaming) return renaming;
    const id = input.dataset.id;
    // Escape already put it back (its box goes, and leaving it then isn't a save).
    if (state.renaming !== id) return;
    const h = state.day.habits.find((x) => x.habitId === id);
    const value = input.value;
    const name = value.trim();
    // Left empty or as it was: nothing to save.
    if (!h || !name || name === h.name) return endRename(id);
    renaming = (async () => {
      const res = await call("rename_habit", { habitId: id, name });
      renaming = null;
      // The box is still this habit's when nothing else was opened or put back meanwhile.
      const mine = state.renaming === id;
      if (res.error) {
        // Gone meanwhile (deleted by an agent, or on another page): nothing left to rename.
        if (res.gone) {
          if (mine) {
            state.renaming = null;
            state.renameFailed = null;
            state.renameDraft = null;
          }
          toast(`Couldn't rename “${h.name}”: it was deleted.`);
          return load();
        }
        if (mine) {
          state.renameFailed = { value };
          state.renameDraft = null;
          renderToday();
        } else toast(`Couldn't rename “${h.name}”.`);
        return;
      }
      h.name = res.result.name;
      const lane = state.hist ? state.hist.habits.find((x) => x.habitId === id) : null;
      if (lane) lane.name = res.result.name;
      if (!mine) return render();
      state.renaming = null;
      state.renameFailed = null;
      state.renameDraft = null;
      // Enter (or Try again) puts focus back on the tile. A box left by Tab or a click keeps focus where it went, drawn again.
      const went = document.activeElement;
      render();
      // The owner moved on while it saved (a click outside the list): focus stays there.
      const away = went && went !== document.body && !$("habits").contains(went) && went.isConnected;
      if (toTile && !away) {
        const tile = $("habits").querySelector(`button.habit[data-id="${CSS.escape(id)}"]`);
        if (tile) tile.focus();
      } else refocus(went);
    })();
    return renaming;
  }
  /** Focus on the redrawn copy of an element in the list that a redraw replaced. One outside the list keeps it. */
  function refocus(el) {
    if (!el || el.isConnected || !el.dataset) return;
    const sel = el.dataset.more
      ? `[data-more="${CSS.escape(el.dataset.more)}"]`
      : el.dataset.id
        ? `${el.tagName.toLowerCase()}[data-id="${CSS.escape(el.dataset.id)}"]`
        : null;
    const again = sel && $("habits").querySelector(sel);
    if (again) again.focus();
  }
  $("habits").addEventListener("keydown", (e) => {
    if (e.target.id !== "rename-input") return;
    if (e.key === "Enter") (e.preventDefault(), saveRename(e.target, true));
    else if (e.key === "Escape") (e.preventDefault(), endRename(e.target.dataset.id));
  });
  $("habits").addEventListener("focusout", (e) => {
    // Leaving the box for its own Try again isn't leaving it.
    if (drawing) return;
    if (e.target.id === "rename-input" && !(e.relatedTarget && e.relatedTarget.closest("[data-retry-rename]"))) saveRename(e.target);
  });

  // Delete…: it asks first in Habits' own sheet, saying what goes with it; there's no Undo.
  async function deleteHabit(id) {
    closeMenus();
    const h = state.day.habits.find((x) => x.habitId === id);
    if (!h) return;
    const lane = state.hist ? state.hist.habits.find((x) => x.habitId === id) : null;
    const n = lane && typeof lane.checkIns === "number" ? lane.checkIns : 0;
    const text = n ? (n === 1 ? "The one check-in for it is deleted too." : `All ${n} check-ins for it are deleted too.`) : "";
    if (!(await confirmDelete(`Delete “${h.name}”?`, text))) {
      const again = $("habits").querySelector(`[data-more="${CSS.escape(id)}"]`);
      if (again) again.focus();
      return;
    }
    const res = await call("delete_habit", { habitId: id });
    const at = state.day.habits.findIndex((x) => x.habitId === id);
    if (res.error) {
      // Gone meanwhile (deleted by an agent, or on another page): what the owner asked for is done.
      if (!res.gone) return toast(`“${h.name}” couldn't be deleted.`);
      toast(`“${h.name}” was deleted already.`);
    } else toast(`Deleted ${h.name}`);
    await load();
    // Focus goes on to the habit after it (or before it, at the end), or to Add a habit when none are left.
    const tiles = $("habits").querySelectorAll("button.habit");
    const next = tiles[Math.min(at, tiles.length - 1)] || $("add-name");
    if (next) next.focus();
  }

  const dialog = $("confirm");
  function confirmDelete(title, text) {
    $("confirm-title").textContent = title;
    $("confirm-text").textContent = text;
    $("confirm-text").hidden = !text;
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

  // ---------- Add ----------

  // One box: Enter adds the habit.
  let adding = false;
  $("add-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = $("add-name");
    const err = $("add-error");
    const name = input.value.trim();
    if (!name || adding) {
      input.focus();
      return;
    }
    adding = true;
    const res = await call("add_habit", { name });
    adding = false;
    if (res.error) {
      err.textContent = res.error;
      err.hidden = false;
      input.setAttribute("aria-invalid", "true");
      input.focus();
      return;
    }
    err.hidden = true;
    input.removeAttribute("aria-invalid");
    input.value = "";
    await load();
    input.focus();
  });

  $("add-name").addEventListener("input", () => {
    if (!$("add-error").hidden) {
      $("add-error").hidden = true;
      $("add-name").removeAttribute("aria-invalid");
    }
  });

  $("retry").addEventListener("click", () => {
    $("load-error").hidden = true;
    $("habits").hidden = false;
    load();
  });

  // ---------- Weeks ----------

  function renderWeeks() {
    const sec = $("weeks");
    const hist = state.hist;
    if (!hist || !hist.habits.length) {
      sec.hidden = true;
      return;
    }
    sec.hidden = false;
    // Before any habit has a past or a check-in the board is all promise: say so in the subtitle.
    const started = hist.habits.some((h) => h.days.length || h.since < state.today);
    $("weeks-sub").textContent = started ? "The last five weeks." : "Your chains start today.";
    const elapsedFrom = (h) => {
      const from = h.since > state.start ? h.since : state.start;
      return Math.max(1, Math.round((parse(state.today) - parse(from)) / 864e5) + 1);
    };
    $("lanes").innerHTML = hist.habits
      .map((h) => {
        const n = h.days.length;
        const of = Math.min(elapsedFrom(h), state.span);
        const summary = `${h.name}: checked off on ${n} of the last ${of} ${plural(of, "day", "days")}`;
        const best = h.best
          ? `Best streak <b>${h.best}</b> ${plural(h.best, "day", "days")}`
          : h.since >= state.today
            ? "Started today"
            : "No streaks yet";
        return `<li class="lane board-row" data-id="${esc(h.habitId)}">
          <div class="lane-label"><span class="lane-name">${esc(h.name)}</span><span class="lane-best">${best}</span></div>
          <div class="chain" role="img" aria-label="${esc(summary)}"></div>
        </li>`;
      })
      .join("");
    lastWidth = 0;
    draw();
  }

  function geometry(W) {
    const cols = WEEKS * 7;
    const gap = W < 520 ? 5 : 10;
    const colW = (W - gap * (WEEKS - 1)) / cols;
    const x = (i) => i * colW + Math.floor(i / 7) * gap;
    return { cols, gap, colW, x };
  }

  const r1 = (n) => Math.round(n * 10) / 10;

  function drawAxis(g, W) {
    const t = state.span - 1;
    const showWeekdays = g.colW >= 13;
    const height = showWeekdays ? 34 : 24;
    let s = `<svg viewBox="0 0 ${r1(W)} ${height}" height="${height}">`;
    for (let k = 0; k < WEEKS; k++) {
      const d = addDays(state.start, 7 * k);
      s += `<text class="wk" x="${r1(g.x(7 * k) + 1)}" y="12">${esc(fmtShort.format(parse(d)))}</text>`;
    }
    if (showWeekdays) {
      for (let i = 0; i < g.cols; i++) {
        const cx = g.x(i) + g.colW / 2;
        s += `<text class="wd${i === t ? " today" : ""}" x="${r1(cx)}" y="29" text-anchor="middle">${esc(fmtWd.format(parse(addDays(state.start, i))))}</text>`;
      }
    } else {
      const cx = g.x(t) + g.colW / 2;
      s += `<path class="today-mark" d="M${r1(cx - 4)} 17 h8 l-4 5 z"/>`;
    }
    $("axis").innerHTML = s + "</svg>";
  }

  function laneSvg(h, g, W) {
    const t = state.span - 1;
    const H = g.colW >= 14 ? 20 : 13;
    const height = H + 8;
    const cy = height / 2;
    const done = new Set(h.days);
    const dates = [];
    for (let i = 0; i <= t; i++) dates.push(addDays(state.start, i));
    const isDone = (i) => done.has(dates[i]);
    let sIdx = dates.findIndex((d) => d >= h.since);
    if (h.since < state.start) sIdx = 0;
    if (sIdx < 0) sIdx = t;
    const center = (i) => g.x(i) + g.colW / 2;
    const inset = Math.min(2, g.colW * 0.14);
    const cw = g.colW - 2 * inset; // one day's cell
    const crx = Math.min(cw / 2, 5);
    const cell = (cls, i) =>
      `<rect class="${cls}" x="${r1(g.x(i) + inset)}" y="${r1(cy - H / 2)}" width="${r1(cw)}" height="${H}" rx="${r1(crx)}"/>`;

    // Narrow phone cells are too small for dashes: draw them as plain outlines.
    let s = `<svg viewBox="0 0 ${r1(W)} ${height}" height="${height}" aria-hidden="true"${g.colW < 12 ? ' class="narrow"' : ""}>`;
    s += `<rect class="band" x="${r1(g.x(t) - 1)}" y="0" width="${r1(g.colW + 2)}" height="${height}" rx="5"/>`;

    // Before tracking: a faint dot per day. Tracked days missed: an empty cell, the gap in the chain.
    const dotR = Math.max(1.1, Math.min(1.7, g.colW * 0.1));
    for (let i = 0; i < sIdx; i++) s += `<circle class="pre" cx="${r1(center(i))}" cy="${cy}" r="${r1(dotR)}"/>`;
    for (let i = sIdx; i < t; i++) if (!isDone(i)) s += cell("gap", i);
    if (!isDone(t)) s += cell("due", t);
    // The rest of this week, still ahead.
    for (let i = t + 1; i < g.cols; i++) s += cell("ahead", i);

    // Runs of consecutive days become one capsule; the run still alive is solid.
    const liveEnd = isDone(t) ? t : t - 1;
    for (let i = 0; i <= t; ) {
      if (!isDone(i)) {
        i++;
        continue;
      }
      let j = i;
      while (j + 1 <= t && isDone(j + 1)) j++;
      const live = j === liveEnd;
      const len = live ? Math.max(h.streak, j - i + 1) : j - i + 1;
      const carries = i === 0 && len > j - i + 1; // continues from before the window
      const x0 = carries ? -6 : g.x(i) + inset;
      const x1 = g.x(j) + g.colW - inset;
      const w = Math.max(x1 - x0, 5);
      const kind = live ? "live" : "past";
      s += `<rect class="run ${kind}" x="${r1(x0)}" y="${r1(cy - H / 2)}" width="${r1(w)}" height="${H}" rx="${r1(Math.min(H / 2, w / 2))}"/>`;
      const label = String(len);
      const known = live || i > 0;
      if (known && len >= 2 && w >= label.length * 7 + 10) {
        s += `<text class="run-n ${kind}" x="${r1(x0 + w / 2)}" y="${r1(cy + 0.5)}">${label}</text>`;
      }
      i = j + 1;
    }
    return s + "</svg>";
  }

  let lastWidth = 0;
  function draw() {
    if (!state.hist || $("weeks").hidden) return;
    const W = $("axis").clientWidth;
    if (!W || W === lastWidth) return;
    lastWidth = W;
    const g = geometry(W);
    drawAxis(g, W);
    const byId = new Map(state.hist.habits.map((h) => [h.habitId, h]));
    for (const li of $("lanes").children) {
      const h = byId.get(li.dataset.id);
      if (h) li.querySelector(".chain").innerHTML = laneSvg(h, g, W);
    }
  }

  let frame = 0;
  window.addEventListener("resize", () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(draw);
  });

  // ---------- A new day ----------

  function rollover() {
    const now = zoneToday();
    if (now !== state.today && !state.pending.size) {
      state.today = now;
      load();
    }
  }
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") rollover();
  });
  setInterval(rollover, 60000);

  // ---------- Start ----------

  load().then(() => {
    if (state.day && !state.day.habits.length) $("add-name").focus();
  });
})();
