// SPDX-License-Identifier: AGPL-3.0-or-later
// Hewn's Docker image: how often a view looks again at a builder's row (web/app/builder-watch.js).
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

type State = { waits: string; since: number; n: number };
const { nextLook, SIGN_IN_WATCH_MS } = (await import(join(import.meta.dirname, "../packages/host-workerd/web/app/builder-watch.js"))) as {
  nextLook: (was: State | undefined, waits: string | null, now: number) => { delay: number; state: State } | null;
  SIGN_IN_WATCH_MS: number;
};

test("a download is looked at every 3 s; a sign-in after 5 s, then less often up to once a minute, for 10 minutes; nothing else at all", () => {
  assert.equal(nextLook(undefined, null, 0), null);
  assert.equal(nextLook(undefined, "fetching", 0)!.delay, 3000);
  let was: State | undefined;
  const delays: number[] = [];
  let now = 0;
  for (let i = 0; i < 7; i++) {
    const next = nextLook(was, "sign-in", now)!;
    delays.push(next.delay);
    was = next.state;
    now += next.delay;
  }
  assert.deepEqual(delays, [5000, 10_000, 20_000, 40_000, 60_000, 60_000, 60_000]);
  // After 10 minutes of a sign-in: no more looks. The next redraw (no state kept) starts over.
  assert.equal(nextLook(was, "sign-in", SIGN_IN_WATCH_MS + 1), null);
  assert.equal(nextLook(undefined, "sign-in", SIGN_IN_WATCH_MS + 1)!.delay, 5000);
  // From a download to its sign-in: the sign-in's own schedule, from its start.
  const fetched = nextLook(undefined, "fetching", 0)!.state;
  assert.deepEqual(nextLook(fetched, "sign-in", 9000), { delay: 5000, state: { waits: "sign-in", since: 9000, n: 0 } });
});
