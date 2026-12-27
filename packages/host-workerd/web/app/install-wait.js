// SPDX-License-Identifier: AGPL-3.0-or-later
// An install the owner waits for in its sheet (Get started's way in): how long, and when it has ended.

/** How long an install the owner waits for in its sheet may take before its build's page takes over. */
export const OPEN_WAIT_MS = 60_000;

/**
 * Where an install waited for in its sheet goes once the wait is over: its tool ("tool", it went live), its build's page
 * ("build"), or nowhere (null) when the owner closed the sheet while it waited (Cancel, Esc, the backdrop) or has gone on
 * to another page since (hewn #346): the install goes on, and they stay where they are.
 */
export const afterWait = (done, { sheetOpen, stillHere }) => (!sheetOpen || !stillHere ? null : done?.status === "promoted" && done.capabilityId ? "tool" : "build");

/** A build's statuses while it's still on its way. */
const ON_ITS_WAY = ["waiting", "open", "building", "validating"];

/**
 * An install of this Official app (`id` on the shelf) on its way, from Get started, its page or an earlier visit: its
 * build in `builds` (the Builds page's list), or null. A second install of it would only be refused while it builds.
 */
export const installOnItsWay = (builds, id) => builds.find((b) => b.kind === "create" && ON_ITS_WAY.includes(b.status) && b.request?.source?.from === "hub" && b.request.source.id === id) ?? null;

/**
 * A build's end (promoted, or any other end), or null once `ms` have gone by with it still on its way. `look` reads
 * the build; a look that fails counts as not read, and the next one tries again. `going`: looked at before each look,
 * and null at once when it says no (the owner left the page that waits).
 */
export async function settled(look, ms, { now = Date.now, sleep = (t) => new Promise((r) => setTimeout(r, t)), every = 400, going = () => true } = {}) {
  for (const until = now() + ms; now() < until && going(); await sleep(every)) {
    const b = await Promise.resolve()
      .then(look)
      .catch(() => null);
    if (b && !ON_ITS_WAY.includes(b.status)) return b;
  }
  return null;
}
