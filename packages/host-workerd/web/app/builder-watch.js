// SPDX-License-Identifier: AGPL-3.0-or-later
// Hewn's Docker image: how often a view looks again at a builder's row while it downloads or waits for its sign-in in
// the terminal (agents.js, watchBuilder). Numbers only: no DOM.

/** How long a view looks again for a sign-in in the terminal. After it, the next redraw (Look again, the view opened again) starts over. */
export const SIGN_IN_WATCH_MS = 10 * 60_000;

/**
 * The next look, from the last (`was`: what it waited for, since when, how many looks) and what the row waits for now
 * (`waits`: "fetching", "sign-in" or null): `{ delay, state }`, or null when there's nothing to look for. A download
 * every 3 s. A sign-in after 5 s, then 10, 20, 40, and then once a minute (each look asks the builder itself), for 10
 * minutes.
 */
export function nextLook(was, waits, now) {
  if (!waits) return null;
  const same = was?.waits === waits;
  const since = same ? was.since : now;
  const n = same ? was.n + 1 : 0;
  if (waits === "sign-in" && now - since > SIGN_IN_WATCH_MS) return null;
  return { delay: waits === "fetching" ? 3000 : Math.min(60_000, 5000 * 2 ** n), state: { waits, since, n } };
}
