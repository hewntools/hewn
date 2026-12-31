// SPDX-License-Identifier: AGPL-3.0-or-later
// The pages this tab has gone through, for Back (hewn #661): Back goes to the page the owner came from, and a page
// opened from a link, with nothing before it, goes to its parent. Kept for the tab (sessionStorage), so a reload keeps it.

import { newTrailEntry } from "./old-links.js";

const KEY = "hewn.trail";
/** How many pages the trail keeps: enough for any way back, and it doesn't grow without end. */
const MAX = 50;

/** A page, as the trail tells pages apart: its hash without the query a page rewrites as it's used (`?op=`, a tab). */
export const pageOf = (hash) => (hash || "#/").split("?")[0] || "#/";

/**
 * The trail once the address is `hash`: a page already in it cuts it back to there (the same page again, with the query
 * as it is now; the page before, a step back; one further back, as an action that ends on a page the owner passed
 * through), and anything else is one page more. Hewn opened at "/" (no hash) is Home, "#/". `y`: how far down the page
 * being left was scrolled, kept with it, so going back to it returns there (hewn #662).
 */
export function step(trail, hash, y) {
  const to = hash || "#/";
  const at = pageOf(to);
  const left = typeof y === "number" && trail.length ? [...trail.slice(0, -1), { ...trail.at(-1), y }] : trail;
  const i = left.findLastIndex((x) => x.page === at);
  if (i >= 0) return [...left.slice(0, i), { ...left[i], page: at, hash: to }];
  return [...left, { page: at, hash: to }].slice(-MAX);
}

/**
 * Where the page at `hash` was scrolled to, when moving there goes back to a page earlier in the trail: its kept `y`.
 * Null for a page new to the trail, or the page on screen again (a refresh, a new query): a new page opens at its top.
 */
export function scrollBack(trail, hash) {
  const i = trail.findLastIndex((x) => x.page === pageOf(hash || "#/"));
  return i >= 0 && i < trail.length - 1 && typeof trail[i].y === "number" ? trail[i].y : null;
}

/**
 * Back from the page on screen, given the parent it names (`label`, `href`): the page before it, under the parent's
 * name when it's the parent, else "Back". With nothing before it, the parent.
 */
export function backTo(trail, label, href) {
  const before = trail.length > 1 ? trail.at(-2) : null;
  if (!before) return { label, href };
  return { label: before.page === pageOf(href) ? label : "Back", href: before.hash };
}

/**
 * The tab's trail, read from and written to `store`: sessionStorage in the browser, given as a function, since reading
 * it can throw (storage turned off). With no store, the trail stays empty and Back goes to the parent.
 */
export function tabTrail(storeOf) {
  const store = () => {
    try {
      return storeOf();
    } catch {
      return null;
    }
  };
  const read = () => {
    try {
      const t = JSON.parse(store()?.getItem(KEY) ?? "[]");
      // A page kept before 0.5.0 may be under an old address (old-links.js, REMOVED IN 0.6.0).
      return Array.isArray(t) ? t.filter((x) => typeof x?.page === "string" && typeof x?.hash === "string").map(newTrailEntry) : [];
    } catch {
      return [];
    }
  };
  return {
    read,
    /**
     * The address is `hash` now (a hashchange, or the first page drawn). `y`: how far down the page left was scrolled.
     * Returns where the page now is was scrolled to, when this goes back to it (scrollBack), else null.
     */
    moved(hash, y) {
      const before = read();
      try {
        store()?.setItem(KEY, JSON.stringify(step(before, hash, y)));
      } catch {
        // Storage refused (private mode, full): Back goes to the parent, and a page opens at its top.
        return null;
      }
      return scrollBack(before, hash);
    },
  };
}
