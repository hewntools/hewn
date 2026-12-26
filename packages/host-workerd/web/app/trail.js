// SPDX-License-Identifier: AGPL-3.0-or-later
// The pages this tab has gone through, for Back (hewn #661): Back goes to the page the owner came from, and a page
// opened from a link, with nothing before it, goes to its parent. Kept for the tab (sessionStorage), so a reload keeps it.

const KEY = "hewn.trail";
/** How many pages the trail keeps: enough for any way back, and it doesn't grow without end. */
const MAX = 50;

/** A page, as the trail tells pages apart: its hash without the query a page rewrites as it's used (`?op=`, a tab). */
export const pageOf = (hash) => (hash || "#/").split("?")[0] || "#/";

/**
 * The trail once the address is `hash`: the same page again keeps it (with the query as it is now); the page before
 * the one on screen is a step back (Back, or the browser's); anything else is one page more.
 */
export function step(trail, hash) {
  const at = pageOf(hash);
  if (trail.at(-1)?.page === at) return [...trail.slice(0, -1), { page: at, hash }];
  if (trail.length > 1 && trail.at(-2).page === at) return [...trail.slice(0, -2), { page: at, hash }];
  return [...trail, { page: at, hash }].slice(-MAX);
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

/** The tab's trail, read from and written to `store` (sessionStorage in the browser). */
export function tabTrail(store) {
  const read = () => {
    try {
      const t = JSON.parse(store.getItem(KEY) ?? "[]");
      return Array.isArray(t) ? t.filter((x) => typeof x?.page === "string" && typeof x?.hash === "string") : [];
    } catch {
      return [];
    }
  };
  return {
    read,
    /** The address is `hash` now (a hashchange, or the first page drawn). */
    moved(hash) {
      try {
        store.setItem(KEY, JSON.stringify(step(read(), hash)));
      } catch {
        // Storage refused (private mode, full): Back goes to the parent.
      }
    },
  };
}
