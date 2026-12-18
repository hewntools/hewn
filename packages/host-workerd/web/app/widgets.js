// SPDX-License-Identifier: AGPL-3.0-or-later
// Widgets on Home: a placed widget, Add a widget, a widget's options, and a tool's widgets.
import { ago, api, appIcon, capRef, caps, chip, closeMenu, confirmDialog, enc, fail, h, hueOf, iconUrl, modal, pickerSheet, sheetActions, sheetHead, toast, withContextMenu } from "../kit.js";
import { go, goAfter, put, routeAgain } from "./frame.js";
import { storedEntry } from "./home.js";
import { askFixLatest, openCapability, openChange } from "./tool-actions.js";
import { field } from "./tool.js";

export { addWidgetSheet, renderer as widgetRenderer, segmented, SIZE_BOX, SIZE_LABEL, SIZE_LETTER, sizeShape, sizeShapes, sizesOf, sizeWords, TEMPLATE_LABEL, toolWidgetsSheet, widgetOptionsSheet, widgetPreview, widgetTile };

// ---------- widgets on Home ----------

const SIZE_LABEL = { small: "Small", medium: "Medium", large: "Large" };
const SIZE_LETTER = { small: "S", medium: "M", large: "L" };
/**
 * A size is shown as its shape, never as a word (#250): its box in Home's cells, columns by rows. The words are for
 * a screen reader ("Small, 2 by 2").
 */
const SIZE_BOX = { strip: [2, 1], small: [2, 2], medium: [4, 2], large: [4, 4] };
const SIZE_NAME = { strip: "Strip", small: "Small", medium: "Medium", large: "Large" };
const sizeWords = (size) => `${SIZE_NAME[size] ?? size}, ${(SIZE_BOX[size] ?? []).join(" by ")}`;
/** The sizes a widget comes in, smallest first. */
const sizesOf = (sizes = []) => Object.keys(SIZE_BOX).filter((s) => sizes.includes(s));
/** A size as its shape (.size-shape): its box of cells in a field of 4 × 4. `lg`: the bigger one, for a row of choices. `named`: it stands alone, so it says its size to a screen reader. */
const sizeShape = (size, { lg = false, named = false } = {}) =>
  h("span", { class: `size-shape${lg ? " lg" : ""}`, style: { "--c": SIZE_BOX[size]?.[0] ?? 2, "--r": SIZE_BOX[size]?.[1] ?? 2 }, ...(named ? { role: "img", "aria-label": sizeWords(size) } : { "aria-hidden": "true" }) });
/** The row of shapes a widget comes in (.size-shapes), the one in use pressed; `on(size)` when one is picked (the pressed one too). `bar`: on a glass bar of its own. */
function sizeShapes(sizes, value, on, { bar = false, label = "Size" } = {}) {
  const el = h("div", { class: `${bar ? "glass-bar " : ""}size-shapes`, role: "group", "aria-label": label });
  const draw = (v) =>
    put(
      el,
      sizesOf(sizes).map((s) => h("button", { type: "button", "aria-label": sizeWords(s), "aria-pressed": String(s === v), onclick: (e) => (e.stopPropagation(), draw(s), on(s)) }, sizeShape(s, { lg: true }))),
    );
  draw(value);
  return el;
}
let widgetRenderer;
const renderer = async () => (widgetRenderer ??= (await import("/_platform/widgets.js")).renderWidget);

/**
 * A placed widget (F6): the platform draws its view model (no tool code on Home). It shows the
 * cached view first; a failed refresh keeps that view and says how old it is. Tap opens the tool.
 */
function widgetTile(e, c, { remove, options, resized, moves }) {
  const slot = h("div", { class: "widget-slot" });
  const staleNote = h("span", { class: "jw-stale-note", hidden: true });
  const el = h("div", { class: `tile-widget w-${e.size}`, role: "button", tabindex: 0, "data-key": e.key }, slot, staleNote);
  el.setAttribute("aria-label", `${e.title ?? e.widget}, ${c.name} widget`);
  const draw = async () => {
    if (e.missing) return put(slot, h("div", { class: `jw jw-${e.size}` }, h("div", { class: "jw-title" }, c.name), h("div", { class: "jw-empty" }, "This widget is gone from the tool. Remove it in Edit Home.")));
    if (!e.view) return put(slot, h("div", { class: `jw jw-${e.size}` }, h("div", { class: "jw-title" }, e.title), h("span", { class: "skeleton widget-skeleton" })));
    (await renderer())(slot, e.view, { size: e.size, title: e.title, onButton: press, icon: widgetIcon(c) });
  };
  // Stale: the last view stays, with how old it is (an amber dot) instead of a "!".
  const mark = () => {
    staleNote.hidden = !e.error;
    put(staleNote, h("span", { class: "dot warn" }), e.at ? ago(e.at) : "not refreshed");
    staleNote.title = e.error ? `Couldn't refresh: ${e.error}` : "";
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
    mark();
    await draw();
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
      mark();
      await draw();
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
  const resize = (size) => {
    e.size = size;
    el.classList.remove(...Object.keys(SIZE_BOX).map((s) => `w-${s}`));
    el.classList.add(`w-${size}`);
    draw();
  };
  const section = /^ui#(.+)$/.exec(e.open ?? "")?.[1];
  const open = () => (c.building && !c.version ? go(`#/b/${c.building.buildId}`) : c.ui && e.open ? go(`#/app/${enc(c.id)}${section ? `?at=${enc(section)}` : ""}`) : openCapability(c).catch(fail));
  el.addEventListener("click", open);
  el.addEventListener("keydown", (ev) => (ev.key === "Enter" || ev.key === " ") && ev.target === el && (ev.preventDefault(), open()));
  withContextMenu(el, () => [
    ["Open", open],
    !e.missing && ["Refresh", refresh],
    !e.missing && options && !el.closest(".editing") && ["Options…", options],
    !e.missing && ["Change…", () => openChange(c, { widget: e.widget })],
    // It couldn't refresh: the error, its operation and input go to the builder.
    !e.missing && e.error && ["Ask builder to fix this…", () => askFixLatest(c, (f) => f.caller === `widget:${c.id}/${e.widget}`, { caller: `widget:${c.id}/${e.widget}`, operation: e.widget, error: e.error, input: JSON.stringify(e.input ?? {}) }).catch(fail)],
    // On Home, one place earlier or later (#272).
    ...(moves?.() ?? []),
    "-",
    // Its sizes as shapes, the one in use pressed: the same row its size tag opens in Edit Home.
    ...(!e.missing && (e.sizes ?? []).length > 1 ? [sizeShapes(e.sizes, e.size, (s) => (closeMenu(), s !== e.size && (resize(s), resized?.(s)))), "-"] : []),
    ["Remove widget", remove, { danger: true }],
  ]);
  mark();
  draw();
  return { el, entry: e, refresh, resize };
}

/** The tool's icon as the widget renderer draws it in the corner (the same in agent chats). */
const widgetIcon = (c) => ({ id: c.id, name: c.name, hue: hueOf(c), ...(Number.isInteger(c.saturation) ? { saturation: c.saturation } : {}), ...(c.iconKind ? { kind: c.iconKind, src: iconUrl(c) } : {}) });

const TEMPLATE_LABEL = { stat: "Number", list: "List", chart: "Chart", progress: "Progress", text: "Text" };

/** A segmented switch; `on(value)` when one is chosen. */
function segmented(options, value, on, { label = "" } = {}) {
  const el = h("div", { class: "segmented", role: "group", "aria-label": label });
  const draw = (v) =>
    put(
      el,
      options.map(([k, text]) =>
        h("button", { type: "button", "aria-pressed": String(k === v), onclick: () => (draw(k), on(k)) }, text),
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
  const draw = async (s = size) => {
    size = s;
    preview.className = `widget-preview w-${size}`;
    if (problem) return put(slot, h("div", { class: `jw jw-${size}` }, h("div", { class: "jw-title" }, w.title), h("div", { class: "jw-empty" }, problem)));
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

/** Home's cell and the space between cells, in px (app.css's .home-grid has the same): a size's real box comes from them. */
const CELL = { w: 68, h: 60, gapX: 22, gapY: 38 };
const boxPx = (size) => {
  const [c, r] = SIZE_BOX[size];
  return [c * CELL.w + (c - 1) * CELL.gapX, r * CELL.h + (r - 1) * CELL.gapY];
};

/**
 * Every size a widget comes in, side by side and scaled down (.size-strip, #269): each is the widget live at its real
 * box, under an empty button that picks it. The pressed one is what gets added; nothing is written under them.
 * `on(size)` when one is picked; `load(input)` draws them again with other options.
 */
function sizeStrip(cap, capabilityId, w, { size, input = {}, on }) {
  let viewModel = null;
  let problem = null;
  const picks = sizesOf(w.sizes).map((s) => {
    const [bw, bh] = boxPx(s);
    const preview = h("div", { class: "size-preview", inert: true });
    const btn = h("button", { type: "button", "aria-pressed": String(s === size), "aria-label": sizeWords(s) });
    btn.addEventListener("click", () => {
      size = s;
      for (const p of picks) p.btn.setAttribute("aria-pressed", String(p.s === s));
      on(s);
    });
    return { s, preview, btn, el: h("div", { class: "size-pick", style: { "--w": `${bw}px`, "--h": `${bh}px` } }, preview, btn) };
  });
  const draw = async () => {
    for (const { s, preview } of picks) {
      if (problem) put(preview, h("div", { class: `jw jw-${s}` }, h("div", { class: "jw-title" }, w.title), h("div", { class: "jw-empty" }, problem)));
      else if (!viewModel) put(preview, h("div", { class: `jw jw-${s}` }, h("div", { class: "jw-title" }, w.title), h("span", { class: "skeleton widget-skeleton" })));
      else (await renderer())(preview, viewModel, { size: s, title: w.title, onButton: () => {}, icon: widgetIcon(cap) });
    }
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
  return { el: h("div", { class: "size-strip", role: "group", "aria-label": "Size" }, picks.map((p) => p.el)), load };
}

/**
 * F5 Add a widget: a Form sheet that only adds to Home. Filter by tool, see the widget live at every
 * size it comes in, pick one, add it. Making new widgets goes to the intake ("Describe a new one ›").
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
        const strip = sizeStrip(cap, g.capabilityId, w, { size, on: (s) => (size = s) });
        for (const [, f] of fields) f.el.addEventListener("change", () => strip.load(readInput()));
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
          h("div", { class: "card size-stage" }, strip.el),
          h("div", { class: "col" }, h("span", { class: "strong" }, w.title), h("span", { class: "small muted row tight" }, capRef(cap, g.capabilityId), w.description ? `· ${w.description}` : "")),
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
