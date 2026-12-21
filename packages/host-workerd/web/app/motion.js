// SPDX-License-Identifier: AGPL-3.0-or-later
// Home's small motions: a tile slides to its new place, a widget grows or shrinks into its new size. Under reduced
// motion nothing moves: each change is made at once, as it always was. Only the look waits: what changed is in the
// page at once, so a save that reads Home right after a change reads the new Home.

export { EASE, morph, MOVE_MS, settled, slide, sliding, still };

/** How long a tile takes to reach its new place, and how it gets there (ui.css's --ease). */
const MOVE_MS = 220;
const EASE = "cubic-bezier(.2, .7, .2, 1)";

/** The owner asked for less motion (their system's setting). */
const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Whether `el` is on its way to a new place: a drag over it then reads where it was, not where it lands. */
const sliding = (el) => el.getAnimations().some((a) => a.id === "slide" && a.playState === "running");

/** Resolves once no tile is on its way anywhere (a slide started meanwhile is waited for too): a box read then is where it stays. */
async function settled() {
  for (let moving; (moving = document.getAnimations().filter((a) => a.id === "slide" && a.playState === "running")).length; ) await Promise.all(moving.map((a) => a.finished.catch(() => {})));
}

/**
 * `change()` moves tiles (a drag over Home, a move from a menu, an order, a spacing), and each of `els` that it moved
 * slides from where it stood to its new place. It slides with `translate`, which Edit Home's wiggle (a `transform`)
 * doesn't override, and one still sliding from an earlier change starts from where it is on its way. Returns what
 * `change()` returns.
 */
function slide(els, change) {
  if (still()) return change();
  const was = new Map([...els].map((el) => [el, el.getBoundingClientRect()]));
  const out = change();
  for (const [el, from] of was) {
    if (!el.isConnected || el.hidden) continue;
    for (const a of el.getAnimations()) if (a.id === "slide") a.cancel();
    const to = el.getBoundingClientRect();
    const [dx, dy] = [from.left - to.left, from.top - to.top];
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
    el.animate([{ translate: `${dx}px ${dy}px` }, { translate: "0 0" }], { id: "slide", duration: MOVE_MS, easing: EASE });
  }
  return out;
}

/** How many resizes have been drawn: each names the tiles for its own (morph). */
let morphs = 0;
let morphRuns = 0;

/**
 * A widget's new size (#269): `change()` gives it, and the browser draws the way between the two Homes: the widget
 * grows or shrinks into its new box, and the tiles around it slide to their new places (a view transition). The tiles
 * of `grid` are named for it for its length only. A browser without view transitions, and reduced motion, get the new
 * size at once. `change()` runs a frame later then, once the browser has its picture of Home as it was: what a save
 * reads (the widget's size) is set before it is called.
 */
function morph(grid, change) {
  if (still() || !document.startViewTransition || !grid?.isConnected) return void change();
  const tiles = [...grid.children].filter((el) => !el.hidden && el.matches(".tile, .tile-widget"));
  const names = tiles.map((el, i) => (el.style.viewTransitionName = `home-tile-${i}-${++morphs}`));
  // app.css's rules for it apply to this transition only (html.home-morph), never to another one on the page.
  const root = document.documentElement;
  const mine = ++morphRuns;
  root.classList.add("home-morph");
  const t = document.startViewTransition(change);
  // Only the names this one gave, still its own: a second resize started meanwhile has named the tiles anew.
  const clear = () => {
    tiles.forEach((el, i) => el.style.viewTransitionName === names[i] && (el.style.viewTransitionName = ""));
    if (mine === morphRuns) root.classList.remove("home-morph");
  };
  t.finished.then(clear, clear);
  // A transition skipped (another one started) rejects these: nothing to report.
  t.ready.catch(() => {});
  t.updateCallbackDone.catch(() => {});
}
