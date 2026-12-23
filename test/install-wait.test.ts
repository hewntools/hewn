// SPDX-License-Identifier: AGPL-3.0-or-later
// An install the owner waits for in its sheet (web/app/install-wait.js): when it has ended, and how long it's waited for.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

type Build = { status: string; capabilityId?: string };
type Clock = { now: () => number; sleep: (ms: number) => Promise<void>; every?: number };
const { settled, OPEN_WAIT_MS } = (await import(join(import.meta.dirname, "../packages/host-workerd/web/app/install-wait.js"))) as {
  settled: (look: () => Promise<Build | null>, ms: number, clock?: Clock) => Promise<Build | null>;
  OPEN_WAIT_MS: number;
};

/** A clock that only moves when the wait sleeps, and a build read from a list of statuses, one per look. */
const run = (statuses: (string | Error)[]) => {
  let t = 0;
  let looks = 0;
  const clock: Clock = { now: () => t, sleep: async (ms) => void (t += ms) };
  const look = async () => {
    const s = statuses[Math.min(looks++, statuses.length - 1)];
    if (s instanceof Error) throw s;
    return { status: s, capabilityId: "idea-tracker" };
  };
  return { clock, look, looks: () => looks, at: () => t };
};

test("an install waited for in its sheet ends once its build is promoted, and is looked at every 400 ms till then", async () => {
  const r = run(["waiting", "building", "validating", "promoted"]);
  assert.deepEqual(await settled(r.look, OPEN_WAIT_MS, r.clock), { status: "promoted", capabilityId: "idea-tracker" });
  assert.equal(r.looks(), 4);
  assert.equal(r.at(), 1200);
});

test("an end other than promoted ends the wait too, so the sheet hands over to the build's page", async () => {
  const r = run(["building", "failed"]);
  assert.equal((await settled(r.look, OPEN_WAIT_MS, r.clock))?.status, "failed");
});

test("a build still on its way after 60 s gives null: its build's page takes over", async () => {
  assert.equal(OPEN_WAIT_MS, 60_000);
  const r = run(["building"]);
  assert.equal(await settled(r.look, OPEN_WAIT_MS, r.clock), null);
  assert.equal(r.at(), 60_000);
  assert.equal(r.looks(), 150);
});

test("a look that fails counts as not read, and the next one tries again", async () => {
  const r = run([new Error("offline"), "open", "promoted"]);
  assert.equal((await settled(r.look, OPEN_WAIT_MS, r.clock))?.status, "promoted");
  assert.equal(r.looks(), 3);
});
