// SPDX-License-Identifier: AGPL-3.0-or-later
// The web client's addresses from before tools were called apps (hewn #996): an old link, in a bookmark or in an Inbox
// row made before 0.5.0, opens the page it opened before, under its new address. REMOVED IN 0.6.0. No DOM here: the
// tests read it.

/**
 * The new address of an old one: `#/new/tools…` is `#/new/apps…`, and `#/activity?capability=<id>` is
 * `#/activity?app=<id>`. Null for an address that isn't an old one.
 */
export function newAddress(hash) {
  const at = String(hash ?? "");
  const q = at.indexOf("?");
  const path = q < 0 ? at : at.slice(0, q);
  let query = q < 0 ? null : at.slice(q + 1);
  const moved = path.replace(/^#\/new\/tools(?=\/|$)/, "#/new/apps");
  if (/^#\/activity\/?$/.test(path) && query !== null) {
    const params = new URLSearchParams(query);
    if (params.has("capability")) {
      // One that says both is read by its `app`.
      const kept = [...params].filter(([k]) => !(k === "capability" && params.has("app")));
      query = new URLSearchParams(kept.map(([k, v]) => [k === "capability" ? "app" : k, v])).toString();
    }
  }
  const next = query === null ? moved : `${moved}?${query}`;
  return next === at ? null : next;
}

/**
 * A page of the tab's trail (trail.js), kept in the tab from before the update: under its new address, so Back goes to the
 * page and not to an old address that only comes back to the page on screen.
 */
export function newTrailEntry(x) {
  const hash = newAddress(x.hash);
  return hash ? { ...x, hash, page: hash.split("?")[0] } : x;
}
