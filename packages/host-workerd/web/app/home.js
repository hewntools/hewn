// SPDX-License-Identifier: AGPL-3.0-or-later
// Home: the first run, the grid of tools and widgets, and Edit Home; and who builds tools.
import { api, appIcon, caps, closeMenu, commandBlock, enc, fail, glyphCells, h, holdRefreshes, invalidateCaps, menuFrom, menuGlyph, openMenu, quietFocus, refreshesHeld, resumeRefreshes, rowCells, setWallpaper, skeleton, svg, tileOpener, tintOf, tipFor, toast, withContextMenu } from "../kit.js";
import { agentTile, agentTileOf, buildJobs, builderFetchButton, jobPicker, watchBuilder } from "./agents.js";
import { connectDialog } from "./connect.js";
import { PALETTE_GLYPHS } from "./glyphs.js";
import { grantsSheet } from "./grants.js";
import { arrange, bar, brand, go, goAfter, goWith, hewnMachine, leaving, loadSettings, moment, moveTo, onKey, onLeave, put, routeAgain, sandboxNotice, setSettings, settings, stillHere, topBar, view, viewKeeping } from "./frame.js";
import { hubCard } from "./hub.js";
import { inboxBtn } from "./inbox.js";
import { modelChip } from "./intake.js";
import { EASE, MOVE_MS, slide, sliding, still } from "./motion.js";
import { capabilityMenu, inlineRename, menuTitle, openCapability } from "./tool-actions.js";
import { addWidgetSheet, boxPx, placeMarkTips, sizeShape, sizeShapes, sizeWords, widgetOptionsSheet, widgetRenderer, widgetTile } from "./widgets.js";

export { buildingLabel, buildsChosen, handOf, home, jobModelOf, modelWords, saveBuildModel, storedEntry };

// ---------- F1 first run / F2 Home / F4 Edit Home ----------

/**
 * "Builds tools": the intake talks a request through and proposes it, the builder builds it. One
 * agent does both; the settings keep both keys (`intake`, `builder`) and the web client sets them together.
 */
const jobChosen = (s, key) => !!s && (s.hosted || s.jobsChosen?.includes(key) || s.firstRunDone === true);
/** Both jobs have an agent (the first run asks until they do). */
const buildsChosen = (s) => jobChosen(s, "builder") && jobChosen(s, "intake");
/** The model and effort the owner picked for a job on an agent ({} = the agent's default). */
const jobModelOf = (s, key, agent = s?.[key]) => s?.jobModels?.[key]?.[agent] ?? {};
/**
 * Save the model and effort for building tools on `agent` (the builder): both halves, and the intake
 * on the same agent (an older split heals on the next save). "default" and unset keys are dropped.
 */
const saveBuildModel = async (s, agent, m) => {
  const clean = Object.fromEntries(Object.entries(m).filter(([, v]) => v !== undefined && v !== "default"));
  const next = structuredClone(s.jobModels ?? {});
  for (const k of ["builder", "intake"]) next[k] = { ...(next[k] ?? {}), [agent]: clean };
  return setSettings(await api("/settings", { method: "PUT", body: { jobModels: next, intake: agent } }));
};
/** A model choice in words: "Default model", "Fable" (a family), or the full name. */
const modelWords = (m = {}, catalog) => {
  const name = !m.model ? "Default model" : catalog?.models.find((x) => x.id === m.model)?.label ?? (/^[a-z]+$/.test(m.model) ? m.model[0].toUpperCase() + m.model.slice(1) : m.model);
  return m.effort ? `${name} · ${m.effort} effort` : name;
};

/** `auto`: redrawn by Home's own poll (a build started or ended elsewhere), not by the owner: its requests are the page's own (see kit's api). */
async function home({ editing = false, auto = false, rename = null } = {}) {
  // Home again once a save or a sheet ends, while it's still shown (hewn #335): home() runs the leaving list and draws
  // Home wherever the owner is by then.
  const homeAgain = () => routeAgain({ once: true, draw: () => home() });
  // Redrawn in place (a layout save, a build starting or ending): stop the last drawing's timers first. What it listens
  // to stays until this drawing takes its grid over (or the owner goes on meanwhile): its taps still work till then.
  redrawingHome = true;
  try {
    for (const fn of leaving.splice(0)) fn();
  } finally {
    redrawingHome = false;
  }
  const before = drawn;
  onLeave(() => !redrawingHome && before?.stop());
  const here = stillHere();
  // A loading draw (held back while the page before stays on screen, see view()). Redrawn in place,
  // the grid on screen stays until the new one is ready instead.
  if (!document.querySelector("#app > main.home:not([aria-busy]) .home-grid"))
    view(topBar("home"), h("main", { class: "home", "aria-busy": "true" }, h("div", { class: "home-grid" }, Array.from({ length: 6 }, () => h("span", { class: "skeleton tile-skeleton" })))));
  // Connections live on their own page, not on Home.
  const onHome = (cs) => [...cs.values()].filter((c) => c.kind !== "connection");
  // Home first: where its question about changes starts (`changes`) comes before the tool list is read, so a tool
  // added in between is a change it hears of.
  const homeData = await api("/home", { refresh: auto }).catch(() => ({ layout: [], gallery: [] }));
  const all0 = await caps(true, { poll: auto });
  if (!here()) return;
  const list = onHome(all0);
  setWallpaper(list.map(tintOf), { dim: !list.length });
  // The first run's moment screen, until a tool exists (even after leaving it once).
  if (!list.some((c) => c.version || c.building)) return drawn?.stop(), (drawn = null), firstRun();
  // Home arrives in one step: the icons' glyphs and the widget renderer first (a moment at most),
  // instead of empty tiles, then glyphs, then widgets.
  await Promise.race([Promise.all([...list.filter((c) => c.iconKind === "glyph").map(glyphCells), widgetRenderer()]), new Promise((r) => setTimeout(r, 400))]).catch(() => {});
  if (!here()) return;
  // Drawn again in place (a save, Done, a folder's change, a build that ended): Home's box, its grid and its widgets'
  // tiles stay in the page and are drawn again where they stand, so a widget once drawn never goes blank (smoke 0.4.17
  // #15). A frame that leaves the page loads anew. Everything this drawing listens to goes with it (`signal`).
  const prev = drawn?.main.isConnected && drawn.main.parentElement?.id === "app" ? drawn : null;
  drawn?.stop();
  drawn = null;
  const drawing = new AbortController();
  const { signal } = drawing;
  onLeave(() => !redrawingHome && drawing.abort());

  // One grid: the owner's layout of icons and widgets, then whatever it doesn't place yet (new
  // tools land last, next to "New"). Tools hidden from Home keep their place, hidden, for search (in A–Z order they
  // follow the tools shown: see azOrder).
  const tiles = new Map();
  const widgets = [];
  // A–Z (#270): the tools in alphabetical order around the widgets. Null: the owner's own order.
  let sort = homeData.sort === "az" ? "az" : null;
  // How far apart the tiles stand: Edit Home's Spacing, saved with Done. A Hewn that never chose has "between".
  let density = DENSITIES.some(([d]) => d === homeData.density) ? homeData.density : "between";
  // The owner's own order (smoke 0.4.17 #9): what Hewn stores, in A–Z too, so My order brings it back. A–Z is how Home
  // shows it; a change made in A–Z is put into it (handOf).
  let hand = homeData.layout.map(storedEntry);
  // The layout to save: as Home stands, or with A–Z on, in the owner's own order.
  const entriesNow = () => (sort ? handOf(layoutOf(grid, widgets, hiddenIds), hand) : layoutOf(grid, widgets, hiddenIds));
  /** The layout saved as it stands now; `withSort`: the order's choice with it (Edit Home's). */
  const save = (withSort = false) => {
    const entries = entriesNow();
    hand = entries;
    return api("/home/layout", { method: "PUT", body: { entries, ...(withSort ? { sort, density } : {}) } });
  };
  // Each tool's tile and its name, for the A–Z order.
  const names = new Map();
  const hiddenIds = new Set(homeData.layout.filter((e) => e.type === "icon" && e.hidden).map((e) => e.id));
  const byId = new Map(list.map((c) => [c.id, c]));
  const items = [];
  // Folders (#271): each holds tools only. A tool in a folder has its tile too (it stays up to date), shown in the
  // folder's panel and not on Home.
  const folders = new Map();
  // "Move earlier" and "Move later" in a tile's menu (#272), as one row (#389): one place in the run, for a keyboard, a
  // screen reader and anyone who can't drag. Saved at once outside Edit Home, as a drag is. In A–Z order a tool has
  // neither, and nor has the only tile.
  const movesOf = (el) => {
    if (el.hidden || !el.isConnected || !movable(el) || !makesRoom(el)) return null;
    const run = [...grid.querySelectorAll(TILES)].filter((t) => !t.hidden);
    const at = run.indexOf(el);
    const to = (other, before) => () => {
      slide(tilesOf(grid), () => {
        before ? other.before(el) : other.after(el);
        if (sort) inOrder();
      });
      // The menu took the keyboard's focus and is gone: the tile has it again, at its new place, so the next move
      // starts from it.
      el.focus();
      if (!grid.classList.contains("editing")) save().then(() => invalidateCaps(), fail);
    };
    const pair = [at > 0 && ["← Earlier", "Move earlier", to(run[at - 1], true)], at >= 0 && at < run.length - 1 && ["Later →", "Move later", to(run[at + 1], false)]];
    return pair.some(Boolean) ? { pair, label: "Move" } : null;
  };
  // A folder's tools in a new order (smoke 0.4.17 #14: dragged in its open panel, by a finger too, or moved with
  // Earlier and Later): its tile shows its first four as they are now, and the order is saved at once outside Edit
  // Home, as Home's is; in Edit Home, Done saves it.
  const reordered = (f, els) => {
    if (els.map((el) => el.dataset.id).join() === f.ids.join()) return;
    f.inside.splice(0, f.inside.length, ...els);
    f.ids.splice(0, f.ids.length, ...els.map((el) => el.dataset.id));
    f.el.setTools(f.ids.map((id) => byId.get(id)).filter(Boolean));
    if (!grid.classList.contains("editing")) save().then(() => invalidateCaps(), fail);
  };
  // Earlier and Later in the menu of a tool in a folder: one place among the folder's tools.
  const folderMovesOf = (el, f) => {
    const run = f.inside;
    const at = run.indexOf(el);
    if (at < 0 || run.length < 2) return null;
    const to = (j) => () => {
      const next = [...run];
      next.splice(at, 1);
      next.splice(j, 0, el);
      // The open panel shows them in the new order.
      if (el.parentNode?.classList.contains("folder-grid")) arrange(el.parentNode, next);
      reordered(f, next);
      el.focus();
    };
    const pair = [at > 0 && ["← Earlier", "Move earlier", to(at - 1)], at < run.length - 1 && ["Later →", "Move later", to(at + 1)]];
    return { pair, label: "Move" };
  };
  const addTile = (c, folder) => {
    // Show on Home, a switch in the tool's menu (#389): off, the tool leaves Home as Edit Home's × takes it off; in Edit
    // Home, Done saves.
    // A save that fails puts the tile back at once, out of the hidden tools too, then draws Home again as Hewn has it
    // (another save may have gone meanwhile): the next save keeps what Hewn has.
    const hide = () => {
      hiddenIds.add(c.id);
      t.el.hidden = true;
      hiddenChanged();
      if (grid.classList.contains("editing")) return;
      const again = homeAgain();
      save().then(
        () => (invalidateCaps(), toast(`${c.name} is off Home. You can still find it by searching, and your agents can still find it as normal.`, { undo: unhide })),
        (e) => (hiddenIds.delete(c.id), (t.el.hidden = false), hiddenChanged(), fail(e), again()),
      );
    };
    // Undo on the toast that says so (the owner's smoke pass, 2026-12-19): the tool back in its place. On this drawing
    // of Home, put back and saved as Show on Home took it off (in Edit Home, Done saves); once this drawing has ended
    // (Home drawn again, or left: its `signal`), Hewn shows it again, and Home is drawn anew if the owner is on it when
    // Undo is pressed (on another page, a tool's, nothing is drawn: home() would draw Home over it). A save that fails
    // hides it again and draws Home as Hewn has it, as hide's does.
    const unhide = () => {
      const back = () => toast(`${c.name} is on Home again`);
      const again = location.hash === "" || location.hash === "#/" ? homeAgain() : () => {};
      if (signal.aborted) return api(`/home/icons/${enc(c.id)}`, { method: "PUT", body: { shown: true } }).then(() => (invalidateCaps(), back(), again()));
      hiddenIds.delete(c.id);
      t.el.hidden = false;
      if (sort) inOrder();
      hiddenChanged();
      if (grid.classList.contains("editing")) return back();
      return save().then(
        () => (invalidateCaps(), back()),
        (e) => (hiddenIds.add(c.id), (t.el.hidden = true), hiddenChanged(), fail(e), again()),
      );
    };
    // Renamed in place: in A–Z order it moves to its new place in the alphabet, and a move is saved as a drag is (the
    // stored layout, and with it the tools' order in search and in agents' lists). In Edit Home, Done saves.
    const renamed = (name) => {
      names.set(t.el, name);
      if (!sort) return;
      const was = [...grid.children];
      inOrder();
      if (!grid.classList.contains("editing") && was.some((el, i) => el !== grid.children[i])) save().then(() => invalidateCaps(), fail);
    };
    // In a folder: the folder's tile carries the most urgent of its tools' badges, so it hears of each one's.
    const t = tile(c, { editHome: () => enterEdit(), renamed, ...(folder ? { outOfFolder: () => moveOut(c, folder), badged: () => folder.el?.badge(), moves: () => folderMovesOf(t.el, folder) } : { hide, intoFolder: () => folderLines(c), moves: () => movesOf(t.el) }) });
    tiles.set(c.id, t);
    if (folder) return t;
    names.set(t.el, c.name);
    t.el.hidden = hiddenIds.has(c.id);
    items.push(t.el);
    return t;
  };
  for (const e of homeData.layout) {
    if (e.type === "folder") {
      const members = e.ids.map((id) => byId.get(id)).filter((c) => c && !tiles.has(c.id));
      if (!members.length) continue;
      const f = { key: e.key, name: e.name, ids: members.map((c) => c.id) };
      const inside = members.map((c) => addTile(c, f).el);
      f.inside = inside;
      // Open, in Edit Home too: there a tool in it is dragged, never opened, and past the panel's edge it is on Home.
      const open = () => noMenus(openFolder(f, inside, { editing: () => grid.classList.contains("editing"), out: (el) => takeOut(f, el), byTouch, moved: (els) => reordered(f, els) }));
      f.el = folderTile(f, members, {
        tools: inside,
        open,
        // Short, so it needs no row of glyphs and no submenu (#389, way D).
        items: () => [["Open", open, { icon: "open" }], ["Rename", () => f.el.rename(), { icon: "rename" }], "-", movesOf(f.el), !grid.classList.contains("editing") && ["Edit Home", () => enterEdit(), { icon: "home" }], "--", ["Remove folder", () => removeFolder(f), { danger: true, icon: "remove" }]],
        // Renamed: saved at once, and in A–Z order it moves to its new place. In Edit Home, with the order's choice, as
        // a folder's other changes are (saveEntries).
        renamed: (name) => ((f.name = name), names.set(f.el, name), sort && inOrder(), save(grid.classList.contains("editing")).catch(fail)),
      });
      folders.set(f.key, f);
      names.set(f.el, f.name);
      items.push(f.el);
      continue;
    }
    const c = byId.get(e.id);
    if (!c) continue;
    if (e.type === "icon" && !tiles.has(c.id)) addTile(c);
    if (e.type === "widget") {
      // Its options (the operation's input), when it takes any: set when placed, changeable here.
      const gw = homeData.gallery.find((g) => g.capabilityId === e.id)?.widgets.find((x) => x.name === e.widget);
      const options = Object.keys(gw?.inputSchema?.properties ?? {}).length
        ? () => {
            const again = homeAgain();
            widgetOptionsSheet(w.entry, c, gw).then((saved) => saved && again(), fail);
          }
        : undefined;
      const remove = () => {
        const again = homeAgain();
        w.el.remove();
        widgets.splice(widgets.indexOf(w), 1);
        save().then(again, fail);
      };
      // A size picked in the widget's menu: Edit Home's size tag follows it, and outside Edit Home it is saved at once.
      const resized = () => (w.sized?.(), !grid.classList.contains("editing") && save().catch(fail));
      const hooks = { remove, options, resized, moves: () => movesOf(w.el) };
      // The tile the drawing before had for this widget, as it is: kept, without what Edit Home put on it.
      const kept = prev?.widgets.find((x) => x.entry.key === e.key && x.entry.id === e.id && x.entry.widget === e.widget && JSON.stringify(x.entry.input ?? {}) === JSON.stringify(e.input ?? {}));
      if (kept) {
        kept.want = undefined;
        // An open row of sizes shuts as its tag would shut it, letting go of what it listens to.
        kept.shutSize?.();
        kept.shutSize = undefined;
        for (const extra of kept.el.querySelectorAll(":scope > .edit-x, :scope > .size-tag, :scope > .size-pop, :scope > .resize-grip, :scope > .resize-outline")) extra.remove();
        kept.el.classList.remove("dragging", "tile-lifted");
        for (const k of ["left", "top", "width", "height"]) kept.el.style[k] = "";
        kept.sized = undefined;
        kept.rebind(c, e, hooks);
      }
      const w = kept ?? widgetTile(e, c, hooks);
      widgets.push(w);
      items.push(w.el);
    }
  }
  for (const c of list) if (!tiles.has(c.id)) addTile(c);
  const add = newTile();
  const shownOrder = [...(sort ? azOrder(items, names) : items), add];
  const grid = prev ? arrange(prev.grid, shownOrder) : h("div", { class: "home-grid" }, shownOrder);
  grid.className = `home-grid d-${density}${sort ? " az" : ""}`;
  /** The tiles on Home put in A–Z order, as they stand now. */
  const inOrder = () => {
    for (const el of azOrder([...grid.children].filter((el) => el !== add), names)) grid.insertBefore(el, add);
  };
  const inFolders = new Set([...folders.values()].flatMap((f) => f.ids));
  // A folder's changes are the layout written anew, then Home drawn again: in Edit Home that saves what was changed
  // there so far, the order's choice too, and Edit Home stays open (as + Add widget does).
  // `rename`: the key of a folder just made, whose name is ready to type once Home is drawn again (only if it is).
  const saveEntries = (entries, rename = null) => {
    hand = entries;
    const editing = grid.classList.contains("editing");
    if (rename) holdKeyboard();
    const again = routeAgain({ once: true, draw: () => home({ editing, rename }) });
    return api("/home/layout", { method: "PUT", body: { entries, ...(editing ? { sort, density } : {}) } }).then(again, (e) => (letKeyboardGo(), fail(e)));
  };
  const newKey = () => (crypto.randomUUID ? crypto.randomUUID().replaceAll("-", "") : `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`).slice(0, 12);
  // Into a folder by dragging: a tool let go on a tool makes a folder where that tool stands, that tool first, its name
  // ready to type; let go on a folder, it goes in last.
  const dropInto = (el, target) => {
    const entries = entriesNow();
    const id = el.dataset.id;
    const from = entries.findIndex((e) => e.type === "icon" && e.id === id);
    if (from < 0) return;
    entries.splice(from, 1);
    if (target.dataset.folder) {
      const to = entries.find((e) => e.type === "folder" && e.key === target.dataset.folder);
      if (!to) return;
      to.ids.push(id);
    } else {
      const at = entries.findIndex((e) => e.type === "icon" && e.id === target.dataset.id);
      if (at < 0) return;
      const key = newKey();
      entries[at] = { type: "folder", key, name: "Folder", ids: [target.dataset.id, id] };
      return saveEntries(entries, key);
    }
    return saveEntries(entries);
  };
  // Out of an open folder by dragging: from here on the tool is a tile on Home, right after its folder (which goes
  // from view with its last tool). The layout is written when it lands; `left` keeps what puts it back (a touch that
  // the system took away).
  const left = new Map();
  const takeOut = (f, el) => {
    const id = el.dataset.id;
    const at = f.ids.indexOf(id);
    if (at < 0) return;
    f.ids.splice(at, 1);
    names.set(el, byId.get(id)?.name ?? "");
    grid.insertBefore(el, f.el.nextSibling);
    f.el.hidden = !f.ids.length;
    left.set(el, () => {
      left.delete(el);
      f.ids.splice(at, 0, id);
      names.delete(el);
      el.remove();
      f.el.hidden = false;
    });
  };
  /** A tile came down: one that left its folder on the way has the layout written, and Home drawn again. Says whether it did. */
  const landed = (el) => left.delete(el) && (saveEntries(entriesNow()), true);
  // Into a folder, from the tool's menu: one of the folders there are, or a new one where the tool was, holding it,
  // its name ready to type. Its submenu lists them (#389: no sheet to pick from, the maintainer, 2026-12-19).
  const folderLines = (c) => [...[...folders.values()].map((f) => [f.name, () => moveInto(c, f.key), { icon: "folder" }]), folders.size && "-", ["New folder", () => moveInto(c, NEW_FOLDER), { icon: "folder" }]];
  const moveInto = (c, to) => {
    const entries = entriesNow();
    const at = entries.findIndex((e) => e.type === "icon" && e.id === c.id);
    if (at < 0) return;
    if (to === NEW_FOLDER) {
      const key = newKey();
      entries[at] = { type: "folder", key, name: "Folder", ids: [c.id] };
      return saveEntries(entries, key);
    } else {
      entries.splice(at, 1);
      entries.find((e) => e.type === "folder" && e.key === to)?.ids.push(c.id);
    }
    return saveEntries(entries);
  };
  // Out of its folder: back on Home, right after the folder (in the folder's place when it was the last one in it).
  const moveOut = (c, f) => {
    document.querySelector("dialog.folder[open]")?.close();
    const entries = entriesNow();
    const at = entries.findIndex((e) => e.type === "folder" && e.key === f.key);
    if (at < 0) return;
    entries[at].ids = entries[at].ids.filter((id) => id !== c.id);
    entries.splice(at + 1, 0, { type: "icon", id: c.id });
    return saveEntries(entries);
  };
  // The folder goes, and its tools are back on Home where it was.
  const removeFolder = (f) => {
    const entries = entriesNow();
    const at = entries.findIndex((e) => e.type === "folder" && e.key === f.key);
    if (at < 0) return;
    entries.splice(at, 1, ...f.ids.map((id) => ({ type: "icon", id })));
    return saveEntries(entries);
  };
  // Columns its tiles would fill in one row (a widget spans 2 or 4), so a short Home stays centred. Worked out again
  // when a tile comes, goes, is hidden or changes size (Edit Home's ×, a widget's size), so a widget never spans more
  // columns than the grid has. Only tiles count: what else stands in the grid for a moment doesn't. New's column
  // counts in Edit Home too, where New isn't shown, so a short Home keeps its width, and its tiles their places, when
  // Edit Home opens and closes.
  const columnsOf = (el) => (el === add ? 1 : el.hidden || !el.matches(".tile, .tile-widget") ? 0 : !el.classList.contains("tile-widget") ? 1 : /\bw-(small|strip)\b/.test(el.className) ? 2 : 4);
  const fitColumns = () => grid.style.setProperty("--n", String([...grid.children].reduce((n, el) => n + columnsOf(el), 0)));
  fitColumns();
  // The same changes move tiles, and with them the tooltips of their marks (widgets.js).
  const watchTiles = new MutationObserver((changes) => changes.some((m) => (m.type === "childList" ? m.target === grid : m.target.parentElement === grid)) && (fitColumns(), placeMarkTips()));
  watchTiles.observe(grid, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "hidden"] });
  onLeave(() => watchTiles.disconnect());
  // Nothing moves while a widget's corner is dragged. In A–Z order a tool's place, and a folder's, is its name's:
  // nothing makes room for one, and a tool is picked up only to go into a folder (a folder isn't picked up).
  const movable = (el) => !grid.classList.contains("resizing") && !(sort && el.dataset.folder);
  const makesRoom = (el) => !(sort && names.has(el));
  const into = intoFolder(grid, dropInto);
  const putBack = (el) => left.get(el)?.();
  // A tool dragged onto Hidden, Edit Home's button or its open drawer, is hidden there as its × hides it (the owner's
  // smoke pass, 2026-12-19), by a mouse's drag or a finger's, at the place the drag left it among the tiles (a hidden
  // tool's place counts only for its order). Only a tool: a widget or a folder let go there isn't hidden, and stays where
  // the drag left it, as when let go anywhere off the grid. Whichever it is over is ringed (.drop-hide). `over(el, x, y)`:
  // the one under (x, y), when `el` is a tool.
  const hideDrop = {
    targets: () => [hiddenBtn, drawer].filter((t) => !t.hidden && t.isConnected),
    over: (el, x, y) => {
      if (!el?.matches(".tile[data-id]") || !byId.has(el.dataset.id)) return null;
      return (
        hideDrop.targets().find((t) => {
          const r = t.getBoundingClientRect();
          return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
        }) ?? null
      );
    },
    mark: (on) => [hiddenBtn, drawer].forEach((t) => t.classList.toggle("drop-hide", !!on && t === on)),
    hide: (el) => {
      hiddenIds.add(el.dataset.id);
      el.hidden = true;
      hiddenChanged();
    },
  };
  const draggable = enableReorder(grid, (el) => landed(el) || (!grid.classList.contains("editing") && save().then(() => invalidateCaps(), fail)), { movable, makesRoom, into, putBack, signal });
  const byTouch = enableTouchMove(grid, { movable, makesRoom, into, landed, putBack, hidden: hideDrop, edit: () => enterEdit(), signal });
  // A folder's tools are dragged too, out of its open panel.
  for (const f of folders.values()) f.inside.forEach(draggable);
  // Widgets draw their last view at once, then refresh (now if it's over a minute old, or its tool's data changed since
  // it was drawn), then on their interval while Home is open.
  const timers = widgets.flatMap((w, i) => {
    if (w.entry.missing) return [];
    const stale = w.entry.stale || !w.entry.at || Date.now() - Date.parse(w.entry.at) > 60_000;
    return [stale ? setTimeout(() => w.refresh({ auto: true }), i * 150) : 0, setInterval(() => w.refresh({ auto: true }), Math.max(w.entry.refreshMs ?? 1_800_000, 300_000))];
  });
  onLeave(() => timers.forEach((t) => (clearTimeout(t), clearInterval(t))));

  // F4 Edit Home: tiles wiggle, × hides a tool or removes a widget, a widget's tag shows its size as a shape and opens
  // the row of shapes it comes in, and the grip at its corner is dragged to another.
  const header = topBar("home");
  const main = prev ? prev.main : h("main", { class: "home" }, h("div", { class: "home-inner" }, grid));
  main.className = "home";
  main.style.removeProperty("--drawer");
  const addWidgetBtn = h("button", {}, "+ Add widget");
  const doneBtn = h("button", { class: "primary" }, "Done");
  // The order, as two choices beside + Add widget; the one in use is pressed. A–Z sorts the tools at once; My order
  // puts them back in the owner's own order.
  const orderBtn = (to, text) => h("button", { type: "button", "aria-pressed": String(sort === to), onclick: () => setSort(to) }, text);
  const order = { mine: orderBtn(null, "My order"), az: orderBtn("az", "A–Z") };
  const setSort = (to) => {
    if (to === sort) return;
    // Into A–Z, the order as it stands is the owner's own; back to My order, it is put back, with what changed in A–Z.
    const own = entriesNow();
    hand = own;
    sort = to;
    order.mine.setAttribute("aria-pressed", String(!sort));
    order.az.setAttribute("aria-pressed", String(!!sort));
    grid.classList.toggle("az", !!sort);
    if (sort) return slide(tilesOf(grid), inOrder);
    const byKey = new Map([...grid.querySelectorAll(TILES)].map((el) => [entryKey(el), el]));
    const els = own.map((e) => byKey.get(entryKey(e))).filter(Boolean);
    slide(tilesOf(grid), () => arrange(grid, [...els, ...[...grid.children].filter((el) => !els.includes(el) && el !== add), add]));
  };
  // The drawer of hidden tools (#389; the maintainer, 2026-12-19: "edit home should have a hidden tools drawer"): its
  // button after the order's two choices, with how many are hidden; on glass from Home's bottom, over the grid's
  // lower part, while Home stays editable above it. Its tools in A–Z order, each with a + where the × was, which puts
  // it back on Home: at the end in the owner's own order, in its place in A–Z. No words on how to use it ("it should
  // be intuitive").
  const hiddenCount = h("span", { class: "count" });
  const hiddenBtn = h("button", { type: "button", class: "hidden-btn", "aria-expanded": "false", "aria-controls": "hidden-drawer", onclick: () => (drawer.hidden ? openDrawer() : closeDrawer()) }, menuGlyph("hidden"), h("span", { class: "hidden-word" }, "Hidden"), hiddenCount);
  const drawerCount = h("span", { class: "faint small" });
  const drawerTools = h("div", { class: "hidden-tools" });
  const drawer = h(
    "div",
    { class: "hidden-drawer", id: "hidden-drawer", role: "dialog", "aria-label": "Hidden tools" },
    h("div", { class: "hidden-head" }, h("b", {}, "Hidden from Home"), drawerCount, h("span", { class: "grow" }), h("button", { type: "button", onclick: () => closeDrawer(true) }, "Close")),
    drawerTools,
  );
  drawer.hidden = true;
  const hiddenTools = () => list.filter((c) => hiddenIds.has(c.id) && tiles.has(c.id) && !inFolders.has(c.id)).sort((a, b) => a.name.localeCompare(b.name));
  const showAgain = (c) => {
    const el = tiles.get(c.id).el;
    hiddenIds.delete(c.id);
    // Shown inside the change: the others are read where they stand, without it.
    slide(tilesOf(grid), () => {
      el.hidden = false;
      grid.insertBefore(el, add);
      if (sort) inOrder();
    });
    hiddenChanged();
  };
  // + from the keyboard: the focus goes on to the next tool's + (the one before, at the end), or to Close when none is left.
  const putBackFocused = (c) => {
    const at = hiddenTools().findIndex((t) => t.id === c.id);
    showAgain(c);
    const pluses = [...drawerTools.querySelectorAll(".put-back")];
    (pluses[Math.min(at, pluses.length - 1)] ?? drawer.querySelector(".hidden-head button"))?.focus();
  };
  function hiddenChanged() {
    const shown = hiddenTools();
    hiddenCount.textContent = shown.length ? String(shown.length) : "";
    hiddenCount.hidden = !shown.length;
    drawerCount.textContent = hiddenCount.textContent;
    hiddenBtn.setAttribute("aria-label", shown.length ? `Hidden tools, ${shown.length}` : "Hidden tools, none");
    if (drawer.hidden) return;
    drawerTools.replaceChildren(
      ...(shown.length
        ? shown.map((c) =>
            drawerTool(c),
          )
        : [h("p", { class: "hidden-empty" }, "Nothing hidden")]),
    );
    roomForDrawer();
  }
  // Home's end leaves room for the drawer, so every tile above it can still be reached: measured again whenever the
  // open drawer's height changes (its tools, a resize, a phone turned on its side).
  const roomForDrawer = () => main.style.setProperty("--drawer", `${drawer.offsetHeight}px`);
  const drawerSize = new ResizeObserver(() => !drawer.hidden && roomForDrawer());
  // --drawer is the drawer's offsetHeight, its border box: a change in its border or padding counts too.
  drawerSize.observe(drawer, { box: "border-box" });
  onLeave(() => drawerSize.disconnect());
  // A hidden tool in the drawer: + puts it back; on a desktop it is dragged to its place too. Picked up, its tile is on
  // Home at once, at the end, and the others make room for it as for any tile; let go outside Home, it is hidden still.
  const drawerTool = (c) => {
    const el = h("div", { class: "hidden-tool", draggable: "true" }, appIcon(c, { size: 60 }), h("button", { type: "button", class: "edit-x put-back", "aria-label": `Put ${c.name} back on Home`, onclick: (e) => (e.stopPropagation(), putBackFocused(c)) }, "+"), h("span", { class: "tile-label" }, c.name));
    let end = null;
    el.addEventListener("dragstart", (e) => {
      const t = tiles.get(c.id).el;
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", c.id);
      end = draggable.carry(t);
      grid.insertBefore(t, add);
      t.hidden = false;
    });
    el.addEventListener("dragend", (e) => {
      const t = tiles.get(c.id).el;
      if (!end?.(e.dataTransfer?.dropEffect === "none")) return void (t.hidden = true);
      hiddenIds.delete(c.id);
      if (sort) inOrder();
      hiddenChanged();
    });
    return el;
  };
  const openDrawer = () => {
    drawer.hidden = false;
    hiddenBtn.setAttribute("aria-expanded", "true");
    main.classList.add("drawer-open");
    hiddenChanged();
    (drawerTools.querySelector("button") ?? drawer.querySelector(".hidden-head button")).focus();
  };
  const closeDrawer = (focus = false) => {
    if (drawer.hidden) return;
    drawer.hidden = true;
    hiddenBtn.setAttribute("aria-expanded", "false");
    main.classList.remove("drawer-open");
    if (focus) hiddenBtn.focus();
  };
  // A tap on Home's empty space closes it; one on a tile, its ×, a widget's size or Edit Home's bar doesn't.
  main.addEventListener("click", (e) => !drawer.hidden && !e.target.closest(".tile, .tile-widget, .hidden-drawer, .size-pop") && closeDrawer(), { signal });
  // Spacing: how far apart the tiles stand, three to pick from, the one in use pressed. Home takes it at once; Done saves.
  const spacing = spacingPicker(() => density, (to) => {
    density = to;
    slide(tilesOf(grid), () => {
      for (const [d] of DENSITIES) grid.classList.toggle(`d-${d}`, d === to);
      fitColumns();
    });
    // The tiles moved, and at Spacious a column may have gone: the marks' tooltips are measured where they now stand
    // (the grid's own class isn't one its observer watches).
    placeMarkTips();
  });
  const editBar = bar({ left: [h("div", { class: "glass-bar" }, addWidgetBtn), h("span", { class: "bar-break", "aria-hidden": "true" }), h("div", { class: "glass-bar", role: "group", "aria-label": "Order" }, order.mine, order.az), h("div", { class: "glass-bar" }, hiddenBtn), h("div", { class: "glass-bar spacing-bar" }, spacing)], right: h("div", { class: "glass-bar" }, doneBtn) });
  // On a phone its parts may not fit on one row (a narrow screen, a wider font, larger text): app.css says where they go then.
  editBar.classList.add("edit-bar");
  const controls = [];
  function enterEdit() {
    if (grid.classList.contains("editing")) return;
    grid.classList.add("editing");
    header.replaceWith(editBar);
    // A hidden tool's tile has its × too, for when the drawer puts it back.
    for (const c of list) {
      const t = tiles.get(c.id);
      if (inFolders.has(c.id)) continue;
      const x = h("button", { class: "edit-x", "aria-label": `Hide ${c.name} from Home`, onclick: (e) => (e.stopPropagation(), hiddenIds.add(c.id), (t.el.hidden = true), hiddenChanged()) }, "×");
      t.el.append(x);
      controls.push(x);
    }
    for (const w of widgets) {
      const x = h("button", { class: "edit-x", "aria-label": `Remove ${w.entry.title ?? w.entry.widget}`, onclick: (e) => (e.stopPropagation(), w.el.remove(), widgets.splice(widgets.indexOf(w), 1)) }, "×");
      w.el.append(x);
      controls.push(x);
      controls.push(...sizeControls(grid, w));
    }
    add.hidden = true;
    editBtn.hidden = true;
    hiddenChanged();
  }
  const exitEdit = () => {
    const again = homeAgain();
    save(true).then(again, fail);
  };
  doneBtn.addEventListener("click", exitEdit);
  // No tool's or widget's menu in Edit Home (the owner's smoke pass, 2026-12-19): most of its lines go to another page,
  // which would leave Edit Home and what was changed in it. A right-click there does nothing, on Home and in an open
  // folder; a finger's hold lifts the tile (enableTouchMove). The menu key and Shift+F10 open only the tile's moves,
  // ← Earlier and Later →, which keep Edit Home open: a keyboard's way to move a tile there, as a drag is a pointer's.
  // A folder's menu stays: what it does (open, rename, move, remove) keeps Edit Home open.
  function noMenus(host) {
    const tileOf = (e) => (grid.classList.contains("editing") ? e.target.closest?.(".tile:not([data-folder]), .tile-widget") : null);
    host.addEventListener("contextmenu", (e) => tileOf(e) && (e.preventDefault(), e.stopPropagation()), { capture: true, signal });
    host.addEventListener(
      "keydown",
      (e) => {
        const el = (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) && tileOf(e);
        if (!el) return;
        e.preventDefault();
        e.stopPropagation();
        // In an open folder, its moves in the folder's order.
        const folder = el.parentNode !== grid && [...folders.values()].find((f) => f.inside?.includes(el));
        const moves = el.parentNode === grid ? movesOf(el) : folder && folderMovesOf(el, folder);
        if (moves) menuFrom(el, [moves]);
      },
      { capture: true, signal },
    );
  }
  // A mouse's drag onto Hidden (hideDrop). The page takes a dragged tile anywhere (tileDragged); here it is hidden.
  for (const t of [hiddenBtn, drawer]) {
    t.addEventListener("dragover", (e) => {
      const el = draggable.dragged();
      if (!hideDrop.over(el, e.clientX, e.clientY)) return hideDrop.mark(null);
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      // Over Hidden a hold on a tile's middle is let go, as a finger's is: the tool isn't also put into a folder at dragend.
      into.clear();
      hideDrop.mark(t);
    }, { signal });
    t.addEventListener("dragleave", (e) => !t.contains(e.relatedTarget) && hideDrop.mark(null), { signal });
    t.addEventListener("drop", (e) => {
      const el = draggable.dragged();
      hideDrop.mark(null);
      if (!hideDrop.over(el, e.clientX, e.clientY)) return;
      e.preventDefault();
      into.clear();
      hideDrop.hide(el);
    }, { signal });
  }
  addWidgetBtn.addEventListener("click", () => {
    // The sheet opens once the layout is saved, only while Home is still shown.
    const open = routeAgain({ once: true, draw: () => addWidgetSheet({ onAdded: () => home({ editing: true }) }) });
    save(true).then(open, fail);
  });
  // Taps don't open anything while editing, but a folder: its tools are dragged out of its open panel. A tap on the
  // grid's own empty space, between tiles, closes the drawer, as one on Home's empty space around it does. Edit Home's
  // own controls on a tile get their taps; a widget with one size has a tag that is no control (a shape, not a button),
  // and a tap on it is a tap on the widget: it opens nothing (smoke round 1 of 0.4.17).
  grid.addEventListener(
    "click",
    (e) => {
      if (!grid.classList.contains("editing")) return;
      if (e.target === grid) return closeDrawer();
      if (!e.target.closest(".edit-x, button.size-tag, .size-pop, .tile[data-folder]")) (e.stopPropagation(), e.preventDefault());
    },
    { capture: true, signal },
  );
  // Home's own menu, on its empty space: a right-click there, or a finger held there (Safari on an iPhone sends no
  // contextmenu for a long press, and selected text instead: smoke round 3 of 0.4.17). None in Edit Home.
  const homeMenu = (x, y) => !grid.classList.contains("editing") && openMenu([["Edit Home", enterEdit]], x, y);
  grid.addEventListener("contextmenu", (e) => {
    if (e.target.closest(".tile, .tile-widget") || grid.classList.contains("editing")) return;
    e.preventDefault();
    homeMenu(e.clientX, e.clientY);
  }, { signal });
  noMenus(grid);
  const emptySpace = (t) => t === main || t === grid || t.classList?.contains("home-inner");
  main.addEventListener("contextmenu", (e) => {
    if (!emptySpace(e.target) || e.target === grid) return;
    e.preventDefault();
    homeMenu(e.clientX, e.clientY);
  }, { signal });
  // A finger held still there for the moment a tile's menu takes (kit.js, withContextMenu); one that moves scrolls Home.
  // Until it lifts nothing on the page is selected: Safari starts a selection on the words nearest to it.
  let holdTimer;
  let holding = false;
  main.addEventListener("pointerdown", (e) => {
    clearTimeout(holdTimer);
    holding = e.pointerType !== "mouse" && emptySpace(e.target) && !grid.classList.contains("editing");
    if (holding) holdTimer = setTimeout(() => homeMenu(e.clientX, e.clientY), 550);
  }, { signal });
  main.addEventListener("pointermove", () => clearTimeout(holdTimer), { signal });
  for (const ev of ["pointerup", "pointercancel"]) document.addEventListener(ev, () => (clearTimeout(holdTimer), (holding = false)), { capture: true, signal });
  document.addEventListener("selectstart", (e) => holding && e.preventDefault(), { capture: true, signal });
  // The way in that shows (#269): Hewn's edit glyph, faint in the window's bottom right corner, at full strength
  // under the pointer or the keyboard's focus, where its tooltip names it and its key. Gone while Edit Home is open:
  // Done is the way out.
  const editBtn = h("button", { type: "button", class: "home-edit", "aria-label": "Edit Home", onclick: () => enterEdit() }, editGlyph());
  const editTip = tipFor(editBtn, "home-edit-tip", "Edit Home · E");
  onKey("e", enterEdit);
  // Esc closes the drawer first, then Edit Home.
  onKey("Escape", () => (!drawer.hidden ? closeDrawer(true) : grid.classList.contains("editing") && exitEdit()));
  // Beside Home's box, not in it: that box is a container, and the button is pinned to the window.
  // Drawn again in place: what is around Home's box changes, and the box stays where it is in the page.
  (prev ? viewKeeping : view)(header, sandboxNotice(), main, editBtn, editTip, drawer);
  drawn = { main, grid, widgets, stop: () => drawing.abort() };
  // A folder just made: its name ready to type.
  if (rename && folders.has(rename)) folders.get(rename).el.rename();
  if (rename) letKeyboardGo();
  if (editing) enterEdit();

  // Home asks what changed since it last asked (Hewn's one number, core platform/changes.ts): a page's own refresh, so
  // it waits while the tab is hidden and never counts as activity, and it reads no rows. A tool's data changed: its
  // widgets redraw, unless they show that change already (`seen`). The tool list changed: building tiles fill in live,
  // and the grid is rebuilt when a build starts or finishes. A question that fails waits for the next tick.
  const signature = (cs) => cs.map((c) => `${c.id}:${!!c.building}:${c.ready}:${c.lastBuild?.status}:${c.held}:${c.requests}`).join("|");
  let last = signature(list);
  let since = homeData.changes ?? "";
  let listChanged = false;
  // A change Home shows, seen while Home was busy (Edit Home, a rename, a menu): rebuilt once it isn't, asking no more meanwhile.
  let rebuild = false;
  // While a tool builds, its tile fills in from the list on every tick, as before: what it shows (the icon the builder
  // drew, say) can change between two of the build's steps, which are all the list's number follows.
  let building = list.some((c) => c.building);
  // An open folder counts: its panel's tiles belong to this drawing, so a tool dragged out of it lands in this grid.
  // A tile on its way counts too: what ends its drag goes with this drawing.
  const busy = () => grid.querySelector("input.rename") || document.querySelector(".menu.context, dialog.folder[open]") || grid.classList.contains("editing") || tileDragged || grid.querySelector(".tile-lifted");
  // An answer that lands once the owner has gone on stops there (`here`): the page they went to keeps Home on screen
  // while it loads, so the grid being in the page says nothing, and a rebuild then drew Home over that page.
  const asking = () => here() && document.body.contains(grid);
  const ask = async () => {
    if (!asking()) return;
    const changed = await api(`/home/changes?since=${enc(since)}`, { refresh: true }).catch(() => null);
    if (!asking()) return;
    if (changed) {
      since = changed.at;
      listChanged ||= changed.list;
      for (const w of widgets) {
        // Hewn started again since: every widget redraws once.
        if (!changed.tools) (w.want = 0), (w.entry.seen = -1);
        else if (changed.tools[w.entry.id] > (w.want ?? -1)) w.want = changed.tools[w.entry.id];
      }
    }
    for (const w of widgets) if (!w.entry.missing && w.want > (w.entry.seen ?? -1)) w.refresh({ auto: true, upTo: w.want });
    // An answer that was on its way when Home stopped asking: the rebuild waits for Refresh, as everything else does.
    if (rebuild && !busy() && !refreshesHeld()) return home({ auto: true });
    if (listChanged || (building && !rebuild)) {
      const next = await caps(true, { poll: true }).then(onHome, () => null);
      if (!asking()) return;
      if (next) {
        listChanged = false;
        building = next.some((c) => c.building);
        for (const c of next) if (c.building) tiles.get(c.id)?.update(c);
        if (signature(next) !== last) {
          if (!busy() && !refreshesHeld()) return home({ auto: true });
          rebuild = true;
        }
      }
    }
    timer = setTimeout(ask, CHANGES_POLL);
  };
  let timer = setTimeout(ask, CHANGES_POLL);
  onLeave(() => clearTimeout(timer));
  // Arriving on Home is input too (a tool's screen is a frame of its own, whose input the page never hears of).
  if (!auto) touch();
  untouched();
}

/**
 * An untouched Home stops asking: after the owner's time (Settings › General › Home keeps updating; hosted, always
 * 10 minutes) with no pointer, key, touch or scroll in the tab, the page's own requests are held (the question, the
 * widgets' timers, the Inbox's) and a toast offers "Tap to refresh" ("Click" with a mouse), which lets them go: the question catches up on what
 * changed meanwhile. Leaving Home lets them go too, and so does anything the owner asks of Hewn (kit's api). A hidden
 * tab asks nothing anyway, and coming back to it counts as a touch: it catches up as it shows.
 */
function untouched() {
  const ms = (settings?.homeIdleMinutes ?? 0) * 60_000;
  if (!ms) return;
  let note = null;
  const check = setInterval(() => {
    if (note || document.hidden || Date.now() - touchedAt < ms) return;
    // Let go by Refresh, or by the owner's own request (a dialog opened from Home): the toast goes either way.
    holdRefreshes(() => (note?.remove(), (note = null), touch()));
    const tap = matchMedia("(hover: none)").matches ? "Tap" : "Click";
    note = toast(h("button", { class: "link", onclick: resumeRefreshes }, `${tap} to refresh`), { dot: false, ms: Infinity });
  }, 5000);
  onLeave(() => (clearInterval(check), note?.remove(), resumeRefreshes()));
}
/** The last input in this tab (a pointer, a key, a touch or a scroll), or the last time it was shown again. */
let touchedAt = Date.now();
const touch = () => (touchedAt = Date.now());
for (const kind of ["pointerdown", "pointermove", "keydown", "touchstart", "wheel", "scroll"]) document.addEventListener(kind, touch, { capture: true, passive: true });
document.addEventListener("visibilitychange", () => !document.hidden && touch());

/**
 * The drawing of Home on screen: its box, its grid and its widgets' tiles, which the next drawing keeps (see home()),
 * and `stop()`, which ends what it listens to.
 */
let drawn = null;
/** Home is drawing itself again: the drawing before keeps listening until the new one takes its grid over. */
let redrawingHome = false;

/** How often an open Home asks what changed: a tool's data (its widgets redraw), a build's step (its tile fills in), a new tool. */
const CHANGES_POLL = 3000;

/** Home label for a building tile: real milestones only (there's no honest % while code is written). */
const buildingLabel = (b) => (b.step === "tests" && b.tests ? `Testing ${b.tests.passed}/${b.tests.total}` : b.step === "auth" ? "Needs you" : b.step === "waiting" ? "Waiting" : b.step === "critique" ? "Reviewing…" : b.step === "craft" ? "Polishing…" : "Building…");

/** Home's layout as it stands in the grid: icons (hidden ones too) and widgets in DOM order. */
const layoutOf = (grid, widgets, hiddenIds) =>
  [...grid.querySelectorAll(TILES)].flatMap((el) => {
    if (el.dataset.folder) return [{ type: "folder", key: el.homeFolder.key, name: el.homeFolder.name, ids: [...el.homeFolder.ids] }];
    if (el.dataset.id) return [{ type: "icon", id: el.dataset.id, ...(hiddenIds.has(el.dataset.id) ? { hidden: true } : {}) }];
    const w = widgets.find((x) => x.el === el);
    return w ? [storedEntry(w.entry)] : [];
  });
/** A Home entry as the layout stores it (without the view and other fields the server adds). */
const storedEntry = (e) => (e.type === "folder" ? { type: "folder", key: e.key, name: e.name, ids: [...e.ids] } : e.type === "icon" ? { type: "icon", id: e.id, ...(e.hidden ? { hidden: true } : {}) } : { type: "widget", key: e.key, id: e.id, widget: e.widget, size: e.size, ...(e.input ? { input: e.input } : {}) });
/** Home's tiles in the grid now, New's too: what slides when tiles move. */
const tilesOf = (grid) => [...grid.children].filter((el) => !el.hidden && el.matches(".tile, .tile-widget"));
/** A layout entry's key, or the key of the tile that stands for one: a tool, a folder, a widget. */
const entryKey = (x) => (x instanceof Element ? (x.dataset.folder ? `f:${x.dataset.folder}` : x.dataset.id ? `i:${x.dataset.id}` : `w:${x.dataset.key}`) : x.type === "folder" ? `f:${x.key}` : x.type === "icon" ? `i:${x.id}` : `w:${x.key}`);

/**
 * With A–Z on, the layout in the owner's own order (smoke 0.4.17 #9): `now`, Home as it stands (A–Z), put into `hand`,
 * the owner's order before. Tools and folders keep their places in it; a folder made since takes the place of the
 * first of its tools that had one, a tool out of its folder comes right after the folder, and one new to it comes at
 * the end. Each widget keeps its place among the tiles shown, as A–Z keeps it (azOrder), so the layout shows as `now`
 * in A–Z, and as the owner left it in My order.
 */
function handOf(now, hand) {
  const rank = new Map(hand.map((e, i) => [entryKey(e), i]));
  const folderOf = new Map(hand.flatMap((e, i) => (e.type === "folder" ? e.ids.map((id) => [id, i]) : [])));
  const rankOf = (e, i) => {
    const r = rank.get(entryKey(e));
    if (r !== undefined) return r;
    if (e.type === "folder") {
      const had = e.ids.map((id) => rank.get(`i:${id}`) ?? folderOf.get(id)).filter((x) => x !== undefined);
      if (had.length) return Math.min(...had);
    }
    if (e.type === "icon" && folderOf.has(e.id)) return folderOf.get(e.id) + 0.5;
    return hand.length + i;
  };
  const shown = (e) => !(e.type === "icon" && e.hidden);
  const others = now
    .map((e, i) => [e, rankOf(e, i), i])
    .filter(([e]) => e.type !== "widget")
    .sort((a, b) => a[1] - b[1] || a[2] - b[2])
    .map(([e]) => e);
  // Each widget's place among the tiles shown.
  const placed = [];
  let n = 0;
  for (const e of now) {
    if (e.type === "widget") placed.push([e, n]);
    if (shown(e)) n++;
  }
  const out = [];
  let next = 0;
  n = 0;
  const widgetsDue = () => {
    while (next < placed.length && placed[next][1] <= n) out.push(placed[next++][0]), n++;
  };
  for (const e of others) {
    widgetsDue();
    out.push(e);
    if (shown(e)) n++;
  }
  widgetsDue();
  while (next < placed.length) out.push(placed[next++][0]);
  return out;
}

/**
 * A–Z (#270): Home's tiles with the tools in alphabetical order and every widget where it was, by its number in the
 * run of tiles shown (the third tile stays the third), so a new tool lands in its place in the alphabet and the tools
 * after it move one place on, past the widgets. Tools hidden from Home follow, unseen, in the order they had: the next
 * save stores them there, so with A–Z on they come after the tools shown in search and in agents' lists too. `names`:
 * each tool's tile → its name.
 */
function azOrder(els, names) {
  const shown = els.filter((el) => !el.hidden);
  const tools = shown.filter((el) => names.has(el)).sort((a, b) => names.get(a).localeCompare(names.get(b), undefined, { sensitivity: "base", numeric: true }));
  let next = 0;
  return [...shown.map((el) => (names.has(el) ? tools[next++] : el)), ...els.filter((el) => el.hidden)];
}

/** How long a dragged tool rests over the middle of a tool or a folder before that takes hold of it, and how far in from each side of the icon's box that middle starts (a share of the box). */
const INTO_MS = 250;
const INTO_INSET = 0.26;

/**
 * Into a folder by dragging (#271), for a mouse's drag and a finger's alike. A tool held over the middle of another
 * tool, or of a folder, for a quarter of a second takes hold: that tile shows as the folder it will be (a tool's icon
 * becomes a folder's glass tile holding the tool small; a folder grows a little), ringed, and letting go there makes
 * the folder or fills it. Leaving the middle takes the look back. Over a tile's edge, or between tiles, the others
 * make room as ever. `drop(el, target)`: what letting go on a tile that has taken hold does.
 */
function intoFolder(grid, drop) {
  let over = null; // the tile the dragged tool is over the middle of
  let timer = 0;
  let taken = null; // the tile that has taken hold, and what takes its look back: { el, undo }
  const clear = () => {
    clearTimeout(timer);
    over = null;
    taken?.undo();
    taken = null;
  };
  const take = (el) => {
    el.classList.add("drop-into");
    if (el.dataset.folder) {
      el.classList.add("is-folder");
      return { el, undo: () => el.classList.remove("drop-into", "is-folder") };
    }
    // A tool: its icon as the folder it would be, holding the tool small.
    const slot = el.querySelector(".tile-icon");
    const was = [...slot.childNodes];
    const mini = slot.querySelector(".app-icon").cloneNode(true);
    mini.style.removeProperty("--size"); // the folder's tile sizes its tools
    for (const extra of mini.querySelectorAll(".badge, .more")) extra.remove();
    const shown = h("span", { class: "app-icon folder-tile", style: { "--size": "60px" }, "aria-hidden": "true" }, mini);
    slot.replaceChildren(shown);
    // Redrawn meanwhile (its build ended, say): the tile has its own icon again already.
    return { el, undo: () => (el.classList.remove("drop-into"), shown.parentNode === slot && slot.replaceChildren(...was)) };
  };
  const middle = (el, x, y) => {
    const r = el.querySelector(".tile-icon > .app-icon")?.getBoundingClientRect();
    if (!r) return false;
    const dx = r.width * INTO_INSET;
    const dy = r.height * INTO_INSET;
    return x >= r.left + dx && x <= r.right - dx && y >= r.top + dy && y <= r.bottom - dy;
  };
  return {
    /** The dragged tile is at x, y over `target` (a tile, or nothing). True while it is over a middle: nothing makes room then. */
    at(dragged, target, x, y) {
      const can = dragged.matches(".tile[data-id]") && target && target !== dragged && !target.hidden && target.parentNode === grid && target.matches(".tile[data-id], .tile[data-folder]") && middle(target, x, y);
      if (!can) return clear(), false;
      if (over === target) return true;
      clear();
      over = target;
      timer = setTimeout(() => (taken = take(target)), INTO_MS);
      return true;
    },
    clear,
    /** Letting go: on a tile that has taken hold, the tool goes into it. Says whether it did. */
    end(dragged) {
      const target = taken?.el;
      clear();
      if (!target) return false;
      drop(dragged, target);
      return true;
    },
  };
}

/**
 * While a tile of Home's is dragged, the whole page takes it: let go anywhere, the drag ends as a move, so a drag that
 * ends as "none" is one called off (Esc, or let go outside the window). Nothing else on the page is dropped onto then.
 */
let tileDragged = false;
// A tile carried from Edit Home's drawer lands on the grid only: let go anywhere else, the drag is called off.
let carriedOnto = null;
for (const kind of ["dragenter", "dragover", "drop"]) document.addEventListener(kind, (e) => tileDragged && (!carriedOnto || carriedOnto.contains(e.target)) && e.preventDefault());

/**
 * Drag icons and widgets to reorder Home (desktop). The layout is saved as an owner preference: `save(el)`, once a
 * dragged tile came down somewhere new. `movable(el)`: whether that tile may be dragged now. `makesRoom(el)`: whether
 * the others make room for it (in A–Z order a tool is dragged only into a folder). `into`: the way into a folder
 * (intoFolder). `putBack(el)`: a drag was called off (Esc), and the tile is back where it stood; one that had left its
 * folder is in it again. Returns what makes a tile that isn't in the grid (a tool in a folder) one to drag, and its
 * `carry(el)`: a drag that began elsewhere (a hidden tool in Edit Home's drawer) is the grid's tile `el`'s from then on.
 */
function enableReorder(grid, save, { movable = () => true, makesRoom = () => true, into, putBack, signal } = {}) {
  let dragged = null;
  // Where the dragged tile stood when the drag began: where it goes back to when the drag is called off.
  let stood = null;
  // A widget on its way (smoke 0.4.17 #12): the browser's picture of a drag leaves out its glass, so its drawing came
  // loose from its frame. So a widget isn't pictured: the tile itself lifts and follows the pointer, whole, as a
  // finger's does, and a gap marks where it lands. It stays in its place among the tiles until it lands (a frame that
  // moves in the page loads anew). { el, dx, dy, x, y, gap, probe }
  let lift = null;
  const order = () => [...grid.querySelectorAll(TILES)].map((t) => t.dataset.id ?? t.dataset.key ?? t.dataset.folder).join();
  // The order a drag began from: what it is compared with when it ends. Read at each drag's start, since a menu's
  // move or a rename in A–Z order changes and saves the order between drags.
  let before = order();
  const placeLift = () => {
    const o = lift.probe.getBoundingClientRect();
    lift.el.style.left = `${lift.x - lift.dx - o.left}px`;
    lift.el.style.top = `${lift.y - lift.dy - o.top}px`;
  };
  // Lifted a frame after the drag began: a drag source that changes its box as the drag starts is called off.
  const raise = (el) => {
    if (lift?.el !== el || lift.gap || !el.isConnected) return;
    // Its layout box, not its drawn one: Edit Home's wiggle turns it, which makes getBoundingClientRect's larger.
    const r = { width: el.offsetWidth, height: el.offsetHeight };
    const span = getComputedStyle(el);
    // The gap is the widget's box, where the widget stands in its cells (at Between and Spacious they are wider).
    lift.gap = h("div", { class: "tile-gap", "aria-hidden": "true", style: { "grid-column-start": span.gridColumnStart, "grid-column-end": span.gridColumnEnd, "grid-row-start": span.gridRowStart, "grid-row-end": span.gridRowEnd, width: `${r.width}px`, height: `${r.height}px`, "justify-self": span.justifySelf, "align-self": span.alignSelf } });
    lift.probe = h("i", { "aria-hidden": "true", style: { position: "fixed", left: "0", top: "0", width: "0", height: "0", outline: "none", "pointer-events": "none" } });
    el.before(lift.gap);
    grid.append(lift.probe);
    Object.assign(el.style, { width: `${r.width}px`, height: `${r.height}px` });
    el.classList.add("tile-lifted");
    placeLift();
  };
  const lower = () => {
    if (!lift) return null;
    const { el, gap, probe } = lift;
    lift = null;
    el.classList.remove("tile-lifted");
    for (const k of ["left", "top", "width", "height"]) el.style[k] = "";
    probe?.remove();
    return gap;
  };
  // The pointer, wherever it is on the page: the lifted widget follows it.
  document.addEventListener("dragover", (e) => lift && ((lift.x = e.clientX), (lift.y = e.clientY), lift.probe && placeLift()), { signal });
  const draggable = (el) => {
    el.draggable = true;
    el.addEventListener(
      "dragstart",
      (e) => {
        if (!movable(el)) return e.preventDefault();
        dragged = el;
        tileDragged = true;
        stood = [el.parentNode, el.nextSibling];
        before = order();
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", el.dataset.id ?? el.dataset.key ?? el.dataset.folder);
        if (el.matches(".tile-widget") && el.parentNode === grid) {
          const r = el.getBoundingClientRect();
          e.dataTransfer.setDragImage(NO_PICTURE, 0, 0);
          lift = { el, dx: e.clientX - r.left, dy: e.clientY - r.top, x: e.clientX, y: e.clientY, gap: null, probe: null };
          requestAnimationFrame(() => raise(el));
        } else el.classList.add("dragging");
      },
      { signal },
    );
    el.addEventListener(
      "dragend",
      async (e) => {
        el.classList.remove("dragging");
        dragged = null;
        tileDragged = false;
        const gap = lower();
        const calledOff = e.dataTransfer?.dropEffect === "none";
        // A widget lands where its gap is; called off, it never left its place.
        if (gap) {
          if (!calledOff && gap.parentNode === grid) moveTile(el, gap);
          gap.remove();
          if (calledOff) return;
        } else if (calledOff) {
          // Called off (Esc, or let go outside the window): nothing changes. No tile keeps its hold, one that left its
          // folder is in it again, and the tile is back in its place (the others made room only around it).
          into?.clear();
          putBack?.(el);
          const [parent, next] = stood;
          parent.insertBefore(el, next?.parentNode === parent ? next : null);
          return;
        }
        // Let go on a tile that has taken hold: into that folder, and nothing else moved.
        if (into?.end(el)) return;
        if (order() === before) return;
        save(el);
      },
      { signal },
    );
  };
  for (const el of grid.querySelectorAll(TILES)) draggable(el);
  // The tile being dragged by a mouse now, if one of Home's is; not one carried from Edit Home's drawer (it is hidden already).
  draggable.dragged = () => (carriedOnto ? null : dragged);
  // Carried from elsewhere: the others make room for `el` as for any tile. What it returns ends the drag; called off,
  // `el` is back where it stood. Says whether it stays where it came down.
  // Let go on a tile that has taken hold, it goes into that folder; let go off the grid, the drag is called off.
  draggable.carry = (el) => {
    dragged = el;
    tileDragged = true;
    carriedOnto = grid;
    const [parent, next] = [el.parentNode, el.nextSibling];
    el.classList.add("dragging");
    return (calledOff) => {
      el.classList.remove("dragging");
      dragged = null;
      tileDragged = false;
      carriedOnto = null;
      if (!calledOff && into?.end(el)) return true;
      into?.clear();
      if (calledOff) parent.insertBefore(el, next?.parentNode === parent ? next : null);
      return !calledOff;
    };
  };
  const overOf = (e) => {
    const el = e.target.closest?.(TILES);
    return el && el.parentNode === grid ? el : null;
  };
  // Entering a tile, or the space between tiles, says where the dragged one is as well as moving over it does (a
  // browser sends no dragover with the event that enters).
  grid.addEventListener("dragenter", (e) => dragged && into?.at(dragged, overOf(e), e.clientX, e.clientY), { signal });
  grid.addEventListener(
    "dragover",
    (e) => {
      if (!dragged) return;
      const over = overOf(e);
      // Over the middle of a tool or a folder nothing makes room: held there, a tool goes into it.
      if (into?.at(dragged, over, e.clientX, e.clientY)) return e.preventDefault();
      if (!over || over === dragged || !makesRoom(dragged)) return;
      e.preventDefault();
      // A tile on its way to its place is passed by: under the pointer it would make room back and forth.
      if (sliding(over)) return;
      const r = over.getBoundingClientRect();
      const ref = e.clientX < r.left + r.width / 2 ? over : over.nextSibling;
      // A lifted widget: its gap makes the room.
      if (lift?.el === dragged) return void (lift.gap && ref !== lift.gap && ref !== lift.gap.nextSibling && slide(tilesOf(grid), () => grid.insertBefore(lift.gap, ref)));
      if (ref !== dragged && ref !== dragged.nextSibling) slide(tilesOf(grid), () => grid.insertBefore(dragged, ref));
    },
    { signal },
  );
  // Out of the grid: no tile has hold. By where the pointer is: a browser's relatedTarget isn't always there.
  grid.addEventListener(
    "dragleave",
    (e) => {
      const r = grid.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX >= r.right || e.clientY < r.top || e.clientY >= r.bottom) into?.clear();
    },
    { signal },
  );
  return draggable;
}

/** A drag's picture of nothing: a lifted widget is its own picture. */
const NO_PICTURE = Object.assign(new Image(1, 1), { src: "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", alt: "" });

/**
 * A tile lands where `gap` stands among its siblings. A tile that holds a frame loads anew if it leaves the page for a
 * moment, so where the browser can't move it and keep its state (moveTo), the tiles between it and the gap move past it
 * instead, when none of them holds a frame.
 */
function moveTile(el, gap) {
  const parent = gap.parentNode;
  if (el.parentNode !== parent || parent.moveBefore || !el.querySelector("iframe")) return moveTo(parent, el, gap);
  const sibs = [...parent.children];
  const [a, b] = [sibs.indexOf(el), sibs.indexOf(gap)];
  const between = a < b ? sibs.slice(a + 1, b) : sibs.slice(b + 1, a);
  if (between.some((x) => x.querySelector("iframe"))) return parent.insertBefore(el, gap);
  if (a < b) for (const x of between) el.before(x);
  else for (const x of between.reverse()) el.after(x);
}

/**
 * Hewn's edit glyph, from the one table of Hewn's glyphs. It stands on no tile, at 19 px: 4.75 units, so a square's
 * step is 4 px, a square 3 px, and 1 px is left between two (the design system's page, on glyphs).
 */
const editGlyph = () => svg("svg", { viewBox: "0 0 4.75 4.75", "aria-hidden": "true" }, rowCells(PALETTE_GLYPHS.edit).map(({ x, y }) => svg("rect", { x, y, width: 0.75, height: 0.75 })));

/** Edit Home's spacings, roomiest first: each one's value (saved with the layout, a class on the grid) and its word. */
const DENSITIES = [
  ["spacious", "Spacious"],
  ["between", "Between"],
  ["compact", "Compact"],
];
/** A spacing as Hewn's 5×5 glyph (kit.js's MENU_GLYPHS): its squares further apart the more room there is. */
const densityGlyph = (d) => menuGlyph(d);

/**
 * Edit Home's Spacing: a button with the spacing in use as its glyph, which opens a row of the three under it. A press
 * there gives Home that spacing at once (`set`), and the row stays open, to try another; a press outside, Esc or Tab
 * past it shuts it. `get()`: the spacing in use.
 */
function spacingPicker(get, set) {
  const wordOf = (d) => DENSITIES.find(([x]) => x === d)?.[1] ?? d;
  const glyph = h("span", { class: "spacing-glyph" });
  const btn = h("button", { type: "button", class: "spacing-btn", "aria-expanded": "false" }, glyph, h("span", { class: "spacing-word" }, "Spacing"));
  const show = () => {
    put(glyph, densityGlyph(get()));
    btn.setAttribute("aria-label", `Spacing: ${wordOf(get())}`);
  };
  show();
  // The row stands under the button's bar, outside it: a bar's glass blurs what is behind it, and one inside another
  // would blur the outer bar only. It is placed in the bar's row of parts (`host`), which has no glass of its own.
  const wrap = () => btn.parentElement;
  const host = () => btn.closest(".topbar-left") ?? wrap();
  const inside = (el) => wrap()?.contains(el) || pop?.contains(el);
  let pop = null;
  const shut = () => {
    pop?.remove();
    pop = null;
    btn.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", outside, true);
    removeEventListener("resize", place);
  };
  const outside = (e) => !inside(e.target) && shut();
  // Under the button's bar, inside the window, the margin a window's edge keeps (--s3): a phone's bar has Spacing near
  // its right edge. Placed again when the window changes size: the bar moves, and may wrap.
  const place = () => {
    // Gone with Edit Home's bar (Done, or Home drawn again): nothing to place.
    if (!pop?.isConnected || !btn.isConnected) return void removeEventListener("resize", place);
    const [bar, box] = [wrap().getBoundingClientRect(), host().getBoundingClientRect()];
    pop.style.translate = "";
    pop.style.left = `${bar.left - box.left - 4}px`;
    pop.style.top = `${bar.bottom - box.top + 10}px`;
    const edge = parseFloat(getComputedStyle(pop).getPropertyValue("--s3")) || 0;
    const r = pop.getBoundingClientRect();
    const past = Math.max(0, r.right - (document.documentElement.clientWidth - edge));
    if (past) pop.style.translate = `${-Math.min(past, r.left - edge)}px 0`;
  };
  const tabbed = (e) => e.key === "Tab" && setTimeout(() => pop && !inside(document.activeElement) && shut());
  btn.addEventListener("keydown", tabbed);
  // Esc on the button, with the row open (Shift+Tab back from it), shuts the row, not Edit Home.
  btn.addEventListener("keydown", (e) => e.key === "Escape" && pop && (e.stopPropagation(), shut()));
  btn.addEventListener("click", () => {
    if (pop) return shut();
    const choices = DENSITIES.map(([d, word]) =>
      h("button", { type: "button", "aria-pressed": String(d === get()), onclick: () => (set(d), show(), choices.forEach((b, i) => b.setAttribute("aria-pressed", String(DENSITIES[i][0] === d)))) }, densityGlyph(d), word),
    );
    pop = h("div", { class: "glass-bar spacing-pop", role: "group", "aria-label": "Spacing" }, choices);
    pop.addEventListener("keydown", (e) => e.key === "Escape" && (e.stopPropagation(), shut(), btn.focus()));
    pop.addEventListener("keydown", tabbed);
    host().append(pop);
    place();
    addEventListener("resize", place);
    btn.setAttribute("aria-expanded", "true");
    pop.querySelector('[aria-pressed="true"]')?.focus();
    document.addEventListener("pointerdown", outside, true);
  });
  return btn;
}

let sizePops = 0;
/**
 * A widget's size in Edit Home (#269): its tag shows the size as its shape, and a tap on it opens the row of shapes
 * the widget comes in; the grip at its bottom right corner is dragged, an outline snapping to those shapes, and
 * letting go sets the size. A widget with one size has neither row nor grip. Returns what Edit Home added.
 */
function sizeControls(grid, w) {
  const sizes = w.entry.sizes ?? [];
  const many = sizes.length > 1;
  const tag = many ? h("button", { type: "button", class: "size-tag", "aria-expanded": "false" }) : h("span", { class: "size-tag", role: "img" });
  const show = () => {
    put(tag, sizeShape(w.entry.size));
    tag.setAttribute("aria-label", `Size: ${sizeWords(w.entry.size)}`);
  };
  show();
  w.el.append(tag);
  if (!many) return [tag];
  w.sized = show;
  // What the tag opens is a row of buttons to press, not a menu: the tag says whether it is open, and names the row
  // while it is.
  const popId = `size-pop-${++sizePops}`;
  let pop = null;
  const shut = () => {
    pop?.remove();
    pop = null;
    tag.setAttribute("aria-expanded", "false");
    tag.removeAttribute("aria-controls");
    document.removeEventListener("pointerdown", outside, true);
  };
  w.shutSize = shut;
  const outside = (e) => !e.target.closest?.(".size-pop") && e.target !== tag && !tag.contains(e.target) && shut();
  // Tab takes the focus on: once it is in neither the row nor its tag, the row shuts. Read after the key has moved
  // the focus, since past the page's last control no next one is named.
  const tabbed = (e) => e.key === "Tab" && setTimeout(() => pop && document.activeElement !== tag && !pop.contains(document.activeElement) && shut());
  tag.addEventListener("keydown", tabbed);
  const set = (size) => {
    w.resize(size);
    show();
  };
  tag.addEventListener("click", (e) => {
    e.stopPropagation();
    if (pop) return shut();
    pop = h("div", { class: "size-pop", id: popId }, sizeShapes(sizes, w.entry.size, (s) => (s !== w.entry.size && set(s), shut(), tag.focus()), { bar: true }));
    // Esc shuts the row, not Edit Home.
    pop.addEventListener("keydown", (ev) => ev.key === "Escape" && (ev.stopPropagation(), shut(), tag.focus()));
    pop.addEventListener("keydown", tabbed);
    w.el.append(pop);
    tag.setAttribute("aria-expanded", "true");
    tag.setAttribute("aria-controls", popId);
    pop.querySelector('[aria-pressed="true"]')?.focus();
    document.addEventListener("pointerdown", outside, true);
  });
  const grip = h("span", { class: "resize-grip", "aria-hidden": "true" });
  // The box of each size, in px, as Home draws it at its spacing (app.css): the spec's box (widgets.js) scaled to cover
  // 2 columns, or 4 for a medium or large one (never more than the row has), from icon edge to icon edge.
  const boxOf = (size) => {
    const [w, h] = boxPx(size);
    const css = getComputedStyle(grid);
    const step = parseFloat(css.getPropertyValue("--step")) || 90;
    // The row's columns: the window's (--cap) or those that fit (--fit), whichever is fewer; not the tiles' count.
    const cols = Math.min(parseFloat(css.getPropertyValue("--cap")) || 8, parseFloat(css.getPropertyValue("--fit")) || 16);
    const k = Math.min(/^(small|strip)$/.test(size) ? 2 : 4, cols);
    // Never under its own box: a tool's 36 px buttons stay 36 (a phone's medium is wider than its 3 icons).
    const s = Math.max(1, ((k - 1) * step + 68) / w);
    return [Math.round(w * s), Math.round(h * s)];
  };
  grip.addEventListener("mousedown", (e) => e.preventDefault()); // no drag of the tile itself
  grip.addEventListener("click", (e) => e.stopPropagation());
  grip.addEventListener("pointerdown", (e) => {
    if (e.button > 0) return;
    e.preventDefault();
    e.stopPropagation();
    shut();
    grip.setPointerCapture(e.pointerId);
    grid.classList.add("resizing");
    const from = w.el.getBoundingClientRect();
    const outline = h("span", { class: "resize-outline", "aria-hidden": "true" });
    w.el.append(outline);
    let pick = w.entry.size;
    const move = (ev) => {
      // The shape whose bottom right corner is nearest the pointer.
      const far = (size) => Math.hypot(boxOf(size)[0] - (ev.clientX - from.left), boxOf(size)[1] - (ev.clientY - from.top));
      pick = sizes.reduce((best, s) => (far(s) < far(best) ? s : best));
      const [bw, bh] = boxOf(pick);
      Object.assign(outline.style, { width: `${bw}px`, height: `${bh}px` });
    };
    const end = (ev) => {
      for (const kind of ["pointermove", "pointerup", "pointercancel"]) grip.removeEventListener(kind, kind === "pointermove" ? move : end);
      outline.remove();
      grid.classList.remove("resizing");
      if (ev.type === "pointerup" && pick !== w.entry.size) set(pick);
    };
    move(e);
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", end);
    grip.addEventListener("pointercancel", end);
  });
  w.el.append(grip);
  return [tag, grip];
}

/** Home's tiles that have a place in the layout: a tool, a folder, a widget. */
const TILES = ".tile[data-id], .tile[data-folder], .tile-widget[data-key]";

/** The picker's "New folder". */
const NEW_FOLDER = Symbol("new folder");

/**
 * A phone's browser brings its keyboard up only for a box focused in the owner's own tap or touch, and a new folder's
 * name is ready to type only once Home is drawn again, after the save (smoke round 2 of 0.4.17, #7). So on a touch
 * screen a stand-in box, out of sight, takes the focus in the gesture that makes the folder, and the keyboard comes up
 * for it; the name's box takes the focus from it once it is there, and the keyboard stays. Gone once it has, when the
 * save fails, when the owner leaves Home, and after a few seconds in any case.
 */
let standIn = null;
function holdKeyboard() {
  if (!matchMedia("(pointer: coarse)").matches) return;
  letKeyboardGo();
  const box = h("input", { type: "text", class: "keyboard-stand-in", tabindex: -1, autocomplete: "off", "aria-label": "Folder name" });
  document.body.append(box);
  box.focus({ preventScroll: true });
  standIn = box;
  const gone = () => standIn === box && letKeyboardGo();
  setTimeout(gone, 5000);
  // The owner left Home meanwhile: the name's box never comes, and the stand-in takes no typing.
  addEventListener("hashchange", gone, { once: true });
}
function letKeyboardGo() {
  standIn?.remove();
  standIn = null;
}

/**
 * A folder on Home (#271): glass at an icon's size with its first four tools small, and its name under it. A tap
 * opens it; its menu renames or removes it. `el.rename()` puts the name in a box to type.
 */
function folderTile(f, members, { tools = [], open, items, renamed }) {
  const label = h("span", { class: "tile-label" }, f.name);
  const minisOf = (cs) =>
    cs.slice(0, 4).map((c) => {
      const mini = appIcon(c, { size: 19 });
      mini.style.removeProperty("--size"); // the folder's tile sizes its tools
      return mini;
    });
  let minis = minisOf(members);
  // One badge, the most urgent of its tools' (a failed build before something that needs you): the badge a tool has, no count.
  const urgent = () => (tools.some((t) => t.homeBadge === "danger") ? "danger" : tools.some((t) => t.homeBadge) ? "warn" : null);
  const said = () => `${f.name}, folder, ${members.length === 1 ? "1 tool" : `${members.length} tools`}${urgent() === "danger" ? ", a tool's last build failed" : urgent() ? ", a tool needs you" : ""}`;
  const icon = h("span", { class: "app-icon folder-tile", style: { "--size": "60px" }, "aria-hidden": "true" }, minis);
  const el = h("div", { class: "tile", role: "button", tabindex: 0, "data-folder": f.key, "aria-haspopup": "dialog" }, h("span", { class: "tile-icon" }, icon), label);
  el.homeFolder = f;
  el.badge = () => {
    icon.querySelector(":scope > .badge")?.remove();
    if (urgent()) icon.append(h("span", { class: `badge${urgent() === "danger" ? " danger" : ""}` }));
    el.setAttribute("aria-label", said());
  };
  el.badge();
  /** Its tools in a new order: the first four, small, as they are now. */
  el.setTools = (cs) => {
    members = cs;
    minis = minisOf(cs);
    icon.replaceChildren(...minis);
    el.badge();
  };
  el.addEventListener("click", () => !el.querySelector("input.rename") && open());
  el.addEventListener("keydown", (e) => (e.key === "Enter" || e.key === " ") && e.target === el && (e.preventDefault(), open()));
  // On a phone's sheet: the folder's icon and its name as it is now.
  withContextMenu(el, items, { title: () => [h("span", { class: "app-icon folder-tile", style: { "--size": "36px" }, "aria-hidden": "true" }, minis.map((m) => m.cloneNode(true))), h("span", {}, f.name)] });
  el.rename = () => {
    const input = h("input", { type: "text", class: "rename", value: f.name, maxLength: 60, "aria-label": `Rename ${f.name}` });
    let done = false;
    // While the name is typed the tile is no drag source: in Safari a box inside one takes no caret from a tap.
    const dragged = el.draggable;
    el.draggable = false;
    const finish = (save) => {
      if (done) return;
      done = true;
      el.draggable = dragged;
      const name = input.value.trim();
      input.replaceWith(label);
      if (!save || !name || name === f.name) return;
      label.textContent = name;
      renamed(name);
      el.setAttribute("aria-label", said());
    };
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") finish(true);
      if (e.key === "Escape") finish(false);
    });
    for (const ev of ["click", "pointerdown", "contextmenu"]) input.addEventListener(ev, (e) => e.stopPropagation());
    // An iPhone brings its keyboard up for a box a finger gives the focus to, not for one that has it already: the box
    // gets it from Hewn, below, and if no keyboard came with it, a tap on it did nothing (smoke round 2 of 0.4.17, #7).
    // So the first finger on the box lets the focus go, and its tap gives it back, keyboard and all.
    // A touch that turns out no tap (a swipe, or one the system took away) gives nothing back: the name is kept as it
    // is then, as a tap elsewhere would.
    let byHewn = true;
    let refocus = false;
    input.addEventListener(
      "touchstart",
      (e) => {
        if (!byHewn || document.activeElement !== input) return;
        byHewn = false;
        refocus = true;
        input.blur();
        refocus = false;
        const id = e.changedTouches[0]?.identifier;
        const ended = (ev) => {
          if (![...ev.changedTouches].some((t) => t.identifier === id)) return;
          for (const kind of ["touchend", "touchcancel"]) input.removeEventListener(kind, ended);
          setTimeout(() => document.activeElement !== input && finish(true), 400);
        };
        for (const kind of ["touchend", "touchcancel"]) input.addEventListener(kind, ended);
      },
      { passive: true },
    );
    input.addEventListener("blur", () => !refocus && finish(true));
    label.replaceWith(input);
    input.focus();
    input.select();
  };
  return el;
}

/**
 * A folder, open: a glass panel over Home with its name and its tools on Home's own tiles. A tap outside it, or Esc,
 * closes it. `editing()`: Edit Home is open, where a tool in it is dragged and never opened. A tool dragged past the
 * panel's edge is on Home from there on: `out(el)` puts its tile there, and the panel closes. `byTouch`: Home's move
 * by touch, which the panel's tools join.
 */
function openFolder(f, tiles, { editing = () => false, out, byTouch, moved } = {}) {
  const inner = h("div", { class: "home-grid folder-grid", style: { "--n": Math.min(tiles.length, 4) } }, tiles);
  const dlg = h("dialog", { class: "folder", "aria-label": f.name }, h("h2", {}, f.name), inner);
  const past = (e) => {
    const r = dlg.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  const outside = (e) => e.target === dlg && past(e);
  let downOutside = false;
  dlg.addEventListener("pointerdown", (e) => (downOutside = outside(e)));
  dlg.addEventListener("click", (e) => editing() && e.target.closest?.(".tile") && (e.stopPropagation(), e.preventDefault()), true);
  // A tap outside closes it; so does opening one of its tools.
  dlg.addEventListener("click", (e) => ((downOutside && outside(e)) || e.target.closest?.(".tile")) && dlg.close());
  // It never outlives the drawing of Home that opened it: its tiles belong to that drawing.
  const left = onLeave(() => dlg.open && dlg.close());
  // It shrinks back into its tile as it closes, then goes. Closed, it is out of the top layer at once and its shade
  // with it, in every browser: the panel is held where it was (.closing, app.css) and a shade of its own stands in
  // for its backdrop while both fade. Safari runs no transition out of the top layer, so this is the page's own
  // animation, not a CSS one (smoke round 3 of 0.4.17). It starts as `open` goes, before the page is drawn again (the
  // close event comes a task later): no frame shows Home without it. Under reduced motion it goes at once.
  const shrink = new MutationObserver(() => {
    if (dlg.open || still()) return;
    shrink.disconnect();
    const shade = h("div", { class: "folder-shade", "aria-hidden": "true" });
    dlg.before(shade);
    dlg.classList.add("closing");
    dlg.inert = true; // nor does a key or a screen reader find its tools on its way out
    const timing = { duration: SHUT_MS, easing: EASE, fill: "forwards" };
    const going = [dlg.animate({ opacity: 0, scale: 0.3 }, timing), shade.animate({ opacity: 0 }, timing)];
    Promise.all(going.map((a) => a.finished.catch(() => {}))).then(() => (shade.remove(), dlg.remove()));
  });
  shrink.observe(dlg, { attributes: true, attributeFilter: ["open"] });
  dlg.addEventListener("close", () => {
    left();
    if (!dlg.classList.contains("closing")) dlg.remove();
  });
  // A mouse's drag: the tool that is dragged, and the panel's edge. Over another of its tools, the others make room
  // as on Home, and let go there the folder's tools are in a new order (smoke 0.4.17 #14).
  let dragged = null;
  let was = "";
  const order = () => [...inner.children].filter((el) => el.dataset.id);
  dlg.addEventListener("dragstart", (e) => ((dragged = e.defaultPrevented ? null : e.target.closest?.(".tile")), (was = order().map((el) => el.dataset.id).join())));
  dlg.addEventListener("dragend", (e) => {
    const el = dragged;
    dragged = null;
    // Called off, the tool went back to its place (Home's drag puts it back) and nothing changes.
    if (!el || e.dataTransfer?.dropEffect === "none" || el.parentNode !== inner) return;
    const now = order();
    if (now.map((x) => x.dataset.id).join() !== was) moved?.(now);
  });
  for (const kind of ["dragenter", "dragover"]) {
    dlg.addEventListener(kind, (e) => {
      if (!dragged || !out) return;
      e.preventDefault();
      if (!past(e)) {
        const over = e.target.closest?.(".tile[data-id]");
        if (!over || over === dragged || over.parentNode !== inner || dragged.parentNode !== inner) return;
        const r = over.getBoundingClientRect();
        inner.insertBefore(dragged, e.clientX < r.left + r.width / 2 ? over : over.nextSibling);
        return;
      }
      out(dragged);
      dlg.close();
    });
  }
  document.body.append(dlg);
  dlg.showModal();
  // The focus it moves, onto its first tool as it opens and back to its tile as it closes, has a ring for a keyboard
  // only: after a tap or a click there is none (kit.js, quietFocus).
  quietFocus();
  // Only on its own tile: closed by a tool it opened, or by Home left, the focus may be on the next page by now.
  dlg.addEventListener("close", () => f.el?.contains(document.activeElement) && quietFocus());
  // It opens out of its tile: it grows from the tile's middle (app.css). Its place is read without the growth, which
  // `offset` leaves out.
  const icon = f.el?.querySelector(".app-icon")?.getBoundingClientRect();
  if (icon?.width) dlg.style.transformOrigin = `${Math.round(icon.left + icon.width / 2 - dlg.offsetLeft)}px ${Math.round(icon.top + icon.height / 2 - dlg.offsetTop)}px`;
  // A name on two lines in the last row runs below its tile: the panel keeps that much more room at its bottom. Worked
  // out again when the panel's width changes (a narrow window has three tools in a row, not four). Read from the name's
  // layout box, not its drawn one: the panel opens out of its tile drawn at a third of its size, and a drawn two-line
  // name is then shorter than one line (smoke 2 of 0.4.17).
  const tall = (l) => l && l.offsetHeight > parseFloat(getComputedStyle(l).lineHeight) * 1.5;
  const roomUnder = () => {
    const shown = [...inner.children];
    const lastTop = Math.max(...shown.map((t) => t.offsetTop));
    inner.classList.toggle("long-names", shown.some((t) => t.offsetTop === lastTop && tall(t.querySelector(".tile-label"))));
  };
  roomUnder();
  const resized = new ResizeObserver(roomUnder);
  resized.observe(inner);
  // And when its tools are put in another order (another name may be in the last row then).
  const reordered = new MutationObserver(roomUnder);
  reordered.observe(inner, { childList: true });
  dlg.addEventListener("close", () => (resized.disconnect(), reordered.disconnect()));
  byTouch?.panel(dlg, inner, (el) => (out?.(el), dlg.close()), () => moved?.([...inner.children].filter((el) => el.dataset.id)));
  return dlg;
}

/** How long a closing folder takes to shrink back into its tile. */
const SHUT_MS = 180;
/** How long a finger rests on a tile before it lifts, how far it may stray meanwhile, and how near the screen's top or bottom edge a lifted tile scrolls Home. */
const HOLD_MS = 250;
/** How long a finger with a tile is over one half of another before that one makes room (a corner crossed on the way doesn't). */
const ROOM_MS = 120;
const SLOP_PX = 8;
const EDGE_PX = 56;

/**
 * Move a tile by touch, in Edit Home (#272; a touch screen gives no HTML drag and drop). After a short hold the tile
 * lifts and follows the finger, a gap marks where it will land and the others make room; lifting the finger puts it
 * there. A swipe that starts on a tile before the hold is up scrolls Home as ever, and a lifted tile held at the
 * screen's top or bottom edge scrolls Home. The layout is saved with Done, as a mouse's drag in Edit Home is.
 * `movable(el)`: whether that tile may be moved now. `makesRoom(el)`: whether the others make room for it (in A–Z
 * order a tool lifts only to go into a folder). `into`: the way into a folder (intoFolder). `landed(el)`: a tile came
 * down; `putBack(el)`: a touch was taken away, and the tile is back where it stood.
 * Returns `panel(dlg, host, out)`: an open folder's tools lift too (#271). In the panel a tool's place stays open, and
 * past the panel's edge `out(el)` puts its tile on Home and closes the panel: from there on it moves as any tile.
 * Outside Edit Home, as on a phone's home screen (smoke round 2 of 0.4.17, #8): a long press on a tile of Home's opens
 * its menu (withContextMenu), and a finger that then moves on without lifting closes the menu, opens Edit Home (`edit`)
 * and takes the tile with it. A long press that doesn't move leaves the menu open.
 */
function enableTouchMove(grid, { movable = () => true, makesRoom = () => true, into, landed, putBack, hidden, edit, signal } = {}) {
  let held = null; // a finger resting on a tile: { el, id, x, y, timer }
  let pressed = null; // outside Edit Home, a finger on a tile of Home's: { el, id, x, y, menu } (`menu`: one was open already)
  let lifted = null; // the tile on its way: { el, id, gap, probe, host, dx, dy, x, y, frame }
  let touched = 0; // when a finger was last on a tile in Edit Home
  let cameDown = 0; // when a lifted tile last came down
  let finger = null; // the listeners on what the finger went down on, and the tile it is on: { stop, el }
  let folder = null; // the open folder: { dlg, host, out }
  const editing = () => grid.classList.contains("editing");
  const letGo = () => {
    if (held) clearTimeout(held.timer);
    held = null;
  };
  // The finger is up, or another went down: its listeners go, and the tile may be dragged with a mouse again, as it
  // could before (not while its name is typed).
  const done = () => {
    finger?.stop.abort();
    if (finger) finger.el.draggable = finger.draggable;
    finger = null;
  };
  // The tile is fixed in the box it is in (Home's own, a container, or the folder's panel), so its place is counted
  // from that box's corner.
  const place = () => {
    const o = lifted.probe.getBoundingClientRect();
    lifted.el.style.left = `${lifted.x - lifted.dx - o.left}px`;
    lifted.el.style.top = `${lifted.y - lifted.dy - o.top}px`;
  };
  const follow = (ripe = false) => {
    place();
    if (lifted.host !== grid) {
      // In an open folder: its place stays open. Past the panel's edge the panel closes and the tool is over Home.
      const r = folder?.dlg.getBoundingClientRect();
      if (r && lifted.x >= r.left && lifted.x <= r.right && lifted.y >= r.top && lifted.y <= r.bottom) {
        // Over another of its tools, the gap goes before it or after it: the folder's tools are put in order this way
        // too (smoke 0.4.17 #14).
        const at = document.elementFromPoint(lifted.x, lifted.y)?.closest(".tile[data-id]");
        if (!at || at === lifted.el || at.parentNode !== lifted.host) return;
        const b = at.getBoundingClientRect();
        lifted.host.insertBefore(lifted.gap, lifted.x < b.left + b.width / 2 ? at : at.nextSibling);
        return;
      }
      folder?.out(lifted.el);
      if (lifted.el.parentNode !== grid) return;
      lifted.el.before(lifted.gap);
      grid.append(lifted.probe);
      lifted.host = grid;
      place();
    }
    // Over Hidden (Edit Home's button or its drawer): a tool goes there when it comes down; nothing makes room meanwhile.
    const bin = hidden?.over(lifted.el, lifted.x, lifted.y);
    hidden?.mark(bin);
    if (bin) return into?.clear();
    const el = document.elementFromPoint(lifted.x, lifted.y)?.closest(TILES);
    const over = el && el !== lifted.el && !el.hidden && el.parentNode === grid ? el : null;
    // Over the middle of a tool or a folder nothing makes room: held there, a tool goes into it.
    if (into?.at(lifted.el, over, lifted.x, lifted.y)) return wait(null);
    // The tile under the finger makes room: the gap goes before it or after it, by the half the finger is on.
    if (!over || !makesRoom(lifted.el) || sliding(over)) return wait(null);
    const r = over.getBoundingClientRect();
    const next = lifted.x < r.left + r.width / 2 ? over : over.nextSibling;
    if (next === lifted.gap || next === lifted.gap.nextSibling) return wait(null);
    // Once the finger has been over that half a moment (ROOM_MS), or lifts there: a finger on its way to a tile's
    // middle that cuts across a corner doesn't send that tile away.
    if (lifted.wants?.next !== next) return wait({ next });
    if (!ripe) return;
    room(next);
  };
  /** The place the gap waits to go to (`{ next }`), or none: a new one starts the moment's wait again. */
  const wait = (wants) => {
    if (wants?.next === lifted.wants?.next && !wants === !lifted.wants) return;
    clearTimeout(lifted.roomTimer);
    lifted.wants = wants;
    const was = lifted;
    if (wants) lifted.roomTimer = setTimeout(() => lifted === was && follow(true), ROOM_MS);
  };
  /** The gap goes before `next`, and the others slide out of the way. */
  const room = (next) => {
    clearTimeout(lifted.roomTimer);
    lifted.wants = null;
    slide(tilesOf(grid).filter((t) => t !== lifted.el), () => grid.insertBefore(lifted.gap, next));
    // A finger that rests says nothing more: once the tiles are in their places, where it is is read again (a tile
    // may have slid under it).
    if (still()) return;
    const was = lifted;
    clearTimeout(was.settle);
    was.settle = setTimeout(() => lifted === was && follow(), MOVE_MS + 20);
  };
  const scroll = () => {
    if (!lifted) return;
    // Home was left with a tile in the air: it comes down, and nothing scrolls the page that came after.
    if (!grid.isConnected) return drop({ back: true });
    // Home scrolls at the screen's edge once the tile is over it, not behind an open folder.
    const by = lifted.host !== grid || hidden?.over(lifted.el, lifted.x, lifted.y) ? 0 : lifted.y < EDGE_PX ? -8 : lifted.y > innerHeight - EDGE_PX ? 8 : 0;
    if (by) {
      const at = scrollY;
      scrollBy(0, by);
      if (scrollY !== at) follow();
    }
    lifted.frame = requestAnimationFrame(scroll);
  };
  const lift = () => {
    const { el, id, x, y } = held;
    held = null;
    const host = el.parentNode;
    if (!editing() || !el.isConnected || (host !== grid && host !== folder?.host)) return;
    const r = el.getBoundingClientRect();
    const span = getComputedStyle(el);
    // The gap takes the tile's cells: one for a tool, a widget's box for a widget (its "span 2" is the line it starts at),
    // standing where the widget stands in them (at Between and Spacious its cells are larger than its box).
    const cells = { "grid-column-start": span.gridColumnStart, "grid-column-end": span.gridColumnEnd, "grid-row-start": span.gridRowStart, "grid-row-end": span.gridRowEnd };
    const box = el.matches(".tile-widget") ? { width: `${el.offsetWidth}px`, height: `${el.offsetHeight}px`, "justify-self": span.justifySelf, "align-self": span.alignSelf } : { "justify-self": "center" };
    const gap = h("div", { class: "tile-gap", "aria-hidden": "true", style: { ...cells, ...box } });
    const probe = h("i", { "aria-hidden": "true", style: { position: "fixed", left: "0", top: "0", width: "0", height: "0", outline: "none", "pointer-events": "none" } });
    host.insertBefore(gap, el);
    host.append(probe);
    // A tile lifted in the panel shows past the panel's edge on its way out.
    if (host !== grid) folder.dlg.classList.add("lifting");
    Object.assign(el.style, { width: `${r.width}px`, height: `${r.height}px` });
    el.classList.add("tile-lifted");
    lifted = { el, id, gap, probe, host, dx: x - r.left, dy: y - r.top, x, y, frame: 0 };
    follow();
    lifted.frame = requestAnimationFrame(scroll);
  };
  // The tile lands where the gap is; on a tile that has taken hold, in that folder; or `back` where it stood (it never
  // left that place among the tiles, only the gap moved; a tile that had left its folder is put back in it).
  const drop = ({ back = false } = {}) => {
    // Lifted over a tile's half before the moment passed: it lands there all the same.
    if (!back && lifted.wants && lifted.host === grid && (lifted.wants.next?.parentNode ?? grid) === grid) room(lifted.wants.next);
    clearTimeout(lifted.roomTimer);
    const { el, gap, probe, frame, host, x, y } = lifted;
    const bin = !back && host === grid && hidden?.over(el, x, y);
    hidden?.mark(null);
    lifted = null;
    cameDown = Date.now();
    cancelAnimationFrame(frame);
    folder?.dlg.classList.remove("lifting");
    el.classList.remove("tile-lifted");
    for (const k of ["left", "top", "width", "height"]) el.style[k] = "";
    probe.remove();
    if (back) {
      into?.clear();
      gap.remove();
      return putBack?.(el);
    }
    if (bin) {
      // Hidden at the gap's place, where the finger left it among the tiles.
      into?.clear();
      gap.replaceWith(el);
      hidden.hide(el);
      return landed?.(el);
    }
    if (into?.end(el)) return gap.remove();
    const inPanel = gap.parentNode === folder?.host;
    moveTile(el, gap);
    gap.remove();
    if (inPanel) return folder.moved?.();
    landed?.(el);
  };
  const onMove = (e) => {
    const t = [...e.changedTouches].find((x) => x.identifier === (lifted ?? held ?? pressed)?.id);
    if (!t) return;
    if (lifted) {
      if (e.cancelable) e.preventDefault();
      Object.assign(lifted, { x: t.clientX, y: t.clientY });
      follow();
    } else if (held) {
      if (Math.hypot(t.clientX - held.x, t.clientY - held.y) > SLOP_PX) letGo(); // a swipe: Home scrolls
    } else if (Math.hypot(t.clientX - pressed.x, t.clientY - pressed.y) > SLOP_PX) fromMenu(t, e);
  };
  // Outside Edit Home a finger on a tile went on its way. Before the tile's menu came up for it, that was a swipe: Home
  // scrolls (and the menu doesn't come). After, the menu goes, Edit Home opens and the tile is lifted where the finger
  // first held it, then follows the finger to where it is now.
  const fromMenu = (t, e) => {
    const { el, id, x, y, menu } = pressed;
    pressed = null;
    if (menu || !document.querySelector(".menu.context")) return;
    if (e.cancelable) e.preventDefault();
    closeMenu();
    el.forgetLongPress?.();
    // Edit Home's bar takes the header's place, and the tile may move with it: it is held where the finger held it.
    const was = el.getBoundingClientRect();
    edit?.();
    if (!editing() || !el.isConnected || el.parentNode !== grid || !movable(el)) return;
    const now = el.getBoundingClientRect();
    held = { el, id, x: x + now.left - was.left, y: y + now.top - was.top, timer: 0 };
    lift();
    if (!lifted) return;
    Object.assign(lifted, { x: t.clientX, y: t.clientY });
    follow();
  };
  // The finger lifts: the tile lands where the gap is. A touch the system took away (a gesture of its own, a call
  // coming in) moves nothing: the tile goes back where it stood.
  const onEnd = (e) => {
    letGo();
    if (pressed && [...e.changedTouches].some((x) => x.identifier === pressed.id)) pressed = null;
    if (lifted && [...e.changedTouches].some((x) => x.identifier === lifted.id)) drop({ back: e.type === "touchcancel" });
    if (!e.touches.length) done();
  };
  /** The tiles of `host` (Home's grid, or an open folder's) are held and lifted. */
  const listen = (host) => {
    host.addEventListener(
      "touchstart",
      (e) => {
        letGo();
        pressed = null;
        const el = e.target.closest?.(TILES);
        if (lifted || e.touches.length !== 1 || !el || el.parentNode !== host) return;
        const t = e.touches[0];
        if (!editing()) {
          // Outside Edit Home: on Home itself, a tile its menu may hand to the finger (fromMenu).
          if (host !== grid || e.target.closest(".resize-grip, input") || !movable(el)) return;
          pressed = { el, id: t.identifier, x: t.clientX, y: t.clientY, menu: !!document.querySelector(".menu.context") };
        } else {
          touched = Date.now();
          if (e.target.closest(".edit-x, button.size-tag, .size-pop, .resize-grip, input") || !movable(el)) return;
          held = { el, id: t.identifier, x: t.clientX, y: t.clientY, timer: setTimeout(lift, HOLD_MS) };
        }
        // A touch's events go to the node the finger went down on for as long as it is down, also once a widget's
        // redraw has taken that node out of the page, and from there they never reach the grid: the tile would stay
        // in the air. So that node hears the rest of this touch too, and acts once it is out of the grid (and of the
        // open folder). And while the finger is on it the tile is no drag source: a phone's browser that starts a
        // drag of its own after a long press would move it a second time.
        done();
        finger = { stop: new AbortController(), el, draggable: el.draggable };
        el.draggable = false;
        const lost = (fn) => (ev) => !grid.contains(ev.currentTarget) && !folder?.host.contains(ev.currentTarget) && fn(ev);
        e.target.addEventListener("touchmove", lost(onMove), { passive: false, signal: finger.stop.signal });
        for (const kind of ["touchend", "touchcancel"]) e.target.addEventListener(kind, lost(onEnd), { signal: finger.stop.signal });
      },
      { passive: true, signal },
    );
    // Not passive: the browser asks before it scrolls for a touch that starts here, and once a tile is lifted the
    // finger moves it, not the page. An open folder only once Edit Home is open (it ends with Home drawn again):
    // outside it, the folder scrolls without waiting to ask. Home's own grid always: a browser decides when a touch
    // starts whether it may hold the page still for it, and a tile its menu hands to the finger (fromMenu) is lifted
    // in the middle of a touch that started outside Edit Home.
    const heard = () => (editing() || host === grid) && (watch.disconnect(), host.addEventListener("touchmove", onMove, { passive: false, signal }));
    const watch = new MutationObserver(heard);
    watch.observe(grid, { attributes: true, attributeFilter: ["class"] });
    signal?.addEventListener("abort", () => watch.disconnect());
    heard();
    for (const kind of ["touchend", "touchcancel"]) host.addEventListener(kind, onEnd, { signal });
    // In Edit Home a finger's hold lifts the tile: it doesn't also open the tile's menu (the long press's, or the
    // one a phone's browser asks for after a hold). A mouse's right-click opens only a folder's (noMenus). And the tap a browser makes of
    // a hold that ended where it began opens nothing (a folder opens with a tap in Edit Home).
    // The grip at a widget's corner is dragged by a finger too: its own pointerdown is let through.
    host.addEventListener("pointerdown", (e) => editing() && e.pointerType !== "mouse" && e.target.closest?.(TILES) && !e.target.closest(".resize-grip") && e.stopPropagation(), { capture: true, signal });
    host.addEventListener("contextmenu", (e) => editing() && (held || lifted || Date.now() - touched < 1500) && e.target.closest?.(TILES) && (e.preventDefault(), e.stopPropagation()), { capture: true, signal });
    host.addEventListener("click", (e) => Date.now() - cameDown < 400 && (e.preventDefault(), e.stopPropagation()), { capture: true, signal });
    return watch;
  };
  listen(grid);
  // A finger that holds a tile, or moves one, selects no text on its way: not the tile's name, and nothing on the page
  // it passes over (Safari on an iPhone did both, smoke round 2 of 0.4.17).
  document.addEventListener("selectstart", (e) => (held || lifted || pressed) && e.preventDefault(), { capture: true, signal });
  return {
    panel(dlg, host, out, moved) {
      folder = { dlg, host, out, moved };
      const watch = listen(host);
      dlg.addEventListener("close", () => (watch.disconnect(), folder?.dlg === dlg && (folder = null)));
    },
  };
}

function tile(c, { editHome, hide, renamed, moves, intoFolder, outOfFolder, badged } = {}) {
  const label = h("span", { class: "tile-label" });
  const iconSlot = h("span", { class: "tile-icon" });
  // Not yet a tool (being built, or an agent's new tool waiting for you): it opens its build.
  const unbuilt = () => !c.version && (c.building ?? (c.held && { buildId: c.held }));
  const el = h("div", { class: "tile", "data-id": unbuilt() ? undefined : c.id }, iconSlot, label);
  let named = () => {};
  const render = (cap) => {
    Object.assign(c, cap);
    const paused = c.lastBuild?.paused;
    const failed = c.lastBuild?.status === "failed" && !paused;
    const needsYou = (!c.ready && !c.saidNo) || c.requests > 0 || !!c.held;
    const more = c.building ? null : h("span", { class: "more", "aria-hidden": "true", onclick: (e) => (e.stopPropagation(), menuFrom(more, items(), { title: menuTitle(c) })) }, "•••");
    // Lit cells follow real progress: none while code is written (the glyph pulses), then tests passed / total.
    const b = c.building;
    const lit = !b ? undefined : b.step === "tests" && b.tests?.total ? b.tests.passed / b.tests.total : b.step === "auth" ? 1 : 0;
    const badge = b ? null : failed ? "danger" : needsYou || paused ? "warn" : null;
    put(iconSlot, appIcon(c, { size: 60, badge, more, progress: lit, waiting: !!b && ["spec", "code", "critique", "craft"].includes(b.step) }));
    // Its badge, for the folder it is in.
    el.homeBadge = badge;
    badged?.();
    label.textContent = c.building ? buildingLabel(c.building) : c.name;
    label.classList.toggle("muted", !!c.building);
    named(c.building ? `${c.name}, building` : `${c.name}${failed ? ", last build failed" : paused ? ", build paused" : needsYou ? ", needs you" : ""}`);
    el.title = c.purpose ?? "";
  };
  const items = () => (unbuilt() ? [["Show build", () => go(`#/b/${unbuilt().buildId}`)]] : capabilityMenu(c, { rename: () => inlineRename(c, label, { onSaved: renamed }), editHome, ...(hide ? { onHome: true, setOnHome: (on) => !on && hide() } : {}), moves: moves?.(), intoFolder, outOfFolder }));
  // While it builds, the tile opens the build. With its dot, what the dot is about: a failed or paused build, its page
  // (the tool is a link there); what an agent asks of it, the sheet; a change waiting for you, what it asks for or its
  // suspension, as opening it says them (openCapability). Without one, the tool.
  const open = async () => {
    if (c.building) return go(`#/b/${enc(c.building.buildId)}`);
    if (c.lastBuild?.status === "failed") return go(`#/b/${enc(c.lastBuild.buildId)}`);
    if (c.ready && c.requests > 0 && !c.held) await grantsSheet(c.id);
    return openCapability(c);
  };
  named = tileOpener(el, () => open().catch(fail));
  withContextMenu(el, items, { title: () => menuTitle(c) });
  render(c);
  return { el, update: render };
}

/** "New": straight to the intake (it handles widget and schedule requests too). */
function newTile() {
  return h("a", { class: "tile", href: "#/new", "aria-label": "New tool" }, h("span", { class: "tile-icon" }, h("span", { class: "app-icon add", style: { "--size": "60px" } }, "+")), h("span", { class: "tile-label muted" }, "New"));
}

/** Starters for the first build: real builds by the chosen builder, so the first one is also the test. */
const STARTERS = [
  {
    name: "Reading List",
    label: "Reading list",
    purpose: "Books and articles I want to read, with where I am on each.",
    requirements: "Operations: add_item (title, optional author/url, status to_read by default), set_status (to_read | reading | done, optional note), list_items (optional status filter; newest first). Keep a finished date when an item is marked done.",
  },
  {
    name: "Habit Tracker",
    label: "Habit tracker",
    purpose: "Daily habits I check off, with streaks.",
    requirements: "Operations: add_habit (name), check_in (habit, date defaulting to today), list_habits (each with today's status, current streak and longest streak). A habit can be checked in once per day.",
  },
  {
    name: "Running Log",
    label: "Running log",
    purpose: "My runs: distance, time and how it felt, with weekly totals.",
    requirements: "Operations: record_run (distanceKm, durationSeconds, optional date defaulting to today and notes), list_runs (newest first, optional limit), get_summary (totals and pace for this week, last week and all time).",
  },
];

/**
 * F1 First run: one moment screen in place of Welcome and the empty Home. Agents on this machine,
 * who works for Hewn (chosen by the owner, never automatically), then the first thing to make.
 * No Skip: leaving without building shows it again until a tool exists.
 */
async function firstRun() {
  const here = stillHere();
  setWallpaper([125, 250], { dim: true });
  const machine = await hewnMachine();
  if (!here()) return;
  const agentsCard = h("div", { class: "card first-card" }, skeleton("60%"));
  const jobsCard = h("div", { class: "card first-card" }, skeleton("50%"));
  const make = h("div", { class: "stack-sm first-make" });
  let builderOk = false;

  // Hosted: no agents on the machine, and the host builds (no step 2).
  const hosted = !!settings?.hosted;
  const renderAgents = async () => {
    if (hosted)
      return put(
        agentsCard,
        h("div", { class: "eyebrow card-eyebrow" }, "1 · Connect your agents"),
        h("ul", { class: "list" }, h("li", {}, h("div", { class: "grow" }, h("span", {}, "claude.ai, ChatGPT and other agents"), h("span", { class: "sub" }, "They use your tools, and can build new ones")), h("button", { class: "sm", onclick: () => connectDialog().then(renderAll) }, "Connect…"))),
      );
    const harnesses = await api("/setup/agents").catch(() => []);
    const local = harnesses.filter((x) => x.found && !x.cloud);
    put(
      agentsCard,
      h("div", { class: "eyebrow card-eyebrow" }, `1 · Agents on ${machine.word}`),
      h(
        "ul",
        { class: "list" },
        local.length
          ? local.map((x) =>
              h(
                "li",
                {},
                agentTile(x.agentId, x.label),
                h("div", { class: "grow" }, h("span", {}, x.label), h("span", { class: "sub" }, x.connected ? "Connected" : "Found")),
                x.connected ? h("span", { class: "pill ok with-dot" }, "connected") : h("button", { class: "primary sm", onclick: () => connectDialog(x.agentId).then(renderAll) }, "Connect"),
              ),
            )
          : h("li", {}, h("div", { class: "grow" }, h("span", {}, "None found"), h("span", { class: "sub" }, "Install Claude Code, Codex or OpenCode and sign in")), h("button", { class: "sm", onclick: renderAgents }, "Look again")),
        h("li", {}, h("div", { class: "grow" }, h("span", { class: "muted" }, "claude.ai, ChatGPT and other agents")), h("button", { class: "ghost sm", onclick: () => connectDialog().then(renderAll) }, "Connect…")),
      ),
    );
  };
  const renderJobs = async () => {
    if (hosted) {
      builderOk = true;
      jobsCard.hidden = true;
      return renderMake();
    }
    const [{ tools, ready, fixCommand }, s] = await Promise.all([buildJobs(), loadSettings()]);
    builderOk = buildsChosen(s) && ready(tools.find((t) => t.name === s.builder));
    const t = tools.find((x) => x.name === s?.builder);
    const chosen = buildsChosen(s);
    const fetch = chosen ? builderFetchButton(t, renderJobs) : null;
    const choose = (cls) => h("button", { class: `sm ${cls}`.trim(), onclick: () => jobPicker().then(renderAll) }, "Choose…");
    put(
      jobsCard,
      h("div", { class: "eyebrow card-eyebrow" }, "2 · Who builds your tools"),
      h(
        "ul",
        { class: "list" },
        h(
          "li",
          // With Download / Try again, on a phone, Choose… goes under the row (the owner, 2026-12-23).
          { class: [chosen && t && fixCommand(t) ? "with-command" : "", fetch ? "builder-fetch" : ""].filter(Boolean).join(" ") },
          chosen && t ? agentTileOf(t, 28) : null,
          h("div", { class: "grow" }, h("span", {}, "Builds tools"), h("span", { class: "sub" }, chosen && t ? `${t.label} · ${ready(t) ? "signed in" : t.fix ?? "not ready"}` : "Not chosen")),
          // Hewn's Docker image: a builder not downloaded yet, or whose download failed, is downloaded here (as in Settings › AI).
          fetch,
          choose("choose-beside"),
          fetch && h("div", { class: "choose-under" }, choose("")),
          // Only a terminal can sign Claude Code in: the command, to copy, the row's width (as in Settings › AI).
          chosen && t && fixCommand(t) && commandBlock(fixCommand(t)),
        ),
      ),
    );
    // Downloading, or waiting for the sign-in in the terminal: look again while Home shows, so Send comes on once it's done.
    watchBuilder("home-jobs", chosen ? t : undefined, () => jobsCard.isConnected && renderJobs());
    renderMake();
  };
  const renderMake = () => {
    // The intake's box: the message, then the model it builds with and Send (the same as New tool).
    const ask = h("textarea", { class: "composer-input", rows: 1, placeholder: "Track my coffee beans and how I rated each brew", "aria-label": "Describe it", disabled: !builderOk });
    const next = h("button", { type: "submit", class: "lg", disabled: !builderOk }, "Send");
    // A starter's build goes with the model on the chip.
    const chip = builderOk ? modelChip() : null;
    const start = () => ask.value.trim() && goWith("#/new", { target: "new", text: ask.value.trim(), send: true });
    ask.addEventListener("input", () => ((ask.style.height = "auto"), (ask.style.height = `${ask.scrollHeight + ask.offsetHeight - ask.clientHeight}px`)));
    ask.addEventListener("keydown", (e) => e.key === "Enter" && !e.shiftKey && !e.isComposing && (e.preventDefault(), start()));
    const starters = STARTERS.map((st) =>
      h(
        "button",
        {
          class: "chip plain",
          disabled: !builderOk,
          title: st.purpose,
          onclick: async (e) => {
            e.currentTarget.disabled = true;
            const goOn = goAfter();
            try {
              const b = await api("/capabilities", { method: "POST", body: { name: st.name, purpose: st.purpose, requirements: st.requirements, ...((await chip?.choice()) ?? {}) } });
              invalidateCaps();
              goOn(`#/b/${b.buildId}`);
            } catch (err) {
              e.currentTarget.disabled = false;
              fail(err);
            }
          },
        },
        st.label,
      ),
    );
    make.classList.toggle("disabled", !builderOk);
    put(
      make,
      h("div", { class: "eyebrow" }, hosted ? "2 · Make something" : "3 · Make something"),
      h("form", { class: "composer boxed", onsubmit: (e) => (e.preventDefault(), start()) }, ask, h("div", { class: "composer-tools" }, chip?.el, next)),
      h("div", { class: "row tight wrap" }, starters),
      hosted && shelf,
    );
  };
  // Hosted, with nothing built yet: three of the Official Tools to start from, and the rest a tap away.
  const shelf = h("div", { class: "stack-sm first-shelf" });
  if (hosted)
    api("/hub")
      .then(({ tools, firstRun }) => {
        const three = firstRun.map((id) => tools.find((t) => t.id === id)).filter(Boolean);
        const draw = (list) => put(shelf, h("div", { class: "eyebrow" }, "Or start from one of Hewn's"), h("div", { class: "hub-grid" }, list.map((c) => hubCard(c, { names: { shelf: tools } }))), list.length < tools.length && h("button", { class: "link sm self-start", onclick: () => draw(tools) }, `Show all ${tools.length}`));
        if (tools.length) draw(three.length ? three : tools.slice(0, 3));
      })
      .catch(() => {});
  const renderAll = () => Promise.all([renderAgents(), renderJobs()]);
  view(
    moment(
      { right: "20px", top: "140px", opacity: 0.9 },
      bar({ left: brand(), right: inboxBtn }),
      h(
        "main",
        { class: "first-run" },
        h("div", { class: "stack-sm" }, h("div", { class: "display first-display" }, "Make your own tools."), h("div", { class: "muted lead" }, "Every agent you connect can use them.")),
        agentsCard,
        jobsCard,
        make,
      ),
    ),
  );
  renderAll();
}
