// SPDX-License-Identifier: Apache-2.0
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);
  /**
   * The owner's way of writing dates and time zone (Settings › General), as Home writes the widget's: hewn.locale and
   * hewn.timeZone, read when a date is written (they come with the session). Every date here is an instant (a change,
   * a post going out, a read), so each is written and counted in the owner's zone; without them, the browser's own.
   */
  const fmt = (opts) => new Intl.DateTimeFormat(globalThis.hewn?.locale, { timeZone: globalThis.hewn?.timeZone, ...opts });
  const fmtShort = () => fmt({ day: "numeric", month: "short" });
  const fmtWeekday = () => fmt({ weekday: "long" });
  const fmtTime = () => fmt({ hour: "numeric", minute: "2-digit" });
  // Counting days needs Western digits whatever the language: en-CA, in the same zone.
  const fmtDay = () => new Intl.DateTimeFormat("en-CA", { timeZone: globalThis.hewn?.timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  const NE = '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 2H2.5v7.5H10V7M7 2h3v3M10 2 5.5 6.5"/></svg>';
  /** The connection, named with its glyph as Hewn names it. */
  const GHOST = { glyph: ".###./#####/#.#.#/#####/#.#.#", hue: 0, saturation: 0 };
  /**
   * A notice's line in `el`: "Ghost" drawn with its glyph, which takes the place of the notice's own square, and
   * "Connections" a link to the Ghost connection's page in Hewn. The line is the one src/index.ts kept (message): its
   * own, or the Ghost connection's reason.
   */
  function sayNamed(el, line) {
    const named = line.includes("Ghost") && !!window.hewnCapRef;
    el.closest(".notice")?.classList.toggle("named", named);
    el.replaceChildren(
      ...line.split(/(Ghost|Connections)/).map((part) => {
        if (part === "Ghost" && named) return window.hewnCapRef("Ghost", GHOST);
        if (part !== "Connections") return part;
        const a = document.createElement("a");
        a.href = "/#/c/ghost";
        a.textContent = "Connections";
        return a;
      }),
    );
  }
  /** Read Ghost again when the page opens on a read older than this. */
  const STALE_MS = 2 * 60 * 1000;
  let data = null;

  async function call(operation, input) {
    try {
      const out = await hewn.call(operation, input ?? {});
      if (!out || out.error) return { error: (out && out.message) || "The call didn't go through." };
      return { result: out.result };
    } catch {
      return { error: "Hewn couldn't be reached." };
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

  const DAY = 86_400_000;
  /** The day a moment falls on in the owner's zone, as a UTC midnight to count whole days with. */
  const startOf = (d) => {
    const p = Object.fromEntries(fmtDay().formatToParts(d).map((x) => [x.type, x.value]));
    return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day));
  };
  /** Whole days from today to a moment, counted in the owner's zone: -1 is yesterday. */
  const daysFrom = (iso) => Math.round((startOf(new Date(iso)) - startOf(new Date())) / DAY);
  const valid = (iso) => !!iso && !Number.isNaN(new Date(iso).getTime());
  /** When a draft was last changed, in words. */
  function changed(iso) {
    if (!valid(iso)) return "";
    const d = -daysFrom(iso);
    return d <= 0 ? "Changed today" : d === 1 ? "Changed yesterday" : d < 7 ? `Changed ${d} days ago` : `Changed ${fmtShort().format(new Date(iso))}`;
  }
  /** When a scheduled post goes out, in words. */
  function goesOut(iso) {
    if (!valid(iso)) return "";
    const d = daysFrom(iso);
    const at = fmtTime().format(new Date(iso));
    if (d <= 0) return `today at ${at}`;
    if (d === 1) return `tomorrow at ${at}`;
    if (d > 1 && d < 7) return `on ${fmtWeekday().format(new Date(iso))} at ${at}`;
    return `on ${fmtShort().format(new Date(iso))}`;
  }
  /** "1,240 words", in the owner's way of writing numbers. */
  const words = (n) => (Number.isInteger(n) ? `${new Intl.NumberFormat(globalThis.hewn?.locale).format(n)} ${n === 1 ? "word" : "words"}` : "");
  /** How long ago Ghost was read, in words. */
  function ago(at) {
    const min = Math.round((Date.now() - new Date(at).getTime()) / 60000);
    if (min < 1) return "just now";
    if (min < 60) return `${min} min ago`;
    const h = Math.round(min / 60);
    return h < 24 ? `${h} h ago` : `on ${fmtShort().format(new Date(at))}`;
  }

  /** The deck: a card per draft waiting, up to five, fanned; an empty outline when there are none. */
  function drawDeck(n) {
    const cards = Math.max(1, Math.min(5, n));
    const deck = $("deck");
    deck.classList.toggle("empty", n === 0);
    deck.innerHTML = Array.from({ length: cards }, (_, i) => {
      const fromTop = cards - 1 - i;
      const turn = n === 0 ? 0 : (fromTop - (cards - 1) / 2) * 7 - 2;
      return `<span class="card${fromTop === 0 ? " top" : ""}" style="transform: rotate(${turn}deg) translateX(${fromTop * 2}px)"></span>`;
    }).join("");
  }

  function row(d) {
    const title = d.title && d.title !== "Untitled" ? `<p class="d-title">${esc(d.title)}</p>` : '<p class="d-title untitled">Untitled</p>';
    const meta = [changed(d.updated_at), words(d.words), ...d.tags.map((t) => `<span class="tag">${esc(t)}</span>`)].filter(Boolean);
    const body = `${title}${d.excerpt ? `<p class="d-excerpt">${esc(d.excerpt)}</p>` : ""}${meta.length ? `<p class="d-meta">${meta.map((m) => (m.startsWith("<") ? m : `<span>${esc(m)}</span>`)).join("")}</p>` : ""}`;
    // The whole card opens the draft in the Ghost editor, in a new tab, with ↗ at its top right. One without an editor address is only a card.
    if (!(d.edit_url && /^https?:\/\//.test(d.edit_url))) return `<li><div class="draft">${body}</div></li>`;
    const name = `Open “${d.title && d.title !== "Untitled" ? d.title : "Untitled"}” in Ghost`;
    return `<li><a class="draft" href="${esc(d.edit_url)}" target="_blank" rel="noopener" aria-label="${esc(name)}">${body}<span class="ne">${NE}</span></a></li>`;
  }

  function draw() {
    if (!data) return;
    const unread = data.refreshed_at === null && !data.saved;
    const n = data.drafts_total;
    drawDeck(unread ? 0 : n);
    $("count").textContent = unread ? "–" : String(n);
    $("count-word").textContent = n === 1 ? "draft waiting" : "drafts waiting";
    const days = data.days_since_last_post;
    $("since").textContent = unread ? "" : days === null ? "No post yet." : days === 0 ? "Last post today." : days === 1 ? "Last post yesterday." : `Last post ${days} days ago.`;
    const next = data.next_scheduled;
    $("next").hidden = !next;
    if (next) $("next").innerHTML = `Next: “${esc(next.title)}” <span class="when">${esc(goesOut(next.published_at))}</span>.`;
    $("drafts").innerHTML = data.drafts.map(row).join("");
    // Before the first read, a failed one says it once: in the alert, not again under it.
    $("unread").hidden = !unread || !!data.error;
    $("calm").hidden = unread || data.drafts.length > 0;
    const rest = n - data.drafts.length;
    $("more").hidden = rest <= 0;
    $("more").textContent = rest > 0 ? `${rest} older ${rest === 1 ? "draft is" : "drafts are"} in Ghost.` : "";
    // Only a line that needs you: posts saved here, or a read three hours or more ago (a refresh runs hourly).
    $("fetched").textContent = data.sample ? "These are sample posts until Ghost is read." : data.saved ? "These are made-up posts." : !unread && Date.now() - new Date(data.refreshed_at).getTime() > 3 * 3600000 ? `Ghost read ${ago(data.refreshed_at)}.` : "";
    $("fetch-error").hidden = !data.error;
    sayNamed($("fetch-error-text"), data.error ?? "");
    // A line that doesn't name Connections gets its way there: the Ghost connection's page, where its state and secret are.
    $("open-ghost").hidden = !data.error || data.error.includes("Connections");
    // "Go to Ghost connection", with the connection's glyph by its name.
    if (window.hewnCapRef && !$("open-ghost").querySelector(".cap-ref")) $("open-ghost").replaceChildren("Go to ", window.hewnCapRef("Ghost", GHOST), " connection");
    // Ghost Admin for the site, once Ghost has said where it is.
    const admin = data.admin_url && /^https?:\/\//.test(data.admin_url) ? data.admin_url : null;
    $("admin").hidden = !admin;
    if (admin) $("admin").href = admin;
  }

  async function refresh(quiet) {
    $("refresh").disabled = true;
    const r = await call("refresh", {});
    $("refresh").disabled = false;
    if (r.error) return quiet || toast(r.error);
    data = r.result;
    draw();
  }

  $("refresh").addEventListener("click", () => refresh(false));
  $("retry").addEventListener("click", () => refresh(false));

  (async () => {
    const r = await call("get_deck", {});
    if (r.error) return toast(r.error);
    data = r.result;
    draw();
    // An old read (or none): read Ghost again, quietly; what's kept stays if Ghost can't be read. Posts saved by hand
    // stay until Refresh; the sample data's give way as soon as Ghost can be read.
    if ((!data.saved || data.sample) && (data.refreshed_at === null || Date.now() - new Date(data.refreshed_at).getTime() > STALE_MS)) {
      // The sample data stays as it was when this read fails: Refresh says why, and the page says why on the next open.
      const was = data;
      await refresh(true);
      if (was.sample && data.sample && data.error && !was.error) {
        data = was;
        draw();
      }
    }
  })();
})();
