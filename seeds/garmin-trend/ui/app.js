// SPDX-License-Identifier: Apache-2.0
(() => {
  "use strict";

  /** Words that go on after a tool's name in a button go in the name's own span, so they follow it after a space (ui.css). */
  const inName = (ref, words) => (ref.lastElementChild.append(words), ref);

  /**
   * How long ago a read went through, for the line at the foot, as Hewn says "Checked 2 min ago": minutes, hours, then
   * days up to 6, then the day with no clock time, in the owner's way of writing dates.
   */
  function readAgo(at) {
    const ms = typeof at === "number" ? at : new Date(at).getTime();
    const min = Math.round((Date.now() - ms) / 60000);
    if (min < 60) return `${Math.max(1, min)} min ago`;
    const hours = Math.round(min / 60);
    if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
    const days = Math.round(hours / 24);
    if (days <= 6) return `${days} ${days === 1 ? "day" : "days"} ago`;
    return `on ${new Intl.DateTimeFormat(globalThis.hewn?.locale, { day: "numeric", month: "short", timeZone: globalThis.hewn?.timeZone }).format(new Date(ms))}`;
  }

  const $ = (id) => document.getElementById(id);
  const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);
  const fmtShort = new Intl.DateTimeFormat(globalThis.hewn?.locale, { day: "numeric", month: "short" });
  /** How often Garmin is read on its own: the listing's suggested schedule, daily (a page can't read the owner's own). */
  const SCHEDULE_MS = 24 * 3600 * 1000;
  /** Read Garmin again when the screen opens on days older than the schedule. */
  const STALE_MS = SCHEDULE_MS;
  /** Each measure's numbers in `days`, for its line. */
  const FIELD = { training: "training_min", sleep: "sleep_h", hrv: "hrv_ms", body_battery: "bb_charged", steps: "steps" };
  const KINDS = 4;

  let data = null;

  // The plain lines the app keeps for a read that failed (#653): each says what happened, and the notice has the way to act.
  const ACT = ["The Garmin connection isn't set up yet.", "Garmin refused the secret."];
  /** The lines kept before 0.5.0, each with its step: read as the line that replaced it until the next read. */
  const BEFORE = { "Set up Garmin in Connections.": ACT[0], "Garmin refused the secret, so replace it in Connections.": ACT[1] };
  /** A read that got part of Garmin: the server names the part that wasn't read (#653). */
  const PARTLY = /^(?:(?:Sleep|Steps|Heart rate variability and Body Battery|Activities) couldn't be read from Garmin|Part of Garmin couldn't be read)\.$/;

  /** One plain line for each action that failed. */
  const SAID = {
    refresh: "Garmin couldn't be read.",
    trend: "Your trend couldn't be loaded.",
  };

  async function call(operation, input) {
    try {
      const out = await hewn.call(operation, input ?? {});
      if (!out || out.error) {
        // The platform's own words (an operation and a raw error) are for the log; the page says one plain line.
        console.warn(operation, out && out.message);
        return { error: SAID[operation] ?? "That didn't work." };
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

  const day = (s) => new Date(`${s}T12:00:00`);
  const span = (a, b) => `${fmtShort.format(day(a))} – ${fmtShort.format(day(b))}`;
  /** A week's name: the last one is the last 7 days; the others go by their first day. */
  const weekName = (w, i) => (i === 3 ? "Last 7 days" : `From ${fmtShort.format(day(w.start))}`);
  const hm = (min) => (min >= 60 ? `${Math.floor(min / 60)} h ${String(Math.round(min % 60)).padStart(2, "0")}` : `${Math.round(min)} min`);

  /**
   * A measure's trend: each day the 7 days up to it (training added up, the others averaged, from the days there are),
   * from the first day with 7 days before it (a shorter window would add up less, and the line would climb from
   * nothing), the days before the last 7 in grey, the last 7 in its colour, the 3 weeks' average dashed.
   */
  function spark(m) {
    const raw = data.days.map((d) => d[FIELD[m.id]]);
    const ys = raw.slice(6).map((_, j) => {
      const w = raw.slice(j, j + 7).filter((v) => v !== null);
      if (!w.length) return null;
      const total = w.reduce((a, b) => a + b, 0);
      return m.id === "training" ? total : total / w.length;
    });
    const vals = ys.filter((y) => y !== null);
    if (vals.length < 2) return "";
    const lo = Math.min(...vals, m.before ?? Infinity);
    const hi = Math.max(...vals, m.before ?? -Infinity);
    const W = 132;
    const H = 40;
    const x = (i) => (i / (ys.length - 1)) * W;
    const y = (v) => (hi === lo ? H / 2 : H - 3 - ((v - lo) / (hi - lo)) * (H - 6));
    const path = (from, to) => {
      let d = "";
      let pen = false;
      for (let i = from; i <= to; i++) {
        if (ys[i] === null) {
          pen = false;
          continue;
        }
        d += `${pen ? "L" : "M"}${x(i).toFixed(1)} ${y(ys[i]).toFixed(1)}`;
        pen = true;
      }
      return d;
    };
    const base = m.before;
    const n = ys.length;
    return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
      ${base === null ? "" : `<line class="base" x1="0" x2="${W}" y1="${y(base).toFixed(1)}" y2="${y(base).toFixed(1)}"/>`}
      <path class="before" d="${path(0, n - 7)}"/><path class="recent" d="${path(n - 7, n - 1)}"/></svg>`;
  }

  function vs(m) {
    if (m.direction === null) return m.now === null ? "No data in the last 7 days" : "Nothing to compare with yet";
    const tone = m.better === true ? "good" : m.better === false ? "low" : "flat";
    const word = m.direction === "steady" ? "→ About the same" : m.direction === "up" ? "↑ Up" : "↓ Down";
    const before = m.id === "training" ? `${hm(m.before)} a week` : m.shownBefore;
    return `<span class="${tone}">${word}</span>${m.direction === "steady" ? " as" : " from"} ${esc(before)} in the 3 weeks before`;
  }

  function drawMeasures() {
    $("measures").innerHTML = data.measures
      .map((m) => {
        m.shownBefore = m.before === null ? "–" : m.id === "sleep" ? `${hm(m.before * 60)} a night` : m.id === "hrv" ? `${m.before} ms` : m.id === "body_battery" ? `+${m.before} a night` : m.id === "steps" ? `${m.before.toLocaleString()} a day` : String(m.before);
        return `<li class="measure" data-id="${esc(m.id)}">
          <div><p class="m-label">${esc(m.label)}</p><p class="m-now">${esc(m.shown)}</p><p class="m-vs">${vs(m)}</p></div>${spark(m)}</li>`;
      })
      .join("");
  }

  function drawWeeks() {
    // The kinds with the most time over the four weeks get their own colour; the rest are "Other".
    const total = new Map();
    for (const w of data.weeks) for (const k of w.kinds) total.set(k.kind, (total.get(k.kind) ?? 0) + k.minutes);
    const top = [...total].sort((a, b) => b[1] - a[1]).slice(0, KINDS).map(([k]) => k);
    const label = new Map(data.weeks.flatMap((w) => w.kinds.map((k) => [k.kind, k.label])));
    const most = Math.max(1, ...data.weeks.map((w) => w.training_min));
    $("tbars").innerHTML = data.weeks
      .map((w, i) => {
        const parts = top.map((k, j) => [j + 1, w.kinds.find((x) => x.kind === k)?.minutes ?? 0]);
        const other = w.training_min - parts.reduce((a, [, m]) => a + m, 0);
        if (other > 0) parts.push([5, other]);
        const all = parts.reduce((a, [, m]) => a + m, 0) || 1;
        const segs = parts.filter(([, m]) => m > 0).map(([c, m]) => `<i style="height:${((m / all) * 100).toFixed(2)}%;background:var(--kind-${c})"></i>`).join("");
        return `<div class="tbar${i === 3 ? " now" : ""}"><p class="t-min">${w.training_min ? hm(w.training_min) : "–"}</p><div class="plot"><div class="kinds" style="height:${((w.training_min / most) * 100).toFixed(1)}%">${segs}</div></div><p class="t-wk">${esc(weekName(w, i))}</p></div>`;
      })
      .join("");
    const others = [...total.keys()].some((k) => !top.includes(k));
    $("legend").innerHTML = [...top.map((k, j) => `<li><i class="sw" style="background:var(--kind-${j + 1})"></i>${esc(label.get(k))}</li>`), others ? '<li><i class="sw" style="background:var(--kind-5)"></i>Other</li>' : ""].join("");
    const longest = Math.max(8, ...data.weeks.map((w) => w.sleep_h ?? 0));
    $("sbars").innerHTML = data.weeks
      .map((w, i) => {
        const h = w.sleep_h ?? 0;
        const deep = w.deep_h ?? 0;
        const rem = w.rem_h ?? 0;
        const light = Math.max(0, h - deep - rem);
        const pc = (x) => ((x / longest) * 100).toFixed(1);
        return `<div class="sbar${i === 3 ? " now" : ""}"><span class="s-wk">${esc(weekName(w, i))}</span>
          <span class="s-track"><i class="deep" style="width:${pc(deep)}%"></i><i class="rem" style="width:${pc(rem)}%"></i><i class="light" style="width:${pc(light)}%"></i></span>
          <span class="s-h">${w.sleep_h === null ? "–" : hm(w.sleep_h * 60)}</span></div>`;
      })
      .join("");
  }

  function draw() {
    if (!data) return;
    const unread = data.refreshed_at === null && !data.saved;
    // Nothing read yet and the read fails (#653): the notice and the date range only, no headline, no empty rows or
    // charts. With days read (a part that failed, a read before), they show, with the notice.
    const failing = !!data.error && unread;
    $("headline").hidden = failing;
    for (const sec of document.querySelectorAll("main section:not(#night)")) sec.hidden = failing;
    $("headline").textContent = unread ? "Training and recovery" : data.headline;
    $("range-dates").textContent = span(data.weeks[0].start, data.today);
    // Nothing read yet: the failure notice when a read failed, else this line, never both.
    const n = data.last_night;
    $("night").hidden = !n || failing;
    if (n) {
      $("n-hrv").textContent = n.hrv_ms === null ? "–" : String(Math.round(n.hrv_ms));
      const tone = n.hrv_status === null ? "" : /^balanced$/i.test(n.hrv_status) ? "good" : "low";
      $("n-hrv-s").className = `stat-s ${tone}`;
      $("n-hrv-s").textContent = n.hrv_status ?? "";
      $("n-hrv-w").textContent = n.hrv_week_ms === null ? "" : `week ${Math.round(n.hrv_week_ms)} ms`;
      $("n-sleep").textContent = n.sleep_s === null ? "–" : hm(n.sleep_s / 60);
      $("n-sleep-s").textContent = n.sleep_score === null ? "" : `score ${Math.round(n.sleep_score)}`;
      $("n-bb").textContent = n.bb_charged === null ? "–" : `+${Math.round(n.bb_charged)}`;
      $("night-title").textContent = n.date === data.today ? "Last night" : `The night to ${fmtShort.format(day(n.date))}`;
    }
    drawMeasures();
    drawWeeks();
    // Only a line that needs you: sample numbers (days the sample data wrote), days saved here (by an agent), or a read
    // older than twice the schedule.
    $("fetched").textContent = data.sample ? "These are sample numbers until Garmin is read." : data.saved ? "These days were saved here, not read from Garmin." : !unread && Date.now() - new Date(data.refreshed_at).getTime() > 2 * SCHEDULE_MS ? `Garmin read ${readAgo(data.refreshed_at)}.` : "";
    // The stored line is a plain one (#653): one that says what to do shows as it is, any other as the line below.
    // Days saved here (the sample or an agent), read quietly before the connection is set up: their line stays, and no
    // notice (by hand, the notice).
    const said = BEFORE[data.error] ?? data.error;
    const quiet = data.saved && said === ACT[0] && !byHand;
    failed(!data.error || quiet ? "" : ACT.includes(said) || PARTLY.test(said) ? said : "Garmin couldn't be read.");
  }

  /** The H of the loader, its thirteen pixels in the order a pen draws it (DESIGN-SYSTEM › The loader). */
  const LOADER = `<span class="loader" aria-hidden="true"><svg viewBox="-0.2 -0.2 5.2 5.2" aria-hidden="true">${[[0, 0], [1, 0], [1, 1], [1, 2], [1, 3], [1, 4], [2, 2], [3, 2], [4, 0], [4, 1], [4, 2], [4, 3], [4, 4]].map(([x, y]) => `<rect x="${x}" y="${y}" width="0.8" height="0.8" rx="0.08"/>`).join("")}</svg></span>`;
  /**
   * Refresh while it reads (DESIGN-SYSTEM › Refresh): it keeps focus, takes aria-disabled and aria-busy, shows the loader
   * and Reading…, and the status says Reading… for a screen reader.
   */
  function reading(on) {
    const button = $("refresh");
    button.setAttribute("aria-disabled", String(on));
    if (on) button.setAttribute("aria-busy", "true");
    else button.removeAttribute("aria-busy");
    button.innerHTML = on ? `${LOADER}Reading…` : "Refresh";
    $("wait-status").textContent = on ? "Reading…" : "";
  }
  const isReading = () => $("refresh").getAttribute("aria-disabled") === "true";
  /** Whether the last read was by hand: a quiet one that finds the connection not set up leaves sample data quiet. */
  let byHand = false;

  /** The notice above the numbers for a failed read, by hand or on its own (none for ""): what was read last stays under it. */
  function failed(line) {
    $("fetch-error").hidden = !line;
    sayNamed($("fetch-error-text"), line);
    const go = $("go-connection");
    if (window.hewnCapRef && !go.querySelector(".cap-ref")) go.replaceChildren("Go to ", inName(window.hewnCapRef("Garmin", GARMIN), " connection"));
  }

  /** The connection, named with its glyph as Hewn names it (#653). */
  const GARMIN = { glyph: ".###./#####/#.#.#/#####/.###.", hue: 245 };
  /**
   * A notice's line in `el`: "Garmin" drawn with its glyph, which takes the place of the notice's own square, and
   * "Connections" a link to the Garmin connection's page in Hewn. It takes the page's own plain lines only (ACT and
   * the one below), so no other "Garmin" or "Connections" gets drawn or linked.
   */
  function sayNamed(el, line) {
    const named = line.includes("Garmin") && !!window.hewnCapRef;
    el.closest(".notice")?.classList.toggle("named", named);
    el.replaceChildren(
      ...line.split(/(Garmin|Connections)/).map((part) => {
        if (part === "Garmin" && named) return window.hewnCapRef("Garmin", GARMIN);
        if (part !== "Connections") return part;
        const a = document.createElement("a");
        a.href = "/#/c/garmin";
        a.textContent = "Connections";
        return a;
      }),
    );
  }

  /** A read of Garmin: Refresh reads Reading… meanwhile, and nothing else moves; a failure is the notice, never a toast. */
  async function refresh(hand = false) {
    if (isReading()) return;
    byHand = hand;
    reading(true);
    const r = await call("refresh", {});
    reading(false);
    if (r.error) return failed(r.error);
    data = r.result;
    draw();
  }

  $("refresh").addEventListener("click", () => refresh(true));
  $("retry").addEventListener("click", () => refresh(true));

  (async () => {
    const r = await call("trend", {});
    if (r.error) return toast(r.error);
    data = r.result;
    draw();
    // Old days (or none): read Garmin again, quietly; what's kept stays if it can't be.
    if (data.refreshed_at === null || Date.now() - new Date(data.refreshed_at).getTime() > STALE_MS) await refresh();
  })();
})();
