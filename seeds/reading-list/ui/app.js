// SPDX-License-Identifier: Apache-2.0
"use strict";
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const SVG = "http://www.w3.org/2000/svg";

  function el(tag, props, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === "class") n.className = v;
      else if (k === "text") n.textContent = v;
      else if (k === "style") n.style.cssText = v;
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? "" : String(v));
    }
    for (const c of kids.flat()) if (c != null && c !== false) n.append(c);
    return n;
  }
  function svg(tag, attrs, ...kids) {
    const n = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs || {})) n.setAttribute(k, String(v));
    for (const c of kids) n.append(c);
    return n;
  }

  // ---------- formatting ----------
  const num = new Intl.NumberFormat();
  const dayMonth = new Intl.DateTimeFormat(globalThis.hewn?.locale, { day: "numeric", month: "short" });
  const dayMonthYear = new Intl.DateTimeFormat(globalThis.hewn?.locale, { day: "numeric", month: "short", year: "numeric" });
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  // Today in the owner's zone (Settings › General), else the browser's, as the operations count it.
  const todayIso = () => {
    const parts = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: globalThis.hewn?.timeZone }).formatToParts(new Date());
    return ["year", "month", "day"].map((t) => parts.find((p) => p.type === t).value).join("-");
  };
  const parseDay = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
  function dateLabel(s) {
    const d = parseDay(s);
    return d.getFullYear() === Number(todayIso().slice(0, 4)) ? dayMonth.format(d) : dayMonthYear.format(d);
  }
  function relDay(s) {
    const days = Math.round((parseDay(todayIso()) - parseDay(s)) / 86400000);
    if (days <= 0) return "today";
    if (days === 1) return "yesterday";
    if (days < 14) return `${days} days ago`;
    if (days < 60) return `${Math.round(days / 7)} weeks ago`;
    if (days < 365) return `${Math.round(days / 30)} months ago`;
    const y = Math.round(days / 365);
    return y === 1 ? "a year ago" : `${y} years ago`;
  }
  const pct = (b) => (b.pages ? Math.min(100, Math.round((b.page / b.pages) * 100)) : null);
  function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
  const cloth = (b) => `var(--cloth-${(hash(b.bookId) % 6) + 1})`;

  // ---------- api ----------
  /** One plain line for each action that failed. */
  const SAID = {
    list_books: "Your books couldn't be loaded.",
    set_progress: "Your page number couldn't be saved.",
    set_isbn: "The ISBN couldn't be saved.",
    add_book: "The book couldn't be added.",
    finish_book: "The book couldn't be marked as finished.",
    remove_book: "The book couldn't be deleted.",
    restore_book: "The book couldn't be put back.",
  };

  async function api(op, input) {
    try {
      const out = await hewn.call(op, input);
      if (!out || out.error) {
        // The platform's own words (an operation and a raw error) are for the log; the page says one plain line.
        console.warn(op, out && out.message);
        return { error: SAID[op] ?? "That didn't work." };
      }
      return { result: out.result };
    } catch {
      return { error: "Couldn't reach your reading list." };
    }
  }

  function toast(msg, action) {
    const t = el("div", { class: "toast", role: "status" }, el("span", { text: msg }));
    if (action) t.append(el("button", { type: "button", class: "sm", onclick: () => { t.remove(); action.run(); } }, action.label));
    $("#toasts").append(t);
    setTimeout(() => t.remove(), action ? 7000 : 3200);
  }
  // An ISBN checked here before it's sent, as the app checks it (ISBN-10 or -13, its check digit): a typo is said under its
  // box, not refused by the app.
  const ISBN_BAD = "Check the digits of the ISBN.";
  function isbnOk(raw) {
    const s = String(raw).replace(/[\s-]/g, "").toUpperCase();
    if (/^\d{9}[\dX]$/.test(s)) return [...s].reduce((n, c, i) => n + (c === "X" ? 10 : Number(c)) * (10 - i), 0) % 11 === 0;
    if (/^\d{13}$/.test(s)) return [...s].reduce((n, c, i) => n + Number(c) * (i % 2 ? 3 : 1), 0) % 10 === 0;
    return false;
  }
  function showErr(node, msg) { node.textContent = msg || ""; node.hidden = !msg; }
  /**
   * A field that couldn't save (DESIGN-SYSTEM, "Forms that save as you edit"): what was typed stays, the box turns red,
   * and the line under it says "Couldn't save." with a Try again link. A wrong value says why, with no Try again.
   */
  function failLine(node, msg, retry) {
    node.replaceChildren(el("span", { text: msg }), ...(retry ? [el("button", { type: "button", onclick: retry }, "Try again")] : []));
    node.hidden = false;
  }

  // ---------- state ----------
  let books = [];
  let showAllPile = false;
  let showAllDone = false;
  let firstRender = true;

  async function load() {
    const r = await api("list_books", {});
    if (r.error) {
      showErr($("#pageError"), r.error);
      books = [];
    } else {
      showErr($("#pageError"), "");
      books = r.result.books || [];
    }
    render();
    loadCovers();
  }

  // ---------- covers: from Open Library by ISBN, kept by the app; the drawn cloth cover until one comes ----------
  const coverSrc = new Map(); // bookId → data: URL
  const asked = new Set(); // books whose cover was fetched on this visit
  const srcOf = (c) => `data:${c.media_type};base64,${c.image}`;
  async function loadCovers() {
    const kept = books.filter((b) => b.cover === "found" && !coverSrc.has(b.bookId)).map((b) => b.bookId);
    for (let i = 0; i < kept.length; i += 100) {
      const r = await api("get_covers", { bookIds: kept.slice(i, i + 100) });
      for (const c of r.result?.covers ?? []) coverSrc.set(c.bookId, srcOf(c));
    }
    paintCovers();
    for (const b of books.filter((x) => x.cover === "not_fetched" && !asked.has(x.bookId))) {
      asked.add(b.bookId);
      const r = await api("fetch_cover", { bookId: b.bookId });
      if (!r.result || r.result.unavailable) continue; // Open Library unreachable: the drawn cover stays, and the next visit asks again
      b.cover = r.result.cover ? "found" : "missing";
      if (r.result.cover) coverSrc.set(b.bookId, srcOf(r.result.cover));
      paintCovers();
    }
  }
  function paintCovers() {
    for (const n of $$("[data-cover]")) {
      const src = coverSrc.get(n.dataset.cover);
      if (!src || n.querySelector("img")) continue;
      n.classList.add("has-img");
      n.append(el("img", { src, alt: "" }));
    }
  }

  function render() {
    const reading = books.filter((b) => b.status === "reading");
    const want = books.filter((b) => b.status === "want");
    const done = books.filter((b) => b.status === "finished");
    renderReading(reading, want.length > 0, readingPace(done));
    renderPile(want);
    renderYear(done);
    renderDoneList(done);
    paintCovers();
    if (firstRender) {
      firstRender = false;
      const target = location.hash && document.getElementById(location.hash.slice(1));
      if (target) target.scrollIntoView({ block: "start" });
    }
  }

  // ---------- reading now ----------
  // Pages a day, learned from the books finished in the last year: the pages of every
  // book after the first, over the days since that first one was finished.
  function readingPace(done) {
    const today = parseDay(todayIso());
    const cutoff = today - 365 * 86400000;
    const w = done.filter((b) => b.finishedOn && b.pages && parseDay(b.finishedOn) >= cutoff).sort(byFinished);
    if (w.length < 2) return null;
    const days = (today - parseDay(w[0].finishedOn)) / 86400000;
    if (days < 14) return null;
    const pages = w.slice(1).reduce((s, b) => s + b.pages, 0);
    return pages > 0 ? pages / days : null;
  }
  function spanWords(days) {
    if (days <= 1) return "about a day";
    if (days < 14) return `about ${days} days`;
    if (days < 63) return `about ${Math.round(days / 7)} weeks`;
    return `about ${Math.round(days / 30)} months`;
  }

  function renderReading(list, hasPile, pace) {
    const wrap = $("#readingList");
    wrap.removeAttribute("aria-busy");
    $("#readingCount").textContent = list.length ? String(list.length) : "";
    wrap.replaceChildren();
    if (!list.length) {
      wrap.append(
        el("div", { class: "empty now-empty" },
          nightstandGlyph(),
          el("strong", { text: "Nothing on the nightstand" }),
          el("button", { type: "button", class: "primary", onclick: () => openAdd("reading") }, "Add a book you're reading"),
        ),
      );
      return;
    }
    for (const b of list) wrap.append(nowCard(b, pace));
    fitCovers(wrap);
  }

  function nightstandGlyph() {
    return svg("svg", { width: 56, height: 40, viewBox: "0 0 56 40", class: "glyph", "aria-hidden": "true" },
      svg("rect", { x: 8, y: 26, width: 40, height: 8, rx: 2, fill: "var(--cloth-1)" }),
      svg("rect", { x: 12, y: 18, width: 34, height: 8, rx: 2, fill: "var(--cloth-2)" }),
      svg("rect", { x: 10, y: 10, width: 30, height: 8, rx: 2, fill: "var(--cloth-3)" }),
      svg("rect", { x: 4, y: 34, width: 48, height: 3, rx: 1.5, fill: "var(--text-3)" }),
    );
  }

  // Three pixel dots, centred, for the ⋯ menu.
  function moreGlyph() {
    const g = svg("svg", { viewBox: "0 0 5 5", "shape-rendering": "crispEdges", "aria-hidden": "true", class: "more-glyph" });
    for (const x of [0, 2, 4]) g.append(svg("rect", { x, y: 2, width: 1, height: 1 }));
    return g;
  }

  // A book on the nightstand (D5): the cover, title and author, and the page as the big number, which is the field:
  // tap it, type, and it saves on Enter or when you leave it. With a page count, a thin bar and "of 412" under it.
  // Finished it is the one button, and Delete sits in the ⋯ menu.
  function nowCard(b, pace) {
    const p = pct(b);
    const atEnd = p === 100;
    const err = el("div", { class: "field-error", role: "alert", hidden: true, id: `page-${b.bookId}-err` });
    const input = el("input", {
      type: "number", min: 0, step: 1, inputmode: "numeric", value: b.page, id: `page-${b.bookId}`, class: "page-big",
      max: b.pages || null, "aria-label": "Page", "aria-describedby": [b.pages ? `of-${b.bookId}` : "", `page-${b.bookId}-err`].join(" ").trim(),
      style: `--digits:${Math.max(1, String(b.page).length)}`,
      onfocus: (e) => e.target.select(),
      oninput: (e) => e.target.style.setProperty("--digits", Math.max(1, e.target.value.length)),
    });
    let busy = false;
    const savePage = async () => {
      if (busy) return;
      const page = Number(input.value);
      if (input.value.trim() === "" || !Number.isInteger(page) || page < 0) {
        input.setAttribute("aria-invalid", "true");
        failLine(err, "Enter a whole page number.");
        return;
      }
      if (b.pages && page > b.pages) {
        input.setAttribute("aria-invalid", "true");
        failLine(err, `The book has ${num.format(b.pages)} pages.`);
        return;
      }
      if (page === b.page) { input.removeAttribute("aria-invalid"); showErr(err, ""); return; }
      input.removeAttribute("aria-invalid");
      showErr(err, "");
      busy = true;
      const r = await api("set_progress", { bookId: b.bookId, page });
      busy = false;
      if (r.error) {
        // What was typed stays, so Try again sends it again.
        input.setAttribute("aria-invalid", "true");
        // Try again puts focus back in the box first, so it's there whether the save goes through or not.
        failLine(err, "Couldn't save.", () => { input.focus(); savePage(); });
        return;
      }
      // Only this card is drawn again, so the other cards stay as they are: a page typed there, and a save that failed
      // with Try again. Focus stays where it went (this card's Finished it or ⋯, or another card).
      const card = input.closest(".now-card");
      const focusId = card?.contains(document.activeElement) ? document.activeElement.id : null;
      b.page = r.result.page;
      // Nothing says it saved: the bar and the pace line show the new page.
      if (!card?.isConnected) return render();
      const fresh = nowCard(b, pace);
      card.replaceWith(fresh);
      fitCovers(fresh);
      paintCovers();
      if (focusId) document.getElementById(focusId)?.focus();
    };
    const form = el("form", { class: "page-field", novalidate: true },
      el("span", { class: "unit", "aria-hidden": "true", text: "page" }),
      input,
    );
    form.addEventListener("submit", (e) => { e.preventDefault(); savePage(); });
    input.addEventListener("change", savePage);

    const left = b.pages ? b.pages - b.page : null;
    // The bar and "of 304" say how far: under them, only how long at your pace, once there is a pace.
    const span = pace && left > 0 ? spanWords(Math.ceil(left / pace)) : null;
    const eta = span ? `${span[0].toUpperCase()}${span.slice(1)} to go at your pace.` : atEnd ? "Last page reached." : null;
    // A card with an ISBN changes it from ⋯; one without has Add ISBN… on the card.
    const isbn = isbnLine(b, { link: !b.isbn });
    const more = moreMenu(b, [
      b.isbn && ["Change ISBN…", (_, back) => { isbn.back = back; isbn.open(); }],
      [`Delete ${b.title}…`, (btn, back) => deleteBook(b, btn, back), true],
    ].filter(Boolean));
    return el("article", { class: "now-card" + (atEnd ? " at-end" : ""), style: `--cloth:${cloth(b)}`, "aria-label": b.title },
      el("div", { class: "cover", "aria-hidden": "true", "data-cover": b.bookId },
        el("span", { class: "cover-t", text: b.title }),
        b.author ? el("span", { class: "cover-a", text: b.author }) : null,
      ),
      el("div", { class: "now-head" },
        el("div", { class: "titles" },
          el("h3", { text: b.title }),
          b.author ? el("p", { class: "author", text: b.author }) : null,
          isbn,
        ),
        form,
      ),
      err,
      b.pages ? el("div", { class: "thin" },
        el("div", { class: "thin-bar", role: "progressbar", "aria-valuemin": 0, "aria-valuemax": b.pages, "aria-valuenow": b.page, "aria-valuetext": `page ${b.page} of ${b.pages}` },
          el("i", { style: `width:${p}%` })),
        el("span", { class: "of", id: `of-${b.bookId}`, text: `of ${num.format(b.pages)}` }),
      ) : null,
      eta ? el("p", { class: "pace", text: eta }) : null,
      el("div", { class: "controls" },
        el("button", { type: "button", id: `finish-${b.bookId}`, class: atEnd ? "primary" : "", onclick: () => openFinish(b) }, "Finished it"),
        more,
      ),
    );
  }

  /**
   * A box for the ISBN, saved on Enter or when it's left; the cover follows. On a card without one, "Add ISBN…" opens
   * it. From a ⋯ menu (Change ISBN… or Add ISBN…), `wrap.open()` opens it with no link of its own, and Esc goes back
   * to `back`.
   */
  function isbnLine(b, { link = true, back = null } = {}) {
    const wrap = el("div", { class: "isbn-line" });
    // The box saves as it goes, as the page number does: on Enter or when it's left. Esc, or leaving it empty or
    // unchanged, puts it back as it was. No Save button.
    const openForm = () => {
      const id = `isbn-${b.bookId}`;
      const err = el("div", { class: "field-error", role: "alert", hidden: true, id: `${id}-err` });
      const input = el("input", { type: "text", maxlength: 20, inputmode: "text", autocomplete: "off", spellcheck: "false", enterkeyhint: "done", id, "aria-describedby": `${id}-err`, value: b.isbn || "" });
      let done = false;
      const close = (refocus = true) => {
        done = true;
        // Emptied, not taken away: a second Change ISBN… opens it again.
        wrap.replaceChildren(...(open ? [open] : []));
        if (refocus) (open ?? wrap.back ?? back)?.focus();
      };
      const form = el("form", { class: "page-form isbn-form", novalidate: true },
        el("label", { for: id, text: "ISBN" }),
        input,
      );
      let saving = false;
      // `left`: the box lost focus, so focus stays where it went.
      const save = async (left) => {
        if (done || saving) return;
        const isbn = input.value.trim();
        if (!isbn || isbn === (b.isbn || "")) return close(!left);
        if (!isbnOk(isbn)) {
          input.setAttribute("aria-invalid", "true");
          showErr(err, ISBN_BAD);
          if (!left) input.focus();
          return;
        }
        saving = true;
        showErr(err, "");
        input.setAttribute("aria-busy", "true");
        const r = await api("set_isbn", { bookId: b.bookId, isbn });
        saving = false;
        input.removeAttribute("aria-busy");
        if (r.error) {
          input.setAttribute("aria-invalid", "true");
          failLine(err, "Couldn't save.", () => { input.focus(); save(false); });
          return;
        }
        done = true;
        b.isbn = r.result.isbn;
        // The old ISBN's cover goes: the new one's is fetched as the page loads.
        coverSrc.delete(b.bookId);
        asked.delete(b.bookId);
        // The page fetches a cover it doesn't have yet once it loads. Focus goes to the card's Finished it, or a finished
        // book's ⋯, unless it went somewhere else.
        const went = left ? document.activeElement?.id : null;
        await load();
        (went ? document.getElementById(went) : document.getElementById(`finish-${b.bookId}`) ?? document.getElementById(`more-${b.bookId}`))?.focus();
      };
      form.addEventListener("submit", (e) => { e.preventDefault(); save(false); });
      input.addEventListener("blur", () => save(true));
      form.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); close(); } });
      input.addEventListener("input", () => { input.removeAttribute("aria-invalid"); showErr(err, ""); });
      wrap.replaceChildren(form, err);
      input.focus();
    };
    const open = link ? el("button", { type: "button", class: "link sm", onclick: openForm }, "Add ISBN…") : null;
    if (open) wrap.append(open);
    wrap.open = openForm;
    return wrap;
  }

  /** A book's ⋯ menu: each item a [label, onPick, danger] that runs with the menu closed. */
  function moreMenu(b, items) {
    const more = el("details", { class: "book-more" });
    const summary = el("summary", { id: `more-${b.bookId}`, "aria-label": `More for ${b.title}` }, moreGlyph());
    more.append(summary, el("div", { class: "menu book-menu" },
      ...items.map(([label, onPick, danger]) => el("button", { type: "button", class: danger ? "danger" : "", onclick: (e) => { more.open = false; onPick(e.currentTarget, summary); } }, label)),
    ));
    more.addEventListener("keydown", (e) => { if (e.key === "Escape" && more.open) { e.preventDefault(); more.open = false; summary.focus(); } });
    // A press outside, Tab past it, or another ⋯ opening shuts it.
    more.addEventListener("focusout", (e) => { if (e.relatedTarget && !more.contains(e.relatedTarget)) more.open = false; });
    more.addEventListener("toggle", () => {
      if (!more.open) return;
      for (const d of document.querySelectorAll("details.book-more[open]")) if (d !== more) d.open = false;
      const outside = (e) => { if (!more.contains(e.target)) more.open = false; };
      document.addEventListener("pointerdown", outside, true);
      more.addEventListener("toggle", () => document.removeEventListener("pointerdown", outside, true), { once: true });
    });
    return more;
  }

  // shrink a cover's title until its longest word fits whole instead of breaking mid-word
  function fitCovers(root) {
    for (const t of $$(".cover-t", root)) {
      if (!t.clientWidth) continue; // hidden (phone covers show no text)
      let size = 10.5;
      t.style.fontSize = "";
      while (t.scrollWidth > t.clientWidth + 0.5 && size > 6.5) {
        size -= 0.5;
        t.style.fontSize = `${size}px`;
      }
    }
  }

  // ---------- want to read: the pile ----------
  function renderPile(want) {
    const wrap = $("#pile");
    $("#wantCount").textContent = want.length ? String(want.length) : "";
    wrap.replaceChildren();
    if (!want.length) {
      wrap.append(el("div", { class: "empty small-empty" },
        el("strong", { text: "The pile is empty" }),
        el("button", { type: "button", onclick: () => openAdd("want") }, "Add one to the pile"),
      ));
      return;
    }
    const shown = showAllPile ? want : want.slice(0, 7);
    const maxPages = Math.max(...want.map((b) => b.pages || 300), 300);
    const ul = el("ul", { class: "pile", "aria-label": "Books you want to read, newest on top" });
    for (const b of shown) {
      const h = hash(b.bookId);
      const pages = b.pages || 300;
      const width = 82 + Math.round(((h % 1000) / 1000) * 14); // 82–96 % of the lane
      const thick = Math.round(38 + Math.min(1, pages / Math.max(maxPages, 600)) * 16); // 38–54 px: thicker books, more pages
      const shift = (h >>> 10) % 10; // a messy pile
      ul.append(el("li", { class: "pile-row" },
        el("div", { class: "flat", style: `--cloth:${cloth(b)};width:calc(${width}% - ${shift}px);height:${thick}px;margin-left:${shift}px`, title: [b.title, b.author].filter(Boolean).join(", ") },
          el("span", { class: "words" },
            el("span", { class: "t", text: b.title }),
            b.author ? el("span", { class: "a", text: b.author }) : null,
          ),
          b.pages ? el("span", { class: "pp", text: `${num.format(b.pages)} pages` }) : null,
        ),
        el("div", { class: "pile-actions" },
          el("button", { type: "button", class: "sm start", "aria-label": `Start ${b.title}`, onclick: (e) => startBook(b, e.currentTarget) }, "Start"),
          delX(b),
        ),
      ));
    }
    wrap.append(ul);
    if (want.length > 7) {
      wrap.append(el("button", { type: "button", class: "link more", onclick: () => { showAllPile = !showAllPile; render(); } },
        showAllPile ? "Show fewer" : `Show all ${want.length}`));
    }
  }

  // A finished book's ⋯: its ISBN (added or changed, for the cover on the shelf) and Delete, which asks first.
  function doneMore(b) {
    const more = moreMenu(b, [
      [b.isbn ? "Change ISBN…" : "Add ISBN…", (_, back) => {
        const li = more.closest("li");
        li.querySelector(".isbn-line")?.remove();
        const line = isbnLine(b, { link: false, back });
        li.append(line);
        line.open();
      }],
      [`Delete ${b.title}…`, (btn, back) => deleteBook(b, btn, back), true],
    ]);
    return more;
  }

  // A row's pixel ✕ (#666): the book goes at once, with Undo in a toast.
  function delX(b) {
    return el("button", { type: "button", class: "del-x", "aria-label": `Delete ${b.title}`, onclick: (e) => removeBook(b, e.currentTarget) });
  }

  async function startBook(b, btn) {
    btn.disabled = true;
    btn.textContent = "Starting…";
    const r = await api("set_progress", { bookId: b.bookId, page: b.page || 0 });
    if (r.error) {
      btn.disabled = false;
      btn.textContent = "Start";
      showErr($("#pageError"), `${b.title} couldn't be started.`);
      return;
    }
    showErr($("#pageError"), "");
    b.status = "reading";
    render();
    toast(`${b.title} is on the nightstand`);
    const input = document.getElementById(`page-${b.bookId}`);
    if (input) { input.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }); input.focus({ preventScroll: true }); }
  }

  // ---------- finished: the shelf ----------
  function byFinished(a, b) { return (a.finishedOn || "").localeCompare(b.finishedOn || ""); }

  // ---------- the year shelf: one bay per month, each finished book standing where it was finished ----------
  const monShort = new Intl.DateTimeFormat(globalThis.hewn?.locale, { month: "short" });
  const monLong = new Intl.DateTimeFormat(globalThis.hewn?.locale, { month: "long" });
  let shelfYear = null;

  function renderYear(done) {
    const now = parseDay(todayIso());
    const thisYear = now.getFullYear();
    const years = [...new Set(done.filter((b) => b.finishedOn).map((b) => Number(b.finishedOn.slice(0, 4))))].sort((a, b) => b - a);
    if (shelfYear == null || !years.includes(shelfYear)) shelfYear = !years.length || years.includes(thisYear) ? thisYear : years[0];
    const y = shelfYear;
    $("#yearH").textContent = String(y);

    const pick = $("#yearPick");
    pick.replaceChildren();
    pick.hidden = years.length < 2;
    if (years.length > 1) {
      for (const yy of years) {
        pick.append(el("button", { type: "button", class: "chip plain", "aria-pressed": String(yy === y), onclick: () => { shelfYear = yy; render(); } }, String(yy)));
      }
    }

    const inYear = done.filter((b) => (b.finishedOn || "").startsWith(`${y}-`)).sort(byFinished);
    renderFigs(inYear, y, thisYear);

    const nowMonth = y === thisYear ? now.getMonth() : 12;
    const ol = el("ol", { class: "bays", "aria-label": `Books finished in ${y}, month by month` });
    for (let m = 0; m < 12; m++) {
      const d = new Date(y, m, 1);
      const list = inYear.filter((b) => Number(b.finishedOn.slice(5, 7)) === m + 1);
      const future = y === thisYear && m > nowMonth;
      ol.append(el("li", {
        class: "bay" + (future ? " future" : "") + (y === thisYear && m === nowMonth ? " now" : "") + (list.length ? " has" : ""),
        "aria-label": `${monLong.format(d)}: ${list.length ? list.map((b) => b.title + (b.rating ? `, ${b.rating} of 5` : "")).join(". ") : future ? "still to come" : "none finished"}`,
      },
        el("div", { class: "bay-books", "aria-hidden": "true" }, ...list.map(spine)),
        el("span", { class: "mon", "aria-hidden": "true", text: monShort.format(d) }),
      ));
    }
    const wrap = $("#yearShelf");
    wrap.replaceChildren(ol);
  }

  function spine(b) {
    const h = hash(b.bookId);
    const pages = b.pages || 280;
    const w = Math.max(20, Math.min(44, Math.round(pages / 9))); // thicker for longer books
    const tall = Math.max(68 + (h % 22), Math.min(97, 52 + b.title.length * 2.4)); // % of the bay; long titles stand taller
    const label = `${b.title}${b.author ? `, ${b.author}` : ""}, finished ${dateLabel(b.finishedOn)}${b.rating ? `, rated ${b.rating} of 5` : ""}`;
    return el("div", { class: "spine", style: `--cloth:${cloth(b)};flex-basis:${w}px;height:${tall}%`, title: label },
      el("span", { class: "spine-t", text: b.title }),
      el("span", { class: "gilt-dots" }, ...Array.from({ length: b.rating || 0 }, () => el("i"))),
    );
  }

  function renderFigs(inYear, y, thisYear) {
    const box = $("#yearFigs");
    const paceLine = $("#paceLine");
    if (!inYear.length) {
      box.replaceChildren(el("p", { class: "figs-empty", text: y === thisYear ? "Nothing finished yet this year." : `Nothing finished in ${y}.` }));
      paceLine.hidden = true;
      return;
    }
    const pages = inYear.reduce((s, b) => s + (b.pages || 0), 0);
    const rated = inYear.filter((b) => b.rating);
    const avg = rated.length ? rated.reduce((s, b) => s + b.rating, 0) / rated.length : null;
    const fig = (cls, value, label, extra) => el("div", { class: "fig " + cls }, el("span", { class: "v" }, value, extra || null), el("span", { class: "l", text: label }));
    // replaceChildren writes a null as the text "null": a figure with nothing to show is left out.
    box.replaceChildren(
      ...[
        fig("books", String(inYear.length), inYear.length === 1 ? "book finished" : "books finished"),
        pages ? fig("pages", num.format(pages), "pages read") : null,
        avg != null ? fig("avg", avg.toFixed(1), rated.length === 1 ? "rating" : "average rating", stars(Math.round(avg), 12)) : null,
      ].filter(Boolean),
    );
    const start = new Date(y, 0, 1);
    const end = y === thisYear ? parseDay(todayIso()) : new Date(y, 11, 31);
    const days = Math.max(1, Math.round((end - start) / 86400000) + 1);
    const per = days / inYear.length;
    if (inYear.length >= 2) {
      const every = per < 10 ? `${Math.max(1, Math.round(per))} days` : `${Math.round(per / 7)} weeks`;
      paceLine.textContent = y === thisYear ? `One book every ${every} so far this year.` : `One book every ${every} that year.`;
      paceLine.hidden = false;
    } else paceLine.hidden = true;
  }

  function stars(n, size = 14) {
    const g = svg("svg", { class: "stars", width: size * 5 + 8, height: size, viewBox: `0 0 ${5 * 20 + 8} 20`, role: "img", "aria-label": n ? `${n} of 5` : "Not rated" });
    for (let i = 0; i < 5; i++) {
      g.append(svg("path", {
        d: "M10 1.5l2.6 5.5 6 .7-4.4 4.1 1.2 6-5.4-3-5.4 3 1.2-6L1.4 7.7l6-.7z",
        transform: `translate(${i * 22} 0)`,
        class: i < n ? "on" : "off",
      }));
    }
    return g;
  }

  function renderDoneList(done) {
    const wrap = $("#doneList");
    $("#doneCount").textContent = done.length ? String(done.length) : "";
    wrap.replaceChildren();
    if (!done.length) {
      wrap.append(el("div", { class: "empty small-empty" },
        el("strong", { text: "Nothing finished yet" }),
      ));
      return;
    }
    const sorted = [...done].sort(byFinished).reverse();
    const shown = showAllDone ? sorted : sorted.slice(0, 6);
    const ul = el("ul", { class: "done-list", "aria-label": "Finished books, most recent first" });
    for (const b of shown) {
      ul.append(el("li", {},
        el("span", { class: "swatch", style: `--cloth:${cloth(b)}`, "aria-hidden": "true", "data-cover": b.bookId }),
        el("span", { class: "dt", text: b.title }),
        el("span", { class: "sub", text: b.author || "" }),
        b.rating ? stars(b.rating) : el("span", { class: "unrated", text: "Not rated" }),
        el("div", { class: "when", title: b.finishedOn ? relDay(b.finishedOn) : null },
          b.finishedOn ? el("span", { class: "abs", text: dateLabel(b.finishedOn) }) : null,
          b.finishedOn ? el("span", { class: "rel", text: relDay(b.finishedOn) }) : null,
        ),
        doneMore(b),
      ));
    }
    wrap.append(ul);
    if (sorted.length > 6) {
      wrap.append(el("button", { type: "button", class: "link more", onclick: () => { showAllDone = !showAllDone; render(); } },
        showAllDone ? "Show fewer" : `Show all ${sorted.length}`));
    }
  }

  // ---------- add ----------
  let addStatus = "want";
  function setAddStatus(s) {
    addStatus = s;
    for (const b of $$("#addForm [data-status]")) b.setAttribute("aria-pressed", String(b.dataset.status === s));
  }
  function openAdd(status) {
    const panel = $("#addPanel");
    panel.hidden = false;
    $("#addBtn").setAttribute("aria-expanded", "true");
    if (status) setAddStatus(status);
    showErr($("#addError"), "");
    panel.scrollIntoView({ block: "nearest" });
    $("#addForm [name=title]").focus();
  }
  function closeAdd() {
    $("#addPanel").hidden = true;
    $("#addBtn").setAttribute("aria-expanded", "false");
    $("#addForm").reset();
    $("#addForm [name=title]").removeAttribute("aria-invalid");
    $("#addForm [name=isbn]").removeAttribute("aria-invalid");
    setAddStatus("want");
    showErr($("#addError"), "");
  }
  $("#addBtn").addEventListener("click", () => ($("#addPanel").hidden ? openAdd() : closeAdd()));
  $("#addCancel").addEventListener("click", closeAdd);
  for (const b of $$("#addForm [data-status]")) b.addEventListener("click", () => setAddStatus(b.dataset.status));
  $("#addForm").addEventListener("keydown", (e) => { if (e.key === "Escape") closeAdd(); });
  $("#addForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = { title: form.elements.namedItem("title"), author: form.elements.namedItem("author"), pages: form.elements.namedItem("pages"), isbn: form.elements.namedItem("isbn") };
    const title = f.title.value.trim();
    const author = f.author.value.trim();
    const pagesRaw = f.pages.value.trim();
    if (!title) {
      f.title.setAttribute("aria-invalid", "true");
      showErr($("#addError"), "Give the book a title.");
      f.title.focus();
      return;
    }
    f.title.removeAttribute("aria-invalid");
    const input = { title, status: addStatus };
    if (author) input.author = author;
    const isbn = f.isbn.value.trim();
    if (isbn && !isbnOk(isbn)) {
      f.isbn.setAttribute("aria-invalid", "true");
      showErr($("#addError"), ISBN_BAD);
      f.isbn.focus();
      return;
    }
    f.isbn.removeAttribute("aria-invalid");
    if (isbn) input.isbn = isbn;
    if (pagesRaw) {
      const n = Number(pagesRaw);
      if (!Number.isInteger(n) || n < 1) { showErr($("#addError"), "Pages should be a whole number above zero."); f.pages.focus(); return; }
      input.pages = n;
    }
    const btn = $("#addSubmit");
    btn.disabled = true;
    btn.textContent = "Adding…";
    const r = await api("add_book", input);
    btn.disabled = false;
    btn.textContent = "Add book";
    if (r.error) { showErr($("#addError"), r.error); return; }
    const where = addStatus === "reading" ? "on the nightstand" : "on the pile";
    closeAdd();
    toast(`${title} is ${where}`);
    await load();
  });

  // ---------- dialogs ----------
  for (const d of $$("dialog")) {
    d.addEventListener("click", (e) => { if (e.target === d) d.close(); });
    for (const c of $$("[data-close]", d)) c.addEventListener("click", () => d.close());
  }

  let finishing = null;
  let rating = 0;
  const words = ["No rating", "Didn't care for it", "It was all right", "Liked it", "Really liked it", "Loved it"];
  const starsIn = $("#starsIn");
  for (let i = 1; i <= 5; i++) {
    starsIn.append(el("button", { type: "button", class: "star-btn", "data-n": i, "aria-label": `${i} ${i === 1 ? "star" : "stars"}`, "aria-pressed": "false", onclick: () => setRating(rating === i ? 0 : i) },
      svg("svg", { viewBox: "0 0 20 20", width: 26, height: 26, "aria-hidden": "true" }, svg("path", { d: "M10 1.5l2.6 5.5 6 .7-4.4 4.1 1.2 6-5.4-3-5.4 3 1.2-6L1.4 7.7l6-.7z" }))));
  }
  function setRating(n) {
    rating = n;
    for (const b of $$(".star-btn", starsIn)) {
      const k = Number(b.dataset.n);
      b.classList.toggle("on", k <= n);
      b.setAttribute("aria-pressed", String(k === n));
    }
    $("#rateWord").textContent = words[n];
  }
  function openFinish(b) {
    finishing = b;
    setRating(0);
    $("#finishBook").textContent = b.author ? `${b.title}, by ${b.author}` : b.title;
    const d = $("#finishDate");
    d.value = todayIso();
    d.max = todayIso();
    showErr($("#finishError"), "");
    // A book without an ISBN can get one here, for its cover on the shelf.
    $("#finishIsbnField").hidden = !!b.isbn;
    $("#finishIsbn").value = "";
    $("#finishIsbn").removeAttribute("aria-invalid");
    $("#finishSubmit").disabled = false;
    $("#finishDlg").showModal();
    $(".star-btn", starsIn).focus();
  }
  $("#finishForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!finishing) return;
    const date = $("#finishDate").value;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { showErr($("#finishError"), "Pick the day you finished it."); return; }
    const input = { bookId: finishing.bookId, date };
    if (rating) input.rating = rating;
    const btn = $("#finishSubmit");
    btn.disabled = true;
    const isbn = $("#finishIsbnField").hidden ? "" : $("#finishIsbn").value.trim();
    if (isbn && !isbnOk(isbn)) {
      btn.disabled = false;
      showErr($("#finishError"), ISBN_BAD);
      $("#finishIsbn").setAttribute("aria-invalid", "true");
      $("#finishIsbn").focus();
      return;
    }
    if (isbn) {
      const s = await api("set_isbn", { bookId: finishing.bookId, isbn });
      if (s.error) { btn.disabled = false; showErr($("#finishError"), s.error); return; }
    }
    const r = await api("finish_book", input);
    btn.disabled = false;
    if (r.error) { showErr($("#finishError"), r.error); return; }
    const t = finishing.title;
    $("#finishDlg").close();
    finishing = null;
    toast(`${t} is on the shelf`);
    await load();
  });

  // A book from its ⋯ is a record: it asks first, saying what goes with it beyond the row, then goes with Undo.
  async function deleteBook(b, btn, back) {
    const d = $("#confirmDlg");
    $("#cdTitle").textContent = `Delete ${b.title}?`;
    const more = b.finishedOn
      ? (b.rating ? `The ${b.rating}-star rating is deleted too.` : "")
      : (b.page > 0 ? `Progress to page ${num.format(b.page)} is deleted too.` : "");
    $("#cdText").textContent = more;
    $("#cdText").hidden = !more;
    d.returnValue = "";
    d.showModal();
    $("#cdCancel").focus();
    const ok = await new Promise((resolve) => d.addEventListener("close", () => resolve(d.returnValue === "ok"), { once: true }));
    if (!ok) { back?.focus(); return; }
    await removeBook(b, btn);
  }

  async function removeBook(b, btn) {
    btn.disabled = true;
    const r = await api("remove_book", { bookId: b.bookId });
    if (r.error) { btn.disabled = false; toast(r.error); return; }
    const was = r.result.book;
    toast(`${b.title} deleted`, was && {
      label: "Undo",
      run: async () => {
        const back = await api("restore_book", { book: was });
        if (back.error) { toast(back.error); return; }
        // Its cover went with it: fetched again, as a new book's is.
        if (was.isbn) api("fetch_cover", { bookId: was.bookId }).then(() => load());
        await load();
      },
    });
    await load();
  }

  let fitTimer = 0;
  addEventListener("resize", () => { clearTimeout(fitTimer); fitTimer = setTimeout(() => fitCovers(document), 150); });

  load();
})();
