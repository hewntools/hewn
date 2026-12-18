// SPDX-License-Identifier: AGPL-3.0-or-later
// Widgets on Home: a placed widget, Add a widget, a widget's options, and a tool's widgets.
import { ago, api, appIcon, capRef, caps, chip, confirmDialog, enc, fail, h, hueOf, iconUrl, menuFrom, modal, pickerSheet, sheetActions, sheetHead, toast, withContextMenu } from "../kit.js";
import { isDark } from "./appearance.js";
import { go, goAfter, put, routeAgain } from "./frame.js";
import { storedEntry } from "./home.js";
import { askFixLatest, fixButton, openCapability, openChange } from "./tool-actions.js";
import { field } from "./tool.js";

export { addWidgetSheet, renderer as widgetRenderer, segmented, SIZE_LABEL, SIZE_LETTER, SIZE_WORDS, TEMPLATE_LABEL, toolWidgetsSheet, widgetOptionsSheet, widgetPreview, widgetTile };

// ---------- widgets on Home ----------

const SIZE_LABEL = { strip: "Strip", small: "Small", medium: "Medium", large: "Large" };
// The letters are on screen only until sizes are shown as their shapes (hewn #269); "XS" is a stopgap for the strip.
const SIZE_LETTER = { strip: "XS", small: "S", medium: "M", large: "L" };
/** A size in words, for a screen reader: its name and its cells on Home. */
const SIZE_WORDS = { strip: "Strip, 2 by 1", small: "Small, 2 by 2", medium: "Medium, 4 by 2", large: "Large, 4 by 4" };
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
  const frame = h("iframe", { sandbox: "allow-scripts", src: "/widget-frame", title: label, tabindex: "-1", hidden: true });
  const wait = appIcon(c, { size: 32 });
  const el = h("div", { class: "jw-own loading" }, wait, frame);
  let ready = false;
  let view = null;
  const f = {
    el,
    frame,
    // "*": a sandboxed frame's origin can't be named. The web client's policy lets this frame hold nothing but Hewn's page.
    post: () => ready && view && frame.contentWindow?.postMessage({ type: "draw", theme: isDark() ? "dark" : "light", view: { html: view.html, css: view.css } }, "*"),
    heard(message) {
      // Ready again whenever the page moved the frame (a reorder loads it anew).
      if (message?.type === "ready") (ready = true), f.post();
      if (message?.type !== "drawn") return;
      if (el.classList.contains("loading")) {
        el.classList.remove("loading");
        wait.remove();
        frame.hidden = false;
        el.append(appIcon(c, { size: 20, cls: "jw-mark" }));
      }
      place(Array.isArray(message.taps) ? message.taps : []);
    },
    show: (v) => ((view = v), f.post()),
    /** Show or hide a part of the drawing by its id (a tap that shows hidden text): no call. */
    reveal: (id) => frame.contentWindow?.postMessage({ type: "show", id }, "*"),
  };
  // One button over each tap target the frame reports, for a tap the view declares. A target with no words gets none:
  // a button needs a name. The box's own corners, kept inside the box. A drawing that comes back after a tap keeps
  // the keyboard where it was: the button in the same place takes the focus.
  const num = (n) => (Number.isFinite(n) ? Math.round(n * 10) / 10 : 0);
  function place(boxes) {
    const old = [...el.querySelectorAll(":scope > .jw-tap")];
    const held = old.indexOf(document.activeElement);
    for (const b of old) b.remove();
    if (!onTap) return;
    const made = [];
    for (const b of boxes.slice(0, 24)) {
      const words = typeof b.words === "string" ? b.words.trim() : "";
      if (!view?.taps?.some((t) => t.id === b.id) || !words || !(b.w > 0 && b.h > 0)) continue;
      const btn = h("button", { type: "button", class: "jw-tap", "aria-label": words });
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
    if (held >= 0) made[Math.min(held, made.length - 1)]?.focus({ preventScroll: true });
  }
  el.ownFrame = f;
  return f;
}

/** A view the tool drew (a filled layout), not a card's view model. */
const isOwn = (view) => view?.template === "own";

/**
 * A placed widget (F6): the platform draws its view model (no tool code on Home). It shows the
 * cached view first; a failed refresh keeps that view and says how old it is. Tap opens the tool.
 */
function widgetTile(e, c, { remove, options, moves }) {
  const slot = h("div", { class: "widget-slot" });
  const staleNote = h("span", { class: "jw-stale-note", hidden: true });
  // A widget its tool draws says it under the tile (the tool's drawing has no room of Hewn's in it).
  const tileMark = h("button", { type: "button", class: "tile-mark", hidden: true });
  const label = `${e.title ?? e.widget}, ${c.name} widget`;
  const el = h("div", { class: `tile-widget w-${e.size}`, role: "button", tabindex: 0, "data-key": e.key }, slot, staleNote, tileMark);
  el.setAttribute("aria-label", label);
  const askFix = () => askFixLatest(c, (f) => f.caller === `widget:${c.id}/${e.widget}`, { caller: `widget:${c.id}/${e.widget}`, operation: e.widget, error: e.error, input: JSON.stringify(e.input ?? {}) }).catch(fail);
  // The tool's drawing, once this widget has one: kept between draws, so a redraw posts to the frame that's there.
  let own = null;
  // Nothing to show and no way to get it: Hewn's own card says so, with a way to act (a strip has room for the words only).
  let cant = false;
  const cantDraw = () =>
    e.size === "strip"
      ? h("div", { class: "jw jw-strip" }, h("div", { class: "jw-empty" }, "Can't be drawn."))
      : h("div", { class: `jw jw-${e.size}` }, h("div", { class: "jw-title" }, e.title), h("div", { class: "jw-empty" }, "This widget can't be drawn."), h("div", { class: "jw-buttons" }, fixButton((ev) => (ev.stopPropagation(), askFix()), "jw-button")));
  // A placed widget its tool no longer has. A strip holds one line, as when it can't be drawn.
  const gone = () =>
    e.size === "strip"
      ? h("div", { class: "jw jw-strip" }, h("div", { class: "jw-empty" }, "Gone from the tool."))
      : h("div", { class: `jw jw-${e.size}` }, h("div", { class: "jw-title" }, c.name), h("div", { class: "jw-empty" }, "This widget is gone from the tool. Remove it in Edit Home."));
  const draw = async () => {
    cant = false;
    if (e.missing) return (own = null), put(slot, gone());
    const view = e.view ? (await ui()).viewFor(e.view, e.size) : null;
    if (isOwn(view) || (!view && e.own)) {
      if (!view && e.error) return (own = null), (cant = true), put(slot, cantDraw());
      own ??= ownFrame(c, label, tap);
      if (own.el.parentNode !== slot) put(slot, own.el);
      if (view) own.show(view);
      return;
    }
    own = null;
    if (!e.view) return put(slot, h("div", { class: `jw jw-${e.size}` }, h("div", { class: "jw-title" }, e.title), h("span", { class: "skeleton widget-skeleton" })));
    (await renderer())(slot, e.view, { size: e.size, title: e.title, onButton: press, icon: widgetIcon(c) });
  };
  // Stale: the last view stays, with how old it is (an amber dot) instead of a "!". A card says it inside itself; a
  // tool's drawing is dimmed, with the words under the tile.
  const mark = () => {
    const drawn = !!own && !!e.view;
    const why = e.error ? `Couldn't refresh: ${e.error}` : "";
    staleNote.hidden = !e.error || !!own || cant;
    put(staleNote, h("span", { class: "dot warn" }), e.at ? ago(e.at) : "not refreshed");
    staleNote.title = why;
    tileMark.hidden = !e.error || !drawn;
    put(tileMark, h("span", { class: "dot warn" }), e.at ? ago(e.at) : "not refreshed");
    tileMark.title = why;
    why ? tileMark.setAttribute("aria-description", why) : tileMark.removeAttribute("aria-description");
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
        if (!(await confirmDialog({ title: `${b.label}?`, body: `Runs ${b.operation.split("@")[0]} on ${c.name}. It changes or removes data, and can't be undone.`, confirm: b.label, danger: true }))) return void (btn.disabled = false);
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
    const running = (on) => {
      clearTimeout(line);
      if (on) {
        btn.setAttribute("aria-busy", "true");
        line = setTimeout(() => own?.el.classList.add("busy"), 500);
      } else {
        own?.el.classList.remove("busy");
        btn.removeAttribute("aria-busy");
      }
    };
    running(true);
    const send = (confirmed) => api(`/home/widgets/${enc(e.key)}/press`, { method: "POST", body: { tap: t.id, ...(confirmed ? { confirmed: true } : {}) } });
    try {
      let r = await send(false);
      if (r.confirm) {
        running(false);
        if (!(await confirmDialog({ title: `${words}?`, body: `Runs ${t.run.split("@")[0]} on ${c.name}. It changes or removes data, and can't be undone.`, confirm: words, danger: true }))) return;
        running(true);
        r = await send(true);
      }
      Object.assign(e, r);
      await draw();
      mark();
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
  const resize = (size) => {
    e.size = size;
    el.className = `tile-widget w-${size}`;
    draw();
  };
  const section = /^ui#(.+)$/.exec(e.open ?? "")?.[1];
  // The tool's screen, at a place in it when there is one. `screen`: a tap that opens it (the tool has a screen).
  const openAt = (place, screen = !!e.open) => (c.building && !c.version ? go(`#/b/${c.building.buildId}`) : c.ui && screen ? go(`#/app/${enc(c.id)}${place ? `?at=${enc(place)}` : ""}`) : openCapability(c).catch(fail));
  const open = () => openAt(section);
  el.addEventListener("click", open);
  el.addEventListener("keydown", (ev) => (ev.key === "Enter" || ev.key === " ") && ev.target === el && (ev.preventDefault(), open()));
  const menu = () => [
    ["Open", open],
    !e.missing && ["Refresh", refresh],
    !e.missing && options && !el.closest(".editing") && ["Options…", options],
    !e.missing && ["Change…", () => openChange(c, { widget: e.widget })],
    // It couldn't refresh: the error, its operation and input go to the builder.
    !e.missing && e.error && ["Ask builder to fix this…", askFix],
    // On Home, one place earlier or later (#272).
    ...(moves?.() ?? []),
    "-",
    ["Remove widget", remove, { danger: true }],
  ];
  withContextMenu(el, menu);
  // The mark under a tool's drawing opens the widget's menu with why it couldn't refresh on top: a phone has no
  // pointer to hold over it.
  tileMark.addEventListener("click", (ev) => (ev.stopPropagation(), menuFrom(tileMark, [{ note: tileMark.title }, ...menu()])));
  draw().then(mark);
  return { el, entry: e, refresh, resize };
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
    if (problem) return (own = null), put(slot, h("div", { class: `jw jw-${size}` }, h("div", { class: "jw-title" }, w.title), h("div", { class: "jw-empty" }, problem)));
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
      problem = `Can't show it right now: ${err.message}`;
    }
    draw();
  };
  draw();
  load();
  return { el: h("div", { class: "widget-preview-stage" }, preview), draw, load };
}

/**
 * F5 Add a widget: a Form sheet that only adds to Home. Filter by tool, see the widget live at the
 * size you pick, add it. Making new widgets goes to the intake ("Describe a new one ›").
 */
async function addWidgetSheet({ capabilityId, widget, onAdded } = {}) {
  // The page again once a widget is added, while it's still shown: its own redraw (onAdded), or route().
  const again = routeAgain({ once: true, ...(onAdded ? { draw: onAdded } : {}) });
  const [{ gallery }, all] = await Promise.all([api("/home"), caps(true)]);
  const offered = gallery.flatMap((g) => g.widgets.map((w) => ({ g, w, cap: all.get(g.capabilityId) ?? { id: g.capabilityId, name: g.name } })));
  let only = capabilityId ?? null;
  let pick = offered.find((x) => x.g.capabilityId === capabilityId && (!widget || x.w.name === widget)) ?? offered[0];
  let added = false;
  await modal(
    (close) => {
      const body = h("div", { class: "stack-md" });
      const render = () => {
        const shown = offered.filter((x) => !only || x.g.capabilityId === only);
        if (!shown.includes(pick)) pick = shown[0];
        const filters = h(
          "div",
          { class: "row tight wrap" },
          h("button", { class: `chip plain ${only ? "" : "selected"}`, onclick: () => ((only = null), render()) }, "All"),
          [...new Set(offered.map((x) => x.g.capabilityId))].map((id) => {
            const c = all.get(id) ?? offered.find((x) => x.g.capabilityId === id).cap;
            return chip(c, undefined, { class: `chip ${only === id ? "selected" : ""}`, onclick: () => ((only = id), render()) });
          }),
        );
        if (!pick) return put(body, filters, h("p", { class: "muted" }, "None of your tools has widgets yet."), footer(null));
        const { w, g, cap } = pick;
        let size = w.sizes.includes("medium") ? "medium" : w.sizes[0];
        const required = new Set(w.inputSchema?.required ?? []);
        const fields = Object.entries(w.inputSchema?.properties ?? {}).map(([n, s]) => [n, field(n, s, required.has(n))]);
        const readInput = () => Object.fromEntries(fields.map(([n, f]) => [n, f.read()]).filter(([, v]) => v !== undefined));
        const preview = widgetPreview(cap, g.capabilityId, w, { size });
        for (const [, f] of fields) f.el.addEventListener("change", () => preview.load(readInput()));
        const which =
          shown.length > 1 &&
          h(
            "div",
            { class: "segmented widget-which" },
            shown.map((x) => h("button", { type: "button", "aria-pressed": String(x === pick), onclick: () => ((pick = x), render()) }, x.w.title)),
          );
        const addBtn = h("button", { class: "primary" }, "Add to Home");
        addBtn.addEventListener("click", async () => {
          try {
            addBtn.disabled = true;
            const input = readInput();
            await api("/home/widgets", { method: "POST", body: { id: g.capabilityId, widget: w.name, size, ...(Object.keys(input).length ? { input } : {}) } });
            toast(`${w.title} is on Home`);
            added = true;
            close();
          } catch (err) {
            addBtn.disabled = false;
            fail(err);
          }
        });
        put(
          body,
          filters,
          which,
          preview.el,
          h(
            "div",
            { class: "row between" },
            h("div", { class: "col" }, h("span", { class: "strong" }, w.title), h("span", { class: "small muted row tight" }, capRef(cap, g.capabilityId), w.description ? `· ${w.description}` : "")),
            w.sizes.length > 1 ? segmented(w.sizes.map((s) => [s, SIZE_LABEL[s], SIZE_WORDS[s]]), size, (s) => ((size = s), preview.draw(s)), { label: "Size" }) : h("span", { class: "small faint" }, SIZE_LABEL[size]),
          ),
          fields.length ? h("div", { class: "fields" }, fields.map(([, f]) => f.el)) : null,
          footer(addBtn),
        );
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
    { width: 520 },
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
    if (!targets.length) return fail(new Error("Make a tool first"));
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
      sheetHead(appIcon(c, { size: 44 }), `Widgets · ${c.name}`),
      offered.length
        ? h(
            "ul",
            { class: "list" },
            offered.map((w) =>
              h(
                "li",
                {},
                h("div", { class: "grow" }, h("span", {}, w.title), h("span", { class: "sub" }, [w.description, w.sizes.map((s) => SIZE_LETTER[s]).join(", ")].filter(Boolean).join(" · "))),
                // On Home already: another copy only makes sense with other settings.
                onHome(w) > 0 && h("span", { class: "pill ok" }, "on Home"),
                (!onHome(w) || Object.keys(w.inputSchema?.properties ?? {}).length > 0) && h("button", { class: "sm", onclick: () => (close(), addWidgetSheet({ capabilityId: c.id, widget: w.name })) }, onHome(w) ? "Add another" : "Add to Home"),
                h(
                  "button",
                  {
                    class: "ghost sm danger",
                    onclick: async () => {
                      const goOn = goAfter({ ignoreQuery: true });
                      if (!(await confirmDialog({ title: `Delete “${w.title}”?`, body: `It's removed from ${c.name} (a quick change, no builder) and from Home. The tool and its data stay.`, confirm: "Delete widget", danger: true }))) return;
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
        : h("p", { class: "muted" }, `${c.name} has no widgets yet.`),
      h("div", { class: "row between" }, detail.kind !== "connection" ? h("button", { class: "link", onclick: () => (close(), openChange(c, { widget: "new" })) }, "Describe a new one ›") : h("span", {}), h("button", { onclick: () => close() }, "Done")),
    ],
    { width: 520 },
  );
}
