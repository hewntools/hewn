// SPDX-License-Identifier: AGPL-3.0-or-later
// Widgets on Home: a placed widget, Add a widget, a widget's options, and a tool's widgets.
import { ago, api, appIcon, capRef, caps, chip, closeMenu, confirmDialog, enc, runFailure, fail, h, hueOf, iconUrl, LOADER_AFTER_MS, loaderAfter, dependencyButton, menuFrom, modal, notReadyLine, opWords, pickerSheet, sheetActions, sheetHead, svg, tileOpener, tipFor, toast, withContextMenu } from "../kit.js";
import { isDark } from "./appearance.js";
import { go, goAfter, put, routeAgain, settings } from "./frame.js";
import { storedEntry } from "./home.js";
import { morph, settled } from "./motion.js";
import { askFixLatest, fixButton, openCapability, openChange } from "./tool-actions.js";
import { field } from "./tool.js";

export { addWidgetSheet, boxPx, readyWidgets, placeMarkTips, renderer as widgetRenderer, segmented, SIZE_BOX, sizeList, sizeShape, sizeShapes, sizesOf, sizeWords, TEMPLATE_LABEL, toolWidgetsSheet, widgetOptionsSheet, widgetPreview, widgetTile };

// ---------- widgets on Home ----------

const SIZE_LABEL = { strip: "Strip", small: "Small", medium: "Medium", large: "Large" };
/**
 * A size is shown as its shape, never as a word (#250): its box in Home's cells, columns by rows. The words are for
 * a screen reader ("Small, 2 by 2").
 */
const SIZE_BOX = { strip: [2, 1], small: [2, 2], medium: [4, 2], large: [4, 4] };
const sizeWords = (size) => `${SIZE_LABEL[size] ?? size}, ${(SIZE_BOX[size] ?? []).join(" by ")}`;
/** The sizes a widget comes in, smallest first. */
const sizesOf = (sizes = []) => Object.keys(SIZE_BOX).filter((s) => sizes.includes(s));
/** A size as its shape (.size-shape): its box of cells in a field of 4 × 4. `lg`: the bigger one, for a row of choices. `named`: it stands alone, so it says its size to a screen reader. */
// An inline SVG (parts.css, which also rounds its corners): the field's outline, a 1 px stroke, and the box, set in
// from it. `w`: the field's side, `u` a cell's, `g` the space between outline and box.
const sizeShape = (size, { lg = false, named = false } = {}) => {
  const [w, u, g] = lg ? [24, 4.5, 2] : [16, 3, 1];
  const [c, r] = SIZE_BOX[size] ?? [2, 2];
  return svg(
    "svg",
    { class: `size-shape${lg ? " lg" : ""}`, viewBox: `0 0 ${w} ${w}`, ...(named ? { role: "img", "aria-label": sizeWords(size) } : { "aria-hidden": "true" }) },
    svg("rect", { x: 0.5, y: 0.5, width: w - 1, height: w - 1 }),
    svg("rect", { x: 1 + g, y: 1 + g, width: c * u, height: r * u }),
  );
};
/**
 * The sizes a widget comes in, to read and not to pick: their shapes side by side, smallest first, each saying its size
 * to a screen reader. `cls`: what holds them (a line of text, or a pill, which has its own gap).
 */
const sizeList = (sizes, cls = "row tight") => h("span", { class: cls, role: "group", "aria-label": "Sizes" }, sizesOf(sizes).map((s) => sizeShape(s, { named: true })));
/**
 * The row of shapes a widget comes in (.size-shapes), the one in use pressed; `on(size)` when one is picked (the
 * pressed one too). `bar`: on a glass bar of its own. `menu`: it is a part of a menu, so its buttons are that menu's
 * radio items and the one in use is checked.
 */
function sizeShapes(sizes, value, on, { bar = false, menu = false, label = "Size" } = {}) {
  // The buttons stay and a pick marks them again: drawn anew, the one just picked would leave the page and take the
  // keyboard's focus with it.
  const inUse = menu ? "aria-checked" : "aria-pressed";
  const mark = (v) => buttons.forEach(([s, button]) => button.setAttribute(inUse, String(s === v)));
  const buttons = sizesOf(sizes).map((s) => [
    s,
    h("button", { type: "button", "aria-label": sizeWords(s), ...(menu ? { role: "menuitemradio" } : {}), onclick: (e) => (e.stopPropagation(), mark(s), on(s)) }, sizeShape(s, { lg: true })),
  ]);
  mark(value);
  return h("div", { class: `${bar ? "glass-bar " : ""}size-shapes`, role: "group", "aria-label": label }, buttons.map(([, button]) => button));
}
let widgetsUi;
/** Hewn's widget renderer (/_platform/widgets.js), loaded once: `renderWidget` draws a card, `viewFor` picks a size's view. */
const ui = () => (widgetsUi ??= import("/_platform/widgets.js"));
const renderer = async () => (await ui()).renderWidget;

// ---------- a widget its tool draws (ABI 2.8) ----------

/**
 * The frames of such widgets on the page now: one listener hears them all, and each is drawn again when light or
 * dark changes. Each tile carries its own (`el.ownFrame`), and the page is where they are looked up, so one that
 * left the page, or never reached it, is held by nothing.
 */
const liveFrames = () => [...document.querySelectorAll(".jw-own")].flatMap((el) => (el.ownFrame ? [el.ownFrame] : []));
// A frame has an origin of its own, so it is known by its window.
addEventListener("message", (ev) => liveFrames().find((f) => f.frame.contentWindow === ev.source)?.heard(ev.data));
const redrawOwn = () => liveFrames().forEach((f) => f.post());
addEventListener("hewn:theme", redrawOwn);
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", redrawOwn);

/**
 * Hewn's tile around a tool's own drawing: a frame where only Hewn's script runs (/widget-frame: its own origin,
 * nothing loaded from outside), with the tool's icon in its corner. `show(view)` posts a size's filled layout to it;
 * until the first one is drawn, the tile shows the tool's icon alone. The frame takes no clicks: the tile around it
 * does (open, the menu, a drag in Edit Home).
 *
 * Taps (hewn #266): the frame says where the view's tap targets are, and with `onTap` the tile puts a see-through
 * button of Hewn's own over each one, named by the target's words. A press gives `onTap` the tap from the view's own
 * table (never anything the frame sent but its id), the button and its words. Without `onTap` (a preview) there are none.
 */
function ownFrame(c, label, onTap) {
  // Unseen while it loads (.jw-own.loading in parts.css), never display: none: Safari at a page zoom other than 100 %
  // draws a frame first shown from display: none zoomed twice, in part of its tile (#983).
  const frame = h("iframe", { sandbox: "allow-scripts", src: "/widget-frame", title: label, tabindex: "-1" });
  const wait = appIcon(c, { size: 32 });
  const el = h("div", { class: "jw-own loading" }, wait, frame);
  let ready = false;
  let view = null;
  // Who waits for a drawing (`redrawn()`), by the number its draw was sent with: a tap holds the widget until the
  // drawing it brought is up. The frame answers a draw with its number; a "drawn" for a new size has none.
  let drawnWaiters = new Map();
  let sent = 0;
  let lastDrawn = 0;
  const f = {
    el,
    frame,
    // The number the drawing goes with: posted now, or when the frame is ready (its first drawing). None without a view.
    post: () => {
      if (!view) return undefined;
      if (!ready || !frame.contentWindow) return sent + 1;
      // "*": a sandboxed frame's origin can't be named. The web client's policy lets this frame hold nothing but Hewn's page.
      frame.contentWindow.postMessage({ type: "draw", n: ++sent, theme: isDark() ? "dark" : "light", view: { html: view.html, css: view.css, timeZone: view.timeZone, locale: settings?.locale } }, "*");
      return sent;
    },
    heard(message) {
      // Ready again whenever the page moved the frame (a reorder loads it anew).
      if (message?.type === "ready") (ready = true), f.post();
      if (message?.type !== "drawn") return;
      // Every wait for this drawing or an earlier one is over.
      if (typeof message.n === "number") {
        lastDrawn = Math.max(lastDrawn, message.n);
        for (const [n, done] of drawnWaiters) if (n <= message.n) drawnWaiters.delete(n), done();
      }
      if (el.classList.contains("loading")) {
        el.classList.remove("loading");
        wait.remove();
        el.append(appIcon(c, { size: 20, cls: "jw-mark" }));
      }
      place(Array.isArray(message.taps) ? message.taps : []);
    },
    /** Draws a view; returns the number its drawing goes with (for `redrawn`). */
    show: (v) => ((view = v), f.post()),
    /**
     * The drawing numbered `n` (what `show` returned), or `ms` gone without it: a frame that never answers holds
     * nothing for long. No number (nothing was posted): nothing to wait for.
     */
    redrawn: (n, ms = 3000) => (typeof n !== "number" || n <= lastDrawn ? Promise.resolve() : new Promise((ok) => (drawnWaiters.set(n, ok), setTimeout(ok, ms)))),
    /** Show or hide a part of the drawing by its id (a tap that shows hidden text): no call. */
    reveal: (id) => frame.contentWindow?.postMessage({ type: "show", id }, "*"),
  };
  // One button over each tap target the frame reports, for a tap the view declares. A target with no words gets none:
  // a button needs a name. The box's own corners, kept inside the box. A drawing that comes back after a tap keeps
  // the keyboard where it was: the same tap's button takes the focus, or the one in the same place.
  const num = (n) => (Number.isFinite(n) ? Math.round(n * 10) / 10 : 0);
  function place(boxes) {
    const old = [...el.querySelectorAll(":scope > .jw-tap")];
    const held = old.indexOf(document.activeElement);
    const heldTap = old[held]?.tapId;
    // A tap still running keeps its dim on the same tap's button in the new drawing.
    const busy = new Set(old.filter((b) => b.hasAttribute("aria-busy")).map((b) => b.tapId));
    for (const b of old) b.remove();
    if (!onTap) return;
    const made = [];
    for (const b of boxes.slice(0, 24)) {
      const words = typeof b.words === "string" ? b.words.trim() : "";
      if (!view?.taps?.some((t) => t.id === b.id) || !words || !(b.w > 0 && b.h > 0)) continue;
      const btn = h("button", { type: "button", class: "jw-tap", "aria-label": words });
      btn.tapId = b.id;
      if (busy.has(b.id)) btn.setAttribute("aria-busy", "true");
      for (const [side, v] of [["left", b.x], ["top", b.y], ["width", b.w], ["height", b.h]]) btn.style.setProperty(side, `${num(v)}px`);
      if (b.radius > 0) btn.style.setProperty("--r", `${num(Math.min(b.radius, b.w / 2, b.h / 2))}px`);
      // What the tap does is read from the view when it's pressed: a button left over from an older drawing does nothing.
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const tap = view?.taps?.find((t) => t.id === b.id);
        if (tap) onTap(tap, btn, words);
      });
      el.append(btn);
      made.push(btn);
    }
    // The same tap's button where there is one (a part shown before it moves the rest along), else the one in its place.
    if (held >= 0) (made.find((m) => m.tapId === heldTap) ?? made[Math.min(held, made.length - 1)])?.focus({ preventScroll: true });
  }
  el.ownFrame = f;
  return f;
}

/** A view the tool drew (a filled layout), not a card's view model. */
const isOwn = (view) => view?.template === "own";

/**
 * Which way the tooltip of a failed redraw's mark goes. The part starts it at the mark's left edge; one that would
 * pass the window's right edge there ends at the tile's right edge instead (`.tip.end`). The client measures it,
 * since a tooltip keeps its box while it is out of sight: past the edge it would let Home scroll sideways. In a
 * narrow window a tile in the middle has room neither way: the tooltip then ends at the tile's right edge and is
 * pulled back in, to the margin the part keeps to a window's edge (`--s4`, as in its widest width).
 */
function placeMarkTip(tip) {
  if (tip.hidden || !tip.isConnected) return;
  tip.classList.remove("end");
  tip.style.marginRight = "";
  if (tip.getBoundingClientRect().right <= document.documentElement.clientWidth) return;
  tip.classList.add("end");
  // parseFloat reads `--s4` as pixels: the token must stay a px length (a rem or calc() value would read as 0 or wrong).
  const over = tip.getBoundingClientRect().left - (parseFloat(getComputedStyle(tip).getPropertyValue("--s4")) || 0);
  if (over < 0) tip.style.marginRight = `${over}px`;
}
/**
 * Every mark's tooltip measured again, once in the next frame however often it's asked: after anything that moves
 * Home's tiles (the window's width, Move earlier or later, A–Z, a drag, a widget's size), since a tooltip measured
 * where its tile was could pass the window's edge where it is now.
 */
let placing = 0;
const placeMarkTips = () =>
  (placing ||= requestAnimationFrame(async () => {
    // Where the tiles stand once they have slid there (motion.js), not where they are on the way.
    await settled();
    placing = 0;
    document.querySelectorAll(".tile-mark + .tip").forEach(placeMarkTip);
  }));
window.addEventListener("resize", placeMarkTips);
// Each mark's tooltip has an id of its own, for the mark's aria-describedby.
let markTips = 0;

/** How long the loader stays over a widget the owner refreshed, however quick the answer. */
const REFRESH_SHOWN_MS = 600;

/**
 * A placed widget (F6): the platform draws its view model (no tool code on Home). It shows the
 * cached view first; a failed refresh keeps that view and says how old it is. Tap opens the tool.
 */
function widgetTile(e, c, hooks) {
  const slot = h("div", { class: "widget-slot" });
  const staleNote = h("span", { class: "jw-stale-note", hidden: true });
  // A widget its tool draws says it under the tile (the tool's drawing has no room of Hewn's in it).
  const tileMark = h("button", { type: "button", class: "tile-mark", hidden: true });
  // Why the redraw failed is the mark's tooltip (the design system's `.tip`): under the pointer, on the keyboard's
  // focus, and the mark's description for a screen reader, so the mark has no `title`. It is in the tile only while
  // the mark shows. Its words are not the tile: a click on them doesn't open the tool.
  const markTip = tipFor(tileMark, `tile-mark-tip-${++markTips}`, "");
  // Put away with Escape, it was left out of each measuring (it has no box then): measured again as it comes back.
  new MutationObserver(() => !markTip.hidden && placeMarkTip(markTip)).observe(markTip, { attributes: true, attributeFilter: ["hidden"] });
  tileMark.addEventListener("pointerenter", () => placeMarkTip(markTip));
  // The keyboard's focus brings the mark into view, and the tooltip under it with it.
  tileMark.addEventListener("focus", () => (placeMarkTip(markTip), tileMark.matches(":focus-visible") && markTip.scrollIntoView({ block: "nearest", inline: "nearest" })));
  let label = `${e.title ?? e.widget}, ${c.name} widget`;
  const el = h("div", { class: `tile-widget w-${e.size}`, "data-key": e.key }, slot, staleNote, tileMark);
  // The design pass's words (#273), the widget and the tool named; the owner can change them before Send.
  // copy-ok: a message to the builder, put in the Change box
  const redrawOwn = () => openChange(c, { widget: e.widget, m: `Redraw the "${e.title ?? e.widget}" widget in ${c.name}'s own look: the app draws it itself, in place of Hewn's card. Keep what it shows, what its buttons do and the sizes it comes in.` });
  // `missing`: what holds it back is another app's operation, not a failure: no earlier failure is picked over it.
  const askFix = (error = e.error, missing = false) => askFixLatest(c, (f) => !missing && f.caller === `widget:${c.id}/${e.widget}`, { caller: `widget:${c.id}/${e.widget}`, operation: e.widget, error, input: JSON.stringify(e.input ?? {}) }).catch(fail);
  // The tool's drawing, once this widget has one: kept between draws, so a redraw posts to the frame that's there.
  let own = null;
  // Nothing to show and no way to get it: Hewn's own card says so, with a way to act (a strip has room for the words only).
  let cant = false;
  const cantDraw = (error, missing) =>
    e.size === "strip"
      ? h("div", { class: "jw jw-strip" }, h("div", { class: "jw-empty" }, "Can't be drawn."))
      : h("div", { class: `jw jw-${e.size}` }, h("div", { class: "jw-title" }, e.title), h("div", { class: "jw-empty" }, "This widget can't be drawn."), h("div", { class: "jw-buttons" }, fixButton((ev) => (ev.stopPropagation(), askFix(error, missing)), "jw-button")));
  // An app that isn't ready draws nothing yet: the card says why, in a line of its own for each reason (#653), with
  // what helps. One that calls an operation an installed app no longer has can't be drawn, as a failure can't, and the
  // builder can fix it. A strip has room for the words only.
  const waits = () => {
    const line = notReadyLine(c.notReady, c);
    if (line.act === "fix") return cantDraw(`It depends on operations that no longer exist (${line.broken.join(", ")}).`, true);
    const to = (href) => (ev) => (ev.stopPropagation(), (location.hash = href));
    const button =
      line.act === "install" || line.act === "restore"
        ? dependencyButton(line, "jw-button", () => routeAgain({ once: true }))
        : line.act === "update"
          ? h("button", { type: "button", class: "jw-button", onclick: to("#/settings/about") }, "Update Hewn…")
          : h("button", { type: "button", class: "jw-button", onclick: to(`#/c/${enc(c.id)}`) }, "Set it up");
    return e.size === "strip"
      ? h("div", { class: "jw jw-strip" }, h("div", { class: "jw-empty" }, waitLine(line)))
      : h("div", { class: `jw jw-${e.size}` }, h("div", { class: "jw-title" }, e.title ?? c.name), h("div", { class: "jw-empty" }, waitLine(line)), h("div", { class: "jw-buttons" }, button));
  };
  // A placed widget its tool no longer has. A strip holds one line, as when it can't be drawn.
  const gone = () =>
    e.size === "strip"
      ? h("div", { class: "jw jw-strip" }, h("div", { class: "jw-empty" }, "Gone from the app."))
      : h("div", { class: `jw jw-${e.size}` }, h("div", { class: "jw-title" }, c.name), h("div", { class: "jw-empty" }, "This widget is gone from the app, so remove it in Edit Home."));
  const draw = async () => {
    cant = false;
    if (e.missing) return (own = null), put(slot, gone());
    // Not ready (an ask waits, a secret, a setting or a model is missing, another app isn't installed, you said no …), and
    // nothing drawn yet: why, with what helps.
    // A suspended app says so on its own tile and in Info: not this.
    if (!c.ready && !c.suspended && !e.view) return (own = null), (cant = true), put(slot, waits());
    const view = e.view ? (await ui()).viewFor(e.view, e.size) : null;
    if (isOwn(view) || (!view && e.own)) {
      // An error kept from while it waited for approval ("… is not ready") isn't a failure once it's ready: its refresh is on the way.
      if (!view && e.error && !(c.ready && /\bis not ready$/.test(e.error))) return (own = null), (cant = true), put(slot, cantDraw());
      own ??= ownFrame(c, label, tap);
      if (own.el.parentNode !== slot) put(slot, own.el);
      // The drawing's number, for a tap that waits for it.
      return view ? own.show(view) : undefined;
    }
    own = null;
    if (!e.view) return put(slot, h("div", { class: `jw jw-${e.size}` }, h("div", { class: "jw-title" }, e.title), h("span", { class: "skeleton widget-skeleton" })));
    (await renderer())(slot, e.view, { size: e.size, title: e.title, onButton: press, icon: widgetIcon(c) });
  };
  // Stale: the last view stays, with how old it is (an amber dot) instead of a "!". A card says it inside itself; a
  // tool's drawing is dimmed, with the words under the tile.
  const mark = () => {
    const drawn = !!own && !!e.view;
    // The line as it is, and why on a line of its own under it (a tooltip has no fold to open).
    const reason = e.error ? runFailure(e.error, e.widget) : "";
    const why = e.error ? "The widget couldn't refresh." : "";
    staleNote.hidden = !e.error || !!own || cant;
    put(staleNote, h("span", { class: "dot warn" }), e.at ? ago(e.at) : "not refreshed");
    staleNote.title = reason ? `${why}\n${reason}` : why;
    tileMark.hidden = !e.error || !drawn;
    put(tileMark, h("span", { class: "dot warn" }), e.at ? ago(e.at) : "not refreshed");
    put(markTip, why, reason && h("div", { class: "faint" }, reason));
    if (tileMark.hidden) markTip.remove();
    else {
      // Put there once: moved again, a tooltip that shows would start its wait over. A mark that shows anew has
      // its tooltip ready, whatever Escape did to the last one.
      if (markTip.previousElementSibling !== tileMark) (markTip.hidden = false), tileMark.after(markTip);
      // Home's tiles are in the page by now; one that isn't yet is measured once it is.
      markTip.isConnected ? placeMarkTip(markTip) : requestAnimationFrame(() => placeMarkTip(markTip));
    }
    own?.el.classList.toggle("stale", !!e.error);
    el.classList.toggle("stale", !!e.error);
  };
  // `auto`: Home's own (its timer, its question about changes), not the owner's Refresh or a button: it doesn't go while
  // any refresh of this widget is on its way, so a hidden tab's ticks don't pile up and a button's redraw isn't sent
  // twice. `upTo`: the change it's run for (home.js); a refresh that didn't get an answer counts as done for it, so
  // Home's next tick doesn't send it again (the next change does).
  let waiting = 0;
  const refresh = async ({ auto = false, upTo } = {}) => {
    if (auto && waiting) return;
    waiting++;
    try {
      Object.assign(e, await api(`/home/widgets/${enc(e.key)}/refresh`, { method: "POST", refresh: auto }));
    } catch (err) {
      e.error = err.message;
      if (upTo !== undefined) e.seen = Math.max(e.seen ?? -1, upTo);
    } finally {
      waiting--;
    }
    await draw();
    mark();
  };
  // The owner's Refresh, from the widget's menu: Hewn's loader stands over the tile at once, its drawing dimmed under
  // it, and stays a moment at least, so a quick answer shows that it went too.
  // A second Refresh while one is on its way waits with it, under the same loader.
  let refreshing = null;
  const refreshNow = () =>
    (refreshing ??= (async () => {
      el.classList.add("refreshing");
      const end = loaderAfter((l) => el.appendChild(h("div", { class: "wait-center" }, l)), { size: 32, since: performance.now() - LOADER_AFTER_MS });
      const least = new Promise((done) => setTimeout(done, REFRESH_SHOWN_MS));
      try {
        await refresh();
        await least;
      } finally {
        end();
        el.classList.remove("refreshing");
        refreshing = null;
      }
    })());
  // A widget's button runs one of the tool's own operations, as the owner, in one request that brings the widget back
  // redrawn (only a button its view shows now runs). A destructive one is confirmed first: Hewn answers `confirm`
  // without running it. The button stays disabled until the widget has redrawn; meanwhile it counts as a refresh on its
  // way, so Home's tick doesn't send one for the press's own write.
  async function press(b, btn) {
    btn.disabled = true;
    waiting++;
    const send = (confirmed) => api(`/home/widgets/${enc(e.key)}/press`, { method: "POST", body: { operation: b.operation, input: b.input ?? {}, ...(confirmed ? { confirmed: true } : {}) } });
    try {
      let r = await send(false);
      if (r.confirm) {
        if (!(await confirmDialog({ title: `${b.label}?`, body: [`This runs ${opWords(b.operation).toLowerCase()} on `, capRef(c, c.id), " and changes or removes data for good."], confirm: b.label, danger: true }))) return void (btn.disabled = false);
        r = await send(true);
      }
      Object.assign(e, r);
      await draw();
      mark();
    } catch (err) {
      btn.disabled = false;
      fail(err);
      // Refused: the view on screen isn't the one Hewn has (another tab, an agent's run). Drawn again, it shows the
      // buttons it has now.
      if (err.status === 409) refresh();
    } finally {
      waiting--;
    }
  }
  // A tap on a part of a tool's drawing (hewn #266), as its view declares it: open the tool at a place, show a
  // hidden part (no call), or run one of the tool's operations. A run goes as a card's button does: one request by
  // the tap's id that brings the widget back redrawn, a destructive one confirmed first. The tapped part dims at
  // once and no other tap is taken until this one is done; the tile's line comes when it has run for over half a
  // second. Neither shows while the owner is asked first: nothing runs then.
  let tapping = false;
  async function tap(t, btn, words) {
    if (tapping) return;
    if ("open" in t) return openAt(/^ui#(.+)$/s.exec(t.open)?.[1], true);
    if ("show" in t) return own?.reveal(t.show);
    tapping = true;
    waiting++;
    let line;
    // The tap's button, as drawn now: a redraw while it runs puts a new one in its place (place() keeps it dim).
    const buttons = () => [btn, ...(own?.el.querySelectorAll(":scope > .jw-tap") ?? [])].filter((b) => b === btn || b.tapId === t.id);
    const running = (on) => {
      clearTimeout(line);
      if (on) {
        btn.setAttribute("aria-busy", "true");
        line = setTimeout(() => own?.el.classList.add("busy"), 500);
      } else {
        own?.el.classList.remove("busy");
        for (const b of buttons()) b.removeAttribute("aria-busy");
      }
    };
    running(true);
    const send = (confirmed) => api(`/home/widgets/${enc(e.key)}/press`, { method: "POST", body: { tap: t.id, ...(confirmed ? { confirmed: true } : {}) } });
    try {
      let r = await send(false);
      if (r.confirm) {
        running(false);
        if (!(await confirmDialog({ title: `${words}?`, body: [`This runs ${opWords(t.run).toLowerCase()} on `, capRef(c, c.id), " and changes or removes data for good."], confirm: words, danger: true }))) return;
        running(true);
        r = await send(true);
      }
      Object.assign(e, r);
      // Taken until the frame has drawn what came back, not only until it was sent there: till then the buttons
      // over it are the old drawing's.
      const n = await draw();
      mark();
      await own?.redrawn(n);
    } catch (err) {
      fail(err);
      // Refused: the drawing on screen isn't the one Hewn has. Drawn again, it shows the taps it has now.
      if (err.status === 409) refresh();
    } finally {
      running(false);
      tapping = false;
      waiting--;
    }
  }
  // The size is the widget's at once (a save reads it); on Home the widget grows or shrinks into its new box, and the
  // tiles around it slide to their places.
  const resize = (size) => {
    e.size = size;
    morph(el.parentElement, () => {
      el.classList.remove(...Object.keys(SIZE_BOX).map((s) => `w-${s}`));
      el.classList.add(`w-${size}`);
      draw();
    });
  };
  // The tool's screen, at a place in it when there is one. `screen`: a tap that opens it (the tool has a screen).
  const openAt = (place, screen = !!e.open) => (c.building && !c.version ? go(`#/b/${c.building.buildId}`) : c.ui && screen ? go(`#/app/${enc(c.id)}${place ? `?at=${enc(place)}` : ""}`) : openCapability(c).catch(fail));
  const open = () => openAt(/^ui#(.+)$/.exec(e.open ?? "")?.[1]);
  // An app it needs is gone (deleted, or not installed): the next step is to restore or install it, as its Allow sheet
  // offers, not a change from the builder.
  const needsApp = () => !c.ready && ["install", "restore"].includes(notReadyLine(c.notReady, c).act);
  const named = tileOpener(el, open);
  named(label);
  // Its menu (#389, way D): its own row (Refresh, Open, Options, Change), its sizes as shapes (the same row its size tag
  // opens in Edit Home), its moves on Home (#272) as one row, More for its rare lines, Remove apart at the end.
  // The menu had the keyboard's focus and is gone with a size picked: the widget's tile has it again.
  // A rule only between lines: none when no sizes and no moves follow it, so Remove's own rule stands alone.
  const menu = () => {
    const sizes = (e.sizes ?? []).length > 1 && sizeShapes(e.sizes, e.size, (s) => (closeMenu(), s !== e.size && (resize(s), hooks.resized?.(s)), el.focus()), { menu: true });
    const moved = hooks.moves?.();
    const more = [!e.own && [["Redraw in ", capRef(c, c.id, { size: 16 }), "'s own look…"], redrawOwn, { icon: "polish" }], e.error && !needsApp() && ["Ask builder to fix this…", askFix, { icon: "fix" }]].filter(Boolean);
    return e.missing
      ? [["Open", open, { icon: "open" }], moved && "-", moved, "--", ["Remove widget", hooks.remove, { danger: true, icon: "remove" }]]
      : [
          {
            label: e.title ?? c.name,
            icons: [
              ["refresh", "Refresh", refreshNow],
              ["open", "Open", open],
              hooks.options && !el.closest(".editing") && ["options", "Options", hooks.options],
              ["change", "Change", () => openChange(c, { widget: e.widget })],
            ].filter(Boolean),
          },
          (sizes || moved) && "-",
          sizes,
          moved,
          // Its rare lines. A card widget (Hewn's card, not a drawing of its tool's) offers to be drawn by its tool (#273):
          // the request only fills the Change drawer's box, and nothing goes until the owner's Send. It couldn't refresh:
          // the error, its operation and input go to the builder.
          ...(more.length ? ["-", { sub: "More", icon: "more", items: more }] : []),
          "--",
          ["Remove widget", hooks.remove, { danger: true, icon: "remove" }],
        ];
  };
  const title = () => [appIcon(c, { size: 36 }), h("span", {}, e.title ?? c.name)];
  withContextMenu(el, menu, { title });
  // The mark under a tool's drawing opens the widget's menu with why it couldn't refresh on top: a phone has no
  // pointer to hold over it.
  // The note is the tooltip's two lines as they are, not their text run together. An app it needs that's gone: the mark
  // opens the sheet with Restore or Install it, the next step.
  tileMark.addEventListener("click", (ev) => (ev.stopPropagation(), needsApp() ? openCapability(c).catch(fail) : menuFrom(tileMark, [{ note: [...markTip.childNodes].map((n) => n.cloneNode(true)) }, ...menu()], { title: title() })));
  draw().then(mark);
  /**
   * Home drawn again (a layout saved, Done, a build ended): the same tile stays, where it stands, with what Home has now
   * (`next`, its tool `cap`, and what its menu does, `nextHooks`). It's drawn again in place: a tool's drawing posts to
   * the frame that's there, which never loads anew, so the widget never goes blank once drawn (smoke 0.4.17 #15).
   */
  const rebind = (cap, next, nextHooks) => {
    c = cap;
    hooks = nextHooks;
    // What Home has now, as a new tile would have it: a field it no longer sends (missing, stale, open) goes too.
    for (const k of Object.keys(e)) if (!(k in next)) delete e[k];
    Object.assign(e, next);
    el.classList.remove(...Object.keys(SIZE_BOX).map((s) => `w-${s}`));
    el.classList.add(`w-${e.size}`);
    label = `${e.title ?? e.widget}, ${c.name} widget`;
    named(label);
    own?.frame.setAttribute("title", label);
    // The tool's mark in the drawing's corner is the tool as it is now (a build may have changed its icon or hue).
    el.querySelector(".jw-own > .jw-mark")?.replaceWith(appIcon(c, { size: 20, cls: "jw-mark" }));
    draw().then(mark);
  };
  return { el, entry: e, refresh, resize, rebind };
}

/** The tool's icon as the widget renderer draws it in the corner (the same in agent chats). */
const widgetIcon = (c) => ({ id: c.id, name: c.name, hue: hueOf(c), ...(Number.isInteger(c.saturation) ? { saturation: c.saturation } : {}), ...(c.iconKind ? { kind: c.iconKind, src: iconUrl(c) } : {}) });

const TEMPLATE_LABEL = { stat: "Number", list: "List", chart: "Chart", progress: "Progress", text: "Text" };

/** A segmented switch of `[value, text, words?]` (`words`: what a screen reader says for it); `on(value)` when one is chosen. */
function segmented(options, value, on, { label = "" } = {}) {
  const el = h("div", { class: "segmented", role: "group", "aria-label": label });
  const draw = (v) =>
    put(
      el,
      options.map(([k, text, words]) =>
        h("button", { type: "button", "aria-pressed": String(k === v), ...(words ? { "aria-label": words } : {}), onclick: () => (draw(k), on(k)) }, text),
      ),
    );
  draw(value);
  return el;
}

/**
 * Why a preview has nothing to draw, in the words Info's run form uses (tool.js): an app that isn't ready says why
 * (notReadyLine, #653). Anything else couldn't be shown.
 */
const previewProblem = (err, cap) => {
  const d = err.data?.error === "not_ready" ? (err.data.details ?? {}) : null;
  if (!d || d.suspended) return { words: "The widget couldn't be shown." };
  const line = notReadyLine(d, cap);
  return line.act === "fix" ? { words: "This widget can't be drawn." } : line;
};

/** A widget's line when it has nothing to draw: one that waits for the owner leads with the amber dot, as a Needs you row does. */
const waitLine = (line) => {
  // A fresh copy of an app's icon and name each time: the same line is drawn at every size of a preview.
  const words = Array.isArray(line.words) ? line.words.map((w) => (w instanceof Node ? w.cloneNode(true) : w)) : line.words;
  return line.waits ? [h("span", { class: "dot warn" }), " ", words] : words;
};

/** A widget's live preview at a size (Home's cell sizes), on its own stage. */
function widgetPreview(cap, capabilityId, w, { size, input = {} }) {
  const slot = h("div", { class: "widget-slot" });
  const preview = h("div", { class: `widget-preview w-${size}` }, slot);
  let viewModel = null;
  let problem = null;
  let own = null;
  const draw = async (s = size) => {
    size = s;
    preview.className = `widget-preview w-${size}`;
    if (problem) return (own = null), put(slot, h("div", { class: `jw jw-${size}` }, h("div", { class: "jw-title" }, w.title), h("div", { class: "jw-empty" }, waitLine(problem))));
    const view = viewModel ? (await ui()).viewFor(viewModel, size) : null;
    // A widget its tool draws (it has a layout): the same frame as on Home.
    if (isOwn(view) || (!view && w.layout)) {
      own ??= ownFrame(cap, `${w.title}, ${cap.name} widget`);
      if (own.el.parentNode !== slot) put(slot, own.el);
      if (view) own.show(view);
      return;
    }
    own = null;
    if (!viewModel) return put(slot, h("div", { class: `jw jw-${size}` }, h("div", { class: "jw-title" }, w.title), h("span", { class: "skeleton widget-skeleton" })));
    (await renderer())(slot, viewModel, { size, title: w.title, onButton: () => {}, icon: widgetIcon(cap) });
  };
  const load = async (inp = input) => {
    try {
      viewModel = (await api("/home/preview", { method: "POST", body: { id: capabilityId, widget: w.name, input: inp } })).view;
      problem = null;
    } catch (err) {
      problem = previewProblem(err, cap);
    }
    draw();
  };
  draw();
  load();
  return { el: h("div", { class: "widget-preview-stage" }, preview), draw, load };
}

/** Home's cell and the space between cells at Compact, in px (app.css's .home-grid has the same, and a test holds the two together): a size's real box comes from them, at every spacing. */
const CELL = { w: 68, h: 60, gapX: 22, gapY: 38 };
const boxPx = (size) => {
  const [c, r] = SIZE_BOX[size];
  return [c * CELL.w + (c - 1) * CELL.gapX, r * CELL.h + (r - 1) * CELL.gapY];
};

/**
 * Every size a widget comes in, side by side and scaled down (.size-strip, #269): each is the widget live at its real
 * box, under an empty button that picks it. The pressed one is what gets added; nothing is written under them.
 * `on(size)` when one is picked; `load(input)` draws them again with other options; `press(size)` presses that one
 * (null: none, another widget's size is picked).
 */
function sizeStrip(cap, capabilityId, w, { size, input = {}, on }) {
  let viewModel = null;
  let locked = false;
  let problem = null;
  const picks = sizesOf(w.sizes).map((s) => {
    const [bw, bh] = boxPx(s);
    const preview = h("div", { class: "size-preview", inert: true });
    const btn = h("button", { type: "button", "aria-pressed": String(s === size), "aria-label": sizeWords(s) });
    btn.addEventListener("click", () => {
      if (locked) return;
      press(s);
      on(s);
    });
    return { s, preview, btn, own: null, el: h("div", { class: "size-pick", style: { "--w": `${bw}px`, "--h": `${bh}px` } }, preview, btn) };
  });
  const draw = async () => {
    for (const p of picks) {
      const { s, preview } = p;
      if (problem) {
        p.own = null;
        put(preview, h("div", { class: `jw jw-${s}` }, h("div", { class: "jw-title" }, w.title), h("div", { class: "jw-empty" }, waitLine(problem))));
        continue;
      }
      const view = viewModel ? (await ui()).viewFor(viewModel, s) : null;
      // A widget its tool draws (it has a layout): the same frame as on Home, one for each size.
      if (isOwn(view) || (!view && w.layout)) {
        p.own ??= ownFrame(cap, `${w.title}, ${cap.name} widget`);
        if (p.own.el.parentNode !== preview) put(preview, p.own.el);
        if (view) p.own.show(view);
        continue;
      }
      p.own = null;
      if (!viewModel) put(preview, h("div", { class: `jw jw-${s}` }, h("div", { class: "jw-title" }, w.title), h("span", { class: "skeleton widget-skeleton" })));
      else (await renderer())(preview, viewModel, { size: s, title: w.title, onButton: () => {}, icon: widgetIcon(cap) });
    }
  };
  const load = async (inp = input) => {
    try {
      viewModel = (await api("/home/preview", { method: "POST", body: { id: capabilityId, widget: w.name, input: inp } })).view;
      problem = null;
    } catch (err) {
      problem = previewProblem(err, cap);
    }
    draw();
  };
  draw();
  load();
  // Named by its widget: the add sheet shows several strips at once.
  const el = h("div", { class: "size-strip", role: "group", "aria-label": `${w.title}, size` }, picks.map((p) => p.el));
  // The pressed size in view while the strip shows and whenever it changes width (#846): on a phone the size picked
  // from the start can sit past the right edge. Once the owner scrolls the strip, it stays where they left it.
  let moved = false;
  for (const kind of ["pointerdown", "wheel", "keydown"]) el.addEventListener(kind, () => (moved = true), { passive: true });
  new ResizeObserver(() => {
    const p = picks.find((x) => x.s === size)?.el;
    if (moved || !p || !el.clientWidth) return;
    const [er, pr] = [el.getBoundingClientRect(), p.getBoundingClientRect()];
    if (pr.right > er.right) el.scrollLeft += pr.right - er.right + 16;
    else if (pr.left < er.left) el.scrollLeft -= er.left - pr.left + 16;
  }).observe(el);
  const press = (s) => {
    size = s;
    for (const p of picks) p.btn.setAttribute("aria-pressed", String(p.s === s));
  };
  // Locked (a widget placed from the ready page): the sizes still scroll and are still heard, the pressed one included,
  // but a press changes nothing.
  const lock = () => {
    locked = true;
    for (const p of picks) p.btn.setAttribute("aria-disabled", "true");
  };
  const bar = scrollBar(el);
  bar.addEventListener("pointerdown", () => (moved = true));
  return { el, bar, load, press, lock };
}

/**
 * A small bar for a row that scrolls sideways (.scroll-bar), to stand under it: there only while the row doesn't fit,
 * its thumb the part in view. A phone's own bar shows only during a swipe, so nothing says there is more; this one
 * stays. Dragged, the thumb scrolls the row; a press beside it brings that part into view. Not for a screen reader or
 * the keyboard: the row's own controls scroll into view when they take the focus.
 */
function scrollBar(row) {
  const thumb = h("i");
  const bar = h("div", { class: "scroll-bar", "aria-hidden": "true", hidden: true }, thumb);
  const sync = () => {
    const [all, seen] = [row.scrollWidth, row.clientWidth];
    bar.hidden = all - seen <= 1;
    thumb.style.width = `${(seen / all) * 100}%`;
    thumb.style.marginLeft = `${(row.scrollLeft / all) * 100}%`;
  };
  row.addEventListener("scroll", sync, { passive: true });
  new ResizeObserver(sync).observe(row);
  bar.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    const perPx = row.scrollWidth / bar.clientWidth;
    if (e.target !== thumb) row.scrollLeft = (e.clientX - bar.getBoundingClientRect().left) * perPx - row.clientWidth / 2;
    const [x, from] = [e.clientX, row.scrollLeft];
    const move = (ev) => (row.scrollLeft = from + (ev.clientX - x) * perPx);
    const end = () => {
      bar.removeEventListener("pointermove", move);
      for (const kind of ["pointerup", "pointercancel"]) bar.removeEventListener(kind, end);
    };
    bar.setPointerCapture(e.pointerId);
    bar.addEventListener("pointermove", move);
    for (const kind of ["pointerup", "pointercancel"]) bar.addEventListener(kind, end);
  });
  return bar;
}

/**
 * #676 A tool's widgets at the foot of the page shown when its install is ready, as the picker of Add to Home (#846,
 * the steward's D4) without its tools, "Describe a new one" and Cancel: each widget once, live at every size it comes in
 * (its empty state until the tool has data, as in the sheet), the size Home starts it at picked, its options under the
 * sizes, and an Add to Home of its own. Once added, the button is an On Home pill and the ring stays on the size placed;
 * one already on Home shows so from the start. It takes `slot`'s place; a tool without widgets leaves nothing there.
 */
async function readyWidgets(c, slot) {
  const { gallery, layout } = await api("/home");
  const offered = gallery.find((g) => g.capabilityId === c.id)?.widgets ?? [];
  if (!offered.length) return void slot.remove();
  const placed = (w, on) => on.find((e) => e.type === "widget" && e.id === c.id && e.widget === w.name);
  const blocks = offered.map((w) => {
    const home = placed(w, layout);
    let size = home?.size ?? (w.sizes.includes("medium") ? "medium" : sizesOf(w.sizes)[0]);
    const required = new Set(w.inputSchema?.required ?? []);
    const fields = Object.entries(w.inputSchema?.properties ?? {}).map(([n, s]) => [n, field(n, s, required.has(n))]);
    for (const [n, f] of fields) home?.input && f.write(home.input[n]);
    const readInput = () => Object.fromEntries(fields.map(([n, f]) => [n, f.read()]).filter(([, v]) => v !== undefined));
    const strip = sizeStrip(c, c.id, w, { size, input: home?.input ?? {}, on: (s) => (size = s) });
    for (const [, f] of fields) f.el.addEventListener("change", () => strip.load(readInput()));
    const options = fields.length ? h("div", { class: "fields" }, fields.map(([, f]) => f.el)) : null;
    const foot = h("div", { class: "row ready-widget-foot" });
    // On Home: the sizes and options stay as placed, for Home to change from now on.
    const onHome = () => {
      put(foot, h("span", { class: "pill ok" }, "On Home"));
      strip.lock();
      if (options) options.inert = true;
    };
    const add = h("button", { class: "primary" }, "Add to Home");
    add.addEventListener("click", async () => {
      add.disabled = true;
      try {
        const input = readInput();
        await api("/home/widgets", { method: "POST", body: { id: c.id, widget: w.name, size, ...(Object.keys(input).length ? { input } : {}) } });
        onHome();
      } catch (err) {
        add.disabled = false;
        fail(err);
      }
    });
    if (home) onHome();
    else put(foot, add);
    return h(
      "div",
      { class: "widget-choice" },
      h("div", { class: "col" }, h("span", { class: "strong" }, w.title), w.description ? h("span", { class: "small muted" }, w.description) : null),
      h("div", { class: "card size-stage" }, strip.el, strip.bar),
      options,
      foot,
    );
  });
  slot.replaceWith(h("section", { class: "ready-widgets stack-md", "aria-label": "Widgets" }, h("div", { class: "strong" }, "Widgets"), h("div", { class: "widget-choices" }, blocks)));
}

/**
 * F5 Add a widget: a Form sheet that only adds to Home. A tool's chip shows its widgets, one under another, each live
 * at every size it comes in; a press on one of those sizes picks that widget at that size, and Add to Home adds it.
 * Making new widgets goes to the intake ("Describe a new one ›").
 */
async function addWidgetSheet({ capabilityId, widget, onAdded } = {}) {
  // The page again once a widget is added, while it's still shown: its own redraw (onAdded), or route().
  const again = routeAgain({ once: true, ...(onAdded ? { draw: onAdded } : {}) });
  const [{ gallery }, all] = await Promise.all([api("/home"), caps(true)]);
  const offered = gallery.flatMap((g) => g.widgets.map((w) => ({ g, w, cap: all.get(g.capabilityId) ?? { id: g.capabilityId, name: g.name } })));
  const tools = [...new Set(offered.map((x) => x.g.capabilityId))];
  // One tool's widgets at a time: the one asked for, else the first.
  let only = tools.includes(capabilityId) ? capabilityId : (tools[0] ?? null);
  const sizeOf = (x) => (x.w.sizes.includes("medium") ? "medium" : x.w.sizes[0]);
  let pick = offered.find((x) => x.g.capabilityId === only && (!widget || x.w.name === widget)) ?? offered.find((x) => x.g.capabilityId === only);
  let size = pick && sizeOf(pick);
  let added = false;
  await modal(
    (close) => {
      const body = h("div", { class: "stack-md" });
      const render = () => {
        const shown = offered.filter((x) => x.g.capabilityId === only);
        if (!shown.includes(pick)) (pick = shown[0]), (size = pick && sizeOf(pick));
        const filters = h(
          "div",
          { class: "row tight wrap" },
          tools.map((id) => {
            const c = all.get(id) ?? offered.find((x) => x.g.capabilityId === id).cap;
            return chip(c, undefined, { class: `chip ${only === id ? "selected" : ""}`, onclick: () => only !== id && ((only = id), render()) });
          }),
        );
        if (!pick) return put(body, h("p", { class: "muted" }, "None of your apps has widgets yet."), footer(null));
        // Each of the tool's widgets: its name, its sizes live, and its options while it is the one picked.
        const choices = shown.map((x) => {
          const required = new Set(x.w.inputSchema?.required ?? []);
          const fields = Object.entries(x.w.inputSchema?.properties ?? {}).map(([n, s]) => [n, field(n, s, required.has(n))]);
          const readInput = () => Object.fromEntries(fields.map(([n, f]) => [n, f.read()]).filter(([, v]) => v !== undefined));
          const strip = sizeStrip(x.cap, x.g.capabilityId, x.w, { size: x === pick ? size : null, on: (s) => choose(x, s) });
          for (const [, f] of fields) f.el.addEventListener("change", () => strip.load(readInput()));
          const options = fields.length ? h("div", { class: "fields", hidden: x !== pick }, fields.map(([, f]) => f.el)) : null;
          const el = h(
            "div",
            { class: `widget-choice${x === pick ? " picked" : ""}` },
            h("div", { class: "col" }, h("span", { class: "strong" }, x.w.title), x.w.description ? h("span", { class: "small muted" }, x.w.description) : null),
            h("div", { class: "card size-stage" }, strip.el, strip.bar),
            options,
          );
          return { x, strip, el, options, readInput };
        });
        const choose = (x, s) => {
          pick = x;
          size = s;
          for (const ch of choices) {
            if (ch.x !== x) ch.strip.press(null);
            ch.el.classList.toggle("picked", ch.x === x);
            if (ch.options) ch.options.hidden = ch.x !== x;
          }
        };
        const addBtn = h("button", { class: "primary" }, "Add to Home");
        addBtn.addEventListener("click", async () => {
          const { x, readInput } = choices.find((ch) => ch.x === pick);
          try {
            addBtn.disabled = true;
            const input = readInput();
            await api("/home/widgets", { method: "POST", body: { id: x.g.capabilityId, widget: x.w.name, size, ...(Object.keys(input).length ? { input } : {}) } });
            toast(`${x.w.title} is on Home`);
            added = true;
            close();
          } catch (err) {
            addBtn.disabled = false;
            fail(err);
          }
        });
        put(body, filters, h("div", { class: "widget-choices" }, choices.map((ch) => ch.el)), footer(addBtn));
      };
      const footer = (addBtn) =>
        h(
          "div",
          { class: "row between" },
          h("button", { class: "link", onclick: () => describeNewWidget(only ? all.get(only) : pick?.cap, close) }, "Describe a new one ›"),
          h("span", { class: "row tight" }, h("button", { onclick: () => close() }, "Cancel"), addBtn),
        );
      render();
      return [h("h2", { class: "flush" }, "Add a widget"), body];
    },
    // Wide enough on a desktop for all four sizes side by side (on a phone the row scrolls sideways).
    { width: 880 },
  );
  if (added) onAdded ? again() : (location.hash === "" || location.hash === "#/") && again();
}

/** A placed widget's options: the form it was added with, filled in, live preview; saves the layout with the new input. */
async function widgetOptionsSheet(e, c, w) {
  let saved = false;
  await modal(
    (close) => {
      const required = new Set(w.inputSchema?.required ?? []);
      const fields = Object.entries(w.inputSchema?.properties ?? {}).map(([n, s]) => [n, field(n, s, required.has(n))]);
      for (const [n, f] of fields) f.write(e.input?.[n]);
      const readInput = () => Object.fromEntries(fields.map(([n, f]) => [n, f.read()]).filter(([, v]) => v !== undefined));
      const preview = widgetPreview(c, e.id, w, { size: e.size, input: e.input ?? {} });
      for (const [, f] of fields) f.el.addEventListener("change", () => preview.load(readInput()));
      const saveBtn = h("button", { class: "primary", type: "submit" }, "Save");
      const form = h(
        "form",
        {
          class: "stack-md",
          onsubmit: async (ev) => {
            ev.preventDefault();
            try {
              saveBtn.disabled = true;
              const input = readInput();
              // The layout as stored, with this widget's input replaced.
              const { layout } = await api("/home");
              const entries = layout.map((x) => storedEntry(x.key === e.key ? { ...x, input: Object.keys(input).length ? input : undefined } : x));
              await api("/home/layout", { method: "PUT", body: { entries } });
              saved = true;
              close();
            } catch (err) {
              saveBtn.disabled = false;
              fail(err);
            }
          },
        },
        preview.el,
        h("div", { class: "fields" }, fields.map(([, f]) => f.el)),
        sheetActions(h("button", { type: "button", onclick: () => close() }, "Cancel"), saveBtn),
      );
      return [sheetHead(appIcon(c, { size: 44 }), e.title ?? w.title, c.name), form];
    },
    { width: 520 },
  );
  return saved;
}

/** New widgets come from the intake, for one tool (it suggests a few; only the ticked ones are built). */
async function describeNewWidget(cap, close) {
  let c = cap;
  if (!c) {
    const targets = [...(await caps()).values()].filter((x) => x.kind !== "connection" && x.version);
    if (!targets.length) return fail(new Error("Make an app first"));
    const id = await pickerSheet({ title: "New widgets for…", options: targets.map((t) => ({ value: t.id, label: t.name, tile: appIcon(t, { size: 28 }) })), confirm: "Next", unchanged: false });
    c = id && targets.find((t) => t.id === id);
  }
  if (!c) return;
  close?.();
  openChange(c, { widget: "new" });
}

/** Info › Widgets (N4): what a tool offers, which are on Home, add one, delete one from the tool. */
async function toolWidgetsSheet(c) {
  const [{ gallery, layout }, detail] = await Promise.all([api("/home"), api(`/capabilities/${enc(c.id)}`)]);
  const offered = gallery.find((g) => g.capabilityId === c.id)?.widgets ?? [];
  const onHome = (w) => layout.filter((e) => e.type === "widget" && e.id === c.id && e.widget === w.name).length;
  return modal(
    (close) => [
      sheetHead(appIcon(c, { size: 44 }), "Widgets", capRef(c, c.id)),
      offered.length
        ? h(
            "ul",
            { class: "list" },
            offered.map((w) =>
              h(
                "li",
                {},
                h("div", { class: "grow" }, h("span", {}, w.title), w.description && h("span", { class: "sub" }, w.description), sizeList(w.sizes, "sub row tight")),
                // On Home already: another copy only makes sense with other settings.
                onHome(w) > 0 && h("span", { class: "pill ok" }, "on Home"),
                (!onHome(w) || Object.keys(w.inputSchema?.properties ?? {}).length > 0) && h("button", { class: "sm", onclick: () => (close(), addWidgetSheet({ capabilityId: c.id, widget: w.name })) }, onHome(w) ? "Add another" : "Add to Home"),
                h(
                  "button",
                  {
                    class: "ghost sm danger",
                    onclick: async () => {
                      const goOn = goAfter({ ignoreQuery: true });
                      if (!(await confirmDialog({ title: `Delete “${w.title}”?`, body: ["It's removed from ", capRef(c, c.id), " and from Home."], confirm: "Delete widget", danger: true }))) return;
                      try {
                        const b = await api(`/capabilities/${enc(c.id)}/widgets/${enc(w.name)}`, { method: "DELETE" });
                        close();
                        goOn(`#/b/${enc(b.buildId)}`);
                      } catch (e) {
                        fail(e);
                      }
                    },
                  },
                  "Delete…",
                ),
              ),
            ),
          )
        : h("p", { class: "muted" }, "No widgets yet."),
      h("div", { class: "row between" }, detail.kind !== "connection" ? h("button", { class: "link", onclick: () => (close(), openChange(c, { widget: "new" })) }, "Describe a new one ›") : h("span", {}), h("button", { onclick: () => close() }, "Done")),
    ],
    { width: 520 },
  );
}
